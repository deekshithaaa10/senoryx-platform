// Spec S5, AC-20, AC-23, AC-24 and AC-26: cases that the check of the fixes added on 22 December 2026. The worker and the
// addresses are the real ones, on a "real server". Only the network itself is replaced here.
Object.assign(process.env, {
  APP_ENV: 'staging', APP_SECRET: 'test-only-secret', DB_IN_MEMORY: '1', DATA_DIR: '.data/test-s5-review-edges', WEB_ORIGIN: 'https://hire.example', INTERNAL_API_TOKEN: 'internal-test-only',
  AWS_REGION: 'ap-south-1', AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', EMAIL_FROM: 'Senoryx <no-reply@hire.example>', SES_CONFIGURATION_SET: 'reports',
  TWILIO_ACCOUNT_SID: 'AC-test', TWILIO_AUTH_TOKEN: 'twilio-test-only', TWILIO_SMS_FROM: 'MG-test',
});
for (const k of ['DATABASE_URL', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION']) delete process.env[k];

import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { twilioReport } from './signed-reports.ts';

type Text = Record<string, string>;
const emails: { to: string; body: string }[] = [], texts: Text[] = [];
let ses: Error | null = null, twilio: ((m: Text) => Response | Promise<Response>) | null = null;
mock.method(SESv2Client.prototype, 'send', async (cmd: any) => {
  if (ses) throw ses;
  emails.push({ to: cmd.input.Destination.ToAddresses[0], body: cmd.input.Content.Simple.Body.Text.Data });
  return { MessageId: `ses-${emails.length}` };
});
const took = () => Response.json({ sid: `SM${texts.length}`, status: 'queued' }, { status: 201 }), busy = () => Response.json({ code: 20429 }, { status: 429 });
const silent = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
mock.method(globalThis, 'fetch', async (input: any, init: any = {}) => {
  const url = String(input?.url ?? input);
  if (!url.startsWith('https://api.twilio.com/')) throw new TypeError(`Unexpected call to ${url}`);
  const m = Object.fromEntries(new URLSearchParams(String(init.body)));
  texts.push(m);
  return (twilio ?? took)(m);
});

const { app } = await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem, withTenant } = await import('../packages/server-kit/db.ts');
const { emit } = await import('../packages/server-kit/records.ts');
const { seed } = await import('../services/gateway/seed.ts');
const { opsSweep } = await import('../services/intelligent/ops-agents-service.ts');
const { relayOutbox, runJobs } = await import('../services/workers/index.ts');

interface Res { status: number; body: any }
class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown): Promise<Res> {
    const res = await app.request(`/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}) } });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}) => this.call('POST', p, b);
}
function is(r: Res, status: number) { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; }
async function signIn(email: string) {
  const c = new Client();
  is(await c.post('/auth/otp/send', { email }), 200);
  is(await c.post('/auth/otp/verify', { email, code: emails.findLast((e) => e.to === email)!.body.match(/\b\d{6}\b/)![0] }), 200);
  return c;
}

let recruiter: Client, admin: Client, north: string, avery: string, nikhil: string, n = 0;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p));
/** Runs SQL as the database's owner: only for triggers that make a step of the worker fail. */
const asOwner = (...sql: string[]) => withSystem(async (tx) => { await tx.q('RESET ROLE'); for (const s of sql) await tx.q(s); });
const drain = async () => { for (let i = 0; i < 4; i++) { await relayOutbox(); await runJobs(); } };
const tryAgain = async () => { await everywhere(`UPDATE background_jobs SET run_after = NOW() WHERE status = 'retrying'`); await drain(); };
/** Five minutes after a worker took a job, another one finds it. */
const fiveMinutes = () => everywhere(`UPDATE background_jobs SET locked_at = NOW() - INTERVAL '6 minutes' WHERE status = 'running'`);
const person = async (name = `Texted Person${++n}`, phone = `+9197222${10000 + ++n}`) =>
  is(await recruiter.post('/candidates', { full_name: name, email: `${name.toLowerCase().replaceAll(' ', '.')}@mail.example`, phone_e164: phone, resume_summary: '5 years with Node.js' }), 201);
const text = async (to: any, message: string) => { is(await recruiter.post('/notifications/send', { candidate_id: to.id, channels: ['sms'], message }), 202); await drain(); };
const got = (message: string) => texts.filter((t) => t.Body === message).length;
const delivery = async (to: any) => (await everywhere('SELECT * FROM notification_deliveries WHERE entity_id = $1 ORDER BY created_at DESC LIMIT 1', [to.id]))[0];
const jobOf = async (d: any) => (await everywhere('SELECT * FROM background_jobs WHERE idempotency_key = $1', [`msg:${d.idempotency_key}`]))[0];
const passedOn = (d: any) => everywhere(`SELECT id FROM outbox_events WHERE event_name IN ('comms.sms_failed', 'comms.email_bounced') AND payload_json->>'delivery_id' = $1`, [d.id]);
const idIn = (m: Text) => m.StatusCallback.match(/delivery=([\w-]+)/)![1];

before(async () => {
  await migrate();
  await seed({ demo: true });
  await everywhere('UPDATE outbox_events SET published_at = NOW()'); // the sample messages are not part of these tests
  [recruiter, admin] = await Promise.all(['jordan@northstar.example', 'isha@northstar.example'].map(signIn));
  north = is(await admin.get('/me'), 200).tenant_id;
  const team = is(await admin.get('/team'), 200);
  [avery, nikhil] = ['Avery', 'Nikhil'].map((name) => team.find((t: any) => t.full_name.startsWith(name)).id);
  emails.length = texts.length = 0;
});
after(async () => { mock.restoreAll(); await closeDb(); });

test('S5.AC-20 a try that ended before the message was handed over is not the last one', async () => {
  const c = await person();
  // Right after the first try has begun, one table cannot be read. A sequence keeps counting when a transaction is undone.
  await asOwner('CREATE SEQUENCE test_tries', 'GRANT USAGE ON SEQUENCE test_tries TO PUBLIC',
    `CREATE FUNCTION test_table_away() RETURNS TRIGGER AS $$ BEGIN IF nextval('test_tries') = 1 THEN EXECUTE 'ALTER TABLE phone_permissions RENAME TO phone_permissions_away'; END IF; RETURN NULL; END $$ LANGUAGE plpgsql SECURITY DEFINER`,
    `CREATE TRIGGER test_table_away AFTER INSERT ON notification_deliveries FOR EACH ROW WHEN (NEW.entity_id = '${c.id}') EXECUTE FUNCTION test_table_away()`);
  await text(c, 'Not handed over at first');
  await asOwner('ALTER TABLE IF EXISTS phone_permissions_away RENAME TO phone_permissions');
  assert.equal(got('Not handed over at first'), 0);
  await tryAgain();
  await asOwner('DROP TRIGGER test_table_away ON notification_deliveries');
  const d = await delivery(c);
  assert.deepEqual([got('Not handed over at first'), d.status, (await passedOn(d)).length], [1, 'sent', 0]);
});

test('S5.AC-20 a message gets no more tries than it has', async () => {
  // The last try fails, and the worker stops before it gives the message up.
  const last = await person();
  twilio = busy; await text(last, 'Five tries');
  let d = await delivery(last);
  await everywhere('UPDATE background_jobs SET attempts = 4, run_after = NOW() WHERE idempotency_key = $1', [`msg:${d.idempotency_key}`]);
  const quiet = mock.method(console, 'error', (line: string) => { if (String(line).includes('job_failed')) throw new Error('the worker stopped'); });
  await assert.rejects(runJobs(), /the worker stopped/);
  quiet.mock.restore(); twilio = null;
  assert.equal(got('Five tries'), 2);
  await fiveMinutes(); await drain();
  d = await delivery(last);
  assert.deepEqual([got('Five tries'), d.status, (await jobOf(d)).status, (await passedOn(d)).length], [2, 'failed', 'dead_letter', 1]);

  // One worker is so slow that a second one gives the message up. The first one then hears that Twilio was busy.
  const slow = await person();
  twilio = async () => { twilio = null; await fiveMinutes(); await runJobs(); return busy(); };
  await text(slow, 'Two workers'); await tryAgain();
  d = await delivery(slow);
  assert.deepEqual([got('Two workers'), d.status, (await jobOf(d)).status, (await passedOn(d)).length], [1, 'failed', 'dead_letter', 1]);
});

test('S5.AC-20 a worker that was overtaken before it began sends nothing', async () => {
  const c = await person();
  is(await recruiter.post('/notifications/send', { candidate_id: c.id, channels: ['sms'], message: 'Overtaken' }), 202);
  await relayOutbox();
  // Right after this worker took the job, another one takes it over.
  await asOwner(`CREATE FUNCTION test_overtaken() RETURNS TRIGGER AS $$ BEGIN UPDATE background_jobs SET attempts = attempts + 1 WHERE id = NEW.id; RETURN NULL; END $$ LANGUAGE plpgsql SECURITY DEFINER`,
    `CREATE TRIGGER test_overtaken AFTER UPDATE ON background_jobs FOR EACH ROW WHEN (OLD.status = 'queued' AND NEW.status = 'running' AND NEW.payload_json->>'entity_id' = '${c.id}') EXECUTE FUNCTION test_overtaken()`);
  await runJobs();
  await asOwner('DROP TRIGGER test_overtaken ON background_jobs');
  const job = () => everywhere(`SELECT status, attempts FROM background_jobs WHERE payload_json->>'entity_id' = $1`, [c.id]);
  assert.deepEqual([got('Overtaken'), await job()], [0, [{ status: 'running', attempts: 2 }]], 'the job belongs to the other worker');
  await fiveMinutes(); await drain();
  assert.deepEqual([got('Overtaken'), (await job())[0].status], [1, 'completed']);
});

test('S5.AC-24 a message that cannot even be written down does not hold up the rest', async () => {
  const c = await person();
  const [bad] = await everywhere(`INSERT INTO background_jobs (tenant_id, job_type, payload_json, max_attempts) VALUES ($1, 'send_notification', jsonb_build_object('trigger', 'manual', 'channel', 'sms', 'entity_type', 'candidate', 'entity_id', $2::text, 'key', 'manual:nobody:sms', 'body', 'To nobody'), 1) RETURNING id`, [north, c.id]);
  await text(c, 'After it');
  assert.deepEqual([got('After it'), got('To nobody'), (await everywhere('SELECT status FROM background_jobs WHERE id = $1', [bad.id]))[0].status], [1, 0, 'dead_letter']);
});

test('S5.AC-24 a message that never got as far as its provider is passed on too', async () => {
  const c = await person();
  is(await recruiter.post('/notifications/send', { candidate_id: c.id, channels: ['sms'], message: 'Never handed over' }), 202);
  await relayOutbox();
  await everywhere(`UPDATE background_jobs SET attempts = 4 WHERE status = 'queued' AND payload_json->>'entity_id' = $1`, [c.id]);
  await asOwner('ALTER TABLE phone_permissions RENAME TO phone_permissions_away');
  await runJobs();
  await asOwner('ALTER TABLE phone_permissions_away RENAME TO phone_permissions');
  const d = await delivery(c);
  assert.deepEqual([got('Never handed over'), d?.status, d && (await jobOf(d)).status, d && (await passedOn(d)).length], [0, 'failed', 'dead_letter', 1]);
  assert.doesNotMatch(d.error_detail, /relation|phone_permissions/, 'a reason that a recruiter can read');
});

test('S5.AC-23 the email to a platform admin has no delivery row and keeps its tries', async () => {
  ses = Object.assign(new Error('User is not authorized to perform: ses:SendEmail'), { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } });
  const [job] = await everywhere(`INSERT INTO background_jobs (tenant_id, job_type, payload_json) VALUES ($1, 'email_platform_admin', '{"recipient":"morgan@platform.example","subject":"Limit reached","text":"Look at the limit."}') RETURNING id`, [north]);
  await runJobs(); ses = null;
  assert.equal((await everywhere('SELECT status FROM background_jobs WHERE id = $1', [job.id]))[0].status, 'retrying');
  emails.length = 0; await tryAgain();
  assert.deepEqual(emails.map((e) => e.to), ['morgan@platform.example']);
});

test('S5.AC-24 an invitation that failed before our own request was over is still followed up', async () => {
  const [rule] = await everywhere(`SELECT id FROM notification_rules WHERE tenant_id = $1 AND trigger_event = 'candidate_invite'`, [north]);
  is(await admin.call('PUT', `/notification-rules/${rule.id}`, { email_enabled: false, sms_enabled: true, whatsapp_enabled: false, in_app_enabled: true, fallback_enabled: true }), 200);
  const cand = await person(), job = is(await recruiter.post('/jobs', { title: 'Backend Engineer', jd_raw_text: 'Build services with Node.js and PostgreSQL on AWS.', must_have_skills: ['Node.js'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 45 }] }), 201);
  const round = is(await recruiter.get(`/jobs/${job.id}`), 200).rounds[0];
  is(await recruiter.post(`/rounds/${round.id}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' }), 201);
  is(await recruiter.call('PATCH', `/rounds/${round.id}`, { kit_status: 'approved' }), 200);
  const application = is(await recruiter.post('/applications', { candidate_id: cand.id, job_id: job.id }), 201), starts = new Date(Date.now() + 90 * 86_400_000);
  starts.setUTCHours(10, 0, 0, 0);
  // Twilio reports the failure, and a second worker hears of it, while the first one still waits for its answer.
  twilio = async (m) => {
    twilio = null;
    is(await twilioReport(app, idIn(m), { MessageSid: 'SM-gone', MessageStatus: 'undelivered', ErrorCode: '30005' }), 200);
    await relayOutbox(); await runJobs();
    return silent();
  };
  const iv = is(await recruiter.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: avery, starts_at: starts.toISOString() }), 201);
  await drain();
  const [d] = await everywhere(`SELECT * FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = 'candidate_invite'`, [iv.id]);
  assert.deepEqual([d.status, (await passedOn(d)).length], ['bounced', 1]);
  assert.equal((await everywhere(`SELECT id FROM work_queue_tasks WHERE interview_id = $1 AND category = 'failed_invitation'`, [iv.id])).length, 1, 'a person is asked to look at it');
});

test('S5.AC-26 nothing is sent or kept about a candidate who was erased', async () => {
  const c = await person('Rosalind Thackeray', '+919700088881');
  is(await admin.post(`/candidates/${c.id}/erase`), 200);
  // A request that was read before the erasure and saved after it.
  await withTenant(north, (tx) => emit(tx, north, 'candidate', c.id, 'comms.message_requested', { trigger: 'manual', channel: 'sms', recipient: '+919700088881', subject: null, body: 'Hello Rosalind', key: `manual:${c.id}:sms` }));
  await drain();
  assert.equal(got('Hello Rosalind'), 0);
  for (const t of ['notification_deliveries', 'outbox_events', 'background_jobs', 'job_dead_letters']) {
    assert.deepEqual((await everywhere(`SELECT x::text AS row FROM ${t} x`)).filter((r) => /Rosalind|Thackeray|9700088881/i.test(r.row as string)), [], t);
  }
});

test('S5.AC-26 the scheduling and consent checks keep nothing about a candidate who is erased while they run', async () => {
  await everywhere(`UPDATE interviews SET status = 'cancelled' WHERE status IN ('invited', 'scheduled', 'reschedule_requested')`); // so that both interviewers are free
  const job = is(await recruiter.post('/jobs', { title: 'Data Engineer', jd_raw_text: 'Build pipelines with Python and PostgreSQL.', must_have_skills: ['Python'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 45 }] }), 201);
  const round = is(await recruiter.get(`/jobs/${job.id}`), 200).rounds[0];
  is(await recruiter.post(`/rounds/${round.id}/questions`, { question_text: 'What is a join?', sample_answer: 'Explains keys.' }), 201);
  is(await recruiter.call('PATCH', `/rounds/${round.id}`, { kit_status: 'approved' }), 200);
  const soon = (minutes: number) => `status = 'scheduled', scheduled_start_at = NOW() + INTERVAL '${minutes} minutes', scheduled_end_at = NOW() + INTERVAL '${minutes + 45} minutes'`;
  const cases = [
    { set: soon(600), names: ['Ingrid Halvorsen', 'Casimir Belgrave'], done: 'cancelled', runs: 1 },
    { set: soon(60), names: ['Philippa Ravenscroft', 'Barnaby Quillfeather'], done: 'cancelled', runs: 1 },
    { set: `status = 'completed', actual_started_at = NOW() - INTERVAL '2 hours', actual_ended_at = NOW() - INTERVAL '1 hour'`, names: ['Wilhelmina Oakhurst', 'Thaddeus Merriweather'], done: 'completed', runs: 2 },
  ];
  for (const { set, names, done, runs } of cases) {
    const both: { name: string; cand: string; iv: string }[] = [];
    for (const [k, name] of names.entries()) {
      const cand = await person(name), application = is(await recruiter.post('/applications', { candidate_id: cand.id, job_id: job.id }), 201), starts = new Date(Date.now() + (100 + ++n) * 86_400_000);
      starts.setUTCHours(10, 0, 0, 0);
      const iv = is(await recruiter.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: [avery, nikhil][k], starts_at: starts.toISOString() }), 201);
      both.push({ name, cand: cand.id, iv: iv.id });
    }
    await drain();
    const ivs = both.map((b) => b.iv), list = ivs.map((id) => `'${id}'`).join(', ');
    await everywhere(`UPDATE interviews SET ${set} WHERE id = ANY($1::uuid[])`, [ivs]);
    await everywhere(`UPDATE interview_assignments SET created_at = NOW() - INTERVAL '2 hours' WHERE interview_id = ANY($1::uuid[])`, [ivs]);
    await everywhere(`UPDATE interview_participants SET joined_at = NOW() - INTERVAL '2 hours' WHERE participant_type = 'candidate' AND interview_id = ANY($1::uuid[])`, [ivs]);
    // The check has read both names. When it is done with the first interview, the candidate of the other one is erased.
    await asOwner(`CREATE OR REPLACE FUNCTION test_erase_other() RETURNS TRIGGER AS $$ DECLARE other UUID; BEGIN
        SELECT c.id INTO other FROM interviews i JOIN candidates c ON c.id = i.candidate_id WHERE i.id IN (${list}) AND i.id <> NEW.target_entity_id
           AND NOT EXISTS (SELECT 1 FROM interviews y JOIN candidates x ON x.id = y.candidate_id WHERE y.id IN (${list}) AND x.erased_at IS NOT NULL);
        IF other IS NOT NULL THEN
          PERFORM redact_candidate(id, full_name, email::text, phone_e164) FROM candidates WHERE id = other;
          UPDATE candidates SET full_name = 'Erased candidate', email = 'erased-' || id || '@erased.invalid', phone_e164 = NULL, erased_at = NOW() WHERE id = other;
          UPDATE interviews SET status = 'cancelled' WHERE candidate_id = other AND status = 'scheduled';
        END IF; RETURN NULL; END $$ LANGUAGE plpgsql SECURITY DEFINER`,
      `CREATE TRIGGER test_erase_other AFTER INSERT ON ops_agent_runs FOR EACH ROW WHEN (NEW.target_entity_id IN (${list})) EXECUTE FUNCTION test_erase_other()`);
    await opsSweep(); await drain();
    await asOwner('DROP TRIGGER test_erase_other ON ops_agent_runs');

    const erased = (await everywhere('SELECT id FROM candidates WHERE id = ANY($1::uuid[]) AND erased_at IS NOT NULL', [both.map((b) => b.cand)])).map((c) => c.id);
    assert.equal(erased.length, 1, names.join());
    const gone = both.find((b) => b.cand === erased[0])!, stays = both.find((b) => b !== gone)!;
    const about = new RegExp(gone.name.split(' ').join('|'), 'i');
    for (const table of ['work_queue_tasks', 'work_queue_events', 'alerts', 'notification_deliveries', 'outbox_events', 'background_jobs', 'job_dead_letters', 'entity_audit_logs']) {
      assert.deepEqual((await everywhere(`SELECT x::text AS row FROM ${table} x`)).filter((x) => about.test(x.row as string)), [], `${gone.name}: ${table}`);
    }
    assert.equal((await everywhere('SELECT status FROM interviews WHERE id = $1', [gone.iv]))[0].status, done);
    assert.equal((await everywhere('SELECT id FROM ops_agent_runs WHERE target_entity_id = ANY($1::uuid[])', [ivs])).length, runs);
    assert.ok((await everywhere('SELECT detail FROM alerts WHERE entity_id = $1', [stays.iv])).some((a) => a.detail.includes(stays.name)), 'the other interview is handled as before');
  }
});
