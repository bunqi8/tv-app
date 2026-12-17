#!/usr/bin/env python3
"""
Chart-First Performance & Boot-Path Guard for Git hooks and GitHub Actions CI.

Enforces:
1. No unapproved new <script> tags in public/index.html <head>.
2. Per-file (<=15 KB) and total <head> JS (<=60 KB) growth budgets over perf_baseline.json.
3. No blocking anti-patterns (sync XHR, document.write, while(true) loops, or pre-chart fetch inside bootWhenReady)
   in critical boot files.

Usage:
  python3 scripts/perf_guard.py --staged --repo .
  python3 scripts/perf_guard.py --all --repo .
"""

import argparse
import json
import os
import re
import subprocess
import sys
from typing import Dict, Iterable, List, Tuple


ANTI_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("Synchronous XMLHttpRequest (.open(..., false))", re.compile(r"\.open\s*\([^)]*,\s*false\s*\)")),
    ("Blocking document.write()", re.compile(r"\bdocument\.write(?:ln)?\s*\(")),
    ("Infinite while(true) loop", re.compile(r"\bwhile\s*\(\s*true\s*\)")),
]


def load_baseline(repo_root: str) -> Dict:
    path = os.path.join(repo_root, "scripts", "perf_baseline.json")
    if not os.path.isfile(path):
        raise FileNotFoundError(f"Missing baseline manifest: {path}")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def check_head_scripts_and_budgets(repo_root: str, baseline: Dict) -> List[str]:
    findings: List[str] = []
    index_path = os.path.join(repo_root, "public", "index.html")
    loader_path = os.path.join(repo_root, "public", "app_loader.js")
    if os.path.isfile(index_path):
        with open(index_path, "r", encoding="utf-8", errors="ignore") as f:
            html = f.read()
        head_html = html.split("</head>")[0] if "</head>" in html else html
        found_scripts = [
            s.split("?")[0].lstrip("/")
            for s in re.findall(r'<script[^>]+src=["\']([^"\']+)["\']', head_html)
        ]
        source_label = "public/index.html"
    elif os.path.isfile(loader_path):
        with open(loader_path, "r", encoding="utf-8", errors="ignore") as f:
            loader_js = f.read()
        found_scripts = [
            s.split("?")[0].lstrip("/")
            for s in re.findall(r"src:\s*['\"]([^'\"]+)['\"]", loader_js)
        ]
        source_label = "public/app_loader.js"
    else:
        return ["Missing public/index.html and public/app_loader.js"]

    allowed_scripts = set(baseline.get("head_scripts", []))
    for script in found_scripts:
        if script not in allowed_scripts:
            findings.append(
                f"{source_label} adds unapproved <head> script '{script}'. "
                f"Load new features after chart ready via window.TVOnChartReady(() => window.TVLazyLoadFeature('features/...'))."
            )

    max_file_growth = float(baseline.get("max_file_growth_kb", 15.0))
    max_total_growth = float(baseline.get("max_total_head_growth_kb", 60.0))
    base_files: Dict[str, float] = baseline.get("file_kb", {})

    current_total_kb = 0.0
    for rel, base_kb in base_files.items():
        full = os.path.join(repo_root, rel)
        if not os.path.isfile(full):
            continue
        cur_kb = os.path.getsize(full) / 1024.0
        current_total_kb += cur_kb
        delta = cur_kb - float(base_kb)
        if delta > max_file_growth:
            findings.append(
                f"{rel} grew by +{delta:.1f} KB (current {cur_kb:.1f} KB vs baseline {base_kb:.1f} KB; cap +{max_file_growth:.1f} KB). "
                f"Move feature logic >15 KB into public/features/ and lazy-load after tv:chartReady."
            )

    base_total_kb = float(baseline.get("total_local_head_kb", current_total_kb))
    total_delta = current_total_kb - base_total_kb
    if total_delta > max_total_growth:
        findings.append(
            f"Total <head> JS grew by +{total_delta:.1f} KB (current {current_total_kb:.1f} KB vs baseline {base_total_kb:.1f} KB; cap +{max_total_growth:.1f} KB)."
        )

    return findings


def scan_lines(rel_path: str, lines: Iterable[str]) -> List[str]:
    hits: List[str] = []
    for idx, raw in enumerate(lines, 1):
        stripped = raw.strip()
        if stripped.startswith("//") or stripped.startswith("*"):
            continue
        for label, pat in ANTI_PATTERNS:
            if pat.search(raw):
                hits.append(f"{rel_path}:{idx}: {label}")
    return hits


def check_boot_when_ready(repo_root: str) -> List[str]:
    findings: List[str] = []
    main_path = os.path.join(repo_root, "public", "main.js")
    if not os.path.isfile(main_path):
        return findings
    with open(main_path, "r", encoding="utf-8", errors="ignore") as f:
        text = f.read()
    m = re.search(r"const\s+bootWhenReady\s*=\s*async\s*\(\)\s*=>\s*\{([\s\S]*?)bootWidget\(\);", text)
    if m:
        body = m.group(1)
        if re.search(r"\bawait\s+fetch\s*\(", body):
            findings.append("public/main.js: pre-chart bootWhenReady() contains blocking 'await fetch(...)'.")
    return findings


def check_critical_files(repo_root: str, baseline: Dict, staged_only: bool) -> List[str]:
    findings: List[str] = []
    critical_set = set(baseline.get("critical_boot_files", []))

    if staged_only:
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
                if cur_file in critical_set:
                    findings.extend(scan_lines(cur_file, [line[1:]]))
    else:
        for rel in sorted(critical_set):
            full = os.path.join(repo_root, rel)
            if not os.path.isfile(full):
                continue
            with open(full, "r", encoding="utf-8", errors="ignore") as f:
                findings.extend(scan_lines(rel, f))

    findings.extend(check_boot_when_ready(repo_root))
    return findings


def check_module_sizes(repo_root: str, baseline: Dict, staged_only: bool = False) -> List[str]:
    findings: List[str] = []
    max_new = int(baseline.get("max_new_module_lines", 800))
    max_test = int(baseline.get("max_new_test_lines", max_new))
    if max_new <= 0 and max_test <= 0:
        return findings
    legacy_caps: Dict[str, int] = {
        str(k): int(v) for k, v in (baseline.get("legacy_monolith_line_caps") or {}).items()
    }
    candidates = set()
    test_exts = (".js", ".mjs", ".py")
    try:
        out = subprocess.check_output(["git", "-C", repo_root, "ls-files", "--", "public", "tests"], text=True)
        for line in out.splitlines():
            if (line.startswith("public/") and line.endswith(".js")) or (line.startswith("tests/") and line.endswith(test_exts)):
                candidates.add(line)
    except Exception:
        pass
    if staged_only:
        try:
            sout = subprocess.check_output(
                ["git", "-C", repo_root, "diff", "--cached", "--name-only", "--diff-filter=AM", "--", "public", "tests"],
                text=True,
            )
            for line in sout.splitlines():
                if (line.startswith("public/") and line.endswith(".js")) or (line.startswith("tests/") and line.endswith(test_exts)):
                    candidates.add(line)
        except Exception:
            pass

    for rel in sorted(candidates):
        if rel.startswith("public/chart_engine/"):
            continue
        full = os.path.join(repo_root, rel)
        if not os.path.isfile(full):
            continue
        try:
            with open(full, "r", encoding="utf-8", errors="ignore") as f:
                lines = sum(1 for _ in f)
        except Exception:
            continue
        is_test = rel.startswith("tests/")
        default_cap = max_test if is_test else max_new
        if default_cap <= 0:
            continue
        cap = legacy_caps.get(rel, default_cap)
        if lines > cap:
            if rel in legacy_caps:
                findings.append(
                    f"{rel} grew to {lines} lines (legacy monolith cap {cap}). "
                    f"Extract new code (>= 60 lines) into public/features/<domain>/*.js instead of expanding monoliths."
                )
            elif is_test:
                findings.append(
                    f"{rel} is {lines} lines (hard ceiling {default_cap} lines, target <= 400). "
                    f"Split into modular tests under tests/e2e/specs/ or tests/*.test.mjs."
                )
            else:
                findings.append(
                    f"{rel} is {lines} lines (hard ceiling {default_cap} lines, target <= 400). "
                    f"Split into focused modules under public/features/<domain>/."
                )
    return findings


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify chart-first boot budgets and non-blocking guards.")
    parser.add_argument("--staged", action="store_true", help="Inspect staged diff + working-tree <head> budget")
    parser.add_argument("--all", action="store_true", help="Inspect all critical files + <head> budgets")
    parser.add_argument("--repo", default=".", help="Repository root path")
    args = parser.parse_args()

    repo_root = os.path.abspath(args.repo)
    baseline = load_baseline(repo_root)

    findings = []
    findings.extend(check_head_scripts_and_budgets(repo_root, baseline))
    findings.extend(check_critical_files(repo_root, baseline, staged_only=args.staged))
    findings.extend(check_module_sizes(repo_root, baseline, staged_only=args.staged))

    if findings:
        print("PERF GUARD BLOCKED OPERATION:", file=sys.stderr)
        for item in findings[:30]:
            print(f"  - {item}", file=sys.stderr)
        return 1

    mode = "staged" if args.staged else "all"
    print(f"Perf Guard OK ({mode}) in {os.path.basename(repo_root)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
