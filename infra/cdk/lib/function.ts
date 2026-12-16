import { type Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import type { EnvName, EnvSettings } from './environments.ts';
import type { IntelligentLayerStack } from './intelligent-layer-stack.ts';
import { DB_NAME, type NetworkDbStack } from './network-db-stack.ts';

export interface StackInputs { net: NetworkDbStack; ai: IntelligentLayerStack; s: EnvSettings; env: EnvName; code: lambda.Code }
interface FnProps extends StackInputs { timeout: Duration; memory: number; dbSecret: secrets.ISecret; extra?: Record<string, string> }

/** Every function: Node.js 22 on ARM64, in the private network, traced, with a log group kept for a limited time. */
export function appFunction(scope: Construct, id: string, p: FnProps) {
  const logGroup = new logs.LogGroup(scope, `${id}Logs`, { retention: p.s.logDays === 30 ? logs.RetentionDays.ONE_MONTH : logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
  const f = new lambda.Function(scope, id, {
    runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64, handler: 'index.handler', code: p.code,
    timeout: p.timeout, memorySize: p.memory, logGroup, tracing: lambda.Tracing.ACTIVE,
    vpc: p.net.vpc, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
    environment: {
      APP_ENV: p.env, NODE_OPTIONS: '--enable-source-maps', NODE_EXTRA_CA_CERTS: '/var/runtime/ca-cert.pem',
      DB_SECRET_ARN: p.dbSecret.secretArn, DB_HOST: p.net.cluster.clusterEndpoint.hostname, DB_NAME,
      APP_SECRET_ARN: p.ai.appSecret.secretArn, PROVIDER_KEYS_ARN: p.ai.providerKeys.secretArn, S3_BUCKET: p.net.filesBucket.bucketName,
      ...p.extra,
    },
  });
  // Permissions are written on the function's own role, in this stack, so nothing in the
  // NetworkDb stack ever points back at a function (that would make the stacks depend on each other in a loop).
  allowSecrets(f, [p.dbSecret, p.ai.appSecret, p.ai.providerKeys]);
  new ec2.CfnSecurityGroupIngress(scope, `${id}ToDatabase`, {
    groupId: p.net.cluster.connections.securityGroups[0].securityGroupId, sourceSecurityGroupId: f.connections.securityGroups[0].securityGroupId,
    ipProtocol: 'tcp', fromPort: 5432, toPort: 5432, description: `${id} to the database`,
  });
  return f;
}

export function allowSecrets(f: lambda.Function, list: secrets.ISecret[]) {
  f.addToRolePolicy(new iam.PolicyStatement({ actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'], resources: list.map((x) => x.secretArn) }));
}

/** Read and write the files bucket, which is encrypted with the project's KMS key. */
export function allowFiles(f: lambda.Function, net: NetworkDbStack) {
  f.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], resources: [net.filesBucket.arnForObjects('*')] }));
  f.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [net.filesBucket.bucketArn] }));
  f.addToRolePolicy(new iam.PolicyStatement({ actions: ['kms:Decrypt', 'kms:GenerateDataKey', 'kms:Encrypt'], resources: [net.key.keyArn] }));
}
