---
item: S5
planned: 2026-12-22
---

# Plan — S5

> Gate (`sdd gate plan`): every AC appears in a task; Files in scope listed.
> Small, reviewable increments: each task turns one or more AC tests green and is
> independently committable.

## Approach
Most of S5 is already in `main`. This plan adds what the approved spec asks for on top of it, and follows the patterns that are there:
one file per service, `db(c, …)` for every query (`services/core-node/notification-service.ts`), `audit()` and `emit()` in the same transaction
(`packages/server-kit/records.ts`), and sweeps in `services/workers/index.ts`.

Decisions, each with the alternative rejected:
1. **A last look before sending (EC-9)** happens in the worker, right before `deliver()`. It reads the interview's state, compares the link in the message with the one that works now, and looks for a move after the message was asked for. Rejected: deleting waiting jobs when an interview changes, because that means edits in Praneeth's service, and a job that is already running would be missed.
2. **"Send again" (EC-8)** reads `outbox_events` to see whether a newer invitation was asked for, because a delivery row exists only once the worker has started.
3. **Tasks of people who leave (BR-8)** are released by the minute sweep, which reads the memberships. Rejected: an event from the identity service, because that needs a change in Deekshitha's module.
4. **Erasure (NFR-2)** is a trigger on `candidates` in our own migration, like the ones in 400, 402 and 403. `redact_candidate()` stays as it is.
5. **A STOP that outlives its number (BR-6)** stays in `phone_permissions` with the id of the candidate it belonged to, so that erasing the person still finds it.
6. **A webhook that gave up (BR-9, EC-12)** becomes alerts inside `relayOutbox()`, in the transaction that marks the event as published, by `webhookFailed()` in `notification-service.ts`. So one event gives one alert for each admin. It uses only `aggregate_id`, which is always a valid id, and turns the rest of the payload into text, so a badly formed event cannot hold up the batch. Rejected: a background job, because a job that runs again after a crash could add the alert twice, and a new job type needs a migration.
7. **Once only (BR-4)**: the delivery goes back to `queued` right before each hand-over to a provider, so a run that finds it `queued` knows that an earlier one stopped halfway. A result that cannot be saved is saved once more, and then the message is given up. Rejected: a new status such as `sending`, because that needs a migration and every reader of the column would have to know it.
8. **Order (BR-10)** is decided by the type of the job when it is taken, so a webhook that its admin sends again needs no change in S10's file. `runJobs(limit, ms)` starts no new job after `ms`. Rejected: a loop of its own for webhooks, which belongs to S10.
9. **Giving up (EC-13)** locks the candidate, then the delivery, then the job, in the order in which other transactions touch them (`holdCandidate()`), and writes the job, the dead letter, the delivery and the event together.
10. **Before the hand-over (BR-4)** everything is one transaction, saved right before the provider is called. When a step in it fails, nothing is kept and the message is tried again. Rejected: a transaction for each step, because a run that finds the delivery `queued` cannot tell a failed step from a message that left.
11. **"Send again" (EC-8)** throws in its own address when `sendInvite()` queued nothing, which undoes the new link. Rejected: throwing in `sendInvite()`, because booking an interview must work with every channel off (AC-10).

## Tasks
1. **T1** — Work Queue: one code for a finished task, and the sweep that releases the tasks of people who leave · ACs: AC-1, AC-3, AC-4, AC-15 · files: `services/core-node/work-queue-ops-service.ts`, `services/workers/index.ts` · done when: their tagged tests pass
2. **T2** — Addresses: another person's alert returns 404, and "Send again" only when it helps · ACs: AC-10, AC-11, AC-12, AC-13 · files: `services/core-node/notification-service.ts`
3. **T3** — Worker: the last look before sending, the link dropped when a message is given up, and unknown jobs fail · ACs: AC-2, AC-5, AC-6, AC-8, AC-9, AC-14, AC-17 · files: `services/workers/index.ts`
4. **T4** — STOP, erasure and retention · ACs: AC-7, AC-16 · files: `db/migrations/404_queue_and_ai_rules.sql`, `services/intelligent/ops-agents-service.ts`
5. **T5** — What S10 needs in the shared contracts: seven error codes and two event names · ACs: AC-19 · files: `packages/shared-contracts/error-codes.json`, `packages/shared-contracts/events.json`
6. **T6** — Org admins hear about a webhook that gave up, and the alert opens Settings, "Connect your ATS" · ACs: AC-18 · files: `services/core-node/notification-service.ts`, `services/workers/index.ts`, `apps/web/lib/alerts.ts`, `apps/web/app/(app)/alerts/page.tsx`
7. **T7** — The worker: once only, order and time, giving up in one step, and erasure while a message is on its way · ACs: AC-20, AC-21, AC-24, AC-26 · files: `services/workers/index.ts`, `services/core-node/notification-service.ts`
8. **T8** — A refused sign-in at SES is not tried again · ACs: AC-23 · files: `packages/server-kit/senders.ts`
9. **T9** — "Send again" says when nothing can be sent · ACs: AC-22 · files: `services/core-node/notification-service.ts`
10. **T10** — The pages: every channel of a rule, and the interview link in the queue · ACs: AC-25, AC-27 · files: `services/core-node/work-queue-ops-service.ts`, `apps/web/lib/alerts.ts`, `apps/web/lib/queue.ts`, `apps/web/app/(app)/alerts/page.tsx`, `apps/web/app/(app)/queue/page.tsx`

## Files in scope
S5 and S6 are built together on the branch `AKHIL`, and the gate compares with `origin/main`. So both plans list the same files.
- db/migrations/404_queue_and_ai_rules.sql
- db/rollback/404_queue_and_ai_rules.sql
- services/workers/index.ts
- services/core-node/notification-service.ts
- services/core-node/work-queue-ops-service.ts
- services/intelligent/ops-agents-service.ts
- services/intelligent/llm-router-service.ts
- services/intelligent/connections.ts
- services/intelligent/providers.ts
- services/intelligent/copilot-agent-service.ts
- services/intelligent/search-index.ts
- packages/shared-contracts/error-codes.json
- packages/shared-contracts/events.json
- apps/web/lib/alerts.ts
- apps/web/app/(app)/alerts/page.tsx
- apps/web/app/(app)/queue/page.tsx
- apps/web/lib/queue.ts
- packages/server-kit/senders.ts
- apps/web/components/copilot.tsx
- README.md

## Test strategy
| AC | Level | Test file | Notes |
|---|---|---|---|
| AC-1 | integration | tests/queue-copilot.test.ts | exists; the two events and history rows are added |
| AC-2 | integration | tests/real-providers.test.ts, tests/queue-copilot.test.ts | exists; the trace of a booking is added |
| AC-3 | integration | tests/s5-s6-rules.test.ts | new |
| AC-4 | integration | tests/copilot-actions.test.ts | exists |
| AC-5 | integration | tests/real-providers.test.ts | exists; the waits of a real server are added |
| AC-6 | integration | tests/real-providers.test.ts | exists; a message that is given up is new |
| AC-7 | integration | tests/real-providers.test.ts | exists; a changed number is new |
| AC-8 | integration | tests/real-providers.test.ts | exists |
| AC-9 | integration | tests/real-providers.test.ts | exists |
| AC-10 | integration | tests/queue-copilot.test.ts | exists; the recruiter and the switched-off case are added |
| AC-11 | integration | tests/real-providers.test.ts | exists |
| AC-12 | integration | tests/s5-s6-rules.test.ts | new |
| AC-13 | integration | tests/s5-s6-rules.test.ts | new |
| AC-14 | integration | tests/real-providers.test.ts | new; needs a provider that is busy |
| AC-15 | integration | tests/s5-s6-rules.test.ts | new |
| AC-16 | integration | tests/s5-s6-rules.test.ts | new |
| AC-17 | integration | tests/s5-s6-rules.test.ts | new |
| AC-18 | integration | tests/webhook-alerts.test.ts | new; writes the events itself, because S10 does not write them yet |
| AC-19 | unit | tests/webhook-alerts.test.ts | new |
| AC-20 | integration | tests/s5-review.test.ts, tests/s5-review-edges.test.ts | new; puts back what the database held when the worker stopped |
| AC-21 | integration | tests/s5-review.test.ts | new; the clock moves six seconds with each text |
| AC-22 | integration | tests/s5-review.test.ts | new; SMS is on, and there is no number |
| AC-23 | integration | tests/s5-review.test.ts, tests/s5-review-edges.test.ts | new; SES is replaced at the network |
| AC-24 | integration | tests/s5-review.test.ts, tests/s5-review-edges.test.ts | new; compares the transaction of each row |
| AC-25 | unit | tests/s5-review.test.ts | new; the helpers of the page |
| AC-26 | integration | tests/s5-review.test.ts, tests/s5-review-edges.test.ts | new; PGlite has one connection, so the locks are checked by reading |
| AC-27 | integration | tests/s5-review.test.ts | new; the address and the helper of the page |

## Risks / rollback
- Migration 404 only adds columns, indexes and triggers, so the version before it still runs on the new database.
- A wrong "last look" could hold back a good invitation. It holds back only for the reasons in EC-9, writes the reason on the delivery, and a recruiter can still send the invitation from the interview.
- The clean-up deletes rows for good. It uses the company's own `retention_days`, which is at least 7.
