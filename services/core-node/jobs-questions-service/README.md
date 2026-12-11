# jobs-questions-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `GET/POST/PATCH /jobs, POST /jobs/:id/jd-upload-url, GET/POST /jobs/:id/rounds, GET/POST /question-bank, POST /jobs/:id/rounds/:rid/questions`
- **Owned Tables:** `jobs, job_documents, job_rounds, job_labels, question_bank, job_round_questions`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
