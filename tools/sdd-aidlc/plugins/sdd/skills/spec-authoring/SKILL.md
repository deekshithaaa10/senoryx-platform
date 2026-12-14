---
name: spec-authoring
description: How to write a structured, testable spec for the sdd workflow — section-by-section guidance, ID conventions (REQ/BR/EC/ERR/NFR/AC), Given/When/Then rules, edge-case and NFR checklists, AI eval sections, and worked examples of good vs bad acceptance criteria. Loaded by the spec-writer agent.
---

# Writing a spec that cannot be misread

## IDs
- Items: `REQ-n` functional · `BR-n` business rule · `EC-n` edge case · `ERR-n` error handling ·
  `NFR-n` non-functional. Bullet form: `- **REQ-1**: The system shall … — ACs: AC-1, AC-2`
- Acceptance criteria: `### AC-n: short title`, then `- Covers:` `- Given` `- When` `- Then` `- Test level:`
- Tests reference ACs with the qualified tag `<ITEM>.AC-n` (e.g. `S3.AC-2`).
- After approval IDs are append-only. Removed items are struck through with a reason.

## Acceptance criteria rules
1. One observable behaviour per AC. Two Thens joined by "and" that can fail independently → two ACs.
2. Given = state you can construct in a test (data, user, config, time). When = one action.
3. Then = something a machine can assert: return value, HTTP status + body field, persisted record,
   emitted event, log/metric/audit record, error type + message. Never "works", "is handled",
   "is fast", "user-friendly".
4. Numbers, not adjectives: "p95 ≤ 300 ms at 50 rps on 10k rows", "rejects files > 25 MB with 413".
5. Test level: `unit` (pure logic) · `integration` (DB/queue/HTTP within the service) ·
   `contract` (API/event schema with consumers) · `e2e` (user journey) · `eval` (AI behaviour,
   verified by golden cases) · `manual` (only when automation is impossible — say why).

Bad → good
- ✗ "Then the invoice is validated" → ✓ "Then the response is 422 with `errors[0].field = "due_date"`
  and no invoice row is written"
- ✗ "Handle duplicates" → ✓ EC-2 + AC: "Given an invoice with number INV-1 exists for tenant T, When
  INV-1 is submitted again for T, Then 409 is returned and the existing invoice is unchanged"
- ✗ "Extraction should be accurate" → ✓ "Then over suite `invoice-v1`, per-field accuracy for
  `total` ≥ 98% and overall ≥ 95%, cost ≤ $0.02/doc, p95 ≤ 8 s" (Test level: eval)

## Edge-case checklist (add an EC or list it as out of scope)
empty / null / whitespace · min / max / overflow · duplicates / idempotent retry · ordering ·
concurrency / race / double submit · time zones / DST / leap days · encoding / unicode ·
large payloads / pagination · partial failure mid-operation · downstream timeout / unavailable ·
permissions: unauthenticated / wrong role / other tenant or user's data · feature flag off ·
backward compatibility of stored data and API consumers · locale / currency / rounding.

## NFR checklist
performance (latency, throughput, data size) · security (authn, authz per operation, input
validation, secrets, PII) · audit (who did what when, immutable) · observability (logs with
correlation id, metrics, alerts) · reliability (retries, idempotency, timeouts) · data
(retention, migration, backups) · cost (per request / per document for AI).

## AI / LLM features
- Frontmatter `ai: true`; Eval section with `Suite:` and thresholds: overall accuracy, per-field
  accuracy for critical fields, case pass rate, max cost per item, p95 latency, max regression.
- ACs on AI output use `Test level: eval` and name the fields and thresholds they verify.
- Deterministic parts around the model (parsing, validation, fallbacks, retries, guardrails,
  PII redaction) get normal unit/integration ACs.
- State the failure behaviour: low confidence, malformed model output, timeout, refusal.

## Open questions
If you cannot decide, write the question. Do not guess. The gate stays red until a human answers
and the answer is written into the spec (mark the question `Resolved: …`).
