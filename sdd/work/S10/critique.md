---
item: S10
spec: sdd/specs/S10-ats-rest-api-and-signed-webhooks.md
critiqued: 2026-12-11
---

# Spec critique — S10

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
> Severity: critical = would ship a wrong or unsafe system · high = likely defect or untestable AC ·
> medium = ambiguity a careful engineer would ask about · low = wording/clarity.
>
> "Tested" means run on 2026-12-11 against both migrations in a throwaway local PostgreSQL 18 (the
> `vector` column replaced by `real[]`, as pgvector isn't installed), connected as a non-owner role,
> the way the services will connect.

### F-1 [critical] Any org admin can make the webhook worker call internal addresses
- Category: missing_edge_case
- Where: REQ-2, REQ-3, section 3 (`POST /ats/webhooks`, `POST /ats/webhooks/:id/test`), BR-1
- Problem: The webhook address is free text, and the worker sends requests to it from inside the platform's network, where the Lambdas reach Aurora. An org admin of any company can register the metadata address, the Lambda runtime API on 127.0.0.1, the Aurora endpoint or a private service, then use "Send test event" to probe them. `response_excerpt` keeps what came back. A check made only when the address is saved is also bypassed by a hostname that later resolves to a private address (DNS rebinding) or by a public address that redirects to a private one.
- Evidence: tested. `ats_webhooks` accepted `http://169.254.169.254/latest/meta-data/`, `http://127.0.0.1:9001/2018-06-01/runtime/invocation/next` and `not a url` (001_initial_schema.sql:914 has no check). `response_excerpt` is at 001:932. infra/cdk/README.md:3 puts a VPC with Aurora in the network stack. The prototype shows a test result straight away ("Test webhook delivered (200 OK)", docs/prototype/innoclique-prototype.html:2459), but README.md:26 says ATS webhooks are never called synchronously. The spec has no rule on webhook addresses.
- Suggested fix: add BR-3: "A webhook address must be an absolute `https://` URL on port 443, at most 2,048 characters, with a hostname rather than an IP address, and with no user name or password. On save, and again before every attempt, the worker resolves the hostname. It refuses the call if any resulting address is loopback, private (10/8, 172.16/12, 192.168/16), link-local (169.254/16), carrier-grade NAT (100.64/10), multicast, unspecified, IPv6 loopback, link-local or unique-local (fc00::/7), or an IPv4-mapped form of these. It then connects to the address it checked, with no second lookup. Redirects are not followed, so a 3xx counts as a failed attempt. A refused address returns HTTP 400 `INC_SYS_001` on save. At delivery it counts as a failed attempt and no request is sent. `response_excerpt` keeps at most the first 512 bytes. 'Send test event' queues a `webhook.test` delivery through the same worker and the same checks, and returns HTTP 202 with the delivery id. The API never calls the address itself." Add AC-6. With a stub DNS resolver, saving `http://hook.example`, `https://169.254.169.254/`, `https://10.0.0.5/` and a hostname that resolves to 127.0.0.1 each returns 400. A hostname that resolves to a public address on save and to 10.0.0.5 at delivery, and a public address that answers 302 to a private one, are saved, but no request reaches a private address and each attempt fails.
- Status: resolved
- Resolution: BR-3 and AC-6 (Suhas's decision): https on port 443, a hostname not an IP literal, no user name or password, at most 2,048 characters; loopback, private, link-local (metadata), carrier-grade NAT, multicast and IPv6 local ranges refused on save (HTTP 400 `INC_SYS_001`) and checked again before every attempt, connecting only to the checked address; no redirects; 10 s per attempt; `response_excerpt` at most 512 bytes; "Send test event" goes through the worker and returns HTTP 202.
- Accepted by:

### F-2 [critical] Webhook deliveries, which hold candidates' data, are not isolated by company
- Category: missing_edge_case
- Where: section 4 (`ats_webhook_deliveries`), E1 BR-1
- Problem: `ats_webhook_deliveries` stores each event's payload (candidate details, scores) but has no row-level isolation. Any S10 query run with Tenant A set also reads and changes Tenant B's rows. A delivery row can also name a tenant that differs from its webhook's tenant.
- Evidence: tested as the non-owner role with Tenant A set. It read Tenant B's payload `{"candidate_email": "maya@b.example", "overall_score": 41}`, inserted a delivery under Tenant B against Tenant B's webhook, and set Tenant B's deliveries to `delivered`. `relrowsecurity` is false. The table is missing from the isolation list at 001_initial_schema.sql:1145-1154. Its foreign key is on `webhook_id` only (001:925).
- Suggested fix: add to section 4: "Database changes, from Suhas's migration range: tenant isolation on `ats_webhook_deliveries`, and `(webhook_id, tenant_id)` references `ats_webhooks (id, tenant_id)`, so a delivery always belongs to its webhook's company." Add to an AC: with Tenant A set, the connection sees none of Tenant B's deliveries and can't write one.
- Status: resolved
- Resolution: NFR-5 and AC-7 (Suhas's decision): tenant isolation on `ats_webhook_deliveries`, and `(webhook_id, tenant_id)` referencing `ats_webhooks (id, tenant_id)`, listed under database changes in section 4 (Suhas's range 200–299); another company's deliveries return HTTP 404 `INC_ATS_001` (NFR-7).
- Accepted by:

### F-3 [high] The key lookup finds no key unless it turns isolation off, and suspended companies keep access
- Category: conflict_with_current_behaviour
- Where: REQ-1, ERR-1, AC-1, AC-4, section 4; E1 BR-4
- Problem: The key decides the company, so the lookup runs before any tenant is set. Under the services' non-owner role, `ats_api_keys` shows no rows when no tenant is set, so every key would get 401. With the current schema, the only way to make the lookup succeed is `app.is_superadmin = true`, which E1 BR-4 forbids. The webhook worker has the same problem, because it receives events for every company. Nothing says that a key stops working when its organization is suspended, offboarding or archived.
- Evidence: tested as the non-owner role. `select … from ats_api_keys where key_hash = …` with no tenant set returned 0 rows. With `app.is_superadmin = true` it returned Tenant A's id (the policy is at 001_initial_schema.sql:1158). E1 BR-4 (E1 line 46) says lookups made before the tenant is known, naming "ATS API key", "use a separate role limited to named database functions". `organizations.status` allows `suspended`, `offboarding` and `archived` (001:53-54). `INC_TENANT_002` exists (error-codes.json:32-36).
- Suggested fix: add to section 4: "One database function from Suhas's migration range, `ats_resolve_api_key(key_hash text)`, returns the key id, tenant id, scopes and the organization's status for an unrevoked key, and sets `last_used_at`. It is the only thing the separate lookup role may run on `ats_api_keys`. Every other query runs inside `withTenant()`, with the tenant from the key or, in the worker, from the event." Add ERR-3: "A key whose organization isn't `active` returns HTTP 403 `INC_TENANT_002` and changes nothing." Add a suspended organization's key to AC-4, and to AC-1 a check that the service role sees no keys when no tenant is set.
- Status: resolved
- Resolution: NFR-6, ERR-3, AC-1 and AC-4: new function `ats_resolve_api_key` is the only thing the separate lookup role may run on `ats_api_keys`; everything else runs in `withTenant()`, the worker taking the tenant from the event; a key whose organization isn't `active` returns HTTP 403 `INC_TENANT_002`; AC-1 checks the services' role sees no keys with no tenant set.
- Accepted by:

### F-4 [high] Signatures can be replayed, and their format isn't defined
- Category: ambiguity
- Where: BR-1, AC-2
- Problem: The spec says only "HMAC-SHA256 header". It doesn't say what is signed (the workflow page says the body only), how the result is encoded or what the header looks like. A signature over the body alone contains no time. Anyone who sees one delivery, for example in a proxy log, can resend it to the customer forever, and the customer can't tell. Two developers would also produce different formats. AC-2 passes whatever format the code produces, because the test checks the code's output against the code's own signing.
- Evidence: BR-1 "an `X-Innoclique-Signature` HMAC-SHA256 header"; docs/workflows/jobs-and-candidates.html:331 "HMAC-SHA256 of the body"; AC-2 "matches the body signed with the webhook's secret".
- Suggested fix: BR-1: "Each attempt carries `X-Innoclique-Timestamp` (Unix seconds when the attempt is sent), `X-Innoclique-Event-Id` (F-6) and `X-Innoclique-Signature: v1=<hex>`. `<hex>` is the lowercase hex HMAC-SHA256, keyed with the webhook's secret, of `<timestamp>.<raw body bytes>`. Each retry is signed again with a new timestamp. The API documentation tells receivers to reject a timestamp more than 300 s from their clock and to compare signatures in constant time." Add a fixed vector to AC-2: secret `whsec_test`, timestamp `1765432100` and body `{"id":"evt_1"}` give `v1=a54faa5cf53be609c3e331313a20c4f4e104fadf91ef7a51b240a72ca1b92b09`.
- Status: resolved
- Resolution: BR-1 and AC-2: `X-Innoclique-Timestamp`, `X-Innoclique-Event-Id` and `X-Innoclique-Signature: v1=<hex>` over `<timestamp>.<raw body>`, keyed with the whole secret, signed again on each retry; receivers told to reject timestamps more than 300 s off and compare in constant time; the fixed test vector is in AC-2.
- Accepted by:

### F-5 [high] Nothing says how the customer gets the signing secret or how it is changed
- Category: missing_edge_case
- Where: BR-2, REQ-3, NFR-1, section 3 (`GET/POST /ats/webhooks`)
- Problem: BR-2 shows an API key once, but nothing says who creates the webhook secret, whether the admin ever sees it, or whether `GET /ats/webhooks` returns it. If it is never shown, the customer can't check any signature. If GET returns it, anyone with admin access can read it at any time. With one `signing_secret_enc` column, replacing a leaked secret breaks every delivery until the customer updates their side. Events waiting for a retry would also be signed with whichever secret is current when they are retried.
- Evidence: 001_initial_schema.sql:915 has one `signing_secret_enc` and no second secret or expiry. BR-2 covers keys only. Section 3 has no call that changes a webhook.
- Suggested fix: add BR-4: "The platform generates each webhook secret: 32 random bytes, shown as `whsec_` + base64url. It is returned once, in the response that creates the webhook or rotates its secret, and never again. `GET /ats/webhooks` shows only its last 4 characters. `POST /ats/webhooks/:id/rotate-secret` makes a new secret. For 24 hours both secrets are valid and each attempt carries both signatures (`v1=<new>,v1=<old>`); after that the old secret is deleted. Secrets are encrypted with KMS, with the tenant id and webhook id as encryption context." Database change from Suhas's range: `signing_secret_prev_enc` and `signing_secret_prev_expires_at`. Add an AC: the admin creates, lists and rotates. The secret appears only in the create and rotate responses, and for 24 hours a delivery checks out with either secret.
- Status: resolved
- Resolution: BR-4, NFR-1 and AC-10: platform-made `whsec_` secret shown once on create and rotate, only its last 4 characters in the list, `POST /ats/webhooks/:id/rotate-secret` with 24 hours of two signatures, KMS encryption context of tenant id and webhook id; new `signing_secret_last4`, `signing_secret_prev_enc` and `signing_secret_prev_expires_at` in section 4.
- Accepted by:

### F-6 [high] The same event can reach the customer twice, with nothing to mark the repeat
- Category: missing_edge_case
- Where: REQ-2, BR-1, AC-2
- Problem: Events reach the worker at least once. The outbox relay can publish an event twice (S5 EC-2 plans for this), and SQS can hand one message to two workers. Nothing stops two delivery rows for the same event and webhook, and the payload has no event id, so the customer's ATS records a second "interview completed" or a second scorecard. A retry after a late answer can't be told apart from a new event either.
- Evidence: tested. Two `ats_webhook_deliveries` rows for the same webhook with the same `interview.completed` payload were both accepted. The table has no event id and no unique key (001_initial_schema.sql:922-934). S5 EC-2 (S5 line 39). AC-2 says "receives one request", but its Given has no repeated event.
- Suggested fix: add BR-5: "Each delivery is keyed by the outbox event id. `ats_webhook_deliveries.event_id` (new, Suhas's range) has `UNIQUE (webhook_id, event_id)`, so a second copy of an event creates no row and sends nothing. Every attempt for an event sends the same `X-Innoclique-Event-Id` and the same body, and the API documentation tells receivers to ignore an id they have already seen." AC-2: "Given … the same `interview.completed` event is published twice, Then the endpoint receives exactly one request and there is one delivery row."
- Status: resolved
- Resolution: BR-5 and AC-2: new `ats_webhook_deliveries.event_id` with `UNIQUE (webhook_id, event_id)` (section 4); the same event id and body on every attempt; AC-2 publishes the event twice and expects one request and one row.
- Accepted by:

### F-7 [high] Retry waits have no numbers, the attempt counter starts at 1, and "failed" isn't defined
- Category: testability
- Where: BR-1, ERR-2, AC-3
- Problem: "Exponential backoff" gives no first wait, growth, upper limit or jitter. AC-3 can't check the waits, and its test either sleeps for real or has nothing to assert. `attempt_count` defaults to 1 when the row is created, before anything has been sent. A worker that adds 1 per attempt and stops at 4 therefore makes only 3 attempts. If the developer uses `background_jobs` for retries, its default is 5 attempts. When a Lambda crashes after sending, SQS delivers the message again, and the row never counts that attempt. The spec also doesn't say whether a timeout, a redirect, a 4xx or a refused address counts as a failure.
- Evidence: BR-1; 001_initial_schema.sql:929 `attempt_count SMALLINT NOT NULL DEFAULT 1`; 001:1042 and 1049 (`deliver_ats_webhook`, `max_attempts DEFAULT 5`); docs/workflows/jobs-and-candidates.html:208 "SQS, delayed retries … 4 attempts".
- Suggested fix: BR-1: "An attempt succeeds on a 2xx answer within 10 s. Anything else fails: no answer in 10 s, a connection error, a refused address, 3xx, 4xx or 5xx. After failed attempts 1, 2 and 3, the next attempt is due 1 min, 5 min and 30 min later (±10% jitter), as stored in `next_retry_at`. After the 4th failure the delivery is `dead_letter`. `attempt_count` is the number of attempts started. It is 0 on insert and goes up by 1 in the transaction that claims an attempt, before the request is sent. The worker counts attempts from this row, never from the SQS receive count or `background_jobs`." AC-3: "With the waits scaled down for the test, exactly 4 requests reach the endpoint, the waits follow 1 : 5 : 30, `attempt_count` is 4, and a worker stopped after sending but before saving still counts that attempt." Change the column default to 0 in a migration from Suhas's range.
- Status: resolved
- Resolution: BR-6 and AC-3: success is a 2xx within 10 s and anything else fails; waits 1, 5 and 30 minutes ±10% in `next_retry_at`; `attempt_count` starts at 0 (default changed in section 4) and is counted when an attempt is claimed, never from the queue or `background_jobs`; AC-3 tests 500, 302, 410, a timeout, 204 and a worker stopped mid-attempt.
- Accepted by:

### F-8 [high] Nothing says what a webhook contains, which events can be chosen, or how long personal data is kept
- Category: missing_edge_case
- Where: REQ-2, section 4, AC-2
- Problem: No payload is defined for any event. A developer will forward the internal outbox payload or add fields, which can include email, phone, transcript text, AI reasoning or interviewer names. `subscribed_events` takes any text, so an admin could subscribe to internal events such as `queue.task_claimed` or `dpdp.erasure_requested`. Payloads stay in `payload_json` forever. The retention sweep doesn't cover that table, and an erased candidate's data stays there and keeps being retried. The ATS also can't match an event to its own record unless the payload carries its `external_ats_ref`. Reading `interviews` or `scorecards` directly to fill in a payload would mean reading Praneeth's tables.
- Evidence: 001_initial_schema.sql:916 (`subscribed_events` is a free array) and 927 (`payload_json`); packages/shared-contracts/events.json lists 17 internal events; `candidates.erased_at` (001:283); E1 NFR-2 (DPDP); docs/team.md:50 and :54.
- Suggested fix: add to section 4, "Webhook events and bodies": "Customers can subscribe only to `interview.scheduled`, `interview.completed`, `scorecard.submitted` and any events added under F-24. Any other value returns HTTP 400 `INC_SYS_001`. Every body is `{ id, type, occurredAt, data }`. `data` holds only ids, the candidate's `externalAtsRef`, the job id, status, times, `overallScore`, `recommendation` and a link to the report page, which requires sign-in. It never holds email, phone, resume, transcript, whiteboard text or AI reasoning. The body is built from the event and, if more is needed, from the owner's read API, never from their tables. `payload_json` is emptied 30 days after a delivery ends, and erasing a candidate cancels that candidate's pending deliveries." Agree the exact fields with the client, and add one AC per event that checks the exact body.
- Status: resolved
- Resolution: BR-11, BR-12, AC-15 and AC-16: only the three events can be subscribed (others HTTP 400 `INC_SYS_001`); exact body keys per event in section 4, with no name, email, phone, transcript or AI reasoning; built from the event and the candidate's reference, never from other owners' tables; bodies emptied after 30 days; erasure cancels and empties the candidate's deliveries. The fields were chosen in the spec and are for Suhas to confirm with the client; the report link stays with F-24.
- Accepted by:

### F-9 [high] Sending a known candidate for a new job fails, and ATS references don't stop duplicates
- Category: contradiction
- Where: EC-1, AC-1, REQ-1, section 3 (`POST /ats/v1/candidates`)
- Problem: (1) EC-1 returns 409 and changes nothing for any existing candidate. S3 lets one candidate apply to several jobs and reuses profiles in CSV import, and the workflow page has the ATS call create both the candidate and an application. An ATS that sends a known person for a second job therefore gets 409, the application is never created, and the ATS gets no id to retry with. (2) The request fields aren't defined. If S10 doesn't set `ats_source`, the `(ats_source, external_ats_ref)` index catches nothing, because NULLs never clash. If the ATS sends the source itself, `greenhouse` and `Greenhouse` count as two sources. (3) A candidate first added by hand has no ATS reference, so later webhooks about them can't carry one.
- Evidence: tested. Two candidates with `external_ats_ref = 'GH-100'` and no `ats_source` were both accepted, and so were `greenhouse`/`Greenhouse` with `GH-200` (index at 001_initial_schema.sql:295-297). S3 BR-1 (S3 line 32) and S3 section 2 (`reused`, line 19); docs/workflows/jobs-and-candidates.html:326 "create candidate + application" and :183 (returning the existing id is proposed).
- Suggested fix: in section 3, define the body as `{ externalRef (required, at most 128 characters), fullName, email, phone (E.164), jobId (optional) }`. Add a BR: "`ats_source` is the lower-case source name the admin gives when creating the key. The ATS can't send it." Replace EC-1: "If every match on email, phone or `(ats_source, externalRef)` is the same candidate, S10 returns HTTP 200 with that candidate's id. It adds the ATS reference if the candidate has none (through the S3 API). With a `jobId`, it creates the application unless one already exists. If the matches are different candidates, or the reference belongs to a candidate with another email, S10 returns HTTP 409 `INC_CAND_001` with `existingCandidateIds` and changes nothing." Extend AC-1 with a candidate added by hand and then sent with a new job (200, one candidate, two applications), and two calls with the same reference but different emails (the second gets 409).
- Status: resolved
- Resolution: Section 3 body, BR-7, EC-1, EC-2, AC-1 and AC-9: `externalRef` required, `ats_source` taken from the key (new `ats_api_keys.ats_source`); a single matching candidate returns HTTP 200 with its id and gets the application; two candidates, or a reference with another email, return HTTP 409 `INC_CAND_001`. The reference is not added to a candidate added by hand, because S3 BR-4 says reuse never changes saved details; the ATS matches on `candidateId`.
- Accepted by:

### F-10 [high] An ATS that retries after a timeout gets 409 or a second booking instead of its result
- Category: missing_edge_case
- Where: REQ-1, EC-1, section 3
- Problem: S10 calls the candidates API and, for bookings, the interviews API, which creates a video room. API Gateway HTTP API stops waiting after 30 s, and the ATS then gets a gateway error without the `INC_*` envelope, while the write may still commit. ATSs retry on such errors. The retry gets 409 for a candidate, or books a second interview, and the ATS can't tell success from conflict. S8 already supports `Idempotency-Key`, and `interviews.idempotency_key` is unique per tenant, but S10 doesn't pass one.
- Evidence: E1 section 3 "API Gateway HTTP API v2" (its integration limit is 30 s); docs/workflows/jobs-and-candidates.html:205 (29 s Lambda); S8 EC-1 and AC-2; 001_initial_schema.sql:397 and 405-406.
- Suggested fix: add a BR: "Both `/ats/v1` POSTs require an `Idempotency-Key` header (1 to 128 characters). For 24 hours, a repeat with the same key and the same body returns the first status and body. While the first call is still running, a repeat returns HTTP 409 with a retryable code. The same key with a different body returns HTTP 422. The two codes are new and are to be agreed with Akhil. A booking passes the key on to S8 as its `Idempotency-Key`. S10 gives the S3 and S8 calls 10 s each and always answers within 25 s; past that it returns HTTP 503 with a retryable code." Stored results go in a new table from Suhas's range. Add an AC: the same key sent twice gives one candidate and identical answers. With a candidates API that takes 30 s, the first call gets 503 within 25 s, and a retry with the same key gets the original 201 once the first call has finished.
- Status: resolved
- Resolution: BR-8, ERR-5 and AC-12: `Idempotency-Key` required on both POSTs, replayed for 24 hours, HTTP 409 `INC_SYS_005` while running, HTTP 422 `INC_SYS_006` for another body; 10 s per internal call and HTTP 503 `INC_SYS_007` within 25 s, after which a retry runs again and returns the same ids; S8 gets `ats:<key id>:<Idempotency-Key>`; new table `ats_idempotency_keys`; codes to agree with Akhil.
- Accepted by:

### F-11 [high] The booking endpoint has no fields, no rules and no test
- Category: testability
- Where: REQ-1, section 3 (`POST /ats/v1/interviews/schedule`), section 10
- Problem: No AC calls this endpoint. Its body isn't defined. An interview needs an application, job, round, interviewer, start and end, and S10 gives the ATS no way to look any of these up. S8's rules aren't referenced: an end time is required, only Human 1:1 can be booked while `ai_interviews` is off, and overlaps return 409. An implementation that skips them passes every S10 AC.
- Evidence: AC-1 to AC-5 use only `/ats/v1/candidates`. 001_initial_schema.sql:377-381: `application_id` and `job_id` are NOT NULL, and `round_id` and `interviewer_user_id` are also needed. S8 BR-2, BR-3, ERR-1 and ERR-2 (S8 lines 37-38, 52-53).
- Suggested fix: define the body as `{ applicationId, or candidateId + jobId; roundId; interviewerEmail (a member of the tenant); startAt; endAt (ISO 8601 with an offset) }`, and give the ATS a way to read job and round ids (see F-23). State: "S8's rules apply unchanged, and its errors are passed through: `INC_SCHED_001`/`INC_SCHED_002` (409), `INC_SCHED_003` (400), and an AI format while `ai_interviews` is off (400 `INC_SYS_001`)." Add AC-7. A booking returns 201 with the interview id. An overlapping booking returns 409 `INC_SCHED_001`. A booking without an end returns 400 `INC_SCHED_003`. Tenant B's job id returns 404.
- Status: resolved
- Resolution: REQ-4, ERR-4 and AC-13: booking body defined (application, round, interviewer email, start and end with an offset); S8's rules and errors passed through unchanged; job and round ids come from `GET /ats/v1/jobs`; S8's internal route is a dependency on Praneeth in section 4.
- Accepted by:

### F-12 [high] There's no stated way for S10 to call the candidates and interviews APIs, or to record who acted
- Category: ambiguity
- Where: section 4 ("created through the S3 and S8 APIs"), REQ-1, AC-1
- Problem: The S3 and S8 APIs sit behind the Cognito JWT authorizer and accept only recruiters and org admins. An ATS call has an API key but no user and no token, so S10's calls would get 401 or 403, unless each developer invents a different bypass. Every write must also write an audit row, whose `actor_name` and `actor_role` can't be empty, and nothing says what they are for an ATS. `candidates` has no `source` column, so a candidate created by an ATS looks like one added by hand.
- Evidence: infra/cdk/README.md:4 "JWT Authorizer"; docs/workflows/jobs-and-candidates.html:168 "All writes need Recruiter or Org Admin"; 001_initial_schema.sql:1091-1093 (`actor_name` and `actor_role` NOT NULL; `source` allows `ats_api`), 364 (`applications.source` allows `ats_api`), 270-288 (no `source` on candidates); README.md:28 (every change is audited).
- Suggested fix: add to section 4: "S10 calls internal routes of `candidates-pipeline-service` and `interviews-room-service` (`/internal/…`). They are not on the public API and are authorised by IAM. Each call carries `tenantId`, `actor = { type: "ats_api_key", id, name }` and `source = "ats_api"`, and runs the same checks as the public route apart from the user's role. Audit rows record the key's name as `actor_name`, `ats_api_key` as `actor_role` and `ats_api` as `source`. Applications get `source = "ats_api"`. Agree the S8 route with Praneeth." Add a check to AC-1 that the audit row and the application carry these values.
- Status: resolved
- Resolution: Section 4 internal routes: IAM-authorised `/internal/…` routes on `candidates-pipeline-service` and `interviews-room-service` carrying tenant, actor `ats_api_key` and `source = ats_api`; audit actor and application source checked in AC-1 and AC-13; the S8 route is a dependency on Praneeth.
- Accepted by:

### F-13 [high] Key scopes are stored, but no rule uses them, and the defaults can't book
- Category: conflict_with_current_behaviour
- Where: section 3, REQ-1, REQ-3, AC-5
- Problem: Every key gets `candidates:write`, `interviews:read` and `reports:read` by default. No endpoint reads interviews or reports, and booking needs a write scope that isn't in the list. If scopes are checked, no key can book. If they aren't, every key can, so a key meant only for adding candidates can also book interviews.
- Evidence: tested. A new key gets `{candidates:write,interviews:read,reports:read}` (001_initial_schema.sql:904). The spec never mentions scopes.
- Suggested fix: add a BR: "Scopes are `candidates:write` (`POST /ats/v1/candidates`), `interviews:write` (`POST /ats/v1/interviews/schedule`) and `jobs:read` (`GET /ats/v1/jobs`). The admin chooses at least one when creating a key. A key without the scope a call needs gets HTTP 403 `INC_AUTH_002`, and nothing changes." Change the column default in a migration from Suhas's range. Add to AC-5 a key with only `candidates:write` trying to book.
- Status: resolved
- Resolution: BR-9 and AC-11 (a new AC rather than AC-5): scopes `candidates:write`, `interviews:write` and `jobs:read`, at least one per key, a missing scope returns HTTP 403 `INC_AUTH_002`; the column default is removed and a check added in section 4.
- Accepted by:

### F-14 [high] Webhooks can't be changed, paused or removed, and other companies' requests aren't tested
- Category: missing_edge_case
- Where: section 3, REQ-3, AC-5
- Problem: Section 3 lets an admin create and list webhooks, but not change the address or events, pause one or delete one. A mistyped or retired address keeps receiving candidate data until someone edits the database. Scope says "set the webhook address", as if there were one, but the API gives webhooks ids, as if there could be many. No AC covers managing webhooks at all, or a Tenant B admin using Tenant A's key or webhook ids.
- Evidence: section 3 "`GET/POST /ats/webhooks`, `POST /ats/webhooks/:id/test`"; `ats_webhooks.is_active` (001_initial_schema.sql:917) has no API; deliveries are removed with their webhook (`ON DELETE CASCADE`, 001:925); AC-5 covers only keys and a recruiter.
- Suggested fix: in section 3, add `PATCH /ats/webhooks/:id` (address, events, `isActive`) and `DELETE /ats/webhooks/:id`. Delete is soft (`deleted_at`), so delivery history is kept; it stops new deliveries and cancels pending ones. A company has at most 5 webhooks. Add AC-8. An org admin creates, changes, pauses and deletes a webhook, and a paused or deleted one gets no deliveries. A Tenant B org admin calling `DELETE /ats/api-keys/:id`, `PATCH /ats/webhooks/:id` and `POST /ats/webhooks/:id/test` with Tenant A's ids gets HTTP 404 each time, and nothing changes.
- Status: resolved
- Resolution: REQ-3, NFR-7 and AC-8: `PATCH` and soft `DELETE /ats/webhooks/:id`, pause and resume, pending deliveries cancelled, at most 5 webhooks (HTTP 409 `INC_ATS_002`), another company's ids return HTTP 404 `INC_ATS_001`; new `ats_webhooks.deleted_at`.
- Accepted by:

### F-15 [high] One company's ATS can slow every company down: there's no limit per key
- Category: nfr_gap
- Where: section 9, REQ-1
- Problem: Nothing limits calls per key. An ATS that sends its whole backlog at once fills the Lambda concurrency and the small shared Aurora, and every company's screens slow down or fail. API Gateway HTTP API has no API keys or usage plans, so the per-key limit that "API Gateway (API key)" on the workflow page suggests has to be built in S10. There is also no 429 code that a key holder could act on.
- Evidence: technical-design.md:34-35 (HTTP API v2; Aurora 0.5 ACU floor); docs/workflows/jobs-and-candidates.html:205; error-codes.json has a 429 only for OTP attempts (`INC_AUTH_004`, lines 17-21).
- Suggested fix: NFR-3 (security): "Each key may make 10 requests per second, with bursts of 20, and each company 20 per second across all its keys. Above that the API returns HTTP 429 with `Retry-After` and a new retryable code (to agree with Akhil), and changes nothing." Add an AC: 30 requests in one second from one key give at least 10 answers of 429 with `Retry-After`, while Tenant B's key gets 201 in the same second.
- Status: resolved
- Resolution: NFR-3 and AC-18: 10 per second (bursts of 20) per key and 20 per second (bursts of 40) per company, HTTP 429 `INC_SYS_004` with `Retry-After`; the code is to agree with Akhil.
- Accepted by:

### F-16 [medium] If the key is checked at the gateway, the required error envelope can't be returned
- Category: conflict_with_current_behaviour
- Where: ERR-1, AC-4
- Problem: If the key is checked by an API Gateway Lambda authorizer (the usual place, and what "API Gateway (API key)" suggests), HTTP API answers a refusal itself: 403 `{"message":"Forbidden"}`, or 401 `{"message":"Unauthorized"}` when the header is missing. HTTP APIs can't change those answers, so AC-4's 401 `INC_AUTH_001` envelope would fail. The header that carries the key isn't named either. Only `x-api-key` and `authorization` are on the log redaction list, so any other header would put keys in the logs.
- Evidence: docs/workflows/jobs-and-candidates.html:79 and :205 "API Gateway (API key)"; E1 ERR-1 and AC-7; technical-design.md:83 and otel-conventions.json:34 (`x-api-key`).
- Suggested fix: ERR-1: "The ATS sends its key as `Authorization: Bearer <key>`. The `/ats/v1` routes have no gateway authorizer. `ats-billing-service` checks the key, and returns HTTP 401 `INC_AUTH_001` in the standard envelope for a missing, malformed, unknown or revoked key." Add a request with no header to AC-4.
- Status: resolved
- Resolution: ERR-1 and AC-4: `Authorization: Bearer <key>`, no gateway authorizer on `/ats/v1`, the service returns HTTP 401 `INC_AUTH_001` in the standard envelope for a missing, malformed, unknown or revoked key, and no log line holds a key.
- Accepted by:

### F-17 [medium] Not stated: the key's format and strength, what the key list shows, and how quickly a revoke takes effect
- Category: ambiguity
- Where: BR-2, NFR-1, AC-5, section 3 (`DELETE /ats/api-keys/:id`)
- Problem: A plain SHA-256 hash is safe only for a long random key. A short or guessable key could be brute-forced from a leaked hash. `key_prefix` exists, but nothing says what it holds or what `GET /ats/api-keys` returns. `DELETE` could remove the row, losing who created the key and when, or it could set `revoked_at`. If key lookups are cached, a revoked key keeps working until the cache expires, and AC-5 doesn't say how soon "stops working" must happen.
- Evidence: 001_initial_schema.sql:898-909 (`key_prefix`, `key_hash`, `last_used_at`, `revoked_at`); NFR-1; AC-5 "the revoked key stops working".
- Suggested fix: BR-2: "A key is `inc_live_` followed by 32 random bytes (256 bits) in base62. `key_prefix` holds its first 12 characters. The full key appears only in the `POST /ats/api-keys` response. The list shows name, prefix, scopes, source name, who created it and when, last used and revoked. `DELETE` sets `revoked_at` and keeps the row. Key lookups aren't cached." AC-5: "the first request after revoking returns 401".
- Status: resolved
- Resolution: BR-2 and AC-5: `inc_live_` plus 32 random bytes in base62, `key_prefix` holds the first 12 characters, list fields named, `DELETE` sets `revoked_at` and keeps the row, no caching, and the first call after a revoke returns HTTP 401.
- Accepted by:

### F-18 [medium] Key and webhook changes leave no audit record
- Category: nfr_gap
- Where: section 9, REQ-3, AC-5
- Problem: Creating or revoking a key, adding or changing a webhook address, rotating a secret and sending a test event are security changes, but the spec asks for no audit row. After an incident, nobody could tell who created the key that was used, or who pointed the webhooks at a new address.
- Evidence: README.md:28 "Every mutation writes to `entity_audit_logs`"; services/core-node/ats-billing-service/README.md:6; E1 NFR-2 (SOC 2 readiness); S10 section 9 has no audit requirement.
- Suggested fix: NFR-4 (audit): "Each of these writes an `entity_audit_logs` row (`entity_type` `ats_api_key` or `ats_webhook`) with the actor and the key's prefix or the old and new address, and never a key or secret: creating or revoking a key; creating, changing, pausing or deleting a webhook; rotating its secret; sending a test event." Add the check to AC-5.
- Status: resolved
- Resolution: NFR-4, checked in AC-5, AC-8, AC-10 and AC-17: audit rows for key and webhook changes, secret rotation, test events and resends, holding the prefix or the old and new address and never a key or secret.
- Accepted by:

### F-19 [medium] After a dead letter nobody is told, nothing can be resent, and a dead endpoint is never switched off
- Category: missing_edge_case
- Where: ERR-2, BR-1, section 3
- Problem: ERR-2 only logs `INC_COMMS_004`, which nobody at the customer sees. Once the endpoint is fixed, the admin can't list failed deliveries or resend them, although the SOW lists "retry/dead-letter handling". An endpoint that has been down for days keeps getting 4 attempts for every event.
- Evidence: ERR-2; SOW (sow.txt lines 102-104) "retry/dead-letter handling"; `ats_webhooks.is_active` (001_initial_schema.sql:917); section 3 has no call for deliveries.
- Suggested fix: add `GET /ats/webhooks/:id/deliveries` (newest first, cursor pagination, 50 per page, at most 200, filter by status) and `POST /ats/webhook-deliveries/:id/redeliver` (a new delivery with the same event id). ERR-2: "On a dead letter, the org admins get an in-app alert through Akhil's notification event. After 20 dead letters in a row with no success in between, the webhook becomes inactive and the admins are alerted. Turning it back on doesn't resend old events." Add an AC.
- Status: resolved
- Resolution: ERR-2, REQ-6 and AC-17: new `ats.webhook_failed` event for an in-app alert (with Akhil), webhook switched off after 20 dead letters in a row (new `dead_letter_streak`), `GET /ats/webhooks/:id/deliveries` and `POST /ats/webhook-deliveries/:id/redeliver`, which re-queues the same row (kept unique per event) and returns HTTP 409 `INC_ATS_003` for anything but a `dead_letter` delivery with its body.
- Accepted by:

### F-20 [medium] Webhooks can arrive out of order
- Category: missing_edge_case
- Where: REQ-2, BR-1
- Problem: An `interview.scheduled` that waits 30 minutes for a retry arrives after the same interview's `interview.completed`. An ATS that applies events in the order they arrive moves the interview back to scheduled. The spec neither promises nor rules out ordering.
- Evidence: BR-1 retries with growing waits; flow 5, docs/workflows/jobs-and-candidates.html:329-333; `interviews.version` (001_initial_schema.sql:398).
- Suggested fix: add to BR-1: "Deliveries are not guaranteed to arrive in order. Every body carries `occurredAt` and, for interviews, the interview's `version`. The API documentation tells receivers to ignore an event older than the one they already hold."
- Status: resolved
- Resolution: BR-11, BR-1 and AC-15: deliveries may arrive out of order; bodies carry `occurredAt` and `interviewVersion`; receivers are told to ignore an older event.
- Accepted by:

### F-21 [medium] The outbox has nowhere to keep `traceparent`, and "the interview's traceparent" doesn't say which
- Category: testability
- Where: NFR-2, AC-2
- Problem: NFR-2 carries `traceparent` through `outbox_events`, but that table (Akhil's) has no column for it. An interview spans many requests, so in AC-2 "the interview's `traceparent`" could mean the booking, the room or the request that ended it. It also isn't said whether our `traceparent` goes to the customer in a header, which isn't needed for tracing and exposes internal ids.
- Evidence: tested. `outbox_events` has only id, tenant_id, aggregate_type, aggregate_id, event_name, payload_json, published_at and created_at (001_initial_schema.sql:1060-1069). S5 NFR-3 depends on the same thing.
- Suggested fix: NFR-2: "The delivery span continues the trace in the event's `traceparent`, which the outbox carries (a column or payload field agreed with Akhil under S5 NFR-3). Requests to the customer don't carry our `traceparent`." AC-2: "the worker's delivery span has the trace id of the request that completed the interview".
- Status: resolved
- Resolution: NFR-2 and AC-2: the delivery span continues the event's `traceparent`, which the outbox carries (dependency on Akhil, as S5 NFR-3); no `traceparent` goes to customers; AC-2 checks the trace id of the request that completed the interview.
- Accepted by:

### F-22 [medium] Three different things could trigger an ATS webhook
- Category: contradiction
- Where: REQ-2, NFR-2
- Problem: The design has the post-interview pipeline send an "ATS webhook" as its last step. events.json has an `ats.webhook_requested` event. S10 and the workflow page have the worker react to outbox events. If Praneeth's pipeline and S10 both send, the customer gets each result twice. If each expects the other to send, the customer gets nothing.
- Evidence: technical-design.md:67 "… → Scoreboard refresh → ATS webhook"; events.json:18 `ats.webhook_requested`; NFR-2; docs/workflows/jobs-and-candidates.html:197 and 329.
- Suggested fix: add to section 4: "Only events that customers subscribe to, published from the outbox, start the worker. No module calls it directly or writes `ats.webhook_requested`." Agree with Akhil to remove that event, and with Praneeth to remove the pipeline's ATS step.
- Status: resolved
- Resolution: Section 4: only the three outbox events and S10's own `ats.delivery_queued` start deliveries; no module writes `ats.webhook_requested`; removing it (Akhil) and the pipeline's ATS step (Praneeth) are listed as dependencies.
- Accepted by:

### F-23 [medium] It isn't said whether an ATS can touch jobs, and the open question blocks approval
- Category: ambiguity
- Where: section 2, section 12, REQ-1
- Problem: S2 now gives jobs set status moves, makes filled and closed jobs read-only and checks `version` on saves. S10 doesn't say whether an ATS can create, change, pause or close jobs, and gives it no way to learn job ids. Until the section 12 question is answered, nobody can say what happens when a candidate or booking names a job that isn't open. `check-spec` already fails on that question.
- Evidence: S2 BR-7 and EC-7 (`INC_JOB_005`, `INC_JOB_007`, `INC_JOB_008`); S10 line 90; `sdd check-spec S10` reports "open question not resolved".
- Suggested fix: add to Out of scope: "Creating or changing jobs through the ATS API. Jobs and their status moves stay in S2 (BR-7, `version`)." Add `GET /ats/v1/jobs`: read-only, open jobs with their rounds, cursor pagination, 50 per page, at most 200. Answer section 12 with a rule, for example: "A candidate can be attached, and an interview booked, only for an `open` job. Otherwise the API returns HTTP 409 with a new `INC_JOB_*` code ('This job isn't taking candidates.'). Interviews already booked stay." Add the rule to AC-1 and AC-7.
- Status: resolved
- Resolution: Suhas's decision, read open jobs only: Out of scope now excludes creating or changing jobs; REQ-5 adds read-only `GET /ats/v1/jobs`; BR-10 and AC-14: only `open` jobs take candidates and bookings (S3 BR-6, HTTP 409 `INC_CAND_008`); section 12 is "None" and the change log records the answer.
- Accepted by:

### F-24 [medium] Some ATS items in the SOW are missing: status callbacks, report links, API documentation and read calls
- Category: scope
- Where: section 2
- Problem: The SOW's Phase 1 engine includes "interview status callbacks, report link delivery, authentication keys, and retry/dead-letter handling", and the handover includes API documentation. S10 sends only scheduled, completed and scorecard events: nothing for cancelled, no-show, rescheduled or failed interviews, no report link and no API reference. The SOW's "inbound/outbound REST APIs" become two POSTs, with no way to read an interview's status, although the read scopes exist in the database.
- Evidence: sow.txt lines 102-104, 170-171, 662 ("API documentation") and 764-772 ("API specs"); events.json has no cancelled or no-show event; S7 line 30 adds `interview.failed`; `scopes` default (001_initial_schema.sql:904).
- Suggested fix: decide with the client and write the decision down. Either add `interview.cancelled`, `interview.no_show`, `interview.rescheduled` and `interview.failed` (agree with Akhil and Praneeth), a `reportUrl` to the sign-in-protected report page in `scorecard.submitted`, `GET /ats/v1/interviews/:id`, and an OpenAPI 3.1 file for `/ats/v1` and the webhook bodies, checked in CI against the routes; or move each to Out of scope with the reason.
- Status: open
- Resolution:
- Accepted by:
