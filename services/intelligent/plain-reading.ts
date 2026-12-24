import { findSkills } from '../../packages/server-kit/matching.ts';
import { isCity, nearCities, placesIn } from './copilot-reading.ts';
import { readSmallTalk } from './copilot-talk.ts';
import { apart, slips } from './spoken-time.ts';

// Everyday questions read by plain rules: short, in plain words, and with typing mistakes. The rules return what an AI model
// would return, a tool and its details. Copilot uses them when no AI model answers (S6 EC-19), and the local stand-in
// (stand-in.ts) uses them in place of a model.

export interface Heard { tool: string; args: Record<string, string>; continues?: boolean; about?: string; left_out?: string[] }
type Words = Record<string, string | undefined>;
const tidy = (s = '') => s.replace(/^[\s,.:;"“”'-]+|[\s,.:;"“”?!-]+$/g, '').replace(/['’]s$/i, '').replace(/\s+/g, ' ').trim();
const say = (tool: string, args: Words = {}, more: Partial<Heard> = {}): Heard => ({ tool, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, tidy(v)]).filter(([, v]) => v)), ...more });

// ---- Typing mistakes ----------------------------------------------------------------------------
const SHORT: Record<string, string> = { shw: 'show', wat: 'what', hw: 'how', hav: 'have', phon: 'phone', helo: 'hello', thnks: 'thanks', compair: 'compare', abot: 'about', jbos: 'jobs', moer: 'more', yers: 'years', whats: "what's" };
const WORDS = 'candidates interview interviews tomorrow yesterday rejected experience pending compare schedule available feedback overdue shortlisted'.split(' ');
/** Words that are right as they are, although they are near to one of those. */
const RIGHT = /^(?:reschedul|respect|expect|reject|project|spending|prepar|expens|expert|experim)/;
/** The words of the questions below, spelled right. Names stay as they were typed: "Wen" and "Al" are also names. */
export const spelled = (s: string) => s.replace(/^wen(?= (?:is|are|do|does|did|can|will)\b)/i, 'when').replace(/[A-Za-z]+/g, (w) => {
  const l = w.toLowerCase();
  if (SHORT[l]) return SHORT[l];
  if (l.length < 6 || RIGHT.test(l) || WORDS.includes(l) || WORDS.some((x) => l.startsWith(x.slice(0, -1)) || x.startsWith(l))) return w;
  // The first letter has to be right, and these words may have only one mistake, because others are near to them. "Selected" is not "rejected", and "company" is not "compare".
  return WORDS.filter((x) => x[0] === l[0]).map((x) => [apart(l, x), x] as const).filter(([d, x]) => d <= (x.length < 8 || x === 'rejected' ? 1 : slips(x))).sort((a, b) => a[0] - b[0])[0]?.[1] ?? w;
}).replace(/(?<=^(?:show|list|give me|show me) )al\b/i, 'all');

// ---- Parts of a question --------------------------------------------------------------------------
const PERIOD = /\b((?:this|next|last) (?:week|month)|(?:today|tomorrow|yesterday|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?: (?:morning|afternoon|evening))?)\b/i;
const YEARS = /\b((?:(?:more|less|fewer) than|over|under|at least|between)\s+\d+(?:\s+(?:and|to)\s+\d+)?\+?\s*(?:years?)?(?:\s+old)?|\d+\+?\s*years?)\b/i;
const STAGE = /\b(rejected|shortlisted|hired|withdrawn|(?:interview|offer|screening|applied|reviewed) stage|in screening|in progress|active)\b/i;
/** The place after "in" or "from": a city that is known, also with a typing mistake. "In banking" and "from LinkedIn" name none. */
const isPlace = (w: string) => isCity(w) || (!findSkills(w).length && nearCities(w, []).length > 0);
const cityIn = (s: string) => placesIn(s).find(isPlace);
const HOW_TO = /^(?:how (?:do|can|could|should|would|to)|where (?:do|can|is|are)|(?:tell|show) me how)\b/i, ADVICE = /^(?:tips\b|how (?:do|can|should) (?:i|we) (?:interview well|hire (?:faster|better)|reduce bias))/i;
const JOB = /\bfor (?:the |our )?(.+?) (?:job|role|position)\b/i;

/** "AWS people in Bangalore with more than 5 years" -> skill, city and years. */
function people(s: string): Words {
  const years = s.match(YEARS)?.[1], stage = s.match(STAGE)?.[1], rest = years ? s.replace(YEARS, ' ') : s, skills = findSkills(rest), added = /\badded\b/i.test(s) ? s.match(PERIOD)?.[1] : undefined;
  const only = rest.match(/\b(fe?male|women|men|married|single|young|old)\b/i)?.[0], work = rest.match(/^find (?!someone|people|candidates)(.+?)(?= in | from |$)/i)?.[1];
  const known = rest.match(/\b(?:knows?|of)\s+(.+?)(?=\s+(?:in|from|with)\b|$)/i)?.[1];
  return { query: only ?? (work && !cityIn(`in ${work}`) ? work : undefined) ?? (skills.length ? known ?? skills.join(' and ') : undefined), years, stage, city: cityIn(rest), job: (rest.match(JOB) ?? (stage ? rest.match(/\bfor (?:the |our )?([^,]+)$/i) : null))?.[1], added };
}
const VIEWS: [RegExp, string][] = [[/\boverdue\b/i, 'overdue'], [/\bcancell?ed\b/i, 'cancelled'], [/\bdecision\b/i, 'decision'], [/\bfeedback\b/i, 'feedback'], [/\b(?:finished|completed|done|past|i finished)\b/i, 'completed']];
const interviews = (s: string, person?: string): Heard => say('list_interviews', { view: VIEWS.find(([re]) => re.test(s))?.[1] ?? (PERIOD.test(s) && !/^do i have\b/i.test(s) ? undefined : 'upcoming'), day: s.match(PERIOD)?.[1], person: person ?? s.match(/\bwith (?!(?:no|any|my|the|a|an|our)\b)([\p{L}'’-]+(?: \p{Lu}[\p{L}'’-]+)?)/u)?.[1] });

// ---- The questions ----------------------------------------------------------------------------------
/** The last part: words that the answer covers although no detail holds them. */
type Rule = [RegExp, (m: RegExpMatchArray, s: string) => Heard | null, RegExp?];
/** What cannot be the name of a person: "anyone", "send Rohan", "the data analyst job". "The first one" points at somebody. */
const NO_NAME = /^(?:(?:last|this|next|past) (?:week|month|year)|today|yesterday|tomorrow)$|^(?!the (?:first|second|third|fourth|last) (?:one|person|candidate)$)(?:any|some|every|no)(?:one|body)?\b|^(?!the (?:first|second|third|fourth|last) (?:one|person|candidate)$)(?:the|an?|our|my|your|this|that|these|those|it|us|we|you|i|there|next|send|mail|e-?mail|call|write|draft|give|add|change|update|delete|remove|set|book|cancel|move|reject|hire|invite|ask|tell|show|get|find|share|save|schedule|resend|text|message)\b|\b(?:to|for|in|and|or|not|who|that|with|from|jobs?|interviews?|candidates?|people|role|position|company)\b/i;
/** And what cannot be the title of a job. */
const NO_TITLE = /^(?:my|your|this|that|it|next|any|all|each|every)$|\b(?:who|that|which|not|with|candidates?|people|jobs)\b/i;
const fact = (tool: string, key: string, f: string): Rule[1] => (m) => ((key === 'job' ? NO_TITLE : NO_NAME).test(tidy(m[1])) ? null : say(tool, { [key]: m[1], fact: f }));
const of = (f: string) => fact('candidate_facts', 'candidate', f), job = (f: string) => fact('job_facts', 'job', f), talk = (f: string) => fact('interview_facts', 'candidate', f), team = (f: string) => fact('team_facts', 'person', f);
/** Stands for every skill in the list of skills. */
const KNOWN = /(?!)/;
const RULES: Rule[] = [
  [/\b(?:weather|cricket|joke|flight|capital of|translate|\d+ times \d+)\b/i, () => say('none', {}, { about: 'other_topic' })],
  // Drafts and advice
  [/\b(?:write|draft|prepare)\b.*?\b(?:job description|jd)\b(?: for (?:an? |the |our )?(.+))?$|^(?:job description|jd) for (?:an? |the |our )?(.+)$/i, (m) => say('write_text', { kind: 'job_description', job: (m[1] ?? m[2])?.replace(/\s+job$/i, '') })],
  [/^what questions should i ask (.+)$/i, talk('questions')],
  [/\bquestions (?:for|to)\b(?: (?:an? |the |our )?(.+))?|^what should i ask\b/i, (m, s) => (/\b(?:job|round) questions\b|^(?:approve|add|show)\b/i.test(s) ? null : say('write_text', { kind: 'questions', job: /\bquestions for\b/i.test(s) ? m[1]?.replace(/\s+job$/i, '') : undefined }))],
  [/^(?:draft|write)\b.*\b(?:letter|email|polite message)\b/i, () => say('write_text', { kind: 'message' })],
  [ADVICE, () => say('write_text', { kind: 'advice' })],
  // Oneself
  [/^(?:what(?: is|'s) )?my (?:name|role|email(?: address)?)$/i, () => say('my_facts', { fact: 'me' })],
  [/^when am i free$/i, () => say('my_facts', { fact: 'free_times' })],
  [/^how much did i earn$/i, () => say('my_facts', { fact: 'payments' })],
  [/^am i approved$/i, () => say('my_facts', { fact: 'approval' })],
  [/^what (?:should i do|needs my attention)\b|\bsummary of today\b/i, () => say('my_day')],
  [/^why is hiring slow$/i, () => say('hiring_delays')],
  // Interviews
  [/^did \w+ accept (?:the |an )?interview with (.+)$/i, talk('answer'), /./], // the answer names who leads it
  [/\basked for a new time\b.*\binterview with (.+)$/i, talk('new_time'), /^(?:any|some)(?:body|one)$/],
  [/^who(?: is|'s) interviewing (.+)$/i, talk('who')], [/^who (?:takes|leads|has) (?:the |an )?interview with (.+)$/i, talk('who')],
  [/^when(?: is|'s) (?:the |my )?interview with (.+)$/i, talk('when')], [/^when(?: is|'s) (?!the next|my next)(.+?)(?:['’]s)? interview$/i, talk('when')],
  [/^what feedback did i give (.+)$/i, talk('my_feedback')],
  [/^have i (?:submitted|given|sent) (?:my |the )?feedback (?:for|to|on|about) (.+)$/i, talk('my_feedback'), /^(?:submitted|sent|given|feedback)$/],
  // One candidate
  [/^what(?: is|'s) the status of (.+)$/i, (m) => { const job = m[1].match(/^(?:the |our )?(.+?) (?:job|role|position)$/i)?.[1]; return job ? say('recruitment_progress', { job }) : NO_NAME.test(m[1]) ? null : say('candidate_summary', { candidate: m[1] }); }],
  [/^did (.+?) (?:pass|clear) (?:the |an? )?(?:face|identity) check$/i, of('face_check')], [/^(?:show|give|get|open|play)(?: me)? (?:the )?(?:video |interview )?recording (?:of|from|for) (?:the interview with )?(.+?)(?:['’]s interview)?$/i, of('recording')],
  [/^how did (?!the\b|we\b|you\b|i\b)(.+?) (?:find|like|rate) (?:the|their) interview$/i, of('opinion')], [/^what was (.+?)['’]s (?:score|rating) (?:for|on|in) (?:communication|problem solving|technical skills?|working with others|role fit)$/i, of('ratings')],
  [/^did (.+?) (?:pass|clear)\b/i, of('results'), /^(?:round|technical)$/], [/\bscore (?:of|for) (.+)$/i, of('results')], [/^should i hire (.+)$/i, of('results')],
  [/^what(?: are|'s| is) (.+?)['’]s strengths$/i, of('feedback')], [/^what did the interviewer say about (.+)$/i, of('feedback')], [/^what did (?!the\b|we\b|you\b|i\b)(\w+) say about (.+)$/i, // The answer names who wrote feedback. After a name comes who it is about, and after anything else what was talked about.
    (m) => (/^\p{Lu}[\p{L}'’-]*\p{Ll}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*)?$/u.test(m[2]) && !findSkills(m[2]).length ? say('candidate_facts', { candidate: m[2], fact: 'feedback' }) : say('candidate_facts', { candidate: m[1], fact: 'transcript', words: m[2] })), /./],
  [/^(?:show|give|get|open)(?: me)? (.+?)['’]s transcript$/i, of('transcript')], [/^(?:show|give|get|open)(?: me)? (?:the )?transcript (?:of|for|from) (?:the interview with )?(.+?)(?:['’]s interview)?$/i, of('transcript')],
  [/^(?:show|list|give)(?: me)? (?:the )?bookmarks (?:of|for|from|in) (.+?)(?:['’]s interview)?$/i, of('bookmarks')], [/^(?:show|list|give)(?: me)? (.+?)['’]s bookmarks$/i, of('bookmarks')],
  [/^how was (.+?) rated(?: (?:on|for|in) .+)?$/i, of('ratings'), /^(?:communication|technical|skills?|problem|solving|behaviou?r|role|fit)$/], [/^(?:show|list|give)(?: me)? (.+?)['’]s (?:skill )?ratings$/i, of('ratings')],
  [/^when did (.+?) apply$/i, of('applied')], [/^which jobs? is (.+?) on$/i, of('jobs')],
  [/^which skills does (.+?) have$/i, of('background')], [/^how many years of experience does (.+?) have$/i, of('background')], [/^where does (.+?) live$/i, of('background')], [/^does (.+?) know .+$/i, of('background'), KNOWN],
  [/^what(?: is|'s) (.+?)['’]s experience$/i, of('background')], [/^what(?: is|'s) the background of (.+)$/i, of('background')],
  [/\bresume for (.+)$/i, of('resume')], [/^(?:send|show|give|get) me (.+?)['’]s (?:resume|cv)$/i, of('resume')], [/^did (.+?) get the invitation$/i, of('invitation')], [/^what has been done with (.+?)(?: so far)?$/i, of('history')], [/^what happened (?:to|with) (.+)$/i, of('history')], [/^did (.+?) agree to whatsapp\b/i, of('whatsapp')],
  [/\bexpected salary of (.+)$/i, of('wanted_salary')], [/\bnotice period of (.+)$/i, of('notice_period')], [/^when can (.+?) join$/i, of('joining_date')], [/^what does (.+?) earn\b/i, of('current_salary')], [/^why was (.+?) rejected$/i, of('decision_reason')], [/\breferences of (.+)$/i, of('references')],
  [/^is ([A-Z]\w+) (?:married|single|pregnant)$/i, of('married')],
  [/^(?:what(?: is|'s) )?(?:the )?(?:phone|mobile|email|contact)(?: (?:number|address|details))? (?:of|for) (.+)$/i, of('contact')], [/^does (.+?) have an? (?:phone|email)\b/i, of('contact')],
  [/^(?:and |what(?: is|'s) )?(?!my\b|the\b)([\w'’]+(?: \w+)?)(?:['’]s)? (?:phone|mobile|email|contact)(?: (?:number|address|details|id))?$/i, of('contact')],
  [/^compare ([^,]+), ([^,]+?),? and ([^,]+)$/i, (m) => say('compare_candidates', { candidate: m[1], other: m[2], third: m[3] })], [/^who would you (?:pick|choose|prefer) between (.+?) and (.+)$/i, (m) => say('compare_candidates', { candidate: m[1], other: m[2] })],
  [/^compare ([^,]+?) (?:and|with) ([^,]+?)(?: and ([^,]+))?$/i, (m) => say('compare_candidates', { candidate: m[1], other: m[2], third: m[3] })], [/^who is better,? (.+?) or (.+)$/i, (m) => say('compare_candidates', { candidate: m[1], other: m[2] })],
  // One job
  [/^(?:give me |show me )?(?:a |the )?summary of (?:the |our )?(.+?) (?:job|role|position)$/i, (m) => say('recruitment_progress', { job: m[1] }), /^(?:summary|job|role|position)$/],
  [/^what(?: is|'s) the pass(?:ing)? (?:mark|score) (?:for|of|in) (?:the )?(.+?) (?:technical|coding|screening|design|portfolio|final|video)(?: interview)?(?: round)?$/i, job('rounds'), /^(?:pass(?:ing)?|mark|score|round|technical|coding|screening|design|portfolio|final|video|interview)$/],
  [/\b(?:salary|pay range) (?:for|of) (?:the )?(.+?)(?: (?:job|role))?$/i, job('pay')], [/^how many positions are open for (?:the )?(.+)$/i, job('positions')], [/^when should (?:the )?(.+?) job be filled$/i, job('target_date')],
  [/^is (?:the )?(.+?) job (?:remote|hybrid|on-?site)$/i, job('place')], [/^where is (?:the )?(.+?) job$/i, job('place')], [/^is (?:the )?(.+?) job urgent$/i, job('urgent')], [/^is (?:the )?(.+?) job (?:open|closed|paused)$/i, job('status')],
  [/^what skills does (?:the )?(.+?) job need$/i, job('skills')], [/^how much experience is needed for (?:the )?(.+)$/i, job('years')], [/^how many rounds does (?:the )?(.+?) job have$/i, job('rounds')], [/^how many (?:people|candidates) applied (?:for|to) (?:the )?(.+)$/i, job('applied')],
  // The team and the company
  [/^who is (?:on|in) (?:our|my|the) team$/i, () => say('team_facts', { fact: 'members' })], [/\brole of (.+)$/i, team('role')], [/^how many interviews did (.+?) hold$/i, team('interviews_held')], [/^how long does (.+?) take to give feedback$/i, team('feedback_time')],
  [/^which interviewer gives the highest scores$/i, () => say('team_facts', { fact: 'average_score' })], [/\binvited joined the team\b/i, () => say('team_facts', { fact: 'invitations' })],
  [/\bspend on ai\b/i, () => say('company_facts', { fact: 'spending' })], [/^which plan\b/i, () => say('company_facts', { fact: 'plan' })], [/^how many interviews are left\b/i, () => say('company_facts', { fact: 'interviews_left' })], [/\bhow long do we keep\b/i, () => say('company_facts', { fact: 'retention' })],
  [/^how many credits (?:do we have|are|have we)(?: (?:left|got))?$|^credits left$/i, () => say('company_facts', { fact: 'credits' })], [/^(?:show |list )?(?:me )?(?:our |all |the )?(?:unpaid |pending |failed |paid )?invoices$|^(?:do we have|are there)(?: any)? (?:unpaid|pending|failed) invoices$/i, () => say('company_facts', { fact: 'invoices' })],
  [/^(?:which|what|show|list)(?: me)?(?: our| all| the)? api keys(?: do we have)?$/i, () => say('company_facts', { fact: 'api_keys' })], [/^did any webhooks? (?:deliveries )?fail$|^(?:show |list )?(?:me )?(?:our |the )?webhooks$/i, () => say('company_facts', { fact: 'webhooks' })],
  [/^do (?:the |our )?(?:reminders?|invitations?|alerts?)(?: about overdue feedback)? go out (?:by|on|over|via) (?:whats ?app|sms|e-?mail)$/i, () => say('team_facts', { fact: 'messages' }), /^(?:e-?mail|whatsapp)$/],
  // The question bank
  [/^(?:show |find |list )?(?:me )?(?:the )?(.+?) questions (?:from|in) (?:the |our )?question bank$/i, (m) => (findSkills(m[1]).length ? say('list_questions', { search: m[1] }) : null)],
  [/^(?:does|do) (?:the|our) question bank have (?:any )?questions (?:about|on|for) (.+)$/i, (m) => say('list_questions', { search: m[1] })], [/^(?:show |find |list |any )?(?:me )?questions (?:about|on|for) (.+?) (?:from|in) (?:the |our )?question bank$/i, (m) => say('list_questions', { search: m[1] })],
  [/^(?:show |find |list |which |what |any )?(?:me )?(coding|technical|behaviou?ral|system design|standard|custom) questions (?:are )?(?:saved )?(?:from|in) (?:the |our )?question bank$/i, (m) => say('list_questions', { type: m[1] })],
  [/^how many questions (?:are|do we have)(?: there)? in (?:the|our) question bank$/i, () => say('list_questions')],
  // When somebody is free, and what was done
  [/^is (.+?) (?:free|available)\b/i, (m, s) => say('free_times', { person: /^(?:any|some)(?:one|body)$|^an(?:y)? interviewer$/i.test(m[1]) ? undefined : m[1], day: s.match(PERIOD)?.[1] })], [/^when is (.+?) (?:available|free)$/i, (m) => say('free_times', { person: m[1] })],
  [/^when is ([\p{L}'’-]+(?: [\p{L}'’-]+)?) (?:available|free) (?:on )?(.+)$/iu, (m) => (m[2].match(PERIOD)?.[0].length === m[2].length ? say('free_times', { person: m[1], day: m[2] }) : null), /^(?:available|free)$/], [/^who can interview\b|^when are the interviewers free\b/i, (_, s) => say('free_times', { day: s.match(PERIOD)?.[1] })],
  [/^what happened\b/i, (_, s) => say('show_activity', { day: s.match(PERIOD)?.[1] })], [/^what did (.+?) do\b/i, (m, s) => say('show_activity', { person: m[1], day: s.match(PERIOD)?.[1] })], [/^who (?:was|got) hired (this month|last month|this week|last week|recently)$/i, (m) => say('show_activity', { stage: 'hired', day: m[1] })],
  [/^how many (?:people|candidates) joined(?: us)? (this month|last month|this week|last week)$/i, (m) => say('show_activity', { stage: 'joined', day: m[1] })],
  // What the stages mean
  [/^what(?: is|'s) the difference between (?:the )?(?:applied|shortlisted|screening|interview|reviewed|offer|hired|rejected|withdrawn) and (?:the )?(?:applied|shortlisted|screening|interview|reviewed|offer|hired|rejected|withdrawn)$/i, () => say('site_help', { topic: 'stages' }), /./],
  // Interviews that were done, and those between two days
  [/^how many interviews (?:did|have) (we|i) (?:do|done|hold|held|have|had)(?: (this week|last week|this month|last month|today|yesterday))?$/i, (m) => say('list_interviews', { view: 'completed', day: m[2] }), /^(?:do|done|hold|held|had)$/],
  [/^(?:show |list )?(?:me )?(?:the )?interviews ((?:between|from) .+ (?:and|to|until|till) .+)$/i, (m) => say('list_interviews', { day: m[1] })],
  [/^who can take (?:an |the )?interview (?:on )?(.+)$/i, (m) => (m[1].match(PERIOD)?.[0].length === m[1].length ? say('free_times', { day: m[1] }) : null), /^(?:take|interview)$/],
  // Lists of interviews for one job, or that wait for a decision
  [/^when(?: is|'s) (?:the |our )?next interview for (?:the )?(.+?) (?:job|role|position)$/i, (m) => say('list_interviews', { view: 'upcoming', job: m[1] }), /^(?:next|job|role|position)$/],
  [/^(?:which|what) candidates are waiting (?:on|for) a decision$/i, () => say('list_interviews', { view: 'decision' }), /^candidates$/],
  // Lists of interviews, also as meetings, a schedule or a calendar
  [/^who has not given feedback$/i, () => say('list_interviews', { view: 'feedback' })], [/\bfeedback do i still have to give\b/i, () => say('list_interviews', { view: 'feedback' })],
  [/^(?:when(?: is|'s) )?(?:the |my )?next interview$|^who will i interview next$/i, () => say('list_interviews', { view: 'upcoming' })],
  [/^(?:show |list )?(?:me )?(?:my )?(today|tomorrow|yesterday)['’]?s interviews$/i, (m) => say('list_interviews', { day: m[1] })],
  [/^which interviews did i (?:finish|complete|hold)\b/i, (_, s) => say('list_interviews', { view: 'completed', day: s.match(PERIOD)?.[1] })],
  [/^interviews with (.+)$/i, (m, s) => (PERIOD.test(s) ? interviews(s) : interviews(s, m[1]))], [/^(?!my\b|today|tomorrow|show\b)(\w+)['’]s interviews$/i, (m, s) => interviews(s, m[1])],
  [/^(?:any |do i have (?:any |an )?|what(?: is|'s) (?:on )?my )(?:meetings?|schedule|calendar|interviews?)\b/i, (_, s) => interviews(s)], [/^interviews (?:today|tomorrow|this week)$/i, (_, s) => interviews(s)], [/^(?:my|show) interviews (?:this|next|last) week$/i, (_, s) => interviews(s)],
  [/^how many interviews are coming up$/i, (_, s) => interviews(s)], [/^(?:which|show|were any)\b.*\binterviews\b.*\b(?:overdue|cancell?ed|decision)\b/i, (_, s) => interviews(s)], [/^interviews i finished$/i, (_, s) => interviews(s)],
  // Tasks and jobs
  [/^what(?: is|'?s) pending (?:from|on) my (?:side|end|plate)$/i, () => say('list_tasks', { view: 'open' }), /^(?:whats|side|end|plate)$/],
  [/^how many (?:openings|vacancies)(?: (?:do we have|are there|are left))?(?: in total| altogether)?$/i, () => say('list_jobs'), /^(?:openings|vacancies|left|total|altogether)$/],
  [/^(?:is )?anything urgent$/i, () => say('list_tasks', { due: 'overdue' }), /^(?:anything|urgent)$/], [/^which job has (?:the )?(most|fewest|least) (?:applicants|candidates|applications)$/i, (m) => say('list_jobs', { order: `${/most/i.test(m[1]) ? 'most' : 'fewest'} applicants` })],
  [/^overdue tasks$/i, () => say('list_tasks', { due: 'overdue' })], [/^what tasks does (.+?) have$/i, (m) => say('list_tasks', { person: m[1] })], [/^how many tasks are open$|^show pending tasks$/i, () => say('list_tasks', { view: 'open' })],
  [/\bjobs\b/i, (_, s) => {
    if (/\bprogress\b/i.test(s)) return null;
    const topic = s.match(/\bjobs in (design|engineering|analytics)$/i)?.[1];
    if (topic) return say('list_jobs', { search: topic, status: s.match(/\bopen\b/i)?.[0] });
    const status = /\bwithout applicants\b/i.test(s) ? 'no applicants' : s.match(/\b(open|draft|paused|filled|closed|urgent)\b/i)?.[1], city = cityIn(s);
    return /^(?:how many|which|show|any|open|and)\b/i.test(s) && !/\b(?:about|for|with)\b/i.test(s) && (status || city || /^how many jobs/i.test(s)) ? say('list_jobs', { status, city }) : null;
  }],
  // Lists of candidates
  [/^(?:which |what |show |list )?(?:me )?(?:candidates|people) (?:who )?(?:have no|without(?: an?)?|with no) (phone number|email|city|skills)$/i, (m) => say('find_candidates', { without: m[1] }), /^(?:no|without)$/],
  [/^(?:which |show |list )?(?:me )?(?:candidates|people) (?:who )?(?:have not|haven['’]t|were not|weren['’]t) (?:been )?interviewed(?: yet)?$/i, () => say('find_candidates', { interviewed: 'not yet' }), /^(?:haven['’]t|weren['’]t|not|interviewed|yet)$/],
  [/^(?:show |find |list )?(?:me )?(?:all )?(?:the )?freshers$/i, () => say('find_candidates', { years: 'fresher' }), /^freshers$/],
  [/^(?:has|did) any(?:one|body) (?:new )?appl(?:ied|y) (?:in )?(?:the )?(last \d+ days|today|yesterday|this week|last week)$/i, (m) => say('find_candidates', { added: m[1] }), /^(?:apply|new)$/],
  [/^who has (?:the )?(most|least) experience$|^who is (?:the )?(most|least) experienced(?: candidate| person)?$/i, (m) => say('find_candidates', { order: `${(m[1] ?? m[2]).toLowerCase()} experience` })],
  [/^(?:show (?:me )?|how many )?(?:all )?candidates(?: do we have)?$/i, () => say('find_candidates')],
  [/\bcandidates?\b|\bpeople\b|\banyone\b|^(?:who|find)\b/i, (_, s) => { const p = people(s); return p.years || p.stage || p.city || p.added || (p.query && /\b(?:any|some)(?:one|body)\b.*\bknows?\b/i.test(s)) || (p.query && /^how many\b|\b(?:fe?male|women|men)\b/i.test(`${s} ${p.query}`)) || (p.job && /^candidates for/i.test(s)) ? say('find_candidates', p) : null; }],
];

/** A message that goes on from the last look-up, which `earlier` names. */
function goesOn(s: string, last: string): Heard | null {
  const on = (args: Words) => say(last, args, { continues: true });
  if (last === 'write_text' && /^(?:make (?:it|this)|add|remove|change|shorten)\b/i.test(s)) return on({});
  const m = s.match(/^(?:and|what about|how about|only)\s+(?:the (?:ones )?|those )?(.+)$/i);
  if (!m) return null;
  const rest = tidy(m[1]), day = rest.match(PERIOD)?.[1];
  if (last === 'list_interviews' && day) return on({ day });
  if (last === 'find_candidates') { const p = people(`candidates ${isPlace(rest) ? `in ${rest}` : rest}`); return Object.values(p).some(Boolean) ? on(p) : null; }
  if (last === 'list_jobs' && /^drafts?/i.test(rest)) return on({ status: 'draft' });
  if (last === 'candidate_facts') return on({ candidate: rest });
  if (last === 'job_facts') return on({ job: rest });
  return last === 'free_times' ? on({ person: rest }) : null;
}

/** Short requests that the stand-in's older rules read as well. */
const SHORT_ONES: Rule[] = [
  [/^(?:show |list |see )?(my |all |all the |open |the )?tasks$/i, (m) => say('list_tasks', { view: /^my/i.test(m[1] ?? '') ? 'mine' : 'open' })],
  [/^(?:show |list )?(?:completed|finished) tasks$/i, () => say('list_tasks', { view: 'completed' })],
  [/^(?:show |list )?(?:my |all |our |the )?jobs$/i, () => say('list_jobs')],
  [/^(?:show |list |any )?(?:my |new |unread )?alerts$/i, () => say('list_alerts')],
  [/^(?:show |list )?(?:my |all |the |upcoming )?interviews$/i, () => say('list_interviews', { view: 'upcoming' })],
  [/^(?:show |list )?(?:my |the )?(?:finished|completed|past) interviews$/i, () => say('list_interviews', { view: 'completed' })],
  [/^(?:which|what) (?:candidates|interviews) are waiting for feedback$/i, () => say('list_interviews', { view: 'feedback' })],
  [/^how is (?:the )?(.+?) (?:job|role|position) going$/i, (m) => say('recruitment_progress', { job: m[1] })],
  [/^(?:(?:show|make|give me) )?(?:a |the )?(?:recruitment |hiring )?report (?:for|of|about) (?:the )?(last \d+ days|last (?:week|month))$/i, (m) => say('recruitment_report', { period: m[1] })],
  [/^rank (?:the )?(?:candidates|people) (?:for|on) (?:the )?(.+?)(?: (?:job|role|position))?$|^who is the best (?:candidate|person) for (?:the )?(.+?)(?: (?:job|role|position))?$/i, (m) => say('top_candidates', { job: m[1] ?? m[2] })],
  [/^tell me about (the (?:first|second|third|last) one)$/i, (m) => say('candidate_summary', { candidate: m[1] })],
  [/^(?:how is recruitment going|(?:check |show )?(?:the )?recruitment progress)$/i, () => say('recruitment_progress')],
  [/^(?:tell me|what do (?:we|you) know) about ([\p{L}'’-]+(?: [\p{L}'’-]+)?)$/iu, (m) => (/^(?:the|our|a|an|my|this|that|your|it|hiring|yourself)\b/i.test(m[1]) ? null : say('candidate_summary', { candidate: m[1] }))],
  [/^(?:show |find |list )?(?:me )?(?:the )?(?:candidates?|people|anyone|who)(?: who| that)? (?:knows?|with|has|have) (.+)$/i, (m) => (findSkills(m[1]).length ? say('find_candidates', { query: m[1] }) : null)],
];
/** Words that ask or join, and set no condition. "Her", "not" and "or" are not among them. */
const ASKING = new Set(`please show me the a an all any of for to in on at from by with is are was were be been do does did can could would will you i i'm i'd we my our us it that which what what's who who's whose when where how
  many much tell about give list find get see check want need have has had got there here right now just also so then hey hi hello thanks thank okay ok only`.split(/\s+/));
/** Words that stand for a tool itself, or for a detail in another word. */
const MEANS: Record<string, RegExp> = {
  find_candidates: /^(?:candidates?|people|persons?|somebody|someone|anybody|anyone|developers?|engineers?|knows?|knowing|skills?|living|lives?|based|years?|yrs?|experience|stage|job|role|position|applied|added|and|or)$/i,
  list_interviews: /^(?:interviews?|meetings?|schedule|scheduled|calendar|upcoming|coming|up|planned|still|waiting|given|not|feedback|decision|finished|completed|done|cancell?ed|overdue)$/i,
  list_jobs: /^(?:jobs?|current(?:ly)?|without|applicants)$/i, list_tasks: /^(?:tasks?|pending|open|unfinished|overdue|due)$/i,
  candidate_facts: /^(?:interview|candidate|number|messages|resume|cv|saved|written|years?|experience|skills?)$/i, interview_facts: /^(?:interviews?|candidate)$/i, candidate_summary: /^(?:candidate|status)$/i,
  job_facts: /^(?:jobs?|role|position|years?)$/i, free_times: /^(?:anyone|anybody|someone|somebody|interviewers?|interview|free|available)$/i, show_activity: /^(?:happened|people|candidates?|here|do)$/i, company_facts: /^(?:this|month|days|data|candidates?|interviews?)$/i, team_facts: /^(?:everyone|everybody|interviewers?|interviews?|team|teammates?|last|days|year)$/i,
};
/** Whether the rule used every word of the message: as a detail, in its own words, or as one that only asks. */
function everyWord(message: string, { heard, rule, also }: Read) {
  const words = (s: string): string[] => s.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'+#.-]*/gu)?.map((w) => w.replace(/'s$|[.'-]+$/g, '')) ?? [], used = new Set([...words(Object.values(heard.args).join(' ')), ...words(rule!.source.replace(/\\[a-z]/gi, ' '))]);
  return words(message).every((w) => ASKING.has(w) || [w, `${w}s`, w.replace(/s$/, '')].some((x) => used.has(x)) || MEANS[heard.tool]?.test(w) || (also === KNOWN ? findSkills(w).length > 0 : also?.test(w)));
}
const FOLLOWS = /and what about how the ones those/;
interface Read { heard: Heard; rule?: RegExp; also?: RegExp }
const byRules = (rules: Rule[], s: string): Read | null => { for (const [rule, make, also] of rules) { const m = s.match(rule), heard = m && make(m, s); if (heard) return { heard, rule, also }; } return null; };
function read(command: string, earlier: string): Read | null {
  const s = tidy(command), last = earlier.trim().split('\n').at(-1)?.match(/-> (\w+)$/)?.[1] ?? '', kind = readSmallTalk(s);
  if (kind) return { heard: say('small_talk', { kind }) };
  const more = goesOn(s, last);
  if (more) return { heard: more, rule: FOLLOWS };
  // How to use the website is for the older rules, which know the topics of the guide.
  if (HOW_TO.test(s) && !ADVICE.test(s) && !/^where is\b.*\bjob$/i.test(s)) return null;
  return byRules(RULES, s);
}
/** For the stand-in, which plays a model: it may also understand a message in part. */
export const readEveryday = (command: string, earlier = ''): Heard | null => read(command, earlier)?.heard ?? null;

/**
 * Reads a message without AI, for when no model answers. It knows only questions that look something up, and small talk. No
 * model says here which words it left out, so a message with a word that the rules did not use is not answered (S6 EC-19).
 */
export function readPlainly(message: string, earlier = ''): Heard | null {
  const s = spelled(message), found = read(s, earlier) ?? byRules(SHORT_ONES, tidy(s));
  return found && !['none', 'write_text'].includes(found.heard.tool) && (!found.rule || everyWord(s, found)) ? found.heard : null;
}
