import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PQRead = require('../public/features/tv_bar_cache/parquet_read.js');
const PQMerge = require('../public/features/tv_bar_cache/parquet_merge.js');

function makeFakeBlob(size = 2 * 1024 * 1024 + 64) {
    const u8 = new Uint8Array(size);
    u8[0] = 80; u8[1] = 65; u8[2] = 82; u8[3] = 49; // PAR1
    return u8;
}

function makeArrowRes(rows) {
    const cols = {
        time: rows.map((r) => r.time),
        open: rows.map((r) => r.open),
        high: rows.map((r) => r.high),
        low: rows.map((r) => r.low),
        close: rows.map((r) => r.close),
        volume: rows.map((r) => r.volume)
    };
    return {
        numRows: rows.length,
        getChild: (name) => ({ get: (i) => cols[name][i] }),
        toArray: () => rows
    };
}

test('parquet_read deduplicates concurrent large registrations and defers dropFile until refCount === 0', async () => {
    PQRead.clear();
    let registerCalls = 0;
    const dropped = [];
    let releaseQueries;
    const gate = new Promise((r) => { releaseQueries = r; });

    const db = {
        async registerFileBuffer() {
            registerCalls++;
            await new Promise((r) => setTimeout(r, 15));
        },
        async dropFile(name) { dropped.push(name); },
        async connect() {
            return {
                async query() {
                    await gate;
                    return makeArrowRes([{ time: 1797500000000n, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }]);
                },
                async close() {}
            };
        }
    };
    globalThis.db = db;
    try {
        const blob = makeFakeBlob();
        const p1 = PQRead.queryParquetBars(db, { cacheKey: 'MT5@DERIV-DEMO:BTCUSD::1', updatedAt: 100, u8: blob, fromMs: 1797490000000, toMs: 1797510000000, barCount: 1000 });
        const p2 = PQRead.queryParquetBars(db, { cacheKey: 'MT5@DERIV-DEMO:BTCUSD::1', updatedAt: 100, u8: blob, fromMs: 1797490000000, toMs: 1797510000000, barCount: 1000 });

        await new Promise((r) => setTimeout(r, 30));
        assert.equal(registerCalls, 1, 'concurrent callers must share one registerFileBuffer');
        assert.equal(PQRead.getActiveReadCount(), 2);

        // Invalidate mid-flight: must NOT drop while queries are active!
        PQRead.invalidate('MT5@DERIV-DEMO:BTCUSD::1');
        assert.equal(dropped.length, 0, 'dropFile must be deferred while refCount > 0');

        releaseQueries();
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(r1.readFailed, false);
        assert.equal(r2.readFailed, false);
        assert.equal(r1.bars.length, 1);
        assert.equal(r1.bars[0].time, 1797500000000);
        assert.equal(dropped.length, 1, 'deferred dropFile must run once all readers release');
        assert.equal(PQRead.getActiveReadCount(), 0);
    } finally {
        PQRead.clear();
        delete globalThis.db;
    }
});

test('parquet_read reloads blob and retries once when a reused VFS handle vanishes externally', async () => {
    PQRead.clear();
    let regCalls = 0, loadCalls = 0, queryCalls = 0;
    const db = {
        async registerFileBuffer() { regCalls++; },
        async dropFile() {},
        async connect() {
            return {
                async query() {
                    queryCalls++;
                    if (queryCalls === 2) throw new Error('IO Error: No files found that match the pattern');
                    return makeArrowRes([{ time: 1797500060000, open: 2, high: 3, low: 1, close: 2.5, volume: 5 }]);
                },
                async close() {}
            };
        }
    };
    globalThis.db = db;
    try {
        const blob = makeFakeBlob();
        const r1 = await PQRead.queryParquetBars(db, { cacheKey: 'K1', updatedAt: 200, u8: blob, fromMs: 1797500000000, toMs: 1797510000000, barCount: 100 });
        assert.equal(r1.bars.length, 1);
        assert.equal(PQRead.hasRegistered('K1', 200), true);

        const r2 = await PQRead.queryParquetBars(db, {
            cacheKey: 'K1', updatedAt: 200, u8: new Uint8Array([80, 65, 82, 49]),
            fromMs: 1797500000000, toMs: 1797510000000, barCount: 100,
            loadBlob: async () => { loadCalls++; return { payload: blob }; }
        });
        assert.equal(r2.readFailed, false);
        assert.equal(r2.bars.length, 1);
        assert.equal(loadCalls, 1, 'must reload blob from IDB on missing VFS error');
        assert.equal(regCalls, 2, 'must re-register reloaded blob once');
    } finally {
        PQRead.clear();
        delete globalThis.db;
    }
});

test('parquet_read detects seconds-unit Parquet timestamps via footer probe and normalizes to ms', async () => {
    PQRead.clear();
    let step = 0;
    const db = {
        async registerFileBuffer() {},
        async dropFile() {},
        async connect() {
            return {
                async query(sql) {
                    step++;
                    if (step === 1) return makeArrowRes([]); // ms WHERE returns 0 rows
                    if (sql.includes('MIN(time)')) return { numRows: 1, toArray: () => [{ min_t: 1797000000, max_t: 1797600000, cnt: 5000 }] };
                    return makeArrowRes([{ time: 1797500000, open: 10, high: 12, low: 9, close: 11, volume: 4 }]);
                },
                async close() {}
            };
        }
    };
    globalThis.db = db;
    try {
        const res = await PQRead.queryParquetBars(db, {
            cacheKey: 'K_SEC', updatedAt: 300, u8: makeFakeBlob(1024),
            fromMs: 1797490000000, toMs: 1797510000000, barCount: 5000
        });
        assert.equal(res.readFailed, false);
        assert.equal(res.normalizedSec, true);
        assert.equal(res.bars.length, 1);
        assert.equal(res.bars[0].time, 1797500000000);
    } finally {
        PQRead.clear();
        delete globalThis.db;
    }
});

test('saveBarsIntoLargeParquet defers tiny live-tail merges while a Parquet read is active', async () => {
    const origPr = globalThis.TVParquetRead;
    globalThis.TVParquetRead = { getActiveReadCount: () => 1, invalidate() {} };
    try {
        const res = await PQMerge.saveBarsIntoLargeParquet(
            { mergeCoverageRanges: (r) => r, subtractCoveredFromSpans: (s) => s, schemaVer: 2, metaStore: 'm', blobStore: 'b', idbPutMany: async () => true, setMemMeta() {}, getClearEpoch: () => 0 },
            { barCount: 4720527, codec: 'parquet_zstd', ranges: [] },
            { codec: 'parquet_zstd', payload: makeFakeBlob() },
            [{ time: 1797695000000, open: 1, high: 2, low: 1, close: 2, volume: 1 }],
            null,
            { isEnd: false },
            'MT5@DERIV-DEMO:BTCUSD::1',
            Date.now(),
            0
        );
        assert.equal(res.deferredByRead, true);
        assert.equal(res.confirmedDb, false);
    } finally {
        if (origPr === undefined) delete globalThis.TVParquetRead;
        else globalThis.TVParquetRead = origPr;
    }
});

test('parquet_read silences normal weekend empty windows, caches metaProbe, and still warns on >4d gaps', async () => {
    PQRead.clear();
    const warns = [];
    let probeCalls = 0;
    const origWarn = console.warn;
    console.warn = (...args) => warns.push(args);
    const db = {
        async registerFileBuffer() {},
        async dropFile() {},
        async connect() {
            return {
                async query(sql) {
                    if (sql.includes('MIN(time)')) {
                        probeCalls++;
                        return { numRows: 1, toArray: () => [{ min_t: 1294005660000, max_t: 1797976680000, cnt: 5560301 }] };
                    }
                    return makeArrowRes([]);
                },
                async close() {}
            };
        }
    };
    globalThis.db = db;
    try {
        const blob = makeFakeBlob();
        // Exact Sat 12 Dec 2026 13:44 UTC -> Sun 13 Dec 2026 01:30 UTC weekend close (11.76h)
        const r1 = await PQRead.queryParquetBars(db, { cacheKey: 'MT5@DERIV-DEMO:XAUUSD::1', updatedAt: 500, u8: blob, fromMs: 1797083084000, toMs: 1797125436000, barCount: 5560301 });
        assert.equal(r1.readFailed, false);
        assert.equal(r1.emptyVerified, true);
        assert.equal(warns.length, 0, 'normal weekend/market-closed gap must not warn');
        assert.equal(probeCalls, 1);

        // Repeat short closed gap reuses cached entry.metaProbe (no second MIN/MAX scan)
        await PQRead.queryParquetBars(db, { cacheKey: 'MT5@DERIV-DEMO:XAUUSD::1', updatedAt: 500, u8: blob, fromMs: 1797090000000, toMs: 1797120000000, barCount: 5560301 });
        assert.equal(probeCalls, 1, 'cached metaProbe must be reused on same (cacheKey, updatedAt)');

        // Genuine suspicious 7-day empty hole INSIDE [minT, maxT] must still warn!
        await PQRead.queryParquetBars(db, { cacheKey: 'MT5@DERIV-DEMO:XAUUSD::1', updatedAt: 500, u8: blob, fromMs: 1796000000000, toMs: 1796000000000 + 7 * 86400000, barCount: 5560301 });
        assert.equal(warns.length, 1, 'unexpected >4d empty hole inside [minT, maxT] must still warn');
        assert.ok(String(warns[0][0]).includes('parquet_empty_window'));
    } finally {
        console.warn = origWarn;
        PQRead.clear();
        delete globalThis.db;
    }
});
