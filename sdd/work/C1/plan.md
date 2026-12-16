---
item: C1
planned: 2026-12-15
---

# Plan — C1

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Stack
- AWS CDK v2 in TypeScript (`aws-cdk-lib` 2.279, `constructs` 10), run with `tsx` like the rest of the app.
- Tests use Node's own test runner and `aws-cdk-lib/assertions`, in `tests/` so `npm test` and the gates see them.
- The pipeline is GitHub Actions, because the code is on GitHub.

## Branch
`deekshitha/c1-aws`, made from `origin/main` (0aeddc8). `main` changes only through a pull request.

## Approach
The design names eight Node.js and four Python Lambdas. The code on `main` is one Hono app
(`services/gateway/app.ts:1`) plus one worker loop (`services/workers/index.ts:223`). So the stacks deploy the
code as it is: one API function that wraps the Hono app with `hono/aws-lambda`, and one worker function that
EventBridge starts every minute and that runs one round of the same work as `startWorkers()`. Splitting into
more functions later changes only `core-api-stack.ts`. Rejected: writing twelve functions for code that does
not exist yet.

**Stacks** (the six in the spec, plus a small `Migrations` stack; listed in `infra/cdk/README.md`), each built for `dev`, `staging` and `production`, all in
`ap-south-1`, from one settings table in `infra/cdk/lib/environments.ts`:
- `network-db-stack.ts`: VPC with private subnets and NAT for outbound calls (one NAT in dev and staging,
  two in production). Aurora PostgreSQL Serverless v2, private, KMS-encrypted, deletion protection,
  continuous backup (1 day in dev, 7 in staging, 35 in production). Two secrets: the owner, used only by the
  migration function, and `senoryx_service`, a login role that is a member of `senoryx_app` and owns nothing
  (E1 BR-4). The files bucket: KMS, public access blocked, TLS only, versioned.
- `auth-stack.ts`: one Cognito user pool with `tenant_id` and `role` claims, ready for S1's switch from
  email codes. Nothing uses it yet.
- `core-api-stack.ts`: API Gateway HTTP API and the API function (Node 22, ARM64, private subnets, X-Ray).
  It receives only the `senoryx_service` secret.
- `intelligent-layer-stack.ts`: the AI and messaging provider keys in Secrets Manager, read by the API and
  worker functions. The AI code runs inside the API function today, so there are no Python functions.
- `workers-queues-stack.ts`: the worker function and its one-minute schedule, a dead-letter queue for
  failed schedule runs. The same file holds the `Migrations` stack (its own stack so a release can run it
  before any new API or worker code goes out): the migration function (owner secret, runs `migrate()` and platform defaults,
  then sets the `senoryx_service` password from its secret).
- `observability-stack.ts`: log retention (14 days outside production, 30 in production), alarms for API
  5xx, function errors and the dead-letter queue, an alarm topic with an email, a dashboard, and a monthly
  budget alert per environment (C1 NFR-3).

**Release** (`infra/cdk/release.ts`), run by the pipeline for one environment: migrate, then deploy, then a
health check. A failed migration throws, so the deploy step never runs and the old version keeps serving
(ERR-1). Each migration file runs as one statement batch, which Postgres applies all or nothing.

**Pipeline** (`.github/workflows/ci.yml`): on every pull request and push, install, type check, test and
`cdk synth`. On `main`: release to staging, then wait for a person to approve the `production` GitHub
environment, then release to production. Production `needs` staging, so a failed staging release stops it.

**Recovery rehearsal** (AC-3, manual): `infra/cdk/RECOVERY.md` gives the steps and
`infra/cdk/scripts/rehearse-recovery.mjs` restores the staging cluster to the latest point in time and
prints the measured data loss and time to serve.

## Tasks
1. **T1** — CDK app, environment table and the six stacks · ACs: AC-1 · files: `infra/cdk/**`, `package.json` · done when: `C1.AC-1` tests pass for all three environments
2. **T2** — Lambda entry points for the API, the worker and the migration · ACs: AC-1, AC-2 · files: `infra/cdk/lambda/**` · done when: the API entry answers `/health` in a test, and AC-1 tests see only the migration function holding the owner secret
3. **T3** — Release runner and pipeline · ACs: AC-2 · files: `infra/cdk/release.ts`, `.github/workflows/ci.yml` · done when: `C1.AC-2` tests pass: a broken migration stops the release before deploy, the old version still answers, and production cannot start
4. **T4** — Recovery rehearsal steps and script · ACs: AC-3 · files: `infra/cdk/RECOVERY.md`, `infra/cdk/scripts/**` · done when: the manual check below is written and the script runs `--dry-run`
5. **T5** — README for deploying from scratch · ACs: AC-1 · files: `infra/cdk/README.md`

## Files in scope
- `infra/cdk/**`
- `.github/workflows/ci.yml`
- `.github/.gitattributes` (keeps the pipeline file in Linux line endings, which the AC-2 test reads)
- `package.json`
- `.gitignore`

## Test strategy
| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | unit | `tests/c1-infra.test.ts` | Synthesises all three environments with `Template.fromStack`; code assets replaced by inline stubs so the test needs no build |
| AC-2 | integration | `tests/c1-release.test.ts` | Real `migrate()` on an in-memory PGlite with a copy of `db/migrations` plus one broken file; the running app keeps answering; reads `.github/workflows/ci.yml` to check production needs staging and a person |
| AC-3 | manual | `infra/cdk/RECOVERY.md` | See below |

### Manual check for AC-3
1. In staging, write one row with a known time: `npm run c1:rehearse -- --mark` prints the time.
2. Wait at least 5 minutes, then start the restore: `npm run c1:rehearse -- --restore`. The script records the start time.
3. The script reads the mark from the restored copy through the migration function and prints both times.
4. Pass when the mark is present (at most 5 minutes lost) and the copy is usable within 4 hours of step 2. Write both times in `RECOVERY.md`'s log.

## Depends on (people)
- **AWS account and budget email**: needed to deploy; nothing in this plan needs them to build or test.
- **Web hosting**: none of the six stacks serves the Next.js site. Open question for the team (Amplify
  Hosting is the simplest fit); the API URL is an output ready for it.
- **File storage**: `packages/server-kit/files.ts` still writes to local disk. The bucket and its permissions
  are here; moving the code to S3 belongs to that file's owner before production.

## Risks / rollback
- A deploy can be rolled back by re-running the previous commit's release; the database is never rolled back
  by the pipeline. Migrations must stay additive (team rule in `db/rollback/`).
- Production NAT gateways and Aurora cost money even when idle: budget alerts fire at 80% and 100%.
