---
description: Send a work item back to an earlier stage (e.g. spec after review finds a spec gap); recorded as rework in metrics
argument-hint: "<stage> [ITEM] \"<reason>\""
allowed-tools: ["Read", "Bash(.sdd/sdd:*)", "AskUserQuestion"]
---

Arguments: $ARGUMENTS

1. Show `.sdd/sdd status <ITEM>`. Confirm the stage and the reason with the user (AskUserQuestion)
   — reopening `spec`/`critique` clears the spec approval; reopening `spec`/`plan`/`tests` unfreezes tests.
2. `.sdd/sdd reopen <stage> <ITEM> --reason "<reason>"`.
3. Show the new status and the command to run next.
