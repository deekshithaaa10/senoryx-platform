// The other AI tests use a pretend router. This one goes through Akhil's real router and prompts, with the example
// answers it gives in place of an AI company, so a change on either side that breaks the other shows up here.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, is, JD, newJob, round, start, withTenant, type World } from './support.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S2 contracts: our AI calls work with the real router and its prompts', async () => {
  const j = await newJob(w.jordan, { must_have_skills: ['Kafka'] }), r = await round(w.jordan, j.id);
  const made = is(await w.jordan.post(`/rounds/${r.id}/generate-questions`), 201);
  assert.ok(made.questions.length >= 3 && made.questions.every((q: any) => q.review_status === 'suggested'));
  assert.ok(made.questions[0].question_text.includes('Kafka'), 'the skills on the job are used, not only those in its description');
  assert.ok(Number.isInteger(made.suggested_passing_score) && made.suggested_passing_reason);

  const { description } = is(await w.jordan.post(`/jobs/${j.id}/enhance-description`), 200);
  assert.ok(description.startsWith(j.title) && description !== JD);

  const read = is(await w.jordan.post('/jobs/parse-jd', { text: 'Data Engineer\nHyderabad, remote. 5 - 8 years. 4.1-30 LPA.\nMust have: Python, Kafka.' }), 200);
  assert.deepEqual([read.read_by, read.title, read.must_have_skills, read.experience_min_yrs, read.ctc_min_inr], ['ai', 'Data Engineer', ['Python', 'Kafka'], 5, 410_000]);

  const used = await withTenant(w.north, (tx) => tx.q(`SELECT DISTINCT task_type FROM ai_provider_usage_logs ORDER BY 1`));
  assert.deepEqual(used.map((u) => u.task_type), ['jd_enhance', 'jd_parse', 'question_gen'], 'the cost is booked to the company');
});
