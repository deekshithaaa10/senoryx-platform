---
item: C3
reviewed: 2026-12-21
---

# Review — C3

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

Reviewed: the working-tree diff `git diff origin/main -- apps/web/components/shell.tsx` on branch
`deekshitha/print-layout` (not committed yet), the spec, `plan.md` and `tests/c3-print-layout.test.ts`.
**I did not run tests, typecheck or a build.** A build gate was running the suite on the same machine, so this
review only read files and used light git and grep commands. Test results come from that gate, not from this review.

## Verdict
approve: the four layout parts get the `print:` classes the spec asks for, no screen class was removed, and
`copilot.tsx` was not touched. There are no critical or high findings. One medium spec gap (dark theme on paper)
and three low findings are open. They come from outside `shell.tsx`, or they are about test evidence.

Browser check after the review (21 Dec 2026, Claude for Deekshitha): on the Reports Numbers page in the light theme, the print rules were switched on for the screen. The side menu and top bar were hidden, `main` had no maximum width, the wrapper had no left padding, and both came back when switched off. The dark theme, an open Copilot panel and a showing toast were not checked (see F-1 to F-3).

## Traceability
See `trace.md` (AC → code → test). The Code column entries below are for the person who updates trace.md
(this review does not edit trace.md):

| AC | Code |
|---|---|
| AC-1 | `apps/web/components/shell.tsx:50`<br>`apps/web/components/shell.tsx:51`<br>`apps/web/components/shell.tsx:52`<br>`apps/web/components/shell.tsx:72`<br>`apps/web/components/shell.tsx:82`<br>`apps/web/components/shell.tsx:83` |
| AC-2 | `apps/web/components/shell.tsx:50`<br>`apps/web/components/shell.tsx:51`<br>`apps/web/components/shell.tsx:52`<br>`apps/web/components/shell.tsx:72`<br>`apps/web/components/shell.tsx:82`<br>`apps/web/components/shell.tsx:83` |

Reverse traceability: every changed hunk serves AC-1, and AC-2 guards it. The changes are:
- wrapper `print:pl-0` (:50)
- overlay `print:hidden` (:51)
- aside `print:hidden` (:52)
- header `print:hidden` (:72)
- Copilot wrapper `<div className="print:hidden">` (:82)
- main `print:max-w-none print:p-0` (:83)

There is no scope creep. The other changed files are `.sdd/counter.json` and `.sdd/events.jsonl`, which the
workflow tool manages. The spec, the C3 work folder and the test are untracked and still need to be committed.

Checks made and found correct (not findings):
- **CSS order.** The installed Tailwind is 4.3.5. In `node_modules/tailwindcss/dist/lib.mjs` the `print` variant
  is registered after the breakpoint variants. So `print:pl-0` comes after `lg:pl-[248px]` in the CSS. This
  matters on landscape A4, where the printable width can pass 1024 px and `lg:` applies. For the same reason,
  `print:p-0` comes after `sm:px-7`, and `print:hidden` comes after the base `flex`.
- **Copilot panel.** It is `position: fixed` (`apps/web/components/copilot.tsx:66`). A `display: none` wrapper
  hides fixed children, so wrapping it at `shell.tsx:82` hides it in print. The wrapper has no z-index or
  transform, so it creates no new stacking context and changes nothing on screen.
- **Ctrl+K dialog.** The `CommandBar` modal dialog sits inside the header (`shell.tsx:74`, `showModal` at :97).
  It does not render while its ancestor is `display: none`.
- **Signed-in pages.** No page under `apps/web/app/(app)` uses `fixed` positioning. The only `sticky` use is
  `interviews/[id]/feedback/page.tsx:42` (`lg:sticky`), which is harmless on paper. `reports/[id]/page.tsx:18`
  already has its own Print button and `print:hidden`, and now loses the menu and top bar too.

## Findings
### F-1 [medium] In the dark theme, the printout is likely light text on white paper
- Area: spec_drift
- Where: apps/web/app/globals.css:14-17 (dark `--text: #eef3ff`, `--muted`, `--dim`), apps/web/app/globals.css:34 (`body { color: var(--text) }`), apps/web/app/layout.tsx:15 (`data-theme="dark"` default)
- Problem:
  - BR-1 wants a signed-in page to print as "only its own content". S12 AC-6 relies on C3 for a readable PDF of
    the Numbers page.
  - When "Background graphics" is off (Chrome's default), the browser drops the dark backgrounds. The text
    colours stay near-white, so a user in the dark theme (the default, or "system" on a dark OS) gets a
    nearly blank PDF.
  - This problem existed before C3 and is outside `shell.tsx`. Neither the spec nor the plan mentions it, and the
    source-only tests cannot catch it.
- Suggested fix: Decide with Suhas whether this belongs in C3 or in a follow-up chore. One fix is a
  `@media print` block in `globals.css` that applies the light palette, for example setting the light
  `--bg/--text/--muted/--dim/...` values on `[data-theme='dark']`. This changes `globals.css`, so the
  spec's scope and NFR-1 wording, and the plan's Files in scope, would need updating. At least add it to the
  spec's out-of-scope list so S12 AC-6 knows about it.
- Status: open
- Resolution:
- Accepted by:

### F-2 [low] A toast that is showing when the user prints still prints over the page
- Area: spec_drift
- Where: apps/web/components/ui.tsx:30 (toast container: `popover="manual"`, `fixed ... bottom-5`), apps/web/app/layout.tsx:17 (`ToastProvider` wraps the whole app, outside `Shell`)
- Problem:
  - Toasts live in the root layout and are not affected by the new rules in `shell.tsx`.
  - A toast stays visible for 4 s, or 8 s for errors (`ui.tsx:22`), in the top layer with fixed positioning.
    If the user prints in that window, the toast is printed on the page. With fixed positioning it may repeat
    on every page.
  - Example: download a CSV on S12's Downloads tab, which shows a toast, then press "Print or save as PDF".
  - This goes against BR-1 ("no menu, top bar, Copilot panel or overlay" lists the shell parts only, but the
    rule's intent is "only its own content").
- Suggested fix: Add `print:hidden` to the toast container at `ui.tsx:30`. This is one class in a file
  outside the plan's Files in scope, so record it in the spec and plan, or leave it to a follow-up and list it
  as out of scope.
- Status: open
- Resolution:
- Accepted by:

### F-3 [low] The plan's manual print-preview check has no recorded evidence
- Area: test_quality
- Where: sdd/work/C3/plan.md:33-34 ("A person also checks the printed page in the browser ... before review"), tests/c3-print-layout.test.ts:5-7 (tests read source text only)
- Problem:
  - Both tests read the source and check class names. They would still pass if the printout were wrong for
    reasons outside those strings: Tailwind not producing the classes, the theme colours (F-1), the toast
    (F-2), or a CSS conflict.
  - The plan covers this with a person checking print preview, but nothing in `sdd/work/C3/` records that this
    check was done.
- Suggested fix: Before ship, have Deekshitha (or Suhas on the Reports page) open print preview in both light and
  dark themes, on desktop width with Copilot open and the phone menu open. Record the result, who did it and the
  date in this review's Resolution or in the PR description.
- Status: open
- Resolution:
- Accepted by:

### F-4 [low] The AC-1 Copilot check matches exact source text, so it can fail after harmless edits
- Area: test_quality
- Where: tests/c3-print-layout.test.ts:27 (`/<div className="print:hidden">\s*<Copilot /`)
- Problem:
  - The other parts are checked by class list through `classesOf`. The Copilot wrapper is checked by an
    exact string.
  - The test would fail on an equivalent edit, such as adding a class to the wrapper, using a template
    literal, or moving `print:hidden` onto a fragment parent. This cannot make the test pass when the code is
    wrong; it only makes the test fragile.
  - AC-2 (`:32-46`) does not list the new wrapper among the parts it checks for "no new screen class".
    Today the exact match in AC-1 is what stops someone adding one.
- Suggested fix: Find the element that wraps `<Copilot` and check that its class list includes `print:hidden`
  and that every one of its classes starts with `print:`. This keeps both guarantees without depending on the
  exact text.
- Status: open
- Resolution:
- Accepted by:
