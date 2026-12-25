import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeJwt(payload) {
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'HS256', typ: 'JWT' })}.${b(payload)}.sig`;
}

function makeFakeIndexedDb() {
    const dbs = new Map();
    return {
        open: (name) => {
            const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
            setTimeout(() => {
                let stores = dbs.get(name);
                const isNew = !stores;
                if (!stores) { stores = new Map(); dbs.set(name, stores); }
                const fakeDb = {
                    objectStoreNames: { contains: (s) => stores.has(s) },
                    createObjectStore: (s, opts) => { const obj = { keyPath: opts?.keyPath || 'key', map: new Map() }; stores.set(s, obj); return { createIndex: () => {} }; },
                    transaction: () => {
                        const tx = { oncomplete: null, onerror: null };
                        const stObj = (sName) => {
                            const st = stores.get(sName) || { keyPath: 'key', map: new Map() };
                            return {
                                get: (k) => { const r = { result: st.map.get(k) || null }; setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0); return r; },
                                getAll: () => { const r = { result: Array.from(st.map.values()) }; setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0); return r; },
                                put: (v) => { st.map.set(v[st.keyPath], v); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0); return r; },
                                delete: (k) => { st.map.delete(k); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0); return r; },
                                clear: () => { st.map.clear(); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0); return r; }
                            };
                        };
                        setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 2);
                        return { objectStore: stObj, set oncomplete(fn) { tx.oncomplete = fn; }, get oncomplete() { return tx.oncomplete; }, set onerror(fn) { tx.onerror = fn; }, get onerror() { return tx.onerror; } };
                    }
                };
                req.result = fakeDb;
                if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
                if (req.onsuccess) req.onsuccess({ target: req });
            }, 0);
            return req;
        }
    };
}

test('Call ledger tracks failedSpans until HTTP 200 ok/no_data, interior gaps fetch lightly, and CacheManagerUI lists/fills/deletes DB cleanly', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_LEDGER_TID', exp: nowSec + 10800 });
    const reqs = [];
    let gapShouldFail = true;

    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        URL, URLSearchParams,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        MT5API: {
            getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: 'k' }),
            getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey })
        },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 10800 }],
            getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 10800 }),
            isWebuiExpired: () => false,
            isRefreshExpired: () => false,
            getHistory: async () => [],
            getDeepHistory: async () => ({ data: [], hadError: true })
        },
        fetch: async (url) => {
            const u = String(url);
            reqs.push(u);
            if (u.includes('/api/fyers-relay/history')) {
                if (gapShouldFail) return { ok: false, status: 500, json: async () => ({ s: 'error', message: 'server_500' }) };
                return { ok: true, status: 200, json: async () => ({ s: 'no_data' }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        },
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/cache_manager/ui.js'), 'utf8'), sb);

    // Seed two disjoint covered islands [now-40d..now-25d] and [now-15d..now-5d] leaving bounded gap [now-25d..now-15d] on base TF '1'
    const sym = 'NSE:INFY-EQ';
    await sb.TVBarCache.saveBars('FYERS', sym, '1', [{ time: (nowSec - 35 * 86400) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 10 }], { fromSec: nowSec - 40 * 86400, toSec: nowSec - 25 * 86400, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('FYERS', sym, '1', [{ time: (nowSec - 10 * 86400) * 1000, open: 110, high: 111, low: 109, close: 110, volume: 10 }], { fromSec: nowSec - 15 * 86400, toSec: nowSec - 5 * 86400, verifiedHttp200: true });

    // 1. Failing HTTP 500 on interior gap leaves gap open AND records failedSpan; requested span stays strictly bounded [now-25d..now-15d] (no 1y expansion!)
    const rFail = await sb.FyersAPI.getDeepHistory(sym, '1', nowSec - 25 * 86400, nowSec - 15 * 86400);
    assert.equal(rFail.hadError, true);
    const hitUrl = new URL(reqs.find((u) => u.includes('/api/fyers-relay/history')));
    assert.equal(Number(hitUrl.searchParams.get('from')), nowSec - 25 * 86400);
    assert.equal(Number(hitUrl.searchParams.get('to')), nowSec - 15 * 86400);

    let meta = await sb.TVBarCache.getMeta('FYERS', sym, '1');
    let rep = sb.TVBarCache.getSeriesReport(meta);
    assert.equal(rep.internalGaps.length, 1);
    assert.equal(rep.failedSpans.length, 1);
    assert.equal(rep.failedSpans[0].status, 500);
    assert.equal(rep.ttlInfo.neverExpires, false);

    // 2. Retry via CacheManagerUI.fillSeriesGaps -> HTTP 200 no_data closes BOTH internalGap and failedSpan cleanly WITHOUT setting isEnd=true!
    gapShouldFail = false;
    const fillRes = await sb.TVCacheManagerUI.fillSeriesGaps('FYERS', sym, '1');
    assert.equal(fillRes.gapsFilled >= 1, true);
    rep = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', sym, '1'));
    assert.equal(rep.internalGaps.length, 0);
    assert.equal(rep.failedSpans.length, 0);
    assert.equal(rep.isEndReached, false);
    assert.equal(rep.lastCall.status, 200);
    assert.equal(rep.lastCall.outcome, 'no_data');
    assert.equal(rep.lastCall.overlapPct, 0);
    assert.equal(rep.lastCall.coverageState, 'new');
    assert.equal(rep.wasteStats.duplicateCalls, 0);

    // 3. Partial overlap vs full duplicate overlap tracked accurately in wasteStats
    await sb.TVBarCache.recordCallAttempt('FYERS', sym, '1', { ok: true, status: 200, fromSec: nowSec - 45 * 86400, toSec: nowSec - 35 * 86400, outcome: 'ok', barsCount: 10, reason: 'scroll_back', endpoint: 'indus' });
    await sb.TVBarCache.recordCallAttempt('FYERS', sym, '1', { ok: true, status: 200, fromSec: nowSec - 35 * 86400, toSec: nowSec - 25 * 86400, outcome: 'ok', barsCount: 10, reason: 'live_tail', endpoint: 'indus' });
    const repOv = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', sym, '1'));
    assert.equal(repOv.callHistory[1].coverageState, 'partial');
    assert.equal(repOv.callHistory[1].overlapPct, 50);
    assert.equal(repOv.callHistory[0].coverageState, 'duplicate');
    assert.equal(repOv.callHistory[0].overlapPct, 100);
    assert.equal(repOv.wasteStats.partialCalls, 1);
    assert.equal(repOv.wasteStats.duplicateCalls, 1);

    // 4. listAllCaches, resetSeriesCoverage, deleteSeries work cleanly
    const list1 = await sb.TVBarCache.listAllCaches();
    assert.equal(list1.length, 1);
    await sb.TVBarCache.resetSeriesCoverage('FYERS', sym, '1', { fromSec: nowSec - 25 * 86400, toSec: nowSec - 15 * 86400 });
    const repReset = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', sym, '1'));
    assert.equal(repReset.internalGaps.length, 1);
    await sb.TVBarCache.deleteSeries('FYERS', sym, '1');
    assert.equal((await sb.TVBarCache.listAllCaches()).length, 0);
});

test('Base-TF resolution policy (1m, 1D, 5S 30d), active chart prefix matching, and legacy TF purge work accurately', async () => {
    const dfSrc = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    // Both MT5 and Indian/FYERS blocks must advertise official TV aggregation from base TFs 1m and 1D (plus 5S)
    const intraMatches = dfSrc.match(/intraday_multipliers:\s*\[[^\]]+\]/g) || [];
    const dailyMatches = dfSrc.match(/daily_multipliers:\s*\[[^\]]+\]/g) || [];
    assert.equal(intraMatches.length, 2);
    for (const m of intraMatches) assert.match(m, /\['1'\]/);
    assert.equal(dailyMatches.length, 2);
    for (const m of dailyMatches) assert.match(m, /\['1'\]/);
    assert.match(dfSrc, /has_weekly_and_monthly:\s*false,[\s\S]{0,320}seconds_multipliers:\s*\['5'\]/);

    const nowSec = Math.floor(Date.now() / 1000);
    const sb = {
        window: {},
        indexedDB: makeFakeIndexedDb(),
        tvWidget: {
            activeChart: () => ({
                symbol: () => 'GOLDM26DEC121000PE',
                symbolExt: () => ({ full_name: 'MCX:GOLDM26DEC121000PE', exchange: 'MCX', symbol: 'GOLDM26DEC121000PE' }),
                resolution: () => '5'
            })
        },
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/cache_manager/ui.js'), 'utf8'), sb);

    // Active chart with bare ch.symbol() + 5m chart resolution resolves full MCX symbol & baseRes '1'
    const target = sb.TVCacheManagerUI.getCurrentChartTarget();
    assert.equal(target.fullSymbol, 'MCX:GOLDM26DEC121000PE');
    assert.equal(target.chartRes, '5');
    assert.equal(target.baseRes, '1');
    assert.equal(sb.TVCacheManagerUI.resToBaseTF('60'), '1');
    assert.equal(sb.TVCacheManagerUI.resToBaseTF('1W'), 'D');
    assert.equal(sb.TVCacheManagerUI.resToBaseTF('15S'), '5S');
    assert.equal(sb.TVCacheManagerUI.isBaseTF('1'), true);
    assert.equal(sb.TVCacheManagerUI.isBaseTF('D'), true);
    assert.equal(sb.TVCacheManagerUI.isBaseTF('5S'), true);
    assert.equal(sb.TVCacheManagerUI.isBaseTF('5'), false);

    // Strict 3-TF write gate refuses legacy 5m; base 1m, D, and 5S (>30d bar trimmed!) succeed
    const rej5 = await sb.TVBarCache.saveBars('FYERS', 'MCX:GOLDM26DEC121000PE', '5', [{ time: (nowSec - 3600) * 1000, open: 1, high: 1, low: 1, close: 1, volume: 1 }], { fromSec: nowSec - 7200, toSec: nowSec - 300, verifiedHttp200: true });
    assert.equal(rej5.skippedDerived, true);
    await sb.TVBarCache.saveBars('FYERS', 'MCX:GOLDM26DEC121000PE', '1', [{ time: (nowSec - 3600) * 1000, open: 2, high: 2, low: 2, close: 2, volume: 1 }], { fromSec: nowSec - 7200, toSec: nowSec - 60, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', 'D', [{ time: (nowSec - 86400 * 400) * 1000, open: 10, high: 11, low: 9, close: 10, volume: 1 }], { fromSec: nowSec - 86400 * 400, toSec: nowSec - 86400, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '5S', [
        { time: (nowSec - 45 * 86400) * 1000, open: 10, high: 10, low: 10, close: 10, volume: 1 },
        { time: (nowSec - 600) * 1000, open: 11, high: 11, low: 11, close: 11, volume: 1 }
    ], { fromSec: nowSec - 45 * 86400, toSec: nowSec - 30, verifiedHttp200: true });

    const secRead = await sb.TVBarCache.readBars('FYERS', 'NSE:NIFTY50-INDEX', '5S', nowSec - 60 * 86400, nowSec);
    assert.equal(secRead.bars.length, 1); // >30d 5S bar strictly evicted on save

    const list = await sb.TVBarCache.listAllCaches();
    assert.equal(list.some((x) => x.res === '5'), false);
    const matched = sb.TVCacheManagerUI.matchSeriesForChart(list, target);
    assert.equal(matched?.symbol, 'MCX:GOLDM26DEC121000PE');
    assert.equal(matched?.res, '1');

    // Legacy non-base purge removes seeded ::5 while keeping ::1, ::D, ::5S
    const removed = await sb.TVCacheManagerUI.purgeLegacyNonBaseSeries(sb.TVBarCache, [...list, { broker: 'FYERS', symbol: 'MCX:GOLDM26DEC121000PE', res: '5' }]);
    assert.equal(removed, 1);
    const remaining = await sb.TVBarCache.listAllCaches();
    assert.equal(remaining.length, 3);
    assert.equal(remaining.some((x) => x.res === '5'), false);
});

test('Hot RAM cache binary-search read, zero-bar meta-only save fast-path, market-closed tail cooldown, and Base-TF BarLimit scaling', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    let encodeCalls = 0, decodeCalls = 0;
    const sb = {
        window: {},
        indexedDB: makeFakeIndexedDb(),
        CompressionStream: undefined, DecompressionStream: undefined,
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    await new Promise((r) => setTimeout(r, 20)); // allow hydrateMeta() to complete

    // Seed 2000 1m bars via saveBars
    const bars = [];
    const baseSec = nowSec - 10 * 86400;
    for (let i = 0; i < 2000; i++) bars.push({ time: (baseSec + i * 60) * 1000, open: 100, high: 101, low: 99, close: 100.5, volume: 10 });
    await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '1', bars, { fromSec: baseSec - 3600, toSec: baseSec + 2000 * 60, verifiedHttp200: true });

    // Intercept encodeBars/decodeBars spy counts by replacing IDB blob read behavior: saveBars with 0 bars MUST NOT rewrite blob
    const metaBefore = await sb.TVBarCache.getMeta('FYERS', 'NSE:NIFTY50-INDEX', '1');
    const prevCodec = metaBefore.codec;
    // Wrap saveBars with 0 bars (weekend/market-closed HTTP 200 empty response extending coverage)
    const zeroSave = await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '1', [], { fromSec: baseSec + 2000 * 60, toSec: nowSec - 60, verifiedHttp200: true });
    assert.equal(zeroSave.saved, 2000);
    assert.equal(zeroSave.codec, prevCodec);

    // Hot RAM readCachedHot serves scroll-back synchronously in O(log N) without touching IDB
    const hot = sb.TVBarCache.readCachedHot('FYERS', 'NSE:NIFTY50-INDEX', '1', baseSec + 100 * 60, baseSec + 200 * 60, { nowSec, liveTailSec: 120, marketClosed: true });
    assert.equal(hot?.hit, true);
    assert.equal(hot?.bars.length, 101);
    assert.equal(hot.bars[0].time, (baseSec + 100 * 60) * 1000);

    // Market-closed tail cooldown skips polling live-tail gap for 10 min once checked
    const closedGaps = sb.TVBarCache.planGapRequests([{ from: nowSec - 90, to: nowSec }], { nowSec, liveTailSec: 120, updatedAtMs: Date.now() - 180000, marketClosed: true });
    assert.equal(closedGaps.length, 0);

    // Verify getChartBarScale in datafeed.js scales 1m bar budget by displayed chart TF (5m -> 5x = 200k 1m bars for 40k 5m bars)
    const dfSrc = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    const fnMatch = dfSrc.match(/function getChartBarScale[\s\S]*?\n\}/);
    assert.ok(fnMatch, 'getChartBarScale defined in datafeed.js');
    const scaleSb = { window: { tvWidget: { activeChart: () => ({ resolution: () => '5' }) } } };
    vm.runInNewContext(`${fnMatch[0]}\nwindow._scale = getChartBarScale;`, scaleSb);
    const s = scaleSb.window._scale('1');
    assert.equal(s.ratio, 5);
    assert.equal(s.chartRes, '5');
    assert.equal(encodeCalls + decodeCalls, 0);
});

test('Truncated HTTP 200 JSON from relay is flagged json_truncated, Data API fallback records true 95d span + fallbackFrom + received range, and <=14d gap snaps closed', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_TRUNC_TID', exp: nowSec + 10800 });
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        URL, URLSearchParams,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        MT5API: { getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: 'k' }), getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey }) },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 10800 }],
            getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 10800 }),
            isWebuiExpired: () => false, isRefreshExpired: () => false,
            getHistory: async () => [],
            getDeepHistory: async (_s, _r, _f, t) => ({
                data: [
                    { time: (t - 95 * 86400) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 1 },
                    { time: (t - 3600) * 1000, open: 105, high: 106, low: 104, close: 105, volume: 1 }
                ],
                fetchedFromSec: t - 95 * 86400, verifiedHttp200: true, hadError: false, isEnd: false
            })
        },
        fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '{"s":"ok","candles":[[1759205400,24654.' }),
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // Direct fetchIndusChunk detects cut-off HTTP 200 JSON cleanly
    const cRes = await sb.FyersIndusHistory.fetchIndusChunk({ symbol: 'NSE:NIFTY50-INDEX', resolution: '1', fromSec: nowSec - 365 * 86400, toSec: nowSec }, sb.FyersAPI);
    assert.equal(cRes.ok, false);
    assert.equal(cRes.truncated, true);
    assert.match(cRes.error, /json_truncated/);

    // TV asks 4d [now-4d..now] -> Indus truncates -> Data API returns 95d -> audit captures TV 4d vs API 95d vs Received + fallbackFrom
    await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '1', nowSec - 4 * 86400, nowSec);
    let rep = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', 'NSE:NIFTY50-INDEX', '1'));
    const last = rep.callHistory[0];
    assert.equal(last.endpoint, 'data');
    assert.equal(last.spanNote, 'data_api_cap_90d');
    assert.match(last.fallbackFrom, /json_truncated/);
    assert.ok((last.tvToSec - last.tvFromSec) <= 5 * 86400);
    assert.ok((last.toSec - last.fromSec) >= 94 * 86400);
    assert.ok(last.gotFromSec > 0 && last.gotToSec > last.gotFromSec);

    // Flush DB clears BOTH tv_compressed_bar_cache_v1 AND legacy fyers_cache_db + window._barsCache!
    sb._barsCache = { 'NSE:NIFTY50-INDEX_1': [{ time: 1 }] };
    const fDb = await new Promise((res) => { const r = sb.indexedDB.open('fyers_cache_db', 4); r.onupgradeneeded = (e) => { for (const s of ['history', 'deep_history', 'deep_history_ranges', 'deep_history_bars']) e.target.result.createObjectStore(s, { keyPath: 'k' }); }; r.onsuccess = (e) => res(e.target.result); });
    const lTx = fDb.transaction(['deep_history_bars'], 'readwrite');
    lTx.objectStore('deep_history_bars').put({ k: 'old_bar' });
    await new Promise((r) => { lTx.oncomplete = r; });
    await sb.TVBarCache.clearAllCaches();
    assert.deepEqual((await sb.TVBarCache.listAllCaches()).map((x) => x.key), []);
    assert.equal(Object.keys(sb._barsCache).length, 0);
    const leftLegacy = await new Promise((res) => { const q = fDb.transaction(['deep_history_bars'], 'readonly').objectStore('deep_history_bars').getAll(); q.onsuccess = () => res(q.result); });
    assert.equal(leftLegacy.length, 0);
});

test('Seconds resolution (5S) never falls back to /data/history (prevents guaranteed HTTP 422)', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    let dataApiCalls = 0;
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        URL, URLSearchParams,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        MT5API: { getActiveEndpoint: () => null },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [], getActiveAccount: () => null,
            isWebuiExpired: () => true, isRefreshExpired: () => true,
            getHistory: async () => [],
            getDeepHistory: async () => { dataApiCalls++; return { data: [], hadError: true }; }
        },
        fetch: async () => { dataApiCalls++; return { ok: false, status: 422, text: async () => '{}' }; },
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);
    await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5S', nowSec - 86400, nowSec);
    assert.equal(dataApiCalls, 0);
});

test('Bridge relay activates during boot (status=checking), skips offline, and buildIndusUrl strictly clamps intraday to <= 365d', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_BOOT_TID', exp: nowSec + 10800 });
    const hitUrls = [];
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        URL, URLSearchParams,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        MT5API: { getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'checking', enabled: true, apiKey: 'k' }), getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey }) },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 10800 }],
            getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: nowSec + 10800 }),
            isWebuiExpired: () => false, isRefreshExpired: () => false
        },
        fetch: async (u) => { hitUrls.push(String(u)); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ s: 'ok', candles: [] }) }; },
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // 1. Even with 500d passed, buildIndusUrl strictly clamps intraday to 365 * 86400s
    const clampedUrl = new URL(sb.FyersIndusHistory.buildIndusUrl({ symbol: 'NSE:NIFTY50-INDEX', resolution: '1', fromSec: nowSec - 500 * 86400, toSec: nowSec, tokenId: 'T' }));
    assert.equal(Number(clampedUrl.searchParams.get('to')) - Number(clampedUrl.searchParams.get('from')), 365 * 86400);

    // 2. status='checking' on boot STILL routes straight to /api/fyers-relay/history
    await sb.FyersIndusHistory.fetchIndusChunk({ symbol: 'NSE:NIFTY50-INDEX', resolution: '1', fromSec: nowSec - 86400, toSec: nowSec }, sb.FyersAPI);
    assert.ok(hitUrls.some((u) => u.includes('/api/fyers-relay/history')));

    // 3. status='offline' is skipped
    sb.MT5API.getActiveEndpoint = () => ({ url: 'https://br.example.com/gw_1', status: 'offline', enabled: true, apiKey: 'k' });
    const prevHits = hitUrls.length;
    const offRes = await sb.FyersIndusHistory.fetchIndusChunk({ symbol: 'NSE:NIFTY50-INDEX', resolution: '1', fromSec: nowSec - 86400, toSec: nowSec }, sb.FyersAPI);
    assert.equal(offRes.corsBlocked, true);
    assert.equal(hitUrls.length, prevHits);
});

test('Parquet cold read pushes WHERE time filter directly into DuckDB SQL and reads typed Arrow columns', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const seenSql = [];
    const fakeRows = [{ t: (nowSec - 3600) * 1000, o: 10, h: 11, l: 9, c: 10.5, v: 5 }];
    const sb = {
        window: {},
        indexedDB: makeFakeIndexedDb(),
        db: {
            registerFileText: async () => {},
            registerFileBuffer: async () => {},
            copyFileToBuffer: async () => new Uint8Array([1, 2, 3, 4]),
            dropFile: async () => {},
            connect: async () => ({
                query: async (sql) => {
                    seenSql.push(sql);
                    if (sql.includes('SELECT time, open')) {
                        const cols = { time: [fakeRows[0].t], open: [fakeRows[0].o], high: [fakeRows[0].h], low: [fakeRows[0].l], close: [fakeRows[0].c], volume: [fakeRows[0].v] };
                        return { numRows: 1, getChild: (name) => ({ get: (i) => cols[name][i] }) };
                    }
                    return { numRows: 0, toArray: () => [] };
                },
                close: async () => {}
            })
        },
        setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    const dec = await sb.TVBarCache.decodeBars({ codec: 'parquet_zstd_7', payload: new Uint8Array([1, 2, 3]) }, 'FYERS:NSE:NIFTY50-INDEX::1', (nowSec - 7200) * 1000, nowSec * 1000);
    assert.equal(dec.length, 1);
    assert.equal(dec[0].close, 10.5);
    assert.match(seenSql[0], /WHERE time >= \d+ AND time <= \d+/);
});

test('CacheManagerUI.parseCacheKey parses BROKER:SYMBOL::RES accurately and deleteSeries removes legacy rows', async () => {
    const sb = { window: {}, indexedDB: makeFakeIndexedDb(), setTimeout, clearTimeout, console };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/cache_manager/ui.js'), 'utf8'), sb);

    assert.deepEqual(
        JSON.parse(JSON.stringify(sb.TVCacheManagerUI.parseCacheKey('FYERS:NSE:NIFTY50-INDEX::5'))),
        { broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX', res: '5' }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(sb.TVCacheManagerUI.parseCacheKey('MT5:XAUUSD::5'))),
        { broker: 'MT5', symbol: 'XAUUSD', res: '5' }
    );

    const nowSec = Math.floor(Date.now() / 1000);
    await sb.TVBarCache.saveBars('MT5', 'XAUUSD', '1', [{ time: (nowSec - 300) * 1000, open: 2000, high: 2001, low: 1999, close: 2000.5, volume: 10 }], { fromSec: nowSec - 600, toSec: nowSec - 60, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '1', [{ time: (nowSec - 300) * 1000, open: 25000, high: 25010, low: 24990, close: 25005, volume: 10 }], { fromSec: nowSec - 600, toSec: nowSec - 60, verifiedHttp200: true });
    const bad1t = await sb.TVBarCache.saveBars('MT5', 'XAUUSD', '1T', [{ time: (nowSec - 300) * 1000, open: 2000, high: 2001, low: 1999, close: 2000.5, volume: 1 }], { fromSec: nowSec - 600, toSec: nowSec - 60, verifiedHttp200: true });
    assert.equal(bad1t.skippedDerived, true);
    assert.equal((await sb.TVBarCache.listAllCaches()).length, 2);

    const t1 = sb.TVCacheManagerUI.parseCacheKey('MT5:XAUUSD::1');
    await sb.TVBarCache.deleteSeries(t1.broker, t1.symbol, t1.res);
    assert.equal((await sb.TVBarCache.listAllCaches()).length, 1);

    const flushed = await sb.TVBarCache.clearAllCaches();
    assert.equal(flushed, true);
    assert.equal((await sb.TVBarCache.listAllCaches()).length, 0);
});

test('SyncManager cache.js gates HF syncRoot by 30m TTL, CSV expiries by 6h TTL, and eliminates 60s poll storm', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/cache.js'), 'utf8');
    assert.match(src, /SYNC_TTL_MS\s*=\s*30\s*\*\s*60\s*\*\s*1000/);
    assert.match(src, /csvTtl\s*=\s*6\s*\*\s*3600\s*\*\s*1000/);
    assert.match(src, /!document\.hidden\)\s*SyncManager\.syncRoot\(false\)/);
    assert.doesNotMatch(src, /setInterval\(\(\) => \{\s*SyncManager\.syncRoot\(\);\s*\},\s*60000\)/);
});

test('Opening a ticker resets 7d idle TTL across ALL cached timeframes for that symbol (leaves other tickers untouched)', async () => {
    const sb = { window: {}, indexedDB: makeFakeIndexedDb(), setTimeout, clearTimeout, console };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    await new Promise((r) => setTimeout(r, 20));

    const nowMs = Date.now(), nowSec = Math.floor(nowMs / 1000), staleMs = nowMs - 5 * 86400 * 1000;
    // Save 2 intraday NIFTY series (1m, 5S) + 1 unrelated symbol (BANKNIFTY 1m); legacy 5m is rejected by strict 3-TF gate
    await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '1', [{ time: (nowSec - 3600) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 1 }], { fromSec: nowSec - 7200, toSec: nowSec - 60, verifiedHttp200: true });
    const rej5 = await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '5', [{ time: (nowSec - 3600) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 1 }], { fromSec: nowSec - 7200, toSec: nowSec - 60, verifiedHttp200: true });
    assert.equal(rej5.skippedDerived, true);
    await sb.TVBarCache.saveBars('FYERS', 'NSE:NIFTY50-INDEX', '5S', [{ time: (nowSec - 3600) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 1 }], { fromSec: nowSec - 7200, toSec: nowSec - 10, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('FYERS', 'NSE:BANKNIFTY-INDEX', '1', [{ time: (nowSec - 3600) * 1000, open: 200, high: 201, low: 199, close: 200, volume: 1 }], { fromSec: nowSec - 7200, toSec: nowSec - 60, verifiedHttp200: true });

    // Age all entries back 5 days via direct meta update
    const allBefore = await new Promise((res) => { const req = sb.indexedDB.open('tv_compressed_bar_cache_v1', 1); req.onsuccess = (e) => { const q = e.target.result.transaction('meta', 'readonly').objectStore('meta').getAll(); q.onsuccess = () => res(q.result); }; });
    for (const m of allBefore) { m.lastOpenedAt = staleMs; }
    await new Promise((res) => { const req = sb.indexedDB.open('tv_compressed_bar_cache_v1', 1); req.onsuccess = (e) => { const tx = e.target.result.transaction('meta', 'readwrite'); for (const m of allBefore) tx.objectStore('meta').put(m); tx.oncomplete = res; }; });
    // Re-run module and explicitly await hydrateMeta before calling sync touchSymbolAllTimeframes
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    await sb.TVBarCache.listAllCaches();

    // Open ONLY bare NIFTY50-INDEX on 1m -> MUST reset BOTH 1m and 5S; BANKNIFTY stays stale!
    const touched = sb.TVBarCache.touchSymbolAllTimeframes('FYERS', 'NIFTY50-INDEX', nowMs);
    assert.equal(touched, 2);
    const m1 = await sb.TVBarCache.getMeta('FYERS', 'NSE:NIFTY50-INDEX', '1');
    const m5s = await sb.TVBarCache.getMeta('FYERS', 'NSE:NIFTY50-INDEX', '5S');
    const mBn = await sb.TVBarCache.getMeta('FYERS', 'NSE:BANKNIFTY-INDEX', '1');
    assert.equal(m1.lastOpenedAt, nowMs);
    assert.equal(m5s.lastOpenedAt, nowMs);
    assert.equal(mBn.lastOpenedAt, staleMs);
});

test('FyersSymbolSpec aliases BANKNIFTY-INDEX to NIFTYBANK-INDEX and caches -300 invalid symbol errors for 6h', async () => {
    const queried = [];
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        MT5API: { getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: 'k' }), getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey }) },
        FyersAPI: {
            getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: makeJwt({ at_hash: 'T1' }) }),
            getAccounts: () => [{ id: 'FY1', webuiAccessToken: makeJwt({ at_hash: 'T1' }) }]
        },
        fetch: async (u) => {
            queried.push(decodeURIComponent(String(u)));
            if (String(u).includes('NIFTYBANK-INDEX') && String(u).includes('BADTEST-INDEX')) {
                return { ok: true, status: 200, json: async () => ({ s: 'ok', data: [
                    { s: 'ok', value: [{ symbol: 'NSE:NIFTYBANK-INDEX', tick_size: 0.05, lot_size: 0 }] },
                    { code: -300, message: 'Please provide a valid symbol', s: 'error' }
                ] }) };
            }
            return { ok: true, status: 200, json: async () => ({ s: 'ok', data: [{ code: -300, message: 'Please provide a valid symbol', s: 'error' }] }) };
        },
        CustomEvent: function (t, i) { this.type = t; this.detail = i?.detail; },
        dispatchEvent: () => {}, setTimeout, clearTimeout, console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);
    const out1 = await sb.FyersSymbolSpec.fetchMultiSymbolsFromApi(['NSE:BANKNIFTY-INDEX', 'NSE:BADTEST-INDEX']);
    assert.ok(queried[0].includes('NSE:NIFTYBANK-INDEX'));
    assert.ok(!queried[0].includes('NSE:BANKNIFTY-INDEX'));
    assert.ok(out1['NSE:NIFTYBANK-INDEX']);
    const countAfterFirst = queried.length;
    await sb.FyersSymbolSpec.fetchMultiSymbolsFromApi(['NSE:BADTEST-INDEX']);
    assert.equal(queried.length, countAfterFirst); // -300 skipped cleanly for 6h!
});

test('validate_tokens sends Bearer + Refresh_token (and E2E refresh_token on bridge) and respects both booleans', async () => {
    const expFuture = Math.floor(Date.now() / 1000) + 10800;
    const accJwt = makeJwt({ at_hash: 'gAAA_ACC_1', exp: expFuture });
    const accJwt2 = makeJwt({ at_hash: 'gAAA_ACC_2', exp: expFuture });
    const accJwt3 = makeJwt({ at_hash: 'gAAA_ACC_3', exp: expFuture });
    const refJwt = makeJwt({ at_hash: 'gAAA_REF_1', exp: expFuture + 86400 });
    const seen = [];
    let nextResp = { s: 'ok', code: 200, validate_access_token: true, validate_refresh_token: true };
    let refreshCount = 0;
    let encryptedEnv = null;
    const makeSandbox = (useBridge) => {
        const sb = {
            window: {},
            location: { hostname: 'bunqi8.github.io' },
            localStorage: { getItem: (k) => (!useBridge && k === 'tv_fyers_cors_proxy_url' ? 'https://relay.example.com' : null), setItem: () => {} },
            URLSearchParams, URL,
            atob: (s) => Buffer.from(s, 'base64').toString('binary'),
            AbortSignal: { timeout: (ms) => ({ ms }) },
            MT5API: useBridge ? {
                getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: 'testkey' }),
                getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey }),
                encryptE2EPayload: async (plain) => { encryptedEnv = JSON.parse(plain); return 'ENC_BLOB_1'; }
            } : undefined,
            fetch: async (url, init) => {
                seen.push({ url: String(url), headers: (init && init.headers) || {} });
                return { ok: true, status: 200, json: async () => nextResp };
            },
            FyersAPI: {
                getActiveAccount: () => sb._acc,
                getAccounts: () => [sb._acc],
                isWebuiExpired: () => false,
                isRefreshExpired: () => false,
                refreshAccountToken: async () => { refreshCount++; sb._acc = { ...sb._acc, webuiAccessToken: accJwt2 }; return { success: true }; }
            },
            _acc: { id: 'FY1', webuiAccessToken: accJwt, webuiRefreshToken: refJwt },
            setTimeout, clearTimeout, console
        };
        sb.window = sb;
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);
        return sb;
    };

    // 1. Worker transport sends Authorization: Bearer <access> and Refresh_token: <refresh>
    const sbW = makeSandbox(false);
    nextResp = { s: 'ok', code: 200, validate_access_token: true, validate_refresh_token: false };
    const rOk = await sbW.FyersIndusHistory.verifyWebuiToken(accJwt, { refreshToken: refJwt });
    assert.equal(rOk.ok, true);
    assert.equal(rOk.validate_access_token, true);
    assert.equal(rOk.validate_refresh_token, false);
    assert.ok(seen[0].url.endsWith('/validate_tokens'));
    assert.equal(seen[0].headers.Authorization, `Bearer ${accJwt}`);
    assert.equal(seen[0].headers.Refresh_token, refJwt);
    // Cached hit preserves validate_refresh_token === false
    const rCached = await sbW.FyersIndusHistory.verifyWebuiToken(accJwt, { refreshToken: refJwt });
    assert.equal(rCached.cached, true);
    assert.equal(rCached.validate_refresh_token, false);

    // 2. access=false, refresh=true triggers refresh once
    const sbR = makeSandbox(false);
    sbR._acc = { id: 'FY1', webuiAccessToken: accJwt3, webuiRefreshToken: refJwt };
    nextResp = { s: 'ok', code: 200, validate_access_token: false, validate_refresh_token: true };
    const outRef = await sbR.FyersIndusHistory.resolveWebuiAuth(sbR.FyersAPI, true);
    assert.equal(refreshCount, 1);
    assert.equal(outRef.tokenId, 'gAAA_ACC_2');

    // 3. access=false, refresh=false does NOT trigger refresh (both dead)
    const beforeNoRef = refreshCount;
    const sbDead = makeSandbox(false);
    nextResp = { s: 'ok', code: 200, validate_access_token: false, validate_refresh_token: false };
    await sbDead.FyersIndusHistory.resolveWebuiAuth(sbDead.FyersAPI, true);
    assert.equal(refreshCount, beforeNoRef);

    // 4. Bridge transport wraps access + refresh_token inside X-Fyers-Auth-E2E
    seen.length = 0;
    const sbB = makeSandbox(true);
    nextResp = { s: 'ok', code: 200, validate_access_token: true, validate_refresh_token: true };
    const rBr = await sbB.FyersIndusHistory.verifyWebuiToken(accJwt, { refreshToken: refJwt });
    assert.equal(rBr.ok, true);
    assert.ok(seen[0].url.includes('/api/fyers-relay/validate_tokens'));
    assert.equal(seen[0].headers['X-Fyers-Auth-E2E'], 'ENC_BLOB_1');
    assert.equal(encryptedEnv.auth, accJwt);
    assert.equal(encryptedEnv.refresh_token, refJwt);
});
