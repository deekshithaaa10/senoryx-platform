import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const hmac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('hex');
export const randomToken = (bytes = 24) => randomBytes(bytes).toString('base64url');
export const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function saltedHash(code: string, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${sha256(salt + code)}`;
}
export const matchesHash = (code: string, stored: string) => safeEqual(saltedHash(code, stored.split(':')[0]), stored);

// Stand-in for KMS: webhook secrets, bank and PAN numbers are never stored in plain text.
const key = createHash('sha256').update('field-encryption:' + config.secret).digest();
export function encrypt(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
export function decrypt(stored: string) {
  const b = Buffer.from(stored, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
