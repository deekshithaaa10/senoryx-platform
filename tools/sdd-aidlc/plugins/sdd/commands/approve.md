---
description: Human approval of a spec — shows the summary and critique status, asks the human, and records approver + frozen spec hash
argument-hint: "spec [ITEM]"
allowed-tools: ["Read", "Bash(.sdd/sdd:*)", "Bash(git config:*)", "AskUserQuestion"]
---

# /sdd:approve — human gate

Arguments: $ARGUMENTS (only `spec` is an approval stage; release sign-off happens in /sdd:ship)

1. `.sdd/sdd status <ITEM>` — `spec` and `critique` must have passed.
2. Show the human a summary: title, scope / out of scope, every AC title with its test level,
   NFR numbers, eval thresholds (ai), critique findings and how each critical/high was closed
   (accepted ones listed with who accepted them).
3. Ask with AskUserQuestion: **Approve** · **Needs changes**. Then ask (or confirm) the approver's
   name — default `git config user.name`.
   - This is a human decision. Never answer it yourself, never approve because a previous step
     "implied" approval.
4. Approve → `.sdd/sdd approve spec <ITEM> --by "<name>" [--note "…"]`. Needs changes → capture what,
   run `/sdd:spec --revise` with it (critique will need to pass again).
5. Next: `/sdd:decompose` (epic) or `/sdd:plan` (story).
