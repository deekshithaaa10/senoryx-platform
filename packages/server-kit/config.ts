import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const env = process.env;
export const isLocal = (env.APP_ENV ?? 'local') === 'local';
export const dataDir = resolve(env.DATA_DIR ?? '.data');

/** Signing and encryption key. Generated once on your machine; must be supplied everywhere else. */
function loadSecret() {
  if (env.APP_SECRET) return env.APP_SECRET;
  if (!isLocal) throw new Error('APP_SECRET must be set when APP_ENV is not "local"');
  const file = join(dataDir, 'local-secret');
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(file, 'utf8');
}

export const config = {
  port: Number(env.API_PORT ?? 4000),
  webOrigin: env.WEB_ORIGIN ?? 'http://localhost:3000',
  databaseUrl: env.DATABASE_URL,
  secret: loadSecret(),
  internalToken: env.INTERNAL_API_TOKEN,
  // Amazon finds its own sign-in (a role, or AWS_ACCESS_KEY_ID), and each AI library finds its own key.
  awsRegion: env.AWS_REGION ?? 'ap-south-1',
  emailFrom: env.EMAIL_FROM,
  emailEventsSet: env.SES_CONFIGURATION_SET,
  emailEventsTopic: env.SES_EVENTS_TOPIC_ARN,
  twilioAccount: env.TWILIO_ACCOUNT_SID,
  twilioToken: env.TWILIO_AUTH_TOKEN,
  smsFrom: env.TWILIO_SMS_FROM,
  whatsappFrom: env.TWILIO_WHATSAPP_FROM,
  googleProject: env.GOOGLE_CLOUD_PROJECT,
  googleLocation: env.GOOGLE_CLOUD_LOCATION,
  bucket: env.S3_BUCKET ?? 'local-files',
  maxUploadBytes: 10 * 1024 * 1024,
  consentPolicyVersion: '2026-12',
};
