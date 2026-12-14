---
description: Reviewer — build the AC→code→test traceability matrix and review security, performance, error handling, observability, standards and test quality; loops fixes; runs the review gate
argument-hint: "[ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:review

1. `.sdd/sdd status <ITEM>` — current stage must be `review`. `.sdd/sdd trace <ITEM> --write`
   to refresh trace.md.
2. `.sdd/sdd scaffold review <ITEM>` (creates `sdd/work/<ITEM>/review.md` if missing).
3. Spawn **sdd:reviewer** with item id, spec/rca path, plan path, trace.md path, base branch.
4. Show verdict, findings by severity and any AC without code/weak tests.
5. For blocking findings (`review.block_on` in config, default critical/high):
   - spawn **sdd:coder** with the findings to fix them, then re-spawn the reviewer to verify and
     set `Status: resolved` + `Resolution:`; or
   - if the user wants to accept one, ask with AskUserQuestion and record `Status: accepted`,
     `Accepted by: <name>`, `Resolution: <reason>`. Never accept on the user's behalf.
   - a finding that is really a spec gap → `/sdd:reopen spec`.
6. Run `.sdd/sdd gate review <ITEM>` (re-runs tests/lint/typecheck and the scope check). Loop.
7. Next: `/sdd:ship`.
