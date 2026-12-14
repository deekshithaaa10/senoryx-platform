---
id: S10
title: ATS REST API and Signed Webhooks
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S10 — ATS REST API and Signed Webhooks

## 1. Context
Customers' hiring systems (ATS) send candidates and interview bookings in, read the open jobs, and receive interview results back as signed webhooks. Split out of S5 so that it sits with the owner of candidates. Owned by `ats-billing-service` (Node.js 22) and `ats-webhook-delivery-worker`.

What exists today:
- The service and the worker are placeholders (`services/core-node/ats-billing-service/src/handler.ts:2` returns HTTP 501; `workers/ats-webhook-delivery-worker/src/index.ts:1`).
- The tables are in `db/migrations/001_initial_schema.sql:898-934`. `ats_api_keys.scopes` defaults to `candidates:write`, `interviews:read` and `reports:read` (line 904). `ats_webhooks.target_url` has no check (line 914), and there is one `signing_secret_enc` (line 915). `ats_webhook_deliveries` has no event id, `attempt_count` starts at 1 (line 929), and its foreign key is on `webhook_id` only (line 925).
- Row-level security covers `ats_api_keys` and `ats_webhooks`, but not `ats_webhook_deliveries` (lines 1145-1154). With no tenant set, the services' role sees no keys (E1 BR-4).
- `entity_audit_logs.source` and `applications.source` already allow `ats_api` (lines 1093 and 364). `interviews.idempotency_key` is unique per company (lines 405-406).
- `packages/shared-contracts/events.json:18` lists `ats.webhook_requested`. `error-codes.json` has `INC_COMMS_004` for an exhausted webhook, and no 429 code apart from OTP attempts (`INC_AUTH_004`).
- `packages/shared-contracts/otel-conventions.json:33-34` redacts `authorization` and `x-api-key` in logs.

## 2. Scope
### In scope
- The ATS REST API (`/ats/v1/*`): add candidates (with an application to a job), book interviews, and list open jobs. A key, stored only as a hash, authenticates each call.
- Signed HMAC-SHA256 webhooks for three interview events, with retries, a dead-letter state, alerts and resending.
- The ATS tab in Settings & Team, for org admins only: create, list and revoke keys; create, change, pause, resume and delete webhooks; rotate a webhook's secret; send a test event; list deliveries and resend a failed one.
### Out of scope
- Custom third-party ATS connectors, such as one vendor's field mappings.
- Creating or changing jobs through the ATS API. Jobs and their status moves stay in S2 (BR-7, `version`). An ATS only reads open jobs.
- What happens to interviews already booked when a job stops being `open`. As in S3, that is S8's.
- Changing a candidate's saved details, or moving an application's stage, through the ATS API.
- The SOW items in critique F-24, which the lead and the client have not decided yet: webhooks for cancelled, no-show, rescheduled and failed interviews, report links in webhooks, an OpenAPI document, and calls that read interviews. S10 doesn't provide them unless this spec is changed.

## 3. Interfaces (inputs / outputs)
For the customer's ATS, with an API key (ERR-1):
- `POST /ats/v1/candidates` (scope `candidates:write`). Body `{ externalRef, fullName, email, phone, jobId }`. `externalRef` (1 to 128 characters after trimming), `fullName` and `email` are required; `phone` and `jobId` are optional. Any other field returns HTTP 400 `INC_SYS_001`. Answers HTTP 201 (new candidate) or HTTP 200 (existing candidate, EC-1) with `{ candidateId, applicationId }`; `applicationId` is null without a `jobId`.
- `POST /ats/v1/interviews/schedule` (scope `interviews:write`). Body `{ applicationId, candidateId, jobId, roundId, interviewerEmail, startAt, endAt }` (REQ-4). Answers HTTP 201 with `{ interviewId, status, startAt, endAt }`.
- `GET /ats/v1/jobs?cursor=&limit=` (scope `jobs:read`): open jobs only (REQ-5).
- Both POSTs need an `Idempotency-Key` header (BR-8). Every `/ats/v1` call is rate-limited (NFR-3).

For org admins, signed in (NFR-7):
- `GET /ats/api-keys`, `POST /ats/api-keys` (`{ name, atsSource, scopes }`), `DELETE /ats/api-keys/:id` (revokes; HTTP 204).
- `GET /ats/webhooks`, `POST /ats/webhooks` (`{ targetUrl, events }`), `PATCH /ats/webhooks/:id` (any of `targetUrl`, `events`, `isActive`), `DELETE /ats/webhooks/:id` (HTTP 204), `POST /ats/webhooks/:id/rotate-secret`.
- `POST /ats/webhooks/:id/test`: saves a `webhook.test` delivery and returns HTTP 202 with its delivery id (BR-3).
- `GET /ats/webhooks/:id/deliveries?status=&cursor=&limit=` and `POST /ats/webhook-deliveries/:id/redeliver` (REQ-6).

Events:
- Read: `interview.scheduled`, `interview.completed` and `scorecard.submitted` (Praneeth's), `dpdp.erasure_requested` (Deekshitha's), and S10's own `ats.delivery_queued`.
- Written to the outbox in the same transaction as the change: new `ats.delivery_queued` (tenant, delivery id; written for a test send or a resend, and read only by S10's worker) and new `ats.webhook_failed` (tenant, webhook id, delivery id, event type, `disabled`). Both are to be agreed with Akhil (section 4).

## 4. Data contracts
- Tables: `ats_api_keys`, `ats_webhooks`, `ats_webhook_deliveries`, and new `ats_idempotency_keys`. S10 also reads `jobs` and `job_rounds` (Suhas's, from S2) under `withTenant()`, and never writes them.
- Candidates, applications and interviews are created only through the internal routes below, never by writing their tables.
- Database changes, from Suhas's migration range 200–299, after the ones S2 and S3 use:
  - `ats_webhook_deliveries`: tenant isolation with the same policy as `candidates`; `UNIQUE (id, tenant_id)` on `ats_webhooks`, and `(webhook_id, tenant_id)` references `ats_webhooks (id, tenant_id)` in place of the foreign key on `webhook_id` alone, so a delivery always belongs to its webhook's company (NFR-5);
  - `ats_webhook_deliveries`: new `event_id` (UUID, required) with `UNIQUE (webhook_id, event_id)` (BR-5); `attempt_count` starts at 0 (BR-6); `status` also allows `cancelled`; `response_excerpt` holds at most 512 bytes;
  - `ats_webhooks`: new `deleted_at`; new `signing_secret_last4`; new `signing_secret_prev_enc` and `signing_secret_prev_expires_at`, both may be empty (BR-4); new `dead_letter_streak` (whole number, default 0, ERR-2); a check that `target_url` starts with `https://` and has at most 2,048 characters; a check that `subscribed_events` holds at least one of `interview.scheduled`, `interview.completed` and `scorecard.submitted`, and nothing else;
  - `ats_api_keys`: new `ats_source` (required, lower case, BR-7); `scopes` loses its default and gets a check that it holds at least one of `candidates:write`, `interviews:write` and `jobs:read`, and nothing else (BR-9);
  - new table `ats_idempotency_keys` (`id`, `tenant_id`, `api_key_id`, `idempotency_key`, `request_hash`, `status` = `in_progress` or `completed`, `response_status`, `response_body`, `created_at`), unique on `(api_key_id, idempotency_key)`, with tenant isolation (BR-8);
  - new function `ats_resolve_api_key(key_hash)`: for a key that isn't revoked, it returns the key's id, tenant id, name, scopes and `ats_source`, and its organization's status, and sets `last_used_at` when that is more than 60 s old. It is the only thing the separate lookup role of E1 BR-4 may run on `ats_api_keys` (NFR-6);
  - new function `ats_daily_cleanup()`, run once a day by the same separate role: it empties old delivery bodies (BR-12), deletes idempotency records older than 24 hours (BR-8), and deletes previous secrets past `signing_secret_prev_expires_at` (BR-4).
- Every other query runs inside `withTenant()`, with the tenant from the key in the API, and from the event or the delivery's message in the worker.
- Webhook secrets are encrypted with KMS, with the tenant id and the webhook id as encryption context.
- Internal routes. They are not on the public API and are authorised by IAM. Each call carries `tenantId`, `actor = { type: "ats_api_key", id, name }` and `source = "ats_api"`, and runs the same checks as the public route apart from the user's role:
  - `candidates-pipeline-service` (S3, Suhas): `POST /internal/candidates` (candidate fields and an optional `jobId`; saves the candidate and its application in one transaction, under S3 BR-4, BR-6 and ERR-3), `POST /internal/applications`, `GET /internal/candidates/:id` (email, `ats_source`, `external_ats_ref`), `GET /internal/applications/:id` and `GET /internal/applications?candidateId=&jobId=`;
  - `interviews-room-service` (S8, Praneeth): `POST /internal/interviews`, with the same body and rules as `POST /interviews`, plus `interviewerEmail`;
  - audit rows written by these calls have an empty `actor_user_id`, the key's name as `actor_name`, `actor_role = "ats_api_key"` and `source = "ats_api"`. Applications get `source = "ats_api"`.
- Deliveries start only from `interview.scheduled`, `interview.completed` and `scorecard.submitted` published from the outbox, and from S10's own `ats.delivery_queued`. No module calls the worker directly or writes `ats.webhook_requested`.
- Webhook bodies (BR-11). Every body is `{ id, type, occurredAt, data }`, where `id` is the outbox event's id and `occurredAt` the time the event was written, in ISO 8601 UTC. `data` holds exactly these keys:
  - `interview.scheduled`: `interviewId`, `interviewVersion`, `applicationId`, `candidateId`, `externalAtsRef`, `jobId`, `roundId`, `status`, `startAt`, `endAt`;
  - `interview.completed`: `interviewId`, `interviewVersion`, `applicationId`, `candidateId`, `externalAtsRef`, `jobId`, `roundId`, `status`, `endedAt`;
  - `scorecard.submitted`: `scorecardId`, `interviewId`, `applicationId`, `candidateId`, `externalAtsRef`, `jobId`, `overallScore`, `recommendation` (`advance`, `hold` or `decline`);
  - `webhook.test`: `webhookId`.
- New error codes, to be added to `error-codes.json` with Akhil, who owns the file. The numbers are proposals:
  - `INC_SYS_004` (429, retryable): "Too many requests. Retry after the seconds in Retry-After."
  - `INC_SYS_005` (409, retryable): "A request with this Idempotency-Key is still running. Retry shortly."
  - `INC_SYS_006` (422): "This Idempotency-Key was already used with a different request."
  - `INC_SYS_007` (503, retryable): "The request didn't finish in time. Retry with the same Idempotency-Key."
  - `INC_ATS_001` (404): "ATS key, webhook or delivery not found."
  - `INC_ATS_002` (409): "This company already has 5 webhooks."
  - `INC_ATS_003` (409): "This delivery can't be resent."
- `INC_ATS_*` is a new range for S10. The owner table in `docs/team.md` lists Suhas's codes as `INC_JOB_*` and `INC_CAND_*`, so the range is to be added there too.
- Existing codes used: `INC_AUTH_001` (401), `INC_AUTH_002` (403), `INC_TENANT_002` (403), `INC_SYS_001` (400), `INC_COMMS_004` (logged on a dead letter), S3's `INC_CAND_001`, `INC_CAND_002`, `INC_CAND_004`, `INC_CAND_005` and `INC_CAND_008`, `INC_JOB_001`, and S8's `INC_SCHED_001`, `INC_SCHED_002` and `INC_SCHED_003`.
- Dependencies on teammates, each to be confirmed with them. S10 writes only its own tables.
  - Akhil (S5, S6, shared contracts): the seven new error codes; the new events `ats.delivery_queued` and `ats.webhook_failed`; removing `ats.webhook_requested` from `events.json`; `notification-service` turning `ats.webhook_failed` into an in-app alert for the company's org admins; and the outbox carrying each event's `traceparent`, as a column or a payload field (S5 NFR-3 needs the same).
  - Praneeth (S8): the internal route `POST /internal/interviews`, with S8's rules unchanged (S8 BR-1, BR-2, BR-3, EC-1, ERR-1 and ERR-2), resolving `interviewerEmail` to an interviewer of the company; `interview.scheduled` and `interview.completed` carrying the interview's id, version, application, candidate, job and round ids, status and times, and `scorecard.submitted` carrying the scorecard and interview ids, `overall_score` and `recommendation`, so S10 never reads his tables; agreeing that only `open` jobs take bookings (S3 BR-6); and removing the post-interview pipeline's ATS webhook step (`docs/technical-design.md:67`), so results reach customers only through S10.
  - S3 (Suhas's own spec): the `candidates-pipeline-service` internal routes above, with S3's rules unchanged.
  - Deekshitha (S1): `dpdp.erasure_requested`, which S10 reads (BR-12).

## 5. Business rules
- **BR-1**: Each attempt is a `POST` with `Content-Type: application/json` and three headers: `X-Innoclique-Event-Id` (the event's id, BR-5), `X-Innoclique-Timestamp` (Unix seconds when the attempt is sent) and `X-Innoclique-Signature: v1=<hex>`. `<hex>` is the lowercase hex HMAC-SHA256 of `<timestamp>.<raw body bytes>`, keyed with the UTF-8 bytes of the whole secret, `whsec_` included. Each retry is signed again with a new timestamp. While two secrets are valid (BR-4), the header is `v1=<new>,v1=<old>`. A delivery is attempted at most 4 times (BR-6) before it is `dead_letter`. The ATS tab tells receivers to reject a timestamp more than 300 s from their clock, to compare signatures in constant time, to ignore an event id they have already seen, and to ignore an event older than one they already hold — ACs: AC-2, AC-3, AC-10
- **BR-2**: A key is `inc_live_` followed by 32 random bytes written as 43 base62 characters. The database keeps only its SHA-256 hash and, in `key_prefix`, its first 12 characters. The full key appears only in the `POST /ats/api-keys` answer. The list shows each key's name, prefix, scopes, `ats_source`, who created it and when, when it was last used, and when it was revoked. `DELETE` sets `revoked_at` and keeps the row. Key lookups are not cached, so the first call after a revoke fails — ACs: AC-5
- **BR-3**: A webhook address must be an absolute `https://` URL on port 443, of at most 2,048 characters, with a hostname rather than an IP address (parsed as browsers do, so `0x7f000001` counts as an IP address), and with no user name or password. On save, the API resolves the hostname and refuses the address if any resulting address is loopback, private (10/8, 172.16/12, 192.168/16), link-local (169.254/16, which holds the metadata address), carrier-grade NAT (100.64/10), multicast, unspecified, IPv6 loopback, IPv6 link-local, unique-local (fc00::/7), or an IPv4-mapped form of these. A refused address returns HTTP 400 `INC_SYS_001` naming `targetUrl` and saves nothing. Before every attempt, the worker resolves the hostname again with the same rules and connects only to the address it checked, with no second lookup. An address refused at delivery is a failed attempt, and no request is sent. Redirects are not followed. Each attempt has 10 s in total. `response_excerpt` keeps at most the first 512 bytes of the answer. "Send test event" works for an active or paused webhook: it saves a `webhook.test` delivery with a new event id and returns HTTP 202 with the delivery's id, and the worker sends it once, with the same checks and no retry. The API never calls a webhook address itself — ACs: AC-6
- **BR-4**: The platform makes each webhook's secret: `whsec_` followed by 32 random bytes in base64url (43 characters). It is returned once, in the answer that creates the webhook or rotates its secret, and never again. `GET /ats/webhooks` shows only its last 4 characters. `POST /ats/webhooks/:id/rotate-secret` makes a new secret and keeps the old one for 24 hours, during which each attempt carries both signatures (BR-1). After 24 hours the old secret is no longer used, and the daily clean-up deletes it — ACs: AC-10
- **BR-5**: Each delivery is keyed by the outbox event's id. A second copy of an event for the same webhook creates no row and sends nothing. Every attempt for an event sends the same `X-Innoclique-Event-Id` and the same body — ACs: AC-2
- **BR-6**: An attempt succeeds on a 2xx answer within 10 s. Anything else fails: no answer in 10 s, a connection error, a refused address (BR-3), or a 3xx, 4xx or 5xx answer. After failed attempts 1, 2 and 3, the next attempt is due 1, 5 and 30 minutes later, each ±10%, as stored in `next_retry_at`, and the delivery is `retrying` meanwhile. After the 4th failure it is `dead_letter`. `attempt_count` is the number of attempts started: 0 on insert, and 1 more in the transaction that claims an attempt, before the request is sent. The worker counts attempts from this row only, never from the queue's receive count or `background_jobs` — ACs: AC-3
- **BR-7**: `ats_source` is the source name the admin gives when creating a key (1 to 64 letters, digits, `-` or `_`), saved in lower case. Every candidate added with that key gets this `ats_source` and the request's `externalRef`. The ATS can't send its own source — ACs: AC-1, AC-9
- **BR-8**: Both `/ats/v1` POSTs need an `Idempotency-Key` header of 1 to 128 visible ASCII characters; without one the API returns HTTP 400 `INC_SYS_001`. A key belongs to one API key and lasts 24 hours from its first use. A repeat with the same key and the same body (compared by the SHA-256 of the raw body) returns the first answer's status and body, with `Idempotent-Replayed: true`. While the first call is still running, a repeat returns HTTP 409 `INC_SYS_005`. The same key with a different body returns HTTP 422 `INC_SYS_006`. Only answers from 200 to 499 are stored; after a 5xx answer, a retry runs the request again. A record left `in_progress` for more than 30 s counts as abandoned, and a retry runs the request again. Key checks, scope checks, rate limits and these `Idempotency-Key` checks come first, and their answers are never stored. A booking passes `ats:<API key id>:<Idempotency-Key>` to S8 as its `Idempotency-Key` — ACs: AC-12, AC-13
- **BR-9**: Scopes are `candidates:write` (`POST /ats/v1/candidates`), `interviews:write` (`POST /ats/v1/interviews/schedule`) and `jobs:read` (`GET /ats/v1/jobs`). The admin chooses at least one when creating a key; none, or any other value, returns HTTP 400 `INC_SYS_001` naming `scopes`. A key without the scope a call needs gets HTTP 403 `INC_AUTH_002`, and nothing changes — ACs: AC-11
- **BR-10**: An ATS can't create or change jobs. Only `open` jobs take new applications and bookings, as S3 BR-6 sets out; for any other job the API returns HTTP 409 `INC_CAND_008` and saves nothing. A job of another company, or an unknown job, returns HTTP 404 `INC_JOB_001` — ACs: AC-14
- **BR-11**: Customers can subscribe only to `interview.scheduled`, `interview.completed` and `scorecard.submitted`; any other value returns HTTP 400 `INC_SYS_001` naming `events`. Bodies hold exactly the keys in section 4. `externalAtsRef` is the candidate's saved reference, or null when the candidate has none. A body never holds a name, email, phone, resume, transcript, whiteboard text, scorecard comments or AI reasoning. The worker builds it from the event and the candidate's reference (`GET /internal/candidates/:id`), never from another owner's tables. Deliveries can arrive out of order; `occurredAt` and `interviewVersion` let the receiver keep the latest — ACs: AC-15
- **BR-12**: A delivery's `payload_json` becomes an empty object 30 days after the delivery was created, unless it is `pending` or `retrying`. When S10 receives `dpdp.erasure_requested` for a candidate, it sets that candidate's `pending` and `retrying` deliveries to `cancelled`, so no further attempt is made, empties `payload_json` in every delivery whose body names the candidate, and writes one audit row — ACs: AC-16

## 6. Requirements
- **REQ-1**: Accept candidates from an external system under the key's company, with an application when a `jobId` is given, through S3's internal routes (section 4) — ACs: AC-1, AC-9
- **REQ-2**: Deliver signed webhooks for the events each webhook subscribes to — ACs: AC-2, AC-3, AC-15
- **REQ-3**: Let an org admin manage keys and webhooks: create, list and revoke keys; create, list, change, pause (`isActive: false`), resume and delete webhooks; rotate a secret; and send a test event. Deleting sets `deleted_at`, keeps the delivery history, and removes the webhook from the list. Pausing or deleting a webhook stops deliveries of new events and sets its `pending` and `retrying` deliveries to `cancelled`. Resuming sends no old event. A company has at most 5 webhooks that aren't deleted; a 6th returns HTTP 409 `INC_ATS_002`. A changed address is checked again under BR-3 — ACs: AC-5, AC-8, AC-10
- **REQ-4**: Book an interview from an external system through S8's internal route. The body names the application by `applicationId`, or by the `candidateId` and `jobId` of an existing application; both forms, or neither, return HTTP 400 `INC_SYS_001`. It also gives `roundId` (one of the job's rounds, otherwise HTTP 400 `INC_SYS_001`), `interviewerEmail`, and `startAt` and `endAt` in ISO 8601 with an offset. The format is the round's `interview_mode`. S8's rules apply unchanged (ERR-4) — ACs: AC-13
- **REQ-5**: `GET /ats/v1/jobs` lists the company's `open` jobs, newest first, then by id, each with `id`, `title`, `department`, `location`, `workMode`, `employmentType` and its rounds (`id`, `order`, `title`, `format`, `durationMinutes`). `limit` defaults to 50 and may be at most 200; anything else returns HTTP 400 `INC_SYS_001`. A `cursor` continues from the previous page — ACs: AC-14
- **REQ-6**: `GET /ats/webhooks/:id/deliveries` lists a webhook's deliveries, newest first, then by id, with `id`, `eventId`, `eventType`, `status`, `attemptCount`, `httpStatus`, `nextRetryAt`, `responseExcerpt` and `createdAt`, filtered by `status` when given, and paged as in REQ-5. `POST /ats/webhook-deliveries/:id/redeliver` puts a `dead_letter` delivery that still has its body, of an active webhook, back to `pending` with `attempt_count = 0`, so it gets up to 4 new attempts with the same event id and body, and returns HTTP 202. Any other delivery, including a `webhook.test` one, returns HTTP 409 `INC_ATS_003` and changes nothing — ACs: AC-17

## 7. Edge cases
- **EC-1**: `POST /ats/v1/candidates` matches as S3 BR-4 does, with the key's `ats_source`, and never changes a saved candidate. (a) No candidate matches: S10 creates one and returns HTTP 201. (b) Two or more candidates match, or `externalRef` is the saved reference of a candidate whose saved email differs from the request's: HTTP 409 `INC_CAND_001` with `error.existingCandidateIds` (S3 ERR-1), and nothing is saved. (c) Otherwise exactly one candidate matches: S10 returns HTTP 200 with that candidate's id, so a candidate added by hand keeps no ATS reference. With a `jobId`, (a) and (c) also give the candidate an application to that job, or return the existing application's id (S3 ERR-3 is not an error here) — ACs: AC-1, AC-9
- **EC-2**: Two calls for the same new person at the same moment, with different `Idempotency-Key`s, save one candidate. One returns HTTP 201 and the other HTTP 200 with the same `candidateId` — ACs: AC-9

## 8. Error handling
- **ERR-1**: The ATS sends its key as `Authorization: Bearer <key>`. The `/ats/v1` routes have no gateway authorizer. `ats-billing-service` checks the key with `ats_resolve_api_key`, and returns HTTP 401 `INC_AUTH_001` in the standard error envelope (E1 ERR-1) for a missing, malformed, unknown or revoked key. No log line holds a key — ACs: AC-4, AC-5
- **ERR-2**: When a delivery becomes `dead_letter`, the worker logs `INC_COMMS_004` with the delivery id and writes `ats.webhook_failed` to the outbox, from which the company's org admins get an in-app alert (Akhil's `notification-service`). Each dead letter adds 1 to the webhook's `dead_letter_streak`, and a delivered attempt sets it to 0. At 20, the webhook becomes inactive (`is_active = false`) and that event has `disabled = true`. Turning it back on sets the streak to 0 and resends nothing. A `webhook.test` delivery never changes the streak or raises an alert — ACs: AC-3, AC-17
- **ERR-3**: A key whose organization isn't `active` returns HTTP 403 `INC_TENANT_002` and changes nothing — ACs: AC-4
- **ERR-4**: Booking errors from S3 and S8 are passed through unchanged: HTTP 409 `INC_SCHED_001` or `INC_SCHED_002` for an overlap, HTTP 400 `INC_SCHED_003` for a missing end or an end at or before the start, HTTP 400 `INC_SYS_001` for an AI format while `ai_interviews` is off, HTTP 404 `INC_CAND_002` for an unknown application or one of another company, and HTTP 410 `INC_CAND_004` for an erased candidate. An `interviewerEmail` that isn't an interviewer of the company returns HTTP 400 `INC_SYS_001` naming `interviewerEmail` — ACs: AC-13
- **ERR-5**: S10 gives each internal call at most 10 s and answers every `/ats/v1` call within 25 s. When the time runs out, it returns HTTP 503 `INC_SYS_007` and stores no answer for the `Idempotency-Key`, so a retry runs the request again (BR-8) — ACs: AC-12

## 9. Non-functional requirements
- **NFR-1** (security): Store only SHA-256 hashes of API keys. Store webhook secrets only KMS-encrypted (`signing_secret_enc`, `signing_secret_prev_enc`), with the tenant id and the webhook id as encryption context — ACs: AC-5, AC-10
- **NFR-2** (observability): The worker's delivery span continues the trace in the event's `traceparent`, which the outbox carries (section 4, with Akhil). Requests to customers don't carry our `traceparent` — ACs: AC-2
- **NFR-3** (security): Each key may make 10 requests per second, with bursts of 20, and each company 20 per second, with bursts of 40, across all its keys. Above that the API returns HTTP 429 `INC_SYS_004` with `Retry-After` in whole seconds, and changes nothing — ACs: AC-18
- **NFR-4** (audit): Each of these writes one `entity_audit_logs` row in the same transaction, with `entity_type` `ats_api_key` or `ats_webhook`, the acting admin, and the key's prefix or the old and new address, and never a key or secret: creating or revoking a key; creating, changing, pausing, resuming or deleting a webhook; rotating its secret; sending a test event; and resending a delivery — ACs: AC-5, AC-8, AC-10, AC-17
- **NFR-5** (security): `ats_webhook_deliveries` has the same tenant isolation as `candidates`, and each delivery belongs to its webhook's company (section 4) — ACs: AC-7
- **NFR-6** (security): The key lookup runs before the company is known, so it uses only `ats_resolve_api_key`, under the separate role of E1 BR-4. The services' role sees no `ats_api_keys` row when no tenant is set. Everything else runs inside `withTenant()` — ACs: AC-1, AC-4
- **NFR-7** (security): Only org admins use the key and webhook routes; anyone else gets HTTP 403 `INC_AUTH_002`. A key, webhook or delivery of another company, or a deleted webhook or its deliveries, returns HTTP 404 `INC_ATS_001` and changes nothing — ACs: AC-5, AC-7, AC-8

## 10. Acceptance criteria

### AC-1: Candidate created under the key's tenant
- Covers: E1.AC-5, REQ-1, BR-7, EC-1, NFR-6
- Given Tenant A has open job J1 and an active key K named "Greenhouse prod", with `ats_source = greenhouse` and scope `candidates:write`, and Tenant B has no keys
- When the services' database role, with no tenant set, reads `ats_api_keys`; then the ATS calls `POST /ats/v1/candidates` with K and `{ externalRef: "GH-1", fullName: "Maya Rao", email: "maya@example.in", jobId: J1 }`; then again with a new `Idempotency-Key` and the same body; then with `externalRef: "GH-1"` and `email: "other@example.in"`
- Then the read returns no rows; the first call returns HTTP 201 with `candidateId` and `applicationId`, the candidate exists in Tenant A only, with `ats_source = greenhouse` and `external_ats_ref = GH-1`, the application has `source = ats_api`, and the audit rows for both have no `actor_user_id`, `actor_name = "Greenhouse prod"`, `actor_role = "ats_api_key"` and `source = "ats_api"`; the second returns HTTP 200 with the same two ids and saves nothing new; and the third returns HTTP 409 `INC_CAND_001` with `error.existingCandidateIds` = [Maya's id] and saves nothing
- Test level: integration

### AC-2: Signed delivery
- Covers: E1.AC-5, REQ-2, BR-1, BR-5, NFR-2
- Given Tenant A has an active webhook W for `interview.completed` with secret S, and interview I1 was completed by a request with trace id T, whose `interview.completed` event E the outbox relay publishes twice
- When the worker handles both copies
- Then the endpoint receives exactly one `POST`, and `ats_webhook_deliveries` holds one row for W and E; the request has `Content-Type: application/json`, `X-Innoclique-Event-Id` equal to E's id, an `X-Innoclique-Timestamp` within 5 s of the time it was sent, and `X-Innoclique-Signature: v1=<hex>`, where `<hex>` is the HMAC-SHA256 with S of `<timestamp>.<body>`; the request has no `traceparent` header; the worker's delivery span has trace id T; and the signing function, given secret `whsec_test`, timestamp `1765432100` and body `{"id":"evt_1"}`, returns `v1=a54faa5cf53be609c3e331313a20c4f4e104fadf91ef7a51b240a72ca1b92b09`
- Test level: contract

### AC-3: Retries end in a dead letter
- Covers: REQ-2, BR-1, BR-6, ERR-2
- Given a test clock with the waits of BR-6 scaled from minutes to seconds, and webhooks W1 to W5 whose endpoints answer HTTP 500, HTTP 302, HTTP 410, only after 11 s, and HTTP 204
- When an event is delivered to each; and, in a second run against W1, the worker is stopped after sending attempt 2 and before saving its result
- Then W1 to W4 each receive exactly 4 requests, each started 1, 5 and 30 s (±10%) after the previous one failed, and each delivery ends `dead_letter` with `attempt_count = 4`, with `INC_COMMS_004` logged once with its delivery id and one `ats.webhook_failed` event with `disabled = false`; W5 receives one request and its delivery is `delivered` with `attempt_count = 1`; and in the second run W1's endpoint receives 4 requests in total and the delivery ends `dead_letter` with `attempt_count = 4`
- Test level: integration

### AC-4: Invalid keys
- Covers: ERR-1, ERR-3, NFR-6
- Given a revoked key, an unknown key, a valid key of Tenant A, and keys of organizations in `suspended`, `offboarding` and `archived` status
- When `POST /ats/v1/candidates` is called with each key as `Authorization: Bearer <key>`, with no `Authorization` header, and with Tenant A's key sent as `Authorization: Basic <key>`
- Then the revoked, unknown, missing and Basic cases each return HTTP 401 `INC_AUTH_001` in the standard error envelope (`error.code`, `httpStatus`, `retryable`, `traceId`, `requestId`); the three other organizations' keys each return HTTP 403 `INC_TENANT_002`; no candidate is created; and no log line holds any of the keys
- Test level: integration

### AC-5: Managing keys
- Covers: REQ-3, BR-2, ERR-1, NFR-1, NFR-4, NFR-7
- Given an org admin and a recruiter of Tenant A, and an open job
- When the admin creates key K with name "Greenhouse prod", `atsSource: "Greenhouse"` and scopes `candidates:write` and `jobs:read`; lists keys; the ATS calls `GET /ats/v1/jobs` with K; the admin revokes K; the ATS calls `GET /ats/v1/jobs` with K once more; and the recruiter tries to create a key
- Then the create returns HTTP 201 with a key matching `^inc_live_[0-9A-Za-z]{43}$`; `ats_api_keys` holds the key's SHA-256 hash, its first 12 characters as `key_prefix` and `ats_source = greenhouse`, and no column holds the full key; the list shows name, prefix, scopes, source, creator, created time, last used time and revoked time, and neither the key nor its hash; the call before the revoke returns HTTP 200; the revoke returns HTTP 204 and keeps the row with `revoked_at` set; the first call after it returns HTTP 401 `INC_AUTH_001`; the create and the revoke each write one audit row with `entity_type = ats_api_key`, holding the prefix and not the key; and the recruiter gets HTTP 403 `INC_AUTH_002`
- Test level: integration

### AC-6: Webhook addresses that are refused
- Covers: BR-3
- Given a stub DNS resolver where `ok.example` resolves to 203.0.113.10; `inner.example` to 127.0.0.1; `rebind.example` to 203.0.113.11 when saved and to 10.0.0.5 at delivery; and `redir.example` to 203.0.113.12, which answers HTTP 302 to `https://10.0.0.5/`
- When an org admin saves each of `http://ok.example/hook`, `https://ok.example:8443/hook`, `https://169.254.169.254/latest/meta-data/`, `https://10.0.0.5/`, `https://[::1]/`, `https://0x7f000001/`, `https://user:pw@ok.example/`, `https://inner.example/`, `not a url` and a 2,049-character address; saves `https://rebind.example/` and `https://redir.example/`, and an event is delivered to each; and sends a test event to a webhook at `https://ok.example/hook` whose endpoint answers with 10 KB
- Then each of the first ten returns HTTP 400 `INC_SYS_001` naming `targetUrl` and saves nothing; the last two are saved with HTTP 201, no connection is made to 10.0.0.5, and each of their deliveries ends `dead_letter` after 4 failed attempts; and the test returns HTTP 202 with a delivery id, the API process opens no connection to `ok.example`, the worker sends one `webhook.test` request, and that delivery's `response_excerpt` holds at most 512 bytes
- Test level: integration

### AC-7: Deliveries stay within a company
- Covers: E1.AC-1, NFR-5, NFR-7
- Given Tenant B has webhook WB with 2 deliveries, and Tenant A has webhook WA
- When the services' database role, with Tenant A set, reads `ats_webhook_deliveries`, inserts a delivery with Tenant B's id for WB, inserts one with Tenant A's id for WB, and sets every delivery's status to `delivered`; and an org admin of Tenant A calls `GET /ats/webhooks/:id/deliveries` with WB's id
- Then the read returns none of Tenant B's rows; both inserts fail and save nothing; Tenant B's deliveries keep their status; and the request returns HTTP 404 `INC_ATS_001`
- Test level: integration

### AC-8: Managing webhooks
- Covers: REQ-3, NFR-4, NFR-7
- Given Tenant A has 4 webhooks, including W1 and W2, which subscribe to `interview.completed`, and W1 has a `retrying` delivery; and Tenant B has an org admin
- When Tenant A's org admin creates a 5th and a 6th webhook; changes W1's address with `PATCH` to `https://hooks.example/new`, then to `https://10.0.0.5/`; pauses W1; an `interview.completed` event occurs; resumes W1; deletes W2; another `interview.completed` event occurs; and Tenant B's admin calls `DELETE /ats/api-keys/:id`, `PATCH /ats/webhooks/:id`, `POST /ats/webhooks/:id/test` and `GET /ats/webhooks/:id/deliveries` with Tenant A's ids
- Then the 5th returns HTTP 201 and the 6th HTTP 409 `INC_ATS_002`; the first change returns HTTP 200 and the second HTTP 400 `INC_SYS_001`; pausing sets W1's `retrying` delivery to `cancelled`, and the first event creates a delivery for W2 and none for W1; resuming sends nothing old; the delete returns HTTP 204, and W2 gets `deleted_at`, keeps its delivery rows and leaves the list; the second event creates a delivery for W1 and none for W2; the change, pause, resume and delete each write one audit row with `entity_type = ats_webhook`, the change holding the old and new address and no secret; and each of Tenant B's four calls returns HTTP 404 `INC_ATS_001` and changes nothing
- Test level: integration

### AC-9: Matching an ATS candidate
- Covers: REQ-1, BR-7, EC-1, EC-2
- Given Tenant A with open jobs J1 and J2; key K with `ats_source = greenhouse`; Maya (`maya@example.in`, no ATS reference), added by a recruiter, with application A1 to J1; and Ravi (`ravi@example.in`, `+919812345678`)
- When the ATS calls `POST /ats/v1/candidates` with K, each time with a new `Idempotency-Key`, for (a) Maya's email, `externalRef: "GH-100"` and J2; (b) Maya's email, `GH-100` and J1; (c) Maya's email, Ravi's phone and `GH-300`; (d) `fresh@example.in` with `GH-400`, twice at the same moment; (e) no `externalRef`, and a 129-character `externalRef`; and (f) a body with `atsSource: "lever"`
- Then (a) returns HTTP 200 with Maya's id and a new application to J2 with `source = ats_api`; (b) returns HTTP 200 with Maya's id and A1's id; (c) returns HTTP 409 `INC_CAND_001` with `error.existingCandidateIds` holding Maya's and Ravi's ids; of the pair in (d) one returns HTTP 201 and the other HTTP 200 with the same `candidateId`, and one candidate exists with `ats_source = greenhouse` and `external_ats_ref = GH-400`; (e) and (f) each return HTTP 400 `INC_SYS_001` naming the field; and Maya's and Ravi's saved details are unchanged, so Maya still has no ATS reference
- Test level: integration

### AC-10: Webhook secret shown once and rotated
- Covers: REQ-3, BR-1, BR-4, NFR-1, NFR-4
- Given an org admin of Tenant A and a test clock
- When the admin creates webhook W at 09:00; lists webhooks; rotates W's secret at 10:00; an event is delivered to W at 11:00; and at 10:01 the next day another event is delivered and the daily clean-up runs
- Then the create returns HTTP 201 with a secret S1 matching `^whsec_[A-Za-z0-9_-]{43}$`; the list shows only S1's last 4 characters; the rotate returns HTTP 200 with a new secret S2; the 11:00 request carries `X-Innoclique-Signature: v1=<a>,v1=<b>`, where `<a>` checks out with S2 and `<b>` with S1; the next day's request carries only one `v1=` value, which checks out with S2; after the clean-up `signing_secret_prev_enc` is empty; no column holds S1 or S2 in plain text, and `signing_secret_enc` decrypts only with W's tenant id and id as encryption context; and the create and the rotate each write one audit row without a secret
- Test level: integration

### AC-11: Key scopes
- Covers: BR-9
- Given Tenant A's keys C (only `candidates:write`), I (only `interviews:write`) and R (only `jobs:read`), an open job with an application, and an org admin
- When the admin creates a key with no scopes, and one with `reports:read`; C books an interview and lists jobs; I adds a candidate; and R adds a candidate and books an interview
- Then both creates return HTTP 400 `INC_SYS_001` naming `scopes`; each of the five calls returns HTTP 403 `INC_AUTH_002` and creates no candidate, application or interview; and the database refuses an `ats_api_keys` row with an empty scope list or with `reports:read`
- Test level: integration

### AC-12: Retries by the ATS
- Covers: BR-8, ERR-5
- Given Tenant A's key K and open job J1
- When the ATS calls `POST /ats/v1/candidates`, each body with `jobId` J1 and its own email, with (a) `Idempotency-Key: k-1`, twice in a row with the same body; (b) `k-1` with a different body; (c) `k-2`, twice 100 ms apart, while the candidates route takes 2 s; (d) `k-3`, while the candidates route takes 30 s on its first call only, then `k-3` again 40 s later; (e) no `Idempotency-Key`; and (f) `k-1` with its first body, 24 hours and 1 minute after its first use
- Then (a) both return HTTP 201 with identical bodies, the second with `Idempotent-Replayed: true`, and one candidate exists; (b) returns HTTP 422 `INC_SYS_006`; (c) the first returns HTTP 201 and the second HTTP 409 `INC_SYS_005` with `retryable = true`; (d) the first returns HTTP 503 `INC_SYS_007` within 25 s, and the retry returns HTTP 200 with the `candidateId` and `applicationId` that the first call saved, with one candidate and one application for that body; (e) returns HTTP 400 `INC_SYS_001` naming `Idempotency-Key`; and (f) runs again and returns HTTP 200 without `Idempotent-Replayed`
- Test level: integration

### AC-13: Booking an interview
- Covers: REQ-4, BR-8, ERR-4
- Given Tenant A with `ai_interviews` off; open job J1 with Human 1:1 round R1, and an `ai_voice` round R2 loaded as test data; interviewer Avery with a scheduled interview 11:00–12:00 IST; applications A1 (candidate C1) and A2 (candidate C2) to J1; key K with `interviews:write`; and Tenant B's application A9
- When the ATS books with K (a) A1, R1, Avery, 14:00–15:00 IST; (b) A1, R1, Avery, 11:30–12:30 IST; (c) A1 with no `endAt`; (d) `candidateId` C2 and `jobId` J1, R1, Avery, 16:00–17:00 IST; (e) A1 with R2; (f) A9; (g) A1 with the `interviewerEmail` of no one in Tenant A; and (h) the request of (a) again with the same `Idempotency-Key`
- Then (a) returns HTTP 201 with `interviewId` and `status = scheduled`, S8 receives `Idempotency-Key` = `ats:<K's id>:<the key>`, and the interview's audit row has `actor_role = "ats_api_key"` and `source = "ats_api"`; (b) returns HTTP 409 `INC_SCHED_001`; (c) HTTP 400 `INC_SCHED_003`; (d) HTTP 201 for A2; (e) HTTP 400 `INC_SYS_001`; (f) HTTP 404 `INC_CAND_002`; (g) HTTP 400 `INC_SYS_001` naming `interviewerEmail`; (h) HTTP 201 with the `interviewId` of (a); and exactly two new interviews exist
- Test level: integration

### AC-14: Open jobs only, read only
- Covers: REQ-5, BR-10
- Given Tenant A with 121 `open` jobs, each with two rounds, and one job in each of `draft`, `paused`, `filled` and `closed`; the paused, filled and closed jobs each have an application of candidate C1 and a Human 1:1 round; Tenant B has open jobs; and key K has all three scopes
- When the ATS pages through `GET /ats/v1/jobs` without `limit`; calls it with `limit=201`; adds `new@example.in` with each of the four other jobs' ids, then with a Tenant B job's id; and books an interview on each of C1's three applications
- Then the pages hold 50, 50 and 21 jobs, newest first, then by id, with each of the 121 open jobs once and its two rounds (`id`, `order`, `title`, `format`, `durationMinutes`), and none of Tenant A's other jobs or Tenant B's; `limit=201` returns HTTP 400 `INC_SYS_001`; each of the four adds returns HTTP 409 `INC_CAND_008`; the Tenant B job returns HTTP 404 `INC_JOB_001`; no candidate with `new@example.in` exists; and each booking returns HTTP 409 `INC_CAND_008` and creates no interview
- Test level: integration

### AC-15: Webhook bodies
- Covers: REQ-2, BR-11
- Given Tenant A's webhook W subscribed to all three events; candidate C1 with `external_ats_ref = GH-1` and candidate C2 with none; and interviews I1 of C1 and I2 of C2
- When I1 is scheduled and completed and its scorecard is submitted, I2 is scheduled, and an org admin tries to subscribe W to `queue.task_claimed`
- Then each of the four bodies has exactly the keys `id`, `type`, `occurredAt` and `data`, with `id` equal to the event's id; each `data` has exactly the keys section 4 lists for its type, with `externalAtsRef = "GH-1"` for I1's events and `null` for I2's, and `interviewVersion` equal to the interview's version when the event was written; no body contains C1's or C2's name, email or phone, or the scorecard's `strengths`; and the subscription returns HTTP 400 `INC_SYS_001` naming `events`
- Test level: contract

### AC-16: Delivery bodies are not kept
- Covers: BR-12
- Given Tenant A's webhook W with a `delivered` delivery created 31 days ago, a `dead_letter` delivery created 29 days ago, and a `retrying` delivery about candidate C2
- When the daily clean-up runs, and S10 receives `dpdp.erasure_requested` for C2
- Then the 31-day-old delivery's `payload_json` is `{}` and the 29-day-old one keeps its body; C2's delivery becomes `cancelled` with `payload_json` = `{}`, and no further request is sent for it; and one audit row is written for the erasure
- Test level: integration

### AC-17: Dead letters, alerts and resending
- Covers: REQ-6, ERR-2, NFR-4
- Given Tenant A's active webhook W with `dead_letter_streak = 0`, and an endpoint that fails every request
- When an event's delivery D1 becomes `dead_letter`; the admin calls `GET /ats/webhooks/:id/deliveries?status=dead_letter` for W, and again with `limit=201`; the endpoint is fixed and the admin resends D1; the admin resends D1 again, and resends a `webhook.test` delivery; the endpoint fails again and 20 more deliveries become `dead_letter` in a row; and the admin turns W back on
- Then D1 writes one `ats.webhook_failed` event with W's id, D1's id, the event type and `disabled = false`; the list returns D1 with its status, attempt count, HTTP status and event id, and `limit=201` returns HTTP 400 `INC_SYS_001`; the first resend returns HTTP 202, D1 becomes `delivered` with the same `X-Innoclique-Event-Id` and body, the streak returns to 0, and one audit row is written; the second resend and the test resend each return HTTP 409 `INC_ATS_003`; after the 20th dead letter W has `is_active = false` and that event has `disabled = true`; and turning W on resends none of the 20 deliveries and sets the streak to 0
- Test level: integration

### AC-18: Rate limits
- Covers: NFR-3
- Given Tenant A's keys K1, K2 and K3 and Tenant B's key KB, each with `jobs:read` and unused for 10 s
- When K1 sends 30 `GET /ats/v1/jobs` requests within 100 ms while KB sends 5; then, 10 s later, K1, K2 and K3 each send 20 within 100 ms
- Then of K1's 30, at most 21 return HTTP 200 and the rest return HTTP 429 `INC_SYS_004` with a whole-number `Retry-After` of at least 1; all 5 of KB's return HTTP 200; and of the 60 requests in the second round, at most 42 return HTTP 200 and the rest return HTTP 429 `INC_SYS_004`
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: split out of S5. Fixed the retry count at 4 attempts in total, and added key management.
- 2026-12-11: revised after critique F-1 to F-24 (F-24, the SOW items, stays open for the lead and the client). Webhook addresses checked on save and before every attempt, with no redirects, a 10 s limit, and test events sent by the worker with HTTP 202 (BR-3, AC-6). Tenant isolation on `ats_webhook_deliveries`, each delivery tied to its webhook's company (NFR-5, AC-7). Key lookup only through `ats_resolve_api_key`, and keys of organizations that aren't active refused (NFR-6, ERR-3, AC-1, AC-4). Signature with a timestamp, and a fixed test vector (BR-1, AC-2). Secrets made by the platform, shown once and rotated with 24 hours of overlap (BR-4, AC-10). One delivery per event (BR-5, AC-2). Retry waits and attempt counting (BR-6, AC-3). Candidate request defined, source taken from the key, and a known candidate reused with HTTP 200 (BR-7, EC-1, EC-2, AC-1, AC-9). `Idempotency-Key` and time limits (BR-8, ERR-5, AC-12). Booking body, with S8's rules unchanged (REQ-4, ERR-4, AC-13). Internal routes and the audit actor (section 4). Key scopes (BR-9, AC-11). Changing, pausing and deleting webhooks, and other companies' ids (REQ-3, NFR-7, AC-8). Rate limits (NFR-3, AC-18). Bearer key checked by the service (ERR-1, AC-4). Key format and list (BR-2, AC-5). Audit of key and webhook changes (NFR-4). Dead-letter alerts, switching off a failing webhook, the delivery list and resending (ERR-2, REQ-6, AC-17). Out-of-order deliveries (BR-11). Trace context (NFR-2). Only outbox events start deliveries, and `ats.webhook_requested` is to be removed (section 4). Webhook bodies, retention and erasure (BR-11, BR-12, AC-15, AC-16). Answer to the old open question, by Suhas: an ATS can't create or change jobs and reads open jobs only (`GET /ats/v1/jobs`, REQ-5); only `open` jobs take candidates and bookings, as in S3 BR-6 (`INC_CAND_008`, BR-10, AC-14). New codes INC_SYS_004 to INC_SYS_007 and INC_ATS_001 to INC_ATS_003, to be agreed with Akhil. New columns, functions and table `ats_idempotency_keys` from Suhas's migration range 200–299. AC-1 to AC-5 rewritten; AC-6 to AC-18 added.
