#!/usr/bin/env python3
"""Sync & verify official NSE trading holidays against public/features/market_holidays_data.js.

Uses NSE's official JSON endpoint (`https://www.nseindia.com/api/holiday-master?type=trading`)
with a cookie-primed browser-like session. Gracefully handles Akamai/403 blocks without
modifying existing verified data.

Usage:
  python3 scripts/sync_holidays.py --check          # Verify schema & print summary
  python3 scripts/sync_holidays.py --fetch-nse      # Attempt live NSE fetch & print diff
"""
from __future__ import annotations

import argparse
import datetime as dt
import http.cookiejar
import json
import os
import re
import sys
import urllib.request

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_JS = os.path.join(REPO_ROOT, "public", "features", "market_holidays_data.js")
NSE_HOME = "https://www.nseindia.com/"
NSE_URL = "https://www.nseindia.com/api/holiday-master?type=trading"
MONTHS = {"jan": "01", "feb": "02", "mar": "03", "apr": "04", "may": "05", "jun": "06",
          "jul": "07", "aug": "08", "sep": "09", "oct": "10", "nov": "11", "dec": "12"}


import subprocess


def load_data_js() -> dict:
    out = subprocess.check_output(
        ["node", "-e", "const d = require(process.argv[1]); process.stdout.write(JSON.stringify(d));", DATA_JS],
        text=True,
    )
    return json.loads(out)


def fetch_nse_holidays(timeout: int = 12) -> dict[str, dict[str, str]]:
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    op.addheaders = [
        ("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
        ("Accept", "application/json,text/plain,*/*"),
        ("Accept-Language", "en-US,en;q=0.9"),
    ]
    op.open(NSE_HOME, timeout=timeout).read()
    req = urllib.request.Request(
        NSE_URL,
        headers={"Referer": "https://www.nseindia.com/resources/exchange-communication-holidays"},
    )
    payload = json.loads(op.open(req, timeout=timeout).read().decode("utf-8"))
    out: dict[str, dict[str, str]] = {}
    for row in payload.get("CM", []):
        raw_date = str(row.get("tradingDate", "")).strip()
        parts = raw_date.split("-")
        if len(parts) != 3 or parts[1].lower()[:3] not in MONTHS:
            continue
        ymd = f"{parts[2]}{MONTHS[parts[1].lower()[:3]]}{parts[0].zfill(2)}"
        yr = parts[2]
        out.setdefault(yr, {})[ymd] = str(row.get("description", "")).strip()
    return out


def check_data(data: dict) -> int:
    errors = []
    if data.get("schema") != "tv_market_holidays_v1":
        errors.append("Invalid schema tag")
    for cal in ("NSE_BSE", "MCX"):
        if cal not in data:
            errors.append(f"Missing {cal} table")
            continue
        for yr, obj in sorted(data[cal].items()):
            if cal == "NSE_BSE":
                count = len(obj)
                bad = [k for k in obj if not re.fullmatch(r"\d{8}", k)]
            else:
                count = len(obj.get("full", {})) + len(obj.get("mornOnly", {})) + len(obj.get("eveOnly", {}))
                bad = [k for sec in ("full", "mornOnly", "eveOnly") for k in obj.get(sec, {}) if not re.fullmatch(r"\d{8}", k)]
            if bad:
                errors.append(f"{cal} {yr}: invalid dates {bad}")
            print(f"  {cal:8s} {yr}: {count:2d} holidays/partial entries")
    print(f"Verified at: {data.get('verified_at')} | Current year: {dt.date.today().year}")
    if errors:
        print("ERRORS:", errors, file=sys.stderr)
        return 1
    return 0


ARCHIVE_JSON = os.path.join(REPO_ROOT, "public", "data", "market_holidays_archive.json")


def export_archive_json(data: dict) -> None:
    os.makedirs(os.path.dirname(ARCHIVE_JSON), exist_ok=True)
    # APPEND-ONLY safety: never drop historical years or dates already saved in archive JSON.
    if os.path.isfile(ARCHIVE_JSON):
        with open(ARCHIVE_JSON, "r", encoding="utf-8") as f:
            prev = json.load(f)
        for cal in ("NSE_BSE", "MCX"):
            prev_cal = prev.get(cal, {})
            cur_cal = data.setdefault(cal, {})
            for yr, p_obj in prev_cal.items():
                c_obj = cur_cal.setdefault(yr, {} if cal == "NSE_BSE" else {"full": {}, "mornOnly": {}, "eveOnly": {}})
                if cal == "NSE_BSE":
                    for k, v in p_obj.items():
                        # Never re-import a special live session (Muhurat / Budget) back as a full closure!
                        if k in data.get("NSE_BSE_SPECIAL", {}):
                            continue
                        c_obj.setdefault(k, v)
                else:
                    for sec in ("full", "mornOnly", "eveOnly"):
                        c_sec = c_obj.setdefault(sec, {})
                        for k, v in p_obj.get(sec, {}).items():
                            if k in data.get("MCX_SPECIAL", {}):
                                continue
                            c_sec.setdefault(k, v)
        for sp_key in ("NSE_BSE_SPECIAL", "MCX_SPECIAL"):
            prev_sp = prev.get(sp_key, {})
            cur_sp = data.setdefault(sp_key, {})
            for k, v in prev_sp.items():
                cur_sp.setdefault(k, v)
    with open(ARCHIVE_JSON, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write("\n")
    print(f"Exported append-only archive -> {ARCHIVE_JSON}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="Validate local holiday data")
    ap.add_argument("--export-json", action="store_true", help="Export append-only public/data/market_holidays_archive.json")
    ap.add_argument("--fetch-nse", action="store_true", help="Fetch NSE JSON and compare (never deletes history)")
    args = ap.parse_args()
    data = load_data_js()
    if args.check or (not args.fetch_nse and not args.export_json):
        rc = check_data(data)
        if not args.fetch_nse and not args.export_json:
            return rc
    if args.export_json:
        export_archive_json(data)
    if not args.fetch_nse:
        return 0
    try:
        live = fetch_nse_holidays()
    except Exception as exc:
        print(f"NSE fetch unavailable ({exc}); keeping verified local data untouched.")
        return 0
    for yr, entries in sorted(live.items()):
        local = data.get("NSE_BSE", {}).get(yr, {})
        added = sorted(set(entries) - set(local))
        removed = sorted(set(local) - set(entries))
        if added or removed:
            print(f"NSE DIFF {yr}: +{added} -{removed}")
        else:
            print(f"NSE {yr}: in sync ({len(entries)} entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
