"""Eval harness for AI/LLM features: golden dataset -> predictions -> per-field scores -> gate.

Suite layout (<paths.evals>/<suite>/):
  suite.json      predict command, field matchers, pricing, thresholds
  cases.jsonl     {"id", "input" (path or inline object), "expected": {...}, "tags": [], "source": ""}
  inputs/         case input files
  baseline.json   summary + per-case outcome of the last promoted run
  runs/<stamp>/   results.jsonl, report.json, report.md

The predict command gets {input} (absolute path; inline inputs are written to a temp JSON file)
and {case_id}; it must print one JSON object to stdout. An optional "_meta" key may carry
cost_usd, tokens_in, tokens_out, latency_ms.
"""
from __future__ import annotations

import datetime as _dt
import json
import math
import re
import shlex
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import SddError, read_json, stamp, write_json

# ---------------------------------------------------------------- matchers

_PUNCT = re.compile(r"[\s.,;:!\"'`()\[\]{}]+")


def norm(v) -> str:
    if v is None:
        return ""
    return _PUNCT.sub(" ", str(v).casefold()).strip()


def to_number(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if v is None:
        return None
    s = re.sub(r"[^\d.\-eE]", "", str(v).replace(",", ""))
    try:
        return float(s)
    except ValueError:
        return None


_DATE_FORMATS = ["%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y", "%d %b %Y", "%d %B %Y",
                 "%b %d, %Y", "%B %d, %Y", "%Y/%m/%d", "%d.%m.%Y", "%Y%m%d"]


def to_date(v):
    if v is None:
        return None
    s = str(v).strip()
    for fmt in _DATE_FORMATS:
        try:
            return _dt.datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    return norm(s)


def is_empty(v) -> bool:
    return v is None or (isinstance(v, str) and not v.strip()) or v == [] or v == {}


def score_field(expected, actual, spec: dict) -> float:
    kind = spec.get("match", "normalized")
    if expected is None:
        return 1.0 if is_empty(actual) else 0.0
    if is_empty(actual):
        return 0.0
    if kind == "exact":
        return 1.0 if expected == actual else 0.0
    if kind == "normalized":
        return 1.0 if norm(expected) == norm(actual) else 0.0
    if kind == "number":
        e, a = to_number(expected), to_number(actual)
        if e is None or a is None:
            return 0.0
        tol = float(spec.get("tolerance", 0.0))
        rtol = float(spec.get("rel_tolerance", 0.0))
        return 1.0 if abs(e - a) <= max(tol, rtol * abs(e)) + 1e-12 else 0.0
    if kind == "contains":
        return 1.0 if norm(expected) in norm(actual) else 0.0
    if kind == "regex":
        return 1.0 if re.fullmatch(str(expected), str(actual).strip(), re.S) else 0.0
    if kind == "date":
        return 1.0 if to_date(expected) == to_date(actual) else 0.0
    if kind == "any_of":
        opts = expected if isinstance(expected, list) else [expected]
        return 1.0 if norm(actual) in {norm(o) for o in opts} else 0.0
    if kind == "set":
        e = {norm(x) for x in (expected if isinstance(expected, list) else [expected])}
        a = {norm(x) for x in (actual if isinstance(actual, list) else [actual])}
        if not e and not a:
            return 1.0
        tp = len(e & a)
        if tp == 0:
            return 0.0
        p, r = tp / len(a), tp / len(e)
        return 2 * p * r / (p + r)
    raise SddError(f"unknown matcher '{kind}' (use exact|normalized|number|contains|regex|date|any_of|set)", 2)


def get_path(obj, dotted: str):
    cur = obj
    for part in dotted.split("."):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


# ---------------------------------------------------------------- suite io

def suite_dir(root: Path, cfg: dict, suite: str) -> Path:
    return root / cfg["paths"]["evals"] / suite


def load_suite(root: Path, cfg: dict, suite: str) -> tuple[dict, list[dict]]:
    d = suite_dir(root, cfg, suite)
    s = read_json(d / "suite.json")
    if s is None:
        raise SddError(f"eval suite '{suite}' not found ({d / 'suite.json'}). Run: sdd eval init {suite}", 2)
    cases = []
    cf = d / "cases.jsonl"
    if cf.exists():
        for i, line in enumerate(cf.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            try:
                c = json.loads(line)
            except json.JSONDecodeError as e:
                raise SddError(f"{cf}:{i}: invalid JSON ({e})", 3)
            if "id" not in c or "expected" not in c:
                raise SddError(f"{cf}:{i}: a case needs 'id' and 'expected'", 2)
            cases.append(c)
    ids = [c["id"] for c in cases]
    dup = {x for x in ids if ids.count(x) > 1}
    if dup:
        raise SddError(f"duplicate case ids in {cf}: {sorted(dup)}", 2)
    return s, cases


# ---------------------------------------------------------------- running

def _predict(root: Path, sdir: Path, suite: dict, case: dict) -> dict:
    pcfg = suite.get("predict") or {}
    cmd_t = pcfg.get("command")
    if not cmd_t:
        raise SddError("suite.json has no predict.command", 2)
    tmp = None
    inp = case.get("input")
    if isinstance(inp, (dict, list)):
        tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(inp, tmp)
        tmp.close()
        in_path = tmp.name
    else:
        p = Path(str(inp or ""))
        in_path = str(p if p.is_absolute() else (sdir / p).resolve())
    cmd = cmd_t.replace("{input}", shlex.quote(in_path)).replace("{case_id}", shlex.quote(str(case["id"])))
    t0 = time.monotonic()
    try:
        cp = subprocess.run(cmd, shell=True, cwd=str(root / pcfg.get("cwd", ".")), capture_output=True,
                            text=True, timeout=float(pcfg.get("timeout_s", 120)))
    except subprocess.TimeoutExpired:
        return {"error": "timeout", "latency_ms": (time.monotonic() - t0) * 1000}
    finally:
        if tmp:
            Path(tmp.name).unlink(missing_ok=True)
    lat = (time.monotonic() - t0) * 1000
    if cp.returncode != 0:
        return {"error": f"exit {cp.returncode}: {cp.stderr.strip()[-300:]}", "latency_ms": lat}
    try:
        out = json.loads(cp.stdout.strip().splitlines()[-1] if cp.stdout.strip() else "")
    except (json.JSONDecodeError, IndexError):
        try:
            out = json.loads(cp.stdout)
        except json.JSONDecodeError:
            return {"error": "predict output is not JSON", "latency_ms": lat}
    if not isinstance(out, dict):
        return {"error": "predict output is not a JSON object", "latency_ms": lat}
    return {"output": out, "latency_ms": lat}


def _cost(meta: dict, pricing: dict):
    if meta.get("cost_usd") is not None:
        return float(meta["cost_usd"])
    ti, to = meta.get("tokens_in"), meta.get("tokens_out")
    if ti is None and to is None or not pricing:
        return None
    return (float(ti or 0) * float(pricing.get("input_per_mtok", 0)) +
            float(to or 0) * float(pricing.get("output_per_mtok", 0))) / 1e6


def score_case(suite: dict, case: dict, pred: dict) -> dict:
    fields = suite.get("fields") or {k: {"match": "normalized"} for k in case["expected"]}
    exp = case["expected"]
    scores = {}
    if "error" in pred:
        scores = {f: 0.0 for f in fields}
    else:
        out = pred["output"]
        for f, fs in fields.items():
            e = get_path(exp, f)
            if e is None and f not in exp and "." not in f:
                continue  # field not labelled for this case
            scores[f] = score_field(e, get_path(out, f), fs)
    weights = {f: float((fields.get(f) or {}).get("weight", 1)) for f in scores}
    tw = sum(weights.values()) or 1.0
    case_score = sum(scores[f] * weights[f] for f in scores) / tw if scores else 0.0
    meta = (pred.get("output") or {}).get("_meta") or {}
    return {"id": case["id"], "tags": case.get("tags", []), "scores": scores, "score": case_score,
            "passed": "error" not in pred and case_score >= float(suite.get("case_pass_score", 1.0)) - 1e-9,
            "error": pred.get("error"), "latency_ms": float(meta.get("latency_ms") or pred.get("latency_ms") or 0),
            "cost_usd": _cost(meta, suite.get("pricing") or {}),
            "output": pred.get("output")}


def pct(vals, q):
    if not vals:
        return 0.0
    v = sorted(vals)
    k = (len(v) - 1) * q
    lo, hi = math.floor(k), math.ceil(k)
    return v[lo] + (v[hi] - v[lo]) * (k - lo)


def summarise(suite: dict, results: list[dict]) -> dict:
    fields = suite.get("fields") or {}
    per_field: dict[str, list] = {}
    for r in results:
        for f, s in r["scores"].items():
            per_field.setdefault(f, []).append(s)
    wsum = wtot = 0.0
    for f, vals in per_field.items():
        w = float((fields.get(f) or {}).get("weight", 1))
        wsum += sum(vals) * w
        wtot += len(vals) * w
    costs = [r["cost_usd"] for r in results if r["cost_usd"] is not None]
    lats = [r["latency_ms"] for r in results]
    n = len(results) or 1
    return {
        "cases": len(results),
        "overall_accuracy": (wsum / wtot) if wtot else 0.0,
        "case_pass_rate": sum(1 for r in results if r["passed"]) / n,
        "error_rate": sum(1 for r in results if r["error"]) / n,
        "field_accuracy": {f: sum(v) / len(v) for f, v in sorted(per_field.items())},
        "cost_per_case_usd": (sum(costs) / len(costs)) if costs else None,
        "total_cost_usd": sum(costs) if costs else None,
        "latency_ms": {"p50": pct(lats, 0.5), "p95": pct(lats, 0.95), "max": max(lats) if lats else 0.0},
        "case_outcomes": {r["id"]: r["passed"] for r in results},
    }


def gate(suite: dict, summary: dict, baseline: dict | None) -> list[str]:
    t = suite.get("thresholds") or {}
    fails = []

    def lt(name, val, minimum):
        if minimum is not None and val is not None and val < float(minimum) - 1e-9:
            fails.append(f"{name} {val:.4f} < threshold {float(minimum):.4f}")

    lt("overall_accuracy", summary["overall_accuracy"], t.get("overall_accuracy"))
    lt("case_pass_rate", summary["case_pass_rate"], t.get("case_pass_rate"))
    for f, m in (t.get("field_accuracy") or {}).items():
        if f not in summary["field_accuracy"]:
            fails.append(f"field '{f}' has a threshold but no labelled cases")
        else:
            lt(f"field_accuracy[{f}]", summary["field_accuracy"][f], m)
    if t.get("max_error_rate") is not None and summary["error_rate"] > float(t["max_error_rate"]) + 1e-9:
        fails.append(f"error_rate {summary['error_rate']:.4f} > {float(t['max_error_rate']):.4f}")
    if t.get("max_cost_per_case_usd") is not None:
        c = summary["cost_per_case_usd"]
        if c is None:
            fails.append("cost threshold set but predict reports no cost (_meta.cost_usd or tokens + pricing)")
        elif c > float(t["max_cost_per_case_usd"]) + 1e-12:
            fails.append(f"cost_per_case_usd {c:.5f} > {float(t['max_cost_per_case_usd']):.5f}")
    if t.get("max_p95_latency_ms") is not None and summary["latency_ms"]["p95"] > float(t["max_p95_latency_ms"]):
        fails.append(f"p95 latency {summary['latency_ms']['p95']:.0f}ms > {float(t['max_p95_latency_ms']):.0f}ms")
    if baseline:
        b = baseline.get("summary", {})
        reg = float(t.get("max_regression", 0.0))
        if summary["overall_accuracy"] < b.get("overall_accuracy", 0) - reg - 1e-9:
            fails.append(f"overall_accuracy regressed {b['overall_accuracy']:.4f} -> {summary['overall_accuracy']:.4f}")
        for f, v in summary["field_accuracy"].items():
            bv = (b.get("field_accuracy") or {}).get(f)
            if bv is not None and v < bv - reg - 1e-9:
                fails.append(f"field_accuracy[{f}] regressed {bv:.4f} -> {v:.4f}")
        if t.get("block_new_case_failures", True):
            newly = sorted(cid for cid, ok in summary["case_outcomes"].items()
                           if not ok and (b.get("case_outcomes") or {}).get(cid) is True)
            if newly:
                fails.append(f"{len(newly)} case(s) passed in baseline and fail now: {', '.join(newly[:15])}")
    return fails


def render_report(name: str, summary: dict, baseline: dict | None, fails: list[str], results: list[dict]) -> str:
    b = (baseline or {}).get("summary", {})

    def d(cur, prev):
        if prev is None or cur is None:
            return ""
        delta = cur - prev
        return f" ({'+' if delta >= 0 else ''}{delta:.2%})"

    cpc = summary["cost_per_case_usd"]
    cost_s = "n/a" if cpc is None else f"${cpc:.5f}"
    lines = [f"# Eval report — {name}", "", f"**Gate: {'PASS' if not fails else 'FAIL'}**", ""]
    if fails:
        lines += ["## Gate failures", *[f"- {x}" for x in fails], ""]
    lines += ["## Summary", "", "| Metric | Value | vs baseline |", "|---|---|---|",
              f"| Cases | {summary['cases']} | |",
              f"| Overall accuracy | {summary['overall_accuracy']:.2%} | {d(summary['overall_accuracy'], b.get('overall_accuracy'))} |",
              f"| Case pass rate | {summary['case_pass_rate']:.2%} | {d(summary['case_pass_rate'], b.get('case_pass_rate'))} |",
              f"| Error rate | {summary['error_rate']:.2%} | |",
              f"| Cost / case | {cost_s} | |",
              f"| Latency p50 / p95 | {summary['latency_ms']['p50']:.0f} / {summary['latency_ms']['p95']:.0f} ms | |",
              "", "## Per-field accuracy", "", "| Field | Accuracy | vs baseline |", "|---|---|---|"]
    for f, v in summary["field_accuracy"].items():
        lines.append(f"| {f} | {v:.2%} | {d(v, (b.get('field_accuracy') or {}).get(f))} |")
    failed = [r for r in results if not r["passed"]]
    if failed:
        lines += ["", f"## Failing cases ({len(failed)})", "", "| Case | Score | Wrong fields / error |", "|---|---|---|"]
        for r in failed[:50]:
            wrong = r["error"] or ", ".join(f for f, s in r["scores"].items() if s < 1.0)
            lines.append(f"| {r['id']} | {r['score']:.2f} | {wrong} |")
    lines.append("")
    return "\n".join(lines)


def run_suite(root: Path, cfg: dict, suite_name: str, workers: int = 4, predictions: Path | None = None,
              tag: str | None = None, limit: int | None = None) -> dict:
    sdir = suite_dir(root, cfg, suite_name)
    suite, cases = load_suite(root, cfg, suite_name)
    if tag:
        cases = [c for c in cases if tag in (c.get("tags") or [])]
    if limit:
        cases = cases[:limit]
    if not cases:
        raise SddError(f"suite '{suite_name}' has no cases{' with tag ' + tag if tag else ''}", 1)
    if predictions:
        preds = {}
        for line in predictions.read_text(encoding="utf-8").splitlines():
            if line.strip():
                o = json.loads(line)
                preds[str(o.get("id"))] = {"output": o.get("output") or {}, "latency_ms": o.get("latency_ms", 0)}
        get = lambda c: preds.get(str(c["id"]), {"error": "no prediction for case", "latency_ms": 0})
    else:
        get = lambda c: _predict(root, sdir, suite, c)
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        preds_list = list(ex.map(get, cases))
    results = [score_case(suite, c, p) for c, p in zip(cases, preds_list)]
    summary = summarise(suite, results)
    baseline = read_json(sdir / "baseline.json")
    fails = gate(suite, summary, baseline)
    run_dir = sdir / "runs" / stamp()
    run_dir.mkdir(parents=True, exist_ok=True)
    with open(run_dir / "results.jsonl", "w", encoding="utf-8") as f:
        for r in results:
            f.write(json.dumps(r, default=str) + "\n")
    report = {"suite": suite_name, "run": run_dir.name, "summary": summary, "gate_failures": fails,
              "passed": not fails, "partial": bool(tag or limit)}
    write_json(run_dir / "report.json", report)
    (run_dir / "report.md").write_text(render_report(suite_name, summary, baseline, fails, results), encoding="utf-8")
    report["report_md"] = str(run_dir / "report.md")
    return report


def latest_run(root: Path, cfg: dict, suite_name: str) -> Path | None:
    rd = suite_dir(root, cfg, suite_name) / "runs"
    runs = sorted(p for p in rd.iterdir() if (p / "report.json").exists()) if rd.is_dir() else []
    return runs[-1] if runs else None


def promote(root: Path, cfg: dict, suite_name: str, run: str | None = None, force: bool = False) -> dict:
    sdir = suite_dir(root, cfg, suite_name)
    rd = (sdir / "runs" / run) if run else latest_run(root, cfg, suite_name)
    if not rd or not (rd / "report.json").exists():
        raise SddError(f"no run to promote for suite '{suite_name}'", 2)
    rep = read_json(rd / "report.json")
    if rep.get("partial"):
        raise SddError("cannot promote a partial run (--tag/--limit); run the full suite", 2)
    if not rep.get("passed") and not force:
        raise SddError("run did not pass its gate; fix it or pass --force with a reason", 1)
    base = {"promoted_from": rd.name, "summary": rep["summary"]}
    write_json(sdir / "baseline.json", base)
    return base


def add_case(root: Path, cfg: dict, suite_name: str, case: dict) -> None:
    sdir = suite_dir(root, cfg, suite_name)
    _, cases = load_suite(root, cfg, suite_name)
    if any(c["id"] == case["id"] for c in cases):
        raise SddError(f"case id '{case['id']}' already exists in '{suite_name}'", 2)
    with open(sdir / "cases.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(case, sort_keys=True) + "\n")
