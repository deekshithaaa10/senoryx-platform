// Spec S6, AC-52 and AC-53 (EC-18, EC-19): a slow AI model does not keep the person waiting for the next one, and common
// questions get an answer when no model does. The AI companies are played here, and their waiting times are real.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/test-copilot-slow-ai';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.INTERNAL_API_TOKEN = 'internal-test-only';
delete process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

const { app } = await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem } = await import('../packages/server-kit/db.ts');
const { seed } = await import('../services/gateway/seed.ts');
const { relayOutbox, runJobs } = await import('../services/workers/index.ts');
const { ProviderError, providers } = await import('../services/intelligent/providers.ts');
const { aiComplete } = await import('../packages/server-kit/ai.ts');

class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await app.request(`/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', cookie: this.cookie } });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    return { status: res.status, body: await res.json() };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}) => this.call('POST', p, b);
}
async function signIn(email: string) {
  const c = new Client(), { body } = await c.post('/auth/otp/send', { email });
  assert.equal((await c.post('/auth/otp/verify', { email, code: body.devCode })).status, 200);
  return c;
}
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p)) as Promise<any[]>;
const wait = (ms: number) => new Promise<void>((yes) => setTimeout(yes, ms));
const RULES = 'AI is not answering right now, so I read your question by simple rules.', VAGUE = 'Explain to me in your own words how our hiring feels';

type Company = 'gemini' | 'openai' | 'bedrock';
const good = { ...providers };
/** Every call that was made: the company, when it started, and its signal to stop. */
let calls: { who: Company; at: number; signal?: AbortSignal }[] = [], began = 0;
/** Lets a company answer after so many ms, never, or with a failure at once. */
function plays(who: Company, how: number | 'never' | 'fails') {
  providers[who] = { ...good[who], complete: async (c: any) => {
    calls.push({ who, at: performance.now() - began, signal: c.signal });
    if (how === 'fails') throw new ProviderError('HTTP 503', 503);
    await (how === 'never' ? new Promise(() => {}) : wait(how));
    return good[who].complete(c);
  } };
}
/** Asks in a chat of its own, and says how long it took and which companies were asked for it. */
async function ask(c: Client, message: string, session_id?: string) {
  calls = []; began = performance.now();
  const r = await c.post('/copilot/execute', { message, session_id });
  return { ...r, text: (r.body.text ?? r.body.error?.message ?? '') as string, ms: performance.now() - began, asked: calls.map((x) => x.who) };
}
const resting = async () => (await everywhere('SELECT provider FROM ai_circuits ORDER BY provider')).map((r) => r.provider);

let admin: Client, jordan: Client, avery: Client, north: string;
before(async () => {
  await migrate();
  await seed({ demo: true });
  [admin, jordan, avery] = await Promise.all(['isha@northstar.example', 'jordan@northstar.example', 'avery@northstar.example'].map(signIn));
  north = (await admin.get('/me')).body.tenant_id;
  assert.equal((await admin.call('PUT', '/ai-settings', { allow_outside_india: true })).status, 200);
  for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); }
});
beforeEach(async () => { Object.assign(providers, good); await everywhere('DELETE FROM ai_circuits'); });
after(async () => { Object.assign(providers, good); await closeDb(); });

test('S6.AC-52 a slow AI model does not keep the person waiting for the next one', async () => {
  const recorded = async () => (await everywhere(`SELECT DISTINCT provider_name AS p FROM ai_provider_usage_logs WHERE task_type = 'copilot'`)).map((r) => r.p);
  await everywhere('DELETE FROM ai_provider_usage_logs');

  // Gemini would take 3.5 s. OpenAI is asked after 1.5 s and answers at once.
  plays('gemini', 3500); plays('openai', 0); plays('bedrock', 0);
  let r = await ask(jordan, 'Show my jobs');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.tool, r.body.ai.provider, r.body.ai.fallback_used, r.asked], ['list_jobs', 'openai', true, ['gemini', 'openai']]);
  assert.ok(r.ms >= 1400 && r.ms < 3000, `answered after ${Math.round(r.ms)} ms`);
  assert.equal(calls[0].signal?.aborted, true, 'the call to Gemini was stopped');
  assert.deepEqual([await recorded(), await resting()], [['openai'], []]);
  await wait(2500); // Gemini's late answer changes nothing
  assert.deepEqual([await recorded(), await resting()], [['openai'], []]);

  // Gemini takes 1 s, so nobody else is asked.
  plays('gemini', 1000);
  r = await ask(jordan, 'Show my jobs');
  assert.deepEqual([r.body.ai.provider, r.body.ai.fallback_used, r.asked], ['gemini', false, ['gemini']]);

  // Gemini takes 2.5 s, and the others would never answer.
  plays('gemini', 2500); plays('openai', 'never'); plays('bedrock', 'never');
  r = await ask(jordan, 'Show my jobs');
  assert.deepEqual([r.status, r.body.ai?.provider, r.body.ai?.fallback_used, r.asked], [200, 'gemini', false, ['gemini', 'openai']]);
  assert.deepEqual(await resting(), [], 'a call that was stopped is no failure');

  // Gemini fails at once, so OpenAI does not wait for the 1.5 s.
  plays('gemini', 'fails'); plays('openai', 0);
  r = await ask(jordan, 'Show my jobs');
  assert.deepEqual([r.body.ai.provider, r.body.ai.fallback_used, await resting()], ['openai', true, []]);
  assert.ok(r.ms < 1400, `answered after ${Math.round(r.ms)} ms`);

  // Two calls together could pass the limit of ₹2, so the second model is not asked early.
  const prices = await everywhere('SELECT provider, model, output_inr_per_mtok AS o FROM ai_models');
  await everywhere('UPDATE ai_models SET output_inr_per_mtok = 900');
  plays('gemini', 2500);
  r = await ask(jordan, 'Show my jobs');
  assert.deepEqual([r.status, r.asked], [200, ['gemini']], r.text);
  for (const p of prices) await everywhere('UPDATE ai_models SET output_inr_per_mtok = $3 WHERE provider = $1 AND model = $2', [p.provider, p.model, p.o]);

  // Other tasks still ask one model after the other.
  calls = [];
  const jd = await aiComplete({ tenantId: north, prompt: 'jd_parse', variables: { jd_text: 'Data Analyst in Pune' } });
  assert.deepEqual([jd.provider, calls.map((x) => x.who)], ['gemini', ['gemini']]);
});

test('S6.AC-53 common questions are answered when no AI model does', async () => {
  const at = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 30 * 86_400_000));
  const job = (await jordan.post('/jobs', { title: 'Timing Engineer', jd_raw_text: 'Build services with Node.js and PostgreSQL on AWS.', must_have_skills: ['Node.js'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 60, interviewer_pool: 'either', passing_score: 70 }] })).body;
  const round = (await jordan.get(`/jobs/${job.id}`)).body.rounds[0].id;
  assert.equal((await jordan.post(`/rounds/${round}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' })).status, 201);
  assert.equal((await jordan.call('PATCH', `/rounds/${round}`, { kit_status: 'approved' })).status, 200);
  const wren = (await jordan.post('/candidates', { full_name: 'Wren Okafor', email: 'wren.okafor@mail.example', job_id: job.id, resume_summary: '5 years with Node.js' })).body;
  const booking = await ask(jordan, `Schedule Wren with Avery on ${at} at 11am`);
  assert.equal(booking.body.status, 'needs_confirmation', booking.text);
  const total = (await everywhere('SELECT COUNT(*)::int AS n FROM candidates WHERE tenant_id = $1 AND deleted_at IS NULL AND erased_at IS NULL', [north]))[0].n;

  for (const p of ['gemini', 'openai', 'bedrock'] as const) plays(p, 'fails');
  assert.equal((await ask(jordan, VAGUE)).status, 503); // from here on every model rests
  assert.deepEqual(await resting(), ['bedrock', 'gemini', 'openai']);

  for (const [message, tool, ...parts] of [
    ['Show open jobs', 'list_jobs', 'Senior Full-Stack Engineer', 'Data Analyst'], ['hw many candidates do we have', 'find_candidates', `You have ${total} candidates`],
    ['who was rejected', 'find_candidates', 'Arjun Pillai'], ['phone number of Maya Chen', 'candidate_facts', '+919800000101'],
  ]) {
    const r = await ask(jordan, message), told = JSON.stringify([r.text, r.body.items]);
    assert.deepEqual([r.status, r.body.status, r.body.tool, r.asked], [200, 'succeeded', tool, []], `${message}: ${r.text}`);
    for (const p of parts) assert.ok(told.includes(p), `${message}: ${told}`);
    assert.ok(r.text.endsWith(RULES), r.text);
    assert.ok(r.ms < 1000, `answered after ${Math.round(r.ms)} ms`);
  }
  assert.match((await ask(jordan, 'hello')).text, /^Hello Jordan/);

  // The same rights as always.
  const next = await ask(avery, 'my next interview'), phone = await ask(avery, 'phone number of Maya');
  assert.equal(next.status, 200, next.text);
  assert.match(next.text, /Maya Chen|Rohan Verma/);
  assert.ok(!/98000|@mail/.test(JSON.stringify(phone.body)) && /Recruiters and organization admins have the contact details/.test(phone.text), phone.text);

  // What the rules do not know in full, a change and a text still need AI.
  const before = await everywhere('SELECT id, stage FROM applications ORDER BY id');
  for (const message of ['Show open jobs with a swimming pool', 'Reject Rohan', 'write a job description for a python developer', VAGUE]) {
    const r = await ask(jordan, message);
    assert.deepEqual([r.status, r.body.error?.code], [503, 'INC_AI_001'], `${message}: ${r.text}`);
  }
  assert.deepEqual(await everywhere('SELECT id, stage FROM applications ORDER BY id'), before);

  // A booking that waits for a yes goes on waiting.
  const jobs = await ask(jordan, 'Show open jobs', booking.body.session_id);
  assert.equal(jobs.status, 200, jobs.text);
  assert.match(jobs.text, /still waits for your yes/);
  const done = await ask(jordan, 'yes', booking.body.session_id);
  assert.equal(done.status, 200, done.text);
  assert.equal((await everywhere('SELECT 1 FROM interviews WHERE candidate_id = $1', [wren.id])).length, 1, done.text);
});
