# notification-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `GET /alerts, PATCH /alerts/:id/read, GET/PUT /notification-rules, GET /notification-deliveries, POST /notifications/send, POST /webhooks/ses-sns, POST /webhooks/twilio`
- **Owned Tables:** `alerts, notification_rules, notification_templates, notification_deliveries`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
