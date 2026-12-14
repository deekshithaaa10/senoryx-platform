import { isLocal } from './config.ts';
import { withTenant } from './db.ts';
import { AppError } from './errors.ts';
import { sendEmail, sendPhone, type Sent } from './senders.ts';

// Decides where a message goes. On your own computer it goes to a test inbox you can read in the app, whatever is set,
// so sample people never get a real message. On a real server it goes to Amazon SES (email) or Twilio (SMS, WhatsApp).

export interface Outgoing {
  tenantId: string; deliveryId: string; channel: string; recipient: string; subject: string | null; body: string;
  /** The approved WhatsApp template and the values for its blanks, when there is one. */
  template?: { id: string; values: string[] } | null;
}

export async function deliver(m: Outgoing): Promise<Sent> {
  if (!isLocal) {
    return m.channel === 'email' ? sendEmail({ to: m.recipient, subject: m.subject ?? 'Message from Senoryx', body: m.body, deliveryId: m.deliveryId })
      : sendPhone({ channel: m.channel === 'whatsapp' ? 'whatsapp' : 'sms', to: m.recipient, body: m.body, deliveryId: m.deliveryId, template: m.template });
  }
  // An address with "bounce" in it behaves like a dead mailbox, so that path can be tried out.
  if (m.channel === 'email' && m.recipient.includes('bounce')) return { status: 'bounced', providerId: `local-${m.deliveryId}`, error: 'Mailbox does not exist' };
  await withTenant(m.tenantId, (tx) => tx.q(
    'INSERT INTO local_messages (tenant_id, delivery_id, channel, recipient, subject, body) VALUES ($1,$2,$3,$4,$5,$6)',
    [m.tenantId, m.deliveryId, m.channel, m.recipient, m.subject, m.body]));
  return { status: 'delivered', providerId: `local-${m.deliveryId}` };
}

/** Codes are sent directly and never stored in readable form. */
export async function sendLoginCode(email: string, code: string) {
  if (isLocal) return;
  const r = await sendEmail({ to: email, subject: 'Your Senoryx code', body: `Your code is ${code}\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.` });
  if (r.status === 'bounced') throw new AppError('INC_COMMS_001', 'We could not send a code to this address. Check it and try again.');
}
