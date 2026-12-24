import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../public/features/indicator_strategy/range_cache_math.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');

const sampleCaches = [
    {
        key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::1',
        broker: 'MT5@FIVEPERCENTONLINE-REAL',
        symbol: 'XAUUSD',
        res: '1',
        barCount: 7144783,
        compressedBytes: 90800000,
        earliestMs: Date.parse('2004-06-11T00:00:00Z'),
        latestMs: Date.parse('2026-12-24T00:00:00Z'),
        internalGaps: [{ from: Date.parse('2020-01-01T00:00:00Z') / 1000, to: Date.parse('2020-01-10T00:00:00Z') / 1000 }],
        ttlInfo: { label: 'Forever' },
    },
    {
        key: 'MT5@DERIV-DEMO:XAUUSD::1',
        broker: 'MT5@DERIV-DEMO',
        symbol: 'XAUUSD',
        res: '1',
        barCount: 5561149,
        compressedBytes: 73800000,
        earliestMs: Date.parse('2011-01-02T00:00:00Z'),
        latestMs: Date.parse('2026-12-23T00:00:00Z'),
        internalGaps: [],
        ttlInfo: { label: 'Forever' },
    },
    {
        key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::5',
        broker: 'MT5@FIVEPERCENTONLINE-REAL',
        symbol: 'XAUUSD',
        res: '5',
        barCount: 17665,
        compressedBytes: 313000,
        earliestMs: Date.parse('2026-09-24T00:00:00Z'),
        latestMs: Date.parse('2026-12-24T00:00:00Z'),
        internalGaps: [],
        ttlInfo: { label: 'Forever' },
    },
    {
        key: 'FYERS:NIFTY50-INDEX::1',
        broker: 'FYERS',
        symbol: 'NIFTY50-INDEX',
        res: '1',
        barCount: 250000,
        compressedBytes: 4200000,
        earliestMs: Date.parse('2023-01-01T00:00:00Z'),
        latestMs: Date.parse('2026-12-23T00:00:00Z'),
        internalGaps: [],
    },
];

test('matchSymbolCaches groups MT5 feeds, prefers higher-coverage 1m over short 5m, isolates FYERS', () => {
    const { feeds, allRows } = M.matchSymbolCaches(sampleCaches, 'DERIV:XAUUSD', '5');
    assert.equal(feeds.length, 2);
    assert.equal(allRows.length, 3);
    assert.ok(feeds.every((f) => f.broker.startsWith('MT5@')));
    const fivePct = feeds.find((f) => f.broker === 'MT5@FIVEPERCENTONLINE-REAL');
    assert.equal(fivePct.effectiveRes, '1');
    assert.equal(fivePct.isDerived, true);
    assert.equal(fivePct.sourceNote, '5 from 1');
    assert.equal(fivePct.gapCount, 1);
    const deriv = M.pickActiveFeed(feeds, 'MT5@DERIV-DEMO');
    assert.equal(deriv.broker, 'MT5@DERIV-DEMO');
    assert.equal(deriv.gapCount, 0);
    assert.equal(deriv.label, 'DERIV Demo');
    assert.ok(deriv.estBarCount > 1000000 && deriv.estBarCount < 1200000);
});

test('computeTimelineModel computes clamped cache, eval, gaps, view bracket, lag, and start pin', () => {
    const cS = Date.parse('2011-01-02T00:00:00Z');
    const cE = Date.parse('2026-12-24T00:00:00Z');
    const eE = Date.parse('2026-12-22T00:00:00Z');
    const vS = Date.parse('2025-12-24T00:00:00Z');
    const tl = M.computeTimelineModel({
        res: '5',
        cacheStartMs: cS, cacheEndMs: cE,
        gaps: [{ fromMs: Date.parse('2020-01-01T00:00:00Z'), toMs: Date.parse('2020-01-10T00:00:00Z') }],
        evalStartMs: cS, evalEndMs: eE,
        viewStartMs: vS, viewEndMs: cE,
        liveStartMs: Date.parse('2026-06-01T00:00:00Z'),
    });
    assert.equal(tl.hasSpan, true);
    assert.equal(tl.cache.leftPct, 0);
    assert.equal(tl.cache.widthPct, 100);
    assert.equal(tl.gapSegments.length, 1);
    assert.equal(tl.hasNewerCache, true);
    assert.ok(tl.behindMs >= 47 * 3600000);
    assert.ok(tl.view.leftPct > 80 && tl.view.widthPct > 0);
    assert.ok(tl.startPinPct > 90 && tl.startPinPct < 100);
});

test('resolveViewWindowMs and tester_math support 5Y preset and Custom dates', () => {
    const aS = Date.parse('2010-01-01T00:00:00Z');
    const aE = Date.parse('2026-12-24T00:00:00Z');
    const w5 = M.resolveViewWindowMs({ rangePreset: '5y', isLiveEnd: true }, aS, aE);
    assert.equal(M.fmtIsoDate(w5.startMs), '2021-12-25');
    assert.equal(w5.endMs, aE);
    const tm5 = TM.resolveDateWindow('5y', '', '', true, [aS, aE], { startMs: aS, endMs: aE });
    assert.equal(tm5.startMs, w5.startMs);
    const wc = M.resolveViewWindowMs({ rangePreset: 'custom', startDate: '2024-03-01', endDate: '2025-06-15', isLiveEnd: false }, aS, aE);
    assert.equal(M.fmtIsoDate(wc.startMs), '2024-03-01');
    assert.equal(M.fmtIsoDate(wc.endMs), '2025-06-15');
});

test('computeWarmupStartSec pads before From date for market sessions', () => {
    const fMs = Date.parse('2025-01-01T00:00:00Z');
    const wSec5 = M.computeWarmupStartSec(fMs, '5', 200);
    assert.ok(wSec5 < fMs / 1000);
    const deltaBars = ((fMs / 1000) - wSec5) / 300;
    assert.ok(deltaBars >= 280 && deltaBars <= 300);
    const wSecD = M.computeWarmupStartSec(fMs, 'D', 200);
    assert.ok(((fMs / 1000) - wSecD) / 86400 >= 280);
});

test('partialRange contract wired across runner, tester_bridge, panel_ui, and index', () => {
    const runner = fs.readFileSync('public/features/indicator_strategy/runner.js', 'utf8');
    const bridge = fs.readFileSync('public/features/indicator_strategy/tester_bridge.js', 'utf8');
    const panel = fs.readFileSync('public/features/indicator_strategy/strategy_panel_ui.js', 'utf8');
    const idx = fs.readFileSync('public/features/indicator_strategy/index.js', 'utf8');
    assert.ok(runner.includes('effAllCached'));
    assert.ok(bridge.includes('!opts.partialRange'));
    assert.ok(bridge.includes('startSec: opts.startSec'));
    assert.ok(panel.includes('tv-rcb-mount'));
    assert.ok(idx.includes('range_cache_math.js') && idx.includes('range_cache_bar.js'));
    const rcb = fs.readFileSync('public/features/indicator_strategy/range_cache_bar.js', 'utf8');
    assert.ok(rcb.includes('bm?.symbol || tInfo.stratSym || buf?.targetSym'));
    assert.ok(rcb.includes('isChartMismatch'));
});
