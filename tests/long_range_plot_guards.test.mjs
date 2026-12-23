import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Float64Array, Number, String, Boolean, JSON, Object, Promise,
        setTimeout, clearTimeout, addEventListener: () => {}, ...extra,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

test('TVChartPlotGuard clamps 15-year intraday plot windows while leaving normal swing trades intact', () => {
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const t2011 = 1293926400;
    const t2026 = 1798000000;

    // 11d 19h swing trade on 5m (~3,396 bars) must remain completely untouched
    const normal = G.clampPlotWindow(t2026 - 12 * 86400, t2026, 300, t2026 - 12 * 86400);
    assert.equal(normal.clamped, false);
    assert.equal(normal.from, t2026 - 12 * 86400);
    assert.equal(normal.to, t2026);

    // 15-year open position on 5m must clamp cleanly to MAX_PLOT_BARS * 300s around focusSec
    const longStart = G.clampPlotWindow(t2011, t2026, 300, t2011);
    assert.equal(longStart.clamped, true);
    assert.equal(longStart.from, t2011);
    assert.equal(longStart.to - longStart.from, G.MAX_PLOT_BARS * 300);

    // Focusing near end anchors right edge
    const longEnd = G.clampPlotWindow(t2011, t2026, 300, t2026);
    assert.equal(longEnd.clamped, true);
    assert.equal(longEnd.to, t2026);
    assert.equal(longEnd.to - longEnd.from, G.MAX_PLOT_BARS * 300);

    // Visible span cap prevents 10-year 5m setVisibleRange jumps
    assert.equal(G.clampVisibleSpanSec(10 * 365 * 86400, 300), 7 * 86400);
    assert.equal(G.clampVisibleSpanSec(2 * 365 * 86400, 86400), 2 * 365 * 86400);
    assert.equal(G.clampVisibleSpanSec(50 * 365 * 86400, 86400), 1500 * 86400);

    // Preload window caps intraday to 30 days and daily+ to 365 days
    const pre5m = G.clampPreloadWindow(t2011, t2026, '5', t2026);
    assert.equal(pre5m.clamped, true);
    assert.equal(pre5m.to - pre5m.from, 30 * 86400);
    const preD = G.clampPreloadWindow(t2011, t2026, 'D', t2026);
    assert.equal(preD.clamped, true);
    assert.equal(preD.to - preD.from, 365 * 86400);
});

test('TVChartPlotGuard trims bar cache to 25k centered on focus and samples 500-leg campaigns safely', () => {
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const bars = Array.from({ length: 40000 }, (_, i) => ({ time: 1_700_000_000_000 + i * 300_000, close: 100 }));
    const focusMs = bars[10000].time;
    const trimmed = G.trimBarsCache(bars, 25000, focusMs);
    assert.equal(trimmed.length, 25000);
    assert.ok(trimmed[0].time <= focusMs && trimmed[trimmed.length - 1].time >= focusMs);

    const legs = Array.from({ length: 500 }, (_, i) => ({ i }));
    const sampled = G.sampleItems(legs, 60, [247]);
    assert.equal(sampled.sampled, true);
    assert.equal(sampled.total, 500);
    assert.equal(sampled.items.length, 60);
    assert.equal(sampled.indices[0], 0);
    assert.equal(sampled.indices[sampled.indices.length - 1], 499);
    assert.ok(sampled.indices.includes(247));

    // Parquet chunk cap selects newest chunks only
    const urls = Array.from({ length: 192 }, (_, i) => `chunk_${i}.parquet`);
    const kept = G.selectNewestParquetUrls(urls, false);
    assert.equal(kept.length, 12);
    assert.equal(kept[0], 'chunk_180.parquet');
    assert.equal(kept[11], 'chunk_191.parquet');
    const keptD = G.selectNewestParquetUrls(urls, true);
    assert.equal(keptD.length, 8);
});

test('TVChainOverlayMath rejects extreme price outliers and samples huge leg arrays deterministically', () => {
    const M = loadMod('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const fit = M.computeChainPriceRange({ from: 3500, to: 3700 }, [3580, 3600, 3620, 1e12, -5, NaN]);
    assert.equal(fit.changed, true);
    assert.ok(Number.isFinite(fit.from) && Number.isFinite(fit.to));
    assert.ok(fit.to < 10000, `outlier should be dropped, got to=${fit.to}`);

    const bad = M.computeChainPriceRange({ from: 3500, to: 3700 }, [NaN, -1, 0]);
    assert.equal(bad.changed, false);

    const legs = Array.from({ length: 800 }, (_, i) => ({ n: i + 1 }));
    const sub = M.sampleVisibleLegs(legs, 60);
    assert.equal(sub.length, 60);
    assert.equal(sub[0].n, 1);
    assert.equal(sub[sub.length - 1].n, 800);
});

test('TVChainSpotlightDraw caps & culls off-screen legs on 500-leg chains', () => {
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const M = loadMod('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const sdMath = loadMod('public/features/study_draw/anchor_math.js').TVStudyDrawMath;
    const S = loadMod('public/features/indicator_strategy/chain_spotlight_draw.js').TVChainSpotlightDraw;
    let drawArcCalls = 0;
    const noop = () => {};
    const ctx = {
        save: noop, restore: noop, beginPath: noop, moveTo: noop, lineTo: noop, quadraticCurveTo: noop,
        closePath: noop, fill: noop, stroke: noop, fillRect: noop, strokeRect: noop, setLineDash: noop,
        fillText: noop, measureText: (t) => ({ width: String(t).length * 6 }),
        arc: () => { drawArcCalls++; },
    };
    const legs = Array.from({ length: 500 }, (_, i) => ({
        n: i + 1, etMs: 1_700_000_000_000 + i * 300_000, ep: 3600,
        xtMs: 1_700_000_100_000 + i * 300_000, xp: 3610, pnl: 10, open: false, tag: 'x',
    }));
    const items = Array.from({ length: 500 }, (_, i) => ({ index: i, value: [1700000000 + i * 300, 3600, 3615, 3595, 3605] }));
    const ch = { key: 'BIG#1', id: 'BIG', dir: 'LONG', startMs: legs[0].etMs, endMs: legs[499].xtMs, sl: 3550, tp: 3650, legs, pnl: 5000, isOpen: false, outcome: 'TP' };
    S.drawSpotlight(ctx, {
        ch, M, sdMath, ps: { priceToCoordinate: (p) => 4000 - p }, fv: 3600,
        ts: { indexToCoordinate: (i) => i * 5 }, items, stepSec: 300, lastIdx: 499,
        resolveXMs: (_ts, _items, _m, _s, _l, ms) => ((ms - 1_700_000_000_000) / 300_000) * 5 - 1000,
        sx: 0, ex: 400, startClipped: true, endClipped: true, plotW: 400, railTop: 450,
        isDark: false, curSym: '$', fontBase: 'sans-serif',
    });
    assert.ok(drawArcCalls <= G.MAX_OVERLAY_LEGS, `expected <= ${G.MAX_OVERLAY_LEGS} arcs, got ${drawArcCalls}`);
    assert.ok(drawArcCalls > 0 && drawArcCalls < 30, `expected off-screen culling, got ${drawArcCalls} arcs`);
});

test('StrategyEngine.renderTradeShapesOnChart caps createShape calls on 500-bar trade bursts', () => {
    const created = [];
    const chart = {
        createShape: (pt, opts) => { created.push({ pt, opts }); return Promise.resolve(`s_${created.length}`); },
        removeEntity: () => {},
        getShapeById: () => ({ bringToFront: () => {} }),
        chartModel: () => null,
    };
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const SE = loadMod('public/strategy_engine.js', {
        TVChartPlotGuard: G,
        tvWidget: { activeChart: () => chart },
    }).StrategyEngine;
    const trades = Array.from({ length: 500 }, (_, i) => ({
        time: (1700000000 + i * 300) * 1000,
        action: i % 2 === 0 ? 'BUY' : 'SELL',
        price: 3600 + (i % 5),
        qty: 1,
        chainId: `C${i}`,
    }));
    SE.renderTradeShapesOnChart(trades);
    // 120 newest bars * (1 fill arrow + 1 direction arrow) = 240 shapes max (vs 1,000+ uncapped)
    assert.ok(created.length <= 240, `expected <= 240 shapes, got ${created.length}`);
    assert.equal(created.length, 240);
    // Verify newest bar was preserved (not oldest)
    const maxSec = Math.max(...created.map((c) => c.pt.time));
    assert.equal(maxSec, 1700000000 + 499 * 300);
});

test('MT5ParquetIndex.queryBars caps long-range chunk loading to newest 12 intraday chunks', async () => {
    const loadedUrls = [];
    const M = loadMod('public/mt5_parquet.js', {
        TVChartPlotGuard: loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard,
        performance: { now: () => 100 },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        ensureParquetLoaded: async (url) => { loadedUrls.push(url); return `vfs_${loadedUrls.length}`; },
        db: { connect: async () => ({ query: async () => [], close: async () => {} }) },
    }).MT5ParquetIndex;
    M.resolveParquetFiles = async () => ({
        urls: Array.from({ length: 192 }, (_, i) => `https://example.com/c_${i}.parquet`),
        isDwm: false, earliestSec: 1293926400, latestSec: 1798000000, author: 'a',
    });
    await M.queryBars('Srv', 'XAUUSD', '5', 1293926400, 1798000000, 500, true);
    assert.equal(loadedUrls.length, 12);
    assert.equal(loadedUrls[0], 'https://example.com/c_180.parquet');
    assert.equal(loadedUrls[11], 'https://example.com/c_191.parquet');
});
