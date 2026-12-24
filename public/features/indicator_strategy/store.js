/**
 * IndexedDB Storage & Indicator Catalog for Paper Indicator Strategies
 * --------------------------------------------------------------------
 * Stores per-account sidecar strategy configs in `tv_indicator_strategy_v1`
 * (zero localStorage IPC churn across same-origin tabs).
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_indicator_strategy_v1';
    const DB_VER = 1;
    const STORE_CONFIGS = 'configs';

    let _dbPromise = null;
    const _memConfigs = new Map();
    let _hydrated = false;

    function openDb() {
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            let done = false;
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            const t = setTimeout(() => finish(null), 1500);
            try {
                const req = indexedDB.open(DB_NAME, DB_VER);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE_CONFIGS)) {
                        db.createObjectStore(STORE_CONFIGS, { keyPath: 'accountId' });
                    }
                };
                req.onsuccess = () => { clearTimeout(t); finish(req.result || null); };
                req.onerror = req.onblocked = () => { clearTimeout(t); finish(null); };
            } catch (_) {
                clearTimeout(t);
                finish(null);
            }
        });
        return _dbPromise;
    }

    async function hydrate() {
        if (_hydrated) return;
        const db = await openDb();
        if (!db) { _hydrated = true; return; }
        await new Promise((resolve) => {
            try {
                const req = db.transaction(STORE_CONFIGS, 'readonly').objectStore(STORE_CONFIGS).getAll();
                req.onsuccess = () => {
                    const rows = Array.isArray(req.result) ? req.result : [];
                    for (const row of rows) {
                        if (row && row.accountId) _memConfigs.set(String(row.accountId), row);
                    }
                    _hydrated = true;
                    resolve();
                };
                req.onerror = () => { _hydrated = true; resolve(); };
            } catch (_) {
                _hydrated = true;
                resolve();
            }
        });
    }

    function getConfigSync(accountId) {
        if (!accountId) return null;
        return _memConfigs.get(String(accountId)) || null;
    }

    async function getConfig(accountId) {
        await hydrate();
        return getConfigSync(accountId);
    }

    async function saveConfig(accountId, rawCfg) {
        if (!accountId) return null;
        await hydrate();
        const M = root.TVIndicatorStrategyMath;
        const cfg = M ? M.normalizeConfig({ ...rawCfg, updatedAt: Date.now() }) : { ...rawCfg, updatedAt: Date.now() };
        const rec = { accountId: String(accountId), ...cfg, ruleHash: M ? M.computeRuleHash(cfg) : '' };
        _memConfigs.set(rec.accountId, rec);
        const isTemp = rec.accountId.startsWith('paper_temp_');
        const db = isTemp ? null : await openDb();
        if (db) {
            await new Promise((resolve) => {
                try {
                    const tx = db.transaction(STORE_CONFIGS, 'readwrite');
                    tx.objectStore(STORE_CONFIGS).put(rec);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = tx.onabort = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }
        try {
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('tv_indicator_strategy_updated', { detail: { accountId: rec.accountId, config: rec } }));
            }
        } catch (_) {}
        return rec;
    }

    async function deleteConfig(accountId) {
        if (!accountId) return false;
        const id = String(accountId);
        _memConfigs.delete(id);
        const db = id.startsWith('paper_temp_') ? null : await openDb();
        if (db) {
            await new Promise((resolve) => {
                try {
                    const tx = db.transaction(STORE_CONFIGS, 'readwrite');
                    tx.objectStore(STORE_CONFIGS).delete(id);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = tx.onabort = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }
        try {
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('tv_indicator_strategy_updated', { detail: { accountId: id, config: null } }));
            }
        } catch (_) {}
        return true;
    }

    function listAllConfigsSync() {
        return Array.from(_memConfigs.values());
    }

    function listAvailableIndicators() {
        const out = [];
        const seen = new Set();
        const push = (item) => {
            if (!item || !item.name) return;
            const key = `${item.source}:${item.name.toLowerCase()}`;
            if (seen.has(key)) return;
            seen.add(key);
            out.push(item);
        };
        try {
            const localMap = root.TVLocalStore && typeof root.TVLocalStore.getIndicators === 'function'
                ? root.TVLocalStore.getIndicators()
                : null;
            if (localMap && typeof localMap === 'object') {
                for (const [name, code] of Object.entries(localMap)) {
                    const hasHook = /this\.signals\s*=|\bsignals\s*(?::\s*(?:function|\([^)]*\)\s*=>)|\()|strategy\.(buy|sell)|emitSignal/.test(String(code || ''));
                    push({ name, source: 'local', id: '', hasHook });
                }
            }
        } catch (_) {}
        try {
            const remoteList = root.ScriptRepoManager && Array.isArray(root.ScriptRepoManager.remoteIndicators)
                ? root.ScriptRepoManager.remoteIndicators
                : [];
            for (const r of remoteList) {
                const code = String(r && r.code || '');
                const hasHook = /this\.signals\s*=|\bsignals\s*(?::\s*(?:function|\([^)]*\)\s*=>)|\()|strategy\.(buy|sell)|emitSignal/.test(code);
                push({ name: r.name || r.description, source: 'remote', id: r.id || '', hasHook });
            }
        } catch (_) {}
        try {
            const reg = root.TVIndicatorStrategies && typeof root.TVIndicatorStrategies === 'object' ? root.TVIndicatorStrategies : {};
            const regSeen = new Set();
            for (const s of Object.values(reg)) {
                if (!s || !s.name || regSeen.has(s.name)) continue;
                regSeen.add(s.name);
                push({ name: s.name, source: 'default', id: s.id || '', hasHook: true });
            }
            const defaults = ['SuperTrend Custom', '5 EMA Crossover', 'SuperTrend Strategy (Trade Chains)'];
            for (const d of defaults) push({ name: d, source: 'default', id: '', hasHook: d.includes('Strategy') });
        } catch (_) {}
        try {
            const w = root.tvWidget;
            const builtIns = w && typeof w.getStudiesList === 'function' ? w.getStudiesList() : [];
            if (Array.isArray(builtIns)) {
                for (const n of builtIns.slice(0, 120)) {
                    const s = String(n || '').trim();
                    if (s && !seen.has(`local:${s.toLowerCase()}`) && !seen.has(`remote:${s.toLowerCase()}`)) {
                        push({ name: s, source: 'builtin', id: '', hasHook: false });
                    }
                }
            }
        } catch (_) {}
        return out;
    }

    const api = {
        DB_NAME,
        hydrate,
        getConfig,
        getConfigSync,
        saveConfig,
        deleteConfig,
        listAllConfigsSync,
        listAvailableIndicators,
    };

    if (root) root.TVIndicatorStrategyStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
