import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const php = require('../public/features/paper_history_prefetch.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildChunks splits ranges newest-to-oldest within window cap', () => {
    const day = 86400;
    const chunks = php.buildChunks(0, 200 * day, 90 * day);
    assert.equal(chunks.length, 3);
    assert.deepEqual(chunks[0], { from: 110 * day, to: 200 * day });
    assert.deepEqual(chunks[1], { from: 20 * day, to: 110 * day });
    assert.deepEqual(chunks[2], { from: 0, to: 20 * day });
});

test('getChunkWindowSec and getEffectiveDays respect FYERS Indus vs Data API and MT5 limits', () => {
    // FYERS Indus (fast, larger windows)
    assert.equal(php.getChunkWindowSec('FYERS', '5S', { useIndus: true }), 30 * 86400);
    assert.equal(php.getChunkWindowSec('FYERS', '5', { useIndus: true }), 365 * 86400);
    assert.equal(php.getChunkWindowSec('FYERS', '1D', { useIndus: true }), 20 * 365 * 86400);
    // FYERS Data API fallback (stricter limits)
    assert.equal(php.getChunkWindowSec('FYERS', '5S', { useIndus: false }), 25 * 86400);
    assert.equal(php.getChunkWindowSec('FYERS', '5', { useIndus: false }), 90 * 86400);
    assert.equal(php.getChunkWindowSec('FYERS', '1D', { useIndus: false }), 365 * 86400);
    // MT5 (aligned with fleet_worker.py 6h *S clamp and 50k bar cap)
    assert.equal(php.getChunkWindowSec('MT5', '5S'), 6 * 3600);
    assert.equal(php.getChunkWindowSec('MT5', '1'), 30 * 86400);
    assert.equal(php.getChunkWindowSec('MT5', '5'), 150 * 86400);
    assert.equal(php.getChunkWindowSec('MT5', '60'), 365 * 86400);
    assert.equal(php.getChunkWindowSec('MT5', '1D'), 20 * 365 * 86400);
    // Effective depth caps (MAX walks back to broker earliest listing date, stopping early on 2 empty chunks)
    assert.equal(php.getEffectiveDays('5S', 13500, 'FYERS'), 30);
    assert.equal(php.getEffectiveDays('5S', 13500, 'MT5'), 1);
    assert.equal(php.getEffectiveDays('1', 13500, 'FYERS'), 5475);
    assert.equal(php.getEffectiveDays('1', 13500, 'MT5'), 9125);
    assert.equal(php.getEffectiveDays('1D', 13500, 'FYERS'), 13500);
});

test('inferBrokerForTicker and resolveSymbolForFetch detect FYERS vs MT5 accurately', () => {
    assert.equal(php.inferBrokerForTicker('NIFTY50-INDEX', null, []), 'FYERS');
    assert.equal(php.resolveSymbolForFetch('NIFTY50-INDEX', 'FYERS', []), 'NSE:NIFTY50-INDEX');
    assert.equal(php.inferBrokerForTicker('XAUUSD', null, []), 'MT5');
    assert.equal(php.inferBrokerForTicker('BTCUSD', { brokerBindMode: 'strict_broker_server', boundBrokerKey: 'fyers' }, []), 'FYERS');
    assert.equal(php.inferBrokerForTicker('RELIANCE-EQ', null, [{ symbol: 'NSE:RELIANCE-EQ', broker: 'FYERS' }]), 'FYERS');
});

test('isHardStopError stops spamming on plan/auth/invalid symbol limits', () => {
    assert.equal(php.isHardStopError('Standard plan limit of 10 requests/day'), true);
    assert.equal(php.isHardStopError('401 Unauthorized token'), true);
    assert.equal(php.isHardStopError('Please provide a valid symbol'), true);
    assert.equal(php.isHardStopError('Temporary network blip'), false);
});

test('broker_panel keeps Paper tab visible even with 1 empty active account or archived accounts', () => {
    const bp = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.ok(bp.includes('paperSnap.accounts.length > 0'), 'paperVisible must allow 1 active account');
    assert.ok(bp.includes('getArchivedAccounts'), 'paperVisible must consider archived accounts');
});

test('TF_PRESETS stores only canonical 1m, 1D, and opt-in 30d-capped 5S', () => {
    assert.deepEqual(php.TF_PRESETS.map((t) => t.res), ['1', '1D', '5S']);
    const bc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8');
    assert.ok(bc.includes('30d rolling cap (Paper pinned)'), 'pinned seconds must show 30d cap');
    assert.ok(bc.includes('if (!isPinned && lastAccess > 0 && lastAccess < idleCutoff)'), 'pinned intraday must skip 7d idle delete while seconds still trim at 30d');
});

test('formatCoverageRow and renderCoverageTableHtml distinguish 1m vs 1D date ranges cleanly', () => {
    const r1m = php.formatCoverageRow({
        res: '1', broker: 'FYERS', barCount: 372426, compressedBytes: 2800000,
        earliestMs: Date.UTC(2022, 0, 3), latestMs: Date.UTC(2026, 11, 19),
        internalGaps: [], isEndReached: false, ttlInfo: { label: '6d 23h left' }
    });
    const r1d = php.formatCoverageRow({
        res: '1D', broker: 'FYERS', barCount: 5120, compressedBytes: 120000,
        earliestMs: Date.UTC(2006, 4, 1), latestMs: Date.UTC(2026, 11, 19),
        internalGaps: [], isEndReached: true, ttlInfo: { label: 'Forever (Daily+)' }
    });
    assert.equal(r1m.tf, '1m');
    assert.equal(r1m.fromDate, '2022-01-03');
    assert.equal(r1m.sizeLabel, '2.7 MB');
    assert.equal(r1d.tf, '1D');
    assert.equal(r1d.fromDate, '2006-05-01');
    const html = php.renderCoverageTableHtml([r1m, r1d], 'NIFTY50-INDEX');
    assert.ok(html.includes('2022-01-03 → 2026-12-19'));
    assert.ok(html.includes('2006-05-01 → 2026-12-19'));
    assert.ok(html.includes('372,426'));
    assert.ok(html.includes('Full'));
});

test('prefetchTickers stops on 1 empty FYERS chunk (not error) and uses 2-empty guard for MT5', async () => {
    const origFyers = globalThis.FyersAPI;
    const origMt5 = globalThis.MT5API;
    const origCache = globalThis.TVBarCache;
    let fCalls = 0, mCalls = 0;
    try {
        globalThis.TVBarCache = { isRangeCovered: () => false, listAllCaches: async () => [], canonResolution: (r) => r };
        globalThis.FyersAPI = {
            getDeepHistory: async () => {
                fCalls++;
                if (fCalls === 1) return { data: [], hadError: true, error: 'Transient 502' }; // must NOT count as end-of-data!
                return { data: [], hadError: false }; // 1st real no_data -> stop immediately
            }
        };
        const rf = await php.prefetchTickers({ ticker: 'NSE:NIFTY50-INDEX', broker: 'FYERS', resList: ['1'], depthDays: 1825 });
        assert.equal(fCalls, 2);
        assert.equal(rf.stoppedEarly, 1);

        globalThis.MT5API = { fetchBars: async () => { mCalls++; return []; } };
        const rm = await php.prefetchTickers({ ticker: 'XAUUSD', broker: 'MT5', resList: ['1'], depthDays: 150 });
        assert.equal(mCalls, 2); // MT5 requires 2 consecutive empty chunks
        assert.ok(rm.errors.some((e) => e.includes('2 empty MT5 chunks')));
    } finally {
        globalThis.FyersAPI = origFyers;
        globalThis.MT5API = origMt5;
        globalThis.TVBarCache = origCache;
    }
});

test('pre-2001 ms timestamps are not double-multiplied and gaps expand with Fill Gaps button', () => {
    const bc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8');
    const fi = fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8');
    assert.ok(bc.includes('t < 1e10'), 'tv_bar_cache must use 1e10 sec/ms cutoff');
    assert.ok(!fi.includes('ts < 1e12'), 'fyers_indus_history must not use 1e12 cutoff');

    const badRow = php.formatCoverageRow({
        res: '1D', broker: 'FYERS', barCount: 7128, compressedBytes: 109568,
        earliestMs: Date.UTC(2001, 8, 10), latestMs: 999907200000000, internalGaps: []
    });
    assert.equal(badRow.badTs, true);
    assert.ok(php.renderCoverageTableHtml([badRow], 'NIFTY50-INDEX').includes('Corrupt TS'));

    const gapRow = php.formatCoverageRow({
        res: '1', symbol: 'NSE:NIFTY50-INDEX', broker: 'FYERS', barCount: 872981, compressedBytes: 11953766,
        earliestMs: Date.UTC(2017, 6, 17), latestMs: Date.UTC(2026, 11, 18),
        internalGaps: [{ from: Math.floor(Date.UTC(2020, 2, 12) / 1000), to: Math.floor(Date.UTC(2020, 2, 15) / 1000) }]
    });
    const html = php.renderCoverageTableHtml([gapRow], 'NIFTY50-INDEX', 'FYERS|NSE:NIFTY50-INDEX|1');
    assert.ok(html.includes('2020-03-12 → 2020-03-15'));
    assert.ok(html.includes('Fill Gaps'));
});

test('fillSeriesGaps passes opts object and closes verified HTTP 200 empty holiday/weekend spans', async () => {
    const fi = fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8');
    assert.ok(fi.includes('!isInteriorGap && r.nextTime > curFrom'), 'interior gap must not shrink verifiedStartSec');

    const origFyers = globalThis.FyersAPI;
    const origCache = globalThis.TVBarCache;
    let passedOpts = null;
    let savedEmpty = null;
    let gapsLeft = [{ from: 1514073600, to: 1514246400 }];
    try {
        globalThis.TVBarCache = {
            listAllCaches: async () => [{ broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX', res: '1', internalGaps: gapsLeft }],
            saveBars: async (br, sym, res, bars, cov) => { savedEmpty = { br, sym, res, bars, cov }; gapsLeft = []; }
        };
        globalThis.FyersAPI = {
            getDeepHistory: async (_s, _r, _f, _t, opts) => { passedOpts = opts; return { data: [{ time: 1577072700000 }], hadError: false, fetchHadError: false }; }
        };
        const out = await php.fillSeriesGaps('FYERS', 'NSE:NIFTY50-INDEX', '1');
        assert.deepEqual(passedOpts, { reason: 'gap_fill' });
        assert.equal(out.filled, 1);
        assert.equal(out.remainingGaps, 0);
        assert.equal(savedEmpty.cov.verifiedHttp200, true);

        // Must NOT close gap if fetchHadError is true even when cached bars exist
        gapsLeft = [{ from: 1514073600, to: 1514246400 }];
        savedEmpty = null;
        globalThis.FyersAPI = {
            getDeepHistory: async () => ({ data: [{ time: 1514073600000 }], hadError: false, fetchHadError: true, fetchErrorMsg: 'Relay 502' })
        };
        const failOut = await php.fillSeriesGaps('FYERS', 'NSE:NIFTY50-INDEX', '1');
        assert.equal(failOut.remainingGaps, 1);
        assert.equal(savedEmpty, null);
        assert.ok(failOut.errors[0].includes('Relay 502'));
    } finally {
        globalThis.FyersAPI = origFyers;
        globalThis.TVBarCache = origCache;
    }
});

test('tryMt5TurboParquetJob skips short spans and safely falls back on older bridge 404', async () => {
    const shortRes = await php.tryMt5TurboParquetJob({ ticker: 'XAUUSD', fetchSym: 'XAUUSD', broker: 'MT5', res: '1' }, 0, 86400 * 90, 90, null, null, () => {}, {});
    assert.equal(shortRes.handled, false);

    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origCache = globalThis.TVBarCache;
    try {
        globalThis.MT5API = { getActiveEndpoint: () => ({ url: 'https://example.invalid', apiKey: 'dummy' }), getActiveAccount: () => ({ id: 'a1', server: 'Deriv-Demo' }) };
        globalThis.TVBarCache = { decodeBars: async () => [], saveBars: async () => ({}) };
        globalThis.fetch = async () => ({ ok: false, status: 404 });
        const fbRes = await php.tryMt5TurboParquetJob({ ticker: 'XAUUSD', fetchSym: 'XAUUSD', broker: 'MT5', res: '1' }, 0, 86400 * 365, 365, null, null, () => {}, {});
        assert.equal(fbRes.handled, false);
        assert.equal(fbRes.fallbackReason, 'HTTP 404');
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVBarCache = origCache;
    }
});

test('tryMt5TurboParquetJob consumes WebSocket progress events with zero HTTP status polling', async () => {
    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origCache = globalThis.TVBarCache;
    const wsListeners = new Map();
    const fakeWs = {
        addEventListener: (k, fn) => wsListeners.set(k, fn),
        removeEventListener: (k) => wsListeners.delete(k)
    };
    const calls = [];
    const progressMsgs = [];
    try {
        globalThis.MT5API = {
            getActiveEndpoint: () => ({ id: 'ep1', url: 'https://example.invalid', apiKey: 'dummy' }),
            getActiveAccount: () => ({ id: 'a1', server: 'Deriv-Demo' }),
            wsSockets: new Map([['ep1', fakeWs]])
        };
        globalThis.TVBarCache = {
            decodeBars: async () => [{ time: 1700000000000, open: 1, high: 2, low: 1, close: 2, volume: 10 }],
            saveBars: async () => ({ confirmedDb: true })
        };
        globalThis.fetch = async (url) => {
            calls.push(String(url));
            if (String(url).includes('/start')) return { ok: true, json: async () => ({ job_id: 'a'.repeat(32), status: 'warming_hcc' }) };
            if (String(url).includes('/download/')) return { ok: true, headers: { get: () => '' }, arrayBuffer: async () => new Uint8Array([80, 65, 82, 49]).buffer };
            return { ok: true, json: async () => ({}) };
        };
        const p = php.tryMt5TurboParquetJob(
            { ticker: 'XAUUSD', fetchSym: 'XAUUSD', broker: 'MT5', res: '1' },
            1700000000, 1731536000, 365, null, null,
            (st) => progressMsgs.push(st.current), {}
        );
        await new Promise((r) => setTimeout(r, 20));
        const fn = wsListeners.get('message');
        assert.equal(typeof fn, 'function');
        fn({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'a'.repeat(32), status: 'warming_hcc', detail: 'Syncing .hcc', hcc_mb: 14.2, elapsed_sec: 5 }) });
        fn({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'a'.repeat(32), status: 'ready', file_size: 4096, codec: 'parquet_zstd_7' }) });
        const out = await p;
        assert.equal(out.handled, true);
        assert.equal(out.barsCount, 1);
        assert.ok(progressMsgs.some((m) => m.includes('14.2 MB .hcc')));
        assert.equal(calls.some((u) => u.includes('/status/')), false, 'must NOT poll HTTP /status/ when WS delivers events');
        assert.equal(wsListeners.has('message'), false, 'must detach WS message listener on finish');
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVBarCache = origCache;
    }
});

test('tryMt5TurboParquetJob stores raw Parquet directly via saveRawParquet with zero JS decoding', async () => {
    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origCache = globalThis.TVBarCache;
    let rawSaved = null;
    let decodeCalls = 0;
    let saveCalls = 0;
    const wsListeners = new Map();
    const fakeWs = { addEventListener: (k, fn) => wsListeners.set(k, fn), removeEventListener: (k) => wsListeners.delete(k) };
    try {
        globalThis.MT5API = {
            getActiveEndpoint: () => ({ id: 'ep1', url: 'https://example.invalid', apiKey: 'dummy' }),
            getActiveAccount: () => ({ id: 'a1', server: 'Deriv-Demo' }),
            wsSockets: new Map([['ep1', fakeWs]])
        };
        globalThis.TVBarCache = {
            saveRawParquet: async (br, sym, res, payload, info) => { rawSaved = { br, sym, res, len: payload.byteLength, info }; return { confirmedDb: true }; },
            decodeBars: async () => { decodeCalls++; return []; },
            saveBars: async () => { saveCalls++; return { confirmedDb: true }; }
        };
        globalThis.fetch = async (url) => {
            if (String(url).includes('/start')) return { ok: true, json: async () => ({ job_id: 'b'.repeat(32), status: 'warming_hcc' }) };
            if (String(url).includes('/download/')) {
                const hdrs = { 'X-Bar-Count': '4800000', 'X-Parquet-Codec': 'parquet_zstd_7', 'X-Verified-Complete': '1', 'X-Content-SHA256': '' };
                return { ok: true, headers: { get: (k) => hdrs[k] || '' }, arrayBuffer: async () => new Uint8Array(1024).buffer };
            }
            return { ok: true, json: async () => ({}) };
        };
        const p = php.tryMt5TurboParquetJob(
            { ticker: 'BTCUSD', fetchSym: 'BTCUSD', broker: 'MT5', res: '1' },
            1324648238, 1797688238, 5475, null, null, () => {}, {}
        );
        await new Promise((r) => setTimeout(r, 20));
        wsListeners.get('message')({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'b'.repeat(32), status: 'ready', file_size: 1024, bar_count: 4800000, earliest_ms: 1324648238000, latest_ms: 1797688238000, codec: 'parquet_zstd_7' }) });
        const out = await p;
        assert.equal(out.handled, true);
        assert.equal(out.barsCount, 4800000);
        assert.equal(decodeCalls, 0, 'MUST NOT decode 4.8M bars into V8 JS heap');
        assert.equal(saveCalls, 0, 'MUST NOT re-encode Parquet via saveBars');
        assert.equal(rawSaved.len, 1024);
        assert.equal(rawSaved.info.barCount, 4800000);
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVBarCache = origCache;
    }
});

test('resolveMt5BridgeTarget never leaks FYERS boundServer into MT5@ namespace', () => {
    const origMt5 = globalThis.MT5API;
    try {
        globalThis.MT5API = {
            getActiveEndpoint: () => ({ id: 'ep1', url: 'https://example.invalid', apiKey: 'dummy' }),
            getActiveAccount: () => ({ id: 'a1', server: 'Deriv-Demo' })
        };
        const fyersPaper = { boundBrokerKey: 'fyers', boundServer: 'YA11841' };
        assert.equal(php.resolveMt5BridgeTarget(fyersPaper).brokerNs, 'MT5@DERIV-DEMO');

        const mt5PaperOther = { boundBrokerKey: 'mt5', boundServer: 'Exness-Trial' };
        assert.equal(php.resolveMt5BridgeTarget(mt5PaperOther).brokerNs, 'MT5@DERIV-DEMO', 'active MT5 server wins because it served the file');

        globalThis.MT5API.getActiveAccount = () => ({ id: 'a9', server: '' });
        assert.equal(php.resolveMt5BridgeTarget(fyersPaper).brokerNs, 'MT5@ACC_A9', 'FYERS boundServer must not leak even when MT5 server empty');
        assert.equal(php.resolveMt5BridgeTarget(mt5PaperOther).brokerNs, 'MT5@EXNESS-TRIAL');
    } finally {
        globalThis.MT5API = origMt5;
    }
});

test('tryMt5TurboParquetJob emits non-zero monotonic subPct during warming_hcc and packing_parquet', async () => {
    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origCache = globalThis.TVBarCache;
    const wsListeners = new Map();
    const fakeWs = { addEventListener: (k, fn) => wsListeners.set(k, fn), removeEventListener: (k) => wsListeners.delete(k) };
    const seen = [];
    let savedBroker = '';
    try {
        globalThis.MT5API = {
            getActiveEndpoint: () => ({ id: 'ep1', url: 'https://example.invalid', apiKey: 'dummy' }),
            getActiveAccount: () => ({ id: 'a1', server: 'Deriv-Demo' }),
            wsSockets: new Map([['ep1', fakeWs]])
        };
        globalThis.TVBarCache = {
            saveRawParquet: async (br) => { savedBroker = br; return { confirmedDb: true, saved: 5000 }; }
        };
        globalThis.fetch = async (url) => {
            if (String(url).includes('/start')) return { ok: true, json: async () => ({ job_id: 'c'.repeat(32), status: 'warming_hcc' }) };
            if (String(url).includes('/download/')) {
                const hdrs = { 'X-Bar-Count': '5000', 'X-Parquet-Codec': 'parquet_zstd_7', 'X-Verified-Complete': '1', 'X-Content-SHA256': '' };
                return { ok: true, headers: { get: (k) => hdrs[k] || '' }, arrayBuffer: async () => new Uint8Array(64).buffer };
            }
            return { ok: true, json: async () => ({}) };
        };
        const p = php.tryMt5TurboParquetJob(
            { ticker: 'BTCUSD', fetchSym: 'BTCUSD', broker: 'MT5', res: '1', chunks: new Array(184).fill({}) },
            1324648238, 1797688238, 5475,
            { boundBrokerKey: 'fyers', boundServer: 'YA11841' },
            null,
            (st) => seen.push({ pct: st.subPct, current: st.current }),
            { doneChunks: 0, totalChunks: 185 }
        );
        await new Promise((r) => setTimeout(r, 20));
        const emit = wsListeners.get('message');
        emit({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'c'.repeat(32), status: 'warming_hcc', detail: 'Syncing .hcc', hcc_mb: 120, elapsed_sec: 8 }) });
        emit({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'c'.repeat(32), status: 'packing_parquet', hcc_mb: 271.4, elapsed_sec: 9 }) });
        emit({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'c'.repeat(32), status: 'ready', file_size: 64, bar_count: 5000, codec: 'parquet_zstd_7' }) });
        const out = await p;
        assert.equal(out.handled, true);
        assert.equal(savedBroker, 'MT5@DERIV-DEMO', 'must save under real MT5 server, never MT5@YA11841');
        assert.ok(seen.length >= 4);
        assert.ok(seen.every((s) => Number(s.pct) > 0), `every Turbo stage must report >0% subPct: ${JSON.stringify(seen)}`);
        for (let i = 1; i < seen.length; i++) {
            assert.ok(seen[i].pct >= seen[i - 1].pct, `subPct must be monotonic: ${seen[i - 1].pct} -> ${seen[i].pct}`);
        }
        const modalSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_account_modal.js'), 'utf8');
        assert.ok(modalSrc.includes('Turbo · ${pct}%'), 'modal must show Turbo · N% instead of 0/185 (0%)');
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVBarCache = origCache;
    }
});

test('tryMt5TurboParquetJob does not swallow unverified empty exports and surfaces warning', async () => {
    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origCache = globalThis.TVBarCache;
    const wsListeners = new Map();
    const fakeWs = {
        addEventListener: (k, fn) => wsListeners.set(k, fn),
        removeEventListener: (k) => wsListeners.delete(k)
    };
    const progressMsgs = [];
    try {
        globalThis.MT5API = {
            getActiveEndpoint: () => ({ id: 'ep1', url: 'https://example.invalid', apiKey: 'dummy' }),
            getActiveAccount: () => ({ id: 'a1', server: 'FivePercentOnline-Real' }),
            wsSockets: new Map([['ep1', fakeWs]]),
            fetchBars: async () => []
        };
        globalThis.TVBarCache = {
            isRangeCovered: () => false,
            listAllCaches: async () => [],
            canonResolution: (r) => r,
            saveRawParquet: async () => ({ confirmedDb: true, saved: 0 })
        };
        globalThis.fetch = async (url) => {
            if (String(url).includes('/start')) return { ok: true, json: async () => ({ job_id: 'd'.repeat(32), status: 'warming_hcc' }) };
            return { ok: true, json: async () => ({}) };
        };
        const p = php.prefetchTickers({
            ticker: 'XAUUSD', broker: 'MT5', resList: ['1'], depthDays: 365,
            onProgress: (st) => progressMsgs.push(st.current)
        });
        await new Promise((r) => setTimeout(r, 25));
        const emit = wsListeners.get('message');
        assert.equal(typeof emit, 'function');
        emit({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'd'.repeat(32), status: 'empty', verified_complete: false, error: "(-2, 'Terminal: Invalid params')" }) });
        const stats = await p;
        assert.equal(stats.turboUsed || 0, 0, 'unverified empty must NOT count as handled turbo export');
        assert.ok(stats.errors.some((e) => e.includes('Invalid params')), `must surface bridge error: ${JSON.stringify(stats.errors)}`);
        assert.equal(progressMsgs[progressMsgs.length - 1], 'Complete (with warnings)');
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVBarCache = origCache;
    }
});

test('tryMt5TurboParquetJob surfaces server inception headers and warns if history misses server inception', async () => {
    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origCache = globalThis.TVBarCache;
    const wsListeners = new Map();
    const fakeWs = {
        addEventListener: (k, fn) => wsListeners.set(k, fn),
        removeEventListener: (k) => wsListeners.delete(k)
    };
    const progressMsgs = [];
    const srvMs = Date.UTC(2004, 5, 11);
    const termMs = Date.UTC(2011, 0, 2);
    try {
        globalThis.MT5API = {
            getActiveEndpoint: () => ({ id: 'ep1', url: 'https://example.invalid', apiKey: 'dummy' }),
            getActiveAccount: () => ({ id: 'a1', server: 'FivePercentOnline-Real' }),
            wsSockets: new Map([['ep1', fakeWs]])
        };
        globalThis.TVBarCache = {
            isRangeCovered: () => false,
            listAllCaches: async () => [],
            canonResolution: (r) => r,
            saveRawParquet: async () => ({ confirmedDb: true, saved: 5500000 })
        };
        globalThis.fetch = async (url) => {
            if (String(url).includes('/start')) return { ok: true, json: async () => ({ job_id: 'e'.repeat(32), status: 'warming_hcc' }) };
            if (String(url).includes('/download/')) {
                const hdrs = {
                    'X-Bar-Count': '5500000',
                    'X-Parquet-Codec': 'parquet_zstd_7',
                    'X-Verified-Complete': '0',
                    'X-Server-First-Ms': String(srvMs),
                    'X-Terminal-First-Ms': String(termMs),
                    'X-Hcc-Synced': '0',
                    'X-Inception-Source': 'mql5_server_firstdate',
                    'X-Content-SHA256': ''
                };
                return { ok: true, headers: { get: (k) => hdrs[k] || '' }, arrayBuffer: async () => new Uint8Array(64).buffer };
            }
            return { ok: true, json: async () => ({}) };
        };
        const p = php.prefetchTickers({
            ticker: 'XAUUSD', broker: 'MT5', resList: ['1'], depthDays: 9125,
            onProgress: (st) => progressMsgs.push(st.current)
        });
        await new Promise((r) => setTimeout(r, 25));
        const emit = wsListeners.get('message');
        emit({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'e'.repeat(32), status: 'warming_hcc', server_first_ms: srvMs, detail: 'Server inception 2004-06-11 · syncing .hcc' }) });
        emit({ data: JSON.stringify({ type: 'history_export_progress', job_id: 'e'.repeat(32), status: 'ready', file_size: 64, bar_count: 5500000, earliest_ms: termMs, latest_ms: Date.UTC(2026, 11, 21), verified_complete: false }) });
        const stats = await p;
        assert.equal(stats.turboUsed, 1);
        assert.ok(progressMsgs.some((m) => m.includes('2004-06-11') && m.includes('MT5 server')));
        assert.ok(stats.errors.some((e) => e.includes('server inception 2004-06-11')));
        assert.equal(progressMsgs[progressMsgs.length - 1], 'Complete (with warnings)');
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVBarCache = origCache;
    }
});

test('partition_sync emits live progress + forceRefresh/onlyPartId, and prefetch + Saved Data route through it', async () => {
    const psSrc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache/partition_sync.js'), 'utf8');
    const origMt5 = globalThis.MT5API;
    const origFetch = globalThis.fetch;
    const origPlan = globalThis.TVPartitionPlan;
    const origStore = globalThis.TVPartitionStore;
    const origPs = globalThis.TVPartitionSync;
    try {
        globalThis.TVPartitionPlan = { normalizeBaseRes: (r) => (r === '1' || r === 'D' ? r : '') };
        globalThis.TVPartitionStore = {
            getManifest: async () => ({ partitions: { '2024': { bars: 500000, state: 'sealed', sha256: 'same' } } }),
            writeRawChunk: async (_b, _s, _r, pid, u8) => ({ ok: true, bytes: u8.byteLength, storage: 'opfs' }),
        };
        const fetchedUrls = [];
        globalThis.fetch = async (url) => {
            fetchedUrls.push(String(url));
            if (String(url).includes('/manifest')) {
                return { ok: true, status: 200, json: async () => ({ success: true, policy: 'yearly', partitions: [{ part_id: '2024', state: 'sealed', sha256: 'same', bars: 500000, from_ts: 1704067200, to_ts: 1735689600 }, { part_id: '2025', state: 'open', sha256: 'new', bars: 120000, from_ts: 1735689600, to_ts: 1767225600 }] }) };
            }
            const hdrs = { 'Content-Type': 'application/octet-stream', 'X-Bar-Count': '120000', 'X-Content-SHA256': 'new', 'X-Parquet-Codec': 'parquet_zstd', 'X-Partition-State': 'open' };
            return { ok: true, status: 200, headers: { get: (k) => hdrs[k] || '' }, arrayBuffer: async () => new Uint8Array(32).buffer };
        };
        globalThis.MT5API = {
            accounts: [
                { id: 'a1', server: 'FivePercentOnline-Real', connected: true },
                { id: 'a2', server: 'Deriv-Demo', connected: true },
            ],
            getActiveAccount: () => ({ id: 'a1', server: 'FivePercentOnline-Real' }),
            getEndpointForAccount: (id) => ({ id: `ep_${id}`, url: `https://mock-${id}.example.com`, apiKey: 'k' }),
            wsSockets: new Map(),
        };
        new Function('window', 'globalThis', psSrc)(globalThis, globalThis);

        const events = [];
        const resDef = await globalThis.TVPartitionSync.syncSeriesPartitions(
            { base: 'https://mock-a2.example.com', headers: {}, accountId: 'a2', brokerNs: 'MT5@DERIV-DEMO' },
            'BTCUSD', '1', 1704067200, 1767225600,
            { onProgress: (st) => events.push(st) }
        );
        assert.equal(resDef.handled, true);
        assert.equal(resDef.skippedCount, 1);
        assert.equal(resDef.downloaded, 1);
        assert.equal(resDef.barsCount, 120000);
        assert.ok(events.some((e) => e.phase === 'manifest'));
        assert.ok(events.some((e) => e.phase === 'downloading' && e.done === 1 && e.total === 1 && e.bars === 120000));
        assert.ok(events.some((e) => e.phase === 'done'));

        fetchedUrls.length = 0;
        const resForce = await globalThis.TVPartitionSync.syncSeriesPartitions(
            { base: 'https://mock-a2.example.com', headers: {}, accountId: 'a2', brokerNs: 'MT5@DERIV-DEMO' },
            'BTCUSD', '1', 1704067200, 1767225600,
            { forceRefresh: true, onlyPartId: '2024' }
        );
        assert.equal(resForce.downloaded, 1);
        assert.ok(fetchedUrls.some((u) => u.includes('part_id=2024') && u.includes('force_refresh=1')));
        assert.equal(fetchedUrls.some((u) => u.includes('part_id=2025')), false);

        const psStoreSrc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache/partition_store.js'), 'utf8');
        assert.ok(psStoreSrc.includes('getManifest(key, { fresh: true })') && psStoreSrc.includes('skippedDowngrade: true'), 'partition_store must lock per series, read fresh manifest, and prevent bar-count downgrades');

        const tgt = php.resolveMt5BridgeTargetForBroker('MT5@DERIV-DEMO', null);
        assert.equal(tgt?.accountId, 'a2');
        assert.equal(tgt?.brokerNs, 'MT5@DERIV-DEMO');

        const pfEvs = [];
        const stats = await php.prefetchTickers({
            ticker: 'BTCUSD', broker: 'MT5@DERIV-DEMO', resList: ['1'], depthDays: 730,
            onProgress: (st) => pfEvs.push(st),
        });
        assert.equal(stats.partitionsUsed, 1);
        assert.equal(stats.fetchedBars, 120000);
        assert.equal(stats.skippedCached, 1);
        assert.ok(pfEvs.some((e) => e.partMode === true && e.partDone === 1 && e.partTotal === 1 && e.fetchedBars === 120000));

        const cmSrc = fs.readFileSync(path.join(ROOT, 'public/features/cache_manager/ui.js'), 'utf8');
        assert.ok(cmSrc.includes('TVPartitionSync.syncSeriesPartitions') && cmSrc.includes('tv-cm-busy-fill') && cmSrc.includes('tv-cm-stop-btn'));
    } finally {
        globalThis.MT5API = origMt5;
        globalThis.fetch = origFetch;
        globalThis.TVPartitionPlan = origPlan;
        globalThis.TVPartitionStore = origStore;
        globalThis.TVPartitionSync = origPs;
    }
});
