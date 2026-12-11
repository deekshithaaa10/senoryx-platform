# Eval suite

Files
- `suite.json` — predict command, field matchers, pricing, thresholds.
- `cases.jsonl` — one golden case per line:
  `{"id": "c001", "input": "inputs/c001.pdf", "expected": {"field": "value"}, "tags": ["edge"], "source": "S3.AC-4"}`
  `input` may be a path (relative to this folder) or an inline JSON object.
  `expected` field value `null` means "must be absent/empty". Fields not in a case's `expected` are not scored for it.
- `inputs/` — case input files (no production PII: use synthetic or properly redacted data).
- `baseline.json` — written only by `sdd eval promote`. Never hand-edit.
- `runs/<stamp>/` — `results.jsonl`, `report.json`, `report.md` for each run.

Predict contract
- Called once per case with `{input}` (absolute path) and `{case_id}` substituted.
- Must print one JSON object to stdout. Optional `"_meta": {"cost_usd": …, "tokens_in": …, "tokens_out": …, "latency_ms": …}`.

Matchers: `exact`, `normalized` (case/space/punctuation-insensitive), `number` (`tolerance`, `rel_tolerance`),
`contains`, `regex`, `date`, `any_of` (expected is a list of acceptable values), `set` (F1 for lists). Nested fields use dots: `address.city`.

Rules
- Thresholds are set in the spec first, then copied here. Lowering one is a spec change.
- Every escaped AI defect adds its failing case here (`sdd eval add-case …`), tagged with the bug id.
- Never relabel `expected` to make a run pass; if a label is wrong, fix it in a triage item with evidence.
- Keep a held-out slice (`tags: ["holdout"]`) that prompt authors do not look at while iterating.
