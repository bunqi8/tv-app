/**
 * FYERS Indus WebUI History Engine (indus/history + TVBarCache Integration)
 * ---------------------------------------------------------------------------
 * Primary chart bar loader using FYERS WebUI endpoint:
 *   GET https://api-t1.fyers.in/indus/history?...&token_id=...
 * Benefits:
 *   - Consumes ZERO official Fyers Data API quota (official /data/history kept as backup)
 *   - Unlocks sub-minute seconds resolutions (5S, 15S, 30S, etc.)
 *   - Supports wide fetch windows per call:
 *       * Daily+ (1D/W/M): up to 20 years per call
 *       * Intraday (1..240): up to 1 year per call
 *       * Seconds (*S): up to 1 month per call
 *   - Saves gaplessly into TVBarCache (Parquet ZSTD level 7 / gzip columnar IDB)
 */
(function (global) {
    'use strict';

    const INDUS_HISTORY_URL = 'https://api-t1.fyers.in/indus/history';
    const VERIFY_TOKEN_URL = 'https://api-t1.fyers.in/gk/verify_token';
    const SEC_PER_DAY = 86400;
    const WINDOW_DAILY_SEC = 20 * 365 * SEC_PER_DAY;
    const WINDOW_INTRADAY_SEC = 365 * SEC_PER_DAY;
    const WINDOW_SECONDS_SEC = 30 * SEC_PER_DAY;

    let _cachedTokenAccId = '';
    let _cachedTokenId = '';
    let _indusCorsBlocked = false;
    let _corsNoticeShown = false;
    let _verifiedTokenSig = '';
    let _verifiedTokenOkAt = 0;

    function notifyIndusCorsOnce() {
        if (_corsNoticeShown) return;
        _corsNoticeShown = true;
        const msg = 'FYERS Indus API (/indus/history for 5S & 1Y/20Y) is blocked by browser CORS. Load tv-app/tools/fyers-browser-cors-ext in Chrome/Brave extensions (100% browser-only) and reload.';
        try {
            if (global.FyersAPI && typeof global.FyersAPI.showToast === 'function') global.FyersAPI.showToast(msg, 'warning', 9000);
            else if (global.TVNotify && typeof global.TVNotify.show === 'function') global.TVNotify.show({ message: msg, type: 'warning', duration: 9000 });
        } catch (_) {}
    }

    function canUseIndusDirect() {
        if (global.TV_FYERS_INDUS_PROXY) return true;
        return !_indusCorsBlocked;
    }

    function getMaxChunkWindowSec(resolution) {
        const s = String(resolution || '1').toUpperCase().trim();
        if (/^\d*(D|W|M)$/.test(s)) return WINDOW_DAILY_SEC;
        if (/^\d*(S|T)$/.test(s)) return WINDOW_SECONDS_SEC;
        return WINDOW_INTRADAY_SEC;
    }

    function normalizeIndusResolution(resolution) {
        const s = String(resolution || '1').toUpperCase().trim();
        if (s === 'D') return '1D';
        if (s === 'W') return '1W';
        if (s === 'M') return '1M';
        return s || '1';
    }

    function decodeJwtPayload(token) {
        if (!token || typeof token !== 'string') return null;
        if (global.FyersAPI && typeof global.FyersAPI.parseJwt === 'function') {
            return global.FyersAPI.parseJwt(token);
        }
        try {
            let clean = token.trim();
            if (clean.includes(':') && clean.split(':').length === 2 && clean.includes('.')) clean = clean.split(':')[1];
            const parts = clean.split('.');
            if (parts.length < 2) return null;
            let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            while (b64.length % 4) b64 += '=';
            return JSON.parse(atob(b64));
        } catch (_) { return null; }
    }

    function extractTokenIdFromJwt(webuiAccessToken) {
        const p = decodeJwtPayload(webuiAccessToken);
        if (!p || typeof p !== 'object') return '';
        const d = p.data && typeof p.data === 'object' ? p.data : null;
        return String(p.athash || p.at_hash || p.token_id || p.tokenId || p.tid || (d && (d.athash || d.token_id)) || '').trim();
    }

    function hasWebuiHistoryAuth(api = global.FyersAPI) {
        if (!api || typeof api.getAccounts !== 'function') return false;
        const active = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
        const candidates = active ? [active, ...(api.getAccounts() || [])] : (api.getAccounts() || []);
        for (const acc of candidates) {
            if (!acc) continue;
            if (acc.webuiAccessToken && !(typeof api.isWebuiExpired === 'function' && api.isWebuiExpired(acc))) return true;
            if (acc.webuiRefreshToken && !(typeof api.isRefreshExpired === 'function' && api.isRefreshExpired(acc))) return true;
        }
        return false;
    }

    async function verifyWebuiToken(rawWebui) {
        const tok = String(rawWebui || '').trim().replace(/^\./, '');
        if (!tok || _indusCorsBlocked) return { ok: false, inconclusive: true };
        const sig = tok.slice(-24);
        if (_verifiedTokenSig === sig && (Date.now() - _verifiedTokenOkAt) < 15 * 60 * 1000) {
            return { ok: true, cached: true };
        }
        try {
            const url = global.TV_FYERS_INDUS_PROXY ? `${String(global.TV_FYERS_INDUS_PROXY).replace(/\/+$/, '')}/verify_token` : VERIFY_TOKEN_URL;
            const res = await fetch(url, {
                method: 'GET',
                credentials: 'omit',
                headers: { authorization: tok },
                _tvFrSilent: true,
                signal: AbortSignal.timeout(6000)
            });
            const json = await res.json().catch(() => null);
            if (res && res.status === 200 && json && (json.s === 'ok' || Number(json.code) === 200)) {
                _verifiedTokenSig = sig;
                _verifiedTokenOkAt = Date.now();
                return { ok: true, fy_id: json.fy_id, app_id: json.app_id };
            }
            return { ok: false, status: res ? res.status : 0, error: (json && json.message) || 'invalid_token' };
        } catch (e) {
            if (e && e.name === 'TypeError' && !global.TV_FYERS_INDUS_PROXY) _indusCorsBlocked = true;
            return { ok: false, inconclusive: true };
        }
    }

    async function resolveWebuiTokenId(api = global.FyersAPI, forceRefresh = false) {
        if (!api) return '';
        let acc = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
        if ((!acc || !acc.webuiAccessToken) && typeof api.getAccounts === 'function') {
            acc = (api.getAccounts() || []).find((a) => a && a.webuiAccessToken) || acc;
        }
        if (!acc || !acc.webuiAccessToken) return '';

        const readDecrypted = async (targetAcc) => {
            let raw = targetAcc.webuiAccessToken || '';
            if (typeof api.getDecryptedAccount === 'function') {
                try {
                    const dec = await api.getDecryptedAccount(targetAcc);
                    if (dec && dec.webuiAccessToken) raw = dec.webuiAccessToken;
                } catch (_) {}
            } else if (typeof api.decryptSensitive === 'function' && String(raw).startsWith('enc:v1:')) {
                try { raw = await api.decryptSensitive(raw); } catch (_) {}
            }
            return String(raw || '').trim().replace(/^\./, '');
        };

        let rawWebui = await readDecrypted(acc);
        const jwtExp = Number((decodeJwtPayload(rawWebui) || {}).exp || 0);
        const jwtAliveByClaim = jwtExp > 0 && jwtExp > Math.floor(Date.now() / 1000);
        const isExpired = !jwtAliveByClaim && (typeof api.isWebuiExpired === 'function' && api.isWebuiExpired(acc));
        let tokenStillValid = !forceRefresh && !isExpired;
        if (!tokenStillValid && rawWebui && !forceRefresh) {
            const vRes = await verifyWebuiToken(rawWebui);
            if (vRes.ok) tokenStillValid = true;
        }
        if (!tokenStillValid && typeof api.refreshAccountToken === 'function' && !(typeof api.isRefreshExpired === 'function' && api.isRefreshExpired(acc))) {
            try {
                const rf = await api.refreshAccountToken(acc.id, false);
                if (rf && rf.success) {
                    acc = (typeof api.getAccounts === 'function' && api.getAccounts().find((a) => a && a.id === acc.id)) || acc;
                    _cachedTokenAccId = '';
                    _cachedTokenId = '';
                    rawWebui = await readDecrypted(acc);
                }
            } catch (_) {}
        }

        if (!forceRefresh && _cachedTokenId && _cachedTokenAccId === String(acc.id || '')) {
            return _cachedTokenId;
        }
        let tid = extractTokenIdFromJwt(rawWebui);
        if (!tid && !forceRefresh && typeof api.refreshAccountToken === 'function' && !(typeof api.isRefreshExpired === 'function' && api.isRefreshExpired(acc))) {
            try {
                const rf = await api.refreshAccountToken(acc.id, false);
                if (rf && rf.success) {
                    const refreshedAcc = (typeof api.getAccounts === 'function' && api.getAccounts().find((a) => a && a.id === acc.id)) || acc;
                    rawWebui = await readDecrypted(refreshedAcc);
                    tid = extractTokenIdFromJwt(rawWebui);
                }
            } catch (_) {}
        }
        if (!tid && rawWebui) {
            const p = decodeJwtPayload(rawWebui);
            console.warn('[FyersIndus] Missing at_hash/athash/token_id in WebUI JWT; keys:', p ? Object.keys(p).join(',') : 'unparseable');
        }
        if (tid) {
            _cachedTokenAccId = String(acc.id || '');
            _cachedTokenId = tid;
        }
        return tid;
    }

    function parseIndusHistoryPayload(data) {
        if (!data || typeof data !== 'object') return { ok: false, bars: [], error: 'invalid_json' };
        if (data.s === 'no_data') {
            const nextTime = data.nextTime != null ? Number(data.nextTime) : null;
            return { ok: true, bars: [], noData: true, isEnd: !nextTime, nextTime };
        }
        if (data.s !== 'ok') {
            return { ok: false, bars: [], code: data.code, error: String(data.message || data.s || 'indus_error') };
        }
        const bars = [];
        if (Array.isArray(data.candles)) {
            for (const c of data.candles) {
                if (!Array.isArray(c) || c.length < 5) continue;
                const ts = Number(c[0]);
                bars.push({
                    time: ts < 1e12 ? ts * 1000 : ts,
                    open: Number(c[1]),
                    high: Number(c[2]),
                    low: Number(c[3]),
                    close: Number(c[4]),
                    volume: Number(c[5] ?? 0)
                });
            }
        } else if (Array.isArray(data.t) && Array.isArray(data.c)) {
            const n = data.t.length;
            for (let i = 0; i < n; i++) {
                const ts = Number(data.t[i]);
                bars.push({
                    time: ts < 1e12 ? ts * 1000 : ts,
                    open: Number((data.o && data.o[i]) ?? data.c[i]),
                    high: Number((data.h && data.h[i]) ?? data.c[i]),
                    low: Number((data.l && data.l[i]) ?? data.c[i]),
                    close: Number(data.c[i]),
                    volume: Number((data.v && data.v[i]) ?? 0)
                });
            }
        }
        bars.sort((a, b) => a.time - b.time);
        return { ok: true, bars, noData: bars.length === 0, isEnd: false };
    }

    function buildIndusUrl({ symbol, resolution, fromSec, toSec, tokenId, countback = 500, contFlag = 0 }) {
        const params = new URLSearchParams({
            symbol: String(symbol),
            resolution: normalizeIndusResolution(resolution),
            from: String(Math.floor(Number(fromSec))),
            to: String(Math.ceil(Number(toSec))),
            token_id: String(tokenId),
            dataReq: String(Math.floor(Date.now() / 1000)),
            contFlag: String(contFlag ? 1 : 0),
            countback: String(Math.max(300, Number(countback) || 500)),
            currencyCode: 'INR'
        });
        const base = global.TV_FYERS_INDUS_PROXY ? `${String(global.TV_FYERS_INDUS_PROXY).replace(/\/+$/, '')}/history` : INDUS_HISTORY_URL;
        return `${base}?${params.toString()}`;
    }

    async function fetchIndusChunk(opts = {}, api = global.FyersAPI) {
        if (!canUseIndusDirect()) return { ok: false, bars: [], error: 'indus_cors_origin_restricted', corsBlocked: true };
        let tokenId = await resolveWebuiTokenId(api, false);
        if (!tokenId) return { ok: false, bars: [], error: 'no_webui_token_id', noAuth: true };

        for (let attempt = 0; attempt < 2; attempt++) {
            const url = buildIndusUrl({ ...opts, tokenId });
            try {
                const fetchOpts = { method: 'GET', credentials: 'omit', _tvFrSilent: true };
                if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                    fetchOpts.signal = AbortSignal.timeout(15000);
                }
                const res = await fetch(url, fetchOpts);
                const json = await res.json().catch(() => null);
                if (res && (res.status === 401 || res.status === 403 || (json && /token|expired|unauthori/i.test(String(json.message || '')))) && attempt === 0) {
                    const refreshed = await resolveWebuiTokenId(api, true);
                    if (refreshed && refreshed !== tokenId) { tokenId = refreshed; continue; }
                }
                if (!res || res.status !== 200) {
                    return { ok: false, bars: [], verifiedHttp200: false, status: res ? res.status : 0, code: json && json.code, error: (json && (json.message || json.errmsg)) || `HTTP ${res ? res.status : 0}` };
                }
                const parsed = parseIndusHistoryPayload(json);
                return { ...parsed, verifiedHttp200: Boolean(parsed.ok && res.status === 200), status: res.status };
            } catch (e) {
                if (e && e.name === 'TypeError' && !global.TV_FYERS_INDUS_PROXY) _indusCorsBlocked = true;
                return { ok: false, bars: [], verifiedHttp200: false, error: (e && e.message) || 'network_error' };
            }
        }
        return { ok: false, bars: [], error: 'indus_auth_failed' };
    }

    function installFyersHistoryHooks(api = global.FyersAPI) {
        if (!api || api._indusHistoryHooked) return;
        api._indusHistoryHooked = true;
        api.hasWebuiHistoryAuth = () => hasWebuiHistoryAuth(api);

        const origGetHistory = typeof api.getHistory === 'function' ? api.getHistory.bind(api) : null;
        const origGetDeepHistory = typeof api.getDeepHistory === 'function' ? api.getDeepHistory.bind(api) : null;

        api.getHistory = async function (symbol, resolution, from, to) {
            const res = await this.getDeepHistory(symbol, resolution, from, to);
            const list = Array.isArray(res) ? res : (res && Array.isArray(res.data) ? res.data : []);
            return list;
        };

        api.getDeepHistory = async function (symbol, resolution, from, to) {
            const normSym = typeof this.normalizeSymbol === 'function' ? this.normalizeSymbol(symbol) : String(symbol || '').toUpperCase().trim();
            if (!normSym) return { data: [], isEnd: false };
            const inv = typeof this.isSymbolHistoryInvalid === 'function' ? this.isSymbolHistoryInvalid(normSym) : this._invalidSymbols?.get(normSym);
            const bc = global.TVBarCache;
            const nowSec = Math.floor(Date.now() / 1000);
            const intervalSec = bc ? bc.getResolutionIntervalSec(resolution) : 60;
            const existing = bc ? await bc.readBars('FYERS', normSym, resolution, from, to) : { bars: [], ranges: [] };
            if (inv) {
                return { data: existing.bars || [], isEnd: true, invalidSymbol: true, hadError: false, errorMsg: '' };
            }
            const gaps = bc
                ? bc.findUncoveredGaps(existing.ranges, from, to, { nowSec, intervalSec, liveTailSec: intervalSec * 2 })
                : [{ from, to }];

            const canIndus = hasWebuiHistoryAuth(this);
            const windowSec = getMaxChunkWindowSec(resolution);
            let isEnd = Boolean((existing.ranges || []).some((r) => r.isEnd && r.start <= from));
            let hadError = false;
            let errorMsg = '';

            if ((canIndus || this.token) && gaps.length > 0) {
                const sortedRanges = (existing.ranges || []).slice().sort((a, b) => a.start - b.start);
                for (let gi = gaps.length - 1; gi >= 0; gi--) {
                    let curTo = gaps[gi].to;
                    const gapFrom = gaps[gi].from;
                    // For Indus (20y daily / 1y intraday / 30d seconds), prefetch up to full windowSec without overlapping older covered blocks
                    let prevCoveredEnd = 0;
                    for (const sr of sortedRanges) {
                        if (sr.end <= gapFrom) prevCoveredEnd = Math.max(prevCoveredEnd, sr.end);
                    }
                    const effectiveFrom = (canIndus && canUseIndusDirect())
                        ? Math.max(prevCoveredEnd, Math.min(gapFrom, curTo - windowSec))
                        : gapFrom;

                    while (curTo > effectiveFrom) {
                        const indusFrom = Math.max(effectiveFrom, curTo - windowSec);
                        const backupFrom = Math.max(gapFrom, curTo - windowSec);
                        let curFrom = indusFrom;
                        let chunkBars = [];
                        let chunkOk = false;
                        let chunkHttp200 = false;
                        let chunkIsEnd = false;
                        let verifiedStartSec = curFrom;

                        if (canIndus && canUseIndusDirect()) {
                            const countback = Math.min(50000, Math.max(500, Math.ceil((curTo - curFrom) / Math.max(1, intervalSec)) + 20));
                            const r = await fetchIndusChunk({ symbol: normSym, resolution, fromSec: curFrom, toSec: curTo, countback }, this);
                            if (r.ok && r.verifiedHttp200) {
                                chunkOk = true;
                                chunkHttp200 = true;
                                chunkBars = r.bars;
                                chunkIsEnd = Boolean(r.isEnd);
                                if (r.noData && r.nextTime && r.nextTime > curFrom && r.nextTime < curTo) {
                                    verifiedStartSec = r.nextTime;
                                }
                            } else {
                                if (_indusCorsBlocked) notifyIndusCorsOnce();
                                errorMsg = r.error || errorMsg;
                                if (typeof this._markSymbolInvalid === 'function' && this._markSymbolInvalid(normSym, { code: r.code, message: r.error }, r.status)) {
                                    isEnd = true;
                                    hadError = false;
                                    break;
                                }
                            }
                        }

                        // Backup fallback to official /data/history only when Indus unavailable or failed (skip if symbol already marked invalid)
                        if (!chunkOk && !isEnd && origGetDeepHistory && this.token && curTo > gapFrom) {
                            curFrom = backupFrom;
                            verifiedStartSec = curFrom;
                            const bRes = await origGetDeepHistory(normSym, resolution, curFrom, curTo);
                            chunkBars = Array.isArray(bRes) ? bRes : (bRes.data || []);
                            chunkOk = !bRes?.hadError;
                            chunkHttp200 = Boolean(bRes?.verifiedHttp200);
                            chunkIsEnd = Boolean(bRes?.isEnd);
                            if (bRes?.errorMsg) errorMsg = bRes.errorMsg;
                            if (bRes?.invalidSymbol) { isEnd = true; hadError = false; break; }
                        }
                        if (isEnd) break;

                        if (!chunkOk) {
                            if (curFrom < gapFrom && curTo <= gapFrom) break;
                            hadError = true;
                            break;
                        }

                        if (bc && (chunkHttp200 || chunkBars.length > 0)) {
                            await bc.saveBars('FYERS', normSym, resolution, chunkBars, {
                                fromSec: verifiedStartSec,
                                toSec: curTo,
                                isEnd: chunkIsEnd,
                                verifiedHttp200: chunkHttp200,
                                maxBarsInChunk: 50000
                            });
                        }
                        if (chunkIsEnd) { isEnd = true; break; }
                        curTo = curFrom;
                        if (curTo <= gapFrom && !(canIndus && canUseIndusDirect())) break;
                    }
                    if (hadError || isEnd) break;
                }
            }

            const isInvalidSym = Boolean(typeof this.isSymbolHistoryInvalid === 'function' ? this.isSymbolHistoryInvalid(normSym) : this._invalidSymbols?.has(normSym));
            if (bc) {
                const finalRead = await bc.readBars('FYERS', normSym, resolution, from, to);
                if (finalRead.bars.length > 0) {
                    return { data: finalRead.bars, isEnd, invalidSymbol: isInvalidSym, hadError: false, errorMsg: '' };
                }
                return { data: [], isEnd, invalidSymbol: isInvalidSym, hadError, errorMsg };
            }
            if (origGetDeepHistory && this.token) return await origGetDeepHistory(normSym, resolution, from, to);
            return { data: [], isEnd, hadError, errorMsg };
        };
    }

    installFyersHistoryHooks();

    function loadInvalidSymbols(existingMap = null) {
        const map = existingMap instanceof Map ? existingMap : new Map();
        try {
            if (typeof localStorage === 'undefined') return map;
            const raw = JSON.parse(localStorage.getItem('tv_fyers_invalid_syms_v1') || '{}');
            const now = Date.now();
            for (const [k, v] of Object.entries(raw || {})) {
                if (v && Number(v.expiresAt || 0) > now) map.set(k, v);
            }
        } catch (_) {}
        return map;
    }

    function saveInvalidSymbols(symMap) {
        try {
            if (typeof localStorage === 'undefined' || !(symMap instanceof Map)) return;
            const obj = {};
            let count = 0;
            const now = Date.now();
            for (const [k, v] of symMap.entries()) {
                if (v && Number(v.expiresAt || 0) > now && count++ < 150) obj[k] = v;
            }
            localStorage.setItem('tv_fyers_invalid_syms_v1', JSON.stringify(obj));
        } catch (_) {}
    }

    function checkInvalidSymbol(api, s) {
        const n = api && typeof api.normalizeSymbol === 'function' ? api.normalizeSymbol(s) : String(s || '').toUpperCase().trim();
        if (!n || !api) return null;
        if (!api._invalidSymbolsHydrated) {
            api._invalidSymbolsHydrated = true;
            api._invalidSymbols = loadInvalidSymbols(api._invalidSymbols);
        }
        const hit = api._invalidSymbols?.get(n);
        if (hit && hit.expiresAt && Date.now() > hit.expiresAt) { api._invalidSymbols.delete(n); return null; }
        return hit || null;
    }

    function markInvalidSymbol(api, s, d, st) {
        const n = api && typeof api.normalizeSymbol === 'function' ? api.normalizeSymbol(s) : String(s || '').toUpperCase().trim();
        const m = String(d?.message || d?.errmsg || d?.error || `HTTP ${st || 422}`);
        const c = Number(d?.code);
        if (!n || !api || c === -50 || !(c === -300 || c === -310 || st === 404 || /invalid symbol|valid symbol|does not exist|not found|expired|no such symbol/i.test(m))) return false;
        checkInvalidSymbol(api, n);
        api._invalidSymbols ||= new Map();
        if (!api._invalidSymbols.has(n)) {
            api._invalidSymbols.set(n, { invalid: true, code: c || -300, at: Date.now(), expiresAt: Date.now() + 43200000, msg: `${m} (expired/unavailable symbol)` });
            saveInvalidSymbols(api._invalidSymbols);
            console.warn(`[FyersEngine] Skipping repeat calls for ${n}: ${m}`);
        }
        return true;
    }

    global.FyersIndusHistory = {
        INDUS_HISTORY_URL,
        VERIFY_TOKEN_URL,
        verifyWebuiToken,
        loadInvalidSymbols,
        saveInvalidSymbols,
        checkInvalidSymbol,
        markInvalidSymbol,
        getMaxChunkWindowSec,
        normalizeIndusResolution,
        extractTokenIdFromJwt,
        hasWebuiHistoryAuth,
        resolveWebuiTokenId,
        parseIndusHistoryPayload,
        buildIndusUrl,
        fetchIndusChunk,
        installFyersHistoryHooks
    };
})(typeof window !== 'undefined' ? window : globalThis);
