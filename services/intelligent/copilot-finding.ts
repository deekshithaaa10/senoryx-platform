import { type Actor, type Role } from '../../packages/server-kit/http.ts';
import { when } from '../../packages/server-kit/records.ts';
import { andList, nearNames } from './copilot-reading.ts';
import { istDate, readDay } from './spoken-time.ts';

// Working out who or what a person means: by name, by "her" or "the first one", or by asking. Plain rules do this, not
// the AI model, so two people with the same name are never mixed up. Everything is read through `api`, with the signed-in
// person's own session.

export type Kind = 'candidate' | 'job' | 'interview' | 'work_queue';
/** One line of a list. `is` lets someone say "the first one" afterwards. */
export interface Item { title: string; detail?: string; link?: string; is?: { type: Kind; id: string; candidate?: string } }
export interface Shown { type: Kind; id: string; name: string; candidate?: string }
/** What each button stands for. The details are kept here, so a click needs no AI and cannot be misread. */
export interface Choice { label: string; args: Args }
/** A change waiting for a yes. */
export interface Pending {
  method?: 'POST' | 'PATCH'; path: string; body: unknown; done: string; link?: string;
  /** What must still be true when they say yes, in case a teammate changed it in between. */
  still?: { path: string; list?: string; id?: string; is: Record<string, unknown> };
  /** What the API makes here, so "it" means the new one afterwards. */
  makes?: Kind;
  /** An invitation goes out with this change: for this interview, or with '' for the one it makes. */
  invites?: string;
  /** The page of what the API makes: this address and the new id. */
  opens?: string;
  /** What the API counted. The number stands in `done` where it says {n}. */
  counts?: string;
  /** What to offer when AI does not answer. The next message can take it without any AI (S6 EC-21). */
  instead?: { text: string; choices: Choice[] };
}
export interface Reply {
  text: string; items?: Item[]; link?: string; quote?: string;
  /** The detail that is missing. Whatever the person says next can fill it in. */
  need?: string; choices?: Choice[];
  /** Buttons that send a complete new request. */
  options?: { label: string; message: string }[];
  /** Nothing happens until the person says yes. */
  confirm?: Pending; target?: { type: Kind; id: string };
  /** Who or what else this was about, so "her" and "it" work in the next message. */
  about?: Partial<Record<Kind, string>>;
  /** What the AI calls made for this answer cost, in rupees. */
  spent?: number;
  /** A text that AI wrote, kept so that "make it shorter" has something to start from. */
  draft?: string;
}
export interface Memory {
  about: Partial<Record<Kind, string>>; /** Newest first. */ lists: Shown[][];
  /** The task this chat named alone last. Null when several tasks were shown since, undefined when it was about no task. */
  task?: string | null;
}
export interface Call {
  actor: Actor; now: Date; memory: Memory;
  /** The person's own words. Plain rules read "how many", "next" and "my" from them. */
  said?: string;
  /** Only the latest message, and the detail that was asked for before it. */
  typed?: string; asked?: string;
  /** The conditions in those words that no detail covers, for a look-up that would rather ask (S6 BR-16). */
  left?: string[];
  /** The last text that AI wrote in this chat, when the person asks to change it. */
  draft?: string;
  /** What AI has cost for this request so far, in rupees. */
  spent?: number;
  api(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<any>;
}
/** A name that starts with "_" holds what plain rules read. No AI model can give such a detail, and none is told about it. */
export type Args = Record<string, string | undefined>;
export interface Tool {
  name: string; does: string; args: string[]; roles: Role[];
  /** Only shows things, so it can share one answer with others, and says which words it could not use. */
  reads?: true;
  /** When this detail is corrected, these others belonged to the old one and are dropped. */
  resets?: Record<string, string[]>;
  /** The detail that says whom or what the request is about. Somebody else is a new request, and takes over nothing. */
  whom?: string;
  /** Words that this look-up means by itself with these details, so they were not left out. */
  covers?(a: Args, said: string): RegExp | null;
  /** Words of a status that matter here. When no detail holds them, the answer says so. */
  cares?: RegExp;
  /** Who to ask instead, when the plain refusal does not say it. */
  refuses?(role: string, a: Args): string | undefined;
  run(c: Call, a: Args): Promise<Reply>;
}

/** Stops a tool early, with a question or with the reason nothing was done. */
export class Answer extends Error { constructor(readonly reply: Reply) { super(reply.text); } }
export const ask = (text: string, more: Omit<Reply, 'text'> = {}): never => { throw new Answer({ text, ...more }); };
export const notADay = (said: string) => `I did not understand "${said}". Which day do you mean? Say it like "Friday" or "8 January".`;

// ---- Words ----------------------------------------------------------------------------------------
const low = (s: unknown) => String(s ?? '').toLowerCase();
/** A hyphen counts as a space, so "full stack" is "Full-Stack" (S6 BR-17). */
const wordsOf = (s: string) => low(s).split(/[^\p{L}\p{N}.+#@]+/u).filter(Boolean);
/** Every word they said starts some word of the text: "rohan v" fits "Rohan Verma". Words written together fit too: "fullstack". */
export const fits = (heard: string, text: string) => {
  const have = wordsOf(text), said = wordsOf(heard), joined = said.join('');
  return said.every((w) => have.some((h, i) => h.startsWith(w) || (w.length > 5 && `${h}${have[i + 1] ?? ''}`.startsWith(w)))) || (said.length > 1 && joined.length > 5 && have.some((h) => h.startsWith(joined)));
};
const whole = (heard: string, text: string) => { const have = wordsOf(text); return wordsOf(heard).every((w) => have.includes(w)); };
export const clean = (s?: string) => (s ?? '').trim().replace(/['’]s$/i, '');

/** Once we know who is meant, the detail keeps the id as well: "Maya Chen <id>". Later messages cannot shift it. */
export const pin = (name: string, id: string) => `${name.replace(/[<>]/g, '')} <${id}>`;
export const pinned = (s?: string) => s?.match(/<([0-9a-f-]{36})>$/)?.[1];
export const unpin = (s: string) => s.replace(/ <[0-9a-f-]{36}>$/, '');

const COUNT: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, '1st': 0, '2nd': 1, '3rd': 2, '4th': 3, '5th': 4, last: -1 };
const POSITION = /^(?:the\s+)?(?:number\s+|#)?(first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th|[1-8])(?:\s+(?:one|person|candidate|interview|task|job))?$/i;
const POINTING: Record<Kind, RegExp> = {
  candidate: /^(?:him|her|them|they|he|she|his|their|this|that|(?:this|that|the|the same) (?:person|candidate|one))$/i,
  interview: /^(?:it|this|that|(?:this|that|the|the same) (?:interview|one|meeting))$/i,
  job: /^(?:it|this|that|(?:this|that|the|the same) (?:job|role|position|one))$/i,
  work_queue: /^(?:it|this|that|(?:this|that|the|the same) (?:task|one))$/i,
};
/** The id behind "her" or "the second one", from this chat. Undefined when the words are something else, such as a name. */
export function pointedAt(c: Call, heard: string, kind: Kind, question: { text: string; need: string }): string | undefined {
  const place = heard.match(POSITION)?.[1].toLowerCase();
  if (place) {
    const idOf = (x: Shown) => (x.type === kind ? x.id : kind === 'candidate' ? x.candidate : undefined);
    const list = c.memory.lists.map((l) => l.map(idOf).filter((x): x is string => Boolean(x))).find((l) => l.length);
    if (!list) return undefined;
    const n = COUNT[place] ?? Number(place) - 1;
    return list.at(n) ?? ask(`That list only has ${list.length}. ${question.text}`, { need: question.need });
  }
  return POINTING[kind].test(heard) ? c.memory.about[kind] ?? ask(question.text, { need: question.need }) : undefined;
}

/** "Did you mean Rohan Verma?", with a button for each saved name that is near. A near name is never taken by itself (S6 BR-23). */
export function didYouMean(heard: string, what: string, need: string, all: any[], name: (x: any) => string, detail: (x: any) => string = () => ''): never {
  const near = nearNames(heard, all.map(name));
  if (!near.length) return ask(`I could not find ${what} called "${heard}". Try another name.`, { need });
  return ask(`I could not find ${what} called "${heard}". Did you mean ${andList(near).replace(' and ', ' or ')}?`, { need, choices: choices(near.flatMap((n) => all.filter((x) => name(x) === n)), need, name, detail) });
}
/** One match is used, none is said plainly, and several become buttons. It never guesses between two people. */
export function pick(heard: string, need: string, found: any[], what: string, name: (x: any) => string, detail: (x: any) => string, all: any[] = []): any {
  if (!found.length) return didYouMean(heard, what, need, all, name, detail);
  // "Sam" means Sam before it means Sameer.
  const list = [found.filter((x) => low(name(x)) === low(heard)), found.filter((x) => whole(heard, name(x)))].find((l) => l.length) ?? found;
  if (list.length === 1) return list[0];
  return ask(`Which one do you mean by "${heard}"?`, { need, choices: choices(list, need, name, detail) });
}
export function choices(list: any[], need: string, name: (x: any) => string, detail: (x: any) => string = () => ''): Choice[] {
  const labels = list.slice(0, 6).map((x) => [name(x), detail(x)].filter(Boolean).join(', '));
  return labels.map((label, i) => ({ label: labels.indexOf(label) === i ? label : `${label} (${labels.slice(0, i + 1).filter((l) => l === label).length})`, args: { [need]: pin(name(list[i]), list[i].id) } }));
}

// ---- People, jobs, tasks and interviews ---------------------------------------------------------------
const team = (c: Call): Promise<any[]> => c.api('GET', '/team');
const peopleCalled = async (c: Call, heard: string): Promise<any[]> =>
  ((await c.api('GET', `/candidates?search=${encodeURIComponent(heard.includes('@') ? heard : wordsOf(heard)[0] ?? heard)}`)) as any[])
    .filter((r) => (heard.includes('@') ? low(r.email) === low(heard) : fits(heard, r.full_name)));

/** `only` finishes the sentence "Priya is on your team, not a candidate", for when the name belongs to a teammate. `key` is the detail that holds the name. */
export async function candidate(c: Call, a: Args, question: string, only = '', key = 'candidate'): Promise<any> {
  const heard = clean(a[key]);
  if (!heard) return ask(question, { need: key });
  const id = pinned(heard) ?? pointedAt(c, heard, 'candidate', { text: 'Who do you mean? Please say their name.', need: key });
  let who: any;
  if (id) who = await c.api('GET', `/candidates/${id}`);
  else {
    const found = await peopleCalled(c, heard);
    if (!found.some((r) => heard.includes('@') || whole(heard, r.full_name))) {
      const mate = (await team(c)).find((t) => whole(heard, t.full_name));
      if (mate) return ask(`${mate.full_name} is on your team, not a candidate.${only && ` ${only}`}`, { need: key });
    }
    // Only when nobody has this name are the others read, to find one that is near.
    who = pick(heard, key, found, 'a candidate', (r) => r.full_name, (r) => r.email, found.length || heard.includes('@') ? [] : await c.api('GET', '/candidates'));
  }
  a[key] = pin(who.full_name, who.id);
  return who;
}
/** The teammate with this name, when no candidate has it. */
export async function onlyTeammate(c: Call, name: string | undefined): Promise<any> {
  const heard = clean(name);
  if (!heard || pinned(heard)) return undefined;
  return (await peopleCalled(c, heard)).some((r) => whole(heard, r.full_name)) ? undefined : (await team(c)).find((t) => whole(heard, t.full_name));
}

/** "Neha and Avery" can come in either order. If only the second one is a candidate, they swap places. */
export async function untangle(c: Call, a: Args) {
  if (!a.candidate || !a.interviewer || pinned(a.candidate) || pinned(a.interviewer)) return;
  const named = async (heard: string) => (await peopleCalled(c, heard)).some((r) => whole(heard, r.full_name));
  if (await named(clean(a.candidate)) || !(await team(c)).some((t) => whole(clean(a.candidate), t.full_name)) || !(await named(clean(a.interviewer)))) return;
  [a.candidate, a.interviewer] = [a.interviewer, a.candidate];
}

export async function teammate(c: Call, a: Args, need: string, question: string, offer: Choice[] = []): Promise<any> {
  const heard = clean(a[need]);
  if (!heard) return ask(question, { need, choices: offer });
  if (/^(?:me|myself)$/i.test(heard)) return { id: c.actor.id, full_name: c.actor.name, role: c.actor.role, can_interview: true };
  const rows = await team(c), id = pinned(heard);
  const who = id ? rows.find((r) => r.id === id) ?? ask('That teammate is no longer active. Who else?', { need }) : pick(heard, need, rows.filter((r) => fits(heard, r.full_name)), 'a teammate', (r) => r.full_name, (r) => low(r.role).replaceAll('_', ' '), rows);
  a[need] = pin(who.full_name, who.id);
  return who;
}

export const bareJob = (s?: string) => clean(s).replace(/^(?:the|our|my|an?)\s+/i, '').replace(/(?<=\S)\s+(?:job|role|position|opening)$/i, '');
/** Whether an application is for the job they named. Without a name, any job will do. */
export function forJob(c: Call, a: Args): (x: { job_id: string; job: string }) => boolean {
  if (!a.job) return () => true;
  const id = pinned(a.job) ?? pointedAt(c, clean(a.job), 'job', { text: 'Which job do you mean?', need: 'job' });
  // Read now, because the detail gets the id of the job once somebody works out which one it is.
  const heard = bareJob(a.job);
  return (x) => (id ? x.job_id === id : fits(heard, x.job));
}
export async function job(c: Call, a: Args, question: string): Promise<any> {
  const heard = bareJob(a.job);
  const rows: any[] = await c.api('GET', '/jobs');
  if (!heard) return ask(question, { need: 'job', choices: choices(rows.filter((j) => ['open', 'draft'].includes(j.status)), 'job', (j) => j.title) });
  const id = pinned(heard) ?? pointedAt(c, clean(a.job), 'job', { text: 'Which job do you mean?', need: 'job' });
  const found = id ? rows.find((j) => j.id === id) ?? ask('That job is no longer there. Which job do you mean?', { need: 'job' }) : pick(heard, 'job', rows.filter((j) => fits(heard, j.title)), 'a job', (j) => j.title, (j) => j.location ?? j.status, rows);
  a.job = pin(found.title, found.id);
  return found;
}

/** A task by any words in it. With nothing said, the one due first when they take one, and never a guess about their own (BR-5). */
export async function task(c: Call, a: Args, view: 'open' | 'mine'): Promise<any> {
  const rows = ((await c.api('GET', `/work-queue?view=${view}`)) as any[]).filter((t) => view === 'mine' || t.status === 'open');
  const none = () => ask(view === 'mine' ? 'You have no tasks of your own right now.' : 'There are no open tasks to take.', { link: '/queue' });
  // "It" is nobody's guess either: after a list of tasks it means as little as saying nothing.
  const said = clean(a.task), heard = view === 'mine' && c.memory.task === null && POINTING.work_queue.test(said) ? '' : said, question = { text: 'Which task do you mean?', need: 'task' };
  const keep = (t: any) => { a.task = pin(t.title, t.id); return t; };
  const about = (t: any) => `${t.title} ${t.detail ?? ''} ${t.category.replaceAll('_', ' ')}`, due = (t: any) => (t.due_at ? `due ${when(t.due_at)}` : '');
  const id = heard ? pinned(heard) ?? pointedAt(c, heard, 'work_queue', question) : undefined;
  if (!heard || (!id && /^(?:the )?(?:next|first|top|most urgent|urgent|any)(?: one)?$/i.test(heard))) {
    if (!rows.length) return none();
    if (view === 'open') return keep(rows[0]);
    const last = c.memory.task, meant = heard ? undefined : last ? rows.find((t) => t.id === last) : last === undefined && rows.length === 1 ? rows[0] : undefined;
    return meant ? keep(meant) : ask('Which of your tasks do you mean?', { need: 'task', link: '/queue', choices: choices(rows, 'task', (t) => t.title, due) });
  }
  const found = rows.filter((t) => (id ? t.id === id : fits(heard, about(t))));
  if (found.length) return keep(pick(heard, 'task', found, 'a task', (t) => t.title, due));
  // It may exist, but with someone else.
  const other = ((await c.api('GET', '/work-queue?view=open')) as any[]).find((t) => (id ? t.id === id : fits(heard, about(t))));
  if (other) return ask(other.owner ? `${other.owner} has that task.` : 'Nobody has that task yet. Take it first.', { link: '/queue' });
  return rows.length ? ask(`I could not find ${view === 'mine' ? 'a task of yours' : 'an open task'} about "${unpin(heard)}".`, { link: '/queue', need: 'task' }) : none();
}

/** An interview that has not started yet, by who it is with and, if they said it, its day. */
export async function interview(c: Call, a: Args, question: string): Promise<any> {
  const rows = ((await c.api('GET', '/interviews?view=upcoming')) as any[]).filter((i) => i.status !== 'in_progress');
  const name = (i: any) => `${i.candidate}, ${i.round ?? i.job}`, keep = (i: any) => { a.candidate = pin(name(i), i.id); return i; };
  const offer = (list: any[]) => choices(list, 'candidate', name, (i) => when(i.scheduled_start_at));
  if (!rows.length) return ask('There are no upcoming interviews.', { link: '/interviews' });
  const need = { text: question, need: 'candidate' }, nothing = () => ask(question, { need: 'candidate', choices: offer(rows) });
  const last = c.memory.about.interview, day = readDay(a.current_day, c.now);
  if (a.current_day && !day) return ask(notADay(a.current_day), { need: 'current_day' });
  let heard = clean(a.candidate);
  // A day without a name means the one just talked about only when it is on that day.
  if (day && (!heard || POINTING.interview.test(heard)) && !rows.some((i) => i.id === last && istDate(i.scheduled_start_at) === day)) {
    const then = rows.filter((i) => istDate(i.scheduled_start_at) === day);
    if (then.length === 1 && !heard) return keep(then[0]);
    return ask(then.length ? 'Which interview do you mean?' : 'There is no interview on that day. Which one do you mean?', { need: 'candidate', choices: offer(then.length ? then : rows) });
  }
  // With nothing said, the one just talked about is meant, but only while it is still coming up.
  if (!heard && !rows.some((i) => i.id === last)) return nothing();
  if (!heard || POINTING.interview.test(heard)) heard = last ? pin('it', last) : nothing();
  const id = pinned(heard) ?? pointedAt(c, heard, 'interview', need);
  if (id) return keep(rows.find((i) => i.id === id) ?? ask('That interview is over or cancelled. Which one do you mean?', { need: 'candidate', choices: offer(rows) }));

  const person = pointedAt(c, heard, 'candidate', need);
  let found = rows.filter((i) => (person ? i.candidate_id === person : fits(heard, i.candidate)));
  if (!found.length && !person) found = rows.filter((i) => fits(heard, i.interviewer ?? ''));
  const who = person ? 'that person' : heard, near = found.length || person ? [] : nearNames(heard, rows.map((i) => i.candidate));
  if (near.length) return ask(`I could not find an upcoming interview with ${who}. Did you mean ${andList(near).replace(' and ', ' or ')}?`, { need: 'candidate', choices: offer(rows.filter((i) => near.includes(i.candidate))) });
  if (!found.length) return ask(`I could not find an upcoming interview with ${who}.`, { need: 'candidate', choices: offer(rows) });
  const then = day ? found.filter((i) => istDate(i.scheduled_start_at) === day) : found;
  if (!then.length) return ask(`There is no interview with ${who} on that day. Which one do you mean?`, { need: 'candidate', choices: offer(found) });
  if (then.length > 1) return ask('Which interview do you mean?', { need: 'candidate', choices: offer(then) });
  return keep(then[0]);
}
