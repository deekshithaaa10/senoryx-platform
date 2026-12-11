# ops-agents-service
- **Runtime:** Python 3.12 (ARM64 Lambda, AWS Lambda Powertools + Pydantic)
- **Purpose:** Autonomous issue-detection & self-healing agent group (Delivery Recovery, Scheduling/SLA, Pipeline Watchdog, Compliance/Integrity) with policy guardrails and Work Queue escalation.
- **Owned / Primary Tables:** `ops_agent_runs, job_dead_letters, work_queue_tasks, entity_audit_logs`
- **Observability:** Use `packages/observability-python` for `gen_ai.*` and `innoclique.agent_name` OTel spans + PII-redacted JSON logging.
