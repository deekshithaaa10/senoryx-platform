#!/usr/bin/env bash
# End-to-end smoke test for the sdd CLI: drives a story, an AI story with evals, an escaped
# spec-gap bug, a hotfix and an epic through their gates in a throwaway git project, including
# the adversarial cases (vacuous tests, tampered tests, out-of-scope edits, eval regression,
# unclosed spec gap, placeholders in a spec, TBD inside a code fence).
# Usage: tests/smoke_test.sh   (exit 0 = all assertions passed)
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SDD="python3 $HERE/scripts/sdd.py"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/sdd-smoke.XXXXXX")"
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "  ok   $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL $1"; }
expect() { # expect <exit-code> <label> <cmd...>
  local want=$1 label=$2; shift 2
  out="$("$@" 2>&1)"; rc=$?
  if [ "$rc" = "$want" ]; then ok "$label"; else bad "$label (exit $rc, want $want)"; echo "$out" | sed 's/^/       /' | head -25; fi
}
contains() { if echo "$out" | grep -q -- "$2"; then ok "$1"; else bad "$1 (missing: $2)"; echo "$out" | sed 's/^/       /' | head -15; fi; }

cd "$WORK"
git init -q -b main . && git config user.email t@t && git config user.name t
mkdir -p src tests reports
cat > run_tests.py <<'EOF'
import sys, unittest, xml.etree.ElementTree as ET
suite = unittest.defaultTestLoader.discover("tests")
def walk(s):
    for t in s:
        if isinstance(t, unittest.TestSuite): yield from walk(t)
        else: yield t
ids = [t.id() for t in walk(suite)]
res = unittest.TextTestRunner(verbosity=0, stream=open("/dev/null", "w")).run(suite)
root = ET.Element("testsuite")
bad = {t.id(): "failure" for t, _ in res.failures} | {t.id(): "error" for t, _ in res.errors}
for tid in ids:
    if tid.startswith("unittest.loader"):
        tc = ET.SubElement(root, "testcase", name=tid, classname="loader"); ET.SubElement(tc, "error"); continue
    cls, name = tid.rsplit(".", 1)
    tc = ET.SubElement(root, "testcase", name=name, classname=cls)
    if tid in bad: ET.SubElement(tc, bad[tid])
ET.ElementTree(root).write("reports/junit.xml")
sys.exit(0 if res.wasSuccessful() else 1)
EOF
printf 'def add(a, b):\n    raise NotImplementedError\n' > src/calc.py
touch src/__init__.py
echo "reports/" > .gitignore
git add -A && git commit -qm base

echo "== init"
expect 0 "init" $SDD init --test "python3 run_tests.py" --junit reports/junit.xml --source "src/**" --tests "tests/**"
expect 0 "doctor ok" .sdd/sdd doctor
git add -A && git commit -qm sdd-init

echo "== story S1"
expect 0 "new story" .sdd/sdd new --type story --title "Add numbers"
SPEC=$(ls sdd/specs/S1-*.md)
expect 1 "template spec fails gate (placeholders)" .sdd/sdd gate spec
contains "placeholder reported" "placeholder"
cat > "$SPEC" <<'EOF'
---
id: S1
title: Add numbers
type: story
ai: false
---
## 1. Context
Callers need to add two integers.
```text
TBD inside a fence must not count
```
## 2. Scope
### In scope
- add()
### Out of scope
- floats
## 5. Business rules
- **BR-1**: Only integers are accepted — ACs: AC-2
## 6. Requirements
- **REQ-1**: add(a, b) returns a + b — ACs: AC-1
## 8. Error handling
- **ERR-1**: non-integer input raises TypeError — ACs: AC-2
## 10. Acceptance criteria
### AC-1: adds two integers
- Covers: REQ-1
- Given two integers 2 and 3
- When add is called
- Then it returns 5
- Test level: unit
### AC-2: rejects non-integers
- Covers: BR-1, ERR-1
- Given a string argument
- When add is called
- Then TypeError is raised
- Test level: unit
## 12. Open questions
- None
EOF
expect 0 "spec gate passes (fenced TBD ignored)" .sdd/sdd gate spec
printf '\n- **EC-1**: overflow never happens\n' >> "$SPEC"
expect 1 "check-spec flags requirement without AC" .sdd/sdd check-spec
contains "EC-1 has no AC reported" "EC-1 has no acceptance criterion"
python3 - "$SPEC" <<'EOF'
import sys; p=sys.argv[1]; s=open(p).read().replace("\n- **EC-1**: overflow never happens\n",""); open(p,"w").write(s)
EOF
expect 1 "approve before critique refused" .sdd/sdd approve spec --by "Ann"
cat > sdd/work/S1/critique.md <<'EOF'
### F-1 [high] AC-2 does not say which argument
- Status: open
### F-2 [low] wording
- Status: open
EOF
expect 1 "critique gate fails on open high" .sdd/sdd gate critique
sed -i.bak 's/- Status: open/- Status: accepted/' sdd/work/S1/critique.md && rm -f sdd/work/S1/critique.md.bak
expect 1 "accepted without a name fails" .sdd/sdd gate critique
printf '### F-1 [high] AC-2 does not say which argument\n- Status: resolved\n- Resolution: either argument; AC-2 wording updated\n' > sdd/work/S1/critique.md
expect 0 "critique gate passes" .sdd/sdd gate critique
expect 0 "approve spec" .sdd/sdd approve spec --by "Ann"
printf '## Tasks\n1. T1 implement add · ACs: AC-1\n' > sdd/work/S1/plan.md
expect 1 "plan missing AC-2 and scope fails" .sdd/sdd gate plan
printf '## Tasks\n1. T1 implement add · ACs: AC-1, AC-2\n## Files in scope\n- `src/**`\n' > sdd/work/S1/plan.md
expect 0 "plan gate passes" .sdd/sdd gate plan
echo "== red gate"
expect 1 "tests gate fails with no tagged tests" .sdd/sdd gate tests
cat > tests/test_calc.py <<'EOF'
import unittest
from src.calc import add

class TestAdd(unittest.TestCase):
    def test_adds(self):
        """S1.AC-1"""
        self.assertEqual(add(2, 3), 5)

    # S1.AC-2
    def test_rejects_strings(self):
        with self.assertRaises(TypeError):
            add("2", 3)
EOF
touch tests/__init__.py
expect 0 "tests gate passes (red)" .sdd/sdd gate tests
echo "== green gate"
printf 'def add(a, b):\n    if not isinstance(a, int) or not isinstance(b, int):\n        raise TypeError("ints only")\n    return a + b\n' > src/calc.py
echo "x = 1" > stray.py
expect 1 "build fails on out-of-scope file" .sdd/sdd gate build
contains "stray.py flagged" "out-of-scope change: stray.py"
rm stray.py
sed -i.bak 's/self.assertEqual(add(2, 3), 5)/self.assertTrue(True)/' tests/test_calc.py && rm -f tests/test_calc.py.bak
expect 1 "build fails when frozen test is weakened" .sdd/sdd gate build
contains "tamper detected" "frozen at the red gate were modified"
sed -i.bak 's/self.assertTrue(True)/self.assertEqual(add(2, 3), 5)/' tests/test_calc.py && rm -f tests/test_calc.py.bak
expect 0 "build gate passes" .sdd/sdd gate build
expect 0 "eval stage skipped (not ai) -> status" .sdd/sdd status
contains "eval skipped" "eval          skipped"
echo "== review + ship"
expect 1 "review gate fails without review.md" .sdd/sdd gate review
printf '### F-1 [critical] no input validation\n- Status: open\n' > sdd/work/S1/review.md
expect 1 "review blocks on open critical" .sdd/sdd gate review
printf '## Verdict\napprove\n### F-1 [low] naming\n- Status: open\n' > sdd/work/S1/review.md
expect 1 "review fails: code column empty" .sdd/sdd gate review
contains "code column" "no code reference"
python3 - <<'EOF'
p="sdd/work/S1/trace.md"; s=open(p).read().replace("(reviewer to fill)","`src/calc.py:2`"); open(p,"w").write(s)
EOF
expect 0 "review gate passes" .sdd/sdd gate review
expect 1 "ship needs release" .sdd/sdd gate ship
expect 0 "ship" .sdd/sdd gate ship --release v1.0
git add -A && git commit -qm S1

echo "== escaped spec-gap bug B1"
expect 0 "new escaped bug" .sdd/sdd new --type bug --title "add accepts bool" --related S1 --escaped --release v1.0
expect 1 "triage fails on template" .sdd/sdd gate triage
cat > sdd/work/B1/rca.md <<'EOF'
---
id: B1
type: bug
related: S1
---
## Root cause
- Classification: spec_gap
- Why it happened: bool is a subclass of int
- Spec update: S1.AC-3
## Acceptance criteria
### AC-1: booleans are rejected
- Given True as an argument
- When add is called
- Then TypeError is raised
- Test level: unit
## Files in scope
- `src/calc.py`
EOF
expect 0 "triage gate passes" .sdd/sdd gate triage
cat >> tests/test_calc.py <<'EOF'

class TestBool(unittest.TestCase):
    def test_rejects_bool(self):
        """B1.AC-1 and S1.AC-3"""
        with self.assertRaises(TypeError):
            add(True, 1)
EOF
expect 0 "bug red gate" .sdd/sdd gate tests
sed -i.bak 's/not isinstance(a, int) or not isinstance(b, int)/type(a) is not int or type(b) is not int/' src/calc.py && rm -f src/calc.py.bak
expect 0 "bug build gate" .sdd/sdd gate build
printf '### F-1 [low] ok\n- Status: open\n' > sdd/work/B1/review.md
python3 - <<'EOF'
p="sdd/work/B1/trace.md"; s=open(p).read().replace("(reviewer to fill)","`src/calc.py:2`"); open(p,"w").write(s)
EOF
expect 0 "bug review" .sdd/sdd gate review
expect 1 "bug ship blocked: spec gap not closed" .sdd/sdd gate ship --release v1.1
contains "gap not closed" "spec gap not closed"
python3 - "$SPEC" <<'EOF'
import sys; p=sys.argv[1]; s=open(p).read().replace("## 12. Open questions",
"### AC-3: rejects booleans\n- Covers: BR-1\n- Given True\n- When add is called\n- Then TypeError is raised\n- Test level: unit\n## 12. Open questions")
open(p,"w").write(s)
EOF
expect 0 "bug ships once S1 spec has AC-3 + tagged test" .sdd/sdd gate ship --release v1.1
git add -A && git commit -qm B1

echo "== AI story with eval"
expect 0 "new ai story" .sdd/sdd new --type story --title "Extract invoice" --ai
expect 0 "eval init" .sdd/sdd eval init invoice
cat > sdd/evals/invoice/suite.json <<'EOF'
{"name":"invoice","predict":{"command":"python3 predict.py {input}","timeout_s":30},
 "fields":{"vendor":{"match":"normalized"},"total":{"match":"number","tolerance":0.01,"weight":2},"date":{"match":"date"}},
 "thresholds":{"overall_accuracy":0.9,"field_accuracy":{"total":1.0},"max_regression":0.0,"max_cost_per_case_usd":0.01,"block_new_case_failures":true}}
EOF
cat > predict.py <<'EOF'
import json, sys, os
d = json.load(open(sys.argv[1]))
mode = os.environ.get("PRED_MODE", "good")
out = {"vendor": d["v"].upper(), "total": str(d["t"]), "date": d["d"], "_meta": {"cost_usd": 0.002}}
if mode == "bad" and d["v"] == "acme": out["total"] = "0"
print(json.dumps(out))
EOF
for i in 1 2 3; do
  .sdd/sdd eval add-case invoice --id c$i --input "{\"v\": \"acme$i\", \"t\": 1$i.5, \"d\": \"2026-01-0$i\"}" --expected "{\"vendor\": \"Acme$i\", \"total\": 1$i.50, \"date\": \"0$i/01/2026\"}" >/dev/null
done
.sdd/sdd eval add-case invoice --id c4 --input '{"v": "acme", "t": 9, "d": "2026-02-01"}' --expected '{"vendor": "acme", "total": 9, "date": "2026-02-01"}' >/dev/null
expect 2 "duplicate case id refused" .sdd/sdd eval add-case invoice --id c1 --expected '{}'
expect 0 "eval run passes" .sdd/sdd eval run invoice
expect 0 "promote baseline" .sdd/sdd eval promote invoice
PRED_MODE=bad .sdd/sdd eval run invoice > /dev/null 2>&1; rc=$?
[ $rc = 1 ] && ok "regression run fails gate" || bad "regression run should fail (got $rc)"
out=$(.sdd/sdd eval report invoice); contains "newly failing case reported" "passed in baseline and fail now: c4"
out=$(.sdd/sdd can-edit sdd/evals/invoice/baseline.json --json); contains "baseline edit denied" '"deny"'
.sdd/sdd active S1 >/dev/null; out=$(.sdd/sdd can-edit src/calc.py --json); contains "source edit after ship -> blocked (no stage)" '"deny"'
.sdd/sdd active S2 >/dev/null; out=$(.sdd/sdd can-edit src/calc.py --json); contains "source edit at spec stage denied" '"deny"'
out=$(.sdd/sdd can-edit sdd/specs/x.md --json); contains "spec edit allowed" '"allow"'
out=$(.sdd/sdd can-edit sdd/work/S1/state.json --json); contains "state.json edit denied" '"deny"'
out=$(.sdd/sdd can-edit README.md --json); contains "unclassified file allowed" '"allow"'

echo "== epic decomposition"
expect 0 "new epic" .sdd/sdd new --type epic --title "Billing"
python3 - <<'EOF'
import glob
p=glob.glob("sdd/specs/E1-*.md")[0]
open(p,"w").write("""---
id: E1
title: Billing
type: epic
---
## 6. Requirements
- **REQ-1**: invoices can be created — ACs: AC-1
- **REQ-2**: invoices can be paid — ACs: AC-2
## 10. Acceptance criteria
### AC-1: create
- Covers: REQ-1
- Given a customer
- When an invoice is created
- Then it is stored
- Test level: e2e
### AC-2: pay
- Covers: REQ-2
- Given an invoice
- When it is paid
- Then it is closed
- Test level: e2e
""")
EOF
expect 0 "child story" .sdd/sdd new --type story --title "Create invoice" --parent E1
python3 - <<'EOF'
import glob
p=glob.glob("sdd/specs/S3-*.md")[0]
open(p,"w").write("""---
id: S3
title: Create invoice
type: story
parent: E1
---
## 6. Requirements
- **REQ-1**: create — ACs: AC-1
## 10. Acceptance criteria
### AC-1: create
- Covers: REQ-1, E1.AC-1, E1.AC-9
- Given a customer
- When create
- Then stored
- Test level: unit
""")
EOF
expect 1 "child covering a non-existent epic AC is flagged" .sdd/sdd check-spec S3
contains "bad parent AC" "not an AC of parent E1"
.sdd/sdd active E1 >/dev/null
printf '### F-1 [low] fine\n- Status: open\n' > sdd/work/E1/critique.md
.sdd/sdd gate spec >/dev/null; .sdd/sdd gate critique >/dev/null; .sdd/sdd approve spec --by Ann >/dev/null
expect 1 "decompose fails: E1.AC-2 uncovered" .sdd/sdd gate decompose
contains "uncovered epic AC" "E1.AC-2 is not covered"


echo "== hooks"
HK="$HERE/scripts/hooks"
.sdd/sdd active S2 >/dev/null
out=$(echo "{\"cwd\":\"$WORK\",\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$WORK/src/calc.py\"}}" | python3 "$HK/guard_edit.py")
contains "edit hook denies source at spec stage" '"permissionDecision": "deny"'
out=$(echo "{\"cwd\":\"$WORK\",\"tool_input\":{\"file_path\":\"$WORK/sdd/specs/x.md\"}}" | python3 "$HK/guard_edit.py")
[ -z "$out" ] && ok "edit hook silent on allowed spec edit" || bad "edit hook should be silent: $out"
out=$(echo "{\"cwd\":\"/tmp\",\"tool_input\":{\"file_path\":\"/tmp/nowhere.py\"}}" | python3 "$HK/guard_edit.py"); rc=$?
[ -z "$out" ] && [ $rc = 0 ] && ok "edit hook no-op outside sdd projects" || bad "hook outside project: rc=$rc out=$out"
out=$(echo 'not json' | python3 "$HK/guard_edit.py"); rc=$?
[ $rc = 0 ] && ok "edit hook fails open on bad input" || bad "hook bad input rc=$rc"
out=$(echo "{\"cwd\":\"$WORK\",\"tool_input\":{\"command\":\"echo {} > sdd/work/S1/state.json\"}}" | python3 "$HK/guard_bash.py")
contains "bash hook denies shell write to state.json" '"deny"'
out=$(echo "{\"cwd\":\"$WORK\",\"tool_input\":{\"command\":\"git commit -m x --no-verify\"}}" | python3 "$HK/guard_bash.py")
contains "bash hook denies --no-verify" '"deny"'
out=$(echo "{\"cwd\":\"$WORK\",\"tool_input\":{\"command\":\"git push origin feature\"}}" | python3 "$HK/guard_bash.py")
contains "bash hook asks before push of unshipped item" '"ask"'
out=$(echo "{\"cwd\":\"$WORK\",\"tool_input\":{\"command\":\".sdd/sdd gate spec\"}}" | python3 "$HK/guard_bash.py")
[ -z "$out" ] && ok "bash hook allows the sdd CLI" || bad "bash hook blocked CLI: $out"
S2SPEC=$(ls sdd/specs/S2-*.md)
out=$(echo "{\"cwd\":\"$WORK\",\"tool_input\":{\"file_path\":\"$WORK/$S2SPEC\"}}" | python3 "$HK/post_edit.py")
contains "post-edit hook reports spec errors" "gate error"
out=$(echo "{\"cwd\":\"$WORK\"}" | python3 "$HK/session_start.py")
contains "session-start briefing names active item" "Active item S2"
out=$(echo "{\"cwd\":\"$WORK\"}" | python3 "$HK/stop_check.py"); rc=$?
[ $rc = 0 ] && ok "stop hook exits 0" || bad "stop hook rc=$rc"

echo "== scaffold + vacuous red test + hotfix"
expect 0 "scaffold plan" .sdd/sdd scaffold plan S2
[ -f sdd/work/S2/plan.md ] && ok "plan.md created" || bad "plan.md missing"
expect 0 "new chore" .sdd/sdd new --type chore --title "Refactor calc"
CSPEC=$(ls sdd/specs/C1-*.md)
cat > "$CSPEC" <<'SPEC'
---
id: C1
title: Refactor calc
type: chore
---
## 6. Requirements
- **REQ-1**: behaviour of add is unchanged — ACs: AC-1
## 10. Acceptance criteria
### AC-1: add still works
- Covers: REQ-1
- Given 1 and 1
- When add is called
- Then 2 is returned
- Test level: unit
SPEC
.sdd/sdd gate spec >/dev/null
printf '## Tasks\n1. T1 tidy · ACs: AC-1\n## Files in scope\n- `src/calc.py`\n' > sdd/work/C1/plan.md
.sdd/sdd gate plan >/dev/null
cat > tests/test_chore.py <<'PY'
import unittest
from src.calc import add

class TestChore(unittest.TestCase):
    def test_still_adds(self):
        """C1.AC-1"""
        self.assertEqual(add(1, 1), 2)
PY
expect 1 "characterisation test green before change fails red gate" .sdd/sdd gate tests
contains "vacuous/green reported" "already pass before implementation"
expect 0 "allow-green with reason" .sdd/sdd allow-green AC-1 --reason "characterisation test: behaviour exists by design"
expect 0 "chore red gate passes with recorded exception" .sdd/sdd gate tests
git add -A && git commit -qm chore-tests
expect 0 "new hotfix" .sdd/sdd new --type hotfix --title "add crashes on None" --related S1
cat > sdd/work/H1/rca.md <<'RCA'
---
id: H1
type: hotfix
related: S1
---
## Root cause
- Classification: missing_test
- Why it happened: None is not rejected explicitly
## Acceptance criteria
### AC-1: None is rejected with TypeError
- Given None as an argument
- When add is called
- Then TypeError is raised
- Test level: unit
## Files in scope
- `src/calc.py`
RCA
expect 0 "hotfix triage" .sdd/sdd gate triage
expect 0 "hotfix build passes without regression test yet" .sdd/sdd gate build
printf '### F-1 [low] fine\n- Status: open\n' > sdd/work/H1/review.md
python3 - <<'PY'
p="sdd/work/H1/trace.md"; s=open(p).read().replace("(reviewer to fill)","`src/calc.py:2`"); open(p,"w").write(s)
PY
expect 0 "hotfix review" .sdd/sdd gate review
expect 0 "hotfix ship" .sdd/sdd gate ship --release v1.2
expect 1 "hotfix followup blocks without regression test" .sdd/sdd gate followup
cat >> tests/test_calc.py <<'PY'

class TestNone(unittest.TestCase):
    # H1.AC-1
    def test_rejects_none(self):
        with self.assertRaises(TypeError):
            add(None, 1)
PY
expect 0 "hotfix followup passes with regression test" .sdd/sdd gate followup
git add -A && git commit -qm hotfix

echo "== metrics"
expect 0 "metrics" .sdd/sdd metrics --write
contains "escaped defect counted for v1.0" "| v1.0 | 1 | 1 | 1 | 100% |"
contains "spec_gap root cause" "spec_gap"

echo
echo "smoke: $PASS passed, $FAIL failed   (workdir: $WORK)"
[ "$FAIL" = 0 ] && { cd / && rm -rf "$WORK" 2>/dev/null || true; }
exit $([ "$FAIL" = 0 ] && echo 0 || echo 1)
