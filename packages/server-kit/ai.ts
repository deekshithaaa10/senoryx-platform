import type { z } from 'zod';
import { config } from './config.ts';
import { AppError } from './errors.ts';
import { log } from './log.ts';
import { traceparent } from './trace.ts';

/** A prompt as the prompt registry stores it, plus the shape its answer must have. `key` is also the router's task name. */
export interface Prompt<T> {
  key: string; system: string; user: string; variables: string[]; tier: 'fast_low_cost' | 'standard'; temperature: number; maxOutputTokens: number;
  answer: z.ZodType<T>;
}

/**
 * Runs a prompt through the AI router and returns its answer, checked. An answer that can't be used is asked for once
 * more. Both tries share one deadline, so nobody waits longer than that. Call it with no database transaction open.
 */
export async function aiComplete<T>(tenantId: string, p: Prompt<T>, variables: Record<string, string>): Promise<T> {
  const url = config.aiRouterUrl, signal = AbortSignal.timeout(config.aiDeadlineMs);
  if (!url) throw new AppError('INC_AI_001', 'AI is not connected on this server.');
  for (let attempt = 1; attempt <= 2 && !signal.aborted; attempt++) {
    try {
      const text = url === 'stand-in' ? savedAnswer(p.key, variables) : await ask(url, signal, tenantId, p, variables);
      // Some models wrap JSON in a code block. The database refuses zero bytes.
      return p.answer.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '').replaceAll('\\u0000', '')));
    } catch (err: any) {
      log('warn', 'ai_answer_unusable', { prompt: p.key, attempt, reason: err.name === 'Error' ? err.message : err.name });
    }
  }
  throw new AppError('INC_AI_001', 'AI is not answering right now. Try again in a minute.');
}

async function ask(url: string, signal: AbortSignal, tenantId: string, p: Prompt<unknown>, variables: Record<string, string>): Promise<string> {
  const res = await fetch(`${url}/internal/llm/complete`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-internal-token': config.internalToken ?? '', traceparent: traceparent() ?? '' },
    body: JSON.stringify({ tenant_id: tenantId, task_type: p.key, prompt_key: p.key, variables, max_output_tokens: p.maxOutputTokens }),
  });
  const body: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`The AI router answered ${res.status} ${body?.error?.code ?? ''}`);
  return String(body?.text ?? '');
}

/** Saved answers for your own computer, used until AI_ROUTER_URL is set. They only show how the screens work. */
function savedAnswer(key: string, v: Record<string, string>): string {
  if (key === 'question_gen') {
    const skills = v.must_have_skills.split(', ').filter(Boolean).slice(0, 3), topics = skills.length ? skills : [v.title];
    return JSON.stringify({
      questions: topics.map((t) => ({
        question_type: 'technical', question_text: `Sample question: what is the hardest problem you have solved with ${t}?`,
        sample_answer: `Names a real problem, says why ${t} was the right choice, and gives a result that was measured.`, scoring_rubric: '5: clear problem, choice and result. 3: one of them is vague. 1: no real example.',
      })),
      passing_score: 65, passing_reason: 'Sample suggestion. A connected AI model gives a real one.',
    });
  }
  if (key === 'jd_enhance') return JSON.stringify({ description: `${v.description.slice(0, 29_000)}\n\nSample improvement: a connected AI model rewrites the text above.` });
  throw new Error(`There is no saved answer for ${key}`);
}
