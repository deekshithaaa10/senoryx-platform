import { z } from 'zod';
import { withSystem, withTenant } from '../../packages/server-kit/db.ts';
import { AppError } from '../../packages/server-kit/errors.ts';
import { actor, body, db, internal, service, staff } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { audit } from '../../packages/server-kit/records.ts';
import { traceId } from '../../packages/server-kit/trace.ts';
import { resolvePrompt } from './prompt-registry-service.ts';
import { ProviderError, providers, type ProviderName } from './providers.ts';

export const llmRouter = service();

/** After every provider fails, calls are refused at once for this long, then one call is let through to test. */
const COOL_DOWN_SECONDS = 30;
const tokensIn = (text: string) => Math.ceil(text.length / 4); // a rough count, used only to refuse calls that would cost too much

interface Model { provider: ProviderName; model: string; region: 'in' | 'global'; input_inr_per_mtok: number; output_inr_per_mtok: number }
export interface Completion {
  text: string; provider: ProviderName; model: string; region: string; fallback_used: boolean;
  usage: { input_tokens: number; output_tokens: number }; cost_inr: number; trace_id: string | null;
}
const costOf = (m: Model, input: number, output: number) => (input * m.input_inr_per_mtok + output * m.output_inr_per_mtok) / 1_000_000;

/** The models to try for a task, in order, keeping only the regions this organization allows. */
async function route(tenantId: string, taskType: string) {
  const { policy, models } = await withSystem(async (tx) => ({
    policy: await tx.one('SELECT * FROM llm_routing_policies WHERE task_type = $1', [taskType]),
    models: await tx.q<Model>('SELECT * FROM ai_models'),
  }));
  if (!policy) throw new AppError('INC_AI_004', `There is no AI task called "${taskType}".`);
  const abroad = (await withTenant(tenantId, (tx) => tx.one('SELECT allow_outside_india FROM ai_tenant_policies')))?.allow_outside_india ?? false;
  const wanted = [{ provider: policy.primary_provider, model: policy.primary_model }, ...policy.fallback_chain_json];
  const chain = wanted.map((w) => models.find((m) => m.provider === w.provider && m.model === w.model)).filter((m): m is Model => Boolean(m));
  const allowed = chain.filter((m) => abroad || m.region === 'in');
  if (!allowed.length) throw new AppError('INC_AI_005');
  return { policy, allowed, primary: chain[0] };
}

/** Lets a call through unless the circuit is open. After the cool-down, exactly one caller gets to test it. */
async function enter(policy: any) {
  if (policy.circuit_state === 'closed') return;
  const probe = await withSystem((tx) => tx.one(
    `UPDATE llm_routing_policies SET circuit_state = 'half_open', circuit_opened_at = NOW() WHERE id = $1 AND circuit_opened_at < NOW() - $2 * INTERVAL '1 second' RETURNING id`, [policy.id, COOL_DOWN_SECONDS]));
  if (!probe) throw new AppError('INC_AI_001', 'AI is not answering right now. Try again in a minute.');
}
const setCircuit = (policy: any, state: 'open' | 'closed') => withSystem((tx) => tx.q(
  `UPDATE llm_routing_policies SET circuit_state = $2, circuit_opened_at = CASE WHEN $2 = 'open' THEN NOW() END, updated_at = NOW() WHERE id = $1`, [policy.id, state]));

/** Tries each allowed model until one answers. Anything but a 400 moves on to the next one. */
async function firstAnswer<T>(tenantId: string, taskType: string, estimate: (m: Model) => number, ask: (m: Model, signal: AbortSignal) => Promise<T>) {
  const { policy, allowed, primary } = await route(tenantId, taskType);
  const affordable = allowed.filter((m) => estimate(m) <= policy.max_cost_inr_per_call);
  if (!affordable.length) throw new AppError('INC_SYS_001', 'This request is too long for the AI spending limit. Make it shorter.');
  await enter(policy);
  for (const m of affordable) {
    const signal = AbortSignal.timeout(policy.max_latency_ms), started = performance.now();
    try {
      const late = new Promise<never>((_, no) => signal.addEventListener('abort', () => no(new ProviderError('Timed out', 504)), { once: true }));
      const answer = await Promise.race([ask(m, signal), late]);
      if (policy.circuit_state !== 'closed') await setCircuit(policy, 'closed');
      return { answer, model: m, fallbackUsed: m !== primary, ms: Math.round(performance.now() - started) };
    } catch (err: any) {
      const status = err instanceof ProviderError ? err.status : 502;
      log('warn', 'ai_provider_failed', { 'gen_ai.system': m.provider, 'gen_ai.request.model': m.model, task_type: taskType, status, message: err.message });
      if (status === 400) {
        if (policy.circuit_state !== 'closed') await setCircuit(policy, 'closed'); // it answered, so it is up
        throw new AppError('INC_SYS_001', 'The AI model did not accept this request.');
      }
    }
  }
  await setCircuit(policy, 'open');
  throw new AppError('INC_AI_001');
}

async function meter(tenantId: string, taskType: string, r: { model: Model; fallbackUsed: boolean; ms: number }, input: number, output: number) {
  const m = r.model;
  await withTenant(tenantId, async (tx) => {
    for (const [unit, n, cost] of [['input_token', input, costOf(m, input, 0)], ['output_token', output, costOf(m, 0, output)]] as const) {
      if (n) await tx.q(
        `INSERT INTO ai_provider_usage_logs (tenant_id, service_category, provider_name, model_name, task_type, usage_unit, quantity, estimated_cost_inr, fallback_used, trace_id) VALUES ($1,'llm_inference',$2,$3,$4,$5,$6,$7,$8,$9)`,
        [tenantId, m.provider, m.model, taskType, unit, n, cost, r.fallbackUsed, traceId()]);
    }
  });
  log('info', 'ai_call', {
    'innoclique.tenant_id': tenantId, 'gen_ai.system': m.provider, 'gen_ai.request.model': m.model, 'gen_ai.usage.input_tokens': input, 'gen_ai.usage.output_tokens': output,
    'innoclique.llm.fallback_used': r.fallbackUsed, task_type: taskType, region: m.region, ms: r.ms,
  });
}

/** The one door to every AI model. Nothing else in the product calls a provider. */
export async function complete(c: { tenantId: string; taskType: string; system: string; user: string; variables?: Record<string, string>; maxOutputTokens?: number }): Promise<Completion> {
  const maxOutputTokens = c.maxOutputTokens ?? 1000, prompt = tokensIn(c.system + c.user);
  const r = await firstAnswer(c.tenantId, c.taskType, (m) => costOf(m, prompt, maxOutputTokens), (m, signal) =>
    providers[m.provider].complete({ model: m.model, taskType: c.taskType, system: c.system, user: c.user, variables: c.variables ?? {}, maxOutputTokens, signal }));
  const { text, inputTokens, outputTokens } = r.answer;
  await meter(c.tenantId, c.taskType, r, inputTokens, outputTokens);
  return {
    text, provider: r.model.provider, model: r.model.model, region: r.model.region, fallback_used: r.fallbackUsed,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens }, cost_inr: costOf(r.model, inputTokens, outputTokens), trace_id: traceId(),
  };
}

/** Turns text into vectors for search. The model's name is returned because only vectors from the same model can be compared. */
export async function embed(tenantId: string, texts: string[]) {
  try {
    const r = await firstAnswer(tenantId, 'embedding', (m) => costOf(m, tokensIn(texts.join('')), 0), (m, signal) => providers[m.provider].embed({ model: m.model, texts, signal }));
    await meter(tenantId, 'embedding', r, r.answer.inputTokens, 0);
    return { vectors: r.answer.vectors, model: r.model.model };
  } catch (err) {
    if (err instanceof AppError && err.code === 'INC_AI_001') throw new AppError('INC_AI_002');
    throw err;
  }
}

// ---- Addresses for other services ---------------------------------------------------------
llmRouter.post('/internal/llm/complete', internal, async (c) => {
  const b = await body(c, z.object({
    tenant_id: z.uuid(), task_type: z.string().min(1).max(60), prompt_key: z.string().min(1).max(60).optional(), variables: z.record(z.string(), z.string()).default({}),
    system: z.string().max(20_000).default(''), user: z.string().max(100_000).default(''), max_output_tokens: z.number().int().min(1).max(16_000).optional(),
  }));
  const p = b.prompt_key ? await resolvePrompt(b.tenant_id, b.prompt_key, b.variables) : b;
  return c.json(await complete({ tenantId: b.tenant_id, taskType: b.task_type, system: p.system, user: p.user, variables: b.variables, maxOutputTokens: b.max_output_tokens }));
});

// ---- Where AI may run ------------------------------------------------------------------------
llmRouter.get('/ai-settings', staff('org_admin'), async (c) => c.json(await db(c, async (tx) => ({
  allow_outside_india: (await tx.one('SELECT allow_outside_india FROM ai_tenant_policies'))?.allow_outside_india ?? false,
}))));
llmRouter.put('/ai-settings', staff('org_admin'), async (c) => {
  const b = await body(c, z.object({ allow_outside_india: z.boolean() }));
  const a = actor(c);
  await db(c, async (tx) => {
    await tx.q(
      `INSERT INTO ai_tenant_policies (tenant_id, allow_outside_india, updated_by) VALUES ($1,$2,$3)
       ON CONFLICT (tenant_id) DO UPDATE SET allow_outside_india = $2, updated_by = $3, updated_at = NOW()`, [a.tenantId, b.allow_outside_india, a.id]);
    await audit(tx, a, { type: 'compliance', id: a.tenantId, action: 'updated', summary: b.allow_outside_india ? 'Allowed AI to process data outside India' : 'Limited AI processing to India', after: b });
  });
  return c.json({ ok: true });
});
