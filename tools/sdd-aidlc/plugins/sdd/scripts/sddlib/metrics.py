"""Team metrics from .sdd/events.jsonl (append-only).

  escaped defects per release   bugs/hotfixes created with --escaped --release R
  escape rate                   escaped defects in R / stories+chores shipped in R
  AC->test coverage             latest coverage recorded at the tests/build/review gates, per item
  eval pass rate                eval runs that passed their gate / all gated eval runs
  rework rate                   items reopened at least once / items that passed their first gate
  first-pass gate rate          gate stages passed on attempt 1 / gate stages passed
  root causes                   distribution of triage classifications
"""
from __future__ import annotations

from collections import Counter, defaultdict


def compute(events: list[dict], items: list[dict]) -> dict:
    shipped_by_rel = defaultdict(list)
    escaped_by_rel = defaultdict(list)
    causes = Counter()
    coverage = {}
    evals_total = evals_passed = 0
    gate_first = gate_passed = 0
    reworked, started = set(), set()
    for e in events:
        t = e.get("type")
        if t == "shipped" and e.get("item_type") in ("story", "chore", "bug", "hotfix"):
            shipped_by_rel[e.get("release") or "unreleased"].append(e["item"])
        elif t == "item_created" and e.get("escaped"):
            escaped_by_rel[e.get("release") or "unknown"].append(e["item"])
        elif t == "defect" and e.get("root_cause"):
            causes[e["root_cause"]] += 1
        elif t == "gate":
            if "coverage" in e:
                coverage[e["item"]] = e["coverage"]
            if e.get("result") == "passed":
                gate_passed += 1
                started.add(e["item"])
                if int(e.get("attempt", 1)) == 1:
                    gate_first += 1
        elif t == "eval_run":
            evals_total += 1
            evals_passed += 1 if e.get("passed") else 0
        elif t == "rework":
            reworked.add(e["item"])
    releases = sorted(set(shipped_by_rel) | set(escaped_by_rel))
    per_release = []
    for r in releases:
        feats = [i for i in shipped_by_rel.get(r, []) if i[:1] in ("S", "C")]
        esc = escaped_by_rel.get(r, [])
        per_release.append({"release": r, "shipped": len(shipped_by_rel.get(r, [])),
                            "features_shipped": len(feats), "escaped_defects": len(esc),
                            "escape_rate": (len(esc) / len(feats)) if feats else None, "escaped_items": esc})
    open_items = [i["id"] for i in items if not _finished(i)]
    return {
        "per_release": per_release,
        "ac_test_coverage": {"mean": (sum(coverage.values()) / len(coverage)) if coverage else None,
                             "below_100": sorted(k for k, v in coverage.items() if v < 1.0)},
        "eval_pass_rate": (evals_passed / evals_total) if evals_total else None,
        "eval_runs": evals_total,
        "rework_rate": (len(reworked) / len(started)) if started else None,
        "reworked_items": sorted(reworked),
        "first_pass_gate_rate": (gate_first / gate_passed) if gate_passed else None,
        "root_causes": dict(causes),
        "open_items": open_items,
    }


def _finished(st: dict) -> bool:
    last = list(st["stages"])[-1]
    return st["stages"][last]["status"] in ("passed", "skipped") or bool(st.get("cancelled"))


def render(m: dict) -> str:
    f = lambda v: "n/a" if v is None else f"{v:.0%}"
    out = ["# SDD/EDD metrics", "",
           "| Metric | Value |", "|---|---|",
           f"| Mean AC→test coverage | {f(m['ac_test_coverage']['mean'])} |",
           f"| Eval pass rate | {f(m['eval_pass_rate'])} ({m['eval_runs']} runs) |",
           f"| Rework rate | {f(m['rework_rate'])} |",
           f"| First-pass gate rate | {f(m['first_pass_gate_rate'])} |",
           f"| Open items | {len(m['open_items'])} |", "",
           "## Escaped defects per release", "",
           "| Release | Shipped | Features | Escaped defects | Escape rate |", "|---|---|---|---|---|"]
    for r in m["per_release"]:
        out.append(f"| {r['release']} | {r['shipped']} | {r['features_shipped']} | {r['escaped_defects']} | {f(r['escape_rate'])} |")
    if not m["per_release"]:
        out.append("| — | 0 | 0 | 0 | n/a |")
    out += ["", "## Root causes (triaged defects)", ""]
    if m["root_causes"]:
        total = sum(m["root_causes"].values())
        out += ["| Root cause | Count | Share |", "|---|---|---|"]
        for k, v in sorted(m["root_causes"].items(), key=lambda kv: -kv[1]):
            out.append(f"| {k} | {v} | {v / total:.0%} |")
    else:
        out.append("No triaged defects yet.")
    if m["ac_test_coverage"]["below_100"]:
        out += ["", "Items below 100% AC→test coverage: " + ", ".join(m["ac_test_coverage"]["below_100"])]
    out.append("")
    return "\n".join(out)
