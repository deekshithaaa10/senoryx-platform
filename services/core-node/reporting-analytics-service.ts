import { z } from 'zod';
import { aiUsage } from '../../packages/server-kit/ai.ts';
import { withSystem, type Tx } from '../../packages/server-kit/db.ts';
import { AppError, forbidden, notFound } from '../../packages/server-kit/errors.ts';
import { csv } from '../../packages/server-kit/files.ts';
import { HIRING, INTERVIEWERS, actor, body, db, id, platformAdmin, service, staff, type Ctx } from '../../packages/server-kit/http.ts';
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

// ---- Reports (S9, dates and spending by S12) ---------------------------------------------
const STAGES = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** India calendar days, both included (S12 section 4). `days` is how many there are. */
interface Range { from: string; to: string; days: number }
// The range runs from 00:00 India time on `from` (included) to 00:00 India time on the day after `to` (excluded).
const IN_RANGE = (col: string, from: string, to: string) =>
  `${col} >= (${from}::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND ${col} < ((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`;

/** A day that exists, written YYYY-MM-DD, as a day number; NaN when it is not one. */
const dayNo = (v: string) => {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v ? ms / 86_400_000 : NaN;
};
const isoOf = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
const indiaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const daysOf = (v?: string) => z.coerce.number().int().min(1).max(365).catch(90).parse(v);

/** The chosen dates (ERR-1). Without `from` and `to`, the `days` calendar days ending today in India time (EC-1). */
function rangeOf(c: Ctx): Range {
  const from = c.req.query('from') ?? '', to = c.req.query('to') ?? '';
  if (!from && !to) {
    const days = daysOf(c.req.query('days')), end = dayNo(indiaToday());
    return { from: isoOf(end - days + 1), to: isoOf(end), days };
  }
  if ((from && Number.isNaN(dayNo(from))) || (to && Number.isNaN(dayNo(to)))) throw new AppError('INC_SYS_001', 'Write dates as YYYY-MM-DD.');
  if (!from || !to) throw new AppError('INC_SYS_001', 'Give both a start and an end date.');
  const days = dayNo(to) - dayNo(from) + 1;
  if (days < 1) throw new AppError('INC_SYS_001', 'The start date must be on or before the end date.');
  if (days > 366) throw new AppError('INC_SYS_001', 'Choose at most 366 days.');
  return { from, to, days };
}
/** Weeks for 92 days or fewer, otherwise months (REQ-2). */
const groupOf = (r: Range) => (r.days <= 92 ? 'week' : 'month');

/** The chosen job, '' for all jobs. Only a live job of the caller's organization (ERR-3). */
async function jobOf(c: Ctx, tx: Tx) {
  const v = c.req.query('job_id') ?? '';
  if (!v) return '';
  if (!UUID.test(v)) throw new AppError('INC_SYS_001', 'Choose a job from the list.');
  if (!(await tx.one('SELECT id FROM jobs WHERE id = $1 AND deleted_at IS NULL', [v]))) throw new AppError('INC_JOB_001');
  return v;
}

async function funnel(tx: Tx, jobId: string, r: Range) {
  const rows = await tx.q(`SELECT stage, COUNT(*)::int AS n FROM applications WHERE ($1 = '' OR job_id::text = $1) AND ${IN_RANGE('created_at', '$2', '$3')} GROUP BY stage`, [jobId, r.from, r.to]);
  const at = Object.fromEntries(rows.map((x) => [x.stage, x.n]));
  const total = rows.reduce((t, x) => t + x.n, 0);
  return { total, rejected: at.rejected ?? 0, withdrawn: at.withdrawn ?? 0, stages: STAGES.map((s) => ({ stage: s, now: at[s] ?? 0 })) };
}
const byInterviewer = (tx: Tx, r: Range) => tx.q(
  `SELECT u.full_name AS interviewer, COUNT(*)::int AS interviews, COUNT(s.id)::int AS feedback_given, ROUND(AVG(EXTRACT(EPOCH FROM s.submitted_at - i.actual_ended_at) / 3600)::numeric, 1) AS avg_hours_to_feedback, ROUND(AVG(s.overall_score), 1) AS avg_score
     FROM interviews i JOIN users u ON u.id = i.interviewer_user_id LEFT JOIN scorecards s ON s.interview_id = i.id AND s.reviewer_user_id = u.id
    WHERE i.status = 'completed' AND ${IN_RANGE('i.scheduled_start_at', '$1', '$2')} GROUP BY u.id ORDER BY interviews DESC, interviewer`, [r.from, r.to]);
/** Every week (from Monday) or month of the range in India time, with zeros when empty. All jobs. */
const periods = (tx: Tx, r: Range) => tx.q(
  `WITH p AS (SELECT g::date AS start FROM generate_series(date_trunc($3::text, $1::date::timestamp), date_trunc($3::text, $2::date::timestamp), ('1 ' || $3::text)::interval) g),
        i AS (SELECT date_trunc($3::text, scheduled_start_at AT TIME ZONE 'Asia/Kolkata')::date AS start,
                     COUNT(*) FILTER (WHERE status = 'completed')::int AS completed, COUNT(*) FILTER (WHERE status IN ('cancelled','no_show'))::int AS missed
                FROM interviews WHERE ${IN_RANGE('scheduled_start_at', '$1', '$2')} GROUP BY 1)
   SELECT to_char(p.start, 'YYYY-MM-DD') AS start, COALESCE(i.completed, 0)::int AS completed, COALESCE(i.missed, 0)::int AS missed FROM p LEFT JOIN i USING (start) ORDER BY p.start`,
  [r.from, r.to, groupOf(r)]);

reporting.get('/reports/summary', hiring, async (c) => {
  const r = rangeOf(c);
  return c.json(await db(c, async (tx) => {
    const job = await jobOf(c, tx);
    return { range: { from: r.from, to: r.to, group: groupOf(r) }, funnel: await funnel(tx, job, r), interviewers: await byInterviewer(tx, r), periods: await periods(tx, r) };
  }));
});

/** Spending comes only from Akhil's aiUsage (S6 AC-29); Reports never reads his table. Org admins only (BR-2). */
reporting.get('/reports/usage', staff('org_admin'), async (c) => {
  const r = rangeOf(c);
  return c.json({ range: { from: r.from, to: r.to }, ...(await aiUsage({ tenantId: actor(c).tenantId, from: r.from, to: r.to })) });
});

const KINDS: Record<string, string> = { llm_inference: 'AI text', ai_voice: 'AI voice', ai_avatar: 'AI avatar', videosdk_room: 'Video rooms', recording: 'Recordings', transcription: 'Transcripts', anti_spoof: 'Identity checks' };
const longDay = (d: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
const monthName = (m: string) => new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));

reporting.get('/reports/export', hiring, async (c) => {
  const type = z.enum(['scorecards', 'candidates', 'funnel', 'interviewers', 'usage']).parse(c.req.query('type'));
  const a = actor(c);
  if (type === 'usage' && a.role !== 'org_admin') throw forbidden();
  const r = rangeOf(c);
  // Read before the transaction below: aiUsage runs its own query.
  const spend = type === 'usage' ? await aiUsage({ tenantId: a.tenantId, from: r.from, to: r.to }) : null;
  const out = await db(c, async (tx) => {
    const job = await jobOf(c, tx);
    const file = await (async () => {
      if (type === 'funnel') {
        const f = await funnel(tx, job, r);
        return csv(['Stage', 'Candidates'], [...f.stages.map((s) => [s.stage, s.now]), ['rejected', f.rejected], ['withdrawn', f.withdrawn], ['Total', f.total]]);
      }
      if (type === 'interviewers') return csv(['Interviewer', 'Interviews', 'Feedback given', 'Average hours to feedback', 'Average score'], (await byInterviewer(tx, r)).map((x) => [x.interviewer, x.interviews, x.feedback_given, x.avg_hours_to_feedback, x.avg_score]));
      if (type === 'candidates') {
        const rows = job
          ? await tx.q(`SELECT c.full_name, c.email, c.phone_e164, j.title, a.stage, a.ai_match_score FROM applications a JOIN candidates c ON c.id = a.candidate_id JOIN jobs j ON j.id = a.job_id
                         WHERE a.job_id = $1 AND ${IN_RANGE('a.created_at', '$2', '$3')} AND c.deleted_at IS NULL AND c.erased_at IS NULL ORDER BY c.full_name`, [job, r.from, r.to])
          : await tx.q(`SELECT c.full_name, c.email, c.phone_e164, j.title, a.stage, a.ai_match_score FROM candidates c LEFT JOIN applications a ON a.candidate_id = c.id LEFT JOIN jobs j ON j.id = a.job_id
                         WHERE c.deleted_at IS NULL AND c.erased_at IS NULL AND ${IN_RANGE('c.created_at', '$1', '$2')} ORDER BY c.full_name`, [r.from, r.to]);
        return csv(['Name', 'Email', 'Phone', 'Job', 'Stage', 'Match score'], rows.map((x) => [x.full_name, x.email, x.phone_e164, x.title, x.stage, x.ai_match_score]));
      }
      if (type === 'usage') {
        const n = spend!.unpriced_records;
        return csv(['Month', 'Kind', 'Amount (INR)'], [
          ...spend!.months.flatMap((m) => m.kinds.map((k) => [monthName(m.month), KINDS[k.kind] ?? k.kind, k.inr])),
          ['Total', '', spend!.total_inr], ...(n ? [['Not priced', '', `${n} ${n === 1 ? 'record' : 'records'}`]] : []),
        ]);
      }
      return csv(['Candidate', 'Job', 'Round', 'Interviewer', 'Score', 'Recommendation', 'Decided by', 'Strengths', 'Areas to develop', 'Submitted'],
        (await tx.q(`${CARD} WHERE ($1 = '' OR s.job_id::text = $1) AND ${IN_RANGE('s.submitted_at', '$2', '$3')} ORDER BY s.submitted_at DESC`, [job, r.from, r.to]))
          .map((s) => [s.candidate, s.job, s.round, s.reviewer, s.overall_score, s.recommendation, s.decided_by, s.strengths, s.areas_to_develop, s.submitted_at]));
    })();
    await audit(tx, a, { type: 'report', id: a.tenantId, action: 'exported', summary: `Exported the ${type} report as CSV, ${longDay(r.from)} to ${longDay(r.to)}` });
    return file;
  });
  return c.body('﻿' + out, 200, {
    'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${type}-${r.from}-to-${r.to}.csv"`,
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
  });
});
