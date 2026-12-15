'use client';
import { FileUp, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CandidateForm, MatchScore, StagePick } from '@/components/candidate-form';
import { Button, Card, Empty, Field, Filters, Load, Modal, PageHead, Pick, RowLink, SearchBox, Skills, Status, useAction, useParam } from '@/components/ui';
import { api, post, useApi } from '@/lib/api';
import { label, STAGES } from '@/lib/format';

const BOARD = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];

export default function Candidates() {
  const [search, setSearch] = useParam('search'), [stage, setStage] = useParam('stage'), [job, setJob] = useParam('job'), [view, setView] = useParam('view', 'list'), [isNew, setNew] = useParam('new'), [importing, setImport] = useParam('import');
  const router = useRouter(), jobs = useApi<any[]>('/jobs');
  const list = useApi<any[]>(`/candidates?search=${encodeURIComponent(search)}&stage=${view === 'board' ? '' : stage}&job_id=${job}`);
  return (
    <>
      <PageHead title="Candidates" sub="Everyone you are talking to, and where they are."><Button onClick={() => setImport('1')}><FileUp size={16} />Import a list</Button><Button kind="primary" onClick={() => setNew('1')}><UserPlus size={17} />Add a candidate</Button></PageHead>
      <Filters>
        <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or skill" />
        <Pick label="Job" value={job} onChange={setJob} options={[['', 'Any job'], ...(jobs.data ?? []).map((j) => [j.id, j.title] as [string, string])]} />
        {view !== 'board' && <Pick label="Stage" value={stage} onChange={setStage} options={[['', 'Any stage'], ...STAGES.map((s) => [s, label(s)] as [string, string])]} />}
        <Pick label="View" value={view} onChange={setView} options={[['list', 'List'], ['board', 'Board']]} />
      </Filters>
      <Load from={list}>{(rows) => !rows.length ? <div className="card"><Empty title={search || stage || job ? 'No candidates match' : 'No candidates yet'} text={search || stage || job ? 'Try a different word, job or stage.' : 'Add one person, or import a list from a spreadsheet.'} /></div>
        : view === 'board' ? <Board rows={rows} job={job} reload={() => list.mutate()} /> : (
          <Card flush><table className="table"><thead><tr><th>Candidate</th><th>Skills</th><th>Job</th><th>Skill match</th><th>Stage</th></tr></thead><tbody>
            {rows.map((p) => {
              const a = p.applications.find((x: any) => (!job || x.job_id === job) && (!stage || x.stage === stage)) ?? p.applications[0];
              return (
                <RowLink key={p.id} href={`/candidates/${p.id}`}>
                  <td><Link href={`/candidates/${p.id}`} className="font-semibold">{p.full_name}</Link><div className="text-[.84rem] text-dim">{[p.current_location, p.total_experience_yrs != null && `${p.total_experience_yrs} yrs`].filter(Boolean).join(' · ')}</div></td>
                  <td className="max-w-72"><Skills list={p.skills} max={3} /></td><td>{a ? a.job : <span className="text-dim">No job yet</span>}{p.applications.length > 1 && <div className="text-[.84rem] text-dim">and {p.applications.length - 1} more</div>}</td>
                  <td>{a && <MatchScore app={{ id: a.id, score: a.match, status: a.match_status }} />}</td><td>{a && <Status v={a.stage} />}</td>
                </RowLink>
              );
            })}
          </tbody></table></Card>
        )}</Load>
      {isNew && <CandidateForm jobId={job} onClose={() => setNew('')} onSaved={(id) => router.push(`/candidates/${id}`)} />}
      {importing && <Import jobs={jobs.data ?? []} onClose={() => setImport('')} onDone={() => list.mutate()} />}
    </>
  );
}

function Board({ rows, job, reload }: { rows: any[]; job: string; reload: () => void }) {
  const cards = rows.flatMap((p) => p.applications.filter((a: any) => !job || a.job_id === job).map((a: any) => ({ ...a, person: p })));
  return (
    <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-3 sm:-mx-7 sm:px-7">
      {BOARD.map((s) => {
        const here = cards.filter((a) => a.stage === s);
        return (
          <section key={s} className="w-60 shrink-0" aria-label={label(s)}>
            <h2 className="mb-2 flex justify-between px-1">{label(s)}<span className="num text-dim">{here.length}</span></h2>
            <div className="min-h-24 space-y-2 rounded-xl bg-panel2 p-2">
              {here.map((a) => (
                <article key={a.id} className="card p-3"><Link href={`/candidates/${a.person.id}`} className="font-semibold hover:text-link">{a.person.full_name}</Link><p className="mb-2.5 text-[.84rem] text-dim">{a.job}</p><div className="flex items-center justify-between gap-2"><StagePick app={a} onDone={reload} /><MatchScore app={{ id: a.id, score: a.match, status: a.match_status }} /></div></article>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Import({ jobs, onClose, onDone }: { jobs: any[]; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState(''), [name, setName] = useState('pasted.csv'), [job, setJob] = useState(''), [out, setOut] = useState<any>(null), { busy, run } = useAction();
  const go = () => run(async () => { setOut(await post('/candidates/import-csv', { text, file_name: name, job_id: job || null })); onDone(); });
  // If the answer was lost (a dropped connection, a closed tab), the import may still have finished (AC-11).
  const last = () => run(async () => setOut(await api('/candidates/import-csv/latest')));
  if (out) return (
    <Modal wide title="Import finished" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <p className="mb-4 text-muted"><b className="text-fg">{out.created_count}</b> new, <b className="text-fg">{out.reused_count}</b> already known, <b className="text-fg">{out.skipped_count}</b> skipped, out of {out.total_rows} rows.</p>
      <div className="overflow-x-auto"><table className="table"><thead><tr><th>Row</th><th>Result</th><th>Candidate</th></tr></thead><tbody>{out.rows.map((r: any) => <tr key={r.row}><td className="num">{r.row}</td><td><Status v={r.outcome} />{r.error && <div className="mt-1 text-[.84rem] text-dim">{r.error}</div>}</td><td>{r.candidate_id ? <Link className="text-link" href={`/candidates/${r.candidate_id}`}>Open</Link> : null}</td></tr>)}</tbody></table></div>
    </Modal>
  );
  return (
    <Modal wide title="Import a list" onClose={onClose} onSubmit={go} footer={<><Button onClick={last} disabled={busy}>See my last import</Button><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" busy={busy} disabled={!text.trim()}>Import</Button></>}>
      <div className="space-y-4">
        <p className="text-muted">Save your spreadsheet as CSV (UTF-8), up to 2,000 rows. It needs a name and an email column. Phone, experience, location and summary are used if they are there.</p>
        <Field label="CSV file"><input className="input" type="file" accept=".csv,text/csv" onChange={async (e) => { const x = e.target.files?.[0]; if (x) { setName(x.name); setText(await x.text()); } }} /></Field>
        <Field label="Or paste the rows"><textarea className="input font-mono !text-[.78rem]" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={'name,email,phone,experience,location,summary\nAsha Nair,asha@example.com,+919876543210,4,Kochi,React and Node.js'} /></Field>
        <Field label="Add them to a job" hint="Only open jobs take new candidates."><select className="input" value={job} onChange={(e) => setJob(e.target.value)}><option value="">No job yet</option>{jobs.filter((j) => j.status === 'open').map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</select></Field>
      </div>
    </Modal>
  );
}
