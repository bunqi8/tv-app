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
    const SEC_PER_DAY = 86400;
    const WINDOW_DAILY_SEC = 20 * 365 * SEC_PER_DAY;
    const WINDOW_INTRADAY_SEC = 365 * SEC_PER_DAY;
    const WINDOW_SECONDS_SEC = 30 * SEC_PER_DAY;

    let _cachedTokenAccId = '';
    let _cachedTokenId = '';
    let _indusCorsBlocked = false;
    let _corsNoticeShown = false;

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

    async function resolveWebuiTokenId(api = global.FyersAPI, forceRefresh = false) {
        if (!api) return '';
        let acc = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
        if ((!acc || !acc.webuiAccessToken) && typeof api.getAccounts === 'function') {
            acc = (api.getAccounts() || []).find((a) => a && a.webuiAccessToken) || acc;
        }
        if (!acc || !acc.webuiAccessToken) return '';

        const isExpired = typeof api.isWebuiExpired === 'function' && api.isWebuiExpired(acc);
        if ((forceRefresh || isExpired) && typeof api.refreshAccountToken === 'function' && !(typeof api.isRefreshExpired === 'function' && api.isRefreshExpired(acc))) {
            try {
                const rf = await api.refreshAccountToken(acc.id, false);
                if (rf && rf.success) {
                    acc = (typeof api.getAccounts === 'function' && api.getAccounts().find((a) => a && a.id === acc.id)) || acc;
                    _cachedTokenAccId = '';
                    _cachedTokenId = '';
                }
            } catch (_) {}
        }

        if (!forceRefresh && _cachedTokenId && _cachedTokenAccId === String(acc.id || '')) {
            return _cachedTokenId;
        }
        let rawWebui = acc.webuiAccessToken;
        if (typeof api.getDecryptedAccount === 'function') {
            try {
                const dec = await api.getDecryptedAccount(acc);
                if (dec && dec.webuiAccessToken) rawWebui = dec.webuiAccessToken;
            } catch (_) {}
        } else if (typeof api.decryptSensitive === 'function' && String(rawWebui).startsWith('enc:v1:')) {
            try { rawWebui = await api.decryptSensitive(rawWebui); } catch (_) {}
        }

        let tid = extractTokenIdFromJwt(String(rawWebui || '').trim().replace(/^\./, ''));
        if (!tid && !forceRefresh && typeof api.refreshAccountToken === 'function' && !(typeof api.isRefreshExpired === 'function' && api.isRefreshExpired(acc))) {
            try {
                const rf = await api.refreshAccountToken(acc.id, false);
                if (rf && rf.success) {
                    const refreshedAcc = (typeof api.getAccounts === 'function' && api.getAccounts().find((a) => a && a.id === acc.id)) || acc;
                    let raw2 = refreshedAcc.webuiAccessToken || '';
                    if (typeof api.getDecryptedAccount === 'function') {
                        const dec2 = await api.getDecryptedAccount(refreshedAcc).catch(() => null);
                        if (dec2 && dec2.webuiAccessToken) raw2 = dec2.webuiAccessToken;
                    }
                    tid = extractTokenIdFromJwt(String(raw2).trim().replace(/^\./, ''));
                }
            } catch (_) {}
        }
        if (!tid && rawWebui) {
            const p = decodeJwtPayload(String(rawWebui).trim().replace(/^\./, ''));
            console.warn('[FyersIndus] Missing athash/token_id in WebUI JWT; keys:', p ? Object.keys(p).join(',') : 'unparseable');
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
                    return { ok: false, bars: [], verifiedHttp200: false, status: res ? res.status : 0, error: (json && json.message) || `HTTP ${res ? res.status : 0}` };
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
            const inv = this._invalidSymbols?.get(normSym);
            if (inv) return { data: [], isEnd: true, invalidSymbol: true, hadError: true, errorMsg: inv.msg };

            const bc = global.TVBarCache;
            const nowSec = Math.floor(Date.now() / 1000);
            const intervalSec = bc ? bc.getResolutionIntervalSec(resolution) : 60;
            const existing = bc ? await bc.readBars('FYERS', normSym, resolution, from, to) : { bars: [], ranges: [] };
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
                            }
                        }

                        // Backup fallback to official /data/history only when Indus unavailable or failed
                        if (!chunkOk && origGetDeepHistory && this.token && curTo > gapFrom) {
                            curFrom = backupFrom;
                            verifiedStartSec = curFrom;
                            const bRes = await origGetDeepHistory(normSym, resolution, curFrom, curTo);
                            chunkBars = Array.isArray(bRes) ? bRes : (bRes.data || []);
                            chunkOk = !bRes?.hadError;
                            chunkHttp200 = Boolean(bRes?.verifiedHttp200);
                            chunkIsEnd = Boolean(bRes?.isEnd);
                            if (bRes?.errorMsg) errorMsg = bRes.errorMsg;
                            if (bRes?.invalidSymbol) { isEnd = true; hadError = true; break; }
                        }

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

            if (bc) {
                const finalRead = await bc.readBars('FYERS', normSym, resolution, from, to);
                if (finalRead.bars.length > 0) {
                    return { data: finalRead.bars, isEnd, invalidSymbol: Boolean(this._invalidSymbols?.has(normSym)), hadError: false, errorMsg: '' };
                }
                return { data: [], isEnd, invalidSymbol: Boolean(this._invalidSymbols?.has(normSym)), hadError, errorMsg };
            }
            if (origGetDeepHistory && this.token) return await origGetDeepHistory(normSym, resolution, from, to);
            return { data: [], isEnd, hadError, errorMsg };
        };
    }

    installFyersHistoryHooks();

    global.FyersIndusHistory = {
        INDUS_HISTORY_URL,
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
