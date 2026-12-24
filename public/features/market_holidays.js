/* Official Exchange Holiday & Early-Close Calendar (`window.TVMarketHolidays`).
 * Reads versioned multi-year `TVMarketHolidaysData` (2024–2027 NSE/BSE/MCX) + algorithmic
 * global CME/ICE/US/Easter rules. Zero `<head>` impact, zero API spam, zero `localStorage`. */
(function (root) {
    'use strict';

    const _cache = new Map();
    const MAX_CACHE = 64;
    let _dataLoadPromise = null;

    const _p2 = (n) => String(n).padStart(2, '0');
    const _ymd = (y, m, d) => `${y}${_p2(m)}${_p2(d)}`;
    const _ymdFromDate = (dt) => _ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    const _ymdToUtcMs = (ymd) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)), 0, 0, 0);
    const _getData = () => (root && root.TVMarketHolidaysData) || null;

    const ALL_CALENDARS = [
        { id: 'NSE_BSE', label: 'NSE / BSE', broker: 'FYERS', tz: 'Asia/Kolkata', sample: 'NSE:NIFTY50-INDEX' },
        { id: 'MCX', label: 'MCX Commodities', broker: 'FYERS', tz: 'Asia/Kolkata', sample: 'MCX:CRUDEOIL' },
        { id: 'METALS_ENERGY', label: 'Metals & Energy', broker: 'MT5', tz: 'Etc/UTC', sample: 'XAUUSD' },
        { id: 'US_INDICES', label: 'US Indices', broker: 'MT5', tz: 'Etc/UTC', sample: 'US100' },
        { id: 'FOREX', label: 'Forex', broker: 'MT5', tz: 'Etc/UTC', sample: 'EURUSD' },
        { id: 'CRYPTO', label: 'Crypto (24/7)', broker: 'ALL', tz: 'Etc/UTC', sample: 'BTCUSD' },
    ];

    function _ensureDataLoaded() {
        if (_getData()) return Promise.resolve(_getData());
        if (_dataLoadPromise) return _dataLoadPromise;
        if (typeof root?.TVLazyLoadFeature === 'function') {
            _dataLoadPromise = Promise.resolve(root.TVLazyLoadFeature('features/market_holidays_data.js?v=20261225mhd3', { immediate: true }))
                .then(() => {
                    _cache.clear();
                    try { root.dispatchEvent?.(new CustomEvent('tv_market_state_changed', { detail: { source: 'holidays_data' } })); } catch (_) {}
                    return _getData();
                })
                .catch(() => null);
            return _dataLoadPromise;
        }
        return Promise.resolve(null);
    }

    function _tzParts(ms, timeZone) {
        const dtf = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone || 'Etc/UTC', hour12: false,
            year: 'numeric', month: '2-digit', day: '2-digit',
            weekday: 'short', hour: '2-digit', minute: '2-digit',
        });
        const out = {};
        for (const p of dtf.formatToParts(new Date(ms))) out[p.type] = p.value;
        const h = Number(out.hour);
        return {
            year: Number(out.year), month: Number(out.month), day: Number(out.day),
            weekday: out.weekday || '', hour: h === 24 ? 0 : h, minute: Number(out.minute),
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
        const p = _tzParts(Date.UTC(y, m - 1, d, 16, 0, 0), 'America/New_York');
        return (16 - p.hour) === 4;
    }

    function computeEasterUtc(year) {
        const a = year % 19, b = Math.floor(year / 100), c = year % 100;
        const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
        const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
        const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
        const m = Math.floor((a + 11 * h + 22 * l) / 451);
        return new Date(Date.UTC(year, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1));
    }

    function _nthWeekday(year, month, dow, n) {
        const first = new Date(Date.UTC(year, month - 1, 1));
        return new Date(Date.UTC(year, month - 1, 1 + ((dow - first.getUTCDay() + 7) % 7) + (n - 1) * 7));
    }

    function _lastWeekday(year, month, dow) {
        const last = new Date(Date.UTC(year, month, 0));
        return new Date(Date.UTC(year, month - 1, last.getUTCDate() - ((last.getUTCDay() - dow + 7) % 7)));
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

    const _extractOpenHm = (baseSession) => (String(baseSession || '').trim().match(/^(\d{4})-/) || [])[1] || '';

    function _buildYearData(calType, year, openHm) {
        const holidays = {};
        const earlyCloses = {};
        const data = _getData();
        const addFull = (dt, name) => {
            const dow = dt.getUTCDay();
            if (dow !== 0 && dow !== 6) holidays[_ymdFromDate(dt)] = name;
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
            earlyCloses[key] = { name, kind: 'early_close', closeMs, sessionRange, correction: `${sessionRange}:${key}` };
        };

        if (calType === 'CRYPTO') return { holidays, earlyCloses, isVerified: true };

        if (calType === 'NSE_BSE') {
            const yrObj = data?.NSE_BSE?.[year];
            const spAll = data?.NSE_BSE_SPECIAL || {};
            for (const [k, sp] of Object.entries(spAll)) {
                if (!k.startsWith(String(year))) continue;
                earlyCloses[k] = {
                    name: sp.name, kind: 'special', closeMs: null,
                    sessionRange: sp.session || '', note: sp.note || '',
                    correction: sp.session ? `${sp.session}:${k}` : '',
                };
            }
            if (yrObj) return { holidays: { ...yrObj }, earlyCloses, isVerified: true };
            const gf = new Date(computeEasterUtc(year).getTime() - 2 * 86400000);
            addFull(new Date(Date.UTC(year, 0, 26)), 'Republic Day');
            addFull(gf, 'Good Friday');
            addFull(new Date(Date.UTC(year, 7, 15)), 'Independence Day');
            addFull(new Date(Date.UTC(year, 9, 2)), 'Mahatma Gandhi Jayanti');
            addFull(new Date(Date.UTC(year, 11, 25)), 'Christmas');
            return { holidays, earlyCloses, isVerified: false };
        }

        if (calType === 'MCX') {
            const yrObj = data?.MCX?.[year];
            const spAll = data?.MCX_SPECIAL || {};
            for (const [k, sp] of Object.entries(spAll)) {
                if (!k.startsWith(String(year))) continue;
                earlyCloses[k] = {
                    name: sp.name, kind: 'special', closeMs: null,
                    sessionRange: sp.session || '', note: sp.note || '',
                    correction: sp.session ? `${sp.session}:${k}` : '',
                };
            }
            if (yrObj) {
                Object.assign(holidays, yrObj.full || {});
                for (const [key, name] of Object.entries(yrObj.mornOnly || {})) {
                    const y = Number(key.slice(0, 4)), mo = Number(key.slice(4, 6)), d = Number(key.slice(6, 8));
                    const closeMs = _zonedWallToUtcMs(y, mo, d, 17, 0, 'Asia/Kolkata');
                    earlyCloses[key] = { name, kind: 'morn_only', closeMs, sessionRange: '0900-1700', correction: `0900-1700:${key}` };
                }
                for (const [key, name] of Object.entries(yrObj.eveOnly || {})) {
                    const y = Number(key.slice(0, 4)), mo = Number(key.slice(4, 6)), d = Number(key.slice(6, 8));
                    const closeHm = _isUsDstYmd(y, mo, d) ? '2330' : '2355';
                    earlyCloses[key] = { name, kind: 'eve_only', closeMs: null, sessionRange: `1700-${closeHm}`, correction: `1700-${closeHm}:${key}` };
                }
                return { holidays, earlyCloses, isVerified: true };
            }
            const gf = new Date(computeEasterUtc(year).getTime() - 2 * 86400000);
            addFull(new Date(Date.UTC(year, 0, 26)), 'Republic Day');
            addFull(gf, 'Good Friday');
            addFull(new Date(Date.UTC(year, 9, 2)), 'Mahatma Gandhi Jayanti');
            addFull(new Date(Date.UTC(year, 11, 25)), 'Christmas');
            return { holidays, earlyCloses, isVerified: false };
        }

        addFull(_observedWeekday(year, 1, 1), "New Year's Day");
        addFull(_observedWeekday(year, 12, 25), 'Christmas Day');
        if (calType === 'FOREX') return { holidays, earlyCloses, isVerified: true };

        addFull(new Date(computeEasterUtc(year).getTime() - 2 * 86400000), 'Good Friday');
        const isIdx = calType === 'US_INDICES';
        const usH = isIdx ? 13 : 14, usM = isIdx ? 0 : 30, eveM = isIdx ? 15 : 45;
        addGlobalEarlyEt(_nthWeekday(year, 1, 1, 3), 'MLK Jr. Day (early close)', usH, usM);
        addGlobalEarlyEt(_nthWeekday(year, 2, 1, 3), "Presidents' Day (early close)", usH, usM);
        addGlobalEarlyEt(_lastWeekday(year, 5, 1), 'Memorial Day (early close)', usH, usM);
        addGlobalEarlyEt(_observedWeekday(year, 6, 19), 'Juneteenth (early close)', usH, usM);
        addGlobalEarlyEt(_observedWeekday(year, 7, 4), 'Independence Day (early close)', usH, usM);
        addGlobalEarlyEt(_nthWeekday(year, 9, 1, 1), 'Labor Day (early close)', usH, usM);
        const thx = _nthWeekday(year, 11, 4, 4);
        addGlobalEarlyEt(thx, 'Thanksgiving Day (early close)', usH, usM);
        addGlobalEarlyEt(new Date(thx.getTime() + 86400000), 'Day after Thanksgiving (early close)', 13, eveM);
        addGlobalEarlyEt(new Date(Date.UTC(year, 11, 24)), 'Christmas Eve (early close)', 13, eveM);
        return { holidays, earlyCloses, isVerified: true };
    }

    function getSourceMeta(rawSym, calTypeOverride = '') {
        const calType = calTypeOverride || classifySymbolCalendar(rawSym);
        const data = _getData();
        const s = data?.sources?.[calType] || null;
        const verifiedYears = s?.verified_years || (calType === 'NSE_BSE' || calType === 'MCX' ? [] : [2024, 2025, 2026, 2027]);
        return {
            calType,
            label: s?.label || (calType === 'CRYPTO' ? '24/7 Crypto' : `${calType} Standard`),
            url: s?.url || '',
            notes: s?.notes || '',
            policy: data?.policy || 'append_only_never_delete',
            verifiedAt: data?.verified_at || 'static-fallback',
            verifiedYears,
            isYearVerified: (y) => verifiedYears.includes(Number(y)),
        };
    }

    function getCalendar(rawSym, baseSession = '', tz = '', refMs = Date.now()) {
        const calType = classifySymbolCalendar(rawSym);
        const effTz = tz || (calType === 'NSE_BSE' || calType === 'MCX' ? 'Asia/Kolkata' : 'Etc/UTC');
        const year = _tzParts(refMs, effTz).year;
        const openHm = _extractOpenHm(baseSession);
        const hasData = Boolean(_getData());
        const cacheKey = `${calType}:${year}:${openHm}:${hasData ? 1 : 0}`;
        const hit = _cache.get(cacheKey);
        if (hit) return hit;

        const holidayNames = {};
        const earlyCloses = {};
        const verifiedMap = {};
        for (const y of [year - 1, year, year + 1]) {
            const yd = _buildYearData(calType, y, openHm);
            verifiedMap[y] = yd.isVerified;
            Object.assign(holidayNames, yd.holidays);
            Object.assign(earlyCloses, yd.earlyCloses);
        }
        const holKeys = Object.keys(holidayNames).sort();
        const corrVals = Object.keys(earlyCloses).sort().map((k) => earlyCloses[k].correction).filter(Boolean);
        const res = {
            calType, verifiedMap, holidaysSet: new Set(holKeys), holidayNames, earlyCloses,
            session_holidays: holKeys.join(','), corrections: corrVals.join(';'),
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
        const wraps = openHm ? Number(openHm) >= 1800 : false;
        let sessionYmd = calYmd;
        if (wraps && openHm && (p.hour * 100 + p.minute) >= Number(openHm)) {
            sessionYmd = _ymdFromDate(new Date(Date.UTC(p.year, p.month - 1, p.day + 1)));
        }
        const isHoliday = cal.holidaysSet.has(sessionYmd);
        const early = cal.earlyCloses[calYmd] || null;
        const isAfterEarlyClose = Boolean(early && early.closeMs && nowMs >= early.closeMs);
        return {
            calType: cal.calType, calYmd, sessionYmd, isHoliday,
            isEarlyClose: Boolean(early), isAfterEarlyClose,
            kind: isHoliday ? 'full' : (early ? early.kind : 'normal'),
            holidayName: isHoliday ? (cal.holidayNames[sessionYmd] || 'Holiday') : (early ? early.name : ''),
            closeMs: early ? early.closeMs : null,
            correction: early ? early.correction : '',
            sessionRange: early ? early.sessionRange : '',
        };
    }

    function getHolidaysList(rawSym, opts = {}) {
        const nowMs = Number(opts.nowMs || Date.now());
        const baseSession = String(opts.baseSession || '');
        const calType = opts.calType || classifySymbolCalendar(rawSym);
        const effTz = opts.tz || (calType === 'NSE_BSE' || calType === 'MCX' ? 'Asia/Kolkata' : 'Etc/UTC');
        const meta = getSourceMeta(rawSym, calType);
        const p = _tzParts(nowMs, effTz);
        const todayYmd = _ymd(p.year, p.month, p.day);
        const openHm = _extractOpenHm(baseSession);

        const defaultYears = calType === 'CRYPTO'
            ? []
            : ((calType === 'NSE_BSE' || calType === 'MCX')
                ? Array.from(new Set([...(meta.verifiedYears || []), p.year, p.year + 1]))
                : Array.from(new Set([2004, ...Array.from({ length: (p.year + 2) - 2004 }, (_, i) => 2004 + i)])));
        const years = (opts.years || defaultYears).sort((a, b) => a - b);
        const all = [];
        for (const y of years) {
            const yd = _buildYearData(calType, y, openHm);
            const pushEntry = (ymd, name, kind, sessionRange, closeMs, note = '') => {
                const dateMs = _ymdToUtcMs(ymd);
                const dp = _tzParts(dateMs + 43200000, 'Etc/UTC');
                all.push({ ymd, dateMs, year: y, dayName: dp.weekday, name, kind, sessionRange: sessionRange || '', closeMs: closeMs || null, note: note || '', isVerified: yd.isVerified });
            };
            for (const [ymd, name] of Object.entries(yd.holidays)) pushEntry(ymd, name, 'full', '', null);
            for (const [ymd, ec] of Object.entries(yd.earlyCloses)) pushEntry(ymd, ec.name, ec.kind || 'early_close', ec.sessionRange, ec.closeMs, ec.note || '');
        }
        all.sort((a, b) => a.ymd.localeCompare(b.ymd));
        const upcoming = all.filter((e) => e.ymd >= todayYmd);
        const history = all.filter((e) => e.ymd < todayYmd).reverse();
        const todayEntry = all.find((e) => e.ymd === todayYmd) || null;
        return { calType, todayYmd, meta, todayEntry, upcoming, history, all };
    }

    function getNextHoliday(rawSym, nowMs = Date.now(), baseSession = '', tz = '', calTypeOverride = '') {
        const list = getHolidaysList(rawSym, { nowMs, baseSession, tz, calType: calTypeOverride || undefined });
        const todayUtc = _ymdToUtcMs(list.todayYmd);
        const next = list.upcoming.find((e) => e.ymd > list.todayYmd && e.kind !== 'special') || null;
        if (!next) return null;
        return { ...next, daysAway: Math.max(1, Math.round((next.dateMs - todayUtc) / 86400000)) };
    }

    function getTvCalendarPatch(rawSym, baseSession = '', tz = '', refMs = Date.now()) {
        const cal = getCalendar(rawSym, baseSession, tz, refMs);
        return {
            ...(cal.session_holidays ? { session_holidays: cal.session_holidays } : {}),
            ...(cal.corrections ? { corrections: cal.corrections } : {}),
        };
    }

    _ensureDataLoaded();

    const api = {
        ALL_CALENDARS,
        computeEasterUtc, classifySymbolCalendar, getSourceMeta,
        getCalendar, getDateInfo, getHolidaysList, getNextHoliday, getTvCalendarPatch,
        ensureDataLoaded: _ensureDataLoaded,
        _resetForTests: () => { _cache.clear(); _dataLoadPromise = null; },
    };
    if (root) root.TVMarketHolidays = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
