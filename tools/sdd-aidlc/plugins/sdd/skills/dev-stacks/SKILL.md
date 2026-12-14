---
name: dev-stacks
description: Router + shared engineering baseline for writing, testing and reviewing code in the sdd workflow. Detects the project's stack from its build files, says which stack skill to load at each stage (plan, tests, build, review), and holds the cross-stack rules every stack skill assumes — project conventions first, error contract, validation, logging, config/secrets, security, dependencies, concurrency. Loaded by plan-writer, test-first, coder and reviewer.
---

# Development stacks — router and shared baseline

The stack skills tell you HOW to write good code in one stack. This skill tells you WHICH one to
load and the rules that hold in every stack. Load it first, then load each matching stack skill with
the Skill tool (`sdd:<skill-name>`) before you plan, write tests, write code or review.

## 1. Detect the stack (read files, do not guess)
| Evidence in the repo | Load |
|---|---|
| `pom.xml` / `build.gradle(.kts)` with `spring-boot` | `java-spring-boot` |
| `package.json` with express / fastify / @nestjs/* / koa / hono, no UI framework | `node-backend` |
| `package.json` with `react` (Vite, Next.js, CRA) | `react-typescript` |
| `angular.json` or `@angular/core` | `angular` |
| `package.json` with `vue` (Vite, Nuxt) | `vue3` |
| `pyproject.toml` / `requirements*.txt` with `fastapi` | `python-fastapi` |
| `db/migration`, `alembic/`, `prisma/`, `migrations/`, Liquibase changelog, Mongo migration scripts — or the plan adds/changes a table, column, index or collection | `data-migrations` |
| `Dockerfile`, `docker-compose*.yml`, `charts/`, `k8s/`, `helm/` — or the plan touches them | `containers-k8s` |
| spec has NFR latency/throughput/concurrency items, or a `perf` AC level | `performance-testing` |
| the item adds/changes an LLM call, agent, prompt or AI feature (`anthropic`, `@anthropic-ai/sdk` or another LLM SDK in deps; spec flagged `--ai`) | `ai-agent-design` (plan), `claude-api-agents` (build), `agent-safety` (always), `agent-observability` (build/review) |
| the agent gets or changes tools | `llm-tool-design` |
| an MCP server is built or connected (`@modelcontextprotocol/sdk`, `mcp` package, `.mcp.json`) | `mcp-server` |
| answers must be grounded in a document corpus / knowledge base (vector store, embeddings, retriever) | `rag-retrieval` |
| eval ACs cover an agent, router, tool use or generated text | `agent-evals` (with `eval-design`) |
| the deliverable is a Claude Code extension (`.claude/agents`, `skills`, `commands`, hooks, `.claude-plugin/`) | `claude-code-extensions` |

A monorepo loads several. Record the detected stack(s) and their versions (from the build file, not
memory) in plan.md so later stages do not re-detect.

Language versions matter: read the exact framework version and use only APIs that version has. If a
pattern in a stack skill needs a newer version than the project has, use the older idiom and note it.

## 2. Project conventions win
The stack skills give defaults for NEW projects and gaps. When the codebase already does something
consistently (package layout, error envelope, logger, test style, naming), follow the codebase even
where a stack skill prefers otherwise. Report a convention you think is harmful in the review as a
finding — do not "fix" it inside an unrelated item (the build gate rejects out-of-scope changes).

How to find conventions quickly: open 2–3 existing files of the same kind (controller, component,
repository, test) closest to the files in scope; copy their shape.

## 3. Stage use
| Stage | Use the stack skill for |
|---|---|
| plan | layering (which file owns what), files-in-scope list, test level per AC, migration/deploy steps |
| tests | test tools, fixtures, how to hit the real boundary (HTTP, DB) for integration/contract ACs, where to tag `ITEM.AC-n` |
| build | patterns, error handling, the "verify" command list before `gate build` |
| review | the anti-pattern table — every hit is a finding with file:line |

## 4. Shared baseline (all stacks)

**Error contract.** One error shape per API, stable machine-readable `code`, human `message`, optional
`details[]` per field, and a correlation/request id. Map domain errors to status codes in ONE place
(exception handler / error middleware), never per endpoint. 4xx for caller faults, 5xx only for ours.
Never return stack traces, SQL, class names or internal hosts to callers. Use RFC 9457
(`application/problem+json`) when the project has no envelope yet.

**Validation.** Validate at the boundary (request DTO / schema) AND enforce invariants in the domain.
Reject unknown/extra fields on write APIs where the framework allows. Bound every string, list and
page size. Parse, don't cast: turn untyped input into typed values once.

**Logging.** Structured (JSON or key=value) with level, timestamp, request id, actor/tenant id where the
app has them, operation and outcome. Log once per failure, at the boundary that handles it — not at
every layer. Never log secrets, tokens, passwords, full card/ID numbers or request bodies that hold
personal data. INFO for state changes, WARN for handled anomalies, ERROR for failures someone must act on.

**Config and secrets.** All environment-specific values come from config (env vars / config files with
env overrides); typed and validated at start-up — fail fast on missing/invalid values. Secrets only from
env or a secret store, never in the repo, images, Helm values or logs. Defaults must be safe (debug off,
CORS closed, auth on).

**Security.** AuthN on every non-public route by default (deny by default, allow-list the public ones).
AuthZ checked server-side per resource, including ownership/tenant — not only per role. Parameterised
queries only. Output-encode on render; no `innerHTML`/`v-html`/`dangerouslySetInnerHTML`/`bypassSecurityTrust*`
with untrusted data. Rate-limit auth and expensive endpoints. Time-limited, single-use tokens for links.
Hash passwords with bcrypt/argon2id/scrypt — never a plain hash.

**Data access.** No N+1: fetch related data in one query or batch. Paginate every list (cursor for
large/live data). Transactions at the service/use-case level, kept short; no network calls inside a DB
transaction. Writes that may be retried must be idempotent (idempotency key or natural unique key).

**Outbound calls.** Timeout on every call (connect + read), bounded retries with backoff + jitter only for
idempotent operations, and a clear error mapped to our contract when the dependency fails.

**Concurrency.** Shared mutable state is a bug until proven otherwise. Use optimistic locking (version
column / ETag + If-Match) for user edits; unique constraints, not "check then insert", for uniqueness.

**Dependencies.** Add a library only when the plan lists it; prefer the platform/std lib; pin versions
via the lockfile; no new dependency for one helper function. The build gate treats new deps outside
the plan as out of scope.

**Tests.** Every AC test hits the narrowest real boundary that proves the AC: unit for pure logic,
integration through the HTTP layer + real DB (Testcontainers or the project's equivalent) for API and
persistence ACs, contract tests for shared schemas. Mock only what we do not own (third-party HTTP,
clock, randomness). Deterministic: frozen clock, fixed seeds, no sleeps — wait on conditions.

## 5. Review checklist (cross-stack)
- [ ] Each changed hunk traces to an AC/task (see `traceability-review`).
- [ ] Errors use the one contract; no internals leak; status codes match the spec's ERR items.
- [ ] Input bounded and validated; authZ checks ownership/tenant.
- [ ] No secrets/PII in code, config, logs or test fixtures.
- [ ] No N+1, unbounded lists, missing timeouts or network calls inside transactions.
- [ ] Logs structured with request id; one log per failure.
- [ ] Tests assert exact outcomes incl. the negative (not written / not emitted / 403 for other owner).
- [ ] The stack skill's anti-pattern table has no hits.
