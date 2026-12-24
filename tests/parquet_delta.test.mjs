import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PD = require('../public/features/tv_bar_cache/parquet_delta.js');

test('parquet_delta packs, unpacks, and merges bars keeping delta winner sorted ascending', () => {
    const base = [
        { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
        { time: 3000, open: 3, high: 4, low: 2.5, close: 3.5, volume: 30 },
    ];
    const inc = [
        { time: 2000, open: 2, high: 3, low: 1.5, close: 2.5, volume: 20 },
        { time: 3000, open: 3.1, high: 4.1, low: 2.6, close: 3.9, volume: 35 },
    ];
    const packed = PD.packBars(inc);
    assert.equal(packed.byteLength, 2 * 48);
    const unpacked = PD.unpackBars(packed);
    assert.equal(unpacked.length, 2);
    const merged = PD.mergeSorted(base, unpacked);
    assert.equal(merged.length, 3);
    assert.deepEqual(merged.map((b) => b.time), [1000, 2000, 3000]);
    assert.equal(merged[2].close, 3.9);
});

test('saveIntoDelta writes tiny sidecar without touching base blob or baseUpdatedAt and merges on read', async () => {
    const store = { meta: new Map(), blobs: new Map() };
    const key = 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::1';
    const baseUpdatedAt = 1798000000000;
    const baseMeta = {
        key, broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: '1', tier: 'intraday',
        barCount: 7144783, codec: 'parquet_zstd', compressedBytes: 90815196,
        earliestMs: 1086931080000, latestMs: 1798076700000,
        ranges: [{ start: 1009631944, end: 1798031935, isEnd: true }, { start: 1798062540, end: 1798076751, isEnd: false }],
        updatedAt: baseUpdatedAt,
    };
    store.meta.set(key, baseMeta);
    store.blobs.set(key, { key, codec: 'parquet_zstd', payload: new Uint8Array([80, 65, 82, 49]), updatedAt: baseUpdatedAt });
    const deps = {
        schemaVer: 2, metaStore: 'meta', blobStore: 'blobs',
        mergeCoverageRanges: (rs, nr) => [...rs, ...(nr ? [nr] : [])].sort((a, b) => a.start - b.start).reduce((acc, r) => {
            const p = acc[acc.length - 1];
            if (p && r.start <= p.end) { p.end = Math.max(p.end, r.end); p.isEnd = p.isEnd || r.isEnd; }
            else acc.push({ ...r });
            return acc;
        }, []),
        subtractCoveredFromSpans: (s) => s,
        idbGet: async (s, k) => store[s].get(k) || null,
        idbPutMany: async (writes) => { for (const w of writes) store[w.store].set(w.key, w.val); return true; },
        setMemMeta: (m) => store.meta.set(m.key, m),
        getClearEpoch: () => 1,
    };
    const gapBars = Array.from({ length: 511 }, (_, i) => ({
        time: (1798031940 + i * 60) * 1000, open: 3200, high: 3201, low: 3199, close: 3200.5, volume: 10,
    }));
    const res = await PD.saveIntoDelta(deps, baseMeta, gapBars, { start: 1798031935, end: 1798062540, isEnd: false }, { verifiedHttp200: true }, key, 1798132000000, 1);
    assert.equal(res.confirmedDb, true);
    assert.equal(res.deltaMerged, true);
    assert.equal(res.deltaBars, 511);
    assert.equal(res.ranges.length, 1, 'interior gap must collapse into 1 contiguous covered range');
    const savedMeta = store.meta.get(key);
    assert.equal(savedMeta.baseUpdatedAt, baseUpdatedAt, 'must preserve baseUpdatedAt so VFS handle stays warm');
    assert.equal(savedMeta.barCount, 7144783, 'must keep honest base barCount separately from deltaBars');
    assert.equal(store.blobs.get(key).payload.byteLength, 4, 'base Parquet blob must NEVER be rewritten');
    assert.equal(store.blobs.get(`${key}#delta`).barCount, 511);

    const readMerged = await PD.mergeIntoRead(deps.idbGet, 'blobs', key, savedMeta, [{ time: 1798031940000, open: 1, high: 1, low: 1, close: 1, volume: 1 }], 1798031900000, 1798032100000, (arr, lo, hi) => arr.filter((b) => b.time >= lo && b.time <= hi));
    assert.equal(readMerged.length, 3);
    assert.equal(readMerged[0].close, 3200.5, 'delta must win on timestamp collision');

    // Verify typed Float64Array binary search returns exact window without unpacking full delta
    const typed = await PD.loadDeltaTyped(deps.idbGet, 'blobs', key, savedMeta.deltaUpdatedAt);
    assert.ok(typed instanceof Float64Array);
    assert.equal(typed.length, 511 * 6);
    const sliced = PD.sliceTypedBars(typed, 1798031940000, 1798032060000);
    assert.deepEqual(sliced.map((b) => b.time), [1798031940000, 1798032000000, 1798032060000]);
});

test('tv_bar_cache saveRawParquet clears stale #delta and mt5_wrap logs single audit entry with preOverlapSec', async () => {
    const fs = await import('node:fs');
    const vm = await import('node:vm');
    const tbcSrc = fs.readFileSync('public/features/tv_bar_cache.js', 'utf8');
    assert.ok(tbcSrc.includes("op: 'delete', key: `${key}#delta`") && tbcSrc.includes('deltaBars: 0, deltaBytes: 0, deltaUpdatedAt: 0'));
    assert.ok(tbcSrc.includes('Number.isFinite(entry.preOverlapSec)'));

    const wrapSrc = fs.readFileSync('public/features/tv_bar_cache/mt5_wrap.js', 'utf8');
    const calls = [];
    const sb = { window: null, console, setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {}, Date };
    sb.window = sb; sb.globalThis = sb;
    vm.runInNewContext(wrapSrc, sb);
    const bc = {
        getMeta: async () => ({ ranges: [{ start: 100, end: 200 }] }),
        calcSpanOverlapSec: () => 100,
        saveBars: async () => ({ confirmedDb: false, refusedOom: true, reason: 'Out of Memory Error' }),
        recordCallAttempt: async (_b, _s, _r, entry) => { calls.push(entry); },
    };
    const meta = { hasEnvelope: true, status: 'ok', transport: 'ws', sourceMethod: 'copy_rates_range', truncated: false, complete: true };
    const bars = [{ time: 150000, open: 1, high: 2, low: 1, close: 1.5, volume: 10 }];
    const sv = await sb.TVMt5BarCache.persistFetchOutcome(bc, 'MT5@TEST', 'XAUUSD', '1', 100, 300, 500, bars, meta);
    assert.equal(sv.confirmedDb, false);
    assert.equal(calls.length, 1, 'must emit ONE final audit entry, never ok:true + save_failed pair');
    assert.equal(calls[0].outcome, 'save_failed');
    assert.equal(calls[0].preOverlapSec, 100);
    assert.match(calls[0].error, /Out of Memory/);
});
