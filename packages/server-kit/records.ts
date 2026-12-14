import { randomUUID } from 'node:crypto';
import { isLocal } from './config.ts';
import type { Tx } from './db.ts';
import { ROLE_LABEL, type Actor } from './http.ts';
import { notConnected } from './senders.ts';
import { traceparent } from './trace.ts';

/** Every change writes one line to the append-only activity history, in the same transaction. */
export async function audit(tx: Tx, a: Actor, e: {
  type: string; id: string; action: string; summary: string; before?: unknown; after?: unknown;
}) {
  await tx.q(
    `INSERT INTO entity_audit_logs (tenant_id, entity_type, entity_id, action, summary_text, actor_user_id, actor_name, actor_role, source, before_json, after_json, request_id, ip_address)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [a.tenantId, e.type, e.id, e.action, e.summary, a.kind === 'staff' ? a.id : null, a.name, ROLE_LABEL[a.role] ?? a.role, a.source,
      e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null, a.requestId ?? null, a.ip ?? null]);
}

/** Anything that leaves the system is written here first. The relay worker picks it up after commit. */
export async function emit(tx: Tx, tenantId: string, type: string, id: string, event: string, payload: Record<string, unknown> = {}) {
  await tx.q('INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_name, payload_json, traceparent) VALUES ($1,$2,$3,$4,$5,$6)',
    [tenantId, type, id, event, JSON.stringify(payload), traceparent()]);
}

export async function queueTask(tx: Tx, tenantId: string, t: {
  category: 'scheduling_conflict' | 'failed_invitation' | 'overdue_feedback' | 'question_review' | 'availability_request' | 'access_review' | 'system_issue';
  title: string; detail?: string; team?: 'recruiter' | 'interviewer' | 'org_admin' | 'shared';
  jobId?: string | null; candidateId?: string | null; interviewId?: string | null; dueHours?: number; ownerId?: string | null; actorId?: string | null;
}) {
  const row = await tx.one(
    `INSERT INTO work_queue_tasks (tenant_id, queue_team, category, title, detail, job_id, candidate_id, interview_id, due_at, status, claimed_by_user_id, claimed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8, NOW() + $9 * INTERVAL '1 hour', $10, $11, CASE WHEN $11::uuid IS NULL THEN NULL ELSE NOW() END) RETURNING *`,
    [tenantId, t.team ?? 'recruiter', t.category, t.title, t.detail ?? null, t.jobId ?? null, t.candidateId ?? null, t.interviewId ?? null,
      t.dueHours ?? 24, t.ownerId ? 'claimed' : 'open', t.ownerId ?? null]);
  await tx.q(`INSERT INTO work_queue_events (tenant_id, task_id, event_type, actor_user_id, note) VALUES ($1,$2,'created',$3,$4)`,
    [tenantId, row!.id, t.actorId ?? null, t.actorId ? null : 'Added automatically']);
  await emit(tx, tenantId, 'work_queue', row!.id, 'queue.task_created', { category: t.category, title: t.title });
  return row!;
}

/**
 * Alert for named people, or for everyone holding one of the given roles. With a trigger, the organization's
 * notification rules decide whether it shows in the app and whether it is also sent by email or SMS. Never by WhatsApp:
 * it only delivers approved wording, and these are our own words.
 */
export async function alert(tx: Tx, tenantId: string, to: { users?: (string | null | undefined)[]; roles?: string[] }, a: {
  trigger?: Trigger; severity?: 'info' | 'warning' | 'critical'; title: string; detail: string; type?: string; id?: string;
}) {
  const people = await tx.q(
    `SELECT DISTINCT u.id, u.email::text AS email, u.phone_e164 FROM organization_memberships m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.status = 'active' AND (m.user_id = ANY($2::uuid[]) OR m.role = ANY($3::text[]))`, [tenantId, (to.users ?? []).filter(Boolean), to.roles ?? []]);
  const rule = a.trigger && await tx.one('SELECT * FROM notification_rules WHERE trigger_event = $1', [a.trigger]);
  for (const p of people) {
    if (!rule || rule.in_app_enabled) {
      await tx.q('INSERT INTO alerts (tenant_id, recipient_user_id, severity, title, detail, entity_type, entity_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [tenantId, p.id, a.severity ?? 'info', a.title, a.detail, a.type ?? null, a.id ?? null]);
    }
    if (!rule) continue;
    const text = rule.sms_enabled && p.phone_e164 && !(await phoneBlocked(tx, tenantId, { phone: p.phone_e164, channel: 'sms', trigger: rule.trigger_event }));
    const on = { email: rule.email_enabled && p.email, sms: text && p.phone_e164 };
    for (const [channel, recipient] of Object.entries(on)) {
      if (recipient) await emit(tx, tenantId, a.type ?? 'alert', a.id ?? p.id, 'comms.message_requested', { trigger: a.trigger, channel, recipient, subject: channel === 'email' ? a.title : null, body: channel === 'email' ? a.detail : `${a.title}. ${a.detail}`, key: `${randomUUID()}` });
    }
  }
}

/**
 * Why a person cannot be reached by SMS or WhatsApp, or null when they can. Asked before a message is queued, and again
 * just before it leaves, because a STOP can arrive in between.
 */
export async function phoneBlocked(tx: Tx, tenantId: string, m: { phone: string; channel: 'sms' | 'whatsapp'; trigger: string }): Promise<string | null> {
  const missing = isLocal ? null : notConnected(m.channel);
  if (missing) return missing;
  const p = await tx.one('SELECT stopped_at, whatsapp_agreed_at FROM phone_permissions WHERE tenant_id = $1 AND phone_e164 = $2', [tenantId, m.phone]);
  if (p?.stopped_at) return 'This person asked us to stop sending messages to their phone.';
  if (m.channel === 'sms') return null;
  const t = await template(tx, m.trigger, 'whatsapp');
  if (!t) return 'WhatsApp only delivers wording it has approved, so write by email or SMS instead.';
  if (!p?.whatsapp_agreed_at) return 'This person has not agreed to WhatsApp messages.';
  return isLocal || t.provider_template_id ? null : 'WhatsApp has not approved the wording of this message yet.';
}
const template = (tx: Tx, trigger: string, channel: string) => tx.one(
  `SELECT * FROM notification_templates WHERE trigger_event = $1 AND channel = $2 AND is_active ORDER BY tenant_id NULLS LAST, version DESC LIMIT 1`, [trigger, channel]);

export type Trigger = 'candidate_invite' | 'reminder_1h' | 'scheduling_conflict' | 'overdue_feedback' | 'scorecard_ready' | 'invite_bounced';
const fill = (t: string, v: Record<string, string>) => t.replace(/\{\{(\w+)\}\}/g, (_, k) => v[k] ?? '');

/**
 * Queues email, SMS and WhatsApp for one event, following the organization's notification rules.
 * With `only`, one channel is used whatever the rules say: the fallback after a message did not arrive.
 * Returns how many messages were queued.
 */
export async function notify(tx: Tx, tenantId: string, n: {
  trigger: Trigger; email?: string | null; phone?: string | null; vars: Record<string, string>;
  type: string; id: string; key: string; only?: 'sms' | 'whatsapp';
}) {
  const rule = await tx.one('SELECT * FROM notification_rules WHERE trigger_event = $1', [n.trigger]);
  const on: Record<string, string | null | undefined> = n.only ? { [n.only]: n.phone } : {
    email: (rule?.email_enabled ?? true) ? n.email : null,
    sms: rule?.sms_enabled ? n.phone : null,
    whatsapp: rule?.whatsapp_enabled ? n.phone : null,
  };
  let queued = 0;
  for (const [channel, recipient] of Object.entries(on)) {
    if (!recipient || (channel !== 'email' && await phoneBlocked(tx, tenantId, { phone: recipient, channel: channel as 'sms' | 'whatsapp', trigger: n.trigger }))) continue;
    const t = await template(tx, n.trigger, channel);
    if (!t) continue;
    await emit(tx, tenantId, n.type, n.id, 'comms.message_requested', {
      trigger: n.trigger, channel, recipient, subject: t.subject_template ? fill(t.subject_template, n.vars) : null,
      body: fill(t.body_template, n.vars), key: `${n.key}:${channel}`,
      ...(t.provider_template_id ? { template: { id: t.provider_template_id, values: t.provider_variables.map((k: string) => n.vars[k] ?? '') } } : {}),
    });
    queued++;
  }
  return queued;
}

export const when = (d: Date | string, timeZone = 'Asia/Kolkata') =>
  new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone }).format(new Date(d));
