const TZ = 'Asia/Kolkata';
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: TZ, ...o });
const day = f({ weekday: 'short', day: 'numeric', month: 'short' }), full = f({ day: 'numeric', month: 'short', year: 'numeric' });
const clock = f({ hour: 'numeric', minute: '2-digit', hour12: true });

/** Dates in India time, whatever the computer is set to. */
export const isoDay = (d: string | Date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d));
export const time = (d: string | Date) => clock.format(new Date(d)).toLowerCase();
export const date = (d: string | Date) => full.format(new Date(d));
export function dayName(d: string | Date) {
  const n = Math.round((Date.parse(isoDay(d)) - Date.parse(isoDay())) / 86_400_000);
  return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : day.format(new Date(d));
}
export const when = (d: string | Date) => `${dayName(d)}, ${time(d)}`;
export const toIso = (dayStr: string, hhmm: string) => new Date(`${dayStr}T${hhmm}:00+05:30`).toISOString();
export function ago(d: string | Date) {
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  return s < 60 ? 'Just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86_400 && dayName(d) === 'Today' ? `${Math.floor(s / 3600)} hr ago` : when(d);
}
export const inr = (n: number | string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(Number(n));
export const lakh = (n: number) => `${+(n / 100_000).toFixed(1)}`;
export const mmss = (ms: number) => `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
export const initials = (s = '') => s.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The round's pass mark is the lowest score that passes (S9 BR-4). It is empty when the round was removed. */
export const passNote = (score: number, mark?: number | null) =>
  mark == null ? 'This round has no pass score.' : `${score > mark ? 'Above' : score < mark ? 'Below' : 'Meets'} the pass score of ${mark}.`;
export const RANKING_WEIGHTS = [['technical_weight_pct', 'Technical and problem solving'], ['behavioral_weight_pct', 'Behaviour and role fit'], ['communication_weight_pct', 'Communication'], ['ai_screening_weight_pct', 'AI interview']] as const;

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | '';
export const STAGES = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
const words: Record<string, string> = {
  advance: 'Move forward', hold: 'On hold', decline: 'Not moving forward', ai_voice: 'AI voice', ai_avatar: 'AI avatar', human_video: 'Video with interviewer', full_time: 'Full time', part_time: 'Part time', onsite: 'On site', system_design: 'System design',
  reschedule_requested: 'New time requested', no_show: 'No-show', in_progress: 'In progress', in_review: 'Waiting for approval', dead_letter: 'Gave up', org_admin: 'Organization admin',
  internal_interviewer: 'Interviewer', external_expert: 'External expert', scheduling_conflict: 'Scheduling', failed_invitation: 'Invitation', overdue_feedback: 'Feedback', question_review: 'Questions', availability_request: 'Availability', access_review: 'General', system_issue: 'System',
  work_queue: 'Work queue', question_bank: 'Question bank', comms: 'Messages', sms: 'SMS', whatsapp: 'WhatsApp', pan: 'PAN card', aadhaar_masked: 'Masked Aadhaar', bank_proof: 'Bank proof', ats_api: 'ATS',
  candidate_invite: 'Interview invitation', reminder_1h: 'Reminder one hour before', invite_bounced: 'Invitation did not arrive', scorecard_ready: 'Feedback is ready', team_invite: 'Team invitation', interview_cancelled: 'Interview cancelled', manual: 'Message', dpdp: 'DPDP',
  recording_transcription: 'Recording and transcript', ai_face_anti_spoof: 'Identity check on video', data_processing_dpdp: 'Use of personal data',
};
export const label = (s?: string | null) => (!s ? '' : words[s] ?? (s[0].toUpperCase() + s.slice(1)).replaceAll('_', ' '));
export const tone = (s?: string | null): Tone =>
  ['open', 'active', 'approved', 'completed', 'hired', 'advance', 'delivered', 'paid', 'accepted', 'verified', 'offer', 'created'].includes(s ?? '') ? 'ok'
    : ['paused', 'hold', 'in_review', 'reschedule_requested', 'pending', 'retrying', 'processing', 'warning', 'queued', 'invited', 'draft', 'duplicate_skipped'].includes(s ?? '') ? 'warn'
      : ['rejected', 'declined', 'decline', 'cancelled', 'no_show', 'failed', 'bounced', 'dead_letter', 'suspended', 'critical', 'invalid_row'].includes(s ?? '') ? 'bad'
        : ['scheduled', 'in_progress', 'interview', 'reviewed', 'shortlisted', 'screening', 'claimed', 'sent', 'info', 'reused', 'filled'].includes(s ?? '') ? 'info' : '';

/** Staff can open the room from 15 minutes before the start until it ends. */
export const canJoin = (iv: any) => iv.status === 'in_progress' || (iv.status === 'scheduled' && new Date(iv.scheduled_start_at).getTime() - Date.now() < 15 * 60_000 && new Date(iv.scheduled_end_at).getTime() + 30 * 60_000 > Date.now());
