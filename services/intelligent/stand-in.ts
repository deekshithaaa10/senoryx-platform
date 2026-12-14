import { createHash } from 'node:crypto';
import { findSkills, normalizeSkill } from '../../packages/server-kit/matching.ts';
import type { ModelCall, ModelReply } from './providers.ts';
import { exampleAnswer } from './stand-in-answers.ts';

// Plays the part of an AI model on your own computer, so everything around it can be built and tested without an
// account or a bill. It follows fixed rules: it understands the kinds of sentences below and nothing else. A real
// model returns the same JSON, so nothing outside this file changes when one is connected.

type Intent = { tool: string; args: Record<string, string> };
const size = (text: string) => Math.ceil(text.length / 4);

export function standIn(call: ModelCall): ModelReply {
  const text = call.taskType === 'copilot' ? JSON.stringify(readCommand(call.variables.command ?? '')) : exampleAnswer(call.taskType, call.variables) ?? `[Stand-in answer for ${call.taskType}]`;
  return { text, inputTokens: size(call.system + call.user), outputTokens: size(text) };
}

// ---- Commands ----------------------------------------------------------------------------------
const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday', MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const DAY = new RegExp(`\\b(?:on\\s+)?(today|tomorrow|day after tomorrow|(?:this |next )?(?:${DAYS})|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})[a-z]*|(?:${MONTHS})[a-z]*\\s+\\d{1,2}(?:st|nd|rd|th)?)\\b`, 'i');
const TIME = /\b(?:at\s+)?(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|noon)\b|\bat\s+(\d{1,2})\b/i;
const tidy = (s = '') => s.replace(/^[\s,.:;"“”'-]+|[\s,.:;"“”?!-]+$/g, '').replace(/['’]s$/i, '').replace(/\s+/g, ' ').trim();
const noThe = (s = '') => tidy(tidy(s).replace(/^(?:the|a|an|my|our|that|this)\s+/i, ''));
const intent = (tool: string, args: Record<string, string | undefined> = {}): Intent =>
  ({ tool, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, tidy(v)]).filter(([, v]) => v)) });

export function readCommand(command: string): Intent {
  const s = tidy(command).replace(/^(?:(?:hey|hi|hello|ok|okay)[ ,]+)?(?:copilot[ ,]+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+|kindly\s+|i (?:want|need) (?:you )?to\s+|i'd like to\s+|let's\s+)?(?:help me\s+)?/i, '').replace(/[ ,]+please$/i, '');
  let m: RegExpMatchArray | null;

  if (/^(?:help|what (?:can|do) you do|what can i (?:say|ask)|how does this work)/i.test(s)) return intent('help');

  // Left to people, whatever the person's role is.
  if (/^(?:reject|hire|decline|shortlist|approve|delete|erase|remove|wipe|cancel|reschedule|fire|promote)\b/i.test(s) || /^(?:move|advance|make)\b.*\b(?:offer|hired|rejected|shortlisted|next stage|next round)\b/i.test(s)) return intent('people_only', { request: s });

  // Tasks
  if ((m = s.match(/^(?:add|create|make|new)\s+(?:a\s+|an\s+|another\s+)?(?:new\s+)?(?:task|to-?do|reminder)\s*(?:to|for|:|about|called|saying)?\s*(.+)$/i))) return intent('add_task', { title: m[1] });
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
  if (/^(?:schedule|book|set up|arrange|plan|organi[sz]e)\b/i.test(s)) {
    const day = s.match(DAY)?.[1], t = s.match(TIME), time = t?.[1] ?? t?.[2];
    const rest = tidy(s.replace(DAY, ' ').replace(TIME, ' ').replace(/\b(?:on|at|in)\s*$/i, '')).replace(/^(?:schedule|book|set up|arrange|plan|organi[sz]e)\s+/i, '');
    const round = rest.match(/^(?:an?|the)\s+(.+?)\s+(?:interview|round|call)\b/i)?.[1];
    const body = rest.replace(/^(?:(?:an?|the)\s+)?(?:.*?\b(?:interview|round|call)\b)\s*(?=for|with|between)/i, '');
    const job = body.match(/\bfor (?:the )?(.+?) (?:job|role|position)\b/i)?.[1];
    const who = job ? body.replace(/\bfor (?:the )?.+? (?:job|role|position)\b/i, ' ') : body;
    const p = who.match(/^\s*for\s+(.+?)\s+with\s+(.+)$/i) ?? who.match(/between\s+(.+?)\s+and\s+(.+)$/i) ?? who.match(/^(.+?)\s+with\s+(.+)$/i);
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

  // Jobs
  if ((m = s.match(/^(?:create|add|open|post|draft|make|start|write)\b.*?\b(?:job|role|opening|position|vacancy)\b(.*)$/is))) {
    const [head, ...rest] = s.split(/\s*(?::|\bwith (?:the |this )?description\b|\bdescription\b)\s*/i);
    const named = head.match(/\b(?:for|called|titled|named)\s+(?:an?\s+|the\s+)?(.+)$/i)?.[1] ?? head.replace(/^\w+\s+(?:an?\s+|the\s+)?(?:new\s+)?/i, '').replace(/\s*\b(?:job|role|opening|position|vacancy)\b.*$/i, '');
    return intent('create_job', { title: noThe(named), description: rest.join(': ') });
  }
  if ((m = s.match(/\b(?:best|top|strongest|highest|leading|rank|ranking|scoreboard|front ?runners?)\b.*?\b(?:for|on|in)\s+(.+)$/i))) return intent('top_candidates', { job: noThe(m[1].replace(/\s*\b(?:job|role|position|opening)$/i, '')) });

  // Availability
  if (/\b(?:available|availability|free)\b/i.test(s) && /\d/.test(s)) {
    const r = s.match(/(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?|noon)\s*(?:-|–|to|until|till|and)\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?|noon)/i);
    const days = /\bweekdays?\b|every ?day/i.test(s) ? 'weekdays' : (s.match(new RegExp(`\\b(?:${DAYS})`, 'gi')) ?? []).join(', ');
    return intent('add_availability', { days, start: r?.[1], end: r?.[2] });
  }

  if (/\b(?:alerts?|notifications?|what did i miss|anything new|what's new)\b/i.test(s)) return intent('list_alerts');

  // Looking for people. "Interview" in the sentence means a list of interviews instead.
  if (/\binterviews?\b|\binterviewing\b/i.test(s)) {
    const who = s.match(/\b([A-Z][\w.-]+(?: [A-Z][\w.-]+)*)['’]s\s+(?:next |upcoming )?interviews?\b/)?.[1] ?? s.match(/\binterviews? (?:for|with|of) ((?!today|tomorrow)[A-Z][\w.-]+(?: [A-Z][\w.-]+)*)/)?.[1];
    const view = /\b(?:feedback|scorecards?)\b/i.test(s) ? 'feedback' : /\b(?:past|finished|completed|done|yesterday|last week)\b/i.test(s) ? 'completed' : 'upcoming';
    return intent('list_interviews', { view, person: who, day: s.match(DAY)?.[1] });
  }
  if (/\b(?:jobs?|openings?|vacanc(?:y|ies)|open roles|open positions)\b/i.test(s) && !/\bcandidates?\b|\bwho\b/i.test(s)) return intent('list_jobs', { search: s.match(/\b(?:about|for|in|with|involving|mentioning)\s+(.+)$/i)?.[1] });
  if (/\b(?:find|search|look(?:ing)? for|candidates?|people|anyone|anybody|someone|who (?:knows?|has|can|have|is good))\b/i.test(s)) {
    const q = s.replace(/^(?:find|search(?: for)?|show|list|get|look(?:ing)? for|is there|do we have|are there|give)\s+(?:me\s+)?/i, '').replace(/^(?:all\s+|any\s+|some\s+|the\s+)?(?:candidates?|people|anyone|anybody|someone|who)\b\s*/i, '')
      .replace(/^(?:(?:who|that|with|and|is|are|knows?|has|have|can|good at|good|at|uses?|worked (?:with|on)|work(?:s)? (?:with|on)|experience (?:with|in|of)|experienced (?:with|in)|strong|skilled|in|do)\s+)+/i, '');
    return intent('find_candidates', { query: q || s });
  }
  if ((m = s.match(/^(?:tell me (?:more )?about|summari[sz]e|who is|who's|give me (?:a )?summary of|show(?: me)?|open|what do we know about|how is|how's)\s+(.+?)(?:\s+doing|\s+profile)?$/i))) return intent('candidate_summary', { candidate: noThe(m[1]).replace(/['’]s$/i, '') });
  return intent('none');
}

/** "the failed invitation task about Rohan" -> "failed invitation Rohan" */
const aboutTask = (s = '') => tidy(s.replace(/\b(?:the|that|this|my|task|tasks|about|for|of|on|regarding|one|it)\b/gi, ' '));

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
