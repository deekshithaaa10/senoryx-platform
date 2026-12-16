---
item: S3
planned: 2026-12-15
---

# Plan — S3

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

The base is Deekshitha's app, as for S2: `origin/main` of `deekshithaaa10/senoryx-platform`, which now holds
pull requests 1, 2 and 3 (S2's first part, Akhil's queue, alerts and Copilot, and the Copilot fix).

## Stack
The same as S2 (see `sdd/work/S2/plan.md`): TypeScript on Node.js 22 with `tsx`, Hono, Zod 4, plain SQL on
PostgreSQL (PGlite locally and in tests), Next.js 15, React 19 and Tailwind 4, and Node's own test runner.
Stack skills that apply: `node-backend`, `react-typescript`, `data-migrations`, `ai-agent-design` and
`agent-evals`. The app's own style wins: one file per service, short functions and SQL in place.

## Branch
- Code goes on a new branch, `suhas/s3-candidates`, made from `suhas/s2-ai`, because S3 builds on S2's AI file
  and changes the same jobs file. Its pull request opens after S2's AI pull request is merged, and Deekshitha
  reviews it.
- The first commit holds the S3 spec, critique and this plan.

## Depends on
- **Akhil, before T1 and T8:** agrees to the three new events, the codes `INC_CAND_005` to `INC_CAND_010`, and the
  changes to the job runner listed below. Copilot's status change and "add to job" will meet BR-5 and BR-6
  refusals; this is agreed with him before S3 ships (spec section 4).
- **Deekshitha, before T1 and T7:** agrees to the change to `redact_candidate`, to her retention sweep calling
  `expireCopies()`, and to the one line in her retention test. Her decline and "back to reviewed" moves meet BR-5;
  this is agreed with her before S3 ships.
- **Praneeth:** told that booking should call `moveStage()` and that the room's Resume drawer can use
  `GET /candidate-documents/:id`. S3 doesn't change his files.
- **A PostgreSQL 16 server (`DATABASE_URL`)** for AC-11 (b) and (c), AC-27 and the 2,000-row timing in AC-2.
  None is installed on Suhas's computer. Without it those cases are skipped and the other tests still run.
- **For T11 only:** Akhil's real router with a test key, and two recruiters' scores for the eval cases.

## Approach
S3 extends `services/core-node/candidates-pipeline-service.ts` and keeps its patterns: a route checks the
role with `staff(...)` and the body with Zod, all work runs in `db(c, …)` so the database hides other companies'
rows, and `audit()` and `emit()` write the history row and the event in the same transaction
(`packages/server-kit/records.ts:9`, line 20).

AI code goes in one new file, `services/core-node/candidates-ai.ts`, built like S2's
`services/core-node/jobs-ai.ts`: ask through Akhil's `aiComplete()`, ask once more after an unusable answer,
give up after 25 s, and check every answer with Zod before it is used.

Data flow for AI: a change (new application, read resume, changed skills, years or job fields) emits a request
event in its transaction. Akhil's relay turns it into a background job at a lower priority than messages. The
job reads what it needs in one short transaction, calls the router with no transaction open, then in a second
transaction reads the application and candidate again (ERR-5) and saves only if the answer is still wanted.

Decisions, each with the alternative rejected:
1. **Stage rules** are one table of allowed moves and one function, `moveStage()`, used by the
   `PATCH /applications/:id` route and exported for other modules. Rejected: a database trigger, which can't
   return the `INC_CAND_*` codes or skip quietly.
2. **The import** keeps the app's single request and transaction, with a savepoint per row (EC-4). Rejected: a
   worker and an upload address, which Suhas decided against.
3. **Background work** uses Akhil's job runner through events, not new tables. A newer score request is found by
   looking for a newer queued job for the same application, so no new column is needed. Rejected: S3's own
   queue table, which the spec doesn't list.
4. **Job-level rescoring** goes through `rescoreJob()`; S2's job save calls it in place of `rematch()`. The relay
   runs the first one at once, and any more within 10 minutes once those minutes are over.
5. **Phone cleaning** is S3's own function with India as the default country. It no longer uses the identity
   service's `phone`, which accepts only international numbers.
6. **The new `ai_match_status` column defaults to `rules`,** so rows that sample data or other code insert
   without it still read correctly (a score from the rules, or "Not scored"). S3's own code always sets it.
7. **Undo script** goes in `db/rollback/`, as for S2, because the app runs every `.sql` file in `db/migrations`.

## Changes outside Suhas's files
Each is small and needs its owner's yes in the pull request.

| File | Owner | Change |
|---|---|---|
| `packages/shared-contracts/error-codes.json` | Akhil | `INC_CAND_005` to `INC_CAND_010` |
| `packages/shared-contracts/events.json` | Akhil | `application.created`, `application.stage_changed`, `candidate.merged` |
| `services/workers/index.ts` | Akhil | The relay turns S3's request events into `parse_resume` and `score_application` jobs at a lower priority, and `delete_file` jobs that retry until they succeed; three handlers that call S3's functions |
| `services/workers/index.ts` | Deekshitha | The retention sweep calls S3's `expireCopies()` instead of deleting resume rows by upload date |
| `db/migrations/201_s3_candidates.sql` | Deekshitha | `redact_candidate` keeps merge logs and empties their snapshot instead of deleting them |
| `tests/platform.test.ts` | Deekshitha | The retention test moves `expires_at` back instead of `created_at`, because S3 expires resumes by `expires_at` (BR-12) |

## Tasks
1. **T1** — Branch, migration and contracts: make `suhas/s3-candidates`; migration 201 with `candidate_aliases`
   and its tenant isolation, the `candidates` checks (existing `ats_source` values made lower case first), unique
   indexes that skip erased rows, `parse_status` and the one-primary-resume index, `applications.version`,
   `ai_match_status` and whole-number scores (existing scores rounded first); the undo script; the six codes and
   three events · ACs: AC-9 · files: `db/migrations/201_s3_candidates.sql`, `db/rollback/201_s3_candidates.sql`,
   `packages/shared-contracts/error-codes.json`, `packages/shared-contracts/events.json` · done when: the
   migration runs on an empty database and on sample data, the undo script reverses it, and the tagged tests for
   AC-9 and the contract test pass
2. **T2** — Matching: the email and Indian phone rules, matching on aliases, the 409 that lists every match (looked
   up again after a unique-index clash), matching on a changed email or phone, `INC_CAND_005` with the existing
   application's id from `POST /applications`, and `apply()` handing back an existing application to S10 ·
   ACs: AC-1, AC-10, AC-17 · files: `services/core-node/candidates-pipeline-service.ts` · done when: tagged tests
   for AC-1, AC-10 and AC-17 pass, and Deekshitha's duplicate test still passes
3. **T3** — Stages and open jobs: the stage table with the version checked first, `moveStage()` with
   `skipIfRefused` and `roundId`, only open jobs take new applications (also `POST /candidates` with a `job_id`),
   the two application events, audit rows written against the candidate; the stage picker sends `version` and shows
   a refusal · ACs: AC-18, AC-19, AC-31 · files: `services/core-node/candidates-pipeline-service.ts`,
   `apps/web/components/candidate-form.tsx`, `apps/web/app/(app)/candidates/**`, `apps/web/app/(app)/jobs/**` ·
   done when: tagged tests for AC-18, AC-19 and AC-31 pass
4. **T4** — CSV import: the exact header names, 2,000 rows and 2,000,000 characters, text that isn't UTF-8, a
   savepoint per row, the outcomes and counts, one audit row per batch, the row and batch events,
   `GET /candidates/import-csv/latest`, and logs with no row contents; the import screen shows the last import when
   the answer was lost · ACs: AC-2, AC-11, AC-12, AC-29 · files: `services/core-node/candidates-pipeline-service.ts`,
   `apps/web/app/(app)/candidates/**` · done when: tagged tests for AC-2, AC-11, AC-12 and the import half of AC-29
   pass, and Deekshitha's import test still passes
5. **T5** — Merge: refused with `INC_CAND_010` for interviews, scorecards, consent records or a shared job; moves
   only applications and documents; the kept profile unchanged; aliases, including the merged one's own; the
   primary resume rule; the merge log and event · ACs: AC-13, AC-14 · files:
   `services/core-node/candidates-pipeline-service.ts`, `apps/web/app/(app)/candidates/**` · done when: tagged
   tests for AC-13 and AC-14 pass
6. **T6** — Access and resumes: the limited profile and resume download for an assigned interviewer, 401, 403 and
   404 as NFR-4 says, `INC_CAND_009` for refused uploads, the only primary resume, `parse_status = pending`, a
   stored file deleted again when its upload fails, and 404 `INC_CAND_002` for another company's download ·
   ACs: AC-15, AC-20 · files: `services/core-node/candidates-pipeline-service.ts` · done when: tagged tests for
   AC-15 and AC-20 pass
7. **T7** — Erasure and retention: BR-7's steps, also for profiles merged into the candidate and for import rows
   with the same cleaned email or phone; merge logs kept with an empty snapshot; file deletions as retried jobs;
   `expireCopies()` for resumes, what was read from them, and old import rows; the sweep calls it · ACs: AC-16,
   AC-33 · files: `services/core-node/candidates-pipeline-service.ts`, `db/migrations/201_s3_candidates.sql`,
   `services/workers/index.ts` · done when: tagged tests for AC-16 and AC-33 pass, and Deekshitha's erasure and
   retention tests pass
8. **T8** — AI resume reading: the `parse_resume` job with `resume_parse`, at most 30,000 characters, empty text
   failing at once, readings checked against the `POST /candidates` limits, errors that end a job at once, typed
   values kept, readings saved only for the current primary resume, and reader logs with no resume text · ACs:
   AC-23, AC-29, AC-32 · files: `services/core-node/candidates-ai.ts`,
   `services/core-node/candidates-pipeline-service.ts`, `services/workers/index.ts` · done when: tagged tests for
   AC-32, the reading half of AC-23 and the reader half of AC-29 pass
9. **T9** — AI match score: the `score_application` job with `match_score` and a profile without personal details;
   the four statuses; retries with the runner's waits, then `rules`; lower priority than messages; answers checked
   again before saving; `rescoreJob()`, called from S2's job save; "Score with AI"; the score's label on the job
   page and the candidate page · ACs: AC-5, AC-8, AC-22, AC-23, AC-26, AC-28, AC-30 · files:
   `services/core-node/candidates-ai.ts`, `services/core-node/candidates-pipeline-service.ts`,
   `services/core-node/jobs-questions-service.ts`, `services/workers/index.ts`, `apps/web/components/candidate-form.tsx`,
   `apps/web/app/(app)/candidates/**`, `apps/web/app/(app)/jobs/**` · done when: tagged tests for these ACs pass
10. **T10** — Search and lists: search on the cleaned phone, newest first then by id, at most 500 candidates and
    1,000 applications, and the indexes that keep a search of 50,000 candidates under 250 ms on PostgreSQL ·
    ACs: AC-27 · files: `services/core-node/candidates-pipeline-service.ts`, `db/migrations/201_s3_candidates.sql` ·
    done when: the tagged test for AC-27 passes on PostgreSQL 16
11. **T11** — Eval suite `innoclique-match-score-v1`: 100 resume and job pairs written for the suite, scored by two
    recruiters; 10 hidden-instruction cases with their clean resumes; 20 fairness pairs; a judge from a different
    AI provider, with a person checking 20 verdicts · ACs: AC-7, AC-24, AC-25 · files:
    `sdd/evals/innoclique-match-score-v1/**` · done when: `sdd gate eval` passes the thresholds in section 11 of the
    spec

12. **T12** — AI switched off until the eval passes (BR-13): `AI_CANDIDATES`, read each time; with it off,
    `requestScore()` asks for nothing, a new or rescored application gets the rules score with `ai_match_status = rules`,
    an upload asks for no reading and rescores with the rules, a reading or scoring job that runs makes no AI call,
    `POST /applications/:id/score` answers 404 first and then HTTP 503 `INC_AI_001`, and "Score with AI" is hidden when
    `GET /hiring-ai` says off; the test run turns both settings on, as every other test expects, and the eval harness
    turns `AI_CANDIDATES` on itself · ACs: AC-34, AC-35 · files: `services/core-node/hiring-ai.ts`,
    `services/core-node/candidates-pipeline-service.ts`, `services/core-node/candidates-ai.ts`,
    `apps/web/components/candidate-form.tsx`, `tests/support.ts`, `tests/evals/match-server.ts` · done when: the tagged
    test for AC-34 passes, and AC-35 is checked in the browser with a screenshot in the review

T1 to T7 and T10 need no AI and can be reviewed as a first pull request. T8 and T9 use Akhil's example answers
on a developer's computer and make the second. T11 waits for the real router and the recruiters' scores.

## Files in scope
- `services/core-node/candidates-pipeline-service.ts`
- `services/core-node/candidates-ai.ts`
- `services/core-node/hiring-ai.ts` — the `AI_JOBS` and `AI_CANDIDATES` switches, shared with S2 (BR-13)
- `services/core-node/jobs-questions-service.ts` — only to call `rescoreJob()` in place of `rematch()`
- `services/workers/index.ts` — only the relay for S3's request events, the three job handlers and the sweep's call to `expireCopies()`
- `packages/shared-contracts/error-codes.json` — only the `INC_CAND_*` entries
- `packages/shared-contracts/events.json` — only the three new events
- `db/migrations/201_s3_candidates.sql`
- `db/rollback/201_s3_candidates.sql`
- `apps/web/app/(app)/candidates/**`
- `apps/web/components/candidate-form.tsx`
- `apps/web/app/(app)/jobs/**` — only the applicants list's score and stage on the job page
- `sdd/evals/innoclique-match-score-v1/**`

## Test strategy
Every test name starts with its tag, for example `test('S3.AC-18 refuses offer to screening', …)`. Tests follow
`tests/platform.test.ts` and S2's tests: the real app in memory, with the real database rules, signed in as sample
people, using `tests/support.ts`. Only the AI router is replaced, with scripted answers (`tests/support-ai.ts`):
valid, unusable, an error, a slow answer, and one held until the test releases it. Background jobs are run by
calling the runner in the test with its local waits (2, 4, 8 and 16 s). Log lines are captured to check AC-29.
Cases that need PostgreSQL 16 are in `tests/s3-postgres.test.ts` and run only when `TEST_DATABASE_URL` names an empty database ending in `_test`; otherwise they are reported as skipped. Shared helpers are in `tests/support-s3.ts`.

| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | integration | `tests/s3-candidates.test.ts` | Audit rows and events counted |
| AC-2 | integration | `tests/s3-import.test.ts`, `tests/s3-postgres.test.ts` | 500-row file; the 2,000-row timing runs through the web app on PostgreSQL |
| AC-5 | integration | `tests/s3-ai-score.test.ts` | No other jobs queued; three triggers |
| AC-7 | eval | `sdd/evals/innoclique-match-score-v1/` | 100 pairs; judge from a different provider |
| AC-8 | integration | `tests/s3-ai-retries.test.ts` | Runner's local waits; attempts timed within 2 s |
| AC-9 | integration | `tests/s3-access.test.ts` | Reads as the services' database role |
| AC-10 | integration | `tests/s3-candidates.test.ts` | Phones in four formats, an alias, two adds at once |
| AC-11 | integration | `tests/s3-import.test.ts`, `tests/s3-postgres.test.ts` | (b) and (c) on PostgreSQL |
| AC-12 | integration | `tests/s3-import.test.ts` | Seven files, (a) to (g) |
| AC-13 | integration | `tests/s3-merge.test.ts` | Counts rows in every other table before and after |
| AC-14 | integration | `tests/s3-merge.test.ts` | Four refused pairs, another company, unknown id |
| AC-15 | integration | `tests/s3-access.test.ts` | Interviewer, candidate pass, other company |
| AC-16 | integration | `tests/s3-erase.test.ts` | File store that refuses the first delete |
| AC-17 | integration | `tests/s3-candidates.test.ts` | Two posts at the same moment |
| AC-18 | integration | `tests/s3-stages.test.ts` | Table of 33 allowed and 39 refused moves |
| AC-19 | integration | `tests/s3-stages.test.ts` | Five job statuses |
| AC-20 | integration | `tests/s3-files.test.ts` | Needs a real HTTP server for the 12 MB upload |
| AC-22 | integration | `tests/s3-ai-regions.test.ts` | Every India model fails; counts the router's attempts |
| AC-23 | integration | `tests/s3-ai-read.test.ts` | Reads the requests the scripted router receives |
| AC-24 | eval | `sdd/evals/innoclique-match-score-v1/` | 10 hidden-instruction cases |
| AC-25 | eval | `sdd/evals/innoclique-match-score-v1/` | 20 fairness pairs |
| AC-26 | integration | `tests/s3-ai-load.test.ts` | A message job queued during the import's scoring |
| AC-27 | integration | `tests/s3-search.test.ts`, `tests/s3-postgres.test.ts` | PostgreSQL, 50,000 candidates and 100,000 applications |
| AC-28 | integration | `tests/s3-ai-score.test.ts` | Three unusable answers |
| AC-29 | integration | `tests/s3-import.test.ts`, `tests/s3-ai-read.test.ts` | Captured log lines |
| AC-30 | integration | `tests/s3-ai-score.test.ts` | Router that holds answers; calls the job functions directly |
| AC-31 | integration | `tests/s3-stages.test.ts` | Calls `moveStage()` the way booking and decline would |
| AC-32 | integration | `tests/s3-ai-read.test.ts` | Scanned PDF, 40,000-character file, bad reading, `INC_AI_005` |
| AC-33 | integration | `tests/s3-erase.test.ts` | Dates moved back in the database |

Contract test: `tests/s3-contracts.test.ts` checks `INC_CAND_005` to `INC_CAND_010`, the three events and the error
details.

**May already pass:** AC-29's import half may pass before any S3 code exists. The red gate refuses a test that
already passes unless a person allows it with a reason; Suhas is asked then.

## Risks / rollback
- **The other teams' tests:** Deekshitha's, Akhil's and S2's tests must all pass after every task. Only the retention
  test line named above may change. Copilot's stage tests were checked and use only moves BR-5 allows; if any other
  test breaks, the pull request lists it and its owner agrees before merging.
- **Migration on tables with data:** existing scores are rounded and `ats_source` values made lower case before the
  new checks. Existing applications get `rules` or `none`, and existing documents `completed`. The undo script
  reverses it.
- **No PostgreSQL here:** the PostgreSQL cases can't run on Suhas's computer until a server is available, so they are
  shown as skipped, not passed, in the report.
- **One job runner for every company:** a 25 s AI call holds the runner, so a message queued meanwhile waits up to
  25 s, within NFR-6's 60 s. Larger loads need Akhil's runner to run jobs side by side, which S3 doesn't change.
- **AWS later:** when C1 moves the app to AWS, files move to the bucket and the job runner may change. The spec
  leaves both to C1.
- **Rollback:** each task is its own commit and can be reverted alone, the migration with its undo script.
