// One row per environment. Every difference between dev, staging and production is here, nowhere else.
export type EnvName = 'dev' | 'staging' | 'production';

export interface EnvSettings {
  /** Used in stack names, for example Senoryx-Staging-CoreApi. */
  label: string;
  /** NAT gateways give the private functions a way out to AI, VideoSDK and Twilio. Two survive one zone failing. */
  natGateways: number;
  /** Days of continuous backup (point-in-time restore). C1 AC-1 asks for at least 7 in production. */
  backupDays: number;
  /** CloudWatch log retention, from the technical design: 14 days, 30 in production. */
  logDays: 14 | 30;
  /** Monthly budget in US dollars, the currency AWS Budgets uses. Alerts at 80% spent and 100% forecast. */
  monthlyBudgetUsd: number;
  /** Aurora capacity units. 0.5 is the smallest that never pauses. */
  minCapacity: number;
  maxCapacity: number;
}

export const REGION = 'ap-south-1';

export const ENVIRONMENTS: Record<EnvName, EnvSettings> = {
  dev: { label: 'Dev', natGateways: 1, backupDays: 1, logDays: 14, monthlyBudgetUsd: 60, minCapacity: 0.5, maxCapacity: 2 },
  staging: { label: 'Staging', natGateways: 1, backupDays: 7, logDays: 14, monthlyBudgetUsd: 120, minCapacity: 0.5, maxCapacity: 4 },
  production: { label: 'Prod', natGateways: 2, backupDays: 35, logDays: 30, monthlyBudgetUsd: 600, minCapacity: 0.5, maxCapacity: 16 },
};
