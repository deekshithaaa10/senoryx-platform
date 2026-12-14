import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { applicant, approve, book, closeDb, is, newJob, round, save, signIn, start, withTenant, type World } from './support.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S2.AC-9 the Overview counts exactly what this company has', async () => {
  is(await w.platform.post('/organizations', { name: 'Orbit Labs', admin_name: 'Ria Sen', admin_email: 'ria@orbit.example' }), 201);
  const ria = await signIn('ria@orbit.example'), me = is(await ria.get('/me'), 200), org: string = me.tenant_id;
  const self = is(await ria.get('/team'), 200)[0].id;
  const jobs = [await newJob(ria), await newJob(ria), await newJob(ria)], first = await round(ria, jobs[0].id);
  await newJob(ria, { status: 'draft' });
  is(await save(ria, (await newJob(ria)).id, { status: 'closed' }), 200);
  await approve(ria, first.id);
  const people = [];
  for (let i = 0; i < 6; i++) people.push(await applicant(ria, jobs[0].id));
  for (const p of people.slice(0, 2)) is(await book(ria, p.id, first.id, self), 201);
  const dropped = is(await book(ria, people[2].id, first.id, self), 201);
  is(await ria.post(`/interviews/${dropped.id}/cancel`, { reason: 'Not needed' }), 200);
  await withTenant(org, async (tx) => {
    await tx.q('DELETE FROM work_queue_tasks');
    for (const status of ['open', 'open', 'open', 'open', 'completed']) await tx.q(`INSERT INTO work_queue_tasks (tenant_id, queue_team, category, title, status) VALUES ($1,'recruiter','question_review','Check the questions',$2)`, [org, status]);
  });

  const { counts, upcoming, tasks, activity } = is(await ria.get('/overview'), 200);
  assert.deepEqual([counts.open_jobs, counts.candidates, counts.scheduled, counts.tasks], [3, 6, 2, 4]);
  assert.deepEqual([upcoming.length, tasks.length], [2, 4]);
  assert.ok(activity.length && activity.every((x: any) => !['Jordan Lee', 'Priya Shah', 'Isha Rao', 'Avery Brooks', 'Nikhil Menon'].includes(x.actor_name)), JSON.stringify(activity));
  // Northstar has its own, and they are not mixed in.
  const north = is(await w.jordan.get('/overview'), 200).counts;
  assert.ok(north.open_jobs > 0 && north.candidates > 0);
});
