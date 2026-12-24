import type { Reply } from './copilot-finding.ts';
import { firstName, saysNothing } from './copilot-reading.ts';
import { apart, slips } from './spoken-time.ts';

// What Copilot says when nothing has to be looked up: small talk, other topics, and messages that nobody could read
// (S6 BR-21 and BR-22). These are fixed sentences. The AI model only says which kind of message it is.

type Kind = 'greeting' | 'thanks' | 'goodbye' | 'who' | 'website' | 'date';
const SAYINGS: [RegExp, Kind][] = [
  [/^(?:(?:hi+|hello+|hey+|hiya|namaste|namaskar|greetings|good (?:morning|afternoon|evening|day))[\s,!.]*)+(?:there|copilot|team|all|everyone)?[\s!.]*(?:how are you(?: doing)?(?: today)?)?[\s!.?]*$/i, 'greeting'],
  [/^how are you(?: doing)?(?: today)?[\s!.?]*$/i, 'greeting'],
  [/^(?:ok(?:ay)?[\s,]+)?(?:thanks?(?: you)?|thank u|thx|ty|many thanks|great|perfect|awesome|nice|cool|good job|well done)(?:[\s,]+(?:a lot|so much|very much|copilot|thanks?(?: you)?|for (?:the|your) help))*[\s!.]*$/i, 'thanks'],
  [/^(?:bye+|good ?bye|see (?:you|ya)(?: (?:later|soon|tomorrow))?|good ?night)(?:[\s,]+copilot)?[\s!.]*$/i, 'goodbye'],
  [/^(?:who|what) are you[\s?.!]*$|^are you (?:a |an )?(?:bot|robot|ai|human|real person|chatgpt|gemini)[\s?.!]*$/i, 'who'],
  [/^what(?: is|'s) (?:this(?: (?:website|site|app|page|platform|tool))?|senoryx)[\s?.!]*$/i, 'website'],
  [/^(?:(?:what|which)(?: is|['’]s)? |tell me )(?:the |today['’]s )?(?:date|day)(?: (?:is )?(?:it|today|now))*(?: today)?[\s?.!]*$/i, 'date'],
];
/** Small talk and nothing else. A greeting in front of a request is not caught here, because then the request counts. */
export const readSmallTalk = (message: string): Kind | undefined => SAYINGS.find(([re]) => re.test(message.trim()))?.[1];

export function smallTalk(kind: string | undefined, name: string, examples: Reply['options'] = [], now = new Date()): Reply {
  switch (kind) {
    case 'date': return { text: `Today is ${new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(now)}.` };
    case 'thanks': return { text: 'You are welcome. Tell me if you need anything else.' };
    case 'goodbye': return { text: `Goodbye, ${firstName(name)}. You can come back to this chat for 12 hours.` };
    case 'who': return { text: 'I am Copilot, the assistant in this website. An AI model works out what you mean. The answers come from the app itself, with your own rights, and nothing is changed or sent without your yes.', options: examples };
    case 'website': return { text: 'This is Senoryx, a website for hiring. It keeps your jobs, candidates, interviews, feedback and tasks in one place, from the first application to the decision.', options: examples };
    default: return { text: `Hello ${firstName(name)}. Ask me about your work here, or tell me what to do.`, options: examples };
  }
}

/** Requests that share a word with what was typed, also with a typing mistake, and then the usual ones. */
export function nearest(message: string, examples: NonNullable<Reply['options']>) {
  const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !saysNothing(w)), said = words(message);
  const near = (m: string) => words(m).filter((w) => said.some((s) => s.startsWith(w.slice(0, 5)) || apart(s, w) <= slips(w))).length;
  return examples.map((x, i) => ({ x, i, n: near(x.message) })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, 3).map(({ x }) => x);
}

const PAGES: [RegExp, string][] = [[/\binterviews?\b/i, '/interviews'], [/\b(?:reports?|scores?|numbers)\b/i, '/reports'], [/\bjobs?|openings?|vacanc/i, '/jobs'], [/\bcandidates?|applicants?|people|resumes?\b/i, '/candidates'], [/\btasks?|queue\b/i, '/queue']];
/** The answer to a message that fits no action (BR-21). `about` comes from the AI model. */
export function noAction(about: string | undefined, message: string, hiring: boolean, examples: NonNullable<Reply['options']>): Reply {
  if (about === 'other_topic') return { text: 'I can only help with this website and your hiring work in it. Here are some things you can ask me.', options: examples.slice(0, 3) };
  if (about === 'hiring') {
    const page = PAGES.find(([re, path]) => re.test(message) && (hiring || path === '/interviews'))?.[1];
    return { text: `I cannot look that up yet.${page ? ' You may find it on this page.' : ''} Here are some things you can ask me.`, ...(page && { link: page }), options: nearest(message, examples) };
  }
  return { text: 'I did not understand that. I can only help with this website and your work in it. Here are some things you can ask me.', options: nearest(message, examples) };
}
