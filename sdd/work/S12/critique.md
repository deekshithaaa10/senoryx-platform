---
item: S12
spec: sdd/specs/S12-reports-numbers-usage-cost-pdf-and-date-filter.md
critiqued: 2026-12-21
---

# Spec critique — S12

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
> Severity: critical = would ship a wrong or unsafe system · high = likely defect or untestable AC ·
> medium = ambiguity a careful engineer would ask about · low = wording/clarity.

### F-1 [high] Sample data and rows stamped "now" fall inside the fixed 2026 ranges, so AC-2, AC-6 and AC-8 cannot be built as written and their results depend on the day the suite runs
- Category: testability
- Where: AC-2, AC-4, AC-6, AC-7, AC-8, AC-9 (Givens)
- Problem: Every test file runs `start()`, which loads the demo data into the in-memory database. Northstar's sample applications are created 1 to 16 days before now, and Avery's sample interviews are completed 2 to 5 working days before now. Today (2026-12-21) and for the next 10 days that data sits inside 2026-10-01..2026-12-21 (AC-2, AC-6, AC-7) and 2026-11-01..2026-12-31 (AC-4). AC-2 asks for "an organization with no other data" but names "Avery", who is a Northstar sample interviewer. In Northstar, AC-2 gives a funnel total of 3 + 12 and 4 interviews for Avery, not 3 and 1. From about 2027-01-08 the same test passes, because the sample data has left the range. AC-8 ("applications created 10 days ago and 40 days ago … counts 1 … counts 2") names no organization. In Northstar it counts 13 and 14. Any AI call in the org also writes a priced usage row stamped now. That row would add a December row to AC-7's `usage` CSV and change AC-4's December figures. So the red and green gates could disagree only because a different day passed.
- Evidence: `tests/support.ts:59-61` (`start()` runs `seed({ demo: true })` in every test file); `services/gateway/seed.ts:77` (Avery is a Northstar `internal_interviewer`), `:144-155` (12 applications `daysAgo` 1–16), `:187-198` (Avery's completed interviews at `workday(-2)`, `(-3)`, `(-5)`), `:221` (Meridian application created `NOW()`); `services/intelligent/llm-router-service.ts:107-110` plus `db/migrations/001_initial_schema.sql:964` (`recorded_at … DEFAULT NOW()`). Spec AC-2: "Given an organization with no other data, … interviews by Avery". AC-8 has no isolation clause.
- Suggested fix: Add to §10 before the ACs: "Unless an AC says otherwise, each integration AC runs in a new organization made by the platform admin through `POST /organizations`, as S2.AC-9 does. Its recruiter and an internal interviewer named 'Avery Test' are added through `POST /memberships`. Every application, candidate, interview, scorecard and usage row of that organization is inserted by SQL with an explicit `created_at`, `scheduled_start_at`, `submitted_at` or `recorded_at`. The test makes no API call that writes rows stamped now in that organization." In AC-2, AC-6 and AC-11 rename "Avery" to "Avery Test". AC-9 needs two such new organizations, or pinned values that do not depend on the sample data (see F-13).
- Status: resolved
- Resolution: applied (Suhas, 21 Dec) — §10 test setup: each AC runs in a new organization with SQL rows and explicit timestamps; Avery renamed Avery Test; AC-8 and AC-9 use new organizations.
- Accepted by:

### F-2 [high] AC-6 cannot detect a wrong figure in the PDF, so BR-3 ("the PDF shows the same figures as the summary") is untested
- Category: testability
- Where: AC-6, BR-3, REQ-4
- Problem: The Then says the text "contains … every funnel, period and interviewer figure of the summary". With AC-2's data those figures are single digits (3, 1, 1, 1, 0 …, 1). They already appear in "1 Oct 2026", "21 Dec 2026", "Page 1" and the 14 period dates, so a substring check passes even when the PDF shows the all-jobs funnel (total 4) or the wrong period counts. `unpdf` also joins text items with no separator, so a label and a value drawn in separate columns come out as "Applied1". A test cannot even split them reliably.
- Evidence: AC-6 Then (quoted above); `node_modules/unpdf/dist/index.mjs:678` (`items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join("")`); `packages/server-kit/files.ts:67-68` (how the project reads PDF text).
- Suggested fix: Add to §4: "In the PDF each figure is written as one text run of the form `<label>: <value>`, for example 'Candidates: 3', 'Hired: 1', 'Applied: 1', 'Week of 5 Oct 2026: 1 finished, 1 cancelled or missed', 'Avery Test: 1 interviews, 0 with feedback'." Then replace AC-6's Then with: "the text (read with `unpdf`, `mergePages: true`) contains 'Candidates: 3', 'Applied: 1', 'Shortlisted: 1', 'Hired: 1', 'Screening: 0', 'Rejected: 0' and the line for Avery Test, and does not contain 'Candidates: 4'".
- Status: resolved
- Resolution: applied (Suhas, 21 Dec) — §4 PDF writes each figure as one '<label>: <value>' run; AC-6 checks exact lines and that 'Candidates: 4' is absent.
- Accepted by:

### F-3 [high] Copilot's Reports link `?tab=numbers&days=30` stops setting the period once the screen keeps dates as `from`/`to` in the address
- Category: conflict_with_current_behaviour
- Where: REQ-6, AC-12, AC-13, EC-1
- Problem: Akhil's Copilot answers "All jobs, last 30 days: N applications …" and links to `/reports?tab=numbers&days=30` (or `days=90`/`365`). Today the screen reads `days` from the address, so the link opens the same numbers. S12 puts `from` and `to` in the address (AC-13), says nothing about `days` in the screen address, and never states the screen's default range. A screen that ignores `days` opens on its default, and the numbers differ from what Copilot just said. S6.AC-13 still passes because it only checks the link string. `copilot-tools.ts` belongs to Akhil, so this story cannot change the link.
- Evidence: `services/intelligent/copilot-tools.ts:351` (`...([30, 90, 365].includes(days) && { days: String(days) })`), `:356` (`link: \`/reports?${page}\``); `tests/copilot-actions.test.ts:398` (`assert.equal(r.link, '/reports?tab=numbers&days=30')`); `apps/web/app/(app)/reports/page.tsx:9` (`useParam('days', '90')`); spec AC-13 "the dates and job stay after the reload (they are in the address)".
- Suggested fix: Add to REQ-6 / §3: "The Reports screen reads `from` and `to` from the address. When both are absent and `days=N` (1 to 365) is present, it shows the N days ending today in India time (start = today − (N − 1)). With neither, it shows the last 90 days. `days=30`, `90` and `365` select the quick picks 'Last 30 days', 'Last 90 days' and 'Last 12 months'." Add to AC-12: "and `days=30` gives 2026-11-22 to 2026-12-21".
- Status: resolved
- Resolution: applied (Suhas, 21 Dec) — §3 the screen turns days=N into the N days ending today, 90 days by default, quick picks selected by days=30/90/365; AC-12 adds days=30; AC-13 opens the Copilot link.
- Accepted by:

### F-4 [high] No defined behaviour for a `job_id` that is not a UUID, unknown, deleted, or another organization's job
- Category: missing_edge_case
- Where: §3, ERR-1, EC-7, AC-6, AC-9
- Problem: Today any string is accepted (`job_id::text = $1`), and an unknown job silently gives zeros. The PDF must now print "the job title" (AC-6). For another organization's job, row security hides the job, so there is no title to print. The spec does not say whether the reports API, the PDF and the CSVs answer 200 with zeros, 400 or 404, or whether such a download writes an audit row. E1 decided that cross-tenant records return 404, and checklist rule 2 makes a missing other-tenant case high. Row security prevents a data leak here, but each route will answer differently and the PDF heading is undefined.
- Evidence: `services/core-node/reporting-analytics-service.ts:151` (`($1 = '' OR job_id::text = $1)`), `:124-125` (the scoreboard answers a missing job with `INC_JOB_001`); `sdd/specs/E1-…:155` ("Cross-tenant records now return 404 only"); spec §3 `job_id=<uuid>`; ERR-1 lists no job error.
- Suggested fix: Add ERR-3: "A `job_id` that is not a UUID returns HTTP 400 `INC_SYS_001`. A `job_id` that is not a job of the caller's organization (including another organization's job and a deleted job) returns HTTP 404 `INC_JOB_001` on the summary, the PDF and every CSV, and writes no audit row." Add to AC-9: "A's recruiter calls `/reports/summary.pdf` and `/reports/export?type=funnel` with B's job id and gets HTTP 404 `INC_JOB_001` both times, with no audit row".
- Status: resolved
- Resolution: applied (Suhas, 21 Dec) — new ERR-3 (400 INC_SYS_001 for a non-UUID, 404 INC_JOB_001 for a job not in the organization, no audit row); AC-9 covers B's job and job_id=abc.
- Accepted by:

### F-5 [medium] EC-1 claims old callers get "the same funnel it gets today", but the `days` window changes from a rolling window to India calendar days
- Category: contradiction
- Where: EC-1, §4 Dates, AC-8
- Problem: Today `days=30` means "created after now minus 30×24 hours". S12 makes it "the 30 calendar days ending today in India time". At 15:00 on 2026-12-21 India time, the old window starts at 2026-11-21 15:00 and the new one at 2026-11-22 00:00. An application from 2026-11-21 16:00 was counted before and is not counted now. The interviewers table changes the same way. AC-8 uses 10 and 40 days, so it cannot see the difference. The team rule says to tell the people who use your API before you change it, and the spec does not record that Akhil was told.
- Evidence: `reporting-analytics-service.ts:151` and `:159` (`> NOW() - $n * INTERVAL '1 day'`); spec §4 "`days` (1 to 365) means the `days` days ending today"; `docs/team.md` Rules ("Tell the people who use your API before you change it").
- Suggested fix: Reword EC-1: "A caller that sends only `days`, or no dates, gets `funnel` and `interviewers` in today's shape. The window becomes the `days` calendar days ending today in India time, so on its first day it can count fewer than the old rolling window. Akhil (Copilot) was told on <date>."
- Status: resolved
- Resolution: applied — EC-1 reworded to the calendar-day window; §1 records that Suhas tells Akhil before the build.
- Accepted by:

### F-6 [medium] The interviewers table drops the completed-only rule, and no AC would catch it
- Category: ambiguity
- Where: §4 `interviewers`, CSV `interviewers`, AC-2, AC-11
- Problem: §4 says the table "counts interviews whose start time is in the range". Today only `completed` interviews are counted. Copilot adds up `interviews` and calls the result "interviews finished", and the screen shows "Feedback sent N of M". Read literally, the new wording also counts scheduled and cancelled interviews. AC-2 and AC-11 use only completed interviews, so the mistake would ship. "Start time" is also not named. Today it is `scheduled_start_at`, and AI interviews can have none.
- Evidence: `reporting-analytics-service.ts:159` (`WHERE i.status = 'completed' AND i.scheduled_start_at > …`); `services/intelligent/copilot-tools.ts:353` ("… interview')} finished."); `apps/web/app/(app)/reports/page.tsx:36`.
- Suggested fix: Change §4 to: "`interviewers` keeps today's columns and rule: it counts `completed` interviews whose `scheduled_start_at` is in the range, all jobs. Periods use `scheduled_start_at` too." In AC-2, add a `cancelled` interview by Avery Test on 2026-11-02 that is not counted.
- Status: resolved
- Resolution: applied — §4 interviewers keep the completed-only rule on scheduled_start_at; AC-2 adds a cancelled interview that is not counted.
- Accepted by:

### F-7 [medium] "Rounded half up" can fail silently: NUMERIC comes back as a JavaScript number, and AC-4's amounts are exact in binary
- Category: testability
- Where: §4 usage amounts, AC-4, AC-5
- Problem: The database driver turns NUMERIC into a JavaScript `Number`. An implementation that rounds a sum in JavaScript with `toFixed(2)` gets 1.005 → "1.00" and 2.675 → "2.67" (half up gives "1.01" and "2.68"). AC-4 uses 10.125 and 19.625, which are multiples of 1/8 and exact in binary, so `toFixed` gives the right answer and the test passes either way.
- Evidence: `packages/server-kit/db.ts:17` (`parsers = { 20: Number, 1700: Number, … }`); `001_initial_schema.sql:963` (`estimated_cost_inr NUMERIC(12,4)`); checked in Node: `(1.005).toFixed(2) === '1.00'`, `(2.675).toFixed(2) === '2.67'`, `(10.125).toFixed(2) === '10.13'`.
- Suggested fix: Add to §4: "Amounts are summed and rounded in SQL (`ROUND(SUM(estimated_cost_inr), 2)::text`), never in JavaScript." Add to AC-5: "and a range whose only record is 2.675 INR gives `total_inr` '2.68'".
- Status: resolved
- Resolution: applied — §4 amounts are rounded in SQL; AC-5 adds 2.675 → '2.68'.
- Accepted by:

### F-8 [medium] The spec does not say whether a total is rounded from the exact sum or is the sum of the rounded rows
- Category: ambiguity
- Where: §4 usage amounts, usage CSV "Total" row, PDF spending part
- Problem: Take three months of 0.005 INR each. Each month shows "0.01", which adds up to 0.03. Rounding the exact total of 0.015 gives "0.02". The same happens between a month's kinds and the month's total. The CSV ends with a "Total" row that then disagrees with the rows above it, and two developers will choose differently. AC-4's numbers happen to agree under both readings.
- Evidence: spec §4 "Amounts are sums of `estimated_cost_inr`, rounded half up to 2 decimals" and "a last row 'Total', '', total".
- Suggested fix: Pick one and write it down, for example: "Every figure (kind, month, total) is rounded from its own exact sum. A total can differ from the sum of the rounded rows by a few paise." Add a case to AC-5 that pins the choice.
- Status: resolved
- Resolution: applied — §4 every amount is rounded from its own exact sum; AC-5 adds three 0.005 months → '0.01' each and total '0.02'.
- Accepted by:

### F-9 [medium] BR-4 asks for 2 decimals, but the existing `inr()` drops them for whole amounts, and AC-4's format check already passes today
- Category: conflict_with_current_behaviour
- Where: BR-4, AC-4, REQ-6
- Problem: `inr('1200.00')` shows "₹1,200" and `inr('0.00')` shows "₹0", so a spending card built with `inr` breaks BR-4. AC-4 only checks 123456.5, which `inr` already shows as "₹1,23,456.50", so that part cannot fail first. Changing `inr` itself would change the Earnings, Onboarding, Settings and Platform pages, which belong to other people.
- Evidence: `apps/web/lib/format.ts:20` (`maximumFractionDigits: Number(n) % 1 ? 2 : 0`); checked in Node: `inr('1200.00') === '₹1,200'`, `inr('0.00') === '₹0'`, `inr(123456.5) === '₹1,23,456.50'`. `inr` is used in `apps/web/app/(app)/earnings/page.tsx:11`, `onboarding/page.tsx:15`, `settings/page.tsx:100`, and `platform/page.tsx:10`, `platform/billing/page.tsx:14`, `platform/experts/page.tsx:15`.
- Suggested fix: Add to BR-4: "The screen uses a new helper `rupees(v)` in `format.ts` that always shows 2 decimals; `inr` is unchanged." AC-4 Then: "`rupees('1200.00')` is '₹1,200.00', `rupees('0.00')` is '₹0.00' and `rupees(123456.5)` is '₹1,23,456.50'".
- Status: resolved
- Resolution: applied — BR-4 uses a new rupees() helper, inr() unchanged; AC-4 checks rupees('1200.00'), rupees('0.00') and rupees(123456.5).
- Accepted by:

### F-10 [medium] A PDF headed with a job title shows all-jobs interviewers, interviews and spending without saying so
- Category: ambiguity
- Where: Out of scope ("They stay 'All jobs'", "Spending per job"), AC-6, CSV `interviewers` and `usage`
- Problem: AC-6 puts the job title in the PDF. Interviewers, periods and spending are still for all jobs. The screen marks this with "All jobs" under those cards. The spec says nothing for the PDF or the Downloads tab, so a reader will take Avery's numbers and the spending to be the job's.
- Evidence: `apps/web/app/(app)/reports/page.tsx:28` and `:36` (`sub={job ? 'All jobs' : undefined}`); spec AC-6 "contains … the job title"; §2 Out of scope.
- Suggested fix: Add to §4: "When a job is chosen, the PDF writes 'All jobs' under the interviews, interviewers and spending headings. The `interviewers` and `usage` CSVs ignore `job_id`, and the Downloads tab says 'All jobs' next to them." Add "All jobs" to AC-6's expected text.
- Status: resolved
- Resolution: applied — §4 the PDF and the Downloads tab say 'All jobs' where figures ignore the job; AC-6 and AC-13 check it.
- Accepted by:

### F-11 [medium] With a job chosen, the candidates CSV filters by the date a candidate was added, not by the application date, so returning candidates go missing
- Category: missing_edge_case
- Where: §4 CSV `candidates`, AC-7
- Problem: Candidates are unique within an organization and are reused across jobs. Take a candidate added in August who applies to job J in November. J's funnel CSV for October to December counts that application, but J's candidates CSV for the same dates leaves the candidate out. AC-7 adds C1 and C2 on the same day they applied, so it cannot see this.
- Evidence: spec §4 "`candidates`: candidates added (`candidates.created_at`) in the range. With a job, only their applications to it." vs "`funnel`: applications created in the range"; `001_initial_schema.sql:291` (`uq_candidates_tenant_email`, one candidate for each email per organization).
- Suggested fix: "`candidates`: with a job, one row for each application to that job created in the range. Without a job, the candidates added in the range, one row per application (one row with an empty job when they have none)." Add C3 to AC-7: added 2026-08-01, applied to J on 2026-11-10, in J's candidates CSV.
- Status: resolved
- Resolution: applied — §4 candidates CSV with a job lists applications created in the range; AC-7 adds C3.
- Accepted by:

### F-12 [medium] AC-7's "funnel counts 1 candidate" is not pinned, and the funnel CSV has no rejected, withdrawn or total rows
- Category: testability
- Where: AC-7, §4 CSV `funnel`
- Problem: The funnel CSV lists only the 7 open stages. AC-7 does not give C1's stage or say which cell should hold 1. If the test fixture puts C1 in `rejected`, every row shows 0. The spec also does not say whether the CSV gains Rejected, Withdrawn and Total rows to match the screen and the PDF.
- Evidence: `reporting-analytics-service.ts:176` (`csv(['Stage', 'Candidates'], …stages…)`, with `STAGES` at `:149` leaving out rejected and withdrawn).
- Suggested fix: AC-7 Given: "C1's application is in `applied`". Then: "the funnel CSV row 'applied' is 1 and every other row is 0". Either state "the funnel CSV keeps its 7 rows" or add "Rejected", "Withdrawn" and "Total" rows to §4.
- Status: resolved
- Resolution: applied — §4 funnel CSV adds rejected, withdrawn and Total rows; AC-7 pins C1 in applied and every row's value.
- Accepted by:

### F-13 [medium] AC-9's "equal A's data alone" cannot be checked without writing the report a second time
- Category: testability
- Where: AC-9, EC-7, NFR-2
- Problem: The Then gives no values. To check it, a test must recompute A's figures from its own SQL. That repeats the implementation and would repeat its mistakes. With the sample organizations, the values also move with the run date (F-1).
- Evidence: spec AC-9 "the org admin's numbers and spending equal A's data alone".
- Suggested fix: Pin the values. "A has 2 applications, 1 completed interview by A's interviewer and one usage record of 5.00 INR in the range. B has 1 application, 1 completed interview and one usage record of 99.00 INR. A's org admin gets funnel total 2, one interviewer with 1 interview, `total_inr` '5.00', and neither B's interviewer's name nor '99.00' appears in A's PDF or CSVs."
- Status: resolved
- Resolution: applied — AC-9 pins A's and B's values and checks B's name and amount are absent.
- Accepted by:

### F-14 [medium] NFR-1 allows 500 ms where the parent epic sets 300 ms, and does not say how or where it is measured
- Category: contradiction
- Where: NFR-1, AC-14
- Problem: E1 NFR-1 sets Core API p95 ≤ 300 ms, and S9 sets 250 ms for its report. S12 allows 500 ms for two Core API reads and gives no reason. Tests run in process on the in-memory database (PGlite). The AC does not say whether there is a warm-up, whether requests run one after another, or what clock times them, so the number is not comparable from one machine to another.
- Evidence: `sdd/specs/E1-…:67` ("Core API p95 latency <= 300 ms"); `sdd/specs/S9-reports-and-scoreboards.md:52`; `tests/support.ts:15` (`DB_IN_MEMORY`), `:29` (`app.request`).
- Suggested fix: "p95 ≤ 300 ms for the summary and the usage API (E1 NFR-1) and ≤ 2 s for the PDF. Measured in the test suite on the in-memory database through `app.request`: 30 sequential requests after one warm-up request, timed with `performance.now()`." Otherwise, record the 500 ms exception in E1.
- Status: resolved
- Resolution: applied — NFR-1 and AC-14 use 300 ms (E1 NFR-1) with the warm-up, 30 sequential requests and performance.now().
- Accepted by:

### F-15 [low] A `days` value outside 1–365 or not a number is not covered
- Category: ambiguity
- Where: §4 Dates, ERR-1
- Problem: Today a bad `days` quietly means 90. ERR-1 lists the bad-date cases but not `days`, so an implementer might start returning 400 to old links and callers.
- Evidence: `reporting-analytics-service.ts:164` (`.min(1).max(365).catch(90)`).
- Suggested fix: "A `days` that is not a whole number from 1 to 365 is ignored and the last 90 days are used, as today."
- Status: resolved
- Resolution: applied — §4 a bad days value means the last 90 days; AC-8 adds days=abc.
- Accepted by:

### F-16 [low] "to 23:59:59.999" leaves a gap, because timestamps are stored to the microsecond
- Category: ambiguity
- Where: §4 Dates, BR-1
- Problem: A row at 23:59:59.9995 India time on `to` is in no range at all.
- Evidence: spec §4 "the range runs from `from` 00:00 to the end of `to` 23:59:59.999"; `TIMESTAMPTZ` columns (`001_initial_schema.sql:365`, `:386`, `:964`).
- Suggested fix: "From 00:00 India time on `from` (included) to 00:00 India time on the day after `to` (excluded)."
- Status: resolved
- Resolution: applied — §4 the range ends at 00:00 on the day after `to`, excluded.
- Accepted by:

### F-17 [low] External experts and a platform admin with no organization open are not covered
- Category: missing_edge_case
- Where: ERR-2, AC-9
- Problem: ERR-2 names only internal interviewers. The middleware also refuses external experts (403), and returns 400 `INC_TENANT_001` to a platform admin with no organization open. Neither case is written down or tested.
- Evidence: `packages/server-kit/http.ts:34` (`HIRING = ['org_admin', 'recruiter']`), `:106` (`INC_TENANT_001`).
- Suggested fix: ERR-2: "An internal interviewer or an external expert gets HTTP 403 `INC_AUTH_002` on every route of this story. A platform admin with no organization open gets HTTP 400 `INC_TENANT_001`." Add the external expert to AC-9.
- Status: resolved
- Resolution: applied — ERR-2 adds external experts (403) and a platform admin with no organization open (400 INC_TENANT_001); AC-9 covers both.
- Accepted by:

### F-18 [low] CSV and PDF downloads with spending and contact details have no rule against caching
- Category: nfr_gap
- Where: NFR-2, §3
- Problem: The shared `send()` helper sends `cache-control: private, no-store` and `nosniff`. The current CSV response sends neither. The new PDF and the spending CSV hold money figures, and the candidates CSV holds emails and phone numbers.
- Evidence: `packages/server-kit/files.ts:75-79`; `reporting-analytics-service.ts:182`.
- Suggested fix: Add to NFR-2: "PDF and CSV responses send `cache-control: private, no-store` and `x-content-type-options: nosniff`."
- Status: resolved
- Resolution: applied — §4 Responses and NFR-2: no-store and nosniff; AC-9 checks the headers.
- Accepted by:

### F-19 [low] The `scorecards` CSV change overlaps S9's scope, which says S9 covers "export"
- Category: scope
- Where: §2 Out of scope, §4 CSV `scorecards`
- Problem: S9, which stays in force and belongs to Deekshitha, covers "the list of scorecards … and export". S12 says the scorecard list is S9's, but it changes how the list's CSV is filtered. Without a note, it is not clear which spec owns that behaviour.
- Evidence: `sdd/specs/S9-reports-and-scoreboards.md:19`; S12 §2 "The ranking, the scorecard list and the evidence page (S9)".
- Suggested fix: Add to §1 Context: "Deekshitha agreed on <date> that the date and job filter of the `scorecards` CSV belongs to S12. S9 keeps the evidence export."
- Status: resolved
- Resolution: applied — §1 moves the scorecards CSV filter to S12, S9 keeps the evidence export; Deekshitha's review of this spec confirms it.
- Accepted by:

### F-20 [low] The ERR-1 messages are not pinned, and the screen's handling of the other errors is not stated
- Category: testability
- Where: ERR-1, AC-1, AC-12
- Problem: ERR-1 says "with the message naming the problem", but AC-1 checks only the code. Only the from-after-to message is given for the screen. Nothing says what the screen shows for a range over 366 days.
- Evidence: spec ERR-1; AC-1 Then.
- Suggested fix: Pin the four messages, for example "Write dates as YYYY-MM-DD.", "Give both a start and an end date.", "The start date must be on or before the end date." and "Choose at most 366 days.". Assert them in AC-1, and say that the screen shows the server's message for the others.
- Status: resolved
- Resolution: applied — ERR-1 pins the four messages; AC-1 asserts them; the screen shows the server's message for the others.
- Accepted by:

### F-21 [low] AC-12 needs a fixed "today", but the helpers' signature is not given
- Category: testability
- Where: AC-12
- Problem: `isoDay()` reads the real clock, so a helper that calls it cannot be tested at 2026-12-21 unless the test mocks `Date`.
- Evidence: `apps/web/lib/format.ts:7`; AC-12 "Given today is 2026-12-21 in India time".
- Suggested fix: "The helpers take today as an argument: `quickRange(pick, today = isoDay())` and `rangeProblem(from, to)`."
- Status: resolved
- Resolution: applied — §3 names quickRange(pick, today = isoDay()) and rangeProblem(from, to); AC-12 passes today.
- Accepted by:

### F-22 [low] The PDF writer will be a new runtime dependency, and the spec does not name it
- Category: nfr_gap
- Where: §1 Context, REQ-4, EC-5
- Problem: Nothing in `package.json` writes PDFs. The library chosen decides whether "José Núñez" shows and whether Devanagari throws or becomes "?". It also decides why amounts use "INR " and not "₹", since the standard Helvetica font has no ₹. Reviewers should see the choice before the code arrives.
- Evidence: `package.json` dependencies (`unpdf` and `mammoth` read only); `packages/server-kit/files.ts:66-67` (readers are imported lazily).
- Suggested fix: "The PDF is written with <library, version, licence>, imported lazily like `unpdf`, using the standard Helvetica font with WinAnsi encoding. That is why characters outside it become '?' and amounts start with 'INR '."
- Status: resolved
- Resolution: applied — §4 names pdf-lib (MIT), imported lazily, Helvetica with WinAnsi.
- Accepted by:

### F-23 [low] The usage CSV and the PDF do not say that records without a price are left out of the total
- Category: missing_edge_case
- Where: EC-4, §4 CSV `usage`, PDF spending part
- Problem: EC-4 names records without a price only "on screen". An org admin who reads the CSV or the PDF sees a total with no hint that records are missing from it.
- Evidence: spec EC-4 "counted, left out of totals, and named on screen"; §4 `usage` CSV columns.
- Suggested fix: "When `unpriced_records` > 0, the usage CSV adds a last row 'Not priced', '', '<n> records', and the PDF writes '<n> uses had no price and are not in these totals.'"
- Status: resolved
- Resolution: applied — §4 and EC-4: the usage CSV adds 'Not priced' and the PDF names unpriced uses; AC-5 checks the CSV row.
- Accepted by:
