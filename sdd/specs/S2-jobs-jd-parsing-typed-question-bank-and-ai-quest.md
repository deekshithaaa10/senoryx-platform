---
id: S2
title: Jobs, JD Parsing, Typed Question Bank and AI Question Generation
type: story
parent: E1
ai: true
status: draft
created: 2026-12-02
---

# S2 — Jobs, JD Parsing, Typed Question Bank and AI Question Generation

## 1. Context
Recruiters need to create jobs manually or by uploading a JD file (PDF/DOCX/TXT), configure ordered interview rounds (AI Voice, AI Avatar, Human 1:1), pull from Standard and Technical question banks, and auto-generate role-specific questions with sample answers. Recruiters can also have AI improve a job's description and suggest each round's pass mark, as the SOW requires for Phase 1. Owned by `jobs-questions-service` (Node.js 22) and `jd-resume-parser-worker` (Python 3.12).

## 2. Scope
### In scope
- Job CRUD with structured JD fields, S3 pre-signed JD upload, and Job Detail UI ordering (Role Description top, Candidates & Schedules middle, Interview Questions bottom, Activity Timeline at bottom).
- Ordered `job_rounds` management with round locking once candidates start.
- Typed `question_bank` (`standard`, `technical`, `behavioral`, `coding`, `system_design`, `custom`) with platform defaults and tenant custom entries. Each company sees only its own questions and the platform's.
- Immutable question snapshotting into `job_round_questions`.
- Async JD parsing and AI question + sample-answer generation routed through `llm-router-service` and `prompt-registry-service`. Generated questions are suggestions until a recruiter accepts them.
- The hiring Overview screen for recruiters and org admins.
- AI improvement of a job's description on request. The recruiter keeps or discards the result.
- An AI-suggested pass mark for each round, generated with its questions and saved only when a recruiter accepts it.
- Moving a job between `draft`, `open`, `paused`, `filled` and `closed`.
### Out of scope
- Public career-site job posting syndication (Phase 3).
- An approval step for each round's question set. `job_rounds.kit_status` stays unused until expert reviewers arrive after launch, and scheduling does not check it.
- Creating embeddings. S6 indexes jobs from the events S2 emits.
- Marking a job `filled` automatically when hires reach `positions_target`. A recruiter marks it.

## 3. Interfaces (inputs / outputs)
- `POST /jobs`, `GET /jobs/:id`, `PATCH /jobs/:id` (fields, description and status; carries the `version` the client read), `POST /jobs/:id/jd-upload-url`
- `POST /jobs/:id/enhance-description` (returns an AI-improved description and changes nothing else)
- `POST /jobs/:id/rounds`, `PATCH /jobs/:id/rounds/:rid` (title, length, pass mark), `PATCH /jobs/:id/rounds/reorder`
- `GET/POST /question-bank`, `POST /jobs/:id/rounds/:rid/questions`, `POST /jobs/:id/rounds/:rid/generate-questions`
- `PATCH /jobs/:id/rounds/:rid/questions/:qid` (edit or accept a suggestion), `DELETE /jobs/:id/rounds/:rid/questions/:qid`
- Events: `job.created`, `job.jd_uploaded`, and new `job.status_changed` (tenant, job id, from, to) and `job.description_changed` (tenant, job id, version), each written to the outbox with the change. The two new events are to be agreed with Akhil, who owns `events.json`.
- Hiring Overview screen. It has no API of its own and shows totals from the jobs, candidates, interviews and Work Queue APIs.

## 4. Data contracts
- Tables: `jobs`, `job_documents`, `job_rounds`, `job_labels`, `job_label_links`, `question_bank`, `job_round_questions`.
- Database changes, from Suhas's migration range:
  - tenant isolation on `question_bank`, `job_labels` and `job_label_links`, and a check that a question has no tenant exactly when it is `platform_standard`;
  - `UNIQUE (job_id, round_order)` on `job_rounds` becomes `DEFERRABLE INITIALLY DEFERRED`, so rounds can be swapped;
  - `jobs.jd_raw_text` may be empty while the job is a `draft`;
  - `job_round_questions.review_status` (`suggested` or `accepted`, default `accepted`). Other modules read only accepted questions.
- `jobs.jd_ai_enhanced_text` holds the latest AI improvement. `jobs.jd_raw_text` changes only when a person saves a description.
- `job_rounds.passing_score` is the lowest `scorecards.overall_score` (0 to 100) with which a candidate passes that round. It changes only when a person sets or accepts a pass mark. S9 is asked to use the same rule for its open question on pass marks. `jobs.benchmark_score` is stored as entered and S2 doesn't use it.
- `job_rounds.suggested_passing_score` and `job_rounds.suggested_passing_reason` (new, may be empty) hold the AI's latest suggestion and its one-line reason until a person accepts or replaces it.
- AI prompts in `prompt-registry-service`, to be agreed with Akhil: `jd_parse` (file text), `jd_enhance` (title, description, skills; returns JSON with the improved description), and `question_gen` (title, saved description, skills, and the round's title, format and length). Questions and the pass mark are generated from the job's saved description.
- New error codes:
  - `INC_JOB_004` (409): "Rounds can't be reordered after candidates have moved on."
  - `INC_JOB_005` (409): "This job can't move from its current status to the one requested."
  - `INC_JOB_006` (409): "This round can't be changed after its interviews are booked."
  - `INC_JOB_007` (409): "This job is closed and can't be changed."
  - `INC_JOB_008` (409, retryable): "This job was changed by someone else. Reload it."

## 5. Business rules
- **BR-1**: Editing a `question_bank` record must never alter existing `job_round_questions` snapshots — ACs: AC-2
- **BR-2**: Round order cannot be modified once any application for the job has moved past `applied`, or any of its interviews is scheduled — ACs: AC-3, AC-6
- **BR-3**: A company sees and changes only its own questions and labels. It can also read the platform's standard questions, which have no tenant and are changed only by the platform superadmin — ACs: AC-5
- **BR-4**: While `ai_interviews` is off, a round can only be Human 1:1 Video — ACs: AC-12
- **BR-5**: An AI-generated question is a suggestion until a recruiter or org admin accepts it. Candidates are never asked a suggestion — ACs: AC-11
- **BR-6**: A job can be saved as a `draft` without a description, but becomes `open` only once it has one — ACs: AC-7
- **BR-7**: A new job starts as `draft`, or `open` when it has a description. Any other status in `POST /jobs` returns HTTP 400 `INC_SYS_001`. A job then moves only from `draft` to `open`, between `open` and `paused`, from `open` to `filled`, and from `draft`, `open` or `paused` to `closed`. Sending a job's current status is not a move. Any other move, including any move out of `filled` or `closed`, returns HTTP 409 `INC_JOB_005` and changes nothing. A `filled` or `closed` job is read-only: changing it, its rounds or its questions, improving its description or generating questions returns HTTP 409 `INC_JOB_007` — ACs: AC-14
- **BR-8**: Improving a description never changes `jd_raw_text`. The recruiter keeps an improvement by saving it as the description, and the audit log keeps the earlier text — ACs: AC-15
- **BR-9**: An AI-suggested pass mark is a whole number from 0 to 100 with a one-line reason. It is kept in `suggested_passing_score` with its reason, and saved to `job_rounds.passing_score` only when a recruiter or org admin accepts it. A suggestion outside 0 to 100 counts as an unusable answer under ERR-1 — ACs: AC-16

## 6. Requirements
- **REQ-1**: Persist full JD metadata (`jd_raw_text`, `must_have_skills`, `nice_to_have_skills`, `benchmark_score`, `positions_target`) and S3 `job_documents` — ACs: AC-1
- **REQ-2**: Support question banks for the six question types and snapshot selected questions into `job_round_questions` — ACs: AC-2
- **REQ-3**: Parse uploaded JD files in the background, and generate structured questions with sample answers, rubrics and a suggested pass mark for the round via `llm-router-service`. Generating from a typed description answers within the request — ACs: AC-4, AC-13, AC-16
- **REQ-4**: Show recruiters and org admins a hiring Overview of their company — ACs: AC-9
- **REQ-5**: Improve a job's description with AI on request via `llm-router-service`, answering within the request, and return the result for the recruiter to keep or discard — ACs: AC-4, AC-15

## 7. Edge cases
- **EC-1**: Uploading a JD file > 10 MB or unsupported MIME type must be rejected with HTTP 400 `INC_JOB_002` — ACs: AC-1
- **EC-2**: Attempting to reorder rounds after BR-2 locks them returns HTTP 409 `INC_JOB_004` and changes nothing — ACs: AC-3
- **EC-3**: An uploaded file whose real size or type differs from what was declared is deleted before it is read, and its `parse_status` becomes `failed` with `INC_JOB_002` — ACs: AC-10
- **EC-4**: Reordering rounds that are not locked swaps them, even though two rounds briefly share a number — ACs: AC-6
- **EC-5**: Improving a job that has no description returns HTTP 400 `INC_SYS_001` — ACs: AC-15
- **EC-6**: Once a round has an interview in any status other than `cancelled`, `PATCH /jobs/:id/rounds/:rid` changes only its title. A new length or pass mark returns HTTP 409 `INC_JOB_006` and changes nothing — ACs: AC-17
- **EC-7**: If a job has changed since the `version` a `PATCH /jobs/:id` carries, the API returns HTTP 409 `INC_JOB_008` and changes nothing. Each saved change adds 1 to `version` — ACs: AC-18

## 8. Error handling
- **ERR-1**: S2 calls `llm-router-service` once; the router handles provider fallback. If the answer still fails JSON schema validation, S2 asks once more, then returns HTTP 503 `INC_AI_001` and leaves existing questions unchanged. Generating gives up after 25 s in total, returns HTTP 503 `INC_AI_001` and saves nothing that arrives later — ACs: AC-13, AC-16
- **ERR-2**: An improvement is unusable if the router fails, or the answer is empty, doesn't match the `jd_enhance` output schema, or is longer than 20,000 characters. S2 asks once more, then returns HTTP 503 `INC_AI_001`, and neither `jd_raw_text` nor `jd_ai_enhanced_text` changes. Improving gives up after 25 s in total and saves nothing that arrives later — ACs: AC-15

## 9. Non-functional requirements
- **NFR-1** (performance): `GET /jobs/:id` p95 <= 250 ms; each AI call (JD parsing, description improvement, question generation) p95 <= 8 s — ACs: AC-1, AC-4
- **NFR-2** (security): S3 pre-signed URLs expire in <= 300 s and enforce tenant S3 key prefix — ACs: AC-1
- **NFR-3** (observability): Every job creation, status move, description change, round change (with the old and new pass mark, and the AI's reason when a suggestion is accepted) and question update writes an `entity_audit_logs` record for the Job Activity Timeline — ACs: AC-1, AC-14, AC-15, AC-16
- **NFR-4** (security): Recruiters and org admins create and change jobs, rounds and questions. Interviewers and candidates receive HTTP 403 `INC_AUTH_002`, and another company's job returns HTTP 404 — ACs: AC-8

## 10. Acceptance criteria

### AC-1: Job creation, JD upload validation and audit timeline
- Covers: E1.AC-2, REQ-1, EC-1, NFR-1, NFR-2, NFR-3
- Given an authenticated recruiter in Tenant A
- When they create a job via `POST /jobs`, then request upload URLs for a 1 MB `.pdf`, a 12 MB `.pdf` and a 1 MB `.exe`
- Then the job is persisted with an `entity_audit_logs` entry, the 1 MB `.pdf` receives a pre-signed S3 URL that expires within 300 s under Tenant A's key prefix, and the 12 MB `.pdf` and the `.exe` each return HTTP 400 `INC_JOB_002`
- Test level: integration

### AC-2: Typed question bank and immutable round snapshot
- Covers: E1.AC-2, REQ-2, BR-1
- Given a `technical` question Q1 exists in `question_bank` and is attached to Job J1 Round 1
- When Q1's text is edited in `question_bank`
- Then `job_round_questions` for J1 Round 1 retains the original snapshotted `question_text` and `sample_answer`
- Test level: integration

### AC-3: Round order lock after candidate activity
- Covers: E1.AC-2, BR-2, EC-2
- Given Job J1 has 2 rounds and Candidate C1 has a scheduled interview in Round 1
- When a recruiter calls `PATCH /jobs/J1/rounds/reorder`
- Then the API returns HTTP 409 with `error.code = "INC_JOB_004"` and round order remains unchanged
- Test level: integration

### AC-4: AI JD parsing and question generation quality
- Covers: E1.AC-2, REQ-3, REQ-5, ERR-1, NFR-1
- Given 100 benchmark JD files, none with a real company's private details, in eval suite `innoclique-jd-questions-v1`. Each case also holds an expert's list of the job's requirements, one round (title, format `human_video`, length) and the expert's pass mark for that round, as defined in section 4
- When `jd-resume-parser-worker` parses each JD, `jobs-questions-service` improves its description, and questions, sample answers and a pass mark are generated via `llm-router-service` from the parsed description and the case's round
- Then valid JSON schema pass rate >= 99%, rubric relevance accuracy >= 90%, improved descriptions add or drop no requirement on the expert's list in >= 95% of cases, the suggested pass mark is within 10 points of the expert's in >= 80% of cases, p95 latency <= 8 s for each AI call, and average cost <= INR 3.00 per JD including the improvement. Whether a requirement was added or dropped is judged by an AI model from a different provider than the one that wrote the improvement; a person checks 20 of its verdicts, and the run fails if they disagree with more than 2
- Test level: eval

### AC-5: Questions and labels stay within a company
- Covers: BR-3
- Given Tenant B has a custom question and a label, and the platform has a standard question
- When a recruiter of Tenant A lists, edits and creates questions and labels
- Then the list shows the platform question and none of Tenant B's, editing Tenant B's question or the platform question returns HTTP 404 and changes nothing, and Tenant A cannot save a platform question or a question without a tenant
- Test level: integration

### AC-6: Allowed reorder
- Covers: BR-2, EC-4
- Given Job J1 with rounds Screen (1) and Panel (2), and no applications past `applied`
- When a recruiter calls `PATCH /jobs/J1/rounds/reorder` with Panel first
- Then the API returns HTTP 200, Panel is 1 and Screen is 2
- Test level: integration

### AC-7: Draft job before its description is read
- Covers: BR-6
- Given a recruiter with only a job title and a JD file still to upload
- When they save the job as a draft, try to open it, upload the file, and try again after it has been read
- Then the draft is saved with HTTP 201, the first open returns HTTP 400 `INC_SYS_001`, and the second open returns HTTP 200 with the parsed description
- Test level: integration

### AC-8: Who can change jobs
- Covers: NFR-4
- Given Job J1 in Tenant A
- When an internal interviewer and a candidate pass of Tenant A try to change it, and a recruiter of Tenant B requests it
- Then the first two receive HTTP 403 `INC_AUTH_002` and the Tenant B recruiter receives HTTP 404
- Test level: integration

### AC-9: Hiring Overview
- Covers: REQ-4
- Given Tenant A has 3 open jobs, 6 candidates, 2 scheduled interviews and 4 open Work Queue tasks, and Tenant B has others
- When a recruiter of Tenant A opens the Overview
- Then it shows exactly 3, 6, 2 and 4, and nothing from Tenant B
- Test level: e2e

### AC-10: Uploaded file checked before reading
- Covers: EC-3
- Given an upload URL issued for a 1 MB `.pdf`
- When a 12 MB file, or an `.exe` renamed to `.pdf`, is uploaded with it
- Then the file is deleted without being read, `job_documents.parse_status` is `failed`, and the job page shows `INC_JOB_002`
- Test level: integration

### AC-11: AI questions need a person's acceptance
- Covers: BR-5
- Given a round with 3 AI-generated suggestions
- When a recruiter accepts one, edits and accepts one, and deletes one
- Then the round has 2 accepted questions with `source_origin = "ai_generated"`, and the round's questions as other modules read them contain only those 2
- Test level: integration

### AC-12: Only human rounds until the AI interview exists
- Covers: BR-4
- Given a tenant with `ai_interviews` off
- When a recruiter adds a round with format `ai_voice`
- Then the API returns HTTP 400 `INC_SYS_001` and the job editor offers only Human 1:1 Video
- Test level: integration

### AC-13: AI answers that can't be used
- Covers: ERR-1, REQ-3
- Given a round with 2 accepted questions, and an AI router that returns invalid JSON every time, or takes 30 s to answer
- When a recruiter clicks Generate in each case
- Then with invalid JSON the router is called exactly twice; in both cases the API returns HTTP 503 `INC_AI_001` within 25 s, and the round still has the same 2 questions
- Test level: integration

### AC-14: Job status moves
- Covers: BR-7, NFR-3
- Given Tenant A has jobs in every status, and every `draft` job has a description
- When a recruiter creates one job with no description and one with status `paused`; makes each of the 7 allowed moves, each on a fresh job in its starting status; saves an open job with `status: open` and a new title; tries each of the 13 moves BR-7 doesn't allow; and then changes the title of a `closed` job and generates questions for a `filled` job
- Then the first job is created as `draft` and the second returns HTTP 400 `INC_SYS_001`; each allowed move returns HTTP 200 and writes an `entity_audit_logs` record and a `job.status_changed` event; the open job stays `open` with its new title; each of the 13 moves returns HTTP 409 `INC_JOB_005`; the last two return HTTP 409 `INC_JOB_007`; and nothing else changes
- Test level: integration

### AC-15: Improving a description
- Covers: REQ-5, BR-8, EC-5, ERR-2, NFR-3
- Given an open job with description D1, a draft job with no description, and an AI router that returns D2
- When a recruiter improves the open job; improves it again while the router refuses every time; improves it again while the router takes 30 s; saves D2 as its description; and improves the draft job
- Then the first call returns HTTP 200 with D2, `jd_ai_enhanced_text` is D2 and `jd_raw_text` is still D1; the refusal is asked for twice and returns HTTP 503 `INC_AI_001`, and the slow call returns HTTP 503 `INC_AI_001` within 25 s, both leaving `jd_raw_text` as D1 and `jd_ai_enhanced_text` as D2; after saving, `jd_raw_text` is D2, the audit log holds D1 and a `job.description_changed` event is written; and the draft returns HTTP 400 `INC_SYS_001`
- Test level: integration

### AC-16: AI-suggested pass mark
- Covers: REQ-3, BR-9, ERR-1, NFR-3
- Given a Human 1:1 round with pass mark 70 and no interviews, and an AI router that suggests questions with pass mark 65 and reason R
- When a recruiter clicks Generate, reloads the round, accepts 65 with `PATCH /jobs/:id/rounds/:rid`, tries to set 120, and clicks Generate again while the router suggests 120 every time
- Then the first Generate returns the suggestions with 65 and R; after reloading, the round has pass mark 70 with suggestion 65 and reason R; after accepting, the pass mark is 65 and an `entity_audit_logs` record holds 70, 65 and R; setting 120 returns HTTP 400 `INC_SYS_001`; and the router suggesting 120 is called twice and the API returns HTTP 503 `INC_AI_001`, with the pass mark still 65 and no new suggestions saved
- Test level: integration

### AC-17: Rounds with booked interviews
- Covers: EC-6
- Given a round with one interview in status `scheduled`
- When a recruiter changes its title, then its length, then its pass mark
- Then the title change returns HTTP 200, and the other two return HTTP 409 `INC_JOB_006` and change nothing
- Test level: integration

### AC-18: Two people saving the same job
- Covers: EC-7
- Given an open job at version 3
- When two recruiters each send `PATCH /jobs/:id` with version 3, one moving it to `closed` and one to `paused`
- Then the first to arrive returns HTTP 200 and the job moves to version 4, the second returns HTTP 409 `INC_JOB_008`, and the job keeps the first one's status
- Test level: integration

## 11. Eval
- Suite: innoclique-jd-questions-v1
- Metrics & thresholds: overall relevance accuracy >= 90%, JSON schema validity >= 99%, improved descriptions add or drop no requirement >= 95%, suggested pass mark within 10 points of the expert's >= 80% (both judged as in AC-4), cost/JD <= INR 3.00 including the improvement, p95 latency <= 8 s per AI call, max regression <= 2%, at least 100 cases

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-10: revised after critique F-1 to F-15. Questions and labels isolated by company, round reorder fixed, draft jobs, new code INC_JOB_004, upload checks, 100-case eval, role rules, human rounds only until S7, AI questions need acceptance, no question-set approval at launch, hiring Overview added, embeddings left to S6.
- 2026-12-11: added the SOW's Phase 1 features, AI improvement of a description (REQ-5, BR-8, AC-15) and AI-suggested pass marks (BR-9, AC-16); job status moves (BR-7, AC-14); new code INC_JOB_005; eval widened to cover both.
- 2026-12-11: revised after critique F-16 to F-25. Pass mark defined; eval cases hold requirement lists and a round, with a named judge; round length and pass mark locked once interviews are booked (INC_JOB_006); new jobs start as draft and filled or closed jobs are read-only (INC_JOB_007); version check on saves (INC_JOB_008); events job.status_changed and job.description_changed; improvement retried once with a 25 s limit; round changes audited and AI suggestions stored; AC-14 tries all 13 blocked moves; AC-17 and AC-18 added.
