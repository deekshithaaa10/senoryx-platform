'use client';
import { ArrowUp, Loader2, Mic, Sparkles, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { mutate } from 'swr';
import { api, ApiError, post } from '@/lib/api';
import { CHECKING, lineAfter, openLine, wasLost, whatHappened, type Saved, type Sought } from '@/lib/copilot-lost';
import { Button, useToast } from './ui';

interface Option { label: string; message: string }
interface Line { id: string; from: 'me' | 'copilot'; text: string; status?: string; items?: { title: string; detail?: string; link?: string }[]; options?: Option[]; link?: string; quote?: string }

const WHERE: Record<string, string> = {
  '/queue': 'Open the work queue', '/candidates': 'Open candidates', '/jobs': 'Open jobs', '/interviews': 'Open interviews', '/alerts': 'Open alerts', '/availability': 'Open my availability', '/overview': 'Open the overview',
  '/settings': 'Open settings and team', '/profile': 'Open your profile', '/question-bank': 'Open the question bank', '/activity': 'Open activity history', '/onboarding': 'Open approval', '/earnings': 'Open earnings',
};
const where = (href: string) => WHERE[href] ?? (href.startsWith('/jobs/') ? 'Open the job' : href.startsWith('/interviews/') ? 'Open the interview' : href.startsWith('/reports') ? 'Open reports' : href.startsWith('/candidates/') ? 'Open the candidate' : 'Open the page');

/** A panel beside the page, so you can keep working while it is open. */
export function Copilot({ onClose }: { onClose: () => void }) {
  const [lines, setLines] = useState<Line[]>([]), [examples, setExamples] = useState<Option[]>([]), [session, setSession] = useState<string>();
  const [text, setText] = useState(''), [spoken, setSpoken] = useState(false), [busy, setBusy] = useState(true);
  const box = useRef<HTMLTextAreaElement>(null), end = useRef<HTMLDivElement>(null), toast = useToast();
  /** Requests that the server is known to have, also when they have no line of their own here. */
  const seen = useRef(new Set<string>());

  useEffect(() => {
    let gone = false;
    api('/copilot/history').then((h) => {
      if (gone) return;
      setSession(h.session_id ?? undefined); setExamples(h.examples);
      setLines(h.actions.flatMap((a: any): Line[] => [{ id: `${a.id}-me`, from: 'me', text: a.message }, { id: a.id, from: 'copilot', text: a.text ?? '', status: a.status, options: a.options, link: a.link }]));
    }, () => {}).finally(() => { if (!gone) { setBusy(false); box.current?.focus(); } });
    return () => { gone = true; };
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [lines, busy]);

  const add = (l: Line) => setLines((all) => [...all, l]);
  const failed = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
  /** The page behind the panel shows the change straight away. */
  const refresh = () => mutate((k) => typeof k === 'string');

  /** On a phone the panel covers the page, so it steps aside when a link is opened. */
  const follow = () => { if (innerWidth < 640) onClose(); };

  const change = (id: string, to: Partial<Line>) => setLines((all) => all.map((l) => (l.id === id ? { ...l, ...to } : l)));
  /** No answer came, so the saved chat says what became of the request (EC-12). */
  async function lookUp(sought: Omit<Sought, 'known'>) {
    let chat: { session_id?: string | null; actions: Saved[] } | undefined;
    const found = await whatHappened({ ...sought, known: [...seen.current, ...lines.map((l) => l.id)] }, async () => (chat = await api('/copilot/history'))!);
    const saved = new Map(chat?.actions.map((x) => [x.id, x.status]));
    for (const id of saved.keys()) seen.current.add(id);
    // A request that was answered or replaced in the meantime has no buttons any more.
    setLines((all) => all.map((l) => (l.status === 'needs_confirmation' && (saved.get(l.id) ?? l.status) !== l.status ? { ...l, status: saved.get(l.id) === 'expired' ? 'expired' : 'answered' } : l)));
    if (found.status !== 'unknown') setSession(chat?.session_id ?? undefined);
    refresh();
    return found;
  }

  async function say(message: string, channel: 'chat' | 'voice' = 'chat') {
    if (busy || !message.trim()) return;
    setText(''); setSpoken(false); setBusy(true);
    add({ id: crypto.randomUUID(), from: 'me', text: message.trim() });
    try {
      const r = await post('/copilot/execute', { message, session_id: session, channel });
      setSession(r.session_id);
      // A typed yes, no or correction settles the question above, so its buttons go away.
      setLines((all) => [...all.map((l) => (l.id === r.closes ? { ...l, status: 'answered' } : l)), { ...r, id: r.closes === r.action_id ? crypto.randomUUID() : r.action_id, from: 'copilot' }]);
      refresh();
    } catch (e) {
      const id = (e as ApiError).details?.action_id ?? crypto.randomUUID(), open = openLine(lines);
      if (!wasLost(e)) add({ id, from: 'copilot', text: failed(e), status: 'failed' });
      else {
        add({ id, from: 'copilot', text: CHECKING, status: 'checking' });
        const line = lineAfter(await lookUp({ id: open, message }), open);
        change(id, { ...line, id: line.id ?? id });
      }
    }
    setBusy(false); box.current?.focus();
  }
  async function answer(line: Line, yes: boolean) {
    setBusy(true);
    try { const r = await post(`/copilot/actions/${line.id}/${yes ? 'confirm' : 'cancel'}`); change(line.id, { text: r.text, status: r.status, link: r.link, options: r.options, quote: undefined }); refresh(); }
    catch (e) {
      if (!wasLost(e)) change(line.id, { text: failed(e), status: 'failed', quote: undefined });
      else {
        change(line.id, { text: CHECKING, status: 'checking', quote: undefined });
        const found = await lookUp({ id: line.id });
        if (found.status === 'needs_confirmation') { change(line.id, line); toast('Your answer did not reach the server. Please try again.', 'bad'); }
        else change(line.id, { text: found.text, status: found.status, link: found.link ?? line.link });
      }
    }
    setBusy(false); box.current?.focus();
  }

  return (
    <aside aria-label="Copilot" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} className="fixed inset-y-0 right-0 z-30 flex w-full flex-col border-l border-line2 bg-panel shadow-[var(--pop)] sm:w-[420px]">
      <div className="flex h-[60px] shrink-0 items-center justify-between border-b px-5"><h2 className="flex items-center gap-2"><Sparkles size={17} className="text-cyan" />Copilot</h2><button className="btn btn-ghost btn-icon -mr-2" aria-label="Close Copilot" onClick={onClose}><X size={18} /></button></div>

      <div role="log" aria-live="polite" className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
        {!lines.length && !busy && <div><h3>What do you need?</h3><p className="mt-1 text-muted">Ask in your own words. Copilot can do what your own account can do, and asks before it writes to anyone, books anything or changes where someone stands.</p><Options list={examples} onPick={say} busy={busy} /></div>}
        {lines.map((l, i) => l.from === 'me'
          ? <p key={l.id} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-xl bg-panel2 px-3.5 py-2">{l.text}</p>
          : <div key={l.id} className="space-y-2.5">
              <p className={`whitespace-pre-wrap break-words ${l.status === 'failed' || l.status === 'rejected_rbac' ? 'text-bad' : ''}`}>{l.text}</p>
              {l.quote && <blockquote className="prose-text rounded-lg border bg-panel2 px-3.5 py-2.5">{l.quote}</blockquote>}
              {Boolean(l.items?.length) && <ul className="divide-y rounded-xl border">{l.items!.map((x, n) => { const body = <><span className="block font-medium">{x.title}</span>{x.detail && <span className="block text-[.84rem] text-dim">{x.detail}</span>}</>; return <li key={n}>{x.link ? <Link href={x.link} onClick={follow} className="block px-3.5 py-2.5 hover:bg-panel2">{body}</Link> : <div className="px-3.5 py-2.5">{body}</div>}</li>; })}</ul>}
              {l.status === 'needs_confirmation' && <div className="flex gap-2"><Button kind="primary" size="sm" disabled={busy} onClick={() => answer(l, true)}>Yes, do it</Button><Button size="sm" disabled={busy} onClick={() => answer(l, false)}>No, leave it</Button></div>}
              {l.status === 'expired' && <p className="text-[.84rem] text-dim">Not answered in time, so nothing was done.</p>}
              {l.options && i === lines.length - 1 && <Options list={l.options} onPick={say} busy={busy} />}
              {l.link && l.status !== 'needs_confirmation' && <Link href={l.link} onClick={follow} className="inline-block text-[.88rem] font-medium text-link">{where(l.link)}</Link>}
            </div>)}
        {busy && <Loader2 size={18} className="animate-spin text-dim" aria-label="Working" />}
        <div ref={end} />
      </div>

      <form className="shrink-0 border-t p-4" onSubmit={(e) => { e.preventDefault(); say(text, spoken ? 'voice' : 'chat'); }}>
        <div className="flex items-end gap-2">
          <textarea ref={box} rows={2} aria-label="Ask Copilot" maxLength={4000} className="input min-w-0 flex-1 !resize-none" placeholder={examples[0]?.label ?? 'Ask in your own words'} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); say(text, spoken ? 'voice' : 'chat'); } }} />
          <Speak onText={(t) => { setText(t); setSpoken(true); box.current?.focus(); }} />
          <Button kind="primary" size="icon" type="submit" aria-label="Send" disabled={busy || !text.trim()}><ArrowUp size={17} /></Button>
        </div>
      </form>
    </aside>
  );
}

const Options = ({ list, onPick, busy }: { list: Option[]; onPick: (m: string) => void; busy: boolean }) => (
  <div className="mt-3 flex flex-wrap gap-2">{list.map((o) => <Button key={o.message} size="sm" className="!h-auto !whitespace-normal py-1.5 text-left" disabled={busy} onClick={() => onPick(o.message)}>{o.label}</Button>)}</div>
);

/**
 * Speaking instead of typing. Speech is turned into text by the browser on this computer, so no recording is sent anywhere.
 * Browsers that can only do it on their own servers do not get the button. The words land in the box to check before sending.
 */
function Speak({ onText }: { onText: (t: string) => void }) {
  const [can, setCan] = useState(false), [on, setOn] = useState(false), live = useRef<any>(null), say = useToast();
  const lang = 'en-IN', here = { langs: [lang], processLocally: true };
  const engine = () => (window as any).SpeechRecognition;
  useEffect(() => {
    engine()?.available?.(here).then((s: string) => setCan(s !== 'unavailable'), () => {});
    return () => live.current?.abort();
  }, []);
  if (!can) return null;
  const start = async () => {
    setOn(true);
    try {
      if (await engine().available(here) !== 'available') { say('Getting speech ready on this computer. This happens once.'); if (!(await engine().install(here))) throw new Error('not installed'); }
      const r = new (engine())(); live.current = r;
      Object.assign(r, { lang, processLocally: true, interimResults: true });
      r.onresult = (e: any) => onText([...e.results].map((x: any) => x[0].transcript).join(' ').trim());
      r.onerror = (e: any) => { if (!['aborted', 'no-speech'].includes(e.error)) say(e.error === 'not-allowed' ? 'Allow the microphone in your browser to speak to Copilot.' : 'That could not be heard. Try again, or type it.', 'bad'); };
      r.onend = () => setOn(false);
      r.start();
    } catch { setOn(false); say('Speech is not available on this computer. Please type instead.', 'bad'); }
  };
  return <button type="button" className={`btn btn-icon ${on ? '!border-transparent !bg-green !text-[#07140a]' : ''}`} aria-label={on ? 'Stop listening' : 'Speak'} aria-pressed={on} title={on ? 'Stop listening' : 'Speak'} onClick={() => (on ? live.current?.stop() : start())}><Mic size={17} /></button>;
}
