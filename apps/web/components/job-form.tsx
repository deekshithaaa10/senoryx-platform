'use client';
import { FileUp, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { patch, post, sendFile } from '@/lib/api';
import { label, lakh } from '@/lib/format';
import { Button, Field, Modal, Tags, useAction } from './ui';

const num = (s: string) => (s.trim() === '' ? null : Number(s));
const str = (n: unknown) => (n == null ? '' : String(n));
const START_ROUNDS = [{ title: 'Technical interview', interview_mode: 'human_video', interviewer_pool: 'internal', duration_minutes: 45, passing_score: 70 }, { title: 'Team interview', interview_mode: 'human_video', interviewer_pool: 'internal', duration_minutes: 45, passing_score: 70 }];
/** AI rounds join this list when AI interviews are switched on (S7). */
export const MODES: [string, string][] = [['human_video', 'Video with interviewer']];
export const POOLS: [string, string][] = [['internal', 'Our own team'], ['external', 'External experts'], ['either', 'Either']];
export const Options = ({ of }: { of: [string, string][] }) => <>{of.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</>;

/** Creates a job, or edits one when `job` is given. */
export function JobForm({ job, onClose, onSaved }: { job?: any; onClose: () => void; onSaved: (id: string) => void }) {
  const [step, setStep] = useState(job ? 1 : 0);
  const [f, setF] = useState({
    title: str(job?.title), department: str(job?.department), location: str(job?.location), work_mode: str(job?.work_mode), employment_type: job?.employment_type ?? 'full_time',
    min: str(job?.experience_min_yrs), max: str(job?.experience_max_yrs), ctcMin: job?.ctc_min_inr ? lakh(job.ctc_min_inr) : '', ctcMax: job?.ctc_max_inr ? lakh(job.ctc_max_inr) : '',
    positions: str(job?.positions_target ?? 1), benchmark: str(job?.benchmark_score ?? 75), jd: str(job?.jd_raw_text), must: (job?.must_have_skills ?? []) as string[], nice: (job?.nice_to_have_skills ?? []) as string[],
    urgency: job?.urgency ?? 'standard', target: str(job?.target_fill_date), status: job?.status ?? 'open',
  });
  const [rounds, setRounds] = useState<any[]>(START_ROUNDS), [readBy, setReadBy] = useState('');
  const { busy, run } = useAction(), file = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e?.target ? e.target.value : e });

  const fill = (r: any) => {
    setF((x) => ({
      ...x, jd: r.text, title: r.title ?? x.title, location: r.location ?? x.location, work_mode: r.work_mode ?? x.work_mode, must: r.must_have_skills, nice: r.nice_to_have_skills,
      min: str(r.experience_min_yrs), max: str(r.experience_max_yrs), ctcMin: r.ctc_min_inr ? lakh(r.ctc_min_inr) : '', ctcMax: r.ctc_max_inr ? lakh(r.ctc_max_inr) : '',
    }));
    setReadBy(r.read_by);
    setStep(1);
  };
  const read = (from?: File) => run(async () => fill(from ? await sendFile('/jobs/parse-jd', from) : await post('/jobs/parse-jd', { text: f.jd })));
  const save = () => run(async () => {
    const ctc = (s: string) => (num(s) == null ? null : Math.round(num(s)! * 100_000));
    const data = {
      title: f.title, department: f.department || null, location: f.location || null, work_mode: f.work_mode || null, employment_type: f.employment_type, experience_min_yrs: num(f.min), experience_max_yrs: num(f.max),
      ctc_min_inr: ctc(f.ctcMin), ctc_max_inr: ctc(f.ctcMax), positions_target: Number(f.positions), benchmark_score: Number(f.benchmark), jd_raw_text: f.jd.trim() || null, must_have_skills: f.must, nice_to_have_skills: f.nice,
      urgency: f.urgency, target_fill_date: f.target || null, status: f.status,
    };
    const r = job ? await patch(`/jobs/${job.id}`, { ...data, version: job.version }) : await post('/jobs', { ...data, rounds });
    onSaved(r.id ?? job.id);
  }, job ? 'Job saved.' : 'Job created.');
  const round = (i: number, k: string, v: any) => setRounds(rounds.map((r, n) => (n === i ? { ...r, [k]: v } : r)));

  if (step === 0) return (
    <Modal wide title="Create a job" onClose={onClose} onSubmit={() => read()} footer={<><Button kind="ghost" onClick={() => setStep(1)}>Fill it in myself</Button><Button kind="primary" type="submit" busy={busy} disabled={f.jd.trim().length < 20}><Sparkles size={16} />Read the description</Button></>}>
      <Field label="Job description" hint="The title, skills, experience, pay and location are picked out for you. You can change everything next."><textarea className="input" rows={12} value={f.jd} onChange={set('jd')} placeholder="Paste the job description here" /></Field>
      <div className="mt-3 flex items-center gap-3 text-[.9rem] text-muted"><Button size="sm" disabled={busy} onClick={() => file.current?.click()}><FileUp size={15} />Upload a file instead</Button>PDF, Word or text</div>
      <input ref={file} type="file" hidden accept=".pdf,.docx,.txt" onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
    </Modal>
  );
  return (
    <Modal wide title={job ? 'Edit job' : 'Check the details'} onClose={onClose} onSubmit={save} footer={<>{!job && <Button onClick={() => setStep(0)}>Back</Button>}<Button kind="primary" type="submit" busy={busy}>{job ? 'Save changes' : 'Create job'}</Button></>}>
      {readBy && <p className="mb-4 rounded-lg bg-panel2 px-3 py-2 text-[.88rem] text-muted">{readBy === 'ai' ? 'AI read the description and filled in these details.' : 'AI is not available, so these details were picked out by simple rules.'} Check them before you save.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Job title" className="sm:col-span-2"><input className="input" required minLength={2} value={f.title} onChange={set('title')} /></Field>
        <Field label="Department"><input className="input" value={f.department} onChange={set('department')} /></Field>
        <Field label="Location"><input className="input" value={f.location} onChange={set('location')} /></Field>
        <Field label="Work style"><select className="input" value={f.work_mode} onChange={set('work_mode')}><Options of={[['', 'Not set'], ['onsite', 'On site'], ['hybrid', 'Hybrid'], ['remote', 'Remote']]} /></select></Field>
        <Field label="Employment"><select className="input" value={f.employment_type} onChange={set('employment_type')}><Options of={[['full_time', 'Full time'], ['part_time', 'Part time'], ['contract', 'Contract'], ['internship', 'Internship']]} /></select></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="Experience from (years)"><input className="input" type="number" min={0} max={60} step="0.5" value={f.min} onChange={set('min')} /></Field><Field label="To (years)"><input className="input" type="number" min={0} max={60} step="0.5" value={f.max} onChange={set('max')} /></Field></div>
        <div className="grid grid-cols-2 gap-3"><Field label="Pay from (₹ lakh)"><input className="input" type="number" min={0} step="0.1" value={f.ctcMin} onChange={set('ctcMin')} /></Field><Field label="To (₹ lakh)"><input className="input" type="number" min={0} step="0.1" value={f.ctcMax} onChange={set('ctcMax')} /></Field></div>
        <Field label="Must-have skills" className="sm:col-span-2" hint="Press Enter after each one. The match score is based on these."><Tags value={f.must} onChange={set('must')} placeholder="React, SQL, Figma" /></Field>
        <Field label="Nice-to-have skills" className="sm:col-span-2"><Tags value={f.nice} onChange={set('nice')} placeholder="Docker, Hindi" /></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="Positions to fill"><input className="input" type="number" required min={1} value={f.positions} onChange={set('positions')} /></Field><Field label="Ranking target (0–100)"><input className="input" type="number" required min={0} max={100} value={f.benchmark} onChange={set('benchmark')} /></Field></div>
        <div className="grid grid-cols-2 gap-3"><Field label="Priority"><select className="input" value={f.urgency} onChange={set('urgency')}><Options of={[['standard', 'Standard'], ['urgent', 'Urgent']]} /></select></Field><Field label="Fill by"><input className="input" type="date" value={f.target} onChange={set('target')} /></Field></div>
        <Field label="Status"><select className="input" value={f.status} onChange={set('status')}><Options of={(job ? [job.status, ...job.moves] : ['draft', 'open']).map((s: string) => [s, label(s)])} /></select></Field>
        <Field label="Job description" className="sm:col-span-2" hint="A draft can wait for its description."><textarea className="input" required={!['draft', 'closed'].includes(f.status)} minLength={20} rows={6} value={f.jd} onChange={set('jd')} /></Field>
      </div>
      {!job && (
        <fieldset className="mt-6 border-t pt-5">
          <legend className="sr-only">Interview rounds</legend><h3 className="mb-3">Interview rounds</h3>
          <ol className="space-y-2.5">{rounds.map((r, i) => (
            <li key={i} className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1.5fr_1.2fr_110px_auto]">
              <input className="input" aria-label={`Round ${i + 1} name`} required minLength={2} value={r.title} onChange={(e) => round(i, 'title', e.target.value)} />
              <Button kind="ghost" size="icon" className="sm:order-last" aria-label={`Remove ${r.title}`} onClick={() => setRounds(rounds.filter((_, n) => n !== i))}><Trash2 size={16} /></Button>
              <select className="input" aria-label={`Round ${i + 1} type`} value={r.interview_mode} onChange={(e) => round(i, 'interview_mode', e.target.value)}><Options of={MODES} /></select>
              <select className="input" aria-label={`Round ${i + 1} length`} value={r.duration_minutes} onChange={(e) => round(i, 'duration_minutes', Number(e.target.value))}>{[20, 30, 45, 60, 90].map((n) => <option key={n} value={n}>{n} min</option>)}</select>
            </li>
          ))}</ol>
          {rounds.length < 8 && <Button size="sm" className="mt-3" onClick={() => setRounds([...rounds, { ...START_ROUNDS[0], title: `Round ${rounds.length + 1}` }])}><Plus size={15} />Add a round</Button>}
        </fieldset>
      )}
    </Modal>
  );
}
