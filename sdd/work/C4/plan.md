---
item: C4
planned: 2026-12-21
---

# Plan — C4

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.

## Branch
`deekshitha/print-layout`, after C3, so Suhas reviews both print changes in one pull request.

## Approach
Wrap the `[data-theme='dark']` colour block and the `[data-theme='dark'] .input` rule in `apps/web/app/globals.css`
in `@media not print { ... }`. On screen nothing changes. On paper the dark values never apply, so the light
values in `:root` are used, whichever theme is chosen.

Rejected: a `@media print` block that repeats every light value. It would have to be kept in step with `:root`
by hand.

## Tasks
1. **T1** — limit the dark theme rules to the screen · ACs: AC-1, AC-2 · files: `apps/web/app/globals.css` · done when: the tagged tests for AC-1 and AC-2 pass

## Files in scope
- `apps/web/app/globals.css`

## Test strategy
| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | unit | `tests/c4-print-light-colours.test.ts` | Reads `globals.css`: dark rules only inside `@media not print`, light values once |
| AC-2 | unit | `tests/c4-print-light-colours.test.ts` | Every dark value from before is still in the file |

The tests read the stylesheet's source. A person also checks a dark-theme printout in the browser before review.

## Risks / rollback
- A browser that ignores `not print` would lose the dark theme on screen → `@media not print` is supported by every current browser; the browser check confirms the screen. Rollback is reverting one commit.
