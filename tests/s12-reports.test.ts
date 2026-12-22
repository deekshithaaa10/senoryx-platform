// Spec S12: Reports numbers, usage cost, PDF and date filter. Each test runs in a new organization (section 10).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as format from '../apps/web/lib/format.ts';
import { closeDb, is, signIn, start, type World } from './support.ts';
import { addInterview, addJob, addPerson, addScorecard, addUsage, audits, ist, newOrg, rows } from './support-s12.ts';

// Read through the module, so a missing helper fails one test and not the whole file (as tests/b1-report-pass-mark.test.ts does).
const web = format as any;
const STAGES = ['applied', 'shortlisted', 'screening', 'interview', 'reviewed', 'offer', 'hired'];
const RANGE = 'from=2026-10-01&to=2026-12-21';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

test('S12.AC-1 the summary takes a start and an end date, and refuses wrong ones with a message and no audit row', async () => {
  const o = await newOrg(w.platform), before = (await audits(o.tenant)).length;
  const ok = is(await o.recruiter.get(`/reports/summary?${RANGE}`), 200);
  assert.deepEqual(ok.range, { from: '2026-10-01', to: '2026-12-21', group: 'week' });
  for (const [query, message] of [
    ['from=2026-02-30&to=2026-03-01', 'Write dates as YYYY-MM-DD.'],
    ['from=2026-10-01', 'Give both a start and an end date.'],
    ['from=2026-12-21&to=2026-10-01', 'The start date must be on or before the end date.'],
    ['from=2025-01-01&to=2026-12-21', 'Choose at most 366 days.'],
  ]) assert.equal(is(await o.recruiter.get(`/reports/summary?${query}`), 400, 'INC_SYS_001').error.message, message, query);
  assert.equal((await audits(o.tenant)).length, before, 'looking at numbers writes no audit row');
});

test('S12.AC-2 the figures count only the chosen dates, with the edges in India time, and the chosen job', async () => {
  const o = await newOrg(w.platform), J = await addJob(o.tenant, 'Report Engineer'), K = await addJob(o.tenant, 'Data Analyst');
  const first = await addPerson(o.tenant, { added: ist('2026-10-01', '00:00'), job: J, stage: 'applied' });
  await addPerson(o.tenant, { added: ist('2026-11-15'), job: J, stage: 'shortlisted' });
  await addPerson(o.tenant, { added: ist('2026-12-21', '23:59'), job: J, stage: 'hired' });
  await addPerson(o.tenant, { added: ist('2026-09-30', '23:59'), job: J, stage: 'applied' });
  await addPerson(o.tenant, { added: ist('2026-12-22', '00:00'), job: J, stage: 'applied' });
  await addPerson(o.tenant, { added: ist('2026-11-01'), job: K, stage: 'rejected' });
  await addInterview(o.tenant, first.application, o.interviewerId, 'completed', ist('2026-10-01', '00:00'));
  await addInterview(o.tenant, first.application, o.interviewerId, 'cancelled', ist('2026-11-02', '10:00'));
  await addInterview(o.tenant, first.application, o.interviewerId, 'completed', ist('2026-12-22', '00:00'));

  const forJ = is(await o.recruiter.get(`/reports/summary?${RANGE}&job_id=${J}`), 200);
  assert.equal(forJ.funnel.total, 3);
  assert.deepEqual(forJ.funnel.stages, STAGES.map((stage) => ({ stage, now: ['applied', 'shortlisted', 'hired'].includes(stage) ? 1 : 0 })));
  assert.deepEqual([forJ.funnel.rejected, forJ.funnel.withdrawn], [0, 0]);

  const all = is(await o.recruiter.get(`/reports/summary?${RANGE}`), 200);
  assert.deepEqual([all.funnel.total, all.funnel.rejected], [4, 1]);
  for (const d of [forJ, all]) assert.deepEqual(d.interviewers.map((i: any) => [i.interviewer, i.interviews]), [['Avery Test', 1]], 'the interviewers ignore the job');
});

test('S12.AC-3 interviews are grouped by week for 92 days or fewer, and by month for longer ranges', async () => {
  const o = await newOrg(w.platform), J = await addJob(o.tenant, 'Report Engineer');
  const p = await addPerson(o.tenant, { added: ist('2026-09-01'), job: J });
  await addInterview(o.tenant, p.application, o.interviewerId, 'completed', ist('2026-10-05', '10:00'));
  await addInterview(o.tenant, p.application, o.interviewerId, 'no_show', ist('2026-10-06', '10:00'));
  await addInterview(o.tenant, p.application, o.interviewerId, 'completed', ist('2026-11-20', '10:00'));

  const weeks = is(await o.recruiter.get('/reports/summary?from=2026-10-01&to=2026-12-31'), 200);
  assert.equal(weeks.range.group, 'week');
  const mondays = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 8, 28 + 7 * i)).toISOString().slice(0, 10));
  assert.deepEqual(weeks.periods, mondays.map((start) => ({ start, completed: start === '2026-10-05' || start === '2026-11-16' ? 1 : 0, missed: start === '2026-10-05' ? 1 : 0 })));
  assert.deepEqual([mondays[0], mondays[13]], ['2026-09-28', '2026-12-28']);

  const months = is(await o.recruiter.get('/reports/summary?from=2026-09-01&to=2026-12-31'), 200);
  assert.equal(months.range.group, 'month');
  assert.deepEqual(months.periods, [
    { start: '2026-09-01', completed: 0, missed: 0 }, { start: '2026-10-01', completed: 1, missed: 1 },
    { start: '2026-11-01', completed: 1, missed: 0 }, { start: '2026-12-01', completed: 0, missed: 0 },
  ]);
  assert.equal(weeks.weeks, undefined, 'periods replace weeks');
});

test('S12.AC-4 org admins see spending by month and kind in rupees, through aiUsage', async () => {
  const o = await newOrg(w.platform);
  await addUsage(o.tenant, 'llm_inference', 10.125, ist('2026-11-30', '23:30'));
  await addUsage(o.tenant, 'ai_voice', 2.5, ist('2026-12-01', '00:10'));
  await addUsage(o.tenant, 'llm_inference', 7, ist('2026-12-01', '00:10'));

  assert.deepEqual(is(await o.admin.get('/reports/usage?from=2026-11-01&to=2026-12-31'), 200), {
    range: { from: '2026-11-01', to: '2026-12-31' }, total_inr: '19.63', unpriced_records: 0,
    months: [
      { month: '2026-11', total_inr: '10.13', kinds: [{ kind: 'llm_inference', inr: '10.13' }] },
      { month: '2026-12', total_inr: '9.50', kinds: [{ kind: 'llm_inference', inr: '7.00' }, { kind: 'ai_voice', inr: '2.50' }] },
    ],
  });
  assert.equal(web.rupees('1200.00'), '₹1,200.00');
  assert.equal(web.rupees('0.00'), '₹0.00');
  assert.equal(web.rupees(123456.5), '₹1,23,456.50');
});

test('S12.AC-5 amounts are rounded from their own sums, and records without a price are counted but not added', async () => {
  const o = await newOrg(w.platform);
  await addUsage(o.tenant, 'transcription', null, ist('2026-08-10'));
  await addUsage(o.tenant, 'transcription', null, ist('2026-08-10'));
  await addUsage(o.tenant, 'llm_inference', 4, ist('2026-08-10'));
  await addUsage(o.tenant, 'ai_voice', 2.675, ist('2026-07-10'));
  for (const month of ['04', '05', '06']) await addUsage(o.tenant, 'llm_inference', 0.005, ist(`2026-${month}-10`));

  const august = is(await o.admin.get('/reports/usage?from=2026-08-01&to=2026-08-31'), 200);
  assert.deepEqual([august.total_inr, august.unpriced_records], ['4.00', 2]);
  assert.equal(is(await o.admin.get('/reports/usage?from=2026-07-01&to=2026-07-31'), 200).total_inr, '2.68');
  const spring = is(await o.admin.get('/reports/usage?from=2026-04-01&to=2026-06-30'), 200);
  assert.deepEqual(spring.months.map((m: any) => m.total_inr), ['0.01', '0.01', '0.01']);
  assert.equal(spring.total_inr, '0.02');

  const file = is(await o.admin.get('/reports/export?type=usage&from=2026-08-01&to=2026-08-31'), 200);
  assert.deepEqual(rows(file).at(-1), ['Not priced', '', '2 records']);
});

test('S12.AC-7 the CSV downloads follow the dates and the job, and each one is written to the activity history', async () => {
  const o = await newOrg(w.platform), J = await addJob(o.tenant, 'Report Engineer');
  const c1 = await addPerson(o.tenant, { name: 'Chitra One', added: ist('2026-11-03'), job: J, stage: 'applied' });
  const c2 = await addPerson(o.tenant, { name: 'Chetan Two', added: ist('2026-09-02'), job: J, stage: 'applied' });
  await addPerson(o.tenant, { name: 'Charu Three', added: ist('2026-08-01'), job: J, applied: ist('2026-11-10'), stage: 'shortlisted' });
  await addScorecard(o.tenant, await addInterview(o.tenant, c1.application, o.interviewerId, 'completed', ist('2026-11-04', '10:00')), o.interviewerId, ist('2026-11-04', '15:00'));
  await addScorecard(o.tenant, await addInterview(o.tenant, c2.application, o.interviewerId, 'completed', ist('2026-09-03', '10:00')), o.interviewerId, ist('2026-09-03', '15:00'));
  await addUsage(o.tenant, 'llm_inference', 3, ist('2026-11-05'));

  const files: Record<string, string> = {};
  for (const type of ['scorecards', 'candidates', 'funnel', 'usage']) {
    const r = await o.admin.get(`/reports/export?type=${type}&${RANGE}`);
    assert.equal(r.status, 200, `${type}: ${JSON.stringify(r.body)}`);
    assert.equal(r.headers.get('content-disposition'), `attachment; filename="${type}-2026-10-01-to-2026-12-21.csv"`);
    files[type] = r.body;
  }
  assert.deepEqual(rows(files.scorecards).map((r) => r[0]), ['Chitra One']);
  assert.deepEqual(rows(files.candidates).map((r) => r[0]), ['Chitra One']);
  assert.deepEqual(rows(files.funnel), [...STAGES.map((s) => [s, s === 'applied' || s === 'shortlisted' ? '1' : '0']), ['rejected', '0'], ['withdrawn', '0'], ['Total', '2']]);
  const usage = rows(files.usage);
  assert.equal(usage.length, 2, JSON.stringify(usage));
  assert.match(usage[0][0], /2026-11|Nov(ember)? 2026/);
  assert.deepEqual(usage[0].slice(1), ['AI text', '3.00']);
  assert.deepEqual(usage[1], ['Total', '', '3.00']);

  const forJ = await o.admin.get(`/reports/export?type=candidates&${RANGE}&job_id=${J}`);
  assert.equal(forJ.status, 200);
  assert.deepEqual(rows(forJ.body).map((r) => r[0]).sort(), ['Charu Three', 'Chitra One']);

  const exported = (await audits(o.tenant)).filter((a) => a.action === 'exported').map((a) => a.summary_text);
  assert.equal(exported.length, 5, JSON.stringify(exported));
  for (const [i, type] of ['scorecards', 'candidates', 'funnel', 'usage', 'candidates'].entries()) {
    for (const part of [type, 'CSV', '1 Oct 2026 to 21 Dec 2026']) assert.ok(exported[i].includes(part), `${exported[i]} lacks ${part}`);
  }
  assert.ok(exported.includes('Exported the funnel report as CSV, 1 Oct 2026 to 21 Dec 2026'), JSON.stringify(exported));
});

test('S12.AC-8 old callers that send only days, or nothing, keep working with the fields Copilot reads', async () => {
  const o = await newOrg(w.platform), J = await addJob(o.tenant, 'Report Engineer');
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const recent = await addPerson(o.tenant, { added: ago(10), job: J });
  await addPerson(o.tenant, { added: ago(40), job: J });
  await addInterview(o.tenant, recent.application, o.interviewerId, 'completed', ago(5));

  for (const [query, total] of [['?days=30', 1], ['?days=14', 1], ['', 2], ['?days=abc', 2]] as const) {
    const d = is(await o.recruiter.get(`/reports/summary${query}`), 200);
    assert.equal(d.funnel.total, total, query);
    assert.deepEqual(Object.keys(d.funnel).sort(), ['rejected', 'stages', 'total', 'withdrawn'], query);
    assert.deepEqual(Object.keys(d.funnel.stages[0]).sort(), ['now', 'stage'], query);
    assert.equal(d.interviewers.length, 1, query);
    for (const field of ['interviewer', 'interviews', 'feedback_given', 'avg_score']) assert.ok(field in d.interviewers[0], `${query}: ${field}`);
    assert.equal(d.range?.to, format.isoDay(), `${query}: the range ends today in India time`);
  }
});

test('S12.AC-9 each organization sees only its own numbers, only org admins see spending, and wrong jobs are refused', async () => {
  const A = await newOrg(w.platform), B = await newOrg(w.platform, 'Bela Other');
  const jobA = await addJob(A.tenant, 'Report Engineer'), jobB = await addJob(B.tenant, 'Other Job');
  const a1 = await addPerson(A.tenant, { added: ist('2026-11-10'), job: jobA });
  await addPerson(A.tenant, { added: ist('2026-11-11'), job: jobA });
  await addInterview(A.tenant, a1.application, A.interviewerId, 'completed', ist('2026-11-12', '10:00'));
  await addUsage(A.tenant, 'llm_inference', 5, ist('2026-11-12'));
  const b1 = await addPerson(B.tenant, { added: ist('2026-11-10'), job: jobB });
  await addInterview(B.tenant, b1.application, B.interviewerId, 'completed', ist('2026-11-12', '10:00'));
  await addUsage(B.tenant, 'llm_inference', 99, ist('2026-11-12'));

  const sum = is(await A.admin.get(`/reports/summary?${RANGE}`), 200);
  assert.equal(sum.funnel.total, 2);
  assert.deepEqual(sum.interviewers.map((i: any) => [i.interviewer, i.interviews]), [['Avery Test', 1]]);
  assert.equal(is(await A.admin.get(`/reports/usage?${RANGE}`), 200).total_inr, '5.00');
  for (const type of ['interviewers', 'usage']) {
    const r = await A.admin.get(`/reports/export?type=${type}&${RANGE}`);
    assert.equal(r.status, 200, type);
    for (const other of ['Bela Other', '99.00']) assert.ok(!String(r.body).includes(other), `${type} shows ${other}`);
    assert.equal(r.headers.get('cache-control'), 'private, no-store', type);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', type);
  }

  const before = (await audits(A.tenant)).length;
  is(await A.recruiter.get(`/reports/usage?${RANGE}`), 403, 'INC_AUTH_002');
  is(await A.recruiter.get(`/reports/export?type=usage&${RANGE}`), 403, 'INC_AUTH_002');
  is(await A.recruiter.get(`/reports/summary?${RANGE}&job_id=${jobB}`), 404, 'INC_JOB_001');
  is(await A.recruiter.get(`/reports/export?type=funnel&${RANGE}&job_id=${jobB}`), 404, 'INC_JOB_001');
  is(await A.recruiter.get(`/reports/summary?${RANGE}&job_id=abc`), 400, 'INC_SYS_001');
  is(await A.recruiter.get(`/reports/export?type=funnel&${RANGE}&job_id=abc`), 400, 'INC_SYS_001');
  assert.equal((await audits(A.tenant)).length, before, 'refused calls write no audit row');

  for (const p of [`/reports/summary?${RANGE}`, `/reports/usage?${RANGE}`, `/reports/export?type=funnel&${RANGE}`]) is(await A.interviewer.get(p), 403, 'INC_AUTH_002');
  is(await (await signIn('alex@experts.example')).get(`/reports/summary?${RANGE}`), 403, 'INC_AUTH_002');
  is(await w.platform.get(`/reports/summary?${RANGE}`), 400, 'INC_TENANT_001');
});

test('S12.AC-10 a range with no data gives zeros and empty lists', async () => {
  const o = await newOrg(w.platform);
  const sum = is(await o.admin.get('/reports/summary?from=2026-01-01&to=2026-01-31'), 200);
  assert.equal(sum.funnel.total, 0);
  assert.deepEqual(sum.interviewers, []);
  assert.deepEqual(sum.periods, ['2025-12-29', '2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26'].map((start) => ({ start, completed: 0, missed: 0 })));
  assert.deepEqual(is(await o.admin.get('/reports/usage?from=2026-01-01&to=2026-01-31'), 200), {
    range: { from: '2026-01-01', to: '2026-01-31' }, total_inr: '0.00', unpriced_records: 0, months: [{ month: '2026-01', total_inr: '0.00', kinds: [] }],
  });
});
