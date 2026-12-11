# sdd/ — specs, work items, evals

This project uses the `sdd` spec-driven + eval-driven workflow (Claude Code plugin `/sdd:*`).

- `specs/` — the living specs (source of truth). One file per epic/story/chore/spike, AC IDs inside.
- `work/<ID>/` — per-item working files: state.json (CLI-owned), critique.md, plan.md, trace.md, review.md, rca.md, gate logs.
- `evals/<suite>/` — golden datasets, baselines and eval runs for AI features.
- `metrics.md` — written by `/sdd:metrics`.

Test tagging: a test proves an acceptance criterion by carrying the qualified tag `<ITEM>.AC-<n>`
(e.g. `S3.AC-2`) in its name, docstring, or a comment directly above it.

CLI: `.sdd/sdd status --all`, `.sdd/sdd next`, `.sdd/sdd metrics`.
