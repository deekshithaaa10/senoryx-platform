---
item: S6
reviewed: 2026-12-23
---

# Review — S6

> Gate (`sdd gate review`): no open finding at the configured block_on severities
> (default critical/high); every AC has code + test in trace.md; tests/lint/typecheck still green;
> no out-of-scope files.

## Verdict
All 62 findings are resolved, and each has a test that failed before its fix. F-1 to F-16 are about S6 as it is on `origin/main`. F-17 to F-62 are about the new work for everyday questions, which is not merged yet. A review by a teammate is still to come.

Reviewed in the first round: the whole of S6 as it is on `origin/main` (23ec7c8), because all of it is merged. Two reviewers read the code against the spec, one for Copilot and one for the router, the agents and search. Later rounds: see the headings below. The reviewers were AI agents, and each finding was checked again in the code. The six findings of the fourth round came from using Copilot, and nobody has read the fixes for them a second time.

## Traceability
See `trace.md` (AC → code → test). The Code column is filled for all 61 ACs.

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

## Second round, 2026-12-23: everyday questions, drafts and slow AI
Two reviewers read the new code against the spec, one for the look-ups and one for the conversation, the router and the rules without AI. Each finding was checked again in the code, and each got a test that failed before the fix (`tests/copilot-lists.test.ts`, `tests/copilot-open-request.test.ts`, `tests/copilot-real-ai.test.ts`).

### F-17 [high] A request that waits for a yes is not named after an aside about people
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts
- Problem: "Reject Tariq", "is he married?", and then "yes" worked, but the answer in between did not say that the first request still waits. Breaks EC-9.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the answer ends with the sentence about the open request (AC-45).
- Accepted by:

### F-18 [high] Without AI, words of the question that no rule used were passed over
- Area: correctness
- Where: services/intelligent/plain-reading.ts
- Problem: "Interviews this week without Avery" showed all interviews of the week, and "Who rejected Maya?" showed how Maya is doing. Breaks EC-19.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: each rule has to use every word of the message, as a detail, in its own words, or as a word that only asks. Otherwise the message about AI stays (AC-53).
- Accepted by:

### F-19 [high] Without AI, typing mistakes were "corrected" into other words
- Area: correctness
- Where: services/intelligent/plain-reading.ts
- Problem: "Selected" became "rejected", and the names Wen and Al became "when" and "all". Breaks BR-15.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the first letter has to be right, short words may have one mistake, and both names stay (AC-53).
- Accepted by:

### F-20 [high] People for a job were counted from a list that was already cut
- Area: correctness
- Where: services/intelligent/copilot-lookups.ts
- Problem: the number of people for a job could be too low in a large company. Breaks BR-16 "Whole numbers".
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the filter of the API for the job is used first, and a full list gives "in the first 500" (AC-39).
- Accepted by:

### F-21 [high] "By Friday", "since Monday" and "after the 28th" were read as that one day
- Area: correctness
- Where: services/intelligent/copilot-reading.ts
- Problem: such a period had only one day in it. Breaks BR-15 and BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: one reader for periods with a start or an end, used by all look-ups, and the answer says which it used (AC-40).
- Accepted by:

### F-22 [medium] A list for "between 3 and 5" and two unrelated numbers
- Area: correctness
- Where: services/intelligent/copilot-reading.ts
- Problem: "more than 3 but less than 6 years" used the first limit only. Breaks BR-17.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: both limits are read, and two numbers that do not belong together are asked about (AC-39).
- Accepted by:

### F-23 [medium] "A or B with C" was read as all of them or any of them
- Area: correctness
- Where: services/intelligent/copilot-reading.ts
- Problem: the words can mean two things. Breaks BR-17.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: Copilot asks (AC-39).
- Accepted by:

### F-24 [medium] "Not completed" and "never rejected" were read without the "not"
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts, copilot-reading.ts
- Problem: "Which tasks are not completed?" showed the completed ones when the model passed on only "completed". Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: "never" counts as "not", and the view of tasks and interviews is turned around as a stage is (AC-39, AC-44).
- Accepted by:

### F-25 [medium] "My tasks" showed the tasks of everybody when the model passed on nothing
- Area: correctness
- Where: services/intelligent/copilot-lookups.ts
- Problem: found with a real model. Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the person's own words are read (AC-44).
- Accepted by:

### F-26 [medium] The invitation was taken from the last message about the interview
- Area: correctness
- Where: services/intelligent/copilot-facts.ts
- Problem: a reminder that arrived hid an invitation that did not. Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the invitation is looked up among the messages, and where that is not possible the answer says "the last email" (AC-49).
- Accepted by:

### F-27 [medium] Two candidates with the same first name in one question about an interview
- Area: correctness
- Where: services/intelligent/copilot-facts.ts
- Problem: the first one was taken. Breaks BR-5.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: Copilot asks which one (AC-49).
- Accepted by:

### F-28 [medium] Without AI, any word after "in" or "from" became a city
- Area: correctness
- Where: services/intelligent/plain-reading.ts
- Problem: "candidates from LinkedIn" said that nobody lives there. Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: only a city that is known, also with a typing mistake (AC-53).
- Accepted by:

### F-29 [medium] A second model that cannot take a request stopped the first one
- Area: correctness
- Where: services/intelligent/llm-router-service.ts
- Problem: while Gemini was still working, HTTP 400 from the next model ended the call. Breaks EC-18.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: nobody new is asked, and the model that is still working may answer. HTTP 400 ends the call at once when nobody else is working on it, as REQ-1 says (AC-52).
- Accepted by:

### F-30 [medium] The rule about who somebody is did not read the name of a job, or a second look-up
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts, copilot-writer.ts
- Problem: "a job description for a young salesman" was written. Breaks BR-17 and BR-20.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: only the names of people are taken out before the check. The title of a job that the company has is a name too (AC-51).
- Accepted by:

### F-31 [medium] Without AI, an answer that refuses took the place of the open request
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts
- Problem: after it, a yes was not understood. Breaks EC-19.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: such an answer is an aside as well (AC-53).
- Accepted by:

### F-32 [medium] A question that was asked again forgot how the request began
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts
- Problem: "Write something for our Kafka engineer", "hmm", "a job description" wrote about no job in particular. Breaks BR-20.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the first words of the request stay (AC-46).
- Accepted by:

### F-33 [medium] Only the last 2,000 characters of a request reached the writing model
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts
- Problem: a long request lost its beginning, with the title and the pay. Breaks BR-20.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the message is kept in full, and of a very long talk only the middle is left out (AC-46).
- Accepted by:

### F-34 [low] "AI took too long" was also said when one model had refused
- Area: correctness
- Where: services/intelligent/llm-router-service.ts
- Problem: the reason was not true. Breaks EC-18.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: it is said only when every model that was asked was too slow (AC-52).
- Accepted by:

### F-35 [low] The rollback of migration 406 could make a prompt on trial the active one
- Area: correctness
- Where: db/rollback/406_copilot_everyday.sql
- Problem: it took the highest version.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: it takes the newest one that was meant for every company, and the file says what to set again by hand. Tried on a copy of the database.
- Accepted by:

### F-36 [low] Wording
- Area: correctness
- Where: services/intelligent/copilot-lookups.ts
- Problem: "the best score" was the last one, a list with "not cancelled" was called "all", and hours were added wrongly for "1 hour 30 minutes".
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: each corrected, with a test (AC-39, AC-40, AC-42).
- Accepted by:

## Third round, 2026-12-23: new candidates, jobs with rounds, feedback, evidence and set-up
A reviewer read the new actions against BR-25 to BR-29 and tried them in made-up companies. Each finding got a test that failed before the fix (`tests/copilot-defects.test.ts`).

### F-37 [high] "HR round" was read as an hour
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: "one technical round and one HR round" made one round of 60 minutes. Breaks BR-26.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: HR is a word of its own, and an hour needs a number before it (AC-58).
- Accepted by:

### F-38 [high] The pass mark was taken from "Human 1:1"
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: "Human 1:1 pass mark 80" gave the pass mark 1. Breaks BR-26.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the kind of the round is read first, and holds no numbers after that (AC-58).
- Accepted by:

### F-39 [high] "8/10 for communication" was saved as the rating 10
- Area: correctness
- Where: services/intelligent/copilot-feedback.ts
- Problem: only the second number was read. Breaks BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: such a rating is named as not used, and so are numbers that count something else, as in "technical 5 years" (AC-60).
- Accepted by:

### F-40 [high] "Correct answers" was read as a wish to correct feedback
- Area: correctness
- Where: services/intelligent/copilot-feedback.ts
- Problem: praise with this word chose the older interview. Breaks BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: only a verb with the feedback, the score or a rating after it counts, outside what was strong (AC-60).
- Accepted by:

### F-41 [high] "Change my feedback" without a name chose the interview that waits
- Area: correctness
- Where: services/intelligent/copilot-feedback.ts
- Problem: the wrong interview was offered for a yes. Breaks BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the person of the chat, or the only one with feedback, and otherwise Copilot asks (AC-60).
- Accepted by:

### F-42 [high] A round that was named was passed over
- Area: correctness
- Where: services/intelligent/copilot-feedback.ts
- Problem: "my screening feedback for Rohan" offered the latest round. Breaks BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the named round is taken, and one that fits none is asked about (AC-60).
- Accepted by:

### F-43 [high] One answer with a kind for each round gave all of them the first kind
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: "technical is human and HR is AI voice" made two rounds with a person. Breaks BR-26.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the kinds are given by name, then by order (AC-58).
- Accepted by:

### F-44 [medium] A number of rounds before their names, and "both human"
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: "2 rounds: technical and HR" made a round called "2 rounds: technical". Breaks BR-26.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the number is compared with what was named, and a difference is asked about. "Both", "all" and "each" are about all of them (AC-58).
- Accepted by:

### F-45 [medium] Rounds without commas, "one on one" and "one and a half hours"
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: they were read in part. Breaks BR-26.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: each has its own reading (AC-58).
- Accepted by:

### F-46 [medium] A job title in small letters made a round
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: "a job for ai voice engineer" got an AI Voice round. Breaks BR-26.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the title and the description are taken out whatever their letters are, and a kind needs a word for rounds beside it (AC-58).
- Accepted by:

### F-47 [medium] A phone number with years behind it was refused
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: "91234 56789 12 years" was one long number. Breaks BR-25.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: numbers with a unit are taken out first (AC-57).
- Accepted by:

### F-48 [medium] Numbers inside what was strong became the score
- Area: correctness
- Where: services/intelligent/copilot-feedback.ts
- Problem: "improved the Lighthouse score to 95" gave the score 95. Breaks BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the score, the ratings and the recommendation are read outside the strengths (AC-60).
- Accepted by:

### F-49 [medium] A pause, a question or a doubt became a recommendation
- Area: correctness
- Where: services/intelligent/copilot-feedback.ts
- Problem: "wait, let me check" was "wait", and "should I move forward?" was "move forward". Breaks BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: such words count as none, and then it is asked (AC-60).
- Accepted by:

### F-50 [medium] Details went on to the next person
- Area: correctness
- Where: services/intelligent/copilot-agent-service.ts
- Problem: "also add Kiran" kept the email address of the one before. Breaks BR-25 and BR-28.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: somebody else is a new request. "No, I meant Neha" still keeps the rest (AC-57, AC-60).
- Accepted by:

### F-51 [medium] Which messages go out: another message was answered
- Area: correctness
- Where: services/intelligent/copilot-facts.ts
- Problem: "when an invitation bounces" told about the invitation. Breaks BR-29.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the exact ones are read first, all that were asked are answered, and the latest message counts before the earlier ones (AC-61).
- Accepted by:

### F-52 [medium] A bookmark added after the interview stood at minute 0
- Area: correctness
- Where: services/intelligent/copilot-evidence.ts
- Problem: it has no time. Breaks BR-27.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: "added after the interview", behind the others (AC-59).
- Accepted by:

### F-53 [medium] Evidence left out the round and the period without a word
- Area: correctness
- Where: services/intelligent/copilot-evidence.ts
- Problem: "in the screening round last week" showed every round. Breaks BR-27 and BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: a named round is used, and a period is named as not used (AC-59).
- Accepted by:

### F-54 [medium] How hard a question is, and words beside a skill
- Area: correctness
- Where: services/intelligent/copilot-lookups.ts
- Problem: "hard React questions" showed all React questions. Breaks BR-29.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: both are conditions now (AC-61).
- Accepted by:

### F-55 [medium] Invoices of another state, and "last month"
- Area: correctness
- Where: services/intelligent/copilot-facts.ts
- Problem: "unpaid invoices" listed all, and did not count one whose payment failed. Breaks BR-29 and BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the state that was asked for is listed, failed payments are counted, and "last month" is named as not used (AC-61).
- Accepted by:

### F-56 [low] Smaller readings
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts, services/intelligent/copilot-feedback.ts
- Problem: "technical only 60", "75 overall", "2-3 years", "3 years 6 months" and the topic of AI questions.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: each is read, or named as not used (AC-57, AC-58, AC-60).
- Accepted by:

## Fourth round, 2026-12-23: questions that nobody had tried before
These came from asking a real AI model 70 new questions, and from trying the app in the browser. Each got a test that failed before the fix (`tests/copilot-defects.test.ts`).

### F-57 [medium] "Jobs with no interviews planned" was answered as "jobs without applicants"
- Area: correctness
- Where: services/intelligent/copilot-reading.ts
- Problem: the model gave the nearest status it knew, and the answer did not say so. Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: that status counts only when applicants were meant. Otherwise the answer shows the jobs and names "no interviews planned" as not used, also when the model does not admit it or adds a look-up of its own (AC-44).
- Accepted by:

### F-58 [medium] "Does Vikram fit the full stack job?" was answered with interview results
- Area: correctness
- Where: services/intelligent/copilot-reading.ts, services/intelligent/copilot-agent-service.ts
- Problem: the answer said that there is no result yet, or told the same facts twice, or left the job out. Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: what the person knows stands beside what the job asks for, once each (AC-49).
- Accepted by:

### F-59 [medium] "Who shortlisted Neha?" listed the people who are shortlisted
- Area: correctness
- Where: services/intelligent/copilot-reading.ts
- Problem: the question is who did it. Breaks BR-16.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the history of that person, with who did what and when. Without AI the question is left alone, as before (AC-49).
- Accepted by:

### F-60 [low] "Who is Zoya?" only said that Zoya is no candidate
- Area: correctness
- Where: services/intelligent/copilot-tools.ts
- Problem: the app knows more about a teammate.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: the answer adds the role and the email that `team_facts` gives (AC-49).
- Accepted by:

### F-61 [low] Without AI, "When is Nikhil free next week?" was not answered
- Area: correctness
- Where: services/intelligent/plain-reading.ts
- Problem: the rule knew the question only without a period.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: a period that can be read is used (AC-53).
- Accepted by:

### F-62 [low] Who asked for questions by AI was not told that AI does not write them
- Area: correctness
- Where: services/intelligent/copilot-hiring.ts
- Problem: with AI for jobs off, the question before the yes named the question bank, and did not say why.
- Suggested fix: see the resolution.
- Status: resolved
- Resolution: it starts with "AI does not write questions here yet." when the person asked for AI (AC-58).
- Accepted by:
