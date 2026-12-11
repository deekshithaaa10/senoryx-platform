# work-queue-ops-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `GET /work-queue, POST /work-queue/:id/claim, POST /work-queue/:id/release, POST /work-queue/:id/handoff, POST /work-queue/:id/complete, GET/POST /availability, GET /timeline/:entityType/:entityId`
- **Owned Tables:** `work_queue_tasks, work_queue_events, availability_windows, calendar_connections, entity_audit_logs`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
