// A pretend AI router the tests control: each test says what it answers, and can act before it does.
import { connectAi } from '../packages/server-kit/ai.ts';
import { AppError } from '../packages/server-kit/errors.ts';
import { limits } from '../services/core-node/jobs-ai.ts';

/** The values each of Akhil's prompts wants (db/migrations/401). The real router refuses a call that misses one. */
const WANTED: Record<string, string> = {
  jd_parse: 'jd_text', jd_enhance: 'jd_text,job_title,skills', question_gen: 'jd_text,job_title,round_format,round_minutes,round_title,skills',
  resume_parse: 'resume_text', match_score: 'jd_text,job_title,must_have_skills,nice_to_have_skills,profile',
};
type Answer = (prompt: string, variables: any, call: number) => unknown;
export interface Router { calls: { prompt: string; variables: any; at: number }[]; use(a: Answer): void; close(): void }

/**
 * Stands in for llm-router-service behind Akhil's aiComplete(). An object is written out as JSON, and `undefined` means
 * no model answered. tests/s2-ai-router.test.ts uses the real one.
 */
export async function startRouter(): Promise<Router> {
  const calls: Router['calls'] = [];
  const use = (answer: Answer) => {
    calls.length = 0;
    connectAi(async ({ tenantId, prompt, variables }) => {
      calls.push({ prompt, variables, at: performance.now() });
      const fits = tenantId && Object.keys(variables).sort().join() === WANTED[prompt] && Object.values(variables).every((v) => typeof v === 'string');
      const out = fits ? await answer(prompt, variables, calls.length) : undefined;
      if (out === undefined) throw new AppError('INC_AI_001');
      return { text: typeof out === 'string' ? out : JSON.stringify(out) } as any;
    });
  };
  return { calls, use, close: noRouter };
}
/** A server nobody connected to a router. */
export const noRouter = () => { connectAi(); };

export const DEADLINE = limits.deadlineMs;
/** Runs with a short deadline, against a router that answers after it. Then waits for that late answer to arrive. */
export async function hurried<T>(router: Router, late: unknown, fn: () => Promise<T>): Promise<T> {
  let answered!: () => void;
  const wasAnswered = new Promise<void>((ok) => { answered = ok; });
  router.use(async () => { await new Promise((ok) => setTimeout(ok, 900)); answered(); return late; });
  limits.deadlineMs = 300;
  try {
    const t = performance.now(), out = await fn(), took = performance.now() - t;
    if (took >= 900) throw new Error(`waited ${Math.round(took)} ms for an answer it should have given up on`);
    await wasAnswered;
    await new Promise((ok) => setTimeout(ok, 100));
    return out;
  } finally { limits.deadlineMs = DEADLINE; }
}

export const question = (n: number) => ({ question_type: 'technical', question_text: `Suggested question ${n}?`, sample_answer: `A good answer to question ${n}.`, scoring_rubric: `One point for naming trade-off ${n}.` });
export const suggestion = (n = 1, score = 65, reason = 'The role needs solid, not expert, SQL.') =>
  ({ questions: Array.from({ length: n }, (_, i) => question(i + 1)), suggested_passing_score: score, suggested_passing_reason: reason });
