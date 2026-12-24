#!/usr/bin/env python3
"""Dynamic append-only market holiday & special-session sync pipeline.

Sources (never deletes historical records!):
  1. Upstox API v2 (when UPSTOX_ACCESS_TOKEN env var is set — exact JSON timings
     including Muhurat Trading, Union Budget weekend openings, and MCX morning/evening).
  2. NSE official JSON (`holiday-master?type=trading` + `api/circulars` notice scan
     for Muhurat / Budget / Special Live circulars), gracefully skipped on 403/Akamai.

Outputs (append-only):
  - public/data/market_holidays_archive.json
  - public/features/market_holidays_data.js (regenerated cleanly when --write is set)

Usage:
  python3 scripts/sync_holidays.py --check
  python3 scripts/sync_holidays.py --export-json
  python3 scripts/sync_holidays.py --sync --write
"""
from __future__ import annotations

import argparse
import datetime as dt
import http.cookiejar
import json
import os
import re
import subprocess
import sys
import urllib.request

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_JS = os.path.join(REPO_ROOT, "public", "features", "market_holidays_data.js")
ARCHIVE_JSON = os.path.join(REPO_ROOT, "public", "data", "market_holidays_archive.json")
NSE_HOME = "https://www.nseindia.com/"
NSE_HOLIDAYS = "https://www.nseindia.com/api/holiday-master?type=trading"
NSE_CIRCULARS = "https://www.nseindia.com/api/circulars?index=equities"
UPSTOX_HOLIDAYS = "https://api.upstox.com/v2/market/holidays"
UPSTOX_TIMINGS = "https://api.upstox.com/v2/market/timings/{date}"
MONTHS = {"jan": "01", "feb": "02", "mar": "03", "apr": "04", "may": "05", "jun": "06",
          "jul": "07", "aug": "08", "sep": "09", "oct": "10", "nov": "11", "dec": "12"}
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def load_data_js() -> dict:
    out = subprocess.check_output(
        ["node", "-e", "const d = require(process.argv[1]); process.stdout.write(JSON.stringify(d));", DATA_JS],
        text=True,
    )
    return json.loads(out)


def _ms_to_ist_hhmm(ms: int) -> str:
    return dt.datetime.fromtimestamp(ms / 1000.0, tz=IST).strftime("%H%M")


def merge_upstox(data: dict, token: str, timeout: int = 15) -> list[str]:
    notes: list[str] = []
    hdrs = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    req = urllib.request.Request(UPSTOX_HOLIDAYS, headers=hdrs)
    payload = json.loads(urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8"))
    if payload.get("status") != "success":
        raise RuntimeError(f"Unexpected Upstox status: {payload.get('status')}")

    nse_sp = data.setdefault("NSE_BSE_SPECIAL", {})
    mcx_sp = data.setdefault("MCX_SPECIAL", {})
    for row in payload.get("data", []):
        iso = str(row.get("date", "")).strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", iso):
            continue
        ymd = iso.replace("-", "")
        yr = iso[:4]
        desc = str(row.get("description", "")).strip()
        htype = str(row.get("holiday_type", "")).upper()
        closed = {str(x).upper() for x in (row.get("closed_exchanges") or [])}
        opened = row.get("open_exchanges") or []
        if htype not in ("TRADING_HOLIDAY", "SPECIAL_TIMING"):
            continue

        # Capture exact open windows (Muhurat, Budget weekend, MCX partial sessions)
        if opened:
            for ox in opened:
                ex = str(ox.get("exchange", "")).upper()
                st_ms = int(ox.get("start_time") or 0)
                en_ms = int(ox.get("end_time") or 0)
                if not (st_ms > 0 and en_ms > st_ms):
                    continue
                rng = f"{_ms_to_ist_hhmm(st_ms)}-{_ms_to_ist_hhmm(en_ms)}"
                if ex in ("NSE", "BSE"):
                    prev = nse_sp.get(ymd)
                    if not prev or prev.get("session") != rng:
                        nse_sp[ymd] = {"name": desc, "session": rng}
                        notes.append(f"NSE_BSE_SPECIAL {ymd}: {rng} ({desc})")
                elif ex == "MCX":
                    if rng.startswith("0900-1700"):
                        data.setdefault("MCX", {}).setdefault(yr, {"full": {}, "mornOnly": {}, "eveOnly": {}})["mornOnly"][ymd] = f"{desc} (Evening closed)"
                    elif rng.startswith("1700-"):
                        data.setdefault("MCX", {}).setdefault(yr, {"full": {}, "mornOnly": {}, "eveOnly": {}})["eveOnly"][ymd] = f"{desc} (Morning closed)"
                    else:
                        prev = mcx_sp.get(ymd)
                        if not prev or prev.get("session") != rng:
                            mcx_sp[ymd] = {"name": desc, "session": rng}
                            notes.append(f"MCX_SPECIAL {ymd}: {rng} ({desc})")

        if htype == "TRADING_HOLIDAY":
            if ("NSE" in closed or "BSE" in closed) and ymd not in nse_sp:
                yr_map = data.setdefault("NSE_BSE", {}).setdefault(yr, {})
                if ymd not in yr_map:
                    yr_map[ymd] = desc
                    notes.append(f"NSE_BSE {ymd}: {desc}")
            if "MCX" in closed and ymd not in mcx_sp:
                yr_mcx = data.setdefault("MCX", {}).setdefault(yr, {"full": {}, "mornOnly": {}, "eveOnly": {}})
                if ymd not in yr_mcx["full"] and ymd not in yr_mcx["mornOnly"] and ymd not in yr_mcx["eveOnly"]:
                    yr_mcx["full"][ymd] = desc
                    notes.append(f"MCX {ymd}: {desc}")

    # Probe today + upcoming weekend Budget/Feb 1 automatically via /timings/{date}
    today = dt.date.today()
    probe_dates = [today]
    for y in (today.year, today.year + 1):
        feb1 = dt.date(y, 2, 1)
        if feb1 >= today and feb1.weekday() >= 5:
            probe_dates.append(feb1)
    for d in probe_dates:
        iso = d.isoformat()
        try:
            t_req = urllib.request.Request(UPSTOX_TIMINGS.format(date=iso), headers=hdrs)
            t_res = json.loads(urllib.request.urlopen(t_req, timeout=timeout).read().decode("utf-8"))
            for ox in (t_res.get("data") or []):
                ex = str(ox.get("exchange", "")).upper()
                st_ms, en_ms = int(ox.get("start_time") or 0), int(ox.get("end_time") or 0)
                if d.weekday() >= 5 and st_ms > 0 and en_ms > st_ms:
                    rng = f"{_ms_to_ist_hhmm(st_ms)}-{_ms_to_ist_hhmm(en_ms)}"
                    ymd = iso.replace("-", "")
                    target = nse_sp if ex in ("NSE", "BSE") else (mcx_sp if ex == "MCX" else None)
                    if target is not None and not target.get(ymd):
                        target[ymd] = {"name": "Special Weekend Live Session", "session": rng}
                        notes.append(f"WEEKEND_LIVE {ex} {ymd}: {rng}")
        except Exception:
            pass
    return notes


def fetch_nse_holidays(timeout: int = 12) -> tuple[dict[str, dict[str, str]], list[str]]:
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    op.addheaders = [
        ("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
        ("Accept", "application/json,text/plain,*/*"),
        ("Accept-Language", "en-US,en;q=0.9"),
    ]
    op.open(NSE_HOME, timeout=timeout).read()
    req = urllib.request.Request(NSE_HOLIDAYS, headers={"Referer": "https://www.nseindia.com/resources/exchange-communication-holidays"})
    payload = json.loads(op.open(req, timeout=timeout).read().decode("utf-8"))
    out: dict[str, dict[str, str]] = {}
    for row in payload.get("CM", []):
        raw_date = str(row.get("tradingDate", "")).strip()
        parts = raw_date.split("-")
        if len(parts) != 3 or parts[1].lower()[:3] not in MONTHS:
            continue
        ymd = f"{parts[2]}{MONTHS[parts[1].lower()[:3]]}{parts[0].zfill(2)}"
        out.setdefault(parts[2], {})[ymd] = str(row.get("description", "")).strip()

    notices: list[str] = []
    try:
        c_req = urllib.request.Request(NSE_CIRCULARS, headers={"Referer": NSE_HOME})
        c_data = json.loads(op.open(c_req, timeout=timeout).read().decode("utf-8"))
        for item in (c_data.get("data") or [])[:60]:
            subj = str(item.get("sub", ""))
            if re.search(r"muhurat|budget|special\s+live", subj, re.I):
                notices.append(f"{item.get('cirDisplayDate', '')} {subj}".strip())
    except Exception:
        pass
    return out, notices


def _append_only_merge(data: dict, prev: dict) -> dict:
    for cal in ("NSE_BSE", "MCX"):
        prev_cal = prev.get(cal, {})
        cur_cal = data.setdefault(cal, {})
        for yr, p_obj in prev_cal.items():
            c_obj = cur_cal.setdefault(yr, {} if cal == "NSE_BSE" else {"full": {}, "mornOnly": {}, "eveOnly": {}})
            if cal == "NSE_BSE":
                for k, v in p_obj.items():
                    if k not in data.get("NSE_BSE_SPECIAL", {}):
                        c_obj.setdefault(k, v)
            else:
                for sec in ("full", "mornOnly", "eveOnly"):
                    c_sec = c_obj.setdefault(sec, {})
                    for k, v in p_obj.get(sec, {}).items():
                        if k not in data.get("MCX_SPECIAL", {}):
                            c_sec.setdefault(k, v)
    for sp_key in ("NSE_BSE_SPECIAL", "MCX_SPECIAL"):
        cur_sp = data.setdefault(sp_key, {})
        for k, v in prev.get(sp_key, {}).items():
            cur_sp.setdefault(k, v)
    return data


def write_outputs(data: dict, write_js: bool = False) -> None:
    os.makedirs(os.path.dirname(ARCHIVE_JSON), exist_ok=True)
    if os.path.isfile(ARCHIVE_JSON):
        with open(ARCHIVE_JSON, "r", encoding="utf-8") as f:
            _append_only_merge(data, json.load(f))
    with open(ARCHIVE_JSON, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write("\n")
    print(f"Exported append-only archive -> {ARCHIVE_JSON}")
    if write_js:
        js = (
            "/* Versioned Append-Only Multi-Year Holiday Archive (`window.TVMarketHolidaysData`).\n"
            " * POLICY: APPEND-ONLY — historical holidays are NEVER deleted.\n"
            " * Generated/updated by `scripts/sync_holidays.py` (Upstox v2 / NSE official sources).\n"
            " * Persisted permanently in GitHub + Hugging Face Space; zero runtime API calls. */\n"
            "(function (root) {\n    'use strict';\n\n"
            f"    const DATA = {json.dumps(data, indent=4, sort_keys=True)};\n\n"
            "    if (root) root.TVMarketHolidaysData = DATA;\n"
            "    if (typeof module !== 'undefined' && module.exports) module.exports = DATA;\n"
            "})(typeof window !== 'undefined' ? window : globalThis);\n"
        )
        with open(DATA_JS, "w", encoding="utf-8") as f:
            f.write(js)
        print(f"Regenerated -> {DATA_JS}")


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
    print(f"  SPECIAL  NSE/BSE={len(data.get('NSE_BSE_SPECIAL', {}))} MCX={len(data.get('MCX_SPECIAL', {}))}")
    print(f"Verified at: {data.get('verified_at')} | Current year: {dt.date.today().year}")
    if errors:
        print("ERRORS:", errors, file=sys.stderr)
        return 1
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="Validate local holiday data")
    ap.add_argument("--export-json", action="store_true", help="Export append-only archive JSON")
    ap.add_argument("--fetch-nse", action="store_true", help="Attempt NSE JSON + circulars fetch")
    ap.add_argument("--sync", action="store_true", help="Run full official sync (Upstox if token set, else NSE)")
    ap.add_argument("--write", action="store_true", help="Rewrite archive JSON + market_holidays_data.js on updates")
    args = ap.parse_args()

    data = load_data_js()
    changed: list[str] = []

    if args.sync or args.fetch_nse:
        up_tok = os.environ.get("UPSTOX_ACCESS_TOKEN", "").strip()
        if args.sync and up_tok:
            try:
                changed.extend(merge_upstox(data, up_tok))
                print(f"Upstox sync OK ({len(changed)} updates)")
            except Exception as exc:
                print(f"Upstox sync unavailable ({exc}); falling back to NSE.")
        try:
            live_nse, notices = fetch_nse_holidays()
            for yr, entries in sorted(live_nse.items()):
                local = data.setdefault("NSE_BSE", {}).setdefault(yr, {})
                for k, v in entries.items():
                    if k in data.get("NSE_BSE_SPECIAL", {}):
                        continue
                    if k not in local:
                        local[k] = v
                        changed.append(f"NSE_BSE {k}: {v}")
            if notices:
                print("NSE Special Circulars detected:", *notices, sep="\n  - ")
        except Exception as exc:
            print(f"NSE fetch unavailable ({exc}); keeping verified local data untouched.")

    if changed:
        data["verified_at"] = dt.date.today().isoformat()
        for cal in ("NSE_BSE", "MCX"):
            yrs = sorted(int(y) for y in data.get(cal, {}).keys() if str(y).isdigit())
            if yrs and cal in data.get("sources", {}):
                data["sources"][cal]["verified_years"] = yrs
        print(f"Updates found ({len(changed)}):", *changed, sep="\n  + ")

    if args.export_json or (args.write and changed):
        write_outputs(data, write_js=bool(args.write and changed))

    return check_data(data)


if __name__ == "__main__":
    raise SystemExit(main())
