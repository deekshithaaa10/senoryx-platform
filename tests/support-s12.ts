// Shared by the S12 tests. Each test makes its own organization (S12 section 10, test setup), so the sample data
// that start() loads never reaches the numbers. Rows are put in by SQL with explicit times in India time.
import { parseCsv } from '../packages/server-kit/files.ts';
import { Client, is, signIn, withSystem, withTenant } from './support.ts';

/** "2026-11-30", "23:30" → a time in India time that PostgreSQL reads as timestamptz. */
export const ist = (day: string, hhmm = '12:00') => `${day} ${hhmm}:00+05:30`;

export interface Org { tenant: string; admin: Client; recruiter: Client; interviewer: Client; interviewerId: string; name: string }

let orgs = 0;
/** A new organization made by the platform admin, with its org admin, a recruiter and an internal interviewer. */
export async function newOrg(platform: Client, interviewerName = 'Avery Test'): Promise<Org> {
  const n = ++orgs, domain = `s12-org${n}.example`, name = `S12 Org ${n}`;
  is(await platform.post('/organizations', { name, admin_name: 'Asha Admin', admin_email: `admin@${domain}` }), 201);
  const admin = await signIn(`admin@${domain}`);
  const tenant: string = is(await admin.get('/me'), 200).tenant_id;
  is(await admin.post('/memberships', { full_name: 'Rhea Recruiter', email: `recruiter@${domain}`, role: 'recruiter' }), 201);
  is(await admin.post('/memberships', { full_name: interviewerName, email: `panel@${domain}`, role: 'internal_interviewer' }), 201);
  const recruiter = await signIn(`recruiter@${domain}`), interviewer = await signIn(`panel@${domain}`);
  const interviewerId: string = is(await admin.get('/team'), 200).find((t: any) => t.full_name === interviewerName).id;
  return { tenant, admin, recruiter, interviewer, interviewerId, name };
}

const one = async (tenant: string, sql: string, args: unknown[]) => (await withTenant(tenant, (tx) => tx.one(sql, args)))!;

export const addJob = async (tenant: string, title: string): Promise<string> =>
  (await one(tenant, `INSERT INTO jobs (tenant_id, title, jd_raw_text, status) VALUES ($1, $2, 'Build reports for hiring teams.', 'open') RETURNING id`, [tenant, title])).id;

let people = 0;
/** A candidate added at `added`, with an application to `job` created at `applied` (when a job is given). */
export async function addPerson(tenant: string, o: { name?: string; added: string; job?: string; applied?: string; stage?: string }) {
  const n = ++people, name = o.name ?? `S12 Person ${n}`;
  const candidate: string = (await one(tenant, 'INSERT INTO candidates (tenant_id, full_name, email, created_at) VALUES ($1, $2, $3, $4::timestamptz) RETURNING id',
    [tenant, name, `s12-person${n}@mail.example`, o.added])).id;
  const application: string | undefined = o.job ? (await one(tenant,
    'INSERT INTO applications (tenant_id, job_id, candidate_id, stage, created_at) VALUES ($1, $2, $3, $4, $5::timestamptz) RETURNING id',
    [tenant, o.job, candidate, o.stage ?? 'applied', o.applied ?? o.added])).id : undefined;
  return { candidate, application: application!, name };
}

/** An interview for an application, an hour long, starting at `starts`. */
export const addInterview = async (tenant: string, application: string, interviewer: string, status: string, starts: string): Promise<string> => (await one(tenant,
  `INSERT INTO interviews (tenant_id, application_id, job_id, candidate_id, interviewer_user_id, interview_mode, status, scheduled_start_at, scheduled_end_at)
   SELECT tenant_id, id, job_id, candidate_id, $2, 'human_video', $3, $4::timestamptz, $4::timestamptz + INTERVAL '1 hour' FROM applications WHERE id = $1 RETURNING id`,
  [application, interviewer, status, starts])).id;

export const addScorecard = (tenant: string, interview: string, reviewer: string, submitted: string) => one(tenant,
  `INSERT INTO scorecards (tenant_id, interview_id, application_id, job_id, candidate_id, reviewer_user_id, overall_score, recommendation, strengths, submitted_at)
   SELECT tenant_id, id, application_id, job_id, candidate_id, $2, 80, 'advance', 'Clear and careful answers.', $3::timestamptz FROM interviews WHERE id = $1 RETURNING id`,
  [interview, reviewer, submitted]);

/** One usage record, as Akhil's router writes it. `inr` null means no price was known. */
export const addUsage = (tenant: string, kind: string, inr: number | null, at: string) => one(tenant,
  `INSERT INTO ai_provider_usage_logs (tenant_id, service_category, provider_name, usage_unit, quantity, estimated_cost_inr, recorded_at)
   VALUES ($1, $2, 'test', 'api_call', 1, $3, $4::timestamptz) RETURNING id`, [tenant, kind, inr, at]);

/** Every audit row of an organization, oldest first. */
export const audits = (tenant: string) => withSystem((tx) => tx.q('SELECT action, summary_text FROM entity_audit_logs WHERE tenant_id = $1 ORDER BY created_at, id', [tenant]));

/** A CSV download read into rows, without its header row. */
export const rows = (text: string) => parseCsv(text).slice(1);
