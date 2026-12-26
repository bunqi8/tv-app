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
    let manifestHits = 0;
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/catalog.json') || u.includes('/catalog.json?')) {
            return { ok: true, status: 200, json: async () => ({ symbols: { 'fivepercentonline-real/BTCUSD': {} } }) };
        }
        if (u.includes('/manifests/')) {
            manifestHits++;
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
        // Unarchived server MUST return null from catalog.json check with ZERO manifest 404 requests!
        const missing = await HFA.fetchSymbolManifest('MT5@DERIV-DEMO', 'BTCUSD');
        assert.equal(missing, null);
        assert.equal(manifestHits, 0, 'unarchived deriv-demo must never trigger manifest 404');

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
    assert.match(HFC.formatDryRunSummary({ uploaded: 3, total_mb: 12.4 }), /Click Confirm to upload/);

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

test('HF links, year-by-year verification, and dynamic ghost-symbol pruning work cleanly', async () => {
    const links = HFA.getTickerHfLinks('MT5@FIVEPERCENTONLINE-REAL', 'BTCUSD');
    assert.equal(links.repoUrl, 'https://huggingface.co/datasets/bnq-ii/tv-archive-mt5');
    assert.equal(links.manifestUrl, 'https://huggingface.co/datasets/bnq-ii/tv-archive-mt5/blob/main/manifests/fivepercentonline-real/BTCUSD.json');
    assert.equal(links.dataDirUrl, 'https://huggingface.co/datasets/bnq-ii/tv-archive-mt5/tree/main/data/fivepercentonline-real/BTCUSD');

    const cmp = HFA.compareSeriesWithHf(
        {
            res: '1',
            partitions: {
                '2023': { state: 'sealed', bars: 500000, sha256: 'aaa' },
                '2024': { state: 'sealed', bars: 500000, min_ms: 100, max_ms: 200, sha256: 'bbb' },
                '2025': { state: 'sealed', bars: 500000, sha256: 'ccc' },
                '2026': { state: 'open', bars: 10000, sha256: 'ddd' },
            },
        },
        {
            timeframes: {
                '1m': {
                    '2022': { sealed: true, sha256: 'old' },
                    '2023': { sealed: true, sha256: 'aaa' },
                    '2024': { sealed: true, bars: 500000, min_ms: 100, max_ms: 200, sha256: 'RECOMPRESSED' },
                },
                '1D': { all: { sealed: true } },
            },
        },
    );
    assert.equal(cmp.byPartId['2022'].status, 'hf_only');
    assert.equal(cmp.byPartId['2023'].status, 'hf_match');
    assert.equal(cmp.byPartId['2024'].status, 'hf_match');
    assert.equal(cmp.byPartId['2024'].bytesDiffer, true);
    assert.equal(cmp.byPartId['2025'].status, 'local_only');
    assert.equal(cmp.byPartId['2026'].status, 'live');
    assert.match(cmp.summaryText, /3 yrs 1m \+ 1D/);

    // Verify dynamic ghost pruning removes 0-bar SYMBOL_NOT_FOUND entries without touching real series
    const HFC = require('../public/features/cache_manager/hf_controls.js');
    const prevPhp = globalThis.TVPaperHistoryPrefetch;
    const prevHub = globalThis.TVCacheHub;
    const prevFetch = globalThis.fetch;
    const deleted = [];
    globalThis.TVPaperHistoryPrefetch = { resolveMt5BridgeTargetForBroker: () => ({ base: 'https://example.invalid', headers: {}, accountId: '1' }) };
    globalThis.TVCacheHub = { deleteSeries: async (b, s, r) => { deleted.push(`${b}:${s}::${r}`); } };
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: false, exists: false, error_code: 'SYMBOL_NOT_FOUND' }) });
    try {
        const rem = await HFC.pruneUnavailableGhostSeries([
            { key: 'MT5@METAQUOTES-DEMO:BTCUSD::1', broker: 'MT5@METAQUOTES-DEMO', friendlyBroker: 'Metaquotes Demo', symbol: 'BTCUSD', res: '1', totalBars: 0, hasV3: false, ranges: [] },
            { key: 'MT5@FIVEPERCENTONLINE-REAL:BTCUSD::1', broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1', totalBars: 2500000, hasV3: true, ranges: [{ start: 1, end: 2 }] },
        ]);
        assert.deepEqual(rem, ['BTCUSD (Metaquotes Demo)']);
        assert.deepEqual(deleted, ['MT5@METAQUOTES-DEMO:BTCUSD::1']);
    } finally {
        globalThis.TVPaperHistoryPrefetch = prevPhp;
        globalThis.TVCacheHub = prevHub;
        globalThis.fetch = prevFetch;
    }

    // Verify mt5_wrap never logs failedSpans on SYMBOL_NOT_FOUND
    require('../public/features/tv_bar_cache/mt5_wrap.js');
    const MW = globalThis.TVMt5BarCache;
    assert.equal(MW.isSymbolNotFoundMeta({ errorCode: 'SYMBOL_NOT_FOUND', error: '' }), true);
    assert.equal(MW.isSymbolNotFoundMeta("Symbol 'BTCUSD' not found on MetaQuotes-Demo"), true);
    let recCalls = 0, delCalls = 0;
    const out = await MW.persistFetchOutcome(
        { saveBars: async () => ({ confirmedDb: true }), getMeta: async () => ({ barCount: 0, ranges: [] }), deleteSeries: async () => { delCalls++; }, recordCallAttempt: async () => { recCalls++; } },
        'MT5@METAQUOTES-DEMO', 'BTCUSD', '1', 100, 200, 500, [],
        { hasEnvelope: true, status: 'error', errorCode: 'SYMBOL_NOT_FOUND', error: "Symbol 'BTCUSD' not found on MetaQuotes-Demo" },
    );
    assert.equal(out.unavailable, true);
    assert.equal(recCalls, 0);
    assert.equal(delCalls, 1);
    assert.equal(MW.isUnavailable('MT5@METAQUOTES-DEMO', 'BTCUSD'), true);

    // Virtual 5s view & 5s backfill controls render cleanly without localStorage
    const v5 = HFC.makeVirtual5sSeries({ broker: 'MT5@FIVEPERCENTONLINE-REAL', friendlyBroker: '5%ers Real', symbol: 'BTCUSD' });
    assert.equal(v5.key, 'MT5@FIVEPERCENTONLINE-REAL:BTCUSD::5S');
    assert.equal(v5.policy, 'monthly_2m');
    assert.equal(v5.virtual, true);
    assert.match(HFC.render5sBackfillRowHtml('2026-06', { watermark_ym: '2026-07', todo_months: ['2026-08', '2026-09'] }), /tv-cm-5s-run/);
    const cardHtml = HFC.renderHfLinksCardHtml(v5, { hasManifest: true, onHfCount: 0, summaryText: 'Not on HF yet' }, links, false, { uploaded: 2 });
    assert.match(cardHtml, /tv-cm-hf-push-one/);
    assert.match(cardHtml, /Confirm \(2\)/);
});

test('computeFullSyncPlan and partition_sync skip HF-archived ranges & handle ARCHIVED_ON_HF cleanly', async () => {
    const HFC = require('../public/features/cache_manager/hf_controls.js');
    const PS = require('../public/features/tv_bar_cache/partition_sync.js');
    const nowSec = Math.floor(Date.UTC(2026, 11, 25, 4, 0, 0) / 1000);
    const hfMan = {
        inception_ms: Date.UTC(2023, 0, 1),
        timeframes: {
            '1m': { '2023': { sealed: true }, '2024': { sealed: true }, '2025': { sealed: true } },
            '1D': { all: { sealed: true } },
        },
    };
    const allLocal = {
        '2023': { state: 'sealed', bars: 350000 },
        '2024': { state: 'sealed', bars: 350000 },
        '2025': { state: 'sealed', bars: 350000 },
    };
    const freshDaily = { totalBars: 900, spanEndSec: nowSec - 3600 };

    // 1) All 2023..2025 local+HF sealed + fresh daily -> skip 1D fetch & start 1m at 2026-01-01!
    const p1 = HFC.computeFullSyncPlan({ hfMan, local1mParts: allLocal, dailySib: freshDaily, fallbackStartSec: 0, nowSec, skipHf: false });
    assert.equal(p1.skipDailyFetch, true);
    assert.equal(p1.hfSkippedYears, 3);
    assert.equal(p1.start1mSec, Math.floor(Date.UTC(2026, 0, 1) / 1000));

    // 2) Missing 2024 locally -> start at 2024-01-01 (so partition_sync pulls 2024 from HF CDN, not MT5!)
    const p2 = HFC.computeFullSyncPlan({ hfMan, local1mParts: { '2023': allLocal['2023'], '2025': allLocal['2025'] }, dailySib: freshDaily, fallbackStartSec: 0, nowSec, skipHf: false });
    assert.equal(p2.hfSkippedYears, 1);
    assert.equal(p2.start1mSec, Math.floor(Date.UTC(2024, 0, 1) / 1000));

    // 3) skipHf:true -> never skip 1D or past years
    const p3 = HFC.computeFullSyncPlan({ hfMan, local1mParts: allLocal, dailySib: freshDaily, fallbackStartSec: 0, nowSec, skipHf: true });
    assert.equal(p3.skipDailyFetch, false);
    assert.equal(p3.hfSkippedYears, 0);

    // 4) partition_sync advances effFromSec past local+HF prefix & recovers from ARCHIVED_ON_HF via HF CDN
    const prevHfa = globalThis.TVHfArchiveClient;
    const prevStore = globalThis.TVPartitionStore;
    const prevFetch = globalThis.fetch;
    let seenManifestFrom = -1;
    let seenChunkUrls = [];
    let hfRetryCalls = 0;
    const savedParts = [];
    globalThis.TVHfArchiveClient = {
        isArchivedPartEligible: () => true,
        fetchSymbolManifest: async () => hfMan,
        tryFetchSealedPartition: async (_b, _s, _r, pid) => {
            hfRetryCalls++;
            // Simulate first attempt failing transiently so VPS chunk returns ARCHIVED_ON_HF, second attempt succeeds!
            if (hfRetryCalls === 1) return { ok: false, reason: 'transient' };
            return { ok: true, u8: new Uint8Array([80, 65, 82, 49]), sha256: 'abc', bars: 123, priceScale: 100, codec: 'parquet_zstd', state: 'sealed', minMs: 1, maxMs: 2 };
        },
        buildFallbackManifest: async () => null,
    };
    globalThis.TVPartitionStore = {
        getManifest: async () => ({ partitions: { '2023': allLocal['2023'], '2024': allLocal['2024'], '2025': allLocal['2025'] } }),
        updateManifestMeta: async () => {},
        writeRawChunk: async (_b, _s, _r, pid, _u8, meta) => { savedParts.push({ pid, source: meta.source, bars: meta.bars }); return { ok: true, bars: meta.bars, bytes: 4, storage: 'opfs' }; },
    };
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/manifest')) {
            const m = u.match(/from_ts=(\d+)/);
            seenManifestFrom = m ? Number(m[1]) : 0;
            return { ok: true, status: 200, json: async () => ({ success: true, policy: 'yearly', partitions: [{ part_id: '2025', from_ts: 1735689600, to_ts: 1767225600, state: 'sealed' }] }) };
        }
        if (u.includes('/chunk')) {
            seenChunkUrls.push(u);
            return {
                ok: true, status: 200,
                headers: { get: (k) => (k === 'Content-Type' ? 'application/json' : (k === 'X-Archived-On-Hf' ? '1' : '')) },
                json: async () => ({ success: true, already_on_hf: true, error_code: 'ARCHIVED_ON_HF', part_id: '2025', bars: 350000 }),
            };
        }
        return { ok: false, status: 404 };
    };
    try {
        // Test range advance skips 2023..2025 completely when local+HF sealed
        const outAdv = await PS.syncSeriesPartitions(
            { base: 'https://example.invalid', brokerNs: 'MT5@SRV', headers: {} },
            'XAUUSD', '1', Math.floor(Date.UTC(2023, 0, 1) / 1000), nowSec, { skipHf: false },
        );
        assert.equal(outAdv.handled, true);
        assert.equal(seenManifestFrom, Math.floor(Date.UTC(2026, 0, 1) / 1000));

        // Test ARCHIVED_ON_HF fallback pulls from HF CDN instead of recording empty 0 bars
        globalThis.TVPartitionStore.getManifest = async () => ({ partitions: {} });
        const outArc = await PS.syncSeriesPartitions(
            { base: 'https://example.invalid', brokerNs: 'MT5@SRV', headers: {} },
            'XAUUSD', '1', Math.floor(Date.UTC(2025, 0, 1) / 1000), Math.floor(Date.UTC(2025, 11, 31) / 1000), { skipHf: false, onlyPartId: '2025' },
        );
        assert.equal(outArc.handled, true);
        assert.equal(outArc.failedCount, 0);
        assert.equal(outArc.barsCount, 123);
        assert.equal(hfRetryCalls, 2);
        assert.deepEqual(savedParts, [{ pid: '2025', source: 'hf_archive', bars: 123 }]);
        assert.equal(seenChunkUrls[0].includes('force_refresh=1'), false);

        // Test skipHf:true sends force_refresh=1 so VPS bypasses ARCHIVED_ON_HF guard
        seenChunkUrls = [];
        await PS.syncSeriesPartitions(
            { base: 'https://example.invalid', brokerNs: 'MT5@SRV', headers: {} },
            'XAUUSD', '1', Math.floor(Date.UTC(2025, 0, 1) / 1000), Math.floor(Date.UTC(2025, 11, 31) / 1000), { skipHf: true, onlyPartId: '2025' },
        );
        assert.equal(seenChunkUrls[0].includes('force_refresh=1'), true);
    } finally {
        globalThis.TVHfArchiveClient = prevHfa;
        globalThis.TVPartitionStore = prevStore;
        globalThis.fetch = prevFetch;
    }
});

test('TVCacheChunkInspector renders 3-tier storage, local vs HF vs VPS chunk details & 5s steps', () => {
    const CI = require('../public/features/cache_manager/chunk_inspector.js');
    const src = fs.readFileSync(new URL('../public/features/cache_manager/chunk_inspector.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(src), false, 'chunk_inspector must never write localStorage');
    const fmtBytes = (b) => `${Math.round(Number(b || 0) / 1024)} KB`;
    const fmtBarsCompact = (n) => String(n || 0);
    const hfMan = {
        timeframes: {
            '1m': { '2024': { sealed: true, bytes: 3500 * 1024, bars: 354411, min_ms: Date.UTC(2024, 0, 2), max_ms: Date.UTC(2024, 11, 31), sha256: 'aaaa1111bbbb2222', codec: 'parquet_zstd', file: 'data/srv/XAUUSD/1m/2024.parquet' } },
            '1D': { all: { sealed: true, bytes: 100 * 1024, bars: 5000 } },
        },
    };
    const vpsStats = {
        success: true,
        free_disk_gb: 100.5,
        min_free_disk_gb: 25,
        hcc: { files: 2, bytes: 2048 * 1024, by_year: { '2024': 1024 * 1024, '2025': 1024 * 1024 } },
        tkc: { files: 1, bytes: 500 * 1024 * 1024, by_month: { '2026-10': 500 * 1024 * 1024 } },
        staged: { files: 0, bytes: 0, by_tf: { '1m': { by_part: {} }, '5S': { by_part: {} } } },
        checkpoints_5s: { '2026-09': { days_done: 14, bytes: 4096 } },
    };
    const tiers = CI.renderStorageStripHtml({ sel: { broker: 'MT5@SRV', res: '1', totalBytes: 4096 * 1024, totalBars: 354411, partitions: { '2024': {} } }, hfMan, vpsStats, vpsLoading: false, fmtBytes, fmtBarsCompact });
    assert.match(tiers, /Browser Cache/);
    assert.match(tiers, /Cloud Archive/);
    assert.match(tiers, /MT5 VPS Disk/);
    assert.match(tiers, /100\.5 GB free/);

    const insp = CI.renderChunkInspectorHtml({
        sel: { broker: 'MT5@SRV', res: '1' },
        pid: '2024',
        localPart: { state: 'sealed', bytes: 3500 * 1024, bars: 354411, min_ms: Date.UTC(2024, 0, 2), max_ms: Date.UTC(2024, 11, 31), sha256: 'aaaa1111bbbb2222', source: 'hf_archive' },
        hfEntry: hfMan.timeframes['1m']['2024'],
        hfCmpItem: { status: 'hf_match' },
        links: { repoUrl: 'https://huggingface.co/datasets/bnq-ii/tv-archive-mt5' },
        vpsStats, fmtBytes, fmtBarsCompact,
    });
    assert.match(insp, /Verified · Exact Match/);
    assert.match(insp, /2024\.hcc/);
    assert.match(insp, /Open Parquet ↗/);
    assert.match(insp, /Fix from MT5 \(Repair Queue\)/);
    assert.match(insp, /isolated C:\\MT5_Repair \(MT5 walks \[2023\.\.2024\.\.now\] backward\)/);

    const wf5 = CI.render5sWorkflowHtml({ defaultYm: '2026-06', dryInfo: { todo_months: ['2026-06', '2026-07'], watermark_ym: '2026-05', prev_ym_protected: '2026-11' }, vpsStats, skipHfHtml: '', hasKeys: true, fmtBytes });
    assert.match(wf5, /Sync Prev \+ Active \(2 mo\)/);
    assert.match(wf5, /Backfill 5s \(Start → Prev-2\)/);
    assert.match(wf5, /0 hot \.tkc deletes on live workers/);
    assert.match(wf5, /Resuming 2026-09 \(14d\)/);

    const invHtml = CI.renderVpsInventoryHtml({
        vpsStats: {
            ...vpsStats,
            _transport: 'ws',
            hcc: { files: 2, bytes: 2048 * 1024, items: [{ name: '2026.hcc', year: 2026, bytes: 1024 * 1024 }, { name: '2025.hcc', year: 2025, bytes: 1024 * 1024 }] },
            tkc: { files: 1, bytes: 2048, items: [{ name: '202610.tkc', ym: '2026-10', bytes: 2048 }] },
            hc_cache: { files: 1, bytes: 5120, items: [{ name: 'cache/M1.hc', bytes: 5120 }] },
            hcc_cleanup_guard: { eligible: true, watermark_year: 2025, protected_year: 2026, blocked_reason: '' },
            tkc_cleanup_guard: { eligible: false, watermark_ym: '', blocked_by_missing_ym: '2026-09', prev_ym_protected: '2026-11' },
        },
        filter: 'all',
        fmtBytes,
    });
    assert.match(invHtml, /2025\.hcc/);
    assert.match(invHtml, /202610\.tkc/);
    assert.match(invHtml, /cache\/M1\.hc/);
    assert.match(invHtml, /Queue Safe \.hcc/);
    assert.match(invHtml, /Clear \.hc/);
    assert.match(invHtml, /missing 2026-09/);
});

test('fetchVpsStorageStats prefers WebSocket RPC get_symbol_storage_stats before HTTP fallback', async () => {
    const HFC = require('../public/features/cache_manager/hf_controls.js');
    HFC.clearVpsStatsCache();
    const prevMt5 = globalThis.MT5API;
    const prevPhp = globalThis.TVPaperHistoryPrefetch;
    const prevFetch = globalThis.fetch;
    let wsCalled = 0;
    let httpCalled = 0;
    globalThis.TVPaperHistoryPrefetch = { resolveMt5BridgeTargetForBroker: () => ({ base: 'https://example.invalid', endpointId: 'ep1', accountId: 'acc1', headers: {} }) };
    globalThis.MT5API = {
        endpoints: [{ id: 'ep1', url: 'https://example.invalid', apiKey: 'k' }],
        wsSockets: new Map([['ep1', { readyState: 1 }]]),
        wsRequest: async (_eid, payload) => {
            wsCalled++;
            assert.equal(payload.action, 'get_symbol_storage_stats');
            assert.equal(payload.symbol, 'BTCUSD');
            return { success: true, hcc: { files: 1, bytes: 100, items: [] }, tkc: { files: 0, bytes: 0, items: [] }, hc_cache: { files: 0, bytes: 0, items: [] } };
        },
    };
    globalThis.fetch = async () => { httpCalled++; return { ok: false, status: 500 }; };
    try {
        const res = await HFC.fetchVpsStorageStats('MT5@FIVEPERCENTONLINE-REAL', 'BTCUSD', true);
        assert.equal(res._transport, 'ws');
        assert.equal(wsCalled, 1);
        assert.equal(httpCalled, 0);
    } finally {
        globalThis.MT5API = prevMt5;
        globalThis.TVPaperHistoryPrefetch = prevPhp;
        globalThis.fetch = prevFetch;
    }
});

test('MT5-only External 1D check & anomaly ledger never run or render for Fyers', async () => {
    const HFC = require('../public/features/cache_manager/hf_controls.js');
    const CI = require('../public/features/cache_manager/chunk_inspector.js');
    HFC.clearAnomaliesCache();
    const prevPhp = globalThis.TVPaperHistoryPrefetch;
    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.TVPaperHistoryPrefetch = { resolveMt5BridgeTargetForBroker: () => ({ base: 'https://example.invalid', accountId: 'acc1', headers: {} }) };
    globalThis.fetch = async (url) => {
        fetchCalls++;
        if (String(url).includes('/verify_daily_external')) {
            return {
                ok: true, status: 200,
                json: async () => ({
                    success: true, supported: true, provider: 'binance', provider_symbol: 'BTCUSDT',
                    checked_from: '2026-12-20', checked_to: '2026-12-24', mt5_days: 5, ext_days: 5,
                    missing_in_mt5: [], verified_through: '2026-12-24',
                    ledger: { ext_provider: 'binance', ext_verified_through: '2026-12-24', open_count: 0, accepted_count: 0, items: [] },
                }),
            };
        }
        return {
            ok: true, status: 200,
            json: async () => ({
                success: true, ext_provider: 'yahoo', ext_verified_through: '2024-04-30', open_count: 1, accepted_count: 1,
                items: [
                    { date: '2024-05-01', kind: 'ext_missing_day', status: 'open', m1_bars: 0, note: 'Missing on MT5' },
                    { date: '2024-03-07', kind: 'hl_incomplete', status: 'accepted', m1_bars: 1380, note: 'Accepted by user' },
                ],
            }),
        };
    };
    try {
        // Fyers MUST never call the network or render Ext 1D Check / Anomalies!
        assert.equal(await HFC.fetchAnomalies('FYERS', 'NSE:NIFTY50-INDEX', true), null);
        assert.equal((await HFC.verifyDailyExternal('FYERS', 'NSE:NIFTY50-INDEX')).ok, false);
        assert.equal(fetchCalls, 0);
        const fyersLinks = { repoUrl: 'https://huggingface.co/datasets/x', dataDirUrl: 'https://huggingface.co/datasets/x', manifestUrl: 'https://huggingface.co/datasets/x' };
        assert.equal(HFC.renderHfLinksCardHtml({ broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX', res: '1' }, {}, fyersLinks, false, null), '');
        assert.equal(CI.renderAnomaliesHtml({ sel: { broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX' }, anomalies: { open_count: 2, items: [{ date: '2024-05-01', kind: 'missing_day', status: 'open' }] }, expanded: true }), '');

        // MT5 fetches anomalies, renders open gap + Accept Gap / Reopen buttons
        const led = await HFC.fetchAnomalies('MT5@FIVEPERCENTONLINE-REAL', 'XAUUSD', true);
        assert.equal(led.open_count, 1);
        const mt5Card = HFC.renderHfLinksCardHtml({ broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: '1' }, { hasManifest: true, onHfCount: 1, summaryText: 'On HF' }, fyersLinks, false, null);
        assert.match(mt5Card, /tv-cm-ext-1d/);
        assert.match(mt5Card, /1 gap/);

        const anomActionable = CI.renderAnomaliesHtml({ sel: { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD' }, anomalies: led, expanded: true, embeddedTab: true });
        assert.match(anomActionable, /2024-05-01/);
        assert.doesNotMatch(anomActionable, /2024-03-07/);
        const anomHtml = CI.renderAnomaliesHtml({ sel: { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD' }, anomalies: led, expanded: true, filter: 'all' });
        assert.match(anomHtml, /2024-05-01/);
        assert.match(anomHtml, /data-cm-anom-status="accepted"[^>]*>Valid</);
        assert.match(anomHtml, /data-cm-anom-status="issue"[^>]*>Issue</);
        assert.match(anomHtml, /2024-03-07/);
        assert.match(anomHtml, /Reopen/);

        // Clean external 1D verification updates cached pill to "Ext 1D ✓ thru YYYY-MM-DD"
        const v = await HFC.verifyDailyExternal('MT5@FIVEPERCENTONLINE-REAL', 'BTCUSD', false);
        assert.equal(v.ok, true);
        const btcCard = HFC.renderHfLinksCardHtml({ broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1' }, { hasManifest: true, onHfCount: 1, summaryText: 'On HF' }, fyersLinks, false, null);
        assert.match(btcCard, /Ext 1D ✓ thru 2026-12-24/);
    } finally {
        globalThis.TVPaperHistoryPrefetch = prevPhp;
        globalThis.fetch = prevFetch;
    }
});
