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
