import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_IND_ROOT = path.resolve(ROOT, '..', 'local-indicators');

const chainProtocol = require(path.join(ROOT, 'public/features/indicator_strategy/chain_protocol.js'));
const testerMath = require(path.join(ROOT, 'public/features/indicator_strategy/tester_math.js'));
const chainMath = require(path.join(ROOT, 'public/features/indicator_strategy/chain_math.js'));
const headlessPine = require(path.join(ROOT, 'public/features/indicator_strategy/headless_pine.js'));

test('TVChainProtocol global policy persists once, filters duplicate inputs, and syncs study inputs', () => {
    const prevLs = globalThis.localStorage;
    const prevWidget = globalThis.tvWidget;
    const store = new Map();
    let setCalls = 0;
    globalThis.localStorage = {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => { setCalls++; store.set(k, String(v)); },
    };
    try {
        const p1 = chainProtocol.saveGlobalPolicy({ mode: 'overlapping', maxConcurrentChains: 3 });
        assert.equal(p1.allowConcurrentChains, true);
        assert.equal(p1.maxConcurrentChains, 3);
        assert.equal(setCalls, 1);
        // Unchanged save skips localStorage IPC write
        chainProtocol.saveGlobalPolicy({ allowConcurrentChains: true, maxConcurrentChains: 3 });
        assert.equal(setCalls, 1);
        const loaded = chainProtocol.loadGlobalPolicy();
        assert.equal(loaded.mode, 'concurrent');
        assert.equal(loaded.maxConcurrentChains, 3);

        const defs = [
            { id: 'in_length', type: 'integer', defval: 14 },
            { id: 'in_execMode', type: 'text', options: ['Sequential', 'Overlapping'], defval: 'Sequential', isHidden: true },
            { id: 'in_maxOverlap', type: 'integer', defval: 5, isHidden: true },
        ];
        assert.equal(chainProtocol.isGlobalPolicyInput(defs[0]), false);
        assert.equal(chainProtocol.isGlobalPolicyInput(defs[1]), true);
        assert.equal(chainProtocol.isGlobalPolicyInput(defs[2]), true);
        const merged = chainProtocol.mergePolicyIntoHeadlessInputs(defs, { in_length: 20 }, loaded);
        assert.equal(merged.in_length, 20);
        assert.equal(merged.in_execMode, 'Overlapping');
        assert.equal(merged.in_maxOverlap, 3);

        let pushed = null;
        globalThis.tvWidget = {
            activeChart: () => ({
                getAllStudies: () => [{ id: 'st1', name: 'Trendline Breaks HA Strategy' }],
                getStudyById: () => ({
                    getInputValues: () => [{ id: 'in_length', value: 14 }, { id: 'in_execMode', value: 'Sequential' }, { id: 'in_maxOverlap', value: 5 }],
                    setInputValues: (v) => { pushed = v; },
                }),
            }),
        };
        const res = chainProtocol.applyPolicyToChartStudy('Trendline Breaks HA Strategy', loaded, defs);
        assert.equal(res.applied, true);
        assert.equal(res.changed, true);
        assert.equal(pushed.find((x) => x.id === 'in_execMode').value, 'Overlapping');
        assert.equal(pushed.find((x) => x.id === 'in_maxOverlap').value, 3);

        // Cooldown prevents duplicate modifyStudy bursts ("Recurring script engine stop happened.")
        const res2 = chainProtocol.applyPolicyToChartStudy('Trendline Breaks HA Strategy', loaded, defs);
        assert.equal(res2.changed, false);
        assert.equal(res2.throttled, true);
        // Semantic equality skips modifyStudy even without options metadata
        globalThis.tvWidget = {
            activeChart: () => ({
                getAllStudies: () => [{ id: 'st2', name: 'Trendline Breaks HA Strategy' }],
                getStudyById: () => ({
                    getInputValues: () => [{ id: 'in_execMode', value: 'Concurrent' }, { id: 'in_maxOverlap', value: '3' }],
                    setInputValues: () => { throw new Error('must not call setInputValues on semantically equal values'); },
                }),
            }),
        };
        const res3 = chainProtocol.applyPolicyToChartStudy('Trendline Breaks HA Strategy', loaded, null);
        assert.equal(res3.applied, true);
        assert.equal(res3.changed, false);
    } finally {
        globalThis.localStorage = prevLs;
        globalThis.tvWidget = prevWidget;
    }
});

test('tester_math and chain_math enforce global maxConcurrentChains in concurrent mode', () => {
    const t0 = Date.UTC(2026, 11, 20, 10, 0);
    const sigs = [
        { time: t0, action: 'BUY', chainId: 'A', price: 100, open: 100, high: 101, low: 99, close: 100, tag: 'e' },
        { time: t0 + 60000, action: 'BUY', chainId: 'B', price: 101, open: 101, high: 102, low: 100, close: 101, tag: 'e' },
        { time: t0 + 120000, action: 'BUY', chainId: 'C', price: 102, open: 102, high: 103, low: 101, close: 102, tag: 'e' },
        { time: t0 + 180000, action: 'CLOSE', chainId: 'A', price: 105, open: 104, high: 106, low: 103, close: 105, tag: 'tp' },
        { time: t0 + 240000, action: 'BUY', chainId: 'D', price: 106, open: 105, high: 107, low: 105, close: 106, tag: 'e' },
    ];
    const sim = testerMath.simulateSignals('CapStrat', sigs, { allowConcurrentChains: true, maxConcurrentChains: 2, fixedLots: 1 });
    const allIds = [...sim.openChains, ...sim.closedChains].map((c) => c.chainId).sort();
    assert.deepEqual(allIds, ['A', 'B', 'D']); // C skipped while A & B held; D allowed after A closed

    const cfg = chainMath.normalizeConfig({ ruleMode: 'hook', chainMode: 'concurrent', maxConcurrentChains: 2, reverseOnOpposite: false });
    assert.equal(chainMath.applyChainPolicy(cfg, { action: 'BUY', chainId: 'C' }, { openLegs: 2, openChainsCount: 2, openSide: 'BUY', activeChainId: 'A', nextChainSeq: 3 }).length, 0);
    assert.equal(chainMath.applyChainPolicy(cfg, { action: 'BUY', chainId: 'D' }, { openLegs: 1, openChainsCount: 1, openSide: 'BUY', activeChainId: 'B', nextChainSeq: 4 }).length, 1);
});

test('TVChainProtocol reads standardized native plots from TrendlineBreaksHAStrategy v2.0.0', () => {
    const stratPath = path.join(LOCAL_IND_ROOT, 'strategies/TrendlineBreaksHAStrategy.js');
    if (!fs.existsSync(stratPath)) return;
    const code = fs.readFileSync(stratPath, 'utf8');
    const PineJS = headlessPine.createPineJS();
    const obj = headlessPine.compileScript(code, PineJS);
    assert.equal(obj.version, '2.0.0');
    const stdIds = chainProtocol.STANDARD_PLOTS.map((p) => p.id);
    assert.deepEqual(obj.metainfo.plots.slice(0, stdIds.length).map((p) => p.id), stdIds);
    assert.equal(obj.metainfo.inputs.find((x) => x.id === 'in_execMode').isHidden, true);
    assert.equal(obj.metainfo.inputs.find((x) => x.id === 'in_maxOverlap').isHidden, true);

    // Run on deterministic bars and feed plot rows through readNativeChainPlotsFromStudy
    const raw = [
        [120, 121, 118, 119], [119, 120, 114, 115], [115, 116, 108, 109],
        [109, 110, 100, 107], [107, 112, 106, 111], [111, 113, 108, 110],
        [110, 111, 106, 107], [107, 115, 106, 114], [107, 108, 105, 106],
        [106, 107, 101, 102], [105, 120, 105, 119], [119, 146, 118, 144],
    ];
    const bars = raw.map((r, i) => ({ time: 1700000000000 + i * 60000, open: r[0], high: r[1], low: r[2], close: r[3], volume: 100 }));
    const inst = new obj.constructor();
    const ctx = headlessPine.createPineContext(bars);
    const getInp = (i) => [3, 1.0, 'Atr', 'Sequential', 5, 1.0, false, true, false, false, 2500][i];
    inst.init(ctx, getInp);
    const rows = [];
    for (let i = 0; i < bars.length; i++) {
        ctx._resetBar(i);
        const vals = inst.main(ctx, getInp);
        rows.push([Math.floor(bars[i].time / 1000), ...vals]);
    }
    const parsed = chainProtocol.readNativeChainPlotsFromStudy({
        metaInfo: () => obj.metainfo,
        data: () => ({ each: (fn) => rows.forEach((r, idx) => fn(idx, r)) }),
    });
    assert.equal(parsed.hasStandardPlots, true);
    assert.equal(parsed.counts.chain_start, 1);
    assert.equal(parsed.counts.entry_long, 2);
    assert.equal(parsed.counts.entry_short, 0);
    assert.equal(parsed.counts.leg_exit, 1);
    assert.equal(parsed.counts.chain_tp, 1);
    assert.equal(parsed.counts.chain_sl, 0);
    assert.equal(parsed.firstEventMs, bars[6].time);
});

test('tester_math and chain_math apply exact instrument contractSize and USDxxx conversion', () => {
    const t0 = Date.UTC(2026, 11, 22, 18, 0);
    // Exact trade from user screenshot: DERIV:XAUUSD BUY 0.01 lot 3590.16 -> 3586.23 = -$3.93 (NOT -$0.04)
    const xauSim = testerMath.simulateSignals('Gold', [
        { time: t0, action: 'BUY', chainId: 'G1', symbol: 'DERIV:XAUUSD', price: 3590.16, open: 3590, high: 3591, low: 3589, close: 3590.16, tag: 'HA_GREEN_ENTRY' },
        { time: t0 + 1500000, action: 'CLOSE', chainId: 'G1', symbol: 'DERIV:XAUUSD', price: 3586.23, open: 3587, high: 3588, low: 3586, close: 3586.23, tag: 'HA_RED_EXIT' },
    ], { fixedLots: 0.01, initialCapital: 100000, commissionPerLot: 0 });
    assert.equal(xauSim.closedChains[0].netPnL, -3.93);
    assert.equal(xauSim.summary.netProfit, -3.93);
    assert.equal(xauSim.closedChains[0].returnPct, -0.11);

    // Open unrealized P&L on Gold uses contractSize=100 too
    const xauOpen = testerMath.simulateSignals('GoldOpen', [
        { time: t0, action: 'BUY', chainId: 'G2', symbol: 'DERIV:XAUUSD', price: 3590.00, open: 3590, high: 3591, low: 3589, close: 3590, tag: 'entry' },
    ], { fixedLots: 0.01, markPrice: 3594.00 });
    assert.equal(xauOpen.openChains[0].unrealizedPnL, 4.00);

    // EURUSD 0.01 lot +10 pips (0.0010) = +$1.00 ($0.10/pip); USDJPY converts quote JPY to USD
    assert.equal(Number(testerMath.computePositionGross('EURUSD', 1.1000, 1.1010, 1, 0.01).toFixed(2)), 1.00);
    assert.equal(Number(testerMath.computePositionGross('USDJPY', 150.00, 151.50, 1, 0.01).toFixed(2)), 9.90);
    assert.equal(Number(testerMath.computePositionGross('DERIV:BTCUSD', 46000, 47000, 1, 0.01).toFixed(2)), 10.00);
    // Explicit broker contractSize overrides inferred default
    assert.equal(Number(testerMath.computePositionGross('DERIV:XAUUSD', 3590.00, 3594.00, 1, 0.01, 50).toFixed(2)), 2.00);

    // chain_math.runBacktestOnBars honors contractSize
    const cfg = chainMath.normalizeConfig({ ruleMode: 'hook', execTiming: 'intrabar', chainMode: 'sequential', warmupBars: 0, fixedLots: 0.01 });
    const btBars = [
        { time: t0, open: 3590.16, high: 3591, low: 3589, close: 3590.16, volume: 10 },
        { time: t0 + 60000, open: 3588, high: 3588.5, low: 3586, close: 3586.23, volume: 10 },
    ];
    const bt = chainMath.runBacktestOnBars(cfg, btBars, (_b, i) => ({
        __intents: i === 0 ? [{ action: 'BUY', chainId: 'G1' }] : [{ action: 'CLOSE', chainId: 'G1' }],
    }), { contractSize: 100 });
    assert.equal(bt.trades[0].pnl, -3.93);
});

test('TVChainProtocol enforces default-OFF external plotting while preserving explicit opt-in & logic inputs', () => {
    const defs = [
        { id: 'in_rrRatio', name: 'Cumulative Target R:R', type: 'float', defval: 1.0 },
        { id: 'in_2', name: 'Trade on CHoCH', type: 'bool', defval: true },
        { id: 'in_showLines', name: 'Show Original Indicator (Lines, Boxes & Labels)', type: 'bool', defval: true },
        { id: 'in_showStatusCard', name: 'Show Strategy Status Table', type: 'bool', defval: true },
        { id: 'in_showHaData', name: 'Show HA O/H/L/C in Data Window', type: 'bool', defval: true },
        { id: 'in_showOriginal', name: 'Show Original Indicator Overlays', type: 'bool', defval: true },
        { id: 'in_12', name: 'Color Candles', type: 'bool', defval: true },
    ];
    const defaulted = chainProtocol.applyDefaultExternalPlotOff(defs, {});
    assert.equal(defaulted.in_showLines, false);
    assert.equal(defaulted.in_showStatusCard, false);
    assert.equal(defaulted.in_showHaData, false);
    assert.equal(defaulted.in_showOriginal, false);
    assert.equal(defaulted.in_12, false);
    assert.equal('in_2' in defaulted, false, 'signal logic bool must remain untouched');
    assert.equal('in_rrRatio' in defaulted, false);

    const optIn = chainProtocol.applyDefaultExternalPlotOff(defs, { in_showOriginal: true });
    assert.equal(optIn.in_showOriginal, true, 'explicit user opt-in must be preserved');
    assert.equal(optIn.in_showLines, false);

    const haSrc = fs.readFileSync(path.resolve('public/features/study_draw/host_adapter.js'), 'utf8');
    assert.ok(haSrc.includes('if (exactMatches.length === 1)'), 'single matching study must reclaim ownership to retire leaked duplicate scenes');
    const pcSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/plot_controller.js'), 'utf8');
    assert.ok(pcSrc.includes('applyDefaultExternalPlotOff'), 'plot_controller must default external plots OFF on createStudy');
});
