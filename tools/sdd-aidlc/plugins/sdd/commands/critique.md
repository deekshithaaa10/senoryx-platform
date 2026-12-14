---
description: Spec Critic — adversarially review the spec against the codebase, then resolve or have a human accept every critical/high finding; runs the critique gate
argument-hint: "[ITEM]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash(.sdd/sdd:*)", "Bash(git:*)", "Agent", "Task", "AskUserQuestion", "Skill"]
---

Arguments: $ARGUMENTS (ITEM defaults to the active item)


# /sdd:critique — Spec Critic

1. `.sdd/sdd status <ITEM>` — current stage must be `critique` (or re-running after a revise).
2. `.sdd/sdd scaffold critique <ITEM>` (creates `sdd/work/<ITEM>/critique.md` if missing; the
   critic replaces the example finding and updates existing ones on re-runs).
3. Spawn **sdd:spec-critic** (subagent_type `sdd:spec-critic`) with item id, spec path, critique
   path, parent spec path.
4. Present findings grouped by severity (critical/high first) with the suggested fixes.
5. For **each critical/high** finding ask the user (AskUserQuestion, one question per finding, up to
   4 per call): **Apply the fix** · **Accept the risk** · **Not an issue** · (Other).
   - Apply → collect all "apply" findings, spawn **sdd:spec-writer** in `revise` mode with the
     findings and fixes; then set each one `Status: resolved` + `Resolution: <what changed in the spec>`.
   - Accept → ask for the accepting person's name (default: `git config user.name`); set
     `Status: accepted`, `Accepted by: <name>`, `Resolution: <their reason>`.
   - Not an issue → `Status: resolved`, `Resolution: not an issue — <user's reason>`.
   Never accept or dismiss a finding without the user's answer. Medium/low: offer to batch-apply.
6. `.sdd/sdd check-spec <ITEM>` then `.sdd/sdd gate critique <ITEM>`. Loop until it passes.
7. Next: `/sdd:approve spec`.
