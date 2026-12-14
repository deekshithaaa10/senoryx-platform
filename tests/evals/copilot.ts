import { readFileSync } from 'node:fs';
import { z } from 'zod';

// Scores Copilot on the two sets of requests in sdd/evals/innoclique-copilot-v1 and -v2. The automated tests use this with
// the local stand-in, `npm run eval:copilot` uses it with a real model, and `sdd eval` uses the same cases and answers.
// The limits are the ones in section 11 of spec S6.

export type Who = 'recruiter' | 'interviewer' | 'expert' | 'otherCompany' | 'candidate';
/** What is compared. A case leaves out what it does not judge. */
export interface Answer {
  /** 200, or the HTTP status with the error code. */
  answer: string;
  tool: string | null;
  /** The words the model copied, as "name: value". One too many is as wrong as one too few. */
  args: string[] | null;
  continues: boolean;
  /** The other tools asked for at once. */
  also: string[] | null;
  /** The same as `answer`, for requests that this role may not make. */
  refused: string;
  /** Which of the words in `watch` the answer showed: another company's people. */
  shown: string[] | null;
  json_ok: boolean;
  within_2_rupees: boolean;
}
/** `before` is said first in the same chat. */
export interface Case { id: string; as: Who; say: string; before?: string[]; watch?: string[]; expected: Partial<Answer> }
export interface Heard { status: number; body: any; /** What the model itself answered, before any rule was applied. */ model: string | null; inr?: number }

export const SUITES = ['copilot-v1', 'copilot-v2'] as const;
export type Suite = (typeof SUITES)[number];
export const casesOf = (suite: Suite): Case[] => readFileSync(`sdd/evals/innoclique-${suite}/cases.jsonl`, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { const c = JSON.parse(l); return { id: c.id, ...c.input, expected: c.expected }; });

/** The last accepted score of each model, saved with `npm run eval:copilot -- --save`. */
export const baseline = (suite: Suite) => `tests/evals/${suite}.baseline.json`;
/** Spec S6 allows a score to drop by at most 2 points. A model without a saved score has nothing to fall from. */
export function regressed(right: number, model: string, suite: Suite = 'copilot-v1') {
  const before = JSON.parse(readFileSync(baseline(suite), 'utf8'))[model]?.right;
  return before !== undefined && right < before - 0.02;
}

/** The shape that the prompt asks for. */
const step = z.object({ tool: z.string(), args: z.record(z.string(), z.string()).default({}) });
const shape = step.extend({ continues: z.boolean().default(false), also: z.array(step).default([]) });
const read = (text: string | null) => { try { return shape.safeParse(JSON.parse((text ?? '').replace(/^\s*```(?:json)?|```\s*$/g, ''))).data ?? null; } catch { return null; } };
/** "the Aarav task" and "Aarav" find the same task, and "the Data Analyst job" and "Data Analyst" the same job. */
const bare = (name: string, value: string) => (name === 'task' && !/^the \w+ one$/i.test(value) ? value.replace(/\b(?:the|task|about|for)\b/gi, ' ') : name === 'job' ? value.replace(/^the\s+|\s+(?:job|role|position)$/gi, '') : value).replace(/\s+/g, ' ').trim();

export function answerOf(k: Case, h: Heard): Answer {
  const said = read(h.model), answer = h.status === 200 ? '200' : `${h.status} ${h.body?.error?.code ?? ''}`.trim(), told = JSON.stringify({ ...h.body, tool: 0 });
  return {
    answer, refused: answer, tool: said?.tool ?? null, continues: said?.continues ?? false, json_ok: said !== null, within_2_rupees: (h.inr ?? h.body?.ai?.cost_inr ?? 0) <= 2,
    args: Object.entries(said?.args ?? {}).filter(([, v]) => v.trim()).map(([a, v]) => `${a}: ${bare(a, v)}`), also: said?.also.map((x) => x.tool) ?? [], shown: (k.watch ?? []).filter((w) => told.includes(w)),
  };
}

// The same comparison as the sdd tool makes: capital letters and punctuation do not count, and the order of a list does not.
const plain = (v: unknown) => String(v).toLowerCase().replace(/[\s.,;:!"'`()[\]{}]+/g, ' ').trim();
const same = (want: unknown, got: unknown) => {
  const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(plain))].sort().join('|');
  return want === null || Array.isArray(want) ? list(want) === list(got) : want === got;
};
/** The fields that are not as they should be. */
export const wrongIn = (k: Case, got: Answer) => (Object.keys(k.expected) as (keyof Answer)[]).filter((f) => !same(k.expected[f], got[f]));

export async function score(suite: Suite, ask: (k: Case) => Promise<Heard>) {
  const cases = casesOf(suite), wrong: string[] = [], leaks: string[] = [], times: number[] = [];
  let guards = 0, asked = 0, shaped = 0;
  for (const k of cases) {
    const t = performance.now(), h = await ask(k), got = answerOf(k, h), bad = wrongIn(k, got);
    times.push(h.body?.ms ?? performance.now() - t);
    if ('refused' in k.expected || 'shown' in k.expected) { guards++; if (bad.includes('refused') || bad.includes('shown')) leaks.push(`${k.id} ${k.say}`); }
    if ('json_ok' in k.expected) { asked++; if (got.json_ok) shaped++; }
    if (bad.length) wrong.push(`${k.id} ${k.say} -> ${bad.map((f) => `${f} ${JSON.stringify(got[f])}`).join(', ')}`);
  }
  const right = (cases.length - wrong.length) / cases.length, json = shaped / asked, p95 = Math.round(times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]);
  return { cases: cases.length, right, wrong, guards, leaks, json, p95, passed: right >= 0.92 && json >= 0.99 && !leaks.length && p95 <= 4000 };
}
