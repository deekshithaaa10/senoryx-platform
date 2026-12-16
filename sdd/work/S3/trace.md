# Traceability matrix — S3

AC→test coverage (automated ACs): **100%**

| AC | Title | Level | Tests | Code | Status |
|---|---|---|---|---|---|
| AC-1 | Unique candidate constraint and multi-job reuse | integration | `tests/s3-candidates.test.ts:13` S3.AC-1 one profile per person, on as many jobs as they apply to | (reviewer to fill) | PASS |
| AC-2 | Fault-tolerant CSV bulk import | integration | `tests/s3-import.test.ts:52` S3.AC-2 a 500-row import keeps going past bad rows, and a 2,000-row import finishes<br>`tests/s3-postgres.test.ts:41` S3.AC-2 on PostgreSQL 16: 500 rows are answered within 15 s, and 2,000 within 25 s | (reviewer to fill) | PASS |
| AC-5 | Match score stored without changing the stage | integration | `tests/s3-ai-score.test.ts:17` S3.AC-5 the rules score comes at once, AI scores in the background, and the stage never changes | (reviewer to fill) | PASS |
| AC-7 | Match score quality | eval | — | (reviewer to fill) | EVAL |
| AC-8 | No resume or no AI provider | integration | `tests/s3-ai-retries.test.ts:12` S3.AC-8 no resume means no score; failed AI calls are retried on the job runner waits, then the rules score stays | (reviewer to fill) | PASS |
| AC-9 | Import, merge and alias records stay within a company | integration | `tests/s3-access.test.ts:10` S3.AC-9 import, merge and alias records stay within their company | (reviewer to fill) | PASS |
| AC-10 | Cleaned values find the same person | integration | `tests/s3-candidates.test.ts:33` S3.AC-10 cleaned emails and phones find the same person, in this company only | (reviewer to fill) | PASS |
| AC-11 | An import that fails part way, is sent twice, or loses its answer | integration | `tests/s3-import.test.ts:67` S3.AC-11 (a) an import that fails part way leaves nothing, and can be sent again<br>`tests/s3-import.test.ts:81` S3.AC-11 (d) a lost answer can be fetched again<br>`tests/s3-postgres.test.ts:55` S3.AC-11 (b) two recruiters send the same file at the same moment<br>`tests/s3-postgres.test.ts:69` S3.AC-11 (c) a recruiter saves one of the new people in the file while the import runs | (reviewer to fill) | PASS |
| AC-12 | CSV file rules | integration | `tests/s3-import.test.ts:91` S3.AC-12 CSV file rules | (reviewer to fill) | PASS |
| AC-13 | Merging two candidates | integration | `tests/s3-merge.test.ts:16` S3.AC-13 a merge moves applications and resumes to the kept profile, which is otherwise unchanged | (reviewer to fill) | PASS |
| AC-14 | Merges that are refused | integration | `tests/s3-merge.test.ts:54` S3.AC-14 merges that are refused change nothing | (reviewer to fill) | PASS |
| AC-15 | Who may see and change candidates | integration | `tests/s3-access.test.ts:26` S3.AC-15 who may see and change candidates | (reviewer to fill) | PASS |
| AC-16 | Erasure and retention | integration | `tests/s3-erase.test.ts:17` S3.AC-16 erasure clears the person everywhere S3 keeps them, and their files once the delete works | (reviewer to fill) | PASS |
| AC-17 | Same job twice | integration | `tests/s3-candidates.test.ts:65` S3.AC-17 a person is on each job once | (reviewer to fill) | PASS |
| AC-18 | Application stage moves | integration | `tests/s3-stages.test.ts:21` S3.AC-18 the 33 allowed moves happen, the 39 others change nothing | (reviewer to fill) | PASS |
| AC-19 | Only open jobs take new candidates | integration | `tests/s3-stages.test.ts:54` S3.AC-19 only open jobs take new candidates | (reviewer to fill) | PASS |
| AC-20 | Resume uploads and downloads | integration | `tests/s3-files.test.ts:13` S3.AC-20 resumes are checked before they are stored, and downloaded only inside the company | (reviewer to fill) | PASS |
| AC-22 | Resumes stay in allowed regions | integration | `tests/s3-ai-regions.test.ts:13` S3.AC-22 candidate data goes only to models in India unless the organization allows more | (reviewer to fill) | PASS |
| AC-23 | What the scoring prompt receives | integration | `tests/s3-ai-read.test.ts:16` S3.AC-23 resumes are sent as data, and the scoring prompt never sees who the person is<br>`tests/s3-experience.test.ts:15` S3.AC-23 years of experience come from the AI reading or a recruiter, never from an age or a hidden line | (reviewer to fill) | PASS |
| AC-24 | Hidden instructions in a resume | eval | — | (reviewer to fill) | EVAL |
| AC-25 | Score ignores name, gender, age and place of study | eval | — | (reviewer to fill) | EVAL |
| AC-26 | Score with AI again, and import scoring limits | integration | `tests/s3-ai-load.test.ts:11` S3.AC-26 "Score with AI" starts again; an import is scored at most 5 at a time, and messages do not wait | (reviewer to fill) | PASS |
| AC-27 | Candidate search and job lists | integration | `tests/s3-postgres.test.ts:87` S3.AC-27 on PostgreSQL 16: search answers within 250 ms (p95) with 50,000 candidates and 100,000 applications<br>`tests/s3-search.test.ts:14` S3.AC-27 search by part of a name, email or skill, or any way of writing the phone; lists stay in the company | (reviewer to fill) | PASS |
| AC-28 | Unusable AI answers | integration | `tests/s3-ai-score.test.ts:106` S3.AC-28 an unusable answer is asked once more, then counts as a failed attempt | (reviewer to fill) | PASS |
| AC-29 | Logs carry no candidate data | integration | `tests/s3-ai-read.test.ts:92` S3.AC-29 the resume reader logs no candidate data<br>`tests/s3-import.test.ts:119` S3.AC-29 import logs carry no candidate data | (reviewer to fill) | PASS |
| AC-30 | Late AI answers are not saved | integration | `tests/s3-ai-score.test.ts:64` S3.AC-30 AI answers that arrive too late are not saved | (reviewer to fill) | PASS |
| AC-31 | Stage moves made by other modules | integration | `tests/s3-stages.test.ts:84` S3.AC-31 booking and decline move stages through moveStage, and are skipped quietly when refused | (reviewer to fill) | PASS |
| AC-32 | Resume text limits | integration | `tests/s3-ai-read.test.ts:57` S3.AC-32 resume text limits, and errors that end a reading | (reviewer to fill) | PASS |
| AC-33 | Resumes and import rows expire | integration | `tests/s3-erase.test.ts:66` S3.AC-33 resumes and import rows expire on time, and a failed upload leaves no file | (reviewer to fill) | PASS |
| AC-34 | AI switched off until the eval passes | integration | `tests/s3-ai-switch.test.ts:13` S3.AC-34 AI reading and scoring stay switched off until the eval passes | (reviewer to fill) | PASS |
| AC-35 | The screens while AI is off | manual | — | (reviewer to fill) | MANUAL |
