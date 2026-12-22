import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadModule(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = { window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Promise, ...extra };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

test('createStreamingAggregator matches single-shot aggregateBars across chunk boundaries', () => {
    const sl = loadModule('public/features/indicator_strategy/stream_loader.js').TVStrategyStreamLoader;
    const rn = loadModule('public/features/indicator_strategy/runner.js').TVIndicatorStrategyRunner;

    // 1m -> 5m spanning chunk boundary inside bucket [300000..600000)
    const c1 = [
        { time: 0, open: 10, high: 12, low: 9, close: 11, volume: 1 },
        { time: 60000, open: 11, high: 15, low: 10, close: 14, volume: 2 },
        { time: 300000, open: 14, high: 16, low: 13, close: 15, volume: 3 },
    ];
    const c2 = [
        { time: 360000, open: 15, high: 20, low: 12, close: 19, volume: 4 },
        { time: 600000, open: 19, high: 21, low: 18, close: 20, volume: 5 },
    ];
    const c3 = [
        { time: 660000, open: 20, high: 25, low: 19, close: 24, volume: 6 },
    ];

    const expected = rn.aggregateBars([...c1, ...c2, ...c3], 5);
    const agg = sl.createStreamingAggregator(rn.aggregateBars, 5);
    const streamed = [...agg.pushChunk(c1), ...agg.pushChunk(c2), ...agg.pushChunk(c3), ...agg.flush()];
    assert.deepEqual(JSON.parse(JSON.stringify(streamed)), JSON.parse(JSON.stringify(expected)));

    // D -> W crossing week boundary
    const w1 = [
        { time: Date.UTC(2026, 0, 5), open: 100, high: 110, low: 95, close: 105, volume: 10 }, // Mon
        { time: Date.UTC(2026, 0, 7), open: 105, high: 118, low: 100, close: 112, volume: 12 }, // Wed
    ];
    const w2 = [
        { time: Date.UTC(2026, 0, 9), open: 112, high: 125, low: 108, close: 120, volume: 15 }, // Fri (same week)
        { time: Date.UTC(2026, 0, 12), open: 120, high: 130, low: 118, close: 128, volume: 20 }, // Next Mon
    ];
    const wExp = rn.aggregateBars([...w1, ...w2], 'W');
    const wAgg = sl.createStreamingAggregator(rn.aggregateBars, 'W');
    assert.deepEqual(JSON.parse(JSON.stringify([...wAgg.pushChunk(w1), ...wAgg.pushChunk(w2), ...wAgg.flush()])), JSON.parse(JSON.stringify(wExp)));
});

test('pickChunkSpanSec uses half-year chunks above 1.5M bars and year chunks otherwise', () => {
    const sl = loadModule('public/features/indicator_strategy/stream_loader.js').TVStrategyStreamLoader;
    assert.equal(sl.pickChunkSpanSec(400000), sl.YEAR_SEC);
    assert.equal(sl.pickChunkSpanSec(1500000), sl.YEAR_SEC);
    assert.equal(sl.pickChunkSpanSec(5560332), sl.HALF_YEAR_SEC);
});

test('shouldDeferAutoCachedRun defers huge caches and high heap without blocking normal caches', async () => {
    const sl = loadModule('public/features/indicator_strategy/stream_loader.js').TVStrategyStreamLoader;
    const hugeCache = { listAllCaches: async () => [{ broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '1', barCount: 5560332 }] };
    const smallCache = { listAllCaches: async () => [{ broker: 'MT5@DERIV-DEMO', symbol: 'BTCUSD', res: '1', barCount: 120000 }] };

    const dHuge = await sl.shouldDeferAutoCachedRun('DERIV:XAUUSD', '5', { barCache: hugeCache, memInfo: { usedJSHeapSize: 150e6, jsHeapSizeLimit: 4096e6 } });
    assert.equal(dHuge.defer, true);
    assert.equal(dHuge.reason, 'large_cache');
    assert.equal(dHuge.barCount, 5560332);

    const dHeap = await sl.shouldDeferAutoCachedRun('BTCUSD', '5', { barCache: smallCache, memInfo: { usedJSHeapSize: 2400e6, jsHeapSizeLimit: 4096e6 } });
    assert.equal(dHeap.defer, true);
    assert.equal(dHeap.reason, 'high_heap');

    const dOk = await sl.shouldDeferAutoCachedRun('BTCUSD', '5', { barCache: smallCache, memInfo: { usedJSHeapSize: 200e6, jsHeapSizeLimit: 4096e6 } });
    assert.equal(dOk.defer, false);
});

test('runner loadCachedBarsForBacktest streams multi-year 1m->5m chunks directly to evaluator', async () => {
    const slMod = loadModule('public/features/indicator_strategy/stream_loader.js');
    const t0 = Date.UTC(2024, 0, 1);
    const tEnd = Date.UTC(2026, 0, 1);
    const readSpans = [];
    const fedBars = [];
    const progressPhases = [];
    const sb = loadModule('public/features/indicator_strategy/runner.js', {
        TVStrategyStreamLoader: slMod.TVStrategyStreamLoader,
        TVBarCache: {
            listAllCaches: async () => [{ broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '1', barCount: 2000000, earliestMs: t0, latestMs: tEnd }],
            readBars: async (_b, _s, _r, fromSec, toSec) => {
                readSpans.push(toSec - fromSec);
                const baseMs = fromSec * 1000;
                return {
                    bars: [
                        { time: baseMs, open: 100, high: 105, low: 98, close: 102, volume: 1 },
                        { time: baseMs + 60000, open: 102, high: 109, low: 101, close: 107, volume: 2 },
                    ],
                };
            },
        },
    });
    const ev = {
        ok: true,
        async feedChunk(bars) { fedBars.push(...bars); },
        finish() { return { ok: true, hasSignalsFn: true, signals: [], barsCount: fedBars.length, rangeStartMs: fedBars[0]?.time || 0, rangeEndMs: fedBars[fedBars.length - 1]?.time || 0 }; },
    };
    const res = await sb.TVIndicatorStrategyRunner.loadCachedBarsForBacktest('DERIV:XAUUSD', '5', {
        broker: 'MT5@DERIV-DEMO',
        lookbackDays: 'all',
        evaluator: ev,
        onProgress: (pct, ph) => progressPhases.push({ pct, ph }),
    });
    assert.equal(res.bars.length, 0); // never retained full aggregated array!
    assert.equal(res.aggTo, '5');
    assert.ok(readSpans.length >= 4, `expected half-year chunks, got ${readSpans.length}`);
    assert.ok(readSpans[0] <= slMod.TVStrategyStreamLoader.HALF_YEAR_SEC);
    assert.ok(fedBars.length >= 4);
    assert.ok(progressPhases.every((p) => p.ph === 'stream'));
});
