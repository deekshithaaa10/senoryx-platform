---
id: E1
title: Innoclique AI-Enabled Multi-Tenant Interview Platform
type: epic
parent: null
ai: true
status: draft
created: 2026-12-02
---

# E1 — Innoclique AI-Enabled Multi-Tenant Interview Platform

## 1. Context
Innoclique is building a clean-slate, multi-tenant, AI-enabled hiring and interview platform hosted on AWS Serverless in India (`ap-south-1`, Mumbai). Customer organizations need one unified workspace to create jobs, parse JDs, auto-generate interview questions, manage unique candidates, run AI Voice, AI Avatar, and Human 1:1 VideoSDK interviews with DPDP/GDPR consent, AI anti-spoofing, and an interactive whiteboard, collect AI-assisted post-interview feedback, and operate a shared exception Work Queue with full audit timelines.

## 2. Scope
### In scope
- Multi-tenant organization provisioning, RBAC for six named roles (Cognito + PostgreSQL RLS), Email OTP, and immutable DPDP/GDPR consent capture (S1).
- Job creation, JD file parsing, typed Standard/Technical question bank, and AI question + sample-answer generation (S2).
- Unique tenant-scoped candidate profiles, CSV bulk import, AI match score with a written reason, interviewer weekly availability, and overlap-safe interview scheduling (S3).
- Unified VideoSDK Google Meet–style interview room (AI Voice, AI Avatar, Human 1:1), AI anti-spoofing, searchable whiteboard text/PNG saving, `★ Bookmarks`, AI-assisted post-interview feedback, and per-job Scoreboards (S4).
- Shared atomic Work Queue, multi-channel Alerts/Email/SMS/WhatsApp, standardized ATS REST/Webhook engine, and bottom contextual Activity Timelines (S5).
- Independent Intelligent Layer: Voice/Chat Action Copilot (`pgvector` RAG + Skills Ontology), Multi-LLM Router with failover, versioned Prompt Registry, and autonomous Ops Agents (S6).
- AI Voice and AI Avatar interviewer that conducts, times and closes screening interviews (S7). A timeboxed spike compares a VideoSDK-hosted agent with a container on AWS before S7 is planned.
### Out of scope
- Calendar sync through Cronofy and automatic slot selection (Phase 2).
- Candidate accounts and candidate use of Copilot.
- Customer-specific third-party ATS connectors (scoped separately via Change Request using the Phase 1 ATS API Engine).
- Phase 3 self-service external expert KYC marketplace payouts and Razorpay INR billing reconciliation (scheduled in subsequent epic).

## 3. Interfaces (inputs / outputs)
- Next.js 15 Web UI (`apps/web`) communicating with API Gateway HTTP API v2 using Cognito JWT + W3C `traceparent` headers.
- 8 Core Node.js 22 + Drizzle Lambda services, 4 Python 3.12 Intelligent Layer Lambda services, and 7 SQS/EventBridge/Step Functions workers.
- AI interviewer runtime that can run one session for 90 minutes without interruption. It is not a Lambda function, because Lambda stops after 15 minutes.
- External providers: VideoSDK, Amazon SES, Twilio, Multi-LLM providers (Gemini/OpenAI/Claude/Bedrock).

## 4. Data contracts
- 71 normalized PostgreSQL 16+ tables across `db/migrations/001_initial_schema.sql` (67 tables) and `002_intelligent_layer.sql` (4 tables).
- `ai_provider_usage_logs` records `model_name`, `fallback_used` and `trace_id` for every AI call.
- Shared contracts in `packages/shared-contracts/` (`error-codes.json`, `events.json`, `otel-conventions.json`).

## 5. Business rules
- **BR-1**: Every customer organization's records, media, embeddings, and audit logs must be strictly isolated by `tenant_id` via PostgreSQL RLS — ACs: AC-1
- **BR-2**: Recording, transcription, and AI face-verification/anti-spoofing must be blocked unless explicit timestamped DPDP/GDPR consent is recorded — ACs: AC-1, AC-4
- **BR-3**: Candidates may leave a Human 1:1 room at any time without terminating the call; only the Host (`can_end_for_all = true`) can end the interview for all participants — ACs: AC-4
- **BR-4**: Services connect to PostgreSQL as a role that does not own the tables and cannot bypass RLS. Lookups made before the tenant is known (invite link, ATS API key, provider webhook) and workers that span tenants (outbox relay, reminders, retention sweep) use a separate role limited to named database functions. A connection sees only the one tenant that `withTenant()` sets for its transaction, and no tenant rows when none is set. No session setting can turn isolation off — ACs: AC-1
- **BR-5**: Only the `delivery_recovery` agent reacts to a bounced or failed message. It tries SMS or WhatsApp first, and opens one Work Queue task only when no fallback exists or the fallback fails — ACs: AC-6
- **BR-6**: The AI match score and AI interview results are decision support. They never change a candidate's stage by themselves — ACs: AC-8, AC-9

## 6. Requirements
- **REQ-1**: Provide multi-tenant authentication, Email OTP verification, immutable consent logging, and RBAC for six roles: platform superadmin, organization admin, recruiter, internal interviewer, external expert and candidate. The first five sign in through Cognito. A candidate has no account: an invite link plus Email OTP issues a time-limited pass (expiry set in S1) to that one interview, with no access to Copilot, other interviews or hiring-team data — ACs: AC-1, AC-7
- **REQ-2**: Support job creation with JD upload parsing, typed Standard/Technical question bank, and AI question + sample-answer generation — ACs: AC-2
- **REQ-3**: Enforce unique candidate profiles per tenant, async CSV bulk import, and overlap-safe interview scheduling; give each application an AI match score with a written reason; and let interviewers set weekly availability that recruiters see when scheduling — ACs: AC-3, AC-9
- **REQ-4**: Deliver unified VideoSDK rooms (AI Voice, AI Avatar, Human 1:1) with anti-spoofing, whiteboard text/PNG saving, `★ Bookmarks`, AI-assisted post-interview feedback, and per-job Scoreboards — ACs: AC-4
- **REQ-5**: Deliver an atomic Shared Work Queue, Email/SMS/WhatsApp/In-App notifications, ATS REST/Webhook engine, and bottom contextual Activity Timelines — ACs: AC-5
- **REQ-6**: Provide an independent Intelligent Layer with Voice/Chat Action Copilot (`pgvector` RAG + Skills Ontology), Multi-LLM Router with failover, configurable Prompt Registry, and autonomous Ops Agents — ACs: AC-6
- **REQ-7**: Conduct AI Voice and AI Avatar interviews end to end: ask the round's questions, ask follow-ups, handle silence and reconnection, stop at the round's time limit, and store the transcript for scoring — ACs: AC-8

## 7. Edge cases
- **EC-1**: Concurrent claim of the same Work Queue task or double-booking the same interviewer slot must succeed for exactly one caller and return HTTP 409 (`INC_QUEUE_001` / `INC_SCHED_001`) to the other — ACs: AC-3, AC-5
- **EC-2**: A candidate who loses connection during an AI interview and returns within the round's time limit continues at the question they were on — ACs: AC-8

## 8. Error handling
- **ERR-1**: All Node.js and Python services must return the standardized JSON error envelope with `INC_*` code, `httpStatus`, `retryable`, and OpenTelemetry `traceId` without leaking SQL or stack traces — ACs: AC-7

## 9. Non-functional requirements
- **NFR-1** (performance): Launch sizing of 500 interviews/month (up to 90 min/session) with Core API p95 latency <= 300 ms and zero cross-tenant leakage — ACs: AC-1, AC-7
- **NFR-2** (security/compliance): DPDP Act 2023, GDPR, SOC 2 Type II readiness, ISO 27001 controls, KMS encryption at rest in `ap-south-1`, and automatic PII log redaction — ACs: AC-1, AC-7
- **NFR-3** (observability): End-to-end ADOT OpenTelemetry tracing (`traceparent`) across UI, API Gateway, Node/Python Lambdas, PostgreSQL, SQS, and external providers — ACs: AC-7
- **NFR-4** (data location): Resumes, transcripts, recordings, whiteboard text and anything derived from them are sent to AI models only in India, unless an organization admin has explicitly allowed other regions for that organization. Failover and embedding calls never leave the allowed regions — ACs: AC-6
- **NFR-5** (recovery): Point-in-time recovery with at most 5 minutes of data loss and at most 4 hours to restore, rehearsed before launch — ACs: AC-10

## 10. Acceptance criteria

### AC-1: Strict multi-tenant isolation, OTP and DPDP consent
- Covers: REQ-1, BR-1, BR-2, BR-4, NFR-1, NFR-2
- Given two active organizations Tenant A and Tenant B in Aurora PostgreSQL with RLS enabled, and services connected as the non-owner role
- When a user authenticated to Tenant A lists jobs, candidates or RAG embeddings, or requests a Tenant B record by its id; a service connection queries with no tenant set or with `app.is_superadmin` set to true; or a candidate joins without consent
- Then lists return HTTP 200 with zero Tenant B rows, the single record returns HTTP 404, the service connection sees no tenant rows in either case, and the unconsented join is blocked with HTTP 412 `INC_ROOM_001`
- Test level: integration

### AC-2: Job JD parsing and AI question generation
- Covers: REQ-2
- Given a recruiter uploads a JD file or submits a job description in `jobs-questions-service`
- When `jd-resume-parser-worker` parses the JD and invokes `llm-router-service` via `prompt-registry-service`
- Then structured skills and >= 3 role-specific questions with sample answers are persisted in `job_round_questions` with overall rubric accuracy >= 90% on suite `innoclique-jd-questions-v1`
- Test level: eval

### AC-3: Unique candidate enforcement and overlap-safe scheduling
- Covers: REQ-3, EC-1
- Given candidate `maya@example.in` already exists in Tenant A and interviewer `Avery` has a scheduled 11:00–12:00 IST interview
- When a duplicate candidate is submitted or an overlapping 11:30–12:30 IST interview is booked for `Avery`
- Then duplicate creation returns HTTP 409 `INC_CAND_001` and overlapping booking returns HTTP 409 `INC_SCHED_001` enforced by PostgreSQL exclusion constraint
- Test level: integration

### AC-4: Unified VideoSDK room, whiteboard text saving and AI post-interview feedback
- Covers: REQ-4, BR-2, BR-3
- Given an interviewer (host) and verified candidate join a Human 1:1 VideoSDK room
- When the candidate saves whiteboard text, clicks Leave Room, and the host clicks End Interview and runs AI Auto-Draft feedback
- Then whiteboard `text_content` and PNG snapshot are stored in `whiteboard_revisions`, candidate exit does not end the host session, host exit triggers `post-interview-pipeline`, and the submitted scorecard updates `job_scoreboard_entries`
- Test level: e2e

### AC-5: Atomic Work Queue claim, multi-channel comms and bottom Activity Timeline
- Covers: REQ-5, EC-1
- Given an unclaimed scheduling-conflict task in Tenant A's Work Queue
- When two recruiters submit `POST /work-queue/:id/claim` concurrently
- Then exactly one request returns HTTP 200 (`version` incremented), the second returns HTTP 409 `INC_QUEUE_001`, an `entity_audit_logs` record is written for the bottom timeline, and an outbox notification is enqueued
- Test level: integration

### AC-6: Intelligent Layer Copilot, LLM failover and Ops Agent self-healing
- Covers: REQ-6, BR-5, NFR-4
- Given an organization that has not allowed AI processing outside India, and either the primary LLM provider returns HTTP 429 during a Copilot command or an SES email bounce event arrives
- When `llm-router-service` executes fallback and `ops-agents-service` runs `delivery_recovery`
- Then a secondary LLM in an India region fulfills the Copilot request with `model_name`, `fallback_used = true` and `trace_id` logged in `ai_provider_usage_logs`, and `delivery_recovery` sends an SMS or WhatsApp fallback, or opens exactly one `work_queue_tasks` task when no fallback exists or it fails, with an `ops_agent_runs` record either way
- Test level: eval

### AC-7: Unified error envelope, PII redaction and OpenTelemetry tracing
- Covers: ERR-1, NFR-1, NFR-2, NFR-3
- Given any Core Node.js or Python Lambda handles a failing or successful request containing candidate email and OTP
- When the request completes
- Then responses return `{ error: { code, message, httpStatus, retryable, traceId, requestId } }` on error, CloudWatch JSON logs redact `email` and `otp`, and X-Ray captures linked spans carrying `innoclique.tenant_id`
- Test level: integration

### AC-8: AI interviewer completes a screening interview
- Covers: REQ-7, BR-6, EC-2
- Given a consented candidate in an AI Voice or AI Avatar round that has 3 questions and a time limit between 10 and 90 minutes
- When the interview runs and the candidate loses connection for 60 seconds partway through
- Then the interview continues at the same question, all 3 questions are asked unless the time limit is reached first, the AI interviewer closes the session by the time limit with `ended_by_role = "ai_agent"`, the ordered transcript is stored, and the candidate's stage is unchanged until a person reviews the result
- Test level: e2e

### AC-9: Match score and interviewer availability
- Covers: REQ-3, BR-6
- Given a candidate with a parsed resume, an open job, and an interviewer with an active Monday 10:00–13:00 IST window
- When the candidate is attached to the job and a recruiter opens scheduling for that interviewer
- Then the application stores an `ai_match_score` from 0 to 100 with a non-empty `ai_match_rationale`, its stage is unchanged by the score, and scheduling shows the Monday 10:00–13:00 IST window
- Test level: integration

### AC-10: Recovery rehearsal
- Covers: NFR-5
- Given a staging database with continuous backup and a known last transaction time
- When the team restores it to the latest available point
- Then at most 5 minutes of transactions are missing and the platform serves requests within 4 hours of starting
- Test level: manual

## 11. Eval
- Suite: innoclique-jd-questions-v1, innoclique-copilot-v1, innoclique-ai-feedback-v1
- Metrics & thresholds: overall accuracy >= 90%, critical JSON schema validity >= 99%, RBAC guardrail adherence = 100%, max regression <= 2%. Each suite's latency and cost limits are set in the story that owns it.
- Size: a run counts for a gate only when the suite has at least 100 cases.

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-02: revised after critique F-1 to F-11. Added the AI interviewer (REQ-7, AC-8, S7), match score and availability (AC-9), recovery targets (NFR-5, AC-10), the data location rule (NFR-4), database roles (BR-4), one owner for bounced messages (BR-5) and decision-support limits (BR-6). Named the six roles and the candidate pass. Cross-tenant records now return 404 only. Calendar sync moved to Phase 2.
