---
item: B2
reviewed: 2026-12-21
---

# Review — B2

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

## Verdict
approve — the staging and production jobs now check for the AWS deploy role first and skip their release with a notice when it is missing, instead of failing; with the role set every step runs as before.

Reviewed by Claude for Deekshitha (owner of C1 and the pipeline). Evidence:
- `tests/b2-ci-skip-without-aws.test.ts` failed before the fix (tests gate) and passes after; `tests/c1-release.test.ts` (C1.AC-2) still passes.
- The file parses as YAML (PyYAML), with jobs `checks`, `staging`, `production`.
- The check step's script was run locally with `ROLE` empty (prints the notice, writes `ready=false`) and with `ROLE` set (writes `ready=true`).
- Not checked: a real GitHub Actions run. That happens on the first push to `main` after merging.

## Traceability
See `trace.md` (AC → code → test).

## Findings
### F-1 [low] When the role is missing, the run is green and the skip shows only as a notice
- Area: observability
- Where: `.github/workflows/ci.yml:51`
- Problem: once the AWS account is ready, someone could forget to set the secret in one environment, and `main` would stay green with no release. The notice appears in the run summary, but nothing fails.
- Suggested fix: when the account is made, set `AWS_DEPLOY_ROLE_ARN` in both the `staging` and `production` environments and check that the next run shows the release steps running (C1 ship step).
- Status: open
- Resolution:
- Accepted by:
