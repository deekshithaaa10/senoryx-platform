"""AC -> test (-> result) -> code traceability.

Tests are linked to acceptance criteria by a qualified tag anywhere in or just above the test:
    S3.AC-2   (item id + '.' + AC id)
The tag is attributed to the nearest enclosing test definition above it (pytest, unittest,
jest/vitest/mocha, JUnit/Kotlin, Go, Rust). Source files may carry the same tag in a comment
("implements S3.AC-2") to pre-fill the code column; reviewers fill the rest in trace.md.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path

from .common import rel, walk_files

TEST_DEF_RES = [
    re.compile(r"^\s*(?:async\s+)?def\s+(test\w*)"),                       # python
    re.compile(r"\b(?:it|test|specify)(?:\.\w+)?\(\s*(['\"`])(.+?)\1"),   # js/ts
    re.compile(r"^\s*func\s+(Test\w+)"),                                   # go
    re.compile(r"^\s*(?:public\s+|private\s+|protected\s+|internal\s+)?(?:void|fun)\s+`?([\w ]+?)`?\s*\("),  # java/kotlin
    re.compile(r"^\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)\s*\("),             # rust
]
LOOKBACK = 40


def _find(lines: list[str], rng) -> str | None:
    for j in rng:
        for rx in TEST_DEF_RES:
            m = rx.search(lines[j])
            if m:
                return m.groups()[-1].strip()
    return None


def _test_name(lines: list[str], idx: int) -> str | None:
    ahead = range(idx + 1, min(len(lines), idx + 6))
    back = range(idx, max(-1, idx - LOOKBACK), -1)
    own = _find(lines, [idx])
    if own:
        return own
    # a tag in a comment/decorator line directly above a test definition belongs to that test;
    # a comment inside a test body belongs to the enclosing test (found by looking back)
    markers = ("#", "//", "@", "/*", "*", "--")
    if lines[idx].lstrip().startswith(markers):
        for j in ahead:
            s = lines[j].strip()
            if not s or s.startswith(markers):
                continue
            hit = _find(lines, [j])
            if hit:
                return hit
            break
    return _find(lines, back) or _find(lines, ahead)


def scan_tags(root: Path, patterns, item_id: str, attribute_tests: bool = True) -> dict:
    """Return {AC-n: [ {file, line, test} ]} plus '_unknown' tags with other item ids skipped."""
    rx = re.compile(r"\b" + re.escape(item_id) + r"\.(AC-\d+)\b")
    out: dict[str, list] = {}
    for p in walk_files(root, patterns):
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if item_id not in text:
            continue
        lines = text.splitlines()
        for i, line in enumerate(lines):
            for m in rx.finditer(line):
                out.setdefault(m.group(1), []).append({
                    "file": rel(root, p), "line": i + 1,
                    "test": _test_name(lines, i) if attribute_tests else None})
    return out


def parse_junit(path: Path) -> list[dict]:
    """Return [{name, classname, file, status}] with status passed|failed|skipped."""
    if not path or not path.exists():
        return []
    tree = ET.parse(path)
    out = []
    for tc in tree.iter("testcase"):
        status = "passed"
        for child in tc:
            tag = child.tag.lower()
            if tag in ("failure", "error"):
                status = "failed"
            elif tag == "skipped":
                status = "skipped" if status == "passed" else status
        out.append({"name": tc.get("name", ""), "classname": tc.get("classname", ""),
                    "file": tc.get("file", ""), "status": status})
    return out


def _match_result(test: dict, results: list[dict]) -> str | None:
    name = (test.get("test") or "").strip()
    if not name:
        return None
    hits = [r for r in results if r["name"] == name or r["name"].endswith(name) or name in r["name"]]
    if not hits:
        return None
    stem = Path(test["file"]).stem
    narrowed = [r for r in hits if stem and (stem in r["classname"] or stem in r["file"])]
    hits = narrowed or hits
    if any(r["status"] == "failed" for r in hits):
        return "failed"
    if all(r["status"] == "skipped" for r in hits):
        return "skipped"
    return "passed"


def build_matrix(root: Path, cfg: dict, item_id: str, acs: dict, junit: Path | None = None,
                 existing_code: dict | None = None) -> dict:
    tags = scan_tags(root, cfg["paths"]["tests"], item_id)
    code_tags = scan_tags(root, cfg["paths"]["source"], item_id, attribute_tests=False)
    results = parse_junit(junit) if junit else []
    rows, orphans = [], sorted(set(tags) - set(acs))
    for acid in sorted(acs, key=lambda a: int(a.split("-")[1])):
        ac = acs[acid]
        tests = tags.get(acid, [])
        for t in tests:
            t["result"] = _match_result(t, results) if results else None
        code = [f"{c['file']}:{c['line']}" for c in code_tags.get(acid, [])]
        prior = (existing_code or {}).get(acid, "")
        if prior and prior not in ("", "—", "(reviewer to fill)"):
            code = [prior] if not code else sorted(set(code) | {prior})
        level = ac.get("level") or "unit"
        rows.append({"ac": acid, "title": ac.get("title", ""), "level": level, "tests": tests,
                     "code": code})
    automated = [r for r in rows if r["level"] not in ("manual", "eval")]
    covered = [r for r in automated if r["tests"]]
    cov = (len(covered) / len(automated)) if automated else 1.0
    return {"item": item_id, "rows": rows, "orphan_tags": orphans, "coverage": cov,
            "has_results": bool(results)}


def row_status(r: dict) -> str:
    if r["level"] == "manual":
        return "MANUAL"
    if r["level"] == "eval":
        return "EVAL"
    if not r["tests"]:
        return "NO TEST"
    res = [t.get("result") for t in r["tests"]]
    if any(x == "failed" for x in res):
        return "FAIL"
    if res and all(x == "passed" for x in res):
        return "PASS"
    if any(x is None for x in res):
        return "TAGGED"
    return "SKIPPED"


def render_md(m: dict) -> str:
    out = [f"# Traceability matrix — {m['item']}", "",
           f"AC→test coverage (automated ACs): **{m['coverage']:.0%}**", "",
           "| AC | Title | Level | Tests | Code | Status |", "|---|---|---|---|---|---|"]
    for r in m["rows"]:
        tests = "<br>".join(f"`{t['file']}:{t['line']}`" + (f" {t['test']}" if t.get("test") else "")
                            for t in r["tests"]) or "—"
        code = "<br>".join(f"`{c}`" if not c.startswith("`") else c for c in r["code"]) or "(reviewer to fill)"
        out.append(f"| {r['ac']} | {r['title'].replace('|', '/')} | {r['level']} | {tests} | {code} | {row_status(r)} |")
    if m["orphan_tags"]:
        out += ["", "**Orphan tags** (tests tagged with ACs that are not in the spec): " +
                ", ".join(m["orphan_tags"])]
    out.append("")
    return "\n".join(out)


def read_code_column(trace_md: Path) -> dict:
    """Recover reviewer-filled code cells from an existing trace.md (keyed by AC id)."""
    out = {}
    if not trace_md.exists():
        return out
    for line in trace_md.read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 6 and re.fullmatch(r"AC-\d+", cells[0]):
            out[cells[0]] = cells[4]
    return out
