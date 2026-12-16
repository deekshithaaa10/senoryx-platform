import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import { allowFiles, allowSecrets, appFunction, type StackInputs } from './function.ts';

/** Background work: one run every minute, with runs that could not start kept in a dead-letter queue. */
export class WorkersQueuesStack extends Stack {
  readonly fn: lambda.Function;
  readonly deadLetters: sqs.Queue;
  constructor(scope: Construct, id: string, p: StackInputs, props: StackProps) {
    super(scope, id, props);
    this.fn = appFunction(this, 'WorkerFunction', { ...p, timeout: Duration.seconds(75), memory: 1024, dbSecret: p.net.serviceSecret });
    allowFiles(this.fn, p.net);
    this.deadLetters = new sqs.Queue(this, 'FailedRuns', { retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
    new events.Rule(this, 'EveryMinute', {
      schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new targets.LambdaFunction(this.fn, { deadLetterQueue: this.deadLetters, retryAttempts: 0, maxEventAge: Duration.minutes(2) })],
    });
  }
}

/**
 * The migration function: the only thing that reads the database owner secret (C1 NFR-1).
 * It is its own stack so a release can update and run it before any new API or worker code goes out.
 */
export class MigrationsStack extends Stack {
  readonly fn: lambda.Function;
  constructor(scope: Construct, id: string, p: StackInputs, props: StackProps) {
    super(scope, id, props);
    this.fn = appFunction(this, 'MigratorFunction', { ...p, timeout: Duration.minutes(10), memory: 1024, dbSecret: p.net.ownerSecret, extra: { SERVICE_SECRET_ARN: p.net.serviceSecret.secretArn } });
    allowSecrets(this.fn, [p.net.serviceSecret]);
    new CfnOutput(this, 'MigratorFunctionName', { value: this.fn.functionName });
  }
}
