"""Parse and validate spec documents (spec.md for epic/story/chore/spike) and RCA documents (bug/hotfix).

A finding is {"severity": "error"|"warn", "line": int, "msg": str}. Any error fails the gate.
"""
from __future__ import annotations

import re
from pathlib import Path

from .common import find_section, h2_sections, load_pipelines, parse_frontmatter, unfenced_lines

ITEM_RE = re.compile(r"^\s*[-*]\s+\**((?:REQ|BR|EC|ERR|NFR)-\d+)\**")
AC_HEAD_RE = re.compile(r"^###\s+\**(AC-\d+)\**\s*[:\-–—]?\s*(.*)$")
AC_REF_RE = re.compile(r"(?<![\w.])(AC-\d+)\b")
QUAL_AC_RE = re.compile(r"\b([A-Z]\d+)\.(AC-\d+)\b")
ID_RE = re.compile(r"\b((?:REQ|BR|EC|ERR|NFR)-\d+)\b")
GWT_RE = re.compile(r"^\s*(?:[-*]\s*)?\**(Given|When|Then|And|But)\**\b", re.I)
TBD_RE = re.compile(r"\b(TBD|TBC|TODO|FIXME)\b|\?\?\?")
PLACEHOLDER_RE = re.compile(r"\{\{[^}]*\}\}")
KEYVAL_RE = re.compile(r"^\s*(?:[-*]\s*)?\**([A-Za-z][A-Za-z \-]*?)\**\s*:\s*\**\s*(.*?)\s*$")
TEST_LEVELS = {"unit", "integration", "contract", "e2e", "eval", "manual"}


def _kv(line: str):
    m = KEYVAL_RE.match(line)
    if not m:
        return None, None
    return m.group(1).strip().lower(), m.group(2).strip().strip("*").strip()


def parse_doc(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    fm, body = parse_frontmatter(text)
    offset = len(text.splitlines()) - len(body.splitlines())
    doc = {"path": str(path), "fm": fm, "items": {}, "acs": {}, "tbd": [], "placeholders": [],
           "open_questions": [], "eval_suites": [], "files_in_scope": [], "fields": {},
           "duplicate_acs": []}

    lines = list(unfenced_lines(body))
    cur_item, cur_ac = None, None
    for n, line in lines:
        ln = n + offset
        if TBD_RE.search(line):
            doc["tbd"].append((ln, line.strip()))
        if PLACEHOLDER_RE.search(line):
            doc["placeholders"].append((ln, line.strip()))
        if line.startswith("## ") or line.startswith("# "):
            cur_item, cur_ac = None, None
            continue
        m = AC_HEAD_RE.match(line)
        if m:
            acid = m.group(1)
            if acid in doc["acs"]:
                doc["duplicate_acs"].append((ln, acid))
            cur_ac = doc["acs"].setdefault(acid, {"line": ln, "title": m.group(2).strip(), "covers": [],
                                                   "given": False, "when": False, "then": False,
                                                   "level": None})
            cur_item = None
            continue
        if line.startswith("### "):
            cur_item, cur_ac = None, None
            continue
        if cur_ac is not None:
            g = GWT_RE.match(line)
            if g:
                w = g.group(1).lower()
                if w in ("given", "when", "then"):
                    cur_ac[w] = True
            k, v = _kv(line)
            if k == "covers":
                cur_ac["covers"] += [x.strip() for x in re.split(r"[,;\s]+", v) if x.strip()]
            elif k in ("test level", "level", "verify"):
                cur_ac["level"] = v.lower().split()[0] if v else None
            continue
        m = ITEM_RE.match(line)
        if m:
            cur_item = doc["items"].setdefault(m.group(1), {"line": ln, "acs": set()})
            cur_item["acs"].update(AC_REF_RE.findall(line))
            continue
        if cur_item is not None:
            if line.strip() == "" or re.match(r"^[-*]\s", line):
                cur_item = None
            else:
                cur_item["acs"].update(AC_REF_RE.findall(line))

    sections = h2_sections(body)
    _, oq = find_section(sections, "open question")
    for n, line in oq:
        s = line.strip()
        if re.match(r"^[-*]\s+\S", s) and not re.search(r"resolved|~~|^\s*[-*]\s+none\b|n/a", s, re.I):
            doc["open_questions"].append((n + offset, s))
    _, ev = find_section(sections, "eval")
    for n, line in ev:
        k, v = _kv(line)
        if k in ("suite", "suites"):
            doc["eval_suites"] += [x.strip("` ") for x in re.split(r"[,\s]+", v) if x.strip("` ")]
    _, fis = find_section(sections, "files in scope", "scope of change")
    for n, line in fis:
        m = re.match(r"^\s*[-*]\s+`?([^`\s]+)`?", line)
        if m:
            doc["files_in_scope"].append(m.group(1))
    for n, line in lines:
        k, v = _kv(line)
        if k in ("classification", "root cause class", "spec update", "golden case", "decision",
                 "regression test", "release") and v:
            doc["fields"].setdefault(k, v)
    return doc


def qualified(item_id: str, acid: str) -> str:
    return f"{item_id}.{acid}"


def validate_spec(doc: dict, parent_doc: dict | None = None, item_type: str | None = None) -> list[dict]:
    f = []
    fm = doc["fm"]
    E = lambda line, msg: f.append({"severity": "error", "line": line, "msg": msg})
    W = lambda line, msg: f.append({"severity": "warn", "line": line, "msg": msg})

    for key in ("id", "title", "type"):
        if not fm.get(key):
            E(1, f"frontmatter is missing '{key}'")
    for ln, t in doc["tbd"]:
        E(ln, f"unresolved marker (TBD/TODO/???): {t[:90]}")
    for ln, t in doc["placeholders"]:
        E(ln, f"template placeholder left in: {t[:90]}")
    for ln, t in doc["open_questions"]:
        E(ln, f"open question not resolved (mark 'Resolved: ...' or move the answer into the spec): {t[:90]}")
    for ln, a in doc["duplicate_acs"]:
        E(ln, f"duplicate acceptance criterion id {a}")

    if not doc["items"] and item_type != "spike":
        E(1, "no requirement items found (expected bullets like '- **REQ-1**: ... — ACs: AC-1')")
    if not doc["acs"]:
        E(1, "no acceptance criteria found (expected headings like '### AC-1: <title>')")

    covered_by_ac: dict[str, set] = {}
    for acid, ac in doc["acs"].items():
        for c in ac["covers"]:
            covered_by_ac.setdefault(c, set()).add(acid)

    for iid, it in doc["items"].items():
        for a in it["acs"]:
            if a not in doc["acs"]:
                E(it["line"], f"{iid} references {a}, which is not defined")
        if not (it["acs"] & set(doc["acs"])) and iid not in covered_by_ac:
            E(it["line"], f"{iid} has no acceptance criterion (add 'ACs: AC-n' or 'Covers: {iid}' on an AC)")

    parent_acs = set(parent_doc["acs"]) if parent_doc else None
    parent_id = (parent_doc or {}).get("fm", {}).get("id")
    for acid, ac in doc["acs"].items():
        for w in ("given", "when", "then"):
            if not ac[w]:
                E(ac["line"], f"{acid} is missing a '{w.capitalize()}' clause")
        if not ac["covers"] and not any(acid in it["acs"] for it in doc["items"].values()):
            E(ac["line"], f"{acid} does not trace to any requirement (add 'Covers: REQ-n')")
        for c in ac["covers"]:
            q = QUAL_AC_RE.match(c)
            if q:
                if parent_acs is not None and q.group(1) == parent_id and q.group(2) not in parent_acs:
                    E(ac["line"], f"{acid} covers {c}, which is not an AC of parent {parent_id}")
            elif ID_RE.fullmatch(c):
                if c not in doc["items"]:
                    E(ac["line"], f"{acid} covers {c}, which is not defined in this spec")
            else:
                W(ac["line"], f"{acid} covers '{c}', which is not a recognised id")
        lvl = ac["level"]
        if lvl is None:
            W(ac["line"], f"{acid} has no 'Test level:' (unit|integration|contract|e2e|eval|manual); unit assumed")
        elif lvl not in TEST_LEVELS:
            E(ac["line"], f"{acid} test level '{lvl}' is not one of {sorted(TEST_LEVELS)}")
        elif lvl == "manual":
            W(ac["line"], f"{acid} is manual-only: it will not count toward automated AC coverage")
        elif lvl == "eval" and not fm.get("ai"):
            W(ac["line"], f"{acid} is verified by eval but the spec is not marked 'ai: true'")

    if fm.get("ai") and not doc["eval_suites"]:
        E(1, "spec is marked 'ai: true' but its Eval section names no 'Suite:'")
    return f


def validate_rca(doc: dict) -> list[dict]:
    f = []
    E = lambda line, msg: f.append({"severity": "error", "line": line, "msg": msg})
    W = lambda line, msg: f.append({"severity": "warn", "line": line, "msg": msg})
    causes = load_pipelines()["root_causes"]
    if not doc["fm"].get("id"):
        E(1, "frontmatter is missing 'id'")
    for ln, t in doc["tbd"]:
        E(ln, f"unresolved marker (TBD/TODO/???): {t[:90]}")
    for ln, t in doc["placeholders"]:
        E(ln, f"template placeholder left in: {t[:90]}")
    cls = (doc["fields"].get("classification") or "").split()[0].strip("`").lower() if doc["fields"].get("classification") else ""
    if cls not in causes:
        E(1, f"'Classification:' must be one of {causes} (got '{cls or 'nothing'}')")
    if cls == "spec_gap":
        su = doc["fields"].get("spec update", "")
        if not QUAL_AC_RE.search(su):
            E(1, "spec_gap needs 'Spec update: <ITEM>.AC-n' naming the spec AC that closes the gap (e.g. S3.AC-7)")
    if cls == "eval_gap" and not doc["fields"].get("golden case"):
        E(1, "eval_gap needs 'Golden case: <suite>/<case-id>' — the failing case added to the golden set")
    if not doc["acs"]:
        E(1, "no bug acceptance criteria (expected '### AC-1: <correct behaviour>' with Given/When/Then)")
    for acid, ac in doc["acs"].items():
        for w in ("given", "when", "then"):
            if not ac[w]:
                E(ac["line"], f"{acid} is missing a '{w.capitalize()}' clause")
    if not doc["files_in_scope"]:
        W(1, "no '## Files in scope' list: the build scope check will flag every changed source file")
    return f


def spec_update_target(doc: dict) -> tuple[str, str] | None:
    m = QUAL_AC_RE.search(doc["fields"].get("spec update", "") or "")
    return (m.group(1), m.group(2)) if m else None
