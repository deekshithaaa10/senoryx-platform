import { z } from 'zod';
import { aiComplete } from '../../packages/server-kit/ai.ts';
import { withTenant, type Tx } from '../../packages/server-kit/db.ts';
import { AppError } from '../../packages/server-kit/errors.ts';
import { system } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { matchScore, normalizeSkill } from '../../packages/server-kit/matching.ts';
import { audit } from '../../packages/server-kit/records.ts';
import { FINAL, SHUT, rescoreCandidate } from './candidates-pipeline-service.ts';
import { aiOn } from './hiring-ai.ts';

// What S3 asks AI for, as background jobs: reading a resume (resume_parse) and scoring an application (match_score).
// The prompts are in Akhil's registry (db/migrations/401). Every answer is checked here before it is used.
// Logs carry ids, attempts and outcomes only, never resume text, names or contact details (NFR-2).

/** How long one attempt waits for AI, with both asks together (ERR-2). Tests may shorten it. */
export const limits = { attemptMs: 25_000, perImport: 5 };
/** These end a job at once, without retries (EC-8). */
const FATAL = ['INC_SYS_001', 'INC_AI_004', 'INC_AI_005'];
const fatal = (e: unknown) => e instanceof AppError && FATAL.includes(e.code);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** One attempt: asks AI, and once more if the answer is unusable. A router error ends the attempt (ERR-4). */
async function ask<T>(tenantId: string, prompt: string, answer: z.ZodType<T>, variables: Record<string, string>, ids: Record<string, string>): Promise<T> {
  const signal = AbortSignal.timeout(limits.attemptMs), started = Date.now();
  const late = new Promise<never>((_, no) => signal.addEventListener('abort', () => no(new AppError('INC_AI_001', 'AI took longer than 25 seconds.')), { once: true }));
  late.catch(() => undefined);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { text } = await Promise.race([aiComplete({ tenantId, prompt, variables, timeoutMs: Math.max(1000, limits.attemptMs - (Date.now() - started)) }), late]);
    let json: unknown;
    try { json = JSON.parse(String(text).replaceAll('\\u0000', '')); } catch { json = undefined; }
    const out = answer.safeParse(json);
    if (out.success) return out.data;
    log('warn', 'ai_answer_unusable', { prompt, attempt, ...ids });
  }
  throw new AppError('INC_AI_001', 'AI gave an answer that could not be used.');
}

// ---- Reading a resume (REQ-4, EC-8) ------------------------------------------------------------------
const short = (max: number) => z.string().trim().max(max);
const reading = z.object({
  summary: short(5000).nullable().optional(),
  skills: z.array(short(60).min(1)).max(60).default([]),
  total_experience_yrs: z.number().min(0).max(60).nullable().optional(),
  current_location: short(120).nullable().optional(),
  work_history: z.array(z.object({ title: short(200).nullish(), company: short(200).nullish(), years: z.number().min(0).max(60).nullish(), about: short(1000).nullish() })).max(30).default([]),
});

/** Marks a reading failed and asks for scoring, which waits for the reading to end (ERR-2). */
async function readingFailed(tenantId: string, documentId: string) {
  await withTenant(tenantId, async (tx) => {
    const d = await tx.one(`UPDATE candidate_documents SET parse_status = 'failed' WHERE id = $1 AND parse_status = 'pending' AND is_primary RETURNING candidate_id`, [documentId]);
    const c = d && await tx.one('SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL AND erased_at IS NULL', [d.candidate_id]);
    if (c) await rescoreCandidate(tx, c);
  });
}

/** The `parse_resume` job. Only the current primary resume of a candidate who is still there is read and saved (ERR-5). */
export async function readResumeJob(job: { tenant_id: string; attempts: number; max_attempts: number; payload_json: { document_id: string } }) {
  const ids = { document_id: job.payload_json.document_id, job_id: (job as any).id };
  const doc = await withTenant(job.tenant_id, (tx) => tx.one(
    `SELECT d.* FROM candidate_documents d JOIN candidates c ON c.id = d.candidate_id WHERE d.id = $1 AND d.is_primary AND d.parse_status = 'pending' AND c.deleted_at IS NULL AND c.erased_at IS NULL`,
    [ids.document_id]));
  if (!doc) return;
  const text = String(doc.extracted_text ?? '').trim();
  if (!text) return readingFailed(job.tenant_id, doc.id);
  if (!aiOn('candidates')) { // BR-13: a reading asked before AI was switched off stays unread, and the rules score the candidate
    await withTenant(job.tenant_id, async (tx) => {
      const c = await tx.one('SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL AND erased_at IS NULL', [doc.candidate_id]);
      if (c) await rescoreCandidate(tx, c);
    });
    return;
  }
  let r: z.infer<typeof reading>;
  try {
    r = await ask(job.tenant_id, 'resume_parse', reading, { resume_text: text.slice(0, 30_000) }, ids);
  } catch (e) {
    if (fatal(e) || job.attempts >= job.max_attempts) {
      log('warn', 'resume_reading_failed', { ...ids, code: (e as AppError).code ?? 'error', attempt: job.attempts });
      await readingFailed(job.tenant_id, doc.id);
      if (fatal(e)) return;
    }
    throw e;
  }
  await withTenant(job.tenant_id, async (tx) => {
    const d = await tx.one(`SELECT * FROM candidate_documents WHERE id = $1 AND is_primary AND parse_status = 'pending' FOR UPDATE`, [doc.id]);
    const c = d && await tx.one('SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL AND erased_at IS NULL FOR UPDATE', [d.candidate_id]);
    if (!d || !c) return; // the resume was replaced or deleted, or the candidate erased, while AI was reading
    const skills = [...new Set([...(c.parsed_profile_json?.skills ?? []), ...r.skills.map(normalizeSkill)])].slice(0, 60);
    const profile = { ...c.parsed_profile_json, skills, summary: r.summary ?? null, work_history: r.work_history };
    const now = (await tx.one(
      `UPDATE candidates SET parsed_profile_json = $2, total_experience_yrs = COALESCE(total_experience_yrs, $3), current_location = COALESCE(current_location, $4), updated_at = NOW()
        WHERE id = $1 RETURNING *`, [c.id, JSON.stringify(profile), r.total_experience_yrs ?? null, r.current_location ?? null]))!;
    await tx.q(`UPDATE candidate_documents SET parse_status = 'completed' WHERE id = $1`, [d.id]);
    await rescoreCandidate(tx, now);
  });
  log('info', 'resume_read', ids);
}

// ---- Scoring an application (REQ-4, ERR-2, ERR-4, ERR-5, BR-10) ---------------------------------------
const score = z.object({ score: z.number().int().min(0).max(100), reason: z.string().trim().min(1).max(500) });

/** What may be sent for scoring: skills, years and, once AI has read the primary resume, its summary and work history. Never who the person is. */
async function profileOf(tx: Tx, c: any) {
  const read = await tx.one(`SELECT 1 AS x FROM candidate_documents WHERE candidate_id = $1 AND doc_type = 'resume' AND is_primary AND parse_status = 'completed'`, [c.id]);
  const p = c.parsed_profile_json ?? {};
  return JSON.stringify({
    skills: p.skills ?? [], total_experience_yrs: c.total_experience_yrs ?? null,
    ...(read ? { summary: p.summary ?? null, work_history: (p.work_history ?? []).map((w: any) => ({ title: w.title ?? null, company: w.company ?? null, years: w.years ?? null, about: w.about ?? null })) } : {}),
  });
}
const APP = `SELECT a.*, to_jsonb(j) AS job, to_jsonb(c) AS cand FROM applications a JOIN jobs j ON j.id = a.job_id JOIN candidates c ON c.id = a.candidate_id WHERE a.id = $1`;
/** ERR-5: is this answer still wanted? */
async function wanted(tx: Tx, r: any, job: any) {
  if (!r || r.cand.deleted_at || r.cand.erased_at || FINAL.includes(r.stage) || SHUT.includes(r.job.status)) return false;
  const newer = await tx.one(
    `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM background_jobs WHERE job_type = 'score_application' AND payload_json->>'application_id' = $1 AND id <> $2 AND created_at > $3)
        OR EXISTS (SELECT 1 FROM outbox_events WHERE published_at IS NULL AND event_name = 'ai.match_score_requested' AND aggregate_id = $1::uuid)`, [r.id, job.id, job.created_at]);
  return !newer;
}
/** ERR-2: applications of one import are scored at most 5 at a time; the others wait their turn. */
async function waitTurn(job: any) {
  for (;;) {
    const ahead = await withTenant(job.tenant_id, (tx) => tx.one(
      `SELECT count(*)::int AS n FROM background_jobs WHERE job_type = 'score_application' AND status = 'running' AND payload_json->>'batch_id' = $1
          AND (locked_at, id) < ($2::timestamptz, $3::uuid)`, [job.payload_json.batch_id, job.locked_at, job.id]));
    if (ahead!.n < limits.perImport) return;
    await sleep(200);
  }
}
/** AI gave up: the rules score stays, or replaces an older AI score (ERR-2). */
async function gaveUp(job: any) {
  await withTenant(job.tenant_id, async (tx) => {
    const r: any = await tx.one(`${APP} FOR UPDATE OF a`, [job.payload_json.application_id]);
    if (!(await wanted(tx, r, job))) return;
    const m = matchScore(r.job, { skills: r.cand.parsed_profile_json?.skills ?? [], years: r.cand.total_experience_yrs ?? null });
    await tx.q(`UPDATE applications SET ai_match_score = $2, ai_match_rationale = $3, ai_match_status = 'rules' WHERE id = $1`, [r.id, m.score, m.score == null ? null : m.why]);
  });
}

/** The `score_application` job. */
export async function scoreApplicationJob(job: any) {
  const ids = { application_id: job.payload_json.application_id, job_id: job.id };
  const input = await withTenant(job.tenant_id, async (tx) => {
    const r: any = await tx.one(APP, [ids.application_id]);
    if (!(await wanted(tx, r, job))) return null;
    return {
      job_title: r.job.title, jd_text: r.job.jd_raw_text ?? '', must_have_skills: (r.job.must_have_skills ?? []).join(', '),
      nice_to_have_skills: (r.job.nice_to_have_skills ?? []).join(', '), profile: await profileOf(tx, r.cand),
    };
  });
  if (!input) return;
  if (!aiOn('candidates')) return gaveUp(job); // BR-13: a scoring asked before AI was switched off keeps the rules score
  if (job.payload_json.batch_id) await waitTurn(job);
  let s: z.infer<typeof score>;
  try {
    s = await ask(job.tenant_id, 'match_score', score, input, ids);
  } catch (e) {
    if (fatal(e) || job.attempts >= job.max_attempts) {
      log('warn', 'ai_scoring_gave_up', { ...ids, code: (e as AppError).code ?? 'error', attempt: job.attempts });
      await gaveUp(job);
      if (fatal(e)) return;
    }
    throw e;
  }
  await withTenant(job.tenant_id, async (tx) => {
    const r: any = await tx.one(`${APP} FOR UPDATE OF a`, [ids.application_id]);
    if (!(await wanted(tx, r, job))) return; // too late: the answer is not saved (ERR-5)
    await tx.q(`UPDATE applications SET ai_match_score = $2, ai_match_rationale = $3, ai_match_status = 'ai' WHERE id = $1`, [r.id, s.score, s.reason]);
    await audit(tx, system(job.tenant_id), { type: 'candidate', id: r.candidate_id, action: 'scored', summary: `AI scored the application for ${r.job.title}: ${s.score} out of 100` });
  });
  log('info', 'application_scored', ids);
}
