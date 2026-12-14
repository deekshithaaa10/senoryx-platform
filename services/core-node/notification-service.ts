import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isLocal } from '../../packages/server-kit/config.ts';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { HIRING, actor, body, db, id, internal, service, staff } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { audit, emit } from '../../packages/server-kit/records.ts';
import { confirmTopic, fromAmazon, fromTwilio, twilioReason } from '../../packages/server-kit/senders.ts';
import { sendInvite } from './interviews-room-service.ts';

export const notifications = service();
const hiring = staff(...HIRING);
const member = staff('org_admin', 'recruiter', 'internal_interviewer', 'external_expert', 'ai_operator');

notifications.get('/alerts', member, async (c) => c.json(await db(c, async (tx) => ({
  unread: (await tx.one('SELECT COUNT(*)::int AS n FROM alerts WHERE recipient_user_id = $1 AND read_at IS NULL', [actor(c).id]))!.n,
  rows: await tx.q('SELECT * FROM alerts WHERE recipient_user_id = $1 ORDER BY (read_at IS NULL) DESC, created_at DESC LIMIT 100', [actor(c).id]),
}))));
notifications.patch('/alerts/:id/read', member, async (c) => {
  await db(c, (tx) => tx.q('UPDATE alerts SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND recipient_user_id = $2', [id(c), actor(c).id]));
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

/** Retrying an invitation makes a new private link, because the old one was never stored. */
notifications.post('/notification-deliveries/:id/retry', hiring, async (c) => {
  const a = actor(c);
  await db(c, async (tx) => {
    const d = await tx.one('SELECT * FROM notification_deliveries WHERE id = $1', [id(c)]);
    if (!d) throw notFound('Message');
    if (!['bounced', 'failed'].includes(d.status)) throw new AppError('INC_SYS_001', 'This message was already sent.', undefined, 409);
    if (d.trigger_event !== 'candidate_invite') throw new AppError('INC_SYS_001', 'Only interview invitations can be sent again from here.', undefined, 409);
    await sendInvite(tx, a.tenantId, d.entity_id, 'resend');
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
  const a = actor(c);
  await db(c, async (tx) => {
    const p = await tx.one('SELECT * FROM candidates WHERE id = $1 AND deleted_at IS NULL AND erased_at IS NULL', [b.candidate_id]);
    if (!p) throw new AppError('INC_CAND_002');
    if (b.channels.some((x) => x !== 'email') && !p.phone_e164) throw new AppError('INC_SYS_001', `${p.full_name} has no phone number. Add one, or send an email.`);
    const key = randomUUID();
    for (const channel of new Set(b.channels)) {
      await emit(tx, a.tenantId, 'candidate', p.id, 'comms.message_requested', { trigger: 'manual', channel, recipient: channel === 'email' ? p.email : p.phone_e164, subject: channel === 'email' ? b.subject : null, body: b.message, key: `manual:${key}:${channel}` });
    }
    await audit(tx, a, { type: 'candidate', id: p.id, action: 'message_sent', summary: `Sent ${p.full_name} a message by ${b.channels.join(' and ')}` });
  });
  return c.json({ ok: true }, 202);
});

export const MARKED_AS_SPAM = 'The person marked this email as spam';

/**
 * Called when a message did not arrive: a provider said so, or every try to send it failed.
 * It only records the fact. What happens next is decided in one place, the delivery recovery agent.
 */
export async function messageFailed(tx: Tx, d: any, reason: string, status: 'bounced' | 'failed' = 'bounced') {
  const updated = await tx.one(`UPDATE notification_deliveries SET status = $3, error_detail = $2 WHERE id = $1 AND status <> 'bounced' RETURNING id`, [d.id, reason.slice(0, 300), status]);
  if (updated) await emit(tx, d.tenant_id, d.entity_type ?? 'message', d.entity_id ?? d.id, d.channel === 'email' ? 'comms.email_bounced' : 'comms.sms_failed', { delivery_id: d.id });
}

// ---- Delivery reports -----------------------------------------------------------------------------
// Anyone can call these two addresses, so each report must carry the provider's own signature.
/** A report can come twice, late or in the wrong order. It never turns a failed message back into "sent". */
async function report(e: { deliveryId?: string; messageId?: string; status?: 'delivered' | 'failed'; reason?: string }) {
  if (!e.status || (!e.deliveryId && !e.messageId)) return;
  await withSystem(async (tx) => {
    const d = await tx.one('SELECT * FROM notification_deliveries WHERE CASE WHEN $1::text IS NULL THEN provider_message_id = $2 ELSE id::text = $1 END', [e.deliveryId ?? null, e.messageId ?? null]);
    if (!d) return log('warn', 'delivery_report_unknown', { status: e.status });
    if (e.status === 'delivered') await tx.q(`UPDATE notification_deliveries SET status = 'delivered', delivered_at = NOW(), error_detail = NULL WHERE id = $1 AND status IN ('queued', 'sent', 'failed')`, [d.id]);
    if (e.status === 'failed') await messageFailed(tx, d, e.reason ?? 'The provider could not deliver it');
  });
}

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
  await report({ deliveryId: m.mail?.tags?.delivery_id?.[0], messageId: m.mail?.messageId, status: t === 'Delivery' ? 'delivered' : why[t] ? 'failed' : undefined, reason: why[t] });
  return c.json({ ok: true });
});
notifications.post('/webhooks/twilio', async (c) => {
  const fields = Object.fromEntries(new URLSearchParams(await c.req.text()));
  if (!fromTwilio(new URL(c.req.url).search, fields, c.req.header('x-twilio-signature'))) throw new AppError('INC_AUTH_001');
  const s = fields.MessageStatus;
  await report({
    deliveryId: c.req.query('delivery'), messageId: fields.MessageSid, status: s === 'delivered' || s === 'read' ? 'delivered' : s === 'failed' || s === 'undelivered' ? 'failed' : undefined,
    reason: twilioReason(fields.ErrorCode, fields.ChannelStatusMessage),
  });
  return c.json({ ok: true });
});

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
