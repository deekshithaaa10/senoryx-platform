"""Reads the expert's filled workbook and writes cases.jsonl for eval suite innoclique-jd-questions-v1.

    python scripts/import_labels.py                          labelling/jd-labels.xlsx -> cases.jsonl
    python scripts/import_labels.py --out <draft.jsonl>      write somewhere else first, to look before changing the suite
    python scripts/import_labels.py --replace                also change cases that already exist (needs a person's decision)

It checks every row and lists the ones that still need an answer. It writes nothing until all rows are answered or
skipped and at least 100 have answers (spec S2, section 11). A case that is already in cases.jsonl is never changed
without --replace: a wrong label is fixed with evidence and a person's agreement, never to make a run pass.
Needs openpyxl (pip install openpyxl).
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path

from openpyxl import load_workbook

SUITE = Path(__file__).resolve().parent.parent
MINIMUM = 100
# Fixed by the spec, the same for every case: these are rules, not anyone's judgment (spec S2, section 11 and AC-4).
RULES = {"json_valid": True, "rubric_relevant": True, "requirements_kept": True, "within_3_rupees": True, "judge_checked": True}
HEADERS = {"id": "JD id", "requirements": "Requirements, one per line", "mark": "Pass mark (0-100)",
           "skip": "Skip: why this JD can't be labelled", "comment": "Comments"}


def text(v) -> str:
    return "" if v is None else str(v).strip()


def requirements(cell) -> list[str]:
    out = []
    for line in text(cell).replace("\r", "\n").split("\n"):
        line = re.sub(r"^\s*(?:[-*•▪]|\d+[.)])\s*", "", line).strip()
        if line and line.casefold() not in {x.casefold() for x in out}:
            out.append(line)
    return out


def mark(cell) -> int | None:
    if isinstance(cell, bool) or cell in (None, ""):
        return None
    try:
        n = float(str(cell).strip())
    except ValueError:
        return None
    return int(n) if n.is_integer() and 0 <= n <= 100 else None


def read(path: Path, manifest: dict, digest: str) -> tuple[list[dict], list[str], dict]:
    wb = load_workbook(path, data_only=True)
    problems: list[str] = []
    if "About" in wb.sheetnames:
        made_for = {text(r[0]): text(r[1]) for r in wb["About"].iter_rows(values_only=True) if r and r[0]}
        if made_for.get("Inputs (sha256 of inputs/manifest.json)") not in (None, "", digest):
            problems.append("The JDs changed after this workbook was made (inputs/manifest.json differs). Ask whoever made it.")
    ins = wb["Instructions"]
    who = {"name": text(ins["B4"].value), "date": ins["B5"].value, "checker": text(ins["B6"].value)}
    if not who["name"]:
        problems.append("Instructions sheet: the labeller's name (B4) is empty.")
    date = who["date"]
    if isinstance(date, (dt.datetime, dt.date)):
        who["date"] = date.strftime("%Y-%m-%d")
    elif not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text(date)):
        problems.append("Instructions sheet: the date (B5) must look like 2026-12-31.")
    else:
        who["date"] = text(date)

    ws = wb["Labels"]
    head = [text(c.value) for c in ws[1]]
    col = {}
    for k, name in HEADERS.items():
        if name not in head:
            problems.append(f"Labels sheet: the column \"{name}\" is missing.")
        else:
            col[k] = head.index(name)
    if problems and len(col) < len(HEADERS):
        return [], problems, who
    by_id = {m["id"]: m for m in manifest["jds"]}
    rows, seen = [], set()
    for n, r in enumerate(ws.iter_rows(min_row=2, values_only=True), 2):
        jid = text(r[col["id"]])
        if not jid:
            continue
        if jid not in by_id:
            problems.append(f"Row {n}: {jid} is not a JD of this suite.")
            continue
        if jid in seen:
            problems.append(f"Row {n}: {jid} appears twice.")
            continue
        seen.add(jid)
        req, pm, skip, note = requirements(r[col["requirements"]]), r[col["mark"]], text(r[col["skip"]]), text(r[col["comment"]])
        if skip and (req or pm not in (None, "")):
            problems.append(f"Row {n} ({jid}): it is skipped and also has answers. Keep one or the other.")
        elif skip:
            rows.append({"id": jid, "skip": skip, "note": note})
        elif not req or mark(pm) is None:
            missing = [x for x, bad in (("requirements", not req), ("a whole-number pass mark from 0 to 100", mark(pm) is None)) if bad]
            problems.append(f"Row {n} ({jid}): needs {' and '.join(missing)}, or a reason to skip it.")
        else:
            rows.append({"id": jid, "requirements": req, "pass_mark": mark(pm), "note": note})
    missing = [i for i in by_id if i not in seen]
    if missing:
        problems.append(f"These JDs have no row: {', '.join(missing)}")
    answered = [r for r in rows if "skip" not in r]
    if not problems and len(answered) < MINIMUM:
        problems.append(f"Only {len(answered)} JDs have answers. The spec needs at least {MINIMUM}.")
    return rows, problems, who


def case(m: dict, row: dict, who: dict, book: str) -> dict:
    by = f"{who['name']}, {who['date']}" + (f", checked by {who['checker']}" if who["checker"] else "")
    c = {
        "id": m["id"],
        "input": {"file": m["file"], "title": m["title"], "round": m["round"], "requirements": row["requirements"]},
        "expected": {"json_valid": RULES["json_valid"], "rubric_relevant": RULES["rubric_relevant"],
                     "requirements_kept": RULES["requirements_kept"], "pass_mark": row["pass_mark"],
                     "within_3_rupees": RULES["within_3_rupees"], "judge_checked": RULES["judge_checked"]},
        "tags": m["tags"],
        "source": f"requirements and pass_mark: expert {by} ({book}); the other fields are fixed by spec S2, section 11",
    }
    if row.get("note"):
        c["note"] = row["note"]
    return c


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--workbook", type=Path, default=SUITE / "labelling" / "jd-labels.xlsx")
    ap.add_argument("--out", type=Path, default=SUITE / "cases.jsonl")
    ap.add_argument("--replace", action="store_true", help="allow changing cases already in the output file")
    args = ap.parse_args()
    raw = (SUITE / "inputs" / "manifest.json").read_bytes()
    manifest = json.loads(raw)
    rows, problems, who = read(args.workbook, manifest, hashlib.sha256(raw).hexdigest())
    if problems:
        print(f"Nothing written. {len(problems)} thing(s) to fix in {args.workbook.name}:")
        for p in problems:
            print(f"  - {p}")
        return 1
    try:
        book = str(args.workbook.resolve().relative_to(SUITE)).replace("\\", "/")
    except ValueError:
        book = args.workbook.name
    by_id = {m["id"]: m for m in manifest["jds"]}
    new = {r["id"]: case(by_id[r["id"]], r, who, book) for r in rows if "skip" not in r}

    old = {}
    if args.out.exists():
        for line in args.out.read_text(encoding="utf-8").splitlines():
            if line.strip():
                c = json.loads(line)
                old[c["id"]] = c
    changed = [i for i in new if i in old and (old[i]["expected"], old[i]["input"]) != (new[i]["expected"], new[i]["input"])]
    if changed and not args.replace:
        print(f"Nothing written. {len(changed)} case(s) already in {args.out.name} would change: {', '.join(changed[:20])}")
        print("A label is changed only with evidence and a person's agreement. If that is the case, run again with --replace.")
        return 1
    merged = {**old, **{i: c for i, c in new.items() if i not in old or i in changed}}
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        for i in sorted(merged):
            f.write(json.dumps(merged[i], ensure_ascii=False) + "\n")
    skipped = [r for r in rows if "skip" in r]
    hold = sum("holdout" in c["tags"] for c in merged.values())
    added = [i for i in new if i not in old]
    print(f"wrote {len(merged)} cases ({hold} holdout) to {args.out}: {len(added)} new, {len(changed)} changed")
    for r in skipped:
        print(f"  skipped {r['id']}: {r['skip']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
