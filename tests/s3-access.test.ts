import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, file, is, newJob, start, withTenant, type World } from './support.ts';
import { attach, bookable, candidatePass, count, interview, person, rows } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S3.AC-9 import, merge and alias records stay within their company', async () => {
  const [kept, merged] = [await person(w.farah), await person(w.farah)];
  await withTenant(w.meridian, async (tx) => {
    const b = await tx.one(`INSERT INTO candidate_import_batches (tenant_id, file_name, total_rows, status) VALUES ($1, 'b.csv', 3, 'completed') RETURNING id`, [w.meridian]);
    for (const n of [1, 2, 3]) await tx.q(`INSERT INTO candidate_import_rows (tenant_id, batch_id, row_number, raw_payload_json, outcome) VALUES ($1, $2, $3, '{}', 'invalid_row')`, [w.meridian, b!.id, n]);
    await tx.q(`INSERT INTO candidate_merge_logs (tenant_id, primary_candidate_id, merged_candidate_id, merged_snapshot_json) VALUES ($1, $2, $3, '{}')`, [w.meridian, kept.id, merged.id]);
    await tx.q(`INSERT INTO candidate_aliases (tenant_id, candidate_id, kind, value) VALUES ($1, $2, 'email', 'old.b@example.in')`, [w.meridian, kept.id]);
  });
  const tables = ['candidate_import_batches', 'candidate_import_rows', 'candidate_merge_logs', 'candidate_aliases'];
  for (const t of tables) {
    assert.ok(await count(w.meridian, t, 'tenant_id = $1', [w.meridian]) > 0, `${t}: Tenant B can see its own rows`);
    assert.equal((await rows(w.north, `SELECT * FROM ${t} WHERE tenant_id = $1`, [w.meridian])).length, 0, `${t}: Tenant A sees none of Tenant B's rows`);
    assert.equal((await rows(w.north, `SELECT * FROM ${t}`)).filter((r) => r.tenant_id === w.meridian).length, 0, t);
  }
});

test('S3.AC-15 who may see and change candidates', async () => {
  const resume = (who: string) => file('resume.txt', `${who}. Backend engineer, 6 years of Node.js and PostgreSQL.`);
  const c1 = await person(w.jordan, { full_name: 'Chitra One', phone_e164: '+919833300001', resume_summary: 'Backend engineer.', total_experience_yrs: 6, skills: ['Node.js'], current_location: 'Pune' });
  const c2 = await person(w.jordan, { full_name: 'Charan Two' });
  for (const c of [c1, c2]) is(await w.jordan.send(`/candidates/${c.id}/documents`, resume(c.full_name)), 201);
  const { job, round } = await bookable(w.jordan);
  await interview(w, (await attach(w.jordan, c1.id, job.id)).id, round.id, w.ids.Avery);
  const j9 = await newJob(w.farah), c9 = await person(w.farah);

  is(await w.jordan.post('/applications', { candidate_id: c1.id, job_id: j9.id }), 404, 'INC_JOB_001');
  assert.equal(await count(w.north, 'applications', 'candidate_id = $1 AND job_id = $2', [c1.id, j9.id]), 0);
  is(await w.jordan.get(`/candidates/${c9.id}`), 404, 'INC_CAND_002');
  is(await w.jordan.send(`/candidates/${c9.id}/documents`, resume('Someone')), 404, 'INC_CAND_002');

  const seen = is(await w.avery.get(`/candidates/${c1.id}`), 200);
  assert.deepEqual(Object.keys(seen).sort(), ['full_name', 'id', 'primary_document_id', 'resume_summary', 'skills', 'total_experience_yrs']);
  assert.deepEqual([seen.full_name, seen.resume_summary, seen.total_experience_yrs], ['Chitra One', 'Backend engineer.', 6]);
  const download = await w.avery.get(`/candidate-documents/${seen.primary_document_id}`);
  assert.equal(download.status, 200);
  assert.match(String(download.body), /Chitra One\. Backend engineer/);
  is(await w.avery.get(`/candidates/${c2.id}`), 404, 'INC_CAND_002');
  is(await w.avery.patch(`/candidates/${c1.id}`, { full_name: 'Changed By Interviewer' }), 403, 'INC_AUTH_002');
  assert.equal((await rows(w.north, 'SELECT full_name FROM candidates WHERE id = $1', [c1.id]))[0].full_name, 'Chitra One');

  const pass = await candidatePass(w.north, c1.email);
  is(await pass.get(`/candidates/${c1.id}`), 401, 'INC_AUTH_001');
});
