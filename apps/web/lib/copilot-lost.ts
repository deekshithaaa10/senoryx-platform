// What the Copilot panel shows when an answer was lost on the way (spec S6, EC-12). The change may have been made, so the
// panel looks up what was saved instead of saying that it failed, which would make people ask twice.

/** One request, the way GET /copilot/history gives it. */
export interface Saved { id: string; message: string; text: string | null; status: string; link?: string; options?: { label: string; message: string }[] }
export interface Sought {
  /** The request that was waiting for a yes, if there was one. */
  id?: string;
  /** What was typed. Left out when a button was pressed. */
  message?: string;
  /** Every request the panel already showed. */
  known: string[];
}
export type Found = Omit<Saved, 'id' | 'message' | 'text'> & { id?: string; text: string };

export const CHECKING = 'The connection was lost before the answer came. Checking what happened…';
const UNKNOWN = 'The connection was lost, so I do not know whether this was done. Check it before you ask again.';
/** The pauses before each try: 15 seconds in all. A try that takes longer than LIMIT is given up, and the time a try took is not waited for again. */
const PAUSES = [1000, 2000, 3000, 4000, 5000], LIMIT = 2000;
const pauseFor = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

// What the server takes for an answer to the request above, in the same words as copilot-agent-service.ts.
const YES = /^(?:yes|yep|yeah|sure|ok|okay|confirm|confirmed|do it|go ahead|please do|yes,? (?:please|do it|go ahead|confirm|thanks))[.! ]*$/i;
const NO = /^(?:no|nope|stop|don'?t|do not|never ?mind|forget it|leave it|no,? (?:thanks|thank you|leave it|don'?t|stop|never ?mind))[.! ]*$/i;
const answers = (message: string) => YES.test(message.trim()) || NO.test(message.trim()) || /^cancel(?: (?:that|it|this))?[.! ]*$/i.test(message.trim());

/** Whether the change may have been made although no answer came. HTTP 409 means that somebody, perhaps this very click, answered already. */
export function wasLost(e: unknown) {
  const { status, code } = e as { status?: number; code?: string };
  return !status || (status === 409 && code !== 'INC_AI_005') || (status >= 500 && code !== 'INC_AI_001');
}

/** Loads the chat until it says what became of the request. The status is `unknown` when it never does. */
export async function whatHappened(sought: Sought, load: () => Promise<{ actions: Saved[] }>, wait = pauseFor): Promise<Found> {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const { id, message, known } = sought, answered = !message || answers(message);
  let waiting: Saved | undefined, spent = 0;
  for (const pause of PAUSES) {
    await wait(pause - spent);
    const from = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), LIMIT); });
    const actions = await Promise.race([load().then((h) => h.actions, () => null), late]);
    clearTimeout(timer);
    spent = Math.round((Date.now() - from) / 500) * 500; waiting = undefined;
    if (!actions) continue;
    const own = message && actions.findLast((a) => !known.includes(a.id) && same(a.message, message));
    if (own) return { ...own, text: own.text ?? '' };
    // Only an answer changes the request that was waiting. Anything else that was typed is saved as a request of its own.
    const before = actions.find((a) => a.id === id);
    if (before?.status === 'needs_confirmation') { waiting = before; if (!message) break; }
    else if (before && answered && before.status !== 'running') return { ...before, text: before.text ?? '' };
  }
  return waiting ? { ...waiting, text: waiting.text ?? '' } : { status: 'unknown', text: UNKNOWN };
}

/** The last request that asked for a yes, also when it is too old by now: the server still takes a typed yes for an answer to it. */
export const openLine = (lines: { id: string; status?: string }[]) => lines.findLast((l) => l.status === 'needs_confirmation' || l.status === 'expired')?.id;

/** The line below a typed message whose answer was lost. `open` is the request that was waiting for a yes. Its own line stays where it is. */
export function lineAfter(found: Found, open?: string): Found {
  if (!open || found.id !== open) return found;
  const { id: _, ...line } = found;
  if (found.status === 'needs_confirmation') return { status: 'not_done', text: 'That did not reach the server. The request above still waits for your answer.' };
  return found.status === 'expired' ? { status: 'not_done', text: 'You asked for this more than 15 minutes ago, so nothing was done. Please ask again.' } : line;
}
