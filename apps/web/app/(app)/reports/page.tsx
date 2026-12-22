'use client';
import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { useMe } from '@/components/shell';
import { Button, Card, Empty, Filters, Load, Metric, Metrics, PageHead, Pick, RowLink, Score, Status, Tabs, useParam, useTab } from '@/components/ui';
import { useApi } from '@/lib/api';
import { KIND_NAMES, QUICK_PICKS, count, date, isoDay, label, monthName, pickOf, quickRange, rangeProblem, rupees, time } from '@/lib/format';

export default function Reports() {
  const me = useMe(), admin = me.role === 'org_admin';
  const [tab, setTab] = useTab('feedback'), [job, setJob] = useParam('job');
  // Dates chosen by hand are `from` and `to`; a quick pick or an old link is `days` (S12 section 3).
  const [from, setFrom] = useParam('from'), [to, setTo] = useParam('to'), [days, setDays] = useParam('days');
  const today = isoDay(), r = from || to ? { from, to } : quickRange(days || '90', today);
  const choose = (f: string, t: string) => { setDays(''); setFrom(f); setTo(t); };
  const pickQuick = (p: string) => { if (!p) return; setFrom(''); setTo(''); const n = String(QUICK_PICKS[p as keyof typeof QUICK_PICKS]); setDays(n === '90' ? '' : n); };
  const problem = rangeProblem(r.from, r.to), dated = tab !== 'feedback';
  const q = `from=${r.from}&to=${r.to}&job_id=${job}`;
  const jobs = useApi<any[]>('/jobs'), cards = useApi<any[]>(`/scorecards?job_id=${job}`), sum = useApi(tab === 'numbers' && !problem ? `/reports/summary?${q}` : null);
  const jobName = jobs.data?.find((j) => j.id === job)?.title;

  // The printed heading says when it was printed, also when the browser's own Print is used.
  const [printedAt, setPrintedAt] = useState(() => new Date());
  useEffect(() => { const now = () => flushSync(() => setPrintedAt(new Date())); addEventListener('beforeprint', now); return () => removeEventListener('beforeprint', now); }, []);

  return (
    <>
      <div className="print:hidden">
        <PageHead title="Reports" sub="Interview feedback, decisions and how hiring is going." />
        <Tabs value={tab} onChange={setTab} tabs={[['feedback', 'Interview feedback', cards.data?.filter((s) => !s.human_reviewed_at).length], ['numbers', 'Numbers'], ['download', 'Downloads']]} />
        <Filters>
          <Pick label="Job" value={job} onChange={setJob} options={[['', 'All jobs'], ...(jobs.data ?? []).map((j) => [j.id, j.title] as [string, string])]} />
          {dated && <>
            <Pick label="Quick pick" value={pickOf(r.from, r.to, today)} onChange={pickQuick} options={[['', 'Chosen dates'], ...Object.keys(QUICK_PICKS).map((p) => [p, p] as [string, string])]} />
            <label className="flex items-center gap-2 text-[.9rem] text-muted">From<input className="input !w-auto" type="date" aria-label="From" value={r.from} max={r.to || undefined} onChange={(e) => choose(e.target.value, r.to)} /></label>
            <label className="flex items-center gap-2 text-[.9rem] text-muted">To<input className="input !w-auto" type="date" aria-label="To" value={r.to} min={r.from || undefined} onChange={(e) => choose(r.from, e.target.value)} /></label>
          </>}
          {tab === 'numbers' && <Button className="ml-auto" onClick={() => print()}><Printer size={16} />Print or save as PDF</Button>}
        </Filters>
        {dated && problem && <p role="alert" className="mb-4 text-[.9rem] text-bad">{problem}</p>}
      </div>
      {tab === 'feedback' && <Load from={cards}>{(rows) => rows.length ? (
        <Card flush><table className="table"><thead><tr><th>Candidate</th><th>Round</th><th>Interviewer</th><th>Score</th><th>Recommendation</th><th>Decision</th></tr></thead><tbody>{rows.map((s) => (
          <RowLink key={s.id} href={`/reports/${s.id}`}><td><Link href={`/reports/${s.id}`} className="font-semibold">{s.candidate}</Link><div className="text-[.84rem] text-dim">{s.job}</div></td><td>{s.round}<div className="text-[.84rem] text-dim">{date(s.submitted_at)}</div></td><td>{s.reviewer}</td><td><Score v={s.overall_score} of={s.passing_score ?? undefined} /></td><td><Status v={s.recommendation} /></td><td>{s.decided_by ?? <span className="text-warn">Waiting for you</span>}</td></RowLink>
        ))}</tbody></table></Card>
      ) : <div className="card"><Empty title="No feedback yet" text="It shows here as soon as an interviewer sends it." /></div>}</Load>}
      {tab === 'numbers' && !problem && <Load from={sum}>{(d) => {
        const ps = d.periods as { start: string; completed: number; missed: number }[], weekly = d.range.group === 'week';
        const most = Math.max(1, ...d.funnel.stages.map((s: any) => s.now)), top = Math.max(1, ...ps.map((p) => p.completed + p.missed)), done = ps.reduce((n, p) => n + p.completed, 0), missed = ps.reduce((n, p) => n + p.missed, 0);
        const name = (p: string) => (weekly ? date(p) : monthName(p));
        return (
          <>
            <header className="mb-5 hidden print:block">
              <h1 className="text-[1.4rem] font-semibold">Hiring numbers</h1>
              <p className="font-semibold">{me.organization}</p>
              <p>Job: {job ? jobName ?? '' : 'All jobs'}</p>
              <p>From {date(d.range.from)} to {date(d.range.to)}</p>
              <p className="text-[.84rem] text-muted">Printed on {date(printedAt)}, {time(printedAt)} India time by {me.full_name}</p>
            </header>
            <Metrics><Metric label="Candidates" value={d.funnel.total} /><Metric label="Hired" value={d.funnel.stages.at(-1).now} /><Metric label="Not moving forward" value={d.funnel.rejected + d.funnel.withdrawn} note={d.funnel.withdrawn ? `${d.funnel.withdrawn} withdrew` : undefined} /><Metric label="Interviews finished" value={done} note={`${missed ? `${missed} cancelled or missed` : 'None missed'}${job ? ' · All jobs' : ''}`} /></Metrics>
            <div className="grid gap-5 lg:grid-cols-2 print:grid-cols-2">
              <Card title="Where candidates are now" className="break-inside-avoid"><ul className="space-y-3">{d.funnel.stages.map((s: any) => <li key={s.stage} className="grid grid-cols-[92px_1fr_32px] items-center gap-3 text-[.9rem]"><span>{label(s.stage)}</span><span className="h-2.5 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full bg-[#2a86f0]" style={{ width: `${(s.now / most) * 100}%` }} /></span><b className="num text-right">{s.now}</b></li>)}</ul></Card>
              <Card title={weekly ? 'Interviews each week' : 'Interviews each month'} sub={job ? 'All jobs' : undefined} className="break-inside-avoid">
                <div className="flex h-44 items-end gap-1.5" role="img" aria-label={`${done} finished and ${missed} cancelled or missed over ${count(ps.length, weekly ? 'week' : 'month')}`}>{ps.map((p) => (
                  <div key={p.start} className="flex h-full flex-1 flex-col justify-end gap-0.5" title={`${weekly ? 'Week of ' : ''}${name(p.start)}: ${p.completed} finished, ${p.missed} cancelled or missed`}>{p.completed + p.missed > 0 && <span className="num text-center text-[.74rem] text-muted">{p.completed + p.missed}</span>}{p.missed > 0 && <span className="rounded-t bg-[#e0885a]" style={{ height: `${(p.missed / top) * 80}%` }} />}<span className={`bg-[#2a86f0] ${p.missed ? '' : 'rounded-t'}`} style={{ height: p.completed ? `${(p.completed / top) * 80}%` : 2, opacity: p.completed ? 1 : 0.35 }} /></div>
                ))}</div>
                <div className="mt-2 flex justify-between text-[.78rem] text-dim"><span>{ps.length ? name(ps[0].start) : ''}</span><span>{ps.length > 1 ? name(ps.at(-1)!.start) : ''}</span></div>
                <div className="mt-3 flex gap-5 text-[.84rem] text-muted"><span className="flex items-center gap-2"><i className="size-2.5 rounded-sm bg-[#2a86f0]" />Finished</span><span className="flex items-center gap-2"><i className="size-2.5 rounded-sm bg-[#e0885a]" />Cancelled or missed</span></div>
              </Card>
            </div>
            <Card title="Interviewers" sub={job ? 'All jobs' : undefined} flush className="mt-5 break-inside-avoid">{d.interviewers.length ? <table className="table"><thead><tr><th>Name</th><th>Interviews</th><th>Feedback sent</th><th>Usual wait for feedback</th><th>Average score</th></tr></thead><tbody>{d.interviewers.map((i: any) => <tr key={i.interviewer}><td className="font-semibold">{i.interviewer}</td><td className="num">{i.interviews}</td><td className="num">{i.feedback_given} of {i.interviews}</td><td className="num">{i.avg_hours_to_feedback == null ? '' : `${i.avg_hours_to_feedback} hours`}</td><td className="num">{i.avg_score}</td></tr>)}</tbody></table> : <Empty title="No finished interviews in this period" />}</Card>
            {admin && <Spending path={`/reports/usage?from=${r.from}&to=${r.to}`} job={job} />}
          </>
        );
      }}</Load>}
      {tab === 'download' && !problem && <Card title="Download as a spreadsheet" sub={`From ${date(r.from)} to ${date(r.to)}. CSV files open in Excel and Google Sheets. Each download is written to the activity history.`}><ul className="divide-y">{[
        ['scorecards', 'Interview feedback', 'Scores, recommendations and comments sent in these dates', false],
        ['candidates', 'Candidates', 'Contact details, job and stage', false],
        ['funnel', 'Stages', 'How many candidates are at each stage', false],
        ['interviewers', 'Interviewers', 'Interviews taken and time to feedback', true],
        ...(admin ? [['usage', 'Spending', 'AI and other provider costs in rupees, by month and kind', true] as const] : []),
      ].map(([k, t, text, allJobs]) => <li key={k as string} className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0"><div><h3>{t}{allJobs && job ? <span className="ml-2 text-[.84rem] font-normal text-dim">All jobs</span> : null}</h3><p className="text-muted">{text}</p></div><a className="btn" href={`/api/reports/export?type=${k}&${q}`}><Download size={16} />Download</a></li>)}</ul></Card>}
    </>
  );
}

/** Org admins only (S12 BR-2). Amounts come as strings, rounded by the server, and are shown as they are. */
function Spending({ path, job }: { path: string; job: string }) {
  const use = useApi<any>(path);
  return (
    <Card title="Spending" sub={job ? 'All jobs' : 'AI and other provider costs'} flush className="mt-5 break-inside-avoid">
      <Load from={use} rows={3}>{(u) => (
        <>
          <div className="px-5 pb-3 pt-1"><b className="num text-[1.6rem]">{rupees(u.total_inr)}</b>
            {u.unpriced_records > 0 && <p className="text-[.86rem] text-warn">{count(u.unpriced_records, 'record')} not priced yet, so not in these amounts.</p>}</div>
          <table className="table"><thead><tr><th>Month</th><th>Kind</th><th className="text-right">Amount</th></tr></thead><tbody>
            {u.months.flatMap((m: any) => (m.kinds.length ? m.kinds : [null]).map((k: any, i: number) => (
              <tr key={`${m.month}-${k?.kind ?? 'none'}`}><td>{i === 0 ? <><span className="font-semibold">{monthName(m.month)}</span>{m.kinds.length > 1 && <div className="num text-[.8rem] text-dim">{rupees(m.total_inr)} in all</div>}</> : null}</td>
                <td className={k ? '' : 'text-dim'}>{k ? KIND_NAMES[k.kind] ?? label(k.kind) : 'Nothing spent'}</td><td className="num text-right">{rupees(k ? k.inr : m.total_inr)}</td></tr>
            )))}
            <tr className="font-semibold"><td>Total</td><td /><td className="num text-right">{rupees(u.total_inr)}</td></tr>
          </tbody></table>
        </>
      )}</Load>
    </Card>
  );
}
