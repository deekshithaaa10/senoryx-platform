---
name: test-tagging
description: Conventions for linking tests to acceptance criteria with qualified tags (ITEM.AC-n) in Python, JS/TS, Java/Kotlin, Go and Rust so the sdd traceability engine and JUnit mapping find them; red-first rules; JUnit report setup per framework; and how to avoid vacuous tests. Loaded by the test-first agent.
---

# Tagging tests to acceptance criteria

The CLI finds `<ITEM>.AC-n` in any file matching `paths.tests`, then attributes it to the test
definition on the same line, the test directly below a tag comment, or the enclosing test above.
JUnit results are matched to that test name, so the tag must sit with a real test.

## Per language
Python (pytest / unittest)
```python
def test_rejects_duplicate_invoice(client):
    """S3.AC-2: duplicate number for the same tenant -> 409"""
    ...
# or a comment directly above:
# S3.AC-2
def test_rejects_duplicate_invoice(client): ...
```
JS/TS (jest / vitest / mocha) — put the tag in the test title:
```ts
it("S3.AC-2 rejects a duplicate invoice with 409", async () => { ... });
```
Java / Kotlin (JUnit 5)
```java
@Test
@DisplayName("S3.AC-2 rejects duplicate invoice")   // or // S3.AC-2 directly above @Test
void rejectsDuplicateInvoice() { ... }
```
Go: `// S3.AC-2` directly above `func TestRejectsDuplicateInvoice(t *testing.T)`.
Rust: `// S3.AC-2` directly above `#[test] fn rejects_duplicate_invoice()`.

One test may carry several tags (`B7.AC-1 S3.AC-7` for a spec-gap regression test).

## JUnit report (set `commands.junit` in .sdd/config.json)
| Stack | Test command |
|---|---|
| pytest | `pytest -q --junitxml=reports/junit.xml` |
| jest | `jest --ci --reporters=default --reporters=jest-junit` (JEST_JUNIT_OUTPUT_FILE=reports/junit.xml) |
| vitest | `vitest run --reporter=junit --outputFile=reports/junit.xml` |
| maven | surefire writes `target/surefire-reports/*.xml` (point junit at a merged file or one module) |
| gradle | `build/test-results/test/*.xml` |
| go | `gotestsum --junitfile reports/junit.xml` |
| rust | `cargo nextest run --profile ci` with junit enabled |
Without a JUnit file the gates fall back to the overall exit code and say so.

## Red first
- The test must fail for the right reason: assertion failure or not-implemented error from a stub —
  never an import/syntax error unrelated to the behaviour.
- A test that passes before the code exists is vacuous (asserts nothing new) or the behaviour
  already exists. Strengthen it, or ask the human for `sdd allow-green AC-n --reason …`.

## Avoid vacuous tests
- Assert exact values, not truthiness. Assert the error type AND message/code.
- Do not mock the unit under test. Mock only boundaries (network, clock, randomness).
- Include the negative: the record is NOT written, the event is NOT emitted, other tenant gets 404.
- Freeze time and seeds. No sleeps.
