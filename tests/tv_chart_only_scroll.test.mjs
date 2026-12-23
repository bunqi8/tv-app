import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_IND_ROOT = path.resolve(ROOT, '..', 'local-indicators');

const headlessPine = require(path.join(ROOT, 'public/features/indicator_strategy/headless_pine.js'));
const strategySettings = require(path.join(ROOT, 'public/features/indicator_strategy/strategy_settings.js'));
const chunkRecorder = require(path.join(ROOT, 'public/features/indicator_strategy/tv_chunk_recorder.js'));
const testerMath = require(path.join(ROOT, 'public/features/indicator_strategy/tester_math.js'));
const tradeMarkNav = require(path.join(ROOT, 'public/features/indicator_strategy/trade_mark_nav.js'));

const SAMPLE_SCRIPT_WITH_OPTIONS = `({
    name: "Sample Opt Strategy",
    metainfo: {
        inputs: [
            { id: "in_len", name: "Lookback", defval: 14, type: "integer" },
            { id: "in_method", name: "Method", defval: "Atr", type: "text", options: ["Atr", "Stdev", "Linreg"] },
            { id: "in_show", name: "Show Card", defval: true, type: "bool" },
            { id: "in_past", name: "History Count", defval: 60, type: "integer" }
        ]
    },
    constructor: function () { this.init = function () {}; this.main = function () {}; }
})`;

test('parseScriptInputsMeta and parseScriptInputsFromSource handle nested options arrays and bool inputs', () => {
    const meta = headlessPine.parseScriptInputsMeta(SAMPLE_SCRIPT_WITH_OPTIONS);
    assert.equal(meta.length, 4);
    assert.equal(meta[0].id, 'in_len');
    assert.deepEqual(meta[1].options, ['Atr', 'Stdev', 'Linreg']);
    assert.equal(meta[2].type, 'bool');
    assert.equal(meta[3].defval, 60);

    const viaSettings = strategySettings.parseScriptInputsFromSource(SAMPLE_SCRIPT_WITH_OPTIONS);
    assert.equal(viaSettings.length, 4);

    // Warmup estimator parses numeric periods past nested options arrays
    assert.equal(chunkRecorder.estimateWarmupBars(SAMPLE_SCRIPT_WITH_OPTIONS, null), 110);
    assert.equal(chunkRecorder.estimateWarmupBars(SAMPLE_SCRIPT_WITH_OPTIONS, { in_len: 120, in_past: 30 }), 170);

    const stratPath = path.join(LOCAL_IND_ROOT, 'strategies/TrendlineBreaksHAStrategy.js');
    if (fs.existsSync(stratPath)) {
        const realSrc = fs.readFileSync(stratPath, 'utf8');
        const realMeta = headlessPine.parseScriptInputsMeta(realSrc);
        assert.equal(realMeta.length, 13);
        assert.ok(realMeta.some((x) => x.id === 'in_showOriginal' && x.defval === false));
        assert.ok(realMeta.some((x) => x.id === 'in_showBreakLabels' && x.defval === false));
        assert.equal(realMeta.find((x) => x.id === 'in_calcMethod').options.length, 3);
        assert.equal(realMeta.find((x) => x.id === 'in_execMode').options.length, 2);
        assert.equal(realMeta.find((x) => x.id === 'in_pastCount').defval, 2500);
    }
});

test('resolveTvChartSpan shows chart bars or signal span instead of No bars yet', () => {
    const prevWidget = globalThis.tvWidget;
    try {
        // Case 1: active chart has bars
        globalThis.tvWidget = {
            activeChart: () => ({
                _chartWidget: {
                    model: () => ({
                        mainSeries: () => ({
                            bars: () => ({
                                size: () => 4171,
                                first: () => ({ value: [Date.UTC(2026, 11, 8, 8, 0) / 1000] }),
                                last: () => ({ value: [Date.UTC(2026, 11, 22, 21, 0) / 1000] }),
                            }),
                        }),
                    }),
                },
            }),
        };
        assert.equal(strategySettings.resolveTvChartSpan(null, null), 'TV: 2026-12-08 → 2026-12-22 · 4,171b');

        // Case 2: chart bars unavailable, falls back to buf.chartSignals
        globalThis.tvWidget = null;
        const buf = {
            chartSignals: [
                { time: Date.UTC(2026, 11, 16, 10, 50) },
                { time: Date.UTC(2026, 11, 22, 19, 20) },
            ],
        };
        assert.equal(strategySettings.resolveTvChartSpan(buf, null), 'TV: 2026-12-16 → 2026-12-22 · 2 sig');
        assert.equal(strategySettings.resolveTvChartSpan({ chartSignals: [] }, null), 'No TV bars yet');
    } finally {
        globalThis.tvWidget = prevWidget;
    }
});

test('tester_bridge keeps chartSignals and signals chronologically sorted on left-scroll backfill', () => {
    const code = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    const lsMap = new Map();
    const sb = {
        window: null,
        console,
        setTimeout: (fn) => { return 0; },
        clearTimeout: () => {},
        localStorage: { getItem: (k) => lsMap.get(k) || null, setItem: (k, v) => lsMap.set(k, String(v)), removeItem: (k) => lsMap.delete(k) },
        TVStrategyTesterMath: testerMath,
        tvWidget: { activeChart: () => ({ symbol: () => 'DERIV:BTCUSD', resolution: () => '5' }) },
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: () => {},
        addEventListener: () => {},
    };
    sb.window = sb;
    vm.runInNewContext(code, sb);
    const br = sb.TVStrategyTesterBridge;
    br.setSignalSource('ScrollStrat', 'tv_chart');

    // Newer signal arrives first (initial chart window)
    assert.equal(br.recordStudySignal('ScrollStrat', { time: Date.UTC(2026, 11, 21, 13, 0), open: 100, high: 102, low: 99, close: 101 }, { action: 'BUY', chainId: 'TLB_b', tag: 'HA_GREEN_ENTRY' }, { symbol: 'DERIV:BTCUSD', closed: true }), true);
    // Older signal arrives later (user scrolled left)
    assert.equal(br.recordStudySignal('ScrollStrat', { time: Date.UTC(2026, 11, 21, 6, 20), open: 95, high: 97, low: 94, close: 96 }, { action: 'BUY', chainId: 'TLB_a', tag: 'HA_GREEN_ENTRY' }, { symbol: 'DERIV:BTCUSD', closed: true }), true);

    const buf = br.getBuffer('ScrollStrat');
    assert.equal(buf.chartSignals.length, 2);
    assert.ok(buf.chartSignals[0].time < buf.chartSignals[1].time, 'chartSignals must stay sorted ascending');
    assert.equal(buf.chartSignals[0].chainId, 'TLB_a');
    assert.ok(buf.signals[0].time < buf.signals[1].time, 'signals must stay sorted ascending');
    assert.equal(buf.signals[0].chainId, 'TLB_a');
});

test('tester_bridge targetKey normalizes bare XAUUSD vs prefixed DERIV:XAUUSD without dropping signals', () => {
    const code = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    const lsMap = new Map();
    const sb = {
        window: null,
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        localStorage: { getItem: (k) => lsMap.get(k) || null, setItem: (k, v) => lsMap.set(k, String(v)), removeItem: (k) => lsMap.delete(k) },
        TVStrategyTesterMath: testerMath,
        tvWidget: { activeChart: () => ({ symbol: () => 'DERIV:XAUUSD', resolution: () => '5' }) },
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: () => {},
        addEventListener: () => {},
    };
    sb.window = sb;
    vm.runInNewContext(code, sb);
    const br = sb.TVStrategyTesterBridge;
    br.setSignalSource('GoldStrat', 'tv_chart');
    // Simulate openStandaloneTest setting bare "XAUUSD" while TradingView reports "DERIV:XAUUSD"
    br.openStandaloneTest('GoldStrat', 'XAUUSD', '5', { plotted: true });
    assert.equal(br.recordStudySignal('GoldStrat', { time: Date.UTC(2026, 11, 22, 10, 0), open: 3590, high: 3600, low: 3588, close: 3595 }, { action: 'BUY', chainId: 'TLB_g1', tag: 'HA_GREEN_ENTRY' }, { symbol: 'DERIV:XAUUSD', closed: true }), true);
    assert.equal(br.recordStudySignal('GoldStrat', { time: Date.UTC(2026, 11, 22, 10, 5), open: 3595, high: 3602, low: 3593, close: 3601 }, { action: 'CLOSE', chainId: 'TLB_g1', tag: 'TL_TP_1R' }, { symbol: 'DERIV:XAUUSD', closed: true }), true);
    const b2 = br.getBuffer('GoldStrat');
    assert.equal(b2.chartSignals.length, 2);
    assert.equal(b2.signals.length, 2);
    assert.equal(b2.targetSym, 'DERIV:XAUUSD');
});

test('TVTradeMarkNav.loadOlderOnChart shifts viewport left past firstBarSec without requiring chain HUD', async () => {
    const prevWidget = globalThis.tvWidget;
    const prevBridge = globalThis.TVStrategyTesterBridge;
    const prevInFlight = globalThis._tvGetBarsInFlight;
    let movedTo = null;
    try {
        const firstSec = Math.floor(Date.UTC(2026, 11, 16, 0, 0) / 1000);
        const vrFrom = Math.floor(Date.UTC(2026, 11, 20, 0, 0) / 1000);
        const vrTo = Math.floor(Date.UTC(2026, 11, 22, 0, 0) / 1000);
        let calls = 0;
        globalThis._tvGetBarsInFlight = 0;
        globalThis.TVStrategyTesterBridge = {
            getBuffer: () => ({ chartSignals: calls ? [{ time: 1 }, { time: 2 }] : [{ time: 1 }] }),
        };
        globalThis.tvWidget = {
            activeChart: () => ({
                getVisibleRange: () => ({ from: vrFrom, to: vrTo }),
                setVisibleRange: (r) => { movedTo = r; calls++; },
                _chartWidget: {
                    model: () => ({
                        mainSeries: () => ({
                            bars: () => ({
                                size: () => (calls ? 2000 : 1000),
                                first: () => ({ value: [firstSec] }),
                            }),
                        }),
                    }),
                },
            }),
        };
        const btn = { disabled: false, textContent: '« Load Older', isConnected: true };
        await tradeMarkNav.loadOlderOnChart('Trendline Breaks HA Strategy', btn);
        assert.ok(movedTo, 'setVisibleRange must be called');
        assert.ok(movedTo.to <= firstSec, 'must shift to/past leftmost loaded bar');
        assert.ok(movedTo.from < movedTo.to, 'targetFrom must be strictly earlier than targetTo');
        assert.equal(btn.disabled, false);
        assert.equal(btn.textContent, '« Load Older');
    } finally {
        globalThis.tvWidget = prevWidget;
        globalThis.TVStrategyTesterBridge = prevBridge;
        globalThis._tvGetBarsInFlight = prevInFlight;
    }
});

test('notifyStudyBar resets stale chartSignals on study rewind (history prepend / reload / fresh instance) preventing duplicate legs and ATR stitching', () => {
    const code = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    const lsMap = new Map();
    const sb = {
        window: null,
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        localStorage: { getItem: (k) => lsMap.get(k) || null, setItem: (k, v) => lsMap.set(k, String(v)), removeItem: (k) => lsMap.delete(k) },
        TVStrategyTesterMath: testerMath,
        tvWidget: { activeChart: () => ({ symbol: () => 'THE 5%ERS:XAUUSD', resolution: () => '5' }) },
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: () => {},
        addEventListener: () => {},
    };
    sb.window = sb;
    vm.runInNewContext(code, sb);
    const br = sb.TVStrategyTesterBridge;
    br.setSignalSource('TouchStrat', 'tv_chart');

    const tEarly = Date.UTC(2026, 11, 18, 7, 30);
    const tLate = Date.UTC(2026, 11, 18, 8, 0);
    const tEnd = Date.UTC(2026, 11, 23, 15, 0);
    const tNewStart = Date.UTC(2026, 11, 16, 16, 25);

    // Pass 1 (short initial load): enters late at 08:00 with un-converged ATR price
    assert.equal(br.notifyStudyBar('TouchStrat', tLate, { symbol: 'THE 5%ERS:XAUUSD', resolution: '5' }), false);
    assert.equal(br.recordStudySignal('TouchStrat', { time: tLate, open: 3670, high: 3675, low: 3668, close: 3674 }, { action: 'SELL', chainId: 'TLTS_tq86tc', tag: 'TL_TOUCH_SELL', price: 3672.33, sl: 3693.88, tp: 3658.62, trigger: 'touch' }, { symbol: 'THE 5%ERS:XAUUSD', closed: true }), true);
    assert.equal(br.notifyStudyBar('TouchStrat', tEnd, { symbol: 'THE 5%ERS:XAUUSD', resolution: '5' }), false);
    assert.equal(br.getBuffer('TouchStrat').chartSignals.length, 1);

    // Pass 2 (TV prepends older history / modifies study / fresh instance): bar time rewinds < tEnd
    assert.equal(br.notifyStudyBar('TouchStrat', tNewStart, { symbol: 'THE 5%ERS:XAUUSD', resolution: '5' }), true);
    assert.equal(br.getBuffer('TouchStrat').chartSignals.length, 0);
    assert.equal(br.getBuffer('TouchStrat').signals.length, 0);
    assert.equal(br.getBuffer('TouchStrat').chartResetCount, 1);

    // Pass 2 emits converged entry at 07:30 (single leg, exact headless price/SL/TP)
    assert.equal(br.notifyStudyBar('TouchStrat', tEarly, { symbol: 'THE 5%ERS:XAUUSD', resolution: '5' }), false);
    assert.equal(br.recordStudySignal('TouchStrat', { time: tEarly, open: 3671.44, high: 3673.62, low: 3669.61, close: 3669.96 }, { action: 'SELL', chainId: 'TLTS_tq86tc', tag: 'TL_TOUCH_SELL', price: 3673.57, sl: 3692.63, tp: 3661.11, trigger: 'touch' }, { symbol: 'THE 5%ERS:XAUUSD', closed: true }), true);
    assert.equal(br.notifyStudyBar('TouchStrat', tEnd, { symbol: 'THE 5%ERS:XAUUSD', resolution: '5' }), false);

    const buf = br.getBuffer('TouchStrat');
    assert.equal(buf.chartSignals.length, 1, 'stale Pass-1 08:00 entry must be cleared on rewind');
    assert.equal(buf.signals.length, 1);
    assert.equal(buf.chartSignals[0].time, tEarly);
    assert.equal(buf.chartSignals[0].price, 3673.57);
    assert.equal(buf.chartSignals[0].sl, 3692.63);
    assert.equal(buf.chartSignals[0].tp, 3661.11);

    // Same-bar live tick must NOT rewind/reset
    assert.equal(br.notifyStudyBar('TouchStrat', tEnd, { symbol: 'THE 5%ERS:XAUUSD', resolution: '5' }), false);
    assert.equal(buf.chartSignals.length, 1);
    assert.equal(buf.chartResetCount, 1);

    // Unrelated symbol/res pane must NOT reset active buffer
    assert.equal(br.notifyStudyBar('TouchStrat', tNewStart, { symbol: 'NSE:NIFTY50-INDEX', resolution: '5' }), false);
    assert.equal(buf.chartSignals.length, 1);
});

test('headless_pine forwards trigger/tpR/slMode metadata identical to chart runner', () => {
    const src = `({
        name: "Trig Test",
        metainfo: { inputs: [] },
        constructor: function () {
            this.init = function () {};
            this.main = function () { return [0]; };
            this.signals = function () { return [{ action: "BUY", chainId: "C_1", tag: "T1", price: 100, trigger: "touch", tpR: 2, slMode: "fixed" }]; };
        }
    })`;
    const r = headlessPine.runScriptOnBars('Trig Test', [{ time: 1700000000000, open: 99, high: 101, low: 98, close: 100 }], { code: src, symbol: 'XAUUSD' });
    assert.equal(r.ok, true);
    assert.equal(r.signals.length, 1);
    assert.equal(r.signals[0].trigger, 'touch');
    assert.equal(r.signals[0].tpR, 2);
    assert.equal(r.signals[0].slMode, 'fixed');
});
