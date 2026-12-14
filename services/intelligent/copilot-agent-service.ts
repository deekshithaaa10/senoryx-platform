import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound, type ErrorCode } from '../../packages/server-kit/errors.ts';
import { ROLE_LABEL, actor, body, candidate, db, id, service, staff, type Ctx, type Env } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { traceId, traceparent, withTrace } from '../../packages/server-kit/trace.ts';
import { Answer, TOOLS, examples, toolList, type Call, type Pending, type Reply } from './copilot-tools.ts';
import { complete } from './llm-router-service.ts';
import { resolvePrompt } from './prompt-registry-service.ts';

// One sentence in, one action out. The AI model only chooses a tool and copies the words. Rules in this file and in
// copilot-tools.ts decide what happens: who may do it, who is meant, and whether a person has to confirm first.
export const copilot = service();

type Channel = 'chat' | 'voice';
let api: (req: Request) => Response | Promise<Response> = () => { throw new Error('Copilot is not connected to the API.'); };
/** The gateway passes itself in, so Copilot uses the same front door as the website. */
export const connectApi = (fetch: typeof api) => { api = fetch; };

const member = staff('org_admin', 'recruiter', 'internal_interviewer', 'external_expert', 'ai_operator');
/** Candidates have their own kind of session. They get a clear no, and what they asked is kept (at most 20 an hour). */
const copilotUser: MiddlewareHandler<Env> = async (c, next) => {
  try { await member(c, async () => {}); } catch (err) {
    if (!(err instanceof AppError) || err.code !== 'INC_AUTH_001') throw err;
    if (!(await candidate(c, async () => {}).then(() => true, () => false))) throw err;
    const a = actor(c), no = 'Copilot is only for the hiring team.';
    const asked = c.req.method === 'POST' ? await c.req.json().then((b) => String(b?.message ?? '').trim().slice(0, 500), () => '') : '';
    await db(c, (tx) => tx.q(
      `INSERT INTO copilot_actions (tenant_id, candidate_id, prompt_text, resolved_intent, execution_status, response_summary, trace_id)
       SELECT $1, $2, $3, 'none', 'rejected_rbac', $4, $5 WHERE (SELECT COUNT(*) FROM copilot_actions WHERE candidate_id = $2 AND created_at > NOW() - INTERVAL '1 hour') < 20`,
      [a.tenantId, a.id, asked || `(${c.req.method} ${c.req.path})`, no, traceId()]));
    log('warn', 'copilot_refused', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', candidate_id: a.id, reason: 'candidate' });
    throw new AppError('INC_AI_003', no);
  }
  await next();
};

/** The product's own API said no. */
class Refused extends Error { constructor(readonly code: string, message: string) { super(message); } }

/** Sends a request as this person: same session, same checks. The activity history shows it came through Copilot. */
const caller = (c: Ctx, channel: Channel) => async (method: 'GET' | 'POST', path: string, data?: unknown, key?: string) => {
  const headers: Record<string, string> = {};
  for (const h of ['cookie', 'authorization', 'x-forwarded-for']) { const v = c.req.header(h); if (v) headers[h] = v; }
  if (data !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  const req = new Request(`http://copilot.internal/v1${path}`, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  const res = await withTrace(traceparent(), async () => api(req), `copilot_${channel}`);
  const out = await res.json() as any;
  if (res.ok) return out;
  if (res.status >= 500 || res.status === 401) throw new AppError((out?.error?.code ?? 'INC_SYS_003') as ErrorCode, out?.error?.message);
  throw new Refused(out?.error?.code, out?.error?.message);
};

const intentShape = z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).default({}) });
/** Reads the model's answer. Anything that is not the agreed shape counts as "did not understand". */
function readIntent(text: string) {
  try {
    const v = intentShape.parse(JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, '')));
    return { tool: v.tool, args: Object.fromEntries(Object.entries(v.args).filter(([, x]) => x != null && x !== '').map(([k, x]) => [k, String(x)])) };
  } catch { return { tool: 'none', args: {} }; }
}

async function openSession(tx: Tx, c: Ctx, wanted: string | undefined, channel: Channel): Promise<string> {
  const a = actor(c);
  const mine = wanted ? await tx.one('UPDATE copilot_sessions SET last_active_at = NOW(), input_channel = $3 WHERE id = $1 AND user_id = $2 RETURNING id', [wanted, a.id, channel]) : undefined;
  return (mine ?? (await tx.one('INSERT INTO copilot_sessions (tenant_id, user_id, input_channel) VALUES ($1,$2,$3) RETURNING id', [a.tenantId, a.id, channel]))!).id;
}

copilot.post('/copilot/execute', copilotUser, async (c) => {
  const b = await body(c, z.object({ message: z.string().trim().min(1, 'Type what you need.').max(4000, 'That is too long. Keep it under 4,000 characters.'), session_id: z.uuid().optional(), channel: z.enum(['chat', 'voice']).default('chat') }));
  const a = actor(c), role = ROLE_LABEL[a.role] ?? a.role, now = new Date(), started = performance.now();
  const session = await db(c, (tx) => openSession(tx, c, b.session_id, b.channel));

  const variables = { command: b.message, role, now: new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now), tools: toolList };
  const prompt = await resolvePrompt(a.tenantId, 'copilot_intent', variables);
  const ai = await complete({ tenantId: a.tenantId, taskType: 'copilot', system: prompt.system, user: prompt.user, variables });
  const want = readIntent(ai.text), tool = TOOLS.find((t) => t.name === want.tool), intent = tool?.name ?? 'none';

  /** Saves what was asked and what came of it, and builds the answer. */
  const finish = async (status: 'succeeded' | 'failed' | 'rejected_rbac' | 'needs_confirmation', { confirm, target, ...reply }: Reply) => {
    const row = await db(c, (tx) => tx.one(
      `INSERT INTO copilot_actions (tenant_id, session_id, user_id, prompt_text, resolved_intent, tool_called, target_entity_type, target_entity_id, execution_status, response_summary, request_json, trace_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [a.tenantId, session, a.id, b.message, intent, tool?.name ?? null, target?.type ?? null, target?.id ?? null, status, reply.quote ? `${reply.text} "${reply.quote}"` : reply.text,
        confirm ? JSON.stringify({ ...confirm, channel: b.channel }) : null, traceId()]));
    log('info', 'copilot_command', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', tool: intent, status, ms: Math.round(performance.now() - started) });
    return { session_id: session, action_id: row!.id, tool: intent, status, ...reply, ai: { provider: ai.provider, model: ai.model, fallback_used: ai.fallback_used, cost_inr: ai.cost_inr, prompt_version: prompt.version }, trace_id: traceId() };
  };
  const refuse = async () => {
    const text = `${role} accounts cannot do this, so Copilot cannot do it for you. Ask a recruiter or an admin.`;
    await finish('rejected_rbac', { text });
    throw new AppError('INC_AI_003', text);
  };

  if (!tool) return c.json(await finish('succeeded', { text: 'I did not understand that. Here are some things you can ask me.', options: examples(a.role) }));
  // Checked here for a clear message. The API behind every tool checks again for itself.
  if (!(tool.roles as string[]).includes(a.role)) return refuse();

  const call: Call = {
    actor: a, message: b.message, now, api: caller(c, b.channel),
    lastCandidate: async () => (await db(c, (tx) => tx.one(`SELECT target_entity_id AS id FROM copilot_actions WHERE session_id = $1 AND target_entity_type = 'candidate' ORDER BY created_at DESC LIMIT 1`, [session])))?.id ?? null,
  };
  try {
    const reply = await tool.run(call, want.args);
    return c.json(await finish(reply.confirm ? 'needs_confirmation' : 'succeeded', reply));
  } catch (err) {
    if (err instanceof Answer) return c.json(await finish('succeeded', err.reply));
    if (err instanceof Refused) return err.code === 'INC_AUTH_002' ? refuse() : c.json(await finish('failed', { text: err.message }));
    await finish('failed', { text: 'Something went wrong.' });
    throw err;
  }
});

// ---- Confirming -------------------------------------------------------------------------------------
/** A yes is good for 15 minutes and works once, so two quick clicks send one message. */
copilot.post('/copilot/actions/:id/confirm', copilotUser, async (c) => {
  const a = actor(c), key = id(c);
  const row = await db(c, (tx) => tx.one(
    `UPDATE copilot_actions SET execution_status = 'running' WHERE id = $1 AND user_id = $2 AND execution_status = 'needs_confirmation' AND created_at > NOW() - INTERVAL '15 minutes' RETURNING request_json, resolved_intent`, [key, a.id]));
  if (!row) {
    const old = await db(c, (tx) => tx.one('SELECT execution_status AS status FROM copilot_actions WHERE id = $1 AND user_id = $2', [key, a.id]));
    if (!old) throw notFound('Request');
    throw new AppError('INC_SYS_001', old.status === 'needs_confirmation' ? 'You asked for this more than 15 minutes ago. Please ask again.' : 'This has already been answered.', undefined, 409);
  }
  const p = row.request_json as Pending & { channel: Channel };
  // The stored details are dropped once used. What happened stays in the activity history.
  const end = (status: 'succeeded' | 'failed', text: string) => db(c, (tx) => tx.q('UPDATE copilot_actions SET execution_status = $2, response_summary = $3, request_json = NULL WHERE id = $1', [key, status, text]));
  try {
    await caller(c, p.channel)('POST', p.path, p.body, `copilot-${key}`);
  } catch (err) {
    await end('failed', err instanceof Refused ? err.message : 'Something went wrong.');
    if (!(err instanceof Refused)) throw err;
    if (err.code === 'INC_AUTH_002') throw new AppError('INC_AI_003');
    return c.json({ action_id: key, status: 'failed', text: err.message });
  }
  await end('succeeded', p.done);
  log('info', 'copilot_confirmed', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', tool: row.resolved_intent });
  return c.json({ action_id: key, status: 'succeeded', text: p.done, link: p.link });
});

copilot.post('/copilot/actions/:id/cancel', copilotUser, async (c) => {
  const text = 'Cancelled. Nothing was sent or booked.';
  const row = await db(c, (tx) => tx.one(`UPDATE copilot_actions SET execution_status = 'cancelled', response_summary = $3, request_json = NULL WHERE id = $1 AND user_id = $2 AND execution_status = 'needs_confirmation' RETURNING id`, [id(c), actor(c).id, text]));
  if (!row) throw new AppError('INC_SYS_001', 'This has already been answered.', undefined, 409);
  return c.json({ action_id: row.id, status: 'cancelled', text });
});

/** What candidates asked Copilot and were refused, newest first. They are cleared with the organization's retention period. */
copilot.get('/copilot/refusals', staff('org_admin'), async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT a.id, a.candidate_id, p.full_name AS candidate, a.prompt_text AS asked, a.created_at FROM copilot_actions a JOIN candidates p ON p.id = a.candidate_id ORDER BY a.created_at DESC LIMIT 100`))));

/** Your own latest chat, so it is still there after a reload. */
copilot.get('/copilot/history', copilotUser, async (c) => c.json(await db(c, async (tx) => {
  const s = await tx.one(`SELECT id FROM copilot_sessions WHERE user_id = $1 AND last_active_at > NOW() - INTERVAL '12 hours' ORDER BY last_active_at DESC LIMIT 1`, [actor(c).id]);
  const actions = s ? await tx.q(
    `SELECT id, prompt_text AS message, response_summary AS text, CASE WHEN execution_status = 'needs_confirmation' AND created_at < NOW() - INTERVAL '15 minutes' THEN 'expired' ELSE execution_status END AS status, created_at
       FROM copilot_actions WHERE session_id = $1 ORDER BY created_at DESC LIMIT 30`, [s.id]) : [];
  return { session_id: s?.id ?? null, examples: examples(actor(c).role), actions: actions.reverse() };
})));
