import { findSkills } from '../../packages/server-kit/matching.ts';
import { HIRING } from '../../packages/server-kit/http.ts';
import { cleanPhone } from '../core-node/candidates-pipeline-service.ts';
import { ask, choices, clean, fits, job, pin, pinned, unpin, type Args, type Call, type Choice, type Reply, type Tool } from './copilot-finding.ts';
import { andList, digits, inside, notUsed, plural, sentence } from './copilot-reading.ts';

// Setting up by chat what the Statement of Work names: a new candidate, a job with its rounds, and questions for a round
// (S6 BR-25 and BR-26). The AI model copies the words. Plain rules here check them against what the person typed.

const tidy = (s = '') => s.replace(/^[\s,.:;"“”'()-]+|[\s,.:;"“”'()-]+$/g, '').replace(/\s+/g, ' ');

// ---- A new candidate ------------------------------------------------------------------------------------
const EMAIL = /[^\s@<>,;:()"'“”]+@[^\s@<>,;:()"'“”]+\.[a-z]{2,}/gi, PHONE = /\+?\d[\d ().-]{6,}\d/g;
const only = <T>(l: T[]) => [...new Set(l)];
/** The address that the person typed. One that only the AI model gives does not count. */
function emailIn(said: string, given = ''): string | undefined {
  const typed = only((said.match(EMAIL) ?? []).map((x) => x.toLowerCase()));
  return typed.find((x) => x === given.trim().toLowerCase()) ?? (typed.length === 1 ? typed[0] : undefined);
}
/** Numbers that look like one of a phone. "91234 56789 12 years" is a phone number and then the years. */
const numbersIn = (said: string) => (said.replace(/(?<![\d+])\d+(?:\.\d+)?\s*\+?\s*(?:years?|yrs?|months?|lpa|lakhs?)\b/gi, ' ; ').match(PHONE) ?? []).filter((x) => !/^\d{4}-\d\d-\d\d/.test(x));
function phoneIn(said: string, given = ''): string | undefined {
  // The number as the AI model copied it counts when it stands in the message.
  const bare = given.replace(/\D/g, '');
  if (bare.length >= 8 && new RegExp(`(?<!\\d)${bare.split('').join('[ ().-]*')}(?!\\d)`).test(said)) return cleanPhone(given) ?? undefined;
  const typed = only(numbersIn(said).flatMap((x) => cleanPhone(x) ?? [])), want = cleanPhone(given);
  return typed.find((x) => x === want) ?? (typed.length === 1 ? typed[0] : undefined);
}
/** Years as a number: "6 years", "a fresher", "3 years 6 months". Two numbers, as in "2-3 years", are no single one. */
function yearsIn(text = ''): number | undefined {
  const s = digits(text.toLowerCase());
  if (/\bfresher|\bno experience\b/.test(s)) return 0;
  if (/\d\s*(?:-|–|to|or)\s*\d/.test(s)) return undefined;
  const y = s.match(/(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)\b/)?.[1], m = s.match(/(\d+(?:\.\d+)?)\s*months?\b/)?.[1], n = y || m ? Number(y ?? 0) + Number(m ?? 0) / 12 : Number(s.match(/\d+(?:\.\d+)?/)?.[0] ?? NaN);
  return n >= 0 && n <= 60 ? Math.round(n * 10) / 10 : undefined;
}
/** Whether every word, or every number of it, stands in what the person typed. */
const wasSaid = (v: string, said: string) => digits(v).split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean).every((w) => inside(w.replace(/\.$/, ''), digits(said)));
const skillsIn = (text = '') => only(text.split(/\s*(?:,|;|&|\band\b)\s*/i).map(tidy).filter(Boolean).flatMap((x) => { const known = findSkills(x); return known.length ? known : [x]; }));

const addCandidate: Tool = {
  name: 'add_candidate', args: ['name', 'email', 'phone', 'city', 'years', 'skills', 'job'], roles: HIRING, whom: 'name',
  does: 'Add a new person to the candidates. Copy the full name, email, phone, city, years of experience and skills as they were said, and job only if they are for one. Leave out what was not said. Somebody who is a candidate already is put on a job with add_to_job.',
  async run(c, a) {
    const said = c.said ?? '', name = clean(a.name);
    if (name.length < 2) ask('What is the full name of the new candidate?', { need: 'name' });
    const email = emailIn(said, a.email), phone = phoneIn(said, a.phone);
    a.email = email; // a made-up one is not kept either
    if (!email) ask(`What is the email address of ${name}?`, { need: 'email' });
    // A number that was typed and cannot be read is asked about, and one that nobody typed is dropped.
    const odd = !phone && a.phone && numbersIn(said).length ? a.phone : undefined;
    if (odd) ask(`I cannot read "${odd}" as a phone number. Say it like +91 98765 43210.`, { need: 'phone', choices: [{ label: 'Add without a phone number', args: { phone: '' } }] });
    a.phone = phone;

    const j = a.job ? await job(c, a, 'Which job is it for?') : undefined;
    if (j && j.status !== 'open') ask(`${j.title} is ${j.status === 'draft' ? 'a draft' : j.status}, so nobody can be put on it now. Should I add ${name} without a job?`, { need: 'job', choices: [{ label: 'Add without a job', args: { job: '' } }], about: { job: j.id } });

    const look = async (q: string): Promise<any[]> => c.api('GET', `/candidates?search=${encodeURIComponent(q)}`);
    const [byEmail, byPhone] = [(await look(email!)).find((p) => p.email?.toLowerCase() === email), phone ? (await look(phone)).find((p) => p.phone_e164 === phone) : undefined];
    if (byEmail && byPhone && byEmail.id !== byPhone.id) {
      ask(`I added nobody. This email address belongs to ${byEmail.full_name}, and this phone number to ${byPhone.full_name}. Check which one is right.`,
        { items: [[byEmail, 'has this email address'], [byPhone, 'has this phone number']].map(([p, detail]) => ({ title: p.full_name, detail, link: `/candidates/${p.id}`, is: { type: 'candidate', id: p.id } })) });
    }
    const there = byEmail ?? byPhone;
    if (there) {
      const base = { target: { type: 'candidate' as const, id: there.id as string }, link: `/candidates/${there.id}` }, had = j && there.applications.find((x: any) => x.job_id === j.id);
      const says = `${there.full_name} is a candidate already, with this ${byEmail ? 'email address' : 'phone number'}.`;
      if (!j) ask(`${says} So I added nobody.`, base);
      if (had) ask(`${says} They are on ${j.title} too, at ${sentence(had.stage)}, so there is nothing to add.`, { ...base, about: { job: j.id } });
      return {
        ...base, about: { job: j.id }, text: `${says} Put ${there.full_name} on ${j.title}? They will start at Applied, and nothing else about them is changed.`,
        confirm: { path: '/applications', body: { candidate_id: there.id, job_id: j.id }, done: `${there.full_name} is now on ${j.title}, at Applied. No invitation was sent.`, link: base.link },
      };
    }

    // Only what the person typed is saved (BR-25).
    if (a.years && !/\bfresher|\bno experience\b/i.test(a.years) && !(digits(a.years).match(/\d+/g) ?? []).every((n) => inside(n, digits(said)))) a.years = undefined;
    if (a.city && !wasSaid(a.city, said)) a.city = undefined;
    const known = findSkills(said), years = a.years ? yearsIn(a.years) : undefined, skills = skillsIn(a.skills).filter((x) => known.includes(x) || wasSaid(x, said)), city = tidy(a.city);
    const parts = [email, phone, city, years === undefined ? '' : `${plural(years, 'year')} of experience`, skills.length ? `skills ${andList(skills)}` : ''].filter(Boolean);
    return {
      ...(j && { about: { job: j.id as string } }), link: '/candidates',
      text: `Add ${name} as a new candidate${j ? ` for ${j.title}` : ''}? I will save ${parts.join(', ')}.${j ? ' They will start at Applied.' : ''}${a.years && years === undefined ? ` I could not read "${a.years}" as years of experience, so that is left out.` : ''}`,
      confirm: {
        path: '/candidates', body: { full_name: name, email, phone_e164: phone ?? null, current_location: city || null, total_experience_yrs: years ?? null, ...(skills.length && { skills }), ...(j && { job_id: j.id }) },
        done: `${name} is now a candidate${j ? `, and is on ${j.title} at Applied` : ''}. No invitation was sent.`, link: '/candidates', makes: 'candidate', opens: '/candidates/',
      },
    };
  },
};

// ---- A job with its rounds ---------------------------------------------------------------------------------
type Mode = 'ai_voice' | 'ai_avatar' | 'human_video';
const KIND: Record<Mode, string> = { ai_voice: 'AI Voice', ai_avatar: 'AI Avatar', human_video: 'Human 1:1' };
const KINDS: [Mode, RegExp][] = [
  ['ai_avatar', /\b(?:ai[- ]+)?(?:video[- ]+)?avatars?\b(?:[- ]+ai\b)?/i], ['ai_voice', /\bai[- ]+voice\b|\bvoice[- ]+ai\b/i],
  ['human_video', /\bhumans?\b(?:[- ]+(?:video|onetoone))?|\bonetoone\b|\b(?:live[- ]+)?video\b|\b(?:with|by|is|are) (?:an? )?(?:real )?(?:person|people|human|interviewer|teammate)\b/i],
];
/**
 * The same words without the traps in them. "HR" is a department here and no hour, "1:1" and "one on one" hold no numbers, and
 * every length is in minutes: "1 and a half hours" is "90 minutes".
 */
function plain(text: string): string {
  const s = text.replace(/\bHR\b/g, 'humanresources').replace(/\bhr(?=\s+(?:rounds?|interviews?|discussions?|calls?|talks?|chats?|screen\w*|managers?|person|team)\b)/gi, 'humanresources').replace(/(?<!\bhalf )\ban hr\b/gi, 'an humanresources')
    .replace(/(?<![\w:])(?:1\s*[:-]\s*1|(?:one|1)[\s-]*(?:to|on|2)[\s-]*(?:one|1))(?![\w:])/gi, 'onetoone').replace(/\bhalf an? (?:hour|hr)\b/gi, '30 minutes').replace(/\ban (?=hour\b)/gi, '1 ');
  return digits(s).replace(/(\d+(?:\.\d+)?)\s*and (?:a|1) half\s*(?:hours?|hrs?)\b/gi, (_, n: string) => `${Number(n) * 60 + 30} minutes`)
    .replace(/(\d+(?:\.\d+)?)[\s-]*(?:hours?|hrs?)\b(?:\s*(?:and\s+)?(\d+)\s*(?:minutes?|mins?)\b|(\s+and (?:a|1) half\b))?/gi, (_, n: string, m?: string, half?: string) => `${Math.round(Number(n) * 60) + Number(m ?? 0) + (half ? 30 : 0)} minutes`);
}
const kindIn = (s: string) => { const w = plain(s); return KINDS.find(([, re]) => re.test(w)); };
/** One round as it was said. What is not there was not said. */
export interface Round { title?: string; mode?: Mode; minutes?: number; mark?: number }
const LENGTH = /\b(\d+(?:\.\d+)?)[\s-]*(?:minutes?|mins?)\b(?:[\s-]+(?:long|each))?/i;
const MARKS = [/\b(?:pass(?:ing)?(?:[\s-]*(?:marks?|scores?|percentage))?|cut[\s-]*off(?:\s+(?:marks?|scores?))?)\s*(?:should be|of|is|at|:|=)?\s*(\d{1,3})(?!\d)\s*%?/i, /\b(\d{1,3})\s*%?\s*(?:to pass|pass(?:ing)?(?:[\s-]*(?:marks?|scores?))?)\b/i];
/** What is left of a round when its kind, length and mark are taken out, and says nothing by itself. */
const BARE = /\b(?:an?|the|as|of|on|them|for|with|and|in|each|every|both|all|by|is|are|be|will|should|one|it|its|them|rounds?|interviews?|stages?|calls?|kinds?|types?|first|second|third|fourth|fifth|next|last|others?|rest|remaining|finally|then|followed|minutes?)\b/gi;
const nothing = (s: string) => !s.replace(BARE, ' ').replace(/[^\p{L}]+/gu, '');
const COUNT = /^\W*(?:(?:with|has|have|in)\s+)?(?:(?:only|just)\s+)?(\d)\s+(?:interview\s+)?rounds?\b\s*(?:(?:which|that)\s+(?:are|is)\b|are\b|is\b|namely\b|like\b|called\b|named\b|of\b|[:,(-])?\s*/i;
/** How many rounds the person speaks of: "2 rounds: technical and HR". */
export const countSaid = (text: string): number | undefined => Number(plain(text).match(COUNT)?.[1]) || undefined;

/**
 * "Technical screen as a video interview, 60 minutes, pass mark 75, then two Human 1:1 rounds" -> three rounds. A kind or a
 * number counts only when it stands in `said`, the person's own words.
 */
export function readRounds(text: string, said: string): Round[] {
  const own = plain(said), whole = plain(text), count = countSaid(text), ordered = /\bsecond(?:ly)?\b/i.test(whole), out: Round[] = [];
  let forAll: Round = {};
  // Speech has no commas, so "second round" begins a new one as well.
  const bare = whole.replace(COUNT, '').replace(/^\W*(?:the\s+)?(?:interview\s+)?rounds?\s*[:=-]\s*/i, ''), cuts = ordered ? bare.replace(/\s+(?=(?:the\s+)?(?:second|third|fourth|fifth|last|final)(?:ly)?\s+\S)/gi, ' ; ') : /^\W*round 1\b/i.test(bare) ? bare.replace(/\s+(?=round \d\b)/gi, ' ; ') : bare;
  // "Human interviews: technical and HR" and "both on video" say something about all of them.
  const head = cuts.match(/^\s*([^:;,]{3,60}?)\s*:\s+(?=\S)/)?.[1] ?? '', forEach = /\b(?:interviews|rounds|both|all|each)\b/i.test(head) && kindIn(head);
  const parts = (forEach ? `each ${head} ; ${cuts.replace(/^[^:]*:/, '')}` : cuts).replace(/\s+(?=(?:both|all)\s+(?:of them\s+)?(?:on|by|with|via|are|as)\b)/gi, ' ; ');
  for (const piece of parts.split(/\s*(?:[,;\n]|\.\s|\bthen\b|\bfollowed by\b|\bplus\b|\band\b|&|\b\d[.)]\s|(?<=\beach)\s*:)\s*/i)) {
    let s = tidy(piece).replace(/^round \d+\s*(?:is\b|will be\b|[:.-])?\s*/i, '').replace(/^(?:first|finally|lastly)\s+(?=(?:an?|the|comes)\b)/i, '').replace(/^(?:the\s+)?(?:first|second|third|fourth|fifth|next)\s+(?:round|interview|1)\b\s*(?:is\b|will be\b|should be\b|[:.-])?\s*/i, '');
    if (ordered) s = s.replace(/^(?:the\s+)?(?:first|second|third|fourth|fifth)(?:ly)?\s+(?=\S)/i, '');
    if (!s) continue;
    const kind = KINDS.find(([, re]) => re.test(s)), long = s.match(LENGTH), mark = MARKS.map((re) => s.match(re)).find(Boolean), each = /\b(?:each|every|both|all)\b/i.test(s);
    if (long) s = s.replace(long[0], ' ');
    if (mark) s = s.replace(mark[0], ' ');
    const about: Round = { ...(long && inside(long[1], own) && { minutes: Number(long[1]) }), ...(mark && inside(mark[1], own) && { mark: Number(mark[1]) }) }, mode = kind && kind[1].test(own) ? kind[0] : undefined;
    const repeat = Number(s.match(/^(\d)\s+(?=\S)(?!\s*[:-])/)?.[1] ?? 1);
    s = s.replace(/^\d\s+(?=\S)(?![:-])/, '');
    // "Coding 90 minutes, HR 20": the second number is a length as well.
    const alone = long ? undefined : s.match(/\s(\d{2,3})\s*$/)?.[1];
    if (alone && out.some((r) => r.minutes)) { s = s.replace(/\s\d{2,3}\s*$/, ''); about.minutes = Number(alone); }
    if (kind) s = s.replace(new RegExp(`(?:\\b(?:as|by|via|using|with|is|are|on|over)\\s+)?(?:\\ban?\\s+)?(?:${kind[1].source})(?:\\s+(?:interviews?|calls?))?`, 'i'), ' ');
    // "60 minutes" by itself is about the round before it, and "each 60 minutes" or "both human" about all of them.
    if (repeat === 1 && nothing(s) && (each || !kind)) {
      const more = { ...about, ...(mode && { mode }) };
      if (each && !out.length) forAll = { ...forAll, ...more }; else for (const r of each ? out : out.slice(-1)) Object.assign(r, { ...more, ...r });
      continue;
    }
    const name = tidy(s.replace(/\(\s*\)/g, ' ')).replace(/^(?:an?|the|with|as|for)\s+/i, '').replace(/(?:\s+(?:as|with|of|by|for|is|are))+$/i, '').replace(/\s+rounds$/i, '');
    // A name that nobody said is not used. The kind names the round then.
    const title = nothing(name) || !name.toLowerCase().split(/\s+/).every((w) => inside(w, own)) ? undefined : sentence(name).replace(/humanresources/gi, 'HR').slice(0, 110);
    if (!title && !mode && !kind) continue;
    for (let i = 0; i < Math.max(1, Math.min(repeat, 9)); i++) out.push({ ...(title && { title }), ...(mode && { mode }), ...about });
  }
  // "3 rounds of 45 minutes each" names none of them, and "2 rounds with a person" one kind for both.
  if (count && !out.length) out.push(...Array.from({ length: count }, () => ({})));
  else if (count && out.length === 1 && !out[0].title) out.push(...Array.from({ length: count - 1 }, () => ({ ...out[0] })));
  if (!out.length && forAll.mode) out.push({});
  return out.map((r) => ({ ...forAll, ...r }));
}
/** What the person said about rounds, for when the AI model left it out. The name of a job, such as "AI voice engineer", is none. */
function spelledOut(said: string): string {
  const kinds = [...said.matchAll(/\b(?:(?:two|three|four|\d) )?(?:AI[- ]Voice|AI[- ]Avatar|Human 1:1|video (?:interview|round))(?![\w:])/gi)].filter((m) => /\b(?:with|rounds?|interviews?)\b[^.;]*$/i.test(said.slice(0, m.index)) || /^\s*(?:rounds?|interviews?)\b/i.test(said.slice(m.index + m[0].length)) || /\b(?:interview|round)$/i.test(m[0]));
  return kinds.length ? andList(kinds.map((m) => m[0])) : said.match(/\b(?:\d|one|two|three|four|five|six|seven|eight)\s+(?:interview\s+)?rounds?\b[^.;]*/i)?.[0] ?? '';
}
/** Names for the rounds: the one that was said, or the kind, with a number when several have the same. */
export function named(rounds: Round[]): string[] {
  const base = rounds.map((r) => r.title ?? KIND[r.mode ?? 'human_video']), same = (t: string) => base.filter((x) => x.toLowerCase() === t.toLowerCase()).length > 1;
  return base.map((t, i) => (same(t) ? `${t.replace(/\s+rounds?$/i, '')} round ${base.slice(0, i + 1).filter((x) => x.toLowerCase() === t.toLowerCase()).length}` : t));
}

const LEAST = 10, LONGEST = 90, MOST_ROUNDS = 8;
/** "Technical is human and HR is AI voice", "both human" or just "human": the kinds for the rounds that have none yet. */
function withKinds(list: Round[], typed: string): Round[] | null {
  const told = readRounds(typed, typed).filter((t) => t.mode), out = list.map((r) => ({ ...r })), open = () => out.filter((r) => !r.mode);
  if (!told.length) return null;
  for (const r of open()) r.mode = told.find((t) => t.title && r.title && (fits(t.title, r.title) || fits(r.title, t.title)))?.mode;
  const free = told.filter((t) => !t.title), modes = new Set(told.map((t) => t.mode));
  if (modes.size === 1 && free.length) for (const r of open()) r.mode = told[0].mode;
  else if (free.length === open().length) for (const [i, r] of open().entries()) r.mode = free[i].mode;
  return out;
}
/** The rounds of this request, read once and then kept, so that a later message cannot shift them. */
async function rounds(c: Call, a: Args, title: string): Promise<Round[]> {
  const kept: { from: string; list: Round[] } | null = a._rounds ? JSON.parse(a._rounds) : null, said = c.said ?? '';
  const from = a.rounds ?? '', without = (t: string, x = '') => (x.trim() ? t.replace(new RegExp(x.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'gi'), ' ') : t), text = from || spelledOut(without(without(said, a.description), a.title));
  // The answer to the question which kind it is says nothing new about the rounds, so what was read stays.
  const answers = c.asked === 'kind' && kept ? withKinds(kept.list, c.typed ?? '') : null;
  if (answers && kept) a.rounds = kept.from || undefined;
  const list = answers ?? (kept && kept.from === from ? kept.list : readRounds(text, said)), keep = (l: Round[]) => JSON.stringify({ from: a.rounds ?? '', list: l }), count = answers || (kept && kept.from === from) ? undefined : countSaid(text);
  a._rounds = keep(list);
  if (count && count !== list.length) { a._rounds = undefined; ask(`You said ${plural(count, 'round')}, and I read ${list.length}: ${andList(named(list))}. Please say all rounds of ${title} again, one after the other.`, { need: 'rounds' }); }
  if (list.length > MOST_ROUNDS) ask(`A job can have ${MOST_ROUNDS} rounds at most, and these are ${list.length}. Which ones do you want?`, { need: 'rounds' });
  const odd = list.find((r) => (r.minutes !== undefined && (r.minutes < LEAST || r.minutes > LONGEST)) || (r.mark !== undefined && r.mark > 100));
  if (odd) { a._rounds = undefined; ask(`A round takes ${LEAST} to ${LONGEST} minutes, and its pass mark is at most 100. Please say the rounds of ${title} again.`, { need: 'rounds' }); }
  const open = list.filter((r) => !r.mode);
  if (open.length) {
    const as = (mode: Mode): Choice => ({ label: KIND[mode], args: { _rounds: keep(list.map((r) => ({ ...r, mode: r.mode ?? mode }))) } });
    ask(`What kind of interview ${open.length === 1 ? 'is' : 'are'} ${open.every((r) => !r.title) ? (open.length === 1 ? 'the round' : `the ${open.length} rounds`) : andList(open.map((r) => `"${r.title ?? 'the other round'}"`))}: Human 1:1, which is a video call with a person, AI Voice or AI Avatar?`, { need: 'kind', choices: (['human_video', 'ai_voice', 'ai_avatar'] as const).map(as) });
  }
  if (list.some((r) => r.mode !== 'human_video') && !(await c.api('GET', '/tenant-settings'))?.feature_flags_json?.ai_interviews) {
    const people = list.map((r): Round => ({ ...r, mode: 'human_video' })), words = people.map((r) => r.title ?? KIND.human_video).join(', ');
    ask(`AI interviews are not switched on for your company, so I created nothing. Should ${title} have ${people.length === 1 ? 'a Human 1:1 round' : 'Human 1:1 rounds'} instead?`,
      { need: 'rounds', choices: [{ label: `Use Human 1:1 ${people.length === 1 ? 'for this round' : 'for all rounds'}`, args: { rounds: words, _rounds: JSON.stringify({ from: words, list: people }) } }] });
  }
  return list;
}

const createJob: Tool = {
  name: 'create_job', args: ['title', 'description', 'rounds'], roles: HIRING, whom: 'title',
  does: 'Create a draft job. title is the role, description is the job description in their words. rounds are its interview rounds with their names, kinds, lengths and pass marks, copied as they were said and only if they were said.',
  async run(c, a) {
    const title = sentence(a.title ?? ask('What is the job called?', { need: 'title' })), list = await rounds(c, a, title);
    if ((a.description?.length ?? 0) < 20) ask(`Add a sentence or two about the ${title} role, like "builds our payment services in Node.js and PostgreSQL, 4 to 7 years".`, { need: 'description' });
    const read = await c.api('POST', '/jobs/parse-jd', { text: a.description });
    const known = Object.fromEntries(['must_have_skills', 'nice_to_have_skills', 'experience_min_yrs', 'experience_max_yrs', 'location', 'work_mode', 'ctc_min_inr', 'ctc_max_inr'].filter((k) => read[k] != null).map((k) => [k, read[k]]));
    const names = named(list), made = list.map((r, i) => ({ title: names[i], interview_mode: r.mode!, duration_minutes: r.minutes ?? 45, passing_score: r.mark ?? 70 }));
    const j = await c.api('POST', '/jobs', { ...known, title, jd_raw_text: a.description, status: 'draft', rounds: made });
    const usual = [list.some((r) => r.minutes === undefined) ? '45 minutes' : '', list.some((r) => r.mark === undefined) ? 'pass mark 70' : ''].filter(Boolean);
    const about = made.length ? `${made.length === 1 ? 'Its round is' : 'Its rounds are'} ${andList(made.map((r) => `${r.title} (${r.title === KIND[r.interview_mode] || r.title.startsWith(KIND[r.interview_mode]) ? '' : `${KIND[r.interview_mode]}, `}${r.duration_minutes} minutes, pass mark ${r.passing_score})`))}.${usual.length ? ` Where you said nothing I used the usual ${andList(usual)}.` : ''} Add questions to ${made.length === 1 ? 'it' : 'them'}, and open the job when you are ready.`
      : 'It has no interview rounds yet. Add them on its page, and open it when you are ready.';
    return { text: `Created a draft job, ${j.title}.${j.must_have_skills.length ? ` Skills found: ${j.must_have_skills.join(', ')}.` : ''} ${about}`, link: `/jobs/${j.id}`, target: { type: 'job', id: j.id } };
  },
};

// ---- Questions for a round -----------------------------------------------------------------------------------
const PLACES = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
/** The place of a round in its job: "second", "the last one", "round 2". */
function placeIn(heard: string): number | undefined {
  const w = heard.toLowerCase().match(/^(?:the )?(?:round |number )?(first|second|third|fourth|fifth|sixth|seventh|eighth|last|[1-8])(?:st|nd|rd|th)?(?: (?:one|round))?$/)?.[1];
  return w === undefined ? undefined : w === 'last' ? -1 : PLACES.includes(w) ? PLACES.indexOf(w) : Number(w) - 1;
}
/** How many questions, or of which kind. The app does not let anyone choose that, so it is said. */
function wishes(said: string): string[] {
  const n = digits(said).match(/\b(\d{1,2})\s+(?:[\p{L}-]+\s+){0,3}?questions?\b/iu)?.[1], kinds = [...said.matchAll(/\b(easy|medium|hard|difficult|coding|technical|behaviou?ral|situational|scenario|theory|practical|system design)(?=\s+(?:(?:and|or)\s+[\p{L}-]+\s+)?questions?\b)/giu)].map((m) => m[1]);
  // What they should be about cannot be chosen either.
  const topics = [...said.matchAll(/\bquestions?\s+(?:about|on|regarding|covering|related to)\s+(.+?)(?=\s+(?:to|for|in|into|from)\s+(?:the|my|our|this|that|an?)\b|[?.!,]|$)/gi)].map((m) => m[1]).filter((x) => !/\b(?:round|interview|job|role|position)\b/i.test(x));
  return only([...(n ? [n] : []), ...kinds, ...findSkills(said.match(/\b(?:add|put|get|generate|write|suggest|create|need|want)\s+(.{0,60}?)\bquestions?\b/i)?.[1] ?? ''), ...topics]);
}
const addQuestions: Tool = {
  name: 'add_questions', args: ['job', 'round', 'source'], roles: HIRING, resets: { job: ['round'] },
  does: 'Get interview questions into a round of a saved job: add, suggest or generate questions for the round. job and round as they were said. source is "question bank" only when they want them from there. Writing questions only to read them is write_text, and looking questions up is list_questions.',
  async run(c, a) {
    const row = await job(c, a, 'Which job should I add questions to?'), base = { target: { type: 'job' as const, id: row.id as string }, link: `/jobs/${row.id}` };
    if (['filled', 'closed'].includes(row.status)) ask(`${row.title} is ${row.status}, so it can no longer be changed.`, base);
    const j = await c.api('GET', `/jobs/${row.id}`), all: any[] = j.rounds, buttons = () => choices(all, 'round', (r) => r.title);
    if (!all.length) ask(`${j.title} has no interview rounds yet. Add one on its page first.`, base);
    const heard = clean(a.round), id = pinned(heard), bare = unpin(heard).replace(/^the\s+/i, '').replace(/\s+(?:round|interview)$/i, ''), place = placeIn(bare || heard), kind = kindIn(bare)?.[0];
    const same = all.filter((r) => r.title.toLowerCase() === bare.toLowerCase());
    const found = id ? all.filter((r) => r.id === id) : !bare ? all : place !== undefined ? [all.at(place)].filter(Boolean) : same.length ? same : [all.filter((r) => fits(bare, r.title)), all.filter((r) => r.interview_mode === kind)].find((l) => l.length) ?? [];
    if (found.length !== 1) ask(found.length ? `Which round of ${j.title} should get the questions?` : `${j.title} has no round called "${bare}". Which one do you mean?`, { ...base, need: 'round', choices: found.length > 1 ? choices(found, 'round', (r) => r.title) : buttons() });
    const [r] = found, what = `${r.title} of ${j.title}`;
    a.round = pin(r.title, r.id);
    if (r.kit_status === 'approved') ask(`The questions of ${what} are approved already, so none can be added. Reopen the round on the page of the job to change them.`, base);

    // The person may ask for the question bank, and without AI for jobs it is the only way (S2 BR-11).
    const ai = !/\bbank\b|\bstandard\b/i.test(a.source ?? '') && Boolean((await c.api('GET', '/hiring-ai')).jobs), left = notUsed(wishes(c.said ?? ''));
    if (ai && !j.jd_raw_text) ask(`${j.title} has no description yet, and AI bases the questions on it. Add one on the page of the job first.`, base);
    if (!ai && !(j.must_have_skills.length || j.nice_to_have_skills.length)) ask(`${j.title} has no skills yet, and the questions are chosen by them. Add skills on the page of the job first.`, base);
    const confirm = { body: {}, link: base.link, still: { path: `/jobs/${j.id}`, list: 'rounds', id: r.id as string, is: { kit_status: r.kit_status } } };
    const reply: Reply = ai ? {
      ...base, text: `Ask AI to write questions for ${what}? This can take half a minute. They are suggestions, and count once somebody accepts them on the page of the job.`,
      confirm: {
        ...confirm, path: `/rounds/${r.id}/generate-questions`, counts: 'questions', done: `AI suggested {n} for ${what}. Accept the ones you want on the page of the job. Until then they do not count.`,
        instead: { text: `AI is not answering right now, so no questions were added to ${what}. You can take questions from the question bank instead.`, choices: [{ label: 'Use the question bank', args: { source: 'question bank' } }] },
      },
    } : {
      // Who asked for AI hears that this is something else.
      ...base, text: `${/\bAI\b|\bartificial intelligence\b/i.test((c.typed ?? '').replaceAll(r.title, ' ')) && !/\bbank\b/i.test(a.source ?? '') ? 'AI does not write questions here yet. ' : ''}Add questions from the question bank, and standard questions about the skills of the job, to ${what}? They count at once.`,
      confirm: { ...confirm, path: `/rounds/${r.id}/suggest`, counts: 'added', done: `Added {n} from the question bank and the standard questions to ${what}. They count already.` },
    };
    reply.text += left;
    return reply;
  },
};

export const HIRING_TOOLS: Tool[] = [addCandidate, createJob, addQuestions];
