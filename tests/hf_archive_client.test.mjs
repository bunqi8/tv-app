import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.TVPartitionPlan = require('../public/features/tv_bar_cache/partition_plan.js');
const HFA = require('../public/features/tv_bar_cache/hf_archive_client.js');

test('TVHfArchiveClient maps slugs/repos cleanly and excludes active periods', () => {
    const now = Date.UTC(2026, 11, 25, 4, 0, 0);
    assert.equal(HFA.sanitizeServerSlug('MT5@FIVEPERCENTONLINE-REAL'), 'fivepercentonline-real');
    assert.equal(HFA.sanitizeSymbolSlug('NSE:NIFTY50-INDEX'), 'NSE-NIFTY50-INDEX');
    assert.equal(HFA.repoForBroker('MT5@DERIV-DEMO'), 'bnq-ii/tv-archive-mt5');
    assert.equal(HFA.repoForBroker('FYERS'), 'bnq-ii/tv-archive-fyers');

    assert.equal(HFA.isArchivedPartEligible('1', '2025', now), true);
    assert.equal(HFA.isArchivedPartEligible('1', '2026', now), false);
    assert.equal(HFA.isArchivedPartEligible('5S', '2026-11', now), true);
    assert.equal(HFA.isArchivedPartEligible('5S', '2026-12', now), false);
    assert.equal(HFA.isArchivedPartEligible('D', 'all', now), true);
    assert.equal(HFA.isArchivedPartEligible('5', '2025', now), false);
    assert.equal(HFA.isArchivedPartEligible('1T', '2026-12-20', now), false);

    const src = fs.readFileSync(new URL('../public/features/tv_bar_cache/hf_archive_client.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(src), false, 'hf_archive_client must never write localStorage');
});

test('TVHfArchiveClient rejects SHA mismatch and builds offline fallback manifests cleanly', async () => {
    HFA.clearCache();
    const prevFetch = globalThis.fetch;
    const prevStore = globalThis.TVPartitionStore;
    const sampleBytes = new Uint8Array([80, 65, 82, 49, 1, 2, 3]);
    globalThis.TVPartitionStore = { sha256Hex: async () => 'deadbeef' };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/manifests/')) {
            return {
                ok: true, status: 200,
                json: async () => ({
                    inception_ms: Date.UTC(2013, 10, 15),
                    timeframes: {
                        '1m': {
                            '2025': { part_id: '2025', file: 'data/fivepercentonline-real/BTCUSD/1m/2025.parquet', sha256: 'abc123', bytes: 7, bars: 519000, min_ms: Date.UTC(2025, 0, 1), max_ms: Date.UTC(2025, 11, 31), sealed: true },
                        },
                    },
                }),
            };
        }
        return { ok: true, status: 200, arrayBuffer: async () => sampleBytes.buffer };
    };
    try {
        const bad = await HFA.tryFetchSealedPartition('MT5@FIVEPERCENTONLINE-REAL', 'BTCUSD', '1', '2025');
        assert.equal(bad.ok, false);
        assert.equal(bad.reason, 'sha_mismatch');

        globalThis.TVPartitionStore = { sha256Hex: async () => 'abc123' };
        const good = await HFA.tryFetchSealedPartition('MT5@FIVEPERCENTONLINE-REAL', 'BTCUSD', '1', '2025');
        assert.equal(good.ok, true);
        assert.equal(good.source, 'hf_archive');
        assert.equal(good.state, 'sealed');

        const man = await HFA.buildFallbackManifest('MT5@FIVEPERCENTONLINE-REAL', 'BTCUSD', '1');
        assert.equal(man.success, true);
        assert.equal(man.inception_year, 2013);
        assert.equal(man.partitions[0].part_id, '2025');
    } finally {
        globalThis.fetch = prevFetch;
        globalThis.TVPartitionStore = prevStore;
    }
});

test('TVCacheHfControls formats dry-run & skips localStorage; skipHf bypasses HF cleanly', async () => {
    const HFC = require('../public/features/cache_manager/hf_controls.js');
    const PS = require('../public/features/tv_bar_cache/partition_sync.js');
    const hfcSrc = fs.readFileSync(new URL('../public/features/cache_manager/hf_controls.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(hfcSrc), false, 'hf_controls must never write localStorage');
    assert.match(HFC.renderSkipHfToggleHtml(true), /checked/);
    assert.match(HFC.formatDryRunSummary({ uploaded: 0, skipped: 2, skipped_reasons: { partial_range: 1, hcc_unverified: 1 } }), /partial_range: 1/);
    assert.match(HFC.formatDryRunSummary({ uploaded: 3, total_mb: 12.4 }), /Confirm Push/);

    const prevHfa = globalThis.TVHfArchiveClient;
    const prevStore = globalThis.TVPartitionStore;
    const prevFetch = globalThis.fetch;
    let hfCalls = 0;
    let mt5Calls = 0;
    globalThis.TVHfArchiveClient = {
        isArchivedPartEligible: () => true,
        tryFetchSealedPartition: async () => { hfCalls++; return { ok: false, reason: 'unexpected' }; },
        buildFallbackManifest: async () => { hfCalls++; return null; },
    };
    globalThis.TVPartitionStore = {
        getManifest: async () => ({ partitions: {} }),
        updateManifestMeta: async () => {},
        writeRawChunk: async () => ({ ok: true, bars: 10, bytes: 128, storage: 'opfs' }),
    };
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/manifest')) {
            mt5Calls++;
            return { ok: true, status: 200, json: async () => ({ success: true, policy: 'yearly', partitions: [{ part_id: '2025', from_ts: 1735689600, to_ts: 1767225600, state: 'sealed' }] }) };
        }
        if (u.includes('/chunk')) {
            mt5Calls++;
            return {
                ok: true, status: 200,
                headers: { get: (k) => (k === 'Content-Type' ? 'application/octet-stream' : (k === 'X-Bar-Count' ? '10' : '')) },
                arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
            };
        }
        return { ok: false, status: 404 };
    };
    try {
        const out = await PS.syncSeriesPartitions({ base: 'https://example.invalid', brokerNs: 'MT5@SRV', headers: {} }, 'BTCUSD', '1', 1735689600, 1767225600, { skipHf: true });
        assert.equal(out.handled, true);
        assert.equal(hfCalls, 0, 'skipHf:true must never touch HF');
        assert.equal(mt5Calls, 2, 'skipHf:true must fetch manifest + chunk from MT5');
    } finally {
        globalThis.TVHfArchiveClient = prevHfa;
        globalThis.TVPartitionStore = prevStore;
        globalThis.fetch = prevFetch;
    }
});
