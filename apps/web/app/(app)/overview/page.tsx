'use client';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { ActivityList, Badge, Card, Empty, Load, Metric, Metrics, PageHead, RowLink, Status } from '@/components/ui';
import { useApi } from '@/lib/api';
import { count, label, when } from '@/lib/format';

const FLOW = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];

export default function Overview() {
  const me = useMe(), data = useApi('/overview', 30_000);
  return (
    <>
      <PageHead title={`Hello, ${me.full_name.split(' ')[0]}`} sub="Here is where hiring stands right now."><Link className="btn btn-primary" href="/jobs?new=1"><Plus size={17} />Create a job</Link></PageHead>
      <Load from={data} rows={6}>{(d) => {
        const at = Object.fromEntries(d.pipeline.map((p: any) => [p.stage, p.n])), most = Math.max(1, ...FLOW.map((s) => at[s] ?? 0));
        return (
          <>
            <Metrics>
              <Metric label="Open jobs" value={d.counts.open_jobs} note={count(d.counts.positions, 'position') + ' to fill'} href="/jobs" />
              <Metric label="Candidates" value={d.counts.candidates} note={`${d.counts.new_candidates} added this week`} href="/candidates" />
              <Metric label="Upcoming interviews" value={d.counts.scheduled} note={`${d.counts.today} today`} href="/interviews?tab=upcoming" />
              <Metric label="Tasks to do" value={d.counts.tasks} note={d.counts.overdue ? `${d.counts.overdue} overdue` : 'None overdue'} bad={d.counts.overdue > 0} href="/queue" />
            </Metrics>
            <div className="grid gap-5 xl:grid-cols-[1.55fr_1fr]">
              <div className="space-y-5">
                <Card title="Next interviews" action={<Link className="btn btn-sm" href="/interviews">See all</Link>} flush>
                  {d.upcoming.length ? (
                    <table className="table"><thead><tr><th>Candidate</th><th>When</th><th>Interviewer</th><th></th></tr></thead><tbody>
                      {d.upcoming.map((i: any) => (
                        <RowLink key={i.id} href={`/interviews/${i.id}`}>
                          <td><Link href={`/interviews/${i.id}`} className="font-semibold">{i.candidate}</Link><div className="text-[.84rem] text-dim">{i.job}</div></td>
                          <td className="whitespace-nowrap">{when(i.scheduled_start_at)}</td><td>{i.interviewer}</td><td className="text-right">{i.status === 'in_progress' && <Status v={i.status} />}</td>
                        </RowLink>
                      ))}
                    </tbody></table>
                  ) : <Empty title="No interviews booked" text="Open a candidate and choose a round to schedule one."><Link className="btn" href="/candidates">See candidates</Link></Empty>}
                </Card>
                <Card title="Latest activity" action={<Link className="btn btn-sm" href="/activity">See all</Link>}><ActivityList rows={d.activity} /></Card>
              </div>
              <div className="space-y-5">
                <Card title="Where candidates are">
                  <ul className="space-y-2.5">
                    {FLOW.map((s) => (
                      <li key={s}><Link href={`/candidates?stage=${s}`} className="grid grid-cols-[92px_1fr_28px] items-center gap-3 text-[.9rem] hover:text-link"><span>{label(s)}</span>
                        <span className="h-2 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full bg-[#2a86f0]" style={{ width: `${((at[s] ?? 0) / most) * 100}%` }} /></span><span className="num text-right font-semibold">{at[s] ?? 0}</span></Link></li>
                    ))}
                  </ul>
                </Card>
                <Card title="Needs attention" action={<Link className="btn btn-sm" href="/queue">Open queue</Link>}>
                  {d.tasks.length ? <ul className="divide-y">{d.tasks.map((t: any) => (
                    <li key={t.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"><Link href="/queue" className="min-w-0"><div className="font-medium">{t.title}</div><div className="text-[.84rem] text-dim">{t.due_at && `Due ${when(t.due_at)}`}</div></Link><Badge t={t.owner ? 'info' : 'warn'}>{t.owner?.split(' ')[0] ?? 'Nobody yet'}</Badge></li>
                  ))}</ul> : <p className="text-muted">Nothing is waiting.</p>}
                </Card>
              </div>
            </div>
          </>
        );
      }}</Load>
    </>
  );
}
