// Spec S12, AC-12: the Reports screen's date logic, in apps/web/lib/format.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as format from '../apps/web/lib/format.ts';

// Read through the module, so a missing helper fails the test and not the file (as tests/b1-report-pass-mark.test.ts does).
const web = format as any;

test('S12.AC-12 the quick picks and old days links give the right dates, and a start after the end is caught on screen', () => {
  const today = '2026-12-21';
  // "30" is how an old link's days=30 arrives from the address.
  for (const [pick, from] of [['Last 30 days', '2026-11-22'], ['Last 90 days', '2026-09-23'], ['Last 12 months', '2025-12-22'], ['30', '2026-11-22']]) {
    assert.deepEqual(web.quickRange(pick, today), { from, to: today }, pick);
  }
  assert.equal(web.quickRange('Last 30 days').to, format.isoDay(), 'today is India today unless given');
  assert.equal(web.rangeProblem('2026-12-22', '2026-12-21'), 'The start date must be on or before the end date.');
  assert.ok(!web.rangeProblem('2026-11-22', '2026-12-21'), 'a start before the end is fine');
  assert.ok(!web.rangeProblem('2026-12-21', '2026-12-21'), 'one day is fine');
});
