import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closeDb, history, is, newJob, start, type World } from './support.ts';
import { asOwner, audits, count, importCsv, line, logged, outbox, person, rows } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const HEAD = line('Full Name', 'Email', 'Mobile', 'Experience');
let files = 0;
/**
 * The 500-row file of AC-2, for a new open job: 400 new people, 80 already saved (5 of them already on the job),
 * 15 malformed emails, and 5 rows whose email and phone belong to two different people.
 */
async function fiveHundred() {
  const f = ++files, job = await newJob(w.jordan, { title: `Bulk hiring ${f}` });
  const known = [];
  for (let i = 0; i < 80; i++) known.push(await person(w.jordan, { full_name: `Known ${f}-${i}`, email: `known${i}.f${f}@bulk.example`, ...(i < 5 ? { job_id: job.id } : {}) }));
  const pairs = [];
  for (let i = 0; i < 5; i++) {
    const a = await person(w.jordan, { email: `pair.a${i}.f${f}@bulk.example` });
    const b = await person(w.jordan, { email: `pair.b${i}.f${f}@bulk.example`, phone_e164: `+9198${String(f).padStart(2, '0')}0000${String(i).padStart(2, '0')}` });
    pairs.push([a, b]);
  }
  const data = [
    ...Array.from({ length: 400 }, (_, i) => line(`New Person ${f}-${i}`, `new${i}.f${f}@bulk.example`, '', 3)),
    ...known.map((k, i) => line(`Known Again ${i}`, k.email, '', '')),
    ...Array.from({ length: 15 }, (_, i) => line(`Bad Email ${i}`, `bad${i}.f${f}.bulk.example`, '', '')),
    ...pairs.map(([a, b], i) => line(`Two People ${i}`, a.email, b.phone_e164, '')),
  ];
  return { job, text: [HEAD, ...data].join('\r\n'), domain: `.f${f}@bulk.example` };
}
const outcomes = async (batch: string) => Object.fromEntries((await rows(w.north, 'SELECT outcome, count(*)::int AS n FROM candidate_import_rows WHERE batch_id = $1 GROUP BY outcome', [batch])).map((r) => [r.outcome, r.n]));
const batchOf = (id: string) => rows(w.north, 'SELECT * FROM candidate_import_batches WHERE id = $1', [id]).then((r) => r[0]);
const totals = async () => ({
  batches: await count(w.north, 'candidate_import_batches'), rows: await count(w.north, 'candidate_import_rows'), people: await count(w.north, 'candidates'),
  applications: await count(w.north, 'applications'), events: await count(w.north, 'outbox_events'),
});
/** Checks a finished import of the 500-row file against AC-2. */
async function endsAsAc2(r: any, jobId: string) {
  const b = await batchOf(r.batch_id);
  assert.deepEqual([b.status, b.total_rows, b.created_count, b.reused_count, b.skipped_count], ['completed', 500, 400, 75, 25]);
  assert.deepEqual(await outcomes(r.batch_id), { created: 400, reused: 75, duplicate_skipped: 10, invalid_row: 15 });
  const invalid = await rows(w.north, `SELECT error_message FROM candidate_import_rows WHERE batch_id = $1 AND outcome = 'invalid_row'`, [r.batch_id]);
  assert.ok(invalid.every((x) => /email/i.test(x.error_message)), 'the invalid rows name the email column');
  assert.equal(await count(w.north, 'applications', `job_id = $1 AND source = 'csv_import'`, [jobId]), 475);
  const saved = await rows(w.north, 'SELECT row_number, outcome FROM candidate_import_rows WHERE batch_id = $1 ORDER BY row_number', [r.batch_id]);
  assert.deepEqual(r.rows.map((x: any) => [x.row, x.outcome]), saved.map((x) => [x.row_number, x.outcome]), 'the answer lists every row with its outcome');
}

test('S3.AC-2 a 500-row import keeps going past bad rows, and a 2,000-row import finishes', async () => {
  const { job, text } = await fiveHundred();
  const was = { audits: await audits(w.north), created: await outbox(w.north, 'candidate.created'), applied: await outbox(w.north, 'application.created'), uploaded: await outbox(w.north, 'candidate.csv_uploaded') };
  const r = is(await importCsv(w.jordan, text, job.id), 201);
  await endsAsAc2(r, job.id);
  assert.equal((await history(w.north, 'import', r.batch_id)).length, 1);
  assert.equal(await audits(w.north), was.audits + 1, 'one audit row for the batch, none for each row');
  assert.deepEqual([await outbox(w.north, 'candidate.created') - was.created, await outbox(w.north, 'application.created') - was.applied, await outbox(w.north, 'candidate.csv_uploaded') - was.uploaded], [400, 475, 1]);

  const j3 = await newJob(w.jordan, { title: 'Campus drive' });
  const big = [HEAD, ...Array.from({ length: 2000 }, (_, i) => line(`Campus Person ${i}`, `campus${i}@bulk.example`, '', ''))].join('\n');
  const done = is(await importCsv(w.jordan, big, j3.id), 201);
  assert.equal((await batchOf(done.batch_id)).created_count, 2000);
});

test('S3.AC-11 (a) an import that fails part way leaves nothing, and can be sent again', async () => {
  const { job, text, domain } = await fiveHundred();
  // Row 21 is a new person. Saving them fails, as if the server stopped there.
  await asOwner(`CREATE FUNCTION s3_fail_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the server stopped'; END $$`,
    `CREATE TRIGGER s3_fail_once BEFORE INSERT ON candidates FOR EACH ROW WHEN (NEW.email = 'new20${domain}') EXECUTE FUNCTION s3_fail_once()`);
  const was = await totals();
  try {
    const r = await importCsv(w.jordan, text, job.id);
    assert.ok(r.status >= 500, JSON.stringify(r.body));
  } finally { await asOwner('DROP TRIGGER s3_fail_once ON candidates', 'DROP FUNCTION s3_fail_once()'); }
  assert.deepEqual(await totals(), was, 'no batch, row, candidate, application or event is left');
  await endsAsAc2(is(await importCsv(w.jordan, text, job.id), 201), job.id);
});

test('S3.AC-11 (d) a lost answer can be fetched again', async () => {
  const { job, text } = await fiveHundred();
  const sent = is(await importCsv(w.jordan, text, job.id), 201);
  const latest = is(await w.jordan.get('/candidates/import-csv/latest'), 200);
  assert.deepEqual([latest.batch_id, latest.total_rows, latest.created_count, latest.reused_count, latest.skipped_count, latest.rows.length], [sent.batch_id, 500, 400, 75, 25, 500]);
  assert.deepEqual(latest.rows.map((x: any) => [x.row, x.outcome]), sent.rows.map((x: any) => [x.row, x.outcome]));
  const other = await w.priya.get('/candidates/import-csv/latest');
  assert.ok(other.status === 404 || other.body.batch_id !== sent.batch_id, 'each recruiter sees their own last import');
});

test('S3.AC-12 CSV file rules', async () => {
  const was = await totals();
  const refused = {
    a: (line('Name', 'Email') + '\n' + line('Big File', 'big@example.in') + ',').padEnd(2_000_001, 'x'),
    b: [line('Name', 'Email'), ...Array.from({ length: 2001 }, (_, i) => line(`Row ${i}`, `row${i}@example.in`))].join('\n'),
    c: [line('Email', 'Phone'), line('noname@example.in', '+919811111111')].join('\n'),
    d: [line('Name', 'Email'), line('Jos� Ortiz', 'jose@example.in')].join('\n'),
    g: [line('Name', 'Full name', 'Email'), line('Asha', 'Asha Rao', 'asha.g@example.in')].join('\n'),
  };
  assert.equal(refused.a.length, 2_000_001);
  for (const [k, text] of Object.entries(refused)) {
    const r = is(await importCsv(w.jordan, text), 400, 'INC_CAND_003');
    assert.ok(r.error.message.length > 10, `(${k}) says why`);
  }
  assert.deepEqual(await totals(), was, 'nothing is saved');

  const e = is(await importCsv(w.jordan, '﻿' + [line('Name', 'Email', 'Department'), line('Uma Shah', 'uma@example.in', 'Sales'), line('Vik Rao', 'vik@example.in', 'Ops'), line('Uma Shah', 'uma@example.in', 'Sales')].join('\n')), 201);
  const eRows = await rows(w.north, 'SELECT row_number, outcome, candidate_id FROM candidate_import_rows WHERE batch_id = $1 ORDER BY row_number', [e.batch_id]);
  assert.deepEqual(eRows.map((x) => x.outcome), ['created', 'created', 'reused']);
  assert.equal(eRows[2].candidate_id, eRows[0].candidate_id);
  const eb = (await rows(w.north, 'SELECT * FROM candidate_import_batches WHERE id = $1', [e.batch_id]))[0];
  assert.deepEqual([eb.created_count, eb.reused_count, await count(w.north, 'applications', 'candidate_id = ANY($1)', [eRows.map((x) => x.candidate_id)])], [2, 1, 0]);

  const f = is(await importCsv(w.jordan, [line('First name', ' Last name', ' Email', ' Company name', ' Expected CTC'), line('Neha', 'Gupta', 'neha.g@example.in', 'Acme', '18')].join('\n')), 201);
  const [fRow] = await rows(w.north, 'SELECT r.outcome, c.full_name, c.total_experience_yrs FROM candidate_import_rows r JOIN candidates c ON c.id = r.candidate_id WHERE r.batch_id = $1', [f.batch_id]);
  assert.deepEqual(fRow, { outcome: 'created', full_name: 'Neha Gupta', total_experience_yrs: null });
});

test('S3.AC-29 import logs carry no candidate data', async () => {
  const people = Array.from({ length: 7 }, (_, i) => [`Zoya Fernandes${i}`, `zoya${i}@private.example`, `+9197770000${i}${i}`]);
  const bad = [['Omar Siddiqui', 'omar-at-private.example', '+919666000001'], ['', 'nameless@private.example', '+919666000002'], ['Lata Menon', 'lata@private.example', '12345']];
  const text = [line('Name', 'Email', 'Phone'), ...[...people, ...bad].map((p) => line(...p))].join('\n');
  const { out, lines } = await logged(() => importCsv(w.jordan, text));
  const r = is(out, 201);
  for (const l of lines) {
    for (const value of [...people, ...bad].flat().filter((v) => v.length > 5)) assert.ok(!l.includes(value), `a log line holds "${value}": ${l}`);
  }
  for (const l of lines.filter((x) => /"row"\s*:/.test(x))) {
    const e = JSON.parse(l);
    assert.deepEqual([e.batch_id, typeof e.row, typeof e.outcome], [r.batch_id, 'number', 'string'], l);
  }
});
