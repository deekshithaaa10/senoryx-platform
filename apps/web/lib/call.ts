'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, post } from './api';

export interface Joined { started_at: string | null; ends_at: string; job: string; round: string; candidate: string; interviewer: string; session: string; side: 'host' | 'candidate'; seq: number; ice_servers: RTCIceServer[] }
type Signal = { cid: string; sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit; state?: { mic: boolean; cam: boolean; screen: boolean }; hello?: true };

/**
 * One video call between two browsers. The server only passes connection messages along.
 * The host always makes the offer. Every attempt has its own id, so messages from an older attempt are ignored.
 */
export function useCall(base: string, joined: Joined | null, local: { mic: MediaStreamTrack | null; cam: MediaStreamTrack | null; screen: MediaStreamTrack | null }) {
  const [remote, setRemote] = useState<MediaStream | null>(null), [present, setPresent] = useState(false), [conn, setConn] = useState<RTCPeerConnectionState>('new');
  const [info, setInfo] = useState<{ status: string; started: string | null; board: number }>({ status: 'in_progress', started: null, board: 0 }), [their, setTheir] = useState({ mic: true, cam: true, screen: false }), [lost, setLost] = useState('');
  const pc = useRef<RTCPeerConnection | null>(null), cid = useRef(''), now = useRef(local); now.current = local;

  const send = useCallback((data: Signal) => api(`${base}/signal`, { body: { data }, headers: { 'x-room-session': joined?.session ?? '' } }).catch(() => {}), [base, joined]);
  const state = () => ({ mic: Boolean(now.current.mic?.enabled), cam: Boolean(now.current.cam?.enabled) || Boolean(now.current.screen), screen: Boolean(now.current.screen) });

  const put = async () => {
    for (const t of pc.current?.getTransceivers() ?? []) {
      const track = t.receiver.track.kind === 'audio' ? now.current.mic : now.current.screen ?? now.current.cam;
      if (t.sender.track !== track) await t.sender.replaceTrack(track).catch(() => {});
    }
  };
  // Muting, camera off and screen sharing while connected.
  useEffect(() => { put(); if (cid.current) send({ cid: cid.current, state: state() }); }, [local.mic, local.cam, local.screen, local.mic?.enabled, local.cam?.enabled, send]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!joined) return;
    let stop = false, seq = joined.seq, peer = '', misses = 0, timer: ReturnType<typeof setTimeout>;
    const host = joined.side === 'host';
    const open = (id: string) => {
      pc.current?.close(); cid.current = id;
      const p = new RTCPeerConnection({ iceServers: joined.ice_servers }), stream = new MediaStream(); pc.current = p; setRemote(null);
      p.onicecandidate = (e) => { if (e.candidate) send({ cid: id, ice: e.candidate.toJSON() }); };
      p.ontrack = (e) => { stream.addTrack(e.track); setRemote(new MediaStream(stream.getTracks())); };
      p.onconnectionstatechange = () => { if (pc.current !== p) return; setConn(p.connectionState); if (p.connectionState === 'connected') send({ cid: id, state: state() }); if (p.connectionState === 'failed' && host && !stop) offer(); };
      return p;
    };
    const offer = async () => { const id = crypto.randomUUID(), p = open(id); p.addTransceiver('audio', { direction: 'sendrecv' }); p.addTransceiver('video', { direction: 'sendrecv' }); await put(); await p.setLocalDescription(); send({ cid: id, sdp: p.localDescription!.toJSON() }); };
    const take = async (s: Signal) => {
      if (s.sdp?.type === 'offer' && !host) {
        const p = open(s.cid); await p.setRemoteDescription(s.sdp); p.getTransceivers().forEach((t) => { t.direction = 'sendrecv'; }); await put();
        await p.setLocalDescription(); send({ cid: s.cid, sdp: p.localDescription!.toJSON() }); return;
      }
      if (s.cid !== cid.current || !pc.current) return;
      if (s.sdp) await pc.current.setRemoteDescription(s.sdp); else if (s.ice) await pc.current.addIceCandidate(s.ice); else if (s.state) setTheir(s.state);
    };
    const poll = async () => {
      try {
        const r = await api(`${base}/poll?after=${seq}`, { headers: { 'x-room-session': joined.session } });
        if (stop) return;
        misses = 0; seq = r.seq; setPresent(r.other_present); setInfo({ status: r.status, started: r.actual_started_at, board: r.board });
        // A new person, or the same person after a reload, needs a fresh connection.
        if (r.other_session && r.other_session !== peer) { peer = r.other_session; if (host) await offer(); }
        for (const s of r.signals) { try { await take(s); } catch (e) { console.warn('Skipped a connection message', e); } }
        if (r.status !== 'in_progress' && r.status !== 'scheduled') return;
      } catch (e) {
        if (stop) return;
        if (e instanceof ApiError && [401, 403, 404, 409].includes(e.status)) { setLost(e.message); return; }
        misses++;
      }
      timer = setTimeout(poll, misses ? Math.min(1000 * misses, 5000) : 1000);
    };
    poll();
    return () => { stop = true; clearTimeout(timer); pc.current?.close(); pc.current = null; cid.current = ''; };
  }, [base, joined]); // eslint-disable-line react-hooks/exhaustive-deps

  const leave = () => post(`${base}/leave`).catch(() => {});
  return { remote, present, conn, info, their, lost, leave };
}
