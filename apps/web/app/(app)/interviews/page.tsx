'use client';
import { CalendarPlus, Video } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ScheduleModal } from '@/components/schedule';
import { useMe } from '@/components/shell';
import { Badge, Button, Card, Check, Empty, Load, PageHead, RowLink, Status, Tabs, useParam, useTab } from '@/components/ui';
import { useApi } from '@/lib/api';
import { canJoin, when } from '@/lib/format';

export default function Interviews() {
  const me = useMe(), router = useRouter(), hiring = ['org_admin', 'recruiter'].includes(me.role);
  const [tab, setTab] = useTab('upcoming'), [mine, setMine] = useParam('mine'), [isNew, setNew] = useParam('new');
  const list = useApi<any[]>(`/interviews?view=${tab}&mine=${mine}`, 30_000), late = useApi<any[]>(`/interviews?view=feedback&mine=${mine}`);
  const none: Record<string, [string, string]> = { upcoming: ['Nothing coming up', hiring ? 'Schedule an interview and it shows here.' : 'New interviews show here when you are assigned.'], feedback: ['No feedback is waiting', 'Finished interviews without feedback show here.'], completed: ['No finished interviews', ''], cancelled: ['Nothing cancelled', ''] };
  return (
    <>
      <PageHead title={hiring ? 'Interviews' : 'My interviews'} sub="All times are India time.">{hiring && <Button kind="primary" onClick={() => setNew('1')}><CalendarPlus size={17} />Schedule an interview</Button>}</PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['upcoming', 'Coming up'], ['feedback', 'Waiting for feedback', late.data?.length], ['completed', 'Finished'], ['cancelled', 'Cancelled']]} />
      {hiring && <div className="mb-4"><Check checked={mine === '1'} onChange={(v) => setMine(v ? '1' : '')}>Only interviews I am taking</Check></div>}
      <Load from={list}>{(rows) => rows.length ? (
        <Card flush><table className="table"><thead><tr><th>Candidate</th><th>When</th><th>Round</th>{hiring && <th>Interviewer</th>}<th>Status</th><th></th></tr></thead><tbody>
          {rows.map((i) => (
            <RowLink key={i.id} href={`/interviews/${i.id}`}>
              <td><Link href={`/interviews/${i.id}`} className="font-semibold">{i.candidate}</Link><div className="text-[.84rem] text-dim">{i.job}</div></td>
              <td className="whitespace-nowrap">{when(i.scheduled_start_at)}</td><td>{i.round}<div className="text-[.84rem] text-dim">{i.duration_minutes} min</div></td>{hiring && <td>{i.interviewer}</td>}
              <td><div className="flex flex-wrap gap-1.5"><Status v={i.status} />{i.status === 'scheduled' && i.response === 'declined' && <Badge t="bad">Interviewer declined</Badge>}{i.status === 'scheduled' && i.response === 'pending' && <Badge t="warn">Not confirmed</Badge>}</div></td>
              <td className="text-right">{canJoin(i) ? <Link className="btn btn-primary btn-sm" href={`/room/${i.id}`}><Video size={15} />Join</Link>
                : i.scorecard_id ? (hiring && <Link className="btn btn-sm" href={`/reports/${i.scorecard_id}`}>See report</Link>)
                  : i.status === 'completed' && i.interviewer_user_id === me.id ? <Link className="btn btn-primary btn-sm" href={`/interviews/${i.id}/feedback`}>Give feedback</Link> : null}</td>
            </RowLink>
          ))}
        </tbody></table></Card>
      ) : <div className="card"><Empty title={none[tab]?.[0] ?? 'Nothing here'} text={none[tab]?.[1]} /></div>}</Load>
      {isNew && <ScheduleModal onClose={() => setNew('')} onSaved={(id) => router.push(`/interviews/${id}`)} />}
    </>
  );
}
