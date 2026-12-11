#!/usr/bin/env python3
"""sdd — spec-driven + eval-driven development CLI (deterministic core of the /sdd:* plugin).

Usage: sdd <command> [args]   (inside a project: .sdd/sdd <command>)

  init        scaffold .sdd/ and sdd/ in the current project
  new         create a work item (epic|story|bug|hotfix|chore|spike)
  status      pipeline + gate state of an item (or --all)
  next        the next command to run for the active item
  active      show / set / clear the active item
  check-spec  validate a spec or RCA document (no state change)
  gate        run a stage gate; records pass/fail when it is the current stage
  approve     human approval of a spec (records approver + spec hash)
  trace       build the AC -> test -> code matrix (optionally with JUnit results)
  reopen      send an item back to an earlier stage (counts as rework)
  allow-green / accept-scope / accept-test-changes   recorded, reasoned exceptions
  scaffold    create critique/plan/review/experiment/findings.md for an item from templates
  cancel      cancel an item
  eval        init | run | promote | add-case | report  — golden-set evals
  metrics     escaped defects, AC coverage, eval pass rate, rework rate
  can-edit    policy check used by the edit hook
  doctor      check project configuration

Exit codes:
  0  success / gate passed
  1  gate failed or findings present
  2  user error
  3  system error
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from sddlib import common, evals, metrics, spec as specmod, trace as tracemod, workflow as wf  # noqa: E402
from sddlib.common import SddError  # noqa: E402


def _out(args, payload, text):
    if getattr(args, "json", False):
        print(json.dumps(payload, indent=2, default=str))
    else:
        print(text)


def _ctx(args):
    root = common.require_root()
    cfg = common.load_config(root)
    return root, cfg


def _item(root, cfg, args):
    iid = common.resolve_item(root, getattr(args, "item", None))
    return common.load_state(root, cfg, iid)


# ---------------------------------------------------------------- init / doctor

def cmd_init(args):
    root = Path(os.getcwd()).resolve()
    sdd = root / ".sdd"
    cfgp = sdd / "config.json"
    if cfgp.exists() and not args.force:
        print(f"already initialised: {cfgp} (use --force to rewrite the shim and keep config)")
    else:
        cfg = json.loads(json.dumps(common.DEFAULT_CONFIG))
        cfg["project"] = args.project or root.name
        for k in ("test", "lint", "typecheck", "junit"):
            v = getattr(args, k)
            if v is not None:
                cfg["commands"][k] = v
        if args.source:
            cfg["paths"]["source"] = args.source
        if args.tests:
            cfg["paths"]["tests"] = args.tests
        if args.base_branch:
            cfg["git"]["base_branch"] = args.base_branch
        if cfgp.exists():
            cfg = common.deep_merge(cfg, common.read_json(cfgp, {}))
        common.write_json(cfgp, cfg)
    sdd.mkdir(exist_ok=True)
    shim = sdd / "sdd"
    shim.write_text(f'#!/bin/sh\nexec python3 "{Path(__file__).resolve()}" "$@"\n', encoding="utf-8")
    shim.chmod(0o755)
    cfg = common.load_config(root)
    for key in ("specs", "work", "evals"):
        (root / cfg["paths"][key]).mkdir(parents=True, exist_ok=True)
    for f in ("events.jsonl",):
        (sdd / f).touch()
    readme = root / "sdd" / "README.md"
    if not readme.exists():
        shutil.copy(common.TEMPLATES / "project-readme.md", readme)
    print(f"initialised sdd in {root}\n  config: {common.rel(root, cfgp)}\n  cli:    .sdd/sdd")
    missing = [k for k in ("test",) if not cfg["commands"].get(k)]
    if missing:
        print("  NOTE: set commands.test (and junit, lint, typecheck) in .sdd/config.json before /sdd:tests")
    return 0


def cmd_doctor(args):
    root, cfg = _ctx(args)
    problems, notes = [], []
    if not cfg["commands"].get("test"):
        problems.append("commands.test is empty — the tests/build/review gates cannot run")
    if not cfg["commands"].get("junit"):
        notes.append("commands.junit is empty — per-AC red/green cannot be verified (exit code only)")
    for k in ("lint", "typecheck"):
        if not cfg["commands"].get(k):
            notes.append(f"commands.{k} is empty — that check is skipped")
    if wf.changed_files(root, cfg["git"]["base_branch"]) is None:
        notes.append("not a git repo — the scope check is skipped")
    if cfg.get("enforcement") not in ("block", "ask", "off"):
        problems.append("enforcement must be block | ask | off")
    shim = root / ".sdd" / "sdd"
    if not shim.exists() or str(Path(__file__).resolve()) not in shim.read_text():
        problems.append(".sdd/sdd shim missing or points elsewhere — run `sdd init --force`")
    for p in problems:
        print(f"PROBLEM  {p}")
    for n in notes:
        print(f"note     {n}")
    if not problems:
        print("OK")
    return 1 if problems else 0


# ---------------------------------------------------------------- items

def cmd_new(args):
    root, cfg = _ctx(args)
    st = wf.new_item(root, cfg, args.type, args.title, args.parent, args.ai, args.escaped, args.release,
                     args.related)
    nxt = wf.current_stage(st)
    _out(args, st, f"created {st['id']} ({st['type']}): {st['title']}\n  document: {st['doc']}\n"
                   f"  active item set. next: {wf.stage_info(nxt)['command']}")
    return 0


def _status_text(root, cfg, st) -> str:
    cur = wf.current_stage(st)
    lines = [f"{st['id']} · {st['type']}{' · ai' if st.get('ai') else ''} · {st['title']}",
             f"  document: {st['doc']}"]
    if st.get("parent"):
        lines.append(f"  parent: {st['parent']}")
    if st.get("children"):
        lines.append(f"  children: {', '.join(st['children'])}")
    icon = {"passed": "✔", "failed": "✘", "skipped": "–", "pending": "·", "cancelled": "×"}
    for s, v in st["stages"].items():
        mark = icon.get(v["status"], "?")
        here = "  ◀ current" if s == cur else ""
        att = f" (attempts {v['attempts']})" if v.get("attempts", 0) > 1 else ""
        lines.append(f"  {mark} {s:<13} {v['status']}{att}{here}")
        if s == cur and v["status"] == "failed":
            for e in (v.get("errors") or [])[:8]:
                lines.append(f"      - {e}")
    if st.get("cancelled"):
        lines.append("  CANCELLED: " + st["cancelled"])
    elif cur:
        info = wf.stage_info(cur)
        lines.append(f"  next: {info['command']}   gate: {info['gate']}")
    else:
        lines.append("  done.")
    return "\n".join(lines)


def cmd_status(args):
    root, cfg = _ctx(args)
    if args.all:
        items = common.list_items(root, cfg)
        act = common.active_id(root)
        rows = [f"{'*' if i['id'] == act else ' '} {i['id']:<5} {i['type']:<7} "
                f"{(wf.current_stage(i) or 'done'):<13} {i['title']}" for i in items]
        _out(args, items, "\n".join(rows) or "no work items yet — /sdd:new")
        return 0
    st = _item(root, cfg, args)
    _out(args, st, _status_text(root, cfg, st))
    return 0


def cmd_next(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    cur = wf.current_stage(st)
    if not cur:
        _out(args, {"item": st["id"], "next": None}, f"{st['id']} is complete.")
        return 0
    info = wf.stage_info(cur)
    _out(args, {"item": st["id"], "stage": cur, **info},
         f"{st['id']} → {cur}: run {info['command']}\n  exit gate: {info['gate']}")
    return 0


def cmd_active(args):
    root, cfg = _ctx(args)
    if args.clear:
        wf.set_active(root, None)
        print("active item cleared")
    elif args.item:
        st = common.load_state(root, cfg, args.item.upper())
        wf.set_active(root, st["id"])
        print(f"active: {st['id']}")
    else:
        print(common.active_id(root) or "(none)")
    return 0


def cmd_check_spec(args):
    root, cfg = _ctx(args)
    target = args.target
    if target and Path(target).exists():
        p = Path(target).resolve()
        doc = specmod.parse_doc(p)
        is_rca = p.name == "rca.md"
        parent = None
        if not is_rca and doc["fm"].get("parent"):
            try:
                parent = wf.spec_doc_for(root, cfg, str(doc["fm"]["parent"]).upper())
            except SddError:
                parent = None
        fs = specmod.validate_rca(doc) if is_rca else specmod.validate_spec(doc, parent, doc["fm"].get("type"))
        label = common.rel(root, p)
    else:
        st = _item(root, cfg, argparse.Namespace(item=target))
        p = wf.doc_path(root, st)
        doc = specmod.parse_doc(p)
        if st["type"] in ("bug", "hotfix"):
            fs = specmod.validate_rca(doc)
        else:
            parent = wf.spec_doc_for(root, cfg, st["parent"]) if st.get("parent") else None
            fs = specmod.validate_spec(doc, parent, st["type"])
        label = st["doc"]
    errs = [f for f in fs if f["severity"] == "error"]
    text = "\n".join(f"{f['severity'].upper():5} {label}:{f['line']}: {f['msg']}" for f in fs)
    text = (text + "\n" if text else "") + (f"{len(errs)} error(s), {len(fs) - len(errs)} warning(s)"
                                              f" · {len(doc['acs'])} AC(s), {len(doc['items'])} requirement item(s)")
    _out(args, {"findings": fs, "acs": len(doc["acs"]), "items": len(doc["items"])}, text)
    return 1 if errs else 0


def _print_gate(args, st, stage, res, note):
    status = "PASS" if res.passed else "FAIL"
    lines = [f"gate {stage} [{st['id']}]: {status}" + (f"  ({note})" if note else "")]
    lines += [f"  ✘ {e}" for e in res.errors]
    lines += [f"  ! {w}" for w in res.warnings]
    if res.passed and not note:
        nxt = wf.current_stage(st)
        lines.append(f"  next: {wf.stage_info(nxt)['command']}" if nxt else "  item complete.")
    _out(args, {"item": st["id"], "stage": stage, "passed": res.passed, "note": note, "errors": res.errors,
                "warnings": res.warnings, "evidence": res.evidence}, "\n".join(lines))


def cmd_gate(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    stage = args.stage
    if stage == "ship" and "ship" not in st["stages"] and "close" in st["stages"]:
        stage = "close"
    res, note = wf.record_gate(root, cfg, st, stage, {"release": args.release, "use_latest": args.use_latest,
                                                      "workers": args.workers})
    _print_gate(args, st, stage, res, note)
    return 0 if res.passed else 1


def cmd_approve(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    res = wf.approve(root, cfg, st, args.gate, args.by, args.note or "")
    _print_gate(args, st, "approve_spec", res, "")
    return 0 if res.passed else 1


def cmd_trace(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    acs = specmod.parse_doc(wf.doc_path(root, st))["acs"]
    junit = Path(args.junit) if args.junit else wf._junit(root, cfg)
    trace_md = common.work_dir(root, cfg, st["id"]) / "trace.md"
    m = tracemod.build_matrix(root, cfg, st["id"], acs, junit if junit and junit.exists() else None,
                              tracemod.read_code_column(trace_md))
    md = tracemod.render_md(m)
    if args.write:
        trace_md.write_text(md, encoding="utf-8")
    _out(args, m, md + (f"\nwritten: {common.rel(root, trace_md)}" if args.write else ""))
    return 0 if m["coverage"] >= float(cfg["thresholds"].get("ac_test_coverage", 1.0)) - 1e-9 else 1


def cmd_reopen(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    if not args.reason:
        raise SddError("--reason is required (it is recorded as rework)", 2)
    wf.reopen(root, cfg, st, args.stage, args.reason)
    print(_status_text(root, cfg, st))
    return 0


def _exception(args, key, name):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    if not args.reason:
        raise SddError("--reason is required", 2)
    if name is None:
        st[key] = args.reason
    else:
        st.setdefault(key, {})[name] = args.reason
    common.save_state(root, cfg, st)
    common.append_event(root, {"type": "exception", "item": st["id"], "kind": key, "target": name,
                               "reason": args.reason})
    print(f"recorded {key}{' ' + name if name else ''} for {st['id']}: {args.reason}")
    return 0


def cmd_cancel(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    st["cancelled"] = args.reason or "cancelled"
    for v in st["stages"].values():
        if v["status"] not in ("passed", "skipped"):
            v["status"] = "cancelled"
    common.save_state(root, cfg, st)
    common.append_event(root, {"type": "cancelled", "item": st["id"], "reason": args.reason})
    if common.active_id(root) == st["id"]:
        wf.set_active(root, None)
    print(f"{st['id']} cancelled")
    return 0


def cmd_scaffold(args):
    root, cfg = _ctx(args)
    st = _item(root, cfg, args)
    dest = common.work_dir(root, cfg, st["id"]) / f"{args.doc}.md"
    if dest.exists() and not args.force:
        print(f"exists: {common.rel(root, dest)}")
        return 0
    text = (common.TEMPLATES / f"{args.doc}.md").read_text(encoding="utf-8")
    for k, v in {"id": st["id"], "spec": st["doc"], "date": common.now()[:10], "title": st["title"]}.items():
        text = text.replace("${" + k + "}", v)
    dest.write_text(text, encoding="utf-8")
    print(f"created {common.rel(root, dest)}")
    return 0


# ---------------------------------------------------------------- eval

def cmd_eval(args):
    root, cfg = _ctx(args)
    if args.action == "init":
        d = evals.suite_dir(root, cfg, args.suite)
        if (d / "suite.json").exists():
            raise SddError(f"suite '{args.suite}' already exists", 2)
        (d / "inputs").mkdir(parents=True, exist_ok=True)
        s = json.loads((common.TEMPLATES / "eval" / "suite.json").read_text(encoding="utf-8"))
        s["name"] = args.suite
        common.write_json(d / "suite.json", s)
        (d / "cases.jsonl").touch()
        shutil.copy(common.TEMPLATES / "eval" / "README.md", d / "README.md")
        print(f"created {common.rel(root, d)}/ (suite.json, cases.jsonl, inputs/). Fill suite.json and add cases.")
        return 0
    if args.action == "run":
        rep = evals.run_suite(root, cfg, args.suite, args.workers, Path(args.predictions) if args.predictions else None,
                              args.tag, args.limit)
        common.append_event(root, {"type": "eval_run", "item": common.active_id(root), "suite": args.suite,
                                   "passed": rep["passed"], "overall_accuracy": rep["summary"]["overall_accuracy"],
                                   "partial": rep["partial"]})
        _out(args, rep, Path(rep["report_md"]).read_text(encoding="utf-8") + f"\nreport: {common.rel(root, rep['report_md'])}")
        return 0 if rep["passed"] else 1
    if args.action == "promote":
        if args.force and not args.reason:
            raise SddError("--force needs --reason", 2)
        b = evals.promote(root, cfg, args.suite, args.run, args.force)
        common.append_event(root, {"type": "baseline_promoted", "suite": args.suite, "run": b["promoted_from"],
                                   "forced": bool(args.force), "reason": args.reason})
        print(f"baseline for '{args.suite}' = run {b['promoted_from']} (overall {b['summary']['overall_accuracy']:.2%})")
        return 0
    if args.action == "add-case":
        exp = args.expected
        if exp.startswith("@"):
            exp = Path(exp[1:]).read_text(encoding="utf-8")
        inp = args.input
        if inp and inp.startswith("{"):
            inp = json.loads(inp)
        case = {"id": args.id, "input": inp, "expected": json.loads(exp),
                "tags": [t for t in (args.tags or "").split(",") if t], "source": args.source or ""}
        evals.add_case(root, cfg, args.suite, case)
        common.append_event(root, {"type": "golden_case_added", "suite": args.suite, "case": args.id,
                                   "source": args.source})
        print(f"added case {args.id} to {args.suite}")
        return 0
    if args.action == "report":
        lr = evals.latest_run(root, cfg, args.suite)
        if not lr:
            raise SddError(f"no runs for '{args.suite}'", 1)
        print((lr / "report.md").read_text(encoding="utf-8"))
        return 0
    raise SddError(f"unknown eval action {args.action}", 2)


# ---------------------------------------------------------------- metrics

def cmd_metrics(args):
    root, cfg = _ctx(args)
    m = metrics.compute(common.read_events(root), common.list_items(root, cfg))
    md = metrics.render(m)
    if args.write:
        p = root / "sdd" / "metrics.md"
        p.write_text(md, encoding="utf-8")
        md += f"\nwritten: {common.rel(root, p)}"
    _out(args, m, md)
    return 0


# ---------------------------------------------------------------- edit policy (hook)

def edit_policy(root: Path, cfg: dict, path: str) -> dict:
    """Decide whether a file edit fits the active item's stage. Returns {decision, reason}."""
    relp = common.rel(root, Path(path) if os.path.isabs(path) else root / path)
    if relp.startswith("/") or relp.startswith("..") or os.path.isabs(relp):  # isabs: C:\ paths on Windows
        return {"decision": "allow", "reason": "outside project"}
    mode = cfg.get("enforcement", "block")
    if mode == "off":
        return {"decision": "allow", "reason": "enforcement off"}
    p = cfg["paths"]
    if relp.startswith(".sdd/") and relp != ".sdd/config.json":
        return {"decision": "deny", "reason": "sdd state (.sdd/*) is written by the sdd CLI only"}
    if relp.startswith(p["work"] + "/") and relp.endswith("state.json"):
        return {"decision": "deny", "reason": "state.json is written by the sdd CLI only (gates record progress)"}
    act = common.active_id(root)
    st = None
    if act:
        try:
            st = common.load_state(root, cfg, act)
        except SddError:
            st = None
    stage = wf.current_stage(st) if st else None
    # golden sets and baselines: only while triaging or in the eval stage
    if relp.startswith(p["evals"] + "/") and (relp.endswith("cases.jsonl") or relp.endswith("baseline.json")):
        if relp.endswith("baseline.json"):
            return {"decision": "deny", "reason": "baselines change only via `sdd eval promote`"}
        if stage not in ("eval", "triage", "spec") and not (st and st["type"] in ("bug", "hotfix")):
            return {"decision": mode_dec(mode), "reason": "golden-set edits belong in /sdd:eval or /sdd:triage "
                                                          "(add cases with `sdd eval add-case`; never relabel to pass)"}
        return {"decision": "allow", "reason": "golden set edit in eval/triage"}
    if relp.startswith(p["specs"] + "/") or relp.startswith(p["work"] + "/") or relp.startswith(p["evals"] + "/") \
            or relp.startswith("sdd/") or relp.startswith(".sdd/"):
        return {"decision": "allow", "reason": "sdd documents"}
    is_test = common.matches_any(relp, p["tests"])
    is_src = common.matches_any(relp, p["source"])
    kind = "tests" if is_test else ("source" if is_src else "other")
    if kind == "other":
        return {"decision": "allow", "reason": "not classified as source or tests"}
    if st is None or stage is None:
        return {"decision": mode_dec(mode), "reason": f"no active work item: {kind} changes start from a spec "
                                                      "(/sdd:new, or /sdd:triage for a bug)"}
    levels = common.load_pipelines()["edit_levels"]
    allowed = levels[wf.stage_info(stage)["edit"]]
    if kind not in allowed:
        return {"decision": mode_dec(mode),
                "reason": f"{st['id']} is at stage '{stage}', which allows {allowed} edits, not {kind}. "
                          f"Next: {wf.stage_info(stage)['command']}"}
    if kind == "tests" and stage in ("build", "eval", "review") and relp in (st.get("test_hashes") or {}):
        return {"decision": "ask", "reason": f"{relp} was frozen at the red gate. Changing it during {stage} can weaken "
                                             "the acceptance tests — confirm only if the test itself is wrong."}
    return {"decision": "allow", "reason": f"{kind} edit allowed at stage {stage}"}


def mode_dec(mode: str) -> str:
    return "deny" if mode == "block" else "ask"


def cmd_can_edit(args):
    root = common.find_root(args.cwd or None)
    if root is None:
        _out(args, {"decision": "allow", "reason": "not an sdd project"}, "allow")
        return 0
    cfg = common.load_config(root)
    d = edit_policy(root, cfg, args.path)
    _out(args, d, f"{d['decision']}: {d['reason']}")
    return 0


# ---------------------------------------------------------------- parser

def build_parser():
    ap = argparse.ArgumentParser(prog="sdd", description=__doc__.split("\n")[0])
    sp = ap.add_subparsers(dest="cmd", required=True)

    p = sp.add_parser("init")
    p.add_argument("--project")
    p.add_argument("--test")
    p.add_argument("--lint")
    p.add_argument("--typecheck")
    p.add_argument("--junit")
    p.add_argument("--source", nargs="*")
    p.add_argument("--tests", nargs="*")
    p.add_argument("--base-branch")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_init)

    p = sp.add_parser("doctor")
    p.set_defaults(fn=cmd_doctor)

    p = sp.add_parser("new")
    p.add_argument("--type", required=True, choices=["epic", "story", "bug", "hotfix", "chore", "spike"])
    p.add_argument("--title", required=True)
    p.add_argument("--parent")
    p.add_argument("--related", help="item this bug/hotfix is about (e.g. S3)")
    p.add_argument("--ai", action="store_true", help="AI/LLM behaviour: adds the eval stage")
    p.add_argument("--escaped", action="store_true", help="defect found after release")
    p.add_argument("--release", help="release the escaped defect was found in")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_new)

    for name, fn in (("status", cmd_status), ("next", cmd_next)):
        p = sp.add_parser(name)
        p.add_argument("item", nargs="?")
        p.add_argument("--json", action="store_true")
        if name == "status":
            p.add_argument("--all", action="store_true")
        p.set_defaults(fn=fn)

    p = sp.add_parser("active")
    p.add_argument("item", nargs="?")
    p.add_argument("--clear", action="store_true")
    p.set_defaults(fn=cmd_active)

    p = sp.add_parser("check-spec")
    p.add_argument("target", nargs="?", help="item id or path to a spec/rca file")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_check_spec)

    p = sp.add_parser("gate")
    p.add_argument("stage")
    p.add_argument("item", nargs="?")
    p.add_argument("--release")
    p.add_argument("--use-latest", action="store_true", help="eval: reuse the latest run instead of re-running")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_gate)

    p = sp.add_parser("approve")
    p.add_argument("gate", choices=["spec"])
    p.add_argument("item", nargs="?")
    p.add_argument("--by", required=True)
    p.add_argument("--note")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_approve)

    p = sp.add_parser("trace")
    p.add_argument("item", nargs="?")
    p.add_argument("--junit")
    p.add_argument("--write", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_trace)

    p = sp.add_parser("reopen")
    p.add_argument("stage")
    p.add_argument("item", nargs="?")
    p.add_argument("--reason", required=True)
    p.set_defaults(fn=cmd_reopen)

    p = sp.add_parser("allow-green")
    p.add_argument("ac")
    p.add_argument("item", nargs="?")
    p.add_argument("--reason", required=True)
    p.set_defaults(fn=lambda a: _exception(a, "allow_green", a.ac.upper()))

    p = sp.add_parser("accept-scope")
    p.add_argument("file")
    p.add_argument("item", nargs="?")
    p.add_argument("--reason", required=True)
    p.set_defaults(fn=lambda a: _exception(a, "accepted_scope", a.file))

    p = sp.add_parser("accept-test-changes")
    p.add_argument("item", nargs="?")
    p.add_argument("--reason", required=True)
    p.set_defaults(fn=lambda a: _exception(a, "accepted_test_changes", None))

    p = sp.add_parser("scaffold")
    p.add_argument("doc", choices=["critique", "plan", "review", "experiment", "findings"])
    p.add_argument("item", nargs="?")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_scaffold)

    p = sp.add_parser("cancel")
    p.add_argument("item", nargs="?")
    p.add_argument("--reason", required=True)
    p.set_defaults(fn=cmd_cancel)

    p = sp.add_parser("eval")
    p.add_argument("action", choices=["init", "run", "promote", "add-case", "report"])
    p.add_argument("suite")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--predictions", help="score a JSONL of {id, output} instead of calling predict")
    p.add_argument("--tag")
    p.add_argument("--limit", type=int)
    p.add_argument("--run")
    p.add_argument("--force", action="store_true")
    p.add_argument("--reason")
    p.add_argument("--id")
    p.add_argument("--input")
    p.add_argument("--expected", help="JSON object or @file.json")
    p.add_argument("--tags")
    p.add_argument("--source")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_eval)

    p = sp.add_parser("metrics")
    p.add_argument("--write", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_metrics)

    p = sp.add_parser("can-edit")
    p.add_argument("path")
    p.add_argument("--cwd")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_can_edit)
    return ap


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    if args.cmd == "eval" and args.action == "add-case" and not (args.id and args.expected):
        print("eval add-case needs --id and --expected", file=sys.stderr)
        return 2
    try:
        return int(args.fn(args) or 0)
    except SddError as e:
        print(f"sdd: {e}", file=sys.stderr)
        return e.code
    except OSError as e:
        print(f"sdd: system error: {e}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
