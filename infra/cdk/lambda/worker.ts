// The worker function. EventBridge starts it once a minute; one run does what `startWorkers()` does
// in a minute on a developer's machine: messages every second, then the sweeps once.
import { loadSecrets } from './secrets.ts';

const MESSAGE_WINDOW_MS = 50_000;

export const handler = async () => {
  await loadSecrets();
  const { relayOutbox, runJobs, sweep } = await import('../../../services/workers/index.ts');
  const { opsSweep } = await import('../../../services/intelligent/ops-agents-service.ts');
  const { indexSweep } = await import('../../../services/intelligent/search-index.ts');
  const { log } = await import('../../../packages/server-kit/log.ts');

  const failed: string[] = [];
  const once = async (name: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err: any) { failed.push(name); log('error', 'worker_failed', { name, message: err.message }); }
  };
  await once('sweep', sweep);
  await once('ops-agents', opsSweep);
  await once('search-index', indexSweep);
  const until = Date.now() + MESSAGE_WINDOW_MS;
  while (Date.now() < until) {
    await once('messages', async () => { await relayOutbox(); await runJobs(); });
    await new Promise((r) => setTimeout(r, 1000));
  }
  // A failed sweep fails the run, so the WorkerErrors alarm sees it.
  if (failed.length) throw new Error(`Background work failed: ${[...new Set(failed)].join(', ')}`);
  return { ok: true };
};
