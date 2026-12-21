// Spec S6, NFR-3: the log lines of AI calls and agent runs. The other tests check the rows in the database; these read the lines themselves.
// Everything runs for real except the AI companies and the message providers, which are the local stand-ins.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/test-s6-log-lines';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.INTERNAL_API_TOKEN = 'internal-test-only';
delete process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const { app } = await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem, withTenant } = await import('../packages/server-kit/db.ts');
const { seed } = await import('../services/gateway/seed.ts');
const { relayOutbox, runJobs } = await import('../services/workers/index.ts');
const { opsSweep } = await import('../services/intelligent/ops-agents-service.ts');
const { ProviderError, providers } = await import('../services/intelligent/providers.ts');

interface Res { status: number; body: any }
class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown): Promise<Res> {
    const res = await app.request(`/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}) } });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}) => this.call('POST', p, b);
}
async function signIn(email: string) {
  const c = new Client(), { body } = await c.post('/auth/otp/send', { email });
  is(await c.post('/auth/otp/verify', { email, code: body.devCode }), 200);
  return c;
}
function is(r: Res, status: number) {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body;
}
const drain = async () => { for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); } };
const TRACE = /^[0-9a-f]{32}$/;

/** Runs `fn` and returns the JSON log lines it wrote. Other output is kept out of the way. */
async function logged(fn: () => Promise<unknown>) {
  const lines: any[] = [], { log, error } = console;
  console.log = console.error = (...a: unknown[]) => { try { lines.push(JSON.parse(String(a[0]))); } catch { /* not a log line */ } };
  try { await fn(); } finally { Object.assign(console, { log, error }); }
  return lines;
}

let admin: Client, recruiter: Client, north: string, avery: string;
const inNorth = (sql: string, p: unknown[] = []) => withTenant(north, (tx) => tx.q(sql, p)) as Promise<any[]>;

before(async () => {
  await migrate();
  await seed({ demo: true });
  [admin, recruiter] = await Promise.all(['isha@northstar.example', 'jordan@northstar.example'].map(signIn));
  north = (await admin.get('/me')).body.tenant_id;
  avery = (await admin.get('/team')).body.find((t: any) => t.full_name.startsWith('Avery')).id;
  await drain();
});
after(() => closeDb());

let n = 0;
/** A candidate with an interview booked a few weeks ahead, invited by email only. */
async function invited(email: string) {
  const [rule] = await inNorth(`SELECT * FROM notification_rules WHERE trigger_event = 'candidate_invite'`);
  is(await admin.call('PUT', `/notification-rules/${rule.id}`, { email_enabled: true, sms_enabled: false, whatsapp_enabled: false, in_app_enabled: true, fallback_enabled: true }), 200);
  const job = is(await recruiter.post('/jobs', { title: `Log Engineer ${++n}`, jd_raw_text: 'Build services with Node.js and PostgreSQL on AWS.', must_have_skills: ['Node.js'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 60 }] }), 201);
  const round = (await recruiter.get(`/jobs/${job.id}`)).body.rounds[0];
  is(await recruiter.post(`/rounds/${round.id}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' }), 201);
  is(await recruiter.call('PATCH', `/rounds/${round.id}`, { kit_status: 'approved' }), 200);
  const cand = is(await recruiter.post('/candidates', { full_name: `Logged Person${n}`, email, phone_e164: `+9198222${String(10000 + n)}`, job_id: job.id, resume_summary: '5 years with Node.js' }), 201);
  const application = (await recruiter.get(`/candidates/${cand.id}`)).body.applications[0];
  const starts = new Date(Date.now() + (40 + n) * 86_400_000); starts.setUTCHours(10, 0, 0, 0);
  const iv = is(await recruiter.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: avery, starts_at: starts.toISOString() }), 201);
  return { cand, iv };
}

test('S6.AC-1 an AI call writes one log line with the model, the tokens, the fallback and the trace id of the request', async () => {
  const ask = (trace: string) => app.request('/v1/internal/llm/complete', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-token': 'internal-test-only', traceparent: `00-${trace}-${'6b'.repeat(8)}-01` },
    body: JSON.stringify({ tenant_id: north, task_type: 'copilot', system: 'Choose a tool.', user: 'help', variables: { command: 'help' } }),
  });
  const good = { ...providers };
  try {
    providers.gemini = { complete: async () => { throw new ProviderError('HTTP 429', 429); }, embed: async () => { throw new ProviderError('HTTP 429', 429); } } as any;
    const busy = '5a'.repeat(16);
    let answer: any;
    let lines = await logged(async () => { const r = await ask(busy); answer = await r.json(); assert.equal(r.status, 200, JSON.stringify(answer)); });
    assert.deepEqual([answer.provider, answer.fallback_used], ['bedrock', true]);
    const calls = lines.filter((l) => l.event === 'ai_call');
    assert.equal(calls.length, 1, 'one line for one call');
    const [line] = calls;
    assert.deepEqual([line.traceId, line['gen_ai.system'], line['innoclique.llm.fallback_used']], [busy, 'bedrock', true]);
    assert.ok(line['gen_ai.request.model'], 'the model is named');
    // The line and the bill say the same.
    const bill = await inNorth('SELECT usage_unit, quantity, model_name FROM ai_provider_usage_logs WHERE trace_id = $1 ORDER BY usage_unit', [busy]);
    assert.deepEqual(bill.map((b) => [b.usage_unit, b.quantity, b.model_name]),
      [['input_token', line['gen_ai.usage.input_tokens'], line['gen_ai.request.model']], ['output_token', line['gen_ai.usage.output_tokens'], line['gen_ai.request.model']]]);
    assert.ok(line['gen_ai.usage.input_tokens'] > 0 && line['gen_ai.usage.output_tokens'] > 0);
    // The busy model is in the same trace, so the whole story can be read in one place.
    assert.deepEqual(lines.filter((l) => l.event === 'ai_provider_failed').map((l) => [l.traceId, l['gen_ai.system'], l.status]), [[busy, 'gemini', 429]]);

    Object.assign(providers, good);
    await withSystem((tx) => tx.q('DELETE FROM ai_circuits'));
    const calm = '7c'.repeat(16);
    lines = await logged(async () => is({ status: (await ask(calm)).status, body: null }, 200));
    assert.deepEqual(lines.filter((l) => l.event === 'ai_call').map((l) => [l.traceId, l['gen_ai.system'], l['innoclique.llm.fallback_used']]), [[calm, 'gemini', false]]);
  } finally {
    Object.assign(providers, good);
    await withSystem((tx) => tx.q('DELETE FROM ai_circuits'));
  }
});

test('S6.AC-4 an agent run writes one log line with its name and the trace id of the booking it put right', async () => {
  const x = await invited(`logged${n + 1}.bounce@mail.example`);
  const lines = await logged(drain);
  const [email] = await inNorth(`SELECT * FROM notification_deliveries WHERE entity_id = $1 AND channel = 'email'`, [x.iv.id]);
  const runs = await inNorth('SELECT * FROM ops_agent_runs WHERE target_entity_id = $1', [x.iv.id]);
  assert.deepEqual(runs.map((r) => [r.agent_name, r.outcome]), [['delivery_recovery', 'auto_fixed']]);
  assert.match(email.trace_id, TRACE);
  assert.equal(runs[0].trace_id, email.trace_id);
  const mine = lines.filter((l) => l.event === 'ops_agent_run' && l.traceId === email.trace_id);
  assert.deepEqual(mine.map((l) => [l['innoclique.agent_name'], l.outcome, l.trigger]), [['delivery_recovery', 'auto_fixed', 'comms.email_bounced']]);
});

test('S6.AC-17 the consent check leaves the interview exactly as it was, and its run is logged with a trace id', async () => {
  const x = await invited(`no.consent.logged${n + 1}@mail.example`);
  await drain();
  await inNorth(`UPDATE interviews SET status = 'completed', actual_started_at = NOW() - INTERVAL '2 hours', actual_ended_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [x.iv.id]);
  await inNorth(`UPDATE interview_participants SET joined_at = NOW() - INTERVAL '2 hours' WHERE interview_id = $1 AND participant_type = 'candidate'`, [x.iv.id]);
  const interview = () => inNorth('SELECT * FROM interviews WHERE id = $1', [x.iv.id]);
  const people = () => inNorth('SELECT * FROM interview_participants WHERE interview_id = $1 ORDER BY id', [x.iv.id]);
  const [before, beforePeople] = [await interview(), await people()];
  assert.equal(before.length, 1);

  const lines = await logged(async () => { await opsSweep(); await opsSweep(); });
  assert.deepEqual(await interview(), before, 'nothing in the interview changed');
  assert.deepEqual(await people(), beforePeople, 'nobody was removed from it');
  assert.equal((await inNorth(`SELECT 1 FROM work_queue_tasks WHERE interview_id = $1 AND category = 'system_issue'`, [x.iv.id])).length, 1);
  assert.equal((await inNorth(`SELECT 1 FROM alerts WHERE entity_id = $1 AND severity = 'critical'`, [x.iv.id])).length, 1);
  const [run, ...more] = await inNorth(`SELECT * FROM ops_agent_runs WHERE target_entity_id = $1 AND agent_name = 'compliance_integrity'`, [x.iv.id]);
  assert.equal(more.length, 0, 'the second sweep did not run it again');
  assert.match(run.trace_id, TRACE);
  assert.deepEqual(lines.filter((l) => l.event === 'ops_agent_run' && l.traceId === run.trace_id).map((l) => l['innoclique.agent_name']), ['compliance_integrity']);
});
