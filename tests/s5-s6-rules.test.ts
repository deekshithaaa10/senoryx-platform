// Specs S5 (Work Queue, alerts, messages) and S6 (AI router, Copilot, agents): the rules that were added when both specs
// were reviewed on 14 December 2026. Runs the real app. Only the AI companies and the message providers are stand-ins.
process.env.WEB_ORIGIN = 'http://localhost:3000';

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, approve, closeDb, is, newJob, signIn, soon, start, withSystem, withTenant } from './support.ts';

const { relayOutbox, runJobs, sweep } = await import('../services/workers/index.ts');
const { complete } = await import('../services/intelligent/llm-router-service.ts');
const { opsSweep } = await import('../services/intelligent/ops-agents-service.ts');
const { providers } = await import('../services/intelligent/providers.ts');
const { indexSweep } = await import('../services/intelligent/search-index.ts');

let w: Awaited<ReturnType<typeof start>>, dev: Client;
const everywhere = (sql: string, p: unknown[] = []) => withSystem((tx) => tx.q(sql, p));
const inNorth = (sql: string, p: unknown[] = []) => withTenant(w.north, (tx) => tx.q(sql, p));
const drain = async () => { for (let i = 0; i < 5; i++) { await relayOutbox(); await runJobs(); } };
/** The same events and jobs come round again, as they can after a crash. */
const replay = async (about: string) => {
  await everywhere('UPDATE outbox_events SET published_at = NULL WHERE aggregate_id = $1', [about]);
  await everywhere(`UPDATE background_jobs SET status = 'queued', run_after = NOW() WHERE job_type = 'run_ops_agent'`);
  await drain();
};
const good = { ...providers };

before(async () => {
  w = await start();
  dev = await signIn('dev@meridian.example');
  // The sample interviews move out of the way, so that the tests can use any hour of today.
  await everywhere(`UPDATE interviews SET scheduled_start_at = scheduled_start_at + INTERVAL '2 years', scheduled_end_at = scheduled_end_at + INTERVAL '2 years'`);
  await drain();
  await indexSweep();
});
after(closeDb);

let n = 0;
/** A person with an interview booked and the invitation sent. With `fails`, no email to them ever arrives. */
async function invited(o: { name?: string; fails?: boolean; phone?: string } = {}) {
  const name = o.name ?? `Guest Number${++n}`, email = `${name.toLowerCase().replaceAll(' ', '.')}${o.fails ? '.bounce' : ''}@mail.example`;
  const job = await newJob(w.jordan, { title: `Opening ${++n}` }), round = is(await w.jordan.get(`/jobs/${job.id}`), 200).rounds[0];
  await approve(w.jordan, round.id);
  const cand = is(await w.jordan.post('/candidates', { full_name: name, email, phone_e164: o.phone, job_id: job.id, resume_summary: '5 years with Node.js' }), 201);
  const application = is(await w.jordan.get(`/candidates/${cand.id}`), 200).applications[0];
  const iv = is(await w.jordan.post('/interviews', { application_id: application.id, round_id: round.id, interviewer_user_id: w.ids.Avery, starts_at: soon(200 + n) }), 201);
  await drain();
  return { name, email, cand, application, iv, job };
}
/** Moves an interview to so many minutes from now, behind the app's back. */
const startsIn = (interview: string, minutes: number, length = 20) => inNorth(
  `UPDATE interviews SET scheduled_start_at = NOW() + $2 * INTERVAL '1 minute', scheduled_end_at = NOW() + $3 * INTERVAL '1 minute' WHERE id = $1`, [interview, minutes, minutes + length]);
const deliveries = (interview: string, trigger = 'candidate_invite') => inNorth('SELECT * FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = $2 ORDER BY created_at', [interview, trigger]);
const tasksOf = (interview: string, category: string) => inNorth('SELECT * FROM work_queue_tasks WHERE interview_id = $1 AND category = $2 ORDER BY created_at', [interview, category]);
const openTasks = async (interview: string, category: string) => (await tasksOf(interview, category)).filter((t) => ['open', 'claimed'].includes(t.status));
const linkHash = async (interview: string) => (await inNorth(`SELECT invite_token_hash AS h FROM interview_participants WHERE interview_id = $1 AND participant_type = 'candidate'`, [interview]))[0].h as string;
const lastLink = async (email: string) => (await inNorth(`SELECT body FROM local_messages WHERE recipient = $1 AND body LIKE '%/i/%' ORDER BY created_at DESC LIMIT 1`, [email]))[0].body.match(/\/i\/([\w-]+)/)![1] as string;
const opens = async (link: string) => (await new Client().get(`/candidate-auth/${link}`)).status;

// ---- S5: the Work Queue ------------------------------------------------------------------------------------------------

test('S5.AC-3 only the owner, only on the version they saw, and a finished task stays finished', async () => {
  const add = async (title: string, team: string) => is(await w.jordan.post('/work-queue', { title, team }), 201);
  const hidden = await add('Check the salary band', 'recruiter'), shared = await add('Order new badges', 'shared'), taken = await add('Book the big room', 'shared'), done = await add('Print the rota', 'shared');
  is(await w.priya.post(`/work-queue/${taken.id}/claim`), 200);
  is(await w.avery.post(`/work-queue/${done.id}/claim`), 200); is(await w.avery.post(`/work-queue/${done.id}/complete`), 200);
  const all = () => inNorth('SELECT id, status, version, claimed_by_user_id, completed_by FROM work_queue_tasks WHERE id = ANY($1::uuid[]) ORDER BY id', [[hidden.id, taken.id, done.id]]), before = await all();

  const seen = is(await w.avery.get('/work-queue'), 200).map((t: any) => t.id);
  assert.deepEqual([seen.includes(hidden.id), seen.includes(shared.id)], [false, true]);
  is(await w.avery.post(`/work-queue/${hidden.id}/claim`), 404);
  is(await w.avery.post(`/work-queue/${shared.id}/claim`, { version: 1 }), 200);
  is(await w.avery.post(`/work-queue/${taken.id}/complete`), 403, 'INC_QUEUE_003');
  is(await w.avery.post(`/work-queue/${shared.id}/release`, { version: 1 }), 409, 'INC_QUEUE_002');
  for (const c of [w.avery, w.priya]) {
    for (const step of ['claim', 'release', 'complete']) is(await c.post(`/work-queue/${done.id}/${step}`), 409, 'INC_QUEUE_001');
    is(await c.post(`/work-queue/${done.id}/handoff`, { to_user_id: w.ids.Isha, note: 'Please take it' }), 409, 'INC_QUEUE_001');
  }
  assert.deepEqual(await all(), before, 'a refused call changes nothing');
  const [mine] = await inNorth('SELECT status, version, claimed_by_user_id AS owner FROM work_queue_tasks WHERE id = $1', [shared.id]);
  assert.deepEqual([mine.status, mine.version, mine.owner], ['claimed', 2, w.ids.Avery]);
});

test('S5.AC-15 the tasks of people who leave go back to the queue and say why', async () => {
  const people = [];
  for (const [full_name, change] of [['Sunil Kamat', { status: 'suspended' }], ['Rekha Iyer', { status: 'revoked' }], ['Tarun Gill', { role: 'external_expert' }]] as const) {
    const email = `${full_name.toLowerCase().replace(' ', '.')}@northstar.example`;
    is(await w.admin.post('/memberships', { full_name, email, role: 'recruiter' }), 201);
    const c = await signIn(email), task = is(await w.jordan.post('/work-queue', { title: `Task for ${full_name}`, team: 'recruiter' }), 201);
    is(await c.post(`/work-queue/${task.id}/claim`), 200);
    const member = is(await w.admin.get('/memberships'), 200).find((m: any) => m.email === email);
    people.push({ full_name, change, task, member });
  }
  const kept = is(await w.jordan.post('/work-queue', { title: 'Task that stays', team: 'recruiter' }), 201);
  is(await w.priya.post(`/work-queue/${kept.id}/claim`), 200);

  for (const p of people) is(await w.admin.patch(`/memberships/${p.member.id}`, p.change), 200);
  await sweep(); await sweep();
  for (const p of people) {
    const [t] = await inNorth('SELECT status, claimed_by_user_id AS owner, claimed_at FROM work_queue_tasks WHERE id = $1', [p.task.id]);
    assert.deepEqual([t.status, t.owner, t.claimed_at], ['open', null, null], p.full_name);
    const released = await inNorth(`SELECT note FROM work_queue_events WHERE task_id = $1 AND event_type = 'released'`, [p.task.id]);
    assert.equal(released.length, 1);
    assert.match(released[0].note, new RegExp(p.full_name));
    is(await w.priya.post(`/work-queue/${p.task.id}/claim`), 200);
  }
  assert.equal((await inNorth('SELECT claimed_by_user_id AS owner FROM work_queue_tasks WHERE id = $1', [kept.id]))[0].owner, w.ids.Priya);
});

// ---- S5: who may do what ---------------------------------------------------------------------------------------------

test('S5.AC-12 each role and each company sees only its own', async () => {
  const x = await invited({ fails: true }), [failed] = await deliveries(x.iv.id), task = is(await w.jordan.post('/work-queue', { title: 'Ours alone', team: 'shared' }), 201);
  const rules = is(await w.admin.get('/notification-rules'), 200), rule = rules[0], settings = { email_enabled: false, sms_enabled: false, whatsapp_enabled: false, in_app_enabled: false };
  is(await w.jordan.post('/work-queue', { title: 'Read the new policy', assign_to: w.ids.Priya }), 201);
  const theirs = is(await w.priya.get('/alerts'), 200).rows.find((a: any) => a.detail === 'Read the new policy');
  const state = async () => JSON.stringify([
    await inNorth('SELECT id, status, version FROM work_queue_tasks ORDER BY id'), await inNorth('SELECT id, read_at FROM alerts ORDER BY id'), await inNorth('SELECT * FROM notification_rules ORDER BY id'),
    await inNorth('SELECT id, status FROM notification_deliveries ORDER BY id'), await inNorth('SELECT * FROM phone_permissions ORDER BY phone_e164'), await linkHash(x.iv.id)]);
  const before = await state(), write = { candidate_id: x.cand.id, channels: ['email'], subject: 'Hi', message: 'Hello there' };

  // What an interviewer may not do.
  for (const [method, path, body] of [
    ['POST', '/work-queue', { title: 'Not allowed' }], ['GET', '/notification-rules'], ['PUT', `/notification-rules/${rule.id}`, settings], ['GET', '/notification-deliveries'], ['POST', `/notification-deliveries/${failed.id}/retry`, {}],
    ['POST', '/notifications/send', write], ['GET', `/candidates/${x.cand.id}/whatsapp`], ['PUT', `/candidates/${x.cand.id}/whatsapp`, { agreed: true }],
  ] as [string, string, unknown?][]) is(await w.avery.call(method, path, body), 403, 'INC_AUTH_002');
  // What a recruiter may not do.
  is(await w.jordan.put(`/notification-rules/${rule.id}`, settings), 403, 'INC_AUTH_002');
  is(await w.jordan.patch(`/alerts/${theirs.id}/read`, {}), 404);

  // Another company sees nothing of ours, and our ids do not exist for it.
  for (const path of ['/work-queue', '/work-queue?view=completed', '/alerts', '/notification-rules', '/notification-deliveries']) {
    const text = JSON.stringify(is(await dev.get(path), 200));
    for (const id of [task.id, theirs.id, failed.id, x.cand.id, x.iv.id, rule.id, w.north]) assert.ok(!text.includes(id), path);
  }
  const farah = is(await dev.get('/team'), 200).find((t: any) => t.full_name.startsWith('Farah')).id;
  for (const step of ['claim', 'release', 'complete']) is(await dev.post(`/work-queue/${task.id}/${step}`), 404);
  is(await dev.post(`/work-queue/${task.id}/handoff`, { to_user_id: farah, note: 'Take this' }), 404);
  is(await dev.patch(`/alerts/${theirs.id}/read`, {}), 404);
  is(await dev.post(`/notification-deliveries/${failed.id}/retry`), 404);
  is(await dev.post('/notifications/send', write), 404);
  is(await dev.get(`/candidates/${x.cand.id}/whatsapp`), 404); is(await dev.put(`/candidates/${x.cand.id}/whatsapp`, { agreed: true }), 404);
  is(await w.farah.put(`/notification-rules/${rule.id}`, settings), 404);

  assert.equal(await state(), before, 'nothing has changed');
  is(await w.priya.patch(`/alerts/${theirs.id}/read`, {}), 200);
});

// ---- S5: messages ---------------------------------------------------------------------------------------------------

test('S5.AC-13 sending again works only when a new link would help', async () => {
  const waits = await invited({ fails: true }), cancelled = await invited({ fails: true }), finished = await invited({ fails: true }), newer = await invited({ fails: true }), fine = await invited();
  const first = async (x: { iv: any }) => (await deliveries(x.iv.id))[0];
  for (const x of [waits, cancelled, finished, newer]) assert.equal((await first(x)).status, 'bounced');
  is(await w.jordan.post(`/interviews/${cancelled.iv.id}/cancel`), 200);
  await inNorth(`UPDATE interviews SET status = 'completed', actual_ended_at = NOW() WHERE id = $1`, [finished.iv.id]);
  // The address was wrong. It is corrected, and a newer invitation arrives.
  const right = 'corrected.address@mail.example';
  is(await w.jordan.patch(`/candidates/${newer.cand.id}`, { email: right }), 200);
  is(await w.jordan.post(`/interviews/${newer.iv.id}/resend-invite`), 200);
  is(await w.jordan.post('/notifications/send', { candidate_id: waits.cand.id, channels: ['email'], subject: 'Hi', message: 'Another kind' }), 202);
  await drain();
  const [other] = await inNorth(`SELECT id, status FROM notification_deliveries WHERE entity_id = $1 AND trigger_event = 'manual'`, [waits.cand.id]);
  assert.equal(other.status, 'bounced');

  for (const x of [cancelled, finished, newer, fine]) {
    const before = [await linkHash(x.iv.id), (await deliveries(x.iv.id)).length];
    is(await w.jordan.post(`/notification-deliveries/${(await first(x)).id}/retry`), 409);
    await drain();
    assert.deepEqual([await linkHash(x.iv.id), (await deliveries(x.iv.id)).length], before);
  }
  is(await w.jordan.post(`/notification-deliveries/${other.id}/retry`), 409);
  assert.deepEqual([await opens(await lastLink(right)), await opens(await lastLink(fine.email))], [200, 200], 'the links that worked still do');

  const old = await linkHash(waits.iv.id), failed = await first(waits), twice = await Promise.all([1, 2].map(() => w.jordan.post(`/notification-deliveries/${failed.id}/retry`)));
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409], 'two quick clicks send one');
  await drain();
  assert.notEqual(await linkHash(waits.iv.id), old);
  assert.equal((await deliveries(waits.iv.id)).length, 2);
});

test('S5.AC-16 nothing is left of an erased person, and old rows go', async () => {
  const name = 'Zubeida Quarles', phone = '+919811188888', x = await invited({ name, phone }), about = /zubeida|quarles|98111[\s-]?88888/i;
  // A task about them, notes on it, a task that is not linked to them, and alerts.
  const loose = is(await w.jordan.post('/work-queue', { title: `Call ${name} about the offer`, detail: `${x.email}, +91 98111 88888`, team: 'shared' }), 201);
  is(await w.jordan.post(`/work-queue/${loose.id}/claim`), 200);
  is(await w.jordan.post(`/work-queue/${loose.id}/handoff`, { to_user_id: w.ids.Priya, note: `Ask for ${name} on 98111-88888` }), 200);
  const [linked] = await inNorth(`INSERT INTO work_queue_tasks (tenant_id, queue_team, category, title, detail, candidate_id) VALUES ($1, 'shared', 'access_review', 'Visa papers', 'Zubeida will bring them', $2) RETURNING id`, [w.north, x.cand.id]);
  is(await w.jordan.post(`/work-queue/${linked.id}/claim`), 200);
  is(await w.jordan.post(`/work-queue/${linked.id}/complete`, { note: 'zubeida brought them' }), 200);
  is(await w.jordan.post('/notifications/send', { candidate_id: x.cand.id, channels: ['email', 'sms'], subject: 'Hi', message: 'See you soon' }), 202);
  await drain();
  // A message that was given up.
  const given = JSON.stringify({ trigger: 'manual', channel: 'sms', recipient: phone, key: 'given-up' });
  const [job] = await everywhere(`INSERT INTO background_jobs (tenant_id, job_type, payload_json, status, attempts, last_error) VALUES ($1, 'send_notification', $2, 'dead_letter', 5, 'busy') RETURNING id`, [w.north, given]);
  await everywhere(`INSERT INTO job_dead_letters (original_job_id, tenant_id, job_type, payload_json, error_stack) VALUES ($1, $2, 'send_notification', $3, 'Error: busy')`, [job.id, w.north, given]);
  await inNorth(`INSERT INTO notification_deliveries (tenant_id, trigger_event, channel, provider, recipient_address, status, error_detail, idempotency_key) VALUES ($1, 'manual', 'email', 'aws_ses', 'old.address@mail.example', 'failed', $2, 'old-address')`, [w.north, `550 ${x.email} unknown`]);

  // Rows on both sides of the 90 days this company keeps things.
  const aged = async (days: number) => {
    const at = `NOW() - INTERVAL '${days} days'`, tag = `kept ${days}`;
    await everywhere(`INSERT INTO alerts (tenant_id, recipient_user_id, title, detail, created_at) VALUES ($1, $2, $3, 'x', ${at})`, [w.north, w.ids.Jordan, tag]);
    await everywhere(`INSERT INTO notification_deliveries (tenant_id, trigger_event, channel, provider, recipient_address, subject, status, created_at) VALUES ($1, 'manual', 'email', 'aws_ses', 'someone@mail.example', $2, 'sent', ${at})`, [w.north, tag]);
    await everywhere(`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_name, payload_json, published_at, created_at) VALUES ($1, 'work_queue', gen_random_uuid(), 'queue.task_created', jsonb_build_object('title', $2::text), ${at}, ${at})`, [w.north, tag]);
    await everywhere(`INSERT INTO background_jobs (tenant_id, job_type, payload_json, status, created_at) VALUES ($1, 'send_notification', jsonb_build_object('title', $2::text), 'completed', ${at})`, [w.north, tag]);
    await everywhere(`INSERT INTO job_dead_letters (original_job_id, tenant_id, job_type, payload_json, error_stack, failed_at) VALUES (gen_random_uuid(), $1, 'send_notification', jsonb_build_object('title', $2::text), 'x', ${at})`, [w.north, tag]);
  };
  await aged(91); await aged(89);

  const TABLES = ['work_queue_tasks', 'work_queue_events', 'alerts', 'notification_rules', 'notification_templates', 'notification_deliveries', 'phone_permissions', 'outbox_events', 'background_jobs', 'job_dead_letters'];
  const text = async (t: string) => (await everywhere(`SELECT x::text AS row FROM ${t} x`)).map((r) => r.row as string);
  for (const t of ['work_queue_events', 'notification_deliveries', 'background_jobs', 'job_dead_letters']) assert.ok((await text(t)).some((r) => about.test(r)), `${t} holds something to erase`);
  is(await w.admin.post(`/candidates/${x.cand.id}/erase`), 200);
  await drain(); await sweep(); await opsSweep();
  for (const t of TABLES) assert.deepEqual((await text(t)).filter((r) => about.test(r)), [], t);
  const stay = await inNorth('SELECT id, status FROM work_queue_tasks WHERE id = ANY($1::uuid[])', [[loose.id, linked.id]]);
  assert.deepEqual(new Map(stay.map((t) => [t.id, t.status])), new Map([[loose.id, 'claimed'], [linked.id, 'completed']]), 'the tasks themselves stay');
  for (const t of ['alerts', 'notification_deliveries', 'outbox_events', 'background_jobs', 'job_dead_letters']) {
    const rows = await text(t);
    assert.deepEqual([rows.some((r) => r.includes('kept 91')), rows.some((r) => r.includes('kept 89'))], [false, true], t);
  }
});

test('S5.AC-16 an erased person is found however they were written, and others with a similar name or number stay', async () => {
  const x = await invited({ name: 'Rosalind Achterberg', phone: '+6591234567' });
  const gone = ['Dear team,\n\nRosalind Achterberg\nis ready', `Write to\n${x.email}`, 'Call\n9123 4567 today', 'They asked for "rosalind  achterberg"'], stay = ['Dear team,\n\nRosalind Smith is ready', 'Call 9123 4568 today'];
  for (const body of [...gone, ...stay]) {
    await everywhere(`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_name, payload_json, published_at) VALUES ($1, 'alert', gen_random_uuid(), 'queue.task_created', jsonb_build_object('body', $2::text), NOW())`, [w.north, body]);
    await everywhere(`INSERT INTO job_dead_letters (original_job_id, tenant_id, job_type, payload_json, error_stack) VALUES (gen_random_uuid(), $1, 'send_notification', jsonb_build_object('body', $2::text), 'busy')`, [w.north, body]);
  }
  const task = async (title: string, detail: string) => is(await w.jordan.post('/work-queue', { title, detail, team: 'shared' }), 201).id as string;
  const theirs = await task('Ask Rosalind Achterberg about the offer', 'Rosalind wants to start in May'), other = await task('Ask Rosalind Smith about the offer', 'Rosalind wants to start in June');
  is(await w.admin.post(`/candidates/${x.cand.id}/erase`), 200);
  for (const t of ['outbox_events', 'job_dead_letters']) {
    const left = (await everywhere(`SELECT payload_json->>'body' AS body FROM ${t} WHERE payload_json ? 'body'`)).map((r) => r.body);
    assert.deepEqual([...gone, ...stay].filter((b) => left.includes(b)), stay, t);
  }
  const read = async (id: string) => { const [t] = await inNorth('SELECT title, detail FROM work_queue_tasks WHERE id = $1', [id]); return [t.title, t.detail]; };
  assert.deepEqual(await read(theirs), ['Ask Erased candidate about the offer', 'Erased candidate wants to start in May']);
  assert.deepEqual(await read(other), ['Ask Rosalind Smith about the offer', 'Rosalind wants to start in June']);
});

test('S5.AC-17 a job that nobody knows how to do is not marked as done', async () => {
  const [job] = await everywhere(`INSERT INTO background_jobs (tenant_id, job_type) VALUES ($1, 'index_rag_embedding') RETURNING id`, [w.north]);
  await drain();
  const [now] = await everywhere('SELECT status, last_error FROM background_jobs WHERE id = $1', [job.id]);
  assert.notEqual(now.status, 'completed'); assert.match(now.last_error, /index_rag_embedding/);
  assert.deepEqual((await everywhere('SELECT job_type FROM job_dead_letters WHERE original_job_id = $1', [job.id])).map((d) => d.job_type), ['index_rag_embedding']);
});

// ---- S6: the router -----------------------------------------------------------------------------------------------------

const call = { taskType: 'copilot', system: 'Choose a tool.', user: 'help', variables: { command: 'help' } };

test('S6.AC-1 a model that this company may not use does not count as the first choice', async () => {
  const gemini = { provider: 'gemini', model: 'stand-in-gemini' }, openai = { provider: 'openai', model: 'stand-in-openai' }, bedrock = { provider: 'bedrock', model: 'stand-in-bedrock' };
  const before = is(await w.platform.get('/internal/llm/models'), 200).routes.find((r: any) => r.task_type === 'copilot');
  try {
    is(await w.platform.put('/internal/llm/routes/copilot', { models: [openai, gemini, bedrock] }), 200);
    const first = await complete({ tenantId: w.north, ...call });
    assert.deepEqual([first.provider, first.region, first.fallback_used], ['gemini', 'in', false], 'OpenAI is outside India, so Gemini was the first choice');
    providers.gemini = { ...good.gemini, complete: async () => { throw new Error('busy'); } };
    const second = await complete({ tenantId: w.north, ...call });
    assert.deepEqual([second.provider, second.fallback_used], ['bedrock', true]);
  } finally {
    providers.gemini = good.gemini;
    is(await w.platform.put('/internal/llm/routes/copilot', { models: [{ provider: before.primary_provider, model: before.primary_model }, ...before.fallbacks] }), 200);
  }
});

test('S6.AC-23 a month that gets expensive is noticed at 80% and at 100%, and AI keeps working', async () => {
  const amount = (c: Client, tenant: string, monthly_inr: number | null) => c.put(`/internal/llm/budgets/${tenant}`, { monthly_inr });
  for (const c of [w.jordan, w.admin]) { is(await amount(c, w.north, 9_000_000), 403); is(await c.get('/internal/llm/budgets'), 403); }
  is(await amount(w.platform, w.north, 1000), 200);
  is(await amount(w.platform, w.north, -5), 400);
  is(await amount(w.platform, '00000000-0000-4000-8000-000000000000', 1000), 404);

  /** Both companies spend this much more, and then use AI twice at the same moment. */
  const spend = async (inr: number) => {
    for (const tenant of [w.north, w.meridian]) {
      await everywhere(`INSERT INTO ai_provider_usage_logs (tenant_id, service_category, provider_name, usage_unit, quantity, estimated_cost_inr) VALUES ($1, 'llm_inference', 'bedrock', 'output_token', 1, $2)`, [tenant, inr]);
      await Promise.all([1, 2].map(() => complete({ tenantId: tenant, ...call })));
    }
    await drain();
  };
  const warned = async () => ({
    alerts: (await everywhere(`SELECT a.title, a.recipient_user_id AS who, a.tenant_id FROM alerts a WHERE a.title ILIKE '%AI spending%' ORDER BY a.created_at`)).map((a) => [a.title.match(/\d+%/)?.[0], a.who, a.tenant_id]),
    emails: (await everywhere(`SELECT m.subject, m.recipient FROM local_messages m WHERE m.subject ILIKE '%AI spending%' ORDER BY m.created_at`)).map((m) => [m.subject.match(/\d+%/)?.[0], m.recipient]),
  });
  const toAdmin = (p: string) => [p, w.ids.Isha, w.north], toPlatform = (p: string) => [p, 'morgan@platform.example'];
  await spend(700);
  assert.deepEqual(await warned(), { alerts: [], emails: [] });
  await spend(100); await spend(1);
  assert.deepEqual(await warned(), { alerts: [toAdmin('80%')], emails: [toPlatform('80%')] });
  await spend(200); await spend(200);
  assert.deepEqual(await warned(), { alerts: ['80%', '100%'].map(toAdmin), emails: ['80%', '100%'].map(toPlatform) });
  assert.equal((await complete({ tenantId: w.north, ...call })).provider, 'gemini', 'nothing is stopped');
  const seen = is(await w.platform.get('/internal/llm/budgets'), 200), ours = seen.find((b: any) => b.tenant_id === w.north), theirs = seen.find((b: any) => b.tenant_id === w.meridian);
  assert.deepEqual([ours.monthly_inr, ours.spent_inr >= 1201, theirs.monthly_inr], [1000, true, null]);
  for (const c of [w.jordan, w.admin]) assert.ok(!JSON.stringify(is(await c.get('/notification-deliveries'), 200)).includes('morgan@platform.example'), 'a company does not see who runs the platform');

  // A new month starts at zero.
  await everywhere(`UPDATE ai_provider_usage_logs SET recorded_at = recorded_at - INTERVAL '32 days'`);
  await everywhere(`UPDATE ai_tenant_policies SET warned_month = warned_month - INTERVAL '1 month' WHERE warned_month IS NOT NULL`);
  await spend(100);
  assert.equal((await warned()).alerts.length, 2);
  await spend(750);
  assert.deepEqual((await warned()).alerts.map((a) => a[0]), ['80%', '100%', '80%']);
  is(await amount(w.platform, w.north, null), 200);
  await spend(5000);
  assert.equal((await warned()).alerts.length, 3, 'without an amount there is no alert');
});

// ---- S6: the agents -----------------------------------------------------------------------------------------------------

test('S6.AC-15 an interviewer who declines late leaves one open task', async () => {
  const x = await invited();
  await inNorth(`UPDATE interview_assignments SET created_at = NOW() - INTERVAL '2 hours' WHERE interview_id = $1`, [x.iv.id]);
  await startsIn(x.iv.id, 20 * 60); await opsSweep(); await opsSweep();
  await startsIn(x.iv.id, 90); await opsSweep(); await opsSweep();
  assert.equal(is(await w.avery.get('/alerts'), 200).rows.filter((a: any) => a.entity_id === x.iv.id && a.title.startsWith('Can you take')).length, 1);
  assert.equal((await openTasks(x.iv.id, 'scheduling_conflict')).length, 1);
  is(await w.avery.post(`/interviews/${x.iv.id}/respond`, { accept: false, reason: 'Away' }), 200);
  await opsSweep();
  const [left, ...more] = await openTasks(x.iv.id, 'scheduling_conflict');
  assert.equal(more.length, 0); assert.match(left.title, /new interviewer/);
  is(await w.jordan.post(`/interviews/${x.iv.id}/cancel`), 200);
});

test('S6.AC-21 when a cancellation does not arrive, a recruiter is asked to call', async () => {
  const tomorrow = await invited({ fails: true }), past = await invited({ fails: true }), reminded = await invited({ fails: true }), written = await invited({ fails: true });
  await startsIn(tomorrow.iv.id, 24 * 60); await startsIn(past.iv.id, -60); await startsIn(reminded.iv.id, 40);
  for (const x of [tomorrow, past]) is(await w.jordan.post(`/interviews/${x.iv.id}/cancel`), 200);
  await sweep();
  is(await w.jordan.post('/notifications/send', { candidate_id: written.cand.id, channels: ['email'], subject: 'Hi', message: 'Hello there' }), 202);
  await drain();
  for (const x of [tomorrow, past, reminded]) await replay(x.iv.id);
  await replay(written.cand.id);

  const [task, ...more] = await tasksOf(tomorrow.iv.id, 'scheduling_conflict');
  assert.equal(more.length, 0); assert.ok(task, 'there is a task');
  assert.deepEqual([task.status, task.queue_team, task.candidate_id, task.title.includes(tomorrow.name)], ['open', 'recruiter', tomorrow.cand.id, true]);
  const [{ at }] = await inNorth('SELECT scheduled_start_at AS at FROM interviews WHERE id = $1', [tomorrow.iv.id]);
  assert.equal(new Date(task.due_at).getTime(), new Date(at).getTime());
  for (const x of [past, reminded, written]) assert.equal((await tasksOf(x.iv.id, 'scheduling_conflict')).length, 0);

  const list = is(await w.jordan.get('/notification-deliveries'), 200);
  for (const [entity, trigger] of [[tomorrow.iv.id, 'interview_cancelled'], [past.iv.id, 'interview_cancelled'], [reminded.iv.id, 'reminder_1h'], [written.cand.id, 'manual']]) {
    const d = list.filter((r: any) => r.entity_id === entity && r.trigger_event === trigger && r.recipient_address.includes('bounce'));
    assert.deepEqual(d.map((r: any) => r.status), ['bounced'], trigger);
    const ran = await everywhere(`SELECT r.outcome FROM ops_agent_runs r JOIN outbox_events e ON r.idempotency_key = 'delivery:' || e.id WHERE e.payload_json->>'delivery_id' = $1`, [d[0].id]);
    assert.deepEqual(ran.map((r) => r.outcome), [entity === tomorrow.iv.id ? 'escalated_to_queue' : 'skipped_policy'], trigger);
  }
  is(await w.jordan.post(`/interviews/${reminded.iv.id}/cancel`), 200);
});

test('S6.AC-25 files that should be gone are noticed once a day, and stay for a person to look at', async () => {
  const { cand } = await invited();
  const [doc] = await inNorth(
    `INSERT INTO candidate_documents (tenant_id, candidate_id, file_name, s3_bucket, s3_key, mime_type, file_size_bytes, created_at) SELECT $1, $2, 'old.pdf', 'local', 'old/file.pdf', 'application/pdf', 10, NOW() - (retention_days + 2) * INTERVAL '1 day' FROM tenant_settings RETURNING id`, [w.north, cand.id]);
  const ran = () => inNorth(`SELECT outcome, work_queue_task_id AS task FROM ops_agent_runs WHERE trigger_event = 'retention.overdue'`);
  await opsSweep(); await opsSweep();
  assert.equal((await ran()).length, 1);
  // The same again, as if that was yesterday.
  await everywhere(`UPDATE ops_agent_runs SET idempotency_key = idempotency_key || ':yesterday' WHERE trigger_event = 'retention.overdue'`);
  await opsSweep();
  const runs = await ran();
  assert.deepEqual([runs.length, new Set(runs.map((r) => r.task)).size], [2, 1]);
  const open = await inNorth(`SELECT queue_team FROM work_queue_tasks WHERE id = $1 AND status = 'open'`, [runs[0].task]);
  assert.deepEqual(open.map((t) => t.queue_team), ['org_admin']);
  assert.equal((await inNorth('SELECT 1 FROM candidate_documents WHERE id = $1', [doc.id])).length, 1);
  await inNorth('DELETE FROM candidate_documents WHERE id = $1', [doc.id]);
});

// ---- S6: Copilot --------------------------------------------------------------------------------------------------------

function chat(c: Client) {
  let session_id: string | undefined;
  return async (message: string) => { const r = is(await c.post('/copilot/execute', { message, session_id }), 200); session_id = r.session_id; return r; };
}

test('S6.AC-3 a search question goes to the AI model without emails and phone numbers', async () => {
  const sent: string[] = [];
  providers.bedrock = { ...good.bedrock, embed: async (c) => { sent.push(...c.texts); return good.bedrock.embed!(c); } };
  try { is(await w.jordan.get(`/copilot/search?q=${encodeURIComponent('Kafka, not maya.chen@mail.example or +91 98000 00101 again')}`), 200); } finally { providers.bedrock = good.bedrock; }
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Kafka/); assert.ok(!/maya\.chen|@|98000|00101/.test(sent[0]), sent[0]);
});

test('S6.AC-20 erasing a candidate clears their name, email, phone number and id from Copilot', async () => {
  const name = 'Yashodhara Pinto', phone = '+919811177776', x = await invited({ name, phone });
  await indexSweep();
  const say = chat(w.jordan);
  await say('Find candidates who know Node.js');
  await say('Tell me about Yashodhara');
  await say('What is her status?');
  await say('Message Yashodhara: we will call you');
  await say('Add a task to call 98111 77776 today');
  await say(`Add a task to write to ${x.email}`);
  const rows = async () => (await everywhere('SELECT a::text AS row FROM copilot_actions a')).map((r) => r.row as string), theirs = new RegExp(`yashodhara|pinto|98111\\s?77776|${x.cand.id}`, 'i');
  assert.ok((await rows()).filter((r) => theirs.test(r)).length >= 5);
  assert.ok((await inNorth('SELECT 1 FROM copilot_actions WHERE target_entity_id = $1', [x.cand.id])).length);
  is(await w.admin.post(`/candidates/${x.cand.id}/erase`), 200);
  await indexSweep();
  assert.deepEqual((await rows()).filter((r) => theirs.test(r)), []);
  assert.equal((await inNorth('SELECT 1 FROM document_embeddings WHERE source_id = $1 UNION ALL SELECT 1 FROM entity_skill_links WHERE entity_id = $1', [x.cand.id])).length, 0);
});

test('S6.AC-24 one person gets 120 requests an hour, also when many arrive at the same moment', async () => {
  let asked = 0;
  providers.gemini = { ...good.gemini, complete: async (c) => { asked++; return good.gemini.complete(c); } };
  const send = (c: Client) => c.post('/copilot/execute', { message: 'help' });
  try {
    for (let i = 0; i < 115; i++) is(await send(w.priya), 200);
    const rush = await Promise.all(Array.from({ length: 12 }, () => send(w.priya)));
    assert.deepEqual([rush.filter((r) => r.status === 200).length, rush.filter((r) => r.status === 429).length], [5, 7]);
    assert.equal(asked, 120);
    is(await send(w.priya), 429, 'INC_AI_006');
    assert.equal(asked, 120, 'no AI model is asked');
    is(await send(w.jordan), 200);
    await everywhere(`UPDATE copilot_sessions SET asked_at = ARRAY(SELECT t - INTERVAL '61 minutes' FROM unnest(asked_at) t)`);
    is(await send(w.priya), 200);
  } finally { providers.gemini = good.gemini; }
});

test('S6.AC-26 an action that was interrupted says so, links to the record and does not run again', async () => {
  const x = await invited({ name: 'Wahida Torne' }), say = chat(w.jordan);
  const stop = (id: string, minutes: number) => inNorth(`UPDATE copilot_actions SET execution_status = 'running', running_since = NOW() - $2 * INTERVAL '1 minute' WHERE id = $1`, [id, minutes]);
  const line = async (id: string) => is(await w.jordan.get('/copilot/history'), 200).actions.find((a: any) => a.id === id);
  const stage = async () => (await inNorth('SELECT stage FROM applications WHERE id = $1', [x.application.id]))[0].stage, was = await stage();
  const r = await say('Reject Wahida');
  assert.equal(r.status, 'needs_confirmation');
  await stop(r.action_id, 1);
  assert.equal((await line(r.action_id)).status, 'running', 'one minute can still be normal');
  await stop(r.action_id, 3);
  const shown = await line(r.action_id);
  assert.deepEqual([shown.status, shown.link], ['failed', `/candidates/${x.cand.id}`]);
  assert.match(shown.text, /do not know/);
  assert.notEqual((await say('yes')).status, 'succeeded');
  is(await w.jordan.post(`/copilot/actions/${r.action_id}/confirm`), 409);

  // Without loading the chat first.
  const again = await say('Reject Wahida');
  await stop(again.action_id, 3);
  assert.notEqual((await say('yes')).status, 'succeeded');
  const button = await say('Reject Wahida');
  await stop(button.action_id, 3);
  is(await w.jordan.post(`/copilot/actions/${button.action_id}/confirm`), 409);
  assert.equal((await line(button.action_id)).status, 'failed');
  assert.equal(await stage(), was);
});
