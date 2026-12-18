# Traceability matrix — B1

AC→test coverage (automated ACs): **100%**

| AC | Title | Level | Tests | Code | Status |
|---|---|---|---|---|---|
| AC-1 | A report uses the round's pass mark | integration | `tests/b1-report-pass-mark.test.ts:12` B1.AC-1 S9.AC-7 a report and the Reports list use the pass mark of the round<br>`tests/b1-report-pass-mark.test.ts:25` B1.AC-1 the pass note at, below and without a pass mark | `services/core-node/reporting-analytics-service.ts:85`<br>`apps/web/lib/format.ts:27`<br>`apps/web/app/(app)/reports/[id]/page.tsx:31`<br>`apps/web/app/(app)/reports/page.tsx:18` | PASS |
| AC-2 | The AI interview weight is called what it counts | unit | `tests/b1-report-pass-mark.test.ts:31` B1.AC-2 S9.AC-7 the AI weight is called AI interview | `apps/web/lib/format.ts:29`<br>`apps/web/app/(app)/jobs/[id]/page.tsx:154`<br>`apps/web/app/(app)/jobs/[id]/page.tsx:158` | PASS |
