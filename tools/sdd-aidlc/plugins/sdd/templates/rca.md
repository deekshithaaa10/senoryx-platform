---
id: ${id}
title: ${title}
type: ${type}
related: ${related}
escaped: ${escaped}
found_in_release: ${release}
ai: ${ai}
created: ${date}
---

# ${id} — ${title}

> Every defect points to a spec gap or a missing test; the fix closes that gap permanently.
> Exit gate (`sdd gate triage`): classification set, bug ACs with Given/When/Then,
> spec_gap → names the spec AC that closes it, eval_gap → names the golden case.

## Report
- Observed: {{what happened}}
- Expected: {{what should have happened, citing the spec AC if one exists}}
- Environment / version: {{where it was seen}}
- Evidence: {{logs, request ids, screenshots — paths, not secrets}}

## Reproduction
{{Minimal steps or input that triggers it.}}

## Root cause
- Classification: {{spec_gap | missing_test | implementation_error | environment | eval_gap}}
- Why it happened: {{the defect mechanism, with file:line}}
- Why it escaped: {{which spec/test/eval/review should have caught it and why it did not}}
- Spec update: {{for spec_gap: <ITEM>.AC-n, the new or changed AC in that item's spec, e.g. S3.AC-7; otherwise "none"}}
- Golden case: {{for eval_gap: <suite>/<case-id>; otherwise "none"}}

## Acceptance criteria
### AC-1: {{correct behaviour}}
- Given {{the triggering condition}}
- When {{the action}}
- Then {{the correct outcome}}
- Test level: unit

## Files in scope
- {{path/or/glob/**}}

## Fix notes
{{Filled during build: what changed and why it is the smallest correct fix.}}
