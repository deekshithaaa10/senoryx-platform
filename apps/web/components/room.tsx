'use client';
import { Eraser, Loader2, LogOut, Mic, MicOff, MonitorUp, PanelRight, PenLine, Trash2, Video, VideoOff, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, post, useApi } from '@/lib/api';
import { useCall, type Joined } from '@/lib/call';
import { mmss } from '@/lib/format';
import { Board, type Stroke } from './board';
import { Logo, ThemePicker } from './theme';
import { Avatar, Button, Check, Confirm, Modal, Skills, Status, useAction, useToast } from './ui';

function Video_({ stream, muted, mirror, className = '' }: { stream: MediaStream | null; muted?: boolean; mirror?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { const v = ref.current; if (v && v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); } }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} style={mirror ? { transform: 'scaleX(-1)' } : undefined} />;
}

/** Camera and microphone. The call still works with one of them, or neither. */
function useDevices() {
  const [mic, setMic] = useState<MediaStreamTrack | null>(null), [cam, setCam] = useState<MediaStreamTrack | null>(null), [problem, setProblem] = useState(''), [ready, setReady] = useState(false), [, tick] = useState(0);
  const held = useRef<MediaStreamTrack[]>([]);
  const ask = useCallback(async () => {
    const get = async (o: MediaStreamConstraints) => { try { return (await navigator.mediaDevices.getUserMedia(o)).getTracks(); } catch (e) { return (e as Error).name; } };
    if (!navigator.mediaDevices) { setProblem('This browser cannot use a camera here.'); setReady(true); return []; }
    let got = await get({ audio: { echoCancellation: true, noiseSuppression: true }, video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (typeof got === 'string') { const why = got, a = await get({ audio: true }), v = await get({ video: true }); got = [...(Array.isArray(a) ? a : []), ...(Array.isArray(v) ? v : [])]; setProblem(why === 'NotAllowedError' ? 'Your browser is blocking the camera or microphone. Allow them from the address bar, then try again.' : 'A camera or microphone was not found.'); } else setProblem('');
    return got;
  }, []);
  const take = useCallback((t: MediaStreamTrack[]) => { held.current = t; setMic(t.find((x) => x.kind === 'audio') ?? null); setCam(t.find((x) => x.kind === 'video') ?? null); setReady(true); }, []);
  useEffect(() => { let off = false; ask().then((t) => { if (off) t.forEach((x) => x.stop()); else take(t); }); return () => { off = true; held.current.forEach((x) => x.stop()); }; }, [ask, take]);
  return { mic, cam, problem, ready, retry: () => { held.current.forEach((x) => x.stop()); ask().then(take); }, flip: (t: MediaStreamTrack | null) => { if (t) { t.enabled = !t.enabled; tick((n) => n + 1); } } };
}

/** A small bar that moves when the microphone hears something. */
function MicLevel({ track }: { track: MediaStreamTrack | null }) {
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!track) return;
    const ctx = new AudioContext(), a = ctx.createAnalyser(); a.fftSize = 512; ctx.createMediaStreamSource(new MediaStream([track])).connect(a); ctx.resume().catch(() => {});
    const d = new Uint8Array(a.fftSize), t = setInterval(() => { a.getByteTimeDomainData(d); let m = 0; for (const x of d) m = Math.max(m, Math.abs(x - 128)); if (bar.current) bar.current.style.width = `${Math.min(100, m * 2.5)}%`; }, 80);
    return () => { clearInterval(t); ctx.close(); };
  }, [track]);
  return <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-panel2"><span ref={bar} className="block h-full w-0 rounded-full bg-[#4fb52f]" /></span>;
}

const CONSENT: Record<string, string> = {
  recording_transcription: 'The interview may be recorded and written down, so it can be reviewed fairly.',
  data_processing_dpdp: 'My personal details may be used to consider me for this job, under India’s data protection law (DPDP Act 2023).',
  ai_face_anti_spoof: 'A check may be made that I am the person on the video.',
};

export function Room({ id, side }: { id: string; side: 'host' | 'candidate' }) {
  const base = side === 'host' ? `/interviews/${id}/room` : `/candidate/interviews/${id}/room`, exit = side === 'host' ? `/interviews/${id}` : '/candidate';
  const router = useRouter(), dev = useDevices(), [joined, setJoined] = useState<Joined | null>(null), [consent, setConsent] = useState<Record<string, boolean> | null>(null), { busy, run } = useAction(), say = useToast();
  const [preview, setPreview] = useState<MediaStream | null>(null);
  const home = useApi(side === 'candidate' ? '/candidate/home' : null), iv = useApi(side === 'host' ? `/interviews/${id}` : null), me = useApi(side === 'host' ? '/me' : null);
  useEffect(() => setPreview(dev.cam ? new MediaStream([dev.cam]) : null), [dev.cam]);
  useEffect(() => { document.title = 'Interview room · Senoryx'; }, []);

  const join = () => run(async () => {
    try { setJoined(await post<Joined>(`${base}/join`, { camera_ok: Boolean(dev.cam), microphone_ok: Boolean(dev.mic) })); setConsent(null); }
    catch (e) { if (e instanceof ApiError && e.code === 'INC_ROOM_001') setConsent({ recording_transcription: false, data_processing_dpdp: false, ...(home.data?.require_anti_spoof !== false ? { ai_face_anti_spoof: false } : {}) }); else throw e; }
  });
  if (joined) return <Live {...{ id, base, side, joined, dev, preview, iv }} done={side === 'candidate' ? `/candidate?rate=${id}` : me.data?.id === iv.data?.interviewer_user_id ? `/interviews/${id}/feedback` : exit} again={() => setJoined(null)} leave={(to) => router.push(to ?? exit)} say={say} />;

  const meeting = home.data?.interviews.find((x: any) => x.id === id) ?? iv.data;
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-[60px] items-center justify-between border-b px-5"><Logo className="h-[22px]" /><ThemePicker /></header>
      <main className="mx-auto grid w-full max-w-5xl flex-1 content-center gap-8 px-5 py-8 md:grid-cols-[1.4fr_1fr] md:items-center">
        <div className="relative grid aspect-video place-items-center overflow-hidden rounded-2xl bg-[#0b1430] text-[#a9b4d3]">
          {preview && dev.cam?.enabled ? <Video_ stream={preview} muted mirror className="size-full object-cover" /> : <span className="flex flex-col items-center gap-2"><VideoOff size={30} />{dev.ready ? 'Camera is off' : 'Starting your camera'}</span>}
        </div>
        <div>
          <h1>Ready to join?</h1>
          <p className="mt-1.5 text-muted">{meeting ? `${meeting.round ?? 'Interview'} for ${meeting.job}` : ' '}</p>
          <div className="my-6 space-y-3">
            <div className="flex gap-2"><Button disabled={!dev.mic} onClick={() => dev.flip(dev.mic)}>{dev.mic?.enabled ? <Mic size={16} /> : <MicOff size={16} />}{dev.mic ? (dev.mic.enabled ? 'Mic is on' : 'Mic is off') : 'No mic'}</Button><Button disabled={!dev.cam} onClick={() => dev.flip(dev.cam)}>{dev.cam?.enabled ? <Video size={16} /> : <VideoOff size={16} />}{dev.cam ? (dev.cam.enabled ? 'Camera is on' : 'Camera is off') : 'No camera'}</Button></div>
            {dev.mic?.enabled && <div className="max-w-64"><MicLevel track={dev.mic} /><p className="mt-1.5 text-[.84rem] text-dim">Say something. The bar should move.</p></div>}
            {dev.problem && <p className="text-[.9rem] text-warn">{dev.problem} You can still join without it. <button className="text-link" onClick={dev.retry}>Try again</button></p>}
          </div>
          <div className="flex gap-2"><Button kind="primary" busy={busy} disabled={!dev.ready} onClick={join}>{side === 'host' ? 'Start the interview' : 'Join the interview'}</Button><Button kind="ghost" onClick={() => router.push(exit)}>Go back</Button></div>
        </div>
      </main>
      {consent && (
        <Modal title="Before you join" onClose={() => setConsent(null)} onSubmit={() => run(async () => { await post('/candidate/consent', { interview_id: id, consents: Object.keys(consent).map((type) => ({ type, granted: true })) }); await join(); })}
          footer={<><Button onClick={() => setConsent(null)}>Not now</Button><Button kind="primary" type="submit" busy={busy} disabled={!Object.values(consent).every(Boolean)}>Agree and join</Button></>}>
          <p className="mb-4 text-muted">{home.data?.organization} needs your permission for this interview.{home.data?.retention_days && ` Recordings are deleted after ${home.data.retention_days} days.`}</p>
          <div className="space-y-3.5">{Object.keys(consent).map((k) => <Check key={k} checked={consent[k]} onChange={(v) => setConsent({ ...consent, [k]: v })}>{CONSENT[k]}</Check>)}</div>
        </Modal>
      )}
    </div>
  );
}

const COLORS: [string, string][] = [['#0b1634', 'Black'], ['#1a5fcb', 'Blue'], ['#2f8f17', 'Green'], ['#c9302c', 'Red']];

function Live({ id, base, side, joined, dev, preview, iv, done, again, leave, say }: { done: string; id: string; base: string; side: 'host' | 'candidate'; joined: Joined; dev: ReturnType<typeof useDevices>; preview: MediaStream | null; iv: any; again: () => void; leave: (to?: string) => void; say: (t: string, k?: 'ok' | 'bad') => void }) {
  const [screen, setScreen] = useState<MediaStreamTrack | null>(null), call = useCall(base, joined, { mic: dev.mic, cam: dev.cam, screen });
  const [board, setBoard] = useState(false), [strokes, setStrokes] = useState<Stroke[]>([]), version = useRef(0), [pen, setPen] = useState({ color: COLORS[0][0], width: 3 });
  const [panel, setPanel] = useState(side === 'host'), [ending, setEnding] = useState(false), [clock, setClock] = useState(Date.now()), { busy, run } = useAction();
  const host = side === 'host', other = host ? joined.candidate : joined.interviewer, started = call.info.started ?? joined.started_at, ms = started ? Math.max(0, clock - new Date(started).getTime()) : 0, left = Math.ceil((new Date(joined.ends_at).getTime() - clock) / 60_000);
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { const stop = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', stop); return () => removeEventListener('beforeunload', stop); }, []);
  useEffect(() => () => screen?.stop(), [screen]);

  const load = useCallback(() => api(`${base}/whiteboard`).then((w) => { version.current = w.version; setStrokes(w.strokes); }).catch(() => {}), [base]);
  useEffect(() => { if (call.info.board > version.current) { load(); if (!board && version.current && call.info.board - version.current > 0) say(`${other.split(' ')[0]} is using the whiteboard.`); } }, [call.info.board]); // eslint-disable-line react-hooks/exhaustive-deps
  const draw = (body: { add?: Stroke[]; clear?: boolean }) => { setStrokes((s) => [...(body.clear ? [] : s), ...(body.add ?? [])]); api(`${base}/whiteboard`, { body }).then((w) => { if (w.version === version.current + 1) version.current = w.version; else load(); }).catch((e) => { say(e.message, 'bad'); load(); }); };
  const share = async () => {
    if (screen) { setScreen(null); return; }
    try { const t = (await navigator.mediaDevices.getDisplayMedia({ video: true })).getVideoTracks()[0]; t.onended = () => setScreen(null); setScreen(t); } catch (e) { if ((e as Error).name !== 'NotAllowedError') say('Your screen could not be shared.', 'bad'); }
  };
  const over = !['in_progress', 'scheduled'].includes(call.info.status);
  const gone = useRef(false), finish = () => { if (!gone.current) { gone.current = true; leave(done); } };
  useEffect(() => { if (over) finish(); }, [over]); // eslint-disable-line react-hooks/exhaustive-deps

  if (call.lost) return <main className="grid min-h-dvh place-items-center p-6 text-center"><div><h1>You are out of the room</h1><p className="mt-2 max-w-md text-muted">{call.lost}</p><div className="mt-5 flex justify-center gap-2"><Button kind="primary" onClick={again}>Join again</Button><Button onClick={() => leave()}>Leave</Button></div></div></main>;
  const status = !call.present ? `Waiting for ${other}` : call.conn === 'connected' ? '' : call.conn === 'failed' ? 'The connection dropped. Trying again' : `Connecting to ${other}`;
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-[56px] shrink-0 items-center justify-between gap-4 border-b px-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-4"><span className="hidden shrink-0 sm:block"><Logo className="h-[20px]" /></span><div className="min-w-0"><div className="truncate font-semibold">{joined.round}</div><div className="truncate text-[.8rem] text-dim">{joined.job}</div></div></div>
        <div className="num shrink-0 text-right"><div className="font-semibold">{mmss(ms)}</div><div className={`text-[.8rem] ${left <= 5 ? 'text-warn' : 'text-dim'}`}>{left > 0 ? `${left} min left` : 'Over time'}</div></div>
      </header>
      <div className="flex min-h-0 flex-1">
        <main className={`relative flex min-w-0 flex-1 gap-3 p-3 sm:p-4 ${board ? 'flex-col-reverse sm:flex-row' : ''}`}>
          {board && (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-3">
              <div role="toolbar" aria-label="Whiteboard tools" className="flex flex-wrap items-center gap-1.5">
                {COLORS.map(([c, n]) => <button key={c} aria-label={n} title={n} aria-pressed={pen.color === c} onClick={() => setPen({ color: c, width: 3 })} className={`grid size-9 place-items-center rounded-lg border ${pen.color === c ? 'border-[var(--link)] bg-panel2' : ''}`}><span className="size-4 rounded-full border border-white/40" style={{ background: c }} /></button>)}
                <button aria-label="Eraser" title="Eraser" aria-pressed={pen.color === '#ffffff'} onClick={() => setPen({ color: '#ffffff', width: 20 })} className={`grid size-9 place-items-center rounded-lg border ${pen.color === '#ffffff' ? 'border-[var(--link)] bg-panel2' : ''}`}><Eraser size={17} /></button>
                <Button size="sm" disabled={!strokes.length} onClick={() => draw({ clear: true })}><Trash2 size={15} />Clear</Button>
              </div>
              <div className="grid min-h-0 w-full flex-1 place-items-center [container-type:size]"><Board strokes={strokes} pen={pen} onStroke={(s) => draw({ add: [s] })} className="w-[min(100cqw,160cqh)] border" /></div>
            </div>
          )}
          <div className={board ? 'flex shrink-0 gap-3 sm:w-52 sm:flex-col' : 'relative min-h-0 min-w-0 flex-1'}>
            <div className={`relative grid place-items-center overflow-hidden rounded-2xl bg-[#0b1430] text-[#a9b4d3] ${board ? 'aspect-video w-36 sm:w-full' : 'size-full'}`}>
              <Video_ stream={call.remote} className={`size-full ${call.their.screen || !board ? 'object-contain' : 'object-cover'} ${call.conn === 'connected' && call.their.cam ? '' : 'invisible absolute'}`} />
              {(call.conn !== 'connected' || !call.their.cam) && <div className="flex flex-col items-center gap-3 p-4 text-center"><Avatar name={other} size={board ? 44 : 88} />{!board && <span className="flex items-center gap-2" role="status">{status ? <><Loader2 size={16} className="animate-spin" />{status}</> : `${other} has the camera off`}</span>}</div>}
              {call.conn === 'connected' && <span className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-[.8rem] text-white">{!call.their.mic && <MicOff size={13} />}{other}</span>}
            </div>
          <div className={`aspect-video overflow-hidden bg-[#16224a] text-[#a9b4d3] ${board ? 'relative w-36 rounded-2xl sm:w-full' : 'absolute bottom-3 right-3 z-10 w-32 rounded-xl border border-white/20 shadow-[var(--pop)] sm:w-48'}`}>
            {preview && dev.cam?.enabled ? <Video_ stream={preview} muted mirror className="size-full object-cover" /> : <span className="grid size-full place-items-center"><VideoOff size={20} /></span>}
            <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[.72rem] text-white">{screen ? 'You are sharing' : 'You'}</span>
          </div>
          </div>
        </main>
        {host && panel && <Panel id={id} iv={iv} hasBoard={strokes.length > 0} onClose={() => setPanel(false)} />}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-t px-3 py-3">
        <Button disabled={!dev.mic} aria-pressed={!dev.mic?.enabled} onClick={() => dev.flip(dev.mic)}>{dev.mic?.enabled ? <Mic size={17} /> : <MicOff size={17} className="text-bad" />}<span className="hidden sm:inline">{dev.mic?.enabled ? 'Mute' : 'Unmute'}</span></Button>
        <Button disabled={!dev.cam} onClick={() => dev.flip(dev.cam)}>{dev.cam?.enabled ? <Video size={17} /> : <VideoOff size={17} className="text-bad" />}<span className="hidden sm:inline">{dev.cam?.enabled ? 'Camera off' : 'Camera on'}</span></Button>
        <Button onClick={share}><MonitorUp size={17} /><span className="hidden sm:inline">{screen ? 'Stop sharing' : 'Share screen'}</span></Button>
        <Button aria-pressed={board} onClick={() => setBoard(!board)}><PenLine size={17} /><span className="hidden sm:inline">{board ? 'Close whiteboard' : 'Whiteboard'}</span></Button>
        {host && <Button aria-pressed={panel} onClick={() => setPanel(!panel)}><PanelRight size={17} /><span className="hidden sm:inline">Questions and notes</span></Button>}
        <Button onClick={() => call.leave().then(() => leave())}><LogOut size={17} /><span className="hidden sm:inline">Leave</span></Button>
        {host && <Button kind="danger" onClick={() => setEnding(true)}>End interview</Button>}
      </footer>
      {ending && <Confirm danger busy={busy} title="End the interview for everyone?" text="The room closes and cannot be opened again. Next you give your feedback." action="End interview" onClose={() => setEnding(false)} onYes={() => run(async () => { await post(`${base}/end`); finish(); })} />}
    </div>
  );
}

function Panel({ id, iv, hasBoard, onClose }: { id: string; iv: any; hasBoard: boolean; onClose: () => void }) {
  const [tab, setTab] = useState('questions'), [asked, setAsked] = useState<string[]>([]), [note, setNote] = useState(''), [snap, setSnap] = useState(false), { busy, run } = useAction(), d = iv.data;
  const save = () => run(async () => { await post(`/interviews/${id}/bookmarks`, { note, snapshot: snap }); setNote(''); setSnap(false); iv.mutate(); });
  return (
    <aside className="absolute inset-x-0 bottom-0 top-[56px] z-20 flex flex-col border-l bg-panel sm:static sm:w-[360px] sm:shrink-0" aria-label="Questions and notes">
      <div className="flex items-center justify-between border-b pl-4 pr-2"><div role="tablist" className="flex">{[['questions', 'Questions'], ['notes', 'Notes'], ['profile', 'Candidate']].map(([k, t]) => <button key={k} role="tab" aria-selected={tab === k} className="tab" onClick={() => setTab(k)}>{t}</button>)}</div><Button kind="ghost" size="icon" aria-label="Close" onClick={onClose}><X size={17} /></Button></div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {!d ? <div className="skeleton h-24" /> : tab === 'questions' ? (d.questions.length ? <ol className="space-y-4">{d.questions.map((q: any) => (
          <li key={q.id}><Check checked={asked.includes(q.id)} onChange={(v) => setAsked(v ? [...asked, q.id] : asked.filter((x) => x !== q.id))}><span className={asked.includes(q.id) ? 'text-dim' : 'font-medium'}>{q.question_text}</span></Check>{q.sample_answer && <details className="ml-6 mt-1 text-[.86rem] text-muted"><summary className="text-link">What a good answer covers</summary><p className="prose-text mt-1">{q.sample_answer}</p></details>}</li>
        ))}</ol> : <p className="text-muted">No questions were prepared for this round.</p>)
          : tab === 'notes' ? (d.bookmarks.length ? <ul className="space-y-3">{d.bookmarks.map((b: any) => <li key={b.id} className="flex gap-3"><span className="num shrink-0 text-dim">{mmss(b.timestamp_ms ?? 0)}</span><span className="prose-text">{b.note}</span></li>)}</ul> : <p className="text-muted">Notes are saved with the time, so you can find the moment later. The candidate cannot see them.</p>)
            : <div className="space-y-4"><div><h2>{d.candidate}</h2><p className="text-muted">{[d.profile?.total_experience_yrs != null && `${d.profile.total_experience_yrs} years`, d.profile?.current_location].filter(Boolean).join(' · ')}</p></div><p className="prose-text">{d.profile?.resume_summary}</p><Skills list={d.profile?.skills} /><Status v={d.match?.stage} /></div>}
      </div>
      {tab !== 'profile' && <form className="space-y-2.5 border-t p-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <textarea aria-label="New note" className="input" rows={2} placeholder="Write a note" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (note.trim().length > 1) save(); } }} />
        <div className="flex items-center justify-between gap-2">{hasBoard ? <Check checked={snap} onChange={setSnap}>Keep the whiteboard with it</Check> : <span />}<Button size="sm" type="submit" busy={busy} disabled={note.trim().length < 2}>Save note</Button></div>
      </form>}
    </aside>
  );
}
