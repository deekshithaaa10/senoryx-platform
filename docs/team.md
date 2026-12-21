# Team and module ownership

Four people work at the same time, each on their own modules, from screen to database. Everyone starts with
C2 (common base and stand-ins). The AI interview (X1, then S7) is the last stage and all four build it together.
The four developers are Deekshitha, Suhas, Praneeth and Akhil. Progress is tracked in `Team-Tracker.xlsx`.

## Owners

| Owner | Area | Specs | Services | Background jobs | Shared code | Error codes |
|---|---|---|---|---|---|---|
| Deekshitha | Access, admin and reports | S1, S9, S11 and C1 | `identity-tenant-service`, `reporting-analytics-service` | `dpdp-retention-sweep-worker` | `packages/db-drizzle`, `infra/cdk`, `apps/web layout` | `INC_AUTH_*`, `INC_TENANT_*` |
| Suhas | Jobs and candidates | S2, S3 and S10 | `jobs-questions-service`, `candidates-pipeline-service`, `ats-billing-service` | `jd-resume-parser-worker`, `csv-bulk-import-worker`, `ats-webhook-delivery-worker` | none | `INC_JOB_*`, `INC_CAND_*` |
| Praneeth | Interviews | S4 and S8 | `interviews-room-service` | `post-interview-pipeline`, `reminder-scheduler-worker` | none | `INC_SCHED_*`, `INC_ROOM_*` |
| Akhil | Queue, alerts and Copilot | S5 and S6 | `work-queue-ops-service`, `notification-service`, `llm-router-service`, `prompt-registry-service`, `copilot-agent-service`, `ops-agents-service` | `outbox-relay-worker` | `packages/shared-contracts`, `packages/observability-node`, `packages/observability-python` | `INC_QUEUE_*`, `INC_COMMS_*`, `INC_AI_*`, `INC_SYS_*` |

## Modules by role

A role sees only its own modules. The menu and the API must both check.

| Module | Owner | Recruiter | Organization Admin | Internal Interviewer | External Expert | Candidate | Platform Superadmin | When |
|---|---|---|---|---|---|---|---|---|
| My Profile | Deekshitha |  |  |  |  | yes |  | Main build |
| Settings & Team | Deekshitha |  | yes |  |  |  |  | Main build |
| Reports | Suhas builds it (tasks 43 and 44); Deekshitha owns S9 | yes | yes |  |  |  |  | Main build |
| Activity History | Deekshitha | yes | yes |  |  |  |  | Main build |
| Organizations | Deekshitha |  |  |  |  |  | yes | Main build |
| Overview (platform) | Deekshitha |  |  |  |  |  | yes | Main build |
| Overview (hiring) | Suhas | yes | yes |  |  |  |  | Main build |
| Jobs | Suhas | yes | yes |  |  |  |  | Main build |
| Candidates | Suhas | yes | yes |  |  |  |  | Main build |
| Interviews | Praneeth | yes | yes |  |  |  |  | Main build |
| Assigned Interviews | Praneeth |  |  | yes | yes |  |  | Main build |
| My Interviews | Praneeth |  |  |  |  | yes |  | Main build |
| Availability | Praneeth |  |  | yes | yes |  |  | Main build |
| Interview Room | Praneeth |  |  | yes | yes | yes |  | Main build |
| Feedback after an interview | Praneeth | yes | yes | yes | yes |  |  | Main build |
| Work Queue | Akhil | yes | yes | yes |  |  |  | Main build |
| Alerts & Comms | Akhil | yes | yes | yes | yes |  |  | Main build |
| Copilot | Akhil | yes | yes | yes | yes |  |  | Main build |
| AI Voice and AI Avatar interviews | All four | yes | yes |  |  | yes |  | Last stage |
| Onboarding & KYC | Deekshitha |  |  |  | yes |  |  | After launch |
| Plans & Billing | Suhas |  |  |  |  |  | yes | After launch |
| Earnings | Suhas |  |  |  | yes |  |  | After launch |
| AI Console | Akhil |  |  |  |  |  | yes | After launch |

Suhas builds two tabs inside Settings & Team: ATS now, and Billing after launch.

## Tables

Only the owner writes to a table. Everyone else uses the owner's API or events.

- **Deekshitha:** `organizations`, `tenant_settings`, `users`, `organization_memberships`, `otp_verifications`, `consent_records`, `entity_audit_logs`, `job_scoreboard_configs`, `job_scoreboard_entries`, `saved_reports`, `expert_profiles`, `expert_kyc_documents`
- **Suhas:** `jobs`, `job_documents`, `job_rounds`, `job_labels`, `job_label_links`, `question_bank`, `job_round_questions`, `candidates`, `candidate_documents`, `candidate_merge_logs`, `candidate_import_batches`, `candidate_import_rows`, `applications`, `ats_api_keys`, `ats_webhooks`, `ats_webhook_deliveries`, `expert_payouts`, `plans`, `subscriptions`, `credit_ledger`, `coupons`, `invoices_inr`
- **Praneeth:** `interviews`, `interview_assignments`, `interview_reschedule_logs`, `availability_windows`, `calendar_connections`, `interview_participants`, `interview_device_checks`, `room_media_assets`, `anti_spoof_events`, `whiteboard_sessions`, `whiteboard_revisions`, `interview_transcript_segments`, `interview_bookmarks`, `candidate_room_feedback`, `scorecards`, `scorecard_criteria_ratings`, `ai_interview_reports`
- **Akhil:** `work_queue_tasks`, `work_queue_events`, `alerts`, `notification_rules`, `notification_templates`, `notification_deliveries`, `outbox_events`, `job_dead_letters`, `background_jobs`, `llm_routing_policies`, `ai_provider_usage_logs`, `prompt_templates`, `copilot_sessions`, `copilot_actions`, `skills_taxonomy`, `skill_aliases`, `entity_skill_links`, `document_embeddings`, `ops_agent_runs`, `ai_voice_profiles`

## Stand-ins

Use these until the real part is ready. Never wait for another module.

| What you need | Stand-in | Made by |
|---|---|---|
| Sign-in and roles | A role switcher, like Preview Role in the prototype | Deekshitha |
| Candidate entering the room | A test pass that always lets you in | Deekshitha |
| Jobs, questions and candidates | Sample data loaded into the database | Suhas |
| Interviews, transcripts and scorecards | Sample data loaded into the database | Praneeth |
| AI answers | Saved example answers, returned through the same address the real router will use | Akhil |
| Email, SMS and WhatsApp | Messages are written to a log and never sent | Akhil |

## Rules

- Work only in your own services, workers and `apps/web` module folders.
- Tell the people who use your API before you change it.
- Number database changes from your own range: Deekshitha uses 100–199, Suhas uses 200–299, Praneeth uses 300–399, Akhil uses 400–499.
- Deekshitha and Suhas review each other's work, and so do Praneeth and Akhil.
- Reports (decided 21 December 2026): Suhas builds tasks 43 and 44, the Reports API in `reporting-analytics-service` and the Reports screens, including the PDF export and the date filter. Deekshitha still owns S9 and the scoreboard tables, and reviews this work. Suhas may write to `saved_reports` for these two tasks.
- AI Voice and AI Avatar stay hidden (`ai_interviews` off) until S7 ships.
