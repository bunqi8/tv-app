import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeJwt(payload) {
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'HS256', typ: 'JWT' })}.${b(payload)}.sig`;
}

function decryptE2e(blob, secret) {
    const parts = String(blob || '').split(':');
    assert.equal(parts.length, 4);
    assert.equal(parts[0], 'e2e');
    assert.equal(parts[1], 'v1');
    const iv = Buffer.from(parts[2], 'base64');
    const raw = Buffer.from(parts[3], 'base64');
    const ct = raw.subarray(0, raw.length - 16);
    const tag = raw.subarray(raw.length - 16);
    const key = crypto.createHash('sha256').update(String(secret).trim(), 'utf8').digest();
    const dec = crypto.createDecipheriv('aes-256-gcm', key, iv);
    dec.setAuthTag(tag);
    return JSON.parse(Buffer.concat([dec.update(ct), dec.final()]).toString('utf8'));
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

function createSandbox(fetchFn, bridgeSecret = 'br_secret_test_key_123') {
    const jwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_SECRET_TOKEN_ID', exp: Math.floor(Date.now() / 1000) + 10800 });
    const webcrypto = crypto.webcrypto;
    const ls = new Map();
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        crypto: webcrypto,
        TextEncoder,
        TextDecoder,
        Uint8Array,
        URL,
        URLSearchParams,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        localStorage: { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)) },
        indexedDB: makeFakeIndexedDb(),
        fetch: fetchFn,
        MT5API: {
            getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: bridgeSecret }),
            getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey }),
            _getCleanSecret: (v) => String(v || '').trim(),
            async encryptE2EPayload(plaintext, apiKey) {
                const rawKey = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(String(apiKey).trim()));
                const key = await webcrypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
                const iv = webcrypto.getRandomValues(new Uint8Array(12));
                const ct = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
                return `e2e:v1:${Buffer.from(iv).toString('base64')}:${Buffer.from(ct).toString('base64')}`;
            }
        },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [{ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }],
            getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: jwt, webuiExpiresAt: Math.floor(Date.now() / 1000) + 10800 }),
            isWebuiExpired: () => false,
            isRefreshExpired: () => false,
            getHistory: async () => [],
            getDeepHistory: async () => ({ data: [], hadError: true })
        },
        CustomEvent: function (n, d) { return { n, d }; },
        dispatchEvent: () => {},
        Intl,
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);
    return { sb, jwt, bridgeSecret };
}

test('Bridge relay encrypts auth+token_id with AES-256-GCM E2E, omits token_id from URL, serializes concurrent fetches, and avoids false gap coverage', async () => {
    const reqs = [];
    const nowSec = Math.floor(Date.now() / 1000);
    let failHistoryOnce = false;
    let truncateCallCount = 0;

    const { sb, jwt, bridgeSecret } = createSandbox(async (url, opts = {}) => {
        const u = String(url);
        const h = opts.headers || {};
        reqs.push({ url: u, headers: h });
        if (u.includes('/verify_token')) {
            return { ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, fy_id: 'FY1', app_id: '2' }) };
        }
        if (u.includes('/multiSymbols')) {
            return { ok: true, status: 200, json: async () => ({ s: 'ok', data: [{ s: 'ok', value: [{ symbol: 'NSE:NIFTY26DECFUT', tick_size: 0.1, lot_size: 65 }] }] }) };
        }
        if (u.includes('/history')) {
            if (failHistoryOnce) return { ok: false, status: 500, json: async () => ({ s: 'error', message: 'upstream_500' }) };
            await new Promise((r) => setTimeout(r, 15));
            const qp = new URL(u).searchParams;
            const f = Number(qp.get('from'));
            const t = Number(qp.get('to'));
            if (truncateCallCount > 0) {
                truncateCallCount++;
                if (truncateCallCount > 2) return { ok: false, status: 500, json: async () => ({ s: 'error', message: 'upstream_500' }) };
                const startTs = t - 86400;
                const bars = Array.from({ length: 420 }, (_, i) => [startTs + i * 60, 100, 101, 99, 100.5, 10]);
                return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: bars }) };
            }
            const mid = Math.max(f + 60, t - 1800);
            return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: [[mid, 25000, 25050, 24990, 25020, 500]] }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
    });

    // 1. Concurrent calls for same (symbol, resolution) serialize into ONE Indus HTTP call, with E2E header and zero token_id in URL
    const [r1, r2] = await Promise.all([
        sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 7200, nowSec - 3600),
        sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 7200, nowSec - 3600)
    ]);
    const histReqs = reqs.filter((r) => r.url.includes('/api/fyers-relay/history'));
    assert.equal(histReqs.length, 1);
    assert.equal(r1.data.length, 1);
    assert.equal(r2.data.length, 1);
    assert.equal(histReqs[0].url.includes('token_id='), false);
    assert.equal(histReqs[0].headers['X-Fyers-Auth'], undefined);
    assert.equal(histReqs[0].headers.authorization, undefined);
    const decHist = decryptE2e(histReqs[0].headers['X-Fyers-Auth-E2E'], bridgeSecret);
    assert.equal(decHist.auth, jwt);
    assert.equal(decHist.token_id, 'gAAA_SECRET_TOKEN_ID');

    await sb.FyersIndusHistory.resolveWebuiAuth(sb.FyersAPI, true);
    const verifyHit = reqs.find((r) => r.url.includes('/api/fyers-relay/verify_token'));
    assert.ok(verifyHit);
    assert.equal(decryptE2e(verifyHit.headers['X-Fyers-Auth-E2E'], bridgeSecret).auth, jwt);

    // 2. Subsequent read hits IndexedDB directly with ZERO extra API calls
    await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 7200, nowSec - 3600);
    assert.equal(reqs.filter((r) => r.url.includes('/api/fyers-relay/history')).length, 1);

    // 3. multiSymbols also uses X-Fyers-Auth-E2E
    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT']);
    const symHit = reqs.find((r) => r.url.includes('/api/fyers-relay/multiSymbols'));
    assert.ok(symHit);
    assert.equal(symHit.headers['X-Fyers-Auth'], undefined);
    assert.equal(decryptE2e(symHit.headers['X-Fyers-Auth-E2E'], bridgeSecret).auth, jwt);

    // 4. Failed HTTP 500 does NOT mark gap covered
    failHistoryOnce = true;
    const failRes = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '1', nowSec - 3600, nowSec - 600);
    assert.equal(failRes.hadError, true);
    const failRead = await sb.TVBarCache.readBars('FYERS', 'NSE:NIFTY50-INDEX', '1', nowSec - 3600, nowSec - 600);
    assert.equal(failRead.ranges.length, 0);

    // 5. Server-truncated chunk (>=400 bars starting much later than curFrom) steps from firstBarSec and leaves older unreturned days uncovered if subsequent chunk fails
    failHistoryOnce = false;
    truncateCallCount = 1;
    const truncTo = nowSec - 300;
    const truncFrom = nowSec - 12 * 86400;
    await sb.FyersAPI.getDeepHistory('NSE:SBIN-EQ', '5', truncFrom, truncTo);
    const sbinReqs = reqs.filter((r) => r.url.includes('NSE%3ASBIN-EQ'));
    assert.equal(sbinReqs.length, 2);
    assert.equal(Number(new URL(sbinReqs[1].url).searchParams.get('to')), truncTo - 86400);
    const truncRead = await sb.TVBarCache.readBars('FYERS', 'NSE:SBIN-EQ', '5', truncFrom, truncTo);
    assert.equal(truncRead.ranges.some((r) => r.start <= truncTo - 3 * 86400), false);
});

test('Expired F&O routes straight to Expired endpoint without calling Indus, bridge Failed to fetch fails over to full 95d Data API, and short no_data never triggers false isEnd', async () => {
    const reqs = [];
    const nowSec = Math.floor(Date.now() / 1000);
    let activeEndpointUrl = 'https://dead-tunnel.example.com/gw_1';
    let bridgeThrows = false;
    let backupCalls = 0;

    const jwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_TID2', exp: nowSec + 10800 });
    const webcrypto = crypto.webcrypto;
    const ls = new Map();
    const dec09_2025 = Math.floor(Date.UTC(2025, 11, 9, 9, 15, 0) / 1000);
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        crypto: webcrypto,
        TextEncoder,
        TextDecoder,
        Uint8Array,
        URL,
        URLSearchParams,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        localStorage: { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)) },
        indexedDB: makeFakeIndexedDb(),
        fetch: async (url) => {
            const u = String(url);
            reqs.push(u);
            if (u.includes('dead-tunnel') && bridgeThrows) throw new TypeError('Failed to fetch');
            if (u.includes('/data/history/fno/expired/historical-data')) {
                return { ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, candles: [[dec09_2025 - 3600, 110, 120, 105, 118, 900]] }) };
            }
            if (u.includes('/api/fyers-relay/history')) {
                if (u.includes('NSE%3AHOLIDAY-EQ')) {
                    return { ok: true, status: 200, json: async () => ({ s: 'no_data' }) };
                }
                return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: [[nowSec - 1800, 300, 305, 298, 302, 40]] }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        },
        MT5API: {
            getActiveEndpoint: () => ({ url: activeEndpointUrl, status: 'online', enabled: true, apiKey: 'k1' }),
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
            getDeepHistory: async (_sym, _res, f, t) => {
                backupCalls++;
                const fullStart = t - 95 * 86400;
                const oldBar = { time: (t - 85 * 86400) * 1000, open: 200, high: 210, low: 195, close: 205, volume: 50 };
                const curBar = { time: (f + 300) * 1000, open: 250, high: 255, low: 248, close: 252, volume: 60 };
                return { data: [curBar], fullData: [oldBar, curBar], fetchedFromSec: fullStart, verifiedHttp200: true, isEnd: false, hadError: false };
            }
        },
        CustomEvent: function (n, d) { return { n, d }; },
        dispatchEvent: () => {},
        Intl,
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);

    // 1. Expired F&O NSE:NIFTY25D0925900CE bypasses /indus/history completely & marks post-expiry covered
    assert.equal(sb.FyersExpiredFno.isKnownExpiredFno('NSE:NIFTY25D0925900CE', nowSec), true);
    const exp1 = await sb.FyersAPI.getDeepHistory('NSE:NIFTY25D0925900CE', '5', nowSec - 5 * 86400, nowSec - 60);
    assert.equal(exp1.data.length, 1);
    assert.equal(exp1.isEnd, false);
    assert.equal(reqs.some((u) => u.includes('/api/fyers-relay/history')), false);
    assert.equal(reqs.filter((u) => u.includes('/expired/historical-data')).length, 1);
    const expReload = await sb.FyersAPI.getDeepHistory('NSE:NIFTY25D0925900CE', '5', nowSec - 5 * 86400, nowSec - 60);
    assert.equal(reqs.filter((u) => u.includes('/expired/historical-data')).length, 1);
    assert.equal(expReload.nextBarTimeSec > 0 && expReload.nextBarTimeSec <= dec09_2025, true);

    // 2. Short 2-day holiday gap after existing cached range returning no_data on Indus must NEVER set isEnd=true
    await sb.TVBarCache.saveBars('FYERS', 'NSE:HOLIDAY-EQ', '5', [{ time: (nowSec - 20 * 86400) * 1000, open: 10, high: 11, low: 9, close: 10.5, volume: 1 }], { fromSec: nowSec - 30 * 86400, toSec: nowSec - 10 * 86400, verifiedHttp200: true });
    const hol = await sb.FyersAPI.getDeepHistory('NSE:HOLIDAY-EQ', '5', nowSec - 10 * 86400, nowSec - 8 * 86400);
    assert.equal(hol.isEnd, false);

    // 3. Bridge "Failed to fetch" falls back cleanly to Data API, saves full 95d fullData into TVBarCache, then recovers immediately when tunnel URL rotates
    bridgeThrows = true;
    const fb = await sb.FyersAPI.getDeepHistory('MCX:GOLDM26DEC121000PE', '5', nowSec - 5 * 86400, nowSec - 120);
    assert.equal(backupCalls, 1);
    assert.equal(fb.hadError, false);
    const cachedOld = await sb.FyersAPI.getDeepHistory('MCX:GOLDM26DEC121000PE', '5', nowSec - 90 * 86400, nowSec - 80 * 86400);
    assert.equal(backupCalls, 1);
    assert.equal(cachedOld.data.length, 1);
    assert.equal(cachedOld.data[0].close, 205);

    activeEndpointUrl = 'https://fresh-tunnel.example.com/gw_2';
    const rec = await sb.FyersAPI.getDeepHistory('NSE:RELIANCE-EQ', '5', nowSec - 3600, nowSec - 60);
    assert.equal(rec.data.length, 1);
    assert.equal(reqs.some((u) => u.includes('fresh-tunnel.example.com/gw_2/api/fyers-relay/history')), true);

    // 4. Coalescing multiple nearby gaps in planGapRequests keeps calls to 1
    const coalesced = sb.TVBarCache.planGapRequests(
        [{ from: 1000, to: 5000 }, { from: 10000, to: 15000 }],
        { windowSec: 95 * 86400, liveTailSec: 600, nowSec }
    );
    assert.equal(coalesced.length, 1);
    assert.equal(coalesced[0].from, 1000);
    assert.equal(coalesced[0].to, 15000);
});

test('SCHEMA_VER 2 heals stale IDB ranges, background prefetch fills full 1y past 100d Indus caps, and HTTP 200 error retries 100d on Indus', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const reqs = [];
    let backupCalls = 0;
    let firstErrRetried = false;

    const { sb } = createSandbox(async (url) => {
        const u = String(url);
        reqs.push(u);
        if (u.includes('/api/fyers-relay/history')) {
            const qp = new URL(u).searchParams;
            const sym = qp.get('symbol');
            const f = Number(qp.get('from'));
            const t = Number(qp.get('to'));
            if (sym === 'NSE:SHRINK-EQ' && (t - f) > 120 * 86400) {
                firstErrRetried = true;
                return { ok: true, status: 200, json: async () => ({ s: 'error', code: -99, message: 'range_too_large' }) };
            }
            const chunkStart = Math.max(f, t - 100 * 86400);
            const count = 420;
            const step = Math.max(300, Math.floor((t - chunkStart) / count));
            const bars = Array.from({ length: count }, (_, i) => [chunkStart + i * step, 100, 105, 95, 102, 50]);
            return { ok: true, status: 200, json: async () => ({ s: 'ok', candles: bars }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
    });
    sb.FyersAPI.getDeepHistory = async function (s, r, f, t) {
        return { data: [], isEnd: false, hadError: true };
    };
    delete sb.FyersAPI._indusHistoryHooked;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);
    sb.FyersAPI.getDeepHistory = (() => {
        const hooked = sb.FyersAPI.getDeepHistory;
        return async function (...args) {
            if (args[0] === 'NSE:NEVER_CALLED') backupCalls++;
            return hooked.apply(this, args);
        };
    })();

    // 1. Pre-v2 stale IDB record with bogus isEnd:true and only 1 recent bar heals cleanly on readBars
    const idb = await new Promise((r) => { const req = sb.indexedDB.open('tv_compressed_bar_cache_v1', 1); req.onsuccess = () => r(req.result); });
    const recentTs = (nowSec - 3 * 86400) * 1000;
    const staleKey = 'FYERS|MCX:GOLDM26DEC121000PE|5';
    const enc = await sb.TVBarCache.encodeBars([{ time: recentTs, open: 10, high: 12, low: 9, close: 11, volume: 5 }], staleKey);
    await new Promise((resolve) => {
        const tx = idb.transaction(['meta', 'blobs'], 'readwrite');
        tx.objectStore('meta').put({ key: staleKey, broker: 'FYERS', symbol: 'MCX:GOLDM26DEC121000PE', res: '5', tier: 'intraday', ranges: [{ start: nowSec - 365 * 86400, end: nowSec - 60, isEnd: true }], barCount: 1, codec: enc.codec, compressedBytes: enc.payload.byteLength, earliestMs: recentTs, latestMs: recentTs, updatedAt: Date.now() });
        tx.objectStore('blobs').put({ key: staleKey, codec: enc.codec, payload: enc.payload, updatedAt: Date.now() });
        tx.oncomplete = resolve;
    });
    const healed = await sb.FyersAPI.getDeepHistory('MCX:GOLDM26DEC121000PE', '5', nowSec - 90 * 86400, nowSec - 5 * 86400);
    assert.equal(healed.data.length > 100, true);
    assert.equal(healed.isEnd, false);

    // 2. Server-capped 100d Indus response schedules background 1y completion -> scrollbacks use 0 extra calls
    const n1 = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 5 * 86400, nowSec - 60);
    assert.equal(n1.data.length > 0, true);
    await sb.FyersIndusHistory.waitForBackgroundFill();
    const afterBg = reqs.filter((u) => u.includes('NSE%3ANIFTY50-INDEX')).length;
    assert.equal(afterBg > 1, true);
    const s180 = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 180 * 86400, nowSec - 160 * 86400);
    const s300 = await sb.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', nowSec - 300 * 86400, nowSec - 280 * 86400);
    assert.equal(s180.data.length > 0 && s300.data.length > 0, true);
    assert.equal(reqs.filter((u) => u.includes('NSE%3ANIFTY50-INDEX')).length, afterBg);

    // 3. HTTP 200 { s: 'error' } on 365d retries 100d directly on Indus with 0 Data API fallback
    const sh = await sb.FyersAPI.getDeepHistory('NSE:SHRINK-EQ', '5', nowSec - 5 * 86400, nowSec - 60);
    assert.equal(firstErrRetried, true);
    assert.equal(sh.data.length > 0, true);
    assert.equal(backupCalls, 0);
});
