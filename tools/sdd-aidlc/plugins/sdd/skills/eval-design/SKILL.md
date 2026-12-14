---
name: eval-design
description: How to design golden datasets and eval suites for AI/LLM features in the sdd workflow — case selection and distribution, labelling and holdout, field matchers, thresholds for accuracy/cost/latency, the predict adapter contract, regression vs baseline, failure analysis, and adding escaped failures back to the golden set. Loaded by the eval-engineer and rca-analyst agents.
---

# Eval-driven development

## Suite anatomy (`sdd/evals/<suite>/`)
`suite.json` (predict, fields, pricing, thresholds) · `cases.jsonl` · `inputs/` · `baseline.json`
(only via `sdd eval promote`) · `runs/<stamp>/report.md`.

## Building the golden set
1. Start from the spec: one or more cases per eval AC and per edge case it names.
2. Representative distribution: sample real input *types* (layouts, languages, sizes, qualities)
   in roughly production proportions; then over-sample known hard cases with tags (`hard`, `edge`).
3. Labels: written by a human from the source, double-checked for critical fields. Record who and
   when in `source`. Use `null` for "must be absent".
4. Holdout: ~20% tagged `holdout`; nobody iterates prompts against it.
5. Size: enough that one case flipping does not swing a threshold — rule of thumb ≥ 30 cases per
   critical field before trusting a 95% threshold; say so in the report if smaller.
6. Data hygiene: synthetic or redacted inputs; no production PII, secrets or customer documents
   without a recorded clearance.
7. Every escaped AI defect adds its input as a case (`--source B12`, tag the bug id). The set only grows.

## Fields and matchers
`exact` ids/enums · `normalized` free text · `number` with `tolerance`/`rel_tolerance` for amounts ·
`date` for dates in any format · `set` for lists (F1) · `any_of` when several answers are right ·
`contains` / `regex` for long text. Weight critical fields higher.

## Thresholds (from the spec)
`overall_accuracy`, `field_accuracy{field}`, `case_pass_rate`, `max_error_rate`,
`max_cost_per_case_usd`, `max_p95_latency_ms`, `max_regression` (allowed drop vs baseline),
`block_new_case_failures` (any case that passed in baseline and fails now blocks).

## Predict adapter
A thin script calling the production pipeline for one input; prints one JSON object; includes
`_meta.cost_usd` or token counts (with `pricing` in suite.json) and optionally `latency_ms`.
Pin model version and temperature in the pipeline config so runs are comparable.

## Reading a run
- Look at per-field accuracy and the failing-case table before the headline number.
- Cluster failures: same field, same input type, same error. Each cluster is a hypothesis.
- Distinguish: model behaviour · pipeline/parsing bug (fix with a unit test, not a prompt) ·
  wrong label (needs human evidence) · out-of-distribution input (spec decision).
- Non-determinism: if the pipeline is stochastic, run twice; a case that flips is flaky — report it.

## Baselines
Promote only full, passing runs, with human agreement (`sdd eval promote <suite>`). Forced promotion
needs a reason and shows up in metrics. Never relabel to pass.
