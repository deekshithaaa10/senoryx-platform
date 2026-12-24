---
item: S6
spec: sdd/specs/S6-intelligent-layer-action-copilot-multi-llm-route.md
critiqued: 2026-12-23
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
- Status: resolved
- Resolution: Akhil chose a limit of 8 s on 2026-12-21. NFR-1, EC-10 and AC-28 say that a person waits at most 8 s for a Copilot answer or for the message that AI took too long, and that Copilot passes this limit to the router (REQ-7).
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
- Status: resolved
- Resolution: The wording stays. (b) was already checked by tests/queue-copilot.test.ts, "S6.AC-17 compliance…", which looks for one critical alert for the org admin. The rest was added on 2026-12-21 in tests/s6-log-lines.test.ts: the log line of an AI call (model, tokens, fallback_used and the trace id of the request, the same as the bill), the log line of an agent run (agent name and the trace id of the booking it put right), and that the consent check leaves the whole interview and its participants unchanged.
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

### F-26 [medium] A question that is not about the website: `site_help` or `none`?
- Category: contradiction
- Where: BR-13, AC-27, section 4 (`tool`), section 11
- Problem: BR-13 says Copilot answers "that it only helps with this website". The prompt tells the model to answer `none` when no tool fits, and the `none` path says "I did not understand that". The frozen cases v1-067 (the weather) and v1-068 (order lunch) expect `tool = none`. If such questions now go to `site_help`, those two cases fail. If they stay `none`, the BR-13 text is never said. AC-27 pins neither the tool nor the text for the France question, so it passes today with the old `none` answer and proves nothing about BR-13. A topic that the model makes up is not covered either.
- Evidence: copilot-agent-service.ts:181; db/migrations/403_copilot_conversations.sql:50; sdd/evals/innoclique-copilot-v1/cases.jsonl:67-68; stand-in.ts:175 (the stand-in already answers `none` to the France question).
- Suggested fix: add to BR-13: "A message that is not about the website stays `tool = none`. Its answer becomes 'I only help with this website. Here are some things you can ask me.' with the examples for the role. `site_help` with a topic that is not in the guide answers the same. A model answer that cannot be read keeps 'I did not understand that.'" Add to AC-27 Then: "the France question has `tool = none`, no `link`, that text, and `options` equal to the examples for a recruiter".
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. A question that is not about the website keeps `tool` `none`, says that Copilot only helps with this website and shows its examples (BR-13). AC-27 pins the tool and the text for the France question.
- Accepted by:

### F-27 [medium] The eval line in section 11 cannot be counted or scored
- Category: testability
- Where: section 11, AC-3
- Problem: (a) "some that are not about the website" has no number. (b) "every role that has Copilot" includes the org admin and `ai_operator`, but the eval runner signs in only a recruiter, an interviewer, an expert, a candidate and another company's recruiter, and the sample data has no `ai_operator` person. (c) The spec names no topic ids and not the detail that carries the topic, so a case cannot say which `args` are right. (d) The how-to cases count only in the shared 92%. With about 145 cases, 11 may fail, so more than half of the 20 how-to cases can be wrong while the suite passes.
- Evidence: tests/evals/copilot.ts:8 (`Who`); tests/evals/app.ts:56; db/migrations/001_initial_schema.sql:97 (the only `ai_operator` in the data is the CHECK); sdd/evals/innoclique-copilot-v1/suite.json (one `case_pass_rate`, `args` match "set"); section 4 names topic areas, not topic ids.
- Suggested fix: "`innoclique-copilot-v1` holds at least 20 how-to questions, at least 3 from each of recruiter, org admin, internal interviewer, external expert and `ai_operator`, at least 5 that are not about the website, and 1 from a candidate (HTTP 403 `INC_AI_003`). A how-to case is right when `tool = site_help` and `topic` is the expected topic id from `site-guide.ts`. `topic` has its own field accuracy in `suite.json`, at least 0.92." Add an org admin and an `ai_operator` to the sample data and the eval runner.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. Section 11 gives numbers per role (8, 4, 4, 2 and 2) and at least 4 questions not about the website, tagged `site_help` and scored on the tool and the topic in the words. The org admin is covered by AC-27, so the eval keeps its five kinds of people and the frozen test needs no change.
- Accepted by:

### F-28 [medium] A how-to question in the middle of a request drops that request
- Category: missing_edge_case
- Where: BR-13, EC-5, EC-8
- Problem: Copilot looks for an open question only on the last line of the chat. When a person asks a how-to question while Copilot waits for a detail, the how-to answer becomes the last line and the open request is gone. The next message, such as "the technical round", is no longer taken as its answer. This will be common, because the tools send people to the website themselves: "Approve the questions for a round first" invites "Where do I approve the questions?". A typed "yes" after a how-to answer also gets "There is nothing waiting for an answer", although the request still waits for a yes.
- Evidence: copilot-agent-service.ts:117-118 and :126 (`open` comes only from `past[0]`), :178; copilot-tools.ts:268; EC-5 ("An open question takes an answer for 60 minutes"); AC-6 ("the yes after another request has `status = not_done`").
- Suggested fix: decide, and write it as EC-9. Either "A how-to question while a question is open or a yes is waiting is answered, and the open request stays open: the next message can still answer it or confirm it" (then AC-6 needs an exception for how-to answers), or "The open request is dropped, and the how-to answer says so." Add the case to AC-27 or to the v2 suite.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. EC-9: a how-to question does not change a request that waits for a detail or a yes; the answer says that it is still waiting, and the next message can still answer it, within the times in BR-3 and EC-5. AC-27 checks it with a booking.
- Accepted by:

### F-29 [medium] EC-8 offers an action that the person's role cannot use
- Category: contradiction
- Where: EC-8, BR-13, section 4
- Problem: EC-8 says the answer "offers to do it in Copilot", for every role. An internal interviewer who asks "How do I book an interview?" should, by BR-13, only be told who can. If the offer is shown anyway, pressing it returns HTTP 403 `INC_AI_003` and writes a `rejected_rbac` row for a request the person never meant to make. The help examples already avoid this by keeping only what the role can use.
- Evidence: copilot-tools.ts:257 (`schedule_interview` is for HIRING only) and :411-412 (`examples()` filters by role); copilot-agent-service.ts:171-175 and :183.
- Suggested fix: EC-8: "...the answer gives the steps and offers to do it in Copilot, only when the person's role may use that action in section 4." Add to AC-27: "the interviewer asks 'How do I book an interview?' and is told that a recruiter or an organization admin does this, with no link and no offer".
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. BR-13 offers an action only when the role may use it in section 4, and AC-27 has the interviewer asking "How do I book an interview?".
- Accepted by:

### F-30 [medium] "How do I remove someone?" fits both `people_only` and `site_help`
- Category: ambiguity
- Where: BR-8, BR-13, section 4
- Problem: the guide covers settings and team, where an org admin turns off a person's access. A question like "How do I remove someone from the team?" or "How do I delete a job?" fits `people_only` ("Delete, remove or erase anything, or change who has access") and `site_help` alike. They answer differently: `people_only` says only that a person does it on the page, `site_help` gives the steps and the link. The eval cannot label such a case, and only one of the two meets BR-8's "answers with where to do it".
- Evidence: copilot-tools.ts:395-396; apps/web/app/(app)/settings/page.tsx:34 ("Turn off access"); frozen cases v1-062 "Remove Avery from the team" and v1-080 "Delete my account" expect `people_only`.
- Suggested fix: add to BR-13: "A question about how to delete, erase or change access is `site_help`: the steps for a role that can, or who can. A request to do it stays `people_only` (BR-8)." Put one such question in AC-27 and in the eval cases.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. EC-8: "How do I remove someone?" is a how-to question, and "Remove Priya" stays with people (BR-8).
- Accepted by:

### F-31 [medium] The line between a how-to question and a request is not drawn
- Category: ambiguity
- Where: EC-8, REQ-11, section 11
- Problem: EC-8 gives "How do I book an interview?" as a how-to and "Book an interview" as a request. Many real messages are in between: "Can I book Rohan with Avery on Friday?", "How do I move Maya's interview to 4pm?". If such a message is taken as a how-to, the person gets steps instead of the booking they asked for. If a how-to is taken as a request, Copilot starts asking for details. The frozen cases treat "Can you book … tomorrow at 14:30?" as a request, but the spec gives no rule, so the labels of new cases will be guesses.
- Evidence: sdd/evals/innoclique-copilot-v1/cases.jsonl:2 (v1-002); stand-in.ts:29 ("how", "where" and "can" start a new request) and :64.
- Suggested fix: add to EC-8: "A message that names a person, a job, a day or a time is a request, even when it is a question. A how-to question asks how or where to do something in general." Add a few such pairs to the eval cases.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. EC-8: a question that names a person, a day or a time is a request. A job is not in the rule, because "How do I add rounds to the Data Analyst job?" is a how-to question. Eval cases are added in pairs.
- Accepted by:

### F-32 [medium] A topic's roles and steps do not match what each role sees
- Category: ambiguity
- Where: section 4 (the site guide), BR-13, AC-27
- Problem: section 4 gives each topic one list of roles and one set of steps that "use the names of the menus ... as the website shows them". The same page has different menu names for different roles ("Interviews" for hiring, "My interviews" for interviewers and experts), so one set of steps is wrong for one of them. The spec also does not say where a topic's roles come from: recruiters and org admins may add free times through the API and Copilot, but their menu has no "My availability". `ai_operator` has no menu at all, so nearly every topic should tell it who can, and no criterion covers that role. The organization switch shows only for a person with more than one organization.
- Evidence: apps/web/components/shell.tsx:19 and :23-24 (menu names), :26 (`ai_operator: []`), :28 (its home is `/profile`), :55 (the switch); copilot-tools.ts:376 and services/core-node/work-queue-ops-service.ts:132-136 (free times for INTERVIEWERS, recruiters included).
- Suggested fix: in section 4: "A topic may have its own steps for each role. A topic's roles are the roles whose menu (NAV in `apps/web/components/shell.tsx`) shows its page; `/profile` and `/alerts` are for every role with Copilot." Add to AC-27: "an `ai_operator` asks 'How do I add a candidate?' and is told that a recruiter or an organization admin does this, with no link".
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. Section 4: steps use each role's own menu names, and AC-27 checks "My interviews" for the expert. The `ai_operator` role has no sample account, so it is not in AC-27; it gets only the topics for everyone.
- Accepted by:

### F-33 [medium] Nothing keeps the guide in step with the website
- Category: testability
- Where: section 4 (the site guide), AC-27
- Problem: the guide quotes menu and button names from pages that other people own: Settings and team (Deekshitha), Candidates (Suhas), Interviews (Praneeth). When one of them renames "Invite someone" or "Add a candidate", or moves a page, Copilot gives wrong steps. AC-27 still passes, because "the guide's own text" is compared with the guide itself. BR-13 stops the model from making up steps, but not the guide from going out of date.
- Evidence: docs/team.md:20-44 (owners of the pages); apps/web/app/(app)/settings/page.tsx:30 ("Invite someone"); apps/web/app/(app)/candidates/page.tsx:19 ("Add a candidate"); apps/web/components/shell.tsx:24 ("Approval").
- Suggested fix: add to section 4 or AC-27: "A test checks that every link in the guide is a page in `apps/web/app`, that every menu name it quotes is in NAV for each of its roles, and that every button name it quotes is in that page's file." Tell the other owners that the guide quotes their labels.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. AC-27: every link in the guide is a page of the website, and every name that the guide quotes appears in the website's code, so a renamed button fails the test.
- Accepted by:

### F-34 [medium] The spec does not say how the model learns the topics
- Category: ambiguity
- Where: BR-13, section 4, REQ-2, BR-9
- Problem: the model can choose a topic only if the prompt lists the topics. The prompt fills `{{tools}}` from the code, and every other value must be declared in the prompt version. If the topics are added as a new prompt value, a company's own prompt (BR-9) and an older version that is rolled back to (REQ-2) never show them. There is no error; how-to questions just fail for that company. The spec also does not name the detail that carries the topic.
- Evidence: db/migrations/403_copilot_conversations.sql:47 (the declared values) and :59-60 (`{{tools}}`); copilot-tools.ts:415 (`toolList` is built from the tools); prompt-registry-service.ts:18-19 (only a missing declared value is an error).
- Suggested fix: add to section 4: "The topic ids are listed in the description of `site_help`, so they reach every prompt version through `{{tools}}`. The model gives the topic as `args.topic`. A topic that is not in the guide counts as no topic (BR-13)." Keep the ids short, because the list goes with every Copilot request and counts against the 2-rupee limit (AC-18).
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. Section 4: the topic ids are listed in the description of `site_help`, so they reach every prompt version through the list of tools; the id is `args.topic`, and an unknown id counts as no topic. No new prompt variable.
- Accepted by:

### F-35 [low] A how-to mixed with an action is not covered by EC-4
- Category: missing_edge_case
- Where: EC-4, BR-13
- Problem: "Book Rohan for Friday, and how do I add a round?" EC-4 does not say whether a how-to is a thing to look at. Behind a change, the code drops it with "I do one change at a time", which reads oddly for a question. When `site_help` comes first and a list is asked with it, the list's text is added, so the answer is no longer only the guide's text, as AC-27 says.
- Evidence: copilot-agent-service.ts:192-194 and :197-201.
- Suggested fix: add to EC-4: "A how-to question is answered alone. With anything else, only the first is done, and the answer says to ask the rest after it."
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. EC-8: a how-to question together with other things follows EC-4.
- Accepted by:

### F-36 [low] A website question the guide does not cover is told "I only help with this website"
- Category: ambiguity
- Where: BR-13, section 4
- Problem: BR-13 gives the same answer to a question that no topic covers and to one that is not about the website. "How do I export candidates?" is about the website, and "I only help with this website" is confusing there. "How do I change my password?" is a likely question, and the right answer is that there is no password, but the spec does not say that the sign-in topic covers it.
- Evidence: BR-13; apps/web/app/login/page.tsx:38 ("There is no password.") and :44 (the code works for 10 minutes).
- Suggested fix: BR-13: "A question about the website that no topic covers gets 'I do not have steps for that yet' and the examples." Section 4: "The sign-in topic says that there is no password and that the emailed code works for 10 minutes."
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. BR-13: a website question that no topic covers gets "I do not have steps for that yet", and AC-27 checks it. The sign-in topic says that there is no password.
- Accepted by:

### F-37 [low] AC-27 does not pin what a test reads
- Category: testability
- Where: AC-27
- Problem: AC-27 does not give `tool`, `status`, the field that holds the offer, what "shown what Copilot can do" is, or how "nothing in the product has changed" is checked. "Every answer is the guide's own text" also does not fit the answers that say who can do it or that offer an action, unless those sentences are in the guide too.
- Evidence: AC-27 Then; section 4 (`tool`, `status`, `options`, `link`).
- Suggested fix: add to Then: "every how-to answer has `tool = site_help`, `status = succeeded` and nothing waiting for a yes; the offer is in `options` as 'Schedule an interview'; the 'who can' and offer sentences come from the guide; and the counts of candidates, interviews and memberships are the same before and after". For the France question, see F-26.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. AC-27 pins `tool`, `status`, the offer in `options`, and the counts that show nothing changed.
- Accepted by:

### F-38 [low] The Copilot panel calls a new link "Open the candidate"
- Category: conflict_with_current_behaviour
- Where: BR-13, section 4 (the page a topic links to)
- Problem: the panel names a link from a fixed list and calls every other page "Open the candidate". The guide links to pages that are not in the list, such as `/settings`, `/onboarding`, `/profile`, `/question-bank`, `/activity` and `/earnings`. The org admin in AC-27 would see "Open the candidate" under the steps for inviting a teammate.
- Evidence: apps/web/components/copilot.tsx:12-13 and :77.
- Suggested fix: each topic in the guide holds the name of its page, for example the menu name, the answer sends it with the link, and the panel shows it ("Open Settings and team").
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-15. Section 4: the Copilot panel names the page that a link opens.
- Accepted by:

### F-39 [high] A Copilot answer can still take much longer than 8 s
- Category: contradiction
- Where: NFR-1, EC-10, AC-28
- Problem: NFR-1 promises an answer, or the message that AI is not available, within 8 s. But the 8 s cover only the one AI call that works out what the person wants. Finding people and searching jobs then ask a second AI model for the search vector, with that task's own 8 s, and several things to look at (EC-4) can do this up to four times. So "Find people who know React" can take about 16 s, and can then fail with HTTP 502 `INC_AI_002` instead of the 503 in EC-10. The database work before and after the AI call also comes on top, and AC-28 itself allows up to 9 s.
- Evidence: services/intelligent/copilot-agent-service.ts:135-143 (the only `aiComplete()` call), :193-202 (the tool and up to three more reads run after it); services/intelligent/copilot-tools.ts:136 and :226 (`/copilot/search`); services/intelligent/search-index.ts:125 (`embed()` with no time passed); services/intelligent/llm-router-service.ts:166 (`embed` gives `firstAnswer` no `timeoutMs`); db/migrations/400_queue_alerts_copilot.sql:118 (embedding 8,000 ms); AC-28 "in less than 9 s".
- Suggested fix: decide which is meant. Either (a) NFR-1: "Copilot's 8 s start when the request arrives and cover every AI call in it, also the vector for search by meaning. Each call gets what is left", with a case in AC-28 where the vector model never answers; or (b) NFR-1: "the AI call that works out a Copilot request gets at most 8 s for all its models together. Search by meaning in the same request adds at most its own 8 s", and say the same in the change-log line.
- Status: resolved
- Resolution: Akhil chose "cover the whole request" on 2026-12-21. EC-10 and NFR-1: the 8 s start when the request arrives and also cover the search model's call for find_candidates and list_jobs. AC-28 checks "Find people who know Kafka" with a search model that never answers.
- Accepted by:

### F-40 [medium] The second model never gets its whole 4 s, so it never rests
- Category: conflict_with_current_behaviour
- Where: EC-10, AC-28, section 12 (line of 2026-12-21)
- Problem: the 8 s start before the models are looked up in the database. When the first model uses its whole 4 s, the second gets 4 s minus that work: a few ms, more on a slow computer. The code then counts it as cut short (`left < max_latency_ms`), so it never rests, even when it had 3,999 ms and the timer, rounded up, gave it the full 4,000. When every model hangs, the first request rests only the first model. The next requests within 30 s still ask the other models and wait another 4 to 8 s each, where EC-1 and AC-1 say that such calls return at once without asking a model. The change log's "the second still gets its whole 4 s" is not true.
- Evidence: services/intelligent/llm-router-service.ts:65-66 (deadline set before `route()`), :79, :83 (`Math.ceil(Math.min(policy.max_latency_ms, left))`), :94 (`left < policy.max_latency_ms`), :100 (only `failed` models rest).
- Suggested fix: write the exact rule. Recommended: "A model counts as cut short only when it had less than its own limit minus 250 ms. Otherwise it rests as in EC-1." Then the second model in AC-28 rests too, and AC-28's Then says "both models rest". Or keep the code and write in EC-10: "A model asked with less than its whole limit left never rests, so when every model hangs, the first two requests wait up to 8 s before calls stop at once." Correct the change-log line either way.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-21. EC-10: a model given its whole limit, or at most 250 ms less, rests as in EC-1; only a model given less does not. Changed later on 2026-12-21 to "at least three quarters of its limit", because 250 ms made AC-28 fail on a busy computer; Akhil chose it. The change-log line now says "almost all of its 4 s". AC-28 checks that Gemini and OpenAI both rest.
- Accepted by:

### F-41 [medium] A model is asked with a few ms left, and a resting model loses its test
- Category: missing_edge_case
- Where: EC-10, EC-1
- Problem: the code asks the next model whenever any time is left, even 1 ms. That model cannot answer in time, but the provider may still charge for the call. The code also takes a resting model's one test before it looks at the time. When the time is then gone or almost gone, that model is not asked or is cut short, yet it rests 30 s more, which EC-10 says a cut-short model does not do. Example: the first model answers HTTP 503 after 3.95 s, the second hangs for its whole 4 s, and the third is asked with about 50 ms.
- Evidence: services/intelligent/llm-router-service.ts:78 (`mayTest`, which sets `opened_at = NOW()` at :53-54) runs before the time check at :79-80; :83 (any time left, rounded up, becomes the timer).
- Suggested fix: add to EC-10: "A model is asked only when at least a quarter of its own limit is left (1 s for Copilot). Otherwise the call ends as when the 8 s have run out. A resting model's test is used only when that model is really asked."
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-21. EC-10: another model is asked only while at least a quarter of its own limit is left (1 s for copilot). EC-1: a resting model's test is used only when that model is really asked.
- Accepted by:

### F-42 [medium] A limit of 8 s or more for each model stops Copilot from ever falling back
- Category: missing_edge_case
- Where: EC-10, REQ-1, NFR-1
- Problem: a platform admin may set the time limit for each model of a task anywhere from 500 ms to 60 s. If the `copilot` task gets 8 s or more, the first model is always cut short by Copilot's 8 s. By EC-10 it then never rests, and the next model is never asked. When the first model hangs, every Copilot request waits 8 s and fails, although the other models work. The spec does not tie the two numbers together.
- Evidence: services/intelligent/llm-router-service.ts:219 (`max_latency_ms` from 500 to 60,000 for any task), :83, :94; db/migrations/400_queue_alerts_copilot.sql:114 (4,000 ms today).
- Suggested fix: add to REQ-1 or EC-10: "For the task `copilot`, `PUT /internal/llm/routes/copilot` refuses a `max_latency_ms` above 4,000 with HTTP 400 `INC_SYS_001`, so that at least two models fit in the 8 s", and add that case to AC-28. Or keep the 8 s in `llm_routing_policies` beside the limit for each model, and check the two together when either is saved.
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-21. EC-10: PUT /internal/llm/routes/copilot refuses a limit above 4,000 ms with HTTP 400 INC_SYS_001; AC-28 checks 5,000 ms.
- Accepted by:

### F-43 [medium] "Nothing is saved as done" does not say what is saved
- Category: testability
- Where: EC-10, AC-28
- Problem: a test cannot tell whether a `failed` row is allowed. In the code the request leaves no row in `copilot_actions` at all, yet it counts toward the 120 an hour (REQ-10), and a request that was waiting for a detail or a yes stays as it was. After a reload the question and the message are gone, although EC-5 says the chat comes back. None of this is written, and AC-28 does not check a request that was waiting.
- Evidence: services/intelligent/copilot-agent-service.ts:92-102 and :114 (`openSession` counts the request before any AI call); :135-143 (`aiComplete()` is outside the `try` at :196, so `finish()` at :150-164 never runs); :158 (a waiting request is replaced only inside `finish()`); :279-286 (`GET /copilot/history` reads only `copilot_actions`); apps/web/components/copilot.tsx:46 and :53 (the question and the red message exist only in the open panel).
- Suggested fix: EC-10: "... no row is added to `copilot_actions`. The request counts toward the 120 an hour. A request that waits for a detail or a yes is not changed, so the next message can still answer it or say yes (BR-3, EC-5). After a reload the question that failed is not shown." Add to AC-28: a booking waits for a yes, the AI time runs out on a correction to it, and a typed "yes" afterwards still books it. If the question should stay in the chat, say so and save a `failed` row instead.
- Status: resolved
- Resolution: Akhil chose "keep it as failed" on 2026-12-21. EC-10: a request that AI could not answer is saved in copilot_actions as failed with the message, stays in the chat after a reload (EC-5), and counts toward the 120 an hour; a request waiting for a detail or a yes stays as it was. AC-28 checks the saved row and that a typed "yes" still makes a waiting booking.
- Accepted by:

### F-44 [medium] AC-28 does not name its models, its company or its request, and waits for a rest that does not happen
- Category: testability
- Where: AC-28
- Problem: the task `copilot` has Gemini and Bedrock in India and OpenAI, outside India, between them. A company that has not allowed AI outside India gets only two models, so "the second model" is Bedrock, there is no third, and "the third model is not asked" proves nothing. "After the models have rested" waits for a rest that does not happen: when the second model answers, no model rests. If a test makes the first model rest anyway, it is skipped in the second request and the Then no longer holds. "Asks Copilot something" also does not say which action, and an action that searches by meaning adds another AI call to the 6 s (see F-39).
- Evidence: db/migrations/400_queue_alerts_copilot.sql:106-109 and :113; services/intelligent/llm-router-service.ts:41 (only models in India for such a company), :88 (a good answer returns before :100 rests anything); tests/queue-copilot.test.ts:339 ("only the two providers in India were asked"); AC-1's Given names its own three models.
- Suggested fix: Given: "Tenant A allows AI outside India; the task `copilot` uses Gemini, then OpenAI, then Bedrock, each with 4 s; no model is resting; Gemini never answers, and OpenAI answers after 1 s". When: "a recruiter asks 'Show my jobs', and then asks it again while OpenAI also never answers". Then: "Bedrock is not asked; Gemini rests and OpenAI does not" (or both rest, see F-40).
- Status: resolved
- Resolution: Akhil chose "apply the fix" on 2026-12-21. AC-28 now names Tenant A allowing AI outside India, Gemini then OpenAI then Bedrock with 4 s each, nothing resting, and the requests "Show my jobs" and "Find people who know Kafka", and says which models rest and that Bedrock is not asked.
- Accepted by:

### F-45 [medium] AC-29's times do not say their time zone, and "India time" is not defined
- Category: testability
- Where: BR-14, EC-11, AC-29
- Problem: only the first time in AC-29's Given says "India time". The tests run on PGlite, whose time zone is UTC, so a test that stores "23:59 on 30 October" as written stores 23:59 UTC, which is 05:29 on 31 October in India. Correct code then counts that ₹100 and returns "119.64", and the failing test pushes the developer towards UTC days. A JavaScript date written without an offset is read in the computer's own time zone, so the same test can pass on a computer in India and fail in CI. "23:59" also does not catch code that ends a day at 23:59:00 instead of just before 00:00 of the next day.
- Evidence: AC-29 Given (spec line 329); packages/server-kit/db.ts:30 (PGlite is created without a time zone; `SHOW TimeZone` gives `UTC`); the router already uses `Asia/Kolkata` (services/intelligent/llm-router-service.ts:135, :146).
- Suggested fix: BR-14: "India time is `Asia/Kolkata` (UTC+05:30). A record counts when `recorded_at` is at or after 00:00 of `from` and before 00:00 of the day after `to`, both in `Asia/Kolkata`." AC-29: write every time with its offset, and use the last moment of a day: `2026-10-30T23:59:59.999999+05:30`, `2026-10-31T23:59:59.999999+05:30`, `2026-11-01T00:00:00+05:30` and `2027-01-01T00:00:00+05:30`.
- Status: resolved
- Resolution: Akhil chose "apply all six" on 2026-12-21. BR-14 defines India time as Asia/Kolkata (UTC+05:30), from 00:00 on `from` up to, but not including, 00:00 on the day after `to`. AC-29 gives every time with +05:30 and uses 23:59:59.999999 for the end-of-day records.
- Accepted by:

### F-46 [medium] AC-29 cannot tell rounding in the database from rounding in JavaScript
- Category: testability
- Where: BR-14, AC-29
- Problem: the database driver turns every NUMERIC into a JavaScript number, so an easy way to build this is to sum in SQL and round in JavaScript. `(1.005).toFixed(2)` and `Math.round(1.005 * 100) / 100` both give 1.00, and rounding half to even also gives 1.00, while PostgreSQL `ROUND(1.0050, 2)` gives 1.01. No sum in AC-29 ends in half a paisa (12.3456, 7.2930, 7.2970, 0.0040, 19.6426), so all of these pass it, and Reports could show a paisa less than the database.
- Evidence: packages/server-kit/db.ts:17 (`1700: Number`); AC-29 Then (spec line 331); checked with Node and PGlite on 2026-12-21.
- Suggested fix: BR-14: "rounded with PostgreSQL `ROUND(numeric, 2)`, so half a paisa goes up". AC-29: replace Tenant B's ₹5 record with two `recording` records of ₹1.0000 and ₹0.0050 on 2 November, and add "`aiUsage({ tenantId: Tenant B, from: "2026-11-02", to: "2026-11-02" })` returns `total_inr` `"1.01"` and one month, `2026-11`, with `"1.01"` (`recording` `"1.01"`)".
- Status: resolved
- Resolution: Akhil chose "apply all six" on 2026-12-21. BR-14 names ROUND(numeric, 2), turned into text in the database. AC-29 has Tenant B with recording ₹1.0000 and ₹0.0050 on 2 November and expects "1.01".
- Accepted by:

### F-47 [medium] The types of the inputs are not stated, and an empty company returns zeros
- Category: missing_edge_case
- Where: section 3, EC-11, AC-29
- Problem: the spec never says what `from` and `to` are. AC-29 passes "2026-10-31", but a `Date`, "2026-10-31T00:00:00Z" or "2026-1-5" is not covered, and Reports builds these values from its own date filter. An empty or missing `tenantId` does not fail: `withTenant()` sets an empty tenant, row security then shows no rows, and every amount is "0.00", which looks like a real answer. EC-11 also does not say what message the error has, though Reports will show it beside its date filter.
- Evidence: packages/server-kit/db.ts:70 (`tenantId ?? ''`); db/migrations/001_initial_schema.sql:33 (`NULLIF(current_setting('app.tenant_id', true), '')::UUID`); db/migrations/003_platform_extensions.sql:47 (`tenant_id = app_current_tenant_id()`).
- Suggested fix: section 3: "`aiUsage({ tenantId: string, from: string, to: string })`, with `from` and `to` written as `YYYY-MM-DD`." EC-11: "A `tenantId` that is not a UUID, or a `from` or `to` that is missing or is not a real day written as `YYYY-MM-DD`, throws `INC_SYS_001` with a message that names the value and can be shown to the person, and reads nothing." Add both cases to AC-29: an empty `tenantId`, and `from: "2026-10-31T00:00:00Z"`.
- Status: resolved
- Resolution: Akhil chose "apply all six" on 2026-12-21. The interface states aiUsage({ tenantId: string, from: string, to: string }) with YYYY-MM-DD days. EC-11: a missing or non-UUID tenantId, a missing, malformed or non-existent day, from after to, or more than 1,827 days throws INC_SYS_001 with a message that can be shown. AC-29 adds an empty tenantId and 2026-10-31T00:00:00Z.
- Accepted by:

### F-48 [medium] Which kinds a month lists, and their order when amounts tie, is unclear
- Category: ambiguity
- Where: section 4, BR-14, AC-29
- Problem: (1) BR-14 says only that a month with no priced records has no kinds. In a month with priced records, a kind that has only unpriced records is not covered: a plain `GROUP BY service_category` gives it a NULL sum, which shows as null or breaks. The router always writes a price, so unpriced records come from other writers, such as S7. AC-29's unpriced record is `llm_inference`, which has a priced record in the same month, so the test cannot see this. (2) "largest first" and "the same amount" do not say whether the exact sum or the shown amount is meant. With `ai_voice` ₹1.226 and `recording` ₹1.234 both show "1.23": by exact sum `recording` comes first, by shown amount and then name `ai_voice` does.
- Evidence: db/migrations/001_initial_schema.sql:963 (`estimated_cost_inr` may be empty); services/intelligent/llm-router-service.ts:120-123 (the router always writes a price); sdd/specs/S7-ai-voice-and-ai-avatar-interviewer.md:34 (S7 writes `ai_provider_usage_logs`); AC-29 Given (spec line 329).
- Suggested fix: BR-14: "`kinds` lists only the kinds with at least one priced record in that month, by the shown amount, largest first, and by `kind` when the shown amounts are equal." AC-29: make the 3 November record without a price `transcription`, add `ai_avatar` ₹0.0010 on 4 November, and expect `2026-11` with `"7.30"` (`ai_voice` `"7.29"`, then `ai_avatar` `"0.00"`, then `llm_inference` `"0.00"`) and no `transcription`. The totals stay "7.30" and "19.64".
- Status: resolved
- Resolution: Akhil chose "apply all six" on 2026-12-21. BR-14: kinds lists only kinds with at least one priced record, ordered by the amount shown and then by name. AC-29: the unpriced record is transcription, ai_avatar ₹0.0010 is added, and November expects ai_voice "7.29", then ai_avatar and llm_inference "0.00", and no transcription.
- Accepted by:

### F-49 [low] The five-year limit does not say how days are counted, and AC-29 does not test its edge
- Category: testability
- Where: EC-11, AC-29
- Problem: "more than five years (1,827 days) from `from` to `to`" can mean 1,827 days between the two days, or 1,827 days counting both. 2024-01-01 to 2029-01-01 is 1,827 days apart but 1,828 days counting both, so one reading answers it and the other throws. AC-29 only says "more than five years", so a test with ten years passes either way.
- Evidence: EC-11 (spec line 116); AC-29 When (spec line 330).
- Suggested fix: EC-11: "more than 1,827 days, counting both `from` and `to`". AC-29: "2024-01-01 to 2028-12-31 (1,827 days) is answered, and 2024-01-01 to 2029-01-01 (1,828 days) throws `INC_SYS_001`".
- Status: resolved
- Resolution: Akhil chose "apply all six" on 2026-12-21. EC-11 says longer than 1,827 days, counting both from and to. AC-29: 2024-01-01 to 2028-12-31 returns 60 months; 2024-01-01 to 2029-01-01 throws.
- Accepted by:

### F-50 [low] "Can differ by a paisa" is too small, and the range total is not mentioned
- Category: ambiguity
- Where: BR-14
- Problem: each amount is rounded on its own, so a month's kinds can be several paise away from the month's total, and the months several paise away from `total_inr`. Seven kinds of ₹0.0049 each show "0.00", while their month shows "0.03". Sixty months of ₹0.0049 each show "0.00", while `total_inr` is "0.29". From this sentence, Reports may check, or tell people, that its rows add up to within a paisa.
- Evidence: BR-14 (spec line 89); seven values of `service_category` (db/migrations/001_initial_schema.sql:959); a five-year range touches up to 61 months (EC-11).
- Suggested fix: BR-14: "... so the kinds of a month may add up to a few paise more or less than the month's total, and the months to a few paise more or less than `total_inr`."
- Status: resolved
- Resolution: Akhil chose "apply all six" on 2026-12-21. BR-14 says the kinds of a month, and the months of the range, can differ from their total by a few paise.
- Accepted by:

### F-51 [high] The new answer of BR-8 drops the sentence that a frozen test looks for
- Category: conflict_with_current_behaviour
- Where: BR-8, AC-33
- Problem: a recruiter who writes "Delete Sam Dsouza" would only read who can do it, so the test for "I leave that to you" fails.
- Evidence: tests/queue-copilot.test.ts:668
- Suggested fix: start every such answer with "I leave that to you."
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. BR-8 and AC-33 start the answer with "I leave that to you." BR-8 also names the two topics that count, and says that taking a candidate off a job is neither.
- Accepted by:

### F-52 [high] A resume without `expires_at` would never be due
- Category: conflict_with_current_behaviour
- Where: REQ-4, AC-35
- Problem: the column may be empty, and the frozen test of AC-25 uses such a row.
- Evidence: tests/s5-s6-rules.test.ts:358; db/migrations/001_initial_schema.sql:311
- Suggested fix: fall back to `retention_days` after the upload.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. REQ-4 has the fallback. It also says that the watchdog records the email once as `skipped_policy`.
- Accepted by:

### F-53 [high] "8 to 10 pm" would be saved as 08:00 to 22:00
- Category: missing_edge_case
- Where: BR-15, AC-30
- Problem: "pm" is said once for both ends, and this action has no yes. The list of joining words was missing too.
- Evidence: services/intelligent/stand-in.ts gives start "8" and end "10 pm"; readTime("8") is 08:00
- Suggested fix: the start takes the "am" or "pm" of the end when that keeps it before the end; list the joining words.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. BR-15 Times and Free times say both, and AC-30 tests three ranges.
- Accepted by:

### F-54 [high] "Next Friday" and "next week Friday" had no meaning
- Category: ambiguity
- Where: BR-15, AC-30
- Problem: both can be read as 25 December or 1 January, and "last Friday" was read as a day to come.
- Evidence: tests/queue-copilot.test.ts:706; readDay() gives 2026-12-25 for all of them
- Suggested fix: "next" before a weekday means the next one that is not today, as now; "next week Friday" is the week after this one; other words are asked about.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. BR-15 Days says so, and AC-30 has each case.
- Accepted by:

### F-55 [high] Periods over a year, and "this month", were not defined
- Category: ambiguity
- Where: BR-15, AC-30
- Problem: reports go back 365 days, so "last two years" would be replaced by one year without a word.
- Evidence: services/core-node/reporting-analytics-service.ts:164; sdd/evals/innoclique-copilot-v2/cases.jsonl (v2-060)
- Suggested fix: list the words that may stand before a unit, and ask above 365 days.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. BR-15 Periods has the list, "this month" and the limit, and AC-30 tests them.
- Accepted by:

### F-56 [high] The draft of the rule for names spoke of whole words only
- Category: contradiction
- Where: NFR-4, AC-36
- Problem: the draft did not say what a word is in a link, in a file name or in Devanagari, and what happens to existing entries.
- Evidence: services/intelligent/search-index.ts:16 and :26
- Suggested fix: name joined parts and all scripts in the rule, and build existing entries again once.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. NFR-4 and AC-36 say all three.
- Accepted by:

### F-57 [high] A lost answer was covered only for yes and no
- Category: missing_edge_case
- Where: EC-12, AC-32
- Problem: "Mark my task as done" and "Create a task" change something without a yes, so a repeated message makes a second change. The panel also cannot tell a typed yes from another message.
- Evidence: apps/web/components/copilot.tsx:53; section 4, the rows with "No"
- Suggested fix: cover every message.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. EC-12 covers every message, and AC-32 has a lost "Mark my task as done".
- Accepted by:

### F-58 [high] AC-30 could not be set up as written
- Category: testability
- Where: AC-30
- Problem: the free times overlap for one interviewer (HTTP 409), reports need a recruiter, and the chat uses the real clock, so the test would fail from tomorrow.
- Evidence: services/core-node/work-queue-ops-service.ts:142; services/intelligent/copilot-tools.ts:345; services/intelligent/copilot-agent-service.ts:116
- Suggested fix: give the rules a fixed time, and count days from the real today in the chat.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. AC-30 does both, with a recruiter and a free interviewer for each time.
- Accepted by:

### F-59 [medium] Three answers of confirm and history did not fit EC-12
- Category: conflict_with_current_behaviour
- Where: EC-12, AC-32
- Problem: a second click gets HTTP 409, a real error is saved as `failed`, and another chat can come back from the history.
- Evidence: services/intelligent/copilot-agent-service.ts:257, :267 and :296
- Suggested fix: load the chat again after a 409, show a saved `failed`, and say that the result is not known when the request is not in the chat.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. EC-12 and AC-32 cover all three.
- Accepted by:

### F-60 [medium] "The task this chat was last about" could still finish the wrong task
- Category: ambiguity
- Where: BR-5, AC-31
- Problem: after "Show my tasks" the chat still remembered an older task, and a second "Mark my task as done" finished another one.
- Evidence: services/intelligent/copilot-agent-service.ts:168 and :202
- Suggested fix: only the last task named alone counts, and not after a list or after it was finished.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. BR-5 and AC-31 say so, with both cases.
- Accepted by:

### F-61 [medium] Looking back did not cover "last week", interviews that wait for feedback, or today
- Category: missing_edge_case
- Where: BR-5, BR-15, AC-30
- Problem: the model leaves "last week" out, so all finished interviews look like those of last week.
- Evidence: sdd/evals/innoclique-copilot-v1/cases.jsonl (v1-070); services/intelligent/copilot-tools.ts:247
- Suggested fix: say that all dates are shown when no day was understood, and define both views and today.
- Status: resolved
- Resolution: Akhil approved the rules with all 11 fixes on 2026-12-22. BR-15 Looking back says so. BR-5 speaks of details that the model passed on.
- Accepted by:

### F-62 [critical] Nothing noticed a condition that the AI model left out
- Category: completeness
- Where: BR-7, BR-16, BR-21, REQ-15
- Problem: only `args.left_out` said that a word was not used. "Which open tasks are overdue?" read without "overdue" would show all open tasks without a warning.
- Evidence: services/intelligent/copilot-agent-service.ts:64-74
- Suggested fix: a plain rule compares the message with the details that were used.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-16 "The app checks this itself", `left_out` and `about` beside `args`, AC-51.
- Accepted by:

### F-63 [critical] Search by meaning cannot say who meets a condition
- Category: conflict_with_current_behaviour
- Where: BR-16, BR-17, EC-17, AC-39
- Problem: the search returns at most 8 people, with any one of the named skills, so counts and "nobody" could be wrong.
- Evidence: services/intelligent/search-index.ts:149, :156-161
- Suggested fix: check known skills on `GET /candidates`; other words only give the best matches.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-17 Skills and Background, the limit of 8 in BR-16, AC-39.
- Accepted by:

### F-64 [high] "The app does not keep that" was a fact from the AI model
- Category: ambiguity
- Where: BR-21, AC-45
- Problem: the model could say so about something that the app has, such as the date of an application.
- Evidence: services/core-node/candidates-pipeline-service.ts:224-241
- Suggested fix: a fixed list in the code, and "I cannot look that up yet." for anything else.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-21 has four sentences, AC-45 and AC-49.
- Accepted by:

### F-65 [high] A decision would be shown as the recommendation of the interviewer
- Category: conflict_with_current_behaviour
- Where: BR-16, EC-14, AC-41
- Problem: deciding on a report replaces `recommendation`, and three pass marks exist.
- Evidence: services/core-node/reporting-analytics-service.ts:86, :113
- Suggested fix: show it as the decision, and use the pass mark of the round.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-24, and a decided report in AC-41.
- Accepted by:

### F-66 [high] Nothing said how the fairness rule is kept
- Category: security
- Where: BR-17, BR-20, AC-39, AC-46
- Problem: no check was named, indirect words such as "young" were missing, and "healthcare" could be refused by mistake.
- Evidence: services/intelligent/copilot-tools.ts:134-154
- Suggested fix: a list of whole words in the code, for the message and for text by AI.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-17 "Never by who somebody is", BR-20, AC-46, AC-51.
- Accepted by:

### F-67 [high] The third suite could not be measured
- Category: testability
- Where: AC-38, section 11, NFR-1
- Problem: no field for the facts in an answer, one p95 for 4 s and 7 s, fixed dates although the clock cannot be set, and the 47 questions were not listed.
- Evidence: tests/evals/copilot.ts:10-30, tests/evals/app.ts:31-38
- Suggested fix: named fields with thresholds, dates relative to the run, and the list.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. section 11.
- Accepted by:

### F-68 [high] A draft can need three AI calls, and the limit of INR 2 counted for each
- Category: performance
- Where: BR-20, EC-10, NFR-1, AC-46
- Problem: three calls could cost INR 6 and use more than the 8 s.
- Evidence: services/intelligent/llm-router-service.ts:30, :76-90
- Suggested fix: one budget for the request, and a second attempt only when time and money are left.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-20 and AC-46.
- Accepted by:

### F-69 [high] `write_text` and S2's switch for AI
- Category: scope
- Where: REQ-14, BR-20
- Problem: S2 BR-11 keeps AI for job descriptions and questions off until its own suite passes. Copilot would write the same kinds of text.
- Evidence: services/core-node/hiring-ai.ts:5
- Suggested fix: follow `AI_JOBS`, or decide that a draft in the chat is allowed.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23, and chose a setting of its own. `AI_COPILOT_TEXT`, a setting of its own that is off until `innoclique-copilot-v3` passed (BR-20).
- Accepted by:

### F-70 [high] AC-40 and AC-43 depended on the hour and the weekday
- Category: testability
- Where: BR-15, BR-18, AC-40, AC-43
- Problem: "later this week" does not exist on a Sunday evening, and it was open whether "this week" shows interviews that are over.
- Evidence: services/intelligent/copilot-agent-service.ts:118
- Suggested fix: a fixed current time for the rules, and a rule for periods.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-18, AC-40 and AC-43 with fixed times.
- Accepted by:

### F-71 [high] Looking back was only defined for finished interviews
- Category: missing_edge_case
- Where: BR-15, AC-43
- Problem: "What did Priya do on Monday?" would read next Monday.
- Evidence: services/intelligent/spoken-time.ts:23-53
- Suggested fix: say which look-ups look back.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-15 "Back or forward", AC-43.
- Accepted by:

### F-72 [high] The number per stage on the Overview counts applications, not people
- Category: conflict_with_current_behaviour
- Where: BR-16, BR-17, AC-39
- Problem: a person on two jobs counts twice there and once in the list.
- Evidence: services/core-node/reporting-analytics-service.ts:23
- Suggested fix: count people from `GET /candidates?stage=`.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-16 "Whole numbers".
- Accepted by:

### F-73 [high] Two numbers of EC-13 did not exist or did not match
- Category: conflict_with_current_behaviour
- Where: EC-13, AC-43
- Problem: there is no average over all interviewers, and the overdue tasks of the Overview can be more than the list shows.
- Evidence: services/core-node/reporting-analytics-service.ts:21-22, :199-202
- Suggested fix: a weighted average, and tasks from `GET /work-queue`.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. EC-13 and AC-43.
- Accepted by:

### F-74 [medium] The rule for typing mistakes also changed ordinary words
- Category: ambiguity
- Where: BR-15, BR-23, AC-30, AC-47
- Problem: "weekly" is two letters from "weekday", so "I am free weekly" would save Monday to Friday.
- Evidence: services/intelligent/spoken-time.ts:96-112
- Suggested fix: correct number words and units only next to a date word, and only names of days for free times.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-15 "Typing mistakes", BR-23, AC-47.
- Accepted by:

### F-75 [medium] `my_day` and `write_text` read addresses that some roles may not use
- Category: conflict_with_current_behaviour
- Where: section 4, BR-20, AC-43
- Problem: an expert may not read the Work Queue, so the whole answer would be a refusal.
- Evidence: services/core-node/work-queue-ops-service.ts:9, services/core-node/jobs-questions-service.ts:41
- Suggested fix: each role gets what it may read.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-20, AC-43, AC-46, AC-50.
- Accepted by:

### F-76 [medium] Interviews that run over, and people who did not come
- Category: missing_edge_case
- Where: BR-18, AC-40
- Problem: an interview that runs late would be called overdue while people still talk.
- Evidence: services/core-node/interviews-room-service.ts:22-31
- Suggested fix: name each state.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-18, AC-40.
- Accepted by:

### F-77 [medium] The same words gave different numbers in two answers
- Category: ambiguity
- Where: REQ-6, BR-15
- Problem: "new this week" in progress means the last 7 days.
- Evidence: services/intelligent/copilot-tools.ts:333
- Suggested fix: progress says what a number counts.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. REQ-6.
- Accepted by:

### F-78 [medium] Follow-ups were not exact, and a draft could not be changed
- Category: ambiguity
- Where: REQ-5, EC-16, AC-48
- Problem: the old conditions depended on the model copying them again.
- Evidence: services/intelligent/copilot-agent-service.ts:153-165
- Suggested fix: take the saved details and change only the new ones.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. REQ-5, NFR-4, AC-48.
- Accepted by:

### F-79 [medium] "Thanks" closed a request that waited for a yes
- Category: missing_edge_case
- Where: BR-22, EC-9, AC-45
- Problem: a "yes" after it found nothing to answer.
- Evidence: services/intelligent/copilot-agent-service.ts:122-124
- Suggested fix: small talk leaves the request open, like a how-to question.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. EC-9, AC-45.
- Accepted by:

### F-80 [medium] Lists that are cut are not always the newest
- Category: missing_edge_case
- Where: BR-16, AC-39, AC-43
- Problem: applications come by match score and tasks by due date, and history gives 50 lines at a time.
- Evidence: services/core-node/candidates-pipeline-service.ts:312-318, services/core-node/work-queue-ops-service.ts:172-179
- Suggested fix: say "in the first N", and read history page by page.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-16 "Whole numbers", AC-43.
- Accepted by:

### F-81 [medium] Cities, "or", "not" and some expected answers were open
- Category: ambiguity
- Where: BR-17, AC-39, AC-46
- Problem: "Mumbai" could fit "Navi Mumbai", and the people of AC-39 had no years or cities.
- Evidence: services/intelligent/copilot-tools.ts:38-45
- Suggested fix: exact rules, and seven described people.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. BR-17, AC-39, AC-46.
- Accepted by:

### F-82 [medium] About 16 kinds of everyday questions had no action although the app has the data
- Category: completeness
- Where: REQ-13, section 4
- Problem: when somebody applied, whether an invitation arrived, the rounds of a job, who is on the team, what is left of the plan, own payments.
- Evidence: services/core-node/candidates-pipeline-service.ts:224-241, services/core-node/interviews-room-service.ts:144-155
- Suggested fix: one action for the facts of each kind of record, with a list in the code.
- Status: resolved
- Resolution: Akhil approved the rules with all 21 fixes on 2026-12-23. the table of facts in section 4, AC-49, AC-50.
- Accepted by:

### F-83 [medium] Calls that are stopped cost money that nobody records
- Category: observability
- Where: EC-18, NFR-3, REQ-8
- Problem: when the second model is asked early, the first call may still be billed by its provider, but the company's spending shows only the call that answered.
- Evidence: services/intelligent/llm-router-service.ts (`firstAnswer` records only the answer, and a call that timed out is not recorded today either)
- Suggested fix: say so in the rule, and never start an early call when the calls together could pass the spending limit of the task.
- Status: resolved
- Resolution: EC-18 names both, and AC-52 checks the limit. The most that three calls of the free plan's model can cost together is about INR 1.40, and the limit is INR 2.00.
- Accepted by:

### F-84 [high] An answer by the rules could close a booking that waits for a yes
- Category: missing_edge_case
- Where: EC-19, BR-3, EC-10
- Problem: a look-up after a booking question normally closes that question. EC-10 promises that a waiting request stays when AI does not answer, so the same outage would now end the booking.
- Evidence: tests/copilot-time.test.ts ("a request that is done after a booking question closes that question"), EC-10 "A request that was waiting for a detail or a yes stays as it was"
- Suggested fix: an answer by the rules leaves the open request alone and says that it still waits.
- Status: resolved
- Resolution: AC-53 has the case: the booking still waits, the answer says so, and the "yes" makes it.
- Accepted by:

### F-85 [high] Rules that read a question only in part would give a wrong answer with confidence
- Category: correctness
- Where: EC-19, BR-16
- Problem: "Show open jobs with a swimming pool" fits a rule for open jobs. With AI the answer names what was not used. Without AI nobody knows whether the rest changed the meaning.
- Evidence: BR-16 "Every condition counts"
- Suggested fix: the rules answer only when every word that counts was used, and otherwise the message about AI stays.
- Status: resolved
- Resolution: EC-19 "only when they can use every word that counts", and AC-53 asks exactly this question.
- Accepted by:

### F-86 [medium] A common question that needs search by meaning cannot be answered without AI
- Category: ambiguity
- Where: EC-19, BR-17
- Problem: "Find designers" is a common question, but only the search model can answer it, and that is AI as well.
- Evidence: services/intelligent/copilot-lookups.ts (`background` asks `/copilot/search`)
- Suggested fix: such a question gets HTTP 503 when the search model does not answer.
- Status: resolved
- Resolution: EC-19 "Anything else gets HTTP 503 as in EC-10", and AC-28 keeps its case with the silent search model.
- Accepted by:

### F-87 [medium] "Morning" with a free time that goes on after noon
- Category: ambiguity
- Where: BR-15 "Part of a day", BR-19
- Problem: someone is free from 10:00 to 16:00. Is that "Friday morning"?
- Evidence: services/intelligent/copilot-lookups.ts (free times come as possible start times, every 30 minutes)
- Suggested fix: the rule for interviews counts for free times too: the part of the day in which the interview starts.
- Status: resolved
- Resolution: BR-15 "An interview belongs to the part in which it starts". Only start times in that part are shown.
- Accepted by:

### F-88 [medium] "The most experience" could be read as the best person
- Category: conflict
- Where: BR-17 "Most and least", section 2 "Out of scope"
- Problem: Copilot gives no opinion about a person. An order by experience could be taken for one.
- Evidence: section 2: "A decision or an opinion about a person. Copilot shows the results, and people decide."
- Suggested fix: name the number that the order comes from, and nothing else.
- Status: resolved
- Resolution: BR-17 "in order by their years on record" and "This order says nothing about who is better".
- Accepted by:

### F-89 [medium] A fact in more words can hold two facts
- Category: ambiguity
- Where: BR-16 "A fact in more words"
- Problem: "interview feedback score" holds the words of two facts.
- Evidence: services/intelligent/copilot-facts.ts (the other names of each fact)
- Suggested fix: the longest name that is in the words wins, and with the same length the one that comes first.
- Status: resolved
- Resolution: as suggested. It is a rule of the code, because the answer shows what was understood (BR-16 "It shows how it was understood").
- Accepted by:

### F-90 [high] Questions from the bank count at once
- Category: conflict
- Where: BR-26, AC-58
- Problem: the rule said that a person accepts every new question. On the website only those written by AI wait for that.
- Evidence: services/core-node/jobs-questions-service.ts:298
- Suggested fix: say for each of the two when it counts.
- Status: resolved
- Resolution: BR-26 "count once a person accepts them" and "count at once, as on the website"; AC-58. Akhil approved it on 2026-12-23.
- Accepted by:

### F-91 [high] Questions by AI need more than 8 s and INR 2.00
- Category: missing
- Where: BR-26, EC-10, EC-21
- Problem: S2 gives them 25 s and INR 8.00 a try. A typed yes and the button had different limits, and nothing said what follows a failure.
- Evidence: services/core-node/jobs-ai.ts:13, services/intelligent/copilot-agent-service.ts:159
- Suggested fix: the limits of S2 for this one action, for both ways to say yes.
- Status: resolved
- Resolution: EC-10, EC-21 and AC-58. Akhil approved it on 2026-12-23.
- Accepted by:

### F-92 [high] Before feedback, the API gives neither transcript nor ratings
- Category: missing
- Where: BR-27, AC-59
- Problem: "No transcript is saved" could be wrong then.
- Evidence: services/core-node/reporting-analytics-service.ts:92-101
- Suggested fix: a sentence of its own for that time.
- Status: resolved
- Resolution: BR-27 "I can show this once feedback for the interview is given"; AC-59 with Rohan. Akhil approved it on 2026-12-23.
- Accepted by:

### F-93 [high] Changed feedback has to keep the rest of the card
- Category: missing
- Where: BR-28, AC-60
- Problem: the API replaces the whole card, so what is not sent is empty afterwards.
- Evidence: services/core-node/reporting-analytics-service.ts:61-64
- Suggested fix: start from the saved card.
- Status: resolved
- Resolution: BR-28 "changes only what the person says now"; AC-60. Akhil approved it on 2026-12-23.
- Accepted by:

### F-94 [high] Which words give a score, a recommendation or a rating
- Category: ambiguity
- Where: BR-28, AC-60
- Problem: a number elsewhere in the message, "not move forward" and "8 out of 10" could be read in two ways.
- Evidence: services/core-node/reporting-analytics-service.ts:44-46
- Suggested fix: fixed rules for each value, and a case with values that nobody typed.
- Status: resolved
- Resolution: the list in BR-28; AC-60. Akhil approved it on 2026-12-23.
- Accepted by:

### F-95 [medium] A yes to feedback does more than save it
- Category: missing
- Where: BR-28
- Problem: the stage changes, a task closes and recruiters are told. BR-7 wants the question to show it.
- Evidence: services/core-node/reporting-analytics-service.ts:65-75
- Suggested fix: name it in the question.
- Status: resolved
- Resolution: BR-28 and AC-60. Akhil approved it on 2026-12-23.
- Accepted by:

### F-96 [medium] Refusals without an answer
- Category: missing
- Where: BR-25, EC-20, AC-57
- Problem: a job that is not open, and an email address and phone number of two different people.
- Evidence: services/core-node/candidates-pipeline-service.ts:66-67 and 150
- Suggested fix: say it before the yes.
- Status: resolved
- Resolution: BR-25 and AC-57. Akhil approved it on 2026-12-23.
- Accepted by:

### F-97 [medium] The name of a round, and details that were said
- Category: ambiguity
- Where: BR-26, AC-58
- Problem: a round needs a name, and "45 minutes" would be passed over.
- Evidence: services/core-node/jobs-questions-service.ts:20-24
- Suggested fix: name, length and pass mark as said, otherwise those of the app, which the answer names.
- Status: resolved
- Resolution: BR-26 and AC-58. Akhil approved it on 2026-12-23.
- Accepted by:

### F-98 [medium] Refusals that can be known before the yes
- Category: missing
- Where: BR-26
- Problem: approved questions, a closed job, no description or no skills. A number of questions cannot be chosen.
- Evidence: services/core-node/jobs-questions-service.ts:288, 341, 354
- Suggested fix: check first, and name what is not used.
- Status: resolved
- Resolution: BR-26 and AC-58. Akhil approved it on 2026-12-23.
- Accepted by:

### F-99 [medium] The number of questions for a skill
- Category: missing
- Where: BR-29, BR-16, AC-61
- Problem: the search of the bank finds parts of words, and the list ends at 300.
- Evidence: services/core-node/jobs-questions-service.ts:395-399
- Suggested fix: compare skills, and name the limit.
- Status: resolved
- Resolution: BR-29, BR-16 "300 questions of the bank" and AC-61. Akhil approved it on 2026-12-23.
- Accepted by:

### F-100 [medium] Recruiters and facts about the company
- Category: conflict
- Where: AC-49, section 4
- Problem: AC-49 refuses recruiters every fact of `company_facts`, and which messages go out is for them too.
- Evidence: services/intelligent/copilot-facts.ts
- Suggested fix: make it a fact of `team_facts`.
- Status: resolved
- Resolution: section 4. AC-49 stays as it is. Akhil approved it on 2026-12-23.
- Accepted by:

### F-101 [medium] Which lines of a transcript fit
- Category: ambiguity
- Where: BR-27, AC-59
- Problem: whose lines count, other endings of a word, and how many there are.
- Evidence: services/core-node/reporting-analytics-service.ts:100
- Suggested fix: rules for the speaker, the endings and the number.
- Status: resolved
- Resolution: BR-27 and AC-59. Akhil approved it on 2026-12-23.
- Accepted by:

### F-102 [medium] The new actions have no questions in the third set
- Category: missing
- Where: Section 11
- Problem: the model could mix them up and nobody would see it.
- Evidence: sdd/evals/innoclique-copilot-v3/cases.jsonl
- Suggested fix: 5 for each action, 10 for the facts.
- Status: resolved
- Resolution: section 11. Akhil approved it on 2026-12-23.
- Accepted by:

### F-103 [low] Revoked keys, and deliveries that are tried again
- Category: missing
- Where: BR-29, AC-61
- Problem: both are in the lists of the API.
- Evidence: services/core-node/ats-billing-service.ts:21 and 61
- Suggested fix: name them apart.
- Status: resolved
- Resolution: BR-29 and AC-61. Akhil approved it on 2026-12-23.
- Accepted by:
