---
id: B2
title: Staging release fails on every push to main while the AWS deploy role is not set
type: bug
related: C1
escaped: false
found_in_release: 
ai: false
created: 2026-12-21
---

# B2 — Staging release fails on every push to main while the AWS deploy role is not set

> Every defect points to a spec gap or a missing test; the fix closes that gap permanently.
> Exit gate (`sdd gate triage`): classification set, bug ACs with Given/When/Then,
> spec_gap → names the spec AC that closes it, eval_gap → names the golden case.

## Report
- Observed: every push to `main` shows a red cross on GitHub. The `checks` job passes, then the `staging` job fails at its AWS sign-in step (`aws-actions/configure-aws-credentials@v4`) with "Credentials could not be loaded". `production` is skipped.
- Expected: until the AWS account is ready, `main` shows green when the checks pass. The staging and production releases are skipped while the `AWS_DEPLOY_ROLE_ARN` secret is missing, and run as before once it is set.
- Environment / version: GitHub Actions, `main` at 9bba05d, 27059e5 and 9881c8f (runs 50740583574, 50741827631, 50753435005).
- Evidence: Akhil's message of 2026-12-21; the job and step results of those runs on GitHub.

## Reproduction
1. Leave the `AWS_DEPLOY_ROLE_ARN` secret unset in the GitHub `staging` environment (the AWS account is not ready).
2. Push or merge any commit to `main`.
3. `checks` passes; `staging` fails at "Run aws-actions/configure-aws-credentials@v4"; the run is marked failed.

## Root cause
- Classification: environment
- Why it happened: `.github/workflows/ci.yml:44-63` (the `staging` job) always runs `configure-aws-credentials` with the `AWS_DEPLOY_ROLE_ARN` secret as `role-to-assume`. The secret is empty because the AWS account and deploy role have not been made yet (C1 is built but not released), so the sign-in fails and the job fails. The `production` job (`ci.yml:65-85`) has the same step.
- Why it escaped: C1 was built and tested before the AWS account existed. `tests/c1-release.test.ts:93` checks the jobs' order and commands, but nothing checked how the pipeline behaves when the deploy role is not set up yet.
- Spec update: none (the release behaviour in C1 is unchanged once the secret exists)
- Golden case: none

## Acceptance criteria
### AC-1: Releases are skipped, not failed, while the deploy role is missing
- Given the pipeline file `.github/workflows/ci.yml`
- When a push to `main` runs it and the `AWS_DEPLOY_ROLE_ARN` secret is empty in the job's environment
- Then the staging and production jobs each first check the secret, print a notice that the release was skipped, and run none of their other steps; staging reports `ready` as an output; production starts only when staging reports `ready == 'true'`, so it does not wait for an approval; and when the secret is set, every step runs as before, so the C1.AC-2 pipeline test still passes
- Test level: unit

## Files in scope
- `.github/workflows/ci.yml`

## Fix notes
Each release job gets a first step (`id: aws`) that writes `ready=true` or `ready=false` to `GITHUB_OUTPUT` from the secret, passed in through `env` (a secret cannot be read in a job-level `if`). Every later step has `if: steps.aws.outputs.ready == 'true'`. Rejected: a separate check job, because an environment secret is only visible to a job that uses that environment, and a check job using `production` would wait for the approval. When the AWS account is ready, setting the secret in each environment turns the releases on with no code change.
