// The S3 cases that need PostgreSQL 16: speed with a full company (NFR-1) and saves at the same moment (EC-4).
// They run when TEST_DATABASE_URL names an empty database whose name ends in "_test". Its public schema is wiped first.
// Without it they are reported as skipped, never as passed.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'needs PostgreSQL 16: set TEST_DATABASE_URL to an empty database whose name ends in _test';
let s: typeof import('./support.ts'), x: typeof import('./support-s3.ts'), w: Awaited<ReturnType<typeof import('./support.ts')['start']>>;

before(async () => {
  if (skip) return;
  if (!/_test$/.test(new URL(url!).pathname)) throw new Error('TEST_DATABASE_URL must name a database ending in _test, because its data is wiped');
  const pg = (await import('pg')).default, c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await c.end();
  process.env.USE_TEST_DATABASE = '1';
  s = await import('./support.ts');
  x = await import('./support-s3.ts');
  w = await s.start();
});
after(async () => { if (!skip) await s.closeDb(); });

let files = 0;
/** The 500-row file of AC-2 for a new open job: 400 new, 80 known (5 already on the job), 15 bad emails, 5 matching two people. */
async function fiveHundred() {
  const f = ++files, job = await s.newJob(w.jordan, { title: `Bulk ${f}` }), known = [];
  for (let i = 0; i < 80; i++) known.push(await x.person(w.jordan, { email: `pk${i}.f${f}@pg.example`, ...(i < 5 ? { job_id: job.id } : {}) }));
  const pairs = [];
  for (let i = 0; i < 5; i++) pairs.push([await x.person(w.jordan, { email: `pa${i}.f${f}@pg.example` }), await x.person(w.jordan, { email: `pb${i}.f${f}@pg.example`, phone_e164: `+9197${String(f).padStart(2, '0')}0000${String(i).padStart(2, '0')}` })]);
  const text = [x.line('Name', 'Email', 'Phone'),
    ...Array.from({ length: 400 }, (_, i) => x.line(`New ${i}`, `pn${i}.f${f}@pg.example`, '')),
    ...known.map((k) => x.line('Known', k.email, '')),
    ...Array.from({ length: 15 }, (_, i) => x.line(`Bad ${i}`, `bad${i}.f${f}.pg.example`, '')),
    ...pairs.map(([a, b]) => x.line('Two', a.email, b.phone_e164))].join('\n');
  return { job, text, f };
}
const batch = async (id: string) => (await x.rows(w.north, 'SELECT * FROM candidate_import_batches WHERE id = $1', [id]))[0];

test('S3.AC-2 on PostgreSQL 16: 500 rows are answered within 15 s, and 2,000 within 25 s', { skip, timeout: 120_000 }, async () => {
  const { job, text } = await fiveHundred();
  let t = performance.now();
  const r = s.is(await x.importCsv(w.jordan, text, job.id), 201);
  assert.ok(performance.now() - t <= 15_000, `500 rows took ${Math.round(performance.now() - t)} ms`);
  assert.deepEqual([(await batch(r.batch_id)).created_count, (await batch(r.batch_id)).reused_count], [400, 75]);
  const j3 = await s.newJob(w.jordan, { title: 'Campus' });
  const big = [x.line('Name', 'Email'), ...Array.from({ length: 2000 }, (_, i) => x.line(`Campus ${i}`, `pgcampus${i}@pg.example`))].join('\n');
  t = performance.now();
  const done = s.is(await x.importCsv(w.jordan, big, j3.id), 201);
  assert.ok(performance.now() - t <= 25_000, `2,000 rows took ${Math.round(performance.now() - t)} ms`);
  assert.equal((await batch(done.batch_id)).created_count, 2000);
});

test('S3.AC-11 (b) two recruiters send the same file at the same moment', { skip, timeout: 120_000 }, async () => {
  const { job, text, f } = await fiveHundred();
  const both = await Promise.all([x.importCsv(w.jordan, text, job.id), x.importCsv(w.priya, text, job.id)]);
  for (const r of both) {
    const b = await batch(s.is(r, 201).batch_id);
    assert.deepEqual([b.status, b.created_count + b.reused_count + b.skipped_count], ['completed', 500]);
  }
  const dupes = await x.rows(w.north, `SELECT email FROM candidates WHERE email::text LIKE $1 AND deleted_at IS NULL GROUP BY email HAVING count(*) > 1`, [`%.f${f}@pg.example`]);
  assert.deepEqual(dupes, [], 'each person is saved once');
  const twice = await x.rows(w.north, 'SELECT candidate_id FROM applications WHERE job_id = $1 GROUP BY candidate_id HAVING count(*) > 1', [job.id]);
  assert.deepEqual(twice, [], 'each application is saved once');
  assert.equal(await x.count(w.north, 'applications', 'job_id = $1', [job.id]), 480);
});

test('S3.AC-11 (c) a recruiter saves one of the new people in the file while the import runs', { skip, timeout: 120_000 }, async () => {
  const { job, text, f } = await fiveHundred();
  const pg = (await import('pg')).default, c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('BEGIN');
  await c.query('SET LOCAL ROLE senoryx_app');
  await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [w.north]);
  const [mine] = (await c.query(`INSERT INTO candidates (tenant_id, full_name, email) VALUES ($1, 'Saved By Hand', $2) RETURNING id`, [w.north, `pn200.f${f}@pg.example`])).rows;
  const running = x.importCsv(w.jordan, text, job.id);
  await x.sleep(2000); // the import reaches that row and waits for the recruiter's save
  await c.query('COMMIT');
  await c.end();
  const r = s.is(await running, 201), b = await batch(r.batch_id);
  assert.deepEqual([b.status, b.created_count, b.reused_count], ['completed', 399, 76]);
  const [row] = await x.rows(w.north, `SELECT r.outcome, r.candidate_id FROM candidate_import_rows r WHERE r.batch_id = $1 AND r.row_number = 201`, [r.batch_id]);
  assert.deepEqual(row, { outcome: 'reused', candidate_id: mine.id });
});

test('S3.AC-27 on PostgreSQL 16: search answers within 250 ms (p95) with 50,000 candidates and 100,000 applications', { skip, timeout: 300_000 }, async () => {
  const [ja, jb, small] = [await s.newJob(w.jordan, { title: 'Big A' }), await s.newJob(w.jordan, { title: 'Big B' }), await s.newJob(w.jordan, { title: 'Small' })];
  await s.withTenant(w.north, async (tx) => {
    await tx.q(`INSERT INTO candidates (tenant_id, full_name, email, phone_e164, parsed_profile_json, created_at)
                SELECT $1, 'Scale Person ' || g, 'scale' || g || '@pg.example', '+9190000' || lpad(g::text, 5, '0'), '{"skills": ["Go", "SQL"]}', NOW() - g * INTERVAL '1 second'
                  FROM generate_series(1, 50000) g`, [w.north]);
    await tx.q(`INSERT INTO applications (tenant_id, job_id, candidate_id) SELECT $1, j, id FROM candidates, unnest(ARRAY[$2::uuid, $3::uuid]) j WHERE email::text LIKE 'scale%@pg.example'`, [w.north, ja.id, jb.id]);
    await tx.q(`INSERT INTO applications (tenant_id, job_id, candidate_id) SELECT $1, $2, id FROM candidates WHERE email::text LIKE 'scale%@pg.example' ORDER BY email LIMIT 120`, [w.north, small.id]);
  });
  const owner = await x.person(w.jordan, { full_name: 'Phone Owner', phone_e164: '+919876543210' });
  await x.person(w.farah, { full_name: 'Scale Person Meridian', email: 'scale.meridian@pg.example' });
  const theirs = new Set((await x.rows(w.meridian, 'SELECT id FROM candidates')).map((r) => r.id));
  const searches = Array.from({ length: 200 }, (_, i) => {
    const g = 1 + ((i * 251) % 50000), five = String(g).padStart(5, '0');
    return [`Person ${g}`, `scale${g}@`, `090000${five}`, `+91 90000 ${five}`][i % 4];
  });
  const took: number[] = [];
  for (const q of searches) {
    const t = performance.now(), list = s.is(await w.jordan.get(`/candidates?search=${encodeURIComponent(q)}`), 200);
    took.push(performance.now() - t);
    assert.ok(list.length <= 500 && !list.some((c: any) => theirs.has(c.id)), q);
    assert.ok(list.every((c: any, i: number) => i === 0 || list[i - 1].created_at > c.created_at || (list[i - 1].created_at === c.created_at && list[i - 1].id < c.id)), q);
  }
  took.sort((a, b) => a - b);
  const p95 = took[Math.ceil(took.length * 0.95) - 1];
  console.log(JSON.stringify({ event: 's3_search_p95', ms: Math.round(p95), candidates: 50_000, applications: 100_120 }));
  assert.ok(p95 <= 250, `p95 was ${Math.round(p95)} ms`);
  assert.deepEqual(s.is(await w.jordan.get('/candidates?search=09876543210'), 200).map((c: any) => c.id), [owner.id]);
  const apps = s.is(await w.jordan.get(`/applications?job_id=${small.id}`), 200);
  assert.deepEqual([apps.length, new Set(apps.map((a: any) => a.id)).size], [120, 120]);
});
