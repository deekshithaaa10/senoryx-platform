'use client';
import { Bell, Check as Tick, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { Button, Card, Empty, Load, PageHead, Status, Switch, Tabs, useAction, useTab } from '@/components/ui';
import { patch, post, put, useApi } from '@/lib/api';
import { ago, label } from '@/lib/format';

const HREF: Record<string, string> = { interview: '/interviews/', report: '/reports/', candidate: '/candidates/', job: '/jobs/' };

export default function Alerts() {
  const me = useMe(), hiring = ['org_admin', 'recruiter'].includes(me.role), [tab, setTab] = useTab('inbox'), alerts = useApi('/alerts');
  return (
    <>
      <PageHead title="Alerts" sub={hiring ? 'What needs your attention, and every message sent to candidates.' : 'What needs your attention.'}>{alerts.data?.unread > 0 && tab === 'inbox' && <ReadAll done={() => alerts.mutate()} />}</PageHead>
      {hiring && <Tabs value={tab} onChange={setTab} tabs={[['inbox', 'For you', alerts.data?.unread], ['sent', 'Messages sent'], ['rules', 'What gets sent'], ...(me.local ? [['test', 'Test inbox'] as [string, string]] : [])]} />}
      {tab === 'inbox' && <Inbox alerts={alerts} />}{tab === 'sent' && <Sent />}{tab === 'rules' && <Rules canEdit={me.role === 'org_admin'} />}{tab === 'test' && <TestInbox />}
    </>
  );
}
function ReadAll({ done }: { done: () => void }) { const { busy, run } = useAction(); return <Button busy={busy} onClick={() => run(async () => { await post('/alerts/read-all'); done(); })}><Tick size={16} />Mark all as read</Button>; }

function Inbox({ alerts }: { alerts: any }) {
  const router = useRouter();
  const open = async (a: any) => { if (!a.read_at) { await patch(`/alerts/${a.id}/read`, {}).catch(() => {}); alerts.mutate(); } const to = a.entity_type === 'work_queue' ? '/queue' : HREF[a.entity_type] ? HREF[a.entity_type] + a.entity_id : null; if (to) router.push(to); };
  return <Load from={alerts}>{(d: any) => d.rows.length ? <Card flush><ul className="divide-y">{d.rows.map((a: any) => (
    <li key={a.id}><button className="flex w-full items-start gap-3.5 px-5 py-3.5 text-left hover:bg-panel2" onClick={() => open(a)}>{a.severity === 'info' ? <Bell size={18} className="mt-0.5 shrink-0 text-dim" /> : <TriangleAlert size={18} className="mt-0.5 shrink-0 text-warn" />}<span className="min-w-0 flex-1"><span className={a.read_at ? '' : 'font-semibold'}>{a.title}</span><span className="block text-muted">{a.detail}</span></span><span className="shrink-0 text-[.84rem] text-dim">{ago(a.created_at)}</span>{!a.read_at && <span className="mt-2 size-2 shrink-0 rounded-full bg-[#4fb52f]" aria-label="Unread" />}</button></li>
  ))}</ul></Card> : <div className="card"><Empty title="No alerts" text="You are up to date." /></div>}</Load>;
}

function Sent() {
  const list = useApi<any[]>('/notification-deliveries', 15_000), { busy, run } = useAction();
  return <Load from={list}>{(rows) => rows.length ? <Card flush><table className="table"><thead><tr><th>Message</th><th>To</th><th>By</th><th>When</th><th>Result</th><th></th></tr></thead><tbody>{rows.map((m) => (
    <tr key={m.id}><td className="min-w-56">{m.subject ?? label(m.trigger_event)}<div className="text-[.84rem] text-dim">{label(m.trigger_event)}</div></td><td>{m.recipient_address}</td><td>{label(m.channel)}</td><td className="whitespace-nowrap">{ago(m.created_at)}</td><td><Status v={m.status} />{m.error_detail && <div className="mt-1 text-[.84rem] text-dim">{m.error_detail}</div>}</td><td className="text-right">{['bounced', 'failed'].includes(m.status) && m.trigger_event === 'candidate_invite' && <Button size="sm" busy={busy} onClick={() => run(async () => { await post(`/notification-deliveries/${m.id}/retry`); list.mutate(); }, 'Sent again with a new link.')}>Send again</Button>}</td></tr>
  ))}</tbody></table></Card> : <div className="card"><Empty title="Nothing sent yet" /></div>}</Load>;
}

const WAYS = [['email_enabled', 'Email'], ['sms_enabled', 'SMS'], ['whatsapp_enabled', 'WhatsApp'], ['in_app_enabled', 'In the app']] as const;
const STAFF = ['invite_bounced', 'scheduling_conflict', 'overdue_feedback', 'scorecard_ready'];
function Rules({ canEdit }: { canEdit: boolean }) {
  const list = useApi<any[]>('/notification-rules'), { busy, run } = useAction();
  const on = (r: any, k: string, v: boolean) => run(async () => { await put(`/notification-rules/${r.id}`, { ...Object.fromEntries(WAYS.map(([w]) => [w, r[w]])), fallback_enabled: r.fallback_enabled, [k]: v }); await list.mutate(); });
  return <Load from={list}>{(rows) => { const invite = rows.find((r) => r.trigger_event === 'candidate_invite'); return <div className="space-y-5"><Card flush title="What gets sent" sub={canEdit ? 'Turn each kind of message on or off. WhatsApp only goes to people who agreed to it.' : 'Only an organization admin can change these.'}><table className="table"><thead><tr><th>When</th>{WAYS.map(([, t]) => <th key={t}>{t}</th>)}</tr></thead><tbody>{rows.map((r) => {
    const staff = STAFF.includes(r.trigger_event);
    return <tr key={r.id}><td><b className="font-semibold">{label(r.trigger_event)}</b><div className="text-[.84rem] text-dim">{staff ? 'To your team' : 'To the candidate'}</div></td>{WAYS.map(([k, t]) => <td key={k}>{(staff ? ['email_enabled', 'in_app_enabled'] : ['email_enabled', 'sms_enabled', 'whatsapp_enabled']).includes(k) ? <Switch on={r[k]} disabled={!canEdit || busy} label={`${label(r.trigger_event)} by ${t}`} onChange={(v) => on(r, k, v)} /> : null}</td>)}</tr>;
  })}</tbody></table></Card>
    {invite && <Card><div className="flex items-center justify-between gap-6"><div><h3>If an invitation does not arrive, try another way</h3><p className="text-muted">Senoryx sends a new link by SMS, then by WhatsApp if they agreed to it, even if those are off above. If nothing gets through, it becomes a task in the work queue.</p></div><Switch on={invite.fallback_enabled} disabled={!canEdit || busy} label="Try another way when an invitation does not arrive" onChange={(v) => on(invite, 'fallback_enabled', v)} /></div></Card>}</div>; }}</Load>;
}

/** Only on your own computer: what would have been sent by email, SMS or WhatsApp. */
function TestInbox() {
  const list = useApi<any[]>('/dev/messages', 5_000), [open, setOpen] = useState('');
  const links = (s: string) => s.split(/(https?:\/\/\S+)/).map((p, i) => (p.startsWith('http') ? <a key={i} className="break-all text-link" href={p} target="_blank" rel="noreferrer">{p}</a> : p));
  return <><p className="mb-4 text-muted">No email, SMS or WhatsApp account is connected, so messages land here instead. Open an invitation to see what the candidate sees.</p><Load from={list}>{(rows) => rows.length ? <Card flush><ul className="divide-y">{rows.map((m) => (
    <li key={m.id}><button aria-expanded={open === m.id} className="flex w-full flex-wrap items-baseline justify-between gap-x-4 px-5 py-3 text-left hover:bg-panel2" onClick={() => setOpen(open === m.id ? '' : m.id)}><span className="min-w-0"><b className="font-semibold">{m.subject ?? 'Text message'}</b><span className="block text-[.86rem] text-dim">{label(m.channel)} to {m.recipient}</span></span><span className="text-[.84rem] text-dim">{ago(m.created_at)}</span></button>{open === m.id && <p className="prose-text border-t bg-panel2 px-5 py-4">{links(m.body)}</p>}</li>
  ))}</ul></Card> : <div className="card"><Empty title="No messages yet" /></div>}</Load></>;
}
