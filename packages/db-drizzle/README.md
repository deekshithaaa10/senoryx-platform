# packages/db-drizzle
Shared Drizzle ORM schema and PostgreSQL connection helper for Node.js Lambdas:
- `schema/` — Drizzle table definitions matching `db/migrations/001_initial_schema.sql` & `002_intelligent_layer.sql`.
- `tenant-client.ts` — Mandatory `withTenant(tenantId, fn)` wrapper that runs `SET LOCAL app.tenant_id = $1` inside each transaction so PostgreSQL Row-Level Security enforces tenant isolation.
