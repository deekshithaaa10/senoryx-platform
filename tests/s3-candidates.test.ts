import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, events, history, is, newJob, start, withTenant, type World } from './support.ts';
import { attach, audits, count, outbox, person } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const details = (c: any) => ({ full_name: c.full_name, email: c.email, phone_e164: c.phone_e164, current_location: c.current_location, total_experience_yrs: c.total_experience_yrs, resume_summary: c.resume_summary });
const saved = async (id: string) => details(is(await w.jordan.get(`/candidates/${id}`), 200));

test('S3.AC-1 one profile per person, on as many jobs as they apply to', async () => {
  const j1 = await newJob(w.jordan), j2 = await newJob(w.jordan);
  const maya = is(await w.jordan.post('/candidates', { full_name: 'Maya Rao', email: 'maya@example.in' }), 201);
  assert.equal((await history(w.north, 'candidate', maya.id)).length, 1);
  assert.equal((await events(maya.id, 'candidate.created')).length, 1);

  const before = { people: await count(w.north, 'candidates'), audits: await audits(w.north), created: await outbox(w.north, 'candidate.created') };
  const dupe = is(await w.jordan.post('/candidates', { full_name: 'Maya R', email: 'MAYA@EXAMPLE.IN' }), 409, 'INC_CAND_001');
  assert.deepEqual(dupe.error.details.candidate_ids, [maya.id]);
  assert.deepEqual({ people: await count(w.north, 'candidates'), audits: await audits(w.north), created: await outbox(w.north, 'candidate.created') }, before, 'the refused add writes nothing');

  for (const [i, j] of [j1, j2].entries()) {
    const a = await attach(w.jordan, maya.id, j.id);
    assert.equal(a.candidate_id, maya.id);
    assert.equal((await events(a.id, 'application.created')).length, 1);
    assert.equal((await history(w.north, 'candidate', maya.id)).length, 2 + i, 'one audit row for each attach');
  }
  assert.equal(await count(w.north, 'candidates', `email = 'maya@example.in'`), 1);
});

test('S3.AC-10 cleaned emails and phones find the same person, in this company only', async () => {
  const maya = await person(w.jordan, { full_name: 'Maya Iyer', email: 'maya.iyer@example.in', phone_e164: '+919876543210' });
  const ravi = await person(w.jordan, { full_name: 'Ravi Kumar', email: 'ravi@example.in', phone_e164: '+919812345678' });
  await withTenant(w.north, (tx) => tx.q(`INSERT INTO candidate_aliases (tenant_id, candidate_id, kind, value) VALUES ($1, $2, 'email', 'maya.old@example.in')`, [w.north, maya.id]));
  const was = { maya: await saved(maya.id), ravi: await saved(ravi.id) };

  for (const [i, phone] of ['+91 98765 43210', '09876543210', '9876543210', '919876543210'].entries()) {
    const r = is(await w.jordan.post('/candidates', { full_name: 'Someone New', email: `someone${i}@example.in`, phone_e164: phone }), 409, 'INC_CAND_001');
    assert.deepEqual(r.error.details.candidate_ids, [maya.id], phone);
  }
  assert.deepEqual(is(await w.jordan.post('/candidates', { full_name: 'Someone New', email: ' Maya.Iyer@Example.in ' }), 409, 'INC_CAND_001').error.details.candidate_ids, [maya.id]);
  assert.deepEqual(is(await w.jordan.post('/candidates', { full_name: 'Someone New', email: 'maya.old@example.in' }), 409, 'INC_CAND_001').error.details.candidate_ids, [maya.id], 'an alias counts');
  const both = is(await w.jordan.post('/candidates', { full_name: 'Someone New', email: 'maya.iyer@example.in', phone_e164: '+919812345678' }), 409, 'INC_CAND_001');
  assert.deepEqual([...both.error.details.candidate_ids].sort(), [maya.id, ravi.id].sort());
  const bad = is(await w.jordan.post('/candidates', { full_name: 'Someone New', email: 'someone9@example.in', phone_e164: '12345' }), 400, 'INC_SYS_001');
  assert.match(JSON.stringify(bad.error), /phone_e164/, 'the refusal names the field');

  for (const change of [{ email: 'maya.old@example.in' }, { phone_e164: '+919876543210' }]) {
    assert.deepEqual(is(await w.jordan.patch(`/candidates/${ravi.id}`, change), 409, 'INC_CAND_001').error.details.candidate_ids, [maya.id]);
  }

  const pair = await Promise.all([w.jordan, w.priya].map((c) => c.post('/candidates', { full_name: 'New Person', email: 'new@example.in' })));
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  const won = pair.find((r) => r.status === 201)!, lost = pair.find((r) => r.status === 409)!;
  assert.equal(lost.body.error.code, 'INC_CAND_001');
  assert.deepEqual(lost.body.error.details.candidate_ids, [won.body.id]);
  assert.equal(await count(w.north, 'candidates', `email = 'new@example.in'`), 1);

  is(await w.farah.post('/candidates', { full_name: 'Maya Iyer', email: 'maya.iyer@example.in' }), 201);
  assert.deepEqual({ maya: await saved(maya.id), ravi: await saved(ravi.id) }, was, 'nobody\'s details changed');
});

test('S3.AC-17 a person is on each job once', async () => {
  const maya = await person(w.jordan), j1 = await newJob(w.jordan), j2 = await newJob(w.jordan);
  const a1 = await attach(w.jordan, maya.id, j1.id);
  const again = is(await w.jordan.post('/applications', { candidate_id: maya.id, job_id: j1.id }), 409, 'INC_CAND_005');
  assert.equal(again.error.details.application_id, a1.id);

  const pair = await Promise.all([w.jordan, w.priya].map((c) => c.post('/applications', { candidate_id: maya.id, job_id: j2.id })));
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  assert.equal(pair.find((r) => r.status === 409)!.body.error.code, 'INC_CAND_005');
  for (const j of [j1, j2]) assert.equal(await count(w.north, 'applications', 'candidate_id = $1 AND job_id = $2', [maya.id, j.id]), 1);
});
