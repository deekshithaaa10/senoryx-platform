import { isLocal } from '../../packages/server-kit/config.ts';
import { standIn, standInEmbed } from './stand-in.ts';

// The one place that talks to AI companies. Locally every provider is a stand-in that answers on this computer.
// To go live, replace one entry in `providers` with a real call, then set its model, region and price in `ai_models`.

export type ProviderName = 'gemini' | 'openai' | 'anthropic' | 'bedrock';
export interface ModelCall {
  model: string; taskType: string; system: string; user: string; maxOutputTokens: number; signal: AbortSignal;
  /** The values the prompt was filled with. Only the stand-in reads these; a real model reads `system` and `user`. */
  variables: Record<string, string>;
}
export interface ModelReply { text: string; inputTokens: number; outputTokens: number }
export interface Provider {
  complete(call: ModelCall): Promise<ModelReply>;
  embed(call: { model: string; texts: string[]; signal: AbortSignal }): Promise<{ vectors: number[][]; inputTokens: number }>;
}

/** Carries the provider's HTTP status. 400 means our request is wrong, so trying another provider would not help. */
export class ProviderError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const notConnected = (name: ProviderName): Provider => {
  const fail = async () => { throw new ProviderError(`No ${name} account is connected yet. Add it in services/intelligent/providers.ts.`, 503); };
  return { complete: fail, embed: fail };
};
const local: Provider = { complete: async (call) => standIn(call), embed: async ({ texts }) => standInEmbed(texts) };

export const providers: Record<ProviderName, Provider> = {
  gemini: isLocal ? local : notConnected('gemini'),
  openai: isLocal ? local : notConnected('openai'),
  anthropic: isLocal ? local : notConnected('anthropic'),
  bedrock: isLocal ? local : notConnected('bedrock'),
};
