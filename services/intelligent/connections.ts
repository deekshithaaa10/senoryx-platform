import { config } from '../../packages/server-kit/config.ts';
import { ProviderError, type ModelCall, type ModelReply, type Provider, type ProviderName } from './providers.ts';

// Calls to the AI companies, each through its own official library. A library is loaded on first use, so a server pays
// only for the ones it calls. The router decides about retries and the next provider, so retries are off in here.
// Keys come from each library's usual environment variables and are never read, stored or logged by this code.
// The prompt's temperature is not sent: the newest models refuse it.

const once = <T>(make: () => Promise<T>) => {
  let made: Promise<T> | undefined;
  return () => (made ??= make().catch((err) => { made = undefined; throw err; }));
};

/** Every library reports errors its own way. The router needs one number and a short reason. */
async function asked<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (err: any) {
    if (err instanceof ProviderError) throw err;
    const late = /abort|timeout/i.test(`${err?.name} ${err?.code ?? ''}`);
    throw new ProviderError(String(err?.message ?? err).slice(0, 200), Number(err?.$metadata?.httpStatusCode ?? err?.status) || (late ? 504 : 502));
  }
}
/** 400: our limit was too small, so stop. 422: this model will not answer this, but another might, and nothing is broken. */
const whole = (reply: ModelReply, stop: string | null | undefined): ModelReply => {
  if (/max_(?:output_)?tokens|context_window/i.test(stop ?? '')) throw new ProviderError('The answer was too long and was cut off', 400, reply);
  if (!reply.text || /filter|guardrail|refusal|safety|malformed|prohibited/i.test(stop ?? '')) throw new ProviderError(`No usable answer came back${stop ? ` (${stop})` : ''}`, 422, reply);
  return reply;
};

// ---- Amazon Bedrock ----------------------------------------------------------------------------
const bedrock = once(async () => {
  const sdk = await import('@aws-sdk/client-bedrock-runtime');
  return { ...sdk, client: new sdk.BedrockRuntimeClient({ region: config.awsRegion, maxAttempts: 1 }) };
});
const WIDTH = 1536; // what the search index stores
/** Adding zeros at the end does not change how close two vectors are, so a shorter model fits the same index. */
const fit = (v: number[]) => {
  if (!v.length || v.length > WIDTH) throw new ProviderError(`The search index needs 1 to ${WIDTH} numbers, not ${v.length}`, 502);
  return [...v, ...new Array<number>(WIDTH - v.length).fill(0)];
};

const bedrockProvider: Provider = {
  complete: (c) => asked(async () => {
    const { client, ConverseCommand } = await bedrock();
    const r = await client.send(new ConverseCommand({
      modelId: c.model, system: c.system ? [{ text: c.system }] : undefined, messages: [{ role: 'user', content: [{ text: c.user }] }],
      inferenceConfig: { maxTokens: c.maxOutputTokens },
      ...(c.effort || c.schema ? { outputConfig: {
        ...(c.effort ? { effort: c.effort } : {}),
        ...(c.schema ? { textFormat: { type: 'json_schema' as const, structure: { jsonSchema: { name: c.taskType, schema: JSON.stringify(c.schema) } } } } : {}),
      } } : {}),
      // AWS asks for this as well when a GPT model has to follow a schema.
      ...(c.schema && /(?:^|\.)openai\.gpt-5/.test(c.model) ? { additionalModelRequestFields: { text: { format: { strict: true } } } } : {}),
    }), { abortSignal: c.signal });
    const text = (r.output?.message?.content ?? []).map((b) => b.text ?? '').join('');
    return whole({ text, inputTokens: r.usage?.inputTokens ?? 0, outputTokens: r.usage?.outputTokens ?? 0 }, r.stopReason === 'end_turn' ? null : r.stopReason);
  }),
  // Written for Amazon Titan Text Embeddings V2, which takes one text at a time.
  embed: ({ model, texts, signal }) => asked(async () => {
    const { client, InvokeModelCommand } = await bedrock();
    const out = await Promise.all(texts.map(async (text) => {
      const r = await client.send(new InvokeModelCommand({ modelId: model, contentType: 'application/json', accept: 'application/json', body: new TextEncoder().encode(JSON.stringify({ inputText: text, dimensions: 1024, normalize: true })) }), { abortSignal: signal });
      return JSON.parse(new TextDecoder().decode(r.body)) as { embedding: number[]; inputTextTokenCount: number };
    }));
    return { vectors: out.map((o) => fit(o.embedding)), inputTokens: out.reduce((n, o) => n + o.inputTextTokenCount, 0) };
  }),
};

// ---- Anthropic ----------------------------------------------------------------------------------
const anthropic = once(async () => new (await import('@anthropic-ai/sdk')).default({ maxRetries: 0 }));
const anthropicProvider: Provider = {
  complete: (c) => asked(async () => {
    const r = await (await anthropic()).messages.create({
      model: c.model, max_tokens: c.maxOutputTokens, system: c.system || undefined, messages: [{ role: 'user', content: c.user }],
      ...(c.effort || c.schema ? { output_config: { ...(c.effort ? { effort: c.effort } : {}), ...(c.schema ? { format: { type: 'json_schema' as const, schema: c.schema } } : {}) } } : {}),
    }, { signal: c.signal });
    const text = r.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return whole({ text, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens }, r.stop_reason);
  }),
  embed: async () => { throw new ProviderError('Anthropic has no model for search vectors', 501); },
};

// ---- OpenAI -------------------------------------------------------------------------------------
const openai = once(async () => new (await import('openai')).default({ maxRetries: 0 }));
const openaiProvider: Provider = {
  complete: (c) => asked(async () => {
    const r = await (await openai()).responses.create({
      model: c.model, instructions: c.system || undefined, input: c.user, max_output_tokens: c.maxOutputTokens, store: false,
      ...(c.effort ? { reasoning: { effort: c.effort } } : {}),
      ...(c.schema ? { text: { format: { type: 'json_schema' as const, name: c.taskType, schema: c.schema, strict: true } } } : {}),
    }, { signal: c.signal });
    return whole({ text: r.output_text, inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0 }, r.incomplete_details?.reason);
  }),
  embed: ({ model, texts, signal }) => asked(async () => {
    const r = await (await openai()).embeddings.create({ model, input: texts, dimensions: WIDTH }, { signal });
    return { vectors: r.data.sort((a, b) => a.index - b.index).map((d) => fit(d.embedding)), inputTokens: r.usage.prompt_tokens };
  }),
};

// ---- Google Gemini --------------------------------------------------------------------------------
const gemini = once(async () => {
  const { GoogleGenAI, ThinkingLevel } = await import('@google/genai');
  const client = config.googleProject
    ? new GoogleGenAI({ enterprise: true, project: config.googleProject, location: config.googleLocation })
    : new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return { client, levels: { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH } };
});
const geminiProvider: Provider = {
  complete: (c) => asked(async () => {
    const { client, levels } = await gemini();
    const r = await client.models.generateContent({
      model: c.model, contents: c.user,
      config: {
        systemInstruction: c.system || undefined, maxOutputTokens: c.maxOutputTokens, abortSignal: c.signal,
        ...(c.schema ? { responseMimeType: 'application/json', responseJsonSchema: c.schema } : {}),
        ...(c.effort ? { thinkingConfig: { thinkingLevel: levels[c.effort] } } : {}),
      },
    });
    const u = r.usageMetadata;
    return whole({ text: r.text ?? '', inputTokens: u?.promptTokenCount ?? 0, outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) }, r.candidates?.[0]?.finishReason);
  }),
  embed: ({ model, texts, signal }) => asked(async () => {
    const r = await (await gemini()).client.models.embedContent({ model, contents: texts, config: { outputDimensionality: WIDTH, abortSignal: signal } });
    // Google reports no token count here, so it is estimated from the length.
    return { vectors: (r.embeddings ?? []).map((e) => fit(e.values ?? [])), inputTokens: Math.ceil(texts.join('').length / 4) };
  }),
};

export const connections: Record<ProviderName, Provider> = { gemini: geminiProvider, openai: openaiProvider, anthropic: anthropicProvider, bedrock: bedrockProvider };
