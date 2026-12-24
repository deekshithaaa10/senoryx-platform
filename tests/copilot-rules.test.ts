// Spec S6: Copilot's rules for everyday questions, with a fixed time and fixed answers of the API (AC-39, AC-40, AC-43, AC-47).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeDb } from './support.ts';

const time = await import('../services/intelligent/spoken-time.ts') as any;
const { TOOLS } = await import('../services/intelligent/copilot-tools.ts');
const { Answer } = await import('../services/intelligent/copilot-finding.ts');
after(closeDb);

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = [['Jordan Lee', 'recruiter'], ['Priya Shah', 'recruiter'], ['Avery Brooks', 'internal_interviewer'], ['Alex Morgan', 'external_expert']].map(([full_name, role], i) => ({ id: ID(i + 1), full_name, role, can_interview: true }));
const [JORDAN, PRIYA, AVERY, ALEX] = TEAM;
type Api = Record<string, (q: URLSearchParams) => unknown>;

/** Runs a tool as the service does, for a person and what they typed. An address that is not in `api` may not be read. */
async function run(tool: string, args: Record<string, string>, said: string, api: Api, now: Date, who = JORDAN) {
  const t = TOOLS.find((x) => x.name === tool) ?? assert.fail(`There is no tool ${tool}`);
  const call: any = {
    actor: { kind: 'staff', id: who.id, name: who.full_name, role: who.role, tenantId: ID(99) }, now, said, memory: { about: {}, lists: [] },
    api: async (_: string, path: string) => { const u = new URL(path, 'http://x'); return (api[u.pathname] ?? assert.fail(`${path} may not be read`))(u.searchParams); },
  };
  try { return await t.run(call, { ...args }) as any; } catch (err) { if (err instanceof Answer) return err.reply as any; throw err; }
}
const titles = (r: any): string[] => (r.items ?? []).map((x: any) => x.title.split(',')[0]);
const line = (r: any, name: string): string => { const x = r.items.find((i: any) => i.title.startsWith(name)) ?? assert.fail(`${name} is not shown`); return `${x.title} ${x.detail}`; };

// ---- AC-40: interviews --------------------------------------------------------------------------------------------------

const NOON = new Date('2026-12-23T12:00:00+05:30'); // Wednesday
const T = (day: number, time: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00+05:30`).toISOString();
let made = 0;
const iv = (candidate: string, day: number, from: string, to: string, status: string, interviewer = AVERY, scorecard_id: string | null = null) => ({
  id: ID(100 + ++made), candidate, candidate_id: ID(200 + made), candidate_email: `${candidate.toLowerCase()}@mail.example`, job: 'Data Analyst', job_id: ID(50), round: 'Panel', round_id: ID(51), status,
  scheduled_start_at: T(day, from), scheduled_end_at: T(day, to), interviewer: interviewer.full_name, interviewer_user_id: interviewer.id, response: 'accepted', scorecard_id,
});
const OPEN = ['invited', 'scheduled', 'reschedule_requested', 'in_progress'], OFF = ['cancelled', 'no_show', 'failed'];
/** What `GET /interviews` returns, for each view and in its order. */
const interviewsOf = (rows: any[], who?: { id: string }) => (q: URLSearchParams) => {
  const v = q.get('view') ?? 'all', mine = who ?? (q.get('mine') === '1' ? JORDAN : undefined);
  const list = rows.filter((i) => (!mine || i.interviewer_user_id === mine.id) && (v === 'all' || (v === 'upcoming' && OPEN.includes(i.status)) || (v === 'completed' && i.status === 'completed') || (v === 'cancelled' && OFF.includes(i.status)) || (v === 'feedback' && i.status === 'completed' && !i.scorecard_id)));
  const up = ['upcoming', 'feedback'].includes(v) ? 1 : -1;
  return [...list].sort((a, b) => up * a.scheduled_start_at.localeCompare(b.scheduled_start_at)).slice(0, 300);
};

test('S6.AC-40 upcoming, own, next, periods, overdue and cancelled interviews', async () => {
  const rows = [iv('Aone', 23, '09:00', '10:00', 'scheduled'), iv('Btwo', 23, '11:30', '12:30', 'in_progress'), iv('Cthree', 25, '15:00', '16:00', 'scheduled'), iv('Dfour', 29, '11:00', '12:00', 'scheduled'),
    iv('Efive', 24, '10:00', '11:00', 'cancelled'), iv('Fsix', 21, '10:00', '11:00', 'completed'), iv('Gseven', 23, '10:00', '11:00', 'in_progress'), iv('Height', 22, '10:00', '11:00', 'no_show')];
  const ask = (said: string, args: Record<string, string>) => run('list_interviews', args, said, { '/interviews': interviewsOf(rows), '/team': () => TEAM }, NOON);

  const mine = await ask('What is my schedule?', { view: 'upcoming' });
  assert.match(mine.text, /you lead none/i);
  assert.match(mine.text, /team/i);
  assert.deepEqual(titles(mine), ['Gseven', 'Btwo', 'Cthree', 'Dfour']);
  assert.match(line(mine, 'Gseven'), /still running, planned to end at 11:00/i);

  const next = await ask('When is the next interview?', { view: 'upcoming' });
  assert.match(next.text, /Gseven.*Btwo.*Cthree/s);
  assert.match(next.text, /25 Dec/);
  assert.doesNotMatch(next.text, /Dfour|Aone/);

  const week = await ask('Show interviews this week', { day: 'this week' });
  assert.deepEqual(titles(week), ['Fsix', 'Aone', 'Gseven', 'Btwo', 'Cthree']);
  assert.match(week.text, /21 December.*27 December/s);
  assert.match(week.text, /1 was cancelled/);
  assert.match(week.text, /did not come/);
  for (const [name, state] of [['Fsix', /finished/i], ['Aone', /not finished|never/i], ['Gseven', /running/i], ['Btwo', /running|going on/i], ['Cthree', /planned/i]] as const) assert.match(line(week, name), state);

  const after = await ask('Any interviews next week?', { day: 'next week' });
  assert.deepEqual(titles(after), ['Dfour']);
  assert.match(after.text, /28 December.*3 January/s);

  const late = await ask('Which interviews are overdue?', { view: 'overdue' });
  assert.deepEqual(titles(late).sort(), ['Aone', 'Fsix']);
  assert.match(line(late, 'Aone'), /not finished|never/i);
  assert.match(line(late, 'Fsix'), /feedback/i);

  const off = await ask('Show cancelled interviews', { view: 'cancelled' });
  assert.deepEqual(titles(off).sort(), ['Efive', 'Height']);
  assert.match(line(off, 'Efive'), /cancelled/i);
  assert.match(line(off, 'Height'), /did not come/i);

  const none = await ask('Do I have any meetings tomorrow?', { view: 'upcoming', day: 'tomorrow' });
  assert.match(none.text, /no interviews/i);
  assert.match(none.text, /24 December/);
  assert.deepEqual(titles(none), []);
});

// ---- AC-39: a list that is as long as its limit ----------------------------------------------------------------------------

test('S6.AC-39 a number from a list that is as long as its limit is at least', async () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ id: ID(1000 + i), full_name: `Person ${i}`, email: `p${i}@mail.example`, current_location: i < 40 ? 'Pune' : 'Kochi', total_experience_yrs: 4, skills: ['SQL'], applications: [], created_at: T(1, '10:00') }));
  const r = await run('find_candidates', { city: 'Pune' }, 'How many candidates in Pune?', { '/candidates': () => rows, '/overview': () => ({ counts: { candidates: 812 } }), '/jobs': () => [] }, NOON);
  assert.match(r.text, /at least 40/i);
  assert.equal(r.items.length, 8);
});

// ---- AC-43: the day, the history and what slows hiring down ---------------------------------------------------------------------

const history = [
  ...Array.from({ length: 7 }, (_, i) => ['Jordan Lee', T(23, `0${i + 1}:00`)]), ...Array.from({ length: 60 }, (_, i) => [i % 12 === 0 ? 'Priya Shah' : 'Jordan Lee', T(22, `${String(Math.floor(i / 3)).padStart(2, '0')}:${String((i % 3) * 20).padStart(2, '0')}`)]),
  ...Array.from({ length: 30 }, (_, i) => ['Priya Shah', T(21, `10:${String(i).padStart(2, '0')}`)]),
].map(([actor_name, created_at], i) => ({ id: ID(3000 + i), actor_name, actor_role: 'Recruiter', action: 'updated', entity_type: 'candidate', entity_id: ID(1), summary_text: `Change ${i}`, created_at })).sort((a, b) => b.created_at.localeCompare(a.created_at));
const activity = (q: URLSearchParams) => ({ rows: history.filter((h) => (!q.get('actor') || h.actor_name === q.get('actor')) && (!q.get('before') || h.created_at < new Date(q.get('before')!).toISOString())).slice(0, 50), actors: ['Jordan Lee', 'Priya Shah'], types: ['candidate'] });
const work = (id: number, title: string, due: string, owner: typeof JORDAN | null) => ({ id: ID(id), title, detail: null, category: 'system_issue', due_at: due, status: owner ? 'claimed' : 'open', claimed_by_user_id: owner?.id ?? null, owner: owner?.full_name ?? null, version: 1 });
const TASKS = [work(401, 'Fix the broken link', T(22, '17:00'), null), work(402, 'Call the finance team', T(23, '18:00'), JORDAN)];
const DAY_ROWS = [iv('Today Person', 23, '16:00', '17:00', 'scheduled'), iv('Late Person', 21, '10:00', '11:00', 'completed', ALEX)];
const queue = (who: { id: string }) => (q: URLSearchParams) => (q.get('view') === 'completed' ? [] : TASKS.filter((t) => (q.get('view') === 'mine' ? t.claimed_by_user_id === who.id : who.id !== AVERY.id)));
const forHiring: Api = {
  '/work-queue': queue(JORDAN), '/interviews': interviewsOf(DAY_ROWS), '/activity': activity, '/team': () => TEAM, '/alerts': () => ({ unread: 0, rows: [] }), '/scorecards': () => [], '/jobs': () => [],
  '/overview': () => ({ counts: { candidates: 3, open_jobs: 1, tasks: 2, overdue: 1 }, pipeline: [{ stage: 'applied', n: 2 }, { stage: 'interview', n: 1 }] }),
  '/candidates': (q) => ({ applied: [1, 2], interview: [3] } as Record<string, number[]>)[q.get('stage') ?? '']?.map((i) => ({ id: ID(600 + i), full_name: `Waiting ${i}`, applications: [{ stage: q.get('stage') }] })) ?? [],
  '/reports/summary': () => ({ funnel: { total: 3, stages: [], rejected: 0, withdrawn: 0 }, interviewers: [{ interviewer: 'Avery Brooks', interviews: 1, feedback_given: 1, avg_hours_to_feedback: 10, avg_score: 80 }, { interviewer: 'Alex Morgan', interviews: 4, feedback_given: 3, avg_hours_to_feedback: 2, avg_score: 70 }] }),
};

test('S6.AC-43 what needs doing today, for each role', async () => {
  for (const said of ['What should I do today?', 'What needs my attention?', 'Give me a summary of today']) {
    const r = await run('my_day', {}, said, forHiring, NOON);
    const shown = (r.items as any[]).map((x) => `${x.title} ${x.detail}`), place = (words: string) => shown.findIndex((s) => s.includes(words));
    const order = ['Call the finance team', 'Fix the broken link', 'Today Person', 'Late Person'].map(place);
    assert.ok(order.every((n) => n >= 0), `${said}: ${shown}`);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `${said}: ${shown}`);
    assert.match(shown[place('Late Person')], /feedback/i);
    assert.match(shown[place('Fix the broken link')], /overdue|late/i);
  }
  // The two who interview see their own work, and nothing that their role may not read is asked for.
  const avery = await run('my_day', {}, 'What should I do today?', { '/work-queue': queue(AVERY), '/interviews': interviewsOf(DAY_ROWS, AVERY), '/alerts': () => ({ unread: 0, rows: [] }) }, NOON, AVERY);
  assert.deepEqual(titles(avery), ['Today Person']);
  const alex = await run('my_day', {}, 'What should I do today?', { '/interviews': interviewsOf(DAY_ROWS, ALEX), '/alerts': () => ({ unread: 0, rows: [] }) }, NOON, ALEX);
  assert.deepEqual(titles(alex), ['Late Person']);
  assert.match(line(alex, 'Late Person'), /feedback/i);
});

test('S6.AC-43 what was done on a day, all of it and by one person', async () => {
  const all = await run('show_activity', { day: 'yesterday' }, 'What happened yesterday?', forHiring, NOON);
  assert.match(all.text, /\b60\b/);
  assert.match(all.text, /22 December/);
  assert.ok(all.items.length > 0 && all.items.length <= 8);
  const hers = await run('show_activity', { person: 'Priya', day: 'Tuesday' }, 'What did Priya do on Tuesday?', forHiring, NOON);
  assert.match(hers.text, /\b5\b/);
  assert.match(hers.text, /Priya Shah/);
  assert.match(hers.text, /22 December/);
});

test('S6.AC-43 why hiring is slow: where people wait, and no reason that nobody recorded', async () => {
  const r = await run('hiring_delays', {}, 'Why is hiring slow?', forHiring, NOON), text = JSON.stringify([r.text, r.items]);
  assert.match(r.text, /does not record reasons/i);
  assert.match(text, /1 overdue task/i);
  assert.match(text, /about 4 hours/i);
  assert.match(text, /1 finished interview/i);
  assert.match(text, /21 Dec/);
  assert.match(line(r, 'Applied'), /\b2\b/);
});

// ---- AC-47: typing mistakes in days and periods ------------------------------------------------------------------------------

test('S6.AC-47 typing mistakes in days and periods are read, and what could be two days is not', () => {
  const now = new Date('2026-12-22T12:00:00+05:30'); // Tuesday
  for (const [said, want] of [['tomorow', '2026-12-23'], ['tommorow', '2026-12-23'], ['wednsday', '2026-12-23'], ['thusday', '2026-12-24'], ['8 januray', '2027-01-08'], ['sonday', null], ['weekly', null], ['Friday', '2026-12-25']] as const) assert.equal(time.readDay(said, now), want, said);
  for (const [said, from, to] of [['this weak', '2026-12-21', '2026-12-27'], ['next week', '2026-12-28', '2027-01-03'], ['last mnth', '2026-11-01', '2026-11-30'], ['this month', '2026-12-01', '2026-12-31'], ['next month', '2027-01-01', '2027-01-31'],
    ['this weekend', '2026-12-26', '2026-12-27'], ['next 3 days', '2026-12-22', '2026-12-24'], ['last 3 days', '2026-12-20', '2026-12-22'], ['tomorow', '2026-12-23', '2026-12-23']]) assert.deepEqual(time.readSpan(said, now), { from, to }, said);
  for (const said of ['sonday', 'next few weeks', 'blue moon', 'least']) assert.equal(time.readSpan(said, now), null, said);
});
