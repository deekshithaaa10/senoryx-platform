# Innoclique — Technical Architecture & Developer Setup Guide

**Target Cloud:** AWS Serverless (`ap-south-1`, Mumbai)  
**Infrastructure as Code:** AWS CDK (TypeScript — open-source, zero tool license fee)  
**Core Backend:** Node.js 22 (TypeScript, ARM64 Lambdas) + Drizzle ORM  
**Intelligent Layer:** Python 3.12 (ARM64 Lambdas, AWS Lambda Powertools + Pydantic)  
**Database:** Amazon Aurora PostgreSQL Serverless v2 (PostgreSQL 16+, `pgvector`, Row-Level Security)  
**Frontend:** Next.js 15 (App Router, TypeScript, Tailwind CSS, VideoSDK React SDK)  
**Compliance:** India DPDP Act 2023, GDPR, SOC 2 Type II readiness, ISO/IEC 27001

---

## 1. System Architecture Overview

```mermaid
flowchart LR
  UI["Next.js 15 UI (Amplify / CloudFront)"] -->|W3C traceparent + Cognito JWT| APIGW["API Gateway HTTP API v2"]
  APIGW --> CORE["Core Layer · 8 Node.js 22 Lambdas + Drizzle"]
  APIGW --> AI["Intelligent Layer · 4 Python 3.12 Lambdas"]
  CORE --> DB[("Aurora PostgreSQL Serverless v2 (71 Tables + pgvector + RLS)")]
  AI --> DB
  CORE -->|Transactional Outbox| SQS["SQS Queues + DLQs & EventBridge"]
  SQS --> WORKERS["7 Background Workers & Step Functions"]
  WORKERS --> DB
  AI --> ROUTER["LLM Router (Gemini / OpenAI / Claude / Bedrock)"]
  CORE --> MEDIA["VideoSDK & S3 KMS"]
  CORE -.->|ADOT OTel Layer| XRAY["AWS X-Ray / OTLP + CloudWatch JSON Logs"]
  AI -.->|ADOT OTel Layer| XRAY
  WORKERS -.->|ADOT OTel Layer| XRAY
```

### Low-Cost AWS Serverless Guardrails
* **ARM64 (Graviton2)** for every Node.js and Python Lambda (~20% lower compute cost, faster cold starts).
* **API Gateway HTTP API v2** (~70% cheaper than REST API v1) with a single **Amazon Cognito User Pool** passing `tenant_id` and `role` claims.
* **Aurora PostgreSQL Serverless v2** (`0.5 ACU` floor; auto-pause enabled in dev/staging).
* **Amazon SES** (`ap-south-1`) for email/OTP and **Twilio** for India SMS/WhatsApp.
* **S3 KMS Lifecycle Policies** aligned with `tenant_settings.retention_days` and **CloudWatch Log Retention** capped at 14 days (dev) / 30 days (prod).

---

## 2. Microservices, Intelligent Layer & Workers Matrix

### A. Core Transactional & Reporting Services (`services/core-node/`, Node.js 22 + Drizzle)
1. **`identity-tenant-service`** — Cognito JWT authorizer, tenant RLS injection, RBAC, Email OTP, immutable DPDP/GDPR consent ledger, Activity History and timelines.
2. **`jobs-questions-service`** — Jobs, JD S3 pre-signed uploads, ordered round plans, Standard/Technical question bank, round snapshots.
3. **`candidates-pipeline-service`** — Unique tenant-scoped candidates (email/phone/ATS ref), deduplication/merge, CSV upload trigger, applications.
4. **`interviews-room-service`** — Overlap-safe scheduling (`EXCLUDE USING gist`), interviewer availability, post-interview scorecards, Cronofy calendar sync (Phase 2), VideoSDK room/token issuance, host vs. candidate permissions (`can_end_for_all`), anti-spoof webhooks, whiteboard text/vector/PNG saving, `★ Bookmarks`.
5. **`work-queue-ops-service`** — Atomic single-claim/release/handoff Work Queue (`version` optimistic lock).
6. **`reporting-analytics-service`** — Per-job weighted Scoreboards/Leaderboards, hiring funnels, interviewer SLAs, tenant usage/INR cost reports, scheduled CSV/PDF exports.
7. **`ats-billing-service`** — Phase 1 standardized ATS REST API + signed webhooks; Phase 3 Expert KYC/payouts & Razorpay INR billing.
8. **`notification-service`** — Unified multi-channel dispatcher (AWS SES Email/OTP, Twilio SMS/WhatsApp, In-App Alerts), bounce/complaint hooks, and delivery logs.

### B. Independent Intelligent Layer (`services/intelligent-python/`, Python 3.12)
9. **`llm-router-service`** — Multi-LLM gateway supporting **Gemini, OpenAI GPT, Claude, and AWS Bedrock** with cost-tier routing (`fast_low_cost` vs. `standard` vs. `frontier`), automatic failover + circuit breakers (`llm_routing_policies`), and token/INR metering (`ai_provider_usage_logs`).
10. **`prompt-registry-service`** — DB-backed, versioned prompt templates (`prompt_templates`) with variable substitution, JSON output schemas, canary rollout %, tenant overrides, and instant rollback without redeploying Lambdas.
11. **`copilot-agent-service`** — Voice & Chat Action Copilot executing RBAC-checked tool calls against Core APIs, tenant-scoped **`pgvector` RAG** (`document_embeddings`), **Skills Ontology** matching (`skills_taxonomy`), and post-interview feedback auto-drafting.
12. **`ops-agents-service`** — Policy-gated autonomous agents (`ops_agent_runs`):
    * **Delivery Recovery Agent:** Detects SES bounces/Twilio failures → triggers fallback channel or opens a Work Queue task.
    * **Scheduling & SLA Agent:** Detects conflicts, unaccepted expert invites, or overdue scorecards → nudges or proposes alternate slots.
    * **Pipeline Watchdog Agent:** Monitors `job_dead_letters` & stuck VideoSDK media → safely retries with backoff.
    * **Compliance & Integrity Agent:** Audits missing DPDP consent, anti-spoof anomalies, and retention sweeps.

### C. Background Workers (`workers/`, SQS + EventBridge + Step Functions)
1. `outbox-relay-worker` (Node.js) — Publishes `outbox_events` to SQS/EventBridge with W3C `traceparent`.
2. `jd-resume-parser-worker` (Python) — Parses PDF/DOCX files from S3, maps skills, generates AI questions, indexes `pgvector`.
3. `csv-bulk-import-worker` (Node.js) — Streams CSVs from S3, deduplicates candidates, logs per-row outcomes.
4. `post-interview-pipeline` (Step Functions) — Recording ingest → Transcript segmentation + `pgvector` index → AI report via `llm-router` → Scoreboard refresh → ATS webhook.
5. `reminder-scheduler-worker` (Node.js) — 1-hour interview reminders & overdue feedback Work Queue tasks.
6. `ats-webhook-delivery-worker` (Node.js) — HMAC-SHA256 signed webhook delivery with exponential backoff & DLQ.
7. `dpdp-retention-sweep-worker` (Node.js) — Daily 02:00 IST purge of expired S3 media and DPDP erasure anonymization.

---

## 3. OpenTelemetry (OTel), Structured Logging & Custom Error Codes

### Distributed Tracing (ADOT Lambda Layer → AWS X-Ray / OTLP)
* **Propagation:** Next.js UI attaches W3C `traceparent` → API Gateway → Node.js Lambda → PostgreSQL spans → `outbox_events` / SQS message attributes → Python AI Lambda → external providers.
* **Mandatory Span Attributes:** `innoclique.tenant_id`, `innoclique.user_id`, `innoclique.actor_role`, `innoclique.source`, `innoclique.interview_id`, `innoclique.error_code`, `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `innoclique.llm.fallback_used`, `innoclique.agent_name`.

### Structured JSON Logging & DPDP PII Redaction
* **Node.js:** `pino` + `@aws-lambda-powertools/logger` (`packages/observability-node`).
* **Python:** `aws-lambda-powertools` Logger (`packages/observability-python`).
* **Redacted Keys (Never Logged Raw):** `email`, `phone`, `phone_e164`, `otp`, `code_hash`, `pan`, `aadhaar`, `bank_account`, `authorization`, `x-api-key`, `signing_secret`.

### Standard Error Envelope & Custom Error Code Registry
All services share `packages/shared-contracts/error-codes.json` (`INC_AUTH_*`, `INC_TENANT_*`, `INC_JOB_*`, `INC_CAND_*`, `INC_SCHED_*`, `INC_ROOM_*`, `INC_QUEUE_*`, `INC_AI_*`, `INC_COMMS_*`, `INC_SYS_*`). Central exception middleware catches `AppError`, Zod/Pydantic validation errors, and PostgreSQL errors (`23505` → `INC_CAND_001`, `23P01` → `INC_SCHED_001`), records the exception on the active OTel span, and returns:

```json
{
  "error": {
    "code": "INC_SCHED_001",
    "message": "Interviewer already has an overlapping interview slot.",
    "httpStatus": 409,
    "retryable": false,
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
    "requestId": "req_01J9X..."
  }
}
```

---

## 4. Who Owns What

Four developers work in parallel. Owners, tables, stand-ins and rules are in `docs/team.md`.
