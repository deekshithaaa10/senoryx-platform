import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { connectAi, connectAiUsage, type AiAnswer, type AiRequest, type UsageQuery, type UsageReport } from '../../packages/server-kit/ai.ts';
import { isLocal } from '../../packages/server-kit/config.ts';
import { withSystem, withTenant } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { actor, body, db, id, internal, service, staff } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { alert, audit } from '../../packages/server-kit/records.ts';
import { traceId } from '../../packages/server-kit/trace.ts';
import { resolvePrompt } from './prompt-registry-service.ts';
import { ProviderError, isStandIn, providerFor, staysInIndia, type Effort, type ProviderName } from './providers.ts';

export const llmRouter = service();

/** How long a model rests after a call where nothing worked. */
const COOL_DOWN_SECONDS = 30;
/** The most one Copilot model may be given. Copilot gives all its models 8 s together, so one silent model with more would use them all. */
const COPILOT_MODEL_MS = 4000;

/** When the time for every AI call of one request ends. It is set only inside this process, never from outside. */
const requestTime = new AsyncLocalStorage<number>();
/** Runs `fn` with `ms` for all the AI calls made for it together, including those of pages it calls in this process. */
export const withAiTime = <T>(ms: number, fn: () => Promise<T>) => requestTime.run(Math.min(performance.now() + ms, requestTime.getStore() ?? Infinity), fn);
/** Runs `fn` outside that time, for AI work that a person said yes to and that has limits of its own. */
export const withOwnAiTime = <T>(fn: () => Promise<T>) => requestTime.run(Infinity, fn);
/** Whether the time set by `withAiTime()` has run out. */
export const aiTimeIsUp = () => performance.now() >= (requestTime.getStore() ?? Infinity);
/** The milliseconds left of it, or Infinity when no time was set. */
export const aiTimeLeft = () => (requestTime.getStore() ?? Infinity) - performance.now();
/** Models that think first need room for it on top of the answer. They are billed for what they use, not for the room. */
const THINKING_ROOM = { low: 1000, medium: 4000, high: 8000 };
/** Room for the longest sensible answer to each task. It also caps what one call can cost. */
const LONGEST: Record<string, number> = { copilot: 1500, copilot_text: 900, jd_parse: 1500, jd_enhance: 8000, question_gen: 5000, resume_parse: 3000, match_score: 500, feedback_draft: 3000 };
const room = (m: Pick<Model, 'effort'>, answer: number) => answer + (m.effort ? THINKING_ROOM[m.effort] : 0);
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
  return { policy, allowed };
}

/**
 * The circuit breaker. After a call where nothing worked, every model that failed rests, for that task only. When its
 * rest is over, exactly one caller gets to test it. Each model rests by itself, so an organization that may use more
 * models is not held up by one that may use fewer.
 */
const circuits = {
  resting: (task: string) => withSystem((tx) => tx.q('SELECT provider, model FROM ai_circuits WHERE task_type = $1', [task])),
  mayTest: (task: string, m: Model) => withSystem((tx) => tx.one(
    `UPDATE ai_circuits SET opened_at = NOW() WHERE task_type = $1 AND provider = $2 AND model = $3 AND opened_at < NOW() - $4 * INTERVAL '1 second' RETURNING 1 AS x`, [task, m.provider, m.model, COOL_DOWN_SECONDS])),
  close: (task: string, m: Model) => withSystem((tx) => tx.q('DELETE FROM ai_circuits WHERE task_type = $1 AND provider = $2 AND model = $3', [task, m.provider, m.model])),
  open: (task: string, m: Model) => withSystem((tx) => tx.q(
    'INSERT INTO ai_circuits (task_type, provider, model) VALUES ($1,$2,$3) ON CONFLICT (task_type, provider, model) DO UPDATE SET opened_at = NOW()', [task, m.provider, m.model])),
};

/** For these tasks a person is waiting, so the next model is asked too when there is no answer after so many ms (S6 EC-18). */
const NEXT_AFTER: Record<string, number | undefined> = { copilot: 1500 };
/** How one call ended. `late` is set when its own time ran out. */
type End<T> = { m: Model; ms: number } & ({ answer: T } | { err: any; late: boolean; given: number });

/**
 * Tries the allowed models in order until one answers. Anything but a 400 moves on to the next one.
 * `cost` gives the most a call can cost: for this request, and for the shortest request there could be.
 */
async function firstAnswer<T>(tenantId: string, taskType: string, cost: (m: Model) => { most: number; least: number }, ask: (m: Model, signal: AbortSignal) => Promise<T>, timeoutMs = Infinity) {
  const deadline = Math.min(performance.now() + timeoutMs, requestTime.getStore() ?? Infinity);
  const { policy, allowed } = await route(tenantId, taskType), limit = policy.max_cost_inr_per_call;
  const affordable = allowed.filter((m) => cost(m).most <= limit);
  if (!affordable.length) {
    if (allowed.some((m) => cost(m).least <= limit)) throw new AppError('INC_SYS_001', 'This request is too long for the AI spending limit. Make it shorter.');
    // Even one word would be refused, so this is our setting and not the request.
    log('error', 'ai_limit_too_low', { task_type: taskType, limit_inr: limit, needed_inr: Math.min(...allowed.map((m) => cost(m).least)) });
    throw new AppError('INC_AI_001', 'The AI spending limit for this is set too low. Please tell whoever looks after your Senoryx server.');
  }
  const resting = await circuits.resting(taskType), rests = (m: Model) => resting.some((r) => r.provider === m.provider && r.model === m.model);
  const queue = [...affordable], going = new Map<Model, { stop(): void; end: Promise<End<T>> }>(), failed: Model[] = [], early = NEXT_AFTER[taskType];
  let asked = 0, outOfTime = false, refused = false, tooSlow = 0, most = 0, latest = 0;
  /** Starts one call. Its promise never fails: it says how the call ended. */
  const begin = (m: Model) => {
    const given = Math.min(policy.max_latency_ms, deadline - performance.now()), started = performance.now(), stop = new AbortController(), ms = () => Math.round(performance.now() - started);
    let late = false;
    const timer = setTimeout(() => { late = true; stop.abort(new DOMException('Timed out', 'TimeoutError')); }, Math.max(0, Math.ceil(given)));
    const stopped = new Promise<never>((_, no) => stop.signal.addEventListener('abort', () => no(new ProviderError('Timed out', 504)), { once: true }));
    const end: Promise<End<T>> = Promise.race([ask(m, stop.signal), stopped]).then((answer) => ({ m, answer, ms: ms() }), (err) => ({ m, err, ms: ms(), late, given })).finally(() => clearTimeout(timer));
    latest = started;
    going.set(m, { stop: () => stop.abort(), end });
  };
  /** Asks the next model that may be asked, and says whether there was one. */
  const askNext = async (tooEarly = false) => {
    while (queue.length) {
      // After a model was asked, the next one is asked only with a quarter of its own limit left, so it has time to answer.
      const left = deadline - performance.now();
      if ((outOfTime = left <= 0 || (asked > 0 && left < policy.max_latency_ms / 4))) return false;
      // Both calls may have to be paid, so together they stay within the limit.
      if (tooEarly && most + cost(queue[0]).most > limit) return false;
      const m = queue.shift()!;
      // A resting model's one test is used only when the model is really asked.
      if (rests(m) && !(await circuits.mayTest(taskType, m))) continue;
      asked++; most += cost(m).most;
      begin(m);
      return true;
    }
    return false;
  };
  try {
    await askNext();
    let mayHurry = Boolean(early);
    while (going.size) {
      let timer: NodeJS.Timeout | undefined;
      const slow = mayHurry && !refused && queue.length ? [new Promise<null>((yes) => { timer = setTimeout(() => yes(null), Math.max(0, latest + early! - performance.now())); })] : [];
      const x = await Promise.race([...[...going.values()].map((g) => g.end), ...slow]);
      clearTimeout(timer);
      // No answer yet. The next model is asked as well, and the first usable answer counts (S6 EC-18).
      if (!x) { mayHurry = await askNext(true); continue; }
      const { m, ms } = x, fallbackUsed = m !== affordable[0];
      going.delete(m);
      if ('answer' in x) {
        if (rests(m)) await circuits.close(taskType, m);
        return { answer: x.answer, model: m, fallbackUsed, ms };
      }
      const { err } = x, status = err instanceof ProviderError ? err.status : 502;
      log('warn', 'ai_provider_failed', { 'gen_ai.system': m.provider, 'gen_ai.request.model': m.model, task_type: taskType, status, message: err.message });
      if (err instanceof ProviderError && err.used) await meter(tenantId, taskType, { model: m, fallbackUsed, ms }, err.used.inputTokens, err.used.outputTokens);
      // The caller's time ran out before the model had three quarters of its own limit, so this says nothing about the model (S6 EC-10).
      if (x.late && x.given < policy.max_latency_ms * 0.75) { outOfTime = true; continue; }
      if (x.late) tooSlow++;
      // It answered, even if only to say no. So it is up, and others can go on using it.
      if (status === 400 || status === 422) { if (rests(m)) await circuits.close(taskType, m); } else failed.push(m);
      // Such an answer ends the call (REQ-1). A model that is still working on it was asked before, and its answer still counts (EC-18).
      if (status === 400) refused = true;
      if (!refused) await askNext(); else if (!going.size) throw new AppError('INC_AI_001', 'The AI model could not handle this request.');
    }
  } finally { for (const g of going.values()) g.stop(); }
  for (const m of failed) await circuits.open(taskType, m);
  throw new AppError('INC_AI_001', outOfTime || (asked > 0 && tooSlow === asked) ? 'AI took too long to answer.' : !asked ? 'AI is not answering right now. Try again in a minute.' : failed.length ? undefined : 'No AI model could answer this request.');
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
  // The answer is paid for and good, whatever happens to the warning.
  await watchSpending(tenantId).catch((err) => log('error', 'ai_spending_check_failed', { 'innoclique.tenant_id': tenantId, message: err.message }));
}

/** The calendar month in India, where the bills are paid. */
const MONTH = `date_trunc('month', NOW(), 'Asia/Kolkata')`;
/**
 * Tells the company's org admins and the platform admins once at 80% and once at 100% of the amount set for the month.
 * AI keeps working. When both are passed in one step, only the higher one is sent.
 */
async function watchSpending(tenantId: string) {
  await withTenant(tenantId, async (tx) => {
    if (!(await tx.one('SELECT 1 AS x FROM ai_tenant_policies WHERE monthly_inr IS NOT NULL'))) return;
    // Two calls that get here together: the second one waits, and then finds that the warning has been given.
    const now = await tx.one(
      `UPDATE ai_tenant_policies p SET warned_month = s.month, warned_percent = s.percent
         FROM (SELECT date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata')::date AS month, x.inr, CASE WHEN x.inr >= t.monthly_inr THEN 100 ELSE 80 END AS percent
                 FROM ai_tenant_policies t, (SELECT COALESCE(SUM(estimated_cost_inr), 0) AS inr FROM ai_provider_usage_logs WHERE recorded_at >= ${MONTH}) x WHERE x.inr >= t.monthly_inr * 0.8) s
        WHERE p.warned_month IS DISTINCT FROM s.month OR p.warned_percent < s.percent RETURNING s.percent, s.inr, p.monthly_inr`);
    if (!now) return;
    const company = (await tx.one('SELECT name FROM organizations WHERE id = $1', [tenantId]))!.name;
    const rupees = (n: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(n)}`, sums = `${rupees(now.inr)} of ${rupees(now.monthly_inr)}`;
    await alert(tx, tenantId, { roles: ['org_admin'] }, { severity: 'warning', title: `AI spending has reached ${now.percent}% of this month's amount`, detail: `${sums}. AI keeps working. Talk to Senoryx if you expect to use more.`, type: 'compliance', id: tenantId });
    // Platform admins belong to no company, so this is a job of its own and not one of the company's messages.
    await tx.q(
      `INSERT INTO background_jobs (tenant_id, job_type, payload_json) SELECT $1, 'email_platform_admin', jsonb_build_object('recipient', email::text, 'subject', $2::text, 'text', $3::text) FROM users WHERE is_platform_admin AND status = 'active' AND deleted_at IS NULL`,
      [tenantId, `${company}: AI spending has reached ${now.percent}%`, `${company} has used ${sums} for AI this month. AI keeps working for them.\n\nTo change the amount, use PUT /v1/internal/llm/budgets/${tenantId}.`]);
    log('warn', 'ai_spending_high', { 'innoclique.tenant_id': tenantId, percent: now.percent, spent_inr: now.inr, monthly_inr: now.monthly_inr });
  });
}

/** The one door to every AI model. Nothing else in the product calls a provider. */
export async function complete(c: { tenantId: string; taskType: string; system: string; user: string; schema?: Record<string, unknown> | null; variables?: Record<string, string>; maxOutputTokens?: number; timeoutMs?: number }): Promise<Completion> {
  const answer = c.maxOutputTokens ?? LONGEST[c.taskType] ?? 1000, prompt = tokensIn(c.system + c.user);
  const most = (m: Model) => room(m, answer);
  const r = await firstAnswer(c.tenantId, c.taskType, (m) => ({ most: costOf(m, prompt, most(m)), least: costOf(m, 0, most(m)) }), (m, signal) =>
    providerFor(m).complete({ model: m.model, taskType: c.taskType, system: c.system, user: c.user, schema: c.schema, effort: m.effort, variables: c.variables ?? {}, maxOutputTokens: most(m), signal }), c.timeoutMs);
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
    const r = await firstAnswer(tenantId, 'embedding', (m) => ({ most: costOf(m, tokensIn(texts.join('')), 0), least: 0 }), (m, signal) => providerFor(m).embed({ model: m.model, texts, signal }));
    await meter(tenantId, 'embedding', r, r.answer.inputTokens, 0);
    return { vectors: r.answer.vectors, model: r.model.model };
  } catch (err) {
    if (err instanceof AppError && err.code === 'INC_AI_001') throw new AppError('INC_AI_002');
    throw err;
  }
}

// ---- Addresses for other services ---------------------------------------------------------
/** What `aiComplete()` in server-kit calls: a prompt by name, answered and priced as the task of the same name. */
async function answerPrompt(r: AiRequest): Promise<AiAnswer> {
  const p = await resolvePrompt(r.tenantId, r.prompt, r.variables);
  const done = await complete({ tenantId: r.tenantId, taskType: r.prompt, system: p.system, user: p.user, schema: p.schema, variables: r.variables, maxOutputTokens: r.maxOutputTokens, timeoutMs: r.timeoutMs });
  return { ...done, prompt_version: p.version };
}
connectAi(answerPrompt);

/** The India calendar months from the month of `from` to the month of `to`, like "2026-11". */
function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  const count = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  for (let n = count(from); n <= count(to); n++) out.push(`${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`);
  return out;
}

/**
 * What `aiUsage()` in server-kit calls, after it has checked the query (S6 BR-14). It counts one company's records from 00:00
 * on `from` up to 00:00 after `to`, in India time. Every amount is rounded and turned into text in the database, because the
 * database layer turns numbers into JavaScript numbers, which would round 1.005 down.
 */
async function sumUsage(q: UsageQuery): Promise<UsageReport> {
  return withTenant(q.tenantId, async (tx) => {
    const p = [q.tenantId, q.from, q.to], month = `to_char(recorded_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`;
    const range = `FROM ai_provider_usage_logs WHERE tenant_id = $1
      AND recorded_at >= $2::date::timestamp AT TIME ZONE 'Asia/Kolkata' AND recorded_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
    const all = (await tx.one(`SELECT ROUND(COALESCE(SUM(estimated_cost_inr), 0), 2)::text AS inr, (COUNT(*) - COUNT(estimated_cost_inr))::int AS unpriced ${range}`, p))!;
    const months = await tx.q(`SELECT ${month} AS month, ROUND(SUM(estimated_cost_inr), 2)::text AS inr ${range} AND estimated_cost_inr IS NOT NULL GROUP BY 1`, p);
    // Largest first by the amount shown, and by name when two show the same.
    const kinds = await tx.q(
      `SELECT ${month} AS month, service_category AS kind, ROUND(SUM(estimated_cost_inr), 2)::text AS inr ${range} AND estimated_cost_inr IS NOT NULL
        GROUP BY 1, 2 ORDER BY ROUND(SUM(estimated_cost_inr), 2) DESC, service_category`, p);
    return {
      total_inr: all.inr, unpriced_records: all.unpriced,
      months: monthsBetween(q.from, q.to).map((m) => ({
        month: m, total_inr: months.find((x) => x.month === m)?.inr ?? '0.00',
        kinds: kinds.filter((x) => x.month === m).map((x) => ({ kind: x.kind, inr: x.inr })),
      })),
    };
  });
}
connectAiUsage(sumUsage);

llmRouter.post('/internal/llm/complete', internal, async (c) => {
  const b = await body(c, z.object({
    tenant_id: z.uuid(), task_type: z.string().min(1).max(60), prompt_key: z.string().min(1).max(60).optional(), variables: z.record(z.string(), z.string()).default({}),
    system: z.string().max(20_000).default(''), user: z.string().max(100_000).default(''), max_output_tokens: z.number().int().min(1).max(16_000).optional(), timeout_ms: z.number().int().min(100).max(300_000).optional(),
  }));
  const p = b.prompt_key ? await resolvePrompt(b.tenant_id, b.prompt_key, b.variables) : { ...b, schema: null };
  return c.json(await complete({ tenantId: b.tenant_id, taskType: b.task_type, system: p.system, user: p.user, schema: p.schema, variables: b.variables, maxOutputTokens: b.max_output_tokens, timeoutMs: b.timeout_ms }));
});

// ---- Choosing models --------------------------------------------------------------------------
// Changes take effect on the next call, without a deployment. Only our own services and platform admins get in here.
const named = z.object({ provider: z.enum(['gemini', 'openai', 'anthropic', 'bedrock']), model: z.string().trim().min(2).max(200) });
const rupees = z.number().min(0).max(1_000_000);

llmRouter.get('/internal/llm/models', internal, async (c) => c.json(await withSystem(async (tx) => ({
  models: (await tx.q<Model>('SELECT * FROM ai_models ORDER BY provider, model')).map((m) => ({ ...m, runs_in_india: m.region === 'in' && staysInIndia(m) })),
  routes: await tx.q('SELECT task_type, primary_provider, primary_model, fallback_chain_json AS fallbacks, max_latency_ms, max_cost_inr_per_call FROM llm_routing_policies ORDER BY task_type'),
  resting: await tx.q('SELECT task_type, provider, model, opened_at AS since FROM ai_circuits ORDER BY task_type'),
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
  if (task === 'copilot' && (b.max_latency_ms ?? 0) > COPILOT_MODEL_MS) throw new AppError('INC_SYS_001', `A Copilot model can be given at most ${COPILOT_MODEL_MS} ms, because Copilot gives all its models 8 seconds together.`);
  const chain = await withSystem(async (tx) => {
    const known = await tx.q<Model>('SELECT * FROM ai_models');
    const found = b.models.map((w) => {
      const m = known.find((k) => k.provider === w.provider && k.model === w.model);
      if (!m) throw new AppError('INC_SYS_001', `Add ${w.model} under models first, with its region and price.`);
      if (isStandIn(m.model) && !isLocal) throw new AppError('INC_SYS_001', 'The sample models only work on your own computer.');
      return m;
    });
    const now = await tx.one('SELECT max_cost_inr_per_call AS inr FROM llm_routing_policies WHERE task_type = $1', [task]), limit = b.max_cost_inr_per_call ?? now?.inr;
    for (const m of found) {
      const least = costOf(m, 0, task === 'embedding' ? 0 : room(m, LONGEST[task] ?? 1000));
      if (now && least > limit) throw new AppError('INC_SYS_001', `₹${limit} is too little for ${m.model}, so it would never be used. Its longest answer here costs ₹${+least.toFixed(2)}. Set max_cost_inr_per_call to at least ₹${+least.toFixed(2)} plus the cost of the text you send, or choose a cheaper model.`);
    }
    const [first, ...rest] = b.models;
    const saved = await tx.one(
      `UPDATE llm_routing_policies SET primary_provider = $2, primary_model = $3, fallback_chain_json = $4, max_latency_ms = COALESCE($5, max_latency_ms), max_cost_inr_per_call = COALESCE($6, max_cost_inr_per_call),
              updated_at = NOW() WHERE task_type = $1 RETURNING id`, [task, first.provider, first.model, JSON.stringify(rest), b.max_latency_ms ?? null, b.max_cost_inr_per_call ?? null]);
    if (!saved) throw new AppError('INC_AI_004', `There is no AI task called "${task}".`);
    await tx.q('DELETE FROM ai_circuits WHERE task_type = $1', [task]);
    return found;
  });
  const works_in_india = chain.some((m) => m.region === 'in' && staysInIndia(m));
  log(works_in_india ? 'info' : 'warn', 'ai_route_saved', { task_type: task, models: chain.map((m) => `${m.provider}/${m.model}`), works_in_india });
  // Most organizations allow India only, so a task without a model there does not work for them.
  return c.json({ task, models: chain, works_in_india });
});

// ---- What a company may spend in a month -----------------------------------------------------------
llmRouter.get('/internal/llm/budgets', internal, async (c) => c.json(await withSystem((tx) => tx.q(
  `SELECT o.id AS tenant_id, o.name, p.monthly_inr, COALESCE((SELECT SUM(u.estimated_cost_inr) FROM ai_provider_usage_logs u WHERE u.tenant_id = o.id AND u.recorded_at >= ${MONTH}), 0) AS spent_inr
     FROM organizations o LEFT JOIN ai_tenant_policies p ON p.tenant_id = o.id WHERE o.deleted_at IS NULL ORDER BY o.name`))));

/** Sets the amount in rupees, or takes it away with null. With a new amount, the warnings start again. */
llmRouter.put('/internal/llm/budgets/:id', internal, async (c) => {
  const b = await body(c, z.object({ monthly_inr: z.number().min(1, 'The amount must be at least ₹1. Send null for no amount.').max(1_000_000_000).nullable() })), tenant = id(c);
  const saved = await withSystem((tx) => tx.one(
    `INSERT INTO ai_tenant_policies AS p (tenant_id, monthly_inr) SELECT id, $2::numeric FROM organizations WHERE id = $1 AND deleted_at IS NULL
     ON CONFLICT (tenant_id) DO UPDATE SET monthly_inr = $2::numeric, warned_month = CASE WHEN p.monthly_inr = $2::numeric THEN p.warned_month END, warned_percent = CASE WHEN p.monthly_inr = $2::numeric THEN p.warned_percent END
     RETURNING tenant_id, monthly_inr`, [tenant, b.monthly_inr]));
  if (!saved) throw notFound('Organization');
  log('info', 'ai_budget_saved', { 'innoclique.tenant_id': tenant, monthly_inr: b.monthly_inr });
  return c.json(saved);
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
