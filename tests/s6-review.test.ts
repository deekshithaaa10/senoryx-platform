// Spec S6: the rules that were added after its review on 22 December 2026 (AC-30 to AC-37). Runs the real app. Only the AI
// companies and the message providers are stand-ins.
process.env.WEB_ORIGIN = 'http://localhost:3000';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Client, approve, closeDb, is, newJob, signIn, soon, start, withSystem, withTenant } from './support.ts';

const { relayOutbox, runJobs } = await import('../services/workers/index.ts');
const { opsSweep, recoverDelivery } = await import('../services/intelligent/ops-agents-service.ts');
const { providers } = await import('../services/intelligent/providers.ts');
const { indexSweep } = await import('../services/intelligent/search-index.ts');
const { readDay, readPeriod, readRange, readTime, readWeekdays } = await import('../services/intelligent/spoken-time.ts');
const { aiUsage, connectAiUsage } = await import('../packages/server-kit/ai.ts');
const panel = () => import('../apps/web/lib/copilot-lost.ts');

let w: Awaited<ReturnType<typeof start>>;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p));
const inNorth = (sql: string, p: unknown[] = []) => withTenant(w.north, (tx) => tx.q(sql, p));
const drain = async () => { for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); } };
/** One chat: every message goes into the same session. */
function chat(c: Client) {
  let session_id: string | undefined;
  return async (message: string) => { const r = is(await c.post('/copilot/execute', { message, session_id }), 200); session_id = r.session_id; return r; };
}

before(async () => {
  w = await start();
  // The sample interviews are out of the way, so that the tests can count their own.
  await everywhere(`UPDATE interviews SET status = 'cancelled'`);
  await drain();
  await indexSweep();
});
after(closeDb);

let n = 0;
/** A person with an interview booked and the invitation sent by email. */
async function invited(phone?: string) {
  const name = `Visitor Number${++n}`, email = `visitor${n}@mail.example`;
  const job = await newJob(w.jordan, { title: `Vacancy ${n}` }), round = is(await w.jordan.get(`/jobs/${job.id}`), 200).rounds[0];
  await approve(w.jordan, round.id);
  const cand = is(await w.jordan.post('/candidates', { full_name: name, email, phone_e164: phone, job_id: job.id, resume_summary: '5 years with Node.js' }), 201);
  const application = is(await w.jordan.get(`/candidates/${cand.id}`), 200).applications[0];
  const iv = is(await w.jordan.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: w.ids.Avery, starts_at: soon(200 + n) }), 201);
  await drain();
  return { name, email, cand, iv };
}

// ---- AC-30: days, times, periods and free times ----------------------------------------------------------------------

test('S6.AC-30 days, times and periods are read as said, or not at all', () => {
  const now = new Date('2026-12-22T06:30:00Z'); // Tuesday, noon in India
  const ahead: [string, string | null][] = [
    ['Friday', '2026-12-25'], ['next Friday', '2026-12-25'], ['this Friday', '2026-12-25'], ['coming Friday', '2026-12-25'], ['Friday next week', '2027-01-01'], ['next week Friday', '2027-01-01'],
    ['Friday 8 January', '2027-01-08'], ['Friday, 8th January', '2027-01-08'], ['on the 8th of January', '2027-01-08'], ['8 January 2027', '2027-01-08'], ['Friday 9 January', null], ['Friday or Saturday', null], ['last Friday', null],
    ['yesterday', null], ['next week', null], ['Tuesday', '2026-12-29'], ['22 December', '2026-12-22'], ['12 December', '2027-12-12']];
  for (const [said, want] of ahead) assert.equal(readDay(said, now), want, said);
  const back: [string, string | null][] = [['Monday', '2026-12-21'], ['last Friday', '2026-12-18'], ['yesterday', '2026-12-21'], ['18 December', '2026-12-18'], ['Tuesday', '2026-12-15'], ['today', '2026-12-22'], ['22 December', '2026-12-22'], ['24 December', '2025-12-24'], ['tomorrow', null]];
  for (const [said, want] of back) assert.equal(readDay(said, now, true), want, `looking back: ${said}`);

  const times: [string, string | null][] = [['3', '15:00'], ['3:30', '15:30'], ['2.30', '14:30'], ['7:15', '19:15'], ['8:30', '08:30'], ['03:30', '03:30'], ['3:30 am', '03:30'], ['15:30', '15:30']];
  for (const [said, want] of times) assert.equal(readTime(said), want, said);
  const ranges: [string, string, string, string][] = [['8', '10 pm', '20:00', '22:00'], ['10', '1 pm', '10:00', '13:00'], ['7', '8 am', '07:00', '08:00'], ['9', '5 pm', '09:00', '17:00'], ['10am', '1pm', '10:00', '13:00'], ['10', '12 pm', '10:00', '12:00'], ['6pm', '8pm', '18:00', '20:00'], ['10 am', '1', '10:00', '13:00']];
  for (const [from, to, start, end] of ranges) assert.deepEqual(readRange(from, to), [start, end], `${from} to ${to}`);

  const periods: [string, number | null][] = [['last four weeks', 28], ['last ten days', 10], ['past five months', 150], ['last month', 30], ['this month', 30], ['last few weeks', null], ['next two weeks', null], ['2-3 weeks', null], ['last two years', null],
    ['today', 1], ['the last 2 weeks', 14], ['last twelve months', 360], ['last year', 365], ['last twenty four weeks', null], ['last 1.5 years', null], ['a fortnight', 14], ['last quarter', 90]];
  for (const [said, want] of periods) assert.equal(readPeriod(said), want, said);

  const week: [string, number[] | null][] = [['Monday to Friday', [1, 2, 3, 4, 5]], ['Mon-Fri', [1, 2, 3, 4, 5]], ['Monday till Friday', [1, 2, 3, 4, 5]], ['Fri to Mon', [0, 1, 5, 6]], ['every day except Sunday', [1, 2, 3, 4, 5, 6]], ['daily', [0, 1, 2, 3, 4, 5, 6]],
    ['weekends', [0, 6]], ['weekdays except Wednesday', [1, 2, 4, 5]], ['weekdays', [1, 2, 3, 4, 5]], ['Mondays', [1]], ['every Monday', [1]], ['Tue, Thu & Sat', [2, 4, 6]], ['Monday and Wednesday to Friday', [1, 3, 4, 5]],
    ['except Sunday', null], ['alternate Mondays', null], ['Monday to', null], ['someday', null], ['', null]];
  for (const [said, want] of week) assert.deepEqual(readWeekdays(said), want, said);
});

test('S6.AC-30 in the chat, what was not understood is asked about and nothing is saved', async () => {
  const weekday = (daysAgo: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - daysAgo * 86_400_000));
  const late = await invited(), early = await invited();
  for (const [x, days] of [[late, 1], [early, 8]] as const) await inNorth(
    `UPDATE interviews SET status = 'completed', scheduled_start_at = NOW() - $2 * INTERVAL '1 day', scheduled_end_at = NOW() - $2 * INTERVAL '1 day' + INTERVAL '1 hour' WHERE id = $1`, [x.iv.id, days]);
  const names = (r: any) => r.items.map((i: any) => i.title.split(',')[0]).sort();
  let r = await chat(w.avery)(`Show my finished interviews on ${weekday(1)}`);
  assert.deepEqual([r.tool, names(r)], ['list_interviews', [late.name]]);
  r = await chat(w.avery)('Show my finished interviews');
  assert.deepEqual(names(r), [early.name, late.name].sort()); assert.match(r.text, /all dates/);

  r = await chat(w.jordan)('Make a report for the last few weeks');
  assert.deepEqual([r.tool, r.status], ['recruitment_report', 'needs_details']); assert.match(r.text, /period/);

  const free = async () => is(await w.avery.get('/availability'), 200).map((x: any) => [x.day_of_week, x.start_time.slice(0, 5), x.end_time.slice(0, 5)]);
  const wanted: [string, number[] | null][] = [['Monday to Friday', [1, 2, 3, 4, 5]], ['Fri to Mon', [0, 1, 5, 6]], ['every day except Sunday', [1, 2, 3, 4, 5, 6]], ['weekends', [0, 6]], ['weekdays except Wednesday', [1, 2, 4, 5]], ['Saturday and Sunday', [0, 6]], ['except Sunday', null], ['alternate Mondays', null]];
  for (const [said, days] of wanted) {
    await inNorth('DELETE FROM availability_windows WHERE user_id = $1', [w.ids.Avery]);
    r = await chat(w.avery)(`I am free ${said} 10am to 1pm`);
    assert.deepEqual([r.tool, r.status], ['add_availability', days ? 'succeeded' : 'needs_details'], `${said}: ${r.text}`);
    assert.deepEqual((await free()).sort(), (days ?? []).map((d) => [d, '10:00', '13:00']), said);
  }
  await inNorth('DELETE FROM availability_windows WHERE user_id = $1', [w.ids.Avery]);
  is(await w.avery.post('/copilot/execute', { message: 'I am free on Saturday 8 to 10 pm' }), 200);
  assert.deepEqual(await free(), [[6, '20:00', '22:00']]);
});

// ---- AC-31: tasks ------------------------------------------------------------------------------------------------------

test('S6.AC-31 a task that nobody named is asked about, unless the chat was just about it or it is the only one', async () => {
  await inNorth(`UPDATE work_queue_tasks SET status = 'open', claimed_by_user_id = NULL, claimed_at = NULL WHERE status = 'claimed'`);
  const add = async (title: string, c?: Client) => { const t = is(await w.jordan.post('/work-queue', { title, team: 'shared' }), 201); if (c) is(await c.post(`/work-queue/${t.id}/claim`), 200); return t.id as string; };
  const mine = [await add('Print the badges', w.jordan), await add('Order the chairs', w.jordan), await add('Check the lease', w.jordan)];
  await add('Water the plants', w.priya); await add('Count the laptops', w.priya);
  await add('Book the big hall'); await add('Renew the parking card');
  const rows = async (ids: string[]) => (await inNorth('SELECT status, claimed_by_user_id AS who FROM work_queue_tasks WHERE id = ANY($1::uuid[])', [ids])).map((t) => `${t.status} ${t.who === w.ids.Jordan}`);
  const statusOf = async (title: string) => (await inNorth('SELECT status FROM work_queue_tasks WHERE title = $1', [title]))[0].status;

  for (const [said, tool] of [['Mark my task as done', 'complete_task'], ['Release my task', 'release_task'], ['Hand my task to Priya', 'handoff_task']]) {
    const r = await chat(w.jordan)(said);
    assert.deepEqual([r.tool, r.status, r.options?.length], [tool, 'needs_details', 3], `${said}: ${r.text}`);
    for (const title of ['Print the badges', 'Order the chairs', 'Check the lease']) assert.ok(r.options.some((o: any) => o.label.startsWith(title)), title);
    assert.deepEqual(await rows(mine), Array(3).fill('claimed true'));
  }

  let say = chat(w.jordan);
  assert.match((await say('Take the big hall task')).text, /"Book the big hall" is now yours/);
  assert.equal((await say('Mark my task as done')).text, 'Marked "Book the big hall" as done.');
  // It is finished, so the next one is a question again, and a button answers it.
  let r = await say('Mark my task as done');
  assert.equal(r.status, 'needs_details');
  r = await say(r.options.find((o: any) => o.label.startsWith('Order the chairs')).message);
  assert.deepEqual([r.text, await statusOf('Order the chairs'), await statusOf('Print the badges')], ['Marked "Order the chairs" as done.', 'completed', 'claimed']);

  say = chat(w.jordan);
  assert.match((await say('Take the parking card task')).text, /now yours/);
  await say('Show my tasks');
  assert.equal((await say('Mark my task as done')).status, 'needs_details');
  assert.equal(await statusOf('Renew the parking card'), 'claimed');

  const [first] = is(await w.jordan.get('/work-queue?view=open'), 200).filter((t: any) => t.status === 'open').sort((a: any, b: any) => Date.parse(a.due_at ?? '9999-01-01') - Date.parse(b.due_at ?? '9999-01-01'));
  assert.ok((await chat(w.jordan)('Take the most urgent task')).text.startsWith(`"${first.title}" is now yours`));

  say = chat(w.priya);
  assert.match((await say('Mark the plants task as done')).text, /as done/);
  assert.equal((await say('Mark my task as done')).status, 'needs_details');
  assert.equal(await statusOf('Count the laptops'), 'claimed');
  assert.equal((await chat(w.priya)('Mark my task as done')).text, 'Marked "Count the laptops" as done.');
});

// ---- AC-32: the panel after a lost answer ------------------------------------------------------------------------------

test('S6.AC-32 after a lost answer the panel shows what was saved, or says that it does not know', async () => {
  const { whatHappened, wasLost } = await panel();
  const waits: number[] = [], wait = async (ms: number) => { waits.push(ms); };
  const row = (status: string, text = 'Send it?', id = 'a1', message = 'Send the link again to Maya') => ({ id, message, text, status });
  let loads = 0;
  const history = (...answers: (object[] | null)[]) => async () => { const a = answers[Math.min(loads++, answers.length - 1)]; if (!a) throw new Error('offline'); return { actions: a as any[] }; };
  const look = async (sought: object, load: () => Promise<any>) => { loads = 0; waits.length = 0; return whatHappened(sought as any, load, wait); };
  const pressed = { id: 'a1', known: ['a1'] }, typed = { ...pressed, message: 'yes' };

  // Carried out, but the answer was lost: with the button, and in words.
  const done = row('succeeded', 'The invitation is on its way.');
  for (const how of [pressed, typed]) assert.deepEqual([(await look(how, history([done]))).status, (await look(how, history([done]))).text], ['succeeded', 'The invitation is on its way.']);
  // The first try may still be too early.
  assert.equal((await look(pressed, history(null, [row('running')], [done]))).status, 'succeeded');
  // Something that needs no yes.
  const other = row('succeeded', 'Marked "Order the chairs" as done.', 'b2', 'Mark my task as done');
  assert.deepEqual([(await look({ known: ['a1'], message: 'Mark my task as done ' }, history([done, other]))).text], [other.text]);
  // The same words from before do not count.
  assert.equal((await look({ known: ['a1', 'b2'], message: 'Mark my task as done' }, history([done, other]))).status, 'unknown');

  for (const how of [pressed, typed]) assert.equal((await look(how, history([row('needs_confirmation')]))).status, 'needs_confirmation');
  assert.deepEqual([(await look(pressed, history([row('failed', 'This changed after you asked, so I did nothing. Please ask again.')]))).status, (await look(pressed, history([row('failed', 'Something went wrong.')]))).text], ['failed', 'Something went wrong.']);

  for (const load of [history(null), history([]), history([row('running')])]) {
    const r = await look(pressed, load);
    assert.equal(r.status, 'unknown'); assert.match(r.text, /do not know/); assert.match(r.text, /[Cc]heck/); assert.ok(!/fail/i.test(r.text), r.text);
    assert.deepEqual([loads, waits.reduce((a, b) => a + b, 0)], [5, 15_000]);
  }

  const lost = (status: number, code: string) => wasLost({ status, code });
  assert.deepEqual([lost(0, 'NETWORK'), lost(502, 'UNKNOWN'), lost(500, 'INC_SYS_003'), lost(409, 'INC_SYS_001'), wasLost(new Error('x'))], [true, true, true, true, true]);
  assert.deepEqual([lost(503, 'INC_AI_001'), lost(403, 'INC_AI_003'), lost(429, 'INC_AI_006'), lost(400, 'INC_SYS_001')], [false, false, false, false]);
});

// ---- AC-33: what is left to people ---------------------------------------------------------------------------------------

test('S6.AC-33 what is left to people comes with where to do it', async () => {
  const counts = () => inNorth('SELECT (SELECT COUNT(*)::int FROM candidates WHERE deleted_at IS NULL AND erased_at IS NULL) AS people, (SELECT COUNT(*)::int FROM jobs WHERE deleted_at IS NULL) AS jobs, (SELECT COUNT(*)::int FROM organization_memberships WHERE status = \'active\') AS team');
  const before = await counts();
  const ask = async (c: Client, said: string) => {
    const r = await chat(c)(said);
    assert.deepEqual([r.tool, r.status], ['people_only', 'not_done'], said); assert.ok(r.text.startsWith('I leave that to you. '), r.text);
    return r;
  };
  let r = await ask(w.admin, 'Remove Avery from the team');
  assert.equal(r.link, '/settings'); assert.match(r.text, /"Turn off access"/);
  r = await ask(w.admin, 'Delete Neha Gupta');
  assert.equal(r.link, '/candidates'); assert.match(r.text, /"Erase personal data"/);
  for (const said of ['Remove Avery from the team', 'Delete Neha Gupta']) {
    r = await ask(w.jordan, said);
    assert.equal(r.link, undefined); assert.match(r.text, /organization admin does this/);
  }
  for (const c of [w.admin, w.jordan]) {
    r = await ask(c, 'Delete the Data Analyst job');
    assert.deepEqual([r.link, /I do not have steps for that yet\./.test(r.text)], [undefined, true]);
  }
  assert.deepEqual(await counts(), before);
});

// ---- AC-34 and AC-35: the agents ----------------------------------------------------------------------------------------

test('S6.AC-34 a new link goes out by phone only while it is of use and wanted', async () => {
  const [rule] = await inNorth(`SELECT id FROM notification_rules WHERE trigger_event = 'candidate_invite'`);
  is(await w.admin.put(`/notification-rules/${rule.id}`, { email_enabled: true, sms_enabled: false, whatsapp_enabled: false, in_app_enabled: true, fallback_enabled: true }), 200);
  const bounce = async (x: Awaited<ReturnType<typeof invited>>) => {
    const [d] = await inNorth(`UPDATE notification_deliveries SET status = 'bounced', error_detail = 'The mailbox is full' WHERE entity_id = $1 AND trigger_event = 'candidate_invite' AND channel = 'email' RETURNING id`, [x.iv.id]);
    await recoverDelivery(w.north, { delivery_id: d.id, trigger: 'comms.email_bounced', event_id: randomUUID() });
    await drain();
    return {
      byPhone: (await inNorth(`SELECT 1 FROM notification_deliveries WHERE entity_id = $1 AND channel IN ('sms', 'whatsapp')`, [x.iv.id])).length,
      tasks: (await inNorth(`SELECT 1 FROM work_queue_tasks WHERE interview_id = $1 AND category = 'failed_invitation'`, [x.iv.id])).length,
      outcomes: (await inNorth(`SELECT outcome FROM ops_agent_runs WHERE target_entity_id = $1 AND agent_name = 'delivery_recovery'`, [x.iv.id])).map((o) => o.outcome),
    };
  };
  // An ordinary bounce, for comparison.
  assert.deepEqual(await bounce(await invited('+919822200001')), { byPhone: 1, tasks: 0, outcomes: ['auto_fixed'] });

  const begun = await invited('+919822200002');
  await inNorth(`UPDATE interviews SET status = 'scheduled', scheduled_start_at = NOW() - INTERVAL '5 minutes', scheduled_end_at = NOW() + INTERVAL '55 minutes' WHERE id = $1`, [begun.iv.id]);
  assert.deepEqual(await bounce(begun), { byPhone: 0, tasks: 0, outcomes: ['skipped_policy'] });

  const spam = await invited('+919822200003');
  await inNorth(
    `INSERT INTO notification_deliveries (tenant_id, trigger_event, channel, provider, recipient_address, entity_type, entity_id, idempotency_key, subject, status, error_detail, created_at)
     VALUES ($1, 'reminder_1h', 'email', 'aws_ses', $2, 'candidate', $3, $4, 'Earlier', 'bounced', 'The person marked this email as spam', NOW() - INTERVAL '3 days')`, [w.north, spam.email, spam.cand.id, `earlier:${randomUUID()}`]);
  assert.deepEqual(await bounce(spam), { byPhone: 0, tasks: 1, outcomes: ['escalated_to_queue'] });
});

test('S6.AC-35 the daily check goes by the date a file is really due, and by deletions that are not finished', async () => {
  const { cand } = await invited();
  await everywhere(`UPDATE candidate_documents SET expires_at = NOW() + INTERVAL '100 days'`);
  await everywhere(`UPDATE room_media_assets SET retention_until = NOW() + INTERVAL '100 days'`);
  await inNorth('UPDATE tenant_settings SET retention_days = 30');
  const file = async (uploaded: number, due: number) => (await inNorth(
    `INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, s3_bucket, s3_key, mime_type, file_size_bytes, is_primary, created_at, expires_at) VALUES ($1, $2, 'cv.pdf', 'local', $3, 'application/pdf', 10, FALSE, NOW() - $4 * INTERVAL '1 day', NOW() + $5 * INTERVAL '1 day') RETURNING id`, [w.north, cand.id, `cv/${randomUUID()}.pdf`, uploaded, due]))[0].id;
  let day = 0;
  /** What one more day's check finds. */
  const check = async () => {
    await everywhere(`UPDATE ops_agent_runs SET idempotency_key = idempotency_key || $1 WHERE trigger_event = 'retention.overdue'`, [`:day${++day}`]);
    const before = (await runs()).length; await opsSweep(); return (await runs()).slice(before);
  };
  const runs = () => inNorth(`SELECT r.outcome, t.queue_team AS team, t.category, t.id AS task FROM ops_agent_runs r LEFT JOIN work_queue_tasks t ON t.id = r.work_queue_task_id WHERE r.trigger_event = 'retention.overdue' ORDER BY r.completed_at`);

  await file(40, 50);
  assert.deepEqual(await check(), []);
  const late = await file(10, -2), [found, ...more] = await check();
  assert.deepEqual([more.length, found.outcome, found.team, found.category], [0, 'escalated_to_queue', 'org_admin', 'system_issue']);

  await inNorth('DELETE FROM candidate_documents WHERE id = $1', [late]);
  const job = async (status: string) => (await everywhere(
    `INSERT INTO background_jobs (tenant_id, job_type, payload_json, status, run_after, created_at) VALUES ($1, 'delete_file', $2, $3, NOW() + INTERVAL '1 day', NOW() - INTERVAL '40 days') RETURNING id`, [w.north, JSON.stringify({ key: `cv/${randomUUID()}.pdf` }), status]))[0].id;
  const open = await job('retrying'), finished = await job('completed');
  assert.deepEqual((await check()).map((r) => r.task), [found.task], 'the task for this was still open');
  assert.deepEqual((await everywhere('SELECT id, status FROM background_jobs WHERE id = ANY($1::uuid[])', [[open, finished]])), [{ id: open, status: 'retrying' }]);
  await everywhere('DELETE FROM background_jobs WHERE id = $1', [open]);
});

test('S6.AC-35 an email to the people who run the platform is not sent again', async () => {
  const [job] = await everywhere(`INSERT INTO background_jobs (tenant_id, job_type, payload_json, status, last_error) VALUES ($1, 'email_platform_admin', '{}', 'dead_letter', 'No answer in time') RETURNING id`, [w.north]);
  await everywhere(`INSERT INTO job_dead_letters (original_job_id, tenant_id, job_type, payload_json, error_stack) VALUES ($1, $2, 'email_platform_admin', '{}', 'No answer in time')`, [job.id, w.north]);
  const lines: any[] = [], { error } = console;
  console.error = (...a: unknown[]) => { try { lines.push(JSON.parse(String(a[0]))); } catch { /* not a log line */ } };
  try { await opsSweep(); await opsSweep(); } finally { console.error = error; }
  assert.equal((await everywhere('SELECT status FROM background_jobs WHERE id = $1', [job.id]))[0].status, 'dead_letter');
  assert.deepEqual((await inNorth('SELECT outcome FROM ops_agent_runs WHERE target_entity_id = $1', [job.id])).map((r) => r.outcome), ['skipped_policy']);
  assert.equal((await inNorth(`SELECT 1 FROM work_queue_tasks WHERE title ILIKE '%email platform admin%'`)).length, 0);
  assert.equal(lines.filter((l) => l.event === 'platform_email_failed').length, 1);
});

// ---- AC-36: names ----------------------------------------------------------------------------------------------------------

test('S6.AC-36 the search text loses the name and no other word', async () => {
  const people: [string, string][] = [
    ['Dev Patel', 'Dev Patel, Senior Developer. PATEL, Dev leads DevOps. DevPatel, linkedin.com/in/devpatel and Dev_Patel_CV.pdf. markerone'],
    ['Ram Kumar', 'Ram  Kumar: Programming and frameworks. Kumar Ram. markertwo'],
    ['Bo Li', 'LI, Bo. Bo  Li worked in Bolivia. markerthree'],
    ['R Iyer', 'R Iyer, R packages and statistics in R today. markerfour'],
    ['राम शर्मा', 'राम शर्मा, backend. शर्मा राम. markerfive']];
  const sent: string[] = [], good = { ...providers };
  const ids: string[] = [];
  for (const [i, [full_name, resume_summary]] of people.entries()) ids.push(is(await w.jordan.post('/candidates', { full_name, email: `named${i}@mail.example`, resume_summary }), 201).id);
  providers.bedrock = { ...good.bedrock, embed: async (c) => { sent.push(...c.texts); return good.bedrock.embed!(c); } };
  try {
    await indexSweep();
    const text = (marker: string) => sent.find((t) => t.includes(marker)) ?? assert.fail(`${marker} was not sent`);
    const keeps = (marker: string, words: string[], names: RegExp) => { const t = text(marker); for (const x of words) assert.ok(t.includes(x), `${x} is missing: ${t}`); assert.ok(!names.test(t), t); };
    keeps('markerone', ['Developer', 'DevOps', 'linkedin.com/in/', 'CV.pdf'], /patel|(?<![a-z])dev(?![a-z])/i);
    keeps('markertwo', ['Programming', 'frameworks'], /kumar|(?<![a-z])ram(?![a-z])/i);
    keeps('markerthree', ['Bolivia'], /(?<![a-z])(?:bo|li)(?![a-z])/i);
    keeps('markerfour', ['R packages', 'statistics in R today'], /iyer/i);
    keeps('markerfive', ['backend'], /राम|शर्मा/);

    // An entry from before this rule is built again, once.
    assert.equal(await indexSweep(), 0);
    await inNorth(
      `UPDATE document_embeddings e SET metadata_json = jsonb_set(e.metadata_json, '{stamp}', to_jsonb(md5(concat_ws('|', c.updated_at, NULL, (SELECT primary_model FROM llm_routing_policies WHERE task_type = 'embedding')))))
         FROM candidates c WHERE e.source_type = 'resume' AND e.source_id = c.id AND c.id = $1`, [ids[0]]);
    assert.deepEqual([await indexSweep(), await indexSweep()], [1, 0]);
  } finally { providers.bedrock = good.bedrock; }
});

test('S6.AC-36 a chosen button counts as the name on it', async () => {
  const emails = ['tara.one@mail.example', 'tara.two@mail.example'];
  for (const email of emails) is(await w.jordan.post('/candidates', { full_name: 'Tara Menon', email, resume_summary: 'Tests software' }), 201);
  const sent: string[] = [], good = { ...providers };
  for (const k of Object.keys(good) as (keyof typeof good)[]) providers[k] = { ...good[k], complete: async (c) => { sent.push(JSON.stringify(c)); return good[k].complete(c); } };
  try {
    const say = chat(w.jordan);
    const r = await say('Tell me about Tara Menon');
    assert.deepEqual([r.status, r.options.length], ['needs_details', 2]);
    assert.match((await say(r.options[0].message)).text, /Tara Menon/);
    sent.length = 0;
    await say('Show open jobs');
    assert.ok(sent.length && sent.every((s) => s.includes('Tara Menon')), 'the chat before is passed on');
    // The other button, pressed after its question was answered.
    await say(r.options[1].message);
    for (const s of sent) for (const email of emails) assert.ok(!s.includes(email), s);
  } finally { Object.assign(providers, good); }
});

// ---- AC-37: aiUsage() --------------------------------------------------------------------------------------------------------

test('S6.AC-37 aiUsage() refuses years that cannot be meant, and reads nothing', async () => {
  let reads = 0;
  const real = connectAiUsage(async () => { reads++; return { total_inr: '0.00', unpriced_records: 0, months: [] }; });
  try {
    for (const [from, to] of [['9999-12-01', '9999-12-31'], ['0000-01-01', '0000-01-31'], ['1999-12-31', '2000-01-01'], ['2100-12-31', '2101-01-01']]) {
      await assert.rejects(aiUsage({ tenantId: w.north, from, to }), (e: any) => e.code === 'INC_SYS_001' && /2000/.test(e.message), `${from} to ${to}`);
    }
    assert.equal(reads, 0);
  } finally { connectAiUsage(real); }
  assert.deepEqual((await aiUsage({ tenantId: w.north, from: '2100-12-01', to: '2100-12-31' })).months, [{ month: '2100-12', total_inr: '0.00', kinds: [] }]);
});
