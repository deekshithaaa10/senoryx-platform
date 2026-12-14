---
name: data-migrations
description: Database schema and data migration guide for the sdd workflow — relational (Flyway, Liquibase, Alembic, Prisma, Knex/Drizzle/TypeORM) and MongoDB (migrate-mongo / scripted) — versioned forward-only migrations, expand/contract for zero-downtime, safe DDL on large Postgres/MySQL tables, backfills in batches, index creation without locks, constraints, naming, reversibility and rollback plans, and how to test migrations against a real engine, AC-tagged. Use whenever a plan adds or changes a table, column, index, constraint, collection or stored data.
---

# Data migrations

Find the project's tool (`db/migration/V*.sql`, `src/main/resources/db/changelog`, `alembic/versions`,
`prisma/migrations`, `migrations/`, `migrate-mongo-config.js`) and follow its naming and folder. Never
change schema any other way (no ORM auto-DDL outside tests). Project conventions win (see `dev-stacks`).

## Rules
1. **Forward-only and immutable.** Never edit a migration that has run in any shared environment — add a new one.
   Checksums (Flyway/Liquibase) will fail otherwise, and environments will drift.
2. **One concern per migration**, named for what it does: `V20261127_1030__add_invoice_due_date.sql`,
   Alembic `rev_id` + slug. Timestamp versions avoid collisions between parallel branches.
3. **Zero-downtime by default** — the old app version must keep working against the new schema
   while the deploy rolls (see expand/contract).
4. **Schema and code ship in a safe order**: expand migration → code that writes both / reads new →
   backfill → code that reads only new → contract migration (next release).
5. **Every migration is tested** against the same engine and major version as production.

## Expand / contract recipes
| Change | Safe sequence |
|---|---|
| Add column | add NULLable (or with a constant default — instant on PG 11+/MySQL 8 instant DDL) → code writes it → backfill → `SET NOT NULL` (PG: add `CHECK (col IS NOT NULL) NOT VALID`, `VALIDATE`, then set not null) |
| Rename column | add new → dual-write → backfill → read new → stop writing old → drop old (later release). Never `RENAME` in one step under a running app |
| Change type | new column of new type + same steps as rename |
| Drop column | stop reading/writing in code first (release N) → drop (release N+1); with JPA/Hibernate also remove the mapping first |
| Add NOT NULL FK | add column nullable → backfill → `ADD CONSTRAINT ... NOT VALID` → `VALIDATE CONSTRAINT` |
| Split / merge tables | new table → dual-write → backfill → switch reads → retire old |

## Locking hazards (Postgres; MySQL similar via online DDL)
- `CREATE INDEX CONCURRENTLY` / `DROP INDEX CONCURRENTLY` on any table with traffic — and it cannot run
  inside a transaction (Flyway: separate migration with `executeInTransaction=false`; Alembic:
  `with op.get_context().autocommit_block():`; Liquibase: `runInTransaction="false"`).
- Set `lock_timeout` (e.g. `SET lock_timeout = '5s'`) at the top of DDL migrations so a blocked ALTER fails
  fast instead of queueing every query behind it.
- Avoid table rewrites on big tables: changing column type, adding a volatile default, `CLUSTER`, `VACUUM FULL`.
- Unique constraint on a live table: build the unique index concurrently, then `ADD CONSTRAINT ... USING INDEX`.

## Backfills
- Not inside the schema migration for large tables. Run as a separate, idempotent, resumable job or
  repeatable migration: batches of 1–10k rows by primary key range, commit per batch, short sleep, log progress.
```sql
UPDATE invoice SET due_date = created_at + interval '30 days'
WHERE id IN (SELECT id FROM invoice WHERE due_date IS NULL ORDER BY id LIMIT 5000);
-- repeat until 0 rows
```
- Data fixes are migrations too (reviewed, versioned) — never hand-run SQL in an environment.

## Constraints and naming
Put invariants in the database: `NOT NULL`, `CHECK`, `UNIQUE (tenant_id, number)`, foreign keys with an
explicit `ON DELETE`. Index every FK column used in joins and every column in common `WHERE`/`ORDER BY`
(composite in query order). Names: `pk_invoice`, `fk_invoice_customer`, `uq_invoice_tenant_number`,
`ix_invoice_tenant_created_at`, `ck_invoice_amount_positive` — explicit, so later migrations can drop them.
Tenant-scoped data: `tenant_id` first in composite keys/indexes; consider row-level security if the project uses it.

## MongoDB
- Migrations as versioned scripts (migrate-mongo or the project's runner) with `up` and, where possible, `down`.
- Indexes: create explicitly in migrations (`createIndex({ tenantId: 1, number: 1 }, { unique: true, name: "uq_tenant_number" })`);
  never rely on driver `autoIndex` in production. Large collections: build during low traffic; check
  `currentOp` progress.
- Schema changes are lazy by nature: readers must accept old and new shapes until the backfill finishes
  (`schemaVersion` field per document helps). Backfill with `bulkWrite` in batches, filtered on
  `schemaVersion < N` so it is resumable.
- Add `$jsonSchema` validators with `validationLevel: "moderate"` first, `strict` after backfill.

## Reversibility and rollback
Every migration states its rollback in the PR/plan: a `down`/undo migration, or "forward fix only" with
the reason (e.g. data dropped). Destructive steps (drop column/table, delete data) need a backup/snapshot
note and are deployed only in the contract phase. Rolling back app code must work against the new schema —
that is what expand/contract guarantees.

## Testing (tag `ITEM.AC-n`)
- Run all migrations from empty on the real engine (Testcontainers) in CI — this is the basic
  "migrations apply" test; ORM validate mode (`ddl-auto=validate`, Alembic `check`/autogenerate diff) proves
  models match.
- For a data migration/backfill: seed rows in the OLD shape at the previous version (Flyway `target`,
  `alembic upgrade <prev>`), run the new migration, assert the new shape and that untouched rows are unchanged.
- Test the constraint itself: insert a violating row → expect the DB error your code maps (e.g. 409).
```python
def test_due_date_backfill(db_at_prev_version):
    """S7.AC-4: existing invoices get due_date = created_at + 30 days; invoices with a due_date keep it"""
```

## Review checklist
- [ ] New file, not an edit to an applied one; name/version follows the project scheme.
- [ ] Safe under a running old version (expand only, or contract after code stopped using it).
- [ ] No long locks: concurrent index, `lock_timeout`, no rewrite of big tables, backfill batched outside.
- [ ] Constraints/indexes named; FK columns indexed; tenant id leading where relevant.
- [ ] Rollback stated; destructive steps isolated in a contract migration.
- [ ] Migration tests run on the production engine version.
