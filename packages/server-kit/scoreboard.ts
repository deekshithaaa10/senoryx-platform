import type { Tx } from './db.ts';

/** Recomputes the ranked scoreboard for one job from its submitted scorecards. */
export async function refreshScoreboard(tx: Tx, tenantId: string, jobId: string) {
  await tx.q('INSERT INTO job_scoreboard_configs (job_id, tenant_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [jobId, tenantId]);
  const w = (await tx.one('SELECT * FROM job_scoreboard_configs WHERE job_id = $1', [jobId]))!;
  const apps = await tx.q(
    `SELECT a.id, a.candidate_id, a.ai_match_score, a.stage, AVG(s.overall_score) AS human, COUNT(DISTINCT s.interview_id)::int AS rounds,
            (SELECT s2.recommendation FROM scorecards s2 WHERE s2.application_id = a.id AND s2.human_reviewed_at IS NOT NULL ORDER BY s2.human_reviewed_at DESC LIMIT 1) AS verdict,
            (SELECT AVG(r.rating_score) FROM scorecard_criteria_ratings r JOIN scorecards s3 ON s3.id = r.scorecard_id WHERE s3.application_id = a.id AND r.category IN ('technical','problem_solving')) AS technical,
            (SELECT AVG(r.rating_score) FROM scorecard_criteria_ratings r JOIN scorecards s3 ON s3.id = r.scorecard_id WHERE s3.application_id = a.id AND r.category IN ('behavioral','role_fit')) AS behavioral,
            (SELECT AVG(r.rating_score) FROM scorecard_criteria_ratings r JOIN scorecards s3 ON s3.id = r.scorecard_id WHERE s3.application_id = a.id AND r.category = 'communication') AS communication,
            (SELECT AVG(ai.overall_ai_score) FROM ai_interview_reports ai JOIN interviews i ON i.id = ai.interview_id WHERE i.application_id = a.id) AS ai
       FROM applications a JOIN scorecards s ON s.application_id = a.id
      WHERE a.job_id = $1 GROUP BY a.id`, [jobId]);
  for (const a of apps) {
    // Parts with no score yet are left out and the remaining weights are scaled up to 100%.
    const parts: [number | null, number][] = [
      [a.technical ?? a.human, w.technical_weight_pct], [a.behavioral ?? a.human, w.behavioral_weight_pct],
      [a.communication ?? a.human, w.communication_weight_pct], [a.ai, w.ai_screening_weight_pct]];
    const used = parts.filter(([s, p]) => s != null && p > 0);
    const total = used.reduce((t, [, p]) => t + p, 0);
    const score = total ? used.reduce((t, [s, p]) => t + s! * p, 0) / total : Number(a.human);
    await tx.q(
      `INSERT INTO job_scoreboard_entries (tenant_id, job_id, application_id, candidate_id, ai_match_score, ai_screening_score, human_round_avg_score, weighted_total_score, rounds_completed, final_verdict)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (application_id) DO UPDATE SET ai_match_score = EXCLUDED.ai_match_score, ai_screening_score = EXCLUDED.ai_screening_score,
         human_round_avg_score = EXCLUDED.human_round_avg_score, weighted_total_score = EXCLUDED.weighted_total_score,
         rounds_completed = EXCLUDED.rounds_completed, final_verdict = EXCLUDED.final_verdict, refreshed_at = NOW()`,
      [tenantId, jobId, a.id, a.candidate_id, a.ai_match_score, a.ai, a.human, score.toFixed(2), a.rounds, a.stage === 'hired' ? 'hired' : a.verdict]);
  }
  await tx.q(
    `UPDATE job_scoreboard_entries e SET rank_position = r.n
       FROM (SELECT id, RANK() OVER (ORDER BY weighted_total_score DESC)::int AS n FROM job_scoreboard_entries WHERE job_id = $1) r WHERE r.id = e.id`, [jobId]);
}
