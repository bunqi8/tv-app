/**
 * Cross-Tab Heal Coordinator & Instant Chart Health Overlay
 * ---------------------------------------------------------------------------
 * 1. Uses BroadcastChannel (zero localStorage IPC / Tag 14 churn) so multiple
 *    open tabs coordinate auto-healing and share rotated tunnel URLs cleanly.
 * 2. Prioritizes the currently opened chart's endpoint/account FIRST, then
 *    heals remaining endpoints in parallel.
 * 3. Renders a zero-reflow visual frame + pill (amber degraded / red offline
 *    + gentle desaturation) that vanishes instantly once health is online.
 */
(function (global) {
    'use strict';

    const CHANNEL_NAME = 'tv_mt5_heal_bus_v1';
    const TAB_ID = `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    const _remoteLocks = new Map();
    let _channel = null;
    let _watchTimer = null;
    let _lastSig = '';

    function getChannel() {
        if (_channel) return _channel;
        if (typeof global.BroadcastChannel !== 'function') return null;
        try {
            _channel = new global.BroadcastChannel(CHANNEL_NAME);
            _channel.onmessage = (ev) => handleRemoteMessage(ev && ev.data);
        } catch (_) {
            _channel = null;
        }
        return _channel;
    }

    function post(msg) {
        const ch = getChannel();
        if (!ch || !msg) return false;
        try {
            ch.postMessage({ ...msg, from: TAB_ID, atMs: Date.now() });
            return true;
        } catch (_) {
            return false;
        }
    }

    function handleRemoteMessage(msg) {
        if (!msg || msg.from === TAB_ID) return;
        const now = Date.now();
        if (msg.type === 'heal_start' && msg.scope) {
            _remoteLocks.set(msg.scope, { holder: msg.from, untilMs: now + Math.max(2000, Number(msg.ttlMs || 10000)) });
        } else if (msg.type === 'heal_done' && msg.scope) {
            _remoteLocks.delete(msg.scope);
            if (msg.recovered > 0) {
                global.MT5API?.ensureWebSocket?.();
                setTimeout(syncChartOverlay, 200);
            }
        } else if (msg.type === 'endpoint_updated' && msg.endpointId && msg.url) {
            const api = global.MT5API;
            const ep = api && Array.isArray(api.endpoints) ? api.endpoints.find((e) => e && e.id === msg.endpointId) : null;
            if (ep && ep.url !== msg.url) {
                ep.url = String(msg.url);
                ep._offlineReason = null;
                global.TVMt5TunnelGuard?.invalidateDnsCache?.(ep.url);
                api._resetEndpointBackoff?.(ep);
                if (msg.status === 'online') ep.status = 'online';
                api.ensureWebSocket?.();
                setTimeout(syncChartOverlay, 250);
            }
        } else if (msg.type === 'health_hint') {
            setTimeout(syncChartOverlay, 100);
        }
    }

    function isRemoteHealActive(scope, nowMs = Date.now()) {
        const lock = _remoteLocks.get(scope);
        if (!lock) return false;
        if (nowMs >= lock.untilMs) {
            _remoteLocks.delete(scope);
            return false;
        }
        return true;
    }

    function broadcastHealStart(scope, ttlMs = 10000) {
        return post({ type: 'heal_start', scope, ttlMs });
    }

    function broadcastHealDone(scope, info = {}) {
        _remoteLocks.delete(scope);
        return post({ type: 'heal_done', scope, recovered: Number(info.recovered || 0) });
    }

    function broadcastEndpointUpdated(endpointId, url, status = '') {
        if (!endpointId || !url) return false;
        return post({ type: 'endpoint_updated', endpointId, url, status });
    }

    function orderEndpointsChartFirst(endpoints = [], api = global.MT5API) {
        if (!Array.isArray(endpoints) || endpoints.length <= 1) return Array.isArray(endpoints) ? endpoints.slice() : [];
        const activeAcc = api && typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
        const primaryEp = (activeAcc && api && typeof api.getEndpointForAccount === 'function')
            ? api.getEndpointForAccount(activeAcc.id)
            : null;
        const primaryId = primaryEp ? primaryEp.id : (api && api.activeEndpointId ? api.activeEndpointId : '');
        const head = [];
        const rest = [];
        for (const ep of endpoints) {
            if (primaryId && ep && ep.id === primaryId) head.push(ep);
            else rest.push(ep);
        }
        return head.concat(rest);
    }

    function getChartContainer() {
        if (typeof document === 'undefined') return null;
        return document.getElementById('tv_chart_container') || document.querySelector('#chart-container, .chart-container');
    }

    function ensureOverlayEl() {
        if (typeof document === 'undefined' || !document.body) return null;
        let el = document.getElementById('tv-chart-health-overlay');
        if (!el) {
            el = document.createElement('div');
            el.id = 'tv-chart-health-overlay';
            el.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9000;display:none;box-sizing:border-box;transition:box-shadow 0.2s ease;';
            const pill = document.createElement('div');
            pill.id = 'tv-chart-health-pill';
            pill.style.cssText = 'position:fixed;top:46px;right:18px;pointer-events:none;z-index:9001;padding:4px 10px;border-radius:999px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.2px;display:inline-flex;align-items:center;gap:6px;box-shadow:0 4px 12px rgba(0,0,0,0.16);backdrop-filter:blur(4px);';
            el.appendChild(pill);
            document.body.appendChild(el);
        }
        return el;
    }

    function syncChartOverlay() {
        const ch = global.TVConnectionHealth;
        if (!ch || typeof ch.getActiveChartHealth !== 'function' || typeof document === 'undefined') return null;
        if (document.hidden) return null;
        const h = ch.getActiveChartHealth();
        if (!h) return null;
        // Skip tint/pill for Paper sandbox or healthy online live charts
        const showAlert = (h.broker !== 'paper') && (h.state === 'offline' || h.state === 'degraded');
        const sig = `${h.state}|${h.label}|${h.broker}|${showAlert}`;
        if (sig === _lastSig) return h;
        _lastSig = sig;

        const chartEl = getChartContainer();
        if (!showAlert) {
            const existing = document.getElementById('tv-chart-health-overlay');
            if (existing) existing.style.display = 'none';
            if (chartEl && chartEl.dataset && chartEl.dataset.tvHealthFilter) {
                chartEl.style.filter = '';
                delete chartEl.dataset.tvHealthFilter;
            }
            return h;
        }
        const el = ensureOverlayEl();

        const isOff = h.state === 'offline';
        if (el) {
            el.style.display = 'block';
            el.style.boxShadow = isOff
                ? 'inset 0 0 0 3px rgba(242,54,69,0.78), inset 0 0 28px rgba(242,54,69,0.14)'
                : 'inset 0 0 0 2px rgba(217,119,6,0.68), inset 0 0 18px rgba(217,119,6,0.08)';
            const pill = el.querySelector('#tv-chart-health-pill');
            if (pill) {
                pill.style.background = isOff ? 'rgba(242,54,69,0.92)' : 'rgba(217,119,6,0.92)';
                pill.style.color = '#ffffff';
                pill.title = h.tooltip || h.label;
                pill.textContent = isOff ? `● ${h.label} · Auto-healing…` : `▲ ${h.label} · Auto-healing…`;
            }
        }
        if (chartEl) {
            chartEl.style.filter = isOff ? 'saturate(0.72) brightness(0.98)' : '';
            if (isOff) chartEl.dataset.tvHealthFilter = '1';
            else delete chartEl.dataset.tvHealthFilter;
        }
        return h;
    }

    function startWatcher() {
        if (_watchTimer || typeof setInterval !== 'function') return;
        getChannel();
        _watchTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            syncChartOverlay();
        }, 2000);
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', () => {
                if (!document.hidden) syncChartOverlay();
            });
        }
    }

    global.TVHealCoord = {
        TAB_ID, CHANNEL_NAME,
        isRemoteHealActive, broadcastHealStart, broadcastHealDone, broadcastEndpointUpdated,
        orderEndpointsChartFirst, syncChartOverlay, startWatcher
    };

    if (typeof global.TVOnChartReady === 'function') {
        global.TVOnChartReady(() => { startWatcher(); syncChartOverlay(); });
    } else if (typeof document !== 'undefined') {
        startWatcher();
    }
})(typeof window !== 'undefined' ? window : globalThis);
