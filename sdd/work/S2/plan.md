---
item: S2
planned: 2026-12-14
---

# Plan — S2

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

This replaces the plan of 2026-12-11, which was for the AWS design. The base is now Deekshitha's app:
`origin/main` of `deekshithaaa10/senoryx-platform`, commit 528accf.

## Stack
Versions come from the app's `package.json`, `apps/web/package.json` and `tsconfig.json`:
- TypeScript on Node.js 22 or newer, run with `tsx`. Hono for the API, Zod 4 for input checks.
- PostgreSQL through plain SQL. Locally and in tests it is PGlite, which runs inside the app.
- Next.js 15, React 19 and Tailwind 4 for the screens.
- Tests use Node's own test runner (`node:test`).

Stack skills that apply: `node-backend`, `react-typescript`, `data-migrations`, `ai-agent-design` and
`agent-evals`. The app's own style wins: one file per service, short functions and SQL in place.

## Branch
- Code goes on a new branch, `suhas/s2-jobs`, made from `origin/main`. `main` changes only through a pull
  request that Deekshitha reviews.
- The workflow's gates need the specs, the toolkit and the code in one folder. So the first commit brings
  over `sdd/`, `.sdd/`, `tools/sdd-aidlc/`, `docs/` and `CLAUDE.md` from `suhas/specs-and-design`. None of
  them exists on `main`, so nothing clashes. Our empty service folders stay behind.

## Depends on
- **Deekshitha, before T1:** agrees that her app is the base, pushes any newer work, and agrees to the
  changes to her files listed under "Changes outside Suhas's files".
- **Akhil, before T2 and T6:** agrees to the events `job.status_changed` and `job.description_changed`,
  and to `aiComplete()` and its stand-in. S2 doesn't wait for his router: the stand-in returns saved
  answers until it exists.
- **Praneeth, before T5:** agrees to the two small changes in the interviews service.
- **For T9 only:** Akhil's real router with a test key, and an expert's answers for the 100 cases.

C2 no longer blocks S2. The app already has `npm install`, `npm test`, `npm run db:reset`, a local
database, sample data and sample sign-in. Only the AI stand-in was missing, and T6 adds it.

**Since 2026-12-14:** Akhil's branch `AKHIL` has the AI router, `aiComplete()`, the prompts `question_gen`,
`jd_enhance` and `jd_parse` (`db/migrations/401`) and example answers for a developer's computer. S2 uses all of
them and builds none of its own. T6 to T8 are on `suhas/s2-ai`, which holds `suhas/s2-jobs` and that branch, and
reach `main` after both. The AI tests now use Akhil's names for the values and the pass mark; what they check is the
same. `tests/s2-ai-router.test.ts` goes through the real router.

## Approach
S2 extends `services/core-node/jobs-questions-service.ts` and follows its patterns:
- a route checks the role with `staff(...HIRING)`, then the body with Zod;
- all work runs in `db(c, …)`, so the database hides other companies' rows
  (`packages/server-kit/db.ts`, `scoped`);
- `audit()` and `emit()` write the history row and the event in the same transaction
  (`packages/server-kit/records.ts`).

AI code goes in one new file, `services/core-node/jobs-ai.ts`: the calls, the second try, the deadline and the
check of each answer. It reaches the router only through Akhil's `aiComplete()` in `packages/server-kit/ai.ts`.

Data flow for an AI call: read what is needed in one short transaction; call the router with no
transaction open; check the answer; then, in a second transaction, lock the job and round, check the rules
again (EC-8) and save, only if the deadline hasn't passed.

Decisions, each with the alternative rejected:
1. **Job status rules** are one table of allowed moves and one pure function in the jobs service.
   Rejected: a database trigger, which can't return the `INC_JOB_*` codes.
2. **Read-only jobs** use one helper, `editableJob(tx, id)`, called by every route that changes a job, its
   rounds or its questions. It locks the job row, so a job can't be closed halfway through another change.
   Rejected: a check in each route, which is easy to forget.
3. **Changing only the fields sent:** the schemas for a `PATCH` are separate from the ones that create, and
   hold no default values. The app builds one from the other, which keeps the defaults and caused F-27.
4. **Version check** keeps the app's `UPDATE … WHERE version = $2` and changes its code to `INC_JOB_008`.
   The job is looked up before `version` is checked, so another company's job still returns 404.
5. **Round order** keeps the app's two-step renumbering, which works.
6. **The AI deadline** is 25 s in total, from a setting that tests shorten, so no test waits 25 s.
   Rejected: fake timers, which also stop the in-memory database.
7. **Undo script** goes in `db/rollback/`, not `db/migrations/`. The app runs every `.sql` file in
   `db/migrations` in name order, so a `.down.sql` file there would run as a migration.

## Changes outside Suhas's files
Each is small and needs its owner's yes in the pull request.

| File | Owner | Change |
|---|---|---|
| `package.json`, `.gitignore`, `reports/.gitkeep` | Deekshitha | `npm test` also writes `reports/junit.xml`, which the gates read |
| `tests/platform.test.ts` | Deekshitha | Set-up switches `ai_interviews` on for the sample company. Without that, BR-4 fails 14 of her 25 tests, because they create an AI round. Three expected codes change: reorder after booking `INC_JOB_004`, deleting a booked round `INC_JOB_006`, stale save `INC_JOB_008` |
| `packages/server-kit/files.ts` | Deekshitha | An upload is refused once more than 10 MB has arrived, and a cut-off upload returns 400 instead of 500. This also protects resume uploads |
| `packages/shared-contracts/events.json` | Akhil | Two new job events |
| `services/core-node/interviews-room-service.ts` | Praneeth | The interview page lists only accepted questions, and booking on a `filled` or `closed` job no longer says "Reopen it" |

## Tasks
1. **T1** — Branch and test report: make `suhas/s2-jobs`, bring over the workflow files, set the lint
   command to empty in `.sdd/config.json` (the app has none), and make `npm test` write the report. Add
   `tests/support.ts` with sign-in and sample helpers for S2's tests · ACs: AC-8, AC-9 · files:
   `package.json`, `.gitignore`, `reports/.gitkeep`, `.sdd/config.json`, `tests/support.ts` · done when:
   her 25 tests still pass, the report lists them, and the tagged tests for AC-8 and AC-9 run
2. **T2** — Migration and contracts: `jd_raw_text` may be empty while `draft` or `closed`; the check on
   platform questions; `job_round_questions.review_status`; `job_rounds.suggested_passing_score` and
   `suggested_passing_reason`; codes `INC_JOB_004` to `INC_JOB_008`; the two events · ACs: AC-5, AC-7,
   AC-11, AC-14, AC-16 · files: `db/migrations/200_s2_jobs_questions.sql`,
   `db/rollback/200_s2_jobs_questions.sql`, `packages/shared-contracts/error-codes.json`,
   `packages/shared-contracts/events.json` · done when: the migration runs on an empty database and on
   one with sample data, the undo script reverses it, and the contract test passes
3. **T3** — Job rules: the status table, read-only `filled` and `closed` jobs, drafts without a
   description, the version rules and the two events. A job is no longer marked `filled` when a candidate
   is hired. The job form offers only allowed statuses, saves a draft without a description, and calls its
   score "Ranking target" so it isn't taken for a round's pass mark · ACs: AC-7, AC-14, AC-18 · files:
   `services/core-node/jobs-questions-service.ts`, `services/core-node/candidates-pipeline-service.ts`,
   `apps/web/components/job-form.tsx`, `apps/web/app/(app)/jobs/**` · done when: tagged tests for AC-14
   and AC-18 pass, and AC-7's first open returns 400
4. **T4** — Job files: attaching a file to a job without a description fills it and the empty fields, with
   experience and pay only as pairs; a file with no readable text is marked `failed`; the upload limit;
   the form can leave the work style empty · ACs: AC-1, AC-7, AC-10 · files:
   `services/core-node/jobs-questions-service.ts`, `packages/server-kit/files.ts`,
   `apps/web/app/(app)/jobs/**`, `apps/web/components/job-form.tsx` · done when: tagged tests for AC-1,
   AC-7 and AC-10 pass
5. **T5** — Rounds and questions: a save changes only the fields sent (F-27); the order lock; the
   booked-round lock; human rounds only while `ai_interviews` is off, on the screen too; interviewers see
   only accepted questions · ACs: AC-2, AC-3, AC-5, AC-6, AC-12, AC-17 · files:
   `services/core-node/jobs-questions-service.ts`, `services/core-node/interviews-room-service.ts`,
   `apps/web/app/(app)/jobs/**`, `apps/web/components/job-form.tsx` · done when: tagged tests for these
   ACs pass
6. **T6** — AI questions, pass mark and approval: with Akhil's `aiComplete()` and prompts;
   `POST /rounds/:id/generate-questions`; accept, edit and delete; the suggested pass mark with its reason;
   approval refused while a suggestion is waiting or no question is accepted; the rules checked again before
   saving; "Generate with AI" and the suggestions on the job page · ACs: AC-11, AC-13, AC-16, AC-19,
   AC-21 · files: `services/core-node/jobs-ai.ts`,
   `services/core-node/jobs-questions-service.ts`, `apps/web/app/(app)/jobs/**`,
   `apps/web/components/question-form.tsx` · done when: tagged tests for AC-11, AC-13, AC-16 and AC-19
   pass, and AC-21's two Generate cases pass
7. **T7** — Improve a description: the endpoint with its retry and deadline, and "Improve with AI" on the
   job page with keep or discard · ACs: AC-15 · files: `services/core-node/jobs-ai.ts`,
   `services/core-node/jobs-questions-service.ts`, `apps/web/app/(app)/jobs/**` · done when: the tagged
   test for AC-15 passes
8. **T8** — Read a JD with AI: `POST /jobs/parse-jd` and attached files ask `jd_parse` first and fall back
   to the app's rule-based reader; a description typed meanwhile is kept · ACs: AC-20, AC-21 · files:
   `services/core-node/jobs-ai.ts`, `services/core-node/jobs-questions-service.ts`,
   `apps/web/components/job-form.tsx` · done when: the tagged tests for AC-20 and AC-21 pass
9. **T9** — Eval suite `innoclique-jd-questions-v1`: 100 invented JDs, each with an expert's list of
   requirements, one round and the expert's pass mark; a judge from a different AI provider, with a person
   checking 20 verdicts · ACs: AC-4 · files: `sdd/evals/innoclique-jd-questions-v1/**` · done when:
   `sdd gate eval` passes the thresholds in section 11 of the spec

10. **T10** — AI switched off until the eval passes (BR-11): `AI_JOBS` and S3's `AI_CANDIDATES`, read each time, in
   a small module both stories use; `GET /hiring-ai`; with `AI_JOBS` off, JD reading uses the rules without calling
   AI, Improve and Generate make their usual checks and then answer HTTP 503 `INC_AI_001`, and the job page hides both
   buttons; the test run turns both settings on, as every other test expects, and the eval harness turns `AI_JOBS` on
   itself · ACs: AC-22, AC-23 · files: `services/core-node/hiring-ai.ts`, `services/core-node/jobs-ai.ts`,
   `services/core-node/jobs-questions-service.ts`, `apps/web/app/(app)/jobs/**`, `tests/support.ts`,
   `tests/evals/jd-server.ts` · done when: the tagged test for AC-22 passes, and AC-23 is checked in the browser with
   a screenshot in the review

T1 to T5 need no AI and can be reviewed as a first pull request. T6 to T8 use the stand-in and make the
second. T9 waits for the real router.

## Files in scope
- `services/core-node/jobs-questions-service.ts`
- `services/core-node/jobs-ai.ts`
- `services/core-node/hiring-ai.ts` — the `AI_JOBS` and `AI_CANDIDATES` switches, shared with S3 (BR-11)
- `services/core-node/candidates-pipeline-service.ts` — only to stop marking a job `filled` automatically
- `services/core-node/interviews-room-service.ts` — only the question list and the "Reopen it" message
- `packages/server-kit/files.ts` — only the upload limit and cut-off uploads
- `packages/shared-contracts/error-codes.json` — only the `INC_JOB_*` entries
- `packages/shared-contracts/events.json` — only the two new job events
- `db/migrations/200_s2_jobs_questions.sql`
- `db/rollback/200_s2_jobs_questions.sql`
- `apps/web/app/(app)/jobs/**`
- `apps/web/components/job-form.tsx`
- `apps/web/components/question-form.tsx`
- `package.json`
- `.gitignore`
- `.sdd/config.json`
- `reports/.gitkeep`
- `sdd/evals/innoclique-jd-questions-v1/**`
- `docs/**` — brought over from `suhas/specs-and-design`, unchanged
- `tools/sdd-aidlc/**` — brought over from `suhas/specs-and-design`, unchanged
- `CLAUDE.md` — brought over from `suhas/specs-and-design`, unchanged
- `.gitattributes` — brought over from `suhas/specs-and-design`, unchanged

## Test strategy
Every test name starts with its tag, for example `test('S2.AC-14 refuses closed to open', …)`. Tests follow
`tests/platform.test.ts`: the real app in memory, with the real database rules, signed in as sample people.
Only the AI router is replaced, with scripted answers: valid, invalid JSON, a refusal, a slow answer, a pass
mark of 120, and one that makes a colleague's change before it answers.

| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | integration | `tests/s2-files.test.ts` | Looks at the stored key; other company gets 404 |
| AC-2 | integration | `tests/s2-questions.test.ts` | Edit the bank question's text only |
| AC-3 | integration | `tests/s2-rounds.test.ts` | One booked job, one with a shortlisted candidate |
| AC-4 | eval | `sdd/evals/innoclique-jd-questions-v1/` | 100 cases; judge from a different provider |
| AC-5 | integration | `tests/s2-questions.test.ts` | Two companies plus platform questions |
| AC-6 | integration | `tests/s2-rounds.test.ts` | Swap two rounds in one call |
| AC-7 | integration | `tests/s2-jobs.test.ts` | Title only, then attach a file |
| AC-8 | integration | `tests/s2-jobs.test.ts` | Interviewer, candidate and other company |
| AC-9 | integration | `tests/s2-overview.test.ts` | A new company with exact counts |
| AC-10 | integration | `tests/s2-files.test.ts` | Needs a real HTTP server for the two upload cases |
| AC-11 | integration | `tests/s2-ai-questions.test.ts` | Also opens the interview after cancelling it |
| AC-12 | integration | `tests/s2-rounds.test.ts` | The editor's options are checked by hand in the browser |
| AC-13 | integration | `tests/s2-ai-questions.test.ts` | Invalid JSON twice; slow router |
| AC-14 | integration | `tests/s2-jobs.test.ts` | Table of 7 allowed and 13 refused moves |
| AC-15 | integration | `tests/s2-ai-description.test.ts` | Refusal, slow router, save, draft without description |
| AC-16 | integration | `tests/s2-ai-questions.test.ts` | History row holds 70, 65 and the reason |
| AC-17 | integration | `tests/s2-rounds.test.ts` | Booked round of 60 min, pass mark 82, `external` |
| AC-18 | integration | `tests/s2-jobs.test.ts` | Two saves with the same version, one with none |
| AC-19 | integration | `tests/s2-ai-questions.test.ts` | The whole approval path in order |
| AC-20 | integration | `tests/s2-ai-description.test.ts` | Valid, invalid twice, slow and no router |
| AC-21 | integration | `tests/s2-ai-questions.test.ts`, `tests/s2-ai-description.test.ts` | Router that approves, closes or types first |

Contract test: `tests/s2-contracts.test.ts` checks `INC_JOB_004` to `INC_JOB_008`, the two events and the
error envelope.

**Already true in the app:** AC-1, AC-6, AC-8 and AC-9 will probably pass before any S2 code exists. The red
gate refuses a test that already passes unless a person allows it with a reason. Suhas is asked then, with
the list.

## Risks / rollback
- **Deekshitha has newer work that isn't pushed:** her last push was on 2026-12-04. T1 starts from whatever
  `origin/main` is on that day, and this plan's file list is checked against it first.
- **Her tests:** all 25 must pass after every task. Only the lines named above may change.
- **Migration on tables with data:** it adds columns and loosens one rule. The undo script reverses it, and
  first gives jobs without a description the text "No description".
- **Jobs already in use:** jobs saved as `filled` or `closed` before S2 become read-only.
- **Rounds changed by F-27:** pass marks and lengths already reset by the bug can't be told apart from real
  choices, so S2 doesn't repair them. Recruiters should check rounds approved before the fix.
- **The stand-in on a real server:** it answers only when `APP_ENV` is `local`. Anywhere else, with no
  router address set, ERR-4 applies.
- **AWS later:** when C1 moves the app to AWS, files move to S3 links and large JDs may need a background
  worker. The spec leaves both to C1.
- **Rollback:** each task is its own commit and can be reverted alone, the migration with its undo script.
