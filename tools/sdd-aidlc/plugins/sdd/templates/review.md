---
item: ${id}
reviewed: ${date}
---

# Review — ${id}

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

## Verdict
{{approve | changes required}} — {{one-line summary}}

## Traceability
See `trace.md` (AC → code → test). Reviewer fills the Code column for any AC whose source is not tagged.

## Findings
### F-1 [medium] {{finding}}
- Area: {{correctness | security | performance | error_handling | observability | standards | spec_drift | test_quality}}
- Where: {{file:line}}
- Problem: {{…}}
- Suggested fix: {{…}}
- Status: open
- Resolution:
- Accepted by:
