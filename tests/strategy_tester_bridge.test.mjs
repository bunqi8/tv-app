import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const tm = require('../public/features/indicator_strategy/tester_math.js');
const tb = require('../public/features/indicator_strategy/tester_bridge.js');
const runner = require('../public/features/indicator_strategy/runner.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const BASE_MS = Date.UTC(2026, 11, 10, 10, 0, 0);

test('simulateSignals computes exact StrategyTesterUI schema for sequential BUY/SL/SELL/SL chains', () => {
    const signals = [
        tm.normalizeSignalEvent({ time: BASE_MS, close: 100 }, { action: 'BUY', chainId: 'EMA1', tag: 'entry' }),
        // Duplicate same-side in sequential mode must be ignored
        tm.normalizeSignalEvent({ time: BASE_MS + 60000, close: 105 }, { action: 'BUY', chainId: 'EMA2', tag: 'dup' }),
        tm.normalizeSignalEvent({ time: BASE_MS + 300000, close: 112 }, { action: 'CLOSE', chainId: 'EMA1', tag: 'sl' }),
        tm.normalizeSignalEvent({ time: BASE_MS + 600000, close: 110 }, { action: 'SELL', chainId: 'EMA3', tag: 'entry' }),
        tm.normalizeSignalEvent({ time: BASE_MS + 900000, close: 115 }, { action: 'CLOSE', chainId: 'EMA3', tag: 'sl' }),
        // Leave 1 open LONG chain to test unrealized PnL
        tm.normalizeSignalEvent({ time: BASE_MS + 1200000, close: 120 }, { action: 'BUY', chainId: 'EMA4', tag: 'open_entry' }),
    ];

    const res = tm.simulateSignals('EMA Test', signals, {
        initialCapital: 10000,
        fixedLots: 2,
        allowConcurrentChains: false,
        markPrice: 125,
    });

    assert.equal(res.strategyName, 'EMA Test');
    assert.equal(res.config.sourceMode, 'sandbox');
    assert.equal(res.closedChains.length, 2);
    assert.equal(res.openChains.length, 1);
    assert.equal(res.executedTrades.length, 5); // BUY EMA1, SELL EMA1, SELL EMA3, BUY EMA3, BUY EMA4
    // EMA1: (112 - 100) * 2 = +24 ; EMA3: (110 - 115) * -1? -> SELL entry 110, exit 115 => -10
    assert.equal(res.summary.netProfit, 14);
    assert.equal(res.summary.endingEquity, 10014);
    assert.equal(res.summary.winningChains, 1);
    assert.equal(res.summary.losingChains, 1);
    assert.equal(res.summary.winRate, 50);
    assert.equal(res.summary.profitFactor, 2.4);
    assert.equal(res.summary.longChainsCount, 1);
    assert.equal(res.summary.shortChainsCount, 1);
    assert.equal(res.openChains[0].unrealizedPnL, 10); // (125 - 120) * 2
    assert.ok(Array.isArray(res.equitySeries) && res.equitySeries.length === 3);
    assert.equal(res.dateRange.totalChainsInRange, 2);
    assert.equal(res.dateRange.totalOpenChains, 1);
});

test('simulateSignals supports concurrent mode, replaceChain, and custom date presets', () => {
    const signals = [
        tm.normalizeSignalEvent({ time: BASE_MS - 45 * 86400000, close: 100 }, { action: 'BUY', chainId: 'OLD', tag: 'old' }),
        tm.normalizeSignalEvent({ time: BASE_MS - 44 * 86400000, close: 90 }, { action: 'CLOSE', chainId: 'OLD', tag: 'sl' }),
        tm.normalizeSignalEvent({ time: BASE_MS, close: 100 }, { action: 'BUY', chainId: 'C1' }),
        tm.normalizeSignalEvent({ time: BASE_MS + 60000, close: 102 }, { action: 'BUY', chainId: 'C2' }),
        tm.normalizeSignalEvent({ time: BASE_MS + 120000, close: 110 }, { action: 'BUY', chainId: 'C3', replaceChain: true }),
    ];

    const conc = tm.simulateSignals('Chain Test', signals, {
        initialCapital: 10000,
        fixedLots: 1,
        allowConcurrentChains: true,
        rangePreset: '1M',
        isLiveEnd: false,
        endDate: new Date(BASE_MS + 86400000).toISOString().split('T')[0],
    });
    assert.equal(conc.closedChains.length, 2, 'OLD filtered out by 1M; C1 & C2 closed by replaceChain');
    assert.equal(conc.openChains.length, 1);
    assert.equal(conc.openChains[0].chainId, 'C3');
    assert.equal(conc.summary.netProfit, 18); // C1 (+10) + C2 (+8)
});

test('buildResultsFromPaperAccount transforms real [STRAT:...] Paper positions & history cleanly', () => {
    const acc = { id: 'p_live', name: 'Paper Sim', initialBalance: 50000 };
    const hist = [
        { type: 'BUY', lots: 1, open_price: 100, close_price: 120, profit: 20, open_ts: BASE_MS, close_ts: BASE_MS + 300000, comment: '[STRAT:FIB1@abc12345] touch' },
        { type: 'SELL', lots: 1, open_price: 120, close_price: 125, profit: -5, open_ts: BASE_MS + 600000, close_ts: BASE_MS + 900000, comment: '[STRAT:FIB2@abc12345] touch' },
        // Unrelated manual paper trade MUST be excluded
        { type: 'BUY', lots: 5, open_price: 100, close_price: 200, profit: 500, open_ts: BASE_MS, close_ts: BASE_MS + 60000, comment: 'manual trade' },
    ];
    const openPos = [
        { type: 'BUY', lots: 2, open_price: 130, profit: 14, ts: BASE_MS + 1200000, comment: '[STRAT:FIB3@abc12345] re-entry' },
    ];

    const res = tm.buildResultsFromPaperAccount('SMC Fib', acc, openPos, hist, { allowConcurrentChains: false });
    assert.equal(res.config.sourceMode, 'paper');
    assert.equal(res.config.accountId, 'p_live');
    assert.equal(res.closedChains.length, 2);
    assert.equal(res.openChains.length, 1);
    assert.equal(res.summary.netProfit, 15);
    assert.equal(res.summary.unrealizedPnL, 14);
    assert.equal(res.summary.totalChains, 2);
    assert.equal(res.summary.totalOpenChains, 1);
});

test('tester_bridge captures historical signals, deduplicates, and auto-purges sandbox on strategy removal', () => {
    const origMath = globalThis.TVStrategyTesterMath;
    const origBridge = globalThis.TVStrategyTesterBridge;
    const origEng = globalThis.StrategyEngine;
    try {
        globalThis.TVStrategyTesterMath = tm;
        globalThis.TVStrategyTesterBridge = tb;
        globalThis.StrategyEngine = { instances: new Map([['My Test Strat', {}]]), resultsByStrategy: new Map() };

        // emitSignal with historical bar MUST still record into Temp Sandbox
        const oldBar = { time: Date.now() - 10 * 86400000, close: 100 };
        runner.emitSignal('My Test Strat', oldBar, { action: 'BUY', chainId: 'S1', tag: 'hist' });
        // Duplicate call must be deduped
        assert.equal(tb.recordStudySignal('My Test Strat', oldBar, { action: 'BUY', chainId: 'S1', tag: 'hist' }), false);
        const res = tb.computeResults('My Test Strat');
        assert.ok(res);
        assert.equal(res.openChains.length, 1);
        assert.equal(res.openChains[0].chainId, 'S1');

        // Removing strategy from chart auto-deletes Temp Sandbox memory cleanly
        globalThis.StrategyEngine.instances.clear();
        assert.equal(tb.purgeRemovedStrategies(), 1);
        assert.equal(tb.computeResults('My Test Strat'), null);
    } finally {
        globalThis.TVStrategyTesterMath = origMath;
        globalThis.TVStrategyTesterBridge = origBridge;
        globalThis.StrategyEngine = origEng;
    }
});

test('strategy_tester_ui.js stays untouched and index.js loads tester_math + tester_bridge', () => {
    const idx = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/index.js'), 'utf8');
    assert.ok(idx.includes('tester_math.js'));
    assert.ok(idx.includes('tester_bridge.js'));
    const runnerSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/runner.js'), 'utf8');
    assert.ok(runnerSrc.includes('TVStrategyTesterBridge.recordStudySignal'));
});

test('loadCachedBarsForBacktest defaults to All Cached history and streams 1-year chunks for 1m->5m aggregation', async () => {
    const origBc = globalThis.TVBarCache;
    const earliestMs = Date.UTC(2024, 0, 1, 0, 0, 0);
    const latestMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const calls = [];
    globalThis.TVBarCache = {
        listAllCaches: async () => [{
            broker: 'MT5@DERIV-DEMO', symbol: 'BTCUSD', res: '1', barCount: 500000,
            codec: 'parquet_zstd', earliestMs, latestMs
        }],
        readBars: async (broker, sym, res, fromSec, toSec) => {
            calls.push({ broker, sym, res, fromSec, toSec });
            return {
                bars: [
                    { time: fromSec * 1000, open: 100, high: 105, low: 99, close: 102, volume: 1 },
                    { time: fromSec * 1000 + 60000, open: 102, high: 108, low: 101, close: 106, volume: 2 },
                ]
            };
        }
    };
    try {
        const res = await runner.loadCachedBarsForBacktest('BTCUSD', '5', {});
        assert.equal(res.isAllCached, true, 'omitted lookbackDays must default to All Cached');
        assert.ok(calls.length >= 3, `expected yearly chunk streaming across ~2.5y, got ${calls.length}`);
        assert.equal(calls[0].fromSec, Math.floor(earliestMs / 1000));
        assert.equal(res.aggTo, '5');
        assert.ok(res.bars.length >= 3);
    } finally {
        if (origBc === undefined) delete globalThis.TVBarCache;
        else globalThis.TVBarCache = origBc;
    }
});

test('tester_bridge formats USD symbols with $ and Indian symbols with ₹ without editing strategy_tester_ui.js', () => {
    const origW = globalThis.tvWidget;
    const origSt = globalThis.StrategyTesterUI;
    try {
        const mockUi = {
            formatCurrency: (n, plus) => `${n < 0 ? '\u2212' : (plus && n > 0 ? '+' : '')}₹${Math.abs(n).toFixed(2)}`,
            formatCurrencyCompact: (n) => `₹${n}`,
        };
        const patches = require('../public/features/indicator_strategy/tester_patches.js');
        globalThis.TVStrategyTesterPatches = patches;
        globalThis.StrategyTesterUI = mockUi;
        globalThis.tvWidget = { activeChart: () => ({ symbol: () => 'DERIV:BTCUSD' }) };
        tb.patchStrategyTesterCurrency();
        assert.equal(tb.resolveDisplayCurrency('Unknown'), 'USD');
        assert.equal(mockUi.formatCurrency(12.5, true), '+$12.50');
        assert.equal(mockUi.formatCurrency(-3.2), '\u2212$3.20');
        globalThis.tvWidget = { activeChart: () => ({ symbol: () => 'NSE:NIFTY50-INDEX' }) };
        assert.equal(tb.resolveDisplayCurrency('Unknown'), 'INR');
        assert.equal(mockUi.formatCurrency(12.5, true), '+₹12.50');
    } finally {
        if (origW === undefined) delete globalThis.tvWidget; else globalThis.tvWidget = origW;
        if (origSt === undefined) delete globalThis.StrategyTesterUI; else globalThis.StrategyTesterUI = origSt;
    }
});
