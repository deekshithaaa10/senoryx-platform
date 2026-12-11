# Innoclique — AI-Enabled Multi-Tenant Interview Platform (Starter Monorepo)

**Cloud:** AWS Serverless (`ap-south-1`, Mumbai) · **IaC:** AWS CDK (TypeScript)  
**Core APIs:** Node.js 22 (TypeScript, ARM64) + Drizzle ORM  
**Intelligent Layer:** Python 3.12 (ARM64, AWS Powertools + Pydantic)  
**Database:** Amazon Aurora PostgreSQL Serverless v2 (`pgvector` + Row-Level Security)  
**Frontend:** Next.js 15 (App Router, TypeScript, Tailwind CSS, VideoSDK React SDK)

## Repository Layout
- `apps/web/` — Next.js 15 UI shell (6 roles, Google Meet–style VideoSDK room, Voice/Chat Copilot, Bottom Timelines)
- `services/core-node/` — 8 independently deployable Node.js + Drizzle microservices
- `services/intelligent-python/` — 4 independent Python AI/Agent services (LLM Router, Prompt Registry, Copilot, Ops Agents)
- `workers/` — 7 async SQS / EventBridge / Step Functions background workers
- `packages/shared-contracts/` — Frozen custom error codes (`INC_*`), event schemas, and OpenTelemetry span conventions
- `packages/observability-node/` & `packages/observability-python/` — Shared ADOT OTel, PII-scrubbing JSON loggers, and exception middleware
- `packages/db-drizzle/` — Shared Drizzle ORM schema & `withTenant(tenantId, fn)` RLS helper
- `db/migrations/` — `001_initial_schema.sql` (67 tables) + `002_intelligent_layer.sql` (4 tables)
- `infra/cdk/` — 6 modular AWS CDK stacks

## Who owns what
Four developers work in parallel, each on their own modules. See `docs/team.md`. It replaces the three lanes from the starter.

## Golden Rules for All Developers
1. **Never bypass `withTenant()`** — every DB query must execute inside a tenant-scoped transaction (`select set_config('app.tenant_id', $1, true)`, because `SET LOCAL` does not accept a parameter).
2. **Never throw raw errors** — always throw `AppError('INC_...')` from `packages/shared-contracts/error-codes.json`.
3. **Never call SES/Twilio/ATS webhooks synchronously** — write to `outbox_events` in the same DB transaction.
4. **Never hardcode LLM prompts or provider SDK calls** — always route through `llm-router-service` and `prompt-registry-service`.
5. **Every mutation writes to `entity_audit_logs`** so bottom Activity Timelines stay 100% accurate.
