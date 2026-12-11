# reporting-analytics-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `GET /jobs/:id/scoreboard, PUT /jobs/:id/scoreboard-config, POST /interviews/:id/scorecard, GET /reports/hiring-funnel, GET /reports/usage-inr, POST /reports/export`
- **Owned Tables:** `scorecards, scorecard_criteria_ratings, ai_interview_reports, job_scoreboard_configs, job_scoreboard_entries, saved_reports`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
