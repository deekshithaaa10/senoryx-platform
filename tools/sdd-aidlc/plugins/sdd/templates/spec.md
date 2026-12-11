---
id: ${id}
title: ${title}
type: ${type}
parent: ${parent}
ai: ${ai}
status: draft
created: ${date}
---

# ${id} — ${title}

> The spec is the source of truth. Code, tests, evals and reviews trace back to the IDs below.
> Exit gate (`sdd gate spec`): every requirement item has ≥1 AC, every AC has Given/When/Then and
> traces to a requirement, no unresolved markers, no template placeholders, no open questions.

## 1. Context
{{Why this work exists: the problem, who has it, what happens today. Link tickets / prior specs.}}

## 2. Scope
### In scope
- {{capability 1}}
### Out of scope
- {{explicitly excluded behaviour — anything not listed in scope is out}}

## 3. Interfaces (inputs / outputs)
{{Entry points: API endpoints, CLI commands, UI screens, events, jobs. For each: input, output, caller.}}

## 4. Data contracts
{{Schemas / payloads / tables touched, with field types, required/optional, validation rules, versioning.}}

## 5. Business rules
- **BR-1**: {{rule}} — ACs: AC-1

## 6. Requirements
- **REQ-1**: {{the system shall …}} — ACs: AC-1

## 7. Edge cases
- **EC-1**: {{boundary / empty / duplicate / concurrent / large input …}} — ACs: AC-2

## 8. Error handling
- **ERR-1**: {{failure → observable behaviour (status code, message, retry, rollback)}} — ACs: AC-3

## 9. Non-functional requirements
- **NFR-1** (performance): {{e.g. p95 < 300 ms at 50 rps}} — ACs: AC-4
- **NFR-2** (security): {{authn/authz, input validation, secrets, PII handling}} — ACs: AC-5
- **NFR-3** (observability/audit): {{logs, metrics, audit events}} — ACs: AC-6

## 10. Acceptance criteria
<!-- One heading per AC. Test level: unit | integration | contract | e2e | eval | manual.
     Tests carry the qualified tag ${id}.AC-n (in the test name, docstring, or a comment directly above). -->

### AC-1: {{short title}}
- Covers: REQ-1, BR-1
- Given {{precondition}}
- When {{action}}
- Then {{observable outcome}}
- Test level: unit

### AC-2: {{short title}}
- Covers: EC-1
- Given {{…}}
- When {{…}}
- Then {{…}}
- Test level: unit

### AC-3: {{short title}}
- Covers: ERR-1
- Given {{…}}
- When {{…}}
- Then {{…}}
- Test level: integration

### AC-4: {{short title}}
- Covers: NFR-1
- Given {{…}}
- When {{…}}
- Then {{…}}
- Test level: integration

### AC-5: {{short title}}
- Covers: NFR-2
- Given {{…}}
- When {{…}}
- Then {{…}}
- Test level: integration

### AC-6: {{short title}}
- Covers: NFR-3
- Given {{…}}
- When {{…}}
- Then {{…}}
- Test level: unit

## 11. Eval (AI/LLM behaviour only — delete the bullets if ai: false)
- Suite: {{suite-name under sdd/evals/}}
- Metrics & thresholds: {{overall accuracy ≥ …, per-field …, cost/case ≤ …, p95 latency ≤ …, max regression …}}

## 12. Open questions
- None

## 13. Change log
- ${date}: created
