---
name: claude-code-extensions
description: Authoring guide for Claude Code extensions in the sdd workflow — subagents, skills, slash commands, hooks, MCP config, settings/permissions and plugins with marketplaces. Covers when to use which, file locations and frontmatter, writing descriptions that trigger correctly, least-privilege tools, delegation with Task(agent), hook input/exit-code contracts, plugin layout and ${CLAUDE_PLUGIN_ROOT}, validation, and evaluating extensions with headless runs. Use when building or reviewing agents/skills/commands/hooks/plugins for Claude Code.
---

# Claude Code extensions

Formats evolve: when unsure about a field, check the current Claude Code docs (or ask the built-in
claude-code-guide agent) rather than guessing; run `claude plugin validate <dir>` on plugins.

## 1. Which extension?
| Need | Use |
|---|---|
| Reusable know-how/procedure the model loads when relevant | **Skill** (`skills/<name>/SKILL.md` + supporting files) |
| A focused worker with its own context, tools and model; keeps the main context clean | **Subagent** (`agents/<name>.md`) |
| A user-typed entry point (`/name args`) that runs a fixed procedure | **Command** (`commands/<name>.md`) — or a skill that is user-invocable |
| Something that must ALWAYS happen (block, format, validate, log) | **Hook** (deterministic, in settings/hooks.json) — prompts cannot guarantee it |
| Access to an external system's tools | **MCP server** (`.mcp.json` / plugin) — see `mcp-server` |
| Allow/deny tools or paths | **Settings permissions** |
| Ship a bundle to others | **Plugin** + marketplace |
Rule: guidance → skill; isolation/parallelism → subagent; guarantees → hook.

## 2. Locations
Project: `.claude/{agents,skills,commands}/`, `.claude/settings.json` (shared) and
`.claude/settings.local.json` (personal, gitignored). User-level: `~/.claude/...`. Plugin: same folder names
at the plugin root. Plugin skills/commands are namespaced `plugin-name:item`.

## 3. Subagents (`agents/<name>.md`)
```markdown
---
name: invoice-reviewer            # lowercase-hyphen, matches filename
description: Reviews invoice-module changes for money handling, tenant isolation and error contract. Use after code in src/invoice/ changes or when asked to review billing code.
tools: ["Read", "Grep", "Glob"]   # least privilege; omit only if it truly needs everything
model: sonnet                     # sonnet | opus | haiku | inherit
skills: ["java-spring-boot"]      # optional: preloaded skills
---
You are the Invoice Reviewer. <role in one line>

## Inputs
## Method        (numbered steps; what to read first; when to stop)
## Output        (exact format the caller parses — e.g. a findings table or YAML)
## Hard rules    (what never to do)
```
- The **description decides delegation**: say what it does AND when to use it, with concrete triggers.
- Subagents start with a fresh context: the caller must pass everything needed (paths, ids, constraints).
- An agent that delegates further lists `Task(other-agent)` (or `Task`) in `tools`.
- Output is for a program/agent caller: fixed structure, file:line evidence, no chatty preamble.
- Keep bodies short (~50–150 lines); move reference material into skills.

## 4. Skills (`skills/<name>/SKILL.md`)
```markdown
---
name: money-handling
description: Rules and code patterns for money values (decimal types, currency, rounding, formatting) in Java and TypeScript. Use when code creates, stores, converts or displays amounts.
---
# Money handling
...
See [rounding.md](rounding.md) for the bank-rounding table.
```
- Only the description sits in context until the skill is used — make it specific (what + when + key
  nouns users say). Vague descriptions never trigger; over-broad ones trigger everywhere.
- Body: procedure and rules first, examples second; long tables/examples in supporting files referenced
  by relative link (loaded on demand). Scripts in the skill folder for deterministic steps.
- Optional frontmatter (check docs for the current set): `allowed-tools`, `argument-hint`,
  `disable-model-invocation`, `user-invocable`, `context: fork` + `agent` (run in a subagent), `model`.

## 5. Commands (`commands/<name>.md`)
```markdown
---
description: Create a release note draft for a version
argument-hint: "<version>"
allowed-tools: ["Read", "Bash(git log *)", "Write"]
---
Draft release notes for version $1 using the commits since the previous tag ...
```
`$ARGUMENTS` (all) / `$1..` (positional); `@path` includes a file; keep the procedure numbered and
end with what to report. A command that delegates names `Task(agent)` in `allowed-tools`.

## 6. Hooks
Configured under `hooks` in settings.json (or a plugin's `hooks/hooks.json`):
```json
{ "hooks": { "PreToolUse": [ { "matcher": "Edit|Write",
  "hooks": [ { "type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/scripts/guard-paths.sh", "timeout": 10 } ] } ] } }
```
- Events include PreToolUse, PostToolUse, UserPromptSubmit, Stop, SubagentStop, SessionStart,
  SessionEnd, Notification, PreCompact (check docs for the full list and per-event fields).
- Command hooks get a JSON payload on **stdin** (`tool_name`, `tool_input`, …) — parse with `jq`/Python.
- Exit 0 = proceed (stdout may add context on some events); **exit 2 = block**, stderr is shown to Claude
  as the reason; other non-zero = non-blocking error. JSON output can carry structured decisions.
- Fast (< 1–2 s typical), idempotent, no network unless essential, quote all paths, never print secrets.
- Test hooks by piping sample JSON: `echo '{"tool_name":"Write","tool_input":{"file_path":".env"}}' | ./guard.sh; echo $?`.

## 7. Plugins
```
my-plugin/
  .claude-plugin/plugin.json     {"name","version","description","author"}
  commands/  agents/  skills/  hooks/hooks.json  .mcp.json  scripts/
marketplace-root/.claude-plugin/marketplace.json   lists plugins + source paths
```
- Reference bundled files via `${CLAUDE_PLUGIN_ROOT}` in hooks/MCP config (absolute paths break on install).
- Semantic version; bump on every published change; changelog in README.
- `claude plugin validate .` (marketplace) and `claude plugin validate <plugin>`; install locally with
  `/plugin marketplace add <path>` + `/plugin install <plugin>@<marketplace>` and exercise every command.

## 8. Least privilege and safety
Tools per agent/skill/command: only what the procedure needs; `Bash(pattern *)` instead of bare `Bash`
where possible; deny rules for secrets (`Read(./.env)`) in settings; destructive actions behind
confirmation; never embed tokens. Treat fetched/web content as untrusted (`agent-safety`).

## 9. Evaluating extensions
- Trigger tests: a list of prompts that SHOULD and SHOULD NOT invoke the skill/agent; run headless
  (`claude -p "<prompt>" --output-format json` in a scratch project) and check which skill/agent ran.
- Task tests: golden tasks with checkable outcomes (files produced, findings found, tests passing) —
  at least 3 cases per agent, incl. one edge and one "should decline" case; k trials (`agent-evals`).
- Lint: frontmatter fields present, name = filename, every `Task(x)` target exists, every agent mentioned
  in a body is allowed in tools, no secrets, size limits.
- Record runs (date, model, pass/fail per case, cost) next to the extension; re-run after prompt edits.

## Review checklist
- [ ] Right extension type (guidance/isolation/guarantee).
- [ ] Description states what + when with concrete triggers.
- [ ] Least-privilege tools; delegation targets listed in tools.
- [ ] Fixed output format for agent callers; bodies concise, detail in supporting files.
- [ ] Hooks: stdin JSON parsed, exit-code contract right, fast, tested with sample payloads.
- [ ] Plugin: `${CLAUDE_PLUGIN_ROOT}` paths, version bumped, `claude plugin validate` passes.
- [ ] Trigger + task evals exist and were run after the last change.
