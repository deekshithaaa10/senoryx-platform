// Keeps one app ready while `sdd eval` goes through the cases of innoclique-match-score-v1, for predict-match.mjs.
// Only this computer can reach it. It stops 20 seconds after the last case, at once when a source or input file has
// changed (so old code is never scored), and when a case arrives with other MATCH_* settings or keys than its own.
import { readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { SUITE, fingerprint, startMatch } from './match-score.ts';

const born = Date.now(), mine = fingerprint();
const changed = () => ['services', 'packages', 'db/migrations', 'tests/evals', `${SUITE}/inputs`].some((dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .some((f) => f.isFile() && /\.(?:ts|mjs|sql|json|txt)$/.test(f.name) && !/node_modules/.test(f.parentPath) && statSync(join(f.parentPath, f.name)).mtimeMs > born));

let ready: ReturnType<typeof startMatch>, turn: Promise<unknown> = Promise.resolve(), waiting = 0, rest: NodeJS.Timeout | undefined;
const server = createServer(async (req, res) => {
  if (req.headers['x-match-settings'] !== mine || changed()) {
    res.statusCode = 409;
    res.end('This server was started with other settings or older files. predict-match.mjs starts a new one.');
    return void setTimeout(() => process.exit(0), 50);
  }
  clearTimeout(rest); waiting++;
  const id = decodeURIComponent((req.url ?? '/').slice(1));
  // One case at a time, so the time and cost of a case are its own.
  const mine_ = turn.then(async () => (await ready).run(id));
  turn = mine_.catch(() => {});
  try {
    // Plain ASCII only, because the sdd tool may read this with another character set.
    res.end(JSON.stringify(await mine_).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  } catch (err: any) { res.statusCode = 500; res.end(String(err?.stack ?? err)); }
  if (!--waiting) rest = setTimeout(() => process.exit(0), 20_000);
});
server.once('error', () => process.exit(0)); // another one is already there
server.listen(Number(process.env.EVAL_MATCH_PORT ?? 47923), '127.0.0.1', () => { ready = startMatch(); ready.catch(() => {}); });
