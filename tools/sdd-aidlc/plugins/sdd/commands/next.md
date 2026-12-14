---
description: Find the next stage of the active work item and run its command
argument-hint: "[ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

1. Run `.sdd/sdd next $ARGUMENTS --json`.
2. If the item is complete, say so and suggest `/sdd:status --all`.
3. Otherwise tell the user the stage, its exit gate and the command, then invoke that command with
   the Skill tool (e.g. skill `sdd:plan`; for `/sdd:approve spec` pass args `spec`). The approve
   command always asks the human — never approve on their behalf.
