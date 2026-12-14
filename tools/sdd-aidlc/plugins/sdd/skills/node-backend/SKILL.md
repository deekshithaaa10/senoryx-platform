---
name: node-backend
description: Node.js (20/22/24 LTS) + TypeScript backend guide for the sdd workflow — Express, Fastify or NestJS; strict TS config, schema validation at the edge (zod/TypeBox/class-validator), one error middleware and error contract, async error handling, layered routes/services/repositories, typed config with fail-fast, Postgres/Mongo access without N+1 or injection, graceful shutdown, pino logging, outbound fetch with timeouts, and testing with Vitest/Jest + supertest + Testcontainers, AC-tagged. Use when planning, testing, building or reviewing Node server code.
---

# Node.js + TypeScript backend

Read `package.json` (framework + versions, `"type": "module"`?), `tsconfig.json` and the lockfile
(npm/pnpm/yarn — use the one present, never mix). Project conventions win (see `dev-stacks`).

## Baseline
- TypeScript `strict: true`, `noUncheckedIndexedAccess: true`; no `any` in new code (use `unknown` + narrow).
- ESM for new projects. Recent Node versions can strip TS types natively and `tsx` works in dev, but
  type-check and build with `tsc` for CI and production. Target the Node LTS the project's `engines`/Dockerfile names.
- Lint: ESLint with `@typescript-eslint` + `no-floating-promises` + `no-misused-promises`. Format: the
  project's Prettier/Biome config.

## Layout
```
src/
  app.ts            builds the app (no listen) — tests import this
  server.ts         listen + graceful shutdown
  config.ts         typed config, validated at start
  modules/invoice/
    invoice.routes.ts       HTTP: parse → call service → map result
    invoice.schema.ts       request/response schemas (single source for types)
    invoice.service.ts      use cases, transactions
    invoice.repository.ts   DB access only
  shared/errors.ts  AppError + error middleware
```
NestJS: same split as module/controller/service/repository; DTOs with class-validator + global
`ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`.

## Config — typed, fail fast
```ts
import { z } from "zod";
const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().url(),
  LEDGER_URL: z.string().url(),
  LEDGER_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
});
export const config = Env.parse(process.env);   // throws at start-up with every missing key
```
Read `process.env` only here. Secrets come from env/secret store, never committed `.env` files.

## Validation and handlers (Express 5 shown; Express 4 needs an async wrapper)
```ts
const CreateInvoice = z.object({
  number: z.string().min(1).max(40),
  amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),     // money as string/decimal, never float math
  currency: z.string().length(3),
}).strict();                                                // reject unknown fields
export type CreateInvoice = z.infer<typeof CreateInvoice>;

router.post("/api/v1/invoices", async (req, res) => {
  const input = CreateInvoice.parse(req.body);              // ZodError → 400 in the error middleware
  const created = await invoiceService.create(req.auth.tenantId, input);
  res.status(201).location(`/api/v1/invoices/${created.id}`).json(created);
});
```
Express 4: rejected promises in handlers are NOT caught — wrap (`asyncHandler`) or upgrade. Fastify:
use route `schema` (TypeBox/zod type provider) so validation and serialization are compiled; set
`additionalProperties: false`. Limit body size (`express.json({ limit: "100kb" })`).

## One error contract
```ts
export class AppError extends Error {
  constructor(readonly code: string, readonly status: number, message: string,
              readonly details?: unknown) { super(message); }
}
export const errorMiddleware: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError)
    return res.status(400).json({ code: "VALIDATION_FAILED", message: "Invalid request",
      details: err.issues.map(i => ({ field: i.path.join("."), message: i.message })), requestId: req.id });
  if (err instanceof AppError)
    return res.status(err.status).json({ code: err.code, message: err.message, details: err.details, requestId: req.id });
  req.log.error({ err }, "unhandled error");                 // the one log for this failure
  res.status(500).json({ code: "INTERNAL_ERROR", message: "Internal error", requestId: req.id });
};
```
Services throw `AppError` (or domain errors mapped here). Never send `err.message`/stack of unknown errors.

## Data access
- Parameterised queries only (`pg` `$1`, Prisma/Drizzle/Kysely query builders). Never template-literal SQL
  with input. Mongo: never pass `req.body`/`req.query` objects straight into a filter (operator injection —
  `{ "$ne": null }`); build filters from validated fields.
- Transactions in the service; pass the transaction client down. No outbound HTTP inside a transaction.
- N+1: load relations with a join / `IN (...)` batch / DataLoader — not `await` in a loop.
- Uniqueness via unique index; translate the driver's duplicate-key error (`23505`, Mongo `11000`) to a 409 `AppError`.
- Paginate with a cursor; cap `limit`.

## Async discipline
- Every promise is awaited, returned or explicitly `void`-ed with error handling (lint enforces).
- Parallel independent work: `Promise.all`; bounded fan-out (p-limit) for lists.
- No sync fs/crypto/zlib (`*Sync`) or large `JSON.parse` loops on the request path — they block the
  event loop. Move CPU-heavy work to a worker thread or job.

## Outbound HTTP
```ts
const res = await fetch(`${config.LEDGER_URL}/entries`, {
  method: "POST", body: JSON.stringify(entry), headers: { "content-type": "application/json", "x-request-id": reqId },
  signal: AbortSignal.timeout(config.LEDGER_TIMEOUT_MS),
});
if (!res.ok) throw new AppError("LEDGER_UNAVAILABLE", 502, "Ledger call failed");
```
Retry only idempotent calls, with backoff + jitter and a cap. Validate the response body with a schema.

## Security
helmet (or framework equivalent); CORS allow-list from config (never `*` with credentials); auth
middleware on the router by default with an explicit public list; authZ checks tenant/ownership in the
service; rate-limit login/reset; `crypto.timingSafeEqual` for secret comparison; no `eval`/`new Function`/
`child_process` with input; prototype-pollution-safe merges (no deep-merge of request bodies).

## Logging and lifecycle
pino (or the project logger) with request id (`pino-http` `genReqId` honouring `x-request-id`), redact
`authorization`, `cookie`, password fields. Graceful shutdown: on SIGTERM stop accepting, drain in-flight
requests, close DB pools, exit within the platform grace period. Handle `unhandledRejection` by logging
and exiting (let the orchestrator restart) — never swallow.

## Tests (Vitest or Jest), tag `ITEM.AC-n` in the test title
| AC level | Tool |
|---|---|
| unit | Vitest/Jest on services/pure functions; fakes for repositories |
| API/contract | `supertest(app)` against `app.ts` (no port), assert status + body schema + headers |
| integration with DB | Testcontainers (`@testcontainers/postgresql` / mongodb), run migrations, truncate between tests |
| outbound | `msw`/`nock` for third-party HTTP — never mock our own service |
```ts
it("S3.AC-2 duplicate invoice number for the same tenant returns 409 INVOICE_DUPLICATE", async () => {
  await request(app).post("/api/v1/invoices").set(auth(tenantA)).send(body("INV-1")).expect(201);
  const res = await request(app).post("/api/v1/invoices").set(auth(tenantA)).send(body("INV-1"));
  expect(res.status).toBe(409);
  expect(res.body.code).toBe("INVOICE_DUPLICATE");
  expect(await countInvoices(tenantA, "INV-1")).toBe(1);
});
```
Fake timers (`vi.useFakeTimers()`) or an injected clock; no real sleeps. JUnit: `vitest run --reporter=junit`
or `jest-junit` (see `test-tagging`).

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| Unawaited promise / async handler on Express 4 without wrapper | crashes or hangs, lost errors | await + error middleware |
| `req.body` used without schema | type lie, injection, mass assignment | parse with schema, `.strict()` |
| SQL via template literals | injection | parameters / query builder |
| `catch (e) { console.log(e) }` | swallowed failure, no context | rethrow AppError / let middleware handle |
| `res.json(err)` / stack in response | leaks internals | contract body only |
| `process.env.X` all over | untyped, late failures | `config.ts` |
| `*Sync` calls on request path | blocks every request | async APIs / worker |
| `fetch` without timeout | hung requests pile up | `AbortSignal.timeout` |
| `await` in a loop over rows | N+1 / serial latency | batch query / `Promise.all` bounded |
| Float math on money | rounding errors | integer minor units or decimal lib |

## Verify before `gate build`
`npm run lint && npx tsc --noEmit && npm test` (use the project's script names / package manager).
