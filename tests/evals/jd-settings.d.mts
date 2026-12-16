export declare const KEYS: Record<'anthropic' | 'openai' | 'gemini' | 'bedrock', string[]>;
export declare const hasKey: (provider: string) => boolean;
export declare const fingerprint: () => string;
