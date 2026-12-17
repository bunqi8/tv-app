import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const memMath = require('../public/features/diagnostics/memory_math.js');

test('estimateBytes handles cyclic objects and extrapolates large bar arrays accurately', () => {
    const cyclic = { a: 1, label: 'NIFTY50' };
    cyclic.self = cyclic;
    assert.ok(memMath.estimateBytes(cyclic) > 50);

    const bars = Array.from({ length: 10000 }, (_, i) => ({
        time: 1700000000000 + i * 60000,
        open: 25900,
        high: 25920,
        low: 25890,
        close: 25911.25,
        volume: 1200
    }));
    const bytes = memMath.estimateBytes(bars, { maxDepth: 2, sampleCap: 25 });
    assert.ok(bytes > 500000 && bytes < 5000000, `expected reasonable sampled bytes, got ${bytes}`);
});

test('collectMemoryReport combines outer + iframe heap and flags 290-position demo chart explosion', () => {
    const fakeLines = new Map();
    for (let i = 1; i <= 290; i++) {
        fakeLines.set(i, {
            destroyed: false,
            posLine: { id: `p${i}` },
            tpLine: i % 2 === 0 ? { id: `t${i}` } : null,
            slLine: { id: `s${i}` }
        });
    }
    const env = {
        performance: {
            memory: { usedJSHeapSize: 115 * 1024 * 1024, totalJSHeapSize: 150 * 1024 * 1024, jsHeapSizeLimit: 4096 * 1024 * 1024 }
        },
        document: {
            getElementsByTagName: (tag) => new Array(tag === '*' ? 1900 : 12),
            querySelectorAll: () => [{ width: 1400, height: 800 }],
            querySelector: () => ({
                contentWindow: {
                    performance: {
                        memory: { usedJSHeapSize: 380 * 1024 * 1024, totalJSHeapSize: 420 * 1024 * 1024, jsHeapSizeLimit: 4096 * 1024 * 1024 }
                    }
                },
                contentDocument: {
                    getElementsByTagName: (tag) => new Array(tag === '*' ? 4200 : 4),
                    querySelectorAll: () => [{ width: 2200, height: 1400 }]
                }
            })
        },
        TradingEngine: { getActiveBrokerKey: () => 'paper' },
        TradeUIInstance: {
            currentSymbol: 'XAUUSD',
            nativeLines: fakeLines,
            positions: new Array(290).fill({ symbol: 'XAUUSD', profit: 10 }),
            orders: [],
            activityLogs: new Array(150).fill({ event: 'Tick' })
        },
        PaperTrading: {
            getAccountSummary: () => ({ nickname: 'Demo XAU', scope: 'main', openPositionsCount: 290, pendingOrdersCount: 0 }),
            getAccounts: () => [{ id: 'paper_1', name: 'Demo XAU' }],
            _hotCache: { 'paper_1::main': { positions: new Array(290).fill({ ticket: 1 }) } },
            _historyMemCache: new Map([['paper_1::main', [{ id: 1 }, { id: 2 }]]])
        },
        MT5API: { isMt5Symbol: (s) => s === 'XAUUSD' },
        duckdbPromise: Promise.resolve(),
        _barsCache: {
            XAUUSD_1: new Array(12000).fill({ time: 1, open: 1, high: 1, low: 1, close: 1 }),
            NIFTY50_5: new Array(18000).fill({ time: 1, open: 1, high: 1, low: 1, close: 1 }),
            BANKNIFTY_1: new Array(15000).fill({ time: 1, open: 1, high: 1, low: 1, close: 1 })
        },
        TVBarReplay: { isActive: () => false, _preloadedAllChartBars: new Array(6000).fill({ time: 1 }) },
        FlightRecorder: { errors: [], consoleLogs: [], timeline: [], _rawArgsById: new Map(Array.from({ length: 80 }, (_, i) => [i, ['obj']])) },
        localStorage: { length: 1, key: () => 'tv_fr_timeline_ring', getItem: () => 'x'.repeat(5000) }
    };

    const report = memMath.collectMemoryReport(env);
    assert.equal(report.topHeap.usedMB, 115);
    assert.equal(report.iframeHeap.usedMB, 380);
    assert.equal(report.combinedJsHeapMB, 495);
    assert.equal(report.demo.isDemoMode, true);
    assert.equal(report.demo.openPositions, 290);
    assert.equal(report.demo.adapters, 290 + 145 + 290);
    assert.equal(report.barsCache.inactiveKeys, 2);
    assert.ok(report.reasons.some(r => r.id === 'demo_chart_lines' && r.severity === 'critical'));
    assert.ok(report.reasons.some(r => r.id === 'duckdb_worker'));
    assert.ok(report.reasons.some(r => r.id === 'bars_cache_bloat'));
    assert.ok(report.reasons.some(r => r.id === 'idle_replay_snapshot'));
});

test('runSafeMemoryRelief purges only inactive symbol bars and idle replay snapshots cleanly', () => {
    const env = {
        TradeUIInstance: { currentSymbol: 'XAUUSD', activityLogs: new Array(150).fill({}) },
        _barsCache: {
            XAUUSD_5: [{ time: 1 }, { time: 2 }],
            NIFTY50_5: new Array(5000).fill({ time: 1 }),
            ETHUSD_1: new Array(3000).fill({ time: 1 })
        },
        TVBarReplay: {
            isActive: () => false,
            _preloadedAllChartBars: new Array(4000).fill({ time: 1 }),
            _preloadedPastChartBars: [{ time: 1 }],
            _preloadedFutureChartBars: [{ time: 2 }]
        },
        FlightRecorder: {
            _rawArgsById: new Map([['a', [1]], ['b', [2]]]),
            consoleLogs: new Array(100).fill({ message: 'x' })
        }
    };

    const barRes = memMath.runSafeMemoryRelief('purge_inactive_bars', env);
    assert.equal(barRes.removedKeys, 2);
    assert.equal(barRes.freedBars, 12002);
    assert.equal(env._barsCache.XAUUSD_5.length, 2);
    assert.equal(env._barsCache.NIFTY50_5, undefined);
    assert.equal(env.TVBarReplay._preloadedAllChartBars.length, 0);

    const logRes = memMath.runSafeMemoryRelief('trim_logs', env);
    assert.equal(env.FlightRecorder._rawArgsById.size, 0);
    assert.equal(env.FlightRecorder.consoleLogs.length, 40);
    assert.equal(env.TradeUIInstance.activityLogs.length, 100);
    assert.ok(logRes.trimmedLogs >= 110);
});
