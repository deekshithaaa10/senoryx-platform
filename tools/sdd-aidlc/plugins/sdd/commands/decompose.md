---
description: Decompose an approved epic into independently shippable child stories whose ACs cover every epic AC; runs the decompose gate
argument-hint: "[EPIC]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:decompose

1. `.sdd/sdd status <EPIC>` — must be an epic at stage `decompose`.
2. Spawn **sdd:spec-writer** in `decompose` mode with the epic id and spec path. It creates each
   child with `.sdd/sdd new --type story --parent <EPIC>` and writes its spec with
   `Covers: <EPIC>.AC-n` links.
3. Run `.sdd/sdd check-spec <CHILD>` for each child; fix errors. Then `.sdd/sdd active <EPIC>` and
   `.sdd/sdd gate decompose`. Uncovered epic ACs → re-spawn with the gap list.
4. Present the story map: story → epic ACs covered → ai? → suggested order (dependencies first).
5. Each child now runs its own pipeline starting at `/sdd:critique` (its spec stage may already
   pass: run `.sdd/sdd active <CHILD>` then `.sdd/sdd gate spec`). The epic closes with
   `/sdd:ship` once every child has shipped.
