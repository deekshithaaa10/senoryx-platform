---
item: S5
reviewed: 2026-12-22
---

# Review — S5

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

## Verdict
approved — the 9 findings of the first round and the 5 that the check of the fixes added (F-10 to F-14) are resolved. Each has a test that failed before the fix, except F-3: its part in this item has one, and its part in AWS belongs to C1.

Reviewed: the whole of S5, with the webhook alert (AC-18, AC-19) that was built on the same day. The code was read against the spec, and each finding was then checked again in the code. A second reviewer read the fixes twice, without running anything. The gate runs the tests.

## Traceability
See `trace.md` (AC → code → test). The Code column is filled for all 27 ACs.

Tests that prove less than their AC says:
- AC-1 and AC-18: "at the same moment" runs on PGlite, which has one connection. The locks that a PostgreSQL server needs (`FOR UPDATE`, `SKIP LOCKED`, `FOR SHARE`) were checked by reading. This is also so for AC-24 and AC-26.
- AC-18: S10 does not write `ats.webhook_failed` yet, so the test writes it. The link of the alert is tested through its helper.
- AC-24: a job whose delivery is already `delivered` when it is given up is answered one step earlier, so the check in the give-up itself is not reached. `bounced` is tested through delivery recovery.
- AC-25 and AC-27: the helpers and the address are tested, not the pages. Both pages were tried in the browser on 2026-12-22.

Still to do elsewhere:
- C1 (AWS): how long one run of the worker may take there (F-3).
- S10: writing `ats.webhook_failed`, and then removing its own alert "A webhook gave up after 5 tries".

## Findings
### F-1 [high] A message can go out twice after a second try was interrupted
- Area: correctness
- Where: services/workers/index.ts (`send_notification`)
- Problem: after a first try that failed, the delivery stays `failed` while the second try is running. When the worker stops after the provider took the message, the next run sees `failed` and sends it again. The same happens when the result cannot be saved, because the error of the save was treated as a failed try. Breaks BR-4.
- Suggested fix: mark the delivery as being sent before every hand-over, and never treat a failed save as a failed try.
- Status: resolved
- Resolution: the delivery goes back to `queued` right before each hand-over. A result that cannot be saved is saved once more, and then the message is given up (BR-4, AC-20).
- Accepted by:

### F-2 [high] Slower work can hold up messages
- Area: performance
- Where: services/workers/index.ts (`relayOutbox`, `runJobs`)
- Problem: webhook deliveries have the same priority as messages and are done in the order in which they were made, up to 50 in one run. A sign-in code or an invitation that is asked for in the meantime waits for all of them. No rule covered this.
- Suggested fix: do messages first, and end a run after a fixed time so that the outbox is read again.
- Status: resolved
- Resolution: a job of type `deliver_ats_webhook` comes after messages, whoever asked for it, and a run starts no new job after 10 seconds (BR-10, AC-21).
- Accepted by:

### F-3 [medium] A run of the worker has no end in time
- Area: performance
- Where: services/workers/index.ts (`runJobs`), infra/cdk/lambda/worker.ts
- Problem: a run does up to 50 jobs however long they take, while the AWS function that calls it is stopped after a fixed time, in the middle of a job.
- Suggested fix: let `runJobs()` take the time that it may use.
- Status: resolved
- Resolution: `runJobs(limit, ms)` starts no new job after `ms`. How much time AWS gives it is decided in C1 (section 2).
- Accepted by:

### F-4 [medium] "Send again" says that it was sent when nothing was
- Area: correctness
- Where: services/core-node/notification-service.ts (`/notification-deliveries/:id/retry`)
- Problem: when no channel that is turned on can reach the person, no message is queued, but the answer is `ok`, the old link stops working and the history says that the invitation was sent again. Breaks EC-8.
- Suggested fix: answer with an error and undo the new link.
- Status: resolved
- Resolution: HTTP 409 `INC_SYS_001` that says that nothing was sent. The link, the outbox and the history stay as they were (EC-8, AC-22).
- Accepted by:

### F-5 [medium] A refused sign-in at SES is tried five times
- Area: error_handling
- Where: packages/server-kit/senders.ts (`sendEmail`)
- Problem: an answer 401 or 403, or missing AWS credentials, counts as an error that passes, so the person hears about a failed invitation more than two hours later. With Twilio it is given up at once.
- Suggested fix: treat it as a fault of the setup.
- Status: resolved
- Resolution: given up at once, and the invitation goes out by phone in the same minute (BR-4, AC-23).
- Accepted by:

### F-6 [medium] A failed invitation can be lost between two transactions
- Area: error_handling
- Where: services/workers/index.ts (`runJobs`)
- Problem: the job was given up in one transaction and passed on to delivery recovery in the next. When the worker stops in between, nobody hears about the invitation. Breaks REQ-3.
- Suggested fix: do both in one transaction.
- Status: resolved
- Resolution: the job, its dead letter, the delivery and the event are written together, with the trace id of the request (EC-13, AC-24).
- Accepted by:

### F-7 [medium] A delivered message can turn into a failed one
- Area: correctness
- Where: services/workers/index.ts (`send_notification`)
- Problem: when the report of the provider arrives before our own request runs out of time, `delivered` was overwritten with `failed`, and a second invitation went out. Breaks EC-5.
- Suggested fix: keep what the provider reported.
- Status: resolved
- Resolution: `delivered`, `bounced` and `sent` are kept, and the job is `completed` (EC-5, EC-13, AC-24).
- Accepted by:

### F-8 [medium] Some channels of a rule have no switch
- Area: correctness
- Where: apps/web/app/(app)/alerts/page.tsx (`Rules`)
- Problem: the SMS switch of the four kinds for the team and the in-app switch of the reminder were not shown, although the server uses both. The reminder said "To the candidate" only. Breaks REQ-4.
- Suggested fix: draw a switch for every channel that the server uses.
- Status: resolved
- Resolution: `ruleWays()` and `ruleFor()` in apps/web/lib/alerts.ts (REQ-4, AC-25).
- Accepted by:

### F-9 [low] "Open interview" leads some interviewers to a page they cannot open
- Area: correctness
- Where: apps/web/app/(app)/queue/page.tsx
- Problem: an interviewer sees the late-feedback task of a colleague with a link to an interview that is not theirs, and gets "not found".
- Suggested fix: show the link only to those who can open the page.
- Status: resolved
- Resolution: `GET /work-queue` returns `interviewer_user_id` and `taskLink()` uses it (EC-14, AC-27).
- Accepted by:

### F-10 [medium] A failed invitation is not followed up when the report is quicker than our own request
- Area: correctness
- Where: services/intelligent/ops-agents-service.ts (`recoverDelivery`)
- Problem: the provider reports that an invitation failed while our request for it still waits. Delivery recovery then finds the job of that same message as `running`, takes it for another channel that is on its way, and does nothing. The fix of F-7 had removed the second event that used to cover this. Breaks REQ-3.
- Suggested fix: leave the message's own job out of the question.
- Status: resolved
- Resolution: its own job no longer counts as another channel (REQ-3, AC-24).
- Accepted by:

### F-11 [medium] A database error before the hand-over ends a message after one try
- Area: error_handling
- Where: services/workers/index.ts (`send_notification`)
- Problem: the delivery was saved as `queued` before the last checks. When one of these failed, the next run took the message for one that may be out and gave it up, although no provider was called. Breaks BR-4.
- Suggested fix: make everything before the hand-over one transaction.
- Status: resolved
- Resolution: one transaction, saved right before the provider is called. When all tries end before that, the message is given up and passed on like any other (BR-4, EC-13, AC-20, AC-24).
- Accepted by:

### F-12 [medium] A worker that was very slow can send or restart a message that another worker gave up
- Area: correctness
- Where: services/workers/index.ts (`send_notification`, `runJobs`)
- Problem: after 5 minutes a second worker takes the job over. When the first one goes on after that, it did not check whether the job was still its own. Needs a server on which a worker can stand still for 5 minutes. Breaks BR-4.
- Suggested fix: check the number of the try.
- Status: resolved
- Resolution: the claim is part of the one transaction of F-11, which starts only for the worker that still has the job. The job is also changed afterwards only by that worker (AC-20).
- Accepted by:

### F-13 [low] A message can get a sixth try
- Area: error_handling
- Where: services/workers/index.ts (`send_notification`)
- Problem: when the worker stops between the last try and giving the message up, the next run calls the provider again. Breaks BR-4.
- Suggested fix: give up before sending when all tries are used.
- Status: resolved
- Resolution: given up with the reason of the last try (AC-20).
- Accepted by:

### F-14 [low] The email to a platform admin is given up after one refused sign-in
- Area: error_handling
- Where: services/workers/index.ts (`email_platform_admin`)
- Problem: the fix of F-5 also changed this email, although BR-4 is only about messages with a delivery.
- Suggested fix: keep its tries.
- Status: resolved
- Resolution: tried up to 5 times, as before (AC-23).
- Accepted by:
