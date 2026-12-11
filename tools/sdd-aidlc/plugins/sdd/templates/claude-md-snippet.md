## Spec-driven + eval-driven workflow (sdd)

This project follows the `/sdd:*` workflow. Rules for every session:
- No production code without an approved spec (story/chore) or a triaged RCA (bug/hotfix). Start with `/sdd:new` or `/sdd:triage`.
- Acceptance criteria have IDs (`AC-n`); tests carry the qualified tag `<ITEM>.AC-n`. Tests come before code and must fail first.
- Gates are run by the CLI (`.sdd/sdd gate <stage>`), never declared passed by hand. Never edit `sdd/work/*/state.json`, `.sdd/*` (except config.json), or eval `baseline.json`.
- Do not weaken a test frozen at the red gate to make it pass; if the test is wrong, say so and get human agreement.
- AI behaviour ships behind evals: golden set in `sdd/evals/`, thresholds from the spec, regressions block.
- Every defect is classified (spec_gap | missing_test | implementation_error | environment | eval_gap) and closes its gap with a regression test (+ spec update / golden case).
- `.sdd/sdd status` shows where the active item is and what comes next.
