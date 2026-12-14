---
description: Spec Writer — write (or revise) the structured spec with Given/When/Then acceptance criteria (AC-n) for the active epic/story/chore/spike, then run the spec gate
argument-hint: "[ITEM] [--revise] [extra context or ticket text]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

# /sdd:spec — Spec Writer

Arguments: $ARGUMENTS

1. `.sdd/sdd status <ITEM>` → get type, spec path, parent. The current stage should be `spec`
   (or the user passed `--revise` after a critique/reopen). If a later stage is current, explain
   that changing an approved spec needs `/sdd:reopen spec` and stop.
2. Gather input: the user's request/ticket text in $ARGUMENTS and the conversation, linked files,
   the parent epic spec (if any). If there is not enough to write a spec, ask the user targeted
   questions first (AskUserQuestion): problem, users, scope boundaries, success measures, NFR numbers.
3. Spawn the **sdd:spec-writer** agent (Agent tool, subagent_type `sdd:spec-writer`) with: item id,
   type, spec path, parent spec path, mode (`write` or `revise`), and the full request text plus
   any user answers (the agent cannot see this conversation — forward everything relevant).
4. Run `.sdd/sdd check-spec <ITEM>`. If the agent left **open questions**, ask the user each one
   with AskUserQuestion, write the answers into the spec (mark the question `Resolved: …`), and
   re-check. Fix remaining errors (re-spawn the agent in revise mode with the error list).
5. Run `.sdd/sdd gate spec <ITEM>`. Report: requirement/AC counts, warnings, gate result.
6. Next: `/sdd:critique` (story/epic) or `/sdd:plan` (chore) or `/sdd:spike` (spike).
