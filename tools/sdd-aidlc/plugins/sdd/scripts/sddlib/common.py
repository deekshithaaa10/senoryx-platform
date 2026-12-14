"""Shared helpers: project root discovery, config, state, events, globbing, markdown parsing.

Exit codes used across the sdd CLI:
  0  success / gate passed
  1  gate failed or findings present (expected, actionable state)
  2  user error (bad args, unknown item, missing required file)
  3  system error (unreadable/corrupt state, command could not run)
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parents[2]
TEMPLATES = PLUGIN_ROOT / "templates"
PIPELINES_FILE = Path(__file__).resolve().parent / "pipelines.json"

SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build",
             "target", ".next", ".tox", ".mypy_cache", ".pytest_cache", ".sdd", "coverage"}


class SddError(Exception):
    """Error carrying an exit code (2 user, 3 system)."""

    def __init__(self, msg: str, code: int = 2):
        super().__init__(msg)
        self.code = code


def now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()


def stamp() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def err(msg: str) -> None:
    print(msg, file=sys.stderr)


# ---------------------------------------------------------------- project / config

def find_root(start: str | os.PathLike | None = None) -> Path | None:
    p = Path(start or os.getcwd()).resolve()
    for cand in [p, *p.parents]:
        if (cand / ".sdd" / "config.json").is_file():
            return cand
    return None


def require_root(start=None) -> Path:
    root = find_root(start)
    if root is None:
        raise SddError("not an sdd project (no .sdd/config.json found upward). Run /sdd:init first.", 2)
    return root


def read_json(path: Path, default=None):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise SddError(f"corrupt JSON in {path}: {e}", 3)


def write_json(path: Path, data) -> None:
    """Atomic write (tmp file + rename) so a killed process never leaves half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=False)
        f.write("\n")
    os.replace(tmp, path)


DEFAULT_CONFIG = {
    "project": "",
    "enforcement": "block",
    "paths": {
        "specs": "sdd/specs",
        "work": "sdd/work",
        "evals": "sdd/evals",
        "source": ["src/**", "app/**", "lib/**", "pkg/**", "cmd/**", "internal/**"],
        "tests": ["tests/**", "test/**", "**/__tests__/**", "**/*.test.*", "**/*.spec.*",
                  "**/*_test.*", "**/test_*.py", "**/*Test.java", "**/*Tests.java"],
    },
    "commands": {"test": "", "lint": "", "typecheck": "", "junit": ""},
    "thresholds": {"ac_test_coverage": 1.0},
    "review": {"block_on": ["critical", "high"]},
    "git": {"base_branch": "main"},
    "scope": {"always_allowed": ["**/__pycache__/**", "**/*.pyc", "**/.DS_Store", "**/*.lock",
                                 "package-lock.json", "**/.pytest_cache/**"]},
}


def deep_merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(root: Path) -> dict:
    cfg = read_json(root / ".sdd" / "config.json", {}) or {}
    return deep_merge(DEFAULT_CONFIG, cfg)


def load_pipelines() -> dict:
    return json.loads(PIPELINES_FILE.read_text(encoding="utf-8"))


# ---------------------------------------------------------------- items / state

def work_dir(root: Path, cfg: dict, item_id: str) -> Path:
    return root / cfg["paths"]["work"] / item_id


def state_path(root: Path, cfg: dict, item_id: str) -> Path:
    return work_dir(root, cfg, item_id) / "state.json"


def load_state(root: Path, cfg: dict, item_id: str) -> dict:
    st = read_json(state_path(root, cfg, item_id))
    if st is None:
        raise SddError(f"unknown work item '{item_id}' (no {state_path(root, cfg, item_id)})", 2)
    return st


def save_state(root: Path, cfg: dict, st: dict) -> None:
    st["updated_at"] = now()
    write_json(state_path(root, cfg, st["id"]), st)


def active_id(root: Path) -> str | None:
    f = root / ".sdd" / "active"
    if f.exists():
        v = f.read_text(encoding="utf-8").strip()
        return v or None
    return None


def resolve_item(root: Path, item: str | None) -> str:
    item = (item or "").strip() or active_id(root)
    if not item:
        raise SddError("no work item given and no active item. Use /sdd:new or pass an ID.", 2)
    return item.upper()


def list_items(root: Path, cfg: dict) -> list[dict]:
    wd = root / cfg["paths"]["work"]
    out = []
    if wd.is_dir():
        for d in sorted(wd.iterdir()):
            st = read_json(d / "state.json")
            if st:
                out.append(st)
    return out


def append_event(root: Path, event: dict) -> None:
    event = {"at": now(), **event}
    with open(root / ".sdd" / "events.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(event, sort_keys=True) + "\n")


def read_events(root: Path) -> list[dict]:
    p = root / ".sdd" / "events.jsonl"
    out = []
    if p.exists():
        for i, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                err(f"[sdd] skipping malformed event line {i} in {p}")
    return out


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16] if path.exists() else ""


# ---------------------------------------------------------------- globbing

def glob_to_re(pattern: str) -> re.Pattern:
    pattern = pattern.strip().lstrip("./")
    i, out = 0, ""
    while i < len(pattern):
        c = pattern[i]
        if pattern.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
        elif pattern.startswith("**", i):
            out += ".*"
            i += 2
        elif c == "*":
            out += "[^/]*"
            i += 1
        elif c == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(c)
            i += 1
    if pattern.endswith("/"):
        out += ".*"
    return re.compile("^" + out + "$")


def matches_any(rel: str, patterns) -> bool:
    rel = rel.replace(os.sep, "/").lstrip("./")
    for pat in patterns or []:
        if not pat:
            continue
        if glob_to_re(pat).match(rel):
            return True
        # bare path prefix ("src/payments") also counts
        if "*" not in pat and "?" not in pat and (rel == pat.rstrip("/") or rel.startswith(pat.rstrip("/") + "/")):
            return True
    return False


def walk_files(root: Path, patterns) -> list[Path]:
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        for fn in filenames:
            p = Path(dirpath) / fn
            rel = p.relative_to(root).as_posix()
            if matches_any(rel, patterns):
                out.append(p)
    return sorted(out)


def rel(root: Path, p: Path | str) -> str:
    try:
        return Path(p).resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return str(p)


# ---------------------------------------------------------------- markdown

def parse_frontmatter(text: str) -> tuple[dict, str]:
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines()
    end = None
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            end = i
            break
    if end is None:
        return {}, text
    fm = {}
    for line in lines[1:end]:
        if ":" not in line or line.lstrip().startswith("#"):
            continue
        k, v = line.split(":", 1)
        v = v.strip()
        if v.startswith("[") and v.endswith("]"):
            v = [x.strip().strip("'\"") for x in v[1:-1].split(",") if x.strip()]
        elif v.lower() in ("true", "yes"):
            v = True
        elif v.lower() in ("false", "no"):
            v = False
        else:
            v = v.strip("'\"")
        fm[k.strip()] = v
    return fm, "\n".join(lines[end + 1:])


def unfenced_lines(text: str):
    """Yield (lineno, line) skipping fenced code blocks (``` and ~~~, matched by marker)."""
    in_fence, marker = False, ""
    for n, line in enumerate(text.splitlines(), 1):
        s = line.lstrip()
        if s.startswith(("```", "~~~")):
            m = s[:3]
            if not in_fence:
                in_fence, marker = True, m
            elif m == marker:
                in_fence, marker = False, ""
            continue
        if not in_fence:
            yield n, line


def h2_sections(text: str) -> dict[str, list[tuple[int, str]]]:
    """Map lower-cased H2 title -> its unfenced lines."""
    out: dict[str, list] = {}
    cur = "_preamble"
    out[cur] = []
    for n, line in unfenced_lines(text):
        m = re.match(r"^##\s+(?:\d+[.)]\s*)?(.+?)\s*$", line)
        if m and not line.startswith("###"):
            cur = m.group(1).strip().lower()
            out.setdefault(cur, [])
            continue
        out[cur].append((n, line))
    return out


def find_section(sections: dict, *keywords) -> tuple[str, list] | tuple[None, list]:
    for title, lines in sections.items():
        if any(k in title for k in keywords):
            return title, lines
    return None, []
