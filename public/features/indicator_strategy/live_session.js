/**
 * Live / Replay Session Watermark & Visual Chart Divider (Zero `<head>` Bytes)
 * ---------------------------------------------------------------------------
 * Guarantees **Paper Live** (and **Paper Replay**) show a clean forward-only view
 * starting strictly at `startedAtMs` (default: "Now", or user-chosen timestamp):
 *   - Filters `Chains` and signal displays to `time >= startedAtMs`
 *   - Draws a locked dashed vertical line (`LIVE START` green / `REPLAY START` amber)
 *     on the TradingView chart so historical pre-start markers are visually distinct
 *   - Always uses `{ disableUndo: true, disableSave: true }` (zero undo/storage bloat)
 */
(function (root) {
    'use strict';

    const _sessions = new Map();
    const _markerIds = new Map();
    const normKey = (name) => String(name || '').trim().toLowerCase();

    function formatStartLabel(ms) {
        if (!(Number(ms) > 0)) return '—';
        const d = new Date(Number(ms));
        const showYr = d.getFullYear() !== new Date().getFullYear();
        try {
            return new Intl.DateTimeFormat('en-US', {
                ...(showYr ? { year: 'numeric' } : {}),
                month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
            }).format(d) + ' IST';
        } catch (_) {
            return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
        }
    }

    function removeStartMarker(strategyName) {
        const key = normKey(strategyName);
        const shapeId = _markerIds.get(key);
        if (!shapeId) return false;
        _markerIds.delete(key);
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (ch && typeof ch.removeEntity === 'function') {
                ch.removeEntity(shapeId);
                return true;
            }
        } catch (_) {}
        return false;
    }

    function drawStartMarker(strategyName, startedAtMs, mode = 'live') {
        const key = normKey(strategyName);
        if (!key || !(Number(startedAtMs) > 0)) return null;
        if (mode !== 'live' && mode !== 'replay') {
            removeStartMarker(strategyName);
            return null;
        }
        removeStartMarker(strategyName);
        const isReplay = mode === 'replay';
        const color = isReplay ? '#d97706' : '#089981';
        const label = isReplay ? `REPLAY START · ${formatStartLabel(startedAtMs)}` : `LIVE START · ${formatStartLabel(startedAtMs)}`;
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch || typeof ch.createShape !== 'function') return null;
            const res = ch.createShape(
                { time: Math.floor(Number(startedAtMs) / 1000) },
                {
                    shape: 'vertical_line',
                    lock: true,
                    disableSelection: true,
                    disableSave: true,
                    disableUndo: true,
                    overrides: {
                        linecolor: color,
                        linestyle: 2,
                        linewidth: 2,
                        showLabel: true,
                        text: label,
                        textcolor: color,
                        fontsize: 11,
                        bold: true,
                    },
                }
            );
            const handle = (id) => { if (id) _markerIds.set(key, id); };
            if (res && typeof res.then === 'function') {
                res.then(handle).catch(() => {});
            } else {
                handle(res);
            }
            return res || null;
        } catch (_) {
            return null;
        }
    }

    function startSession(strategyName, mode = 'live', startedAtMs = Date.now(), opts = {}) {
        const key = normKey(strategyName);
        if (!key) return null;
        const rm = ['backtest', 'live', 'replay'].includes(String(mode || '').toLowerCase())
            ? String(mode).toLowerCase()
            : 'backtest';
        if (rm === 'backtest') {
            clearSession(strategyName);
            return null;
        }
        const ts = Number(startedAtMs) > 0 ? Number(startedAtMs) : Date.now();
        const sess = {
            strategyName: String(strategyName).trim(),
            mode: rm,
            startedAtMs: ts,
            showPreStart: Boolean(opts.showPreStart),
        };
        _sessions.set(key, sess);
        if (opts.drawMarker !== false) drawStartMarker(strategyName, ts, rm);
        return sess;
    }

    function getSession(strategyName) {
        return _sessions.get(normKey(strategyName)) || null;
    }

    function setShowPreStart(strategyName, show) {
        const s = _sessions.get(normKey(strategyName));
        if (s) s.showPreStart = Boolean(show);
        return s || null;
    }

    function clearSession(strategyName) {
        const key = normKey(strategyName);
        _sessions.delete(key);
        removeStartMarker(strategyName);
    }

    function filterChains(strategyName, openChains, closedChains) {
        const open = Array.isArray(openChains) ? openChains : [];
        const closed = Array.isArray(closedChains) ? closedChains : [];
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest' || sess.showPreStart || !(sess.startedAtMs > 0)) {
            return { open, closed, hiddenCount: 0, session: sess };
        }
        const cut = sess.startedAtMs;
        const fOpen = open.filter((c) => Number(c?.startTime || c?.endTime || 0) >= cut);
        const fClosed = closed.filter((c) => Number(c?.startTime || c?.endTime || 0) >= cut);
        const hiddenCount = (open.length - fOpen.length) + (closed.length - fClosed.length);
        return { open: fOpen, closed: fClosed, hiddenCount, session: sess };
    }

    function filterSignals(strategyName, signals) {
        const list = Array.isArray(signals) ? signals : [];
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest' || sess.showPreStart || !(sess.startedAtMs > 0)) return list;
        return list.filter((s) => Number(s?.time || 0) >= sess.startedAtMs);
    }

    const api = {
        formatStartLabel,
        drawStartMarker,
        removeStartMarker,
        startSession,
        getSession,
        setShowPreStart,
        clearSession,
        filterChains,
        filterSignals,
    };
    if (root) root.TVLiveSession = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
