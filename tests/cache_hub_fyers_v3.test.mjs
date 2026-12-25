import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PP = require('../public/features/tv_bar_cache/partition_plan.js');
globalThis.TVPartitionPlan = PP;
const HUB = require('../public/features/tv_bar_cache/cache_hub.js');

test('TVCacheHub merges v2, v2+delta, and v3-only OPFS series and deletes across both stores', async () => {
    const deleted = [];
    globalThis.TVBarCache = {
        makeSeriesKey: (b, s, r) => `${b}:${s}::${r}`,
        listAllCaches: async () => [
            { key: 'MT5@5ERS:XAUUSD::1', broker: 'MT5@5ERS', symbol: 'XAUUSD', res: '1', tier: 'intraday', barCount: 7144783, deltaBars: 1000, compressedBytes: 90000000, earliestMs: Date.UTC(2004, 5, 11), latestMs: Date.UTC(2026, 11, 24), spanStartSec: Math.floor(Date.UTC(1990, 0, 1) / 1000), spanEndSec: Math.floor(Date.UTC(2026, 11, 24) / 1000), internalGaps: [], failedSpans: [], updatedAt: 200 },
            { key: 'FYERS:NIFTY50-INDEX::5', broker: 'FYERS', symbol: 'NIFTY50-INDEX', res: '5', tier: 'intraday', barCount: 5000, compressedBytes: 90000, internalGaps: [], failedSpans: [], updatedAt: 100 },
        ],
        deleteSeries: async (b, s, r) => { deleted.push(`v2:${b}:${s}::${r}`); },
        pruneStaleCaches: async () => ({ removed: 1, trimmedSeconds: 0 }),
        clearAllCaches: async () => {},
    };
    globalThis.TVPartitionStore = {
        listManifests: async () => [
            { key: 'FYERS:RELIANCE-EQ::1', broker: 'FYERS', symbol: 'RELIANCE-EQ', res: '1', tier: 'intraday', policy: 'yearly', storage: 'opfs', updatedAt: 300, partitions: { '2025': { bars: 90000, bytes: 1200000, min_ms: 1735689600000, max_ms: 1767225540000, state: 'sealed' } } },
        ],
        summarizeManifest: (m) => ({ partCount: 1, sealedCount: 1, openCount: 0, bars: 90000, bytes: 1200000, minMs: 1735689600000, maxMs: 1767225540000, policy: m.policy, storage: m.storage }),
        deleteSeries: async (k) => { deleted.push(`v3:${k}`); },
    };
    try {
        const list = await HUB.listUnifiedSeries();
        assert.equal(list.length, 3);
        assert.equal(list[0].key, 'FYERS:RELIANCE-EQ::1');
        assert.equal(list[0].engine, 'v3');
        assert.equal(list[0].storage, 'opfs');
        const xau = list.find((x) => x.key === 'MT5@5ERS:XAUUSD::1');
        assert.equal(xau.engine, 'v2+delta');
        assert.equal(xau.totalBars, 7145783);
        assert.equal(xau.spanStartSec, Math.floor(Date.UTC(2004, 5, 11) / 1000));
        assert.equal(list[0].hasV3, true);
        assert.ok(list[0].partitions && list[0].partitions['2025']);
        assert.equal(HUB.friendlyBrokerName('MT5@FIVEPERCENTONLINE-REAL'), '5%ers Real');

        const removedLegacy = await HUB.cleanLegacyDerived();
        assert.equal(removedLegacy, 1);
        assert.ok(deleted.includes('v2:FYERS:NIFTY50-INDEX::5'));
        assert.ok(deleted.includes('v3:FYERS:NIFTY50-INDEX::5'));
    } finally {
        delete globalThis.TVBarCache;
        delete globalThis.TVPartitionStore;
    }
});

test('Dataset Timing Hub, CacheManagerUI, Fyers Indus, and Fyers API contracts are wired', () => {
    const dt = fs.readFileSync('public/dataset_timing.js', 'utf8');
    const dht = fs.readFileSync('public/features/cache_manager/dt_hub_tabs.js', 'utf8');
    const cm = fs.readFileSync('public/features/cache_manager/ui.js', 'utf8');
    const dv = fs.readFileSync('public/features/cache_manager/detail_view.js', 'utf8');
    const st = fs.readFileSync('public/features/cache_manager/styles.js', 'utf8');
    const fih = fs.readFileSync('public/features/fyers_indus_history.js', 'utf8');
    const fa = fs.readFileSync('public/fyers_api.js', 'utf8');
    assert.ok(dt.includes('dt_hub_tabs.js') && dht.includes('dt-hub-tab-timing') && dht.includes('dt-hub-tab-cache') && dht.includes('renderEmbedded') && dht.includes('styles.js') && dht.includes('detail_view.js'));
    assert.ok(cm.includes('renderEmbedded') && cm.includes('DatasetTimingManager?.showModal') && cm.includes('tv-cm-mig-v3') && cm.includes('tv-cm-ah-toggle'));
    assert.ok(dv.includes('tv-cm-mig-v3') && dv.includes('Overview') && dv.includes('Partitions') && dv.includes('Activity'));
    assert.ok(st.includes('.cm-split') && st.includes('.tv-cm-t'));
    assert.ok(fih.includes('TVPartitionStore?.saveBars') && fih.includes('_isBaseTf') && fih.includes('derivedBars'));
    assert.ok(fa.includes('if(!window.TVBarCache)'));
});

test('FyersIndusHistory returns derived 5m bars in memory without persisting them to TVBarCache or TVPartitionStore', async () => {
    const vm = require('node:vm');
    const nowSec = Math.floor(Date.now() / 1000);
    const saved = [], recorded = [], v3Saved = [];
    const jwt = `e30.${Buffer.from(JSON.stringify({ account_status: 'ACTIVE', at_hash: 'gAAA_DRV', exp: nowSec + 7200 })).toString('base64url')}.sig`;
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        URL, URLSearchParams,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        TVCacheHub: HUB,
        TVBarCache: {
            canonResolution: (r) => String(r),
            getResolutionIntervalSec: () => 300,
            readBars: async () => ({ bars: [], allBars: [], ranges: [], updatedAt: 0 }),
            findUncoveredGaps: (_r, f, t) => [{ from: f, to: t }],
            saveBars: async (...args) => { saved.push(args); },
            recordCallAttempt: async (...args) => { recorded.push(args); },
        },
        TVPartitionStore: { saveBars: async (...args) => { v3Saved.push(args); } },
        MT5API: { getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: 'k' }), getReqHeaders: () => ({ 'X-Bridge-Key': 'k' }) },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 7200 }],
            getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 7200 }),
            isWebuiExpired: () => false, isRefreshExpired: () => false,
            getHistory: async () => [], getDeepHistory: async () => ({ data: [], hadError: true }),
        },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ s: 'ok', candles: [[nowSec - 1800, 25000, 25020, 24990, 25010, 100]] }) }),
        setTimeout, clearTimeout, console,
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync('public/features/fyers_indus_history.js', 'utf8'), sb);
    const out = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 3600, nowSec - 60);
    assert.equal(out.data.length, 1);
    assert.equal(out.data[0].close, 25010);
    assert.equal(saved.length, 0);
    assert.equal(recorded.length, 0);
    assert.equal(v3Saved.length, 0);
});

test('Re-dl avoids destructive resetSeriesCoverage, run_cache falls back to listAllCaches, and sealed v3 fills false prefix gaps', async () => {
    const rcaSrc = fs.readFileSync('public/features/indicator_strategy/range_cache_actions.js', 'utf8');
    const rcbSrc = fs.readFileSync('public/features/indicator_strategy/range_cache_bar.js', 'utf8');
    const uiSrc = fs.readFileSync('public/features/cache_manager/ui.js', 'utf8');
    assert.ok(!rcaSrc.includes('bc.resetSeriesCoverage('), 'runFetchRange must never pre-wipe meta.ranges');
    assert.ok(rcaSrc.includes('bypassCacheRead: Boolean(forceRefresh)') && rcaSrc.includes('noGapSplit: Boolean(forceRefresh)'));
    assert.ok(rcbSrc.includes('Full Rerun Needed') && rcbSrc.includes('Settings Changed · Rerun') && rcbSrc.includes('replace(/\\s*\\(Paper:[\\s\\S]*$/i'));
    assert.ok(uiSrc.includes('bypassCacheRead: Boolean(forceRefresh)') && uiSrc.includes('fromSec: nowSec - 30 * 86400'));

    const RC = require('../public/features/indicator_strategy/run_cache.js');
    const qSig = await RC.getQuickCacheSig({
        listAllCaches: async () => [{ broker: 'MT5@5ERS', symbol: 'XAUUSD', res: '1', barCount: 7174618, latestMs: 1798137000000 }],
    }, 'XAUUSD', '5', 'MT5@5ERS');
    assert.ok(qSig && qSig.barCount === 7174618 && qSig.broker === 'MT5@5ERS');

    globalThis.TVBarCache = {
        listAllCaches: async () => [{
            key: 'MT5@5ERS:XAUUSD::1', broker: 'MT5@5ERS', symbol: 'XAUUSD', res: '1', tier: 'intraday',
            barCount: 7144783, compressedBytes: 90000000, earliestMs: Date.UTC(2004, 5, 11), latestMs: Date.UTC(2026, 11, 24),
            ranges: [{ start: Math.floor(Date.UTC(2026, 10, 24) / 1000), end: Math.floor(Date.UTC(2026, 11, 24) / 1000) }],
            internalGaps: [{ from: Math.floor(Date.UTC(2004, 5, 11) / 1000), to: Math.floor(Date.UTC(2026, 10, 24) / 1000) }],
            failedSpans: [], updatedAt: 100,
        }],
    };
    globalThis.TVPartitionStore = {
        listManifests: async () => [{
            key: 'MT5@5ERS:XAUUSD::1', broker: 'MT5@5ERS', symbol: 'XAUUSD', res: '1', policy: 'yearly', storage: 'opfs', updatedAt: 200,
            partitions: {
                '2004': { bars: 100000, bytes: 1000000, min_ms: Date.UTC(2004, 5, 11), max_ms: Date.UTC(2004, 11, 30, 23, 59), state: 'sealed' },
                '2005': { bars: 300000, bytes: 3000000, min_ms: Date.UTC(2005, 0, 3), max_ms: Date.UTC(2005, 11, 30, 23, 59), state: 'sealed' },
                '2026': { bars: 345000, bytes: 5000000, min_ms: Date.UTC(2026, 0, 1), max_ms: Date.UTC(2026, 11, 24), state: 'open' },
            },
        }],
        summarizeManifest: () => ({ partCount: 3, sealedCount: 2, openCount: 1, bars: 745000, bytes: 9000000, minMs: Date.UTC(2004, 5, 11), maxMs: Date.UTC(2026, 11, 24), policy: 'yearly', storage: 'opfs' }),
    };
    try {
        const list = await HUB.listUnifiedSeries();
        const x = list.find((it) => it.key === 'MT5@5ERS:XAUUSD::1');
        // Zero false New Year's weekend gap between sealed 2004 and sealed 2005!
        assert.equal(x.internalGaps.length, 1);
        assert.ok(x.internalGaps[0].from >= Math.floor(Date.UTC(2005, 11, 31) / 1000));
    } finally {
        delete globalThis.TVBarCache;
        delete globalThis.TVPartitionStore;
    }
});

test('listUnifiedSeries clears stale covered and pre-inception failedSpans while keeping real uncovered ones', async () => {
    const startSec = Math.floor(Date.UTC(2013, 10, 14) / 1000);
    globalThis.TVBarCache = {
        listAllCaches: async () => [{
            key: 'MT5@5ERS:BTCUSD::1', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '1',
            barCount: 100000, compressedBytes: 1000000, earliestMs: startSec * 1000, latestMs: Date.UTC(2026, 11, 24),
            spanStartSec: startSec, spanEndSec: Math.floor(Date.UTC(2026, 11, 24) / 1000), ranges: [],
            internalGaps: [],
            failedSpans: [
                { from: Math.floor(Date.UTC(2006, 11, 30) / 1000), to: Math.floor(Date.UTC(2013, 5, 10) / 1000) },
                { from: Math.floor(Date.UTC(2013, 5, 17) / 1000), to: Math.floor(Date.UTC(2014, 5, 10) / 1000) },
                { from: Math.floor(Date.UTC(2026, 7, 26) / 1000), to: Math.floor(Date.UTC(2026, 8, 30) / 1000) },
                { from: Math.floor(Date.UTC(2018, 0, 1) / 1000), to: Math.floor(Date.UTC(2018, 5, 1) / 1000), error: 'real_missing' },
            ],
        }],
    };
    globalThis.TVPartitionStore = {
        listManifests: async () => [{
            key: 'MT5@5ERS:BTCUSD::1', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '1', policy: 'yearly', storage: 'opfs', updatedAt: 200,
            partitions: {
                '2013': { bars: 48, bytes: 3000, state: 'sealed' },
                '2014': { bars: 365, bytes: 6000, state: 'sealed' },
                '2026': { bars: 507000, bytes: 7900000, min_ms: Date.UTC(2026, 0, 1), max_ms: Date.UTC(2026, 11, 24), state: 'open' },
            },
        }],
        summarizeManifest: () => ({ partCount: 3, sealedCount: 2, openCount: 1, bars: 507413, bytes: 7909000, minMs: startSec * 1000, maxMs: Date.UTC(2026, 11, 24), policy: 'yearly', storage: 'opfs' }),
    };
    try {
        const list = await HUB.listUnifiedSeries();
        const b = list.find((it) => it.key === 'MT5@5ERS:BTCUSD::1');
        assert.equal(b.failedSpans.length, 1);
        assert.equal(b.failedSpans[0].error, 'real_missing');
    } finally {
        delete globalThis.TVBarCache;
        delete globalThis.TVPartitionStore;
    }
});

test('verifyPartitionRangeMeta restores contiguous OPFS range meta and surfaces real sub-gaps', async () => {
    const restoredCalls = [];
    const baseMs = Date.UTC(2026, 0, 1, 0, 0);
    globalThis.TVBarCache = {
        makeSeriesKey: (b, s, r) => `${b}:${s}::${r}`,
        getMeta: async () => ({ key: 'MT5@5ERS:XAUUSD::1', ranges: [] }),
        saveBars: async (...args) => { restoredCalls.push(args); },
    };
    globalThis.TVPartitionStore = {
        getManifest: async () => ({ partitions: { '2026': { state: 'open' } } }),
        readBars: async () => ({
            bars: [
                { time: baseMs },
                { time: baseMs + 2 * 86400000 },
                { time: baseMs + 4 * 86400000 },
            ],
        }),
    };
    try {
        const okRes = await HUB.verifyPartitionRangeMeta('MT5@5ERS', 'XAUUSD', '1', baseMs / 1000, (baseMs + 4 * 86400000) / 1000);
        assert.equal(okRes.verified, true);
        assert.equal(restoredCalls.length, 1);

        globalThis.TVPartitionStore.readBars = async () => ({
            bars: [
                { time: baseMs },
                { time: baseMs + 10 * 86400000 },
            ],
        });
        const gapRes = await HUB.verifyPartitionRangeMeta('MT5@5ERS', 'XAUUSD', '1', baseMs / 1000, (baseMs + 10 * 86400000) / 1000);
        assert.equal(gapRes.verified, false);
        assert.equal(gapRes.subGaps.length, 1);
    } finally {
        delete globalThis.TVBarCache;
        delete globalThis.TVPartitionStore;
    }
});
