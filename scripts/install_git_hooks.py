#!/usr/bin/env python3
"""
Configure local repo git hooks (worktree-safe pre-push) and `.env`-backed
cross-machine credential helper on any newly cloned/mounted machine.
"""

import os
import shutil
import stat
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PRE_PUSH_CONTENT = """#!/bin/sh
set -e
remote="$1"
url="$2"

has_ref=0
while read local_ref local_sha remote_ref remote_sha; do
  if [ -n "$remote_ref" ]; then
    has_ref=1
  fi
done

echo "[pre-push] Verifying secret_guard (--all & --history), perf_guard, and JS syntax..."
COMMON_GIT_DIR="$(git rev-parse --git-common-dir 2>/dev/null || echo .git)"
python3 scripts/secret_guard.py --all --repo . --cache "$COMMON_GIT_DIR/tv_security_cache.json"
python3 scripts/secret_guard.py --history --repo . --cache "$COMMON_GIT_DIR/tv_security_history_cache.json"
python3 scripts/perf_guard.py --all --repo .
find public -path 'public/chart_engine' -prune -o -type f -name '*.js' -print | sort | while IFS= read -r f; do
  node --check "$f" >/dev/null
done
if ls tests/*.test.mjs >/dev/null 2>&1; then
  node --test tests/*.test.mjs
fi

if [ "$has_ref" = "1" ] && [ "${TV_SKIP_HF_SYNC:-0}" != "1" ]; then
  case "$url" in
    *huggingface.co*) ;;
    *)
      echo "[pre-push] Replicating all branches, full source & static CDN to Hugging Face Space..."
      python3 scripts/deploy_hf_fallback.py
      ;;
  esac
fi
"""


def main() -> int:
    common_dir = subprocess.check_output(
        ["git", "-C", REPO_ROOT, "rev-parse", "--git-common-dir"], text=True
    ).strip()
    common_abs = os.path.abspath(os.path.join(REPO_ROOT, common_dir) if not os.path.isabs(common_dir) else common_dir)

    hooks_dir = os.path.join(common_abs, "hooks")
    os.makedirs(hooks_dir, exist_ok=True)
    pre_push_path = os.path.join(hooks_dir, "pre-push")
    with open(pre_push_path, "w", encoding="utf-8") as f:
        f.write(PRE_PUSH_CONTENT)
    os.chmod(pre_push_path, stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)

    # Keep a fallback copy inside `.git/` so credential lookup works even when checking out older branches
    src_helper = os.path.join(REPO_ROOT, "scripts", "git_credential_env.py")
    git_helper = os.path.join(common_abs, "tv_git_credential.py")
    if os.path.isfile(src_helper):
        shutil.copyfile(src_helper, git_helper)
        os.chmod(git_helper, stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP)

    helper_cmd = (
        '!f() { '
        'd="$(git rev-parse --git-common-dir 2>/dev/null || echo .git)"; '
        'if [ -f scripts/git_credential_env.py ]; then python3 scripts/git_credential_env.py "$@"; '
        'elif [ -f "$d/tv_git_credential.py" ]; then python3 "$d/tv_git_credential.py" "$@"; '
        'fi; }; f'
    )
    subprocess.check_call(["git", "-C", REPO_ROOT, "config", "--local", "credential.helper", helper_cmd])
    subprocess.check_call(["git", "-C", REPO_ROOT, "config", "--local", "alias.sync-dev", "!python3 scripts/sync_dev.py"])
    subprocess.check_call(["git", "-C", REPO_ROOT, "config", "--local", "rerere.enabled", "true"])
    print("Configured worktree-safe pre-push hook, git sync-dev alias, and .env credential helper cleanly in", common_abs)
    return 0


if __name__ == "__main__":
    sys.exit(main())
