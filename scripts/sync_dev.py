#!/usr/bin/env python3
"""
Safe worktree-isolated integrator for merging a feature branch into `dev`.

Automatic default:
  1. Verifies clean fast-forward or 3-way merge of `<branch>` -> `dev` inside a
     temporary worktree (or CI checkout).
  2. Runs `secret_guard.py`, `perf_guard.py`, `node --check`, `node --test`, and
     `tests/e2e/run.mjs --dry-run` before pushing `dev` to `origin` (GitHub + HF).

Manual fallback on conflict / check failure:
  - Immediately aborts cleanly (`git merge --abort`) so `dev` stays uncorrupted
    (unless `--manual-worktree <path>` is passed to keep the conflicted worktree
    ready for manual edits).
  - Emits exact conflicting file paths and 1-command conflict-resolution steps.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Dict, List, Optional


CONFLICT_PREFIXES = ("UU", "AA", "DD", "AU", "UA", "DU", "UD")


def is_valid_source_branch(branch: str) -> bool:
    b = (branch or "").strip()
    return bool(b) and b not in ("main", "dev", "HEAD", "source-main")


def extract_conflict_files(porcelain_out: str) -> List[str]:
    files: List[str] = []
    for raw in (porcelain_out or "").splitlines():
        if len(raw) >= 4 and raw[:2] in CONFLICT_PREFIXES:
            path = raw[3:].strip()
            if " -> " in path:
                path = path.split(" -> ", 1)[1].strip()
            if path:
                files.append(path)
    return sorted(set(files))


def build_manual_fallback_steps(
    branch: str,
    conflict_files: List[str],
    worktree_dir: str = "/tmp/resolve-dev",
) -> List[str]:
    safe_dir = re.sub(r"[^a-zA-Z0-9._/-]+", "-", worktree_dir or "/tmp/resolve-dev")
    files_arg = " ".join(conflict_files) if conflict_files else "<conflicting-files>"
    return [
        f"git worktree add {safe_dir} dev && cd {safe_dir}",
        f"git fetch origin && git merge --no-edit origin/{branch}",
        f"# Resolve conflict markers in: {files_arg}",
        f"git add {files_arg} && git commit --no-edit",
        "python3 scripts/secret_guard.py --all && python3 scripts/perf_guard.py --all && node --test tests/*.test.mjs",
        "GIT_TERMINAL_PROMPT=0 git push origin dev",
    ]


def _git(args: List[str], cwd: str, env: Optional[Dict[str, str]] = None, check: bool = True) -> subprocess.CompletedProcess:
    merged_env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", **(env or {})}
    for k in (
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_PREFIX",
    ):
        merged_env.pop(k, None)
    return subprocess.run(["git"] + args, cwd=cwd, env=merged_env, text=True, capture_output=True, check=check)


def resolve_source_branch(repo_root: str, requested: str = "") -> str:
    if requested.strip():
        return requested.strip()
    out = _git(["rev-parse", "--abbrev-ref", "HEAD"], cwd=repo_root).stdout.strip()
    return out


def run_verification(work_dir: str, include_history: bool = False) -> Optional[str]:
    steps: List[List[str]] = [
        [sys.executable, "scripts/secret_guard.py", "--all", "--repo", work_dir],
    ]
    if include_history:
        steps.append([sys.executable, "scripts/secret_guard.py", "--history", "--repo", work_dir])
    steps.append([sys.executable, "scripts/perf_guard.py", "--all", "--repo", work_dir])

    for cmd in steps:
        res = subprocess.run(cmd, cwd=work_dir, text=True, capture_output=True)
        if res.returncode != 0:
            return f"{' '.join(cmd)} failed:\n{res.stderr or res.stdout}"

    pub_dir = os.path.join(work_dir, "public")
    if os.path.isdir(pub_dir):
        for root, dirs, files in os.walk(pub_dir):
            dirs[:] = sorted(d for d in dirs if d != "chart_engine" and not d.startswith("."))
            for fn in sorted(files):
                if fn.endswith(".js"):
                    jf = os.path.join(root, fn)
                    res = subprocess.run(["node", "--check", jf], cwd=work_dir, text=True, capture_output=True)
                    if res.returncode != 0:
                        return f"node --check {jf} failed:\n{res.stderr or res.stdout}"

    tests_dir = os.path.join(work_dir, "tests")
    if os.path.isdir(tests_dir):
        unit_files = sorted(
            os.path.join("tests", fn) for fn in os.listdir(tests_dir) if fn.endswith(".test.mjs")
        )
        if unit_files:
            res = subprocess.run(["node", "--test", *unit_files], cwd=work_dir, text=True, capture_output=True)
            if res.returncode != 0:
                return f"node --test failed:\n{res.stderr or res.stdout}"
        e2e_run = os.path.join(tests_dir, "e2e", "run.mjs")
        if os.path.isfile(e2e_run):
            res = subprocess.run(["node", e2e_run, "--dry-run"], cwd=work_dir, text=True, capture_output=True)
            if res.returncode != 0:
                return f"node tests/e2e/run.mjs --dry-run failed:\n{res.stderr or res.stdout}"
    return None


def _write_summary(report: Dict) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not summary_path:
        return
    status = report.get("status", "UNKNOWN")
    branch = report.get("branch", "")
    lines = [f"### Dev Integration: `{branch}` -> `dev` (`{status}`)"]
    if report.get("conflict_files"):
        lines.append("**Conflicting files (`git merge --abort` executed safely):**")
        for f in report["conflict_files"]:
            lines.append(f"- `{f}`")
    if report.get("manual_fallback"):
        lines.append("\n**Manual Fallback Commands:**\n```bash")
        lines.extend(report["manual_fallback"])
        lines.append("```")
    if report.get("error"):
        lines.append(f"\n```\n{report['error'][:1500]}\n```")
    with open(summary_path, "a", encoding="utf-8") as sf:
        sf.write("\n".join(lines) + "\n")


def integrate_worktree(
    work_dir: str,
    branch: str,
    remote: str = "origin",
    source_ref: Optional[str] = None,
    push: bool = True,
    manual_worktree: str = "",
    skip_verify: bool = False,
    include_history: bool = False,
) -> Dict:
    src = source_ref or f"{remote}/{branch}"
    is_anc = _git(["merge-base", "--is-ancestor", src, "HEAD"], cwd=work_dir, check=False)
    if is_anc.returncode == 0:
        return {"status": "UP_TO_DATE", "branch": branch, "exit_code": 0}

    merge = _git(["merge", "--no-edit", "--no-ff", src], cwd=work_dir, check=False)
    if merge.returncode != 0:
        porcelain = _git(["status", "--porcelain"], cwd=work_dir, check=False).stdout
        conflicts = extract_conflict_files(porcelain)
        steps = build_manual_fallback_steps(branch, conflicts, manual_worktree or "/tmp/resolve-dev")
        if not manual_worktree:
            _git(["merge", "--abort"], cwd=work_dir, check=False)
        return {
            "status": "CONFLICT",
            "branch": branch,
            "conflict_files": conflicts,
            "manual_fallback": steps,
            "kept_worktree": manual_worktree or "",
            "error": (merge.stderr or merge.stdout or "Merge conflict").strip(),
            "exit_code": 3,
        }

    if not skip_verify:
        err = run_verification(work_dir, include_history=include_history)
        if err:
            return {"status": "VERIFY_FAILED", "branch": branch, "error": err, "exit_code": 4}

    if push:
        push_env = {"TV_IN_SYNC_DEV": "1"}
        if os.environ.get("TV_SKIP_HF_SYNC"):
            push_env["TV_SKIP_HF_SYNC"] = os.environ["TV_SKIP_HF_SYNC"]
        p = _git(["push", remote, "HEAD:refs/heads/dev"], cwd=work_dir, env=push_env, check=False)
        if p.returncode != 0:
            return {
                "status": "PUSH_FAILED",
                "branch": branch,
                "error": (p.stderr or p.stdout or "git push failed").strip(),
                "exit_code": 5,
            }

    sha = _git(["rev-parse", "--short", "HEAD"], cwd=work_dir, check=False).stdout.strip()
    return {"status": "SYNCED", "branch": branch, "dev_sha": sha, "exit_code": 0}


def main() -> int:
    ap = argparse.ArgumentParser(description="Merge a feature branch cleanly into `dev` inside an isolated worktree.")
    ap.add_argument("--repo", default=".", help="Git repository root")
    ap.add_argument("--branch", default="", help="Source branch to merge into dev (defaults to current HEAD branch)")
    ap.add_argument("--remote", default="origin", help="Git remote name")
    ap.add_argument("--ci", action="store_true", help="Run inside CI checkout directly on checked-out dev branch")
    ap.add_argument("--no-push", action="store_true", help="Merge & verify locally without pushing dev")
    ap.add_argument("--skip-verify", action="store_true", help="Skip verification suite (for fast synthetic repo tests)")
    ap.add_argument("--manual-worktree", default="", help="If a conflict occurs, keep the conflicted worktree at this path")
    ap.add_argument("--json", action="store_true", help="Emit JSON result")
    args = ap.parse_args()

    repo_root = os.path.abspath(args.repo)
    branch = resolve_source_branch(repo_root, args.branch)
    if not is_valid_source_branch(branch):
        msg = f"Refusing to sync '{branch}' -> dev (run from or pass a feat/* branch)."
        if args.json:
            print(json.dumps({"status": "INVALID_BRANCH", "branch": branch, "error": msg}))
        else:
            print(msg, file=sys.stderr)
        return 2

    if args.ci:
        _git(["fetch", "--no-tags", args.remote, "dev", branch], cwd=repo_root)
        _git(["checkout", "-B", "dev", f"{args.remote}/dev"], cwd=repo_root)
        report = integrate_worktree(
            repo_root,
            branch=branch,
            remote=args.remote,
            source_ref=f"{args.remote}/{branch}",
            push=not args.no_push,
            skip_verify=args.skip_verify,
            include_history=True,
        )
    else:
        _git(["fetch", "--no-tags", args.remote, "dev", branch], cwd=repo_root, check=False)
        dev_ref = f"{args.remote}/dev"
        chk = _git(["rev-parse", "--verify", dev_ref], cwd=repo_root, check=False)
        if chk.returncode != 0:
            dev_ref = "dev"
        src_ref = f"{args.remote}/{branch}"
        if _git(["rev-parse", "--verify", src_ref], cwd=repo_root, check=False).returncode != 0:
            src_ref = branch

        wt_dir = os.path.abspath(args.manual_worktree) if args.manual_worktree else tempfile.mkdtemp(prefix="tv-sync-dev-")
        cleanup_wt = not bool(args.manual_worktree)
        try:
            if args.manual_worktree and os.path.exists(wt_dir):
                shutil.rmtree(wt_dir, ignore_errors=True)
            _git(["worktree", "add", "--detach", wt_dir, dev_ref], cwd=repo_root)
            report = integrate_worktree(
                wt_dir,
                branch=branch,
                remote=args.remote,
                source_ref=src_ref,
                push=not args.no_push,
                manual_worktree=wt_dir if args.manual_worktree else "",
                skip_verify=args.skip_verify,
            )
            if report.get("status") == "CONFLICT" and args.manual_worktree:
                cleanup_wt = False
        finally:
            if cleanup_wt:
                _git(["worktree", "remove", "--force", wt_dir], cwd=repo_root, check=False)
                _git(["worktree", "prune"], cwd=repo_root, check=False)
                shutil.rmtree(wt_dir, ignore_errors=True)

    _write_summary(report)
    if args.json:
        print(json.dumps(report))
    else:
        st = report.get("status")
        if st in ("UP_TO_DATE", "SYNCED"):
            print(f"[sync-dev] {branch} -> dev: {st} {report.get('dev_sha', '')}".strip())
        else:
            print(f"[sync-dev] {branch} -> dev FAILED ({st}): {report.get('error', '')}", file=sys.stderr)
            for line in report.get("manual_fallback", []):
                print(f"  {line}", file=sys.stderr)
    return int(report.get("exit_code", 1))


if __name__ == "__main__":
    sys.exit(main())
