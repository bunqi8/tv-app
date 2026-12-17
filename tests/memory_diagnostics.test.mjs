import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const memMath = require('../public/features/diagnostics/memory_math.js');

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
        db: {
            connect: async () => fakeConn,
            globFiles: async () => [{ fileName: 'pq_1.parquet', fileSize: 2 * 1024 * 1024 }]
        }
    });
    assert.equal(res.ok, true);
    assert.equal(res.sqlMemoryMB, 42.5);
    assert.equal(res.sqlLimitMB, 1024);
    assert.equal(res.vfsFiles.length, 1);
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
            querySelectorAll: () => [{ width: 1000, height: 1000 }], // 4MB RGBA
            querySelector: () => ({
                contentWindow: { performance: { memory: { ...sharedMem } } },
                contentDocument: {
                    getElementsByTagName: (tag) => new Array(tag === '*' ? 4200 : 4),
                    querySelectorAll: () => [{ width: 1000, height: 1000 }] // 4MB RGBA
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
    // measurableTotalMB = 191.1 committed V8 + 30 DuckDB SQL + 10 VFS + 7.6 Canvas (rounded to 0.1MB)
    assert.ok(Math.abs(report.measurableTotalMB - 238.7) <= 0.3, `got ${report.measurableTotalMB}`);
    assert.ok(report.reasons.some(r => r.id === 'demo_chart_lines' && r.severity === 'critical'));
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
