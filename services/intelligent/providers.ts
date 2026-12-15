import { config, isLocal } from '../../packages/server-kit/config.ts';
import { connections } from './connections.ts';
import { standIn, standInEmbed } from './stand-in.ts';

// Decides who answers a call. The sample models are named "stand-in-..." and answer on this computer, and only on this
// computer. Every other name in `ai_models` goes to the company that runs it, through connections.ts.

export type ProviderName = 'gemini' | 'openai' | 'anthropic' | 'bedrock';
export type Effort = 'low' | 'medium' | 'high';
export interface ModelCall {
  model: string; taskType: string; system: string; user: string; signal: AbortSignal;
  /** The most the model may write, including any thinking before the answer. */
  maxOutputTokens: number;
  effort?: Effort | null;
  /** The shape the answer must have, for tasks that answer with JSON. */
  schema?: Record<string, unknown> | null;
  /** The values the prompt was filled with. Only the stand-in reads these; a real model reads `system` and `user`. */
  variables: Record<string, string>;
}
export interface ModelReply { text: string; inputTokens: number; outputTokens: number }
export interface Provider {
  complete(call: ModelCall): Promise<ModelReply>;
  embed(call: { model: string; texts: string[]; signal: AbortSignal }): Promise<{ vectors: number[][]; inputTokens: number }>;
}

/**
 * Carries the provider's HTTP status. 400 means our request is wrong, so trying another provider would not help.
 * `used` is there when the provider did answer, and so will send a bill, but the answer is of no use.
 */
export class ProviderError extends Error {
  constructor(message: string, readonly status: number, readonly used?: Omit<ModelReply, 'text'>) { super(message); }
}

const local: Provider = { complete: async (call) => standIn(call), embed: async ({ texts }) => standInEmbed(texts) };
/** The stand-ins, one for each company, so a test can make one of them fail. */
export const providers: Record<ProviderName, Provider> = { gemini: local, openai: local, anthropic: local, bedrock: local };

const notChosen = async () => { throw new ProviderError('No real model is set for this task yet. See "Connect real AI" in README.md.', 503); };
export const isStandIn = (model: string) => model.startsWith('stand-in-');
export const providerFor = (m: { provider: ProviderName; model: string }): Provider =>
  !isStandIn(m.model) ? connections[m.provider] : isLocal ? providers[m.provider] : { complete: notChosen, embed: notChosen };

/**
 * Whether a model really runs inside India with the settings of this server. Checked on every call, because the
 * region written in `ai_models` is only what somebody typed.
 * - Bedrock called from Mumbai or Hyderabad: a plain model name runs in that region, and "in." keeps it in those two.
 *   Other prefixes, such as "global." or "apac.", may send the request abroad.
 * - Gemini: never. Google promises it for a few models in Mumbai, and only with reserved capacity ("Provisioned
 *   Throughput") that has to be bought. This server cannot see whether it was.
 * - OpenAI's and Anthropic's own addresses: no promise about India, so never.
 */
export function staysInIndia({ provider, model }: { provider: ProviderName; model: string }) {
  if (isStandIn(model)) return true;
  return provider === 'bedrock' && /^ap-south-[12]$/.test(config.awsRegion) && /^(?:in|amazon|anthropic|cohere|deepseek|google|meta|mistral|openai|qwen)\./.test(model);
}
