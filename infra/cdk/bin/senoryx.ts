// CDK entry point. Run from the project root:
//   npx cdk synth --app "npx tsx infra/cdk/bin/senoryx.ts" --output infra/cdk/cdk.out
import { App } from 'aws-cdk-lib';
import { buildEnvironment, ENVIRONMENTS, type EnvName } from '../lib/app.ts';

const app = new App({ context: { '@aws-cdk/core:checkSecretUsage': true, '@aws-cdk/aws-iam:minimizePolicies': true, '@aws-cdk/core:defaultCrossStackReferences': 'strong' } });
const alertEmail = (app.node.tryGetContext('alertEmail') as string | undefined) ?? process.env.ALERT_EMAIL;
// `-c env=staging` builds one environment; by default all three are built.
const only = app.node.tryGetContext('env') as EnvName | undefined;
for (const name of Object.keys(ENVIRONMENTS) as EnvName[]) if (!only || only === name) buildEnvironment(app, name, { alertEmail });
app.synth();
