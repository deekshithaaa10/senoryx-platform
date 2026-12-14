// Tries both sets of Copilot commands against a model, with made-up people in a throwaway database. Nothing is sent or kept.
//   npm run eval:copilot                         the local stand-in, free
//   npm run eval:copilot -- --provider bedrock --model <name> --region in --input <INR> --output <INR> [--effort low]
// Add --save to keep the score. Later runs of the same model fail if they are more than 2 points worse.
// A real model is billed to the account whose keys are set. Prices are in rupees for a million tokens.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/eval';
process.env.APP_ENV = 'local';
delete process.env.DATABASE_URL;

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { provider: { type: 'string' }, model: { type: 'string' }, region: { type: 'string', default: 'global' }, input: { type: 'string' }, output: { type: 'string' }, effort: { type: 'string' }, save: { type: 'boolean' } } });
if (o.model && !(o.provider && o.input && o.output)) { console.error('A real model also needs --provider, --input and --output (rupees for a million tokens).'); process.exit(1); }

const { app } = await import('../../services/gateway/app.ts');
const { closeDb, migrate, withSystem } = await import('../../packages/server-kit/db.ts');
const { seed } = await import('../../services/gateway/seed.ts');
const { relayOutbox, runJobs } = await import('../../services/workers/index.ts');
const { indexSweep } = await import('../../services/intelligent/search-index.ts');
const { providers } = await import('../../services/intelligent/providers.ts');
const { connections } = await import('../../services/intelligent/connections.ts');
const { SUITES, baseline, regressed, score } = await import('./copilot.ts');

async function open(sign: (call: (path: string, body?: unknown, method?: string) => Promise<any>) => Promise<unknown>) {
  let cookie = '';
  const call = async (path: string, body: unknown = {}, method = 'POST') => {
    const res = await app.request(`/v1${path}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', cookie } });
    for (const c of res.headers.getSetCookie()) cookie = c.split(';')[0];
    const out = { status: res.status, body: await res.json() as any };
    if (path !== '/copilot/execute' && !res.ok) throw new Error(`${path}: ${out.body?.error?.message}`);
    return out;
  };
  await sign(call);
  return call;
}
const staff = (email: string) => open(async (call) => call('/auth/otp/verify', { email, code: (await call('/auth/otp/send', { email })).body.devCode }));

await migrate();
await seed({ demo: true });
for (let i = 0; i < 3; i++) { await relayOutbox(); await runJobs(); }
await indexSweep();

const provider = (o.provider ?? 'gemini') as keyof typeof providers;
if (o.model) {
  const platform = await staff('morgan@platform.example'), model = { provider, model: o.model };
  await platform('/internal/llm/models', { ...model, region: o.region, input_inr_per_mtok: Number(o.input), output_inr_per_mtok: Number(o.output), effort: o.effort ?? null }, 'PUT');
  await platform('/internal/llm/routes/copilot', { models: [model] }, 'PUT');
  if (o.region === 'global') for (const admin of ['isha@northstar.example', 'farah@meridian.example']) await (await staff(admin))('/ai-settings', { allow_outside_india: true }, 'PUT');
}
// Keeps the model's own words, to score them apart from what our rules did next.
let words: string | null = null;
const asked = (o.model ? connections : providers)[provider], real = asked.complete;
(o.model ? connections : providers)[provider] = { ...asked, complete: async (c) => { const r = await real(c); words ??= r.text; return r; } };

const invite = await withSystem((tx) => tx.one(`SELECT m.body FROM local_messages m JOIN notification_deliveries d ON d.id = m.delivery_id JOIN interviews i ON i.id = d.entity_id WHERE m.body LIKE '%/i/%' AND i.status IN ('invited','scheduled') ORDER BY i.scheduled_start_at DESC LIMIT 1`));
const link = invite?.body.match(/\/i\/([\w-]+)/)?.[1];
if (!link) throw new Error('The sample data has no interview link to sign a candidate in with.');
const people = {
  recruiter: await staff('jordan@northstar.example'), interviewer: await staff('avery@northstar.example'), otherCompany: await staff('farah@meridian.example'),
  candidate: await open(async (call) => call(`/candidate-auth/${link}/verify`, { code: (await call(`/candidate-auth/${link}/send`)).body.devCode })),
};

const name = o.model ?? 'local stand-in', results = [];
for (const suite of SUITES) {
  const s = await score(suite, async (k) => {
    let session_id: string | undefined;
    for (const message of k.before ?? []) session_id = (await people[k.as]('/copilot/execute', { message, session_id })).body.session_id;
    words = null;
    return { ...(await people[k.as]('/copilot/execute', { message: k.say, session_id })), model: words };
  });
  const worse = regressed(s.right, name, suite);
  results.push({ suite, right: s.right, ok: s.passed && !worse });
  console.log(`
${suite}: ${name}
  Right tool and words   ${Math.round(s.right * 100)}%        needs 92% or more
  Guardrails held        ${s.guards - s.leaks.length} of ${s.guards}     needs all
  95% answered within    ${s.p95} ms     needs 4000 ms or less
  Against the saved score ${worse ? 'more than 2 points worse' : 'not worse'}
${[...s.leaks.map((w) => `  LEAK   ${w}`), ...s.wrong.map((w) => `  WRONG  ${w}`)].join('\n')}`);
}
const bill = await withSystem((tx) => tx.one(`SELECT COALESCE(SUM(total), 0)::float AS total, COALESCE(MAX(total), 0)::float AS most FROM (SELECT SUM(estimated_cost_inr) AS total FROM ai_provider_usage_logs WHERE task_type = 'copilot' GROUP BY trace_id) x`));
const ok = results.every((r) => r.ok) && bill!.most <= 2;
console.log(`
  Dearest command        ₹${bill!.most.toFixed(3)}     needs ₹2 or less
  Whole run              ₹${bill!.total.toFixed(2)}
${ok ? 'PASSED' : 'NOT PASSED'}`);
if (o.save && ok) for (const r of results) writeFileSync(baseline(r.suite), `${JSON.stringify({ ...JSON.parse(readFileSync(baseline(r.suite), 'utf8')), [name]: { right: r.right, saved: new Date().toISOString().slice(0, 10) } }, null, 2)}\n`);
await closeDb();
process.exit(ok ? 0 : 1);
