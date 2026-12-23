/**
 * Focused Historical Jump Window (`window.TVHistJumpWindow`)
 * ----------------------------------------------------------
 * Lets `jumpChartToTrade()` display any trade/position/chain older than the
 * chart's 40K bar cap (e.g. Jan 30 on a 5m chart capped at Jun 1) without
 * blowing past 40K bars or changing the user's timeframe.
 *
 * Isolation guarantees:
 *   - `_isCut()` in `datafeed.js` stays true while active, so live ticks,
 *     `window._barsCache`, `BarLimitManager`, and `_tvLatestMarketPrice` remain
 *     100% untouched.
 *   - Clicking `← Back`, `✕ Clear`, or stepping to a live trade clears the
 *     window and calls `chart.resetData()` to snap right back to live.
 */
(function (root) {
    'use strict';

    const MAX_WINDOW_BARS = 8000;
    const MAX_RESTORE_WAIT_MS = 4000;

    function normBaseSym(s) {
        return String(s || '').trim().split(':').pop().toUpperCase();
    }

    function normRes(r) {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        if (u === '1MO' || u === '1MN' || u === 'MN1' || u === 'MN' || u === 'MONTH' || u === 'MONTHLY') return 'M';
        return u;
    }

    function toSec(raw) {
        const n = Number(raw || 0);
        if (!Number.isFinite(n) || !(n > 0)) return 0;
        return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
    }

    function buildBounds(focusSec, resSec, nowSec) {
        const step = Math.max(1, Math.floor(Number(resSec) || 300));
        const now = Math.floor(Number(nowSec) || (Date.now() / 1000));
        const focus = Math.max(1, Math.floor(Number(focusSec) || now));
        const padSec = step >= 86400 ? 180 * 86400 : (step <= 300 ? 5 * 86400 : 15 * 86400);
        const fromSec = Math.max(1, focus - padSec);
        const toSecOut = Math.min(now, Math.max(fromSec + step * 20, focus + padSec));
        return {
            fromSec,
            toSec: toSecOut,
            minSec: Math.max(1, fromSec - padSec),
            maxSec: Math.min(now, toSecOut + padSec),
            padSec,
        };
    }

    function isSymbolActive(symInfo) {
        const hw = root._tvHistJumpWindow;
        if (!hw || !hw.active || !symInfo) return false;
        const nm = normBaseSym(typeof symInfo === 'string' ? symInfo : (symInfo.name || symInfo.ticker || ''));
        return Boolean(nm && hw.symClean && nm === hw.symClean);
    }

    function isDwm(r) {
        const u = normRes(r);
        return u === 'D' || u === 'W' || u === 'M';
    }

    function isMatch(symInfo, resStr) {
        const hw = root._tvHistJumpWindow;
        if (!hw || !hw.active || !symInfo) return false;
        if (!isSymbolActive(symInfo)) return false;
        const r = normRes(resStr);
        if (!r || !hw.res || r === hw.res) return true;
        // Datafeed sets `intraday_multipliers: ['1']`, so TV always fetches '1' for intraday charts (e.g. 5m, 15m, 1h)
        return !isDwm(hw.res) && r === '1';
    }

    function getChartBounds(chart) {
        try {
            const bars = chart?._chartWidget?.model?.()?.mainSeries?.()?.bars?.();
            const firstSec = toSec(bars?.first?.()?.value?.[0] || 0);
            const lastSec = toSec(bars?.last?.()?.value?.[0] || 0);
            const size = Number(bars?.size?.() || 0);
            return { firstSec, lastSec, size };
        } catch (_) {
            return { firstSec: 0, lastSec: 0, size: 0 };
        }
    }

    function isLimitHit(chart, resStr) {
        const blm = root.BarLimitManager;
        if (!blm) return false;
        try {
            const limit = Number(blm.getLimit?.() || 40000);
            const symClean = normBaseSym(chart?.symbol?.() || '').replace(/[^A-Z0-9]/g, '');
            const resNorm = normRes(resStr || chart?.resolution?.() || '');
            const maps = [blm._limitReached || {}, blm._barCounts || {}];
            for (const k of Object.keys(maps[0])) {
                if (maps[0][k] && k.toUpperCase().includes(symClean) && (!resNorm || k.toUpperCase().endsWith(`_${resNorm}`))) return true;
            }
            for (const k of Object.keys(maps[1])) {
                if (Number(maps[1][k]) >= limit && k.toUpperCase().includes(symClean) && (!resNorm || k.toUpperCase().endsWith(`_${resNorm}`))) return true;
            }
        } catch (_) {}
        return false;
    }

    function planTransition(chart, targetSec, resSec, resStr, nowSec) {
        const now = Math.floor(Number(nowSec) || (Date.now() / 1000));
        const tSec = toSec(targetSec);
        if (!(tSec > 0)) return 'none';
        const step = Math.max(1, Math.floor(Number(resSec) || 300));
        const b = getChartBounds(chart);
        const hw = root._tvHistJumpWindow;
        if (hw?.active) {
            if (b.firstSec > 0 && b.lastSec > 0 && tSec >= b.firstSec && tSec <= b.lastSec) return 'none';
            // Stepping back near current live window exits jump mode cleanly
            if ((now - tSec) < Math.max(step * 20000, 86400 * 30)) return 'exit_to_live';
            return 'switch';
        }
        if (b.firstSec > 0 && tSec < b.firstSec) {
            if (isLimitHit(chart, resStr) || (b.firstSec - tSec) > step * 200) return 'enter';
        }
        return 'none';
    }

    function normalizeBars(raw, focusSec) {
        if (!Array.isArray(raw) || !raw.length) return [];
        const map = new Map();
        for (let i = 0; i < raw.length; i++) {
            const b = raw[i];
            if (!b) continue;
            const rawT = Number(b.time || 0);
            const tMs = rawT > 1e11 ? Math.floor(rawT) : Math.floor(rawT * 1000);
            const c = Number(b.close);
            if (!(tMs > 0) || !Number.isFinite(c)) continue;
            map.set(tMs, {
                time: tMs,
                open: Number.isFinite(Number(b.open)) ? Number(b.open) : c,
                high: Number.isFinite(Number(b.high)) ? Number(b.high) : c,
                low: Number.isFinite(Number(b.low)) ? Number(b.low) : c,
                close: c,
                volume: Number(b.volume || 0),
            });
        }
        const sorted = Array.from(map.values()).sort((a, b) => a.time - b.time);
        const pg = root.TVChartPlotGuard;
        return (pg?.trimBarsCache && sorted.length > MAX_WINDOW_BARS)
            ? pg.trimBarsCache(sorted, MAX_WINDOW_BARS, focusSec * 1000)
            : (sorted.length > MAX_WINDOW_BARS ? sorted.slice(-MAX_WINDOW_BARS) : sorted);
    }

    function coversFocus(bars, focusSec, resSec) {
        if (!Array.isArray(bars) || !bars.length) return false;
        const firstSec = toSec(bars[0].time);
        const lastSec = toSec(bars[bars.length - 1].time);
        const tol = Math.max(86400 * 3, Math.floor(Number(resSec) || 300) * 10);
        return firstSec <= focusSec + tol && lastSec >= focusSec - tol;
    }

    async function fetchWindowBars({ targetSym, brokerKey, resStr, resSec, focusSec, fromSec, toSec, snap }) {
        const cleanSym = normBaseSym(targetSym);
        const sUp = String(targetSym || '').trim().toUpperCase();
        // `broker_panel.js` flags any symbol containing `:` (including `DERIV:XAUUSD`) as `brokerKey:'fyers'`, so key off real Indian exchange prefixes first
        const isFyers = /^(NSE|BSE|MCX|NFO|BFO|CDS):/.test(sUp) || (brokerKey === 'fyers' && !sUp.includes(':'));
        if (isFyers) {
            if (!root.FyersAPI) return [];
            try {
                if (typeof root.FyersAPI._ensureBarHistoryHooks === 'function') await root.FyersAPI._ensureBarHistoryHooks();
                const res = typeof root.FyersAPI.getDeepHistory === 'function'
                    ? await root.FyersAPI.getDeepHistory(targetSym, resStr, fromSec, toSec)
                    : { data: await root.FyersAPI.getHistory?.(targetSym, resStr, fromSec, toSec) };
                const arr = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
                return normalizeBars(arr, focusSec);
            } catch (_) {
                return [];
            }
        }

        // MT5: only trust snap.targetAccount when it's a real MT5 account (never a Paper account id)
        const snapAcc = (brokerKey === 'mt5' && snap?.targetAccount?.id && snap?.targetAccount?.server) ? snap.targetAccount : null;
        const exchPrefix = String(targetSym || '').includes(':') ? String(targetSym).split(':')[0] : 'MT5';
        const acc = snapAcc
            || root.MT5API?.resolveAccountForExchange?.(exchPrefix)
            || root.MT5API?.getActiveAccount?.()
            || null;
        const srv = acc?.server || '';
        const accId = acc?.id || 'default';
        let bars = [];
        if (root.MT5_HF_SYNC_ENABLED === true && srv && typeof root.MT5ParquetIndex?.queryBars === 'function') {
            try {
                const pq = await root.MT5ParquetIndex.queryBars(srv, cleanSym, resStr, fromSec, toSec, 6000, false);
                bars = normalizeBars(pq?.bars || [], focusSec);
            } catch (_) {}
        }
        if (!coversFocus(bars, focusSec, resSec) && root.MT5API?.fetchBars) {
            try {
                const live = await root.MT5API.fetchBars(cleanSym, resStr, fromSec, toSec, 5000, accId, { skipPersist: true });
                const liveNorm = normalizeBars(live || [], focusSec);
                if (liveNorm.length) bars = coversFocus(liveNorm, focusSec, resSec) ? liveNorm : (bars.length ? bars : liveNorm);
            } catch (_) {}
        }
        return bars;
    }

    async function waitForChartCover(chart, focusSec, resSec, timeoutMs = MAX_RESTORE_WAIT_MS) {
        const t0 = Date.now();
        const tol = Math.max(86400 * 3, Math.floor(Number(resSec) || 300) * 10);
        while (Date.now() - t0 < timeoutMs) {
            const b = getChartBounds(chart);
            if (b.size > 0 && b.firstSec > 0 && b.firstSec <= focusSec + tol && b.lastSec >= focusSec - tol) return true;
            await new Promise((r) => setTimeout(r, 80));
        }
        return false;
    }

    function enableAutoScale(chart) {
        try {
            const ps = root.TVChartBridge?.getMainPriceScaleApi?.()?.psApi
                || chart?.getPanes?.()?.[0]?.getMainSourcePriceScale?.()
                || chart?.getPanes?.()?.[0]?.getRightPriceScales?.()?.[0]
                || null;
            if (ps && typeof ps.setAutoScale === 'function' && !(typeof ps.isLocked === 'function' && ps.isLocked())) {
                ps.setAutoScale(true);
                return true;
            }
        } catch (_) {}
        return false;
    }

    function notifyCtxChange(reason) {
        try {
            if (typeof root.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                root.dispatchEvent(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { reason } }));
            }
        } catch (_) {}
    }

    async function activate(chart, { targetSym, brokerKey, resStr, resSec, focusSec, snap, prevSymbol, prevVisibleRange }) {
        if (!chart || !(focusSec > 0)) return { ok: false, reason: 'no_chart' };
        const nowSec = Math.floor(Date.now() / 1000);
        const bounds = buildBounds(focusSec, resSec, nowSec);
        const bars = await fetchWindowBars({ targetSym, brokerKey, resStr, resSec, focusSec, ...bounds, snap });
        if (!bars.length || !coversFocus(bars, focusSec, resSec)) {
            return { ok: false, reason: `No historical ${resStr} candles found around ${new Date(focusSec * 1000).toISOString().slice(0, 10)} for ${normBaseSym(targetSym)}` };
        }
        const prev = root._tvHistJumpWindow;
        root._tvHistJumpWindow = {
            active: true,
            symClean: normBaseSym(targetSym),
            res: normRes(resStr),
            focusSec,
            fromSec: bounds.fromSec,
            toSec: bounds.toSec,
            minSec: bounds.minSec,
            maxSec: bounds.maxSec,
            bars,
            prevSymbol: prev?.active ? prev.prevSymbol : (prevSymbol || ''),
            prevVisibleRange: prev?.active ? prev.prevVisibleRange : (prevVisibleRange || null),
        };
        notifyCtxChange('hist_jump');
        const reloadChart = () => {
            try { root.tvWidget?.resetCache?.(); } catch (_) {}
            setTimeout(() => { try { chart.resetData?.(); enableAutoScale(chart); } catch (_) {} }, 20);
        };
        reloadChart();
        await waitForChartCover(chart, focusSec, resSec);
        enableAutoScale(chart);
        return { ok: true, barsCount: bars.length, fromSec: bounds.fromSec, toSec: bounds.toSec };
    }

    function clear(chart, opts = {}) {
        const prev = root._tvHistJumpWindow;
        if (!prev || !prev.active) {
            root._tvHistJumpWindow = null;
            return false;
        }
        root._tvHistJumpWindow = null;
        notifyCtxChange('hist_jump_exit');
        if (chart) {
            try { root.tvWidget?.resetCache?.(); } catch (_) {}
            setTimeout(() => {
                try { chart.resetData?.(); enableAutoScale(chart); } catch (_) {}
                if (opts.restoreRange && prev.prevVisibleRange && Number(prev.prevVisibleRange.to) > Number(prev.prevVisibleRange.from)) {
                    setTimeout(() => { try { chart.setVisibleRange?.(prev.prevVisibleRange); enableAutoScale(chart); } catch (_) {} }, 400);
                }
            }, 20);
        }
        return true;
    }

    function getSavedOrigin() {
        const hw = root._tvHistJumpWindow;
        return hw?.active ? { prevSymbol: hw.prevSymbol, prevVisibleRange: hw.prevVisibleRange } : null;
    }

    const api = {
        MAX_WINDOW_BARS,
        buildBounds,
        isSymbolActive,
        isMatch,
        getChartBounds,
        isLimitHit,
        planTransition,
        normalizeBars,
        coversFocus,
        fetchWindowBars,
        activate,
        clear,
        enableAutoScale,
        getSavedOrigin,
    };

    if (root) root.TVHistJumpWindow = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
