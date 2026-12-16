'use client';
import { CalendarPlus, FileUp, Mail, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { CandidateForm, MatchScore, StagePick } from '@/components/candidate-form';
import { ScheduleModal } from '@/components/schedule';
import { useMe } from '@/components/shell';
import { Button, Card, Check, Confirm, Empty, Facts, Field, Load, Modal, PageHead, Score, SearchBox, Skills, Status, Switch, Timeline, useAction } from '@/components/ui';
import { post, put, sendFile, useApi } from '@/lib/api';
import { date, label, when } from '@/lib/format';

export default function CandidatePage() {
  const { id } = useParams<{ id: string }>(), me = useMe(), router = useRouter(), person = useApi(`/candidates/${id}`);
  const [open, setOpen] = useState<'' | 'edit' | 'schedule' | 'message' | 'job' | 'merge' | 'erase'>(''), file = useRef<HTMLInputElement>(null), { busy, run } = useAction();
  const reload = () => { setOpen(''); person.mutate(); };
  return (
    <Load from={person} rows={6}>{(p) => (
      <>
        <PageHead back={['/candidates', 'Candidates']} title={p.full_name} sub={[p.email, p.phone_e164].filter(Boolean).join(' · ')}>
          <Button onClick={() => setOpen('edit')}><Pencil size={15} />Edit</Button><Button onClick={() => setOpen('message')}><Mail size={16} />Message</Button><Button kind="primary" onClick={() => setOpen('schedule')}><CalendarPlus size={16} />Schedule an interview</Button>
        </PageHead>
        <div className="grid items-start gap-5 lg:grid-cols-[1fr_360px]">
          <div className="space-y-5">
            <Card title="Jobs" action={<Button size="sm" onClick={() => setOpen('job')}>Add to a job</Button>}>
              {p.applications.length ? <ul className="divide-y">{p.applications.map((a: any) => (
                <li key={a.id} className="py-3.5 first:pt-0 last:pb-0"><div className="flex flex-wrap items-center justify-between gap-3"><Link className="font-semibold hover:text-link" href={`/jobs/${a.job_id}`}>{a.job}</Link><span className="flex items-center gap-2.5"><MatchScore app={{ id: a.id, score: a.ai_match_score, status: a.ai_match_status }} onDone={reload} /><StagePick app={a} onDone={reload} /></span></div>{a.ai_match_rationale && <p className="mt-1.5 text-[.88rem] text-muted">{a.ai_match_rationale}</p>}</li>
              ))}</ul> : <p className="text-muted">Not on any job yet.</p>}
            </Card>
            <Card title="Interviews" flush>
              {p.interviews.length ? <table className="table"><thead><tr><th>Round</th><th>When</th><th>Interviewer</th><th>Status</th><th>Feedback</th></tr></thead><tbody>{p.interviews.map((i: any) => (
                <tr key={i.id}><td><Link className="font-semibold hover:text-link" href={`/interviews/${i.id}`}>{i.round}</Link><div className="text-[.84rem] text-dim">{i.job}</div></td><td className="whitespace-nowrap">{when(i.scheduled_start_at)}</td><td>{i.interviewer}</td><td><Status v={i.status} /></td><td>{i.scorecard_id ? <Link href={`/reports/${i.scorecard_id}`}><Score v={i.score} /></Link> : <span className="text-dim">{i.status === 'completed' ? 'Waiting' : ''}</span>}</td></tr>
              ))}</tbody></table> : <Empty title="No interviews yet" text="Schedule one when you are ready. The candidate gets a private link." />}
            </Card>
            <Timeline path={`/timeline/candidate/${id}`} />
          </div>
          <div className="space-y-5">
            <Card title="About">
              <div className="space-y-4">{p.resume_summary && <p className="prose-text">{p.resume_summary}</p>}<Facts rows={[['Experience', p.total_experience_yrs != null && `${p.total_experience_yrs} years`], ['Location', p.current_location], ['Added', date(p.created_at)]]} />{p.skills?.length > 0 && <Skills list={p.skills} />}</div>
            </Card>
            <Card title="Resume and files" action={<Button size="sm" busy={busy} onClick={() => file.current?.click()}><FileUp size={15} />Add a file</Button>}>
              {p.documents.length ? <ul className="space-y-2">{p.documents.map((d: any) => <li key={d.id}><a className="break-all text-link" href={`/api/candidate-documents/${d.id}`}>{d.file_name}</a><span className="text-[.84rem] text-dim"> · {date(d.created_at)}</span></li>)}</ul> : <p className="text-muted">No files. Skills are picked out of a resume when you add one.</p>}
              <input ref={file} type="file" hidden accept=".pdf,.docx,.txt" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) run(async () => { const r = await sendFile(`/candidates/${id}/documents`, x); reload(); return r; }, (r: any) => (!r.readable ? 'File added, but its text could not be read.' : r.skills_found?.length ? `File added. Skills found: ${r.skills_found.slice(0, 5).join(', ')}.` : 'File added.')); }} />
            </Card>
            <Card title="Privacy">
              {p.consents.length ? <ul className="space-y-2">{p.consents.map((c: any, i: number) => <li key={i} className="flex justify-between gap-3"><span>{label(c.consent_type ?? c.type)}</span><Status v={c.granted ? 'accepted' : 'declined'} /></li>)}</ul> : <p className="text-muted">The candidate is asked for permission before the first interview.</p>}
              {p.phone_e164 && <WhatsApp id={id} phone={p.phone_e164} name={p.full_name.split(' ')[0]} />}
              <div className="mt-4 flex flex-wrap gap-2 border-t pt-4"><Button size="sm" onClick={() => setOpen('merge')}>Merge a duplicate</Button>{me.role === 'org_admin' && <Button size="sm" kind="danger" onClick={() => setOpen('erase')}>Erase personal data</Button>}</div>
            </Card>
          </div>
        </div>
        {open === 'edit' && <CandidateForm person={p} onClose={() => setOpen('')} onSaved={reload} />}
        {open === 'schedule' && <ScheduleModal candidateId={id} onClose={() => setOpen('')} onSaved={(x) => router.push(`/interviews/${x}`)} />}
        {open === 'message' && <Message person={p} onClose={() => setOpen('')} />}
        {open === 'job' && <AddToJob person={p} onClose={() => setOpen('')} onSaved={reload} />}
        {open === 'merge' && <Merge person={p} onClose={() => setOpen('')} onSaved={reload} />}
        {open === 'erase' && <Confirm danger busy={busy} title={`Erase ${p.full_name}?`} text="Their name, contact details, resume, notes and recordings are removed for good, and any planned interview is cancelled. The anonymous history stays. This cannot be undone." action="Erase for good" onClose={() => setOpen('')} onYes={() => run(async () => { await post(`/candidates/${id}/erase`); router.push('/candidates'); }, 'Personal data erased.')} />}
      </>
    )}</Load>
  );
}

/** WhatsApp wants a clear yes from the person first. The recruiter asks for it and records it here. */
function WhatsApp({ id, phone, name }: { id: string; phone: string; name: string }) {
  const now = useApi(`/candidates/${id}/whatsapp`), { busy, run } = useAction(), d = now.data, { mutate } = now;
  useEffect(() => { mutate(); }, [phone, mutate]);
  if (d?.phone !== phone) return null; // the answer belongs to a number, so a changed number asks again
  return (
    <div className="mt-4 flex items-start justify-between gap-4 border-t pt-4">
      <div><h3>{name} agreed to WhatsApp messages</h3><p className="text-[.86rem] text-muted">{d.stopped_at ? `${name} asked us to stop on ${date(d.stopped_at)}, so nothing goes to this phone. Writing START to our number turns it on again.` : d.agreed_at ? `Recorded by ${d.recorded_by ?? 'a former teammate'} on ${date(d.agreed_at)}.` : 'Ask first, then turn this on. It is used for invitations and reminders.'}</p></div>
      <Switch label={`${name} agreed to WhatsApp messages`} on={Boolean(d.agreed_at && !d.stopped_at)} disabled={busy || Boolean(d.stopped_at)} onChange={(agreed) => run(async () => { await put(`/candidates/${id}/whatsapp`, { agreed }); await mutate(); }, 'Saved.')} />
    </div>
  );
}

function Message({ person: p, onClose }: { person: any; onClose: () => void }) {
  const [ch, setCh] = useState<string[]>(['email']), [subject, setSubject] = useState(''), [message, setMessage] = useState(''), { busy, run } = useAction();
  return (
    <Modal title={`Message ${p.full_name.split(' ')[0]}`} onClose={onClose} onSubmit={() => run(async () => { await post('/notifications/send', { candidate_id: p.id, channels: ch, subject, message }); onClose(); }, 'Message sent.')} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy} disabled={!ch.length}>Send</Button></>}>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-5">{['email', 'sms'].map((c) => <Check key={c} checked={ch.includes(c)} disabled={c !== 'email' && !p.phone_e164} onChange={(v) => setCh(v ? [...ch, c] : ch.filter((x) => x !== c))}>{label(c)}</Check>)}</div>
        {!p.phone_e164 && <p className="text-[.86rem] text-dim">Add a phone number to use SMS.</p>}
        {ch.includes('email') && <Field label="Subject"><input className="input" required value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>}
        <Field label="Message" hint={ch.includes('sms') && `${message.length.toLocaleString('en-IN')} of 1,600 characters. A longer text has to go by email.`}><textarea className="input" rows={6} required value={message} onChange={(e) => setMessage(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function AddToJob({ person: p, onClose, onSaved }: { person: any; onClose: () => void; onSaved: () => void }) {
  const jobs = useApi<any[]>('/jobs'), [job, setJob] = useState(''), { busy, run } = useAction();
  const open = (jobs.data ?? []).filter((j) => ['open', 'draft'].includes(j.status) && !p.applications.some((a: any) => a.job_id === j.id));
  return (
    <Modal title="Add to a job" onClose={onClose} onSubmit={() => run(async () => { await post('/applications', { candidate_id: p.id, job_id: job }); onSaved(); }, 'Added to the job.')} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy} disabled={!job}>Add</Button></>}>
      {jobs.data && !open.length ? <p className="text-muted">This candidate is already on every open job.</p> : <Field label="Job"><select className="input" value={job} onChange={(e) => setJob(e.target.value)}><option value="">Choose a job</option>{open.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</select></Field>}
    </Modal>
  );
}

function Merge({ person: p, onClose, onSaved }: { person: any; onClose: () => void; onSaved: () => void }) {
  const [search, setSearch] = useState(p.full_name.split(' ')[0]), [other, setOther] = useState(''), list = useApi<any[]>(`/candidates?search=${encodeURIComponent(search)}`), { busy, run } = useAction();
  return (
    <Modal title="Merge a duplicate" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!other} onClick={() => run(async () => { await post('/candidates/merge', { keep_id: p.id, merge_id: other }); onSaved(); }, 'Profiles merged.')}>Merge into {p.full_name.split(' ')[0]}</Button></>}>
      <p className="mb-4 text-muted">Pick the other profile of the same person. Its jobs, files and interviews move here, and that profile is removed.</p>
      <div className="mb-3 flex"><SearchBox value={search} onChange={setSearch} placeholder="Search candidates" /></div>
      <Load from={list}>{(rows) => { const x = rows.filter((r) => r.id !== p.id); return x.length ? <ul className="space-y-1">{x.slice(0, 20).map((r) => <li key={r.id}><label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-panel2"><input type="radio" name="dup" checked={other === r.id} onChange={() => setOther(r.id)} /><span><b className="font-semibold">{r.full_name}</b><span className="block text-[.84rem] text-dim">{r.email}</span></span></label></li>)}</ul> : <p className="text-muted">No other profile matches.</p>; }}</Load>
    </Modal>
  );
}
