import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config, isLocal } from '../../packages/server-kit/config.ts';
import { safeEqual } from '../../packages/server-kit/crypto.ts';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, notFound } from '../../packages/server-kit/errors.ts';
import { HIRING, actor, body, db, id, service, staff } from '../../packages/server-kit/http.ts';
import { alert, audit, emit, queueTask } from '../../packages/server-kit/records.ts';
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
  const b = await body(c, z.object({ email_enabled: z.boolean(), sms_enabled: z.boolean(), whatsapp_enabled: z.boolean(), in_app_enabled: z.boolean() }));
  await db(c, async (tx) => {
    const r = await tx.one('UPDATE notification_rules SET email_enabled = $2, sms_enabled = $3, whatsapp_enabled = $4, in_app_enabled = $5, updated_at = NOW() WHERE id = $1 RETURNING *', [id(c), b.email_enabled, b.sms_enabled, b.whatsapp_enabled, b.in_app_enabled]);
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

/** Called when a provider says a message did not arrive. Also used by the local stand-in. */
export async function messageFailed(tx: Tx, d: any, reason: string) {
  const updated = await tx.one(`UPDATE notification_deliveries SET status = 'bounced', error_detail = $2 WHERE id = $1 AND status <> 'bounced' RETURNING id`, [d.id, reason]);
  if (!updated || d.trigger_event !== 'candidate_invite') return;
  const iv = await tx.one(`SELECT i.id, i.job_id, i.candidate_id, c.full_name, c.phone_e164, j.title FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id WHERE i.id = $1`, [d.entity_id]);
  if (!iv) return;
  const open = await tx.one(`SELECT 1 AS x FROM work_queue_tasks WHERE interview_id = $1 AND category = 'failed_invitation' AND status IN ('open','claimed')`, [iv.id]);
  if (open) return;
  await queueTask(tx, d.tenant_id, { category: 'failed_invitation', title: `Invitation to ${iv.full_name} did not arrive`, detail: `${d.recipient_address}: ${reason}. Check the address, then send the link again.`, jobId: iv.job_id, candidateId: iv.candidate_id, interviewId: iv.id, dueHours: 4 });
  await alert(tx, d.tenant_id, { roles: HIRING }, { trigger: 'invite_bounced', severity: 'warning', title: 'An invitation did not arrive', detail: `${iv.full_name}, ${iv.title}: ${reason}`, type: 'interview', id: iv.id });
  await emit(tx, d.tenant_id, 'interview', iv.id, d.channel === 'email' ? 'comms.email_bounced' : 'comms.sms_failed', { delivery_id: d.id });
}

// Provider callbacks. They answer only when a shared secret is configured and sent.
const providerEvent = (read: (b: any) => { messageId?: string; status?: string; reason?: string }) => async (c: Context) => {
  const secret = config.providerWebhookSecret;
  if (!secret || !safeEqual(c.req.header('x-webhook-secret') ?? '', secret)) throw new AppError('INC_AUTH_001');
  const e = read(await c.req.json());
  if (e.messageId && e.status) {
    await withSystem(async (tx) => {
      const d = await tx.one('SELECT * FROM notification_deliveries WHERE provider_message_id = $1', [e.messageId]);
      if (!d) return;
      if (e.status === 'delivered') await tx.q(`UPDATE notification_deliveries SET status = 'delivered', delivered_at = NOW() WHERE id = $1 AND status = 'sent'`, [d.id]);
      if (e.status === 'failed') await messageFailed(tx, d, e.reason ?? 'The provider could not deliver it');
    });
  }
  return c.json({ ok: true });
};
notifications.post('/webhooks/ses-sns', providerEvent((b) => {
  const m = typeof b.Message === 'string' ? JSON.parse(b.Message) : b;
  const t = m.notificationType ?? m.eventType;
  return { messageId: m.mail?.messageId, status: t === 'Delivery' ? 'delivered' : t === 'Bounce' || t === 'Complaint' ? 'failed' : undefined, reason: m.bounce?.bouncedRecipients?.[0]?.diagnosticCode ?? t };
}));
notifications.post('/webhooks/twilio', providerEvent((b) => ({ messageId: b.MessageSid, status: b.MessageStatus === 'delivered' ? 'delivered' : ['failed', 'undelivered'].includes(b.MessageStatus) ? 'failed' : undefined, reason: b.ErrorMessage })));

/** Read what the local stand-in "sent". Not available once real providers are connected. */
notifications.get('/dev/messages', hiring, async (c) => {
  if (!isLocal) throw notFound('Page');
  return c.json(await db(c, (tx) => tx.q('SELECT * FROM local_messages ORDER BY created_at DESC LIMIT 100')));
});
