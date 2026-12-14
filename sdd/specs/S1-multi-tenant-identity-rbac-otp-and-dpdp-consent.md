---
id: S1
title: Multi-Tenant Identity, RBAC, OTP and DPDP Consent
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S1 — Multi-Tenant Identity, RBAC, OTP and DPDP Consent

## 1. Context
All platform operations require hard multi-tenant isolation, 6-role access control, passwordless Email OTP verification for candidates entering interview rooms, and immutable DPDP Act 2023 / GDPR consent logging. Owned by `identity-tenant-service` (Node.js 22 + Drizzle ORM).

## 2. Scope
### In scope
- Cognito JWT authorizer injecting `app.tenant_id`, `app.user_id`, and `app.role` into Drizzle `withTenant()` transactions.
- Organization provisioning and `tenant_settings` management (`retention_days`, `require_dpdp_consent`, `require_anti_spoof`).
- Candidate Email OTP send/verify (`POST /auth/otp/send`, `POST /auth/otp/verify`) with expiry and attempt limits.
- Immutable DPDP/GDPR consent recording (`POST /consent`) before room entry.
- Daily `dpdp-retention-sweep-worker` purging expired media and anonymizing erased candidates.
### Out of scope
- Third-party SSO/SAML federation (deferred to post-launch addendum).

## 3. Interfaces (inputs / outputs)
- `POST /organizations`, `GET /organizations/:id`, `PATCH /tenant-settings` (Platform Superadmin / Org Admin)
- `POST /memberships/invite`, `PATCH /memberships/:id` (Org Admin)
- `POST /auth/otp/send`, `POST /auth/otp/verify` (Candidate)
- `POST /consent` (Candidate / Interviewer)

## 4. Data contracts
- Tables: `organizations`, `tenant_settings`, `users`, `organization_memberships`, `otp_verifications`, `consent_records`.
- RLS policy enabled on all 50 strictly tenant-scoped tables.

## 5. Business rules
- **BR-1**: OTP codes expire after 10 minutes and lock after 5 failed attempts (`INC_AUTH_003`, `INC_AUTH_004`) — ACs: AC-2
- **BR-2**: `consent_records` is append-only; rows may never be updated or deleted — ACs: AC-3

## 6. Requirements
- **REQ-1**: Enforce PostgreSQL Row-Level Security on every tenant-scoped API request using Cognito JWT claims — ACs: AC-1
- **REQ-2**: Issue and verify hashed 6-digit Email OTPs via Amazon SES outbox event for candidate room access — ACs: AC-2
- **REQ-3**: Record timestamped DPDP recording and AI anti-spoofing consents with IP, user-agent, and policy version — ACs: AC-3
- **REQ-4**: Execute daily retention sweeps purging S3 assets past `retention_until` and anonymizing DPDP-erased candidates — ACs: AC-4

## 7. Edge cases
- **EC-1**: Requests missing `tenant_id` claim or attempting to access another tenant's UUID must fail closed — ACs: AC-1
- **EC-2**: Submitting a 6th wrong OTP attempt must return HTTP 429 `INC_AUTH_004` even before expiry — ACs: AC-2

## 8. Error handling
- **ERR-1**: Invalid/expired JWT returns HTTP 401 `INC_AUTH_001`; insufficient role returns HTTP 403 `INC_AUTH_002`; missing consent returns HTTP 412 `INC_ROOM_001` — ACs: AC-1, AC-3

## 9. Non-functional requirements
- **NFR-1** (performance): JWT auth + RLS context setup + OTP verify p95 <= 150 ms — ACs: AC-2
- **NFR-2** (security): Store only salted SHA-256 OTP hashes in `otp_verifications`; redact `otp`, `email`, `authorization` in all CloudWatch logs — ACs: AC-2, AC-5
- **NFR-3** (observability): Emit OpenTelemetry spans `auth.cognito.verify`, `db.rls.set_tenant`, and `consent.dpdp.record` with `innoclique.tenant_id` — ACs: AC-5

## 10. Acceptance criteria

### AC-1: Multi-tenant RLS isolation and RBAC enforcement
- Covers: E1.AC-1, REQ-1, EC-1, ERR-1
- Given Tenant A user with role `recruiter` and a Job belonging to Tenant B
- When the user calls `GET /jobs/:tenantBJobId` or calls `POST /organizations` (Superadmin-only)
- Then `GET /jobs/:tenantBJobId` returns HTTP 404 (RLS filters Tenant B row) and `POST /organizations` returns HTTP 403 with `error.code = "INC_AUTH_002"`
- Test level: integration

### AC-2: Email OTP issuance, verification and brute-force lockout
- Covers: E1.AC-1, REQ-2, BR-1, EC-2, NFR-1, NFR-2
- Given a candidate requests an OTP for `interview_id = I1`
- When 5 invalid codes are submitted followed by a 6th attempt
- Then `otp_verifications.code_hash` never stores plaintext OTP, the 6th attempt returns HTTP 429 `INC_AUTH_004`, and valid OTP verification completes in p95 <= 150 ms
- Test level: integration

### AC-3: Immutable DPDP consent gate
- Covers: E1.AC-1, REQ-3, BR-2, ERR-1
- Given `tenant_settings.require_dpdp_consent = true` and `require_anti_spoof = true`
- When a candidate submits `POST /consent` with `granted = true` for both consent types
- Then two append-only rows are persisted in `consent_records` with `policy_version`, `ip_address`, and `recorded_at`, and attempting room token issuance without both rows returns HTTP 412 `INC_ROOM_001`
- Test level: integration

### AC-4: Scheduled DPDP retention sweep
- Covers: E1.AC-1, REQ-4
- Given a `room_media_assets` row with `retention_until < NOW()` and a candidate with `erased_at IS NOT NULL`
- When `dpdp-retention-sweep-worker` runs
- Then the S3 object is deleted, `room_media_assets.deleted_at` is set, candidate PII fields are anonymized, and an `entity_audit_logs` record is appended
- Test level: integration

### AC-5: Structured PII-redacted logging and OTel traces
- Covers: E1.AC-7, NFR-2, NFR-3
- Given an authenticated request to `POST /auth/otp/verify` with candidate email and 6-digit OTP
- When the Lambda executes
- Then CloudWatch JSON logs contain `trace_id` and `tenant_id` with `email` and `otp` masked as `[REDACTED]`, and an OTel span records `innoclique.tenant_id`
- Test level: unit

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
