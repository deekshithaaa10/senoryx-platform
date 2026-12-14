---
name: root-cause-analysis
description: Method for triaging a defect in the sdd workflow — reproduce, find the mechanism with file:line evidence, explain why it escaped, classify (spec_gap, missing_test, implementation_error, environment, eval_gap), and close the gap permanently with bug ACs, a tagged failing regression test, a spec update or a golden case. Loaded by the rca-analyst agent.
---

# Root-cause analysis that closes the gap

## Steps
1. Reproduce with the smallest input; if you cannot reproduce, say so and gather more evidence
   (environment, data, version) before classifying.
2. Mechanism: walk the code path; cite `file:line` for the faulty line(s). Ask "why" until you reach
   a decision someone made (a missing rule, an untested branch, a config difference).
3. Why it escaped — check in this order and stop at the first gap:
   a. Does the related spec state the correct behaviour? No → **spec_gap**
   b. Is there a test tagged to that AC that would fail on this input? No → **missing_test**
   c. Is it AI output on an input type the golden set does not represent? → **eval_gap**
   d. Does it only happen in a particular environment/config/data/dependency version? → **environment**
   e. Otherwise → **implementation_error** (explain why the existing test did not catch it — often
      it means (b) is really true at a different level).
4. Close the gap:
   | Class | Closing action (gate-checked) |
   |---|---|
   | spec_gap | new/changed AC in the related spec (`Spec update: S3.AC-7`) + regression test tagged `B7.AC-1 S3.AC-7` |
   | missing_test | regression test tagged with the bug AC (and the existing spec AC) |
   | implementation_error | regression test + note which test level was missing |
   | environment | test or check that pins the environment assumption (config validation, startup check, contract test) |
   | eval_gap | failing input added as a golden case (`Golden case: suite/case-id`) + eval rerun |
5. Bug ACs describe the correct behaviour (not the bug): Given the triggering condition, When the
   action, Then the correct outcome.

## Escaped vs internal
Defects found after a release are created with `--escaped --release <version>`; they drive the
escaped-defects-per-release metric. Defects found before release are normal bugs.

## Hotfix
Fix first (triage → build → review → ship), then the **followup** stage is mandatory: the
regression test and spec update must land before the hotfix item closes.
