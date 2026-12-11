# Innoclique platform

AI-enabled, multi-tenant interview platform. Layout and golden rules: `README.md`. Architecture:
`docs/technical-design.md`. UI reference (a demo, not code to reuse): `docs/prototype/`.

The separate `aiexterview` app is reference only, for the voice and agent settings screens (decided
2026-12-02). It copies ElevenLabs, so do not reuse its code, logo, images, wording or pricing.

## Four developers, separate modules

Read `docs/team.md` before changing anything. It says who owns each module, service, table and spec.
- Ask who you are helping (Deekshitha, Suhas, Praneeth or Akhil) if it is not clear, and change only that person's modules.
- Never write to another owner's tables. Use their API or events, or the stand-in until it is ready.
- The AI interview (X1, S7) comes last. Do not start it before the other stories have shipped.

## Spec-driven + eval-driven workflow (sdd)

This project follows the `/sdd:*` workflow. Rules for every session:
- No production code without an approved spec (story/chore) or a triaged RCA (bug/hotfix). Start with `/sdd:new` or `/sdd:triage`.
- Acceptance criteria have IDs (`AC-n`); tests carry the qualified tag `<ITEM>.AC-n`. Tests come before code and must fail first.
- Gates are run by the CLI (`.sdd/sdd gate <stage>`), never declared passed by hand. Never edit `sdd/work/*/state.json`, `.sdd/*` (except config.json), or eval `baseline.json`.
- Do not weaken a test frozen at the red gate to make it pass; if the test is wrong, say so and get human agreement.
- AI behaviour ships behind evals: golden set in `sdd/evals/`, thresholds from the spec, regressions block.
- Every defect is classified (spec_gap | missing_test | implementation_error | environment | eval_gap) and closes its gap with a regression test (+ spec update / golden case).
- `.sdd/sdd status` shows where the active item is and what comes next.

## Running the workflow without the plugin

The toolkit is kept in `tools/sdd-aidlc/`. If `/sdd:<name>` is not available as a slash command:
- Read `tools/sdd-aidlc/plugins/sdd/commands/<name>.md` and follow its steps. Agent roles are in `agents/`, checklists in `skills/`.
- Replace `.sdd/sdd` with `python tools/sdd-aidlc/plugins/sdd/scripts/sdd.py` (`python3` on macOS/Linux). On Windows set `PYTHONUTF8=1` first.
- The edit-guard hooks are not active, so check an edit first with `... sdd.py can-edit <path>`.
- Approvals, accepted risks and test changes always need a person's answer.
- `.sdd/sdd` holds a machine-specific path. After moving or cloning the project, run `... sdd.py init --force`.
