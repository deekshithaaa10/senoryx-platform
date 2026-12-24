// Spec S6, AC-28 (NFR-1, EC-1, EC-10, REQ-7): Copilot never keeps someone waiting longer than 8 seconds.
// Everything runs for real except the AI companies, which are the local stand-ins, made slow or silent here.
// The first test waits for the real 8 seconds, so this file takes about 25 seconds.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/test-copilot-time';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.INTERNAL_API_TOKEN = 'internal-test-only';
delete process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const { app } = await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem, withTenant } = await import('../packages/server-kit/db.ts');
const { seed } = await import('../services/gateway/seed.ts');
const { relayOutbox, runJobs } = await import('../services/workers/index.ts');
const { ProviderError, providers } = await import('../services/intelligent/providers.ts');
const { aiComplete } = await import('../packages/server-kit/ai.ts');

interface Res { status: number; body: any }
class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown): Promise<Res> {
    const res = await app.request(`/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}) } });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    return { status: res.status, body: await res.json() };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}) => this.call('POST', p, b);
}
async function signIn(email: string) {
  const c = new Client(), { body } = await c.post('/auth/otp/send', { email });
  is(await c.post('/auth/otp/verify', { email, code: body.devCode }), 200);
  return c;
}
function is(r: Res, status: number, code?: string) {
  assert.equal(r.status, status, JSON.stringify(r.body));
  if (code) assert.equal(r.body.error.code, code);
  return r.body;
}
/** One chat: every message goes into the same session. `send` also returns an error, `say` expects an answer. */
function chat(c: Client) {
  let session_id: string | undefined;
  const send = async (message: string) => { const r = await c.post('/copilot/execute', { message, session_id }); session_id = r.body.session_id ?? session_id; return r; };
  return { send, say: async (message: string) => is(await send(message), 200) };
}
const drain = async () => { for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); } };
/** How long `fn` took, in ms. */
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const started = performance.now(), r = await fn();
  return [r, performance.now() - started];
}

let admin: Client, jordan: Client, platform: Client, north: string;
const inNorth = (sql: string, p: unknown[] = []) => withTenant(north, (tx) => tx.q(sql, p)) as Promise<any[]>;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p)) as Promise<any[]>;

const good = { ...providers };
/** A model that never answers. Only the router's own time limits end the wait. */
const silent = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise((yes) => setTimeout(yes, ms));
/** A model that works and counts how often it was asked. */
function counted(name: 'openai' | 'bedrock') {
  const seen = { n: 0 };
  providers[name] = { ...good[name], complete: (c: any) => { seen.n++; return good[name].complete(c); } };
  return seen;
}
async function healthy() {
  Object.assign(providers, good);
  await everywhere('DELETE FROM ai_circuits');
}
const resting = async (task: string) => (await everywhere('SELECT provider FROM ai_circuits WHERE task_type = $1 ORDER BY provider', [task])).map((r) => r.provider);
const STAND_INS = [{ provider: 'gemini', model: 'stand-in-gemini' }, { provider: 'openai', model: 'stand-in-openai' }, { provider: 'bedrock', model: 'stand-in-bedrock' }];

/** So many days from now in India, the way people write it, like "5 January". */
const dayName = (days: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + days * 86_400_000));

before(async () => {
  await migrate();
  await seed({ demo: true });
  [admin, jordan, platform] = await Promise.all(['isha@northstar.example', 'jordan@northstar.example', 'morgan@platform.example'].map(signIn));
  north = (await admin.get('/me')).body.tenant_id;
  is(await admin.call('PUT', '/ai-settings', { allow_outside_india: true }), 200);
  await drain();
});
after(async () => { Object.assign(providers, good); await closeDb(); });

test('S6.AC-28 Copilot answers, or says that AI took too long, within 8 seconds, and a booking that waits for a yes stays', async () => {
  await healthy();
  const job = is(await jordan.post('/jobs', { title: 'Timing Engineer', jd_raw_text: 'Build services with Node.js and PostgreSQL on AWS.', must_have_skills: ['Node.js'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 60 }] }), 201);
  const round = (await jordan.get(`/jobs/${job.id}`)).body.rounds[0].id;
  is(await jordan.post(`/rounds/${round}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' }), 201);
  is(await jordan.call('PATCH', `/rounds/${round}`, { kit_status: 'approved' }), 200);
  const wren = is(await jordan.post('/candidates', { full_name: 'Wren Okafor', email: 'wren.okafor@mail.example', job_id: job.id, resume_summary: '5 years with Node.js' }), 201);
  const booking = chat(jordan), ask = await booking.say(`Schedule Wren with Avery on ${dayName(30)} at 11am`);
  assert.equal(ask.status, 'needs_confirmation', ask.text);

  // 1. Gemini never answers and OpenAI answers after 1 s. This is its own chat, because a request that
  //    is done after a booking question closes that question (BR-3).
  providers.gemini = { ...good.gemini, complete: silent };
  providers.openai = { ...good.openai, complete: (c: any) => wait(1000).then(() => good.openai.complete(c)) };
  const [jobs, first] = await timed(() => chat(jordan).say('Show my jobs'));
  assert.deepEqual([jobs.tool, jobs.status, jobs.ai.provider, jobs.ai.fallback_used], ['list_jobs', 'succeeded', 'openai', true]);
  assert.ok(first < 4000, `answered after ${Math.round(first)} ms`);
  assert.deepEqual(await resting('copilot'), [], 'a model answered, so none rests (EC-1)');

  // 2. No model ever answers, and the plain rules do not know the question (EC-19).
  for (const p of ['gemini', 'openai', 'bedrock'] as const) providers[p] = { ...good[p], complete: silent };
  const vague = 'Explain to me in your own words how our hiring feels';
  const [late, second] = await timed(() => booking.send(vague));
  is(late, 503, 'INC_AI_001');
  assert.equal(late.body.error.message, 'AI took too long to answer.');
  assert.ok(second >= 4000 && second < 9000, `answered after ${Math.round(second)} ms`);
  assert.deepEqual(await resting('copilot'), ['bedrock', 'gemini', 'openai'], 'each used its whole 4 s, or almost');
  const saved = (message: string) => inNorth('SELECT execution_status AS status, response_summary AS text FROM copilot_actions WHERE session_id = $1 AND prompt_text = $2', [ask.session_id, message]);
  assert.deepEqual(await saved(vague), [{ status: 'failed', text: 'AI took too long to answer.' }]);
  const history = is(await jordan.get('/copilot/history'), 200);
  assert.equal(history.session_id, ask.session_id);
  assert.deepEqual(history.actions.slice(-1).map((x: any) => [x.message, x.status, x.text]), [[vague, 'failed', 'AI took too long to answer.']], 'it is in the chat after a reload');

  // 3. With nothing resting, Copilot's models answer, and the search model never does.
  await healthy();
  providers.bedrock = { ...good.bedrock, embed: silent };
  const [search, third] = await timed(() => booking.send('Find people with a background in healthcare'));
  is(search, 503, 'INC_AI_001');
  assert.equal(search.body.error.message, 'AI took too long to answer.');
  assert.ok(third >= 7900 && third < 9000, `answered after ${Math.round(third)} ms`);
  assert.deepEqual(await saved('Find people with a background in healthcare'), [{ status: 'failed', text: 'AI took too long to answer.' }]);

  // 4. The booking still waits, and a typed yes makes it.
  Object.assign(providers, good);
  const done = await booking.say('yes');
  assert.equal(done.closes, ask.action_id, done.text);
  assert.equal((await inNorth('SELECT 1 FROM interviews WHERE candidate_id = $1', [wren.id])).length, 1, done.text);

  // 5. A Copilot model cannot be given more than 4 s, or one silent model would use up all 8 s.
  is(await platform.call('PUT', '/internal/llm/routes/copilot', { models: STAND_INS, max_latency_ms: 5000 }), 400, 'INC_SYS_001');
  is(await platform.call('PUT', '/internal/llm/routes/copilot', { models: STAND_INS, max_latency_ms: 4000 }), 200);
});

test("S6.AC-28 the router asks another model only with time for it, and a resting model keeps its test until it is asked", async () => {
  await healthy();
  // jd_parse gives each model 12 s, so the next model needs at least 3 s.
  const req = { tenantId: north, prompt: 'jd_parse', variables: { jd_text: 'Data Analyst in Pune' } };
  providers.gemini = { ...good.gemini, complete: async () => { throw new ProviderError('HTTP 503', 503); } };
  const openai = counted('openai');
  // OpenAI rested 31 s ago, so its next call would be its test.
  await everywhere(`INSERT INTO ai_circuits (task_type, provider, model, opened_at) VALUES ('jd_parse', 'openai', 'stand-in-openai', NOW() - INTERVAL '31 seconds')`);
  await assert.rejects(aiComplete({ ...req, timeoutMs: 2000 }), { code: 'INC_AI_001', message: /too long/ });
  assert.equal(openai.n, 0, 'with 2 s left, a model that may take 12 s is not asked');
  const [o] = await everywhere(`SELECT opened_at < NOW() - INTERVAL '30 seconds' AS due FROM ai_circuits WHERE task_type = 'jd_parse' AND provider = 'openai'`);
  assert.equal(o.due, true, 'OpenAI was not asked, so its test is still due');
  assert.deepEqual(await resting('jd_parse'), ['gemini', 'openai'], 'Gemini failed by itself');
  await healthy();
});
