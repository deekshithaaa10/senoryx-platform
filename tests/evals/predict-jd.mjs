// `sdd eval run innoclique-jd-questions-v1` runs this once for each case: node tests/evals/predict-jd.mjs <case id>.
// It prints the case's answer as one line of JSON. Starting the app takes seconds, so one copy (jd-server.ts) answers a
// whole run, and the first case starts it. Any JD id in the suite's inputs/manifest.json works too, to try it before
// labelling. The settings are environment variables, see the suite's README.
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { fingerprint } from './jd-settings.mjs';

const id = process.argv[2], port = Number(process.env.JD_EVAL_PORT ?? 47915), until = Date.now() + 15 * 60_000;
if (!id) { console.error('Usage: node tests/evals/predict-jd.mjs <case id>'); process.exit(2); }

const ask = () => new Promise((done) => {
  const req = request({ host: '127.0.0.1', port, path: `/${encodeURIComponent(id)}`, headers: { 'x-jd-eval-settings': fingerprint() } }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { body += c; });
    res.on('end', () => done({ status: res.statusCode, body }));
  });
  // No time limit here: a case waits its turn behind the others, and the sdd tool has its own limit.
  req.on('error', (err) => done({ status: 0, body: err.code ?? String(err) }));
  req.end();
});

while (Date.now() < until) {
  const r = await ask();
  if (r.status === 200) { console.log(r.body); process.exit(0); }
  if (r.body === 'ECONNREFUSED') {
    // When several cases start at once, the first copy to open the port stays and the others stop by themselves.
    spawn(process.execPath, ['--import', 'tsx', 'tests/evals/jd-server.ts'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    await wait(2000);
  } else if (r.status === 503 || r.status === 0) await wait(1000); // an old copy is stopping
  else { console.error(r.body); process.exit(1); }
}
console.error('The JD eval server did not answer within 15 minutes.');
process.exit(1);
