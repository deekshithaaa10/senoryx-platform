#!/usr/bin/env python3
"""PostToolUse(Write|Edit|MultiEdit): validate spec/RCA documents as they are written, and flag
an approved spec that has drifted from its approved hash."""
import os
from pathlib import Path

from _hooklib import emit, project, read_input, safe


def main():
    inp = read_input()
    ti = inp.get("tool_input") or {}
    path = ti.get("file_path")
    if not path:
        return
    root, cfg = project(inp, path)
    if root is None:
        return
    from sddlib import common, spec as specmod
    p = Path(path) if os.path.isabs(path) else root / path
    relp = common.rel(root, p)
    is_spec = relp.startswith(cfg["paths"]["specs"] + "/") and relp.endswith(".md")
    is_rca = relp.startswith(cfg["paths"]["work"] + "/") and p.name == "rca.md"
    if not (is_spec or is_rca) or not p.exists():
        return
    doc = specmod.parse_doc(p)
    fs = specmod.validate_rca(doc) if is_rca else specmod.validate_spec(doc, None, doc["fm"].get("type"))
    errs = [f for f in fs if f["severity"] == "error"]
    notes = []
    if errs:
        notes.append(f"[sdd] {relp}: {len(errs)} gate error(s) — " +
                     "; ".join(f"L{f['line']}: {f['msg']}" for f in errs[:8]) +
                     (" …" if len(errs) > 8 else ""))
    iid = str(doc["fm"].get("id") or "").upper()
    if iid:
        try:
            st = common.load_state(root, cfg, iid)
            ap = (st.get("approvals") or {}).get("spec")
            shipped = (st["stages"].get("ship") or {}).get("status") == "passed"
            if ap and not shipped and ap.get("hash") != common.file_hash(p):
                notes.append(f"[sdd] {iid}'s spec changed after approval by {ap.get('by')}. Before ship: "
                             f"`.sdd/sdd reopen critique {iid} --reason ...`, re-critique, re-approve.")
        except common.SddError:
            pass
    if notes:
        emit({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "\n".join(notes)}})


safe(main)
