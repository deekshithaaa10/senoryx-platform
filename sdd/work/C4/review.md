---
item: C4
reviewed: 2026-12-21
---

# Review — C4

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

Reviewed: the working-tree diff `git diff -- apps/web/app/globals.css` on branch `deekshitha/print-layout`
(on top of C3, commit 7363c29; not committed yet), the spec, `plan.md` and `tests/c4-print-light-colours.test.ts`.
**I did not run tests, typecheck or a build.** A build gate was running the suite on the same machine, so this
review only read files and used light git and grep commands. Test results come from that gate, not from this review.

## Verdict
approve: the dark colour block and the dark `.input` rule now sit inside `@media not print`. The light values are
still written once, in `:root`. Every dark value is unchanged. There are no critical or high findings.
Two low findings are open: one dark-only rule left outside the change, and how strict the tests are.

Browser check before the review (21 Dec 2026, Claude for Deekshitha, plan's manual check):
- On the Reports Numbers page in the dark theme, the screen colours were dark (body text `rgb(238, 243, 255)`).
- With the print media rules forced on, body text was `rgb(11, 22, 52)` (`#0b1634`, the light `--text`) and the cards were white.
- Switching back restored the dark colours.
- This was print-media emulation, not a real print preview or PDF. Input boxes and the selected-tab underline (F-1) were not checked.

## Traceability
See `trace.md` (AC → code → test). The Code column entries below are for the person who updates trace.md
(this review does not edit trace.md):

| AC | Code |
|---|---|
| AC-1 | `apps/web/app/globals.css:6`<br>`apps/web/app/globals.css:15`<br>`apps/web/app/globals.css:61` |
| AC-2 | `apps/web/app/globals.css:16`<br>`apps/web/app/globals.css:61` |

(`:6` is the `:root` light block, written once. `:15` is `@media not print {` around the dark block at `:16-23`. `:61` is the
screen-only dark `.input` rule.)

Reverse traceability: there are two hunks, and both serve AC-1, with AC-2 guarding them:
- the dark block wrapped at `:14-24`, including the new comment at `:14`
- the `.input` rule at `:61`

There is no scope creep. The other changed files are `.sdd/counter.json` and `.sdd/events.jsonl`, which the workflow tool
manages. The spec, the C4 work folder and the test are untracked and still need to be committed.

Checks made and found correct (not findings):
- **Tailwind v4 / Lightning CSS.**
  - Installed versions: `tailwindcss` 4.3.5, `@tailwindcss/postcss` 4.3.5 (`apps/web/postcss.config.mjs` is its only plugin), `lightningcss` 1.33.0.
  - `not print` is a plain Media Queries level 3 query. A conditional `@media` directly inside `@layer components` is a normal conditional group rule, not CSS nesting.
  - The current dev output `apps/web/.next/static/css/app/layout.css` (written 13:44 today) keeps both rules: `@media not print { [data-theme='dark'] {` at :1664, and `@media not print { [data-theme='dark'] .input` at :1805, still inside `@layer components` (:1738).
  - `@tailwindcss/postcss` runs the Lightning CSS optimise step only when `NODE_ENV==="production"`, and no production build output was inspected. Lightning CSS keeps `not <media-type>` queries as they are, so I expect no change there.
- **`color-scheme`.** `color-scheme: dark` (`:17`) is now inside the screen-only block. On paper the inherited value is `light` from `:root` (`:7`), so form controls and scrollbars get no dark UA styling. Nothing leaks.
- **Theme modes.** The theme script sets `data-theme` to `light` or `dark`, including for "Same as this device" (`apps/web/components/theme.tsx:7`). The catch path also sets `dark` (`:8`). So every dark case is the `[data-theme='dark']` selector that is now screen-only.
- **Other dark-only styling.**
  - The only other dark selectors are the logo variants `[[data-theme=dark]_&]:hidden/block` (`apps/web/components/theme.tsx:31-32`). The spec puts them out of scope, and C3 hides the app menu in print.
  - Hard-coded colours in `apps/web` are fixed for both themes, for example `bg-[#2a86f0]` bars in `reports/page.tsx:27-33`, the `login/page.tsx:24` dark panel (`lg:` only), and the `room.tsx` video tiles. They print the same in either theme, so they are not part of C4.
  - The one rule that changes the printout by theme is F-1.

## Findings
### F-1 [low] In the dark theme, the selected tab's underline still prints in the pale green
- Area: correctness
- Where: apps/web/app/globals.css:91 (`[data-theme='light'] .tab[aria-selected='true'] { border-color: #4fb52f; }`), apps/web/app/globals.css:90 (`border-color: var(--green)`, `#8be36f` from `:10`), apps/web/components/ui.tsx:182 (Tabs), apps/web/app/(app)/reports/page.tsx:14 (the Reports tab bar has no `print:hidden`)
- Problem:
  - The darker underline is tied to `[data-theme='light']` rather than to "not dark". In the dark theme on paper, `.tab[aria-selected='true']` keeps `--green` (`#8be36f`), a pale green that is hard to see on white.
  - In the light theme it prints as `#4fb52f`.
  - So the Reports Numbers printout still differs by theme. BR-1 says "paper always gets the light colours", and this is the one rule left that does not.
  - It is cosmetic: only a 2 px underline under "Numbers", and the text is readable. The tests cannot catch it because they look only for `[data-theme='dark']` strings.
- Suggested fix:
  - Option 1: make the darker underline apply on paper too, for example `@media print { .tab[aria-selected='true'] { border-color: #4fb52f; } }` next to `:91`.
  - Option 2: write `:91` as `:root:not([data-theme='dark']) .tab[...]` and add the screen-only dark rule for the pale green.
  - Option 3: hide the tab bar in print (`print:hidden` in `ui.tsx:181`).
  - Or record it in the spec's out-of-scope list.
- Status: open
- Resolution:
- Accepted by:

### F-2 [low] The tests match exact source text, so some regressions pass and harmless edits fail
- Area: test_quality
- Where: tests/c4-print-light-colours.test.ts:21-24, tests/c4-print-light-colours.test.ts:38
- Problem:
  - **Quote style.** `outside("[data-theme='dark']")` (`:23`) only counts the single-quoted form. A new dark rule outside the media query written as `[data-theme="dark"]` or `[data-theme=dark]` would still apply on paper, and AC-1 would pass.
  - **"Written once" check.** It checks only `--text: #0b1634` (`:24`). A print-only copy of the other light values, such as `--bg`, `--panel` or `--muted`, would still pass NFR-1's check.
  - **AC-2 location.** AC-2 (`:38`) checks that each dark line exists somewhere in the file, not that it is inside the `[data-theme='dark']` block. AC-1's `:21-23` partly covers this.
  - **Fragility.** Both tests depend on exact spacing and line breaks (for example `"[data-theme='dark'] {"` at `:21`, and the full declaration lines at `:31-36`), so a reformat would fail them.
  - Both tests passed before the fix's screen side was written; AC-2 was allowed green before implementation by Deekshitha. That is expected for a guard test and is not part of this finding.
- Suggested fix:
  - Match the selector with a regex that accepts any quote style, for example `/\[data-theme=['"]?dark['"]?\]/g`, inside and outside the screen-only blocks.
  - For "written once", check every custom property name declared in `:root` that also appears in the dark block. Each light value should appear only in `:root`.
  - For AC-2, take the text of the `[data-theme='dark']` block inside `screenOnly` and compare its declarations after normalising whitespace.
- Status: open
- Resolution:
- Accepted by:
