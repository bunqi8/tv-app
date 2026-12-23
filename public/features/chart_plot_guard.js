/**
 * Shared Long-Range Chart Plot Guard (`window.TVChartPlotGuard`)
 * --------------------------------------------------------------
 * Pure helper (zero DOM/chart globals; runs directly under `node --test`).
 * Prevents freezes, runaway `getBars` gap fetches, DuckDB VFS bloat, and
 * `createShape` IPC floods when plotting very long-range trades, open
 * positions, multi-hundred-leg campaigns, or long-lived strategy chains.
 */
(function (root) {
    'use strict';

    const MAX_PLOT_BARS = 20000;
    const MAX_VISIBLE_SPAN_BARS = 1500;
    const MAX_PRELOAD_INTRADAY_SEC = 30 * 86400;
    const MAX_PRELOAD_DWM_SEC = 365 * 86400;
    const MAX_CACHE_BARS = 25000;
    const MAX_CAMPAIGN_LEGS = 60;
    const MAX_OVERLAY_LEGS = 60;
    const MAX_STRATEGY_SHAPE_BARS = 120;
    const MAX_PARQUET_INTRADAY_CHUNKS = 12;
    const MAX_PARQUET_DWM_CHUNKS = 8;

    function isDwmResolution(resStr) {
        const u = String(resStr || '').trim().toUpperCase();
        return u.includes('D') || u.includes('W') || u.includes('M');
    }

    function resolutionToSecSafe(resStr) {
        const u = String(resStr || '').trim().toUpperCase();
        if (u === 'M' || u === '1M') return 30 * 86400;
        if (u.endsWith('W')) return (parseInt(u, 10) || 1) * 7 * 86400;
        if (u.endsWith('D')) return (parseInt(u, 10) || 1) * 86400;
        if (u.endsWith('S')) return Math.max(1, parseInt(u, 10) || 5);
        const mins = parseInt(u, 10);
        return Number.isFinite(mins) && mins > 0 ? mins * 60 : 300;
    }

    function clampVisibleSpanSec(rawSpanSec, resSec) {
        const step = Math.max(1, Math.floor(Number(resSec) || 300));
        const minSpan = step * 20;
        const maxSpan = step >= 86400
            ? Math.max(step * MAX_VISIBLE_SPAN_BARS, 365 * 86400)
            : Math.max(step * MAX_VISIBLE_SPAN_BARS, 7 * 86400);
        const raw = Number(rawSpanSec);
        if (!Number.isFinite(raw) || raw <= 0) return Math.min(maxSpan, step * 120);
        return Math.max(minSpan, Math.min(maxSpan, Math.floor(raw)));
    }

    /**
     * Clamps a drawn trade/position/study time range `[tMin, tMax]` to at most
     * `maxBars` bars around `focusSec` so multi-year spans (e.g. 2011 -> 2026
     * on 5m) never stretch studies/trendlines across millions of unloaded bars.
     * Normal swing trades (e.g. 11d on 5m = ~3,200 bars) remain untouched.
     */
    function clampPlotWindow(tMinSec, tMaxSec, resSec, focusSec, opts = {}) {
        const step = Math.max(1, Math.floor(Number(resSec) || 300));
        const loRaw = Math.floor(Number(tMinSec) || 0);
        const hiRaw = Math.max(loRaw, Math.floor(Number(tMaxSec) || loRaw));
        const halfPad = Math.max(0, Math.floor(Number(opts.halfPad) || 0));
        const maxBars = Math.max(100, Math.floor(Number(opts.maxBars) || MAX_PLOT_BARS));
        const maxSpanSec = step >= 86400
            ? Math.max(step * maxBars, 10 * 365 * 86400)
            : Math.max(step * maxBars, 30 * 86400);
        const baseFrom = Math.max(1, loRaw - halfPad);
        const baseTo = Math.max(baseFrom, hiRaw + halfPad);
        if ((baseTo - baseFrom) <= maxSpanSec) {
            return { from: baseFrom, to: baseTo, clamped: false, spanSec: baseTo - baseFrom, maxSpanSec };
        }
        const focus = Math.floor(Number(focusSec) || loRaw);
        let from, to;
        if (focus <= loRaw + Math.floor(maxSpanSec * 0.25)) {
            from = baseFrom;
            to = Math.min(baseTo, from + maxSpanSec);
        } else if (focus >= hiRaw - Math.floor(maxSpanSec * 0.25)) {
            to = baseTo;
            from = Math.max(baseFrom, to - maxSpanSec);
        } else {
            const half = Math.floor(maxSpanSec / 2);
            from = Math.max(baseFrom, focus - half);
            to = Math.min(baseTo, from + maxSpanSec);
            if ((to - from) < maxSpanSec) from = Math.max(baseFrom, to - maxSpanSec);
        }
        return { from, to, clamped: true, spanSec: to - from, maxSpanSec };
    }

    function clampPreloadWindow(fromSec, toSec, resStr, nowSec) {
        const now = Math.floor(Number(nowSec) || (Date.now() / 1000));
        const lo = Math.max(0, Math.floor(Number(fromSec) || 0));
        const hi = Math.min(now, Math.max(lo, Math.floor(Number(toSec) || now)));
        const maxSpan = isDwmResolution(resStr) ? MAX_PRELOAD_DWM_SEC : MAX_PRELOAD_INTRADAY_SEC;
        if ((hi - lo) <= maxSpan) return { from: lo, to: hi, clamped: false };
        return { from: lo, to: Math.min(hi, lo + maxSpan), clamped: true };
    }

    function trimBarsCache(bars, maxBars = MAX_CACHE_BARS, focusMs = 0) {
        if (!Array.isArray(bars)) return [];
        const cap = Math.max(100, Math.floor(Number(maxBars) || MAX_CACHE_BARS));
        if (bars.length <= cap) return bars;
        const fMs = Number(focusMs) || 0;
        if (fMs <= 0) return bars.slice(bars.length - cap);
        // Binary search closest index to focusMs and keep a centered window
        let lo = 0, hi = bars.length - 1, idx = bars.length - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const bt = Number(bars[mid]?.time || 0);
            if (bt <= fMs) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
        }
        const half = Math.floor(cap / 2);
        let start = Math.max(0, idx - half);
        let end = Math.min(bars.length, start + cap);
        if (end - start < cap) start = Math.max(0, end - cap);
        return bars.slice(start, end);
    }

    function sampleItems(list, maxCount = MAX_CAMPAIGN_LEGS, mustKeepIndices = []) {
        if (!Array.isArray(list)) return { items: [], indices: [], sampled: false, total: 0 };
        const total = list.length;
        const cap = Math.max(2, Math.floor(Number(maxCount) || MAX_CAMPAIGN_LEGS));
        if (total <= cap) {
            const indices = new Array(total);
            for (let i = 0; i < total; i++) indices[i] = i;
            return { items: list.slice(), indices, sampled: false, total };
        }
        const keep = new Set([0, total - 1]);
        if (Array.isArray(mustKeepIndices)) {
            for (let i = 0; i < mustKeepIndices.length; i++) {
                const k = Math.floor(Number(mustKeepIndices[i]));
                if (k >= 0 && k < total) keep.add(k);
            }
        }
        const rem = Math.max(0, cap - keep.size);
        if (rem > 0) {
            const step = (total - 1) / (rem + 1);
            for (let j = 1; j <= rem && keep.size < cap; j++) {
                keep.add(Math.min(total - 1, Math.max(0, Math.round(j * step))));
            }
            for (let j = 1; keep.size < cap && j < total - 1; j++) keep.add(j);
        }
        const indices = Array.from(keep).sort((a, b) => a - b).slice(0, Math.max(cap, 2));
        return {
            items: indices.map((i) => list[i]),
            indices,
            sampled: true,
            total,
        };
    }

    function selectNewestParquetUrls(urls, isDwm = false, maxChunks = 0) {
        if (!Array.isArray(urls)) return [];
        const cap = maxChunks > 0
            ? Math.max(1, Math.floor(maxChunks))
            : (isDwm ? MAX_PARQUET_DWM_CHUNKS : MAX_PARQUET_INTRADAY_CHUNKS);
        if (urls.length <= cap) return urls;
        return urls.slice(urls.length - cap);
    }

    function sanitizeChainPrices(prices) {
        const valid = [];
        if (!Array.isArray(prices)) return valid;
        for (let i = 0; i < prices.length; i++) {
            const n = Number(prices[i]);
            if (Number.isFinite(n) && n > 0) valid.push(n);
        }
        if (valid.length <= 2) return valid;
        const sorted = valid.slice().sort((a, b) => a - b);
        const median = sorted[sorted.length >> 1];
        if (!(median > 0)) return [];
        // Drop extreme data outliers (> 25x away from median) so one corrupt level never explodes price scale
        return valid.filter((p) => p >= median / 25 && p <= median * 25);
    }

    const api = {
        MAX_PLOT_BARS,
        MAX_VISIBLE_SPAN_BARS,
        MAX_PRELOAD_INTRADAY_SEC,
        MAX_PRELOAD_DWM_SEC,
        MAX_CACHE_BARS,
        MAX_CAMPAIGN_LEGS,
        MAX_OVERLAY_LEGS,
        MAX_STRATEGY_SHAPE_BARS,
        MAX_PARQUET_INTRADAY_CHUNKS,
        MAX_PARQUET_DWM_CHUNKS,
        isDwmResolution,
        resolutionToSecSafe,
        clampVisibleSpanSec,
        clampPlotWindow,
        clampPreloadWindow,
        trimBarsCache,
        sampleItems,
        selectNewestParquetUrls,
        sanitizeChainPrices,
    };

    if (root) root.TVChartPlotGuard = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
