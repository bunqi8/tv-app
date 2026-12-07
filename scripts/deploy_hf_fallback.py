#!/usr/bin/env python3
"""
Direct Hugging Face Static Space Deploy Fallback for bunqi8/tv-app.
Runs pre-deploy security/perf/syntax guards with incremental SHA caching,
assembles clean committed trees ONLY (never untracked working-tree files),
stamps repo_security_audit.json + security_audit.json, re-scans 100% of the
assembled output directory, and force-pushes to HF Space.
"""

import argparse
import glob
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
CACHE_FILE = os.path.join(REPO_ROOT, ".git", "tv_security_cache.json")
DIR_CACHE_FILE = os.path.join(REPO_ROOT, ".git", "tv_hf_dir_cache.json")
HISTORY_CACHE_FILE = os.path.join(REPO_ROOT, ".git", "tv_security_history_cache.json")
sys.path.insert(0, SCRIPT_DIR)
from generate_asset_manifest import generate_asset_manifest


def git_out(args, cwd=REPO_ROOT):
    return subprocess.check_output(["git"] + args, cwd=cwd).decode("utf-8", errors="replace").strip()


def run_pre_deploy_guards(repo_audit_out):
    subprocess.check_call(
        [
            sys.executable,
            os.path.join(SCRIPT_DIR, "secret_guard.py"),
            "--all",
            "--repo",
            REPO_ROOT,
            "--cache",
            CACHE_FILE,
            "--audit-out",
            repo_audit_out,
        ],
        cwd=REPO_ROOT,
    )
    subprocess.check_call(
        [
            sys.executable,
            os.path.join(SCRIPT_DIR, "secret_guard.py"),
            "--history",
            "--repo",
            REPO_ROOT,
            "--cache",
            HISTORY_CACHE_FILE,
        ],
        cwd=REPO_ROOT,
    )
    subprocess.check_call([sys.executable, os.path.join(SCRIPT_DIR, "perf_guard.py"), "--all"], cwd=REPO_ROOT)
    js_files = sorted(glob.glob(os.path.join(REPO_ROOT, "public", "*.js")) + glob.glob(os.path.join(REPO_ROOT, "public", "features", "*.js")))
    for jf in js_files:
        subprocess.check_call(["node", "--check", jf], cwd=REPO_ROOT)


def stamp_build_info(repo_dir, out_public, branch_name, repo_slug="bunqi8/tv-app"):
    meta = git_out(["log", "-1", "--format=%H%n%h%n%cI%n%an%n%s"], cwd=repo_dir).splitlines()
    payload = {
        "repo": repo_slug,
        "branch": branch_name,
        "sha": meta[0] if len(meta) > 0 else "",
        "short_sha": meta[1] if len(meta) > 1 else "",
        "committed_at": meta[2] if len(meta) > 2 else "",
        "author": meta[3] if len(meta) > 3 else "",
        "message": meta[4] if len(meta) > 4 else "",
        "deployed_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "run_number": "hf-direct",
        "run_id": "",
    }
    with open(os.path.join(out_public, "build_info.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
    generate_asset_manifest(out_public, build_info=payload)
    return payload


def copy_clean_git_ref_public(git_ref, dest_dir, branch_name, repo_slug="bunqi8/tv-app"):
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.check_call(["git", "worktree", "add", "--detach", tmp, git_ref], cwd=REPO_ROOT)
        try:
            shutil.copytree(
                os.path.join(tmp, "public"),
                dest_dir,
                dirs_exist_ok=True,
                ignore=shutil.ignore_patterns(".DS_Store", "Thumbs.db"),
            )
            return stamp_build_info(tmp, dest_dir, branch_name, repo_slug)
        finally:
            subprocess.call(["git", "worktree", "remove", "--force", tmp], cwd=REPO_ROOT)


def assemble_site(site_dir, repo_audit_path, repo_slug="bunqi8/tv-app"):
    cur_branch = git_out(["rev-parse", "--abbrev-ref", "HEAD"])
    main_ref = "HEAD" if cur_branch == "main" else "origin/main"
    root_info = copy_clean_git_ref_public(main_ref, site_dir, "main", repo_slug)

    previews_root = os.path.join(site_dir, "previews")
    os.makedirs(previews_root, exist_ok=True)
    refs_raw = git_out(["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/feat/*"])
    branches = [r[len("origin/"):] for r in refs_raw.splitlines() if r.startswith("origin/")]
    if cur_branch not in ("main", "HEAD") and cur_branch not in branches:
        branches.append(cur_branch)

    previews_manifest = []
    for br in branches:
        slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", br).strip("-")
        dst = os.path.join(previews_root, slug)
        git_ref = "HEAD" if br == cur_branch else f"origin/{br}"
        info = copy_clean_git_ref_public(git_ref, dst, br, repo_slug)
        previews_manifest.append({
            "branch": br,
            "slug": slug,
            "short_sha": info.get("short_sha", ""),
            "committed_at": info.get("committed_at", ""),
        })

    with open(os.path.join(site_dir, "previews.json"), "w", encoding="utf-8") as mf:
        json.dump(previews_manifest, mf, indent=2)

    shutil.copy2(repo_audit_path, os.path.join(site_dir, "repo_security_audit.json"))

    with open(os.path.join(site_dir, ".nojekyll"), "w", encoding="utf-8") as nf:
        nf.write("")
    with open(os.path.join(site_dir, "README.md"), "w", encoding="utf-8") as rf:
        rf.write("---\ntitle: TV App Bundle\nsdk: static\napp_file: index.html\npinned: false\n---\n\nStatic JS bundle mirror for `tv-app`.\n")
    rows = "".join(
        f"<li><code>{p['branch']}</code>: <b>{p['short_sha']}</b> — <a href='https://huggingface.co/spaces/bunqi8/tv-app/tree/{p['branch']}'>source</a></li>"
        for p in previews_manifest
    )
    with open(os.path.join(site_dir, "index.html"), "w", encoding="utf-8") as hf:
        hf.write(
            "<!doctype html><meta charset='utf-8'><title>tv-app mirror</title>"
            "<body style='font-family:system-ui;padding:24px'>"
            f"<h3>tv-app HF Static Mirror</h3><p>main: <b>{root_info.get('short_sha','')}</b> (<a href='https://huggingface.co/spaces/bunqi8/tv-app/tree/source-main'>source-main ↗</a>)</p>"
            f"<ul>{rows}</ul></body>"
        )

    subprocess.check_call(
        [
            sys.executable,
            os.path.join(SCRIPT_DIR, "secret_guard.py"),
            "--dir",
            site_dir,
            "--repo",
            REPO_ROOT,
            "--cache",
            DIR_CACHE_FILE,
            "--audit-out",
            os.path.join(site_dir, "security_audit.json"),
        ],
        cwd=REPO_ROOT,
    )
    subprocess.check_call(
        [sys.executable, os.path.join(SCRIPT_DIR, "secret_guard.py"), "--dir", site_dir, "--repo", REPO_ROOT],
        cwd=REPO_ROOT,
    )
    return root_info, previews_manifest


def sync_source_branches_to_hf(remote_url, env):
    # Replicate 100% of local/origin source branches + full commit history to HF Space:
    # 'main' -> 'source-main' (so live static CDN on 'main' never breaks), and every non-main
    # branch replicates under its exact Git branch name, pruning deleted branches cleanly.
    branch_refs = {}
    for line in git_out(["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"]).splitlines():
        if line == "refs/remotes/origin/HEAD":
            continue
        br = line[len("refs/remotes/origin/"):]
        if br:
            branch_refs[br] = line
    for line in git_out(["for-each-ref", "--format=%(refname)", "refs/heads/"]).splitlines():
        br = line[len("refs/heads/"):]
        if br:
            branch_refs[br] = line

    refspecs = []
    keep_hf_branches = {"main"}
    for br, src_ref in sorted(branch_refs.items()):
        dst_br = "source-main" if br == "main" else br
        keep_hf_branches.add(dst_br)
        refspecs.append(f"+{src_ref}:refs/heads/{dst_br}")

    ls_out = subprocess.check_output(
        ["git", "ls-remote", "--heads", remote_url],
        cwd=REPO_ROOT,
        env=env,
        text=True,
        errors="replace",
    ).splitlines()
    for ln in ls_out:
        parts = ln.split()
        if len(parts) == 2 and parts[1].startswith("refs/heads/"):
            hf_br = parts[1][len("refs/heads/"):]
            if hf_br not in keep_hf_branches:
                refspecs.append(f":{parts[1]}")

    if refspecs:
        subprocess.check_call(["git", "push", "--force", remote_url, *refspecs], cwd=REPO_ROOT, env=env)


def push_to_hf_space(site_dir, space_id="bunqi8/tv-app", token_path="~/.cache/huggingface/token"):
    tok_file = os.path.expanduser(token_path)
    if not os.path.isfile(tok_file):
        raise FileNotFoundError(f"HF token file not found: {tok_file}")
    user = space_id.split("/")[0]
    remote_url = f"https://huggingface.co/spaces/{space_id}"

    with tempfile.TemporaryDirectory() as helper_dir:
        askpass = os.path.join(helper_dir, "askpass.sh")
        with open(askpass, "w", encoding="utf-8") as af:
            af.write(
                "#!/bin/sh\n"
                "case \"$1\" in\n"
                f"  *Username*) printf '%s' '{user}' ;;\n"
                f"  *) cat '{tok_file}' | tr -d '\\r\\n' ;;\n"
                "esac\n"
            )
        os.chmod(askpass, stat.S_IRWXU)

        env = os.environ.copy()
        env["GIT_ASKPASS"] = askpass
        env["GIT_TERMINAL_PROMPT"] = "0"

        subprocess.check_call(["git", "init", "-b", "main"], cwd=site_dir)
        subprocess.check_call(["git", "config", "user.name", user], cwd=site_dir)
        subprocess.check_call(["git", "config", "user.email", f"{user}@users.noreply.huggingface.co"], cwd=site_dir)
        subprocess.check_call(["git", "add", "-A"], cwd=site_dir)
        subprocess.check_call(["git", "commit", "-m", "deploy: sync sanitized tv-app static bundle"], cwd=site_dir)
        subprocess.check_call(["git", "push", "--force", remote_url, "HEAD:refs/heads/main"], cwd=site_dir, env=env)
        sync_source_branches_to_hf(remote_url, env)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--space", default="bunqi8/tv-app", help="Target HF Space (<owner>/<name>)")
    ap.add_argument("--token-file", default="~/.cache/huggingface/token", help="Path to HF token file")
    args = ap.parse_args()

    with tempfile.TemporaryDirectory() as work_tmp:
        repo_audit = os.path.join(work_tmp, "repo_security_audit.json")
        site_dir = os.path.join(work_tmp, "site")
        os.makedirs(site_dir, exist_ok=True)
        run_pre_deploy_guards(repo_audit)
        root_info, previews = assemble_site(site_dir, repo_audit)
        push_to_hf_space(site_dir, space_id=args.space, token_path=args.token_file)
        print("HF_DEPLOY_OK", json.dumps({"space": args.space, "main": root_info.get("short_sha"), "previews": previews}))


if __name__ == "__main__":
    main()
