import { z } from 'zod';
import { config } from '../../packages/server-kit/config.ts';
import { withSystem, withTenant, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { deleteStored, parseCsv, readStored, send, store, textOf, upload } from '../../packages/server-kit/files.ts';
import { HIRING, INTERVIEWERS, actor, body, db, id, service, staff, type Actor, type Ctx } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { findSkills, matchScore, normalizeSkill } from '../../packages/server-kit/matching.ts';
import { aiOn, needAi } from './hiring-ai.ts';
import { audit, emit } from '../../packages/server-kit/records.ts';

// S3, sdd/specs/S3-unique-candidate-pipeline-csv-import-and-overlap.md. AI reading and scoring are in candidates-ai.ts.

export const candidates = service();
const hiring = staff(...HIRING);

// ---- Cleaning (BR-4) -----------------------------------------------------------------------------
// The rule browsers use for email fields.
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
export const cleanEmail = (v: unknown) => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return s.length <= 254 && EMAIL.test(s) ? s : null;
};
/** A phone in E.164, read with India as the default country, or null when it can't be read. */
export function cleanPhone(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  let s = v.trim().replace(/[\s().-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (s.startsWith('+')) return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
  if (!/^\d+$/.test(s)) return null;
  if (s.length === 10 && s[0] !== '0') return `+91${s}`;
  if (s.length === 11 && s[0] === '0' && s[1] !== '0') return `+91${s.slice(1)}`;
  if (s.length === 12 && s.startsWith('91') && s[2] !== '0') return `+${s}`;
  return null;
}
const emailField = z.string().max(300).transform((v, ctx) => cleanEmail(v) ?? (ctx.addIssue({ code: 'custom', message: 'Enter a valid email address.' }), z.NEVER));
const phoneField = z.string().max(40).nullable().optional().transform((v, ctx) => {
  if (v == null || !v.trim()) return null;
  return cleanPhone(v) ?? (ctx.addIssue({ code: 'custom', message: 'Enter a phone number we can read, such as +91 98765 43210.' }), z.NEVER);
});
export const candidateFields = z.object({
  full_name: z.string().trim().min(2, 'Enter the full name.').max(120), email: emailField, phone_e164: phoneField,
  current_location: z.string().trim().max(120).nullable().optional(), total_experience_yrs: z.number().min(0).max(60).nullable().optional(),
  resume_summary: z.string().trim().max(5000).nullable().optional(), skills: z.array(z.string().trim().min(1).max(60)).max(60).optional(),
});
type Fields = z.infer<typeof candidateFields>;
const STAGES = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
type Stage = (typeof STAGES)[number];
const ORDER: Stage[] = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];
export const FINAL: Stage[] = ['hired', 'rejected', 'withdrawn'];
/** Jobs whose applications are no longer scored and move only to rejected or withdrawn. */
export const SHUT = ['filled', 'closed'];

// ---- Matching (BR-4, ERR-1) ------------------------------------------------------------------------
/** The company's candidates whose email, phone or ATS reference, or one of their aliases, matches. */
async function matches(tx: Tx, v: { email?: string | null; phone?: string | null; ats?: { source: string; ref: string } | null }, except: string | null = null): Promise<string[]> {
  const rows = await tx.q(
    `SELECT c.id FROM candidates c
      WHERE c.deleted_at IS NULL AND c.erased_at IS NULL AND c.id IS DISTINCT FROM $5::uuid
        AND (c.email = $1::citext OR c.phone_e164 = $2::text OR (c.ats_source = $3::text AND c.external_ats_ref = $4::text)
             OR EXISTS (SELECT 1 FROM candidate_aliases x WHERE x.candidate_id = c.id AND ((x.kind = 'email' AND x.value = $1::text) OR (x.kind = 'phone' AND x.value = $2::text))))
      ORDER BY c.created_at, c.id`,
    [v.email ?? null, v.phone ?? null, v.ats?.source ?? null, v.ats?.ref ?? null, except]);
  return rows.map((r) => r.id);
}
const duplicate = (ids: string[]) => new AppError('INC_CAND_001', ids.length > 1
  ? 'This email and phone belong to two different candidates. Merge them first.' : 'This person is already in your candidates.', { candidate_ids: ids });
const clash = (e: any, prefix: string) => e?.code === '23505' && String(e?.constraint ?? '').startsWith(prefix);
/** Runs a change; a unique-index clash with a candidate saved at the same moment becomes a 409 naming them (ERR-1). */
async function unique<T>(c: Ctx, v: { email?: string | null; phone?: string | null }, except: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db(c, fn);
  } catch (e) {
    if (!clash(e, 'uq_candidates')) throw e;
    throw duplicate(await db(c, (tx) => matches(tx, v, except)));
  }
}

const source = (a: Actor, o?: string) => o ?? (a.source === 'ats_api' ? 'ats_api' : 'manual');

export async function createCandidate(tx: Tx, a: Actor, b: Fields, ats?: { source: string; ref: string }, o: { source?: 'manual' | 'csv_import' | 'ats_api'; quiet?: boolean } = {}) {
  const src = ats ? { source: ats.source.trim().toLowerCase(), ref: ats.ref } : null;
  const ids = await matches(tx, { email: b.email, phone: b.phone_e164, ats: src });
  if (ids.length) throw duplicate(ids);
  const text = b.resume_summary ?? '';
  const skills = [...new Set([...(b.skills ?? []).map(normalizeSkill), ...findSkills(text)])];
  const p = (await tx.one(
    `INSERT INTO candidates (tenant_id, full_name, email, phone_e164, current_location, total_experience_yrs, resume_summary, parsed_profile_json, created_by, ats_source, external_ats_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [a.tenantId, b.full_name, b.email, b.phone_e164 ?? null, b.current_location ?? null, b.total_experience_yrs ?? null, b.resume_summary ?? null,
      JSON.stringify({ skills }), a.kind === 'staff' ? a.id : null, src?.source ?? null, src?.ref ?? null]))!;
  if (!o.quiet) await audit(tx, a, { type: 'candidate', id: p.id, action: 'created', summary: `Added ${p.full_name}` });
  await emit(tx, a.tenantId, 'candidate', p.id, 'candidate.created', { tenant_id: a.tenantId, candidate_id: p.id, source: source(a, o.source ?? (ats ? 'ats_api' : undefined)) });
  return p;
}

// ---- Scores (REQ-4, ERR-2, EC-3) -------------------------------------------------------------------
/** What the rules and AI have to go on. A typed or CSV summary alone doesn't count. */
async function evidence(tx: Tx, cand: any) {
  const skills: string[] = cand.parsed_profile_json?.skills ?? [];
  const text = skills.length ? true : !!(await tx.one(
    `SELECT 1 AS x FROM candidate_documents WHERE candidate_id = $1 AND doc_type = 'resume' AND COALESCE(extracted_text, '') <> '' LIMIT 1`, [cand.id]));
  return { skills, years: cand.total_experience_yrs ?? null, scorable: skills.length > 0 || text };
}
/** Asks AI to score an application in the background. A newer request replaces a waiting one (ERR-5). */
export const requestScore = (tx: Tx, tenantId: string, applicationId: string, o: { batchId?: string; jobId?: string; notBefore?: string } = {}) =>
  emit(tx, tenantId, 'application', applicationId, 'ai.match_score_requested',
    { application_id: applicationId, ...(o.batchId ? { batch_id: o.batchId } : {}), ...(o.jobId ? { job_id: o.jobId } : {}), ...(o.notBefore ? { not_before: o.notBefore } : {}) });

/** The rules score now, and AI in the background: an `ai` score stays until the new answer is saved. With AI off, the rules score is final (BR-13). */
async function rescoreOne(tx: Tx, app: any, job: any, cand: any, o: { jobId?: string; notBefore?: string } = {}) {
  const e = await evidence(tx, cand), ai = aiOn('candidates');
  if (!e.scorable) {
    await tx.q(`UPDATE applications SET ai_match_score = NULL, ai_match_rationale = NULL, ai_match_status = 'none' WHERE id = $1`, [app.id]);
    return;
  }
  if (app.ai_match_status !== 'ai' || !ai) {
    const m = matchScore(job, e);
    await tx.q(`UPDATE applications SET ai_match_score = $2, ai_match_rationale = $3, ai_match_status = $4 WHERE id = $1`, [app.id, m.score, m.why, ai ? 'pending' : 'rules']);
  }
  if (ai) await requestScore(tx, job.tenant_id, app.id, o);
}
const OPEN_APPS = `a.stage <> ALL('{hired,rejected,withdrawn}') AND j.status <> ALL('{filled,closed}')`;

/** After a candidate's skills, years or resume reading change. */
export async function rescoreCandidate(tx: Tx, cand: any) {
  for (const r of await tx.q(`SELECT a.*, to_jsonb(j) AS job FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.candidate_id = $1 AND ${OPEN_APPS} ORDER BY a.created_at`, [cand.id])) {
    await rescoreOne(tx, r, r.job, cand);
  }
}

/** REQ-4: after a job's title, description, skills or minimum years change. Further ones within 10 minutes wait (ERR-2). */
export async function rescoreJob(tx: Tx, _a: Actor, jobId: string): Promise<void> {
  const job = await tx.one('SELECT * FROM jobs WHERE id = $1', [jobId]);
  if (!job || SHUT.includes(job.status)) return;
  const last = await tx.one(
    `SELECT max(created_at) AS at FROM outbox_events WHERE event_name = 'ai.match_score_requested' AND payload_json->>'job_id' = $1
        AND NOT payload_json ? 'not_before' AND created_at > NOW() - INTERVAL '10 minutes'`, [jobId]);
  const notBefore = last?.at ? new Date(new Date(last.at).getTime() + 10 * 60_000).toISOString() : undefined;
  for (const r of await tx.q(`SELECT a.*, to_jsonb(c) AS cand FROM applications a JOIN jobs j ON j.id = a.job_id JOIN candidates c ON c.id = a.candidate_id
                               WHERE a.job_id = $1 AND c.deleted_at IS NULL AND c.erased_at IS NULL AND ${OPEN_APPS} ORDER BY a.created_at`, [jobId])) {
    await rescoreOne(tx, r, job, r.cand, { jobId, notBefore });
  }
}

// ---- Applications (BR-1, BR-6) ---------------------------------------------------------------------
async function openJob(tx: Tx, jobId: string) {
  const job = await tx.one('SELECT * FROM jobs WHERE id = $1 AND deleted_at IS NULL', [jobId]);
  if (!job) throw new AppError('INC_JOB_001');
  if (job.status !== 'open') throw new AppError('INC_CAND_008');
  return job;
}

/** Adds a candidate to a job, or hands back the application they already have. */
async function addApplication(tx: Tx, a: Actor, cand: any, jobId: string, src: 'manual' | 'csv_import' | 'ats_api', o: { quiet?: boolean; batchId?: string } = {}) {
  const job = await tx.one('SELECT * FROM jobs WHERE id = $1 AND deleted_at IS NULL', [jobId]);
  if (!job) throw new AppError('INC_JOB_001');
  const old = () => tx.one('SELECT * FROM applications WHERE job_id = $1 AND candidate_id = $2', [job.id, cand.id]);
  const had = await old();
  if (had) return { app: had, created: false };
  if (job.status !== 'open') throw new AppError('INC_CAND_008');
  const e = await evidence(tx, cand), m = e.scorable ? matchScore(job, e) : { score: null, why: null }, ai = aiOn('candidates');
  const app = await tx.one(
    `INSERT INTO applications (tenant_id, job_id, candidate_id, ai_match_score, ai_match_rationale, ai_match_status, source) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, job_id, candidate_id) DO NOTHING RETURNING *`,
    [a.tenantId, job.id, cand.id, m.score, m.why, !e.scorable ? 'none' : ai ? 'pending' : 'rules', src]);
  if (!app) return { app: (await old())!, created: false }; // added at the same moment by someone else
  if (!o.quiet) await audit(tx, a, { type: 'candidate', id: cand.id, action: 'applied', summary: `Added ${cand.full_name} to ${job.title}` });
  await emit(tx, a.tenantId, 'application', app.id, 'application.created', { tenant_id: a.tenantId, application_id: app.id, job_id: job.id, candidate_id: cand.id, source: src });
  if (e.scorable && ai) await requestScore(tx, a.tenantId, app.id, { batchId: o.batchId });
  return { app, created: true };
}
/** For other modules (S10): adds a candidate to a job, or returns the application they already have, without an error. */
export async function apply(tx: Tx, a: Actor, cand: any, jobId: string, src: 'manual' | 'csv_import' | 'ats_api') {
  return (await addApplication(tx, a, cand, jobId, src)).app;
}

// ---- Candidates ----------------------------------------------------------------------------------
candidates.get('/candidates', hiring, async (c) => {
  const { search = '', stage = '', job_id = '' } = c.req.query();
  const q = search.trim(), phone = /\d{7}/.test(q.replace(/\D/g, '')) ? cleanPhone(q) : null;
  // The matching people are found first, and only their applications are read (NFR-1: 50,000 candidates within 250 ms).
  return c.json(await db(c, (tx) => tx.q(
    `SELECT c.id, c.full_name, c.email, c.phone_e164, c.current_location, c.total_experience_yrs, c.resume_summary, c.created_at, c.parsed_profile_json->'skills' AS skills,
            COALESCE((SELECT json_agg(json_build_object('id', a.id, 'job_id', j.id, 'job', j.title, 'stage', a.stage, 'match', a.ai_match_score, 'match_status', a.ai_match_status, 'version', a.version)
                                      ORDER BY a.updated_at DESC)
                        FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.candidate_id = c.id), '[]') AS applications
       FROM candidates c
      WHERE c.deleted_at IS NULL AND c.erased_at IS NULL
        AND ($1 = '' OR c.full_name ILIKE '%' || $1 || '%' OR c.email::text ILIKE '%' || $1 || '%' OR c.resume_summary ILIKE '%' || $1 || '%'
             OR (c.parsed_profile_json->>'skills') ILIKE '%' || $1 || '%' OR c.phone_e164 = $4::text
             OR c.id IN (SELECT x.candidate_id FROM candidate_aliases x WHERE x.kind = 'phone' AND x.value = $4::text))
        AND ($2 = '' OR EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.stage = $2 AND ($3 = '' OR a.job_id::text = $3)))
        AND ($3 = '' OR EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.job_id::text = $3))
      ORDER BY c.created_at DESC, c.id LIMIT 500`, [q, stage, job_id, phone])));
});

candidates.post('/candidates', hiring, async (c) => {
  const b = await body(c, candidateFields.extend({ job_id: z.uuid().nullable().optional() }));
  const a = actor(c);
  return c.json(await unique(c, { email: b.email, phone: b.phone_e164 }, null, async (tx) => {
    if (b.job_id) await openJob(tx, b.job_id);
    const p = await createCandidate(tx, a, b);
    if (b.job_id) await addApplication(tx, a, p, b.job_id, 'manual');
    return p;
  }), 201);
});

/** A candidate of this company: 404 when unknown or another company's, 410 once erased. */
async function getCandidate(tx: Tx, cid: string, lock = false) {
  const p = await tx.one(`SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [cid]);
  if (!p) throw new AppError('INC_CAND_002');
  if (p.erased_at) throw new AppError('INC_CAND_004');
  return p;
}
/** NFR-4: an interviewer sees a candidate only while assigned to an interview with them. */
const assigned = (tx: Tx, cid: string, userId: string | null) => tx.one(
  `SELECT 1 AS x FROM interviews i WHERE i.candidate_id = $1 AND i.status <> 'cancelled'
      AND (i.interviewer_user_id = $2 OR EXISTS (SELECT 1 FROM interview_assignments s WHERE s.interview_id = i.id AND s.interviewer_user_id = $2 AND s.status IN ('pending', 'accepted'))) LIMIT 1`,
  [cid, userId]);
const isHiring = (a: Actor) => (HIRING as string[]).includes(a.role);
const primaryResume = (tx: Tx, cid: string) => tx.one(`SELECT * FROM candidate_documents WHERE candidate_id = $1 AND doc_type = 'resume' AND is_primary`, [cid]);

candidates.get('/candidates/:id', staff(...INTERVIEWERS), async (c) => c.json(await db(c, async (tx) => {
  const a = actor(c), p = await getCandidate(tx, id(c));
  if (!isHiring(a)) {
    if (!(await assigned(tx, p.id, a.id))) throw new AppError('INC_CAND_002');
    return { id: p.id, full_name: p.full_name, resume_summary: p.resume_summary, total_experience_yrs: p.total_experience_yrs, skills: p.parsed_profile_json?.skills ?? [], primary_document_id: (await primaryResume(tx, p.id))?.id ?? null };
  }
  return {
    ...p, skills: p.parsed_profile_json?.skills ?? [],
    applications: await tx.q(`SELECT a.*, j.title AS job, j.status AS job_status FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.candidate_id = $1 ORDER BY a.updated_at DESC`, [p.id]),
    documents: await tx.q('SELECT id, file_name, doc_type, file_size_bytes, created_at, is_primary, parse_status, expires_at FROM candidate_documents WHERE candidate_id = $1 ORDER BY created_at DESC', [p.id]),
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
  const cid = id(c);
  return c.json(await unique(c, { email: b.email, phone: b.phone_e164 }, cid, async (tx) => {
    const p = await getCandidate(tx, cid, true);
    const { skills, ...f } = b;
    const set: Record<string, unknown> = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(p[k])));
    if (skills) set.parsed_profile_json = JSON.stringify({ ...p.parsed_profile_json, skills: [...new Set(skills.map(normalizeSkill))] });
    const email = 'email' in set ? (set.email as string) : null, phone = 'phone_e164' in set ? (set.phone_e164 as string | null) : null;
    if (email || phone) {
      const ids = await matches(tx, { email, phone }, p.id);
      if (ids.length) throw duplicate(ids);
    }
    const cols = Object.entries(set);
    if (!cols.length) return p;
    const out = (await tx.one(`UPDATE candidates SET ${cols.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, [p.id, ...cols.map(([, v]) => v)]))!;
    if (skills || 'total_experience_yrs' in set) await rescoreCandidate(tx, out);
    await audit(tx, actor(c), { type: 'candidate', id: p.id, action: 'updated', summary: `Updated ${out.full_name}'s profile` });
    return out;
  }));
});

// ---- Resumes (EC-6, REQ-4, NFR-2) ------------------------------------------------------------------
candidates.post('/candidates/:id/documents', hiring, async (c) => {
  const f = await upload(c, ['pdf', 'docx', 'txt'], 'INC_CAND_009');
  const text = await textOf(f);
  const a = actor(c), cid = id(c);
  await db(c, (tx) => getCandidate(tx, cid));
  const key = await store(a.tenantId, `candidates/${cid}`, f);
  try {
    return c.json(await db(c, async (tx) => {
      const p = await getCandidate(tx, cid, true);
      await tx.q(`UPDATE candidate_documents SET is_primary = FALSE WHERE candidate_id = $1 AND doc_type = 'resume' AND is_primary`, [p.id]);
      const doc = (await tx.one(
        `INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, mime_type, file_size_bytes, s3_bucket, s3_key, extracted_text, parse_status, expires_at)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9, NOW() + retention_days * INTERVAL '1 day' FROM tenant_settings RETURNING id`,
        [a.tenantId, p.id, f.name, f.mime, f.data.length, config.bucket, key, text, text ? 'pending' : 'failed']))!;
      const found = findSkills(text);
      const skills = [...new Set([...(p.parsed_profile_json?.skills ?? []), ...found])];
      // Years come only from a recruiter or the AI reading (REQ-4). Guessing them here took an age or a hidden line as the years.
      const updated = (await tx.one(
        `UPDATE candidates SET parsed_profile_json = $2, resume_summary = COALESCE(resume_summary, $3), updated_at = NOW() WHERE id = $1 RETURNING *`,
        [p.id, JSON.stringify({ ...p.parsed_profile_json, skills }), text ? text.replace(/\s+/g, ' ').slice(0, 280) : null]))!;
      // AI reads the resume first; scoring is asked once the reading is done (ERR-2). With no text there is nothing to read (EC-8).
      // With AI off the resume stays unread, and the rules score at once (BR-13).
      if (text && aiOn('candidates')) await emit(tx, a.tenantId, 'candidate_document', doc.id, 'ai.resume_parse_requested', { document_id: doc.id });
      else await rescoreCandidate(tx, updated);
      await audit(tx, a, { type: 'candidate', id: p.id, action: 'file_added', summary: `Uploaded the resume ${f.name}` });
      return { document_id: doc.id, skills_found: found.length, readable: text.length > 0 };
    }), 201);
  } catch (e) {
    await deleteStored(key).catch(() => undefined); // BR-12: no file is left behind by a failed upload
    throw e;
  }
});

candidates.get('/candidate-documents/:id', staff(...INTERVIEWERS), async (c) => {
  const a = actor(c);
  const d = await db(c, async (tx) => {
    const row = await tx.one(`SELECT d.* FROM candidate_documents d JOIN candidates c ON c.id = d.candidate_id WHERE d.id = $1 AND c.deleted_at IS NULL AND c.erased_at IS NULL`, [id(c)]);
    if (!row) throw new AppError('INC_CAND_002');
    if (!isHiring(a) && !(row.is_primary && row.doc_type === 'resume' && (await assigned(tx, row.candidate_id, a.id)))) throw new AppError('INC_CAND_002');
    await audit(tx, a, { type: 'candidate', id: row.candidate_id, action: 'file_viewed', summary: `Downloaded ${row.file_name}` });
    return row;
  });
  return send(c, await readStored(d.s3_key), d.file_name, d.mime_type);
});

// ---- Pipeline (BR-5, BR-6, BR-11) ------------------------------------------------------------------
candidates.get('/applications', hiring, async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT a.id, a.stage, a.version, a.ai_match_score, a.ai_match_status, a.ai_match_rationale, a.updated_at, c.id AS candidate_id, c.full_name, c.email, j.id AS job_id, j.title AS job,
          iv.id AS interview_id, iv.status AS interview_status, iv.scheduled_start_at, iv.round, iv.interviewer
     FROM applications a JOIN candidates c ON c.id = a.candidate_id AND c.deleted_at IS NULL AND c.erased_at IS NULL JOIN jobs j ON j.id = a.job_id
     LEFT JOIN LATERAL (SELECT i.id, i.status, i.scheduled_start_at, r.title AS round, u.full_name AS interviewer FROM interviews i LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = i.interviewer_user_id
                         WHERE i.application_id = a.id AND i.status <> 'cancelled' ORDER BY i.scheduled_start_at DESC LIMIT 1) iv ON TRUE
    WHERE ($1 = '' OR a.job_id::text = $1) ORDER BY a.ai_match_score DESC NULLS LAST, c.full_name, a.id LIMIT 1000`, [c.req.query('job_id') ?? '']))));

candidates.post('/applications', hiring, async (c) => {
  const b = await body(c, z.object({ candidate_id: z.uuid(), job_id: z.uuid() }));
  return c.json(await db(c, async (tx) => {
    const { app, created } = await addApplication(tx, actor(c), await getCandidate(tx, b.candidate_id), b.job_id, 'manual');
    if (!created) throw new AppError('INC_CAND_005', undefined, { application_id: app.id });
    return app;
  }), 201);
});

/** ERR-2: "Score with AI" on an application whose AI scoring gave up. Anything else is left as it is. */
candidates.post('/applications/:id/score', hiring, async (c) => {
  await db(c, async (tx) => {
    const r = await tx.one(`SELECT a.*, to_jsonb(j) AS job, to_jsonb(c) AS cand FROM applications a JOIN jobs j ON j.id = a.job_id JOIN candidates c ON c.id = a.candidate_id
                             WHERE a.id = $1 AND c.deleted_at IS NULL AND c.erased_at IS NULL FOR UPDATE OF a`, [id(c)]);
    if (!r) throw new AppError('INC_CAND_002');
    needAi('candidates'); // BR-13: off until the eval passes
    if (r.ai_match_status !== 'rules' || FINAL.includes(r.stage) || SHUT.includes(r.job.status) || !(await evidence(tx, r.cand)).scorable) return;
    await tx.q(`UPDATE applications SET ai_match_status = 'pending' WHERE id = $1`, [r.id]);
    await requestScore(tx, r.tenant_id, r.id);
  });
  return c.json({ ok: true }, 202);
});

const allowed = (from: Stage, to: Stage, jobStatus: string) =>
  !FINAL.includes(from) && (to === 'rejected' || to === 'withdrawn' || (!SHUT.includes(jobStatus) && ORDER.indexOf(to) > ORDER.indexOf(from)));

async function move(tx: Tx, a: Actor, applicationId: string, to: Stage, o: { version?: number; skipIfRefused?: boolean; roundId?: string }) {
  let app = await tx.one(
    `SELECT a.*, c.full_name, j.title, j.status AS job_status FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id WHERE a.id = $1 FOR UPDATE OF a`, [applicationId]);
  if (!app) throw new AppError('INC_CAND_002');
  if (o.version !== undefined && o.version !== app.version) throw new AppError('INC_CAND_007');
  if (o.roundId && o.roundId !== app.current_round_id) {
    app = { ...app, ...(await tx.one('UPDATE applications SET current_round_id = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [app.id, o.roundId])) };
  }
  if (app.stage === to) return app;
  if (!allowed(app.stage, to, app.job_status)) {
    if (o.skipIfRefused) return app;
    throw new AppError('INC_CAND_006');
  }
  const out = (await tx.one('UPDATE applications SET stage = $2, version = version + 1, updated_at = NOW() WHERE id = $1 RETURNING *', [app.id, to]))!;
  await audit(tx, a, { type: 'candidate', id: app.candidate_id, action: 'stage_changed', summary: `Moved ${app.full_name} from ${app.stage} to ${to} for ${app.title}`, before: { stage: app.stage }, after: { stage: to } });
  await emit(tx, a.tenantId, 'application', app.id, 'application.stage_changed', { tenant_id: a.tenantId, application_id: app.id, from: app.stage, to });
  return out;
}
/** BR-11: how other modules move a stage. With `skipIfRefused` a move BR-5 or BR-6 refuses changes nothing and raises no error. */
export const moveStage = (tx: Tx, a: Actor, applicationId: string, to: Stage, o: { skipIfRefused?: boolean; roundId?: string } = {}) => move(tx, a, applicationId, to, o);

candidates.patch('/applications/:id', hiring, async (c) => {
  const b = await body(c, z.object({ stage: z.enum(STAGES), version: z.number().int().min(1).optional() }));
  return c.json(await db(c, (tx) => move(tx, actor(c), id(c), b.stage, { version: b.version })));
});

// ---- Merge (BR-9) --------------------------------------------------------------------------------
candidates.post('/candidates/merge', hiring, async (c) => {
  const b = await body(c, z.object({ keep_id: z.uuid(), merge_id: z.uuid() }).refine((v) => v.keep_id !== v.merge_id, 'Pick two different candidates.'));
  const a = actor(c);
  await db(c, async (tx) => {
    const keep = await getCandidate(tx, b.keep_id, true), gone = await getCandidate(tx, b.merge_id, true);
    const ids = [keep.id, gone.id];
    const refused = await tx.one(
      `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM interviews WHERE candidate_id = ANY($1)) OR EXISTS (SELECT 1 FROM scorecards WHERE candidate_id = ANY($1))
          OR EXISTS (SELECT 1 FROM consent_records WHERE subject_id = ANY($1))
          OR EXISTS (SELECT 1 FROM applications x JOIN applications y ON y.job_id = x.job_id WHERE x.candidate_id = $2 AND y.candidate_id = $3)`, [ids, keep.id, gone.id]);
    if (refused) throw new AppError('INC_CAND_010', 'These candidates can\'t be merged: one has interviews, scorecards or consent records, or both applied to the same job.');
    await tx.q('INSERT INTO candidate_merge_logs (tenant_id, primary_candidate_id, merged_candidate_id, merged_snapshot_json, merged_by) VALUES ($1,$2,$3,$4,$5)', [a.tenantId, keep.id, gone.id, JSON.stringify(gone), a.id]);
    await tx.q('UPDATE applications SET candidate_id = $1 WHERE candidate_id = $2', [keep.id, gone.id]);
    if (await primaryResume(tx, keep.id)) await tx.q(`UPDATE candidate_documents SET is_primary = FALSE WHERE candidate_id = $1 AND is_primary`, [gone.id]);
    await tx.q('UPDATE candidate_documents SET candidate_id = $1 WHERE candidate_id = $2', [keep.id, gone.id]);
    await tx.q('UPDATE candidate_aliases SET candidate_id = $1 WHERE candidate_id = $2', [keep.id, gone.id]);
    await tx.q('UPDATE candidates SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1', [gone.id]);
    for (const [kind, value] of [['email', gone.email], ['phone', gone.phone_e164]]) {
      if (value) await tx.q('INSERT INTO candidate_aliases (tenant_id, candidate_id, kind, value) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, kind, value) DO NOTHING', [a.tenantId, keep.id, kind, value]);
    }
    await audit(tx, a, { type: 'candidate', id: keep.id, action: 'merged', summary: `Merged the duplicate profile ${gone.full_name} (${gone.email}) into this one` });
    await emit(tx, a.tenantId, 'candidate', keep.id, 'candidate.merged', { tenant_id: a.tenantId, kept_id: keep.id, merged_id: gone.id });
  });
  return c.json({ ok: true });
});

// ---- CSV import (REQ-2, EC-4, EC-5) ----------------------------------------------------------------
const HEADERS: Record<string, string> = {
  name: 'name', fullname: 'name', candidatename: 'name', firstname: 'first', lastname: 'last', email: 'email', 'e-mail': 'email', phone: 'phone', mobile: 'phone',
  experience: 'experience', years: 'experience', yearsofexperience: 'experience', location: 'location', city: 'location', summary: 'summary', resume: 'summary', skills: 'summary', notes: 'summary',
};
const COLUMN: Record<string, string> = { full_name: 'name', email: 'email', phone_e164: 'phone', total_experience_yrs: 'experience', current_location: 'location', resume_summary: 'summary' };
const refuse = (why: string) => new AppError('INC_CAND_003', why);

/** EC-5: the rows of a CSV text and which column holds what, or a 400 saying why the file is refused. */
function readCsv(raw: string) {
  if (raw.length > 2_000_000) throw refuse('The file is larger than 2,000,000 characters. Split it into smaller files.');
  if (raw.includes('�')) throw refuse('The file is not UTF-8 text. Save it as "CSV UTF-8" and try again.');
  const rows = parseCsv(raw);
  let cols: Record<string, number> = { name: 0, email: 1, phone: 2, experience: 3, location: 4, summary: 5 };
  if (rows[0]?.some((h) => ['email', 'e-mail'].includes(h.toLowerCase().replace(/\s+/g, '')))) {
    cols = {};
    for (const [i, h] of rows.shift()!.entries()) {
      const k = HEADERS[h.toLowerCase().replace(/\s+/g, '')];
      if (!k) continue;
      if (k in cols || (k === 'name' && ('first' in cols || 'last' in cols)) || (['first', 'last'].includes(k) && 'name' in cols)) throw refuse(`The file has two columns for the ${k === 'first' || k === 'last' ? 'name' : k}. Keep one.`);
      cols[k] = i;
    }
    if (!('name' in cols || 'first' in cols) || !('email' in cols)) throw refuse('The file needs a name column and an email column.');
  }
  if (!rows.length) throw refuse('No rows found.');
  if (rows.length > 2000) throw refuse('Import up to 2,000 rows at a time.');
  return { rows, cols };
}

type Outcome = 'created' | 'reused' | 'duplicate_skipped' | 'invalid_row';
const importAnswer = (b: any, rows: any[]) => ({
  batch_id: b.id, status: b.status, total_rows: b.total_rows, created_count: b.created_count, reused_count: b.reused_count, skipped_count: b.skipped_count,
  rows: rows.map((r) => ({ row: r.row_number, outcome: r.outcome, error: r.error_message, candidate_id: r.candidate_id })),
});

candidates.post('/candidates/import-csv', hiring, async (c) => {
  const b = await body(c, z.object({ job_id: z.uuid().nullable().optional(), file_name: z.string().trim().max(120).default('pasted.csv'), text: z.string() }));
  const a = actor(c);
  const { rows, cols } = readCsv(b.text);
  const out = await db(c, async (tx) => {
    if (b.job_id) await openJob(tx, b.job_id);
    const batch = (await tx.one(`INSERT INTO candidate_import_batches (tenant_id, job_id, file_name, total_rows, status, uploaded_by) VALUES ($1,$2,$3,$4,'processing',$5) RETURNING id`,
      [a.tenantId, b.job_id ?? null, b.file_name || 'pasted.csv', rows.length, a.id]))!;
    const n: Record<Outcome, number> = { created: 0, reused: 0, duplicate_skipped: 0, invalid_row: 0 };
    const saved: any[] = [];
    for (const [i, r] of rows.entries()) {
      const at = (k: string) => (k in cols ? (r[cols[k]!] ?? '').trim() : '');
      const years = at('experience');
      const parsed = candidateFields.safeParse({
        full_name: 'name' in cols ? at('name') : [at('first'), at('last')].filter(Boolean).join(' '), email: at('email'), phone_e164: at('phone') || null,
        current_location: at('location') || null, total_experience_yrs: years && !isNaN(Number(years)) ? Number(years) : null, resume_summary: at('summary') || null,
      });
      let outcome: Outcome = 'invalid_row', cid: string | null = null, error: string | null = null;
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        error = `${COLUMN[String(issue.path[0])] ?? String(issue.path[0])}: ${issue.message}`;
      } else {
        const row = async () => {
          const ids = await matches(tx, { email: parsed.data.email, phone: parsed.data.phone_e164 });
          if (ids.length > 1) return { outcome: 'duplicate_skipped' as const, cid: null, error: 'The email and phone belong to two different candidates.' };
          const found = ids.length ? await tx.one('SELECT * FROM candidates WHERE id = $1', [ids[0]]) : null;
          const p = found ?? await createCandidate(tx, a, parsed.data, undefined, { source: 'csv_import', quiet: true });
          if (b.job_id && !(await addApplication(tx, a, p, b.job_id, 'csv_import', { quiet: true, batchId: batch.id })).created) {
            return { outcome: 'duplicate_skipped' as const, cid: p.id, error: 'Already on this job.' };
          }
          return { outcome: found ? 'reused' as const : 'created' as const, cid: p.id, error: null };
        };
        await tx.q('SAVEPOINT import_row');
        let done;
        try {
          done = await row();
        } catch (e) {
          // EC-4: someone saved the same person meanwhile. Only this row goes back, and it is matched again.
          if (!clash(e, 'uq_candidates')) throw e;
          await tx.q('ROLLBACK TO SAVEPOINT import_row');
          done = await row();
        }
        await tx.q('RELEASE SAVEPOINT import_row');
        ({ outcome, cid, error } = done);
      }
      n[outcome]++;
      saved.push({ row_number: i + 1, outcome, error_message: error, candidate_id: cid });
      await tx.q('INSERT INTO candidate_import_rows (tenant_id, batch_id, row_number, raw_payload_json, outcome, candidate_id, error_message) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [a.tenantId, batch.id, i + 1, JSON.stringify(r), outcome, cid, error]);
    }
    const skipped = n.duplicate_skipped + n.invalid_row;
    const done = (await tx.one(`UPDATE candidate_import_batches SET created_count = $2, reused_count = $3, skipped_count = $4, status = 'completed', completed_at = NOW() WHERE id = $1 RETURNING *`,
      [batch.id, n.created, n.reused, skipped]))!;
    await audit(tx, a, { type: 'import', id: batch.id, action: 'imported', summary: `Imported ${done.file_name}: ${n.created} new, ${n.reused} already known, ${skipped} skipped` });
    await emit(tx, a.tenantId, 'import', batch.id, 'candidate.csv_uploaded',
      { tenant_id: a.tenantId, batch_id: batch.id, total_rows: rows.length, created_count: n.created, reused_count: n.reused, skipped_count: skipped });
    return importAnswer(done, saved);
  });
  log('info', 'csv_import_completed', { batch_id: out.batch_id, total_rows: out.total_rows, created: out.created_count, reused: out.reused_count, skipped: out.skipped_count });
  return c.json(out, 201);
});

/** The signed-in recruiter's last import, for a screen whose answer was lost. */
candidates.get('/candidates/import-csv/latest', hiring, async (c) => c.json(await db(c, async (tx) => {
  const b = await tx.one('SELECT * FROM candidate_import_batches WHERE uploaded_by = $1 ORDER BY created_at DESC, id LIMIT 1', [actor(c).id]);
  if (!b) throw notFound('Import');
  return importAnswer(b, await tx.q('SELECT row_number, outcome, error_message, candidate_id FROM candidate_import_rows WHERE batch_id = $1 ORDER BY row_number', [b.id]));
})));

// ---- Erasure and retention (BR-7, BR-12) -----------------------------------------------------------
/** Deletes a stored file in the background, retried until it works. */
const deleteLater = (tx: Tx, tenantId: string, ref: string, key: string) => emit(tx, tenantId, 'file', ref, 'files.delete_requested', { key });

candidates.post('/candidates/:id/erase', staff('org_admin'), async (c) => {
  const a = actor(c);
  await db(c, async (tx) => {
    const p = await getCandidate(tx, id(c), true);
    // Everyone merged into this candidate, found before anything changes.
    const merged = (await tx.q(
      `WITH RECURSIVE m(id) AS (SELECT merged_candidate_id FROM candidate_merge_logs WHERE primary_candidate_id = $1
                                UNION SELECT l.merged_candidate_id FROM candidate_merge_logs l JOIN m ON l.primary_candidate_id = m.id)
       SELECT c.id FROM m JOIN candidates c ON c.id = m.id WHERE c.erased_at IS NULL`, [p.id])).map((r) => r.id);
    const files: { id: string; key: string }[] = [];
    for (const cid of [p.id, ...merged]) files.push(...await erase(tx, cid));
    await tx.q(`UPDATE interviews SET status = 'cancelled' WHERE candidate_id = $1 AND status IN ('invited','scheduled','reschedule_requested')`, [p.id]);
    await audit(tx, a, { type: 'candidate', id: p.id, action: 'erased', summary: 'Erased a candidate\'s personal data on request' });
    await emit(tx, a.tenantId, 'candidate', p.id, 'dpdp.erasure_requested', { tenant_id: a.tenantId, candidate_id: p.id });
    for (const f of files) await deleteLater(tx, a.tenantId, f.id, f.key);
  });
  return c.json({ ok: true });
});

/** BR-7 for one candidate. Returns the stored files to delete once the transaction has committed. */
export async function erase(tx: Tx, cid: string): Promise<{ id: string; key: string }[]> {
  const p = await tx.one('SELECT * FROM candidates WHERE id = $1', [cid]);
  if (!p) return [];
  const docs = await tx.q('DELETE FROM candidate_documents WHERE candidate_id = $1 RETURNING id, s3_key', [cid]);
  const media = await tx.q(`UPDATE room_media_assets SET deleted_at = NOW() WHERE deleted_at IS NULL AND interview_id IN (SELECT id FROM interviews WHERE candidate_id = $1) RETURNING id, s3_key`, [cid]);
  await tx.q('DELETE FROM interview_transcript_segments WHERE interview_id IN (SELECT id FROM interviews WHERE candidate_id = $1)', [cid]);
  await tx.q('DELETE FROM whiteboard_sessions WHERE interview_id IN (SELECT id FROM interviews WHERE candidate_id = $1)', [cid]);
  await tx.q('UPDATE interview_participants SET invite_token_hash = NULL WHERE candidate_id = $1', [cid]);
  await tx.q('DELETE FROM candidate_aliases WHERE candidate_id = $1', [cid]);
  await tx.q('UPDATE applications SET ai_match_rationale = NULL WHERE candidate_id = $1', [cid]);
  await forgetImportRows(tx, p.email, p.phone_e164);
  await tx.q('SELECT redact_candidate(id, full_name, email::text, phone_e164) FROM candidates WHERE id = $1', [cid]);
  await tx.q(
    `UPDATE candidates SET full_name = 'Erased candidate', email = 'erased-' || id || '@erased.invalid', phone_e164 = NULL, current_location = NULL, resume_summary = NULL,
       total_experience_yrs = NULL, parsed_profile_json = '{}', external_ats_ref = NULL, erased_at = NOW(), updated_at = NOW() WHERE id = $1`, [cid]);
  return [...docs, ...media].map((r) => ({ id: r.id, key: r.s3_key }));
}

/** Empties the company's import rows that hold this email or phone, whoever they were saved as. */
async function forgetImportRows(tx: Tx, email: string, phone: string | null) {
  const digits = phone ? phone.replace(/\D/g, '').slice(-10) : null;
  const maybe = await tx.q(
    `SELECT id, raw_payload_json FROM candidate_import_rows WHERE raw_payload_json::text NOT IN ('[]', '{}')
        AND (raw_payload_json::text ILIKE '%' || $1 || '%' OR ($2::text IS NOT NULL AND regexp_replace(raw_payload_json::text, '[^0-9]', '', 'g') LIKE '%' || $2 || '%'))`, [email, digits]);
  const ids = maybe.filter((r) => Object.values(r.raw_payload_json ?? {}).some((v) => cleanEmail(v) === email || (phone && cleanPhone(v) === phone))).map((r) => r.id);
  if (ids.length) await tx.q(`UPDATE candidate_import_rows SET raw_payload_json = '[]' WHERE id = ANY($1)`, [ids]);
}

/** BR-12: deletes resumes at their expires_at, and empties import rows retention_days after their batch. Called by the retention sweep. */
export async function expireCopies(): Promise<number> {
  let n = 0;
  for (const t of await withSystem((tx) => tx.q('SELECT tenant_id, retention_days FROM tenant_settings'))) {
    n += await withTenant(t.tenant_id, async (tx) => {
      const docs = await tx.q('DELETE FROM candidate_documents WHERE expires_at <= NOW() RETURNING id, candidate_id, s3_key');
      const people = [...new Set(docs.map((d) => d.candidate_id))];
      if (people.length) {
        await tx.q(`UPDATE candidates c SET parsed_profile_json = parsed_profile_json - 'summary' - 'work_history', updated_at = NOW()
                     WHERE c.id = ANY($1) AND NOT EXISTS (SELECT 1 FROM candidate_documents d WHERE d.candidate_id = c.id AND d.doc_type = 'resume')`, [people]);
      }
      for (const d of docs) await deleteLater(tx, t.tenant_id, d.id, d.s3_key);
      const rows = await tx.q(
        `UPDATE candidate_import_rows r SET raw_payload_json = '[]' FROM candidate_import_batches b
          WHERE b.id = r.batch_id AND b.created_at < NOW() - $1 * INTERVAL '1 day' AND r.raw_payload_json::text NOT IN ('[]', '{}') RETURNING r.id`, [t.retention_days]);
      return docs.length + rows.length;
    });
  }
  return n;
}
