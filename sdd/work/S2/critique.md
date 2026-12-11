---
item: S2
spec: sdd/specs/S2-jobs-jd-parsing-typed-question-bank-and-ai-quest.md
critiqued: 2026-12-11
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

### F-16 [high] AI now suggests a round pass mark, but no spec says what the pass mark decides
- Category: ambiguity
- Where: BR-9, REQ-3, AC-4, AC-16, section 4
- Problem: BR-9 has the AI suggest `job_rounds.passing_score`, and AC-4 has an expert label it, but no spec says which score it is compared with or what passing changes. S9 still lists "Which pass mark applies?" as open, with three options: the job's `benchmark_score` (75, which S2 also stores under REQ-1), the round's `passing_score` (70) and the scoreboard's `min_pass_score` (75). The prompt and the experts labelling the golden set can't aim at the same number, and the scoreboard may ignore the value recruiters accept.
- Evidence: S9 section 12 line 101; 001_initial_schema.sql lines 158 (`benchmark_score`), 201 (`passing_score`), 633 (`min_pass_score`); no spec other than S2 mentions `passing_score` (searched sdd/specs).
- Suggested fix: add to section 4: "`job_rounds.passing_score` is the lowest `scorecards.overall_score` (0 to 100) with which a candidate passes that round." Say what `jobs.benchmark_score` is for, or that S2 doesn't use it. Agree this with Deekshitha so that S9's open question closes with the same answer, say there whether a changed pass mark applies to scorecards already submitted (see F-18), and give the eval experts this definition.
- Status: resolved
- Resolution: section 4 defines the pass mark as the lowest scorecards.overall_score that passes the round, and says S2 doesn't use benchmark_score; S9 (Deekshitha) is asked to use the same rule
- Accepted by:

### F-17 [high] Two new eval metrics can't be measured from the golden data AC-4 describes
- Category: testability
- Where: AC-4, section 11, NFR-1
- Problem: each golden case holds only a JD file and one expert pass mark. (1) "Improved descriptions add or drop no requirement" needs each JD's list of requirements and a stated way to judge the improved text against it (a person, or an AI judge checked against people). Neither is described, so the metric can't be computed, and two runs could score it differently. (2) The expert's pass mark is "for one round", but the case doesn't record that round's title, format or length. The only `question_gen` inputs written down are `{job_title, jd_text}` (S6 AC-2), so the AI is never told which round it is marking. (3) It isn't said whether questions and the pass mark come from the original or the improved description. In production they come from whichever text was saved. (4) NFR-1 limits parse and generation together to 8 s, but AC-4 and section 11 allow 8 s "for each call", so a 6 s parse plus a 6 s generation passes AC-4 and breaks NFR-1.
- Evidence: AC-4 Given "each with an expert's pass mark for one round"; S6 AC-2; NFR-1 "async JD parse + AI question generation p95 <= 8 s"; AC-4 "p95 latency <= 8 s for each call"; no golden set exists yet under sdd/evals/.
- Suggested fix: AC-4 Given: "... each with an expert's list of its requirements, one round (title, format `human_video`, length) and the expert's pass mark for that round, as defined in section 4". Then: "an improved description adds or drops no requirement on the expert's list in >= 95% of cases, as judged by <named method>". When: "questions and the pass mark are generated from the original parsed description and the case's round". In section 4, name the prompts (`jd_enhance`, `question_gen`) and their inputs, including the round's format and length, and agree them with Akhil. Make NFR-1 and AC-4 measure latency the same way.
- Status: resolved
- Resolution: AC-4 cases hold the expert's requirement list, one round and its pass mark; generation uses the parsed description and the round; a different provider's model judges with a person checking 20; prompts and inputs named in section 4 (to agree with Akhil); NFR-1, AC-4 and section 11 all measure each AI call at p95 <= 8 s
- Accepted by:

### F-18 [medium] A round's pass mark and length can change after its interviews are booked or scored
- Category: missing_edge_case
- Where: section 3 (`PATCH /jobs/:id/rounds/:rid`), BR-2, BR-9
- Problem: BR-2 locks round order once candidates move on, but the new PATCH changes length and pass mark at any time. For AI rounds, a shorter length after an interview is booked cuts that interview short, because S7 closes the session at the round's `duration_minutes` when it runs. A new pass mark after scorecards exist quietly changes whether candidates already interviewed passed.
- Evidence: section 3 "`PATCH /jobs/:id/rounds/:rid` (title, length, pass mark)"; BR-2; S7 REQ-3 (closes at the round's `duration_minutes`); AC-16's Given has no interviews.
- Suggested fix: add EC-6: "Once any interview for a round is scheduled, `PATCH /jobs/:id/rounds/:rid` changes only its title. A new length or pass mark returns HTTP 409 `INC_JOB_006` ('This round can't be changed after its interviews are booked.') and changes nothing." If the pass mark must stay editable, say instead that the new mark applies only to scorecards submitted afterwards, and agree that with S9. Add an AC with a scheduled interview in the Given.
- Status: resolved
- Resolution: EC-6 and AC-17: once a round has an interview not cancelled, only its title changes; length or pass mark returns 409 INC_JOB_006
- Accepted by:

### F-19 [medium] BR-7 leaves out three things: a new job's first status, re-sending the current status, and what "final" blocks
- Category: ambiguity
- Where: BR-7, BR-6, AC-14, section 3 (`POST /jobs`, `PATCH /jobs/:id`)
- Problem: (1) The database defaults `status` to `open`. A `POST /jobs` with neither a status nor a description would break the planned "empty only while draft" check and fail as a server error. Nothing stops `POST /jobs` from creating a job that is already `paused`, `filled` or `closed`. (2) An edit form that sends the whole job sends `status: open` for an open job. Read literally, open to open is "any other move", so every save would return 409. (3) "Final" is said only of the status. It isn't said whether a closed or filled job's fields, description, rounds, questions and pass marks can still be changed, improved or generated.
- Evidence: 001_initial_schema.sql line 166 `status ... DEFAULT 'open'`; section 4 "`jobs.jd_raw_text` may be empty while the job is a `draft`"; BR-7 "Any other move returns HTTP 409"; docs/workflows/jobs-and-candidates.html flow 1 "Status draft, or open if it has a description" (not in the spec).
- Suggested fix: add to BR-7: "A new job starts as `draft`, or `open` when it has a description. Any other status in `POST /jobs` returns HTTP 400 `INC_SYS_001`. Sending a job's current status is not a move. A `filled` or `closed` job is read-only: changing it, its rounds or its questions, improving its description or generating questions returns HTTP 409 `INC_JOB_007` ('This job is closed and can't be changed.')." Add these three cases to AC-14.
- Status: resolved
- Resolution: BR-7: new jobs start draft (or open with a description), other statuses on create return 400, re-sending the current status is not a move, filled and closed jobs are read-only with 409 INC_JOB_007; AC-14 covers all three
- Accepted by:

### F-20 [medium] Saving a job ignores `jobs.version`, so two people's changes overwrite each other
- Category: missing_edge_case
- Where: section 3 (`PATCH /jobs/:id`), BR-7, BR-8
- Problem: two recruiters open the same open job. One closes it and the other pauses it. If the second save checks only the status it read earlier, the closed job comes back as paused, which breaks "closed is final". Descriptions have the same problem: saving an AI improvement silently replaces a description someone else saved a moment before. `jobs.version` exists and the workflow page expects "409 stale version", but the spec has no rule, error code or AC for it.
- Evidence: 001_initial_schema.sql line 170 `version INTEGER NOT NULL DEFAULT 1`; docs/workflows/jobs-and-candidates.html API table, `PATCH /jobs/:id` "409 stale version"; error-codes.json has a version-conflict code only for the Work Queue (`INC_QUEUE_002`).
- Suggested fix: add an EC: "`PATCH /jobs/:id` carries the `version` the client read. If the job has changed since, the API returns HTTP 409 `INC_JOB_008` ('This job was changed by someone else. Reload it.', retryable) and changes nothing. Each saved change adds 1 to `version`." Add an AC: two `PATCH` calls with the same version, one to `closed` and one to `paused`. One returns 200, the other 409, and the job ends `closed`.
- Status: resolved
- Resolution: EC-7 and AC-18: PATCH /jobs/:id carries version; a stale version returns 409 INC_JOB_008
- Accepted by:

### F-21 [medium] Nothing tells other modules when a job is paused, filled or closed, or when its description changes
- Category: scope
- Where: section 2 (status moves), section 3 (events), BR-7
- Problem: S2 now pauses, fills and closes jobs, but S3 and S8 have no rule about job status, and S10 creates candidates and bookings through them. So candidates can still be added or imported, and interviews booked, for a closed job. S2 emits only `job.created` and `job.jd_uploaded`, so those modules can't react to a move. S6, which indexes jobs from S2's events, also keeps the old description after a recruiter saves an improved one. What a status means for candidates and scheduling belongs to S3, S8 and S10, not S2.
- Evidence: packages/shared-contracts/events.json lists only `job.created` and `job.jd_uploaded`; S3, S8 and S10 have no rule on `paused`, `filled` or `closed` (S3 mentions only "an open job" in one Given); S10 section 4 "created through the S3 and S8 APIs"; S2 section 2 "S6 indexes jobs from the events S2 emits".
- Suggested fix: in section 3, add events `job.status_changed` (tenant, job id, from, to) and `job.description_changed` (tenant, job id, version), written to the outbox with the change. Agree them with Akhil, who owns events.json. Raise an open question in S3 and S10 (Suhas) and in S8 (Praneeth): can candidates be added, or interviews booked, for a `paused`, `filled` or `closed` job, and what happens to interviews already booked?
- Status: resolved
- Resolution: section 3 adds job.status_changed and job.description_changed (to agree with Akhil); open question added to S3 and S10; Praneeth to add the same to S8
- Accepted by:

### F-22 [medium] ERR-2 counts only empty text as unusable and sets no time limit
- Category: missing_edge_case
- Where: ERR-2, ERR-1, REQ-5
- Problem: some unusable replies aren't empty: a refusal ("I can't help with that"), JSON, text cut off mid-sentence, or a reply many times longer than the description. Each would be saved to `jd_ai_enhanced_text` and shown as the improvement. ERR-1 asks a second time when an answer is unusable, but ERR-2 doesn't, and the workflow page says the improvement is checked for "length and format" and asked for twice. Neither rule limits how long a request waits. The router's default budget is 12 s per provider before it falls back, so a slow chain can run past the 30-second limit of API Gateway HTTP APIs. The browser then gets a gateway error without the `INC_*` envelope, and the improvement may still be saved after the user saw a failure.
- Evidence: ERR-1 vs ERR-2; docs/workflows/jobs-and-candidates.html flow 1 "Checked for length and format before saving. Unusable twice: 503 INC_AI_001."; 002_intelligent_layer.sql line 32 `max_latency_ms INTEGER NOT NULL DEFAULT 12000`; E1 section 3 "API Gateway HTTP API v2".
- Suggested fix: ERR-2: "An improvement is unusable if it is empty, doesn't match the `jd_enhance` output schema, or is more than <N> characters long. S2 asks once more, then returns HTTP 503 `INC_AI_001` and changes neither field." Add to ERR-1 and ERR-2: "Improving and generating each give up after 25 s, return HTTP 503 `INC_AI_001`, and save nothing that arrives later." Add a refusal reply to AC-15.
- Status: resolved
- Resolution: ERR-2 defines unusable answers, asks once more and gives up after 25 s; ERR-1 gets the same 25 s limit; AC-13 and AC-15 cover a slow router and a refusal
- Accepted by:

### F-23 [medium] Accepting an AI pass mark leaves no record of who changed it, from what, or why
- Category: nfr_gap
- Where: NFR-3, BR-9, AC-16, section 4
- Problem: NFR-3 covers job creation, status moves, description changes and question updates, but not round changes. A pass mark moving from 70 to 65, a new length or an added round gets no timeline entry. The AI's suggested mark and one-line reason exist only in the Generate response, so they are lost on reload. Suggested questions, by contrast, are saved with `review_status = suggested`. Once a mark is accepted, nobody can tell that the 65 came from the AI, or why.
- Evidence: NFR-3; AC-16's Then checks no audit row; section 4 adds `review_status` for questions and nothing for the suggested pass mark.
- Suggested fix: NFR-3: "Every job creation, status move, description change, round change (with the old and new pass mark) and question update writes an `entity_audit_logs` record." In section 4, store the latest suggestion and its reason with the round (for example `job_rounds.suggested_passing_score` and `suggested_passing_reason`, from Suhas's migration range), and include the reason in the audit row when a suggestion is accepted. Add both to AC-16.
- Status: resolved
- Resolution: NFR-3 covers round changes with old and new pass mark and the AI's reason; suggested_passing_score and suggested_passing_reason stored with the round; AC-16 checks both
- Accepted by:

### F-24 [medium] AC-14 tries only 3 of the 13 moves BR-7 forbids
- Category: testability
- Where: AC-14, BR-7
- Problem: suppose an implementation blocks only moves out of `filled` or `closed`, plus `draft` to `paused`. It passes AC-14 while still allowing `open` to `draft`, `paused` to `filled` and `draft` to `filled`. BR-7 allows 7 of the 20 possible moves, so 10 of the 13 forbidden moves are never tried.
- Evidence: AC-14 "then tries `closed` to `open`, `filled` to `paused` and `draft` to `paused`".
- Suggested fix: AC-14: "... and then tries each of the 13 moves BR-7 does not allow. Each returns HTTP 409 `INC_JOB_005` and leaves the status unchanged."
- Status: resolved
- Resolution: AC-14 tries all 13 moves BR-7 doesn't allow
- Accepted by:

### F-25 [low] AC-15 and AC-16 leave parts of ERR-2, BR-9 and REQ-5 unchecked
- Category: testability
- Where: AC-15, AC-16, BR-9, REQ-5, section 1
- Problem: (1) AC-15's failing call comes after D2 was saved, when both fields already hold D2. A failure that copies the description into `jd_ai_enhanced_text` would still pass. (2) An AI suggestion outside 0 to 100 (BR-9) is valid JSON, so AC-13 doesn't cover it, and AC-16 tests only a person entering 120. (3) REQ-5's "show the result next to the original" has no AC. (4) Section 1 says AI improves "a typed description", but REQ-5 and AC-4 also improve descriptions read from files.
- Evidence: AC-15 When (order of calls); BR-9 last sentence; REQ-5; section 1.
- Suggested fix: in AC-15, make the failing call before saving, while `jd_raw_text` is D1 and `jd_ai_enhanced_text` is D2. In AC-16, add a router that suggests 120: it is called twice, the API returns HTTP 503 `INC_AI_001`, no suggestions are saved and the pass mark is unchanged. Cover the side-by-side view in an e2e check, or drop it from REQ-5. In section 1, write "improve a job's description".
- Status: resolved
- Resolution: AC-15 fails while the fields differ; AC-16 adds a 120 suggestion; REQ-5 drops the side-by-side wording; section 1 says a job's description
- Accepted by:

### F-26 [low] The jobs workflow page contradicts BR-7 and the new endpoint's name
- Category: contradiction
- Where: BR-7, section 3
- Problem: developers follow docs/workflows/jobs-and-candidates.html, and it disagrees with the spec in four places. It says forbidden moves return 400, while BR-7 says 409 `INC_JOB_005`. It draws no `draft` to `closed` move. It labels `open` to `filled` "every position filled", although S2 leaves automatic filling out of scope. And it names the endpoint `POST /jobs/:id/enhance`, while the spec says `/enhance-description`.
- Evidence: jobs-and-candidates.html States section ("Any move not drawn is refused with 400" and the diagram's arrows and labels), flow 1, and the API table.
- Suggested fix: update the page to match BR-7 and section 3 once the spec is approved.
- Status: resolved
- Resolution: page updated on 2026-12-11 after approval: 409 INC_JOB_005, draft to closed drawn, filled marked by a recruiter, endpoint /enhance-description, new codes and events added
- Accepted by:
