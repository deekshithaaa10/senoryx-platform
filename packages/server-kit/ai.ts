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
