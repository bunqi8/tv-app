import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TVStorageVault = require(path.join(ROOT, 'public/features/storage_quota_vault.js'));

class QuotaStorage {
    constructor(maxChars = 1000) {
        this.maxChars = maxChars;
        this.map = new Map();
        this.removedLog = [];
    }
    usedChars() {
        let n = 0;
        for (const [k, v] of this.map.entries()) n += String(k).length + String(v).length;
        return n;
    }
    get length() { return this.map.size; }
    key(i) { return Array.from(this.map.keys())[i] ?? null; }
    getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
    removeItem(k) {
        this.removedLog.push(k);
        this.map.delete(String(k));
    }
    setItem(k, v) {
        const key = String(k);
        const val = String(v);
        const prev = this.map.has(key) ? (key.length + this.map.get(key).length) : 0;
        const nextTotal = this.usedChars() - prev + key.length + val.length;
        if (nextTotal > this.maxChars) {
            this.quotaErrors = (this.quotaErrors || 0) + 1;
            const err = new Error(`Failed to execute 'setItem' on 'Storage': Setting the value of '${key}' exceeded the quota.`);
            err.name = 'QuotaExceededError';
            err.code = 22;
            throw err;
        }
        this.map.set(key, val);
    }
}

function createFakeIndexedDB({ failPut = false } = {}) {
    const stores = new Map();
    const makeReq = (run) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
        queueMicrotask(() => run(req));
        return req;
    };
    const db = {
        objectStoreNames: { contains: (name) => stores.has(name) },
        createObjectStore: (name, opts) => {
            if (!stores.has(name)) stores.set(name, { keyPath: opts.keyPath, rows: new Map() });
        },
        transaction: (storeName, mode) => {
            const st = stores.get(storeName);
            const tx = { oncomplete: null, onerror: null, onabort: null };
            let settled = false;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                queueMicrotask(() => {
                    if (ok && tx.oncomplete) tx.oncomplete();
                    if (!ok && tx.onerror) tx.onerror(new Error('IDB tx failed'));
                });
            };
            tx.objectStore = () => ({
                put: (rec) => {
                    if (failPut || mode !== 'readwrite' || !st) {
                        finish(false);
                        return;
                    }
                    st.rows.set(rec[st.keyPath], structuredClone(rec));
                    finish(true);
                },
                delete: (k) => {
                    if (mode !== 'readwrite' || !st) { finish(false); return; }
                    st.rows.delete(k);
                    finish(true);
                },
                get: (k) => makeReq((req) => {
                    req.result = st && st.rows.has(k) ? structuredClone(st.rows.get(k)) : undefined;
                    if (req.onsuccess) req.onsuccess();
                }),
                getAll: () => makeReq((req) => {
                    req.result = st ? Array.from(st.rows.values()).map((r) => structuredClone(r)) : [];
                    if (req.onsuccess) req.onsuccess();
                })
            });
            return tx;
        }
    };
    return {
        stores,
        open: () => makeReq((req) => {
            req.result = db;
            if (req.onupgradeneeded) req.onupgradeneeded({ target: { result: db } });
            if (req.onsuccess) req.onsuccess({ target: { result: db } });
        })
    };
}

test('safeSetRaw recovers from QuotaExceededError on tv_charts by shedding archive/backup/mt5_symbols cleanly', () => {
    const ls = new QuotaStorage(5000);
    const scripts = { Alpha: '(() => ({ name: "Alpha" }))' };
    ls.setItem('tv_local_indicators', JSON.stringify(scripts));
    ls.setItem('tv_local_indicators_backup', JSON.stringify(scripts));
    ls.setItem('tv_local_indicators_archive', JSON.stringify([{ timestamp: 1, data: scripts }]));
    ls.setItem('mt5_symbols_acc1', JSON.stringify([{ name: 'XAUUSD' }, { name: 'EURUSD' }]));
    ls.setItem('tv_charts', JSON.stringify([{ id: 'c1', name: 'Main' }]));
    ls.maxChars = ls.usedChars() + 25;

    const biggerCharts = JSON.stringify([{ id: 'c1', name: 'Main', content: 'x'.repeat(120) }]);
    const pending = {};
    const mt5Cache = new Map();

    const ok = TVStorageVault.safeSetRaw(ls, 'tv_charts', biggerCharts, { pending, mt5Cache, label: 'charts' });
    assert.equal(ok, true);
    assert.equal(ls.quotaErrors, 1);
    assert.equal(ls.getItem('tv_charts'), biggerCharts);
    assert.equal(ls.getItem('tv_local_indicators_archive'), null);
    assert.equal(ls.getItem('tv_local_indicators_backup'), null);
    assert.equal(ls.getItem('mt5_symbols_acc1'), null);
    assert.deepEqual(JSON.parse(ls.getItem('tv_local_indicators')), scripts);
    assert.equal(pending.archives.length, 1);
    assert.deepEqual(pending.backup, scripts);
    assert.equal(mt5Cache.get('acc1').length, 2);
});

test('migrateLegacyToIdb commits + verifies IDB readback BEFORE removing localStorage keys', async () => {
    const ls = new QuotaStorage(5000);
    const scripts = { Beta: '(() => ({ name: "Beta" }))' };
    ls.setItem('tv_local_indicators', JSON.stringify(scripts));
    ls.setItem('tv_local_indicators_backup', JSON.stringify(scripts));
    ls.setItem('tv_local_indicators_archive', JSON.stringify([{ timestamp: 100, reason: 'snap', data: scripts }]));
    ls.setItem('mt5_symbols_777', JSON.stringify([{ name: 'BTCUSD' }]));

    // 1. Failing IDB must NOT remove any legacy localStorage keys
    const failingIdb = createFakeIndexedDB({ failPut: true });
    await TVStorageVault.migrateLegacyToIdb({ ls, idb: failingIdb });
    assert.ok(ls.getItem('tv_local_indicators_backup'));
    assert.ok(ls.getItem('tv_local_indicators_archive'));
    assert.ok(ls.getItem('mt5_symbols_777'));

    // 2. Working IDB persists + verifies + deletes redundant LS keys
    const goodIdb = createFakeIndexedDB();
    const cacheMap = new Map();
    const res = await TVStorageVault.migrateLegacyToIdb({ ls, idb: goodIdb, mt5Cache: cacheMap });
    assert.ok(res.migrated.includes('tv_local_indicators_backup'));
    assert.ok(res.migrated.includes('tv_local_indicators_archive'));
    assert.ok(res.migrated.includes('mt5_symbols_777'));
    assert.equal(ls.getItem('tv_local_indicators_backup'), null);
    assert.equal(ls.getItem('tv_local_indicators_archive'), null);
    assert.equal(ls.getItem('mt5_symbols_777'), null);
    assert.deepEqual(JSON.parse(ls.getItem('tv_local_indicators')), scripts);
    assert.equal(cacheMap.get('777').length, 1);
    const bakRow = await TVStorageVault.idbGet(TVStorageVault.STORE_IND_VAULT, 'backup', goodIdb);
    assert.deepEqual(bakRow.data, scripts);
});

test('migrateLegacyToIdb heals corrupted/empty primary indicators from IDB backup', async () => {
    const goodIdb = createFakeIndexedDB();
    const scripts = { Restored: '(() => ({ name: "Restored" }))' };
    await TVStorageVault.putIndicatorBackup(scripts, goodIdb);

    const ls = new QuotaStorage(5000);
    ls.setItem('tv_local_indicators', '{corrupt');
    const res = await TVStorageVault.migrateLegacyToIdb({ ls, idb: goodIdb });
    assert.equal(res.recoveredPrimary, true);
    assert.deepEqual(JSON.parse(ls.getItem('tv_local_indicators')), scripts);
});

test('putMt5Symbols compacts large symbol lists to IDB and hydrates cacheMap cleanly', async () => {
    const idb = createFakeIndexedDB();
    const ls = new QuotaStorage(2000);
    const big = Array.from({ length: 650 }, (_, i) => ({ name: `SYM${i}`, category: 'FX', digits: 2, extraHugeField: 'zzz'.repeat(10) }));
    ls.setItem('mt5_symbols_acc9', JSON.stringify(big.slice(0, 5)));

    const ok = await TVStorageVault.putMt5Symbols('acc9', big, idb, ls);
    assert.equal(ok, true);
    assert.equal(ls.getItem('mt5_symbols_acc9'), null);

    const hydrated = new Map();
    const count = await TVStorageVault.hydrateMt5Symbols(hydrated, idb);
    assert.equal(count, 1);
    assert.equal(hydrated.get('acc9').length, 650);
    assert.equal(hydrated.get('acc9')[0].extraHugeField, undefined);
});

test('TVLocalStore.saveIndicator recovers quota cleanly and throws on unrecoverable failure', async () => {
    const ls = new QuotaStorage(5000);
    const existing = { OldOne: '(() => ({ name: "OldOne" }))' };
    ls.setItem('tv_local_indicators', JSON.stringify(existing));
    ls.setItem('tv_local_indicators_backup', JSON.stringify(existing));
    ls.setItem('tv_local_indicators_archive', JSON.stringify([{ timestamp: 1, data: existing }]));
    ls.setItem('mt5_symbols_55', JSON.stringify([{ name: 'XAUUSD', pad: 'x'.repeat(120) }]));
    ls.maxChars = ls.usedChars() + 25;

    const code = fs.readFileSync(path.join(ROOT, 'public/custom_indicators.js'), 'utf8');
    const sandbox = {
        window: null,
        localStorage: ls,
        console,
        Blob: globalThis.Blob,
        URL: globalThis.URL,
        document: { createElement: () => ({ click() {} }), body: { appendChild() {}, removeChild() {} } }
    };
    sandbox.window = sandbox;
    vm.runInNewContext(code, sandbox);

    const saved = sandbox.TVLocalStore.saveIndicator('NewInd', '(() => ({ name: "NewInd", body: "' + 'a'.repeat(110) + '" }))');
    assert.ok(saved.NewInd);
    assert.equal(ls.quotaErrors, 1);
    assert.equal(ls.getItem('tv_local_indicators_archive'), null);
    assert.equal(ls.getItem('tv_local_indicators_backup'), null);
    assert.equal(ls.getItem('mt5_symbols_55'), null);
    assert.equal(sandbox.__tvStorageBoot.pending.archives.length, 2);

    // Now test unrecoverable quota overflow: saveIndicator MUST throw instead of swallowing silently
    assert.throws(() => {
        sandbox.TVLocalStore.saveIndicator('TooBig', 'x'.repeat(2000));
    }, /QuotaExceededError|quota/i);
});

test('custom_indicators_ui and local_folder_sync flush pending chart save before reload', () => {
    const mainCode = fs.readFileSync(path.join(ROOT, 'public/main.js'), 'utf8');
    const uiCode = fs.readFileSync(path.join(ROOT, 'public/custom_indicators_ui.js'), 'utf8');
    const lfsCode = fs.readFileSync(path.join(ROOT, 'public/features/local_folder_sync/index.js'), 'utf8');

    assert.match(mainCode, /window\.__tvFlushChartSave\s*=/);
    assert.match(mainCode, /TVLazyLoadFeature\('features\/storage_quota_vault\.js/);
    assert.match(mainCode, /valid\.length\s*!==\s*ch\.length/);
    assert.match(mainCode, /window\.addEventListener\('pagehide',\s*flushIfDirty\)/);
    assert.match(uiCode, /window\.__tvFlushChartSave/);
    assert.match(uiCode, /if \(sameOnChart\) return;/);
    assert.match(lfsCode, /root\.__tvFlushChartSave/);
});

test('safeSetRaw Tier-2 reclaims disposable caches while sparing core charts and indicators', () => {
    const ls = new QuotaStorage(5000);
    const ind = { KeepMe: '(() => ({ name: "KeepMe" }))' };
    ls.setItem('tv_local_indicators', JSON.stringify(ind));
    ls.setItem('tv_asset_manifest_snap_v1::https://example.test/old/', 'x'.repeat(140));
    ls.setItem('mt5_history_cache_111', JSON.stringify([{ ticket: 1, pad: 'h'.repeat(90) }]));
    ls.setItem('tv_fr_timeline_ring', JSON.stringify([{ t: 1, p: 'z'.repeat(80) }]));
    ls.maxChars = ls.usedChars() + 20;

    const ok = TVStorageVault.safeSetRaw(ls, 'tv_charts', JSON.stringify([{ id: 'c2', content: 'y'.repeat(120) }]), { label: 'charts' });
    assert.equal(ok, true);
    assert.equal(ls.quotaErrors, 2); // Tier 1 retry hits quota -> Tier 2 reclaims -> retry succeeds
    assert.equal(ls.getItem('tv_asset_manifest_snap_v1::https://example.test/old/'), null);
    assert.equal(ls.getItem('mt5_history_cache_111'), null);
    assert.equal(ls.getItem('tv_fr_timeline_ring'), null);
    assert.deepEqual(JSON.parse(ls.getItem('tv_local_indicators')), ind);
});

test('migrateLegacyToIdb backs up valid tv_charts and recovers wiped/corrupt tv_charts', async () => {
    const idb = createFakeIndexedDB();
    const charts = [{ id: 'layout_1', name: 'Main', symbol: 'XAUUSD', resolution: '5', content: '{"charts":[]}' }];
    const ls1 = new QuotaStorage(5000);
    ls1.setItem('tv_charts', JSON.stringify(charts));
    await TVStorageVault.migrateLegacyToIdb({ ls: ls1, idb });

    const ls2 = new QuotaStorage(5000);
    ls2.setItem('tv_charts', '[]');
    const res = await TVStorageVault.migrateLegacyToIdb({ ls: ls2, idb });
    assert.equal(res.recoveredCharts, true);
    assert.deepEqual(JSON.parse(ls2.getItem('tv_charts')), charts);
});

test('installGlobalQuotaShield heals native TradingView Storage.prototype.setItem quota failures', () => {
    const ls = new QuotaStorage(5000);
    ls.setItem('tv_local_indicators', JSON.stringify({ Ind: '(() => ({ name: "Ind" }))' }));
    ls.setItem('tv_local_indicators_archive', JSON.stringify([{ timestamp: 1, data: { x: 'a'.repeat(120) } }]));
    ls.maxChars = ls.usedChars() + 10;

    function MockStorage() {}
    MockStorage.prototype.setItem = function (k, v) { return ls.setItem(k, v); };
    const win = { Storage: MockStorage, localStorage: ls };
    const wrapped = TVStorageVault.installGlobalQuotaShield(win);
    assert.equal(wrapped, true);

    MockStorage.prototype.setItem.call(ls, 'tradingview.chartproperties', 'v'.repeat(90));
    assert.equal(ls.getItem('tv_local_indicators_archive'), null);
    assert.equal(ls.getItem('tradingview.chartproperties'), 'v'.repeat(90));
});
