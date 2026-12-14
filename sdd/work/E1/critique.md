---
item: E1
spec: sdd/specs/E1-innoclique-ai-enabled-multi-tenant-interview-pla.md
critiqued: 2026-12-02
---

# Spec critique — E1

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
>
> Database evidence marked "tested" was run against both migrations on a local PostgreSQL 18 with
> the three pgvector lines removed. Story-level findings belong in each story's own critique.

### F-1 [critical] The AI interviewer has no requirement, no acceptance criterion and nowhere to run
- Category: scope
- Where: REQ-4, AC-4, section 3
- Problem: AI Voice and AI Avatar are two of the three interview modes, but no story says how the AI listens, speaks, asks follow-ups, handles silence, scores or stops. The only compute listed is Lambda, which stops after 15 minutes, while NFR-1 allows 90-minute sessions. All six stories could ship and no AI interview could take place.
- Evidence: E1 spec line 30 lists only Lambda services and workers; line 57 "up to 90 min/session"; AC-4 covers Human 1:1 only. No mention of speech, turn-taking or long-running compute in the specs, docs/technical-design.md or the starter READMEs.
- Suggested fix: add REQ-7 "Conduct AI Voice and AI Avatar interviews end to end", an AC-8 that a story must cover, and a seventh story (S7) for the interviewer. Choose the runtime with a timeboxed spike.
- Status: resolved
- Resolution: added REQ-7, EC-2, AC-8 and story S7, with a spike to compare runtimes first (user decision)
- Accepted by:

### F-2 [critical] Strict tenant isolation makes invite links, ATS keys and background workers impossible
- Category: conflict_with_current_behaviour
- Where: BR-1, AC-1
- Problem: some requests must look data up before the tenant is known (candidate invite link, ATS API key, provider webhooks), and some workers must read every tenant (reminders, retention sweep, outbox relay). Under isolation these lookups return nothing. The likely workaround is connecting as the table owner, which silently turns isolation off everywhere.
- Evidence: tested — with no tenant set, `interview_participants` by invite hash, `ats_api_keys` by key hash and interviews due in 2 hours each returned 0 rows. README.md line 26 says every query must run inside `withTenant()`. Tested — the table owner bypasses isolation, and any session can set `app.is_superadmin` (001_initial_schema.sql line 36).
- Suggested fix: add BR-4: services connect as a non-owner role that cannot bypass isolation; pre-tenant lookups and all-tenant workers use a separate, least-privilege role limited to named functions; no session setting can grant cross-tenant access.
- Status: resolved
- Resolution: added BR-4 and extended AC-1 to test it
- Accepted by:

### F-3 [high] Candidate identity and the six roles are not defined
- Category: ambiguity
- Where: REQ-1
- Problem: "6-role RBAC" never names the roles. Candidates authenticate by email code for the room, yet S6 expects a candidate to call Copilot with a login token and requires the rejection to be logged. The database cannot store that.
- Evidence: E1 spec line 43; S6 EC-2 (line 46). 001_initial_schema.sql line 97 lists org_admin, recruiter, internal_interviewer, external_expert and ai_operator, with no candidate. Tested — inserting a candidate into `copilot_sessions` fails its foreign key to `users`.
- Suggested fix: name the roles in REQ-1, state how a candidate is authenticated and what they can reach, and align S6 EC-2.
- Status: resolved
- Resolution: REQ-1 names the six roles; a candidate gets a time-limited pass to one interview, with no account and no Copilot (user decision). S6 EC-2 is aligned in the S6 critique
- Accepted by:

### F-4 [high] No rule on where candidate data may be processed
- Category: nfr_gap
- Where: NFR-2, REQ-6
- Problem: NFR-2 covers encryption at rest in Mumbai, but REQ-6 sends resumes, transcripts and feedback to any of four AI providers with automatic failover. A failover could move personal data out of India without anyone deciding that. The choice also fixes the embedding model, which the schema has already sized at 1536 dimensions.
- Evidence: E1 spec lines 31, 48 and 58; 001_initial_schema.sql line 1024. `llm_routing_policies` (migration 002) has no region or tenant column.
- Suggested fix: add NFR-4 stating the allowed processing regions, and that failover never leaves them.
- Status: resolved
- Resolution: added NFR-4: AI processing in India by default, other regions only if an organization admin allows them; AC-6 tests failover (user decision)
- Accepted by:

### F-5 [high] Two different answers for a cross-tenant request
- Category: contradiction
- Where: AC-1
- Problem: AC-1 accepts "HTTP 200 empty or 403"; S1 AC-1 requires 404. A test cannot satisfy both, and a 403 confirms to an outsider that the record exists.
- Evidence: E1 spec line 67; S1 spec line 64.
- Suggested fix: single-record requests return 404; list requests return 200 with no Tenant B rows. Drop the 403 option.
- Status: resolved
- Resolution: AC-1 now requires 404 for a single record and 200 with no Tenant B rows for lists, matching S1 AC-1
- Accepted by:

### F-6 [high] The epic's AI limits contradict a story's
- Category: contradiction
- Where: section 11
- Problem: the epic caps every suite at 6 s p95, while S2 allows 8 s for the same JD suite. S2 could pass its own gate and still fail the epic.
- Evidence: E1 spec line 114 "p95 latency <= 6 s"; S2 spec lines 82 and 87 "p95 latency <= 8 s".
- Suggested fix: each suite's latency and cost limits are set in its story; the epic keeps only the shared floors.
- Status: resolved
- Resolution: section 11 leaves latency and cost limits to the owning story
- Accepted by:

### F-7 [high] Two owners react to the same bounced email
- Category: contradiction
- Where: AC-6, REQ-5
- Problem: S5 always creates a Work Queue task when an email bounces. S6 sends an SMS and creates a task only if there is no phone number. Built as written, a recruiter gets a task for something already fixed.
- Evidence: S5 spec line 69; S6 spec line 83; docs/technical-design.md section 2B describes the S6 behaviour.
- Suggested fix: the delivery_recovery agent alone handles bounces: SMS/WhatsApp fallback first, then a task only when no fallback exists or it fails.
- Status: resolved
- Resolution: added BR-5 and updated AC-6. S5 AC-2 is aligned in the S5 critique
- Accepted by:

### F-8 [high] AC-6 checks a column that does not exist
- Category: testability
- Where: AC-6
- Problem: AC-6 requires `fallback_used = true` in `ai_provider_usage_logs`. The table has no such column, and no model or trace column either, so cost per model cannot be reported.
- Evidence: tested — neither migration adds a model, fallback or trace column to that table (001_initial_schema.sql line 955).
- Suggested fix: keep the AC and require `model_name`, `fallback_used` and `trace_id` in the data contract.
- Status: resolved
- Resolution: section 4 and AC-6 require model_name, fallback_used and trace_id
- Accepted by:

### F-9 [high] Match score, interviewer availability and calendar sync have no acceptance criteria
- Category: scope
- Where: section 2, section 3
- Problem: the prototype shows an AI match % on every candidate and an Availability screen for interviewers. Tables and a service exist for both, but no requirement covers them, so no story would build or test them.
- Evidence: 001_initial_schema.sql lines 362, 701 and 714; docs/technical-design.md line 48; Cronofy at E1 spec line 31. "Match score" and "availability" do not appear in any of the seven specs.
- Suggested fix: put each one explicitly in or out of scope, with an AC for whatever is in.
- Status: resolved
- Resolution: match score and availability are in scope with AC-9; calendar sync moved to Phase 2 (user decision)
- Accepted by:

### F-10 [medium] No backup or recovery targets
- Category: nfr_gap
- Where: section 9
- Problem: there is no limit on data loss or downtime, and SOC 2 readiness (NFR-2) will ask for one.
- Evidence: no mention of backup, restore, RPO or RTO in the specs or the design.
- Suggested fix: add NFR-5: point-in-time recovery with at most 5 minutes of data loss and 4 hours to restore, rehearsed before launch.
- Status: resolved
- Resolution: added NFR-5 and AC-10
- Accepted by:

### F-11 [medium] The eval sets are too small for their thresholds
- Category: testability
- Where: section 11
- Problem: 99% schema validity cannot be measured on 20 JD files: one failure is already 95%. 92% of 30 Copilot commands allows two failures, so one unlucky case swings the result by 3 points.
- Evidence: E1 spec line 114; S2 AC-4 (20 files); S6 AC-3 (30 commands).
- Suggested fix: at least 100 cases per suite before launch. Smaller sets may be used during development but do not count for the gate.
- Status: resolved
- Resolution: section 11 requires at least 100 cases for a gating run. S2 AC-4 and S6 AC-3 are aligned in their own critiques
- Accepted by:
