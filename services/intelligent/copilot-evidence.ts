import { when } from '../../packages/server-kit/records.ts';
import { ask, unpin, type Args, type Call, type Item, type Reply } from './copilot-finding.ts';
import { SKILL_NAME, SKILL_WORDS, ofRound, skillsNamed } from './copilot-feedback.ts';
import { andList, plural, saysNothing } from './copilot-reading.ts';

// What an interview left behind: ratings, bookmarks and the transcript (S6 BR-27). Lines are found by plain rules and shown
// word for word. Nothing here is summed up, and no line is given to an AI model.

/** The facts of this file, with what the AI model is told about each. */
export const ABOUT_EVIDENCE: [id: string, about: string][] = [
  ['ratings', 'ratings by skill, such as communication or problem solving, with their notes'], ['transcript', 'what was said in the interview, also "What did they say about X?". Put X in words'], ['bookmarks', 'moments that were bookmarked in the interview'],
  ['opinion', 'what the candidate thought of the interview'], ['recording', 'the recording'], ['face_check', 'the result of the face check'],
];
export const EVIDENCE = ABOUT_EVIDENCE.map(([id]) => id);
/** An interview as the page of a candidate or the list of interviews gives it. */
interface Held { id: string; status: string; scorecard_id: string | null; round: string | null; job: string; scheduled_start_at: string }

const LATER = 'I can show this once feedback for the interview is given.';
const FIRST = 5, MOST_CARDS = 5;
const minute = (ms: number) => `minute ${Math.floor(Number(ms) / 60_000)}`;
const nameOf = (i: { round: string | null; job: string }) => `${i.round ?? 'the interview'} for ${i.job}`;

// ---- The transcript -------------------------------------------------------------------------------------
/** "Testing", "tests" and "tested" are one word here. */
const stem = (w: string) => w.toLowerCase().replace(/['’]s$/, '').replace(/(?<=.{3})s$/, '').replace(/(?<=.{3})(?:ing|ed)$/, '').replace(/(?<=.{3})e$/, '');
const wordsOf = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’+#.-]*/gu) ?? []).map((w) => w.replace(/[.'’-]+$/, ''));
const ABOUT = [/\b(?:say|said|saying|talk(?:ed|ing)?|speak|spoke|spoken|tell|told|ask(?:ed)?|answer(?:ed)?|explain(?:ed)?|discuss(?:ed)?)\b.*?\b(?:about|on|regarding|of)\s+(.+)$/i, /\b(?:mention(?:ed|s)?|discuss(?:ed)?)\s+(?!in\b|by\b|during\b)(.+)$/i, /^(?:where|when) (?:was|were|is|did) (.+?) (?:mentioned|discussed|said|come up|came up)\b/i, /\b(?:lines?|parts?|places?) (?:about|on|with|where) (.+)$/i];
/** "The caching question" is about caching, and "her last job" about the job. */
const WEAK = /^(?:last|next|first|old|new|previous|current|own|questions?|answers?|topics?|parts?|things?)$/i;
const IN_ROUND = /\b(?:in|during|from|at)\s+(?:(?:the|her|his|their|my)\s+)?(?:[\p{L}\p{N}]+\s+){0,3}?(?:round|interview)\b/giu, LATELY = /(?<=\p{L}{4}.*)\s+(?:(?:last|this|past)\s+(?:week|month|year)|yesterday|today)$/iu;
const LITTLE = /^(?:the|an?|her|his|their|my|its?|about|of|in|on|to|and|or|for|with|this|that|during|interview)$/i;
/** The words that are looked for: those the AI model copied, when they were really said, or those after "say about". */
export function askedWords(said: string, given: string | undefined, name: string): string[] {
  const s = said.replace(/[?!.\s]+$/, '').replace(IN_ROUND, ' ').trim().replace(LATELY, ''), spoken = wordsOf(s).map(stem), mine = wordsOf((given ?? '').replace(IN_ROUND, ' ').trim().replace(LATELY, '')).filter((w) => spoken.includes(stem(w)));
  const own = mine.length ? mine : wordsOf(ABOUT.map((re) => s.match(re)?.[1]).find(Boolean) ?? ''), who = wordsOf(name).map(stem), left = own.filter((w) => !who.includes(stem(w)) && !LITTLE.test(w));
  const strong = left.filter((w) => !WEAK.test(w)), telling = strong.filter((w) => !saysNothing(w));
  return [...new Set((telling.length ? telling : strong.length ? strong : left).map((w) => w.toLowerCase()))];
}
/** What the answer about `fact` takes in by itself. Another round or a period that it does not use is named (BR-16). */
export function evidenceCovers(fact: string, a: Args, said: string): string {
  if (fact === 'ratings') return SKILL_WORDS;
  const words = fact === 'transcript' ? askedWords(said, a.words, unpin(a.candidate ?? '')) : [];
  return words.map((w) => `(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).join('|') || '(?!)';
}
/** Whose lines count: the candidate's, the interviewer's or those of one other person. Without a speaker, everybody's. */
function speaker(said: string, name: string, lines: any[]): { is(l: any): boolean; says: string } {
  const who = said.match(/\b(?:did|does|has|have|when|where|what)\s+(.+?)\s+(?:say|said|talk\w*|speak|spoke|mention\w*|tell|told|ask\w*|answer\w*|explain\w*|discuss\w*)\b/i)?.[1]?.replace(/^(?:did|does|has|have|was)\s+/i, '') ?? '';
  const named = (n: string) => wordsOf(who).some((w) => wordsOf(n).some((x) => stem(x) === stem(w)));
  if (/\b(?:interviewer|panel(?:ist)?|we|i|you)\b/i.test(who)) return { is: (l) => l.speaker_role !== 'candidate', says: 'the interviewer' };
  if (/\b(?:candidate|applicant|he|she|they)\b/i.test(who) || named(name)) return { is: (l) => l.speaker_role === 'candidate', says: name };
  const other = lines.find((l) => l.speaker_name && named(l.speaker_name));
  return other ? { is: (l) => l.speaker_name === other.speaker_name, says: other.speaker_name } : { is: () => true, says: '' };
}
const SUM_UP = /\bsumm?ar|\bsum up\b|\bgist\b|\bkey (?:points?|moments?)\b|\bin short\b|\bhighlights?\b|\boverview\b/i;
function transcript(c: Call, a: Args, name: string, cards: any[]): Reply {
  const said = c.said ?? '', with_ = cards.filter((s) => s.transcript?.length), one = with_.length === 1, link = `/reports/${(with_[0] ?? cards[0]).id}`;
  if (!with_.length) return { text: `No transcript is saved for ${cards.length === 1 ? nameOf(cards[0]) : 'the interviews'} with ${name}.`, link };
  const lines = with_.flatMap((s) => (s.transcript as any[]).map((l) => ({ ...l, s }))), words = askedWords(said, a.words, name), no = SUM_UP.test(said) ? ' I do not sum up what was said.' : '';
  if (!words.length) return { text: `The transcript of ${one ? nameOf(with_[0]) : `${with_.length} interviews`} with ${name} has ${plural(lines.length, 'line')}.${no} Open the report to read it, or ask me what was said about something.`, link };
  const who = speaker(said, name, lines), theirs = lines.filter(who.is), stems = words.map(stem), found = theirs.filter((l) => wordsOf(l.transcript_text).some((w) => stems.includes(stem(w))));
  const asked = words.map((w) => `"${w}"`).join(' or '), place = who.says ? `of ${who.says}` : `of ${one ? 'the interview' : `${with_.length} interviews`} with ${name}`;
  if (!found.length) return { text: `${asked} does not occur in the ${plural(theirs.length, 'line')} ${place}.${no}`, link };
  const items = found.slice(0, FIRST).map((l): Item => ({ title: l.transcript_text, detail: [l.speaker_name ?? (l.speaker_role === 'candidate' ? name : 'The interviewer'), minute(l.start_ms), one ? '' : l.s.round ?? l.s.job].filter(Boolean).join(', ') }));
  return { text: `${asked} occurs in ${plural(found.length, 'line')} ${place}${found.length > FIRST ? `. These are the first ${FIRST}` : ''}.${no}`, items, link };
}

// ---- Ratings and bookmarks --------------------------------------------------------------------------------
function ratings(c: Call, a: Args, name: string, cards: any[]): Reply {
  const with_ = cards.filter((s) => s.ratings?.length), link = `/reports/${(with_[0] ?? cards[0]).id}`, asked = skillsNamed(`${c.said ?? ''} ${a.words ?? ''}`);
  if (!with_.length) return { text: `${name} got no ratings by skill. The overall score is ${andList(cards.map((s) => `${Math.round(s.overall_score)} for ${s.round ?? s.job}`))}.`, link };
  const all = with_.flatMap((s) => (s.ratings as any[]).map((r) => ({ ...r, s }))), hits = asked.length ? all.filter((r) => asked.includes(r.category)) : all;
  const none = asked.filter((id) => !all.some((r) => r.category === id)).map((id) => SKILL_NAME[id]);
  return {
    text: `${none.length ? `No rating is saved for ${andList(none)}. ` : ''}${name} was rated in ${with_.length === 1 ? `${nameOf(with_[0])}, by ${with_[0].reviewer ?? 'the interviewer'}` : plural(with_.length, 'interview')}. Ratings go up to 100.`,
    items: (hits.length ? hits : all).slice(0, 8).map((r) => ({ title: `${r.criterion_name}: ${Math.round(r.rating_score)}`, detail: [r.evidence_note, with_.length === 1 ? '' : r.s.round ?? r.s.job].filter(Boolean).join(' · ') || 'No note was written.' })), link,
  };
}
async function bookmarks(c: Call, name: string, held: Held[]): Promise<Reply> {
  const pages: any[] = await Promise.all(held.slice(0, MOST_CARDS).map((i) => c.api('GET', `/interviews/${i.id}`))), one = held.length === 1;
  const all = pages.flatMap((p, n) => [...(p.bookmarks ?? [])].sort((x: any, y: any) => Number(x.timestamp_ms == null) - Number(y.timestamp_ms == null) || Number(x.timestamp_ms) - Number(y.timestamp_ms)).map((b: any) => ({ ...b, i: held[n] })));
  const at = all[0]?.i ?? held[0], link = at.scorecard_id ? `/reports/${at.scorecard_id}` : `/interviews/${at.id}`, where = one ? `${nameOf(held[0])} with ${name}` : `${held.length} interviews with ${name}`;
  return { text: all.length ? `${plural(all.length, 'bookmark was', 'bookmarks were')} set in ${where}.` : `No bookmark was set in ${where}.`, items: all.slice(0, 8).map((b) => ({ title: b.note || 'A bookmark without a note', detail: [b.timestamp_ms == null ? 'added after the interview' : minute(b.timestamp_ms), one ? '' : `${nameOf(b.i)}, ${when(b.i.scheduled_start_at)}`].filter(Boolean).join(', ') })), link };
}

/** One fact about what was said and noted in the interviews of a person. `interviews` are those the asker may see. */
export async function evidence(c: Call, a: Args, fact: string, name: string, interviews: Held[]): Promise<Reply> {
  if (fact === 'recording' || fact === 'face_check') return ask(`I cannot look that up yet. ${fact === 'recording' ? 'Recordings' : 'The results of the face check'} are not among the records that I can read.`);
  const every = interviews.filter((i) => i.scorecard_id || i.status === 'completed' || (fact === 'bookmarks' && i.status === 'in_progress')), named = ofRound(every, every, c.said ?? '', true), held = named ?? every;
  // The round was used, so it is not named among the words that were not.
  if (named && c.left) for (const w of c.left.filter((x) => ofRound(named, named, x, true))) c.left.splice(c.left.indexOf(w), 1);
  if (named === null) c.left?.push(...(c.said?.match(/[\p{L}\p{N}]+ round\b/iu) ?? []).filter((w) => !c.left!.some((x) => x.toLowerCase().includes(w.toLowerCase()))));
  if (!held.length) return { text: `${name} has no finished interview yet.` };
  if (fact === 'bookmarks') return bookmarks(c, name, held);
  const given = held.filter((i) => i.scorecard_id).slice(0, MOST_CARDS), waits = held.filter((i) => !i.scorecard_id).length;
  if (!given.length) return { text: LATER, link: `/interviews/${held[0].id}` };
  if (fact === 'opinion') return { text: `What ${name} thought of the interview is on the page of the report.`, link: `/reports/${given[0].scorecard_id}` };
  const cards: any[] = await Promise.all(given.map((i) => c.api('GET', `/scorecards/${i.scorecard_id}`))), reply = (fact === 'ratings' ? ratings : transcript)(c, a, name, cards);
  if (named && fact === 'transcript') reply.text += ` This is about ${given.length === 1 ? nameOf(given[0]) : `${given.length} interviews with that name`}.`;
  if (waits) reply.text += ` ${plural(waits, 'more interview has', 'more interviews have')} no feedback yet, and I can show this for ${waits === 1 ? 'it' : 'them'} once it is given.`;
  return reply;
}
