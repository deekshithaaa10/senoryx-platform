import { createHash } from 'node:crypto';
import { findSkills, normalizeSkill } from '../../packages/server-kit/matching.ts';
import type { ModelCall, ModelReply } from './providers.ts';
import { exampleAnswer } from './stand-in-answers.ts';
import { readEveryday, spelled } from './plain-reading.ts';

// Plays the part of an AI model on your own computer, so everything around it can be built and tested without an
// account or a bill. It follows fixed rules: it understands the kinds of sentences below and nothing else. A real
// model returns the same JSON, so nothing outside this file changes when one is connected.

type Intent = { tool: string; args: Record<string, string>; continues?: boolean; also?: Intent[]; about?: string; left_out?: string[] };
const size = (text: string) => Math.ceil(text.length / 4);

export function standIn(call: ModelCall): ModelReply {
  const v = call.variables, text = call.taskType === 'copilot' ? JSON.stringify(readMessage(v.command ?? '', v.unfinished, v.earlier)) : call.taskType === 'copilot_text' ? exampleText(v) : exampleAnswer(call.taskType, v) ?? `[Stand-in answer for ${call.taskType}]`;
  return { text, inputTokens: size(call.system + call.user), outputTokens: size(text) };
}

/** A draft that anybody can see is an example. */
const exampleText = (v: Record<string, string | undefined>) => (v.draft ? `${v.draft.split('\n').slice(0, 3).join('\n')}\nChanged for: ${v.command}` : `Example text of the local stand-in, ${v.kind}.\nAsked for: ${v.command}\n${v.job ?? ''}`).trim();

// ---- Commands ----------------------------------------------------------------------------------
const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday', MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const DATE = `(?:\\d{1,2}(?:st|nd|rd|th)?(?:\\s+of)?\\s+(?:${MONTHS})[a-z]*|(?:${MONTHS})[a-z]*\\s+\\d{1,2}(?:st|nd|rd|th)?)`;
const DAY = new RegExp(`\\b(?:on\\s+)?(today|tomorrow|yesterday|day after tomorrow|next week\\s+(?:${DAYS})|(?:this |next |last |coming )?(?:${DAYS})(?:\\s+next week|,?\\s+(?:the\\s+)?${DATE})?|\\d{4}-\\d{2}-\\d{2}|${DATE})\\b`, 'i');
const FREE_DAY = `(?:every ?day|daily|weekdays?|weekends?|(?:${DAYS})s?|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)`;
/** The days of the week the way they were said: "Monday to Friday", "every day except Sunday". */
function freeDays(s: string) {
  const said = s.match(new RegExp(`(?:\\b(?:except|alternate|every other|next|this|last)\\s+)?\\b${FREE_DAY}\\b(?:.*\\b${FREE_DAY}\\b)?`, 'i'))?.[0] ?? '';
  const names = said.match(new RegExp(`\\b${FREE_DAY}\\b`, 'gi')) ?? [];
  return names.length > 1 && !/[^\s,&]/.test(said.replace(new RegExp(`\\b(?:${FREE_DAY}|and)\\b`, 'gi'), ' ')) ? names.join(', ') : said;
}
const TIME = /\b(?:at\s+)?(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|noon)\b|\bat\s+(\d{1,2})\b/i;
const HOURS = /(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?|noon)\s*(?:-|–|to|until|till|and)\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?|noon)/i;
const tidy = (s = '') => s.replace(/^[\s,.:;"“”'-]+|[\s,.:;"“”?!-]+$/g, '').replace(/['’]s$/i, '').replace(/\s+/g, ' ').trim();
const noThe = (s = '') => tidy(tidy(s).replace(/^(?:the|a|an|my|our|that|this)\s+(?!(?:first|second|third|fourth|fifth|last|same)\b)/i, ''));
const intent = (tool: string, args: Record<string, string | undefined> = {}): Intent =>
  ({ tool, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, tidy(v)]).filter(([, v]) => v)) });

/** Words that start a new request. Anything else is taken as the answer to an open question. */
const VERB = /^(?:add|alerts?|any|apply|arrange|assign|book|can|cancel|change|check|claim|complete|create|delete|do|draft|erase|find|finish|generate|get|give|hand|help|hire|how|invite|list|make (?!it|that)|mark|message|move|open|organi[sz]e|plan|post|postpone|put|rank|reject|release|remove|reschedule|resend|schedule|search|send|set|shortlist|show|summari[sz]e|take|tell|text|update|what|when|where|which|who|whose|write)\b/i;
const WHOLE_ANSWER = new Set(['message', 'title', 'description', 'strengths']); // free text: whatever they say is the answer

/** One message in a chat: the answer to an open question, a correction, or a new request. */
export function readMessage(command: string, unfinished?: string, earlier?: string): Intent {
  const open = unfinished ? JSON.parse(unfinished) as { tool: string; args: Record<string, string>; missing: string; question?: string } : null;
  if (open) {
    const goOn = (args: Record<string, string | undefined>): Intent => ({ ...intent(open.tool, args), continues: true });
    if (WHOLE_ANSWER.has(open.missing)) return goOn({ [open.missing]: command });
    const s = tidy(command).replace(/^(?:(?:no|yes|ok|okay|actually|sorry|well|um)[ ,]+)*(?:i (?:mean|meant)\s+|let'?s (?:do|say|go with)\s+|how about\s+|make (?:it|that)\s+|change (?:it|that) to\s+|it(?:'s| is)\s+)?/i, '').replace(/\s+(?:instead|please)$/i, '');
    const by = open.tool === 'send_message' && s.match(/^(?:send (?:it|that) )?(?:by|on|via|over) (?:an? )?(whats ?app|sms|text|e-?mail)$/i)?.[1].toLowerCase().replace(/[ -]/g, '');
    if (by) return goOn({ channel: by === 'text' ? 'sms' : by });
    const corrects = !open.question, timed = /^(?:schedule|reschedule)_interview$|^add_task$/.test(open.tool);
    if (s && !VERB.test(s) && !HOW_TO.test(s)) {
      const day = s.match(DAY)?.[1], t = s.match(TIME), time = t?.[1] ?? t?.[2] ?? (open.missing === 'time' ? s.match(/^\d{1,2}(?:[:.]\d{2})?$/)?.[0] : undefined);
      const rest = tidy(s.replace(DAY, ' ').replace(TIME, ' ').replace(time ?? '\0', ' ').replace(/^\s*(?:the one with|with|for|to|on|at|and)\b/i, ' ').replace(/\b(?:on|at|and|to)\s*$/i, ''));
      if (open.missing === 'current_day') return goOn({ current_day: day ?? s });
      const booked = /^(?:reschedule|cancel|resend)_/.test(open.tool) && open.missing === 'candidate';
      if (booked) return goOn({ candidate: aboutWhom(rest) || rest, current_day: day });
      if (timed && (day || time)) {
        const [one, two] = open.missing === 'candidate' ? rest.split(/\s+(?:and|with)\s+/i) : [undefined, rest];
        return goOn({ day, time, candidate: one, interviewer: two });
      }
      if (corrects) { if (timed && /^with\b/i.test(s)) return goOn({ interviewer: rest }); }
      else if (open.tool === 'add_availability') { const r = s.match(HOURS); return goOn(r ? { start: r[1], end: r[2] } : { [open.missing]: s }); }
      else return goOn({ [open.missing]: s.replace(/^(?:the one with|with|for|to|on|at)\s+/i, '') });
    }
  }
  const s = spelled(command);
  return readSetUp(tidy(command)) ?? readEveryday(s, earlier) ?? readCommand(s);
}

/** A new candidate, a job with rounds, questions for a round, and feedback. The app reads the values once more itself. */
function readSetUp(s: string): Intent | null {
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(?:add|create|new)\s+(?:an?\s+)?(?:new\s+)?candidate\b[\s,:]*(.*)$/i) ?? s.match(/^add\s+((?!an?\s)[^,]+,.*\S@\S.*)$/i))) {
    const email = m[1].match(/[^\s,]+@[^\s,]+/)?.[0], phone = m[1].match(/\+?\d[\d ]{7,}\d/)?.[0], rest = m[1].replace(email ?? '\0', ' ').replace(phone ?? '\0', ' ');
    return intent('add_candidate', { name: rest.split(/,|\s(?:for|from|with|to|on)\s/i)[0], email, phone, job: rest.match(/\b(?:for|to|on)\s+(?:the\s+)?([^,]+?)(?:\s+(?:job|role|position))?\s*(?:,|$)/i)?.[1], city: rest.match(/\bfrom\s+([^,]+)/i)?.[1], years: rest.match(/\d+(?:\.\d+)?\s*(?:years?|yrs?)|\bfresher\b/i)?.[0], skills: rest.match(/\bknows\s+([^,]+)/i)?.[1] });
  }
  if ((m = s.match(/^(?:add|put)\s+(?:(?:some|more|new|\d+)\s+)*(?:interview\s+)?questions\s+(?:(from (?:the )?question bank|with ai)\s+)?(?:into|to|for|in)\s+(?:the\s+)?(.+?)(?:\s+(from (?:the )?question bank|with ai))?$/i))) {
    const [, round, job] = m[2].match(/^(.+?)\s+round(?:\s+(?:of|for|in|on)\s+(?:the\s+)?(.+))?$/i) ?? m[2].match(/^(.+?\s+interview)\s+(?:of|for)\s+(?:the\s+)?(.+)$/i) ?? [undefined, undefined, m[2]];
    return intent('add_questions', { round, job: job?.replace(/\s+(?:job|role|position)$/i, ''), source: m[1] ?? m[3] });
  }
  if ((m = s.match(/^create\s+an?\s+(.+?)\s+(?:job|role|position)\s+with\s+(.*\b(?:rounds?|interviews?|voice|avatar|video|human)\b.*)$/i))) {
    const [rounds, ...about] = m[2].split(/\s*:\s*(?!\d)/);
    return intent('create_job', { title: m[1], rounds, description: about.join(': ') });
  }
  if ((m = s.match(/^create\s+an?\s+(.+?)\s+(?:job|role|position)\s*:\s*(.+?)[.\s]+rounds?\s*:\s*(.+)$/i))) return intent('create_job', { title: m[1], description: m[2], rounds: m[3] });
  if (/^(?:i want to |let me )?(?:give|submit)\s+(?:my\s+)?feedback$/i.test(s)) return intent('give_feedback');
  if ((m = s.match(/^write\s+my\s+feedback\s+(?:for|on|about)\s+(\S+)\s+for\s+me$/i))) return intent('give_feedback', { candidate: m[1] });
  if ((m = s.match(/^(?:(?:i want to |let me )?(?:give|submit)\s+(?:my\s+)?|change\s+my\s+|my\s+)?feedback\s+(?:for|on|about)\s+(?:the\s+)?([^:,]+?)\s*(?:[:,]\s*(.*))?$/i)) && !/\btask\b/i.test(s)) {
    const said = m[2] ?? '', parts = said.split(/\s*,\s*/), other = (p: string) => /\bscore\b|\boverall\b|\d+\s*(?:\/|out of)|\b(?:move forward|hire|reject|wait|on hold|next round)\b|\b(?:communication|technical|problem solving|role fit)\b.*\d/i.test(p), weak = (p: string) => /\b(?:weak|needs?|improve|lacks?|should learn)\b/i.test(p);
    return intent('give_feedback', { candidate: m[1], strengths: parts.filter((p) => p && !other(p) && !weak(p)).join(', '), develop: parts.filter((p) => !other(p) && weak(p)).join(', '), score: said.match(/\b(?:score|overall)\D{0,4}(\d+)/i)?.[1] ?? said.match(/\d+\s*(?:\/|out of)\s*\d+/i)?.[0],
      recommendation: said.match(/\b(?:(?:do(?:es)? not|don't) )?(?:move forward|hire)\b|\breject\b|\bon hold\b|\bwait\b/i)?.[0], ratings: parts.filter((p) => other(p) && /\b(?:communication|technical|problem solving|role fit)\b/i.test(p)).join(', ') });
  }
  if (!HOW_TO.test(s) && /^(?:show|find|list|how many|which)\b.*\bquestions\b.*\bquestion bank\b/i.test(s)) return intent('list_questions', { search: findSkills(s)[0], type: s.match(/\b(?:coding|technical|behaviou?ral|system design)\b/i)?.[0] });
  return null;
}

const SHOWS = new Set(['list_tasks', 'list_interviews', 'list_alerts', 'list_jobs', 'recruitment_progress']);
const STAGE = 'applied|shortlist(?:ed)?|screening|interview(?:ing)?|reviewed|review|offer|hired|rejected|withdrawn|(?:the )?next (?:stage|step|round)';
const FOR_JOB = /\s+(?:for|on|in)\s+(?:the\s+)?(.+?)(?:\s+(?:job|role|position|opening))?$/i;

/** A question about how to use the website. What comes after it says what about. */
const HOW_TO = /^(?:how (?:do|can|could|should|would|will) (?:i|we|you|one|someone)|(?:(?:know|learn) )?how to|where (?:do|can|could|should|would) (?:i|we)|where (?:is|are) (?:the|my)|where's (?:the|my)|is there a way to|is it possible to|what do i do to|(?:tell|show) me how to)\s+(.*)$/i;
/** Words that point to a topic of the site guide, the most particular first. A real model reads the topics' descriptions instead. */
const TOPICS: [RegExp, string][] = [
  [/\bsign(?:ing)? ?out\b|\blog(?:ging)? ?out\b/i, 'sign_out'],
  [/\bpassword|\bsign(?:ing)? ?in\b|\blog(?:ging)? ?in\b|\blogin\b|\bcode\b/i, 'sign_in'],
  [/\bquestion bank\b|\bquestions? library\b/i, 'question_bank'],
  [/\brounds?\b|\bquestions?\b.*\bjobs?\b|\bapprove (?:the )?questions\b|\bquestions? approved\b/i, 'job_rounds'],
  [/\bbank\b|\bifsc\b|\bpan\b|\bapproved\b|\bapproval\b|\bmy documents?\b/i, 'expert_approval'],
  [/\bearnings?\b|\bpaid\b|\bpayouts?\b|\bmy payments?\b/i, 'earnings'],
  [/\btheme\b|\bdark\b|\blight mode\b|\bmy (?:name|phone|number|profile|details)\b|\bphone number\b|\bprofile\b/i, 'profile'],
  [/\bswitch\b|\b(?:another|other) (?:organi[sz]ation|company|workspace)\b|\bworkspaces?\b/i, 'switch_organization'],
  [/\b(?:find|search(?: for)?|look (?:for|up))\b.*\bcandidates?\b|\bcandidates? (?:by|with) (?:a )?(?:skill|name|email)\b/i, 'find_candidates'],
  [/\bsearch\b|\bjump to\b|\bctrl\b|\bshortcut\b/i, 'search'],
  [/\binvite\b|\badd (?:a |new )?(?:teammate|colleague|team ?member|user|recruiter|interviewer)s?\b/i, 'invite_teammate'],
  [/\b(?:roles?|access|permissions?)\b|\b(?:remove|deactivate|disable)\b.*\b(?:teammates?|colleagues?|users?|members?|someone|somebody)\b/i, 'team_access'],
  [/\bprivacy\b|\bretention\b|\bkept\b|\bdpdp\b|\bconsent\b|\boutside india\b/i, 'privacy_settings'],
  [/\bats\b|\bzoho\b|\bapi keys?\b|\bwebhooks?\b|\bintegrat/i, 'connect_ats'],
  [/\borgani[sz]ation(?:'s)? (?:details|name|address)\b|\bcompany (?:details|name|address)\b|\bgst/i, 'organization'],
  [/\bbilling\b|\bplans?\b|\binvoices?\b|\bcredits?\b|\bsubscription\b/i, 'billing'],
  [/\bimport\b|\bcsv\b|\bspreadsheet\b|\bexcel\b|\bbulk\b|\bmany candidates\b/i, 'import_candidates'],
  [/\bmerge\b|\bduplicates?\b/i, 'merge_duplicate'],
  [/\b(?:erase|delete|remove)\b.*\bcandidates?\b|\bpersonal data\b/i, 'erase_candidate'],
  [/\blink again\b|\bresend\b.*\b(?:link|invitation)\b/i, 'change_interview'],
  [/\b(?:messages?|emails?) (?:that were )?sent\b|\bsent (?:messages|emails)\b|\bdelivery\b|\bsend\b.*\bagain\b/i, 'messages_sent'],
  [/\bwhat gets sent\b|\bwhich (?:messages|emails|reminders|invitations)\b|\breminders?\b|\bturn (?:on|off) (?:sms|whatsapp|emails?|messages)\b/i, 'what_gets_sent'],
  [/\b(?:message|email|e-mail|whatsapp|sms|text|write to|contact)\b/i, 'message_candidate'],
  [/\b(?:put|add|assign|move)\b.*\b(?:on|to) (?:a|another|the) job\b/i, 'add_to_job'],
  [/\bstages?\b|\bshortlist|\badvance\b|\bhire\b|\breject|\boffer\b|\bpipeline\b|\bcandidate(?:'s)? status\b/i, 'change_stage'],
  [/\b(?:add|create|upload)\b.*\b(?:candidates?|resumes?|cvs?)\b|\bnew candidates?\b/i, 'add_candidate'],
  [/\b(?:edit|change|update|close|pause|reopen)\b.*\bjobs?\b|\bjob(?:'s)? (?:status|details)\b/i, 'edit_job'],
  [/\b(?:create|post|add|make|publish|open)\b.*\bjob\b|\bjob opening\b/i, 'create_job'],
  [/\breschedul|\b(?:move|change|shift|postpone|cancel)\b.*\binterviews?\b/i, 'change_interview'],
  [/\b(?:book|schedule|set up|arrange|plan)\b.*\binterviews?\b/i, 'schedule_interview'],
  [/\bjoin\b/i, 'join_interview'],
  [/\b(?:can ?not|can't|unable to)\b.*\b(?:take|do|make|attend)\b|\bdeclin/i, 'decline_interview'],
  [/\bfeedback\b|\bscorecards?\b|\brate\b/i, 'give_feedback'],
  [/\btranscripts?\b|\binterview(?:'s)? (?:reports?|scores?)\b|\breports? (?:of|for) (?:an |the |my )?interview\b/i, 'interview_report'],
  [/\bavailab|\bfree (?:time|hours|slots?)\b|\bmy hours\b|\bwhen i(?:'m| am) free\b|\bworking hours\b/i, 'availability'],
  [/\b(?:add|create|new)\b.*\btasks?\b/i, 'add_task'],
  [/\btasks?\b|\bqueue\b|\bhand (?:over|off)\b|\bclaim\b/i, 'work_queue'],
  [/\balerts?\b|\bnotifications?\b|\bbell\b|\bas read\b/i, 'alerts'],
  [/\breports?\b|\bnumbers\b|\bstatistics\b|\bstats\b|\bmetrics\b|\banalytics\b|\bdownload\b/i, 'reports'],
  [/\bactivity\b|\baudit\b|\bhistory\b|\bwho did\b/i, 'activity'],
];

export function readCommand(command: string): Intent {
  const s = tidy(command).replace(/^(?:(?:hey|hi|hello|ok|okay|so|and|then|now)[ ,]+)?(?:copilot[ ,]+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+|kindly\s+|(?:i|we) (?:want|need|have) (?:you )?to\s+|i'd like to\s+|let's\s+)?(?:help me\s+)?/i, '').replace(/[ ,]+please$/i, '');
  let m: RegExpMatchArray | null;

  if (/^(?:help|what (?:can|do) you do|what can i (?:say|ask)|how does this work)/i.test(s)) return intent('help');

  // "How do I add a candidate?" asks how the website works, and only the topic is chosen. A question that names a day,
  // a time or somebody is a request after all (EC-8).
  if ((m = s.match(HOW_TO))) {
    const rest = m[1], asked = readCommand(rest);
    if (/^(?:help|use (?:you|copilot|this)|work with (?:you|copilot))\b/i.test(rest)) return intent('help');
    const somebody = /\s[A-Z][a-z]/.test(` ${rest}`) && ['candidate', 'interviewer', 'person'].some((k) => asked.args[k] && !/^(?:a|an|the|my|our|some|any|someone|somebody|anyone)\b/i.test(asked.args[k]));
    if (asked.tool !== 'none' && (DAY.test(rest) || TIME.test(rest) || somebody)) return asked;
    return intent('site_help', { topic: TOPICS.find(([words]) => words.test(rest))?.[1] });
  }

  // "Show my tasks and upcoming interviews" asks for two lists.
  const halves = s.split(/\s*(?:,\s*)?\b(?:and|also|plus)\b\s*/i);
  if (halves.length === 2 && halves.every(Boolean)) {
    const [a, b] = halves.map(readCommand);
    if (SHOWS.has(a.tool) && SHOWS.has(b.tool) && a.tool !== b.tool) return { ...a, also: [b] };
  }

  // Left to people, whatever the person's role is.
  const access = /\b(?:admin|access|permissions?|team)$/i.test(s);
  if (/^(?:delete|erase|remove|wipe|fire)\b/i.test(s) || (/^(?:give|grant|revoke|change|make|take away)\b/i.test(s) && /\b(?:admin|access|permissions?)$/i.test(s))) {
    const other = /\b(?:jobs?|roles?|rounds?|questions?|tasks?|interviews?|feedback|scorecards?|notes?|reports?|messages?|alerts?|accounts?|organi[sz]ation)\b/i.test(s);
    return intent('people_only', { topic: access ? 'team_access' : other ? undefined : 'erase_candidate' });
  }

  // Interviews that are already booked
  if ((m = s.match(/^(?:re-?send|send)\b(?=.*\b(?:invit\w*|interview link|link)\b)(.*)$/i))) {
    return intent('resend_invitation', { candidate: aboutWhom(m[1].replace(DAY, ' ').replace(/\b(?:again|once more)\b/gi, ' ').replace(/(?<=^\s*)\b(her|his|their)\s+(?:interview\s+)?(?:invitation|link)\b/i, '$1').replace(/\b(?:her|his|their|the|an?)?\s*(?:new\s+)?(?:candidate\s+)?(?:interview\s+)?(?:invit(?:e|es|ation|ations)|link)\b/gi, ' ')), current_day: s.match(DAY)?.[1] });
  }
  if (!new RegExp(`\\b(?:to|into)\\s+(?:${STAGE})\\b`, 'i').test(s) && (/^(?:reschedule|postpone)\b/i.test(s) || /^(?:move|shift|change|push)\b.*\b(?:interview|meeting|call)\b/i.test(s) || (/^(?:move|shift|change|push)\s+(?:it|that|this)\b/i.test(s) && (DAY.test(s) || TIME.test(s))))) return moveInterview(s);
  if ((m = s.match(/^(?:cancel|call off)\b\s*(.*)$/i))) {
    const [what, reason] = m[1].split(/\s*(?:,\s*)?\b(?:because|since|as)\b\s*/i);
    return intent('cancel_interview', { candidate: aboutWhom(what.replace(DAY, ' ')), current_day: what.match(DAY)?.[1], reason });
  }

  // Where a candidate stands
  const says = (who: string, stage: string): Intent => { const job = who.match(FOR_JOB) ?? who.match(/\s+from\s+(?:the\s+)?(.+?)\s+(?:job|role|position|opening)$/i); return intent('change_status', { candidate: noThe(job ? who.slice(0, job.index) : who), stage: stage.replace(/^(?:the )?next\b.*/i, 'next'), job: job?.[1] }); };
  if ((m = s.match(/^(reject|decline|hire|shortlist|withdraw)\s+(.+)$/i))) return says(m[2], { reject: 'rejected', decline: 'rejected', hire: 'hired', shortlist: 'shortlisted', withdraw: 'withdrawn' }[m[1].toLowerCase()]!);
  if ((m = s.match(new RegExp(`^(?:move|advance|promote|put|mark|set|change|update)\\s+(.+?)\\s+(?:forward\\s+)?(?:(?:to|into|as|at)\\s+)(?:the\\s+)?(${STAGE})(?:\\s+stage)?((?:\\s+(?:for|on|in)\\s+.+)?)$`, 'i')))) return says(`${m[1].replace(/(?:['’]s)?\s+(?:application\s+)?(?:status|stage)$/i, '').replace(/^(?:the\s+)?(?:status|stage) of\s+/i, '')}${m[3]}`, m[2]);
  if ((m = s.match(/^(?:change|update)\s+(.+?)(?:['’]s)?\s+(?:application\s+)?(?:status|stage)$/i) ?? s.match(/^(?:change|update)\s+(?:the\s+)?(?:application\s+)?(?:status|stage)(?:\s+(?:of|for)\s+(.+))?$/i))) return intent('change_status', { candidate: /^(?:an?\s+|the\s+)?candidate$/i.test(m[1] ?? '') ? undefined : m[1] });
  if ((m = s.match(/^(?:advance|promote)\s+(.+)$/i))) return says(m[1], 'next');
  if ((m = s.match(/^make\s+(.+?)\s+(?:an\s+)?offer\b(.*)$/i)) && !/\b(?:job|task)\b/i.test(m[1])) return says(`${m[1]}${m[2]}`, 'offer');
  if ((m = s.match(/^(?:add|put|attach)\s+(?!(?:an?|another|new)\s+(?:new\s+)?(?:task|to-?do|reminder|job)\b)(.+?)\s+(?:to|on|onto)\s+(.+?\b(?:job|role|position|opening))$/i))) return intent('add_to_job', { candidate: noThe(m[1]), job: /^(?:the|that|this)\s+\S+$/i.test(m[2]) ? m[2] : m[2].replace(/^the\s+/i, '').replace(/\s+(?:job|role|position|opening)$/i, '') });

  // Tasks
  if ((m = s.match(/^(?:add|create|make|new)\s+(?:a\s+|an\s+|another\s+)?(?:new\s+)?(?:task|to-?do|reminder)\s*(?:to|for|:|about|called|saying)?\s*(.+)$/i))) return newTask(m[1], /^(?:for)\b/i.test(s.match(/(?:task|to-?do|reminder)\s*(.*)$/i)?.[1] ?? ''));
  if ((m = s.match(/^(?:assign|give)\s+(?:an?\s+)?(?:new\s+)?task\s+to\s+(.+?)\s*(?::|\bto\b)\s*(.+)$/i) ?? s.match(/^(?:assign|give)\s+(.+?)\s+an?\s+(?:new\s+)?task\s*(?::|\bto\b|\bfor\b)\s*(.+)$/i))) return { ...newTask(m[2], false), args: { ...newTask(m[2], false).args, person: tidy(m[1]) } };
  if (/^(?:add|create|make|new|assign)\s+(?:an?\s+|another\s+)?(?:new\s+)?(?:task|to-?do|reminder)$/i.test(s)) return intent('add_task');
  if ((m = s.match(/^(?:hand(?:\s*(?:off|over))?|pass|give|transfer|reassign|assign)\s+(.+?)\s+(?:over\s+|on\s+)?to\s+(.+?)(?:\s*(?:,|:|because|saying|with (?:the |a )?note)\s*:?\s*(.+))?$/i))) return intent('handoff_task', { task: aboutTask(m[1]), person: m[2], note: m[3] });
  if ((m = s.match(/^(?:release|unclaim|drop|return|put back|give back|let go of)\s+(.+)$/i) ?? s.match(/^put\s+(.+?)\s+back\b/i))) return intent('release_task', { task: aboutTask(m[1]) });
  if ((m = s.match(/^(?:complete|finish|close|resolve)\s+(.+)$/i) ?? s.match(/^mark\s+(.+?)\s+(?:as\s+)?(?:done|complete|completed|finished|resolved)(.*)$/i))) {
    const [task, note] = `${m[1]}${m[2] ?? ''}`.split(/\s*(?:,\s*)?\b(?:with (?:the |a )?note|note)\b\s*:?\s*/i);
    return intent('complete_task', { task: aboutTask(task), note });
  }
  if ((m = s.match(/^(?:claim|take|pick up|grab|start|i(?:'ll| will) (?:take|do|handle))\b\s*(.*)$/i)) && !/\binterview with\b/i.test(s)) return intent('claim_task', { task: aboutTask(m[1]) });
  if (/\b(?:tasks?|work ?queue|queue|to-?dos?|on my plate)\b/i.test(s)) {
    return intent('list_tasks', { view: /\b(?:completed|done|finished|closed)\b/i.test(s) ? 'completed' : /\b(?:my|mine|i have|i took|i own)\b/i.test(s) ? 'mine' : 'open' });
  }

  // Scheduling
  if ((m = s.match(/^invite\s+(.+?)\s+(?:to|for)\s+(an?\s+.*?\b)?(?:interview|meeting|call)\b(.*)$/i))) return readCommand(`schedule ${m[2] ?? 'an '}interview for ${m[1]}${m[3]}`);
  if (/^(?:schedule|book|set up|arrange|plan|organi[sz]e)\b/i.test(s)) {
    const day = s.match(DAY)?.[1], t = s.match(TIME), time = t?.[1] ?? t?.[2];
    const rest = tidy(s.replace(DAY, ' ').replace(TIME, ' ').replace(/\b(?:on|at|in)\s*$/i, '')).replace(/^(?:schedule|book|set up|arrange|plan|organi[sz]e)\s+/i, '');
    const round = rest.match(/^(?:an?|the)\s+(?!new\b|candidate\b)(.+?)\s+(?:interview|round|call)\b/i)?.[1];
    const body = rest.replace(/^(?:(?:an?|the)\s+)?(?:.*?\b(?:interview|round|call|meeting)\b)\s*(?=for|with|between|$)/i, '');
    const job = body.match(/\bfor (?:the )?(.+?) (?:job|role|position)\b/i)?.[1];
    const who = job ? body.replace(/\bfor (?:the )?.+? (?:job|role|position)\b/i, ' ') : body;
    const p = who.match(/^\s*for\s+(.+?)\s+with\s+(.+)$/i) ?? who.match(/between\s+(.+?)\s+and\s+(.+)$/i) ?? who.match(/^(.+?)\s+with\s+(.+)$/i) ?? who.match(/^\s*(?:with|for)\s+(.+?)\s+and\s+(.+)$/i);
    const flip = !p && (who.match(/^(.+?)\s+to interview\s+(.+)$/i) ?? who.match(/^\s*with\s+(.+?)\s+for\s+(.+)$/i));
    return intent('schedule_interview', { candidate: p ? p[1] : flip ? flip[2] : who.replace(/^\s*(?:for|with)\s+/i, ''), interviewer: p ? p[2] : flip ? flip[1] : undefined, day, time, round, job });
  }

  // Messages
  if (/^(?:send|message|text|sms|email|e-mail|mail|whatsapp|tell(?! me\b)|let(?! me\b| us\b)|write to|ping)\b/i.test(s)) {
    const cut = s.match(/^(.+?)(?:\s*:\s*|\s+(?:saying|to say|that says|know that|know|that)\s*:?\s+)(.+)$/i);
    const head = cut?.[1] ?? s, channel = /whats ?app/i.test(head) ? 'whatsapp' : /\b(?:sms|text)\b/i.test(head) ? 'sms' : /\be?-?mail\b/i.test(head) ? 'email' : undefined;
    const who = head.replace(/^(?:send|message|text|sms|email|e-mail|mail|whatsapp|tell|let|write to|ping)\s+/i, '').replace(/\b(?:an?|the)?\s*(?:whats ?app|sms|text|e-?mail)?\s*(?:message|note)\b/gi, ' ')
      .replace(/\b(?:by|on|via|over|an?)?\s*\b(?:whats ?app|sms|text|e-?mail)\b/gi, ' ').replace(/^\s*(?:an?\s+)?(?:to\s+)?/i, '').replace(/\s+to\s*$/i, '');
    return intent('send_message', { candidate: who, channel, message: cut?.[2] });
  }

  // Progress and reports
  const about = s.match(/^how(?:'s| is)\s+(?:the\s+)?(?!recruitment|recruiting|hiring)(.+?)\s+(?:job|role|position|opening)\b/i)?.[1] ?? s.match(/\b(?:for|on|with|of|in)\s+(?:the\s+)?(?!recruitment|hiring|last|past|this|all\b)(.+?)\s+(?:job|role|position|opening)\b/i)?.[1];
  const same = s.match(/\b(?:for|on|about|of)\s+(it|(?:this|that|the same) (?:one|job|role|position))\b/i)?.[1];
  if (/\breports?\b/i.test(s) && !/\bscore ?cards?\b|\bfeedback\b/i.test(s)) return intent('recruitment_report', { period: s.match(/\b(?:today|(?:last|past|previous|this|next)\s+(?:[\w-]+\s+){0,2}?(?:days?|weeks?|fortnights?|months?|quarters?|years?))\b/i)?.[0], job: about ?? same });
  if (/\bprogress\b|\bpipeline\b|^(?:how(?:'s| is| are)|where are we)\b.*\b(?:recruitment|recruiting|hiring|going|job|role|position)\b/i.test(s)) return intent('recruitment_progress', { job: about ?? same ?? s.match(/\b(?:progress|pipeline)\s+(?:for|on|of)\s+(?:the\s+)?(.+)$/i)?.[1] });

  // Jobs
  if ((m = s.match(/^(?:create|add|open|post|draft|make|start|write)\b.*?\b(?:job|role|opening|position|vacancy)\b(.*)$/is))) {
    const [head, ...rest] = s.split(/\s*(?::|\bwith (?:the |this )?description\b|\bdescription\b)\s*/i);
    const named = head.match(/\b(?:for|called|titled|named)\s+(?:an?\s+|the\s+)?(.+)$/i)?.[1] ?? head.replace(/^\w+\s+(?:an?\s+|the\s+)?(?:new\s+)?/i, '').replace(/\s*\b(?:job|role|opening|position|vacancy)\b.*$/i, '');
    return intent('create_job', { title: noThe(named), description: rest.join(': ') });
  }
  if ((m = s.match(/\b(?:best|top|strongest|highest|leading|rank|ranking|scoreboard|front ?runners?)\b.*?\b(?:for|on|in)\s+(.+)$/i))) return intent('top_candidates', { job: noThe(m[1].replace(/\s*\b(?:job|role|position|opening)$/i, '')) });

  // Availability
  if (/\b(?:available|availability|free)\b|^i can (?:do |take )?interviews?\b/i.test(s) && /\d/.test(s)) {
    const r = s.match(HOURS);
    return intent('add_availability', { days: freeDays(s.replace(HOURS, ' ')), start: r?.[1], end: r?.[2] });
  }

  if (/\b(?:alerts?|notifications?|what did i miss|anything new|what's new)\b/i.test(s)) return intent('list_alerts');

  // Looking for people. "Interview" in the sentence means a list of interviews instead.
  if (/\binterviews?\b|\binterviewing\b|\bwaiting for (?:my )?feedback\b/i.test(s)) {
    const who = s.match(/\b([A-Z][\w.-]+(?: [A-Z][\w.-]+)*)['’]s\s+(?:next |upcoming )?interviews?\b/)?.[1] ?? s.match(/\binterviews? (?:for|with|of) ((?!today|tomorrow)[A-Z][\w.-]+(?: [A-Z][\w.-]+)*)/)?.[1];
    const view = /\b(?:feedback|scorecards?)\b/i.test(s) ? 'feedback' : /\b(?:past|finished|completed|done|yesterday|last week)\b/i.test(s) ? 'completed' : 'upcoming';
    return intent('list_interviews', { view, person: who, day: s.match(DAY)?.[1] });
  }
  if ((m = s.match(/^who (?:could|can|would|might) (?:fit|suit|fill|take)\s+(?:the\s+)?(.+?)\s+(?:job|role|position|opening)$/i))) return intent('find_candidates', { job: m[1] });
  if ((m = s.match(/^(?:find|search(?: for)?|show(?: me)?|list|get|suggest)\b(.*?)\b(?:for|suit(?:s|ing)?|to fill|fitting)\s+(?:the\s+)?(.+?)\s+(?:job|role|position|opening)$/i)) && /^$|\b(?:candidates?|people|someone|anyone)\b/i.test(m[1].trim())) return intent('find_candidates', { query: m[1].match(/\b(?:who (?:know|have|can use)|with|good at)\s+(.+)$/i)?.[1], job: m[2] });
  if (/\b(?:jobs?|openings?|vacanc(?:y|ies)|open roles|open positions)\b/i.test(s) && !/\bcandidates?\b|\bwho\b/i.test(s)) return intent('list_jobs', { search: s.match(/\b(?:about|for|in|with|involving|mentioning)\s+(.+)$/i)?.[1], status: s.match(/\bopen\b/i)?.[0].toLowerCase() });
  if (/\b(?:find|search|look(?:ing)? for|candidates?|people|anyone|anybody|someone|who (?:knows?|has|can|have|is good))\b/i.test(s)) {
    const q = s.replace(/^(?:find|search(?: for)?|show|list|get|look(?:ing)? for|is there|do we have|are there|give)\s+(?:me\s+)?/i, '').replace(/^(?:all\s+|any\s+|some\s+|the\s+)?(?:candidates?|people|anyone|anybody|someone|who)\b\s*/i, '')
      .replace(/^(?:(?:who|that|with|and|is|are|knows?|has|have|can|good at|good|at|uses?|worked (?:with|on)|work(?:s)? (?:with|on)|experience (?:with|in|of)|experienced (?:with|in)|strong|skilled|in|do)\s+)+/i, '');
    return intent('find_candidates', { query: q || s });
  }
  if ((m = s.match(/^what(?:'s| is)?\s+(?:stage|status)\s+is\s+(.+?)(?:\s+(?:at|in|on))?$/i) ?? s.match(/^what(?:'s| is)\s+(.+?)(?:['’]s)?\s+(?:application\s+)?(?:stage|status)$/i))) return intent('candidate_summary', { candidate: m[1] });
  if ((m = s.match(/^(?:tell me (?:more )?about|summari[sz]e|who is|who's|give me (?:a )?summary of|show(?: me)?|open|what do we know about|how is|how's)\s+(.+?)(?:\s+doing|\s+profile)?$/i))) return intent('candidate_summary', { candidate: noThe(m[1]).replace(/['’]s$/i, '') });
  return intent('none');
}

/** "the failed invitation task about Rohan" -> "failed invitation Rohan" */
const aboutTask = (s = '') => /^(?:the )?most urgent(?: (?:one|task))?$/i.test(tidy(s)) ? '' : /^(?:it|this|that|(?:this|that|the same) (?:one|task)|the (?:first|second|third|fourth|fifth|last) one)$/i.test(tidy(s)) ? tidy(s) : tidy(s.replace(/\b(?:the|that|this|my|task|tasks|about|for|of|on|regarding|one|it)\b/gi, ' '));

/** "interview with Maya", "Maya's interview", "her interview" or "it" -> who it is about */
const aboutWhom = (s = '') => {
  const t = tidy(s.replace(/\b(?:on|at|for|from)\s*$/i, ''));
  return noThe(t.match(/^(.+?)(?:['’]s|(?<=\b(?:her|his|their)))\s+(?:.+\s+)?(?:interview|meeting|call)$/i)?.[1] ?? t.match(/\b(?:interview|meeting|call|link)?\s*\b(?:with|for|to|of)\s+(.+)$/i)?.[1] ?? t.replace(/^(?:(?:the|an?|my|our|this|that|all)\s+)?(?:upcoming\s+)?(?:candidates?['’]?s?\s+)?(?:interviews?|meetings?|calls?)$/i, (x) => (/^th(?:is|at)/i.test(x) ? 'it' : ''))).replace(/['’]s$/, '');
};
/** "Reschedule Maya's interview from Tuesday to Friday at 4pm with Nikhil because she is travelling" */
function moveInterview(s: string): Intent {
  const [what, reason] = s.replace(/^\w+\s+/, '').split(/\s*(?:,\s*)?\b(?:because|since)\b\s*/i);
  const from = what.match(new RegExp(`\\bfrom\\s+${DAY.source}`, 'i'))?.[1], rest = from ? what.replace(new RegExp(`\\bfrom\\s+${DAY.source}(?:\\s+at\\s+\\S+)?`, 'i'), ' ') : what;
  const day = rest.match(DAY)?.[1], t = rest.match(TIME);
  const bare = tidy(rest.replace(DAY, ' ').replace(TIME, ' ').replace(/\b(?:to|on|at|for|until)\s+(?=(?:to|on|at|with|for|until)\b|$)/gi, ' ').replace(/\b(?:to|on|at|until)\s*$/i, ''));
  const owned = bare.match(/^(.+?(?:['’]s|\b(?:her|his|their|it))(?:\s+(?:.+?\s+)?(?:interview|meeting|call))?|.*?\b(?:interview|meeting|call)\s+(?:with|for|of)\s+.+?|.+?)(?:\s+(?:to|with)\s+(.+))?$/i);
  return intent('reschedule_interview', { candidate: aboutWhom(owned?.[1] ?? bare), interviewer: owned?.[2], day, time: t?.[1] ?? t?.[2], current_day: from, reason });
}
/** "call Maya and assign it to Priya by Friday at 5pm" -> what, who and when */
function newTask(text: string, forSomeone: boolean): Intent {
  let title = tidy(text), person: string | undefined, m: RegExpMatchArray | null;
  const due = title.match(new RegExp(`\\s*,?\\s+(?:and (?:it is )?)?(?:by|due(?: by| on)?|before)\\s+(?:${DAY.source}(?:\\s+(?:at\\s+)?(\\d{1,2}(?:[:.]\\d{2})?\\s*(?:am|pm)?))?|(\\d{1,2}(?:[:.]\\d{2})?\\s*(?:am|pm)))(?=\\s|$)`, 'i'));
  if (due) title = tidy(title.replace(due[0], ' '));
  if ((m = title.match(/[,;]?\s*\b(?:and\s+)?(?:assign|give|hand)\s+(?:it|this|that)\s+to\s+(.+)$/i) ?? title.match(/[,;]?\s+(?:and\s+)?assigned\s+to\s+(.+)$/i))) { person = m[1]; title = tidy(title.slice(0, m.index)); }
  else if (forSomeone && (m = title.match(/^(.+?)\s+to\s+(.+)$/i)) && m[1].split(' ').length <= 2) { person = m[1]; title = m[2]; }
  return intent('add_task', { title, person, day: due?.[1], time: due?.[2] ?? due?.[3] });
}

// ---- Vectors for search ----------------------------------------------------------------------------
const WIDTH = 1536;
const STOP = new Set('a an and are as at be by for from has have in is it of on or our that the this to was we who will with you your years year experience'.split(' '));

/** Counts words into 1536 buckets, with known skills counting more. Good enough to rank similar text, nothing like a real model. */
function vector(text: string) {
  const v = new Array<number>(WIDTH).fill(0);
  const add = (word: string, weight: number) => {
    const h = createHash('md5').update(word).digest();
    v[h.readUInt16BE(0) % WIDTH] += h[2] % 2 ? weight : -weight;
  };
  for (const s of findSkills(text)) add(`skill:${normalizeSkill(s).toLowerCase()}`, 3);
  for (const w of text.toLowerCase().match(/[a-z][a-z+#.]*[a-z+#]|[a-z]/g) ?? []) if (!STOP.has(w)) add(w.replace(/(?:ing|ers?|ed|es|s)$/, ''), 1);
  if (!v.some(Boolean)) v[0] = 1; // an all-zero vector has no direction to compare
  const length = Math.hypot(...v);
  return v.map((x) => x / length);
}
export const standInEmbed = (texts: string[]) => ({ vectors: texts.map(vector), inputTokens: size(texts.join('')) });
