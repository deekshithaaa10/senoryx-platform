# copilot-agent-service
- **Runtime:** Python 3.12 (ARM64 Lambda, AWS Lambda Powertools + Pydantic)
- **Purpose:** Voice & Chat Action Copilot, tenant-scoped pgvector RAG search, Skills Ontology matching, post-interview feedback auto-draft, and RBAC-gated tool calling.
- **Owned / Primary Tables:** `copilot_sessions, copilot_actions, skills_taxonomy, skill_aliases, entity_skill_links, document_embeddings`
- **Observability:** Use `packages/observability-python` for `gen_ai.*` and `innoclique.agent_name` OTel spans + PII-redacted JSON logging.
