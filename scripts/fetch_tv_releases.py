#!/usr/bin/env python3
"""
Fetches TradingView Charting Library official release notes Markdown and
generates a compact JSON summary (public/tv_release_info.json) for the
Deploy & Commit Status UI modal.

Run manually or automatically in GitHub Actions (on deploy + daily cron) so the
browser never runs into CORS limits on tradingview.com.
"""

import argparse
import json
import os
import re
import ssl
import subprocess
import urllib.request
from datetime import datetime, timezone
from typing import Dict, List, Optional

RELEASE_NOTES_MD_URL = "https://www.tradingview.com/charting-library-docs/latest/releases/release-notes.md"
RELEASE_NOTES_WEB_URL = "https://www.tradingview.com/charting-library-docs/latest/releases/release-notes"


def clean_md_text(text: str) -> str:
    """Convert inline Markdown snippets to clean readable plain text."""
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"(?<!\w)_([^_]+)_(?!\w)", r"\1", s)
    s = s.replace("\\", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def summarize_bullet(raw_bullet: str, max_len: int = 210) -> str:
    """Keep the crisp lead sentence/headline of a release bullet."""
    cleaned = clean_md_text(raw_bullet)
    if len(cleaned) <= max_len:
        return cleaned
    # Try cutting cleanly at sentence boundary inside max_len
    period_idx = cleaned.find(". ", 40)
    if 40 <= period_idx <= max_len:
        return cleaned[: period_idx + 1]
    return cleaned[: max_len - 1].rstrip() + "…"


def parse_release_notes(md_text: str, max_releases: int = 6) -> List[Dict]:
    """Parse ## Version X.Y.Z sections from TradingView release-notes.md."""
    lines = md_text.splitlines()
    releases: List[Dict] = []
    cur: Optional[Dict] = None
    cur_section: Optional[Dict] = None
    tp_only = False
    intro_lines: List[str] = []
    cur_bullet_lines: List[str] = []

    def flush_bullet() -> None:
        nonlocal cur_bullet_lines
        if cur is None or cur_section is None or not cur_bullet_lines:
            cur_bullet_lines = []
            return
        raw = " ".join(cur_bullet_lines).strip()
        cur_bullet_lines = []
        if not raw:
            return
        text = summarize_bullet(raw)
        if tp_only and not text.startswith("[Trading Platform]"):
            text = f"[Trading Platform] {text}"
        cur_section["items"].append(text)

    def flush_section() -> None:
        nonlocal cur_section
        flush_bullet()
        if cur is not None and cur_section is not None and cur_section["items"]:
            cur["sections"].append(cur_section)
        cur_section = None

    def flush_release() -> None:
        nonlocal cur, intro_lines
        flush_section()
        if cur is not None:
            if intro_lines and not cur["summary"]:
                cur["summary"] = clean_md_text(" ".join(intro_lines))
            releases.append(cur)
        cur = None
        intro_lines = []

    for line in lines:
        m_ver = re.match(r"^##\s+Version\s+([0-9]+\.[0-9]+\.[0-9]+[^\s]*)", line.strip())
        if m_ver:
            flush_release()
            if len(releases) >= max_releases:
                break
            cur = {
                "version": m_ver.group(1).strip(),
                "date": "",
                "summary": "",
                "blog_url": "",
                "sections": [],
            }
            tp_only = False
            continue

        if cur is None:
            continue

        stripped = line.strip()
        if not cur["date"]:
            m_date = re.match(r"^\*Date:\s*([^*]+)\*$", stripped)
            if m_date:
                cur["date"] = m_date.group(1).strip()
                continue

        if not cur["blog_url"]:
            m_blog = re.search(r"\]\((https://www\.tradingview\.com/charting-library-docs/blog/[^)]+)\)", stripped)
            if m_blog and "walkthrough" in stripped.lower():
                cur["blog_url"] = m_blog.group(1).strip()
                continue

        m_h3 = re.match(r"^###\s+(.+)$", stripped)
        if m_h3:
            flush_section()
            tp_only = False
            title = clean_md_text(m_h3.group(1))
            cur_section = {"title": title, "items": []}
            continue

        m_h4 = re.match(r"^####\s+(.+)$", stripped)
        if m_h4:
            flush_bullet()
            sub = clean_md_text(m_h4.group(1)).lower()
            tp_only = "trading platform" in sub
            continue

        if cur_section is not None:
            m_bullet = re.match(r"^-\s+(.+)$", stripped)
            if m_bullet:
                flush_bullet()
                cur_bullet_lines = [m_bullet.group(1)]
            elif stripped and cur_bullet_lines and not stripped.startswith(":::"):
                cur_bullet_lines.append(stripped)
            elif not stripped:
                flush_bullet()
        else:
            if stripped and not stripped.startswith(":::"):
                intro_lines.append(stripped)

    flush_release()
    return releases[:max_releases]


def fetch_markdown(url: str, timeout: int = 15) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "tv-app-release-checker/1.0 (+https://github.com/bunqi8/tv-app)"
        },
    )
    try:
        ctx = None
        try:
            import certifi  # type: ignore
            ctx = ssl.create_default_context(cafile=certifi.where())
        except Exception:
            ctx = ssl.create_default_context()
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            return resp.read().decode("utf-8", errors="replace")
    except Exception:
        # On macOS Python without certifi, curl still performs strict TLS verification via system Keychain.
        out = subprocess.check_output(
            ["curl", "-fsSL", "--max-time", str(timeout), url],
            stderr=subprocess.STDOUT,
        )
        return out.decode("utf-8", errors="replace")


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch TradingView Charting Library release notes JSON")
    parser.add_argument("--out", default="public/tv_release_info.json", help="Output JSON path")
    parser.add_argument("--max-releases", type=int, default=6, help="Max versions to keep")
    args = parser.parse_args()

    try:
        md_text = fetch_markdown(RELEASE_NOTES_MD_URL)
        releases = parse_release_notes(md_text, max_releases=args.max_releases)
        if not releases:
            raise RuntimeError("Parsed 0 releases from TradingView release-notes.md")
    except Exception as exc:
        if os.path.isfile(args.out):
            print(f"[WARN] Could not refresh TV release notes ({exc}); keeping existing {args.out}")
            return 0
        print(f"[ERROR] Failed to fetch TV release notes and no fallback file exists: {exc}")
        return 1

    payload = {
        "source_url": RELEASE_NOTES_WEB_URL,
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latest_version": releases[0]["version"],
        "latest_date": releases[0]["date"],
        "releases": releases,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False)
    print(f"Wrote {args.out}: latest={payload['latest_version']} ({payload['latest_date']}), count={len(releases)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
