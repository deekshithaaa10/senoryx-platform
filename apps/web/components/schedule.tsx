'use client';
import Link from 'next/link';
import { useState } from 'react';
import { mutate } from 'swr';
import { api, post, useApi } from '@/lib/api';
import { isoDay, label, time, toIso } from '@/lib/format';
import { Button, Field, Modal, useAction } from './ui';

const refresh = () => mutate((k) => typeof k === 'string' && /^\/(interviews|candidates|applications|overview|timeline|work-queue)/.test(k));
const OPEN = (a: any) => !['rejected', 'withdrawn', 'hired'].includes(a.stage);

/** Picks an interviewer and a time. Shows their free times, or lets you type one. */
function TimePicker({ pool, minutes, who, setWho, at, setAt }: { pool?: string; minutes: number; who: string; setWho: (v: string) => void; at: string; setAt: (v: string) => void }) {
  const [day, setDay] = useState(isoDay(new Date(Date.now() + 86_400_000))), [own, setOwn] = useState(false), [hhmm, setHhmm] = useState('');
  const team = useApi<any[]>('/team'), free = useApi(who && day ? `/interviews/slots?interviewer_id=${who}&date=${day}&minutes=${minutes}` : null);
  const people = (team.data ?? []).filter((p) => p.can_interview && (!pool || pool === 'either' || (pool === 'external') === (p.role === 'external_expert')));
  const typed = own || free.data?.has_availability === false;
  const type = (d: string, t: string) => { setDay(d); setHhmm(t); setAt(d && t ? toIso(d, t) : ''); };
  return (
    <>
      <Field label="Interviewer"><select className="input" required value={who} onChange={(e) => { setWho(e.target.value); setAt(''); }}><option value="">Choose a person</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}{p.role === 'external_expert' ? ' (expert)' : ''}</option>)}</select></Field>
      <Field label="Day"><input className="input" type="date" required min={isoDay()} value={day} onChange={(e) => { if (typed) type(e.target.value, hhmm); else { setDay(e.target.value); setAt(''); } }} /></Field>
      {who && day && free.data && (
        <div className="sm:col-span-2">
          <div className="label">Start time (India time)</div>
          {typed ? <><input type="time" aria-label="Start time" className="input !w-40" required value={hhmm} onChange={(e) => type(day, e.target.value)} />{!free.data.has_availability && <p className="mt-1.5 text-[.84rem] text-dim">This person has not set their free hours, so agree the time with them first.</p>}</>
            : free.data.slots.length ? <div role="radiogroup" aria-label="Start time" className="flex flex-wrap gap-2">{free.data.slots.map((s: string) => <button key={s} type="button" role="radio" aria-checked={at === s} className={`btn btn-sm num ${at === s ? 'btn-primary' : ''}`} onClick={() => setAt(s)}>{time(s)}</button>)}</div>
              : <p className="text-muted">No free time on this day. Try another day.</p>}
          {free.data.has_availability && <button type="button" className="mt-2.5 text-[.86rem] text-link" onClick={() => { setOwn(!own); setAt(''); setHhmm(''); }}>{own ? 'Show free times' : 'Type a different time'}</button>}
        </div>
      )}
    </>
  );
}

/** Schedules an interview. Opened from a candidate (one person) or from the interviews page (anyone). */
export function ScheduleModal({ candidateId, onClose, onSaved }: { candidateId?: string; onClose: () => void; onSaved: (id: string) => void }) {
  const all = useApi<any[]>('/applications'), [app, setApp] = useState(''), [round, setRound] = useState(''), [who, setWho] = useState(''), [at, setAt] = useState('');
  const [key] = useState(() => crypto.randomUUID()), { busy, run } = useAction();
  const apps = (all.data ?? []).filter((a) => OPEN(a) && (!candidateId || a.candidate_id === candidateId));
  const picked = apps.find((a) => a.id === app) ?? (candidateId && apps.length === 1 ? apps[0] : undefined);
  const job = useApi(picked ? `/jobs/${picked.job_id}` : null), rounds: any[] = picked && job.data?.id === picked.job_id ? job.data.rounds : [];
  const r = rounds.find((x) => x.id === round);
  const why = (x: any) => (x.interview_mode !== 'human_video' ? ' (AI, coming later)' : x.kit_status !== 'approved' ? ' (questions not approved)' : '');
  const save = () => run(async () => { const iv = await api('/interviews', { body: { application_id: picked!.id, round_id: round, interviewer_user_id: who, starts_at: at }, headers: { 'idempotency-key': key } }); await refresh(); onSaved(iv.id); }, 'Interview scheduled. The invitation is on its way.');
  return (
    <Modal title="Schedule an interview" onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy} disabled={!picked || !round || !who || !at}>Schedule and send invitation</Button></>}>
      {all.data && !apps.length ? <p className="text-muted">{candidateId ? 'Put this candidate on a job first.' : 'There are no candidates to schedule. Add a candidate to a job first.'}</p> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={candidateId ? 'Job' : 'Candidate'} className="sm:col-span-2"><select className="input" required value={picked?.id ?? ''} onChange={(e) => { setApp(e.target.value); setRound(''); setAt(''); }}><option value="">Choose</option>{apps.map((a) => <option key={a.id} value={a.id}>{candidateId ? a.job : `${a.full_name}, ${a.job}`}</option>)}</select></Field>
          <Field label="Round" className="sm:col-span-2"><select className="input" required value={round} disabled={!picked} onChange={(e) => { setRound(e.target.value); setWho(''); setAt(''); }}><option value="">Choose</option>{rounds.map((x) => <option key={x.id} value={x.id} disabled={Boolean(why(x))}>{x.title}, {x.duration_minutes} min{why(x)}</option>)}</select></Field>
          {picked && rounds.length > 0 && rounds.every(why) && <p className="text-[.88rem] text-muted sm:col-span-2">No round is ready. <Link className="text-link" href={`/jobs/${picked.job_id}`}>Open the job</Link> and approve the questions for a round.</p>}
          {r && <TimePicker key={r.id} pool={r.interviewer_pool} minutes={r.duration_minutes} {...{ who, setWho, at, setAt }} />}
        </div>
      )}
    </Modal>
  );
}

export function RescheduleModal({ interview: iv, onClose, onSaved }: { interview: any; onClose: () => void; onSaved: () => void }) {
  const [who, setWho] = useState<string>(iv.interviewer_user_id ?? ''), [at, setAt] = useState(''), [reason, setReason] = useState(''), { busy, run } = useAction();
  const save = () => run(async () => { await post(`/interviews/${iv.id}/reschedule`, { starts_at: at, interviewer_user_id: who, reason }); await refresh(); onSaved(); }, 'New time saved. The candidate gets a new link.');
  return (
    <Modal title={`New time for ${iv.candidate}`} onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy} disabled={!who || !at}>Save new time</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TimePicker minutes={iv.duration_minutes} {...{ who, setWho, at, setAt }} />
        <Field label="Reason (optional)" className="sm:col-span-2"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
export const roundLine = (iv: any) => `${iv.round} · ${label(iv.interview_mode)} · ${iv.duration_minutes} min`;
