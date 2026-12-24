// Spec S6: rules for look-ups that a second reading of the code found (AC-39 to AC-44, AC-49, AC-50, AC-53). The time and the
// answers of the API are fixed, and each test says what the AI model passed on.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeDb } from './support.ts';

const { TOOLS } = await import('../services/intelligent/copilot-tools.ts');
const { Answer } = await import('../services/intelligent/copilot-finding.ts');
const { readMinutes } = await import('../services/intelligent/copilot-lookups.ts');
const { readSkills, readYears } = await import('../services/intelligent/copilot-reading.ts');
const { readPlainly } = await import('../services/intelligent/plain-reading.ts');
after(closeDb);

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = [['Jordan Lee', 'recruiter'], ['Priya Shah', 'recruiter'], ['Avery Brooks', 'internal_interviewer'], ['Asha Admin', 'org_admin']].map(([full_name, role], i) => ({ id: ID(i + 1), full_name, role, can_interview: true }));
const [JORDAN, PRIYA, AVERY] = TEAM;
type Api = Record<string, (q: URLSearchParams) => unknown>;
const NOON = new Date('2026-12-23T12:00:00+05:30'); // Wednesday
const T = (day: number, time: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00+05:30`).toISOString();

/** Runs a tool as the service does, for a person and what they typed. An address that is not in `api` may not be read. */
async function run(tool: string, args: Record<string, string>, said: string, api: Api, who = JORDAN, about: Record<string, string> = {}) {
  const t = TOOLS.find((x) => x.name === tool) ?? assert.fail(`There is no tool ${tool}`);
  const call: any = {
    actor: { kind: 'staff', id: who.id, name: who.full_name, role: who.role, tenantId: ID(99) }, now: NOON, said, memory: { about, lists: [] },
    api: async (_: string, path: string) => { const u = new URL(path, 'http://x'); return (api[u.pathname] ?? assert.fail(`${path} may not be read`))(u.searchParams); },
  };
  try { return await t.run(call, { ...args }) as any; } catch (err) { if (err instanceof Answer) return err.reply as any; throw err; }
}
const titles = (r: any): string[] => (r.items ?? []).map((x: any) => x.title.split(',')[0]);

// ---- People on one job --------------------------------------------------------------------------------------------------

const person = (n: number, full_name: string, skills: string[], stage?: string) => ({
  id: ID(n), full_name, email: `p${n}@mail.example`, current_location: 'Pune', total_experience_yrs: 4, skills, created_at: T(1, '10:00'),
  applications: stage ? [{ id: ID(n + 5000), job_id: ID(50), job: 'Data Analyst', stage, match: 80 }] : [],
});
const on = (p: any) => ({ id: p.applications[0].id, job_id: ID(50), job: 'Data Analyst', candidate_id: p.id, full_name: p.full_name, stage: p.applications[0].stage, ai_match_score: 80 });
const JOB = { id: ID(50), title: 'Data Analyst', status: 'open', must_have_skills: ['SQL'], location: 'Pune', candidates: 11 };
const HERE = [...Array.from({ length: 9 }, (_, i) => person(600 + i, `Talks ${i}`, ['React'], 'interview')), person(610, 'Fresh One', ['React'], 'applied'), person(611, 'Fresh Two', ['React'], 'applied')];
const ELSE = Array.from({ length: 7 }, (_, i) => person(700 + i, `Other ${i}`, ['React']));
const jobApi = (all: any[], here = HERE, found = ELSE): Api => ({
  '/jobs': () => [JOB], [`/jobs/${ID(50)}`]: () => JOB, '/applications': () => here.map(on), '/overview': () => ({ counts: { candidates: all.length } }),
  '/candidates': (q) => (q.get('job_id') ? here : all).filter((p) => !q.get('stage') || p.applications.some((x: any) => x.stage === q.get('stage'))).slice(0, 500),
  '/copilot/search': () => ({ rows: found.map((p) => ({ id: p.id, title: p.full_name, skills: p.skills, years: 4, place: 'Pune' })) }),
});

test('S6.AC-39 people for one job are counted in full', async () => {
  const api = jobApi([...HERE, ...ELSE]);
  const talks = await run('find_candidates', { job: 'data analyst', stage: 'interview', query: 'React' }, 'Which React people for data analyst are at the interview stage?', api);
  assert.match(talks.text, /^9 people on Data Analyst /);
  assert.equal(talks.items.length, 8);
  const both = await run('find_candidates', { job: 'data analyst', query: 'React' }, 'React people for data analyst', api);
  assert.match(both.text, /\b11 people\b/);
  assert.match(both.text, /\b7 more people\b/);
  assert.ok(both.items.length <= 8);
  // Search by meaning only finds the nearest people, so their number says nothing (BR-17).
  const near = await run('find_candidates', { job: 'data analyst' }, 'Find people for data analyst', api);
  assert.doesNotMatch(near.text, /\b\d+ more\b/);
  assert.ok(titles(near).includes('Other 0'), near.text);
});

test('S6.AC-39 the people on a job are found however many candidates there are', async () => {
  const crowd = Array.from({ length: 600 }, (_, i) => person(2000 + i, `Crowd ${i}`, ['Java'])), api = jobApi([...crowd, ...HERE], HERE, []);
  const at = await run('find_candidates', { job: 'data analyst', stage: 'applied', query: 'React' }, 'React people who applied for data analyst', api);
  assert.deepEqual(titles(at), ['Fresh One', 'Fresh Two']);
  const more = await run('find_candidates', { job: 'data analyst', query: 'React' }, 'React people for data analyst', api);
  assert.match(more.text, /\b11 people\b/);
  assert.match(more.text, /first 500/);
});

// ---- "Not", "by" and "before" -----------------------------------------------------------------------------------------------

const task = (n: number, title: string, due: string, owner: typeof JORDAN | null = null, done?: string) => ({
  id: ID(n), title, detail: null, category: 'system_issue', due_at: due, status: done ? 'completed' : owner ? 'claimed' : 'open', claimed_by_user_id: owner?.id ?? null, owner: owner?.full_name ?? null, completed_at: done ?? null, completed_by: done ? JORDAN.id : null });
const TASKS = [task(401, 'Was due Tuesday', T(22, '17:00')), task(402, 'Due today', T(23, '18:00')), task(403, 'Due Friday', T(25, '18:00'), JORDAN), task(404, 'Due Saturday', T(26, '10:00')), task(405, 'Long done', T(20, '10:00'), null, T(20, '09:00'))];
const queue = (rows: any[]): Api => ({ '/team': () => TEAM, '/work-queue': (q) => rows.filter((t) => (q.get('view') === 'completed') === (t.status === 'completed') && (q.get('view') !== 'mine' || t.claimed_by_user_id === JORDAN.id)).slice(0, 200) });
let made = 0;
const iv = (candidate: string, day: number, from: string, to: string, status: string, interviewer = AVERY, scorecard_id: string | null = null) => ({
  id: ID(100 + ++made), candidate, candidate_id: ID(200 + made), job: 'Data Analyst', job_id: ID(50), round: 'Panel', round_id: ID(51), status, scheduled_start_at: T(day, from), scheduled_end_at: T(day, to),
  interviewer: interviewer.full_name, interviewer_user_id: interviewer.id, response: 'accepted', scorecard_id });
const VIEW: Record<string, (i: any) => boolean> = {
  all: () => true, upcoming: (i) => ['invited', 'scheduled', 'reschedule_requested', 'in_progress'].includes(i.status), completed: (i) => i.status === 'completed', cancelled: (i) => ['cancelled', 'no_show', 'failed'].includes(i.status), feedback: (i) => i.status === 'completed' && !i.scorecard_id };
const interviews = (rows: any[], who?: { id: string }): Api['x'] => (q) => { const v = q.get('view') ?? 'all', up = ['upcoming', 'feedback'].includes(v) ? 1 : -1; return rows.filter((i) => (!who || i.interviewer_user_id === who.id) && VIEW[v](i)).sort((a, b) => up * a.scheduled_start_at.localeCompare(b.scheduled_start_at)).slice(0, 300); };
const ROWS = [iv('Aone', 23, '09:00', '10:00', 'scheduled'), iv('Btwo', 23, '11:30', '12:30', 'in_progress'), iv('Cthree', 24, '15:00', '16:00', 'invited'), iv('Dfour', 25, '11:00', '12:00', 'scheduled'), iv('Efive', 24, '10:00', '11:00', 'cancelled'), iv('Fsix', 21, '10:00', '11:00', 'completed')];
const meetings: Api = { '/interviews': interviews(ROWS), '/team': () => TEAM };

test('S6.AC-44 not turns a list of tasks or jobs around', async () => {
  for (const view of ['not done', 'not completed', 'unfinished']) assert.deepEqual(titles(await run('list_tasks', { view }, `Which tasks are ${view}?`, queue(TASKS))), ['Was due Tuesday', 'Due today', 'Due Friday', 'Due Saturday'], view);
  const early = await run('list_tasks', { due: 'not overdue' }, 'Which tasks are not overdue?', queue(TASKS));
  assert.deepEqual(titles(early), ['Due today', 'Due Friday', 'Due Saturday']);
  assert.match(early.text, /not overdue/);
  const other = await run('list_tasks', { view: 'not mine' }, 'Which tasks are not mine?', queue(TASKS));
  assert.equal(other.need, 'view');

  const job = (n: number, title: string, status: string, urgency = 'normal') => ({ ...JOB, id: ID(n), title, status, urgency });
  const jobs: Api = { '/jobs': () => [job(51, 'Calm', 'open'), job(52, 'Rushed', 'open', 'urgent'), job(53, 'Idea', 'draft'), job(54, 'Gone', 'closed')] };
  for (const [status, want] of [['open, not urgent', ['Calm']], ['not urgent', ['Calm', 'Idea']], ['not open', ['Idea', 'Gone']], ['not open or draft', ['Gone']], ['urgent', ['Rushed']], ['not published', ['Idea']]] as const) {
    assert.deepEqual(titles(await run('list_jobs', { status }, `Which jobs are ${status}?`, jobs)), want, status);
  }
});

test('S6.AC-40 not turns a list of interviews around, or is asked about', async () => {
  const open = await run('list_interviews', { view: 'not finished' }, 'Which interviews are not finished?', meetings);
  assert.deepEqual(titles(open), ['Aone', 'Btwo', 'Cthree', 'Dfour']);
  assert.match(open.text, /not finished/);
  const on = await run('list_interviews', { view: 'not cancelled' }, 'Which interviews were not cancelled?', meetings);
  assert.deepEqual(titles(on).sort(), ['Aone', 'Btwo', 'Cthree', 'Dfour', 'Fsix']);
  assert.equal((await run('list_interviews', { view: 'not upcoming' }, 'Which interviews are not upcoming?', meetings)).need, 'view');
  // These two are about what is missing, and not the other way round.
  assert.deepEqual(titles(await run('list_interviews', { view: 'no feedback, not given' }, 'Who has not given feedback?', meetings)), ['Fsix']);
});

test('S6.AC-44 S6.AC-40 by, before and since a day are not the day alone', async () => {
  const due = async (due: string, said: string) => titles(await run('list_tasks', { due }, said, queue(TASKS)));
  for (const [said, words] of [['by Friday', ['by Friday', 'Friday']], ['until Friday', ['until Friday']]] as const) for (const w of words) assert.deepEqual(await due(w, `Which tasks are due ${said}?`), ['Was due Tuesday', 'Due today', 'Due Friday'], w);
  assert.deepEqual(await due('Friday', 'Which tasks are due before Friday?'), ['Was due Tuesday', 'Due today']);
  assert.deepEqual(await due('after Friday', 'Which tasks are due after Friday?'), ['Due Saturday']);
  assert.deepEqual(await due('Friday', 'Which tasks are due on Friday?'), ['Due Friday']);
  assert.match((await run('list_tasks', { due: 'by Friday' }, 'What is due by Friday?', queue(TASKS))).text, /by Friday, 25 December/);

  const met = async (args: Record<string, string>, said: string) => titles(await run('list_interviews', args, said, meetings));
  assert.deepEqual(await met({ day: 'Friday' }, 'Which interviews are before Friday?'), ['Aone', 'Btwo', 'Cthree']);
  assert.deepEqual(await met({ view: 'upcoming', day: 'until Friday' }, 'Upcoming interviews until Friday'), ['Btwo', 'Cthree', 'Dfour']);
  assert.deepEqual(await met({ view: 'completed', day: 'Monday' }, 'Which interviews were finished since Monday?'), ['Fsix']);
});

// ---- What is not there, and what the app only did not give -------------------------------------------------------------------------

test('S6.AC-39 none in a list that was cut is said as that', async () => {
  const many = Array.from({ length: 200 }, (_, i) => task(1000 + i, `Task ${i}`, T(24, '10:00')));
  assert.match((await run('list_tasks', { person: 'Priya' }, 'Which tasks does Priya have?', queue(many))).text, /first 200/);
  const off = Array.from({ length: 300 }, (_, i) => iv(`Off ${i}`, 10, '10:00', '11:00', 'cancelled'));
  assert.match((await run('list_interviews', { view: 'cancelled', day: '8 December' }, 'Which interviews on 8 December were cancelled?', { '/interviews': interviews(off), '/team': () => TEAM })).text, /first 300/);
  // Only an organization admin sees every task.
  assert.match((await run('list_tasks', { person: 'Asha' }, 'Which tasks does Asha have?', queue(TASKS))).text, /that you can see/);
});

test('S6.AC-49 the interview of a person is found however many interviews there are', async () => {
  const rows = Array.from({ length: 300 }, (_, i) => iv(`Later ${i}`, 28, '10:00', '11:00', 'scheduled')), old = iv('Petra Quiet', 4, '10:00', '11:00', 'completed'), p = { id: old.candidate_id, full_name: 'Petra Quiet', email: 'petra@mail.example', interviews: [{ id: old.id, status: old.status }] };
  const r = await run('interview_facts', { candidate: 'Petra', fact: 'when' }, 'When was the interview of Petra?', {
    '/interviews': interviews(rows), '/team': () => TEAM, '/candidates': () => [p], [`/candidates/${p.id}`]: () => p, [`/interviews/${old.id}`]: () => old });
  assert.match(r.text, /Petra Quiet/);
  assert.match(r.text, /4 Dec/);
});

test('S6.AC-43 who waits for a decision is worked out like every other person', async () => {
  const card = (n: number, candidate: string, by: typeof AVERY) => ({ id: ID(n), interview_id: ID(n + 1), candidate, candidate_id: ID(n + 2), job: 'Data Analyst', round: 'Panel', reviewer: by.full_name, reviewer_user_id: by.id, overall_score: 70, recommendation: 'advance', human_reviewed_at: null, scheduled_start_at: T(21, '10:00') });
  const api: Api = { '/scorecards': () => [card(800, 'Rohan Verma', AVERY), card(810, 'Maya Chen', PRIYA)], '/interviews': () => [], '/candidates': () => [], '/team': () => TEAM };
  const waits = (person: string, about = {}) => run('list_interviews', { view: 'decision', person }, `Is ${person} waiting for a decision?`, api, JORDAN, about);
  assert.deepEqual(titles(await waits('Maya')), ['Maya Chen']);
  assert.deepEqual(titles(await waits('she', { candidate: ID(812) })), ['Maya Chen']);
  assert.deepEqual(titles(await waits('Avery')), ['Rohan Verma']);
  assert.match((await waits('Rohen')).text, /Did you mean Rohan Verma/);
});

// ---- Interviews and people --------------------------------------------------------------------------------------------------------------

test('S6.AC-50 an interviewer with two candidates of one first name is asked which one', async () => {
  const rows = [iv('Maya Chen', 24, '10:00', '11:00', 'scheduled'), iv('Maya Pillai', 25, '10:00', '11:00', 'scheduled'), iv('Ravi Nair', 26, '10:00', '11:00', 'scheduled')];
  const when = (candidate: string, who = AVERY) => run('interview_facts', { candidate, fact: 'when' }, `When is the interview with ${candidate}?`, { '/interviews': interviews(rows), '/team': () => TEAM, '/candidates': () => [] }, who);
  const r = await when('Maya');
  assert.equal(r.need, 'candidate');
  assert.deepEqual(r.choices.map((x: any) => x.label.split(',')[0]).sort(), ['Maya Chen', 'Maya Pillai']);
  assert.match((await when('Maya Pillai')).text, /^The interview of Maya Pillai is /);
  // The name of the interviewer stands for all of their interviews, and the first one is told.
  assert.match((await when('Avery', JORDAN)).text, /^The interview of Maya Chen is /);
});

const INVITED = iv('Lea Post', 24, '10:00', '11:00', 'scheduled');
const mail = (trigger_event: string, status: string, day: number, entity_id = INVITED.id, channel = 'email') => ({ id: ID(900 + day), trigger_event, channel, status, error_detail: status === 'bounced' ? 'No such mailbox' : null, entity_type: 'interview', entity_id, created_at: T(day, '09:00') });
test('S6.AC-49 the invitation is the invitation, and no other message about the interview', async () => {
  const full = { ...INVITED, invite: { status: 'delivered', channel: 'email', error_detail: null, created_at: T(22, '09:00') } };
  const api = (sent: any[]): Api => ({ '/interviews': interviews([INVITED]), [`/interviews/${INVITED.id}`]: () => full, '/team': () => TEAM, '/notification-deliveries': () => sent });
  const tell = (sent: any[], who = JORDAN) => run('interview_facts', { candidate: 'Lea', fact: 'invitation' }, 'Did Lea get the invitation?', api(sent), who);
  assert.match((await tell([mail('reminder_1h', 'delivered', 22), mail('candidate_invite', 'bounced', 20), mail('candidate_invite', 'delivered', 21, ID(77))])).text, /invitation bounced/);
  // The link that went out by SMS is the same invitation, and it arrived.
  assert.match((await tell([mail('candidate_invite', 'delivered', 21, INVITED.id, 'sms'), mail('candidate_invite', 'bounced', 20)])).text, /invitation was delivered \(SMS/);
  assert.match((await tell([mail('reminder_1h', 'delivered', 22)])).text, /no invitation/);
  // Whoever leads the interview sees only that the last email about it arrived.
  const own = await tell([], AVERY);
  assert.match(own.text, /last email about it was delivered/);
});

test('S6.AC-50 an interviewer gets skills and experience, and contact details come from recruiters', async () => {
  const profile = { resume_summary: 'Ten years of payroll. Call +91 98111 22233 or write to lea.post@mail.example.', total_experience_yrs: 10, current_location: 'Pune', skills: ['Payroll'] };
  const r = await run('interview_facts', { candidate: 'Lea', fact: 'background' }, 'What is the background of Lea?', { '/interviews': interviews([INVITED]), [`/interviews/${INVITED.id}`]: () => ({ ...INVITED, profile }), '/team': () => TEAM }, AVERY);
  assert.match(r.text, /Ten years of payroll/);
  assert.doesNotMatch(r.text, /98111|22233|@/);
});

test('S6.AC-38 the next interview, the ranking and the last score of a person', async () => {
  const past = (n: number, day: number, score: number | null) => ({ ...iv('Lea Post', day, '10:00', '11:00', 'completed'), scorecard_id: ID(n), score });
  const lea = { id: ID(620), full_name: 'Lea Post', email: 'lea@mail.example', skills: ['SQL'], total_experience_yrs: 3, current_location: 'Pune', resume_summary: null, applications: [{ job_id: ID(50), job: 'Data Analyst', stage: 'interview', ai_match_score: 80 }],
    // Newest first, as the app gives them.
    interviews: [iv('Lea Post', 29, '10:00', '11:00', 'invited'), iv('Lea Post', 24, '10:00', '11:00', 'invited'), past(1, 21, 60), past(2, 14, 90)] };
  const max = { ...lea, id: ID(621), full_name: 'Max Bold', email: 'max@mail.example', interviews: [] };
  const api: Api = { '/team': () => TEAM, '/candidates': (q) => [lea, max].filter((p) => p.full_name.toLowerCase().includes((q.get('search') ?? '').toLowerCase())), [`/candidates/${lea.id}`]: () => lea, [`/candidates/${max.id}`]: () => max };
  assert.match((await run('candidate_summary', { candidate: 'Lea' }, 'Tell me about Lea', api)).text, /Next interview: Panel, .*24 Dec/);
  assert.match((await run('compare_candidates', { candidate: 'Lea', other: 'Max' }, 'Compare Lea and Max', api)).items[0].detail, /interview score 60/);

  const rank = (entries: any[], said: string) => run('top_candidates', { job: 'data analyst' }, said, { ...jobApi([]), [`/jobs/${ID(50)}/scoreboard`]: () => ({ entries }) });
  const over = await rank([{ candidate_id: ID(999), candidate: 'Turned Down', stage: 'rejected', weighted_total_score: 80, rounds_completed: 1 }], 'Who is best for data analyst?');
  assert.doesNotMatch(over.text, /Nobody has been interviewed/);
  const ten = await rank([], 'Show the top 10 for data analyst');
  assert.equal(ten.items.length, 8);
  assert.match(ten.text, /first 8/);
});

test('S6.AC-49 a teammate whose access was stopped, and one without a phone number', async () => {
  const api: Api = { '/memberships': () => [{ user_id: ID(7), full_name: 'Nikhil Rao', role: 'recruiter', status: 'suspended', email: 'nikhil@north.example' }, { user_id: ID(8), full_name: 'Uma Waiting', role: 'recruiter', status: 'invited', email: 'uma@north.example' }], '/team': () => TEAM };
  assert.doesNotMatch((await run('team_facts', { person: 'Nikhil', fact: 'role' }, 'What is the role of Nikhil?', api)).text, /not joined/);
  assert.match((await run('team_facts', { person: 'Uma', fact: 'role' }, 'What is the role of Uma?', api)).text, /not joined/);
  const phone = (await run('team_facts', { person: 'Nikhil', fact: 'email' }, 'What is the phone number of Nikhil?', api)).text;
  assert.match(phone, /no phone number/i);
  assert.match(phone, /nikhil@north\.example/);
});

// ---- Reading the words ----------------------------------------------------------------------------------------------------------------------

test('S6.AC-39 S6.AC-42 limits and lengths are read whole, or asked about', () => {
  for (const [said, minutes] of [['1 hour 30 minutes', 90], ['1 hr 15 min', 75], ['1h 30m', 90], ['an hour and a half', 90], ['one and a half hours', 90], ['half an hour', 30], ['two hours', 120], ['45', 45], ['1.5 hours', 90], ['an hour', 60], ['a while', null]] as const) assert.equal(readMinutes(said), minutes, said);
  const both = readYears('more than 2 but less than 5 years')!;
  assert.deepEqual([2, 3, 4.5, 5].map((y) => both.fits(y)), [false, true, true, false]);
  assert.match(both.says, /more than 2 years.*less than 5 years/);
  assert.equal(readYears('5 years or 8 years'), null);
  assert.equal(readYears('3 to 5 years')?.fits(5), true);
  assert.equal(readSkills('React or Angular developers with SQL'), null);
  assert.deepEqual(readSkills('React, Angular or Vue')?.any, true);
});

test('S6.AC-53 the plain rules use every word that counts, or leave the question alone', () => {
  for (const said of [
    'Show selected candidates', 'Who was selected?', 'candidates who were never rejected', 'Who rejected Maya?', 'Who shortlisted Rohan?', 'How many jobs did Rohan apply to?', 'How many jobs did we close?', 'candidates in Pune who are left handed', 'React candidates with at least 2 interviews',
    'Move the shortlisted candidates to interview', 'send Rohan email', 'people in banking', 'candidates from LinkedIn', 'Who is in charge of the Data Analyst job?', 'show her interviews', 'interviews this week without Avery', 'what is the company phone number', 'which jobs are not open']) assert.equal(readPlainly(said), null, said);
  for (const [said, tool, args] of [
    ['How many people were rejected for Data Analyst?', 'find_candidates', { stage: 'rejected', job: 'Data Analyst' }], ['Do I have an interview with Maya tomorrow', 'list_interviews', { person: 'Maya', day: 'tomorrow', view: 'upcoming' }], ['What happened to Rohan?', 'candidate_facts', { candidate: 'Rohan', fact: 'history' }],
    ['Is anyone in progress?', 'find_candidates', { stage: 'in progress' }], ['does anyone know React', 'find_candidates', { query: 'React' }], ['is anyone free tomorrow', 'free_times', { day: 'tomorrow' }], ['interviews with Wen', 'list_interviews', { person: 'Wen', view: 'upcoming' }], ['candidates in Bangalor', 'find_candidates', { city: 'Bangalor' }],
    ['show rejcted candidates', 'find_candidates', { stage: 'rejected' }], ['candidates with more than 5 years', 'find_candidates', { years: 'more than 5 years' }]] as const) {
    const r = readPlainly(said);
    assert.deepEqual([r?.tool, r?.args], [tool, args], said);
  }
  const list = '"candidates in Pune" -> find_candidates';
  assert.deepEqual(readPlainly('What about Java?', list)?.args, { query: 'Java' });
  assert.deepEqual(readPlainly('What about Mumbai?', list)?.args, { city: 'Mumbai' });
  assert.equal(readPlainly('What about Maya?', list), null);
});
