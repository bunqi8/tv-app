/* Notification Spam Guard & Cross-Source Coalescer.
 * Wraps window.TVNotify.show (zero <head> budget cost, loaded via alerts_hub.js):
 * - Coalesces duplicate MT5/FYERS connect, reconnect, and auto-heal success toasts into a single
 *   unified banner (`id: 'mt5-chart-conn'`) with a 20s cooldown.
 * - Suppresses identical (type, message) spam within a 12s cooldown (never drops `critical`
 *   errors or live `durationMs === 0` progress updates).
 * - Enforces a global cap of max 2 visible non-pinned auto-dismiss info/success banners so
 *   stacked banners never cover the chart. */
(function (root) {
    'use strict';

    const DUP_COOLDOWN_MS = 12000;
    const CONN_COOLDOWN_MS = 20000;
    const MAX_SOFT_BANNERS = 2;
    const _recentKeys = new Map();
    const CONN_SUCCESS_RE = /\b(connected\b.*live candles ready|account reconnected|is back online|auto-healed account|bridge reconnected)/i;

    function normalizeDedupKey(type, message) {
        const clean = String(message || '')
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase()
            .slice(0, 140);
        return `${String(type || 'info').toLowerCase()}|${clean}`;
    }

    function isConnectionSuccessToast(type, message) {
        if (String(type || '').toLowerCase() !== 'success') return false;
        return CONN_SUCCESS_RE.test(String(message || ''));
    }

    function pruneRecent(nowMs) {
        if (_recentKeys.size < 40) return;
        for (const [k, ts] of _recentKeys.entries()) {
            if ((nowMs - ts) > 30000) _recentKeys.delete(k);
        }
    }

    function evaluateToast(opts, nowMs = Date.now()) {
        const o = opts && typeof opts === 'object' ? { ...opts } : {};
        const type = String(o.type || 'info').toLowerCase();
        const prio = String(o.priority || '').toLowerCase();
        const msg = String(o.message || '');
        const isPersistent = o.durationMs === 0;
        const isCritical = prio === 'critical' || prio === 'high' || type === 'error';

        if (!isCritical && !isPersistent) {
            pruneRecent(nowMs);
            // Cross-source connection/reconnect coalescing -> single unified banner + 20s cooldown
            if (isConnectionSuccessToast(type, msg)) {
                const lastConn = _recentKeys.get('__conn_ok__') || 0;
                if (lastConn > 0 && (nowMs - lastConn) < CONN_COOLDOWN_MS) {
                    return { suppress: true, reason: 'conn_cooldown', opts: o };
                }
                _recentKeys.set('__conn_ok__', nowMs);
                o.id = 'mt5-chart-conn';
                o.replaceMessage = true;
                o.durationMs = Math.min(Number(o.durationMs || 3500) || 3500, 3500);
            }

            // Identical message cooldown (even across different IDs)
            const dk = normalizeDedupKey(type, msg);
            if (!o.replaceMessage || !o.id) {
                const lastSame = _recentKeys.get(dk) || 0;
                if (lastSame > 0 && (nowMs - lastSame) < DUP_COOLDOWN_MS) {
                    return { suppress: true, reason: 'duplicate_cooldown', opts: o };
                }
            }
            _recentKeys.set(dk, nowMs);
        }
        return { suppress: false, reason: '', opts: o };
    }

    function enforceSoftBannerCap(incomingOpts, notifyApi) {
        if (typeof document === 'undefined' || !notifyApi || typeof notifyApi.dismiss !== 'function') return 0;
        const type = String(incomingOpts.type || 'info').toLowerCase();
        const prio = String(incomingOpts.priority || '').toLowerCase();
        if (incomingOpts.durationMs === 0 || type === 'error' || type === 'warning' || prio === 'critical' || prio === 'high') {
            return 0;
        }
        const bars = Array.from(document.querySelectorAll('.tv-nb-bar:not([data-pinned="1"])'));
        const incomingId = incomingOpts.id ? String(incomingOpts.id) : '';
        const soft = bars.filter((el) => {
            const nid = el.getAttribute('data-notice-id') || '';
            if (incomingId && nid === incomingId) return false;
            const cls = String(el.textContent || '');
            if (/\b(CRITICAL|HIGH)\b/.test(cls)) return false;
            const prog = el.querySelector && el.querySelector('.tv-nb-progress');
            if (!prog) return false; // persistent progress/action bar
            return true;
        });
        let dismissed = 0;
        while (soft.length >= MAX_SOFT_BANNERS) {
            const old = soft.shift();
            const oid = old && old.getAttribute ? old.getAttribute('data-notice-id') : '';
            if (oid) {
                notifyApi.dismiss(oid);
                dismissed++;
            }
        }
        return dismissed;
    }

    function resetState() {
        _recentKeys.clear();
    }

    function installNotifyGuard(notifyApi) {
        const target = notifyApi || (root && root.TVNotify);
        if (!target || typeof target.show !== 'function' || target._tvNotifyGuardInstalled) return false;
        const origShow = target.show.bind(target);
        target.show = function (opts = {}) {
            const decision = evaluateToast(opts);
            if (decision.suppress) return null;
            enforceSoftBannerCap(decision.opts, target);
            return origShow(decision.opts);
        };
        target._tvNotifyGuardInstalled = true;
        return true;
    }

    const api = {
        DUP_COOLDOWN_MS, CONN_COOLDOWN_MS, MAX_SOFT_BANNERS,
        normalizeDedupKey, isConnectionSuccessToast, evaluateToast, enforceSoftBannerCap,
        resetState, installNotifyGuard
    };
    if (root) {
        root.TVNotifyGuard = api;
        installNotifyGuard(root.TVNotify);
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
