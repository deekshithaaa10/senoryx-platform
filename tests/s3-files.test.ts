import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { app, closeDb, file, history, is, MB, pdf, start, type World } from './support.ts';
import { documentsOf, onDisk, person, storedFor } from './support-s3.ts';

let w: World;
before(async () => { w = await start(); });
after(closeDb);

const exe = (size: number) => 'MZ\x90\x00\x03\x00\x00\x00' + '\x00'.repeat(size - 8);

test('S3.AC-20 resumes are checked before they are stored, and downloaded only inside the company', async () => {
  const c1 = await person(w.jordan), upload = (f: File) => w.jordan.send(`/candidates/${c1.id}/documents`, f);
  const good = pdf('Backend engineer with Node.js', MB);
  const audit = (await history(w.north, 'candidate', c1.id)).length;
  is(await upload(file('resume.pdf', good)), 201);
  const [doc] = await documentsOf(w.north, c1.id);
  assert.ok(doc.s3_key.startsWith(`${w.north}/candidates/${c1.id}/`), doc.s3_key);
  assert.deepEqual([doc.is_primary, doc.parse_status], [true, 'pending']);
  assert.equal(readFileSync(onDisk(doc.s3_key), 'latin1'), good);
  assert.equal((await history(w.north, 'candidate', c1.id)).length, audit + 1);

  const files = storedFor(w.north, c1.id);
  for (const f of [file('big.pdf', pdf('Too big', 12 * MB)), file('setup.exe', exe(MB)), file('resume.pdf', exe(MB))]) {
    is(await upload(f), 400, 'INC_CAND_009');
  }
  assert.deepEqual([storedFor(w.north, c1.id), (await documentsOf(w.north, c1.id)).length], [files, 1], 'nothing more is stored');

  // A sender that never says how big the file is, and stops sending after 11 MB: refused at 10 MB, without waiting for the rest.
  const boundary = 's3boundary', head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="endless.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\n`;
  const chunk = new Uint8Array(MB).fill(32);
  let sent = 0;
  const body = new ReadableStream({ pull(ctl) { if (sent === 0) ctl.enqueue(new TextEncoder().encode(head)); if (sent++ < 11) ctl.enqueue(chunk); else return new Promise(() => {}); } });
  const stalled = app.request(`/v1/candidates/${c1.id}/documents`, { method: 'POST', body, duplex: 'half', headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, cookie: w.jordan.cookie } } as RequestInit);
  const res = await Promise.race([stalled, new Promise<null>((ok) => setTimeout(() => ok(null), 10_000))]);
  assert.ok(res, 'answered without waiting for the rest of the file');
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'INC_CAND_009');

  const seen = (await history(w.north, 'candidate', c1.id)).length;
  const got = await w.jordan.get(`/candidate-documents/${doc.id}`);
  assert.equal(got.status, 200);
  assert.equal((await history(w.north, 'candidate', c1.id)).length, seen + 1, 'the download is recorded');
  is(await w.farah.get(`/candidate-documents/${doc.id}`), 404, 'INC_CAND_002');
});
