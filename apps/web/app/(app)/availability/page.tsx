'use client';
import { X } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, Field, Load, PageHead, useAction } from '@/components/ui';
import { del, post, useApi } from '@/lib/api';

const DAYS = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday']] as const;
const hm = (t: string) => new Date(`2000-01-01T${t}`).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });

export default function Availability() {
  const list = useApi<any[]>('/availability'), [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]), [from, setFrom] = useState('10:00'), [to, setTo] = useState('13:00'), { busy, run } = useAction();
  return (
    <>
      <PageHead title="My availability" sub="Recruiters can only pick times inside these hours. India time." />
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_360px]">
        <Load from={list}>{(rows) => <Card title="Every week"><ul className="divide-y">{DAYS.map(([d, name]) => { const here = rows.filter((r) => r.day_of_week === d); return <li key={d} className="grid grid-cols-[110px_1fr] items-center gap-4 py-3 first:pt-0 last:pb-0"><b className="font-semibold">{name}</b><span className="flex flex-wrap gap-2">{here.length ? here.map((w) => <span key={w.id} className="badge t-info !py-1 num">{hm(w.start_time)} to {hm(w.end_time)}<button aria-label={`Remove ${name} ${hm(w.start_time)}`} disabled={busy} onClick={() => run(async () => { await del(`/availability/${w.id}`); list.mutate(); }, 'Removed.')}><X size={14} /></button></span>) : <span className="text-dim">Not available</span>}</span></li>; })}</ul></Card>}</Load>
        <Card title="Add hours"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => { await post('/availability', { days, start_time: from, end_time: to }); list.mutate(); }, 'Hours added.'); }}>
          <div><div className="label">Days</div><div className="flex flex-wrap gap-1.5">{DAYS.map(([d, name]) => <button key={d} type="button" aria-pressed={days.includes(d)} className={`btn btn-sm ${days.includes(d) ? 'btn-primary' : ''}`} onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}>{name.slice(0, 3)}</button>)}</div></div>
          <div className="grid grid-cols-2 gap-3"><Field label="From"><input className="input" type="time" required value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><input className="input" type="time" required value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
          <Button kind="primary" type="submit" busy={busy} disabled={!days.length}>Add these hours</Button>
        </form></Card>
      </div>
    </>
  );
}
