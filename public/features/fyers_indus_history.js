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
    const VALIDATE_TOKENS_URL = 'https://api-t1.fyers.in/gk/validate_tokens';
    const SEC_PER_DAY = 86400;
    const WINDOW_DAILY_SEC = 20 * 365 * SEC_PER_DAY;
    const WINDOW_INTRADAY_SEC = 365 * SEC_PER_DAY;
    const WINDOW_SECONDS_SEC = 30 * SEC_PER_DAY;
    const CORS_COOLDOWN_MS = 45 * 1000;

    let _cachedTokenAccId = '';
    let _cachedTokenId = '';
    let _cachedTokenRaw = '';
    let _indusCorsBlockedUntil = 0;
    let _verifyCorsBlockedUntil = 0;
    let _bridgeRelayCooldownUntil = 0;
    let _bridgeRelayFailedUrl = '';
    let _corsNoticeShown = false;
    let _verifiedTokenSig = '';
    let _verifiedTokenOkAt = 0;
    let _verifiedRefreshOk = true;
    let _lastVerifyForceAt = 0;
    let _lastRefreshAt = 0;
    let _authInFlight = null;
    const _historyLocks = new Map();
    const _bgFillScheduled = new Set();
    const _bgPromises = new Map();

    function getExpiredMod() {
        return global.FyersExpiredFno || null;
    }

    async function ensureExpiredFnoLoaded() {
        if (global.FyersExpiredFno) return global.FyersExpiredFno;
        if (typeof global.TVLazyLoadFeature === 'function') {
            try { await global.TVLazyLoadFeature('features/fyers_expired_fno.js?v=20261219fef5', { immediate: true }); } catch (_) {}
        }
        return global.FyersExpiredFno || null;
    }

    function noteBridgeRelayFail(tr) {
        _bridgeRelayFailedUrl = (tr && tr.cleanUrl) || '';
        _bridgeRelayCooldownUntil = Date.now() + 30000;
    }

    function resolveBridgeRelay() {
        const mt5 = global.MT5API;
        if (!mt5) return null;
        const ep = (typeof mt5.getActiveEndpoint === 'function' ? mt5.getActiveEndpoint() : null)
            || (Array.isArray(mt5.endpoints) ? mt5.endpoints.find((e) => e && e.enabled !== false && e.status !== 'offline' && e.status !== 'unauthorized' && !(mt5._isPlaceholderEndpointUrl && mt5._isPlaceholderEndpointUrl(e.url))) : null);
        if (!ep || ep.enabled === false || ep.status === 'offline' || ep.status === 'unauthorized' || !ep.url) return null;
        const clean = String(ep.url).trim().replace(/\/+$/, '');
        if (!/^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)/i.test(clean)) return null;
        if (Date.now() < _bridgeRelayCooldownUntil && clean === _bridgeRelayFailedUrl) return null;
        const epApiKey = (typeof mt5._getCleanSecret === 'function' ? mt5._getCleanSecret(ep.apiKey || '') : String(ep.apiKey || '').trim());
        const hdrs = typeof mt5.getReqHeaders === 'function' ? { ...mt5.getReqHeaders(ep) } : {};
        if (!hdrs['X-Bridge-Key'] && /^Bearer\s+/i.test(hdrs.Authorization || '')) hdrs['X-Bridge-Key'] = hdrs.Authorization.replace(/^Bearer\s+/i, '').trim();
        delete hdrs.Authorization;
        delete hdrs['Content-Type'];
        return { kind: 'bridge', cleanUrl: clean, base: `${clean}/api/fyers-relay`, headers: hdrs, epApiKey, mt5Api: mt5 };
    }

    async function buildBridgeFyersAuthHeaders(tr, rawWebui, tokenId = '', refreshToken = '') {
        const authStr = String(rawWebui || '').trim(), tidStr = String(tokenId || '').trim(), refStr = String(refreshToken || '').trim();
        if (!authStr) return {};
        if (tr && tr.mt5Api && typeof tr.mt5Api.encryptE2EPayload === 'function' && tr.epApiKey) {
            try {
                const env = { auth: authStr, ts: Date.now() };
                if (tidStr) env.token_id = tidStr;
                if (refStr) env.refresh_token = refStr;
                const enc = await tr.mt5Api.encryptE2EPayload(JSON.stringify(env), tr.epApiKey);
                if (enc) return { 'X-Fyers-Auth-E2E': enc };
            } catch (_) {}
        }
        return { 'X-Fyers-Auth': authStr, ...(refStr ? { 'X-Fyers-Refresh-Token': refStr } : {}) };
    }

    function resolveIndusTransports() {
        const list = [];
        const br = resolveBridgeRelay();
        if (br) list.push(br);
        const worker = resolveIndusRelayUrl();
        if (worker && Date.now() >= _indusCorsBlockedUntil) {
            list.push({ kind: 'worker', base: worker, headers: getRelayHeaders() });
        }
        if ((!isThirdPartyWebOrigin() || isIndusExtensionEnabled()) && Date.now() >= _indusCorsBlockedUntil) {
            list.push({ kind: 'direct', base: '', headers: {} });
        }
        return list;
    }

    function resolveIndusRelayUrl() {
        let raw = global.TV_FYERS_INDUS_PROXY || '';
        if (!raw) {
            try { raw = (typeof localStorage !== 'undefined' && localStorage.getItem('tv_fyers_cors_proxy_url')) || ''; } catch (_) {}
        }
        const s = String(raw || '').trim().replace(/\/+$/, '');
        return /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)/i.test(s) ? s : '';
    }

    function isIndusExtensionEnabled() {
        try {
            return typeof localStorage !== 'undefined' && localStorage.getItem('tv_fyers_cors_ext_enabled') === '1';
        } catch (_) { return false; }
    }

    function getRelayHeaders() {
        try {
            const k = typeof localStorage !== 'undefined' ? String(localStorage.getItem('tv_fyers_cors_relay_key') || '').trim() : '';
            return k ? { 'X-Relay-Key': k } : {};
        } catch (_) { return {}; }
    }

    function isThirdPartyWebOrigin() {
        const h = String(global.location?.hostname || '').toLowerCase().trim();
        return Boolean(h && !h.endsWith('.fyers.in'));
    }

    function isCorsBlocked() {
        return resolveIndusTransports().length === 0;
    }

    function resetCorsState() {
        _indusCorsBlockedUntil = 0;
        _verifyCorsBlockedUntil = 0;
        _bridgeRelayCooldownUntil = 0;
        _corsNoticeShown = false;
    }

    function notifyIndusCorsOnce(resolution = '') {
        const res = String(resolution || '').toUpperCase().trim();
        const needsIndusOnly = /^\d*(S|T)$/.test(res);
        const isTouchOnly = Boolean(typeof global.matchMedia === 'function' && global.matchMedia('(pointer: coarse)').matches && !global.matchMedia('(pointer: fine)').matches);
        if (_corsNoticeShown) return;
        _corsNoticeShown = true;
        const msg = 'FYERS Indus API (/indus/history for 5S & 1Y/20Y) is unreachable due to CORS. Set your free Cloudflare Worker / VPS Relay URL in Fyers Engine Settings (zero extension needed).';
        console.warn('[FyersIndus]', msg);
        if (!needsIndusOnly || isTouchOnly) return;
        try {
            if (global.FyersAPI && typeof global.FyersAPI.showToast === 'function') global.FyersAPI.showToast(msg, 'warning', 8000);
            else if (global.TVNotify && typeof global.TVNotify.show === 'function') global.TVNotify.show({ message: msg, type: 'warning', duration: 8000 });
        } catch (_) {}
    }

    function canUseIndusDirect() {
        return !isCorsBlocked();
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

    function isWebuiAccessJwt(token) {
        const raw = String(token || '').trim().replace(/^\./, '');
        if (!raw || (raw.includes(':') && raw.split(':').length === 2)) return false;
        const p = decodeJwtPayload(raw);
        if (!p || typeof p !== 'object') return false;
        const d = p.data && typeof p.data === 'object' ? p.data : null;
        return Boolean(p.at_hash || p.athash || (d && d.athash));
    }

    async function verifyWebuiToken(rawWebui, opts = {}) {
        const tok = String(rawWebui || '').trim().replace(/^\./, ''), refTok = String(opts?.refreshToken || '').trim().replace(/^\./, '');
        if (!tok) return { ok: false, inconclusive: true };
        if (!isWebuiAccessJwt(tok)) return { ok: false, unsupportedTokenType: true, error: 'verify_token_webui_access_only' };
        const transports = resolveIndusTransports();
        if (!transports.length) return { ok: false, inconclusive: true };
        const sig = `${tok.slice(-24)}:${refTok.slice(-12)}`, now = Date.now(), ttlMs = opts?.force ? 10000 : 900000;
        if (_verifiedTokenSig === sig && (now - _verifiedTokenOkAt) < ttlMs) return { ok: true, cached: true, validate_access_token: true, validate_refresh_token: _verifiedRefreshOk };
        if (opts?.force && _verifiedTokenSig === sig && (now - _lastVerifyForceAt) < 10000) return { ok: true, cached: true };
        if (opts?.force) _lastVerifyForceAt = now;
        const useValidate = Boolean(refTok);
        for (const tr of transports) {
            if (tr.kind === 'direct' && Date.now() < _verifyCorsBlockedUntil) continue;
            try {
                const url = tr.base ? `${tr.base}/${useValidate ? 'validate_tokens' : 'verify_token'}` : (useValidate ? VALIDATE_TOKENS_URL : VERIFY_TOKEN_URL);
                const authHdrs = tr.kind === 'bridge' ? await buildBridgeFyersAuthHeaders(tr, tok, '', useValidate ? refTok : '') : (useValidate ? { Authorization: `Bearer ${tok}`, Refresh_token: refTok } : { authorization: tok });
                const res = await fetch(url, { method: 'GET', credentials: 'omit', headers: { ...tr.headers, ...authHdrs }, _tvFrSilent: true, signal: AbortSignal.timeout(6000) });
                const json = await res.json().catch(() => null);
                if (res?.status === 200 && json && (json.s === 'ok' || Number(json.code) === 200)) {
                    if (useValidate && typeof json.validate_access_token === 'boolean') {
                        const accOk = json.validate_access_token === true, refOk = json.validate_refresh_token !== false;
                        if (accOk) { _verifiedTokenSig = sig; _verifiedTokenOkAt = Date.now(); _verifiedRefreshOk = refOk; return { ok: true, validate_access_token: true, validate_refresh_token: refOk }; }
                        return { ok: false, validate_access_token: false, validate_refresh_token: refOk, error: refOk ? 'access_token_invalid' : 'both_tokens_invalid' };
                    }
                    _verifiedTokenSig = sig; _verifiedTokenOkAt = Date.now(); return { ok: true, fy_id: json.fy_id, app_id: json.app_id };
                }
                if (tr.kind === 'bridge' && (!res || res.status === 404 || res.status >= 500)) { _bridgeRelayCooldownUntil = Date.now() + 120000; continue; }
                return { ok: false, status: res ? res.status : 0, error: (json && json.message) || 'invalid_token' };
            } catch (e) {
                if (tr.kind === 'bridge') { _bridgeRelayCooldownUntil = Date.now() + 120000; continue; }
                if (e && e.name === 'TypeError' && tr.kind === 'direct') _verifyCorsBlockedUntil = Date.now() + CORS_COOLDOWN_MS;
            }
        }
        return { ok: false, inconclusive: true };
    }

    async function _resolveWebuiAuthInner(api, verifyFirst) {
        let acc = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
        if ((!acc || !acc.webuiAccessToken) && typeof api.getAccounts === 'function') {
            acc = (api.getAccounts() || []).find((a) => a && a.webuiAccessToken) || acc;
        }
        if (!acc || !acc.webuiAccessToken) return { tokenId: '', rawWebui: '' };

        const readDecryptedPair = async (targetAcc) => {
            let raw = targetAcc.webuiAccessToken || '', ref = targetAcc.webuiRefreshToken || '';
            if (typeof api.getDecryptedAccount === 'function') {
                try { const dec = await api.getDecryptedAccount(targetAcc); if (dec?.webuiAccessToken) raw = dec.webuiAccessToken; if (dec?.webuiRefreshToken) ref = dec.webuiRefreshToken; } catch (_) {}
            } else if (typeof api.decryptSensitive === 'function') {
                if (String(raw).startsWith('enc:v1:')) try { raw = await api.decryptSensitive(raw); } catch (_) {}
                if (String(ref).startsWith('enc:v1:')) try { ref = await api.decryptSensitive(ref); } catch (_) {}
            }
            return { rawWebui: String(raw || '').trim().replace(/^\./, ''), rawRefresh: String(ref || '').trim().replace(/^\./, '') };
        };
        let { rawWebui, rawRefresh } = await readDecryptedPair(acc);
        let tid = extractTokenIdFromJwt(rawWebui);
        const jwtExp = Number((decodeJwtPayload(rawWebui) || {}).exp || 0), nowSec = Math.floor(Date.now() / 1000);
        const jwtAliveByClaim = jwtExp > 0 && jwtExp > nowSec;
        const isExpired = jwtExp > 0 ? !jwtAliveByClaim : Boolean(typeof api.isWebuiExpired === 'function' && api.isWebuiExpired(acc));
        let shouldRefresh = !rawWebui || !tid || isExpired, canAttemptRefresh = true;
        if (rawWebui && tid && (verifyFirst || isExpired)) {
            const vRes = await verifyWebuiToken(rawWebui, { force: Boolean(verifyFirst), refreshToken: rawRefresh });
            if (vRes?.ok) shouldRefresh = false;
            else if (vRes && !vRes.inconclusive && !vRes.unsupportedTokenType) {
                shouldRefresh = vRes.validate_refresh_token !== false;
                if (vRes.validate_refresh_token === false) canAttemptRefresh = false;
            } else if (verifyFirst && jwtAliveByClaim) shouldRefresh = false;
        }
        if (shouldRefresh && canAttemptRefresh && (Date.now() - _lastRefreshAt) >= 45000 && typeof api.refreshAccountToken === 'function' && !(typeof api.isRefreshExpired === 'function' && api.isRefreshExpired(acc))) {
            _lastRefreshAt = Date.now();
            try {
                const rf = await api.refreshAccountToken(acc.id, false);
                if (rf && rf.success) {
                    acc = (typeof api.getAccounts === 'function' && api.getAccounts().find((a) => a && a.id === acc.id)) || acc;
                    _cachedTokenAccId = ''; _cachedTokenId = ''; _cachedTokenRaw = '';
                    ({ rawWebui, rawRefresh } = await readDecryptedPair(acc));
                    tid = extractTokenIdFromJwt(rawWebui);
                }
            } catch (_) {}
        }

        if (!tid && rawWebui) {
            const p = decodeJwtPayload(rawWebui);
            console.warn('[FyersIndus] Missing at_hash/athash/token_id in WebUI JWT; keys:', p ? Object.keys(p).join(',') : 'unparseable');
        }
        if (tid && rawWebui) {
            _cachedTokenAccId = String(acc.id || '');
            _cachedTokenId = tid;
            _cachedTokenRaw = rawWebui;
        }
        return { tokenId: tid, rawWebui, refreshed: shouldRefresh };
    }

    async function resolveWebuiAuth(api = global.FyersAPI, verifyOnIssue = false) {
        if (!api) return { tokenId: '', rawWebui: '' };
        if (_authInFlight) return await _authInFlight;
        if (!verifyOnIssue && _cachedTokenId && _cachedTokenRaw) {
            const exp = Number((decodeJwtPayload(_cachedTokenRaw) || {}).exp || 0);
            if (!exp || exp > Math.floor(Date.now() / 1000) + 30) {
                return { tokenId: _cachedTokenId, rawWebui: _cachedTokenRaw };
            }
        }
        _authInFlight = _resolveWebuiAuthInner(api, Boolean(verifyOnIssue)).finally(() => { _authInFlight = null; });
        return await _authInFlight;
    }

    async function resolveWebuiTokenId(api = global.FyersAPI, verifyOnIssue = false) {
        const res = await resolveWebuiAuth(api, verifyOnIssue);
        return res.tokenId || '';
    }

    function parseIndusHistoryPayload(data, spanSec = 0, minCoverageForEnd = 0) {
        if (!data || typeof data !== 'object') return { ok: false, bars: [], error: 'invalid_json' };
        if (data.s === 'no_data') {
            const nextTime = data.nextTime != null ? Number(data.nextTime) : null;
            const trueEnd = !nextTime && minCoverageForEnd > 0 && spanSec >= minCoverageForEnd;
            return { ok: true, bars: [], noData: true, isEnd: trueEnd, nextTime };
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
                    time: ts < 1e10 ? ts * 1000 : ts,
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
                    time: ts < 1e10 ? ts * 1000 : ts,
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

    function buildIndusUrl({ symbol, resolution, fromSec, toSec, tokenId, countback = 500, contFlag = 0, baseOverride = null, omitTokenId = false }) {
        const tS = Math.ceil(Number(toSec)), fS = Math.max(Math.floor(Number(fromSec)), tS - getMaxChunkWindowSec(resolution));
        const params = new URLSearchParams({
            symbol: String(symbol), resolution: normalizeIndusResolution(resolution), from: String(fS), to: String(tS),
            ...(omitTokenId ? {} : { token_id: String(tokenId) }),
            dataReq: String(Math.floor(Date.now() / 1000)),
            contFlag: String(contFlag ? 1 : 0),
            countback: String(Math.max(300, Number(countback) || 500)),
            currencyCode: 'INR'
        });
        const relay = baseOverride != null ? baseOverride : (resolveIndusTransports()[0]?.base || '');
        const base = relay ? `${relay}/history` : INDUS_HISTORY_URL;
        return `${base}?${params.toString()}`;
    }

    async function fetchIndusChunk(opts = {}, api = global.FyersAPI) {
        const transports = resolveIndusTransports();
        if (!transports.length) return { ok: false, bars: [], error: 'indus_cors_origin_restricted', corsBlocked: true };
        let { tokenId, rawWebui } = await resolveWebuiAuth(api, false);
        if (!tokenId) return { ok: false, bars: [], error: 'no_webui_token_id', noAuth: true };

        let lastErr = { ok: false, bars: [], verifiedHttp200: false, error: 'network_error' };
        for (const tr of transports) {
            let authRetried = false;
            while (true) {
                try {
                    const hdrs = { ...(tr.headers || {}) };
                    let omitTokenId = false;
                    if (rawWebui) {
                        if (tr.kind === 'bridge') {
                            const bHdrs = await buildBridgeFyersAuthHeaders(tr, rawWebui, tokenId);
                            Object.assign(hdrs, bHdrs);
                            omitTokenId = Boolean(bHdrs['X-Fyers-Auth-E2E']);
                        } else {
                            hdrs.authorization = rawWebui;
                        }
                    }
                    const url = buildIndusUrl({ ...opts, tokenId, baseOverride: tr.base, omitTokenId });
                    const fetchOpts = { method: 'GET', credentials: 'omit', _tvFrSilent: true };
                    if (Object.keys(hdrs).length) fetchOpts.headers = hdrs;
                    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') fetchOpts.signal = AbortSignal.timeout(30000);
                    const res = await fetch(url, fetchOpts);
                    let json = null, rawBytes = Number(res?.headers?.get?.('x-relay-upstream-bytes') || 0), truncated = Boolean(res?.headers?.get?.('x-relay-truncated') === '1');
                    if (res && typeof res.text === 'function') {
                        const txt = await res.text().catch(() => '');
                        if (!rawBytes) rawBytes = txt.length;
                        if (txt) { try { json = JSON.parse(txt); } catch (_) { truncated = true; } }
                    } else if (res && typeof res.json === 'function') {
                        json = await res.json().catch(() => { truncated = true; return null; });
                    }
                    const isFyersTokenErr = res && (res.status === 401 || res.status === 403 || (json && /token|expired|unauthori/i.test(String(json.message || '')))) && !(tr.kind === 'bridge' && res.status === 403);
                    if (tr.kind === 'bridge' && (!res || res.status === 404 || res.status === 502 || res.status === 503)) {
                        if (json?.message === 'upstream_json_truncated' || json?.message === 'upstream_response_too_large') lastErr = { ok: false, bars: [], verifiedHttp200: false, status: res.status, rawBytes, truncated: true, error: json.message };
                        noteBridgeRelayFail(tr);
                        break; // Fall over cleanly to Worker / Direct
                    }
                    if (isFyersTokenErr && !authRetried) {
                        authRetried = true;
                        const refreshed = await resolveWebuiAuth(api, true);
                        if (refreshed.tokenId && (refreshed.tokenId !== tokenId || refreshed.rawWebui !== rawWebui)) { tokenId = refreshed.tokenId; rawWebui = refreshed.rawWebui; continue; }
                    }
                    if (!res || res.status !== 200) {
                        if (res && res.status === 429 && !authRetried) { authRetried = true; await new Promise((r) => setTimeout(r, 400)); continue; }
                        return { ok: false, bars: [], verifiedHttp200: false, status: res ? res.status : 0, rawBytes, truncated, code: json && json.code, error: (json && (json.message || json.errmsg)) || `HTTP ${res ? res.status : 0}` };
                    }
                    if (truncated || !json) {
                        return { ok: false, bars: [], verifiedHttp200: false, status: res.status, rawBytes, truncated: true, error: `json_truncated${rawBytes ? ` (${(rawBytes / 1048576).toFixed(1)} MB)` : ''}` };
                    }
                    const parsed = parseIndusHistoryPayload(json, Number(opts.toSec || 0) - Number(opts.fromSec || 0), Number(opts.minCoverageForEnd || 0));
                    return { ...parsed, rawBytes, verifiedHttp200: Boolean(parsed.ok && res.status === 200), status: res.status };
                } catch (e) {
                    if (tr.kind === 'bridge') {
                        noteBridgeRelayFail(tr);
                        lastErr = { ok: false, bars: [], verifiedHttp200: false, error: (e && e.message) || 'bridge_relay_unreachable' };
                        break;
                    }
                    if (e && e.name === 'TypeError' && tr.kind === 'direct') {
                        _indusCorsBlockedUntil = Date.now() + CORS_COOLDOWN_MS;
                        lastErr = { ok: false, bars: [], verifiedHttp200: false, corsBlocked: true, error: (e && e.message) || 'indus_cors_origin_restricted' };
                        break;
                    }
                    lastErr = { ok: false, bars: [], verifiedHttp200: false, error: (e && e.message) || 'network_error' };
                    break;
                }
            }
        }
        return lastErr;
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

        const innerDeep = async (symbol, resolution, from, to, opts = {}) => {
            const normSym = typeof api.normalizeSymbol === 'function' ? api.normalizeSymbol(symbol) : String(symbol || '').toUpperCase().trim();
            if (!normSym) return { data: [], isEnd: false };
            const expMod = await ensureExpiredFnoLoaded();
            const inv = checkInvalidSymbol(api, normSym);
            const bc = global.TVBarCache;
            const startEpoch = bc?.getClearEpoch ? bc.getClearEpoch() : null;
            const nowSec = Math.floor(Date.now() / 1000);
            const intervalSec = bc ? bc.getResolutionIntervalSec(resolution) : 60;
            const preRead = bc ? await bc.readBars('FYERS', normSym, resolution, from, to) : { bars: [], allBars: [], ranges: [], updatedAt: 0 };
            if (inv) return { data: preRead.bars || [], isEnd: true, invalidSymbol: true, hadError: false, errorMsg: '' };
            const windowSec = getMaxChunkWindowSec(resolution);
            const isFno = Boolean(expMod && expMod.isFnoContractSymbol(normSym));
            const marketClosed = Boolean(global.getMarketStatus && global.getMarketStatus(normSym)?.isOpen === false);
            if (bc && !(opts && opts._bgFill)) {
                const preGaps = bc.findUncoveredGaps(preRead.ranges, from, to, { nowSec, intervalSec, liveTailSec: intervalSec * 2 });
                const plannedPre = bc.planGapRequests ? bc.planGapRequests(preGaps, { nowSec, liveTailSec: intervalSec * 2, updatedAtMs: preRead.updatedAt, windowSec, marketClosed }) : preGaps;
                if (plannedPre.length === 0) {
                    return { data: preRead.bars || [], isEnd: Boolean((preRead.ranges || []).some((r) => r.isEnd && r.start <= from)), nextBarTimeSec: bc.findNextEarlierBarSec ? bc.findNextEarlierBarSec(preRead.allBars, from) : 0, invalidSymbol: false, hadError: false, errorMsg: '' };
                }
            }

            const lockKey = `${normSym}|${bc ? bc.canonResolution(resolution) : String(resolution || '').toUpperCase().trim()}`;
            const prevLock = _historyLocks.get(lockKey) || Promise.resolve();
            const isBgFill = Boolean(opts && opts._bgFill);
            let bgPendingRange = null;
            const runTask = prevLock.catch(() => {}).then(async () => {
                const tNow = Math.floor(Date.now() / 1000);
                const existing = bc ? await bc.readBars('FYERS', normSym, resolution, from, to) : { bars: [], allBars: [], ranges: [], updatedAt: 0 };
                const rawGaps = bc ? bc.findUncoveredGaps(existing.ranges, from, to, { nowSec: tNow, intervalSec, liveTailSec: intervalSec * 2 }) : [{ from, to }];
                const canIndus = hasWebuiHistoryAuth(api);
                let useExpiredFno = Boolean(isFno && expMod.isKnownExpiredFno(normSym, tNow));
                const backupWin = /^\d*(D|W|M)$/.test(String(resolution || '').toUpperCase()) ? 360 * SEC_PER_DAY : (/^\d*(S|T)$/.test(String(resolution || '').toUpperCase()) ? 28 * SEC_PER_DAY : 90 * SEC_PER_DAY);
                const activeWin = (useExpiredFno && expMod) ? expMod.getExpiredFnoChunkWindowSec(resolution, normSym) : ((canIndus && canUseIndusDirect()) ? windowSec : backupWin);
                const gaps = bc && bc.planGapRequests ? bc.planGapRequests(rawGaps, { nowSec: tNow, liveTailSec: intervalSec * 2, updatedAtMs: existing.updatedAt, windowSec: activeWin, marketClosed }) : rawGaps;
                let isEnd = Boolean((existing.ranges || []).some((r) => r.isEnd && r.start <= from));
                let hadError = false, errorMsg = '', expiredRecoveredBars = [], derivedBars = [], liveFetchedBars = [];
                const _rRaw = String(resolution || '').trim();
                const _isBaseTf = global.TVCacheHub?.isBaseTF ? global.TVCacheHub.isBaseTF(_rRaw) : (!(_rRaw === '1M' || /^(1MO|1MN|MN1|MN|MONTH|MONTHLY)$/i.test(_rRaw)) && /^(1|1m|D|1D|5S|1S|\d*T)$/i.test(_rRaw.replace(/\s+/g, '')));

                if ((canIndus || api.token) && gaps.length > 0) {
                    const sortedRanges = (existing.ranges || []).slice().sort((a, b) => a.start - b.start);
                    const maxCoveredEnd = sortedRanges.length ? sortedRanges[sortedRanges.length - 1].end : 0;
                    const minCoverageForEnd = Math.min(windowSec * 0.5, /^\d*(S|T)$/.test(String(resolution || '').toUpperCase()) ? 7 * SEC_PER_DAY : 30 * SEC_PER_DAY);
                    for (let gi = gaps.length - 1; gi >= 0; gi--) {
                        let curTo = gaps[gi].to, gapFrom = gaps[gi].from, prevCoveredEnd = 0, nextCoveredStart = 0;
                        for (const sr of sortedRanges) { if (sr.end <= gapFrom) prevCoveredEnd = Math.max(prevCoveredEnd, sr.end); if (sr.start >= curTo && (!nextCoveredStart || sr.start < nextCoveredStart)) nextCoveredStart = sr.start; }
                        const isLiveTailOnly = rawGaps.length === 1 && rawGaps[0].from >= tNow - intervalSec * 4;
                        if (!isLiveTailOnly && nextCoveredStart > curTo && (nextCoveredStart - curTo) <= 14 * SEC_PER_DAY) curTo = nextCoveredStart;
                        const approxExpEnd = isFno && expMod ? expMod.inferFnoApproxEndSec(normSym) : 0;
                        const isInteriorGap = prevCoveredEnd > 0 && curTo <= maxCoveredEnd;
                        const maxExpLifeSec = isFno && expMod?.isWeeklyFnoContract?.(normSym) ? 75 * SEC_PER_DAY : 180 * SEC_PER_DAY;
                        const expFloorSec = (useExpiredFno && !isInteriorGap && approxExpEnd > 0) ? approxExpEnd - maxExpLifeSec : 0;
                        if (expFloorSec > 0 && curTo <= expFloorSec) { isEnd = true; break; }
                        const effectiveFrom = isInteriorGap ? gapFrom : (useExpiredFno ? Math.max(gapFrom, expFloorSec > 0 ? expFloorSec : curTo - activeWin) : Math.max(prevCoveredEnd, Math.min(gapFrom, curTo - activeWin)));
                        let jumpedToExpiry = false, emptyExpChunks = 0, loopCount = 0;

                        while (curTo > effectiveFrom && (!isBgFill || loopCount < 5)) {
                            loopCount++;
                            const chunkWin = useExpiredFno && expMod ? expMod.getExpiredFnoChunkWindowSec(resolution, normSym) : ((canIndus && canUseIndusDirect()) ? windowSec : backupWin);
                            let curFrom = Math.max(effectiveFrom, curTo - chunkWin), shrunk100d = false;
                            let chunkBars = [], chunkOk = false, chunkHttp200 = false, chunkIsEnd = false, verifiedStartSec = curFrom, coverageToSec = curTo, nextJumpToSec = 0, indusCorsFail = false, lastCallHttpStatus = 0, usedEndpoint = '', rawBytes = 0, indusFailNote = '';
                            const callReason = (opts && opts.reason) || (isBgFill ? 'bg_fill' : (isInteriorGap ? 'gap_fill' : (isLiveTailOnly ? 'live_tail' : (existing.ranges?.length ? 'scroll_back' : 'initial_load'))));

                            if (canIndus && canUseIndusDirect() && !useExpiredFno && /^\d*(S|T)$/i.test(String(resolution || '')) && curTo < (tNow - 30 * SEC_PER_DAY)) {
                                chunkOk = true; chunkHttp200 = true; chunkIsEnd = true; usedEndpoint = 'indus_30d_cap'; verifiedStartSec = curFrom;
                            } else if (canIndus && canUseIndusDirect() && !useExpiredFno) {
                                const indusAttempt = async (fSec, tSec) => {
                                    const cb = Math.min(50000, Math.max(500, Math.ceil((tSec - fSec) / Math.max(1, intervalSec)) + 20));
                                    return fetchIndusChunk({ symbol: normSym, resolution, fromSec: fSec, toSec: tSec, countback: cb, minCoverageForEnd: isInteriorGap ? 0 : minCoverageForEnd }, api);
                                };
                                let r = await indusAttempt(curFrom, curTo);
                                if (!r.ok && (r.status === 200 || r.status === 422) && !r.corsBlocked && !r.noAuth && !r.truncated && (curTo - curFrom) > 100 * SEC_PER_DAY && !isInvalidSymbolErr({ code: r.code, message: r.error }, r.status)) {
                                    const shrunkFrom = Math.max(curFrom, curTo - 100 * SEC_PER_DAY), r2 = await indusAttempt(shrunkFrom, curTo);
                                    if (r2.ok && r2.verifiedHttp200) { r = r2; curFrom = shrunkFrom; verifiedStartSec = shrunkFrom; shrunk100d = true; }
                                }
                                lastCallHttpStatus = Number(r.status || 0); rawBytes = Number(r.rawBytes || 0);
                                if (r.ok && r.verifiedHttp200) {
                                    if (isFno && expMod && api.token && r.noData && r.bars.length === 0 && !(existing.allBars || []).length && (!approxExpEnd || tNow > approxExpEnd - 7 * SEC_PER_DAY)) {
                                        useExpiredFno = true; expMod.markExpiredFnoSymbol(normSym);
                                    } else {
                                        chunkOk = true; chunkHttp200 = true; usedEndpoint = 'indus'; chunkBars = r.bars; chunkIsEnd = isInteriorGap ? false : Boolean(r.isEnd);
                                        if (r.noData && r.nextTime) {
                                            if (!isInteriorGap && r.nextTime > curFrom && r.nextTime < curTo) verifiedStartSec = r.nextTime;
                                            else if (!isInteriorGap && r.nextTime <= curFrom) { chunkIsEnd = false; nextJumpToSec = r.nextTime + Math.max(60, intervalSec); }
                                        } else if (chunkBars.length >= 400 && !chunkIsEnd) {
                                            const firstBarSec = Math.floor(Number(chunkBars[0].time) / 1000);
                                            if (firstBarSec > curFrom + Math.max(7 * SEC_PER_DAY, intervalSec * 200) && firstBarSec < curTo) verifiedStartSec = firstBarSec;
                                        }
                                    }
                                } else {
                                    if (r.corsBlocked) indusCorsFail = true;
                                    if (/^\d*(S|T)$/i.test(String(resolution || '')) && (Number(r.code) === -50 || /invalid input|seconds resolution/i.test(String(r.error || ''))) && curFrom < (tNow - 28 * SEC_PER_DAY)) {
                                        chunkOk = true; chunkHttp200 = true; chunkIsEnd = true; usedEndpoint = 'indus_30d_cap'; verifiedStartSec = curFrom;
                                    } else {
                                        errorMsg = r.error || errorMsg; indusFailNote = `indus: ${r.error || `HTTP ${lastCallHttpStatus}`}`;
                                        if (isFno && expMod && api.token && isInvalidSymbolErr({ code: r.code, message: r.error }, r.status)) { useExpiredFno = true; expMod.markExpiredFnoSymbol(normSym); }
                                        else if (markInvalidSymbol(api, normSym, { code: r.code, message: r.error }, r.status, { expiredFnoChecked: !isFno })) { isEnd = true; hadError = false; break; }
                                    }
                                }
                            }

                            if (!chunkOk && !isEnd && !useExpiredFno && !/^\d*(S|T)$/i.test(String(resolution || '')) && origGetDeepHistory && api.token && curTo > gapFrom) {
                                curFrom = Math.max(gapFrom, curTo - backupWin);
                                verifiedStartSec = curFrom;
                                const bRes = await origGetDeepHistory(normSym, resolution, curFrom, curTo);
                                chunkBars = (Array.isArray(bRes?.fullData) && bRes.fullData.length >= (bRes?.data?.length || 0)) ? bRes.fullData : (Array.isArray(bRes) ? bRes : (bRes.data || []));
                                if (Number.isFinite(bRes?.fetchedFromSec) && bRes.fetchedFromSec < verifiedStartSec) verifiedStartSec = bRes.fetchedFromSec;
                                chunkOk = !bRes?.hadError; chunkHttp200 = Boolean(bRes?.verifiedHttp200 || chunkBars.length > 0); usedEndpoint = 'data'; chunkIsEnd = Boolean(bRes?.isEnd);
                                if (bRes?.errorMsg) errorMsg = bRes.errorMsg;
                                if (!chunkOk && isFno && expMod && isInvalidSymbolErr({ message: errorMsg }, 422)) {
                                    useExpiredFno = true; expMod.markExpiredFnoSymbol(normSym);
                                } else if (bRes?.invalidSymbol) { isEnd = true; hadError = false; break; }
                            }

                            if (!chunkOk && !isEnd && useExpiredFno && expMod && api.token) {
                                const expWin = expMod.getExpiredFnoChunkWindowSec(resolution, normSym);
                                const minEpoch = expMod.getExpiredFnoMinEpochSec(normSym);
                                let eTo = curTo;
                                if (!jumpedToExpiry && approxExpEnd > minEpoch && eTo > approxExpEnd + 2 * SEC_PER_DAY) { coverageToSec = curTo; eTo = approxExpEnd; jumpedToExpiry = true; }
                                curFrom = Math.max(minEpoch, eTo - expWin);
                                verifiedStartSec = curFrom;
                                const eRes = await expMod.fetchExpiredFnoChunk({ symbol: normSym, resolution, fromSec: curFrom, toSec: eTo }, api);
                                if (eRes.ok && eRes.verifiedHttp200) {
                                    chunkOk = true; chunkHttp200 = true; usedEndpoint = 'expired_fno'; chunkBars = eRes.bars || []; curTo = eTo;
                                    if (eRes.clampedFromSec > 0) { curFrom = eRes.clampedFromSec; verifiedStartSec = eRes.clampedFromSec; }
                                    const firstExSec = (existing.allBars || []).length ? Math.floor(Number(existing.allBars[0].time) / 1000) : 0;
                                    emptyExpChunks = chunkBars.length === 0 ? emptyExpChunks + 1 : 0;
                                    if (curFrom <= minEpoch || emptyExpChunks >= 2 || (chunkBars.length === 0 && firstExSec > 0 && eTo <= firstExSec)) chunkIsEnd = true;
                                    if (chunkBars.length > 0 && eTo < from) expiredRecoveredBars = chunkBars.concat(expiredRecoveredBars);
                                } else {
                                    usedEndpoint = 'expired_fno'; lastCallHttpStatus = Number(eRes.status || 0); errorMsg = eRes.error || errorMsg;
                                    if (markInvalidSymbol(api, normSym, { code: eRes.code, message: eRes.error }, eRes.status, { expiredFnoChecked: true }) || eRes.quotaExhausted || eRes.cooldown || eRes.status === 422) { isEnd = true; hadError = false; break; }
                                }
                            }

                            if (indusCorsFail && !chunkOk && !isEnd) notifyIndusCorsOnce(resolution);
                            if (isEnd) break;
                            if (!chunkOk) {
                                if (bc && bc.recordCallAttempt && (startEpoch === null || !bc.getClearEpoch || bc.getClearEpoch() === startEpoch) && !(curFrom < gapFrom && curTo <= gapFrom)) {
                                    await bc.recordCallAttempt('FYERS', normSym, resolution, { ok: false, status: lastCallHttpStatus, fromSec: curFrom, toSec: coverageToSec, tvFromSec: from, tvToSec: to, rawBytes, completeness: indusFailNote.includes('truncat') ? 'json_truncated' : 'failed', outcome: 'failed', reason: callReason, endpoint: usedEndpoint || 'indus', error: errorMsg || 'request_failed' });
                                }
                                if (curFrom < gapFrom && curTo <= gapFrom) break;
                                hadError = true; break;
                            }

                            if (startEpoch !== null && bc?.getClearEpoch && bc.getClearEpoch() !== startEpoch) { isEnd = true; break; }
                            if (!_isBaseTf && chunkBars.length > 0) derivedBars = derivedBars.concat(chunkBars);
                            if (_isBaseTf && chunkBars.length > 0) liveFetchedBars = liveFetchedBars.concat(chunkBars);
                            if (bc && _isBaseTf && (chunkHttp200 || chunkBars.length > 0)) {
                                if (chunkHttp200 && usedEndpoint !== 'indus_30d_cap' && bc.recordCallAttempt) {
                                    const apiFromSec = usedEndpoint === 'data' ? Math.min(curFrom, verifiedStartSec) : curFrom;
                                    const gotFromSec = chunkBars.length ? Math.floor(Number(chunkBars[0].time) / 1000) : 0;
                                    const gotToSec = chunkBars.length ? Math.ceil(Number(chunkBars[chunkBars.length - 1].time) / 1000) : 0;
                                    const spanNote = callReason === 'manual' || callReason === 'force_refresh' ? callReason : (usedEndpoint === 'data' ? (/^\d*(D|W|M)$/i.test(String(resolution)) ? 'data_api_cap_360d' : (/^\d*(S|T)$/i.test(String(resolution)) ? 'data_api_cap_28d' : 'data_api_cap_90d')) : (usedEndpoint === 'expired_fno' ? 'expired_fno_cap' : (shrunk100d ? 'shrunk_100d' : (isInteriorGap ? 'gap_fill' : (isLiveTailOnly ? 'live_tail' : ((prevCoveredEnd > 0 && apiFromSec <= prevCoveredEnd) ? 'prev_covered_bound' : (windowSec >= 365 * SEC_PER_DAY * 10 ? 'full_20y' : (windowSec >= 360 * SEC_PER_DAY ? 'full_1y' : 'full_30d'))))))));
                                    const headGapTrunc = chunkBars.length >= 400 && !chunkIsEnd && gotFromSec > apiFromSec + Math.max(7 * SEC_PER_DAY, intervalSec * 200);
                                    const completeness = chunkIsEnd ? 'end_reached' : (!chunkBars.length ? 'no_data' : (headGapTrunc ? 'truncated' : 'full'));
                                    await bc.recordCallAttempt('FYERS', normSym, resolution, { ok: true, status: 200, fromSec: apiFromSec, toSec: coverageToSec, tvFromSec: from, tvToSec: to, gotFromSec, gotToSec, rawBytes, spanNote, fallbackFrom: usedEndpoint !== 'indus' ? indusFailNote : '', completeness, outcome: chunkBars.length ? 'ok' : 'no_data', barsCount: chunkBars.length, reason: callReason, endpoint: usedEndpoint });
                                }
                                if (startEpoch !== null && bc?.getClearEpoch && bc.getClearEpoch() !== startEpoch) { isEnd = true; break; }
                                await bc.saveBars('FYERS', normSym, resolution, chunkBars, { fromSec: verifiedStartSec, toSec: coverageToSec, isEnd: chunkIsEnd, verifiedHttp200: chunkHttp200, maxBarsInChunk: 50000 });
                                if (chunkBars.length > 0 && global.TVPartitionStore?.saveBars) global.TVPartitionStore.saveBars('FYERS', normSym, resolution, chunkBars, { complete: true }).catch(() => {});
                            }
                            if (chunkIsEnd) { isEnd = true; break; }
                            curTo = nextJumpToSec > 0 ? Math.min(curFrom, nextJumpToSec) : (verifiedStartSec > curFrom ? verifiedStartSec : curFrom);
                            if (!isBgFill && curTo <= gapFrom) {
                                if (canIndus && canUseIndusDirect() && !useExpiredFno && !isEnd && curTo > effectiveFrom + intervalSec * 50) {
                                    bgPendingRange = { from: effectiveFrom, to: curTo };
                                }
                                break;
                            }
                        }
                        if (!hadError && expFloorSec > 0 && curTo <= expFloorSec) isEnd = true;
                        if (hadError || isEnd) break;
                    }
                }

                const isInvalidSym = Boolean(checkInvalidSymbol(api, normSym));
                if (bc) {
                    const finalRead = await bc.readBars('FYERS', normSym, resolution, from, to);
                    const nextBarTimeSec = bc.findNextEarlierBarSec ? bc.findNextEarlierBarSec(finalRead.allBars, from) : 0;
                    let outBars = finalRead.bars || [];
                    if (liveFetchedBars.length > 0) { const lm = new Map(); for (const b of outBars) lm.set(Number(b.time), b); for (const b of liveFetchedBars) { const bt = Number(b?.time || 0); if (bt >= from * 1000 && bt <= to * 1000) lm.set(bt, b); } outBars = Array.from(lm.values()).sort((a, b) => a.time - b.time); }
                    if (outBars.length > 0) return { data: outBars, isEnd, nextBarTimeSec, invalidSymbol: isInvalidSym, hadError: false, errorMsg: '', fetchHadError: hadError, fetchErrorMsg: errorMsg };
                    if (derivedBars.length > 0) {
                        const dm = new Map();
                        for (const b of derivedBars) { const bt = Number(b?.time || 0); if (bt >= from * 1000 && bt <= to * 1000) dm.set(bt, b); }
                        const ds = Array.from(dm.values()).sort((a, b) => a.time - b.time);
                        if (ds.length > 0) return { data: ds, isEnd, nextBarTimeSec, invalidSymbol: isInvalidSym, hadError: false, errorMsg: '', fetchHadError: hadError, fetchErrorMsg: errorMsg };
                    }
                    if (expiredRecoveredBars.length > 0) return { data: expiredRecoveredBars, isEnd, nextBarTimeSec, invalidSymbol: false, hadError: false, errorMsg: '' };
                    return { data: [], isEnd, nextBarTimeSec, invalidSymbol: isInvalidSym, hadError, errorMsg };
                }
                if (expiredRecoveredBars.length > 0) return { data: expiredRecoveredBars, isEnd, invalidSymbol: false, hadError: false, errorMsg: '' };
                if (origGetDeepHistory && api.token && !useExpiredFno) return await origGetDeepHistory(normSym, resolution, from, to);
                return { data: [], isEnd, hadError, errorMsg };
            });
            _historyLocks.set(lockKey, runTask);
            try { return await runTask; } finally {
                if (_historyLocks.get(lockKey) === runTask) _historyLocks.delete(lockKey);
                if (bgPendingRange && !isBgFill && !_bgFillScheduled.has(lockKey) && (startEpoch === null || !bc?.getClearEpoch || bc.getClearEpoch() === startEpoch)) {
                    _bgFillScheduled.add(lockKey);
                    const bgEp = bc?.getClearEpoch ? bc.getClearEpoch() : null;
                    const p = new Promise((r) => { const t = setTimeout(r, 80); if (t && typeof t.unref === 'function') t.unref(); })
                        .then(() => (bgEp !== null && bc?.getClearEpoch && bc.getClearEpoch() !== bgEp) ? null : api.getDeepHistory(normSym, resolution, bgPendingRange.from, bgPendingRange.to, { _bgFill: true }))
                        .catch(() => {})
                        .finally(() => { if (_bgPromises.get(lockKey) === p) _bgPromises.delete(lockKey); });
                    _bgPromises.set(lockKey, p);
                }
            }
        };
        api.getDeepHistory = function (symbol, resolution, from, to, opts = {}) { return innerDeep(symbol, resolution, from, to, opts); };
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

    function isInvalidSymbolErr(d, st) {
        const m = String(d?.message || d?.errmsg || d?.error || `HTTP ${st || 422}`);
        const c = Number(d?.code);
        return c !== -50 && (c === -300 || c === -310 || st === 404 || /invalid symbol|valid symbol|does not exist|not found|expired|no such symbol/i.test(m));
    }

    function checkInvalidSymbol(api, s) {
        const n = api && typeof api.normalizeSymbol === 'function' ? api.normalizeSymbol(s) : String(s || '').toUpperCase().trim();
        if (!n || !api) return null;
        if (!api._invalidSymbolsHydrated) {
            api._invalidSymbolsHydrated = true;
            api._invalidSymbols = loadInvalidSymbols(api._invalidSymbols);
        }
        const expMod = getExpiredMod();
        const hit = api._invalidSymbols?.get(n);
        if (hit && ((hit.expiresAt && Date.now() > hit.expiresAt) || (expMod && expMod.isFnoContractSymbol(n) && api.token && (!hit.expiredFnoChecked || Number(hit.fefV || 0) < 2)))) {
            api._invalidSymbols.delete(n);
            return null;
        }
        return hit || null;
    }

    function markInvalidSymbol(api, s, d, st, opts = {}) {
        const n = api && typeof api.normalizeSymbol === 'function' ? api.normalizeSymbol(s) : String(s || '').toUpperCase().trim();
        const m = String(d?.message || d?.errmsg || d?.error || `HTTP ${st || 422}`);
        const c = Number(d?.code);
        const expMod = getExpiredMod();
        if (!n || !api || !isInvalidSymbolErr(d, st)) return false;
        if (expMod && expMod.isFnoContractSymbol(n) && api.token && !opts.expiredFnoChecked) {
            expMod.markExpiredFnoSymbol(n);
            return false;
        }
        checkInvalidSymbol(api, n);
        api._invalidSymbols ||= new Map();
        if (!api._invalidSymbols.has(n)) {
            api._invalidSymbols.set(n, { invalid: true, code: c || -300, at: Date.now(), expiresAt: Date.now() + 43200000, expiredFnoChecked: Boolean(opts.expiredFnoChecked), fefV: 2, msg: `${m} (expired/unavailable symbol)` });
            saveInvalidSymbols(api._invalidSymbols);
            console.warn(`[FyersEngine] Skipping repeat calls for ${n}: ${m}`);
        }
        return true;
    }

    global.FyersIndusHistory = {
        INDUS_HISTORY_URL,
        VERIFY_TOKEN_URL,
        VALIDATE_TOKENS_URL,
        resolveIndusRelayUrl,
        isIndusExtensionEnabled,
        isCorsBlocked,
        resetCorsState,
        isWebuiAccessJwt,
        verifyWebuiToken,
        get isFnoContractSymbol() { return getExpiredMod()?.isFnoContractSymbol; },
        get inferFnoApproxEndSec() { return getExpiredMod()?.inferFnoApproxEndSec; },
        get isKnownExpiredFno() { return getExpiredMod()?.isKnownExpiredFno; },
        get markExpiredFnoSymbol() { return getExpiredMod()?.markExpiredFnoSymbol; },
        get parseExpiredFnoPayload() { return getExpiredMod()?.parseExpiredFnoPayload; },
        get fetchExpiredFnoChunk() { return getExpiredMod()?.fetchExpiredFnoChunk; },
        get getExpiredFnoExpiryDates() { return getExpiredMod()?.getExpiredFnoExpiryDates; },
        get getExpiredFnoContracts() { return getExpiredMod()?.getExpiredFnoContracts; },
        get getSearchFallbackSymbols() { return getExpiredMod()?.getSearchFallbackSymbols; },
        loadInvalidSymbols,
        saveInvalidSymbols,
        checkInvalidSymbol,
        markInvalidSymbol,
        getMaxChunkWindowSec,
        normalizeIndusResolution,
        extractTokenIdFromJwt,
        hasWebuiHistoryAuth,
        resolveWebuiAuth,
        resolveWebuiTokenId,
        parseIndusHistoryPayload,
        buildIndusUrl,
        fetchIndusChunk,
        installFyersHistoryHooks,
        waitForBackgroundFill: () => Promise.allSettled(Array.from(_bgPromises.values()))
    };
})(typeof window !== 'undefined' ? window : globalThis);
