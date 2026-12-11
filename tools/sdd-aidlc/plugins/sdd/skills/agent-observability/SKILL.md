---
name: agent-observability
description: Observability for LLM features and agents in the sdd workflow — trace structure (run → turn → model call → tool call) with OpenTelemetry GenAI conventions, what to record (model, prompt version, tokens, cache hits, cost, latency, stop reason, tool arguments/results, approvals), redaction and retention of prompts and outputs, transcript storage for replay and eval mining, metrics and alerts (cost, error/refusal rate, loop limits, tool failures), and production feedback loops. Use when building or reviewing anything that calls an LLM in production.
---

# Agent observability

You cannot debug, evaluate or control cost of an agent you cannot see. Every run must be reconstructable.

## 1. Trace structure
```
agent.run            run_id, user/tenant (hashed if needed), agent name+version, prompt version, outcome, total cost
 ├─ llm.call         model, effort, max_tokens, input/output/cache-read/cache-write tokens, stop_reason, latency, request id
 ├─ tool.call        tool name, args (redacted), status (ok/error/denied), duration, result size, approval id
 ├─ llm.call ...
 └─ ...
```
Use OpenTelemetry with the GenAI semantic conventions (`gen_ai.*` attributes) where your stack supports
them, so traces land in the same backend as service traces. Propagate the incoming request id / trace
context into the run and into tool HTTP calls. Provider SDKs may emit spans themselves — enable that
rather than wrapping twice.

## 2. Always record
- Model id, effort/thinking settings, prompt version (hash or semver of the system prompt + tool set).
- Token usage incl. cache read/write, computed cost (pricing table in config, versioned).
- Stop reason per call; refusals and truncations as distinct statuses.
- Tool calls with argument summaries, status, latency; approval requests and decisions (who, when).
- Turn count, budget consumption, limit hits.
- Errors with the app's error code (`LLM_UNAVAILABLE`, `TOOL_FAILED`, `TURN_LIMIT`).

## 3. Prompts and outputs — store safely
- Full transcripts are the most valuable debugging and eval data and the most sensitive. Store them in a
  dedicated store (not general logs) with access control, encryption, tenant partitioning and a retention
  period agreed in the spec.
- Redact before storing: secrets/tokens (pattern + known-secret matching), and PII the policy names.
- Logs carry ids and summaries, not full prompts. Never log API keys or auth headers.
- Users' deletion requests must reach transcripts and memory.

## 4. Metrics and alerts
| Metric | Alert when |
|---|---|
| cost per run / per tenant / per day | above budget or 3× rolling baseline |
| success/outcome rate (from user feedback or automatic checks) | drops below the eval baseline band |
| refusal rate, truncation (max_tokens) rate | sudden rise (prompt/model change, abuse) |
| tool error rate per tool | above threshold — usually a broken dependency |
| turn-limit / budget-limit hits | rising — agent is looping or tasks grew |
| latency p50/p95 per run and per model call | over SLO |
| cache read ratio | drops — something invalidated the prompt prefix |
| provider 429/5xx | sustained — capacity or outage |
Dashboards per agent version so a release's effect is visible.

## 5. Replay and eval mining
- A stored run can be replayed with fakes for tools (deterministic harness) to reproduce bugs.
- Production failures, user thumbs-down, escalations and limit hits are sampled (with privacy rules) into
  candidate eval cases; a human labels them and adds them to the golden set (`eval-design` §7).
- Version everything that changes behaviour (prompt, tools, model, retrieval index) and record versions on
  the run so a metric change can be attributed.

## 6. Feedback
Capture explicit (thumbs, corrections) and implicit (retry, abandon, human takeover) signals linked to
run_id. Review a weekly sample of transcripts — numbers alone hide new failure types.

## 7. Tests (tag `ITEM.AC-n`)
- A run produces one root span with the expected child spans and attributes (in-memory exporter).
- Secrets and listed PII never appear in exported spans/logs (feed a known fake secret, assert absent).
- Cost computed from usage matches the pricing table for a recorded response.
- Limit hits and refusals produce the distinct statuses and metrics.

## Review checklist
- [ ] Trace hierarchy run → llm.call / tool.call with ids propagated.
- [ ] Model, prompt version, tokens incl. cache, cost, stop reason, approvals recorded.
- [ ] Transcripts in an access-controlled store with redaction and retention.
- [ ] Alerts on cost, refusal/truncation, tool errors, limit hits, latency, cache ratio.
- [ ] Failures flow into eval candidates.
