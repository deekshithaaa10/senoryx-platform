// `sdd eval` runs this once for each case: node tests/evals/predict.mjs <case id>. It prints the answer as one line of JSON.
// Starting the app takes seconds, so one copy (server.ts) answers a whole run. The first case starts it. The everyday
// questions (v3) have a copy of their own, because the requests of the other sets change the data that they ask about.
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const id = process.argv[2], until = Date.now() + 150_000, port = Number(process.env.EVAL_PORT ?? 47913) + (id?.startsWith('v3-') ? 1 : 0), address = `http://127.0.0.1:${port}/${encodeURIComponent(id ?? '')}`;
while (Date.now() < until) {
  const r = await fetch(address).catch(() => null);
  if (r) {
    const text = await r.text();
    if (r.ok) console.log(text); else console.error(text);
    process.exit(r.ok ? 0 : 1);
  }
  // When several cases start at once, the first server to open the address stays and the others stop by themselves.
  spawn(process.execPath, ['--import', 'tsx', 'tests/evals/server.ts'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, EVAL_PORT: String(port) } }).unref();
  await wait(2000);
}
console.error('Copilot did not start.');
process.exit(1);
