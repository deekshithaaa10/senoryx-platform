#!/usr/bin/env python3
"""PreToolUse(Write|Edit|MultiEdit|NotebookEdit): enforce the stage policy for file edits.

deny  -> source before a spec/RCA, tests before the tests stage, CLI-owned state, eval baselines
ask   -> frozen acceptance tests during build/eval/review, or any violation when enforcement=ask
"""
from _hooklib import emit, project, read_input, safe


def main():
    inp = read_input()
    ti = inp.get("tool_input") or {}
    path = ti.get("file_path") or ti.get("notebook_path") or ti.get("path")
    if not path:
        return
    root, cfg = project(inp, path)
    if root is None:
        return
    import sdd  # noqa: E402  (scripts/ is on sys.path via _hooklib)
    d = sdd.edit_policy(root, cfg, path)
    if d["decision"] == "allow":
        return
    emit({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": d["decision"],
                                 "permissionDecisionReason": f"[sdd] {d['reason']}"}})


safe(main)
