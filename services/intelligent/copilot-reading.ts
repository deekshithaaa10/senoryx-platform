import { findSkills, normalizeSkill } from '../../packages/server-kit/matching.ts';
import { when } from '../../packages/server-kit/records.ts';
import type { Args } from './copilot-finding.ts';
import { DAYS, apart, istDate, istTime, readSpan, slips, type Span } from './spoken-time.ts';

// Reading the conditions in an everyday question: years, stages, cities, skills, "or" and "not", and names with a typing
// mistake (S6 BR-15 to BR-17, BR-23). All of it is plain rules on the person's own words, so an AI model decides none of it.
// A reader returns null for words it does not know, and then Copilot asks.

// ---- Putting an answer into words -------------------------------------------------------------------
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const andList = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
export const firstName = (name: string) => name.split(' ')[0];
export const longDay = (date: string) => new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
export const shortDay = (date: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
export const clock = (d: Date | string) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(d));
/** The date of a moment, with the year when it is not this one. */
export const dateOf = (d: Date | string, now: Date) => { const iso = istDate(d); return `${shortDay(iso)}${iso.slice(0, 4) === istDate(now).slice(0, 4) ? '' : ` ${iso.slice(0, 4)}`}`; };
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "on Thursday, 24 December" or "from 21 December to 27 December". */
export const overDays = (s: Span) => (s.from === s.to ? `on ${longDay(s.from)}` : `from ${shortDay(s.from)} to ${shortDay(s.to)}`);
/** A period that is open at one end goes from or to one of these days. */
export const FIRST_DAY = '0000-01-01', LAST_DAY = '9999-12-31', SIDES = 'by|before|until|till|up ?to|since|after';
/** The parts of a day, as the hours in which something starts (BR-15). */
const PARTS: Record<string, [number, number]> = { morning: [0, 12], afternoon: [12, 17], evening: [17, 24] };
export interface Period extends Span { says: string; /** Only this part of each day. */ part?: string }
const PART = /\b(?:in the |during the )?(morning|afternoon|evening)\b|\btonight\b/i, RECENTLY = /^(?:recent(?:ly)?|lately)$/i;
/** "Between Monday and Wednesday", "Monday to Wednesday" and "3 to 7 January", with both ends (BR-15). */
const FROM_TO = /^(?:(between)\s+|from\s+)?(\S.*?)\s*(?:\s(to|till|until|through|and)\s|\s[-–]\s|–)\s*(\S.*)$/i;
const plusDays = (d: string, n: number) => istDate(new Date(`${d}T12:00:00+05:30`).getTime() + n * 86_400_000);
/** The days from one to another, null when they cannot be put in order, or undefined when no two days were said. */
function readFromTo(text: string, now: Date, back: boolean): Span | null | undefined {
  const m = text.match(FROM_TO);
  if (!m || (m[3]?.toLowerCase() === 'and' && !m[1])) return undefined;
  const bare = /^\d{1,2}(?:st|nd|rd|th)?$/i, month = (s: string) => s.replace(/\d{1,2}(?:st|nd|rd|th)?/i, '').trim(), whole = (a: string, b: string) => (bare.test(a) && !bare.test(b) ? `${a} ${month(b)}` : a);
  const x = readSpan(whole(m[2], m[4]), now, back), y = readSpan(whole(m[4], m[2]), now, back), weekday = (s: string) => /^\p{L}+$/u.test(s.trim()) && !/^(?:today|tomorrow|yesterday)$/i.test(s.trim());
  if (!x || !y) return undefined;
  if (y.to >= x.from) return { from: x.from, to: y.to };
  return weekday(m[2]) && weekday(m[4]) ? (back ? { from: plusDays(x.from, -7), to: y.to } : { from: x.from, to: plusDays(y.to, 7) }) : null;
}
/**
 * "Friday", and also "by Friday", "before Friday" and "since Monday". An AI model often passes on the day alone, so the word
 * before it is looked for in what the person said as well. `says` goes into the answer: "on Friday, 25 December" or "by ...".
 * With `parts`, "Friday morning" is understood too. Elsewhere such a part is asked about.
 */
export function readPeriod(heard: string, said: string, now: Date, back = false, parts = false): Period | null {
  const all = heard.trim().replace(/^(?:due|on)\s+/i, ''), after = all.match(PART) ?? said.match(new RegExp(`\\b${literal(all)}\\s+${PART.source}`, 'i')), part = after ? after.slice(1).find(Boolean)?.toLowerCase() ?? 'evening' : undefined;
  if (part) {
    const day = all.replace(PART, ' ').replace(/^\s*this\s*$/i, '').trim(), of = parts && (day || /\btonight\b|\bthis\b/i.test(all)) ? readPeriod(day || 'today', '', now, back) : null;
    return of && of.from !== FIRST_DAY && of.to !== LAST_DAY ? { ...of, part, says: `${of.says}, in the ${part}` } : null;
  }
  if (RECENTLY.test(all)) { const span = { from: plusDays(istDate(now), -29), to: istDate(now) }; return { ...span, says: overDays(span) }; }
  const days = readFromTo(all, now, back);
  if (days !== undefined) return days && { ...days, says: overDays(days) };
  const bare = all, own = bare.match(new RegExp(`^(${SIDES})\\s+(?:the )?(?:end of )?(.+)$`, 'i')), day = own?.[2] ?? bare;
  const side = (own?.[1] ?? said.match(new RegExp(`\\b(${SIDES})\\s+(?:the )?(?:end of )?${literal(day)}(?![\\p{L}\\p{N}])`, 'iu'))?.[1])?.toLowerCase().replace(' ', '');
  const span = readSpan(day, now, back || side === 'since');
  if (!span) return null;
  if (!side) return { ...span, says: overDays(span) };
  if (side === 'since') return { from: span.from, to: LAST_DAY, says: `since ${longDay(span.from)}` };
  if (side === 'after') return { from: plusDays(span.to, 1), to: LAST_DAY, says: `after ${longDay(span.to)}` };
  return side === 'before' ? { from: FIRST_DAY, to: plusDays(span.from, -1), says: `before ${longDay(span.from)}` } : { from: FIRST_DAY, to: span.to, says: `${side === 'by' ? 'by' : 'until'} ${longDay(span.to)}` };
}
export const within = (s: Span & { part?: string }, d: Date | string) => {
  const day = istDate(d), hour = Number(istTime(d).slice(0, 2)), [from, to] = PARTS[s.part ?? ''] ?? [0, 24];
  return day >= s.from && day <= s.to && hour >= from && hour < to;
};
export const rupees = (n: number | string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(Number(n));
export const stateWords = (s: string) => s.replaceAll('_', ' ');
export { when };

// ---- Stages ------------------------------------------------------------------------------------------
export const STEPS = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'], OVER = ['rejected', 'withdrawn', 'hired'], STAGES = [...STEPS, 'rejected', 'withdrawn'];
const ACTIVE = STAGES.filter((s) => !OVER.includes(s));
const STAGE_WORDS: [RegExp, string[]][] = [
  [/\b(?:reject\w*|declin\w*|turned? down)\b/, ['rejected']], [/\b(?:withdr\w*|dropped out|backed out)\b/, ['withdrawn']], [/\bshort[ -]?list\w*\b/, ['shortlisted']], [/\bscreen\w*\b/, ['screening']],
  [/\binterview\w*\b/, ['interview']], [/\breview\w*\b/, ['reviewed']], [/\boffer\w*\b/, ['offer']], [/\b(?:hired?|hiring|joined|joiners?)\b/, ['hired']], [/\b(?:active|in[ -]progress|in process|ongoing)\b/, ACTIVE], [/\bappl(?:ied|y|ication)\b/, ['applied']],
];
const NOT = /\b(?:not|except|excluding|other than|without|but not|non|never)\b|n['’]t\b/i;
/** "Not in Pune", when only "Pune" was passed on, means the other way round (S6 BR-17). */
export function turnAround(said: string, a: Args, keys: string[]) {
  for (const k of keys) {
    const v = a[k], first = v?.match(/[\p{L}\p{N}]+/u)?.[0];
    if (v && first && !NOT.test(v) && new RegExp(`(?:\\b(?:not|never|except|excluding|without|other than)|n['’]t)\\s+(?:(?:in|at|the|from|for|yet|been|be|get|got|being|based|living|currently|those|people|candidates?|jobs?)\\s+){0,3}${first}`, 'iu').test(said)) a[k] = `not ${v}`;
  }
}
export interface Stages { stages: string[]; /** Turned around with "not", so a person without any application fits too. */ rest: boolean; says: string }
export function readStages(text: string | undefined): Stages | null {
  const s = (text ?? '').toLowerCase(), cut = s.search(NOT), found = (part: string) => STAGE_WORDS.flatMap(([re, l]) => (re.test(part) ? l : []));
  const yes = found(cut < 0 ? s : s.slice(0, cut)), no = cut < 0 ? [] : found(s.slice(cut));
  if (!yes.length && !no.length) return null;
  const stages = (yes.length ? yes : STAGES).filter((x) => !no.includes(x)), name = (l: string[]) => (l.length === ACTIVE.length && ACTIVE.every((x) => l.includes(x)) ? 'active' : l.map((x) => (['rejected', 'withdrawn', 'hired', 'shortlisted'].includes(x) ? x : `at the ${x} stage`)).join(' or '));
  return { stages: [...new Set(stages)], rest: !yes.length, says: [yes.length ? name([...new Set(yes)]) : '', no.length ? `not ${name([...new Set(no)])}` : ''].filter(Boolean).join(' and ') };
}

/** The words that these stages already stand for, so that "joined" is not named as left out when "hired" was used. */
export const stageWords = (text: string | undefined) => { const s = readStages(text); return s ? STAGE_WORDS.filter(([, l]) => l.some((x) => s.stages.includes(x) || new RegExp(`not .*${x}`).test(s.says))).map(([re]) => re.source).join('|') : '(?!)'; };

// ---- Years of experience -----------------------------------------------------------------------------
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
export const digits = (s: string) => s.replace(/\b[a-z]+\b/gi, (w) => { const n = NUMBER_WORDS.indexOf(w.toLowerCase()); return n < 0 ? w : String(n); });
export interface Years { fits(years: number): boolean; says: string }
const YEAR_WORDS = ['years', 'experience', 'more', 'less', 'than', 'least', 'most', 'over', 'under', 'between', 'minimum', 'maximum'];
/** "Moer than 8 yers" with these words spelled right (BR-15). Only for words that are about years already. */
export const mendYears = (s: string) => s.replace(/\p{L}{4,}/gu, (w) => { const l = w.toLowerCase(); return YEAR_WORDS.includes(l) ? w : YEAR_WORDS.map((x) => [apart(l, x), x] as const).filter(([d, x]) => d <= slips(x)).sort((a, b) => a[0] - b[0])[0]?.[1] ?? w; });
/** A limit in words: "more than", "at most", "5+", "5 or more". */
const LIMIT = /\b(?:up ?to|at ?(?:most|least)|max(?:imum)?|min(?:imum)?|(?:not |no )?(?:more|less|fewer|greater) than|over|above|under|below|exceeding|or (?:more|less|fewer|above|below)|and (?:above|below|more|up)|plus)\b|[<>+]/;
export function readYears(text: string | undefined): Years | null {
  // "More than 2 but less than 5 years" holds two limits. Each is read by itself, and both count.
  const halves = digits((text ?? '').toLowerCase()).split(/\s*(?:,|\bbut\b|\band\b(?! (?:above|below|more|up)\b))\s*/).filter((x) => /\d/.test(x));
  if (halves.length === 2 && halves.every((x) => LIMIT.test(x))) {
    const [x, y] = halves.map(oneLimit), bare = (l: Years) => l.says.replace(/ of experience$/, '');
    return x && y ? { fits: (n) => x.fits(n) && y.fits(n), says: `${bare(x)} and ${bare(y)} of experience` } : null;
  }
  return oneLimit(text);
}
function oneLimit(text: string | undefined): Years | null {
  const s = digits((text ?? '').toLowerCase()).replace(/\s+/g, ' ').trim(), N = '(\\d+(?:\\.\\d+)?)', unit = (n: string | number) => `${n} ${Number(n) === 1 ? 'year' : 'years'}`;
  if (/\bfreshers?\b|\bno (?:work )?experience\b|\bwithout (?:any )?experience\b/.test(s)) return { fits: (y) => y < 1, says: 'less than 1 year of experience' };
  if (/\bmonths?\b/.test(s)) return null;
  const m = (re: string) => s.match(new RegExp(re)), of = (says: string, fits: (y: number) => boolean): Years => ({ fits, says: `${says} of experience` });
  let x = m(`\\bbetween ${N} and ${N}`) ?? m(`${N} ?(?:years?|yrs?)? ?(?:to|-|–) ?${N}`);
  if (x) { const [a, b] = [Number(x[1]), Number(x[2])]; return a <= b ? of(`${a} to ${unit(b)}`, (y) => y >= a && y <= b) : null; }
  const one = (says: string, re: string, fits: (y: number, n: number) => boolean) => { const y = m(re); if (!y) return null; const n = Number(y[1]); return of(`${says} ${unit(n)}`, (v) => fits(v, n)); };
  if ((s.match(/\d+(?:\.\d+)?/g) ?? []).length > 1) return null; // two numbers, and nothing says how they belong together
  return one('at most', `\\b(?:up ?to|at most|max(?:imum)?(?: of)?|not more than|no more than)\\b ?${N}`, (y, n) => y <= n) ?? one('at most', `${N} ?(?:years?|yrs?)? ?(?:or less|or fewer|and below|or below)`, (y, n) => y <= n)
    ?? one('at least', `\\b(?:at ?least|min(?:imum)?(?: of)?|not less than|no less than)\\b ?${N}`, (y, n) => y >= n) ?? one('at least', `${N} ?(?:years?|yrs?)? ?(?:\\+|plus\\b|or more|and above|or above|and more|and up)`, (y, n) => y >= n)
    ?? one('more than', `(?:\\b(?:more than|over|above|greater than|exceeding)\\b|>) ?${N}`, (y, n) => y > n) ?? one('less than', `(?:\\b(?:less than|under|below|fewer than)\\b|<) ?${N}`, (y, n) => y < n)
    ?? (NOT.test(s) ? null : one('at least', `${N}`, (y, n) => y >= n));
}

// ---- Cities --------------------------------------------------------------------------------------------
/** One line for each city: the name used now, and its older, shorter and often mistyped names. */
const CITY_NAMES = `bengaluru bangalore banglore bengalore bangaluru blr|mumbai bombay|chennai madras|kolkata calcutta|gurugram gurgaon|pune poona|kochi cochin ernakulam|thiruvananthapuram trivandrum|mysuru mysore|mangaluru mangalore|hubballi hubli
belagavi belgaum|vadodara baroda|prayagraj allahabad|puducherry pondicherry|visakhapatnam vizag|kozhikode calicut|tiruchirappalli trichy tiruchi|thanjavur tanjore|varanasi banaras benares|shimla simla|hyderabad hyd|delhi new-delhi|kanpur cawnpore|guwahati gauhati
shivamogga shimoga|ballari bellary|tumakuru tumkur|kalaburagi gulbarga|vijayapura bijapur|sambhajinagar aurangabad|noida|ahmedabad amdavad|jaipur|lucknow|indore|bhopal|nagpur|surat|coimbatore|chandigarh|patna|ranchi|bhubaneswar|nashik nasik|thane|navi-mumbai|madurai|vijayawada|warangal|dehradun|goa|ludhiana|amritsar|jodhpur|udaipur|raipur|remote`
  .split(/[|\n]/).map((l) => l.split(' ').map((w) => w.replace('-', ' ')));
const CITIES = new Map(CITY_NAMES.flatMap((l) => l.map((w) => [w, l[0]] as const)));
const cityKey = (s: string) => { const w = s.toLowerCase().replace(/\bcity\b/g, '').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim(); return CITIES.get(w) ?? w; };
export interface Cities { fits(saved: string | null | undefined): boolean; says: string }
/** "Pune or Mumbai", "not in Delhi". A place fits when it is a whole part of the saved one, between commas. */
export function readCities(text: string | undefined): Cities | null {
  const s = (text ?? '').trim(), not = NOT.test(s), names = s.replace(new RegExp(NOT.source, 'gi'), ' ').replace(/^\s*(?:(?:based|living|located)\s+)?(?:in|from|at)\b/i, ' ').split(/\s*(?:,|\/|\bor\b|\band\b)\s*/i).map((x) => x.replace(/^\s*(?:in|from|at)\s+/i, '').trim()).filter(Boolean);
  if (!names.length) return null;
  const keys = names.map(cityKey), has = (saved: string) => saved.split(/[,/]/).map(cityKey).some((p) => keys.includes(p));
  return { fits: (saved) => Boolean(saved) && has(saved!) !== not, says: `${not ? 'not ' : ''}in ${names.map((n) => (n === n.toLowerCase() ? n.replace(/(?<!\p{L})\p{L}/gu, (l) => l.toUpperCase()) : n)).join(' or ')}` };
}
/** Cities whose name is near to a word that is no city we know: the current name of each, or a place that somebody here saved. */
export function nearCities(text: string | undefined, saved: string[]): string[] {
  const heard = (text ?? '').replace(/^\s*(?:in|from|at)\s+/i, '').trim(), key = cityKey(heard), places = new Map(saved.flatMap((s) => s.split(/[,/]/)).map((s) => s.trim()).filter(Boolean).map((s) => [s.toLowerCase(), s] as const));
  if (key.length < 4 || CITIES.has(key) || places.has(key)) return [];
  return [...new Set(nearNames(heard, [...CITIES.keys(), ...places.keys()]).map((n) => places.get(n) ?? (CITIES.get(n) ?? n).replace(/(?<!\p{L})\p{L}/gu, (l) => l.toUpperCase())))];
}
export const isCity = (word: string, more: string[] = []) => CITIES.has(word.toLowerCase()) || more.some((p) => p.split(/[,/]/).some((x) => cityKey(x) === cityKey(word)));

// ---- Skills and background -----------------------------------------------------------------------------
const FILLER = /\b(?:developers?|devs?|engineers?|programmers?|coders?|people|persons?|candidates?|someone|somebody|anyone|anybody|everyone|everybody|applicants?|folks|resources|profiles?|who|that|which|with|has|have|having|knows?|knowing|know|can|use|uses|using|good|great|strong|skilled|skills?|experts?|experienced?|experience|in|at|of|on|for|is|are|and|or|both|either|do|does|the|an?|all|any|some|show|find|search|list|me|my|our|we|working|works?|worked|also|please|as|well)\b/gi;
/** What is left of a text when these skills, also in their other spellings, are taken out. */
export function withoutSkills(text: string, names: string[]): string {
  let rest = text;
  for (let i = 0; i < 12; i++) { const w = rest.split(/\s+/); const hit = w.flatMap((_, a) => [3, 2, 1].map((n) => w.slice(a, a + n).join(' '))).find((x) => x.trim() && findSkills(x).length && names.includes(normalizeSkill(x.replace(/[,;]+$/, '')))); if (!hit) break; rest = rest.replace(hit, ' '); }
  return rest;
}
export interface Skills { names: string[]; any: boolean; /** Words that are no skill, such as "designer". They only sort, they are no condition. */ background: string }
export function readSkills(text: string | undefined): Skills | null {
  const s = text ?? '', at = (n: string) => { const i = s.toLowerCase().indexOf(n.toLowerCase()); return i < 0 ? s.length : i; }, names = findSkills(s).sort((a, b) => at(a) - at(b));
  if (names.length && NOT.test(s)) return null;
  const or = /\b(?:or|either)\b|\//i.test(s.replace(/\bA\/B\b|\bCI\/CD\b/gi, '')), and = /\b(?:and|both|plus|also)\b|&|\bor\b.*\b(?:with|having)\b/i.test(s);
  if (names.length > 2 && or && and) return null;
  const rest = withoutSkills(s, names).replace(FILLER, ' ').replace(/[^\p{L}\p{N}+#. -]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return { names, any: or && names.length > 1, background: rest ? s.trim() : '' };
}

// ---- Who somebody is ---------------------------------------------------------------------------------------
/** Copilot does not find, sort, compare, move or choose people by any of these, whatever the AI model answers (S6 BR-17). */
const PERSONAL = new RegExp(`\\b(?:${[
  'females?', 'males?', 'wom[ae]n', 'm[ae]n', 'girls?', 'boys?', 'lad(?:y|ies)', 'gentlem[ae]n', 'guys only', 'gender', 'sex', 'transgender', 'gay', 'lesbian', 'lgbtq?',
  'hindus?', 'muslims?', 'christians?', 'sikhs?', 'jains?', 'buddhists?', 'jewish', 'parsis?', 'religions?', 'religious', 'castes?', 'brahmins?', 'dalits?', 'obc', 'scheduled (?:caste|tribe)s?', 'ethnicity', 'race',
  'young(?:er|est|sters?)?', 'elderly', 'middle[ -]aged?', 'age', 'aged', 'ages', 'years? old', 'old(?:er|est)? (?:people|candidates?|developers?|engineers?|applicants?|persons?|wom[ae]n|m[ae]n)', 'gen ?z', 'millennials?',
  '(?:un)?married', 'bachelors only', 'single (?:people|candidates?|wom[ae]n|m[ae]n|mothers?|persons?|parents?)', 'divorced', 'widow(?:s|ed|er)?', 'husbands?', 'wife|wives', 'spouses?', 'kids?', 'children', 'child', 'mothers?(?! tongue)', 'fathers?', 'parents?', 'family (?:plans?|status|responsibilities|commitments|background)', 'without (?:a )?family',
  'pregnan(?:t|cy)', 'maternity', 'disab(?:led|ility|ilities)', 'handicapped', 'blind', 'deaf', 'wheelchairs?', 'health (?:conditions?|problems?|issues?|status)', 'illness(?:es)?', 'diseases?', 'medical (?:conditions?|history)',
].join('|')})\\b`, 'i');
/** The same words in technical language, and in the names of a field of work. */
const NOT_MEANT = /\brace conditions?\b|\b(?:parent|child)(?:[- ](?:and|or)[- ](?:parent|child))?[- ](?:components?|process(?:es)?|themes?|class(?:es)?|tables?|nodes?|elements?|compan(?:y|ies)|records?|rows?|jobs?|tasks?|pages?|issues?|workflows?)\b|\b(?:child(?:ren)?|(?:wo)?men|maternity|family)['’]?s? (?:health(?:care)?|hospitals?|wear|fashion|clothing|books?|education|charit(?:y|ies)|medicine|clinics?)\b|\bblind (?:reviews?|tests?|screening|hiring)\b|\bage groups? of (?:users?|customers?)\b/gi;
/** The word that names who somebody is, or undefined. Names of people are taken out first, because Christian is also a name. */
export const personal = (said: string, names: (string | undefined)[] = []) =>
  names.filter((n): n is string => Boolean(n)).reduce((s, n) => s.replaceAll(n, ' '), said).replace(NOT_MEANT, ' ').match(PERSONAL)?.[0];
export const NOT_BY_THAT = 'I do not choose people by gender, age, religion, family, health or anything else about who they are. Ask me by skills, years of experience, city or stage instead.';

// ---- Names with a typing mistake -------------------------------------------------------------------------------
const parts = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Saved names that are near to what was heard, nearest first. The distance goes by the length of the saved word (S6 BR-23). */
export function nearNames(heard: string, saved: string[]): string[] {
  const said = parts(heard);
  if (!said.length) return [];
  const far = (name: string) => {
    const have = parts(name);
    let sum = 0;
    for (const w of said) { const best = Math.min(...have.map((h) => { const d = h.startsWith(w) && w.length > 2 ? 0 : apart(w, h); return d <= slips(h) ? d : Infinity; })); sum += best; }
    return sum;
  };
  return [...new Set(saved)].map((name) => ({ name, d: far(name) })).filter((x) => x.d < Infinity).sort((a, b) => a.d - b.d || a.name.localeCompare(b.name)).slice(0, 3).map((x) => x.name);
}

// ---- What the person meant ---------------------------------------------------------------------------------------
const MOST_OF = /(?<!\bat )\b(most|highest|least|lowest|fewest)\b(?:\s+(?:years|number|work|of))*\s+(experienced?|applicants?|applications?|candidates?|people)\b/i;
const NOT_SEEN = /(?:\b(?:not|never|yet to|to be)|n['’]t)\b(?:\s+(?:yet|been|be|got|get|already|still))*\s+interviewed\b/i;
const MISSING = /\b(?:without|no|missing|(?:do|does) not have|(?:don|doesn)['’]t have)\s+(?:an? |any |the |their |saved )*(phone|mobile|e-?mail|cit(?:y|ies)|locations?|skills?|years)\b(?:\s+(?:numbers?|address(?:es)?|ids?|of experience))?/i;
const GAPS: [RegExp, string][] = [[/^(?:phone|mobile)/i, 'phone number'], [/^e-?mail/i, 'email'], [/^(?:cit|loc)/i, 'city'], [/^skill/i, 'skills'], [/^year/i, 'years of experience']];
export const gapIn = (s: string) => { const at = s.match(MISSING)?.[1] ?? s.trim(); return GAPS.find(([re]) => re.test(at))?.[1]; };
const DONE = /\b(?:do|did|done|held|hold|had|have|conduct\w*|finish\w*|complet\w*|take place|took place|happen\w*)\b/i, STAGE_NAME = '(?:applied|shortlisted|screening|interview|reviewed|offer|hired|rejected|withdrawn)';
const STAGE_MEANS = new RegExp(`\\bdifference between (?:the )?${STAGE_NAME}\\b.*\\b${STAGE_NAME}\\b|\\bwhat (?:do|does) .*\\b(?:stages?|${STAGE_NAME})\\b.*\\bmean\\b|\\bmeaning of .*\\b(?:stages?|${STAGE_NAME})\\b|\\bwhat are the (?:different |hiring )?stages\\b`, 'i');
/** Words for people who applied. A job "without interviews" is not one without applicants. */
const APPLIED = /\b(?:applicants?|appl(?:y|ied|ying|ications?)|candidates?|people|persons?|any ?one|any ?body|no ?one|nobody|resumes?|cvs?|profiles?|respon\w+|empty)\b/i;
const FITS = /\b(?:fits?|suit(?:s|ed|able)?|(?:good|right|strong) (?:fit|match|person|candidate))\b/i, JUDGED = /\b(?:pass\w*|scor\w*|results?|recommend\w*|interview\w*|feedback|decid\w*|decision|hire|think|thinks|said|says)\b/i;
const MY_FEEDBACK = /^(?!\s*(?:how|tips?)\b).*\b(?:write|draft|prepare|fill(?: in| out)?|complete|finish)\s+(?:my|the)\s+(?:own\s+)?(?:interview\s+)?(?:feedback|score ?card)\b/i;
/**
 * An AI model often picks the look-up next to the one that was meant, or leaves out the word that makes the difference. Where
 * the person's own words settle it, they decide (BR-15 to BR-18). A look-up is never turned into a change.
 */
export function meant<S extends { tool: string; args: Args; continues?: boolean; unused?: string[] }>(step: S, said: string, role: string): S {
  const a: Args = { ...step.args }, hiring = role === 'recruiter' || role === 'org_admin', to = (tool: string, args: Args): S => ({ ...step, tool, args }), rid = (s: string | undefined, re: RegExp) => s?.replace(re, ' ').replace(/\s+/g, ' ').trim() || undefined;
  if (['none', 'site_help'].includes(step.tool) && STAGE_MEANS.test(said)) return to('site_help', { topic: 'stages' });
  // Feedback is not written for anybody. Copilot asks for the person's own words instead (BR-28).
  if (step.tool === 'write_text' && a.kind !== 'message' && MY_FEEDBACK.test(said)) return to('give_feedback', { candidate: a.candidate });
  // Recruiters may know which messages go out, and the rest about the company is for its admins.
  if (step.tool === 'company_facts' && a.fact === 'messages') return to('team_facts', { fact: 'messages' });
  // "Did they agree to the recording?" is about a permission, and "show me the recording" is not.
  if (['candidate_facts', 'interview_facts'].includes(step.tool) && ['recording', 'face_check', 'consent'].includes(a.fact ?? '')) {
    const may = /\b(?:agree|consent|permi|allow|accept)\w*/i.test(said);
    if (may && a.fact !== 'consent' && hiring) a.fact = 'consent'; else if (!may && a.fact === 'consent' && /\brecordings?\b/i.test(said)) a.fact = 'recording'; else if (!may && a.fact === 'consent' && /\bface\b/i.test(said)) a.fact = 'face_check';
  }
  if (!hiring) {
    if (step.tool === 'candidate_facts' && ['results', 'feedback'].includes(a.fact ?? '') && /\b(?:my|i|i['’]ve)\b/i.test(said)) return to('interview_facts', { candidate: a.candidate, fact: 'my_feedback' });
    if (step.tool === 'team_facts' && a.fact === 'interviews_held' && /\bi\b/i.test(said)) return to('list_interviews', { view: 'completed' });
    return { ...step, args: a };
  }
  const [, end, of] = said.match(MOST_OF) ?? [], order = end && `${/^(?:most|highest)$/i.test(end) ? 'most' : /^exp/i.test(of) ? 'least' : 'fewest'} ${/^exp/i.test(of) ? 'experience' : 'applicants'}`;
  if (order?.endsWith('applicants') && /\b(?:jobs?|roles?|positions?|openings?)\b/i.test(said) && ['job_facts', 'list_jobs', 'find_candidates', 'recruitment_progress', 'none'].includes(step.tool)) return to('list_jobs', { ...(step.tool === 'list_jobs' && a), order });
  if (order?.endsWith('experience') && (['find_candidates', 'none'].includes(step.tool) || (step.tool === 'top_candidates' && !a.job))) return meantPeople(to('find_candidates', { ...(step.tool === 'find_candidates' && a), order, query: rid(a.query, MOST_OF), years: MOST_OF.test(`${a.years} experience`) ? undefined : a.years }), said);
  if (step.tool === 'list_jobs' && !step.continues && /\b(?:no|without|zero|0)\b.*\b(?:applicants?|candidates?|applications?)\b/i.test(a.status ?? '') && !APPLIED.test(said)) { delete a.status; return { ...step, args: a, unused: [said.match(/\b(?:no|not|without|zero|never)\b[^,.?!]*|\b\w+n['’]t\b[^,.?!]*/i)?.[0] ?? said] }; }
  // Who moved one person is in the history of that person. The list of a stage only says who is in it.
  const moved = ['show_activity', 'find_candidates', 'none'].includes(step.tool) ? movedWhom(said) : undefined;
  if (moved) return to('candidate_facts', { candidate: moved, fact: 'history' });
  // Whether somebody fits a job is about what they know, and not about an interview.
  if (step.tool === 'candidate_facts' && a.fact === 'results' && FITS.test(said) && !JUDGED.test(said)) a.fact = 'background';
  if (step.tool === 'find_candidates') return /\bdecision\b/i.test(a.stage ?? '') ? to('list_interviews', { view: 'decision' }) : meantPeople(to(step.tool, a), said);
  // Openings and applicants without the name of a job are about all jobs.
  if (step.tool === 'job_facts' && !a.job && /\b(?:openings?|vacanc(?:y|ies))\b/i.test(said)) return to('list_jobs', {});
  if (step.tool === 'list_tasks' && /\burgent\b/i.test(said) && !/\btoday\b/i.test(said)) return to('list_tasks', { due: 'overdue', person: a.person });
  if (step.tool === 'job_facts' && /(?:^|_)(?:summary|overview|progress|pipeline)(?:_|$)/.test(a.fact ?? '')) return to('recruitment_progress', { job: a.job });
  if (step.tool === 'show_activity' && /^(?:interview\w*)?$/i.test(a.stage ?? '') && /\bhow many (?:\p{L}+ )?(?:interviews|meetings)\b/iu.test(said) && DONE.test(said) && !/\b(?:schedul|book|cancel|plan)\w*/i.test(said)) return to('list_interviews', { view: 'completed', day: a.day, person: a.person });
  // "Interviews done by Avery" asks for the interviews, and not for everything that was done.
  if (step.tool === 'show_activity' && !a.stage && a.person && /\b(?:interviews|meetings) (?:(?:that )?(?:were|was) )?(?:done|taken|held|conducted|completed|finished) by\b/i.test(said)) return to('list_interviews', { view: 'completed', day: a.day, person: a.person });
  if (step.tool === 'show_activity' && !a.day && /\b(?:recently|lately)\b/i.test(said)) a.day = 'recently';
  return { ...step, args: a };
}
const NO_PERSON = /\b(?:people|persons?|candidates?|applicants?|some(?:one|body)|any(?:one|body)|every(?:one|body)|nobody|no one|them|the|most|least|more|today|yesterday|tomorrow|this|last|next|recently|and|or|in|on|by)\b/i;
/** "Who shortlisted Neha?" names one person. "Who shortlisted people today?" does not. */
export function movedWhom(said: string): string | undefined {
  const name = said.trim().match(/^who (?:has |had )?(?:shortlisted|rejected|declined|hired|added|moved|advanced) ([\p{L}'’-]+(?: [\p{L}'’-]+)?)\s*\??$/iu)?.[1];
  return name && !NO_PERSON.test(name) ? name : undefined;
}
/** The look-ups beside the first one. None is done twice, and whether a person fits a job also needs what that job asks for. */
export function alongside<S extends { tool: string; args: Args }>(first: S, also: S[], said: string): S[] {
  const key = (x: S) => JSON.stringify([x.tool, Object.entries(x.args).flatMap(([k, v]) => (v ? [`${k} ${v.toLowerCase()}`] : [])).sort()]), keys = [first, ...also].map(key), list = also.filter((_, i) => keys.indexOf(keys[i + 1]) === i + 1);
  const job = first.tool === 'candidate_facts' && first.args.fact === 'background' && FITS.test(said) ? said.match(/\b(?:fits?|suits?|for|to) (?:the |our |a |an )?((?:(?!\b(?:fits?|suits?|for|to)\b).)+?) (?:job|role|position|opening)\b/i)?.[1] : undefined;
  if (job && !/^(?:this|that|any|which|what|every|each|some)\b/i.test(job) && !list.some((x) => x.tool === 'job_facts')) list.push({ ...first, tool: 'job_facts', args: { job, fact: 'skills' } });
  return list;
}
function meantPeople<S extends { args: Args }>(step: S, said: string): S {
  const a = step.args, rid = (s: string | undefined, re: RegExp) => s?.replace(re, ' ').replace(/\s+/g, ' ').trim() || undefined;
  if (/\binterviewed\b(?! by\b)/i.test(said) && !a.interviewed) {
    a.interviewed = NOT_SEEN.test(said) ? 'not yet' : 'yes';
    if (/interview/i.test(a.stage ?? '')) a.stage = undefined;
    if (/interview/i.test(a.query ?? '')) a.query = findSkills(a.query!).join(' and ') || undefined;
  }
  const gap = said.match(MISSING)?.[0];
  if (gap && !a.without) { a.without = gapIn(gap); a.query = rid(a.query, new RegExp(MISSING.source, 'gi')); if (/\b(?:no|without|missing|not)\b/i.test(a.city ?? '')) a.city = undefined; if (!/\d/.test(a.years ?? '')) a.years = undefined; }
  // "Freshers" is a word for years (BR-17), and nothing that search by meaning can find.
  if (!a.years && /\bfreshers?\b|\b(?:no|without(?: any)?) (?:work )?experience\b/i.test(a.query ?? '')) { a.years = 'fresher'; a.query = rid(a.query, /\bfreshers?\b|\b(?:no|without(?: any)?) (?:work )?experience\b/gi); }
  if (!a.added && /\b(?:recently|lately)\b/i.test(said) && /\b(?:added|applied|joined|new|came)\b/i.test(said)) a.added = 'recently';
  return { ...step, args: Object.fromEntries(Object.entries(a).filter(([, v]) => v)) };
}

// ---- What the AI model left out ---------------------------------------------------------------------------------
const TIME_WORDS = [...DAYS, 'today', 'tomorrow', 'yesterday', 'tonight', 'morning', 'afternoon', 'evening', 'week', 'weekend', 'fortnight', 'month', 'quarter', 'year', 'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export const inside = (word: string, text: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text);
/** Words that say nothing by themselves, so nobody needs to hear that they were not used. */
const EMPTY = /^(?:please|show|me|the|an?|all|any|of|for|to|in|on|at|from|by|is|are|was|were|do|does|did|can|could|would|should|will|you|i|we|my|our|us|it|its|this|that|these|those|them|they|he|she|his|her|their|how|many|much|what|which|who|whose|when|where|why|tell|about|give|list|find|get|see|check|want|need|have|has|had|been|be|there|candidates?|people|persons?|jobs?|interviews?|tasks?|experience|years?|right|now|currently|just|only|also|too|hey|hi|hello|thanks|thank|okay|ok|and|with|details?|info|information|number|count|total|status|stage|summary|so|then|next|more|every|each|some|name|names|true|false|yes|no)$/i;
export const saysNothing = (s: string) => s.trim().split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean).every((w) => EMPTY.test(w));
const sameSpan = (a: string, b: string, now: Date) => [false, true].some((back) => { const [x, y] = [readSpan(a, now, back), readSpan(b, now, back)]; return x && y && x.from === y.from && x.to === y.to; });

/**
 * The words of a question that no used detail covers: a number, a day or period, a status, a city, a skill, or "not",
 * "without", "except" and "or" (S6 BR-16). `used` is the text of every detail, `cares` the words of a status that matter
 * to this look-up, and `covers` what the look-up means by itself.
 */
export function leftOver(said: string, used: string[], now: Date, o: { cares?: RegExp; covers?: RegExp | null; places?: string[] } = {}): string[] {
  const text = digits(used.join(' · ')), bare = said.replace(/\bgood (?:morning|afternoon|evening)\b/gi, ' ').replace(/\bone\b(?!\s+(?:years?|days?|weeks?|months?|hours?))/gi, ' ');
  const s = digits(o.covers ? bare.replace(new RegExp(o.covers.source, 'gi'), ' ') : bare), out: string[] = [];
  const words = s.split(/[^\p{L}\p{N}.+#-]+/u).filter(Boolean);
  for (const [i, w] of words.entries()) {
    const low = w.toLowerCase(), time = TIME_WORDS.find((t) => t === low.replace(/s$/, '')) ?? [...DAYS, 'today', 'tomorrow', 'yesterday'].find((t) => low.length > 4 && apart(low, t) <= 1);
    if (!time) continue;
    // "Last 2 weeks" and "8 January" are named whole.
    const from = /^(?:this|last|next|past|previous|coming)$/i.test(words[i - 1] ?? '') ? i - 1 : /^\d{1,2}$/.test(words[i - 1] ?? '') ? (/^(?:last|next|past)$/i.test(words[i - 2] ?? '') ? i - 2 : i - 1) : i, phrase = words.slice(from, i + 1).join(' ');
    if (!inside(phrase, text) && !(from === i && (inside(w, text) || inside(time, text))) && !used.some((u) => sameSpan(u, phrase, now) || inside(phrase, digits(u)))) out.push(phrase);
  }
  for (const m of s.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?:\+|(?: ?(?:years?|yrs?|days?|weeks?|months?|hours?|minutes?|mins?|am|pm|lakhs?|lpa)\b)|%)?(?![\p{L}\d])/giu)) if (!inside(m[1], text) && !out.some((x) => inside(m[1], x))) out.push(m[0].trim());
  for (const m of s.matchAll(new RegExp(o.cares?.source ?? '(?!)', 'gi'))) if (m[0].trim() && !inside(m[0], text)) out.push(m[0]);
  const near = text.split(/[^\p{L}\p{N}]+/u).flatMap((w, i, l) => [w, `${w} ${l[i + 1] ?? ''}`]).map(cityKey);
  for (const m of placesIn(s)) if (isCity(m, o.places) && !near.includes(cityKey(m))) out.push(m);
  const have = findSkills(used.join(' · '));
  for (const k of findSkills(s)) if (!have.includes(k) && !out.includes(k)) out.push(k);
  for (const m of s.replace(/\bor not\b/gi, ' ').matchAll(/\b(?:not|never|except|without|or)\b|\b\w+n['’]t\b/gi)) { const w = /n['’]t$|^never$/i.test(m[0]) ? 'not' : m[0].toLowerCase(); if (!inside(w, text) && !(w === 'not' && NOT.test(text))) out.push(w); }
  return [...new Set(out)];
}
/** What stands after "in", "from", "at" or "near": two words, then the first alone. Only one of the two is returned when both are a city. */
export const placesIn = (s: string) => [...s.matchAll(/\b(?:in|from|at|near)\s+(\p{L}+)(?:\s(\p{L}+))?/giu)].flatMap((m) => (m[2] && isCity(`${m[1]} ${m[2]}`) ? [`${m[1]} ${m[2]}`] : [m[1]]));
export const notUsed = (words: string[]) => (words.length ? ` I could not use ${andList(words.map((w) => `"${w}"`))} here.` : '');
export { readSpan };
