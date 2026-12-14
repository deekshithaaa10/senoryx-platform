---
item: ${id}
planned: ${date}
---

# Plan — ${id}

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Approach
{{Design in a few paragraphs: components touched, data flow, key decisions and rejected alternatives.}}

## Tasks
1. **T1** — {{change}} · ACs: AC-1, AC-2 · files: `{{path}}` · done when: tagged tests for AC-1/AC-2 pass
2. **T2** — {{change}} · ACs: AC-3 · files: `{{path}}`

## Files in scope
- {{src/module/**}}

## Test strategy
| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | unit | {{tests/…}} | |

## Risks / rollback
- {{risk → mitigation}}
