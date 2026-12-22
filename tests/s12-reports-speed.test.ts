// Spec S12, AC-14 (NFR-1, E1 NFR-1): the summary and the spending answer fast with a year of data.
// In its own file, so its database holds only this data and the other S12 tests stay quick.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import { closeDb, is, start, withTenant, type World } from './support.ts';
import { addJob, newOrg } from './support-s12.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S12.AC-14 the summary and the spending answer within 300 ms at p95 for 365 days of data', async () => {
  const o = await newOrg(w.platform), J = await addJob(o.tenant, 'Report Engineer');
  await withTenant(o.tenant, async (tx) => {
    await tx.q(`INSERT INTO candidates (tenant_id, full_name, email, created_at)
      SELECT $1, 'Speed Person ' || g, 'speed' || g || '@mail.example', TIMESTAMPTZ '2025-12-22 12:00+05:30' + (g % 365) * INTERVAL '1 day' FROM generate_series(1, 2000) g`, [o.tenant]);
    await tx.q(`INSERT INTO applications (tenant_id, job_id, candidate_id, stage, created_at)
      SELECT $1, $2, c.id, (ARRAY['applied','shortlisted','screening','interview','reviewed','offer','hired','rejected','withdrawn'])[1 + (row_number() OVER (ORDER BY c.created_at, c.id))::int % 9], c.created_at
        FROM candidates c WHERE c.full_name LIKE 'Speed Person %'`, [o.tenant, J]);
    await tx.q(`INSERT INTO interviews (tenant_id, application_id, job_id, candidate_id, interviewer_user_id, interview_mode, status, scheduled_start_at, scheduled_end_at)
      SELECT a.tenant_id, a.id, a.job_id, a.candidate_id, $1, 'human_video', (ARRAY['completed','completed','cancelled','no_show'])[1 + (row_number() OVER (ORDER BY a.created_at, a.id))::int % 4],
             a.created_at + INTERVAL '2 hours', a.created_at + INTERVAL '3 hours'
        FROM applications a ORDER BY a.created_at, a.id LIMIT 500`, [o.interviewerId]);
    await tx.q(`INSERT INTO ai_provider_usage_logs (tenant_id, service_category, provider_name, usage_unit, quantity, estimated_cost_inr, recorded_at)
      SELECT $1, (ARRAY['llm_inference','ai_voice','ai_avatar','transcription','recording','videosdk_room','anti_spoof'])[1 + g % 7], 'test', 'api_call', 1,
             CASE WHEN g % 50 = 0 THEN NULL ELSE (g % 997) / 100.0 END, TIMESTAMPTZ '2025-12-22 00:00+05:30' + (g % 365) * INTERVAL '1 day' + (g % 24) * INTERVAL '1 hour'
        FROM generate_series(1, 5000) g`, [o.tenant]);
    const n = await tx.one(`SELECT (SELECT COUNT(*)::int FROM applications) AS apps, (SELECT COUNT(*)::int FROM interviews) AS interviews, (SELECT COUNT(*)::int FROM ai_provider_usage_logs) AS usage`);
    assert.deepEqual(n, { apps: 2000, interviews: 500, usage: 5000 });
  });

  /** One warm-up request, then 30 one after another; the 95th percentile in milliseconds. */
  const p95 = async (path: string) => {
    is(await o.admin.get(path), 200);
    const ms: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t = performance.now(), r = await o.admin.get(path);
      ms.push(performance.now() - t);
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    }
    return ms.sort((a, b) => a - b)[Math.ceil(0.95 * ms.length) - 1];
  };
  for (const path of ['/reports/summary?from=2025-12-22&to=2026-12-21', '/reports/usage?from=2025-12-22&to=2026-12-21']) {
    const p = await p95(path);
    assert.ok(p <= 300, `${path}: p95 ${p.toFixed(1)} ms`);
  }
});
