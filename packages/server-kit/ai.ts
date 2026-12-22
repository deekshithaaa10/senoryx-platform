import { AppError } from './errors.ts';

// How any service asks AI for something. The router decides which model answers, keeps to the India rule, and records
// the cost. Nothing else in the product talks to an AI company.

export interface AiRequest {
  tenantId: string;
  /** A prompt in the registry, such as "question_gen". It is also the task the router prices and times. */
  prompt: string;
  /** One value for every name the prompt lists. Values are treated as data, so text from people is safe to pass. */
  variables: Record<string, string>;
  maxOutputTokens?: number;
  /** The longest you can wait, in milliseconds, for all models together. Without it, three slow models can take a minute. */
  timeoutMs?: number;
}
export interface AiAnswer {
  /** The model's answer. For prompts with an output schema this is JSON. Check it before you use it. */
  text: string;
  provider: string; model: string; region: string; fallback_used: boolean; prompt_version: number;
  usage: { input_tokens: number; output_tokens: number }; cost_inr: number; trace_id: string | null;
}

type Router = (r: AiRequest) => Promise<AiAnswer>;
const none: Router = async () => { throw new AppError('INC_AI_001', 'AI is not connected on this server.'); };
let router = none;

/**
 * The router connects itself when it starts. If it ever runs on its own server, only the function passed here changes.
 * A test can pass its own answers instead, and call this with nothing to put things back.
 */
export function connectAi(to?: Router) {
  const before = router;
  router = to ?? none;
  return before;
}

/**
 * Fills in a prompt and returns the answer. If one company's model fails, the next one is tried for you, so ask once.
 * Do not call this inside a database transaction: an answer can take 20 seconds.
 *
 * When AI did not work, for any reason, the code starts with INC_AI_: 001 (no usable answer in time), 004 (no such
 * prompt), 005 (no model in an allowed region). INC_SYS_001 means the call itself is wrong: a value is missing, or the
 * text is too long for the spending limit. Its message can be shown to the person.
 */
export const aiComplete = (r: AiRequest): Promise<AiAnswer> => router(r);

// ---- Spending ------------------------------------------------------------------------------------------------------

export interface UsageQuery {
  tenantId: string;
  /** The first and the last day, both included, written like "2026-11-30". They are India calendar days. */
  from: string;
  to: string;
}
export interface UsageReport {
  /** Rupees with two decimals, such as "19.63". Each amount is rounded from its own exact sum, so parts can differ from their total by a few paise. */
  total_inr: string;
  /** Records without a price. They are left out of every amount. */
  unpriced_records: number;
  /** One entry for each India calendar month the range touches, oldest first. A month without priced records has "0.00" and no kinds. */
  months: { month: string; total_inr: string; kinds: { kind: string; inr: string }[] }[];
}

type Usage = (q: UsageQuery) => Promise<UsageReport>;
const noUsage: Usage = async () => { throw new AppError('INC_AI_001', 'AI spending is not connected on this server.'); };
let usage = noUsage;

/** The router connects itself when it starts. A test can pass its own numbers instead, and call this with nothing to put things back. */
export function connectAiUsage(to?: Usage) {
  const before = usage;
  usage = to ?? noUsage;
  return before;
}

/** The longest range, counting both the first and the last day: five years. */
const LONGEST_RANGE_DAYS = 1827;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A day that exists, written like "2026-11-30", as a number of days. */
function dayNumber(value: unknown, name: string) {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) throw new AppError('INC_SYS_001', `Give ${name} as a day that exists, written like 2026-11-30.`);
  if ((value as string) < '2000-01-01' || (value as string) > '2100-12-31') throw new AppError('INC_SYS_001', `Give ${name} as a day in the years 2000 to 2100.`);
  return ms / 86_400_000;
}

/**
 * What a company spent on AI and other providers from `from` to `to`, both included, in India time: in total, by India
 * calendar month, and by kind (the record's service category). Kinds are listed largest first, and only those with a price.
 * It does not check who is asking: the calling service decides who may see spending. Read it here, never from the table.
 *
 * A wrong or missing value throws INC_SYS_001, with a message that can be shown to the person.
 */
export async function aiUsage(q: UsageQuery): Promise<UsageReport> {
  if (typeof q?.tenantId !== 'string' || !UUID.test(q.tenantId)) throw new AppError('INC_SYS_001', 'Say which company the spending is for.');
  const from = dayNumber(q.from, 'the first day'), to = dayNumber(q.to, 'the last day');
  if (from > to) throw new AppError('INC_SYS_001', 'The first day cannot be after the last day.');
  if (to - from + 1 > LONGEST_RANGE_DAYS) throw new AppError('INC_SYS_001', 'Choose a range of at most five years.');
  return usage({ tenantId: q.tenantId, from: q.from, to: q.to });
}
