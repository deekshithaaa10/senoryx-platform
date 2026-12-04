import { z } from 'zod';
import { config } from '../../packages/server-kit/config.ts';
import type { Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { deleteStored, parseCsv, readStored, send, store, textOf, upload } from '../../packages/server-kit/files.ts';
import { HIRING, actor, body, db, id, service, staff, type Actor } from '../../packages/server-kit/http.ts';
import { experienceIn, findSkills, matchScore, normalizeSkill } from '../../packages/server-kit/matching.ts';
import { audit, emit } from '../../packages/server-kit/records.ts';
import { phone } from './identity-tenant-service.ts';

export const candidates = service();
const hiring = staff(...HIRING);

export const candidateFields = z.object({
  full_name: z.string().trim().min(2, 'Enter the full name.').max(120), email: z.email('Enter a valid email address.').trim().toLowerCase(), phone_e164: phone.nullable().optional(),
  current_location: z.string().trim().max(120).nullable().optional(), total_experience_yrs: z.number().min(0).max(60).nullable().optional(),
  resume_summary: z.string().trim().max(5000).nullable().optional(), skills: z.array(z.string().trim().min(1).max(60)).max(60).optional(),
});
const STAGES = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired', 'rejected', 'withdrawn'] as const;

candidates.get('/candidates', hiring, async (c) => {
  const { search = '', stage = '', job_id = '' } = c.req.query();
  return c.json(await db(c, (tx) => tx.q(
    `SELECT c.id, c.full_name, c.email, c.phone_e164, c.current_location, c.total_experience_yrs, c.resume_summary, c.created_at, c.parsed_profile_json->'skills' AS skills,
            COALESCE(json_agg(json_build_object('id', a.id, 'job_id', j.id, 'job', j.title, 'stage', a.stage, 'match', a.ai_match_score) ORDER BY a.updated_at DESC) FILTER (WHERE a.id IS NOT NULL), '[]') AS applications
       FROM candidates c LEFT JOIN applications a ON a.candidate_id = c.id LEFT JOIN jobs j ON j.id = a.job_id
      WHERE c.deleted_at IS NULL AND c.erased_at IS NULL
        AND ($1 = '' OR c.full_name ILIKE '%' || $1 || '%' OR c.email::text ILIKE '%' || $1 || '%' OR c.resume_summary ILIKE '%' || $1 || '%' OR (c.parsed_profile_json->>'skills') ILIKE '%' || $1 || '%')
      GROUP BY c.id
     HAVING ($2 = '' OR bool_or(a.stage = $2 AND ($3 = '' OR a.job_id::text = $3))) AND ($3 = '' OR bool_or(a.job_id::text = $3))
      ORDER BY c.created_at DESC LIMIT 500`, [search.trim(), stage, job_id])));
});

const same = (tx: Tx, b: { email: string; phone_e164?: string | null }) =>
  tx.one('SELECT * FROM candidates WHERE deleted_at IS NULL AND (email = $1 OR ($2::text IS NOT NULL AND phone_e164 = $2)) ORDER BY (email = $1) DESC LIMIT 1', [b.email, b.phone_e164 ?? null]);

export async function createCandidate(tx: Tx, a: Actor, b: z.infer<typeof candidateFields>, ats?: { source: string; ref: string }) {
  const dupe = await same(tx, b);
  if (dupe) throw new AppError('INC_CAND_001', `${dupe.full_name} is already in your candidates with the same ${dupe.email === b.email ? 'email' : 'phone number'}.`, { candidate_id: dupe.id });
  const text = b.resume_summary ?? '';
  const skills = [...new Set([...(b.skills ?? []).map(normalizeSkill), ...findSkills(text)])];
  const p = (await tx.one(
    `INSERT INTO candidates (tenant_id, full_name, email, phone_e164, current_location, total_experience_yrs, resume_summary, parsed_profile_json, created_by, ats_source, external_ats_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [a.tenantId, b.full_name, b.email, b.phone_e164 ?? null, b.current_location ?? null, b.total_experience_yrs ?? experienceIn(text).min, b.resume_summary ?? null,
      JSON.stringify({ skills }), a.kind === 'staff' ? a.id : null, ats?.source ?? null, ats?.ref ?? null]))!;
  await audit(tx, a, { type: 'candidate', id: p.id, action: 'created', summary: `Added ${p.full_name}` });
  await emit(tx, a.tenantId, 'candidate', p.id, 'candidate.created', { candidate_id: p.id, name: p.full_name });
  return p;
}

export async function apply(tx: Tx, a: Actor, cand: any, jobId: string, source: 'manual' | 'csv_import' | 'ats_api') {
  const job = await tx.one('SELECT * FROM jobs WHERE id = $1 AND deleted_at IS NULL', [jobId]);
  if (!job) throw new AppError('INC_JOB_001');
  const m = matchScore(job, { skills: cand.parsed_profile_json?.skills ?? [], years: cand.total_experience_yrs });
  const app = await tx.one(
    `INSERT INTO applications (tenant_id, job_id, candidate_id, ai_match_score, ai_match_rationale, source) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, job_id, candidate_id) DO NOTHING RETURNING *`,
    [a.tenantId, job.id, cand.id, m.score, m.why, source]);
  if (app) await audit(tx, a, { type: 'candidate', id: cand.id, action: 'applied', summary: `Added ${cand.full_name} to ${job.title}` });
  return app;
}

candidates.post('/candidates', hiring, async (c) => {
  const b = await body(c, candidateFields.extend({ job_id: z.uuid().nullable().optional() }));
  return c.json(await db(c, async (tx) => {
    const p = await createCandidate(tx, actor(c), b);
    if (b.job_id) await apply(tx, actor(c), p, b.job_id, 'manual');
    return p;
  }), 201);
});

async function getCandidate(tx: Tx, cid: string) {
  const p = await tx.one('SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL', [cid]);
  if (!p) throw new AppError('INC_CAND_002');
  if (p.erased_at) throw new AppError('INC_CAND_004');
  return p;
}

candidates.get('/candidates/:id', hiring, async (c) => c.json(await db(c, async (tx) => {
  const p = await getCandidate(tx, id(c));
  return {
    ...p, skills: p.parsed_profile_json?.skills ?? [],
    applications: await tx.q(`SELECT a.*, j.title AS job, j.status AS job_status FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.candidate_id = $1 ORDER BY a.updated_at DESC`, [p.id]),
    documents: await tx.q('SELECT id, file_name, doc_type, file_size_bytes, created_at, is_primary FROM candidate_documents WHERE candidate_id = $1 ORDER BY created_at DESC', [p.id]),
    interviews: await tx.q(
      `SELECT i.id, i.status, i.interview_mode, i.scheduled_start_at, i.scheduled_end_at, j.title AS job, r.title AS round, u.full_name AS interviewer,
              (SELECT s.id FROM scorecards s WHERE s.interview_id = i.id LIMIT 1) AS scorecard_id, (SELECT s.overall_score FROM scorecards s WHERE s.interview_id = i.id LIMIT 1) AS score
         FROM interviews i JOIN jobs j ON j.id = i.job_id LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = i.interviewer_user_id
        WHERE i.candidate_id = $1 ORDER BY i.scheduled_start_at DESC`, [p.id]),
    consents: await tx.q(`SELECT DISTINCT ON (consent_type) consent_type, granted, recorded_at, policy_version FROM consent_records WHERE subject_id = $1 ORDER BY consent_type, recorded_at DESC`, [p.id]),
  };
})));

candidates.patch('/candidates/:id', hiring, async (c) => {
  const b = await body(c, candidateFields.partial());
  return c.json(await db(c, async (tx) => {
    const p = await getCandidate(tx, id(c));
    const { skills, ...f } = b;
    const set: Record<string, unknown> = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
    if (skills) set.parsed_profile_json = JSON.stringify({ ...p.parsed_profile_json, skills: [...new Set(skills.map(normalizeSkill))] });
    const cols = Object.entries(set);
    if (!cols.length) return p;
    const out = (await tx.one(`UPDATE candidates SET ${cols.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, [p.id, ...cols.map(([, v]) => v)]))!;
    await rescore(tx, out);
    await audit(tx, actor(c), { type: 'candidate', id: p.id, action: 'updated', summary: `Updated ${out.full_name}'s profile` });
    return out;
  }));
});

async function rescore(tx: Tx, p: any) {
  for (const j of await tx.q('SELECT j.*, a.id AS app_id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.candidate_id = $1', [p.id])) {
    const m = matchScore(j, { skills: p.parsed_profile_json?.skills ?? [], years: p.total_experience_yrs });
    await tx.q('UPDATE applications SET ai_match_score = $2, ai_match_rationale = $3 WHERE id = $1', [j.app_id, m.score, m.why]);
  }
}

candidates.post('/candidates/:id/documents', hiring, async (c) => {
  const f = await upload(c, ['pdf', 'docx', 'txt']);
  const text = await textOf(f);
  const a = actor(c);
  const out = await db(c, async (tx) => {
    const p = await getCandidate(tx, id(c));
    const key = await store(a.tenantId, `candidates/${p.id}`, f);
    await tx.q('UPDATE candidate_documents SET is_primary = FALSE WHERE candidate_id = $1', [p.id]);
    await tx.q(
      `INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, mime_type, file_size_bytes, s3_bucket, s3_key, extracted_text, expires_at)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8, NOW() + retention_days * INTERVAL '1 day' FROM tenant_settings`, [a.tenantId, p.id, f.name, f.mime, f.data.length, config.bucket, key, text]);
    const found = findSkills(text);
    const skills = [...new Set([...(p.parsed_profile_json?.skills ?? []), ...found])];
    const updated = (await tx.one(
      `UPDATE candidates SET parsed_profile_json = $2, total_experience_yrs = COALESCE(total_experience_yrs, $3), resume_summary = COALESCE(resume_summary, $4), updated_at = NOW() WHERE id = $1 RETURNING *`,
      [p.id, JSON.stringify({ ...p.parsed_profile_json, skills }), experienceIn(text).min, text ? text.replace(/\s+/g, ' ').slice(0, 280) : null]))!;
    await rescore(tx, updated);
    await audit(tx, a, { type: 'candidate', id: p.id, action: 'file_added', summary: `Uploaded the resume ${f.name}` });
    return { skills_found: found.length, readable: text.length > 0 };
  });
  return c.json(out, 201);
});
candidates.get('/candidate-documents/:id', hiring, async (c) => {
  const d = await db(c, async (tx) => {
    const row = await tx.one('SELECT * FROM candidate_documents WHERE id = $1', [id(c)]);
    if (row) await audit(tx, actor(c), { type: 'candidate', id: row.candidate_id, action: 'file_viewed', summary: `Downloaded ${row.file_name}` });
    return row;
  });
  if (!d) throw notFound('File');
  return send(c, await readStored(d.s3_key), d.file_name, d.mime_type);
});

// ---- Pipeline --------------------------------------------------------------------
candidates.get('/applications', hiring, async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT a.id, a.stage, a.ai_match_score, a.ai_match_rationale, a.updated_at, c.id AS candidate_id, c.full_name, c.email, j.id AS job_id, j.title AS job,
          iv.id AS interview_id, iv.status AS interview_status, iv.scheduled_start_at, iv.round, iv.interviewer
     FROM applications a JOIN candidates c ON c.id = a.candidate_id AND c.deleted_at IS NULL AND c.erased_at IS NULL JOIN jobs j ON j.id = a.job_id
     LEFT JOIN LATERAL (SELECT i.id, i.status, i.scheduled_start_at, r.title AS round, u.full_name AS interviewer FROM interviews i LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = i.interviewer_user_id
                         WHERE i.application_id = a.id AND i.status <> 'cancelled' ORDER BY i.scheduled_start_at DESC LIMIT 1) iv ON TRUE
    WHERE ($1 = '' OR a.job_id::text = $1) ORDER BY a.ai_match_score DESC NULLS LAST, c.full_name LIMIT 1000`, [c.req.query('job_id') ?? '']))));

candidates.post('/applications', hiring, async (c) => {
  const b = await body(c, z.object({ candidate_id: z.uuid(), job_id: z.uuid() }));
  return c.json(await db(c, async (tx) => {
    const app = await apply(tx, actor(c), await getCandidate(tx, b.candidate_id), b.job_id, 'manual');
    if (!app) throw new AppError('INC_CAND_001', 'This candidate is already on that job.');
    return app;
  }), 201);
});

candidates.patch('/applications/:id', hiring, async (c) => {
  const b = await body(c, z.object({ stage: z.enum(STAGES) }));
  return c.json(await db(c, async (tx) => {
    const a = await tx.one('SELECT a.*, c.full_name, j.title FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id WHERE a.id = $1 FOR UPDATE OF a', [id(c)]);
    if (!a) throw notFound('Application');
    if (a.stage === b.stage) return a;
    const out = await tx.one('UPDATE applications SET stage = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [a.id, b.stage]);
    await audit(tx, actor(c), { type: 'candidate', id: a.candidate_id, action: 'stage_changed', summary: `Moved ${a.full_name} from ${a.stage} to ${b.stage} for ${a.title}`, before: { stage: a.stage }, after: b });
    if (b.stage === 'hired') {
      const j = await tx.one(`UPDATE jobs SET status = 'filled', updated_at = NOW() WHERE id = $1 AND status = 'open' AND positions_target <= (SELECT COUNT(*) FROM applications WHERE job_id = $1 AND stage = 'hired') RETURNING id, title`, [a.job_id]);
      if (j) await audit(tx, actor(c), { type: 'job', id: j.id, action: 'updated', summary: 'All positions are filled, so the job was marked filled' });
    }
    return out;
  }));
});

// ---- Merge, import, erase ------------------------------------------------------------
candidates.post('/candidates/merge', hiring, async (c) => {
  const b = await body(c, z.object({ keep_id: z.uuid(), merge_id: z.uuid() }).refine((v) => v.keep_id !== v.merge_id, 'Pick two different candidates.'));
  const a = actor(c);
  await db(c, async (tx) => {
    const keep = await getCandidate(tx, b.keep_id), gone = await getCandidate(tx, b.merge_id);
    const clash = await tx.one(
      `SELECT j.title FROM applications x JOIN applications y ON y.job_id = x.job_id AND y.candidate_id = $2 JOIN jobs j ON j.id = x.job_id
        WHERE x.candidate_id = $1 AND EXISTS (SELECT 1 FROM interviews i WHERE i.application_id = y.id) LIMIT 1`, [keep.id, gone.id]);
    if (clash) throw new AppError('INC_CAND_001', `Both have applied to ${clash.title}, and the second one has interviews there. Keep that profile instead.`);
    await tx.q('INSERT INTO candidate_merge_logs (tenant_id, primary_candidate_id, merged_candidate_id, merged_snapshot_json, merged_by) VALUES ($1,$2,$3,$4,$5)', [a.tenantId, keep.id, gone.id, JSON.stringify(gone), a.id]);
    await tx.q('DELETE FROM applications y WHERE y.candidate_id = $2 AND EXISTS (SELECT 1 FROM applications x WHERE x.candidate_id = $1 AND x.job_id = y.job_id)', [keep.id, gone.id]);
    for (const t of ['applications', 'interviews', 'candidate_documents', 'scorecards', 'job_scoreboard_entries', 'interview_participants', 'anti_spoof_events', 'candidate_room_feedback', 'work_queue_tasks']) {
      await tx.q(`UPDATE ${t} SET candidate_id = $1 WHERE candidate_id = $2`, [keep.id, gone.id]);
    }
    await tx.q('UPDATE candidates SET deleted_at = NOW() WHERE id = $1', [gone.id]);
    const skills = [...new Set([...(keep.parsed_profile_json?.skills ?? []), ...(gone.parsed_profile_json?.skills ?? [])])];
    const merged = await tx.one(
      `UPDATE candidates SET phone_e164 = COALESCE(phone_e164, $2), current_location = COALESCE(current_location, $3), total_experience_yrs = COALESCE(total_experience_yrs, $4),
         resume_summary = COALESCE(resume_summary, $5), parsed_profile_json = $6, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [keep.id, gone.phone_e164, gone.current_location, gone.total_experience_yrs, gone.resume_summary, JSON.stringify({ ...keep.parsed_profile_json, skills })]);
    await rescore(tx, merged);
    await audit(tx, a, { type: 'candidate', id: keep.id, action: 'merged', summary: `Merged the duplicate profile ${gone.full_name} (${gone.email}) into this one` });
  });
  return c.json({ ok: true });
});

/** Columns: name, email, phone, experience, location, summary. A header row in any order is understood. */
candidates.post('/candidates/import-csv', hiring, async (c) => {
  const b = await body(c, z.object({ job_id: z.uuid().nullable().optional(), file_name: z.string().max(120).default('pasted.csv'), text: z.string().min(1, 'Paste some rows or choose a file.').max(2_000_000) }));
  const a = actor(c);
  const rows = parseCsv(b.text);
  const wanted: Record<string, RegExp> = { name: /name/i, email: /e-?mail/i, phone: /phone|mobile/i, experience: /exp|years/i, location: /location|city/i, summary: /summary|resume|skills|notes/i };
  let cols: Record<string, number> = { name: 0, email: 1, phone: 2, experience: 3, location: 4, summary: 5 };
  if (rows[0]?.some((h) => /e-?mail/i.test(h) && !h.includes('@'))) {
    const head = rows.shift()!;
    cols = Object.fromEntries(Object.entries(wanted).map(([k, re]) => [k, head.findIndex((h) => re.test(h))]));
    if (cols.name < 0) throw new AppError('INC_CAND_003', 'The file needs a name column and an email column.');
  }
  if (!rows.length) throw new AppError('INC_CAND_003', 'No rows found.');
  if (rows.length > 2000) throw new AppError('INC_CAND_003', 'Import up to 2,000 rows at a time.');
  return c.json(await db(c, async (tx) => {
    const batch = (await tx.one(`INSERT INTO candidate_import_batches (tenant_id, job_id, file_name, total_rows, status, uploaded_by) VALUES ($1,$2,$3,$4,'processing',$5) RETURNING id`, [a.tenantId, b.job_id ?? null, b.file_name, rows.length, a.id]))!;
    const n = { created: 0, reused: 0, duplicate_skipped: 0, invalid_row: 0 };
    const seen = new Set<string>(), results: any[] = [];
    for (const [i, r] of rows.entries()) {
      const at = (k: string) => (cols[k] >= 0 ? r[cols[k]] ?? '' : '');
      const parsed = candidateFields.safeParse({
        full_name: at('name'), email: at('email'), phone_e164: at('phone') || null, current_location: at('location') || null,
        total_experience_yrs: at('experience') && !isNaN(parseFloat(at('experience'))) ? parseFloat(at('experience')) : null, resume_summary: at('summary') || null,
      });
      let outcome: keyof typeof n = 'invalid_row', cid: string | null = null, error: string | null = null;
      if (!parsed.success) error = parsed.error.issues[0].message;
      else if (seen.has(parsed.data.email)) { outcome = 'duplicate_skipped'; error = 'Same email appears earlier in the file.'; }
      else {
        seen.add(parsed.data.email);
        const old = await same(tx, parsed.data);
        if (old?.erased_at) { outcome = 'duplicate_skipped'; error = 'This person asked for their data to be erased.'; }
        else if (old) {
          cid = old.id;
          if (b.job_id && await apply(tx, a, old, b.job_id, 'csv_import')) outcome = 'reused';
          else { outcome = 'duplicate_skipped'; error = b.job_id ? 'Already on this job.' : 'Already in your candidates.'; }
        } else {
          const p = await createCandidate(tx, a, parsed.data);
          if (b.job_id) await apply(tx, a, p, b.job_id, 'csv_import');
          cid = p.id; outcome = 'created';
        }
      }
      n[outcome]++;
      results.push({ row: i + 1, name: at('name'), email: at('email'), outcome, error });
      await tx.q('INSERT INTO candidate_import_rows (tenant_id, batch_id, row_number, raw_payload_json, outcome, candidate_id, error_message) VALUES ($1,$2,$3,$4,$5,$6,$7)', [a.tenantId, batch.id, i + 1, JSON.stringify(r), outcome, cid, error]);
    }
    await tx.q(`UPDATE candidate_import_batches SET created_count = $2, reused_count = $3, skipped_count = $4, status = 'completed', completed_at = NOW() WHERE id = $1`, [batch.id, n.created, n.reused, n.duplicate_skipped + n.invalid_row]);
    await audit(tx, a, { type: 'import', id: batch.id, action: 'imported', summary: `Imported ${b.file_name}: ${n.created} new, ${n.reused} already known, ${n.duplicate_skipped + n.invalid_row} skipped` });
    return { batch_id: batch.id, ...n, rows: results };
  }), 201);
});

/** Right to erasure: personal details and files go, the anonymous record of what happened stays. */
candidates.post('/candidates/:id/erase', staff('org_admin'), async (c) => {
  const a = actor(c);
  const keys = await db(c, async (tx) => {
    const p = await getCandidate(tx, id(c));
    const keys = await erase(tx, p.id);
    await tx.q(`UPDATE interviews SET status = 'cancelled' WHERE candidate_id = $1 AND status IN ('invited','scheduled','reschedule_requested')`, [p.id]);
    await audit(tx, a, { type: 'candidate', id: p.id, action: 'erased', summary: 'Erased a candidate\'s personal data on request' });
    await emit(tx, a.tenantId, 'candidate', p.id, 'dpdp.erasure_requested', {});
    return keys;
  });
  await Promise.all(keys.map(deleteStored));
  return c.json({ ok: true });
});

export async function erase(tx: Tx, cid: string): Promise<string[]> {
  const docs = await tx.q('DELETE FROM candidate_documents WHERE candidate_id = $1 RETURNING s3_key', [cid]);
  const media = await tx.q(`UPDATE room_media_assets SET deleted_at = NOW() WHERE deleted_at IS NULL AND interview_id IN (SELECT id FROM interviews WHERE candidate_id = $1) RETURNING s3_key`, [cid]);
  await tx.q('DELETE FROM interview_transcript_segments WHERE interview_id IN (SELECT id FROM interviews WHERE candidate_id = $1)', [cid]);
  await tx.q('DELETE FROM whiteboard_sessions WHERE interview_id IN (SELECT id FROM interviews WHERE candidate_id = $1)', [cid]);
  await tx.q('UPDATE interview_participants SET invite_token_hash = NULL WHERE candidate_id = $1', [cid]);
  await tx.q('SELECT redact_candidate(id, full_name, email::text, phone_e164) FROM candidates WHERE id = $1', [cid]);
  await tx.q(
    `UPDATE candidates SET full_name = 'Erased candidate', email = 'erased-' || id || '@erased.invalid', phone_e164 = NULL, current_location = NULL, resume_summary = NULL,
       total_experience_yrs = NULL, parsed_profile_json = '{}', external_ats_ref = NULL, erased_at = NOW(), updated_at = NOW() WHERE id = $1`, [cid]);
  return [...docs, ...media].map((r) => r.s3_key);
}
