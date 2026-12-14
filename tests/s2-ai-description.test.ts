import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, events, file, history, is, job, newJob, save, start, type World } from './support.ts';
import { hurried, noRouter, startRouter, type Router } from './support-ai.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { ai.close(); await closeDb(); });

const D1 = 'We need someone to build services with Node.js and PostgreSQL.', D2 = 'You will build the services our customers use every day, with Node.js and PostgreSQL.';

test('S2.AC-15 an improved description is offered, and saved only by a person', async () => {
  const j = await newJob(w.jordan, { jd_raw_text: D1 }), improve = () => w.jordan.post(`/jobs/${j.id}/enhance-description`);
  const texts = async () => { const x = await job(w.jordan, j.id); return [x.jd_raw_text, x.jd_ai_enhanced_text]; };
  ai.use(() => ({ description: D2 }));
  assert.equal(is(await improve(), 200).description, D2);
  assert.deepEqual([ai.calls.length, ai.calls[0].prompt, ai.calls[0].variables.job_title, ai.calls[0].variables.jd_text], [1, 'jd_enhance', j.title, D1]);
  assert.deepEqual(await texts(), [D1, D2]);
  assert.equal((await job(w.jordan, j.id)).version, j.version, 'nothing a person typed has changed');

  for (const bad of [undefined, '', 'I can\'t help with that.', { description: '' }, { description: 'Too short.' }, { description: 'a'.repeat(30_001) }]) {
    ai.use(() => bad);
    is(await improve(), 503, 'INC_AI_001');
    assert.equal(ai.calls.length, 2);
    assert.deepEqual(await texts(), [D1, D2]);
  }
  is(await hurried(ai, { description: 'An answer that comes far too late to be of any use.' }, improve), 503, 'INC_AI_001');
  assert.deepEqual(await texts(), [D1, D2]);
  noRouter();
  is(await improve(), 503, 'INC_AI_001');

  is(await save(w.jordan, j.id, { jd_raw_text: D2 }), 200);
  assert.equal((await texts())[0], D2);
  assert.equal((await history(w.north, 'job', j.id)).at(-1)!.before_json.jd_raw_text, D1);
  assert.deepEqual(await events(j.id, 'job.description_changed'), [{ tenant_id: w.north, job_id: j.id, version: j.version + 1 }]);

  const draft = is(await w.jordan.post('/jobs', { title: 'Nothing written yet', status: 'draft' }), 201);
  ai.use(() => ({ description: D2 }));
  is(await w.jordan.post(`/jobs/${draft.id}/enhance-description`), 400, 'INC_SYS_001');
  assert.equal(ai.calls.length, 0);
});

const TEXT = 'Data Engineer\nHyderabad, remote. 5 - 8 years. 20-30 LPA.\nMust have: Python, Kafka.\nNice to have: Docker';
const FIELDS = { title: 'Senior Data Engineer', must_have_skills: ['Python', 'Streaming'], nice_to_have_skills: ['Airflow'], experience_min_yrs: 6, experience_max_yrs: 9, location: 'Hyderabad', work_mode: 'remote', ctc_min_inr: 2_500_000, ctc_max_inr: 3_500_000 };
const RULES = { title: 'Data Engineer', must_have_skills: ['Python', 'Kafka'], nice_to_have_skills: ['Docker'], experience_min_yrs: 5, experience_max_yrs: 8, location: 'Hyderabad', work_mode: 'remote', ctc_min_inr: 2_000_000, ctc_max_inr: 3_000_000 };

test('S2.AC-20 a JD is read by AI, or by the rules when AI does not answer', async () => {
  const read = async () => is(await w.jordan.post('/jobs/parse-jd', { text: TEXT }), 200), count = async () => is(await w.jordan.get('/jobs'), 200).length, jobs = await count();
  ai.use(() => FIELDS);
  assert.deepEqual(await read(), { text: TEXT, ...FIELDS, read_by: 'ai' });
  assert.deepEqual([ai.calls.length, ai.calls[0].prompt, ai.calls[0].variables], [1, 'jd_parse', { jd_text: TEXT }]);
  ai.use(() => 'not json');
  assert.deepEqual(await read(), { text: TEXT, ...RULES, read_by: 'rules' });
  assert.equal(ai.calls.length, 2);
  assert.deepEqual(await hurried(ai, FIELDS, read), { text: TEXT, ...RULES, read_by: 'rules' });
  noRouter();
  assert.deepEqual(await read(), { text: TEXT, ...RULES, read_by: 'rules' });
  assert.equal(await count(), jobs, 'nothing is saved');
  is(await w.jordan.send('/jobs/parse-jd', file('empty.txt', 'Page 1')), 400, 'INC_JOB_002');
});

test('S2.AC-21 a description typed while a file is being read is kept', async () => {
  const typed = 'Typed by Priya while the file was still being read.', draft = is(await w.jordan.post('/jobs', { title: 'Data Engineer', status: 'draft' }), 201);
  ai.use(async () => { is(await save(w.priya, draft.id, { jd_raw_text: typed }), 200); return FIELDS; });
  const added = is(await w.jordan.send(`/jobs/${draft.id}/documents`, file('jd.txt', TEXT)), 201);
  const now = await job(w.jordan, draft.id);
  assert.deepEqual([now.jd_raw_text, now.must_have_skills, now.location, now.version, added.version], [typed, [], null, 2, 2]);
  assert.equal(now.documents.length, 1);
});
