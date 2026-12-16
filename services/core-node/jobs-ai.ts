import { z } from 'zod';
import { aiComplete } from '../../packages/server-kit/ai.ts';
import { AppError } from '../../packages/server-kit/errors.ts';
import { log } from '../../packages/server-kit/log.ts';
import { normalizeSkill, readJobDescription } from '../../packages/server-kit/matching.ts';
import { needAi } from './hiring-ai.ts';

// What the Jobs module asks AI for. The prompts are in Akhil's prompt registry (question_gen, jd_enhance and jd_parse,
// see db/migrations/401). Every answer is checked here before it is used, whichever version of a prompt is live.

/** How long a person waits for AI, with both tries together. Tests shorten it. */
export const limits = { deadlineMs: 25_000 };

/** Asks AI, and once more if the answer can't be used. Call it with no database transaction open. */
async function ask<T>(tenantId: string, prompt: string, answer: z.ZodType<T>, variables: Record<string, string>): Promise<T> {
  needAi('jobs'); // BR-11: off until the eval passes. Reading then falls back to the rules; the rest answer 503.
  const signal = AbortSignal.timeout(limits.deadlineMs);
  const late = new Promise<never>((_, no) => signal.addEventListener('abort', () => no(signal.reason), { once: true }));
  for (let attempt = 1; attempt <= 2 && !signal.aborted; attempt++) {
    try {
      const { text } = await Promise.race([aiComplete({ tenantId, prompt, variables }), late]);
      return answer.parse(JSON.parse(text.replaceAll('\\u0000', ''))); // the database refuses zero bytes
    } catch (err: any) {
      log('warn', 'ai_answer_unusable', { prompt, attempt, reason: err.code ?? err.name });
    }
  }
  throw new AppError('INC_AI_001', 'AI is not answering right now. Try again in a minute.');
}

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const about = (j: any) => ({ job_title: j.title, jd_text: j.jd_raw_text, skills: j.must_have_skills.join(', ') });

const questions = z.object({
  questions: z.array(z.object({
    question_type: z.enum(['standard', 'technical', 'behavioral', 'coding', 'system_design']),
    question_text: text(5, 2000), sample_answer: text(5, 4000), scoring_rubric: text(5, 4000),
  })).min(1).max(10),
  suggested_passing_score: z.number().int().min(0).max(100), suggested_passing_reason: text(1, 500),
});
export const suggestQuestions = (tenantId: string, job: any, r: any) =>
  ask(tenantId, 'question_gen', questions, { ...about(job), round_title: r.title, round_format: r.interview_mode, round_minutes: String(r.duration_minutes) });

const improved = z.object({ description: text(20, 30_000) });
export const improveDescription = async (tenantId: string, job: any) => (await ask(tenantId, 'jd_enhance', improved, about(job))).description;

// Null, or an empty text, means the description does not say.
const said = (max: number) => z.string().trim().max(max).nullable().transform((s) => s || null);
const skills = z.array(text(1, 60)).max(40).transform((xs) => [...new Set(xs.map(normalizeSkill))]);
const years = z.number().min(0).max(60).nullable(), pay = z.number().min(0).max(1_000_000_000).transform(Math.round).nullable();
const inOrder = (lo: number | null, hi: number | null) => lo == null || hi == null || lo <= hi;
const fields = z.object({
  title: said(160), must_have_skills: skills, nice_to_have_skills: skills, experience_min_yrs: years, experience_max_yrs: years,
  location: said(120), work_mode: z.enum(['onsite', 'hybrid', 'remote']).nullable(), ctc_min_inr: pay, ctc_max_inr: pay,
}).refine((r) => inOrder(r.experience_min_yrs, r.experience_max_yrs) && inOrder(r.ctc_min_inr, r.ctc_max_inr), 'A lowest value is above its highest.');

/** Reads a description with AI, or with fixed rules when AI can't answer. `read_by` says which. */
export async function readDescription(tenantId: string, jd: string) {
  try {
    return { ...await ask(tenantId, 'jd_parse', fields, { jd_text: jd }), read_by: 'ai' as const };
  } catch (err) {
    if (err instanceof AppError && err.code === 'INC_AI_001') return { ...readJobDescription(jd), read_by: 'rules' as const };
    throw err;
  }
}
