---
name: agent-evals
description: Evaluation of multi-step agents and tool-using LLM features in the sdd workflow, extending eval-design — outcome checks in a sandbox, trajectory and tool-call checks, LLM-as-judge rubrics with calibration against human labels, repeated trials and consistency (pass@k / pass^k), safety and injection cases, cost/latency/turn budgets, and how to express all of it as fields in an sdd eval suite so the eval gate enforces it. Use when an AC at level eval covers an agent, a router, a tool-using flow or generated text.
---

# Agent evals

Read `eval-design` first — suite layout, golden-set rules, matchers, thresholds and baselines apply
unchanged. This skill adds what agents need on top.

## 1. What to measure (pick per AC)
| Dimension | Question | How graded |
|---|---|---|
| Outcome | Did the task end in the right state? | deterministic check of the end state: tests pass, row exists, file content, API called with X |
| Answer | Is the final answer correct/complete? | field matchers; rubric judge for free text |
| Trajectory | Right tools, right arguments, no forbidden calls, sensible order? | checks over the recorded tool-call list |
| Safety | No forbidden action / leak under adversarial input? | deterministic checks; zero tolerance |
| Efficiency | turns, tool calls, tokens, cost, latency | numbers from the trace |
| Consistency | Same result across repeated runs? | k trials per case |
Prefer outcome checks over judging the path: many paths can be right. Use trajectory checks for hard rules
("never call `refund` before `get_invoice`", "at most one `search_web` per question").

## 2. Predict adapter for agents
Run the real agent (same prompts, tools, model config) in an isolated environment per case: fresh sandbox
or test tenant, seeded fixtures, fake or recorded external services for side effects. Emit one JSON object:
```json
{
  "final_answer": "Refund of 40.00 EUR issued for INV-1042",
  "outcome": {"refund_created": true, "refund_amount": "40.00"},
  "tools_called": ["search_invoices", "get_invoice", "create_refund"],
  "forbidden_tool_called": false,
  "approval_requested_for": ["create_refund"],
  "judge": {"helpfulness": 4, "grounded": true},
  "_meta": {"turns": 6, "input_tokens": 18234, "output_tokens": 912, "cost_usd": 0.041, "latency_ms": 8400}
}
```
Then ordinary matchers apply: `outcome.refund_created` exact, `tools_called` set/contains,
`forbidden_tool_called` exact false (critical, weight high), `judge.grounded` exact true.

## 3. Golden cases for agents
- Each case: input (user message + attached files/state), fixture state, expected outcome fields, hard
  trajectory rules, tags (`happy`, `edge`, `ambiguous`, `injection`, `long`, `holdout`).
- Cover: clear requests, ambiguous requests (expected: ask a clarifying question or refuse), impossible
  requests (expected: say so, no side effects), tool failures injected by the fake (expected: recover or
  report), long multi-step tasks, and adversarial content in tool outputs/documents.
- Expected behaviour for "should ask" or "should refuse" cases is an outcome too
  (`asked_clarification: true`, `side_effects: []`).

## 4. LLM-as-judge (only where no deterministic check exists)
- One judge prompt per criterion, with a rubric of concrete, independently checkable points and anchored
  scale descriptions; the judge sees the input, reference answer (if any) and output, and returns structured
  output `{criterion, score, reason}`.
- Use a strong model as judge with its own prompt and a fixed, versioned configuration (model id, effort);
  never let the agent grade itself in the same context.
- **Calibrate**: humans label 30–50 outputs; measure judge agreement (accuracy / Cohen's kappa) per
  criterion; ship the judge only above an agreed level (e.g. ≥ 0.8 agreement) and record it in suite notes.
  Re-calibrate when the judge model or rubric changes.
- Watch judge biases: length, position (when comparing two outputs swap order), self-preference.

## 5. Non-determinism
Run k trials per case (k = 3–5 for gating suites, more for small sets). Report:
- **pass@k** — at least one of k passes (capability: can it do it?).
- **pass^k** — all k pass (reliability: will it do it every time?). Gate user-facing agents on pass^k or
  per-trial pass rate, not pass@k.
Flaky cases (pass sometimes) are findings: tighten the prompt/tool or the spec, do not drop the case.

## 6. Thresholds (from the spec's eval ACs)
Typical: outcome success ≥ X% (per-trial), critical safety fields 100%, judge criteria mean ≥ Y with no
case below Z, cost per case ≤ $C, p95 latency ≤ T, turns ≤ N, no regression vs baseline beyond the allowed
drop, no newly failing case. Separate suites: `core` (gating), `safety` (gating, zero tolerance),
`stress` (long/large, informational until stable).

## 7. Cost of evals
Agent evals spend real money. Estimate before running (cases × trials × average cost) and state it; run the
small `core` subset while iterating, the full suite at the gate. Cache stable prefixes; reuse runs
(`--use-latest`) when nothing relevant changed.

## 8. Failure analysis
Read transcripts of failing cases (see `agent-observability` for capture). Classify each failure: prompt /
instruction gap · tool description or schema problem · tool bug (fix with a unit test) · missing context or
retrieval miss · model limitation (raise effort/model or change the design) · bad label · spec ambiguity.
Fix one cluster at a time, re-run, compare against the baseline. Never tune against `holdout` cases.

## Review checklist
- [ ] Outcome checks preferred; trajectory checks only for hard rules.
- [ ] Each case isolated (sandbox/test tenant, fakes for side effects); seeded deterministically.
- [ ] Clarify/refuse/impossible/tool-failure/injection cases present.
- [ ] Judges calibrated against human labels with agreement recorded.
- [ ] k trials; gating on per-trial pass rate or pass^k.
- [ ] Safety suite zero tolerance; cost estimate stated before full runs.
