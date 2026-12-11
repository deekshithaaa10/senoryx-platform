# prompt-registry-service
- **Runtime:** Python 3.12 (ARM64 Lambda, AWS Lambda Powertools + Pydantic)
- **Purpose:** DB-backed versioned prompt template manager with Jinja/Handlebars variable rendering, JSON schema validation, tenant overrides, and rollback.
- **Owned / Primary Tables:** `prompt_templates`
- **Observability:** Use `packages/observability-python` for `gen_ai.*` and `innoclique.agent_name` OTel spans + PII-redacted JSON logging.
