// C1: the AWS setup, checked from the generated CloudFormation templates. Nothing is deployed and no AWS
// account is needed. Function code is replaced by a one-line stub so the test does not have to build the app.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App, type Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { buildEnvironment, ENVIRONMENTS, type EnvName } from '../infra/cdk/lib/app.ts';

const NAMES: EnvName[] = ['dev', 'staging', 'production'];
const stub = lambda.Code.fromInline('exports.handler = async () => ({ statusCode: 200 })');

function synth(name: EnvName) {
  const built = buildEnvironment(new App(), name, { code: { api: stub, worker: stub, migrator: stub } });
  const templates = built.stacks.map((s: Stack) => ({ stack: s, t: Template.fromStack(s), json: Template.fromStack(s).toJSON() }));
  const resources = (type: string) => templates.flatMap(({ json }) => Object.entries<any>(json.Resources ?? {}).filter(([, r]) => r.Type === type).map(([id, r]) => ({ id, ...r })));
  return { built, templates, resources };
}

for (const name of NAMES) {
  test(`C1.AC-1 ${name}: every stack is in ap-south-1 and the six stacks are there`, () => {
    const { built } = synth(name);
    assert.deepEqual(built.stacks.map((s) => s.region), built.stacks.map(() => 'ap-south-1'));
    const names = built.stacks.map((s) => s.stackName).sort();
    for (const part of ['NetworkDb', 'Auth', 'CoreApi', 'IntelligentLayer', 'WorkersQueues', 'Observability']) {
      assert.ok(names.some((n) => n.includes(part) && n.includes(ENVIRONMENTS[name].label)), `${part} stack for ${name}: ${names}`);
    }
  });

  test(`C1.AC-1 ${name}: the database is private, encrypted, protected from deletion and backed up`, () => {
    const { resources } = synth(name);
    const clusters = resources('AWS::RDS::DBCluster');
    assert.equal(clusters.length, 1);
    const c = clusters[0].Properties;
    assert.equal(c.StorageEncrypted, true);
    assert.ok(c.KmsKeyId, 'a KMS key, not the default one');
    assert.equal(c.DeletionProtection, true);
    assert.equal(c.Engine, 'aurora-postgresql');
    assert.ok(c.BackupRetentionPeriod >= (name === 'production' ? 7 : 1), `backup days: ${c.BackupRetentionPeriod}`);
    const instances = resources('AWS::RDS::DBInstance');
    assert.ok(instances.length >= 1);
    for (const i of instances) assert.notEqual(i.Properties.PubliclyAccessible, true);
    // The subnet group only uses subnets that have no route to the internet gateway.
    const groups = resources('AWS::RDS::DBSubnetGroup');
    assert.equal(groups.length, 1);
    assert.ok(JSON.stringify(groups[0].Properties.SubnetIds).match(/Private|Isolated/), JSON.stringify(groups[0].Properties.SubnetIds));
    assert.doesNotMatch(JSON.stringify(groups[0].Properties.SubnetIds), /Public/);
  });

  test(`C1.AC-1 ${name}: every bucket blocks public access and uses KMS`, () => {
    const { resources } = synth(name);
    const buckets = resources('AWS::S3::Bucket');
    assert.ok(buckets.length >= 1);
    for (const b of buckets) {
      assert.deepEqual(b.Properties.PublicAccessBlockConfiguration, { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true }, b.id);
      assert.equal(b.Properties.BucketEncryption?.ServerSideEncryptionConfiguration?.[0]?.ServerSideEncryptionByDefault?.SSEAlgorithm, 'aws:kms', b.id);
    }
  });

  test(`C1.AC-1 ${name}: only the migration function can read the database owner secret`, () => {
    const { templates, resources } = synth(name);
    const owner = resources('AWS::SecretsManager::Secret').filter((s) => /owner/i.test(s.Properties.Description ?? ''));
    const service = resources('AWS::SecretsManager::Secret').filter((s) => /non-owner|service login/i.test(s.Properties.Description ?? ''));
    assert.equal(owner.length, 1, 'one owner secret');
    assert.equal(service.length, 1, 'one service secret');
    const ownerId = owner[0].id;
    // Names the owner secret goes by: its id in its own stack, and the exports other stacks import.
    const aliases = new Set([ownerId]);
    for (const { json } of templates) for (const o of Object.values<any>(json.Outputs ?? {})) {
      if (JSON.stringify(o.Value).includes(ownerId) && o.Export?.Name) aliases.add(JSON.stringify(o.Export.Name));
    }
    const users: string[] = [];
    for (const { json } of templates) for (const [id, r] of Object.entries<any>(json.Resources ?? {})) {
      if (id === ownerId || r.Type === 'AWS::SecretsManager::SecretTargetAttachment' || r.Type === 'AWS::RDS::DBCluster' || r.Type === 'AWS::SecretsManager::RotationSchedule') continue;
      const text = JSON.stringify(r);
      if ([...aliases].some((a) => text.includes(a.startsWith('{') ? a.slice(1, -1) : a))) users.push(id);
    }
    assert.ok(users.length > 0, 'the migration function must be able to read it');
    for (const id of users) assert.match(id, /^Migrator/, `${id} must not use the owner secret`);
    // The API and the worker get the service login.
    const fns = resources('AWS::Lambda::Function').filter((f) => /^(Api|Worker)Function/.test(f.id));
    assert.equal(fns.length, 2);
    for (const f of fns) assert.ok(f.Properties.Environment?.Variables?.DB_SECRET_ARN, `${f.id} gets a database secret`);
  });

  test(`C1.AC-1 ${name}: there is a monthly budget alert`, () => {
    const { resources } = synth(name);
    const budgets = resources('AWS::Budgets::Budget');
    assert.equal(budgets.length, 1);
    const b = budgets[0].Properties;
    assert.equal(b.Budget.TimeUnit, 'MONTHLY');
    assert.equal(b.Budget.BudgetLimit.Amount, ENVIRONMENTS[name].monthlyBudgetUsd);
    assert.ok(b.NotificationsWithSubscribers.length >= 1);
    assert.ok(b.NotificationsWithSubscribers.every((n: any) => n.Subscribers.length >= 1));
  });

  test(`C1.AC-1 ${name}: functions run on ARM64 Node.js 22 with tracing, and logs are kept a limited time`, () => {
    const { resources } = synth(name);
    const fns = resources('AWS::Lambda::Function').filter((f) => /^(Api|Worker|Migrator)Function/.test(f.id));
    assert.equal(fns.length, 3);
    for (const f of fns) {
      assert.deepEqual(f.Properties.Architectures, ['arm64'], f.id);
      assert.equal(f.Properties.Runtime, 'nodejs22.x', f.id);
      assert.equal(f.Properties.TracingConfig?.Mode, 'Active', f.id);
      assert.ok(f.Properties.VpcConfig, `${f.id} runs inside the private network`);
    }
    const days = resources('AWS::Logs::LogGroup').map((g) => g.Properties.RetentionInDays);
    assert.ok(days.length >= 3);
    assert.ok(days.every((d) => d === (name === 'production' ? 30 : 14)), JSON.stringify(days));
  });

  test(`C1.AC-1 ${name}: alarms go to a topic, and the worker runs every minute`, () => {
    const { resources } = synth(name);
    assert.ok(resources('AWS::CloudWatch::Alarm').length >= 3);
    for (const a of resources('AWS::CloudWatch::Alarm')) assert.ok(a.Properties.AlarmActions?.length, `${a.id} notifies someone`);
    const rules = resources('AWS::Events::Rule');
    assert.ok(rules.some((r) => r.Properties.ScheduleExpression === 'rate(1 minute)'));
    assert.ok(resources('AWS::SQS::Queue').length >= 1, 'a dead-letter queue for failed runs');
  });
}

test('C1.AC-1 production keeps at least 7 days of continuous backup and two NAT gateways', () => {
  const { resources } = synth('production');
  assert.ok(resources('AWS::RDS::DBCluster')[0].Properties.BackupRetentionPeriod >= 7);
  assert.equal(resources('AWS::EC2::NatGateway').length, 2);
});
