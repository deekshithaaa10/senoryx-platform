---
name: ai-agent-design
description: Architecture guide for LLM-powered features and AI agents in the sdd workflow — deciding single call vs workflow vs agent, the standard patterns (chain, router, parallel, orchestrator-workers, evaluator-optimizer, autonomous loop), choosing where the loop runs (own loop, SDK tool runner, hosted managed agents, coding-agent SDK), context engineering, prompt structure, model and effort selection, budgets and stop conditions, human approval points, memory, and how to write agent behaviour as testable spec ACs. Use when a spec or plan introduces an LLM call, an agent, or changes one.
---

# AI agent design

Pair with: `claude-api-agents` (implementation), `llm-tool-design` (tools), `agent-safety`,
`agent-evals` (+ the workflow's `eval-design`), `agent-observability`, `rag-retrieval`, `mcp-server`.

## 1. Pick the simplest tier that works
| Tier | Use when | Example |
|---|---|---|
| Single call | one input → one output; extraction, classification, summary, rewrite | "extract invoice fields from this PDF" |
| Workflow (code drives the steps) | steps are known in advance; you want predictable cost and order | parse → validate → enrich → draft reply |
| Agent (model chooses tool calls over many turns) | the path cannot be specified up front and errors are recoverable | "triage this failing build and propose a fix" |

Build an agent only if all four hold: **complexity** (multi-step, hard to specify), **value** (worth the
extra cost and latency), **viability** (the model is good at this task type — prove with a quick eval),
**recoverable errors** (tests, review, rollback, human approval catch mistakes). Otherwise stay lower.
Record the decision and the reason in the spec's design notes.

## 2. Patterns
| Pattern | Shape | Use for |
|---|---|---|
| Prompt chain | fixed sequence, each step's output feeds the next, code checks between steps | document pipelines |
| Router | a cheap classifier picks a specialised prompt/model/tool set | support intake, request triage |
| Parallel | same input to N prompts (sections or votes), code merges | multi-aspect review, majority vote |
| Orchestrator-workers | a lead model splits work, workers handle pieces with clean contexts, lead merges | research across many sources, per-file changes |
| Evaluator-optimizer | generator + grader loop against an explicit rubric until pass or N tries | writing to a quality bar, code that must pass tests |
| Autonomous loop | model + tools in a loop until done/budget | coding agents, ops assistants |
Combine sparingly; every extra hop adds latency, cost and a failure point.

## 3. Where the loop runs
| Option | You own | Choose when |
|---|---|---|
| Own loop on the Messages API | loop, tools, state, hosting | full control, custom flow, no beta dependency |
| SDK tool runner | tool functions + hosting; SDK runs the loop | you host, want less loop code, still need hooks/approvals |
| Hosted managed agents (provider-run loop + sandbox) | agent config, custom tools | long-running sessions, file workspaces, schedules, little infra to own |
| Coding-agent SDK (Claude Agent SDK) | prompt + options + hosting | you want built-in file/shell/search tools and subagents in your own process |
Keep provider calls behind one internal interface (`LlmClient.complete(...)`, `Agent.run(...)`) so prompts,
models and providers can change without touching business code.

## 4. Context engineering (the main quality lever)
- **System prompt** = role, goal, success criteria, constraints, tool-use policy, output format, what to do
  when unsure (ask / say so / stop). Stable and versioned; volatile data goes later in the request
  (keeps prompt caching effective).
- Give the **full task up front**: inputs, definition of done, limits. Vague goals make agents wander.
- **Few, sharp examples** beat long rule lists; show edge cases, not happy paths only.
- Put large documents before the question; tag sections (`<contract>…</contract>`) so the model can cite them.
- Keep context small: load detail on demand (tools that fetch, skills, retrieval), clear stale tool results,
  summarise/compact long runs, write durable notes to memory files rather than carrying everything.
- Avoid shouting (ALL CAPS, "CRITICAL") and over-prescription — current models follow plain, specific
  instructions; heavy-handed prompts written for older models reduce quality.
- Prompts are code: in the repo, reviewed, versioned, covered by evals. No prompt edits in production
  config without an eval run.

## 5. Models, effort, budgets
- Start with the most capable current model to establish the quality ceiling; step down (smaller model,
  lower effort) only where the eval shows quality holds. Judge **cost per completed task**, not per call.
- Cheaper model for sub-tasks (workers, classifiers, judges) via subagents; keep one model per loop
  (switching mid-conversation breaks the prompt cache).
- Set hard limits per run: max turns/iterations, max tokens or a task budget, wall-clock timeout, max cost.
  On hitting a limit: stop cleanly, return partial results + why.
- Look up current model ids and capabilities from the provider (models API / the `claude-api` skill) —
  never hard-code ids from memory; keep them in config.

## 6. Human in the loop
Classify every tool/action by reversibility and blast radius:
| Class | Examples | Policy |
|---|---|---|
| Read-only | search, read file, query | auto |
| Reversible write in a sandbox/branch | edit file in worktree, draft | auto, reviewed later |
| External / irreversible | send email, pay, delete, deploy, write to prod DB | explicit approval per call (show the exact arguments) |
Approval is a tool-level gate in the harness, not a sentence in the prompt.

## 7. State and memory
- Conversation state: persist the full message list (including tool-use/result and thinking blocks exactly
  as returned) so a run can resume after a crash.
- Long-term memory: explicit store (files/DB) with what was learned, scoped per user/tenant, with expiry and
  a way to inspect/delete. Never mix tenants' memory.
- Idempotent tools + a run id let you replay safely.

## 8. Writing agent behaviour as spec ACs
Deterministic parts get normal ACs (unit/integration). Model behaviour gets **eval ACs** with a threshold:
```
AC-4 (eval): Given the 60-case golden set of support tickets, the router selects the correct queue
        for ≥ 95% of cases and never routes a "security" ticket to "general".   (hard constraint = 0 misses)
AC-5 (eval): Median cost ≤ $0.02 and p95 latency ≤ 6 s per ticket on the golden set.
AC-6 (integration): A tool call to `refund_payment` is never executed without an approval record.
```
Safety rules (approval gates, tenant isolation, no secret leakage) are deterministic ACs — test them in code,
not only by eval.

## 9. Design review checklist
- [ ] Tier justified (single call / workflow / agent) with the four criteria.
- [ ] Pattern named; each hop has a reason.
- [ ] Loop location chosen; provider behind an internal interface; model ids in config.
- [ ] System prompt has goal, done-criteria, constraints, uncertainty policy, output format.
- [ ] Budgets: turns, tokens/cost, time; behaviour at limit defined.
- [ ] Every tool classified; irreversible ones approval-gated in code.
- [ ] Untrusted inputs identified (see `agent-safety`).
- [ ] Eval ACs with thresholds + golden set plan (see `agent-evals`); tracing plan (see `agent-observability`).
