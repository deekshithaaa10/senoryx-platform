import { withSystem, withTenant, type Tx } from '../../packages/server-kit/db.ts';
import { HIRING, db, service, staff, system } from '../../packages/server-kit/http.ts';
import { log } from '../../packages/server-kit/log.ts';
import { alert, audit, phoneBlocked, queueTask, when } from '../../packages/server-kit/records.ts';
import { traceId, withTrace } from '../../packages/server-kit/trace.ts';
import { sendInvite } from '../core-node/interviews-room-service.ts';
import { MARKED_AS_SPAM, holdCandidate } from '../core-node/notification-service.ts';

// Four small agents that watch for things going wrong. Each may only make a safe, repeatable fix. Anything that
// needs judgement becomes one Work Queue task for a person. Every run leaves a row in `ops_agent_runs`, which
// holds ids but never names, so erasing a candidate needs no clean-up here.
export const opsAgents = service();

type Agent = 'delivery_recovery' | 'scheduling_sla' | 'pipeline_watchdog' | 'compliance_integrity';
type Outcome = 'auto_fixed' | 'escalated_to_queue' | 'skipped_policy' | 'failed';
interface Run {
  key: string; agent: Agent; trigger: string; issue: string; action: string; outcome: Outcome;
  severity?: 'info' | 'warning' | 'critical'; type?: string; id?: string; taskId?: string;
  /** What to write in the activity history. Names are fine here: erasure already covers that table. */
  history?: string;
}

async function record(tx: Tx, tenantId: string, r: Run) {
  await tx.q(
    `INSERT INTO ops_agent_runs (tenant_id, agent_name, trigger_event, issue_detected, severity, action_taken, outcome, target_entity_type, target_entity_id, work_queue_task_id, trace_id, idempotency_key, completed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())`,
    [tenantId, r.agent, r.trigger, r.issue, r.severity ?? 'warning', r.action, r.outcome, r.type ?? null, r.id ?? null, r.taskId ?? null, traceId(), r.key]);
  if (r.history) await audit(tx, { ...system(tenantId), source: 'background_job' }, { type: r.type ?? 'compliance', id: r.id ?? tenantId, action: r.outcome, summary: r.history });
  log('info', 'ops_agent_run', { 'innoclique.tenant_id': tenantId, 'innoclique.agent_name': r.agent, trigger: r.trigger, outcome: r.outcome });
}
/** Two workers may look at the same problem. The one that gets here second does nothing. */
const handled = async (tx: Tx, key: string) => {
  await tx.q('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
  return Boolean(await tx.one('SELECT 1 AS x FROM ops_agent_runs WHERE idempotency_key = $1', [key]));
};

// ---- Delivery recovery ------------------------------------------------------------------------
const CHANNEL = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'email' } as Record<string, string>;

/**
 * The only thing that reacts to a message that did not arrive. For an interview invitation it tries SMS, then
 * WhatsApp, and opens one task when neither is possible or both have failed.
 */
export async function recoverDelivery(tenantId: string, e: { delivery_id: string; trigger: string; event_id: string }) {
  await withTenant(tenantId, async (tx) => {
    const key = `delivery:${e.event_id}`;
    if (await handled(tx, key)) return;
    await holdCandidate(tx, (await tx.one('SELECT entity_id FROM notification_deliveries WHERE id = $1', [e.delivery_id]))?.entity_id ?? null);
    const d = await tx.one('SELECT * FROM notification_deliveries WHERE id = $1', [e.delivery_id]);
    if (!d) return; // erased since
    const channel = CHANNEL[d.channel] ?? d.channel;
    const run = { key, agent: 'delivery_recovery' as const, trigger: e.trigger, issue: `A message by ${channel} did not arrive`, type: d.entity_type ?? undefined, id: d.entity_id ?? undefined };
    if (d.trigger_event === 'interview_cancelled' && (await askToCall(tx, tenantId, d, run))) return;
    if (d.trigger_event !== 'candidate_invite') {
      return record(tx, tenantId, { ...run, severity: 'info', action: 'Nothing was sent. Only interview invitations are sent again automatically', outcome: 'skipped_policy' });
    }
    run.issue = `An interview invitation by ${channel} did not arrive`;

    // Locking the interview means an email and an SMS that fail together cannot open two tasks.
    const iv = await tx.one(
      `SELECT i.id, i.status, i.scheduled_start_at <= NOW() AS begun, i.job_id, i.candidate_id, c.full_name, c.email, c.phone_e164, j.title FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id WHERE i.id = $1 FOR UPDATE OF i`, [d.entity_id]);
    if (!iv || iv.begun || !['invited', 'scheduled', 'reschedule_requested'].includes(iv.status)) {
      return record(tx, tenantId, { ...run, severity: 'info', action: 'Nothing was sent. The interview has already started, ended or been cancelled', outcome: 'skipped_policy' });
    }

    // An invitation goes out on several channels with one link. `root` is the message the whole chain started from.
    const group = String(d.idempotency_key).replace(/[^:]*$/, '');
    const root = d.idempotency_key.startsWith('fallback:') ? d.idempotency_key.split(':')[1] : d.id;
    const first = (await tx.one('SELECT created_at, idempotency_key FROM notification_deliveries WHERE id = $1', [root])) ?? d;
    const firstGroup = String(first.idempotency_key).replace(/[^:]*$/, ''), chain = `fallback:${root}:`;
    const newer = await tx.one(
      `SELECT 1 AS x FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = 'candidate_invite' AND created_at > $2 AND NOT starts_with(idempotency_key, $3) AND NOT starts_with(idempotency_key, $4) AND NOT starts_with(idempotency_key, 'fallback:')`,
      [iv.id, first.created_at, firstGroup, chain]);
    if (newer) return record(tx, tenantId, { ...run, severity: 'info', action: 'Nothing was sent. A newer invitation has gone out since', outcome: 'skipped_policy' });

    // Its own job can still be running, when the provider reported the failure before it answered us.
    const waiting = await tx.one(`SELECT 1 AS x FROM background_jobs WHERE job_type = 'send_notification' AND status IN ('queued','running','retrying') AND starts_with(idempotency_key, $1) AND idempotency_key <> $2`, [`msg:${group}`, `msg:${d.idempotency_key}`]);
    const tried = await tx.q('SELECT channel, status FROM notification_deliveries WHERE starts_with(idempotency_key, $1) OR starts_with(idempotency_key, $2)', [firstGroup, chain]);
    const arrived = tried.find((t) => ['sent', 'delivered'].includes(t.status));
    if (arrived || waiting) {
      return record(tx, tenantId, { ...run, severity: 'info', action: arrived ? `The same link arrived by ${CHANNEL[arrived.channel]}` : 'The same link is on its way by another channel', outcome: 'auto_fixed' });
    }

    const rule = await tx.one(`SELECT fallback_enabled FROM notification_rules WHERE trigger_event = 'candidate_invite'`);
    // Someone who marked any of our messages as spam should not get this one on their phone. A teammate may get messages about the same interview.
    const spam = await tx.one(
      `SELECT 1 AS x FROM notification_deliveries n WHERE n.error_detail = $1 AND (n.recipient_address IN ($2, $3) OR n.entity_id = $4
          OR (n.entity_id IN (SELECT id FROM interviews WHERE candidate_id = $4) AND NOT EXISTS (SELECT 1 FROM users u WHERE u.email::text = n.recipient_address))) LIMIT 1`, [MARKED_AS_SPAM, d.recipient_address, iv.email, iv.candidate_id]);
    const allowed = iv.phone_e164 && (rule?.fallback_enabled ?? true) && !spam, closed = new Set<string>();
    for (const only of allowed ? (['sms', 'whatsapp'] as const) : []) {
      if (tried.some((t) => t.channel === only)) { closed.add(`${CHANNEL[only]} did not work either.`); continue; }
      // Asked first, because sending replaces the link, and the old one may still be of use.
      const no = await phoneBlocked(tx, tenantId, { phone: iv.phone_e164, channel: only, trigger: 'candidate_invite' });
      if (no) { closed.add(no); continue; }
      await sendInvite(tx, tenantId, iv.id, 'resend', { only, root });
      return record(tx, tenantId, { ...run, action: `Sent a new link by ${CHANNEL[only]} instead`, outcome: 'auto_fixed', history: `Sent ${iv.full_name}'s interview link by ${CHANNEL[only]}, because the ${channel} did not arrive` });
    }

    const open = await tx.one(`SELECT id FROM work_queue_tasks WHERE interview_id = $1 AND category = 'failed_invitation' AND status IN ('open','claimed')`, [iv.id]);
    const why = !iv.phone_e164 ? 'There is no phone number to try instead.' : allowed ? [...closed].join(' ') : 'Sending by phone instead is not allowed for this message.';
    const task = open ?? await queueTask(tx, tenantId, {
      category: 'failed_invitation', title: `Invitation to ${iv.full_name} did not arrive`, detail: `${d.recipient_address}: ${d.error_detail ?? 'not delivered'}. ${why} Check the address, then send the link again.`,
      jobId: iv.job_id, candidateId: iv.candidate_id, interviewId: iv.id, dueHours: 4,
    });
    if (!open) await alert(tx, tenantId, { roles: HIRING }, { trigger: 'invite_bounced', severity: 'warning', title: 'An invitation did not arrive', detail: `${iv.full_name}, ${iv.title}: ${d.error_detail ?? 'not delivered'}`, type: 'interview', id: iv.id });
    await record(tx, tenantId, { ...run, action: `${why} ${open ? 'A task for this was already open' : 'Asked a person to look at it'}`, outcome: 'escalated_to_queue', taskId: task.id, history: `Could not reach ${iv.full_name} with the interview link, so a task was opened` });
  });
}

/** Someone who does not know that their interview is off would turn up for it. So a recruiter calls, before it would start. */
async function askToCall(tx: Tx, tenantId: string, d: any, run: Omit<Run, 'action' | 'outcome'>) {
  const iv = await tx.one(
    `SELECT i.id, i.job_id, i.candidate_id, i.scheduled_start_at, c.full_name FROM interviews i JOIN candidates c ON c.id = i.candidate_id WHERE i.id = $1 AND i.status = 'cancelled' AND i.scheduled_start_at > NOW() FOR UPDATE OF i`, [d.entity_id]);
  if (!iv) return false;
  const before = await tx.one(`SELECT t.id FROM work_queue_tasks t JOIN ops_agent_runs r ON r.work_queue_task_id = t.id WHERE t.interview_id = $1 AND t.category = 'scheduling_conflict' AND r.agent_name = 'delivery_recovery'`, [iv.id]);
  const task = before ?? await queueTask(tx, tenantId, {
    category: 'scheduling_conflict', title: `Call ${iv.full_name}: their interview is cancelled and they may not know`, detail: `${d.recipient_address}: ${d.error_detail ?? 'not delivered'}. The interview was planned for ${when(iv.scheduled_start_at)} IST.`,
    jobId: iv.job_id, candidateId: iv.candidate_id, interviewId: iv.id,
  });
  await tx.q('UPDATE work_queue_tasks t SET due_at = i.scheduled_start_at FROM interviews i WHERE t.id = $1 AND i.id = $2', [task.id, iv.id]);
  await record(tx, tenantId, { ...run, issue: 'The message about a cancelled interview did not arrive', action: before ? 'A task for this was already there' : 'Asked a recruiter to call the candidate', outcome: 'escalated_to_queue', taskId: task.id, history: `Could not tell ${iv.full_name} that their interview is cancelled, so a task was opened` });
  return true;
}

// ---- Pipeline watchdog --------------------------------------------------------------------------
/** A background job that gave up is run once more if that is safe. If it gives up again, a person is told. */
async function watchPipeline() {
  const dead = await withSystem((tx) => tx.q(
    `SELECT d.* FROM job_dead_letters d WHERE d.tenant_id IS NOT NULL AND d.replayed_at IS NULL AND NOT EXISTS (SELECT 1 FROM ops_agent_runs r WHERE r.idempotency_key = 'dead:' || d.id) ORDER BY d.failed_at LIMIT 50`));
  for (const d of dead) await withTenant(d.tenant_id, async (tx) => {
    const key = `dead:${d.id}`;
    if (await handled(tx, key)) return;
    const run = { key, agent: 'pipeline_watchdog' as const, trigger: 'job.dead_letter', issue: `A background job gave up: ${d.job_type.replaceAll('_', ' ')}`, type: 'background_job', id: d.original_job_id };
    if (d.job_type === 'send_notification') return record(tx, d.tenant_id, { ...run, severity: 'info', action: 'Left to delivery recovery, which handles messages', outcome: 'skipped_policy' });
    if (d.job_type === 'deliver_ats_webhook') return record(tx, d.tenant_id, { ...run, severity: 'info', action: 'Left to an admin, who can send it again from the ATS page', outcome: 'skipped_policy' });
    // The email may be out already, and it is for the people who run the platform, not for this company (REQ-9).
    if (d.job_type === 'email_platform_admin') {
      log('error', 'platform_email_failed', { 'innoclique.tenant_id': d.tenant_id, 'innoclique.agent_name': 'pipeline_watchdog', job_id: d.original_job_id });
      return record(tx, d.tenant_id, { ...run, severity: 'info', action: 'Not sent again, because it may have arrived', outcome: 'skipped_policy' });
    }
    const before = await tx.one('SELECT 1 AS x FROM job_dead_letters WHERE original_job_id = $1 AND id <> $2 AND replayed_at IS NOT NULL', [d.original_job_id, d.id]);
    const again = !before && await tx.one(`UPDATE background_jobs SET status = 'queued', attempts = 0, run_after = NOW(), last_error = NULL WHERE id = $1 AND status = 'dead_letter' RETURNING id`, [d.original_job_id]);
    if (again) {
      await tx.q('UPDATE job_dead_letters SET replayed_at = NOW() WHERE id = $1', [d.id]);
      return record(tx, d.tenant_id, { ...run, action: 'Started it once more', outcome: 'auto_fixed' });
    }
    const task = await queueTask(tx, d.tenant_id, { category: 'system_issue', team: 'org_admin', title: `A background job keeps failing: ${d.job_type.replaceAll('_', ' ')}`, detail: 'It was tried again and failed again. Please pass this to whoever looks after your Senoryx server.', dueHours: 8 });
    await record(tx, d.tenant_id, { ...run, severity: 'critical', action: 'It had already been started again once, so an admin was asked to look', outcome: 'escalated_to_queue', taskId: task.id });
  });
}

// ---- Scheduling ------------------------------------------------------------------------------------
/** Interviewers who have not said yes: a nudge the day before, then a task for a recruiter two hours before. */
async function watchSchedule() {
  const waiting = await withSystem((tx) => tx.q(
    `SELECT i.id, i.tenant_id, i.job_id, i.candidate_id, i.interviewer_user_id, i.scheduled_start_at, i.scheduled_start_at < NOW() + INTERVAL '2 hours' AS close, c.full_name, j.title, u.full_name AS interviewer
       FROM interviews i JOIN interview_assignments a ON a.interview_id = i.id AND a.interviewer_user_id = i.interviewer_user_id AND a.status = 'pending'
       JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id JOIN users u ON u.id = i.interviewer_user_id
      WHERE i.status = 'scheduled' AND i.scheduled_start_at BETWEEN NOW() AND NOW() + INTERVAL '24 hours' AND a.created_at < NOW() - INTERVAL '30 minutes'`));
  for (const i of waiting) await withTenant(i.tenant_id, async (tx) => {
    const key = `answer:${i.close ? 'task' : 'nudge'}:${i.id}:${i.interviewer_user_id}:${new Date(i.scheduled_start_at).getTime()}`;
    if (await handled(tx, key)) return;
    if ((await holdCandidate(tx, i.candidate_id))?.erased_at) return; // erased since the list was read, so the interview is off
    const at = when(i.scheduled_start_at), run = { key, agent: 'scheduling_sla' as const, trigger: 'interview.unanswered', issue: 'The interviewer has not accepted or declined', type: 'interview', id: i.id };
    if (!i.close) {
      await alert(tx, i.tenant_id, { users: [i.interviewer_user_id] }, { severity: 'warning', title: 'Can you take this interview?', detail: `${i.full_name}, ${i.title}, ${at}. Please accept or decline it.`, type: 'interview', id: i.id });
      return record(tx, i.tenant_id, { ...run, severity: 'info', action: 'Reminded the interviewer to answer', outcome: 'auto_fixed', history: `Reminded ${i.interviewer} to accept or decline the interview with ${i.full_name}` });
    }
    const task = await queueTask(tx, i.tenant_id, { category: 'scheduling_conflict', title: `${i.interviewer} has not confirmed the interview with ${i.full_name}`, detail: `It starts ${at}. Call them, or choose another interviewer.`, jobId: i.job_id, candidateId: i.candidate_id, interviewId: i.id, dueHours: 1 });
    await alert(tx, i.tenant_id, { roles: HIRING }, { trigger: 'scheduling_conflict', severity: 'warning', title: 'An interviewer has not confirmed', detail: `${i.interviewer}, for ${i.full_name} at ${at}.`, type: 'interview', id: i.id });
    await record(tx, i.tenant_id, { ...run, action: 'It starts within two hours, so a recruiter was asked to step in', outcome: 'escalated_to_queue', taskId: task.id, history: `Opened a task, because ${i.interviewer} has not confirmed the interview with ${i.full_name}` });
  });
  // The task closes itself once the interviewer has answered or the interview no longer needs an answer.
  await withSystem((tx) => tx.q(
    `WITH done AS (UPDATE work_queue_tasks t SET status = 'completed', completed_at = NOW(), version = t.version + 1, updated_at = NOW()
        FROM ops_agent_runs r, interviews i WHERE r.agent_name = 'scheduling_sla' AND r.work_queue_task_id = t.id AND t.status IN ('open','claimed') AND i.id = t.interview_id
         AND (i.status NOT IN ('invited','scheduled','reschedule_requested') OR EXISTS (SELECT 1 FROM interview_assignments a WHERE a.interview_id = i.id AND a.interviewer_user_id = i.interviewer_user_id AND a.status IN ('accepted', 'declined')))
        RETURNING t.id, t.tenant_id)
     INSERT INTO work_queue_events (tenant_id, task_id, event_type, note) SELECT tenant_id, id, 'completed', 'Closed automatically: an answer is no longer needed' FROM done`));
}

// ---- Compliance --------------------------------------------------------------------------------------
/** Checks that the rules other parts of the product enforce really held. A miss always goes to an admin. */
async function watchCompliance() {
  const missing = await withSystem((tx) => tx.q(
    `SELECT i.id, i.tenant_id, i.candidate_id, i.job_id FROM interviews i JOIN tenant_settings s ON s.tenant_id = i.tenant_id
      WHERE i.status = 'completed' AND i.actual_ended_at > NOW() - INTERVAL '24 hours' AND EXISTS (SELECT 1 FROM interview_participants p WHERE p.interview_id = i.id AND p.participant_type = 'candidate' AND p.joined_at IS NOT NULL)
        AND EXISTS (SELECT 1 FROM (VALUES ('recording_transcription', TRUE), ('data_processing_dpdp', s.require_dpdp_consent), ('ai_face_anti_spoof', s.require_anti_spoof)) AS need(type, wanted)
             WHERE need.wanted AND NOT EXISTS (SELECT 1 FROM consent_records r WHERE r.interview_id = i.id AND r.subject_id = i.candidate_id AND r.consent_type = need.type AND r.granted))
        AND NOT EXISTS (SELECT 1 FROM ops_agent_runs r WHERE r.idempotency_key = 'consent:' || i.id)`));
  for (const i of missing) await withTenant(i.tenant_id, async (tx) => {
    const key = `consent:${i.id}`;
    if (await handled(tx, key)) return;
    const name = (await holdCandidate(tx, i.candidate_id))!.full_name; // as it is now, not as it was when the list was read
    const task = await queueTask(tx, i.tenant_id, { category: 'system_issue', team: 'org_admin', title: `Consent is missing for ${name}'s interview`, detail: 'The interview finished, but one of the consents you require was not recorded. Do not use the recording until this is sorted out.', jobId: i.job_id, candidateId: i.candidate_id, interviewId: i.id, dueHours: 4 });
    await alert(tx, i.tenant_id, { roles: ['org_admin'] }, { severity: 'critical', title: 'Consent is missing for an interview', detail: `${name}. See the task in the Work Queue.`, type: 'interview', id: i.id });
    await record(tx, i.tenant_id, { key, agent: 'compliance_integrity', trigger: 'interview.completed', issue: 'A required consent was not recorded', severity: 'critical', action: 'Asked an admin to look at it', outcome: 'escalated_to_queue', taskId: task.id, type: 'interview', id: i.id, history: `Opened a task, because a required consent is missing for ${name}'s interview` });
  });

  const overdue = await withSystem((tx) => tx.q(
    `SELECT s.tenant_id, to_char(NOW(), 'YYYY-MM-DD') AS day FROM tenant_settings s WHERE EXISTS (SELECT 1 FROM candidate_documents d WHERE d.tenant_id = s.tenant_id AND COALESCE(d.expires_at, d.created_at + s.retention_days * INTERVAL '1 day') < NOW() - INTERVAL '1 day')
         OR EXISTS (SELECT 1 FROM background_jobs b WHERE b.tenant_id = s.tenant_id AND b.job_type = 'delete_file' AND b.status <> 'completed' AND b.created_at < NOW() - INTERVAL '1 day')
         OR EXISTS (SELECT 1 FROM outbox_events o WHERE o.tenant_id = s.tenant_id AND o.event_name = 'files.delete_requested' AND o.published_at IS NULL AND o.created_at < NOW() - INTERVAL '1 day')
         OR EXISTS (SELECT 1 FROM room_media_assets m WHERE m.tenant_id = s.tenant_id AND m.deleted_at IS NULL AND m.retention_until < NOW() - INTERVAL '1 day')`));
  for (const t of overdue) await withTenant(t.tenant_id, async (tx) => {
    const key = `retention:${t.tenant_id}:${t.day}`;
    if (await handled(tx, key)) return;
    const title = 'Old files are past their delete date', run = { key, agent: 'compliance_integrity' as const, trigger: 'retention.overdue', issue: 'Files are still stored more than a day after they should have been deleted', severity: 'critical' as const };
    const open = await tx.one(`SELECT id FROM work_queue_tasks WHERE category = 'system_issue' AND title = $1 AND status IN ('open','claimed')`, [title]);
    const task = open ?? await queueTask(tx, t.tenant_id, { category: 'system_issue', team: 'org_admin', title, detail: 'The automatic clean-up is not working. Please pass this to whoever looks after your Senoryx server.', dueHours: 8 });
    await record(tx, t.tenant_id, { ...run, action: open ? 'A task for this was already open' : 'Asked an admin to look at it', outcome: 'escalated_to_queue', taskId: task.id });
  });

  // A permission belongs to a person. When nobody has that number any more, it goes. Only a STOP stays, in case the number comes back.
  await withSystem((tx) => tx.q(
    `DELETE FROM phone_permissions p WHERE NOT EXISTS (SELECT 1 FROM candidates c WHERE c.tenant_id = p.tenant_id AND c.phone_e164 = p.phone_e164 AND c.deleted_at IS NULL) AND NOT (p.stopped_at IS NOT NULL AND p.candidate_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = p.tenant_id AND u.phone_e164 = p.phone_e164)`));

  // Messages, alerts, jobs and Copilot chats follow the same retention period as everything else.
  // A request to delete a file stays until the file is gone.
  const keep: Record<string, string> = {
    background_jobs: `AND NOT (x.job_type = 'delete_file' AND x.status <> 'completed')`,
    outbox_events: `AND NOT (x.event_name = 'files.delete_requested' AND x.published_at IS NULL)`,
  };
  for (const [table, since] of [['alerts', 'created_at'], ['notification_deliveries', 'created_at'], ['outbox_events', 'created_at'], ['background_jobs', 'created_at'], ['job_dead_letters', 'failed_at']]) {
    await withSystem((tx) => tx.q(`DELETE FROM ${table} x USING tenant_settings s WHERE s.tenant_id = x.tenant_id AND x.${since} < NOW() - s.retention_days * INTERVAL '1 day' ${keep[table] ?? ''}`));
  }
  await withSystem((tx) => tx.q(`DELETE FROM copilot_sessions c USING tenant_settings s WHERE s.tenant_id = c.tenant_id AND c.last_active_at < NOW() - s.retention_days * INTERVAL '1 day'`));
  await withSystem((tx) => tx.q(`DELETE FROM copilot_actions a USING tenant_settings s WHERE s.tenant_id = a.tenant_id AND a.candidate_id IS NOT NULL AND a.created_at < NOW() - s.retention_days * INTERVAL '1 day'`));
}

/** One agent failing does not stop the others. */
export async function opsSweep() {
  for (const [name, agent] of Object.entries({ pipeline_watchdog: watchPipeline, scheduling_sla: watchSchedule, compliance_integrity: watchCompliance })) {
    try { await withTrace(null, agent, 'background_job'); }
    catch (err: any) { log('error', 'ops_agent_failed', { 'innoclique.agent_name': name, message: err.message }); }
  }
}

opsAgents.get('/ops-agents/runs', staff(...HIRING), async (c) => c.json(await db(c, (tx) => tx.q(
  `SELECT r.id, r.agent_name, r.issue_detected, r.action_taken, r.outcome, r.severity, r.target_entity_type, r.target_entity_id, r.work_queue_task_id, r.trace_id, r.started_at, c.full_name AS candidate, j.title AS job
     FROM ops_agent_runs r LEFT JOIN interviews i ON r.target_entity_type = 'interview' AND i.id = r.target_entity_id LEFT JOIN candidates c ON c.id = i.candidate_id LEFT JOIN jobs j ON j.id = i.job_id
    WHERE r.tenant_id IS NOT NULL ORDER BY r.started_at DESC LIMIT 100`))));
