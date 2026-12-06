#!/usr/bin/env python3
"""
Zero-Credential & PII Guard for Git commits, pushes, and GitHub Actions CI.

Usage:
  python3 scripts/secret_guard.py --staged
  python3 scripts/secret_guard.py --all
"""

import argparse
import os
import re
import subprocess
import sys
from typing import Iterable, List, Tuple

FORBIDDEN_FILE_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("Non-example account config", re.compile(r"(^|/)accounts\.json$", re.I)),
    ("Bridge/shield secret file", re.compile(r"(^|/)(previous_)?(bridge_secret|shield_token|git_token|hf_token|passphrase|tunnel_url|gist_sync)\.(txt|json)$", re.I)),
    ("Private key or certificate", re.compile(r"\.(key|pem|crt|cer|p12|pfx)$", re.I)),
    ("Cookie/session export", re.compile(r"(^|/)(tv_)?cookies\.|\.cookies$", re.I)),
    ("Database/env secret file", re.compile(r"(^|/)\.env(\.[^.]+)?$", re.I)),
]

ALLOWED_FILE_SUFFIXES = (".example", ".sample")

SECRET_LINE_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("GitHub PAT", re.compile(r"\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("HuggingFace Token", re.compile(r"\bhf_[A-Za-z0-9]{20,}\b")),
    ("AWS Access Key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Private Key Material", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----")),
    ("JWT Token", re.compile(r"\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}\b")),
    ("Live Shield Gateway Token", re.compile(r"\bgw_\d{4}-[A-Za-z]{3}-\d{2}_(?!example|EXAMPLE)[A-Za-z0-9_-]{8,}\b")),
    ("Hardcoded Bearer Secret", re.compile(r"Authorization[\"':\s=]+Bearer\s+[A-Za-z0-9_\-.]{20,}\b", re.I)),
    ("Live Cloudflare Quick Tunnel URL", re.compile(r"https?://(?!xxxx\b|discovering-endpoint\b|your-[a-z0-9-]+\b)[a-z0-9-]{10,}\.trycloudflare\.com\b", re.I)),
    ("Private LAN IPv4 Address", re.compile(r"\b(?:192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b")),
]


def scan_filename(rel_path: str) -> List[str]:
    clean = rel_path.replace("\\", "/").strip()
    if not clean or clean.endswith(ALLOWED_FILE_SUFFIXES):
        return []
    return [f"{label}: {clean}" for label, pat in FORBIDDEN_FILE_PATTERNS if pat.search(clean)]


def scan_lines(rel_path: str, lines: Iterable[str]) -> List[str]:
    clean = rel_path.replace("\\", "/").strip()
    if clean.endswith(ALLOWED_FILE_SUFFIXES) or clean.endswith("secret_guard.py"):
        return []
    hits = []
    for idx, raw in enumerate(lines, 1):
        for label, pat in SECRET_LINE_PATTERNS:
            if pat.search(raw):
                hits.append(f"{clean}:{idx}: {label} detected")
    return hits


def check_staged(repo_root: str) -> List[str]:
    findings: List[str] = []
    staged_files = subprocess.check_output(
        ["git", "-C", repo_root, "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
        text=True,
    ).splitlines()
    for path in staged_files:
        findings.extend(scan_filename(path))

    diff = subprocess.check_output(
        ["git", "-C", repo_root, "diff", "--cached", "-U0", "--no-color"],
        text=True,
        errors="replace",
    )
    cur_file = ""
    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            cur_file = line[6:]
        elif line.startswith("+") and not line.startswith("+++"):
            if cur_file and not cur_file.endswith("secret_guard.py") and not cur_file.endswith(ALLOWED_FILE_SUFFIXES):
                for label, pat in SECRET_LINE_PATTERNS:
                    if pat.search(line[1:]):
                        findings.append(f"{cur_file}: {label} in staged diff")
    return findings


def check_all_tracked(repo_root: str) -> List[str]:
    findings: List[str] = []
    tracked = subprocess.check_output(
        ["git", "-C", repo_root, "ls-files"],
        text=True,
    ).splitlines()
    for rel in tracked:
        findings.extend(scan_filename(rel))
        full = os.path.join(repo_root, rel)
        if not os.path.isfile(full) or os.path.getsize(full) > 2 * 1024 * 1024:
            continue
        try:
            with open(full, "r", encoding="utf-8", errors="ignore") as f:
                findings.extend(scan_lines(rel, f))
        except Exception:
            pass
    return findings


def main() -> int:
    parser = argparse.ArgumentParser(description="Scan repository or staged diff for secrets & private network leaks.")
    parser.add_argument("--staged", action="store_true", help="Scan staged files and diff")
    parser.add_argument("--all", action="store_true", help="Scan all tracked files")
    parser.add_argument("--repo", default=".", help="Repository root path")
    args = parser.parse_args()

    repo_root = os.path.abspath(args.repo)
    findings = check_staged(repo_root) if args.staged else check_all_tracked(repo_root)
    if findings:
        print("SECRET GUARD BLOCKED OPERATION:", file=sys.stderr)
        for item in findings[:30]:
            print(f"  - {item}", file=sys.stderr)
        return 1
    print(f"Secret Guard OK ({'staged' if args.staged else 'all tracked'}) in {os.path.basename(repo_root)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
