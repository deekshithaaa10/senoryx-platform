// Shared by predict-jd.mjs (plain Node) and jd-questions.ts, so both describe the settings the same way.
// Keys stay in each AI library's usual environment variables. This only checks whether one is set: it never reads,
// prints or stores a key.
import { createHash } from 'node:crypto';

/** Where each provider library looks for its credentials. */
export const KEYS = {
  anthropic: ['ANTHROPIC_API_KEY'], openai: ['OPENAI_API_KEY'], gemini: ['GEMINI_API_KEY', 'GOOGLE_CLOUD_PROJECT'],
  bedrock: ['AWS_ACCESS_KEY_ID', 'AWS_PROFILE', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'],
};
export const hasKey = (provider) => (KEYS[provider] ?? []).some((k) => Boolean(process.env[k]));

/** The same text for the same settings, so a server started with other settings is replaced. It holds no key. */
export const fingerprint = () => createHash('sha256').update(JSON.stringify([
  Object.entries(process.env).filter(([k]) => k.startsWith('JD_EVAL_') && k !== 'JD_EVAL_PORT').sort(),
  Object.values(KEYS).flat().filter((k) => Boolean(process.env[k])).sort(),
])).digest('hex').slice(0, 16);
