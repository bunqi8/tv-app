import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const memMath = require('../public/features/diagnostics/memory_math.js');
const bootDiff = require('../public/features/diagnostics/boot_diff.js');
const liveTracker = require('../public/features/diagnostics/live_tracker.js');

test('parseDuckSizeToBytes parses DuckDB PRAGMA database_size size strings cleanly', () => {
    assert.equal(memMath.parseDuckSizeToBytes('0 bytes'), 0);
    assert.equal(memMath.parseDuckSizeToBytes('10.0 MiB'), 10 * 1024 * 1024);
    assert.equal(memMath.parseDuckSizeToBytes('1.5 GiB'), Math.round(1.5 * 1024 * 1024 * 1024));
    assert.equal(memMath.parseDuckSizeToBytes('512 KiB'), 512 * 1024);
});

test('probeDuckDbMemoryAsync queries PRAGMA database_size and globFiles cleanly', async () => {
    const fakeConn = {
        query: async (sql) => {
            assert.match(sql, /PRAGMA database_size/);
            return [{ memory_usage: '42.5 MiB', memory_limit: '1024.0 MiB', database_size: '12.0 MiB', wal_size: '0 bytes' }];
        },
        close: async () => {}
    };
    const res = await memMath.probeDuckDbMemoryAsync({
        _tvQueryDuckWorkerMem: async () => ({
            wasmLinearBytes: 72 * 1024 * 1024,
            wasmResBytes: 35 * 1024 * 1024,
            workerUsedBytes: 12 * 1024 * 1024,
            workerTotalBytes: 24 * 1024 * 1024
        }),
        db: {
            connect: async () => fakeConn,
            globFiles: async () => [{ fileName: 'pq_1.parquet', fileSize: 2 * 1024 * 1024 }]
        }
    });
    assert.equal(res.ok, true);
    assert.equal(res.sqlMemoryMB, 42.5);
    assert.equal(res.sqlLimitMB, 1024);
    assert.equal(res.vfsFiles.length, 1);
    assert.equal(res.workerProbeOk, true);
    assert.equal(res.wasmLinearBytes, 72 * 1024 * 1024);
    assert.equal(res.workerTotalBytes, 24 * 1024 * 1024);
});

test('collectMemoryReport uses only real measurements without synthetic constants', () => {
    const fakeLines = new Map();
    for (let i = 1; i <= 290; i++) {
        fakeLines.set(i, { destroyed: false, posLine: { id: `p${i}` }, slLine: { id: `s${i}` } });
    }
    const sharedMem = { usedJSHeapSize: 150 * 1024 * 1024, totalJSHeapSize: 191.1 * 1024 * 1024, jsHeapSizeLimit: 4096 * 1024 * 1024 };
    const env = {
        performance: { memory: sharedMem },
        document: {
            getElementsByTagName: (tag) => new Array(tag === '*' ? 1900 : 12),
            querySelectorAll: () => [{ width: 1000, height: 1000 }],
            querySelector: () => ({
                contentWindow: { performance: { memory: { ...sharedMem } } },
                contentDocument: {
                    getElementsByTagName: (tag) => new Array(tag === '*' ? 4200 : 4),
                    querySelectorAll: () => [{ width: 1000, height: 1000 }]
                }
            })
        },
        TradingEngine: { getActiveBrokerKey: () => 'paper' },
        TradeUIInstance: { currentSymbol: 'XAUUSD', nativeLines: fakeLines, positions: new Array(290).fill({}), orders: [], activityLogs: [] },
        PaperTrading: { getAccountSummary: () => ({ nickname: 'Demo XAU', scope: 'main', openPositionsCount: 290, pendingOrdersCount: 0 }), getAccounts: () => [{}] },
        db: { connect: async () => ({}) },
        _barsCache: { XAUUSD_5: new Array(1000).fill({ time: 1, open: 1, high: 1, low: 1, close: 1 }) }
    };

    const report = memMath.collectMemoryReport(env, {
        duckProbe: { ok: true, sqlMemoryBytes: 30 * 1024 * 1024, sqlLimitBytes: 1024 * 1024 * 1024, vfsFiles: [{ fileName: 'a.parquet', fileSize: 10 * 1024 * 1024 }] }
    });
    assert.equal(report.sharedV8Heap.usedMB, 150);
    assert.equal(report.sharedV8Heap.totalMB, 191.1);
    assert.equal(report.replayDuck.duckSqlUsedMB, 30);
    assert.equal(report.canvasDom.canvasRgbaMB, 7.6);
    assert.ok(Math.abs(report.measurableTotalMB - 238.7) <= 0.3, `got ${report.measurableTotalMB}`);
    assert.ok(report.reasons.some(r => r.id === 'demo_chart_lines' && r.severity === 'critical'));
});

test('computeBootAndGrowthDiff builds step waterfall deltas and T0 -> Now rate accurately', () => {
    const tBase = 1700000000000;
    const fr = {
        _bootState: {
            memCheckpoints: [
                { label: 'page_boot', atMs: 100, ts: tBase, usedMB: 14, totalMB: 20, domTotal: 80 },
                { label: 'chart_ready', atMs: 4200, ts: tBase + 4100, usedMB: 104, totalMB: 138, domTotal: 1950 },
                { label: 'settled_t0', atMs: 6700, ts: tBase + 6600, usedMB: 120, totalMB: 155, domTotal: 2050, barsTotal: 1000, adapters: 2, openPositions: 1 }
            ],
            baselineT0: { label: 'settled_t0', ts: tBase + 6600, usedMB: 120, totalMB: 155, domTotal: 2050, barsTotal: 1000, adapters: 2, openPositions: 1 },
            peakMem: { usedMB: 245, totalMB: 310, atMs: 8500 }
        }
    };
    const report = {
        ts: tBase + 6600 + 600000, // 10 minutes after T0
        sharedV8Heap: { usedMB: 220, totalMB: 280 },
        canvasDom: { totalNodes: 2450 },
        barsCache: { totalBars: 3500 },
        demo: { adapters: 42, openPositions: 15 }
    };
    const diff = bootDiff.computeBootAndGrowthDiff(fr, report);
    assert.equal(diff.waterfall.length, 3);
    assert.equal(diff.waterfall[1].deltaUsedMB, 90);
    assert.equal(diff.waterfall[1].deltaDom, 1870);
    assert.equal(diff.baselineDiff.usedDeltaMB, 100);
    assert.equal(diff.baselineDiff.committedDeltaMB, 125);
    assert.equal(diff.baselineDiff.rateUsedMBPerMin, 10);
    assert.equal(diff.baselineDiff.domDelta, 400);
    assert.equal(diff.baselineDiff.barsDelta, 2500);
    assert.equal(diff.baselineDiff.adaptersDelta, 40);
    assert.equal(diff.peak.totalMB, 310);
    assert.equal(diff.peak.atSec, 8.5);
});

test('collectMemoryReport adds Worker WASM + V8 heap and flags DuckDB + Monaco drivers', () => {
    const sharedMem = { usedJSHeapSize: 70 * 1024 * 1024, totalJSHeapSize: 100 * 1024 * 1024, jsHeapSizeLimit: 4096 * 1024 * 1024 };
    const env = {
        performance: { memory: sharedMem },
        monaco: { editor: {} },
        db: { connect: async () => ({}) },
        document: { getElementsByTagName: () => [], querySelectorAll: () => [], querySelector: () => null }
    };
    const report = memMath.collectMemoryReport(env, {
        duckProbe: {
            ok: true,
            sqlMemoryBytes: 0,
            sqlLimitBytes: 1024 * 1024 * 1024,
            vfsFiles: [],
            workerProbeOk: true,
            wasmLinearBytes: 80 * 1024 * 1024,
            wasmResBytes: 35 * 1024 * 1024,
            workerUsedBytes: 15 * 1024 * 1024,
            workerTotalBytes: 30 * 1024 * 1024
        }
    });
    assert.equal(report.measurableTotalMB, 210);
    assert.ok(report.reasons.some(r => r.id === 'duckdb_wasm_worker'));
    assert.ok(report.reasons.some(r => r.id === 'monaco_eager_preload'));
});

test('runSafeMemoryRelief purges inactive _barsCache and _tvParquetCache cleanly', () => {
    const env = {
        TradeUIInstance: { currentSymbol: 'XAUUSD', activityLogs: new Array(150).fill({}) },
        _barsCache: { XAUUSD_5: [{ time: 1 }], NIFTY50_5: new Array(5000).fill({ time: 1 }) },
        _tvParquetCache: { 'https://hf.co/XAUUSD/1.parquet': { vfsName: 'pq_xau.parquet', bytes: new Uint8Array(10) }, 'https://hf.co/NIFTY/1.parquet': { vfsName: 'pq_nifty.parquet', bytes: new Uint8Array(20) } }
    };
    const res = memMath.runSafeMemoryRelief('purge_inactive_bars', env);
    assert.equal(res.removedKeys, 2);
    assert.equal(res.freedBars, 5000);
});

test('TVMemoryLiveTracker keeps O(1) bounded samples and computes real-time deltas accurately', () => {
    liveTracker.reset();
    const realNow = Date.now;
    let fakeTs = 1700000000000;
    Date.now = () => fakeTs;
    try {
        for (let i = 0; i < 65; i++) {
            fakeTs += 2000;
            liveTracker.recordSample({
                sharedV8Heap: { usedMB: 70 + i * 0.5, totalMB: 130 + i * 0.5 },
                measurableTotalMB: 140 + i * 0.5,
                canvasDom: { totalNodes: 3000 + i * 2, canvasRgbaMB: 11.3 },
                barsCache: { totalBars: 500 + i * 10, totalMB: 1.2 },
                replayDuck: { replayTotalBars: 0 },
                demo: { adapters: i % 3 === 0 ? 4 : 2, openPositions: 1, pendingOrders: 1, paperHistoryItems: i },
                chartEngine: { renderedBars: 1000, studiesCount: 2 }
            });
        }
        assert.equal(liveTracker.getSamplesCount(), liveTracker.MAX_SAMPLES);
        const sum = liveTracker.getSummary();
        assert.ok(sum.v8DeltaMB > 0, `expected positive v8DeltaMB, got ${sum.v8DeltaMB}`);
        assert.ok(sum.rateMBPerMin > 10, `expected live rateMBPerMin > 10, got ${sum.rateMBPerMin}`);
        assert.ok(sum.changedDrivers.some(d => d.key === 'dom' && d.delta > 0));
        assert.ok(sum.changedDrivers.some(d => d.key === 'bars' && d.delta > 0));
        assert.match(sum.sparklineSvg, /<svg/);
    } finally {
        Date.now = realNow;
        liveTracker.reset();
    }
});

test('collectMemoryReport tracks cross-tab localStorage IPC writes and flags high churn', () => {
    const sharedMem = { usedJSHeapSize: 75 * 1024 * 1024, totalJSHeapSize: 130 * 1024 * 1024, jsHeapSizeLimit: 4096 * 1024 * 1024 };
    const report = memMath.collectMemoryReport({
        performance: { memory: sharedMem },
        __tvLsWriteStats: { writes: 320, bytes: 2048 * 1024, skipped: 45, byKey: { tv_paper_hot_v2: { writes: 300, bytes: 2000 * 1024 } } },
        document: { getElementsByTagName: () => [], querySelectorAll: () => [], querySelector: () => null }
    });
    assert.equal(report.recorder.lsWrites, 320);
    assert.equal(report.recorder.lsSkipped, 45);
    assert.ok(report.reasons.some(r => r.id === 'ls_ipc_bloat' && r.severity === 'high'));
});
