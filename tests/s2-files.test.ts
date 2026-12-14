import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { serve } from '@hono/node-server';
import { app, closeDb, dataDir, documents, file, history, is, JD, job, MB, newJob, pdf, start, type World } from './support.ts';

let w: World, server: any, port: number;
before(async () => {
  w = await start();
  // Two cases need a real connection: what matters is when the server stops reading.
  port = await new Promise((r) => { server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (i) => r(i.port)); });
});
after(async () => { server.close(); await closeDb(); });

const HEAD = '--cut\r\nContent-Disposition: form-data; name="file"; filename="jd.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\n';
/** Sends a body in pieces with no Content-Length. Without `finish` the upload is left hanging, as a slow sender would. */
function stream(path: string, pieces: string[], finish: boolean) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path: `/v1${path}`, method: 'POST', headers: { cookie: w.jordan.cookie, 'content-type': 'multipart/form-data; boundary=cut', 'transfer-encoding': 'chunked' } });
    const late = setTimeout(() => { r.destroy(); reject(new Error('no answer while the upload was still coming in')); }, 10_000);
    r.on('response', (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { clearTimeout(late); r.destroy(); resolve({ status: res.statusCode!, body: JSON.parse(b) }); }); });
    r.on('error', (e) => { clearTimeout(late); reject(e); });
    for (const p of pieces) r.write(p);
    if (finish) r.end();
  });
}

test('S2.AC-1 a job and its file are saved, logged and kept inside the company', async () => {
  const fields = { title: 'Platform Engineer', jd_raw_text: JD, must_have_skills: ['nodejs', 'Postgres'], nice_to_have_skills: ['Docker'], benchmark_score: 80, positions_target: 3, status: 'open' };
  const j = is(await w.jordan.post('/jobs', fields), 201), saved = await job(w.jordan, j.id);
  assert.deepEqual([saved.title, saved.jd_raw_text, saved.must_have_skills, saved.nice_to_have_skills, saved.benchmark_score, saved.positions_target],
    ['Platform Engineer', JD, ['Node.js', 'PostgreSQL'], ['Docker'], 80, 3]);
  assert.deepEqual((await history(w.north, 'job', j.id)).map((l) => [l.action, l.actor_name]), [['created', 'Jordan Lee']]);

  const doc = is(await w.jordan.send(`/jobs/${j.id}/documents`, file('jd.pdf', pdf('We need a platform engineer who knows Kafka.', MB))), 201);
  is(await w.jordan.send(`/jobs/${j.id}/documents`, file('big.pdf', pdf('Too big.', 12 * MB))), 400, 'INC_JOB_002');
  is(await w.jordan.send(`/jobs/${j.id}/documents`, file('setup.exe', 'MZ'.padEnd(MB, ' '))), 400, 'INC_JOB_002');
  const rows = await documents(w.north, j.id);
  assert.deepEqual(rows.map((d) => [d.id, d.file_name, d.file_size_bytes, d.mime_type]), [[doc.id, 'jd.pdf', MB, 'application/pdf']]);
  assert.ok(rows[0].s3_key.startsWith(`${w.north}/`), rows[0].s3_key);
  is(await w.jordan.get(`/job-documents/${doc.id}`), 200);
  is(await w.avery.get(`/job-documents/${doc.id}`), 403, 'INC_AUTH_002');
  is(await w.farah.get(`/job-documents/${doc.id}`), 404);
});

test('S2.AC-10 a file is checked before it is read', async () => {
  const j = await newJob(w.jordan, { jd_raw_text: undefined, status: 'draft', rounds: [] }), path = `/jobs/${j.id}/documents`;
  const twelve = [HEAD, ...Array.from({ length: 12 }, () => ' '.repeat(MB))];
  const big = await stream(path, twelve, false);
  assert.deepEqual([big.status, big.body.error.code], [400, 'INC_JOB_002'], 'refused before the sender has finished');
  const cut = await stream(path, [HEAD, 'half a file'], true);
  assert.deepEqual([cut.status, cut.body.error.code], [400, 'INC_JOB_002']);
  is(await w.jordan.send(path, file('renamed.pdf', 'MZ not a pdf at all')), 400, 'INC_JOB_002');
  const folder = join(dataDir, 'files', w.north, 'jobs', j.id);
  assert.deepEqual([existsSync(folder) ? readdirSync(folder) : [], await documents(w.north, j.id)], [[], []]);

  is(await w.jordan.send(path, file('scan.pdf', pdf())), 201);
  assert.deepEqual((await documents(w.north, j.id)).map((d) => [d.file_name, d.parse_status]), [['scan.pdf', 'failed']]);
  const now = await job(w.jordan, j.id);
  assert.ok(!now.jd_raw_text);
  assert.deepEqual([now.status, now.version, now.must_have_skills], ['draft', 1, []]);
});
