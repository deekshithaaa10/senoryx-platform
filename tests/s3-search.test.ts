// The speed half of AC-27 (50,000 candidates, p95 <= 250 ms) runs on PostgreSQL 16 in tests/s3-postgres.test.ts.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, is, newJob, start, withTenant, type World } from './support.ts';
import { person, rows } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

/** Newest first, then by id. */
const inOrder = (list: any[]) => list.every((x, i) => i === 0 || list[i - 1].created_at > x.created_at || (list[i - 1].created_at === x.created_at && list[i - 1].id < x.id));

test('S3.AC-27 search by part of a name, email or skill, or any way of writing the phone; lists stay in the company', async () => {
  const j = await newJob(w.jordan, { title: 'Search Job' });
  await withTenant(w.north, async (tx) => { // 600 people saved at the same moment, so their order falls back to the id
    await tx.q(`INSERT INTO candidates (tenant_id, full_name, email, parsed_profile_json) SELECT $1, 'Bulk Person ' || g, 'bulk' || g || '@search.example', '{"skills": ["Go"]}' FROM generate_series(1, 600) g`, [w.north]);
    await tx.q(`INSERT INTO applications (tenant_id, job_id, candidate_id) SELECT $1, $2, id FROM candidates WHERE email::text LIKE 'bulk%@search.example' ORDER BY email LIMIT 120`, [w.north, j.id]);
  });
  const owner = await person(w.jordan, { full_name: 'Phone Owner', phone_e164: '+919876543210' });
  await person(w.farah, { full_name: 'Bulk Person Meridian', email: 'bulk.meridian@search.example', phone_e164: '+919876543210' });
  const theirs = new Set((await rows(w.meridian, 'SELECT id FROM candidates')).map((r) => r.id));

  for (const search of ['Bulk', 'bulk1', 'Person 5', '@search.example', 'Go', 'Phone']) {
    const list = is(await w.jordan.get(`/candidates?search=${encodeURIComponent(search)}`), 200);
    assert.ok(list.length > 0 && list.length <= 500, `${search}: ${list.length}`);
    assert.ok(inOrder(list), `${search}: newest first, then by id`);
    assert.ok(!list.some((x: any) => theirs.has(x.id)), `${search}: no other company's candidate`);
  }
  assert.equal(is(await w.jordan.get('/candidates?search=Bulk'), 200).length, 500, 'at most 500');
  for (const phone of ['09876543210', '9876543210', '+91 98765 43210', '919876543210']) {
    const found = is(await w.jordan.get(`/candidates?search=${encodeURIComponent(phone)}`), 200);
    assert.deepEqual(found.map((x: any) => x.id), [owner.id], phone);
  }

  const apps = is(await w.jordan.get(`/applications?job_id=${j.id}`), 200);
  assert.equal(apps.length, 120);
  assert.equal(new Set(apps.map((a: any) => a.id)).size, 120, 'each application once');
  assert.ok(apps.every((a: any) => a.job_id === j.id && !theirs.has(a.candidate_id)));
});
