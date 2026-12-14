---
description: Set up spec-driven + eval-driven development (sdd) in the current project — config, CLI shim, folders, CLAUDE.md rules
argument-hint: "[--project NAME]"
allowed-tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "AskUserQuestion"]
---

# /sdd:init — set up this project

Arguments: $ARGUMENTS

1. **Locate the plugin CLI** (one Bash call):
   ```bash
   SDD_PY="${CLAUDE_PLUGIN_ROOT:-}/scripts/sdd.py"; [ -f "$SDD_PY" ] || SDD_PY=$(find ~/.claude/plugins ~/SDD-AIDLC -path '*plugins/sdd/scripts/sdd.py' 2>/dev/null | head -1); echo "$SDD_PY"
   ```
   If nothing is found, stop and tell the user to install the plugin (see the plugin README).
2. **Detect the stack** from manifest files (pyproject.toml / requirements*.txt, package.json,
   pom.xml / build.gradle*, go.mod, Cargo.toml) and existing test layout. Propose:
   - `test` command that **writes a JUnit XML report** (see the test-tagging skill table) and the
     `junit` path; `lint` and `typecheck` commands if the project has them;
   - `source` and `tests` globs that match this repo's layout; base branch (`git symbolic-ref
     refs/remotes/origin/HEAD` or `main`).
   For an empty new project, propose the idiomatic defaults for the language the user names.
3. **Confirm with the user** using AskUserQuestion (show the proposed commands/globs; offer
   "use these", "edit"). Do not guess silently.
4. Run: `python3 "$SDD_PY" init --project <name> --test "<cmd>" --junit <path> [--lint "<cmd>"] [--typecheck "<cmd>"] --source <globs…> --tests <globs…> --base-branch <branch>`
   (re-running with `--force` refreshes the `.sdd/sdd` shim and keeps config).
5. Append the rules in the plugin's `templates/claude-md-snippet.md` to the project's `CLAUDE.md`
   (create it if missing; do not duplicate if the heading already exists).
6. Add to `.gitignore` (create if missing, skip lines already present):
   `sdd/work/*/gates/` and `sdd/evals/*/runs/*/results.jsonl`. Everything else under `sdd/` and
   `.sdd/` is committed — specs, state, events and baselines are the audit trail.
7. Run `.sdd/sdd doctor` and report what it says.
8. Tell the user how to start: `/sdd:new story "<title>"` (or `epic`, `bug` via `/sdd:triage`,
   `chore`, `spike`), and that `enforcement` in `.sdd/config.json` can be `block` (default),
   `ask`, or `off`.
