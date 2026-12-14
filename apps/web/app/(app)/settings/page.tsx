'use client';
import { Copy, Plus, Trash2, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { mutate } from 'swr';
import { useMe } from '@/components/shell';
import { Avatar, Badge, Button, Card, Check, Confirm, Empty, Facts, Field, Load, Modal, PageHead, Status, Switch, Tabs, useAction, useTab, useToast } from '@/components/ui';
import { api, del, patch, post, put, useApi } from '@/lib/api';
import { ago, date, inr, label, when } from '@/lib/format';

const ROLES: [string, string][] = [['org_admin', 'Organization admin'], ['recruiter', 'Recruiter'], ['internal_interviewer', 'Interviewer'], ['external_expert', 'External expert']];

export default function Settings() {
  const me = useMe(), [tab, setTab] = useTab('team');
  if (me.role !== 'org_admin') return <div className="card"><Empty title="Only an organization admin can open settings" /></div>;
  return (
    <>
      <PageHead title="Settings and team" sub={me.organization} />
      <Tabs value={tab} onChange={setTab} tabs={[['team', 'Team'], ['organization', 'Organization'], ['privacy', 'Privacy'], ['integrations', 'Connect your ATS'], ['billing', 'Plan and billing']]} />
      {tab === 'team' && <Team />}{tab === 'organization' && <Organization />}{tab === 'privacy' && <Privacy />}{tab === 'integrations' && <Integrations />}{tab === 'billing' && <Billing />}
    </>
  );
}

function Team() {
  const me = useMe(), list = useApi<any[]>('/memberships'), [add, setAdd] = useState(false), [off, setOff] = useState<any>(null), { busy, run } = useAction();
  const change = (m: any, body: any, text: string) => run(async () => { try { await patch(`/memberships/${m.id}`, body); } finally { list.mutate(); setOff(null); } }, text);
  return (
    <>
      <Load from={list}>{(rows) => <Card flush title="People" action={<Button kind="primary" size="sm" onClick={() => setAdd(true)}><UserPlus size={16} />Invite someone</Button>}><table className="table"><thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Last signed in</th><th></th></tr></thead><tbody>{rows.map((m) => { const self = m.user_id === me.id; return (
        <tr key={m.id}><td><span className="flex items-center gap-3"><Avatar name={m.full_name} /><span><b className="font-semibold">{m.full_name}</b>{self && <span className="text-dim"> (you)</span>}<span className="block text-[.84rem] text-dim">{m.email}</span></span></span></td>
          <td>{self || m.role === 'external_expert' ? label(m.role) : <select aria-label={`Role of ${m.full_name}`} className="input !w-auto" disabled={busy} value={m.role} onChange={(e) => change(m, { role: e.target.value }, 'Role changed.')}>{ROLES.filter(([r]) => r !== 'external_expert').map(([r, t]) => <option key={r} value={r}>{t}</option>)}</select>}</td>
          <td><Status v={m.status} /></td><td>{m.last_login_at ? ago(m.last_login_at) : <span className="text-dim">Not yet</span>}</td>
          <td className="text-right">{!self && (['active', 'invited'].includes(m.status) ? <Button size="sm" onClick={() => setOff(m)}>Turn off access</Button> : <Button size="sm" disabled={busy} onClick={() => change(m, { status: 'active' }, 'Access is back on.')}>Turn access on</Button>)}</td></tr>
      ); })}</tbody></table></Card>}</Load>
      {add && <Invite onClose={() => setAdd(false)} onSaved={() => { setAdd(false); list.mutate(); }} />}
      {off && <Confirm danger busy={busy} title={`Turn off access for ${off.full_name}?`} text="They are signed out straight away. Their past feedback stays. You can turn access back on later." action="Turn off access" onClose={() => setOff(null)} onYes={() => change(off, { status: 'suspended' }, 'Access is off.')} />}
    </>
  );
}
function Invite({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, set] = useState({ full_name: '', email: '', role: 'recruiter' }), { busy, run } = useAction();
  return <Modal title="Invite someone" onClose={onClose} onSubmit={() => run(async () => { await post('/memberships', f); onSaved(); }, 'Invitation sent.')} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Send invitation</Button></>}><div className="space-y-4"><Field label="Full name"><input className="input" required minLength={2} value={f.full_name} onChange={(e) => set({ ...f, full_name: e.target.value })} /></Field><Field label="Work email"><input className="input" type="email" required value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} /></Field><Field label="Role" hint={{ org_admin: 'Can do everything, including settings and billing.', recruiter: 'Runs jobs, candidates and interviews.', internal_interviewer: 'Sees only their own interviews.', external_expert: 'Paid per interview. Must be approved by Senoryx first.' }[f.role]}><select className="input" value={f.role} onChange={(e) => set({ ...f, role: e.target.value })}>{ROLES.map(([r, t]) => <option key={r} value={r}>{t}</option>)}</select></Field></div></Modal>;
}

function Organization() {
  const data = useApi('/tenant-settings');
  return <Load from={data}>{(d) => <OrgForm key={d.updated_at} d={d} onSaved={() => { data.mutate(); mutate('/me'); }} />}</Load>;
}
function OrgForm({ d, onSaved }: { d: any; onSaved: () => void }) {
  const [f, set] = useState({ name: d.name, billing_email: d.billing_email ?? '', gstin: d.gstin ?? '' }), { busy, run } = useAction();
  return <Card title="Organization" className="max-w-2xl"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => { await patch('/tenant-settings', { name: f.name, billing_email: f.billing_email || null, gstin: f.gstin }); onSaved(); }, 'Saved.'); }}><Field label="Name" hint="Candidates see this in their invitation."><input className="input" required minLength={2} value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field><Field label="Email for invoices"><input className="input" type="email" value={f.billing_email} onChange={(e) => set({ ...f, billing_email: e.target.value })} /></Field><Field label="GSTIN"><input className="input uppercase" maxLength={15} value={f.gstin} onChange={(e) => set({ ...f, gstin: e.target.value.toUpperCase() })} /></Field><Button kind="primary" type="submit" busy={busy}>Save</Button></form></Card>;
}

function Privacy() {
  const data = useApi('/tenant-settings'), ai = useApi('/ai-settings'), { busy, run } = useAction(), save = (b: any, t = 'Saved.') => run(async () => { await patch('/tenant-settings', b); await data.mutate(); }, t);
  return <Load from={data}>{(d) => <Card title="Privacy" className="max-w-2xl"><ul className="divide-y">
    <li className="flex items-center justify-between gap-6 pb-4"><div><h3>Keep recordings, transcripts and whiteboards for</h3><p className="text-muted">After this they are deleted every night. Feedback stays.</p></div><select aria-label="Keep for" className="input !w-auto" disabled={busy} value={d.retention_days} onChange={(e) => save({ retention_days: Number(e.target.value) })}>{[...new Set([30, 60, 90, 180, 365, d.retention_days])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} days</option>)}</select></li>
    <li className="flex items-center justify-between gap-6 py-4"><div><h3>Ask for permission under the DPDP Act</h3><p className="text-muted">Candidates agree to the use of their data before the first interview.</p></div><Switch label="Ask for DPDP permission" on={d.require_dpdp_consent} disabled={busy} onChange={(v) => save({ require_dpdp_consent: v })} /></li>
    <li className="flex items-center justify-between gap-6 py-4"><div><h3>Ask for permission to check identity on video</h3><p className="text-muted">Only the permission is collected for now. The check itself comes with the AI interviews.</p></div><Switch label="Ask for identity check permission" on={d.require_anti_spoof} disabled={busy} onChange={(v) => save({ require_anti_spoof: v })} /></li>
    <li className="flex items-center justify-between gap-6 pt-4"><div><h3>Let AI services outside India be used</h3><p className="text-muted">This covers everything AI does here: resumes, match scores, interview feedback, questions and Copilot. Off means it is only handled in India.</p></div><Switch label="Let AI services outside India be used" on={ai.data?.allow_outside_india ?? false} disabled={busy || !ai.data} onChange={(v) => run(async () => { await put('/ai-settings', { allow_outside_india: v }); await ai.mutate(); }, 'Saved.')} /></li>
  </ul><p className="mt-5 border-t pt-4 text-muted">To erase one person, open their candidate page and choose Erase personal data.</p><Refusals /></Card>}</Load>;
}
/** Copilot is for the hiring team. Candidates who try it are refused, and what they typed is kept here for the admin. */
function Refusals() {
  const { data } = useApi<any[]>('/copilot/refusals');
  return data?.length ? <details className="mt-4"><summary className="text-link">Candidates who tried to use Copilot ({data.length})</summary><ul className="mt-3 divide-y">{data.map((r) => (
    <li key={r.id} className="py-2.5"><p className="break-words">{r.asked}</p><p className="text-[.84rem] text-dim"><Link className="hover:text-link" href={`/candidates/${r.candidate_id}`}>{r.candidate}</Link>, {when(r.created_at)}</p></li>
  ))}</ul></details> : null;
}

const SCOPE: [string, string][] = [['candidates:write', 'Add candidates'], ['interviews:write', 'Schedule interviews'], ['interviews:read', 'Read jobs and interviews'], ['reports:read', 'Read interview feedback']];
const EVENT: Record<string, string> = { 'candidate.created': 'A candidate is added', 'interview.scheduled': 'An interview is scheduled', 'interview.completed': 'An interview finishes', 'scorecard.submitted': 'Feedback is sent' };
function Integrations() {
  const keys = useApi<any[]>('/ats/keys'), hooks = useApi('/ats/webhooks', 10_000), [add, setAdd] = useState<'' | 'key' | 'hook'>(''), [secret, setSecret] = useState<[string, string] | null>(null), [gone, setGone] = useState<any>(null), { busy, run } = useAction(), say = useToast();
  const toggle = (l: string[], k: string, v: boolean) => (v ? [...l, k] : l.filter((x) => x !== k)), [f, set] = useState({ name: '', url: 'https://', scopes: SCOPE.map(([k]) => k), events: Object.keys(EVENT) });
  const create = () => run(async () => {
    if (add === 'key') { const r = await post('/ats/keys', { name: f.name, scopes: f.scopes }); setSecret(['Your new key', r.key]); keys.mutate(); } else { const r = await post('/ats/webhooks', { target_url: f.url, subscribed_events: f.events }); setSecret(['Your signing secret', r.signing_secret]); hooks.mutate(); }
    setAdd('');
  });
  return (
    <div className="space-y-5">
      <Load from={keys}>{(rows) => <Card flush title="API keys" sub="Let your hiring system (ATS) add candidates, schedule interviews and read feedback." action={<Button size="sm" onClick={() => { set({ ...f, name: '' }); setAdd('key'); }}><Plus size={15} />Create a key</Button>}>{rows.length ? <table className="table"><thead><tr><th>Name</th><th>Starts with</th><th>Allowed to</th><th>Last used</th><th></th></tr></thead><tbody>{rows.map((k) => <tr key={k.id} className={k.revoked_at ? 'opacity-55' : ''}><td className="font-semibold">{k.name}</td><td className="font-mono text-[.8rem]">{k.key_prefix}…</td><td>{k.scopes.map((s: string) => SCOPE.find(([x]) => x === s)?.[1]).join(', ')}</td><td>{k.last_used_at ? ago(k.last_used_at) : 'Never'}</td><td className="text-right">{k.revoked_at ? <Badge>Turned off</Badge> : <Button size="sm" kind="danger" onClick={() => setGone({ path: `/ats/keys/${k.id}`, title: `Turn off the key ${k.name}?`, text: 'The system using it stops working straight away. This cannot be undone.', action: 'Turn off key' })}>Turn off</Button>}</td></tr>)}</tbody></table> : <Empty title="No keys yet" />}</Card>}</Load>
      <Load from={hooks}>{(d) => <>
        <Card flush title="Webhooks" sub="We tell your system the moment something happens. Every message is signed." action={<Button size="sm" onClick={() => { set({ ...f, url: 'https://' }); setAdd('hook'); }}><Plus size={15} />Add a webhook</Button>}>{d.webhooks.length ? <table className="table"><thead><tr><th>Address</th><th>Sent when</th><th>On</th><th></th></tr></thead><tbody>{d.webhooks.map((w: any) => <tr key={w.id}><td className="break-all font-mono text-[.8rem]">{w.target_url}</td><td>{w.subscribed_events.map((e: string) => EVENT[e] ?? e).join(', ')}</td><td><Switch label={`Webhook ${w.target_url}`} on={w.is_active} disabled={busy} onChange={(v) => run(async () => { await patch(`/ats/webhooks/${w.id}`, { is_active: v }); hooks.mutate(); })} /></td><td className="whitespace-nowrap text-right"><Button size="sm" disabled={!w.is_active || busy} onClick={() => run(async () => { await post(`/ats/webhooks/${w.id}/test`); setTimeout(() => hooks.mutate(), 2500); }, 'Test sent.')}>Send a test</Button> <Button size="icon" kind="ghost" aria-label="Remove webhook" onClick={() => setGone({ path: `/ats/webhooks/${w.id}`, title: 'Remove this webhook?', text: w.target_url, action: 'Remove' })}><Trash2 size={16} /></Button></td></tr>)}</tbody></table> : <Empty title="No webhooks yet" />}</Card>
        {d.deliveries.length > 0 && <Card flush title="Recent webhook messages"><table className="table"><thead><tr><th>Event</th><th>Address</th><th>When</th><th>Tries</th><th>Result</th><th></th></tr></thead><tbody>{d.deliveries.map((x: any) => <tr key={x.id}><td>{EVENT[x.event_type] ?? 'Test'}</td><td className="break-all font-mono text-[.78rem]">{x.target_url}</td><td>{ago(x.created_at)}</td><td className="num">{x.attempt_count}</td><td><Status v={x.status} />{x.http_status && <span className="num ml-2 text-dim">{x.http_status}</span>}{x.status !== 'delivered' && x.response_excerpt && <div className="mt-1 max-w-72 truncate text-[.84rem] text-dim" title={x.response_excerpt}>{x.response_excerpt}</div>}</td><td className="text-right">{x.status === 'dead_letter' && <Button size="sm" busy={busy} onClick={() => run(async () => { await post(`/ats/webhook-deliveries/${x.id}/replay`); hooks.mutate(); }, 'Trying again.')}>Try again</Button>}</td></tr>)}</tbody></table></Card>}
      </>}</Load>
      {add && <Modal title={add === 'key' ? 'Create a key' : 'Add a webhook'} onClose={() => setAdd('')} onSubmit={create} footer={<><Button onClick={() => setAdd('')}>Cancel</Button><Button kind="primary" type="submit" busy={busy} disabled={!(add === 'key' ? f.scopes : f.events).length}>{add === 'key' ? 'Create key' : 'Add webhook'}</Button></>}><div className="space-y-4">{add === 'key' ? <><Field label="Which system is it for?"><input className="input" required minLength={2} placeholder="Zoho Recruit" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field><fieldset className="space-y-2.5"><legend className="label">It can</legend>{SCOPE.map(([k, t]) => <Check key={k} checked={f.scopes.includes(k)} onChange={(v) => set({ ...f, scopes: toggle(f.scopes, k, v) })}>{t}</Check>)}</fieldset></> : <><Field label="Address" hint="A public https address."><input className="input" type="url" required value={f.url} onChange={(e) => set({ ...f, url: e.target.value })} /></Field><fieldset className="space-y-2.5"><legend className="label">Tell it when</legend>{Object.entries(EVENT).map(([k, t]) => <Check key={k} checked={f.events.includes(k)} onChange={(v) => set({ ...f, events: toggle(f.events, k, v) })}>{t}</Check>)}</fieldset></>}</div></Modal>}
      {secret && <Modal title={secret[0]} onClose={() => setSecret(null)} footer={<Button kind="primary" onClick={() => setSecret(null)}>I have saved it</Button>}><p className="mb-3 text-muted">Copy it now. It is not shown again.</p><div className="flex gap-2"><code className="input break-all font-mono !text-[.78rem]">{secret[1]}</code><Button aria-label="Copy" onClick={() => navigator.clipboard.writeText(secret[1]).then(() => say('Copied.'), () => say('Select the text and copy it.', 'bad'))}><Copy size={16} /></Button></div></Modal>}
      {gone && <Confirm danger busy={busy} title={gone.title} text={gone.text} action={gone.action} onClose={() => setGone(null)} onYes={() => run(async () => { await del(gone.path); setGone(null); keys.mutate(); hooks.mutate(); }, 'Done.')} />}
    </div>
  );
}

function Billing() {
  const data = useApi('/billing'), [pick, setPick] = useState<any>(null), [coupon, setCoupon] = useState(''), { busy, run } = useAction();
  return <Load from={data}>{(d) => { const part = Math.min(100, (d.usage.used / d.usage.monthly_quota) * 100); return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Your plan">{d.subscription ? <Facts rows={[['Plan', <b key="p">{d.subscription.name}</b>], ['Price', `${inr(d.subscription.monthly_price_inr)} a month, plus 18% GST`], ['Renews', date(d.subscription.current_period_end)], ['Interview credits left', <b key="c" className="num">{d.credits}</b>]]} /> : <p className="text-muted">No plan yet. Choose one below.</p>}</Card>
        <Card title="Interviews this month"><div className="num text-[1.75rem] font-[640]">{d.usage.used}<span className="text-[1rem] font-normal text-dim"> of {d.usage.monthly_quota}</span></div><span className="mt-3 block h-2.5 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full bg-[#2a86f0]" style={{ width: `${part}%` }} /></span><p className="mt-2 text-[.86rem] text-dim">The limit is set by Senoryx for your account.</p></Card>
      </div>
      <Card title="Plans"><div className="grid gap-4 md:grid-cols-3">{d.plans.map((p: any) => { const now = p.id === d.subscription?.id; return <div key={p.id} className={`rounded-xl border p-5 ${now ? 'border-[#4fb52f]' : ''}`}><h3>{p.name}</h3><div className="num mt-2 text-[1.5rem] font-[640]">{inr(p.monthly_price_inr)}</div><p className="text-[.86rem] text-dim">a month, plus GST</p><p className="my-4">{p.included_credits} interviews included</p>{now ? <Badge t="ok">Your plan</Badge> : <Button onClick={() => { setCoupon(''); setPick(p); }}>Choose {p.name}</Button>}</div>; })}</div></Card>
      <Card flush title="Invoices">{d.invoices.length ? <table className="table"><thead><tr><th>Invoice</th><th>Date</th><th>Price</th><th>Discount</th><th>GST</th><th>Total</th><th>Status</th></tr></thead><tbody>{d.invoices.map((i: any) => <tr key={i.id}><td className="font-semibold">{i.invoice_number}</td><td>{date(i.issued_at)}</td><td className="num">{inr(i.subtotal_inr)}</td><td className="num">{inr(i.discount_inr)}</td><td className="num">{inr(i.gst_inr)}</td><td className="num font-semibold">{inr(i.total_inr)}</td><td><Status v={i.status} /></td></tr>)}</tbody></table> : <Empty title="No invoices yet" />}</Card>
      <Card title="Credits">{d.ledger.length ? <ul className="divide-y">{d.ledger.map((l: any) => <li key={l.id} className="flex justify-between gap-4 py-2.5 first:pt-0 last:pb-0"><span>{l.reason}<span className="text-dim"> · {date(l.created_at)}</span></span><b className="num">{l.delta_credits > 0 ? `+${l.delta_credits}` : l.delta_credits}</b></li>)}</ul> : <p className="text-muted">Nothing yet.</p>}</Card>
      {pick && <Modal title={`Change to ${pick.name}`} onClose={() => setPick(null)} onSubmit={() => run(async () => { await api('/billing/request-plan', { body: { plan_id: pick.id, coupon: coupon.toUpperCase() } }); setPick(null); data.mutate(); }, 'Invoice created.')} footer={<><Button onClick={() => setPick(null)}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Create the invoice</Button></>}><div className="space-y-4"><p className="text-muted">You get an invoice for {inr(pick.monthly_price_inr)} plus 18% GST. The plan starts once Senoryx confirms your payment. Nothing is charged now.</p><Field label="Coupon (optional)"><input className="input uppercase" value={coupon} onChange={(e) => setCoupon(e.target.value)} /></Field></div></Modal>}
    </div>
  ); }}</Load>;
}
