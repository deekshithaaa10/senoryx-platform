// Spec S6: cases that the check of the review fixes found on 22 December 2026 (AC-30, AC-31, AC-32, AC-35, AC-36). Runs the
// real app. Only the AI companies and the message providers are stand-ins.
process.env.WEB_ORIGIN = 'http://localhost:3000';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { Client, approve, closeDb, is, newJob, start, withSystem, withTenant } from './support.ts';

const { relayOutbox, runJobs } = await import('../services/workers/index.ts');
const { opsSweep } = await import('../services/intelligent/ops-agents-service.ts');
const { providers } = await import('../services/intelligent/providers.ts');
const { indexSweep } = await import('../services/intelligent/search-index.ts');
const { readDay, readPeriod, readWeekdays } = await import('../services/intelligent/spoken-time.ts');
const { wasLost, whatHappened, lineAfter, openLine } = await import('../apps/web/lib/copilot-lost.ts');

let w: Awaited<ReturnType<typeof start>>;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p));
const inNorth = (sql: string, p: unknown[] = []) => withTenant(w.north, (tx) => tx.q(sql, p));
const drain = async () => { for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); } };
function chat(c: Client) {
  let session_id: string | undefined;
  return async (message: string) => { const r = is(await c.post('/copilot/execute', { message, session_id }), 200); session_id = r.session_id; return r; };
}

before(async () => {
  w = await start();
  await everywhere(`UPDATE interviews SET status = 'cancelled'`);
  await drain();
  await indexSweep();
});
after(closeDb);

// ---- AC-30 -------------------------------------------------------------------------------------------------------------

test('S6.AC-30 words that mean something to JavaScript are no days', () => {
  for (const word of ['constructor', 'toString', '__proto__']) assert.deepEqual([readDay(word), readDay(word, new Date(), true), readWeekdays(word), readPeriod(word)], [null, null, null, null], word);
});

test('S6.AC-30 an interview is only the one talked about when the day fits', async () => {
  const job = await newJob(w.jordan, { title: 'Harbour pilot' }), round = is(await w.jordan.get(`/jobs/${job.id}`), 200).rounds[0];
  await approve(w.jordan, round.id);
  /** Ten in the morning in India, some days from now. */
  const at = (days: number) => `${new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10)}T10:00:00+05:30`;
  const weekday = (days: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'Asia/Kolkata' }).format(new Date(at(days)));
  const book = async (full_name: string, email: string, days: number) => {
    const cand = is(await w.jordan.post('/candidates', { full_name, email, job_id: job.id, resume_summary: 'Sails' }), 201);
    const application = is(await w.jordan.get(`/candidates/${cand.id}`), 200).applications[0];
    return is(await w.jordan.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: w.ids.Avery, starts_at: at(days) }), 201).id;
  };
  await book('Ila Bose', 'ila@mail.example', 2); await book('Omar Shah', 'omar@mail.example', 4);
  const about = async () => { const say = chat(w.jordan); const r = await say('Cancel the interview with Ila Bose'); assert.equal(r.status, 'needs_confirmation', r.text); await say('no'); return say; };

  assert.match((await (await about())('Cancel the interview')).text, /Ila Bose/);
  assert.match((await (await about())(`Cancel the interview on ${weekday(2)}`)).text, /Ila Bose/);
  let r = await (await about())(`Cancel the interview on ${weekday(4)}`);
  assert.ok(!/Ila/.test(r.text), r.text);
  assert.ok(/Omar Shah/.test(r.text) || (r.status === 'needs_details' && r.options.every((o: any) => o.label.startsWith('Omar'))), r.text);
  r = await (await about())(`Cancel the interview on ${weekday(5)}`);
  assert.equal(r.status, 'needs_details', r.text);
});

// ---- AC-31 -------------------------------------------------------------------------------------------------------------

test('S6.AC-31 pointing words name no task any more once a list was shown', async () => {
  await inNorth(`UPDATE work_queue_tasks SET status = 'completed' WHERE status IN ('open', 'claimed')`);
  const add = async (title: string) => is(await w.jordan.post('/work-queue', { title, team: 'shared' }), 201).id as string;
  const statusOf = async (title: string) => (await inNorth('SELECT status FROM work_queue_tasks WHERE title = $1', [title]))[0].status;
  for (const title of ['Sweep the hall', 'Paint the door']) is(await w.jordan.post(`/work-queue/${await add(title)}/claim`), 200);
  await add('Fix the ferry bell');

  for (const words of ['Mark it as done', 'Mark that as done', 'Mark the task as done', 'Release it', 'Hand it to Priya']) {
    await inNorth(`UPDATE work_queue_tasks SET status = 'open', claimed_by_user_id = NULL, claimed_at = NULL WHERE title = 'Fix the ferry bell'`);
    const say = chat(w.jordan);
    assert.match((await say('Take the ferry bell task')).text, /now yours/);
    await say('Show my tasks');
    const r = await say(words);
    assert.deepEqual([r.status, r.options?.length], ['needs_details', 3], `${words}: ${r.text}`);
    assert.equal(await statusOf('Fix the ferry bell'), 'claimed', words);
  }
  // Without a list in between, it is the task of this chat.
  const say = chat(w.jordan);
  await inNorth(`UPDATE work_queue_tasks SET status = 'open', claimed_by_user_id = NULL, claimed_at = NULL WHERE title = 'Fix the ferry bell'`);
  await say('Take the ferry bell task');
  assert.equal((await say('Mark it as done')).text, 'Marked "Fix the ferry bell" as done.');
});

// ---- AC-32 -------------------------------------------------------------------------------------------------------------

const row = (id: string, message: string, status: string, text = `${status} ${id}`) => ({ id, message, text, status });
const noWait = async () => {};
/** Gives each answer once, and the last one from then on. */
const replies = (...answers: object[][]) => { let i = 0; return async () => ({ actions: answers[Math.min(i++, answers.length - 1)] as any[] }); };

test('S6.AC-32 a request from before is not taken for the one that was lost', async () => {
  const old = (status: string) => row('old', 'Cancel the interview', status), fresh = row('new', 'Mark the parking task as done', 'succeeded');
  for (const status of ['expired', 'cancelled', 'succeeded']) {
    const sought = { id: 'old', message: fresh.message, known: ['old'] };
    assert.equal((await whatHappened(sought, replies([old(status)], [old(status), fresh]), noWait)).id, 'new', status);
    assert.equal((await whatHappened(sought, replies([old(status)]), noWait)).status, 'unknown', status);
  }
  // A typed answer does belong to it.
  for (const message of ['yes', 'No thanks', 'cancel that']) assert.equal((await whatHappened({ id: 'old', message, known: ['old'] }, replies([old('cancelled')]), noWait)).id, 'old', message);
  // What was still waiting at one look says nothing when the chat cannot be loaded after that.
  let tries = 0;
  const once = async () => { if (tries++) throw new Error('offline'); return { actions: [old('needs_confirmation')] as any[] }; };
  assert.equal((await whatHappened({ id: 'old', message: 'Show my tasks', known: ['old'] }, once, noWait)).status, 'unknown');

  // Both sides know the same words for yes and no.
  const wordsIn = (file: string) => [...readFileSync(file, 'utf8').matchAll(/^const (YES|NO) = (.*);\r?$/gm)].map((m) => `${m[1]} ${m[2]}`);
  assert.equal(wordsIn('apps/web/lib/copilot-lost.ts').length, 2);
  assert.deepEqual(wordsIn('apps/web/lib/copilot-lost.ts'), wordsIn('services/intelligent/copilot-agent-service.ts'));
});

test('S6.AC-32 a request that failed is known by its id, so the same words can be sent again', async () => {
  const good = { ...providers };
  for (const k of Object.keys(good) as (keyof typeof good)[]) providers[k] = { ...good[k], complete: async () => { throw new Error('down'); } };
  try {
    // Not a question that the plain rules know, because those get an answer without AI (EC-19).
    const r = await w.priya.post('/copilot/execute', { message: 'Explain to me in your own words how our hiring feels' });
    assert.equal(r.status, 503, JSON.stringify(r.body));
    const { actions } = is(await w.priya.get('/copilot/history'), 200);
    assert.equal(r.body.error.details?.action_id, actions.at(-1).id);
  } finally {
    Object.assign(providers, good);
    await everywhere('DELETE FROM ai_circuits');
  }
});

test('S6.AC-32 a company without an AI model is told so at once', () => {
  assert.deepEqual([wasLost({ status: 409, code: 'INC_AI_005' }), wasLost({ status: 409, code: 'INC_SYS_001' })], [false, true]);
});

test('S6.AC-32 a chat that does not load does not keep the panel waiting', async () => {
  const waits: number[] = [], from = Date.now();
  const r = await whatHappened({ id: 'a', known: ['a'] }, () => new Promise(() => {}), async (ms) => { waits.push(ms); });
  assert.equal(r.status, 'unknown');
  // The time that a try took is not waited for again, so all of it still ends about 15 seconds after the answer was lost.
  assert.ok(waits.reduce((a, b) => a + b, 0) + Date.now() - from < 18_500, `${waits} and ${Date.now() - from} ms`);
});

test('S6.AC-32 the panel says what became of a message that was lost', () => {
  const found = (id: string | undefined, status: string) => ({ id, status, text: 'As saved.' });
  assert.deepEqual(lineAfter(found('new', 'succeeded'), 'old'), found('new', 'succeeded'));
  assert.deepEqual(lineAfter(found(undefined, 'unknown'), 'old').status, 'unknown');
  const still = lineAfter(found('old', 'needs_confirmation'), 'old'), late = lineAfter(found('old', 'expired'), 'old'), done = lineAfter(found('old', 'succeeded'), 'old');
  assert.deepEqual([still.id, still.status, late.id, late.status, done.id, done.status, done.text], [undefined, 'not_done', undefined, 'not_done', undefined, 'succeeded', 'As saved.']);
  assert.match(still.text, /still waits for your answer/); assert.match(late.text, /more than 15 minutes ago, so nothing was done/);
});

test('S6.AC-32 a typed yes to a question that is too old is told so', async () => {
  const lines = [{ id: 'a', status: 'expired' }, { id: 'b', status: 'succeeded' }, { id: 'b-me' }];
  assert.deepEqual([openLine(lines), openLine([...lines, { id: 'c', status: 'needs_confirmation' }]), openLine(lines.slice(1))], ['a', 'c', undefined]);
  const line = lineAfter(await whatHappened({ id: 'a', message: 'yes', known: ['a', 'b'] }, replies([row('a', 'Cancel the interview', 'expired')]), noWait), 'a');
  assert.deepEqual([line.status, /more than 15 minutes ago, so nothing was done/.test(line.text)], ['not_done', true]);
});

test('S6.AC-32 slow answers do not make the check longer', async () => {
  const waits: number[] = [], slow = () => new Promise<{ actions: any[] }>((r) => { setTimeout(() => r({ actions: [] }), 600); });
  await whatHappened({ id: 'a', known: ['a'] }, slow, async (ms) => { waits.push(ms); });
  assert.ok(waits.length === 5 && waits.reduce((a, b) => a + b, 0) <= 13_000, String(waits));
});

// ---- AC-35 -------------------------------------------------------------------------------------------------------------

test('S6.AC-35 a deletion that was never handed over counts as not finished', async () => {
  await everywhere(`UPDATE candidate_documents SET expires_at = NOW() + INTERVAL '100 days'`);
  await everywhere(`UPDATE room_media_assets SET retention_until = NOW() + INTERVAL '100 days'`);
  await everywhere(`DELETE FROM background_jobs WHERE job_type = 'delete_file'`);
  const found = async () => (await inNorth(`SELECT 1 FROM ops_agent_runs WHERE trigger_event = 'retention.overdue'`)).length;
  const ask = (hours: number) => everywhere(
    `INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_name, payload_json, created_at) VALUES ($1, 'file', $2, 'files.delete_requested', $3, NOW() - $4 * INTERVAL '1 hour') RETURNING id`, [w.north, randomUUID(), JSON.stringify({ key: `cv/${randomUUID()}.pdf` }), hours]);
  await opsSweep(); assert.equal(await found(), 0);
  await ask(2); await opsSweep(); assert.equal(await found(), 0);
  await ask(30); await opsSweep(); assert.equal(await found(), 1);
  await everywhere(`DELETE FROM outbox_events WHERE event_name = 'files.delete_requested'`);

  // A resume without a date of its own goes by the retention period.
  await everywhere(`DELETE FROM ops_agent_runs WHERE trigger_event = 'retention.overdue'`);
  await inNorth('UPDATE tenant_settings SET retention_days = 30');
  const cand = is(await w.jordan.post('/candidates', { full_name: 'Uma Das', email: 'uma@mail.example' }), 201);
  const add = (days: number) => inNorth(
    `INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, s3_bucket, s3_key, mime_type, file_size_bytes, is_primary, created_at, expires_at) VALUES ($1, $2, 'cv.pdf', 'local', $3, 'application/pdf', 10, FALSE, NOW() - $4 * INTERVAL '1 day', NULL)`, [w.north, cand.id, `cv/${randomUUID()}.pdf`, days]);
  await add(30); await opsSweep(); assert.equal(await found(), 0);
  await add(32); await opsSweep(); assert.equal(await found(), 1);
});

// ---- AC-36 -------------------------------------------------------------------------------------------------------------

/** What is sent to the search model for these people. */
async function sentFor(people: [string, string][]) {
  const ids: string[] = [], good = providers.bedrock, sent: string[] = [];
  for (const [full_name, text] of people) {
    const { id } = is(await w.jordan.post('/candidates', { full_name, email: `${randomUUID()}@mail.example`, resume_summary: 'x' }), 201);
    ids.push(id); await inNorth('UPDATE candidates SET resume_summary = $2 WHERE id = $1', [id, text]);
  }
  providers.bedrock = { ...good, embed: async (c) => { sent.push(...c.texts); return good.embed!(c); } };
  const from = Date.now();
  try { await indexSweep(); } finally { providers.bedrock = good; }
  return { sent, ms: Date.now() - from };
}

test('S6.AC-36 a word that begins like the name stays whole', async () => {
  const people: [string, string, string[], RegExp][] = [
    ['Dev Patel', 'Backend Dev - DevOps, AWS. Dev-PatelCV.pdf and mydevpatel99. marka', ['Backend', 'DevOps', 'AWS', 'CV.pdf', '99'], /patel|(?<![a-z])dev(?![a-z])/i],
    ['Man Singh', 'Leads human management. Man Singh. markb', ['human management'], /singh|(?<![a-z])man(?![a-z])/i],
    ['Ram Kumar', 'A program ramp-up. markc', ['program ramp-up'], /kumar/i],
    ['श्री राम', 'श्री राम श्रीनगर markd', ['श्रीनगर'], /राम/],
    ["Maria D'Souza", 'Maria D’Souza, D\'Souza and DSouza. marke', [], /souza|maria/i],
    ['Dev Patel', 'Patel_Developer_CV.pdf and Patel-Dev-Notes. markj', ['Developer_CV.pdf', 'Notes'], /patel/i],
    ['Raj Kumar', 'Kumar-Rajasthan.pdf and github.com/raj-kumar. markk', ['Rajasthan.pdf', 'github.com'], /kumar/i],
    ['C Kumar', 'C Kumar C++ Developer, C Kumar C# and C/C++, Kumar C. markl', ['C++ Developer', 'C#', 'C/C++'], /kumar/i],
    ['Dev K Patel', 'Patel K8s, Dev K. Patel. markm', ['K8s'], /patel|K\./i],
    ['Ana Roy', 'Write to ana.roy@royconsulting.example or josé@mail.example. markn', ['Write to'], /@|consulting|jos/i],
    ['A.P.J. Abdul Kalam', 'A.P.J. Abdul Kalam leads. A P J Abdul Kalam. markf', ['leads'], /abdul|kalam|A\.P|P\.J|P J/],
  ];
  const { sent } = await sentFor(people.map(([name, text]) => [name, text]));
  for (const [name, text, keeps, gone] of people) {
    const mark = text.split(' ').at(-1)!, t = sent.find((s) => s.includes(mark)) ?? assert.fail(`${mark} was not sent`);
    for (const x of keeps) assert.ok(t.includes(x), `${name}: ${x} is missing from ${t}`);
    assert.ok(!gone.test(t), `${name}: ${t}`);
  }
});

test('S6.AC-36 no text keeps the search from being built', async () => {
  const { sent, ms } = await sentFor([['A Aa', `markg ${'a'.repeat(38)}b`], ['A Bo', `markh ${'a '.repeat(50_000)}`], ['Lee Dot', `marki ${'.'.repeat(50_000)}`]]);
  for (const mark of ['markg', 'markh', 'marki']) assert.ok(sent.some((s) => s.includes(mark)), mark);
  assert.ok(ms < 5000, `${ms} ms`);
});
