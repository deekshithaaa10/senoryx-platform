# interviews-room-service
- **Runtime:** Node.js 22 (TypeScript, ARM64 Lambda) + Drizzle ORM
- **API Routes:** `GET/POST/PATCH /interviews, POST /interviews/:id/token, POST /interviews/:id/leave, POST /interviews/:id/end, POST /interviews/:id/whiteboard, POST /interviews/:id/bookmarks, POST /webhooks/videosdk`
- **Owned Tables:** `interviews, interview_participants, interview_assignments, interview_reschedule_logs, interview_device_checks, room_media_assets, anti_spoof_events, whiteboard_sessions, whiteboard_revisions, interview_bookmarks`
- **Observability:** Wrap handler with `packages/observability-node` (OTel spans, PII-scrubbed Pino logs, `AppError` handler).
- **Audit:** Emit `entity_audit_logs` + `outbox_events` inside the same `withTenant()` transaction.
