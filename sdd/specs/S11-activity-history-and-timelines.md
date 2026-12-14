---
id: S11
title: Activity History and Timelines
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S11 — Activity History and Timelines

## 1. Context
Hiring teams and auditors need to see who did what, and when. Every module writes to `entity_audit_logs` through one shared helper; this story owns the helper, the table and the screens. Split out of S5. Lives in `identity-tenant-service`.

## 2. Scope
### In scope
- The shared helper that writes one audit row inside the caller's transaction.
- The timeline at the bottom of each job, candidate and report.
- The Activity History screen, with filters by person and module, and CSV export.
### Out of scope
- Application logs and traces, which each service writes through the shared logging package.

## 3. Interfaces (inputs / outputs)
- `writeAudit(tx, entry)` in `packages/db-drizzle`
- `GET /timeline/:entityType/:entityId`, `GET /activity`, `POST /activity/export`

## 4. Data contracts
- Table: `entity_audit_logs`. Rows store identifiers for candidates, not names or emails, so that erasing a candidate does not require changing history.

## 5. Business rules
- **BR-1**: Audit rows are append-only. Not even an org admin can change or delete one — ACs: AC-3
- **BR-2**: A change and its audit row are saved together or not at all — ACs: AC-4

## 6. Requirements
- **REQ-1**: Serve a timeline per job, candidate and report with actor, role, source and time, newest first — ACs: AC-1
- **REQ-2**: Serve the tenant's whole history with filters and CSV export — ACs: AC-2

## 7. Edge cases
- **EC-1**: A cell that starts with `=`, `+`, `-` or `@` is exported as text, so a spreadsheet does not run it — ACs: AC-2

## 8. Error handling
- **ERR-1**: A role without access returns HTTP 403 `INC_AUTH_002`, and another tenant's entity returns HTTP 404 — ACs: AC-5

## 9. Non-functional requirements
- **NFR-1** (performance): `GET /timeline/:entityType/:entityId` p95 <= 120 ms using composite index `idx_audit_entity_timeline` — ACs: AC-1
- **NFR-2** (security): Only recruiters and org admins can open timelines and history — ACs: AC-5

## 10. Acceptance criteria

### AC-1: Timeline
- Covers: E1.AC-5, REQ-1, NFR-1
- Given 50 audit events across Job J1 from UI, Copilot, and background workers
- When a recruiter calls `GET /timeline/job/J1`
- Then all 50 events are returned in reverse chronological order with `actor_name`, `actor_role`, `source`, and `created_at` in p95 <= 120 ms
- Test level: integration

### AC-2: Filter and export
- Covers: REQ-2, EC-1
- Given events by two people across three modules, one with text starting with `=`
- When an org admin filters by one person and one module and exports the result
- Then the screen and the CSV contain only the matching events, and the `=` cell is plain text
- Test level: integration

### AC-3: History cannot be changed
- Covers: BR-1
- Given an existing audit row
- When a service connection tries to update it, delete it, or delete its organization
- Then the database refuses each attempt and the row is unchanged
- Test level: integration

### AC-4: Change and audit row together
- Covers: BR-2
- Given a change that fails after its audit row is written
- When the transaction rolls back
- Then neither the change nor the audit row exists
- Test level: integration

### AC-5: Who can see history
- Covers: ERR-1, NFR-2
- Given Job J1 in Tenant A
- When an internal interviewer, an external expert and a candidate pass of Tenant A, and a recruiter of Tenant B, request its timeline
- Then the first three receive HTTP 403 `INC_AUTH_002` and the Tenant B recruiter receives HTTP 404
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: split out of S5. Added the Activity History screen, the append-only rule and access rules.
