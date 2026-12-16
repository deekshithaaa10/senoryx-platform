'use client';
import { useState } from 'react';
import { mutate } from 'swr';
import { patch, post, sendFile, useApi } from '@/lib/api';
import { label, STAGES } from '@/lib/format';
import { Button, Field, Modal, Score, Tags, useAction } from './ui';

/** Adds a person (with an optional resume and job), or edits one when `person` is given. */
export function CandidateForm({ person, jobId = '', onClose, onSaved }: { person?: any; jobId?: string; onClose: () => void; onSaved: (id: string) => void }) {
  const s = (v: any) => (v == null ? '' : String(v));
  const [f, setF] = useState({ full_name: s(person?.full_name), email: s(person?.email), phone_e164: s(person?.phone_e164), current_location: s(person?.current_location), years: s(person?.total_experience_yrs), resume_summary: s(person?.resume_summary), skills: (person?.skills ?? []) as string[], job: jobId });
  const [resume, setResume] = useState<File | null>(null), jobs = useApi<any[]>(person ? null : '/jobs?status=open'), { busy, run } = useAction();
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e?.target ? e.target.value : e });
  const save = () => run(async () => {
    const data = { full_name: f.full_name, email: f.email, phone_e164: f.phone_e164.replace(/[\s-]/g, '') || null, current_location: f.current_location || null, total_experience_yrs: f.years === '' ? null : Number(f.years), resume_summary: f.resume_summary || null, skills: f.skills };
    const r = person ? await patch(`/candidates/${person.id}`, data) : await post('/candidates', { ...data, job_id: f.job || null });
    const id = r.id ?? person.id;
    if (resume) await sendFile(`/candidates/${id}/documents`, resume);
    await mutate((k) => typeof k === 'string' && /^\/(applications|candidates)/.test(k));
    onSaved(id);
  }, person ? 'Saved.' : 'Candidate added.');
  return (
    <Modal wide title={person ? 'Edit candidate' : 'Add a candidate'} onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>{person ? 'Save changes' : 'Add candidate'}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name"><input className="input" required minLength={2} value={f.full_name} onChange={set('full_name')} /></Field>
        <Field label="Email"><input className="input" type="email" required value={f.email} onChange={set('email')} /></Field>
        <Field label="Phone" hint="With the country code, like +91 98765 43210"><input className="input" type="tel" value={f.phone_e164} onChange={set('phone_e164')} /></Field>
        <Field label="Location"><input className="input" value={f.current_location} onChange={set('current_location')} /></Field>
        <Field label="Years of experience"><input className="input" type="number" min={0} max={60} step="0.5" value={f.years} onChange={set('years')} /></Field>
        {!person && <Field label="Job"><select className="input" value={f.job} onChange={set('job')}><option value="">No job yet</option>{jobs.data?.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</select></Field>}
        <Field label="Skills" className="sm:col-span-2" hint="Press Enter after each one. Skills found in the resume are added too."><Tags value={f.skills} onChange={set('skills')} /></Field>
        <Field label="Short summary" className="sm:col-span-2"><textarea className="input" rows={3} value={f.resume_summary} onChange={set('resume_summary')} /></Field>
        {!person && <Field label="Resume (PDF, Word or text)" className="sm:col-span-2"><input className="input" type="file" accept=".pdf,.docx,.txt" onChange={(e) => setResume(e.target.files?.[0] ?? null)} /></Field>}
      </div>
    </Modal>
  );
}

const FINAL = ['hired', 'rejected', 'withdrawn'];

/** Moves an application. It sends the version it read, so a move someone else made first is refused, and the list reloads either way (BR-5). */
export function StagePick({ app, onDone }: { app: { id: string; stage: string; version?: number }; onDone: () => void }) {
  const { busy, run } = useAction();
  const move = (stage: string) => run(async () => {
    try { await patch(`/applications/${app.id}`, { stage, version: app.version }); } finally { onDone(); }
  }, `Moved to ${label(stage).toLowerCase()}.`);
  return (
    <select aria-label="Stage" className="input !min-h-8 !w-auto !py-1 !text-[.86rem]" value={app.stage} disabled={busy || FINAL.includes(app.stage)} title={FINAL.includes(app.stage) ? 'This stage is final.' : undefined} onChange={(e) => move(e.target.value)}>
      {STAGES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
    </select>
  );
}

/** The match score and where it came from (EC-3, ERR-2). "Score with AI" asks AI again after it gave up. */
export function MatchScore({ app, onDone }: { app: { id: string; score: number | null; status: string; why?: string | null }; onDone?: () => void }) {
  const { busy, run } = useAction(), ai = useApi<{ candidates: boolean }>('/hiring-ai').data?.candidates; // hidden while AI is off (BR-13)
  const again = () => run(async () => { await post(`/applications/${app.id}/score`); onDone?.(); }, 'AI is scoring it again.');
  if (app.status === 'none') return <span className="text-dim" title="No resume text or skills to score yet">Not scored</span>;
  if (app.status === 'pending') return <span className="inline-flex items-center gap-1.5" title={app.why ?? ''}>{app.score != null && <Score v={app.score} />}<span className="text-[.84rem] text-dim">Being scored</span></span>;
  if (app.status === 'rules') return (
    <span className="inline-flex flex-wrap items-center gap-1.5" title={app.why ?? ''}>
      {app.score != null ? <><Score v={app.score} /><span className="text-[.84rem] text-dim">Skill rules</span></> : <span className="text-dim">Not scored</span>}
      {onDone && ai && <Button size="sm" busy={busy} onClick={again}>Score with AI</Button>}
    </span>
  );
  return <span title={app.why ?? ''}><Score v={app.score} /></span>;
}
