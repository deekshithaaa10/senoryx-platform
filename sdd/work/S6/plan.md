---
item: S6
planned: 2026-12-22
---

# Plan — S6

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Approach
Most of S6 is already in `main`. This plan adds what the approved spec asks for on top of it. Everything keeps going through the one door to AI, `complete()` in `services/intelligent/llm-router-service.ts`, and the one function for other services, `aiComplete()`.

Decisions, each with the alternative rejected:
1. **Unusable answers (NFR-3)**: the error of a provider carries the tokens it used, and the router records them where it handles the error. Rejected: counting tokens in `connections.ts`, which knows no company and no price.
2. **The monthly amount (REQ-9)** is two columns in `ai_tenant_policies` plus what was last warned about. One `UPDATE … WHERE` decides who warns, so two calls at once send one alert. Rejected: a sweep, which would warn up to a minute late and read every company each time.
3. **The email to platform admins** goes through the same outbox as every message and is left out of the company's delivery list. There is no new screen, because the AI Console comes after launch.
4. **The limit for one person (REQ-10)** counts rows in `copilot_actions`, like the limit for candidates. Rejected: a counter in memory, which a second server would not share.
5. **Interrupted actions (EC-7)** are closed when the person next uses Copilot. No sweep is needed, because nobody else can see them.
6. **Cancellations (BR-12)** are one more case in `recoverDelivery()`, so `delivery_recovery` stays the only code that reacts to a failed message.
7. **The site guide (REQ-11, BR-13)** is a list in `services/intelligent/site-guide.ts`, and `site_help` is one more tool, so it goes through the same checks, history and limit as every other request. The topic ids are in the tool's description, so every prompt version, a company's own included, sees them in the list of tools that the prompt is given. Rejected: a table, which would need a migration and a screen to edit it, and a new prompt variable, which older and companies' own prompts would not have.
8. **A request that stays open (EC-9)**: when Copilot looks for the last request, it passes over how-to answers. Their own rows stay in the history. Rejected: copying the open request into the how-to answer's row, which would make one request look like two.
9. **Copilot's 8 s (EC-10, NFR-1)**: `/copilot/execute` sets a deadline when the request arrives and keeps it in an `AsyncLocalStorage` in the router module, which `firstAnswer()` reads as well as its own `timeoutMs`. Copilot's tools call the search page inside the same process, so its AI call sees the same deadline, and nothing about the search page or other callers changes. A request AI could not answer is saved as `failed` with a mark in `context_json`, and the search for the last request passes over it, as it does over how-to answers. Rejected: a header with the time left on the search page, which any caller could set, and passing the time through every tool.
10. **aiUsage() (REQ-12, BR-14)** sits next to `aiComplete()` in `packages/server-kit/ai.ts` and works the same way: it checks the input there, so a stand-in gets the same checks, and passes the query to the router, which connects itself when it starts. The router sums one company's records with `withTenant` and an explicit `tenant_id` filter, in India time, and rounds every amount with `ROUND(numeric, 2)::text` in the database, because the database layer turns numbers into JavaScript numbers. The months of the range are listed in code, so empty months are there too. Rejected: letting Reports read the table, which ties it to columns only the router should know about; and a view, which does the same.
11. **Days, times, periods and free times (BR-15)** stay plain rules in `services/intelligent/spoken-time.ts`. Each reader knows a closed list of words and returns null for anything else, and the tool then asks. Rejected: letting the AI model work out dates, which cannot be checked, and matching a weekday anywhere in the text, which is how ranges were lost.
12. **Which task is meant (BR-5)**: the chat's memory gets one more value, the task that was named alone last, read from the saved messages, newest first. Rejected: a yes before finishing a task, which would slow down the usual case.
13. **A lost answer (EC-12)**: one plain function in `apps/web/lib/copilot-lost.ts` decides what the panel shows, from the chat as `GET /copilot/history` returns it. No new address is needed, and the function can be tested without a browser. Rejected: sending the request again by itself, which could do something twice.
14. **Names in the search text (NFR-4)**: the pattern is built from the parts of the name, with borders that know every script. The stamp of an entry gets a version, so all entries are built again once by the normal sweep, 25 at a time. Rejected: a migration that clears the index, during which nobody would be found.

## Tasks
1. **T1** — Router: what counts as a fallback, tokens of unusable answers · ACs: AC-1, AC-2, AC-11, AC-14, AC-18, AC-22 · files: `services/intelligent/llm-router-service.ts`, `services/intelligent/connections.ts`, `services/intelligent/providers.ts`
2. **T2** — The monthly amount and its two warnings · ACs: AC-23 · files: `db/migrations/404_queue_and_ai_rules.sql`, `services/intelligent/llm-router-service.ts`, `services/core-node/notification-service.ts`
3. **T3** — Agents: failed cancellations, and one task after a decline · ACs: AC-4, AC-15, AC-16, AC-17, AC-21, AC-25 · files: `services/intelligent/ops-agents-service.ts`
4. **T4** — Copilot: the limit for one person, interrupted actions, erasure, and a search question without contact details · ACs: AC-3, AC-5, AC-6, AC-7, AC-8, AC-9, AC-12, AC-13, AC-19, AC-20, AC-24, AC-26 · files: `db/migrations/404_queue_and_ai_rules.sql`, `services/intelligent/copilot-agent-service.ts`, `services/intelligent/search-index.ts`, `packages/shared-contracts/error-codes.json`, `apps/web/components/copilot.tsx`
5. **T5** — At least 100 cases in each suite, in the place where the eval gate looks · ACs: AC-3, AC-10 · files: `tests/evals/**`, `sdd/evals/**`
6. **T6** — Copilot says how to use the website: the guide, the `site_help` tool, its answers for each role, the open request kept, the stand-in's topics, the panel's page names, and at least 24 eval cases · ACs: AC-27, AC-3 · files: `services/intelligent/site-guide.ts`, `services/intelligent/copilot-tools.ts`, `services/intelligent/copilot-agent-service.ts`, `services/intelligent/stand-in.ts`, `apps/web/components/copilot.tsx`, `sdd/evals/innoclique-copilot-v1/cases.jsonl`
7. **T7** — Copilot never keeps someone waiting longer than 8 s: the deadline for the whole request, the 1 s rule, the three-quarters rule for resting and a resting model's test in `firstAnswer()`, "AI took too long to answer." also from the search, failed requests kept in the chat without closing the open one, and the 4,000 ms ceiling for a `copilot` model · ACs: AC-28, AC-1, AC-14 · files: `services/intelligent/llm-router-service.ts`, `services/intelligent/copilot-agent-service.ts`, `tests/copilot-time.test.ts`
8. **T8** — aiUsage(): what a company spent between two India days, by month and kind, for Reports · ACs: AC-29 · files: `packages/server-kit/ai.ts`, `services/intelligent/llm-router-service.ts`, `tests/ai-usage.test.ts`
9. **T9** — Days, times, periods and free times: the readers, the tools that use them, the stand-in and eval cases · ACs: AC-30, AC-3, AC-10 · files: `services/intelligent/spoken-time.ts`, `services/intelligent/copilot-tools.ts`, `services/intelligent/copilot-finding.ts`, `services/intelligent/stand-in.ts`, `sdd/evals/**`
10. **T10** — Which task is meant, and where to do what is left to people · ACs: AC-31, AC-33 · files: `services/intelligent/copilot-finding.ts`, `services/intelligent/copilot-tools.ts`, `services/intelligent/copilot-agent-service.ts`, `services/intelligent/site-guide.ts`, `services/intelligent/stand-in.ts`
11. **T11** — The panel after a lost answer · ACs: AC-32 · files: `apps/web/lib/copilot-lost.ts`, `apps/web/components/copilot.tsx`
12. **T12** — Agents: what is really due, and when nothing may be sent · ACs: AC-34, AC-35 · files: `services/intelligent/ops-agents-service.ts`
13. **T13** — Names in the search text and in what Copilot passes on · ACs: AC-36 · files: `services/intelligent/search-index.ts`, `services/intelligent/copilot-agent-service.ts`
14. **T14** — The years that `aiUsage()` accepts · ACs: AC-37 · files: `packages/server-kit/ai.ts`, `services/intelligent/llm-router-service.ts`

## Files in scope
S5 and S6 are built together on the branch `AKHIL`, and the gate compares with `origin/main`. So both plans list the same files.
- db/migrations/404_queue_and_ai_rules.sql
- db/rollback/404_queue_and_ai_rules.sql
- services/workers/index.ts
- services/core-node/notification-service.ts
- services/core-node/work-queue-ops-service.ts
- services/intelligent/ops-agents-service.ts
- services/intelligent/llm-router-service.ts
- packages/server-kit/ai.ts
- services/intelligent/connections.ts
- services/intelligent/providers.ts
- services/intelligent/copilot-agent-service.ts
- services/intelligent/search-index.ts
- services/intelligent/site-guide.ts
- services/intelligent/copilot-tools.ts
- services/intelligent/stand-in.ts
- packages/shared-contracts/error-codes.json
- apps/web/components/copilot.tsx
- apps/web/lib/copilot-lost.ts
- services/intelligent/spoken-time.ts
- services/intelligent/copilot-finding.ts
- README.md

## Test strategy
| AC | Level | Test file | Notes |
|---|---|---|---|
| AC-1 | integration | tests/queue-copilot.test.ts, tests/s5-s6-rules.test.ts | exists; `fallback_used` is new |
| AC-2 | integration | tests/queue-copilot.test.ts | exists |
| AC-3 | eval | sdd/evals/innoclique-copilot-v1 | 70 new cases; the limits in numbers also in tests/queue-copilot.test.ts |
| AC-4 | integration | tests/queue-copilot.test.ts | exists |
| AC-5 | integration | tests/copilot-actions.test.ts | exists |
| AC-6 | integration | tests/copilot-actions.test.ts | exists |
| AC-7 | integration | tests/copilot-actions.test.ts | exists |
| AC-8 | integration | tests/copilot-actions.test.ts | exists |
| AC-9 | integration | tests/copilot-actions.test.ts | exists |
| AC-10 | eval | sdd/evals/innoclique-copilot-v2 | 72 new cases |
| AC-11 | integration | tests/queue-copilot.test.ts, tests/real-providers.test.ts | exists |
| AC-12 | integration | tests/copilot-actions.test.ts | exists |
| AC-13 | integration | tests/copilot-actions.test.ts | exists |
| AC-14 | integration | tests/queue-copilot.test.ts | exists |
| AC-15 | integration | tests/queue-copilot.test.ts, tests/s5-s6-rules.test.ts | exists; the decline is new |
| AC-16 | integration | tests/queue-copilot.test.ts | exists |
| AC-17 | integration | tests/queue-copilot.test.ts | exists; the alert is added |
| AC-18 | integration | tests/queue-copilot.test.ts, tests/real-providers.test.ts | exists |
| AC-19 | integration | tests/queue-copilot.test.ts | exists |
| AC-20 | integration | tests/s5-s6-rules.test.ts | new: the id and the phone number |
| AC-21 | integration | tests/s5-s6-rules.test.ts | new |
| AC-22 | integration | tests/real-providers.test.ts | new; needs the answers of a real company |
| AC-23 | integration | tests/s5-s6-rules.test.ts | new |
| AC-24 | integration | tests/s5-s6-rules.test.ts | new |
| AC-25 | integration | tests/s5-s6-rules.test.ts | the agent exists, the test is new |
| AC-26 | integration | tests/s5-s6-rules.test.ts | new |
| AC-27 | integration | tests/site-help.test.ts | new; the how-to cases in sdd/evals/innoclique-copilot-v1 count for AC-3 |
| AC-28 | integration | tests/copilot-time.test.ts | new; takes about 25 s, because it waits for the real 8 s. The first request is asked in its own chat, because a request that succeeds after a booking question closes it (BR-3); the booking, the two failed requests and the "yes" share one chat. AC-1 and AC-14 in tests/queue-copilot.test.ts must stay green |
| AC-29 | integration | tests/ai-usage.test.ts | new; puts its own records into `ai_provider_usage_logs` for two companies, after clearing the table, and calls `aiUsage()` directly |
| AC-30 | integration | tests/s6-review.test.ts | new; the rules get a fixed time, the chat counts from the real today |
| AC-31 | integration | tests/s6-review.test.ts | new |
| AC-32 | unit | tests/s6-review.test.ts | new; calls the function that the panel uses |
| AC-33 | integration | tests/s6-review.test.ts | new |
| AC-34 | integration | tests/s6-review.test.ts | new; calls `recoverDelivery()` for a bounce that comes late |
| AC-35 | integration | tests/s6-review.test.ts | new; one thing in place at a time |
| AC-36 | integration | tests/s6-review.test.ts | new; reads what is sent to the AI companies |
| AC-37 | integration | tests/s6-review.test.ts | new |

## Risks / rollback
- Migration 404 only adds columns, indexes and triggers, so the version before it still runs on the new database.
- The evaluation asks more than 120 questions for one person, so its runner starts a new hour from time to time. The limit itself has its own test.
- The score of the local stand-in proves the cases and the rules around the model, not the model. The baseline is set only with the model that will be used.
- S5 and S6 are both at review. The site guide is S6 work only, so it is not in the S5 plan; review S5 against `main` as it was before this change, or after it is merged.
- The 1 s rule applies only to a model after the first, so callers that pass a short `timeoutMs`, such as S2 and S3, still have their first model asked. If the 8 s turn out too short in real use, only the number in `copilot-agent-service.ts` changes.
- After T13 the search index is built again once. It takes one call to the search model for each person and job, which costs a little, and the old entries work until then.
