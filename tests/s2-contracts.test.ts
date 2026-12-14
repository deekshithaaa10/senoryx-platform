import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import codes from '../packages/shared-contracts/error-codes.json' with { type: 'json' };
import contract from '../packages/shared-contracts/events.json' with { type: 'json' };
import { closeDb, is, start, type World } from './support.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S2 contracts: the new error codes and events are in the shared files', () => {
  const all = codes as Record<string, { http: number; retryable: boolean; message: string }>;
  assert.deepEqual(['INC_JOB_004', 'INC_JOB_005', 'INC_JOB_006', 'INC_JOB_007', 'INC_JOB_008'].map((k) => [k, all[k]?.http, all[k]?.retryable, all[k]?.message]), [
    ['INC_JOB_004', 409, false, 'Rounds can\'t be reordered after candidates have moved on.'],
    ['INC_JOB_005', 409, false, 'This job can\'t move from its current status to the one requested.'],
    ['INC_JOB_006', 409, false, 'This round can\'t be changed after its interviews are booked.'],
    ['INC_JOB_007', 409, false, 'This job is closed and can\'t be changed.'],
    ['INC_JOB_008', 409, true, 'This job was changed by someone else. Reload it.'],
  ]);
  for (const e of ['job.status_changed', 'job.description_changed']) assert.ok(contract.events.includes(e), e);
});

test('S2 contracts: errors keep the standard shape', async () => {
  const { error } = is(await w.jordan.get('/jobs/00000000-0000-4000-8000-000000000000'), 404, 'INC_JOB_001');
  assert.deepEqual(Object.keys(error).sort(), ['code', 'httpStatus', 'message', 'requestId', 'retryable', 'traceId']);
  assert.deepEqual([error.httpStatus, error.retryable, error.requestId], [404, false, error.traceId]);
});
