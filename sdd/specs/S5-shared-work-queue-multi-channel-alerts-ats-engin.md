---
id: S5
title: Shared Work Queue, Multi-Channel Alerts, ATS Engine and Activity Timelines
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S5 — Shared Work Queue, Multi-Channel Alerts, ATS Engine and Activity Timelines

## 1. Context
Hiring teams need a tenant-isolated Shared Interview Work Queue for operational exceptions (failed invites, scheduling conflicts, overdue feedback), and real-time alerts with Email (AWS SES) / SMS / WhatsApp (Twilio) dispatch. Owned by `work-queue-ops-service` and `notification-service`.

## 2. Scope
### In scope
- Atomic single-claim, release, handoff (with note), and completion on `work_queue_tasks` using optimistic `version` locking.
- In-app `alerts`, configurable `notification_rules`, `notification_deliveries` via `outbox-relay-worker` + SES/Twilio, and SES bounce webhook auto-queuing.
### Out of scope
- The ATS API and webhooks (S10), and activity timelines (S11).

## 3. Interfaces (inputs / outputs)
- `GET /work-queue`, `POST /work-queue/:id/claim`, `POST /work-queue/:id/release`, `POST /work-queue/:id/handoff`, `POST /work-queue/:id/complete`
- `GET /alerts`, `PATCH /alerts/:id/read`, `PUT /notification-rules`, `POST /webhooks/ses-sns`

## 4. Data contracts
- Tables: `work_queue_tasks`, `work_queue_events`, `alerts`, `notification_rules`, `notification_templates`, `notification_deliveries`, `outbox_events`.

## 5. Business rules
- **BR-1**: Only one authorized team member can own an open Work Queue task at a time; only the current owner can release, hand off, or complete it (`INC_QUEUE_003`) — ACs: AC-1

## 6. Requirements
- **REQ-1**: Provide atomic claim, release, handoff, and audit history for tenant-isolated Work Queue tasks — ACs: AC-1
- **REQ-2**: Dispatch Email (SES), SMS/WhatsApp (Twilio), and In-App alerts asynchronously via `outbox_events` with idempotency and bounce handling — ACs: AC-2

## 7. Edge cases
- **EC-1**: Two recruiters clicking Claim simultaneously on the same task must result in one 200 OK and one 409 `INC_QUEUE_001` — ACs: AC-1
- **EC-2**: Duplicate notification outbox replay with the same `idempotency_key` must not send a second SMS or email — ACs: AC-2

## 8. Error handling
- **ERR-1**: Non-owner handoff returns HTTP 403 `INC_QUEUE_003` — ACs: AC-1

## 9. Non-functional requirements
- **NFR-3** (observability): Preserve W3C `traceparent` across `outbox_events` -> SQS -> `notification-service` — ACs: AC-2

## 10. Acceptance criteria

### AC-1: Atomic Work Queue claim and audited handoff
- Covers: E1.AC-5, REQ-1, BR-1, EC-1, ERR-1
- Given an unclaimed task T1 (`version = 1`) in Tenant A
- When Recruiter 1 and Recruiter 2 concurrently call `POST /work-queue/T1/claim` with `version = 1`, and then Recruiter 1 hands off T1 to Interviewer A
- Then exactly one claim returns HTTP 200 (`version = 2`), the other returns HTTP 409 `INC_QUEUE_001`, handoff by a non-owner returns HTTP 403 `INC_QUEUE_003`, and `work_queue_events` preserves the full claim + handoff chain
- Test level: integration

### AC-2: Idempotent multi-channel notification dispatch and SES bounce recovery
- Covers: E1.AC-5, REQ-2, EC-2, NFR-3
- Given `notification_rules` enables Email + SMS for `candidate_invite`
- When an `interview.scheduled` outbox event is processed twice with the same `idempotency_key`, and later an SES bounce webhook arrives
- Then SES and Twilio are each called exactly once (`notification_deliveries`), and the SES bounce automatically creates a `failed_invitation` task in `work_queue_tasks`
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-02: moved the ATS API and webhooks to S10, and activity timelines to S11. The numbers of the remaining items are unchanged, so there are gaps.
