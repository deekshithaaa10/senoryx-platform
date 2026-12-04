import { z } from 'zod';
import { config, isLocal } from '../../packages/server-kit/config.ts';
import { matchesHash, saltedHash, sha256, sixDigits } from '../../packages/server-kit/crypto.ts';
import { withSystem, withTenant } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import {
  ROLE_LABEL, STAFF_COOKIE, CANDIDATE_COOKIE, actor, body, candidate, clientIp, db, endSession, id, platformAdmin, service, staff, startSession,
  type Ctx,
} from '../../packages/server-kit/http.ts';
import { sendLoginCode } from '../../packages/server-kit/providers.ts';
import { alert, audit } from '../../packages/server-kit/records.ts';

export const identity = service();

const email = z.email('Enter a valid email address.').trim().toLowerCase();
const code = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.');
export const phone = z.string().trim().transform((v) => v.replace(/[\s()-]/g, '')).pipe(z.string().regex(/^(\+[1-9]\d{7,14})?$/, 'Use the international format, like +919812345678.')).transform((v) => v || null);

// ---- One-time codes ---------------------------------------------------------
async function issueCode(to: string, purpose: 'login' | 'candidate_room_join', tenantId: string | null, interviewId: string | null) {
  const value = sixDigits();
  const allowed = await withSystem(async (tx) => {
    const recent = await tx.one(
      `SELECT COUNT(*)::int AS n FROM otp_verifications WHERE target_email = $1 AND purpose = $2 AND created_at > NOW() - INTERVAL '10 minutes'`, [to, purpose]);
    if (recent!.n >= 5) return false;
    await tx.q(
      `INSERT INTO otp_verifications (tenant_id, target_email, purpose, interview_id, code_hash, expires_at)
       VALUES ($1,$2,$3,$4,$5, NOW() + INTERVAL '10 minutes')`, [tenantId, to, purpose, interviewId, saltedHash(value)]);
    return true;
  });
  if (!allowed) throw new AppError('INC_AUTH_004', 'Too many codes requested. Wait 10 minutes and try again.');
  await sendLoginCode(to, value);
  return isLocal ? value : undefined; // on your own machine there is no mailbox, so the page shows it
}

async function checkCode(to: string, purpose: string, given: string, interviewId: string | null) {
  // The attempt is counted and committed before any error is raised.
  const result = await withSystem(async (tx) => {
    const otp = await tx.one(
      `SELECT *, expires_at < NOW() AS expired FROM otp_verifications
        WHERE target_email = $1 AND purpose = $2 AND interview_id IS NOT DISTINCT FROM $3::uuid AND verified_at IS NULL
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [to, purpose, interviewId]);
    if (!otp) return 'wrong';
    if (otp.attempts >= otp.max_attempts) return 'locked';
    if (otp.expired) return 'expired';
    const ok = matchesHash(given, otp.code_hash);
    await tx.q('UPDATE otp_verifications SET attempts = attempts + 1, verified_at = CASE WHEN $2 THEN NOW() END WHERE id = $1', [otp.id, ok]);
    return ok ? 'ok' : 'wrong';
  });
  if (result === 'locked') throw new AppError('INC_AUTH_004', 'Too many wrong codes. Request a new code.');
  if (result === 'expired') throw new AppError('INC_AUTH_003', 'That code has expired. Request a new one.');
  if (result === 'wrong') throw new AppError('INC_AUTH_003', 'That code is not right. Check it and try again.');
}

const WORKSPACES = `SELECT m.tenant_id, m.role, m.status, o.name AS organization FROM organization_memberships m
  JOIN organizations o ON o.id = m.tenant_id AND o.deleted_at IS NULL AND o.status IN ('active','provisioning')
  WHERE m.user_id = $1 AND m.status IN ('active','invited')
  ORDER BY array_position(ARRAY['org_admin','recruiter','internal_interviewer','external_expert','ai_operator'], m.role), o.name`;

identity.post('/auth/otp/send', async (c) => {
  const b = await body(c, z.object({ email }));
  const user = await withSystem((tx) => tx.one(`SELECT id FROM users WHERE email = $1 AND status IN ('active','invited')`, [b.email]));
  // Same answer whether or not the account exists, so nobody can probe for emails.
  const devCode = user ? await issueCode(b.email, 'login', null, null) : undefined;
  return c.json({ ok: true, devCode });
});

identity.post('/auth/otp/verify', async (c) => {
  const b = await body(c, z.object({ email, code }));
  await checkCode(b.email, 'login', b.code, null);
  const claims = await withSystem(async (tx) => {
    const u = (await tx.one(`UPDATE users SET last_login_at = NOW(), status = 'active' WHERE email = $1 AND status IN ('active','invited') RETURNING *`, [b.email]))!;
    const spaces = await tx.q(WORKSPACES, [u.id]);
    await tx.q(`UPDATE organization_memberships SET status = 'active', accepted_at = NOW() WHERE user_id = $1 AND status = 'invited'`, [u.id]);
    if (!u.is_platform_admin && !spaces.length) throw new AppError('INC_AUTH_002', 'Your account is not part of an active organization. Ask your admin to invite you.');
    return u.is_platform_admin ? { sub: u.id } : { sub: u.id, tid: spaces[0].tenant_id, role: spaces[0].role };
  });
  await startSession(c, STAFF_COOKIE, claims);
  return c.json({ ok: true });
});

identity.post('/auth/logout', (c) => { endSession(c, STAFF_COOKIE); return c.json({ ok: true }); });

identity.post('/auth/switch', staff(), async (c) => {
  const b = await body(c, z.object({ tenant_id: z.uuid(), role: z.string() }));
  const ok = await withSystem((tx) => tx.one(
    `SELECT 1 AS ok FROM organization_memberships WHERE user_id = $1 AND tenant_id = $2 AND role = $3 AND status = 'active'`, [actor(c).id, b.tenant_id, b.role]));
  if (!ok) throw new AppError('INC_AUTH_005');
  await startSession(c, STAFF_COOKIE, { sub: actor(c).id, tid: b.tenant_id, role: b.role });
  return c.json({ ok: true });
});

identity.get('/me', staff(), async (c) => {
  const a = actor(c);
  return c.json(await withSystem(async (tx) => ({
    ...(await tx.one('SELECT id, full_name, email, phone_e164, timezone FROM users WHERE id = $1', [a.id])),
    role: a.role, role_label: ROLE_LABEL[a.role], tenant_id: a.tenantId || null,
    organization: a.tenantId ? (await tx.one('SELECT name FROM organizations WHERE id = $1', [a.tenantId]))!.name : 'Senoryx',
    workspaces: (await tx.q(WORKSPACES, [a.id])).map((w) => ({ ...w, role_label: ROLE_LABEL[w.role] })),
    local: isLocal,
  })));
});

identity.patch('/me', staff(), async (c) => {
  const b = await body(c, z.object({ full_name: z.string().trim().min(2).max(120), phone_e164: phone.optional() }));
  await withSystem((tx) => tx.q('UPDATE users SET full_name = $2, phone_e164 = $3, updated_at = NOW() WHERE id = $1', [actor(c).id, b.full_name, b.phone_e164 ?? null]));
  return c.json({ ok: true });
});

/** Sample accounts for the sign-in page. Exists only when running on your own machine. */
identity.get('/auth/demo-accounts', async (c) => {
  if (!isLocal) throw notFound('Page');
  const rows = await withSystem((tx) => tx.q(
    `SELECT DISTINCT ON (u.email) u.full_name, u.email, COALESCE(m.role, 'platform_admin') AS role, COALESCE(o.name, 'Senoryx') AS organization
       FROM users u LEFT JOIN organization_memberships m ON m.user_id = u.id AND m.status = 'active' LEFT JOIN organizations o ON o.id = m.tenant_id
      WHERE u.email LIKE '%.example' AND (m.id IS NOT NULL OR u.is_platform_admin) ORDER BY u.email, m.created_at`));
  const order = ['org_admin', 'recruiter', 'internal_interviewer', 'external_expert', 'platform_admin'];
  return c.json(rows.sort((x, y) => order.indexOf(x.role) - order.indexOf(y.role) || x.organization.localeCompare(y.organization) * -1).map((r) => ({ ...r, role_label: ROLE_LABEL[r.role] })));
});

// ---- Candidate sign-in from an interview link -------------------------------
async function invite(token: string) {
  const p = await withSystem((tx) => tx.one(
    `SELECT p.tenant_id, p.interview_id, c.id AS candidate_id, c.full_name, c.email, c.erased_at, j.title AS job, o.name AS organization, o.status AS org_status,
            i.scheduled_start_at, i.scheduled_end_at, i.status, i.interview_mode
       FROM interview_participants p JOIN candidates c ON c.id = p.candidate_id JOIN interviews i ON i.id = p.interview_id
       JOIN jobs j ON j.id = i.job_id JOIN organizations o ON o.id = p.tenant_id
      WHERE p.invite_token_hash = $1 AND c.deleted_at IS NULL`, [sha256(token)]));
  if (!p) throw notFound('This interview link');
  if (p.erased_at) throw new AppError('INC_CAND_004');
  if (p.org_status === 'suspended') throw new AppError('INC_TENANT_002');
  return p;
}
const mask = (e: string) => e.replace(/^(.).*(@.*)$/, '$1•••$2');

identity.get('/candidate-auth/:token', async (c) => {
  const p = await invite(c.req.param('token'));
  return c.json({
    first_name: p.full_name.split(' ')[0], email: mask(p.email), job: p.job, organization: p.organization,
    starts_at: p.scheduled_start_at, ends_at: p.scheduled_end_at, status: p.status,
  });
});
identity.post('/candidate-auth/:token/send', async (c) => {
  const p = await invite(c.req.param('token'));
  return c.json({ ok: true, devCode: await issueCode(p.email, 'candidate_room_join', p.tenant_id, p.interview_id) });
});
identity.post('/candidate-auth/:token/verify', async (c) => {
  const b = await body(c, z.object({ code }));
  const p = await invite(c.req.param('token'));
  await checkCode(p.email, 'candidate_room_join', b.code, p.interview_id);
  await withTenant(p.tenant_id, async (tx) => {
    await tx.q('UPDATE candidates SET otp_verified = TRUE WHERE id = $1', [p.candidate_id]);
    await audit(tx, { kind: 'candidate', id: p.candidate_id, name: p.full_name, email: p.email, role: 'candidate', tenantId: p.tenant_id, isPlatformAdmin: false, source: 'ui', ip: clientIp(c) },
      { type: 'candidate', id: p.candidate_id, action: 'verified', summary: 'Confirmed their email with a one-time code' });
  });
  await startSession(c, CANDIDATE_COOKIE, { sub: p.candidate_id, tid: p.tenant_id }, 24);
  return c.json({ ok: true, interview_id: p.interview_id });
});
identity.post('/candidate/logout', (c) => { endSession(c, CANDIDATE_COOKIE); return c.json({ ok: true }); });

/** Consent is added as a new row every time, including when it is withdrawn. */
identity.post('/candidate/consent', candidate, async (c) => {
  const b = await body(c, z.object({
    interview_id: z.uuid(),
    consents: z.array(z.object({ type: z.enum(['recording_transcription', 'ai_face_anti_spoof', 'data_processing_dpdp', 'gdpr_privacy']), granted: z.boolean() })).min(1),
  }));
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await tx.one('SELECT id FROM interviews WHERE id = $1 AND candidate_id = $2', [b.interview_id, a.id]);
    if (!iv) throw notFound('Interview');
    for (const x of b.consents) {
      await tx.q(
        `INSERT INTO consent_records (tenant_id, subject_type, subject_id, interview_id, consent_type, policy_version, granted, ip_address, user_agent)
         VALUES ($1,'candidate',$2,$3,$4,$5,$6,$7,$8)`,
        [a.tenantId, a.id, b.interview_id, x.type, config.consentPolicyVersion, x.granted, a.ip ?? null, (c.req.header('user-agent') ?? '').slice(0, 300)]);
    }
    const yes = b.consents.filter((x) => x.granted).length;
    await audit(tx, a, { type: 'candidate', id: a.id!, action: 'consent_recorded', summary: yes === b.consents.length ? 'Gave consent to join the interview' : 'Declined or withdrew consent', after: b.consents });
  });
  return c.json({ ok: true });
});

// ---- Team --------------------------------------------------------------------
const roleEnum = z.enum(['org_admin', 'recruiter', 'internal_interviewer', 'external_expert']);

/** Names for pickers: interviewer lists, hand-offs. */
identity.get('/team', staff('org_admin', 'recruiter', 'internal_interviewer', 'external_expert'), async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT DISTINCT ON (u.full_name, u.id) u.id, u.full_name, m.role, (m.role <> 'external_expert' OR e.approval_status = 'approved') AS can_interview FROM organization_memberships m JOIN users u ON u.id = m.user_id LEFT JOIN expert_profiles e ON e.user_id = u.id
    WHERE m.status = 'active' AND u.status = 'active' ORDER BY u.full_name, u.id`))));

identity.get('/memberships', staff('org_admin', 'recruiter'), async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT m.id, m.role, m.status, m.invited_at, m.accepted_at, u.id AS user_id, u.full_name, u.email, u.last_login_at
     FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE m.status <> 'revoked' ORDER BY u.full_name`))));

async function addMember(c: Ctx, tenantId: string, b: { full_name: string; email: string; role: string }) {
  return withSystem(async (tx) => {
    const u = (await tx.one(
      `INSERT INTO users (email, full_name, status) VALUES ($1,$2,'invited') ON CONFLICT (email) DO UPDATE SET updated_at = NOW() RETURNING id, full_name`, [b.email, b.full_name]))!;
    const m = (await tx.one(
      `INSERT INTO organization_memberships (tenant_id, user_id, role, status, invited_by, invited_at) VALUES ($1,$2,$3,'invited',$4,NOW())
       ON CONFLICT (tenant_id, user_id, role) DO UPDATE SET status = CASE WHEN organization_memberships.status = 'active' THEN 'active' ELSE 'invited' END, updated_at = NOW() RETURNING *`,
      [tenantId, u.id, b.role, actor(c).id]))!;
    if (b.role === 'external_expert') await tx.q('INSERT INTO expert_profiles (user_id, approval_status) VALUES ($1, $2) ON CONFLICT DO NOTHING', [u.id, 'draft']);
    await audit(tx, { ...actor(c), tenantId }, { type: 'member', id: m.id, action: 'invited', summary: `Invited ${u.full_name} as ${ROLE_LABEL[b.role].toLowerCase()}` });
    await tx.q(
      `INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_name, payload_json) VALUES ($1,'member',$2,'comms.message_requested',$3)`,
      [tenantId, m.id, JSON.stringify({
        trigger: 'team_invite', channel: 'email', recipient: b.email, key: `team:${m.id}:${Date.now()}`, subject: 'You have been invited to Senoryx',
        body: `${actor(c).name} invited you to join as ${ROLE_LABEL[b.role].toLowerCase()}.\n\nSign in with this email address: ${config.webOrigin}/login`,
      })]);
    return m;
  });
}

identity.post('/memberships', staff('org_admin'), async (c) => {
  const b = await body(c, z.object({ full_name: z.string().trim().min(2).max(120), email, role: roleEnum }));
  return c.json(await addMember(c, actor(c).tenantId, b), 201);
});

identity.patch('/memberships/:id', staff('org_admin'), async (c) => {
  const b = await body(c, z.object({ role: roleEnum.optional(), status: z.enum(['active', 'suspended', 'revoked']).optional() }));
  await db(c, async (tx) => {
    const m = await tx.one('SELECT m.*, u.full_name FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE m.id = $1 FOR UPDATE OF m', [id(c)]);
    if (!m) throw notFound('Member');
    const losesAdmin = m.role === 'org_admin' && m.status === 'active' && ((b.role && b.role !== 'org_admin') || (b.status && b.status !== 'active'));
    if (losesAdmin) {
      const others = await tx.one(`SELECT COUNT(*)::int AS n FROM organization_memberships WHERE role = 'org_admin' AND status = 'active' AND id <> $1`, [m.id]);
      if (!others!.n) throw new AppError('INC_SYS_001', 'This is the only admin. Make someone else an admin first.', undefined, 409);
    }
    await tx.q('UPDATE organization_memberships SET role = COALESCE($2, role), status = COALESCE($3, status), updated_at = NOW() WHERE id = $1', [m.id, b.role ?? null, b.status ?? null]);
    if (b.role === 'external_expert') await tx.q('INSERT INTO expert_profiles (user_id, approval_status) VALUES ($1, $2) ON CONFLICT DO NOTHING', [m.user_id, 'draft']);
    const what = b.role && b.role !== m.role ? `Changed ${m.full_name} to ${ROLE_LABEL[b.role].toLowerCase()}`
      : b.status === 'revoked' ? `Removed ${m.full_name} from the team` : b.status === 'suspended' ? `Suspended ${m.full_name}` : `Reactivated ${m.full_name}`;
    await audit(tx, actor(c), { type: 'member', id: m.id, action: 'updated', summary: what, before: { role: m.role, status: m.status }, after: b });
  });
  return c.json({ ok: true });
});

// ---- Organization settings ----------------------------------------------------
identity.get('/tenant-settings', staff('org_admin', 'recruiter'), async (c) => c.json(await db(c, (tx) => tx.one(
  `SELECT s.*, o.name, o.industry, o.billing_email, o.gstin, o.monthly_quota FROM tenant_settings s JOIN organizations o ON o.id = s.tenant_id`))));

identity.patch('/tenant-settings', staff('org_admin'), async (c) => {
  const b = await body(c, z.object({
    retention_days: z.number().int().min(7).max(3650).optional(), require_dpdp_consent: z.boolean().optional(), require_anti_spoof: z.boolean().optional(),
    name: z.string().trim().min(2).max(120).optional(), billing_email: email.nullable().optional(),
    gstin: z.string().trim().toUpperCase().regex(/^(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d])?$/, 'Enter a valid 15-character GSTIN.').optional(),
  }));
  const a = actor(c);
  await db(c, async (tx) => {
    const before = await tx.one('SELECT retention_days, require_dpdp_consent, require_anti_spoof FROM tenant_settings');
    await tx.q(
      `UPDATE tenant_settings SET retention_days = COALESCE($1, retention_days), require_dpdp_consent = COALESCE($2, require_dpdp_consent),
         require_anti_spoof = COALESCE($3, require_anti_spoof), updated_at = NOW()`, [b.retention_days ?? null, b.require_dpdp_consent ?? null, b.require_anti_spoof ?? null]);
    await tx.q('UPDATE organizations SET name = COALESCE($2, name), billing_email = COALESCE($3, billing_email), gstin = COALESCE($4, gstin), updated_at = NOW() WHERE id = $1',
      [a.tenantId, b.name ?? null, b.billing_email ?? null, b.gstin ?? null]);
    await audit(tx, a, { type: 'compliance', id: a.tenantId, action: 'updated', summary: b.retention_days ? `Set data retention to ${b.retention_days} days` : 'Updated organization settings', before, after: b });
  });
  return c.json({ ok: true });
});

// ---- Platform admin: customer organizations -------------------------------------
identity.get('/organizations', platformAdmin, async (c) => c.json(await withSystem((tx) => tx.q(
  `SELECT o.*, p.name AS plan,
          (SELECT COUNT(*)::int FROM interviews i WHERE i.tenant_id = o.id AND i.status <> 'cancelled' AND i.created_at >= date_trunc('month', NOW())) AS interviews_this_month,
          (SELECT COUNT(DISTINCT user_id)::int FROM organization_memberships m WHERE m.tenant_id = o.id AND m.status = 'active') AS members
     FROM organizations o LEFT JOIN LATERAL (SELECT plan_id FROM subscriptions s WHERE s.tenant_id = o.id ORDER BY created_at DESC LIMIT 1) s ON TRUE LEFT JOIN plans p ON p.id = s.plan_id
    WHERE o.deleted_at IS NULL ORDER BY o.created_at`))));

identity.post('/organizations', platformAdmin, async (c) => {
  const b = await body(c, z.object({
    name: z.string().trim().min(2).max(120), industry: z.string().trim().max(80).optional(), monthly_quota: z.number().int().min(1).max(100000).default(500),
    admin_name: z.string().trim().min(2).max(120), admin_email: email,
  }));
  const org = await withSystem(async (tx) => {
    const base = b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'org';
    const taken = (await tx.q('SELECT slug FROM organizations WHERE slug LIKE $1', [base + '%'])).map((r) => r.slug);
    let slug = base; for (let n = 2; taken.includes(slug); n++) slug = `${base}-${n}`;
    const o = (await tx.one('INSERT INTO organizations (name, slug, industry, monthly_quota, billing_email) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.name, slug, b.industry ?? null, b.monthly_quota, b.admin_email]))!;
    await setUpTenant(tx, o.id);
    await audit(tx, { ...actor(c), tenantId: o.id }, { type: 'organization', id: o.id, action: 'created', summary: `Created the ${o.name} workspace` });
    return o;
  });
  await addMember(c, org.id, { full_name: b.admin_name, email: b.admin_email, role: 'org_admin' });
  return c.json(org, 201);
});

identity.patch('/organizations/:id', platformAdmin, async (c) => {
  const b = await body(c, z.object({ status: z.enum(['active', 'suspended']).optional(), monthly_quota: z.number().int().min(1).max(100000).optional() }));
  await withSystem(async (tx) => {
    const o = await tx.one('UPDATE organizations SET status = COALESCE($2, status), monthly_quota = COALESCE($3, monthly_quota), updated_at = NOW() WHERE id = $1 RETURNING *', [id(c), b.status ?? null, b.monthly_quota ?? null]);
    if (!o) throw notFound('Organization');
    await audit(tx, { ...actor(c), tenantId: o.id }, { type: 'organization', id: o.id, action: 'updated', summary: b.status ? `Set the workspace to ${b.status}` : `Set the monthly interview limit to ${b.monthly_quota}`, after: b });
    if (b.monthly_quota) await alert(tx, o.id, { roles: ['org_admin'] }, { title: 'Interview limit changed', detail: `Your monthly limit is now ${b.monthly_quota} interviews.` });
  });
  return c.json({ ok: true });
});

/** Default settings and notification rules for a new organization. */
export async function setUpTenant(tx: import('../../packages/server-kit/db.ts').Tx, tenantId: string) {
  await tx.q('INSERT INTO tenant_settings (tenant_id) VALUES ($1)', [tenantId]);
  for (const [t, sms, wa] of [['candidate_invite', true, true], ['reminder_1h', true, true], ['scheduling_conflict', false, false], ['overdue_feedback', false, false], ['scorecard_ready', false, false], ['invite_bounced', true, false]]) {
    await tx.q('INSERT INTO notification_rules (tenant_id, trigger_event, sms_enabled, whatsapp_enabled) VALUES ($1,$2,$3,$4)', [tenantId, t, sms, wa]);
  }
}
