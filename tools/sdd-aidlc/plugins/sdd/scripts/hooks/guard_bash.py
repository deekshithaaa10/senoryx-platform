#!/usr/bin/env python3
"""PreToolUse(Bash): close the shell side door around the edit policy.

- deny `git commit --no-verify`
- deny shell writes to CLI-owned files (sdd/work/*/state.json, .sdd/*, eval baseline.json)
- ask before `git push` while the active item has not passed its ship gate
"""
import re

from _hooklib import emit, project, read_input, safe

WRITE_HINT = re.compile(r"(>|\btee\b|\bsed\s+-i|\bperl\s+-pi|\bcp\b|\bmv\b|\brm\b|\btruncate\b|open\(.+['\"]w)")
PROTECTED = re.compile(r"(state\.json|baseline\.json|\.sdd/(events\.jsonl|counter\.json|active))")


def main():
    inp = read_input()
    cmd = (inp.get("tool_input") or {}).get("command") or ""
    if not cmd:
        return
    root, cfg = project(inp)
    if re.search(r"\bgit\s+commit\b.*--no-verify", cmd):
        emit(_dec("deny", "commit hooks may not be skipped (--no-verify)"))
        return
    if root is None:
        return
    uses_cli = ".sdd/sdd" in cmd or "sdd.py" in cmd
    if PROTECTED.search(cmd) and WRITE_HINT.search(cmd) and not uses_cli:
        emit(_dec("deny", "state.json / baseline.json / .sdd/* are written by the sdd CLI only "
                          "(gates record progress; `sdd eval promote` writes baselines)"))
        return
    if re.search(r"\bgit\s+push\b", cmd):
        from sddlib import common, workflow as wf
        act = common.active_id(root)
        if act:
            try:
                st = common.load_state(root, cfg, act)
            except common.SddError:
                return
            ship = st["stages"].get("ship")
            if ship and ship["status"] != "passed" and not st.get("cancelled"):
                cur = wf.current_stage(st)
                emit(_dec("ask", f"{act} is at stage '{cur}' and has not passed its ship gate. Push anyway?"))


def _dec(d, reason):
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": d,
                                   "permissionDecisionReason": f"[sdd] {reason}"}}


safe(main)
