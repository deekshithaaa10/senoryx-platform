---
item: S6
reviewed: 2026-12-22
---

# Review — S6

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

## Verdict
approved — the 12 findings of the first round and the 4 that the check of the fixes added (F-13 to F-16) are resolved. Each has a test that failed before the fix.

Reviewed: the whole of S6 as it is on `origin/main` (23ec7c8), because all of it is merged. Two reviewers read the code against the spec, one for Copilot and one for the router, the agents and search. Each finding here was then checked again in the code. No tests were run for this review; the gate runs them.

## Traceability
See `trace.md` (AC → code → test). The Code column is filled for all 37 ACs.

Tests that prove less than their AC says:
- AC-3 and AC-10: the eval compares the words that the model copied, not the day, time or period that follows from them. That is why F-1, F-2, F-4 and F-5 were not seen.
- AC-2: no test asks twice for the same company, so a random pick at every call would pass.
- AC-4: no case has a start time that has passed (F-8).
- AC-9: `release_task` is only tested as a refusal.
- AC-16: the team of the task is read but not checked.
- AC-25: the only document has no `expires_at` (F-11).
- AC-27: a question during a booking is only tested with a topic that the guide covers.

The cases for AC-3, AC-4, AC-10, AC-16 and AC-25 are now in `tests/s6-review.test.ts`, `tests/s6-review-edges.test.ts` and 10 new eval cases. AC-2, AC-9 and AC-27 stay as described.

## Findings
### F-1 [high] "Monday to Friday" is saved as Monday and Friday only
- Area: correctness
- Where: services/intelligent/copilot-tools.ts:379
- Problem: the code keeps each weekday name it finds in the words and knows no ranges or exceptions. "I am free Monday to Friday 10am to 1pm" saves Monday and Friday, at once, because this action has no yes. "Every day except Sunday" saves only Sunday. Breaks BR-5 (never guesses) and REQ-3.
- Suggested fix: understand "X to Y", "every day" and "weekends". When a range or an exception is not understood, ask instead of saving.
- Status: resolved
- Resolution: free times are read from a closed list of words: ranges, "weekdays", "weekends", "every day" and "except". Anything else is asked about and nothing is saved (BR-15, AC-30).
- Accepted by:

### F-2 [high] "3:30" is read as 3:30 in the morning
- Area: correctness
- Where: services/intelligent/spoken-time.ts:38
- Problem: the afternoon rule applies only when no minutes are given. "3" is 15:00, but "3:30" is 03:30 and "2.30" is 02:30 (run with the real function). A free time or a task due "tomorrow at 4:30" is saved at once with the wrong hour. A booking shows the time before the yes. Breaks BR-5 and REQ-3.
- Suggested fix: use the same rule for hours 1 to 7 with minutes, unless the hour has a leading zero, because Copilot writes its own times as "03:30".
- Status: resolved
- Resolution: hours 1 to 7 without am or pm mean the afternoon, with or without minutes. "03:30" stays as it is, and the start of "8 to 10 pm" takes the "pm" of the end (BR-15, AC-30).
- Accepted by:

### F-3 [high] "Mark my task as done" finishes whichever task is due first
- Area: correctness
- Where: services/intelligent/copilot-finding.ts:161, services/intelligent/copilot-tools.ts:93 and :101
- Problem: with no task named, `task()` takes the first row. A person with three tasks gets the one that is due first completed, with no yes and no way to open it again. The task that was just talked about is ignored, and "the latest task" also takes the one due first. Breaks BR-5.
- Suggested fix: keep "the most urgent one" for taking a task. To finish, release or hand over, use the task just talked about, or the only one, or ask with buttons.
- Status: resolved
- Resolution: without a name, only the task that this chat was about last, or the only task of the person when the chat was about none. Otherwise Copilot asks and shows the tasks as buttons, also for "it" after a list of tasks was shown (BR-5, AC-31).
- Accepted by:

### F-4 [medium] A weekday wins over the date next to it, and past days are read as future ones
- Area: correctness
- Where: services/intelligent/spoken-time.ts:21 and :26, services/intelligent/copilot-tools.ts:247
- Problem: "Friday 8 January" and "Friday next week" both give 25 December 2026 when asked on 22 December. "Finished interviews on Monday" looks at next Monday, so it always finds none. "Yesterday" is not understood, and the filter is dropped without a word. Breaks BR-5 and REQ-3.
- Suggested fix: look for a date before a weekday, ask when the two disagree, use the past for finished interviews, and say so when a day was not understood.
- Status: resolved
- Resolution: a date and a weekday have to agree, "Friday next week" is the week after this one, and finished interviews look back. A day that is not understood is asked about (BR-15, AC-30).
- Accepted by:

### F-5 [medium] "Last four weeks" becomes a report of 7 days
- Area: correctness
- Where: services/intelligent/spoken-time.ts:46, services/intelligent/stand-in.ts:195
- Problem: only the words a, one, two, three and six are known. Any other number word counts as 1: "last ten days" gives 1 day and "past five months" gives 30. The stand-in model drops "last four weeks", so local tests never show it. Breaks REQ-6 and BR-5.
- Suggested fix: read the words up to twelve, and ask when an unknown word stands before the unit. Let the stand-in copy the whole phrase.
- Status: resolved
- Resolution: numbers up to twelve are read as words, and any other word before the unit is asked about. The stand-in copies the whole phrase (BR-15, AC-30).
- Accepted by:

### F-6 [medium] When the connection drops after a yes, the panel says that it failed
- Area: error_handling
- Where: apps/web/components/copilot.tsx:60
- Problem: every error in `answer()` marks the line as failed and removes the buttons. If only the response was lost, the change was made. A person who asks again sends a second message. Breaks the intent of BR-4 and EC-7.
- Suggested fix: after a network error or an HTTP 5xx, load the history again and show the real status. Until that works, say that the result is not known.
- Status: resolved
- Resolution: the panel says that it is checking, loads the chat again and shows what was saved. When it cannot know, it says so. Checked in the browser with dropped answers on 2026-12-22 (EC-12, AC-32).
- Accepted by:

### F-7 [medium] A request to delete something or to change access is not told where to do it
- Area: spec_drift
- Where: services/intelligent/copilot-tools.ts:397
- Problem: "Remove Avery from the team" is answered with "…is always done by a person on the page itself", without the page or a link. BR-8 asks for where to do it.
- Suggested fix: answer with the matching topic of the site guide and its link, or with who can do it.
- Status: resolved
- Resolution: the answer gives the steps and the link of the matching topic in the site guide, or says who can do it (BR-8, AC-33).
- Accepted by:

### F-8 [medium] `delivery_recovery` acts on an interview whose start time has passed
- Area: correctness
- Where: services/intelligent/ops-agents-service.ts:59
- Problem: only the status is checked, and an interview that nobody opened stays `scheduled`. A bounce that arrives after the start time opens a task to send the link again, or records "Sent a new link by SMS" while the worker then holds that SMS back. Breaks BR-11 step 1.
- Suggested fix: also read whether the start time has passed, and take the "Nothing was sent" branch then.
- Status: resolved
- Resolution: the start time is checked as well, and then nothing is sent (BR-11, AC-34).
- Accepted by:

### F-9 [medium] `aiUsage()` returns over a million months for December 9999
- Area: performance
- Where: services/intelligent/llm-router-service.ts:201, packages/server-kit/ai.ts:79
- Problem: months are compared as text, and "10000-01" comes before "9999-12". A valid range of 31 days in December 9999 gives 1,079,881 months (run with a copy of the loop). Nothing calls the function yet, but Reports will. Breaks BR-14.
- Suggested fix: count months as numbers, and refuse years outside 2000 to 2100 with `INC_SYS_001`.
- Status: resolved
- Resolution: months are counted as numbers, and years outside 2000 to 2100 are refused with `INC_SYS_001` (EC-11, AC-37).
- Accepted by:

### F-10 [medium] Taking the name out also cuts pieces out of ordinary words
- Area: correctness
- Where: services/intelligent/search-index.ts:26
- Problem: each part of the name is removed anywhere in the text. For "Dev Patel", "Senior Developer, DevOps" becomes "Senior eloper, Ops". So people whose name is part of a common word match worse. Breaks REQ-3.
- Suggested fix: match whole words only, and change the stamp so that existing entries are built again.
- Status: resolved
- Resolution: names are taken out as whole words, and "program ramp-up" stays whole for someone called Ram. Entries from before are built again once (NFR-4, AC-36).
- Accepted by:

### F-11 [medium] A shorter retention period opens a false task about the clean-up
- Area: correctness
- Where: services/intelligent/ops-agents-service.ts:189
- Problem: the daily check compares the upload date with today's `retention_days`, but a resume is due at its own `expires_at`, which was fixed at the upload (S3 BR-12). After a change from 90 to 30 days, admins get a task that says "The automatic clean-up is not working", and it comes back every day.
- Suggested fix: judge a resume by its `expires_at`.
- Status: resolved
- Resolution: a resume is judged by its own `expires_at`, and by the retention period only when it has none (REQ-4, AC-35).
- Accepted by:

### F-12 [low] The spending email to a platform admin can go out twice
- Area: error_handling
- Where: services/intelligent/ops-agents-service.ts:129
- Problem: `pipeline_watchdog` starts `email_platform_admin` again after SES gave no answer in time, although the email may be out. REQ-9 says once for each, and AC-16 leaves messages out.
- Suggested fix: leave this job out of the watchdog as well.
- Status: resolved
- Resolution: the watchdog leaves this email out, records that once and logs an error (REQ-4, AC-34).
- Accepted by:

### F-13 [medium] After a lost answer, the panel can show the result of an older request
- Area: error_handling
- Where: apps/web/lib/copilot-lost.ts, services/intelligent/copilot-agent-service.ts
- Problem: found in the check of the fix for F-6. A yes/no question from before, or an earlier request in the same words, was taken for the message that was lost. A company without an AI model was told that the connection was lost.
- Suggested fix: only a typed yes or no belongs to the request above it. Give the panel the id of a request that failed, and show the real reason for `INC_AI_005`.
- Status: resolved
- Resolution: as suggested. A replaced request also loses its buttons, and a chat that does not load ends in "I do not know" after about 17 seconds. Checked in the browser on 2026-12-22 (EC-12, AC-32).
- Accepted by:

### F-14 [medium] "It" finishes a task after a list of tasks was shown
- Area: correctness
- Where: services/intelligent/copilot-finding.ts
- Problem: found in the check of the fix for F-3. "Take the parking task", "Show my tasks", "Mark it as done" finished the parking task without a question. Breaks BR-5.
- Suggested fix: after a list, "it" means as little as saying nothing.
- Status: resolved
- Resolution: as suggested (BR-5, AC-31).
- Accepted by:

### F-15 [medium] A day without a name is passed over
- Area: correctness
- Where: services/intelligent/copilot-finding.ts
- Problem: "Cancel the interview on Friday" offered the interview that the chat was about, also when that one is on Monday. A yes was still needed. Breaks BR-5.
- Suggested fix: the interview just talked about is meant only when it is on that day.
- Status: resolved
- Resolution: as suggested. The only interview on that day is taken, and otherwise Copilot asks (BR-5, AC-30).
- Accepted by:

### F-16 [low] Words such as "constructor" are looked up as days
- Area: error_handling
- Where: services/intelligent/spoken-time.ts
- Problem: the word lists were plain JavaScript objects, so this word gave HTTP 500 instead of a question.
- Suggested fix: use a `Map`.
- Status: resolved
- Resolution: as suggested (BR-15, AC-30).
- Accepted by:
