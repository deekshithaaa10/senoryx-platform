# Walkthrough — a new project from zero

```text
/sdd:init                                   # detects stack, confirms test/lint/junit commands, adds CLAUDE.md rules
/sdd:new story "Upload invoices"            # S1 created, active, spec stub in sdd/specs/S1-upload-invoices.md
/sdd:spec  <paste the ticket / idea>        # spec-writer fills it; open questions asked; gate spec
/sdd:critique                               # spec-critic findings; you apply/accept/dismiss each critical/high
/sdd:approve spec                           # you approve by name; spec hash frozen
/sdd:plan                                   # tasks per AC + files in scope
/sdd:tests                                  # AC-tagged tests (S1.AC-n) written; all fail -> red gate
/sdd:build                                  # coder until green; scope + tamper checks
/sdd:review                                 # trace.md AC->code->test + findings; fix loop
/sdd:ship --release v0.1.0                  # final gate + release notes (no push without you)
```

AI feature: `/sdd:new story "Extract invoice fields" --ai` → the spec's Eval section names the suite
and thresholds → after build, `/sdd:eval` builds the golden set, runs it, and blocks on any metric
below threshold or any regression → `/sdd:eval promote invoice` sets the baseline.

Bug found after release:
```text
/sdd:triage "totals off by one cent on EUR invoices" --related S1 --escaped --release v0.1.0
# rca-analyst: reproduce, mechanism file:line, classify (e.g. spec_gap), propose S1.AC-9
/sdd:tests      # regression test tagged B1.AC-1 S1.AC-9, red
/sdd:build  →  /sdd:review  →  /sdd:ship --release v0.1.1   # ship blocks until S1.AC-9 exists with a test
/sdd:metrics    # v0.1.0: 1 escaped defect, root cause spec_gap
```

Epic: `/sdd:new epic "Billing"` → spec → critique → approve → `/sdd:decompose` (child stories whose
ACs cover every epic AC) → each story runs its own pipeline → `/sdd:ship` on the epic closes it.

Escape hatches (all recorded with a reason and visible in release notes/metrics):
`sdd allow-green`, `sdd accept-scope`, `sdd accept-test-changes`, `sdd eval promote --force`, `/sdd:reopen`.
