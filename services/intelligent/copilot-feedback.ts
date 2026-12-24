import { HIRING, INTERVIEWERS } from '../../packages/server-kit/http.ts';
import { when } from '../../packages/server-kit/records.ts';
import { ask, choices, clean, didYouMean, fits, pin, pinned, pointedAt, type Args, type Call, type Choice, type Tool } from './copilot-finding.ts';
import { RECOMMENDS } from './copilot-lookups.ts';
import { andList, firstName } from './copilot-reading.ts';

// Feedback after an interview, in the words of the interviewer (S6 BR-28). Every value is read by plain rules from what
// the person typed. What the AI model gives only says where to look, so nothing it makes up can reach a scorecard.

type Verdict = 'advance' | 'hold' | 'decline';
export interface Feedback { score?: number; /** Another scale than 100, as it was said. */ scale?: string; recommendation?: Verdict; ratings: Record<string, number>; strengths?: string; develop?: string; /** Ratings that could not be used. */ odd: string[] }
/** The five skills of the feedback form, with the words people use for them. */
const SKILLS: [string, string, string][] = [
  ['technical', 'Technical skill', 'technical(?: skills?| knowledge| ability)?|coding(?: skills?)?'], ['problem_solving', 'Problem solving', 'problem[- ]solving(?: skills?)?'], ['communication', 'Communication', 'communications?(?: skills?)?'],
  ['behavioral', 'Working with others', 'working with others|team ?work|behaviou?ral(?: skills?)?|behaviou?r|collaboration'], ['role_fit', 'Fit for the role', '(?:role |job |culture )?fit(?: for the (?:role|job))?'],
];
export const SKILL_NAME = Object.fromEntries(SKILLS.map(([id, name]) => [id, name]));
export const SKILL_WORDS = `\\b(?:${SKILLS.map(([, , w]) => w).join('|')})\\b`;
/** The skills of the form that are named in a text. */
export const skillsNamed = (s: string) => SKILLS.filter(([, , words]) => new RegExp(`\\b(?:${words})\\b`, 'i').test(s)).map(([id]) => id);

/** Numbers that count something else: "technical 5 years". */
const UNITS = '(?!\\s*\\+?\\s*(?:years?|yrs?|months?|weeks?|days?|hours?|hrs?|minutes?|mins?|projects?|questions?|problems?(?!\\s+solving)|tests?|examples?|times|points? more|people|rounds?|interviews?|tasks?)\\b)';
/** "75 to 80" is no single number. */
const N = `(\\d{1,3})(?!\\d|\\.\\d|\\s*(?:-|–|to|or)\\s*\\d)${UNITS}`, FULL = '(?:\\s*(?:%|percent|(?:/|out of)\\s*100\\b))?', NOT_ELSE = '(?!\\s*(?:/|(?:out )?of)\\s*(?!100\\b)\\d)', FIRST = '(?<![\\d.]|/\\s*|\\bout of\\s+)';
const IS = '\\s*(?:(?:is|was|were|are|should be|would be|of|to|at|as|:|=|-)\\s*)?(?:(?:very )?(?:excellent|good|great|strong|average|fair|okay|ok|weak|poor)\\s+)?(?:(?:about|around|only|just)\\s+|~\\s*)?(?:from\\s+\\d{1,3}\\s+to\\s+)?', ANY = SKILLS.map(([, , w]) => w).join('|');
const upTo100 = (n: number) => (n >= 0 && n <= 100 ? n : undefined);

/** The ratings, and the text without them, so that a rating is never taken for the overall score. */
function ratingsIn(text: string) {
  const ratings: Record<string, number> = {}, odd: string[] = [], skill = (w: string) => skillsNamed(w)[0];
  let rest = text;
  const take = (re: string, f: (all: string, ...m: string[]) => void) => { rest = rest.replace(new RegExp(re, 'gi'), (all: string, ...m: any[]) => { f(all, ...m); return ' '; }); };
  // Technical and coding are one skill of the form, so a second number for it is named as not used.
  const rate = (id: string, n: string, all: string) => { const ok = upTo100(Number(n)); if (ok === undefined || (id in ratings && ratings[id] !== ok)) odd.push(all.trim()); else ratings[id] = ok; };
  // "60 technical, 80 communication": the numbers come first in all of it.
  take(`(?:^|[,.;:]\\s*|\\band\\s+)(?:\\d{1,3}\\s+(?:${ANY})\\b\\s*(?:,|and\\b|&)?\\s*){2,}(?!${IS}\\d)`, (all) => { for (const m of all.matchAll(new RegExp(`(\\d{1,3})\\s+(${ANY})\\b`, 'gi'))) rate(skill(m[2]), m[1], m[0]); });
  // "Communication and technical both 80" is about two of them. With no "both", nobody knows it of the first.
  take(`\\b(${ANY})\\s+(?:and|&)\\s+(${ANY})${IS}(?:both|each)${IS}${FIRST}${N}${NOT_ELSE}${FULL}`, (all, x, y, n) => { rate(skill(x), n, all); rate(skill(y), n, all); });
  take(`\\b(${ANY})\\s+(?:and|&)\\s+(${ANY})${IS}${FIRST}${N}${NOT_ELSE}${FULL}\\s+(?:each|both)\\b`, (all, x, y, n) => { rate(skill(x), n, all); rate(skill(y), n, all); });
  for (const m of rest.matchAll(new RegExp(`(?<!\\b(?:good|great|strong|clear|very|excellent)\\s+)\\b(${ANY})(?=\\s+(?:and|&)\\s+(?:${ANY})${IS}${N}${NOT_ELSE})`, 'gi'))) odd.push(m[1]);
  take(`${FIRST}${N}${FULL}\\s+(?:for|in|on)\\s+(?:the\\s+)?(${ANY})\\b(?!\\s+(?:test|round|interview|question|task|exercise|challenge|part)s?\\b)`, (all, n, w) => rate(skill(w), n, all));
  take(`\\b(${ANY})(?:\\s+(?:score|rating))?${IS}${N}${NOT_ELSE}${FULL}`, (all, w, n) => rate(skill(w), n, all));
  // "Communication 8 out of 10" is on another scale, and is named as not used.
  take(`\\b(?:${ANY})(?:\\s+(?:score|rating))?${IS}\\d+(?:\\.\\d+)?\\s*(?:/|out of)\\s*\\d+\\b|(?<![\\d.])\\d+(?:\\.\\d+)?\\s*(?:/|out of)\\s*\\d+\\s+(?:for|in|on)\\s+(?:the\\s+)?(?:${ANY})\\b`, (all) => { odd.push(all.trim()); });
  return { ratings, odd, rest };
}
/** Before "score is 80": the start of a part, or a word that says whose score it is. "Her test score was 45" is about a test. */
const OWN_SCORE = '(?:^|[,.;:!?(\\-]\\s*|\\b(?:the|my|an?|overall|final|total|her|his|their|and|with|give|gave|change|set|make|update|new)\\s+)';
/** The number beside "score", "overall", "out of 100" or "/100". Two different ones count as none. */
function scoreIn(text: string, asked: boolean): { score?: number; scale?: string } {
  const elsewhere = '(?!\\s*%?\\s+(?:in|on|at)\\b)', all = (re: string) => [...text.matchAll(new RegExp(re, 'gi'))].map((m) => Number(m[1]));
  const found = [...new Set([
    ...all(`\\boverall(?:\\s+(?:score|rating))?${IS}${N}${NOT_ELSE}`), ...all(`${FIRST}${N}\\s*(?:%|percent|(?:/|out of)\\s*100\\b)?\\s+overall\\b`), ...all(`\\b(?:score|rating)\\s*[:=]?\\s*${N}${NOT_ELSE}`), ...all(`${OWN_SCORE}(?:score|rating)${IS}${N}${NOT_ELSE}`),
    ...all(`\\bscored?\\s+(?:(?:her|him|them)\\s+)?(?:at\\s+)?${N}${NOT_ELSE}${elsewhere}`), ...all(`${FIRST}${N}\\s*(?:/|out of)\\s*100\\b${elsewhere}`),
  ])];
  if (found.length) return { score: found.length === 1 ? upTo100(found[0]) : undefined };
  const other = [...text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(?:\/|out of)\s*(\d+)\b/gi)].find((m) => Number(m[1]) <= Number(m[2]) && m[2] !== '100');
  if (other) return { scale: `${other[1]} out of ${other[2]}` };
  const numbers = text.match(/\d+(?:\.\d+)?/g) ?? [];
  return { score: asked && numbers.length === 1 && /^\d+$/.test(numbers[0]) && new RegExp(N).test(text) ? upTo100(Number(numbers[0])) : undefined };
}
const FORWARD = '(?:mov(?:e|ing)\\b(?:\\s+(?:her|him|them|it|on))?\\s+(?:forward|ahead)|advance|(?<!\\b(?:in|during|at|for) (?:the |a |her |his |their )?)next round|hire)', FILL = '(?:to|be|go|would|should|want|wish|recommend|suggest|think|for|the|a|an|her|him|them|we|i|you|ready)';
const VERDICTS: [Verdict, RegExp][] = [
  ['decline', new RegExp(`(?:\\b(?:not|never|no|cannot)|n['’]t)\\s+(?:${FILL}\\s+){0,4}${FORWARD}\\b|\\b(?:decline|reject)\\b`, 'gi')], ['advance', new RegExp(`\\b${FORWARD}\\b`, 'gi')], ['hold', /\b(?:on hold|hold(?!\s+(?:an?|the|his own|her own)\b)|wait)\b/gi],
];
/** One of the three recommendations. Two of them, or a "not" that fits none, count as none, and then it is asked. */
function verdictIn(text: string): Verdict | undefined {
  // "Hold on" and "wait, let me check" ask for a moment, and "should I move forward?" is a question.
  text = text.replace(/\bhold on\b|\bwait\b(?=\W*(?:let me|an? (?:second|minute|moment|sec|bit)|i (?:need|have|want|am|forgot|will)|i['’]|no\b|sorry|actually))|^\W*(?:please\s+)?wait\b(?=\s*[,.!…]+\s*\p{L})/giu, ' ')
    .split(/(?<=[.!?\n])/).filter((x) => !/^\W*(?:should|shall|do you|would you|why|is it|are we|could we|what if)\b|\bshould (?:i|we)\b(?=[^.!]*\?)|\bwhy (?:not|don['’]t)\b/i.test(x)).join('');
  let rest = text;
  const found = VERDICTS.flatMap(([v, re]) => { const next = rest.replace(re, (m) => ' '.repeat(m.length)), hit = next !== rest; rest = next; return hit ? [v] : []; });
  if (found.length !== 1) return undefined;
  // "I am not sure we should advance": the "not" is in the same part of the sentence, and what it means is not certain.
  const word = VERDICTS.find(([v]) => v === found[0])![1];
  const part = text.split(/[,.;:!?\n]|\bbut\b|\band\b/i).find((p) => new RegExp(word.source, 'i').test(p)) ?? '', without = part.replace(new RegExp(word.source, 'gi'), ' ');
  return /\b(?:not|never|unsure|maybe|perhaps|hardly|against|refus\w*|unfit|doubt\w*|unless|if|cannot|too early|hesitat\w*|only after)\b|n['’]t\b/i.test(without) ? undefined : found[0];
}
/** The words of `hint` as they stand in what was typed, or nothing when they are not there. */
function copied(typed: string, hint?: string): string | undefined {
  const words = (hint ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return undefined;
  const as = (l: string[]) => typed.match(new RegExp(l.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]")).join('\\s+'), 'i'))?.[0];
  return as(words) ?? as([...words.slice(0, -1), words.at(-1)!.replace(/[.,;!]+$/, '')]);
}

/** Reads one message. `hints` is what the AI model gave, and `need` the detail that was asked for. `rest` is what is left without the strengths and the ratings. */
export function readFeedback(typed: string, hints: Args, need?: string): Feedback & { rest: string } {
  // A score at the end of what was strong is the score, and strengths that are only ratings are none.
  const words = (copied(typed, hints.strengths) ?? (need === 'strengths' && hints.strengths ? typed.trim() : undefined))?.replace(/(?<=\p{L}.*)[\s,;.]*\b(?:and\s+)?(?:(?:with\s+an?|the|my)\s+)?(?:overall\s+)?(?:score|rating)\b\s*(?:is|was|of|:|=)?\s*\d.*$/iu, ''), develop = copied(typed, hints.develop);
  const strengths = words && /\p{L}{3}/u.test(ratingsIn(words).rest) && !/^\W*(?:(?:please|can you|could you|just)\s+)*(?:write|draft|make up|suggest|generate)\b/i.test(words) ? words : undefined; // "write it for me" is a request
  // Numbers and the recommendation are looked for outside the strengths, where "waits for hints" and "solved 3 of 4" are about the work.
  const outside = [strengths, develop].reduce<string>((s, x) => (x ? s.replace(x, ' , ') : s), typed), all = ratingsIn(outside), score = scoreIn(all.rest, need === 'score');
  const recommendation = verdictIn(outside) ?? (hints.recommendation && verdictIn(typed) === verdictIn(hints.recommendation) ? verdictIn(typed) : undefined);
  return { ...score, recommendation, ratings: all.ratings, strengths, develop, odd: all.odd, rest: all.rest };
}

const SAYS: Record<Verdict, string> = { advance: 'move forward', hold: 'wait', decline: 'do not move forward' };
const BUTTONS: Choice[] = [['Move forward', 'advance'], ['Wait', 'hold'], ['Do not move forward', 'decline']].map(([label, v]) => ({ label, args: { _recommendation: v } }));
const nameOf = (i: any) => `${i.round ?? 'the interview'} for ${i.job}`;

/** "Change my feedback", "update Maya's score" and "change it to 80", and not "gave correct answers". */
const CHANGES = new RegExp(`\\b(?:(?:chang|updat|edit|revis|adjust|amend)(?:e|es|ed|ing)?|correct(?=\\s+(?:my|the|that|this|her|his|their|\\p{L}+['’]s)\\s)|fix)\\s+(?:[\\p{L}'’]+\\s+){0,4}?(?:feedback|score(?:card)?s?|ratings?|recommendation|card|it|that|${ANY})(?!\\p{L})`, 'iu');
const simple = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const ROUND_WORDS = /\b(?:rounds?|interviews?|screens?|calls?|discussions?)\b/g;
/**
 * The interviews whose round is named: "my screening feedback", "in the HR round". `null` means that a round is named that
 * none of them is. `beside` counts only what stands before "round" or "interview".
 */
export function ofRound<T extends { round: string | null }>(list: T[], mine: T[], text: string, beside = false): T[] | null | undefined {
  const s = ` ${simple(text)} `, wordsOf = (i: T) => simple(i.round ?? '').replace(ROUND_WORDS, ' ').split(/\s+/).filter(Boolean), all = new Set(mine.flatMap(wordsOf));
  const near = [...s.matchAll(/(?<= )([\p{L}\p{N}]+) (?=(?:round|interview|screen|call|discussion|feedback|scorecard)s? )/gu), ...(beside ? [] : s.matchAll(/ (?:in|for|from|of|about|after) (?:the |my |her |his |their )?([\p{L}\p{N}]+)(?= )/gu))].map((m) => m[1]).filter((w) => all.has(w));
  const other = [...s.matchAll(/ ([\p{L}]+) round /gu)].map((m) => m[1]).filter((w) => !all.has(w) && !/^(?:the|this|that|my|her|his|their|a|an|last|first|second|third|next|final|latest|same|other|whole|each|every|one|s)$/.test(w));
  if (!near.length) return other.length ? null : undefined;
  const hits = list.filter((i) => near.some((w) => wordsOf(i).includes(w)));
  return hits.length ? hits : null;
}
/** The finished interview that the feedback is about. The ones that still wait for feedback come first. `rest` is the message without strengths and ratings. */
async function whose(c: Call, a: Args, rest: string): Promise<any> {
  const all: any[] = await c.api('GET', '/interviews?view=all'), mine = all.filter((i) => i.interviewer_user_id === c.actor.id), heard = clean(a.candidate), change = CHANGES.test(rest);
  const hiring = (HIRING as string[]).includes(c.actor.role), over = mine.filter((i) => i.status === 'completed'), waits = over.filter((i) => !i.scorecard_id), offer = (l: any[]) => choices(l, 'candidate', (i) => i.candidate, (i) => `${nameOf(i)}, ${when(i.scheduled_start_at)}`);
  const latest = (l: any[]) => [...new Map(l.filter((i) => i.scorecard_id).sort((x, y) => String(x.scheduled_start_at).localeCompare(String(y.scheduled_start_at))).map((i) => [i.candidate_id, i])).values()];
  const kept = over.find((i) => i.id === a._interview);
  // "No, for the HR round" is about another interview with the same person.
  const moved = kept && ofRound(over.filter((i) => i.candidate_id === kept.candidate_id), over, rest);
  if (kept && !(moved && !moved.includes(kept)) && (!heard || pinned(heard) === kept.id || fits(heard.replace(/ <.*>$/, ''), kept.candidate))) return kept;
  if (!heard && !moved) {
    const named = ofRound(change ? latest(over) : waits, over, rest) ?? undefined, about = c.memory.about.candidate, open = named ?? waits, done = named ?? latest(over);
    if (change && done.length) return done.find((i) => i.candidate_id === about) ?? (done.length === 1 ? done[0] : ask('Whose feedback do you want to change?', { need: 'candidate', choices: offer(done), link: '/interviews' }));
    // Somebody else was talked about just now, so it is not certain that this is about the one that waits.
    if (open.length === 1 && (!about || about === open[0].candidate_id || named)) return open[0];
    if (!mine.length && hiring) ask('Only the interviewer of an interview gives feedback about it, and you have led none.', { link: '/interviews' });
    return ask(waits.length ? 'Who is your feedback about?' : 'No finished interview of yours waits for feedback. Whose feedback do you want to change?', { need: 'candidate', choices: offer(waits.length ? open : done), link: '/interviews' });
  }
  const id = moved ? undefined : pinned(heard) ?? pointedAt(c, heard, 'candidate', { text: 'Who is your feedback about?', need: 'candidate' }), is = (i: any) => (moved ? moved.includes(i) : id ? i.id === id || i.candidate_id === id : fits(heard, i.candidate));
  // "Maya" means Maya before it means Mayank.
  const near = over.filter(is), same = moved ? near : near.filter((i) => heard.toLowerCase().split(/\s+/).every((w) => i.candidate.toLowerCase().split(/[\s-]+/).includes(w))), found = same.length ? same : near;
  if (!found.length) {
    const later = mine.find(is), others = all.filter((i) => is(i) && i.status === 'completed' && i.interviewer_user_id !== c.actor.id).sort((x, y) => Number(Boolean(x.scorecard_id)) - Number(Boolean(y.scorecard_id)))[0];
    if (later) ask(`${/^(?:cancelled|no_show|failed)$/.test(later.status) ? `Your interview with ${later.candidate} did not take place` : `Your interview with ${later.candidate} is not finished yet`}, so there is no feedback to give.`, { link: `/interviews/${later.id}` });
    if (hiring) ask(`Only the interviewer of an interview gives feedback about it${others?.interviewer ? `. The interview with ${others.candidate} was led by ${others.interviewer}` : ''}.`, { link: '/interviews' });
    return over.length ? didYouMean(heard, 'an interview of yours with a person', 'candidate', [...new Map(over.map((i) => [i.candidate_id, { id: i.candidate_id, full_name: i.candidate }])).values()], (x) => x.full_name) : ask('You have no finished interview yet.', { link: '/interviews' });
  }
  const round = ofRound(found, over, rest);
  if (round === null && found.length > 1) ask('Which interview is your feedback about?', { need: 'candidate', choices: offer(found) });
  // To change feedback means one that is there. Of those, the latest of each person counts, unless a round is named.
  const those = round ?? found, open = those.filter((i) => !i.scorecard_id), done = round ? those.filter((i) => i.scorecard_id) : latest(those);
  const list = change && done.length ? done : open.length ? open : done;
  return list.length > 1 ? ask('Which interview is your feedback about?', { need: 'candidate', choices: offer(list) }) : list[0];
}

export const giveFeedback: Tool = {
  name: 'give_feedback', args: ['candidate', 'strengths', 'develop', 'ratings', 'score', 'recommendation'], roles: INTERVIEWERS, whom: 'candidate',
  does: "Give or change the person's own feedback after an interview they led, also called a scorecard. Copy everything word for word and leave out what was not said: strengths, develop (what is weak or missing), ratings such as \"communication 80\", score, and recommendation (move forward, wait, do not move forward). Never write feedback for them. Reading feedback is candidate_facts or interview_facts.",
  async run(c, a) {
    const typed = c.typed ?? c.said ?? '', now = readFeedback(typed, a, c.asked);
    // What the model gave is not kept. Only what was read stays, under names that no model can give.
    for (const k of ['strengths', 'develop', 'ratings', 'score', 'recommendation']) delete a[k];
    if (now.score !== undefined) a._score = String(now.score);
    if (now.recommendation) a._recommendation = now.recommendation;
    if (now.strengths) a._strengths = now.strengths;
    if (now.develop) a._develop = now.develop;
    if (Object.keys(now.ratings).length) a._ratings = JSON.stringify({ ...JSON.parse(a._ratings ?? '{}'), ...now.ratings });

    const i = await whose(c, a, now.rest), first = firstName(i.candidate);
    a._interview = i.id; a.candidate = pin(i.candidate, i.id);
    const base = { target: { type: 'interview' as const, id: i.id as string }, about: { candidate: i.candidate_id as string }, link: i.scorecard_id ? `/reports/${i.scorecard_id}` : `/interviews/${i.id}` };
    const card = i.scorecard_id ? await c.api('GET', `/scorecards/${i.scorecard_id}`) : null;
    if (card?.human_reviewed_at) ask(`${card.decided_by ?? 'Somebody'} has made a decision on your feedback for ${i.candidate} already, so it can no longer be changed.`, base);

    const said = { score: a._score, recommendation: a._recommendation, strengths: a._strengths, develop: a._develop, ratings: a._ratings }, heard = now.score !== undefined || now.scale || now.recommendation || now.strengths || now.develop || Object.keys(now.ratings).length;
    const odd = now.odd.length ? ` I could not use ${andList(now.odd.map((x) => `"${x}"`))}, because a rating needs one skill and a number out of 100.` : '';
    if (now.scale && now.score === undefined) { a._score = undefined; ask(`The score counts out of 100, and you said ${now.scale}. What is it out of 100?${odd}`, { ...base, need: 'score' }); }
    const forMe = /\b(?:for me|you (?:write|decide|choose)|suggest|draft|make up)\b/i.test(typed) ? 'I cannot write feedback for you, because it has to be what you saw. ' : '';
    if (!Object.values(said).some(Boolean)) {
      return ask(card ? `${forMe}You gave feedback for ${i.candidate} already, with the score ${Math.round(card.overall_score)}. What did you notice that should be changed? Say it like "score 80" or "communication 70".${odd}`
        : `${forMe}What did you notice in the interview with ${i.candidate}? Tell me what was strong, in your own words.${odd}`, { ...base, need: card ? 'change' : 'strengths' });
    }
    // They answered the card with something that holds no value.
    if (a._shown && !heard) ask(`What should I change in your feedback for ${i.candidate}? Say it like "score 80", "communication 70" or "move forward".${odd}`, { ...base, need: 'change' });

    const strengths = said.strengths ?? card?.strengths ?? '', develop = said.develop ?? card?.areas_to_develop ?? '';
    if (strengths.trim().length < 10) ask(`${forMe}${strengths ? 'Please say a little more. ' : ''}What did you notice in the interview with ${i.candidate} that was strong? One sentence in your own words is enough.${odd}`, { ...base, need: 'strengths' });
    const score = said.score !== undefined ? Number(said.score) : card ? Number(card.overall_score) : ask(`What is your overall score for ${i.candidate}, out of 100?${odd}`, { ...base, need: 'score' });
    const recommendation = (said.recommendation ?? card?.recommendation ?? ask(`What do you recommend for ${i.candidate}?${odd}`, { ...base, need: 'recommendation', choices: BUTTONS })) as Verdict;
    const fresh: Record<string, number> = JSON.parse(said.ratings ?? '{}'), had: any[] = card?.ratings ?? [];
    const ratings = SKILLS.flatMap(([category]) => { const old = had.find((r) => r.category === category); return category in fresh || old ? [{ category, rating_score: fresh[category] ?? Number(old.rating_score), evidence_note: old?.evidence_note ?? '', was: old ? Number(old.rating_score) : undefined }] : []; });

    const was = (value: unknown, before: unknown) => (card && String(value) !== String(before ?? '') ? ` (it was ${before == null || before === '' ? 'empty' : before})` : '');
    const lines = [
      `Score ${score} out of 100${was(score, card && Number(card.overall_score))}.`, `Recommendation: ${SAYS[recommendation]}${was(SAYS[recommendation], card && SAYS[card.recommendation as Verdict])}.`,
      `Strengths: "${strengths}"${was(strengths, card?.strengths)}.`, `To develop: ${develop ? `"${develop}"` : 'nothing'}${was(develop, card?.areas_to_develop ?? '')}.`,
      ratings.length ? `Ratings: ${andList(ratings.map((r) => `${SKILL_NAME[r.category]} ${r.rating_score}${was(r.rating_score, r.was)}${r.evidence_note ? ` ("${r.evidence_note}")` : ''}`))}.` : 'No ratings by skill.',
    ];
    if (card && !lines.some((l) => l.includes('(it was '))) ask(`Your feedback for ${i.candidate} says that already, so there is nothing to change.${odd}`, base);
    const iv = await c.api('GET', `/interviews/${i.id}`), moves = ['applied', 'shortlisted', 'screening', 'interview'].includes(iv.match?.stage);
    a._shown = '1';
    return {
      ...base, text: [`${card ? 'Change' : 'Save'} your feedback for ${i.candidate}, ${nameOf(i)}?`, ...lines, card ? '' : 'Recruiters and organization admins are told.', moves ? `${first} moves to Reviewed.` : ''].filter(Boolean).join(' ') + odd,
      confirm: {
        path: `/interviews/${i.id}/scorecard`, body: { overall_score: score, recommendation, strengths, areas_to_develop: develop, ratings: ratings.map(({ was: _, ...r }) => r) },
        done: `Your feedback for ${i.candidate} is saved: score ${score}, and you recommend ${RECOMMENDS[recommendation]}.`, link: base.link, opens: '/reports/',
        still: card ? { path: `/scorecards/${card.id}`, is: { updated_at: card.updated_at } } : { path: '/interviews?view=all', id: i.id, is: { scorecard_id: i.scorecard_id ?? null } },
      },
    };
  },
};
