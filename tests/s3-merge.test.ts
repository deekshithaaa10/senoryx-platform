import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { closeDb, events, is, newJob, start, withTenant, type World } from './support.ts';
import { startRouter, type Router } from './support-ai.ts';
import { application, attach, audits, bookable, candidate, count, documentsOf, drain, importCsv, interview, line, person, readResume, rows, set, snapshot } from './support-s3.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); ai.use((p) => (p === 'match_score' ? { score: 50, reason: 'Has the main skills.' } : undefined)); });
after(async () => { ai.close(); await closeDb(); });

const merge = (keep: string, gone: string) => w.jordan.post('/candidates/merge', { keep_id: keep, merge_id: gone });
const OTHERS = ['interviews', 'scorecards', 'consent_records', 'interview_participants', 'job_scoreboard_entries', 'work_queue_tasks', 'jobs', 'job_rounds'];
const counts = (tenant: string) => withTenant(tenant, async (tx) => Object.fromEntries(await Promise.all(OTHERS.map(async (t) => [t, (await tx.one(`SELECT count(*)::int AS n FROM ${t}`))!.n]))));

test('S3.AC-13 a merge moves applications and resumes to the kept profile, which is otherwise unchanged', async () => {
  const j1 = await newJob(w.jordan, { must_have_skills: ['Node.js'] }), j2 = await newJob(w.jordan, { must_have_skills: ['Node.js'] });
  const k = await person(w.jordan, { full_name: 'Kavya Kept', skills: ['Node.js'] });
  const m = await person(w.jordan, { full_name: 'Kavya Merged', email: 'm@example.in', phone_e164: '+919800000001', skills: ['Go'] });
  await readResume(w.north, k.id);
  await readResume(w.north, m.id);
  await withTenant(w.north, (tx) => tx.q(`INSERT INTO candidate_aliases (tenant_id, candidate_id, kind, value) VALUES ($1, $2, 'email', 'p@example.in')`, [w.north, m.id]));
  const ka = await attach(w.jordan, k.id, j1.id), ma = await attach(w.jordan, m.id, j2.id);
  await drain();
  await set(w.north, 'applications', ka.id, { stage: 'screening', ai_match_score: 61 });
  await set(w.north, 'applications', ma.id, { stage: 'shortlisted', ai_match_score: 47 });
  const kBefore = await candidate(w.north, k.id), primary = (await documentsOf(w.north, k.id)).find((d) => d.is_primary);
  const before = { audits: await audits(w.north), others: await counts(w.north) };
  ai.calls.length = 0;

  is(await merge(k.id, m.id), 200);
  await drain();
  const apps = await rows(w.north, 'SELECT job_id, stage, ai_match_score FROM applications WHERE candidate_id = $1 ORDER BY stage', [k.id]);
  assert.deepEqual(apps, [{ job_id: j1.id, stage: 'screening', ai_match_score: 61 }, { job_id: j2.id, stage: 'shortlisted', ai_match_score: 47 }]);
  const docs = await documentsOf(w.north, k.id);
  assert.deepEqual([docs.length, docs.filter((d) => d.is_primary).map((d) => d.id)], [2, [primary.id]]);
  const kAfter = await candidate(w.north, k.id);
  assert.deepEqual({ ...kAfter, updated_at: null }, { ...kBefore, updated_at: null }, 'the kept profile is unchanged');
  assert.equal(ai.calls.length, 0, 'no score is redone');
  assert.ok((await candidate(w.north, m.id)).deleted_at);
  assert.deepEqual((await rows(w.north, 'SELECT value FROM candidate_aliases WHERE candidate_id = $1 ORDER BY value', [k.id])).map((r) => r.value), ['+919800000001', 'm@example.in', 'p@example.in']);
  const logs = await rows(w.north, 'SELECT * FROM candidate_merge_logs WHERE primary_candidate_id = $1', [k.id]);
  assert.deepEqual([logs.length, logs[0].merged_candidate_id, logs[0].merged_snapshot_json.email], [1, m.id, 'm@example.in']);
  assert.equal(await audits(w.north), before.audits + 1);
  assert.deepEqual(await events(k.id, 'candidate.merged'), [{ tenant_id: w.north, kept_id: k.id, merged_id: m.id }]);
  assert.deepEqual(await counts(w.north), before.others, 'no other owner\'s table changes');

  assert.deepEqual(is(await w.priya.post('/candidates', { full_name: 'Someone', email: 'm@example.in' }), 409, 'INC_CAND_001').error.details.candidate_ids, [k.id]);
  const r = is(await importCsv(w.jordan, [line('Name', 'Email', 'Phone'), line('Another Name', 'another@example.in', '+919800000001')].join('\n')), 201);
  const row = await rows(w.north, 'SELECT outcome, candidate_id FROM candidate_import_rows WHERE batch_id = $1', [r.batch_id]);
  assert.deepEqual(row, [{ outcome: 'reused', candidate_id: k.id }]);
});

test('S3.AC-14 merges that are refused change nothing', async () => {
  const { job: j1, round: r1 } = await bookable(w.jordan);
  const pairs: [string, string][] = [];
  const two = async () => [await person(w.jordan), await person(w.jordan)];
  { // (a) both applied to J1
    const [x, y] = await two();
    await attach(w.jordan, x.id, j1.id); await attach(w.jordan, y.id, j1.id);
    pairs.push([x.id, y.id]);
  }
  { // (b) the kept one has an interview
    const [x, y] = await two();
    await interview(w, (await attach(w.jordan, x.id, j1.id)).id, r1.id, w.ids.Avery);
    pairs.push([x.id, y.id]);
  }
  { // (c) the merged one has a scorecard
    const [x, y] = await two();
    const a = await attach(w.jordan, y.id, j1.id), iv = await interview(w, a.id, r1.id, w.ids.Avery);
    await withTenant(w.north, (tx) => tx.q(`INSERT INTO scorecards (tenant_id, interview_id, application_id, job_id, candidate_id, reviewer_user_id, overall_score, recommendation, strengths)
                                            VALUES ($1, $2, $3, $4, $5, $6, 70, 'advance', 'Clear answers.')`, [w.north, iv.id, a.id, j1.id, y.id, w.ids.Avery]));
    pairs.push([x.id, y.id]);
  }
  { // (d) the merged one has a consent record
    const [x, y] = await two();
    await withTenant(w.north, (tx) => tx.q(`INSERT INTO consent_records (tenant_id, subject_type, subject_id, consent_type, policy_version, granted) VALUES ($1, 'candidate', $2, 'data_processing_dpdp', 'v1', TRUE)`, [w.north, y.id]));
    pairs.push([x.id, y.id]);
  }
  const b1 = await person(w.farah);
  const tables = ['candidates', 'applications', 'candidate_documents', 'candidate_aliases', 'candidate_merge_logs'], was = await snapshot(w.north, tables);

  for (const [keep, gone] of pairs) is(await merge(keep, gone), 409, 'INC_CAND_010');
  is(await merge(pairs[0][0], b1.id), 404, 'INC_CAND_002');
  is(await merge(pairs[0][0], randomUUID()), 404, 'INC_CAND_002');
  assert.deepEqual(await snapshot(w.north, tables), was);
  assert.equal(await count(w.meridian, 'candidates', 'id = $1 AND deleted_at IS NULL', [b1.id]), 1);
});
