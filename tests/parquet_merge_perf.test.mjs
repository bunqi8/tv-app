import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadMerge(opts = {}) {
    const src = fs.readFileSync(path.resolve('public/features/tv_bar_cache/parquet_merge.js'), 'utf8');
    const queries = [];
    let zstd7Calls = 0;
    const db = {
        registerFileBuffer: async () => {},
        registerFileText: async () => {},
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
    return { pm: sb.TVParquetMerge, queries, getZstd7Calls: () => zstd7Calls };
}

test('disjoint newer append uses pure UNION ALL (no QUALIFY ROW_NUMBER / ORDER BY) and caches zstd7 failure', async () => {
    const { pm, queries, getZstd7Calls } = loadMerge({ failZstd7: true });
    const oldBlob = { codec: 'parquet_zstd', payload: new Uint8Array([9]) };
    const oldMeta = { barCount: 1000, earliestMs: 1000, latestMs: 5000 };
    const r1 = await pm.mergeParquetBlobs(oldBlob, oldMeta, new Uint8Array([8]), { codec: 'parquet_zstd', barCount: 5, earliestMs: 5060, latestMs: 9000 });
    assert.equal(r1.merged, true);
    assert.equal(r1.codec, 'parquet_zstd');
    assert.equal(getZstd7Calls(), 1, 'should probe COMPRESSION_LEVEL 7 once');
    const copy1 = queries.find((q) => q.startsWith('COPY ('));
    assert.ok(copy1.includes('UNION ALL'), 'must use UNION ALL');
    assert.ok(!copy1.includes('QUALIFY ROW_NUMBER'), 'disjoint newer append must skip expensive ROW_NUMBER partition');
    assert.ok(!copy1.includes('ORDER BY time'), 'disjoint newer append must skip full-table sort');

    // Second merge must skip COMPRESSION_LEVEL 7 altogether
    await pm.mergeParquetBlobs(oldBlob, oldMeta, new Uint8Array([7]), { codec: 'parquet_zstd', barCount: 5, earliestMs: 5060, latestMs: 9000 });
    assert.equal(getZstd7Calls(), 1, 'must NOT retry failing COMPRESSION_LEVEL 7 after caching');
});

test('overlapping merge keeps QUALIFY ROW_NUMBER deduplication & ORDER BY time', async () => {
    const { pm, queries } = loadMerge();
    const oldBlob = { codec: 'parquet_zstd', payload: new Uint8Array([9]) };
    const oldMeta = { barCount: 1000, earliestMs: 1000, latestMs: 6000 };
    const r = await pm.mergeParquetBlobs(oldBlob, oldMeta, new Uint8Array([8]), { codec: 'parquet_zstd', barCount: 5, earliestMs: 5000, latestMs: 9000 });
    assert.equal(r.merged, true);
    const copySql = queries.find((q) => q.startsWith('COPY ('));
    assert.ok(copySql.includes('QUALIFY ROW_NUMBER()'), 'overlapping merge must deduplicate');
    assert.ok(copySql.includes('ORDER BY time'), 'overlapping merge must sort ascending');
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
