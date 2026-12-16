// Keeps one copy of the app ready while `sdd eval` goes through the cases of innoclique-jd-questions-v1, for
// predict-jd.mjs. Only this computer can reach it. It answers one case at a time, so the time of a case is its own. It
// stops 30 seconds after the last case, and as soon as a source file changes or a case comes with other settings, so old
// code or old settings are never scored.
import { readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fingerprint } from './jd-settings.mjs';

const born = Date.now(), mine = fingerprint();
const changed = () => ['services', 'packages', 'db/migrations', 'tests/evals'].some((dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .some((f) => f.isFile() && /\.(?:ts|mjs|sql|json)$/.test(f.name) && (dir !== 'tests/evals' || f.name.includes('jd')) && !/node_modules/.test(f.parentPath)
    && statSync(join(f.parentPath, f.name)).mtimeMs > born));

let ready: Promise<{ run(id: string): Promise<unknown> }>, turn: Promise<unknown> = Promise.resolve(), waiting = 0, stale = false, rest: NodeJS.Timeout | undefined;
const server = createServer(async (req, res) => {
  if (stale || req.headers['x-jd-eval-settings'] !== mine || changed()) {
    // predict-jd.mjs tries again, and starts a fresh copy once this one has gone.
    stale = true;
    server.close();
    res.statusCode = 503;
    res.end('restarting', () => { if (!waiting) process.exit(0); });
    return;
  }
  clearTimeout(rest);
  waiting++;
  const id = decodeURIComponent((req.url ?? '/').slice(1));
  const next = turn.then(async () => (await ready).run(id));
  turn = next.catch(() => {});
  let status = 200, text: string;
  try {
    // Plain letters only, because the sdd tool may read this with another character set.
    text = JSON.stringify(await next).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  } catch (err: any) { status = 500; text = String(err?.message ?? err); }
  res.statusCode = status;
  res.end(text, () => {
    if (--waiting) return;
    if (stale) process.exit(0);
    rest = setTimeout(() => process.exit(0), 30_000);
  });
});
server.once('error', () => process.exit(0)); // another copy is already there
server.listen(Number(process.env.JD_EVAL_PORT ?? 47915), '127.0.0.1', () => {
  ready = import('./jd-questions.ts').then((m) => m.startJdEval());
  ready.catch(() => {});
});
