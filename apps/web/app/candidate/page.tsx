'use client';
import { CalendarPlus, LogOut, Star, Video } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CandidateFrame } from '@/components/candidate-frame';
import { Button, Card, Empty, Facts, Field, Load, Modal, Skills, Status, useAction } from '@/components/ui';
import { post, useApi } from '@/lib/api';
import { canJoin, label, time, when } from '@/lib/format';

const PLANNED = ['invited', 'scheduled', 'reschedule_requested', 'in_progress'];

export default function CandidateHome() {
  const home = useApi('/candidate/home', 15_000), [move, setMove] = useState<any>(null), [rate, setRate] = useState<string>(''), { run } = useAction();
  useEffect(() => { document.title = 'Your interviews · Senoryx'; setRate(new URLSearchParams(location.search).get('rate') ?? ''); }, []);
  const closeRate = () => { setRate(''); history.replaceState(null, '', '/candidate'); home.mutate(); };
  if (home.error?.status === 401) return <CandidateFrame><div className="card"><Empty title="Open the link in your invitation again" text="For your privacy you are signed out after a while. The link in your email brings you back here." /></div></CandidateFrame>;
  return (
    <CandidateFrame action={<Button kind="ghost" size="icon" aria-label="Sign out" title="Sign out" onClick={() => run(async () => { await post('/candidate/logout'); home.mutate(undefined, { revalidate: true }); location.reload(); })}><LogOut size={17} /></Button>}>
      <Load from={home}>{(d) => {
        const next = d.interviews.filter((i: any) => PLANNED.includes(i.status)).reverse(), past = d.interviews.filter((i: any) => !PLANNED.includes(i.status)), rating = d.interviews.find((i: any) => i.id === rate && i.status === 'completed' && !i.rated);
        return (
          <>
            <h1>Hello {d.full_name.split(' ')[0]}</h1><p className="mb-6 mt-1 text-muted">Your interviews with {d.organization}.</p>
            <div className="space-y-5">
              {next.map((i: any) => (
                <Card key={i.id}>
                  <div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="!text-[1.2rem]">{i.job}</h2><p className="text-muted">{i.round}{i.interviewer && ` with ${i.interviewer}`}</p><p className="mt-3 text-[1.05rem] font-semibold">{when(i.scheduled_start_at)} to {time(i.scheduled_end_at)}</p><p className="text-[.84rem] text-dim">India time</p></div><Status v={i.status} /></div>
                  <div className="mt-5 flex flex-wrap gap-2 border-t pt-4">
                    {canJoin(i) ? <Link className="btn btn-primary" href={`/candidate/room/${i.id}`}><Video size={16} />Join the interview</Link> : i.status === 'scheduled' && <Button disabled><Video size={16} />Opens 15 minutes before</Button>}
                    {i.status === 'scheduled' && <><a className="btn" href={`/api/candidate/interviews/${i.id}/calendar.ics`}><CalendarPlus size={16} />Add to calendar</a><Button onClick={() => setMove(i)}>I need another time</Button></>}
                    {i.status === 'reschedule_requested' && <p className="text-muted">You asked for another time. {d.organization} will send you a new one.</p>}
                  </div>
                </Card>
              ))}
              {!next.length && <div className="card"><Empty title="Nothing is planned right now" text="If there is a next step, you will get an email." /></div>}
              <div className="grid items-start gap-5 md:grid-cols-2">
                <Card title="Before you start"><ul className="list-disc space-y-1.5 pl-5 marker:text-dim"><li>Use Chrome, Edge or Safari on a computer if you can.</li><li>Find a quiet place with good light.</li><li>Allow the camera and microphone when the browser asks.</li><li>Join five minutes early to check your sound.</li></ul></Card>
                <Card title="What we have about you"><Facts rows={[['Email', d.email], ['Phone', d.phone_e164], ['Location', d.current_location], ['Experience', d.total_experience_yrs != null && `${d.total_experience_yrs} years`]]} />{d.skills?.length > 0 && <div className="mt-4"><Skills list={d.skills} /></div>}<p className="mt-4 text-[.84rem] text-dim">Something wrong, or want it removed? Reply to your invitation email.</p></Card>
              </div>
              {past.length > 0 && <Card title="Earlier"><ul className="divide-y">{past.map((i: any) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"><div><b className="font-semibold">{i.job}</b><div className="text-[.84rem] text-dim">{i.round} · {when(i.scheduled_start_at)}</div></div><span className="flex items-center gap-2"><Status v={i.status} />{i.status === 'completed' && !i.rated && <Button size="sm" onClick={() => setRate(i.id)}>Rate it</Button>}</span></li>)}</ul></Card>}
            </div>
            {move && <Move interview={move} onClose={() => { setMove(null); home.mutate(); }} />}
            {rating && <Rate interview={rating} onClose={closeRate} />}
          </>
        );
      }}</Load>
    </CandidateFrame>
  );
}

function Move({ interview: i, onClose }: { interview: any; onClose: () => void }) {
  const [reason, setReason] = useState(''), { busy, run } = useAction();
  return (
    <Modal title="Ask for another time" onClose={onClose} onSubmit={() => run(async () => { await post(`/candidate/interviews/${i.id}/reschedule-request`, { reason }); onClose(); }, 'Sent. You will get an email with a new time.')} footer={<><Button onClick={onClose}>Keep this time</Button><Button kind="primary" type="submit" busy={busy}>Send request</Button></>}>
      <Field label="Which days and times work for you?"><textarea className="input" rows={4} required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Any day next week after 4 pm" /></Field>
    </Modal>
  );
}

function Rate({ interview: i, onClose }: { interview: any; onClose: () => void }) {
  const [a, setA] = useState(0), [b, setB] = useState(0), [comments, setC] = useState(''), { busy, run } = useAction();
  const stars = (name: string, v: number, set: (n: number) => void) => <div><div className="label">{name}</div><div role="radiogroup" aria-label={name} className="flex gap-1">{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={v === n} aria-label={`${n} of 5`} onClick={() => set(n)} className="p-1"><Star size={28} className={n <= v ? 'fill-[#f2b755] text-[#f2b755]' : 'text-dim'} /></button>)}</div></div>;
  return (
    <Modal title="Thank you. How was it?" onClose={onClose} onSubmit={() => run(async () => { await post(`/candidate/interviews/${i.id}/feedback`, { experience_rating: a, audio_video_rating: b || null, comments }); onClose(); }, 'Thank you for telling us.')} footer={<><Button onClick={onClose}>Skip</Button><Button kind="primary" type="submit" busy={busy} disabled={!a}>Send</Button></>}>
      <div className="space-y-5"><p className="text-muted">This does not affect the decision about your {label(i.job)} interview.</p>{stars('The interview', a, setA)}{stars('Sound and video', b, setB)}<Field label="Anything else? (optional)"><textarea className="input" rows={3} value={comments} onChange={(e) => setC(e.target.value)} /></Field></div>
    </Modal>
  );
}
