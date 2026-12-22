// Spec S5, AC-20 to AC-27: what the review of 22 December 2026 added. The worker, the pages' helpers and the addresses are
// the real ones, on a "real server", so messages go to Amazon and Twilio. Only the network itself is replaced here.
Object.assign(process.env, {
  APP_ENV: 'staging', APP_SECRET: 'test-only-secret', DB_IN_MEMORY: '1', DATA_DIR: '.data/test-s5-review', WEB_ORIGIN: 'https://hire.example', INTERNAL_API_TOKEN: 'internal-test-only',
  AWS_REGION: 'ap-south-1', AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', EMAIL_FROM: 'Senoryx <no-reply@hire.example>', SES_CONFIGURATION_SET: 'reports', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:123456789012:email-events',
  TWILIO_ACCOUNT_SID: 'AC-test', TWILIO_AUTH_TOKEN: 'twilio-test-only', TWILIO_SMS_FROM: 'MG-test',
});
for (const k of ['DATABASE_URL', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION']) delete process.env[k];

import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { amazonReport, certificate, pem, twilioReport } from './signed-reports.ts';

// ---- The network ----------------------------------------------------------------------------------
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
  if (url === certificate) return new Response(pem);
  if (!url.startsWith('https://api.twilio.com/')) throw new TypeError(`Unexpected call to ${url}`);
  const m = Object.fromEntries(new URLSearchParams(String(init.body)));
  texts.push(m);
  return (twilio ?? took)(m);
});

const { app } = await import('../services/gateway/app.ts');
const { closeDb, migrate, withSystem, withTenant } = await import('../packages/server-kit/db.ts');
const { emit } = await import('../packages/server-kit/records.ts');
const { seed } = await import('../services/gateway/seed.ts');
const { relayOutbox, runJobs } = await import('../services/workers/index.ts');

interface Res { status: number; body: any }
class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
    const res = await app.request(`/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}), ...extra } });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}, h: Record<string, string> = {}) => this.call('POST', p, b, h);
}
function is(r: Res, status: number, code?: string) {
  assert.equal(r.status, status, JSON.stringify(r.body));
  if (code) assert.equal(r.body.error.code, code);
  return r.body;
}
async function signIn(email: string) {
  const c = new Client();
  is(await c.post('/auth/otp/send', { email }), 200);
  is(await c.post('/auth/otp/verify', { email, code: emails.findLast((e) => e.to === email)!.body.match(/\b\d{6}\b/)![0] }), 200);
  return c;
}

let recruiter: Client, admin: Client, farah: Client, avery: Client, nikhil: Client, north: string, meridian: string, ids: Record<string, string>, n = 0;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p));
/** Runs SQL as the database's owner: only for triggers that make a save fail, or that act between two steps of the worker. */
const asOwner = (...sql: string[]) => withSystem(async (tx) => { await tx.q('RESET ROLE'); for (const s of sql) await tx.q(s); });
const drain = async () => { for (let i = 0; i < 4; i++) { await relayOutbox(); await runJobs(); } };
const tryAgain = async () => { await everywhere(`UPDATE background_jobs SET run_after = NOW() WHERE status = 'retrying'`); await drain(); };
/** Five minutes after a worker stopped, its job is found again. */
const later = async () => { await everywhere(`UPDATE background_jobs SET locked_at = NOW() - INTERVAL '6 minutes' WHERE status = 'running'`); await drain(); };
const person = async (name = `Texted Person${++n}`, phone: string | null = `+9197111${10000 + ++n}`) =>
  is(await recruiter.post('/candidates', { full_name: name, email: `${name.toLowerCase().replaceAll(' ', '.')}@mail.example`, phone_e164: phone, resume_summary: '5 years with Node.js' }), 201);
/** A recruiter writes a text. It waits in the outbox. */
const ask = async (to: any, message: string, headers = {}) => { is(await recruiter.post('/notifications/send', { candidate_id: to.id, channels: ['sms'], message }, headers), 202); };
const text = async (to: any, message: string, headers = {}) => { await ask(to, message, headers); await drain(); };
const got = (message: string) => texts.filter((t) => t.Body === message).length;
const delivery = async (to: any) => (await everywhere(`SELECT * FROM notification_deliveries WHERE entity_id = $1 ORDER BY created_at DESC LIMIT 1`, [to.id]))[0];
const jobOf = async (d: any) => (await everywhere('SELECT *, xmin::text AS tx FROM background_jobs WHERE idempotency_key = $1', [`msg:${d.idempotency_key}`]))[0];
const passedOn = (d: any) => everywhere(`SELECT *, xmin::text AS tx FROM outbox_events WHERE event_name IN ('comms.sms_failed', 'comms.email_bounced') AND payload_json->>'delivery_id' = $1`, [d.id]);
const deadLetters = (job: any) => everywhere('SELECT *, xmin::text AS tx FROM job_dead_letters WHERE original_job_id = $1', [job.id]);
const idIn = (m: Text) => m.StatusCallback.match(/delivery=([\w-]+)/)![1];

before(async () => {
  await migrate();
  await seed({ demo: true });
  await everywhere('UPDATE outbox_events SET published_at = NOW()'); // the sample messages are not part of these tests
  [recruiter, admin, avery, nikhil, farah] = await Promise.all(['jordan@northstar.example', 'isha@northstar.example', 'avery@northstar.example', 'nikhil@northstar.example', 'farah@meridian.example'].map(signIn));
  north = is(await admin.get('/me'), 200).tenant_id;
  meridian = is(await farah.get('/me'), 200).tenant_id;
  ids = Object.fromEntries(is(await admin.get('/team'), 200).map((t: any) => [t.full_name.split(' ')[0], t.id]));
  emails.length = texts.length = 0;
});
after(async () => { mock.restoreAll(); await closeDb(); });

/** Someone with an interview booked and the invitation sent by email. */
async function book(phone?: string | null) {
  await channels({ email_enabled: true });
  const cand = await person(undefined, phone), job = is(await recruiter.post('/jobs', { title: `Opening ${++n}`, jd_raw_text: 'Build services with Node.js and PostgreSQL on AWS.', must_have_skills: ['Node.js'], status: 'open', rounds: [{ title: 'Technical interview', interview_mode: 'human_video', duration_minutes: 45 }] }), 201);
  const round = is(await recruiter.get(`/jobs/${job.id}`), 200).rounds[0];
  is(await recruiter.post(`/rounds/${round.id}/questions`, { question_text: 'How does an index work?', sample_answer: 'Explains lookups.' }), 201);
  is(await recruiter.call('PATCH', `/rounds/${round.id}`, { kit_status: 'approved' }), 200);
  const application = is(await recruiter.post('/applications', { candidate_id: cand.id, job_id: job.id }), 201), starts = new Date(Date.now() + (90 + n) * 86_400_000);
  starts.setUTCHours(10, 0, 0, 0);
  emails.length = texts.length = 0;
  const iv = is(await recruiter.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: ids.Avery, starts_at: starts.toISOString() }), 201);
  await drain();
  return { cand, iv, sent: () => everywhere(`SELECT * FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = 'candidate_invite' ORDER BY created_at, channel`, [iv.id]) };
}
async function channels(on: Record<string, boolean>) {
  const [rule] = await everywhere(`SELECT id FROM notification_rules WHERE tenant_id = $1 AND trigger_event = 'candidate_invite'`, [north]);
  is(await admin.call('PUT', `/notification-rules/${rule.id}`, { email_enabled: false, sms_enabled: false, whatsapp_enabled: false, in_app_enabled: true, fallback_enabled: true, ...on }), 200);
}

// ---- Sending ------------------------------------------------------------------------------------------
test('S5.AC-20 a message goes out once, whatever happens while it is sent', async () => {
  // The worker stops on the second try, after Twilio took the text: everything it saved after that moment is undone.
  const one = await person();
  twilio = busy; await text(one, 'First'); assert.equal(got('First'), 1);
  let then: any;
  twilio = async (m) => {
    const [d] = await everywhere('SELECT * FROM notification_deliveries WHERE id = $1', [idIn(m)]);
    then = { d, job: await jobOf(d) };
    return took();
  };
  await tryAgain(); twilio = null;
  await everywhere('UPDATE notification_deliveries SET status = $2, provider_message_id = $3, sent_at = $4, error_detail = $5 WHERE id = $1', [then.d.id, then.d.status, then.d.provider_message_id, then.d.sent_at, then.d.error_detail]);
  await everywhere(`UPDATE background_jobs SET status = 'running', completed_at = NULL, payload_json = $2 WHERE id = $1`, [then.job.id, JSON.stringify(then.job.payload_json)]);
  await later();
  assert.equal(got('First'), 2, 'the busy try, and the one that Twilio took');

  // Twilio takes the text, and what it answered cannot be saved, however often that is tried.
  const two = await person();
  twilio = () => Response.json({ sid: 'SM\u0000' }, { status: 201 });
  await text(two, 'Second'); twilio = null;
  await tryAgain();
  assert.equal(got('Second'), 1);

  // Twilio does not answer in time, and the worker stops before it gives the job up.
  const three = await person(), quiet = mock.method(console, 'error', (line: string) => { if (String(line).includes('job_failed')) throw new Error('the worker stopped'); });
  twilio = silent;
  await assert.rejects(text(three, 'Third'), /the worker stopped/);
  quiet.mock.restore(); twilio = null;
  await later();
  assert.equal(got('Third'), 1);

  // The same, but only the first save fails. A sequence keeps counting when a transaction is undone.
  const four = await person();
  await asOwner('CREATE SEQUENCE test_saves', 'GRANT USAGE ON SEQUENCE test_saves TO PUBLIC',
    `CREATE FUNCTION test_first_save_fails() RETURNS TRIGGER AS $$ BEGIN IF NEW.status = 'sent' AND OLD.status <> 'sent' AND nextval('test_saves') = 1 THEN RAISE EXCEPTION 'the connection dropped'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`,
    'CREATE TRIGGER test_first_save_fails BEFORE UPDATE ON notification_deliveries FOR EACH ROW EXECUTE FUNCTION test_first_save_fails()');
  await text(four, 'Fourth'); await tryAgain();
  await asOwner('DROP TRIGGER test_first_save_fails ON notification_deliveries');
  assert.equal(got('Fourth'), 1);
  const saved = await delivery(four);
  assert.deepEqual([saved.status, (await passedOn(saved)).length], ['sent', 0]);

  for (const c of [one, two, three]) {
    const d = await delivery(c);
    assert.equal(d.status, 'failed'); assert.match(d.error_detail, /may or may not/);
    assert.equal((await passedOn(d)).length, 1);
  }
});

test('S5.AC-21 messages go before slower work, and one run ends in time', async () => {
  await drain();
  await everywhere(`INSERT INTO ats_webhooks (tenant_id, target_url, signing_secret_enc, subscribed_events) VALUES ($1, 'https://slow.example/hook', 'x', ARRAY['candidate.created'])`, [meridian]);
  await withTenant(meridian, async (tx) => {
    await emit(tx, meridian, 'candidate', '11111111-1111-4111-8111-111111111111', 'candidate.created', {});
    await emit(tx, meridian, 'candidate', '33333333-3333-4333-8333-333333333333', 'ai.resume_parse_requested', { document_id: '33333333-3333-4333-8333-333333333333' });
  });
  await relayOutbox();
  // The other one gave up before, and the org admin sends it again.
  const [old] = await everywhere(`INSERT INTO ats_webhook_deliveries (tenant_id, webhook_id, event_type, payload_json, status) SELECT tenant_id, id, 'candidate.created', '{}', 'dead_letter' FROM ats_webhooks WHERE tenant_id = $1 RETURNING id`, [meridian]);
  is(await farah.post(`/ats/webhook-deliveries/${old.id}/replay`), 202);
  const waiting = () => everywhere(`SELECT job_type FROM background_jobs WHERE status = 'queued' ORDER BY job_type`);
  assert.deepEqual((await waiting()).map((j) => j.job_type), ['deliver_ats_webhook', 'deliver_ats_webhook', 'parse_resume']);
  const who = await person(); await relayOutbox();
  await ask(who, 'Before the rest'); await relayOutbox();
  await runJobs(1);
  assert.equal(got('Before the rest'), 1);

  // Each text takes six seconds of the ten that one run has.
  for (let i = 1; i <= 4; i++) await ask(who, `Slow ${i}`);
  await relayOutbox();
  const now = Date.now; let passed = 0;
  const clock = mock.method(Date, 'now', () => now() + passed);
  twilio = () => { passed += 6000; return took(); };
  const slow = () => texts.filter((t) => t.Body?.startsWith('Slow')).length;
  await runJobs(); assert.equal(slow(), 2);
  await runJobs(); assert.equal(slow(), 4);
  clock.mock.restore(); twilio = null;
  assert.equal(await runJobs(50, 0), 1, 'a run always gets something done');
  await everywhere(`UPDATE background_jobs SET status = 'completed' WHERE status IN ('queued', 'retrying')`);
  await everywhere('DELETE FROM ats_webhooks WHERE tenant_id = $1', [meridian]);
});

test('S5.AC-22 Send again never claims a message that nobody gets', async () => {
  const x = await book(null), [email] = await x.sent();
  is(await amazonReport(app, { eventType: 'Bounce', mail: { tags: { delivery_id: [email.id] } }, bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ action: 'failed', diagnosticCode: 'smtp; 550 no such user' }] } }), 200);
  await drain();
  await everywhere(`UPDATE work_queue_tasks SET status = 'completed', completed_at = NOW() WHERE interview_id = $1`, [x.iv.id]);
  await channels({ sms_enabled: true });
  const count = async (sql: string) => (await everywhere(`SELECT COUNT(*)::int AS n FROM ${sql}`, [x.iv.id]))[0].n;
  const all = async () => [
    (await everywhere(`SELECT invite_token_hash AS h FROM interview_participants WHERE interview_id = $1 AND participant_type = 'candidate'`, [x.iv.id]))[0].h,
    await count('outbox_events WHERE aggregate_id = $1'), await count('work_queue_tasks WHERE interview_id = $1'), (await everywhere('SELECT COUNT(*)::int AS n FROM entity_audit_logs'))[0].n,
  ];
  const before = await all();
  assert.match(is(await recruiter.post(`/notification-deliveries/${email.id}/retry`), 409, 'INC_SYS_001').error.message, /nothing was sent/i);
  assert.deepEqual(await all(), before);

  await channels({ email_enabled: true });
  emails.length = 0;
  is(await recruiter.post(`/notification-deliveries/${email.id}/retry`), 200);
  await drain();
  assert.deepEqual(emails.map((e) => [e.to, /\/i\/[\w-]+/.test(e.body)]), [[x.cand.email, true]]);
  assert.notEqual((await all())[0], before[0], 'a new link');
});

test('S5.AC-23 a refused sign-in at Amazon is not tried again', async () => {
  const answers = [
    Object.assign(new Error('User is not authorized to perform: ses:SendEmail'), { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } }),
    Object.assign(new Error('Could not load credentials from any providers'), { name: 'CredentialsProviderError' }),
  ];
  try {
    for (const answer of answers) {
      ses = answer;
      const x = await book(), [email, sms] = await x.sent();
      assert.deepEqual([email.status, email.attempt_count, sms?.channel, sms?.status, texts.length], ['failed', 1, 'sms', 'sent', 1], answer.name);
    }
    ses = Object.assign(new Error('Internal failure'), { name: 'InternalFailure', $metadata: { httpStatusCode: 500 } });
    const x = await book(), [email, ...more] = await x.sent();
    assert.deepEqual([more.length, texts.length, (await jobOf(email)).status], [0, 0, 'retrying']);
  } finally { ses = null; }
  await everywhere(`UPDATE background_jobs SET status = 'completed' WHERE status = 'retrying'`);
});

test('S5.AC-24 a message that failed is passed on in the same step, and one that arrived is not', async () => {
  const lost = await person();
  twilio = busy; await text(lost, 'Lost', { traceparent: `00-${'5a'.repeat(16)}-${'cd'.repeat(8)}-01` });
  let d = await delivery(lost);
  await everywhere(`UPDATE background_jobs SET attempts = 4, run_after = NOW() WHERE idempotency_key = $1`, [`msg:${d.idempotency_key}`]);
  await runJobs(); twilio = null;
  const job = await jobOf(d), letters = await deadLetters(job), events = await passedOn(d), [{ tx }] = await everywhere('SELECT xmin::text AS tx FROM notification_deliveries WHERE id = $1', [d.id]);
  assert.deepEqual([job.status, letters.length, events.length], ['dead_letter', 1, 1]);
  assert.deepEqual([letters[0].tx, events[0].tx, tx], [job.tx, job.tx, job.tx], 'one transaction');
  assert.ok(events[0].traceparent.includes('5a'.repeat(16)), 'the trace of the request goes on');

  // The report is quicker than the answer to our own request.
  const arrived = await person();
  twilio = async (m) => { is(await twilioReport(app, idIn(m), { MessageSid: 'SM-quick', MessageStatus: 'delivered' }), 200); return silent(); };
  await text(arrived, 'Arrived'); twilio = null;
  d = await delivery(arrived);
  const done = await jobOf(d);
  assert.deepEqual([d.status, done.status, (await deadLetters(done)).length, (await passedOn(d)).length], ['delivered', 'completed', 0, 0]);
});

test('S5.AC-26 erasing a candidate holds while a message to them is on its way', async () => {
  const TABLES = ['work_queue_tasks', 'work_queue_events', 'alerts', 'notification_deliveries', 'phone_permissions', 'outbox_events', 'background_jobs', 'job_dead_letters'];
  const stop = () => Response.json({ code: 21610, message: 'Attempt to send to unsubscribed recipient' }, { status: 400 });
  const people = [['Quilla Farnsworth', '+919700077771', took], ['Tobiah Winterbourne', '+919700077772', silent], ['Ottoline Drummond', '+919700077773', stop], ['Leopold Ashcombe', '+919700077774', null]] as const;
  for (const [name, phone, answer] of people) {
    const c = await person(name, phone);
    if (answer) twilio = async () => { is(await admin.post(`/candidates/${c.id}/erase`), 200); return answer(); };
    // Erased in the moment after the worker took the job, before it wrote down that it is sending.
    else await asOwner(
      `CREATE FUNCTION test_erase() RETURNS TRIGGER AS $$ BEGIN PERFORM redact_candidate(id, full_name, email::text, phone_e164) FROM candidates WHERE id = '${c.id}'; UPDATE candidates SET full_name = 'Erased candidate', email = 'erased-' || id || '@erased.invalid', phone_e164 = NULL, erased_at = NOW() WHERE id = '${c.id}'; RETURN NULL; END $$ LANGUAGE plpgsql SECURITY DEFINER`,
      `CREATE TRIGGER test_erase AFTER UPDATE ON background_jobs FOR EACH ROW WHEN (NEW.status = 'running' AND NEW.payload_json->>'entity_id' = '${c.id}') EXECUTE FUNCTION test_erase()`);
    await text(c, `For ${name}`); twilio = null;
    if (!answer) await asOwner('DROP TRIGGER test_erase ON background_jobs');
    await drain();
    assert.equal(got(`For ${name}`), answer ? 1 : 0, name);
    assert.ok((await everywhere('SELECT erased_at FROM candidates WHERE id = $1', [c.id]))[0].erased_at);
    const about = new RegExp([...name.split(' '), phone.slice(3)].join('|'), 'i');
    for (const t of TABLES) assert.deepEqual((await everywhere(`SELECT x::text AS row FROM ${t} x`)).filter((r) => about.test(r.row as string)), [], `${name}: ${t}`);
    assert.deepEqual(await everywhere(`SELECT id FROM outbox_events WHERE event_name = 'comms.sms_failed' AND aggregate_id = $1`, [c.id]), []);
  }
});

// ---- The pages ----------------------------------------------------------------------------------------
test('S5.AC-25 every channel of a rule can be seen and changed', async () => {
  const { ruleFor, ruleWays }: any = await import('../apps/web/lib/alerts.ts');
  const all = ['email_enabled', 'sms_enabled', 'whatsapp_enabled', 'in_app_enabled'], team = ['email_enabled', 'sms_enabled', 'in_app_enabled'];
  assert.deepEqual([ruleFor('candidate_invite'), ruleWays('candidate_invite')], ['To the candidate', all.slice(0, 3)]);
  assert.deepEqual([ruleFor('reminder_1h'), ruleWays('reminder_1h')], ['To the candidate and the interviewer', all]);
  for (const kind of ['invite_bounced', 'scheduling_conflict', 'overdue_feedback', 'scorecard_ready']) assert.deepEqual([ruleFor(kind), ruleWays(kind)], ['To your team', team], kind);
});

test('S5.AC-27 Open interview is shown to those who can open it', async () => {
  const { taskLink }: any = await import('../apps/web/lib/queue.ts');
  const x = await book(), title = 'Feedback is late for this one';
  await everywhere(`INSERT INTO work_queue_tasks (tenant_id, queue_team, category, title, interview_id, candidate_id) VALUES ($1, 'interviewer', 'overdue_feedback', $2, $3, $4)`, [north, title, x.iv.id, x.cand.id]);
  const links: unknown[] = [];
  for (const c of [avery, nikhil, recruiter]) {
    const me = is(await c.get('/me'), 200), task = is(await c.get('/work-queue'), 200).find((t: any) => t.title === title);
    assert.equal(task?.interviewer_user_id, ids.Avery);
    links.push(taskLink(task, { id: me.id ?? me.user_id, role: me.role }));
    assert.equal((await c.get(`/interviews/${x.iv.id}`)).status, links.at(-1) ? 200 : 404, 'a link that is shown works');
  }
  assert.deepEqual(links, [[`/interviews/${x.iv.id}`, 'Open interview'], null, [`/interviews/${x.iv.id}`, 'Open interview']]);
  const hiring = { id: ids.Jordan, role: 'recruiter' };
  assert.deepEqual(taskLink({ candidate_id: 'c1', job_id: 'j1' }, hiring), ['/candidates/c1', 'Open candidate']);
  assert.deepEqual(taskLink({ job_id: 'j1' }, hiring), ['/jobs/j1', 'Open job']);
  assert.equal(taskLink({ job_id: 'j1' }, { id: ids.Nikhil, role: 'internal_interviewer' }), null);
});
