---
item: S6
spec: sdd/specs/S6-intelligent-layer-action-copilot-multi-llm-route.md
critiqued: 2026-12-14
---

# Spec critique — S6

> Gate (`sdd gate critique`): every [critical]/[high] finding is `resolved` (with Resolution)
> or `accepted` (with Accepted by: <a named human>). Medium/low may stay open (they are warnings).
> Severity: critical = would ship a wrong or unsafe system · high = likely defect or untestable AC ·
> medium = ambiguity a careful engineer would ask about · low = wording/clarity.

### F-1 [high] Both eval suites are smaller than E1 allows
- Category: testability
- Where: AC-3, AC-10, section 11
- Problem: E1 counts a run for a gate "only when the suite has at least 100 cases". The suites have 30 and 28 cases, so no score of S6 can count for a release. With 30 cases, one wrong answer is 3.3 points, which is already more than the allowed regression of 2%.
- Evidence: E1 section 11 (line 148); S6 AC-3 "30 requests" and AC-10 "28 requests"; tests/evals/copilot-v1.json (30) and tests/evals/copilot-v2.json (28). E1's list of suites also has no `innoclique-copilot-v2`.
- Suggested fix: one suite, or each suite, with at least 100 cases, including enough for each role and for another company, and change AC-3, AC-10 and section 11. If 58 is meant to be enough, E1 has to be changed first, with its list of suites.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. AC-3, AC-10 and section 11 ask for at least 100 cases in each suite.
- Accepted by:

### F-2 [high] AC-1 wants a model outside India to be asked for a company that has not allowed it
- Category: contradiction
- Where: AC-1, BR-6
- Problem: in AC-1 Tenant A has not allowed AI outside India, and Gemini is the first model and answers HTTP 429. By BR-6 Gemini must never be asked for Tenant A, so there is no 429 and nothing to fall back from. BR-6 also does not say when a model counts as "in India". The code has a strict answer, and it is not in the spec. The AC passes today only because the sample model `stand-in-gemini` is marked as Indian.
- Evidence: services/intelligent/providers.ts:40-52 (Gemini, OpenAI and Claude called directly are never in India; only Amazon Bedrock from Mumbai or Hyderabad, with certain model names); llm-router-service.ts:41; README.md:119; db/migrations/400_queue_alerts_copilot.sql:105-110 (the sample models); tests/real-providers.test.ts:404-418.
- Suggested fix: Given: "the task `copilot` uses a first Bedrock model in India, then OpenAI, then a second Bedrock model in India". When: "the first one is busy (HTTP 429)". Then: "OpenAI is not asked, and the second model in India answers". Add to BR-6: "A model is in India only when it is called through Amazon Bedrock in `ap-south-1` or `ap-south-2` with a model name that stays there. Gemini, OpenAI and Claude called directly count as outside India."
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. AC-1 uses two Bedrock models in India with OpenAI between them, and BR-6 says when a model is in India.
- Accepted by:

### F-3 [high] A failed message that is not an invitation reaches nobody
- Category: contradiction
- Where: BR-2, AC-4, REQ-4
- Problem: E1.BR-5 says that `delivery_recovery` reacts to "a bounced or failed message", tries SMS or WhatsApp, and opens one task when that does not work. The code does this for interview invitations only. A cancellation, a reminder, a recruiter's own message or a team invitation that bounces gets no second try, no task and no alert. A candidate can then come to an interview that was cancelled, and nobody in the company was told that the message failed. S6 does not say that the agent is limited to invitations.
- Evidence: E1.BR-5; ops-agents-service.ts:52-54 (`skipped_policy`); tests/queue-copilot.test.ts:215-217 expects it; S5 section 1 ("tell somebody when they fail").
- Suggested fix: decide which messages matter. At least a cancellation should open a task or alert the recruiter who cancelled. Then write it in BR-2 and as an AC, name the kinds that only show in the delivery list, and change the wording of S5 section 1 and, if needed, E1.BR-5.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. BR-12 and AC-21: a failed cancellation opens a task. The other kinds are named and show only in the delivery list. E1.BR-5 speaks of every message, so the lead is asked to add this to E1 (see F-19).
- Accepted by:

### F-4 [high] Answers that cannot be used are paid for but not recorded
- Category: conflict_with_current_behaviour
- Where: NFR-3, section 2 ("records the cost in rupees"), AC-1
- Problem: NFR-3 wants every AI call to write one log line with its tokens, and E1 section 4 wants a row in `ai_provider_usage_logs` for every AI call. When a model answers but the answer is cut off or declined, the provider normally charges for it. The code throws the token counts away, so there is no usage row and no cost, and the log line has no tokens. A cut-off answer has used the largest answer that the call allows. The cost per company is then lower than the real bill.
- Evidence: connections.ts:22-27 (the error carries no tokens) and :55, :77, :91, :119 (the tokens are known at that point); llm-router-service.ts:88-95 (`ai_provider_failed` without tokens) and :124 (`meter` runs only for a good answer). No test looks at the usage rows after a cut-off answer (tests/real-providers.test.ts:377-388).
- Suggested fix: "A call that a provider answered is recorded with its tokens and cost, also when the answer was cut off or declined. A call without an answer is logged with the model and the reason." Add an AC: a cut-off answer leaves one usage row with its tokens.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-14. NFR-3, REQ-1 and AC-22.
- Accepted by:

### F-5 [medium] `fallback_used` is not defined
- Category: ambiguity
- Where: AC-1, NFR-3
- Problem: the code sets it to true whenever the model that answered is not the first one on the list. That includes a first model that was never asked, because it is outside India, too expensive for this call, or resting. A company that allows only India would then show "fallback" on every call although nothing failed, and the number cannot be used to see outages.
- Evidence: llm-router-service.ts:43 (the first of the whole list), :67, :78 and :87.
- Suggested fix: define it in NFR-3. For example: "`fallback_used` is true when a model that this company may use was asked first, or was resting, and another one answered." Add a case to AC-1 where the first model is not allowed and `fallback_used` is false.
- Status: resolved
- Resolution: Defined in NFR-3, with a case in AC-1.
- Accepted by:

### F-6 [medium] REQ-1 and the code differ on which errors move to the next model
- Category: conflict_with_current_behaviour
- Where: REQ-1, EC-1
- Problem: REQ-1 names HTTP 429, 5xx and a timeout. The code moves on for every error except 400, so also for a wrong key (401, 403), an unknown model (404) and a declined answer (422). An HTTP 400 and an answer that was cut off end the call at once: the next model is not asked, and the caller gets HTTP 503 `INC_AI_001` with `retryable = true`, although the same call will probably fail again.
- Evidence: llm-router-service.ts:61, :94-95; connections.ts:22-26; tests/queue-copilot.test.ts:382-384; `INC_AI_001` in packages/shared-contracts/error-codes.json.
- Suggested fix: write the rule as it should be: "An answer that was declined, and any error of a provider except HTTP 400, moves to the next model. HTTP 400 and an answer that was cut off end the call with `INC_AI_001`." Decide whether such a call should say `retryable = false`.
- Status: resolved
- Resolution: REQ-1 says which errors move on, as built. `retryable` stays as the shared error list has it.
- Accepted by:

### F-7 [medium] Copilot has no limit that fits "at most 4 seconds"
- Category: nfr_gap
- Where: NFR-1, AC-3, REQ-7
- Problem: each model may take 4,000 ms, and up to three are asked in turn, so one Copilot answer can take 12 seconds before it fails. REQ-7 describes one time limit for the whole call, but Copilot does not use it. The 4 seconds are met only while the first model works.
- Evidence: 400_queue_alerts_copilot.sql:112-115 (4,000 ms, three models); copilot-agent-service.ts:116-124 (no `timeoutMs`); packages/server-kit/ai.ts:13.
- Suggested fix: say what a person waits at most when a model is down, for example "a Copilot answer, or the message that AI is not available, comes within 8 s", and that Copilot passes this limit to `aiComplete()`. Add it to AC-1 or AC-14.
- Status: open
- Resolution: Waits for a decision on the longest time a person should wait when a model is down.
- Accepted by:

### F-8 [medium] The 120 ms for search leave out the slowest step
- Category: testability
- Where: NFR-1, AC-3
- Problem: `GET /copilot/search` first asks an AI model to turn the question into a vector, and then searches the database. The test times only the database step with a vector that is already there. With a real model the whole search will take longer than 120 ms, and the spec does not say which of the two is meant.
- Evidence: search-index.ts:119-122; tests/queue-copilot.test.ts:564-577; the limit for this model is 8,000 ms (400_queue_alerts_copilot.sql:117-118).
- Suggested fix: "the database step of search by meaning has p95 <= 120 ms over 1,200 entries", and a second number for the whole request.
- Status: resolved
- Resolution: NFR-1 and AC-3 name the database step. The AI call before it is limited by the time limit of its own task.
- Accepted by:

### F-9 [medium] The limit for one call is an estimate, and REQ-8 says more than the code does
- Category: ambiguity
- Where: REQ-8, AC-18, ERR-2
- Problem: AC-18 is called "A call cannot cost more than its limit". The code counts the input as its characters divided by four, which is a rough guess and can be too low. The limit counts for each model that is asked, so a call that falls back can cost it more than once. A model that is too expensive for a call is left out without a word, and the call is refused only when no allowed model fits. If the limit is too low even for an empty request, the code is `INC_AI_001`, and the spec does not have this case.
- Evidence: llm-router-service.ts:22, :66-73, :77-87; tests/real-providers.test.ts:395-398.
- Suggested fix: "Before a model is asked, its highest cost is estimated. A model above the task's limit is left out, and if none is left the request is refused with `INC_SYS_001`. If not even an empty request fits, the answer is `INC_AI_001` and an error is logged. The limit counts for each model that is asked."
- Status: resolved
- Resolution: REQ-8, ERR-2 and AC-18 reworded.
- Accepted by:

### F-10 [medium] There is no limit on what a person, a company or a month can cost
- Category: nfr_gap
- Where: section 1 ("keep AI spending under control"), REQ-8
- Problem: the only limit is per call. Many calls that are each within the limit can still add up to a bill that nobody expected. Nothing adds up what a company has spent before a call, and nobody is told when spending rises. The spec does not say that this is accepted.
- Evidence: the only check on cost is llm-router-service.ts:66-73. `ai_provider_usage_logs` is written (:102-110), but the router does not read it before a call.
- Suggested fix: add an open question to section 12: "Is there a limit on AI spending for a company and a month, who sets it, and what happens when it is reached: an alert, or no more AI until somebody raises it?" Then add a rule and an AC, or write in section 2 that it is out of scope for launch.
- Status: resolved
- Resolution: Akhil decided on 2026-12-14: warn at 80% and 100% of a monthly amount, never stop. REQ-9 and AC-23. REQ-10 and AC-24 add a limit for one person.
- Accepted by:

### F-11 [medium] When the interviewer declines, the task does not close
- Category: conflict_with_current_behaviour
- Where: AC-15
- Problem: AC-15 says the interviewer "then accepts" and the task "closes itself after the answer". A decline is an answer too. In that case the first task stays open, and the decline opens a second `scheduling_conflict` task for the same interview. A recruiter then has two tasks for one problem.
- Evidence: ops-agents-service.ts:146-152 closes it only after an acceptance or when the interview is over; interviews-room-service.ts:226-231 opens the second one.
- Suggested fix: add to AC-15: "if the interviewer declines, exactly one open `scheduling_conflict` task is left for the interview".
- Status: resolved
- Resolution: AC-15: exactly one open task is left after a decline.
- Accepted by:

### F-12 [medium] BR-2 does not fit what `compliance_integrity` does
- Category: contradiction
- Where: BR-2, REQ-4, AC-17
- Problem: BR-2 says that anything destructive becomes a task for a person. `compliance_integrity` itself deletes old Copilot chats and refused requests, which NFR-5 asks for, but the spec does not say that this agent does it. REQ-4 also wants every run recorded, and these deletions leave no row in `ops_agent_runs`. Its daily check for files that should have been deleted, with a task for an org admin, is not in the spec at all.
- Evidence: ops-agents-service.ts:189-191 (deletes, no `record`) and :172-182 (the daily check).
- Suggested fix: add to BR-2: "The one exception is the deletion that NFR-5 asks for." Say whether it has to be recorded. Add the daily check to section 2 or REQ-4, with its own AC.
- Status: resolved
- Resolution: BR-2 names the exception, REQ-4 says which runs are recorded, and AC-25 covers the daily check.
- Accepted by:

### F-13 [medium] A trial share and a company's own prompt are in scope but have no requirement
- Category: testability
- Where: section 2, REQ-2, AC-2
- Problem: section 2 promises "a trial share and a company's own version". No REQ, BR or AC mentions them, so nothing says how a company is chosen for a trial, whether it keeps the same version, or what wins when a company has its own prompt.
- Evidence: the code and tests have answers: prompt-registry-service.ts:10-11 and :25-32; tests/queue-copilot.test.ts:415-419 and :422-434.
- Suggested fix: add "BR-9: A company's own prompt wins over the shared one. A version on trial goes to a fixed share of companies, and one company always gets the same version." Add both cases to AC-2.
- Status: resolved
- Resolution: BR-9 and AC-2.
- Accepted by:

### F-14 [medium] A second typed "yes" does not return HTTP 409
- Category: conflict_with_current_behaviour
- Where: AC-6
- Problem: AC-6 says "the person says yes twice" and "the second yes returns HTTP 409". That is true for `POST /copilot/actions/:id/confirm`. A second "yes" that is typed or spoken in the chat returns HTTP 200 with `status = not_done`. The change is made once in both cases.
- Evidence: copilot-agent-service.ts:100, :104 and :160 (chat), :216-219 (button).
- Suggested fix: "a second `confirm` returns HTTP 409, and a second yes in the chat has `status = not_done`".
- Status: resolved
- Resolution: AC-6 reworded.
- Accepted by:

### F-15 [medium] The rules that `delivery_recovery` follows are not in the spec
- Category: ambiguity
- Where: BR-2, AC-4
- Problem: AC-4 has two cases, with a phone and without. The agent makes at least seven more decisions: SMS before WhatsApp; nothing by phone when the company turned the fallback off, after a spam complaint, or after a STOP; nothing at all when another channel delivered the same link, when a newer invitation has gone out, or when the interview is over or cancelled; and one task when the phone fails too. AC-4 is also false for a company that turned the fallback off.
- Evidence: ops-agents-service.ts:57-95; tests/queue-copilot.test.ts:147-213 tests most of them.
- Suggested fix: add a rule with these decisions in order, and add to the Given of AC-4: "the phone fallback is turned on, and the interview is still to come".
- Status: resolved
- Resolution: BR-11 gives the decisions in order, and AC-4 names the settings.
- Accepted by:

### F-16 [medium] Voice is required, but no criterion covers it
- Category: testability
- Where: REQ-3, AC-9
- Problem: REQ-3 wants chat and voice. No AC uses `channel = voice`, and AC-9 expects `source = "copilot_chat"` only, while voice writes `copilot_voice`. The spec also does not say where speech becomes text, although BR-6 is about where data may go. The website does it on the person's own computer and hides the button in a browser that cannot. A developer who reads only the spec could choose a cloud service.
- Evidence: copilot-agent-service.ts:17, :50 and :95; apps/web/components/copilot.tsx:99-123; tests/queue-copilot.test.ts:658-659 tests one spoken request.
- Suggested fix: add "BR-10: Speech is turned into text on the person's own device. No recording is sent or kept. A browser that cannot do this does not offer voice." Add to AC-9: "the same request with `channel = voice` has `source = "copilot_voice"`".
- Status: resolved
- Resolution: BR-10 and AC-9.
- Accepted by:

### F-17 [medium] A confirmed action can stay `running` for ever
- Category: missing_edge_case
- Where: BR-4, section 4 (`execution_status`)
- Problem: if the server stops between the yes and the API's answer, the action keeps the status `running`. Nothing ends it. A second yes answers "This has already been answered", although the person cannot know whether the interview was booked or cancelled.
- Evidence: copilot-agent-service.ts:214-220 (set to `running`, then refused) and :223-229 (the end is written only by the same request). No sweep looks at `running` (ops-agents-service.ts).
- Suggested fix: add "EC-7: An action that is `running` for more than 2 minutes is shown as `failed` with the text that the result is not known, and a link to the record to check it."
- Status: resolved
- Resolution: EC-7 and AC-26.
- Accepted by:

### F-18 [medium] The external expert is in the action table but in no criterion
- Category: testability
- Where: section 4, AC-3, AC-9
- Problem: the table gives an external expert interviews, free times, alerts and help, and nothing else. AC-9 checks a recruiter and an internal interviewer, and the two suites have no request from an external expert. A mistake that shows an expert the tasks or the candidates of the company would not be found. "Everyone on the hiring team" is also not clear: the code includes the role `ai_operator`, which E1 does not have among its six roles.
- Evidence: section 4; copilot-tools.ts:18; tests/evals/copilot.ts:7 (recruiter, interviewer, other company, candidate); E1.REQ-1.
- Suggested fix: add to AC-9: "an external expert can use only the last two rows of the table, and gets HTTP 403 `INC_AI_003` for the others". Name the roles in the last row.
- Status: resolved
- Resolution: AC-9 and AC-3 cover the external expert, and section 4 names `ai_operator`.
- Accepted by:

### F-19 [medium] E1 still describes another system
- Category: contradiction
- Where: section 1 (and S5 section 1)
- Problem: S6 is TypeScript in one Node.js process with a job table in PostgreSQL. E1 still has "4 Python 3.12 Intelligent Layer Lambda services" and "7 SQS/EventBridge/Step Functions workers", and its AC-7 and NFR-3 name Python Lambdas and SQS. A parent and a child that disagree leave the E1 criteria untestable as written.
- Evidence: E1 section 3 (line 33), NFR-3 (line 69) and AC-7 (line 119); S6 section 1; S5 section 1.
- Suggested fix: the lead adds one change-log line to E1 and changes section 3, ERR-1, NFR-3 and AC-7 to "the shared Node.js app". Until then, S5 and S6 should say that they differ from E1 here on purpose.
- Status: open
- Resolution: For the lead, who owns E1. S6 section 1 says that the difference is on purpose.
- Accepted by:

### F-20 [medium] The eval stage will not find the suites
- Category: testability
- Where: section 11
- Problem: the spec names `innoclique-copilot-v1` and `innoclique-copilot-v2`. The cases are in `tests/evals/copilot-v1.json` and `copilot-v2.json`, in their own format. CLAUDE.md says that golden sets live in `sdd/evals/`, and the sdd tool looks there for a folder with the suite's name and a `suite.json`. That folder does not exist, so the eval gate cannot run. Section 11 also leaves out E1's "critical JSON schema validity >= 99%".
- Evidence: CLAUDE.md:23; tools/sdd-aidlc/plugins/sdd/scripts/sddlib/evals.py:127-135 and workflow.py:461-477; tests/evals/copilot.ts:9; E1 section 11 (line 147).
- Suggested fix: say in section 11 where the suites are and which command runs them (`npm run eval:copilot`), or move them to `sdd/evals/`. Add the JSON measure, or say why it is not needed here.
- Status: resolved
- Resolution: Section 11 says where the suites are, how they run and when they move, and has the JSON measure.
- Accepted by:

### F-21 [medium] Parts of AC-1, AC-4 and AC-17 that no existing test proves
- Category: testability
- Where: AC-1, AC-4, AC-17, NFR-3
- Problem: (a) AC-1 and NFR-3 want the log line of an AI call with its values and the trace id, and NFR-3 wants one for every agent run. No test reads a log line. The tests check only the rows in the database. (b) AC-17 wants one critical alert for the org admins and an interview that has not changed. The test checks only the task.
- Evidence: llm-router-service.ts:111-114; ops-agents-service.ts:29 and :168; tests/queue-copilot.test.ts:300-342, :147-183 and :278-286.
- Suggested fix: keep the wording, and add these checks in the test stage.
- Status: open
- Resolution: The wording stays. The checks are added in the tests stage.
- Accepted by:

### F-22 [low] How long a chat and an open question last is not said
- Category: ambiguity
- Where: EC-5, AC-10
- Problem: the spec has one time, the 15 minutes for a yes. An open question takes an answer for 60 minutes. After a reload, only a chat of the last 12 hours comes back, with at most 30 lines. A test that waits longer would fail for a reason that the spec does not give.
- Evidence: copilot-agent-service.ts:78, :100 and :257-260.
- Suggested fix: add the three numbers to EC-5.
- Status: resolved
- Resolution: Added to EC-5.
- Accepted by:

### F-23 [low] AC-8 does not say what the person without the role sees
- Category: testability
- Where: EC-3, AC-8
- Problem: AC-8 gives the answer of the first two cases only. In the third case the person's session ends with the role, so the yes returns HTTP 401 `INC_AUTH_001` and not HTTP 403 `INC_AI_003`, which a reader would expect from BR-1.
- Evidence: packages/server-kit/http.ts:99-104; tests/copilot-actions.test.ts:418-426.
- Suggested fix: add to Then: "the third returns HTTP 401, because a session ends when its role is taken away".
- Status: resolved
- Resolution: Added to AC-8.
- Accepted by:

### F-24 [low] Small things that the website uses are missing from sections 3 and 4
- Category: ambiguity
- Where: section 3, section 4
- Problem: `tool` can also be `people_only` (delete or change access) and `none` (not understood). `GET /copilot/history` also returns the status `expired`. An answer can also hold `closes`, `quote` and `trace_id`. `GET /copilot/search` also takes `type=jobs`, while the spec speaks of candidates only.
- Evidence: copilot-tools.ts:395; copilot-agent-service.ts:104, :128, :143-150 and :259; search-index.ts:120.
- Suggested fix: add them to sections 3 and 4.
- Status: resolved
- Resolution: Added to sections 3 and 4.
- Accepted by:

### F-25 [low] A prompt's temperature is stored but never used
- Category: ambiguity
- Where: section 4, REQ-2
- Problem: a prompt version can be saved with a `temperature`, and changing it has no effect, because it is not sent to any model. Somebody who tunes a prompt would not notice. Section 12 says the same of `model_tier`, but not of this.
- Evidence: connections.ts:7; prompt-registry-service.ts:55.
- Suggested fix: say in section 4 that `temperature` is kept but not sent, or remove it from what can be saved.
- Status: resolved
- Resolution: Section 4 says that `temperature` is kept and not used.
- Accepted by:
