---
name: llm-tool-design
description: How to design the tools an LLM agent calls, for the sdd workflow — when to add a dedicated tool vs a general one (bash/code), naming, descriptions the model can act on, strict input schemas, compact and paginated outputs, actionable errors, idempotency and side-effect classes, approval gates, parallel-safety, large tool sets (tool search, skills, programmatic calling), and testing tools independently of the model. Use when adding, changing or reviewing tools for an agent or MCP server.
---

# Tool design for LLM agents

The model sees only the tool's name, description and schema, and then its output. Design for that reader.

## 1. General vs dedicated tools
Start broad (a shell/code tool, a generic query tool) when exploring. Promote an action to a dedicated tool
when the harness must **gate** it (irreversible/external effects), **check** it (e.g. reject an edit if the
file changed since it was read), **render** it (custom UI, approval dialog), **audit** it (typed arguments in
logs) or **parallelise** it (mark read-only tools safe to run concurrently). One tool per user-meaningful
action — not one per REST endpoint, and not one mega-tool with a `mode` switch.

## 2. Names and descriptions
- `verb_noun`, snake_case, unambiguous within the whole tool set: `search_invoices`, `get_invoice`,
  `create_refund`. Namespaced prefixes for many sources: `crm_search_contacts`, `billing_get_invoice`.
- The description is a prompt. Say: what it does, when to use it (and when NOT — name the better tool),
  what it returns, limits (max rows, rate), side effects, and one example of a good call.
```
search_invoices: Find invoices for the current tenant by customer, status or date range.
Use this before get_invoice when you only know a customer name or number. Returns up to `limit`
(default 20, max 100) summaries {id, number, customer, amount, status, issued_on} and a `next_cursor`.
Read-only. Example: {"customer": "Acme", "status": "overdue"}.
```
- Parameter descriptions carry formats and examples ("ISO date, e.g. 2026-11-27"; "invoice UUID, not the
  INV- number").

## 3. Input schemas
- `strict: true` (where supported) with `additionalProperties: false` and an explicit `required` list.
- Enums for closed sets; bounded strings/arrays (`maxLength`, `maxItems`); defaults for optional fields.
- Use the identifiers the model will actually have (names, numbers it saw) or provide a lookup tool to get ids.
- Never accept credentials, tenant ids or user ids as parameters — the harness injects identity from the session.
- Validate again in the tool implementation (schemas can be bypassed in streaming/partial cases).

## 4. Outputs
- Return what the next step needs, compactly: JSON or short structured text, stable field names,
  human-meaningful values (names, not only ids). Strip noise (HTML, base64, full objects).
- Paginate and truncate explicitly: `{"items": [...], "next_cursor": "...", "truncated": true,
  "hint": "narrow with status or date_from"}`. Never dump 10k rows into context.
- Large artefacts: store and return a handle (`file_id`, path, URL) plus a summary.
- Include provenance for facts the model may cite (source id, URL, line).
- Deterministic ordering so results are reproducible in evals.

## 5. Errors the model can recover from
Return errors as tool results with `is_error: true` and an actionable message:
`"No invoice with id 3f2c… for this tenant. Use search_invoices to find the id by number."`
Distinguish: invalid input (say what is wrong + valid example), not found (suggest the lookup), permission
denied (say it is not allowed; do not suggest workarounds), transient (say retry later; the harness may retry
itself). Never return stack traces, SQL or internal hostnames.

## 6. Side effects and safety
| Class | Rule |
|---|---|
| read-only | parallel-safe; no approval |
| reversible write | idempotency key (derived from run id + call id) so retries do not duplicate; dry-run option where cheap |
| irreversible / external (send, pay, delete, deploy) | approval gate in the harness showing exact arguments; rate limit; audit record |
Scope every tool to the caller's tenant/user server-side. Tools that fetch external content mark that
content as untrusted (see `agent-safety`).

## 7. Large tool sets
- More than ~20 tools or many rarely used ones: load on demand (tool search with deferred loading, or
  skills that bring their own instructions), and keep the always-on set small.
- Many sequential calls with big intermediate data: let the model compose calls in code (programmatic tool
  calling / code execution) so only the final result enters context.
- Remove overlapping tools; overlap is the main cause of wrong-tool choice.

## 8. Testing tools
| Test | What |
|---|---|
| unit (no model) | each tool: valid input, each error class, pagination, tenant scoping, idempotency (call twice → one effect) |
| schema | tool definitions snapshot-tested; strict schema rejects extra/missing fields |
| approval | irreversible tool never executes without an approval record (deterministic AC) |
| eval | golden cases asserting the model picks the right tool with the right arguments (`agent-evals`) |

## Review checklist
- [ ] Each tool = one meaningful action; no overlap; names unambiguous.
- [ ] Descriptions say when to use / not use, returns, limits, side effects, example.
- [ ] Strict schemas, bounded inputs, no identity/credential parameters.
- [ ] Outputs compact, paginated, truncated with hints; provenance included.
- [ ] Errors actionable, `is_error` set, no internals.
- [ ] Side-effect class declared; irreversible tools gated + audited; writes idempotent.
- [ ] Unit tests per tool + eval cases for tool choice.
