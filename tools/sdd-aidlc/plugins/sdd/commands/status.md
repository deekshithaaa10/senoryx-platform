---
description: Show the sdd pipeline and gate state of the active (or given) work item, or all items with --all
argument-hint: "[ITEM] [--all]"
allowed-tools: ["Read", "Bash(.sdd/sdd:*)"]
---

Run `.sdd/sdd status $ARGUMENTS`. Present the output as is, then one line: what is blocking (if
the current gate failed, its top errors) and the exact next command.
