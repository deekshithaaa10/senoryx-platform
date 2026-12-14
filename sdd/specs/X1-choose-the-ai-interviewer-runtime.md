---
id: X1
title: Choose the AI interviewer runtime
type: spike
parent: E1
ai: false
status: draft
created: 2026-12-02
---

# X1 — Choose the AI interviewer runtime (spike)

> A spike answers a question with throwaway code. Nothing from the experiment ships; a "build"
> decision feeds story S7.

## 1. Context
S7 needs somewhere to run a live AI interviewer for up to 90 minutes. Lambda stops after 15. The two candidates are an agent hosted by VideoSDK and our own container on AWS in Mumbai. S7 cannot be planned until one is chosen and its cost is known.

The experiment needs a VideoSDK account, an AWS account and AI provider access. These cost money, so a person approves the budget before it starts. It uses invented candidates only, never real ones.

## 6. Requirements
- **REQ-1**: Answer the question: which runtime should host the AI interviewer, and what does a 30-minute interview cost on it? — ACs: AC-1

## 10. Acceptance criteria
### AC-1: Measured comparison of both runtimes
- Covers: REQ-1
- Given the same scripted 10-minute interview with 3 questions and one 60-second disconnect, set up on both runtimes
- When it is run 10 times on each, plus one 90-minute run on each
- Then each runtime has recorded results for: reply start time (median and p95), AI and hosting cost per 30 minutes in INR, whether the 90-minute run finished, whether it resumed after a forced restart, whether all AI processing can stay in India, and whether AI calls can go through `llm-router-service` without breaking the 3 s p95. The choice is the cheapest runtime that finishes 90 minutes, stays in India, resumes after a restart and replies within 3 s at p95. If neither does, the decision is "investigate"
- Test level: manual

## Timebox
- 3 working days

## 12. Open questions
- None
