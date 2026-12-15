import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import codes from '../packages/shared-contracts/error-codes.json' with { type: 'json' };
import contract from '../packages/shared-contracts/events.json' with { type: 'json' };
import { closeDb, events, is, newJob, start, type World } from './support.ts';
import { person } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S3 contracts: the new error codes and events are in the shared files', () => {
  const all = codes as Record<string, { http: number; retryable: boolean; message: string }>;
  assert.deepEqual(['INC_CAND_005', 'INC_CAND_006', 'INC_CAND_007', 'INC_CAND_008', 'INC_CAND_009', 'INC_CAND_010'].map((k) => [k, all[k]?.http, all[k]?.retryable, all[k]?.message]), [
    ['INC_CAND_005', 409, false, 'This candidate has already applied to this job.'],
    ['INC_CAND_006', 409, false, 'This application can\'t move from its current stage to the one requested.'],
    ['INC_CAND_007', 409, true, 'This application was changed by someone else. Reload it.'],
    ['INC_CAND_008', 409, false, 'This job isn\'t accepting candidates.'],
    ['INC_CAND_009', 400, false, 'Unsupported or oversized resume file.'],
    ['INC_CAND_010', 409, false, 'These candidates can\'t be merged.'],
  ]);
  for (const e of ['candidate.created', 'candidate.csv_uploaded', 'application.created', 'application.stage_changed', 'candidate.merged']) assert.ok(contract.events.includes(e), e);
});

test('S3 contracts: events carry the agreed fields', async () => {
  const j = await newJob(w.jordan), c = await person(w.jordan, { job_id: j.id });
  const a = is(await w.jordan.get(`/candidates/${c.id}`), 200).applications[0];
  assert.deepEqual(await events(c.id, 'candidate.created'), [{ tenant_id: w.north, candidate_id: c.id, source: 'manual' }]);
  assert.deepEqual(await events(a.id, 'application.created'), [{ tenant_id: w.north, application_id: a.id, job_id: j.id, candidate_id: c.id, source: 'manual' }]);
});

test('S3 contracts: refusals keep the standard error shape, with details where the spec names them', async () => {
  const c = await person(w.jordan);
  const { error } = is(await w.jordan.post('/candidates', { full_name: 'Again', email: c.email }), 409, 'INC_CAND_001');
  assert.deepEqual(Object.keys(error).sort(), ['code', 'details', 'httpStatus', 'message', 'requestId', 'retryable', 'traceId']);
  assert.deepEqual(error.details, { candidate_ids: [c.id] });
});
