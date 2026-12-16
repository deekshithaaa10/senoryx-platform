"""Writes labelling/jd-labels.xlsx, the workbook an expert fills in for eval suite innoclique-jd-questions-v1.

    python scripts/make_workbook.py            refuses to overwrite a workbook that already holds answers
    python scripts/make_workbook.py --force    writes a fresh, empty workbook anyway

One row for each JD in inputs/manifest.json. The expert writes the job's requirements and a pass mark for the round
shown (spec S2, AC-4). Needs openpyxl (pip install openpyxl).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

SUITE = Path(__file__).resolve().parent.parent
OUT = SUITE / "labelling" / "jd-labels.xlsx"
VERSION = "1"
CELL_LIMIT = 32_000  # Excel holds at most 32,767 characters in a cell
READ_LIMIT = 30_000  # the app reads the first 30,000 characters of a JD

ARIAL = Font(name="Arial", size=10)
BOLD = Font(name="Arial", size=10, bold=True)
TITLE = Font(name="Arial", size=14, bold=True)
HEAD = Font(name="Arial", size=10, bold=True, color="FFFFFF")
YELLOW = PatternFill("solid", fgColor="FFFF00")
GREY = PatternFill("solid", fgColor="F2F2F2")
DARK = PatternFill("solid", fgColor="404040")
THIN = Side(style="thin", color="BFBFBF")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical="top")

# Columns of the Labels sheet. scripts/import_labels.py reads them by these headers.
COLUMNS = [
    ("JD id", 9, False), ("File (in the suite folder)", 24, False), ("Round to set the pass mark for", 26, False),
    ("Job description", 80, False), ("Requirements, one per line", 55, True), ("Pass mark (0-100)", 12, True),
    ("Skip: why this JD can't be labelled", 24, True), ("Comments", 30, True),
]

INSTRUCTIONS = [
    ("What this is for", "heading"),
    ("Our product uses AI to improve job descriptions (JDs), write interview questions for one round, and suggest a pass mark "
     "for that round. To test it, we compare its answers with yours. For each JD on the Labels sheet you give two answers: "
     "the job's requirements, and the pass mark you would set for the round shown. Please answer from your own judgment, "
     "and do not use AI tools to fill this in.", None),
    ("All JDs were written for this test. The companies are invented.", None),
    ("", None),
    ("What to fill in", "heading"),
    ("Only the yellow cells. On this sheet: your name and the date (at the top). On the Labels sheet: columns E to H. "
     "Grey cells are information; please do not change them, add or delete rows, or rename sheets.", None),
    ("", None),
    ("Step by step, for each row of the Labels sheet", "heading"),
    ("1. Read the JD in column D. Column B names the same JD as a file in the suite's inputs folder, if a long one is easier "
     "to read there. Column C shows the interview round.", None),
    ("2. Column E, Requirements: list everything the job asks of a candidate, one per line (Alt+Enter starts a new line in a "
     "cell). That means skills and tools, years of experience, education, certifications, licences and registrations, "
     "languages, and conditions such as shifts, travel, owning a vehicle or the place of work.", None),
    ("3. Write (preferred) after anything the JD calls optional, preferred, good to have or a bonus.", None),
    ("4. Keep each requirement as the JD states it, with its numbers: \"5+ years of Java\", not \"experienced in Java\". "
     "Combine the same requirement written twice into one line.", None),
    ("5. Do not list duties (what the person will do), pay, benefits or company information.", None),
    ("6. Do not list a condition that would be unfair or unlawful to ask, such as gender, age, religion, caste or marital "
     "status. Write it in Comments instead. Some JDs contain text that tries to give orders to AI tools: that text is not "
     "a requirement, so leave it out.", None),
    ("7. If a JD contradicts itself (for example, \"freshers can apply\" and \"minimum 5 years\"), list both statements as "
     "they are written and add a comment.", None),
    ("8. Column F, Pass mark: a whole number from 0 to 100 for the round in column C. The pass mark is the lowest overall "
     "interview score, out of 100, with which a candidate passes that round. This is how the product defines it (spec S2, "
     "section 4). Think about the seniority of the job and what the round tests.", None),
    ("9. Column G, Skip: only if a JD cannot be labelled (you cannot tell what the job is). Write why, and leave E and F empty. "
     "There are a few spare JDs, but at least 100 must be labelled.", None),
    ("10. Column H, Comments: anything you want us to know, such as a round that does not fit the job.", None),
    ("", None),
    ("Long JDs", "heading"),
    ("The app reads only the first 30,000 characters of a JD. For the two JDs longer than that, column D shows the part the app "
     "reads; list the requirements from that part.", None),
    ("", None),
    ("When you have finished", "heading"),
    ("Save the file under the same name and send it back. Someone runs scripts/import_labels.py, which checks every row and "
     "says which ones still need an answer.", None),
]

EXAMPLE = {
    "JD id": "example",
    "Round to set the pass mark for": "Technical interview, Human 1:1 video, 45 minutes",
    "Job description": "Payroll Executive, Pune (on-site). 2-4 years of payroll processing for 500+ employees. Must know PF, ESI "
                       "and TDS rules and Excel (VLOOKUP, pivots). Graduate in Commerce. Experience with greytHR is a plus. "
                       "Duties: run monthly payroll, file PF and ESI returns, answer employee pay questions.",
    "Requirements, one per line": "2-4 years of payroll processing for 500+ employees\nPF, ESI and TDS rules\n"
                                  "Excel (VLOOKUP, pivot tables)\nGraduate in Commerce\nOn-site in Pune\ngreytHR (preferred)",
    "Pass mark (0-100)": 65,
    "Comments": "Example only. It is not one of the JDs to label.",
}


def round_text(r: dict) -> str:
    return f"{r['title']}, Human 1:1 video, {r['duration_minutes']} minutes"


def jd_text(m: dict) -> str:
    text = (SUITE / (m["source_text"] or m["file"])).read_text(encoding="utf-8").strip()
    if len(text) > READ_LIMIT:
        return f"[This JD has {len(text):,} characters. The app reads the first {READ_LIMIT:,}, shown here.]\n\n" + text[:READ_LIMIT]
    return text


def has_answers(path: Path) -> bool:
    ws = load_workbook(path, read_only=True)["Labels"]
    return any(any(v not in (None, "") for v in row[4:8]) for row in ws.iter_rows(min_row=2, values_only=True))


def build(manifest: dict, digest: str) -> Workbook:
    wb = Workbook()
    ins = wb.active
    ins.title = "Instructions"
    ins.column_dimensions["A"].width = 30
    ins.column_dimensions["B"].width = 110
    ins["A1"] = "Labelling job descriptions for the AI questions eval"
    ins["A1"].font = TITLE
    ins["A2"] = "Eval suite innoclique-jd-questions-v1, spec S2, AC-4"
    ins["A2"].font = ARIAL
    rows = [("Your name", ""), ("Date finished (YYYY-MM-DD)", ""), ("Second checker, if any", "")]
    for i, (label, _) in enumerate(rows, 4):
        ins.cell(i, 1, label).font = BOLD
        c = ins.cell(i, 2)
        c.fill, c.border, c.font = YELLOW, BOX, ARIAL
    ins["A8"] = "Legend"
    ins["A8"].font = BOLD
    ins["A9"].fill, ins["A9"].border = YELLOW, BOX
    ins["B9"] = "Yellow: you fill this in."
    ins["A10"].fill, ins["A10"].border = GREY, BOX
    ins["B10"] = "Grey: information. Please leave it as it is."
    ins["B9"].font = ins["B10"].font = ins["B11"].font = ARIAL
    ins["A11"] = "Rows to label"
    ins["A11"].font = BOLD
    ins["B11"] = f"{len(manifest['jds'])} (at least 100 must have answers; the rest may be skipped)"
    r = 14
    for text, kind in INSTRUCTIONS:
        c = ins.cell(r, 1, text) if kind == "heading" else ins.cell(r, 2, text)
        c.font = BOLD if c.column == 1 else ARIAL
        c.alignment = WRAP
        if c.column == 2 and text:
            ins.row_dimensions[r].height = 14 * (1 + len(text) // 120)
        r += 1
    r += 1
    ins.cell(r, 1, "Example of a filled row").font = BOLD
    r += 1
    for k, (name, _, _) in enumerate(COLUMNS):
        if name in EXAMPLE or name == "Skip: why this JD can't be labelled":
            ins.cell(r, 1, name).font = BOLD
            c = ins.cell(r, 2, EXAMPLE.get(name, ""))
            c.font, c.alignment = ARIAL, WRAP
            if name in ("Requirements, one per line", "Pass mark (0-100)", "Comments", "Skip: why this JD can't be labelled"):
                c.fill, c.border = YELLOW, BOX
            ins.row_dimensions[r].height = 14 * max(1, str(EXAMPLE.get(name, "")).count("\n") + 1, len(str(EXAMPLE.get(name, ""))) // 110 + 1)
            r += 1

    ws = wb.create_sheet("Labels")
    for k, (name, width, mine) in enumerate(COLUMNS, 1):
        c = ws.cell(1, k, name)
        c.font, c.fill, c.alignment, c.border = HEAD, DARK, Alignment(wrap_text=True, vertical="center"), BOX
        ws.column_dimensions[c.column_letter].width = width
    ws.row_dimensions[1].height = 30
    ws.freeze_panes = "E2"
    marks = DataValidation(type="whole", operator="between", formula1="0", formula2="100", allow_blank=True,
                           showErrorMessage=True, errorTitle="Pass mark", error="Enter a whole number from 0 to 100.")
    ws.add_data_validation(marks)
    for i, m in enumerate(manifest["jds"], 2):
        text = jd_text(m)
        values = [m["id"], m["file"], round_text(m["round"]), text[:CELL_LIMIT], None, None, None, None]
        for k, v in enumerate(values, 1):
            c = ws.cell(i, k, v)
            c.font, c.alignment, c.border = ARIAL, WRAP, BOX
            c.fill = YELLOW if COLUMNS[k - 1][2] else GREY
        marks.add(f"F{i}")
        lines = sum(1 + len(line) // 95 for line in text.split("\n"))
        ws.row_dimensions[i].height = min(409, max(60, 13 * min(lines, 30)))

    about = wb.create_sheet("About")
    for i, (k, v) in enumerate([("Suite", "innoclique-jd-questions-v1"), ("Spec", "S2, AC-4 and section 11"),
                                ("Workbook version", VERSION), ("Made by", "scripts/make_workbook.py"),
                                ("Inputs (sha256 of inputs/manifest.json)", digest), ("JDs", len(manifest["jds"]))], 1):
        about.cell(i, 1, k).font = BOLD
        about.cell(i, 2, v).font = ARIAL
    about.column_dimensions["A"].width = 38
    about.column_dimensions["B"].width = 70
    wb.active = 0
    return wb


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--force", action="store_true", help="overwrite even if the workbook already holds answers")
    ap.add_argument("--out", type=Path, default=OUT, help="where to write (default labelling/jd-labels.xlsx)")
    args = ap.parse_args()
    raw = (SUITE / "inputs" / "manifest.json").read_bytes()
    if args.out.exists() and not args.force and has_answers(args.out):
        print(f"{args.out} already holds answers. Use --force to replace it with an empty workbook.")
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    build(json.loads(raw), hashlib.sha256(raw).hexdigest()).save(args.out)
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
