import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PP = require('../public/features/tv_bar_cache/partition_plan.js');

test('partition_plan enforces exact strict 3-TF policy: 1m=yearly, 1D=all, 5S=monthly_2m, all others rejected', () => {
    assert.equal(PP.policyForRes('1').mode, 'yearly');
    assert.equal(PP.policyForRes('1m').mode, 'yearly');
    assert.equal(PP.policyForRes('D').mode, 'single_forever');
    assert.equal(PP.policyForRes('1D').mode, 'single_forever');
    assert.equal(PP.policyForRes('5S').mode, 'monthly_2m');
    for (const bad of ['1S', '10S', '1T', '100T', '2', '5', '15', '60', '240', 'W', '1W', 'M', '1M']) {
        assert.equal(PP.normalizeBaseRes(bad), '', `should reject non-3-TF ${bad}`);
        assert.equal(PP.policyForRes(bad), null);
    }
});

test('listPartitionsForRange and splitBarsByPartition use strict half-open UTC boundaries', () => {
    const now = Date.parse('2026-12-24T17:00:00Z');
    assert.deepEqual(PP.listPartitionsForRange('1', Date.parse('2024-12-31T23:59:00Z'), Date.parse('2026-01-01T00:01:00Z'), now), ['2024', '2025', '2026']);
    assert.deepEqual(PP.listPartitionsForRange('D', Date.parse('2004-06-11T00:00:00Z'), now, now), ['all']);
    assert.deepEqual(PP.listPartitionsForRange('5S', Date.parse('2025-01-01T00:00:00Z'), now, now), ['2026-11', '2026-12']);
    assert.deepEqual(PP.listPartitionsForRange('1T', now - 2 * PP.DAY_MS, now, now), []);

    const bars = [
        { time: Date.parse('2025-12-31T23:59:00Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 },
        { time: Date.parse('2026-01-01T00:00:00Z'), open: 2, high: 2, low: 2, close: 2, volume: 1 },
    ];
    const m = PP.splitBarsByPartition('1', bars, now);
    assert.equal(m.get('2025').length, 1);
    assert.equal(m.get('2026').length, 1);

    // monthly_2m keeps strictly prev full month (2026-11) + active current month (2026-12); drops 3rd (2026-10)
    const secBars = [
        { time: Date.parse('2026-10-31T23:59:55Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 },
        { time: Date.parse('2026-11-01T00:00:00Z'), open: 2, high: 2, low: 2, close: 2, volume: 1 },
        { time: Date.parse('2026-12-24T16:59:55Z'), open: 3, high: 3, low: 3, close: 3, volume: 1 },
    ];
    const sm = PP.splitBarsByPartition('5S', secBars, now);
    assert.equal(sm.has('2026-10'), false);
    assert.equal(sm.get('2026-11').length, 1);
    assert.equal(sm.get('2026-12').length, 1);
});

test('isPartitionSealed seals only closed gapless yearly/monthly chunks', () => {
    const now = Date.parse('2026-12-24T17:00:00Z');
    assert.equal(PP.isPartitionSealed('1', '2025', now, 0, true), true);
    assert.equal(PP.isPartitionSealed('1', '2025', now, 1, true), false);
    assert.equal(PP.isPartitionSealed('1', '2026', now, 0, true), false);
    assert.equal(PP.isPartitionSealed('D', 'all', now, 0, true), false);
    assert.equal(PP.isPartitionSealed('5S', '2026-11', now, 0, true), true);
    assert.equal(PP.isPartitionSealed('5S', '2026-12', now, 0, true), false);
    assert.equal(PP.isPartitionSealed('1T', '2026-12-22', now, 0, true), false);
    assert.equal(PP.isPartitionSealed('1T', '2026-12-24', now, 0, true), false);
});

test('detectPriceScale requires exact lossless scale (never truncates decimals)', () => {
    assert.equal(PP.detectPriceScale([{ open: 3200.5, high: 3201.25, low: 3199, close: 3200.75 }]), 100);
    assert.equal(PP.detectPriceScale([{ open: 3200.123, high: 3201, low: 3200, close: 3200.5 }]), 1000);
    assert.equal(PP.detectPriceScale([{ open: 1.08421, high: 1.085, low: 1.084, close: 1.0845 }]), 100000);
});

test('partition_store, partition_sync, and wiring match contracts', () => {
    const ps = fs.readFileSync('public/features/tv_bar_cache/partition_store.js', 'utf8');
    const psy = fs.readFileSync('public/features/tv_bar_cache/partition_sync.js', 'utf8');
    const idx = fs.readFileSync('public/features/indicator_strategy/index.js', 'utf8');
    const php = fs.readFileSync('public/features/paper_history_prefetch.js', 'utf8');
    const rca = fs.readFileSync('public/features/indicator_strategy/range_cache_actions.js', 'utf8');
    assert.ok(ps.includes('OPFS_ROOT') && ps.includes('tv_bar_partitions_v1') && ps.includes('migrateLegacySeries'));
    assert.ok(psy.includes('/api/history/partitions/manifest') && psy.includes('/api/history/partitions/chunk') && psy.includes('X-Price-Scale'));
    assert.ok(idx.includes('partition_plan.js') && idx.includes('partition_store.js') && idx.includes('partition_sync.js'));
    assert.ok(php.includes('syncSeriesPartitions'));
    assert.ok(rca.includes('data-rcb-part-mig') && rca.includes('5s (30d)') && rca.includes('Ticks (30d)') && rca.includes('!r.hasV3'));
});

test('partition_sync handles pre-aborted AbortSignal cleanly and uses WebSocket RPC first for manifest', async () => {
    const PSY = require('../public/features/tv_bar_cache/partition_sync.js');
    globalThis.TVPartitionPlan = PP;
    globalThis.TVPartitionStore = { getManifest: async () => null };
    const ac = new AbortController();
    ac.abort();
    const ab = await PSY.syncSeriesPartitions({ base: 'https://example.invalid', headers: {}, brokerNs: 'MT5@TEST' }, 'XAUUSD', '1D', 0, 1000, { signal: ac.signal });
    assert.equal(ab.handled, true);
    assert.equal(ab.aborted, true);

    const prevMt5 = globalThis.MT5API;
    let wsCalled = false;
    globalThis.MT5API = {
        endpoints: [{ id: 'ep1' }],
        wsSockets: new Map([['ep1', { readyState: 1 }]]),
        wsRequest: async (_id, payload) => {
            wsCalled = payload.action === 'get_partition_manifest';
            return { success: true, policy: 'single_forever', partitions: [] };
        },
    };
    try {
        const res = await PSY.fetchManifestWsFirst({ base: 'https://example.invalid', endpointId: 'ep1', headers: {}, accountId: 'a1' }, 'XAUUSD', 'D', 0, 1000);
        assert.equal(wsCalled, true);
        assert.equal(res.transport, 'ws');
        assert.equal(res.ok, true);
    } finally {
        globalThis.MT5API = prevMt5;
    }
});

test('classifyPartitionResolution, sealed immutability, open OPFS gap fix, and year-wise UI contracts', () => {
    assert.equal(PP.classifyPartitionResolution('1', '2013', { bars: 48 }), '1D');
    assert.equal(PP.classifyPartitionResolution('1', '2014', { bars: 365 }), '1D');
    assert.equal(PP.classifyPartitionResolution('1', '2018', { bars: 7838 }), '1h');
    assert.equal(PP.classifyPartitionResolution('1', '2019', { bars: 24843 }), '15m');
    assert.equal(PP.classifyPartitionResolution('1', '2026', { bars: 507464 }), '1m');
    assert.equal(PP.classifyPartitionResolution('D', 'all', { bars: 5680 }), '1D');
    assert.equal(PP.classifyPartitionResolution('5S', '2026-11', { bars: 2000 }), '5S');

    const readRel = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    const storeSrc = readRel('public/features/tv_bar_cache/partition_store.js');
    assert.ok(storeSrc.includes('skippedSealed: true'), 'writeRawChunk must protect sealed partitions unless forceRefresh');
    assert.ok(storeSrc.includes("if (existingMeta.state === 'sealed' && Number(existingMeta.bars || 0) > 0 && !opts.forceRefresh) continue;"), 'saveBars must skip sealed closed years');

    const syncSrc = readRel('public/features/tv_bar_cache/partition_sync.js');
    assert.ok(syncSrc.includes("if (loc.state === 'sealed' && Number(loc.bars || 0) > 0) return false;"), 'syncSeriesPartitions must skip locally sealed years');
    assert.ok(syncSrc.includes('autoSeal'), 'syncSeriesPartitions must auto-seal completed years');
    assert.ok(syncSrc.includes('sync_part::') && syncSrc.includes('_inFlightChunks') && syncSrc.includes('BroadcastChannel'), 'partition_sync must coalesce same-tab, cross-tab via Web Locks, and broadcast updates');

    const hubSrc = readRel('public/features/tv_bar_cache/cache_hub.js');
    assert.ok(hubSrc.includes('verifiedSpans') && hubSrc.includes('p.bars || 0) >= 400000'), 'cache_hub must include verified open OPFS partitions to kill false active-year gaps');

    const detSrc = readRel('public/features/cache_manager/detail_view.js');
    const pvSrc = readRel('public/features/cache_manager/partitions_view.js');
    const ciSrc = readRel('public/features/cache_manager/chunk_inspector.js');
    assert.ok(detSrc.includes('TVCachePartitionsView') && pvSrc.includes('data-cm-part-inspect') && ciSrc.includes('data-cm-part-dl') && pvSrc.includes('cm-ptile-res') && pvSrc.includes('tv-cm-diff-full') && pvSrc.includes('tv-cm-batch-evict'), 'detail_view + partitions_view + chunk_inspector must expose Table/Grid/Matrix inspector, download action, resolution badges, compare-all, and safe HF-backed local eviction');
});
