---
item: S12
planned: 2026-12-21
---

# Plan — S12

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Approach
All server work stays in the Reports section of `services/core-node/reporting-analytics-service.ts` (lines 148-183),
following its pattern: plain SQL through `db(c, tx => …)` under the caller's tenant (`packages/server-kit/http.ts:71`),
`staff(...HIRING)` for hiring staff (line 10), `csv()` for downloads (line 182) and `audit()` for each export (line 175).

- **One range helper.** A new `rangeOf(c)` reads `from`, `to` and `days` and returns `{ from, to, days }` (India
  calendar days) or throws `INC_SYS_001` with the four ERR-1 messages, in the order AC-1 checks them. `days` is used only
  when `from` and `to` are both absent; it keeps today's `daysOf` rule (1-365, else 90, line 164) and becomes the `days`
  calendar days ending today in India time. SQL turns the days into instants once:
  `$from::date::timestamp AT TIME ZONE 'Asia/Kolkata'` (start, included) and `($to::date + 1)::timestamp AT TIME ZONE
  'Asia/Kolkata'` (end, excluded), so EC-2's edges are exact.
- **One job helper.** `jobOf(c, tx)` returns `''` for no job, `INC_SYS_001` (400) for a non-UUID, and `INC_JOB_001`
  (404) when the job is not a live job of the caller's organization (the same check as `loadBoard`, line 124). It runs
  before any audit row is written.
- **Summary.** `funnel(tx, jobId, range)` and `byInterviewer(tx, range)` keep their columns and shapes (Copilot reads
  them, EC-1) and only swap `NOW() - days` for the range. `byWeek` becomes `periods(tx, range)`: one `generate_series`
  of weeks (Monday, `date_trunc('week', … AT TIME ZONE 'Asia/Kolkata')`) when the range is 92 days or fewer, else of
  months, LEFT JOINed to one grouped count of interviews in the range, instead of today's two subqueries per week. The
  answer gains `range: { from, to, group }` and `periods` replaces `weeks` (only the Reports page reads `weeks`).
- **Spending.** `GET /reports/usage` uses `staff('org_admin')` and returns `{ range, ...await aiUsage({ tenantId, from,
  to }) }` from `packages/server-kit/ai.ts` (Akhil's S6 AC-29). Reports never reads `ai_provider_usage_logs` and never
  turns his amount strings into numbers.
- **Downloads.** `/reports/export` takes the same range and job. Each type gets its date rule from section 4; `usage`
  is org admins only (checked before the audit row) and is built from `aiUsage`. The file is named
  `<type>-<from>-to-<to>.csv`, sends `cache-control: private, no-store` and `x-content-type-options: nosniff`, and the
  audit summary becomes "Exported the <type> report as CSV, <d Mon yyyy> to <d Mon yyyy>".
- **Screen helpers** in `apps/web/lib/format.ts`, next to `isoDay` (line 7) and `inr` (line 20, unchanged):
  `rupees(v)` (`Intl.NumberFormat('en-IN')`, INR, always 2 decimals), `quickRange(pick, today = isoDay())` and
  `rangeProblem(from, to)`.
- **Screen.** `apps/web/app/(app)/reports/page.tsx` keeps its tabs and `useParam` address state (line 9). The Period
  pick becomes From and To date boxes plus the three quick picks; `days=N` links still work through `quickRange`. The
  chart draws `periods`; org admins (`useMe().role`) get a Spending card and a Spending download. A "Print or save as
  PDF" button calls `window.print()`. Filters, tabs and buttons get `print:hidden`; a `hidden print:block` heading
  shows "Hiring numbers", the organization, job, dates and "Printed on … India time by <name>" (`useMe()`,
  `date()`, `time()`). The app layout already hides the menu, top bar and Copilot on paper (C3, C4).

Rejected: a new reports module or route file (the service already holds Reports); rounding money in JavaScript
(section 4 forbids it); swapping `aiUsage` with `connectAiUsage()` in tests (AC-4 and AC-5 must see his real strings);
a date-picker library (plain `<input type="date">` is enough); touching `apps/web/components/ui.tsx` or `shell.tsx`
(not Suhas's).

## Tasks
1. **T1** — Range and job helpers; summary filtered by dates and job, with `range` in the answer · ACs: AC-1, AC-2, AC-8, AC-9 · files: `services/core-node/reporting-analytics-service.ts` · done when: tagged tests for AC-1, AC-2 and AC-8, and the summary, job and role parts of AC-9, pass, and `tests/copilot-actions.test.ts` still passes
2. **T2** — `periods` (weeks up to 92 days, else months) replacing `weeks`; empty ranges · ACs: AC-3, AC-10 · files: `services/core-node/reporting-analytics-service.ts` · done when: tagged tests for AC-3 and the summary half of AC-10 pass
3. **T3** — `GET /reports/usage` for org admins through `aiUsage` · ACs: AC-4, AC-5, AC-9, AC-10 · files: `services/core-node/reporting-analytics-service.ts` · done when: the API parts of AC-4 and AC-5, the usage parts of AC-9 and the usage half of AC-10 pass
4. **T4** — CSV downloads by dates and job, the `usage` CSV, file names, no-cache headers and audit summaries · ACs: AC-5, AC-7, AC-9 · files: `services/core-node/reporting-analytics-service.ts` · done when: AC-7, the CSV row of AC-5 and the CSV and header parts of AC-9 pass
5. **T5** — `rupees()`, `quickRange()` and `rangeProblem()` in `format.ts` · ACs: AC-4, AC-12 · files: `apps/web/lib/format.ts` · done when: AC-12 and the `rupees()` checks of AC-4 pass
6. **T6** — Reports screen: date filter, quick picks, old `days` links, periods chart, Spending card and download, print button and print heading · ACs: AC-6, AC-13 · files: `apps/web/app/(app)/reports/page.tsx` · done when: the web typecheck passes and the manual checks of AC-6 and AC-13 are done in the browser and written to `sdd/work/S12/manual-checks.md`
7. **T7** — Speed with a year of data; tune the T1-T3 queries if needed (no new indexes or migrations) · ACs: AC-14 · files: `services/core-node/reporting-analytics-service.ts` · done when: AC-14 passes

## Files in scope
- services/core-node/reporting-analytics-service.ts
- apps/web/app/(app)/reports/page.tsx
- apps/web/lib/format.ts

## Test strategy
| AC | Level | Test file (planned) | Notes |
|---|---|---|---|
| AC-1 | integration | tests/s12-reports.test.ts | Recruiter in a new org; counts `entity_audit_logs` before and after |
| AC-2 | integration | tests/s12-reports.test.ts | Jobs J and K, applications and interviews inserted by SQL at the India-time edges |
| AC-3 | integration | tests/s12-reports.test.ts | Interviews inserted by SQL; checks 14 weeks and 4 months |
| AC-4 | integration | tests/s12-reports.test.ts | Usage rows inserted by SQL, as `tests/ai-usage.test.ts` does; the real `aiUsage`; also imports `rupees` from `apps/web/lib/format.ts` |
| AC-5 | integration | tests/s12-reports.test.ts | Unpriced rows (`estimated_cost_inr` NULL), 2.675 and 0.005 rows; reads the usage CSV with `parseCsv` |
| AC-6 | manual | sdd/work/S12/manual-checks.md | Browser print preview and "Save as PDF" for a recruiter and the org admin, light and dark theme |
| AC-7 | integration | tests/s12-reports.test.ts | Candidates, applications and scorecards inserted by SQL; reads files with `parseCsv`; counts 5 audit rows |
| AC-8 | integration | tests/s12-reports.test.ts | Rows dated relative to now in India time; `days=30`, `14`, none, `abc` |
| AC-9 | integration | tests/s12-reports.test.ts | Two new orgs A and B; A's admin, recruiter and interviewer; seed expert `alex@experts.example`; platform admin `morgan@platform.example` with no org open |
| AC-10 | integration | tests/s12-reports.test.ts | A new org with no rows in January 2026 |
| AC-12 | unit | tests/s12-report-dates.test.ts | Imports `quickRange` and `rangeProblem` from `apps/web/lib/format.ts`, as `tests/b1-report-pass-mark.test.ts` imports `passNote` |
| AC-13 | manual | sdd/work/S12/manual-checks.md | Browser check of the screen as a recruiter and the org admin, including `/reports?tab=numbers&days=30` |
| AC-14 | integration | tests/s12-reports-speed.test.ts | Its own file and database: 2,000 applications, 500 interviews and 5,000 usage rows by SQL; 1 warm-up, then 30 timed requests each |

### Manual checks (AC-6, AC-13)
Done in the browser on the local app after T6, with the results (pass or fail, and what was seen) written to
`sdd/work/S12/manual-checks.md`.
- **AC-6:** load the data of AC-2 and AC-4 into one organization. As the recruiter, then as the org admin, open
  Reports → Numbers, set 2026-10-01 to 2026-12-21 and job J, press "Print or save as PDF" and save as PDF. In each PDF
  check: "Hiring numbers", the organization's name, "Job: " and J's title, "From 1 Oct 2026 to 21 Dec 2026", "Printed
  on … India time by" and the person's name; Candidates 3 and Applied, Shortlisted and Hired 1; "All jobs" under the
  interviews and interviewers cards; no menu, top bar, Copilot, filters, tabs or buttons. Only the org admin's PDF has
  the Spending card with "₹19.63". Repeat once in the dark theme: the PDF is dark text on white.
- **AC-13:** with the sample data, as the recruiter and then the org admin: open Reports → Numbers; check the From and
  To dates, the three quick picks and the "Print or save as PDF" button; change the dates and see the figures change;
  choose a job and reload, and the dates and job stay (they are in the address); open Downloads and see the same dates
  and "All jobs" next to the interviewers download; open `/reports?tab=numbers&days=30` and see "Last 30 days" chosen.
  Only the org admin sees the Spending card and the Spending download.

All integration tests use `tests/support.ts` (`start()`, `signIn()`, `is()`, `withTenant()`), a new organization made
through `POST /organizations` and people added through `POST /memberships`, as `tests/s2-overview.test.ts` does. Every
test name carries its tag, for example `S12.AC-1`.

## Risks / rollback
- **Copilot reads the summary** (`services/intelligent/copilot-tools.ts:349`). `funnel` and `interviewers` keep their
  names and shapes; `tests/copilot-actions.test.ts` (S6.AC-13) runs after T1 and at the end.
- **`weeks` is removed.** Only the Reports page reads it (checked with a search on 21 December 2026); T1 to T6 land
  together on one branch, so the page and the API never disagree on main.
- **Speed of `aiUsage`** is Akhil's. If AC-14 fails because of it, T7 reports it to Akhil instead of changing his code.
- **Time zones.** Every boundary is computed in SQL in Asia/Kolkata; AC-2 and AC-3 pin the edges.
- **Rollback:** no migrations or new tables, so reverting the merge commit restores the old Reports.
