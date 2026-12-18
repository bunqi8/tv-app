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
                                delete: (k) => { st.map.delete(k); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0); return r; }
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

    // Seed two disjoint covered islands [now-40d..now-25d] and [now-15d..now-5d] leaving bounded gap [now-25d..now-15d]
    const sym = 'NSE:INFY-EQ';
    await sb.TVBarCache.saveBars('FYERS', sym, '5', [{ time: (nowSec - 35 * 86400) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 10 }], { fromSec: nowSec - 40 * 86400, toSec: nowSec - 25 * 86400, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('FYERS', sym, '5', [{ time: (nowSec - 10 * 86400) * 1000, open: 110, high: 111, low: 109, close: 110, volume: 10 }], { fromSec: nowSec - 15 * 86400, toSec: nowSec - 5 * 86400, verifiedHttp200: true });

    // 1. Failing HTTP 500 on interior gap leaves gap open AND records failedSpan; requested span stays strictly bounded [now-25d..now-15d] (no 1y expansion!)
    const rFail = await sb.FyersAPI.getDeepHistory(sym, '5', nowSec - 25 * 86400, nowSec - 15 * 86400);
    assert.equal(rFail.hadError, true);
    const hitUrl = new URL(reqs.find((u) => u.includes('/api/fyers-relay/history')));
    assert.equal(Number(hitUrl.searchParams.get('from')), nowSec - 25 * 86400);
    assert.equal(Number(hitUrl.searchParams.get('to')), nowSec - 15 * 86400);

    let meta = await sb.TVBarCache.getMeta('FYERS', sym, '5');
    let rep = sb.TVBarCache.getSeriesReport(meta);
    assert.equal(rep.internalGaps.length, 1);
    assert.equal(rep.failedSpans.length, 1);
    assert.equal(rep.failedSpans[0].status, 500);
    assert.equal(rep.ttlInfo.neverExpires, false);

    // 2. Retry via CacheManagerUI.fillSeriesGaps -> HTTP 200 no_data closes BOTH internalGap and failedSpan cleanly WITHOUT setting isEnd=true!
    gapShouldFail = false;
    const fillRes = await sb.TVCacheManagerUI.fillSeriesGaps('FYERS', sym, '5');
    assert.equal(fillRes.gapsFilled >= 1, true);
    rep = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', sym, '5'));
    assert.equal(rep.internalGaps.length, 0);
    assert.equal(rep.failedSpans.length, 0);
    assert.equal(rep.isEndReached, false);
    assert.equal(rep.lastCall.status, 200);
    assert.equal(rep.lastCall.outcome, 'no_data');
    assert.equal(rep.lastCall.overlapPct, 0);
    assert.equal(rep.lastCall.coverageState, 'new');
    assert.equal(rep.wasteStats.duplicateCalls, 0);

    // 3. Partial overlap vs full duplicate overlap tracked accurately in wasteStats
    await sb.TVBarCache.recordCallAttempt('FYERS', sym, '5', { ok: true, status: 200, fromSec: nowSec - 45 * 86400, toSec: nowSec - 35 * 86400, outcome: 'ok', barsCount: 10, reason: 'scroll_back', endpoint: 'indus' });
    await sb.TVBarCache.recordCallAttempt('FYERS', sym, '5', { ok: true, status: 200, fromSec: nowSec - 35 * 86400, toSec: nowSec - 25 * 86400, outcome: 'ok', barsCount: 10, reason: 'live_tail', endpoint: 'indus' });
    const repOv = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', sym, '5'));
    assert.equal(repOv.callHistory[1].coverageState, 'partial');
    assert.equal(repOv.callHistory[1].overlapPct, 50);
    assert.equal(repOv.callHistory[0].coverageState, 'duplicate');
    assert.equal(repOv.callHistory[0].overlapPct, 100);
    assert.equal(repOv.wasteStats.partialCalls, 1);
    assert.equal(repOv.wasteStats.duplicateCalls, 1);

    // 4. listAllCaches, resetSeriesCoverage, deleteSeries work cleanly
    const list1 = await sb.TVBarCache.listAllCaches();
    assert.equal(list1.length, 1);
    await sb.TVBarCache.resetSeriesCoverage('FYERS', sym, '5', { fromSec: nowSec - 25 * 86400, toSec: nowSec - 15 * 86400 });
    const repReset = sb.TVBarCache.getSeriesReport(await sb.TVBarCache.getMeta('FYERS', sym, '5'));
    assert.equal(repReset.internalGaps.length, 1);
    await sb.TVBarCache.deleteSeries('FYERS', sym, '5');
    assert.equal((await sb.TVBarCache.listAllCaches()).length, 0);
});
