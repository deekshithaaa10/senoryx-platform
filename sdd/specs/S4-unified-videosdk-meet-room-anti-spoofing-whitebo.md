---
id: S4
title: Unified VideoSDK Meet Room, Anti-Spoofing, Whiteboard and Post-Interview Feedback
type: story
parent: E1
ai: true
status: draft
created: 2026-12-02
---

# S4 — Unified VideoSDK Meet Room, Anti-Spoofing, Whiteboard and Post-Interview Feedback

## 1. Context
Candidates and interviewers need a distraction-free, Google Meet–inspired interview room unified on VideoSDK across AI Voice, AI Avatar, and Human 1:1 interviews, with pre-join device checks, AI face-verification/anti-spoofing, searchable whiteboard text + PNG saving, `★ Bookmarks`, simplified AI-assisted post-interview feedback, and per-job Scoreboards. Owned by `interviews-room-service`, and `post-interview-pipeline`.

## 2. Scope
### In scope
- Pre-join lobby with Email OTP check, DPDP/anti-spoof consent check, and `interview_device_checks` logging.
- Role-separated room controls: Candidate gets `Leave Room` (`can_end_for_all = false`); Host gets `End Interview` (`can_end_for_all = true`), live Questions/Resume/Transcript slide-over drawer, and `★ Bookmark`.
- VideoSDK anti-spoof webhook ingestion (`anti_spoof_events`).
- Collaborative whiteboard saving plain `text_content`, vector `elements_json`, and S3 PNG snapshots (`whiteboard_sessions`, `whiteboard_revisions`).
- Simplified Post-Interview Feedback screen with 1-click AI Auto-Draft from transcript + bookmarks + whiteboard text, and a `scorecard.submitted` event for the scoreboard.
### Out of scope
- The Reports screen and per-job scoreboards (S9).
- Conducting AI Voice and AI Avatar interviews (S7, built last).
- Alternative media provider cutover (Daily.co / LiveKit remain abstracted behind provider interface).

## 3. Interfaces (inputs / outputs)
- `POST /interviews/:id/device-check`, `POST /interviews/:id/token`, `POST /interviews/:id/leave`, `POST /interviews/:id/end`
- `PUT /interviews/:id/whiteboard`, `POST /interviews/:id/whiteboard/snapshot`, `POST /interviews/:id/bookmarks`
- `POST /webhooks/videosdk`, `POST /interviews/:id/feedback/autodraft`, `POST /interviews/:id/scorecard`

## 4. Data contracts
- Tables: `interview_participants`, `interview_device_checks`, `room_media_assets`, `anti_spoof_events`, `whiteboard_sessions`, `whiteboard_revisions`, `interview_transcript_segments`, `interview_bookmarks`, `candidate_room_feedback`, `scorecards`, `scorecard_criteria_ratings`, `ai_interview_reports`.

## 5. Business rules
- **BR-1**: Candidates cannot call `POST /interviews/:id/end` on a Human 1:1 interview (`INC_ROOM_002`); leaving only marks `interview_participants.left_at` — ACs: AC-1
- **BR-2**: Final hiring verdicts require human review; AI reports and AI Auto-Draft feedback are decision support only — ACs: AC-4

## 6. Requirements
- **REQ-1**: Issue role-scoped VideoSDK tokens only after OTP and DPDP/anti-spoof consent are verified, and enforce host-only end-call rules — ACs: AC-1
- **REQ-2**: Persist whiteboard `text_content` (full-text searchable), `elements_json`, and S3 PNG snapshots linked to `interview_bookmarks` — ACs: AC-2
- **REQ-3**: Ingest VideoSDK recording, transcript segments, and anti-spoof events via `post-interview-pipeline` Step Function — ACs: AC-3
- **REQ-4**: Auto-draft post-interview feedback via `llm-router-service`, save human-confirmed `scorecards`, and emit `scorecard.submitted` — ACs: AC-4

## 7. Edge cases
- **EC-1**: Candidate network drop during a Human 1:1 call must allow seamless rejoin with the same token without creating a duplicate session — ACs: AC-1
- **EC-2**: VideoSDK webhook delivered twice for the same recording must be processed idempotently — ACs: AC-3

## 8. Error handling
- **ERR-1**: Candidate attempting `POST /interviews/:id/end` returns HTTP 403 `INC_ROOM_002`; VideoSDK API failure returns HTTP 502 `INC_ROOM_003` (`retryable = true`) — ACs: AC-1

## 9. Non-functional requirements
- **NFR-1** (performance): Whiteboard revision save p95 <= 200 ms; AI feedback auto-draft p95 <= 5 s — ACs: AC-2, AC-4
- **NFR-2** (security): Recordings and whiteboard PNGs stored in private KMS S3 buckets served only via short-lived pre-signed URLs — ACs: AC-3
- **NFR-3** (observability): Step Function execution links all child Lambda spans under the interview's `traceparent` — ACs: AC-3

## 10. Acceptance criteria

### AC-1: Role-separated room exit and rejoin safety
- Covers: E1.AC-4, REQ-1, BR-1, EC-1, ERR-1
- Given a live Human 1:1 room with Candidate C1 (`can_end_for_all = false`) and Host H1 (`can_end_for_all = true`)
- When C1 calls `POST /interviews/:id/end`, then calls `POST /interviews/:id/leave`, and later rejoins
- Then `/end` returns HTTP 403 `INC_ROOM_002`, `/leave` updates only C1's `left_at` while the room stays `in_progress`, and C1 rejoins cleanly
- Test level: integration

### AC-2: Whiteboard text, vector JSON and PNG snapshot persistence
- Covers: E1.AC-4, REQ-2, NFR-1
- Given an active Human 1:1 interview room
- When a participant writes `"API Gateway -> Lambda -> Aurora"` and saves a whiteboard snapshot
- Then `whiteboard_sessions.latest_text_content` is full-text searchable via `to_tsvector`, a numbered `whiteboard_revisions` row and S3 `room_media_assets` PNG record are persisted in p95 <= 200 ms
- Test level: integration

### AC-3: Idempotent post-interview media, transcript and anti-spoof pipeline
- Covers: E1.AC-4, REQ-3, EC-2, NFR-2, NFR-3
- Given VideoSDK emits a duplicate `recording.ready` webhook for Interview I1
- When `post-interview-pipeline` processes both deliveries
- Then exactly one `room_media_assets` recording row, ordered `interview_transcript_segments`, `anti_spoof_events`, and `ai_interview_reports` are stored with KMS encryption and linked OTel trace
- Test level: integration

### AC-4: AI-assisted post-interview feedback
- Covers: E1.AC-4, REQ-4, BR-2, NFR-1
- Given a completed interview with transcript segments and 2 `★ Bookmarks` evaluated against suite `innoclique-ai-feedback-v1`
- When the interviewer triggers AI Auto-Draft and submits the confirmed scorecard
- Then AI draft faithfulness >= 92% with p95 <= 5 s, `scorecards.human_reviewed_by` is recorded, and exactly one `scorecard.submitted` event is written
- Test level: eval

## 11. Eval
- Suite: innoclique-ai-feedback-v1
- Metrics & thresholds: transcript grounding faithfulness >= 92%, bookmark citation recall >= 95%, cost/draft <= INR 2.50, p95 latency <= 5 s, max regression <= 2%

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-02: moved reports and scoreboards to S9.
