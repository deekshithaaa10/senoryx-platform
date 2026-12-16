import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, file, history, is, job, newJob, save, start, type World } from './support.ts';
import { startRouter, type Router } from './support-ai.ts';
import {
  application, attach, candidate, documentsOf, drain, jobsFor, matchScore, person, READING, readResume, relayOutbox, runJobs, set, sleep, tick, work,
} from './support-s3.ts';

let w: World, ai: Router;
before(async () => { w = await start(); ai = await startRouter(); });
after(async () => { ai.close(); await closeDb(); });

const SKILLS = ['Node.js', 'PostgreSQL'];
const scored = async (candidateId: string) => (await history(w.north, 'candidate', candidateId)).filter((h) => h.action === 'scored').length;
const scoreCalls = (title: string) => ai.calls.filter((c) => c.prompt === 'match_score' && c.variables.job_title === title).length;

test('S3.AC-5 the rules score comes at once, AI scores in the background, and the stage never changes', async () => {
  let next = 77;
  ai.use((prompt) => (prompt === 'resume_parse' ? READING : prompt === 'match_score' ? { score: next, reason: `Has ${SKILLS.join(' and ')}; scored ${next}.` } : undefined));
  const c = await person(w.jordan, { skills: SKILLS });
  await readResume(w.north, c.id);
  const j1 = await newJob(w.jordan, { title: 'Payments Backend Engineer', must_have_skills: SKILLS, nice_to_have_skills: ['Kafka'], experience_min_yrs: 4 });
  const j2 = await newJob(w.jordan, { title: 'Earlier Role Elsewhere', must_have_skills: SKILLS });
  const a2 = await attach(w.jordan, c.id, j2.id);
  await drain();
  await set(w.north, 'applications', a2.id, { stage: 'rejected' });
  const a2Before = await application(w.north, a2.id);
  ai.calls.length = 0;
  const base = await scored(c.id); // the j2 application was scored by AI above, against the same candidate

  const t = performance.now(), r = is(await w.jordan.post('/applications', { candidate_id: c.id, job_id: j1.id }), 201);
  assert.ok(performance.now() - t < 5000 && ai.calls.length === 0, 'answered without waiting for AI');
  const rules = matchScore(await job(w.jordan, j1.id), { skills: (await candidate(w.north, c.id)).parsed_profile_json.skills, years: READING.total_experience_yrs }).score;
  assert.deepEqual([r.ai_match_score, r.ai_match_status], [rules, 'pending']);
  const ai1 = async () => (await application(w.north, r.id)).ai_match_status === 'ai';
  await work(ai1);
  const a = await application(w.north, r.id);
  assert.deepEqual([a.ai_match_score, a.ai_match_rationale, a.stage, (await scored(c.id)) - base], [77, 'Has Node.js and PostgreSQL; scored 77.', 'applied', 1]);

  next = 64;
  is(await w.jordan.send(`/candidates/${c.id}/documents`, file('new.txt', 'Payments engineer. Node.js, PostgreSQL and Kafka for 7 years.')), 201);
  await work(async () => (await application(w.north, r.id)).ai_match_score === 64);
  const docs = await documentsOf(w.north, c.id);
  assert.deepEqual(docs.filter((d) => d.is_primary).map((d) => d.file_name), ['new.txt'], 'the new resume is the only primary one');
  assert.deepEqual([(await application(w.north, r.id)).stage, (await application(w.north, r.id)).ai_match_status, (await scored(c.id)) - base], ['applied', 'ai', 2]);

  next = 58;
  is(await save(w.jordan, j1.id, { jd_raw_text: 'Build the payment services that move money for our customers, with Node.js and PostgreSQL.' }), 200);
  await work(async () => (await application(w.north, r.id)).ai_match_score === 58);
  assert.deepEqual([(await application(w.north, r.id)).stage, (await scored(c.id)) - base], ['applied', 3]);

  await drain();
  assert.equal(scoreCalls(j2.title), 0, 'the rejected application is never rescored');
  assert.deepEqual(await application(w.north, a2.id), a2Before);
});

/** A worker that keeps taking jobs until told to stop. It stops once the job it is on has finished. */
function worker() {
  let on = true;
  const done = (async () => { while (on) { await relayOutbox(); await runJobs(1); await sleep(20); } })();
  return { stop: () => { on = false; return done; } };
}

test('S3.AC-30 AI answers that arrive too late are not saved', { timeout: 60_000 }, async () => {
  await drain(); // nothing left over from the test before
  const held: { prompt: string; v: any; release: (out: unknown) => void }[] = [];
  const next = async (n: number) => { for (let i = 0; held.length <= n; i++) { if (i > 400) throw new Error('no AI call came'); await sleep(25); } return held[n]; };
  ai.use((prompt, v) => new Promise((ok) => held.push({ prompt, v, release: ok })));
  const reason = (n: number) => ({ score: n, reason: `Scored ${n}.` });
  const j1 = await newJob(w.jordan, { title: 'Late Answers Engineer', must_have_skills: SKILLS });
  const c1 = await person(w.jordan, { skills: SKILLS }), c2 = await person(w.jordan, { skills: ['Node.js'] });

  // (b) A1 moves to rejected while its score is being worked out.
  const a1 = await attach(w.jordan, c1.id, j1.id);
  let run = worker();
  (await next(0)).release(reason(66)); await run.stop();
  assert.deepEqual([(await application(w.north, a1.id)).ai_match_score, (await application(w.north, a1.id)).ai_match_status], [66, 'ai']);
  is(await w.jordan.patch(`/candidates/${c1.id}`, { skills: [...SKILLS, 'Kafka'] }), 200);
  run = worker();
  const late = await next(1);
  is(await w.jordan.patch(`/applications/${a1.id}`, { stage: 'rejected', version: (await application(w.north, a1.id)).version }), 200);
  late.release(reason(12)); await run.stop();
  const b = await application(w.north, a1.id);
  assert.deepEqual([b.ai_match_score, b.ai_match_status, b.stage], [66, 'ai', 'rejected']);

  // (c) Two score requests for A2: the older answer arrives last and is not saved.
  const a2 = await attach(w.jordan, c2.id, j1.id);
  const older = worker(), first = await next(2);
  is(await w.jordan.patch(`/candidates/${c2.id}`, { skills: SKILLS }), 200);
  const newer = worker(), second = await next(3);
  second.release(reason(80)); await newer.stop();
  assert.equal((await application(w.north, a2.id)).ai_match_score, 80);
  first.release(reason(40)); await older.stop();
  assert.deepEqual([(await application(w.north, a2.id)).ai_match_score, (await application(w.north, a2.id)).ai_match_status], [80, 'ai']);

  // (a) C1 is erased while their resume is being read.
  is(await w.jordan.send(`/candidates/${c1.id}/documents`, file('resume.txt', 'Backend engineer, Node.js and PostgreSQL.')), 201);
  run = worker();
  const reading = await next(4);
  assert.equal(reading.prompt, 'resume_parse');
  is(await w.admin.post(`/candidates/${c1.id}/erase`), 200);
  reading.release(READING); await run.stop();
  assert.deepEqual((await candidate(w.north, c1.id)).parsed_profile_json, {});
});

test('S3.AC-28 an unusable answer is asked once more, then counts as a failed attempt', async () => {
  const j = await newJob(w.jordan, { title: 'Systems Engineer', must_have_skills: ['Rust', 'Elixir', 'Scala'] });
  const answers: Record<string, unknown[]> = {
    Rust: [{ score: 105, reason: 'Strong Rust.' }, { score: '85%', reason: 'Strong Rust.' }],
    Elixir: [{ score: 72, reason: '' }, { score: 72, reason: '' }],
    Scala: [{ score: 72, reason: 'x'.repeat(501) }, { score: 72, reason: 'x'.repeat(501) }],
  };
  const asked: Record<string, number> = { Rust: 0, Elixir: 0, Scala: 0 };
  ai.use((prompt, v) => {
    const skill = Object.keys(answers).find((s) => prompt === 'match_score' && v.profile.includes(s));
    return skill ? answers[skill][asked[skill]++ % 2] : undefined;
  });
  const apps = [];
  for (const skill of Object.keys(answers)) apps.push({ skill, a: await attach(w.jordan, (await person(w.jordan, { skills: [skill] })).id, j.id) });
  await tick();
  const now = Date.now();
  for (const { skill, a } of apps) {
    assert.equal(asked[skill], 2, `${skill}: asked twice in that attempt`);
    const [jb] = (await jobsFor('score_application', 'application_id', a.id)).slice(-1);
    assert.deepEqual([jb.status, jb.attempts], ['retrying', 1], skill);
    const wait = new Date(jb.run_after).getTime() - now;
    assert.ok(wait > 0 && wait <= 2200, `${skill}: retried after the first wait (2 s here, 1 minute on a server), not ${wait} ms`);
    assert.doesNotMatch(String(jb.last_error), /violat|constraint|out of range|syntax|numeric|invalid input/i, 'no database error');
    const x = await application(w.north, a.id);
    assert.deepEqual([x.ai_match_score, x.ai_match_status], [a.ai_match_score, 'pending'], skill);
  }
});
