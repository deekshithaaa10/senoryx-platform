import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as format from '../apps/web/lib/format.ts';
import { applicant, approve, book, closeDb, is, newJob, ROUND, round, start, withTenant, type World } from './support.ts';

// Read through the module, so a missing name fails one test and not the whole file.
const web = format as any;
let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('B1.AC-1 S9.AC-7 a report and the Reports list use the pass mark of the round', async () => {
  const job = await newJob(w.jordan, { benchmark_score: 75, rounds: [{ ...ROUND, passing_score: 70 }] }), r = await round(w.jordan, job.id);
  await approve(w.jordan, r.id);
  const iv = is(await book(w.jordan, (await applicant(w.jordan, job.id)).id, r.id, w.ids.Avery), 201);
  await withTenant(w.north, (tx) => tx.q(`UPDATE interviews SET status = 'completed' WHERE id = $1`, [iv.id]));
  const card = is(await w.avery.post(`/interviews/${iv.id}/scorecard`, { overall_score: 73, recommendation: 'advance', strengths: 'Explained indexes clearly and with examples.', ratings: [{ category: 'technical', rating_score: 73 }] }), 201);
  const report = is(await w.jordan.get(`/scorecards/${card.id}`), 200);
  const row = is(await w.jordan.get(`/scorecards?job_id=${job.id}`), 200).find((s: any) => s.id === card.id);
  assert.deepEqual([report.passing_score, row.passing_score], [70, 70]);
  assert.equal(report.benchmark_score, 75); // still there for the weighted total
  assert.equal(web.passNote?.(report.overall_score, report.passing_score), 'Above the pass score of 70.');
});

test('B1.AC-1 the pass note at, below and without a pass mark', () => {
  assert.equal(web.passNote?.(69, 70), 'Below the pass score of 70.');
  assert.equal(web.passNote?.(70, 70), 'Meets the pass score of 70.'); // the pass mark is the lowest score that passes
  assert.equal(web.passNote?.(73, null), 'This round has no pass score.');
});

test('B1.AC-2 S9.AC-7 the AI weight is called AI interview', () => {
  assert.equal(Object.fromEntries(web.RANKING_WEIGHTS ?? []).ai_screening_weight_pct, 'AI interview');
});
