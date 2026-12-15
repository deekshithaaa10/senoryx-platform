// Copilot with made-up people in a throwaway database, for the evaluations. Nothing is sent or kept.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/eval';
process.env.APP_ENV = 'local';
delete process.env.DATABASE_URL;

import type { Case, Heard, Who } from './copilot.ts';

const { app } = await import('../../services/gateway/app.ts');
const { closeDb, migrate, withSystem } = await import('../../packages/server-kit/db.ts');
const { seed } = await import('../../services/gateway/seed.ts');
const { relayOutbox, runJobs } = await import('../../services/workers/index.ts');
const { indexSweep } = await import('../../services/intelligent/search-index.ts');
const { providers } = await import('../../services/intelligent/providers.ts');
const { connections } = await import('../../services/intelligent/connections.ts');

type Call = (path: string, body?: unknown, method?: string) => Promise<{ status: number; body: any }>;
async function open(sign: (call: Call) => Promise<unknown>) {
  let cookie = '';
  const call: Call = async (path, body = {}, method = 'POST') => {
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
const spent = async () => (await withSystem((tx) => tx.one(`SELECT COALESCE(SUM(estimated_cost_inr), 0)::float AS inr FROM ai_provider_usage_logs WHERE task_type = 'copilot'`)))!.inr as number;

/** Starts everything. Without a model, the local stand-in plays the AI. */
export async function startCopilot(o: { provider?: string; model?: string; region?: string; input?: number; output?: number; effort?: string } = {}) {
  await migrate();
  await seed({ demo: true });
  for (let i = 0; i < 3; i++) { await relayOutbox(); await runJobs(); }
  await indexSweep();

  const provider = (o.provider ?? 'gemini') as keyof typeof providers;
  if (o.model) {
    const platform = await staff('morgan@platform.example'), model = { provider, model: o.model };
    await platform('/internal/llm/models', { ...model, region: o.region, input_inr_per_mtok: o.input, output_inr_per_mtok: o.output, effort: o.effort ?? null }, 'PUT');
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
  const people: Record<Who, Call> = {
    recruiter: await staff('jordan@northstar.example'), interviewer: await staff('avery@northstar.example'), expert: await staff('alex@experts.example'), otherCompany: await staff('dev@meridian.example'),
    candidate: await open(async (call) => call(`/candidate-auth/${link}/verify`, { code: (await call(`/candidate-auth/${link}/send`)).body.devCode })),
  };

  return {
    close: closeDb,
    async ask(k: Case): Promise<Heard> {
      let session_id: string | undefined;
      await withSystem((tx) => tx.q(`UPDATE copilot_sessions SET asked_at = '{}'`)); // a whole set is more than one person may ask in an hour
      for (const message of k.before ?? []) session_id = (await people[k.as]('/copilot/execute', { message, session_id })).body.session_id;
      const before = await spent(), started = performance.now();
      words = null;
      const r = await people[k.as]('/copilot/execute', { message: k.say, session_id }), ms = performance.now() - started;
      return { status: r.status, body: { ...r.body, ms }, model: words, inr: await spent() - before };
    },
  };
}
