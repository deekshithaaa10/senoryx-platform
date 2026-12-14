---
id: S8
title: Scheduling, Interviewer Availability and Reminders
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S8 — Scheduling, Interviewer Availability and Reminders

## 1. Context
Recruiters book interviews without double-booking anyone, interviewers publish when they are free, and everyone sees only the interviews that concern them. Split out of S3 so that one person owns the interview from booking to feedback. Lives in `interviews-room-service`, with `reminder-scheduler-worker`.

## 2. Scope
### In scope
- Overlap-safe scheduling using PostgreSQL `EXCLUDE USING gist` constraints, interviewer accept or decline, and reschedule history.
- Weekly availability windows for internal interviewers and external experts, shown to recruiters when scheduling.
- Screens: Interviews (recruiter, org admin), Assigned Interviews (interviewers), My Interviews (candidate pass), Availability.
- One-hour reminders, and a Work Queue task when feedback is overdue.
### Out of scope
- Automatic slot selection and calendar sync (Phase 2).
- Conducting AI Voice and AI Avatar interviews (S7).

## 3. Interfaces (inputs / outputs)
- `GET /interviews`, `POST /interviews`, `PATCH /interviews/:id/reschedule`, `POST /interviews/:id/assignment-response`
- `GET/POST /availability`, `DELETE /availability/:id` (own windows), `GET /interviewers/:userId/availability` (recruiter, org admin)
- `reminder-scheduler-worker`, every 5 minutes

## 4. Data contracts
- Tables: `interviews`, `interview_assignments`, `interview_reschedule_logs`, `availability_windows`.
- `tenant_settings.feature_flags_json.ai_interviews` decides whether AI formats are offered. It is off until S7 ships.

## 5. Business rules
- **BR-1**: Neither an interviewer nor a candidate may hold two active (`scheduled` or `in_progress`) overlapping interviews — ACs: AC-1
- **BR-2**: Every scheduled interview has both a start and an end time. Without an end time, the overlap constraint blocks that interviewer for good — ACs: AC-6
- **BR-3**: Only the `human_video` format can be booked while `ai_interviews` is off — ACs: AC-8

## 6. Requirements
- **REQ-1**: Schedule interviews with overlap prevention, idempotency keys and reschedule history — ACs: AC-1, AC-2, AC-3
- **REQ-2**: Let interviewers manage weekly availability windows, and show them to recruiters when scheduling — ACs: AC-4
- **REQ-3**: List interviews according to the viewer's role — ACs: AC-5
- **REQ-4**: Remind participants one hour before, and raise overdue feedback — ACs: AC-7

## 7. Edge cases
- **EC-1**: Retrying `POST /interviews` with the same `idempotency_key` returns the original interview without creating a second room or charging twice — ACs: AC-2
- **EC-2**: Rescheduling changes the existing interview and never creates another — ACs: AC-3
- **EC-3**: A reminder is sent once, and never for a cancelled or moved interview's old time — ACs: AC-7

## 8. Error handling
- **ERR-1**: PostgreSQL `23P01` maps to HTTP 409 `INC_SCHED_001` (interviewer) or `INC_SCHED_002` (candidate) — ACs: AC-1
- **ERR-2**: A missing end time, or an end at or before the start, returns HTTP 400 `INC_SCHED_003` — ACs: AC-6

## 9. Non-functional requirements
- **NFR-1** (performance): `GET /interviews` and `POST /interviews` p95 <= 250 ms with 10,000 interviews in the tenant — ACs: AC-9
- **NFR-2** (security): Another tenant's interviews and availability return HTTP 404 — ACs: AC-4, AC-5
- **NFR-3** (observability): Every booking and reschedule writes `interview.scheduled` or `interview.reschedule_requested` to `outbox_events` and a row to `entity_audit_logs` — ACs: AC-1, AC-3

## 10. Acceptance criteria

### AC-1: Overlap-safe scheduling
- Covers: E1.AC-3, REQ-1, BR-1, ERR-1, NFR-3
- Given Interviewer A has a scheduled interview 11:00–12:00 IST
- When a second interview is booked for Interviewer A from 11:30–12:30 IST, and a third from 12:00–13:00 IST
- Then the second returns HTTP 409 `INC_SCHED_001` and writes nothing, and the third returns HTTP 201 with one `outbox_events` row and one `entity_audit_logs` row
- Test level: integration

### AC-2: Idempotent interview creation
- Covers: E1.AC-3, REQ-1, EC-1
- Given a client sends `POST /interviews` twice with identical `Idempotency-Key: k-123`
- When both requests reach `interviews-room-service`
- Then exactly one `interviews` row and one VideoSDK room are created and both calls return the same `interview_id`
- Test level: integration

### AC-3: Reschedule keeps the same interview
- Covers: REQ-1, EC-2, NFR-3
- Given a scheduled interview I1 on 5 December at 11:00 IST
- When a recruiter calls `PATCH /interviews/I1/reschedule` with 6 December at 12:00 IST
- Then I1 has the new time, the candidate still has one interview, and `interview_reschedule_logs` holds the old and new times
- Test level: integration

### AC-4: Availability shown when scheduling
- Covers: E1.AC-9, REQ-2, NFR-2
- Given Interviewer A has an active Monday 10:00–13:00 window in `Asia/Kolkata`
- When a recruiter in the same tenant calls `GET /interviewers/:userId/availability`
- Then the response contains that one window with its day, start, end and timezone, and a recruiter in another tenant receives HTTP 404
- Test level: integration

### AC-5: Each role sees only its own interviews
- Covers: REQ-3, NFR-2
- Given a tenant with interviews assigned to Interviewer A, Interviewer B and External Expert C, and a candidate pass for interview I1
- When each of them, and a recruiter, calls `GET /interviews`
- Then each interviewer receives only interviews assigned to them, the candidate pass returns only I1, and the recruiter receives all of that tenant's interviews and none from another tenant
- Test level: integration

### AC-6: Invalid times
- Covers: BR-2, ERR-2
- Given a recruiter booking an interview
- When the request has no end time, or an end at or before the start
- Then the API returns HTTP 400 `INC_SCHED_003`, and the database also refuses a scheduled interview without an end time
- Test level: integration

### AC-7: Reminders and overdue feedback
- Covers: REQ-4, EC-3
- Given one interview starting in 60 minutes, one cancelled interview at the same time, and one that ended 24 hours ago without a scorecard
- When `reminder-scheduler-worker` runs twice
- Then one reminder event exists for the first interview, none for the cancelled one, and one `overdue_feedback` task exists for the third
- Test level: integration

### AC-8: AI formats stay hidden until S7 ships
- Covers: BR-3
- Given a tenant with `ai_interviews` off
- When a recruiter calls `POST /interviews` with format `ai_voice`
- Then the API returns HTTP 400 `INC_SYS_001`, and the scheduling screen offers only Human 1:1 Video
- Test level: integration

### AC-9: Response times
- Covers: NFR-1
- Given a tenant with 10,000 interviews
- When `GET /interviews` and `POST /interviews` are each called 200 times
- Then p95 is at most 250 ms for each
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: split out of S3. Added role-based lists, the end-time rule, reminders and the AI format switch.
