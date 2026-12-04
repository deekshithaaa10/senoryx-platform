import { z } from 'zod';
import { config } from '../../packages/server-kit/config.ts';
import type { Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { readStored, send, store, textOf, upload } from '../../packages/server-kit/files.ts';
import { HIRING, actor, body, db, id, service, staff } from '../../packages/server-kit/http.ts';
import { matchScore, normalizeSkill, readJobDescription } from '../../packages/server-kit/matching.ts';
import { audit, emit } from '../../packages/server-kit/records.ts';

export const jobs = service();
const hiring = staff(...HIRING);

const skills = z.array(z.string().trim().min(1).max(60)).max(40).transform((xs) => [...new Set(xs.map(normalizeSkill))]);
const num = z.number().min(0).nullable();
const mode = z.enum(['ai_voice', 'ai_avatar', 'human_video']);
const round = z.object({
  title: z.string().trim().min(2).max(120), interview_mode: mode, interviewer_pool: z.enum(['internal', 'external', 'either']).nullable().default('internal'),
  duration_minutes: z.number().int().min(10).max(90).default(45), passing_score: z.number().int().min(0).max(100).default(70),
});
const jobFields = z.object({
  title: z.string().trim().min(2, 'Enter a job title.').max(160), department: z.string().trim().max(80).nullable(), location: z.string().trim().max(120).nullable(),
  work_mode: z.enum(['onsite', 'hybrid', 'remote']).nullable(), employment_type: z.enum(['full_time', 'contract', 'internship', 'part_time']),
  experience_min_yrs: num, experience_max_yrs: num, ctc_min_inr: num, ctc_max_inr: num,
  positions_target: z.number().int().min(1).max(999), benchmark_score: z.number().int().min(0).max(100),
  jd_raw_text: z.string().trim().min(20, 'Add at least a sentence or two.').max(30000), must_have_skills: skills, nice_to_have_skills: skills,
  urgency: z.enum(['standard', 'urgent']), target_fill_date: z.iso.date().nullable(), status: z.enum(['draft', 'open', 'paused', 'filled', 'closed']),
});
const ranges = (b: any) => {
  if (b.experience_min_yrs != null && b.experience_max_yrs != null && b.experience_min_yrs > b.experience_max_yrs) throw new AppError('INC_SYS_001', 'The lowest experience is higher than the highest.');
  if (b.ctc_min_inr != null && b.ctc_max_inr != null && b.ctc_min_inr > b.ctc_max_inr) throw new AppError('INC_SYS_001', 'The lowest salary is higher than the highest.');
};

jobs.get('/jobs', hiring, async (c) => {
  const { search = '', status = '' } = c.req.query();
  return c.json(await db(c, (tx) => tx.q(
    `SELECT j.id, j.title, j.department, j.location, j.work_mode, j.status, j.urgency, j.benchmark_score, j.positions_target, j.created_at, j.target_fill_date,
            (SELECT COUNT(*)::int FROM applications a WHERE a.job_id = j.id AND a.stage NOT IN ('rejected','withdrawn')) AS candidates,
            (SELECT COUNT(*)::int FROM applications a WHERE a.job_id = j.id AND a.stage = 'hired') AS hired,
            (SELECT COUNT(*)::int FROM job_round_questions q WHERE q.job_id = j.id) AS questions,
            COALESCE((SELECT json_agg(json_build_object('title', r.title, 'mode', r.interview_mode, 'kit', r.kit_status) ORDER BY r.round_order) FROM job_rounds r WHERE r.job_id = j.id), '[]') AS rounds
       FROM jobs j WHERE j.deleted_at IS NULL AND ($1 = '' OR j.title ILIKE '%' || $1 || '%' OR j.department ILIKE '%' || $1 || '%') AND ($2 = '' OR j.status = $2)
      ORDER BY array_position(ARRAY['open','draft','paused','filled','closed'], j.status), j.urgency DESC, j.created_at DESC`, [search.trim(), status])));
});

/** Reads a description (pasted or uploaded) and suggests field values. Nothing is saved. */
jobs.post('/jobs/parse-jd', hiring, async (c) => {
  let text: string;
  if (c.req.header('content-type')?.includes('multipart')) {
    text = await textOf(await upload(c, ['txt', 'pdf', 'docx'], 'INC_JOB_002'));
    if (text.length < 20) throw new AppError('INC_JOB_002', 'No text could be read from that file. If it is a scan, paste the text instead.');
  } else text = (await body(c, z.object({ text: z.string().trim().min(20, 'Paste more of the job description first.').max(30000) }))).text;
  return c.json({ text: text.slice(0, 30000), ...readJobDescription(text) });
});

jobs.post('/jobs', hiring, async (c) => {
  const b = await body(c, jobFields.partial().required({ title: true, jd_raw_text: true }).extend({ rounds: z.array(round).max(8).default([]) }));
  ranges(b);
  const a = actor(c);
  const job = await db(c, async (tx) => {
    const { rounds, ...f } = b;
    const cols = Object.entries(f).filter(([, v]) => v !== undefined);
    const j = (await tx.one(
      `INSERT INTO jobs (tenant_id, created_by, jd_parsed_json, ${cols.map(([k]) => k).join(', ')}) VALUES ($1,$2,$3,${cols.map((_, i) => `$${i + 4}`).join(',')}) RETURNING *`,
      [a.tenantId, a.id, JSON.stringify(readJobDescription(b.jd_raw_text)), ...cols.map(([, v]) => v)]))!;
    for (const [i, r] of rounds.entries()) await addRound(tx, a.tenantId, j.id, i + 1, r);
    await tx.q('INSERT INTO job_scoreboard_configs (job_id, tenant_id, min_pass_score) VALUES ($1,$2,$3)', [j.id, a.tenantId, j.benchmark_score]);
    await audit(tx, a, { type: 'job', id: j.id, action: 'created', summary: `Created the job ${j.title}` });
    await emit(tx, a.tenantId, 'job', j.id, 'job.created', { title: j.title });
    return j;
  });
  return c.json(job, 201);
});

const addRound = (tx: Tx, tenantId: string, jobId: string, order: number, r: z.infer<typeof round>) => tx.one(
  `INSERT INTO job_rounds (tenant_id, job_id, round_order, title, interview_mode, interviewer_pool, duration_minutes, passing_score) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
  [tenantId, jobId, order, r.title, r.interview_mode, r.interviewer_pool, r.duration_minutes, r.passing_score]);

async function getJob(tx: Tx, jobId: string) {
  const j = await tx.one('SELECT * FROM jobs WHERE id = $1 AND deleted_at IS NULL', [jobId]);
  if (!j) throw new AppError('INC_JOB_001');
  return j;
}
/** Once a round has been used for an interview, its setup is frozen so past results stay comparable. */
async function assertUnused(tx: Tx, where: 'job_id' | 'round_id', value: string, what: string) {
  const n = await tx.one(`SELECT COUNT(*)::int AS n FROM interviews WHERE ${where} = $1 AND status <> 'cancelled'`, [value]);
  if (n!.n) throw new AppError('INC_JOB_003', `${what} because interviews have already been scheduled for it.`);
}

jobs.get('/jobs/:id', hiring, async (c) => c.json(await db(c, async (tx) => {
  const j = await getJob(tx, id(c));
  const [rounds, questions, documents] = [
    await tx.q(`SELECT r.*, (SELECT COUNT(*)::int FROM interviews i WHERE i.round_id = r.id AND i.status <> 'cancelled') AS interviews FROM job_rounds r WHERE job_id = $1 ORDER BY round_order`, [j.id]),
    await tx.q('SELECT * FROM job_round_questions WHERE job_id = $1 ORDER BY question_order, created_at', [j.id]),
    await tx.q('SELECT id, file_name, file_size_bytes, created_at FROM job_documents WHERE job_id = $1 ORDER BY created_at DESC', [j.id]),
  ];
  return { ...j, rounds: rounds.map((r) => ({ ...r, questions: questions.filter((q) => q.round_id === r.id) })), documents };
})));

jobs.patch('/jobs/:id', hiring, async (c) => {
  const b = await body(c, jobFields.partial().extend({ version: z.number().int().optional() }));
  const a = actor(c);
  return c.json(await db(c, async (tx) => {
    const before = await getJob(tx, id(c));
    const { version, ...f } = b;
    ranges({ ...before, ...f });
    const cols = Object.entries(f).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(before[k]));
    if (!cols.length) return before;
    const j = await tx.one(
      `UPDATE jobs SET ${cols.map(([k], i) => `${k} = $${i + 3}`).join(', ')}, version = version + 1, updated_at = NOW() WHERE id = $1 AND ($2::int IS NULL OR version = $2) RETURNING *`,
      [before.id, version ?? null, ...cols.map(([, v]) => v)]);
    if (!j) throw new AppError('INC_QUEUE_002', 'Someone else changed this job. Reload the page and try again.');
    const names = cols.map(([k]) => k.replace('jd_raw_text', 'description').replaceAll('_', ' ')).join(', ');
    await audit(tx, a, {
      type: 'job', id: j.id, action: 'updated', summary: f.status && f.status !== before.status ? `Changed the job status to ${f.status}` : `Updated ${names}`,
      before: Object.fromEntries(cols.map(([k]) => [k, before[k]])), after: Object.fromEntries(cols),
    });
    if (cols.some(([k]) => ['must_have_skills', 'nice_to_have_skills', 'experience_min_yrs'].includes(k))) await rematch(tx, j);
    return j;
  }));
});

/** Match scores follow the job's skills, so they are recomputed when those change. */
async function rematch(tx: Tx, job: any) {
  for (const a of await tx.q('SELECT a.id, c.parsed_profile_json, c.total_experience_yrs FROM applications a JOIN candidates c ON c.id = a.candidate_id WHERE a.job_id = $1', [job.id])) {
    const m = matchScore(job, { skills: a.parsed_profile_json?.skills ?? [], years: a.total_experience_yrs });
    await tx.q('UPDATE applications SET ai_match_score = $2, ai_match_rationale = $3 WHERE id = $1', [a.id, m.score, m.why]);
  }
}

jobs.post('/jobs/:id/documents', hiring, async (c) => {
  const f = await upload(c, ['txt', 'pdf', 'docx'], 'INC_JOB_002');
  const a = actor(c);
  const row = await db(c, async (tx) => {
    const j = await getJob(tx, id(c));
    const key = await store(a.tenantId, `jobs/${j.id}`, f);
    const d = await tx.one(
      `INSERT INTO job_documents (tenant_id, job_id, file_name, mime_type, file_size_bytes, s3_bucket, s3_key, parse_status, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'completed',$8) RETURNING id, file_name`,
      [a.tenantId, j.id, f.name, f.mime, f.data.length, config.bucket, key, a.id]);
    await audit(tx, a, { type: 'job', id: j.id, action: 'file_added', summary: `Attached ${f.name}` });
    await emit(tx, a.tenantId, 'job', j.id, 'job.jd_uploaded', { file: f.name });
    return d;
  });
  return c.json(row, 201);
});
jobs.get('/job-documents/:id', hiring, async (c) => {
  const d = await db(c, (tx) => tx.one('SELECT * FROM job_documents WHERE id = $1', [id(c)]));
  if (!d) throw notFound('File');
  return send(c, await readStored(d.s3_key), d.file_name, d.mime_type);
});

// ---- Rounds --------------------------------------------------------------------
jobs.post('/jobs/:id/rounds', hiring, async (c) => {
  const b = await body(c, round);
  return c.json(await db(c, async (tx) => {
    const j = await getJob(tx, id(c));
    const next = await tx.one('SELECT COALESCE(MAX(round_order), 0)::int + 1 AS n FROM job_rounds WHERE job_id = $1', [j.id]);
    if (next!.n > 8) throw new AppError('INC_SYS_001', 'A job can have up to 8 rounds.');
    const r = await addRound(tx, actor(c).tenantId, j.id, next!.n, b);
    await audit(tx, actor(c), { type: 'job', id: j.id, action: 'round_added', summary: `Added the round ${b.title}` });
    return r;
  }), 201);
});

jobs.put('/jobs/:id/rounds/order', hiring, async (c) => {
  const b = await body(c, z.object({ ids: z.array(z.uuid()).min(1) }));
  await db(c, async (tx) => {
    const j = await getJob(tx, id(c));
    await assertUnused(tx, 'job_id', j.id, 'The round order cannot change');
    const have = (await tx.q('SELECT id FROM job_rounds WHERE job_id = $1', [j.id])).map((r) => r.id);
    if (have.length !== b.ids.length || !have.every((x) => b.ids.includes(x))) throw new AppError('INC_SYS_001', 'The list of rounds has changed. Reload the page.');
    await tx.q('UPDATE job_rounds SET round_order = round_order + 100 WHERE job_id = $1', [j.id]); // step aside so the unique order never clashes
    for (const [i, rid] of b.ids.entries()) await tx.q('UPDATE job_rounds SET round_order = $2 WHERE id = $1', [rid, i + 1]);
    await audit(tx, actor(c), { type: 'job', id: j.id, action: 'rounds_reordered', summary: 'Changed the order of the interview rounds' });
  });
  return c.json({ ok: true });
});

const getRound = async (tx: Tx, rid: string) => {
  const r = await tx.one('SELECT * FROM job_rounds WHERE id = $1', [rid]);
  if (!r) throw notFound('Round');
  return r;
};
jobs.patch('/rounds/:id', hiring, async (c) => {
  const b = await body(c, round.partial().extend({ kit_status: z.enum(['draft', 'in_review', 'approved']).optional() }));
  return c.json(await db(c, async (tx) => {
    const r = await getRound(tx, id(c));
    if (b.interview_mode && b.interview_mode !== r.interview_mode) await assertUnused(tx, 'round_id', r.id, 'The interview type cannot change');
    if (b.kit_status && b.kit_status !== 'approved' && r.kit_status === 'approved') await assertUnused(tx, 'round_id', r.id, 'The questions cannot be reopened');
    if (b.kit_status === 'approved') {
      const q = await tx.one('SELECT COUNT(*)::int AS n FROM job_round_questions WHERE round_id = $1', [r.id]);
      if (!q!.n) throw new AppError('INC_JOB_003', 'Add at least one question before approving this round.');
    }
    const cols = Object.entries(b).filter(([, v]) => v !== undefined);
    const out = cols.length ? await tx.one(`UPDATE job_rounds SET ${cols.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, [r.id, ...cols.map(([, v]) => v)]) : r;
    await audit(tx, actor(c), { type: 'job', id: r.job_id, action: 'round_updated', summary: b.kit_status === 'approved' ? `Approved the questions for ${r.title}` : `Updated the round ${r.title}`, after: b });
    return out;
  }));
});
jobs.delete('/rounds/:id', hiring, async (c) => {
  await db(c, async (tx) => {
    const r = await getRound(tx, id(c));
    await assertUnused(tx, 'round_id', r.id, 'This round cannot be removed');
    await tx.q('DELETE FROM job_rounds WHERE id = $1', [r.id]);
    await tx.q('UPDATE job_rounds SET round_order = round_order + 100 WHERE job_id = $1 AND round_order > $2', [r.job_id, r.round_order]);
    await tx.q('UPDATE job_rounds SET round_order = round_order - 101 WHERE job_id = $1 AND round_order > 100', [r.job_id]);
    await audit(tx, actor(c), { type: 'job', id: r.job_id, action: 'round_removed', summary: `Removed the round ${r.title}` });
  });
  return c.json({ ok: true });
});

// ---- Questions -------------------------------------------------------------------
const question = z.object({
  question_type: z.enum(['standard', 'technical', 'behavioral', 'coding', 'system_design', 'custom']).default('technical'),
  question_text: z.string().trim().min(5, 'Write the question.').max(2000), sample_answer: z.string().trim().max(4000).default(''), scoring_rubric: z.string().trim().max(4000).nullable().default(null),
});

/** Questions are copied into the round, so later edits to the bank never change a round. */
async function addQuestions(tx: Tx, tenantId: string, r: any, list: any[]) {
  if (r.kit_status === 'approved') throw new AppError('INC_JOB_003', 'These questions are approved. Reopen the round to change them.');
  let n = (await tx.one('SELECT COALESCE(MAX(question_order), 0)::int AS n FROM job_round_questions WHERE round_id = $1', [r.id]))!.n;
  for (const q of list) {
    await tx.q(
      `INSERT INTO job_round_questions (tenant_id, job_id, round_id, source_bank_id, question_order, question_type, source_origin, question_text, sample_answer, scoring_rubric) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [tenantId, r.job_id, r.id, q.bank_id ?? null, ++n, q.question_type, q.origin, q.question_text, q.sample_answer || null, q.scoring_rubric ?? null]);
  }
}

jobs.post('/rounds/:id/questions', hiring, async (c) => {
  const b = await body(c, z.union([z.object({ bank_ids: z.array(z.uuid()).min(1).max(30) }), question]));
  const a = actor(c);
  await db(c, async (tx) => {
    const r = await getRound(tx, id(c));
    const list = 'bank_ids' in b
      ? (await tx.q(`SELECT * FROM question_bank WHERE id = ANY($1::uuid[]) AND is_active AND id NOT IN (SELECT source_bank_id FROM job_round_questions WHERE round_id = $2 AND source_bank_id IS NOT NULL)`, [b.bank_ids, r.id]))
        .map((q) => ({ ...q, bank_id: q.id, origin: 'question_bank' }))
      : [{ ...b, origin: 'manual' }];
    await addQuestions(tx, a.tenantId, r, list);
    if (list.length) await audit(tx, a, { type: 'job', id: r.job_id, action: 'question_added', summary: `Added ${list.length === 1 ? 'a question' : `${list.length} questions`} to ${r.title}` });
  });
  return c.json({ ok: true }, 201);
});

/** Picks questions for this job's skills: from the bank first, then a standard prompt per skill not covered. */
jobs.post('/rounds/:id/suggest', hiring, async (c) => {
  const a = actor(c);
  const added = await db(c, async (tx) => {
    const r = await getRound(tx, id(c));
    const j = await getJob(tx, r.job_id);
    const want: string[] = [...j.must_have_skills, ...j.nice_to_have_skills];
    const existing = await tx.q('SELECT question_text, source_bank_id FROM job_round_questions WHERE job_id = $1', [j.id]);
    const bank = await tx.q(
      `SELECT *, (SELECT COUNT(*)::int FROM unnest(skill_tags) t WHERE t = ANY($1::text[])) AS hits FROM question_bank
        WHERE is_active AND skill_tags && $1::text[] AND NOT (id = ANY($2::uuid[])) ORDER BY tenant_id NULLS LAST, hits DESC LIMIT 4`,
      [want, existing.map((q) => q.source_bank_id).filter(Boolean)]);
    const covered = new Set([...bank.flatMap((q) => q.skill_tags as string[])]);
    const asked = existing.map((q) => q.question_text).join('\n');
    const list: any[] = bank.map((q) => ({ ...q, bank_id: q.id, origin: 'question_bank' }));
    for (const s of want) {
      if (list.length >= 5) break;
      if (covered.has(s) || asked.includes(`with ${s}`)) continue;
      list.push({
        origin: 'jd_parsed', question_type: 'technical', question_text: `Tell me about the hardest problem you have solved with ${s}. What options did you consider, and what happened?`,
        sample_answer: `A strong answer names a specific problem, explains why ${s} was the right choice and what else was considered, describes the candidate's own part, and gives a measurable result.`,
      });
    }
    if (!list.length) throw new AppError('INC_SYS_001', want.length ? 'No more suggestions for this job\'s skills. Write your own or pick from the question bank.' : 'Add skills to the job first, so there is something to base questions on.', undefined, 409);
    await addQuestions(tx, a.tenantId, r, list);
    await audit(tx, a, { type: 'job', id: j.id, action: 'question_added', summary: `Added ${list.length} suggested questions to ${r.title}` });
    return list.length;
  });
  return c.json({ added }, 201);
});

jobs.patch('/questions/:id', hiring, async (c) => {
  const b = await body(c, question);
  await db(c, async (tx) => {
    const q = await editable(tx, id(c));
    await tx.q('UPDATE job_round_questions SET question_type = $2, question_text = $3, sample_answer = $4, scoring_rubric = $5 WHERE id = $1', [q.id, b.question_type, b.question_text, b.sample_answer, b.scoring_rubric]);
    await audit(tx, actor(c), { type: 'job', id: q.job_id, action: 'question_updated', summary: `Edited a question in ${q.round}`, before: { question_text: q.question_text }, after: { question_text: b.question_text } });
  });
  return c.json({ ok: true });
});
jobs.delete('/questions/:id', hiring, async (c) => {
  await db(c, async (tx) => {
    const q = await editable(tx, id(c));
    await tx.q('DELETE FROM job_round_questions WHERE id = $1', [q.id]);
    await audit(tx, actor(c), { type: 'job', id: q.job_id, action: 'question_removed', summary: `Removed a question from ${q.round}`, before: { question_text: q.question_text } });
  });
  return c.json({ ok: true });
});
async function editable(tx: Tx, qid: string) {
  const q = await tx.one('SELECT q.*, r.title AS round, r.kit_status FROM job_round_questions q JOIN job_rounds r ON r.id = q.round_id WHERE q.id = $1', [qid]);
  if (!q) throw notFound('Question');
  if (q.kit_status === 'approved') throw new AppError('INC_JOB_003', 'These questions are approved. Reopen the round to change them.');
  return q;
}

const bankFields = question.extend({ difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'), skill_tags: skills.default([]), sample_answer: z.string().trim().min(5, 'Describe what a good answer covers.').max(4000) });
jobs.get('/question-bank', hiring, async (c) => {
  const { search = '', type = '' } = c.req.query();
  return c.json(await db(c, (tx) => tx.q(
    `SELECT * FROM question_bank WHERE is_active AND ($1 = '' OR question_text ILIKE '%' || $1 || '%' OR EXISTS (SELECT 1 FROM unnest(skill_tags) t WHERE t ILIKE '%' || $1 || '%')) AND ($2 = '' OR question_type = $2)
      ORDER BY tenant_id NULLS LAST, created_at DESC LIMIT 300`, [search.trim(), type])));
});
jobs.post('/question-bank', hiring, async (c) => {
  const b = await body(c, bankFields);
  const a = actor(c);
  return c.json(await db(c, async (tx) => {
    const q = (await tx.one(
      `INSERT INTO question_bank (tenant_id, question_type, difficulty, skill_tags, question_text, sample_answer, scoring_rubric, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [a.tenantId, b.question_type, b.difficulty, b.skill_tags, b.question_text, b.sample_answer, b.scoring_rubric, a.id]))!;
    await audit(tx, a, { type: 'question_bank', id: q.id, action: 'created', summary: 'Added a question to the question bank' });
    return q;
  }), 201);
});
jobs.patch('/question-bank/:id', hiring, async (c) => {
  const b = await body(c, bankFields.partial().extend({ is_active: z.boolean().optional() }));
  const a = actor(c);
  await db(c, async (tx) => {
    const cols = Object.entries(b).filter(([, v]) => v !== undefined);
    const q = cols.length && await tx.one(`UPDATE question_bank SET ${cols.map(([k], i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE id = $1 AND tenant_id = $2 RETURNING id`, [id(c), a.tenantId, ...cols.map(([, v]) => v)]);
    if (!q) throw notFound('Question');
    await audit(tx, a, { type: 'question_bank', id: q.id, action: 'updated', summary: b.is_active === false ? 'Removed a question from the question bank' : 'Edited a question in the question bank' });
  });
  return c.json({ ok: true });
});
