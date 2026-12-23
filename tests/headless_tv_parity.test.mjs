import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HP = require('../public/features/indicator_strategy/headless_pine.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');
const SL = require('../public/features/indicator_strategy/stream_loader.js');
const PA = require('../public/features/indicator_strategy/parity_audit.js');
const RN = require('../public/features/indicator_strategy/runner.js');

test('tester_math treats both UPDATE_TP and MODIFY_TP as modify actions', () => {
    assert.equal(TM.isModifyAction('UPDATE_TP'), true);
    assert.equal(TM.isModifyAction('MODIFY_TP'), true);
    assert.equal(TM.isModifyAction('UPDATE_SL'), true);
    assert.equal(TM.isModifyAction('BUY'), false);
});

test('headless_pine passes mainOut and barState (args 4 & 5), ticker/isLastBar, and rolls back same-bar EMA/RMA ticks', async () => {
    const seen = [];
    const PineJS = HP.createPineJS();
    const bars = [
        { time: 1700000000000, open: 10, high: 12, low: 9, close: 10, volume: 1 },
        { time: 1700000060000, open: 10, high: 14, low: 10, close: 14, volume: 1 },
        { time: 1700000120000, open: 14, high: 18, low: 13, close: 18, volume: 1 },
    ];
    const scriptObj = {
        name: 'ProbeArgs',
        metainfo: { inputs: [] },
        constructor: function () {
            this.init = function () {};
            this.main = function (ctx) {
                const c = PineJS.Std.close(ctx);
                const sv = ctx.new_var(c);
                return [PineJS.Std.ema(sv, 2, ctx), PineJS.Std.rma(sv, 2, ctx)];
            };
            this.signals = function (bar, ctx, _gi, mainOut, barState) {
                seen.push({ t: bar.time, ticker: ctx.symbol.ticker, isLast: ctx.symbol.isLastBar, mainOut, closed: barState?.closed });
                return [];
            };
        },
    };
    const r = HP.runScriptObjectOnBars(scriptObj, PineJS, bars, { symbol: 'DERIV:XAUUSD', markLastBarForming: true });
    assert.equal(r.ok, true);
    assert.equal(seen.length, 3);
    assert.equal(seen[0].ticker, 'DERIV:XAUUSD');
    assert.equal(seen[0].closed, true);
    assert.equal(seen[2].closed, false);
    assert.equal(seen[2].isLast, true);
    assert.ok(Number.isFinite(seen[1].mainOut[0]) && Number.isFinite(seen[1].mainOut[1]));

    // Same-bar tick rewind on EMA(2): evaluating bar 1 twice (close=100 then close=14) must match single close=14!
    const ctx = HP.createPineContext(bars);
    const runEma = (cVal) => { bars[1].close = cVal; ctx._resetBar(1); return PineJS.Std.ema(ctx.new_var(cVal), 2, ctx); };
    ctx._resetBar(0);
    PineJS.Std.ema(ctx.new_var(10), 2, ctx);
    const noisyTick = runEma(100);
    assert.equal(noisyTick, 55); // SMA seed of [10, 100] = 55
    const finalTick = runEma(14);
    assert.equal(finalTick, 12); // must roll back seedSum to 10 -> SMA([10, 14]) = 12

    // new_unlimited_var keeps lookbacks > 512 (up to 4096)
    const bigCtx = HP.createPineContext([], 64);
    let lastVar = null;
    for (let i = 0; i < 800; i++) {
        bigCtx._resetBar(i);
        lastVar = bigCtx.new_unlimited_var(i);
    }
    assert.equal(lastVar.get(700), 99);
});

test('runner aggregateBars aligns NSE/BSE intraday bars to 09:15 IST (03:45 UTC) and rejects wrong-TF cache fallback', async () => {
    const t0915 = Date.UTC(2026, 11, 22, 3, 45);
    const bars1m = [];
    for (let m = 0; m < 120; m++) {
        bars1m.push({ time: t0915 + m * 60000, open: 100 + m, high: 105 + m, low: 95 + m, close: 101 + m, volume: 10 });
    }
    const nse60 = RN.aggregateBars(bars1m, 60, { symbol: 'NSE:NIFTY50-INDEX' });
    assert.equal(nse60.length, 2);
    assert.equal(nse60[0].time, t0915, 'first NSE 60m candle must open at 03:45 UTC (09:15 IST)');
    assert.equal(nse60[1].time, t0915 + 60 * 60000);
    assert.equal(nse60[0].volume, 600);

    // Pure UTC default preserved for MT5/unscoped
    const utc60 = RN.aggregateBars(bars1m, 60);
    assert.equal(utc60[0].time, Date.UTC(2026, 11, 22, 3, 0));

    // pickBestCacheMeta must NOT silently return a 15m/D cache when 5m is requested
    assert.equal(SL.pickBestCacheMeta([{ broker: 'MT5', symbol: 'XAUUSD', res: 'D', barCount: 500 }], 'XAUUSD', '5'), null);
    assert.equal(SL.pickBestCacheMeta([{ broker: 'MT5', symbol: 'XAUUSD', res: '1', barCount: 5000 }], 'XAUUSD', '5')?.res, '1');
});

test('stream_loader preserves overlapping out-of-order chunk boundaries and handles 1-bar cache', async () => {
    const t0 = Date.UTC(2026, 0, 1, 0, 0);
    const c1 = [
        { time: t0, open: 10, high: 12, low: 9, close: 11, volume: 1 },
        { time: t0 + 60000, open: 11, high: 15, low: 10, close: 12, volume: 2 },
    ];
    const c2 = [
        // Out-of-order overlap touching t0+60000 (same 5m bucket)
        { time: t0 + 120000, open: 12, high: 20, low: 8, close: 19, volume: 5 },
        { time: t0 + 300000, open: 19, high: 21, low: 18, close: 20, volume: 3 },
    ];
    const agg = SL.createStreamingAggregator(RN.aggregateBars, 5);
    const out = [...agg.pushChunk(c1), ...agg.pushChunk(c2), ...agg.flush()];
    assert.equal(out.length, 2);
    assert.equal(out[0].high, 20);
    assert.equal(out[0].low, 8);
    assert.equal(out[0].close, 19);
    assert.equal(out[0].volume, 8);

    // 1-bar cache (startSec === endSec) must still read 1 bar
    let readCalls = 0;
    const fakeEv = {
        async feedChunk(b) { readCalls += b.length; return b.length; },
        finish() { return { ok: true, barsCount: readCalls, signals: [] }; },
    };
    const res1 = await SL.streamToEvaluator({
        bc: { readBars: async () => ({ bars: [{ time: t0, open: 1, high: 2, low: 1, close: 2, volume: 1 }] }) },
        broker: 'MT5', readSym: 'XAUUSD', readRes: '5',
        startSec: Math.floor(t0 / 1000), endSec: Math.floor(t0 / 1000),
        totalBarCount: 1, evaluator: fakeEv, willAggregate: false,
    });
    assert.equal(res1.barsCount, 1);
});

test('parity_audit preserves parallel chains on the same bar and catches tiny price mismatches', () => {
    const t0 = Date.UTC(2026, 11, 22, 10, 0);
    const chart = [
        { time: t0, action: 'BUY', chainId: 'TLT_a1', tag: 'TL_TOUCH_BUY', price: 3600.00 },
        { time: t0, action: 'BUY', chainId: 'TLT_b2', tag: 'TL_TOUCH_BUY', price: 3600.50 },
    ];
    const headless = [
        { time: t0, action: 'BUY', chainId: 'TLT_a1', tag: 'TL_TOUCH_BUY', price: 3600.00 },
        { time: t0, action: 'BUY', chainId: 'TLT_b2', tag: 'TL_TOUCH_BUY', price: 3600.52 }, // $0.02 drift must be caught!
    ];
    const p = PA.compareSignals(chart, headless);
    assert.equal(p.overlapChart, 2);
    assert.equal(p.overlapHeadless, 2);
    assert.equal(p.status, 'drift');
    assert.equal(p.priceDiffs, 1);
    assert.equal(p.maxPriceDiff, 0.02);
});

test('parity_audit.compareBars flags truncated bar #0, exact match, and uncached live bars', () => {
    const t0 = Date.UTC(2026, 11, 8, 7, 10);
    const cached = [
        { time: t0, open: 26033.25, high: 26048.2, low: 26030.0, close: 26035.85 },
        { time: t0 + 300000, open: 26035.85, high: 26040.0, low: 26032.0, close: 26038.0 },
    ];
    // 1. Truncated bar #0 (exact live bug reproduced!)
    const tvTrunc = [
        { time: t0, open: 26036.05, high: 26048.2, low: 26030.85, close: 26035.85 },
        { time: t0 + 300000, open: 26035.85, high: 26040.0, low: 26032.0, close: 26038.0 },
        { time: t0 + 600000, open: 26038.0, high: 26045.0, low: 26037.0, close: 26044.0 }, // uncached live tail
    ];
    const rDrift = PA.compareBars(tvTrunc, cached);
    assert.equal(rDrift.status, 'drift');
    assert.equal(rDrift.barMatch, 1);
    assert.equal(rDrift.barDiff, 1);
    assert.equal(rDrift.barMiss, 1);
    assert.equal(rDrift.firstBarDiff, true);
    assert.equal(rDrift.maxOhlcDiff, 2.8);

    // 2. Exact match
    const rExact = PA.compareBars(cached, cached);
    assert.equal(rExact.status, 'match');
    assert.equal(rExact.matchPct, 100);
    assert.equal(rExact.maxOhlcDiff, 0);
    assert.equal(rExact.firstBarDiff, false);
});

test('temp_paper uses Hedge (mt5) executionMode instead of Hybrid 1-Way for strategy accounts', () => {
    const TP = require('../public/features/indicator_strategy/temp_paper.js');
    const prevPT = globalThis.PaperTrading;
    try {
        globalThis.PaperTrading = { _meta: { accounts: [{ id: 'paper_temp_old', ephemeral: true, executionMode: 'hybrid' }] } };
        const created = TP.ensureTempAccount('TL Test', { currency: 'USD' });
        assert.equal(created.executionMode, 'mt5');
        const upgraded = TP.ensureTempAccount('Old', { accountId: 'paper_temp_old', currency: 'USD' });
        assert.equal(upgraded.executionMode, 'mt5');
    } finally {
        globalThis.PaperTrading = prevPT;
    }
});

test('tester_math resolveDateWindow accepts lowercase range presets (1m, 3m, 6m, 1y, custom)', () => {
    const end = Date.UTC(2026, 11, 23, 0, 0);
    const start = Date.UTC(2011, 0, 2, 0, 0);
    const w1m = TM.resolveDateWindow('1m', '', '', true, [start, end], { startMs: start, endMs: end });
    assert.equal(w1m.startMs, end - 30 * 86400000);
    const w3m = TM.resolveDateWindow('3m', '', '', true, [start, end], { startMs: start, endMs: end });
    assert.equal(w3m.startMs, end - 90 * 86400000);
    const w6m = TM.resolveDateWindow('6m', '', '', true, [start, end], { startMs: start, endMs: end });
    assert.equal(w6m.startMs, end - 183 * 86400000);
    const w1y = TM.resolveDateWindow('1y', '', '', true, [start, end], { startMs: start, endMs: end });
    assert.equal(w1y.startMs, end - 365 * 86400000);
    const wAll = TM.resolveDateWindow('default', '', '', true, [start, end], { startMs: start, endMs: end });
    assert.equal(wAll.startMs, start);
});
