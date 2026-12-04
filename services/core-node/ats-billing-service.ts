import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { config, isLocal } from '../../packages/server-kit/config.ts';
import { encrypt, randomToken, sha256 } from '../../packages/server-kit/crypto.ts';
import { withSystem, withTenant } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { readStored, send, store, upload } from '../../packages/server-kit/files.ts';
import { actor, body, db, id, platformAdmin, service, staff, type Env } from '../../packages/server-kit/http.ts';
import { alert, audit, emit } from '../../packages/server-kit/records.ts';
import { apply, candidateFields, createCandidate } from './candidates-pipeline-service.ts';
import { schedule, scheduleFields } from './interviews-room-service.ts';

export const ats = service();
const admin = staff('org_admin');
const SCOPES = ['candidates:write', 'interviews:write', 'interviews:read', 'reports:read'] as const;
export const EVENTS = ['candidate.created', 'interview.scheduled', 'interview.completed', 'scorecard.submitted'] as const;

// ---- API keys -----------------------------------------------------------------------
ats.get('/ats/keys', admin, async (c) => c.json(await db(c, (tx) => tx.q('SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, created_at FROM ats_api_keys ORDER BY revoked_at NULLS FIRST, created_at DESC'))));
ats.post('/ats/keys', admin, async (c) => {
  const b = await body(c, z.object({ name: z.string().trim().min(2, 'Name the key after the system that will use it.').max(80), scopes: z.array(z.enum(SCOPES)).min(1, 'Choose at least one permission.') }));
  const a = actor(c);
  const key = `snx_${randomToken(32)}`;
  const row = await db(c, async (tx) => {
    const k = (await tx.one('INSERT INTO ats_api_keys (tenant_id, name, key_prefix, key_hash, scopes, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name, key_prefix', [a.tenantId, b.name, key.slice(0, 10), sha256(key), b.scopes, a.id]))!;
    await audit(tx, a, { type: 'integration', id: k.id, action: 'key_created', summary: `Created the API key ${b.name}` });
    return k;
  });
  return c.json({ ...row, key }, 201); // the only time the full key is ever shown
});
ats.delete('/ats/keys/:id', admin, async (c) => {
  await db(c, async (tx) => {
    const k = await tx.one('UPDATE ats_api_keys SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id, name', [id(c)]);
    if (!k) throw notFound('API key');
    await audit(tx, actor(c), { type: 'integration', id: k.id, action: 'key_revoked', summary: `Turned off the API key ${k.name}` });
  });
  return c.json({ ok: true });
});

// ---- Outgoing webhooks -------------------------------------------------------------------
/** Webhooks may only go to public https addresses, so they cannot be pointed at internal systems. */
export async function assertPublicUrl(raw: string) {
  let u: URL;
  try { u = new URL(raw); } catch { throw new AppError('INC_SYS_001', 'Enter a full web address.'); }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isLocal && ['localhost', '127.0.0.1'].includes(host)) return;
  if (u.protocol !== 'https:' || u.username) throw new AppError('INC_SYS_001', 'The address must start with https://');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => { throw new AppError('INC_SYS_001', 'That address could not be found.'); })).map((x) => x.address);
  const isPrivate = (ip: string) => {
    const v = ip.toLowerCase().replace(/^::ffff:/, '');
    return /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^(22[4-9]|2[3-5]\d)\./.test(v) || v === '::' || v === '::1' || /^f[cdef]/.test(v);
  };
  if (addresses.some(isPrivate)) throw new AppError('INC_SYS_001', 'That address is inside a private network.');
}

ats.get('/ats/webhooks', admin, async (c) => c.json(await db(c, async (tx) => ({
  events: EVENTS,
  webhooks: await tx.q('SELECT id, target_url, subscribed_events, is_active, created_at FROM ats_webhooks ORDER BY created_at DESC'),
  deliveries: await tx.q(`SELECT d.id, d.event_type, d.http_status, d.attempt_count, d.status, d.next_retry_at, d.response_excerpt, d.created_at, w.target_url FROM ats_webhook_deliveries d JOIN ats_webhooks w ON w.id = d.webhook_id ORDER BY d.created_at DESC LIMIT 50`),
}))));
const hook = z.object({ target_url: z.string().trim().max(500), subscribed_events: z.array(z.enum(EVENTS)).min(1, 'Choose at least one event.') });
ats.post('/ats/webhooks', admin, async (c) => {
  const b = await body(c, hook);
  await assertPublicUrl(b.target_url);
  const a = actor(c);
  const secret = `whsec_${randomToken(32)}`;
  const row = await db(c, async (tx) => {
    const w = (await tx.one('INSERT INTO ats_webhooks (tenant_id, target_url, signing_secret_enc, subscribed_events) VALUES ($1,$2,$3,$4) RETURNING id, target_url', [a.tenantId, b.target_url, encrypt(secret), b.subscribed_events]))!;
    await audit(tx, a, { type: 'integration', id: w.id, action: 'webhook_created', summary: `Added a webhook to ${new URL(b.target_url).host}` });
    return w;
  });
  return c.json({ ...row, signing_secret: secret }, 201);
});
ats.patch('/ats/webhooks/:id', admin, async (c) => {
  const b = await body(c, hook.partial().extend({ is_active: z.boolean().optional() }));
  if (b.target_url) await assertPublicUrl(b.target_url);
  await db(c, async (tx) => {
    const w = await tx.one('UPDATE ats_webhooks SET target_url = COALESCE($2, target_url), subscribed_events = COALESCE($3, subscribed_events), is_active = COALESCE($4, is_active), updated_at = NOW() WHERE id = $1 RETURNING *', [id(c), b.target_url ?? null, b.subscribed_events ?? null, b.is_active ?? null]);
    if (!w) throw notFound('Webhook');
    await audit(tx, actor(c), { type: 'integration', id: w.id, action: 'webhook_updated', summary: b.is_active === false ? `Paused the webhook to ${new URL(w.target_url).host}` : `Updated the webhook to ${new URL(w.target_url).host}` });
  });
  return c.json({ ok: true });
});
ats.delete('/ats/webhooks/:id', admin, async (c) => {
  await db(c, async (tx) => {
    const w = await tx.one('DELETE FROM ats_webhooks WHERE id = $1 RETURNING id, target_url', [id(c)]);
    if (!w) throw notFound('Webhook');
    await audit(tx, actor(c), { type: 'integration', id: w.id, action: 'webhook_removed', summary: `Removed the webhook to ${new URL(w.target_url).host}` });
  });
  return c.json({ ok: true });
});
ats.post('/ats/webhooks/:id/test', admin, async (c) => {
  const a = actor(c);
  await db(c, async (tx) => {
    const w = await tx.one('SELECT id FROM ats_webhooks WHERE id = $1 AND is_active', [id(c)]);
    if (!w) throw new AppError('INC_SYS_001', 'Turn the webhook on first.', undefined, 409);
    await emit(tx, a.tenantId, 'webhook', w.id, 'ats.webhook_requested', { webhook_id: w.id, message: 'Test event from Senoryx' });
  });
  return c.json({ ok: true }, 202);
});
ats.post('/ats/webhook-deliveries/:id/replay', admin, async (c) => {
  await db(c, async (tx) => {
    const d = await tx.one(`UPDATE ats_webhook_deliveries SET status = 'pending', attempt_count = 0, next_retry_at = NULL WHERE id = $1 AND status = 'dead_letter' RETURNING id, tenant_id`, [id(c)]);
    if (!d) throw new AppError('INC_SYS_001', 'Only a delivery that gave up can be sent again.', undefined, 409);
    await tx.q(`INSERT INTO background_jobs (tenant_id, job_type, payload_json) VALUES ($1,'deliver_ats_webhook',$2)`, [d.tenant_id, JSON.stringify({ delivery_id: d.id })]);
  });
  return c.json({ ok: true }, 202);
});

// ---- The API other hiring systems call -------------------------------------------------------
const apiKey = (scope: (typeof SCOPES)[number]): MiddlewareHandler<Env> => async (c, next) => {
  const key = c.req.header('x-api-key') ?? '';
  const k = key.startsWith('snx_') ? await withSystem((tx) => tx.one(
    `UPDATE ats_api_keys k SET last_used_at = NOW() FROM organizations o WHERE o.id = k.tenant_id AND k.key_hash = $1 AND k.revoked_at IS NULL RETURNING k.id, k.tenant_id, k.name, k.scopes, o.status`, [sha256(key)])) : undefined;
  if (!k) throw new AppError('INC_AUTH_001', 'Unknown or turned-off API key.');
  if (k.status !== 'active') throw new AppError('INC_TENANT_002');
  if (!k.scopes.includes(scope)) throw new AppError('INC_AUTH_002', `This key does not have the ${scope} permission.`);
  c.set('actor', { kind: 'api', id: k.id, name: k.name, email: '', role: 'ats_api', tenantId: k.tenant_id, isPlatformAdmin: false, source: 'ats_api', requestId: c.get('requestId') });
  await next();
};

ats.post('/ats/v1/candidates', apiKey('candidates:write'), async (c) => {
  const b = await body(c, candidateFields.extend({ job_id: z.uuid().optional(), source: z.string().trim().max(60).default('ats'), external_id: z.string().trim().min(1).max(120) }));
  const a = actor(c);
  const out = await db(c, async (tx) => {
    // Sending the same record again returns the one we already have.
    const old = await tx.one('SELECT * FROM candidates WHERE ats_source = $1 AND external_ats_ref = $2 AND deleted_at IS NULL', [b.source, b.external_id]);
    const p = old ?? await createCandidate(tx, a, b, { source: b.source, ref: b.external_id });
    const app = b.job_id ? (await apply(tx, a, p, b.job_id, 'ats_api')) ?? await tx.one('SELECT * FROM applications WHERE candidate_id = $1 AND job_id = $2', [p.id, b.job_id]) : null;
    return { created: !old, candidate_id: p.id, application_id: app?.id ?? null, match_score: app?.ai_match_score ?? null };
  });
  return c.json(out, out.created ? 201 : 200);
});
ats.get('/ats/v1/jobs', apiKey('interviews:read'), async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT j.id, j.title, j.department, j.status, (SELECT json_agg(json_build_object('id', r.id, 'title', r.title, 'ready', r.kit_status = 'approved') ORDER BY r.round_order) FROM job_rounds r WHERE r.job_id = j.id) AS rounds FROM jobs j WHERE j.deleted_at IS NULL AND j.status = 'open' ORDER BY j.title`))));
ats.post('/ats/v1/interviews/schedule', apiKey('interviews:write'), async (c) => {
  const b = await body(c, scheduleFields);
  const out = await db(c, (tx) => schedule(tx, actor(c), b, c.req.header('idempotency-key')?.slice(0, 120) ?? null));
  return c.json({ interview_id: out.interview.id, status: out.interview.status, starts_at: out.interview.scheduled_start_at, ends_at: out.interview.scheduled_end_at }, out.created ? 201 : 200);
});
ats.get('/ats/v1/interviews/:id/report', apiKey('reports:read'), async (c) => {
  const r = await db(c, (tx) => tx.one(`SELECT s.interview_id, s.candidate_id, s.job_id, s.overall_score, s.recommendation, s.strengths, s.areas_to_develop, s.submitted_at, s.human_reviewed_at AS decided_at FROM scorecards s WHERE s.interview_id = $1 ORDER BY s.submitted_at DESC LIMIT 1`, [id(c)]));
  if (!r) throw notFound('Report');
  return c.json(r);
});

// ---- Plans and billing (INR) ----------------------------------------------------------------------
ats.get('/billing', admin, async (c) => c.json(await db(c, async (tx) => ({
  subscription: await tx.one('SELECT s.status, s.current_period_start, s.current_period_end, p.* FROM subscriptions s JOIN plans p ON p.id = s.plan_id ORDER BY s.created_at DESC LIMIT 1'),
  plans: await tx.q('SELECT * FROM plans WHERE is_active ORDER BY monthly_price_inr'),
  credits: (await tx.one('SELECT COALESCE(SUM(delta_credits), 0)::int AS n FROM credit_ledger'))!.n,
  ledger: await tx.q('SELECT id, delta_credits, reason, created_at FROM credit_ledger ORDER BY created_at DESC LIMIT 20'),
  invoices: await tx.q('SELECT id, invoice_number, subtotal_inr, discount_inr, gst_inr, total_inr, status, issued_at, paid_at FROM invoices_inr ORDER BY issued_at DESC'),
  usage: await tx.one(`SELECT o.monthly_quota, (SELECT COUNT(*)::int FROM interviews WHERE status <> 'cancelled' AND created_at >= date_trunc('month', NOW())) AS used FROM organizations o WHERE o.id = $1`, [actor(c).tenantId]),
}))));

/** Asking for a plan raises an invoice with 18% GST. The plan starts once the invoice is marked paid. */
ats.post('/billing/request-plan', admin, async (c) => {
  const b = await body(c, z.object({ plan_id: z.uuid(), coupon: z.string().trim().max(40).default('') }));
  const a = actor(c);
  const inv = await db(c, async (tx) => {
    const plan = await tx.one('SELECT * FROM plans WHERE id = $1 AND is_active', [b.plan_id]);
    if (!plan) throw notFound('Plan');
    if (await tx.one(`SELECT 1 AS x FROM invoices_inr WHERE status = 'pending'`)) throw new AppError('INC_SYS_001', 'You already have an unpaid invoice. Settle that one first.', undefined, 409);
    let discount = 0, couponId: string | null = null;
    if (b.coupon) {
      const k = await tx.one('SELECT * FROM coupons WHERE code = $1 AND is_active AND redeemed_count < max_redemptions AND (valid_until IS NULL OR valid_until > NOW())', [b.coupon]);
      if (!k) throw new AppError('INC_SYS_001', 'That coupon is not valid.');
      couponId = k.id;
      discount = Math.min(plan.monthly_price_inr, k.discount_type === 'percent' ? (plan.monthly_price_inr * k.discount_value) / 100 : k.discount_value);
    }
    const net = plan.monthly_price_inr - discount, gst = Math.round(net * 18) / 100;
    const n = (await withCount(tx))!;
    const inv = (await tx.one(
      `INSERT INTO invoices_inr (tenant_id, invoice_number, coupon_id, subtotal_inr, discount_inr, gst_inr, total_inr, razorpay_order_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [a.tenantId, `SNX-${new Date().getFullYear()}-${n}`, couponId, plan.monthly_price_inr, discount.toFixed(2), gst.toFixed(2), (net + gst).toFixed(2), `plan:${plan.id}`]))!;
    await audit(tx, a, { type: 'billing', id: inv.id, action: 'plan_requested', summary: `Asked for the ${plan.name} plan (invoice ${inv.invoice_number})` });
    return inv;
  });
  return c.json(inv, 201);
});
const withCount = async (tx: any) => (await tx.one(`SELECT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)) AS n`)).n as string;

ats.get('/platform/billing', platformAdmin, async (c) => c.json(await withSystem(async (tx) => ({
  plans: await tx.q(`SELECT p.*, (SELECT COUNT(*)::int FROM subscriptions s WHERE s.plan_id = p.id AND s.status = 'active') AS customers FROM plans p ORDER BY monthly_price_inr`),
  coupons: await tx.q('SELECT * FROM coupons ORDER BY created_at DESC'),
  invoices: await tx.q('SELECT i.*, o.name AS organization FROM invoices_inr i JOIN organizations o ON o.id = i.tenant_id ORDER BY i.issued_at DESC LIMIT 100'),
}))));
const plan = z.object({ name: z.string().trim().min(2).max(60), monthly_price_inr: z.number().min(0), included_credits: z.number().int().min(0), is_active: z.boolean().default(true) });
ats.post('/platform/plans', platformAdmin, async (c) => {
  const b = await body(c, plan);
  return c.json(await withSystem((tx) => tx.one('INSERT INTO plans (code, name, monthly_price_inr, included_credits, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.name.toLowerCase().replace(/\W+/g, '-'), b.name, b.monthly_price_inr, b.included_credits, b.is_active])), 201);
});
ats.patch('/platform/plans/:id', platformAdmin, async (c) => {
  const b = await body(c, plan.omit({ is_active: true }).extend({ is_active: z.boolean() }));
  const p = await withSystem((tx) => tx.one('UPDATE plans SET name = $2, monthly_price_inr = $3, included_credits = $4, is_active = $5 WHERE id = $1 RETURNING *', [id(c), b.name, b.monthly_price_inr, b.included_credits, b.is_active]));
  if (!p) throw notFound('Plan');
  return c.json(p);
});
ats.post('/platform/coupons', platformAdmin, async (c) => {
  const b = await body(c, z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, 'Use 3 to 30 letters, numbers or dashes.'), discount_type: z.enum(['percent', 'fixed_inr']), discount_value: z.number().positive(), max_redemptions: z.number().int().min(1).default(100) })
    .refine((v) => v.discount_type !== 'percent' || v.discount_value <= 100, 'A percentage cannot be more than 100.'));
  return c.json(await withSystem((tx) => tx.one('INSERT INTO coupons (code, discount_type, discount_value, max_redemptions) VALUES ($1,$2,$3,$4) RETURNING *', [b.code, b.discount_type, b.discount_value, b.max_redemptions])), 201);
});
/** Until Razorpay is connected, payments are confirmed by hand here. */
ats.post('/platform/invoices/:id/mark-paid', platformAdmin, async (c) => {
  await withSystem(async (tx) => {
    const inv = await tx.one(`UPDATE invoices_inr SET status = 'paid', paid_at = NOW() WHERE id = $1 AND status = 'pending' RETURNING *`, [id(c)]);
    if (!inv) throw new AppError('INC_SYS_001', 'This invoice is not waiting for payment.', undefined, 409);
    const p = await tx.one('SELECT * FROM plans WHERE id::text = $1', [(inv.razorpay_order_id ?? '').replace('plan:', '')]);
    if (p) {
      await tx.q(`UPDATE subscriptions SET status = 'cancelled', updated_at = NOW() WHERE tenant_id = $1 AND status IN ('trialing','active','past_due')`, [inv.tenant_id]);
      await tx.q(`INSERT INTO subscriptions (tenant_id, plan_id, current_period_start, current_period_end) VALUES ($1,$2,NOW(),NOW() + INTERVAL '1 month')`, [inv.tenant_id, p.id]);
      await tx.q(`INSERT INTO credit_ledger (tenant_id, credit_type, delta_credits, reason, reference_type, reference_id) VALUES ($1,'general',$2,$3,'invoice',$4)`, [inv.tenant_id, p.included_credits, `${p.name} plan`, inv.id]);
    }
    if (inv.coupon_id) await tx.q('UPDATE coupons SET redeemed_count = redeemed_count + 1 WHERE id = $1', [inv.coupon_id]);
    await audit(tx, { ...actor(c), tenantId: inv.tenant_id }, { type: 'billing', id: inv.id, action: 'paid', summary: `Marked invoice ${inv.invoice_number} as paid` });
    await alert(tx, inv.tenant_id, { roles: ['org_admin'] }, { title: 'Payment received', detail: `Invoice ${inv.invoice_number} is paid${p ? ` and the ${p.name} plan is active` : ''}.`, type: 'billing', id: inv.id });
  });
  return c.json({ ok: true });
});

// ---- External experts ------------------------------------------------------------------------------
const expert = staff('external_expert');
const DOCS = ['pan', 'aadhaar_masked', 'passport', 'bank_proof'] as const;
async function myProfile(userId: string) {
  return withSystem(async (tx) => {
    await tx.q(`INSERT INTO expert_profiles (user_id, approval_status) VALUES ($1,'draft') ON CONFLICT DO NOTHING`, [userId]);
    const p = (await tx.one('SELECT * FROM expert_profiles WHERE user_id = $1', [userId]))!;
    const documents = await tx.q('SELECT id, doc_type, verification_status, created_at FROM expert_kyc_documents WHERE expert_id = $1 ORDER BY created_at DESC', [p.id]);
    const windows = (await tx.one('SELECT COUNT(*)::int AS n FROM availability_windows WHERE user_id = $1 AND is_active', [userId]))!.n;
    const ok = p.approval_status === 'approved';
    const types = new Set(documents.filter((d) => d.verification_status !== 'rejected').map((d) => d.doc_type));
    const { bank_account_encrypted, pan_encrypted, ...safe } = p;
    return {
      ...safe, has_bank: ok || Boolean(bank_account_encrypted), has_pan: Boolean(pan_encrypted), documents,
      steps: { profile: ok || Boolean(p.headline && p.primary_skills.length), bank: ok || Boolean(bank_account_encrypted && pan_encrypted), documents: ok || (types.has('pan') && types.has('bank_proof')), availability: ok || windows > 0, approved: ok },
    };
  });
}
ats.get('/experts/me', expert, async (c) => c.json(await myProfile(actor(c).id!)));
ats.put('/experts/me/profile', expert, async (c) => {
  const b = await body(c, z.object({ headline: z.string().trim().min(5, 'Describe your work in a few words.').max(160), years_experience: z.number().min(0).max(60), primary_skills: z.array(z.string().trim().min(1).max(60)).min(1, 'Add at least one skill.').max(20) }));
  await withSystem((tx) => tx.q('UPDATE expert_profiles SET headline = $2, years_experience = $3, primary_skills = $4, updated_at = NOW() WHERE user_id = $1', [actor(c).id, b.headline, b.years_experience, b.primary_skills]));
  return c.json({ ok: true });
});
ats.put('/experts/me/bank', expert, async (c) => {
  const b = await body(c, z.object({
    account_number: z.string().trim().regex(/^\d{9,18}$/, 'Enter 9 to 18 digits.'), ifsc_code: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC code.'), pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'Enter a valid PAN.'),
  }));
  await withSystem((tx) => tx.q('UPDATE expert_profiles SET bank_account_encrypted = $2, ifsc_code = $3, pan_encrypted = $4, updated_at = NOW() WHERE user_id = $1', [actor(c).id, encrypt(b.account_number), b.ifsc_code, encrypt(b.pan)]));
  return c.json({ ok: true });
});
ats.post('/experts/me/documents', expert, async (c) => {
  const type = z.enum(DOCS).parse(c.req.query('type'));
  const f = await upload(c, ['pdf', 'png', 'jpg', 'jpeg']);
  const key = await store('platform', `kyc/${actor(c).id}`, f);
  await withSystem((tx) => tx.q('INSERT INTO expert_kyc_documents (expert_id, doc_type, s3_bucket, s3_key) SELECT id, $2, $3, $4 FROM expert_profiles WHERE user_id = $1', [actor(c).id, type, config.bucket, key]));
  return c.json({ ok: true }, 201);
});
ats.post('/experts/me/submit', expert, async (c) => {
  const p = await myProfile(actor(c).id!);
  if (!p.steps.profile || !p.steps.bank || !p.steps.documents || !p.steps.availability) throw new AppError('INC_SYS_001', 'Finish the earlier steps first.', undefined, 409);
  await withSystem((tx) => tx.q(`UPDATE expert_profiles SET approval_status = 'in_review', onboarding_step = 5, updated_at = NOW() WHERE user_id = $1 AND approval_status IN ('draft','rejected')`, [actor(c).id]));
  return c.json({ ok: true });
});
ats.get('/experts/me/payouts', expert, async (c) => c.json(await withSystem(async (tx) => ({
  totals: await tx.one(`SELECT COALESCE(SUM(net_payable_inr) FILTER (WHERE p.status = 'paid'), 0) AS paid, COALESCE(SUM(net_payable_inr) FILTER (WHERE p.status = 'processing'), 0) AS processing, COUNT(*)::int AS interviews FROM expert_payouts p JOIN expert_profiles e ON e.id = p.expert_id WHERE e.user_id = $1`, [actor(c).id]),
  rows: await tx.q(`SELECT p.id, p.invoice_number, p.amount_inr, p.tds_inr, p.net_payable_inr, p.status, p.paid_at, p.created_at, j.title AS job FROM expert_payouts p JOIN expert_profiles e ON e.id = p.expert_id LEFT JOIN interviews i ON i.id = p.interview_id LEFT JOIN jobs j ON j.id = i.job_id WHERE e.user_id = $1 ORDER BY p.created_at DESC`, [actor(c).id]),
}))));

ats.get('/platform/experts', platformAdmin, async (c) => c.json(await withSystem(async (tx) => ({
  experts: await tx.q(`SELECT e.id, e.headline, e.years_experience, e.primary_skills, e.approval_status, e.payout_rate_inr, u.full_name, u.email,
      COALESCE((SELECT json_agg(json_build_object('id', d.id, 'type', d.doc_type, 'status', d.verification_status) ORDER BY d.created_at) FROM expert_kyc_documents d WHERE d.expert_id = e.id), '[]') AS documents
      FROM expert_profiles e JOIN users u ON u.id = e.user_id ORDER BY (e.approval_status = 'in_review') DESC, u.full_name`),
  payouts: await tx.q(`SELECT p.*, u.full_name FROM expert_payouts p JOIN expert_profiles e ON e.id = p.expert_id JOIN users u ON u.id = e.user_id ORDER BY (p.status = 'processing') DESC, p.created_at DESC LIMIT 100`),
}))));
ats.get('/platform/kyc/:id', platformAdmin, async (c) => {
  const d = await withSystem((tx) => tx.one('SELECT * FROM expert_kyc_documents WHERE id = $1', [id(c)]));
  if (!d) throw notFound('File');
  const ext = d.s3_key.split('.').pop();
  return send(c, await readStored(d.s3_key), `${d.doc_type}.${ext}`, ext === 'pdf' ? 'application/pdf' : `image/${ext === 'jpg' ? 'jpeg' : ext}`);
});
ats.patch('/platform/experts/:id', platformAdmin, async (c) => {
  const b = await body(c, z.object({ approval_status: z.enum(['approved', 'rejected', 'suspended']).optional(), payout_rate_inr: z.number().int().min(0).max(100000).optional() }));
  await withSystem(async (tx) => {
    const e = await tx.one('UPDATE expert_profiles SET approval_status = COALESCE($2, approval_status), payout_rate_inr = COALESCE($3, payout_rate_inr), updated_at = NOW() WHERE id = $1 RETURNING id', [id(c), b.approval_status ?? null, b.payout_rate_inr ?? null]);
    if (!e) throw notFound('Expert');
    if (b.approval_status === 'approved' || b.approval_status === 'rejected') await tx.q(`UPDATE expert_kyc_documents SET verification_status = $2, reviewed_by = $3, reviewed_at = NOW() WHERE expert_id = $1 AND verification_status = 'pending'`, [e.id, b.approval_status === 'approved' ? 'verified' : 'rejected', actor(c).id]);
  });
  return c.json({ ok: true });
});
/** Records that a bank transfer was made elsewhere. No money moves from here. */
ats.post('/platform/payouts/:id/mark-paid', platformAdmin, async (c) => {
  const p = await withSystem((tx) => tx.one(`UPDATE expert_payouts SET status = 'paid', paid_at = NOW() WHERE id = $1 AND status = 'processing' RETURNING id`, [id(c)]));
  if (!p) throw new AppError('INC_SYS_001', 'This payout is not waiting.', undefined, 409);
  return c.json({ ok: true });
});
