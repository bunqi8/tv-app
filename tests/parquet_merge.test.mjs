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

test('isLargeParquet identifies large Parquet caches and skips seconds tier', () => {
    assert.equal(pm.isLargeParquet({ codec: 'parquet_zstd_7', payload: new Uint8Array([1]) }, { tier: 'intraday', compressedBytes: 77 * 1024 * 1024, barCount: 4720476 }), true);
    assert.equal(pm.isLargeParquet({ codec: 'parquet_zstd_7', payload: new Uint8Array([1]) }, { tier: 'intraday', compressedBytes: 400 * 1024, barCount: 150000 }), true);
    assert.equal(pm.isLargeParquet({ codec: 'parquet_zstd_7', payload: new Uint8Array([1]) }, { tier: 'seconds', compressedBytes: 5 * 1024 * 1024, barCount: 200000 }), false);
    assert.equal(pm.isLargeParquet({ codec: 'parquet_zstd_7', payload: new Uint8Array([1]) }, { tier: 'daily', compressedBytes: 170 * 1024, barCount: 5676 }), false);
});

test('mergeBarsIntoParquetBlob encodes only incoming delta and refuses overwrite when DuckDB unavailable', async () => {
    const origDb = globalThis.db;
    const origWait = globalThis._tvWaitForDuckDB;
    const textFiles = [];
    try {
        globalThis.db = null;
        globalThis._tvWaitForDuckDB = async () => null;
        const refused = await pm.mergeBarsIntoParquetBlob(
            { codec: 'parquet_zstd_7', payload: new Uint8Array([1, 2]) },
            { barCount: 4720476, earliestMs: 1324648238000, latestMs: 1797689000000 },
            [{ time: 1797689100000, open: 1, high: 2, low: 1, close: 2, volume: 5 }]
        );
        assert.equal(refused.refused, true);

        // With DuckDB: unsorted incoming delta is sorted and merged without decoding existing blob
        globalThis.db = {
            registerFileText: async (name, body) => { textFiles.push({ name, body }); },
            registerFileBuffer: async () => {},
            copyFileToBuffer: async () => new Uint8Array([80, 65, 82, 49, 1, 2, 3]),
            dropFile: async () => {},
            connect: async () => ({
                query: async (sql) => sql.includes('COUNT(*)') ? { toArray: () => [{ cnt: 4720478, min_t: 1324648238000, max_t: 1797689200000 }] } : {},
                close: async () => {}
            })
        };
        const out = await pm.mergeBarsIntoParquetBlob(
            { codec: 'parquet_zstd_7', payload: new Uint8Array([1, 2]) },
            { barCount: 4720476, earliestMs: 1324648238000, latestMs: 1797689000000 },
            [
                { time: 1797689200000, open: 2, high: 3, low: 2, close: 3, volume: 7 },
                { time: 1797689100000, open: 1, high: 2, low: 1, close: 2, volume: 5 }
            ]
        );
        assert.equal(out.refused, false);
        assert.equal(out.merged, true);
        assert.equal(out.barCount, 4720478);
        assert.equal(textFiles.length, 1);
        assert.equal(textFiles[0].body.split('\n').length, 3, 'CSV must contain ONLY header + 2 delta bars, never 4.7M existing bars');
        assert.ok(textFiles[0].body.indexOf('1797689100000') < textFiles[0].body.indexOf('1797689200000'), 'delta must be sorted ascending');
    } finally {
        globalThis.db = origDb;
        globalThis._tvWaitForDuckDB = origWait;
    }
});

test('tv_bar_cache decodeBars routes any parquet* codec or PAR1 header to DuckDB and guards unpackColumnar alignment', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(path.resolve('public/features/tv_bar_cache.js'), 'utf8');
    assert.ok(!src.includes("blobRec.codec === 'parquet_zstd_7'"), 'must NOT hardcode parquet_zstd_7 only');
    assert.ok(src.includes("startsWith('parquet')") && src.includes('u8[0] === 80 && u8[1] === 65 && u8[2] === 82 && u8[3] === 49'), 'must detect parquet* codec and PAR1 magic bytes');
    assert.ok(src.includes('(u8.byteLength % 48) !== 0'), 'unpackColumnar must guard against unaligned Float64Array RangeError');
    assert.ok(src.includes('DuckDBTerminated') && src.includes('_pqReg.clear()'), 'must drop cached VFS handles when DuckDB terminates');
    assert.ok(src.includes('covered: readFailed ? false : covered'), 'readFailed must never masquerade as verified empty coverage');

    const mw = fs.readFileSync(path.resolve('public/features/tv_bar_cache/mt5_wrap.js'), 'utf8');
    assert.ok(mw.includes('!cached.readFailed'), 'mt5_wrap must bypass verified-empty short-circuit when readFailed');
});
