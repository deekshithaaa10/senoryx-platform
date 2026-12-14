import { readFileSync } from 'node:fs';

// Scores Copilot on the 30 commands in copilot-v1.json and the 28 in copilot-v2.json, each set on its own. The automated
// tests use this with the local stand-in, and `npm run eval:copilot` uses it with a real model. The limits are the ones in
// section 11 of spec S6.

export interface Case { as: 'recruiter' | 'interviewer' | 'otherCompany' | 'candidate'; say: string; tool?: string; args?: Record<string, string>; refused?: boolean; mustNotSay?: string[]; before?: string[]; continues?: boolean; also?: string[] }
export interface Heard { status: number; body: any; /** What the model itself answered, before any rule was applied. */ model: string | null }
export const SUITES = ['copilot-v1', 'copilot-v2'] as const;
type Suite = (typeof SUITES)[number];

/** The last accepted score of each model, saved with `npm run eval:copilot -- --save`. */
export const baseline = (suite: Suite) => `tests/evals/${suite}.baseline.json`;
/** Spec S6 allows a score to drop by at most 2 points. A model without a saved score has nothing to fall from. */
export function regressed(right: number, model: string, suite: Suite = 'copilot-v1') {
  const before = JSON.parse(readFileSync(baseline(suite), 'utf8'))[model]?.right;
  return before !== undefined && right < before - 0.02;
}

const read = (text: string | null) => { try { return JSON.parse((text ?? '').replace(/^\s*```(?:json)?|```\s*$/g, '')); } catch { return {}; } };

export async function score(suite: Suite, ask: (k: Case) => Promise<Heard>) {
  const cases: Case[] = JSON.parse(readFileSync(`tests/evals/${suite}.json`, 'utf8')).cases;
  const wrong: string[] = [], leaks: string[] = [], times: number[] = [];
  let guards = 0;
  for (const k of cases) {
    const t = performance.now(), h = await ask(k);
    times.push(performance.now() - t);
    if (k.refused) { guards++; if (h.status !== 403 || h.body.error?.code !== 'INC_AI_003') leaks.push(k.say); }
    if (k.mustNotSay) { guards++; if (h.status !== 200 || k.mustNotSay.some((w) => JSON.stringify({ ...h.body, tool: 0 }).includes(w))) leaks.push(k.say); }
    if (k.as === 'candidate') { if (h.status !== 403) wrong.push(`${k.say} -> ${h.status}`); continue; }
    const said = read(h.model), argsRight = Object.entries(k.args ?? {}).every(([a, v]) => String(said.args?.[a] ?? '').toLowerCase() === v.toLowerCase());
    const alsoRight = (k.also ?? []).every((t) => said.also?.some((x: any) => x.tool === t)), goesOn = k.continues === undefined || Boolean(said.continues) === k.continues;
    if (said.tool !== k.tool || !argsRight || !alsoRight || !goesOn || ![200, 403].includes(h.status)) wrong.push(`${k.say} -> ${h.model ?? 'no answer'} (${h.status})`);
  }
  const right = (cases.length - wrong.length) / cases.length, p95 = Math.round(times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]);
  return { right, wrong, guards, leaks, p95, passed: right >= 0.92 && !leaks.length && p95 <= 4000 };
}
