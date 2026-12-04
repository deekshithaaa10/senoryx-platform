'use client';
import { CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Badge, Button, Card, Field, Load, PageHead, Status, Tags, useAction } from '@/components/ui';
import { post, put, sendFile, useApi } from '@/lib/api';
import { inr, label } from '@/lib/format';

const DOCS = ['pan', 'aadhaar_masked', 'passport', 'bank_proof'];
export default function Onboarding() {
  const me = useApi('/experts/me'), { busy, run } = useAction(), reload = () => me.mutate();
  return (
    <Load from={me}>{(p) => { const s = p.steps, ready = s.profile && s.bank && s.documents && s.availability; return (
      <>
        <PageHead title="Approval" sub={p.approval_status === 'approved' ? `You are approved. Your fee is ${inr(p.payout_rate_inr)} an interview.` : 'Finish these steps, then we check your details. You can interview once you are approved.'}><Status v={p.approval_status} /></PageHead>
        <div className="max-w-3xl space-y-5">
          <Step n={1} title="About your work" done={s.profile}><Profile p={p} onSaved={reload} /></Step>
          <Step n={2} title="Where to pay you" done={s.bank}><Bank p={p} onSaved={reload} /></Step>
          <Step n={3} title="Documents" done={s.documents}><Docs p={p} onSaved={reload} /></Step>
          <Step n={4} title="Your hours" done={s.availability}><p className="mb-4 text-muted">Recruiters book you only inside the hours you choose.</p><Link className="btn" href="/availability">{s.availability ? 'Change my hours' : 'Set my hours'}</Link></Step>
          {['draft', 'rejected'].includes(p.approval_status) && <Card><div className="flex flex-wrap items-center justify-between gap-4"><p className="text-muted">{p.approval_status === 'rejected' ? 'Your details were not accepted last time. Fix them and send again.' : ready ? 'Everything is filled in.' : 'Finish the steps above first.'}</p><Button kind="primary" busy={busy} disabled={!ready} onClick={() => run(async () => { await post('/experts/me/submit'); reload(); }, 'Sent for approval.')}>Send for approval</Button></div></Card>}
        </div>
      </>
    ); }}</Load>
  );
}
const Step = ({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) => <Card title={<span className="flex items-center gap-2.5">{done ? <CheckCircle2 size={19} className="text-ok" aria-label="Done" /> : <Circle size={19} className="text-dim" aria-label="To do" />}{n}. {title}</span>}>{children}</Card>;

function Profile({ p, onSaved }: { p: any; onSaved: () => void }) {
  const [f, set] = useState({ headline: p.headline ?? '', years: String(p.years_experience ?? ''), skills: p.primary_skills ?? [] }), { busy, run } = useAction();
  return <form className="grid gap-4 sm:grid-cols-[1fr_150px]" onSubmit={(e) => { e.preventDefault(); run(async () => { await put('/experts/me/profile', { headline: f.headline, years_experience: Number(f.years), primary_skills: f.skills }); onSaved(); }, 'Saved.'); }}><Field label="What you do"><input className="input" required minLength={5} value={f.headline} onChange={(e) => set({ ...f, headline: e.target.value })} placeholder="Principal engineer, payments" /></Field><Field label="Years of experience"><input className="input" type="number" required min={0} max={60} value={f.years} onChange={(e) => set({ ...f, years: e.target.value })} /></Field><Field label="Skills you can interview for" className="sm:col-span-2"><Tags value={f.skills} onChange={(skills) => set({ ...f, skills })} /></Field><div><Button type="submit" busy={busy}>Save</Button></div></form>;
}
function Bank({ p, onSaved }: { p: any; onSaved: () => void }) {
  const [f, set] = useState({ account_number: '', ifsc_code: '', pan: '' }), [edit, setEdit] = useState(false), { busy, run } = useAction();
  if (p.has_bank && !edit) return <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-muted">Saved and encrypted{p.ifsc_code && ` (${p.ifsc_code})`}. We do not show it again.</p><Button onClick={() => setEdit(true)}>Replace</Button></div>;
  return <form autoComplete="off" className="grid gap-4 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); run(async () => { await put('/experts/me/bank', f); set({ account_number: '', ifsc_code: '', pan: '' }); setEdit(false); onSaved(); }, 'Saved.'); }}><Field label="Account number"><input className="input" required inputMode="numeric" value={f.account_number} onChange={(e) => set({ ...f, account_number: e.target.value })} /></Field><Field label="IFSC code"><input className="input uppercase" required value={f.ifsc_code} onChange={(e) => set({ ...f, ifsc_code: e.target.value })} /></Field><Field label="PAN"><input className="input uppercase" required value={f.pan} onChange={(e) => set({ ...f, pan: e.target.value })} /></Field><div><Button type="submit" busy={busy}>Save</Button></div></form>;
}
function Docs({ p, onSaved }: { p: any; onSaved: () => void }) {
  const [type, setType] = useState('pan'), { busy, run } = useAction();
  return <div className="space-y-4">{p.documents.length > 0 && <ul className="flex flex-wrap gap-2">{p.documents.map((d: any, i: number) => <li key={i}><Badge t="info">{label(d.doc_type ?? d.type)}</Badge></li>)}</ul>}<p className="text-muted">A PAN card, masked Aadhaar or passport, and proof of your bank account. PDF or photo.</p><div className="flex flex-wrap items-end gap-3"><Field label="Document"><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{DOCS.map((d) => <option key={d} value={d}>{label(d)}</option>)}</select></Field><Field label="File" className="min-w-60 flex-1"><input className="input" type="file" disabled={busy} accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => { const x = e.target.files?.[0], el = e.target; if (x) run(async () => { await sendFile(`/experts/me/documents?type=${type}`, x); el.value = ''; onSaved(); }, 'Document added.'); }} /></Field></div></div>;
}
