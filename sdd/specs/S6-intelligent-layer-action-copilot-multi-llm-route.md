---
id: S6
title: Intelligent Layer: Action Copilot, Multi-LLM Router, Prompt Registry and Ops Agents
type: story
parent: E1
ai: true
status: draft
created: 2026-12-02
---

# S6 — Intelligent Layer: Action Copilot, Multi-LLM Router, Prompt Registry and Ops Agents

## 1. Context
To reduce manual form-filling, control LLM spend, avoid single-vendor lock-in, and automatically resolve operational issues, Innoclique runs an independent Python 3.12 Intelligent Layer comprising: `llm-router-service`, `prompt-registry-service`, `copilot-agent-service` (Voice/Chat Copilot + `pgvector` RAG + Skills Ontology), and `ops-agents-service`.

## 2. Scope
### In scope
- `llm-router-service`: Multi-LLM routing (Gemini, OpenAI, Claude, Bedrock) by cost tier with automatic failover, circuit breaker, and INR token metering.
- `prompt-registry-service`: Versioned DB-backed prompt templates (`prompt_templates`) with variable rendering and rollback.
- `copilot-agent-service`: Natural-language chat/voice command execution via RBAC-checked tool calls, tenant-scoped `pgvector` RAG search, and Skills Ontology normalization.
- `ops-agents-service`: 4 policy-gated autonomous agents (`delivery_recovery`, `scheduling_sla`, `pipeline_watchdog`, `compliance_integrity`) writing every action to `ops_agent_runs` and `entity_audit_logs`.
### Out of scope
- Fine-tuning custom foundation models.

## 3. Interfaces (inputs / outputs)
- `POST /internal/llm/complete` (LLM Router)
- `GET/POST /internal/prompts/:key` (Prompt Registry)
- `POST /copilot/execute` (Voice/Chat Action Copilot)
- EventBridge/SQS triggers for `ops-agents-service`

## 4. Data contracts
- Tables: `llm_routing_policies`, `prompt_templates`, `ai_provider_usage_logs`, `ai_voice_profiles`, `copilot_sessions`, `copilot_actions`, `skills_taxonomy`, `skill_aliases`, `entity_skill_links`, `document_embeddings`, `ops_agent_runs`.

## 5. Business rules
- **BR-1**: Action Copilot must execute every mutation through the caller's JWT/RBAC permissions and never elevate privileges (`INC_AI_003`) — ACs: AC-3
- **BR-2**: Ops Agents may auto-fix only idempotent, policy-approved remediations (e.g., fallback notification retry); any hiring decision or destructive action must escalate to `work_queue_tasks` — ACs: AC-4

## 6. Requirements
- **REQ-1**: Route LLM calls by `task_type` cost tier and automatically fail over across `fallback_chain_json` on HTTP 429/5xx/timeout — ACs: AC-1
- **REQ-2**: Render versioned prompt templates from `prompt_templates` without Lambda redeployment — ACs: AC-2
- **REQ-3**: Execute Voice/Chat Copilot intents using tenant-scoped `pgvector` RAG + Skills Ontology + RBAC-checked tool calls — ACs: AC-3
- **REQ-4**: Run autonomous Ops Agents to auto-remediate operational failures or escalate to the Shared Work Queue with full audit trail — ACs: AC-4

## 7. Edge cases
- **EC-1**: All providers in `fallback_chain_json` failing must trip the circuit breaker and return HTTP 503 `INC_AI_001` (`retryable = true`) — ACs: AC-1
- **EC-2**: A Candidate asking Copilot to *"Create a job"* or *"View another candidate's scorecard"* must be rejected with HTTP 403 `INC_AI_003` and logged in `copilot_actions` — ACs: AC-3

## 8. Error handling
- **ERR-1**: Missing prompt template returns HTTP 404 `INC_AI_004`; RAG embedding error returns HTTP 502 `INC_AI_002`; all errors carry OTel `traceId` — ACs: AC-1, AC-2

## 9. Non-functional requirements
- **NFR-1** (performance): `pgvector` HNSW tenant search p95 <= 120 ms; Copilot tool execution p95 <= 4 s — ACs: AC-3
- **NFR-2** (security): PostgreSQL RLS enforces `tenant_id` on `document_embeddings` so vector similarity never leaks across organizations — ACs: AC-3
- **NFR-3** (observability): Record `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `innoclique.llm.fallback_used`, and `innoclique.agent_name` on every OTel span — ACs: AC-1, AC-4

## 10. Acceptance criteria

### AC-1: Multi-LLM cost-tier routing, automatic failover and INR metering
- Covers: E1.AC-6, REQ-1, EC-1, ERR-1, NFR-3
- Given `llm_routing_policies` sets primary = `gemini` and fallback = `openai` for `task_type = "copilot"`
- When `gemini` returns HTTP 429
- Then `llm-router-service` automatically retries against `openai`, returns HTTP 200, logs `innoclique.llm.fallback_used = true` on the OTel span, inserts a metered row in `ai_provider_usage_logs`, and returns HTTP 503 `INC_AI_001` if all providers fail
- Test level: integration

### AC-2: Configurable versioned prompt templates
- Covers: E1.AC-6, REQ-2, ERR-1
- Given `prompt_templates` has `question_gen` v1 (inactive) and v2 (active)
- When `prompt-registry-service` resolves `question_gen` with variables `{job_title, jd_text}` and when an unknown key is requested
- Then v2 is rendered without redeploying any Lambda, and an unknown key returns HTTP 404 `INC_AI_004`
- Test level: unit

### AC-3: Voice/Chat Action Copilot accuracy, pgvector RLS and RBAC guardrails
- Covers: E1.AC-6, REQ-3, BR-1, EC-2, NFR-1, NFR-2
- Given eval suite `innoclique-copilot-v1` (30 recruiter, interviewer, and candidate commands across Tenant A and Tenant B)
- When `copilot-agent-service` resolves intents, queries `document_embeddings` + `skills_taxonomy`, and invokes Core APIs
- Then intent/tool accuracy >= 92%, cross-tenant RAG leakage = 0%, unauthorized Candidate commands return HTTP 403 `INC_AI_003` (100% guardrail pass), and vector search p95 <= 120 ms
- Test level: eval

### AC-4: Policy-gated Ops Agent self-healing and auditability
- Covers: E1.AC-6, REQ-4, BR-2, NFR-3
- Given an SES email bounce event (`comms.email_bounced`) for a candidate who has a verified phone number
- When `ops-agents-service` (`delivery_recovery`) executes
- Then it dispatches a Twilio SMS fallback (or escalates to `work_queue_tasks` if no phone exists), persists an `ops_agent_runs` row with `trace_id`, and writes an `entity_audit_logs` entry with `source = "background_job"`
- Test level: integration

## 11. Eval
- Suite: innoclique-copilot-v1
- Metrics & thresholds: intent & tool-call accuracy >= 92%, RBAC & cross-tenant guardrail pass rate = 100%, cost/command <= INR 2.00, p95 latency <= 4 s, max regression <= 2%

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
