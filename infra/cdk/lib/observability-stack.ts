import { Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Construct } from 'constructs';
import type { CoreApiStack } from './core-api-stack.ts';
import type { EnvSettings } from './environments.ts';
import type { MigrationsStack, WorkersQueuesStack } from './workers-queues-stack.ts';

interface WatchProps { s: EnvSettings; api: CoreApiStack; workers: WorkersQueuesStack; migrations: MigrationsStack; alertEmail?: string }

/** Alarms, a dashboard and the monthly budget. Everything notifies one topic. */
export class ObservabilityStack extends Stack {
  readonly topic: sns.Topic;
  constructor(scope: Construct, id: string, p: WatchProps, props: StackProps) {
    super(scope, id, props);
    this.topic = new sns.Topic(this, 'Alarms', { displayName: `Senoryx ${p.s.label} alarms`, enforceSSL: true });
    if (p.alertEmail) this.topic.addSubscription(new subs.EmailSubscription(p.alertEmail));
    this.topic.addToResourcePolicy(new iam.PolicyStatement({ actions: ['sns:Publish'], principals: [new iam.ServicePrincipal('budgets.amazonaws.com')], resources: [this.topic.topicArn] }));

    const period = Duration.minutes(5);
    const alarms: [string, cw.IMetric, number, string][] = [
      ['ApiServerErrors', p.api.api.metricServerError({ period, statistic: 'Sum' }), 5, 'The API answered 5 or more times with a server error in 5 minutes.'],
      ['ApiFunctionErrors', p.api.fn.metricErrors({ period }), 5, 'The API function failed 5 or more times in 5 minutes.'],
      ['ApiSlow', p.api.fn.metricDuration({ period, statistic: 'p95' }), 3000, 'API p95 time over 3 seconds.'],
      ['WorkerErrors', p.workers.fn.metricErrors({ period }), 3, 'Background work failed 3 or more times in 5 minutes.'],
      ['WorkerRunsLost', p.workers.deadLetters.metricApproximateNumberOfMessagesVisible({ period }), 1, 'A scheduled background run could not start.'],
      ['MigrationFailed', p.migrations.fn.metricErrors({ period }), 1, 'A database migration failed. The release stopped before deploying.'],
    ];
    const made = alarms.map(([name, metric, threshold, text]) => {
      const a = new cw.Alarm(this, name, { metric, threshold, evaluationPeriods: 1, comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, treatMissingData: cw.TreatMissingData.NOT_BREACHING, alarmDescription: text });
      a.addAlarmAction(new cwActions.SnsAction(this.topic));
      return a;
    });

    new cw.Dashboard(this, 'Dashboard', {
      dashboardName: `Senoryx-${p.s.label}`,
      widgets: [
        [new cw.GraphWidget({ title: 'API requests and errors', left: [p.api.api.metricCount({ period }), p.api.api.metricClientError({ period }), p.api.api.metricServerError({ period })] }),
          new cw.GraphWidget({ title: 'API time (p50, p95)', left: [p.api.fn.metricDuration({ period, statistic: 'p50' }), p.api.fn.metricDuration({ period, statistic: 'p95' })] })],
        [new cw.GraphWidget({ title: 'Background work', left: [p.workers.fn.metricInvocations({ period }), p.workers.fn.metricErrors({ period }), p.workers.deadLetters.metricApproximateNumberOfMessagesVisible({ period })] }),
          new cw.AlarmStatusWidget({ title: 'Alarms', alarms: made })],
      ],
    });

    const to = [{ subscriptionType: 'SNS', address: this.topic.topicArn }];
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: { budgetName: `senoryx-${p.s.label.toLowerCase()}-monthly`, budgetType: 'COST', timeUnit: 'MONTHLY', budgetLimit: { amount: p.s.monthlyBudgetUsd, unit: 'USD' } },
      notificationsWithSubscribers: [
        { notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 80, thresholdType: 'PERCENTAGE' }, subscribers: to },
        { notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 100, thresholdType: 'PERCENTAGE' }, subscribers: to },
      ],
    });
  }
}
