---
item: C3
planned: 2026-12-21
---

# Plan — C3

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Branch
`deekshitha/print-layout`, made from `origin/main` (27059e5).

## Approach
Add Tailwind `print:` classes to the four layout parts in `Frame` (`apps/web/components/shell.tsx`), the same variant
the pages already use: the phone menu overlay, the side menu (`aside`), the top bar (`header`), and a wrapper
`div` with `print:hidden` around the Copilot panel, so `copilot.tsx` (Akhil's) is not touched. The outer wrapper gets
`print:pl-0` and `main` gets `print:max-w-none print:p-0`. No screen class is removed.

Rejected: a CSS block in `globals.css` that hides `aside` and `header` by tag. It would also hide the Copilot
`aside` by accident today, but any page's own `aside` or `header` too.

## Tasks
1. **T1** — add the print classes to the layout · ACs: AC-1, AC-2 · files: `apps/web/components/shell.tsx` · done when: the tagged tests for AC-1 and AC-2 pass

## Files in scope
- `apps/web/components/shell.tsx`

## Test strategy
| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | unit | `tests/c3-print-layout.test.ts` | Reads `Frame` in `shell.tsx` and checks each part's class list for the print classes |
| AC-2 | unit | `tests/c3-print-layout.test.ts` | Checks the screen classes from before are all still there |

The project has no browser test runner, so the tests read the component's source. A person also checks the
printed page in the browser (print preview of the Reports page) before review.

## Risks / rollback
- A class could be added to the wrong element → the AC-2 test pins the screen classes, and the browser check
  confirms the printout. Rollback is reverting one commit.
