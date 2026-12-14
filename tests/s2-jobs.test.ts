import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { applicant, approve, book, Client, closeDb, documents, events, file, history, is, JD, job, newJob, ROUND, save, start, withTenant, type World } from './support.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const ALL = ['draft', 'open', 'paused', 'filled', 'closed'];
const ALLOWED = ['draft>open', 'open>paused', 'paused>open', 'open>filled', 'draft>closed', 'open>closed', 'paused>closed'];
/** A new job in the given status, reached only by allowed moves. */
async function jobIn(status: string, extra: object = {}) {
  const j = await newJob(w.jordan, { status: status === 'draft' ? 'draft' : 'open', ...extra });
  if (!['draft', 'open'].includes(status)) is(await save(w.jordan, j.id, { status }), 200);
  return job(w.jordan, j.id);
}

test('S2.AC-7 a draft can wait for its description, and a file fills only what is empty', async () => {
  const draft = is(await w.jordan.post('/jobs', { title: 'Data Engineer', status: 'draft', location: 'Pune', experience_min_yrs: 10 }), 201);
  assert.equal(draft.status, 'draft');
  assert.ok(!draft.jd_raw_text);
  is(await save(w.jordan, draft.id, { status: 'open' }), 400, 'INC_SYS_001');
  assert.equal((await job(w.jordan, draft.id)).status, 'draft');

  const text = 'Data Engineer\nHyderabad, remote. 5 - 8 years. 20-30 LPA.\nMust have: Python, Kafka.\nNice to have: Docker';
  const added = is(await w.jordan.send(`/jobs/${draft.id}/documents`, file('jd.txt', text)), 201);
  const j = await job(w.jordan, draft.id);
  assert.deepEqual([added.version, j.version], [draft.version + 1, draft.version + 1], 'the answer carries the new version');
  is(await w.jordan.patch(`/jobs/${draft.id}`, { status: 'open', version: added.version }), 200);

  const open = await job(w.jordan, draft.id);
  assert.deepEqual([open.status, open.jd_raw_text, open.title], ['open', text, 'Data Engineer']);
  assert.deepEqual([open.location, open.experience_min_yrs, open.experience_max_yrs], ['Pune', 10, null], 'what the recruiter typed stays, and half a range is not filled');
  assert.deepEqual([[...open.must_have_skills].sort(), open.nice_to_have_skills, open.work_mode], [['Kafka', 'Python'], ['Docker'], 'remote']);
  assert.deepEqual([open.ctc_min_inr, open.ctc_max_inr], [2_000_000, 3_000_000], 'pay was empty at both ends, so both are filled');
  assert.equal((await events(draft.id, 'job.description_changed')).length, 1);

  // A file attached to a job that has a description changes nothing.
  const again = is(await w.jordan.send(`/jobs/${draft.id}/documents`, file('other.txt', 'Designer in Chennai. Must have: Figma and user research.')), 201);
  assert.equal(again.version, open.version);
  const { documents: files, ...same } = await job(w.jordan, draft.id), { documents: _, ...was } = open;
  assert.deepEqual(same, was);
  assert.equal(files.length, 2);
});

test('S2.AC-8 only recruiters and admins of the company reach its jobs', async () => {
  const j = await newJob(w.jordan), r = (await job(w.jordan, j.id)).rounds[0];
  await approve(w.jordan, r.id);
  const a = await applicant(w.jordan, j.id), iv = is(await book(w.jordan, a.id, r.id, w.ids.Avery), 201);
  is(await w.avery.patch(`/jobs/${j.id}`, { title: 'Changed', version: j.version }), 403, 'INC_AUTH_002');

  // A candidate who opened their private link and typed the code holds a candidate pass.
  const { relayOutbox, runJobs } = await import('../services/workers/index.ts');
  for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); }
  const mail = await withTenant(w.north, (tx) => tx.one(`SELECT m.body FROM local_messages m JOIN candidates c ON c.email::text = m.recipient WHERE c.id = $1 AND m.channel = 'email' ORDER BY m.created_at DESC LIMIT 1`, [iv.candidate_id]));
  const token = mail!.body.match(/\/i\/([\w-]+)/)[1], guest = new Client();
  is(await guest.post(`/candidate-auth/${token}/verify`, { code: (await guest.post(`/candidate-auth/${token}/send`)).body.devCode }), 200);
  is(await guest.get('/candidate/home'), 200);
  is(await guest.patch(`/jobs/${j.id}`, { title: 'Changed', version: j.version }), 401, 'INC_AUTH_001');

  is(await w.farah.get(`/jobs/${j.id}`), 404, 'INC_JOB_001');
  is(await w.farah.patch(`/jobs/${j.id}`, { title: 'Changed', version: j.version }), 404, 'INC_JOB_001');
  assert.equal((await job(w.jordan, j.id)).title, 'Backend Engineer');
  is(await w.admin.patch(`/jobs/${j.id}`, { title: 'Changed by an admin', version: j.version }), 200);
});

test('S2.AC-14 a job starts as draft or open', async () => {
  const bare = is(await w.jordan.post('/jobs', { title: 'No description yet' }), 201);
  assert.equal(bare.status, 'draft');
  assert.equal(is(await w.jordan.post('/jobs', { title: 'With a description', jd_raw_text: JD }), 201).status, 'open');
  for (const status of ['paused', 'filled', 'closed']) is(await w.jordan.post('/jobs', { title: 'Wrong start', jd_raw_text: JD, status }), 400, 'INC_SYS_001');
  is(await w.jordan.post('/jobs', { title: 'Open with nothing to read', status: 'open' }), 400, 'INC_SYS_001');
  // A draft nobody finished can still be closed.
  is(await save(w.jordan, bare.id, { status: 'closed' }), 200);
  assert.equal((await job(w.jordan, bare.id)).status, 'closed');
});

test('S2.AC-14 the seven allowed moves are saved, logged and announced', async () => {
  for (const move of ALLOWED) {
    const [from, to] = move.split('>'), j = await jobIn(from), before = (await events(j.id, 'job.status_changed')).length;
    assert.equal(is(await save(w.jordan, j.id, { status: to }), 200).status, to, move);
    const log = (await history(w.north, 'job', j.id)).at(-1)!;
    assert.deepEqual([log.actor_name, log.before_json.status, log.after_json.status], ['Jordan Lee', from, to], move);
    const told = await events(j.id, 'job.status_changed');
    assert.equal(told.length, before + 1, move);
    assert.deepEqual(told.at(-1), { tenant_id: w.north, job_id: j.id, from, to }, move);
  }
});

test('S2.AC-14 the thirteen other moves are refused and change nothing', async () => {
  const refused = ALL.flatMap((from) => ALL.filter((to) => to !== from).map((to) => `${from}>${to}`)).filter((m) => !ALLOWED.includes(m));
  assert.equal(refused.length, 13);
  for (const move of refused) {
    const [from, to] = move.split('>'), j = await jobIn(from), told = (await events(j.id, 'job.status_changed')).length;
    is(await save(w.jordan, j.id, { status: to, title: 'Should not be saved' }), 409, 'INC_JOB_005');
    assert.deepEqual(await job(w.jordan, j.id), j, move);
    assert.equal((await events(j.id, 'job.status_changed')).length, told, move);
  }
});

test('S2.AC-14 sending the current status is not a move', async () => {
  const j = await jobIn('open');
  is(await save(w.jordan, j.id, { status: 'open', title: 'New title' }), 200);
  const now = await job(w.jordan, j.id);
  assert.deepEqual([now.status, now.title], ['open', 'New title']);
  assert.equal((await events(j.id, 'job.status_changed')).length, 0);
});

test('S2.AC-14 filled and closed jobs are read-only', async () => {
  const bank = is(await w.jordan.get('/question-bank'), 200)[0];
  for (const status of ['filled', 'closed']) {
    const open = await newJob(w.jordan, { rounds: [ROUND, { ...ROUND, title: 'Final' }] }), [a, b] = (await job(w.jordan, open.id)).rounds;
    is(await w.jordan.post(`/rounds/${a.id}/questions`, { question_text: 'How does an index work?' }), 201);
    const q = (await job(w.jordan, open.id)).rounds[0].questions[0];
    is(await save(w.jordan, open.id, { status }), 200);
    const before = await job(w.jordan, open.id);
    const tries: [string, Promise<any>][] = [
      ['title', save(w.jordan, open.id, { title: 'Changed' })],
      ['file', w.jordan.send(`/jobs/${open.id}/documents`, file('jd.txt', 'Another description for this job.'))],
      ['add round', w.jordan.post(`/jobs/${open.id}/rounds`, ROUND)],
      ['order', w.jordan.put(`/jobs/${open.id}/rounds/order`, { ids: [b.id, a.id] })],
      ['round title', w.jordan.patch(`/rounds/${a.id}`, { title: 'Changed' })],
      ['approve', w.jordan.patch(`/rounds/${a.id}`, { kit_status: 'approved' })],
      ['remove round', w.jordan.del(`/rounds/${b.id}`)],
      ['write question', w.jordan.post(`/rounds/${a.id}/questions`, { question_text: 'One more question?' })],
      ['bank question', w.jordan.post(`/rounds/${a.id}/questions`, { bank_ids: [bank.id] })],
      ['suggest', w.jordan.post(`/rounds/${a.id}/suggest`)],
      ['generate', w.jordan.post(`/rounds/${a.id}/generate-questions`)],
      ['edit question', w.jordan.patch(`/questions/${q.id}`, { question_text: 'Changed wording?' })],
      ['remove question', w.jordan.del(`/questions/${q.id}`)],
    ];
    for (const [what, r] of tries) { const x = await r; assert.deepEqual([what, x.status, x.body.error?.code], [what, 409, 'INC_JOB_007'], status); }
    assert.deepEqual(await job(w.jordan, open.id), before);
    assert.equal((await documents(w.north, open.id)).length, 0);
  }
});

test('S2.AC-14 hiring someone does not change the job', async () => {
  const j = await jobIn('open', { positions_target: 1 }), a = await applicant(w.jordan, j.id);
  is(await w.jordan.patch(`/applications/${a.id}`, { stage: 'hired' }), 200);
  const now = await job(w.jordan, j.id);
  assert.deepEqual([now.status, now.version], ['open', j.version]);
  assert.equal((await events(j.id, 'job.status_changed')).length, 0);
});

test('S2.AC-18 two people saving the same job: the first wins, the second is told to reload', async () => {
  const j = await jobIn('open');
  for (const title of ['Second version', 'Third version']) is(await save(w.jordan, j.id, { title }), 200);
  assert.equal((await job(w.jordan, j.id)).version, 3);
  const [x, y] = await Promise.all([w.jordan.patch(`/jobs/${j.id}`, { status: 'closed', version: 3 }), w.priya.patch(`/jobs/${j.id}`, { status: 'paused', version: 3 })]);
  const [won, lost] = x.status === 200 ? [x, y] : [y, x];
  is(won, 200); is(lost, 409, 'INC_JOB_008');
  assert.equal(lost.body.error.retryable, true);
  const now = await job(w.jordan, j.id);
  assert.deepEqual([now.version, now.status], [4, x.status === 200 ? 'closed' : 'paused']);
  is(await w.priya.patch(`/jobs/${j.id}`, { title: 'No version' }), 400, 'INC_SYS_001');
  assert.deepEqual(await job(w.jordan, j.id), now);
});
