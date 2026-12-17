#!/usr/bin/env python3
"""
Cross-machine Git credential helper backed by runtime env & gitignored `.env`.

Reads `GITHUB_TOKEN`/`GH_TOKEN` (for github.com) and `HF_TOKEN` (for huggingface.co)
from process environment, `.env` in repo root or parent workspace (`/mac/tv/.env`),
or `~/.cache/huggingface/token`. Never stores credentials in git config or remote URLs.
"""

import os
import subprocess
import sys
from typing import Dict, List


def _parse_env_file(path: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    if not path or not os.path.isfile(path):
        return out
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                k, _, v = line.partition("=")
                k = k.strip()
                v = v.strip()
                if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
                    v = v[1:-1]
                if k:
                    out[k] = v
    except OSError:
        pass
    return out


def _candidate_env_files(start_dir: str) -> List[str]:
    paths: List[str] = []
    explicit = os.environ.get("TV_ENV_FILE", "").strip()
    if explicit:
        paths.append(os.path.expanduser(explicit))
    cur = os.path.abspath(start_dir or os.getcwd())
    for _ in range(4):
        paths.append(os.path.join(cur, ".env"))
        parent = os.path.dirname(cur)
        if parent == cur:
            break
        cur = parent
    # When invoked from a detached/tmp git worktree, also inspect the common repo parent & workspace root
    try:
        common = subprocess.check_output(
            ["git", "-C", os.path.abspath(start_dir or os.getcwd()), "rev-parse", "--git-common-dir"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if common:
            common_abs = os.path.abspath(os.path.join(start_dir or os.getcwd(), common) if not os.path.isabs(common) else common)
            repo_parent = os.path.dirname(common_abs)
            paths.append(os.path.join(repo_parent, ".env"))
            paths.append(os.path.join(os.path.dirname(repo_parent), ".env"))
    except Exception:
        pass
    seen = set()
    uniq: List[str] = []
    for p in paths:
        ap = os.path.abspath(p)
        if ap not in seen:
            seen.add(ap)
            uniq.append(ap)
    return uniq


def resolve_tokens(start_dir: str = "") -> Dict[str, str]:
    merged: Dict[str, str] = {}
    # Load from farthest parent first so nearest `.env` and live env vars win
    for p in reversed(_candidate_env_files(start_dir or os.path.dirname(os.path.dirname(os.path.abspath(__file__))))):
        merged.update(_parse_env_file(p))
    for k in ("GITHUB_TOKEN", "GH_TOKEN", "GIT_TOKEN", "HF_TOKEN", "HUGGINGFACE_HUB_TOKEN", "HF_USERNAME"):
        if os.environ.get(k, "").strip():
            merged[k] = os.environ[k].strip()

    hf_cache = os.path.expanduser("~/.cache/huggingface/token")
    if not merged.get("HF_TOKEN") and not merged.get("HUGGINGFACE_HUB_TOKEN") and os.path.isfile(hf_cache):
        try:
            tok = open(hf_cache, "r", encoding="utf-8", errors="replace").read().strip()
            if tok:
                merged["HF_TOKEN"] = tok
        except OSError:
            pass
    return merged


def _is_placeholder(val: str) -> bool:
    low = (val or "").strip().lower()
    return (not low) or low.startswith("your_") or low.startswith("example") or "placeholder" in low


def main() -> int:
    op = sys.argv[1] if len(sys.argv) > 1 else "get"
    if op != "get":
        return 0

    req: Dict[str, str] = {}
    for line in sys.stdin.read().splitlines():
        if "=" in line:
            k, _, v = line.partition("=")
            req[k.strip().lower()] = v.strip()

    host = req.get("host", "").lower().split(":")[0]
    proto = req.get("protocol", "").lower()
    if proto and proto != "https":
        return 0

    tokens = resolve_tokens(os.getcwd())
    if host == "github.com":
        tok = tokens.get("GITHUB_TOKEN") or tokens.get("GH_TOKEN") or tokens.get("GIT_TOKEN") or ""
        if not _is_placeholder(tok):
            sys.stdout.write("username=x-access-token\n")
            sys.stdout.write(f"password={tok}\n")
    elif host == "huggingface.co":
        tok = tokens.get("HF_TOKEN") or tokens.get("HUGGINGFACE_HUB_TOKEN") or ""
        user = tokens.get("HF_USERNAME") or "bunqi8"
        if not _is_placeholder(tok):
            sys.stdout.write(f"username={user}\n")
            sys.stdout.write(f"password={tok}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
