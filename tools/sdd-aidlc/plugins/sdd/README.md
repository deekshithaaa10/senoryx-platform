# sdd — spec-driven + eval-driven AIDLC plugin

`/sdd:*` commands, role agents, skills and hooks for building new projects spec-first and eval-first:
structured specs with AC IDs, adversarial spec critique, human spec approval, AC-tagged tests that
must fail before code, a green gate with scope and test-tamper checks, AC→code→test traceability
review, golden-set evals with thresholds and baselines for AI features, root-cause triage that
closes spec/test gaps, and escaped-defect metrics. All gates run in the bundled `scripts/sdd.py`
CLI (Python 3.9+, no dependencies).

Start in a project with `/sdd:init`, then `/sdd:new story "<title>"`. Full guide: the repository
README and `docs/WALKTHROUGH.md`. Self-test: `tests/smoke_test.sh`.
