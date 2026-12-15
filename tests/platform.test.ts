// Runs the real services against a real Postgres (in memory). Nothing is mocked except the outside providers.
process.env.DB_IN_MEMORY = '1';
process.env.DATA_DIR = '.data/test';
process.env.PROVIDER_WEBHOOK_SECRET = 'test-only';
delete process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

const { app } = await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem, withTenant } = await import('../packages/server-kit/db.ts');
const { seed } = await import('../services/gateway/seed.ts');
const { relayOutbox, retention, runJobs, sweep } = await import('../services/workers/index.ts');

interface Res { status: number; body: any; headers: Headers }
class Client {
  cookie = '';
  constructor(readonly headers: Record<string, string> = {}) {}
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const form = body instanceof FormData;
    const res = await app.request(`/v1${path}`, {
      method, body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...this.headers, ...headers },
    });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}, h?: Record<string, string>) => this.call('POST', p, b, h);
  patch = (p: string, b: unknown) => this.call('PATCH', p, b);
  put = (p: string, b: unknown) => this.call('PUT', p, b);
  del = (p: string) => this.call('DELETE', p);
}
async function signIn(email: string) {
  const c = new Client();
  const { body } = await c.post('/auth/otp/send', { email });
  assert.equal((await c.post('/auth/otp/verify', { email, code: body.devCode })).status, 200);
  return c;
}
const is = (r: Res, status: number, code?: string) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  if (code) assert.equal(r.body.error.code, code);
};
const drain = async () => { for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); } };
const soon = (days: number, hour = 10) => { const d = new Date(Date.now() + days * 86_400_000); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); };

let admin: Client, recruiter: Client, recruiter2: Client, avery: Client, nikhil: Client, other: Client, platform: Client;
let ids: Record<string, string>, north: string;

before(async () => {
  await migrate();
  await seed({ demo: true });
  [admin, recruiter, recruiter2, avery, nikhil, other, platform] = await Promise.all(
    ['isha@northstar.example', 'jordan@northstar.example', 'priya@northstar.example', 'avery@northstar.example', 'nikhil@northstar.example', 'farah@meridian.example', 'morgan@platform.example'].map(signIn));
  north = (await admin.get('/me')).body.tenant_id;
  await withTenant(north, (tx) => tx.q(`UPDATE tenant_settings SET feature_flags_json = '{"ai_interviews": true}' WHERE tenant_id = $1`, [north])); // jobBody has an AI round
  ids = Object.fromEntries((await admin.get('/team')).body.map((t: any) => [t.full_name.split(' ')[0], t.id]));
});
after(closeDb);

const jobBody = { title: 'Backend Engineer', jd_raw_text: 'Build services with Node.js and PostgreSQL on AWS.', must_have_skills: ['nodejs', 'Postgres'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 60 }, { title: 'AI screening', interview_mode: 'ai_voice', duration_minutes: 20 }] };
let n = 0;
/** A job with an approved round and one applicant, ready to schedule. */
async function ready(email = `person${++n}@mail.example`) {
  const job = (await recruiter.post('/jobs', jobBody)).body;
  const round = (await recruiter.get(`/jobs/${job.id}`)).body.rounds[0];
  await recruiter.post(`/rounds/${round.id}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' });
  is(await recruiter.patch(`/rounds/${round.id}`, { kit_status: 'approved' }), 200);
  const cand = (await recruiter.post('/candidates', { full_name: `Person ${n}`, email, job_id: job.id, resume_summary: '5 years with Node.js and PostgreSQL' })).body;
  const app = (await recruiter.get(`/candidates/${cand.id}`)).body.applications[0];
  return { job, round, cand, app };
}
async function inviteToken(email: string) {
  await drain();
  const m = await withTenant(north, (tx) => tx.one(`SELECT body FROM local_messages WHERE recipient = $1 AND channel = 'email' ORDER BY created_at DESC LIMIT 1`, [email]));
  return m!.body.match(/\/i\/([\w-]+)/)[1] as string;
}

test('sign-in: wrong codes are counted, the sixth try is blocked, codes are never stored readable', async () => {
  const c = new Client(), email = 'dev@meridian.example';
  const { devCode } = (await c.post('/auth/otp/send', { email })).body;
  const wrong = devCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) is(await c.post('/auth/otp/verify', { email, code: wrong }), 400, 'INC_AUTH_003');
  is(await c.post('/auth/otp/verify', { email, code: devCode }), 429, 'INC_AUTH_004');
  const row = await withSystem((tx) => tx.one('SELECT code_hash FROM otp_verifications WHERE target_email = $1', [email]));
  assert.ok(!row!.code_hash.includes(devCode));
  // An expired code fails, and a used code cannot be used again.
  const again = (await c.post('/auth/otp/send', { email })).body.devCode;
  await withSystem((tx) => tx.q(`UPDATE otp_verifications SET expires_at = NOW() - INTERVAL '1 second' WHERE target_email = $1 AND attempts = 0`, [email]));
  is(await c.post('/auth/otp/verify', { email, code: again }), 400, 'INC_AUTH_003');
  const good = (await c.post('/auth/otp/send', { email })).body.devCode;
  is(await c.post('/auth/otp/verify', { email, code: good }), 200);
  is(await new Client().post('/auth/otp/verify', { email, code: good }), 400);
  // An unknown email gets the same answer as a known one, and no code.
  const unknown = await c.post('/auth/otp/send', { email: 'nobody@nowhere.example' });
  assert.equal(unknown.status, 200); assert.equal(unknown.body.devCode, undefined);
});

test('requests without a valid session, or from another website, are refused', async () => {
  is(await new Client().get('/jobs'), 401, 'INC_AUTH_001');
  is(await new Client({ authorization: 'Bearer nonsense' }).get('/jobs'), 401, 'INC_AUTH_001');
  is(await recruiter.post('/jobs', jobBody, { origin: 'https://evil.example' }), 403);
  const r = await app.request('/v1/auth/switch', { method: 'POST', headers: { cookie: recruiter.cookie, 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 400);
});

test('one organization can never see or change another one\'s data', async () => {
  const { job, cand, round } = await ready();
  for (const p of [`/jobs/${job.id}`, `/candidates/${cand.id}`, `/jobs/${job.id}/scoreboard`]) is(await other.get(p), 404);
  is(await other.patch(`/jobs/${job.id}`, { title: 'Taken over' }), 404);
  is(await other.patch(`/rounds/${round.id}`, { title: 'Taken over' }), 404);
  assert.ok(!(await other.get('/candidates')).body.some((c: any) => c.id === cand.id));
  assert.deepEqual((await other.get(`/timeline/job/${job.id}`)).body, []);
  // The database itself refuses, even if the code forgets to filter.
  const meridian = (await other.get('/me')).body.tenant_id;
  const leaks = await withTenant(meridian, async (tx) => {
    const tables = (await tx.q(`SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relrowsecurity`)).map((r) => r.t);
    assert.ok(tables.length > 45, `${tables.length} protected tables`);
    const bad = [];
    for (const t of tables) if ((await tx.one(`SELECT COUNT(*)::int AS n FROM ${t} WHERE tenant_id = $1`, [north]))!.n) bad.push(t);
    return bad;
  });
  assert.deepEqual(leaks, []);
  await assert.rejects(withTenant(meridian, (tx) => tx.q(`INSERT INTO jobs (tenant_id, title, jd_raw_text) VALUES ($1,'x','y')`, [north])), /row-level security/);
});

test('each role can do only its own work', async () => {
  is(await recruiter.post('/organizations', { name: 'New Co', admin_name: 'A B', admin_email: 'a@new.example' }), 403, 'INC_AUTH_002');
  is(await admin.get('/organizations'), 403);
  is(await recruiter.post('/memberships', { full_name: 'X Y', email: 'x@y.example', role: 'org_admin' }), 403);
  is(await avery.get('/candidates'), 403);
  is(await avery.get('/ats/keys'), 403);
  is(await platform.get('/jobs'), 400, 'INC_TENANT_001');
  const mine = (await nikhil.get('/interviews')).body;
  assert.ok(mine.length && mine.every((i: any) => i.interviewer_user_id === ids.Nikhil));
  const averys = (await avery.get('/interviews')).body[0];
  is(await nikhil.get(`/interviews/${averys.id}`), 404);
});

test('platform admin creates an organization, suspends it, and its people are locked out', async () => {
  const r = await platform.post('/organizations', { name: 'Orbit Labs', admin_name: 'Ria Sen', admin_email: 'ria@orbit.example' });
  is(r, 201);
  const ria = await signIn('ria@orbit.example');
  assert.equal((await ria.get('/me')).body.role, 'org_admin');
  assert.deepEqual((await ria.get('/jobs')).body, []);
  is(await platform.patch(`/organizations/${r.body.id}`, { status: 'suspended' }), 200);
  is(await ria.get('/jobs'), 403, 'INC_TENANT_002');
});

test('removing a teammate ends their session at once, and the last admin cannot be removed', async () => {
  const m = (await admin.post('/memberships', { full_name: 'Temp Person', email: 'temp@northstar.example', role: 'recruiter' })).body;
  const temp = await signIn('temp@northstar.example');
  is(await temp.get('/jobs'), 200);
  is(await admin.patch(`/memberships/${m.id}`, { status: 'revoked' }), 200);
  is(await temp.get('/jobs'), 401);
  const self = (await admin.get('/memberships')).body.find((x: any) => x.full_name === 'Isha Rao');
  is(await admin.patch(`/memberships/${self.id}`, { role: 'recruiter' }), 409);
});

test('job descriptions are read from text and files, and bad files are refused', async () => {
  const p = (await recruiter.post('/jobs/parse-jd', { text: 'Senior Backend Engineer\nHyderabad, hybrid. 5 - 8 years. 20-30 LPA.\nMust have: nodejs, Postgres, AWS.\nNice to have: k8s, Docker' })).body;
  assert.equal(p.title, 'Senior Backend Engineer');
  assert.deepEqual([p.experience_min_yrs, p.experience_max_yrs, p.location, p.work_mode, p.ctc_min_inr], [5, 8, 'Hyderabad', 'hybrid', 2000000]);
  assert.deepEqual(p.must_have_skills.sort(), ['AWS', 'Node.js', 'PostgreSQL']);
  assert.deepEqual(p.nice_to_have_skills.sort(), ['Docker', 'Kubernetes']);
  const file = (name: string, data: string | Uint8Array) => { const f = new FormData(); f.append('file', new File([data as any], name)); return f; };
  is(await recruiter.call('POST', '/jobs/parse-jd', file('jd.txt', 'We need a React developer with 3 years of experience.')), 200);
  is(await recruiter.call('POST', '/jobs/parse-jd', file('jd.exe', 'MZ')), 400, 'INC_JOB_002');
  is(await recruiter.call('POST', '/jobs/parse-jd', file('fake.pdf', 'not really a pdf')), 400, 'INC_JOB_002');
  is(await recruiter.call('POST', '/jobs/parse-jd', file('big.txt', 'a'.repeat(10 * 1024 * 1024 + 1))), 400, 'INC_JOB_002');
});

test('questions are copies, and approved or used rounds are frozen', async () => {
  const { job, round, app } = await ready();
  const ai = (await recruiter.get(`/jobs/${job.id}`)).body.rounds[1];
  const q = (await recruiter.post('/question-bank', { question_text: 'Original wording?', sample_answer: 'Something good.', skill_tags: ['Node.js'] })).body;
  is(await recruiter.post(`/rounds/${ai.id}/questions`, { bank_ids: [q.id] }), 201);
  is(await recruiter.patch(`/question-bank/${q.id}`, { question_text: 'Changed wording?' }), 200);
  assert.equal((await recruiter.get(`/jobs/${job.id}`)).body.rounds[1].questions[0].question_text, 'Original wording?');
  is(await recruiter.post(`/rounds/${round.id}/questions`, { question_text: 'One more question?' }), 409, 'INC_JOB_003');
  is(await recruiter.put(`/jobs/${job.id}/rounds/order`, { ids: [ai.id, round.id] }), 200);
  is(await recruiter.post('/interviews', { application_id: app.id, round_id: ai.id, interviewer_user_id: ids.Avery, starts_at: soon(40) }), 409);
  is(await recruiter.post('/interviews', { application_id: app.id, round_id: round.id, interviewer_user_id: ids.Avery, starts_at: soon(40) }), 201);
  is(await recruiter.put(`/jobs/${job.id}/rounds/order`, { ids: [round.id, ai.id] }), 409, 'INC_JOB_004');
  is(await recruiter.del(`/rounds/${round.id}`), 409, 'INC_JOB_006');
  is(await recruiter.del(`/rounds/${ai.id}`), 200);
  // Platform questions are shared, and no customer can edit them.
  const shared = (await recruiter.get('/question-bank')).body.find((x: any) => !x.tenant_id);
  is(await recruiter.patch(`/question-bank/${shared.id}`, { question_text: 'Vandalised?' }), 404);
});

test('two people editing the same job: the second is told to reload', async () => {
  const { job } = await ready();
  is(await recruiter.patch(`/jobs/${job.id}`, { title: 'First edit', version: job.version }), 200);
  is(await recruiter2.patch(`/jobs/${job.id}`, { title: 'Second edit', version: job.version }), 409, 'INC_JOB_008');
});

test('duplicate candidates are refused by email and by phone', async () => {
  is(await recruiter.post('/candidates', { full_name: 'Dup One', email: 'dup@mail.example', phone_e164: '+91 98000 11111' }), 201);
  is(await recruiter.post('/candidates', { full_name: 'Dup Two', email: 'DUP@mail.example' }), 409, 'INC_CAND_001');
  is(await recruiter.post('/candidates', { full_name: 'Dup Three', email: 'other@mail.example', phone_e164: '+919800011111' }), 409, 'INC_CAND_001');
  is(await other.post('/candidates', { full_name: 'Dup One', email: 'dup@mail.example' }), 201); // a different organization may know the same person
});

test('importing 50 rows: 40 new, 8 already known, 2 skipped', async () => {
  const { job } = await ready();
  for (let i = 0; i < 8; i++) await recruiter.post('/candidates', { full_name: `Known ${i}`, email: `known${i}@mail.example` });
  const rows = ['Email,Full Name,Mobile,Experience', ...Array.from({ length: 40 }, (_, i) => `new${i}@mail.example,"Person, ${i}",,${i % 10}`), ...Array.from({ length: 8 }, (_, i) => `known${i}@mail.example,Known ${i},,`), 'new0@mail.example,Again,,', 'not-an-email,Broken,,'];
  const r = (await recruiter.post('/candidates/import-csv', { text: rows.join('\r\n'), job_id: job.id })).body;
  const outcome = (o: string) => r.rows.filter((x: any) => x.outcome === o).length;
  assert.deepEqual([r.created_count, r.reused_count, r.skipped_count, outcome('duplicate_skipped'), outcome('invalid_row')], [40, 8, 2, 1, 1]);
  assert.equal((await recruiter.get(`/candidates/${r.rows[0].candidate_id}`)).body.full_name, 'Person, 0');
  assert.equal((await recruiter.get(`/applications?job_id=${job.id}`)).body.length, 49);
  const twice = (await recruiter.post('/candidates/import-csv', { text: rows.join('\n'), job_id: job.id })).body;
  assert.equal(twice.created_count + twice.reused_count, 0);
});

test('scheduling: overlaps are refused, repeats do not double-book, back-to-back is fine', async () => {
  const a = await ready(), b = await ready();
  const start = soon(50, 5), hourLater = new Date(Date.parse(start) + 3600_000).toISOString(), halfHour = new Date(Date.parse(start) + 1800_000).toISOString();
  const book = (x: any, who: string, at: string, key?: string) => recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: who, starts_at: at }, key ? { 'idempotency-key': key } : {});
  const first = await book(a, ids.Avery, start, 'key-1');
  is(first, 201);
  const repeat = await book(a, ids.Avery, start, 'key-1');
  is(repeat, 200); assert.equal(repeat.body.id, first.body.id);
  is(await book(b, ids.Avery, halfHour), 409, 'INC_SCHED_001');
  is(await book(a, ids.Nikhil, halfHour), 409, 'INC_SCHED_002');
  is(await book(b, ids.Avery, hourLater), 201);
  is(await book(b, ids.Avery, '2020-01-01T10:00:00Z'), 400, 'INC_SCHED_003');
  // Two requests at the same moment for the same interviewer: exactly one wins.
  const c = await ready(), d = await ready(), t = soon(51, 5);
  const both = await Promise.all([book(c, ids.Nikhil, t), book(d, ids.Nikhil, t)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await recruiter.get(`/candidates/${a.cand.id}`)).body.applications[0].stage, 'interview');
});

test('the monthly interview limit is enforced', async () => {
  const org = (await platform.get('/organizations')).body.find((o: any) => o.id === north);
  const x = await ready();
  await platform.patch(`/organizations/${north}`, { monthly_quota: 1 });
  is(await recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Avery, starts_at: soon(60) }), 402, 'INC_TENANT_003');
  await platform.patch(`/organizations/${north}`, { monthly_quota: org.monthly_quota });
});

test('work queue: one winner per claim, and only the owner can act', async () => {
  const t = (await recruiter.post('/work-queue', { title: 'Call the candidate back' })).body;
  const race = await Promise.all([recruiter.post(`/work-queue/${t.id}/claim`), recruiter2.post(`/work-queue/${t.id}/claim`)]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  assert.equal(race.find((r) => r.status === 409)!.body.error.code, 'INC_QUEUE_001');
  const [owner, not] = race[0].status === 200 ? [recruiter, recruiter2] : [recruiter2, recruiter];
  const notId = not === recruiter ? ids.Jordan : ids.Priya;
  for (const act of ['release', 'complete']) is(await not.post(`/work-queue/${t.id}/${act}`), 403, 'INC_QUEUE_003');
  is(await owner.post(`/work-queue/${t.id}/handoff`, { to_user_id: notId, note: 'Yours now please' }), 200);
  is(await owner.post(`/work-queue/${t.id}/complete`), 403, 'INC_QUEUE_003');
  is(await not.post(`/work-queue/${t.id}/complete`, { note: 'Done' }), 200);
  const line = (await recruiter.get(`/timeline/work_queue/${t.id}`)).body.map((l: any) => l.action);
  assert.deepEqual(line, ['completed', 'handed_off', 'claimed', 'created']);
  assert.ok((await not.get('/alerts')).body.rows.some((a: any) => a.title.includes('handed you a task')));
});

test('a full interview: invitation, code, consent, room, feedback, ranking, decision', async () => {
  const x = await ready('full.journey@mail.example');
  const iv = (await recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Nikhil, starts_at: new Date(Date.now() + 5 * 60_000).toISOString() })).body;
  const token = await inviteToken('full.journey@mail.example');
  const guest = new Client();
  assert.equal((await guest.get(`/candidate-auth/${token}`)).body.email, 'f•••@mail.example');
  is(await guest.get('/candidate-auth/wrong-token'), 404);
  const { devCode } = (await guest.post(`/candidate-auth/${token}/send`)).body;
  is(await guest.post(`/candidate-auth/${token}/verify`, { code: devCode }), 200);
  const room = `/candidate/interviews/${iv.id}/room`, devices = { camera_ok: true, microphone_ok: true };
  is(await guest.post(`${room}/join`, devices), 412, 'INC_ROOM_001');
  const consent = (granted: boolean) => guest.post('/candidate/consent', { interview_id: iv.id, consents: ['recording_transcription', 'data_processing_dpdp', 'ai_face_anti_spoof'].map((type) => ({ type, granted })) });
  await consent(true); await consent(false);
  is(await guest.post(`${room}/join`, devices), 412, 'INC_ROOM_001'); // withdrawn consent counts
  await consent(true);
  assert.equal((await withTenant(north, (tx) => tx.one('SELECT COUNT(*)::int AS n FROM consent_records WHERE subject_id = $1', [x.cand.id])))!.n, 9);
  await assert.rejects(withTenant(north, (tx) => tx.q('UPDATE consent_records SET granted = TRUE')), /permission denied/);
  const g = await guest.post(`${room}/join`, devices);
  is(g, 200);

  const host = `/interviews/${iv.id}/room`;
  is(await avery.post(`${host}/join`, devices), 404); // not their interview
  const h = await nikhil.post(`${host}/join`, devices);
  is(h, 200);
  const gh = { 'x-room-session': g.body.session }, hh = { 'x-room-session': h.body.session };
  is(await nikhil.post(`${host}/signal`, { data: { hello: 1 } }, hh), 200);
  const poll = (await guest.call('GET', `${room}/poll?after=0`, undefined, gh)).body;
  assert.deepEqual([poll.signals, poll.other_present, poll.status], [[{ hello: 1 }], true, 'in_progress']);
  is(await guest.call('GET', `${room}/poll?after=0`, undefined, hh), 409); // someone else's session
  is(await guest.post(`${room}/whiteboard`, { add: [{ color: '#2a86f0', width: 3, points: [[0.1, 0.1], [0.5, 0.5]] }] }), 200);
  assert.equal((await nikhil.get(`${host}/whiteboard`)).body.strokes.length, 1);
  is(await nikhil.post(`/interviews/${iv.id}/bookmarks`, { note: 'Clear drawing of the flow', snapshot: true }), 201);
  is(await guest.post(`${room}/end`), 403, 'INC_ROOM_002');
  const score = { overall_score: 82, recommendation: 'advance', strengths: 'Explained indexes clearly and with examples.', ratings: [{ category: 'technical', rating_score: 90 }, { category: 'communication', rating_score: 70 }] };
  is(await nikhil.post(`/interviews/${iv.id}/scorecard`, score), 409); // not finished yet
  is(await nikhil.post(`${host}/end`), 200);
  is(await recruiter.post(`/interviews/${iv.id}/scorecard`, score), 403); // only the interviewer scores
  const s = await nikhil.post(`/interviews/${iv.id}/scorecard`, score);
  is(s, 201);
  const board = (await recruiter.get(`/jobs/${x.job.id}/scoreboard`)).body.entries;
  // technical 90 x45, behavioral falls back to overall 82 x25, communication 70 x15, no AI score: divided by 85
  assert.equal(board[0].weighted_total_score, Number(((90 * 45 + 82 * 25 + 70 * 15) / 85).toFixed(2)));
  assert.equal(board[0].rank_position, 1);
  assert.equal(board[0].final_verdict, null); // a person has to decide
  is(await recruiter.post(`/scorecards/${s.body.id}/decide`, { decision: 'advance' }), 200);
  assert.equal((await recruiter.get(`/jobs/${x.job.id}/scoreboard`)).body.entries[0].final_verdict, 'advance');
  is(await nikhil.post(`/interviews/${iv.id}/scorecard`, { ...score, overall_score: 10 }), 409);
  const rep = (await recruiter.get(`/scorecards/${s.body.id}`)).body;
  assert.equal(rep.bookmarks[0].board.length, 1);
  is(await guest.post(`/candidate/interviews/${iv.id}/feedback`, { experience_rating: 5 }), 201);
  const line = (await recruiter.get(`/timeline/candidate/${x.cand.id}`)).body;
  const acts = line.map((l: any) => l.action);
  for (const a of ['created', 'applied', 'scheduled', 'verified', 'consent_recorded', 'joined', 'completed', 'scorecard_submitted', 'decision']) assert.ok(acts.includes(a), a);
  assert.ok(line.every((l: any, i: number) => !i || l.created_at <= line[i - 1].created_at), 'newest first');
});

test('a candidate can ask for a new time, and an old link stops working after a move', async () => {
  const x = await ready('move.me@mail.example');
  const iv = (await recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Avery, starts_at: soon(70) })).body;
  const token = await inviteToken('move.me@mail.example');
  const guest = new Client();
  await guest.post(`/candidate-auth/${token}/verify`, { code: (await guest.post(`/candidate-auth/${token}/send`)).body.devCode });
  is(await guest.get('/jobs'), 401);
  is(await guest.post(`/candidate/interviews/${iv.id}/reschedule-request`, { reason: 'After 3 pm works better' }), 200);
  const task = (await recruiter.get('/work-queue')).body.find((t: any) => t.interview_id === iv.id);
  assert.equal(task.category, 'scheduling_conflict');
  is(await recruiter.post(`/interviews/${iv.id}/reschedule`, { starts_at: soon(71) }), 200);
  assert.ok(!(await recruiter.get('/work-queue')).body.some((t: any) => t.id === task.id), 'task closes itself');
  is(await guest.get(`/candidate-auth/${token}`), 404);
  assert.notEqual(await inviteToken('move.me@mail.example'), token);
});

test('messages are sent once, follow the rules, and a bounce opens a task', async () => {
  const x = await ready('will.bounce@mail.example');
  const iv = (await recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Avery, starts_at: soon(80) })).body;
  await drain(); await drain();
  const sent = await withTenant(north, (tx) => tx.q('SELECT * FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = \'candidate_invite\'', [iv.id]));
  assert.deepEqual(sent.map((d) => [d.channel, d.status]), [['email', 'bounced']]);
  assert.equal((await recruiter.get('/work-queue')).body.filter((t: any) => t.interview_id === iv.id && t.category === 'failed_invitation').length, 1);
  // The relay may see an event twice (a crash, for example). The message still goes out once.
  const y = await ready('once.only@mail.example');
  await recruiter.post('/notifications/send', { candidate_id: y.cand.id, channels: ['email'], subject: 'Hello', message: 'Just checking in' });
  await drain();
  await withSystem((tx) => tx.q(`UPDATE outbox_events SET published_at = NULL WHERE aggregate_id = $1`, [y.cand.id]));
  await drain();
  assert.equal((await withTenant(north, (tx) => tx.q(`SELECT 1 FROM local_messages WHERE recipient = 'once.only@mail.example'`))).length, 1);
  const kept = await withSystem((tx) => tx.one(`SELECT COUNT(*)::int AS n FROM outbox_events WHERE event_name = 'comms.message_requested' AND published_at IS NOT NULL AND payload_json ? 'body'`));
  assert.equal(kept!.n, 0, 'private links are not kept in the outbox');
  // Provider callbacks need the shared secret.
  is(await new Client().post('/webhooks/twilio', { MessageSid: 'x', MessageStatus: 'failed' }), 401);
  // Turning email off stops the email.
  const rule = (await admin.get('/notification-rules')).body.find((r: any) => r.trigger_event === 'candidate_invite');
  is(await recruiter.put(`/notification-rules/${rule.id}`, { ...rule }), 403);
  is(await admin.put(`/notification-rules/${rule.id}`, { ...rule, email_enabled: false }), 200);
  const z = await ready('quiet@mail.example');
  const iv2 = (await recruiter.post('/interviews', { application_id: z.app.id, round_id: z.round.id, interviewer_user_id: ids.Avery, starts_at: soon(81) })).body;
  await drain();
  assert.equal((await withTenant(north, (tx) => tx.q(`SELECT 1 FROM notification_deliveries WHERE entity_id = $1 AND recipient_address = 'quiet@mail.example'`, [iv2.id]))).length, 0);
  await admin.put(`/notification-rules/${rule.id}`, rule);
});

test('hour-before reminders go out once, and late feedback becomes one task', async () => {
  const x = await ready('remind.me@mail.example');
  const iv = (await recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Priya, starts_at: new Date(Date.now() + 40 * 60_000).toISOString() })).body;
  await sweep(); await sweep(); await drain();
  const got = await withTenant(north, (tx) => tx.q(`SELECT 1 FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = 'reminder_1h' AND recipient_address = 'remind.me@mail.example'`, [iv.id]));
  assert.equal(got.length, 1);
  await withTenant(north, (tx) => tx.q(`UPDATE interviews SET status = 'completed', actual_started_at = NOW() - INTERVAL '26 hours', actual_ended_at = NOW() - INTERVAL '25 hours' WHERE id = $1`, [iv.id]));
  await sweep(); await sweep();
  assert.equal((await recruiter.get('/work-queue')).body.filter((t: any) => t.interview_id === iv.id && t.category === 'overdue_feedback').length, 1);
});

test('API keys: shown once, stored hashed, limited to their permissions, can be turned off', async () => {
  const { job, round } = await ready();
  const k = (await admin.post('/ats/keys', { name: 'Test ATS', scopes: ['candidates:write', 'interviews:write'] })).body;
  assert.ok(k.key.startsWith('snx_'));
  const stored = JSON.stringify(await withTenant(north, (tx) => tx.q('SELECT * FROM ats_api_keys')));
  assert.ok(!stored.includes(k.key));
  const api = new Client({ 'x-api-key': k.key });
  const person = { full_name: 'Ats Person', email: 'ats@mail.example', external_id: 'A-1', job_id: job.id, resume_summary: 'Node.js, PostgreSQL, 4 years' };
  const a = await api.post('/ats/v1/candidates', person);
  is(a, 201);
  const b = await api.post('/ats/v1/candidates', person);
  is(b, 200); assert.equal(b.body.candidate_id, a.body.candidate_id);
  is(await api.post('/ats/v1/interviews/schedule', { application_id: a.body.application_id, round_id: round.id, interviewer_user_id: ids.Avery, starts_at: soon(90) }), 201);
  is(await api.get(`/ats/v1/interviews/${job.id}/report`), 403, 'INC_AUTH_002');
  is(await admin.del(`/ats/keys/${k.id}`), 200);
  is(await api.post('/ats/v1/candidates', person), 401, 'INC_AUTH_001');
});

test('webhooks are signed, retried four times, then given up with an alert', async () => {
  const got: { headers: any; body: string }[] = [];
  let status = 200;
  const server = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { got.push({ headers: req.headers, body: b }); res.statusCode = status; res.end('ok'); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as any).port}/hook`;
  for (const bad of ['http://example.com/x', 'https://10.0.0.5/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'not a url']) is(await admin.post('/ats/webhooks', { target_url: bad, subscribed_events: ['candidate.created'] }), 400);
  await drain(); // earlier events belong to before this webhook existed
  const w = (await admin.post('/ats/webhooks', { target_url: url, subscribed_events: ['candidate.created'] })).body;
  await recruiter.post('/candidates', { full_name: 'Hook Person', email: 'hook@mail.example' });
  await drain();
  assert.equal(got.length, 1);
  const h = got[0].headers;
  assert.equal(h['x-innoclique-signature'], 'sha256=' + createHmac('sha256', w.signing_secret).update(`${h['x-innoclique-timestamp']}.${got[0].body}`).digest('hex'));
  assert.equal(JSON.parse(got[0].body).type, 'candidate.created');
  status = 500;
  await admin.post(`/ats/webhooks/${w.id}/test`);
  for (let i = 0; i < 8; i++) { await drain(); await withSystem((tx) => tx.q(`UPDATE background_jobs SET run_after = NOW() WHERE status = 'retrying'`)); }
  assert.equal(got.length, 1 + 5);
  const d = (await admin.get('/ats/webhooks')).body.deliveries[0];
  assert.deepEqual([d.status, d.attempt_count, d.http_status], ['dead_letter', 5, 500]);
  assert.ok((await admin.get('/alerts')).body.rows.some((a: any) => a.severity === 'critical' && a.title.includes('gave up')));
  status = 200;
  is(await admin.post(`/ats/webhook-deliveries/${d.id}/replay`), 202);
  await drain();
  assert.equal((await admin.get('/ats/webhooks')).body.deliveries[0].status, 'delivered');
  server.close();
});

test('erasing a candidate removes their details everywhere, including the activity history', async () => {
  const x = await ready('forget.me@mail.example');
  await recruiter.patch(`/candidates/${x.cand.id}`, { full_name: 'Zebulon Forgetme' });
  const f = new FormData(); f.append('file', new File(['Zebulon Forgetme. 5 years of Kafka.'], 'cv.txt'));
  is(await recruiter.call('POST', `/candidates/${x.cand.id}/documents`, f), 201);
  assert.ok((await recruiter.get(`/candidates/${x.cand.id}`)).body.skills.includes('Kafka'));
  await recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Avery, starts_at: soon(100) });
  await recruiter.post('/notifications/send', { candidate_id: x.cand.id, channels: ['email'], subject: 'Hi', message: 'Hello there' });
  await drain();
  is(await recruiter.post(`/candidates/${x.cand.id}/erase`), 403);
  is(await admin.post(`/candidates/${x.cand.id}/erase`), 200);
  is(await recruiter.get(`/candidates/${x.cand.id}`), 410, 'INC_CAND_004');
  const left = await withSystem(async (tx) => {
    const tables = (await tx.q(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`)).map((r) => r.t), bad: string[] = [];
    for (const t of tables) if ((await tx.one(`SELECT COUNT(*)::int AS n FROM ${t} x WHERE x::text ILIKE '%Zebulon%' OR (x::text ILIKE '%forget.me@mail%' AND '${t}' <> 'otp_verifications')`))!.n) bad.push(t);
    return bad;
  });
  assert.deepEqual(left, []);
});

test('old files are deleted after the retention period', async () => {
  const x = await ready();
  const f = new FormData(); f.append('file', new File(['5 years of Redis experience'], 'cv.txt'));
  await recruiter.call('POST', `/candidates/${x.cand.id}/documents`, f);
  await retention();
  assert.equal((await recruiter.get(`/candidates/${x.cand.id}`)).body.documents.length, 1);
  await withTenant(north, (tx) => tx.q(`UPDATE candidate_documents SET expires_at = NOW() - INTERVAL '1 day' WHERE candidate_id = $1`, [x.cand.id]));
  await retention();
  assert.equal((await recruiter.get(`/candidates/${x.cand.id}`)).body.documents.length, 0);
});

test('billing: coupon, 18% GST, and the plan starts only after payment is confirmed', async () => {
  is(await platform.post('/platform/coupons', { code: 'WELCOME10', discount_type: 'percent', discount_value: 10 }), 201);
  const b = (await admin.get('/billing')).body, big = b.plans.find((p: any) => p.code === 'enterprise');
  is(await recruiter.get('/billing'), 403);
  is(await admin.post('/billing/request-plan', { plan_id: big.id, coupon: 'NOPE' }), 400);
  const inv = (await admin.post('/billing/request-plan', { plan_id: big.id, coupon: 'welcome10' })).body;
  assert.deepEqual([inv.discount_inr, inv.gst_inr, inv.total_inr], [14999.9, 24299.84, 159298.94]);
  assert.equal((await admin.get('/billing')).body.subscription.code, 'growth');
  is(await platform.post(`/platform/invoices/${inv.id}/mark-paid`), 200);
  is(await platform.post(`/platform/invoices/${inv.id}/mark-paid`), 409);
  const now = (await admin.get('/billing')).body;
  assert.equal(now.subscription.code, 'enterprise');
  assert.equal(now.credits, b.credits + big.included_credits);
});

test('external experts: bank details are encrypted, approval is needed, interviews create payouts', async () => {
  const zoya = await signIn('zoya@experts.example');
  is(await zoya.post('/experts/me/submit'), 409);
  const x = await ready();
  const book = () => recruiter.post('/interviews', { application_id: x.app.id, round_id: x.round.id, interviewer_user_id: ids.Zoya, starts_at: soon(110) });
  is(await book(), 409);
  is(await zoya.put('/experts/me/profile', { headline: 'Platform engineer', years_experience: 10, primary_skills: ['AWS'] }), 200);
  is(await zoya.put('/experts/me/bank', { account_number: '12', ifsc_code: 'X', pan: 'Y' }), 400);
  is(await zoya.put('/experts/me/bank', { account_number: '000111222333', ifsc_code: 'TEST0000001', pan: 'AAAAA0000A' }), 200);
  const raw = JSON.stringify(await withSystem((tx) => tx.q('SELECT * FROM expert_profiles')));
  assert.ok(!raw.includes('000111222333') && !raw.includes('AAAAA0000A'));
  for (const t of ['pan', 'bank_proof']) { const f = new FormData(); f.append('file', new File(['%PDF-1.4 test'], 'doc.pdf')); is(await zoya.call('POST', `/experts/me/documents?type=${t}`, f), 201); }
  is(await zoya.post('/experts/me/submit'), 200);
  const e = (await platform.get('/platform/experts')).body.experts.find((x: any) => x.full_name === 'Zoya Khan');
  assert.equal(e.approval_status, 'in_review');
  is(await platform.patch(`/platform/experts/${e.id}`, { approval_status: 'approved' }), 200);
  is(await book(), 201);
  const alex = await signIn('alex@experts.example');
  const iv = (await alex.get('/interviews?view=upcoming')).body[0];
  is(await alex.post(`/interviews/${iv.id}/room/join`, { camera_ok: false, microphone_ok: false }), 200);
  is(await alex.post(`/interviews/${iv.id}/room/end`), 200);
  is(await alex.post(`/interviews/${iv.id}/scorecard`, { overall_score: 80, recommendation: 'advance', strengths: 'Solid system design thinking.' }), 201);
  const p = (await alex.get('/experts/me/payouts')).body.rows[0];
  assert.deepEqual([p.amount_inr, p.tds_inr, p.net_payable_inr, p.status], [2400, 240, 2160, 'processing']);
});

test('exports cannot run formulas, and every list and report page loads', async () => {
  await recruiter.post('/candidates', { full_name: '=HYPERLINK("http://evil")', email: 'formula@mail.example' });
  const out = (await recruiter.get('/reports/export?type=candidates')).body as string;
  assert.ok(out.includes(`"'=HYPERLINK`));
  for (const p of ['/overview', '/reports/summary?days=90', '/scorecards', '/reports/export?type=scorecards', '/reports/export?type=funnel', '/reports/export?type=interviewers', '/activity', '/search?q=an', '/notification-deliveries', '/dev/messages', '/interviews?view=feedback', `/interviews/slots?interviewer_id=${ids.Avery}&date=${soon(7).slice(0, 10)}&minutes=60`]) is(await recruiter.get(p), 200);
  for (const p of ['/platform/overview', '/platform/billing', '/platform/experts', '/organizations']) is(await platform.get(p), 200);
  is(await admin.get('/activity/export'), 200);
  is(await recruiter.get('/jobs/not-an-id'), 400, 'INC_SYS_001');
  is(await recruiter.get('/nothing-here'), 404);
});
