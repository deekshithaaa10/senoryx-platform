---
id: S5
title: Shared Work Queue, Multi-Channel Alerts, ATS Engine and Activity Timelines
type: story
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# S5 — Shared Work Queue, Multi-Channel Alerts, ATS Engine and Activity Timelines

## 1. Context
Hiring teams need one shared queue for things that went wrong or need a person, such as an invitation that did not arrive, an interviewer who has not answered or late feedback. They also need alerts and messages by email (Amazon SES), SMS and WhatsApp (Twilio) that go out once. A failed invitation or cancellation is put right or becomes a task for a person (S6). Every other failed message shows as failed in `GET /notification-deliveries`, and nobody is alerted.

S5 is built on the team's shared app, like S2. `work-queue-ops-service` and `notification-service` are TypeScript modules in `services/core-node/`. The background worker in `services/workers/` reads `outbox_events` and a job table in PostgreSQL instead of SQS.

## 2. Scope
### In scope
- The Work Queue: create, assign, claim, release, hand off and complete a task, with one owner at a time and a history of every step.
- Alerts in the app, rules for which message goes out on which channel, and messages to candidates.
- Sending through SES and Twilio, with retries, delivery reports and permission to write to a phone.
### Out of scope
- The ATS API and webhooks (S10), and activity timelines (S11). They were part of S5 once, and the title still names them.
- What happens after an invitation or a cancellation failed: the `delivery_recovery` agent decides (S6).
- When reminders are sent (S8).

## 3. Interfaces (inputs / outputs)
- `GET /work-queue?view=open|mine|completed`, `POST /work-queue` (`{title, detail?, team?, due_hours?, due_at?, assign_to?}`), `POST /work-queue/:id/claim`, `POST /work-queue/:id/release`, `POST /work-queue/:id/handoff` (`{to_user_id, note}`), `POST /work-queue/:id/complete` (`{note?}`). The last four accept `version`, the version the person was looking at.
- `GET /alerts`, `PATCH /alerts/:id/read`, `POST /alerts/read-all`
- `GET /notification-rules`, `PUT /notification-rules/:id`
- `GET /notification-deliveries`, `POST /notification-deliveries/:id/retry`, `POST /notifications/send` (`{candidate_id, channels, subject?, message}`)
- `GET /candidates/:id/whatsapp`, `PUT /candidates/:id/whatsapp` (`{agreed}`)
- For providers: `POST /webhooks/ses-sns`, `POST /webhooks/twilio`
- For platform admins: `GET /internal/whatsapp-templates`, `PUT /internal/whatsapp-templates/:trigger`
- In code, for other services: `queueTask()`, `alert()`, `notify()` and `emit()` in `packages/server-kit/records.ts`

## 4. Data contracts
- Tables: `work_queue_tasks`, `work_queue_events`, `alerts`, `notification_rules`, `notification_templates`, `notification_deliveries`, `phone_permissions`, `outbox_events`, `background_jobs`, `job_dead_letters`.
- `work_queue_tasks.category` is `scheduling_conflict` (an interviewer declined or has not answered, or a candidate asked for another time), `failed_invitation` (no message reached the candidate), `overdue_feedback` (S8), `system_issue` (the agents of S6, for an org admin), `access_review` (every task that a person creates), or `question_review` or `availability_request` (nothing opens these yet).
- `notification_rules` has one row for each of six kinds of message: `candidate_invite`, `reminder_1h`, `invite_bounced`, `scheduling_conflict`, `overdue_feedback` and `scorecard_ready`.
- `queue.task_handed_off` is written when an existing task changes hands. A new task that is created for a teammate writes `queue.task_created` only, and its history shows who gave it to whom.
- Events: `queue.task_created`, `queue.task_claimed`, `queue.task_handed_off`, `comms.message_requested`, `comms.email_bounced`, `comms.sms_failed` (SMS and WhatsApp).
- `notification_deliveries.status` is `queued`, `sent`, `delivered`, `bounced` or `failed`.

## 5. Business rules
- **BR-1**: Only one person owns a task at a time, and only the owner can release, hand off or complete it (`INC_QUEUE_003`) — ACs: AC-1, AC-3
- **BR-2**: Recruiters and org admins create tasks and may assign them to an active recruiter, org admin or internal interviewer of the same company. The teammate gets an alert in the app — ACs: AC-4
- **BR-3**: Interviewers see tasks for interviewers and shared tasks; recruiters also see recruiter tasks; org admins see all. Anyone sees the tasks they own — ACs: AC-3
- **BR-4**: A message that may already have gone out is never sent again. One that certainly did not go out is tried up to 5 times, after 1 minute, 5 minutes, 30 minutes and 2 hours. An SMS or WhatsApp invitation that stands in for a failed email is tried 3 times, within about 6 minutes, so that a person hears about it soon. "Certainly did not go out" means: no connection could be made, SES answered with an error, or Twilio answered HTTP 429 or 503. No answer in time, any other HTTP 5xx from Twilio, and a server that stopped while sending mean that it may have gone out. A message that the provider refuses for good, and a provider that refuses our sign-in, are not tried again. An invitation that may have gone out is passed on to S6 as failed, which may send a new link by phone; the link in the first message then stops working — ACs: AC-5
- **BR-5**: WhatsApp goes only to a person whose yes a recruiter has recorded, and only with wording that WhatsApp approved. Alerts to the team never use WhatsApp — ACs: AC-6
- **BR-6**: STOP on SMS or WhatsApp ends both for that number until the person writes START. A recruiter cannot override it, and a message that is already waiting is held back too. A STOP or START that the person writes counts for every company that knows the number. A STOP also stays when the number is taken off a candidate and added again — ACs: AC-7
- **BR-7**: Every staff member reads only their own alerts. Recruiters and org admins read the rules and the deliveries, send messages, send an invitation again, and record a WhatsApp yes. Only org admins change a rule. Other roles get HTTP 403 `INC_AUTH_002`. A task, alert, rule, delivery or candidate of another company, and another person's alert, return HTTP 404 — ACs: AC-12
- **BR-8**: When a person is suspended or removed, or gets a role that cannot own tasks, their claimed tasks go back to the queue within 5 minutes, each with a `released` row that says why — ACs: AC-15

## 6. Requirements
- **REQ-1**: Claim, release, hand off and complete tasks in one step each, with a row in `work_queue_events` and in `entity_audit_logs` for every step — ACs: AC-1, AC-3
- **REQ-2**: Send email, SMS and WhatsApp in the background through `outbox_events`, each once, and record in `notification_deliveries` what became of it. An alert in the app is saved in `alerts` together with the change that caused it — ACs: AC-2, AC-5
- **REQ-3**: Read the delivery reports of SES and Twilio, and pass a failure on as `comms.email_bounced` or `comms.sms_failed` — ACs: AC-2, AC-8, AC-9
- **REQ-4**: Org admins choose for each of the six kinds in section 4 which channels it uses, and whether an invitation may go by phone when the email fails. Cancellations, team invitations, sign-in codes and messages that a recruiter writes have no rule and always go out on their own channel. Alerts about a task given to a person show in the app only — ACs: AC-10

## 7. Edge cases
- **EC-1**: Two people claim the same task at the same moment: one gets HTTP 200, the other HTTP 409 `INC_QUEUE_001` — ACs: AC-1
- **EC-2**: The same outbox event or background job is handled twice: no second email or SMS goes out — ACs: AC-2
- **EC-3**: The person acts on a task that changed since they loaded it: HTTP 409 `INC_QUEUE_002`, and nothing changes — ACs: AC-3
- **EC-4**: An automatic reply, such as an out-of-office message, is reported by SES as a bounce. It is noted on the delivery and is not a failure, so the interview link keeps working. A full mailbox, or proof from the other mail server, is a failure — ACs: AC-9
- **EC-5**: Reports arrive twice, late or in the wrong order: a message that was delivered does not go back to "sent" — ACs: AC-8
- **EC-6**: No channel that is turned on can reach a candidate with an invitation: one `failed_invitation` task is opened. If the company turned every channel off, none is — ACs: AC-10
- **EC-7**: A text of more than 1,600 characters is refused for SMS with a reason, and is not cut — ACs: AC-11
- **EC-8**: `POST /notification-deliveries/:id/retry` works only for an interview invitation that is `failed` or `bounced`, while the interview is still to come and no newer invitation has gone out. It sends a new link. Otherwise the answer is HTTP 409 and nothing is sent — ACs: AC-13
- **EC-9**: Just before an invitation or reminder leaves, the interview is looked at again. The message is not sent if the interview was cancelled, was moved to another time or has started, or if a newer link was made. The delivery is `failed` and says why, no other channel is tried, and nobody is alerted — ACs: AC-14
- **EC-10**: Claiming, releasing, handing off or completing a task that is already done returns HTTP 409 `INC_QUEUE_001` and changes nothing — ACs: AC-3
- **EC-11**: A background job of a type that the worker does not know is not marked as done. It fails, ends in `job_dead_letters`, and S6.AC-16 applies — ACs: AC-17

## 8. Error handling
- **ERR-1**: A hand-off, release or completion by someone who is not the owner returns HTTP 403 `INC_QUEUE_003` — ACs: AC-1, AC-3
- **ERR-2**: A delivery report without the provider's own signature returns HTTP 401 `INC_AUTH_001` and changes nothing — ACs: AC-8
- **ERR-3**: A due time in the past or more than 30 days ahead, and a teammate who cannot own tasks, return HTTP 400 `INC_SYS_001`, and no task is created — ACs: AC-4

## 9. Non-functional requirements
- **NFR-1** (security): a candidate's private interview link is in no table once its message has gone out or has been given up — ACs: AC-6
- **NFR-2** (privacy): after a candidate is erased, no table of section 4 holds their name, email or phone number, and the permission stored for the number is deleted — ACs: AC-7, AC-16
- **NFR-3** (observability): one W3C `traceparent` is kept from the request through `outbox_events` and `background_jobs` to `notification_deliveries` — ACs: AC-2
- **NFR-4** (retention): rows in `alerts`, `notification_deliveries`, `outbox_events`, `background_jobs` and `job_dead_letters` are deleted once they are older than the company's `retention_days` — ACs: AC-16

## 10. Acceptance criteria

### AC-1: One person gets the task, and every step is kept
- Covers: E1.AC-5, REQ-1, BR-1, EC-1, ERR-1
- Given an unclaimed task T1 (`version = 1`) in Tenant A
- When Recruiter 1 and Recruiter 2 call `POST /work-queue/T1/claim` with `version = 1` at the same moment, the one who did not get it tries to hand it off, and the owner then hands it to Interviewer A
- Then one claim returns HTTP 200 (`version = 2`) and the other HTTP 409 `INC_QUEUE_001`; the hand-off by the other person returns HTTP 403 `INC_QUEUE_003`; `work_queue_events` holds created, claimed and handed off, in that order; `entity_audit_logs` has a row for the claim and for the hand-off; and `outbox_events` has one `queue.task_claimed` and one `queue.task_handed_off`
- Test level: integration

### AC-2: A message goes out once, and a bounce is passed on
- Covers: E1.AC-5, REQ-2, REQ-3, EC-2, NFR-3
- Given email and SMS are turned on for `candidate_invite`
- When an interview is booked, its outbox event and its jobs are handled twice, and a bounce report from SES then arrives
- Then SES and Twilio are each called once, with the same link; both deliveries carry the trace id of the booking request; and the email's delivery is `bounced` and one `comms.email_bounced` event is written. What follows is S6.AC-4
- Test level: integration

### AC-3: Only the owner, and only on the version they saw
- Covers: REQ-1, BR-1, BR-3, EC-3, EC-10, ERR-1
- Given a recruiter task, a shared task, a task that is done, and an interviewer
- When the interviewer lists the tasks, claims the shared one and the recruiter task, completes a task of another person, uses an old `version` on their own, and claims the one that is done
- Then the recruiter task is not listed and cannot be claimed (HTTP 404); completing another person's task returns HTTP 403 `INC_QUEUE_003`; the old version returns HTTP 409 `INC_QUEUE_002`; the task that is done returns HTTP 409 `INC_QUEUE_001`; the shared task is theirs; and the refused calls have changed no task
- Test level: integration

### AC-4: A task can be created for a teammate
- Covers: BR-2, ERR-3
- Given a recruiter, Interviewer A, and a member of Tenant B
- When the recruiter creates a task for Interviewer A due at an exact time; one for the member of Tenant B; one due a minute ago; and one due in 31 days; and Interviewer A tries to create one
- Then the first is owned by Interviewer A, is due at that exact time and gives them one alert; the next three return HTTP 400 and create nothing; and the interviewer gets HTTP 403
- Test level: integration

### AC-5: Retried only when it certainly did not go out
- Covers: REQ-2, BR-4
- Given SMS is turned on
- When Twilio gives no answer, when it is busy (HTTP 429) once, when it refuses the number for good, when the server stops halfway through sending, and when it is busy every time, with the settings of a real server
- Then the first is sent once and marked `failed` with "may or may not"; the second is sent again and ends as `sent`; the third is not tried again and is `bounced` with the reason; the fourth is not sent a second time; and the fifth is tried 5 times, with the next try due 1, 5, 30 and 120 minutes later, or 3 times, 1 and 5 minutes apart, when it stands in for a failed email
- Test level: integration

### AC-6: WhatsApp needs a yes and approved wording
- Covers: BR-5, NFR-1
- Given WhatsApp is turned on for `candidate_invite`
- When an interview is booked for a person without a recorded yes, for one with a yes before the wording is approved, and for one with a yes after it is; a recruiter sends free text by WhatsApp; an alert goes to a team member with a phone; and every try to send one more invitation fails
- Then only the third booking sends a WhatsApp message, with the approved template; the free text returns HTTP 400; the alert uses no WhatsApp; and the private link of any of these invitations, also of the one that was given up, is found in none of `outbox_events`, `background_jobs`, `job_dead_letters` and `notification_deliveries`
- Test level: integration

### AC-7: STOP is respected
- Covers: BR-6, NFR-2
- Given a candidate of Tenant A who agreed to WhatsApp, and whose number Tenant B knows too
- When they write "Stop.", a recruiter writes to them by SMS and records a new yes, a message was already waiting, the recruiter changes the number and changes it back, they write "start", and they are later erased
- Then nothing is sent after the STOP by either company, also not after the number was changed back; the recruiter gets HTTP 400 and HTTP 409; after START an SMS goes out again; and after the erasure `phone_permissions` has no row for the number
- Test level: integration

### AC-8: Only real delivery reports count
- Covers: REQ-3, EC-5, ERR-2
- Given a sent email and a sent SMS
- When reports arrive with no signature, a forged one, and a certificate address that is not Amazon's; then real ones, "delivered" before "sent"
- Then the first three return HTTP 401 `INC_AUTH_001`, change nothing and fetch nothing from another address; and after the real ones both messages are `delivered`
- Test level: integration

### AC-9: An out-of-office reply is not a failure
- Covers: REQ-3, EC-4
- Given three delivered invitations
- When SES reports an automatic reply for the first, a full mailbox for the second, and a bounce with proof from the other server for the third
- Then the first keeps its status and its link still opens, with no SMS and no task; and the other two are `bounced` and pass on `comms.email_bounced`
- Test level: integration

### AC-10: The company's rules decide the channels
- Covers: REQ-4, EC-6
- Given an org admin, a recruiter, and candidates without a WhatsApp yes
- When the recruiter changes a rule; the org admin leaves only WhatsApp on for `candidate_invite` and an interview is booked; and the org admin turns every channel off and another is booked
- Then the recruiter gets HTTP 403; the first booking sends nothing and opens one `failed_invitation` task; and the second sends nothing and opens none
- Test level: integration

### AC-11: A text that is too long is refused
- Covers: EC-7
- Given a candidate with a phone number
- When a recruiter sends 1,601 characters by SMS
- Then the answer is HTTP 400 and names the limit, and nothing is sent
- Test level: integration

### AC-12: Each role and each company sees only its own
- Covers: BR-7
- Given tasks, alerts, rules, deliveries and candidates of Tenant A, an internal interviewer of Tenant A, and a recruiter of Tenant B
- When the interviewer calls each address in section 3 that is for recruiters and org admins, a recruiter of Tenant A changes a rule and marks a colleague's alert as read, and the recruiter of Tenant B calls each address with the ids of Tenant A
- Then the interviewer gets HTTP 403 `INC_AUTH_002` each time; the rule change returns HTTP 403 and the colleague's alert HTTP 404; Tenant B's lists hold nothing of Tenant A, and every id returns HTTP 404; and nothing has changed
- Test level: integration

### AC-13: "Send again" only when it helps
- Covers: EC-8
- Given failed invitations for an interview that is still to come, for a cancelled one, for a finished one and for one that has had a newer invitation since; a delivered invitation; and a failed message of another kind
- When a recruiter calls `POST /notification-deliveries/:id/retry` for each
- Then only the first sends an invitation with a new link; each of the others returns HTTP 409, sends nothing, and the link that worked before still opens
- Test level: integration

### AC-14: An old message does not go out late
- Covers: EC-9
- Given SES is busy, and an invitation or reminder is waiting for three interviews
- When the first interview is cancelled, the second is moved, the start of the third passes, and SES then works again
- Then none of the waiting messages is sent; each delivery is `failed` and says why; no SMS, task or alert follows; and the message with the new time of the second interview is sent once
- Test level: integration

### AC-15: The tasks of a person who leaves go back
- Covers: BR-8
- Given three recruiters who each own a task
- When an org admin suspends the first, removes the second and makes the third an external expert, and 5 minutes pass
- Then the three tasks are open with no owner, each has one `released` row that says why, and another recruiter can claim them
- Test level: integration

### AC-16: Old and erased data goes
- Covers: NFR-2, NFR-4
- Given a candidate with a task, notes on it, an alert, sent messages and one message that was given up, and rows older than the company's `retention_days`
- When an org admin erases the candidate, and the daily clean-up then runs
- Then no table of section 4 holds the name, email or phone number; the old rows are gone; and newer rows of other people are still there
- Test level: integration

### AC-17: An unknown job is not lost
- Covers: EC-11
- Given a row in `background_jobs` whose type the worker does not know
- When the worker runs
- Then the job is not `completed`, and one row in `job_dead_letters` names its type
- Test level: integration

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created
- 2026-12-02: moved the ATS API and webhooks to S10, and activity timelines to S11. The numbers of the remaining items are unchanged, so there are gaps.
- 2026-12-14: revised to match the team's shared app and what was built. A job table instead of SQS; `PUT /notification-rules/:id`. AC-2 follows E1.BR-5: a bounce is passed on, and the `delivery_recovery` agent (S6.AC-4) tries another channel before it opens a task, instead of S5 always opening one. New: creating and assigning tasks (AC-4), retries (AC-5), WhatsApp permission (AC-6), STOP (AC-7), signed reports (AC-8), automatic replies (AC-9), rules (AC-10) and long texts (AC-11).
- 2026-12-14: revised after critique F-1 to F-21. New: who may do what (BR-7, AC-12), sending again (EC-8, AC-13), a last look at the interview before sending (EC-9, AC-14), tasks of people who leave (BR-8, AC-15), retention and erasure (NFR-2, NFR-4, AC-16), finished tasks (EC-10) and unknown jobs (EC-11, AC-17). The wording of the other rules was made exact. The code is brought in line with every criterion in the build stage. Open: F-8 in part, F-10, F-13, F-18 and F-21.
