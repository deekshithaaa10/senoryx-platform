import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, is, newJob, start, type World } from './support.ts';
import { startRouter, type Router } from './support-ai.ts';
import { application, attach, drain, importCsv, line, person, READING, readResume, set, sleep, sys, work } from './support-s3.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { ai.close(); await closeDb(); });

test('S3.AC-26 "Score with AI" starts again; an import is scored at most 5 at a time, and messages do not wait', { timeout: 120_000 }, async () => {
  const j1 = await newJob(w.jordan, { title: 'Functional Engineer', must_have_skills: ['Haskell', 'Go', 'COBOL'] });
  ai.use((prompt) => (prompt === 'match_score' ? { score: 60, reason: 'Some of the skills.' } : undefined));
  const f = await attach(w.jordan, (await person(w.jordan, { skills: ['Go'] })).id, j1.id);
  const s = await attach(w.jordan, (await person(w.jordan, { skills: ['COBOL'] })).id, j1.id);
  const people: any[] = [];
  for (let i = 0; i < 20; i++) {
    const p = await person(w.jordan, { skills: ['Haskell'] });
    await readResume(w.north, p.id, { ...READING, skills: ['Haskell'] });
    people.push(p);
  }
  await drain();
  await set(w.north, 'applications', f.id, { ai_match_status: 'rules', ai_match_score: 28 }); // AI gave up on F
  await set(w.north, 'applications', s.id, { ai_match_status: 'ai', ai_match_score: 88, ai_match_rationale: 'Scored by AI earlier.' });
  const sBefore = await application(w.north, s.id);

  let inFlight = 0, most = 0, cobol = 0;
  ai.use(async (prompt, v) => {
    if (prompt !== 'match_score') return undefined;
    if (v.profile.includes('COBOL')) cobol++;
    const batch = v.profile.includes('Haskell');
    if (batch) most = Math.max(most, ++inFlight);
    await sleep(2000);
    if (batch) inFlight--;
    return { score: 75, reason: 'Good match.' };
  });
  is(await w.jordan.post(`/applications/${f.id}/score`), 202);
  is(await w.jordan.post(`/applications/${s.id}/score`), 202);
  assert.equal((await application(w.north, f.id)).ai_match_status, 'pending');

  const r = is(await importCsv(w.jordan, [line('Name', 'Email'), ...people.map((p) => line(p.full_name, p.email))].join('\n'), j1.id), 201);
  assert.deepEqual(r.rows.map((x: any) => x.outcome), Array(20).fill('reused'));
  let queued: number | null = null;
  const all = async () => {
    if (queued === null && inFlight > 0) { // a message is queued while the import is being scored, the way the relay queues messages
      await sys(`INSERT INTO background_jobs (tenant_id, job_type, payload_json, idempotency_key) VALUES ($1, 'send_notification', '{}', 's3-test-message')`, [w.north]);
      queued = Date.now();
    }
    const apps = await sys(`SELECT ai_match_status FROM applications WHERE job_id = $1 AND candidate_id = ANY($2)`, [j1.id, people.map((p) => p.id)]);
    return apps.length === 20 && apps.every((a) => a.ai_match_status === 'ai') && (await application(w.north, f.id)).ai_match_status === 'ai';
  };
  await work(all, { loops: 6, timeoutMs: 90_000 });

  assert.ok(most >= 1 && most <= 5, `${most} scoring calls of the import were in flight at once`);
  assert.equal((await application(w.north, f.id)).ai_match_score, 75);
  assert.deepEqual([cobol, await application(w.north, s.id)], [0, sBefore], 'S and its score are unchanged');
  assert.ok(queued !== null, 'the message was queued during the scoring');
  const [m] = await sys(`SELECT created_at, locked_at FROM background_jobs WHERE idempotency_key = 's3-test-message'`);
  assert.ok(m.locked_at && new Date(m.locked_at).getTime() - new Date(m.created_at).getTime() <= 60_000, 'the message started within 60 s');
});
