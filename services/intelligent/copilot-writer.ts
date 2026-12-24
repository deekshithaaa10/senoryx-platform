import { aiComplete } from '../../packages/server-kit/ai.ts';
import { HIRING, INTERVIEWERS } from '../../packages/server-kit/http.ts';
import { ask, bareJob, fits, job, pinned, unpin, type Args, type Call, type Reply, type Tool } from './copilot-finding.ts';
import { FACTS } from './copilot-facts.ts';
import { personal } from './copilot-reading.ts';
import { aiTimeLeft } from './llm-router-service.ts';
import { GUIDE, guideText } from './site-guide.ts';

// The one text that an AI model writes in Copilot: a draft, or advice on how to hire (S6 BR-20). It is marked, it is saved
// nowhere but in the chat, and it is checked before it is shown. The model gets the person's own words and, for those who may
// read it, the job. It gets nothing about a candidate.

const MARK = 'Written by AI. Please check it before you use it.';
/** Read each time, so it can be switched off without a restart of anything else. Only exactly "on" switches it on. */
const isOn = () => process.env.AI_COPILOT_TEXT === 'on';
const KINDS = {
  job_description: { what: 'a job description', guide: 'create_job' }, questions: { what: 'interview questions', guide: 'job_rounds' },
  message: { what: 'the wording of a message to a candidate', guide: 'message_candidate' }, advice: { what: 'advice on how to hire', guide: undefined },
} as const;
/** One request may cost INR 2.00 in all, and one text at most this much: the limit of the task "copilot_text" (migration 406). */
const ALL_INR = 2, TEXT_INR = 0.9, REWRITE_MS = 3000;

/** "Should I hire Maya?" asks for a decision about a person, and that is not for an AI model. */
const DECIDES = /\b(?:should|shall|would|can|do|is|are)\b.*\b(?:hir(?:e|ing)|reject|select|choose|pick|offer|advance|shortlist|good|right|fit|suitable)\b|\bbetter\b/i;

const MONEY = /(?:₹|\brs\.?|\binr|\$|€|£|\busd)\s?(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|lpa|crores?|cr|k|l)?\b|\b(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|lpa|crores?|rupees|dollars|inr)\b/gi;
const UNIT = (u = '') => (/^(?:l|la|lpa)/i.test(u) ? 100_000 : /^cr/i.test(u) ? 10_000_000 : /^k/i.test(u) ? 1000 : 1);
/** Every amount of money in a text, as a number of rupees, or of whatever it is in. */
const amounts = (text: string) => [...text.matchAll(MONEY)].map((m) => Number((m[1] ?? m[3]).replaceAll(',', '')) * UNIT(m[2] ?? m[4]));
/** What is wrong with a text, or undefined. `given` is what the person and the job said, so an amount from there may be used. */
function wrongWith(text: string, given: string, names: string[]) {
  const theirs = amounts(given), plain = [...given.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replaceAll(',', '')));
  if (amounts(text).some((n) => !theirs.includes(n) && !plain.includes(n))) return 'It names an amount of money that was not given.';
  if (personal(text, names)) return 'It mentions gender, age, religion, family, health or something else about who a person is.';
  return text.trim() ? undefined : 'It is empty.';
}

/** The job they named, for those who may read jobs. One that nobody has is no reason to stop: the text is then written from their words. */
async function namedJob(c: Call, a: Args): Promise<{ text: string; note: string; title?: string }> {
  if (!a.job) return { text: '', note: '' };
  if (!(HIRING as string[]).includes(c.actor.role)) return { text: '', note: 'I did not use the job itself, only your own words.' };
  const rows: any[] = await c.api('GET', '/jobs'), id = pinned(a.job), found = rows.filter((j) => (id ? j.id === id : fits(bareJob(a.job), j.title)));
  if (!found.length) return { text: '', note: `You have no job called "${unpin(a.job)}", so I used your own words only.` };
  const j = await c.api('GET', `/jobs/${(await job(c, a, 'Which job?')).id}`), years = j.experience_min_yrs ?? j.experience_max_yrs;
  return {
    title: j.title, note: `I used your job ${j.title}.`,
    text: [`Title: ${j.title}`, j.department && `Department: ${j.department}`, j.location && `City: ${j.location}`, years != null && `Years of experience: ${[j.experience_min_yrs, j.experience_max_yrs].filter((x) => x != null).join(' to ')}`,
      j.must_have_skills?.length && `Skills: ${j.must_have_skills.join(', ')}`, j.jd_raw_text && `Description: ${String(j.jd_raw_text).slice(0, 3000)}`].filter(Boolean).join('\n'),
  };
}

export const writeText: Tool = {
  name: 'write_text', args: ['kind', 'job', 'candidate'], roles: INTERVIEWERS,
  does: 'Write a draft, or give general advice on how to hire. kind is job_description, questions (interview questions), message (the wording of a message, email or letter, when they want a draft and do not ask to send their own words) or advice (how to hire or interview well). job is the job it is for and candidate the person it is for, only if said. Whether to hire somebody is not advice: use candidate_facts with results.',
  async run(c, a): Promise<Reply> {
    const kind = (a.kind ?? '').trim().toLowerCase().replace(/\s+/g, '_') as keyof typeof KINDS, k = KINDS[kind];
    if (!k) return ask('What should I write?', { need: 'kind', choices: [['A job description', 'job_description'], ['Interview questions', 'questions'], ['A message', 'message'], ['Advice on hiring', 'advice']].map(([label, v]) => ({ label, args: { kind: v } })) });
    const said = c.said ?? '';
    if (kind === 'advice' && a.candidate && DECIDES.test(said)) {
      if ((HIRING as string[]).includes(c.actor.role)) return FACTS.find((t) => t.name === 'candidate_facts')!.run(c, Object.assign(a, { fact: 'results' }));
      return ask('Recruiters and organization admins decide that, with your feedback. You can give your feedback on the interview page.', { link: '/interviews' });
    }
    if (!isOn()) {
      const t = GUIDE.find((x) => x.id === k.guide), can = (t?.roles as string[] | undefined)?.includes(c.actor.role);
      return ask(`Writing by AI is switched off here, so I cannot write ${k.what}.${t && can ? ` You can write it yourself. ${guideText(t, c.actor.role)}` : ''}`, { ...(can && { link: t!.link }) });
    }
    const about = await namedJob(c, a), draft = c.draft ?? '', given = `${said}\n${about.text}\n${draft}`, names = [a.candidate && unpin(a.candidate), about.title].filter((x): x is string => Boolean(x));
    let spent = c.spent ?? 0, text = '', wrong: string | undefined = '';
    for (let n = 1; n <= 2 && wrong !== undefined; n++) {
      // The first text is always tried. A second one only with enough time and money left, so that a request stays within both.
      if (n > 1 && (aiTimeLeft() < REWRITE_MS || spent + TEXT_INR > ALL_INR)) break;
      const r = await aiComplete({ tenantId: c.actor.tenantId, prompt: 'copilot_text', variables: { kind: k.what, command: said, job: about.text, draft, problem: wrong && `Your last text could not be used. ${wrong} Write it again without that.` } });
      spent += r.cost_inr; text = r.text.trim(); wrong = wrongWith(text, given, names);
    }
    if (wrong !== undefined) return ask(`I cannot write this in a way that I may show you. ${wrong} Try it in other words.`);
    return { text: `${MARK}${about.note ? ` ${about.note}` : ''}\n\n${text}`, draft: text, spent: spent - (c.spent ?? 0) };
  },
};
