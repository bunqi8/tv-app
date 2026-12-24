import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeJwt(payload) {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${h}.${p}.sig`;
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
                    createObjectStore: (s, opts) => {
                        const obj = { keyPath: opts?.keyPath || 'key', map: new Map() };
                        stores.set(s, obj);
                        return { createIndex: () => {} };
                    },
                    transaction: (names) => {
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
                        return {
                            objectStore: stObj,
                            set oncomplete(fn) { tx.oncomplete = fn; },
                            get oncomplete() { return tx.oncomplete; },
                            set onerror(fn) { tx.onerror = fn; },
                            get onerror() { return tx.onerror; }
                        };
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

test('mt5_tunnel_guard marks DoH DNS checks _tvFrSilent and caches inconclusive timeout for 15s', async () => {
    const seenInits = [];
    const sb = {
        window: {},
        URL,
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (_url, init) => {
            seenInits.push(init);
            throw Object.assign(new Error('signal timed out'), { name: 'TimeoutError' });
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_tunnel_guard.js'), 'utf8'), sb);

    const r1 = await sb.TVMt5TunnelGuard.checkQuickTunnelDns('https://your-dead-bridge.trycloudflare.com');
    const r2 = await sb.TVMt5TunnelGuard.checkQuickTunnelDns('https://your-dead-bridge.trycloudflare.com');

    assert.equal(r1.ok, true);
    assert.equal(r1.inconclusive, true);
    assert.equal(r2.cached, true);
    assert.equal(seenInits.length, 1);
    assert.equal(seenInits[0]._tvFrSilent, true);
});

test('FyersSymbolSpec fetches once per IST day and preserves cached specs forever when token offline', async () => {
    const indexedDB = makeFakeIndexedDb();
    let apiHits = 0;
    let onlineMode = true;
    const sb = {
        window: {},
        indexedDB,
        FyersAPI: {
            getActiveAccount: () => onlineMode ? { id: 'FY1', webuiAccessToken: 'tok_abc' } : null
        },
        fetch: async (url) => {
            apiHits++;
            if (!onlineMode) throw new Error('offline');
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    s: 'ok',
                    data: [{
                        s: 'ok',
                        value: [{
                            symbol: 'NSE:NIFTY26DECFUT',
                            description: 'NIFTY 29 Dec 26 FUT',
                            lot_size: 65,
                            tick_size: 0.1
                        }]
                    }]
                })
            };
        },
        AbortSignal: { timeout: () => undefined },
        CustomEvent: function (n, d) { return { n, d }; },
        dispatchEvent: () => {},
        Intl,
        URL,
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);

    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT']);
    assert.equal(apiHits, 1);

    // Same IST day -> 0 extra API calls
    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT']);
    assert.equal(apiHits, 1);

    // Simulate token gone / offline -> cached spec MUST stay available and not be cleared
    onlineMode = false;
    const offlineSpec = await sb.FyersSymbolSpec.ensureSymbolSpec('NSE:NIFTY26DECFUT');
    assert.equal(offlineSpec.lot_size, 65);
    assert.equal(offlineSpec.description, 'NIFTY 29 Dec 26 FUT');
});

test('TVBarCache encodes Parquet ZSTD level 7 via DuckDB, enforces 1d seconds / 7d intraday / forever daily, and avoids gaps', async () => {
    const indexedDB = makeFakeIndexedDb();
    const copySqls = [];
    const memFiles = new Map();
    const fakeDb = {
        registerFileText: async (n, t) => memFiles.set(n, t),
        registerFileBuffer: async (n, b) => memFiles.set(n, b),
        copyFileToBuffer: async (n) => Buffer.from(memFiles.get('tv_in') || JSON.stringify([{ time: 1, open: 1, high: 2, low: 1, close: 2, volume: 10 }])),
        dropFile: async () => {},
        connect: async () => ({
            query: async (sql) => {
                copySqls.push(sql);
                if (sql.includes('COPY')) {
                    const m = sql.match(/read_csv_auto\('([^']+)'/);
                    const csv = memFiles.get(m[1]) || '';
                    const rows = csv.split('\n').slice(1).filter(Boolean).map((ln) => {
                        const [time, open, high, low, close, volume] = ln.split(',').map(Number);
                        return { time, open, high, low, close, volume };
                    });
                    memFiles.set('tv_in', JSON.stringify(rows));
                    return { toArray: () => [] };
                }
                const parsed = JSON.parse(String(memFiles.get('tv_in') || '[]'));
                return { toArray: () => parsed };
            },
            close: async () => {}
        })
    };

    const sb = { window: {}, indexedDB, db: fakeDb, setTimeout, clearTimeout, console };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);

    const bc = sb.TVBarCache;
    const nowSec = Math.floor(Date.now() / 1000);
    // 1. Verify Parquet ZSTD level 7 SQL & MT5 Daily saved forever
    const dailyBars = [
        { time: (nowSec - 15 * 86400) * 1000, open: 2600, high: 2610, low: 2595, close: 2605, volume: 100 }
    ];
    const dSave = await bc.saveBars('MT5', 'XAUUSD', 'D', dailyBars, { fromSec: nowSec - 20 * 86400, toSec: nowSec - 86400, verifiedHttp200: true });
    assert.equal(dSave.codec, 'parquet_zstd_7');
    assert.equal(dSave.confirmedDb, true);
    assert.ok(copySqls.some((s) => s.includes('FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 7')));

    // 1b. Non-200 / unverified saves MUST NOT record range coverage as filled
    const badSave = await bc.saveBars('MT5', 'XAUUSD', '1', [{ time: (nowSec - 7200) * 1000, open: 2600, high: 2605, low: 2595, close: 2601, volume: 10 }], { fromSec: nowSec - 10800, toSec: nowSec - 3600, verifiedHttp200: false });
    assert.equal(badSave.confirmedDb, true);
    assert.equal(badSave.ranges.length, 0);

    // 2. Verify Seconds keeps max 30 days (not 35 days) and still respects 7-day unused cleanup
    const secBars = [
        { time: (nowSec - 35 * 86400) * 1000, open: 100, high: 101, low: 99, close: 100, volume: 5 },
        { time: (nowSec - 10 * 86400) * 1000, open: 100.5, high: 101.5, low: 99.5, close: 101, volume: 6 },
        { time: (nowSec - 600) * 1000, open: 101, high: 102, low: 100, close: 101.5, volume: 8 }
    ];
    await bc.saveBars('FYERS', 'NSE:NIFTY26DECFUT', '5S', secBars, { fromSec: nowSec - 35 * 86400, toSec: nowSec - 60, verifiedHttp200: true });
    const secRead = await bc.readBars('FYERS', 'NSE:NIFTY26DECFUT', '5S');
    assert.equal(secRead.bars.length, 2);
    assert.equal(secRead.bars[0].close, 101);
    assert.equal(secRead.bars[1].close, 101.5);

    // 3. Verify Intraday +7d eviction cleans old intraday ONLY, preserving Daily forever
    await bc.saveBars('MT5', 'EURUSD', '5', [{ time: (nowSec - 7200) * 1000, open: 1.1, high: 1.2, low: 1.0, close: 1.15, volume: 20 }], { fromSec: nowSec - 10000, toSec: nowSec - 3600, verifiedHttp200: true });
    const pruneFuture = await bc.pruneStaleCaches(Date.now() + 8 * 86400 * 1000);
    assert.ok(pruneFuture.removed >= 1);
    const dailyStillThere = await bc.readBars('MT5', 'XAUUSD', 'D', null, null, { touch: false });
    assert.equal(dailyStillThere.bars.length, 1);
    const intraEvicted = await bc.readBars('MT5', 'EURUSD', '5', null, null, { touch: false });
    assert.equal(intraEvicted.bars.length, 0);

    // 4. Verify gapless coverage guards: unfinalized candle clamped & uncovered gaps reported strictly
    const safeCov = bc.computeSafeCoveredRange({ reqFromSec: nowSec - 3600, reqToSec: nowSec + 300, bars: [], intervalSec: 300, nowSec });
    assert.equal(safeCov.end, nowSec - 300);
    const gaps = bc.findUncoveredGaps([{ start: 1000, end: 2000 }, { start: 3000, end: 4000 }], 500, 4500, { nowSec: 10000 });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(gaps)), [{ from: 500, to: 1000 }, { from: 2000, to: 3000 }, { from: 4000, to: 4500 }]);
});

test('FyersIndusHistory uses indus/history with extracted token_id first (0 Data API calls) and falls back cleanly', async () => {
    const indexedDB = makeFakeIndexedDb();
    const indusCalls = [];
    let backupCalls = 0;
    let indusShouldFail = false;

    const webuiJwt = makeJwt({ fy_id: 'TEST1', athash: 'mock_athash_token_id', exp: Math.floor(Date.now() / 1000) + 7200 });
    const sb = {
        window: {},
        indexedDB,
        localStorage: { getItem: (k) => (k === 'tv_fyers_cors_ext_enabled' ? '1' : null), setItem: () => {} },
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (url) => {
            indusCalls.push(String(url));
            if (indusShouldFail) return { ok: false, status: 500, json: async () => ({ s: 'error', message: 'upstream down' }) };
            const u = new URL(url);
            const fromSec = Number(u.searchParams.get('from'));
            const toSec = Number(u.searchParams.get('to'));
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    s: 'ok',
                    candles: [
                        [fromSec + 120, 25580, 25600, 25570, 25590, 400],
                        [toSec - 360, 25600, 25620, 25590, 25615, 500]
                    ]
                })
            };
        },
        FyersAPI: {
            token: 'APP:API_TOKEN',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'acc1', webuiAccessToken: webuiJwt }],
            getActiveAccount: () => ({ id: 'acc1', webuiAccessToken: webuiJwt }),
            isWebuiExpired: () => false,
            getHistory: async () => [],
            getDeepHistory: async (_sym, _res, f, t) => {
                backupCalls++;
                return { data: [{ time: (f + 120) * 1000, open: 25500, high: 25550, low: 25490, close: 25540, volume: 100 }], isEnd: false };
            }
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    assert.equal(sb.FyersIndusHistory.getMaxChunkWindowSec('1D'), 20 * 365 * 86400);
    assert.equal(sb.FyersIndusHistory.getMaxChunkWindowSec('1'), 365 * 86400);
    assert.equal(sb.FyersIndusHistory.getMaxChunkWindowSec('5S'), 30 * 86400);

    const nowSec = Math.floor(Date.now() / 1000);
    const res5s = await sb.FyersAPI.getDeepHistory('NSE:NIFTY26DECFUT', '5S', nowSec - 3600, nowSec - 60);
    assert.equal(res5s.data.length, 1);
    assert.equal(res5s.data[0].close, 25615);
    assert.equal(backupCalls, 0);
    assert.equal(indusCalls.length, 1);
    assert.match(indusCalls[0], /indus\/history/);
    assert.match(indusCalls[0], /token_id=mock_athash_token_id/);
    assert.match(indusCalls[0], /currencyCode=INR/);
    assert.match(indusCalls[0], /resolution=5S/);
    // Verify 30-day full prefetch expansion for 5S (single call covers full 30 days)
    const u5s = new URL(indusCalls[0]);
    assert.equal(Number(u5s.searchParams.get('to')) - Number(u5s.searchParams.get('from')), 30 * 86400);

    // Subsequent call for earlier 5S range inside the 30d window uses local TVBarCache with ZERO API calls
    const cachedRes5s = await sb.FyersAPI.getDeepHistory('NSE:NIFTY26DECFUT', '5S', nowSec - 29 * 86400, nowSec - 60);
    assert.equal(cachedRes5s.data.length, 1);
    assert.equal(indusCalls.length, 1);

    // Verify 1-year full prefetch expansion for Intraday base TF ('1') via getHistory
    const intraBars = await sb.FyersAPI.getHistory('NSE:NIFTY26DECFUT', '1', nowSec - 86400, nowSec - 60);
    assert.equal(intraBars.length, 1);
    const uIntra = new URL(indusCalls[1]);
    assert.equal(Number(uIntra.searchParams.get('to')) - Number(uIntra.searchParams.get('from')), 365 * 86400);
    // Scroll back 6 months later -> ZERO extra API calls!
    const intraScrolled = await sb.FyersAPI.getDeepHistory('NSE:NIFTY26DECFUT', '1', nowSec - 200 * 86400, nowSec - 190 * 86400);
    assert.equal(indusCalls.length, 2);
    assert.ok(Array.isArray(intraScrolled.data));

    // Backup official Data API kicks in cleanly ONLY when Indus fails (use uncached symbol)
    indusShouldFail = true;
    const backupRes = await sb.FyersAPI.getDeepHistory('NSE:SBIN-EQ', '1', nowSec - 7200, nowSec - 3600);
    assert.equal(backupCalls, 1);
    assert.equal(backupRes.data[0].close, 25540);
});

test('FyersSymbolSpec avoids CORS spam on third-party origins, loads *_sym_master.json, and bindRowChartNav never loops on uncached symbols', async () => {
    const indexedDB = makeFakeIndexedDb();
    const fetchedUrls = [];
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: (k) => (k === 'tv_fyers_cors_ext_enabled' ? '1' : null), setItem: () => {} },
        indexedDB,
        FyersAPI: { getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: 'tok_abc' }) },
        fetch: async (url) => {
            fetchedUrls.push(String(url));
            if (String(url).includes('/indus/')) {
                throw Object.assign(new TypeError('Failed to fetch'), { name: 'TypeError' });
            }
            if (String(url).includes('NSE_FO_sym_master.json')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        'NSE:NIFTY26DECFUT': {
                            symTicker: 'NSE:NIFTY26DECFUT',
                            minLotSize: 65,
                            tickSize: 0.1,
                            qtyFreeze: '1755',
                            lowerPrice: 23135.9,
                            upperPrice: 28277.1,
                            symbolDetails: 'NIFTY 29 Dec 26 FUT'
                        }
                    })
                };
            }
            return { ok: true, status: 200, json: async () => ({}) };
        },
        AbortSignal: { timeout: () => undefined },
        CustomEvent: function (n, d) { return { n, d }; },
        dispatchEvent: () => {},
        Intl,
        URL,
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8'), sb);

    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT', 'MCX:EXPIRED_OPT_MISSING']);
    // Only 1 silent CORS probe attempts /indus/, then latches blocked cleanly without spamming
    assert.equal(fetchedUrls.filter((u) => u.includes('/indus/')).length <= 1, true);
    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:BANKNIFTY26DECFUT']);
    assert.equal(fetchedUrls.filter((u) => u.includes('/indus/')).length <= 1, true);
    assert.equal(fetchedUrls.some((u) => u.includes('NSE_FO_sym_master.json')), true);
    assert.equal(sb.FyersSymbolSpec.getCachedOnly('NSE:NIFTY26DECFUT').lot_size, 65);
    assert.equal(sb.FyersSymbolSpec.isAttemptedToday('MCX:EXPIRED_OPT_MISSING'), true);

    // Repeating bindRowChartNav with an uncached missing symbol must NOT re-trigger renderOrPatch loop
    let renderCalls = 0;
    const fakeSlot = { querySelectorAll: () => [] };
    sb.TVFyersHistoryReconcile.bindRowChartNav(fakeSlot, {
        brokerKey: 'fyers',
        panel: { renderOrPatch: () => { renderCalls++; } },
        snap: { positions: [{ symbol: 'MCX:EXPIRED_OPT_MISSING' }] }
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(renderCalls, 0);
});

test('Expired WebUI token refreshes to get athash for Indus, Spot Index defaults to raw_lot_size=0, and HF 401 probes are _tvFrSilent', () => {
    const fih = fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8');
    const bs = fs.readFileSync(path.join(ROOT, 'public/features/branch_switcher.js'), 'utf8');
    const fss = fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8');
    const tui = fs.readFileSync(path.join(ROOT, 'public/trade_ui.js'), 'utf8');

    assert.match(fih, /isRefreshExpired/);
    assert.match(fih, /p\.at_hash/);
    assert.match(bs, /_tvFrSilent:\s*true/);
    assert.match(bs, /else if \(!force && map\[sp\] === 'private'\)/);
    assert.match(fss, /isSpot\s*=\s*sym\.endsWith\('-INDEX'\)/);
    assert.match(tui, /isLiveSpot \? 0 :/);
});

test('at_hash JWT claim, /gk/verify_token WebUI-only guard, CORS isolation, and invalid non-F&O zero-spam work cleanly', async () => {
    const jwtWithAtHash = makeJwt({ account_status: 'ACTIVE', appType: '', at_hash: 'gAAA_TEST_AT_HASH', exp: Math.floor(Date.now() / 1000) + 10800 });
    const jwtApiToken = makeJwt({ fy_id: 'ID1', app_id: 'APP123', exp: Math.floor(Date.now() / 1000) + 10800 });
    const jwtRefreshToken = makeJwt({ fy_id: 'ID1', token_type: 'refresh', exp: Math.floor(Date.now() / 1000) + 864000 });
    const calls = [];
    const lsStore = new Map([['tv_fyers_cors_ext_enabled', '1']]);
    const sb = {
        window: {},
        localStorage: { getItem: (k) => lsStore.get(k) ?? null, setItem: (k, v) => lsStore.set(k, String(v)) },
        indexedDB: makeFakeIndexedDb(),
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (url) => {
            calls.push(String(url));
            if (String(url).includes('/gk/verify_token')) {
                return { ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, fy_id: 'ID1', app_id: '2' }) };
            }
            return { ok: false, status: 422, json: async () => ({ s: 'error', code: -300, message: 'Please provide a valid symbol' }) };
        },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'a1', webuiAccessToken: jwtWithAtHash, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }],
            getActiveAccount: () => ({ id: 'a1', webuiAccessToken: jwtWithAtHash, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }),
            isWebuiExpired: () => false,
            isRefreshExpired: () => true,
            getHistory: async () => [],
            getDeepHistory: async () => ({ data: [], hadError: true })
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // /gk/verify_token rejects API access tokens and WebUI refresh tokens locally (never calls endpoint)
    const beforeVerifyCalls = calls.length;
    const apiChk = await sb.FyersIndusHistory.verifyWebuiToken(`APP123:${jwtApiToken}`);
    const refChk = await sb.FyersIndusHistory.verifyWebuiToken(jwtRefreshToken);
    assert.equal(apiChk.unsupportedTokenType, true);
    assert.equal(refChk.unsupportedTokenType, true);
    assert.equal(calls.length, beforeVerifyCalls);

    // Valid WebUI access token (with at_hash) succeeds via /gk/verify_token
    const vRes = await sb.FyersIndusHistory.verifyWebuiToken(jwtWithAtHash);
    assert.equal(vRes.ok, true);
    assert.equal(sb.FyersIndusHistory.extractTokenIdFromJwt(jwtWithAtHash), 'gAAA_TEST_AT_HASH');

    const nowSec = Math.floor(Date.now() / 1000);
    // Call 1: expired contract returns -300 on Indus AND -300 on expired F&O fallback -> marked invalid, 0 repeat calls!
    const r1 = await sb.FyersAPI.getDeepHistory('MCX:BOGUS26NOVFUT', '1', nowSec - 86400, nowSec - 60);
    assert.equal(r1.invalidSymbol, true);
    assert.equal(r1.isEnd, true);
    assert.equal(r1.hadError, false);
    const callsAfterFirst = calls.length;
    const r2 = await sb.FyersAPI.getDeepHistory('MCX:BOGUS26NOVFUT', '5', nowSec - 86400, nowSec - 60);
    assert.equal(r2.invalidSymbol, true);
    assert.equal(calls.length, callsAfterFirst);
});

test('CORS rules.json covers github.io + *.hf.space and FyersExpiredFno fetches expired F&O contracts cleanly', async () => {
    const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/fyers-browser-cors-ext/rules.json'), 'utf8'));
    assert.equal(rules.length >= 2, true);
    for (const r of rules) {
        assert.equal(r.condition.initiatorDomains.includes('hf.space'), true);
        assert.equal(r.condition.initiatorDomains.includes('bunqi8.github.io'), true);
        assert.equal(r.action.responseHeaders.some((h) => h.header === 'Access-Control-Expose-Headers'), true);
    }

    const jwtWithAtHash = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_EXP_TEST', exp: Math.floor(Date.now() / 1000) + 10800 });
    const urls = [];
    let indusCalls = 0;
    const marchBarSec = Math.floor(Date.UTC(2025, 2, 26, 9, 15, 0) / 1000);
    const lsStore = new Map([['tv_fyers_cors_ext_enabled', '1']]);
    const sb = {
        window: {},
        localStorage: { getItem: (k) => lsStore.get(k) ?? null, setItem: (k, v) => lsStore.set(k, String(v)) },
        indexedDB: makeFakeIndexedDb(),
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (url) => {
            const u = String(url);
            urls.push(u);
            if (u.includes('/indus/history')) {
                indusCalls++;
                return { ok: false, status: 422, json: async () => ({ s: 'error', code: -300, message: 'Please provide a valid symbol' }) };
            }
            if (u.includes('/data/history/fno/expired/historical-data')) {
                assert.equal(u.includes('include_greeks=1'), false);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        s: 'ok',
                        code: 200,
                        columns: ['timestamp', 'open', 'high', 'low', 'close', 'volume', 'open_interest'],
                        candles: [[marchBarSec, 120, 130, 115, 125, 5000, 90000]]
                    })
                };
            }
            if (u.includes('/data/history/fno/expired/expiry-dates')) {
                return { ok: true, status: 200, json: async () => ({ s: 'ok', data: { expiry_dates: { options: ['2025-03-27'], futures: ['2025-03-27'] } } }) };
            }
            if (u.includes('/data/history/fno/expired/underlying-symbols')) {
                return { ok: true, status: 200, json: async () => ({ s: 'ok', data: { contracts: { options: ['NSE:NIFTY25MAR22000CE'], futures: ['NSE:NIFTY25MARFUT'] } } }) };
            }
            return { ok: true, status: 200, json: async () => ({ s: 'no_data', candles: [] }) };
        },
        FyersAPI: {
            token: 'APP123:API_TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'a1', webuiAccessToken: jwtWithAtHash, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }],
            getActiveAccount: () => ({ id: 'a1', webuiAccessToken: jwtWithAtHash, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }),
            isWebuiExpired: () => false,
            isRefreshExpired: () => true,
            getHistory: async () => [],
            getDeepHistory: async () => ({ data: [], hadError: true })
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // Opened in Dec 2026 for a contract that expired in March 2025 -> jumps directly to March 2025 window and returns bars!
    const dec2026Sec = Math.floor(Date.UTC(2026, 11, 18, 12, 0, 0) / 1000);
    const res1 = await sb.FyersAPI.getDeepHistory('NSE:NIFTY25MAR22000CE', '60', dec2026Sec - 30 * 86400, dec2026Sec);
    assert.equal(res1.hadError, false);
    assert.equal(res1.data.length, 1);
    assert.equal(res1.data[0].time, marchBarSec * 1000);
    assert.equal(res1.data[0].close, 125);
    assert.equal(sb.FyersExpiredFno.isKnownExpiredFno('NSE:NIFTY25MAR22000CE'), true);

    // Second fetch routes straight to Expired F&O endpoint (0 wasted Indus error calls)
    const indusBefore = indusCalls;
    await sb.FyersAPI.getDeepHistory('NSE:NIFTY25MAR22000CE', '15', marchBarSec - 86400, marchBarSec + 86400);
    assert.equal(indusCalls, indusBefore);

    const expDates = await sb.FyersExpiredFno.getExpiredFnoExpiryDates('NSE:NIFTY50-INDEX', '2025-03-01', '2025-03-31', sb.FyersAPI);
    assert.deepEqual(expDates.data.expiry_dates.options, ['2025-03-27']);
    const contracts = await sb.FyersExpiredFno.getExpiredFnoContracts('NSE:NIFTY50-INDEX', '2025-03-27', sb.FyersAPI);
    assert.equal(contracts.data.contracts.options[0], 'NSE:NIFTY25MAR22000CE');
    const searchHits = sb.FyersExpiredFno.getSearchFallbackSymbols('NSE:NIFTY25MAR22000CE', '', '');
    assert.equal(searchHits.length, 1);
    assert.equal(searchHits[0].type, 'option');
});

test('Zero-extension default makes 0 unproxied /indus or /gk CORS calls; Cloudflare Worker relay enforces strict security', async () => {
    const calledUrls = [];
    const jwtWithAtHash = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_ZERO_CORS', exp: Math.floor(Date.now() / 1000) + 10800 });
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (url) => {
            calledUrls.push(String(url));
            return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: [] }) };
        },
        FyersAPI: {
            token: 'APP123:API_TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'a1', webuiAccessToken: jwtWithAtHash }],
            getActiveAccount: () => ({ id: 'a1', webuiAccessToken: jwtWithAtHash }),
            isWebuiExpired: () => false,
            getHistory: async () => [],
            getDeepHistory: async (_s, _r, f) => ({ data: [{ time: f * 1000, open: 1, high: 2, low: 1, close: 2, volume: 10 }], verifiedHttp200: true, hadError: false })
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    const nowSec = Math.floor(Date.now() / 1000);
    const out = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 3600, nowSec - 60);
    assert.equal(out.data.length, 1);
    assert.equal(calledUrls.some((u) => u.includes('/indus/') || u.includes('/gk/')), false);
    const vSkip = await sb.FyersIndusHistory.verifyWebuiToken(jwtWithAtHash);
    assert.equal(vSkip.ok, false);
    assert.equal(calledUrls.some((u) => u.includes('/gk/verify_token')), false);

    // Load & verify Cloudflare Worker CORS relay security rules
    const workerSrc = fs.readFileSync(path.join(ROOT, 'tools/fyers-cors-worker/worker.js'), 'utf8').replace('export default ', 'globalThis.__workerExport = ');
    const upstreamCalls = [];
    const wSb = {
        URL,
        URLSearchParams,
        Headers,
        Response,
        fetch: async (target, init) => {
            upstreamCalls.push({ target: String(target), init });
            return new Response(JSON.stringify({ s: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
    };
    vm.runInNewContext(workerSrc, wSb);
    const mkReq = (u, origin = 'https://bunqi8.github.io', method = 'GET', hdrs = {}) => ({
        url: u,
        method,
        headers: new Headers({ ...(origin ? { Origin: origin } : {}), ...hdrs })
    });
    assert.equal((await wSb.__workerExport.fetch(mkReq('https://relay.workers.dev/indus/history?symbol=NSE:NIFTY50-INDEX&resolution=1D&from=1&to=2&token_id=t', 'https://evil.com'))).status, 403);
    assert.equal((await wSb.__workerExport.fetch(mkReq('https://relay.workers.dev/data/history', 'https://bunqi8.github.io'))).status, 404);
    assert.equal((await wSb.__workerExport.fetch(mkReq('https://relay.workers.dev/indus/history?symbol=NSE:NIFTY50-INDEX&resolution=1D&from=1&to=2&token_id=t', 'https://bunqi8.github.io', 'POST'))).status, 405);
    assert.equal((await wSb.__workerExport.fetch(mkReq('https://relay.workers.dev/gk/verify_token', 'https://bunqi8.github.io', 'GET', { Authorization: 'not_a_jwt' }))).status, 401);
    assert.equal((await wSb.__workerExport.fetch(mkReq('https://relay.workers.dev/history?symbol=NSE:NIFTY50-INDEX&resolution=1D&from=1&to=2&token_id=tid_ok', 'https://bunqi8.github.io'))).status, 401);
    const okRes = await wSb.__workerExport.fetch(mkReq('https://relay.workers.dev/history?symbol=NSE:NIFTY50-INDEX&resolution=1D&from=1&to=2&token_id=tid_ok&extra_bad=1', 'https://bunqi8-tv-app-feat-unified-order-ui.static.hf.space', 'GET', { Cookie: 'secret=1', Authorization: jwtWithAtHash }));
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('Access-Control-Allow-Origin'), 'https://bunqi8-tv-app-feat-unified-order-ui.static.hf.space');
    assert.equal(upstreamCalls[0].target.includes('https://api-t1.fyers.in/indus/history'), true);
    assert.equal(upstreamCalls[0].target.includes('extra_bad'), false);
    assert.equal(upstreamCalls[0].init.headers.Origin, 'https://trade.fyers.in');
    assert.equal(upstreamCalls[0].init.headers.Authorization, jwtWithAtHash);
    assert.equal(upstreamCalls[0].init.headers.Authorization.startsWith('Bearer '), false);
});

test('Bridge relay runs first, fails over to Worker then Data API, and NIFTY2631024500CE opens cleanly via Expired F&O', async () => {
    const bp = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.equal(bp.includes('not configured yet'), false);

    const jwtWithAtHash = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_BR_TEST', exp: Math.floor(Date.now() / 1000) + 10800 });
    const reqLog = [];
    let bridgeFail = false;
    const lsStore = new Map([['tv_fyers_cors_proxy_url', 'https://my-relay.workers.dev']]);
    const mar10Sec = Math.floor(Date.UTC(2026, 2, 10, 9, 15, 0) / 1000);
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: (k) => lsStore.get(k) ?? null, setItem: (k, v) => lsStore.set(k, String(v)) },
        indexedDB: makeFakeIndexedDb(),
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        MT5API: {
            endpoints: [{ id: 'ep1', enabled: true, status: 'online', url: 'https://my-bridge.example.com/gw_abc' }],
            getActiveEndpoint: () => ({ id: 'ep1', enabled: true, status: 'online', url: 'https://my-bridge.example.com/gw_abc' }),
            getReqHeaders: () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer br_k', 'X-Bridge-Key': 'br_k', 'X-Shield-Token': 'sh_t' })
        },
        fetch: async (url, init = {}) => {
            const u = String(url);
            reqLog.push({ url: u, headers: init.headers || {} });
            if (u.startsWith('https://my-bridge.example.com/gw_abc/api/fyers-relay/')) {
                if (bridgeFail) return { ok: false, status: 502, json: async () => ({ s: 'error' }) };
                return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: [[mar10Sec, 100, 110, 95, 108, 1200]] }) };
            }
            if (u.startsWith('https://my-relay.workers.dev/history')) {
                return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: [[mar10Sec - 300, 99, 105, 98, 104, 800]] }) };
            }
            if (u.includes('/data/history/fno/expired/historical-data')) {
                const parsedU = new URL(u);
                assert.equal(parsedU.searchParams.get('date_format'), '1');
                assert.equal(parsedU.searchParams.get('resolution'), '1D');
                return { ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, columns: ['timestamp', 'open', 'high', 'low', 'close', 'volume'], candles: [[mar10Sec, 101, 112, 99, 111, 2000]] }) };
            }
            return { ok: false, status: 422, json: async () => ({ s: 'error', code: -300, message: 'Please provide a valid symbol' }) };
        },
        FyersAPI: {
            token: 'APP123:API_TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'a1', webuiAccessToken: jwtWithAtHash, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }],
            getActiveAccount: () => ({ id: 'a1', webuiAccessToken: jwtWithAtHash, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }),
            isWebuiExpired: () => false,
            isRefreshExpired: () => true,
            getHistory: async () => [],
            getDeepHistory: async () => ({ data: [], hadError: true })
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // 1. Bridge primary runs first for Indus & passes raw WebUI token in X-Fyers-Auth (no Bearer prefix)
    const rBridge = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', mar10Sec - 1800, mar10Sec + 300);
    assert.equal(rBridge.data.length, 1);
    assert.equal(reqLog[0].url.startsWith('https://my-bridge.example.com/gw_abc/api/fyers-relay/history'), true);
    assert.equal(reqLog[0].headers['X-Bridge-Key'], 'br_k');
    assert.equal(reqLog[0].headers['X-Fyers-Auth'], jwtWithAtHash);
    assert.equal(reqLog[0].headers['X-Fyers-Auth'].startsWith('Bearer '), false);

    // 2. When Bridge fails, it fails over to Worker relay & passes raw WebUI token in authorization (no Bearer prefix)
    bridgeFail = true;
    const rWorker = await sb.FyersAPI.getDeepHistory('NSE:BANKNIFTY-INDEX', '5', mar10Sec - 1800, mar10Sec + 300);
    assert.equal(rWorker.data.length, 1);
    const workerHit = reqLog.find((x) => x.url.startsWith('https://my-relay.workers.dev/history'));
    assert.ok(workerHit);
    assert.equal(workerHit.headers.authorization, jwtWithAtHash);
    assert.equal(workerHit.headers.authorization.startsWith('Bearer '), false);

    // 3. Weekly expired option NIFTY2631024500CE routes cleanly to Expired F&O with date_format=1 and resolution=1D
    const expMod = sb.FyersExpiredFno;
    assert.equal(expMod.isFnoContractSymbol('NSE:NIFTY2631024500CE'), true);
    const eRes = await expMod.fetchExpiredFnoChunk({ symbol: 'NSE:NIFTY2631024500CE', resolution: 'D', fromSec: mar10Sec - 86400, toSec: mar10Sec }, sb.FyersAPI);
    assert.equal(eRes.ok, true);
    assert.equal(eRes.bars[0].close, 111);
});

test('resolveWebuiAuth checks /gk/verify_token before refreshing, single-flights parallel calls, and never spams refresh', async () => {
    const validJwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_NO_SPAM', exp: Math.floor(Date.now() / 1000) + 10800 });
    const expiredJwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_EXPIRED', exp: Math.floor(Date.now() / 1000) - 60 });
    const rotatedJwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_ROTATED', exp: Math.floor(Date.now() / 1000) + 10800 });
    let activeTok = validJwt;
    let verifyStatus = 200;
    let refreshCalls = 0;
    let verifyCalls = 0;
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: (k) => (k === 'tv_fyers_cors_proxy_url' ? 'https://my-relay.workers.dev' : null), setItem: () => {} },
        indexedDB: makeFakeIndexedDb(),
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (url) => {
            if (String(url).includes('/verify_token')) {
                verifyCalls++;
                return verifyStatus === 200
                    ? { ok: true, status: 200, json: async () => ({ s: 'ok', code: 200 }) }
                    : { ok: false, status: 401, json: async () => ({ s: 'error', code: -16, message: 'invalid token' }) };
            }
            return { ok: true, status: 200, json: async () => ({ s: 'ok' }) };
        },
        FyersAPI: {
            token: 'APP:TOK',
            getAccounts: () => [{ id: 'a1', webuiAccessToken: activeTok }],
            getActiveAccount: () => ({ id: 'a1', webuiAccessToken: activeTok }),
            isWebuiExpired: () => false,
            isRefreshExpired: () => false,
            refreshAccountToken: async () => {
                refreshCalls++;
                activeTok = rotatedJwt;
                return { success: true };
            }
        },
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // 1. Even if verifyOnIssue=true is called concurrently 3 times on a valid token, /gk/verify_token runs once and refreshCalls stays 0!
    const [r1, r2, r3] = await Promise.all([
        sb.FyersIndusHistory.resolveWebuiAuth(sb.FyersAPI, true),
        sb.FyersIndusHistory.resolveWebuiAuth(sb.FyersAPI, true),
        sb.FyersIndusHistory.resolveWebuiAuth(sb.FyersAPI, true)
    ]);
    assert.equal(verifyCalls, 1);
    assert.equal(refreshCalls, 0);
    assert.equal(r1.tokenId, 'gAAA_NO_SPAM');
    assert.equal(r2.tokenId, 'gAAA_NO_SPAM');
    assert.equal(r3.tokenId, 'gAAA_NO_SPAM');

    // 2. Only when token is expired / verify fails does it refresh once (and cooldown prevents repeat bursts)
    activeTok = expiredJwt;
    verifyStatus = 401;
    const [e1, e2] = await Promise.all([
        sb.FyersIndusHistory.resolveWebuiAuth(sb.FyersAPI, true),
        sb.FyersIndusHistory.resolveWebuiAuth(sb.FyersAPI, true)
    ]);
    assert.equal(refreshCalls, 1);
    assert.equal(e1.tokenId, 'gAAA_ROTATED');
    assert.equal(e2.tokenId, 'gAAA_ROTATED');
});
