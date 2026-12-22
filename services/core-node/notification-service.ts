import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isLocal } from '../../packages/server-kit/config.ts';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { HIRING, actor, body, db, id, internal, service, staff } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { alert, audit, emit, phoneBlocked } from '../../packages/server-kit/records.ts';
import { LONGEST_TEXT, REPLIED_STOP, confirmTopic, fromAmazon, fromTwilio, twilioReason } from '../../packages/server-kit/senders.ts';
import { sendInvite } from './interviews-room-service.ts';

export const notifications = service();
const hiring = staff(...HIRING);
const member = staff('org_admin', 'recruiter', 'internal_interviewer', 'external_expert', 'ai_operator');

notifications.get('/alerts', member, async (c) => c.json(await db(c, async (tx) => ({
  unread: (await tx.one('SELECT COUNT(*)::int AS n FROM alerts WHERE recipient_user_id = $1 AND read_at IS NULL', [actor(c).id]))!.n,
  rows: await tx.q('SELECT * FROM alerts WHERE recipient_user_id = $1 ORDER BY (read_at IS NULL) DESC, created_at DESC LIMIT 100', [actor(c).id]),
}))));
notifications.patch('/alerts/:id/read', member, async (c) => {
  const mine = await db(c, (tx) => tx.one('UPDATE alerts SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND recipient_user_id = $2 RETURNING id', [id(c), actor(c).id]));
  if (!mine) throw notFound('Alert');
  return c.json({ ok: true });
});
notifications.post('/alerts/read-all', member, async (c) => {
  await db(c, (tx) => tx.q('UPDATE alerts SET read_at = NOW() WHERE recipient_user_id = $1 AND read_at IS NULL', [actor(c).id]));
  return c.json({ ok: true });
});

notifications.get('/notification-rules', hiring, async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT * FROM notification_rules ORDER BY array_position(ARRAY['candidate_invite','reminder_1h','invite_bounced','scheduling_conflict','overdue_feedback','scorecard_ready'], trigger_event)`))));
notifications.put('/notification-rules/:id', staff('org_admin'), async (c) => {
  const b = await body(c, z.object({ email_enabled: z.boolean(), sms_enabled: z.boolean(), whatsapp_enabled: z.boolean(), in_app_enabled: z.boolean(), fallback_enabled: z.boolean().optional() }));
  await db(c, async (tx) => {
    const r = await tx.one('UPDATE notification_rules SET email_enabled = $2, sms_enabled = $3, whatsapp_enabled = $4, in_app_enabled = $5, fallback_enabled = COALESCE($6, fallback_enabled), updated_at = NOW() WHERE id = $1 RETURNING *', [id(c), b.email_enabled, b.sms_enabled, b.whatsapp_enabled, b.in_app_enabled, b.fallback_enabled ?? null]);
    if (!r) throw notFound('Rule');
    await audit(tx, actor(c), { type: 'comms', id: r.id, action: 'updated', summary: `Changed how "${r.trigger_event.replaceAll('_', ' ')}" messages are sent`, after: b });
  });
  return c.json({ ok: true });
});

notifications.get('/notification-deliveries', hiring, async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT d.id, d.trigger_event, d.channel, d.recipient_address, d.subject, d.status, d.error_detail, d.entity_type, d.entity_id, d.created_at, d.attempt_count FROM notification_deliveries d ORDER BY d.created_at DESC LIMIT 200`))));

/**
 * Whether another invitation to the same interview was asked for after this one, and arrived or is on its way. It reads
 * the requests, because a delivery only exists once the worker has started on it. The other channels of the same
 * invitation carry the same link, so they do not count.
 */
const newerInvitation = (tx: Tx, d: any) => tx.one(
  `SELECT 1 AS x FROM outbox_events e LEFT JOIN notification_deliveries n ON n.idempotency_key = e.payload_json->>'key'
    WHERE e.aggregate_id = $1 AND e.event_name = 'comms.message_requested' AND e.payload_json->>'trigger' = 'candidate_invite' AND NOT starts_with(e.payload_json->>'key', $2)
      AND e.created_at > COALESCE((SELECT o.created_at FROM outbox_events o WHERE o.aggregate_id = $1 AND o.payload_json->>'key' = $3), (SELECT created_at FROM notification_deliveries WHERE id = $4))
      AND (n.id IS NULL OR n.status IN ('queued', 'sent', 'delivered') OR EXISTS (SELECT 1 FROM background_jobs b WHERE b.idempotency_key = 'msg:' || n.idempotency_key AND b.status IN ('queued', 'running', 'retrying')))`,
  [d.entity_id, d.idempotency_key.replace(/[^:]*$/, ''), d.idempotency_key, d.id]);

/**
 * The candidate that a message is about, whether it names them or their interview or scorecard. They are held until this
 * transaction is over, so an erasure waits for it. Take this lock before any other, as an erasure does.
 */
export const holdCandidate = (tx: Tx, about: string | null) => tx.one(
  `SELECT id, full_name, erased_at FROM candidates WHERE id IN (SELECT $1::uuid UNION SELECT candidate_id FROM interviews WHERE id = $1 UNION SELECT candidate_id FROM scorecards WHERE id = $1) FOR SHARE`, [about]);

/** Retrying an invitation makes a new private link, because the old one was never stored. */
notifications.post('/notification-deliveries/:id/retry', hiring, async (c) => {
  const a = actor(c);
  await db(c, async (tx) => {
    await holdCandidate(tx, (await tx.one('SELECT entity_id FROM notification_deliveries WHERE id = $1', [id(c)]))?.entity_id ?? null);
    const d = await tx.one('SELECT * FROM notification_deliveries WHERE id = $1 FOR UPDATE', [id(c)]); // two quick clicks wait for each other
    if (!d) throw notFound('Message');
    if (!['bounced', 'failed'].includes(d.status)) throw new AppError('INC_SYS_001', 'This message was already sent.', undefined, 409);
    if (d.trigger_event !== 'candidate_invite') throw new AppError('INC_SYS_001', 'Only interview invitations can be sent again from here.', undefined, 409);
    const open = await tx.one(`SELECT 1 AS x FROM interviews WHERE id = $1 AND status IN ('invited', 'scheduled', 'reschedule_requested') AND scheduled_start_at > NOW() FOR UPDATE`, [d.entity_id]);
    if (!open) throw new AppError('INC_SYS_001', 'This interview has started, ended or been cancelled, so there is no link to send.', undefined, 409);
    if (await newerInvitation(tx, d)) throw new AppError('INC_SYS_001', 'A newer invitation has gone out since. To send one more, open the interview.', undefined, 409);
    // Undoes the new link too, so the one they have keeps working.
    if (!await sendInvite(tx, a.tenantId, d.entity_id, 'resend')) throw new AppError('INC_SYS_001', 'Nothing was sent, because no channel that is turned on for invitations can reach this person. Their link is the same as before. Check their email address and phone number, or turn on another channel under Alerts.', undefined, 409);
    await audit(tx, a, { type: 'comms', id: d.id, action: 'retried', summary: `Sent the interview invitation again` });
  });
  return c.json({ ok: true });
});

notifications.post('/notifications/send', hiring, async (c) => {
  const b = await body(c, z.object({
    candidate_id: z.uuid(), channels: z.array(z.enum(['email', 'sms', 'whatsapp'])).min(1, 'Choose at least one channel.'),
    subject: z.string().trim().max(200).default(''), message: z.string().trim().min(3, 'Write a message.').max(3000),
  }));
  if (b.channels.includes('email') && !b.subject) throw new AppError('INC_SYS_001', 'An email needs a subject.');
  if (b.channels.includes('sms') && b.message.length > LONGEST_TEXT) throw new AppError('INC_SYS_001', 'A text message can have up to 1,600 characters. Make it shorter, or send it by email.');
  const a = actor(c);
  await db(c, async (tx) => {
    const p = await tx.one('SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL AND erased_at IS NULL FOR SHARE', [b.candidate_id]); // an erasure waits
    if (!p) throw new AppError('INC_CAND_002');
    if (b.channels.some((x) => x !== 'email') && !p.phone_e164) throw new AppError('INC_SYS_001', `${p.full_name} has no phone number. Add one, or send an email.`);
    for (const channel of b.channels) {
      const no = channel !== 'email' && await phoneBlocked(tx, actor(c).tenantId, { phone: p.phone_e164, channel, trigger: 'manual' });
      if (no) throw new AppError('INC_SYS_001', no);
    }
    const key = randomUUID();
    for (const channel of new Set(b.channels)) {
      await emit(tx, a.tenantId, 'candidate', p.id, 'comms.message_requested', { trigger: 'manual', channel, recipient: channel === 'email' ? p.email : p.phone_e164, subject: channel === 'email' ? b.subject : null, body: b.message, key: `manual:${key}:${channel}` });
    }
    await audit(tx, a, { type: 'candidate', id: p.id, action: 'message_sent', summary: `Sent ${p.full_name} a message by ${b.channels.join(' and ')}` });
  });
  return c.json({ ok: true }, 202);
});

// ---- Permission to write to a phone ------------------------------------------------------------------
/** Whether this person said yes to WhatsApp, and whether they told us to stop. */
const permission = async (tx: Tx, candidateId: string) => {
  const p = await tx.one(
    `SELECT c.id, c.full_name, c.phone_e164 AS phone, p.whatsapp_agreed_at AS agreed_at, u.full_name AS recorded_by, p.stopped_at
       FROM candidates c LEFT JOIN phone_permissions p ON p.tenant_id = c.tenant_id AND p.phone_e164 = c.phone_e164 LEFT JOIN users u ON u.id = p.whatsapp_agreed_by
      WHERE c.id = $1 AND c.deleted_at IS NULL AND c.erased_at IS NULL`, [candidateId]);
  if (!p) throw new AppError('INC_CAND_002');
  return p;
};
notifications.get('/candidates/:id/whatsapp', hiring, async (c) => {
  const { phone, agreed_at, recorded_by, stopped_at } = await db(c, (tx) => permission(tx, id(c)));
  return c.json({ phone, agreed_at, recorded_by, stopped_at });
});
/** WhatsApp wants a clear yes from the person before the first message. A recruiter asks for it and records it here. */
notifications.put('/candidates/:id/whatsapp', hiring, async (c) => {
  const b = await body(c, z.object({ agreed: z.boolean() })), a = actor(c);
  await db(c, async (tx) => {
    const p = await permission(tx, id(c));
    if (!p.phone) throw new AppError('INC_SYS_001', `${p.full_name} has no phone number. Add one first.`);
    if (b.agreed && p.stopped_at) throw new AppError('INC_SYS_001', `${p.full_name} asked us to stop. They can write START to our number when they want messages again.`, undefined, 409);
    await tx.q(
      `INSERT INTO phone_permissions (tenant_id, phone_e164, whatsapp_agreed_at, whatsapp_agreed_by) VALUES ($1, $2, CASE WHEN $3 THEN NOW() END, $4)
       ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET whatsapp_agreed_at = EXCLUDED.whatsapp_agreed_at, whatsapp_agreed_by = EXCLUDED.whatsapp_agreed_by`, [a.tenantId, p.phone, b.agreed, b.agreed ? a.id : null]);
    await audit(tx, a, { type: 'candidate', id: p.id, action: 'whatsapp_permission', summary: b.agreed ? `Recorded that ${p.full_name} agreed to WhatsApp messages` : `Turned off WhatsApp messages for ${p.full_name}` });
  });
  return c.json({ ok: true });
});

const STOP = ['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout'], START = ['start', 'unstop'];
/** Twilio holds back SMS after a STOP by itself, but not WhatsApp. We hold back both, in every organization that knows this number. */
async function heard(phone: string, text: string) {
  const word = text.trim().replace(/[.!]+$/, '').toLowerCase();
  if (START.includes(word)) await withSystem((tx) => tx.q('UPDATE phone_permissions SET stopped_at = NULL WHERE phone_e164 = $1', [phone]));
  if (STOP.includes(word)) await withSystem((tx) => tx.q(
    `INSERT INTO phone_permissions (tenant_id, phone_e164, stopped_at)
     SELECT tenant_id, $1, NOW() FROM candidates WHERE phone_e164 = $1 AND deleted_at IS NULL
      UNION SELECT m.tenant_id, $1, NOW() FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.phone_e164 = $1
     ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET stopped_at = NOW()`, [phone]));
}

export const MARKED_AS_SPAM = 'The person marked this email as spam';

/**
 * Called when a message did not arrive: a provider said so, or every try to send it failed.
 * It only records the fact. What happens next is decided in one place, the delivery recovery agent.
 */
export async function messageFailed(tx: Tx, d: any, reason: string, status: 'bounced' | 'failed' = 'bounced') {
  const updated = await tx.one(`UPDATE notification_deliveries SET status = $3, error_detail = $2 WHERE id = $1 AND status <> 'bounced' RETURNING id`, [d.id, reason.slice(0, 300), status]);
  if (reason === REPLIED_STOP) await tx.q(
    `INSERT INTO phone_permissions (tenant_id, phone_e164, stopped_at) SELECT tenant_id, recipient_address, NOW() FROM notification_deliveries WHERE id = $1 ON CONFLICT (tenant_id, phone_e164) DO UPDATE SET stopped_at = NOW()`, [d.id]);
  if (updated) await emit(tx, d.tenant_id, d.entity_type ?? 'message', d.entity_id ?? d.id, d.channel === 'email' ? 'comms.email_bounced' : 'comms.sms_failed', { delivery_id: d.id });
}

/**
 * S10 writes `ats.webhook_failed` when it gives up on a webhook delivery (BR-9). The outbox relay calls this in the
 * transaction that marks the event as handled, so each event alerts once. Only `aggregate_id`, the webhook, is sure to be
 * there: an event that lacks the rest must not hold up the others.
 */
export async function webhookFailed(tx: Tx, e: { tenant_id: string; aggregate_id: string; payload_json: any }) {
  const words = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 200) : ''), p = e.payload_json ?? {};
  const type = words(p.event_type), what = type ? `"${type}"` : 'an event', where = words(p.host) || 'Your other system', off = p.disabled === true;
  if (type === 'webhook.test') return;
  await alert(tx, e.tenant_id, { roles: ['org_admin'] }, {
    severity: off ? 'critical' : 'warning', type: 'integration', id: e.aggregate_id,
    title: off ? 'A webhook is turned off because it kept failing' : 'A webhook could not be delivered',
    detail: `${where} did not accept ${what}, and we stopped trying. ${off ? 'Nothing more is sent there until you turn the webhook on again.' : 'Check that its address still works.'}`,
  });
}

// ---- Delivery reports -----------------------------------------------------------------------------
// Anyone can call these two addresses, so each report must carry the provider's own signature.
/** A report can come twice, late or in the wrong order. It never turns a failed message back into "sent". */
async function report(e: { deliveryId?: string; messageId?: string; status?: 'delivered' | 'failed' | 'note'; reason?: string }) {
  if (!e.status || (!e.deliveryId && !e.messageId)) return;
  await withSystem(async (tx) => {
    const d = await tx.one('SELECT * FROM notification_deliveries WHERE CASE WHEN $1::text IS NULL THEN provider_message_id = $2 ELSE id::text = $1 END', [e.deliveryId ?? null, e.messageId ?? null]);
    if (!d) return log('warn', 'delivery_report_unknown', { status: e.status });
    if (e.status === 'delivered') await tx.q(`UPDATE notification_deliveries SET status = 'delivered', delivered_at = NOW(), error_detail = CASE WHEN status <> 'failed' THEN error_detail END WHERE id = $1 AND status IN ('queued', 'sent', 'failed')`, [d.id]);
    if (e.status === 'note') await tx.q(`UPDATE notification_deliveries SET error_detail = $2 WHERE id = $1 AND status IN ('queued', 'sent', 'delivered')`, [d.id, e.reason]);
    if (e.status === 'failed') await messageFailed(tx, d, e.reason ?? 'The provider could not deliver it');
  });
}

/**
 * Amazon reports an out-of-office reply as a bounce of the kind "transient, general", although the email arrived. It
 * counts as a failure only with proof from the other mail server. Otherwise a working interview link would be replaced.
 */
const onlyAReply = (b: any) => b?.bounceType === 'Transient' && (b.bounceSubType ?? 'General') === 'General'
  && !b.bouncedRecipients?.some((r: any) => r.action === 'failed' || r.diagnosticCode || /^[45]/.test(r.status ?? ''));

notifications.post('/webhooks/ses-sns', async (c) => {
  const b: any = await c.req.json().catch(() => null);
  if (!b || !(await fromAmazon(b))) throw new AppError('INC_AUTH_001');
  if (b.Type === 'SubscriptionConfirmation') {
    log('info', 'email_reports_connected', { ok: await confirmTopic(b) });
    return c.json({ ok: true });
  }
  let m: any = {};
  try { m = JSON.parse(b.Message); } catch { /* Amazon's own test message is plain text */ }
  const t: string = m.eventType ?? m.notificationType ?? '';
  const why: Record<string, string | undefined> = {
    Bounce: m.bounce?.bounceSubType === 'MailboxFull' ? 'The mailbox is full' : m.bounce?.bouncedRecipients?.[0]?.diagnosticCode ?? 'The mailbox did not accept it',
    Complaint: MARKED_AS_SPAM, Reject: 'Amazon refused this email', 'Rendering Failure': 'Amazon could not build this email',
  };
  const message = { deliveryId: m.mail?.tags?.delivery_id?.[0], messageId: m.mail?.messageId };
  if (t === 'Bounce' && onlyAReply(m.bounce)) await report({ ...message, status: 'note', reason: 'An automatic reply came back, such as an out-of-office message. The email probably arrived.' });
  else await report({ ...message, status: t === 'Delivery' ? 'delivered' : why[t] ? 'failed' : undefined, reason: why[t] });
  return c.json({ ok: true });
});
notifications.post('/webhooks/twilio', async (c) => {
  const fields = Object.fromEntries(new URLSearchParams(await c.req.text()));
  if (!fromTwilio(new URL(c.req.url).search, fields, c.req.header('x-twilio-signature'))) throw new AppError('INC_AUTH_001');
  const s = fields.MessageStatus;
  if (!s && fields.From && fields.Body) await heard(fields.From.replace(/^whatsapp:/, ''), fields.Body);
  await report({
    deliveryId: c.req.query('delivery'), messageId: fields.MessageSid, status: s === 'delivered' || s === 'read' ? 'delivered' : s === 'failed' || s === 'undelivered' ? 'failed' : undefined,
    reason: twilioReason(fields.ErrorCode, fields.ChannelStatusMessage),
  });
  return c.body('<Response/>', 200, { 'content-type': 'text/xml' }); // what Twilio expects when there is nothing to send back
});

notifications.get('/internal/whatsapp-templates', internal, async (c) => c.json(await withSystem((tx) => tx.q(
  `SELECT trigger_event, body_template AS our_wording, provider_template_id AS content_sid, provider_variables AS variables FROM notification_templates WHERE channel = 'whatsapp' AND tenant_id IS NULL AND is_active ORDER BY trigger_event`))));
/** Links our WhatsApp wording to the template that was approved for it. `variables` names the values for {{1}}, {{2}} and so on. */
notifications.put('/internal/whatsapp-templates/:trigger', internal, async (c) => {
  const b = await body(c, z.object({ content_sid: z.string().regex(/^HX[0-9a-fA-F]{32}$/, 'This is the Content SID from Twilio. It starts with HX.').nullable(), variables: z.array(z.enum(['name', 'intro', 'job', 'organization', 'time', 'link'])).max(10).default([]) }));
  const rows = await withSystem((tx) => tx.q(`UPDATE notification_templates SET provider_template_id = $2, provider_variables = $3 WHERE trigger_event = $1 AND channel = 'whatsapp' AND tenant_id IS NULL RETURNING id`, [c.req.param('trigger'), b.content_sid, JSON.stringify(b.variables)]));
  if (!rows.length) throw notFound('WhatsApp message');
  return c.json({ ok: true });
});

/** Read what the local stand-in "sent". Not available once real providers are connected. */
notifications.get('/dev/messages', hiring, async (c) => {
  if (!isLocal) throw notFound('Page');
  return c.json(await db(c, (tx) => tx.q('SELECT * FROM local_messages ORDER BY created_at DESC LIMIT 100')));
});
