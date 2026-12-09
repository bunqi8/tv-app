/**
 * Unified IndexedDB Account Archive & Scalable History Store
 *
 * Preserves account P&L, ledger, trade history, order history, charges & summaries
 * in IndexedDB (`tv_account_archive_v1`) across Paper, FYERS, and MT5 — even after
 * an account is deleted/removed from active sessions or vaults.
 */
(function (window) {
    'use strict';

    if (window.TVAccountArchiveDB) return;

    const DB_NAME = 'tv_account_archive_v1';
    const DB_VERSION = 1;
    const STORE_ACCOUNTS = 'accounts';
    const STORE_RECORDS = 'records';

    function normKey(brokerKey, accountId) {
        const b = String(brokerKey || '').trim().toLowerCase();
        const a = String(accountId || '').trim();
        if (!b || !a) return '';
        return `${b}::${a.toUpperCase()}`;
    }

    function cloneSafe(val, fallback) {
        if (val == null) return fallback;
        try {
            return structuredClone(val);
        } catch (_) {
            try {
                return JSON.parse(JSON.stringify(val));
            } catch (_e2) {
                return fallback;
            }
        }
    }

    class AccountArchiveDB {
        constructor() {
            this._dbPromise = null;
            this._accountsCache = new Map(); // brokerKey -> array of archived & active summaries
            this._loadedCache = false;
        }

        open() {
            if (this._dbPromise) return this._dbPromise;
            this._dbPromise = new Promise((resolve) => {
                if (typeof indexedDB === 'undefined') {
                    resolve(null);
                    return;
                }
                let done = false;
                const finish = (res) => { if (!done) { done = true; resolve(res); } };
                const timer = setTimeout(() => finish(null), 1500);
                try {
                    const req = indexedDB.open(DB_NAME, DB_VERSION);
                    req.onupgradeneeded = () => {
                        const db = req.result;
                        if (!db.objectStoreNames.contains(STORE_ACCOUNTS)) {
                            const s = db.createObjectStore(STORE_ACCOUNTS, { keyPath: 'archiveKey' });
                            s.createIndex('by_broker', 'brokerKey', { unique: false });
                            s.createIndex('by_status', ['brokerKey', 'status'], { unique: false });
                        }
                        if (!db.objectStoreNames.contains(STORE_RECORDS)) {
                            db.createObjectStore(STORE_RECORDS, { keyPath: 'archiveKey' });
                        }
                    };
                    req.onsuccess = () => { clearTimeout(timer); finish(req.result || null); };
                    req.onerror = req.onblocked = () => { clearTimeout(timer); finish(null); };
                } catch (_) {
                    clearTimeout(timer);
                    finish(null);
                }
            });
            return this._dbPromise;
        }

        async _idbGet(storeName, key) {
            if (!key) return null;
            const db = await this.open();
            if (!db) return null;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readonly');
                    const rq = tx.objectStore(storeName).get(key);
                    rq.onsuccess = () => resolve(rq.result || null);
                    rq.onerror = () => resolve(null);
                } catch (_) { resolve(null); }
            });
        }

        async _idbPut(storeName, record) {
            if (!record || !record.archiveKey) return false;
            const db = await this.open();
            if (!db) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const rq = tx.objectStore(storeName).put(record);
                    rq.onsuccess = () => resolve(true);
                    rq.onerror = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }

        async _idbDelete(storeName, key) {
            if (!key) return false;
            const db = await this.open();
            if (!db) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const rq = tx.objectStore(storeName).delete(key);
                    rq.onsuccess = () => resolve(true);
                    rq.onerror = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }

        async refreshCache(brokerKey = null) {
            const db = await this.open();
            if (!db) return [];
            const all = await new Promise((resolve) => {
                try {
                    const tx = db.transaction(STORE_ACCOUNTS, 'readonly');
                    const st = tx.objectStore(STORE_ACCOUNTS);
                    const rq = brokerKey
                        ? st.index('by_broker').getAll(String(brokerKey).toLowerCase())
                        : st.getAll();
                    rq.onsuccess = () => resolve(Array.isArray(rq.result) ? rq.result : []);
                    rq.onerror = () => resolve([]);
                } catch (_) { resolve([]); }
            });
            if (brokerKey) {
                const b = String(brokerKey).toLowerCase();
                this._accountsCache.set(b, all.sort((x, y) => Number(y.updatedAt || 0) - Number(x.updatedAt || 0)));
            } else {
                const grouped = new Map();
                for (const r of all) {
                    const b = String(r.brokerKey || '').toLowerCase();
                    if (!grouped.has(b)) grouped.set(b, []);
                    grouped.get(b).push(r);
                }
                for (const [b, list] of grouped.entries()) {
                    list.sort((x, y) => Number(y.updatedAt || 0) - Number(x.updatedAt || 0));
                    this._accountsCache.set(b, list);
                }
                this._loadedCache = true;
            }
            return all;
        }

        getCachedArchivedSync(brokerKey) {
            const b = String(brokerKey || '').toLowerCase();
            const list = this._accountsCache.get(b) || [];
            return list.filter((a) => a && a.status === 'deleted');
        }

        async listArchived(brokerKey) {
            const b = String(brokerKey || '').toLowerCase();
            await this.refreshCache(b);
            return this.getCachedArchivedSync(b);
        }

        async saveAccountSnapshot(brokerKey, meta = {}, records = null, opts = {}) {
            const b = String(brokerKey || '').toLowerCase();
            const rawId = String(meta.canonId || meta.fyId || meta.fy_id || meta.login || meta.accountId || meta.id || '').trim();
            const key = normKey(b, rawId);
            if (!key) return false;
            const prevAcc = await this._idbGet(STORE_ACCOUNTS, key);
            const now = Date.now();
            const summary = {
                ...(prevAcc && prevAcc.summary ? prevAcc.summary : {}),
                ...(meta.summary && typeof meta.summary === 'object' ? meta.summary : {})
            };
            const nextStatus = opts.status || (prevAcc && prevAcc.status === 'deleted' && !opts.activate ? 'deleted' : 'active');
            const accRec = {
                archiveKey: key,
                brokerKey: b,
                accountId: String(meta.accountId || meta.id || rawId),
                canonId: rawId,
                login: String(meta.login || ''),
                fyId: String(meta.fyId || meta.fy_id || ''),
                label: String(meta.label || meta.displayName || meta.nickname || meta.name || meta.broker || rawId),
                server: String(meta.server || meta.brokerServer || ''),
                currency: String(meta.currency || (b === 'fyers' ? 'INR' : 'USD')),
                currencySym: String(meta.currencySym || (b === 'fyers' ? '₹' : '$')),
                accountMeta: cloneSafe(meta.accountMeta || meta, {}),
                status: nextStatus,
                archivedAt: nextStatus === 'deleted' ? Number(opts.archivedAt || (prevAcc && prevAcc.archivedAt) || now) : 0,
                updatedAt: now,
                summary
            };
            await this._idbPut(STORE_ACCOUNTS, accRec);

            if (records && typeof records === 'object') {
                const prevRec = await this._idbGet(STORE_RECORDS, key);
                const mergedRec = {
                    archiveKey: key,
                    brokerKey: b,
                    accountId: accRec.accountId,
                    canonId: rawId,
                    updatedAt: now,
                    history: Array.isArray(records.history) && records.history.length > 0
                        ? cloneSafe(records.history, [])
                        : ((prevRec && Array.isArray(prevRec.history)) ? prevRec.history : []),
                    historyOrders: Array.isArray(records.historyOrders) && records.historyOrders.length > 0
                        ? cloneSafe(records.historyOrders, [])
                        : ((prevRec && Array.isArray(prevRec.historyOrders)) ? prevRec.historyOrders : []),
                    ledger: Array.isArray(records.ledger) && records.ledger.length > 0
                        ? cloneSafe(records.ledger, [])
                        : ((prevRec && Array.isArray(prevRec.ledger)) ? prevRec.ledger : []),
                    realisedPnl: Array.isArray(records.realisedPnl) && records.realisedPnl.length > 0
                        ? cloneSafe(records.realisedPnl, [])
                        : ((prevRec && Array.isArray(prevRec.realisedPnl)) ? prevRec.realisedPnl : []),
                    chargesBreakdown: records.chargesBreakdown
                        ? cloneSafe(records.chargesBreakdown, null)
                        : (prevRec ? prevRec.chargesBreakdown : null),
                    syncManifest: records.syncManifest
                        ? cloneSafe(records.syncManifest, null)
                        : (prevRec ? prevRec.syncManifest : null),
                    profile: records.profile
                        ? cloneSafe(records.profile, null)
                        : (prevRec ? prevRec.profile : null),
                    funds: records.funds
                        ? cloneSafe(records.funds, null)
                        : (prevRec ? prevRec.funds : null)
                };
                accRec.summary.totalTrades = mergedRec.history.length;
                accRec.summary.totalOrders = mergedRec.historyOrders.length;
                accRec.summary.totalLedger = mergedRec.ledger.length;
                await this._idbPut(STORE_RECORDS, mergedRec);
                await this._idbPut(STORE_ACCOUNTS, accRec);
            }
            await this.refreshCache(b);
            return true;
        }

        async archiveAccount(brokerKey, meta = {}, records = null) {
            const ok = await this.saveAccountSnapshot(brokerKey, meta, records, {
                status: 'deleted',
                archivedAt: Date.now()
            });
            try { window.dispatchEvent(new CustomEvent('tv_account_archive_updated', { detail: { brokerKey } })); } catch (_) {}
            return ok;
        }

        async getArchiveBundle(brokerKey, canonIdOrKey) {
            const key = String(canonIdOrKey || '').includes('::')
                ? String(canonIdOrKey)
                : normKey(brokerKey, canonIdOrKey);
            if (!key) return null;
            const [account, records] = await Promise.all([
                this._idbGet(STORE_ACCOUNTS, key),
                this._idbGet(STORE_RECORDS, key)
            ]);
            if (!account && !records) return null;
            return { account, records };
        }

        async getRecords(brokerKey, canonId) {
            const key = normKey(brokerKey, canonId);
            if (!key) return null;
            return await this._idbGet(STORE_RECORDS, key);
        }

        async markActive(brokerKey, canonId) {
            const key = normKey(brokerKey, canonId);
            if (!key) return false;
            const acc = await this._idbGet(STORE_ACCOUNTS, key);
            if (!acc) return false;
            acc.status = 'active';
            acc.archivedAt = 0;
            acc.updatedAt = Date.now();
            await this._idbPut(STORE_ACCOUNTS, acc);
            await this.refreshCache(brokerKey);
            try { window.dispatchEvent(new CustomEvent('tv_account_archive_updated', { detail: { brokerKey } })); } catch (_) {}
            return true;
        }

        async purgeArchive(brokerKey, canonIdOrKey) {
            const key = String(canonIdOrKey || '').includes('::')
                ? String(canonIdOrKey)
                : normKey(brokerKey, canonIdOrKey);
            if (!key) return false;
            await Promise.all([
                this._idbDelete(STORE_ACCOUNTS, key),
                this._idbDelete(STORE_RECORDS, key)
            ]);
            await this.refreshCache(brokerKey);
            try { window.dispatchEvent(new CustomEvent('tv_account_archive_updated', { detail: { brokerKey } })); } catch (_) {}
            return true;
        }
    }

    window.TVAccountArchiveDB = new AccountArchiveDB();
    window.TVAccountArchiveDB.refreshCache().then(() => {
        try { window.dispatchEvent(new CustomEvent('tv_account_archive_updated', { detail: { initial: true } })); } catch (_) {}
    }).catch(() => {});
})(window);
