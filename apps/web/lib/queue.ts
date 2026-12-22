// Where a task in the Work Queue leads (spec S5, EC-14). An interview opens only for the hiring team and its own interviewer.
const HIRING = ['org_admin', 'recruiter'];

export function taskLink(t: { interview_id?: string | null; interviewer_user_id?: string | null; candidate_id?: string | null; job_id?: string | null }, me: { id: string; role: string }): [string, string] | null {
  const hiring = HIRING.includes(me.role);
  if (t.interview_id) return hiring || t.interviewer_user_id === me.id ? [`/interviews/${t.interview_id}`, 'Open interview'] : null;
  if (!hiring) return null;
  return t.candidate_id ? [`/candidates/${t.candidate_id}`, 'Open candidate'] : t.job_id ? [`/jobs/${t.job_id}`, 'Open job'] : null;
}
