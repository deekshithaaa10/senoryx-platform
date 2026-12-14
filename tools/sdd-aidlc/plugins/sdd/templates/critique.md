---
item: ${id}
spec: ${spec}
critiqued: ${date}
---

# Spec critique — ${id}

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
> Severity: critical = would ship a wrong or unsafe system · high = likely defect or untestable AC ·
> medium = ambiguity a careful engineer would ask about · low = wording/clarity.

### F-1 [high] {{one-line finding}}
- Category: {{ambiguity | missing_edge_case | contradiction | conflict_with_current_behaviour | testability | nfr_gap | scope}}
- Where: {{REQ-n / AC-n / section}}
- Problem: {{what is wrong and the concrete failure it would cause}}
- Evidence: {{file:line in the codebase, or the spec lines that conflict}}
- Suggested fix: {{exact wording / new AC / new edge case}}
- Status: open
- Resolution:
- Accepted by:
