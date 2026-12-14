---
description: Ship — final gate (all stages passed, spec unchanged since approval, bug spec gaps closed), record the release and write release notes; closes an epic when all children shipped
argument-hint: "[ITEM] --release <version>"
allowed-tools: ["Read", "Write", "Bash(.sdd/sdd:*)", "Bash(git status:*)", "Bash(git log:*)", "Bash(git diff:*)", "AskUserQuestion"]
---

# /sdd:ship

Arguments: $ARGUMENTS

1. `.sdd/sdd status <ITEM>` — current stage must be `ship` (or `close` for an epic, `followup`
   is handled by `/sdd:triage --followup`).
2. Get the release version from `--release`, or ask the user.
3. Run `.sdd/sdd gate ship <ITEM> --release <version>`. Explain any failure and the command that fixes it.
4. On pass write `sdd/work/<ITEM>/release-notes.md`: what changed (from the spec scope), ACs and
   their test status (from trace.md), eval summary and baseline (ai), accepted risks (critique/review
   findings accepted by whom), recorded exceptions (allow-green / accept-scope / accept-test-changes),
   and for bugs the root cause and how the gap was closed.
5. Do **not** push, merge, tag or deploy. Show `git status` and suggest the commands; the user runs
   them or tells you to (the push hook asks while an item has not shipped).
6. For a hotfix the item now moves to `followup`: tell the user `/sdd:triage --followup <ITEM>` is
   mandatory. Suggest `/sdd:metrics` after a release.
