---
id: S12
title: Reports numbers, usage cost, PDF and date filter
type: story
parent: E1
ai: false
status: draft
created: 2026-12-21
---

# S12 — Reports numbers, usage cost, PDF and date filter

> The spec is the source of truth. Code, tests, evals and reviews trace back to the IDs below.

## 1. Context
Plan tasks 43 ("Reports API: hiring funnel, usage cost in INR, export") and 44 ("Recruiter dashboard and reports
screens"). On 21 December 2026 the team decided that Suhas builds both, in `reporting-analytics-service` and the Reports
screens, while Deekshitha keeps S9 and the scoreboard tables and reviews this work (`docs/team.md:76`). S9 stays the
spec for the ranking, the scorecard list and the evidence page and its export. This story covers only the "Numbers" and
"Downloads" parts of Reports. Deekshitha agreed on 21 December 2026 that the date filter, including the one on the
`scorecards` CSV, belongs to S12, and S9's change log says so.

What exists today:
- `GET /reports/summary` (`services/core-node/reporting-analytics-service.ts:166`) returns the funnel, the interviewers
  table and interviews per week. The period is `days` (1 to 365, anything else means 90, line 164), a rolling window of
  `days` × 24 hours. Weeks are capped at 84 days (line 163). The job filter applies to the funnel only, and accepts any
  string (line 151).
- `GET /reports/export` (line 171) returns CSV only, for `scorecards`, `candidates`, `funnel` and `interviewers`.
  `scorecards` and `candidates` ignore the period, and no download uses the job filter. The Downloads tab always asks
  for 365 days and shows no filters (`apps/web/app/(app)/reports/page.tsx:15` and `:40`).
- The Numbers tab has a job pick and a "Period" pick of 30, 90 or 365 days, read from `days` in the address (line 9).
- Usage costs are written by Akhil's router to `ai_provider_usage_logs.estimated_cost_inr`
  (`services/intelligent/llm-router-service.ts:109`). Akhil's only reader of them is `/internal/llm/budgets` (line 249),
  which is internal and covers the current month only. No customer-facing cost report exists.
- The report page hides its buttons when printed (`apps/web/app/(app)/reports/[id]/page.tsx`, `print:hidden`). Since
  Deekshitha's C3 and C4 (merged into main on 21 December 2026), the app layout (`apps/web/components/shell.tsx`) hides
  its menu, top bar and Copilot on paper, and printing always uses the light colours.
- Akhil's Copilot calls `GET /reports/summary?days=`, reads `funnel` and `interviewers`, and links to
  `/reports?tab=numbers&days=30` (`services/intelligent/copilot-tools.ts:349-356`). Akhil was told about the change of
  the `days` window (EC-1) on 21 December 2026 and agreed, asking that any whole number of days from 1 to 365 keeps
  working and that the fields Copilot reads keep their names. `tests/copilot-actions.test.ts` (S6.AC-13) checks this.

Decisions taken by Suhas on 21 December 2026: only org admins see spending; the PDF is the Numbers page; the date
filter has a start date, an end date and quick picks, and applies to the Numbers tab and the downloads; saved reports
are left out. The 23 findings of the critique (`sdd/work/S12/critique.md`) were applied the same day. After
Deekshitha's review the same day: the PDF is made by the browser's own print (no PDF library), and spending comes
through Akhil's API, never by reading his table. Akhil replied the same day that he adds that API as a function,
`aiUsage`, in `packages/server-kit/ai.ts` next to `aiComplete()`, as new S6 work, and asked which numbers Reports needs.
Suhas sent them, and Akhil built `aiUsage` as S6 AC-29, merged into main the same day. Deekshitha read S12 the same day
and agreed to it.

## 2. Scope
### In scope
- A start and end date on the reports API and screens, with quick picks.
- Interviews grouped by week for short ranges and by month for long ones.
- A spending report in rupees for org admins, by month and kind of usage, through Akhil's API.
- Printing the Numbers page, or saving it as PDF, through the browser.
- CSV downloads that follow the chosen dates and job, and a spending CSV for org admins.
### Out of scope
- The ranking, the scorecard list and the evidence page and its export (S9).
- The Overview page, which shows the situation right now and has no date range.
- Saved reports (`saved_reports`) and scheduled exports.
- Making the interviewers table and the interviews chart follow the job filter. They stay "All jobs", as today.
- PDF files made by the server, and PDF versions of the CSV downloads.
- Spending per job. Usage records have no job.
- Changing how usage costs are recorded, building Akhil's `aiUsage` function (Akhil built it in S6, AC-29), changing Copilot,
  and changing the app layout's print rules (Deekshitha's, section 4).

## 3. Interfaces (inputs / outputs)
All routes are behind the existing sign-in. "Hiring staff" means recruiters and org admins.

- `GET /reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD&job_id=<uuid>`: hiring staff. Returns JSON (section 4).
  `days` still works when `from` and `to` are both absent (EC-1).
- `GET /reports/usage?from=&to=`: org admins only. Returns JSON (section 4), taken from Akhil's `aiUsage` function.
- `GET /reports/export?type=<type>&from=&to=&job_id=`: hiring staff. `type` is `scorecards`, `candidates`, `funnel`,
  `interviewers` or `usage` (org admins only). Returns CSV named `<type>-<from>-to-<to>.csv`.
- Reports screen (`apps/web/app/(app)/reports/page.tsx`): the Numbers and Downloads tabs. The screen reads `from`, `to`
  and `job` from the address. When `from` and `to` are both absent and `days=N` (a whole number from 1 to 365) is
  present, it shows the N days ending today in India time (start = today − (N − 1) days). With neither, it shows the
  last 90 days. The quick picks are "Last 30 days", "Last 90 days" and "Last 12 months" (365 days); `days=30`, `90` and
  `365` select them. The helpers are `quickRange(pick, today = isoDay())` and `rangeProblem(from, to)` in
  `apps/web/lib/format.ts`. The Numbers tab has a "Print or save as PDF" button that opens the browser's print dialog.

## 4. Data contracts
Dates:
- `from` and `to` are calendar days in India time (Asia/Kolkata). The range runs from 00:00 India time on `from`
  (included) to 00:00 India time on the day after `to` (excluded).
- The range is at most 366 days. `to` may be later than today.
- When neither `from` nor `to` is given: `days` (a whole number from 1 to 365) means the `days` calendar days ending
  today in India time. A `days` that is missing, not a whole number, or outside 1 to 365 is ignored and the last 90 days
  are used, as today. Giving only one of `from` and `to` is an error (ERR-1).
- `job_id`, when given, must be a job of the caller's organization that is not deleted (ERR-3).

`GET /reports/summary` returns:
```
{ "range": { "from": "2026-10-01", "to": "2026-12-21", "group": "week" | "month" },
  "funnel": { "total": n, "rejected": n, "withdrawn": n, "stages": [{ "stage": "applied", "now": n }, ...] },
  "interviewers": [{ "interviewer", "interviews", "feedback_given", "avg_hours_to_feedback", "avg_score" }],
  "periods": [{ "start": "2026-09-28", "completed": n, "missed": n }] }
```
- `funnel` keeps today's shape. It counts applications created in the range (and for the job, when `job_id` is given),
  grouped by their stage now.
- `interviewers` keeps today's columns and rule: it counts `completed` interviews whose `scheduled_start_at` is in the
  range, all jobs.
- `periods` replaces `weeks`. A period is a week (starting Monday) when the range is 92 days or fewer, otherwise a
  calendar month, both in India time. The list covers the whole range in order, with zeros for empty periods. A period
  counts only interviews whose `scheduled_start_at` is in the range: `completed` has status `completed`, and `missed`
  has status `cancelled` or `no_show`. All jobs.

Spending, through Akhil's API:
- `reporting-analytics-service` never reads `ai_provider_usage_logs`. It calls Akhil's function
  `aiUsage({ tenantId, from, to })`, exported by `packages/server-kit/ai.ts` (S6), which returns only that
  organization's spending. `from` and `to` are India calendar days, both included; Reports turns `days` into them
  before calling. Suhas told Akhil on 21 December 2026 that Reports needs exactly the shape and rules below and nothing
  more (no amounts per day, task or model). Akhil counts failed calls that still used tokens, because they were paid for.
- `aiUsage` is on main (S6 AC-29), so there is no stand-in. Reports checks the dates (ERR-1, at most 366 days) and the
  caller (ERR-2) before calling it, so its own `INC_SYS_001` errors (its limit is 1,827 days) never reach the screen.
- Tests call the real `aiUsage`, with usage records put in by the test, as Akhil's `tests/ai-usage.test.ts` does. They
  do not swap it with `connectAiUsage()`, because AC-4 and AC-5 check that Reports passes his rounded strings on unchanged.
- `GET /reports/usage` returns what `aiUsage` returns:
```
{ "range": { "from", "to" }, "total_inr": "1234.50", "unpriced_records": n,
  "months": [{ "month": "2026-12", "total_inr": "1200.00", "kinds": [{ "kind": "llm_inference", "inr": "1200.00" }] }] }
```
- The function counts the caller's `ai_provider_usage_logs` rows whose `recorded_at` is in the range.
- `months` lists every calendar month (India time) that overlaps the range, oldest first, with `"0.00"` and no kinds
  when nothing was recorded. `kinds` lists only the kinds with priced records that month (even one that rounds to
  `"0.00"`), largest amount first, ties by kind name.
- Every amount (kind, month, total) is rounded half up to 2 decimals from its own exact sum, in SQL
  (`ROUND(SUM(estimated_cost_inr), 2)::text`), never in JavaScript, and sent as a string. So a total can differ from the
  sum of the rounded rows by a few paise.
- `unpriced_records` counts rows in the range whose `estimated_cost_inr` is empty. They are not in any amount.
- Screen names of the kinds: `llm_inference` "AI text", `ai_voice` "AI voice", `ai_avatar` "AI avatar",
  `videosdk_room` "Video rooms", `recording` "Recordings", `transcription` "Transcripts", `anti_spoof` "Identity checks".

Printing (the PDF):
- "Print or save as PDF" calls the browser's print. The browser's "Save as PDF" makes the file, so "₹" and names in any
  script show as on screen.
- When printed, the filters, tabs, quick picks and buttons of the Numbers tab are hidden (`print:hidden`), and a heading
  shown only in print (`hidden print:block`) reads "Hiring numbers", the organization's name, "Job: <title>" or "Job:
  All jobs", "From <d Mon yyyy> to <d Mon yyyy>" and "Printed on <d Mon yyyy, h:mm am/pm> India time by <name>". The
  cards print with the same figures, "All jobs" under the cards that ignore the job, and for org admins the Spending
  card.
- Deekshitha's layout hides the app's menu, top bar and Copilot on paper (C3), and prints in the light colours when the
  dark theme is on (C4). Both were merged into main on 21 December 2026. S12 hides only the Numbers tab's own filters,
  tabs and buttons.

CSV downloads (the existing columns and the existing protection against formulas):
- `funnel`: applications created in the range, for the job when given. The 7 stage rows, then "rejected",
  "withdrawn" and "Total".
- `interviewers`: as the `interviewers` list above. It ignores `job_id`.
- `scorecards`: scorecards submitted in the range, for the job when given.
- `candidates`: with a job, one row for each application to that job created in the range. Without a job, the
  candidates added (`candidates.created_at`) in the range, one row per application, or one row with an empty job when
  they have none.
- `usage`: columns Month, Kind, Amount (INR), from Akhil's function. One row per month and kind with records, then a
  row "Total", "", total, and when `unpriced_records` > 0 a last row "Not priced", "", "<n> records". Kinds use the
  screen names. It ignores `job_id`.
- The Downloads tab says "All jobs" next to the `interviewers` and `usage` downloads when a job is chosen.

Responses: CSV responses send `cache-control: private, no-store` and `x-content-type-options: nosniff`.

Tables: reads `applications`, `jobs`, `candidates`, `interviews`, `scorecards`, `users` and `organizations`. Spending
comes only through Akhil's function. Writes only `entity_audit_logs`, through the shared `audit()` helper. No new
tables or migrations.

## 5. Business rules
- **BR-1**: Dates are India calendar days and both ends are included — ACs: AC-1, AC-2
- **BR-2**: Only org admins see spending: the usage API, the usage CSV and the Spending card, on screen and printed —
  ACs: AC-4, AC-6, AC-9
- **BR-3**: The printed page is the Numbers tab itself, with the same figures for the same dates and job — ACs: AC-6
- **BR-4**: Amounts are in rupees with 2 decimals and Indian digit grouping. On screen and in print they use a new
  helper `rupees(v)` in `format.ts` that always shows 2 decimals and starts with "₹"; the existing `inr()` is unchanged
  — ACs: AC-4, AC-6

## 6. Requirements
- **REQ-1**: Filter the numbers by a start and end date, with the job filter as today — ACs: AC-1, AC-2
- **REQ-2**: Group interviews by week for ranges of 92 days or fewer and by month for longer ranges — ACs: AC-3
- **REQ-3**: Report spending in rupees by month and kind for org admins, through Akhil's API — ACs: AC-4, AC-5
- **REQ-4**: Print the Numbers page, or save it as PDF, through the browser — ACs: AC-6
- **REQ-5**: Make the CSV downloads follow the dates and job, and add the spending CSV — ACs: AC-7
- **REQ-6**: Show the date filter, quick picks, spending card and print button on the Reports screen, and keep old
  `days` links working — ACs: AC-12, AC-13

## 7. Edge cases
- **EC-1**: A caller that sends only `days` (any whole number from 1 to 365; Copilot sends, for example, 1, 14 and 30),
  or no dates, gets `funnel` and `interviewers` in today's shape, with the names Copilot reads: `funnel.total`,
  `funnel.stages` (`stage`, `now`), `funnel.rejected`, `funnel.withdrawn`, and `interviewers` (`interviewer`,
  `interviews`, `feedback_given`, `avg_score`). The window becomes the `days` calendar days ending today in India time,
  so it can count a little less than the old rolling window on its first day. S6.AC-13 in
  `tests/copilot-actions.test.ts` keeps passing — ACs: AC-8
- **EC-2**: Interviews and applications at the edges of the range: 00:00 on `from` and 23:59 on `to` (India time) are
  in, and 23:59 on the day before `from` and 00:00 on the day after `to` are out, even though those are different UTC
  days — ACs: AC-2
- **EC-3**: A range with no data returns zeros and empty lists, and no request fails — ACs: AC-10
- **EC-4**: Usage records without a price are counted, left out of every amount, and named on screen and in the usage
  CSV — ACs: AC-5
- ~~EC-5~~ (removed 2026-12-21: the browser's print shows every script, so no character replacement is needed)
- ~~EC-6~~ (removed 2026-12-21: the browser's print breaks pages itself)
- **EC-7**: Another organization's applications, interviews and usage never appear in the numbers, the CSVs or the
  spending — ACs: AC-9

## 8. Error handling
- **ERR-1**: These return HTTP 400 `INC_SYS_001` with the message shown, and write no audit row: a date that is not a
  real `YYYY-MM-DD` day ("Write dates as YYYY-MM-DD."), only one of `from` and `to` ("Give both a start and an end
  date."), `from` after `to` ("The start date must be on or before the end date."), and a range over 366 days ("Choose
  at most 366 days."). The screen shows "The start date must be on or before the end date." for `from` after `to`
  without asking the server, and shows the server's message for the others — ACs: AC-1, AC-12
- **ERR-2**: A recruiter asking for `/reports/usage` or `type=usage` gets HTTP 403 `INC_AUTH_002`. An internal
  interviewer or an external expert gets HTTP 403 `INC_AUTH_002` on every route of this story. A platform admin with no
  organization open gets HTTP 400 `INC_TENANT_001` — ACs: AC-9
- **ERR-3**: A `job_id` that is not a UUID returns HTTP 400 `INC_SYS_001`. A `job_id` that is not a job of the
  caller's organization, including another organization's job and a deleted job, returns HTTP 404 `INC_JOB_001` on the
  summary and every CSV. Neither writes an audit row — ACs: AC-9

## 9. Non-functional requirements
- **NFR-1** (performance): With 2,000 applications, 500 interviews and 5,000 usage records over 365 days, p95 is at
  most 300 ms for `GET /reports/summary` and `GET /reports/usage` (E1 NFR-1). Measured in the test suite on the
  in-memory database through `app.request`: one warm-up request, then 30 requests one after another, each timed with
  `performance.now()` — ACs: AC-14
- **NFR-2** (security): Only hiring staff open these reports, only org admins see spending, each organization sees only
  its own data, and downloads are not cached (section 4, Responses) — ACs: AC-9
- **NFR-3** (audit): Every CSV download writes one `entity_audit_logs` row with action `exported` and a summary naming
  the report, the format and the dates, like "Exported the funnel report as CSV, 1 Oct 2026 to 21 Dec 2026". Looking
  at or printing the Numbers tab writes none — ACs: AC-7

## 10. Acceptance criteria
Test setup, unless an AC says otherwise: each integration AC runs in a new organization made by the platform admin
through `POST /organizations`, as S2.AC-9 does. Its org admin, a recruiter and an internal interviewer named "Avery
Test" are added through `POST /memberships`. Every job, application, candidate, interview, scorecard and usage row of
that organization is inserted by SQL with an explicit `created_at`, `scheduled_start_at`, `submitted_at` or
`recorded_at`. The test makes no API call that writes rows stamped now in that organization. Times are India time.

### AC-1: The date range and its errors
- Covers: REQ-1, BR-1, ERR-1
- Given a recruiter
- When they call `GET /reports/summary` with `from=2026-10-01&to=2026-12-21`, then with `from=2026-02-30&to=2026-03-01`, only `from=2026-10-01`, `from=2026-12-21&to=2026-10-01`, and `from=2025-01-01&to=2026-12-21`
- Then the first returns HTTP 200 with `range` `{ "from": "2026-10-01", "to": "2026-12-21", "group": "week" }`; the other four return HTTP 400 `INC_SYS_001` with the messages "Write dates as YYYY-MM-DD.", "Give both a start and an end date.", "The start date must be on or before the end date." and "Choose at most 366 days." in that order; and no audit row is written
- Test level: integration

### AC-2: The figures match the data, edges included
- Covers: REQ-1, BR-1, EC-2
- Given job J with applications created at 2026-10-01 00:00 in stage `applied`, 2026-11-15 12:00 in `shortlisted`, 2026-12-21 23:59 in `hired`, 2026-09-30 23:59 in `applied` and 2026-12-22 00:00 in `applied`; one application to job K created on 2026-11-01 in `rejected`; and interviews by Avery Test starting 2026-10-01 00:00 (`completed`), 2026-11-02 10:00 (`cancelled`) and 2026-12-22 00:00 (`completed`)
- When a recruiter calls `GET /reports/summary?from=2026-10-01&to=2026-12-21&job_id=J`, then the same without `job_id`
- Then the first has funnel total 3 with `applied`, `shortlisted` and `hired` at 1 each and the other stages at 0; the second has total 4 and `rejected` 1; and in both Avery Test has 1 interview
- Test level: integration

### AC-3: Weeks or months
- Covers: REQ-2
- Given interviews starting 2026-10-05 10:00 (`completed`), 2026-10-06 10:00 (`no_show`) and 2026-11-20 10:00 (`completed`)
- When a recruiter asks for 2026-10-01 to 2026-12-31 (92 days), then for 2026-09-01 to 2026-12-31 (122 days)
- Then the first returns `group` "week" with 14 periods from "2026-09-28" to "2026-12-28" in order, the period starting "2026-10-05" having completed 1 and missed 1; the second returns `group` "month" with 4 periods starting "2026-09-01" to "2026-12-01", October having completed 1 and missed 1 and November completed 1
- Test level: integration

### AC-4: Spending by month and kind
- Covers: REQ-3, BR-2, BR-4
- Given usage records of 10.125 INR `llm_inference` at 2026-11-30 23:30, and 2.50 INR `ai_voice` and 7.00 INR `llm_inference` at 2026-12-01 00:10
- When the org admin calls `GET /reports/usage?from=2026-11-01&to=2026-12-31`
- Then `total_inr` is "19.63", November is "10.13" with one kind `llm_inference`, December is "9.50" with kinds `llm_inference` "7.00" then `ai_voice` "2.50"; and `rupees('1200.00')` is "₹1,200.00", `rupees('0.00')` is "₹0.00" and `rupees(123456.5)` is "₹1,23,456.50"
- Test level: integration

### AC-5: Rounding and usage records without a price
- Covers: REQ-3, EC-4
- Given 2 usage records on 2026-08-10 with no `estimated_cost_inr` and one of 4.00 INR; one record of 2.675 INR on 2026-07-10; and records of 0.005 INR on 2026-04-10, 2026-05-10 and 2026-06-10
- When the org admin calls `GET /reports/usage` for 2026-08-01 to 2026-08-31, for 2026-07-01 to 2026-07-31 and for 2026-04-01 to 2026-06-30, and downloads the `usage` CSV for 2026-08-01 to 2026-08-31
- Then the first gives `total_inr` "4.00" and `unpriced_records` 2; the second gives "2.68"; the third gives each month "0.01" and `total_inr` "0.02"; and the CSV's last row is "Not priced", "", "2 records"
- Test level: integration

### AC-6: Printing the Numbers page
- Covers: REQ-4, BR-2, BR-3, BR-4
- Given the data of AC-2 and AC-4 in one organization, and Deekshitha's print rules in the layout
- When a recruiter and then the org admin open Numbers for 2026-10-01 to 2026-12-21 and job J, press "Print or save as PDF" and save as PDF
- Then each PDF shows "Hiring numbers", the organization's name, "Job: " with J's title, "From 1 Oct 2026 to 21 Dec 2026" and "Printed on … by" their name; the same figures as the screen (Candidates 3; Applied, Shortlisted and Hired 1); "All jobs" under the interviews and interviewers cards; no menu, filters, tabs or buttons; and only the org admin's PDF has the Spending card with "₹19.63"
- Test level: manual

### AC-7: CSV downloads follow the dates
- Covers: REQ-5, NFR-3
- Given candidates C1, added on 2026-11-03 with an application to job J created that day in `applied`; C2, added on 2026-09-02 with an application to J created that day; and C3, added on 2026-08-01 with an application to J created on 2026-11-10 in `shortlisted`; a scorecard for C1 submitted on 2026-11-04 and one for C2 on 2026-09-03; and one usage record of 3.00 INR on 2026-11-05
- When the org admin downloads `scorecards`, `candidates`, `funnel` and `usage` for 2026-10-01 to 2026-12-21, then `candidates` for the same dates with `job_id=J`
- Then `scorecards` holds only C1's row; `candidates` holds only C1's row; the `funnel` rows "applied" and "shortlisted" are 1, every other stage row and "rejected" and "withdrawn" are 0, and "Total" is 2; `usage` has one November row and ends with a "Total" row; the candidates file for J holds C1's and C3's rows; each file is named `<type>-2026-10-01-to-2026-12-21.csv`; and five audit rows name the report, "CSV" and the dates
- Test level: integration

### AC-8: Old callers keep working
- Covers: EC-1
- Given applications created 10 days ago and 40 days ago, and one `completed` interview by Avery Test 5 days ago
- When a recruiter calls `GET /reports/summary?days=30`, `?days=14`, with no dates, and `?days=abc`
- Then the first two funnels count 1 and the other two count 2; every answer has `funnel.total`, `funnel.stages` with `stage` and `now`, `funnel.rejected`, `funnel.withdrawn`, and one `interviewers` row with `interviewer`, `interviews`, `feedback_given` and `avg_score`; and `range.to` is today in India time
- Test level: integration

### AC-9: Who sees what
- Covers: BR-2, ERR-2, ERR-3, NFR-2, EC-7
- Given new organizations A and B. A has 2 applications, 1 `completed` interview by Avery Test and one usage record of 5.00 INR in the range. B has a job, 1 application, 1 `completed` interview by its interviewer "Bela Other" and one usage record of 99.00 INR in the range
- When A's org admin calls the summary, the usage API and the `interviewers` and `usage` CSVs; A's recruiter calls `/reports/usage`, `/reports/export?type=usage`, and `/reports/summary` and `/reports/export?type=funnel` with B's job id and with `job_id=abc`; A's internal interviewer calls `/reports/summary`, `/reports/usage` and `/reports/export?type=funnel`; the sample external expert calls `/reports/summary`; and the platform admin, with no organization open, calls `/reports/summary`
- Then A's org admin gets funnel total 2, one interviewer with 1 interview and `total_inr` "5.00", and neither "Bela Other" nor "99.00" appears in A's CSVs; the recruiter gets HTTP 403 `INC_AUTH_002` twice, HTTP 404 `INC_JOB_001` twice for B's job and HTTP 400 `INC_SYS_001` twice for `abc`, with no audit row for any of them; the interviewer gets HTTP 403 `INC_AUTH_002` three times; the external expert gets HTTP 403 `INC_AUTH_002`; the platform admin gets HTTP 400 `INC_TENANT_001`; and the CSV responses send `cache-control: private, no-store` and `x-content-type-options: nosniff`
- Test level: integration

### AC-10: Empty ranges
- Covers: EC-3
- Given an organization with no data between 2026-01-01 and 2026-01-31
- When the org admin calls the summary and the usage API for that range
- Then the summary has funnel total 0, empty `interviewers` and 5 periods with zeros, and usage has `total_inr` "0.00" and one month with no kinds
- Test level: integration

- ~~AC-11~~ (removed 2026-12-21: it tested the server PDF's pages and fonts, which the browser's print now handles)

### AC-12: The date picker logic
- Covers: REQ-6, ERR-1
- Given today is 2026-12-21
- When `quickRange` is called with "Last 30 days", "Last 90 days", "Last 12 months" and `days=30`, each with today 2026-12-21, and `rangeProblem("2026-12-22", "2026-12-21")` is called
- Then they give 2026-11-22, 2026-09-23, 2025-12-22 and 2026-11-22 as start dates, each ending 2026-12-21, and `rangeProblem` returns "The start date must be on or before the end date."
- Test level: unit

### AC-13: The Reports screen
- Covers: REQ-6, BR-2
- Given the sample data
- When a recruiter and then the org admin open Reports, Numbers, choose dates and a job, reload the page, open Downloads, and open the Copilot link `/reports?tab=numbers&days=30`
- Then both see From and To dates with the quick picks and a "Print or save as PDF" button, the figures change with the dates, the dates and job stay after the reload (they are in the address), the Downloads tab shows the same dates and "All jobs" next to the interviewers download, and the Copilot link shows "Last 30 days"; only the org admin sees the "Spending" card and the "Spending" download
- Test level: manual

### AC-14: Response time
- Covers: NFR-1
- Given one organization with 2,000 applications, 500 interviews and 5,000 usage records spread over 365 days
- When the summary and the usage API are each requested once to warm up and then 30 times one after another for those 365 days, through `app.request`, each timed with `performance.now()`
- Then p95 is at most 300 ms for each
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-21: created for plan tasks 43 and 44. Decisions by Suhas: spending for org admins only, the Numbers page as
  one PDF, start and end dates with quick picks, saved reports left out.
- 2026-12-21: applied all 23 critique findings (F-1 to F-23): test setup in new organizations, exact PDF lines, old
  `days` links on the screen, ERR-3 for a wrong job, rounding in SQL, `rupees()`, "All jobs" labels, candidates CSV by
  application, funnel CSV rows, pinned values in AC-9, 300 ms (E1), `days` fallback, exclusive end of range, external
  experts and platform admins, no-cache downloads, the S9 split, ERR-1 messages, helper signatures, `pdf-lib`, and
  records without a price in the CSV and PDF.
- 2026-12-21: reopened after Deekshitha's review. The PDF is now the browser's print of the Numbers page (Suhas's
  choice; no `pdf-lib`, no `GET /reports/summary.pdf`): REQ-4, BR-2, BR-3, BR-4, NFR-3, AC-6 and AC-13 changed, EC-5,
  EC-6 and AC-11 removed, and the PDF parts of AC-9, AC-10 and AC-14 removed. Spending now comes through Akhil's
  `usageReport` function instead of reading `ai_provider_usage_logs` (section 4, REQ-3). The layout's print rules are
  asked of Deekshitha. S9's change log records the date filter move.
- 2026-12-21: after Akhil's reply, spending comes from `aiUsage({ tenantId, from, to })` in `packages/server-kit/ai.ts`
  (his S6 work), with a stand-in of sample numbers until it is merged; EC-1 and AC-8 keep every `days` from 1 to 365
  and the field names Copilot reads.
- 2026-12-21: Akhil's `aiUsage` (S6 AC-29) and Deekshitha's print rules (C3, C4) were merged into main. The stand-in is
  removed, tests call the real `aiUsage`, `kinds` follows it (priced kinds only, ties by name), and section 4 says the
  layout already hides the menu, top bar and Copilot on paper. Deekshitha read S12 and agreed to it.
