import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const math = require('../public/features/indicator_strategy/chain_math.js');
const runner = require('../public/features/indicator_strategy/runner.js');
const strat = require('../public/features/indicator_strategy/strategies/ema_3_30_200.js');
const studyMod = require('../public/features/indicator_strategy/strategies/ema_3_30_200_study.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeBars(closes, startMs = 1790000000000, stepMs = 60000) {
    return closes.map((c, i) => ({
        time: startMs + i * stepMs,
        open: c,
        high: c + 1,
        low: c - 1,
        close: c,
        volume: 10,
    }));
}

test('aggregateBars converts canonical 1m OHLCV bars into exact 5m bars', () => {
    const base = 1790000100000; // aligned to 5m boundary
    const bars1m = [
        { time: base + 0 * 60000, open: 100, high: 105, low: 98, close: 102, volume: 10 },
        { time: base + 1 * 60000, open: 102, high: 110, low: 101, close: 108, volume: 20 },
        { time: base + 4 * 60000, open: 108, high: 109, low: 95, close: 104, volume: 15 },
        { time: base + 5 * 60000, open: 104, high: 106, low: 103, close: 105, volume: 5 },
    ];
    const agg = strat.aggregateBars(bars1m, 5);
    assert.equal(agg.length, 2);
    assert.deepEqual(agg[0], { time: base, open: 100, high: 110, low: 95, close: 104, volume: 45 });
    assert.deepEqual(agg[1], { time: base + 5 * 60000, open: 104, high: 106, low: 103, close: 105, volume: 5 });
});

test('EMA 3/30/200 enters BUY above EMA200 on cross up, exits on cross down, and enters SELL below EMA200 on cross down', () => {
    // 220 bars gently rising (sets EMA200 low ~100), dip to trigger cross down, rally above EMA200 for BUY, drop below EMA200 for SELL
    const closes = [];
    for (let i = 0; i < 210; i++) closes.push(100 + i * 0.05);       // steady uptrend (~110.5)
    for (let i = 0; i < 20; i++) closes.push(110.5 - i * 0.35);      // pullback below EMA30 (still above EMA200? then dips)
    for (let i = 0; i < 25; i++) closes.push(103.5 + i * 0.8);       // sharp rally well above EMA200 -> BUY cross up
    for (let i = 0; i < 35; i++) closes.push(123.5 - i * 1.1);       // sharp drop -> closes BUY, pushes price below EMA200 (~85)
    for (let i = 0; i < 15; i++) closes.push(85.0 + i * 0.9);        // relief bounce below EMA200 -> EMA3 crosses up
    for (let i = 0; i < 20; i++) closes.push(98.5 - i * 1.1);        // drop below EMA200 -> EMA30 crosses above EMA3 -> SELL!
    for (let i = 0; i < 35; i++) closes.push(76.5 + i * 1.2);        // rally -> closes SELL on EMA3 cross up

    const bars = makeBars(closes, 1790000100000, 300000);
    const evalBar = strat.createEvaluator();
    const events = [];
    for (let i = 0; i < bars.length; i++) {
        const res = evalBar(bars[i]);
        for (const it of res.__intents) {
            events.push({ i, close: bars[i].close, ema200: res.ema_200, ...it });
        }
    }
    const buy = events.find((e) => e.action === 'BUY');
    const sell = events.find((e) => e.action === 'SELL');
    const closeBuy = events.find((e) => e.action === 'CLOSE' && e.tag === 'sl_ema30_cross_ema3');
    const closeSell = events.find((e) => e.action === 'CLOSE' && e.tag === 'sl_ema3_cross_ema30');

    assert.ok(buy, `expected a BUY entry, got: ${JSON.stringify(events)}`);
    assert.ok(buy.close > buy.ema200, 'BUY must only happen when close > EMA200');
    assert.ok(closeBuy, 'BUY must close when EMA30 crosses above EMA3');
    assert.ok(sell, `expected a SELL entry, got: ${JSON.stringify(events)}`);
    assert.ok(sell.close < sell.ema200, 'SELL must only happen when close < EMA200');
    assert.ok(closeSell, 'SELL must close when EMA3 crosses above EMA30');
});

test('runInstantBacktest resolves MT5@DERIV-DEMO 1m cache, aggregates to 5m, and runs real strategy without EMA(9/21) fallback', async () => {
    const origCache = globalThis.TVBarCache;
    const origPaper = globalThis.PaperTrading;
    const closes = [];
    for (let i = 0; i < 1100; i++) closes.push(100 + i * 0.02);
    for (let i = 0; i < 100; i++) closes.push(122 - i * 0.15);
    for (let i = 0; i < 120; i++) closes.push(107 + i * 0.35);
    for (let i = 0; i < 180; i++) closes.push(149 - i * 0.45);
    const bars1m = makeBars(closes, 1790000100000, 60000);
    let readArgs = null;
    try {
        globalThis.PaperTrading = { getAccountById: () => ({ id: 'p1', initialBalance: 10000 }) };
        globalThis.TVBarCache = {
            listAllCaches: async () => [{ broker: 'MT5@DERIV-DEMO', symbol: 'BTCUSD', res: '1', barCount: bars1m.length }],
            readBars: async (br, sym, res) => {
                readArgs = { br, sym, res };
                return { bars: bars1m };
            },
        };
        const out = await runner.runInstantBacktest(
            'p1',
            { enabled: true, indicatorName: strat.name, indicatorId: strat.id, ruleMode: 'hook', execTiming: 'bar_close', chainMode: 'sequential', fixedLots: 1 },
            { symbol: 'BTCUSD', resolution: '5' }
        );
        assert.deepEqual(readArgs, { br: 'MT5@DERIV-DEMO', sym: 'BTCUSD', res: '1' });
        assert.equal(out.broker, 'MT5@DERIV-DEMO');
        assert.equal(out.sourceNote, '5m from 1m');
        assert.equal(out.usedFallbackEma, false, 'MUST run real EMA 3/30/200 strategy, not fallback EMA(9/21)');
        assert.equal(out.strategyName, strat.name);
        assert.equal(out.barsCount, Math.ceil(bars1m.length / 5));
        assert.ok(out.totalTrades >= 1, `expected >= 1 real trade, got ${out.totalTrades}`);
    } finally {
        globalThis.TVBarCache = origCache;
        globalThis.PaperTrading = origPaper;
    }
});

test('existing 5 EMAs indicator in custom_indicators.js remains untouched', () => {
    const ci = fs.readFileSync(path.join(ROOT, 'public/custom_indicators.js'), 'utf8');
    assert.ok(ci.includes('shortDescription: "5 EMAs"'));
    assert.ok(!ci.includes('ema_3_30_200_test'));
});

test('plottable TradingView study parses cleanly, plots 7 series, emits BUY/SL/SELL signals, and seeds once', () => {
    assert.equal(studyMod.STUDY_NAME, strat.name, 'study and headless backtest names must match 1:1');
    const saved = {};
    const origStore = globalThis.TVLocalStore;
    try {
        globalThis.TVLocalStore = {
            getIndicators: () => saved,
            saveIndicator: (name, code) => { saved[name] = code; },
        };
        assert.equal(studyMod.seedLocalStudyIfMissing().seeded, true);
        assert.equal(studyMod.seedLocalStudyIfMissing().seeded, false, 'must NOT overwrite existing user script');
        assert.ok(saved[studyMod.STUDY_NAME]);
        assert.ok(!saved[studyMod.STUDY_NAME].includes('shape_xcross'), 'must not use invalid shape_xcross plottype');
        // Verify auto-upgrade of v1.0.0 shape_xcross seed
        saved[studyMod.STUDY_NAME] = 'version: "1.0.0" shape_xcross';
        assert.equal(studyMod.seedLocalStudyIfMissing().upgraded, true);
        assert.ok(saved[studyMod.STUDY_NAME].includes('shape_circle'));
    } finally {
        globalThis.TVLocalStore = origStore;
    }

    // Execute real PineJS study factory & confirm 7 plot outputs + exact BUY / CLOSE / SELL / CLOSE events
    let curClose = 100, curTs = 1790000000000;
    const varHist = new Map();
    let varSlot = 0;
    const emaState = new Map();
    const ctx = {
        new_var: (v) => {
            const slot = varSlot++;
            const arr = varHist.get(slot) || [];
            arr.push(v);
            varHist.set(slot, arr);
            return { _slot: slot, get: (off = 0) => arr[arr.length - 1 - off] };
        },
    };
    const fakePine = {
        Std: {
            close: () => curClose,
            time: () => curTs,
            ema: (series, len) => {
                const v = series.get(0);
                const prev = emaState.has(len) ? emaState.get(len) : v;
                const next = prev + (v - prev) * (2 / (len + 1));
                emaState.set(len, next);
                return next;
            },
        },
    };
    const def = new Function('PineJS', 'return (' + studyMod.STUDY_CODE + ');')(fakePine);
    assert.equal(def.metainfo.plots.length, 7);
    const inst = new def.constructor();
    const inputs = [3, 30, 200];
    inst.init(ctx, (i) => inputs[i]);

    const closes = [];
    for (let i = 0; i < 210; i++) closes.push(100 + i * 0.05);
    for (let i = 0; i < 20; i++) closes.push(110.5 - i * 0.35);
    for (let i = 0; i < 25; i++) closes.push(103.5 + i * 0.8);
    for (let i = 0; i < 35; i++) closes.push(123.5 - i * 1.1);
    for (let i = 0; i < 15; i++) closes.push(85.0 + i * 0.9);
    for (let i = 0; i < 20; i++) closes.push(98.5 - i * 1.1);
    for (let i = 0; i < 35; i++) closes.push(76.5 + i * 1.2);

    const emitted = [];
    for (let i = 0; i < closes.length; i++) {
        curClose = closes[i];
        curTs = 1790000000000 + i * 300000;
        varSlot = 0;
        const out = inst.main(ctx, (idx) => inputs[idx]);
        assert.equal(out.length, 7);
        for (const s of inst.signals()) emitted.push({ i, ...s });
    }
    assert.ok(emitted.some((e) => e.action === 'BUY'), `study must emit BUY: ${JSON.stringify(emitted)}`);
    assert.ok(emitted.some((e) => e.action === 'CLOSE' && e.tag === 'sl_ema30_cross_ema3'), 'study must emit BUY SL');
    assert.ok(emitted.some((e) => e.action === 'SELL'), 'study must emit SELL');
    assert.ok(emitted.some((e) => e.action === 'CLOSE' && e.tag === 'sl_ema3_cross_ema30'), 'study must emit SELL SL');
});
