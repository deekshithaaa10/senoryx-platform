'use client';
import { AlertTriangle, CheckCircle2, ChevronLeft, Loader2, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  cloneElement, createContext, Fragment, useCallback, useContext, useEffect, useId, useRef, useState,
  type ButtonHTMLAttributes, type FormEvent, type ReactElement, type ReactNode,
} from 'react';
import type { SWRResponse } from 'swr';
import { ApiError, useApi } from '@/lib/api';
import { ago, initials, label, tone, type Tone } from '@/lib/format';

// ---- Toasts --------------------------------------------------------------------
type Say = (text: string, kind?: 'ok' | 'bad') => void;
const ToastCtx = createContext<Say>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<{ id: number; text: string; kind: 'ok' | 'bad' }[]>([]);
  const say = useCallback<Say>((text, kind = 'ok') => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-2), { id, text, kind }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'bad' ? 8000 : 4000);
  }, []);
  // Shown in the top layer so a message is never hidden behind an open window.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = ref.current; if (!el) return; if (el.matches(':popover-open')) el.hidePopover(); if (list.length) el.showPopover(); }, [list]);
  return (
    <ToastCtx.Provider value={say}>
      {children}
      <div ref={ref} popover="manual" role="status" aria-live="polite" className="fixed inset-auto bottom-5 left-1/2 m-0 w-[min(440px,calc(100vw-24px))] -translate-x-1/2 bg-transparent p-0 text-fg">
        {list.map((t) => (
          <div key={t.id} className="mt-2 flex items-start gap-2.5 rounded-xl border border-line2 bg-panel px-4 py-3 text-[.9rem] shadow-[var(--pop)]">
            {t.kind === 'ok' ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-ok" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0 text-bad" />}
            <span className="flex-1">{t.text}</span>
            <button aria-label="Dismiss" className="text-dim hover:text-fg" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))}><X size={16} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Runs something that can fail: shows a busy state, then says what happened. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const say = useToast();
  const run = useCallback(async <T,>(fn: () => Promise<T>, done?: string | ((r: T) => string | void)): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      const text = typeof done === 'function' ? done(r) : done;
      if (text) say(text);
      return r;
    } catch (e) {
      say(e instanceof ApiError ? e.message : 'Something went wrong. Try again.', 'bad');
      if (!(e instanceof ApiError)) console.error(e);
    } finally { setBusy(false); }
  }, [say]);
  return { busy, run };
}

// ---- Basics ----------------------------------------------------------------------
export function Button({ kind, size, busy, className = '', children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'ghost' | 'danger'; size?: 'sm' | 'icon'; busy?: boolean }) {
  return (
    <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={`btn ${kind ? `btn-${kind}` : ''} ${size ? `btn-${size}` : ''} ${className}`}>
      {busy && <Loader2 size={15} className="animate-spin" />}{children}
    </button>
  );
}
export const Badge = ({ t, children }: { t?: Tone; children: ReactNode }) => <span className={`badge ${t ? `t-${t}` : ''}`}>{children}</span>;
export const Status = ({ v }: { v?: string | null }) => (v ? <Badge t={tone(v)}>{label(v)}</Badge> : null);
export const Avatar = ({ name, size = 34 }: { name: string; size?: number }) => (
  <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-panel2 font-semibold text-cyan" style={{ width: size, height: size, fontSize: size * 0.36 }}>{initials(name)}</span>
);

export function Field({ label: text, hint, children, className = '' }: { label: string; hint?: ReactNode; children: ReactElement<any>; className?: string }) {
  const id = useId();
  return (
    <div className={className}>
      <label className="label" htmlFor={id}>{text}</label>
      {cloneElement(children, { id, 'aria-describedby': hint ? `${id}-h` : undefined })}
      {hint && <p id={`${id}-h`} className="mt-1 text-[.8rem] text-dim">{hint}</p>}
    </div>
  );
}
export function Check({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-[.9rem]">
      <input type="checkbox" className="mt-1 size-4 shrink-0 accent-[#3f9d22]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}
export function Switch({ on, onChange, label: text, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={text} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-60 ${on ? 'border-transparent bg-green' : 'border-line2 bg-panel2'}`}>
      <span className={`absolute top-[3px] size-4 rounded-full transition-all ${on ? 'left-[23px] bg-[#07140a]' : 'left-[3px] bg-[var(--dim)]'}`} />
    </button>
  );
}

/** Comma or Enter adds a skill; Backspace removes the last one. */
export function Tags({ value, onChange, placeholder, id }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; id?: string }) {
  const [text, setText] = useState('');
  const add = (s: string) => { const items = s.split(',').map((x) => x.trim()).filter((x) => x && !value.some((v) => v.toLowerCase() === x.toLowerCase())); if (items.length) onChange([...value, ...items]); setText(''); };
  return (
    <div className="input flex flex-wrap items-center gap-1.5 focus-within:outline-2 focus-within:outline-link">
      {value.map((v) => (
        <span key={v} className="badge t-info">{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}><X size={13} /></button></span>
      ))}
      <input id={id} className="min-w-28 flex-1 bg-transparent outline-none placeholder:text-dim" value={text} placeholder={value.length ? '' : placeholder} onBlur={() => text && add(text)}
        onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(text); } if (e.key === 'Backspace' && !text) onChange(value.slice(0, -1)); }} />
    </div>
  );
}

// ---- Windows ------------------------------------------------------------------------
export function Modal({ title, onClose, children, footer, wide, onSubmit }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; onSubmit?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  const inner = (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      {footer && <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3.5">{footer}</div>}
    </>
  );
  return (
    <dialog ref={ref} className={`modal ${wide ? 'wide' : ''}`} aria-label={title} onCancel={(e) => { e.preventDefault(); close.current(); }}>
      <div className="flex items-center justify-between border-b px-5 py-3.5"><h2>{title}</h2><button type="button" aria-label="Close" className="btn btn-ghost btn-icon -mr-2" onClick={onClose}><X size={18} /></button></div>
      {onSubmit ? <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>{inner}</form> : inner}
    </dialog>
  );
}
export function Confirm({ title, text, action, danger, onYes, onClose, busy }: { title: string; text: ReactNode; action: string; danger?: boolean; onYes: () => void; onClose: () => void; busy?: boolean }) {
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Keep as it is</Button><Button kind={danger ? 'danger' : 'primary'} busy={busy} onClick={onYes}>{action}</Button></>}>
      <div className="text-muted">{text}</div>
    </Modal>
  );
}

// ---- Page pieces --------------------------------------------------------------------------
export function PageHead({ title, sub, back, children }: { title: ReactNode; sub?: ReactNode; back?: [string, string]; children?: ReactNode }) {
  useEffect(() => { if (typeof title === 'string') document.title = `${title} · Senoryx Hiring`; }, [title]);
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {back && <Link href={back[0]} className="mb-1.5 inline-flex items-center gap-1 text-[.86rem] font-medium text-muted hover:text-fg"><ChevronLeft size={15} />{back[1]}</Link>}
        <h1 className="break-words">{title}</h1>
        {sub && <div className="mt-1 text-muted">{sub}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
export function Card({ title, sub, action, children, flush, className = '' }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children?: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {title && (
        <div className={`flex flex-wrap items-center justify-between gap-3 px-5 pt-4 ${flush ? 'pb-3' : ''}`}>
          <div><h2>{title}</h2>{sub && <p className="text-[.86rem] text-muted">{sub}</p>}</div>{action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div className={flush ? `overflow-x-auto ${title ? 'border-t' : ''}` : 'px-5 py-4'}>{children}</div>
    </section>
  );
}
export function Metric({ label: text, value, note, href, bad }: { label: string; value: ReactNode; note?: ReactNode; href?: string; bad?: boolean }) {
  const inner = <><div className="text-[.86rem] text-muted">{text}</div><div className="num mt-1 text-[1.75rem] font-[640] leading-tight tracking-tight">{value}</div>{note && <div className={`mt-0.5 text-[.82rem] ${bad ? 'text-bad' : 'text-dim'}`}>{note}</div>}</>;
  return href ? <Link href={href} className="card block px-5 py-4 transition-colors hover:border-line2">{inner}</Link> : <div className="card px-5 py-4">{inner}</div>;
}
export const Metrics = ({ children }: { children: ReactNode }) => <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(0,1fr))]">{children}</div>;
export const Empty = ({ title, text, children }: { title: string; text?: ReactNode; children?: ReactNode }) => (
  <div className="px-5 py-10 text-center"><h3>{title}</h3>{text && <p className="mx-auto mt-1 max-w-md text-muted">{text}</p>}{children && <div className="mt-4 flex justify-center gap-2">{children}</div>}</div>
);
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string, number?][]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="mb-4 flex overflow-x-auto border-b">
      {tabs.map(([k, text, n]) => <button key={k} role="tab" aria-selected={k === value} className="tab" onClick={() => onChange(k)}>{text}{n ? <span className="num ml-1.5 text-dim">{n}</span> : null}</button>)}
    </div>
  );
}
/** Keeps a choice (open tab, filter, open window) in the address, so reload, links and Back work. */
export function useParam(key: string, first = ''): [string, (v: string) => void] {
  const params = useSearchParams();
  return [params.get(key) ?? first, (v) => { const u = new URL(location.href); if (v && v !== first) u.searchParams.set(key, v); else u.searchParams.delete(key); history.replaceState(null, '', u); }];
}
export const useTab = (first: string) => useParam('tab', first);

/** A search box that waits for a pause in typing. */
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [text, setText] = useState(value), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return (
    <div className="relative min-w-52 flex-1 sm:max-w-sm"><Search size={16} className="pointer-events-none absolute left-3 top-3 text-dim" />
      <input type="search" aria-label={placeholder} className="input !pl-9" placeholder={placeholder} value={text} onChange={(e) => { const v = e.target.value; setText(v); clearTimeout(timer.current); timer.current = setTimeout(() => onChange(v.trim()), 250); }} /></div>
  );
}
export const Filters = ({ children }: { children: ReactNode }) => <div className="mb-4 flex flex-wrap items-center gap-2.5">{children}</div>;
export function Pick({ label: text, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return <select aria-label={text} className="input !w-auto max-w-60" value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
}
export const Facts = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-[.92rem]">{rows.filter(([, v]) => v != null && v !== '' && v !== false).map(([k, v]) => <Fragment key={k}><dt className="text-dim">{k}</dt><dd className="min-w-0 break-words">{v}</dd></Fragment>)}</dl>
);

/** Loading, error and loaded states in one place. */
export function Load<T>({ from, children, rows = 4 }: { from: SWRResponse<T, ApiError>; children: (d: T) => ReactNode; rows?: number }) {
  if (from.data !== undefined) return <>{children(from.data)}</>;
  if (from.error) return <div className="card"><Empty title={from.error.status === 404 || from.error.status === 410 ? from.error.message : 'This could not be loaded'} text={from.error.status === 404 || from.error.status === 410 ? undefined : from.error.message}>{from.error.status !== 404 && <Button onClick={() => from.mutate()}>Try again</Button>}</Empty></div>;
  return <div className="card space-y-3 p-5" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton h-9" style={{ width: `${100 - i * 9}%` }} />)}</div>;
}

/** A table row that opens a page. The first link inside keeps it usable from the keyboard. */
export function RowLink({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  return <tr data-link onClick={(e) => { if (!(e.target as HTMLElement).closest('a,button,select,input')) router.push(href); }}>{children}</tr>;
}

export function Timeline({ path }: { path: string }) {
  const data = useApi<any[]>(path);
  const [all, setAll] = useState(false);
  return (
    <Card title="Activity" sub="Everything that has happened, newest first.">
      {!data.data ? <div className="skeleton h-16" /> : !data.data.length ? <p className="text-muted">Nothing yet.</p> : <ActivityList rows={all ? data.data : data.data.slice(0, 8)} />}
      {!all && (data.data?.length ?? 0) > 8 && <Button size="sm" className="mt-3" onClick={() => setAll(true)}>Show all {data.data!.length}</Button>}
    </Card>
  );
}
export const ActivityList = ({ rows }: { rows: any[] }) => (
  <ol className="relative ml-1.5 border-l">
    {rows.map((r) => (
      <li key={r.id} className="relative pb-4 pl-5 last:pb-0">
        <span aria-hidden className="absolute -left-[5px] top-[7px] size-[9px] rounded-full border-2 border-[var(--panel)] bg-[var(--cyan)]" />
        <div>{r.summary_text}</div>
        <div className="text-[.82rem] text-dim">{r.actor_name}{r.actor_role !== 'Automation' && ` · ${r.actor_role}`} · {ago(r.created_at)}</div>
      </li>
    ))}
  </ol>
);

export function Score({ v, of = 75 }: { v: number | null | undefined; of?: number }) {
  if (v == null) return <span className="text-dim">No score</span>;
  return <Badge t={v >= of ? 'ok' : v >= of - 20 ? 'warn' : 'bad'}><span className="num">{Math.round(v)}</span></Badge>;
}
export const Skills = ({ list, max = 99 }: { list?: string[]; max?: number }) => (
  <span className="flex flex-wrap gap-1.5">{(list ?? []).slice(0, max).map((s) => <span key={s} className="badge">{s}</span>)}{(list?.length ?? 0) > max && <span className="badge">+{list!.length - max}</span>}</span>
);
