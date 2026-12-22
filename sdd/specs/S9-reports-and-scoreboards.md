---
id: S9
title: Reports and Scoreboards
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S9 — Reports and Scoreboards

## 1. Context
Recruiters and org admins compare candidates for a job and read the evidence behind each score. Split out of S4 so that the room and the reports have separate owners. Owned by `reporting-analytics-service`, which reads scorecards through events and APIs and never writes them.

## 2. Scope
### In scope
- A ranked scoreboard per job, with weights and a pass mark the org can change.
- The Reports screen: the list of scorecards, the evidence page for one interview, and export.
- Recalculating a job's scoreboard when a scorecard is submitted.
### Out of scope
- Writing scorecards and AI drafts (S4), and scheduled exports.

## 3. Interfaces (inputs / outputs)
- `GET /jobs/:id/scoreboard`, `PUT /jobs/:id/scoreboard-config`
- `GET /reports`, `GET /reports/:interviewId`, `POST /reports/export`
- Consumes the `scorecard.submitted` event

## 4. Data contracts
- Writes: `job_scoreboard_configs`, `job_scoreboard_entries`, `saved_reports`.
- Reads: `scorecards`, `scorecard_criteria_ratings`, `ai_interview_reports`, `applications`.

## 5. Business rules
- **BR-1**: Only scorecards confirmed by a person count towards the ranking — ACs: AC-1
- **BR-2**: A ranking never changes a candidate's stage — ACs: AC-1
- **BR-3**: The four weights of a job always add up to 100 — ACs: AC-3
- **BR-4**: A report compares a score with the pass mark of its own round (`job_rounds.passing_score`, S2 section 4), never with the job's ranking target. The weight `ai_screening_weight_pct` counts the AI interview score and is called "AI interview" — ACs: AC-7

## 6. Requirements
- **REQ-1**: Rank a job's candidates by weighted score and refresh the ranking after each submitted scorecard — ACs: AC-1, AC-2
- **REQ-2**: Let an org admin or recruiter change a job's weights and pass mark — ACs: AC-3
- **REQ-3**: Show the evidence for one interview and export it — ACs: AC-4

## 7. Edge cases
- **EC-1**: The same `scorecard.submitted` event delivered twice changes nothing the second time — ACs: AC-2
- **EC-2**: Candidates with equal scores share a rank — ACs: AC-1

## 8. Error handling
- **ERR-1**: Weights that do not add up to 100 return HTTP 400 `INC_SYS_001` and keep the old weights — ACs: AC-3

## 9. Non-functional requirements
- **NFR-1** (performance): `GET /jobs/:id/scoreboard` p95 <= 250 ms with 500 candidates on the job — ACs: AC-5
- **NFR-2** (security): Only recruiters and org admins of the tenant can open reports — ACs: AC-6
- **NFR-3** (audit): Changing weights and exporting a report each write an `entity_audit_logs` row — ACs: AC-3, AC-4

## 10. Acceptance criteria

### AC-1: Ranking
- Covers: E1.AC-4, REQ-1, BR-1, BR-2, EC-2
- Given a job with confirmed scorecards giving weighted totals of 90, 80 and 80, and one unconfirmed AI draft
- When a recruiter calls `GET /jobs/:id/scoreboard`
- Then the ranks are 1, 2 and 2, the candidate with only an AI draft is unranked, and no application's stage has changed
- Test level: integration

### AC-2: Refresh after a scorecard
- Covers: E1.AC-4, REQ-1, EC-1
- Given a job scoreboard with two candidates
- When `scorecard.submitted` for a third is delivered twice
- Then the scoreboard has three entries and the third appears once
- Test level: integration

### AC-3: Changing weights
- Covers: REQ-2, BR-3, ERR-1, NFR-3
- Given a job with the default weights
- When an org admin saves weights that add up to 100, then weights that add up to 90
- Then the first save re-ranks the job and writes one audit row, and the second returns HTTP 400 `INC_SYS_001` and changes nothing
- Test level: integration

### AC-4: Evidence page and export
- Covers: REQ-3, NFR-3
- Given a submitted scorecard with a transcript and 2 bookmarks
- When a recruiter opens the report and exports it
- Then the page shows the score, recommendation, strengths, gaps, transcript and both bookmarks, the export contains the same values, and one audit row records the export
- Test level: integration

### AC-5: Response time
- Covers: NFR-1
- Given a job with 500 ranked candidates
- When the scoreboard is requested 200 times
- Then p95 is at most 250 ms
- Test level: integration

### AC-6: Who can open reports
- Covers: NFR-2
- Given a report in Tenant A
- When an internal interviewer of Tenant A and a recruiter of Tenant B request it
- Then the interviewer receives HTTP 403 `INC_AUTH_002` and the Tenant B recruiter receives HTTP 404
- Test level: integration

### AC-7: The round's pass mark and the AI interview weight
- Covers: REQ-3, BR-4
- Given a job with ranking target 75, a round with pass mark 70, and a submitted score of 73
- When a recruiter opens the Reports list, the report and the Ranking tab
- Then the list and the report use pass mark 70, the report says the score is above it, and the Ranking tab calls `ai_screening_weight_pct` "AI interview"
- Test level: integration

## 12. Open questions
- How is the weighted total calculated? The database has weights for technical (45), behavioural (25), communication (15) and AI screening (15), but interviewers also rate problem solving and role fit, which have no weight, and each round has its own weight too.
- Which pass mark applies to the weighted total on the Ranking tab: the job's benchmark (75) or the scoreboard's minimum (75)? A single round's score uses the round's pass mark (BR-4).

## 13. Change log
- 2026-12-02: split out of S4. Added the Reports screen, weights, export and access rules.
- 2026-12-18: added BR-4 and AC-7 after bug B1: reports use the round's pass mark, and the AI screening weight is called "AI interview".
- 2026-12-21: the date filter on Reports (the Numbers tab and every download, including the scorecards CSV) is covered by S12, agreed by Deekshitha. S9 had no date filter written in it, so nothing here changes.
