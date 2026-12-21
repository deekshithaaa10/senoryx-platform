# Traceability matrix — B2

AC→test coverage (automated ACs): **100%**

| AC | Title | Level | Tests | Code | Status |
|---|---|---|---|---|---|
| AC-1 | Releases are skipped, not failed, while the deploy role is missing | unit | `tests/b2-ci-skip-without-aws.test.ts:19` B2.AC-1 staging and production are skipped, not failed, while the AWS deploy role is missing | `.github/workflows/ci.yml:46`<br>`.github/workflows/ci.yml:50`<br>`.github/workflows/ci.yml:81`<br>`.github/workflows/ci.yml:86` | PASS |
