---
description: Team metrics — escaped defects per release, escape rate, AC→test coverage, eval pass rate, rework rate, first-pass gate rate, root-cause mix
allowed-tools: ["Read", "Bash(.sdd/sdd:*)"]
---

1. Run `.sdd/sdd metrics --write` (writes `sdd/metrics.md`).
2. Present the table, then 3 observations at most, each tied to a number: e.g. rising escape rate in
   the last release, a dominant root cause (spec_gap → invest in critique; missing_test → in red-gate
   reviews; eval_gap → in golden-set coverage), items below 100% AC coverage, frequent rework stages.
3. Remind: the goal is surfacing defects early, not a low raw bug count — never suggest hiding or
   reclassifying defects to improve a number.
