---
description: Eval — build/maintain the golden set and run the eval gate for AI/LLM behaviour (accuracy, per-field accuracy, cost, latency, regression vs baseline); also init/add-case/promote/run for a suite
argument-hint: "[ITEM] | init <suite> | add-case <suite> | promote <suite> | run <suite>"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

# /sdd:eval

Arguments: $ARGUMENTS

## Sub-actions (no item needed)
- `init <suite>` → `.sdd/sdd eval init <suite>`, then spawn **sdd:eval-engineer** to fill
  suite.json from the active spec's Eval section and write the predict adapter.
- `add-case <suite>` → collect id / input / expected (ask the user for the expected labels — they
  are human truth) and run `.sdd/sdd eval add-case <suite> --id … --input … --expected '…' --source …`.
- `run <suite>` → `.sdd/sdd eval run <suite>`; show report.md.
- `promote <suite>` → ask the user to confirm (AskUserQuestion), then `.sdd/sdd eval promote <suite>`.

## Stage (item at stage `eval`)
1. `.sdd/sdd status <ITEM>`; read the spec's Eval section (suite names + thresholds).
2. Spawn **sdd:eval-engineer** with item id, spec path, suite names. It makes sure each suite
   exists, thresholds match the spec, eval ACs have tagged golden cases, and the predict adapter
   calls the real pipeline.
3. Run `.sdd/sdd gate eval <ITEM>` (runs every suite in full; `--use-latest` reuses a run).
4. On failure: show the eval-engineer's failure analysis. Fixes go through code/prompt changes
   (re-run `/sdd:build` if code changed: `.sdd/sdd reopen build <ITEM> --reason …`), never by
   relabelling expected values or lowering thresholds (lowering a threshold is a spec change →
   `/sdd:reopen spec`).
5. On pass, if the suite has no baseline or the user wants to move it, ask and run
   `.sdd/sdd eval promote <suite>`.
6. Next: `/sdd:review`.
