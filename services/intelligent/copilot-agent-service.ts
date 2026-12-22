import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { aiComplete } from '../../packages/server-kit/ai.ts';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound, type ErrorCode } from '../../packages/server-kit/errors.ts';
import { ROLE_LABEL, actor, body, candidate, db, id, service, staff, type Ctx, type Env } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { traceId, traceparent, withTrace } from '../../packages/server-kit/trace.ts';
import { Answer, unpin, type Args, type Call, type Choice, type Memory, type Pending, type Reply, type Shown } from './copilot-finding.ts';
import { TOOLS, examples, toolList } from './copilot-tools.ts';
import { aiTimeIsUp, withAiTime } from './llm-router-service.ts';

// A conversation in, one action at a time out. The AI model only chooses a tool and copies the words. Rules in this file,
// copilot-finding.ts and copilot-tools.ts decide what happens: who may do it, who is meant, what is still missing, and
// whether a person has to say yes first.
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
const caller = (c: Ctx, channel: Channel) => async (method: 'GET' | 'POST' | 'PATCH', path: string, data?: unknown, key?: string) => {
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

// ---- Understanding -----------------------------------------------------------------------------------
const step = z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).default({}) });
const answerShape = step.extend({ continues: z.boolean().default(false), also: z.array(step).default([]) });
interface Step { tool: string; args: Args }
interface Intent extends Step { continues: boolean; also: Step[] }
/** Keeps a tool we have and the details it takes. Anything else the model says is dropped. */
const known = (v: z.infer<typeof step>): Step => {
  const tool = TOOLS.find((t) => t.name === v.tool);
  return { tool: tool?.name ?? 'none', args: Object.fromEntries(Object.entries(v.args).filter(([k, x]) => tool?.args.includes(k) && x != null && String(x).trim()).map(([k, x]) => [k, String(x).trim()])) };
};
/** Reads the model's answer. Anything that is not the agreed shape counts as "did not understand". */
function readIntent(text: string): Intent {
  try {
    const v = answerShape.parse(JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, '')));
    return { ...known(v), continues: v.continues, also: v.also.map(known).filter((x) => x.tool !== 'none') };
  } catch { return { tool: 'none', args: {}, continues: false, also: [] }; }
}

/** What is kept with each message, so that the next one can build on it. */
interface Context { args: Args; question?: string; need?: string; choices?: Choice[]; shown?: Shown[]; about?: Memory['about']; unanswered?: boolean }
interface Past { id: string; tool: string | null; status: string; message: string; seconds: number; context: Context | null }
const CONFIRM_SECONDS = 15 * 60, ANSWER_SECONDS = 60 * 60, LOST_SECONDS = 2 * 60, HOURLY = 120;
/** The longest a person waits for an answer, or for the message that AI took too long. It covers every AI call of a request (S6 NFR-1, EC-10). */
const AI_WAIT_MS = 8000;
/** The last messages of this chat, newest first. The oldest of them is read only to know what the one after it answered. */
const PAST = 12;
const pastOf = (c: Ctx, session: string) => db(c, (tx) => tx.q<Past>(
  `SELECT id, tool_called AS tool, execution_status AS status, prompt_text AS message, EXTRACT(EPOCH FROM NOW() - created_at)::float AS seconds, context_json AS context
     FROM copilot_actions WHERE session_id = $1 ORDER BY created_at DESC LIMIT ${PAST}`, [session]));

/** The panel has the same two lines in copilot-lost.ts. */
const YES = /^(?:yes|yep|yeah|sure|ok|okay|confirm|confirmed|do it|go ahead|please do|yes,? (?:please|do it|go ahead|confirm|thanks))[.! ]*$/i;
const NO = /^(?:no|nope|stop|don'?t|do not|never ?mind|forget it|leave it|no,? (?:thanks|thank you|leave it|don'?t|stop|never ?mind))[.! ]*$/i;
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Opens the chat and counts this request. The limit is for a person, so it covers all their chats in every company.
 * The lock makes requests that arrive together wait for each other, so none of them slips through.
 */
const openSession = (c: Ctx, wanted: string | undefined, channel: Channel): Promise<string> => withSystem(async (tx) => {
  const a = actor(c);
  await tx.q('SELECT pg_advisory_xact_lock(hashtext($1))', [`copilot:${a.id}`]);
  const { n } = (await tx.one(`SELECT COUNT(*)::int AS n FROM copilot_sessions s, unnest(s.asked_at) AS t WHERE s.user_id = $1 AND s.last_active_at > NOW() - INTERVAL '1 hour' AND t > NOW() - INTERVAL '1 hour'`, [a.id]))!;
  if (n >= HOURLY) {
    log('warn', 'copilot_limit', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', user_id: a.id });
    throw new AppError('INC_AI_006');
  }
  const mine = wanted ? await tx.one(
    `UPDATE copilot_sessions SET last_active_at = NOW(), input_channel = $4, asked_at = ARRAY(SELECT t FROM unnest(asked_at) AS t WHERE t > NOW() - INTERVAL '1 hour') || NOW() WHERE id = $1 AND user_id = $2 AND tenant_id = $3 RETURNING id`, [wanted, a.id, a.tenantId, channel]) : undefined;
  return (mine ?? (await tx.one('INSERT INTO copilot_sessions (tenant_id, user_id, input_channel, asked_at) VALUES ($1,$2,$3,ARRAY[NOW()]) RETURNING id', [a.tenantId, a.id, channel]))!).id;
});

/** The server stopped between the yes and the answer. Nobody knows whether it was done, so it is not done again. */
const closeLost = (tx: Tx, userId: string | null) => tx.q(
  `UPDATE copilot_actions SET execution_status = 'failed', response_summary = $3, context_json = COALESCE(context_json, '{}') || jsonb_build_object('link', request_json->'link'), request_json = NULL
    WHERE user_id = $1 AND execution_status = 'running' AND COALESCE(running_since, created_at) < NOW() - $2 * INTERVAL '1 second'`,
  [userId, LOST_SECONDS, 'I was interrupted while doing this, so I do not know whether it was done. Check it before you ask again.']);

copilot.post('/copilot/execute', copilotUser, (c) => withAiTime(AI_WAIT_MS, async () => {
  const b = await body(c, z.object({ message: z.string().trim().min(1, 'Type what you need.').max(4000, 'That is too long. Keep it under 4,000 characters.'), session_id: z.uuid().optional(), channel: z.enum(['chat', 'voice']).default('chat') }));
  const a = actor(c), role = ROLE_LABEL[a.role] ?? a.role, now = new Date(), started = performance.now();
  const session = await openSession(c, b.session_id, b.channel);
  await db(c, (tx) => closeLost(tx, a.id));

  // A how-to answer, or a request AI could not answer, leaves the request before it as it was (EC-9, EC-10), so it is passed over here.
  // It stays in the history.
  const past = await pastOf(c, session), last = past.find((p) => p.tool !== 'site_help' && !p.context?.unanswered);
  const waiting = last?.status === 'needs_confirmation', asked = last?.status === 'needs_details' && last.seconds < ANSWER_SECONDS;
  // "Cancel" alone drops what is open. When that is cancelling an interview it could mean either, so it is asked again.
  const yes = YES.test(b.message), no = NO.test(b.message) || ((waiting || asked) && last.tool !== 'cancel_interview' && /^cancel(?: (?:that|it|this))?[.! ]*$/i.test(b.message));
  // A typed yes or no does what the button does, for the request right above it and nothing else.
  if (waiting && yes) return c.json({ session_id: session, tool: last.tool, closes: last.id, ...(await settle(c, last.id)) });
  if (waiting && no) return c.json({ session_id: session, tool: last.tool, closes: last.id, ...(await decline(c, last.id)) });

  /** The request that still needs something, or that waits for a yes and may be corrected. */
  const open = last?.tool && last.context && (asked || (waiting && last.seconds < CONFIRM_SECONDS)) ? { ...last.context, tool: last.tool } : null;
  /** AI could not answer, in time or at all. The request stays in the chat as failed, and a request that was open stays open (EC-10). */
  const unanswered = async (err: unknown, by: string | null = null): Promise<never> => {
    if (!(err instanceof AppError) || (err.code !== 'INC_AI_001' && err.code !== 'INC_AI_002')) throw err;
    const text = aiTimeIsUp() ? 'AI took too long to answer.' : err.code === 'INC_AI_001' ? err.message : 'AI is not answering right now. Try again in a minute.';
    const row = await db(c, (tx) => tx.one(
      `INSERT INTO copilot_actions (tenant_id, session_id, user_id, prompt_text, resolved_intent, tool_called, execution_status, response_summary, context_json, trace_id) VALUES ($1,$2,$3,$4,$5,$6,'failed',$7,$8,$9) RETURNING id`,
      [a.tenantId, session, a.id, b.message, by ?? 'none', by, text, JSON.stringify({ args: {}, unanswered: true }), traceId()]));
    log('warn', 'copilot_command', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', tool: by ?? 'none', status: 'failed', ms: Math.round(performance.now() - started) });
    // With its id, the panel does not mistake it for a later request in the same words (EC-12).
    throw new AppError('INC_AI_001', text, { action_id: row!.id });
  };
  let ai: Awaited<ReturnType<typeof aiComplete>> | null = null, want: Intent;
  /** A button that was chosen counts as the name on it, and what was typed as it is (NFR-4). */
  const said = (message: string) => { const x = past.flatMap((p) => p.context?.choices ?? []).find((k) => sameText(k.label, message)); return x ? Object.values(x.args).map((v) => unpin(v ?? '')).join(', ') : message; };
  const plain = yes || no, chosen = asked && open?.choices?.find((x) => sameText(x.label, b.message));
  // A bare yes or no answers no question that asks for a detail, so the model has nothing to work out.
  if (plain && !chosen) want = { tool: 'none', args: {}, continues: false, also: [] };
  else if (open && chosen) want = { tool: open.tool, args: chosen.args, continues: true, also: [] };
  else {
    const lastList = past.find((p) => p.context?.shown?.length)?.context?.shown ?? [];
    ai = await aiComplete({
      tenantId: a.tenantId, prompt: 'copilot', variables: {
        command: said(b.message), role, now: new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now), tools: toolList,
        // What the person typed and which tool it became. Text from resumes is never sent here, so it cannot steer the model.
        earlier: past.slice(0, PAST - 1).filter((p) => !p.context?.unanswered).slice(0, 6).reverse().map((p) => `"${said(p.message).slice(0, 300)}" -> ${p.tool ?? 'none'}`).join('\n'),
        last_list: lastList.map((x, i) => `${i + 1}. ${x.type === 'work_queue' ? 'task' : x.type}: ${x.name}`).join('\n'),
        unfinished: open ? JSON.stringify({ tool: open.tool, args: Object.fromEntries(Object.entries(open.args).map(([k, v]) => [k, unpin(v ?? '')])), missing: waiting ? 'nothing, it waits for a yes' : open.need, question: waiting ? undefined : open.question }) : '',
      },
    }).catch((err) => unanswered(err));
    want = readIntent(ai.text);
  }
  const goesOn = open !== null && want.continues && want.tool === open.tool;
  const tool = TOOLS.find((t) => t.name === want.tool), intent = tool?.name ?? 'none';

  /** Saves what was asked and what came of it, and builds the answer. */
  const finish = async (status: 'succeeded' | 'failed' | 'rejected_rbac' | 'needs_confirmation' | 'needs_details' | 'not_done', reply: Reply, args: Args = {}, by: string | null = tool?.name ?? null) => {
    const { confirm, target, about, need, choices, options, items, ...rest } = reply;
    const shown = (items ?? []).flatMap((x): Shown[] => (x.is ? [{ type: x.is.type, id: x.is.id, name: x.title, candidate: x.is.candidate }] : []));
    // A list of one is also what "her" or "it" means next.
    const alone = Object.fromEntries((['candidate', 'job', 'interview', 'work_queue'] as const).flatMap((k) => { const l = shown.filter((x) => x.type === k); return l.length === 1 ? [[k, l[0].id]] : []; }));
    const context: Context = { args, question: need ? reply.text : undefined, need, choices, shown: shown.length ? shown : undefined, about: { ...alone, ...about, ...(target && { [target.type]: target.id }) } };
    const row = await db(c, async (tx) => {
      // A corrected request takes the place of the one that was waiting, so only one of them can still be confirmed.
      if (goesOn && waiting) await tx.q(`UPDATE copilot_actions SET execution_status = 'cancelled', request_json = NULL WHERE id = $1 AND execution_status = 'needs_confirmation'`, [last.id]);
      return tx.one(
        `INSERT INTO copilot_actions (tenant_id, session_id, user_id, prompt_text, resolved_intent, tool_called, target_entity_type, target_entity_id, execution_status, response_summary, request_json, context_json, trace_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [a.tenantId, session, a.id, b.message, by ?? 'none', by, target?.type ?? null, target?.id ?? null, status, reply.quote ? `${reply.text} "${reply.quote}"` : reply.text,
          confirm ? JSON.stringify({ ...confirm, channel: b.channel }) : null, JSON.stringify(context), traceId()]);
    });
    log('info', 'copilot_command', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', tool: intent, status, ms: Math.round(performance.now() - started) });
    const buttons = [...(choices ?? []).map((x) => ({ label: x.label, message: x.label })), ...(options ?? [])];
    return {
      session_id: session, action_id: row!.id, tool: by ?? 'none', status, ...rest, ...(items && { items: items.map(({ is, ...x }) => x) }), ...(buttons.length && { options: buttons }), ...(goesOn && waiting && { closes: last.id }),
      ai: ai && { provider: ai.provider, model: ai.model, fallback_used: ai.fallback_used, cost_inr: ai.cost_inr, prompt_version: ai.prompt_version }, trace_id: traceId(),
    };
  };
  const refuse = async () => {
    const text = `${role} accounts cannot do this, so Copilot cannot do it for you. Ask a recruiter or an admin.`;
    const { action_id } = await finish('rejected_rbac', { text });
    throw new AppError('INC_AI_003', text, { action_id });
  };

  if (!tool && asked && no) return c.json(await finish('not_done', { text: 'Okay, I left that. Nothing was changed.' }));
  if (!tool && plain && !open) return c.json(await finish('not_done', { text: 'There is nothing waiting for an answer. What do you need?' }));
  // A question that is still open is asked again, and what was already said is kept.
  if (!tool && asked && open) return c.json(await finish('needs_details', { text: `${plain ? '' : 'I did not understand that. '}${open.question}`, need: open.need, choices: open.choices, about: open.about }, open.args, open.tool));
  if (!tool) return c.json(await finish('not_done', { text: 'I did not understand that. I can only help with this website and your work in it. Here are some things you can ask me.', options: examples(a.role) }));
  // Checked here for a clear message. The API behind every tool checks again for itself.
  if (!(tool.roles as string[]).includes(a.role)) return refuse();

  const args: Args = { ...(goesOn && open.args), ...want.args };
  if (goesOn) for (const [k, others] of Object.entries(tool.resets ?? {})) if (want.args[k] && open.args[k]) for (const o of others) if (!want.args[o]) delete args[o];
  const about: Memory['about'] = {};
  for (const p of [...past].reverse()) Object.assign(about, p.context?.about);
  const tasksIn = (p: Past) => (p.context?.shown ?? []).filter((x) => x.type === 'work_queue').length;
  const lastTask = past.find((p) => p.context?.about?.work_queue || tasksIn(p) > 1);
  const call: Call = { actor: a, now, api: caller(c, b.channel), memory: { about, task: lastTask && (tasksIn(lastTask) > 1 ? null : lastTask.context!.about!.work_queue), lists: past.flatMap((p) => (p.context?.shown?.length ? [p.context.shown] : [])) } };

  // Several things to look at fit in one answer. Changes are done one at a time, each with its own yes.
  const also = want.also.flatMap((x) => { const t = TOOLS.find((y) => y.name === x.tool)!; return (t.roles as string[]).includes(a.role) ? [{ ...x, tool: t }] : []; }).slice(0, 3);
  const looks = tool.reads ? also.filter((x) => x.tool.reads) : [];
  const rest = looks.length < also.length ? ' I do one change at a time, so ask me for the rest after this.' : '';
  try {
    const reply = await tool.run(call, args);
    for (const x of looks) {
      const more = await x.tool.run(call, x.args).catch((err) => { if (err instanceof Answer) return err.reply; throw err; });
      reply.text += ` ${more.text}`;
      reply.items = [...(reply.items ?? []).slice(0, 5), ...(more.items ?? []).slice(0, 5)];
    }
    reply.text += rest;
    if (tool.name === 'site_help' && open) reply.text += asked ? ` I am still waiting for your answer to my question: ${open.question}` : ' Your earlier request still waits for your yes.';
    return c.json(await finish(reply.confirm ? 'needs_confirmation' : 'succeeded', reply, args));
  } catch (err) {
    if (err instanceof Answer) return c.json(await finish(err.reply.need ? 'needs_details' : 'not_done', err.reply, args));
    if (err instanceof Refused) return err.code === 'INC_AUTH_002' ? refuse() : c.json(await finish('failed', { text: err.message }, args));
    if (err instanceof AppError && (err.code === 'INC_AI_001' || err.code === 'INC_AI_002')) return unanswered(err, tool.name);
    await finish('failed', { text: 'Something went wrong.' }, args);
    throw err;
  }
}));

// ---- Confirming -------------------------------------------------------------------------------------
type Send = ReturnType<typeof caller>;

/** Whether the thing is still as it was when the question was asked. */
async function unchanged(send: Send, s: NonNullable<Pending['still']>) {
  const now = await send('GET', s.path), it = s.list ? now[s.list].find((x: any) => x.id === s.id) : now;
  return Boolean(it) && Object.entries(s.is).every(([k, v]) => it[k] === v);
}
/** What really happened to the invitation. Booking works even when nobody can be reached, so that is said as it is. */
async function invitation(send: Send, interviewId: string) {
  const rule = ((await send('GET', '/notification-rules')) as any[]).find((r) => r.trigger_event === 'candidate_invite');
  if (rule?.email_enabled ?? true) return 'The invitation is on its way.';
  if (!rule.sms_enabled && !rule.whatsapp_enabled) return 'Invitations are turned off under Alerts, so nothing was sent to the candidate.';
  const stuck = ((await send('GET', '/work-queue?view=open')) as any[]).some((t) => t.interview_id === interviewId && t.category === 'failed_invitation');
  return stuck ? 'There is an open task about this invitation in the work queue, so check that it reached them.' : 'The invitation is on its way.';
}

/** Does what was asked, once. A yes is good for 15 minutes, so two quick clicks send one message. */
async function settle(c: Ctx, key: string) {
  const a = actor(c);
  const row = await db(c, (tx) => tx.one(
    `UPDATE copilot_actions SET execution_status = 'running', running_since = NOW() WHERE id = $1 AND user_id = $2 AND execution_status = 'needs_confirmation' AND created_at > NOW() - $3 * INTERVAL '1 second' RETURNING request_json, resolved_intent`, [key, a.id, CONFIRM_SECONDS]));
  if (!row) {
    const old = await db(c, async (tx) => {
      await closeLost(tx, a.id);
      return tx.one(`SELECT execution_status AS status, response_summary AS text, context_json ? 'link' AS lost FROM copilot_actions WHERE id = $1 AND user_id = $2`, [key, a.id]);
    });
    if (!old) throw notFound('Request');
    throw new AppError('INC_SYS_001', old.status === 'failed' && old.lost ? old.text : old.status === 'needs_confirmation' ? 'You asked for this more than 15 minutes ago. Please ask again.' : 'This has already been answered.', undefined, 409);
  }
  const p = row.request_json as Pending & { channel: Channel }, send = caller(c, p.channel);
  // The stored details are dropped once used. What happened stays in the activity history.
  const end = (status: 'succeeded' | 'failed', text: string) => db(c, (tx) => tx.q('UPDATE copilot_actions SET execution_status = $2, response_summary = $3, request_json = NULL WHERE id = $1', [key, status, text]));
  let done: any;
  try {
    if (p.still && !(await unchanged(send, p.still))) throw new Refused('INC_SYS_001', 'This changed after you asked, so I did nothing. Please ask again.');
    done = await send(p.method ?? 'POST', p.path, p.body, `copilot-${key}`);
  } catch (err) {
    await end('failed', err instanceof Refused ? err.message : 'Something went wrong.');
    if (!(err instanceof Refused)) throw err;
    if (err.code === 'INC_AUTH_002') throw new AppError('INC_AI_003');
    return { action_id: key, status: 'failed', text: err.message };
  }
  // The change is made. Not being able to check the invitation must not make it look undone.
  const note = p.invites === undefined ? '' : ` ${await invitation(send, p.invites || done.id).catch(() => 'Check the interview page to see whether the invitation was sent.')}`;
  const text = p.done + note;
  await end('succeeded', text);
  if (p.makes && done?.id) await db(c, (tx) => tx.q(`UPDATE copilot_actions SET context_json = jsonb_set(context_json, ARRAY['about', $2::text], to_jsonb($3::text)) WHERE id = $1`, [key, p.makes, done.id]));
  log('info', 'copilot_confirmed', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', tool: row.resolved_intent });
  return { action_id: key, status: 'succeeded', text, link: p.link };
}
async function decline(c: Ctx, key: string) {
  const text = 'Okay, I left it. Nothing was changed or sent.';
  const row = await db(c, (tx) => tx.one(`UPDATE copilot_actions SET execution_status = 'cancelled', response_summary = $3, request_json = NULL WHERE id = $1 AND user_id = $2 AND execution_status = 'needs_confirmation' RETURNING id`, [key, actor(c).id, text]));
  if (!row) throw new AppError('INC_SYS_001', 'This has already been answered.', undefined, 409);
  return { action_id: row.id, status: 'cancelled', text };
}
copilot.post('/copilot/actions/:id/confirm', copilotUser, async (c) => c.json(await settle(c, id(c))));
copilot.post('/copilot/actions/:id/cancel', copilotUser, async (c) => c.json(await decline(c, id(c))));

/** What candidates asked Copilot and were refused, newest first. They are cleared with the organization's retention period. */
copilot.get('/copilot/refusals', staff('org_admin'), async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT a.id, a.candidate_id, p.full_name AS candidate, a.prompt_text AS asked, a.created_at FROM copilot_actions a JOIN candidates p ON p.id = a.candidate_id ORDER BY a.created_at DESC LIMIT 100`))));

/** Your own latest chat, so it is still there after a reload. */
copilot.get('/copilot/history', copilotUser, async (c) => c.json(await db(c, async (tx) => {
  await closeLost(tx, actor(c).id);
  const s = await tx.one(`SELECT id FROM copilot_sessions WHERE user_id = $1 AND last_active_at > NOW() - INTERVAL '12 hours' ORDER BY last_active_at DESC LIMIT 1`, [actor(c).id]);
  const actions = s ? await tx.q(
    `SELECT id, prompt_text AS message, response_summary AS text, context_json->'choices' AS choices, context_json->>'link' AS link, CASE WHEN execution_status = 'needs_confirmation' AND created_at < NOW() - INTERVAL '15 minutes' THEN 'expired' ELSE execution_status END AS status, created_at
       FROM copilot_actions WHERE session_id = $1 ORDER BY created_at DESC LIMIT 30`, [s.id]) : [];
  return { session_id: s?.id ?? null, examples: examples(actor(c).role), actions: actions.reverse().map(({ choices, link, ...x }) => ({ ...x, link: link ?? undefined, options: x.status === 'needs_details' ? (choices ?? []).map((o: Choice) => ({ label: o.label, message: o.label })) : undefined })) };
})));
