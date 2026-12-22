// Where an alert leads when it is clicked (spec S5, BR-9).
const PAGES: Record<string, string> = { interview: '/interviews/', report: '/reports/', candidate: '/candidates/', job: '/jobs/' };

export function alertHref(a: { entity_type?: string | null; entity_id?: string | null }) {
  if (a.entity_type === 'work_queue') return '/queue';
  if (a.entity_type === 'integration') return '/settings?tab=integrations';
  const page = a.entity_type && PAGES[a.entity_type];
  return page ? page + a.entity_id : null;
}

const TEAM = ['invite_bounced', 'scheduling_conflict', 'overdue_feedback', 'scorecard_ready'];
/** Who gets a kind of message. The reminder goes to both sides of the interview (REQ-4). */
export const ruleFor = (kind: string) => (TEAM.includes(kind) ? 'To your team' : kind === 'reminder_1h' ? 'To the candidate and the interviewer' : 'To the candidate');
/** The channels that a kind of message can use, so each of them has a switch. The team never gets WhatsApp, and a candidate has no alerts. */
export const ruleWays = (kind: string) => ['email_enabled', 'sms_enabled', ...(TEAM.includes(kind) ? [] : ['whatsapp_enabled']), ...(kind === 'candidate_invite' ? [] : ['in_app_enabled'])];
