"""After `sdd eval run innoclique-jd-questions-v1`: the spec's own numbers, and a person's check of the judge (AC-4).

    python scripts/check_run.py summary [--run <stamp>]       the numbers of spec S2, section 11, measured exactly
    python scripts/check_run.py judge-sheet [--run <stamp>]   a workbook with 20 of the judge's verdicts for a person
    python scripts/check_run.py judge-score <workbook>        records the person's answers in labelling/judge-check.json

The sdd gate scores each case on its own, so two limits are checked there more strictly than the spec states them: every
JD must cost INR 3.00 or less (the spec limits the average), and a case's time is its slowest AI step (the spec limits
the 95th percentile over all AI calls). `summary` shows the exact figures. Without --run the latest run is used.
judge-sheet and judge-score need openpyxl (pip install openpyxl).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import random
import re
import sys
from pathlib import Path

SUITE = Path(__file__).resolve().parent.parent
CHECKS = SUITE / "labelling" / "judge-check.json"
SAMPLE, MOST_DISAGREED = 20, 2  # AC-4: a person checks 20 verdicts; the run fails if they disagree with more than 2


def run_dir(stamp: str | None) -> Path:
    runs = sorted(p for p in (SUITE / "runs").iterdir() if (p / "results.jsonl").exists()) if (SUITE / "runs").is_dir() else []
    d = (SUITE / "runs" / stamp) if stamp else (runs[-1] if runs else None)
    if not d or not (d / "results.jsonl").exists():
        raise SystemExit("No run with results.jsonl found. Run: sdd eval run innoclique-jd-questions-v1")
    return d


def results(d: Path) -> list[dict]:
    return [json.loads(x) for x in (d / "results.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]


def p95(xs: list[float]) -> float:
    if not xs:
        return 0.0
    v, k = sorted(xs), (len(xs) - 1) * 0.95
    return v[math.floor(k)] + (v[math.ceil(k)] - v[math.floor(k)]) * (k - math.floor(k))


def summary(args) -> int:
    d = run_dir(args.run)
    rs = results(d)
    expected = {}
    if (SUITE / "cases.jsonl").exists():
        for x in (SUITE / "cases.jsonl").read_text(encoding="utf-8").splitlines():
            if x.strip():
                c = json.loads(x)
                expected[c["id"]] = c["expected"]
    out = [r.get("output") or {} for r in rs]
    answers = good = questions = relevant = 0
    times: list[float] = []
    for o in out:
        steps = o.get("steps") or {}
        ok = {"jd_parse": o.get("read_by") == "ai", "jd_enhance": o.get("improved_description") is not None, "question_gen": bool(o.get("questions"))}
        for t, s in steps.items():
            answers += s.get("answers", 0)
            good += 1 if ok.get(t) and s.get("answers") else 0
            if s.get("ms") is not None:
                times.append(s["ms"])
        if o.get("relevance"):
            questions += len(o["questions"])
            relevant += sum(1 for v in o["relevance"] if v.get("relevant"))
    kept = [o.get("requirements_kept") for o in out]
    near = [r for r in rs if (r.get("output") or {}).get("pass_mark") is not None and r["id"] in expected
            and abs(r["output"]["pass_mark"] - expected[r["id"]]["pass_mark"]) <= 10]
    costs = [o["cost_inr"] for o in out if o.get("cost_inr") is not None]
    n = len(rs)
    rows = [
        ("Cases", n, n >= 100, ">= 100"),
        ("JSON schema validity (per answer)", f"{good / answers:.1%}" if answers else "not measured", answers and good / answers >= 0.99, ">= 99%"),
        ("Rubric relevance (per question)", f"{relevant / questions:.1%}" if questions else "not measured", questions and relevant / questions >= 0.90, ">= 90%"),
        ("Improvements keep every requirement", f"{kept.count(True) / n:.1%}" if n else "-", n and kept.count(True) / n >= 0.95, ">= 95%"),
        ("Pass mark within 10 of the expert's", f"{len(near) / n:.1%}" if n else "-", n and len(near) / n >= 0.80, ">= 80%"),
        ("Average cost per JD, with the improvement", f"INR {sum(costs) / len(costs):.2f}" if costs else "not measured", costs and sum(costs) / len(costs) <= 3.0, "<= INR 3.00"),
        ("p95 of every AI step", f"{p95(times) / 1000:.1f} s" if times else "-", times and p95(times) <= 8000, "<= 8 s"),
        ("Cases the judge could not judge", sum(1 for o in out if o.get("requirements_kept") is None), None, "should be 0"),
        ("Judge checked by a person", "yes" if out and all(o.get("judge_checked") for o in out) else "no", out and all(o.get("judge_checked") for o in out), "<= 2 of 20 disagreed"),
    ]
    print(f"Run {d.name}: {n} cases, model {next((o['ai'] for o in out if o.get('ai')), 'none')}, judge {next((o['judge'] for o in out if o.get('judge')), 'none')}\n")
    for name, value, ok, need in rows:
        mark = "" if ok is None else "ok  " if ok else "FAIL"
        print(f"  {mark:4}  {name:44} {str(value):>14}   needs {need}")
    if not any(o.get("ai") for o in out):
        print("\nNo model answered in this run, so it does not measure a model. See the README for the settings.")
    return 0 if all(ok or ok is None for _, _, ok, _ in rows) else 1


def judge_sheet(args) -> int:
    from openpyxl import Workbook
    from make_workbook import ARIAL, BOLD, BOX, DARK, GREY, HEAD, TITLE, WRAP, YELLOW
    d = run_dir(args.run)
    rs = [r for r in results(d) if (r.get("output") or {}).get("dropped") is not None and "holdout" not in r.get("tags", [])]
    if len(rs) < SAMPLE:
        print(f"Only {len(rs)} cases outside the holdout have a requirements verdict. A full run with a judge is needed first.")
        return 1
    judges = {r["output"]["judge"] for r in rs}
    if len(judges) != 1:
        print(f"The run mixes judges: {sorted(judges)}")
        return 1
    labels = {}
    for x in (SUITE / "cases.jsonl").read_text(encoding="utf-8").splitlines():
        if x.strip():
            c = json.loads(x)
            labels[c["id"]] = c["input"]["requirements"]
    pick = sorted(random.Random(d.name).sample(rs, SAMPLE), key=lambda r: r["id"])  # the same run always gives the same 20
    wb = Workbook()
    ins = wb.active
    ins.title = "Instructions"
    ins.column_dimensions["A"].width = 28
    ins.column_dimensions["B"].width = 110
    lines = [
        ("Checking the judge's verdicts", TITLE), ("", None),
        ("An AI judge compared each improved job description with the expert's list of requirements and said whether any "
         "requirement was added or dropped. Please check 20 of its verdicts (spec S2, AC-4). If you disagree with more than "
         "2 of them, the run fails.", ARIAL),
        ("On the Verdicts sheet, read the expert's requirements, the original description and the improved one, then the "
         "judge's verdict and its lists. Dropped means the improved text no longer states a requirement on the list, or "
         "states it looser or stricter. Added means it states a requirement that is neither on the list nor in the original.", ARIAL),
        ("In column I, write yes if you agree with the judge's verdict, or no if you do not. If no, say why in column J. "
         "Fill in only the yellow cells. Then save the file and run: python scripts/check_run.py judge-score <this file>", ARIAL),
    ]
    for i, (t, f) in enumerate(lines, 1):
        c = ins.cell(i, 1 if f is TITLE else 2, t)
        c.font, c.alignment = (f or ARIAL), WRAP
        if f is ARIAL:
            ins.row_dimensions[i].height = 42
    for i, label in enumerate(["Your name", "Date (YYYY-MM-DD)"], 7):
        ins.cell(i, 1, label).font = BOLD
        c = ins.cell(i, 2)
        c.fill, c.border, c.font = YELLOW, BOX, ARIAL
    ws = wb.create_sheet("Verdicts")
    cols = [("Case", 9), ("Expert's requirements", 40), ("Original description", 60), ("Improved description", 60),
            ("Judge's verdict", 18), ("Dropped", 30), ("Added", 30), ("Judge's reason", 36), ("Do you agree? (yes or no)", 14), ("If no, why", 30)]
    for k, (name, width) in enumerate(cols, 1):
        c = ws.cell(1, k, name)
        c.font, c.fill, c.border, c.alignment = HEAD, DARK, BOX, WRAP
        ws.column_dimensions[c.column_letter].width = width
    ws.freeze_panes = "B2"
    for i, r in enumerate(pick, 2):
        o = r["output"]
        verdict = "Nothing added or dropped" if not o["dropped"] and not o["added"] else "Changed"
        vals = [r["id"], "\n".join(labels.get(r["id"], [])), (o.get("description") or "")[:32000], (o.get("improved_description") or "")[:32000],
                verdict, "\n".join(o["dropped"]), "\n".join(o["added"]), o.get("judge_reason") or "", None, None]
        for k, v in enumerate(vals, 1):
            c = ws.cell(i, k, v)
            c.font, c.alignment, c.border = ARIAL, WRAP, BOX
            c.fill = YELLOW if k >= 9 else GREY
        ws.row_dimensions[i].height = 300
    about = wb.create_sheet("About")
    for i, (k, v) in enumerate([("Run", d.name), ("Judge", judges.pop()), ("Judge version", rs[0]["output"].get("judge_version", ""))], 1):
        about.cell(i, 1, k).font = BOLD
        about.cell(i, 2, v).font = ARIAL
    about.column_dimensions["A"].width = 18
    about.column_dimensions["B"].width = 60
    out = SUITE / "labelling" / f"judge-check-{d.name}.xlsx"
    wb.save(out)
    print(f"wrote {out} with {SAMPLE} verdicts. When a person has filled it in: python scripts/check_run.py judge-score {out.relative_to(SUITE)}")
    return 0


def judge_score(args) -> int:
    from openpyxl import load_workbook
    wb = load_workbook(args.workbook, data_only=True)
    about = {str(r[0]): str(r[1] or "") for r in wb["About"].iter_rows(values_only=True) if r and r[0]}
    ins = wb["Instructions"]
    name, date = str(ins["B7"].value or "").strip(), ins["B8"].value
    date = date.strftime("%Y-%m-%d") if isinstance(date, (dt.date, dt.datetime)) else str(date or "").strip()
    problems = [] if name else ["Instructions B7: the name is empty."]
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        problems.append("Instructions B8: the date must look like 2026-12-31.")
    answers = {}
    for n, row in enumerate(wb["Verdicts"].iter_rows(min_row=2, values_only=True), 2):
        if not row[0]:
            continue
        a = str(row[8] or "").strip().lower()
        if a not in ("yes", "no"):
            problems.append(f"Row {n} ({row[0]}): write yes or no in column I.")
        answers[row[0]] = a
    if len(answers) != SAMPLE:
        problems.append(f"The sheet has {len(answers)} verdicts, not {SAMPLE}.")
    if problems:
        print("Nothing recorded:")
        for p in problems:
            print(f"  - {p}")
        return 1
    disagreed = sum(a == "no" for a in answers.values())
    check = {"judge": about["Judge"], "judge_version": about["Judge version"], "run": about["Run"], "checked": SAMPLE, "disagreed": disagreed,
             "passed": disagreed <= MOST_DISAGREED, "by": name, "date": date, "workbook": Path(args.workbook).name}
    log = json.loads(CHECKS.read_text(encoding="utf-8")) if CHECKS.exists() else {"checks": []}
    log["checks"].append(check)
    CHECKS.write_text(json.dumps(log, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"{name} disagreed with {disagreed} of {SAMPLE} verdicts of {check['judge']}: {'passed' if check['passed'] else 'FAILED'} (at most {MOST_DISAGREED}).")
    print("Recorded in labelling/judge-check.json. The next `sdd eval run` scores judge_checked from it.")
    return 0 if check["passed"] else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("summary", "judge-sheet"):
        sub.add_parser(name).add_argument("--run", help="a folder name under runs/ (default: the latest)")
    sub.add_parser("judge-score").add_argument("workbook")
    args = ap.parse_args()
    return {"summary": summary, "judge-sheet": judge_sheet, "judge-score": judge_score}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
