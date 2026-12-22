import { createHmac, createVerify } from 'node:crypto';
import { config } from './config.ts';
import { safeEqual } from './crypto.ts';

// Amazon SES for email, Twilio for SMS and WhatsApp: sending a message, and checking that a delivery report is genuine.
// Neither company recognizes a repeated request, so a message that may already have gone out is never sent again here.

export interface Sent { status: 'sent' | 'delivered' | 'bounced'; providerId: string | null; error?: string }
/**
 * `unclear` means no answer came back, so the message may be on its way. Anything else was certainly not sent.
 * `setup` means our own settings are wrong, so trying again would only waste time.
 */
export class SendError extends Error {
  readonly unclear: boolean;
  readonly setup: boolean;
  constructor(message: string, why?: 'unclear' | 'setup') { super(message); this.unclear = why === 'unclear'; this.setup = why === 'setup'; }
}
const NAME = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp' };
export type Channel = keyof typeof NAME;
/** What is missing before this server can send by a channel, or null when it is ready. */
export function notConnected(channel: Channel) {
  const ready = channel === 'email' ? config.emailFrom : config.twilioAccount && config.twilioToken && (channel === 'sms' ? config.smsFrom : config.whatsappFrom);
  return ready ? null : `${NAME[channel]} is not connected yet.`;
}
const refused = (error: string): Sent => ({ status: 'bounced', providerId: null, error });
const WAIT_MS = 10_000;

/** Failing to connect is clear: nothing was sent. Losing the connection or running out of time afterwards is not. */
function noAnswer(who: string, err: any) {
  const signs = [err?.name, err?.code, err?.cause?.name, err?.cause?.code, err?.message].join(' ');
  const unclear = /timeout|timed out|abort|reset|epipe|socket|hang up|terminated/i.test(signs) && !/CONNECT_TIMEOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED/.test(signs);
  return new SendError(unclear ? `${who} did not answer in time, so this message may or may not have been sent` : `Could not reach ${who}`, unclear ? 'unclear' : undefined);
}

// ---- Email ---------------------------------------------------------------------------------------
let ses: Promise<{ client: import('@aws-sdk/client-sesv2').SESv2Client; Send: typeof import('@aws-sdk/client-sesv2').SendEmailCommand }> | undefined;
const amazon = () => (ses ??= import('@aws-sdk/client-sesv2').then((sdk) => ({ client: new sdk.SESv2Client({ region: config.awsRegion, maxAttempts: 1 }), Send: sdk.SendEmailCommand })));

/** `deliveryId` comes back in Amazon's reports, so a report that arrives early still finds its message. */
export async function sendEmail(m: { to: string; subject: string; body: string; deliveryId?: string }): Promise<Sent> {
  const missing = notConnected('email');
  if (missing) throw new SendError(missing, 'setup');
  const { client, Send } = await amazon();
  try {
    const r = await client.send(new Send({
      FromEmailAddress: config.emailFrom, Destination: { ToAddresses: [m.to] }, ConfigurationSetName: config.emailEventsSet,
      Content: { Simple: { Subject: { Data: m.subject, Charset: 'UTF-8' }, Body: { Text: { Data: m.body, Charset: 'UTF-8' } } } },
      EmailTags: m.deliveryId ? [{ Name: 'delivery_id', Value: m.deliveryId }] : undefined,
    }), { abortSignal: AbortSignal.timeout(WAIT_MS) });
    return { status: 'sent', providerId: r.MessageId ?? null };
  } catch (err: any) {
    if (['MessageRejected', 'BadRequestException'].includes(err.name)) return refused(`Amazon refused this email: ${String(err.message).slice(0, 200)}`);
    if ([401, 403].includes(err.$metadata?.httpStatusCode) || err.name === 'CredentialsProviderError') throw new SendError('Amazon SES did not accept our sign-in. Check the AWS access of this server.', 'setup');
    if (err.$metadata?.httpStatusCode) throw new SendError(`Amazon SES answered ${err.name}`);
    throw noAnswer('Amazon SES', err);
  }
}

// ---- SMS and WhatsApp ------------------------------------------------------------------------------
/** The address Twilio reports to. Its signature covers this exact text, so it is built in one place. */
const reportAddress = (query: string) => `${config.webOrigin}/api/webhooks/twilio${query}`;
export const REPLIED_STOP = 'This person replied STOP to our messages';
const WHY: Record<string, string> = {
  21211: 'This is not a valid phone number', 21408: 'Sending to this country is not switched on in Twilio', 21610: REPLIED_STOP, 21614: 'This number cannot receive messages',
  30003: 'The phone is switched off or out of reach', 30004: 'The phone or its network blocked the message', 30005: 'This number does not exist', 30006: 'This number cannot receive text messages',
  30007: 'The phone network filtered the message as spam', 63016: 'WhatsApp only accepts an approved template when the person has not written to us in the last 24 hours',
};
export const twilioReason = (code?: string | number | null, detail?: string | null) => (code && WHY[code]) || detail || (code ? `Twilio error ${code}` : 'The phone network could not deliver it');

/** The longest text Twilio takes. */
export const LONGEST_TEXT = 1600;

export async function sendPhone(m: { channel: 'sms' | 'whatsapp'; to: string; body: string; deliveryId: string; template?: { id: string; values: string[] } | null }): Promise<Sent> {
  const wa = m.channel === 'whatsapp', from = wa ? config.whatsappFrom : config.smsFrom, missing = notConnected(m.channel);
  if (missing || !from) throw new SendError(missing ?? '', 'setup');
  const form = new URLSearchParams({ To: wa ? `whatsapp:${m.to}` : m.to, StatusCallback: reportAddress(`?delivery=${m.deliveryId}`) });
  if (from.startsWith('MG')) form.set('MessagingServiceSid', from); else form.set('From', wa ? `whatsapp:${from.replace(/^whatsapp:/, '')}` : from);
  if (wa && m.template) {
    form.set('ContentSid', m.template.id);
    form.set('ContentVariables', JSON.stringify(Object.fromEntries(m.template.values.map((v, i) => [i + 1, v]))));
  } else form.set('Body', m.body.length > LONGEST_TEXT ? `${m.body.slice(0, LONGEST_TEXT - 1)}…` : m.body);

  let res: Response, out: any;
  try {
    res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.twilioAccount}/Messages.json`, {
      method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS), headers: { authorization: `Basic ${Buffer.from(`${config.twilioAccount}:${config.twilioToken}`).toString('base64')}` },
    });
    out = await res.json().catch(() => null);
  } catch (err) { throw noAnswer('Twilio', err); }
  if (res.ok) {
    if (out?.sid) return { status: 'sent', providerId: out.sid };
    throw new SendError('Twilio took the message but its answer could not be read', 'unclear');
  }
  if (res.status === 400 || res.status === 403) return refused(twilioReason(out?.code, out?.message));
  if (res.status === 401) throw new SendError('Twilio did not accept our sign-in. Check the TWILIO_ values.', 'setup');
  // 429 and 503 mean it was not accepted. Other server errors leave it open.
  throw new SendError(`Twilio answered ${res.status}`, res.status >= 500 && res.status !== 503 ? 'unclear' : undefined);
}

// ---- Is this report genuine? -------------------------------------------------------------------------
/** Twilio signs the address it called plus every field, in order of name. */
export function fromTwilio(query: string, fields: Record<string, string>, signature: string | undefined) {
  if (!config.twilioToken || !signature) return false;
  const text = reportAddress(query) + Object.keys(fields).sort().map((k) => k + fields[k]).join('');
  return safeEqual(createHmac('sha1', config.twilioToken).update(text).digest('base64'), signature);
}

const certificates = new Map<string, string>();
const amazonAddress = (address: unknown) => {
  const url = URL.canParse(String(address)) ? new URL(String(address)) : null;
  return url && url.protocol === 'https:' && !url.port && !url.username && /^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname) ? url : null;
};
/** Amazon signs each report with a certificate kept on its own site. Only reports from our own topic count. */
export async function fromAmazon(m: any) {
  const url = amazonAddress(m?.SigningCertURL);
  if (!config.emailEventsTopic || m?.TopicArn !== config.emailEventsTopic || typeof m.Signature !== 'string' || !url?.pathname.endsWith('.pem')) return false;
  const fields = m.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  const text = fields.filter((k) => m[k] != null).map((k) => `${k}\n${m[k]}\n`).join('');
  try {
    let pem = certificates.get(url.href);
    if (!pem) {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) });
      if (!res.ok) return false;
      pem = await res.text();
      if (certificates.size > 20) certificates.clear();
      certificates.set(url.href, pem);
    }
    return createVerify(m.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(text, 'utf8').verify(pem, m.Signature, 'base64');
  } catch { return false; }
}
/** Amazon sends reports only after we open the address in its first message. */
export async function confirmTopic(m: any) {
  const url = amazonAddress(m.SubscribeURL);
  if (!url) return false;
  return (await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) })).ok;
}
