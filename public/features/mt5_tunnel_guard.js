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

        const timeoutMs = Math.max(500, Math.min(4000, Number(opts.timeoutMs) || 1500));
        const p = (async () => {
            try {
                if (typeof fetch !== 'function') {
                    return { ok: true, reason: 'doh_unavailable', inconclusive: true, nxdomain: false };
                }
                const fetchOpts = { headers: { Accept: 'application/dns-json' } };
                if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                    fetchOpts.signal = AbortSignal.timeout(timeoutMs);
                }
                const res = await fetch(`${DOH_ENDPOINT}?name=${encodeURIComponent(host)}&type=A`, fetchOpts);
                if (!res || !res.ok) {
                    return { ok: true, reason: `doh_http_${res ? res.status : 0}`, inconclusive: true, nxdomain: false };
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
                return { ok: true, reason: 'doh_inconclusive', inconclusive: true, nxdomain: false };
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
        if (ep.status !== 'online' && !(opts.allowConnectingWs && wsOpen)) return false;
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
            const targetEps = manual ? eps : eps.filter(e => e.status !== 'online');
            if (targetEps.length === 0) return { recovered: 0, nxdomainCount: 0 };

            let anyReadyToProbe = false;
            let nxdomainCount = 0;
            for (const ep of targetEps) {
                if (manual) api._resetEndpointBackoff?.(ep);
                const gistCool = manual ? 0 : ((typeof document !== 'undefined' && document.hidden) ? 10000 : 4000);
                if (ep.gistId && (manual || !ep._lastFastGistPollAt || (now - ep._lastFastGistPollAt >= gistCool))) {
                    ep._lastFastGistPollAt = now;
                    const gRes = await api.syncEndpointFromGist?.(ep.id, false).catch(() => null);
                    if (gRes && gRes.changed) invalidateDnsCache(ep.url);
                }
                if (isQuickTunnelHost(extractQuickTunnelHost(ep.url))) {
                    const dns = await checkQuickTunnelDns(ep.url, { force: true });
                    if (dns && dns.nxdomain) {
                        nxdomainCount++;
                        ep._offlineReason = 'tunnel_dns_nxdomain';
                        api._noteEndpointFailure?.(ep, 'Quick Tunnel DNS offline / propagating (NXDOMAIN)');
                        continue;
                    }
                    ep._offlineReason = null;
                    api._resetEndpointBackoff?.(ep);
                    anyReadyToProbe = true;
                } else if (!api._isPlaceholderEndpointUrl?.(ep.url)) {
                    ep._offlineReason = null;
                    if (manual || api._canProbeEndpoint?.(ep, false)) anyReadyToProbe = true;
                }
            }

            if (anyReadyToProbe) {
                try { await api.syncAccounts(true); } catch (_) {}
                api.ensureWebSocket?.();
            } else {
                api.notifyAccountListeners?.();
            }
            const onlineNow = (api.endpoints || []).filter(e => e && e.enabled && e.status === 'online').length;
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
    };
})(typeof window !== 'undefined' ? window : globalThis);
