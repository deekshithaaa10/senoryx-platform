import { isLocal } from '../../packages/server-kit/config.ts';
import { decrypt, hmac, sha256 } from '../../packages/server-kit/crypto.ts';
import { withSystem, withTenant, type Tx } from '../../packages/server-kit/db.ts';
import { deleteStored } from '../../packages/server-kit/files.ts';
import { HIRING, system } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { deliver } from '../../packages/server-kit/providers.ts';
import { SendError, sendEmail } from '../../packages/server-kit/senders.ts';
import { alert, audit, notify, phoneBlocked, queueTask, when } from '../../packages/server-kit/records.ts';
import { traceId, withTrace } from '../../packages/server-kit/trace.ts';
import { EVENTS, assertPublicUrl } from '../core-node/ats-billing-service.ts';
import { readResumeJob, scoreApplicationJob } from '../core-node/candidates-ai.ts';
import { expireCopies } from '../core-node/candidates-pipeline-service.ts';
import { holdCandidate, messageFailed, webhookFailed } from '../core-node/notification-service.ts';
import { opsSweep, recoverDelivery } from '../intelligent/ops-agents-service.ts';
import { indexSweep } from '../intelligent/search-index.ts';

/** Moves committed outbox events into background jobs. Safe to run twice: every job has a unique key. */
export async function relayOutbox() {
  return withSystem(async (tx) => {
    const events = await tx.q('SELECT *, created_at::text AS asked_at FROM outbox_events WHERE published_at IS NULL ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED');
    for (const e of events) {
      const add = (type: string, payload: unknown, key: string, max = 5) => tx.q(
        'INSERT INTO background_jobs (tenant_id, job_type, payload_json, idempotency_key, max_attempts, traceparent) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO NOTHING', [e.tenant_id, type, JSON.stringify(payload), key, max, e.traceparent]);
      if (e.event_name === 'comms.message_requested') {
        // A second attempt by phone is already late, so it gives up in minutes and a person is told.
        await add('send_notification', { ...e.payload_json, entity_type: e.aggregate_type, entity_id: e.aggregate_id, asked_at: e.asked_at }, `msg:${e.payload_json.key}`, String(e.payload_json.key).startsWith('fallback:') ? 3 : 5);
      } else if (e.event_name === 'comms.email_bounced' || e.event_name === 'comms.sms_failed') {
        await add('run_ops_agent', { delivery_id: e.payload_json.delivery_id, trigger: e.event_name, event_id: e.id }, `ops:${e.id}`);
      } else if (e.event_name === 'ats.webhook_failed') {
        await webhookFailed(tx, e as any);
      } else if (S3_JOBS[e.event_name]) {
        // S3: reading, scoring and file deletion run after messages and webhooks (lower priority). A newer score request replaces a waiting one.
        const [type, max] = S3_JOBS[e.event_name]!;
        if (type === 'score_application') {
          await tx.q(`UPDATE background_jobs SET status = 'completed', completed_at = NOW(), last_error = 'Replaced by a newer request' WHERE job_type = 'score_application' AND status IN ('queued', 'retrying') AND payload_json->>'application_id' = $1`, [e.payload_json.application_id]);
        }
        const { not_before, ...payload } = e.payload_json;
        await tx.q('INSERT INTO background_jobs (tenant_id, job_type, payload_json, idempotency_key, max_attempts, priority, run_after, traceparent) VALUES ($1,$2,$3,$4,$5,8,COALESCE($6::timestamptz, NOW()),$7) ON CONFLICT (idempotency_key) DO NOTHING',
          [e.tenant_id, type, JSON.stringify(payload), `${type}:${e.id}`, max, not_before ?? null, e.traceparent]);
      }
      if ((EVENTS as readonly string[]).includes(e.event_name) || e.event_name === 'ats.webhook_requested') {
        const hooks = await tx.q('SELECT id FROM ats_webhooks WHERE tenant_id = $1 AND is_active AND ($2::uuid = id OR $3 = ANY(subscribed_events))', [e.tenant_id, e.payload_json.webhook_id ?? null, e.event_name]);
        for (const h of hooks) {
          const d = await tx.one('INSERT INTO ats_webhook_deliveries (tenant_id, webhook_id, event_type, payload_json, attempt_count) VALUES ($1,$2,$3,$4,0) RETURNING id',
            [e.tenant_id, h.id, e.event_name === 'ats.webhook_requested' ? 'test' : e.event_name, JSON.stringify({ id: e.id, type: e.event_name === 'ats.webhook_requested' ? 'test' : e.event_name, created_at: e.created_at, data: e.payload_json })]);
          await add('deliver_ats_webhook', { delivery_id: d!.id }, `hook:${d!.id}`);
        }
      }
      // Message text can hold a private interview link, so it is dropped once handed over.
      await tx.q(`UPDATE outbox_events SET published_at = NOW(), payload_json = CASE WHEN event_name = 'comms.message_requested' THEN payload_json - 'body' - 'template' ELSE payload_json END WHERE id = $1`, [e.id]);
    }
    return events.length;
  });
}

/** S3's request events: the job each one becomes, and how many tries it gets. A file is deleted however long it takes (BR-12). */
const S3_JOBS: Record<string, [string, number]> = {
  'ai.resume_parse_requested': ['parse_resume', 5], 'ai.match_score_requested': ['score_application', 5], 'files.delete_requested': ['delete_file', 10_000],
};

// Waits before attempts 2 to 5. Short on your own machine, so you can watch it happen.
const WAITS = isLocal ? [2, 4, 8, 16] : [60, 300, 1800, 7200];
class GiveUp extends Error {}
/** A message that may be out already, or that nothing can send yet, is not tried again. */
const notAgain = (err: unknown) => (err instanceof SendError && (err.unclear || err.setup) ? new GiveUp(err.message) : err);

/**
 * Does the jobs that are due, the most urgent first. Webhooks come after messages, whoever asked for them. After `ms` it
 * starts no new one, so that the outbox is read again soon (BR-10).
 */
export async function runJobs(limit = 50, ms = 10_000) {
  const until = Date.now() + ms;
  let ran = 0;
  for (; ran < limit && (!ran || Date.now() < until); ran++) {
    const job = await withSystem((tx) => tx.one(
      `UPDATE background_jobs SET status = 'running', attempts = attempts + 1, locked_at = NOW(), locked_by = $1 WHERE id = (
         SELECT id FROM background_jobs WHERE (status IN ('queued','retrying') AND run_after <= NOW()) OR (status = 'running' AND locked_at < NOW() - INTERVAL '5 minutes')
          ORDER BY CASE WHEN job_type = 'deliver_ats_webhook' THEN GREATEST(priority, 7) ELSE priority END, created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [`worker-${process.pid}`]));
    if (!job) break;
    try {
      const handler = handlers[job.job_type];
      if (!handler) throw new GiveUp(`This server does not know the job "${job.job_type}"`);
      await withTrace(job.traceparent, async () => handler(job), 'background_job');
      await withSystem((tx) => tx.q(`UPDATE background_jobs SET status = 'completed', completed_at = NOW(), payload_json = payload_json - 'body' - 'template' WHERE id = $1 AND attempts = $2`, [job.id, job.attempts]));
    } catch (err: any) {
      const last = err instanceof GiveUp || job.attempts >= job.max_attempts;
      log(last ? 'error' : 'warn', 'job_failed', { job_type: job.job_type, job_id: job.id, attempt: job.attempts, message: err.message });
      // Giving a message up and handing it to delivery recovery are one step, so a stop in between loses nothing (EC-13).
      await withTrace(job.traceparent, () => withSystem(async (tx) => {
        // The candidate is locked first, then the delivery, then the job, in the same order as everywhere else.
        const lost = last && job.job_type === 'send_notification';
        if (lost && (await holdCandidate(tx, job.payload_json.entity_id))?.erased_at) return drop(tx, job);
        const d = lost ? await tx.one('SELECT * FROM notification_deliveries WHERE idempotency_key = $1 FOR UPDATE', [job.payload_json.key]) : null;
        const known = d && ['sent', 'delivered', 'bounced'].includes(d.status), status = known ? 'completed' : last ? 'dead_letter' : 'retrying';
        const kept = await tx.one(
          `UPDATE background_jobs SET status = $2, last_error = $3, run_after = NOW() + $4 * INTERVAL '1 second', completed_at = CASE WHEN $2 = 'completed' THEN NOW() END,
                  payload_json = CASE WHEN $2 = 'retrying' THEN payload_json ELSE payload_json - 'body' - 'template' END WHERE id = $1 AND attempts = $5 RETURNING id`, // another worker may have taken it over since
          [job.id, status, String(err.message).slice(0, 500), WAITS[Math.min(job.attempts - 1, WAITS.length - 1)], job.attempts]);
        if (!kept || status !== 'dead_letter') return;
        await tx.q('INSERT INTO job_dead_letters (original_job_id, tenant_id, job_type, payload_json, error_stack) VALUES ($1,$2,$3,$4,$5)', [job.id, job.tenant_id, job.job_type, JSON.stringify({ ...job.payload_json, body: undefined, template: undefined }), String(err.stack ?? err)]);
        // Without a delivery, every try ended before the message was handed over.
        if (d || (lost && job.payload_json.recipient)) await messageFailed(tx, d ?? await begin(tx, job), err instanceof SendError || err instanceof GiveUp ? err.message : 'Something went wrong on our side while we were sending this', 'failed');
      }));
    }
  }
  return ran;
}

/**
 * Why an invitation or a reminder would be wrong by now, or null when it is still right. A message can wait for hours
 * while a provider is down, and the interview can change in that time.
 */
async function outdated(tx: Tx, m: any): Promise<string | null> {
  if (m.entity_type !== 'interview' || !['candidate_invite', 'reminder_1h'].includes(m.trigger)) return null;
  const iv = await tx.one(
    `SELECT i.status, i.scheduled_start_at <= NOW() AS begun, p.invite_token_hash AS link,
            EXISTS (SELECT 1 FROM interview_reschedule_logs r WHERE r.interview_id = i.id AND r.new_start_at <> r.old_start_at AND r.created_at > $2::timestamptz) AS moved
       FROM interviews i LEFT JOIN interview_participants p ON p.interview_id = i.id AND p.participant_type = 'candidate' WHERE i.id = $1`, [m.entity_id, m.asked_at ?? null]);
  if (!iv || iv.status === 'cancelled') return 'Not sent: the interview was cancelled in the meantime';
  if (iv.begun || !['invited', 'scheduled', 'reschedule_requested'].includes(iv.status)) return 'Not sent: the interview had already started';
  if (iv.moved) return 'Not sent: the interview was moved to another time in the meantime';
  const token = JSON.stringify([m.body, m.template]).match(/\/i\/([\w-]+)/)?.[1];
  return token && m.trigger === 'candidate_invite' && sha256(token) !== iv.link ? 'Not sent: a newer link was made in the meantime' : null;
}

/** No message goes out about someone who was erased, to them or to the team, and nothing about it is kept (NFR-2). */
async function drop(tx: Tx, job: any) {
  await tx.q('DELETE FROM background_jobs WHERE id = $1', [job.id]);
  await tx.q(`DELETE FROM outbox_events WHERE event_name = 'comms.message_requested' AND aggregate_id = $1 AND payload_json->>'key' = $2`, [job.payload_json.entity_id, job.payload_json.key]);
  log('info', 'message_dropped', { job_id: job.id, reason: 'candidate_erased' });
}

/** The row of a message in the list of messages, with one more try counted. */
const begin = async (tx: Tx, { tenant_id, payload_json: m }: any) => (await tx.one(
  `INSERT INTO notification_deliveries (tenant_id, trigger_event, channel, provider, recipient_address, entity_type, entity_id, idempotency_key, subject, attempt_count, trace_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10)
   ON CONFLICT (idempotency_key) DO UPDATE SET attempt_count = notification_deliveries.attempt_count + 1 RETURNING *`,
  [tenant_id, m.trigger, m.channel, m.channel === 'email' ? 'aws_ses' : 'twilio', m.recipient, m.entity_type, m.entity_id, m.key, m.subject, traceId()]))!;

const handlers: Record<string, (job: any) => Promise<void>> = {
  async send_notification(job) {
    const m = job.payload_json;
    // One transaction, saved right before the message is handed over. If anything in it fails, the message has not left and is tried again (BR-4).
    const d = await withTenant(job.tenant_id, async (tx) => {
      const about = await holdCandidate(tx, m.entity_id);
      if (about?.erased_at) { await drop(tx, job); return null; }
      // Deleted by an erasure, or taken over by another worker because this one was too slow.
      if (!await tx.one('SELECT id FROM background_jobs WHERE id = $1 AND attempts = $2', [job.id, job.attempts])) return null;
      const row = await begin(tx, job);
      if (!['queued', 'failed'].includes(row.status)) return null; // already sent by an earlier run
      // Still "queued" from an earlier run means that run stopped halfway. The message may be out, so it is not sent twice.
      if (row.attempt_count > 1 && row.status === 'queued') throw new GiveUp('We were interrupted while sending this, so it may or may not have been sent');
      if (job.attempts > job.max_attempts) throw new GiveUp(row.error_detail ?? 'Every try failed'); // stopped after the last try
      const late = await outdated(tx, m);
      if (late) { // Nothing went wrong, so no other channel is tried and nobody is told.
        await tx.q(`UPDATE notification_deliveries SET status = 'failed', error_detail = $2 WHERE id = $1`, [row.id, late]);
        return null;
      }
      const no = m.channel === 'email' ? null : await phoneBlocked(tx, job.tenant_id, { phone: m.recipient, channel: m.channel, trigger: m.trigger });
      if (no) { await messageFailed(tx, row, no, 'failed'); return null; }
      // From here on it may be out, on a later try too. "Queued" says so to the next run if this one stops halfway.
      if (row.status === 'failed') await tx.q(`UPDATE notification_deliveries SET status = 'queued' WHERE id = $1`, [row.id]);
      return row;
    });
    if (!d) return;
    let r: Awaited<ReturnType<typeof deliver>>;
    try {
      r = await deliver({ tenantId: job.tenant_id, deliveryId: d.id, channel: m.channel, recipient: m.recipient, subject: m.subject, body: m.body, template: m.template });
    } catch (err: any) {
      const open = await withTenant(job.tenant_id, (tx) => tx.one(
        `UPDATE notification_deliveries SET status = CASE WHEN $3::boolean THEN status ELSE 'failed' END, error_detail = $2 WHERE id = $1 AND status IN ('queued', 'failed') RETURNING id`,
        [d.id, String(err.message).slice(0, 300), err instanceof SendError && Boolean(err.unclear)]));
      if (!open) return; // the provider's own report was quicker than its answer to us, or the person was erased
      throw notAgain(err);
    }
    const save = () => withTenant(job.tenant_id, async (tx) => {
      // The provider's own report can arrive before this line runs. What it said stays.
      await tx.q(`UPDATE notification_deliveries SET status = CASE WHEN status IN ('delivered', 'bounced') THEN status WHEN $2 = 'delivered' THEN 'delivered' ELSE 'sent' END, provider_message_id = $3, sent_at = NOW(),
                         delivered_at = CASE WHEN $2 = 'delivered' THEN NOW() ELSE delivered_at END, error_detail = CASE WHEN status = 'bounced' THEN error_detail END WHERE id = $1`, [d.id, r.status, r.providerId]);
      if (r.status === 'bounced') await messageFailed(tx, d, r.error ?? 'Returned by the mail server');
    });
    // Once more if that fails, because the message is out and its link may be in use.
    await save().catch(save).catch((err) => {
      log('error', 'delivery_not_saved', { delivery_id: d.id, message: err.message });
      throw new GiveUp('We could not save what became of this message, so it may or may not have been sent');
    });
  },

  /** For the people who run the platform. They belong to no company, so no company sees this among its messages. */
  async email_platform_admin(job) {
    const m = job.payload_json;
    if (isLocal) return void await withTenant(job.tenant_id, (tx) => tx.q(`INSERT INTO local_messages (tenant_id, channel, recipient, subject, body) VALUES ($1, 'email', $2, $3, $4)`, [job.tenant_id, m.recipient, m.subject, m.text]));
    const r = await sendEmail({ to: m.recipient, subject: m.subject, body: m.text }).catch((err) => { throw err instanceof SendError && err.setup ? err : notAgain(err); }); // a refused sign-in may be put right in time
    if (r.status === 'bounced') throw new GiveUp(r.error ?? 'Returned by the mail server');
  },

  run_ops_agent: (job) => recoverDelivery(job.tenant_id, job.payload_json),

  // S3 (candidates-ai.ts).
  parse_resume: readResumeJob,
  score_application: scoreApplicationJob,
  async delete_file(job) { await deleteStored(job.payload_json.key); },

  async deliver_ats_webhook(job) {
    const d = await withTenant(job.tenant_id, (tx) => tx.one('SELECT d.*, w.target_url, w.signing_secret_enc, w.is_active FROM ats_webhook_deliveries d JOIN ats_webhooks w ON w.id = d.webhook_id WHERE d.id = $1', [job.payload_json.delivery_id]));
    if (!d || d.status === 'delivered' || !d.is_active) return;
    const payload = JSON.stringify(d.payload_json), time = Math.floor(Date.now() / 1000);
    let status: number | null = null, text = '';
    try {
      await assertPublicUrl(d.target_url); // checked again here in case the address now points somewhere else
      const res = await fetch(d.target_url, {
        method: 'POST', body: payload, redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'user-agent': 'Senoryx-Webhooks/1', 'x-innoclique-event': d.event_type, 'x-innoclique-delivery': d.id, 'x-innoclique-timestamp': String(time), 'x-innoclique-signature': `sha256=${hmac(decrypt(d.signing_secret_enc), `${time}.${payload}`)}` },
      });
      status = res.status; text = (await res.text()).slice(0, 300);
    } catch (err: any) { text = String(err.cause?.code ?? err.message).slice(0, 300); }
    const ok = status != null && status >= 200 && status < 300, last = job.attempts >= job.max_attempts;
    await withTenant(job.tenant_id, async (tx) => {
      await tx.q(`UPDATE ats_webhook_deliveries SET http_status = $2, response_excerpt = $3, attempt_count = $4, status = $5, next_retry_at = CASE WHEN $5 = 'retrying' THEN NOW() + $6 * INTERVAL '1 second' END WHERE id = $1`,
        [d.id, status, text, job.attempts, ok ? 'delivered' : last ? 'dead_letter' : 'retrying', WAITS[Math.min(job.attempts - 1, WAITS.length - 1)]]);
      if (!ok && last) await alert(tx, job.tenant_id, { roles: ['org_admin'] }, { severity: 'critical', title: 'A webhook gave up after 5 tries', detail: `${new URL(d.target_url).host} did not accept "${d.event_type}" (${status ?? text}).`, type: 'integration', id: d.webhook_id });
    });
    if (!ok) throw new Error(`INC_COMMS_004 ${status ?? text}`);
  },
};

/** One-hour reminders, late feedback and data retention. Each step can run again without repeating itself. */
export async function sweep() {
  const soon = await withSystem((tx) => tx.q(
    `SELECT i.id, i.tenant_id, i.scheduled_start_at, c.full_name, c.email::text AS email, c.phone_e164, j.title, o.name AS organization, i.interviewer_user_id FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id JOIN organizations o ON o.id = i.tenant_id
      WHERE i.status = 'scheduled' AND i.scheduled_start_at BETWEEN NOW() AND NOW() + INTERVAL '1 hour'
        AND NOT EXISTS (SELECT 1 FROM entity_audit_logs l WHERE l.entity_id = i.id AND l.action = 'reminder_sent' AND l.after_json->>'starts_at' = to_json(i.scheduled_start_at)#>>'{}')`));
  for (const i of soon) {
    await withTenant(i.tenant_id, async (tx) => {
      await notify(tx, i.tenant_id, { trigger: 'reminder_1h', email: i.email, phone: i.phone_e164, type: 'interview', id: i.id, key: `rem:${i.id}:${new Date(i.scheduled_start_at).getTime()}`, vars: { name: i.full_name.split(' ')[0], job: i.title, organization: i.organization, time: `${when(i.scheduled_start_at)} IST` } });
      await alert(tx, i.tenant_id, { users: [i.interviewer_user_id] }, { trigger: 'reminder_1h', title: 'Interview in the next hour', detail: `${i.full_name}, ${i.title}, ${when(i.scheduled_start_at)}`, type: 'interview', id: i.id });
      await tx.q(`INSERT INTO entity_audit_logs (tenant_id, entity_type, entity_id, action, summary_text, actor_name, actor_role, source, after_json) SELECT $1,'interview',id,'reminder_sent',$3,'Senoryx','Automation','background_job', json_build_object('starts_at', scheduled_start_at)::jsonb FROM interviews WHERE id = $2`, [i.tenant_id, i.id, `Reminded ${i.full_name} about the interview`]);
    });
  }

  const late = await withSystem((tx) => tx.q(
    `SELECT i.id, i.tenant_id, i.job_id, i.candidate_id, i.interviewer_user_id, c.full_name, j.title, u.full_name AS interviewer, u.email::text AS email FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id JOIN users u ON u.id = i.interviewer_user_id
      WHERE i.status = 'completed' AND i.actual_ended_at < NOW() - INTERVAL '24 hours' AND NOT EXISTS (SELECT 1 FROM scorecards s WHERE s.interview_id = i.id) AND NOT EXISTS (SELECT 1 FROM work_queue_tasks t WHERE t.interview_id = i.id AND t.category = 'overdue_feedback')`));
  for (const i of late) {
    await withTenant(i.tenant_id, async (tx) => {
      await queueTask(tx, i.tenant_id, { category: 'overdue_feedback', team: 'interviewer', title: `Feedback is late for ${i.full_name}`, detail: `${i.title}. Waiting on ${i.interviewer}.`, jobId: i.job_id, candidateId: i.candidate_id, interviewId: i.id, dueHours: 12 });
      await alert(tx, i.tenant_id, { users: [i.interviewer_user_id], roles: HIRING }, { trigger: 'overdue_feedback', severity: 'warning', title: 'Feedback is late', detail: `${i.interviewer} has not submitted feedback for ${i.full_name}.`, type: 'interview', id: i.id });
    });
  }
  await releaseTasks();
  await retention();
}

/** Someone who was suspended, removed or given another role cannot finish their tasks, so these go back to the queue. */
async function releaseTasks() {
  await withSystem(async (tx) => {
    const tasks = await tx.q(
      `WITH held AS (
         SELECT t.id, u.id AS who, u.full_name, (SELECT m.status FROM organization_memberships m WHERE m.tenant_id = t.tenant_id AND m.user_id = u.id ORDER BY m.status = 'active' DESC, m.updated_at DESC LIMIT 1) AS membership
           FROM work_queue_tasks t LEFT JOIN users u ON u.id = t.claimed_by_user_id
          WHERE t.status = 'claimed' AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.tenant_id = t.tenant_id AND m.user_id = t.claimed_by_user_id AND m.status = 'active' AND m.role IN ('org_admin', 'recruiter', 'internal_interviewer'))
          FOR UPDATE OF t SKIP LOCKED)
       UPDATE work_queue_tasks t SET status = 'open', claimed_by_user_id = NULL, claimed_at = NULL, version = t.version + 1, updated_at = NOW() FROM held WHERE t.id = held.id
        RETURNING t.id, t.tenant_id, t.title, held.who, held.full_name, held.membership`);
    for (const t of tasks) {
      const why = `${t.full_name ?? 'The person who had it'} ${t.membership === 'active' ? 'has a role now that does not work with tasks' : t.membership === 'suspended' ? 'was suspended' : 'is no longer on the team'}`;
      await tx.q(`INSERT INTO work_queue_events (tenant_id, task_id, event_type, from_user_id, note) VALUES ($1, $2, 'released', $3, $4)`, [t.tenant_id, t.id, t.who, why]);
      await audit(tx, { ...system(t.tenant_id), source: 'background_job' }, { type: 'work_queue', id: t.id, action: 'released', summary: `Put the task "${t.title}" back in the queue. ${why}` });
    }
  });
}

/** Deletes resumes, recordings, transcripts and whiteboards once they are older than the organization allows. */
export async function retention() {
  await expireCopies(); // resumes and import rows, by S3's rules (BR-12)
  for (const t of await withSystem((tx) => tx.q('SELECT tenant_id, retention_days FROM tenant_settings'))) {
    const keys = await withTenant(t.tenant_id, async (tx) => {
      const media = await tx.q('UPDATE room_media_assets SET deleted_at = NOW() WHERE deleted_at IS NULL AND retention_until < NOW() RETURNING s3_key');
      const old = `interview_id IN (SELECT id FROM interviews WHERE actual_ended_at < NOW() - $1 * INTERVAL '1 day')`;
      const words = await tx.q(`DELETE FROM interview_transcript_segments WHERE ${old} RETURNING 1 AS x`, [t.retention_days]);
      const boards = await tx.q(`DELETE FROM whiteboard_sessions WHERE ${old} RETURNING 1 AS x`, [t.retention_days]);
      await tx.q(`DELETE FROM otp_verifications WHERE tenant_id = $1 AND created_at < NOW() - INTERVAL '30 days'`, [t.tenant_id]);
      const n = media.length + words.length + boards.length;
      if (n) await audit(tx, system(t.tenant_id), { type: 'compliance', id: t.tenant_id, action: 'retention_sweep', summary: `Deleted ${n} stored items older than ${t.retention_days} days` });
      return media.map((r) => r.s3_key);
    });
    await Promise.all(keys.map(deleteStored));
  }
}

export function startWorkers() {
  const loop = (name: string, ms: number, fn: () => Promise<unknown>) => {
    const tick = async () => {
      try { await fn(); } catch (err: any) { log('error', 'worker_failed', { name, message: err.message }); }
      setTimeout(tick, ms).unref();
    };
    void tick();
  };
  loop('messages', 1000, async () => { await relayOutbox(); await runJobs(); });
  loop('sweep', 60_000, sweep);
  loop('ops-agents', 60_000, opsSweep);
  loop('search-index', isLocal ? 5_000 : 30_000, indexSweep);
}
