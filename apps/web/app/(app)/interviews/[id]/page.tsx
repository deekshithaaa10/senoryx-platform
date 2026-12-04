'use client';
import { CalendarClock, CalendarPlus, Check as Tick, Video, X } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { RescheduleModal, roundLine } from '@/components/schedule';
import { useMe } from '@/components/shell';
import { Badge, Button, Card, Check, Facts, Field, Load, Modal, PageHead, Score, Skills, Status, Timeline, useAction } from '@/components/ui';
import { post, useApi } from '@/lib/api';
import { ago, canJoin, label, mmss, when } from '@/lib/format';

export default function InterviewPage() {
  const { id } = useParams<{ id: string }>(), me = useMe(), data = useApi(`/interviews/${id}`, 20_000), hiring = ['org_admin', 'recruiter'].includes(me.role);
  const [open, setOpen] = useState<'' | 'move' | 'cancel' | 'decline'>(''), { busy, run } = useAction();
  const reload = () => { setOpen(''); data.mutate(); };
  return (
    <Load from={data} rows={6}>{(i) => {
      const mine = i.interviewer_user_id === me.id, planned = ['invited', 'scheduled', 'reschedule_requested'].includes(i.status), asked = i.reschedules.find((r: any) => r.requested_by_role === 'candidate');
      return (
        <>
          <PageHead back={['/interviews', 'Interviews']} title={hiring ? <Link className="hover:text-link" href={`/candidates/${i.candidate_id}`}>{i.candidate}</Link> : i.candidate} sub={<span className="flex flex-wrap items-center gap-2"><Status v={i.status} />{i.job}</span>}>
            {planned && <a className="btn" href={`/api/interviews/${id}/calendar.ics`}><CalendarPlus size={16} />Add to calendar</a>}
            {planned && hiring && <Button onClick={() => setOpen('move')}><CalendarClock size={16} />Change time</Button>}
            {canJoin(i) && <Link className="btn btn-primary" href={`/room/${id}`}><Video size={16} />{i.status === 'in_progress' ? 'Join the room' : 'Open the room'}</Link>}
            {i.status === 'completed' && !i.scorecard_id && mine && <Link className="btn btn-primary" href={`/interviews/${id}/feedback`}>Give feedback</Link>}
            {i.scorecard_id && <Link className="btn btn-primary" href={`/reports/${i.scorecard_id}`}>See the report</Link>}
          </PageHead>

          {i.status === 'reschedule_requested' && hiring && <Notice text={<><b>{i.candidate} asked for a new time.</b> {asked?.reason}</>}><Button kind="primary" size="sm" onClick={() => setOpen('move')}>Choose a new time</Button></Notice>}
          {planned && i.response === 'declined' && hiring && <Notice text={<><b>{i.interviewer} cannot take this interview.</b> Choose someone else.</>}><Button kind="primary" size="sm" onClick={() => setOpen('move')}>Choose someone else</Button></Notice>}
          {planned && hiring && ['bounced', 'failed'].includes(i.invite?.status) && <Notice text={<><b>The invitation did not arrive.</b> Check the email address, then send it again.</>}><Link className="btn btn-sm" href={`/candidates/${i.candidate_id}`}>Check the address</Link></Notice>}
          {planned && mine && i.response === 'pending' && <Notice text={<><b>Can you take this interview?</b> Let the recruiter know.</>}><Button size="sm" onClick={() => setOpen('decline')}><X size={15} />I cannot</Button><Button kind="primary" size="sm" busy={busy} onClick={() => run(async () => { await post(`/interviews/${id}/respond`, { accept: true }); reload(); }, 'Confirmed.')}><Tick size={15} />Yes, confirm</Button></Notice>}

          <div className="grid items-start gap-5 lg:grid-cols-[1fr_360px]">
            <div className="space-y-5">
              <Card title="Questions" sub="Shown beside the video during the interview.">
                {i.questions.length ? <ol className="divide-y">{i.questions.map((q: any, n: number) => <li key={q.id} className="flex gap-3 py-3 first:pt-0"><span className="num w-5 text-dim">{n + 1}</span><details className="flex-1"><summary className="font-medium marker:text-dim">{q.question_text}</summary><p className="prose-text mt-2 text-[.9rem] text-muted">{q.sample_answer || 'No sample answer.'}{q.scoring_rubric && `\n\n${q.scoring_rubric}`}</p></details></li>)}</ol> : <p className="text-muted">No questions were prepared for this round.</p>}
              </Card>
              {i.bookmarks.length > 0 && <Card title="Notes from the interview"><ul className="space-y-2.5">{i.bookmarks.map((b: any) => <li key={b.id} className="flex gap-3"><span className="num w-12 shrink-0 text-dim">{b.timestamp_ms == null ? 'After' : mmss(b.timestamp_ms)}</span><span className="prose-text">{b.note}</span></li>)}</ul></Card>}
              {hiring && <Timeline path={`/timeline/interview/${id}`} />}
            </div>
            <div className="space-y-5">
              <Card title="Details">
                <Facts rows={[['When', when(i.scheduled_start_at)], ['Round', roundLine(i)], ['Interviewer', <span key="i" className="flex flex-wrap items-center gap-2">{i.interviewer}{planned && <Status v={i.response} />}</span>], ['Took', i.duration_seconds != null && `${Math.max(1, Math.round(i.duration_seconds / 60))} min`],
                  ['Invitation', hiring && i.invite && <span key="v" className="flex flex-wrap items-center gap-2"><Status v={i.invite.status} /><span className="text-[.84rem] text-dim">{ago(i.invite.created_at)}</span></span>]]} />
                {hiring && (planned || i.status === 'in_progress') && <div className="mt-4 flex flex-wrap gap-2 border-t pt-4">{planned && <Button size="sm" busy={busy} onClick={() => run(async () => { await post(`/interviews/${id}/resend-invite`); reload(); }, 'A new link was sent. The old one stopped working.')}>Send the link again</Button>}<Button size="sm" kind="danger" onClick={() => setOpen('cancel')}>Cancel interview</Button></div>}
              </Card>
              <Card title="About the candidate">
                <div className="space-y-4">{i.profile?.resume_summary && <p className="prose-text">{i.profile.resume_summary}</p>}<Facts rows={[['Experience', i.profile?.total_experience_yrs != null && `${i.profile.total_experience_yrs} years`], ['Location', i.profile?.current_location], ['Skill match', i.match?.ai_match_score != null && <Score key="s" v={i.match.ai_match_score} />]]} /><Skills list={i.profile?.skills} />{i.match?.ai_match_rationale && <p className="text-[.88rem] text-muted">{i.match.ai_match_rationale}</p>}</div>
              </Card>
              {i.reschedules.length > 0 && <Card title="Time changes"><ul className="space-y-3">{i.reschedules.map((r: any, n: number) => <li key={n}><div>{r.new_start_at ? `Moved to ${when(r.new_start_at)}` : 'Asked for a new time'} <Badge>{label(r.requested_by_role)}</Badge></div><div className="text-[.84rem] text-dim">Was {when(r.old_start_at)}{r.reason && `. ${r.reason}`}</div></li>)}</ul></Card>}
            </div>
          </div>
          {open === 'move' && <RescheduleModal interview={i} onClose={() => setOpen('')} onSaved={reload} />}
          {open === 'cancel' && <Reason title="Cancel this interview?" action="Cancel interview" noShow onClose={() => setOpen('')} onYes={async (reason, no_show) => { await post(`/interviews/${id}/cancel`, { reason, no_show }); reload(); }} />}
          {open === 'decline' && <Reason title="Tell the recruiter you cannot" action="Send" onClose={() => setOpen('')} onYes={async (reason) => { await post(`/interviews/${id}/respond`, { accept: false, reason }); reload(); }} />}
        </>
      );
    }}</Load>
  );
}

const Notice = ({ text, children }: { text: React.ReactNode; children: React.ReactNode }) => <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color-mix(in_srgb,var(--warn)_45%,transparent)] bg-[color-mix(in_srgb,var(--warn)_9%,transparent)] px-5 py-3.5"><p>{text}</p><div className="flex flex-wrap gap-2">{children}</div></div>;

function Reason({ title, action, noShow, onClose, onYes }: { title: string; action: string; noShow?: boolean; onClose: () => void; onYes: (reason: string, noShow: boolean) => Promise<void> }) {
  const [reason, setReason] = useState(''), [missed, setMissed] = useState(false), { busy, run } = useAction();
  return (
    <Modal title={title} onClose={onClose} onSubmit={() => run(() => onYes(reason, missed), 'Done.')} footer={<><Button onClick={onClose}>Go back</Button><Button type="submit" kind={noShow ? 'danger' : 'primary'} busy={busy}>{action}</Button></>}>
      <div className="space-y-4"><Field label="Reason (optional)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>{noShow && <><Check checked={missed} onChange={setMissed}>The candidate did not turn up</Check><p className="text-[.88rem] text-muted">{missed ? 'It is recorded as a no-show and no message is sent.' : 'The candidate gets an email saying it is cancelled.'}</p></>}</div>
    </Modal>
  );
}
