'use client';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Board } from '@/components/board';
import { useMe } from '@/components/shell';
import { Button, Card, Facts, Load, PageHead, Score, Status, Timeline, useAction } from '@/components/ui';
import { post, useApi } from '@/lib/api';
import { date, label, mmss, when } from '@/lib/format';

export default function Report() {
  const { id } = useParams<{ id: string }>(), me = useMe(), data = useApi(`/scorecards/${id}`), { busy, run } = useAction(), hiring = ['org_admin', 'recruiter'].includes(me.role);
  const decide = (decision: string, text: string) => run(async () => { await post(`/scorecards/${id}/decide`, { decision }); await data.mutate(); }, text);
  return (
    <Load from={data} rows={6}>{(s) => (
      <>
        <PageHead back={hiring ? ['/reports', 'Reports'] : ['/interviews', 'My interviews']} title={hiring ? <Link className="hover:text-link" href={`/candidates/${s.candidate_id}`}>{s.candidate}</Link> : s.candidate} sub={`${s.round} for ${s.job}`}>
          {!s.human_reviewed_at && s.reviewer_user_id === me.id && <Link className="btn" href={`/interviews/${s.interview_id}/feedback`}>Edit my feedback</Link>}<Button className="print:hidden" onClick={() => print()}><Printer size={16} />Print</Button>
        </PageHead>
        <div className="grid items-start gap-5 lg:grid-cols-[1fr_340px]">
          <div className="space-y-5">
            <Card title="Ratings">{s.ratings.length ? <ul className="space-y-4">{s.ratings.map((r: any) => <li key={r.category}><div className="flex justify-between gap-4"><b className="font-semibold">{r.criterion_name}</b><span className="num">{r.rating_score}</span></div><span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full bg-[#2a86f0]" style={{ width: `${r.rating_score}%` }} /></span>{r.evidence_note && <p className="mt-1.5 text-muted">{r.evidence_note}</p>}</li>)}</ul> : <p className="text-muted">Only an overall score was given.</p>}</Card>
            <Card title="Strengths"><p className="prose-text">{s.strengths}</p>{s.areas_to_develop && <><h2 className="mb-2 mt-6">Where they need to grow</h2><p className="prose-text">{s.areas_to_develop}</p></>}</Card>
            {s.bookmarks.length > 0 && <Card title="Notes from the interview"><ul className="space-y-4">{s.bookmarks.map((b: any) => <li key={b.id} className="flex gap-4"><span className="num w-12 shrink-0 text-dim">{b.timestamp_ms == null ? 'After' : mmss(b.timestamp_ms)}</span><div className="min-w-0 flex-1"><p className="prose-text">{b.note}</p>{b.board && <Board strokes={b.board} className="mt-3 w-full max-w-lg border" />}</div></li>)}</ul></Card>}
            {s.transcript.length > 0 && <Card title="Transcript"><ul className="space-y-3">{s.transcript.map((t: any) => <li key={t.sequence_no}><span className="num text-[.84rem] text-dim">{mmss(t.start_ms)} {t.speaker_name}</span><p>{t.transcript_text}</p></li>)}</ul></Card>}
            {hiring && <div className="print:hidden"><Timeline path={`/timeline/report/${id}`} /></div>}
          </div>
          <div className="space-y-5">
            <Card>
              <div className="num text-[3rem] font-[640] leading-none">{s.overall_score}<span className="text-[1rem] font-normal text-dim"> / 100</span></div>
              <p className="mt-2 text-muted">{s.overall_score >= s.benchmark_score ? 'Above' : 'Below'} the pass score of {s.benchmark_score}.</p>
              <div className="mt-5 border-t pt-4"><Facts rows={[[s.human_reviewed_at ? 'Decision' : 'Recommendation', <Status key="r" v={s.recommendation} />], ['Interviewer', s.reviewer], ['Interviewed', when(s.scheduled_start_at)], ['Length', s.duration_seconds && `${Math.round(s.duration_seconds / 60)} min`], ['Stage', label(s.stage)], ['Decided by', s.decided_by && `${s.decided_by}, ${date(s.human_reviewed_at)}`]]} /></div>
            </Card>
            {hiring && <Card title={s.human_reviewed_at ? 'Change the decision' : 'Your decision'} sub="A person always decides. The score is only a guide." className="print:hidden"><div className="grid gap-2">
              {[['advance', 'Move forward', 'Decision saved. Next, schedule a round or make an offer.'], ['hold', 'Keep on hold', 'Kept on hold.'], ['decline', 'Do not move forward', 'Decision saved. The candidate is marked rejected.']].filter(([k]) => !s.human_reviewed_at || k !== s.recommendation).map(([k, t, done]) => <Button key={k} busy={busy} kind={k === 'advance' ? 'primary' : k === 'decline' ? 'danger' : undefined} onClick={() => decide(k, done)}>{t}</Button>)}</div></Card>}
            {s.standing && <Card title="Against the others" action={hiring && <Link className="btn btn-sm print:hidden" href={`/jobs/${s.job_id}?tab=ranking`}>See ranking</Link>}><Facts rows={[['Rank', `${s.standing.rank_position} of ${s.standing.ranked}`], ['Weighted total', <Score key="t" v={s.standing.weighted_total_score} of={s.benchmark_score} />]]} /></Card>}
            {s.experience && <Card title="How the candidate found it"><Facts rows={[['Interview', `${s.experience.experience_rating} of 5`], ['Sound and video', s.experience.audio_video_rating && `${s.experience.audio_video_rating} of 5`], ['Comment', s.experience.comments]]} /></Card>}
          </div>
        </div>
      </>
    )}</Load>
  );
}
