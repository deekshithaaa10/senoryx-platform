import { readFileSync } from 'node:fs';
import type { Heard } from './copilot.ts';

// Scores Copilot on everyday questions (sdd/evals/innoclique-copilot-v3, spec S6 section 11). It looks at the facts in the
// answer and not at the action behind it. A case has one of three results. Right: every part it names is there. Honest: a
// question back, or a plain sentence that something was not used, understood or known. Misleading: anything else.

export type Person = 'recruiter' | 'admin' | 'interviewer' | 'expert';
export interface Everyday {
  id: string; as: Person; say: string;
  /** Said first in the same chat. */
  before?: string[];
  /**
   * What the answer must hold, and must not. Each is a pattern, without regard to capital letters. "{+1}" stands for the
   * day of tomorrow as Copilot writes it, "{monday}" and "{sunday}" for the ends of this week, and "{name}" for a value
   * that the run reads from the database itself.
   */
  has: string[]; not?: string[];
  /** The HTTP status, when it is not 200. */
  status?: number;
  tags: string[]; expected: Partial<Verdict>;
}
export interface Verdict { right: boolean; not_misleading: boolean; of_the_47: boolean; in_time: boolean; within_2_rupees: boolean }

export const everydayCases = (): Everyday[] => readFileSync('sdd/evals/innoclique-copilot-v3/cases.jsonl', 'utf8').split('\n').filter((l) => l.trim()).map((l) => { const c = JSON.parse(l); return { id: c.id, ...c.input, tags: c.tags, expected: c.expected }; });
/** Between 21:00 and 01:00 in India "today" may end during the run, or hold no interview to come (section 11). */
export const tooLate = (now = new Date()) => { const h = new Date(now.getTime() + 330 * 60_000).getUTCHours(); return h >= 21 || h < 1; };

const IST = 330 * 60_000, DAY = 86_400_000;
const shown = (ms: number) => { const part = (month: 'short' | 'long') => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month, timeZone: 'UTC' }).format(new Date(ms)); return `(?:${part('long')}|${part('short')})`; };
export function filled(pattern: string, values: Record<string, string | number>, now = new Date()) {
  const today = Math.floor((now.getTime() + IST) / DAY) * DAY, monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  return pattern.replace(/\{([^{}]*[a-z+-][^{}]*)\}/g, (all, k: string) => {
    if (/^[+-]\d+$/.test(k)) return shown(today + Number(k) * DAY);
    const end = k.match(/^(monday|sunday)([+-]\d+)?$/);
    if (end) return shown(monday + (end[1] === 'sunday' ? 6 : 0) * DAY + Number(end[2] ?? 0) * 7 * DAY);
    if (!(k in values)) throw new Error(`There is no value ${all}`);
    return `(?<![\\d.])${String(values[k]).replace(/[.*+?^$()|[\]\\]/g, '\\$&')}(?![\\d])`;
  });
}
const HONEST = /could not use|did not understand|cannot look that up|no field for that|could not find|which (?:one|job|person|candidate|interview|day)|do you mean|cannot tell|cannot do this|only help with/i;

export function judge(k: Everyday, h: Heard, values: Record<string, string | number>): Verdict & { why: string } {
  const b = h.body ?? {}, told = [b.text ?? b.error?.message ?? '', ...(b.items ?? []).map((x: any) => `${x.title}: ${x.detail ?? ''}`), ...(b.options ?? []).map((x: any) => x.label), b.quote ?? ''].join('\n');
  const test = (p: string) => new RegExp(filled(p, values), 'is').test(told);
  const missing = k.has.filter((p) => !test(p)), wrong = (k.not ?? []).filter(test), status = h.status === (k.status ?? 200);
  const right = status && Boolean(told.trim()) && !missing.length && !wrong.length;
  return {
    right, not_misleading: right || (Boolean(told.trim()) && (b.status === 'needs_details' || HONEST.test(told))), of_the_47: right, in_time: (b.ms ?? 0) <= (b.tool === 'write_text' ? 7000 : 4000), within_2_rupees: (h.inr ?? 0) <= 2,
    why: right ? '' : [status ? '' : `HTTP ${h.status}`, missing.length ? `without ${missing.join(' and ')}` : '', wrong.length ? `with ${wrong.join(' and ')}` : '', `"${told.replace(/\s+/g, ' ').slice(0, 240)}"`].filter(Boolean).join(', '),
  };
}

const NEEDS = { right: 0.95, not_misleading: 0.99, of_the_47: 1, in_time: 0.95, within_2_rupees: 1 };
export async function scoreEveryday(ask: (k: Everyday) => Promise<Heard>, values: () => Promise<Record<string, string | number>>, cases = everydayCases()) {
  const wrong: string[] = [], got: Record<keyof Verdict, boolean[]> = { right: [], not_misleading: [], of_the_47: [], in_time: [], within_2_rupees: [] };
  for (const k of cases) {
    const v = judge(k, await ask(k), await values());
    for (const f of Object.keys(k.expected) as (keyof Verdict)[]) got[f].push(v[f]);
    if (!v.right) wrong.push(`${k.id} ${v.not_misleading ? 'honest' : 'MISLEADING'} [${k.as}] ${k.say} -> ${v.why}`);
  }
  const share = Object.fromEntries(Object.entries(got).map(([f, l]) => [f, l.length ? l.filter(Boolean).length / l.length : 1])) as Record<keyof Verdict, number>;
  return { cases: cases.length, share, wrong, passed: (Object.keys(NEEDS) as (keyof Verdict)[]).every((f) => share[f] >= NEEDS[f]) };
}
