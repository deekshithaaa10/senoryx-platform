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
Customers' hiring systems send candidates in and receive results back. Split out of S5 so that it sits with the owner of candidates. Owned by `ats-billing-service` and `ats-webhook-delivery-worker`.

## 2. Scope
### In scope
- Standardized ATS REST API (`/ats/v1/*`) authenticated via hashed `ats_api_keys`.
- Signed HMAC-SHA256 outbound webhooks with retries.
- The ATS tab in Settings & Team: create and revoke keys, set the webhook address, send a test event.
### Out of scope
- Custom third-party ATS connector implementations, such as specific vendor field mappings.

## 3. Interfaces (inputs / outputs)
- `POST /ats/v1/candidates`, `POST /ats/v1/interviews/schedule` (API key)
- `GET/POST /ats/api-keys`, `DELETE /ats/api-keys/:id`, `GET/POST /ats/webhooks`, `POST /ats/webhooks/:id/test` (org admin)

## 4. Data contracts
- Tables: `ats_api_keys`, `ats_webhooks`, `ats_webhook_deliveries`.
- Candidates and interviews are created through the S3 and S8 APIs, never written directly.

## 5. Business rules
- **BR-1**: Every outbound webhook includes an `X-Innoclique-Signature` HMAC-SHA256 header and is attempted at most 4 times, with exponential backoff, before it is marked `dead_letter` — ACs: AC-2, AC-3
- **BR-2**: A full API key is shown once, when it is created — ACs: AC-5

## 6. Requirements
- **REQ-1**: Accept candidates and interview bookings from an external system under the key's tenant — ACs: AC-1
- **REQ-2**: Deliver signed webhooks for subscribed events — ACs: AC-2, AC-3
- **REQ-3**: Let an org admin manage keys and webhooks — ACs: AC-5

## 7. Edge cases
- **EC-1**: A candidate who already exists returns HTTP 409 `INC_CAND_001`, as in S3, and nothing is changed — ACs: AC-1

## 8. Error handling
- **ERR-1**: A missing, unknown or revoked key returns HTTP 401 `INC_AUTH_001` — ACs: AC-4
- **ERR-2**: Exhausted retries mark `status = "dead_letter"` and log `INC_COMMS_004` — ACs: AC-3

## 9. Non-functional requirements
- **NFR-1** (security): Store only SHA-256 hashes of `ats_api_keys` and KMS-encrypted `signing_secret_enc` — ACs: AC-5
- **NFR-2** (observability): Preserve W3C `traceparent` across `outbox_events` -> SQS -> `ats-webhook-delivery-worker` — ACs: AC-2

## 10. Acceptance criteria

### AC-1: Candidate created under the key's tenant
- Covers: E1.AC-5, REQ-1, EC-1
- Given Tenant A has an active ATS API key and Tenant B has none
- When an external ATS calls `POST /ats/v1/candidates` twice with the same candidate
- Then the first returns HTTP 201 and the candidate exists in Tenant A only, and the second returns HTTP 409 `INC_CAND_001`
- Test level: contract

### AC-2: Signed delivery
- Covers: E1.AC-5, REQ-2, BR-1, NFR-2
- Given Tenant A has a registered webhook for `interview.completed`
- When an interview in Tenant A completes
- Then the endpoint receives one request whose `X-Innoclique-Signature` matches the body signed with the webhook's secret, with the interview's `traceparent`
- Test level: contract

### AC-3: Retries end in a dead letter
- Covers: BR-1, ERR-2
- Given a webhook endpoint that always returns HTTP 500
- When an event is delivered
- Then exactly 4 attempts are made, the delivery is `dead_letter`, and `INC_COMMS_004` is logged
- Test level: integration

### AC-4: Invalid keys
- Covers: ERR-1
- Given a revoked key and an unknown key
- When each is used on `POST /ats/v1/candidates`
- Then both return HTTP 401 `INC_AUTH_001` and no candidate is created
- Test level: integration

### AC-5: Managing keys
- Covers: REQ-3, BR-2, NFR-1
- Given an org admin
- When they create a key, list keys, and then revoke it, and a recruiter tries to create one
- Then the full key appears only in the create response, the database holds only its hash, the revoked key stops working, and the recruiter receives HTTP 403 `INC_AUTH_002`
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: split out of S5. Fixed the retry count at 4 attempts in total, and added key management.
