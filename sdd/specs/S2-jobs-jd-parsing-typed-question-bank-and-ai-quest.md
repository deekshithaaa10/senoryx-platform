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
Recruiters need to create jobs manually or by uploading a JD file (PDF/DOCX/TXT), configure ordered interview rounds (AI Voice, AI Avatar, Human 1:1), pull from Standard and Technical question banks, and auto-generate role-specific questions with sample answers. Recruiters can also have AI improve a job's description and suggest each round's pass mark, as the SOW requires for Phase 1. S2 is built on Deekshitha's app, where one Node.js process runs every service. It lives in `jobs-questions-service` and that app's Jobs pages.

## 2. Scope
### In scope
- Job CRUD with structured JD fields, JD upload through the app, and the app's job page, with tabs for rounds and questions, candidates, ranking, details and activity.
- Ordered `job_rounds` management with round locking once candidates start.
- Typed `question_bank` (`standard`, `technical`, `behavioral`, `coding`, `system_design`, `custom`) with platform defaults and tenant custom entries. Each company sees only its own questions and the platform's.
- Immutable question snapshotting into `job_round_questions`.
- JD reading and AI question + sample-answer generation within the request, routed through `llm-router-service` and `prompt-registry-service`. Generated questions are suggestions until a recruiter accepts them.
- The hiring Overview screen for recruiters and org admins.
- AI improvement of a job's description on request. The recruiter keeps or discards the result.
- An AI-suggested pass mark for each round, generated with its questions and saved only when a recruiter accepts it.
- Moving a job between `draft`, `open`, `paused`, `filled` and `closed`.
- Approving a round's questions before its interviews can be booked, as the app already does.
- Stopping the app from marking a job `filled` by itself when a candidate is moved to `hired`. `filled` is final (BR-7), so a person marks it.
### Out of scope
- Public career-site job posting syndication (Phase 3).
- Review of a round's questions by outside experts (`kit_status = expert_requested`), which comes after launch.
- Pre-signed S3 upload links and a separate JD parsing worker. They come with the move to AWS (C1). Until then files go through the app's file store, which uses the same key layout.
- Creating embeddings. S6 indexes jobs from the events S2 emits.
- Job labels. Nothing in the app uses them yet, and its database already keeps them within a company.

## 3. Interfaces (inputs / outputs)
- Addresses follow the app, under `/v1`. A `PATCH` changes only the fields it carries, and a field sent with its current value is not a change.
- `POST /jobs`, `GET /jobs`, `GET /jobs/:id`, `PATCH /jobs/:id` (fields, description and status; carries the `version` the client read)
- `POST /jobs/parse-jd` (reads pasted text or a file, suggests the fields and saves nothing), `POST /jobs/:id/documents` (attaches a JD file), `GET /job-documents/:id` (downloads it)
- `GET /hiring-ai` (BR-11): whether S2's and S3's AI are switched on, for recruiters and org admins
- `POST /jobs/:id/enhance-description` (returns an AI-improved description and changes nothing else)
- `POST /jobs/:id/rounds`, `PATCH /rounds/:id` (title, length, pass mark, format, interviewer pool and `kit_status`), `DELETE /rounds/:id`, `PUT /jobs/:id/rounds/order`
- `GET/POST /question-bank`, `PATCH /question-bank/:id`, `POST /rounds/:id/questions`, `POST /rounds/:id/generate-questions`. `POST /rounds/:id/suggest`, which picks from the bank by fixed rules, stays as it is.
- `PATCH /questions/:id` (edit or accept a suggestion), `DELETE /questions/:id`
- AI calls go through one function in the app, `aiComplete()` in `packages/server-kit/ai.ts`, which calls `POST /internal/llm/complete` on `llm-router-service`. On a developer's machine a stand-in returns saved answers. To agree with Akhil: S2 builds the function and the stand-in unless he has them first.
- Events: `job.created`, `job.jd_uploaded`, and new `job.status_changed` (tenant, job id, from, to) and `job.description_changed` (tenant, job id, version), each written to the outbox with the change. The two new events are to be agreed with Akhil, who owns `events.json`.
- Hiring Overview screen, which reads `GET /overview` in Deekshitha's `reporting-analytics-service`. Both exist already, and S2 adds only the test.

## 4. Data contracts
- Tables: `jobs`, `job_documents`, `job_rounds`, `question_bank`, `job_round_questions`.
- Database changes, from Suhas's migration range:
  - a check that a question has no tenant exactly when it is `platform_standard`. The app's migration 003 already isolates `question_bank` by tenant;
  - `jobs.jd_raw_text` may be empty only while the job is `draft` or `closed`;
  - `job_round_questions.review_status` (`suggested` or `accepted`, default `accepted`). Other modules read only accepted questions. To agree with Praneeth: `GET /interviews/:id` returns only those.
- `tenant_settings.feature_flags_json.ai_interviews` is read to apply BR-4. A missing value means off.
- A description has 20 to 30,000 characters. Text read from a file is cut at 30,000, and fewer than 20 characters counts as no readable text.
- `jobs.jd_ai_enhanced_text` holds the latest AI improvement. `jobs.jd_raw_text` changes only when a person saves a description.
- `job_rounds.passing_score` is the lowest `scorecards.overall_score` (0 to 100) with which a candidate passes that round. It changes only when a person sets or accepts a pass mark. S9 is asked to use the same rule for its open question on pass marks. `jobs.benchmark_score` is the target shown on the Ranking tab, not a round's pass mark. `POST /jobs` keeps creating the job's `job_scoreboard_configs` row with `min_pass_score` set to it, as the app does (to agree with Deekshitha, who owns that table).
- `job_rounds.suggested_passing_score` and `job_rounds.suggested_passing_reason` (new, may be empty) hold the AI's latest suggestion and its one-line reason until a person accepts or replaces it.
- AI prompts in `prompt-registry-service`, to be agreed with Akhil: `jd_parse` (JD text), `jd_enhance` (title, description, skills; returns JSON with the improved description), and `question_gen` (title, saved description, skills, and the round's title, format and length). Questions and the pass mark are generated from the job's saved description.
- New error codes:
  - `INC_JOB_004` (409): "Rounds can't be reordered after candidates have moved on."
  - `INC_JOB_005` (409): "This job can't move from its current status to the one requested."
  - `INC_JOB_006` (409): "This round can't be changed after its interviews are booked."
  - `INC_JOB_007` (409): "This job is closed and can't be changed."
  - `INC_JOB_008` (409, retryable): "This job was changed by someone else. Reload it."

## 5. Business rules
- **BR-1**: Editing a `question_bank` record must never alter existing `job_round_questions` snapshots — ACs: AC-2
- **BR-2**: Round order cannot be modified once any application for the job has moved past `applied`, or any of its interviews is in a status other than `cancelled`. Closing the gap after a round is deleted is not a reorder — ACs: AC-3, AC-6
- **BR-3**: A company sees and changes only its own questions. It can also read the platform's standard questions, which have no tenant and are changed only by the platform superadmin — ACs: AC-5
- **BR-4**: While `ai_interviews` is off, a round can only be Human 1:1 Video. A round that already has an AI format stays, can't be booked, and its format can change only to Human 1:1 Video — ACs: AC-12
- **BR-5**: An AI-generated question is a suggestion until a recruiter or org admin accepts it. Candidates are never asked a suggestion, and interviewers never see one — ACs: AC-11
- **BR-6**: A job can be saved as a `draft` without a description, but becomes `open` only once it has one. Attaching a JD file to a job with no description saves the file's text as the description and fills only the fields that are still empty. The fields are read with `jd_parse`, and ERR-3 applies. Experience and pay are each filled only when both ends are empty. This adds 1 to `version`, and the answer returns the job's new version. Attaching a file to a job that has a description changes no field — ACs: AC-7
- **BR-7**: A new job starts as `draft`, or `open` when it has a description. Any other status in `POST /jobs` returns HTTP 400 `INC_SYS_001`. Only `PATCH /jobs/:id` changes a job's status. A job moves only from `draft` to `open`, between `open` and `paused`, from `open` to `filled`, and from `draft`, `open` or `paused` to `closed`. Sending a job's current status is not a move. Any other move, including any move out of `filled` or `closed`, returns HTTP 409 `INC_JOB_005` and changes nothing. A `filled` or `closed` job is read-only: changing it, its rounds or its questions, improving its description or generating questions returns HTTP 409 `INC_JOB_007` — ACs: AC-14
- **BR-8**: Improving a description never changes `jd_raw_text`. The recruiter keeps an improvement by saving it as the description, and the audit log keeps the earlier text — ACs: AC-15
- **BR-9**: An AI-suggested pass mark is a whole number from 0 to 100 with a one-line reason. It is kept in `suggested_passing_score` with its reason, and saved to `job_rounds.passing_score` only when a recruiter or org admin accepts it. A suggestion outside 0 to 100 counts as an unusable answer under ERR-1 — ACs: AC-16
- **BR-10**: An interview can be booked only for a round whose questions are approved (`kit_status = approved`), which the booking API already checks. A round is approved only when it has at least one accepted question and no suggestion waiting; otherwise the API returns HTTP 409 `INC_JOB_003`. While a round is approved, adding, generating, changing or deleting its questions returns HTTP 409 `INC_JOB_003`. It can go back to `draft` until an interview is booked. `in_review` means someone asked for approval, and follows the same rules as `draft` — ACs: AC-19
- **BR-11**: Until suite `innoclique-jd-questions-v1` passes its eval gate, S2's AI is switched off by the server setting `AI_JOBS`, which is on only when it is exactly `on` and is read each time it is checked. Suhas turns it on only after that gate passes and records the date in this change log; S3's `AI_CANDIDATES` (S3 BR-13) is a separate setting. While it is off: `POST /jobs/parse-jd` and the reading of an attached JD use the rule-based reader without calling AI (`read_by: "rules"`); `POST /jobs/:id/enhance-description` and `POST /rounds/:id/generate-questions` make every check they make today, and then, instead of asking AI, return HTTP 503 `INC_AI_001` with the message "AI for jobs is switched off on this server" and save nothing; suggestions and pass marks saved while it was on stay, and can still be accepted, edited or removed; and the job page does not show "Improve with AI" or "Generate with AI". `GET /hiring-ai` returns `{"jobs": true|false, "candidates": true|false}` to recruiters and org admins, so the screens know; an internal interviewer gets HTTP 403 `INC_AUTH_002`. REQ-3, REQ-5 and every AC other than AC-22 and AC-23 describe S2 with the setting on, and their tests run with it on — ACs: AC-22, AC-23

## 6. Requirements
- **REQ-1**: Persist full JD metadata (`jd_raw_text`, `must_have_skills`, `nice_to_have_skills`, `benchmark_score`, `positions_target`) and `job_documents` with their files — ACs: AC-1
- **REQ-2**: Support question banks for the six question types and snapshot selected questions into `job_round_questions` — ACs: AC-2
- **REQ-3**: Read uploaded or pasted JDs, and generate structured questions with sample answers, rubrics and a suggested pass mark for the round, via `llm-router-service` and within the request — ACs: AC-4, AC-13, AC-16, AC-20
- **REQ-4**: Show recruiters and org admins a hiring Overview of their company — ACs: AC-9
- **REQ-5**: Improve a job's description with AI on request via `llm-router-service`, answering within the request, and return the result for the recruiter to keep or discard — ACs: AC-4, AC-15

## 7. Edge cases
- **EC-1**: Uploading a JD file > 10 MB or unsupported MIME type must be rejected with HTTP 400 `INC_JOB_002` — ACs: AC-1
- **EC-2**: Attempting to reorder rounds after BR-2 locks them returns HTTP 409 `INC_JOB_004` and changes nothing — ACs: AC-3
- **EC-3**: The app checks a file's real size and its first bytes, not the size or type the browser declares. A file that fails returns HTTP 400 `INC_JOB_002` before its text is read, and nothing is stored. An upload is refused as soon as more than 10 MB has arrived, and one that is cut off returns the same error. To agree with Deekshitha, who owns the shared upload code. A file that passes but holds no readable text, such as a scan, is attached with `parse_status = failed`, and the job keeps its fields — ACs: AC-10
- **EC-4**: Reordering rounds that are not locked swaps them, even though two rounds briefly share a number — ACs: AC-6
- **EC-5**: Improving a job that has no description returns HTTP 400 `INC_SYS_001` — ACs: AC-15
- **EC-6**: Once a round has an interview in any status other than `cancelled`, `PATCH /rounds/:id` changes only its title. A new length, pass mark, format or interviewer pool, taking its approval back, or deleting the round returns HTTP 409 `INC_JOB_006` and changes nothing — ACs: AC-17
- **EC-7**: If a job has changed since the `version` a `PATCH /jobs/:id` carries, the API returns HTTP 409 `INC_JOB_008` and changes nothing. A `PATCH /jobs/:id` without a `version` returns HTTP 400 `INC_SYS_001`. Each saved change adds 1 to `version` — ACs: AC-18
- **EC-8**: When the AI answers, S2 checks the job and the round again in the transaction that saves. If the round has been approved meanwhile it returns HTTP 409 `INC_JOB_003`; if the job is `filled` or `closed`, HTTP 409 `INC_JOB_007`; and it saves nothing. A file's text is saved as the description only if the description is still empty — ACs: AC-21

## 8. Error handling
- **ERR-1**: S2 calls `llm-router-service` once; the router handles provider fallback. If the answer still fails JSON schema validation, S2 asks once more, then returns HTTP 503 `INC_AI_001` and leaves existing questions unchanged. Generating gives up after 25 s in total, returns HTTP 503 `INC_AI_001` and saves nothing that arrives later — ACs: AC-13, AC-16
- **ERR-2**: An improvement is unusable if the router fails, or the answer is empty, doesn't match the `jd_enhance` output schema, or is shorter than 20 or longer than 30,000 characters. S2 asks once more, then returns HTTP 503 `INC_AI_001`, and neither `jd_raw_text` nor `jd_ai_enhanced_text` changes. Improving gives up after 25 s in total and saves nothing that arrives later — ACs: AC-15
- **ERR-3**: If `jd_parse` fails, or its answer is still unusable when asked once more, or 25 s pass in total, the app's rule-based reader suggests the fields instead. The answer carries `read_by: "rules"` instead of `"ai"`, and no error is returned for the AI. A file with no readable text still returns HTTP 400 `INC_JOB_002` from `POST /jobs/parse-jd` — ACs: AC-20
- **ERR-4**: On a server with no AI router connected, generating questions and improving a description return HTTP 503 `INC_AI_001`, and reading a JD uses the rules (ERR-3) — ACs: AC-20

## 9. Non-functional requirements
- **NFR-1** (performance): `GET /jobs/:id` p95 <= 250 ms; each AI call (JD parsing, description improvement, question generation) p95 <= 8 s — ACs: AC-1, AC-4
- **NFR-2** (security): Every JD file is stored under its company's key prefix and can be downloaded only through the API, by a recruiter or org admin of that company — ACs: AC-1
- **NFR-3** (observability): Every job creation, status move, description change, round change (with the old and new pass mark, and the AI's reason when a suggestion is accepted) and question update writes an `entity_audit_logs` record for the Job Activity Timeline — ACs: AC-1, AC-14, AC-15, AC-16
- **NFR-4** (security): Recruiters and org admins create and change jobs, rounds and questions. Interviewers receive HTTP 403 `INC_AUTH_002`. A candidate pass is not a staff sign-in and receives HTTP 401 `INC_AUTH_001`. Another company's job returns HTTP 404 — ACs: AC-8

## 10. Acceptance criteria

### AC-1: Job creation, JD upload validation and audit timeline
- Covers: E1.AC-2, REQ-1, EC-1, NFR-1, NFR-2, NFR-3
- Given an authenticated recruiter in Tenant A
- When they create a job via `POST /jobs`, then attach a 1 MB `.pdf`, a 12 MB `.pdf` and a 1 MB `.exe` with `POST /jobs/:id/documents`, and a recruiter of Tenant B tries to download the first file
- Then the job is persisted with an `entity_audit_logs` entry, the 1 MB `.pdf` returns HTTP 201 and is stored under Tenant A's key prefix, the 12 MB `.pdf` and the `.exe` each return HTTP 400 `INC_JOB_002`, and the Tenant B recruiter receives HTTP 404
- Test level: integration

### AC-2: Typed question bank and immutable round snapshot
- Covers: E1.AC-2, REQ-2, BR-1
- Given a `technical`, `hard` question Q1 with a rubric exists in `question_bank` and is attached to Job J1 Round 1
- When Q1's text is edited in `question_bank`
- Then `job_round_questions` for J1 Round 1 retains the original snapshotted `question_text` and `sample_answer`, and Q1 keeps its type, difficulty, skills and rubric
- Test level: integration

### AC-3: Round order lock after candidate activity
- Covers: E1.AC-2, BR-2, EC-2
- Given Job J1 has 2 rounds and Candidate C1 has a scheduled interview in Round 1, and Job J2 has 2 rounds, no interviews and one candidate at `shortlisted`
- When a recruiter calls `PUT /jobs/:id/rounds/order` for each job
- Then both calls return HTTP 409 with `error.code = "INC_JOB_004"` and round order remains unchanged
- Test level: integration

### AC-4: AI JD parsing and question generation quality
- Covers: E1.AC-2, REQ-3, REQ-5, ERR-1, NFR-1
- Given 100 benchmark JD files, none with a real company's private details, in eval suite `innoclique-jd-questions-v1`. Each case also holds an expert's list of the job's requirements, one round (title, format `human_video`, length) and the expert's pass mark for that round, as defined in section 4
- When `jobs-questions-service` reads each JD with `jd_parse`, improves its description, and questions, sample answers and a pass mark are generated via `llm-router-service` from the parsed description and the case's round
- Then valid JSON schema pass rate >= 99%, rubric relevance accuracy >= 90%, improved descriptions add or drop no requirement on the expert's list in >= 95% of cases, the suggested pass mark is within 10 points of the expert's in >= 80% of cases, p95 latency <= 8 s for each AI call, and average cost <= INR 3.00 per JD including the improvement. Whether a requirement was added or dropped is judged by an AI model from a different provider than the one that wrote the improvement; a person checks 20 of its verdicts, and the run fails if they disagree with more than 2
- Test level: eval

### AC-5: Questions stay within a company
- Covers: BR-3
- Given Tenant B has a custom question, and the platform has a standard question
- When a recruiter of Tenant A lists, edits and creates questions
- Then the list shows the platform question and none of Tenant B's, editing Tenant B's question or the platform question returns HTTP 404 and changes nothing, and Tenant A cannot save a platform question or a question without a tenant
- Test level: integration

### AC-6: Allowed reorder
- Covers: BR-2, EC-4
- Given Job J1 with rounds Screen (1) and Panel (2), and no applications past `applied`
- When a recruiter calls `PUT /jobs/J1/rounds/order` with Panel first
- Then the API returns HTTP 200, Panel is 1 and Screen is 2
- Test level: integration

### AC-7: Draft job without a description
- Covers: BR-6
- Given a recruiter with only a job title and a JD file still to upload
- When they save the job as a draft with a location and a minimum of 10 years' experience, try to open it, attach the file, whose text names another location and 5 to 8 years, and try again
- Then the draft is saved with HTTP 201, the first open returns HTTP 400 `INC_SYS_001`, and the second open returns HTTP 200 with the file's text as the description, its skills filled in, the location and minimum the recruiter typed, and no maximum
- Test level: integration

### AC-8: Who can change jobs
- Covers: NFR-4
- Given Job J1 in Tenant A
- When an internal interviewer and a candidate pass of Tenant A try to change it, and a recruiter of Tenant B requests it
- Then the interviewer receives HTTP 403 `INC_AUTH_002`, the candidate pass HTTP 401 `INC_AUTH_001`, and the Tenant B recruiter HTTP 404
- Test level: integration

### AC-9: Hiring Overview
- Covers: REQ-4
- Given Tenant A has 3 open jobs, 6 candidates, 2 scheduled interviews and 4 open Work Queue tasks, and Tenant B has others
- When a recruiter of Tenant A opens the Overview, which calls `GET /overview`
- Then it shows exactly 3, 6, 2 and 4, and nothing from Tenant B
- Test level: integration

### AC-10: Uploaded file checked before reading
- Covers: EC-3
- Given a draft job with no description
- When a recruiter attaches a 12 MB `.pdf` sent without a `Content-Length`, an upload that is cut off, an `.exe` renamed to `.pdf`, and then a `.pdf` with no readable text
- Then the first three return HTTP 400 `INC_JOB_002` with no file stored and no `job_documents` row; the last returns HTTP 201 with `parse_status = failed`, and the job still has no description
- Test level: integration

### AC-11: AI questions need a person's acceptance
- Covers: BR-5
- Given a round with 3 AI-generated suggestions
- When a recruiter accepts one, edits and accepts one, and deletes one
- Then the round has 2 accepted questions with `source_origin = "ai_generated"`, and an interviewer opening a booked interview for the round, after it is approved, sees only those 2; and after that interview is cancelled, the round is put back to `draft` and new suggestions are generated, the interviewer opening it still sees only those 2
- Test level: integration

### AC-12: Only human rounds until the AI interview exists
- Covers: BR-4
- Given a tenant with `ai_interviews` off and a job whose sample data holds an `ai_voice` round
- When a recruiter adds a round with format `ai_voice`, then renames the existing one, then changes it to `human_video`
- Then adding returns HTTP 400 `INC_SYS_001`, the other two return HTTP 200, and the job editor offers only Human 1:1 Video
- Test level: integration

### AC-13: AI answers that can't be used
- Covers: ERR-1, REQ-3
- Given a round with 2 accepted questions, and an AI router that returns invalid JSON every time, or takes 30 s to answer
- When a recruiter clicks Generate in each case
- Then with invalid JSON the router is called exactly twice; in both cases the API returns HTTP 503 `INC_AI_001` within 27 s, and the round still has the same 2 questions
- Test level: integration

### AC-14: Job status moves
- Covers: BR-7, NFR-3
- Given Tenant A has jobs in every status, and every `draft` job used for the moves has a description
- When a recruiter creates one job with no description and one with status `paused`; makes each of the 7 allowed moves, each on a fresh job in its starting status; saves an open job with `status: open` and a new title; tries each of the 13 moves BR-7 doesn't allow; and then changes the title of a `closed` job generates questions for a `filled` job, closes a draft that has no description, and moves the only candidate of an open job with `positions_target` 1 to `hired`
- Then the first job is created as `draft` and the second returns HTTP 400 `INC_SYS_001`; each allowed move returns HTTP 200 and writes an `entity_audit_logs` record and a `job.status_changed` event; the open job stays `open` with its new title; each of the 13 moves returns HTTP 409 `INC_JOB_005`; the title change and the generating return HTTP 409 `INC_JOB_007`; the draft without a description becomes `closed`; the job with the hired candidate stays `open`; and nothing else changes
- Test level: integration

### AC-15: Improving a description
- Covers: REQ-5, BR-8, EC-5, ERR-2, NFR-3
- Given an open job with description D1, a draft job with no description, and an AI router that returns D2
- When a recruiter improves the open job; improves it again while the router refuses every time; improves it again while the router takes 30 s; saves D2 as its description; and improves the draft job
- Then the first call returns HTTP 200 with D2, `jd_ai_enhanced_text` is D2 and `jd_raw_text` is still D1; the refusal is asked for twice and returns HTTP 503 `INC_AI_001`, and the slow call returns HTTP 503 `INC_AI_001` within 27 s, both leaving `jd_raw_text` as D1 and `jd_ai_enhanced_text` as D2; after saving, `jd_raw_text` is D2, the audit log holds D1 and a `job.description_changed` event is written; and the draft returns HTTP 400 `INC_SYS_001`
- Test level: integration

### AC-16: AI-suggested pass mark
- Covers: REQ-3, BR-9, ERR-1, NFR-3
- Given a Human 1:1 round with pass mark 70 and no interviews, and an AI router that suggests questions with pass mark 65 and reason R
- When a recruiter clicks Generate, reloads the round, accepts 65 with `PATCH /rounds/:id`, tries to set 120, and clicks Generate again while the router suggests 120 every time
- Then the first Generate returns the suggestions with 65 and R; after reloading, the round has pass mark 70 with suggestion 65 and reason R; after accepting, the pass mark is 65 and an `entity_audit_logs` record holds 70, 65 and R; setting 120 returns HTTP 400 `INC_SYS_001`; and the router suggesting 120 is called twice and the API returns HTTP 503 `INC_AI_001`, with the pass mark still 65 and no new suggestions saved
- Test level: integration

### AC-17: Rounds with booked interviews
- Covers: EC-6
- Given a round of 60 minutes, pass mark 82 and pool `external`, with one interview in status `scheduled`
- When a recruiter changes its title alone, then its title while sending the other fields with their current values, then its length, its pass mark, its format and its interviewer pool one at a time, takes its approval back, and deletes it
- Then both title changes return HTTP 200 and the round keeps 60, 82 and `external`, and the other six return HTTP 409 `INC_JOB_006` and change nothing
- Test level: integration

### AC-18: Two people saving the same job
- Covers: EC-7
- Given an open job at version 3
- When two recruiters each send `PATCH /jobs/:id` with version 3, one moving it to `closed` and one to `paused`, and a third sends a change with no version
- Then the first to arrive returns HTTP 200 and the job moves to version 4, the second returns HTTP 409 `INC_JOB_008`, the third returns HTTP 400 `INC_SYS_001`, and the job keeps the first one's status
- Test level: integration

### AC-19: Questions approved before booking
- Covers: BR-10
- Given an open job with one applicant and a Human 1:1 round of 60 minutes, pass mark 82 and pool `external`, which has no questions
- When a recruiter approves the round; adds a question and generates one AI suggestion; books an interview; approves the round; deletes the suggestion and approves the round again; then adds, generates, edits and deletes a question; puts the round back to `draft`, approves it again, and books the interview again
- Then the first approval, the first booking and the second approval each return HTTP 409 `INC_JOB_003`; the third approval returns HTTP 200 and the round keeps 60, 82 and `external`; the four question changes each return HTTP 409 `INC_JOB_003` and the router is not called; going back to `draft` and approving again return HTTP 200; and the last booking returns HTTP 201
- Test level: integration

### AC-20: Reading a JD when AI doesn't answer
- Covers: REQ-3, ERR-3, ERR-4
- Given an AI router that returns valid fields, then invalid JSON every time, then takes 30 s to answer, and a server with no router connected
- When a recruiter reads the same JD text with `POST /jobs/parse-jd` in each case
- Then each call returns HTTP 200 within 27 s and saves nothing; the first has the router's fields and `read_by: "ai"`; the other three have the rule-based reader's fields and `read_by: "rules"`; and with invalid JSON the router is called exactly twice
- Test level: integration

### AC-21: Changes made while the AI is working
- Covers: EC-8
- Given an open job with a round that has one accepted question, and an AI router that answers only after a colleague has approved the round, or closed the job; and a draft with no description, whose description a colleague types while its attached file is being read
- When a recruiter clicks Generate in the first two cases, and attaches the file in the third
- Then Generate returns HTTP 409 `INC_JOB_003` and then HTTP 409 `INC_JOB_007`, and neither saves a suggestion or a pass mark; and the draft keeps the description the colleague typed
- Test level: integration

### AC-22: AI switched off until the eval passes
- Covers: BR-11
- Given a server with `AI_JOBS` and `AI_CANDIDATES` not set; an AI router that would answer every request; an open job with a description and a round with one accepted question; a filled job with a round; and a draft job with no description
- When a recruiter calls `GET /hiring-ai`, reads a JD with `POST /jobs/parse-jd`, attaches a JD file to the draft, asks for an improved description of the open job, and asks for generated questions for the open job's round and for the filled job's round; an internal interviewer calls `GET /hiring-ai`; and then both settings are set to `on` and the recruiter calls `GET /hiring-ai` again
- Then the first `GET /hiring-ai` returns `{"jobs": false, "candidates": false}`; the reading returns HTTP 200 with the rule-based reader's fields and `read_by: "rules"`; the draft gets the rule-based reader's fields from the file; the improvement and the open job's generation return HTTP 503 `INC_AI_001` and save nothing; the filled job's generation returns HTTP 409 `INC_JOB_007`; the interviewer gets HTTP 403 `INC_AUTH_002`; the router has had no request; and the last call returns `{"jobs": true, "candidates": true}`
- Test level: integration

### AC-23: The job page while AI is off
- Covers: BR-11
- Given a server with `AI_JOBS` not set and an open job with a description and a round
- When a recruiter opens the job page
- Then it shows neither "Improve with AI" nor "Generate with AI"
- Test level: manual

## 11. Eval
- Suite: innoclique-jd-questions-v1 (run with `AI_JOBS=on`, which the eval harness sets itself; BR-11)
- Metrics & thresholds: overall relevance accuracy >= 90%, JSON schema validity >= 99%, improved descriptions add or drop no requirement >= 95%, suggested pass mark within 10 points of the expert's >= 80% (both judged as in AC-4), cost/JD <= INR 3.00 including the improvement, p95 latency <= 8 s per AI call, max regression <= 2%, at least 100 cases

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-10: revised after critique F-1 to F-15. Questions and labels isolated by company, round reorder fixed, draft jobs, new code INC_JOB_004, upload checks, 100-case eval, role rules, human rounds only until S7, AI questions need acceptance, no question-set approval at launch, hiring Overview added, embeddings left to S6.
- 2026-12-11: added the SOW's Phase 1 features, AI improvement of a description (REQ-5, BR-8, AC-15) and AI-suggested pass marks (BR-9, AC-16); job status moves (BR-7, AC-14); new code INC_JOB_005; eval widened to cover both.
- 2026-12-11: revised after critique F-16 to F-25. Pass mark defined; eval cases hold requirement lists and a round, with a named judge; round length and pass mark locked once interviews are booked (INC_JOB_006); new jobs start as draft and filled or closed jobs are read-only (INC_JOB_007); version check on saves (INC_JOB_008); events job.status_changed and job.description_changed; improvement retried once with a 25 s limit; round changes audited and AI suggestions stored; AC-14 tries all 13 blocked moves; AC-17 and AC-18 added.
- 2026-12-14: reopened, because the team's base is now Deekshitha's app. Uploads go through the app instead of pre-signed links, and JDs are read within the request (ERR-3, AC-20 new); API addresses follow the app; the Overview uses its existing API; her approval step before booking is kept (BR-10, AC-19 new); a booked round also keeps its format, interviewer pool and approval. The job status, AI suggestion and pass mark rules are unchanged. Then revised after critique F-27 to F-44: a save changes only the fields sent; candidates get 401; a draft without a description can be closed; one length limit for descriptions; uploads refused once 10 MB has arrived; rules checked again before an AI answer is saved (EC-8, AC-21); behaviour without an AI router (ERR-4); job labels moved out of scope; round order locks on any interview that is not `cancelled`, as the app does.
- 2026-12-16: Suhas decided to merge S2's AI part switched off: `AI_JOBS` keeps JD reading on the rules and Improve and Generate off until the eval passes (BR-11, AC-22, AC-23); the eval runs with it on. Revised after critique F-45 to F-53: a setting of its own, separate from S3's; the 503 comes after every other check; `GET /hiring-ai` in section 3 with its access rule; the draft case; the screens checked by hand.
