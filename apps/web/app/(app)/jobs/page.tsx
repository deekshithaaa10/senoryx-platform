'use client';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { JobForm } from '@/components/job-form';
import { Badge, Button, Card, Empty, Filters, Load, PageHead, Pick, RowLink, SearchBox, Status, useParam } from '@/components/ui';
import { useApi } from '@/lib/api';
import { count, date, label } from '@/lib/format';

export default function Jobs() {
  const [search, setSearch] = useParam('search'), [status, setStatus] = useParam('status'), [isNew, setNew] = useParam('new');
  const router = useRouter(), jobs = useApi<any[]>(`/jobs?search=${encodeURIComponent(search)}&status=${status}`);
  return (
    <>
      <PageHead title="Jobs" sub="Each job has its own rounds, questions and candidates."><Button kind="primary" onClick={() => setNew('1')}><Plus size={17} />Create a job</Button></PageHead>
      <Filters><SearchBox value={search} onChange={setSearch} placeholder="Search jobs" /><Pick label="Status" value={status} onChange={setStatus} options={[['', 'Any status'], ['open', 'Open'], ['draft', 'Draft'], ['paused', 'Paused'], ['filled', 'Filled'], ['closed', 'Closed']]} /></Filters>
      <Load from={jobs}>{(rows) => rows.length ? (
        <Card flush><table className="table"><thead><tr><th>Job</th><th>Status</th><th>Candidates</th><th>Filled</th><th>Rounds</th><th>Fill by</th></tr></thead><tbody>
          {rows.map((j) => (
            <RowLink key={j.id} href={`/jobs/${j.id}`}>
              <td><Link href={`/jobs/${j.id}`} className="font-semibold">{j.title}</Link><div className="text-[.84rem] text-dim">{[j.department, j.location, label(j.work_mode)].filter(Boolean).join(' · ')}</div></td>
              <td><div className="flex gap-1.5"><Status v={j.status} />{j.urgency === 'urgent' && j.status === 'open' && <Badge t="bad">Urgent</Badge>}</div></td>
              <td className="num">{j.candidates}</td><td className="num">{j.hired} of {j.positions_target}</td>
              <td><span title={j.rounds.map((r: any) => r.title).join(', ')}>{count(j.rounds.length, 'round')}</span><div className="text-[.84rem] text-dim">{count(j.questions, 'question')}</div></td>
              <td className="whitespace-nowrap">{j.target_fill_date ? date(j.target_fill_date) : <span className="text-dim">No date</span>}</td>
            </RowLink>
          ))}
        </tbody></table></Card>
      ) : <div className="card"><Empty title={search || status ? 'No jobs match' : 'No jobs yet'} text={search || status ? 'Try a different word or status.' : 'Paste a job description and the details are filled in for you.'}>{!search && !status && <Button kind="primary" onClick={() => setNew('1')}>Create a job</Button>}</Empty></div>}</Load>
      {isNew && <JobForm onClose={() => setNew('')} onSaved={(id) => router.push(`/jobs/${id}`)} />}
    </>
  );
}
