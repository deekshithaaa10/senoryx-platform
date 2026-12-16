import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, events, history, is, newJob, ROUND, round, start, withTenant, type World } from './support.ts';
import { application, attach, count, importCsv, line, person, pipeline, set, system } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const ORDER = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];
const FINAL = ['hired', 'rejected', 'withdrawn'], ALL = [...ORDER, 'rejected', 'withdrawn'];
const allowed = (from: string, to: string) => !FINAL.includes(from) && (['rejected', 'withdrawn'].includes(to) || ORDER.indexOf(to) > ORDER.indexOf(from));
/** An application of a new person to the job, already at `stage`. */
async function at(jobId: string, stage: string) {
  const a = await attach(w.jordan, (await person(w.jordan)).id, jobId);
  await set(w.north, 'applications', a.id, { stage });
  return application(w.north, a.id);
}
const move = (id: string, stage: string, version?: number) => w.jordan.patch(`/applications/${id}`, { stage, ...(version === undefined ? {} : { version }) });

test('S3.AC-18 the 33 allowed moves happen, the 39 others change nothing', async () => {
  const j = await newJob(w.jordan);
  const pairs = ALL.flatMap((from) => ALL.filter((to) => to !== from).map((to) => [from, to] as const));
  assert.deepEqual([pairs.filter(([f, t]) => allowed(f, t)).length, pairs.filter(([f, t]) => !allowed(f, t)).length], [33, 39]);

  for (const [from, to] of pairs) {
    const a = await at(j.id, from), audit = (await history(w.north, 'candidate', a.candidate_id)).length;
    const r = await move(a.id, to, a.version), now = await application(w.north, a.id);
    const moved = await events(a.id, 'application.stage_changed');
    if (allowed(from, to)) {
      is(r, 200);
      assert.deepEqual([now.stage, now.version], [to, a.version + 1], `${from} to ${to}`);
      assert.equal((await history(w.north, 'candidate', a.candidate_id)).length, audit + 1);
      assert.deepEqual(moved, [{ tenant_id: w.north, application_id: a.id, from, to }]);
    } else {
      is(r, 409, 'INC_CAND_006');
      assert.deepEqual([now.stage, now.version, moved.length], [from, a.version, 0], `${from} to ${to}`);
    }
  }

  const same = await at(j.id, 'screening');
  is(await move(same.id, 'screening', same.version), 200);
  assert.deepEqual([(await application(w.north, same.id)).version, (await events(same.id, 'application.stage_changed')).length], [same.version, 0]);

  const a = await at(j.id, 'applied');
  const pair = await Promise.all([w.jordan.patch(`/applications/${a.id}`, { stage: 'rejected', version: a.version }), w.priya.patch(`/applications/${a.id}`, { stage: 'offer', version: a.version })]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
  const won = pair.findIndex((r) => r.status === 200);
  assert.equal(pair[1 - won].body.error.code, 'INC_CAND_007');
  assert.equal((await application(w.north, a.id)).stage, ['rejected', 'offer'][won]);
  is(await move(a.id, ['rejected', 'offer'][won], a.version), 409, 'INC_CAND_007'); // an old version is refused even with the current stage
});

test('S3.AC-19 only open jobs take new candidates', async () => {
  const jobs: Record<string, any> = { draft: is(await w.jordan.post('/jobs', { title: 'Not ready yet', status: 'draft' }), 201) };
  const existing: Record<string, any> = {};
  for (const status of ['open', 'paused', 'filled', 'closed']) {
    jobs[status] = await newJob(w.jordan, { title: `A job that is ${status}` });
    existing[status] = await at(jobs[status].id, 'interview');
    await set(w.north, 'jobs', jobs[status].id, { status });
  }
  const c1 = await person(w.jordan);
  for (const [status, j] of Object.entries(jobs)) {
    const open = status === 'open', email = `new.${status}@example.in`, imported = `imported.${status}@example.in`;
    const tries = [
      await w.jordan.post('/applications', { candidate_id: c1.id, job_id: j.id }),
      await w.jordan.post('/candidates', { full_name: 'New Person', email, job_id: j.id }),
      await importCsv(w.jordan, [line('Name', 'Email'), line('Imported Person', imported)].join('\n'), j.id),
    ];
    for (const r of tries) open ? is(r, 201) : is(r, 409, 'INC_CAND_008');
    if (!open) {
      assert.equal(await count(w.north, 'applications', 'job_id = $1 AND candidate_id = $2', [j.id, c1.id]), 0, status);
      assert.equal(await count(w.north, 'candidates', 'email = $1 OR email = $2', [email, imported]), 0, `${status}: not even the candidate is saved`);
      assert.equal(await count(w.north, 'candidate_import_batches', 'job_id = $1', [j.id]), 0, status);
    }
  }
  for (const [status, a] of Object.entries(existing)) {
    const r = await move(a.id, 'reviewed', a.version);
    ['open', 'paused'].includes(status) ? is(r, 200) : is(r, 409, 'INC_CAND_006');
    is(await move(a.id, 'rejected', (await application(w.north, a.id)).version), 200);
  }
});

test('S3.AC-31 booking and decline move stages through moveStage, and are skipped quietly when refused', async () => {
  const j = await newJob(w.jordan, { rounds: [ROUND, { ...ROUND, title: 'Second round' }] }), r2 = await round(w.jordan, j.id, 1);
  const reviewed = await at(j.id, 'reviewed'), applied = await at(j.id, 'applied'), withdrawn = await at(j.id, 'withdrawn');
  const audit = (await history(w.north, 'candidate', applied.candidate_id)).length;
  await withTenant(w.north, async (tx) => {
    for (const a of [reviewed, applied]) await pipeline.moveStage(tx, system(w.north), a.id, 'interview', { skipIfRefused: true, roundId: r2.id });
    await pipeline.moveStage(tx, system(w.north), withdrawn.id, 'rejected', { skipIfRefused: true });
  });
  const [x, y, z] = await Promise.all([reviewed, applied, withdrawn].map((a) => application(w.north, a.id)));
  assert.deepEqual([x.stage, x.current_round_id, (await events(x.id, 'application.stage_changed')).length], ['reviewed', r2.id, 0]);
  assert.deepEqual([y.stage, y.current_round_id, y.version], ['interview', r2.id, applied.version + 1]);
  assert.equal((await history(w.north, 'candidate', applied.candidate_id)).length, audit + 1);
  assert.deepEqual(await events(y.id, 'application.stage_changed'), [{ tenant_id: w.north, application_id: y.id, from: 'applied', to: 'interview' }]);
  assert.deepEqual([z.stage, z.current_round_id, z.version, z.updated_at], [withdrawn.stage, withdrawn.current_round_id, withdrawn.version, withdrawn.updated_at]);
});
