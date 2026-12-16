// `sdd eval run innoclique-match-score-v1` runs this once for each case: node tests/evals/predict-match.mjs <case id>.
// It prints the answer as one line of JSON. Starting the app takes seconds, so one copy (match-server.ts) answers a
// whole run; the first case starts it. Cases wait their turn there, so this waits as long as it takes (node:http has
// no time limit of its own; the sdd tool's timeout_s still applies).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const id = process.argv[2] ?? '', port = Number(process.env.EVAL_MATCH_PORT ?? 47923);
// The same as fingerprint() in match-score.ts: the MATCH_* settings, and only whether each key is set.
const KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'AWS_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_REGION'];
const env = process.env, settings = createHash('sha256').update(JSON.stringify([
  Object.keys(env).filter((k) => k.startsWith('MATCH_')).sort().map((k) => [k, env[k]]), KEYS.map((k) => Boolean(env[k])),
])).digest('hex').slice(0, 16);

const ask = () => new Promise((done) => {
  const r = request({ host: '127.0.0.1', port, path: `/${encodeURIComponent(id)}`, headers: { 'x-match-settings': settings } }, (res) => {
    let text = '';
    res.setEncoding('utf8').on('data', (c) => { text += c; }).on('end', () => done({ status: res.statusCode, text }));
  });
  r.on('error', () => done(null)).end();
});

const until = Date.now() + 240_000;
while (Date.now() < until) {
  const r = await ask();
  if (r && r.status !== 409) {
    if (r.status === 200) console.log(r.text); else console.error(r.text);
    process.exit(r.status === 200 ? 0 : 1);
  }
  // Nobody there, or an old server that is stopping. When several cases start at once, the first new server to open
  // the address stays and the others stop by themselves.
  if (!r) spawn(process.execPath, ['--import', 'tsx', 'tests/evals/match-server.ts'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  await wait(2000);
}
console.error('The match-score eval server did not start.');
process.exit(1);
