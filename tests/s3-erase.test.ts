import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { closeDb, events, file, history, is, newJob, pdf, start, withTenant, type World } from './support.ts';
import {
  application, asOwner, attach, candidate, documentsOf, importCsv, jobsFor, line, onDisk, person, READING, retention, rows, set, storedFor, work,
} from './support-s3.ts';

let w: World;
before(async () => { w = await start(); await withTenant(w.north, (tx) => tx.q('UPDATE tenant_settings SET retention_days = 30')); });
after(closeDb);

const DAY = 86_400_000;
const empty = (j: unknown) => j == null || ['{}', '[]'].includes(JSON.stringify(j));

test('S3.AC-16 erasure clears the person everywhere S3 keeps them, and their files once the delete works', async () => {
  const imported = is(await importCsv(w.jordan, [line('Name', 'Email', 'Phone'), line('Esha Erase', 'esha@example.in', '+919845600011')].join('\n')), 201);
  const [{ candidate_id: c1id }] = await rows(w.north, 'SELECT candidate_id FROM candidate_import_rows WHERE batch_id = $1', [imported.batch_id]);
  is(await w.jordan.send(`/candidates/${c1id}/documents`, file('resume.pdf', pdf('Esha Erase, backend engineer'))), 201);
  const [doc] = await documentsOf(w.north, c1id);
  assert.equal(new Date(doc.expires_at).getTime() - new Date(doc.created_at).getTime(), 30 * DAY, 'kept for the company\'s 30 days');
  const m = await person(w.jordan, { full_name: 'Esha Old Profile', email: 'esha.old@example.in', phone_e164: '+919845600022' });
  is(await w.jordan.post('/candidates/merge', { keep_id: c1id, merge_id: m.id }), 200);
  const job = await newJob(w.jordan), a = await attach(w.jordan, c1id, job.id);
  await set(w.north, 'applications', a.id, { ai_match_score: 70, ai_match_rationale: 'Strong Node.js work at a payments company.' });
  const stray = is(await importCsv(w.jordan, [line('Name', 'Email', 'Phone'), line('Esha E', 'not-an-email', '+91 98456 00011')].join('\n')), 201);
  const strayRow = (await rows(w.north, 'SELECT * FROM candidate_import_rows WHERE batch_id = $1', [stray.batch_id]))[0];
  assert.deepEqual([strayRow.outcome, strayRow.candidate_id], ['invalid_row', null]);

  // The file store refuses the first delete: a folder stands where the file was.
  const path = onDisk(doc.s3_key);
  rmSync(path); mkdirSync(path); writeFileSync(join(path, 'blocker'), 'x');
  const before = { c1: await candidate(w.north, c1id), m: await candidate(w.north, m.id) };
  is(await w.admin.post(`/candidates/${c1id}/erase`), 200);

  for (const [who, was] of Object.entries(before)) {
    const now = await candidate(w.north, was.id);
    assert.ok(now.erased_at, `${who} is erased`);
    for (const k of ['full_name', 'email', 'phone_e164']) assert.notEqual(now[k], was[k], `${who}: ${k} is replaced`);
  }
  const c1 = await candidate(w.north, c1id);
  assert.deepEqual([c1.resume_summary, empty(c1.parsed_profile_json), (await application(w.north, a.id)).ai_match_rationale], [null, true, null]);
  assert.equal((await documentsOf(w.north, c1id)).length, 0);
  for (const b of [imported.batch_id, stray.batch_id]) {
    assert.ok((await rows(w.north, 'SELECT raw_payload_json FROM candidate_import_rows WHERE batch_id = $1', [b])).every((r) => empty(r.raw_payload_json)), `batch ${b} is emptied`);
  }
  const logs = await rows(w.north, 'SELECT merged_snapshot_json FROM candidate_merge_logs WHERE primary_candidate_id = $1', [c1id]);
  assert.deepEqual(logs.map((l) => l.merged_snapshot_json), [{}], 'the merge log stays, without the person in it');
  assert.equal((await rows(w.north, 'SELECT * FROM candidate_aliases WHERE candidate_id = $1', [c1id])).length, 0);
  assert.equal((await history(w.north, 'candidate', c1id)).filter((h) => h.action === 'erased').length, 1);
  assert.equal((await events(c1id, 'dpdp.erasure_requested')).length, 1);

  const deletes = async () => (await jobsFor('delete_file', 'key', doc.s3_key))[0];
  await work(async () => (await deletes())?.status === 'retrying');
  rmSync(path, { recursive: true }); writeFileSync(path, 'the file again');
  await work(async () => (await deletes())?.status === 'completed', { timeoutMs: 30_000 });
  assert.equal(existsSync(path), false, 'the file is gone once the delete is retried');

  is(await w.jordan.get(`/candidates/${c1id}`), 410, 'INC_CAND_004');
  is(await w.jordan.post('/applications', { candidate_id: c1id, job_id: (await newJob(w.jordan)).id }), 410, 'INC_CAND_004');
  assert.ok(!is(await w.jordan.get('/candidates'), 200).some((x: any) => x.id === c1id));
  is(await w.jordan.post('/candidates', { full_name: 'Esha Erase', email: 'esha@example.in' }), 201);
});

test('S3.AC-33 resumes and import rows expire on time, and a failed upload leaves no file', async () => {
  const c1 = await person(w.jordan, { skills: ['Node.js'] }), c2 = await person(w.jordan), c3 = await person(w.jordan);
  is(await w.jordan.send(`/candidates/${c1.id}/documents`, file('old.pdf', pdf('An old resume'))), 201);
  await withTenant(w.north, async (tx) => { // read by AI, and uploaded 31 days ago
    await tx.q(`UPDATE candidate_documents SET parse_status = 'completed', created_at = NOW() - INTERVAL '31 days', expires_at = NOW() - INTERVAL '1 day' WHERE candidate_id = $1`, [c1.id]);
    await tx.q('UPDATE candidates SET parsed_profile_json = $2 WHERE id = $1', [c1.id, JSON.stringify({ skills: READING.skills, summary: READING.summary, work_history: READING.work_history })]);
  });
  const [old] = await documentsOf(w.north, c1.id);
  const batch = is(await importCsv(w.jordan, [line('Name', 'Email'), line('Old Import', 'old.import@example.in')].join('\n')), 201);
  await withTenant(w.north, (tx) => tx.q(`UPDATE candidate_import_batches SET created_at = NOW() - INTERVAL '31 days', completed_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [batch.batch_id]));
  is(await w.jordan.send(`/candidates/${c2.id}/documents`, file('recent.pdf', pdf('A recent resume'))), 201);
  await withTenant(w.north, (tx) => tx.q(`UPDATE candidate_documents SET created_at = NOW() - INTERVAL '5 days', expires_at = NOW() + INTERVAL '25 days' WHERE candidate_id = $1`, [c2.id]));
  const [recent] = await documentsOf(w.north, c2.id);

  await asOwner(`CREATE FUNCTION s3_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the save failed'; END $$`,
    `CREATE TRIGGER s3_refuse BEFORE INSERT ON candidate_documents FOR EACH ROW WHEN (NEW.file_name = 'fails.pdf') EXECUTE FUNCTION s3_refuse()`);
  try {
    const r = await w.jordan.send(`/candidates/${c3.id}/documents`, file('fails.pdf', pdf('A resume whose save fails')));
    assert.ok(r.status >= 500, JSON.stringify(r.body));
  } finally { await asOwner('DROP TRIGGER s3_refuse ON candidate_documents', 'DROP FUNCTION s3_refuse()'); }
  assert.deepEqual(storedFor(w.north, c3.id), [], 'the file of the failed upload is deleted again');

  await retention();
  await work(async () => !existsSync(onDisk(old.s3_key)), { timeoutMs: 30_000 });
  assert.equal((await documentsOf(w.north, c1.id)).length, 0);
  const p = (await candidate(w.north, c1.id)).parsed_profile_json;
  assert.deepEqual([p.summary, p.work_history, p.skills?.length > 0], [undefined, undefined, true], 'what was read from the resume goes, the skills stay');
  assert.ok((await rows(w.north, 'SELECT raw_payload_json FROM candidate_import_rows WHERE batch_id = $1', [batch.batch_id])).every((r) => empty(r.raw_payload_json)));

  await withTenant(w.north, (tx) => tx.q('UPDATE tenant_settings SET retention_days = 10'));
  await retention();
  const [still] = await documentsOf(w.north, c2.id);
  assert.deepEqual([still?.id, still?.expires_at], [recent.id, recent.expires_at], 'a new retention applies to new uploads only');
  assert.ok(existsSync(onDisk(recent.s3_key)));
});
