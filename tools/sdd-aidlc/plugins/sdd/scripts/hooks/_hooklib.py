"""Shared hook plumbing. Hooks must never break a session: any unexpected error -> exit 0."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sddlib import common  # noqa: E402


def read_input() -> dict:
    try:
        return json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        return {}


def project(inp: dict, path: str | None = None):
    start = inp.get("cwd") or os.getcwd()
    root = common.find_root(start)
    if root is None and path:
        root = common.find_root(Path(path).parent if os.path.isabs(path) else Path(start) / Path(path).parent)
    if root is None:
        return None, None
    return root, common.load_config(root)


def emit(obj: dict) -> None:
    print(json.dumps(obj))


def safe(fn):
    try:
        fn()
    except Exception as e:  # noqa: BLE001 - hooks fail open, loudly
        print(f"[sdd hook] skipped after internal error: {e}", file=sys.stderr)
    sys.exit(0)
