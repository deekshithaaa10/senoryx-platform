'use client';
import { ArrowDown, ArrowUp, Check as Tick, FileUp, Pencil, Plus, Sparkles, Trash2, UserPlus, Wand2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { CandidateForm, MatchScore, StagePick } from '@/components/candidate-form';
import { JobForm, MODES, Options, POOLS } from '@/components/job-form';
import { QuestionForm } from '@/components/question-form';
import { Badge, Button, Card, Check, Confirm, Empty, Facts, Field, Load, Modal, PageHead, RowLink, Score, SearchBox, Skills, Status, Tabs, Timeline, useAction, useTab } from '@/components/ui';
import { del, patch, post, put, sendFile, useApi } from '@/lib/api';
import { count, date, label, lakh } from '@/lib/format';

export default function JobPage() {
  const { id } = useParams<{ id: string }>(), job = useApi(`/jobs/${id}`);
  const [tab, setTab] = useTab('rounds'), [edit, setEdit] = useState(false), [add, setAdd] = useState(false);
  return (
    <Load from={job} rows={6}>{(j) => (
      <>
        <PageHead back={['/jobs', 'Jobs']} title={j.title} sub={<span className="flex flex-wrap items-center gap-2"><Status v={j.status} />{j.urgency === 'urgent' && <Badge t="bad">Urgent</Badge>}<span>{[j.department, j.location, label(j.work_mode)].filter(Boolean).join(' · ')}</span></span>}>
          {j.moves.length > 0 && <Button onClick={() => setEdit(true)}><Pencil size={15} />Edit job</Button>}<Button kind="primary" onClick={() => setAdd(true)}><UserPlus size={16} />Add a candidate</Button>
        </PageHead>
        {!j.moves.length && <p className="mb-4 rounded-lg bg-panel2 px-3 py-2 text-[.88rem] text-muted">This job is {j.status}, so it can no longer be changed.</p>}
        <Tabs value={tab} onChange={setTab} tabs={[['rounds', 'Rounds and questions', j.rounds.length], ['candidates', 'Candidates'], ['ranking', 'Ranking'], ['details', 'Details'], ['activity', 'Activity']]} />
        {tab === 'rounds' && <Rounds job={j} reload={() => job.mutate()} />}
        {tab === 'candidates' && <Candidates id={id} onAdd={() => setAdd(true)} />}
        {tab === 'ranking' && <Ranking id={id} />}
        {tab === 'details' && <Details job={j} reload={() => job.mutate()} />}
        {tab === 'activity' && <Timeline path={`/timeline/job/${id}`} />}
        {edit && <JobForm job={j} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); job.mutate(); }} />}
        {add && <CandidateForm jobId={id} onClose={() => setAdd(false)} onSaved={() => { setAdd(false); setTab('candidates'); }} />}
      </>
    )}</Load>
  );
}

function Rounds({ job, reload }: { job: any; reload: () => void }) {
  const [editing, setEditing] = useState<any>(null), [remove, setRemove] = useState<any>(null), [ask, setAsk] = useState<any>(null), [bank, setBank] = useState<any>(null);
  const { busy, run } = useAction(), open = job.moves.length > 0, aiJobs = useApi<{ jobs: boolean }>('/hiring-ai').data?.jobs; // hidden while AI is off (BR-11)
  const act = (fn: () => Promise<any>, done?: any) => run(fn, done).then((r) => { if (r !== undefined) reload(); return r; });
  const move = (i: number, by: number) => { const ids = job.rounds.map((r: any) => r.id); [ids[i], ids[i + by]] = [ids[i + by], ids[i]]; act(() => put(`/jobs/${job.id}/rounds/order`, { ids })); };
  return (
    <div className="space-y-5">
      {job.rounds.map((r: any, i: number) => {
        const ai = r.interview_mode !== 'human_video', waiting = r.questions.filter((q: any) => q.review_status === 'suggested').length, editable = open && r.kit_status !== 'approved';
        return (
          <Card key={r.id} title={<>{i + 1}. {r.title}</>} sub={<>{label(r.interview_mode)} · {r.duration_minutes} min · Pass at {r.passing_score}{!ai && ` · ${POOLS.find(([k]) => k === r.interviewer_pool)?.[1]}`}</>}
            action={<><Status v={r.kit_status} />{open && <>
              <Button kind="ghost" size="icon" aria-label="Move up" disabled={!i || busy} onClick={() => move(i, -1)}><ArrowUp size={16} /></Button><Button kind="ghost" size="icon" aria-label="Move down" disabled={i === job.rounds.length - 1 || busy} onClick={() => move(i, 1)}><ArrowDown size={16} /></Button>
              <Button kind="ghost" size="icon" aria-label={`Edit ${r.title}`} onClick={() => setEditing(r)}><Pencil size={16} /></Button>{!r.interviews && <Button kind="ghost" size="icon" aria-label={`Remove ${r.title}`} onClick={() => setRemove({ kind: 'round', ...r })}><Trash2 size={16} /></Button>}</>}</>}>
            {ai && <p className="mb-3 rounded-lg bg-panel2 px-3 py-2 text-[.88rem] text-muted">AI interviews are not switched on yet. You can prepare the questions now, or change this round to a video interview.</p>}
            {open && !r.interviews && r.suggested_passing_score != null && (
              <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-panel2 px-3 py-2 text-[.88rem]"><span className="min-w-0 flex-1"><b>AI suggests passing at {r.suggested_passing_score}.</b> {r.suggested_passing_reason}</span>
                {r.suggested_passing_score === r.passing_score ? <span className="text-muted">Same as now</span> : <Button size="sm" disabled={busy} onClick={() => act(() => patch(`/rounds/${r.id}`, { passing_score: r.suggested_passing_score }), 'Pass mark changed.')}>Use {r.suggested_passing_score}</Button>}</div>
            )}
            {r.questions.length ? (
              <ol className="divide-y">{r.questions.map((q: any, n: number) => (
                <li key={q.id} className="flex gap-3 py-3 first:pt-0"><span className="num w-5 shrink-0 text-dim">{n + 1}</span>
                  <details className="min-w-0 flex-1"><summary className="font-medium marker:text-dim">{q.question_text}</summary><div className="prose-text mt-2 text-[.9rem] text-muted"><b className="text-fg">A good answer:</b> {q.sample_answer || 'Not written yet.'}{q.scoring_rubric && <><br /><b className="text-fg">How to score:</b> {q.scoring_rubric}</>}</div></details>
                  {q.review_status === 'suggested' && <span><Badge t="warn">AI suggestion</Badge></span>}<span className="hidden sm:block"><Badge>{label(q.question_type)}</Badge></span>{editable && <span className="flex shrink-0 items-start">{q.review_status === 'suggested' && <Button kind="ghost" size="icon" className="-mt-1.5" disabled={busy} aria-label="Accept question" title="Accept" onClick={() => act(() => patch(`/questions/${q.id}`, { review_status: 'accepted' }), 'Question accepted.')}><Tick size={16} /></Button>}<Button kind="ghost" size="icon" className="-mt-1.5" aria-label="Edit question" onClick={() => setAsk({ round: r, question: q })}><Pencil size={15} /></Button><Button kind="ghost" size="icon" className="-mt-1.5" aria-label="Remove question" onClick={() => setRemove({ kind: 'question', ...q })}><Trash2 size={15} /></Button></span>}</li>
              ))}</ol>
            ) : <p className="text-muted">No questions yet. Interviewers see these during the call.</p>}
            {open && <div className="mt-4 flex flex-wrap gap-2">
              {editable && <>{aiJobs && <Button size="sm" disabled={busy} title="Writes questions for this round from the job description. You choose which to keep." onClick={() => act(() => post(`/rounds/${r.id}/generate-questions`), (x: any) => `AI suggested ${count(x.questions.length, 'question')}. Accept the ones you want.`)}><Sparkles size={15} />Generate with AI</Button>}<Button size="sm" disabled={busy} title="Picks questions from the question bank that fit this job’s skills" onClick={() => act(() => post(`/rounds/${r.id}/suggest`), (x: any) => (x.added ? `Added ${count(x.added, 'question')} from the bank.` : 'No more matching questions in the bank.'))}><Wand2 size={15} />Suggest from the bank</Button>
              <Button size="sm" onClick={() => setBank(r)}>Choose from the bank</Button><Button size="sm" onClick={() => setAsk({ round: r })}><Plus size={15} />Write a question</Button></>}
              <span className="flex-1" />
              {r.questions.length > 0 && r.kit_status === 'draft' && <Button size="sm" disabled={busy} onClick={() => act(() => patch(`/rounds/${r.id}`, { kit_status: 'in_review' }), 'Sent for approval.')}>Ask for approval</Button>}
              {waiting > 0 && editable && <span className="self-center text-[.84rem] text-muted">Accept or remove {count(waiting, 'AI suggestion')} first</span>}
              {r.questions.length > 0 && r.kit_status !== 'approved' && <Button size="sm" kind="primary" disabled={busy || waiting > 0} onClick={() => act(() => patch(`/rounds/${r.id}`, { kit_status: 'approved' }), 'Questions approved.')}>Approve questions</Button>}
              {r.kit_status === 'approved' && (r.interviews ? <span className="text-[.88rem] text-muted">Interviews are booked, so only the round’s name can change.</span> : <Button size="sm" kind="ghost" disabled={busy} onClick={() => act(() => patch(`/rounds/${r.id}`, { kit_status: 'draft' }), 'Back to draft.')}>Back to draft</Button>)}
            </div>}
          </Card>
        );
      })}
      {!job.rounds.length && <div className="card"><Empty title="No rounds yet" text="Add the first interview round to start scheduling." /></div>}
      {open && <Button onClick={() => setEditing({ title: '', interview_mode: 'human_video', interviewer_pool: 'internal', duration_minutes: 45, passing_score: 70 })}><Plus size={16} />Add a round</Button>}
      {editing && <RoundForm jobId={job.id} round={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {ask && <QuestionForm path={ask.question ? `/questions/${ask.question.id}` : `/rounds/${ask.round.id}/questions`} question={ask.question} onClose={() => setAsk(null)} onSaved={() => { setAsk(null); reload(); }} />}
      {bank && <BankPicker round={bank} skills={job.must_have_skills} onClose={() => setBank(null)} onSaved={() => { setBank(null); reload(); }} />}
      {remove && <Confirm danger busy={busy} title={remove.kind === 'round' ? `Remove ${remove.title}?` : 'Remove this question?'} text={remove.kind === 'round' ? 'Its questions are removed too. A round that already has interviews cannot be removed.' : remove.question_text} action="Remove" onClose={() => setRemove(null)} onYes={() => act(() => del(`/${remove.kind}s/${remove.id}`).then(() => true), 'Removed.').then(() => setRemove(null))} />}
    </div>
  );
}

function RoundForm({ jobId, round, onClose, onSaved }: { jobId: string; round: any; onClose: () => void; onSaved: () => void }) {
  const [r, set] = useState(round), { busy, run } = useAction();
  const save = () => run(async () => {
    const data = round.interviews ? { title: r.title } : { title: r.title, interview_mode: r.interview_mode, interviewer_pool: r.interviewer_pool ?? 'internal', duration_minutes: Number(r.duration_minutes), passing_score: Number(r.passing_score) };
    await (round.id ? patch(`/rounds/${round.id}`, data) : post(`/jobs/${jobId}/rounds`, data)); onSaved();
  }, 'Round saved.');
  return (
    <Modal title={round.id ? 'Edit round' : 'Add a round'} onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy}>Save round</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2"><input className="input" required minLength={2} value={r.title} onChange={(e) => set({ ...r, title: e.target.value })} /></Field>
        {round.interviews ? <p className="text-muted sm:col-span-2">Interviews are booked for this round, so only its name can change.</p> : <>
        <Field label="Type"><select className="input" value={r.interview_mode} onChange={(e) => set({ ...r, interview_mode: e.target.value })}><Options of={round.interview_mode === 'human_video' ? MODES : [...MODES, [round.interview_mode, label(round.interview_mode)]]} /></select></Field>
        <Field label="Who interviews"><select className="input" value={r.interviewer_pool ?? 'internal'} onChange={(e) => set({ ...r, interviewer_pool: e.target.value })}><Options of={POOLS} /></select></Field>
        <Field label="Length (minutes)"><input className="input" type="number" required min={10} max={90} value={r.duration_minutes} onChange={(e) => set({ ...r, duration_minutes: e.target.value })} /></Field>
        <Field label="Score to pass (0–100)"><input className="input" type="number" required min={0} max={100} value={r.passing_score} onChange={(e) => set({ ...r, passing_score: e.target.value })} /></Field>
        </>}
      </div>
    </Modal>
  );
}

function BankPicker({ round, skills, onClose, onSaved }: { round: any; skills: string[]; onClose: () => void; onSaved: () => void }) {
  const [search, setSearch] = useState(''), [ids, setIds] = useState<string[]>([]);
  const list = useApi<any[]>(`/question-bank?search=${encodeURIComponent(search)}`), { busy, run } = useAction();
  const used = new Set(round.questions.map((q: any) => q.question_text)), low = skills.map((s) => s.toLowerCase());
  const fit = (q: any) => q.skill_tags.filter((t: string) => low.includes(t.toLowerCase())).length;
  return (
    <Modal wide title="Choose from the question bank" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!ids.length} onClick={() => run(async () => { await post(`/rounds/${round.id}/questions`, { bank_ids: ids }); onSaved(); }, `Added ${count(ids.length, 'question')}.`)}>Add {ids.length || ''}</Button></>}>
      <div className="mb-4 flex"><SearchBox value={search} onChange={setSearch} placeholder="Search questions or skills" /></div>
      <Load from={list}>{(rows) => {
        const open = rows.filter((q) => q.is_active && !used.has(q.question_text)).sort((a, b) => fit(b) - fit(a));
        return open.length ? <ul className="space-y-3">{open.map((q) => <li key={q.id}><Check checked={ids.includes(q.id)} onChange={(v) => setIds(v ? [...ids, q.id] : ids.filter((x) => x !== q.id))}><span className="block font-medium">{q.question_text}</span><span className="text-[.84rem] text-dim">{[label(q.question_type), label(q.difficulty), ...q.skill_tags].join(' · ')}</span></Check></li>)}</ul> : <p className="text-muted">Nothing left to add that matches.</p>;
      }}</Load>
    </Modal>
  );
}

function Candidates({ id, onAdd }: { id: string; onAdd: () => void }) {
  const list = useApi<any[]>(`/applications?job_id=${id}`);
  return (
    <Load from={list}>{(rows) => rows.length ? (
      <Card flush><table className="table"><thead><tr><th>Candidate</th><th>Skill match</th><th>Stage</th><th>Latest interview</th></tr></thead><tbody>
        {rows.map((a) => (
          <RowLink key={a.id} href={`/candidates/${a.candidate_id}`}>
            <td><Link href={`/candidates/${a.candidate_id}`} className="font-semibold">{a.full_name}</Link><div className="text-[.84rem] text-dim">{a.email}</div></td>
            <td><MatchScore app={{ id: a.id, score: a.ai_match_score, status: a.ai_match_status, why: a.ai_match_rationale }} onDone={() => list.mutate()} /></td><td><StagePick app={a} onDone={() => list.mutate()} /></td>
            <td>{a.interview_id ? <Link className="text-link" href={`/interviews/${a.interview_id}`}>{a.round}</Link> : <span className="text-dim">None yet</span>}{a.interview_id && <div className="text-[.84rem] text-dim">{label(a.interview_status)}</div>}</td>
          </RowLink>
        ))}
      </tbody></table></Card>
    ) : <div className="card"><Empty title="No candidates yet" text="Add someone by hand, or import a list from a spreadsheet."><Button kind="primary" onClick={onAdd}>Add a candidate</Button><Link className="btn" href="/candidates?import=1">Import a list</Link></Empty></div>}</Load>
  );
}

const WEIGHTS = [['technical_weight_pct', 'Technical and problem solving'], ['behavioral_weight_pct', 'Behaviour and role fit'], ['communication_weight_pct', 'Communication'], ['ai_screening_weight_pct', 'Skill match with the resume']] as const;
function Ranking({ id }: { id: string }) {
  const data = useApi(`/jobs/${id}/scoreboard`), [w, setW] = useState<any>(null), { busy, run } = useAction();
  const total = w ? WEIGHTS.reduce((n, [k]) => n + Number(w[k] || 0), 0) : 100;
  const save = () => run(async () => { await put(`/jobs/${id}/scoreboard-config`, Object.fromEntries([...WEIGHTS.map(([k]) => k), 'min_pass_score'].map((k) => [k, Number(w[k])]))); await data.mutate(); setW(null); }, 'Ranking updated.');
  return (
    <Load from={data}>{(d) => (
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_340px]">
        <Card title="Ranking" sub="Candidates with interview feedback, best total first." flush>
          {d.entries.length ? <table className="table"><thead><tr><th>Rank</th><th>Candidate</th><th>Total</th><th>Interviews</th><th>Skill match</th><th>Verdict</th></tr></thead><tbody>
            {d.entries.map((e: any) => (
              <tr key={e.id}><td className="num font-semibold">{e.rank_position}</td><td><Link className="font-semibold hover:text-link" href={e.scorecard_id ? `/reports/${e.scorecard_id}` : `/candidates/${e.candidate_id}`}>{e.candidate}</Link><div className="text-[.84rem] text-dim">{label(e.stage)}</div></td><td><Score v={e.weighted_total_score} of={d.config.min_pass_score} /></td><td className="num">{Math.round(e.human_round_avg_score)}<span className="text-dim"> · {count(e.rounds_completed, 'round')}</span></td><td className="num">{e.ai_match_score == null ? '' : Math.round(e.ai_match_score)}</td><td><Status v={e.final_verdict} /></td></tr>
            ))}
          </tbody></table> : <Empty title="Nobody is ranked yet" text="Candidates appear here once an interviewer sends feedback." />}
        </Card>
        <Card title="What counts" action={!w && <Button size="sm" onClick={() => setW(d.config)}>Change</Button>}>
          {w ? <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
            {WEIGHTS.map(([k, t]) => <Field key={k} label={`${t} (%)`}><input className="input" type="number" min={0} max={100} required value={w[k]} onChange={(e) => setW({ ...w, [k]: e.target.value })} /></Field>)}
            <Field label="Score to pass"><input className="input" type="number" min={0} max={100} required value={w.min_pass_score} onChange={(e) => setW({ ...w, min_pass_score: e.target.value })} /></Field>
            <p className={total === 100 ? 'text-muted' : 'text-bad'}>Adds up to {total}%{total !== 100 && '. It must be 100%.'}</p>
            <div className="flex gap-2"><Button kind="primary" type="submit" busy={busy} disabled={total !== 100}>Save</Button><Button onClick={() => setW(null)}>Cancel</Button></div>
          </form> : <Facts rows={[...WEIGHTS.map(([k, t]) => [t, <b key={k} className="num">{d.config[k]}%</b>] as [string, any]), ['Score to pass', <b key="p" className="num">{d.config.min_pass_score}</b>]]} />}
        </Card>
      </div>
    )}</Load>
  );
}

function Details({ job: j, reload }: { job: any; reload: () => void }) {
  const file = useRef<HTMLInputElement>(null), { busy, run } = useAction(), [better, setBetter] = useState<string | null>(null), editable = j.moves.length > 0;
  const aiJobs = useApi<{ jobs: boolean }>('/hiring-ai').data?.jobs; // hidden while AI is off (BR-11)
  const improve = () => run(async () => setBetter((await post(`/jobs/${j.id}/enhance-description`)).description));
  const keep = () => run(async () => { await patch(`/jobs/${j.id}`, { jd_raw_text: better, version: j.version }); setBetter(null); reload(); }, 'Description saved.');
  const range = (a: any, b: any, f: (n: any) => any = (n) => n) => (a == null && b == null ? null : a == null ? `Up to ${f(b)}` : b == null ? `From ${f(a)}` : `${f(a)} to ${f(b)}`);
  const exp = range(j.experience_min_yrs, j.experience_max_yrs), pay = range(j.ctc_min_inr, j.ctc_max_inr, lakh);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[1fr_380px]">
      {better != null && (
        <Modal wide title="Improved description" onClose={() => setBetter(null)} onSubmit={keep} footer={<><Button onClick={() => setBetter(null)}>Discard</Button><Button kind="primary" type="submit" busy={busy}>Use this description</Button></>}>
          <Field label="AI’s version" hint="Check that no requirement was added or lost. You can edit it before you use it."><textarea className="input" required minLength={20} rows={12} value={better} onChange={(e) => setBetter(e.target.value)} /></Field>
          <h3 className="mb-2 mt-5">What you have now</h3><div className="prose-text text-muted">{j.jd_raw_text}</div>
        </Modal>
      )}
      <Card title="Job description" action={editable && aiJobs && j.jd_raw_text && <Button size="sm" busy={busy} onClick={improve}><Sparkles size={15} />Improve with AI</Button>}>{j.jd_raw_text ? <div className="prose-text">{j.jd_raw_text}</div> : <p className="text-muted">No description yet. Add one before opening the job, or attach a file to fill it in.</p>}</Card>
      <div className="space-y-5">
        <Card title="At a glance"><Facts rows={[['Employment', label(j.employment_type)], ['Experience', exp && `${exp} years`], ['Pay', pay && `₹${pay} lakh a year`], ['Positions', j.positions_target], ['Ranking target', j.benchmark_score], ['Fill by', j.target_fill_date && date(j.target_fill_date)], ['Created', date(j.created_at)]]} /></Card>
        <Card title="Must-have skills"><Skills list={j.must_have_skills} />{j.nice_to_have_skills.length > 0 && <><h3 className="mb-2 mt-5">Nice to have</h3><Skills list={j.nice_to_have_skills} /></>}</Card>
        <Card title="Files" action={editable && <Button size="sm" busy={busy} onClick={() => file.current?.click()}><FileUp size={15} />Add a file</Button>}>
          {j.documents.length ? <ul className="space-y-2">{j.documents.map((d: any) => <li key={d.id}><a className="break-all text-link" href={`/api/job-documents/${d.id}`}>{d.file_name}</a>{d.parse_status === 'failed' && <div className="text-[.84rem] text-dim">No text could be read from this file.</div>}</li>)}</ul> : <p className="text-muted">No files.</p>}
          <input ref={file} type="file" hidden accept=".pdf,.docx,.txt" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) run(async () => { await sendFile(`/jobs/${j.id}/documents`, x); reload(); }, 'File added.'); }} />
        </Card>
      </div>
    </div>
  );
}
