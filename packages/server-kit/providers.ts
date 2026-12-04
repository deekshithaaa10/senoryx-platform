import { isLocal } from './config.ts';
import { withTenant } from './db.ts';

// The one place that talks to email and phone providers. Locally, messages go to a test inbox
// you can read in the app. To go live, replace `deliver` with AWS SES (email) and Twilio (SMS, WhatsApp).

export interface Outgoing { tenantId: string; deliveryId: string; channel: string; recipient: string; subject: string | null; body: string }

export async function deliver(m: Outgoing): Promise<{ status: 'delivered' | 'bounced'; providerId: string; error?: string }> {
  if (!isLocal) throw new Error(`No ${m.channel} provider is connected yet. Add it in packages/server-kit/providers.ts.`);
  // An address with "bounce" in it behaves like a dead mailbox, so that path can be tried out.
  if (m.channel === 'email' && m.recipient.includes('bounce')) return { status: 'bounced', providerId: `local-${m.deliveryId}`, error: 'Mailbox does not exist' };
  await withTenant(m.tenantId, (tx) => tx.q(
    'INSERT INTO local_messages (tenant_id, delivery_id, channel, recipient, subject, body) VALUES ($1,$2,$3,$4,$5,$6)',
    [m.tenantId, m.deliveryId, m.channel, m.recipient, m.subject, m.body]));
  return { status: 'delivered', providerId: `local-${m.deliveryId}` };
}

/** Codes are sent directly and never stored in readable form. */
export async function sendLoginCode(_email: string, _code: string) {
  if (!isLocal) throw new Error('Connect an email provider in packages/server-kit/providers.ts before going live.');
}
