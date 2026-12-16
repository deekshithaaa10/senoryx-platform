import { Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import { type EnvSettings, REGION } from './environments.ts';

export const DB_NAME = 'senoryx';
/** The login the API and workers use. Created by the migration function as a member of senoryx_app (E1 BR-4). */
export const SERVICE_USER = 'senoryx_service';

/** Secrets use the AWS-managed Secrets Manager key, so granting a function in another stack does not change this stack's key policy. */
const login = (username: string, description: string, scope: Construct, id: string) => new secrets.Secret(scope, id, {
  description,
  generateSecretString: { secretStringTemplate: JSON.stringify({ username }), generateStringKey: 'password', excludePunctuation: true, passwordLength: 40 },
});

/** Private network, the database and the files bucket. */
export class NetworkDbStack extends Stack {
  readonly vpc: ec2.Vpc;
  readonly cluster: rds.DatabaseCluster;
  readonly ownerSecret: secrets.Secret;
  readonly serviceSecret: secrets.Secret;
  readonly filesBucket: s3.Bucket;
  readonly key: kms.Key;

  constructor(scope: Construct, id: string, s: EnvSettings, props: StackProps) {
    super(scope, id, props);
    this.key = new kms.Key(this, 'DataKey', { description: `Senoryx ${s.label}: database, secrets and files`, enableKeyRotation: true, removalPolicy: RemovalPolicy.RETAIN });

    this.vpc = new ec2.Vpc(this, 'Network', {
      // Named, not looked up, so the stacks build without an AWS account (tests and the pipeline's synth step).
      availabilityZones: [`${REGION}a`, `${REGION}b`], natGateways: s.natGateways,
      subnetConfiguration: [
        { name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'Private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 22 },
      ],
    });

    this.ownerSecret = login('senoryx_owner', 'Database owner. Only the migration function may read it.', this, 'OwnerSecret');
    this.serviceSecret = login(SERVICE_USER, 'Database service login for the API and workers. It does not own the tables.', this, 'ServiceSecret');

    this.cluster = new rds.DatabaseCluster(this, 'Database', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({ version: rds.AuroraPostgresEngineVersion.VER_16_6 }),
      credentials: rds.Credentials.fromSecret(this.ownerSecret),
      defaultDatabaseName: DB_NAME,
      writer: rds.ClusterInstance.serverlessV2('Writer', { publiclyAccessible: false }),
      serverlessV2MinCapacity: s.minCapacity, serverlessV2MaxCapacity: s.maxCapacity,
      vpc: this.vpc, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      storageEncrypted: true, storageEncryptionKey: this.key,
      deletionProtection: true, removalPolicy: RemovalPolicy.SNAPSHOT,
      backup: { retention: Duration.days(s.backupDays), preferredWindow: '20:30-21:30' }, // 02:00 to 03:00 India time
      iamAuthentication: false,
      cloudwatchLogsExports: ['postgresql'],
    });

    this.filesBucket = new s3.Bucket(this, 'FilesBucket', {
      encryption: s3.BucketEncryption.KMS, encryptionKey: this.key, bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      // Deleted versions go after 30 days. Live files follow tenant_settings.retention_days, enforced by the app.
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(30), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    });
  }
}
