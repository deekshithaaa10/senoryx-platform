# AWS infrastructure (C1)

Owner: Deekshitha. Spec: `sdd/specs/C1-aws-infrastructure-deployment-and-recovery-rehea.md`, plan: `sdd/work/C1/plan.md`.

Everything runs in **ap-south-1 (Mumbai)**. Each environment (`dev`, `staging`, `production`) has its own
set of stacks, named `Senoryx-<Dev|Staging|Prod>-<Part>`. Sizes and limits for each environment are in
`lib/environments.ts`.

| Stack | What is in it |
|---|---|
| `NetworkDb` | Network with private subnets (1 NAT gateway, 2 in production); Aurora PostgreSQL Serverless v2, private, encrypted, deletion protection, continuous backup (1 / 7 / 35 days); the two database logins; the files bucket (encrypted, no public access, TLS only) |
| `Auth` | Cognito user pool with `tenant_id` and `role`, ready for S1. Nothing uses it yet |
| `IntelligentLayer` | Provider keys (AI, email, SMS), filled in by a person, and the app's `APP_SECRET` |
| `Migrations` | The migration function. The **only** thing that can read the database owner login |
| `CoreApi` | The API function (the Hono app in `services/gateway/app.ts`) behind an HTTP API |
| `WorkersQueues` | The worker function, started every minute, and a queue for runs that could not start |
| `Observability` | Alarms to one topic (emailed to `ALERT_EMAIL`), a dashboard, and the monthly budget alert |

All functions run Node.js 22 on ARM64, in the private subnets, with X-Ray tracing. Logs are kept 14 days
(30 in production).

## How a release works

`npx tsx infra/cdk/release.ts <env>` does three steps, and stops at the first one that fails:

1. **migrate**: deploy the shared stacks and the migration function, then run it. It applies new files in
   `db/migrations`, adds the platform defaults, and sets the service login's password.
2. **deploy**: deploy the API, worker and observability stacks.
3. **health**: call `<ApiUrl>/health` until it answers (up to a minute).

If the migration fails, nothing new is deployed and the running version keeps serving. The pipeline
(`.github/workflows/ci.yml`) checks every change, then on `main` releases staging, and releases production
only after staging worked **and** a person approves the `production` environment in GitHub.

The database is never rolled back by a release. Migrations must stay additive (`db/rollback/`).

## Setting up from nothing

You need: an AWS account, the AWS CLI signed in to it, and Node.js 22.

```powershell
npm ci
npm run c1:build
npx cdk bootstrap aws://<account-id>/ap-south-1 --app "npx tsx infra/cdk/bin/senoryx.ts"
$env:ALERT_EMAIL = "<team alert address>"
npx tsx infra/cdk/release.ts dev
```

Then:
1. Confirm the subscription email that AWS sends to the alert address.
2. In Secrets Manager, open `ProviderKeys...` and enter the keys the app reads, as JSON, for example
   `{"ANTHROPIC_API_KEY": "...", "SES_FROM": "..."}`. Keys go only there, never into the code or the pipeline.
3. For the pipeline: create an IAM role that GitHub Actions can assume (OIDC), save its ARN as the repository
   secret `AWS_DEPLOY_ROLE_ARN`, set the variable `ALERT_EMAIL`, and add **required reviewers** to the
   `production` environment in the repository settings.

Useful commands, from the project root (`--app "npx tsx infra/cdk/bin/senoryx.ts"` tells the CDK where the stacks are):
- `npx cdk synth --app "npx tsx infra/cdk/bin/senoryx.ts" --output infra/cdk/cdk.out -c env=staging` shows what would be built, with no AWS account needed.
- `npx cdk diff --app "npx tsx infra/cdk/bin/senoryx.ts" --output infra/cdk/cdk.out -c env=staging` shows what a deploy would change.

## Not covered yet

- **The web app.** None of these stacks serves `apps/web`. The team still needs to choose where (Amplify
  Hosting is the simplest fit). The API URL is a stack output, ready for it.
- **Files.** `packages/server-kit/files.ts` still writes to local disk. The bucket and its permissions are
  here (`S3_BUCKET` is set on both functions); moving the code to S3 belongs to that file's owner.
- **Sign-in.** The Cognito pool exists but S1 still uses email codes.

## Recovery

See `RECOVERY.md`: targets, the rehearsal steps, and the log of rehearsals.
