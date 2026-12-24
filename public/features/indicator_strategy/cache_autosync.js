/**
 * Auto-Updating Backtest Cache Sync (Zero `<head>` Bytes)
 * --------------------------------------------------------
 * Keeps active Backtests (both Temp Paper & Saved Paper) automatically up to date
 * whenever `TVBarCache` gains new bars for the bound `(symbol, resolution)`:
 *   - Persists bindings in IndexedDB (`tv_strategy_bt_sync_v1`, zero localStorage IPC)
 *   - Polls lightweight `listAllCaches()` metadata every 60s (only when visible)
 *     plus on `online` reconnect & `visibilitychange` (zero Parquet decode unless grown!)
 *   - Automatically skips strategies in active `Live`/`Replay` mode or deleted accounts
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_strategy_bt_sync_v1';
    const STORE = 'bindings';
    const CHECK_INTERVAL_MS = 60000;
    const _bindings = new Map();
    let _dbPromise = null;
    let _hydrated = false;
    let _timerId = null;
    let _wired = false;
    let _checking = false;

    const normKey = (s) => String(s || '').trim().toLowerCase();
    const normBaseSym = (s) => String(s || '').split(':').pop().trim().toUpperCase();
    const normRes = (r) => {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK') return 'W';
        if (u === '1MO' || u === 'MN' || u === 'MN1' || u === 'MONTH') return 'M';
        return u;
    };

    function openDb() {
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            let done = false;
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            const t = setTimeout(() => finish(null), 1500);
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
                };
                req.onsuccess = () => { clearTimeout(t); finish(req.result || null); };
                req.onerror = req.onblocked = () => { clearTimeout(t); finish(null); };
            } catch (_) { clearTimeout(t); finish(null); }
        });
        return _dbPromise;
    }

    async function persistPut(rec) {
        const db = await openDb();
        if (!db || !rec) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put(rec);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function persistDelete(key) {
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).delete(key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    function computeInputsHash(inputs) {
        try {
            const obj = (inputs && typeof inputs === 'object') ? inputs : {};
            const keys = Object.keys(obj).sort();
            return keys.map((k) => `${k}=${obj[k]}`).join('|');
        } catch (_) { return ''; }
    }

    function hasCacheGrown(entry, meta) {
        if (!entry || !meta) return false;
        const cnt = Number(meta.barCount || 0);
        const endMs = Number(meta.spanEndSec || 0) * 1000;
        if (!(cnt > 0)) return false;
        return cnt > Number(entry.lastBarCount || 0) || (endMs > 0 && endMs > Number(entry.lastSpanEndMs || 0));
    }

    function register(strategyName, opts = {}) {
        const key = normKey(strategyName);
        if (!key || !opts.symbol) return null;
        if (opts.signalSource === 'tv_chart' || root.TVStrategyTesterBridge?.getSignalSource?.(strategyName) === 'tv_chart') {
            unregister(strategyName);
            return null;
        }
        const prev = _bindings.get(key);
        const nextHash = computeInputsHash(opts.inputs);
        const inputsChanged = Boolean(prev && opts.inputs !== undefined && prev.inputsHash !== nextHash);
        const rec = {
            key,
            strategyName: String(strategyName).trim(),
            accountId: String(opts.accountId || ''),
            symbol: String(opts.symbol).trim(),
            baseSym: normBaseSym(opts.symbol),
            res: normRes(opts.res || opts.resolution || 'D'),
            broker: String(opts.broker || '').trim().toUpperCase(),
            signalSource: 'headless',
            inputsHash: opts.inputs !== undefined ? nextHash : (prev?.inputsHash || ''),
            lastBarCount: inputsChanged ? 0 : Number(opts.lastBarCount || 0),
            lastSpanEndMs: inputsChanged ? 0 : Number(opts.lastSpanEndMs || 0),
            lastSyncedAt: Date.now(),
        };
        _bindings.set(key, rec);
        persistPut(rec);
        return rec;
    }

    function unregister(strategyName) {
        const key = normKey(strategyName);
        _bindings.delete(key);
        persistDelete(key);
    }

    function isAccountActive(accountId) {
        const id = String(accountId || '');
        if (!id) return false;
        const pt = root.PaperTrading;
        if (!pt || typeof pt.getAccounts !== 'function') return true;
        return (pt.getAccounts() || []).some((a) => a && String(a.id) === id);
    }

    function matchCacheMeta(entry, cacheList) {
        if (!entry || !Array.isArray(cacheList)) return null;
        const wantBrk = String(entry.broker || '').trim().toUpperCase().replace(/^MT5@/, '').replace(/[^A-Z0-9]+/g, '');
        let best = null;
        for (const m of cacheList) {
            if (!m || !(m.barCount > 0)) continue;
            if (normBaseSym(m.symbol) !== entry.baseSym) continue;
            if (normRes(m.res) !== entry.res) continue;
            if (wantBrk) {
                const mb = String(m.broker || '').toUpperCase().replace(/^MT5@/, '').replace(/[^A-Z0-9]+/g, '');
                if (mb !== wantBrk) continue;
            }
            if (!best || Number(m.barCount || 0) > Number(best.barCount || 0)) best = m;
        }
        return best;
    }

    async function checkNow(opts = {}) {
        if (_checking || !_bindings.size) return { checked: 0, updated: 0 };
        if (!opts.force && typeof document !== 'undefined' && document.hidden) return { checked: 0, updated: 0 };
        const bc = root.TVBarCache;
        const br = root.TVStrategyTesterBridge;
        if (!bc || typeof bc.listAllCaches !== 'function' || !br?.runAllCachedForStrategy) return { checked: 0, updated: 0 };

        _checking = true;
        let checked = 0;
        let updated = 0;
        try {
            const cacheList = Array.isArray(opts.cacheList) ? opts.cacheList : await bc.listAllCaches().catch(() => []);
            for (const entry of Array.from(_bindings.values())) {
                // Skip if strategy switched into active Live/Replay session, dismissed, or locked to TV Chart Only
                if (root.TVStratTabSession?.isDismissed?.(entry.strategyName)) { unregister(entry.strategyName); continue; }
                if (root.TVLiveSession?.getSession?.(entry.strategyName)) continue;
                if (entry.signalSource === 'tv_chart' || br.getSignalSource?.(entry.strategyName) === 'tv_chart') continue;
                // Auto-prune if Temp or Saved Paper account was deleted
                if (entry.accountId && !isAccountActive(entry.accountId)) {
                    unregister(entry.strategyName);
                    continue;
                }
                const meta = matchCacheMeta(entry, cacheList);
                if (!meta) continue;
                checked += 1;
                if (!hasCacheGrown(entry, meta)) continue;
                const prevCount = Number(entry.lastBarCount || 0);
                entry.lastBarCount = Number(meta.barCount || 0);
                entry.lastSpanEndMs = Number(meta.spanEndSec || 0) * 1000;
                entry.lastSyncedAt = Date.now();
                persistPut(entry);
                await br.runAllCachedForStrategy(entry.strategyName, { symbol: entry.symbol, resolution: entry.res, broker: entry.broker || '', accountId: entry.accountId || '', force: true });
                const delta = Math.max(0, entry.lastBarCount - prevCount);
                if (prevCount > 0 && delta > 0) {
                    root.FyersAPI?.showToast?.(`Backtest updated: +${delta.toLocaleString()} new cached bars (${entry.baseSym} ${entry.res})`, 'info', 2600);
                }
                updated += 1;
            }
        } finally {
            _checking = false;
        }
        return { checked, updated };
    }

    async function hydrate() {
        if (_hydrated) return _bindings.size;
        const db = await openDb();
        if (!db) { _hydrated = true; return 0; }
        await new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
                req.onsuccess = () => {
                    for (const row of (Array.isArray(req.result) ? req.result : [])) {
                        if (row && row.key) _bindings.set(row.key, row);
                    }
                    _hydrated = true;
                    resolve();
                };
                req.onerror = () => { _hydrated = true; resolve(); };
            } catch (_) { _hydrated = true; resolve(); }
        });
        return _bindings.size;
    }

    async function init() {
        if (_wired) return;
        _wired = true;
        await hydrate();
        if (typeof window !== 'undefined') {
            window.addEventListener('online', () => { checkNow({ force: false }).catch(() => {}); });
            document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNow({ force: false }).catch(() => {}); });
            if (!_timerId) _timerId = setInterval(() => { checkNow({ force: false }).catch(() => {}); }, CHECK_INTERVAL_MS);
            if (_bindings.size) setTimeout(() => { checkNow({ force: true }).catch(() => {}); }, 2500);
        }
    }

    const api = { computeInputsHash, hasCacheGrown, matchCacheMeta, register, unregister, getBinding: (n) => _bindings.get(normKey(n)) || null, listBindings: () => Array.from(_bindings.values()), checkNow, hydrate, init };
    if (root) root.TVBacktestAutoSync = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
