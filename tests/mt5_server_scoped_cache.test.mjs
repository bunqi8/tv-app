import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function createMemoryIndexedDB() {
    const dbs = new Map();
    return {
        open(name) {
            const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
                let db = dbs.get(name);
                const isNew = !db;
                if (!db) {
                    const stores = new Map();
                    db = {
                        objectStoreNames: { contains: (s) => stores.has(s) },
                        createObjectStore: (s) => { stores.set(s, new Map()); return {}; },
                        transaction(storeNames) {
                            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
                            const tx = { oncomplete: null, onerror: null, onabort: null };
                            tx.objectStore = (sn) => {
                                const map = stores.get(sn);
                                return {
                                    get(k) {
                                        const r = { result: map.get(k), onsuccess: null, onerror: null };
                                        queueMicrotask(() => r.onsuccess && r.onsuccess());
                                        return r;
                                    },
                                    getAll() {
                                        const r = { result: Array.from(map.values()), onsuccess: null, onerror: null };
                                        queueMicrotask(() => r.onsuccess && r.onsuccess());
                                        return r;
                                    },
                                    put(v) { map.set(v.key, v); return {}; },
                                    delete(k) { map.delete(k); return {}; }
                                };
                            };
                            void names;
                            queueMicrotask(() => tx.oncomplete && tx.oncomplete());
                            return tx;
                        }
                    };
                    dbs.set(name, db);
                }
                req.result = db;
                if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

function loadSandbox() {
    const ctx = {
        console,
        Date,
        Math,
        Map,
        Set,
        Array,
        Object,
        Number,
        String,
        Boolean,
        RegExp,
        Promise,
        Float64Array,
        Uint8Array,
        setTimeout,
        clearTimeout,
        indexedDB: createMemoryIndexedDB(),
        _symbolEarliestTime: {},
        _symbolEarliestDate: {}
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL('../public/features/tv_bar_cache.js', import.meta.url), 'utf8'), ctx, { filename: 'tv_bar_cache.js' });
    vm.runInContext(fs.readFileSync(new URL('../public/features/tv_bar_cache/mt5_wrap.js', import.meta.url), 'utf8'), ctx, { filename: 'mt5_wrap.js' });
    return ctx;
}

const makeBar = (sec, close) => ({ time: sec * 1000, open: close - 1, high: close + 2, low: close - 2, close, volume: 10 });

test('MT5 cache isolates XAUUSD across servers and shares within same server', async () => {
    const sb = loadSandbox();
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - 7200;
    const toSec = nowSec - 600;
    const calls = [];

    const accounts = [
        { id: '101', server: '5ersBootCamp' },
        { id: '202', server: 'Deriv-Demo' },
        { id: '203', server: 'Deriv-Demo' }
    ];
    const mt5Api = {
        accounts,
        activeId: '101',
        getActiveAccount() { return accounts.find((a) => a.id === this.activeId); },
        async fetchBars(symbol, resolution, from, to, count, accountId) {
            const acc = accounts.find((a) => a.id === String(accountId)) || this.getActiveAccount();
            calls.push({ srv: acc.server, acc: acc.id, symbol, from, to });
            const base = acc.server === '5ersBootCamp' ? 2650 : 2658;
            const bars = [makeBar(from + 60, base), makeBar(from + 120, base + 1)];
            sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                status: 'ok', complete: true, truncated: false, verified_empty: false,
                source_method: 'copy_rates_range', server: acc.server,
                earliest_time_ms: acc.server === '5ersBootCamp' ? 1500000000000 : 1600000000000,
                earliest_date: acc.server === '5ersBootCamp' ? '2017-07-14' : '2020-09-13'
            }, 'ws', accountId);
            return bars;
        }
    };

    sb.TVMt5BarCache.wrapMt5Api(mt5Api);

    const b1 = await mt5Api.fetchBars('XAUUSD', '1', fromSec, toSec, 500, '101');
    const b2 = await mt5Api.fetchBars('XAUUSD', '1', fromSec, toSec, 500, '202');
    assert.equal(b1[0].close, 2650);
    assert.equal(b2[0].close, 2658);
    assert.equal(calls.length, 2);

    // Same server, different account ('203' on Deriv-Demo) MUST hit cache cleanly with zero bridge call
    const b3 = await mt5Api.fetchBars('XAUUSD', '1', fromSec, toSec, 500, '203');
    assert.equal(b3[0].close, 2658);
    assert.equal(calls.length, 2);

    // Different server earliest-time metadata stays isolated
    assert.equal(sb.TVMt5BarCache.getEarliest(accounts[0], 'XAUUSD').earliestDate, '2017-07-14');
    assert.equal(sb.TVMt5BarCache.getEarliest(accounts[1], 'XAUUSD').earliestDate, '2020-09-13');

    const caches = await sb.TVBarCache.listAllCaches();
    const keys = caches.map((c) => c.key).sort();
    assert.deepEqual(keys, ['MT5@5ERSBOOTCAMP:XAUUSD::1', 'MT5@DERIV-DEMO:XAUUSD::1']);
    // Fresh ok fetch MUST be logged as 'new' (0 dup), NOT 'duplicate' (100% wasted)!
    for (const c of caches) {
        assert.equal(c.wasteStats.duplicateCalls, 0, `${c.key} must not falsely mark fresh call as duplicate`);
        assert.equal(c.wasteStats.newCalls, 1, `${c.key} should count fresh call as new`);
    }
});

test('MT5 cache handles truncated 200, syncing, error, unverified empty, and verified empty accurately', async () => {
    const sb = loadSandbox();
    const nowSec = Math.floor(Date.now() / 1000);
    const acc = { id: '301', server: 'MetaQuotes' };
    let mode = 'truncated';
    const seenRanges = [];

    const mt5Api = {
        accounts: [acc],
        getActiveAccount: () => acc,
        async fetchBars(symbol, resolution, from, to) {
            seenRanges.push([from, to]);
            if (mode === 'truncated') {
                // Simulate left-truncated copy_rates_from returning only the last half
                const mid = Math.floor((from + to) / 2);
                sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                    status: 'ok', complete: false, truncated: true, verified_empty: false,
                    source_method: 'copy_rates_from', server: acc.server
                }, 'ws', acc.id);
                return [makeBar(mid, 2700), makeBar(to - 60, 2702)];
            }
            if (mode === 'syncing') {
                sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                    status: 'syncing', complete: false, truncated: false, verified_empty: false,
                    error: 'MT5 terminal history still syncing', source_method: 'copy_rates_range', server: acc.server
                }, 'ws', acc.id);
                return [];
            }
            if (mode === 'unverified_empty') {
                sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                    status: 'no_data', complete: false, truncated: false, verified_empty: false,
                    source_method: 'legacy_list', server: acc.server
                }, 'http', acc.id);
                return [];
            }
            if (mode === 'verified_empty') {
                sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                    status: 'no_data', complete: true, truncated: false, verified_empty: true,
                    source_method: 'copy_rates_range', server: acc.server
                }, 'http', acc.id);
                return [];
            }
            if (mode === 'fill_left') {
                sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                    status: 'ok', complete: true, truncated: false, verified_empty: false,
                    source_method: 'copy_rates_range', server: acc.server
                }, 'ws', acc.id);
                return [makeBar(from + 60, 2690)];
            }
            return [];
        }
    };

    sb.TVMt5BarCache.wrapMt5Api(mt5Api);

    // 1. Truncated half-data: saves bars, MUST leave missing left half uncovered!
    const f1 = nowSec - 7200, t1 = nowSec - 600, mid1 = Math.floor((f1 + t1) / 2);
    await mt5Api.fetchBars('XAUUSD', '1', f1, t1, 500, '301');
    const meta1 = await sb.TVBarCache.getMeta('MT5@METAQUOTES', 'XAUUSD', '1');
    assert.ok(meta1.barCount >= 2);
    assert.equal(sb.TVBarCache.isRangeCovered(meta1.ranges, f1, t1), false, 'Truncated response must NOT mark full range covered');
    assert.equal(sb.TVBarCache.isRangeCovered(meta1.ranges, mid1, t1 - 60), true, 'Received tail slice SHOULD be marked covered');

    // 2. Partial gap-fetch: next request for [f1, t1] asks ONLY for uncovered gaps ([f1, mid1] and 60s tail [t1-60, t1]), NEVER re-fetching covered [mid1, t1-60]!
    mode = 'fill_left';
    seenRanges.length = 0;
    const filled = await mt5Api.fetchBars('XAUUSD', '1', f1, t1, 500, '301');
    assert.deepEqual(seenRanges, [[f1, mid1], [t1 - 60, t1]]);
    assert.equal(filled.length, 4);

    // 3. Syncing & unverified empty MUST NOT mark coverage complete
    const f2 = nowSec - 86400 * 10, t2 = f2 + 3600;
    mode = 'syncing';
    await mt5Api.fetchBars('XAUUSD', '1', f2, t2, 500, '301');
    let meta2 = await sb.TVBarCache.getMeta('MT5@METAQUOTES', 'XAUUSD', '1');
    assert.equal(sb.TVBarCache.isRangeCovered(meta2.ranges, f2, t2), false);

    mode = 'unverified_empty';
    await mt5Api.fetchBars('XAUUSD', '1', f2, t2, 500, '301');
    meta2 = await sb.TVBarCache.getMeta('MT5@METAQUOTES', 'XAUUSD', '1');
    assert.equal(sb.TVBarCache.isRangeCovered(meta2.ranges, f2, t2), false);

    // 4. Verified empty (closed weekend) SHOULD mark coverage complete and avoid repeat calls
    mode = 'verified_empty';
    seenRanges.length = 0;
    await mt5Api.fetchBars('XAUUSD', '1', f2, t2, 500, '301', { bypassBackoff: true });
    assert.equal(seenRanges.length, 1);
    const secondEmpty = await mt5Api.fetchBars('XAUUSD', '1', f2, t2, 500, '301');
    assert.equal(secondEmpty.length, 0);
    assert.equal(seenRanges.length, 1, 'Verified empty range should NOT re-query bridge');
});

test('Legacy MT5 bridge response without status never marks capped or empty range covered', async () => {
    const sb = loadSandbox();
    const nowSec = Math.floor(Date.now() / 1000);
    const acc = { id: '401', server: 'FundedNext-Server3' };
    const f = nowSec - 7200, t = nowSec - 600;
    const mt5Api = {
        accounts: [acc],
        getActiveAccount: () => acc,
        async fetchBars() {
            // No recordMeta call (legacy bridge) + capped at count=50
            return Array.from({ length: 50 }, (_, i) => makeBar(f + 1800 + i * 60, 2000 + i));
        }
    };
    sb.TVMt5BarCache.wrapMt5Api(mt5Api);
    await mt5Api.fetchBars('EURUSD', '1', f, t, 50, '401');
    const meta = await sb.TVBarCache.getMeta('MT5@FUNDEDNEXT-SERVER3', 'EURUSD', '1');
    assert.equal(meta.barCount, 50);
    assert.equal(sb.TVBarCache.isRangeCovered(meta.ranges, f, t), false, 'Legacy capped response must NOT mark prefix covered');
});

test('MT5 error backoff blocks spam loops, clears on recovery, and auto-cleans legacy un-scoped MT5 keys', async () => {
    const sb = loadSandbox();
    const nowSec = Math.floor(Date.now() / 1000);
    const acc = { id: '501', server: 'Deriv-Demo' };
    let bridgeCalls = 0;
    let healthy = false;

    const mt5Api = {
        accounts: [acc],
        getActiveAccount: () => acc,
        async fetchBars(symbol, resolution, from, to) {
            bridgeCalls++;
            if (!healthy) {
                sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                    status: 'error', complete: false, truncated: false, verified_empty: false,
                    error: 'Worker HTTP 422', source_method: 'none', server: acc.server
                }, 'http', acc.id);
                return [];
            }
            sb.TVMt5BarCache.recordMeta(acc, symbol, resolution, {
                status: 'ok', complete: true, truncated: false, verified_empty: false,
                source_method: 'copy_rates_range', server: acc.server
            }, 'http', acc.id);
            return [makeBar(from + 60, 46500)];
        }
    };
    sb.TVMt5BarCache.wrapMt5Api(mt5Api);

    // 1. Seed a legacy un-scoped MT5:BTCUSD::1 entry and verify auto-cleanup removes it while keeping MT5@* entries
    await sb.TVBarCache.saveBars('MT5', 'BTCUSD', '1', [makeBar(nowSec - 120, 44000)], { fromSec: nowSec - 180, toSec: nowSec - 60, verifiedHttp200: true });
    await sb.TVBarCache.saveBars('MT5@DERIV-DEMO', 'ETHUSD', '1', [makeBar(nowSec - 120, 3200)], { fromSec: nowSec - 180, toSec: nowSec - 60, verifiedHttp200: true });
    const removed = await sb.TVMt5BarCache.purgeLegacyUnscopedMt5Keys();
    assert.equal(removed, 1);
    const remainingKeys = (await sb.TVBarCache.listAllCaches()).map((c) => c.key);
    assert.deepEqual(remainingKeys, ['MT5@DERIV-DEMO:ETHUSD::1']);

    // 2. First error triggers backoff so subsequent spam calls do NOT hit the bridge
    const f = nowSec - 3600, t = nowSec - 600;
    await mt5Api.fetchBars('BTCUSD', '1', f, t, 500, '501');
    await mt5Api.fetchBars('BTCUSD', '1', f - 3600, f, 500, '501');
    await mt5Api.fetchBars('BTCUSD', '1', f - 7200, f - 3600, 500, '501');
    assert.equal(bridgeCalls, 1, 'Backoff must block immediate spam retries on bridge error');
    assert.equal(sb.TVMt5BarCache.getLastOutcome(acc, 'BTCUSD', '1', '501').status, 'error');

    // 3. Auto-heal: bypassBackoff (or once timer expires) clears backoff immediately on healthy response
    healthy = true;
    const healed = await mt5Api.fetchBars('BTCUSD', '1', f, t, 500, '501', { bypassBackoff: true });
    assert.equal(healed.length, 1);
    assert.equal(sb.TVMt5BarCache.getActiveBackoff('MT5@DERIV-DEMO', 'BTCUSD', '1'), null);
    assert.equal(sb.TVMt5BarCache.getLastOutcome(acc, 'BTCUSD', '1', '501').status, 'ok');

    // 4. WS-first guard skips HTTP /api/tick ONLY while actual ticks flow (not stale pong/positions activity!)
    const sent = [];
    const ep = { id: 'ep1' };
    const nowT = Date.now();
    const ws = { readyState: 1, _lastActivityTime: nowT, send: (m) => sent.push(JSON.parse(m)) };
    const apiMock = { wsSockets: new Map([['ep1', ws]]), activeResolution: '1', _lastTickReceivedTime: nowT, _authTok: () => 'bvs1.tok' };
    assert.equal(sb.TVMt5BarCache.shouldSkipHttpTickPoll(apiMock, ep, { symbol: 'BTCUSD' }, '501', nowT + 1000), true);
    assert.equal(sent.length, 0, 'Fresh ticks must not nudge WS');
    // Pause 5s: nudges WS subscribe once, still stays on WS (< 8s)
    assert.equal(sb.TVMt5BarCache.shouldSkipHttpTickPoll(apiMock, ep, { symbol: 'BTCUSD' }, '501', nowT + 5000), true);
    assert.equal(sb.TVMt5BarCache.shouldSkipHttpTickPoll(apiMock, ep, { symbol: 'BTCUSD' }, '501', nowT + 6000), true);
    assert.equal(sent.length, 1, 'Should send at most 1 WS subscribe nudge per 5s');
    assert.equal(sent[0].action, 'subscribe');
    // Pause >= 8s even with fresh ws._lastActivityTime: allows HTTP fallback + auto-heals via WS re-subscribe!
    assert.equal(sb.TVMt5BarCache.shouldSkipHttpTickPoll(apiMock, ep, { symbol: 'BTCUSD' }, '501', nowT + 9000), false);
    // Dead/closed WS allows HTTP fallback immediately
    ws.readyState = 3;
    assert.equal(sb.TVMt5BarCache.shouldSkipHttpTickPoll(apiMock, ep, { symbol: 'BTCUSD' }, '501', nowT + 1000), false);
});
