/* Official Exchange Holiday & Early-Close Calendar (`window.TVMarketHolidays`).
 * Feeds TradingView's native `LibrarySymbolInfo.session_holidays` & `corrections`,
 * plus holiday-aware reopen countdowns and pre-emptive market state detection.
 *
 * Covers:
 *   - Global CME/ICE Metals & Energy (Christmas Eve 13:45 ET, US early closes, Good Friday, Dec 25, Jan 1)
 *   - Global US Indices (Christmas Eve 13:15 ET, US early closes, Good Friday, Dec 25, Jan 1)
 *   - Global Forex (Dec 25 & Jan 1 observed only; stays open on Dec 24)
 *   - India NSE/BSE (official 2026 holiday list + national fallback for other years)
 *   - India MCX (official 2026 full-day + morning/evening partial-session holidays)
 *   - Crypto (24/7, zero holidays)
 *
 * Zero `<head>` impact, zero network calls, zero `localStorage` writes, bounded O(1) cache. */
(function (root) {
    'use strict';

    const _cache = new Map();
    const MAX_CACHE = 64;

    const INDIA_EQUITY_2026 = {
        '20260126': 'Republic Day',
        '20260303': 'Holi',
        '20260326': 'Shri Ram Navami',
        '20260331': 'Shri Mahavir Jayanti',
        '20260403': 'Good Friday',
        '20260414': 'Dr. B.R. Ambedkar Jayanti',
        '20260501': 'Maharashtra Day',
        '20260528': 'Bakri Id',
        '20260626': 'Muharram',
        '20260914': 'Ganesh Chaturthi',
        '20261002': 'Mahatma Gandhi Jayanti',
        '20261020': 'Dussehra',
        '20261110': 'Diwali-Balipratipada',
        '20261124': 'Guru Nanak Jayanti',
        '20261225': 'Christmas',
    };

    const INDIA_MCX_2026_FULL = {
        '20260126': 'Republic Day',
        '20260403': 'Good Friday',
        '20261002': 'Mahatma Gandhi Jayanti',
        '20261225': 'Christmas',
    };
    const INDIA_MCX_2026_MORN_ONLY = {
        '20260101': "New Year's Day (Evening closed)",
    };
    const INDIA_MCX_2026_EVE_ONLY = {
        '20260115': 'Municipal Election (Morning closed)',
        '20260303': 'Holi (Morning closed)',
        '20260326': 'Shri Ram Navami (Morning closed)',
        '20260331': 'Shri Mahavir Jayanti (Morning closed)',
        '20260414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)',
        '20260501': 'Maharashtra Day (Morning closed)',
        '20260528': 'Bakri Id (Morning closed)',
        '20260626': 'Muharram (Morning closed)',
        '20260914': 'Ganesh Chaturthi (Morning closed)',
        '20261020': 'Dussehra (Morning closed)',
        '20261110': 'Diwali-Balipratipada (Morning closed)',
        '20261124': 'Guru Nanak Jayanti (Morning closed)',
    };

    const _p2 = (n) => String(n).padStart(2, '0');
    const _ymd = (y, m, d) => `${y}${_p2(m)}${_p2(d)}`;
    const _ymdFromDate = (dt) => _ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());

    function _tzParts(ms, timeZone) {
        const dtf = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone || 'Etc/UTC',
            hour12: false,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        });
        const out = {};
        for (const p of dtf.formatToParts(new Date(ms))) out[p.type] = p.value;
        const h = Number(out.hour);
        return {
            year: Number(out.year),
            month: Number(out.month),
            day: Number(out.day),
            hour: h === 24 ? 0 : h,
            minute: Number(out.minute),
        };
    }

    function _zonedWallToUtcMs(year, month, day, hour, minute, timeZone) {
        const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
        const p1 = _tzParts(guess, timeZone);
        const w1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, 0, 0);
        const f1 = guess + (guess - w1);
        const p2 = _tzParts(f1, timeZone);
        const w2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, 0, 0);
        return f1 + (guess - w2);
    }

    function _isUsDstYmd(y, m, d) {
        const ms = Date.UTC(y, m - 1, d, 16, 0, 0);
        const p = _tzParts(ms, 'America/New_York');
        return (16 - p.hour) === 4; // EDT = UTC-4, EST = UTC-5
    }

    function computeEasterUtc(year) {
        // Meeus/Jones/Butcher Gregorian Computus
        const a = year % 19;
        const b = Math.floor(year / 100);
        const c = year % 100;
        const d = Math.floor(b / 4);
        const e = b % 4;
        const f = Math.floor((b + 8) / 25);
        const g = Math.floor((b - f + 1) / 3);
        const h = (19 * a + b - d - g + 15) % 30;
        const i = Math.floor(c / 4);
        const k = c % 4;
        const l = (32 + 2 * e + 2 * i - h - k) % 7;
        const m = Math.floor((a + 11 * h + 22 * l) / 451);
        const month = Math.floor((h + l - 7 * m + 114) / 31);
        const day = ((h + l - 7 * m + 114) % 31) + 1;
        return new Date(Date.UTC(year, month - 1, day));
    }

    function _nthWeekday(year, month, targetDow, n) {
        const first = new Date(Date.UTC(year, month - 1, 1));
        const off = (targetDow - first.getUTCDay() + 7) % 7;
        return new Date(Date.UTC(year, month - 1, 1 + off + (n - 1) * 7));
    }

    function _lastWeekday(year, month, targetDow) {
        const last = new Date(Date.UTC(year, month, 0));
        const off = (last.getUTCDay() - targetDow + 7) % 7;
        return new Date(Date.UTC(year, month - 1, last.getUTCDate() - off));
    }

    function _observedWeekday(year, month, day) {
        const dt = new Date(Date.UTC(year, month - 1, day));
        const dow = dt.getUTCDay();
        if (dow === 6) return new Date(Date.UTC(year, month - 1, day - 1));
        if (dow === 0) return new Date(Date.UTC(year, month - 1, day + 1));
        return dt;
    }

    function classifySymbolCalendar(rawSym) {
        const u = String(rawSym || '').toUpperCase().trim();
        const bare = u.split(':').pop().trim();
        if (u.startsWith('MCX:') || /(CRUDE|GOLDM|GOLDGUINEA|GOLDPETAL|SILVERM|SILVERMIC|NATGAS|COPPER|ZINC|ALUMINIUM|LEAD).*\d{2}[A-Z]{3}/.test(bare)) return 'MCX';
        if (u.startsWith('NSE:') || u.startsWith('BSE:') || /-(INDEX|EQ|FUT|CE|PE)$/.test(u) || /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX)/.test(bare)) return 'NSE_BSE';
        if (/(BTC|ETH|SOL|XRP|LTC|DOGE|BNB|ADA|CRYPTO)/.test(bare)) return 'CRYPTO';
        if (/(XAU|XAG|XPT|XPD|GOLD|SILVER|COPPER|WTI|BRENT|OIL|USOIL|UKOIL|NATGAS|XTI|XBR)/.test(bare)) return 'METALS_ENERGY';
        if (/(US30|US100|US500|NAS100|SPX500|SPX|NDX|DJI|DAX|GER40|DE40|UK100|JP225|HK50)/.test(bare)) return 'US_INDICES';
        return 'FOREX';
    }

    function _extractOpenHm(baseSession) {
        const s = String(baseSession || '').trim();
        const m = s.match(/^(\d{4})-/);
        return m ? m[1] : '';
    }

    function _buildYearData(calType, year, openHm) {
        const holidays = {};
        const earlyCloses = {};
        const addFull = (dt, name) => {
            const dow = dt.getUTCDay();
            if (dow === 0 || dow === 6) return;
            holidays[_ymdFromDate(dt)] = name;
        };
        const addGlobalEarlyEt = (dt, name, etH, etM) => {
            const dow = dt.getUTCDay();
            if (dow === 0 || dow === 6) return;
            const y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + 1, d = dt.getUTCDate();
            const key = _ymd(y, mo, d);
            if (holidays[key]) return;
            const closeMs = _zonedWallToUtcMs(y, mo, d, etH, etM, 'America/New_York');
            const cp = _tzParts(closeMs, 'Etc/UTC');
            const closeHm = `${_p2(cp.hour)}${_p2(cp.minute)}`;
            const effOpen = openHm || (_isUsDstYmd(y, mo, d) ? '2200' : '2300');
            const sessionRange = effOpen > closeHm ? `${effOpen}F1-${closeHm}` : `${effOpen}-${closeHm}`;
            earlyCloses[key] = { name, closeMs, sessionRange, correction: `${sessionRange}:${key}` };
        };

        if (calType === 'CRYPTO') return { holidays, earlyCloses };

        if (calType === 'NSE_BSE') {
            if (year === 2026) Object.assign(holidays, INDIA_EQUITY_2026);
            else {
                const gf = new Date(computeEasterUtc(year).getTime() - 2 * 86400000);
                addFull(new Date(Date.UTC(year, 0, 26)), 'Republic Day');
                addFull(gf, 'Good Friday');
                addFull(new Date(Date.UTC(year, 7, 15)), 'Independence Day');
                addFull(new Date(Date.UTC(year, 9, 2)), 'Mahatma Gandhi Jayanti');
                addFull(new Date(Date.UTC(year, 11, 25)), 'Christmas');
            }
            return { holidays, earlyCloses };
        }

        if (calType === 'MCX') {
            if (year === 2026) {
                Object.assign(holidays, INDIA_MCX_2026_FULL);
                for (const [key, name] of Object.entries(INDIA_MCX_2026_MORN_ONLY)) {
                    const y = Number(key.slice(0, 4)), mo = Number(key.slice(4, 6)), d = Number(key.slice(6, 8));
                    const closeMs = _zonedWallToUtcMs(y, mo, d, 17, 0, 'Asia/Kolkata');
                    earlyCloses[key] = { name, closeMs, sessionRange: '0900-1700', correction: `0900-1700:${key}` };
                }
                for (const [key, name] of Object.entries(INDIA_MCX_2026_EVE_ONLY)) {
                    const y = Number(key.slice(0, 4)), mo = Number(key.slice(4, 6)), d = Number(key.slice(6, 8));
                    const closeHm = _isUsDstYmd(y, mo, d) ? '2330' : '2355';
                    earlyCloses[key] = { name, closeMs: null, sessionRange: `1700-${closeHm}`, correction: `1700-${closeHm}:${key}` };
                }
            } else {
                const gf = new Date(computeEasterUtc(year).getTime() - 2 * 86400000);
                addFull(new Date(Date.UTC(year, 0, 26)), 'Republic Day');
                addFull(gf, 'Good Friday');
                addFull(new Date(Date.UTC(year, 9, 2)), 'Mahatma Gandhi Jayanti');
                addFull(new Date(Date.UTC(year, 11, 25)), 'Christmas');
            }
            return { holidays, earlyCloses };
        }

        // Global markets: FOREX / METALS_ENERGY / US_INDICES
        addFull(_observedWeekday(year, 1, 1), "New Year's Day");
        addFull(_observedWeekday(year, 12, 25), 'Christmas Day');
        if (calType === 'FOREX') return { holidays, earlyCloses };

        const gf = new Date(computeEasterUtc(year).getTime() - 2 * 86400000);
        addFull(gf, 'Good Friday');

        const isIdx = calType === 'US_INDICES';
        const usH = isIdx ? 13 : 14;
        const usM = isIdx ? 0 : 30;
        const xmasEveM = isIdx ? 15 : 45;
        addGlobalEarlyEt(_nthWeekday(year, 1, 1, 3), 'MLK Jr. Day (early close)', usH, usM);
        addGlobalEarlyEt(_nthWeekday(year, 2, 1, 3), "Presidents' Day (early close)", usH, usM);
        addGlobalEarlyEt(_lastWeekday(year, 5, 1), 'Memorial Day (early close)', usH, usM);
        addGlobalEarlyEt(_observedWeekday(year, 6, 19), 'Juneteenth (early close)', usH, usM);
        addGlobalEarlyEt(_observedWeekday(year, 7, 4), 'Independence Day (early close)', usH, usM);
        addGlobalEarlyEt(_nthWeekday(year, 9, 1, 1), 'Labor Day (early close)', usH, usM);
        const thx = _nthWeekday(year, 11, 4, 4);
        addGlobalEarlyEt(thx, 'Thanksgiving Day (early close)', usH, usM);
        addGlobalEarlyEt(new Date(thx.getTime() + 86400000), 'Day after Thanksgiving (early close)', 13, xmasEveM);
        addGlobalEarlyEt(new Date(Date.UTC(year, 11, 24)), 'Christmas Eve (early close)', 13, xmasEveM);
        return { holidays, earlyCloses };
    }

    function getCalendar(rawSym, baseSession = '', _tz = '', refMs = Date.now()) {
        const calType = classifySymbolCalendar(rawSym);
        const effTz = _tz || (calType === 'NSE_BSE' || calType === 'MCX' ? 'Asia/Kolkata' : 'Etc/UTC');
        const year = _tzParts(refMs, effTz).year;
        const openHm = _extractOpenHm(baseSession);
        const cacheKey = `${calType}:${year}:${openHm}`;
        const hit = _cache.get(cacheKey);
        if (hit) return hit;

        const holidayNames = {};
        const earlyCloses = {};
        for (const y of [year - 1, year, year + 1]) {
            const yd = _buildYearData(calType, y, openHm);
            Object.assign(holidayNames, yd.holidays);
            Object.assign(earlyCloses, yd.earlyCloses);
        }
        const holKeys = Object.keys(holidayNames).sort();
        const corrVals = Object.keys(earlyCloses).sort().map((k) => earlyCloses[k].correction);
        const res = {
            calType,
            holidaysSet: new Set(holKeys),
            holidayNames,
            earlyCloses,
            session_holidays: holKeys.join(','),
            corrections: corrVals.join(';'),
        };
        if (_cache.size >= MAX_CACHE) _cache.delete(_cache.keys().next().value);
        _cache.set(cacheKey, res);
        return res;
    }

    function getDateInfo(rawSym, nowMs = Date.now(), baseSession = '', tz = '') {
        const cal = getCalendar(rawSym, baseSession, tz, nowMs);
        const effTz = tz || (cal.calType === 'NSE_BSE' || cal.calType === 'MCX' ? 'Asia/Kolkata' : 'Etc/UTC');
        const p = _tzParts(nowMs, effTz);
        const calYmd = _ymd(p.year, p.month, p.day);
        const openHm = _extractOpenHm(baseSession);
        const wraps = openHm ? (Number(openHm) >= 1800) : false;
        let sessionYmd = calYmd;
        if (wraps && openHm) {
            const curHm = p.hour * 100 + p.minute;
            if (curHm >= Number(openHm)) {
                const nextDt = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
                sessionYmd = _ymdFromDate(nextDt);
            }
        }
        const isHoliday = cal.holidaysSet.has(sessionYmd);
        const early = cal.earlyCloses[calYmd] || null;
        const isAfterEarlyClose = Boolean(early && early.closeMs && nowMs >= early.closeMs);
        return {
            calType: cal.calType,
            calYmd,
            sessionYmd,
            isHoliday,
            isEarlyClose: Boolean(early),
            isAfterEarlyClose,
            holidayName: isHoliday ? (cal.holidayNames[sessionYmd] || 'Holiday') : (early ? early.name : ''),
            closeMs: early ? early.closeMs : null,
            correction: early ? early.correction : '',
        };
    }

    function getTvCalendarPatch(rawSym, baseSession = '', tz = '', refMs = Date.now()) {
        const cal = getCalendar(rawSym, baseSession, tz, refMs);
        return {
            ...(cal.session_holidays ? { session_holidays: cal.session_holidays } : {}),
            ...(cal.corrections ? { corrections: cal.corrections } : {}),
        };
    }

    const api = {
        computeEasterUtc,
        classifySymbolCalendar,
        getCalendar,
        getDateInfo,
        getTvCalendarPatch,
        _resetForTests: () => _cache.clear(),
    };
    if (root) root.TVMarketHolidays = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
