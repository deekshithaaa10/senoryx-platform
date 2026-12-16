import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readJobDescription } from '../packages/server-kit/matching.ts';
import { closeDb, file, is, job, newJob, round, save, start, type World } from './support.ts';
import { startRouter, suggestion, type Router } from './support-ai.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { process.env.AI_JOBS = 'on'; process.env.AI_CANDIDATES = 'on'; ai.close(); await closeDb(); });

const plain = (x: unknown) => JSON.parse(JSON.stringify(x));

// BR-11: S2's AI merges before its eval passes, so it stays off until AI_JOBS is `on`.
test('S2.AC-22 AI for jobs stays switched off until the eval passes', async () => {
  delete process.env.AI_JOBS;
  delete process.env.AI_CANDIDATES;
  ai.use((prompt) => {
    if (prompt === 'question_gen') return suggestion(2);
    if (prompt === 'jd_enhance') return { description: 'An improved description of this role, written by AI.' };
    return { title: 'Read by AI', must_have_skills: ['Go'], nice_to_have_skills: ['Rust'], experience_min_yrs: 1, experience_max_yrs: 2,
      location: 'Somewhere else', work_mode: 'onsite', ctc_min_inr: 100, ctc_max_inr: 200 };
  });
  assert.deepEqual(is(await w.jordan.get('/hiring-ai'), 200), { jobs: false, candidates: false });

  const jd = 'Senior Backend Engineer\nHyderabad, hybrid. 5 - 8 years. 20-30 LPA.\nMust have: Node.js, PostgreSQL.\nNice to have: Docker';
  const rules = plain(readJobDescription(jd));
  assert.deepEqual(is(await w.jordan.post('/jobs/parse-jd', { text: jd }), 200), { text: jd, ...rules, read_by: 'rules' });

  const draft = is(await w.jordan.post('/jobs', { title: 'Data Engineer', status: 'draft' }), 201);
  is(await w.jordan.send(`/jobs/${draft.id}/documents`, file('jd.txt', jd)), 201);
  const read = await job(w.jordan, draft.id);
  assert.deepEqual([read.jd_raw_text, read.must_have_skills, read.nice_to_have_skills, read.location], [jd, rules.must_have_skills, rules.nice_to_have_skills, rules.location]);

  const open = await newJob(w.jordan);
  const r = await round(w.jordan, open.id);
  is(await w.jordan.post(`/rounds/${r.id}/questions`, { question_text: 'The accepted question?' }), 201);
  const was = await job(w.jordan, open.id);
  is(await w.jordan.post(`/jobs/${open.id}/enhance-description`), 503, 'INC_AI_001');
  is(await w.jordan.post(`/rounds/${r.id}/generate-questions`), 503, 'INC_AI_001');
  assert.deepEqual(await job(w.jordan, open.id), was, 'nothing is saved while AI is off');

  const filled = await newJob(w.jordan);
  is(await save(w.jordan, filled.id, { status: 'filled' }), 200);
  is(await w.jordan.post(`/rounds/${(await round(w.jordan, filled.id)).id}/generate-questions`), 409, 'INC_JOB_007');

  is(await w.avery.get('/hiring-ai'), 403, 'INC_AUTH_002');
  assert.deepEqual(ai.calls.map((x) => x.prompt), [], 'the router had no request');

  process.env.AI_JOBS = 'on';
  process.env.AI_CANDIDATES = 'on';
  assert.deepEqual(is(await w.jordan.get('/hiring-ai'), 200), { jobs: true, candidates: true });
});
