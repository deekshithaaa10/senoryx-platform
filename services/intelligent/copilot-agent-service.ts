import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { aiComplete } from '../../packages/server-kit/ai.ts';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound, type ErrorCode } from '../../packages/server-kit/errors.ts';
import { HIRING, ROLE_LABEL, actor, body, candidate, db, id, service, staff, type Ctx, type Env } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { traceId, traceparent, withTrace } from '../../packages/server-kit/trace.ts';
import { Answer, bareJob, fits, unpin, type Args, type Call, type Choice, type Memory, type Pending, type Reply, type Shown, type Tool } from './copilot-finding.ts';
import { EVIDENCE } from './copilot-evidence.ts';
import { factName } from './copilot-facts.ts';
import { NOT_BY_THAT, alongside, andList, inside, isCity, leftOver, meant, notUsed, personal, placesIn, plural, saysNothing, turnAround } from './copilot-reading.ts';
import { noAction, readSmallTalk } from './copilot-talk.ts';
import { readPlainly } from './plain-reading.ts';
import { TOOLS, examples, toolList } from './copilot-tools.ts';
import { aiTimeIsUp, withAiTime, withOwnAiTime } from './llm-router-service.ts';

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
class Refused extends Error { constructor(readonly code: string, message: string, readonly details?: any) { super(message); } }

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
  throw new Refused(out?.error?.code, out?.error?.message, out?.error?.details);
};

// ---- Understanding -----------------------------------------------------------------------------------
const step = z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).default({}) });
const answerShape = step.extend({ continues: z.boolean().default(false), also: z.array(step).default([]), left_out: z.array(z.string()).catch([]).default([]), about: z.string().optional().catch(undefined) });
/** `extra` holds what the model gave for a detail that the tool does not take, and `unused` a condition that the app itself took out. */
interface Step { tool: string; args: Args; extra: string[]; unused?: string[] }
interface Intent extends Step { continues: boolean; also: Step[]; leftOut: string[]; about?: string }
const NOTHING: Intent = { tool: 'none', args: {}, extra: [], continues: false, also: [], leftOut: [] };
/** Keeps a tool we have and the details it takes. Anything else the model says changes nothing, and a look-up names it (S6 BR-7). */
const known = (v: z.infer<typeof step>): Step => {
  const tool = TOOLS.find((t) => t.name === v.tool), said = Object.entries(v.args).filter(([, x]) => x != null && typeof x !== 'object' && String(x).trim()).map(([k, x]) => [k, String(x).trim()] as const);
  const args: Args = Object.fromEntries(said.filter(([k]) => tool?.args.includes(k)));
  if (args.fact) args.fact = factName(tool!.name, args.fact);
  return { tool: tool?.name ?? 'none', args, extra: tool ? said.filter(([k]) => !tool.args.includes(k)).map(([, x]) => x) : [] };
};
/** Reads the model's answer. Anything that is not the agreed shape counts as "did not understand". */
function readIntent(text: string): Intent {
  try {
    const v = answerShape.parse(JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, '')));
    return { ...known(v), continues: v.continues, also: v.also.map(known).filter((x) => x.tool !== 'none'), leftOut: v.left_out, about: v.about };
  } catch { return NOTHING; }
}

// ---- Fitting the answer to the question ----------------------------------------------------------------
/** A message that goes on from the one before: "and next week?", "what about Rohan?", "only those in Pune". */
const GOES_ON = /^\W*(?:and|what about|how about|only|just|also|same|now)\b|\b(?:them|those|these)\b/i;
/** Look-ups that find or choose people never do it by who somebody is, whatever the model made of the message (S6 BR-17). */
const CHOOSES = ['find_candidates', 'top_candidates', 'compare_candidates', 'change_status', 'write_text', 'none'];
/** Said at the end of an answer that was read without AI (EC-19). */
const BY_RULES = 'AI is not answering right now, so I read your question by simple rules.';
const PEOPLE = ['candidate', 'other', 'third', 'person'];
/** Look-ups that show a list by conditions. A "not" or an "or" that found no place would turn such a list around, so it is asked about. */
const LISTS = ['find_candidates', 'list_interviews', 'list_jobs', 'list_tasks', 'show_activity'], TURNS = /^(?:not|or|without|except)$/;
const anyOf = (l: (RegExp | null | undefined)[]) => { const s = l.flatMap((r) => (r ? [`(?:${r.source})`] : [])); return s.length ? new RegExp(s.join('|'), 'i') : undefined; };

const CORRECTS = /^\W*(?:no|nope|sorry|oops)\b|\b(?:mean|meant|instead|wrong|name is|title is|should be|call it)\b/i;
/** "Maya" and "Maya Sen" are one, and so is whoever "her" points at. */
const sameOne = (a: string, b: string) => { const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1); return /^(?:her|him|them|it|this|that|the (?:first|second|third|last|same) (?:one|person|candidate))$/i.test(b.trim()) || words(a).some((w) => words(b).includes(w)); };
/** The words of the message that no detail covers, by plain rules and by what the model admits (S6 BR-16). */
async function leftWords(call: Call, looks: { tool: Tool; args: Args }[], words: string, admitted: string[], extra: string[], hiring: boolean, unused: string[] = []) {
  if (!looks.some((x) => x.tool.covers || x.tool.cares)) return [];
  const used = looks.flatMap((x) => Object.values(x.args).map((v) => unpin(v ?? ''))), text = used.join(' · '), covers = anyOf(looks.map((x) => x.tool.covers?.(x.args, words)));
  // A place that is in no list may still be the city of a candidate or a job. They are read only when such a word is there.
  const odd = hiring && placesIn(words).some((w) => !saysNothing(w) && !inside(w, text) && !isCity(w) && !covers?.test(w));
  const places = odd ? [...(await call.api('GET', '/candidates') as any[]).map((p) => p.current_location), ...(await call.api('GET', '/jobs') as any[]).map((j) => j.location)].filter(Boolean) : [];
  const rules = leftOver(words, used, call.now, { cares: anyOf(looks.map((x) => x.tool.cares)), covers, places });
  const more = [...admitted.filter((w) => inside(w.trim(), words)), ...extra].map((w) => w.trim()).filter((w) => w && !saysNothing(w) && !inside(w, text) && !covers?.test(w));
  const all = [...unused, ...rules, ...more];
  return all.filter((w, i) => !all.some((x, j) => (j !== i && x.length > w.length && inside(w, x)) || (j < i && x.toLowerCase() === w.toLowerCase())));
}

/** What is kept with each message, so that the next one can build on it. */
interface Context {
  args: Args; question?: string; need?: string; choices?: Choice[]; shown?: Shown[]; about?: Memory['about']; unanswered?: boolean;
  /** Small talk, a how-to answer or a message that was no request: what was open before it stays open (EC-9). */
  aside?: boolean;
  /** The person's words so far, for a request that goes on over several messages. */
  said?: string;
  /** The text that AI wrote. */
  draft?: string;
}
interface Past { id: string; tool: string | null; status: string; message: string; seconds: number; context: Context | null }
const CONFIRM_SECONDS = 15 * 60, ANSWER_SECONDS = 60 * 60, LOST_SECONDS = 2 * 60, HOURLY = 120;
/** The longest a person waits for an answer, or for the message that AI took too long. It covers every AI call of a request (S6 NFR-1, EC-10). */
const AI_WAIT_MS = 8000;
/** The most characters of earlier messages that a request takes along. */
const KEPT = 6000;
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
  const a = actor(c), role = ROLE_LABEL[a.role] ?? a.role, hiring = (HIRING as string[]).includes(a.role), now = new Date(), started = performance.now();
  const session = await openSession(c, b.session_id, b.channel);
  await db(c, (tx) => closeLost(tx, a.id));

  // A how-to answer, small talk, or a request AI could not answer, leaves the request before it as it was (EC-9, EC-10), so it is passed over here.
  // It stays in the history.
  const past = await pastOf(c, session), last = past.find((p) => p.tool !== 'site_help' && !p.context?.unanswered && !p.context?.aside);
  const waiting = last?.status === 'needs_confirmation', asked = last?.status === 'needs_details' && last.seconds < ANSWER_SECONDS;
  /** What was offered in place of something that AI could not do (EC-21). */
  const instead = last?.tool && last.status === 'failed' && last.seconds < ANSWER_SECONDS ? last.context?.choices?.find((x) => sameText(x.label, b.message)) : undefined;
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
  /** Why no AI model answered, when plain rules read the message instead (EC-19). */
  let noAi: unknown;
  /** A button that was chosen counts as the name on it, and what was typed as it is (NFR-4). */
  const said = (message: string) => { const x = past.flatMap((p) => p.context?.choices ?? []).find((k) => sameText(k.label, message)); return (x && Object.entries(x.args).flatMap(([k, v]) => (v && !k.startsWith('_') ? [unpin(v)] : [])).join(', ')) || message; };
  const plain = yes || no, chosen = asked && open?.choices?.find((x) => sameText(x.label, b.message));
  // A bare yes or no answers no question that asks for a detail, so the model has nothing to work out.
  if (plain && !chosen) want = NOTHING;
  else if (open && chosen) want = { ...NOTHING, tool: open.tool, args: chosen.args, continues: true };
  else if (instead) want = { ...NOTHING, tool: last!.tool!, args: { ...last!.context!.args, ...instead.args } };
  // A greeting or thanks alone needs no AI model (BR-22). While a question is open it could be the answer, so then the model reads it.
  else if (!open && readSmallTalk(b.message)) want = { ...NOTHING, tool: 'small_talk', args: { kind: readSmallTalk(b.message) } };
  else {
    const lastList = past.find((p) => p.context?.shown?.length)?.context?.shown ?? [];
    // What the person typed and which tool it became. Text from resumes is never sent here, so it cannot steer the model.
    const earlier = past.slice(0, PAST - 1).filter((p) => !p.context?.unanswered).slice(0, 6).reverse().map((p) => `"${said(p.message).slice(0, 300)}" -> ${p.tool ?? 'none'}`).join('\n');
    ai = await aiComplete({
      tenantId: a.tenantId, prompt: 'copilot', variables: {
        command: said(b.message), role, now: new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now), tools: toolList,
        earlier,
        last_list: lastList.map((x, i) => `${i + 1}. ${x.type === 'work_queue' ? 'task' : x.type}: ${x.name}`).join('\n'),
        unfinished: open ? JSON.stringify({ tool: open.tool, args: Object.fromEntries(Object.entries(open.args).flatMap(([k, v]) => (k.startsWith('_') ? [] : [[k, unpin(v ?? '')]]))), missing: waiting ? 'nothing, it waits for a yes' : open.need, question: waiting ? undefined : open.question }) : '',
      },
    }).catch((err) => { noAi = err; return null; });
    if (ai) want = readIntent(ai.text);
    else {
      // The rules never take a message for the answer to an open question, so they are not told what came before it.
      const plainly = noAi instanceof AppError && noAi.code === 'INC_AI_001' ? readPlainly(b.message, open ? '' : earlier) : null, found = plainly && known(plainly);
      if (!found || !TOOLS.some((t) => t.name === found.tool && (t.reads || t.name === 'small_talk'))) return unanswered(noAi);
      want = { ...NOTHING, ...found, continues: plainly!.continues ?? false };
    }
    const kind = want.tool === 'none' ? readSmallTalk(b.message) : undefined;
    if (kind) want = { ...NOTHING, tool: 'small_talk', args: { kind } };
    want = { ...meant(want, b.message, a.role), also: want.also.map((x) => meant(x, b.message, a.role)) };
    if (hiring) want = { ...want, also: alongside({ tool: want.tool, args: want.args, extra: [] }, want.also, b.message) };
    // Skills and experience of their own candidate, and what was said, are told to an interviewer with the interview.
    if (want.tool === 'candidate_facts' && !hiring && ['background', ...EVIDENCE].includes(want.args.fact ?? '')) want = { ...want, tool: 'interview_facts' };
  }
  const tool = TOOLS.find((t) => t.name === want.tool), whom = tool?.whom;
  // "Now feedback for Neha" after Maya's is a new request, whatever the AI model says. "No, I meant Neha" keeps the rest.
  const another = Boolean(open && whom && open.need !== whom && open.args[whom] && want.args[whom] && !sameOne(unpin(open.args[whom]), want.args[whom]!) && !CORRECTS.test(b.message));
  const goesOn = open !== null && want.continues && want.tool === open.tool && !another, intent = tool?.name ?? 'none';
  /** The last look-up or draft of this chat, for a message that goes on from it. */
  const before = past.find((p) => p.context && !p.context.unanswered && !p.context.aside && p.tool !== 'site_help' && TOOLS.some((t) => t.name === p.tool && (t.reads || t.name === 'write_text')));
  const follows = !goesOn && tool && before?.tool === tool.name && (want.continues || /^\W*(?:and|what about|how about)\b/i.test(b.message)) ? before.context : null;
  const typed = said(b.message);
  /** What was said before in this request, and then this message in full. Of a very long talk the middle is left out, and never how it began. */
  const kept = (s = '') => (s.length > KEPT ? `${s.slice(0, KEPT - 1000)} ${s.slice(-1000)}` : s);
  let words = [kept(goesOn ? open.said : follows?.said), typed].filter(Boolean).join(' ');
  /** Said after small talk and other asides, so that nobody forgets what is open. */
  const stillOpen = () => (!open ? '' : asked ? ` I am still waiting for your answer to my question: ${open.question}` : ' Your earlier request still waits for your yes.');

  /** Saves what was asked and what came of it, and builds the answer. */
  const finish = async (status: 'succeeded' | 'failed' | 'rejected_rbac' | 'needs_confirmation' | 'needs_details' | 'not_done', reply: Reply, args: Args = {}, by: string | null = tool?.name ?? null, aside = false) => {
    const { confirm, target, about, need, choices, options, items, spent, draft, ...rest } = reply;
    const shown = (items ?? []).flatMap((x): Shown[] => (x.is ? [{ type: x.is.type, id: x.is.id, name: x.title, candidate: x.is.candidate }] : []));
    // A list of one is also what "her" or "it" means next.
    const alone = Object.fromEntries((['candidate', 'job', 'interview', 'work_queue'] as const).flatMap((k) => { const l = shown.filter((x) => x.type === k); return l.length === 1 ? [[k, l[0].id]] : []; }));
    const context: Context = { args, question: need ? reply.text : undefined, need, choices, shown: shown.length ? shown : undefined, about: { ...alone, ...about, ...(target && { [target.type]: target.id }) }, aside: aside || by === 'small_talk' || undefined, said: words, draft };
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
      ai: ai && { provider: ai.provider, model: ai.model, fallback_used: ai.fallback_used, cost_inr: ai.cost_inr + (spent ?? 0), prompt_version: ai.prompt_version }, trace_id: traceId(),
    };
  };
  /** Without AI the rules only look things up, so whatever comes of it, a request that is open stays as it was (EC-19). */
  const aside = Boolean(noAi && open), beside = () => (aside ? stillOpen() : '');
  const refuse = async (why = `${role} accounts cannot do this, so Copilot cannot do it for you. Ask a recruiter or an admin.`) => {
    const text = why + beside(), { action_id } = await finish('rejected_rbac', { text }, {}, tool?.name ?? null, aside);
    throw new AppError('INC_AI_003', text, { action_id });
  };

  if (!tool && asked && no) return c.json(await finish('not_done', { text: 'Okay, I left that. Nothing was changed.' }));
  if (!tool && plain && !open) return c.json(await finish('not_done', { text: 'There is nothing waiting for an answer. What do you need?' }));
  // A question that is still open is asked again, and what was already said is kept.
  if (!tool && asked && open && !['other_topic', 'hiring'].includes(want.about ?? '')) { words = open.said ?? words; return c.json(await finish('needs_details', { text: `${plain ? '' : 'I did not understand that. '}${open.question}`, need: open.need, choices: open.choices, about: open.about }, open.args, open.tool)); }
  if (!tool && personal(b.message)) return c.json(await finish('not_done', { text: NOT_BY_THAT + stillOpen() }, {}, null, true));
  if (!tool) { const r = noAction(want.about, b.message, hiring, examples(a.role)); return c.json(await finish('not_done', { ...r, text: r.text + stillOpen() }, {}, null, true)); }

  const args: Args = { ...(goesOn ? open.args : follows?.args), ...want.args };
  if (goesOn) { for (const [k, others] of Object.entries(tool.resets ?? {})) if (want.args[k] && open.args[k]) for (const o of others) if (!want.args[o]) delete args[o]; }
  // Another view starts afresh, and "what about Rohan?" keeps the rest (REQ-5).
  else if (follows) { for (const [k, others] of Object.entries(tool.resets ?? {})) if (want.args[k] && want.args[k] !== unpin(follows.args[k] ?? '')) for (const o of others) if (!want.args[o]) delete args[o]; }
  // Checked here for a clear message. The API behind every tool checks again for itself.
  const barred = tool.refuses?.(a.role, args);
  if (barred || !(tool.roles as string[]).includes(a.role)) return refuse(barred);
  // Christian is also a name, so the names of people are taken out. The title of a job counts, unless the company has such a job.
  const asks = [want, ...want.also], names = asks.flatMap((x) => PEOPLE.flatMap((k) => (x.args[k] ? [unpin(x.args[k])] : [])));
  const by = asks.some((x) => CHOOSES.includes(x.tool)) ? personal(b.message, names) : undefined, title = by && args.job ? unpin(args.job) : '';
  if (by && !(title && hiring && !personal(b.message, [...names, title]) && ((await caller(c, b.channel)('GET', '/jobs')) as any[]).some((j) => fits(bareJob(title), j.title)))) return c.json(await finish('not_done', { text: NOT_BY_THAT + beside() }, args, tool.name, aside));
  // Nothing was looked up before in this chat, so there is nothing that this could go on from (EC-16).
  if (want.continues && !goesOn && !before && tool.reads && GOES_ON.test(b.message)) return c.json(await finish('not_done', { text: 'What should this go on from? I have not looked anything up for you in this chat yet. Say it in full, like "Show interviews next week".' + beside() }, {}, tool.name, aside));
  const about: Memory['about'] = {};
  for (const p of [...past].reverse()) Object.assign(about, p.context?.about);
  const tasksIn = (p: Past) => (p.context?.shown ?? []).filter((x) => x.type === 'work_queue').length;
  const lastTask = past.find((p) => p.context?.about?.work_queue || tasksIn(p) > 1);
  const call: Call = { actor: a, now, api: caller(c, b.channel), memory: { about, task: lastTask && (tasksIn(lastTask) > 1 ? null : lastTask.context!.about!.work_queue), lists: past.flatMap((p) => (p.context?.shown?.length ? [p.context.shown] : [])) }, said: words, typed: b.message, asked: goesOn && asked ? open.need : undefined, draft: follows?.draft, spent: ai?.cost_inr ?? 0 };

  // Several things to look at fit in one answer. Changes are done one at a time, each with its own yes.
  const also = want.also.flatMap((x) => { const t = TOOLS.find((y) => y.name === x.tool)!; return (t.roles as string[]).includes(a.role) ? [{ ...x, tool: t }] : []; }).slice(0, 3);
  const looks = tool.reads ? also.filter((x) => x.tool.reads) : [];
  const rest = looks.length < also.length ? ' I do one change at a time, so ask me for the rest after this.' : '';
  try {
    const lookups = tool.reads ? [{ tool, args, extra: want.extra }, ...looks] : [];
    for (const x of lookups) turnAround(b.message, x.args, ['stage', 'city', 'status', ...(/^(?:completed|finished|done|cancelled)$/i.test(x.args.view ?? '') ? ['view'] : [])]);
    // For the answer to a question the whole request counts, and for a correction or a follow-up only what is new.
    const fresh = goesOn && !Object.keys(want.args).some((k) => open.args[k]) ? words : typed;
    const left = call.left = await leftWords(call, lookups, fresh, want.leftOut, lookups.flatMap((x) => x.extra), hiring, want.unused), turns = left.filter((w) => TURNS.test(w));
    if (noAi && left.length) return unanswered(noAi, tool.name); // known only in part
    if (turns.length && LISTS.includes(tool.name)) throw new Answer({ text: `I am not sure what "${turns[0]}" belongs to, and a wrong guess would show you the wrong list. Say it in another way, like "candidates who are not rejected" or "jobs in Pune or Mumbai".` });
    const reply = await tool.run(call, args);
    reply.text += notUsed(left);
    for (const x of looks) {
      const more = await x.tool.run(call, x.args).catch((err) => { if (err instanceof Answer) return err.reply; throw err; });
      reply.text += ` ${more.text}`;
      reply.items = [...(reply.items ?? []).slice(0, 5), ...(more.items ?? []).slice(0, 5)];
    }
    reply.text += rest;
    if (noAi && tool.name !== 'small_talk') reply.text += ` ${BY_RULES}`;
    if (noAi || tool.name === 'site_help' || tool.name === 'small_talk') reply.text += stillOpen();
    return c.json(await finish(reply.confirm ? 'needs_confirmation' : 'succeeded', reply, args, tool.name, aside));
  } catch (err) {
    // Without AI nobody can read an answer in other words, so a question back would only take the place of the one that is open.
    if (err instanceof Answer && noAi && open) return unanswered(noAi, tool.name);
    if (err instanceof Answer) return c.json(await finish(err.reply.need ? 'needs_details' : 'not_done', err.reply, args));
    if (err instanceof Refused) return err.code === 'INC_AUTH_002' ? refuse() : c.json(await finish('failed', { text: err.message + beside() }, args, tool.name, aside));
    if (err instanceof AppError && (err.code === 'INC_AI_001' || err.code === 'INC_AI_002')) return unanswered(err, tool.name);
    await finish('failed', { text: 'Something went wrong.' }, args);
    throw err;
  }
}));

// ---- Confirming -------------------------------------------------------------------------------------
type Send = ReturnType<typeof caller>;

/** Whether the thing is still as it was when the question was asked. */
async function unchanged(send: Send, s: NonNullable<Pending['still']>) {
  const now = await send('GET', s.path), rows = s.list ? now[s.list] : now, it = Array.isArray(rows) ? rows.find((x: any) => x.id === s.id) : rows;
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

/** A teammate saved somebody with the same address in the meantime. The answer names the record (EC-20). */
async function savedAlready(send: Send, details: any): Promise<{ text: string; link: string } | undefined> {
  const ids: string[] = details?.candidate_ids ?? [], there: any[] = await Promise.all(ids.slice(0, 2).map((x) => send('GET', `/candidates/${x}`).catch(() => null)));
  const found = there.filter(Boolean);
  if (!found.length) return undefined;
  return { text: `Nobody was added, because ${andList(found.map((p) => p.full_name))} ${found.length === 1 ? 'is' : 'are'} saved already with this email address or phone number.`, link: `/candidates/${found[0].id}` };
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
    // The 8 s are for understanding a message. What AI does after a yes has the limits of its own task (EC-10).
    done = await withOwnAiTime(() => send(p.method ?? 'POST', p.path, p.body, `copilot-${key}`));
  } catch (err) {
    const noAi = (err instanceof Refused || err instanceof AppError) && /^INC_AI_/.test(err.code), other = noAi && err.code !== 'INC_AI_003' ? p.instead : undefined;
    if (other) {
      await end('failed', other.text);
      await db(c, (tx) => tx.q(`UPDATE copilot_actions SET context_json = jsonb_set(COALESCE(context_json, '{}'), '{choices}', $2::jsonb) WHERE id = $1`, [key, JSON.stringify(other.choices)]));
      return { action_id: key, status: 'failed', text: other.text, link: p.link, options: other.choices.map((x) => ({ label: x.label, message: x.label })) };
    }
    const there = err instanceof Refused && err.code === 'INC_CAND_001' ? await savedAlready(send, err.details) : undefined;
    if (there) { await end('failed', there.text); return { action_id: key, status: 'failed', ...there }; }
    await end('failed', err instanceof Refused ? err.message : 'Something went wrong.');
    if (!(err instanceof Refused)) throw err;
    if (err.code === 'INC_AUTH_002') throw new AppError('INC_AI_003');
    return { action_id: key, status: 'failed', text: err.message };
  }
  // The change is made. Not being able to check the invitation must not make it look undone.
  const note = p.invites === undefined ? '' : ` ${await invitation(send, p.invites || done.id).catch(() => 'Check the interview page to see whether the invitation was sent.')}`;
  const made = p.counts ? done?.[p.counts] : undefined, n = Array.isArray(made) ? made.length : Number(made ?? 0);
  const text = (p.counts ? p.done.replace('{n}', plural(n, 'question')) : p.done) + note;
  await end('succeeded', text);
  if (p.makes && done?.id) await db(c, (tx) => tx.q(`UPDATE copilot_actions SET context_json = jsonb_set(context_json, ARRAY['about', $2::text], to_jsonb($3::text)) WHERE id = $1`, [key, p.makes, done.id]));
  log('info', 'copilot_confirmed', { 'innoclique.tenant_id': a.tenantId, 'innoclique.agent_name': 'copilot', tool: row.resolved_intent });
  return { action_id: key, status: 'succeeded', text, link: p.opens && done?.id ? p.opens + done.id : p.link };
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
  return { session_id: s?.id ?? null, examples: examples(actor(c).role), actions: actions.reverse().map(({ choices, link, ...x }) => ({ ...x, link: link ?? undefined, options: x.status === 'needs_details' || (x.status === 'failed' && choices) ? (choices ?? []).map((o: Choice) => ({ label: o.label, message: o.label })) : undefined })) };
})));
