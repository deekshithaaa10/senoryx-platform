---
item: S5
spec: sdd/specs/S5-shared-work-queue-multi-channel-alerts-ats-engin.md
critiqued: 2026-12-22
---

# Spec critique — S5

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
> Severity: critical = would ship a wrong or unsafe system · high = likely defect or untestable AC ·
> medium = ambiguity a careful engineer would ask about · low = wording/clarity.

### F-1 [high] The spec does not say who may use most of its addresses, or what another company sees
- Category: missing_edge_case
- Where: section 3, BR-2, BR-3
- Problem: BR-2 and BR-3 give roles for tasks, and REQ-4 says who changes a rule. Nothing says who may read alerts, rules and the delivery list, send a message, send an invitation again, or record a WhatsApp yes. No AC has another company's user claim or read a task, an alert or a delivery. The only case is AC-4, which assigns a task to a member of Tenant B. One answer also differs from E1: marking another person's or another company's alert as read returns HTTP 200 and changes nothing, while E1.AC-1 asks for HTTP 404 for a record of another company.
- Evidence: the code has rules that the spec leaves out: services/core-node/notification-service.ts:14-15, 30-32, 42, 46, 59, 94, 99 (alerts for every staff role, the rest for recruiters and org admins, changing a rule for org admins only). HTTP 200 for another person's alert: notification-service.ts:21-24. tests/platform.test.ts:111-128 checks the rows of every table in the database, and the addresses of jobs, candidates, rounds and timelines, but no address of S5.
- Suggested fix: add "BR-7: Every staff member reads their own alerts. Recruiters and org admins read rules and deliveries, send messages and record a WhatsApp yes. Only org admins change rules. Other roles get HTTP 403 `INC_AUTH_002`. A task, alert, rule, delivery or candidate of another company returns HTTP 404." Add AC-12 that calls each address as an interviewer and as a recruiter of Tenant B.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. BR-7 and AC-12; another person's alert now returns HTTP 404.
- Accepted by:

### F-2 [high] "Send again" sends an invitation for an interview that is cancelled or over
- Category: missing_edge_case
- Where: section 3 (`POST /notification-deliveries/:id/retry`)
- Problem: no rule or AC says what this address does. In the code it makes a new link and sends "Here is your interview link again" whatever the state of the interview. A recruiter who presses the button on an old failed delivery invites a candidate to a cancelled or finished interview. It also replaces the link that works when a newer invitation has already arrived.
- Evidence: notification-service.ts:46-57 checks only the delivery's status and kind. `sendInvite` (interviews-room-service.ts:104-128) does not look at the interview's status. The other address for the same job does: `POST /interviews/:id/resend-invite` returns HTTP 409 (interviews-room-service.ts:212). The button is shown for every failed invitation (apps/web/app/(app)/alerts/page.tsx:35). No test calls the retry address.
- Suggested fix: add "EC-8: Only a failed or bounced interview invitation can be sent again, with a new link, and only while the interview is still to come and no newer invitation has gone out. Otherwise the answer is HTTP 409 and nothing is sent." Add an AC with a cancelled interview, a finished one, a delivered message, a message of another kind, and one that may be sent again.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. EC-8 and AC-13.
- Accepted by:

### F-3 [high] A message that is being retried still goes out after its interview was cancelled, moved or has started
- Category: missing_edge_case
- Where: BR-4, AC-5
- Problem: BR-4 allows up to 5 tries over 2 hours 36 minutes. Before each try the worker checks STOP and the WhatsApp rules, but not the interview. If SES or Twilio is down for a while, a candidate can get "You have been invited" after the cancellation, or an invitation with the old time and a link that no longer opens after a move. A one-hour reminder can arrive after the interview has ended. This is against S8.EC-3: "never for a cancelled or moved interview's old time".
- Evidence: services/workers/index.ts:76-99 (no look at the interview) and :44 (waits of 60, 300, 1,800 and 7,200 seconds). Cancelling and moving leave waiting jobs as they are: interviews-room-service.ts:158-206.
- Suggested fix: add "EC-9: Just before a message about an interview leaves, the interview is looked at again. An invitation or reminder is not sent if the interview was cancelled, moved to another time, or has started, or if a newer link was made. The delivery says why, and it does not count as a failure." Add an AC: the provider is busy, the interview is cancelled or moved, the provider comes back, and the old message is not sent.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. EC-9 and AC-14.
- Accepted by:

### F-4 [high] A task stays stuck when its owner leaves the company
- Category: missing_edge_case
- Where: BR-1
- Problem: only the owner can release, hand off or complete a task, and nobody else can take it. When an org admin removes or suspends the owner, or gives them a role without the Work Queue, the task stays claimed until another module happens to close it. It also hides new problems: while a `failed_invitation` task of an interview is claimed, a later failed invitation for it opens no new task and sends no alert.
- Evidence: work-queue-ops-service.ts:87-93 (owner only, org admins included) and :66-68 (only an open task can be claimed). identity-tenant-service.ts:220-237 changes the member and leaves their tasks. No code outside the Work Queue changes the owner of a task. Hiding: ops-agents-service.ts:93-99, interviews-room-service.ts:119-121.
- Suggested fix: add "BR-8: When a person is suspended, removed, or gets a role that cannot own tasks, their claimed tasks go back to the queue, each with a `released` row that says why." or "An org admin can release any claimed task." Add an AC for it.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. BR-8 and AC-15: the tasks go back to the queue by themselves.
- Accepted by:

### F-5 [medium] "Never sent again" is not true for an invitation with an unknown outcome
- Category: contradiction
- Where: BR-4, AC-5
- Problem: when SES does not answer, the email may have arrived. The code does not send the email again, but it counts it as failed and `delivery_recovery` then sends a new link by SMS. The candidate can have two messages, and the link in the email no longer opens. BR-4 and AC-5 do not say this, and S6.AC-4 speaks only of a bounce.
- Evidence: workers/index.ts:84 and :95-97 (gives up at once), :66-69 (passes it on as failed), interviews-room-service.ts:105-109 (a new link replaces the old one). README.md:169 does say it: "invitations go to the automatic recovery instead".
- Suggested fix: add to BR-4: "An invitation that may or may not have gone out is handed to `delivery_recovery` (S6), which may send a new link by phone. The link in the first message then stops working." If that is not wanted, the first link has to stay valid.
- Status: resolved
- Resolution: BR-4 says that such an invitation is passed on to S6 and that the first link stops working.
- Accepted by:

### F-6 [medium] Only a failed invitation tells somebody
- Category: conflict_with_current_behaviour
- Where: section 1, section 2 (out of scope)
- Problem: section 1 says messages "tell somebody when they fail". That is true for interview invitations only. A failed cancellation, reminder, recruiter's message or team invitation is seen only by a person who opens the delivery list. The out-of-scope line gives S6 the failed invitations, so no story owns the others. See S6 F-3.
- Evidence: ops-agents-service.ts:52-54 records `skipped_policy` for every other kind. tests/queue-copilot.test.ts:215-217.
- Suggested fix: decide it together with S6 F-3, then write in section 1 which failures tell a person and how. For the others: "it shows as failed in `GET /notification-deliveries`, and nobody is alerted".
- Status: resolved
- Resolution: Decided with S6 F-3: section 1 says which failures become a task and that the others only show in the delivery list.
- Accepted by:

### F-7 [medium] AC-3 cannot be true as it is written
- Category: testability
- Where: AC-3
- Problem: the interviewer "claims tasks" and then uses an old version on one they own, so at least one claim worked. Then says "no task has changed". A claim changes the owner, the status and the version.
- Evidence: AC-3; work-queue-ops-service.ts:66-68.
- Suggested fix: "the shared task is theirs after the claim, and the three refused calls have changed no task".
- Status: resolved
- Resolution: AC-3 reworded.
- Accepted by:

### F-8 [medium] BR-6 and NFR-2 do not say which wins, or how far a STOP reaches
- Category: contradiction
- Where: BR-6, NFR-2, AC-7
- Problem: BR-6 says STOP holds "until the person writes START". NFR-2 deletes the stored permission, with the STOP in it, when the candidate is erased. The spec does not say what is true if the same number comes back later. It also does not say whether STOP and START count for one company or for every company that knows the number.
- Evidence: BR-6 and NFR-2. In the code a STOP or START that the person writes counts in every company that knows the number (notification-service.ts:113-123), and a STOP that Twilio reports on a failed message counts only for that message's company (:133-134).
- Suggested fix: add to BR-6: "A STOP or START from the person counts for every company that knows the number", and state what happens to a STOP when the candidate is erased and added again. The privacy owner should decide the second part.
- Status: open
- Resolution: Partly done: BR-6 says that a STOP or START counts for every company that knows the number. What happens to a STOP when the candidate is erased and added again waits for the privacy owner.
- Accepted by:

### F-9 [medium] "Each kind of message" is not a list, and some kinds have no rule
- Category: ambiguity
- Where: REQ-4, AC-10
- Problem: rules exist for six kinds: `candidate_invite`, `reminder_1h`, `invite_bounced`, `scheduling_conflict`, `overdue_feedback` and `scorecard_ready`. The cancellation email, the team invitation, a recruiter's own message and the task and hand-off alerts have none. A company that turns every channel off for candidates still sends the cancellation by email.
- Evidence: db/migrations/001_initial_schema.sql:857; interviews-room-service.ts:197-203 (always email); identity-tenant-service.ts:208; notification-service.ts:77; work-queue-ops-service.ts:53 and :114 (no trigger, so no rule).
- Suggested fix: list the six kinds in REQ-4 and add: "Cancellations, team invitations, sign-in codes and messages that a recruiter writes always go out on their own channel. Alerts about a task given to a person show in the app only."
- Status: resolved
- Resolution: The six kinds are in section 4, and REQ-4 names what has no rule.
- Accepted by:

### F-10 [medium] The settings of a new company are not in the spec, and they cost money
- Category: nfr_gap
- Where: REQ-4
- Problem: a new company starts with SMS and WhatsApp on for invitations and reminders, SMS on for the alert about a failed invitation, and the phone fallback on. Each SMS is paid for. The spec does not say that this is intended, so nobody can review it and no AC protects it.
- Evidence: identity-tenant-service.ts:300-304; `fallback_enabled` is TRUE by default (db/migrations/400_queue_alerts_copilot.sql:26).
- Suggested fix: add a table to section 4 with the starting channels of each kind and of the fallback, and check it in AC-10 for a company that was just created.
- Status: open
- Resolution: Waits for a product decision on the starting settings.
- Accepted by:

### F-11 [medium] BR-4 does not say which answers mean "certainly did not go out"
- Category: ambiguity
- Where: BR-4, AC-5
- Problem: the two providers are treated differently for the same kind of answer. Any HTTP 5xx from SES counts as not sent and is tried again. From Twilio only 429 and 503 do, and any other 5xx counts as "may have gone out". A developer cannot tell from the spec which one is meant.
- Evidence: packages/server-kit/senders.ts:53 (SES: every answer with an HTTP status) and :95-96 (Twilio).
- Suggested fix: list it in BR-4. For example: "Certainly not sent: no connection could be made, HTTP 429, and HTTP 503. Refused for good: the provider names a fault of the address or the number. Everything else may have gone out." If SES is meant to differ, give the reason.
- Status: resolved
- Resolution: BR-4 lists the answers for each case, as built. SES differs because an error answer from SES means that the email was not accepted.
- Accepted by:

### F-12 [medium] The retry times of BR-4 are in no acceptance criterion
- Category: testability
- Where: BR-4, AC-5
- Problem: BR-4 promises 5 tries after 1, 5, 30 and 120 minutes, and 3 tries in about 6 minutes for the phone fallback. AC-5 checks neither the numbers nor the times. The tests set every waiting job to "now", and on a developer's computer the waits are 2, 4, 8 and 16 seconds, so a wrong value for the real server would not be noticed.
- Evidence: workers/index.ts:43-44; tests/real-providers.test.ts:142 and :205. The counts are tested (:261 and :270), the waits are not.
- Suggested fix: add to AC-5: "a message that is refused with HTTP 429 every time is tried 5 times, with the next try due 1, 5, 30 and 120 minutes later; a phone fallback is tried 3 times, 1 and 5 minutes apart; on settings of a real server".
- Status: resolved
- Resolution: AC-5 checks the number of tries and the waits, with the settings of a real server.
- Accepted by:

### F-13 [medium] Parts of AC-2 and AC-3 that no existing test proves
- Category: testability
- Where: AC-2, AC-3
- Problem: (a) AC-2 wants both deliveries to carry the trace id of the booking request. The trace is tested for a message that a recruiter writes, not for a booking. (b) AC-3 wants a recruiter task to be missing from the interviewer's list and to return HTTP 404 on a claim. No test lists or claims a recruiter task as an interviewer.
- Evidence: tests/real-providers.test.ts:214-219 (counts and link only); tests/queue-copilot.test.ts:127-138 (`/notifications/send`) and :108-125 (a shared task).
- Suggested fix: keep both lines in the ACs and add the two checks in the test stage.
- Status: resolved
- Resolution: Both lines stay in the ACs. Checked on 2026-12-21 that both checks exist and pass: (a) tests/real-providers.test.ts, "S5.AC-2 a booked interview sends one email and one SMS…", checks that both deliveries carry the trace id of the booking request; (b) tests/s5-s6-rules.test.ts, "S5.AC-3 only the owner…", checks that an interviewer does not see the recruiter task and gets HTTP 404 when claiming it.
- Accepted by:

### F-14 [medium] In-app alerts do not go through the outbox and are not in the delivery list
- Category: conflict_with_current_behaviour
- Where: REQ-2
- Problem: REQ-2 says email, SMS, WhatsApp and in-app alerts are all sent in the background through `outbox_events` and recorded in `notification_deliveries`. An in-app alert is written straight to `alerts` in the same transaction and has no delivery row.
- Evidence: packages/server-kit/records.ts:53-57.
- Suggested fix: "Send email, SMS and WhatsApp in the background through `outbox_events`, each once, and record in `notification_deliveries` what became of it. An in-app alert is saved in `alerts` together with the change that caused it."
- Status: resolved
- Resolution: REQ-2 reworded.
- Accepted by:

### F-15 [medium] AC-1 covers E1.AC-5 but leaves out two of its results
- Category: testability
- Where: AC-1, REQ-1
- Problem: E1.AC-5 also wants an `entity_audit_logs` record for the timeline and an outbox event for the claim. S5 asks for neither, so this AC can pass while E1.AC-5 fails. The code does both, and the test of S5.AC-1 checks neither.
- Evidence: E1.AC-5; work-queue-ops-service.ts:75-76 and :84; tests/queue-copilot.test.ts:108-125. The timeline part is checked only in tests/platform.test.ts:258-259.
- Suggested fix: add to Then: "one `entity_audit_logs` row for each step, and one `queue.task_claimed` and one `queue.task_handed_off` event in `outbox_events`".
- Status: resolved
- Resolution: Added to REQ-1 and AC-1.
- Accepted by:

### F-16 [medium] Nothing says what happens to a task that is already done
- Category: missing_edge_case
- Where: ERR-1, EC-1
- Problem: releasing, handing off or completing a finished task returns HTTP 409 with `INC_QUEUE_003`. ERR-1 and the shared error list say that this code is HTTP 403. Claiming a finished task returns `INC_QUEUE_001`, which means "already claimed by another teammate".
- Evidence: work-queue-ops-service.ts:90 and :73; packages/shared-contracts/error-codes.json (`INC_QUEUE_003`: 403).
- Suggested fix: add "EC-10: Any step on a finished task returns HTTP 409 and changes nothing", with one code for it, and change the error list or the code so that each code has one HTTP status.
- Status: resolved
- Resolution: EC-10 and AC-3: HTTP 409 `INC_QUEUE_001` for every step on a finished task, so each code has one HTTP status.
- Accepted by:

### F-17 [medium] A background job of an unknown type is marked as done
- Category: missing_edge_case
- Where: section 1 (the job table), section 4 (`background_jobs`)
- Problem: the database allows 12 job types, and the worker knows 3. A job of any other type is marked `completed` although nothing was done. S3 may use this table to start scoring, and other modules may follow. If such a job is added before its code is there, the work is lost and no log line, dead letter or agent shows it. It also weakens S6.AC-16: the test restarts an `index_rag_embedding` job, which has no code behind it.
- Evidence: workers/index.ts:56-57 (`handlers[job.job_type]?.(job)`), :75-124 (the three types); 400_queue_alerts_copilot.sql:17-20; tests/queue-copilot.test.ts:245-250; S3 section 4 ("a `score_application` job type").
- Suggested fix: add "EC-11: A job of a type that the worker does not know is not marked as done. It fails, ends in `job_dead_letters`, and an admin is told (S6.AC-16)."
- Status: resolved
- Resolution: EC-11 and AC-17.
- Accepted by:

### F-18 [medium] S10 expects an alert from this story that S5 does not mention
- Category: contradiction
- Where: section 3, section 4
- Problem: S10.ERR-2 says that S10's worker writes `ats.webhook_failed` and that `notification-service` turns it into an in-app alert for the org admins. S5 does not list the event or the alert. Today the webhook worker writes the alert itself and the event does not exist. Two developers could each think that the other one builds it.
- Evidence: S10 section 4 (dependencies, Akhil) and S10.ERR-2; workers/index.ts:120; `ats.webhook_failed` is not in packages/shared-contracts/events.json.
- Suggested fix: agree it with Suhas, then either add "reads `ats.webhook_failed` and alerts the org admins" to sections 3 and 4 of S5, or write that S10's worker calls `alert()` itself.
- Status: resolved
- Resolution: S5 reads `ats.webhook_failed` and alerts the org admins (REQ-5, BR-9, EC-12, AC-18). S10's worker writes the event and stops alerting by itself. S10 already describes it this way (S10.ERR-2).
- Accepted by:

### F-19 [low] Task categories are not listed, and a person's own task gets a strange one
- Category: ambiguity
- Where: section 4, BR-2
- Problem: the table has seven categories, and S6, S8 and Copilot depend on some of them. The spec does not list them. Every task that a person creates is saved as `access_review`.
- Evidence: 400_queue_alerts_copilot.sql:22-23; work-queue-ops-service.ts:45.
- Suggested fix: list the categories in section 4 with what opens each one, and either add one for tasks that people create or say that `access_review` is used for them.
- Status: resolved
- Resolution: Section 4 lists the categories and says that `access_review` is used for tasks that people create.
- Accepted by:

### F-20 [low] Giving away a new task and handing over an existing one write different events
- Category: ambiguity
- Where: section 4, AC-4
- Problem: creating a task for a teammate writes a `handed_off` row in `work_queue_events`, but no `queue.task_handed_off` event. Handing over an existing task writes both. Whoever reads the events would miss the first kind.
- Evidence: work-queue-ops-service.ts:52-54 and :115.
- Suggested fix: say in section 4 when `queue.task_handed_off` is written, and check it in AC-4.
- Status: resolved
- Resolution: Section 4 says when the event is written.
- Accepted by:

### F-21 [low] The owner list does not have the new tables
- Category: scope
- Where: section 4 (and S6 section 4)
- Problem: docs/team.md says who owns each table. `phone_permissions` (S5) and `ai_models`, `ai_circuits` and `ai_tenant_policies` (S6) are missing.
- Evidence: docs/team.md:55.
- Suggested fix: add the four tables to Akhil's line in docs/team.md.
- Status: open
- Resolution: docs/team.md belongs to the lead.
- Accepted by:

### F-22 [medium] The event that S5 reads is not the event that S10 promises
- Category: contradiction
- Where: section 4 (`ats.webhook_failed`), BR-9
- Problem: four points differ, and S10 is about to be approved without them. (a) S10's event has no `host`. If S10 is built as written, the alert never says which address failed, although today's alert does, and S5 may not read S10's table for it. (b) S10 gives no key names for this payload. If it writes `webhookId`, the alert has no webhook, and the rule about unread alerts finds nothing to compare. (c) S10 sets `disabled = true` on "that event", the 20th. Deliveries that were already waiting for a retry can still give up after it. S5 can be read as true or false for those, and with false the admin gets a `warning`, which stands for "still on", after the webhook was turned off. (d) S10 says that a `webhook.test` delivery never raises an alert, but not whether it writes the event. S5 alerts on every event that arrives.
- Evidence: S10 section 3 (line 51) and S10.AC-17 (line 252) list webhook id, delivery id, event type and `disabled` only; S10.ERR-2 (line 120); S10.REQ-3 (line 109) cancels waiting deliveries only when a webhook is paused or deleted; services/workers/index.ts:175 (today's alert names the host); docs/team.md, "Tables" (`ats_webhooks` is Suhas's, others use the owner's API or events).
- Suggested fix: ask Suhas to put the same line in S10 section 3 before it is approved: "`ats.webhook_failed` for the aggregate `webhook`, payload `{ webhook_id, delivery_id, event_type, host, disabled }`. `disabled` is true on every event written while S10 has the webhook turned off. A `webhook.test` delivery writes no such event." Make `host` required in S5 too. Add to BR-9: "An event with `event_type = "webhook.test"` adds no alert", and a case for it in AC-18.
- Status: resolved
- Resolution: Section 4 has the exact payload, with `host`. `disabled` is true on every event written while S10 has the webhook turned off, and a `webhook.test` delivery writes no such event. BR-9 also ignores `webhook.test`. Suhas is asked to put the same line in S10.
- Accepted by:

### F-23 [medium] Only S5 says that S10 must remove today's alert, so admins may get two
- Category: scope
- Where: section 4 ("S10 removes that alert when it starts to write the event")
- Problem: this gives Suhas a task that S10 does not list. S10 even says that its worker is only a placeholder, so its author may not know that the alert exists. If S10 adds the event and leaves the old line, each admin gets two alerts for one failure. BR-9 does not stop this, because the old alert is `critical` and the new one is a `warning`. An existing test also requires the old `critical` alert, so it has to change in the same step.
- Evidence: services/workers/index.ts:175; S10 section 1 (line 17, "placeholders") and section 4 (lines 86-90, no mention of the alert); tests/platform.test.ts:415.
- Suggested fix: ask Suhas to add to S10 section 4: "In the change that starts to write `ats.webhook_failed`, S10 removes the direct `alert()` call from the webhook job and updates its test in tests/platform.test.ts." Add to S5 section 4: "S5's part is live before S10 writes the first event", because the outbox marks an event that nobody reads as published.
- Status: resolved
- Resolution: Section 4 says that S5 is live first, and that S10 removes the old alert and changes its test in the change that starts to write the event. Suhas is asked to add this to S10.
- Accepted by:

### F-24 [medium] An old unread alert hides a new failure
- Category: missing_edge_case
- Where: BR-9
- Problem: the rule has no time limit and leaves the old alert as it is. An admin has an unread `warning` from three weeks ago about `interview.completed`. The webhook was repaired, and today it fails for `scorecard.submitted`. The admin gets nothing new: the number on the bell stays the same, and the list still shows the old event type and "3 weeks ago". The same happens with `critical`: a colleague turns the webhook on again, S10 turns it off a second time, and the first admin only sees the old alert. S10 sends no old events when a webhook is turned on again, so what is missed in that time stays missing until someone notices.
- Evidence: BR-9; services/core-node/notification-service.ts:18-19 (the number of unread alerts, and the order by `created_at`); apps/web/app/(app)/alerts/page.tsx:28 (shows the alert's age); S10.ERR-2 ("resends nothing").
- Suggested fix: replace the last sentence of BR-9 with: "An admin who still has an unread alert of the same severity about the same webhook gets no second one. That alert is brought up to date instead: it names the newest event type and gets the new time, so it moves to the top of the list." Check the text and the time in AC-18.
- Status: resolved
- Resolution: Akhil chose on 2026-12-22 that every delivery that gives up adds its own alert, also while an earlier one is unread (BR-9). So an old alert hides nothing. AC-18 checks it.
- Accepted by:

### F-25 [medium] One event that cannot be handled would stop the outbox for every company
- Category: missing_edge_case
- Where: EC-12
- Problem: EC-12 promises that the other events go on only for two harmless cases: the event is handled twice, or there is no admin. The relay reads up to 100 events of all companies in one transaction. If saving the alert fails, for example because `webhook_id` is not a valid id, the whole batch is rolled back. The same events are read again one second later, and it fails again. Until someone repairs the row, no invitation, reminder or webhook leaves for any company. This is unlikely, but the event comes from a module that is not built yet, and the effect is large.
- Evidence: services/workers/index.ts:19-53 (one transaction, no protection for each event) and :253 (every second); packages/server-kit/db.ts:50-52 (rollback); db/migrations/001_initial_schema.sql:840-851 (`alerts.entity_id` is a UUID).
- Suggested fix: add to EC-12: "An `ats.webhook_failed` event that cannot be turned into an alert is written to the log with its id and adds no alert. The other events of the same batch go on as usual." Add to AC-18: an event with `webhook_id = "x"` and, after it in the same batch, an invitation of Tenant B, which is still sent.
- Status: resolved
- Resolution: Solved by leaving out what can fail: the webhook's id comes from `aggregate_id`, which the database checks, and the words from the payload may be missing (EC-12). AC-18 has an event with an empty payload in one batch with others.
- Accepted by:

### F-26 [medium] AC-18 does not prove EC-12, or that the alert opens Settings
- Category: testability
- Where: AC-18, EC-12, BR-9
- Problem: (a) "the outbox is relayed twice" does not handle the event twice, because the second run skips events that are already published. (b) Even if it did, the unread alert would hide a mistake. If the admin has read the alert in between, BR-9 asks for a second one and EC-12 forbids it. (c) No company without an active org admin is in the AC, and no other event waits in the outbox, so the rest of EC-12 is not tested. (d) An integration test calls the API, and an alert row has no link. The page decides what opens, from `entity_type`, and the spec does not name that type. Today's type, `integration`, opens nothing.
- Evidence: services/workers/index.ts:21 (`published_at IS NULL`); tests/real-providers.test.ts:218 (sets `published_at` back to NULL to handle an event twice); apps/web/app/(app)/alerts/page.tsx:10 and :26; services/workers/index.ts:175.
- Suggested fix: change EC-12 to "The same event never adds a second alert for a person, also when they have read the first one". Change AC-18 to: "the first event is handled, A1 reads the alert, and the same event is marked as not published and handled again: no alert is added". Add a Tenant C whose only org admin is suspended, with another event after it that is still handled. Add to BR-9: "The alert is saved with `entity_type = "integration"` and the webhook's id", check both in AC-18, and check the link on the page in a separate step.
- Status: resolved
- Resolution: EC-12 says why one event gives one alert: the alerts are saved in the transaction that marks the event as published. Because every failure has its own alert, BR-9 and EC-12 no longer contradict each other. AC-18 relays the outbox twice at the same moment and once more, has a company without an active org admin and another event in the same batch, and checks `entity_type` and the link. BR-9 names the `entity_type`.
- Accepted by:

### F-27 [low] AC-19 will fail when S10 is finished
- Category: contradiction
- Where: AC-19, section 4
- Problem: AC-19 requires `ats.webhook_requested` in the event list. S10 asks S5 to remove that name, and section 4 says that it stays only until S10 no longer writes it. When S10 is done and the name is removed, the test of AC-19 fails although everything is right. The spec also does not say who removes it.
- Evidence: S10 section 4 (line 87, "removing `ats.webhook_requested` from `events.json`", and line 70); services/core-node/ats-billing-service.ts:99 (the only place that writes it today).
- Suggested fix: take `ats.webhook_requested` out of AC-19, and write in section 4: "Akhil removes `ats.webhook_requested` in the change in which S10 stops writing it."
- Status: resolved
- Resolution: `ats.webhook_requested` is out of AC-19. Section 4 says that Akhil removes it when S10 stops writing it.
- Accepted by:

### F-28 [high] The worker function on AWS can be stopped in the middle of a send
- Category: missing_requirement
- Where: BR-10; infra/cdk/lambda/worker.ts:18-25
- Problem: a limit of 10 seconds for one run does not help when the function has less time than that left. The function belongs to C1.
- Suggested fix: keep enough time free in the function, and say who decides that.
- Status: resolved
- Resolution: Section 2 says that C1 decides how much time must be left, and `runJobs()` takes the time it may use. Akhil tells Deekshitha.
- Accepted by:

### F-29 [medium] A webhook that is sent again by hand would still go before messages
- Category: conflict_with_current_behaviour
- Where: BR-10, AC-21; services/core-node/ats-billing-service.ts:107
- Problem: that address writes its job itself, with the same priority as a message.
- Suggested fix: decide the order by the type of the job when it is taken.
- Status: resolved
- Resolution: BR-10 and AC-21 name this case.
- Accepted by:

### F-30 [medium] One failed save would give up a message that the provider took
- Category: missing_edge_case
- Where: BR-4, AC-20
- Problem: the invitation arrived, but S6 would replace its link.
- Suggested fix: save the same result once more before giving up.
- Status: resolved
- Resolution: BR-4 says "also not on a second try", and AC-20 has a text whose result is saved on the second try.
- Accepted by:

### F-31 [medium] "Due" and the longest wait could be read in two ways
- Category: ambiguity
- Where: BR-10
- Problem: a message becomes a job only when the outbox is read, so it can wait longer than for the running job.
- Suggested fix: speak of the job of a message, and give the longest wait.
- Status: resolved
- Resolution: BR-10 has this wording.
- Accepted by:

### F-32 [medium] The interview page has the same button
- Category: missing_edge_case
- Where: EC-8; services/core-node/interviews-room-service.ts:208
- Problem: `POST /interviews/:id/resend-invite` also answers HTTP 200 when no channel can reach the person. It belongs to S4, and S6.AC-9 relies on it.
- Suggested fix: say that EC-8 does not cover it yet.
- Status: resolved
- Resolution: EC-8 says so. Akhil tells Praneeth.
- Accepted by:

### F-33 [low] The email to a platform admin has no delivery
- Category: contradiction
- Where: BR-4; services/workers/index.ts:146
- Problem: "never sent again" cannot hold for it.
- Suggested fix: limit the rule to messages with a delivery.
- Status: resolved
- Resolution: BR-4 says so. A second email to the people who run the platform does no harm, and a lost one would.
- Accepted by:

### F-34 [low] AC-22 did not say whether SMS is on
- Category: testability
- Where: AC-22
- Problem: a check for "every channel is off" would pass.
- Suggested fix: turn SMS on in the Given.
- Status: resolved
- Resolution: AC-22 says so.
- Accepted by:
