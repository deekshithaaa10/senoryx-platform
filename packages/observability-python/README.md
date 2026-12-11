# packages/observability-python
Shared Python 3.12 observability & error-handling package for the Intelligent Layer & Python workers:
- `tracer.py` — OpenTelemetry + AWS Powertools Tracer with `gen_ai.*` and `innoclique.*` span attributes.
- `logger.py` — Structured JSON logger with automatic DPDP PII scrubber and `trace_id` correlation.
- `errors.py` — `AppError` exception class synced with `packages/shared-contracts/error-codes.json` + Lambda exception decorator.
