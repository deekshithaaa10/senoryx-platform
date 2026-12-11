# infra/cdk (AWS CDK TypeScript — Free Open-Source IaC)
Deploys all low-cost serverless infrastructure in `ap-south-1` (Mumbai):
- `network-db-stack.ts` — VPC, Aurora PostgreSQL Serverless v2 (0.5 ACU min, pgvector), S3 KMS buckets + lifecycle rules.
- `auth-stack.ts` — Single Cognito User Pool with tenant/role claims + JWT Authorizer.
- `core-api-stack.ts` — API Gateway HTTP API v2 + 8 ARM64 Node.js 22 Lambdas.
- `intelligent-layer-stack.ts` — 4 ARM64 Python 3.12 Lambdas (LLM Router, Prompt Registry, Copilot, Ops Agents) + Secrets Manager.
- `workers-queues-stack.ts` — SQS queues + DLQs, EventBridge schedules, Step Functions post-interview pipeline.
- `observability-stack.ts` — ADOT OpenTelemetry Lambda Layer config, X-Ray groups, CloudWatch 14/30-day log retention & alarms.
