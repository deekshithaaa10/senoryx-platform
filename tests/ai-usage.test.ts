// Spec S6, AC-29 (REQ-12, BR-14, EC-11): other services get a company's spending by India month and kind through aiUsage(),
// so Reports never reads ai_provider_usage_logs itself. The records are put in by the test; nothing else is a stand-in.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/test-ai-usage';
process.env.WEB_ORIGIN = 'http://localhost:3000';
delete process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem } = await import('../packages/server-kit/db.ts');
const { seed } = await import('../services/gateway/seed.ts');
const ai: any = await import('../packages/server-kit/ai.ts');

let a: string, b: string;
before(async () => {
  await migrate();
  await seed({ demo: true });
  const orgs = await withSystem((tx) => tx.q('SELECT id FROM organizations WHERE deleted_at IS NULL ORDER BY name LIMIT 2'));
  [a, b] = orgs.map((o: any) => o.id);
  await withSystem(async (tx) => {
    await tx.q('DELETE FROM ai_provider_usage_logs');
    /** One record: what it was for, its price (null for none), and when, in India time. */
    const add = (tenant: string, kind: string, inr: number | null, at: string) => tx.q(
      `INSERT INTO ai_provider_usage_logs (tenant_id, service_category, provider_name, usage_unit, quantity, estimated_cost_inr, recorded_at) VALUES ($1,$2,'test','api_call',1,$3,$4)`,
      [tenant, kind, inr, at]);
    await add(a, 'llm_inference', 12.3456, '2026-10-31 23:59:59.999999+05:30');
    await add(a, 'ai_voice', 7.29, '2026-11-01 00:00:00+05:30');
    await add(a, 'ai_voice', 0.003, '2026-11-01 12:00:00+05:30');
    await add(a, 'llm_inference', 0.004, '2026-11-02 12:00:00+05:30');
    await add(a, 'ai_avatar', 0.001, '2026-11-04 12:00:00+05:30');
    await add(a, 'transcription', null, '2026-11-03 12:00:00+05:30');
    await add(a, 'llm_inference', 100, '2026-10-30 23:59:59.999999+05:30');
    await add(a, 'llm_inference', 100, '2027-01-01 00:00:00+05:30');
    await add(b, 'recording', 1, '2026-11-02 12:00:00+05:30');
    await add(b, 'recording', 0.005, '2026-11-02 12:00:00+05:30');
  });
});
after(() => closeDb());

test("S6.AC-29 aiUsage gives a company's spending by India month and kind, with each amount rounded in the database", async () => {
  assert.deepEqual(await ai.aiUsage({ tenantId: a, from: '2026-10-31', to: '2026-12-31' }), {
    total_inr: '19.64',
    unpriced_records: 1,
    months: [
      { month: '2026-10', total_inr: '12.35', kinds: [{ kind: 'llm_inference', inr: '12.35' }] },
      // Each amount is rounded from its own sum, so the kinds do not add up to the month. Ties go by name.
      { month: '2026-11', total_inr: '7.30', kinds: [{ kind: 'ai_voice', inr: '7.29' }, { kind: 'ai_avatar', inr: '0.00' }, { kind: 'llm_inference', inr: '0.00' }] },
      { month: '2026-12', total_inr: '0.00', kinds: [] },
    ],
  }, 'the records of 30 October, of 1 January and of the other company are not counted, and an unpriced kind is not listed');

  // ₹1.0050 is "1.01" in PostgreSQL. As a JavaScript number it would round to "1.00".
  assert.deepEqual(await ai.aiUsage({ tenantId: b, from: '2026-11-02', to: '2026-11-02' }), {
    total_inr: '1.01', unpriced_records: 0, months: [{ month: '2026-11', total_inr: '1.01', kinds: [{ kind: 'recording', inr: '1.01' }] }],
  });

  const long = await ai.aiUsage({ tenantId: a, from: '2024-01-01', to: '2028-12-31' });
  assert.equal(long.months.length, 60, '1,827 days is allowed');
  assert.deepEqual([long.months[0].month, long.months[59].month], ['2024-01', '2028-12']);
});

test('S6.AC-29 aiUsage refuses a wrong or missing company, day or range with INC_SYS_001', async () => {
  for (const q of [
    { tenantId: a, from: '2026-12-31', to: '2026-10-31' },
    { tenantId: a, from: '2026-02-30', to: '2026-03-31' },
    { tenantId: a, from: '2026-10-31T00:00:00Z', to: '2026-12-31' },
    { tenantId: a, from: '2026-10-31' },
    { tenantId: '', from: '2026-10-31', to: '2026-12-31' },
    { tenantId: 'not-a-company', from: '2026-10-31', to: '2026-12-31' },
    { tenantId: a, from: '2024-01-01', to: '2029-01-01' },
  ]) {
    await assert.rejects(async () => ai.aiUsage(q), (err: any) => {
      assert.equal(err.code, 'INC_SYS_001', `${JSON.stringify(q)}: ${err.message}`);
      assert.ok(err.message.length > 0);
      return true;
    }, JSON.stringify(q));
  }
});
