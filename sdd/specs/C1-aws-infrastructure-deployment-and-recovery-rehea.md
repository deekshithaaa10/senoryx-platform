---
id: C1
title: AWS Infrastructure, Deployment and Recovery Rehearsal
type: chore
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# C1 — AWS Infrastructure, Deployment and Recovery Rehearsal

## 1. Context
The design names six CDK stacks, but `infra/cdk/lib/*.ts` are empty placeholders and no story owns them. E1 NFR-5 also needs an owner. Services are built and tested locally first; this chore puts them on AWS.

## 2. Scope
### In scope
- The six stacks in `infra/cdk/README.md`, for dev, staging and production in `ap-south-1`.
- Outbound internet access for Lambdas in the private network, which the AI, VideoSDK and Twilio calls need.
- Database roles and their secrets, as required by E1 BR-4.
- An automated pipeline: checks, migrations, then deployment, with a person approving production.
- The recovery rehearsal.
### Out of scope
- The AI interviewer's runtime (S7).
- A second AWS region.

## 3. Interfaces (inputs / outputs)
- `cdk synth`, `cdk diff` and `cdk deploy` for each environment; a pipeline triggered by the main branch.

## 4. Data contracts
- No table changes. Migrations in `db/migrations/` run before new code is deployed.

## 6. Requirements
- **REQ-1**: Define all environments in CDK, with nothing created by hand — ACs: AC-1
- **REQ-2**: Deploy to staging automatically and to production only after a person approves — ACs: AC-2

## 8. Error handling
- **ERR-1**: A failed migration stops the deployment, and the previous version keeps serving — ACs: AC-2

## 9. Non-functional requirements
- **NFR-1** (security): The database and buckets have no public access and use KMS encryption. Services receive only the non-owner database credentials — ACs: AC-1
- **NFR-2** (recovery): Meets E1 NFR-5 — ACs: AC-3
- **NFR-3** (cost): Each environment has a monthly budget alert — ACs: AC-1

## 10. Acceptance criteria

### AC-1: Infrastructure rules hold in every environment
- Covers: REQ-1, NFR-1, NFR-3
- Given the CDK app for dev, staging and production
- When the templates are generated
- Then all resources are in `ap-south-1`, the database is private, encrypted, protected from deletion and keeps at least 7 days of continuous backup in production, every bucket blocks public access, no service references the owner database secret, and each environment has a budget alert
- Test level: unit

### AC-2: A failed migration does not reach users
- Covers: REQ-2, ERR-1
- Given a running staging version and a new commit whose migration fails
- When the pipeline runs
- Then the deployment stops, the previous version still serves requests, and no production step can start
- Test level: integration

### AC-3: Recovery rehearsal
- Covers: E1.AC-10, NFR-2
- Given the staging database with a known last transaction time
- When the team restores it to the latest available point
- Then at most 5 minutes of transactions are missing and the platform serves requests within 4 hours of starting
- Test level: manual

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created to cover E1 NFR-5 and the design's CDK stacks
