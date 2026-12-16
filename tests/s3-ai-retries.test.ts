// About 35 seconds: it waits through the job runner's real retry times (2, 4, 8 and 16 s here) and a 25 s deadline.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, is, newJob, start, type World } from './support.ts';
import { startRouter, type Router } from './support-ai.ts';
import { application, drain, jobsFor, person, READING, readResume, sleep, work } from './support-s3.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { ai.close(); await closeDb(); });

test('S3.AC-8 no resume means no score; failed AI calls are retried on the job runner waits, then the rules score stays', { timeout: 120_000 }, async () => {
  await drain();
  const j1 = await newJob(w.jordan, { title: 'Streaming Engineer', must_have_skills: ['Kafka', 'Elixir'] });
  const c1 = await person(w.jordan);
  const c2 = await person(w.jordan, { skills: ['Kafka'] }), c3 = await person(w.jordan, { skills: ['Elixir'] });
  await readResume(w.north, c2.id, { ...READING, skills: ['Kafka'] });
  await readResume(w.north, c3.id, { ...READING, skills: ['Elixir'] });
  const at = { c2: [] as number[], c3: [] as number[], other: 0 };
  ai.use(async (prompt, v) => {
    if (prompt !== 'match_score') return undefined;
    if (v.profile.includes('Kafka')) {
      const n = at.c2.push(performance.now());
      if (n === 2) { await sleep(30_000); return { score: 10, reason: 'Far too late.' }; }
      return n === 1 ? undefined : { score: 81, reason: 'Has Kafka.' };
    }
    if (v.profile.includes('Elixir')) { at.c3.push(performance.now()); return undefined; }
    at.other++;
  });

  const posted = [];
  for (const c of [c1, c2, c3]) posted.push(is(await w.jordan.post('/applications', { candidate_id: c.id, job_id: j1.id }), 201));
  const [p1, p2, p3] = posted;
  assert.deepEqual([p1.ai_match_score, p1.ai_match_status], [null, 'none'], 'C1 has nothing to score');
  for (const p of [p2, p3]) assert.deepEqual([typeof p.ai_match_score, p.ai_match_status], ['number', 'pending']);

  const status = async (id: string) => (await application(w.north, id)).ai_match_status;
  await work(async () => (await status(p2.id)) === 'ai' && (await status(p3.id)) === 'rules', { loops: 2, timeoutMs: 90_000 });
  const until = Date.now() + 3000;
  await work(() => Date.now() > until, { loops: 2 });

  assert.equal(at.other, 0, 'no AI call is made for C1');
  assert.deepEqual([(await application(w.north, p1.id)).ai_match_score, await status(p1.id)], [null, 'none']);

  assert.equal(at.c2.length, 3, 'C2 is scored at its third attempt');
  const [a, b, c] = at.c2;
  assert.ok(Math.abs(b - a - 2000) <= 2000, `C2's second attempt came ${Math.round(b - a)} ms after the first`);
  assert.ok(c - b >= 27_000 && c - b <= 31_000, `C2's slow attempt is abandoned at 25 s and the next starts 4 s later, not after ${Math.round(c - b)} ms`);
  const x2 = await application(w.north, p2.id);
  assert.deepEqual([x2.ai_match_score, x2.ai_match_status], [81, 'ai']);

  assert.equal(at.c3.length, 5, 'C3 gets exactly 5 attempts');
  at.c3.forEach((t, i) => assert.ok(Math.abs(t - at.c3[0] - [0, 2, 6, 14, 30][i] * 1000) <= 2000, `attempt ${i + 1} came ${Math.round(t - at.c3[0])} ms after the first`));
  const x3 = await application(w.north, p3.id);
  assert.deepEqual([x3.ai_match_score, x3.ai_match_status], [p3.ai_match_score, 'rules'], 'C3 keeps its rules score');
  const [jb] = (await jobsFor('score_application', 'application_id', p3.id)).slice(-1);
  assert.equal(jb.attempts, 5);
});
