---
description: Create a work item (epic | story | chore | spike; bugs and hotfixes start with /sdd:triage) and make it active
argument-hint: "<epic|story|chore|spike> \"<title>\" [--parent E1] [--ai]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

# /sdd:new

Arguments: $ARGUMENTS

1. Parse type, title, optional `--parent <EPIC>`, optional `--ai`. If the type or title is
   missing, ask with AskUserQuestion. For bugs/hotfixes, redirect to `/sdd:triage`.
2. Decide **ai**: the item changes behaviour produced by an LLM/ML model (prompts, models, retrieval,
   extraction, classification, generation). If unsure, ask. ai adds the eval stage.
3. Run `.sdd/sdd new --type <type> --title "<title>" [--parent X] [--ai]`.
4. Show the result and the pipeline (`.sdd/sdd status`). Offer to continue with the next command
   it names (usually `/sdd:spec`); if the user agrees, invoke it with the Skill tool.
