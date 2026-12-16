// Releases one environment: migrate, then deploy, then check health. Each step runs only if the one
// before it worked, so a failed migration never reaches users and the running version keeps serving (C1 ERR-1).
//
//   npx tsx infra/cdk/release.ts staging       (the pipeline runs this; needs AWS credentials)
//
// Run with no AWS account, the steps are passed in, which is how tests/c1-release.test.ts checks the order.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export type Step = 'migrate' | 'deploy' | 'health';
export interface ReleaseOptions { env: string; steps: Record<Step, () => Promise<void>>; log?: (line: string) => void }

export class ReleaseError extends Error {
  constructor(readonly env: string, readonly step: Step, cause: unknown) {
    super(`${env}: ${step} failed: ${(cause as Error)?.message ?? cause}`, { cause });
  }
}

const ORDER: Step[] = ['migrate', 'deploy', 'health'];

export async function release(o: ReleaseOptions): Promise<{ env: string; finished: Step[] }> {
  const log = o.log ?? ((l: string) => console.log(l));
  const finished: Step[] = [];
  for (const step of ORDER) {
    log(`[${o.env}] ${step}…`);
    try { await o.steps[step](); } catch (e) {
      log(`[${o.env}] ${step} failed. Nothing after it ran${step === 'migrate' ? '; the running version is unchanged' : ''}.`);
      throw new ReleaseError(o.env, step, e);
    }
    finished.push(step);
  }
  log(`[${o.env}] released.`);
  return { env: o.env, finished };
}

// ---- The real steps, used by the pipeline ------------------------------------------------------------

const LABEL: Record<string, string> = { dev: 'Dev', staging: 'Staging', production: 'Prod' };
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell: process.platform === 'win32' });
const cdk = (...args: string[]) => sh('npx', ['cdk', '--app', 'npx tsx infra/cdk/bin/senoryx.ts', '--output', 'infra/cdk/cdk.out', '--require-approval', 'never', ...args]);
const output = (stack: string, key: string) =>
  sh('aws', ['cloudformation', 'describe-stacks', '--stack-name', stack, '--query', `Stacks[0].Outputs[?OutputKey=='${key}'].OutputValue`, '--output', 'text']).trim();

export function awsSteps(env: string): Record<Step, () => Promise<void>> {
  const label = LABEL[env];
  if (!label) throw new Error(`Unknown environment "${env}". Use dev, staging or production.`);
  const stack = (part: string) => `Senoryx-${label}-${part}`;
  return {
    // Shared resources and the migration function first, then run it. The API and worker stacks are untouched.
    async migrate() {
      cdk('deploy', '--exclusively', stack('NetworkDb'), stack('Auth'), stack('IntelligentLayer'), stack('Migrations'));
      const out = join(tmpdir(), `senoryx-migrate-${process.pid}.json`);
      const meta = JSON.parse(sh('aws', ['lambda', 'invoke', '--function-name', output(stack('Migrations'), 'MigratorFunctionName'), '--cli-read-timeout', '900', out]));
      const body = readFileSync(out, 'utf8');
      rmSync(out, { force: true });
      if (meta.FunctionError) throw new Error(`migration failed: ${body.slice(0, 2000)}`);
    },
    async deploy() { cdk('deploy', '--exclusively', stack('CoreApi'), stack('WorkersQueues'), stack('Observability')); },
    async health() {
      const url = `${output(stack('CoreApi'), 'ApiUrl')}/health`;
      for (let i = 1; ; i++) {
        const r = await fetch(url).catch((e) => ({ ok: false, status: e.message }) as const);
        if (r.ok) return;
        if (i === 10) throw new Error(`${url} answered ${r.status}`);
        await new Promise((res) => setTimeout(res, 6000));
      }
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = process.argv[2] ?? '';
  release({ env, steps: awsSteps(env) }).catch((e) => { console.error(e.message); process.exit(1); });
}
