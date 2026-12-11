---
name: performance-testing
description: Performance engineering guide for the sdd workflow — turning NFR latency/throughput/concurrency items into measurable ACs, choosing the test type (benchmark, load, stress, soak, spike), k6/Gatling/Locust/JMH scripts with thresholds that fail the build, realistic data and environments, percentile reporting, baselines and regression checks, profiling the bottleneck before optimising, and the usual fixes per stack. Use when a spec has NFR performance items or an AC at level perf, or when a review suspects a performance regression.
---

# Performance testing

Performance is an AC like any other: a number, a load profile and a pass/fail threshold. "Fast" is not
an AC. Project conventions win (see `dev-stacks`) — reuse the project's existing load tool if it has one.

## 1. Make the NFR testable (spec / plan stage)
Each perf AC states all five:
| Part | Example |
|---|---|
| Operation | `GET /api/v1/invoices?limit=50` for one tenant |
| Load | 200 req/s sustained, 40 concurrent users, 10 min |
| Data volume | 1M invoices total, 50k for the tested tenant |
| Threshold | p95 ≤ 300 ms, p99 ≤ 800 ms, error rate < 0.1% |
| Environment | prod-like: same instance size/replicas, DB size class; or "local relative" (see §4) |
Use percentiles (p95/p99), never averages. Add a resource budget when it matters (CPU ≤ 70%, heap stable).

## 2. Pick the test type
| Question | Test | Tool |
|---|---|---|
| Is this function/algorithm fast enough? | micro-benchmark | JMH (Java), `pytest-benchmark`, `vitest bench`/tinybench |
| Does the endpoint meet p95 at expected load? | load | k6 (default), Gatling, Locust |
| Where does it break? | stress (ramp until errors/latency explode) | k6 `ramping-arrival-rate` |
| Does it degrade over hours (leaks, pool exhaustion)? | soak | same script, 1–4 h |
| Does it survive a burst? | spike | k6 stages 0 → 10× → 0 |
| Does the page render fast? | frontend | Lighthouse CI (LCP, INP, CLS budgets) |

## 3. k6 template (thresholds fail the run)
```js
// perf/invoices-list.js — S9.AC-1: list invoices p95 <= 300ms at 200 rps
import http from "k6/http";
import { check } from "k6";

export const options = {
  scenarios: {
    steady: { executor: "constant-arrival-rate", rate: 200, timeUnit: "1s", duration: "10m",
              preAllocatedVUs: 50, maxVUs: 200 },
  },
  thresholds: {
    "http_req_duration{name:list}": ["p(95)<300", "p(99)<800"],
    "http_req_failed": ["rate<0.001"],
    checks: ["rate>0.999"],
  },
};

const BASE = __ENV.BASE_URL;
const TOKEN = __ENV.PERF_TOKEN;              // from env, never hard-coded

export default function () {
  const res = http.get(`${BASE}/api/v1/invoices?limit=50`, {
    headers: { Authorization: `Bearer ${TOKEN}` }, tags: { name: "list" },
  });
  check(res, { "status 200": r => r.status === 200, "50 items": r => r.json("items").length === 50 });
}
```
Use **arrival-rate** executors for throughput ACs (closed-loop VUs hide latency by slowing down).
Parameterise ids from a seeded data file so caches are not unrealistically hot. Export a summary
(`--summary-export perf/results/<date>.json`) and keep it as the baseline.

## 4. Environment and data
- Seed data at the stated volume with a script checked into the repo (deterministic, fast — bulk insert).
- Warm up (1–2 min) before measuring; JVMs and caches need it.
- Load generator on a different machine/pod than the system under test; watch generator CPU (< 70%).
- Without a prod-like environment, run a **relative** test locally/in CI: same script, smaller load,
  compare against the stored baseline from the main branch and fail on regression > X% (e.g. p95 +20%).
  State in the AC which mode applies.

## 5. When it fails — profile, then fix
Measure where time goes before changing code:
| Stack | Tools |
|---|---|
| Java | JFR + JDK Mission Control, async-profiler flame graphs, Hikari/Micrometer metrics |
| Node | `--cpu-prof`, clinic.js (doctor/flame), event-loop lag metric |
| Python | py-spy (`record --native`), `cProfile`, scalene |
| DB | `EXPLAIN (ANALYZE, BUFFERS)`, `pg_stat_statements`, slow query log, Mongo `explain("executionStats")` |
| Frontend | Chrome Performance panel, React/Vue devtools profiler, Lighthouse |

Usual causes, in order of frequency:
1. N+1 queries or missing index (seq scan on a filtered/sorted column) → join/batch, composite index in query order.
2. Unbounded result sets / no pagination → limit + keyset pagination.
3. Connection pool too small or exhausted by long transactions → shorten transactions, size the pool
   to DB capacity (not to thread count).
4. Blocking work on async runtimes (Node event loop, Python asyncio) → async I/O, offload CPU.
5. Chatty outbound calls in series → parallelise independent calls, batch APIs, cache with explicit TTL
   and invalidation.
6. Serialization of huge payloads → smaller responses, field selection, compression.
7. GC/heap pressure (JVM) → object churn in hot loops, right-size heap to container memory.
Change one thing, re-run the same test, record before/after numbers in the review.

## 6. Where results live
- Scripts: `perf/` (or the project's folder), named for the AC; tag the AC id in a comment at the top.
- Results: `perf/results/<date>-<item>.json` + a short markdown summary (p50/p95/p99, throughput, error
  rate, resource use, environment, commit) linked from review.md.
- The perf gate result is part of `/sdd:review` evidence; a failed threshold is a blocking finding
  unless a human accepts it with a reason.

## Anti-patterns
| Don't | Why | Do |
|---|---|---|
| Average latency as the target | hides the tail users feel | p95/p99 |
| Closed-loop VUs for throughput ACs | coordinated omission, optimistic numbers | arrival-rate executor |
| Same id every request | cache-hot, unrealistic | parameterised data |
| Tiny dataset | indexes/plans differ from prod | seed stated volume |
| Optimising before profiling | wrong fix, new bugs | profile → one change → re-measure |
| Hard-coded tokens/URLs in scripts | leaks, not portable | env vars |
| Thresholds only in a report | regressions slip through | thresholds fail the run |
