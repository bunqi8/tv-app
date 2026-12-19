import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pm = require('../public/features/tv_bar_cache/parquet_merge.js');

test('isIncomingSuperset accurately detects superset vs narrower or disjoint spans', () => {
    assert.equal(pm.isIncomingSuperset(null, { earliestMs: 100, latestMs: 200 }), true);
    assert.equal(pm.isIncomingSuperset({ barCount: 0, earliestMs: 100, latestMs: 200 }, { earliestMs: 150, latestMs: 160 }), true);
    assert.equal(pm.isIncomingSuperset({ barCount: 500, earliestMs: 100, latestMs: 500 }, { earliestMs: 100, latestMs: 600 }), true);
    assert.equal(pm.isIncomingSuperset({ barCount: 500, earliestMs: 100, latestMs: 500 }, { earliestMs: 200, latestMs: 600 }), false);
    assert.equal(pm.isIncomingSuperset({ barCount: 500, earliestMs: 100, latestMs: 500 }, { earliestMs: 100, latestMs: 400 }), false);
});

test('mergeParquetBlobs fast-paths superset without invoking DuckDB', async () => {
    const out = await pm.mergeParquetBlobs(
        { codec: 'parquet_zstd_7', payload: new Uint8Array([1, 2]) },
        { barCount: 100, earliestMs: 1000, latestMs: 5000 },
        new Uint8Array([3, 4, 5]),
        { codec: 'parquet_zstd_7', barCount: 200, earliestMs: 500, latestMs: 6000 }
    );
    assert.equal(out.refused, false);
    assert.equal(out.merged, false);
    assert.equal(out.barCount, 200);
    assert.equal(out.payload.byteLength, 3);
});

test('mergeParquetBlobs refuses destructive overwrite when DuckDB unavailable and existing is wider', async () => {
    const origDb = globalThis.db;
    const origWait = globalThis._tvWaitForDuckDB;
    try {
        globalThis.db = null;
        globalThis._tvWaitForDuckDB = async () => null;
        const out = await pm.mergeParquetBlobs(
            { codec: 'parquet_zstd_7', payload: new Uint8Array([1, 2]) },
            { barCount: 1000, earliestMs: 1000, latestMs: 9000 },
            new Uint8Array([3, 4]),
            { codec: 'parquet_zstd_7', barCount: 200, earliestMs: 5000, latestMs: 9500 }
        );
        assert.equal(out.refused, true);
        assert.ok(out.reason.includes('DuckDB unavailable'));
    } finally {
        globalThis.db = origDb;
        globalThis._tvWaitForDuckDB = origWait;
    }
});

test('mergeParquetBlobs executes zero-JS DuckDB UNION deduplication and returns merged stats', async () => {
    const origDb = globalThis.db;
    const queries = [];
    const dropped = [];
    try {
        globalThis.db = {
            registerFileBuffer: async () => {},
            copyFileToBuffer: async () => new Uint8Array([80, 65, 82, 49, 9, 8, 7]),
            dropFile: async (name) => { dropped.push(name); },
            connect: async () => ({
                query: async (sql) => {
                    queries.push(sql);
                    if (sql.includes('COUNT(*)')) {
                        return { toArray: () => [{ cnt: 1250, min_t: 1000, max_t: 9500 }] };
                    }
                    return {};
                },
                close: async () => {}
            })
        };
        const out = await pm.mergeParquetBlobs(
            { codec: 'parquet_zstd_7', payload: new Uint8Array([1, 2]) },
            { barCount: 1000, earliestMs: 1000, latestMs: 8000 },
            new Uint8Array([3, 4]),
            { codec: 'parquet_zstd_7', barCount: 400, earliestMs: 5000, latestMs: 9500 }
        );
        assert.equal(out.refused, false);
        assert.equal(out.merged, true);
        assert.equal(out.barCount, 1250);
        assert.equal(out.earliestMs, 1000);
        assert.equal(out.latestMs, 9500);
        assert.ok(queries[0].includes('PARTITION BY time ORDER BY _pri DESC'));
        assert.ok(queries[0].includes('COMPRESSION ZSTD, COMPRESSION_LEVEL 7'));
        assert.equal(dropped.length, 3, 'must clean up all 3 virtual DuckDB files');
    } finally {
        globalThis.db = origDb;
    }
});
