---
name: sdd-workflow
description: Overview of the spec-driven + eval-driven development workflow (/sdd:* commands) — which pipeline each work type follows (epic, story, bug, hotfix, chore, spike), what each stage's exit gate checks, and how specs, AC-tagged tests, evals and metrics fit together. Use when the user asks how the sdd workflow works, which command comes next, or how to start a new project with it.
---

# SDD/EDD workflow

Principles: the spec is the source of truth · tests before code · every defect closes a spec or
test gap · AI behaviour ships behind evals · gates are automated (`.sdd/sdd gate <stage>`) ·
measure escaped defects and coverage, not a raw bug count.

## Pipelines
| Type | Stages |
|---|---|
| epic | spec → critique → approve_spec → decompose → close (all child stories shipped) |
| story | spec → critique → approve_spec → plan → tests (red) → build (green) → eval* → review → ship |
| bug | triage → tests (red regression) → build → eval* → review → ship (+ spec gap closed) |
| hotfix | triage → build → review → ship → followup (regression test + spec update, mandatory) |
| chore | spec (invariants) → plan → tests (characterisation) → build → review → ship |
| spike | spec (question) → experiment → findings (build / drop / investigate) |
`*` eval runs only for items marked `ai` (AI/LLM behaviour).

## Commands
`/sdd:init` · `/sdd:new` · `/sdd:status` · `/sdd:next` · `/sdd:spec` · `/sdd:critique` ·
`/sdd:approve` · `/sdd:decompose` · `/sdd:plan` · `/sdd:tests` · `/sdd:build` · `/sdd:eval` ·
`/sdd:review` · `/sdd:ship` · `/sdd:triage` · `/sdd:spike` · `/sdd:reopen` · `/sdd:metrics`

## Gates (deterministic, run by the CLI)
| Stage | Passes when |
|---|---|
| spec | every REQ/BR/EC/ERR/NFR has ≥1 AC; every AC has Given/When/Then + Covers; no TBD/placeholders/open questions; ai → eval suite named |
| critique | all critical/high findings resolved (with Resolution) or accepted by a named human |
| approve_spec | human approval recorded; spec hash frozen (later edits force re-approval) |
| decompose | every epic AC covered by ≥1 child story AC (`Covers: E1.AC-n`) |
| plan | every AC in a task; Files in scope listed |
| tests | 100% of automated ACs have a tagged test; tagged tests fail; test files frozen |
| build | lint/typecheck/tests pass; every AC test passes; frozen tests unchanged; no out-of-scope files |
| eval | every suite meets thresholds; no regression vs baseline; no newly failing cases |
| review | no open critical/high findings; every AC has code in trace.md; still green; still in scope |
| ship | all stages passed; spec unchanged since approval; bug spec gaps closed; release recorded |
| triage | classification + bug ACs; spec_gap names `ITEM.AC-n`; eval_gap names a golden case |

## Recorded exceptions (always with a reason, visible in metrics)
`sdd allow-green AC-n` · `sdd accept-scope <file>` · `sdd accept-test-changes` · `sdd eval promote --force` ·
`sdd reopen <stage>` (counts as rework).

## Files
`.sdd/config.json` (commands, globs, enforcement) · `sdd/specs/` (living specs) ·
`sdd/work/<ID>/` (state.json, critique, plan, trace, review, rca, gate logs) ·
`sdd/evals/<suite>/` (golden set, baseline, runs) · `.sdd/events.jsonl` (metrics source).
