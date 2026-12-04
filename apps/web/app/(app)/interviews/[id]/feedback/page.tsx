'use client';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useMe } from '@/components/shell';
import { Button, Card, Empty, Field, Load, PageHead, useAction } from '@/components/ui';
import { post, useApi } from '@/lib/api';
import { mmss, when } from '@/lib/format';

const AREAS = [['technical', 'Technical skill', 'Depth, accuracy, use of the right tools'], ['problem_solving', 'Problem solving', 'How they break down something new'], ['communication', 'Communication', 'Clear, listens, checks understanding'], ['behavioral', 'Working with others', 'Ownership and teamwork'], ['role_fit', 'Fit for the role', 'How well their experience matches this job']] as const;
const LEVELS: [number, string][] = [[20, 'Weak'], [40, 'Below'], [60, 'Meets'], [80, 'Strong'], [100, 'Exceptional']];
const VERDICT = [['advance', 'Move forward'], ['hold', 'Not sure yet'], ['decline', 'Do not move forward']] as const;
type Draft = { scores: Record<string, number>; notes: Record<string, string>; rec: string; strengths: string; develop: string; overall: number | null };

export default function Feedback() {
  const { id } = useParams<{ id: string }>(), me = useMe(), router = useRouter(), data = useApi(`/interviews/${id}`), { busy, run } = useAction(), key = `feedback:${id}`;
  const [f, setF] = useState<Draft>({ scores: {}, notes: {}, rec: '', strengths: '', develop: '', overall: null });
  // A half-written form survives a closed tab. It stays in this browser only and is removed once sent.
  useEffect(() => { try { const d = localStorage.getItem(key); if (d) setF(JSON.parse(d)); } catch { /* start empty */ } }, [key]);
  const set = (x: Partial<Draft>) => setF((o) => { const n = { ...o, ...x }; try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* storage is full or off */ } return n; });
  const given = Object.values(f.scores), average = given.length ? Math.round(given.reduce((a, b) => a + b, 0) / given.length) : 0, overall = f.overall ?? average;
  const send = () => run(async () => {
    const s = await post(`/interviews/${id}/scorecard`, { overall_score: overall, recommendation: f.rec, strengths: f.strengths, areas_to_develop: f.develop, ratings: AREAS.filter(([k]) => f.scores[k] != null).map(([k]) => ({ category: k, rating_score: f.scores[k], evidence_note: f.notes[k] ?? '' })) });
    localStorage.removeItem(key); router.replace(`/reports/${s.id}`);
  }, 'Feedback sent.');
  return (
    <Load from={data}>{(i) => i.interviewer_user_id !== me.id || i.status !== 'completed' ? <div className="card"><Empty title={i.status !== 'completed' ? 'The interview has not finished yet' : `Only ${i.interviewer} can give this feedback`} /></div> : (
      <>
        <PageHead back={[`/interviews/${id}`, i.candidate]} title="Your feedback" sub={`${i.round} for ${i.job}, ${when(i.scheduled_start_at)}`} />
        <form className="grid items-start gap-5 lg:grid-cols-[1fr_340px]" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <div className="space-y-5">
            <Card title="Rate each area" sub="Skip anything you did not cover.">
              <div className="divide-y">{AREAS.map(([k, name, hint]) => (
                <fieldset key={k} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-3"><legend className="float-left"><b className="font-semibold">{name}</b><span className="block text-[.84rem] text-dim">{hint}</span></legend>
                    <div role="radiogroup" aria-label={name} className="flex flex-wrap gap-1.5">{LEVELS.map(([n, t]) => <button key={n} type="button" role="radio" aria-checked={f.scores[k] === n} className={`btn btn-sm ${f.scores[k] === n ? 'btn-primary' : ''}`} onClick={() => { const s = { ...f.scores }; if (s[k] === n) delete s[k]; else s[k] = n; set({ scores: s, overall: null }); }}>{t}</button>)}</div></div>
                  {f.scores[k] != null && <input className="input mt-3" aria-label={`Evidence for ${name}`} placeholder="What did you see or hear?" value={f.notes[k] ?? ''} onChange={(e) => set({ notes: { ...f.notes, [k]: e.target.value } })} />}
                </fieldset>
              ))}</div>
            </Card>
            <Card title="In your words"><div className="space-y-4"><Field label="Strengths, with evidence"><textarea className="input" rows={5} required minLength={10} value={f.strengths} onChange={(e) => set({ strengths: e.target.value })} /></Field><Field label="Where they need to grow"><textarea className="input" rows={4} value={f.develop} onChange={(e) => set({ develop: e.target.value })} /></Field></div></Card>
          </div>
          <div className="space-y-5 lg:sticky lg:top-20">
            <Card title="Overall">
              <div className="num text-[2.4rem] font-[640] leading-none">{overall}<span className="text-[1rem] font-normal text-dim"> / 100</span></div>
              <input type="range" min={0} max={100} aria-label="Overall score" className="mt-3 w-full accent-[#4fb52f]" value={overall} onChange={(e) => set({ overall: Number(e.target.value) })} />
              <p className="text-[.84rem] text-dim">{f.overall == null ? 'The average of your ratings. Move it if you need to.' : `Your ratings average ${average}.`}</p>
              <fieldset className="mt-5"><legend className="label">Your recommendation</legend><div className="space-y-1.5">{VERDICT.map(([k, t]) => <label key={k} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 ${f.rec === k ? 'border-[var(--ok)] bg-panel2' : ''}`}><input type="radio" name="rec" required checked={f.rec === k} onChange={() => set({ rec: k })} />{t}</label>)}</div></fieldset>
              <Button kind="primary" type="submit" busy={busy} disabled={!given.length} className="mt-5 w-full">Send feedback</Button>
              <p className="mt-2 text-[.84rem] text-dim">{given.length ? 'You can change it until a decision is made.' : 'Rate at least one area first.'}</p>
            </Card>
            {i.bookmarks.length > 0 && <Card title="Your notes"><ul className="space-y-2.5">{i.bookmarks.map((b: any) => <li key={b.id} className="text-[.92rem]">{b.timestamp_ms != null && <span className="num mr-2 text-dim">{mmss(b.timestamp_ms)}</span>}{b.note}</li>)}</ul></Card>}
          </div>
        </form>
      </>
    )}</Load>
  );
}
