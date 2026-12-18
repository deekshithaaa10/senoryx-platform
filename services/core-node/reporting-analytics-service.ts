import { z } from 'zod';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, forbidden, notFound } from '../../packages/server-kit/errors.ts';
import { csv } from '../../packages/server-kit/files.ts';
import { HIRING, INTERVIEWERS, actor, body, db, id, platformAdmin, service, staff } from '../../packages/server-kit/http.ts';
import { alert, audit, emit } from '../../packages/server-kit/records.ts';
import { refreshScoreboard } from '../../packages/server-kit/scoreboard.ts';

export const reporting = service();
const hiring = staff(...HIRING);

// ---- Dashboards ------------------------------------------------------------------
reporting.get('/overview', hiring, async (c) => c.json(await db(c, async (tx) => ({
  counts: await tx.one(
    `SELECT (SELECT COUNT(*)::int FROM jobs WHERE status = 'open' AND deleted_at IS NULL) AS open_jobs, (SELECT COALESCE(SUM(positions_target), 0)::int FROM jobs WHERE status = 'open' AND deleted_at IS NULL) AS positions,
            (SELECT COUNT(*)::int FROM candidates WHERE deleted_at IS NULL AND erased_at IS NULL) AS candidates,
            (SELECT COUNT(*)::int FROM candidates WHERE deleted_at IS NULL AND erased_at IS NULL AND created_at > NOW() - INTERVAL '7 days') AS new_candidates,
            (SELECT COUNT(*)::int FROM interviews WHERE status IN ('scheduled','in_progress')) AS scheduled,
            (SELECT COUNT(*)::int FROM interviews WHERE status IN ('scheduled','in_progress') AND (scheduled_start_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS today,
            (SELECT COUNT(*)::int FROM work_queue_tasks WHERE status IN ('open','claimed')) AS tasks,
            (SELECT COUNT(*)::int FROM work_queue_tasks WHERE status IN ('open','claimed') AND due_at < NOW()) AS overdue`),
  pipeline: await tx.q(`SELECT stage, COUNT(*)::int AS n FROM applications GROUP BY stage`),
  upcoming: await tx.q(
    `SELECT i.id, i.status, i.scheduled_start_at, c.full_name AS candidate, j.title AS job, r.title AS round, u.full_name AS interviewer FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id
       LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = i.interviewer_user_id WHERE i.status IN ('scheduled','in_progress') AND i.scheduled_end_at > NOW() - INTERVAL '2 hours' ORDER BY i.scheduled_start_at LIMIT 6`),
  tasks: await tx.q(`SELECT t.id, t.title, t.detail, t.category, t.due_at, u.full_name AS owner FROM work_queue_tasks t LEFT JOIN users u ON u.id = t.claimed_by_user_id WHERE t.status IN ('open','claimed') ORDER BY t.due_at NULLS LAST LIMIT 5`),
  activity: await tx.q('SELECT id, summary_text, actor_name, actor_role, entity_type, created_at FROM entity_audit_logs ORDER BY created_at DESC LIMIT 6'),
}))));

reporting.get('/platform/overview', platformAdmin, async (c) => c.json(await withSystem(async (tx) => ({
  ...(await tx.one(
    `SELECT (SELECT COUNT(*)::int FROM organizations WHERE status = 'active' AND deleted_at IS NULL) AS organizations, (SELECT COUNT(*)::int FROM users WHERE status = 'active') AS users,
            (SELECT COUNT(*)::int FROM interviews WHERE status <> 'cancelled' AND created_at >= date_trunc('month', NOW())) AS interviews, (SELECT COALESCE(SUM(monthly_quota), 0)::int FROM organizations WHERE status = 'active' AND deleted_at IS NULL) AS quota,
            (SELECT COUNT(*)::int FROM expert_profiles WHERE approval_status = 'in_review') AS experts_waiting, (SELECT COUNT(*)::int FROM job_dead_letters WHERE replayed_at IS NULL) AS failed_jobs,
            (SELECT COALESCE(SUM(total_inr), 0) FROM invoices_inr WHERE status = 'pending') AS unpaid`)),
  background: await tx.q(`SELECT job_type, status, COUNT(*)::int AS n FROM background_jobs WHERE created_at > NOW() - INTERVAL '7 days' GROUP BY 1, 2 ORDER BY 1, 2`),
}))));

// ---- Scorecards ---------------------------------------------------------------------
const CATEGORIES = ['technical', 'problem_solving', 'communication', 'behavioral', 'role_fit'] as const;
const NAMES: Record<string, string> = { technical: 'Technical skill', problem_solving: 'Problem solving', communication: 'Communication', behavioral: 'Working with others', role_fit: 'Fit for the role' };
const card = z.object({
  overall_score: z.number().int().min(0).max(100), recommendation: z.enum(['advance', 'hold', 'decline'], 'Choose a recommendation.'),
  strengths: z.string().trim().min(10, 'Write at least one sentence of evidence.').max(5000), areas_to_develop: z.string().trim().max(5000).default(''),
  ratings: z.array(z.object({ category: z.enum(CATEGORIES), rating_score: z.number().min(0).max(100), evidence_note: z.string().trim().max(1000).default('') })).max(5).default([]),
});

reporting.post('/interviews/:id/scorecard', staff(...INTERVIEWERS), async (c) => {
  const b = await body(c, card);
  const a = actor(c);
  return c.json(await db(c, async (tx) => {
    const iv = await tx.one(`SELECT i.*, c.full_name, j.title AS job, r.title AS round FROM interviews i JOIN candidates c ON c.id = i.candidate_id JOIN jobs j ON j.id = i.job_id LEFT JOIN job_rounds r ON r.id = i.round_id WHERE i.id = $1`, [id(c)]);
    if (!iv || (iv.interviewer_user_id !== a.id && !(HIRING as string[]).includes(a.role))) throw notFound('Interview');
    if (iv.interviewer_user_id !== a.id) throw forbidden(`Only the interviewer can submit feedback for this interview.`);
    if (iv.status !== 'completed') throw new AppError('INC_SYS_001', 'Feedback can be submitted after the interview has finished.', undefined, 409);
    const done = await tx.one('SELECT human_reviewed_at FROM scorecards WHERE interview_id = $1 AND reviewer_user_id = $2', [iv.id, a.id]);
    if (done?.human_reviewed_at) throw new AppError('INC_SYS_001', 'A decision has already been made on this feedback, so it can no longer be edited.', undefined, 409);
    const s = (await tx.one(
      `INSERT INTO scorecards (tenant_id, interview_id, application_id, job_id, candidate_id, reviewer_user_id, overall_score, recommendation, strengths, areas_to_develop) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (interview_id, reviewer_user_id) DO UPDATE SET overall_score = EXCLUDED.overall_score, recommendation = EXCLUDED.recommendation, strengths = EXCLUDED.strengths, areas_to_develop = EXCLUDED.areas_to_develop, updated_at = NOW() RETURNING *`,
      [a.tenantId, iv.id, iv.application_id, iv.job_id, iv.candidate_id, a.id, b.overall_score, b.recommendation, b.strengths, b.areas_to_develop || null]))!;
    await tx.q('DELETE FROM scorecard_criteria_ratings WHERE scorecard_id = $1', [s.id]);
    for (const r of b.ratings) await tx.q('INSERT INTO scorecard_criteria_ratings (tenant_id, scorecard_id, criterion_name, category, rating_score, evidence_note) VALUES ($1,$2,$3,$4,$5,$6)', [a.tenantId, s.id, NAMES[r.category], r.category, r.rating_score, r.evidence_note || null]);
    await tx.q(`UPDATE applications SET stage = 'reviewed', updated_at = NOW() WHERE id = $1 AND stage IN ('applied','shortlisted','screening','interview')`, [iv.application_id]);
    await tx.q(
      `WITH done AS (UPDATE work_queue_tasks SET status = 'completed', completed_by = $2, completed_at = NOW(), updated_at = NOW(), version = version + 1 WHERE interview_id = $1 AND category = 'overdue_feedback' AND status IN ('open','claimed') RETURNING id, tenant_id)
       INSERT INTO work_queue_events (tenant_id, task_id, event_type, actor_user_id, note) SELECT tenant_id, id, 'completed', $2, 'Feedback was submitted' FROM done`, [iv.id, a.id]);
    await refreshScoreboard(tx, a.tenantId, iv.job_id);
    await audit(tx, a, { type: 'report', id: s.id, action: done ? 'scorecard_updated' : 'scorecard_submitted', summary: `${done ? 'Updated' : 'Submitted'} feedback for ${iv.full_name}: ${b.overall_score}/100, ${b.recommendation}`, after: b });
    if (!done) {
      await alert(tx, a.tenantId, { roles: HIRING }, { trigger: 'scorecard_ready', title: 'Feedback is ready to review', detail: `${a.name} scored ${iv.full_name} ${b.overall_score}/100 for ${iv.job}.`, type: 'report', id: s.id });
      await emit(tx, a.tenantId, 'scorecard', s.id, 'scorecard.submitted', { scorecard_id: s.id, interview_id: iv.id, candidate_id: iv.candidate_id, job_id: iv.job_id, overall_score: b.overall_score, recommendation: b.recommendation });
      if (a.role === 'external_expert') await payExpert(tx, a.id!, iv.id);
    }
    return s;
  }), 201);
});

/** External experts earn a fixed fee per interview, less 10% tax deducted at source. */
const payExpert = (tx: Tx, userId: string, interviewId: string) => tx.q(
  `INSERT INTO expert_payouts (expert_id, interview_id, invoice_number, amount_inr, tds_inr, net_payable_inr)
   SELECT e.id, $2::uuid, 'EXP-' || to_char(NOW(), 'YYMM') || '-' || upper(substr(md5($2::uuid::text), 1, 6)), e.payout_rate_inr, round(e.payout_rate_inr * 0.10, 2), round(e.payout_rate_inr * 0.90, 2)
     FROM expert_profiles e WHERE e.user_id = $1 ON CONFLICT DO NOTHING`, [userId, interviewId]);

const CARD = `SELECT s.*, c.full_name AS candidate, j.title AS job, j.benchmark_score, i.scheduled_start_at, i.duration_seconds, r.title AS round, r.passing_score, u.full_name AS reviewer, d.full_name AS decided_by, a.stage
  FROM scorecards s JOIN candidates c ON c.id = s.candidate_id JOIN jobs j ON j.id = s.job_id JOIN interviews i ON i.id = s.interview_id JOIN applications a ON a.id = s.application_id
  LEFT JOIN job_rounds r ON r.id = i.round_id LEFT JOIN users u ON u.id = s.reviewer_user_id LEFT JOIN users d ON d.id = s.human_reviewed_by`;

reporting.get('/scorecards', hiring, async (c) => c.json(await db(c, (tx) => tx.q(`${CARD} WHERE ($1 = '' OR s.job_id::text = $1) ORDER BY (s.human_reviewed_at IS NULL) DESC, s.submitted_at DESC LIMIT 300`, [c.req.query('job_id') ?? '']))));

reporting.get('/scorecards/:id', staff(...INTERVIEWERS), async (c) => c.json(await db(c, async (tx) => {
  const a = actor(c);
  const s = await tx.one(`${CARD} WHERE s.id = $1`, [id(c)]);
  if (!s || (s.reviewer_user_id !== a.id && !(HIRING as string[]).includes(a.role))) throw notFound('Report');
  return {
    ...s,
    ratings: await tx.q('SELECT criterion_name, category, rating_score, evidence_note FROM scorecard_criteria_ratings WHERE scorecard_id = $1 ORDER BY rating_score DESC', [s.id]),
    bookmarks: await tx.q('SELECT b.id, b.timestamp_ms, b.note, w.elements_json AS board FROM interview_bookmarks b LEFT JOIN whiteboard_revisions w ON w.id = b.whiteboard_rev_id WHERE b.interview_id = $1 ORDER BY b.created_at', [s.interview_id]),
    transcript: await tx.q('SELECT sequence_no, speaker_name, speaker_role, start_ms, transcript_text FROM interview_transcript_segments WHERE interview_id = $1 ORDER BY sequence_no', [s.interview_id]),
    experience: await tx.one('SELECT experience_rating, audio_video_rating, comments FROM candidate_room_feedback WHERE interview_id = $1', [s.interview_id]),
    standing: await tx.one('SELECT weighted_total_score, rank_position, rounds_completed, (SELECT COUNT(*)::int FROM job_scoreboard_entries WHERE job_id = $2) AS ranked FROM job_scoreboard_entries WHERE application_id = $1', [s.application_id, s.job_id]),
  };
})));

/** The interviewer recommends; a recruiter or admin decides. Nothing moves forward without this step. */
reporting.post('/scorecards/:id/decide', hiring, async (c) => {
  const b = await body(c, z.object({ decision: z.enum(['advance', 'hold', 'decline']) }));
  const a = actor(c);
  await db(c, async (tx) => {
    const s = await tx.one(`${CARD} WHERE s.id = $1`, [id(c)]);
    if (!s) throw notFound('Report');
    await tx.q('UPDATE scorecards SET recommendation = $2, human_reviewed_by = $3, human_reviewed_at = NOW(), updated_at = NOW() WHERE id = $1', [s.id, b.decision, a.id]);
    if (b.decision === 'decline') await tx.q(`UPDATE applications SET stage = 'rejected', updated_at = NOW() WHERE id = $1 AND stage <> 'hired'`, [s.application_id]);
    if (b.decision !== 'decline' && s.stage === 'rejected') await tx.q(`UPDATE applications SET stage = 'reviewed', updated_at = NOW() WHERE id = $1`, [s.application_id]);
    await refreshScoreboard(tx, a.tenantId, s.job_id);
    await audit(tx, a, { type: 'report', id: s.id, action: 'decision', summary: `Decided to ${b.decision} ${s.candidate}${b.decision !== s.recommendation && !s.human_reviewed_at ? ` (the interviewer recommended ${s.recommendation})` : ''}`, before: { recommendation: s.recommendation }, after: b });
  });
  return c.json({ ok: true });
});

// ---- Job scoreboard ------------------------------------------------------------------
reporting.get('/jobs/:id/scoreboard', hiring, async (c) => c.json(await db(c, (tx) => loadBoard(tx, id(c)))));
async function loadBoard(tx: Tx, jobId: string) {
  const job = await tx.one('SELECT id, title, benchmark_score FROM jobs WHERE id = $1 AND deleted_at IS NULL', [jobId]);
  if (!job) throw new AppError('INC_JOB_001');
  return {
    job, config: await tx.one('SELECT * FROM job_scoreboard_configs WHERE job_id = $1', [jobId]),
    entries: await tx.q(`SELECT e.*, c.full_name AS candidate, a.stage, (SELECT s.id FROM scorecards s WHERE s.application_id = e.application_id ORDER BY s.submitted_at DESC LIMIT 1) AS scorecard_id
      FROM job_scoreboard_entries e JOIN candidates c ON c.id = e.candidate_id JOIN applications a ON a.id = e.application_id WHERE e.job_id = $1 ORDER BY e.rank_position, c.full_name`, [jobId]),
  };
}
reporting.put('/jobs/:id/scoreboard-config', hiring, async (c) => {
  const pct = z.number().int().min(0).max(100);
  const b = await body(c, z.object({ technical_weight_pct: pct, behavioral_weight_pct: pct, communication_weight_pct: pct, ai_screening_weight_pct: pct, min_pass_score: pct })
    .refine((v) => v.technical_weight_pct + v.behavioral_weight_pct + v.communication_weight_pct + v.ai_screening_weight_pct === 100, 'The four weights must add up to 100.'));
  return c.json(await db(c, async (tx) => {
    const { job } = await loadBoard(tx, id(c));
    await tx.q(
      `INSERT INTO job_scoreboard_configs (job_id, tenant_id, technical_weight_pct, behavioral_weight_pct, communication_weight_pct, ai_screening_weight_pct, min_pass_score) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (job_id) DO UPDATE SET technical_weight_pct = $3, behavioral_weight_pct = $4, communication_weight_pct = $5, ai_screening_weight_pct = $6, min_pass_score = $7, updated_at = NOW()`,
      [job.id, actor(c).tenantId, b.technical_weight_pct, b.behavioral_weight_pct, b.communication_weight_pct, b.ai_screening_weight_pct, b.min_pass_score]);
    await refreshScoreboard(tx, actor(c).tenantId, job.id);
    await audit(tx, actor(c), { type: 'job', id: job.id, action: 'weights_updated', summary: 'Changed how candidates are ranked', after: b });
    return loadBoard(tx, job.id);
  }));
});

// ---- Reports ----------------------------------------------------------------------------
const STAGES = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];
async function funnel(tx: Tx, jobId: string, days: number) {
  const rows = await tx.q(`SELECT stage, COUNT(*)::int AS n FROM applications WHERE ($1 = '' OR job_id::text = $1) AND created_at > NOW() - $2 * INTERVAL '1 day' GROUP BY stage`, [jobId, days]);
  const at = Object.fromEntries(rows.map((r) => [r.stage, r.n]));
  const total = rows.reduce((t, r) => t + r.n, 0);
  return { total, rejected: at.rejected ?? 0, withdrawn: at.withdrawn ?? 0, stages: STAGES.map((s) => ({ stage: s, now: at[s] ?? 0 })) };
}
const byInterviewer = (tx: Tx, days: number) => tx.q(
  `SELECT u.full_name AS interviewer, COUNT(*)::int AS interviews, COUNT(s.id)::int AS feedback_given, ROUND(AVG(EXTRACT(EPOCH FROM s.submitted_at - i.actual_ended_at) / 3600)::numeric, 1) AS avg_hours_to_feedback, ROUND(AVG(s.overall_score), 1) AS avg_score
     FROM interviews i JOIN users u ON u.id = i.interviewer_user_id LEFT JOIN scorecards s ON s.interview_id = i.id AND s.reviewer_user_id = u.id
    WHERE i.status = 'completed' AND i.scheduled_start_at > NOW() - $1 * INTERVAL '1 day' GROUP BY u.id ORDER BY interviews DESC, interviewer`, [days]);
const byWeek = (tx: Tx, days: number) => tx.q(
  `SELECT to_char(w, 'YYYY-MM-DD') AS week, (SELECT COUNT(*)::int FROM interviews i WHERE i.status = 'completed' AND date_trunc('week', i.scheduled_start_at) = w) AS completed,
          (SELECT COUNT(*)::int FROM interviews i WHERE i.status IN ('cancelled','no_show') AND date_trunc('week', i.scheduled_start_at) = w) AS missed
     FROM generate_series(date_trunc('week', NOW() - ($1 - 1) * INTERVAL '1 day'), date_trunc('week', NOW()), INTERVAL '1 week') w ORDER BY w`, [Math.min(days, 84)]);
const daysOf = (v?: string) => z.coerce.number().int().min(1).max(365).catch(90).parse(v);

reporting.get('/reports/summary', hiring, async (c) => {
  const days = daysOf(c.req.query('days'));
  return c.json(await db(c, async (tx) => ({ funnel: await funnel(tx, c.req.query('job_id') ?? '', days), interviewers: await byInterviewer(tx, days), weeks: await byWeek(tx, days) })));
});

reporting.get('/reports/export', hiring, async (c) => {
  const type = z.enum(['scorecards', 'funnel', 'interviewers', 'candidates']).parse(c.req.query('type'));
  const days = daysOf(c.req.query('days'));
  const out = await db(c, async (tx) => {
    await audit(tx, actor(c), { type: 'report', id: actor(c).tenantId, action: 'exported', summary: `Exported the ${type} report` });
    if (type === 'funnel') return csv(['Stage', 'Candidates'], [...(await funnel(tx, '', days)).stages.map((s) => [s.stage, s.now])]);
    if (type === 'interviewers') return csv(['Interviewer', 'Interviews', 'Feedback given', 'Average hours to feedback', 'Average score'], (await byInterviewer(tx, days)).map((r) => [r.interviewer, r.interviews, r.feedback_given, r.avg_hours_to_feedback, r.avg_score]));
    if (type === 'candidates') return csv(['Name', 'Email', 'Phone', 'Job', 'Stage', 'Match score'], (await tx.q(`SELECT c.full_name, c.email, c.phone_e164, j.title, a.stage, a.ai_match_score FROM candidates c LEFT JOIN applications a ON a.candidate_id = c.id LEFT JOIN jobs j ON j.id = a.job_id WHERE c.deleted_at IS NULL AND c.erased_at IS NULL ORDER BY c.full_name`)).map((r) => [r.full_name, r.email, r.phone_e164, r.title, r.stage, r.ai_match_score]));
    return csv(['Candidate', 'Job', 'Round', 'Interviewer', 'Score', 'Recommendation', 'Decided by', 'Strengths', 'Areas to develop', 'Submitted'],
      (await tx.q(`${CARD} ORDER BY s.submitted_at DESC`)).map((s) => [s.candidate, s.job, s.round, s.reviewer, s.overall_score, s.recommendation, s.decided_by, s.strengths, s.areas_to_develop, s.submitted_at]));
  });
  return c.body('﻿' + out, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${type}.csv"` });
});
