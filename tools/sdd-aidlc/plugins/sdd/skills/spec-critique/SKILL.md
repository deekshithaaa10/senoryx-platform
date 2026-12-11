---
name: spec-critique
description: Checklist and severity rubric for adversarially critiquing a draft spec in the sdd workflow — ambiguity, missing edge cases, contradictions, conflicts with existing code behaviour, NFR gaps and testability problems — with the finding format the critique gate parses. Loaded by the spec-critic agent.
---

# Spec critique checklist

Severity: **critical** wrong or unsafe system if built as written · **high** likely defect or an AC
that cannot be tested · **medium** a careful engineer would have to stop and ask · **low** clarity.
The critique gate blocks on open critical/high.

## 1. Ambiguity
- Words without a measurable meaning: fast, valid, appropriate, correctly, gracefully, user-friendly, etc.
- Pronouns / "it" with two possible referents; "and/or".
- Undefined terms, units, time zones, rounding, currency, encodings.
- Defaults not stated (pagination size, sort order, timeout, retry count).

## 2. Missing edge cases (per REQ)
Walk the spec-authoring edge-case checklist for each input and each state transition. Missing
authorization / other-tenant cases are **high** at least.

## 3. Contradictions
Between REQ and BR; between an AC and Out of scope; between story and parent epic; between error
handling and NFRs (e.g. "retry 3 times" vs "p95 < 200 ms").

## 4. Conflicts with current behaviour (read the code)
- Existing validation, constraints (DB unique/foreign keys), defaults and error formats the spec
  silently changes.
- Other callers of the same function/endpoint/event that the change breaks (search usages).
- Data already stored that violates the new rules (migration needed?).
- Feature flags / config that alter the path.

## 5. Testability
- Then not observable; Given not constructible; time/randomness not controllable.
- AC bundles several behaviours. AC depends on another AC's side effects.
- NFR with no number or no measurement method. AI behaviour with no suite/threshold.

## 6. Coverage
- REQ without any ERR path; external call without timeout/failure behaviour.
- Security, audit, observability absent where data is written or exposed.

## Finding format (parsed by the gate)
```
### F-n [severity] one line
- Category: …
- Where: REQ-n / AC-n / section
- Problem: …
- Evidence: file:line or quoted spec
- Suggested fix: exact wording / new AC
- Status: open
- Resolution:
- Accepted by:
```
`Status: resolved` needs `Resolution:` text. `Status: accepted` needs `Accepted by: <human name>`.
