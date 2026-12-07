#!/usr/bin/env python3
"""
Generate per-file SHA-256 asset_manifest.json for static JS files in a deployed tv-app directory.

Used by GitHub Actions deploy.yml (root + every feat/* preview) and local verification tests
so app_loader.js can cache unchanged scripts indefinitely in IndexedDB by content SHA.
"""

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from typing import Dict, Optional


def generate_asset_manifest(out_dir: str, build_info: Optional[Dict] = None) -> Dict:
    out_abs = os.path.abspath(out_dir)
    if not os.path.isdir(out_abs):
        raise FileNotFoundError(f"Output directory not found: {out_abs}")

    info = dict(build_info or {})
    if not info:
        bi_path = os.path.join(out_abs, "build_info.json")
        if os.path.isfile(bi_path):
            try:
                with open(bi_path, "r", encoding="utf-8") as bf:
                    loaded = json.load(bf)
                    if isinstance(loaded, dict):
                        info = loaded
            except Exception:
                pass

    files: Dict[str, str] = {}
    sizes: Dict[str, int] = {}

    for root, dirs, filenames in os.walk(out_abs):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for fname in sorted(filenames):
            if not fname.endswith(".js"):
                continue
            full_path = os.path.join(root, fname)
            rel_path = os.path.relpath(full_path, out_abs).replace(os.sep, "/")
            with open(full_path, "rb") as jf:
                raw = jf.read()
            files[rel_path] = hashlib.sha256(raw).hexdigest()[:16]
            sizes[rel_path] = len(raw)

    manifest = {
        "schema": "tv_asset_manifest_v1",
        "sha": str(info.get("sha") or ""),
        "short_sha": str(info.get("short_sha") or ""),
        "branch": str(info.get("branch") or ""),
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "files": files,
        "sizes": sizes,
    }

    manifest_path = os.path.join(out_abs, "asset_manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as mf:
        json.dump(manifest, mf, indent=2)
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate per-file SHA-256 asset_manifest.json for tv-app.")
    parser.add_argument("--dir", default="public", help="Target directory containing JS files")
    parser.add_argument("--sha", default="", help="Optional commit SHA override")
    parser.add_argument("--short-sha", default="", help="Optional short commit SHA override")
    parser.add_argument("--branch", default="", help="Optional branch name override")
    args = parser.parse_args()

    info = {}
    if args.sha:
        info["sha"] = args.sha
    if args.short_sha:
        info["short_sha"] = args.short_sha
    if args.branch:
        info["branch"] = args.branch

    manifest = generate_asset_manifest(args.dir, build_info=info or None)
    print(f"Generated asset_manifest.json ({len(manifest['files'])} JS files) in {args.dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
