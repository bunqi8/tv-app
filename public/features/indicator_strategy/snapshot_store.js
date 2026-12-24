/**
 * Persistent Strategy Snapshot Store (`window.TVStrategySnapshotStore`)
 * ---------------------------------------------------------------------
 * Dedicated IndexedDB database (`tv_strategy_snapshots_v1`) completely separate
 * from `TVBarCache`, so deleting bar cache NEVER deletes saved strategy accounts
 * or executed historical trades.
 *
 * Separate persistent account IDs (still under `paper_temp_*` so `paper_accounts.js`
 * never blasts `localStorage` / cross-tab `StorageEvent` Tag 14 IPC):
 *   - Headless:     `paper_temp_hl_<slug>_<combo>`
 *   - TV Chart Only:`paper_temp_tv_<slug>_<combo>`
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_strategy_snapshots_v1';
    const DB_VER = 1;
    const META_STORE = 'meta';
    const CHUNK_STORE = 'chunks';
    const CHUNK_SIZE = 10000;
    const PREFIX_HL = 'paper_temp_hl_';
    const PREFIX_TV = 'paper_temp_tv_';

    let _dbPromise = null;
    let _hydrated = false;
    const _metaCache = new Map(); // accountId -> meta

    function slugKey(name, maxLen = 18) {
        return String(name || 'strategy')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, maxLen) || 'strategy';
    }

    function comboSlug(combo) {
        if (!combo || typeof combo !== 'object') return '';
        const sym = String(combo.symbol || '').trim().split(':').pop().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12);
        const res = String(combo.res || combo.resolution || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 6);
        const rawB = String(combo.broker || combo.server || '').trim().toLowerCase().replace(/^mt5@/, '').replace(/[^a-z0-9]+/g, '').slice(0, 10);
        return [rawB, sym, res].filter(Boolean).join('_');
    }

    function makeAccountId(strategyName, signalSource = 'headless', combo = null) {
        const src = String(signalSource || '').toLowerCase() === 'tv_chart' ? 'tv' : 'hl';
        const prefix = src === 'tv' ? PREFIX_TV : PREFIX_HL;
        const suffix = comboSlug(combo);
        const s = slugKey(strategyName, suffix ? 18 : 26);
        return suffix ? `${prefix}${s}_${suffix}` : `${prefix}${s}`;
    }

    function parseSourceFromAccountId(accountId) {
        const id = String(accountId || '');
        if (id.startsWith(PREFIX_TV)) return 'tv_chart';
        if (id.startsWith(PREFIX_HL)) return 'headless';
        return '';
    }

    function isPersistentSandboxId(accountId) {
        return Boolean(parseSourceFromAccountId(accountId));
    }

    function estimateSizeBytes(meta, signals = []) {
        let metaLen = 0;
        try { metaLen = JSON.stringify(meta || {}).length; } catch (_) { metaLen = 512; }
        const n = Array.isArray(signals) ? signals.length : Number(meta?.signalCount || 0);
        // Compact signal row ~140 bytes serialized in IndexedDB structured clone
        return Math.max(0, metaLen + n * 140);
    }

    function formatBytes(bytes) {
        const b = Math.max(0, Number(bytes || 0));
        if (b < 1024) return `${b} B`;
        if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
        return `${(b / (1024 * 1024)).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    }

    function openDb() {
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            let done = false;
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            const t = setTimeout(() => finish(null), 2000);
            try {
                const req = indexedDB.open(DB_NAME, DB_VER);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'accountId' });
                    if (!db.objectStoreNames.contains(CHUNK_STORE)) {
                        const cs = db.createObjectStore(CHUNK_STORE, { keyPath: 'key' });
                        cs.createIndex('byAccount', 'accountId', { unique: false });
                    }
                };
                req.onsuccess = () => { clearTimeout(t); finish(req.result || null); };
                req.onerror = req.onblocked = () => { clearTimeout(t); finish(null); };
            } catch (_) { clearTimeout(t); finish(null); }
        });
        return _dbPromise;
    }

    function getAllFromStore(db, storeName) {
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readonly');
                const req = tx.objectStore(storeName).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            } catch (_) { resolve([]); }
        });
    }

    async function hydrateMetas() {
        if (_hydrated) return listMetasSync();
        const db = await openDb();
        _hydrated = true;
        if (!db) return [];
        const rows = await getAllFromStore(db, META_STORE);
        _metaCache.clear();
        for (const r of rows) {
            if (r && r.accountId) _metaCache.set(String(r.accountId), r);
        }
        return listMetasSync();
    }

    function getMetaSync(accountId) {
        return _metaCache.get(String(accountId || '')) || null;
    }

    function listMetasSync() {
        return Array.from(_metaCache.values()).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    }

    function getTotalSizeBytes() {
        let sum = 0;
        for (const m of _metaCache.values()) sum += Number(m?.sizeBytes || 0);
        return sum;
    }

    function deleteAccountChunksInTx(store, accountId) {
        return new Promise((resolve) => {
            try {
                const idx = store.index('byAccount');
                const req = idx.openKeyCursor(IDBKeyRange.only(accountId));
                req.onsuccess = () => {
                    const cur = req.result;
                    if (!cur) { resolve(true); return; }
                    store.delete(cur.primaryKey);
                    cur.continue();
                };
                req.onerror = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function saveSnapshot(accountId, meta = {}, signals = null) {
        const aid = String(accountId || '').trim();
        if (!aid || !isPersistentSandboxId(aid)) return false;
        const prev = _metaCache.get(aid) || {};
        const hasSigs = Array.isArray(signals);
        const chunkCount = hasSigs ? Math.ceil(signals.length / CHUNK_SIZE) : Number(prev.chunkCount || 0);
        const signalCount = hasSigs ? signals.length : Number(meta.signalCount ?? prev.signalCount ?? 0);
        const rec = {
            ...prev,
            ...meta,
            accountId: aid,
            signalSource: meta.signalSource || parseSourceFromAccountId(aid) || 'headless',
            persistentSandbox: true,
            signalCount,
            chunkCount,
            updatedAt: Date.now(),
        };
        rec.sizeBytes = estimateSizeBytes(rec, hasSigs ? signals : null);
        _metaCache.set(aid, rec);
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const stores = hasSigs ? [META_STORE, CHUNK_STORE] : [META_STORE];
                const tx = db.transaction(stores, 'readwrite');
                tx.objectStore(META_STORE).put(rec);
                if (hasSigs) {
                    const cs = tx.objectStore(CHUNK_STORE);
                    const oldChunks = Number(prev.chunkCount || 0);
                    for (let i = 0; i < chunkCount; i++) {
                        const start = i * CHUNK_SIZE;
                        cs.put({
                            key: `${aid}#${i}`,
                            accountId: aid,
                            idx: i,
                            rows: signals.slice(start, start + CHUNK_SIZE),
                        });
                    }
                    for (let i = chunkCount; i < oldChunks; i++) cs.delete(`${aid}#${i}`);
                }
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function loadSnapshot(accountId) {
        const aid = String(accountId || '').trim();
        if (!aid) return null;
        const db = await openDb();
        if (!db) return null;
        const meta = await new Promise((resolve) => {
            try {
                const tx = db.transaction(META_STORE, 'readonly');
                const req = tx.objectStore(META_STORE).get(aid);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        if (!meta) return null;
        _metaCache.set(aid, meta);
        const chunkCount = Math.max(0, Number(meta.chunkCount || 0));
        if (!chunkCount) return { meta, signals: [] };
        const signals = [];
        const chunks = await new Promise((resolve) => {
            try {
                const tx = db.transaction(CHUNK_STORE, 'readonly');
                const cs = tx.objectStore(CHUNK_STORE);
                const out = new Array(chunkCount);
                let pending = chunkCount;
                for (let i = 0; i < chunkCount; i++) {
                    const req = cs.get(`${aid}#${i}`);
                    req.onsuccess = () => { out[i] = req.result?.rows || []; if (--pending === 0) resolve(out); };
                    req.onerror = () => { out[i] = []; if (--pending === 0) resolve(out); };
                }
            } catch (_) { resolve([]); }
        });
        for (let i = 0; i < chunks.length; i++) {
            const rows = chunks[i];
            if (Array.isArray(rows)) for (let j = 0; j < rows.length; j++) signals.push(rows[j]);
        }
        return { meta, signals };
    }

    async function deleteSnapshot(accountId) {
        const aid = String(accountId || '').trim();
        if (!aid) return false;
        _metaCache.delete(aid);
        const db = await openDb();
        if (!db) return true;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction([META_STORE, CHUNK_STORE], 'readwrite');
                tx.objectStore(META_STORE).delete(aid);
                deleteAccountChunksInTx(tx.objectStore(CHUNK_STORE), aid);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    function updateMetaStatus(accountId, patch = {}) {
        const aid = String(accountId || '').trim();
        const cur = _metaCache.get(aid);
        if (!cur) return null;
        const next = { ...cur, ...patch, updatedAt: Date.now() };
        _metaCache.set(aid, next);
        saveSnapshot(aid, next, null).catch(() => {});
        return next;
    }

    const api = {
        DB_NAME,
        CHUNK_SIZE,
        PREFIX_HL,
        PREFIX_TV,
        makeAccountId,
        parseSourceFromAccountId,
        isPersistentSandboxId,
        estimateSizeBytes,
        formatBytes,
        hydrateMetas,
        getMetaSync,
        listMetasSync,
        getTotalSizeBytes,
        saveSnapshot,
        loadSnapshot,
        deleteSnapshot,
        updateMetaStatus,
    };
    if (root) root.TVStrategySnapshotStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
