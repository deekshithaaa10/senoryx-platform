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
- Note: superseded on 2026-12-14 by BR-10. The app's approval before booking is kept, so a round's questions must be approved (`kit_status = approved`) before an interview can be booked.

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

### F-27 [high] Changing one field of a round silently resets its pass mark, length and interviewer pool
- Category: conflict_with_current_behaviour
- Where: section 3 (`PATCH /rounds/:id`, `PATCH /question-bank/:id`), section 4 (`passing_score`), BR-10, EC-6, AC-16, AC-17, AC-19
- Problem: in the app, a PATCH that leaves a field out sets it back to its default. Approving a round's questions, which the app's own button does by sending only `kit_status`, changes the pass mark to 70, the length to 45 minutes and the pool to `internal`. That breaks section 4 ("changes only when a person sets or accepts a pass mark") and EC-6. No AC would catch it: AC-16 and AC-17 pass when the round happens to hold the defaults. AC-17 also never sends the whole form, as the app's Edit round dialog does on every save, so code that refuses any request holding `duration_minutes` would pass AC-17 and still make every title change from that dialog fail.
- Evidence: tested on 2026-12-14 in the app. A round with 60 min, pass mark 82 and pool `external` became 45, 70 and `internal` after `PATCH {kit_status: "approved"}`. After a person set 65, `PATCH {title}` put it back to 70. A title-only PATCH on a booked round changed 60 min to 45 and `either` to `internal`. `PATCH /question-bank/:id {question_text}` reset the type, difficulty, skills and rubric. Cause: `round.partial()` and `bankFields.partial()` keep the `.default()` values (jobs-questions-service.ts lines 16-19, 184, 212-215, 317). The dialog sends all five fields (jobs/[id]/page.tsx line 81).
- Suggested fix: add to section 3: "A PATCH changes only the fields it carries. A field sent with its current value is not a change." AC-17 Given: "a round of 60 minutes, pass mark 82 and pool `external`, with one `scheduled` interview". AC-17 When: "changes its title, sending the other fields with their current values". AC-19 Then: "after approval the round still has its length, pass mark and pool". Add the same check for a bank question to AC-2.
- Status: resolved
- Resolution: Section 3 says a PATCH changes only the fields it carries; AC-2, AC-17 and AC-19 check it with values that aren't the defaults. Suhasvarma2003 chose to apply the fix on 2026-12-14
- Accepted by:

### F-28 [high] AC-8 can't pass: a candidate pass gets 401, not 403
- Category: conflict_with_current_behaviour
- Where: NFR-4, AC-8
- Problem: staff and candidates have separate sign-ins in the app. A candidate's pass is not a staff sign-in at all, so Jobs addresses answer 401 `INC_AUTH_001`. Returning 403 would mean changing the shared sign-in check, which is outside S2's modules, and one of the app's tests that expects 401.
- Evidence: tested: `PATCH /jobs/:id` with a verified candidate pass returned 401 `INC_AUTH_001`; an internal interviewer got 403 `INC_AUTH_002`; another company's recruiter got 404 `INC_JOB_001`. packages/server-kit/http.ts (`staff()` reads only `snx_session`); tests/platform.test.ts line 324 `is(await guest.get('/jobs'), 401)`.
- Suggested fix: NFR-4: "Interviewers receive HTTP 403 `INC_AUTH_002`. A candidate pass is not a staff sign-in and receives HTTP 401 `INC_AUTH_001`. Another company's job returns HTTP 404." AC-8 Then: "the interviewer receives 403 `INC_AUTH_002`, the candidate pass 401 `INC_AUTH_001` and the Tenant B recruiter 404".
- Status: resolved
- Resolution: NFR-4 and AC-8: 403 for interviewers, 401 for a candidate pass. Suhasvarma2003 chose to apply the fix on 2026-12-14
- Accepted by:

### F-29 [high] A draft without a description can't be closed, although BR-7 allows it
- Category: contradiction
- Where: section 4 ("`jobs.jd_raw_text` may be empty while the job is a `draft`"), BR-7, AC-14
- Problem: BR-7 allows `draft` to `closed`, but the database rule in section 4 refuses a closed job with no description. There is no way to delete a job, so a draft someone gave up on stays in the list for ever, or needs an invented description first. AC-14 hides this because its Given says every draft has a description.
- Evidence: tested: with that rule as a database check, `UPDATE jobs SET status = 'closed'` on a draft with no description failed with 23514, which the app turns into a 400 `INC_SYS_001`. Section 3 lists no `DELETE /jobs/:id`.
- Suggested fix: section 4: "`jobs.jd_raw_text` may be empty only while the job is `draft` or `closed`". AC-14 When: add "closes a draft that has no description", which returns HTTP 200.
- Status: resolved
- Resolution: Section 4 allows an empty description while `draft` or `closed`; AC-14 closes such a draft. Suhasvarma2003 chose to apply the fix on 2026-12-14
- Accepted by:

### F-30 [medium] BR-4 breaks 14 of the app's 25 tests, and rounds that are already AI are not covered
- Category: conflict_with_current_behaviour
- Where: BR-4, EC-2, EC-6, EC-7, AC-12
- Problem: (1) the app's test suite builds almost every case from a job with an `ai_voice` round, which BR-4 now refuses. S2's build gate needs the whole `npm test` to pass, so S2 can't finish without changing tests it doesn't own. The new codes `INC_JOB_004`, `INC_JOB_006` and `INC_JOB_008` also contradict two of those tests. (2) The sample data already has an AI round. The spec doesn't say whether it can still be renamed, or given questions, while `ai_interviews` is off.
- Evidence: tested in a throwaway copy: all 25 tests pass today. With only BR-4 added, 14 fail. With only the three codes changed, 2 fail, both among those 14. tests/platform.test.ts line 63 (`jobBody`), lines 186-187 and 197 (`INC_JOB_003`, `INC_QUEUE_002`); services/gateway/seed.ts line 121.
- Suggested fix: BR-4: add "A round that is already an AI format stays, can't be booked, and can change only to Human 1:1 Video." In section 3 or the plan, name the changes to tests/platform.test.ts (the AI round in `jobBody` and the three codes) and get Deekshitha's agreement to them.
- Status: resolved
- Resolution: BR-4 and AC-12 cover rounds that are already AI; the plan names the changes to her test file, to agree with Deekshitha
- Accepted by:

### F-31 [medium] Filling the empty fields from a file can leave a job that can't be opened or edited
- Category: missing_edge_case
- Where: BR-6, AC-7, ERR-3, EC-7
- Problem: BR-6 treats each field on its own. If a recruiter typed "from 10 years" and the file says 5 to 8, the empty upper end becomes 8. From then on the app refuses every save of that job, including opening it. Pay has the same problem. Three more things are not said: whether attaching uses `jd_parse` or the rule-based reader, and what happens when AI fails there (AC-20 covers only `parse-jd`); that filling the fields adds 1 to `version`, so the recruiter's next save returns 409 `INC_JOB_008` unless the answer carries the new version; and that the app's job form always saves "Hybrid" when nobody chose a work style, so that field is never empty.
- Evidence: tested: a draft with `experience_min_yrs` 10 and the file's 8 as the maximum returned 400 "The lowest experience is higher than the highest." on `PATCH {status: "open"}`. jobs-questions-service.ts lines 28-31 and 105 (the check covers the whole job on every PATCH), line 137 (the answer holds only `id` and `file_name`); job-form.tsx (`work_mode: job?.work_mode ?? 'hybrid'`).
- Suggested fix: BR-6: "Fields are read with `jd_parse`, and ERR-3 applies. Experience and pay are each filled only when both ends are empty. The change adds 1 to `version`, and the answer returns the job's new version." AC-7: the recruiter also types a minimum of 10 years, the file says 5 to 8, and the second open still returns 200 with no maximum. Let the form save an empty work style.
- Status: resolved
- Resolution: BR-6 and AC-7: experience and pay filled only as pairs, ERR-3 applies, the new version is returned. The job form saving an empty work style is in the plan (T4)
- Accepted by:

### F-32 [medium] Four different limits on description length can leave a job that can't be saved or improved
- Category: contradiction
- Where: BR-6, EC-3, ERR-2, ERR-3
- Problem: the app accepts descriptions of 20 to 30,000 characters. (1) BR-6 saves a file's text with no limit. A longer text then blocks every save from the edit form, because the form sends the description back each time. (2) A scan that yields only "Page 1" counts as readable under EC-3, so six characters become the description and the job can be opened. (3) ERR-2 rejects improvements over 20,000 characters, so a 25,000-character description will almost always end in "try again" (503). (4) ERR-3 says `parse-jd` returns no error, but the app returns 400 `INC_JOB_002` for a file with no readable text.
- Evidence: tested: resending a 34,000-character description returned 400 "Too big"; `parse-jd` with a file holding 6 characters returned 400 `INC_JOB_002`. jobs-questions-service.ts lines 25 and 50-52.
- Suggested fix: section 4: "A description has 20 to 30,000 characters. Text read from a file is cut at 30,000, and fewer than 20 characters counts as no readable text." ERR-2: use 30,000. ERR-3: "A file with no readable text still returns HTTP 400 `INC_JOB_002` from `parse-jd`."
- Status: resolved
- Resolution: Section 4 sets 20 to 30,000 characters everywhere; ERR-2 and ERR-3 follow it
- Accepted by:

### F-33 [medium] An AI answer can be saved into a round that was approved while the AI was working
- Category: missing_edge_case
- Where: BR-7, BR-10, ERR-1, BR-6
- Problem: an AI call can take up to 25 s, and nothing says the rules are checked again before the answer is saved. A recruiter clicks Generate; a colleague approves the round meanwhile; the suggestions then land in an approved round. They can't be accepted or deleted there (409), and once an interview is booked the approval can't be taken back, so they stay and the interviewer sees them (F-34). In the same way, questions can be added to a job that was just closed, and a file's text can replace a description someone typed during the wait.
- Evidence: plan.md lines 50-52 save "in a second transaction, only if the 25 s deadline hasn't passed", with no other check. BR-10's approval check runs only at the moment of approval. The app reads the round without locking it (jobs-questions-service.ts lines 178-182 and 219). Not run, because the AI call doesn't exist yet.
- Suggested fix: add an EC: "When the AI answers, S2 checks the job and round again in the transaction that saves. If the round has been approved it returns HTTP 409 `INC_JOB_003`, if the job is `filled` or `closed` HTTP 409 `INC_JOB_007`, and saves nothing. A file's text is saved only if the description is still empty." Add an AC where the stand-in router approves the round before it answers.
- Status: resolved
- Resolution: EC-8 and AC-21
- Accepted by:

### F-34 [medium] Interviewers can still see AI suggestions, and AC-11 doesn't notice
- Category: conflict_with_current_behaviour
- Where: BR-5, section 4 ("Other modules read only accepted questions"), AC-11
- Problem: the interview page returns every question of the round, whatever its `review_status`. AC-11 passes anyway, because an approved round can't hold suggestions. But after an interview is cancelled, the round can go back to draft and get new suggestions, and the interviewer can still open the cancelled interview. The filter belongs in Praneeth's service, and the spec doesn't ask him for it.
- Evidence: tested: after cancelling a booked interview and taking the approval back, the interviewer opened the interview with HTTP 200 and saw an `ai_generated` question nobody had accepted. interviews-room-service.ts line 136.
- Suggested fix: section 4: "Praneeth's `GET /interviews/:id` returns only questions with `review_status = accepted` (to agree with him)." AC-11: add "and after that interview is cancelled, the round is put back to draft and new suggestions are generated, the interviewer opening it sees no suggestion".
- Status: resolved
- Resolution: Section 4 and AC-11; to agree with Praneeth
- Accepted by:

### F-35 [medium] Half of the round-order lock is never tested, and deleting a round gets around it
- Category: testability
- Where: BR-2, AC-3, EC-6
- Problem: BR-2 also locks the order once an application has moved past `applied`. No AC tries that, and the app ignores it, so the app's code passes AC-3 once the error code is changed. Separately, `DELETE /rounds/:id` renumbers the later rounds. EC-6 refuses it only for the booked round itself, so deleting round 1 turns a booked round 2 into round 1 while a reorder is refused.
- Evidence: tested: with a candidate at `shortlisted` and no interview, the reorder returned 200. With Panel (2) booked, the reorder returned 409, deleting Screen (1) returned 200 and Panel became 1. jobs-questions-service.ts lines 84-87, 168 and 203-205. The app's own test deletes an unbooked round in a locked job and expects 200 (tests/platform.test.ts line 188).
- Suggested fix: AC-3: add a second job whose only activity is one candidate at `shortlisted`; it also returns 409 `INC_JOB_004`. BR-2: add either "Deleting a round that others follow counts as a reorder" or "Closing the gap after a deletion is not a reorder".
- Status: resolved
- Resolution: AC-3 adds a job with a shortlisted candidate; BR-2 says closing the gap after a deletion is not a reorder
- Accepted by:

### F-36 [medium] AC-19 tries only one of the four changes BR-10 blocks, and never takes an approval back
- Category: testability
- Where: BR-10, AC-19, section 3 (`kit_status`)
- Problem: AC-19 checks only adding a question to an approved round. Generating is new code, so a generate address that skips the approval check passes every AC. Approving a round with no accepted question, and putting an unbooked round back to `draft`, are also untested: a version where approval can never be undone would pass. The app has a fourth value, `in_review`, set by its "Ask for approval" button. The spec doesn't mention it, so a developer could remove it and break that button.
- Evidence: AC-19 When ("adds a question"); AC-17 tests taking approval back only after a booking; jobs-questions-service.ts line 184; jobs/[id]/page.tsx line 61; services/gateway/seed.ts line 126 (a round at `in_review`).
- Suggested fix: AC-19: approve with no questions (409 `INC_JOB_003`); while approved, generate, edit and delete as well as add (409 each, and the router is not called); then put the round back to `draft` (200) and approve it again before the last booking. BR-10: "`in_review` means someone asked for approval, and follows the same rules as `draft`."
- Status: resolved
- Resolution: AC-19 covers all four question changes, an empty round and going back to draft; BR-10 defines `in_review`
- Accepted by:

### F-37 [medium] Nothing tests that hiring no longer fills a job, and the app still says a filled job can be reopened
- Category: testability
- Where: section 2 (Out of scope, "S2 removes it"), BR-7, AC-14
- Problem: removing the automatic `filled` is work S2 must do, but it is written only under Out of scope and no AC checks it. If it is forgotten, one click on "hired" closes the job for good, because BR-7 now makes `filled` final. The old code also changes the status without a new `version` or a `job.status_changed` event. And booking on a filled job tells the recruiter to "Reopen it", which BR-7 forbids.
- Evidence: tested: moving the only candidate to `hired` made the job `filled` with `version` still 1 and no new event; booking on it returned "The job is filled. Reopen it to schedule interviews." candidates-pipeline-service.ts lines 175-178; interviews-room-service.ts line 71.
- Suggested fix: move the removal to In scope. BR-7: "Only `PATCH /jobs/:id` changes a job's status." AC-14: add "a job with `positions_target` 1 stays `open` after its candidate is moved to `hired`". Ask Praneeth to drop "Reopen it" for filled and closed jobs.
- Status: resolved
- Resolution: Moved to In scope; BR-7 and AC-14. The "Reopen it" wording is in the plan, to agree with Praneeth
- Accepted by:

### F-38 [medium] Labels can be created but never put on a job
- Category: missing_edge_case
- Where: section 3 (`GET/POST /job-labels`, `PATCH /job-labels/:id`), section 4 (`job_label_links`)
- Problem: the label addresses are new in this version, but nothing links a label to a job, shows a job's labels or removes one. `job_label_links` would stay empty. The app has no label code to fall back on.
- Evidence: section 3 as written; a search for `job_label` in services, packages and apps/web of the app finds nothing.
- Suggested fix: section 3: "`POST /jobs` and `PATCH /jobs/:id` accept `label_ids`, all from the same company; `GET /jobs` and `GET /jobs/:id` return the job's labels", with a case in AC-5 that another company's label id is refused. Or move labels out of scope.
- Status: resolved
- Resolution: Job labels moved out of scope; BR-3 and AC-5 cover questions only
- Accepted by:

### F-39 [medium] The 10 MB limit is applied only after the whole upload is in memory, and AC-10 can't be staged as written
- Category: testability
- Where: EC-1, EC-3, AC-10, NFR-2
- Problem: the app checks the size up front only from the request's `Content-Length`. Without that header it loads the whole upload into memory first. One process now runs every service, including live interview rooms, so one very large upload can stop them all. AC-10's "12 MB `.pdf` declared as 1 MB" can't happen over HTTP: the server reads 1 MB, fails to parse it and answers 500, not 400 `INC_JOB_002`.
- Evidence: tested over HTTP against a separate copy of the server: a 300 MB upload with no `Content-Length` was refused with 400, but the server's memory rose from about 0.5 GB to 2.0 GB. A 12 MB body with `Content-Length` 1 MB logged "Failed to parse body as FormData" with status 500. packages/server-kit/files.ts lines 33-41.
- Suggested fix: EC-3: "An upload is refused as soon as more than 10 MB has arrived, whatever its headers say. An upload that is cut off returns HTTP 400 `INC_JOB_002`." AC-10: replace "declared as 1 MB" with "sent without a `Content-Length`", and add a cut-off upload. `files.ts` is shared, so agree the change with Deekshitha.
- Status: resolved
- Resolution: EC-3 and AC-10; to agree with Deekshitha
- Accepted by:

### F-40 [medium] S2 does use `benchmark_score`, and dropping that breaks the Ranking tab
- Category: contradiction
- Where: section 4 ("`jobs.benchmark_score` is stored as entered and S2 doesn't use it")
- Problem: in the app, `POST /jobs` also creates the job's row in `job_scoreboard_configs`, with `benchmark_score` as its `min_pass_score`. That table is Deekshitha's. A developer who follows section 4 and the team rule on tables removes that insert. The Ranking tab then fails for every new job until its first scorecard, because the page reads `d.config.min_pass_score` without checking that a config exists. If the insert stays, the job form, the round form and the Ranking tab all show a "Score to pass", and they can hold different numbers.
- Evidence: tested: a job created with `benchmark_score` 91 had a scoreboard `min_pass_score` of 91. jobs-questions-service.ts line 66; reporting-analytics-service.ts line 127; jobs/[id]/page.tsx lines 141 and 151. The page failure is from reading the code, not from a run.
- Suggested fix: section 4: "`POST /jobs` keeps creating the job's `job_scoreboard_configs` row, with `min_pass_score` starting at `benchmark_score` (agreed with Deekshitha). It marks the target on the Ranking tab and is not a round's pass mark." Give the job form's field a different name from the round's.
- Status: resolved
- Resolution: Section 4 keeps the scoreboard row; to agree with Deekshitha. The job form's field gets its own name in the plan (T3)
- Accepted by:

### F-41 [medium] The app has no AI router, prompt registry or stand-in for them
- Category: ambiguity
- Where: sections 1 and 2, REQ-3, REQ-5, AC-4, AC-13, AC-15, AC-16, AC-20
- Problem: the spec now says S2 lives in the app and calls `llm-router-service` and `prompt-registry-service`, but neither exists there. The stand-in was planned in C2 for the old starter, as a separate address (`POST /internal/llm/complete`). Five ACs need it, and the spec doesn't say what S2 calls inside the app or what a recruiter sees before the real router arrives. Two developers would build two different routers.
- Evidence: a search for `llm` and `prompt_templates` in the app's services and packages finds nothing; its README says "Uses rules, not AI"; C2 spec line 29.
- Suggested fix: section 3: name one function or address in the app that S2 calls, and who builds its stand-in (Akhil, per docs/team.md). Section 8: "Until a router is connected, generating and improving return HTTP 503 `INC_AI_001`, and reading a JD uses the rules (ERR-3)."
- Status: resolved
- Resolution: Section 3 names `aiComplete()` and who builds the stand-in (to agree with Akhil); ERR-4 says what happens without a router
- Accepted by:

### F-42 [low] "Gives up after 25 s" and "returns within 25 s" can't both hold
- Category: testability
- Where: ERR-3, AC-20 (also ERR-1 with AC-13, ERR-2 with AC-15)
- Problem: ERR-3 starts the rule-based reader after 25 s have passed, but AC-20 wants its answer within 25 s. Code that follows ERR-3 exactly fails AC-20 by a few milliseconds.
- Evidence: ERR-3 "or 25 s pass in total"; AC-20 "each call returns HTTP 200 within 25 s".
- Suggested fix: in AC-13, AC-15 and AC-20, write "within 27 s", or have S2 stop waiting for AI after 23 s.
- Status: resolved
- Resolution: AC-13, AC-15 and AC-20 say within 27 s
- Accepted by:

### F-43 [low] A save that leaves out `version` skips the two-people check
- Category: ambiguity
- Where: EC-7, section 3 (`PATCH /jobs/:id`), AC-18
- Problem: EC-7 says what happens when the version is old, not when it is missing. The app then saves without checking, and AC-18 still passes.
- Evidence: tested: after one recruiter closed a job with its version, a `PATCH {status: "paused"}` with no version returned 200 and the job became `paused`. jobs-questions-service.ts lines 100 and 109.
- Suggested fix: EC-7: "A `PATCH /jobs/:id` without `version` returns HTTP 400 `INC_SYS_001`." Add that case to AC-18.
- Status: resolved
- Resolution: EC-7 and AC-18: a save without `version` returns 400
- Accepted by:

### F-44 [low] Three leftovers from the old design
- Category: contradiction
- Where: section 3, section 4 (database changes), "Covers: E1.AC-2" in AC-1 to AC-4
- Problem: (1) section 4 still changes the unique rule on round order so that rounds can be swapped, but the app already swaps them without it. (2) AC-1 and NFR-2 test downloading a JD file, but section 3 doesn't list the address, `GET /job-documents/:id`. (3) The parent E1.AC-2 and E1 section 3 still say `jd-resume-parser-worker` reads JDs, so S2 claims to cover an AC it no longer meets as written.
- Evidence: tested: swapping two rounds returned 200 with the new order on the app's current database. jobs-questions-service.ts lines 145 and 171-172; E1 AC-2 "When `jd-resume-parser-worker` parses the JD".
- Suggested fix: remove the `DEFERRABLE` change and keep EC-4 and AC-6; add `GET /job-documents/:id` to section 3; change E1.AC-2 to "When the JD is read", through E1's own approval.
- Status: resolved
- Resolution: The constraint change is dropped and `GET /job-documents/:id` is listed. The wording of E1.AC-2 needs E1's own approval and goes to the lead
- Accepted by:

Re-run on 2026-12-16 for the change that ships S2's AI switched off until its eval passes (BR-11, AC-22, section 11); findings F-45 onward. Their line numbers are as of 2026-12-16.

### F-45 [high] One switch serves two evals, so passing either eval turns on the other story's unevaluated AI
- Category: contradiction
- Where: BR-11, section 11; S3 BR-13
- Problem: BR-11 keeps S2's AI off "until suite `innoclique-jd-questions-v1` passes", and S3's BR-13 keeps resume reading and candidate scoring off until `innoclique-match-score-v1` passes, but both follow the one setting `HIRING_AI`. Turning it on because this suite passed also starts scoring candidates with no passed eval, including S3's fairness and hidden-instruction cases; turning it on because S3's suite passed starts S2's AI with no passed eval. BR-11 doesn't say who turns it on, after which result, or where that is recorded: `sdd gate eval` changes no server setting.
- Evidence: spec BR-11 (line 78: "which S3's AI also follows (S3 BR-13)"; `GET /hiring-ai` returns one value), section 11 (line 266); S3 spec BR-13 (line 93), AC-24, AC-25; S3 critique F-60.
- Suggested fix: as in S3 F-60. In BR-11 and in S3's BR-13: "`HIRING_AI` is set to `on` only after the eval gates of both S2 (`innoclique-jd-questions-v1`) and S3 (`innoclique-match-score-v1`) have passed. Suhas sets it on each server and writes the date in both change logs." Or one setting per story, with `GET /hiring-ai` returning `{"jobs": true|false, "candidates": true|false}`.
- Status: resolved
- Resolution: Two settings: `AI_JOBS` for S2 (BR-11) and `AI_CANDIDATES` for S3 (S3 BR-13). Each is turned on only after its own eval gate passes, by Suhas, with the date in that spec's change log. `GET /hiring-ai` returns both.
- Accepted by:

### F-46 [high] AC-22 attaches the file to a job that already has a description, where it is never read, so that part can't fail
- Category: testability
- Where: AC-22, BR-11, BR-6
- Problem: by BR-6 a file attached to a job that has a description changes no field, and the app reads the file with `jd_parse` only when the job has no description. AC-22's job has one, so AI isn't asked on that path whatever the setting, and "the attached file is read by the rules" can't be seen: the answer has no `read_by` and no field changes. Code that sends attached files to AI while the switch is off passes AC-22.
- Evidence: jobs-questions-service.ts lines 176-177 (`needsText`: the file is read only when the job has no description) and 186; spec BR-6 (line 73: "Attaching a file to a job that has a description changes no field"), AC-22 (line 260: "an open job with a description").
- Suggested fix: AC-22 Given: add "a draft job with no description". When: "attaches a JD file to the draft". Then: "the draft's description is the file's text and its fields are those the rule-based reader gives for it". Keep the open job for Improve and Generate.
- Status: resolved
- Resolution: AC-22 now attaches the file to a draft with no description and checks that the draft gets the rule-based reader's fields.
- Accepted by:

### F-47 [high] The ACs that need AI don't say so, so on the same server AC-15, AC-16, AC-20 and four others contradict AC-22
- Category: contradiction
- Where: REQ-3, REQ-5, AC-11, AC-13, AC-15, AC-16, AC-19, AC-20, AC-21, AC-22
- Problem: AC-22 runs on a server "with `HIRING_AI` not set". No other AC names the setting, so that is their server too. There AC-15 expects HTTP 200 with D2, AC-11, AC-16 and AC-19 expect Generate to save suggestions, AC-20 expects `read_by: "ai"` from a working router, and AC-13 and AC-21 expect the router to be asked; AC-22 expects 503, `read_by: "rules"` and no call. They can't all pass. REQ-3 and REQ-5 still say reading, generating and improving go through the router. The tests for those ACs already exist and pass because AI is always on today; once BR-11 is built they fail unless each turns the setting on, which changes tests frozen at the red gate and needs a person's agreement. It's also not said whether the setting is read once when the server starts or each time it is checked, which decides whether one test file can hold both the off case and the on cases.
- Evidence: spec AC-15 (line 213), AC-16 (line 220), AC-19 (line 241), AC-20 (line 248), AC-22 (lines 260-262); tests/s2-ai-description.test.ts lines 4-7, tests/s2-ai-questions.test.ts lines 4-7 and tests/s2-ai-router.test.ts lines 11-21 (a router, no setting); tests/support.ts lines 6-13; CLAUDE.md ("Do not weaken a test frozen at the red gate").
- Suggested fix: add to BR-11: "`HIRING_AI` is read each time it is checked. Every AC except AC-22 runs with `HIRING_AI=on`." Add "with `HIRING_AI=on`" to the Given of AC-11, AC-13, AC-15, AC-16, AC-19, AC-20 and AC-21. Start REQ-3 and REQ-5 with "While `HIRING_AI` is on (BR-11)". Write the agreed change to those test files in the change log.
- Status: resolved
- Resolution: BR-11 now says the setting is read each time it is checked, and that REQ-3, REQ-5 and every AC other than AC-22 and AC-23 describe S2 with it on and are tested with it on. The test run turns both settings on in `tests/support.ts`, which is not a tagged test file, so no frozen test changes.
- Accepted by:

### F-48 [medium] BR-11 doesn't say whether the switch answers before or after the job and sign-in checks, and AC-14 depends on it
- Category: ambiguity
- Where: BR-11, BR-7, BR-10, EC-5, NFR-4, AC-14
- Problem: AC-14 asks Generate on a `filled` and a `closed` job for HTTP 409 `INC_JOB_007`, on a server where the setting isn't set. If the 503 is answered first (for example at the top of the route), AC-14 fails; if the job's checks come first, it passes. The same holds for Improve on a draft with no description (EC-5, HTTP 400) and Generate on an approved round (BR-10, HTTP 409). NFR-4's answers (401, 403, and 404 for another company's job) should also stay as they are.
- Evidence: tests/s2-jobs.test.ts lines 109-135 (Generate on filled and closed jobs expects 409 `INC_JOB_007`; no router or setting); jobs-questions-service.ts lines 192-195 and 346-351 (today the job and round are checked before AI is asked); spec AC-14 (lines 205-206).
- Suggested fix: BR-11: "The setting is checked just before AI would be asked: sign-in, company, BR-7, BR-10 and EC-5 answer first, and only a request that would otherwise ask AI gets HTTP 503 `INC_AI_001`."
- Status: resolved
- Resolution: BR-11: Improve and Generate make every check they make today and only then answer 503. AC-22 checks that a filled job's Generate still gets HTTP 409 `INC_JOB_007`.
- Accepted by:

### F-49 [medium] `GET /hiring-ai` is missing from section 3, its answer to other callers isn't said, and its `on` answer is never tested
- Category: missing_edge_case
- Where: BR-11, section 3, NFR-4, AC-22
- Problem: the new address appears only inside BR-11, so its path under `/v1` and its owner are left to guess. BR-11 says it answers recruiters and org admins, but not what an interviewer, a candidate pass or someone signed out gets. AC-22 checks only `{"on": false}`; a mistake in the `on` answer keeps every AI button hidden once the setting is turned on, which is exactly when "needs no other change" has to hold. The checklist rates missing access rules high; this is medium because the answer is one server-wide value with no company data.
- Evidence: spec BR-11 (line 78), section 3 (lines 36-46), NFR-4 (line 107), AC-22 (line 262); packages/server-kit/http.ts line 34 (`HIRING`, the roles the Jobs addresses allow).
- Suggested fix: section 3: "`GET /hiring-ai` (recruiters and org admins): `{"on": true|false}` (BR-11)." NFR-4 then covers it (interviewers 403 `INC_AUTH_002`, a candidate pass or no sign-in 401 `INC_AUTH_001`). AC-22: add "with `HIRING_AI=on`, `GET /hiring-ai` returns `{"on": true}`; an internal interviewer gets HTTP 403 `INC_AUTH_002`".
- Status: resolved
- Resolution: `GET /hiring-ai` is listed in section 3 for recruiters and org admins; BR-11 gives an internal interviewer HTTP 403 `INC_AUTH_002`; AC-22 checks the interviewer's 403 and the `true` answer after both settings are turned on.
- Accepted by:

### F-50 [medium] Hiding "Improve with AI" and "Generate with AI" has no check, and an integration test can't give one
- Category: testability
- Where: BR-11, AC-22
- Problem: AC-22 is BR-11's only AC, and its Then says nothing about the job page; a test of the API can't see buttons anyway. AC-12 has the same gap ("the job editor offers only Human 1:1 Video"), and its test checks only the API. The job page's Candidates tab also draws S3's "Score with AI" (S3 BR-13).
- Evidence: apps/web/app/(app)/jobs/[id]/page.tsx lines 63 ("Generate with AI"), 180 ("Improve with AI") and 129 ("Score with AI" through `MatchScore`); tests/s2-rounds.test.ts lines 40-60; package.json line 19 (only `tests/*.test.ts` run; there are no browser tests).
- Suggested fix: put the screens in their own AC: "AC-23: Given an open job with a description and a round; When a recruiter opens the job's page with `HIRING_AI` not set, and again with it `on`; Then 'Improve with AI', 'Generate with AI' and the Candidates tab's 'Score with AI' appear only when it is on. Test level: manual" (checked in the browser at review, with a screenshot in review.md), or `e2e` once there are browser tests. Move AC-12's editor clause to a manual AC the same way.
- Status: resolved
- Resolution: New AC-23, Test level manual: checked in the browser at review, with a screenshot in the review. AC-12's editor clause is unchanged by this revision and stays as it was.
- Accepted by:

### F-51 [low] The JD eval harness doesn't set the switch it now needs
- Category: testability
- Where: section 11 ("run with `HIRING_AI=on`")
- Problem: the harness drives S2 through its own addresses. With the setting off, every JD is read by the rules and Improve and Generate answer 503, so the run fails rather than passing wrongly, but it looks like a model failure. The harness sets its own environment but not `HIRING_AI`, and the eval server `predict-jd.mjs` reuses is matched only on the `JD_EVAL_*` settings.
- Evidence: tests/evals/jd-questions.ts lines 6-9 (the harness's own settings) and 217-242 (`read_by` and the 503s scored as failures); tests/evals/jd-settings.mjs lines 14-15.
- Suggested fix: section 11: "The eval harness sets `HIRING_AI=on` itself."
- Status: resolved
- Resolution: Section 11 says the eval harness sets `AI_JOBS=on` itself; the plan (T10) adds it to `tests/evals/jd-server.ts`.
- Accepted by:

### F-52 [low] The setting's exact value, and what happens to AI suggestions already saved, are not said
- Category: ambiguity
- Where: BR-11
- Problem: (1) "on only when it is `on`": `HIRING_AI=true`, `ON` or `on ` quietly leave AI off, and the setting isn't listed in `.env.example`, where a server's settings are explained. (2) Suggestions saved while AI was on stay on the job page with their actions while the setting is off: questions marked "AI suggestion", "AI suggests passing at ...", and AI's version of the description. BR-11 doesn't say whether a person may still accept them.
- Evidence: .env.example (no `HIRING_AI`); apps/web/app/(app)/jobs/[id]/page.tsx lines 52, 59 and 176.
- Suggested fix: BR-11: "on only when it is exactly `on`", and add `HIRING_AI=` with a comment to `.env.example`; "Suggestions saved while it was on stay, and a person may still accept, edit or remove them."
- Status: resolved
- Resolution: BR-11 says exactly `on`, and that suggestions and pass marks saved while it was on stay and can still be accepted, edited or removed. `.env.example` is not Suhas's file; the settings are documented in the specs and the eval READMEs.
- Accepted by:

### F-53 [low] While off, Improve and Generate answer with a message and retry flag that say AI is busy
- Category: ambiguity
- Where: BR-11, ERR-4
- Problem: `INC_AI_001` is `retryable: true`, with "All configured LLM providers timed out or rate-limited." in the shared file and "AI is not answering right now. Try again in a minute." from S2's own code. While the setting is off, trying again can't help until the server is restarted with it on. The code does match ERR-4, which uses it when no router is connected.
- Evidence: packages/shared-contracts/error-codes.json lines 192-196; services/core-node/jobs-ai.ts line 25; packages/server-kit/http.ts line 59 (every error answer carries `retryable`).
- Suggested fix: either keep `INC_AI_001` and give BR-11 its message ("AI is switched off on this server."), or ask Akhil for `INC_AI_007` (503, not retryable) for both S2 and S3, as in S3 F-69.
- Status: resolved
- Resolution: BR-11: `INC_AI_001` with the message "AI for jobs is switched off on this server". The contract's retryable flag stays as Akhil defined it; a dedicated code can be asked of Akhil later.
- Accepted by:
