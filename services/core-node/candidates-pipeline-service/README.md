# candidates-pipeline-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `GET/POST/PATCH /candidates, POST /candidates/merge, POST /candidates/import-csv, GET/POST/PATCH /applications`
- **Owned Tables:** `candidates, candidate_documents, candidate_merge_logs, candidate_import_batches, applications`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
