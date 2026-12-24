// Spec S6: questions that Copilot could not answer when a real model was asked new ones (AC-54 to AC-56, and more of them
// without AI, AC-53). Where a test gives the model's answer, it is the one that the real model gave, or one of the new form.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Client, closeDb, signIn, start } from './support.ts';
import { addInterview, addJob, addPerson, addReport, addRound, addTask, all, ask, at, company, names } from './support-copilot.ts';

const { TOOLS } = await import('../services/intelligent/copilot-tools.ts');
const { Answer } = await import('../services/intelligent/copilot-finding.ts');
const { meant } = await import('../services/intelligent/copilot-reading.ts');
const { readPlainly } = await import('../services/intelligent/plain-reading.ts');

let c: Awaited<ReturnType<typeof company>>, jordan: Client, avery: Client;
const first = (r: any) => names(r).map((n) => n.split(' ')[0]);
type Args = Record<string, string>;

before(async () => {
  const w = await start();
  [jordan, avery] = [await signIn('jordan@northstar.example'), await signIn('avery@northstar.example')];
  c = await company(w.platform, signIn, ['Ira Panel']);
  const web = await addJob(c.tenant, { title: 'Web Developer', location: 'Pune', must_have_skills: ['React'], positions_target: 3 }), data = await addJob(c.tenant, { title: 'Data Analyst', location: 'Pune', must_have_skills: ['SQL'], positions_target: 2 });
  await addJob(c.tenant, { title: 'Not Yet', status: 'draft', positions_target: 9 });
  const round = (await addRound(c.tenant, web.id, 'Panel')).id, some = { phone: '+919811100000', city: 'Pune', skills: ['React'] };
  const person = (name: string, n: number, f: object) => addPerson(c.tenant, name, { ...some, phone: `+91981110000${n}`, ...f });
  const asha = await person('Asha Rao', 1, { years: 6, on: [[web.id, 'interview'], [data.id, 'applied']] }), chitra = await person('Chitra Nair', 2, { years: 7, phone: null, on: [[web.id, 'reviewed']] });
  await person('Gita Bose', 3, { years: 8, on: [[web.id, 'applied'], [data.id, 'applied']] });
  await person('Esha Jain', 4, { years: 3, on: [[web.id, 'hired']] });
  await person('Dinesh Roy', 5, { years: null, city: null, on: [[web.id, 'applied']] });
  await addReport(c.tenant, (await addInterview(c.tenant, chitra.apps[0], c.ids['Ira Panel'], at(-2, '11:00'), { status: 'completed', round })).id, 80, 'advance');
  await addInterview(c.tenant, asha.apps[0], c.ids['Ira Panel'], at(2, '11:00'), { round });
  await addTask(c.tenant, 'Mine to do', at(2, '10:00'), c.ids['Rhea Recruiter']);
  await addTask(c.tenant, 'Free to take', at(2, '10:00'));
});
after(closeDb);

const people = (said: string, args: Args) => ask(c.recruiter, said, { tool: 'find_candidates', args });

test('S6.AC-54 the most and the least experience', async () => {
  for (const args of [{ query: 'most experience' }, { order: 'most experience' }, {}] as Args[]) {
    const r = await people('Who has the most experience?', args);
    assert.deepEqual(first(r), ['Gita', 'Chitra', 'Asha', 'Esha'], JSON.stringify(args));
    assert.match(r.text, /^Gita Bose has the most experience, 8 years\./);
    assert.match(r.text, /1 person has no years of experience saved/);
    assert.doesNotMatch(r.text, /could not use/);
  }
  const least = await people('who is the least experienced candidate', { query: 'least experienced' });
  assert.match(least.text, /^Esha Jain has the least experience, 3 years\./);
  // Together with a condition, only the people who meet it count.
  assert.match((await people('Who has the most experience in the interview stage?', { stage: 'interview', query: 'most experience' })).text, /^Asha Rao has the most experience/);
});

test('S6.AC-54 what is not on record, and who was not interviewed yet', async () => {
  for (const args of [{ query: 'no phone number' }, { without: 'phone number' }] as Args[]) {
    const r = await people('Which candidates have no phone number?', args);
    assert.deepEqual(first(r), ['Chitra'], JSON.stringify(args));
    assert.match(r.text, /no phone number saved/);
  }
  assert.deepEqual(first(await people('candidates without a city', { query: 'without a city' })), ['Dinesh']);
  for (const [said, args] of [['Which candidates have not been interviewed yet?', { stage: 'not interviewed' }], ["candidates who haven't been interviewed yet", { stage: 'not interviewed' }], ['Which candidates have not been interviewed yet?', { interviewed: 'not yet' }], ['who is yet to be interviewed', { stage: 'interview' }]] as [string, Args][]) {
    const r = await people(said, args);
    assert.deepEqual(first(r).sort(), ['Asha', 'Dinesh', 'Esha', 'Gita'], `${said} ${JSON.stringify(args)}`);
    assert.match(r.text, /not interviewed yet/);
  }
  assert.deepEqual(first(await people('Who was already interviewed?', { stage: 'interviewed' })), ['Chitra']);
  const none = await people('Which candidates have no driving licence?', { query: 'no driving licence' });
  assert.match(none.text, /I cannot look that up yet/);
  assert.deepEqual(first(none), []);
  assert.deepEqual(first(await people('show me freshers', { query: 'freshers' })), []);
  assert.match((await people('show me freshers', { query: 'freshers' })).text, /less than 1 year/);
});

test('S6.AC-54 the job with the most applicants, and the openings', async () => {
  for (const [tool, args] of [['job_facts', { job: 'the most applicants', fact: 'applied' }], ['list_jobs', { order: 'most applicants' }], ['list_jobs', {}]] as [string, Args][]) {
    const r = await ask(c.recruiter, 'Which job has the most applicants?', { tool, args });
    assert.match(r.text, /^Web Developer has the most candidates, 5\./, JSON.stringify(args));
    assert.deepEqual(names(r).slice(0, 2), ['Web Developer', 'Data Analyst']);
  }
  assert.match((await ask(c.recruiter, 'How many openings do we have in total?', { tool: 'list_jobs', args: {} })).text, /4 openings are left on 2 open jobs/);
  assert.deepEqual(names(await ask(c.recruiter, 'whats pending from my side', { tool: 'list_tasks', args: { view: 'open' } })), ['Mine to do']);
});

// ---- Days. The time and the answers of the API are fixed. ------------------------------------------------------------------------

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, NOON = new Date('2026-12-23T12:00:00+05:30'); // Wednesday
const T = (day: number, time: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00+05:30`).toISOString();
const TEAM = [['Jordan Lee', 'recruiter'], ['Avery Brooks', 'internal_interviewer'], ['Nikhil Menon', 'internal_interviewer']].map(([full_name, role], i) => ({ id: ID(i + 1), full_name, role, can_interview: role !== 'recruiter' }));
type Api = Record<string, (q: URLSearchParams) => unknown>;
async function run(tool: string, args: Args, said: string, api: Api, who = TEAM[0]) {
  const step = meant({ tool, args: { ...args } }, said, who.role), t = TOOLS.find((x) => x.name === step.tool) ?? assert.fail(step.tool);
  const call: any = { actor: { kind: 'staff', id: who.id, name: who.full_name, role: who.role, tenantId: ID(99) }, now: NOON, said, memory: { about: {}, lists: [] },
    api: async (_: string, path: string) => { const u = new URL(path, 'http://x'); return (api[u.pathname] ?? assert.fail(`${path} may not be read`))(u.searchParams); } };
  try { return await t.run(call, step.args) as any; } catch (err) { if (err instanceof Answer) return err.reply as any; throw err; }
}
let made = 0;
const iv = (candidate: string, day: number, from: string, to: string, status: string, job = 'Web Developer') => ({
  id: ID(100 + ++made), candidate, candidate_id: ID(200 + made), job, job_id: ID(job === 'Web Developer' ? 50 : 51), round: 'Panel', status, scheduled_start_at: T(day, from), scheduled_end_at: T(day, to), interviewer: 'Avery Brooks', interviewer_user_id: ID(2), response: 'accepted', scorecard_id: null });
const ROWS = [iv('A', 23, '09:00', '10:00', 'scheduled'), iv('B', 23, '11:30', '12:30', 'in_progress'), iv('C', 25, '15:00', '16:00', 'scheduled'), iv('D', 29, '11:00', '12:00', 'scheduled', 'Data Analyst'), iv('E', 24, '10:00', '11:00', 'cancelled'), iv('F', 21, '10:00', '11:00', 'completed'), iv('G', 23, '10:00', '11:00', 'in_progress'), iv('H', 22, '10:00', '11:00', 'no_show')];
const VIEW: Record<string, string[]> = { upcoming: ['invited', 'scheduled', 'reschedule_requested', 'in_progress'], completed: ['completed'], feedback: ['completed'], cancelled: ['cancelled', 'no_show', 'failed'] };
const meetings: Api = {
  '/interviews': (q) => ROWS.filter((i) => !VIEW[q.get('view') ?? ''] || VIEW[q.get('view')!].includes(i.status)).sort((x, y) => (['upcoming', 'feedback'].includes(q.get('view') ?? '') ? 1 : -1) * x.scheduled_start_at.localeCompare(y.scheduled_start_at)),
  '/team': () => TEAM, '/jobs': () => [{ id: ID(50), title: 'Web Developer', status: 'open' }, { id: ID(51), title: 'Data Analyst', status: 'open' }, { id: ID(52), title: 'Night Guard', status: 'open' }],
  // Avery is free on Friday from 10 to 12, and Nikhil from 2 to 5 in the afternoon.
  '/interviews/slots': (q) => ({ has_availability: true, slots: q.get('date') !== '2026-12-25' ? [] : q.get('interviewer_id') === ID(2) ? ['10:00', '10:30', '11:00'].map((t) => T(25, t)) : ['14:00', '14:30', '15:00', '15:30', '16:00'].map((t) => T(25, t)) }),
};
const met = (args: Args, said: string) => run('list_interviews', args, said, meetings), who = (r: any): string[] => (r.items ?? []).map((x: any) => x.title.split(',')[0]);

test('S6.AC-55 from one day to another', async () => {
  for (const [day, said] of [['between Thursday and Tuesday', 'Interviews between Thursday and Tuesday'], ['Thursday to Tuesday', 'interviews thursday to tuesday'], ['from Thursday until Tuesday', 'Interviews from Thursday until Tuesday'], ['24 to 29 December', 'interviews from 24 to 29 December'], ['24 December - 29 December', 'interviews 24 December - 29 December']]) {
    const r = await met({ day }, said);
    assert.deepEqual(who(r), ['C', 'D'], day);
    assert.match(r.text, /24 December to 29 December.*1 .*cancelled/, r.text);
  }
  // Monday comes before Friday, so looking back it is the Friday of the week before.
  assert.deepEqual(who(await met({ view: 'completed', day: 'friday to monday' }, 'finished interviews friday to monday')), ['F']);
  for (const day of ['29 December to 24 December', 'Friday and Monday']) assert.equal((await met({ day }, `Interviews ${day}`)).need, 'day', day);
});

test('S6.AC-55 a part of a day', async () => {
  const noon = await met({ day: 'friday afternoon' }, 'Interviews on Friday afternoon');
  assert.deepEqual(who(noon), ['C']);
  assert.match(noon.text, /Friday, 25 December.*afternoon/);
  const none = await met({ day: 'Friday' }, 'Interviews on Friday morning'); // the model left the word out
  assert.deepEqual(who(none), []);
  assert.match(none.text, /25 December.*morning/);
  assert.deepEqual(who(await met({ day: 'this morning' }, 'What interviews are there this morning?')), ['A', 'G', 'B']);
  assert.match((await met({ day: 'tonight' }, 'any interviews tonight?')).text, /23 December.*evening/);
  for (const day of ['friday morning', 'Friday']) {
    const r = await run('free_times', { day }, 'who can take an interview on friday morning', meetings);
    assert.deepEqual(who(r), ['Avery Brooks'], day);
    assert.match(r.text, /Not free: Nikhil Menon/);
  }
  assert.match((await run('free_times', { person: 'Nikhil', day: 'friday morning' }, 'is Nikhil free on friday morning', meetings)).text, /Nikhil Menon is not free on Friday, 25 December, in the morning/);
});

test('S6.AC-55 the interviews of a job, how many were done, and recently', async () => {
  const next = await met({ view: 'upcoming', job: 'data analyst' }, 'When is the next interview for the Data Analyst job?');
  assert.match(next.text, /^The next interview.* is D,/);
  assert.match((await met({ job: 'night guard' }, 'interviews for the night guard job')).text, /no upcoming interviews.*Night Guard/);
  const done = await run('show_activity', { day: 'this week' }, 'How many interviews did we do this week?', meetings);
  assert.deepEqual(who(done), ['F']);
  assert.match(done.text, /^1 finished interview/);
  const moved = { id: ID(900), entity_type: 'candidate', entity_id: ID(901), action: 'stage_changed', actor_name: 'Jordan Lee', summary_text: 'Moved Zed Late from offer to hired for Web Developer', created_at: T(1, '10:00') };
  for (const args of [{ stage: 'hired' }, { stage: 'hired', day: 'recently' }] as Args[]) {
    const r = await run('show_activity', args, 'Who was hired recently?', { ...meetings, '/activity': () => ({ rows: [moved] }) });
    assert.deepEqual(who(r), ['Zed Late']);
    assert.match(r.text, /24 November to 23 December/);
  }
});

test('S6.AC-56 a fact in more words', async () => {
  const tell = (said: string, tool: string, args: Args) => ask(jordan, said, { tool, args });
  assert.match(all(await tell('what did Avery say about Anika', 'candidate_facts', { candidate: 'Anika', fact: 'feedback from Avery' })), /Strengths/);
  assert.match((await tell('does Rohan know kubernetes', 'candidate_facts', { candidate: 'Rohan', fact: 'kubernetes' })).text, /Kubernetes is not among the skills saved for Rohan Verma/);
  assert.match((await tell("what's the pass mark for the full stack technical round", 'job_facts', { job: 'full stack', fact: 'pass mark for technical round' })).text, /pass mark of Technical interview is 70/);
  assert.equal((await tell('give me a summary of the full stack job', 'job_facts', { job: 'full stack', fact: 'summary' })).tool, 'recruitment_progress');
  // What is in no fact is still said to be so.
  assert.match((await tell('what is the shoe size of Rohan', 'candidate_facts', { candidate: 'Rohan', fact: 'shoe size' })).text, /I cannot look that up yet/);
  assert.deepEqual(names(await tell('which candidates are waiting on a decision', 'find_candidates', { stage: 'decision' })).map((n) => n.split(',')[0]), ['Anika Shah']);
});

test('S6.AC-56 an interviewer asks about their own work', async () => {
  const mine = await ask(avery, 'Have I submitted my feedback for Maya?', { tool: 'candidate_facts', args: { candidate: 'Maya', fact: 'results' } });
  assert.match(mine.text, /not given feedback|no interview.*finished|not finished/i);
  const done = await ask(avery, 'How many interviews have I done?', { tool: 'team_facts', args: { fact: 'interviews_held', person: 'me' } });
  assert.equal(done.tool, 'list_interviews');
  assert.match(done.text, /^3 finished interviews/);
  // Contact details still come from recruiters only.
  await ask(avery, 'What is the phone number of Rohan?', { tool: 'candidate_facts', args: { candidate: 'Rohan', fact: 'contact' } }, 403);
});

test('S6.AC-56 the date, and what the stages mean', async () => {
  const date = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date());
  for (const said of ['What is today\u2019s date?', "what's the date today", 'which day is it today?']) assert.ok((await ask(jordan, said, { tool: 'none', about: 'hiring' })).text.includes(date), said);
  for (const answer of [{ tool: 'none', about: 'hiring' }, { tool: 'site_help', args: { topic: 'stages' } }]) {
    const r = await ask(avery, 'What is the difference between screening and shortlisted?', answer);
    assert.equal(r.tool, 'site_help');
    for (const stage of ['Shortlisted', 'Screening', 'Reviewed', 'Withdrawn']) assert.ok(r.text.includes(stage), stage);
  }
});

test('S6.AC-54 a look-up next to the one that was meant', async () => {
  // What a real model chose for these questions. The words of the person settle it.
  const total = await ask(c.recruiter, 'How many openings do we have in total?', { tool: 'job_facts', args: { fact: 'positions' } });
  assert.match(total.text, /4 openings are left on 2 open jobs/);
  assert.deepEqual(meant({ tool: 'job_facts', args: { job: 'Web Developer', fact: 'positions' } }, 'How many openings are left for Web Developer?', 'recruiter').args, { job: 'Web Developer', fact: 'positions' });
  assert.deepEqual(meant({ tool: 'list_tasks', args: { view: 'open', due: 'today' } }, 'anything urgent?', 'recruiter').args.due, 'overdue');
  assert.deepEqual(meant({ tool: 'list_tasks', args: { view: 'open', due: 'today' } }, 'anything urgent today?', 'recruiter').args.due, 'today');
});

test('S6.AC-55 interviews that were done, when the model names the stage', async () => {
  const done: { tool: string; args: Record<string, string | undefined> } = meant({ tool: 'show_activity', args: { day: 'last week', stage: 'interview' } }, 'how many interviews did we do last week', 'recruiter');
  assert.deepEqual([done.tool, done.args.view, done.args.day], ['list_interviews', 'completed', 'last week']);
  assert.equal(meant({ tool: 'show_activity', args: { day: 'last week', stage: 'hired' } }, 'who was hired last week', 'recruiter').tool, 'show_activity');
});

test('S6.AC-53 more common questions without AI', () => {
  const reads = (s: string) => { const r = readPlainly(s); return r && [r.tool, r.args]; };
  for (const [said, tool, args] of [
    ['anything urgent?', 'list_tasks', { due: 'overdue' }], ['how many people joined us this month', 'show_activity', { stage: 'joined', day: 'this month' }], ['who would you pick between Maya and Rohan', 'compare_candidates', { candidate: 'Maya', other: 'Rohan' }],
    ['compare Rohan, Maya and Aarav', 'compare_candidates', { candidate: 'Rohan', other: 'Maya', third: 'Aarav' }], ["send me Maya's resume", 'candidate_facts', { candidate: 'Maya', fact: 'resume' }], ["what's Aarav's email id", 'candidate_facts', { candidate: 'Aarav', fact: 'contact' }],
    ['who has the most experience?', 'find_candidates', { order: 'most experience' }], ['which job has the most applicants', 'list_jobs', { order: 'most applicants' }], ['what is the date today', 'small_talk', { kind: 'date' }],
  ] as const) assert.deepEqual(reads(said), [tool, args], said);
});
