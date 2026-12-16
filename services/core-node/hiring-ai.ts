import { AppError } from '../../packages/server-kit/errors.ts';

// AI for jobs (S2 BR-11) and for candidates (S3 BR-13) stays off on a server until each eval suite passes. Each setting
// is on only when it is exactly `on`, and is read every time, so turning it on needs no other change.
const SETTING = { jobs: 'AI_JOBS', candidates: 'AI_CANDIDATES' } as const;
export type AiPart = keyof typeof SETTING;

export const aiOn = (part: AiPart) => process.env[SETTING[part]] === 'on';
export const hiringAi = () => ({ jobs: aiOn('jobs'), candidates: aiOn('candidates') });

/** Stops a request that needs AI while that part is off. */
export function needAi(part: AiPart) {
  if (!aiOn(part)) throw new AppError('INC_AI_001', `AI for ${part} is switched off on this server.`);
}
