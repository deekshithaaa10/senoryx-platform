// Shared by the S2 tests. Runs the real app against a real Postgres in memory, signed in as the sample people.
import assert from 'node:assert/strict';
import { basename } from 'node:path';

// Test files run side by side, so each keeps its uploads in its own folder.
process.env.DATA_DIR = `.data/test-${basename(process.argv[1] ?? 'support', '.test.ts')}`;
// AI for jobs and candidates is off on a server until each eval passes (S2 BR-11, S3 BR-13). Tests run with it on, except the two that turn it off.
process.env.AI_JOBS = 'on';
process.env.AI_CANDIDATES = 'on';
// Every file gets its own database in memory. tests/s3-postgres.test.ts alone asks for the PostgreSQL in TEST_DATABASE_URL.
if (process.env.USE_TEST_DATABASE === '1' && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  delete process.env.DB_IN_MEMORY;
} else {
  process.env.DB_IN_MEMORY = '1';
  delete process.env.DATABASE_URL;
}

export const { app } = await import('../services/gateway/app.ts');
export const { dataDir } = await import('../packages/server-kit/config.ts');
export const { closeDb, migrate, withSystem, withTenant } = await import('../packages/server-kit/db.ts');
const { seed } = await import('../services/gateway/seed.ts');

export interface Res { status: number; body: any; headers: Headers }
export class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown): Promise<Res> {
    const form = body instanceof FormData;
    const res = await app.request(`/v1${path}`, {
      method, body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
    });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}) => this.call('POST', p, b);
  patch = (p: string, b: unknown) => this.call('PATCH', p, b);
  put = (p: string, b: unknown) => this.call('PUT', p, b);
  del = (p: string) => this.call('DELETE', p);
  send = (p: string, f: File) => { const b = new FormData(); b.append('file', f); return this.call('POST', p, b); };
}

export async function signIn(email: string) {
  const c = new Client();
  const { body } = await c.post('/auth/otp/send', { email });
  assert.equal((await c.post('/auth/otp/verify', { email, code: body.devCode })).status, 200);
  return c;
}
export const is = (r: Res, status: number, code?: string) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  if (code) assert.equal(r.body.error.code, code);
  return r.body;
};
export const soon = (days: number) => { const d = new Date(Date.now() + days * 86_400_000); d.setUTCHours(10, 0, 0, 0); return d.toISOString(); };

/** Jordan and Priya recruit for Northstar (Tenant A). Avery and Nikhil interview there. Farah recruits for Meridian (Tenant B). */
export async function start() {
  await migrate();
  await seed({ demo: true });
  const [admin, jordan, priya, avery, farah, platform] = await Promise.all(
    ['isha@northstar.example', 'jordan@northstar.example', 'priya@northstar.example', 'avery@northstar.example', 'farah@meridian.example', 'morgan@platform.example'].map(signIn));
  const north: string = (await admin.get('/me')).body.tenant_id, meridian: string = (await farah.get('/me')).body.tenant_id;
  const ids: Record<string, string> = Object.fromEntries((await admin.get('/team')).body.map((t: any) => [t.full_name.split(' ')[0], t.id]));
  return { admin, jordan, priya, avery, farah, platform, north, meridian, ids };
}
export type World = Awaited<ReturnType<typeof start>>;

export const JD = 'Build services with Node.js and PostgreSQL for hiring teams.';
export const ROUND = { title: 'Panel', interview_mode: 'human_video', interviewer_pool: 'external', duration_minutes: 60, passing_score: 82 };

export const job = async (c: Client, id: string) => is(await c.get(`/jobs/${id}`), 200);
export const round = async (c: Client, jobId: string, n = 0) => (await job(c, jobId)).rounds[n];
export const newJob = async (c: Client, extra: object = {}) => is(await c.post('/jobs', { title: 'Backend Engineer', jd_raw_text: JD, status: 'open', rounds: [ROUND], ...extra }), 201);
/** Saves a change the way the app does, with the version it last read. */
export const save = async (c: Client, id: string, change: object) => c.patch(`/jobs/${id}`, { ...change, version: (await job(c, id)).version });

let people = 0, day = 20;
export async function applicant(c: Client, jobId: string) {
  const n = ++people;
  const cand = is(await c.post('/candidates', { full_name: `Person ${n}`, email: `person${n}@mail.example`, job_id: jobId }), 201);
  return is(await c.get(`/candidates/${cand.id}`), 200).applications.find((a: any) => a.job_id === jobId);
}
/** Each booking takes its own day, so bookings never clash with each other. */
export const book = (c: Client, applicationId: string, roundId: string, interviewer: string) =>
  c.post('/interviews', { application_id: applicationId, round_id: roundId, interviewer_user_id: interviewer, starts_at: soon(++day) });
export async function approve(c: Client, roundId: string) {
  is(await c.post(`/rounds/${roundId}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' }), 201);
  is(await c.patch(`/rounds/${roundId}`, { kit_status: 'approved' }), 200);
}

export const history = (tenant: string, type: string, id: string) => withTenant(tenant, (tx) => tx.q('SELECT * FROM entity_audit_logs WHERE entity_type = $1 AND entity_id = $2 ORDER BY created_at', [type, id]));
export const events = (id: string, name: string) => withSystem(async (tx) => (await tx.q('SELECT payload_json FROM outbox_events WHERE aggregate_id = $1 AND event_name = $2 ORDER BY created_at', [id, name])).map((e) => e.payload_json));
export const documents = (tenant: string, jobId: string) => withTenant(tenant, (tx) => tx.q('SELECT * FROM job_documents WHERE job_id = $1 ORDER BY created_at', [jobId]));
export const aiInterviews = (tenant: string, on: boolean) => withTenant(tenant, (tx) => tx.q(`UPDATE tenant_settings SET feature_flags_json = jsonb_set(feature_flags_json, '{ai_interviews}', $2::jsonb) WHERE tenant_id = $1`, [tenant, String(on)]));

export const MB = 1024 * 1024;
/** A small, real PDF with one page. With no text it reads like a scan. `size` pads it with a comment. */
export function pdf(text = '', size = 0) {
  const content = text ? `BT /F1 12 Tf 40 780 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET` : '';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const end = (body: string) => `${body}xref\n0 6\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`;
  if (!size) return end(out);
  const padded = (n: number) => end(`${out}%${' '.repeat(n)}\n`), guess = size - 1000;
  return padded(guess + size - padded(guess).length);
}
export const file = (name: string, data: string) => new File([data], name);
