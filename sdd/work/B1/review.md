---
item: B1
reviewed: 2026-12-18
---

# Review — B1

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

## Verdict
approve — both ACs are implemented and no critical or high finding is open; 2 medium and 1 low finding remain open.

The test result comes from the build gate, not from this review: the reviewer read the code and did not run the tests or the type check. After the review, the build gate passed (`gates/build-test-20261218T092914Z.log`: 207 passed, 0 failed, 4 skipped). Three earlier build attempts failed on tests outside this change: S6.AC-9 (a Friday date clash, fixed in pull request 7), S6.AC-3 (search speed) and S6.AC-11 (a timeout). The passing run used fewer test files at a time because the computer was short of memory; no test or limit was changed.

## Traceability
See `trace.md` (AC → code → test). Reviewer fills the Code column for any AC whose source is not tagged.

- AC-1: `services/core-node/reporting-analytics-service.ts:85`, `apps/web/lib/format.ts:27`, `apps/web/app/(app)/reports/[id]/page.tsx:31`, `apps/web/app/(app)/reports/page.tsx:18`
- AC-2: `apps/web/lib/format.ts:29`, `apps/web/app/(app)/jobs/[id]/page.tsx:154`, `apps/web/app/(app)/jobs/[id]/page.tsx:158`

Reverse check: every changed source line serves AC-1 or AC-2, and all five source files are in the RCA's scope. The weight keys and their order are unchanged and `packages/server-kit/scoreboard.ts` is not in the diff, so totals, ranks and saving stay the same. "Meets" at exactly the pass mark fits S2 section 4 (the lowest score that passes). The query change adds one column from a table already joined; access checks are unchanged.

## Findings
### F-1 [medium] The candidate page still colours a round's score against 75
- Area: correctness
- Where: apps/web/app/(app)/candidates/[id]/page.tsx:32
- Problem: `<Score v={i.score} />` shows the scorecard's overall score without a pass mark, so `Score` uses its default of 75 (`apps/web/components/ui.tsx:244`). A 73 in a round with pass mark 70 has the "not passed" colour here and the "passed" colour in the Reports list it links to. This was there before B1 and is outside its ACs, which cover only the report and the Reports list.
- Suggested fix: return `r.passing_score` from the interviews query (`services/core-node/candidates-pipeline-service.ts:236`) and pass it to `Score`, in B1 with a wider scope or in a follow-up bug.
- Status: open
- Resolution:
- Accepted by:

### F-2 [medium] The tests do not check that the pages use the new values
- Area: test_quality
- Where: tests/b1-report-pass-mark.test.ts:22
- Problem: the tests check the API values, `passNote` and the `RANKING_WEIGHTS` constant (lines 20, 22 and 32), but not the pages. If `reports/[id]/page.tsx:31` or `reports/page.tsx:18` went back to `benchmark_score`, which was the original defect, or the Ranking tab used another label, all three tests would still pass. AC-2's "no total or rank changes" has no assertion in these tests either; this review confirmed it only by reading the diff.
- Suggested fix: add a page-level check of the report, the Reports list and the Ranking tab for the 75/70/73 case, and an assertion that the total and rank are unchanged.
- Status: open
- Resolution:
- Accepted by:

### F-3 [low] With no pass mark, the Reports list falls back to 75
- Area: error_handling
- Where: apps/web/app/(app)/reports/page.tsx:18
- Problem: `s.passing_score ?? undefined` makes `Score` use its default of 75, while the report says "This round has no pass score." for the same scorecard. This should be rare: the API requires a pass mark for new rounds and refuses to delete a round with an interview that is not cancelled, but the column allows an empty value (`db/migrations/001_initial_schema.sql:201`).
- Suggested fix: show the score without a pass or fail colour when the round has no pass mark.
- Status: open
- Resolution:
- Accepted by:
