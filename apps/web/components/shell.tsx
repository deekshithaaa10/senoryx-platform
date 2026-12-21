'use client';
import {
  Activity, BadgeCheck, BarChart3, Bell, BookOpen, Briefcase, Building2, CalendarClock, CreditCard, IndianRupee, LayoutDashboard, ListChecks, LogOut, Menu, Search, Settings, Sparkles, Users, Video, X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { post, useApi } from '@/lib/api';
import { label } from '@/lib/format';
import { Copilot } from './copilot';
import { Logo, ThemePicker } from './theme';
import { Avatar, Load, useAction } from './ui';

export interface Me { id: string; full_name: string; email: string; phone_e164: string | null; role: string; role_label: string; tenant_id: string | null; organization: string; local: boolean; workspaces: { tenant_id: string; role: string; role_label: string; organization: string }[] }
const MeCtx = createContext<Me>(null as any);
export const useMe = () => useContext(MeCtx);

type Item = [string, string, typeof Bell];
const HIRING: Item[] = [['/overview', 'Overview', LayoutDashboard], ['/jobs', 'Jobs', Briefcase], ['/candidates', 'Candidates', Users], ['/interviews', 'Interviews', Video], ['/queue', 'Work queue', ListChecks], ['/reports', 'Reports', BarChart3], ['/question-bank', 'Question bank', BookOpen]];
const NAV: Record<string, Item[]> = {
  org_admin: [...HIRING, ['/activity', 'Activity history', Activity], ['/settings', 'Settings and team', Settings]],
  recruiter: [...HIRING, ['/activity', 'Activity history', Activity]],
  internal_interviewer: [['/interviews', 'My interviews', Video], ['/availability', 'My availability', CalendarClock], ['/queue', 'Work queue', ListChecks]],
  external_expert: [['/interviews', 'My interviews', Video], ['/availability', 'My availability', CalendarClock], ['/onboarding', 'Approval', BadgeCheck], ['/earnings', 'Earnings', IndianRupee]],
  platform_admin: [['/platform', 'Overview', LayoutDashboard], ['/platform/organizations', 'Organizations', Building2], ['/platform/billing', 'Plans and billing', CreditCard], ['/platform/experts', 'Experts', BadgeCheck]],
  ai_operator: [],
};
export const homeFor = (role: string) => NAV[role]?.[0]?.[0] ?? '/profile';

export function Shell({ children }: { children: ReactNode }) {
  const me = useApi<Me>('/me');
  if (!me.data) return <div className="mx-auto max-w-5xl p-8">{me.error?.status === 401 ? null : <Load from={me}>{() => null}</Load>}</div>;
  return <MeCtx.Provider value={me.data}><Frame me={me.data}>{children}</Frame></MeCtx.Provider>;
}

function Frame({ me, children }: { me: Me; children: ReactNode }) {
  const path = usePathname(), router = useRouter();
  const [open, setOpen] = useState(false), [copilot, setCopilot] = useState(false);
  const { run } = useAction();
  const hiring = ['org_admin', 'recruiter'].includes(me.role);
  const nav = NAV[me.role] ?? [];
  const alerts = useApi<{ unread: number }>(me.tenant_id ? '/alerts' : null, 20_000);
  const current = nav.filter(([h]) => path === h || path.startsWith(`${h}/`)).sort((a, b) => b[0].length - a[0].length)[0]?.[0];
  useEffect(() => setOpen(false), [path]);

  const signOut = () => run(async () => { await post('/auth/logout'); location.assign('/login'); });
  const change = (v: string) => run(async () => { const [tenant_id, role] = v.split('|'); await post('/auth/switch', { tenant_id, role }); location.assign(homeFor(role)); });

  return (
    <div className="min-h-dvh lg:pl-[248px] print:pl-0">
      {open && <div className="fixed inset-0 z-30 bg-black/50 lg:hidden print:hidden" onClick={() => setOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r bg-[var(--side)] transition-transform lg:visible lg:translate-x-0 print:hidden ${open ? '' : 'invisible -translate-x-full'}`}>
        <div className="flex h-[60px] items-center justify-between px-5"><Link href={homeFor(me.role)} aria-label="Senoryx home"><Logo className="h-[22px]" /></Link><button className="btn btn-ghost btn-icon lg:hidden" aria-label="Close menu" onClick={() => setOpen(false)}><X size={18} /></button></div>
        <div className="px-3 pb-3">
          {me.workspaces.length > 1 && me.tenant_id ? (
            <select aria-label="Organization" className="input" value={`${me.tenant_id}|${me.role}`} onChange={(e) => change(e.target.value)}>{me.workspaces.map((w) => <option key={w.tenant_id + w.role} value={`${w.tenant_id}|${w.role}`}>{w.organization} · {w.role_label}</option>)}</select>
          ) : <div className="truncate px-2 text-[.86rem] text-dim">{me.organization}</div>}
        </div>
        <nav aria-label="Main" className="flex-1 space-y-0.5 overflow-y-auto px-3">
          {nav.map(([href, text, Icon]) => <Link key={href} href={href} className="nav" aria-current={current === href ? 'page' : undefined}><Icon size={18} strokeWidth={1.8} />{text}</Link>)}
        </nav>
        <div className="space-y-3 border-t p-3">
          <div className="px-2"><ThemePicker /></div>
          <div className="flex items-center gap-2.5 rounded-[10px] px-2 py-1">
            <Avatar name={me.full_name} />
            <Link href="/profile" className="min-w-0 flex-1"><div className="truncate text-[.9rem] font-semibold">{me.full_name}</div><div className="truncate text-[.8rem] text-dim">{me.role_label}</div></Link>
            <button className="btn btn-ghost btn-icon" aria-label="Sign out" title="Sign out" onClick={signOut}><LogOut size={17} /></button>
          </div>
        </div>
      </aside>

      <header className="sticky top-0 z-20 flex h-[60px] items-center gap-3 border-b bg-[color-mix(in_srgb,var(--bg)_88%,transparent)] px-4 backdrop-blur sm:px-7 print:hidden">
        <button className="btn btn-ghost btn-icon lg:hidden" aria-label="Open menu" onClick={() => setOpen(true)}><Menu size={20} /></button>
        <div className="flex-1">{hiring && <CommandBar go={(h) => router.push(h)} nav={nav} />}</div>
        {me.tenant_id && <button className="btn btn-ghost" aria-label="Copilot" aria-expanded={copilot} onClick={() => setCopilot(!copilot)}><Sparkles size={18} strokeWidth={1.8} /><span className="hidden sm:inline">Copilot</span></button>}
        {me.tenant_id && (
          <Link href="/alerts" className="btn btn-ghost relative" aria-label={`Alerts, ${alerts.data?.unread ?? 0} unread`} aria-current={path === '/alerts' ? 'page' : undefined}>
            <Bell size={19} strokeWidth={1.8} />{Boolean(alerts.data?.unread) && <span className="num absolute right-1 top-0 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-green px-1 text-[.68rem] font-bold text-[#07140a]">{alerts.data!.unread}</span>}
          </Link>
        )}
      </header>
      {copilot && <div className="print:hidden"><Copilot onClose={() => setCopilot(false)} /></div>}
      <main className="mx-auto max-w-[1240px] px-4 pb-16 pt-6 sm:px-7 print:max-w-none print:p-0">{children}</main>
    </div>
  );
}

/** Ctrl+K: find a person, job or interview, or jump to a page. */
function CommandBar({ go, nav }: { go: (h: string) => void; nav: Item[] }) {
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [at, setAt] = useState(0);
  const ref = useRef<HTMLDialogElement>(null);
  const found = useApi<any[]>(open && q.trim().length > 1 ? `/search?q=${encodeURIComponent(q.trim())}` : null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  useEffect(() => { const d = ref.current!; if (open) { setQ(''); setAt(0); if (!d.open) d.showModal(); } else d.close(); }, [open]);
  const low = q.trim().toLowerCase();
  const actions = [['Create a job', '/jobs?new=1'], ['Add a candidate', '/candidates?new=1'], ['Import candidates from a file', '/candidates?import=1'], ['Schedule an interview', '/interviews?new=1'], ['Interviews waiting for feedback', '/interviews?tab=feedback'], ...nav.map(([h, t]) => [`Go to ${t}`, h])]
    .filter(([t]) => !low || low.split(/\s+/).every((w) => t.toLowerCase().includes(w)));
  const items = [
    ...(low.length > 1 ? found.data ?? [] : []).map((r) => ({ key: r.type + r.id, title: r.title, detail: `${label(r.type)} · ${r.detail}`, href: `/${r.type}s/${r.id}` })),
    ...actions.map(([t, h]) => ({ key: h, title: t, detail: '', href: h })),
  ];
  const pick = (i = at) => { if (items[i]) { setOpen(false); go(items[i].href); } };
  return (
    <>
      <button className="flex h-[38px] w-full max-w-[380px] items-center gap-2.5 rounded-[10px] border border-line2 bg-panel px-3 text-[.9rem] text-dim hover:text-fg" onClick={() => setOpen(true)}>
        <Search size={16} /><span className="flex-1 truncate text-left">Search or jump to</span><kbd className="hidden rounded border border-line2 px-1.5 font-mono text-[.64rem] sm:block">Ctrl K</kbd>
      </button>
      <dialog ref={ref} className="modal !mt-[12vh]" aria-label="Search" onClose={() => setOpen(false)} onClick={(e) => { if (e.target === ref.current) setOpen(false); }}>
        <div className="flex items-center gap-3 border-b px-4"><Search size={18} className="text-dim" />
          <input autoFocus className="h-14 flex-1 bg-transparent text-[1rem] outline-none placeholder:text-dim" placeholder="Name, email, job or action" value={q} aria-label="Search" onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(a + 1, items.length - 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(a - 1, 0)); } if (e.key === 'Enter') pick(); }} />
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-2">
          {items.map((r, i) => (
            <li key={r.key}><button ref={(el) => { if (i === at) el?.scrollIntoView({ block: 'nearest' }); }} onMouseMove={() => setAt(i)} onClick={() => pick(i)} className={`flex w-full items-baseline justify-between gap-4 rounded-lg px-3 py-2.5 text-left ${i === at ? 'bg-panel2' : ''}`}><span className="truncate font-medium">{r.title}</span><span className="shrink-0 text-[.82rem] text-dim">{r.detail}</span></button></li>
          ))}
          {!items.length && <li className="px-3 py-6 text-center text-muted">{found.isLoading ? 'Searching' : 'Nothing matches that.'}</li>}
        </ul>
      </dialog>
    </>
  );
}
