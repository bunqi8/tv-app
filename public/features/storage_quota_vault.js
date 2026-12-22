/**
 * IndexedDB Storage Quota Vault & Self-Healing Persistence Engine
 * Keeps heavy caches (MT5 symbol catalogs, indicator backups & rolling archives)
 * out of 10 MB UTF-16 localStorage while preserving zero-loss readback guarantees
 * and synchronous quota reclaim for tv_charts / tv_local_indicators saves.
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_storage_vault_v1';
    const DB_VERSION = 1;
    const STORE_MT5_SYMBOLS = 'mt5_symbols';
    const STORE_IND_VAULT = 'indicator_vault';

    const PRIMARY_IND_KEY = 'tv_local_indicators';
    const BACKUP_IND_KEY = 'tv_local_indicators_backup';
    const ARCHIVE_IND_KEY = 'tv_local_indicators_archive';
    const MT5_PREFIX = 'mt5_symbols_';

    let _dbPromise = null;
    let _initPromise = null;
    let _chartsVaultChecked = false;
    let _lastNotifyAt = 0;

    function isQuotaError(err) {
        if (!err) return false;
        const name = String(err.name || '');
        const code = Number(err.code);
        const msg = String(err.message || err);
        return name === 'QuotaExceededError'
            || name === 'NS_ERROR_DOM_QUOTA_REACHED'
            || code === 22
            || code === 1014
            || /quota/i.test(msg);
    }

    function parsePlainObj(raw) {
        if (typeof raw !== 'string' || !raw.trim()) return null;
        try {
            const p = JSON.parse(raw);
            return (p && typeof p === 'object' && !Array.isArray(p)) ? p : null;
        } catch (_) {
            return null;
        }
    }

    function parseArray(raw) {
        if (typeof raw !== 'string' || !raw.trim()) return null;
        try {
            const p = JSON.parse(raw);
            return Array.isArray(p) ? p : null;
        } catch (_) {
            return null;
        }
    }

    function compactSymbolList(symbols) {
        if (!Array.isArray(symbols)) return [];
        if (symbols.length <= 500) return symbols;
        return symbols.map((s) => {
            if (!s || typeof s !== 'object') return s;
            return {
                name: s.name || s.symbol,
                category: s.category || s.type || 'Other',
                digits: s.digits,
                min_lot: s.min_lot,
                max_lot: s.max_lot,
                lot_step: s.lot_step,
                description: s.description
            };
        });
    }

    function ensurePendingState(pending) {
        const p = (pending && typeof pending === 'object') ? pending : {};
        if (!Array.isArray(p.archives)) p.archives = [];
        if (!p.mt5Symbols || typeof p.mt5Symbols !== 'object') p.mt5Symbols = {};
        if (!Array.isArray(p.deletedMt5Ids)) p.deletedMt5Ids = [];
        return p;
    }

    function collectMt5Keys(ls) {
        const keys = [];
        if (!ls || typeof ls.length !== 'number') return keys;
        for (let i = 0; i < ls.length; i++) {
            const k = ls.key(i);
            if (typeof k === 'string' && k.startsWith(MT5_PREFIX)) keys.push(k);
        }
        return keys;
    }

    /** Ensures tv_local_indicators is valid before any backup key is moved/removed. */
    function ensureValidPrimaryIndicators(ls) {
        if (!ls) return null;
        const primary = parsePlainObj(ls.getItem(PRIMARY_IND_KEY));
        if (primary && Object.keys(primary).length > 0) return primary;
        const backup = parsePlainObj(ls.getItem(BACKUP_IND_KEY));
        if (backup && Object.keys(backup).length > 0) {
            try {
                ls.setItem(PRIMARY_IND_KEY, JSON.stringify(backup));
                return backup;
            } catch (_) {
                // Emergency: remove archive first to make room if primary rewrite hit quota
                try { ls.removeItem(ARCHIVE_IND_KEY); } catch (_) {}
                try {
                    ls.setItem(PRIMARY_IND_KEY, JSON.stringify(backup));
                    return backup;
                } catch (_) {
                    return primary || {};
                }
            }
        }
        return primary || {};
    }

    /**
     * Synchronously frees localStorage bloat when QuotaExceededError happens so
     * tv_charts / tv_local_indicators writes can retry immediately without data loss.
     */
    function reclaimQuotaFromStorage(ls, pending, mt5Cache, opts = {}) {
        const out = { freedChars: 0, removedKeys: [] };
        if (!ls) return out;
        const p = ensurePendingState(pending);
        const primary = ensureValidPrimaryIndicators(ls);
        const primaryCount = primary ? Object.keys(primary).length : 0;

        const archRaw = ls.getItem(ARCHIVE_IND_KEY);
        if (archRaw != null) {
            const parsedArch = parseArray(archRaw);
            if (parsedArch && parsedArch.length > 0) {
                for (let i = parsedArch.length - 1; i >= 0; i--) {
                    p.archives.unshift(parsedArch[i]);
                }
                if (p.archives.length > 5) p.archives = p.archives.slice(0, 5);
            }
            ls.removeItem(ARCHIVE_IND_KEY);
            out.freedChars += archRaw.length;
            out.removedKeys.push(ARCHIVE_IND_KEY);
        }

        const bakRaw = ls.getItem(BACKUP_IND_KEY);
        if (bakRaw != null) {
            const bakObj = parsePlainObj(bakRaw);
            const bakCount = bakObj ? Object.keys(bakObj).length : 0;
            if (!bakObj || bakCount === 0 || primaryCount >= bakCount) {
                if (bakObj && bakCount > 0) p.backup = bakObj;
                ls.removeItem(BACKUP_IND_KEY);
                out.freedChars += bakRaw.length;
                out.removedKeys.push(BACKUP_IND_KEY);
            }
        }

        const symKeys = collectMt5Keys(ls);
        for (const k of symKeys) {
            const raw = ls.getItem(k);
            if (raw != null) {
                const aid = k.slice(MT5_PREFIX.length);
                const parsed = parseArray(raw);
                if (parsed && parsed.length > 0) {
                    p.mt5Symbols[aid] = parsed;
                    try {
                        if (mt5Cache && typeof mt5Cache.set === 'function' && !mt5Cache.has(aid)) {
                            mt5Cache.set(aid, parsed);
                        }
                    } catch (_) {}
                }
                ls.removeItem(k);
                out.freedChars += raw.length;
                out.removedKeys.push(k);
            }
        }

        // Tier-2 disposable caches (only shed when Tier-1 recovery was not enough)
        if (opts && opts.tier2) {
            const curSnapKey = (root && root.TV_APP_BASE) ? ('tv_asset_manifest_snap_v1::' + String(root.TV_APP_BASE)) : '';
            const evictKeys = [];
            for (let i = 0; i < ls.length; i++) {
                const k = ls.key(i);
                if (!k) continue;
                if ((k.startsWith('tv_asset_manifest_snap_v1::') && k !== curSnapKey)
                    || k.startsWith('mt5_history_cache_')
                    || k === 'tv_fr_last_crash_report'
                    || k === 'tv_fr_timeline_ring'
                    || k === 'tv_fr_errors_ring') {
                    evictKeys.push(k);
                }
            }
            for (const k of evictKeys) {
                const raw = ls.getItem(k);
                ls.removeItem(k);
                if (raw) out.freedChars += raw.length;
                out.removedKeys.push(k);
            }
        }

        return out;
    }

    function openDb(idbFactory) {
        const idb = idbFactory || (root && root.indexedDB);
        if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);
        if (!idbFactory && _dbPromise) return _dbPromise;
        const p = new Promise((resolve) => {
            try {
                const req = idb.open(DB_NAME, DB_VERSION);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(STORE_MT5_SYMBOLS)) {
                        db.createObjectStore(STORE_MT5_SYMBOLS, { keyPath: 'accountId' });
                    }
                    if (!db.objectStoreNames.contains(STORE_IND_VAULT)) {
                        db.createObjectStore(STORE_IND_VAULT, { keyPath: 'key' });
                    }
                };
                req.onsuccess = (e) => resolve(e.target.result || null);
                req.onerror = () => resolve(null);
                req.onblocked = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
        if (!idbFactory) _dbPromise = p;
        return p;
    }

    async function idbGet(storeName, key, idbFactory) {
        const db = await openDb(idbFactory);
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readonly');
                const req = tx.objectStore(storeName).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function idbGetAll(storeName, idbFactory) {
        const db = await openDb(idbFactory);
        if (!db) return [];
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readonly');
                const store = tx.objectStore(storeName);
                if (typeof store.getAll === 'function') {
                    const req = store.getAll();
                    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                    req.onerror = () => resolve([]);
                } else {
                    resolve([]);
                }
            } catch (_) {
                resolve([]);
            }
        });
    }

    async function idbPutAndVerify(storeName, keyField, record, idbFactory) {
        const db = await openDb(idbFactory);
        if (!db || !record) return false;
        const wrote = await new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readwrite');
                tx.objectStore(storeName).put(record);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch (_) {
                resolve(false);
            }
        });
        if (!wrote) return false;
        const readback = await idbGet(storeName, record[keyField], idbFactory);
        return Boolean(readback && readback[keyField] === record[keyField]);
    }

    async function idbDelete(storeName, key, idbFactory) {
        const db = await openDb(idbFactory);
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readwrite');
                tx.objectStore(storeName).delete(key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (_) {
                resolve(false);
            }
        });
    }

    async function putIndicatorBackup(data, idbFactory) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
        return idbPutAndVerify(STORE_IND_VAULT, 'key', {
            key: 'backup',
            data,
            count: Object.keys(data).length,
            updatedAt: Date.now()
        }, idbFactory);
    }

    async function putChartsBackup(charts, idbFactory) {
        if (!Array.isArray(charts)) return false;
        const valid = charts.filter((c) => c && typeof c === 'object' && typeof c.content === 'string');
        if (valid.length === 0) return false;
        return idbPutAndVerify(STORE_IND_VAULT, 'key', {
            key: 'charts_backup',
            data: valid,
            count: valid.length,
            updatedAt: Date.now()
        }, idbFactory);
    }

    async function appendIndicatorArchive(data, reason, idbFactory) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
        const existing = await idbGet(STORE_IND_VAULT, 'archive', idbFactory);
        let list = (existing && Array.isArray(existing.list)) ? existing.list.slice(0, 5) : [];
        list.unshift({
            timestamp: Date.now(),
            reason: String(reason || 'Snapshot'),
            count: Object.keys(data).length,
            data
        });
        if (list.length > 5) list = list.slice(0, 5);
        return idbPutAndVerify(STORE_IND_VAULT, 'key', {
            key: 'archive',
            list,
            updatedAt: Date.now()
        }, idbFactory);
    }

    async function putMt5Symbols(accountId, symbols, idbFactory, ls) {
        const aid = String(accountId || '').trim();
        if (!aid || !Array.isArray(symbols) || symbols.length === 0) return false;
        const lean = compactSymbolList(symbols);
        const ok = await idbPutAndVerify(STORE_MT5_SYMBOLS, 'accountId', {
            accountId: aid,
            symbols: lean,
            count: lean.length,
            updatedAt: Date.now()
        }, idbFactory);
        if (ok && ls) {
            try { ls.removeItem(MT5_PREFIX + aid); } catch (_) {}
        }
        return ok;
    }

    async function deleteMt5Symbols(accountId, idbFactory, ls) {
        const aid = String(accountId || '').trim();
        if (!aid) return false;
        if (ls) {
            try { ls.removeItem(MT5_PREFIX + aid); } catch (_) {}
        }
        return idbDelete(STORE_MT5_SYMBOLS, aid, idbFactory);
    }

    async function hydrateMt5Symbols(cacheMap, idbFactory) {
        if (!cacheMap || typeof cacheMap.set !== 'function') return 0;
        const rows = await idbGetAll(STORE_MT5_SYMBOLS, idbFactory);
        let loaded = 0;
        for (const row of rows) {
            if (row && row.accountId && Array.isArray(row.symbols) && row.symbols.length > 0) {
                const existing = cacheMap.get(String(row.accountId));
                if (!Array.isArray(existing) || existing.length < row.symbols.length) {
                    cacheMap.set(String(row.accountId), row.symbols);
                }
                loaded++;
            }
        }
        return loaded;
    }

    /**
     * Migrates backup, rolling archives, and mt5_symbols_* keys to IndexedDB,
     * removing each legacy localStorage copy ONLY after IDB readback verification.
     */
    async function migrateLegacyToIdb(opts = {}) {
        const ls = opts.ls || (root && root.localStorage);
        const idbFactory = opts.idb || (root && root.indexedDB);
        const pending = ensurePendingState(opts.pending);
        const mt5Cache = opts.mt5Cache || (root && root.MT5API && root.MT5API._accountSymbolsCache);
        const stats = { migrated: [], freedChars: 0, recoveredPrimary: false };
        if (!ls) return stats;

        let primary = ensureValidPrimaryIndicators(ls);
        if (!primary || Object.keys(primary).length === 0) {
            const idbBak = await idbGet(STORE_IND_VAULT, 'backup', idbFactory);
            if (idbBak && idbBak.data && Object.keys(idbBak.data).length > 0) {
                try {
                    safeSetRaw(ls, PRIMARY_IND_KEY, JSON.stringify(idbBak.data), { pending, mt5Cache, label: 'indicators' });
                    primary = idbBak.data;
                    stats.recoveredPrimary = true;
                } catch (_) {}
            }
        }

        // 1. Migrate indicator backup -> IDB, remove legacy LS key only after IDB readback
        const lsBakRaw = ls.getItem(BACKUP_IND_KEY);
        const bakObj = pending.backup || parsePlainObj(lsBakRaw) || (primary && Object.keys(primary).length ? primary : null);
        if (bakObj && Object.keys(bakObj).length > 0) {
            const verified = await putIndicatorBackup(bakObj, idbFactory);
            if (verified) {
                pending.backup = null;
                if (lsBakRaw != null && primary && Object.keys(primary).length >= Object.keys(bakObj).length) {
                    ls.removeItem(BACKUP_IND_KEY);
                    stats.freedChars += lsBakRaw.length;
                    stats.migrated.push(BACKUP_IND_KEY);
                }
            }
        }

        // 2. Migrate 5-slot rolling archives -> IDB, remove legacy LS key only after IDB readback
        const lsArchRaw = ls.getItem(ARCHIVE_IND_KEY);
        const lsArch = parseArray(lsArchRaw) || [];
        const mergedArch = pending.archives.concat(lsArch).slice(0, 5);
        if (mergedArch.length > 0) {
            const existing = await idbGet(STORE_IND_VAULT, 'archive', idbFactory);
            const oldList = (existing && Array.isArray(existing.list)) ? existing.list : [];
            const seenTs = new Set(mergedArch.map((x) => x && x.timestamp));
            const combined = mergedArch.concat(oldList.filter((x) => x && !seenTs.has(x.timestamp))).slice(0, 5);
            const verified = await idbPutAndVerify(STORE_IND_VAULT, 'key', {
                key: 'archive',
                list: combined,
                updatedAt: Date.now()
            }, idbFactory);
            if (verified) {
                pending.archives = [];
                if (lsArchRaw != null) {
                    ls.removeItem(ARCHIVE_IND_KEY);
                    stats.freedChars += lsArchRaw.length;
                    stats.migrated.push(ARCHIVE_IND_KEY);
                }
            }
        }

        // 3. Migrate mt5_symbols_* -> IDB, remove each LS key only after IDB readback
        const symEntries = new Map();
        for (const k of collectMt5Keys(ls)) {
            const aid = k.slice(MT5_PREFIX.length);
            const raw = ls.getItem(k);
            const parsed = parseArray(raw);
            if (parsed && parsed.length > 0) {
                symEntries.set(aid, { symbols: parsed, rawLen: raw.length, key: k });
            } else if (raw != null) {
                ls.removeItem(k);
            }
        }
        for (const [aid, syms] of Object.entries(pending.mt5Symbols)) {
            if (Array.isArray(syms) && syms.length > 0 && !symEntries.has(aid)) {
                symEntries.set(aid, { symbols: syms, rawLen: 0, key: null });
            }
        }
        for (const [aid, entry] of symEntries.entries()) {
            const verified = await putMt5Symbols(aid, entry.symbols, idbFactory, null);
            if (verified) {
                delete pending.mt5Symbols[aid];
                try {
                    if (mt5Cache && typeof mt5Cache.set === 'function' && !mt5Cache.has(aid)) {
                        mt5Cache.set(aid, entry.symbols);
                    }
                } catch (_) {}
                if (entry.key) {
                    ls.removeItem(entry.key);
                    stats.freedChars += entry.rawLen;
                    stats.migrated.push(entry.key);
                }
            }
        }

        // 4. Flush pending deletions
        if (pending.deletedMt5Ids.length > 0) {
            const dels = pending.deletedMt5Ids.splice(0, pending.deletedMt5Ids.length);
            for (const aid of dels) {
                await deleteMt5Symbols(aid, idbFactory, ls);
            }
        }

        // 5. Mirror / recover saved tv_charts layout backup via IDB
        stats.recoveredCharts = false;
        const rawCharts = parseArray(ls.getItem('tv_charts'));
        const validCharts = rawCharts ? rawCharts.filter((c) => c && typeof c === 'object' && typeof c.content === 'string') : [];
        if (validCharts.length > 0) {
            _chartsVaultChecked = true;
            await putChartsBackup(validCharts, idbFactory);
        } else {
            const idbCharts = await idbGet(STORE_IND_VAULT, 'charts_backup', idbFactory);
            const backed = idbCharts && Array.isArray(idbCharts.data)
                ? idbCharts.data.filter((c) => c && typeof c === 'object' && typeof c.content === 'string')
                : [];
            _chartsVaultChecked = true;
            if (backed.length > 0) {
                try {
                    safeSetRaw(ls, 'tv_charts', JSON.stringify(backed), { pending, mt5Cache, label: 'charts' });
                    stats.recoveredCharts = true;
                } catch (_) {}
            }
        }

        return stats;
    }

    function notifySaveFailure(kind, err) {
        const msg = err && err.message ? err.message : String(err || 'Storage quota exceeded');
        try { console.error(`[TVStorageVault] Save failed (${kind}):`, err); } catch (_) {}
        try {
            if (root && root.FlightRecorder && typeof root.FlightRecorder.captureError === 'function') {
                root.FlightRecorder.captureError('storage_save_failed', `${kind}: ${msg}`);
            }
        } catch (_) {}
        const now = Date.now();
        if (now - _lastNotifyAt < 5000) return;
        _lastNotifyAt = now;
        if (typeof document === 'undefined' || !document.body) return;
        try {
            let banner = document.getElementById('tv-storage-save-alert');
            if (!banner) {
                banner = document.createElement('div');
                banner.id = 'tv-storage-save-alert';
                banner.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:999999;max-width:380px;background:#991b1b;color:#fff;padding:12px 14px;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.35);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;';
                document.body.appendChild(banner);
            }
            banner.textContent = `Could not save ${kind}: Browser storage is full (${msg}). Export a backup or clear unused site data.`;
            setTimeout(() => { try { banner.remove(); } catch (_) {} }, 9000);
        } catch (_) {}
    }

    function safeSetRaw(ls, fullKey, rawStr, opts = {}) {
        const storage = ls || (root && root.localStorage);
        if (!storage) throw new Error('localStorage unavailable');
        const setDirect = opts.rawSet || ((k, v) => storage.setItem(k, v));
        try {
            setDirect(fullKey, rawStr);
        } catch (err) {
            if (!isQuotaError(err)) throw err;
            reclaimQuotaFromStorage(storage, opts.pending, opts.mt5Cache, { tier2: false });
            try {
                setDirect(fullKey, rawStr);
            } catch (err1b) {
                if (!isQuotaError(err1b)) throw err1b;
                reclaimQuotaFromStorage(storage, opts.pending, opts.mt5Cache, { tier2: true });
                try {
                    setDirect(fullKey, rawStr);
                } catch (err2) {
                    notifySaveFailure(opts.label || fullKey, err2);
                    throw err2;
                }
            }
            Promise.resolve().then(() => migrateLegacyToIdb({
                ls: storage,
                pending: opts.pending,
                mt5Cache: opts.mt5Cache
            })).catch(() => {});
        }
        if (fullKey === 'tv_charts' && _chartsVaultChecked) {
            const parsed = parseArray(rawStr);
            if (parsed && parsed.length > 0) {
                Promise.resolve().then(() => putChartsBackup(parsed)).catch(() => {});
            }
        }
        return true;
    }

    /** Wraps Storage.prototype.setItem (parent & same-origin chart iframe) so native TV saves auto-heal quota. */
    function installGlobalQuotaShield(win) {
        const target = win || root;
        if (!target || !target.Storage || !target.Storage.prototype) return false;
        const proto = target.Storage.prototype;
        if (proto.__tvQuotaShielded) return true;
        const prevSet = proto.setItem;
        const boot = root && root.__tvStorageBoot;
        const mt5Cache = root && root.MT5API && root.MT5API._accountSymbolsCache;
        proto.setItem = function tvQuotaShieldSetItem(k, v) {
            const flushMig = (lsObj, pendingObj) => {
                Promise.resolve().then(() => migrateLegacyToIdb({ ls: lsObj, pending: pendingObj, mt5Cache })).catch(() => {});
            };
            try {
                return prevSet.call(this, k, v);
            } catch (err) {
                if (!isQuotaError(err) || (target.localStorage && this !== target.localStorage)) throw err;
                const pending = (boot && boot.pending) ? boot.pending : {};
                reclaimQuotaFromStorage(this, pending, mt5Cache, { tier2: false });
                try {
                    const res = prevSet.call(this, k, v);
                    flushMig(this, pending);
                    return res;
                } catch (err1b) {
                    if (!isQuotaError(err1b)) throw err1b;
                    reclaimQuotaFromStorage(this, pending, mt5Cache, { tier2: true });
                    try {
                        const res2 = prevSet.call(this, k, v);
                        flushMig(this, pending);
                        return res2;
                    } catch (err2) {
                        notifySaveFailure(String(k || 'storage'), err2);
                        throw err2;
                    }
                }
            }
        };
        proto.__tvQuotaShielded = true;
        return true;
    }

    function getStorageHealth(ls) {
        const storage = ls || (root && root.localStorage);
        const top = [];
        let totalChars = 0;
        if (storage && typeof storage.length === 'number') {
            for (let i = 0; i < storage.length; i++) {
                const k = storage.key(i);
                const v = storage.getItem(k) || '';
                const chars = String(k).length + v.length;
                totalChars += chars;
                top.push({ key: k, kb: Math.round((chars * 2) / 102.4) / 10 });
            }
        }
        top.sort((a, b) => b.kb - a.kb);
        return {
            usedChars: totalChars,
            usedMB: Math.round(((totalChars * 2) / (1024 * 1024)) * 100) / 100,
            topKeys: top.slice(0, 12)
        };
    }

    async function init() {
        const boot = root && root.__tvStorageBoot;
        const pending = boot && boot.pending ? boot.pending : {};
        const mt5Cache = root && root.MT5API && root.MT5API._accountSymbolsCache;
        const before = getStorageHealth();
        installGlobalQuotaShield(root);
        try {
            const ifr = typeof document !== 'undefined' && document.querySelector('iframe[id^="tradingview_"]');
            if (ifr && ifr.contentWindow) installGlobalQuotaShield(ifr.contentWindow);
        } catch (_) {}
        const mig = await migrateLegacyToIdb({ pending, mt5Cache });
        let hydrated = 0;
        if (mt5Cache) hydrated = await hydrateMt5Symbols(mt5Cache);
        const after = getStorageHealth();
        if (hydrated > 0 && typeof root.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            try { root.dispatchEvent(new CustomEvent('tv:mt5SymbolsHydrated', { detail: { count: hydrated } })); } catch (_) {}
        }
        if (mig.recoveredCharts && typeof document !== 'undefined' && document.body) {
            try {
                const n = document.createElement('div');
                n.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:999999;background:#1e3a8a;color:#fff;padding:10px 14px;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.3);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;gap:10px;';
                n.innerHTML = '<span>Recovered saved chart layout from backup.</span>';
                const btn = document.createElement('button');
                btn.textContent = 'Restore Chart';
                btn.style.cssText = 'background:#fff;color:#1e3a8a;border:none;border-radius:5px;padding:4px 10px;font-weight:600;cursor:pointer;';
                btn.onclick = () => location.reload();
                n.appendChild(btn);
                document.body.appendChild(n);
                setTimeout(() => { try { n.remove(); } catch (_) {} }, 12000);
            } catch (_) {}
        }
        if (mig.migrated.length > 0 || mig.recoveredPrimary || mig.recoveredCharts) {
            console.log(`[TVStorageVault] Migrated ${mig.migrated.length} key(s) to IndexedDB (${Math.round(mig.freedChars * 2 / 1024)} KB freed in localStorage; now ${after.usedMB} MB).`);
        }
        return { before, after, migrated: mig.migrated, hydrated, recoveredPrimary: mig.recoveredPrimary, recoveredCharts: mig.recoveredCharts };
    }

    function ensureReady() {
        if (!_initPromise) _initPromise = init().catch(() => null);
        return _initPromise;
    }

    const api = {
        DB_NAME,
        STORE_MT5_SYMBOLS,
        STORE_IND_VAULT,
        isQuotaError,
        reclaimQuotaFromStorage,
        safeSetRaw,
        migrateLegacyToIdb,
        putIndicatorBackup,
        putChartsBackup,
        appendIndicatorArchive,
        putMt5Symbols,
        deleteMt5Symbols,
        hydrateMt5Symbols,
        installGlobalQuotaShield,
        idbGet,
        idbGetAll,
        notifySaveFailure,
        getStorageHealth,
        ensureReady,
        init
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) {
        root.TVStorageVault = api;
        if (typeof root.localStorage !== 'undefined' && typeof root.document !== 'undefined') {
            ensureReady();
        }
    }
})(typeof window !== 'undefined' ? window : globalThis);
