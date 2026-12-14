'use client';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { Badge, Button, Card, Empty, Field, Load, Modal, PageHead, Tabs, useAction, useTab } from '@/components/ui';
import { post, useApi } from '@/lib/api';
import { ago, label, when } from '@/lib/format';

export default function Queue() {
  const me = useMe(), hiring = ['org_admin', 'recruiter'].includes(me.role), [tab, setTab] = useTab('open'), list = useApi<any[]>(tab === 'automatic' ? null : `/work-queue?view=${tab}`, 15_000), mine = useApi<any[]>('/work-queue?view=mine', 30_000);
  const [add, setAdd] = useState(false), [hand, setHand] = useState<any>(null), [finish, setFinish] = useState<any>(null), { busy, run } = useAction();
  const reload = () => { setAdd(false); setHand(null); setFinish(null); list.mutate(); mine.mutate(); };
  const act = (t: any, what: string, done: string) => run(async () => { try { await post(`/work-queue/${t.id}/${what}`, { version: t.version }); } finally { reload(); } }, done);
  return (
    <>
      <PageHead title="Work queue" sub="Things that need a person. Take one so two people do not do the same job.">{hiring && <Button kind="primary" onClick={() => setAdd(true)}><Plus size={17} />Add a task</Button>}</PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['open', 'To do'], ['mine', 'Mine', mine.data?.length], ['completed', 'Done'], ...(hiring ? [['automatic', 'Automatic'] as [string, string]] : [])]} />
      {tab === 'automatic' ? <Automatic /> : <Load from={list}>{(rows) => rows.length ? <ul className="space-y-3">{rows.map((t) => {
        const late = t.status !== 'completed' && t.due_at && new Date(t.due_at) < new Date(), own = t.claimed_by_user_id === me.id;
        const to = t.interview_id ? [`/interviews/${t.interview_id}`, 'Open interview'] : t.candidate_id && hiring ? [`/candidates/${t.candidate_id}`, 'Open candidate'] : t.job_id && hiring ? [`/jobs/${t.job_id}`, 'Open job'] : null;
        return (
          <li key={t.id}><Card>
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
              <div className="min-w-0 flex-1 basis-72"><h2>{t.title}</h2>{t.detail && <p className="mt-0.5 break-words text-muted">{t.detail}</p>}
                <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[.86rem] text-dim"><Badge>{label(t.category)}</Badge>{t.status === 'completed' ? <span>Done by {t.completed_by_name ?? 'Senoryx'}, {ago(t.completed_at)}</span> : <>{t.due_at && <Badge t={late ? 'bad' : ''}>{late ? 'Overdue' : `Due ${when(t.due_at)}`}</Badge>}<span>{own ? 'You have this' : t.owner ? `${t.owner} has this` : 'Nobody has this yet'}</span></>}</div></div>
              {t.status !== 'completed' && <div className="flex flex-wrap gap-2">
                {to && <Link className="btn btn-sm" href={to[0]}>{to[1]}</Link>}
                {t.status === 'open' && <Button size="sm" kind="primary" disabled={busy} onClick={() => act(t, 'claim', 'It is yours.')}>Take it</Button>}
                {own && <><Button size="sm" kind="ghost" disabled={busy} onClick={() => act(t, 'release', 'Back in the queue.')}>Put it back</Button><Button size="sm" onClick={() => setHand(t)}>Hand over</Button><Button size="sm" kind="primary" onClick={() => setFinish(t)}>Mark done</Button></>}
              </div>}
            </div>
            {t.events?.length > 1 && <details className="mt-3 border-t pt-3 text-[.88rem]"><summary className="text-link">History</summary><ul className="mt-2 space-y-1.5 text-muted">{t.events.map((e: any, i: number) => <li key={i}>{e.actor ?? 'Senoryx'} {e.type === 'handed_off' ? `handed it to ${e.to}` : label(e.type).toLowerCase()}{e.note && `: ${e.note}`} <span className="text-dim">{ago(e.at)}</span></li>)}</ul></details>}
          </Card></li>
        );
      })}</ul> : <div className="card"><Empty title={tab === 'completed' ? 'Nothing finished yet' : tab === 'mine' ? 'You have no tasks' : 'All clear'} text={tab === 'open' ? 'Bounced invitations, late feedback and time changes show up here.' : undefined} /></div>}</Load>}
      {add && <AddTask onClose={() => setAdd(false)} onSaved={reload} />}
      {hand && <HandOver task={hand} onClose={() => setHand(null)} onSaved={reload} />}
      {finish && <Finish task={finish} onClose={() => setFinish(null)} onSaved={reload} />}
    </>
  );
}

const RESULT: Record<string, [string, 'ok' | 'warn' | '']> = { auto_fixed: ['Fixed', 'ok'], escalated_to_queue: ['Became a task', 'warn'], skipped_policy: ['Left alone', ''], failed: ['Did not work', 'warn'] };
/** What Senoryx noticed and did by itself, so nothing happens out of sight. */
function Automatic() {
  const list = useApi<any[]>('/ops-agents/runs', 15_000);
  return <Load from={list}>{(rows) => rows.length ? <Card flush><table className="table"><thead><tr><th>What happened</th><th>What Senoryx did</th><th>About</th><th>Result</th><th>When</th></tr></thead><tbody>{rows.map((r) => { const [text, t] = RESULT[r.outcome] ?? [label(r.outcome), '']; return (
    <tr key={r.id}><td className="min-w-52">{r.issue_detected}</td><td className="min-w-52">{r.action_taken}</td><td className="min-w-40">{r.candidate ? <Link className="text-link" href={`/interviews/${r.target_entity_id}`}>{r.candidate}</Link> : <span className="text-dim">Your organization</span>}{r.job && <div className="text-[.84rem] text-dim">{r.job}</div>}</td><td><Badge t={t}>{text}</Badge></td><td className="whitespace-nowrap">{ago(r.started_at)}</td></tr>
  ); })}</tbody></table></Card> : <div className="card"><Empty title="Nothing needed fixing yet" text="When an invitation bounces, Senoryx tries SMS or WhatsApp before asking you. It shows up here." /></div>}</Load>;
}

function AddTask({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, set] = useState({ title: '', detail: '', team: 'recruiter', due: 24 }), { busy, run } = useAction();
  return (
    <Modal title="Add a task" onClose={onClose} onSubmit={() => run(async () => { await post('/work-queue', { title: f.title, detail: f.detail, team: f.team, due_hours: f.due }); onSaved(); }, 'Task added.')} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Add task</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="What needs doing" className="sm:col-span-2"><input className="input" required minLength={3} value={f.title} onChange={(e) => set({ ...f, title: e.target.value })} /></Field>
        <Field label="Details" className="sm:col-span-2"><textarea className="input" rows={3} value={f.detail} onChange={(e) => set({ ...f, detail: e.target.value })} /></Field>
        <Field label="Who can take it"><select className="input" value={f.team} onChange={(e) => set({ ...f, team: e.target.value })}><option value="recruiter">Recruiters</option><option value="interviewer">Interviewers</option><option value="org_admin">Admins</option><option value="shared">Everyone</option></select></Field>
        <Field label="Due in"><select className="input" value={f.due} onChange={(e) => set({ ...f, due: Number(e.target.value) })}>{[[4, '4 hours'], [24, '1 day'], [72, '3 days'], [168, '1 week']].map(([n, t]) => <option key={n} value={n}>{t}</option>)}</select></Field>
      </div>
    </Modal>
  );
}
function HandOver({ task, onClose, onSaved }: { task: any; onClose: () => void; onSaved: () => void }) {
  const me = useMe(), team = useApi<any[]>('/team'), [to, setTo] = useState(''), [note, setNote] = useState(''), { busy, run } = useAction();
  return (
    <Modal title="Hand over" onClose={onClose} onSubmit={() => run(async () => { await post(`/work-queue/${task.id}/handoff`, { to_user_id: to, note, version: task.version }); onSaved(); }, 'Handed over.')} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Hand over</Button></>}>
      <div className="space-y-4"><p className="font-medium">{task.title}</p><Field label="Teammate"><select className="input" required value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a person</option>{team.data?.filter((p) => p.id !== me.id && p.role !== 'external_expert').map((p) => <option key={p.id} value={p.id}>{p.full_name}, {label(p.role)}</option>)}</select></Field><Field label="What should they know?"><textarea className="input" required minLength={3} rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
    </Modal>
  );
}
function Finish({ task, onClose, onSaved }: { task: any; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState(''), { busy, run } = useAction();
  return <Modal title="Mark as done" onClose={onClose} onSubmit={() => run(async () => { await post(`/work-queue/${task.id}/complete`, { note, version: task.version }); onSaved(); }, 'Done.')} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Mark done</Button></>}><p className="mb-4 font-medium">{task.title}</p><Field label="Note (optional)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field></Modal>;
}
