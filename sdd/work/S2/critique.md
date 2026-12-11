---
item: S2
spec: sdd/specs/S2-jobs-jd-parsing-typed-question-bank-and-ai-quest.md
critiqued: 2026-12-10
---

# Spec critique — S2

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
>
> "Tested" means run on 2026-12-10 against both migrations in a local PostgreSQL 18, connected as a
> non-owner role with the tenant set to Tenant A, the way the services will connect.

### F-1 [critical] Companies can read and change each other's questions and labels
- Category: missing_edge_case
- Where: section 2 (typed question bank), section 4, BR-1
- Problem: `question_bank`, `job_labels` and `job_label_links` have no tenant isolation. One company's private questions, and the platform's standard questions, are open to every other company, including for changes.
- Evidence: tested — Tenant A saw "Tenant B secret question" and "B confidential label", changed both Tenant B's question and the platform question, saved a question marked `platform_standard` under its own tenant, and saved a `tenant_custom` question with no tenant. None of these tables is in the isolation list (001_initial_schema.sql line 1145).
- Suggested fix: add BR-3: a company sees its own questions and labels plus the platform's standard questions, and can change only its own. Platform questions have no tenant and are changed only by the platform superadmin. Add AC-5 to test it.
- Status: resolved
- Resolution: BR-3 and AC-5; isolation and the platform/tenant check are listed under database changes
- Accepted by:

### F-2 [high] Reordering rounds fails in the database
- Category: conflict_with_current_behaviour
- Where: section 3 (`PATCH /jobs/:id/rounds/reorder`), BR-2
- Problem: `job_rounds` requires a unique `(job_id, round_order)` and checks it row by row. Swapping two rounds hits a duplicate halfway, so every reorder fails, even when it is allowed.
- Evidence: tested — swapping rounds 1 and 2 of one job in one statement raised `duplicate key value violates unique constraint "job_rounds_job_id_round_order_key"`.
- Suggested fix: make the constraint `DEFERRABLE INITIALLY DEFERRED` in a migration from Suhas's range, and add AC-6: an allowed reorder swaps the rounds.
- Status: resolved
- Resolution: deferrable constraint listed under database changes; EC-4 and AC-6
- Accepted by:

### F-3 [high] A job can't exist before its uploaded description has been read
- Category: conflict_with_current_behaviour
- Where: REQ-1, section 3 (`POST /jobs/:id/jd-upload-url`)
- Problem: the upload address is requested for an existing job, but a job can't be saved without `jd_raw_text`, which only exists after the file has been read. A recruiter who starts from a file can't create the job.
- Evidence: tested — inserting a job without `jd_raw_text` raised `null value in column "jd_raw_text" ... violates not-null constraint` (001_initial_schema.sql line 159).
- Suggested fix: a job may be saved as `draft` with an empty description, and can only become `open` once it has one. Add AC-7.
- Status: resolved
- Resolution: BR-6 and AC-7: a draft may have an empty description
- Accepted by:

### F-4 [high] The round-order error code means something else
- Category: contradiction
- Where: EC-2, AC-3
- Problem: S2 uses `INC_JOB_003` for "round order is locked". The shared error list says it means "Round question kit must be approved before scheduling", so the screen would show the wrong message.
- Evidence: packages/shared-contracts/error-codes.json, `INC_JOB_003`.
- Suggested fix: add `INC_JOB_004` (409, "Rounds can't be reordered after candidates have moved on"), which Suhas owns, and use it in EC-2 and AC-3.
- Status: resolved
- Resolution: EC-2 and AC-3 use the new INC_JOB_004
- Accepted by:

### F-5 [high] Question kit approval exists in the database and error list, but in no spec
- Category: scope
- Where: section 2
- Problem: `job_rounds.kit_status` (draft, expert_requested, in_review, approved) and `INC_JOB_003` imply scheduling waits for an approved question kit. No spec says who approves it, or whether scheduling (S8) must check it. Two developers would guess differently.
- Evidence: 001_initial_schema.sql `job_rounds.kit_status`; error-codes.json `INC_JOB_003`.
- Suggested fix: decide whether there is an approval step at launch, and write it down.
- Status: resolved
- Resolution: no question-set approval at launch; kit_status stays unused and is listed as out of scope (Suhas's decision, 2026-12-10)
- Accepted by:

### F-6 [high] It's not said whether AI-generated questions need a person's approval
- Category: ambiguity
- Where: REQ-3, section 3 (`generate-questions`)
- Problem: generated questions could go straight into the round that candidates are asked, as in the prototype, or wait for a recruiter. This decides the screen, the data (`source_origin`) and the tests.
- Evidence: prototype `genMoreQBtn` adds the question directly (docs/prototype line 2133); the spec is silent.
- Suggested fix: decide, and add a business rule and an AC.
- Status: resolved
- Resolution: BR-5 and AC-11: AI questions are suggestions until a recruiter accepts them (Suhas's decision, 2026-12-10)
- Accepted by:

### F-7 [high] The upload test can't tell which rule failed, and the upload address can't enforce them
- Category: testability
- Where: AC-1, EC-1, NFR-2
- Problem: a 12 MB `.exe` breaks both the size rule and the type rule, so the test passes if only one works. An upload address also can't stop someone sending a bigger or different file than they declared.
- Evidence: AC-1 "a 12 MB `.exe` vs a 1 MB `.pdf`".
- Suggested fix: test a 12 MB PDF and a 1 MB `.exe` separately. After upload, check the stored file's real size and type before reading it; on a mismatch set `parse_status = failed`, delete the file and report `INC_JOB_002`.
- Status: resolved
- Resolution: AC-1 tests size and type separately; EC-3 and AC-10 check the file after upload
- Accepted by:

### F-8 [high] The quality test is too small to pass the approved rule
- Category: testability
- Where: AC-4, section 11
- Problem: the approved E1 requires at least 100 cases for a gating run. With 20 files, one bad answer is already 95%, so "99% valid" can only mean all 20.
- Evidence: E1 section 11 "at least 100 cases"; S2 AC-4 "20 benchmark JD files".
- Suggested fix: 100 job descriptions, written or collected so that none contains a real company's private details.
- Status: resolved
- Resolution: AC-4 and section 11 require 100 job descriptions without private company details
- Accepted by:

### F-9 [high] No rules for who may change jobs, or for other companies' jobs
- Category: missing_edge_case
- Where: section 3
- Problem: nothing says which roles may create or edit jobs and questions, or what another company's user sees.
- Evidence: the prototype shows Jobs to recruiters and org admins only (ROLE_NAV); the spec has no role or other-tenant case.
- Suggested fix: add NFR-4 and AC-8: recruiters and org admins create and change jobs, rounds and questions; interviewers and candidates get HTTP 403 `INC_AUTH_002`; another company's job returns HTTP 404.
- Status: resolved
- Resolution: NFR-4 and AC-8
- Accepted by:

### F-10 [high] Rounds can be set to AI formats before the AI interview exists
- Category: contradiction
- Where: section 2 (rounds), REQ-1
- Problem: rounds accept AI Voice and AI Avatar, but the team plan builds the AI interview last and S8 hides those formats until then. A job could be set up with a round nobody can run.
- Evidence: S8 BR-3 and AC-8 (`ai_interviews` switch); `job_rounds.interview_mode` allows `ai_voice` and `ai_avatar`.
- Suggested fix: add BR-4: while `ai_interviews` is off, rounds can only be Human 1:1 Video, and the API returns HTTP 400 `INC_SYS_001` for an AI format.
- Status: resolved
- Resolution: BR-4 and AC-12
- Accepted by:

### F-11 [medium] Two different rules for when round order locks
- Category: contradiction
- Where: BR-2, EC-2
- Problem: BR-2 locks the order once an application moves past `applied` or an interview is scheduled; EC-2 mentions only a scheduled interview.
- Evidence: BR-2 and EC-2 as written.
- Suggested fix: use BR-2's rule in both places.
- Status: resolved
- Resolution: BR-2 is the single rule; EC-2 refers to it
- Accepted by:

### F-12 [medium] Retries happen twice, and it's unclear whether generation waits
- Category: ambiguity
- Where: ERR-1, REQ-3
- Problem: ERR-1 retries "via fallback model", but the AI router (S6) already falls back on its own. It also doesn't say whether the Generate button waits for the answer or returns at once.
- Evidence: ERR-1; S6 REQ-1.
- Suggested fix: S2 calls the router once. If the answer is still not valid, ask once more, then return HTTP 503 `INC_AI_001` and leave existing questions unchanged. Generating from a typed description answers within the request; reading an uploaded file happens in the background, shown by `parse_status`.
- Status: resolved
- Resolution: ERR-1 and REQ-3 rewritten; AC-13
- Accepted by:

### F-13 [medium] The hiring Overview screen is in no spec
- Category: scope
- Where: section 2
- Problem: the prototype opens on an Overview for recruiters and org admins. The team plan gives it to Suhas, but no spec describes it.
- Evidence: prototype `renderOverview`; docs/team.md.
- Suggested fix: add REQ-4 and AC-9: the Overview shows the company's open jobs, candidates, scheduled interviews and open tasks, matching their own modules.
- Status: resolved
- Resolution: REQ-4 and AC-9
- Accepted by:

### F-14 [medium] The embeddings table is listed, but nothing in S2 writes it
- Category: scope
- Where: section 4
- Problem: `document_embeddings` is in the data contracts, but no requirement or AC creates embeddings, and the table belongs to the Copilot owner.
- Evidence: section 4; docs/team.md lists `document_embeddings` under Akhil.
- Suggested fix: remove it from S2. S2 emits `job.created` and `job.jd_uploaded`, and S6 indexes from those events.
- Status: resolved
- Resolution: document_embeddings removed from S2; S2 emits job.created and job.jd_uploaded
- Accepted by:

### F-15 [low] REQ-2 names two question types, but there are six
- Category: ambiguity
- Where: REQ-2
- Problem: REQ-2 says "Standard and Technical", while the scope lists six types.
- Evidence: section 2 and REQ-2.
- Suggested fix: refer to "the six question types" in REQ-2.
- Status: resolved
- Resolution: REQ-2 refers to the six question types
- Accepted by:
