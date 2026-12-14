import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { config } from '../../packages/server-kit/config.ts';
import { randomToken, sha256 } from '../../packages/server-kit/crypto.ts';
import type { Tx } from '../../packages/server-kit/db.ts';
import { AppError, forbidden, notFound } from '../../packages/server-kit/errors.ts';
import { HIRING, INTERVIEWERS, actor, body, candidate, db, id, service, staff, type Actor, type Ctx, type Env } from '../../packages/server-kit/http.ts';
import { alert, audit, emit, notify, queueTask, when } from '../../packages/server-kit/records.ts';

export const interviews = service();
const hiring = staff(...HIRING);
const anyInterviewer = staff(...INTERVIEWERS);
const isHiring = (a: Actor) => a.kind === 'staff' && (HIRING as string[]).includes(a.role);

const LIST = `SELECT i.id, i.status, i.interview_mode, i.scheduled_start_at, i.scheduled_end_at, i.actual_started_at, i.duration_seconds, i.version, i.application_id, i.interviewer_user_id,
    i.round_id, i.job_id, i.candidate_id, c.full_name AS candidate, c.email AS candidate_email, j.title AS job, r.title AS round, r.duration_minutes, u.full_name AS interviewer,
    (SELECT a.status FROM interview_assignments a WHERE a.interview_id = i.id AND a.interviewer_user_id = i.interviewer_user_id ORDER BY a.created_at DESC LIMIT 1) AS response,
    (SELECT s.id FROM scorecards s WHERE s.interview_id = i.id ORDER BY s.submitted_at DESC LIMIT 1) AS scorecard_id
  FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = i.interviewer_user_id`;

interviews.get('/interviews', anyInterviewer, async (c) => {
  const a = actor(c);
  const { view = 'all', mine = '' } = c.req.query();
  const own = !isHiring(a) || mine === '1';
  return c.json(await db(c, (tx) => tx.q(
    `${LIST} WHERE ($1::uuid IS NULL OR i.interviewer_user_id = $1)
        AND ($2 = 'all' OR ($2 = 'upcoming' AND i.status IN ('invited','scheduled','reschedule_requested','in_progress')) OR ($2 = 'completed' AND i.status = 'completed')
             OR ($2 = 'cancelled' AND i.status IN ('cancelled','no_show','failed')) OR ($2 = 'feedback' AND i.status = 'completed' AND NOT EXISTS (SELECT 1 FROM scorecards s WHERE s.interview_id = i.id)))
      ORDER BY CASE WHEN $2 IN ('upcoming','feedback') THEN i.scheduled_start_at END ASC, i.scheduled_start_at DESC LIMIT 300`, [own ? a.id : null, view])));
});

/** Free times for an interviewer on one day: weekly availability minus interviews already booked. */
interviews.get('/interviews/slots', hiring, async (c) => {
  const q = z.object({ interviewer_id: z.uuid(), date: z.iso.date(), minutes: z.coerce.number().int().min(10).max(120) }).parse(c.req.query());
  return c.json(await db(c, async (tx) => ({
    has_availability: Boolean(await tx.one('SELECT 1 AS x FROM availability_windows WHERE user_id = $1 AND is_active', [q.interviewer_id])),
    slots: (await tx.q(
      `SELECT s AS starts_at FROM availability_windows w,
              generate_series(($2::date + w.start_time) AT TIME ZONE w.timezone, (($2::date + w.end_time) AT TIME ZONE w.timezone) - $3 * INTERVAL '1 minute', INTERVAL '30 minutes') s
        WHERE w.user_id = $1 AND w.is_active AND w.day_of_week = EXTRACT(DOW FROM $2::date) AND s > NOW()
          AND NOT EXISTS (SELECT 1 FROM interviews i WHERE i.interviewer_user_id = $1 AND i.status IN ('scheduled','in_progress')
                            AND tstzrange(i.scheduled_start_at, i.scheduled_end_at, '[)') && tstzrange(s, s + $3 * INTERVAL '1 minute', '[)'))
        ORDER BY s`, [q.interviewer_id, q.date, q.minutes])).map((r) => r.starts_at),
  })));
});

export const scheduleFields = z.object({
  application_id: z.uuid(), round_id: z.uuid('Choose an interview round.'), interviewer_user_id: z.uuid('Choose an interviewer.'), starts_at: z.iso.datetime({ offset: true, message: 'Choose a date and time.' }),
});

async function canInterview(tx: Tx, userId: string) {
  const p = await tx.one(
    `SELECT u.full_name, u.email, bool_or(m.role <> 'external_expert' OR e.approval_status = 'approved') AS ready FROM organization_memberships m JOIN users u ON u.id = m.user_id LEFT JOIN expert_profiles e ON e.user_id = u.id
      WHERE m.user_id = $1 AND m.status = 'active' AND m.role = ANY($2::text[]) GROUP BY u.id`, [userId, INTERVIEWERS]);
  if (!p) throw new AppError('INC_SYS_001', 'That interviewer is not an active member of your team.');
  if (!p.ready) throw new AppError('INC_SYS_001', `${p.full_name} has not finished expert approval yet.`, undefined, 409);
  return p;
}

export async function schedule(tx: Tx, a: Actor, b: z.infer<typeof scheduleFields>, idempotencyKey: string | null) {
  if (idempotencyKey) {
    const old = await tx.one('SELECT * FROM interviews WHERE idempotency_key = $1', [idempotencyKey]);
    if (old) return { interview: old, created: false };
  }
  const app = await tx.one(
    `SELECT a.*, c.full_name, c.email, c.phone_e164, j.title AS job, j.status AS job_status FROM applications a JOIN candidates c ON c.id = a.candidate_id AND c.deleted_at IS NULL AND c.erased_at IS NULL
       JOIN jobs j ON j.id = a.job_id WHERE a.id = $1 FOR UPDATE OF a`, [b.application_id]);
  if (!app) throw notFound('Application');
  if (['rejected', 'withdrawn', 'hired'].includes(app.stage)) throw new AppError('INC_SYS_001', `This candidate is marked ${app.stage} for the job. Change the stage first.`, undefined, 409);
  if (!['open', 'draft'].includes(app.job_status)) throw new AppError('INC_SYS_001', app.job_status === 'paused' ? 'The job is paused. Reopen it to schedule interviews.' : `The job is ${app.job_status}, so interviews can no longer be scheduled.`, undefined, 409);
  const round = await tx.one('SELECT * FROM job_rounds WHERE id = $1 AND job_id = $2', [b.round_id, app.job_id]);
  if (!round) throw notFound('Round');
  if (round.interview_mode !== 'human_video') throw new AppError('INC_SYS_001', 'AI interviews are not switched on yet. Choose a round with a human interviewer.', undefined, 409);
  if (round.kit_status !== 'approved') throw new AppError('INC_JOB_003', `Approve the questions for "${round.title}" before scheduling it.`);
  const start = new Date(b.starts_at), end = new Date(start.getTime() + round.duration_minutes * 60_000);
  if (start.getTime() < Date.now() - 5 * 60_000) throw new AppError('INC_SCHED_003', 'Choose a time in the future.');
  const person = await canInterview(tx, b.interviewer_user_id);
  const org = (await tx.one(`SELECT o.name, o.monthly_quota, (SELECT COUNT(*)::int FROM interviews WHERE status <> 'cancelled' AND created_at >= date_trunc('month', NOW())) AS used FROM organizations o WHERE o.id = $1`, [a.tenantId]))!;
  if (org.used >= org.monthly_quota) throw new AppError('INC_TENANT_003', `You have used all ${org.monthly_quota} interviews for this month.`);

  const iv = (await tx.one(
    `INSERT INTO interviews (tenant_id, application_id, job_id, round_id, candidate_id, interviewer_user_id, interview_mode, scheduled_start_at, scheduled_end_at, provider_room_id, idempotency_key, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'human_video',$7,$8,$9,$10,$11) RETURNING *`,
    [a.tenantId, app.id, app.job_id, round.id, app.candidate_id, b.interviewer_user_id, start, end, `room-${randomUUID()}`, idempotencyKey, a.kind === 'staff' ? a.id : null]))!;
  await tx.q(`INSERT INTO interview_assignments (tenant_id, interview_id, interviewer_user_id) VALUES ($1,$2,$3)`, [a.tenantId, iv.id, b.interviewer_user_id]);
  await tx.q(`INSERT INTO interview_participants (tenant_id, interview_id, participant_type, user_id, room_role, can_end_for_all) VALUES ($1,$2,'interviewer',$3,'host',TRUE)`, [a.tenantId, iv.id, b.interviewer_user_id]);
  await tx.q(`INSERT INTO interview_participants (tenant_id, interview_id, participant_type, candidate_id, room_role) VALUES ($1,$2,'candidate',$3,'candidate')`, [a.tenantId, iv.id, app.candidate_id]);
  await tx.q(`UPDATE applications SET stage = CASE WHEN stage IN ('applied','shortlisted','screening') THEN 'interview' ELSE stage END, current_round_id = $2, updated_at = NOW() WHERE id = $1`, [app.id, round.id]);
  await audit(tx, a, { type: 'interview', id: iv.id, action: 'scheduled', summary: `Scheduled ${round.title} for ${app.full_name} with ${person.full_name} on ${when(start)}` });
  await sendInvite(tx, a.tenantId, iv.id, 'invite');
  await alert(tx, a.tenantId, { users: [b.interviewer_user_id] }, { title: 'New interview assigned to you', detail: `${app.full_name}, ${app.job}, ${when(start)}`, type: 'interview', id: iv.id });
  await emit(tx, a.tenantId, 'interview', iv.id, 'interview.scheduled', {
    interview_id: iv.id, candidate_id: app.candidate_id, job_id: app.job_id, round: round.title, starts_at: start, ends_at: end, interviewer: person.full_name,
  });
  return { interview: iv, created: true };
}

/**
 * Makes a fresh private link and sends it. Only the link's hash is stored; older links stop working.
 * `fallback` sends it by one phone channel, because the message with id `root` did not arrive.
 * Returns how many messages were queued. If none could be, a person is asked to help.
 */
export async function sendInvite(tx: Tx, tenantId: string, interviewId: string, kind: 'invite' | 'rescheduled' | 'resend', fallback?: { only: 'sms' | 'whatsapp'; root: string }) {
  const token = randomToken();
  const p = await tx.one(
    `UPDATE interview_participants p SET invite_token_hash = $2 FROM candidates c, interviews i, jobs j, organizations o
      WHERE p.interview_id = $1 AND p.participant_type = 'candidate' AND c.id = p.candidate_id AND i.id = p.interview_id AND j.id = i.job_id AND o.id = i.tenant_id
      RETURNING c.full_name, c.email::text AS email, c.phone_e164, i.scheduled_start_at, i.job_id, i.candidate_id, j.title, o.name AS organization`, [interviewId, sha256(token)]);
  if (!p) throw notFound('Interview');
  const queued = await notify(tx, tenantId, {
    trigger: 'candidate_invite', email: p.email, phone: p.phone_e164, type: 'interview', id: interviewId, only: fallback?.only, key: `${fallback ? `fallback:${fallback.root}` : `${kind}:${interviewId}`}:${token.slice(0, 8)}`,
    vars: {
      name: p.full_name.split(' ')[0], job: p.title, organization: p.organization, time: `${when(p.scheduled_start_at)} IST`, link: `${config.webOrigin}/i/${token}`,
      intro: kind === 'rescheduled' ? 'Your interview has a new time.' : kind === 'resend' ? 'Here is your interview link again.' : 'You have been invited to an interview.',
    },
  });
  // Turning every channel off is a choice. Having one on that cannot reach this person is a problem.
  if (!queued && !fallback && await tx.one(
    `SELECT 1 AS x FROM notification_rules WHERE trigger_event = 'candidate_invite' AND (email_enabled OR sms_enabled OR whatsapp_enabled)
        AND NOT EXISTS (SELECT 1 FROM work_queue_tasks WHERE interview_id = $1 AND category = 'failed_invitation' AND status IN ('open','claimed'))`, [interviewId])) {
    await queueTask(tx, tenantId, {
      category: 'failed_invitation', title: `The invitation to ${p.full_name} was not sent`, detail: 'The ways you send invitations cannot reach this person. Turn on email for invitations under Alerts, or check their phone number, then send the link again.',
      jobId: p.job_id, candidateId: p.candidate_id, interviewId, dueHours: 4,
    });
  }
  return queued;
}

interviews.post('/interviews', hiring, async (c) => {
  const b = await body(c, scheduleFields);
  const key = c.req.header('idempotency-key')?.slice(0, 120) ?? null;
  const out = await db(c, (tx) => schedule(tx, actor(c), b, key));
  return c.json(out.interview, out.created ? 201 : 200);
});

async function getInterview(tx: Tx, a: Actor, iid: string) {
  const iv = await tx.one(`${LIST} WHERE i.id = $1`, [iid]);
  const allowed = iv && (isHiring(a) || (a.kind === 'staff' && iv.interviewer_user_id === a.id) || (a.kind === 'candidate' && iv.candidate_id === a.id));
  if (!allowed) throw notFound('Interview');
  return iv;
}

interviews.get('/interviews/:id', anyInterviewer, async (c) => c.json(await db(c, async (tx) => {
  const iv = await getInterview(tx, actor(c), id(c));
  return {
    ...iv,
    profile: await tx.one(`SELECT resume_summary, total_experience_yrs, current_location, parsed_profile_json->'skills' AS skills FROM candidates WHERE id = $1`, [iv.candidate_id]),
    match: await tx.one('SELECT ai_match_score, ai_match_rationale, stage FROM applications WHERE id = $1', [iv.application_id]),
    questions: await tx.q('SELECT id, question_type, question_text, sample_answer, scoring_rubric FROM job_round_questions WHERE round_id = $1 AND review_status = \'accepted\' ORDER BY question_order', [iv.round_id]),
    bookmarks: await tx.q('SELECT id, timestamp_ms, note, created_at FROM interview_bookmarks WHERE interview_id = $1 ORDER BY created_at', [iv.id]),
    reschedules: await tx.q('SELECT requested_by_role, old_start_at, new_start_at, reason, created_at FROM interview_reschedule_logs WHERE interview_id = $1 ORDER BY created_at DESC', [iv.id]),
    invite: await tx.one(`SELECT status, channel, error_detail, created_at FROM notification_deliveries WHERE entity_id = $1 AND channel = 'email' ORDER BY created_at DESC LIMIT 1`, [iv.id]),
  };
})));

const OPEN = ['invited', 'scheduled', 'reschedule_requested'];
interviews.post('/interviews/:id/reschedule', hiring, async (c) => {
  const b = await body(c, z.object({ starts_at: z.iso.datetime({ offset: true }), interviewer_user_id: z.uuid().optional(), reason: z.string().trim().max(500).default('') }));
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (!OPEN.includes(iv.status)) throw new AppError('INC_SYS_001', `This interview is ${iv.status.replace('_', ' ')} and cannot be moved.`, undefined, 409);
    const start = new Date(b.starts_at);
    if (start.getTime() < Date.now()) throw new AppError('INC_SCHED_003', 'Choose a time in the future.');
    const length = new Date(iv.scheduled_end_at).getTime() - new Date(iv.scheduled_start_at).getTime();
    const who = b.interviewer_user_id ?? iv.interviewer_user_id;
    if (who !== iv.interviewer_user_id) {
      await canInterview(tx, who);
      await tx.q(`UPDATE interview_assignments SET status = 'reassigned' WHERE interview_id = $1 AND status <> 'declined'`, [iv.id]);
      await tx.q('INSERT INTO interview_assignments (tenant_id, interview_id, interviewer_user_id) VALUES ($1,$2,$3)', [a.tenantId, iv.id, who]);
      await tx.q(`UPDATE interview_participants SET user_id = $2 WHERE interview_id = $1 AND participant_type = 'interviewer'`, [iv.id, who]);
    }
    await tx.q(`UPDATE interviews SET scheduled_start_at = $2, scheduled_end_at = $3, interviewer_user_id = $4, status = 'scheduled', version = version + 1, updated_at = NOW() WHERE id = $1`, [iv.id, start, new Date(start.getTime() + length), who]);
    await tx.q('INSERT INTO interview_reschedule_logs (tenant_id, interview_id, requested_by_role, requested_by_id, old_start_at, new_start_at, reason) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [a.tenantId, iv.id, a.role === 'org_admin' ? 'org_admin' : 'recruiter', a.id, iv.scheduled_start_at, start, b.reason || null]);
    await tx.q(
      `WITH done AS (UPDATE work_queue_tasks SET status = 'completed', completed_by = $2, completed_at = NOW(), updated_at = NOW(), version = version + 1
         WHERE interview_id = $1 AND category = 'scheduling_conflict' AND status IN ('open','claimed') RETURNING id, tenant_id)
       INSERT INTO work_queue_events (tenant_id, task_id, event_type, actor_user_id, note) SELECT tenant_id, id, 'completed', $2, 'Interview was rescheduled' FROM done`, [iv.id, a.id]);
    await audit(tx, a, { type: 'interview', id: iv.id, action: 'rescheduled', summary: `Moved ${iv.candidate}'s interview to ${when(start)}`, before: { starts_at: iv.scheduled_start_at }, after: { starts_at: start } });
    await sendInvite(tx, a.tenantId, iv.id, 'rescheduled');
    await alert(tx, a.tenantId, { users: [who] }, { title: who === iv.interviewer_user_id ? 'Interview moved' : 'New interview assigned to you', detail: `${iv.candidate}, ${iv.job}, ${when(start)}`, type: 'interview', id: iv.id });
  });
  return c.json({ ok: true });
});

interviews.post('/interviews/:id/cancel', hiring, async (c) => {
  const b = await body(c, z.object({ no_show: z.boolean().default(false), reason: z.string().trim().max(500).default('') }));
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (![...OPEN, 'in_progress'].includes(iv.status)) throw new AppError('INC_SYS_001', `This interview is already ${iv.status.replace('_', ' ')}.`, undefined, 409);
    await tx.q('UPDATE interviews SET status = $2, version = version + 1, updated_at = NOW() WHERE id = $1', [iv.id, b.no_show ? 'no_show' : 'cancelled']);
    await audit(tx, a, { type: 'interview', id: iv.id, action: b.no_show ? 'no_show' : 'cancelled', summary: `${b.no_show ? 'Marked as a no-show:' : 'Cancelled'} ${iv.candidate}'s ${iv.round ?? 'interview'}${b.reason ? ` (${b.reason})` : ''}` });
    await alert(tx, a.tenantId, { users: [iv.interviewer_user_id] }, { title: b.no_show ? 'Candidate marked as a no-show' : 'Interview cancelled', detail: `${iv.candidate}, ${iv.job}, ${when(iv.scheduled_start_at)}`, type: 'interview', id: iv.id });
    if (!b.no_show) {
      const p = await tx.one('SELECT email::text AS email, full_name FROM candidates WHERE id = $1', [iv.candidate_id]);
      await emit(tx, a.tenantId, 'interview', iv.id, 'comms.message_requested', {
        trigger: 'interview_cancelled', channel: 'email', recipient: p!.email, key: `cancel:${iv.id}`, subject: `Your interview for ${iv.job} is cancelled`,
        body: `Hi ${p!.full_name.split(' ')[0]},\n\nYour interview on ${when(iv.scheduled_start_at)} IST has been cancelled. We will contact you if there is a new time.`,
      });
    }
  });
  return c.json({ ok: true });
});

interviews.post('/interviews/:id/resend-invite', hiring, async (c) => {
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (!OPEN.includes(iv.status)) throw new AppError('INC_SYS_001', 'This interview is over, so there is no link to send.', undefined, 409);
    await sendInvite(tx, a.tenantId, iv.id, 'resend');
    await audit(tx, a, { type: 'interview', id: iv.id, action: 'invite_sent', summary: `Sent ${iv.candidate} a new interview link` });
  });
  return c.json({ ok: true });
});

interviews.post('/interviews/:id/respond', anyInterviewer, async (c) => {
  const b = await body(c, z.object({ accept: z.boolean(), reason: z.string().trim().max(500).default('') }));
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (iv.interviewer_user_id !== a.id) throw forbidden('Only the assigned interviewer can answer this.');
    if (!OPEN.includes(iv.status)) throw new AppError('INC_SYS_001', 'This interview can no longer be answered.', undefined, 409);
    await tx.q(`UPDATE interview_assignments SET status = $3, decline_reason = $4, responded_at = NOW() WHERE interview_id = $1 AND interviewer_user_id = $2`, [iv.id, a.id, b.accept ? 'accepted' : 'declined', b.reason || null]);
    await audit(tx, a, { type: 'interview', id: iv.id, action: b.accept ? 'accepted' : 'declined', summary: `${b.accept ? 'Accepted' : 'Declined'} the interview with ${iv.candidate}${b.reason ? `: ${b.reason}` : ''}` });
    if (!b.accept) {
      await queueTask(tx, a.tenantId, { category: 'scheduling_conflict', title: `Find a new interviewer for ${iv.candidate}`, detail: `${a.name} declined ${iv.round ?? 'the interview'} on ${when(iv.scheduled_start_at)}${b.reason ? `: ${b.reason}` : ''}`, jobId: iv.job_id, candidateId: iv.candidate_id, interviewId: iv.id, dueHours: 8 });
      await alert(tx, a.tenantId, { roles: HIRING }, { trigger: 'scheduling_conflict', severity: 'warning', title: 'An interviewer declined', detail: `${a.name} cannot interview ${iv.candidate} on ${when(iv.scheduled_start_at)}.`, type: 'interview', id: iv.id });
    }
  });
  return c.json({ ok: true });
});

const ics = (d: Date | string) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, '');
const icsText = (s: string) => s.replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
const calendarFile = async (c: Ctx) => {
  const iv = await db(c, (tx) => getInterview(tx, actor(c), id(c)));
  const title = actor(c).kind === 'candidate' ? `Interview: ${iv.job}` : `${iv.candidate}: ${iv.round ?? iv.job}`;
  return c.body(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Senoryx//Interviews//EN', 'BEGIN:VEVENT', `UID:${iv.id}@senoryx`, `SEQUENCE:${iv.version}`, `DTSTAMP:${ics(new Date())}`,
    `DTSTART:${ics(iv.scheduled_start_at)}`, `DTEND:${ics(iv.scheduled_end_at)}`, `SUMMARY:${icsText(title)}`, `DESCRIPTION:${icsText(`Join from ${config.webOrigin}`)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'),
  200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="interview.ics"' });
};
interviews.get('/interviews/:id/calendar.ics', anyInterviewer, calendarFile);
interviews.get('/candidate/interviews/:id/calendar.ics', candidate, calendarFile);

// ---- What a candidate can see and do ------------------------------------------------------
interviews.get('/candidate/home', candidate, async (c) => {
  const a = actor(c);
  return c.json(await db(c, async (tx) => ({
    ...(await tx.one(`SELECT c.full_name, c.email, c.phone_e164, c.current_location, c.total_experience_yrs, c.resume_summary, c.parsed_profile_json->'skills' AS skills, o.name AS organization, s.retention_days, s.require_anti_spoof
        FROM candidates c JOIN organizations o ON o.id = c.tenant_id JOIN tenant_settings s ON s.tenant_id = c.tenant_id WHERE c.id = $1`, [a.id])),
    interviews: await tx.q(
      `SELECT i.id, i.status, i.interview_mode, i.scheduled_start_at, i.scheduled_end_at, j.title AS job, r.title AS round, split_part(u.full_name, ' ', 1) AS interviewer,
              EXISTS (SELECT 1 FROM candidate_room_feedback f WHERE f.interview_id = i.id) AS rated
         FROM interviews i JOIN jobs j ON j.id = i.job_id LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = i.interviewer_user_id
        WHERE i.candidate_id = $1 AND i.status <> 'failed' ORDER BY i.scheduled_start_at DESC`, [a.id]),
    consents: await tx.q('SELECT DISTINCT ON (consent_type) consent_type, granted, recorded_at FROM consent_records WHERE subject_id = $1 ORDER BY consent_type, recorded_at DESC', [a.id]),
  })));
});

interviews.post('/candidate/interviews/:id/reschedule-request', candidate, async (c) => {
  const b = await body(c, z.object({ reason: z.string().trim().min(3, 'Say briefly what times would work.').max(500) }));
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (!['invited', 'scheduled'].includes(iv.status)) throw new AppError('INC_SYS_001', iv.status === 'reschedule_requested' ? 'You have already asked for a new time.' : 'This interview can no longer be moved.', undefined, 409);
    await tx.q(`UPDATE interviews SET status = 'reschedule_requested', version = version + 1, updated_at = NOW() WHERE id = $1`, [iv.id]);
    await tx.q(`INSERT INTO interview_reschedule_logs (tenant_id, interview_id, requested_by_role, requested_by_id, old_start_at, reason) VALUES ($1,$2,'candidate',$3,$4,$5)`, [a.tenantId, iv.id, a.id, iv.scheduled_start_at, b.reason]);
    await queueTask(tx, a.tenantId, { category: 'scheduling_conflict', title: `${a.name} asked for a new time`, detail: `${iv.job}, now ${when(iv.scheduled_start_at)}. "${b.reason}"`, jobId: iv.job_id, candidateId: a.id, interviewId: iv.id, dueHours: 12 });
    await alert(tx, a.tenantId, { roles: HIRING, users: [iv.interviewer_user_id] }, { trigger: 'scheduling_conflict', severity: 'warning', title: 'Candidate asked for a new time', detail: `${a.name}, ${iv.job}, ${when(iv.scheduled_start_at)}`, type: 'interview', id: iv.id });
    await audit(tx, a, { type: 'interview', id: iv.id, action: 'reschedule_requested', summary: `Asked for a new time: ${b.reason}` });
  });
  return c.json({ ok: true });
});

interviews.post('/candidate/interviews/:id/feedback', candidate, async (c) => {
  const b = await body(c, z.object({ experience_rating: z.number().int().min(1).max(5), audio_video_rating: z.number().int().min(1).max(5).nullable().default(null), comments: z.string().trim().max(2000).default('') }));
  const a = actor(c);
  await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (iv.status !== 'completed') throw new AppError('INC_SYS_001', 'You can rate the interview after it has finished.', undefined, 409);
    await tx.q(`INSERT INTO candidate_room_feedback (tenant_id, interview_id, candidate_id, experience_rating, audio_video_rating, comments) VALUES ($1,$2,$3,$4,$5,$6)`, [a.tenantId, iv.id, a.id, b.experience_rating, b.audio_video_rating, b.comments || null]);
  });
  return c.json({ ok: true }, 201);
});

// ---- The interview room -----------------------------------------------------------------------
// Video goes directly between the two browsers (WebRTC). The server only passes the connection
// messages along. This stands in for VideoSDK, which also records and works across strict networks.
interface Room { seq: number; signals: { seq: number; to: string; data: unknown }[]; seen: Record<string, { at: number; who: string; session: string }> }
const rooms = new Map<string, Room>();
const getRoom = (iid: string) => { let r = rooms.get(iid); if (!r) rooms.set(iid, (r = { seq: 0, signals: [], seen: {} })); return r; };
const live = (r: Room, side: string) => Boolean(r.seen[side] && Date.now() - r.seen[side].at < 8000);
setInterval(() => { for (const [k, r] of rooms) if (Object.values(r.seen).every((s) => Date.now() - s.at > 600_000)) rooms.delete(k); }, 60_000).unref();

const stroke = z.object({ color: z.string().regex(/^#[\da-f]{6}$/i), width: z.number().min(1).max(20), points: z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).min(1).max(2000) });

function mountRoom(prefix: string, mw: MiddlewareHandler<Env>, side: 'host' | 'candidate') {
  const other = side === 'host' ? 'candidate' : 'host';
  const enter = async (c: Ctx, tx: Tx) => {
    const iv = await getInterview(tx, actor(c), id(c));
    if (side === 'candidate' || iv.interviewer_user_id === actor(c).id || isHiring(actor(c))) return iv;
    throw notFound('Interview');
  };
  const inRoom = (c: Ctx, r: Room) => {
    const s = r.seen[side];
    if (!s || s.who !== actor(c).id || s.session !== c.req.header('x-room-session')) throw new AppError('INC_AUTH_002', 'You are no longer in this room. Join again.', undefined, 409);
    s.at = Date.now();
  };

  interviews.post(`${prefix}/join`, mw, async (c) => {
    const b = await body(c, z.object({ camera_ok: z.boolean(), microphone_ok: z.boolean() }));
    const a = actor(c);
    const r = getRoom(id(c));
    const out = await db(c, async (tx) => {
      const iv = await enter(c, tx);
      if (iv.status === 'completed') throw new AppError('INC_SYS_001', 'This interview has finished.', undefined, 409);
      if (!['scheduled', 'in_progress'].includes(iv.status)) throw new AppError('INC_SYS_001', iv.status === 'reschedule_requested' ? 'A new time has been requested for this interview.' : 'This interview is not going ahead.', undefined, 409);
      if (side === 'candidate') {
        const s = (await tx.one('SELECT require_dpdp_consent, require_anti_spoof FROM tenant_settings'))!;
        const given = new Set((await tx.q(`SELECT DISTINCT ON (consent_type) consent_type, granted FROM consent_records WHERE subject_id = $1 AND interview_id = $2 ORDER BY consent_type, recorded_at DESC`, [a.id, iv.id])).filter((x) => x.granted).map((x) => x.consent_type));
        const need = ['recording_transcription', ...(s.require_dpdp_consent ? ['data_processing_dpdp'] : []), ...(s.require_anti_spoof ? ['ai_face_anti_spoof'] : [])];
        if (need.some((x) => !given.has(x))) throw new AppError('INC_ROOM_001', 'Please give your consent before joining.');
        if (new Date(iv.scheduled_start_at).getTime() - Date.now() > 15 * 60_000 && !live(r, 'host')) throw new AppError('INC_SYS_001', `You are early. The room opens 15 minutes before ${when(iv.scheduled_start_at)} IST.`, undefined, 409);
      } else if (live(r, 'host') && r.seen.host.who !== a.id) throw new AppError('INC_SYS_001', `${iv.interviewer ?? 'The interviewer'} is already hosting this room.`, undefined, 409);
      if (side === 'host' && iv.status === 'scheduled') {
        await tx.q(`UPDATE interviews SET status = 'in_progress', actual_started_at = NOW(), updated_at = NOW() WHERE id = $1`, [iv.id]);
        iv.actual_started_at = new Date();
      }
      const p = await tx.one(`UPDATE interview_participants SET joined_at = COALESCE(joined_at, NOW()), left_at = NULL WHERE interview_id = $1 AND room_role = $2 RETURNING id`, [iv.id, side]);
      await tx.q('INSERT INTO interview_device_checks (tenant_id, interview_id, participant_id, camera_ok, microphone_ok, browser_info) VALUES ($1,$2,$3,$4,$5,$6)', [a.tenantId, iv.id, p?.id ?? null, b.camera_ok, b.microphone_ok, (c.req.header('user-agent') ?? '').slice(0, 300)]);
      await audit(tx, a, { type: 'interview', id: iv.id, action: 'joined', summary: 'Joined the interview room' });
      return { started_at: iv.actual_started_at, ends_at: iv.scheduled_end_at, job: iv.job, round: iv.round, candidate: iv.candidate, interviewer: iv.interviewer };
    });
    const session = randomUUID();
    r.seen[side] = { at: Date.now(), who: a.id!, session };
    r.signals = r.signals.filter((s) => s.to !== side); // anything left over belongs to an earlier connection
    return c.json({ ...out, session, side, seq: r.seq, ice_servers: JSON.parse(process.env.ICE_SERVERS ?? '[]') });
  });

  interviews.get(`${prefix}/poll`, mw, async (c) => {
    const r = getRoom(id(c));
    inRoom(c, r);
    const after = Number(c.req.query('after') ?? 0);
    const iv = await db(c, (tx) => tx.one(`SELECT i.status, i.actual_started_at, COALESCE(w.revision_count, 0) AS board FROM interviews i LEFT JOIN whiteboard_sessions w ON w.interview_id = i.id WHERE i.id = $1`, [id(c)]));
    return c.json({ seq: r.seq, other_present: live(r, other), other_session: live(r, other) ? r.seen[other].session : null, signals: r.signals.filter((s) => s.to === side && s.seq > after).map((s) => s.data), ...iv });
  });

  interviews.post(`${prefix}/signal`, mw, async (c) => {
    const b = await body(c, z.object({ data: z.any() }));
    const r = getRoom(id(c));
    inRoom(c, r);
    if (JSON.stringify(b.data).length > 100_000) throw new AppError('INC_SYS_001');
    r.signals.push({ seq: ++r.seq, to: other, data: b.data });
    if (r.signals.length > 400) r.signals.splice(0, 200);
    return c.json({ ok: true });
  });

  interviews.post(`${prefix}/leave`, mw, async (c) => {
    const r = getRoom(id(c));
    if (r.seen[side]?.who === actor(c).id) delete r.seen[side];
    await db(c, async (tx) => {
      const iv = await enter(c, tx);
      await tx.q(`UPDATE interview_participants SET left_at = NOW() WHERE interview_id = $1 AND room_role = $2`, [iv.id, side]);
      await audit(tx, actor(c), { type: 'interview', id: iv.id, action: 'left', summary: 'Left the interview room' });
    });
    return c.json({ ok: true });
  });

  interviews.post(`${prefix}/end`, mw, async (c) => {
    if (side === 'candidate') throw new AppError('INC_ROOM_002');
    const a = actor(c);
    await db(c, async (tx) => {
      const iv = await enter(c, tx);
      if (iv.status !== 'in_progress') throw new AppError('INC_SYS_001', 'This interview is not running.', undefined, 409);
      await tx.q(`UPDATE interviews SET status = 'completed', actual_ended_at = NOW(), ended_by_role = 'host', duration_seconds = EXTRACT(EPOCH FROM NOW() - actual_started_at)::int, version = version + 1, updated_at = NOW() WHERE id = $1`, [iv.id]);
      await tx.q(`UPDATE interview_participants SET left_at = NOW() WHERE interview_id = $1 AND left_at IS NULL`, [iv.id]);
      await tx.q(`INSERT INTO credit_ledger (tenant_id, credit_type, delta_credits, reason, reference_type, reference_id) VALUES ($1,'human_video',-1,$2,'interview',$3)`, [a.tenantId, `Interview: ${iv.job}`, iv.id]);
      await audit(tx, a, { type: 'interview', id: iv.id, action: 'completed', summary: `Finished the interview with ${iv.candidate}` });
      await emit(tx, a.tenantId, 'interview', iv.id, 'interview.completed', { interview_id: iv.id, candidate_id: iv.candidate_id, job_id: iv.job_id, round: iv.round });
    });
    return c.json({ ok: true });
  });

  interviews.get(`${prefix}/whiteboard`, mw, async (c) => c.json(await db(c, async (tx) => {
    const iv = await enter(c, tx);
    return (await tx.one('SELECT latest_elements_json AS strokes, revision_count AS version FROM whiteboard_sessions WHERE interview_id = $1', [iv.id])) ?? { strokes: [], version: 0 };
  })));
  interviews.post(`${prefix}/whiteboard`, mw, async (c) => {
    const b = await body(c, z.object({ add: z.array(stroke).max(50).default([]), clear: z.boolean().default(false) }));
    return c.json(await db(c, async (tx) => {
      const iv = await enter(c, tx);
      if (iv.status !== 'in_progress') throw new AppError('INC_SYS_001', 'The whiteboard is open only during the interview.', undefined, 409);
      const w = await tx.one(
        `INSERT INTO whiteboard_sessions (tenant_id, interview_id, latest_elements_json, revision_count) VALUES ($1,$2,$3::jsonb,1)
         ON CONFLICT (interview_id) DO UPDATE SET latest_elements_json = CASE WHEN $4 THEN '[]'::jsonb ELSE whiteboard_sessions.latest_elements_json END || $3::jsonb, revision_count = whiteboard_sessions.revision_count + 1, updated_at = NOW()
           WHERE $4 OR jsonb_array_length(whiteboard_sessions.latest_elements_json) < 3000 RETURNING revision_count AS version`, [actor(c).tenantId, iv.id, JSON.stringify(b.add), b.clear]);
      if (!w) throw new AppError('INC_SYS_001', 'The whiteboard is full. Clear it to keep drawing.', undefined, 409);
      return w;
    }));
  });
}
mountRoom('/interviews/:id/room', anyInterviewer, 'host');
mountRoom('/candidate/interviews/:id/room', candidate, 'candidate');

interviews.post('/interviews/:id/bookmarks', anyInterviewer, async (c) => {
  const b = await body(c, z.object({ note: z.string().trim().min(2, 'Write a short note.').max(1000), snapshot: z.boolean().default(false) }));
  const a = actor(c);
  return c.json(await db(c, async (tx) => {
    const iv = await getInterview(tx, a, id(c));
    if (!['in_progress', 'completed'].includes(iv.status)) throw new AppError('INC_SYS_001', 'Notes can be added once the interview has started.', undefined, 409);
    let rev: string | null = null;
    if (b.snapshot) {
      const w = await tx.one('SELECT * FROM whiteboard_sessions WHERE interview_id = $1', [iv.id]);
      if (w) rev = (await tx.one(
        `INSERT INTO whiteboard_revisions (tenant_id, whiteboard_id, interview_id, revision_no, elements_json, is_bookmarked_snap, author_role, author_id) VALUES ($1,$2,$3,$4,$5,TRUE,'host',$6)
         ON CONFLICT (whiteboard_id, revision_no) DO UPDATE SET is_bookmarked_snap = TRUE RETURNING id`, [a.tenantId, w.id, iv.id, w.revision_count, JSON.stringify(w.latest_elements_json), a.id]))!.id;
    }
    return tx.one(
      `INSERT INTO interview_bookmarks (tenant_id, interview_id, created_by, timestamp_ms, whiteboard_rev_id, note) SELECT $1, id, $3, CASE WHEN status = 'in_progress' THEN (EXTRACT(EPOCH FROM NOW() - actual_started_at) * 1000)::int END, $4, $5 FROM interviews WHERE id = $2
       RETURNING id, timestamp_ms, note, created_at`, [a.tenantId, iv.id, a.id, rev, b.note]);
  }), 201);
});
