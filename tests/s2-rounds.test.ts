import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { aiInterviews, applicant, approve, book, closeDb, is, JD, job, newJob, ROUND, round, start, type World } from './support.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const TWO = { rounds: [{ ...ROUND, title: 'Screen' }, ROUND] };
const order = async (id: string) => (await job(w.jordan, id)).rounds.map((r: any) => [r.round_order, r.title]);
const swap = async (id: string) => w.jordan.put(`/jobs/${id}/rounds/order`, { ids: (await job(w.jordan, id)).rounds.map((r: any) => r.id).reverse() });

test('S2.AC-3 rounds keep their order once a candidate has moved on or has an interview', async () => {
  const j1 = await newJob(w.jordan, TWO), first = await round(w.jordan, j1.id);
  await approve(w.jordan, first.id);
  is(await book(w.jordan, (await applicant(w.jordan, j1.id)).id, first.id, w.ids.Avery), 201);
  const j2 = await newJob(w.jordan, TWO), a = await applicant(w.jordan, j2.id);
  is(await w.jordan.patch(`/applications/${a.id}`, { stage: 'shortlisted' }), 200);
  for (const j of [j1, j2]) {
    is(await swap(j.id), 409, 'INC_JOB_004');
    assert.deepEqual(await order(j.id), [[1, 'Screen'], [2, 'Panel']]);
  }
});

test('S2.AC-3 closing the gap after a round is removed is not a reorder', async () => {
  const j = await newJob(w.jordan, TWO), [screen, panel] = (await job(w.jordan, j.id)).rounds;
  await approve(w.jordan, panel.id);
  is(await book(w.jordan, (await applicant(w.jordan, j.id)).id, panel.id, w.ids.Avery), 201);
  is(await w.jordan.del(`/rounds/${screen.id}`), 200);
  assert.deepEqual(await order(j.id), [[1, 'Panel']]);
});

test('S2.AC-6 rounds can be swapped while nobody has moved past applied', async () => {
  const j = await newJob(w.jordan, TWO);
  await applicant(w.jordan, j.id);
  is(await swap(j.id), 200);
  assert.deepEqual(await order(j.id), [[1, 'Panel'], [2, 'Screen']]);
});

test('S2.AC-12 only human rounds while AI interviews are off', async () => {
  const sample = is(await w.jordan.get('/jobs?search=Full-Stack'), 200)[0], old = await round(w.jordan, sample.id);
  assert.equal(old.interview_mode, 'ai_voice');
  const ai = { ...ROUND, title: 'AI screening', interview_mode: 'ai_voice' };
  is(await w.jordan.post(`/jobs/${sample.id}/rounds`, ai), 400, 'INC_SYS_001');
  is(await w.jordan.post('/jobs', { title: 'With an AI round', jd_raw_text: JD, rounds: [ai] }), 400, 'INC_SYS_001');
  assert.equal(is(await w.jordan.get('/jobs?search=With an AI round'), 200).length, 0);
  const human = await newJob(w.jordan), panel = await round(w.jordan, human.id);
  for (const interview_mode of ['ai_voice', 'ai_avatar']) is(await w.jordan.patch(`/rounds/${panel.id}`, { interview_mode }), 400, 'INC_SYS_001');
  assert.equal((await round(w.jordan, human.id)).interview_mode, 'human_video');

  // A round that was already AI can be renamed, also by the form that sends every field, and can become human.
  is(await w.jordan.patch(`/rounds/${old.id}`, { title: 'Renamed', interview_mode: 'ai_voice' }), 200);
  is(await w.jordan.patch(`/rounds/${old.id}`, { interview_mode: 'ai_avatar' }), 400, 'INC_SYS_001');
  is(await w.jordan.patch(`/rounds/${old.id}`, { interview_mode: 'human_video' }), 200);
  const now = await round(w.jordan, sample.id);
  assert.deepEqual([now.title, now.interview_mode, now.duration_minutes], ['Renamed', 'human_video', old.duration_minutes]);

  await aiInterviews(w.north, true);
  try { is(await w.jordan.post(`/jobs/${human.id}/rounds`, ai), 201); } finally { await aiInterviews(w.north, false); }
});

test('S2.AC-17 a round with a booked interview can only be renamed', async () => {
  const j = await newJob(w.jordan), r = await round(w.jordan, j.id);
  await approve(w.jordan, r.id);
  is(await book(w.jordan, (await applicant(w.jordan, j.id)).id, r.id, w.ids.Avery), 201);
  const set = async () => { const x = await round(w.jordan, j.id); return [x.title, x.duration_minutes, x.passing_score, x.interviewer_pool, x.interview_mode, x.kit_status]; };

  is(await w.jordan.patch(`/rounds/${r.id}`, { title: 'Panel interview' }), 200);
  assert.deepEqual(await set(), ['Panel interview', 60, 82, 'external', 'human_video', 'approved']);
  is(await w.jordan.patch(`/rounds/${r.id}`, { ...ROUND, title: 'Final panel' }), 200);
  const kept = ['Final panel', 60, 82, 'external', 'human_video', 'approved'];
  assert.deepEqual(await set(), kept);

  for (const change of [{ duration_minutes: 45 }, { passing_score: 70 }, { interview_mode: 'ai_voice' }, { interviewer_pool: 'internal' }, { kit_status: 'draft' }]) {
    is(await w.jordan.patch(`/rounds/${r.id}`, { title: 'Should not be saved', ...change }), 409, 'INC_JOB_006');
    assert.deepEqual(await set(), kept, JSON.stringify(change));
  }
  is(await w.jordan.del(`/rounds/${r.id}`), 409, 'INC_JOB_006');
  assert.deepEqual(await set(), kept);
});
