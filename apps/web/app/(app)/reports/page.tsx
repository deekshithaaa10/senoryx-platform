'use client';
import { Download } from 'lucide-react';
import Link from 'next/link';
import { Card, Empty, Filters, Load, Metric, Metrics, PageHead, Pick, RowLink, Score, Status, Tabs, useParam, useTab } from '@/components/ui';
import { useApi } from '@/lib/api';
import { date, label } from '@/lib/format';

export default function Reports() {
  const [tab, setTab] = useTab('feedback'), [days, setDays] = useParam('days', '90'), [job, setJob] = useParam('job');
  const jobs = useApi<any[]>('/jobs'), cards = useApi<any[]>(`/scorecards?job_id=${job}`), sum = useApi(tab === 'numbers' ? `/reports/summary?days=${days}&job_id=${job}` : null);
  return (
    <>
      <PageHead title="Reports" sub="Interview feedback, decisions and how hiring is going." />
      <Tabs value={tab} onChange={setTab} tabs={[['feedback', 'Interview feedback', cards.data?.filter((s) => !s.human_reviewed_at).length], ['numbers', 'Numbers'], ['download', 'Downloads']]} />
      {tab !== 'download' && <Filters><Pick label="Job" value={job} onChange={setJob} options={[['', 'All jobs'], ...(jobs.data ?? []).map((j) => [j.id, j.title] as [string, string])]} />{tab === 'numbers' && <Pick label="Period" value={days} onChange={setDays} options={[['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']]} />}</Filters>}
      {tab === 'feedback' && <Load from={cards}>{(rows) => rows.length ? (
        <Card flush><table className="table"><thead><tr><th>Candidate</th><th>Round</th><th>Interviewer</th><th>Score</th><th>Recommendation</th><th>Decision</th></tr></thead><tbody>{rows.map((s) => (
          <RowLink key={s.id} href={`/reports/${s.id}`}><td><Link href={`/reports/${s.id}`} className="font-semibold">{s.candidate}</Link><div className="text-[.84rem] text-dim">{s.job}</div></td><td>{s.round}<div className="text-[.84rem] text-dim">{date(s.submitted_at)}</div></td><td>{s.reviewer}</td><td><Score v={s.overall_score} of={s.passing_score ?? undefined} /></td><td><Status v={s.recommendation} /></td><td>{s.decided_by ?? <span className="text-warn">Waiting for you</span>}</td></RowLink>
        ))}</tbody></table></Card>
      ) : <div className="card"><Empty title="No feedback yet" text="It shows here as soon as an interviewer sends it." /></div>}</Load>}
      {tab === 'numbers' && <Load from={sum}>{(d) => {
        const most = Math.max(1, ...d.funnel.stages.map((s: any) => s.now)), top = Math.max(1, ...d.weeks.map((w: any) => w.completed + w.missed)), done = d.weeks.reduce((n: number, w: any) => n + w.completed, 0), missed = d.weeks.reduce((n: number, w: any) => n + w.missed, 0);
        return (
          <>
            <Metrics><Metric label="Candidates" value={d.funnel.total} /><Metric label="Hired" value={d.funnel.stages.at(-1).now} /><Metric label="Not moving forward" value={d.funnel.rejected + d.funnel.withdrawn} note={d.funnel.withdrawn ? `${d.funnel.withdrawn} withdrew` : undefined} /><Metric label="Interviews finished" value={done} note={missed ? `${missed} cancelled or missed` : 'None missed'} /></Metrics>
            <div className="grid gap-5 lg:grid-cols-2">
              <Card title="Where candidates are now"><ul className="space-y-3">{d.funnel.stages.map((s: any) => <li key={s.stage} className="grid grid-cols-[92px_1fr_32px] items-center gap-3 text-[.9rem]"><span>{label(s.stage)}</span><span className="h-2.5 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full bg-[#2a86f0]" style={{ width: `${(s.now / most) * 100}%` }} /></span><b className="num text-right">{s.now}</b></li>)}</ul></Card>
              <Card title="Interviews each week" sub={job ? 'All jobs' : undefined}>
                <div className="flex h-44 items-end gap-1.5" role="img" aria-label={`${done} finished and ${missed} cancelled or missed over ${d.weeks.length} weeks`}>{d.weeks.map((w: any) => (
                  <div key={w.week} className="flex h-full flex-1 flex-col justify-end gap-0.5" title={`Week of ${date(w.week)}: ${w.completed} finished, ${w.missed} cancelled or missed`}>{w.completed + w.missed > 0 && <span className="num text-center text-[.74rem] text-muted">{w.completed + w.missed}</span>}{w.missed > 0 && <span className="rounded-t bg-[#e0885a]" style={{ height: `${(w.missed / top) * 80}%` }} />}<span className={`bg-[#2a86f0] ${w.missed ? '' : 'rounded-t'}`} style={{ height: w.completed ? `${(w.completed / top) * 80}%` : 2, opacity: w.completed ? 1 : 0.35 }} /></div>
                ))}</div>
                <div className="mt-2 flex justify-between text-[.78rem] text-dim"><span>{date(d.weeks[0].week)}</span><span>This week</span></div>
                <div className="mt-3 flex gap-5 text-[.84rem] text-muted"><span className="flex items-center gap-2"><i className="size-2.5 rounded-sm bg-[#2a86f0]" />Finished</span><span className="flex items-center gap-2"><i className="size-2.5 rounded-sm bg-[#e0885a]" />Cancelled or missed</span></div>
              </Card>
            </div>
            <Card title="Interviewers" sub={job ? 'All jobs' : undefined} flush className="mt-5">{d.interviewers.length ? <table className="table"><thead><tr><th>Name</th><th>Interviews</th><th>Feedback sent</th><th>Usual wait for feedback</th><th>Average score</th></tr></thead><tbody>{d.interviewers.map((i: any) => <tr key={i.interviewer}><td className="font-semibold">{i.interviewer}</td><td className="num">{i.interviews}</td><td className="num">{i.feedback_given} of {i.interviews}</td><td className="num">{i.avg_hours_to_feedback == null ? '' : `${i.avg_hours_to_feedback} hours`}</td><td className="num">{i.avg_score}</td></tr>)}</tbody></table> : <Empty title="No finished interviews in this period" />}</Card>
          </>
        );
      }}</Load>}
      {tab === 'download' && <Card title="Download as a spreadsheet" sub="CSV files open in Excel and Google Sheets. Each download is written to the activity history."><ul className="divide-y">{[['scorecards', 'Interview feedback', 'Scores, recommendations and comments'], ['candidates', 'Candidates', 'Contact details, job and stage'], ['funnel', 'Stages', 'How many candidates are at each stage'], ['interviewers', 'Interviewers', 'Interviews taken and time to feedback']].map(([k, t, d]) => <li key={k} className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0"><div><h3>{t}</h3><p className="text-muted">{d}</p></div><a className="btn" href={`/api/reports/export?type=${k}&days=365`}><Download size={16} />Download</a></li>)}</ul></Card>}
    </>
  );
}
