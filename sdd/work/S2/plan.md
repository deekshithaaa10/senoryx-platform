---
item: S2
planned: 2026-12-11
---

# Plan — S2

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Stack
There are no build files yet. C2 creates the root `package.json`, the Python project file and the test
report, so versions come from E1 and `docs/technical-design.md` until then:
- TypeScript on Node.js 22 (ARM64 Lambda): Zod for input checks, Drizzle ORM, AWS SDK v3, Vitest.
- Next.js 15 and React with Tailwind for the screens.
- Python 3.12 for `jd-resume-parser-worker`, tested with pytest.
- PostgreSQL (Aurora) with row-level security.

Stack skills that apply: `node-backend`, `react-typescript`, `data-migrations`, `ai-agent-design` and
`agent-evals`. Once C2 lands, re-check the versions in its build files and follow them.

## Depends on
S2's tests can't run until these exist. Each line names who provides it.
- **C2, everyone:** `npm install`, `npm test` with a JUnit report, `npm run db:reset` with both
  migrations and sample data, the AI stand-in on `POST /internal/llm/complete`, and the shared error
  and logging packages. Suhas's own part of C2 is the sample jobs, rounds, questions and candidates.
- **Deekshitha:** `withTenant()` in `packages/db-drizzle`, the role switcher, the web app layout, the
  S3 bucket and the upload-to-queue wiring in `infra/cdk`.
- **Deekshitha and Akhil:** two helpers that write inside S2's own transaction,
  `recordAudit(tx, entry)` for `entity_audit_logs` (Deekshitha's table) and `addOutboxEvent(tx, event)`
  for `outbox_events` (Akhil's table). S2 calls only these and never writes those tables itself. If they
  are late, a stand-in with the same signature lives in `src/platform/` and is removed when theirs lands.
- **Akhil:** agrees the events `job.status_changed` and `job.description_changed`, and registers the
  prompts `jd_parse`, `jd_enhance` and `question_gen` that Suhas writes (text and output schemas in
  `services/core-node/jobs-questions-service/prompts/`). Until then the AI stand-in returns saved answers.
- **Praneeth:** agrees that S2 reads `interviews.round_id` and `interviews.status` read-only to lock
  rounds (decision 4 below).

## Approach
`jobs-questions-service` follows the starter's three layers, split into folders as the service grows:
`handler.ts` routes a request, checks it with a Zod schema and the caller's role, and maps errors to the
shared envelope in one place. `service/` holds the rules. `repository/` holds the Drizzle queries, always
inside `withTenant()` (`packages/db-drizzle/src/tenant-client.ts:2`). The audit row and outbox event are
written in the same transaction as the change (`services/core-node/jobs-questions-service/README.md:5`).
`jd-resume-parser-worker` only reads JD files: it checks the real file, extracts the text, asks
`jd_parse` for the fields and saves them. Question generation and description improvement answer within
the request, in the service. The screens live in the web app's Jobs and Overview folders.

Data flow for an AI call: the service reads what it needs in one short transaction, calls the router with
no transaction open, checks the answer, and saves the result in a second transaction, only if the 25 s
deadline hasn't passed.

Decisions, each with the alternative rejected:
1. **Job status rules** are one table of allowed moves in `service/job-status.ts`, a pure function with
   unit tests. Rejected: a database trigger, which can't return the `INC_JOB_*` codes.
2. **Version check** is `UPDATE … SET version = version + 1 WHERE id = $1 AND version = $2`. No row
   updated means `INC_JOB_008`, or 404 if the job doesn't exist. Rejected: `SELECT … FOR UPDATE`, which
   locks rows but can't tell that the client's copy is stale.
3. **Round reorder** relies on the deferrable unique constraint and updates every round in one
   transaction. Rejected: shifting orders through temporary numbers, which needs extra writes.
4. **Round locks** (BR-2, EC-6) read `applications` (Suhas's) and `interviews` (Praneeth's, read-only)
   in the same transaction as the change. Rejected: calling S8's API, which can't share the transaction
   and adds a network call to every round edit.
5. **AI calls** go through one small client, `ai/router-client.ts`, with an overall deadline of 25 s,
   one retry on an unusable answer, and a Zod check of every answer. Rejected: holding the database
   transaction open during the AI call.
6. **Uploads** use an S3 signed address tied to the tenant's key prefix, type and size, valid for at
   most 300 s. The worker checks the real size and the file's first bytes before reading. Rejected:
   uploading through the service, which hits Lambda's request size limit.
7. **The parser worker's README** still says it generates questions and fills pgvector. Both moved
   (to the service, and to S6), so T5 corrects the README.

## Tasks
1. **T1** — Migration `200_s2_jobs_questions.sql` with its down script: row-level security on
   `question_bank`, `job_labels` and `job_label_links`, with the platform/tenant check; the deferrable
   unique `(job_id, round_order)`; `jd_raw_text` may be empty only while `draft`;
   `job_round_questions.review_status`; `job_rounds.suggested_passing_score` and
   `suggested_passing_reason` · ACs: AC-5, AC-6, AC-7, AC-11, AC-16 · files:
   `db/migrations/200_s2_jobs_questions.sql`, `db/migrations/200_s2_jobs_questions.down.sql` · done when:
   the migration applies and rolls back on a reset database, and the database-level checks in the
   tagged tests for AC-5 and AC-6 pass
2. **T2** — Contracts: error codes `INC_JOB_004` to `INC_JOB_008`, and the events `job.status_changed`
   and `job.description_changed` once Akhil agrees · ACs: AC-14, AC-15, AC-17, AC-18 · files:
   `packages/shared-contracts/error-codes.json`, `packages/shared-contracts/events.json` · done when: the
   contract test for these codes and events passes
3. **T3** — Service foundation and job creation: handler with routes, Zod schemas, role check and one
   error mapper; `POST /jobs`, `GET /jobs`, `GET /jobs/:id`; audit and outbox through the helpers ·
   ACs: AC-1, AC-8 · files: `services/core-node/jobs-questions-service/src/**` · done when: tagged tests
   for AC-8 and the job-creation part of AC-1 pass
4. **T4** — Job changes: `PATCH /jobs/:id` with the status table, the version check, read-only
   `filled` and `closed` jobs, and `job.status_changed` and `job.description_changed` events ·
   ACs: AC-7, AC-14, AC-18 · files: `services/core-node/jobs-questions-service/src/**` · done when:
   tagged tests for AC-14 and AC-18 pass, and AC-7's first open returns 400
5. **T5** — JD files: `POST /jobs/:id/jd-upload-url`, and the worker's checks, text extraction for PDF,
   DOCX and TXT, `jd_parse` call and save; README corrected · ACs: AC-1, AC-7, AC-10 · files:
   `services/core-node/jobs-questions-service/src/**`, `workers/jd-resume-parser-worker/**` · done when:
   tagged tests for AC-1, AC-7 and AC-10 pass
6. **T6** — Rounds: `POST /jobs/:id/rounds` (Human 1:1 only while `ai_interviews` is off),
   `PATCH /jobs/:id/rounds/:rid` with the booked-interview lock, and `PATCH /jobs/:id/rounds/reorder`
   with its lock · ACs: AC-3, AC-6, AC-12, AC-17 · files: `services/core-node/jobs-questions-service/src/**`
   · done when: tagged tests for AC-3, AC-6, AC-12 and AC-17 pass
7. **T7** — Question bank and labels: `GET/POST /question-bank` (own and platform questions),
   `POST /jobs/:id/rounds/:rid/questions` (copies a snapshot), labels kept within the company ·
   ACs: AC-2, AC-5 · files: `services/core-node/jobs-questions-service/src/**` · done when: tagged tests
   for AC-2 and AC-5 pass
8. **T8** — AI questions and pass mark: the router client; `POST …/generate-questions` saving
   suggestions and the suggested pass mark with its reason; accept, edit and delete with
   `PATCH`/`DELETE …/questions/:qid`; accepting a pass mark through `PATCH …/rounds/:rid`, audited with
   the AI's reason; `question_gen` prompt text and output schema · ACs: AC-11, AC-13, AC-16 · files:
   `services/core-node/jobs-questions-service/src/**`, `services/core-node/jobs-questions-service/prompts/**`
   · done when: tagged tests for AC-11, AC-13 and AC-16 pass
9. **T9** — Improve a description: `POST /jobs/:id/enhance-description` with ERR-2's checks, one retry
   and the 25 s deadline; `jd_enhance` prompt text and output schema · ACs: AC-15 · files:
   `services/core-node/jobs-questions-service/src/**`, `services/core-node/jobs-questions-service/prompts/**`
   · done when: the tagged test for AC-15 passes
10. **T10** — Job screens: jobs list, create job (typed or file), job page with description and
    "Improve with AI", rounds (only Human 1:1 offered while `ai_interviews` is off), questions with
    suggestions to accept, status actions and the activity timeline · ACs: AC-12 · files:
    `apps/web/src/app/(workspace)/jobs/**` · done when: the screen part of AC-12 passes and every screen
    shows the shared error messages
11. **T11** — Hiring Overview: open jobs, candidates, scheduled interviews and open tasks for the signed-in
    company, from the jobs, candidates, interviews and Work Queue APIs, using teammates' stand-ins until
    their APIs exist · ACs: AC-9 · files: `apps/web/src/app/(workspace)/overview/**` · done when: the
    tagged e2e test for AC-9 passes
12. **T12** — Eval suite `innoclique-jd-questions-v1`: 100 invented JDs, each with an expert's list of
    requirements, one round and the expert's pass mark; the judge set-up (a model from a different
    provider, with a person checking 20 verdicts); `jd_parse` prompt text and output schema · ACs: AC-4 ·
    files: `sdd/evals/innoclique-jd-questions-v1/**`, `services/core-node/jobs-questions-service/prompts/**`
    · done when: `sdd gate eval` passes the thresholds in section 11 of the spec

## Files in scope
- `services/core-node/jobs-questions-service/**`
- `workers/jd-resume-parser-worker/**`
- `db/migrations/200_s2_jobs_questions.sql`
- `db/migrations/200_s2_jobs_questions.down.sql`
- `packages/shared-contracts/error-codes.json` — only the `INC_JOB_*` entries, which Suhas owns
- `packages/shared-contracts/events.json` — only the two new job events, after Akhil agrees
- `apps/web/src/app/(workspace)/jobs/**`
- `apps/web/src/app/(workspace)/overview/**`
- `sdd/evals/innoclique-jd-questions-v1/**`

## Test strategy
Every test name starts with its tag, for example `it("S2.AC-14 refuses closed to open", …)`.
Service tests live in `services/core-node/jobs-questions-service/test/` and run against the local
database from `npm run db:reset`, as a non-owner role with the tenant set, the way the service connects.
The AI router is C2's stand-in with scripted answers: valid, invalid JSON, a refusal, a 30 s delay and a
pass mark of 120. Delays use fake timers, so no test really waits 25 s.

| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | integration | `test/jobs.create-upload.test.ts` | Signed address checked offline: expiry ≤ 300 s, tenant prefix |
| AC-2 | integration | `test/question-bank.snapshot.test.ts` | Edit the bank question after attaching it |
| AC-3 | integration | `test/rounds.lock.test.ts` | Sample interview row in Round 1 |
| AC-4 | eval | `sdd/evals/innoclique-jd-questions-v1/` | 100 cases; judge from a different provider; 20 checked by a person |
| AC-5 | integration | `test/isolation.questions-labels.test.ts` | Two tenants from sample data, plus platform questions |
| AC-6 | integration | `test/rounds.reorder.test.ts` | Swap two rounds in one call |
| AC-7 | integration | `test/jobs.draft-open.test.ts`, `workers/jd-resume-parser-worker/tests/test_parse.py` | Service and worker halves |
| AC-8 | integration | `test/jobs.roles.test.ts` | Interviewer, candidate pass, other tenant |
| AC-9 | e2e | `apps/web/e2e/overview.spec.ts` | Browser test tool comes with C2; stand-in data for other modules |
| AC-10 | integration | `workers/jd-resume-parser-worker/tests/test_upload_checks.py` | Local S3 fake; 12 MB file and a renamed `.exe` |
| AC-11 | integration | `test/questions.accept.test.ts` | Accept, edit-and-accept, delete |
| AC-12 | integration | `test/rounds.human-only.test.ts` | Plus the editor check in `apps/web/e2e/job-editor.spec.ts` |
| AC-13 | integration | `test/questions.generate-errors.test.ts` | Invalid JSON twice; 30 s delay |
| AC-14 | integration | `test/jobs.status.test.ts` | Table-driven: 7 allowed moves, 13 refused, create cases, read-only jobs |
| AC-15 | integration | `test/jobs.enhance.test.ts` | Refusal, 30 s delay, save, draft without description |
| AC-16 | integration | `test/rounds.pass-mark.test.ts` | Suggestion kept after reload; audit row holds 70, 65 and the reason |
| AC-17 | integration | `test/rounds.booked.test.ts` | Sample interview row with status `scheduled` |
| AC-18 | integration | `test/jobs.version.test.ts` | Two saves with the same version |

Contract test: `test/contracts.test.ts` checks the shapes of `INC_JOB_004` to `INC_JOB_008`, the two new
events, and every response's error envelope.

## Risks / rollback
- **Migration on tables with data:** every change is additive or loosens a rule, and the down script
  reverses it. Platform questions keep `tenant_id` empty, and the isolation rule lets every company read
  them but change only its own.
- **Teammates' parts arriving late:** T1 to T4 need only C2's tooling, the local database and
  `withTenant()`. The AI, upload and Overview tasks use stand-ins, so no task waits on another module.
- **Reading another module's table:** the read of `interviews` is read-only and needs Praneeth's
  agreement. If he prefers his API, only the lock checks in T6 change.
- **AI cost and speed:** the eval enforces INR 3.00 per JD and 8 s per call. The 25 s deadline keeps the
  API inside API Gateway's 30 s limit.
- **Rollback:** each task is its own commit. The new endpoints are additive, so a task can be reverted
  without breaking the others; the migration is reverted with its down script.
