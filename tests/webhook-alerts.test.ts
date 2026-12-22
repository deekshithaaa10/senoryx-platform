// Spec S5, AC-18 (REQ-5, BR-9, EC-12) and AC-19 (REQ-6): what S10, the ATS webhooks, needs from S5. S10 does not write
// ats.webhook_failed yet, so the test writes it the way S10's worker will. Everything else is the real app.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import codes from '../packages/shared-contracts/error-codes.json' with { type: 'json' };
import contract from '../packages/shared-contracts/events.json' with { type: 'json' };
import { closeDb, signIn, start, withSystem, withTenant, type Client, type World } from './support.ts';

const { emit } = await import('../packages/server-kit/records.ts');
const { relayOutbox } = await import('../services/workers/index.ts');

const W1 = '11111111-1111-4111-8111-111111111111', W2 = '22222222-2222-4222-8222-222222222222', W3 = '33333333-3333-4333-8333-333333333333';
let w: World;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p));
/** S10's worker writes this when a delivery becomes `dead_letter`. */
const failed = (tenant: string, webhook: string, payload: object) => withTenant(tenant, (tx) => emit(tx, tenant, 'webhook', webhook, 'ats.webhook_failed', { ...payload }));
const event = (type: string, disabled = false) => ({ webhook_id: W1, delivery_id: W3, event_type: type, disabled, host: 'hooks.example.com' });
/** A person's alerts about webhooks, oldest first. */
const about = async (c: Client, webhook?: string) => ((await c.get('/alerts')).body.rows as any[])
  .filter((a) => a.entity_type === 'integration' && (!webhook || a.entity_id === webhook)).sort((x, y) => x.created_at.localeCompare(y.created_at));
const says = (a: any) => `${a.title} ${a.detail}`;

before(async () => {
  w = await start();
  // Tenant A gets a second org admin (Priya) and a suspended one (Avery). Jordan stays a recruiter.
  await everywhere(`UPDATE organization_memberships SET role = 'org_admin' WHERE tenant_id = $1 AND user_id = $2`, [w.north, w.ids.Priya]);
  w.priya = await signIn('priya@northstar.example'); // a new role needs a new sign-in
  await everywhere(`INSERT INTO organization_memberships (tenant_id, user_id, role, status) VALUES ($1, $2, 'org_admin', 'suspended')`, [w.north, w.ids.Avery]);
  for (let n = 1; n; n = await relayOutbox());
});
after(closeDb);

test('S5.AC-18 every webhook delivery that gives up tells each active org admin once, in the app only', async () => {
  const admins = [w.admin, w.priya];

  await failed(w.north, W1, event('interview.completed'));
  await Promise.all([relayOutbox(), relayOutbox()]);
  await relayOutbox();
  for (const c of admins) {
    const [a, ...more] = await about(c, W1);
    assert.equal(more.length, 0, 'one event gives one alert, however often the outbox is read');
    assert.equal(a?.severity, 'warning');
    assert.match(says(a), /interview\.completed/);
    assert.match(says(a), /hooks\.example\.com/);
  }

  await failed(w.north, W1, event('scorecard.submitted'));
  await relayOutbox();
  for (const c of admins) {
    const rows = await about(c, W1);
    assert.deepEqual(rows.map((a) => a.severity), ['warning', 'warning'], 'an unread alert does not hide the next failure');
    assert.match(says(rows[0]), /interview\.completed/);
    assert.match(says(rows[1]), /scorecard\.submitted/);
  }

  await failed(w.north, W1, event('interview.scheduled', true));
  await relayOutbox();
  for (const c of admins) {
    const rows = await about(c, W1);
    assert.deepEqual(rows.map((a) => a.severity), ['warning', 'warning', 'critical']);
    assert.match(says(rows[2]), /turned off/);
  }

  await failed(w.north, W1, event('webhook.test'));
  await relayOutbox();
  for (const c of admins) assert.equal((await about(c, W1)).length, 3, 'a test send never alerts');

  assert.equal((await about(w.farah)).length, 0, 'another company hears nothing');
  await everywhere(`UPDATE organization_memberships SET status = 'suspended' WHERE tenant_id = $1 AND role = 'org_admin'`, [w.meridian]);
  await failed(w.meridian, W3, event('interview.completed'));
  await failed(w.north, W2, {});
  await withTenant(w.north, (tx) => emit(tx, w.north, 'work_queue', W2, 'queue.task_created', { category: 'access_review', title: 'After the webhook events' }));
  assert.equal(await relayOutbox(), 3, 'all three are handled in one batch');
  assert.deepEqual(await everywhere('SELECT id FROM outbox_events WHERE published_at IS NULL'), []);
  assert.deepEqual(await everywhere(`SELECT id FROM alerts WHERE tenant_id = $1 AND entity_type = 'integration'`, [w.meridian]), []);
  for (const c of admins) {
    const rows = await about(c, W2);
    assert.deepEqual(rows.map((a) => a.severity), ['warning']);
    assert.doesNotMatch(says(rows[0]), /undefined|null|\[object/);
  }

  const others = await everywhere(`SELECT DISTINCT recipient_user_id AS id FROM alerts WHERE entity_type = 'integration' AND entity_id = ANY($1::uuid[])`, [[W1, W2, W3]]);
  assert.deepEqual(others.map((r: any) => r.id).sort(), [w.ids.Isha, w.ids.Priya].sort(), 'not the suspended admin, not the recruiter');
  assert.deepEqual(await everywhere(`SELECT id FROM outbox_events WHERE event_name = 'comms.message_requested' AND aggregate_id = ANY($1::uuid[])`, [[W1, W2, W3]]), [], 'no email, SMS or WhatsApp');
});

test('S5.AC-18 an alert about a webhook opens Settings, Connect your ATS', async () => {
  const { alertHref }: any = await import('../apps/web/lib/alerts.ts');
  assert.equal(alertHref({ entity_type: 'integration', entity_id: W1 }), '/settings?tab=integrations');
  // The others open what they opened before.
  assert.equal(alertHref({ entity_type: 'interview', entity_id: W1 }), `/interviews/${W1}`);
  assert.equal(alertHref({ entity_type: 'work_queue', entity_id: W1 }), '/queue');
  assert.equal(alertHref({ entity_type: null, entity_id: null }), null);
});

test("S5.AC-19 S10's error codes and events are in the shared contracts", () => {
  const all = codes as Record<string, { http: number; retryable: boolean; message: string }>;
  const agreed: [string, number, boolean, string][] = [
    ['INC_SYS_004', 429, true, 'Too many requests. Retry after the seconds in Retry-After.'],
    ['INC_SYS_005', 409, true, 'A request with this Idempotency-Key is still running. Retry shortly.'],
    ['INC_SYS_006', 422, false, 'This Idempotency-Key was already used with a different request.'],
    ['INC_SYS_007', 503, true, "The request didn't finish in time. Retry with the same Idempotency-Key."],
    ['INC_ATS_001', 404, false, 'ATS key, webhook or delivery not found.'],
    ['INC_ATS_002', 409, false, 'This company already has 5 webhooks.'],
    ['INC_ATS_003', 409, false, "This delivery can't be resent."],
  ];
  assert.deepEqual(agreed.map(([k]) => [k, all[k]?.http, all[k]?.retryable, all[k]?.message]), agreed);
  for (const e of ['ats.delivery_queued', 'ats.webhook_failed']) assert.ok(contract.events.includes(e), e);
  assert.equal(new Set(contract.events).size, contract.events.length, 'no event name twice');
});
