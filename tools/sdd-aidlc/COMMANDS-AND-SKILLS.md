# Agent-Dev toolkit — commands, skills and agents: how to use them

Reference for everything the toolkit installs. For installing it, see `SETUP-GUIDE.md`.

**Contents**
1. [How the pieces work](#1-how-the-pieces-work)
2. [Quick start recipes](#2-quick-start-recipes)
3. [SDD commands (`/sdd:*`)](#3-sdd-commands-sdd)
4. [SDD pipelines and gates](#4-sdd-pipelines-and-gates)
5. [SDD CLI (`.sdd/sdd`) and escape hatches](#5-sdd-cli-sddsdd-and-escape-hatches)
6. [SDD agents](#6-sdd-agents)
7. [SDD skills](#7-sdd-skills)
8. [Agent-Dev workbench commands](#8-agent-dev-workbench-commands)
9. [Workbench skills](#9-workbench-skills)
10. [Cheat sheet](#10-cheat-sheet)

---

## 1. How the pieces work

| Piece | What it is | How you use it |
|---|---|---|
| **Command** | A saved workflow you start yourself | Type it in Claude Code: `/sdd:spec`, `/new-agent …`. Type `/` to see the list. |
| **Skill** | Expert know-how Claude loads when the task matches | Usually **automatic** — just ask in plain words ("add a FastAPI endpoint"). To force one, type its name as a command: `/sdd:python-fastapi`, `/react-antd-ui`. |
| **Agent** | A specialist Claude hands a job to (own context, limited tools) | Started **by the commands** (e.g. `/sdd:build` runs `coder`). You can also ask: "use the reviewer agent on this change". `/agents` lists them. |
| **Hook** | A check Claude Code runs automatically on events | Nothing to do — SDD hooks guard edits and git commands in projects that have `.sdd/config.json`. |

Where each set works:

| Set | Available |
|---|---|
| `/sdd:*` commands, SDD agents and skills | In **every project** (user-level plugin) |
| `/new-agent`, `/eval-agent`, `/check-agents`, `/promote-agent`, `react-antd-ui` | Only when Claude Code is **started in the Agent-Dev folder** |
| `frontend-design` | In the Agent-Dev folder (project plugin) |

Arguments in this guide: `<required>`, `[optional]`, `ITEM` = a work-item ID like `S3`, `E1`, `B2`.
When `ITEM` is left out, the **active** item is used (`/sdd:status` shows it).

---

## 2. Quick start recipes

### A new feature (story)
```text
cd my-project && claude
/sdd:init                                   once per project
/sdd:new story "Upload invoices"            → S1, now active
/sdd:spec  <paste the ticket or idea>       → spec with AC-1, AC-2 …
/sdd:critique                               → review findings; you accept/fix each critical/high
/sdd:approve spec                           → you approve by name; spec frozen
/sdd:plan                                   → tasks per AC + files in scope
/sdd:tests                                  → failing tests tagged S1.AC-n (red)
/sdd:build                                  → code until green
/sdd:review                                 → AC→code→test matrix + findings, fix loop
/sdd:ship --release v0.1.0                  → final gate + release notes
```
Not sure what's next? `/sdd:next` runs the next stage for you. `/sdd:status` shows where you are.

### A bug
```text
/sdd:triage "totals off by one cent on EUR invoices" --related S1 --escaped --release v0.1.0
/sdd:tests      → regression test, red
/sdd:build  →  /sdd:review  →  /sdd:ship --release v0.1.1
```

### An urgent production fix (hotfix)
```text
/sdd:triage "login 500 after token refresh" --hotfix
/sdd:build  →  /sdd:review  →  /sdd:ship --release v1.4.1
/sdd:triage --followup      → adds the regression test + spec update afterwards (required)
```

### A big piece of work (epic)
```text
/sdd:new epic "Billing"  →  /sdd:spec  →  /sdd:critique  →  /sdd:approve spec
/sdd:decompose            → child stories S…, each runs the story pipeline
/sdd:ship                 → on the epic, once every child has shipped
```

### An AI / LLM feature
```text
/sdd:new story "Extract invoice fields" --ai     → spec gets an Eval section
… spec → critique → approve → plan → tests → build …
/sdd:eval                 → builds golden set, runs it, blocks on threshold misses / regressions
/sdd:eval promote invoice → sets the baseline
/sdd:review  →  /sdd:ship --release v0.2.0
```

### A question you need to answer first (spike)
```text
/sdd:spike "Can pgvector handle 5M embeddings under 100 ms p95?"
/sdd:spike --findings     → decision: build (creates a story) | drop | investigate
```

### A new development agent (in the workbench)
```text
cd ~/Agent-Dev && claude
/new-agent api-test-writer "writes pytest tests for a FastAPI endpoint"
/eval-agent api-test-writer
/check-agents
/promote-agent api-test-writer
```

---

## 3. SDD commands (`/sdd:*`)

### Setup and navigation

| Command | Use it to | Syntax · example |
|---|---|---|
| `/sdd:init` | Set up SDD in a project: detects your stack, proposes test/lint/typecheck commands and folders, asks you to confirm, writes `.sdd/config.json`, the `.sdd/sdd` CLI shim, `CLAUDE.md` rules and `.gitignore` lines. Run once per project. | `/sdd:init [--project NAME]` · `/sdd:init --project billing-api` |
| `/sdd:doctor` | Check the setup (commands, JUnit report, git, shim) and list work items. Run when a gate behaves oddly. | `/sdd:doctor` |
| `/sdd:new` | Create a work item and make it active. Bugs/hotfixes use `/sdd:triage` instead. `--ai` adds an Eval section; `--parent` links a story to an epic. | `/sdd:new <epic\|story\|chore\|spike> "<title>" [--parent E1] [--ai]` · `/sdd:new story "Reset password" --parent E1` |
| `/sdd:status` | Show the pipeline, each gate's state and the next step. `--all` lists every item. | `/sdd:status [ITEM] [--all]` |
| `/sdd:next` | Work out the next stage of the item and run its command. | `/sdd:next [ITEM]` |
| `/sdd:reopen` | Send an item back to an earlier stage (e.g. review found a spec gap). Counted as rework in metrics. | `/sdd:reopen <stage> [ITEM] "<reason>"` · `/sdd:reopen spec S3 "AC-4 misses the empty-cart case"` |
| `/sdd:metrics` | Team metrics: escaped defects per release, escape rate, AC→test coverage, eval pass rate, rework rate, first-pass gate rate, root-cause mix. Writes `metrics.md`. | `/sdd:metrics` |

### Spec stages

| Command | Use it to | Syntax · example | Gate passes when |
|---|---|---|---|
| `/sdd:spec` | Write or revise the spec: requirements, business rules, edge cases, NFRs and Given/When/Then acceptance criteria `AC-n`. Paste the ticket or idea after the command. Asks you open questions instead of guessing. | `/sdd:spec [ITEM] [--revise] [ticket text]` · `/sdd:spec As a user I want to reset my password by email…` | every requirement has an AC; no TBD / placeholders / open questions |
| `/sdd:critique` | Adversarial review of the spec against the existing code: ambiguity, missing edge cases, contradictions, NFR gaps, untestable ACs. You apply, accept or dismiss each critical/high finding. | `/sdd:critique [ITEM]` | every critical/high finding resolved or accepted by a named human |
| `/sdd:approve` | Record your approval of the spec. Shows the summary and critique state, asks you, saves your name and freezes the spec hash (later edits are detected). | `/sdd:approve spec [ITEM]` | — (human decision) |
| `/sdd:decompose` | Split an approved epic into independently shippable child stories whose ACs cover every epic AC. | `/sdd:decompose [EPIC]` | every epic AC is covered by a child story |

### Build stages

| Command | Use it to | Syntax · example | Gate passes when |
|---|---|---|---|
| `/sdd:plan` | Turn the approved spec into small tasks, each naming the ACs it turns green and the files it touches; plus a test strategy per AC and the **files-in-scope** list. | `/sdd:plan [ITEM]` | every AC is in a task; files listed |
| `/sdd:tests` | Write unit/integration/contract tests from the ACs, each tagged `ITEM.AC-n`, that **fail** before any code exists. Tests are then frozen. | `/sdd:tests [ITEM]` | 100% of automated ACs have a tagged test; all fail (red) |
| `/sdd:build` | Implement in small steps until the tagged tests, lint and typecheck pass. Blocks edits outside the planned files and changes to frozen tests. | `/sdd:build [ITEM]` | tests/lint/types pass; every AC test passes; tests untouched; no out-of-scope files |
| `/sdd:review` | Build the AC → code → test matrix (`trace.md`) and review security, performance, error handling, logging, standards and test quality. Loops fixes. | `/sdd:review [ITEM]` | matrix complete; no open critical/high; still green and in scope |
| `/sdd:eval` | AI features only: build the golden set, run it, compare accuracy / per-field accuracy / cost / latency with thresholds and the baseline. | `/sdd:eval [ITEM]` · `/sdd:eval init <suite>` · `add-case <suite>` · `run <suite>` · `promote <suite>` | thresholds met; no regression vs baseline |
| `/sdd:ship` | Final gate: all stages passed, spec unchanged since approval, bug spec gaps closed. Records the release and writes release notes. Closes an epic when all children shipped. Does **not** push for you. | `/sdd:ship [ITEM] --release <version>` · `/sdd:ship --release v1.2.0` | all of the above |

### Bugs and experiments

| Command | Use it to | Syntax · example |
|---|---|---|
| `/sdd:triage` | Create a bug (or `--hotfix`) item: reproduce, find the cause with `file:line` evidence, classify it (`spec_gap`, `missing_test`, `implementation_error`, `environment`, `eval_gap`), write bug ACs and the spec update or golden case that stops it coming back. `--escaped --release` marks a defect found after that release (counts in metrics). `--followup` finishes a hotfix. | `/sdd:triage "<bug report>" [--related S3] [--escaped --release v1.2] [--hotfix] [--ai]` · `/sdd:triage --followup [ITEM]` |
| `/sdd:spike` | Run a timeboxed experiment. Records notes, then `--findings` records the decision: **build** (creates a real story), **drop** or **investigate**. | `/sdd:spike ["<question>"] [--findings] [ITEM]` |

---

## 4. SDD pipelines and gates

```
epic    spec → critique → approve → decompose → close
story   spec → critique → approve → plan → tests (red) → build (green) → [eval] → review → ship
bug     triage → tests (red regression) → build → [eval] → review → ship     (+ spec gap must be closed)
hotfix  triage → build → review → ship → followup (regression test + spec update)
chore   spec (invariants) → plan → tests (characterisation) → build → review → ship
spike   spec (question) → experiment → findings (build | drop | investigate)
```
`[eval]` runs only for items created with `--ai`.

**Gates are decided by the CLI, not by Claude.** A command can't mark its own stage as passed.

**Hooks** (active only inside projects with `.sdd/config.json`):

| When | What happens |
|---|---|
| Session starts | Claude is told the active item, its stage and the next command |
| Before a file edit | Blocks source edits before the tests stage, test edits before spec approval, edits to CLI-owned state/baselines; asks before touching frozen tests |
| Before a shell command | Blocks `--no-verify` and shell writes to state; asks before `git push` on an unshipped item |
| After a file edit | Validates specs and RCAs as they're written; warns if an approved spec changed |
| Claude stops | Reminds you if the current gate is failing or code changed since the last gate |

Strictness is set by `enforcement` in `.sdd/config.json`: `block` (default) · `ask` · `off`.

**Where files go** (paths come from `.sdd/config.json`; defaults shown):

| Artifact | Default path |
|---|---|
| Specs | `sdd/specs/<ID>-<slug>.md` (Agent-Dev workbench: `requirements/`) |
| Critique, plan, review, RCA, trace matrix | `sdd/work/<ID>/` |
| Golden sets and eval runs | `sdd/evals/<suite>/` |
| Metrics | `sdd/metrics.md` |

---

## 5. SDD CLI (`.sdd/sdd`) and escape hatches

The commands above call this CLI for you. Use it directly to check things or when a human decision
is needed. Run from the project root: `.sdd/sdd <command>` (Windows cmd/PowerShell: `.sdd\sdd.cmd <command>`).

| CLI command | Does |
|---|---|
| `status [ITEM] [--all]` | Same as `/sdd:status` |
| `active [ITEM] [--clear]` | Show or switch the active item |
| `check-spec [ITEM]` | Validate a spec (ACs, Given/When/Then, no placeholders) |
| `gate <stage> [ITEM]` | Run one gate by hand. Stages: `spec`, `critique`, `approve_spec`, `decompose`, `plan`, `tests`, `build`, `eval`, `review`, `ship`, `triage`, `followup`, `experiment`, `findings` |
| `trace [ITEM] [--write]` | Build the AC → test matrix from the JUnit report |
| `approve spec [ITEM] --by "<name>"` | Approve a spec (what `/sdd:approve` calls) |
| `can-edit <path>` | Ask whether a file may be edited at the current stage |
| `eval <init\|add-case\|run\|report\|promote> <suite>` | Manage and run an eval suite (what `/sdd:eval` calls) |
| `doctor` · `metrics` · `new` · `init` · `scaffold` | As the matching `/sdd:*` command |

**Escape hatches** — each needs a `--reason`, is recorded, and shows in release notes and metrics:

| Command | When |
|---|---|
| `.sdd/sdd allow-green <AC> [ITEM] --reason "…"` | An AC can't have a failing test first (e.g. pure config) |
| `.sdd/sdd accept-scope <file> [ITEM] --reason "…"` | A file outside the plan genuinely needs to change |
| `.sdd/sdd accept-test-changes [ITEM] --reason "…"` | A frozen test was wrong and had to be fixed |
| `.sdd/sdd eval promote <suite> --force --reason "…"` | Accept a new eval baseline although the run didn't pass its gate |
| `.sdd/sdd cancel [ITEM] --reason "…"` | Drop a work item |
| `/sdd:reopen <stage> …` | Go back a stage |

---

## 6. SDD agents

The commands start these for you. You can also ask for one by name ("use the spec-critic agent on S4").

| Agent | Started by | Does | Model | Key rule |
|---|---|---|---|---|
| `spec-writer` | `/sdd:spec`, `/sdd:decompose` | Writes specs with `AC-n` from a ticket/idea + the code, until `check-spec` has zero errors | opus | asks instead of guessing; no placeholders |
| `spec-critic` | `/sdd:critique` | Finds ambiguities, missing edge cases, contradictions, untestable ACs — with evidence and a fix | opus | never marks a finding accepted (only a named human can) |
| `plan-writer` | `/sdd:plan` | Small AC-mapped tasks, test strategy per AC, files in scope | sonnet | every AC in a task |
| `test-first` | `/sdd:tests`, triage follow-ups | AC-tagged tests that fail before implementation | sonnet | never touches production code |
| `coder` | `/sdd:build` | Implements until the tagged tests, lint and types pass | sonnet | may not modify frozen tests or leave the planned files |
| `reviewer` | `/sdd:review` | Traceability matrix + findings with severity | opus | never accepts its own findings; never edits state |
| `eval-engineer` | `/sdd:eval`, AI bug triage | Golden sets, matchers, thresholds, failure analysis | opus | never relabels a case to make it pass; never edits the baseline |
| `rca-analyst` | `/sdd:triage` | Reproduces, finds root cause with `file:line`, classifies, writes bug ACs | opus | no secrets/personal data from logs in the RCA |

All agents also have Read/Glob/Grep and Bash; `coder`, `plan-writer`, `test-first` and `reviewer`
can load stack skills.

---

## 7. SDD skills

Skills load **automatically** when your request matches them, and the SDD agents load the ones they
need (e.g. `coder` loads `dev-stacks`, which then loads your stack's skill). To use one directly,
type it as a command, optionally with a request: `/sdd:python-fastapi add a paginated /orders endpoint`.

### Workflow skills (used by the SDD agents)

| Skill | Gives Claude | Used by |
|---|---|---|
| `sdd-workflow` | How the whole SDD flow works, which command comes next | you — ask "how does sdd work?" or "what's next?" |
| `spec-authoring` | Spec sections, ID conventions (REQ/BR/EC/ERR/NFR/AC), Given/When/Then rules, good vs bad ACs | `spec-writer` |
| `spec-critique` | Critique checklist and severity rubric | `spec-critic` |
| `test-tagging` | How to tag tests with `ITEM.AC-n` in Python, JS/TS, Java/Kotlin, Go, Rust; JUnit setup; avoiding vacuous tests | `test-first` |
| `traceability-review` | AC → code → test matrix, review checklist and finding format | `reviewer` |
| `root-cause-analysis` | Reproduce → mechanism → why it escaped → classify → close the gap | `rca-analyst` |
| `eval-design` | Golden sets, labelling, matchers, thresholds, regressions | `eval-engineer` |

### Development-stack skills

`dev-stacks` detects your stack from build files (`pom.xml`, `package.json`, `pyproject.toml`, …)
and loads the right skill(s) at each stage. Your project's existing conventions always win.

| Skill | Use for | Example request |
|---|---|---|
| `dev-stacks` | Router + shared rules: error contract, validation, logging, config/secrets, security, outbound calls, tests | "which conventions apply here?" |
| `java-spring-boot` | Java 17+ / Spring Boot 3.x: layering, ProblemDetail errors, JPA without N+1, Flyway, security, Testcontainers | "add a REST endpoint to cancel an order" |
| `node-backend` | Node 20+/TS with Express, Fastify or NestJS: zod validation, error middleware, pino, graceful shutdown | "add input validation to the users route" |
| `python-fastapi` | FastAPI + Pydantic v2: routers/services/repos, Depends, SQLAlchemy 2.0, Alembic, pytest | "add a paginated /orders endpoint" |
| `react-typescript` | React 18/19 + TS: state placement, TanStack Query, forms, error/loading/empty states, a11y | "build the invoice list page" |
| `angular` | Angular 17+: standalone, signals, typed forms, interceptors, lazy routes | "add a signal-based cart store" |
| `vue3` | Vue 3 `<script setup>`: composables, Pinia, typed props/emits | "convert this component to script setup" |
| `data-migrations` | Flyway/Liquibase/Alembic/Prisma/Mongo: expand-contract, safe DDL on big tables, batched backfills | "rename this column with zero downtime" |
| `containers-k8s` | Dockerfiles, compose, Kubernetes probes/resources, Helm | "write a production Dockerfile for this service" |
| `performance-testing` | NFR → measurable ACs, k6/Gatling/Locust/JMH with failing thresholds, profiling | "load test /search at 200 rps, p95 < 300 ms" |

### AI-agent skills

| Skill | Use for | Example request |
|---|---|---|
| `ai-agent-design` | Single call vs workflow vs agent; patterns (router, orchestrator-workers, evaluator-optimizer); context and prompt design; model choice | "design an agent that triages support emails" |
| `claude-api-agents` | Claude SDK in Python/TS: tool runner, manual tool loop with every stop reason, structured outputs, streaming, caching | "implement the tool loop with the Anthropic SDK" |
| `llm-tool-design` | Designing the tools an agent calls: names, descriptions, strict schemas, compact outputs, errors, approvals | "review these tool definitions" |
| `mcp-server` | Building MCP servers (TS/Python): tools vs resources, stdio vs HTTP, auth, testing | "expose our ticket API as an MCP server" |
| `agent-safety` | Prompt injection, least-privilege tools, approval gates, sandboxing, PII/secrets | "threat-model this agent" |
| `agent-evals` | Evaluating agents: outcome + trajectory checks, LLM-as-judge with calibration, pass@k, safety cases | "add evals for the triage agent" |
| `agent-observability` | Tracing model/tool calls (OpenTelemetry GenAI), what to log, redaction, cost metrics | "add tracing to the agent loop" |
| `rag-retrieval` | Chunking, embeddings, hybrid search, reranking, citations, retrieval evals | "improve retrieval quality for the policy bot" |
| `claude-code-extensions` | Writing Claude Code subagents, skills, commands, hooks, MCP config, plugins | "write a hook that blocks edits to migrations" |

---

## 8. Agent-Dev workbench commands

Start Claude Code **in the workbench folder** (`cd ~/Agent-Dev && claude`).

| Command | Use it to | Syntax · example | Result |
|---|---|---|---|
| `/new-agent` | Create a new agent from the template plus 3 eval cases (happy path, edge case, refusal). Picks the smallest tool list and tells you why if it adds Edit/Write/Bash. | `/new-agent <name> <purpose>` · `/new-agent sql-reviewer "reviews SQL migrations for locking and data loss"` | `.claude/agents/<name>.md`, `evals/<name>/cases.yaml` |
| `/eval-agent` | Run the agent on each eval case and judge the output strictly against the case's `must` / `must_not` lists. Suggests prompt changes but doesn't edit the agent. | `/eval-agent <name> [case-id]` · `/eval-agent sql-reviewer edge-1` | `evals/<name>/results/<date>-<time>.md` with PASS/FAIL per case |
| `/check-agents` | Lint all agents, skills and the packaged plugin: frontmatter, name = file name, tools list, model, ≥3 eval cases. Reports only. | `/check-agents` | error/warning list |
| `/promote-agent` | Copy an agent into the shareable `devagents` plugin — only if it has ≥3 cases, the latest eval is all PASS, and lint is clean. Bumps the plugin version. | `/promote-agent <name>` | `plugins/devagents/agents/<name>.md`, new version |

**Writing a good agent** (`.claude/agents/<name>.md`):
```markdown
---
name: sql-reviewer                      # lowercase-hyphen, same as the file name
description: Use when a SQL migration is added or changed; returns blocking/non-blocking findings.
tools: ["Read", "Grep", "Glob"]         # least privilege
model: sonnet                           # sonnet | opus | haiku | inherit
---
You are the **SQL Migration Reviewer**. …
## Inputs   ## Method   ## Output   ## Hard rules
```
- The `description` decides when Claude delegates — say *when* to use it and *what it returns*.
- An agent that calls another agent lists it as `Task(agent-name)` in `tools`.
- Keep the body under ~150 lines. No secrets anywhere.

**Eval case** (`evals/<name>/cases.yaml`):
```yaml
agent: sql-reviewer
cases:
  - id: happy-1
    prompt: |
      Review migrations/V12__add_index.sql
    fixtures: [evals/sql-reviewer/fixtures/V12__add_index.sql]
    must:
      - "flags CREATE INDEX without CONCURRENTLY as blocking"
    must_not:
      - "edits the migration file"
```

**Share promoted agents** with another project:
```bash
claude plugin marketplace add ~/Agent-Dev
claude plugin install devagents@agent-dev
```

---

## 9. Workbench skills

| Skill | Use for | How to use |
|---|---|---|
| `react-antd-ui` | Design system and recipes for the label artwork web app (React 18 + TS + Ant Design 5): theme tokens, layouts, tables, image viewer, comparison view, approval/comment UI, empty/error states, UI copy, a11y review | Automatic when you build UI in the workbench; or `/react-antd-ui design the artwork comparison screen`. Written for that app — delete or adapt it for other projects. |
| `frontend-design` (plugin) | Distinctive, intentional visual design for new or reworked UI: aesthetic direction, typography, avoiding template-looking defaults | Automatic for UI design requests; or `/frontend-design:frontend-design restyle the login page` |

---

## 10. Cheat sheet

```text
SETUP           /sdd:init        /sdd:doctor
START WORK      /sdd:new story "…"   /sdd:new epic "…"   /sdd:triage "bug…"   /sdd:spike "question?"
WHERE AM I      /sdd:status      /sdd:status --all      /sdd:next
SPEC            /sdd:spec <ticket>   /sdd:critique   /sdd:approve spec   /sdd:decompose (epics)
BUILD           /sdd:plan   /sdd:tests   /sdd:build   /sdd:eval (AI)   /sdd:review
FINISH          /sdd:ship --release vX.Y.Z      /sdd:triage --followup (hotfix)
GO BACK         /sdd:reopen <stage> "reason"
MEASURE         /sdd:metrics

AGENTS (workbench)   /new-agent <name> "<purpose>"   /eval-agent <name>   /check-agents   /promote-agent <name>

FORCE A SKILL        /sdd:<skill-name> <request>     e.g. /sdd:java-spring-boot add pagination to /orders
LIST EVERYTHING      /   (commands + skills)     /agents     /plugin
```

**Tips**
- Paste the real ticket text into `/sdd:spec` — better input, fewer questions.
- If a hook blocks an edit, it's telling you the stage is wrong: run `/sdd:status`.
- Never hand-edit `sdd/work/*/state.json` or eval baselines — the CLI owns them.
- Approvals and escape hatches record **your name and reason** — they show up in release notes.
