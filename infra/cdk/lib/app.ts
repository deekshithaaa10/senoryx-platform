import { join } from 'node:path';
import { type App, type Stack, Tags } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { AuthStack } from './auth-stack.ts';
import { CoreApiStack } from './core-api-stack.ts';
import { ENVIRONMENTS, type EnvName, REGION } from './environments.ts';
import { IntelligentLayerStack } from './intelligent-layer-stack.ts';
import { NetworkDbStack } from './network-db-stack.ts';
import { ObservabilityStack } from './observability-stack.ts';
import { MigrationsStack, WorkersQueuesStack } from './workers-queues-stack.ts';

export { ENVIRONMENTS, type EnvName } from './environments.ts';
export interface BuildOptions {
  /** Function code. Defaults to the bundles that `npm run c1:build` writes to infra/cdk/dist. */
  code?: { api: lambda.Code; worker: lambda.Code; migrator: lambda.Code };
  /** Where alarms and budget alerts are emailed. */
  alertEmail?: string;
}

const dist = (name: string) => lambda.Code.fromAsset(join(import.meta.dirname, '..', 'dist', name));

/** All stacks for one environment. Stack names start with Senoryx-<Label>-, for example Senoryx-Staging-CoreApi. */
export function buildEnvironment(app: App, name: EnvName, opts: BuildOptions = {}): { stacks: Stack[] } {
  const s = ENVIRONMENTS[name];
  const props = { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: REGION }, terminationProtection: name === 'production' };
  const id = (part: string) => `Senoryx-${s.label}-${part}`;
  const code = opts.code ?? { api: dist('api'), worker: dist('worker'), migrator: dist('migrator') };

  const net = new NetworkDbStack(app, id('NetworkDb'), s, props);
  const auth = new AuthStack(app, id('Auth'), s, props);
  const ai = new IntelligentLayerStack(app, id('IntelligentLayer'), props);
  const base = { net, ai, s, env: name };
  const migrations = new MigrationsStack(app, id('Migrations'), { ...base, code: code.migrator }, props);
  const api = new CoreApiStack(app, id('CoreApi'), { ...base, code: code.api }, props);
  const workers = new WorkersQueuesStack(app, id('WorkersQueues'), { ...base, code: code.worker }, props);
  const watch = new ObservabilityStack(app, id('Observability'), { s, api, workers, migrations, alertEmail: opts.alertEmail }, props);

  const stacks = [net, auth, ai, migrations, api, workers, watch];
  for (const st of stacks) { Tags.of(st).add('project', 'senoryx'); Tags.of(st).add('environment', name); }
  return { stacks };
}
