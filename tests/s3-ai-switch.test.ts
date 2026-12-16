import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { closeDb, file, is, newJob, save, start, type World } from './support.ts';
import { startRouter, type Router } from './support-ai.ts';
import { application, attach, documentsOf, drain, importCsv, line, outbox, person, READING, rows } from './support-s3.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { process.env.AI_CANDIDATES = 'on'; ai.close(); await closeDb(); });

// BR-13: S3 merges before its eval passes, so AI reading and scoring stay off until AI_CANDIDATES is `on`.
test('S3.AC-34 AI reading and scoring stay switched off until the eval passes', async () => {
  process.env.AI_CANDIDATES = 'on';
  ai.use((prompt) => (prompt === 'resume_parse' ? READING : { score: 97, reason: 'Has the must-have skills.' }));
  const jd = 'Build services with Node.js and PostgreSQL for hiring teams.';
  const j1 = await newJob(w.jordan, { title: 'Backend Engineer', jd_raw_text: jd, must_have_skills: ['Node.js'] });
  const j2 = await newJob(w.jordan, { title: 'Platform Engineer', jd_raw_text: jd, must_have_skills: ['Node.js'] });
  const c1 = await person(w.jordan, { skills: ['Node.js'] });
  const onJ2 = await attach(w.jordan, c1.id, j2.id);
  assert.equal(onJ2.ai_match_status, 'pending', 'with the setting on, scoring is asked');

  // The setting goes off before the job runner gets to that request.
  const asked = async () => [await outbox(w.north, 'ai.resume_parse_requested'), await outbox(w.north, 'ai.match_score_requested')];
  const before = await asked();
  delete process.env.AI_CANDIDATES;
  ai.calls.length = 0;

  const up = is(await w.jordan.send(`/candidates/${c1.id}/documents`, file('cv.txt', 'Backend engineer with Node.js and PostgreSQL.')), 201);
  const parse = async () => (await documentsOf(w.north, c1.id)).find((d) => d.id === up.document_id).parse_status;
  assert.equal(await parse(), 'pending');
  const onJ1 = await attach(w.jordan, c1.id, j1.id);
  for (const a of [onJ1, onJ2]) {
    const was = await application(w.north, a.id);
    is(await w.jordan.post(`/applications/${a.id}/score`), 503, 'INC_AI_001');
    assert.deepEqual(await application(w.north, a.id), was, 'Score with AI changes nothing while AI is off');
  }
  is(await w.jordan.post(`/applications/${randomUUID()}/score`), 404, 'INC_CAND_002');
  is(await save(w.jordan, j1.id, { jd_raw_text: `${jd} You will own the hiring APIs.` }), 200);
  is(await importCsv(w.jordan, [line('Full Name', 'Email', 'Skills'), line('Switch Person', 's3.switch@mail.example', 'Node.js, PostgreSQL')].join('\n'), j1.id), 201);
  const [c2] = await rows(w.north, `SELECT a.id FROM applications a JOIN candidates c ON c.id = a.candidate_id WHERE c.email = 's3.switch@mail.example'`);
  await drain();

  for (const [name, id] of [['C1 on J1', onJ1.id], ['C1 on J2', onJ2.id], ['C2 on J1', c2.id]]) {
    const a = await application(w.north, id);
    assert.equal(a.ai_match_status, 'rules', `${name} has the rules score`);
    assert.equal(typeof a.ai_match_score, 'number', `${name} has a score`);
  }
  assert.equal(await parse(), 'pending', 'the resume is not read while AI is off');
  assert.deepEqual(await asked(), before, 'no reading or scoring was asked after the setting went off');
  assert.deepEqual(ai.calls.map((x) => x.prompt), [], 'the router had no request after the setting went off');
});
