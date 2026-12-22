import { HIRING, INTERVIEWERS, type Role } from '../../packages/server-kit/http.ts';
import { when } from '../../packages/server-kit/records.ts';
import { ask, candidate, choices, fits, forJob, interview, job, task, teammate, untangle, unpin, type Args, type Call, type Item, type Reply, notADay } from './copilot-finding.ts';
import { GUIDE, NOT_COVERED, guideText } from './site-guide.ts';
import { DAYS, istDate, istTime, readDay, readPeriod, readRange, readTime, readWeekdays, toInstant } from './spoken-time.ts';

// What Copilot can do. A tool may only use `api`, which sends a normal request to this product's own API with the
// signed-in person's session. So Copilot can never do more than that person could do by clicking. Anything that reaches
// someone else, or changes an interview or a candidate's status, is returned as `confirm` and waits for a yes.

interface Tool {
  name: string; does: string; args: string[]; roles: Role[];
  /** Only shows things, so it can share one answer with others. */
  reads?: true;
  /** When this detail is corrected, these others belonged to the old one and are dropped. */
  resets?: Record<string, string[]>;
  run(c: Call, a: Args): Promise<Reply>;
}
const EVERYONE: Role[] = [...INTERVIEWERS, 'ai_operator'], TEAM: Role[] = [...HIRING, 'internal_interviewer'];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);
const andList = (l: string[]) => l.join(', ').replace(/, ([^,]*)$/, ' and $1');
const firstName = (name: string) => name.split(' ')[0];
const longDay = (date: string) => new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const CHANNEL = { email: 'email', sms: 'SMS' };
const taskItem = (t: any): Item => ({
  title: t.title, link: '/queue', is: { type: 'work_queue', id: t.id },
  detail: [t.status === 'completed' ? 'Done' : t.owner ? `With ${t.owner}` : 'Nobody has it yet', t.due_at && t.status !== 'completed' ? `due ${when(t.due_at)}` : ''].filter(Boolean).join(', '),
});
const personItem = (id: string, title: string, detail: string[]): Item => ({ title, detail: detail.filter(Boolean).join(' · '), link: `/candidates/${id}`, is: { type: 'candidate', id } });
const foundItem = (p: any, first = '') => personItem(p.id, p.title, [first, p.skills.length ? `Knows ${p.skills.join(', ')}` : '', p.years != null ? plural(p.years, 'year') : '', p.place ?? '']);

// ---- Application status -----------------------------------------------------------------------------
const STEPS = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'], OVER = ['rejected', 'withdrawn', 'hired'], STAGES = [...STEPS, 'rejected', 'withdrawn'];
const STAGE_WORDS: [RegExp, string][] = [
  [/reject|declin|turn(?:ed)? down/, 'rejected'], [/withdr/, 'withdrawn'], [/shortlist/, 'shortlisted'], [/screen/, 'screening'], [/interview/, 'interview'], [/review/, 'reviewed'], [/offer/, 'offer'], [/\bhir(?:e|ed|ing)\b/, 'hired'], [/\bappl/, 'applied'],
];
/** "next" is the step after the one they are at. "Not hired" could mean several things, so it is asked again. */
function readStage(heard: string | undefined, now: string): string | undefined {
  const s = (heard ?? '').toLowerCase();
  if (/\b(?:not|never|don't)\b/.test(s)) return undefined;
  if (/\bnext\b|^(?:advance|forward)/.test(s)) return STEPS.includes(now) ? STEPS[STEPS.indexOf(now) + 1] : undefined;
  return STAGE_WORDS.find(([words]) => words.test(s))?.[1];
}
/** The jobs of one candidate, as buttons. */
const jobChoices = (apps: any[]) => choices(apps.map((x) => ({ id: x.job_id, title: x.job, stage: x.stage })), 'job', (x) => x.title, (x) => x.stage);

// ---- Times --------------------------------------------------------------------------------------------
const workdays = (now: Date) => Array.from({ length: 7 }, (_, i) => istDate(now.getTime() + (i + 1) * 86_400_000)).filter((d) => ![0, 6].includes(new Date(d).getUTCDay())).slice(0, 4).map((d) => ({ label: longDay(d), args: { day: d } }));

/** Turns the day and time they said into a start, or asks, with free times as buttons. */
async function startTime(c: Call, a: Args, person: { id: string; full_name: string }, minutes: number, base: Omit<Reply, 'text'>) {
  const day = readDay(a.day, c.now);
  if (!day) return ask(a.day ? notADay(a.day) : 'Which day?', { ...base, need: 'day', choices: workdays(c.now) });
  const slots: string[] = (await c.api('GET', `/interviews/slots?interviewer_id=${person.id}&date=${day}&minutes=${minutes}`)).slots, time = readTime(a.time);
  if (!time) {
    return ask(slots.length ? `${person.full_name} is free at these times on ${longDay(day)}. Which one?` : `${person.full_name} has no free time on ${longDay(day)}. Say another day, or an exact time to use it anyway.`,
      { ...base, need: 'time', choices: slots.slice(0, 8).map((s) => ({ label: when(s).split(', ').at(-1)!, args: { time: istTime(s) } })) });
  }
  const start = toInstant(day, time);
  if (start <= c.now) return ask('That time has already passed. Which time should it be?', { ...base, need: 'time' });
  // Free times are listed every 30 minutes. A start in between is fine when the times on both sides are free.
  const gaps = slots.map((s) => new Date(s).getTime() - start.getTime());
  return { start, free: gaps.some((g) => g <= 0 && g > -1_800_000) && gaps.some((g) => g >= 0 && g < 1_800_000) };
}
const notFree = (name: string) => ` ${firstName(name)} has not marked this time as free.`;
const interviewBase = (iv: any) => ({ target: { type: 'interview' as const, id: iv.id as string }, about: { candidate: iv.candidate_id as string, job: iv.job_id as string }, link: `/interviews/${iv.id}` });
const unmoved = (iv: any) => ({ path: `/interviews/${iv.id}`, is: { version: iv.version } });

// ---- The tools ------------------------------------------------------------------------------------
export const TOOLS: Tool[] = [
  {
    name: 'list_tasks', does: 'Show Work Queue tasks. view is open, mine or completed. Pending means open.', args: ['view'], roles: TEAM, reads: true,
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
      const t = await task(c, a, 'open');
      await c.api('POST', `/work-queue/${t.id}/claim`, { version: t.version });
      return { text: `"${t.title}" is now yours.${t.detail ? ` ${t.detail}` : ''}`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'complete_task', does: 'Mark one of your own tasks as done. note is optional.', args: ['task', 'note'], roles: TEAM,
    async run(c, a) {
      const t = await task(c, a, 'mine');
      await c.api('POST', `/work-queue/${t.id}/complete`, { note: a.note ?? '', version: t.version });
      return { text: `Marked "${t.title}" as done.`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'release_task', does: 'Put one of your own tasks back in the queue for someone else.', args: ['task'], roles: TEAM,
    async run(c, a) {
      const t = await task(c, a, 'mine');
      await c.api('POST', `/work-queue/${t.id}/release`, { version: t.version });
      return { text: `"${t.title}" is back in the queue.`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'handoff_task', does: 'Give one of your own tasks, which already exists, to a teammate. note tells them why.', args: ['task', 'person', 'note'], roles: TEAM,
    async run(c, a) {
      const t = await task(c, a, 'mine'), to = await teammate(c, a, 'person', 'Who should get this task?');
      return {
        text: `Hand "${t.title}" to ${to.full_name}?${a.note ? ' They will see this note.' : ''}`, quote: a.note, link: '/queue', target: { type: 'work_queue', id: t.id },
        confirm: { path: `/work-queue/${t.id}/handoff`, body: { to_user_id: to.id, note: a.note ?? 'Please take this over.', version: t.version }, done: `${to.full_name} now has "${t.title}".`, link: '/queue' },
      };
    },
  },
  {
    name: 'add_task', does: 'Add a new task to the Work Queue. title says what needs doing. person is the teammate who should do it, only if said. day and time say when it is due, only if said.', args: ['title', 'person', 'day', 'time'], roles: HIRING,
    async run(c, a) {
      const title = sentence((a.title ?? ask('What needs doing?', { need: 'title' })).slice(0, 200));
      const to = a.person ? await teammate(c, a, 'person', 'Who should do it?') : null, day = readDay(a.day, c.now), time = readTime(a.time);
      if ((a.day && !day) || (a.time && !time)) ask('When is it due? Say a day, like Friday, and a time if it matters.', { need: 'day' });
      const due = day || time ? toInstant(day ?? istDate(c.now), time ?? '18:00') : null;
      if (due && due <= c.now) ask('That time has already passed. When is it due?', { need: 'day' });
      const body = { title, ...(to && { assign_to: to.id }), ...(due && { due_at: due.toISOString() }) }, by = due ? `It is due ${when(due)}.` : 'It is due in 24 hours.';
      if (to && to.id !== c.actor.id) {
        return { text: `Add the task "${title}" and give it to ${to.full_name}? ${by}`, link: '/queue', confirm: { path: '/work-queue', body, done: `Added the task "${title}", and ${to.full_name} has it. ${by}`, link: '/queue', makes: 'work_queue' } };
      }
      const t = await c.api('POST', '/work-queue', body);
      return { text: `Added the task "${title}"${to ? ', and it is yours' : ''}. ${by}`, link: '/queue', target: { type: 'work_queue', id: t.id } };
    },
  },
  {
    name: 'find_candidates', does: 'Find people by skills, experience or background, or people for one job. query is what to look for, job is the job title.', args: ['query', 'job'], roles: HIRING, reads: true,
    async run(c, a) {
      if (!a.query && !a.job) ask('What should they know, or which job is it for?', { need: 'query' });
      const search = async (q: string): Promise<any[]> => (await c.api('GET', `/copilot/search?q=${encodeURIComponent(q.slice(0, 500))}`)).rows;
      if (!a.job) {
        const rows = await search(a.query!);
        if (!rows.length) return { text: `Nobody in your candidates matches "${a.query}" yet.`, link: '/candidates' };
        return { text: `${plural(rows.length, 'person', 'people')} ${rows.length === 1 ? 'fits' : 'fit'} "${a.query}", best match first.`, link: '/candidates', items: rows.map((p) => foundItem(p)) };
      }
      // Two groups: people who could be added, and people on the job already.
      const j = await c.api('GET', `/jobs/${(await job(c, a, 'For which job?')).id}`), skills: string[] = j.must_have_skills ?? [];
      const found = await search(a.query ?? [j.title, ...skills].join(' ')), here: any[] = await c.api('GET', `/applications?job_id=${j.id}`);
      const more = found.filter((p) => !here.some((x) => x.candidate_id === p.id)).slice(0, 5);
      const already = here.filter((x) => !OVER.includes(x.stage) && (!a.query || found.some((p) => p.id === x.candidate_id))).slice(0, 5);
      const why = a.query ? `fit "${a.query}"` : skills.length ? 'know skills it asks for' : 'may suit it';
      return {
        text: [already.length ? `${plural(already.length, 'person is', 'people are')} on ${j.title} already.` : `Nobody${a.query ? ' like that' : ''} is on ${j.title} yet.`,
          more.length ? `${more.length === 1 ? `1 more person could be added: ${more[0].title}` : `${more.length} more people ${why} and could be added`}.` : 'I found nobody else for it in your candidates.'].join(' '),
        items: [...more.map((p) => foundItem(p, 'Not on this job yet')), ...already.map((x) => personItem(x.candidate_id, x.full_name, [`On this job, ${x.stage}`, x.ai_match_score == null ? '' : `skills match ${Math.round(x.ai_match_score)}%`]))],
        options: more.slice(0, 2).map((p) => ({ label: `Add ${p.title}`, message: `Add ${p.title} to the ${j.title} job` })), link: `/jobs/${j.id}`, target: { type: 'job', id: j.id },
      };
    },
  },
  {
    name: 'candidate_summary', does: 'Say what is known about one candidate: experience, jobs, status and next interview.', args: ['candidate'], roles: HIRING, reads: true,
    async run(c, a) {
      const who = await candidate(c, a, 'Which candidate?');
      const p = await c.api('GET', `/candidates/${who.id}`);
      const next = p.interviews.filter((i: any) => i.status === 'scheduled' && new Date(i.scheduled_start_at) > c.now).at(-1);
      const about = [`${p.full_name}`, p.total_experience_yrs != null ? `${plural(p.total_experience_yrs, 'year')} of experience` : '', p.current_location].filter(Boolean).join(', ');
      return {
        text: [`${about}.`, p.resume_summary, next ? `Next interview: ${next.round ?? next.job}, ${when(next.scheduled_start_at)}.` : 'No interview is planned.'].filter(Boolean).join(' '),
        items: p.applications.map((x: any): Item => ({ title: x.job, detail: `${sentence(x.stage)}${x.ai_match_score != null ? `, skills match ${Math.round(x.ai_match_score)}%` : ''}`, link: `/jobs/${x.job_id}`, is: { type: 'job', id: x.job_id } })),
        link: `/candidates/${p.id}`, target: { type: 'candidate', id: p.id },
      };
    },
  },
  {
    name: 'top_candidates', does: 'Rank the people already on one job, best first.', args: ['job'], roles: HIRING, reads: true,
    async run(c, a) {
      const j = await job(c, a, 'For which job?'), done = { link: `/jobs/${j.id}`, target: { type: 'job' as const, id: j.id as string } };
      const board = ((await c.api('GET', `/jobs/${j.id}/scoreboard`)).entries as any[]).filter((e) => !OVER.includes(e.stage)).slice(0, 5);
      if (board.length) return { ...done, text: `Interview scores for ${j.title}. The decision is yours.`, items: board.map((e) => personItem(e.candidate_id, e.candidate, [`${Math.round(e.weighted_total_score)} out of 100 after ${plural(e.rounds_completed, 'interview')}`])) };
      const apps = ((await c.api('GET', `/applications?job_id=${j.id}`)) as any[]).filter((x) => !OVER.includes(x.stage)).slice(0, 5);
      if (!apps.length) return { ...done, text: `Nobody has applied for ${j.title} yet.` };
      return { ...done, text: `Nobody has been interviewed for ${j.title} yet, so this only compares skills.`, items: apps.map((x) => personItem(x.candidate_id, x.full_name, [x.ai_match_score == null ? 'No match score yet' : `Skills match ${Math.round(x.ai_match_score)}%`])) };
    },
  },
  {
    name: 'change_status', does: 'Change where a candidate stands for a job: shortlist, move, advance, offer, hire, reject or withdraw. stage is applied, shortlisted, screening, interview, reviewed, offer, hired, rejected, withdrawn or next. job only if said.', args: ['candidate', 'stage', 'job'], roles: HIRING, resets: { candidate: ['job'] },
    async run(c, a) {
      const who = await candidate(c, a, 'Whose status should I change?'), p = await c.api('GET', `/candidates/${who.id}`);
      const base = { target: { type: 'candidate' as const, id: p.id as string }, link: `/candidates/${p.id}` };
      if (!p.applications.length) ask(`${p.full_name} is not on any job yet. Add them to one first.`, base);
      const all: any[] = p.applications.filter(forJob(c, a)), going = all.filter((x) => !OVER.includes(x.stage)), list = going.length ? going : all;
      if (!list.length) ask(`${p.full_name} is not on a job called "${unpin(a.job!)}". Which job is this for?`, { ...base, need: 'job', choices: jobChoices(p.applications) });
      if (list.length > 1) ask(`${p.full_name} is on ${list.length} jobs. Which one is this for?`, { ...base, need: 'job', choices: jobChoices(list) });

      const [app] = list, to = readStage(a.stage, app.stage), about = { job: app.job_id as string };
      if (!to) return ask(`${p.full_name} is at ${sentence(app.stage)} for ${app.job}. What should it be?`, { ...base, about, need: 'stage', choices: STAGES.filter((s) => s !== app.stage).map((s) => ({ label: sentence(s), args: { stage: s } })) });
      if (to === app.stage) ask(`${p.full_name} is already at ${sentence(to)} for ${app.job}.`, { ...base, about });
      const over = OVER.includes(to);
      const booked = over && p.interviews.find((i: any) => i.job === app.job && ['invited', 'scheduled', 'reschedule_requested'].includes(i.status));
      const last = to === 'hired' && ((await c.api('GET', '/jobs')) as any[]).some((j) => j.id === app.job_id && j.status === 'open' && j.hired + 1 >= j.positions_target);
      return {
        ...base, about,
        text: [to === 'rejected' ? `Reject ${p.full_name} for ${app.job}?` : to === 'hired' ? `Mark ${p.full_name} as hired for ${app.job}?` : `Move ${p.full_name} from ${sentence(app.stage)} to ${sentence(to)} for ${app.job}?`,
          over ? `They are at ${sentence(app.stage)} now, and no message is sent to them.` : '', last ? 'This fills the last opening. The job stays open until someone marks it filled.' : '',
          booked ? `Their interview on ${when(booked.scheduled_start_at)} stays booked until you cancel it.` : ''].filter(Boolean).join(' '),
        confirm: {
          method: 'PATCH', path: `/applications/${app.id}`, body: { stage: to }, done: over ? `${p.full_name} is now ${to} for ${app.job}.` : `${p.full_name} is now at ${sentence(to)} for ${app.job}.`, link: base.link,
          still: { path: `/candidates/${p.id}`, list: 'applications', id: app.id, is: { stage: app.stage } },
        },
      };
    },
  },
  {
    name: 'add_to_job', does: 'Put a candidate you already have on a job.', args: ['candidate', 'job'], roles: HIRING,
    async run(c, a) {
      const who = await candidate(c, a, 'Who should I add?'), j = await job(c, a, `Which job should I add ${who.full_name} to?`), p = await c.api('GET', `/candidates/${who.id}`);
      const base = { target: { type: 'candidate' as const, id: p.id as string }, about: { job: j.id as string }, link: `/candidates/${p.id}` }, had = p.applications.find((x: any) => x.job_id === j.id);
      if (had) ask(`${p.full_name} is already on ${j.title}, at ${sentence(had.stage)}.`, base);
      return {
        ...base, text: `Add ${p.full_name} to ${j.title}${j.status === 'open' ? '' : `, which is ${j.status}`}? They will start at Applied.`,
        confirm: { path: '/applications', body: { candidate_id: p.id, job_id: j.id }, done: `${p.full_name} is now on ${j.title}, at Applied.`, link: base.link },
      };
    },
  },
  {
    name: 'list_jobs', does: 'Show jobs. search is optional.', args: ['search'], roles: HIRING, reads: true,
    async run(c, a) {
      const item = (j: any, detail: string): Item => ({ title: j.title, detail, link: `/jobs/${j.id}`, is: { type: 'job', id: j.id } });
      if (a.search) {
        const { rows } = await c.api('GET', `/copilot/search?type=jobs&q=${encodeURIComponent(a.search)}`);
        return { text: rows.length ? `${plural(rows.length, 'job')} about "${a.search}", best match first.` : `No job mentions "${a.search}".`, items: rows.map((j: any) => item(j, [sentence(j.status), j.place].filter(Boolean).join(' · '))), link: '/jobs' };
      }
      const rows = ((await c.api('GET', '/jobs')) as any[]).filter((j) => ['open', 'draft', 'paused'].includes(j.status));
      return { text: rows.length ? `You have ${plural(rows.length, 'job')} in progress.` : 'You have no jobs in progress.', items: rows.slice(0, 8).map((j) => item(j, `${sentence(j.status)} · ${plural(j.candidates, 'candidate')}`)), link: '/jobs' };
    },
  },
  {
    name: 'create_job', does: 'Create a draft job. title is the role, description is the job description in their words.', args: ['title', 'description'], roles: HIRING,
    async run(c, a) {
      const title = sentence(a.title ?? ask('What is the job called?', { need: 'title' }));
      if ((a.description?.length ?? 0) < 20) ask(`Add a sentence or two about the ${title} role, like "builds our payment services in Node.js and PostgreSQL, 4 to 7 years".`, { need: 'description' });
      const read = await c.api('POST', '/jobs/parse-jd', { text: a.description });
      const known = Object.fromEntries(['must_have_skills', 'nice_to_have_skills', 'experience_min_yrs', 'experience_max_yrs', 'location', 'work_mode', 'ctc_min_inr', 'ctc_max_inr'].filter((k) => read[k] != null).map((k) => [k, read[k]]));
      const j = await c.api('POST', '/jobs', { ...known, title, jd_raw_text: a.description, status: 'draft' });
      return { text: `Created a draft job, ${j.title}.${j.must_have_skills.length ? ` Skills found: ${j.must_have_skills.join(', ')}.` : ''} Add interview rounds and open it when you are ready.`, link: `/jobs/${j.id}`, target: { type: 'job', id: j.id } };
    },
  },
  {
    name: 'list_interviews', does: 'Show interviews. view is upcoming, completed or feedback (waiting for feedback). person and day are optional.', args: ['view', 'person', 'day'], roles: INTERVIEWERS, reads: true,
    async run(c, a) {
      const view = a.view === 'completed' || a.view === 'feedback' ? a.view : 'upcoming', day = readDay(a.day, c.now, view !== 'upcoming');
      if (a.day && !day) ask(notADay(a.day), { need: 'day' });
      const rows = ((await c.api('GET', `/interviews?view=${view}`)) as any[]).filter((i) => (!a.person || fits(a.person, i.candidate) || fits(a.person, i.interviewer ?? '')) && (!day || istDate(i.scheduled_start_at) === day));
      const kind = { upcoming: 'upcoming interview', completed: 'finished interview', feedback: 'interview' }[view];
      const about = `${view === 'feedback' ? ' waiting for feedback' : ''}${a.person ? ` for ${a.person}` : ''}${day ? ` on ${longDay(day)}` : ''}.`, all = view === 'upcoming' || day ? '' : ' This is for all dates.';
      return {
        text: rows.length ? `${plural(rows.length, kind)}${about}${all}` : `There are no ${kind}s${about}`, link: '/interviews',
        items: rows.slice(0, 8).map((i): Item => ({ title: `${i.candidate}, ${i.round ?? i.job}`, detail: `${when(i.scheduled_start_at)} with ${i.interviewer ?? 'nobody yet'}`, link: `/interviews/${i.id}`, is: { type: 'interview', id: i.id, candidate: i.candidate_id } })),
      };
    },
  },
  {
    name: 'schedule_interview', does: 'Book an interview with a candidate or invite them to one, also when it is called a meeting or a call. Copy candidate, interviewer, day and time as said. round and job only if said.', args: ['candidate', 'interviewer', 'day', 'time', 'round', 'job'], roles: HIRING, resets: { candidate: ['job', 'round'] },
    async run(c, a) {
      await untangle(c, a);
      const who = await candidate(c, a, 'Who is the interview with?', 'I can only book interviews with candidates. There is no calendar for other meetings here.');
      const p = await c.api('GET', `/candidates/${who.id}`), target = { type: 'candidate' as const, id: p.id as string }, link = `/candidates/${p.id}`;
      const apps = p.applications.filter((x: any) => !OVER.includes(x.stage) && ['open', 'draft'].includes(x.job_status)).filter(forJob(c, a));
      if (!apps.length) ask(`${p.full_name} is not an active applicant for ${a.job ? unpin(a.job) : 'any open job'}. Add them to the job first.`, { link, target });
      if (apps.length > 1) ask(`${p.full_name} is on ${apps.length} jobs. Which one is this for?`, { target, need: 'job', choices: jobChoices(apps) });

      const j = await c.api('GET', `/jobs/${apps[0].job_id}`), base = { target, about: { job: j.id as string } };
      const ready = j.rounds.filter((r: any) => r.interview_mode === 'human_video' && r.kit_status === 'approved');
      if (!ready.length) ask(`No interview round for ${j.title} is ready. Approve the questions for a round first.`, { ...base, link: `/jobs/${j.id}` });
      const had = new Set(p.interviews.filter((i: any) => i.job === j.title && !['cancelled', 'no_show', 'failed'].includes(i.status)).map((i: any) => i.round));
      const round = ready.find((r: any) => (a.round ? fits(unpin(a.round), r.title) : !had.has(r.title)));
      if (!round) ask(a.round ? `I could not find a ready round called "${unpin(a.round)}". Which of these is it?` : `${p.full_name} already has an interview for every round that is ready. Which one should be repeated?`, { ...base, link, need: 'round', choices: choices(ready, 'round', (r) => r.title) });

      const offer = a.interviewer ? [] : ((await c.api('GET', '/team')) as any[]).filter((t) => t.can_interview && ['internal_interviewer', 'external_expert'].includes(t.role));
      const person = await teammate(c, a, 'interviewer', `Who should interview ${p.full_name}?`, choices(offer, 'interviewer', (t) => t.full_name));
      if (!person.can_interview) ask(`${person.full_name} has not been approved as an interviewer yet. Who should it be?`, { ...base, need: 'interviewer' });
      const { start, free } = await startTime(c, a, person, round.duration_minutes, base);
      return {
        ...base, link, text: `Schedule ${round.title} for ${p.full_name} with ${person.full_name} on ${when(start)}?${free ? '' : notFree(person.full_name)} ${firstName(p.full_name)} will get an invitation.`,
        confirm: { path: '/interviews', body: { application_id: apps[0].id, round_id: round.id, interviewer_user_id: person.id, starts_at: start.toISOString() }, done: `Booked. ${p.full_name} meets ${person.full_name} on ${when(start)}.`, link: '/interviews', makes: 'interview', invites: '' },
      };
    },
  },
  {
    name: 'reschedule_interview', does: 'Move a booked interview to another day, time or interviewer. candidate is who it is with. day, time and interviewer are the new ones. current_day is the day it is on now, only if said. reason only if said.', args: ['candidate', 'day', 'time', 'interviewer', 'current_day', 'reason'], roles: HIRING, resets: { candidate: ['current_day'] },
    async run(c, a) {
      const iv = await interview(c, a, 'Whose interview should I move?'), base = interviewBase(iv);
      const was = new Date(iv.scheduled_start_at), minutes = Math.round((new Date(iv.scheduled_end_at).getTime() - was.getTime()) / 60_000);
      if (!a.day && !a.time && !a.interviewer) ask(`${iv.candidate}'s interview is on ${when(was)}. Which day should it move to?`, { ...base, need: 'day', choices: workdays(c.now) });
      const person = a.interviewer || !iv.interviewer_user_id ? await teammate(c, a, 'interviewer', `Who should interview ${iv.candidate}?`) : { id: iv.interviewer_user_id, full_name: iv.interviewer, can_interview: true };
      if (!person.can_interview) ask(`${person.full_name} has not been approved as an interviewer yet. Who should it be?`, { ...base, need: 'interviewer' });
      // What they did not mention stays as it is: "to 4pm" keeps the day, and a new interviewer alone keeps both.
      if (!a.day) { a.time ??= istTime(was); a.day = istDate(was); }
      const { start, free } = await startTime(c, a, person, minutes, base), same = person.id === iv.interviewer_user_id;
      if (same && start.getTime() === was.getTime()) ask(`That interview is already on ${when(was)} with ${person.full_name}.`, base);
      const itself = same && Math.abs(start.getTime() - was.getTime()) < minutes * 60_000; // its own booking is why the time looks taken
      return {
        ...base, text: `Move ${iv.candidate}'s interview (${iv.round ?? iv.job}) from ${when(was)} to ${when(start)}${same ? '' : `, with ${person.full_name} instead of ${iv.interviewer ?? 'nobody'}`}?${free || itself ? '' : notFree(person.full_name)} ${firstName(iv.candidate)} will get the new time.`,
        confirm: {
          path: `/interviews/${iv.id}/reschedule`, body: { starts_at: start.toISOString(), reason: a.reason ?? '', ...(!same && { interviewer_user_id: person.id }) },
          done: `Moved. ${iv.candidate} meets ${person.full_name} on ${when(start)}.`, link: base.link, invites: iv.id, still: unmoved(iv),
        },
      };
    },
  },
  {
    name: 'cancel_interview', does: 'Cancel a booked interview. candidate is who it is with. current_day is the day it is on, only if said. reason only if said.', args: ['candidate', 'current_day', 'reason'], roles: HIRING, resets: { candidate: ['current_day'] },
    async run(c, a) {
      const iv = await interview(c, a, 'Whose interview should I cancel?'), at = when(iv.scheduled_start_at), first = firstName(iv.candidate), base = interviewBase(iv);
      return {
        ...base, text: `Cancel ${iv.candidate}'s interview (${iv.round ?? iv.job}) with ${iv.interviewer ?? 'nobody yet'} on ${at}? ${first} will get an email about it.`,
        confirm: { path: `/interviews/${iv.id}/cancel`, body: { reason: a.reason ?? '' }, done: `Cancelled ${iv.candidate}'s interview on ${at}. An email to ${first} is on its way.`, link: base.link, still: unmoved(iv) },
      };
    },
  },
  {
    name: 'resend_invitation', does: 'Send the invitation for an interview that is already booked again, with a new link. current_day is the day it is on, only if said.', args: ['candidate', 'current_day'], roles: HIRING, resets: { candidate: ['current_day'] },
    async run(c, a) {
      const iv = await interview(c, a, 'Whose invitation should I send again?'), at = when(iv.scheduled_start_at), base = interviewBase(iv);
      return {
        ...base, text: `Send ${iv.candidate} a new link for the interview on ${at}? The link they have now will stop working.`,
        confirm: { path: `/interviews/${iv.id}/resend-invite`, body: {}, done: `Made a new link for ${iv.candidate}'s interview on ${at}.`, link: base.link, invites: iv.id, still: unmoved(iv) },
      };
    },
  },
  {
    name: 'recruitment_progress', does: 'Say where recruitment stands right now, for one job or for all of them.', args: ['job'], roles: HIRING, reads: true,
    async run(c, a) {
      if (!a.job) {
        const { counts: n, pipeline } = await c.api('GET', '/overview'), at = Object.fromEntries(pipeline.map((x: any) => [x.stage, x.n]));
        return {
          text: `You have ${plural(n.open_jobs, 'open job')} with ${plural(n.positions, 'position')} to fill, and ${plural(n.candidates, 'candidate')}, ${n.new_candidates} new this week. ${plural(n.scheduled, 'interview is', 'interviews are')} planned, ${n.today} of them today. ${plural(n.tasks, 'task is', 'tasks are')} unfinished, ${n.overdue} overdue.`,
          items: STAGES.filter((s) => at[s]).map((s) => ({ title: sentence(s), detail: plural(at[s], 'application') })), link: '/overview',
        };
      }
      const j = await job(c, a, 'For which job?'), apps: any[] = await c.api('GET', `/applications?job_id=${j.id}`), planned = ((await c.api('GET', '/interviews?view=upcoming')) as any[]).filter((i) => i.job_id === j.id);
      const at = (s: string) => apps.filter((x) => x.stage === s), names = (l: any[]) => andList([...l.slice(0, 3).map((x) => x.full_name), ...(l.length > 3 ? [`${l.length - 3} more`] : [])]);
      return {
        text: `${j.title} is ${j.status}. ${plural(apps.filter((x) => !OVER.includes(x.stage)).length, 'person is', 'people are')} in progress, and ${at('hired').length} of ${plural(j.positions_target, 'position')} ${j.positions_target === 1 ? 'is' : 'are'} filled. ${planned.length ? `${plural(planned.length, 'interview is', 'interviews are')} planned, the next one on ${when(planned[0].scheduled_start_at)} with ${planned[0].candidate}.` : 'No interviews are planned.'}`,
        items: STAGES.filter((s) => at(s).length).map((s) => ({ title: `${sentence(s)}: ${at(s).length}`, detail: names(at(s)) })), link: `/jobs/${j.id}`, target: { type: 'job', id: j.id },
      };
    },
  },
  {
    name: 'recruitment_report', does: 'Make a recruitment report over a period: applications, results and interviewers. period is like "last 30 days", and job is optional.', args: ['period', 'job'], roles: HIRING, reads: true,
    async run(c, a) {
      const days = a.period ? readPeriod(a.period) ?? ask('Over what period? Say it like "last 2 weeks" or "last 3 months". Reports go back one year.', { need: 'period' }) : 30;
      const j = a.job ? await job(c, a, 'For which job?') : null;
      const r = await c.api('GET', `/reports/summary?days=${days}${j ? `&job_id=${j.id}` : ''}`), f = r.funnel, hired = f.stages.find((x: any) => x.stage === 'hired').now;
      // The API counts interviewers over all jobs, so they are left out of a report about one.
      const people: any[] = j ? [] : r.interviewers, page = new URLSearchParams({ tab: 'numbers', ...([30, 90, 365].includes(days) && { days: String(days) }), ...(j && { job: j.id }) });
      return {
        text: `${j ? j.title : 'All jobs'}, last ${plural(days, 'day')}: ${plural(f.total, 'application')}, of which ${hired} hired, ${f.rejected} rejected and ${f.withdrawn} withdrawn.${j ? '' : ` ${plural(people.reduce((t, x) => t + x.interviews, 0), 'interview')} finished.`} Reports has the charts, and a spreadsheet under Downloads.`,
        items: [...f.stages.filter((x: any) => x.now && x.stage !== 'hired').map((x: any) => ({ title: sentence(x.stage), detail: plural(x.now, 'application') })),
          ...people.slice(0, 5).map((x) => ({ title: x.interviewer, detail: [plural(x.interviews, 'interview'), `${x.feedback_given} with feedback`, x.avg_score == null ? '' : `average score ${Math.round(x.avg_score)}`].filter(Boolean).join(' · ') }))],
        link: `/reports?${page}`, ...(j && { target: { type: 'job' as const, id: j.id } }),
      };
    },
  },
  {
    name: 'send_message', does: 'Write to a candidate. channel is email, sms or whatsapp. message is their exact words.', args: ['candidate', 'channel', 'message'], roles: HIRING,
    async run(c, a) {
      const p = await candidate(c, a, 'Who should I write to?', 'I can only write to candidates.');
      const base = { target: { type: 'candidate' as const, id: p.id as string }, link: `/candidates/${p.id}` }, byEmail = { label: 'Send it by email', args: { channel: 'email' } };
      if (!a.message) ask(`What should the message to ${firstName(p.full_name)} say?`, { ...base, need: 'message' });
      if (a.channel === 'whatsapp') ask('WhatsApp only delivers wording it has approved, so I cannot send your own words there.', { ...base, need: 'channel', choices: [...(p.phone_e164 ? [{ label: 'Send it by SMS', args: { channel: 'sms' } }] : []), byEmail] });
      const channel = a.channel === 'sms' ? 'sms' : 'email';
      if (channel !== 'email' && !p.phone_e164) ask(`${p.full_name} has no phone number, so ${CHANNEL[channel]} is not possible.`, { ...base, need: 'channel', choices: [byEmail] });
      const from = (await c.api('GET', '/me')).organization, message = sentence(a.message!);
      return {
        ...base, text: `Send this to ${p.full_name} by ${CHANNEL[channel]}?`, quote: message,
        confirm: { path: '/notifications/send', body: { candidate_id: p.id, channels: [channel], subject: channel === 'email' ? `A message from ${from}` : '', message }, done: `Your message to ${p.full_name} is on its way by ${CHANNEL[channel]}.`, link: base.link },
      };
    },
  },
  {
    name: 'add_availability', does: 'Add weekly times when you are free to interview. Copy days as said, like Monday to Friday, weekdays, or every day except Sunday. start and end are times.', args: ['days', 'start', 'end'], roles: INTERVIEWERS,
    async run(c, a) {
      const days = readWeekdays(a.days) ?? ask(a.days ? `I did not understand "${a.days}". Which days of the week are you free? Say them like "Monday to Friday" or "every day except Sunday".` : 'Which days of the week are you free?', { need: 'days' });
      const [start, end] = readRange(a.start, a.end);
      if (!start) ask('From what time? Say it like "10am".', { need: 'start' });
      if (!end) ask('Until what time?', { need: 'end' });
      await c.api('POST', '/availability', { days, start_time: start, end_time: end });
      return { text: `Added. You are free every ${andList(days.map((d) => sentence(DAYS[d])))} from ${start} to ${end}.`, link: '/availability' };
    },
  },
  {
    name: 'list_alerts', does: 'Show unread alerts.', args: [], roles: EVERYONE, reads: true,
    async run(c) {
      const r = await c.api('GET', '/alerts');
      return { text: r.unread ? `You have ${plural(r.unread, 'unread alert')}.` : 'You have read all your alerts.', items: r.rows.filter((x: any) => !x.read_at).slice(0, 8).map((x: any) => ({ title: x.title, detail: x.detail, link: '/alerts' })), link: '/alerts' };
    },
  },
  {
    // Like a how-to answer: the model only chooses the topic, and the guide says where it is done and by whom (BR-8).
    name: 'people_only', args: ['topic'], roles: EVERYONE,
    does: `Delete, remove or erase anything, or change who has access. topic is ${GUIDE.filter((t) => t.people).map((t) => `${t.id} (${t.about})`).join(' or ')}. Leave topic empty for anything else, also for taking a candidate off a job.`,
    async run(c, a) {
      const t = GUIDE.find((x) => x.people && x.id === a.topic?.trim().toLowerCase()), can = (t?.roles as string[] | undefined)?.includes(c.actor.role);
      return ask(`I leave that to you. ${!t ? NOT_COVERED : can ? guideText(t, c.actor.role) : t.others}`, { ...(can && { link: t!.link }) });
    },
  },
  {
    name: 'help', does: 'Say what Copilot can do.', args: [], roles: EVERYONE,
    run: async (c) => ({
      text: `${(HIRING as string[]).includes(c.actor.role) ? 'I can book, move and cancel interviews, find candidates, change their status, write to them, add and assign tasks, and show progress and reports.' : 'I can show your interviews, tasks and alerts, and add the times you are free.'} I can also tell you how to do things on this website. Ask in your own words, or try one of these.`,
      options: examples(c.actor.role),
    }),
  },
  {
    // Only the topic comes from the AI model. The answer is the guide's own text, for this person's role (BR-13).
    name: 'site_help', args: ['topic'], roles: EVERYONE, reads: true,
    does: `Say how to do something on this website, when the person asks how or where to do it and names no person, day or time. topic is one of: ${GUIDE.map((t) => `${t.id} (${t.about})`).join('; ')}. Leave topic empty when none of them fits.`,
    async run(c, a) {
      const t = GUIDE.find((x) => x.id === a.topic?.trim().toLowerCase());
      if (!t) return ask(`${NOT_COVERED} Here are some things you can ask me.`, { options: examples(c.actor.role) });
      if (!(t.roles as string[]).includes(c.actor.role)) return ask(t.others);
      // Offered only when this role may use that action itself (EC-8).
      const offer = t.offer && (TOOLS.find((x) => x.name === t.offer!.tool)?.roles as string[] | undefined)?.includes(c.actor.role) ? [{ label: t.offer.message, message: t.offer.message }] : undefined;
      return { text: guideText(t, c.actor.role), ...(t.link && { link: t.link }), ...(offer && { options: offer }) };
    },
  },
];

const EXAMPLES: [tool: string, message: string][] = [
  ['schedule_interview', 'Schedule an interview'], ['find_candidates', 'Find people who know Kafka'], ['recruitment_progress', 'How is recruitment going?'], ['recruitment_progress', 'Show pending tasks and upcoming interviews'], ['recruitment_report', 'Make a report for the last 30 days'],
  ['list_interviews', 'Show upcoming interviews'], ['list_tasks', 'Show open tasks'], ['list_alerts', 'Do I have any alerts?'], ['add_availability', 'I am free on Saturday 10am to 1pm'],
];
/** Examples this role can really use. */
export const examples = (role: string) => EXAMPLES.filter(([t]) => TOOLS.find((x) => x.name === t)!.roles.includes(role as Role)).slice(0, 5).map(([, m]) => ({ label: m, message: m }));

/** The list the AI model sees. Tools a role cannot use are in it too, so a refusal is recorded and not mistaken for a misunderstanding. */
export const toolList = TOOLS.map((t) => `- ${t.name}(${t.args.join(', ')}): ${t.does}`).join('\n');
