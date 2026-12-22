# Traceability matrix — S12

AC→test coverage (automated ACs): **100%**

| AC | Title | Level | Tests | Code | Status |
|---|---|---|---|---|---|
| AC-1 | The date range and its errors | integration | `tests/s12-reports.test.ts:17` S12.AC-1 the summary takes a start and an end date, and refuses wrong ones with a message and no audit row | (reviewer to fill) | PASS |
| AC-2 | The figures match the data, edges included | integration | `tests/s12-reports.test.ts:30` S12.AC-2 the figures count only the chosen dates, with the edges in India time, and the chosen job | (reviewer to fill) | PASS |
| AC-3 | Weeks or months | integration | `tests/s12-reports.test.ts:52` S12.AC-3 interviews are grouped by week for 92 days or fewer, and by month for longer ranges | (reviewer to fill) | PASS |
| AC-4 | Spending by month and kind | integration | `tests/s12-reports.test.ts:74` S12.AC-4 org admins see spending by month and kind in rupees, through aiUsage | (reviewer to fill) | PASS |
| AC-5 | Rounding and usage records without a price | integration | `tests/s12-reports.test.ts:92` S12.AC-5 amounts are rounded from their own sums, and records without a price are counted but not added | (reviewer to fill) | PASS |
| AC-6 | Printing the Numbers page | manual | — | (reviewer to fill) | MANUAL |
| AC-7 | CSV downloads follow the dates | integration | `tests/s12-reports.test.ts:111` S12.AC-7 the CSV downloads follow the dates and the job, and each one is written to the activity history | (reviewer to fill) | PASS |
| AC-8 | Old callers keep working | integration | `tests/s12-reports.test.ts:148` S12.AC-8 old callers that send only days, or nothing, keep working with the fields Copilot reads | (reviewer to fill) | PASS |
| AC-9 | Who sees what | integration | `tests/s12-reports.test.ts:166` S12.AC-9 each organization sees only its own numbers, only org admins see spending, and wrong jobs are refused | (reviewer to fill) | PASS |
| AC-10 | Empty ranges | integration | `tests/s12-reports.test.ts:203` S12.AC-10 a range with no data gives zeros and empty lists | (reviewer to fill) | PASS |
| AC-12 | The date picker logic | unit | `tests/s12-report-dates.test.ts:9` S12.AC-12 the quick picks and old days links give the right dates, and a start after the end is caught on screen | (reviewer to fill) | PASS |
| AC-13 | The Reports screen | manual | — | (reviewer to fill) | MANUAL |
| AC-14 | Response time | integration | `tests/s12-reports-speed.test.ts:13` S12.AC-14 the summary and the spending answer within 300 ms at p95 for 365 days of data | (reviewer to fill) | PASS |
