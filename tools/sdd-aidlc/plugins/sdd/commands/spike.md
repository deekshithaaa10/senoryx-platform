---
description: Spike — run a timeboxed experiment to answer a question; records experiment notes and a findings decision (build / drop / investigate); a build decision creates a real story
argument-hint: "[\"<question>\"] [--findings] [ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:spike

1. No spike active and a question given → `.sdd/sdd new --type spike --title "<question>"`, then
   write the spike spec (question as REQ-1, decision evidence as AC-1, timebox) and
   `.sdd/sdd gate spec`.
2. Stage `experiment` → `.sdd/sdd scaffold experiment`; do the
   experiment (throwaway code is allowed in this stage only — keep it on a scratch branch or folder
   and say which); log every run with numbers; `.sdd/sdd gate experiment`.
3. Stage `findings` (or `--findings`) → run `.sdd/sdd scaffold findings`, fill `sdd/work/<ID>/findings.md` with
   `Decision: build | drop | investigate` and the evidence; ask the user to confirm the decision;
   `.sdd/sdd gate findings`.
4. Decision build → offer `/sdd:new story "<title>"` and seed its spec with the findings. Remind the
   user that spike code is not merged; the story re-implements it test-first.
