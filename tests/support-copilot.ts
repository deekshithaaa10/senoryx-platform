// Plays the AI company for the Copilot tests. A test says what the model answers, so it tries the app's own rules and not
// the model. Whatever is sent to a model is kept, so a test can read it.
import { is, withTenant, type Client } from './support.ts';

const { providers } = await import('../services/intelligent/providers.ts');
const good = { ...providers };

export interface Answer { tool: string; args?: Record<string, unknown>; continues?: boolean; also?: Answer[]; left_out?: string[]; about?: string }
export const sent: { task: string; text: string }[] = [];
let next: Answer | undefined, writer: ((n: number) => string | Promise<string>) | undefined, written = 0;
/** What the writing model answers: a function of how many times it was asked since this was set. */
export const writes = (f?: typeof writer) => { writer = f; written = 0; };

for (const k of Object.keys(good) as (keyof typeof good)[]) providers[k] = {
  ...good[k],
  complete: async (c) => {
    sent.push({ task: c.taskType, text: `${c.system}\n${c.user}` });
    if (c.taskType === 'copilot' && next) { const text = JSON.stringify({ args: {}, ...next }); next = undefined; return { text, inputTokens: 100, outputTokens: 20 }; }
    if (c.taskType === 'copilot_text' && writer) return { text: await writer(++written), inputTokens: 100, outputTokens: 50 };
    return good[k].complete(c);
  },
};

/** One chat: every message goes into the same session. The model gives `answer` for it. */
export function chat(c: Client) {
  let session_id: string | undefined;
  return async (message: string, answer?: Answer, status = 200) => {
    next = answer;
    const r = is(await c.post('/copilot/execute', { message, session_id }), status);
    next = undefined;
    session_id = r.session_id ?? session_id;
    return r;
  };
}
/** One message in a chat of its own. */
export const ask = (c: Client, message: string, answer?: Answer, status = 200) => chat(c)(message, answer, status);

export const names = (r: any): string[] => (r.items ?? []).map((x: any) => x.title);
/** The people in an answer, in the order of the alphabet. */
export const people = (r: any) => names(r).map((n) => n.split(' ')[0]).sort();
export const all = (r: any) => JSON.stringify([r.text, r.items ?? []]);

const row = async (tenant: string, sql: string, p: unknown[]): Promise<any> => (await withTenant(tenant, (tx) => tx.one(sql, p)))!;
export const DAY = 86_400_000;
/** A day in India, so many days from now, as YYYY-MM-DD. */
export const day = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
/** A time in India on that day. */
export const at = (days: number, time: string) => new Date(`${day(days)}T${time}:00+05:30`);

export const addJob = async (tenant: string, f: Record<string, unknown>): Promise<any> => {
  const all = { jd_raw_text: 'Work with a small team on software for hiring.', status: 'open', ...f }, keys = Object.keys(all);
  return row(tenant, `INSERT INTO jobs (tenant_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`, [tenant, ...Object.values(all)]);
};
export const addRound = (tenant: string, job: string, title: string, passing: number | null = 70, order = 1) => row(tenant,
  `INSERT INTO job_rounds (tenant_id, job_id, round_order, title, interview_mode, duration_minutes, kit_status, interviewer_pool, passing_score) VALUES ($1,$2,$3,$4,'human_video',60,'approved','either',$5) RETURNING *`, [tenant, job, order, title, passing]);
let n = 0;
/** A candidate, with an application for each job and stage given. */
export async function addPerson(tenant: string, full_name: string, f: { skills?: string[]; city?: string | null; years?: number | null; phone?: string | null; about?: string; on?: [job: string, stage: string][] } = {}) {
  const p = await row(tenant,
    `INSERT INTO candidates (tenant_id, full_name, email, phone_e164, current_location, total_experience_yrs, resume_summary, parsed_profile_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [tenant, full_name, `everyday${++n}@mail.example`, f.phone ?? null, f.city ?? null, f.years ?? null, f.about ?? null, JSON.stringify({ skills: f.skills ?? [] })]);
  const apps: string[] = [];
  for (const [job, stage] of f.on ?? []) apps.push((await row(tenant, `INSERT INTO applications (tenant_id, job_id, candidate_id, stage, ai_match_score) VALUES ($1,$2,$3,$4,80) RETURNING id`, [tenant, job, p.id, stage])).id);
  return { ...p, apps };
}
/** An interview of an hour for an application. */
export const addInterview = (tenant: string, application: string, interviewer: string, start: Date, f: { status?: string; round?: string } = {}) => row(tenant,
  `INSERT INTO interviews (tenant_id, application_id, job_id, candidate_id, round_id, interviewer_user_id, interview_mode, status, scheduled_start_at, scheduled_end_at, actual_ended_at)
   SELECT tenant_id, id, job_id, candidate_id, $2, $3, 'human_video', $4, $5::timestamptz, $5::timestamptz + INTERVAL '1 hour', CASE WHEN $4 = 'completed' THEN $5::timestamptz + INTERVAL '1 hour' END FROM applications WHERE id = $1 RETURNING *`,
  [application, f.round ?? null, interviewer, f.status ?? 'scheduled', start]);
export const addReport = (tenant: string, interview: string, score: number, recommendation: string, strengths = 'Clear and careful answers.', gaps: string | null = null) => row(tenant,
  `INSERT INTO scorecards (tenant_id, interview_id, application_id, job_id, candidate_id, reviewer_user_id, overall_score, recommendation, strengths, areas_to_develop, submitted_at)
   SELECT tenant_id, id, application_id, job_id, candidate_id, interviewer_user_id, $2, $3, $4, $5, scheduled_end_at + INTERVAL '2 hours' FROM interviews WHERE id = $1 RETURNING *`, [interview, score, recommendation, strengths, gaps]);
export const addTask = (tenant: string, title: string, due: Date, owner: string | null = null) => row(tenant,
  `INSERT INTO work_queue_tasks (tenant_id, queue_team, category, title, due_at, status, claimed_by_user_id, claimed_at) VALUES ($1,'recruiter','system_issue',$2,$3,$4,$5, CASE WHEN $5::uuid IS NULL THEN NULL ELSE NOW() END) RETURNING *`,
  [tenant, title, due, owner ? 'claimed' : 'open', owner]);

let orgs = 0;
/** A new company with an org admin, a recruiter and as many interviewers as names are given. */
export async function company(platform: Client, signIn: (email: string) => Promise<Client>, interviewers: string[] = ['Ira Panel']) {
  const domain = `everyday${++orgs}.example`;
  is(await platform.post('/organizations', { name: `Everyday ${orgs}`, admin_name: 'Asha Admin', admin_email: `admin@${domain}` }), 201);
  const admin = await signIn(`admin@${domain}`), tenant: string = is(await admin.get('/me'), 200).tenant_id;
  const member = async (full_name: string, email: string, role: string) => { is(await admin.post('/memberships', { full_name, email, role }), 201); return signIn(email); };
  const recruiter = await member('Rhea Recruiter', `rhea@${domain}`, 'recruiter'), panel: Client[] = [];
  for (const [i, name] of interviewers.entries()) panel.push(await member(name, `panel${i}@${domain}`, 'internal_interviewer'));
  const ids: Record<string, string> = Object.fromEntries(is(await admin.get('/team'), 200).map((t: any) => [t.full_name, t.id]));
  return { tenant, admin, recruiter, panel, ids, domain };
}
