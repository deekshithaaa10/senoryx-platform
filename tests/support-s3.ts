// Shared by the S3 tests: runs the background jobs the way the server does, reads S3's tables, and catches log lines.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { book, Client, dataDir, is, approve, newJob, round, withSystem, withTenant, type World } from './support.ts';

export const { relayOutbox, runJobs, retention } = await import('../services/workers/index.ts');
export const pipeline = await import('../services/core-node/candidates-pipeline-service.ts');
export const { system } = await import('../packages/server-kit/http.ts');
export const { matchScore } = await import('../packages/server-kit/matching.ts');

export const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** Runs relay and jobs with `loops` workers side by side, as several servers would, until `done()` says so. */
export async function work(done: () => Promise<unknown> | unknown, { loops = 1, timeoutMs = 60_000 } = {}) {
  const end = Date.now() + timeoutMs;
  let stop = false, failure: unknown;
  const worker = async () => {
    while (!stop) {
      try { await relayOutbox(); await runJobs(1); } catch (e) { failure = e; }
      await sleep(50);
    }
  };
  const workers = Array.from({ length: loops }, worker);
  try {
    while (!(await done())) {
      if (failure) throw failure;
      if (Date.now() > end) throw new Error(`still waiting after ${timeoutMs / 1000} s`);
      await sleep(50);
    }
  } finally { stop = true; await Promise.all(workers); }
}
/** Nothing waiting to be relayed, and no job ready or running. A job waiting for its retry time does not count. */
export const idle = async () => !(await withSystem((tx) => tx.one(
  `SELECT 1 AS x FROM outbox_events WHERE published_at IS NULL
   UNION ALL SELECT 1 FROM background_jobs WHERE status = 'running' OR (status IN ('queued', 'retrying') AND run_after <= NOW()) LIMIT 1`)));
export const drain = (o?: { loops?: number; timeoutMs?: number }) => work(idle, o);
/** One pass, as one tick of the server's worker: every event relayed and every ready job tried once. */
export async function tick() { await relayOutbox(); await runJobs(); }

export const one = (tenant: string, sql: string, params: unknown[] = []): Promise<any> => withTenant(tenant, (tx) => tx.one(sql, params));
export const rows = (tenant: string, sql: string, params: unknown[] = []): Promise<any[]> => withTenant(tenant, (tx) => tx.q(sql, params));
export const sys = (sql: string, params: unknown[] = []): Promise<any[]> => withSystem((tx) => tx.q(sql, params));
/** Runs SQL as the database's owner. Only for test set-up, such as a trigger that makes a save fail. */
export const asOwner = (...sql: string[]) => withSystem(async (tx) => { await tx.q('RESET ROLE'); for (const s of sql) await tx.q(s); });
export const count = async (tenant: string, table: string, where = 'TRUE', params: unknown[] = []) =>
  (await one(tenant, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params)).n as number;
/** Rows of each table, to show that nothing changed. */
export const snapshot = (tenant: string, tables: string[]) =>
  withTenant(tenant, async (tx) => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await tx.q(`SELECT * FROM ${t} ORDER BY id`)]))));
export const outbox = async (tenant: string, name: string) => (await one(tenant, 'SELECT count(*)::int AS n FROM outbox_events WHERE event_name = $1', [name])).n as number;
export const audits = async (tenant: string) => (await one(tenant, 'SELECT count(*)::int AS n FROM entity_audit_logs')).n as number;

export const candidate = (tenant: string, id: string) => one(tenant, 'SELECT * FROM candidates WHERE id = $1', [id]);
export const application = (tenant: string, id: string) => one(tenant, 'SELECT * FROM applications WHERE id = $1', [id]);
export const documentsOf = (tenant: string, candidateId: string) => rows(tenant, 'SELECT * FROM candidate_documents WHERE candidate_id = $1 ORDER BY created_at', [candidateId]);
export const jobsFor = (type: string, key: string, value: string) =>
  sys(`SELECT * FROM background_jobs WHERE job_type = $1 AND payload_json->>$2 = $3 ORDER BY created_at`, [type, key, value]);
/** Sets columns directly, for set-up the API would refuse, such as a stage reached long ago. */
export const set = (tenant: string, table: string, id: string, values: Record<string, unknown>) => withTenant(tenant, (tx) =>
  tx.q(`UPDATE ${table} SET ${Object.keys(values).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(values)]));

let n = 0;
/** A new person with their own email. */
export async function person(c: Client, extra: Record<string, unknown> = {}) {
  const k = ++n;
  return is(await c.post('/candidates', { full_name: `Test Person ${k}`, email: `s3.person${k}@mail.example`, ...extra }), 201);
}
export const attach = async (c: Client, candidateId: string, jobId: string) => is(await c.post('/applications', { candidate_id: candidateId, job_id: jobId }), 201);

/** What a good resume reading looks like. It holds no name, contact details or school, as the prompt asks. */
export const READING = {
  summary: 'Builds backend services with Node.js and PostgreSQL for payment teams.', skills: ['Node.js', 'PostgreSQL'], total_experience_yrs: 6, current_location: 'Pune',
  work_history: [{ title: 'Backend Engineer', company: 'Acme Payments', years: 4, about: 'APIs and data pipelines.' }],
};
/** A candidate whose resume was uploaded and read by AI, as S3 leaves it. */
export async function readResume(tenant: string, candidateId: string, reading = READING, text = 'Backend engineer. Node.js and PostgreSQL.') {
  await withTenant(tenant, async (tx) => {
    await tx.q('UPDATE candidate_documents SET is_primary = FALSE WHERE candidate_id = $1', [candidateId]);
    await tx.q(`INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, mime_type, file_size_bytes, s3_bucket, s3_key, extracted_text, is_primary, parse_status, expires_at)
                VALUES ($1, $2, 'resume.txt', 'text/plain', $3, 'local', $4, $5, TRUE, 'completed', NOW() + INTERVAL '90 days')`,
      [tenant, candidateId, text.length, `${tenant}/candidates/${candidateId}/seeded-${++n}.txt`, text]);
    await tx.q('UPDATE candidates SET parsed_profile_json = $2, total_experience_yrs = $3 WHERE id = $1',
      [candidateId, JSON.stringify({ skills: reading.skills, summary: reading.summary, work_history: reading.work_history }), reading.total_experience_yrs]);
  });
}

/** Where a stored file lives on disk (packages/server-kit/files.ts). */
export const onDisk = (key: string) => resolve(dataDir, 'files', key);
/** The files stored for a candidate. */
export function storedFor(tenant: string, candidateId: string): string[] {
  const dir = onDisk(`${tenant}/candidates/${candidateId}`);
  return existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : [];
}

/** Every line the app logs while `fn` runs. */
export async function logged<T>(fn: () => Promise<T>): Promise<{ out: T; lines: string[] }> {
  const lines: string[] = [], { log, error, warn, info } = console;
  console.log = console.error = console.warn = console.info = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try { return { out: await fn(), lines }; } finally { Object.assign(console, { log, error, warn, info }); }
}

/** A job with an approved first round, so interviews can be booked on it. */
export async function bookable(c: Client) {
  const j = await newJob(c), r = await round(c, j.id);
  await approve(c, r.id);
  return { job: j, round: r };
}
let hour = 0;
/** Books an interview for an application, each at its own time. */
export async function interview(w: World, applicationId: string, roundId: string, interviewer: string) {
  const starts = new Date(Date.now() + (40 + ++hour) * 86_400_000); starts.setUTCHours(6, 0, 0, 0);
  return is(await w.jordan.post('/interviews', { application_id: applicationId, round_id: roundId, interviewer_user_id: interviewer, starts_at: starts.toISOString() }), 201);
}
export { book };

/** Signs in as the candidate with the interview link they were sent, as the room does. */
export async function candidatePass(tenant: string, email: string) {
  await drain();
  const m = await one(tenant, `SELECT body FROM local_messages WHERE recipient = $1 AND channel = 'email' ORDER BY created_at DESC LIMIT 1`, [email]);
  const token = m!.body.match(/\/i\/([\w-]+)/)[1] as string, guest = new Client();
  const { devCode } = is(await guest.post(`/candidate-auth/${token}/send`), 200);
  is(await guest.post(`/candidate-auth/${token}/verify`, { code: devCode }), 200);
  return guest;
}

/** A CSV line. Values with a comma are quoted. */
export const line = (...v: unknown[]) => v.map((x) => (x == null ? '' : /[",\n]/.test(String(x)) ? `"${String(x).replaceAll('"', '""')}"` : String(x))).join(',');
export const importCsv = (c: Client, text: string, jobId?: string) => c.post('/candidates/import-csv', { text, file_name: 'people.csv', ...(jobId ? { job_id: jobId } : {}) });
