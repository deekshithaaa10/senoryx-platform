# packages/observability-node
Shared Node.js 22 observability & error-handling wrapper for all core Lambdas:
- `tracer.ts` — ADOT OpenTelemetry span helper (`withSpan`, custom `innoclique.*` attributes).
- `logger.ts` — `pino` + `@aws-lambda-powertools/logger` JSON logger with automatic DPDP PII redaction and `trace_id`/`span_id` injection.
- `errors.ts` — `AppError` class backed by `packages/shared-contracts/error-codes.json` + Middy error middleware mapping Zod & PostgreSQL (`23505`, `23P01`, `40001`) errors.
