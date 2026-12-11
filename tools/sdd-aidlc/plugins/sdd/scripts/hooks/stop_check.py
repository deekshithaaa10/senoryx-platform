#!/usr/bin/env python3
"""Stop: non-blocking reminder when the active item's current gate is failing, or code changed
since the last gate run at a code stage."""
import os

from _hooklib import emit, project, read_input, safe


def main():
    inp = read_input()
    if inp.get("stop_hook_active"):
        return
    root, cfg = project(inp)
    if root is None:
        return
    from sddlib import common, workflow as wf
    act = common.active_id(root)
    if not act:
        return
    try:
        st = common.load_state(root, cfg, act)
    except common.SddError:
        return
    cur = wf.current_stage(st)
    if not cur:
        return
    entry = st["stages"][cur]
    msg = None
    if entry["status"] == "failed":
        msg = f"[sdd] {act}: gate '{cur}' is failing ({len(entry.get('errors') or [])} error(s)). " \
              f"Fix and re-run `.sdd/sdd gate {cur}`."
    elif cur in ("tests", "build", "review", "followup"):
        files = wf.changed_files(root, cfg["git"].get("base_branch", "main")) or []
        code = [f for f in files if common.matches_any(f, cfg["paths"]["source"] + cfg["paths"]["tests"])]
        state_m = os.path.getmtime(common.state_path(root, cfg, act))
        newer = [f for f in code if (root / f).exists() and os.path.getmtime(root / f) > state_m]
        if newer:
            msg = f"[sdd] {act}: {len(newer)} code/test file(s) changed since the last gate. " \
                  f"Run `.sdd/sdd gate {cur}` before handing off."
    if msg:
        emit({"systemMessage": msg})


safe(main)
