import { createHmac, generateKeyPairSync, sign } from 'node:crypto';

// Delivery reports, signed the way Twilio and Amazon sign them, with keys made up for the test run.
// The test sets TWILIO_AUTH_TOKEN and SES_EVENTS_TOPIC_ARN before it loads the app, and answers `certificate` with `pem`.
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const pem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
export const certificate = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-test.pem';

type App = { request(path: string, init: RequestInit): Response | Promise<Response> };
const post = async (app: App, path: string, body: string, headers: Record<string, string>) => {
  const res = await app.request(`/v1${path}`, { method: 'POST', body, headers });
  return { status: res.status, body: (res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()) as any };
};

/** What Twilio sends after a text, or with no `delivery`, when a person writes to us. `token` is for trying a wrong signature. */
export function twilioReport(app: App, delivery: string | null, fields: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const query = delivery ? `?delivery=${delivery}` : '', text = `${process.env.WEB_ORIGIN}/api/webhooks/twilio${query}` + Object.keys(fields).sort().map((k) => k + fields[k]).join('');
  return post(app, `/webhooks/twilio${query}`, new URLSearchParams(fields).toString(), { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': createHmac('sha1', token).update(text).digest('base64') });
}

/** What Amazon sends after an email. `change` replaces parts of the envelope, such as the topic or the signature. */
export function amazonReport(app: App, event: unknown, change: Record<string, string> = {}) {
  const m: Record<string, string> = { Type: 'Notification', MessageId: 'n1', TopicArn: process.env.SES_EVENTS_TOPIC_ARN!, Message: typeof event === 'string' ? event : JSON.stringify(event), Timestamp: '2026-12-14T10:00:00.000Z', SignatureVersion: '2', SigningCertURL: certificate, ...change };
  const signed = m.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  m.Signature ??= sign(m.SignatureVersion === '1' ? 'RSA-SHA1' : 'RSA-SHA256', Buffer.from(signed.filter((k) => m[k] != null).map((k) => `${k}\n${m[k]}\n`).join('')), privateKey).toString('base64');
  return post(app, '/webhooks/ses-sns', JSON.stringify(m), { 'content-type': 'text/plain; charset=UTF-8' });
}
