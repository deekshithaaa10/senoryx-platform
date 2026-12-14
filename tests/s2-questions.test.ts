import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, is, newJob, round, start, withTenant, type World } from './support.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const Q1 = { question_type: 'technical', difficulty: 'hard', skill_tags: ['Node.js'], question_text: 'Original wording?', sample_answer: 'The original answer.', scoring_rubric: 'Two points for naming a trade-off.' };
const inBank = (tenant: string, id: string) => withTenant(tenant, (tx) => tx.one('SELECT * FROM question_bank WHERE id = $1', [id]));

test('S2.AC-2 editing a bank question leaves copies in rounds alone, and changes only what was sent', async () => {
  const q = is(await w.jordan.post('/question-bank', Q1), 201), j = await newJob(w.jordan), r = await round(w.jordan, j.id);
  is(await w.jordan.post(`/rounds/${r.id}/questions`, { bank_ids: [q.id] }), 201);
  is(await w.jordan.patch(`/question-bank/${q.id}`, { question_text: 'Changed wording?' }), 200);
  const [copy] = (await round(w.jordan, j.id)).questions;
  assert.deepEqual([copy.source_bank_id, copy.question_text, copy.sample_answer], [q.id, 'Original wording?', 'The original answer.']);
  const now = is(await w.jordan.get('/question-bank'), 200).find((x: any) => x.id === q.id);
  assert.deepEqual([now.question_text, now.question_type, now.difficulty, now.skill_tags, now.sample_answer, now.scoring_rubric],
    ['Changed wording?', 'technical', 'hard', ['Node.js'], 'The original answer.', 'Two points for naming a trade-off.']);
});

test('S2.AC-5 a company sees its own and the platform questions, and changes only its own', async () => {
  const theirs = is(await w.farah.post('/question-bank', { ...Q1, question_text: 'Meridian only?' }), 201);
  const mine = is(await w.jordan.post('/question-bank', { ...Q1, question_text: 'Northstar only?', scope: 'platform_standard', tenant_id: null }), 201);
  assert.deepEqual([mine.tenant_id, mine.scope], [w.north, 'tenant_custom']);
  const list = is(await w.jordan.get('/question-bank'), 200), shared = list.find((q: any) => !q.tenant_id);
  assert.ok(shared, 'the platform questions are listed');
  assert.ok(list.some((q: any) => q.id === mine.id));
  assert.ok(list.every((q: any) => !q.tenant_id || q.tenant_id === w.north));

  for (const [tenant, q] of [[w.meridian, theirs], [w.north, shared]] as const) {
    const before = await inBank(tenant, q.id);
    is(await w.jordan.patch(`/question-bank/${q.id}`, { question_text: 'Taken over?' }), 404);
    assert.deepEqual(await inBank(tenant, q.id), before);
  }
  // The database refuses too, even if the code forgets.
  const add = (tenant: string | null, scope: string) => withTenant(w.north, (tx) => tx.q(`INSERT INTO question_bank (tenant_id, scope, question_type, question_text, sample_answer) VALUES ($1,$2,'technical','Sneaked in?','No.')`, [tenant, scope]));
  for (const [tenant, scope] of [[w.north, 'platform_standard'], [null, 'platform_standard'], [null, 'tenant_custom'], [w.meridian, 'tenant_custom']] as const) {
    await assert.rejects(add(tenant, scope), `${tenant ?? 'no tenant'} with ${scope}`);
  }
});
