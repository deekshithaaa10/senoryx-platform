---
description: Coder — implement against the failing AC tests in small increments until tests, lint and typecheck pass with no out-of-scope changes and no weakened tests; runs the green gate
argument-hint: "[ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:build — green gate

1. `.sdd/sdd status <ITEM>` — current stage must be `build`.
2. Spawn **sdd:coder** with item id, spec/rca path, plan path, files in scope, and the test/lint/
   typecheck commands.
3. Run `.sdd/sdd gate build <ITEM>`. On failure, re-spawn the coder with the exact gate errors —
   at most 3 rounds, then stop and show the user what is still failing.
4. Gate errors that need a **human**:
   - *frozen tests modified* → show the diff (`git diff -- <file>`) and ask: **Revert the test
     change** · **The test was wrong — accept** → `.sdd/sdd accept-test-changes <ITEM> --reason "…"`
     (if the test was wrong because the spec was wrong, prefer `/sdd:reopen spec`).
   - *out-of-scope change* → ask: **Revert it** · **Add to Files in scope** (edit plan/rca) ·
     **Accept once** → `.sdd/sdd accept-scope <file> <ITEM> --reason "…"`.
5. On pass the build gate writes `sdd/work/<ITEM>/trace.md`. Next: `/sdd:eval` (ai items) or
   `/sdd:review`.
