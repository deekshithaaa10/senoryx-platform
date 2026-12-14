---
id: C2
title: Common Base and Stand-Ins
type: chore
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# C2 — Common Base and Stand-Ins

## 1. Context
Four people start on the same day and must not wait for each other. This chore gives everyone a project that runs, and stand-ins for the parts that other people are still building. Each owner later replaces their stand-in without changing the code that calls it.

## 2. Scope
### In scope
- Project tooling for TypeScript and Python: install, run, lint, type check and test with one report.
- A local database with both migrations applied and sample data loaded.
- Stand-ins for sign-in, candidate entry, AI answers, and email, SMS and WhatsApp.
- Shared error and logging packages for Node.js and Python.
### Out of scope
- Real Cognito, VideoSDK, Twilio, Amazon SES and AI calls.
- Database isolation fixes (S1) and AWS (C1).

## 3. Interfaces (inputs / outputs)
- `npm install`, `npm run dev`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run db:reset`
- A role switcher in the web app's menu
- The AI stand-in answers on the same address and in the same format as `POST /internal/llm/complete`

## 4. Data contracts
- No new tables. Sample data uses invented people only, in two organizations, so isolation can be tested from day one.
- Error responses follow `{ error: { code, message, httpStatus, retryable, traceId, requestId } }`.

## 5. Business rules
- **BR-1**: Stand-ins and the role switcher cannot run in staging or production — ACs: AC-6

## 6. Requirements
- **REQ-1**: A new copy of the project installs, starts and passes its tests with the commands in section 3, on Windows and macOS — ACs: AC-1
- **REQ-2**: The role switcher signs in as any of the six roles and shows that role's menu — ACs: AC-2
- **REQ-3**: Sample data covers jobs, questions, candidates, interviews, transcripts and scorecards for both organizations — ACs: AC-3
- **REQ-4**: The AI stand-in returns a saved answer for each task type — ACs: AC-4
- **REQ-5**: The message stand-in records what would have been sent and sends nothing — ACs: AC-5

## 8. Error handling
- **ERR-1**: An unknown AI task type returns the standard error with `INC_AI_004` — ACs: AC-4

## 9. Non-functional requirements
- **NFR-1** (security): Logs replace `email`, `phone`, `otp` and `authorization` with `[REDACTED]` in both languages — ACs: AC-7

## 10. Acceptance criteria

### AC-1: A new copy works
- Covers: REQ-1
- Given a new copy of the project on a machine with Node.js and Python
- When the automated checks run install, database reset, lint, type check and tests on Windows and macOS
- Then every command succeeds and `reports/junit.xml` contains both TypeScript and Python results
- Test level: integration

### AC-2: Role switcher
- Covers: REQ-2
- Given the running web app
- When each of the six roles is chosen
- Then the menu shows exactly the modules listed for that role in `docs/team.md`
- Test level: e2e

### AC-3: Sample data
- Covers: REQ-3
- Given a reset database
- When the sample data is loaded twice
- Then both organizations have jobs, questions, candidates, interviews, transcripts and scorecards, and the second load adds nothing
- Test level: integration

### AC-4: AI stand-in
- Covers: REQ-4, ERR-1
- Given the AI stand-in is running
- When it receives a known task type and an unknown one
- Then the known one returns its saved answer in the router's response format, and the unknown one returns HTTP 404 `INC_AI_004`
- Test level: contract

### AC-5: Message stand-in
- Covers: REQ-5
- Given an event that would send an email and an SMS
- When it is processed
- Then two messages are recorded with recipient, channel and text, and no outside address is contacted
- Test level: integration

### AC-6: Stand-ins stay out of production
- Covers: BR-1
- Given the environment is `staging` or `production`
- When the app starts with a stand-in or the role switcher turned on
- Then it refuses to start and names the setting
- Test level: unit

### AC-7: Private values are hidden in logs
- Covers: NFR-1
- Given a request containing an email, phone number, one-time code and authorization header
- When the Node.js and Python loggers write it
- Then none of the four original values appears in the output
- Test level: unit

## 12. Open questions
- None

## 13. Change log
- 2026-12-02: created so that four people can start on the same day
