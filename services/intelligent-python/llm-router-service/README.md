# llm-router-service
- **Runtime:** Python 3.12 (ARM64 Lambda, AWS Lambda Powertools + Pydantic)
- **Purpose:** Multi-LLM Gateway (Gemini / OpenAI / Claude / Bedrock) with cost-tier routing, automatic failover, circuit breakers, and token/INR metering.
- **Owned / Primary Tables:** `llm_routing_policies, ai_provider_usage_logs`
- **Observability:** Use `packages/observability-python` for `gen_ai.*` and `innoclique.agent_name` OTel spans + PII-redacted JSON logging.
