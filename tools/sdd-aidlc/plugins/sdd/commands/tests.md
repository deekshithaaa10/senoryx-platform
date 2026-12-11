---
description: Test-First — generate AC-tagged unit/integration/contract tests from the spec (or a bug's RCA) that fail before implementation; runs the red gate (100% AC coverage + red)
argument-hint: "[ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:tests — red gate

1. `.sdd/sdd status <ITEM>` — current stage must be `tests` (story/chore/bug).
2. Spawn **sdd:test-first** with item id, the spec or rca path, the plan path (if any), and the
   `commands`/`paths` from `.sdd/config.json`. For a bug with `Classification: spec_gap`,
   remind it the regression test carries both tags (e.g. `B7.AC-1 S3.AC-7`).
3. Run `.sdd/sdd trace <ITEM>` and `.sdd/sdd gate tests <ITEM>`.
4. If an AC's tests pass before implementation, show the test and ask the user (AskUserQuestion):
   **Strengthen the test** (re-spawn test-first) · **Behaviour already exists — allow** →
   `.sdd/sdd allow-green AC-n <ITEM> --reason "<user's reason>"`.
5. When the gate passes, the tagged test files are frozen: later changes need a human decision.
6. Next: `/sdd:build`.
