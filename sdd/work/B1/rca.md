---
id: B1
title: Reports use the wrong pass mark and ranking label
type: bug
related: S9
escaped: false
found_in_release: 
ai: false
created: 2026-12-18
---

# B1 — Reports use the wrong pass mark and ranking label

> Every defect points to a spec gap or a missing test; the fix closes that gap permanently.
> Exit gate (`sdd gate triage`): classification set, bug ACs with Given/When/Then,
> spec_gap → names the spec AC that closes it, eval_gap → names the golden case.

## Report
- Observed: (1) A report with a score of 73 says "Below the pass score of 75", although the round's pass mark is 70. (2) The Ranking tab calls one weight "Skill match with the resume", but that weight counts the AI interview score.
- Expected: (1) The report compares the score with the round's own pass mark, as S2 section 4 defines it. (2) The weight is called what it counts.
- Environment / version: GitHub main f467534, local app. Found by Suhas in the full browser test (task 60).
- Evidence: Suhas's message of 2026-12-18.

## Reproduction
1. Create a job with ranking target 75 and a Human 1:1 round with pass mark 70.
2. Finish an interview and submit a scorecard with an overall score of 73.
3. Open the report: it says "Below the pass score of 75". In the Reports list the score has the "not passed" colour.
4. Open the job's Ranking tab: the fourth weight reads "Skill match with the resume".

## Root cause
- Classification: spec_gap
- Why it happened: `services/core-node/reporting-analytics-service.ts:85` (CARD) returns only `jobs.benchmark_score`, so `apps/web/app/(app)/reports/[id]/page.tsx:31` and `apps/web/app/(app)/reports/page.tsx:18` use the job's target as the pass mark. `apps/web/app/(app)/jobs/[id]/page.tsx:138` labels `ai_screening_weight_pct` as the resume match, while `packages/server-kit/scoreboard.ts` fills that part from `ai_interview_reports.overall_ai_score`.
- Why it escaped: S9 section 12 leaves "Which pass mark applies?" open and no S9 AC states what the report compares with or what the weights are called, so no test checked either.
- Spec update: S9.AC-7
- Golden case: none

## Acceptance criteria
### AC-1: A report uses the round's pass mark
- Given a job with ranking target 75 and a round with pass mark 70
- When an interviewer submits an overall score of 73 and a recruiter opens the report and the Reports list
- Then both return the round's pass mark 70, and the report says the score is above the pass score of 70
- Test level: integration

### AC-2: The AI interview weight is called what it counts
- Given a job's ranking weights
- When a recruiter opens the Ranking tab
- Then the weight `ai_screening_weight_pct` is called "AI interview", and no total or rank changes
- Test level: unit

## Files in scope
- `services/core-node/reporting-analytics-service.ts`
- `apps/web/lib/format.ts`
- `apps/web/app/(app)/reports/page.tsx`
- `apps/web/app/(app)/reports/[id]/page.tsx`
- `apps/web/app/(app)/jobs/[id]/page.tsx`

## Fix notes
The calculation in `packages/server-kit/scoreboard.ts` is not changed. "Weighted total" on the report still compares with the job's ranking target, because it is a ranking score and not a round score.
