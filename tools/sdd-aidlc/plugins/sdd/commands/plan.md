---
description: Plan Writer — turn the approved spec into small AC-mapped tasks, a per-AC test strategy and the files-in-scope list the build gate enforces
argument-hint: "[ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:plan

1. `.sdd/sdd status <ITEM>` — current stage must be `plan`.
2. `.sdd/sdd scaffold plan <ITEM>` (creates `sdd/work/<ITEM>/plan.md` if missing).
3. Spawn **sdd:plan-writer** with item id, spec path, plan path.
4. If it reports a spec problem, show it and offer `/sdd:reopen spec`; do not paper over it.
5. Run `.sdd/sdd gate plan`. Show tasks (AC mapping) and files in scope; ask the user whether the
   scope list is right (it is enforced later).
6. Next: `/sdd:tests`.
