---
description: Check the sdd configuration of this project (commands, JUnit, git, shim) and list work items
allowed-tools: ["Read", "Bash(.sdd/sdd:*)"]
---

Run `.sdd/sdd doctor` and `.sdd/sdd status --all`. Report problems first, then notes, then the
items table. For each PROBLEM give the exact fix (usually an edit to `.sdd/config.json` or
`/sdd:init` again).
