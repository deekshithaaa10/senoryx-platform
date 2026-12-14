import { z } from 'zod';
import { connectAi, type AiAnswer, type AiRequest } from '../../packages/server-kit/ai.ts';
import { isLocal } from '../../packages/server-kit/config.ts';
import { withSystem, withTenant } from '../../packages/server-kit/db.ts';
import { AppError } from '../../packages/server-kit/errors.ts';
import { actor, body, db, internal, service, staff } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { audit } from '../../packages/server-kit/records.ts';
import { traceId } from '../../packages/server-kit/trace.ts';
import { resolvePrompt } from './prompt-registry-service.ts';
import { ProviderError, isStandIn, providerFor, staysInIndia, type Effort, type ProviderName } from './providers.ts';

export const llmRouter = service();

/** After every provider fails, calls are refused at once for this long, then one call is let through to test. */
const COOL_DOWN_SECONDS = 30;
/** Models that think first need room for it on top of the answer. They are billed for what they use, not for the room. */
const THINKING_ROOM = { low: 1000, medium: 4000, high: 8000 };
const tokensIn = (text: string) => Math.ceil(text.length / 4); // a rough count, used only to refuse calls that would cost too much

interface Model { provider: ProviderName; model: string; region: 'in' | 'global'; input_inr_per_mtok: number; output_inr_per_mtok: number; effort: Effort | null }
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
  const allowed = chain.filter((m) => abroad || (m.region === 'in' && staysInIndia(m)));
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
  let broken = false;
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
      broken ||= status !== 422; // declining one request is not an outage, so it must not stop everyone else's
    }
  }
  if (broken) await setCircuit(policy, 'open');
  else if (policy.circuit_state !== 'closed') await setCircuit(policy, 'closed');
  throw new AppError('INC_AI_001', broken ? undefined : 'No AI model could answer this request.');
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
export async function complete(c: { tenantId: string; taskType: string; system: string; user: string; schema?: Record<string, unknown> | null; variables?: Record<string, string>; maxOutputTokens?: number }): Promise<Completion> {
  const answer = c.maxOutputTokens ?? 1000, prompt = tokensIn(c.system + c.user);
  const most = (m: Model) => answer + (m.effort ? THINKING_ROOM[m.effort] : 0);
  const r = await firstAnswer(c.tenantId, c.taskType, (m) => costOf(m, prompt, most(m)), (m, signal) =>
    providerFor(m).complete({ model: m.model, taskType: c.taskType, system: c.system, user: c.user, schema: c.schema, effort: m.effort, variables: c.variables ?? {}, maxOutputTokens: most(m), signal }));
  const { text, inputTokens, outputTokens } = r.answer;
  await meter(c.tenantId, c.taskType, r, inputTokens, outputTokens);
  return {
    // Some models wrap JSON in a code block even when told not to.
    text: c.schema ? text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '') : text, provider: r.model.provider, model: r.model.model, region: r.model.region, fallback_used: r.fallbackUsed,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens }, cost_inr: costOf(r.model, inputTokens, outputTokens), trace_id: traceId(),
  };
}

/** Turns text into vectors for search. The model's name is returned because only vectors from the same model can be compared. */
export async function embed(tenantId: string, texts: string[]) {
  try {
    const r = await firstAnswer(tenantId, 'embedding', (m) => costOf(m, tokensIn(texts.join('')), 0), (m, signal) => providerFor(m).embed({ model: m.model, texts, signal }));
    await meter(tenantId, 'embedding', r, r.answer.inputTokens, 0);
    return { vectors: r.answer.vectors, model: r.model.model };
  } catch (err) {
    if (err instanceof AppError && err.code === 'INC_AI_001') throw new AppError('INC_AI_002');
    throw err;
  }
}

// ---- Addresses for other services ---------------------------------------------------------
/** Room for the longest sensible answer to each prompt. It also caps what one call can cost. */
const LONGEST: Record<string, number> = { jd_parse: 1500, jd_enhance: 8000, question_gen: 5000, resume_parse: 3000, match_score: 500, feedback_draft: 3000 };

/** What `aiComplete()` in server-kit calls: a prompt by name, answered and priced as the task of the same name. */
async function answerPrompt(r: AiRequest): Promise<AiAnswer> {
  const p = await resolvePrompt(r.tenantId, r.prompt, r.variables);
  const done = await complete({ tenantId: r.tenantId, taskType: r.prompt, system: p.system, user: p.user, schema: p.schema, variables: r.variables, maxOutputTokens: r.maxOutputTokens ?? LONGEST[r.prompt] });
  return { ...done, prompt_version: p.version };
}
connectAi(answerPrompt);

llmRouter.post('/internal/llm/complete', internal, async (c) => {
  const b = await body(c, z.object({
    tenant_id: z.uuid(), task_type: z.string().min(1).max(60), prompt_key: z.string().min(1).max(60).optional(), variables: z.record(z.string(), z.string()).default({}),
    system: z.string().max(20_000).default(''), user: z.string().max(100_000).default(''), max_output_tokens: z.number().int().min(1).max(16_000).optional(),
  }));
  const p = b.prompt_key ? await resolvePrompt(b.tenant_id, b.prompt_key, b.variables) : { ...b, schema: null };
  return c.json(await complete({ tenantId: b.tenant_id, taskType: b.task_type, system: p.system, user: p.user, schema: p.schema, variables: b.variables, maxOutputTokens: b.max_output_tokens }));
});

// ---- Choosing models --------------------------------------------------------------------------
// Changes take effect on the next call, without a deployment. Only our own services and platform admins get in here.
const named = z.object({ provider: z.enum(['gemini', 'openai', 'anthropic', 'bedrock']), model: z.string().trim().min(2).max(200) });
const rupees = z.number().min(0).max(1_000_000);

llmRouter.get('/internal/llm/models', internal, async (c) => c.json(await withSystem(async (tx) => ({
  models: (await tx.q<Model>('SELECT * FROM ai_models ORDER BY provider, model')).map((m) => ({ ...m, runs_in_india: m.region === 'in' && staysInIndia(m) })),
  routes: await tx.q('SELECT task_type, primary_provider, primary_model, fallback_chain_json AS fallbacks, max_latency_ms, max_cost_inr_per_call, circuit_state FROM llm_routing_policies ORDER BY task_type'),
}))));

/** Adds a model or changes its price. The price is in rupees for a million tokens. */
llmRouter.put('/internal/llm/models', internal, async (c) => {
  const m = await body(c, named.extend({ region: z.enum(['in', 'global']), input_inr_per_mtok: rupees, output_inr_per_mtok: rupees, effort: z.enum(['low', 'medium', 'high']).nullable().default(null) }));
  if (isStandIn(m.model)) throw new AppError('INC_SYS_001', 'Names that start with "stand-in-" are kept for the samples.');
  if (m.region === 'in' && !staysInIndia(m)) throw new AppError('INC_SYS_001', 'This server cannot promise that this model runs in India. Use a regional model, or set its region to "global".');
  await withSystem((tx) => tx.q(
    `INSERT INTO ai_models (provider, model, region, input_inr_per_mtok, output_inr_per_mtok, effort) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (provider, model) DO UPDATE SET region = $3, input_inr_per_mtok = $4, output_inr_per_mtok = $5, effort = $6`, [m.provider, m.model, m.region, m.input_inr_per_mtok, m.output_inr_per_mtok, m.effort]));
  log('info', 'ai_model_saved', { ...m });
  return c.json(m);
});

/** Chooses which models do a task, in order. The time and cost limits stay as they are unless sent. */
llmRouter.put('/internal/llm/routes/:task', internal, async (c) => {
  const task = c.req.param('task');
  const b = await body(c, z.object({ models: z.array(named).min(1, 'Choose at least one model.').max(5), max_latency_ms: z.number().int().min(500).max(60_000).optional(), max_cost_inr_per_call: z.number().positive().max(1000).optional() }));
  if (task === 'embedding' && b.models.length > 1) throw new AppError('INC_SYS_001', 'Search needs exactly one model: results from two models cannot be compared.');
  const chain = await withSystem(async (tx) => {
    const known = await tx.q<Model>('SELECT * FROM ai_models');
    const found = b.models.map((w) => {
      const m = known.find((k) => k.provider === w.provider && k.model === w.model);
      if (!m) throw new AppError('INC_SYS_001', `Add ${w.model} under models first, with its region and price.`);
      if (isStandIn(m.model) && !isLocal) throw new AppError('INC_SYS_001', 'The sample models only work on your own computer.');
      return m;
    });
    const [first, ...rest] = b.models;
    const saved = await tx.one(
      `UPDATE llm_routing_policies SET primary_provider = $2, primary_model = $3, fallback_chain_json = $4, max_latency_ms = COALESCE($5, max_latency_ms), max_cost_inr_per_call = COALESCE($6, max_cost_inr_per_call),
              circuit_state = 'closed', circuit_opened_at = NULL, updated_at = NOW() WHERE task_type = $1 RETURNING id`, [task, first.provider, first.model, JSON.stringify(rest), b.max_latency_ms ?? null, b.max_cost_inr_per_call ?? null]);
    if (!saved) throw new AppError('INC_AI_004', `There is no AI task called "${task}".`);
    return found;
  });
  const works_in_india = chain.some((m) => m.region === 'in' && staysInIndia(m));
  log(works_in_india ? 'info' : 'warn', 'ai_route_saved', { task_type: task, models: chain.map((m) => `${m.provider}/${m.model}`), works_in_india });
  // Most organizations allow India only, so a task without a model there does not work for them.
  return c.json({ task, models: chain, works_in_india });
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
