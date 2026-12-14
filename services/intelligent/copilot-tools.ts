import { HIRING, INTERVIEWERS, type Actor, type Role } from '../../packages/server-kit/http.ts';
import { when } from '../../packages/server-kit/records.ts';
import { DAYS, istDate, readDay, readTime, toInstant } from './spoken-time.ts';

// What Copilot can do. A tool may only use `api`, which sends a normal request to this product's own API with the
// signed-in person's session. So Copilot can never do more than that person could do by clicking.

export interface Item { title: string; detail?: string; link?: string }
export interface Pending { path: string; body: unknown; done: string; link?: string }
export interface Reply {
  text: string; items?: Item[]; link?: string; quote?: string;
  /** Buttons that send a complete new command, for when something is missing or fits two people. */
  options?: { label: string; message: string }[];
  /** A change that reaches someone else. Nothing happens until the person presses Confirm. */
  confirm?: Pending; target?: { type: 'candidate' | 'job' | 'interview' | 'work_queue'; id: string };
}
export interface Call {
  actor: Actor; message: string; now: Date;
  api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any>;
  /** The candidate last talked about in this chat, for "send her a message". */
  lastCandidate(): Promise<string | null>;
}
/** Stops a tool early with a question or a plain answer. */
export class Answer extends Error { constructor(readonly reply: Reply) { super(reply.text); } }
const ask = (text: string, more: Omit<Reply, 'text'> = {}): never => { throw new Answer({ text, ...more }); };

type Args = Record<string, string | undefined>;
interface Tool { name: string; does: string; args: string[]; roles: Role[]; run(c: Call, a: Args): Promise<Reply> }
const EVERYONE: Role[] = [...INTERVIEWERS, 'ai_operator'], TEAM: Role[] = [...HIRING, 'internal_interviewer'];

// ---- Finding what the person means --------------------------------------------------------------
const low = (s: unknown) => String(s ?? '').toLowerCase();
const wordsOf = (s: string) => low(s).split(/[^\p{L}\p{N}.+#@-]+/u).filter(Boolean);
/** Every word they said starts some word of the text: "rohan v" fits "Rohan Verma". */
const fits = (heard: string, text: string) => { const have = wordsOf(text); return wordsOf(heard).every((w) => have.some((h) => h.startsWith(w))); };
/** The same command with a little more on the end. */
const plus = (c: Call, more: string) => `${c.message.replace(/[.?!\s]+$/, '')} ${more}`;

/** One match is used, none is said plainly, and several become buttons. It never guesses between two people. */
function pick(c: Call, heard: string, found: any[], what: string, name: (x: any) => string, unique: (x: any) => string, detail: (x: any) => string = () => ''): any {
  if (!found.length) return ask(`I could not find ${what} called "${heard}".`);
  // "Sam" means Sam before it means Sameer.
  const exact = found.filter((x) => low(name(x)) === low(heard)), whole = found.filter((x) => wordsOf(heard).every((w) => wordsOf(name(x)).includes(w)));
  const list = [exact, whole].find((l) => l.length) ?? found;
  if (list.length === 1) return list[0];
  const at = low(c.message).indexOf(low(heard));
  const options = at < 0 ? [] : list.slice(0, 6).map((x) => {
    const twins = list.filter((y) => low(name(y)) === low(name(x))).length > 1;
    return { label: [name(x), detail(x)].filter(Boolean).join(', '), message: c.message.slice(0, at) + (twins ? unique(x) : name(x)) + c.message.slice(at + heard.length) };
  });
  return ask(`Which one do you mean by "${heard}"?`, { options });
}

async function candidate(c: Call, heard: string | undefined, question: string) {
  if (!heard) return ask(question);
  if (/^(?:him|her|them|they|he|she|this (?:person|candidate))$/i.test(heard)) {
    const last = await c.lastCandidate();
    return last ? c.api('GET', `/candidates/${last}`) : ask('Who do you mean? Please say their name.');
  }
  const email = heard.includes('@');
  const rows: any[] = await c.api('GET', `/candidates?search=${encodeURIComponent(email ? heard : wordsOf(heard)[0] ?? heard)}`);
  return pick(c, heard, rows.filter((r) => (email ? low(r.email) === low(heard) : fits(heard, r.full_name))), 'a candidate', (r) => (email ? r.email : r.full_name), (r) => r.email, (r) => r.applications[0]?.job ?? r.email);
}
async function teammate(c: Call, heard: string) {
  if (/^(?:me|myself)$/i.test(heard)) return { id: c.actor.id, full_name: c.actor.name, role: c.actor.role, can_interview: true };
  const rows: any[] = await c.api('GET', '/team');
  return pick(c, heard, rows.filter((r) => fits(heard, r.full_name)), 'a teammate', (r) => r.full_name, (r) => r.full_name);
}
async function jobNamed(c: Call, heard: string | undefined, question: string) {
  if (!heard) return ask(question);
  const rows: any[] = await c.api('GET', '/jobs');
  return pick(c, heard, rows.filter((r) => fits(heard, r.title)), 'a job', (r) => r.title, (r) => r.title, (r) => r.location ?? '');
}
/** A task by any words in it. With nothing said, the one due first. */
async function taskAbout(c: Call, heard: string | undefined, view: 'open' | 'mine') {
  const rows = ((await c.api('GET', `/work-queue?view=${view}`)) as any[]).filter((t) => view === 'mine' || t.status === 'open');
  const none = () => ask(view === 'mine' ? 'You have no tasks of your own right now.' : 'There are no open tasks to take.', { link: '/queue' });
  if (!heard || /^(?:next|first|top|most urgent|urgent|any|latest)$/i.test(heard)) return rows[0] ?? none();
  const about = (t: any) => `${t.title} ${t.detail ?? ''} ${t.category.replaceAll('_', ' ')}`;
  const found = rows.filter((t) => fits(heard, about(t)));
  if (found.length) return pick(c, heard, found, 'a task', (t) => t.title, (t) => t.title);
  // It may exist, but with someone else.
  const other = ((await c.api('GET', '/work-queue?view=open')) as any[]).find((t) => fits(heard, about(t)));
  if (other) return ask(other.owner ? `${other.owner} has that task.` : 'Nobody has that task yet. Take it first.', { link: '/queue' });
  return rows.length ? ask(`I could not find ${view === 'mine' ? 'a task of yours' : 'an open task'} about "${heard}".`, { link: '/queue' }) : none();
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);
const longDay = (date: string) => new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const CHANNEL = { email: 'email', sms: 'SMS' };
const OVER = ['rejected', 'withdrawn', 'hired'];
const taskItem = (t: any): Item => ({
  title: t.title, link: '/queue',
  detail: [t.status === 'completed' ? 'Done' : t.owner ? `With ${t.owner}` : 'Nobody has it yet', t.due_at && t.status !== 'completed' ? `due ${when(t.due_at)}` : ''].filter(Boolean).join(', '),
});

// ---- The tools ------------------------------------------------------------------------------------
export const TOOLS: Tool[] = [
  {
    name: 'list_tasks', does: 'Show Work Queue tasks. view is open, mine or completed.', args: ['view'], roles: TEAM,
    async run(c, a) {
      const view = a.view === 'mine' || a.view === 'completed' ? a.view : 'open';
      const rows: any[] = await c.api('GET', `/work-queue?view=${view}`);
      const [one, many] = { open: ['unfinished task', 'unfinished tasks'], mine: ['task of your own', 'tasks of your own'], completed: ['finished task', 'finished tasks'] }[view];
      return { text: rows.length ? `There ${rows.length === 1 ? 'is' : 'are'} ${plural(rows.length, one, many)}.` : `There are no ${many}.`, items: rows.slice(0, 8).map(taskItem), link: '/queue' };
    },
  },
  {
    name: 'claim_task', does: 'Take an open task. task is words from its title, or empty for the most urgent one.', args: ['task'], roles: TEAM,
    async run(c, a) {
      const t = await taskAbout(c, a.task, 'open');
      await c.api('POST', `/work-queue/${t.id}/claim`, { version: t.version });
      return { text: `"${t.title}" is now yours.${t.detail ? ` ${t.detail}` : ''}`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'complete_task', does: 'Mark one of your own tasks as done. note is optional.', args: ['task', 'note'], roles: TEAM,
    async run(c, a) {
      const t = await taskAbout(c, a.task, 'mine');
      await c.api('POST', `/work-queue/${t.id}/complete`, { note: a.note ?? '', version: t.version });
      return { text: `Marked "${t.title}" as done.`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'release_task', does: 'Put one of your own tasks back in the queue for someone else.', args: ['task'], roles: TEAM,
    async run(c, a) {
      const t = await taskAbout(c, a.task, 'mine');
      await c.api('POST', `/work-queue/${t.id}/release`, { version: t.version });
      return { text: `"${t.title}" is back in the queue.`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'handoff_task', does: 'Give one of your own tasks to a teammate. note tells them why.', args: ['task', 'person', 'note'], roles: TEAM,
    async run(c, a) {
      const t = await taskAbout(c, a.task, 'mine');
      const to = await teammate(c, a.person ?? ask('Who should get this task?'));
      await c.api('POST', `/work-queue/${t.id}/handoff`, { to_user_id: to.id, note: a.note ?? 'Please take this over.', version: t.version });
      return { text: `${to.full_name} now has "${t.title}".`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'add_task', does: 'Add a new task to the Work Queue. title says what needs doing.', args: ['title'], roles: HIRING,
    async run(c, a) {
      const title = sentence((a.title ?? ask('What needs doing? Try "Add a task to call Maya about her portfolio".')).slice(0, 200));
      const t = await c.api('POST', '/work-queue', { title });
      return { text: `Added the task "${title}". It is due in 24 hours.`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'find_candidates', does: 'Find people by skills, experience or background. query is what to look for.', args: ['query'], roles: HIRING,
    async run(c, a) {
      const q = a.query ?? ask('What should they know? Try "Find people who know Kafka".');
      const { rows } = await c.api('GET', `/copilot/search?q=${encodeURIComponent(q)}`);
      if (!rows.length) return { text: `Nobody in your candidates matches "${q}" yet.`, link: '/candidates' };
      return {
        text: `${plural(rows.length, 'person', 'people')} ${rows.length === 1 ? 'fits' : 'fit'} "${q}", best match first.`, link: '/candidates',
        items: rows.map((p: any) => ({ title: p.title, detail: [p.skills.length ? `Knows ${p.skills.join(', ')}` : '', p.years != null ? plural(p.years, 'year') : '', p.place].filter(Boolean).join(' · '), link: `/candidates/${p.id}` })),
      };
    },
  },
  {
    name: 'candidate_summary', does: 'Say what is known about one candidate.', args: ['candidate'], roles: HIRING,
    async run(c, a) {
      const who = await candidate(c, a.candidate, 'Which candidate?');
      const p = await c.api('GET', `/candidates/${who.id}`);
      const next = p.interviews.filter((i: any) => i.status === 'scheduled' && new Date(i.scheduled_start_at) > c.now).at(-1);
      const about = [`${p.full_name}`, p.total_experience_yrs != null ? `${plural(p.total_experience_yrs, 'year')} of experience` : '', p.current_location].filter(Boolean).join(', ');
      return {
        text: [`${about}.`, p.resume_summary, next ? `Next interview: ${next.round ?? next.job}, ${when(next.scheduled_start_at)}.` : 'No interview is planned.'].filter(Boolean).join(' '),
        items: p.applications.map((x: any) => ({ title: x.job, detail: `${sentence(x.stage)}${x.ai_match_score != null ? `, skills match ${Math.round(x.ai_match_score)}%` : ''}`, link: `/jobs/${x.job_id}` })),
        link: `/candidates/${p.id}`, target: { type: 'candidate', id: p.id },
      };
    },
  },
  {
    name: 'top_candidates', does: 'Show the highest scoring candidates for one job.', args: ['job'], roles: HIRING,
    async run(c, a) {
      const job = await jobNamed(c, a.job, 'For which job?'), done = { link: `/jobs/${job.id}`, target: { type: 'job' as const, id: job.id } };
      const board = ((await c.api('GET', `/jobs/${job.id}/scoreboard`)).entries as any[]).filter((e) => !OVER.includes(e.stage)).slice(0, 5);
      if (board.length) return { ...done, text: `Interview scores for ${job.title}. The decision is yours.`, items: board.map((e) => ({ title: e.candidate, detail: `${Math.round(e.weighted_total_score)} out of 100 after ${plural(e.rounds_completed, 'interview')}`, link: `/candidates/${e.candidate_id}` })) };
      const apps = ((await c.api('GET', `/applications?job_id=${job.id}`)) as any[]).filter((x) => !OVER.includes(x.stage)).slice(0, 5);
      if (!apps.length) return { ...done, text: `Nobody has applied for ${job.title} yet.` };
      return { ...done, text: `Nobody has been interviewed for ${job.title} yet, so this only compares skills.`, items: apps.map((x) => ({ title: x.full_name, detail: x.ai_match_score == null ? 'No match score yet' : `Skills match ${Math.round(x.ai_match_score)}%`, link: `/candidates/${x.candidate_id}` })) };
    },
  },
  {
    name: 'list_jobs', does: 'Show jobs. search is optional.', args: ['search'], roles: HIRING,
    async run(c, a) {
      if (a.search) {
        const { rows } = await c.api('GET', `/copilot/search?type=jobs&q=${encodeURIComponent(a.search)}`);
        return { text: rows.length ? `${plural(rows.length, 'job')} about "${a.search}", best match first.` : `No job mentions "${a.search}".`, items: rows.map((j: any) => ({ title: j.title, detail: [sentence(j.status), j.place].filter(Boolean).join(' · '), link: `/jobs/${j.id}` })), link: '/jobs' };
      }
      const rows = ((await c.api('GET', '/jobs')) as any[]).filter((j) => ['open', 'draft', 'paused'].includes(j.status));
      return { text: rows.length ? `You have ${plural(rows.length, 'job')} in progress.` : 'You have no jobs in progress.', items: rows.slice(0, 8).map((j) => ({ title: j.title, detail: `${sentence(j.status)} · ${plural(j.candidates, 'candidate')}`, link: `/jobs/${j.id}` })), link: '/jobs' };
    },
  },
  {
    name: 'create_job', does: 'Create a draft job. title is the role, description is the job description in their words.', args: ['title', 'description'], roles: HIRING,
    async run(c, a) {
      const title = a.title ? sentence(a.title) : ask('What is the job called? Try "Create a job for a Backend Engineer: builds our payment services in Node.js and PostgreSQL".');
      if ((a.description?.length ?? 0) < 20) ask(`Add a sentence or two about the role after a colon, like "Create a job for ${title}: builds our payment services in Node.js and PostgreSQL".`);
      const read = await c.api('POST', '/jobs/parse-jd', { text: a.description });
      const known = Object.fromEntries(['must_have_skills', 'nice_to_have_skills', 'experience_min_yrs', 'experience_max_yrs', 'location', 'work_mode', 'ctc_min_inr', 'ctc_max_inr'].filter((k) => read[k] != null).map((k) => [k, read[k]]));
      const j = await c.api('POST', '/jobs', { ...known, title, jd_raw_text: a.description, status: 'draft' });
      return { text: `Created a draft job, ${j.title}.${j.must_have_skills.length ? ` Skills found: ${j.must_have_skills.join(', ')}.` : ''} Add interview rounds and open it when you are ready.`, link: `/jobs/${j.id}`, target: { type: 'job', id: j.id } };
    },
  },
  {
    name: 'list_interviews', does: 'Show interviews. view is upcoming, completed or feedback (waiting for feedback). person and day are optional.', args: ['view', 'person', 'day'], roles: INTERVIEWERS,
    async run(c, a) {
      const view = a.view === 'completed' || a.view === 'feedback' ? a.view : 'upcoming', day = readDay(a.day, c.now);
      const rows = ((await c.api('GET', `/interviews?view=${view}`)) as any[]).filter((i) => (!a.person || fits(a.person, i.candidate) || fits(a.person, i.interviewer ?? '')) && (!day || istDate(i.scheduled_start_at) === day));
      const kind = { upcoming: 'upcoming interview', completed: 'finished interview', feedback: 'interview' }[view];
      const about = `${view === 'feedback' ? ' waiting for feedback' : ''}${a.person ? ` for ${a.person}` : ''}${day ? ` on ${longDay(day)}` : ''}.`;
      return { text: rows.length ? `${plural(rows.length, kind)}${about}` : `There are no ${kind}s${about}`, items: rows.slice(0, 8).map((i) => ({ title: `${i.candidate}, ${i.round ?? i.job}`, detail: `${when(i.scheduled_start_at)} with ${i.interviewer ?? 'nobody yet'}`, link: `/interviews/${i.id}` })), link: '/interviews' };
    },
  },
  {
    name: 'schedule_interview', does: 'Book an interview. Copy candidate, interviewer, day and time as said. round and job only if said.', args: ['candidate', 'interviewer', 'day', 'time', 'round', 'job'], roles: HIRING,
    async run(c, a) {
      const who = await candidate(c, a.candidate, 'Who is the interview with? Try "Schedule Rohan with Avery on Tuesday at 3pm".');
      const p = await c.api('GET', `/candidates/${who.id}`), target = { type: 'candidate' as const, id: p.id as string }, link = `/candidates/${p.id}`, first = p.full_name.split(' ')[0];
      const apps = p.applications.filter((x: any) => !OVER.includes(x.stage) && ['open', 'draft'].includes(x.job_status) && (!a.job || fits(a.job, x.job)));
      if (!apps.length) ask(`${p.full_name} is not an active applicant for ${a.job ?? 'any open job'}. Add them to the job first.`, { link, target });
      if (apps.length > 1) ask(`${p.full_name} has applied for ${apps.length} jobs. Which one is this for?`, { options: apps.map((x: any) => ({ label: x.job, message: plus(c, `for the ${x.job} job`) })), target });

      const job = await c.api('GET', `/jobs/${apps[0].job_id}`);
      const ready = job.rounds.filter((r: any) => r.interview_mode === 'human_video' && r.kit_status === 'approved');
      if (!ready.length) ask(`No interview round for ${job.title} is ready. Approve the questions for a round first.`, { link: `/jobs/${job.id}`, target });
      const had = new Set(p.interviews.filter((i: any) => i.job === job.title && !['cancelled', 'no_show', 'failed'].includes(i.status)).map((i: any) => i.round));
      const round = ready.find((r: any) => (a.round ? fits(a.round, r.title) : !had.has(r.title)));
      if (!round) ask(a.round ? `I could not find a ready round called "${a.round}". These are ready: ${ready.map((r: any) => r.title).join(', ')}.` : `${p.full_name} already has an interview for every round that is ready. Say which round to repeat, like "Schedule ${/^[aeiou]/i.test(ready[0].title) ? 'an' : 'a'} ${ready[0].title.replace(/ interview$/i, '')} interview for ${first}".`, { link, target });

      if (!a.interviewer) {
        const team = ((await c.api('GET', '/team')) as any[]).filter((t) => t.can_interview && ['internal_interviewer', 'external_expert'].includes(t.role));
        ask(`Who should interview ${p.full_name}?`, { options: team.slice(0, 6).map((t) => ({ label: t.full_name, message: plus(c, `with ${t.full_name}`) })), target });
      }
      const person = await teammate(c, a.interviewer!);
      if (!person.can_interview) ask(`${person.full_name} has not been approved as an interviewer yet.`, { target });

      const day = readDay(a.day, c.now);
      if (!day) {
        const next = Array.from({ length: 7 }, (_, i) => istDate(c.now.getTime() + (i + 1) * 86_400_000)).filter((d) => ![0, 6].includes(new Date(d).getUTCDay())).slice(0, 4);
        ask('Which day?', { options: next.map((d) => ({ label: longDay(d), message: plus(c, `on ${longDay(d).split(', ')[1]}`) })), target });
      }
      const slots: string[] = (await c.api('GET', `/interviews/slots?interviewer_id=${person.id}&date=${day}&minutes=${round.duration_minutes}`)).slots;
      const time = readTime(a.time);
      if (!time) {
        ask(slots.length ? `${person.full_name} is free at these times on ${longDay(day!)}.` : `${person.full_name} has no free time on ${longDay(day!)}. Try another day, or say an exact time to book it anyway.`,
          { options: slots.slice(0, 8).map((s) => when(s).split(', ').at(-1)!).map((t) => ({ label: t, message: plus(c, `at ${t}`) })), target });
      }
      const start = toInstant(day!, time!);
      if (start <= c.now) ask('That time has already passed. Please choose a later one.', { target });
      // Free times are listed every 30 minutes. A start in between is fine when the times on both sides are free.
      const gaps = slots.map((s) => new Date(s).getTime() - start.getTime());
      const free = gaps.some((g) => g <= 0 && g > -1_800_000) && gaps.some((g) => g >= 0 && g < 1_800_000);
      return {
        text: `Schedule ${round.title} for ${p.full_name} with ${person.full_name} on ${when(start)}?${free ? '' : ` ${person.full_name.split(' ')[0]} has not marked this time as free.`} ${first} will get an invitation.`, target, link,
        confirm: { path: '/interviews', body: { application_id: apps[0].id, round_id: round.id, interviewer_user_id: person.id, starts_at: start.toISOString() }, done: `Booked. ${p.full_name} meets ${person.full_name} on ${when(start)}, and the invitation is on its way.`, link: '/interviews' },
      };
    },
  },
  {
    name: 'send_message', does: 'Write to a candidate. channel is email, sms or whatsapp. message is their exact words.', args: ['candidate', 'channel', 'message'], roles: HIRING,
    async run(c, a) {
      const p = await candidate(c, a.candidate, 'Who should I write to? Try "Message Maya: your interview is confirmed".');
      const target = { type: 'candidate' as const, id: p.id as string }, link = `/candidates/${p.id}`;
      if (!a.message) ask(`What should it say? Try "Message ${p.full_name.split(' ')[0]}: your interview is confirmed".`, { target });
      if (a.channel === 'whatsapp') {
        const by = (label: string, verb: string) => ({ label, message: `${verb} ${p.full_name}: ${a.message}` });
        ask('WhatsApp only delivers wording it has approved, so I cannot send your own words there.', { options: [...(p.phone_e164 ? [by('Send it by SMS', 'Text')] : []), by('Send it by email', 'Email')], target, link });
      }
      const channel = a.channel === 'sms' ? 'sms' : 'email';
      if (channel !== 'email' && !p.phone_e164) ask(`${p.full_name} has no phone number, so ${CHANNEL[channel]} is not possible. You can send an email instead.`, { target, link });
      const from = (await c.api('GET', '/me')).organization, message = sentence(a.message!);
      return {
        text: `Send this to ${p.full_name} by ${CHANNEL[channel]}?`, quote: message, target, link,
        confirm: { path: '/notifications/send', body: { candidate_id: p.id, channels: [channel], subject: channel === 'email' ? `A message from ${from}` : '', message }, done: `Your message to ${p.full_name} is on its way by ${CHANNEL[channel]}.`, link },
      };
    },
  },
  {
    name: 'add_availability', does: 'Add weekly times when you are free to interview. days is weekday names or weekdays. start and end are times.', args: ['days', 'start', 'end'], roles: INTERVIEWERS,
    async run(c, a) {
      const said = low(a.days), days = said.includes('weekday') ? [1, 2, 3, 4, 5] : DAYS.flatMap((d, i) => (said.includes(d) ? [i] : []));
      const start = readTime(a.start), end = readTime(a.end);
      if (!days.length || !start || !end) ask('Which days and times? Try "I am free Monday and Wednesday 10am to 1pm".');
      await c.api('POST', '/availability', { days, start_time: start, end_time: end });
      return { text: `Added. You are free every ${days.map((d) => sentence(DAYS[d])).join(', ').replace(/, ([^,]*)$/, ' and $1')} from ${start} to ${end}.`, link: '/availability' };
    },
  },
  {
    name: 'list_alerts', does: 'Show unread alerts.', args: [], roles: EVERYONE,
    async run(c) {
      const r = await c.api('GET', '/alerts');
      return { text: r.unread ? `You have ${plural(r.unread, 'unread alert')}.` : 'You have read all your alerts.', items: r.rows.filter((x: any) => !x.read_at).slice(0, 8).map((x: any) => ({ title: x.title, detail: x.detail, link: '/alerts' })), link: '/alerts' };
    },
  },
  {
    name: 'people_only', does: 'Hire, reject, shortlist or move a candidate, cancel or move an interview, or delete or erase anything.', args: ['request'], roles: EVERYONE,
    run: async () => ({ text: 'I leave that to you. Hiring decisions, cancelling interviews and deleting things are always done by a person, on the page itself.' }),
  },
  { name: 'help', does: 'Say what Copilot can do.', args: [], roles: EVERYONE, run: async (c) => ({ text: 'Here are some things you can ask me.', options: examples(c.actor.role) }) },
];

const EXAMPLES: [tool: string, message: string][] = [
  ['find_candidates', 'Find people who know Kafka'], ['list_tasks', 'Show open tasks'], ['list_interviews', 'Show upcoming interviews'], ['list_jobs', 'Show my jobs'],
  ['list_alerts', 'Do I have any alerts?'], ['add_availability', 'I am free on Saturday 10am to 1pm'],
];
/** Examples this role can really use. */
export const examples = (role: string) => EXAMPLES.filter(([t]) => TOOLS.find((x) => x.name === t)!.roles.includes(role as Role)).slice(0, 5).map(([, m]) => ({ label: m, message: m }));

/** The list the AI model sees. Tools a role cannot use are in it too, so a refusal is recorded and not mistaken for a misunderstanding. */
export const toolList = TOOLS.map((t) => `- ${t.name}(${t.args.join(', ')}): ${t.does}`).join('\n');
