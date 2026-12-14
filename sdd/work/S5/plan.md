---
item: S5
planned: 2026-12-14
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

## Tasks
1. **T1** — Work Queue: one code for a finished task, and the sweep that releases the tasks of people who leave · ACs: AC-1, AC-3, AC-4, AC-15 · files: `services/core-node/work-queue-ops-service.ts`, `services/workers/index.ts` · done when: their tagged tests pass
2. **T2** — Addresses: another person's alert returns 404, and "Send again" only when it helps · ACs: AC-10, AC-11, AC-12, AC-13 · files: `services/core-node/notification-service.ts`
3. **T3** — Worker: the last look before sending, the link dropped when a message is given up, and unknown jobs fail · ACs: AC-2, AC-5, AC-6, AC-8, AC-9, AC-14, AC-17 · files: `services/workers/index.ts`
4. **T4** — STOP, erasure and retention · ACs: AC-7, AC-16 · files: `db/migrations/404_queue_and_ai_rules.sql`, `services/intelligent/ops-agents-service.ts`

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

## Risks / rollback
- Migration 404 only adds columns, indexes and triggers, so the version before it still runs on the new database.
- A wrong "last look" could hold back a good invitation. It holds back only for the reasons in EC-9, writes the reason on the delivery, and a recruiter can still send the invitation from the interview.
- The clean-up deletes rows for good. It uses the company's own `retention_days`, which is at least 7.
