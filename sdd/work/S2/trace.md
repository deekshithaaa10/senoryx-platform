# Traceability matrix — S2

AC→test coverage (automated ACs): **100%**

| AC | Title | Level | Tests | Code | Status |
|---|---|---|---|---|---|
| AC-1 | Job creation, JD upload validation and audit timeline | integration | `tests/s2-files.test.ts:30` S2.AC-1 a job and its file are saved, logged and kept inside the company | (reviewer to fill) | PASS |
| AC-2 | Typed question bank and immutable round snapshot | integration | `tests/s2-questions.test.ts:12` S2.AC-2 editing a bank question leaves copies in rounds alone, and changes only what was sent | (reviewer to fill) | PASS |
| AC-3 | Round order lock after candidate activity | integration | `tests/s2-rounds.test.ts:13` S2.AC-3 rounds keep their order once a candidate has moved on or has an interview<br>`tests/s2-rounds.test.ts:25` S2.AC-3 closing the gap after a round is removed is not a reorder | (reviewer to fill) | PASS |
| AC-4 | AI JD parsing and question generation quality | eval | — | (reviewer to fill) | EVAL |
| AC-5 | Questions stay within a company | integration | `tests/s2-questions.test.ts:23` S2.AC-5 a company sees its own and the platform questions, and changes only its own | (reviewer to fill) | PASS |
| AC-6 | Allowed reorder | integration | `tests/s2-rounds.test.ts:33` S2.AC-6 rounds can be swapped while nobody has moved past applied | (reviewer to fill) | PASS |
| AC-7 | Draft job without a description | integration | `tests/s2-jobs.test.ts:18` S2.AC-7 a draft can wait for its description, and a file fills only what is empty | (reviewer to fill) | PASS |
| AC-8 | Who can change jobs | integration | `tests/s2-jobs.test.ts:46` S2.AC-8 only recruiters and admins of the company reach its jobs | (reviewer to fill) | PASS |
| AC-9 | Hiring Overview | integration | `tests/s2-overview.test.ts:9` S2.AC-9 the Overview counts exactly what this company has | (reviewer to fill) | PASS |
| AC-10 | Uploaded file checked before reading | integration | `tests/s2-files.test.ts:48` S2.AC-10 a file is checked before it is read | (reviewer to fill) | PASS |
| AC-11 | AI questions need a person's acceptance | integration | `tests/s2-ai-questions.test.ts:14` S2.AC-11 an AI question counts only after a person accepts it, and interviewers never see the others | (reviewer to fill) | PASS |
| AC-12 | Only human rounds until the AI interview exists | integration | `tests/s2-rounds.test.ts:40` S2.AC-12 only human rounds while AI interviews are off | (reviewer to fill) | PASS |
| AC-13 | AI answers that can't be used | integration | `tests/s2-ai-questions.test.ts:41` S2.AC-13 unusable answers are asked for once more, then nothing is saved | (reviewer to fill) | PASS |
| AC-14 | Job status moves | integration | `tests/s2-jobs.test.ts:67` S2.AC-14 a job starts as draft or open<br>`tests/s2-jobs.test.ts:78` S2.AC-14 the seven allowed moves are saved, logged and announced<br>`tests/s2-jobs.test.ts:90` S2.AC-14 the thirteen other moves are refused and change nothing<br>`tests/s2-jobs.test.ts:101` S2.AC-14 sending the current status is not a move<br>`tests/s2-jobs.test.ts:109` S2.AC-14 filled and closed jobs are read-only<br>`tests/s2-jobs.test.ts:138` S2.AC-14 hiring someone does not change the job | (reviewer to fill) | PASS |
| AC-15 | Improving a description | integration | `tests/s2-ai-description.test.ts:12` S2.AC-15 an improved description is offered, and saved only by a person | (reviewer to fill) | PASS |
| AC-16 | AI-suggested pass mark | integration | `tests/s2-ai-questions.test.ts:61` S2.AC-16 a suggested pass mark is saved only when a person accepts it | (reviewer to fill) | PASS |
| AC-17 | Rounds with booked interviews | integration | `tests/s2-rounds.test.ts:62` S2.AC-17 a round with a booked interview can only be renamed | (reviewer to fill) | PASS |
| AC-18 | Two people saving the same job | integration | `tests/s2-jobs.test.ts:146` S2.AC-18 two people saving the same job: the first wins, the second is told to reload | (reviewer to fill) | PASS |
| AC-19 | Questions approved before booking | integration | `tests/s2-ai-questions.test.ts:87` S2.AC-19 a round is approved with accepted questions only, and is then fixed until taken back<br>`tests/s2-ai-questions.test.ts:113` S2.AC-19 a suggestion alone is not enough to approve a round | (reviewer to fill) | PASS |
| AC-20 | Reading a JD when AI doesn't answer | integration | `tests/s2-ai-description.test.ts:47` S2.AC-20 a JD is read by AI, or by the rules when AI does not answer<br>`tests/s2-ai-questions.test.ts:120` S2.AC-20 generating questions needs a connected router | (reviewer to fill) | PASS |
| AC-21 | Changes made while the AI is working | integration | `tests/s2-ai-description.test.ts:62` S2.AC-21 a description typed while a file is being read is kept<br>`tests/s2-ai-questions.test.ts:127` S2.AC-21 questions are not saved into a round approved, or a job closed, while the AI was working | (reviewer to fill) | PASS |
| AC-22 | AI switched off until the eval passes | integration | `tests/s2-ai-switch.test.ts:14` S2.AC-22 AI for jobs stays switched off until the eval passes | (reviewer to fill) | PASS |
| AC-23 | The job page while AI is off | manual | — | (reviewer to fill) | MANUAL |
