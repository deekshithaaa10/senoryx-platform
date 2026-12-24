// Keeps one Copilot ready while `sdd eval` goes through its cases, for predict.mjs. Only this computer can reach it. It
// stops 20 seconds after the last case, and at once when a source file has changed, so old code is never scored.
import { readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { SUITES, answerOf, casesOf } from './copilot.ts';
import { everydayCases, judge, tooLate } from './everyday.ts';

const born = Date.now(), changed = () => ['services', 'packages', 'db/migrations', 'tests/evals', 'sdd/evals'].some((dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .some((f) => f.isFile() && /\.(?:ts|mjs|sql|json|jsonl)$/.test(f.name) && !/node_modules|runs/.test(f.parentPath) && statSync(join(f.parentPath, f.name)).mtimeMs > born));

let copilot: ReturnType<typeof import('./app.ts').startCopilot>, turn: Promise<unknown> = Promise.resolve(), waiting = 0, rest: NodeJS.Timeout | undefined;
const server = createServer(async (req, res) => {
  if (changed()) process.exit(0); // predict.mjs starts a new one
  clearTimeout(rest); waiting++;
  const asked = (x: { id: string }) => `/${encodeURIComponent(x.id)}` === req.url, k = SUITES.flatMap(casesOf).find(asked), everyday = k ? undefined : everydayCases().find(asked);
  // One at a time, so that the time of a case is its own.
  const mine = turn.then(async () => {
    if (everyday) {
      if (tooLate()) throw new Error('The everyday questions are about today, so they are not asked between 21:00 and 01:00 in India.');
      const c = await copilot, h = await c.ask(everyday), v = judge(everyday, h, await c.values()), fields = Object.fromEntries((Object.keys(everyday.expected) as (keyof typeof v)[]).map((f) => [f, v[f]]));
      return { ...fields, why: v.why, model: h.model, cost_inr: h.inr, _meta: { latency_ms: h.body.ms } };
    }
    if (!k) throw new Error(`There is no case ${req.url}`);
    const h = await (await copilot).ask(k);
    return { ...answerOf(k, h), model: h.model, cost_inr: h.inr, _meta: { latency_ms: h.body.ms } };
  });
  turn = mine.catch(() => {});
  try {
    // Plain letters only, because the tool may read this with another character set.
    res.end(JSON.stringify(await mine).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  } catch (err) { res.statusCode = 500; res.end(String(err)); }
  if (!--waiting) rest = setTimeout(() => process.exit(0), 20_000);
});
server.once('error', () => process.exit(0)); // another one is already there
server.listen(Number(process.env.EVAL_PORT ?? 47913), '127.0.0.1', () => { copilot = import('./app.ts').then((m) => m.startCopilot()); copilot.catch(() => {}); });
