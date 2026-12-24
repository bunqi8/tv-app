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
            { key: 'MT5@5ERS:XAUUSD::1', broker: 'MT5@5ERS', symbol: 'XAUUSD', res: '1', tier: 'intraday', barCount: 7144783, deltaBars: 1000, compressedBytes: 90000000, earliestMs: Date.UTC(2004, 5, 11), latestMs: Date.UTC(2026, 11, 24), spanStartSec: Math.floor(Date.UTC(2026, 10, 24) / 1000), spanEndSec: Math.floor(Date.UTC(2026, 11, 24) / 1000), internalGaps: [], failedSpans: [], updatedAt: 200 },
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
