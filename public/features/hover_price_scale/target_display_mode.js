// Order target line visibility mode: 'dimmed' (default), 'nearest', or 'all'.
// Keeps secondary TP/SL/DynSL (including Stealth Hidden TPs) visible as low-opacity hairlines
// instead of calling line.remove(), eliminating "vanished TP" confusion and async line churn.
(function (globalScope) {
    'use strict';

    const STORAGE_KEY = 'tv_order_target_display_mode';
    const MODES = ['dimmed', 'nearest', 'all'];
    const LABELS = {
        dimmed: { short: 'Dim', title: 'Targets: Dimmed (all shown softly; nearest/hover full) — click for Nearest' },
        nearest: { short: 'Near', title: 'Targets: Nearest only (hides farther TP/SL) — click for All' },
        all: { short: 'All', title: 'Targets: All full — click for Dimmed' },
    };

    let _cachedMode = null;

    function normalizeMode(raw) {
        const s = String(raw || '').toLowerCase().trim();
        return MODES.includes(s) ? s : 'dimmed';
    }

    function getMode() {
        if (_cachedMode !== null) return _cachedMode;
        try {
            const raw = (typeof localStorage !== 'undefined' && localStorage.getItem)
                ? localStorage.getItem(STORAGE_KEY)
                : null;
            _cachedMode = normalizeMode(raw || 'dimmed');
        } catch (_) {
            _cachedMode = 'dimmed';
        }
        return _cachedMode;
    }

    function setMode(next, ui = null) {
        const mode = normalizeMode(next);
        const cur = getMode();
        _cachedMode = mode;
        if (cur !== mode) {
            try {
                if (typeof localStorage !== 'undefined' && localStorage.setItem) {
                    const prev = typeof localStorage.getItem === 'function' ? localStorage.getItem(STORAGE_KEY) : null;
                    if (prev !== mode) localStorage.setItem(STORAGE_KEY, mode);
                }
            } catch (_) {}
        }
        const mgr = ui || (typeof window !== 'undefined' ? window.TradeUIInstance : null);
        if (mgr && cur !== mode) {
            try {
                if (typeof mgr._getAllChartGroupEntries === 'function') {
                    for (const [, d] of mgr._getAllChartGroupEntries()) {
                        if (d) d._groupVisKey = null;
                    }
                }
                if (typeof mgr.syncNativeChartLines === 'function') mgr.syncNativeChartLines();
                if (typeof mgr._refreshOrderGroupHighlight === 'function') mgr._refreshOrderGroupHighlight();
            } catch (_) {}
        }
        return mode;
    }

    function cycleMode(ui = null) {
        const cur = getMode();
        const next = MODES[(MODES.indexOf(cur) + 1) % MODES.length];
        return setMode(next, ui);
    }

    function getMeta(mode = null) {
        const m = mode ? normalizeMode(mode) : getMode();
        return { mode: m, ...(LABELS[m] || LABELS.dimmed) };
    }

    function shouldMountTarget(mode, isPrimary, isPendingOrd = false) {
        const m = normalizeMode(mode);
        if (m === 'dimmed' || m === 'all') return true;
        return Boolean(isPrimary || (!isPendingOrd && isPrimary));
    }

    function resolveTargetVisual(mode, opts) {
        const o = opts || {};
        const m = normalizeMode(mode);
        if (o.hiddenByHover || o.isPeer) {
            return { opacity: 0, hideAxis: true, width: 1, isDimmedSecondary: false };
        }
        if (o.isOverlap) {
            return { opacity: 0.14, hideAxis: true, width: 1, isDimmedSecondary: false };
        }
        const baseOp = Number.isFinite(o.baseOpacity) ? o.baseOpacity : 1;
        if (o.dimByExpCluster) {
            return { opacity: baseOp, hideAxis: true, width: 1, isDimmedSecondary: false };
        }
        if (o.isClusterLeader) {
            return { opacity: 1, hideAxis: false, width: 1, isDimmedSecondary: false };
        }
        if (o.isNear) {
            return { opacity: 1, hideAxis: false, width: 2, isDimmedSecondary: false };
        }
        if (o.isNext) {
            return { opacity: 0.95, hideAxis: false, width: 1, isDimmedSecondary: false };
        }
        if (o.isPrimary) {
            return { opacity: baseOp, hideAxis: false, width: 1, isDimmedSecondary: false };
        }
        if (m === 'all') {
            return {
                opacity: o.isPendingOrd ? Math.min(0.72, baseOp) : baseOp,
                hideAxis: false,
                width: 1,
                isDimmedSecondary: false,
            };
        }
        if (m === 'dimmed') {
            return {
                opacity: o.isPendingOrd ? 0.24 : 0.30,
                hideAxis: true,
                width: 1,
                isDimmedSecondary: true,
            };
        }
        return { opacity: 0, hideAxis: true, width: 1, isDimmedSecondary: false };
    }

    globalScope.TVTargetDisplayMode = {
        STORAGE_KEY,
        MODES,
        normalizeMode,
        getMode,
        setMode,
        cycleMode,
        getMeta,
        shouldMountTarget,
        resolveTargetVisual,
    };
})(typeof window !== 'undefined' ? window : globalThis);
