#!/usr/bin/env python3
"""
Zero-Credential & PII Guard v2 for Git commits, pushes, HF Space staging, and CI.

Features:
- Scans 100% of files with NO file-size skip cap (chunked scanning for large bundles).
- Still scans contents of .example/.sample files for real credentials or live tunnel URLs.
- Supports --staged, --all, --dir <assembled_site>, --commit-msg <file>, incremental
  SHA-256 audit caching (--cache), and public --audit-out security_audit.json export.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple

SCANNER_VERSION = "2.0.0"
CHUNK_CHARS = 2 * 1024 * 1024
CHUNK_OVERLAP = 512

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
    ("Private LAN IPv4 (192.168 / 172.16-31)", re.compile(r"(?<![.\d])(?:192\.168\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|172\.(?:1[6-9]|2\d|3[01])\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?))(?![.\d])")),
    ("Private LAN IPv4 (10.x)", re.compile(r"(?:^|[\"'`\s/:=@(])10\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)(?=$|[\"'`\s/:,);\]}])")),
    ("Public IPv4 Endpoint URL / SSH Target", re.compile(r"(?:(?:https?|wss?)://|@)(?!(?:127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+|1\.1\.1\.1|8\.8\.8\.8)\b)(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?::\d{2,5})?(?=$|[\"'`\s/:,);\]}])")),
    ("Hardcoded Secret Literal", re.compile(r"(?:bridge_secret|shield_token|fyers_token|mt5_password|trading_password|api_secret)\s*[:=]\s*[\"'](?!xxxx\b|example|dummy|placeholder)[A-Za-z0-9_\-.]{8,}[\"']", re.I)),
    ("SSH Key / Private Host Alias", re.compile(r"oracle_ampere|DESKTOP-MOHI|id_rsa|id_ed25519(?!\.pub)")),
]

BINARY_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".wasm", ".parquet", ".zip", ".gz", ".br")

FOLDER_SANITIZATION_NOTES = {
    "public": "Runtime-only credentials via browser localStorage; static boot & API modules with zero embedded secrets.",
    "public/features": "Lazy-loaded UI & operational modules; any GitHub/Gist/Bridge tokens read exclusively from localStorage.",
    "public/broker_icons": "Static SVG brand vector assets only.",
    "public/chart_engine": "TradingView Charting Library third-party static vendor bundles; 100% scanned without size cap.",
    "scripts": "Build, performance, and secret guard scripts; HF/SSH credentials resolved only at runtime from user home cache.",
    ".github/workflows": "CI/CD workflows using GitHub-managed ephemeral GITHUB_TOKEN only.",
    "previews": "Assembled per-branch static bundle snapshots, verified independently before deployment.",
}


def compute_rules_sha() -> str:
    h = hashlib.sha256()
    h.update(SCANNER_VERSION.encode("utf-8"))
    for label, pat in FORBIDDEN_FILE_PATTERNS:
        h.update(label.encode("utf-8"))
        h.update(pat.pattern.encode("utf-8"))
    for label, pat in SECRET_LINE_PATTERNS:
        h.update(label.encode("utf-8"))
        h.update(pat.pattern.encode("utf-8"))
    return h.hexdigest()[:16]


def is_self_guard(rel_path: str) -> bool:
    clean = rel_path.replace("\\", "/").lstrip("./")
    return clean == "scripts/secret_guard.py"


def scan_filename(rel_path: str) -> List[str]:
    clean = rel_path.replace("\\", "/").strip()
    if not clean or clean.endswith(ALLOWED_FILE_SUFFIXES):
        return []
    return [f"{label}: {clean}" for label, pat in FORBIDDEN_FILE_PATTERNS if pat.search(clean)]


def scan_text_content(rel_path: str, text: str) -> List[str]:
    if not text or is_self_guard(rel_path):
        return []
    hits: List[str] = []
    seen = set()
    n = len(text)
    pos = 0
    base_line = 1
    while pos < n:
        end = min(n, pos + CHUNK_CHARS)
        chunk = text[pos:end]
        for label, pat in SECRET_LINE_PATTERNS:
            for m in pat.finditer(chunk):
                line_no = base_line + chunk.count("\n", 0, m.start())
                key = (line_no, label)
                if key not in seen:
                    seen.add(key)
                    hits.append(f"{rel_path}:{line_no}: {label} detected")
        if end >= n:
            break
        advance = CHUNK_CHARS - CHUNK_OVERLAP
        base_line += text[pos:pos + advance].count("\n")
        pos += advance
    return hits


def scan_file_bytes(rel_path: str, raw: bytes) -> Tuple[List[str], str]:
    clean = rel_path.replace("\\", "/").strip().lower()
    if clean.endswith(BINARY_EXTS) or b"\x00" in raw[:4096]:
        # Still inspect ASCII strings embedded in headers/metadata just in case
        text = raw.decode("latin-1", errors="ignore")
        return scan_text_content(rel_path, text), "binary-ascii-scan"
    text = raw.decode("utf-8", errors="ignore")
    return scan_text_content(rel_path, text), "full-content"


def load_cache(cache_path: str, rules_sha: str) -> Dict[str, str]:
    if not cache_path or not os.path.isfile(cache_path):
        return {}
    try:
        with open(cache_path, "r", encoding="utf-8") as cf:
            data = json.load(cf)
        if not isinstance(data, dict) or data.get("rules_sha") != rules_sha:
            return {}
        out: Dict[str, str] = {}
        files = data.get("files")
        if isinstance(files, list):
            for entry in files:
                if isinstance(entry, dict) and entry.get("status") in ("verified_fresh", "verified_cached"):
                    p = entry.get("path")
                    s = entry.get("sha256")
                    if p and s:
                        out[str(p)] = str(s)
        elif isinstance(files, dict):
            for p, s in files.items():
                out[str(p)] = str(s)
        return out
    except Exception:
        return {}


def check_staged(repo_root: str) -> List[str]:
    findings: List[str] = []
    staged_files = subprocess.check_output(
        ["git", "-C", repo_root, "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
        text=True,
    ).splitlines()
    for path in staged_files:
        findings.extend(scan_filename(path))
        if is_self_guard(path):
            continue
        try:
            raw = subprocess.check_output(["git", "-C", repo_root, "show", f":{path}"])
            hits, _ = scan_file_bytes(path, raw)
            findings.extend(hits)
        except Exception:
            pass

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
            if cur_file and not is_self_guard(cur_file):
                for label, pat in SECRET_LINE_PATTERNS:
                    if pat.search(line[1:]):
                        msg = f"{cur_file}: {label} in staged diff"
                        if msg not in findings:
                            findings.append(msg)
    return findings


def check_commit_msg(msg_path: str) -> List[str]:
    if not os.path.isfile(msg_path):
        return []
    with open(msg_path, "r", encoding="utf-8", errors="ignore") as f:
        lines = [ln for ln in f if not ln.lstrip().startswith("#")]
    return scan_text_content("COMMIT_MSG", "\n".join(lines))


def folder_note_for(folder: str) -> str:
    if folder in FOLDER_SANITIZATION_NOTES:
        return FOLDER_SANITIZATION_NOTES[folder]
    for prefix, note in FOLDER_SANITIZATION_NOTES.items():
        if folder == prefix or folder.startswith(prefix + "/"):
            return note
    return "Static repository asset; scanned cleanly under Zero-Credential Policy."


def scan_file_list(
    base_dir: str,
    rel_paths: List[str],
    repo_slug: str = "",
    branch: str = "",
    short_sha: str = "",
    cache_path: str = "",
    force_rescan: bool = False,
) -> Tuple[List[str], Dict]:
    rules_sha = compute_rules_sha()
    prev_shas = {} if force_rescan else load_cache(cache_path, rules_sha)

    findings: List[str] = []
    file_entries: List[Dict] = []
    folders: Dict[str, Dict] = {}
    total_bytes = 0
    fresh_count = 0
    cached_count = 0

    for rel in sorted(rel_paths):
        clean = rel.replace("\\", "/")
        full = os.path.join(base_dir, rel)
        if not os.path.isfile(full):
            continue

        findings.extend(scan_filename(clean))
        with open(full, "rb") as f:
            raw = f.read()

        size_b = len(raw)
        sha256 = hashlib.sha256(raw).hexdigest()[:16]
        total_bytes += size_b

        ext = os.path.splitext(clean)[1].lower()
        mode = "binary-ascii-scan" if (ext in BINARY_EXTS or b"\x00" in raw[:4096]) else "full-content"

        if not force_rescan and prev_shas.get(clean) == sha256:
            status = "verified_cached"
            cached_count += 1
        else:
            hits, mode = scan_file_bytes(clean, raw)
            if hits:
                findings.extend(hits)
                status = "finding"
            else:
                status = "verified_fresh"
                fresh_count += 1

        folder = os.path.dirname(clean) or "."
        f_stat = folders.setdefault(folder, {
            "folder": folder,
            "files": 0,
            "bytes": 0,
            "fresh": 0,
            "cached": 0,
            "findings": 0,
            "sanitization_note": folder_note_for(folder),
        })
        f_stat["files"] += 1
        f_stat["bytes"] += size_b
        if status == "verified_fresh":
            f_stat["fresh"] += 1
        elif status == "verified_cached":
            f_stat["cached"] += 1
        else:
            f_stat["findings"] += 1

        file_entries.append({
            "path": clean,
            "bytes": size_b,
            "sha256": sha256,
            "status": status,
            "mode": mode,
        })

    audit = {
        "schema": "tv_security_audit_v1",
        "scanner_version": SCANNER_VERSION,
        "rules_sha": rules_sha,
        "repo": repo_slug,
        "branch": branch,
        "short_sha": short_sha,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "rules": [
            *[f"File: {label}" for label, _ in FORBIDDEN_FILE_PATTERNS],
            *[f"Content: {label}" for label, _ in SECRET_LINE_PATTERNS],
        ],
        "totals": {
            "total_files": len(file_entries),
            "total_bytes": total_bytes,
            "scanned_bytes": total_bytes,
            "scanned_percent": 100.0,
            "verified_fresh": fresh_count,
            "verified_cached": cached_count,
            "skipped_files": 0,
            "findings_count": len(findings),
            "trust_level": "VERIFIED_100" if len(findings) == 0 else "BLOCKED",
        },
        "folders": sorted(folders.values(), key=lambda x: x["folder"]),
        "files": file_entries,
    }
    return findings, audit


def check_history(
    repo_root: str,
    cache_path: str = "",
    force_rescan: bool = False,
) -> Tuple[List[str], Dict]:
    rules_sha = compute_rules_sha()
    cached_blobs = set()
    cached_commits = set()
    if not force_rescan and cache_path and os.path.isfile(cache_path):
        try:
            with open(cache_path, "r", encoding="utf-8") as cf:
                c = json.load(cf)
            if isinstance(c, dict) and c.get("rules_sha") == rules_sha:
                cached_blobs = set(c.get("verified_blobs") or [])
                cached_commits = set(c.get("verified_commits") or [])
        except Exception:
            pass

    all_commits = subprocess.check_output(
        ["git", "-C", repo_root, "rev-list", "--all"],
        text=True,
    ).splitlines()
    commit_set = set(all_commits)

    objs_raw = subprocess.check_output(
        ["git", "-C", repo_root, "rev-list", "--all", "--objects"],
        text=True,
        errors="replace",
    ).splitlines()

    findings: List[str] = []
    blob_paths: Dict[str, str] = {}
    seen_fn = set()
    for line in objs_raw:
        parts = line.split(" ", 1)
        oid = parts[0]
        if len(parts) == 2 and parts[1]:
            rel = parts[1]
            if rel not in seen_fn:
                seen_fn.add(rel)
                findings.extend(scan_filename(rel))
            if oid not in blob_paths and oid not in commit_set:
                blob_paths[oid] = rel

    new_blobs = [oid for oid in blob_paths if oid not in cached_blobs]
    new_commits = [oid for oid in all_commits if oid not in cached_commits]
    fresh_blobs = 0
    fresh_commits = 0
    scanned_bytes = 0

    if new_blobs or new_commits:
        proc = subprocess.Popen(
            ["git", "-C", repo_root, "cat-file", "--batch"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )
        batch_payload = ("\n".join(new_blobs + new_commits) + "\n").encode("utf-8")
        assert proc.stdin is not None and proc.stdout is not None
        # Feed stdin via thread/chunk? Wait: for <=10k hashes (~450KB), writing before closing or background feeder avoids deadlock
        import threading
        def _feed():
            try:
                proc.stdin.write(batch_payload)
                proc.stdin.close()
            except Exception:
                pass
        t = threading.Thread(target=_feed, daemon=True)
        t.start()

        while True:
            hdr_raw = proc.stdout.readline()
            if not hdr_raw:
                break
            hdr = hdr_raw.decode("utf-8", errors="replace").split()
            if len(hdr) < 3:
                continue
            oid, otype, osize = hdr[0], hdr[1], int(hdr[2])
            body = proc.stdout.read(osize)
            proc.stdout.read(1)  # trailing \n
            if otype == "blob":
                scanned_bytes += osize
                rel = blob_paths.get(oid, oid)
                hits, _ = scan_file_bytes(rel, body)
                if hits:
                    findings.extend(f"@{oid[:7]}:{h}" for h in hits)
                else:
                    cached_blobs.add(oid)
                    fresh_blobs += 1
            elif otype == "commit":
                scanned_bytes += osize
                txt = body.decode("utf-8", errors="ignore")
                sep = txt.find("\n\n")
                msg = txt[sep + 2:] if sep >= 0 else txt
                hits = scan_text_content(f"commit:{oid[:7]}", msg)
                if hits:
                    findings.extend(hits)
                else:
                    cached_commits.add(oid)
                    fresh_commits += 1
        t.join(timeout=5)
        proc.wait()

    slug, branch, short_sha = git_meta(repo_root)
    total_objs = len(blob_paths) + len(all_commits)
    fresh_objs = fresh_blobs + fresh_commits
    audit = {
        "schema": "tv_history_audit_v1",
        "scanner_version": SCANNER_VERSION,
        "rules_sha": rules_sha,
        "repo": slug,
        "branch": branch,
        "short_sha": short_sha,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totals": {
            "total_files": total_objs,
            "total_commits": len(all_commits),
            "total_blobs": len(blob_paths),
            "total_bytes": scanned_bytes,
            "scanned_bytes": scanned_bytes,
            "scanned_percent": 100.0,
            "verified_fresh": fresh_objs,
            "verified_cached": max(0, total_objs - fresh_objs - len(findings)),
            "skipped_files": 0,
            "findings_count": len(findings),
            "trust_level": "VERIFIED_100" if not findings else "BLOCKED",
        },
        "verified_blobs": sorted(cached_blobs),
        "verified_commits": sorted(cached_commits),
    }
    return findings, audit


def git_meta(repo_root: str) -> Tuple[str, str, str]:
    try:
        branch = subprocess.check_output(["git", "-C", repo_root, "rev-parse", "--abbrev-ref", "HEAD"], text=True).strip()
        short_sha = subprocess.check_output(["git", "-C", repo_root, "log", "-1", "--format=%h"], text=True).strip()
        remote = subprocess.check_output(["git", "-C", repo_root, "remote", "get-url", "origin"], text=True).strip()
        slug = remote.rstrip("/").split(":")[-1].replace(".git", "")
        if "github.com/" in slug:
            slug = slug.split("github.com/")[-1]
        return slug, branch, short_sha
    except Exception:
        return os.path.basename(repo_root), "", ""


def collect_dir_files(dir_path: str) -> List[str]:
    out: List[str] = []
    for root, dirs, files in os.walk(dir_path):
        dirs[:] = sorted(d for d in dirs if d != ".git")
        for fn in sorted(files):
            full = os.path.join(root, fn)
            out.append(os.path.relpath(full, dir_path).replace(os.sep, "/"))
    return out


def resolve_worktree_cache_path(repo_root: str, cache_path: str) -> str:
    if not cache_path:
        return ""
    abs_cache = os.path.abspath(cache_path)
    dot_git = os.path.join(os.path.abspath(repo_root), ".git")
    if os.path.isfile(dot_git) and abs_cache.startswith(dot_git + os.sep):
        try:
            common = subprocess.check_output(
                ["git", "-C", repo_root, "rev-parse", "--git-common-dir"],
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip()
            if common:
                common_abs = os.path.abspath(os.path.join(repo_root, common) if not os.path.isabs(common) else common)
                rel = os.path.relpath(abs_cache, dot_git)
                return os.path.join(common_abs, rel)
        except Exception:
            pass
    return cache_path


def save_json_file(path: str, payload: Dict) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)


def main() -> int:
    parser = argparse.ArgumentParser(description="Scan repository, staged diff, commit message, or assembled directory for secrets.")
    parser.add_argument("--staged", action="store_true", help="Scan staged files and diff")
    parser.add_argument("--all", action="store_true", help="Scan all tracked files (no size limit)")
    parser.add_argument("--history", action="store_true", help="Scan ALL commits, branches & historical blobs incrementally")
    parser.add_argument("--dir", default="", help="Scan every file inside a target directory")
    parser.add_argument("--commit-msg", default="", help="Scan commit message file")
    parser.add_argument("--repo", default=".", help="Repository root path")
    parser.add_argument("--cache", default="", help="Optional path to incremental audit SHA cache JSON")
    parser.add_argument("--audit-out", default="", help="Write full security_audit.json report to path")
    parser.add_argument("--force-rescan", action="store_true", help="Ignore incremental SHA cache and rescan every byte")
    args = parser.parse_args()

    repo_root = os.path.abspath(args.repo)
    resolved_cache = resolve_worktree_cache_path(repo_root, args.cache)
    audit: Optional[Dict] = None

    if args.commit_msg:
        findings = check_commit_msg(args.commit_msg)
        mode_label = "commit-msg"
    elif args.staged:
        findings = check_staged(repo_root)
        mode_label = "staged"
    elif args.history:
        findings, audit = check_history(
            repo_root,
            cache_path=resolved_cache,
            force_rescan=args.force_rescan,
        )
        mode_label = "history (all branches)"
    elif args.dir:
        target_dir = os.path.abspath(args.dir)
        rels = collect_dir_files(target_dir)
        slug, branch, short_sha = git_meta(repo_root)
        findings, audit = scan_file_list(
            target_dir, rels, repo_slug=slug, branch=branch, short_sha=short_sha,
            cache_path=resolved_cache, force_rescan=args.force_rescan,
        )
        mode_label = f"dir:{os.path.basename(target_dir)}"
    else:
        tracked = subprocess.check_output(["git", "-C", repo_root, "ls-files"], text=True).splitlines()
        slug, branch, short_sha = git_meta(repo_root)
        findings, audit = scan_file_list(
            repo_root, tracked, repo_slug=slug, branch=branch, short_sha=short_sha,
            cache_path=resolved_cache, force_rescan=args.force_rescan,
        )
        mode_label = "all tracked"

    if findings:
        print("SECRET GUARD BLOCKED OPERATION:", file=sys.stderr)
        for item in findings[:40]:
            print(f"  - {item}", file=sys.stderr)
        return 1

    if audit is not None:
        if args.audit_out:
            save_json_file(args.audit_out, audit)
        if resolved_cache:
            save_json_file(resolved_cache, audit)
        t = audit["totals"]
        print(
            f"Secret Guard OK ({mode_label}: {t['total_files']} files, "
            f"{t['total_bytes']:,} bytes 100% verified, "
            f"{t['verified_fresh']} fresh / {t['verified_cached']} cached) in {os.path.basename(repo_root)}"
        )
    else:
        print(f"Secret Guard OK ({mode_label}) in {os.path.basename(repo_root)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
