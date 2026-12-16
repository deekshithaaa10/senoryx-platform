import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { applicant, approve, book, closeDb, history, is, job, newJob, round, save, start, withTenant, type World } from './support.ts';
import { DEADLINE, hurried, noRouter, startRouter, suggestion, type Router } from './support-ai.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { ai.close(); await closeDb(); });

const generate = (roundId: string) => w.jordan.post(`/rounds/${roundId}/generate-questions`);
/** An open job with one empty Human 1:1 round: 60 minutes, pass mark 82, external. */
async function empty(extra: object = {}) { const j = await newJob(w.jordan, extra); return { j, r: await round(w.jordan, j.id) }; }

test('S2.AC-11 an AI question counts only after a person accepts it, and interviewers never see the others', async () => {
  const { j, r } = await empty();
  ai.use(() => suggestion(3));
  is(await generate(r.id), 201);
  const [one, two, three] = (await round(w.jordan, j.id)).questions;
  assert.deepEqual([one, two, three].map((q) => [q.source_origin, q.review_status, q.question_text]), [1, 2, 3].map((n) => ['ai_generated', 'suggested', `Suggested question ${n}?`]));
  is(await w.jordan.patch(`/questions/${one.id}`, { review_status: 'accepted' }), 200);
  is(await w.jordan.patch(`/questions/${two.id}`, { question_text: 'Edited by Jordan?', review_status: 'accepted' }), 200);
  is(await w.jordan.del(`/questions/${three.id}`), 200);
  const kept = (await round(w.jordan, j.id)).questions;
  assert.deepEqual(kept.map((q: any) => [q.question_text, q.sample_answer, q.scoring_rubric, q.question_type, q.review_status, q.source_origin]), [
    ['Suggested question 1?', 'A good answer to question 1.', 'One point for naming trade-off 1.', 'technical', 'accepted', 'ai_generated'],
    ['Edited by Jordan?', 'A good answer to question 2.', 'One point for naming trade-off 2.', 'technical', 'accepted', 'ai_generated'],
  ]);

  is(await w.jordan.patch(`/rounds/${r.id}`, { kit_status: 'approved' }), 200);
  const iv = is(await book(w.jordan, (await applicant(w.jordan, j.id)).id, r.id, w.ids.Avery), 201);
  const seen = async () => is(await w.avery.get(`/interviews/${iv.id}`), 200).questions.map((q: any) => q.question_text);
  assert.deepEqual(await seen(), ['Suggested question 1?', 'Edited by Jordan?']);

  is(await w.jordan.post(`/interviews/${iv.id}/cancel`, {}), 200);
  is(await w.jordan.patch(`/rounds/${r.id}`, { kit_status: 'draft' }), 200);
  is(await generate(r.id), 201);
  assert.equal((await round(w.jordan, j.id)).questions.filter((q: any) => q.review_status === 'suggested').length, 3);
  assert.deepEqual(await seen(), ['Suggested question 1?', 'Edited by Jordan?']);
});

test('S2.AC-13 unusable answers are asked for once more, then nothing is saved', async () => {
  const { j, r } = await empty();
  for (const question_text of ['First kept question?', 'Second kept question?']) is(await w.jordan.post(`/rounds/${r.id}/questions`, { question_text }), 201);
  const before = await job(w.jordan, j.id);
  for (const bad of ['not json', { questions: [], suggested_passing_score: 65, suggested_passing_reason: 'No questions.' }, { questions: [{ question_text: 'No sample answer?' }], suggested_passing_score: 65, suggested_passing_reason: 'Half a question.' }]) {
    ai.use(() => bad);
    is(await generate(r.id), 503, 'INC_AI_001');
    assert.equal(ai.calls.length, 2);
    assert.deepEqual(await job(w.jordan, j.id), before);
  }
  assert.equal(DEADLINE, 25_000);
  is(await hurried(ai, suggestion(), () => generate(r.id)), 503, 'INC_AI_001');
  assert.deepEqual(await job(w.jordan, j.id), before, 'an answer that arrives later is not saved');
  // One bad answer is not the end: the second try counts.
  ai.use((_p, _v, call) => (call === 1 ? 'not json' : suggestion()));
  is(await generate(r.id), 201);
  assert.equal(ai.calls.length, 2);
  assert.equal((await round(w.jordan, j.id)).questions.length, 3);
});

test('S2.AC-16 a suggested pass mark is saved only when a person accepts it', async () => {
  const reason = 'The role needs solid, not expert, SQL.', { j, r } = await empty({ rounds: [{ title: 'Panel', interview_mode: 'human_video', passing_score: 70 }] });
  ai.use(() => suggestion(2));
  const out = is(await generate(r.id), 201);
  assert.deepEqual([out.questions.length, out.suggested_passing_score, out.suggested_passing_reason], [2, 65, reason]);
  assert.deepEqual([ai.calls.length, ai.calls[0].prompt], [1, 'question_gen']);
  const { job_title, jd_text, skills, round_title, round_format, round_minutes } = ai.calls[0].variables;
  assert.deepEqual([job_title, jd_text, skills, round_title, round_format, round_minutes], [j.title, j.jd_raw_text, j.must_have_skills.join(', '), 'Panel', 'human_video', '45']);
  const set = async () => { const x = await round(w.jordan, j.id); return [x.passing_score, x.suggested_passing_score, x.suggested_passing_reason]; };
  assert.deepEqual(await set(), [70, 65, reason]);

  is(await w.jordan.patch(`/rounds/${r.id}`, { passing_score: 65 }), 200);
  assert.deepEqual(await set(), [65, null, null]);
  const log = (await history(w.north, 'job', j.id)).at(-1)!;
  assert.deepEqual([log.before_json.passing_score, log.after_json.passing_score, log.after_json.suggested_passing_reason], [70, 65, reason]);
  is(await w.jordan.patch(`/rounds/${r.id}`, { passing_score: 120 }), 400, 'INC_SYS_001');

  for (const score of [120, -1, 64.5]) {
    ai.use(() => suggestion(2, score));
    is(await generate(r.id), 503, 'INC_AI_001');
    assert.equal(ai.calls.length, 2);
  }
  assert.deepEqual(await set(), [65, null, null]);
  assert.equal((await round(w.jordan, j.id)).questions.length, 2);
});

test('S2.AC-19 a round is approved with accepted questions only, and is then fixed until taken back', async () => {
  const { j, r } = await empty(), a = await applicant(w.jordan, j.id);
  const approveIt = () => w.jordan.patch(`/rounds/${r.id}`, { kit_status: 'approved' }), bookIt = () => book(w.jordan, a.id, r.id, w.ids.Avery);
  is(await approveIt(), 409, 'INC_JOB_003');
  is(await w.jordan.post(`/rounds/${r.id}/questions`, { question_text: 'Written by hand?' }), 201);
  ai.use(() => suggestion(1));
  is(await generate(r.id), 201);
  is(await w.jordan.patch(`/rounds/${r.id}`, { kit_status: 'in_review' }), 200);
  is(await bookIt(), 409, 'INC_JOB_003');
  is(await approveIt(), 409, 'INC_JOB_003');
  const [mine, waiting] = (await round(w.jordan, j.id)).questions;
  assert.deepEqual([mine.review_status, waiting.review_status], ['accepted', 'suggested']);
  is(await w.jordan.del(`/questions/${waiting.id}`), 200);
  is(await approveIt(), 200);
  const now = await round(w.jordan, j.id);
  assert.deepEqual([now.kit_status, now.duration_minutes, now.passing_score, now.interviewer_pool], ['approved', 60, 82, 'external']);

  ai.use(() => suggestion(1));
  for (const r2 of [await w.jordan.post(`/rounds/${r.id}/questions`, { question_text: 'One more question?' }), await generate(r.id), await w.jordan.patch(`/questions/${mine.id}`, { question_text: 'Changed wording?' }), await w.jordan.del(`/questions/${mine.id}`)]) is(r2, 409, 'INC_JOB_003');
  assert.equal(ai.calls.length, 0);
  assert.deepEqual(await round(w.jordan, j.id), now);
  is(await w.jordan.patch(`/rounds/${r.id}`, { kit_status: 'draft' }), 200);
  is(await approveIt(), 200);
  is(await bookIt(), 201);
});

test('S2.AC-19 a suggestion alone is not enough to approve a round', async () => {
  const { r } = await empty();
  ai.use(() => suggestion(1));
  is(await generate(r.id), 201);
  is(await w.jordan.patch(`/rounds/${r.id}`, { kit_status: 'approved' }), 409, 'INC_JOB_003');
});

test('S2.AC-20 generating questions needs a connected router', async () => {
  const { j, r } = await empty(), before = await job(w.jordan, j.id);
  noRouter();
  is(await generate(r.id), 503, 'INC_AI_001');
  assert.deepEqual(await job(w.jordan, j.id), before);
});

test('S2.AC-21 questions are not saved into a round approved, or a job closed, while the AI was working', async () => {
  for (const [meanwhile, code] of [[async (_j: any, r: any) => w.priya.patch(`/rounds/${r.id}`, { kit_status: 'approved' }), 'INC_JOB_003'], [async (j: any) => save(w.priya, j.id, { status: 'closed' }), 'INC_JOB_007']] as const) {
    const { j, r } = await empty();
    is(await w.jordan.post(`/rounds/${r.id}/questions`, { question_text: 'The accepted question?' }), 201);
    ai.use(async () => { is(await meanwhile(j, r), 200); return suggestion(2); });
    is(await generate(r.id), 409, code);
    assert.equal(ai.calls.length, 1);
    const now = await round(w.jordan, j.id);
    assert.deepEqual([now.questions.map((q: any) => q.question_text), now.passing_score, now.suggested_passing_score], [['The accepted question?'], 82, null]);
  }
});
