"""Work items, the per-type stage machine, and the deterministic gate for every stage.

A gate returns GateResult(passed, errors, warnings, evidence). Only `record_gate` moves a stage
to 'passed'; commands and agents never edit state.json by hand.
"""
from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from . import evals, spec as specmod, trace as tracemod
from .common import (SddError, TEMPLATES, append_event, file_hash, find_section, h2_sections,
                     list_items, load_pipelines, load_state, matches_any, now, read_json, rel,
                     save_state, stamp, unfenced_lines, work_dir, write_json)

DONE = ("passed", "skipped")


@dataclass
class GateResult:
    passed: bool = True
    errors: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    evidence: dict = field(default_factory=dict)

    def fail(self, msg):
        self.passed = False
        self.errors.append(msg)

    def warn(self, msg):
        self.warnings.append(msg)


# ---------------------------------------------------------------- items

def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:48] or "item"


def _render(template: str, values: dict) -> str:
    text = (TEMPLATES / template).read_text(encoding="utf-8")
    for k, v in values.items():
        text = text.replace("${" + k + "}", str(v))
    return text


def new_item(root: Path, cfg: dict, typ: str, title: str, parent: str | None = None, ai: bool = False,
             escaped: bool = False, release: str | None = None, related: str | None = None) -> dict:
    pipes = load_pipelines()
    if typ not in pipes["types"]:
        raise SddError(f"unknown type '{typ}' (one of {sorted(pipes['types'])})", 2)
    if parent:
        parent = parent.upper()
        pst = load_state(root, cfg, parent)
        if pst["type"] != "epic" and typ in ("story", "chore", "spike"):
            raise SddError(f"parent {parent} is a {pst['type']}, not an epic", 2)
        ai = ai or bool(pst.get("ai"))
    tdef = pipes["types"][typ]
    counter_p = root / ".sdd" / "counter.json"
    counters = read_json(counter_p, {}) or {}
    n = int(counters.get(tdef["prefix"], 0)) + 1
    counters[tdef["prefix"]] = n
    write_json(counter_p, counters)
    iid = f"{tdef['prefix']}{n}"
    wd = work_dir(root, cfg, iid)
    wd.mkdir(parents=True, exist_ok=True)
    values = {"id": iid, "title": title, "type": typ, "parent": parent or "", "ai": str(bool(ai)).lower(),
              "date": now()[:10], "related": related or "", "release": release or "",
              "escaped": str(bool(escaped)).lower()}
    if tdef["doc"] == "rca":
        doc = wd / "rca.md"
        doc.write_text(_render("rca.md", values), encoding="utf-8")
    else:
        sp = root / cfg["paths"]["specs"]
        sp.mkdir(parents=True, exist_ok=True)
        doc = sp / f"{iid}-{slugify(title)}.md"
        doc.write_text(_render("spike.md" if typ == "spike" else "spec.md", values), encoding="utf-8")
    stages = {}
    for s in tdef["stages"]:
        cond = pipes["stages"][s].get("conditional")
        stages[s] = {"status": "skipped" if cond == "ai" and not ai else "pending"}
    st = {"id": iid, "type": typ, "title": title, "ai": bool(ai), "parent": parent, "children": [],
          "related": related, "escaped": bool(escaped), "found_in_release": release,
          "doc": rel(root, doc), "created_at": now(), "stages": stages, "approvals": {},
          "allow_green": {}, "accepted_scope": {}, "test_hashes": {}}
    save_state(root, cfg, st)
    if parent:
        pst = load_state(root, cfg, parent)
        pst.setdefault("children", []).append(iid)
        save_state(root, cfg, pst)
    set_active(root, iid)
    append_event(root, {"type": "item_created", "item": iid, "item_type": typ, "ai": bool(ai),
                        "parent": parent, "escaped": bool(escaped), "release": release})
    return st


def set_active(root: Path, iid: str | None) -> None:
    (root / ".sdd" / "active").write_text((iid or "") + "\n", encoding="utf-8")


def current_stage(st: dict) -> str | None:
    for s, v in st["stages"].items():
        if v["status"] not in DONE and v["status"] != "cancelled":
            return s
    return None


def stage_info(stage: str) -> dict:
    return load_pipelines()["stages"][stage]


def doc_path(root: Path, st: dict) -> Path:
    return root / st["doc"]


def spec_doc_for(root: Path, cfg: dict, iid: str) -> dict:
    st = load_state(root, cfg, iid)
    p = doc_path(root, st)
    if not p.exists():
        raise SddError(f"{iid}: document {st['doc']} is missing", 2)
    return specmod.parse_doc(p)


# ---------------------------------------------------------------- shell + git

def run_cmd(root: Path, cmd: str, log: Path, timeout: int = 3600) -> int:
    log.parent.mkdir(parents=True, exist_ok=True)
    try:
        cp = subprocess.run(cmd, shell=True, cwd=str(root), capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        log.write_text(f"$ {cmd}\nTIMEOUT after {timeout}s\n", encoding="utf-8")
        return 124
    log.write_text(f"$ {cmd}\nexit {cp.returncode}\n--- stdout\n{cp.stdout}\n--- stderr\n{cp.stderr}\n", encoding="utf-8")
    return cp.returncode


def changed_files(root: Path, base: str) -> list[str] | None:
    def git(*a):
        return subprocess.run(["git", *a], cwd=str(root), capture_output=True, text=True)
    if git("rev-parse", "--is-inside-work-tree").returncode != 0:
        return None
    top = Path(git("rev-parse", "--show-toplevel").stdout.strip())
    mb = git("merge-base", "HEAD", base)
    ref = mb.stdout.strip() if mb.returncode == 0 and mb.stdout.strip() else "HEAD"
    files = set()
    d = git("diff", "--name-only", ref)
    if d.returncode == 0:
        files |= {x for x in d.stdout.splitlines() if x}
    u = git("ls-files", "--others", "--exclude-standard")
    if u.returncode == 0:
        files |= {x for x in u.stdout.splitlines() if x}
    out = []
    for f in files:
        absf = (top / f).resolve()
        try:
            out.append(absf.relative_to(root.resolve()).as_posix())
        except ValueError:
            continue
    return sorted(out)


# ---------------------------------------------------------------- critique / review finding parser

FIND_RE = re.compile(r"^###\s+(F-\d+)\s*\[(\w+)\]\s*(.*)$")


def parse_findings(path: Path) -> list[dict]:
    out, cur = [], None
    if not path.exists():
        return out
    for n, line in unfenced_lines(path.read_text(encoding="utf-8")):
        m = FIND_RE.match(line)
        if m:
            cur = {"id": m.group(1), "severity": m.group(2).lower(), "title": m.group(3).strip(), "line": n,
                   "status": "open", "accepted_by": "", "resolution": ""}
            out.append(cur)
            continue
        if line.startswith("#"):
            cur = None
            continue
        if cur is not None:
            mm = re.match(r"^\s*[-*]\s*\**(Status|Accepted by|Resolution)\**\s*:\s*(.*)$", line, re.I)
            if mm:
                key = mm.group(1).lower().replace(" ", "_")
                val = mm.group(2).strip().strip("*").strip()
                cur[key] = val.lower().split()[0] if key == "status" and val else val
    return out


def check_findings(res: GateResult, findings: list[dict], block_on: list[str], label: str) -> None:
    for f in findings:
        if f["severity"] not in block_on:
            if f["status"] == "open":
                res.warn(f"{label} {f['id']} [{f['severity']}] still open: {f['title']}")
            continue
        if f["status"] == "resolved":
            if not f["resolution"] or f["resolution"].startswith("{{"):
                res.fail(f"{label} {f['id']} is marked resolved but has no 'Resolution:' text")
        elif f["status"] == "accepted":
            if not f["accepted_by"] or f["accepted_by"].startswith("{{"):
                res.fail(f"{label} {f['id']} is accepted without 'Accepted by: <human name>'")
        else:
            res.fail(f"{label} {f['id']} [{f['severity']}] is {f['status']}: {f['title']}")


# ---------------------------------------------------------------- the gates

def _doc_errors(res: GateResult, findings: list[dict], path: str) -> None:
    for x in findings:
        msg = f"{path}:{x['line']}: {x['msg']}"
        (res.fail if x["severity"] == "error" else res.warn)(msg)


def gate_spec(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    doc = specmod.parse_doc(doc_path(root, st))
    parent = spec_doc_for(root, cfg, st["parent"]) if st.get("parent") else None
    _doc_errors(res, specmod.validate_spec(doc, parent, st["type"]), st["doc"])
    res.evidence = {"acs": len(doc["acs"]), "requirements": len(doc["items"]),
                    "spec_hash": file_hash(doc_path(root, st))}
    if bool(doc["fm"].get("ai")) != bool(st.get("ai")):
        st["ai"] = bool(doc["fm"].get("ai"))
        if "eval" in st["stages"]:
            st["stages"]["eval"]["status"] = "pending" if st["ai"] else "skipped"
        res.warn(f"ai flag synced from spec frontmatter: ai={st['ai']}")
    return res


def gate_critique(root, cfg, st, opts) -> GateResult:
    res = gate_spec(root, cfg, st, opts)
    p = work_dir(root, cfg, st["id"]) / "critique.md"
    if not p.exists():
        res.fail(f"{rel(root, p)} not found — run /sdd:critique")
        return res
    fs = parse_findings(p)
    check_findings(res, fs, ["critical", "high"], "critique")
    res.evidence.update({"findings": len(fs), "by_severity": _count(fs)})
    return res


def _count(fs):
    out = {}
    for f in fs:
        out[f["severity"]] = out.get(f["severity"], 0) + 1
    return out


def gate_approve_spec(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    ap = st.get("approvals", {}).get("spec")
    if not ap:
        res.fail("spec not approved — a human runs /sdd:approve spec")
    elif ap.get("hash") != file_hash(doc_path(root, st)):
        res.fail("spec changed since it was approved — re-run /sdd:critique and /sdd:approve spec")
    return res


def gate_decompose(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    epic = specmod.parse_doc(doc_path(root, st))
    kids = st.get("children") or []
    if not kids:
        res.fail("epic has no child items — /sdd:decompose creates them")
        return res
    covered: dict[str, list] = {}
    for k in kids:
        kd = spec_doc_for(root, cfg, k)
        for acid, ac in kd["acs"].items():
            for c in ac["covers"]:
                q = specmod.QUAL_AC_RE.match(c)
                if q and q.group(1) == st["id"]:
                    covered.setdefault(q.group(2), []).append(f"{k}.{acid}")
    missing = sorted(set(epic["acs"]) - set(covered), key=lambda a: int(a.split("-")[1]))
    for m in missing:
        res.fail(f"epic {st['id']}.{m} is not covered by any child story AC (add 'Covers: {st['id']}.{m}')")
    res.evidence = {"children": kids, "epic_acs": len(epic["acs"]), "covered": len(covered)}
    return res


def gate_close(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    for k in st.get("children") or []:
        kst = load_state(root, cfg, k)
        last = list(kst["stages"])[-1]
        if kst.get("cancelled"):
            continue
        if kst["stages"][last]["status"] != "passed":
            res.fail(f"child {k} is not finished (current stage: {current_stage(kst)})")
    return res


def gate_plan(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    doc = specmod.parse_doc(doc_path(root, st))
    p = work_dir(root, cfg, st["id"]) / "plan.md"
    if not p.exists():
        res.fail(f"{rel(root, p)} not found — run /sdd:plan")
        return res
    text = p.read_text(encoding="utf-8")
    plan = specmod.parse_doc(p)
    mentioned = set(re.findall(r"(?<![\w.])(AC-\d+)\b", "\n".join(l for _, l in unfenced_lines(text))))
    for a in sorted(set(doc["acs"]) - mentioned, key=lambda a: int(a.split("-")[1])):
        res.fail(f"plan has no task for {a}")
    if not plan["files_in_scope"]:
        res.fail("plan has no '## Files in scope' list")
    for ln, t in plan["tbd"] + plan["placeholders"]:
        res.fail(f"plan.md:{ln}: unresolved placeholder/TBD: {t[:80]}")
    res.evidence = {"files_in_scope": plan["files_in_scope"]}
    return res


def _acs_for(root, cfg, st) -> dict:
    return specmod.parse_doc(doc_path(root, st))["acs"]


def _junit(root, cfg) -> Path | None:
    j = cfg["commands"].get("junit")
    return (root / j) if j else None


def _run_tests(root, cfg, st, stage, res) -> tuple[int, Path | None]:
    cmd = cfg["commands"].get("test")
    if not cmd:
        res.fail("commands.test is not set in .sdd/config.json")
        return -1, None
    j = _junit(root, cfg)
    if j and j.exists():
        j.unlink()
    log = work_dir(root, cfg, st["id"]) / "gates" / f"{stage}-test-{stamp()}.log"
    rc = run_cmd(root, cmd, log)
    res.evidence.setdefault("logs", []).append(rel(root, log))
    return rc, (j if j and j.exists() else None)


def gate_tests(root, cfg, st, opts) -> GateResult:
    """Red gate: every automated AC has a tagged test, and those tests fail before the code exists."""
    res = GateResult()
    acs = _acs_for(root, cfg, st)
    m = tracemod.build_matrix(root, cfg, st["id"], acs)
    need = float(cfg["thresholds"].get("ac_test_coverage", 1.0))
    for r in m["rows"]:
        if r["level"] not in ("manual", "eval") and not r["tests"]:
            res.fail(f"{st['id']}.{r['ac']} has no tagged test")
    if m["coverage"] < need - 1e-9:
        res.fail(f"AC→test coverage {m['coverage']:.0%} < required {need:.0%}")
    for o in m["orphan_tags"]:
        res.warn(f"tests are tagged {st['id']}.{o}, which is not an AC in the document")
    if not res.passed:
        res.evidence["coverage"] = m["coverage"]
        return res
    rc, junit = _run_tests(root, cfg, st, "tests", res)
    if rc == -1:
        return res
    allow = st.get("allow_green", {})
    if junit:
        m = tracemod.build_matrix(root, cfg, st["id"], acs, junit)
        for r in m["rows"]:
            if r["level"] in ("manual", "eval"):
                continue
            results = [t.get("result") for t in r["tests"]]
            if any(x == "failed" for x in results):
                continue
            if r["ac"] in allow:
                res.warn(f"{r['ac']} is green before implementation (allowed: {allow[r['ac']]})")
            elif all(x is None for x in results):
                res.fail(f"{r['ac']}: tagged tests not found in the JUnit report — check the test names")
            else:
                res.fail(f"{r['ac']}: its tests already pass before implementation (vacuous test, or behaviour "
                         f"exists — use `sdd allow-green {r['ac']} --reason ...` if intended)")
    else:
        res.warn("no JUnit report (commands.junit) — red check uses the overall exit code only")
        if rc == 0 and not allow:
            res.fail("the test command passed: new tests must fail before implementation")
    # freeze the tagged test files so the build gate can detect weakening of tests
    tagged = sorted({t["file"] for r in m["rows"] for t in r["tests"]})
    st["test_hashes"] = {f: file_hash(root / f) for f in tagged}
    res.evidence.update({"coverage": m["coverage"], "tagged_test_files": tagged})
    return res


def _scope(root, cfg, st, res) -> None:
    files = changed_files(root, cfg["git"].get("base_branch", "main"))
    if files is None:
        res.warn("not a git repository — scope check skipped")
        return
    wd = work_dir(root, cfg, st["id"])
    scope_doc = wd / "plan.md" if (wd / "plan.md").exists() else doc_path(root, st)
    allowed = list(specmod.parse_doc(scope_doc)["files_in_scope"]) if scope_doc.exists() else []
    allowed += [cfg["paths"]["specs"] + "/**", cfg["paths"]["work"] + "/**", cfg["paths"]["evals"] + "/**",
                ".sdd/**", *cfg["paths"]["tests"], *cfg.get("scope", {}).get("always_allowed", [])]
    out = [f for f in files if not matches_any(f, allowed) and f not in st.get("accepted_scope", {})]
    for f in out:
        res.fail(f"out-of-scope change: {f} (add it to Files in scope, revert it, or `sdd accept-scope {f} --reason ...`)")
    res.evidence["changed_files"] = len(files)


def _green(root, cfg, st, stage, res, check_tamper=True) -> dict | None:
    require_acs = st["type"] != "hotfix" or stage == "followup"
    for key in ("lint", "typecheck"):
        cmd = cfg["commands"].get(key)
        if cmd:
            log = work_dir(root, cfg, st["id"]) / "gates" / f"{stage}-{key}-{stamp()}.log"
            rc = run_cmd(root, cmd, log)
            res.evidence.setdefault("logs", []).append(rel(root, log))
            if rc != 0:
                res.fail(f"{key} failed (exit {rc}) — see {rel(root, log)}")
    rc, junit = _run_tests(root, cfg, st, stage, res)
    if rc == -1:
        return None
    if rc != 0:
        res.fail(f"test command failed (exit {rc}) — see {res.evidence['logs'][-1]}")
    acs = _acs_for(root, cfg, st)
    m = tracemod.build_matrix(root, cfg, st["id"], acs, junit,
                              tracemod.read_code_column(work_dir(root, cfg, st["id"]) / "trace.md"))
    for r in m["rows"]:
        stt = tracemod.row_status(r)
        if not require_acs and stt == "NO TEST":
            continue  # hotfix: regression tests arrive in the follow-up stage
        if stt in ("NO TEST", "FAIL", "SKIPPED"):
            res.fail(f"{st['id']}.{r['ac']}: {stt}")
        elif stt == "TAGGED" and junit:
            res.fail(f"{st['id']}.{r['ac']}: tagged tests not found in the JUnit report")
    if not junit:
        res.warn("no JUnit report — per-AC pass status not verified (overall exit code only)")
    if check_tamper and st.get("test_hashes"):
        changed = [f for f, h in st["test_hashes"].items() if file_hash(root / f) != h]
        if changed and not st.get("accepted_test_changes"):
            res.fail("tests frozen at the red gate were modified: " + ", ".join(changed) +
                     " — show the diff to a human; if justified run `sdd accept-test-changes --reason ...`")
        elif changed:
            res.warn(f"frozen tests modified (accepted: {st['accepted_test_changes']})")
    res.evidence["coverage"] = m["coverage"]
    return m


def gate_build(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    m = _green(root, cfg, st, "build", res)
    if m is not None:
        _scope(root, cfg, st, res)
        (work_dir(root, cfg, st["id"]) / "trace.md").write_text(tracemod.render_md(m), encoding="utf-8")
    return res


def _suites_for(root, cfg, st) -> list[str]:
    doc = specmod.parse_doc(doc_path(root, st))
    suites = list(doc["eval_suites"])
    gc = doc["fields"].get("golden case")
    if gc:
        suites.append(gc.strip("` ").split("/")[0])
    if not suites and st.get("related"):
        try:
            suites = spec_doc_for(root, cfg, st["related"])["eval_suites"]
        except SddError:
            pass
    return sorted(set(suites))


def gate_eval(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    suites = _suites_for(root, cfg, st)
    if not suites:
        res.fail("no eval suite named (spec 'Suite:' or RCA 'Golden case:')")
        return res
    built = (st["stages"].get("build") or {}).get("at", "")
    for s in suites:
        rep = None
        if opts.get("use_latest"):
            lr = evals.latest_run(root, cfg, s)
            if lr:
                rep = read_json(lr / "report.json")
                if lr.name < built.replace("-", "").replace(":", "").replace("+00:00", "Z"):
                    res.warn(f"{s}: latest run {lr.name} predates the build gate")
        if rep is None:
            rep = evals.run_suite(root, cfg, s, workers=int(opts.get("workers") or 4))
        append_event(root, {"type": "eval_run", "item": st["id"], "suite": s, "passed": rep["passed"],
                            "overall_accuracy": rep["summary"]["overall_accuracy"]})
        if rep.get("partial"):
            res.fail(f"{s}: partial run does not count for the gate")
        for f in rep["gate_failures"]:
            res.fail(f"{s}: {f}")
        res.evidence.setdefault("suites", {})[s] = {"run": rep["run"], "passed": rep["passed"],
                                                     "overall_accuracy": rep["summary"]["overall_accuracy"]}
    return res


def gate_review(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    wd = work_dir(root, cfg, st["id"])
    p = wd / "review.md"
    if not p.exists():
        res.fail(f"{rel(root, p)} not found — run /sdd:review")
        return res
    check_findings(res, parse_findings(p), [s.lower() for s in cfg["review"]["block_on"]], "review")
    m = _green(root, cfg, st, "review", res)
    if m is not None:
        (wd / "trace.md").write_text(tracemod.render_md(m), encoding="utf-8")
        for r in m["rows"]:
            if r["level"] != "manual" and not r["code"]:
                res.fail(f"{r['ac']}: no code reference in trace.md (reviewer fills the Code column)")
        _scope(root, cfg, st, res)
    return res


def _spec_gap_closed(root, cfg, st, res) -> None:
    doc = specmod.parse_doc(doc_path(root, st))
    cls = (doc["fields"].get("classification") or "").split()
    if not cls or cls[0].strip("`").lower() != "spec_gap":
        return
    tgt = specmod.spec_update_target(doc)
    if not tgt:
        res.fail("spec_gap without a 'Spec update: <ITEM>.AC-n' target")
        return
    item, acid = tgt
    try:
        tdoc = spec_doc_for(root, cfg, item)
    except SddError as e:
        res.fail(str(e))
        return
    if acid not in tdoc["acs"]:
        res.fail(f"spec gap not closed: {item}'s spec has no {acid} yet")
        return
    tags = tracemod.scan_tags(root, cfg["paths"]["tests"], item)
    if acid not in tags:
        res.fail(f"spec gap not closed: no test tagged {item}.{acid}")


def gate_ship(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    for s, v in st["stages"].items():
        if s == "ship":
            break
        if v["status"] not in DONE:
            res.fail(f"stage '{s}' is {v['status']}")
    ap = st.get("approvals", {}).get("spec")
    if ap and ap.get("hash") != file_hash(doc_path(root, st)):
        res.fail("spec changed after approval and was not re-approved")
    if st["type"] == "bug":  # hotfixes close the gap in their follow-up stage
        _spec_gap_closed(root, cfg, st, res)
    if not opts.get("release"):
        res.fail("--release <version> is required to ship")
    res.evidence["release"] = opts.get("release")
    return res


def gate_followup(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    acs = _acs_for(root, cfg, st)
    tags = tracemod.scan_tags(root, cfg["paths"]["tests"], st["id"])
    for a in acs:
        if a not in tags:
            res.fail(f"hotfix follow-up: no regression test tagged {st['id']}.{a}")
    if res.passed:
        _green(root, cfg, st, "followup", res, check_tamper=False)
    _spec_gap_closed(root, cfg, st, res)
    return res


def gate_triage(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    doc = specmod.parse_doc(doc_path(root, st))
    _doc_errors(res, specmod.validate_rca(doc), st["doc"])
    cls = (doc["fields"].get("classification") or "").split()
    res.evidence["root_cause"] = cls[0].strip("`").lower() if cls else None
    return res


def gate_experiment(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    p = work_dir(root, cfg, st["id"]) / "experiment.md"
    if not p.exists() or len(p.read_text(encoding="utf-8").strip()) < 40:
        res.fail(f"{rel(root, p)} missing or empty — record what was tried and observed")
    return res


def gate_findings(root, cfg, st, opts) -> GateResult:
    res = GateResult()
    p = work_dir(root, cfg, st["id"]) / "findings.md"
    if not p.exists():
        res.fail(f"{rel(root, p)} not found")
        return res
    d = specmod.parse_doc(p)
    dec = (d["fields"].get("decision") or "").lower()
    if not re.match(r"^(build|drop|investigate)\b", dec):
        res.fail("findings.md needs 'Decision: build | drop | investigate'")
    for ln, t in d["placeholders"]:
        res.fail(f"findings.md:{ln}: placeholder left: {t[:80]}")
    return res


GATES = {"spec": gate_spec, "critique": gate_critique, "approve_spec": gate_approve_spec,
         "decompose": gate_decompose, "close": gate_close, "plan": gate_plan, "tests": gate_tests,
         "build": gate_build, "eval": gate_eval, "review": gate_review, "ship": gate_ship,
         "followup": gate_followup, "triage": gate_triage, "experiment": gate_experiment,
         "findings": gate_findings}


def record_gate(root: Path, cfg: dict, st: dict, stage: str, opts: dict) -> tuple[GateResult, str]:
    if stage not in st["stages"]:
        raise SddError(f"{st['id']} ({st['type']}) has no stage '{stage}'. Stages: {list(st['stages'])}", 2)
    cur = current_stage(st)
    # 'close' (epics) is reached through /sdd:ship; route it
    res = GATES[stage](root, cfg, st, opts)
    order = list(st["stages"])
    note = ""
    if cur is None or order.index(stage) < order.index(cur):
        note = "re-check of a completed stage (state unchanged)"
    elif stage != cur:
        note = f"dry run: current stage is '{cur}' (state unchanged)"
    else:
        entry = st["stages"][stage]
        entry["attempts"] = int(entry.get("attempts", 0)) + 1
        entry["status"] = "passed" if res.passed else "failed"
        entry["at"] = now()
        entry["evidence"] = res.evidence
        entry["errors"] = res.errors[:50]
        append_event(root, {"type": "gate", "item": st["id"], "item_type": st["type"], "stage": stage,
                            "result": entry["status"], "attempt": entry["attempts"],
                            **({"coverage": res.evidence["coverage"]} if "coverage" in res.evidence else {})})
        if res.passed and stage == "triage":
            append_event(root, {"type": "defect", "item": st["id"], "root_cause": res.evidence.get("root_cause"),
                                "escaped": bool(st.get("escaped")), "release": st.get("found_in_release"),
                                "related": st.get("related")})
        if res.passed and stage in ("ship", "close"):
            st["release"] = opts.get("release")
            append_event(root, {"type": "shipped", "item": st["id"], "item_type": st["type"],
                                "release": opts.get("release")})
        save_state(root, cfg, st)
    return res, note


def reopen(root: Path, cfg: dict, st: dict, stage: str, reason: str) -> None:
    order = list(st["stages"])
    if stage not in order:
        raise SddError(f"no stage '{stage}' in {st['id']}", 2)
    for s in order[order.index(stage):]:
        if st["stages"][s]["status"] != "skipped":
            st["stages"][s]["status"] = "pending"
    if stage in ("spec", "critique", "approve_spec", "triage"):
        st.get("approvals", {}).pop("spec", None)
    if stage in ("spec", "plan", "tests", "triage"):
        st["test_hashes"] = {}
        st.pop("accepted_test_changes", None)
    save_state(root, cfg, st)
    append_event(root, {"type": "rework", "item": st["id"], "stage": stage, "reason": reason})


def approve(root: Path, cfg: dict, st: dict, gate: str, by: str, note: str = "") -> GateResult:
    if gate != "spec":
        raise SddError("only 'spec' approval is a stage; release sign-off is recorded by /sdd:ship", 2)
    res = GateResult()
    for s in ("spec", "critique"):
        if s in st["stages"] and st["stages"][s]["status"] != "passed":
            res.fail(f"stage '{s}' has not passed")
    if not by.strip():
        res.fail("--by <human name> is required")
    v = gate_spec(root, cfg, st, {})
    res.errors += v.errors
    res.passed = res.passed and v.passed
    if not res.passed:
        return res
    st.setdefault("approvals", {})["spec"] = {"by": by, "at": now(), "note": note,
                                              "hash": file_hash(doc_path(root, st))}
    save_state(root, cfg, st)
    out, _ = record_gate(root, cfg, st, "approve_spec", {})
    append_event(root, {"type": "approval", "item": st["id"], "gate": gate, "by": by})
    return out


def all_items(root, cfg):
    return list_items(root, cfg)
