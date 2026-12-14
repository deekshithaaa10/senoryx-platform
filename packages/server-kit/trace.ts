import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

// One id follows a piece of work everywhere: request -> database -> outbox -> background job -> message.
// It uses the W3C "traceparent" format, so a tracing tool can be connected later without changing callers.

export type Source = 'ui' | 'copilot_chat' | 'copilot_voice' | 'ats_api' | 'background_job' | 'system';
interface Trace { traceId: string; spanId: string; source?: Source }
const store = new AsyncLocalStorage<Trace>();

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const parse = (header?: string | null) => {
  const id = header?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/)?.[1];
  return id && !/^0+$/.test(id) ? id : null;
};

export const currentTrace = () => store.getStore();
export const traceId = () => store.getStore()?.traceId ?? null;
export const traceparent = () => { const t = store.getStore(); return t ? `00-${t.traceId}-${t.spanId}-01` : null; };

/** Runs `fn` inside the trace named by a traceparent header, or inside a new one. */
export const withTrace = <T>(header: string | null | undefined, fn: () => T, source?: Source): T =>
  store.run({ traceId: parse(header) ?? hex(16), spanId: hex(8), source }, fn);
