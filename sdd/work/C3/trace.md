# Traceability matrix — C3

AC→test coverage (automated ACs): **100%**

| AC | Title | Level | Tests | Code | Status |
|---|---|---|---|---|---|
| AC-1 | Printed pages show only the page | unit | `tests/c3-print-layout.test.ts:25` C3.AC-1 printing hides the menu, top bar, overlay and Copilot, and the page uses the full width | `apps/web/components/shell.tsx:50`<br>`apps/web/components/shell.tsx:51`<br>`apps/web/components/shell.tsx:52`<br>`apps/web/components/shell.tsx:72`<br>`apps/web/components/shell.tsx:82`<br>`apps/web/components/shell.tsx:83` | PASS |
| AC-2 | The screen is unchanged | unit | `tests/c3-print-layout.test.ts:32` C3.AC-2 the screen layout keeps every class it had | `apps/web/components/shell.tsx:50`<br>`apps/web/components/shell.tsx:51`<br>`apps/web/components/shell.tsx:52`<br>`apps/web/components/shell.tsx:72`<br>`apps/web/components/shell.tsx:82`<br>`apps/web/components/shell.tsx:83` | PASS |
