import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('../public/features/tv_bar_cache/tab_sync.js');

function loadMerge(opts = {}) {
    const src = fs.readFileSync(path.resolve('public/features/tv_bar_cache/parquet_merge.js'), 'utf8');
    const queries = [];
    const writtenCsvs = [];
    let zstd7Calls = 0;
    const db = {
        registerFileBuffer: async () => {},
        registerFileText: async (_name, txt) => { writtenCsvs.push(txt); },
        dropFile: async () => {},
        copyFileToBuffer: async () => new Uint8Array([1, 2, 3, 4]),
        connect: async () => ({
            close: async () => {},
            query: async (sql) => {
                queries.push(sql);
                if (opts.failZstd7 && sql.includes('COMPRESSION_LEVEL 7')) {
                    zstd7Calls++;
                    throw new Error('COMPRESSION_LEVEL unsupported');
                }
                if (sql.includes('SELECT COUNT(*)')) {
                    return { toArray: () => [{ cnt: 1005, min_t: 1000, max_t: 9000 }] };
                }
                return null;
            },
        }),
    };
    const sb = {
        window: null,
        console,
        db,
        TVParquetRead: { getActiveReadCount: () => Number(opts.activeReads || 0), invalidate: () => {} },
        Uint8Array, Number, String, Array, Map, Set, Math, Promise,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb, { filename: 'parquet_merge.js' });
    return { pm: sb.TVParquetMerge, queries, writtenCsvs, getZstd7Calls: () => zstd7Calls };
}

test('disjoint newer append uses pure UNION ALL only when incomingPreSortedDeduped is true and caches zstd7 failure', async () => {
    const { pm, queries, getZstd7Calls } = loadMerge({ failZstd7: true });
    const oldBlob = { codec: 'parquet_zstd', payload: new Uint8Array([9]) };
    const oldMeta = { barCount: 1000, earliestMs: 1000, latestMs: 5000 };
    const r1 = await pm.mergeParquetBlobs(oldBlob, oldMeta, new Uint8Array([8]), {
        codec: 'parquet_zstd', barCount: 5, earliestMs: 5060, latestMs: 9000, incomingPreSortedDeduped: true,
    });
    assert.equal(r1.merged, true);
    assert.equal(r1.codec, 'parquet_zstd');
    assert.equal(getZstd7Calls(), 1, 'should probe COMPRESSION_LEVEL 7 once');
    const copy1 = queries.find((q) => q.startsWith('COPY ('));
    assert.ok(copy1.includes('UNION ALL'), 'must use UNION ALL');
    assert.ok(!copy1.includes('QUALIFY ROW_NUMBER'), 'pre-deduped disjoint newer append must skip ROW_NUMBER partition');
    assert.ok(!copy1.includes('ORDER BY time'), 'pre-deduped disjoint newer append must skip full-table sort');

    // Second merge must skip COMPRESSION_LEVEL 7 altogether
    await pm.mergeParquetBlobs(oldBlob, oldMeta, new Uint8Array([7]), {
        codec: 'parquet_zstd', barCount: 5, earliestMs: 5060, latestMs: 9000, incomingPreSortedDeduped: true,
    });
    assert.equal(getZstd7Calls(), 1, 'must NOT retry failing COMPRESSION_LEVEL 7 after caching');
});

test('raw external disjoint Parquet WITHOUT incomingPreSortedDeduped still runs safe dedup + sort', async () => {
    const { pm, queries } = loadMerge();
    const oldBlob = { codec: 'parquet_zstd', payload: new Uint8Array([9]) };
    const oldMeta = { barCount: 1000, earliestMs: 1000, latestMs: 5000 };
    const r = await pm.mergeParquetBlobs(oldBlob, oldMeta, new Uint8Array([8]), {
        codec: 'parquet_zstd', barCount: 5, earliestMs: 5060, latestMs: 9000,
    });
    assert.equal(r.merged, true);
    const copySql = queries.find((q) => q.startsWith('COPY ('));
    assert.ok(copySql.includes('QUALIFY ROW_NUMBER()'), 'unverified raw Parquet must stay on safe dedup path');
    assert.ok(copySql.includes('ORDER BY time'), 'unverified raw Parquet must stay sorted');
});

test('mergeBarsIntoParquetBlob deduplicates intra-batch duplicate timestamps (last wins) before pure UNION ALL', async () => {
    const { pm, queries, writtenCsvs } = loadMerge();
    const oldBlob = { codec: 'parquet_zstd', payload: new Uint8Array([9]) };
    const oldMeta = { barCount: 1000, earliestMs: 1000, latestMs: 5000 };
    const r = await pm.mergeBarsIntoParquetBlob(oldBlob, oldMeta, [
        { time: 6000, open: 1, high: 2, low: 1, close: 1.5, volume: 10 },
        { time: 6000, open: 1, high: 3, low: 1, close: 2.5, volume: 20 },
        { time: 5500, open: 1, high: 1, low: 1, close: 1.2, volume: 5 },
    ]);
    assert.equal(r.merged, true);
    assert.equal(writtenCsvs.length, 1);
    const rows = writtenCsvs[0].trim().split('\n');
    assert.equal(rows.length, 3, 'header + 2 unique timestamps (duplicate 6000 removed)');
    assert.ok(rows[1].startsWith('5500,'));
    assert.equal(rows[2], '6000,1,3,1,2.5,20', 'last duplicate row must win');
    const mergeCopy = queries.filter((q) => q.startsWith('COPY ('))[1];
    assert.ok(!mergeCopy.includes('QUALIFY ROW_NUMBER'), 'deduped disjoint delta qualifies for pure UNION ALL');
});

test('filterClosedBars honors optional clock-skew margin seconds', () => {
    const nowSec = 1797690005; // 5s past minute boundary
    const bars = [
        { time: (1797690000 - 120) * 1000, close: 1 },
        { time: (1797690000 - 60) * 1000, close: 2 }, // closed only 5s ago
    ];
    assert.equal(ts.filterClosedBars(bars, 60, nowSec, 0).length, 2);
    const skewed = ts.filterClosedBars(bars, 60, nowSec, 10);
    assert.equal(skewed.length, 1, '10s skew margin must hold back bar that closed only 5s ago');
    assert.equal(skewed[0].close, 1);
});

test('saveBarsIntoLargeParquet defers < 5000-bar tail writes while a Parquet read is active', async () => {
    const { pm, queries } = loadMerge({ activeReads: 1 });
    const incoming = Array.from({ length: 861 }, (_, i) => ({ time: 6000 + i * 60000, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    const res = await pm.saveBarsIntoLargeParquet(
        {
            mergeCoverageRanges: (r) => r, subtractCoveredFromSpans: (s) => s, schemaVer: 2,
            metaStore: 'm', blobStore: 'b', idbPutMany: async () => true, setMemMeta: () => {}, getClearEpoch: () => 1,
        },
        { barCount: 4721695, codec: 'parquet_zstd', ranges: [], compressedBytes: 50000000 },
        { codec: 'parquet_zstd', payload: new Uint8Array([1]) },
        incoming, { start: 6, end: 100 }, { isEnd: false }, 'k1', Date.now(), 1
    );
    assert.equal(res.deferredByRead, true);
    assert.equal(queries.length, 0, 'must NOT freeze DuckDB with a 4.7M-bar rewrite while reads are active');
});

test('mt5_wrap defers saveBars immediately after cache_read_timeout instead of blocking getBars', async () => {
    const wrapCode = fs.readFileSync(path.resolve('public/features/tv_bar_cache/mt5_wrap.js'), 'utf8');
    const sb = {
        window: null,
        console,
        setTimeout: (fn) => { void fn; return 0; },
        clearTimeout: () => {},
        Date,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(wrapCode, sb);
    let saveCalled = 0;
    const bc = {
        makeSeriesKey: (ns, s, r) => `${ns}:${s}::${r}`,
        canonResolution: (r) => r,
        getResolutionIntervalSec: () => 60,
        readBars: async () => ({ readFailed: true, readError: 'cache_read_timeout', covered: false, bars: [] }),
        saveBars: async () => { saveCalled++; return new Promise(() => {}); }, // never resolves if awaited!
        recordCallAttempt: async () => {},
    };
    const live = [{ time: 1796766000000, open: 3590, high: 3592, low: 3589, close: 3591, volume: 10 }];
    const mt5Api = {
        accounts: [{ id: 'acc1', server: 'DERIV-DEMO' }],
        fetchBars: async () => live,
    };
    sb.TVBarCache = bc;
    assert.equal(sb.TVMt5BarCache.wrapMt5Api(mt5Api), true);
    const out = await mt5Api.fetchBars('XAUUSD', '1', 1796765993, 1796767312, 21, 'acc1', {});
    assert.equal(out.length, 1);
    assert.equal(saveCalled, 0, 'must NOT await saveBars inline after cache_read_timeout');

    // Confirm recoverEmptyChartSeries skips recovery while _tvGetBarsInFlight > 0
    const mt5Code = fs.readFileSync(path.resolve('public/mt5_api.js'), 'utf8');
    assert.ok(mt5Code.includes('Number(window._tvGetBarsInFlight || 0) > 0) return;'));
});

test('saveBarsIntoLargeParquet defers < 5000-bar tail writes while getBars is in flight or chart not ready', async () => {
    const src = fs.readFileSync(path.resolve('public/features/tv_bar_cache/parquet_merge.js'), 'utf8');
    const runWith = async (inFlight, ready) => {
        const queries = [];
        const sb = {
            window: null, console, _tvGetBarsInFlight: inFlight, __tvChartReady: ready,
            db: { registerFileBuffer: async () => {}, registerFileText: async () => {}, dropFile: async () => {}, copyFileToBuffer: async () => new Uint8Array([1]), connect: async () => ({ close: async () => {}, query: async (sql) => { queries.push(sql); return { toArray: () => [{ cnt: 1, min_t: 1, max_t: 2 }] }; } }) },
            TVParquetRead: { getActiveReadCount: () => 0, invalidate: () => {} },
            Uint8Array, Number, String, Array, Map, Set, Math, Promise,
        };
        sb.window = sb; sb.globalThis = sb;
        vm.runInNewContext(src, sb);
        const res = await sb.TVParquetMerge.saveBarsIntoLargeParquet(
            { mergeCoverageRanges: (r) => r, subtractCoveredFromSpans: (s) => s, schemaVer: 2, metaStore: 'm', blobStore: 'b', idbPutMany: async () => true, setMemMeta: () => {}, getClearEpoch: () => 1 },
            { barCount: 5560264, codec: 'parquet_zstd', ranges: [], compressedBytes: 80000000 },
            { codec: 'parquet_zstd', payload: new Uint8Array([1]) },
            [{ time: 1796766000000, open: 1, high: 2, low: 1, close: 1.5, volume: 1 }],
            { start: 1, end: 2 }, { isEnd: false }, 'k1', Date.now(), 1
        );
        return { res, queries };
    };
    const rBusy = await runWith(1, true);
    assert.equal(rBusy.res.deferredByRead, true);
    assert.equal(rBusy.queries.length, 0);
    const rBoot = await runWith(0, false);
    assert.equal(rBoot.res.deferredByRead, true);
    assert.equal(rBoot.queries.length, 0);
});
