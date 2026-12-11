---
id: S3
title: Unique Candidate Pipeline, CSV Import and Overlap-Safe Scheduling
type: story
parent: E1
ai: true
status: draft
created: 2026-12-02
---

# S3 — Unique Candidate Pipeline, CSV Import and Overlap-Safe Scheduling

## 1. Context
Recruiters must maintain one unique master profile per candidate within each tenant (preventing duplicate profiles across jobs), bulk-import candidates via CSV without failing entire batches. Owned by `candidates-pipeline-service`, `csv-bulk-import-worker`, and `jd-resume-parser-worker` (resumes).

## 2. Scope
### In scope
- Tenant-scoped unique candidate creation (`LOWER(email)`, `phone_e164`, `(ats_source, external_ats_ref)`) and duplicate merge audit (`candidate_merge_logs`).
- Async CSV bulk import via S3 + `csv-bulk-import-worker` with per-row outcomes (`created`, `reused`, `duplicate_skipped`, `invalid_row`).
- Resume upload (PDF, DOCX or TXT, up to 10 MB), parsing, and an AI match score from 0 to 100 with a written reason for each application.
### Out of scope
- Scheduling, interviewer availability and reminders (S8).

## 3. Interfaces (inputs / outputs)
- `POST /candidates`, `GET /candidates/:id`, `POST /candidates/merge`, `POST /candidates/import-csv`
- `POST /candidates/:id/resume-upload-url`, `POST /applications`, `PATCH /applications/:id/stage`

## 4. Data contracts
- Tables: `candidates`, `candidate_documents`, `candidate_merge_logs`, `candidate_import_batches`, `candidate_import_rows`, `applications`.

## 5. Business rules
- **BR-1**: A single unique candidate may apply to multiple jobs in the same tenant via `applications`, but cannot have two applications for the same `(tenant_id, job_id, candidate_id)` — ACs: AC-1
- **BR-3**: The match score is decision support. It never changes an application's stage — ACs: AC-5

## 6. Requirements
- **REQ-1**: Enforce tenant-scoped candidate uniqueness on email, phone, and ATS reference — ACs: AC-1
- **REQ-2**: Process CSV candidate imports asynchronously, reusing matching profiles and recording per-row outcomes — ACs: AC-2
- **REQ-4**: Parse uploaded resumes and store an `ai_match_score` with an `ai_match_rationale` for each application, without delaying the API response — ACs: AC-5, AC-7

## 7. Edge cases
- **EC-1**: CSV containing mixed valid rows, existing emails, and malformed emails must import valid rows, reuse existing profiles, and log invalid rows without aborting the batch — ACs: AC-2
- **EC-3**: An application whose candidate has no parsed resume has no score and shows "Not scored" — ACs: AC-8

## 8. Error handling
- **ERR-1**: PostgreSQL `23505` on `candidates` maps to HTTP 409 `INC_CAND_001` — ACs: AC-1
- **ERR-2**: When no allowed AI provider responds, the application is still created, the score stays empty, and scoring is retried in the background — ACs: AC-8

## 9. Non-functional requirements
- **NFR-1** (performance): Candidate search API p95 <= 250 ms; 500-row CSV import completes <= 15 s — ACs: AC-2
- **NFR-2** (security): All candidate documents stored in KMS-encrypted private S3 buckets with tenant-scoped access — ACs: AC-1
- **NFR-3** (observability): Emit `candidate.created` to `outbox_events` and append to `entity_audit_logs` — ACs: AC-1

## 10. Acceptance criteria

### AC-1: Unique candidate constraint and multi-job reuse
- Covers: E1.AC-3, REQ-1, BR-1, ERR-1, NFR-2, NFR-3
- Given `maya@example.in` exists in Tenant A attached to Job J1
- When a recruiter calls `POST /candidates` with `MAYA@EXAMPLE.IN` in Tenant A, then attaches the existing candidate to Job J2
- Then `POST /candidates` returns HTTP 409 `INC_CAND_001` and `POST /applications` succeeds with HTTP 201 linking the same `candidate_id` to J2
- Test level: integration

### AC-2: Fault-tolerant CSV bulk import
- Covers: E1.AC-3, REQ-2, EC-1, NFR-1
- Given a 50-row CSV with 40 new candidates, 8 existing emails, and 2 malformed emails
- When `csv-bulk-import-worker` processes the batch
- Then `candidate_import_batches` records `created_count = 40`, `reused_count = 8`, `skipped_count = 2`, `status = "completed"`, and `candidate_import_rows` logs every row outcome in <= 15 s
- Test level: integration

### AC-5: Match score stored without changing the stage
- Covers: E1.AC-9, REQ-4, BR-3
- Given a candidate with a parsed resume and an open job
- When a recruiter calls `POST /applications`
- Then it returns HTTP 201 before scoring finishes, and within 60 seconds the application has an `ai_match_score` from 0 to 100, a non-empty `ai_match_rationale`, and its original stage
- Test level: integration

### AC-7: Match score quality
- Covers: REQ-4
- Given suite `innoclique-match-score-v1` with a recruiter's score for each resume and job pair
- When each pair is scored
- Then at least 85% of scores are within 10 points of the recruiter's score
- Test level: eval

### AC-8: No resume or no AI provider
- Covers: EC-3, ERR-2
- Given a candidate without a resume, or a candidate with one while every allowed AI provider is failing
- When a recruiter calls `POST /applications`
- Then it returns HTTP 201 with `ai_match_score` null, and in the second case the score is stored after a provider recovers
- Test level: integration

## 11. Eval
- Suite: innoclique-match-score-v1
- Metrics & thresholds: within 10 points of the recruiter's score >= 85%, at least 100 cases, cost/score <= INR 2.00, p95 latency <= 8 s, max regression <= 2%

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-02: added match score and interviewer availability from the approved E1 (AC-9)
- 2026-12-02: moved scheduling and availability to S8. The numbers of the remaining items are unchanged, so there are gaps.
