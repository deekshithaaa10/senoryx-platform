---
description: Bug Triage / Root Cause — create a bug or hotfix item, reproduce, classify the root cause (spec_gap, missing_test, implementation_error, environment, eval_gap), write bug ACs and the gap-closing spec update or golden case; --followup completes a hotfix
argument-hint: "\"<bug report>\" [--related S3] [--escaped --release v1.2] [--hotfix] [--ai] | --followup [ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

# /sdd:triage

Arguments: $ARGUMENTS

## A. New defect
1. Collect: report text, where it was found, logs/screenshots (paths), related item (spec it
   violates, if known). Ask whether it was found **after a release** (escaped → which release) and
   whether it needs a **hotfix** (production impact now). Ask whether AI/LLM behaviour is involved.
2. `.sdd/sdd new --type <bug|hotfix> --title "<short title>" [--related S3] [--escaped --release vX] [--ai]`.
3. Spawn **sdd:rca-analyst** with the item id, rca path (`sdd/work/<ID>/rca.md`), the full report
   text and evidence paths, the related item id and its spec path.
4. Show the classification, mechanism (file:line) and the proposed gap closure. Ask the user to
   confirm the classification (AskUserQuestion: **Confirm** · **Different cause** · Other).
5. Close the gap in the documents:
   - spec_gap → spawn **sdd:spec-writer** in `revise` mode on the **related spec** to append the
     proposed AC (next free number, `Covers:` the right item, Change log line referencing the bug).
     Confirm `Spec update: <ITEM>.AC-n` in the RCA matches.
   - eval_gap → the analyst adds the golden case; confirm `Golden case:` names it.
6. `.sdd/sdd gate triage <ID>`. Next: bug → `/sdd:tests` (regression test, red) → build → review → ship;
   hotfix → `/sdd:build` now, `/sdd:triage --followup` after ship.

## B. --followup (hotfix after ship)
1. `.sdd/sdd status <ITEM>` — stage must be `followup`.
2. Spawn **sdd:test-first** to write the regression test(s) tagged `<ITEM>.AC-n` (+ the spec tag for
   a spec gap). They should pass now (the fix shipped); if one fails, the hotfix is incomplete —
   report it.
3. Make sure the spec update / golden case from the RCA is applied.
4. `.sdd/sdd gate followup <ITEM>`.
