# ats-billing-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `POST /ats/v1/candidates, POST /ats/v1/interviews/schedule, GET/POST /ats/webhooks, GET/POST /experts/onboarding, GET/POST /billing/plans, POST /webhooks/razorpay`
- **Owned Tables:** `ats_api_keys, ats_webhooks, ats_webhook_deliveries, expert_profiles, expert_kyc_documents, expert_payouts, plans, subscriptions, credit_ledger, coupons, invoices_inr`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
