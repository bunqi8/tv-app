/**
 * FYERS Expired F&O Historical Data Client (/data/history/fno/expired/*)
 * ---------------------------------------------------------------------------
 * Official FYERS API v3 endpoints (all CORS-open on api-t1.fyers.in/data/*):
 *   1. GET /data/history/fno/expired/expiry-dates
 *   2. GET /data/history/fno/expired/underlying-symbols
 *   3. GET /data/history/fno/expired/historical-data
 *      - Seconds (*S): up to 30 days/request
 *      - Intraday (1..240): up to 100 days/request; Daily/Weekly (D/W): up to 366 days/request
 *      - NSE >= 2018-10-10, BSE >= 2023-08-07, MCX >= 2018-10-11
 */
(function (global) {
    'use strict';

    const EXPIRED_FNO_EXPIRY_URL = 'https://api-t1.fyers.in/data/history/fno/expired/expiry-dates';
    const EXPIRED_FNO_CONTRACTS_URL = 'https://api-t1.fyers.in/data/history/fno/expired/underlying-symbols';
    const EXPIRED_FNO_DATA_URL = 'https://api-t1.fyers.in/data/history/fno/expired/historical-data';
    const EXPIRED_FNO_STORE_KEY = 'tv_fyers_expired_fno_v1';
    const EXPIRED_FNO_QUOTA_KEY = 'tv_fyers_exp_quota_v1';
    const SEC_PER_DAY = 86400;
    const FNO_MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

    let _expiredFnoCache = null;
    const _chunkFailCache = new Map();
    const _symCooldownUntil = new Map();
    let _quotaToastAt = 0;

    function nextIstMidnightMs() {
        const istOffset = 19800 * 1000;
        const d = new Date(Date.now() + istOffset);
        d.setUTCHours(24, 0, 5, 0);
        return d.getTime() - istOffset;
    }

    function readQuotaExhausted() {
        try {
            if (typeof localStorage === 'undefined') return null;
            const raw = JSON.parse(localStorage.getItem(EXPIRED_FNO_QUOTA_KEY) || 'null');
            if (raw && Number(raw.until || 0) > Date.now()) return raw;
            if (raw) localStorage.removeItem(EXPIRED_FNO_QUOTA_KEY);
        } catch (_) {}
        return null;
    }

    function markQuotaExhausted(msg) {
        const rec = { until: nextIstMidnightMs(), message: String(msg || 'FYERS Expired F&O daily limit reached (10 req/day).') };
        try { if (typeof localStorage !== 'undefined') localStorage.setItem(EXPIRED_FNO_QUOTA_KEY, JSON.stringify(rec)); } catch (_) {}
        if (Date.now() - _quotaToastAt > 30000) {
            _quotaToastAt = Date.now();
            try { global.FyersAPI?.showToast?.(rec.message, 'warning', 9000); } catch (_) {}
        }
        return rec;
    }

    function extractFyersErrMsg(json, status) {
        if (json && json.data && typeof json.data === 'object' && !Array.isArray(json.data)) {
            const details = Object.values(json.data).filter((v) => typeof v === 'string' && v.trim()).join(' ');
            if (details) return details.trim();
        }
        return (json && (json.message || json.errmsg)) || `HTTP ${status}`;
    }

    function isFnoContractSymbol(sym) {
        const s = String(sym || '').toUpperCase().trim();
        if (!s || /-(INDEX|EQ|BE|BL|BZ|SM|ST)$/i.test(s)) return false;
        const body = s.includes(':') ? s.split(':').pop() : s;
        if (!/^(NSE|BSE|MCX):/.test(s) && s.includes(':')) return false;
        return /(?:FUT|\d+(?:CE|PE))$/.test(body);
    }

    function isWeeklyFnoContract(sym) {
        const body = String(sym || '').toUpperCase().trim().split(':').pop();
        return /^[A-Z]+?\d{2}[1-9OND]\d{2}\d+(?:CE|PE)$/.test(body);
    }

    function inferFnoApproxEndSec(sym) {
        const body = String(sym || '').toUpperCase().trim().split(':').pop();
        if (!body) return 0;
        const wk = body.match(/^([A-Z]+?)(\d{2})([1-9OND])(\d{2})\d+(?:CE|PE)$/);
        if (wk) {
            const yy = 2000 + Number(wk[2]);
            const mCh = wk[3];
            const mo = mCh === 'O' ? 10 : mCh === 'N' ? 11 : mCh === 'D' ? 12 : Number(mCh);
            const dd = Number(wk[4]);
            if (mo >= 1 && mo <= 12 && dd >= 1 && dd <= 31) {
                // Exact expiry day end (15:30 IST = 10:00 UTC); do not overshoot past expiry into 422 Invalid input
                return Math.floor(Date.UTC(yy, mo - 1, dd, 10, 0, 0) / 1000);
            }
        }
        const moMatch = body.match(/^([A-Z]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:FUT|\d+(?:CE|PE))$/);
        if (moMatch) {
            const yy = 2000 + Number(moMatch[2]);
            const mo = FNO_MONTHS[moMatch[3]] || 0;
            if (mo >= 1 && mo <= 12) {
                return Math.floor(Date.UTC(yy, mo, 0, 18, 30, 0) / 1000) + 5 * SEC_PER_DAY;
            }
        }
        return 0;
    }

    function getExpiredFnoMinEpochSec(sym) {
        const s = String(sym || '').toUpperCase().trim();
        if (s.startsWith('BSE:')) return 1691366400; // 2023-08-07
        if (s.startsWith('MCX:')) return 1539216000; // 2018-10-11
        return 1539129600; // 2018-10-10 NSE
    }

    function loadExpiredFnoCache() {
        if (_expiredFnoCache instanceof Map) return _expiredFnoCache;
        _expiredFnoCache = new Map();
        try {
            if (typeof localStorage === 'undefined') return _expiredFnoCache;
            const raw = JSON.parse(localStorage.getItem(EXPIRED_FNO_STORE_KEY) || '{}');
            const now = Date.now();
            for (const [k, v] of Object.entries(raw || {})) {
                if (v && Number(v.expiresAt || 0) > now) _expiredFnoCache.set(k, v);
            }
        } catch (_) {}
        return _expiredFnoCache;
    }

    function isKnownExpiredFno(sym, nowSec = Math.floor(Date.now() / 1000)) {
        const s = String(sym || '').toUpperCase().trim();
        if (!s || !isFnoContractSymbol(s)) return false;
        const map = loadExpiredFnoCache();
        const hit = map.get(s);
        if (hit && (!hit.expiresAt || Date.now() <= hit.expiresAt)) return true;
        if (hit && hit.expiresAt && Date.now() > hit.expiresAt) map.delete(s);
        const approxEnd = inferFnoApproxEndSec(s);
        if (approxEnd > 0 && Number(nowSec) > approxEnd) {
            markExpiredFnoSymbol(s);
            return true;
        }
        return false;
    }

    function markExpiredFnoSymbol(sym) {
        const s = String(sym || '').toUpperCase().trim();
        if (!s || !isFnoContractSymbol(s)) return false;
        const map = loadExpiredFnoCache();
        if (!map.has(s)) {
            map.set(s, { at: Date.now(), expiresAt: Date.now() + 30 * 86400000 });
            try {
                if (typeof localStorage !== 'undefined') {
                    const obj = {};
                    let count = 0;
                    const now = Date.now();
                    for (const [k, v] of map.entries()) {
                        if (v && Number(v.expiresAt || 0) > now && count++ < 200) obj[k] = v;
                    }
                    localStorage.setItem(EXPIRED_FNO_STORE_KEY, JSON.stringify(obj));
                }
            } catch (_) {}
        }
        return true;
    }

    function normalizeExpiredFnoResolution(resolution) {
        const s = String(resolution || '1').toUpperCase().trim();
        if (s === '1D' || s === 'D') return '1D';
        if (s === '1W' || s === 'W') return '1W';
        if (s === '1M' || s === 'M') return '1M';
        return s || '1';
    }

    function toIstYmd(sec) {
        return new Date((Math.floor(Number(sec) || 0) + 19800) * 1000).toISOString().slice(0, 10);
    }

    function getExpiredFnoChunkWindowSec(resolution, sym = '') {
        const s = String(resolution || '1').toUpperCase().trim();
        if (/^\d*(S|T)$/.test(s)) return 25 * SEC_PER_DAY;
        if (/^\d*(D|W|M)$/.test(s)) return 350 * SEC_PER_DAY;
        return isWeeklyFnoContract(sym) ? 25 * SEC_PER_DAY : 60 * SEC_PER_DAY;
    }

    function parseExpiredFnoPayload(data) {
        if (!data || typeof data !== 'object') return { ok: false, bars: [], error: 'invalid_json' };
        if (data.s === 'no_data') return { ok: true, bars: [], noData: true, isEnd: false };
        if (data.s !== 'ok') return { ok: false, bars: [], code: data.code, error: String(data.message || data.s || 'expired_fno_error') };
        const cols = Array.isArray(data.columns) ? data.columns : null;
        const idx = (name, defIdx) => (cols && cols.indexOf(name) >= 0) ? cols.indexOf(name) : defIdx;
        const iT = idx('timestamp', 0), iO = idx('open', 1), iH = idx('high', 2), iL = idx('low', 3), iC = idx('close', 4), iV = idx('volume', 5);
        const bars = [];
        for (const c of (Array.isArray(data.candles) ? data.candles : [])) {
            if (!Array.isArray(c) || c.length < 5) continue;
            const ts = Number(c[iT]);
            if (!Number.isFinite(ts) || ts <= 0) continue;
            bars.push({ time: ts < 1e12 ? ts * 1000 : ts, open: Number(c[iO]), high: Number(c[iH]), low: Number(c[iL]), close: Number(c[iC]), volume: Number(c[iV] ?? 0) });
        }
        bars.sort((a, b) => a.time - b.time);
        return { ok: true, bars, noData: bars.length === 0, isEnd: false };
    }

    async function _fetchOfficialDataWithRetry(url, api) {
        if (!api || !api.token) return { res: null, json: null, status: 401 };
        for (let attempt = 0; attempt < 2; attempt++) {
            const res = await fetch(url, { headers: { Authorization: api.token }, _tvFrSilent: true, signal: AbortSignal.timeout(15000) });
            const json = await res.json().catch(() => null);
            if ((res.status === 401 || /token|expired|unauthori/i.test(String(json?.message || ''))) && attempt === 0) {
                const active = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
                if (active && active.webuiRefreshToken && typeof api.isRefreshExpired === 'function' && !api.isRefreshExpired(active) && typeof api.refreshAccountToken === 'function') {
                    const rf = await api.refreshAccountToken(active.id, false).catch(() => null);
                    if (rf && rf.success && api.token) continue;
                }
            }
            return { res, json, status: res ? res.status : 0 };
        }
        return { res: null, json: null, status: 401 };
    }

    async function fetchExpiredFnoChunk(opts = {}, api = global.FyersAPI) {
        if (!api || !api.token) return { ok: false, bars: [], error: 'api_token_required_for_expired_fno', noAuth: true };
        const qHit = readQuotaExhausted();
        if (qHit) return { ok: false, bars: [], quotaExhausted: true, cooldown: true, verifiedHttp200: false, status: 422, code: -50, error: qHit.message };
        const sym = String(opts.symbol || ''), expCap = inferFnoApproxEndSec(sym);
        let toSec = Number(opts.toSec) || 0;
        if (expCap > 0 && toSec > expCap) toSec = expCap;
        const fromSec = Math.min(Number(opts.fromSec) || 0, Math.max(0, toSec - SEC_PER_DAY));
        const resNorm = normalizeExpiredFnoResolution(opts.resolution), nowMs = Date.now();
        const failKey = `${sym}|${resNorm}|${toIstYmd(fromSec)}|${toIstYmd(toSec)}`;
        const symCd = _symCooldownUntil.get(sym);
        if (symCd && nowMs < symCd.until) return { ok: false, bars: [], cooldown: true, verifiedHttp200: false, status: symCd.status || 422, error: symCd.error || 'expired_fno_cooldown' };
        const fkHit = _chunkFailCache.get(failKey);
        if (fkHit && nowMs < fkHit.until) return { ok: false, bars: [], cooldown: true, verifiedHttp200: false, status: fkHit.status || 422, error: fkHit.error || 'expired_fno_cached_fail' };
        const buildUrl = (fS, tS, incOi) => `${EXPIRED_FNO_DATA_URL}?${new URLSearchParams({
            symbol: sym, resolution: resNorm, date_format: '1', range_from: toIstYmd(fS), range_to: toIstYmd(Math.max(fS, tS)), include_oi: incOi ? '1' : '0'
        }).toString()}`;
        const tryFetch = async (fS, tS, incOi) => {
            const { res, json, status } = await _fetchOfficialDataWithRetry(buildUrl(fS, tS, incOi), api);
            if (!res || status !== 200) {
                const errStr = extractFyersErrMsg(json, status);
                const quotaExhausted = /plan limit|requests\/day|expired f&o.*limit|fyers prime|daily limit/i.test(errStr);
                return { ok: false, bars: [], quotaExhausted, verifiedHttp200: false, status, code: json && json.code, error: errStr };
            }
            return { ...parseExpiredFnoPayload(json), verifiedHttp200: true, status };
        };
        try {
            let out = await tryFetch(fromSec, toSec, opts.includeOi !== false);
            if (out.quotaExhausted) {
                markQuotaExhausted(out.error);
                return { ...out, cooldown: true, verifiedHttp200: false };
            }
            if (!out.ok && out.status === 422 && (toSec - fromSec) > 15 * SEC_PER_DAY) {
                const shrunkFrom = Math.max(fromSec, toSec - 14 * SEC_PER_DAY);
                const r2 = await tryFetch(shrunkFrom, toSec, opts.includeOi !== false);
                if (r2.quotaExhausted) { markQuotaExhausted(r2.error); return { ...r2, cooldown: true, verifiedHttp200: false }; }
                if (r2.ok) { out = r2; out.clampedFromSec = shrunkFrom; }
                else out = r2;
            }
            if (!out.ok) {
                const ttl = (out.status === 422 || out.status === 400 || out.status === 404) ? 600000 : 60000;
                _chunkFailCache.set(failKey, { until: Date.now() + ttl, status: out.status, error: out.error });
                if (out.status === 422) _symCooldownUntil.set(sym, { until: Date.now() + 600000, status: 422, error: out.error });
            } else {
                _symCooldownUntil.delete(sym);
                _chunkFailCache.delete(failKey);
            }
            return { ...out, verifiedHttp200: Boolean(out.ok && out.status === 200) };
        } catch (e) {
            const msg = (e && e.message) || 'expired_fno_network_error';
            _chunkFailCache.set(failKey, { until: Date.now() + 60000, status: 0, error: msg });
            return { ok: false, bars: [], verifiedHttp200: false, error: msg };
        }
    }

    async function getExpiredFnoExpiryDates(symbol, rangeFrom, rangeTo, api = global.FyersAPI) {
        if (!api || !api.token || !symbol) return { s: 'error', error: 'api_token_required' };
        const params = new URLSearchParams({
            symbol: String(symbol),
            range_from: String(rangeFrom),
            range_to: String(rangeTo),
            date_format: typeof rangeFrom === 'number' ? '0' : '1'
        });
        const { json, status } = await _fetchOfficialDataWithRetry(`${EXPIRED_FNO_EXPIRY_URL}?${params.toString()}`, api);
        return json || { s: 'error', code: status };
    }

    async function getExpiredFnoContracts(symbol, expiryDate, api = global.FyersAPI) {
        if (!api || !api.token || !symbol || !expiryDate) return { s: 'error', error: 'api_token_required' };
        const params = new URLSearchParams({ symbol: String(symbol), expiry_date: String(expiryDate) });
        const { json, status } = await _fetchOfficialDataWithRetry(`${EXPIRED_FNO_CONTRACTS_URL}?${params.toString()}`, api);
        return json || { s: 'error', code: status };
    }

    function getSearchFallbackSymbols(query, exchange, symbolType) {
        const q = String(query || '').toUpperCase().trim();
        if (!q || !/(?:FUT|\d+(?:CE|PE))$/.test(q)) return [];
        const body = q.includes(':') ? q.split(':').pop() : q;
        let ex = q.includes(':') ? q.split(':')[0] : (exchange || '');
        if (!ex) ex = /(SENSEX|BANKEX)/.test(body) ? 'BSE' : /(CRUDE|GOLD|SILVER|NATURALGAS|NATGAS|COPPER|ZINC|LEAD|ALUM)/.test(body) ? 'MCX' : 'NSE';
        if (exchange && exchange !== ex) return [];
        const type = body.endsWith('FUT') ? 'futures' : 'option';
        if (symbolType && symbolType !== type) return [];
        return [{ symbol: body, ticker: `${ex}:${body}`, full_name: `${ex}:${body}`, description: `${body} (F&O / Expired)`, exchange: ex, type }];
    }

    global.FyersExpiredFno = {
        EXPIRED_FNO_EXPIRY_URL,
        EXPIRED_FNO_CONTRACTS_URL,
        EXPIRED_FNO_DATA_URL,
        isFnoContractSymbol,
        isWeeklyFnoContract,
        inferFnoApproxEndSec,
        getExpiredFnoMinEpochSec,
        isKnownExpiredFno,
        markExpiredFnoSymbol,
        normalizeExpiredFnoResolution,
        getExpiredFnoChunkWindowSec,
        parseExpiredFnoPayload,
        fetchExpiredFnoChunk,
        getExpiredFnoExpiryDates,
        getExpiredFnoContracts,
        getSearchFallbackSymbols
    };
})(typeof window !== 'undefined' ? window : globalThis);
