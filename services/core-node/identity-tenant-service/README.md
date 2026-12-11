# identity-tenant-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `POST /auth/otp/send, POST /auth/otp/verify, POST /consent, GET/POST /organizations, GET/POST /memberships`
- **Owned Tables:** `organizations, tenant_settings, users, organization_memberships, otp_verifications, consent_records`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
