#!/usr/bin/env python3
"""SessionStart: brief the session on the active work item, its stage and the next command."""
from _hooklib import emit, project, read_input, safe


def main():
    inp = read_input()
    root, cfg = project(inp)
    if root is None:
        return
    from sddlib import common, workflow as wf
    act = common.active_id(root)
    lines = [f"[sdd] Spec-driven + eval-driven project '{cfg.get('project')}' (enforcement: {cfg.get('enforcement')})."]
    if act:
        try:
            st = common.load_state(root, cfg, act)
            cur = wf.current_stage(st)
            if cur:
                info = wf.stage_info(cur)
                lines.append(f"Active item {st['id']} ({st['type']}{', ai' if st.get('ai') else ''}): {st['title']} — "
                             f"stage '{cur}' ({st['stages'][cur]['status']}). Next: {info['command']}. "
                             f"Exit gate: {info['gate']}.")
            else:
                lines.append(f"Active item {st['id']} is complete. Start the next one with /sdd:new or /sdd:triage.")
        except common.SddError:
            lines.append(f"Active item {act} has no state; run `.sdd/sdd status --all`.")
    else:
        lines.append("No active work item. Source/test edits are gated: start with /sdd:new (feature) or /sdd:triage (bug).")
    lines.append("Gates are recorded only by `.sdd/sdd gate <stage>`; never hand-edit state.json or eval baselines.")
    emit({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": " ".join(lines)}})


safe(main)
