/**
 * MT5 Quick-Tunnel Resilience & Security Guard
 * - Strict trycloudflare.com hostname + SSRF-safe tunnel_migration validation
 * - CORS DoH (DNS-over-HTTPS) pre-flight check to suppress NXDOMAIN console floods
 * - Fail-open when offline / DoH unreachable so real connectivity is never blocked
 */
(function initMt5TunnelGuard(global) {
    'use strict';

    const QUICK_HOST_RE = /^[a-z0-9-]{4,64}\.trycloudflare\.com$/i;
    const SAFE_PATH_RE = /^(?:\/[a-zA-Z0-9_-]+)*$/;
    const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';
    const POSITIVE_TTL_MS = 15000;
    const NEGATIVE_TTL_MS = 3500;
    const MAX_CACHE_ENTRIES = 48;

    const dnsCache = new Map();
    const inflight = new Map();

    function normalizeBaseUrl(rawUrl) {
        return String(rawUrl || '').trim().replace(/\/+$/, '');
    }

    function isQuickTunnelHost(hostname) {
        return QUICK_HOST_RE.test(String(hostname || '').trim());
    }

    function extractQuickTunnelHost(rawUrl) {
        const s = normalizeBaseUrl(rawUrl);
        if (!s) return '';
        try {
            const parsed = new URL(s);
            const host = String(parsed.hostname || '').toLowerCase();
            return isQuickTunnelHost(host) ? host : '';
        } catch (_) {
            return '';
        }
    }

    function isLoopbackHost(hostname) {
        const h = String(hostname || '').toLowerCase();
        return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
    }

    /**
     * Validates an in-band tunnel_migration URL against SSRF, scheme downgrade,
     * credential injection, and domain-hijack vectors.
     */
    function validateMigrationUrl(rawNewUrl, currentEpUrl) {
        const cleanNew = normalizeBaseUrl(rawNewUrl);
        if (!cleanNew || cleanNew.length > 512 || /[\s"'<>\\]/.test(cleanNew) || cleanNew.includes('..')) {
            return null;
        }
        let nextUrl;
        try {
            nextUrl = new URL(cleanNew);
        } catch (_) {
            return null;
        }
        if (nextUrl.username || nextUrl.password || nextUrl.hash || nextUrl.search) {
            return null;
        }
        const pathNorm = (nextUrl.pathname || '').replace(/\/+$/, '');
        if (!SAFE_PATH_RE.test(pathNorm)) {
            return null;
        }

        let curUrl = null;
        try {
            const cleanCur = normalizeBaseUrl(currentEpUrl);
            if (cleanCur) curUrl = new URL(cleanCur);
        } catch (_) {}

        const bothLoopback = Boolean(curUrl && isLoopbackHost(curUrl.hostname) && isLoopbackHost(nextUrl.hostname) && curUrl.hostname.toLowerCase() === nextUrl.hostname.toLowerCase());
        if (nextUrl.protocol !== 'https:' && !bothLoopback) {
            return null;
        }

        const nextHost = String(nextUrl.hostname || '').toLowerCase();
        if (curUrl) {
            const curHost = String(curUrl.hostname || '').toLowerCase();
            const sameOrigin = (nextUrl.protocol === curUrl.protocol && nextHost === curHost && nextUrl.port === curUrl.port);
            if (!sameOrigin) {
                // Non-same-origin transitions are strictly confined to verified Quick Tunnel hostnames
                if (!isQuickTunnelHost(curHost) || !isQuickTunnelHost(nextHost)) {
                    return null;
                }
            }
        } else if (!isQuickTunnelHost(nextHost)) {
            return null;
        }

        return `${nextUrl.origin}${pathNorm}`;
    }

    function _pruneCache() {
        while (dnsCache.size > MAX_CACHE_ENTRIES) {
            const firstKey = dnsCache.keys().next().value;
            if (!firstKey) break;
            dnsCache.delete(firstKey);
        }
    }

    function invalidateDnsCache(rawUrl) {
        const host = extractQuickTunnelHost(rawUrl);
        if (host) dnsCache.delete(host);
    }

    function peekQuickTunnelDns(rawUrl) {
        const host = extractQuickTunnelHost(rawUrl);
        if (!host) return { ok: true, reason: 'not_quick_tunnel', nxdomain: false, cached: true };
        const entry = dnsCache.get(host);
        if (entry && Date.now() < entry.expiresAt) {
            return { ...entry.result, cached: true };
        }
        return null;
    }

    /**
     * Resolves a Quick Tunnel hostname via Cloudflare DoH before browser fetch/WebSocket.
     * Never leaks LAN/custom hostnames; fails open when offline or DoH is unreachable.
     */
    async function checkQuickTunnelDns(rawUrl, opts = {}) {
        const host = extractQuickTunnelHost(rawUrl);
        if (!host) return { ok: true, reason: 'not_quick_tunnel', nxdomain: false };

        if (!opts.force) {
            const cached = peekQuickTunnelDns(rawUrl);
            if (cached) return cached;
        }
        if (inflight.has(host)) return inflight.get(host);

        const timeoutMs = Math.max(500, Math.min(4000, Number(opts.timeoutMs) || 2500));
        const p = (async () => {
            try {
                if (typeof fetch !== 'function') {
                    return { ok: true, reason: 'doh_unavailable', inconclusive: true, nxdomain: false };
                }
                const fetchOpts = { headers: { Accept: 'application/dns-json' }, _tvFrSilent: true };
                if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                    fetchOpts.signal = AbortSignal.timeout(timeoutMs);
                }
                const res = await fetch(`${DOH_ENDPOINT}?name=${encodeURIComponent(host)}&type=A`, fetchOpts);
                if (!res || !res.ok) {
                    const out = { ok: true, reason: `doh_http_${res ? res.status : 0}`, inconclusive: true, nxdomain: false };
                    dnsCache.set(host, { result: out, expiresAt: Date.now() + 15000 });
                    return out;
                }
                const data = await res.json();
                const status = Number(data && data.Status);
                if (status === 3) {
                    const out = { ok: false, nxdomain: true, reason: 'nxdomain', host };
                    dnsCache.set(host, { result: out, expiresAt: Date.now() + NEGATIVE_TTL_MS });
                    _pruneCache();
                    return out;
                }
                const out = { ok: true, nxdomain: false, reason: status === 0 ? 'resolved' : `status_${status}`, host };
                dnsCache.set(host, { result: out, expiresAt: Date.now() + POSITIVE_TTL_MS });
                _pruneCache();
                return out;
            } catch (_) {
                const out = { ok: true, reason: 'doh_inconclusive', inconclusive: true, nxdomain: false };
                dnsCache.set(host, { result: out, expiresAt: Date.now() + 15000 });
                _pruneCache();
                return out;
            } finally {
                inflight.delete(host);
            }
        })();

        inflight.set(host, p);
        return p;
    }

    /**
     * Unified guard for non-sync endpoint/account callers (orders, positions, symbols, bars, stealth, copier).
     * Prevents offline/paused/NXDOMAIN error floods without blocking manual forced probes or trade commands.
     */
    function canFetchEndpointResource(api, ep, accountId = null, opts = {}) {
        if (!ep || !ep.enabled || !ep.url || ep.status === 'unauthorized') return false;
        if (api && typeof api._isPlaceholderEndpointUrl === 'function' && api._isPlaceholderEndpointUrl(ep.url)) return false;
        if (opts.force) return true;

        const sock = api && api.wsSockets && api.wsSockets.get(ep.id);
        const wsOpen = Boolean(sock && sock.readyState === 1);
        const allowUnknown = Boolean(opts.allowUnknown && ep.status === 'unknown');
        if (ep.status !== 'online' && !allowUnknown && !(opts.allowConnectingWs && wsOpen)) return false;
        if (ep._nextRetryAt && Date.now() < ep._nextRetryAt && !wsOpen) return false;

        const cachedDns = peekQuickTunnelDns(ep.url);
        if (cachedDns && cachedDns.nxdomain) return false;

        if (accountId && api) {
            if (typeof api.isAccountPaused === 'function' && api.isAccountPaused(accountId)) return false;
            if (opts.requireConnectedAccount !== false && Array.isArray(api.accounts)) {
                const acc = api.accounts.find(a => String(a.id) === String(accountId) || String(a.login) === String(accountId));
                if (acc && acc.is_connected === false) return false;
            }
        }
        return true;
    }

    let _fastRecoverPromise = null;
    /**
     * Fast recovery path for offline/stale endpoints:
     * Queries Gist independently of dead-URL backoff, verifies Quick Tunnel DNS via DoH before probing,
     * and wakes sockets + accounts + active chart the moment any bridge becomes reachable.
     */
    async function fastRecoverEndpoints(api, opts = {}) {
        if (!api || _fastRecoverPromise) return _fastRecoverPromise || { recovered: 0 };
        const manual = Boolean(opts.manual);
        const run = async () => {
            const now = Date.now();
            const eps = (api.endpoints || []).filter(e => e && e.enabled && e.status !== 'unauthorized');
            const targetEpsRaw = manual ? eps : eps.filter(e => e.status !== 'online');
            if (targetEpsRaw.length === 0) return { recovered: 0, nxdomainCount: 0 };

            // Cross-tab dedupe via BroadcastChannel: if a sibling tab is already healing, skip duplicate Gist/bridge spam!
            const coord = typeof window !== 'undefined' ? window.TVHealCoord : null;
            if (!manual && coord && coord.isRemoteHealActive?.('fleet_recover')) {
                return { recovered: 0, nxdomainCount: 0, deferredToSiblingTab: true };
            }
            coord?.broadcastHealStart?.('fleet_recover', 10000);

            // Prioritize the currently opened chart's routed endpoint FIRST, then heal all others in parallel
            const targetEps = coord?.orderEndpointsChartFirst ? coord.orderEndpointsChartFirst(targetEpsRaw, api) : targetEpsRaw;
            let anyReadyToProbe = false;
            let nxdomainCount = 0;
            const probeOne = async (ep) => {
                if (manual) api._resetEndpointBackoff?.(ep);
                const gistCool = manual ? 0 : ((typeof document !== 'undefined' && document.hidden) ? 10000 : 4000);
                if (ep.gistId && (manual || !ep._lastFastGistPollAt || (now - ep._lastFastGistPollAt >= gistCool))) {
                    ep._lastFastGistPollAt = now;
                    const gRes = await api.syncEndpointFromGist?.(ep.id, false).catch(() => null);
                    if (gRes && gRes.changed) {
                        invalidateDnsCache(ep.url);
                        coord?.broadcastEndpointUpdated?.(ep.id, ep.url, ep.status || '');
                    }
                }
                if (isQuickTunnelHost(extractQuickTunnelHost(ep.url))) {
                    const dns = await checkQuickTunnelDns(ep.url, { force: true });
                    if (dns && dns.nxdomain) {
                        nxdomainCount++;
                        ep._offlineReason = 'tunnel_dns_nxdomain';
                        api._noteEndpointFailure?.(ep, 'Quick Tunnel DNS offline / propagating (NXDOMAIN)');
                        return false;
                    }
                    ep._offlineReason = null;
                    api._resetEndpointBackoff?.(ep);
                    return true;
                } else if (!api._isPlaceholderEndpointUrl?.(ep.url)) {
                    ep._offlineReason = null;
                    return Boolean(manual || api._canProbeEndpoint?.(ep, false));
                }
                return false;
            };
            // Heal opened chart's endpoint FIRST so visible chart recovers fastest; remaining endpoints heal in parallel!
            if (targetEps.length > 0 && await probeOne(targetEps[0])) anyReadyToProbe = true;
            if (targetEps.length > 1) {
                const restRes = await Promise.allSettled(targetEps.slice(1).map((ep) => probeOne(ep)));
                if (restRes.some((r) => r.status === 'fulfilled' && r.value)) anyReadyToProbe = true;
            }

            if (anyReadyToProbe) {
                try { await api.syncAccounts(true); } catch (_) {}
                api.ensureWebSocket?.();
            } else {
                api.notifyAccountListeners?.();
            }
            const onlineNow = (api.endpoints || []).filter(e => e && e.enabled && e.status === 'online').length;
            coord?.broadcastHealDone?.('fleet_recover', { recovered: onlineNow });
            coord?.syncChartOverlay?.();
            return { recovered: onlineNow, nxdomainCount };
        };
        _fastRecoverPromise = run().finally(() => { _fastRecoverPromise = null; });
        return _fastRecoverPromise;
    }

    /**
     * Manual Ping/Test helper with DoH pre-flight so checking an offline Quick Tunnel
     * syncs Gist automatically without flooding Console Logs with NXDOMAIN fetches.
     */
    async function testSingleEndpointSmart(api, endpointId, retry = false, opts = {}) {
        const ep = (api.endpoints || []).find(e => e.id === endpointId);
        if (!ep) return { success: false, error: 'Endpoint not found' };
        api._resetEndpointBackoff?.(ep);

        if (isQuickTunnelHost(extractQuickTunnelHost(ep.url))) {
            const maxDnsWait = opts.waitForTunnel ? 3 : 1;
            let dns = await checkQuickTunnelDns(ep.url, { force: true });
            if (dns && dns.nxdomain && ep.gistId && !retry) {
                const sync = await api.syncEndpointFromGist?.(endpointId, false).catch(() => null);
                if (sync && sync.success && sync.changed) {
                    invalidateDnsCache(ep.url);
                    return testSingleEndpointSmart(api, endpointId, true, { waitForTunnel: true });
                }
            }
            for (let i = 1; i < maxDnsWait && dns && dns.nxdomain; i++) {
                await new Promise(r => setTimeout(r, 1500));
                dns = await checkQuickTunnelDns(ep.url, { force: true });
            }
            if (dns && dns.nxdomain) {
                ep.status = 'offline';
                ep._offlineReason = 'tunnel_dns_nxdomain';
                ep.error = 'Quick Tunnel DNS not reachable (NXDOMAIN) — auto-recovery monitoring Gist';
                api.saveConfig?.();
                api.notifyAccountListeners?.();
                return { success: false, nxdomain: true, error: ep.error };
            }
            ep._offlineReason = null;
        }
        return null; // Caller falls through to live /health + /api/accounts HTTP check
    }

    const CHART_HEAL_DELAYS_MS = [1200, 2000, 3500, 5000, 8000, 12000];
    let _chartHealState = { timer: null, attempts: 0, lastAttemptAt: 0, sym: '', res: '', accId: null };

    function _getActiveChartAndMeta(api, chartArg = null) {
        if (typeof window === 'undefined' || !window.tvWidget) return null;
        let chart = chartArg;
        let symbol = '';
        let resolution = (api && api.activeResolution) || '5';
        try {
            if (!chart && typeof window.tvWidget.activeChart === 'function') chart = window.tvWidget.activeChart();
            if (chart && typeof chart.symbol === 'function') symbol = String(chart.symbol() || '').trim();
            if (chart && typeof chart.resolution === 'function') resolution = String(chart.resolution() || resolution);
        } catch (_) {}
        return chart ? { chart, symbol, resolution } : null;
    }

    function hasRenderedChartBars(chartArg = null) {
        try {
            const chart = chartArg || window.tvWidget?.activeChart?.();
            const ms = chart?._chartWidget?.model?.()?.mainSeries?.();
            const bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
            return Boolean(bars && typeof bars.size === 'function' && bars.size() > 0);
        } catch (_) {
            return false;
        }
    }

    function _isMt5ChartSymbol(api, symbol) {
        if (!api || !symbol) return false;
        const clean = String(symbol).split(':').pop().toUpperCase().trim();
        const activeAcc = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
        const brokerEx = typeof api.getCleanBrokerExchange === 'function' ? api.getCleanBrokerExchange(activeAcc) : '';
        return Boolean(
            (typeof api.isMt5Symbol === 'function' && api.isMt5Symbol(clean)) ||
            String(symbol).startsWith('MT5:') ||
            (brokerEx && String(symbol).includes(brokerEx))
        );
    }

    function _clearEmptySeriesLastBarCache(symbol, resolution) {
        if (typeof window === 'undefined' || !window._tvLastBar || !symbol) return;
        const clean = String(symbol).split(':').pop().toUpperCase().trim();
        const res = String(resolution || '').trim();
        if (!clean || !res) return;
        delete window._tvLastBar[`${clean}_${res}`];
        const suffix = `_${clean}_${res}`;
        for (const k of Object.keys(window._tvLastBar)) {
            if (k.endsWith(suffix)) delete window._tvLastBar[k];
        }
    }

    function stopChartAutoHeal() {
        if (_chartHealState.timer) {
            clearTimeout(_chartHealState.timer);
            _chartHealState.timer = null;
        }
        _chartHealState.attempts = 0;
    }

    function _hasViableOnlineAccountForChart(api, preferredAccId = null) {
        if (!api) return false;
        const eps = (api.endpoints || []).filter(e => e && e.enabled && e.status === 'online');
        if (eps.length === 0) return false;
        const acc = preferredAccId
            ? ((api.accounts || []).find(a => String(a.id) === String(preferredAccId)) || api.getActiveAccount?.())
            : api.getActiveAccount?.();
        if (!acc) return true;
        if (typeof api.isAccountPaused === 'function' && api.isAccountPaused(acc.id)) return false;
        return acc.is_connected !== false;
    }

    function onBridgeOnlineTransition(api, opts = {}) {
        if (!api || typeof window === 'undefined' || window.TVBarReplay?.isActive?.()) return false;
        if (window.__tvChartReady === false) {
            if (!api._deferredOnlineHealBound) {
                api._deferredOnlineHealBound = true;
                window.addEventListener('tv:chartReady', () => {
                    api._deferredOnlineHealBound = false;
                    onBridgeOnlineTransition(api, { bypassCooldown: true });
                }, { once: true });
            }
            return false;
        }
        const meta = _getActiveChartAndMeta(api);
        if (!meta || !meta.symbol || !_isMt5ChartSymbol(api, meta.symbol)) return false;
        if (api._isChartModelReady && !api._isChartModelReady(meta.chart)) return false;
        if (hasRenderedChartBars(meta.chart)) {
            stopChartAutoHeal();
            return false;
        }
        if (window._tvGetBarsInFlight > 0) {
            scheduleChartAutoHeal(api, { symbol: meta.symbol, resolution: meta.resolution, delayMs: 900, resetAttempts: true });
            return false;
        }
        if (!_hasViableOnlineAccountForChart(api, opts.accountId)) {
            scheduleChartAutoHeal(api, { symbol: meta.symbol, resolution: meta.resolution, accountId: opts.accountId });
            return false;
        }
        const now = Date.now();
        if (!opts.bypassCooldown && _chartHealState.lastAttemptAt && (now - _chartHealState.lastAttemptAt) < 2200) {
            return false;
        }
        _chartHealState.lastAttemptAt = now;
        _clearEmptySeriesLastBarCache(meta.symbol, meta.resolution);
        api._lastChartResetAt = 0;
        api.recoverEmptyChartSeries?.(meta.chart, meta.symbol, meta.resolution);
        scheduleChartAutoHeal(api, { symbol: meta.symbol, resolution: meta.resolution, accountId: opts.accountId, delayMs: CHART_HEAL_DELAYS_MS[Math.min(_chartHealState.attempts, CHART_HEAL_DELAYS_MS.length - 1)] });
        return true;
    }

    function scheduleChartAutoHeal(api, info = {}) {
        if (!api || typeof window === 'undefined' || window.TVBarReplay?.isActive?.()) return;
        const cleanSym = String(info.symbol || api.activeSymbol || '').split(':').pop().toUpperCase().trim();
        const res = String(info.resolution || api.activeResolution || '5').trim();
        if (_chartHealState.sym !== cleanSym || _chartHealState.res !== res || info.resetAttempts) {
            _chartHealState.sym = cleanSym;
            _chartHealState.res = res;
            _chartHealState.attempts = 0;
        }
        if (info.accountId) _chartHealState.accId = info.accountId;

        if (_chartHealState.timer) {
            clearTimeout(_chartHealState.timer);
            _chartHealState.timer = null;
        }

        if (_chartHealState.attempts >= 12) return;
        const delayMs = Number.isFinite(info.delayMs)
            ? Math.max(400, info.delayMs)
            : CHART_HEAL_DELAYS_MS[Math.min(_chartHealState.attempts, CHART_HEAL_DELAYS_MS.length - 1)];

        _chartHealState.timer = setTimeout(() => {
            _chartHealState.timer = null;
            if (typeof document !== 'undefined' && document.hidden) {
                scheduleChartAutoHeal(api, { symbol: cleanSym, resolution: res, delayMs: 4000 });
                return;
            }
            if (window.TVBarReplay?.isActive?.()) {
                stopChartAutoHeal();
                return;
            }
            if (hasRenderedChartBars()) {
                stopChartAutoHeal();
                return;
            }
            if (_hasViableOnlineAccountForChart(api, _chartHealState.accId) && !(window._tvGetBarsInFlight > 0)) {
                _chartHealState.attempts++;
                onBridgeOnlineTransition(api, { accountId: _chartHealState.accId, bypassCooldown: true });
            } else {
                scheduleChartAutoHeal(api, { symbol: cleanSym, resolution: res, delayMs: 2500 });
            }
        }, delayMs);
    }

    function shouldDeferEmptySeriesTick(api, symbolInfo, resolution) {
        if (!api || typeof window === 'undefined' || window.TVBarReplay?.isActive?.()) return false;
        if (window.__tvChartReady === false || (window._tvGetBarsInFlight > 0)) return false;
        const meta = _getActiveChartAndMeta(api);
        if (!meta || !meta.symbol || (api._isChartModelReady && !api._isChartModelReady(meta.chart))) return false;
        const sym = String((symbolInfo && symbolInfo.name) || meta.symbol).split(':').pop().toUpperCase().trim();
        const activeClean = meta.symbol.split(':').pop().toUpperCase().trim();
        if (sym !== activeClean) return false;
        if (hasRenderedChartBars(meta.chart)) return false;
        onBridgeOnlineTransition(api, {});
        return true;
    }

    function dedupeAsync(owner, key, ttlMs, skip, fn, fallbackFn) {
        if (!owner) return Promise.resolve().then(fn);
        const inflight = owner._tgInFlight || (owner._tgInFlight = new Map());
        const lastAt = owner._tgLastAt || (owner._tgLastAt = new Map());
        if (!skip && inflight.has(key)) return inflight.get(key);
        if (!skip && ttlMs > 0 && (Date.now() - (lastAt.get(key) || 0)) < ttlMs) {
            const fb = typeof fallbackFn === 'function' ? fallbackFn() : undefined;
            if (fb !== undefined) return Promise.resolve(fb);
        }
        const p = Promise.resolve().then(fn).finally(() => { inflight.delete(key); lastAt.set(key, Date.now()); });
        inflight.set(key, p);
        return p;
    }

    const _authWarnedKeys = new Map();
    const _cloakedHealState = new Map();

    function _triggerCloaked404AutoHeal(ep, fallbackMsg) {
        const api = global.MT5API;
        if (!ep || !ep.id || !ep.gistId || !api || typeof api.syncEndpointFromGist !== 'function') return false;
        const now = Date.now();
        const st = _cloakedHealState.get(ep.id) || { inFlight: false, nextAt: 0 };
        if (st.inFlight || now < st.nextAt) return true;
        st.inFlight = true;
        st.nextAt = now + 15000;
        _cloakedHealState.set(ep.id, st);
        const oldUrl = String(ep.url || '');
        Promise.resolve(api.syncEndpointFromGist(ep.id, true))
            .then((res) => {
                if (res && res.success && res.changed && String(ep.url || '') !== oldUrl) {
                    clearAuthBlockOnUpdate(ep);
                    invalidateDnsCache(ep.url);
                    try { global.TVNotify?.show?.({ id: `mt5-auth-${ep.id}`, type: 'info', message: `${ep.name || 'Bridge'}: Auto-healed rotated shield token from Gist.`, durationMs: 3500 }); } catch (_) {}
                    return;
                }
                // Gist didn't have a newer URL/token or failed — surface actionable error once per cooldown
                const wk = `${ep.id}|shield_rejected|${String(ep.apiKey || '').slice(-4)}`;
                if ((Date.now() - (_authWarnedKeys.get(wk) || 0)) > 120000) {
                    _authWarnedKeys.set(wk, Date.now());
                    const detail = (res && !res.success && res.error) ? ` (${res.error})` : '';
                    try { global.TVNotify?.show?.({ id: `mt5-auth-${ep.id}`, type: 'error', message: `${ep.name ? ep.name + ': ' : ''}${fallbackMsg}${detail}`, durationMs: 8000 }); } catch (_) {}
                }
            })
            .catch(() => {})
            .finally(() => {
                const cur = _cloakedHealState.get(ep.id);
                if (cur) { cur.inFlight = false; }
            });
        return true;
    }

    function shouldSkipGistDecrypt(ep, force = false) {
        if (!ep || force || !ep._gistDecryptFailKey || ep._gistDecryptFailKey !== ep.apiKey) return false;
        return Date.now() < Number(ep._gistDecryptBlockedUntil || 0);
    }

    function clearAuthBlockOnUpdate(ep) {
        if (!ep) return;
        ep._gistDecryptFailKey = '';
        ep._gistDecryptBlockedUntil = 0;
        if (ep._offlineReason === 'gist_key_mismatch' || ep._offlineReason === 'shield_rejected') ep._offlineReason = '';
    }

    function classifyBridgeError(ep, errOrMsg, kind = 'http') {
        const raw = String((errOrMsg && errOrMsg.message) || errOrMsg || '').trim();
        const isDecrypt = kind === 'gist' && /decrypt/i.test(raw);
        const isCloaked404 = kind === 'http' && /404/.test(raw) && /\/gw_/.test(String((ep && ep.url) || ''));
        let msg = raw;
        let reason = '';
        let stopPolling = false;
        let healing = false;
        if (isDecrypt) {
            msg = 'Bridge API key mismatch — cannot decrypt Gist vault. Click Edit on this bridge to paste the new key (or Upload QR).';
            reason = 'gist_key_mismatch';
            stopPolling = true;
            if (ep) {
                ep._gistDecryptFailKey = ep.apiKey || '__empty__';
                ep._gistDecryptBlockedUntil = Date.now() + 300000;
                ep.status = 'unauthorized';
                ep._offlineReason = reason;
                ep.error = msg;
            }
        } else if (isCloaked404) {
            msg = 'Cloaked gateway path rejected (HTTP 404) — daily gw_ shield rotated or key mismatch. Update bridge key/QR in Fleet Manager.';
            reason = 'shield_rejected';
            healing = _triggerCloaked404AutoHeal(ep, msg);
            stopPolling = !healing;
            if (ep) {
                ep._offlineReason = reason;
                ep.error = healing ? 'Cloaked gw_ shield rotated — auto-healing from Gist…' : msg;
                ep._nextProbeAt = Date.now() + (healing ? 15000 : 60000);
                if (ep._gistDecryptFailKey && ep._gistDecryptFailKey === ep.apiKey) ep.status = 'unauthorized';
            }
        }
        const warnKey = `${(ep && ep.id) || 'global'}|${reason || raw.slice(0, 40)}|${String((ep && ep.apiKey) || '').slice(-4)}`;
        const lastAt = _authWarnedKeys.get(warnKey) || 0;
        const shouldLog = (Date.now() - lastAt) > 120000;
        if (shouldLog && (isDecrypt || (isCloaked404 && !healing))) {
            _authWarnedKeys.set(warnKey, Date.now());
            try { console.warn(`[MT5API] ${ep ? ep.name + ': ' : ''}${msg}`); } catch (_) {}
            try { global.TVNotify?.show?.({ id: `mt5-auth-${(ep && ep.id) || 'ep'}`, type: 'error', message: `${ep ? ep.name + ': ' : ''}${msg}`, durationMs: 8000 }); } catch (_) {}
        }
        return { message: msg, reason, stopPolling, shouldLog, autoHealing: healing };
    }

    function makeDecryptErr(ep) {
        const ci = classifyBridgeError(ep, 'Failed to decrypt Gist vault', 'gist');
        if (ep) ep._gistErrBackoff = 120000;
        const e = new Error(ci.message); e._tgLogged = true; return e;
    }

    function makeHttpErr(ep, status) {
        const ci = classifyBridgeError(ep, `HTTP ${status}`, 'http');
        const e = new Error(ci.message); e._tgLogged = Boolean(ci.reason); return e;
    }

    global.TVMt5TunnelGuard = {
        isQuickTunnelHost,
        extractQuickTunnelHost,
        validateMigrationUrl,
        invalidateDnsCache,
        peekQuickTunnelDns,
        checkQuickTunnelDns,
        canFetchEndpointResource,
        fastRecoverEndpoints,
        testSingleEndpointSmart,
        hasRenderedChartBars,
        onBridgeOnlineTransition,
        scheduleChartAutoHeal,
        stopChartAutoHeal,
        shouldDeferEmptySeriesTick,
        dedupeAsync,
        shouldSkipGistDecrypt,
        clearAuthBlockOnUpdate,
        classifyBridgeError,
        makeDecryptErr,
        makeHttpErr,
    };

    if (global.MT5API && typeof window !== 'undefined') {
        setTimeout(() => {
            if (!hasRenderedChartBars()) onBridgeOnlineTransition(global.MT5API, {});
        }, 50);
    }
})(typeof window !== 'undefined' ? window : globalThis);
