import otel from '../shared-contracts/otel-conventions.json' with { type: 'json' };
const hidden = new Set(otel.pii_redaction_fields);

/** One JSON line per entry, with personal and secret fields blanked out. */
export function log(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }, (k, v) => (hidden.has(k) ? '[redacted]' : v));
  (level === 'error' ? console.error : console.log)(line);
}
