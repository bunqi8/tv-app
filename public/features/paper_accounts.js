/**
 * Multi-Account Paper Trading Engine + IndexedDB History/Ledger Store + Account Manager UI
 * Lazy-loaded immediately in Wave 2 (zero <head> boot-budget impact).
 * Scales cleanly to 100,000+ backtest trades (1m 1990 -> now) using IndexedDB + paginated cursors,
 * while keeping tab Paper-Mode locks isolated per browser tab (sessionStorage).
 */
(function (window) {
    'use strict';
    if (window.__tvPaperAccountsLoaded) return;
    window.__tvPaperAccountsLoaded = true;

    const DB_NAME = 'tv_paper_trading_db';
    const DB_VERSION = 1;
    const META_KEY = 'tv_paper_meta_v2';
    const LEGACY_KEY = 'tv_paper_trading_account_v1';
    const HOT_CACHE_KEY = 'tv_paper_hot_v2';
    const TAB_MODE_KEY = 'tv_tab_paper_mode';
    const TAB_ACC_KEY = 'tv_tab_paper_account_id';
    const TAB_ID_KEY = 'tv_paper_tab_id_v1';
    const PRESENCE_KEY = 'tv_paper_presence_v1';
    const TAB_REPLAY_SESSION_KEY = 'tv_tab_replay_session_v1';
    const SYNC_CHANNEL = 'tv_paper_sync_v1';
    const PRESENCE_TTL_MS = 25000;
    const WINDOW_INSTANCE_ID = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    function mintTabId() {
        return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }

    function ensureTabId() {
        try {
            let id = sessionStorage.getItem(TAB_ID_KEY);
            if (!id) {
                id = mintTabId();
                sessionStorage.setItem(TAB_ID_KEY, id);
            }
            return id;
        } catch (_) {
            return WINDOW_INSTANCE_ID;
        }
    }

    function readTabReplaySession() {
        try {
            const raw = sessionStorage.getItem(TAB_REPLAY_SESSION_KEY);
            if (!raw) return null;
            const p = JSON.parse(raw);
            return (p && p.active && Number(p.cutoffSec) > 0) ? p : null;
        } catch (_) {
            return null;
        }
    }

    function formatReplayClockShort(sec) {
        const s = Number(sec || 0);
        if (!(s > 0)) return '';
        try {
            const d = new Date(s * 1000 + 19800000);
            const p = (n) => String(n).padStart(2, '0');
            return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} IST`;
        } catch (_) {
            return '';
        }
    }

    function cleanSym(sym) {
        return String(sym || '').split(':').pop().toUpperCase().trim();
    }

    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function currencySymbol(cur) {
        const c = String(cur || 'USD').toUpperCase();
        if (c === 'INR') return '₹';
        if (c === 'EUR') return '€';
        if (c === 'GBP') return '£';
        if (c === 'JPY') return '¥';
        return '$';
    }

    function fmtMoney(val, cur = 'USD') {
        const n = Number(val || 0);
        const sym = currencySymbol(cur);
        return `${sym}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    function wildcardMatch(pattern, fullSymbol) {
        const p = String(pattern || '').toUpperCase().trim();
        if (!p || p === '*' || p === 'ALL') return true;
        const full = String(fullSymbol || '').toUpperCase().trim();
        const shortSym = cleanSym(full);
        if (p === full || p === shortSym) return true;
        const rx = new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
        return rx.test(full) || rx.test(shortSym);
    }

    // =========================================================
    // IndexedDB Wrapper for Unlimited Backtest Scale
    // =========================================================
    class PaperIndexedDB {
        constructor() {
            this.dbPromise = null;
        }

        open() {
            if (this.dbPromise) return this.dbPromise;
            this.dbPromise = new Promise((resolve) => {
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
                        if (!db.objectStoreNames.contains('open_state')) {
                            db.createObjectStore('open_state', { keyPath: 'scopeKey' });
                        }
                        if (!db.objectStoreNames.contains('history')) {
                            const h = db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
                            h.createIndex('by_scope', ['accountId', 'scope'], { unique: false });
                            h.createIndex('by_scope_time', ['accountId', 'scope', 'close_ts'], { unique: false });
                        }
                        if (!db.objectStoreNames.contains('ledger')) {
                            const l = db.createObjectStore('ledger', { keyPath: 'id', autoIncrement: true });
                            l.createIndex('by_scope', ['accountId', 'scope'], { unique: false });
                            l.createIndex('by_scope_ts', ['accountId', 'scope', 'ts'], { unique: false });
                        }
                    };
                    req.onsuccess = () => { clearTimeout(timer); finish(req.result || null); };
                    req.onerror = req.onblocked = () => { clearTimeout(timer); finish(null); };
                } catch (_) {
                    clearTimeout(timer);
                    finish(null);
                }
            });
            return this.dbPromise;
        }

        async getOpenState(scopeKey) {
            const db = await this.open();
            if (!db) return null;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction('open_state', 'readonly');
                    const rq = tx.objectStore('open_state').get(scopeKey);
                    rq.onsuccess = () => resolve(rq.result || null);
                    rq.onerror = () => resolve(null);
                } catch (_) { resolve(null); }
            });
        }

        async putOpenState(record) {
            const db = await this.open();
            if (!db || !record) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction('open_state', 'readwrite');
                    tx.objectStore('open_state').put(record);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }

        async addHistory(row) {
            const db = await this.open();
            if (!db) return null;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction('history', 'readwrite');
                    const rq = tx.objectStore('history').add(row);
                    rq.onsuccess = () => resolve(rq.result);
                    rq.onerror = () => resolve(null);
                } catch (_) { resolve(null); }
            });
        }

        async bulkAddHistory(rows) {
            const db = await this.open();
            if (!db || !rows || !rows.length) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction('history', 'readwrite');
                    const st = tx.objectStore('history');
                    for (const r of rows) st.add(r);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }

        async addLedger(row) {
            const db = await this.open();
            if (!db) return null;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction('ledger', 'readwrite');
                    const rq = tx.objectStore('ledger').add(row);
                    rq.onsuccess = () => resolve(rq.result);
                    rq.onerror = () => resolve(null);
                } catch (_) { resolve(null); }
            });
        }

        async queryPaged(storeName, accountId, scope, page = 0, pageSize = 100) {
            const db = await this.open();
            if (!db) return { totalCount: 0, items: [], page, pageSize };
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readonly');
                    const idxName = storeName === 'history' ? 'by_scope_time' : 'by_scope_ts';
                    const idx = tx.objectStore(storeName).index(idxName);
                    const range = IDBKeyRange.bound([accountId, scope, -Infinity], [accountId, scope, Infinity]);
                    let totalCount = 0;
                    const items = [];
                    const countReq = idx.count(range);
                    countReq.onsuccess = () => { totalCount = Number(countReq.result || 0); };
                    const curReq = idx.openCursor(range, 'prev');
                    let skipped = false;
                    const skipCount = Math.max(0, page * pageSize);
                    curReq.onsuccess = () => {
                        const cursor = curReq.result;
                        if (!cursor) {
                            resolve({ totalCount, items, page, pageSize });
                            return;
                        }
                        if (!skipped && skipCount > 0) {
                            skipped = true;
                            cursor.advance(skipCount);
                            return;
                        }
                        items.push(cursor.value);
                        if (items.length >= pageSize) {
                            resolve({ totalCount, items, page, pageSize });
                            return;
                        }
                        cursor.continue();
                    };
                    curReq.onerror = () => resolve({ totalCount, items, page, pageSize });
                } catch (_) {
                    resolve({ totalCount: 0, items: [], page, pageSize });
                }
            });
        }

        async getAllForScope(storeName, accountId, scope, limit = 5000) {
            const db = await this.open();
            if (!db) return [];
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readonly');
                    const idxName = storeName === 'history' ? 'by_scope_time' : 'by_scope_ts';
                    const idx = tx.objectStore(storeName).index(idxName);
                    const range = IDBKeyRange.bound([accountId, scope, -Infinity], [accountId, scope, Infinity]);
                    const out = [];
                    const curReq = idx.openCursor(range, 'prev');
                    curReq.onsuccess = () => {
                        const cursor = curReq.result;
                        if (!cursor || out.length >= limit) { resolve(out); return; }
                        out.push(cursor.value);
                        cursor.continue();
                    };
                    curReq.onerror = () => resolve(out);
                } catch (_) { resolve([]); }
            });
        }

        async deleteScopeRows(storeName, accountId, scope) {
            const db = await this.open();
            if (!db) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const idx = tx.objectStore(storeName).index('by_scope');
                    const range = IDBKeyRange.only([accountId, scope]);
                    const curReq = idx.openCursor(range);
                    curReq.onsuccess = () => {
                        const cursor = curReq.result;
                        if (!cursor) return;
                        cursor.delete();
                        cursor.continue();
                    };
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => resolve(false);
                } catch (_) { resolve(false); }
            });
        }

        _rowMatchesSymbol(row, cSym) {
            if (!cSym) return true;
            if (!row) return false;
            if (row.symbol && cleanSym(row.symbol) === cSym) return true;
            if (row.rawSymbol && cleanSym(row.rawSymbol) === cSym) return true;
            const note = String(row.note || '');
            if (!note) return false;
            return note.toUpperCase().split(/[\s:#()/]+/).some(tok => tok === cSym);
        }

        async deleteAfterTs(accountId, scope, cutoffMs) {
            const db = await this.open();
            if (!db) return 0;
            return new Promise((resolve) => {
                let removed = 0;
                try {
                    const tx = db.transaction('history', 'readwrite');
                    const idx = tx.objectStore('history').index('by_scope_time');
                    const range = IDBKeyRange.bound([accountId, scope, cutoffMs], [accountId, scope, Infinity], true, false);
                    const curReq = idx.openCursor(range);
                    curReq.onsuccess = () => {
                        const c = curReq.result;
                        if (!c) return;
                        c.delete();
                        removed++;
                        c.continue();
                    };
                    tx.oncomplete = () => resolve(removed);
                    tx.onerror = () => resolve(removed);
                } catch (_) { resolve(removed); }
            });
        }

        async countHistoryAfterTs(accountId, scope, cutoffMs) {
            const db = await this.open();
            if (!db) return 0;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction('history', 'readonly');
                    const idx = tx.objectStore('history').index('by_scope_time');
                    const range = IDBKeyRange.bound([accountId, scope, cutoffMs], [accountId, scope, Infinity], true, false);
                    const rq = idx.count(range);
                    rq.onsuccess = () => resolve(Number(rq.result || 0));
                    rq.onerror = () => resolve(0);
                } catch (_) { resolve(0); }
            });
        }

        async countSymbolHistoryAfterTs(accountId, scope, cSym, cutoffMs = null) {
            const db = await this.open();
            if (!db) return 0;
            return new Promise((resolve) => {
                let count = 0;
                try {
                    const tx = db.transaction('history', 'readonly');
                    const useTime = cutoffMs != null && Number.isFinite(Number(cutoffMs)) && Number(cutoffMs) > -1e15;
                    const idx = tx.objectStore('history').index(useTime ? 'by_scope_time' : 'by_scope');
                    const range = useTime
                        ? IDBKeyRange.bound([accountId, scope, Number(cutoffMs)], [accountId, scope, Infinity], true, false)
                        : IDBKeyRange.only([accountId, scope]);
                    const curReq = idx.openCursor(range);
                    curReq.onsuccess = () => {
                        const c = curReq.result;
                        if (!c) return;
                        if (this._rowMatchesSymbol(c.value, cSym)) count++;
                        c.continue();
                    };
                    tx.oncomplete = () => resolve(count);
                    tx.onerror = () => resolve(count);
                } catch (_) { resolve(count); }
            });
        }

        async deleteSymbolRowsAfterTs(storeName, accountId, scope, cSym, cutoffMs = -Infinity) {
            const db = await this.open();
            if (!db) return 0;
            return new Promise((resolve) => {
                let removed = 0;
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const useTime = cutoffMs != null && Number.isFinite(Number(cutoffMs)) && Number(cutoffMs) > -1e15;
                    const idxName = useTime ? (storeName === 'history' ? 'by_scope_time' : 'by_scope_ts') : 'by_scope';
                    const idx = tx.objectStore(storeName).index(idxName);
                    const range = useTime
                        ? IDBKeyRange.bound([accountId, scope, Number(cutoffMs)], [accountId, scope, Infinity], true, false)
                        : IDBKeyRange.only([accountId, scope]);
                    const curReq = idx.openCursor(range);
                    curReq.onsuccess = () => {
                        const c = curReq.result;
                        if (!c) return;
                        if (this._rowMatchesSymbol(c.value, cSym)) {
                            c.delete();
                            removed++;
                        }
                        c.continue();
                    };
                    tx.oncomplete = () => resolve(removed);
                    tx.onerror = () => resolve(removed);
                } catch (_) { resolve(removed); }
            });
        }

        async deleteAccountAll(accountId) {
            const db = await this.open();
            if (!db) return false;
            await Promise.all([
                this.deleteScopeRows('history', accountId, 'main'),
                this.deleteScopeRows('history', accountId, 'replay'),
                this.deleteScopeRows('ledger', accountId, 'main'),
                this.deleteScopeRows('ledger', accountId, 'replay'),
                new Promise((resolve) => {
                    try {
                        const tx = db.transaction('open_state', 'readwrite');
                        const st = tx.objectStore('open_state');
                        st.delete(`${accountId}::main`);
                        st.delete(`${accountId}::replay`);
                        tx.oncomplete = () => resolve(true);
                        tx.onerror = () => resolve(false);
                    } catch (_) { resolve(false); }
                })
            ]);
            return true;
        }

        async computeStats(accountId, scope) {
            const db = await this.open();
            if (!db) return { totalTrades: 0, wins: 0, losses: 0, netProfit: 0, grossProfit: 0, grossLoss: 0, maxDrawdown: 0 };
            return new Promise((resolve) => {
                const stats = { totalTrades: 0, wins: 0, losses: 0, netProfit: 0, grossProfit: 0, grossLoss: 0, maxDrawdown: 0 };
                try {
                    const tx = db.transaction('history', 'readonly');
                    const idx = tx.objectStore('history').index('by_scope_time');
                    const range = IDBKeyRange.bound([accountId, scope, -Infinity], [accountId, scope, Infinity]);
                    let running = 0;
                    let peak = 0;
                    const curReq = idx.openCursor(range, 'next');
                    curReq.onsuccess = () => {
                        const c = curReq.result;
                        if (!c) {
                            stats.netProfit = Math.round(stats.netProfit * 100) / 100;
                            stats.grossProfit = Math.round(stats.grossProfit * 100) / 100;
                            stats.grossLoss = Math.round(stats.grossLoss * 100) / 100;
                            stats.maxDrawdown = Math.round(stats.maxDrawdown * 100) / 100;
                            resolve(stats);
                            return;
                        }
                        const p = Number(c.value.profit || 0);
                        stats.totalTrades++;
                        stats.netProfit += p;
                        if (p >= 0) {
                            stats.wins++;
                            stats.grossProfit += p;
                        } else {
                            stats.losses++;
                            stats.grossLoss += Math.abs(p);
                        }
                        running += p;
                        if (running > peak) peak = running;
                        const dd = peak - running;
                        if (dd > stats.maxDrawdown) stats.maxDrawdown = dd;
                        c.continue();
                    };
                    curReq.onerror = () => resolve(stats);
                } catch (_) { resolve(stats); }
            });
        }
    }

    const dbStore = new PaperIndexedDB();

    // =========================================================
    // Upgrade / Hydrate window.PaperTrading with Multi-Account + IDB
    // =========================================================
    const engine = window.PaperTrading;
    if (!engine) return;

    const bc = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel(SYNC_CHANNEL) : null;

    function createDefaultAccountMeta(overrides = {}) {
        const now = Date.now();
        return Object.assign({
            id: overrides.id || `paper_${now}_${Math.random().toString(36).slice(2, 6)}`,
            name: 'Paper Simulator',
            currency: 'USD',
            initialBalance: 100000,
            leverage: 100,
            commissionPerLot: 0,
            feeMode: 'custom_lot', // 'custom_lot' | 'fyers_standard' | 'fyers_prime'
            executionMode: 'hybrid',  // 'mt5' (hedging) | 'fyers' (netting) | 'hybrid' (one-way hedging)
            spreadPips: 0,
            replayPermission: 'forward_only', // 'forward_only' | 'replay_dedicated' | 'both_isolated'
            tickerMode: 'all', // 'all' | 'whitelist'
            allowedTickers: [],
            brokerBindMode: 'any_broker', // 'any_broker' | 'strict_broker_server'
            boundBrokerKey: '',
            boundServer: '',
            boundAccountId: '',
            customSpecs: {},
            createdAt: now,
            updatedAt: now
        }, overrides);
    }

    function readMetaRegistry() {
        try {
            const raw = localStorage.getItem(META_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
                    return parsed;
                }
            }
        } catch (_) {}
        const def = createDefaultAccountMeta({ id: 'paper_default', name: 'Paper Simulator' });
        return { accounts: [def], defaultAccountId: 'paper_default' };
    }

    function writeMetaRegistry(meta) {
        try {
            localStorage.setItem(META_KEY, JSON.stringify(meta));
        } catch (_) {}
    }

    function readHotCache() {
        try {
            return JSON.parse(localStorage.getItem(HOT_CACHE_KEY) || '{}') || {};
        } catch (_) {
            return {};
        }
    }

    let _lastHotCacheJson = '';
    let _lastTickHotLsAt = 0;
    function writeHotCache(cache) {
        try {
            const raw = JSON.stringify(cache);
            if (raw === _lastHotCacheJson) return;
            _lastHotCacheJson = raw;
            localStorage.setItem(HOT_CACHE_KEY, raw);
        } catch (_) {}
    }

    // Attach enhanced state onto the singleton engine
    engine._db = dbStore;
    engine._meta = readMetaRegistry();
    engine._hotCache = readHotCache();
    engine._historyMemCache = new Map(); // scopeKey -> recent <= 500 items for synchronous getHistory() callers
    engine._dynRulesMap = new Map();
    engine._stealthTargetsMap = new Map();
    engine._statsCache = new Map();
    engine._hydratedScopes = new Set();
    engine._scopeMutationSeq = new Map();
    engine._tabId = ensureTabId();
    engine._windowInstanceId = WINDOW_INSTANCE_ID;
    engine._takeoverChartConflicts = new Set();
    engine._lastConflictToastKey = '';

    // Sync initial URL query params for per-tab mode
    try {
        const qp = new URLSearchParams(window.location.search || '');
        const urlPaperAcc = qp.get('paper_account');
        const urlPaperMode = qp.get('paper');
        if (urlPaperAcc && engine._meta.accounts.some(a => a.id === urlPaperAcc)) {
            sessionStorage.setItem(TAB_ACC_KEY, urlPaperAcc);
            sessionStorage.setItem(TAB_MODE_KEY, '1');
        } else if (urlPaperMode === '1' || urlPaperMode === 'true') {
            sessionStorage.setItem(TAB_MODE_KEY, '1');
        }
    } catch (_) {}

    engine.isTabPaperMode = function () {
        try {
            if (sessionStorage.getItem(TAB_MODE_KEY) === '1') return true;
        } catch (_) {}
        return Boolean(window.TradingEngine && window.TradingEngine.activeBrokerMode === 'paper');
    };

    engine.getTabAccountId = function () {
        try {
            const sid = sessionStorage.getItem(TAB_ACC_KEY);
            if (sid && this._meta.accounts.some(a => a.id === sid)) return sid;
        } catch (_) {}
        return (this._meta.defaultAccountId && this._meta.accounts.some(a => a.id === this._meta.defaultAccountId))
            ? this._meta.defaultAccountId
            : (this._meta.accounts[0] ? this._meta.accounts[0].id : 'paper_default');
    };

    engine.setTabPaperMode = function (enabled, accountId = null) {
        const on = Boolean(enabled);
        let rid = this.getTabAccountId();
        try {
            if (on) {
                sessionStorage.setItem(TAB_MODE_KEY, '1');
                rid = (accountId && this._meta.accounts.some(a => a.id === accountId)) ? accountId : rid;
                sessionStorage.setItem(TAB_ACC_KEY, rid);
            } else {
                sessionStorage.removeItem(TAB_MODE_KEY);
                if (localStorage.getItem('tv_trading_broker_mode') === 'paper') localStorage.setItem('tv_trading_broker_mode', 'auto');
            }
        } catch (_) {}
        if (on) this.hydrateScope(rid, this.getActiveScope(rid));
        if (window.TradingEngine) {
            const lm = (() => { try { return localStorage.getItem('tv_trading_broker_mode') || 'auto'; } catch (_) { return 'auto'; } })();
            window.TradingEngine.activeBrokerMode = on ? 'paper' : (lm === 'paper' ? 'auto' : lm);
        }
        this._syncEngineActiveState();
        this.publishTabPresence?.();
        this.notifySameChartConflictIfAny?.(null, rid);
        this.notifyListeners();
        window.TradingEngine?.notifyPositionListeners?.();
        if (window.TVBrokerPanel) {
            window.TVBrokerPanel.inspectedPaperAccountId = null;
            window.TVBrokerPanel.renderOrPatch?.('paper', true);
            if (window.TVBottomDock?.activeTabId && window.TVBottomDock.activeTabId !== 'paper') window.TVBrokerPanel.renderOrPatch?.(window.TVBottomDock.activeTabId, true);
            window.TVBrokerPanel.syncBadgesToDock?.();
        }
        window.TVBottomDock?.syncTradingControls?.();
        const ui = window.TradeUIInstance;
        if (ui) {
            ui.detectSymbolChange?.(); ui.clearAllNativeChartLines?.(); ui.syncNativeChartLines?.();
            ui.renderOnChartWidget?.(); ui.renderHeader?.(); ui._syncLiveAccountBalanceElements?.();
            if (ui.isOrderTicketOpen) ui.renderSideOrderTicket?.();
        }
        window.TVConnectionHealth?.refresh?.();
        try { window.dispatchEvent(new CustomEvent('tv_paper_mode_changed', { detail: { enabled: on, accountId: rid } })); } catch (_) {}
    };

    engine.selectTabAccount = function (accountId, enablePaperMode = false) {
        if (!accountId || !this._meta.accounts.some(a => a.id === accountId)) return false;
        if (enablePaperMode) { this.setTabPaperMode(true, accountId); return true; }
        try { sessionStorage.setItem(TAB_ACC_KEY, accountId); } catch (_) {}
        this.hydrateScope(accountId, this.getActiveScope(accountId));
        this._syncEngineActiveState(); this.publishTabPresence?.(); this.notifySameChartConflictIfAny?.(null, accountId);
        this.notifyListeners();
        const ui = window.TradeUIInstance;
        if (ui) { ui.detectSymbolChange?.(); ui.clearAllNativeChartLines?.(); ui.syncNativeChartLines?.(); ui.renderOnChartWidget?.(); ui.renderHeader?.(); ui._syncLiveAccountBalanceElements?.(); if (ui.isOrderTicketOpen) ui.renderSideOrderTicket?.(); }
        if (window.TVBrokerPanel) { window.TVBrokerPanel.inspectedPaperAccountId = null; window.TVBrokerPanel.syncBadgesToDock?.(); window.TVBrokerPanel.renderOrPatch?.('paper', true); }
        return true;
    };

    engine.getAccounts = function () {
        return (this._meta.accounts || []).map(a => ({ ...a }));
    };

    engine.getAccountById = function (accountId = null) {
        const id = accountId || this.getTabAccountId();
        return (this._meta.accounts || []).find(a => a.id === id) || (this._meta.accounts || [])[0];
    };

    engine.getTabId = function () {
        if (!this._tabId) this._tabId = ensureTabId();
        return this._tabId;
    };

    engine.hasPendingTabReplayRestore = function (symbol = null) {
        if (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive()) {
            return false;
        }
        if (window.TVBarReplay && window.TVBarReplay._tabRestoreFinished) return false;
        const sess = readTabReplaySession();
        if (!sess || !sess.active || !(Number(sess.cutoffSec) > 0)) return false;
        if (!symbol) return true;
        const c = cleanSym(symbol);
        const sSym = cleanSym(sess.symbol);
        return !sSym || !c || c === sSym;
    };

    engine.getActiveScope = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return 'main';
        const isReplay = Boolean(
            (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive())
            || this.hasPendingTabReplayRestore()
        );
        if (isReplay && acc.replayPermission === 'both_isolated') {
            return 'replay';
        }
        return 'main';
    };

    engine._scopeKey = function (accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        return `${accId}::${sc}`;
    };

    engine._ensureScopeHot = function (accountId, scope) {
        const key = `${accountId}::${scope}`;
        const acc = this.getAccountById(accountId) || createDefaultAccountMeta({ id: accountId });
        if (!this._hotCache[key]) {
            this._hotCache[key] = {
                scopeKey: key,
                accountId,
                scope,
                balance: Number(acc.initialBalance || 100000),
                initialBalance: Number(acc.initialBalance || 100000),
                positions: [],
                orders: [],
                orderLog: [],
                fillLog: [],
                nextTicket: 100101,
                dynRules: {},
                stealthTargets: {},
                mergedTargets: {},
                symCashDeltas: {},
                replayCheckpoints: {},
                replayActionLog: {},
                replayActionQueue: {},
                replayTicketMap: {},
                replayCursorSec: null,
                replaySymbol: '',
                replayResolution: '',
                liveLastEvalBySym: {}
            };
        }
        const h = this._hotCache[key];
        if (!h.symCashDeltas) h.symCashDeltas = {};
        if (!h.replayCheckpoints) h.replayCheckpoints = {};
        if (!h.replayActionLog) h.replayActionLog = {};
        if (!h.replayActionQueue) h.replayActionQueue = {};
        if (!h.replayTicketMap) h.replayTicketMap = {};
        if (!h.liveLastEvalBySym) h.liveLastEvalBySym = {};
        return h;
    };

    engine._isMt5DemoAccount = function (acc) {
        if (!acc) return false;
        const tm = acc.trade_mode != null ? Number(acc.trade_mode) : null;
        if (tm === 0 || tm === 1) return true;
        if (tm === 2) return false;
        const srv = String(acc.server || '').trim();
        const nm = String(acc.nickname || acc.name || '').trim();
        if (/\breal\b|\blive\b|\bfunded\b/i.test(srv) && !/\bdemo\b|trial|contest|practice/i.test(srv)) return false;
        return /\bdemo\b|trial|contest|practice/i.test(srv) || /\bdemo\b/i.test(nm);
    };

    engine._applyChartSandboxWatermark = function (mode, headline, subline, rgbaCol) {
        try {
            const w = window.tvWidget;
            if (!w || typeof w.activeChart !== 'function') return;
            const ch = w.activeChart();
            const cw = ch && ch._chartWidget;
            const model = cw && typeof cw.model === 'function' ? cw.model().model() : null;
            if (!model || typeof model.watermarkSource !== 'function' || typeof model.watermarkContentProvider !== 'function') return;
            const wmSrc = model.watermarkSource();
            if (!wmSrc || typeof wmSrc.properties !== 'function') return;
            const props = wmSrc.properties();
            const childs = props && typeof props.childs === 'function' ? props.childs() : null;
            if (!childs) return;

            const sig = mode ? `${mode}|${headline}|${subline}|${rgbaCol}` : 'none';
            if (this._lastWmSig === sig && (mode ? childs.custom?.value?.() : !childs.custom?.value?.())) return;
            this._lastWmSig = sig;

            if (!mode) {
                if (childs.custom && childs.custom.value()) childs.custom.setValue(false);
                if (model.watermarkContentProvider().value()) model.watermarkContentProvider().setValue(null);
                try { model.updateSource(wmSrc); } catch (_) {}
                return;
            }

            if (childs.color) {
                try { childs.color.setValue(rgbaCol); } catch (_) {}
            }
            const lines = [{ text: String(headline), fontSize: 64, lineHeight: 72, vertOffset: 6 }];
            if (subline) {
                lines.push({ text: String(subline), fontSize: 22, lineHeight: 30, vertOffset: 8 });
            }
            model.watermarkContentProvider().setValue(() => lines);
            if (childs.custom) childs.custom.setValue(true);
            try { model.updateSource(wmSrc); } catch (_) {}
        } catch (_) {}
    };

    engine._syncSandboxBorder = function () {
        if (!document || !document.body) return;
        const isPaper = this.isTabPaperMode();
        const ui = window.TradeUIInstance || window.TradeUI;
        const curSym = (ui && ui.currentSymbol) || '';
        const activeBroker = (window.TradingEngine && typeof window.TradingEngine.getActiveBrokerKey === 'function')
            ? window.TradingEngine.getActiveBrokerKey(curSym)
            : (isPaper ? 'paper' : 'mt5');

        let mode = null; // 'paper' | 'mt5_demo' | null
        let label = '';
        let borderCol = '#7c3aed';
        let shadowRgba = 'rgba(167,139,250,0.48)';
        let glowRgba = 'rgba(124,58,237,0.16)';
        let wmHeadline = '';
        let wmSubline = '';
        let wmColor = '';

        if (isPaper || activeBroker === 'paper') {
            mode = 'paper';
            const acc = this.getAccountById();
            const isStrict = Boolean(acc && acc.brokerBindMode === 'strict_broker_server');
            const ttQueue = (typeof this.getQueuedFutureOrders === 'function')
                ? this.getQueuedFutureOrders(curSym)
                : [];
            var isTT = ttQueue.length > 0 && (
                Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive()) ||
                (acc && this.getActiveScope(acc.id) === 'replay')
            );
            const baseLabel = acc
                ? `PAPER SANDBOX · ${acc.name}${isStrict && acc.boundServer ? ` · ${acc.boundServer}` : ''}`
                : 'PAPER SANDBOX';
            label = isTT
                ? `⏳ TIME-TRAVELLING (${ttQueue.length} QUEUED) · ${acc ? acc.name : 'PAPER'}`
                : baseLabel;
            borderCol = isTT ? '#f59e0b' : '#7c3aed';
            shadowRgba = isTT ? 'rgba(245,158,11,0.58)' : 'rgba(167,139,250,0.48)';
            glowRgba = isTT ? 'rgba(245,158,11,0.22)' : 'rgba(124,58,237,0.16)';
            wmHeadline = isTT ? 'PAPER · TIME-TRAVEL' : 'PAPER';
            wmSubline = isTT
                ? `⏳ ${ttQueue.length} future order${ttQueue.length > 1 ? 's' : ''} queued · ${acc ? acc.name : 'Paper Simulator'}`
                : (acc ? `${acc.name} · ${acc.currency || 'USD'} 1:${acc.leverage || 100}` : 'Paper Simulator');
            wmColor = isTT ? 'rgba(245, 158, 11, 0.16)' : 'rgba(124, 58, 237, 0.13)';
        } else if (activeBroker === 'fyers') {
            const fApi = window.FyersAPI || null;
            const fAcc = (fApi && typeof fApi.getActiveAccount === 'function') ? fApi.getActiveAccount() : null;
            const fOnline = Boolean(fAcc && typeof fApi.isAccountExpired === 'function' && !fApi.isAccountExpired(fAcc));
            const fyId = fAcc ? String(fAcc.fyId || fAcc.fy_id || '').trim() : '';
            wmHeadline = fyId || 'FYERS';
            wmSubline = fOnline ? 'FYERS · View-Only' : 'FYERS · Offline';
            wmColor = 'rgba(120, 123, 134, 0.14)';
        } else if (activeBroker === 'mt5') {
            const mt5Acc = (window.MT5API && typeof window.MT5API.getActiveAccount === 'function') ? window.MT5API.getActiveAccount() : null;
            if (mt5Acc) {
                const nick = String(mt5Acc.nickname || '').trim();
                const login = mt5Acc.login || mt5Acc.id || '';
                const srv = String(mt5Acc.server || '').trim();
                const accName = nick || (login ? `MT5 #${login}` : 'MT5');
                const isDemo = mt5Acc.connected !== false && this._isMt5DemoAccount(mt5Acc);
                if (isDemo && window.MT5API && window.MT5API.isConnected) {
                    mode = 'mt5_demo';
                    label = `DEMO SANDBOX · ${accName}${srv ? ` · ${srv}` : ''}`;
                    borderCol = '#d97706';
                    shadowRgba = 'rgba(251,191,36,0.52)';
                    glowRgba = 'rgba(217,119,6,0.15)';
                    wmHeadline = accName ? `DEMO · ${accName}` : 'DEMO';
                    wmSubline = [login ? `#${login}` : '', srv].filter(Boolean).join(' · ');
                    wmColor = 'rgba(217, 119, 6, 0.14)';
                } else {
                    const isConn = Boolean(window.MT5API && window.MT5API.isConnected && mt5Acc.connected !== false);
                    wmHeadline = accName;
                    wmSubline = [
                        login && !accName.includes(String(login)) ? `#${login}` : '',
                        srv || '',
                        isConn ? '' : 'Offline'
                    ].filter(Boolean).join(' · ') || 'MT5 Live';
                    wmColor = 'rgba(120, 123, 134, 0.14)';
                }
            } else {
                wmHeadline = 'MT5';
                wmSubline = 'MT5 Offline';
                wmColor = 'rgba(120, 123, 134, 0.10)';
            }
        }

        let el = document.getElementById('tv-paper-sandbox-border');
        if (!mode) {
            if (el) el.style.display = 'none';
            document.body.classList.remove('tv-paper-sandbox-on', 'tv-demo-sandbox-on', 'tv-time-travel-on');
            this._applyChartSandboxWatermark(wmHeadline ? activeBroker : null, wmHeadline, wmSubline, wmColor);
            return;
        }
        if (!el) {
            el = document.createElement('div');
            el.id = 'tv-paper-sandbox-border';
            el.setAttribute('aria-hidden', 'true');
            const pill = document.createElement('div');
            pill.id = 'tv-paper-sandbox-pill';
            el.appendChild(pill);
            document.body.appendChild(el);
        }
        el.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:2147483000;border:3px solid ${borderCol};box-shadow:inset 0 0 0 1px ${shadowRgba},inset 0 0 22px ${glowRgba};box-sizing:border-box;display:block;`;
        const pill = el.querySelector('#tv-paper-sandbox-pill');
        if (pill) {
            pill.style.cssText = `position:fixed;top:0;left:50%;transform:translateX(-50%);pointer-events:none;height:15px;padding:0 9px;border-radius:0 0 6px 6px;background:${borderCol};color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:9px;font-weight:800;letter-spacing:0.45px;display:inline-flex;align-items:center;white-space:nowrap;box-shadow:0 2px 6px ${glowRgba};`;
            if (pill.textContent !== label) pill.textContent = label;
        }
        document.body.classList.toggle('tv-paper-sandbox-on', mode === 'paper');
        document.body.classList.toggle('tv-demo-sandbox-on', mode === 'mt5_demo');
        document.body.classList.toggle('tv-time-travel-on', Boolean(typeof isTT !== 'undefined' && isTT));
        this._applyChartSandboxWatermark(mode, wmHeadline, wmSubline, wmColor);
    };

    engine._syncEngineActiveState = function () {
        const acc = this.getAccountById();
        const sc = this.getActiveScope(acc ? acc.id : 'paper_default');
        const hot = this._ensureScopeHot(acc ? acc.id : 'paper_default', sc);
        this.state = {
            currency: acc ? acc.currency : 'USD',
            initialBalance: Number(hot.initialBalance ?? (acc ? acc.initialBalance : 100000)),
            balance: Number(hot.balance ?? (acc ? acc.initialBalance : 100000)),
            positions: Array.isArray(hot.positions) ? hot.positions : [],
            orders: Array.isArray(hot.orders) ? hot.orders : [],
            history: this._historyMemCache.get(hot.scopeKey) || [],
            nextTicket: Number(hot.nextTicket || 100101)
        };
        this._syncSandboxBorder();
        return { acc, scope: sc, hot };
    };

    engine._persistHot = function (scopeKey = null, broadcastReason = 'state') {
        if (this._tickPersistTimer) {
            clearTimeout(this._tickPersistTimer);
            this._tickPersistTimer = null;
        }
        const { acc, scope, hot } = this._syncEngineActiveState();
        const targetKey = scopeKey || hot.scopeKey;
        this._scopeMutationSeq.set(targetKey, (this._scopeMutationSeq.get(targetKey) || 0) + 1);
        const rec = this._hotCache[targetKey] || hot;
        if (targetKey === hot.scopeKey) {
            rec.balance = this.state.balance;
            rec.initialBalance = this.state.initialBalance;
            rec.positions = this.state.positions;
            rec.orders = this.state.orders;
            rec.nextTicket = this.state.nextTicket;
        }
        _lastTickHotLsAt = Date.now();
        writeHotCache(this._hotCache);
        dbStore.putOpenState({ ...rec }).catch(() => {});
        this.publishTabPresence?.(true);
        if (bc) {
            try { bc.postMessage({ type: broadcastReason, scopeKey: targetKey, accountId: acc?.id, tabId: this.getTabId(), windowId: WINDOW_INSTANCE_ID, ts: Date.now() }); } catch (_) {}
        }
        this.notifyListeners();
    };

    engine._scheduleTickPersist = function (scopeKey) {
        if (this._tickPersistTimer) return;
        this._tickPersistTimer = setTimeout(() => {
            this._tickPersistTimer = null;
            try {
                const { hot } = this._syncEngineActiveState();
                const targetKey = scopeKey || (hot && hot.scopeKey);
                const rec = (targetKey && this._hotCache[targetKey]) || hot;
                if (rec) {
                    dbStore.putOpenState({ ...rec }).catch(() => {});
                    const now = Date.now();
                    if ((now - _lastTickHotLsAt) >= 30000) {
                        _lastTickHotLsAt = now;
                        writeHotCache(this._hotCache);
                    }
                }
            } catch (_) {}
        }, 900);
    };

    engine.hydrateScope = async function (accountId, scope = null) {
        const sc = scope || this.getActiveScope(accountId);
        const key = `${accountId}::${sc}`;
        const seqBefore = this._scopeMutationSeq.get(key) || 0;
        const [openRec, recentHist, stats] = await Promise.all([
            dbStore.getOpenState(key),
            dbStore.getAllForScope('history', accountId, sc, 400),
            dbStore.computeStats(accountId, sc)
        ]);
        const seqAfter = this._scopeMutationSeq.get(key) || 0;
        if (openRec && seqBefore === seqAfter) {
            this._hotCache[key] = Object.assign(this._ensureScopeHot(accountId, sc), openRec);
        }
        if (seqBefore === seqAfter || !this._historyMemCache.has(key)) {
            this._historyMemCache.set(key, recentHist || []);
        }
        this._statsCache.set(key, stats);
        this._hydratedScopes.add(key);
        if (accountId === this.getTabAccountId() && sc === this.getActiveScope(accountId)) {
            this._syncEngineActiveState();
            this.notifyListeners();
            if (window.TradeUIInstance) {
                window.TradeUIInstance.syncNativeChartLines?.();
                window.TradeUIInstance.renderOnChartWidget?.();
            }
            if (window.TVBrokerPanel) {
                window.TVBrokerPanel.renderOrPatch?.('paper', true);
                window.TVBrokerPanel.syncBadgesToDock?.();
            }
        }
    };

    // One-time migration from legacy single-account localStorage
    (async function migrateLegacy() {
        await dbStore.open();
        try {
            const legacyRaw = localStorage.getItem(LEGACY_KEY);
            if (legacyRaw) {
                const legacy = JSON.parse(legacyRaw);
                if (legacy && typeof legacy === 'object') {
                    const defAcc = engine.getAccountById('paper_default') || engine.getAccounts()[0];
                    if (defAcc) {
                        defAcc.currency = legacy.currency || defAcc.currency || 'USD';
                        defAcc.initialBalance = Number(legacy.initialBalance || defAcc.initialBalance || 100000);
                        writeMetaRegistry(engine._meta);
                        const hot = engine._ensureScopeHot(defAcc.id, 'main');
                        hot.balance = Number(legacy.balance ?? hot.balance);
                        hot.initialBalance = defAcc.initialBalance;
                        hot.positions = Array.isArray(legacy.positions) ? legacy.positions : [];
                        hot.orders = Array.isArray(legacy.orders) ? legacy.orders : [];
                        hot.nextTicket = Number(legacy.nextTicket || 100101);
                        await dbStore.putOpenState({ ...hot });
                        if (Array.isArray(legacy.history) && legacy.history.length > 0) {
                            const rows = legacy.history.map(h => ({
                                ...h,
                                accountId: defAcc.id,
                                scope: 'main',
                                close_ts: h.close_ts || (h.close_time ? Date.parse(h.close_time) : Date.now()) || Date.now()
                            }));
                            await dbStore.bulkAddHistory(rows);
                        }
                        writeHotCache(engine._hotCache);
                    }
                }
                localStorage.removeItem(LEGACY_KEY);
            }
        } catch (_) {}
        await engine.hydrateScope(engine.getTabAccountId(), engine.getActiveScope());
        engine.hydrateAllOpenStates?.().catch(() => {});
    })();

    // Cross-tab BroadcastChannel + Presence + Same-Chart Conflict Guard
    engine._getCurrentChartSymbol = function () {
        try {
            const ui = window.TradeUIInstance || window.TradeUI;
            if (ui && ui.currentSymbol) return String(ui.currentSymbol).trim();
            if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                const s = window.tvWidget.activeChart().symbol();
                if (s) return String(s).trim();
            }
            if (window.TVBarReplay && window.TVBarReplay.symbol) return String(window.TVBarReplay.symbol).trim();
        } catch (_) {}
        return String(window.tvActiveSymbol || '').trim();
    };

    engine._readTabPresences = function (includeSelf = false) {
        try {
            const raw = JSON.parse(localStorage.getItem(PRESENCE_KEY) || '{}') || {};
            const now = Date.now();
            const myId = this.getTabId();
            const out = [];
            let dirty = false;
            for (const [k, v] of Object.entries(raw)) {
                if (!v || !v.tabId || (now - Number(v.updatedAt || 0)) > PRESENCE_TTL_MS) {
                    delete raw[k];
                    dirty = true;
                    continue;
                }
                if (includeSelf || v.tabId !== myId) out.push(v);
            }
            if (dirty) localStorage.setItem(PRESENCE_KEY, JSON.stringify(raw));
            return out;
        } catch (_) {
            return [];
        }
    };

    engine.publishTabPresence = function (skipBc = false) {
        try {
            const raw = JSON.parse(localStorage.getItem(PRESENCE_KEY) || '{}') || {};
            const now = Date.now();
            for (const k of Object.keys(raw)) {
                if (!raw[k] || (now - Number(raw[k].updatedAt || 0)) > PRESENCE_TTL_MS) delete raw[k];
            }
            const myId = this.getTabId();
            const paperOn = this.isTabPaperMode();
            const acc = this.getAccountById();
            const sym = this._getCurrentChartSymbol();
            const cSym = cleanSym(sym);
            const rep = window.TVBarReplay;
            const repAct = Boolean(rep && typeof rep.isActive === 'function' && rep.isActive());
            const sc = acc ? this.getActiveScope(acc.id) : 'main';
            const pSig = `${paperOn ? 1 : 0}|${acc ? acc.id : ''}|${sc}|${sym}|${repAct ? 1 : 0}|${repAct ? Number(rep.cutoffSec || 0) : 0}`;
            if (skipBc && pSig === this._lastPresenceSig && (now - (this._lastPresenceWrittenAt || 0)) < 16000) return;
            this._lastPresenceSig = pSig;
            this._lastPresenceWrittenAt = now;
            raw[myId] = {
                tabId: myId,
                windowId: WINDOW_INSTANCE_ID,
                paperMode: paperOn,
                accountId: acc ? acc.id : '',
                scope: sc,
                symbol: sym,
                cleanSymbol: cSym,
                replayActive: repAct,
                replayCutoffSec: repAct ? Number(rep.cutoffSec || 0) : 0,
                updatedAt: now
            };
            localStorage.setItem(PRESENCE_KEY, JSON.stringify(raw));
            if (!skipBc && bc) {
                try { bc.postMessage({ type: 'presence_only', accountId: acc?.id || '', tabId: myId, windowId: WINDOW_INSTANCE_ID, ts: now }); } catch (_) {}
            }
        } catch (_) {}
    };

    engine._clearOwnTabPresence = function () {
        try {
            const raw = JSON.parse(localStorage.getItem(PRESENCE_KEY) || '{}') || {};
            const myId = this.getTabId();
            if (raw[myId]) {
                delete raw[myId];
                localStorage.setItem(PRESENCE_KEY, JSON.stringify(raw));
                if (bc) {
                    try { bc.postMessage({ type: 'presence_only', tabId: myId, windowId: WINDOW_INSTANCE_ID, ts: Date.now() }); } catch (_) {}
                }
            }
        } catch (_) {}
    };

    engine._getScopeChartSummary = function (accountId, scope, targetClean) {
        const key = `${accountId}::${scope}`;
        const hot = this._hotCache[key] || readHotCache()[key] || null;
        if (!hot) return { scope, hot: null, orders: [], positions: [], ordersOnSym: 0, posOnSym: 0, replayCursorSec: 0, replaySymbol: '', cursorMatches: false };
        const orders = (hot.orders || []).filter(o => o && cleanSym(o.symbol) === targetClean);
        const positions = (hot.positions || []).filter(p => p && cleanSym(p.symbol) === targetClean);
        const ordersOnSym = orders.length;
        const posOnSym = positions.length;
        const rSym = cleanSym(hot.replaySymbol);
        const rCut = Number(hot.replayCursorSec || 0);
        const cursorMatches = Boolean(rCut > 0 && (!rSym || rSym === targetClean) && (rSym === targetClean || ordersOnSym > 0 || posOnSym > 0));
        return { scope, hot, orders, positions, ordersOnSym, posOnSym, replayCursorSec: rCut, replaySymbol: rSym, cursorMatches };
    };

    engine._isReplayOwnedByOtherLiveTab = function (accountId, targetClean) {
        if (!accountId || !targetClean) return false;
        const others = this._readTabPresences(false);
        return others.some(p => p.paperMode && p.accountId === accountId && p.replayActive && (!p.cleanSymbol || p.cleanSymbol === targetClean));
    };

    engine.getSameChartPendingConflict = function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        const targetClean = cleanSym(symbol || this._getCurrentChartSymbol());
        if (!acc || !targetClean) return { hasConflict: false };

        const overrideKey = `${acc.id}::${targetClean}`;
        if (this._takeoverChartConflicts && this._takeoverChartConflicts.has(overrideKey)) {
            return { hasConflict: false, overridden: true };
        }

        const myTabId = this.getTabId();
        const thisTabInReplay = Boolean(
            (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive() && cleanSym(window.TVBarReplay.symbol) === targetClean)
            || this.hasPendingTabReplayRestore(targetClean)
        );
        const mainInfo = this._getScopeChartSummary(acc.id, 'main', targetClean);
        const repInfo = acc.replayPermission === 'both_isolated' ? this._getScopeChartSummary(acc.id, 'replay', targetClean) : null;
        const others = this._readTabPresences(false);
        const otherSameAccSym = others.filter(p => p.paperMode && p.accountId === acc.id && p.cleanSymbol === targetClean);

        // 1. Another live browser tab has active Bar Replay on this SAME account + chart symbol
        for (const ot of otherSameAccSym) {
            if (!ot.replayActive) continue;
            const otScopeInfo = (ot.scope === 'replay' && repInfo) ? repInfo : mainInfo;
            const effPending = otScopeInfo.ordersOnSym;
            const effOpen = otScopeInfo.posOnSym;
            const counts = [];
            if (effPending > 0) counts.push(`${effPending} pending`);
            if (effOpen > 0) counts.push(`${effOpen} open`);
            const countTxt = counts.length ? ` (${counts.join(', ')})` : '';
            return {
                hasConflict: true,
                reasonCode: 'paper_chart_pending_conflict',
                code: 'paper_chart_pending_conflict',
                conflictType: 'other_tab_replay',
                accountId: acc.id,
                accountName: acc.name,
                symbol: targetClean,
                pendingCount: effPending,
                openCount: effOpen,
                replayCursorSec: Number(ot.replayCutoffSec || otScopeInfo.replayCursorSec || 0),
                otherTabLive: true,
                canTakeOver: false,
                shortLabel: `Replay in other tab (${effPending}p/${effOpen}o)`,
                reason: `Account "${acc.name}" has pending Replay state for ${targetClean}${countTxt} active in another tab. Use a different chart or exit Replay there first.`
            };
        }

        // 2. Saved un-exited Replay pending state for this chart symbol (e.g. opened in a new/other tab while NOT in Replay for this chart)
        if (!thisTabInReplay) {
            const repSrc = acc.replayPermission === 'both_isolated'
                ? repInfo
                : (acc.replayPermission === 'replay_dedicated' ? mainInfo : null);
            const hasSavedPendingOrPos = Boolean(
                repSrc && (
                    (acc.replayPermission === 'both_isolated' && (repSrc.ordersOnSym > 0 || repSrc.posOnSym > 0 || repSrc.cursorMatches))
                    || (acc.replayPermission === 'replay_dedicated' && repSrc.replayCursorSec > 0 && (repSrc.ordersOnSym > 0 || repSrc.posOnSym > 0 || repSrc.cursorMatches))
                )
            );
            if (hasSavedPendingOrPos) {
                const counts = [];
                if (repSrc.ordersOnSym > 0) counts.push(`${repSrc.ordersOnSym} pending`);
                if (repSrc.posOnSym > 0) counts.push(`${repSrc.posOnSym} open`);
                const clk = formatReplayClockShort(repSrc.replayCursorSec);
                const whenTxt = clk ? `${counts.length ? ' · ' : ''}${clk}` : '';
                const detailTxt = (counts.length || whenTxt) ? ` (${counts.join(', ')}${whenTxt})` : '';
                return {
                    hasConflict: true,
                    reasonCode: 'paper_chart_pending_conflict',
                    code: 'paper_chart_pending_conflict',
                    conflictType: 'saved_replay_pending',
                    accountId: acc.id,
                    accountName: acc.name,
                    symbol: targetClean,
                    pendingCount: repSrc.ordersOnSym,
                    openCount: repSrc.posOnSym,
                    replayCursorSec: repSrc.replayCursorSec,
                    otherTabLive: false,
                    canTakeOver: true,
                    shortLabel: `Pending Replay (${repSrc.ordersOnSym}p/${repSrc.posOnSym}o)`,
                    reason: `Account "${acc.name}" has pending Replay state for ${targetClean}${detailTxt}. Resume Replay on ${targetClean} or trade another chart.`
                };
            }
        }

        return { hasConflict: false };
    };

    engine.notifySameChartConflictIfAny = function (symbol = null, accountId = null, force = false) {
        if (!this.isTabPaperMode()) return null;
        const c = this.getSameChartPendingConflict(symbol, accountId);
        if (!c || !c.hasConflict) {
            if (!c?.overridden) this._lastConflictToastKey = '';
            return c;
        }
        const k = `${c.accountId}::${c.symbol}::${c.conflictType}::${c.pendingCount}::${c.openCount}::${c.otherTabLive ? 1 : 0}`;
        if (force || this._lastConflictToastKey !== k) {
            this._lastConflictToastKey = k;
            window.FyersAPI?.showToast?.(c.reason, 'warning');
        }
        return c;
    };

    engine.takeOverSameChartConflict = async function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        const targetClean = cleanSym(symbol || this._getCurrentChartSymbol());
        if (!acc || !targetClean) return false;
        const conf = this.getSameChartPendingConflict(targetClean, acc.id);
        if (conf && conf.otherTabLive) {
            window.FyersAPI?.showToast?.(conf.reason, 'warning');
            return false;
        }
        if (conf && conf.conflictType === 'saved_replay_pending' && conf.replayCursorSec > 0 && window.TVBarReplay && typeof window.TVBarReplay.jumpToTimestamp === 'function') {
            await window.TVBarReplay.jumpToTimestamp(conf.replayCursorSec, true);
            this._syncEngineActiveState();
            this.notifyListeners();
            return true;
        }
        this._takeoverChartConflicts.add(`${acc.id}::${targetClean}`);
        this._syncEngineActiveState();
        this.notifyListeners();
        if (window.TradeUIInstance) {
            window.TradeUIInstance.renderOnChartWidget?.();
            if (window.TradeUIInstance.isOrderTicketOpen) window.TradeUIInstance.renderSideOrderTicket?.();
        }
        if (window.TVBrokerPanel) window.TVBrokerPanel.renderOrPatch?.('paper', true);
        return true;
    };

    engine.onChartSymbolChanged = function (symbol = null) {
        this.publishTabPresence(false);
        this.notifySameChartConflictIfAny(symbol);
    };

    if (bc) {
        bc.onmessage = (ev) => {
            const msg = ev && ev.data;
            if (!msg) return;
            if (msg.type === 'tab_id_ping') {
                if (msg.tabId === engine.getTabId() && msg.windowId !== WINDOW_INSTANCE_ID) {
                    try { bc.postMessage({ type: 'tab_id_pong', tabId: msg.tabId, requesterWindowId: msg.windowId, ownerWindowId: WINDOW_INSTANCE_ID }); } catch (_) {}
                }
                return;
            }
            if (msg.type === 'tab_id_pong') {
                if (msg.tabId === engine.getTabId() && msg.requesterWindowId === WINDOW_INSTANCE_ID) {
                    const fresh = mintTabId();
                    engine._tabId = fresh;
                    try { sessionStorage.setItem(TAB_ID_KEY, fresh); } catch (_) {}
                    engine.publishTabPresence(false);
                }
                return;
            }
            if (msg.type === 'presence_only') {
                engine._syncSameChartConflictUi?.();
                return;
            }
            if (msg.windowId === WINDOW_INSTANCE_ID) return;
            engine._meta = readMetaRegistry();
            engine._hotCache = readHotCache();
            if (msg.scopeKey && msg.accountId) {
                if (msg.type === 'wipe' || msg.type === 'history_changed') {
                    const [a, s] = String(msg.scopeKey).split('::');
                    if (a && s) engine.hydrateScope(a, s);
                }
            }
            engine._syncEngineActiveState();
            engine.notifyListeners();
            if (engine.isTabPaperMode()) {
                engine.notifySameChartConflictIfAny?.();
                if (window.TradeUIInstance && (!msg.accountId || msg.accountId === engine.getTabAccountId()) && msg.type !== 'cursor') {
                    window.TradeUIInstance.syncNativeChartLines?.();
                    window.TradeUIInstance.renderOnChartWidget?.();
                }
            }
            if (window.TVBrokerPanel) {
                window.TVBrokerPanel.renderOrPatch?.('paper', true);
                window.TVBrokerPanel.syncBadgesToDock?.();
            }
        };
        try { bc.postMessage({ type: 'tab_id_ping', tabId: engine.getTabId(), windowId: WINDOW_INSTANCE_ID }); } catch (_) {}
    }

    engine._syncSameChartConflictUi = function () {
        if (!this.isTabPaperMode()) return;
        this.notifySameChartConflictIfAny?.();
        const ui = window.TradeUIInstance;
        if (ui) {
            const curConf = this.getSameChartPendingConflict(ui.currentSymbol);
            const nextDis = Boolean(curConf && curConf.hasConflict);
            const prevDis = ui._lastChartTradeEnabled === false && ui._lastChartTradeReason === (curConf && curConf.reason);
            if (nextDis !== prevDis) {
                ui.renderOnChartWidget?.();
            }
        }
        if (window.TVBrokerPanel && window.TVBottomDock?.isOpen && window.TVBottomDock?.activeTabId === 'paper') {
            window.TVBrokerPanel.renderOrPatch?.('paper', true);
        }
    };

    if (typeof window !== 'undefined') {
        engine.publishTabPresence(false);
        if (!engine._presenceTimer) {
            engine._presenceTimer = setInterval(() => {
                if (typeof document !== 'undefined' && document.hidden && !engine.isTabPaperMode()) return;
                engine.publishTabPresence(true);
            }, 15000);
        }
        window.addEventListener('pagehide', () => engine._clearOwnTabPresence());
        window.addEventListener('beforeunload', () => engine._clearOwnTabPresence());
        window.addEventListener('storage', (ev) => {
            if (!ev) return;
            if (ev.key === PRESENCE_KEY) {
                engine._syncSameChartConflictUi?.();
                return;
            }
            if (ev.key === HOT_CACHE_KEY) {
                engine._hotCache = readHotCache();
                if (engine.isTabPaperMode()) {
                    engine._syncEngineActiveState();
                    engine._syncSameChartConflictUi?.();
                }
            }
        });
    }

    // =========================================================
    // Permissions, Ticker Whitelist & Strict Broker+Server Binding
    // =========================================================
    engine._formatChartTfLabel = function (res) {
        const s = String(res || '').toUpperCase().trim();
        if (!s) return '';
        if (s === 'D' || s === '1D') return '1D';
        if (s === 'W' || s === '1W') return '1W';
        if (s === 'M' || s === '1M') return '1M';
        if (s.endsWith('T')) return `${Math.max(1, parseInt(s, 10) || 1)}T`;
        if (s.endsWith('S')) return `${Math.max(1, parseInt(s, 10) || 1)}s`;
        const m = parseInt(s, 10);
        if (!isNaN(m) && m >= 60 && m % 60 === 0) return `${m / 60}h`;
        if (!isNaN(m) && m > 0) return `${m}m`;
        return s;
    };

    engine.getChartDefaultsContext = function (symbol = null, opts = {}) {
        const curFeed = this.getUnderlyingFeedContext(symbol);
        const rawSym = curFeed.rawSymbol || '';
        const symClean = curFeed.symbol || '';
        const rb = window.TVBarReplay;
        const isReplay = Boolean(opts.isReplay ?? (rb && ((typeof rb.isActive === 'function' && rb.isActive()) || rb.panelOpen)));
        let rawRes = '';
        try {
            if (isReplay && rb && rb.chartRes) rawRes = String(rb.chartRes);
            else if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                rawRes = String(window.tvWidget.activeChart()?.resolution?.() || '');
            } else if (rb && rb.chartRes) {
                rawRes = String(rb.chartRes);
            }
        } catch (_) {}
        const tfLabel = this._formatChartTfLabel(rawRes);
        const supportedCors = ['USD', 'INR', 'EUR', 'GBP', 'JPY'];
        let defCurrency = opts.defaultCurrency ? String(opts.defaultCurrency).toUpperCase() : '';
        if (!defCurrency) {
            if (curFeed.brokerKey === 'fyers') defCurrency = 'INR';
            else {
                const mAcc = window.MT5API && typeof window.MT5API.getActiveAccount === 'function' ? window.MT5API.getActiveAccount() : null;
                const mCur = String((mAcc && mAcc.currency) || '').toUpperCase().trim();
                defCurrency = supportedCors.includes(mCur) ? mCur : 'USD';
            }
        }
        let defLeverage = Number(opts.defaultLeverage || 0);
        if (!(defLeverage > 0)) {
            const mAcc = curFeed.brokerKey === 'mt5' && window.MT5API && typeof window.MT5API.getActiveAccount === 'function' ? window.MT5API.getActiveAccount() : null;
            if (mAcc && Number(mAcc.leverage) > 0) defLeverage = Math.max(1, Math.min(2000, Number(mAcc.leverage)));
            else defLeverage = defCurrency === 'INR' ? 5 : 100;
        }
        const defPerm = opts.defaultReplayPermission || (isReplay ? 'replay_dedicated' : 'forward_only');
        const defFeeMode = opts.defaultFeeMode || ((curFeed.brokerKey === 'fyers' || defCurrency === 'INR') ? 'fyers_standard' : 'custom_lot');
        const defExecMode = opts.defaultExecutionMode || 'hybrid';
        return {
            symbol: symClean,
            rawSymbol: rawSym,
            brokerKey: curFeed.brokerKey || 'mt5',
            server: curFeed.server || '',
            accountId: curFeed.accountId || '',
            tfLabel,
            rawRes,
            currency: defCurrency,
            leverage: defLeverage,
            feeMode: defFeeMode,
            executionMode: defExecMode,
            isReplay,
            replayPermission: defPerm,
            cutoffSec: (isReplay && rb && Number(rb.cutoffSec) > 0) ? Number(rb.cutoffSec) : 0
        };
    };

    engine.buildDefaultAccountName = function (ctx = null) {
        const c = ctx || this.getChartDefaultsContext();
        const ticker = c.symbol || (c.currency === 'INR' ? 'NIFTY' : 'Paper');
        const srvRaw = String(c.server || '').trim();
        const srvShort = srvRaw.length > 16 ? srvRaw.slice(0, 15) + '…' : srvRaw;
        const envTag = srvShort || (c.brokerKey === 'fyers' ? 'FYERS' : 'MT5');
        let base;
        if (c.isReplay) {
            base = `${ticker}${c.tfLabel ? ' ' + c.tfLabel : ''} Replay · ${srvShort || c.currency}`;
        } else {
            base = `${ticker}${c.tfLabel ? ' ' + c.tfLabel : ''} · ${envTag} (${c.currency})`;
        }
        const existing = new Set((this._meta?.accounts || []).map(a => String(a.name || '').trim().toLowerCase()));
        if (!existing.has(base.toLowerCase())) return base;
        for (let n = 2; n < 100; n++) {
            const cand = `${base} #${n}`;
            if (!existing.has(cand.toLowerCase())) return cand;
        }
        return `${base} #${Date.now() % 1000}`;
    };

    engine.getUnderlyingFeedContext = function (symbol = null) {
        const ui = window.TradeUIInstance || window.TradeUI;
        const symRaw = String(symbol || (ui && ui.currentSymbol) || window.tvActiveSymbol || '').trim();
        const symU = symRaw.toUpperCase();
        const prefix = symU.includes(':') ? symU.split(':')[0] : '';
        const isFyersSym = (prefix === 'FYERS' || prefix === 'NSE' || prefix === 'BSE' || prefix === 'NFO' || prefix === 'MCX' || prefix === 'CDS' || prefix === 'BFO');
        let brokerKey = isFyersSym ? 'fyers' : ((window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function') ? (window.TradingEngine.getMarketType(symRaw) === 'indian' ? 'fyers' : 'mt5') : 'mt5');
        let server = '';
        let accountId = '';
        let available = false;
        if (brokerKey === 'fyers') {
            const fAcc = window.FyersAPI && typeof window.FyersAPI.getActiveAccount === 'function' ? window.FyersAPI.getActiveAccount() : null;
            server = String((fAcc && (fAcc.broker_server || fAcc.fyId || fAcc.fy_id || (fAcc.profile && (fAcc.profile.fy_id || fAcc.profile.fyId)) || fAcc.nickname || fAcc.name || (!String(fAcc.id || '').startsWith('acc_') ? fAcc.id : ''))) || (prefix || 'FYERS')).trim();
            accountId = String((fAcc && (fAcc.fyId || fAcc.fy_id || (fAcc.profile && (fAcc.profile.fy_id || fAcc.profile.fyId)) || fAcc.id)) || server || '').trim();
            available = Boolean(window.FyersAPI && (window.FyersAPI.isConnected || fAcc));
        } else {
            const m = window.MT5API;
            const mAcc = m && typeof m.getActiveAccount === 'function' ? m.getActiveAccount() : null;
            if (mAcc) {
                server = String(mAcc.server || mAcc.broker || mAcc.name || mAcc.login || '').trim();
                accountId = String(mAcc.login || mAcc.account_number || mAcc.id || '').trim();
                available = Boolean(m.isConnected || m.status === 'connected' || server);
            } else if (prefix && prefix !== 'PAPER') {
                server = prefix;
                available = true;
            }
        }
        return {
            symbol: cleanSym(symRaw),
            rawSymbol: symRaw,
            brokerKey: String(brokerKey || 'mt5').toLowerCase(),
            server,
            accountId,
            available: Boolean(available || server)
        };
    };

    engine.canTradeFeed = function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc || acc.brokerBindMode !== 'strict_broker_server') return { ok: true };
        const ctx = this.getUnderlyingFeedContext(symbol);
        const reqBroker = String(acc.boundBrokerKey || '').trim().toLowerCase();
        const reqServer = String(acc.boundServer || '').trim();
        const reqAccId = String(acc.boundAccountId || '').trim();
        if (reqBroker && ctx.brokerKey !== reqBroker) {
            return {
                ok: false,
                code: 'paper_broker_bound_denied',
                reason: `"${acc.name}" is bound to ${reqBroker.toUpperCase()}${reqServer ? ` (${reqServer})` : ''} — active feed is ${ctx.brokerKey.toUpperCase() || 'unknown'}.`
            };
        }
        if (reqServer) {
            if (!ctx.server || ctx.server.toLowerCase() !== reqServer.toLowerCase()) {
                return {
                    ok: false,
                    code: 'paper_broker_bound_denied',
                    reason: ctx.server
                        ? `"${acc.name}" is bound to ${reqServer} (current chart feed: ${ctx.server}).`
                        : `"${acc.name}" requires ${reqServer} feed which is currently unavailable.`
                };
            }
        }
        if (reqAccId) {
            const matchesAcc = Boolean(
                (ctx.accountId && ctx.accountId.toLowerCase() === reqAccId.toLowerCase())
                || (ctx.server && ctx.server.toLowerCase() === reqAccId.toLowerCase())
            );
            if (!matchesAcc) {
                return {
                    ok: false,
                    code: 'paper_broker_bound_denied',
                    reason: ctx.accountId
                        ? `"${acc.name}" is bound to Account ${reqAccId} (active: ${ctx.accountId}).`
                        : `"${acc.name}" requires Account ${reqAccId} feed which is currently unavailable.`
                };
            }
        }
        return { ok: true };
    };

    engine._itemMatchesChartFeed = function (acc, item, feedCtx) {
        if (!acc || acc.brokerBindMode !== 'strict_broker_server') return true;
        const ctx = feedCtx || this.getUnderlyingFeedContext();
        const reqBroker = String(acc.boundBrokerKey || (item && item.feedBroker) || '').trim().toLowerCase();
        const reqServer = String(acc.boundServer || (item && item.feedServer) || '').trim();
        const reqAccId = String(acc.boundAccountId || '').trim();
        if (reqBroker && ctx.brokerKey !== reqBroker) return false;
        if (reqServer && (!ctx.server || ctx.server.toLowerCase() !== reqServer.toLowerCase())) return false;
        if (reqAccId && !(
            (ctx.accountId && ctx.accountId.toLowerCase() === reqAccId.toLowerCase())
            || (ctx.server && ctx.server.toLowerCase() === reqAccId.toLowerCase())
        )) return false;
        return true;
    };

    engine.isAccountEligibleForChart = function (accountId = null, opts = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { ok: false, code: 'paper_missing', reason: 'No paper account selected', modeOk: false, symOk: false };
        const sym = String(opts.symbol || this._getCurrentChartSymbol?.() || '').trim();
        const replayActive = opts.replayActive !== undefined
            ? Boolean(opts.replayActive)
            : Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        const modeRes = replayActive ? this.canTradeReplay(acc.id) : this.canTradeLive(acc.id);
        const symRes = this.canTradeSymbol(sym, acc.id);
        const modeOk = Boolean(!modeRes || modeRes.ok);
        const symOk = Boolean(!symRes || symRes.ok);
        return {
            ok: Boolean(modeOk && symOk),
            modeOk,
            symOk,
            code: !modeOk ? (replayActive ? 'paper_replay_denied' : 'paper_live_denied') : (symRes?.code || (symOk ? 'ok' : 'paper_ticker_restricted')),
            reason: !modeOk ? (modeRes?.reason || '') : (symRes?.reason || '')
        };
    };

    engine.getPositionsForChart = function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        const list = this.getPositions ? this.getPositions() : (this.state?.positions || []);
        if (!acc || acc.brokerBindMode !== 'strict_broker_server') return list;
        const feedCtx = this.getUnderlyingFeedContext(symbol);
        if (!this.canTradeFeed(symbol, acc.id).ok) return [];
        return (list || []).filter(p => this._itemMatchesChartFeed(acc, p, feedCtx));
    };

    engine.getOrdersForChart = function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        const list = this.getOrders ? this.getOrders() : (this.state?.orders || []);
        if (!acc || acc.brokerBindMode !== 'strict_broker_server') return list;
        const feedCtx = this.getUnderlyingFeedContext(symbol);
        if (!this.canTradeFeed(symbol, acc.id).ok) return [];
        return (list || []).filter(o => this._itemMatchesChartFeed(acc, o, feedCtx));
    };

    engine.canTradeSymbol = function (symbol, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { ok: true };
        const feedCheck = this.canTradeFeed(symbol, acc.id);
        if (!feedCheck.ok) return feedCheck;
        if (acc.tickerMode !== 'whitelist') return { ok: true };
        const list = Array.isArray(acc.allowedTickers) ? acc.allowedTickers.filter(Boolean) : [];
        if (list.length === 0) return { ok: true };
        const sym = String(symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || '');
        const matched = list.some(pat => wildcardMatch(pat, sym));
        if (!matched) {
            return {
                ok: false,
                reason: `Account "${acc.name}" allows only: ${list.join(', ')}`
            };
        }
        return { ok: true };
    };

    engine.canTradeLive = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { ok: false, reason: 'No paper account selected' };
        if (acc.replayPermission === 'replay_dedicated') {
            return {
                ok: false,
                reason: `"${acc.name}" is Replay-Dedicated — start Bar Replay to place backtest trades.`
            };
        }
        return { ok: true };
    };

    engine.canTradeReplay = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { ok: false, reason: 'No paper account selected' };
        if (acc.replayPermission === 'replay_dedicated' || acc.replayPermission === 'both_isolated') {
            return { ok: true, mode: acc.replayPermission };
        }
        return {
            ok: false,
            reason: `Replay trading is locked on "${acc.name}" (Forward-Only). Enable Replay Permission in Account Settings or switch account.`
        };
    };

    engine.getSymbolSpec = function (symbol, accountId = null) {
        const acc = this.getAccountById(accountId);
        const clean = cleanSym(symbol);
        const custom = acc && acc.customSpecs && acc.customSpecs[clean];
        const mt5Info = (window.MT5API && typeof window.MT5API.getSymbolInfo === 'function')
            ? window.MT5API.getSymbolInfo(clean)
            : null;
        let contractSize = 1;
        let pipUnit = 0.01;
        let minLot = 0.01;
        let lotStep = 0.01;

        if (mt5Info && Number(mt5Info.trade_contract_size) > 0) {
            contractSize = Number(mt5Info.trade_contract_size);
            minLot = Number(mt5Info.volume_min || 0.01);
            lotStep = Number(mt5Info.volume_step || 0.01);
            const digits = Number(mt5Info.digits != null ? mt5Info.digits : 2);
            pipUnit = digits >= 5 ? 0.0001 : (digits === 3 ? 0.01 : Math.pow(10, -Math.max(1, digits)));
        } else if (clean.includes('XAU') || clean.includes('GOLD')) {
            contractSize = 100; pipUnit = 0.01;
        } else if (clean.includes('XAG')) {
            contractSize = 5000; pipUnit = 0.001;
        } else if (clean.includes('BTC') || clean.includes('ETH') || clean.includes('SOL')) {
            contractSize = 1; pipUnit = 0.01;
        } else if (clean.includes('US30') || clean.includes('NAS') || clean.includes('USTEC') || clean.includes('US500') || clean.includes('GER') || clean.includes('NIFTY') || clean.includes('BANKNIFTY')) {
            contractSize = 1; pipUnit = 1.0;
        } else if (String(symbol || '').toUpperCase().startsWith('NSE:') || String(symbol || '').toUpperCase().startsWith('BSE:')) {
            contractSize = 1; pipUnit = 0.05; minLot = 1; lotStep = 1;
        } else if (/^[A-Z]{6}$/.test(clean)) {
            contractSize = 100000;
            pipUnit = clean.includes('JPY') ? 0.01 : 0.0001;
        }

        if (custom) {
            if (Number(custom.contractSize) > 0) contractSize = Number(custom.contractSize);
            if (Number(custom.pipUnit) > 0) pipUnit = Number(custom.pipUnit);
            if (Number(custom.minLot) > 0) minLot = Number(custom.minLot);
            if (Number(custom.lotStep) > 0) lotStep = Number(custom.lotStep);
        }

        const leverage = Math.max(1, Number((acc && acc.leverage) || 100));
        return {
            symbol: clean,
            contractSize,
            pipUnit,
            minLot,
            lotStep,
            leverage,
            commissionPerLot: Number((acc && acc.commissionPerLot) || 0),
            spreadPips: Number((acc && acc.spreadPips) || 0)
        };
    };

    engine._isBuyType = (t) => (typeof t === 'number' ? t === 0 : !/SELL|SHORT|^1$/i.test(String(t ?? 'BUY').trim()));
    engine._computePositionPnL = function (pos, priceNow, spec) {
        const diff = this._isBuyType(pos && pos.type) ? (priceNow - pos.open_price) : (pos.open_price - priceNow);
        const clean = cleanSym(pos.symbol);
        let raw = diff * Number(pos.lots || 0) * Number(spec.contractSize || 1);
        // Normalize USD conversion for quote-currency non-USD FX pairs (e.g., USDJPY, USDCAD)
        if (/^USD[A-Z]{3}$/.test(clean) && priceNow > 0 && spec.contractSize >= 1000) {
            raw = raw / priceNow;
        }
        return {
            pips: Math.round((diff / (spec.pipUnit || 0.01)) * 10) / 10,
            profit: Math.round(raw * 100) / 100
        };
    };

    engine._computeMargin = function (symbol, lots, price, spec) {
        const clean = cleanSym(symbol);
        const notional = /^USD[A-Z]{3}$/.test(clean) && spec.contractSize >= 1000
            ? Number(lots || 0) * Number(spec.contractSize || 1)
            : Number(lots || 0) * Number(spec.contractSize || 1) * Number(price || 0);
        return Math.round((notional / Math.max(1, Number(spec.leverage || 100))) * 100) / 100;
    };

    engine._nowIso = function (tickTimeMs = null) {
        const replayMs = (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive())
            ? window.TVBarReplay.getCurrentTimeMs()
            : null;
        const ts = Number(tickTimeMs || replayMs || Date.now());
        return { ts, iso: new Date(ts).toISOString() };
    };

    // =========================================================
    // Enhanced Trading Operations (Multi-Account + Replay-Aware)
    // =========================================================
    engine.saveState = function () {
        this._persistHot(null, 'state');
    };

    engine.getPositions = function (accountId = null, scope = null) {
        if (!accountId && !scope) {
            this._syncEngineActiveState();
            return this.state.positions || [];
        }
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        return (this._ensureScopeHot(accId, sc).positions) || [];
    };

    engine.getOrders = function (accountId = null, scope = null) {
        if (!accountId && !scope) {
            this._syncEngineActiveState();
            return this.state.orders || [];
        }
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        return (this._ensureScopeHot(accId, sc).orders) || [];
    };

    engine.getHistory = function (accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        return this._historyMemCache.get(`${accId}::${sc}`) || [];
    };

    engine.queryHistoryPaged = function (page = 0, pageSize = 100, accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        return dbStore.queryPaged('history', accId, sc, page, pageSize);
    };

    engine.queryLedgerPaged = function (page = 0, pageSize = 100, accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        return dbStore.queryPaged('ledger', accId, sc, page, pageSize);
    };

    engine.getBacktestStats = async function (accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        const key = `${accId}::${sc}`;
        const st = await dbStore.computeStats(accId, sc);
        this._statsCache.set(key, st);
        return st;
    };

    engine.getAccountSummary = function (accountId = null, scope = null) {
        const acc = this.getAccountById(accountId) || createDefaultAccountMeta({ id: 'paper_default' });
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        let floatingPnl = 0;
        let usedMargin = 0;
        for (const p of (hot.positions || [])) {
            floatingPnl += Number(p.profit || 0);
            usedMargin += Number(p.margin || 0);
        }
        const bal = Number(hot.balance ?? acc.initialBalance ?? 100000);
        const equity = Math.round((bal + floatingPnl) * 100) / 100;
        const freeMargin = Math.round(Math.max(0, equity - usedMargin) * 100) / 100;
        const marginLevel = usedMargin > 0 ? Math.round((equity / usedMargin) * 1000) / 10 : 0;
        const st = this._statsCache.get(`${acc.id}::${sc}`);
        return {
            connected: true,
            brokerName: 'Paper Trading',
            accountId: acc.id,
            nickname: acc.name,
            scope: sc,
            isReplayScope: sc === 'replay' || acc.replayPermission === 'replay_dedicated',
            replayPermission: acc.replayPermission,
            tickerMode: acc.tickerMode,
            allowedTickers: acc.allowedTickers || [],
            leverage: acc.leverage || 100,
            balance: bal,
            initialBalance: Number(hot.initialBalance ?? acc.initialBalance ?? 100000),
            equity,
            floatingPnl: Math.round(floatingPnl * 100) / 100,
            usedMargin: Math.round(usedMargin * 100) / 100,
            freeMargin,
            marginLevel,
            currency: acc.currency || 'USD',
            openPositionsCount: (hot.positions || []).length,
            pendingOrdersCount: (hot.orders || []).length,
            closedTradesCount: st ? st.totalTrades : (this.getHistory(acc.id, sc).length)
        };
    };

    engine.hydrateAllOpenStates = async function () {
        const accs = this.getAccounts();
        let updatedAny = false;
        const tasks = [];
        for (const a of accs) {
            if (!a || !a.id) continue;
            const scopes = a.replayPermission === 'both_isolated' ? ['main', 'replay'] : ['main'];
            for (const sc of scopes) {
                const key = `${a.id}::${sc}`;
                if (this._hydratedScopes.has(key)) continue;
                tasks.push((async () => {
                    try {
                        const seqBefore = this._scopeMutationSeq.get(key) || 0;
                        const openRec = await dbStore.getOpenState(key);
                        const seqAfter = this._scopeMutationSeq.get(key) || 0;
                        if (openRec && seqBefore === seqAfter) {
                            const prevHot = this._hotCache[key];
                            const prevCount = (prevHot?.positions?.length || 0) + (prevHot?.orders?.length || 0);
                            this._hotCache[key] = Object.assign(this._ensureScopeHot(a.id, sc), openRec);
                            const nextCount = (this._hotCache[key]?.positions?.length || 0) + (this._hotCache[key]?.orders?.length || 0);
                            if (nextCount > 0 || prevCount !== nextCount) updatedAny = true;
                        }
                    } catch (_) {}
                })());
            }
        }
        await Promise.all(tasks);
        if (updatedAny) {
            writeHotCache(this._hotCache);
            this.notifyListeners();
            if (window.TVBrokerPanel) {
                window.TVBrokerPanel.renderOrPatch?.('paper', false);
                window.TVBrokerPanel.syncBadgesToDock?.();
            }
        }
    };

    engine.getAllAccountsActiveOverview = function (excludeAccountId = null, excludeScope = null) {
        const accs = this.getAccounts();
        const exId = excludeAccountId ? String(excludeAccountId) : '';
        const exSc = excludeScope ? String(excludeScope) : '';
        const accounts = [];
        const items = [];
        const otherAccountsSummary = [];
        const activeSummaryParts = [];
        let totalPositions = 0;
        let totalOrders = 0;
        let otherPositions = 0;
        let otherOrders = 0;
        let totalFloatingPnl = 0;

        const fmtCurSym = (cur) => {
            const c = String(cur || 'USD').toUpperCase();
            return c === 'INR' ? '₹' : (c === 'EUR' ? '€' : (c === 'GBP' ? '£' : (c === 'JPY' ? '¥' : '$')));
        };

        for (const a of accs) {
            if (!a || !a.id) continue;
            const aid = String(a.id);
            const cur = String(a.currency || 'USD').toUpperCase();
            const curSym = fmtCurSym(cur);
            const execMode = this.getExecutionMode(aid);
            const accName = String(a.name || aid);
            const replayKey = `${aid}::replay`;
            const hasReplayHot = Boolean(this._hotCache[replayKey] && (((this._hotCache[replayKey].positions || []).length > 0) || ((this._hotCache[replayKey].orders || []).length > 0)));
            const scopes = (a.replayPermission === 'both_isolated' || hasReplayHot) ? ['main', 'replay'] : ['main'];
            const perScope = {};
            let accPos = 0;
            let accOrd = 0;
            let accPnl = 0;

            for (const sc of scopes) {
                const posList = this.getPositions(aid, sc) || [];
                const ordList = this.getOrders(aid, sc) || [];
                const sum = this.getAccountSummary(aid, sc);
                const posCnt = posList.length;
                const ordCnt = ordList.length;
                const scPnl = Number(sum?.floatingPnl || 0);
                perScope[sc] = {
                    scope: sc,
                    posCount: posCnt,
                    ordCount: ordCnt,
                    positions: posList,
                    orders: ordList,
                    balance: Number(sum?.balance ?? a.initialBalance ?? 100000),
                    equity: Number(sum?.equity ?? a.initialBalance ?? 100000),
                    floatingPnl: scPnl
                };
                accPos += posCnt;
                accOrd += ordCnt;
                accPnl += scPnl;
                totalPositions += posCnt;
                totalOrders += ordCnt;
                totalFloatingPnl += scPnl;

                const isCurrent = Boolean(exId && aid === exId && (!exSc || sc === exSc));
                if (!isCurrent && (posCnt > 0 || ordCnt > 0)) {
                    otherPositions += posCnt;
                    otherOrders += ordCnt;
                    const scopeTag = sc === 'replay' ? ' (Replay)' : '';
                    const lbl = `${accName.slice(0, 14)}${scopeTag}`;
                    activeSummaryParts.push(`${lbl}: ${posCnt}P/${ordCnt}O`);
                    otherAccountsSummary.push({
                        accountId: aid,
                        accountName: accName,
                        scope: sc,
                        label: `${accName}${scopeTag}`,
                        posCount: posCnt,
                        ordCount: ordCnt,
                        floatingPnl: scPnl,
                        currencySym: curSym,
                        executionMode: execMode
                    });
                }

                for (const p of posList) {
                    if (!p) continue;
                    items.push({
                        kind: 'position',
                        accountId: aid,
                        accountName: accName,
                        scope: sc,
                        scopeLabel: sc === 'replay' ? 'Replay Ledger' : (a.replayPermission === 'both_isolated' ? 'Live Ledger' : 'Main'),
                        isCurrentTarget: isCurrent,
                        executionMode: execMode,
                        currency: cur,
                        currencySym: curSym,
                        ticket: p.ticket || p.id,
                        symbol: p.symbol || '',
                        side: String(p.type || 'BUY').toUpperCase(),
                        qty: Number(p.lots || 0),
                        price: Number(p.open_price || 0),
                        livePrice: Number(p.current_price || p.open_price || 0),
                        tp: Number(p.tp || 0),
                        sl: Number(p.sl || 0),
                        pnl: Number(p.profit || 0),
                        timeTs: Number(p.open_ts || Date.parse(p.open_time) || 0),
                        timeText: p.open_time || '',
                        raw: p
                    });
                }
                for (const o of ordList) {
                    if (!o) continue;
                    items.push({
                        kind: 'order',
                        accountId: aid,
                        accountName: accName,
                        scope: sc,
                        scopeLabel: sc === 'replay' ? 'Replay Ledger' : (a.replayPermission === 'both_isolated' ? 'Live Ledger' : 'Main'),
                        isCurrentTarget: isCurrent,
                        executionMode: execMode,
                        currency: cur,
                        currencySym: curSym,
                        ticket: o.ticket || o.id,
                        symbol: o.symbol || '',
                        side: String(o.type || o.orderType || 'PENDING').toUpperCase(),
                        qty: Number(o.lots || 0),
                        price: Number(o.price || 0),
                        livePrice: Number(o.current_price || o.price || 0),
                        tp: Number(o.tp || 0),
                        sl: Number(o.sl || 0),
                        pnl: 0,
                        timeTs: Number(o.ts || Date.parse(o.time) || 0),
                        timeText: o.time || '',
                        raw: o
                    });
                }
            }

            accounts.push({
                account: a,
                accountId: aid,
                accountName: accName,
                currency: cur,
                currencySym: curSym,
                executionMode: execMode,
                main: perScope.main || { scope: 'main', posCount: 0, ordCount: 0, positions: [], orders: [], balance: a.initialBalance || 100000, equity: a.initialBalance || 100000, floatingPnl: 0 },
                replay: perScope.replay || null,
                totalPos: accPos,
                totalOrd: accOrd,
                totalPnl: Math.round(accPnl * 100) / 100
            });
        }

        items.sort((a, b) => {
            if (a.kind !== b.kind) return a.kind === 'position' ? -1 : 1;
            return Number(b.timeTs || 0) - Number(a.timeTs || 0);
        });

        return {
            accounts,
            items,
            totalPositions,
            totalOrders,
            totalFloatingPnl: Math.round(totalFloatingPnl * 100) / 100,
            otherPositions,
            otherOrders,
            otherActiveCount: otherPositions + otherOrders,
            otherAccountsSummary,
            otherSummaryText: activeSummaryParts.join(', ')
        };
    };

    engine._evaluateScopeTick = function (acc, sc, hot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, opts = {}) {
        let dirty = false;
        let pnlDirty = false;
        let fills = 0;
        let closes = 0;
        const execMode = this.getExecutionMode(acc.id);
        const fyersExitQueue = [];
        const closedByMerged = new Set();
        this._ensureSymBaseCheckpoint?.(hot, cSym);
        const balBeforeSym = Number(hot.balance || 0);

        const nextPositions = [];
        for (const pos of (hot.positions || [])) {
            if (cleanSym(pos.symbol) !== cSym || (feedCtx && !this._itemMatchesChartFeed(acc, pos, feedCtx))) {
                nextPositions.push(pos);
                continue;
            }
            const curPx = this._isBuyType(pos.type) ? adjBid : adjAsk;
            const pnl = this._computePositionPnL(pos, curPx, spec);
            if (pos.current_price !== curPx || pos.profit !== pnl.profit) {
                pos.current_price = curPx;
                pos.pips = pnl.pips;
                pos.profit = pnl.profit;
                pnlDirty = true;
            }
            nextPositions.push(pos);
        }
        hot.positions = nextPositions;

        if (execMode === 'hybrid' && hot.mergedTargets && typeof hot.mergedTargets === 'object') {
            const mtList = Object.values(hot.mergedTargets)
                .filter(mt => mt && cleanSym(mt.symbol) === cSym && Number(mt.price) > 0)
                .sort((a, b) => {
                    const rA = a.role === 'sl' ? 'sl' : 'tp';
                    const rB = b.role === 'sl' ? 'sl' : 'tp';
                    if (rA !== rB) return rA === 'sl' ? -1 : 1;
                    const sideA = String(a.side || 'BUY').toUpperCase();
                    // Process tightest SL first (highest for BUY, lowest for SELL) and nearest TP first (lowest for BUY, highest for SELL)
                    if (rA === 'sl') return sideA === 'BUY' ? (Number(b.price) - Number(a.price)) : (Number(a.price) - Number(b.price));
                    return sideA === 'BUY' ? (Number(a.price) - Number(b.price)) : (Number(b.price) - Number(a.price));
                });
            for (const mt of mtList) {
                if (!hot.mergedTargets[String(mt.id)]) continue; // May have been OCO-trimmed by an earlier hit on same tick!
                const mtSide = String(mt.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
                const mtRole = mt.role === 'sl' ? 'sl' : 'tp';
                const trigPx = Number(mt.price);
                const curExitPx = mtSide === 'BUY' ? adjBid : adjAsk;
                const hit = mtRole === 'tp'
                    ? (mtSide === 'BUY' ? adjBid >= trigPx : adjAsk <= trigPx)
                    : (mtSide === 'BUY' ? adjBid <= trigPx : adjAsk >= trigPx);
                if (!hit) continue;
                const execExitPx = (opts.isGapOpen || opts.isTick) ? curExitPx : trigPx;
                const reasonLabel = mtRole === 'tp'
                    ? (mt.hideTarget ? 'Stealth Pooled TP' : 'Merged Take Profit')
                    : (mt.hideTarget ? 'Stealth Pooled SL' : 'Merged Stop Loss');
                const exitCount = this._executePoolExitClose(acc, sc, hot, mt, execExitPx, reasonLabel, ts, iso, {
                    hitTarget: mtRole,
                    exitRequestedPrice: trigPx,
                    overrideTp: mtRole === 'tp' ? trigPx : undefined,
                    overrideSl: mtRole === 'sl' ? trigPx : undefined,
                    stealthTp: mtRole === 'tp' ? Boolean(mt.hideTarget) : false,
                    stealthSl: mtRole === 'sl' ? Boolean(mt.hideTarget) : false,
                    dynSl: (mt.role === 'sl' && mt.dynSl) ? Number(mt.dynSl.trigger_price || 0) : 0
                }, feedCtx);
                if (exitCount > 0) {
                    dirty = true;
                    closes += exitCount;
                }
            }
        }

        const postMergedPositions = [];
        for (const pos of (hot.positions || [])) {
            if (cleanSym(pos.symbol) !== cSym || (feedCtx && !this._itemMatchesChartFeed(acc, pos, feedCtx))) {
                postMergedPositions.push(pos);
                continue;
            }
            const stRule = (hot.stealthTargets && hot.stealthTargets[String(pos.ticket)]) || null;
            const dynRuleHit = (hot.dynRules && hot.dynRules[String(pos.ticket)]) || null;
            const effTp = (stRule && stRule.hide_tp && Number(stRule.tp) > 0) ? Number(stRule.tp) : Number(pos.tp || 0);
            const effSl = (stRule && stRule.hide_sl && Number(stRule.sl) > 0) ? Number(stRule.sl) : Number(pos.sl || 0);
            const stealthTpOn = Boolean(stRule && stRule.hide_tp && Number(stRule.tp) > 0);
            const stealthSlOn = Boolean(stRule && stRule.hide_sl && Number(stRule.sl) > 0);
            const dynSlPx = Number((dynRuleHit && dynRuleHit.trigger_price) || 0);
            const isBuyPos = this._isBuyType(pos.type);
            const curPx = isBuyPos ? adjBid : adjAsk;
            if (effTp > 0) {
                const tpHit = isBuyPos ? (adjBid >= effTp) : (adjAsk <= effTp);
                if (tpHit) {
                    const tpReason = stealthTpOn ? 'Stealth TP' : 'Take Profit';
                    const tpOrderType = stealthTpOn ? 'STEALTH TP (LMT)' : 'TAKE PROFIT (LMT)';
                    const execTpPx = (opts.isGapOpen || opts.isTick) ? curPx : effTp;
                    const exitMeta = {
                        exitOrderType: tpOrderType,
                        exitRequestedPrice: effTp,
                        hitTarget: 'tp',
                        overrideSl: effSl,
                        overrideTp: effTp,
                        stealthSl: stealthSlOn,
                        stealthTp: stealthTpOn,
                        dynSl: dynSlPx
                    };
                    if (execMode === 'fyers' || pos.executionMode === 'fyers') {
                        postMergedPositions.push(pos);
                        fyersExitQueue.push({ symbol: pos.rawSymbol || pos.symbol, type: isBuyPos ? 'SELL' : 'BUY', lots: pos.lots, price: execTpPx, reason: tpReason, exitMeta });
                    } else {
                        const tpPnl = this._computePositionPnL(pos, execTpPx, spec);
                        pos.profit = tpPnl.profit;
                        pos.pips = tpPnl.pips;
                        this._finalizeClose(acc.id, sc, hot, pos, execTpPx, tpReason, ts, iso, exitMeta);
                    }
                    dirty = true;
                    closes++;
                    continue;
                }
            }
            if (effSl > 0) {
                const slHit = isBuyPos ? (adjBid <= effSl) : (adjAsk >= effSl);
                if (slHit) {
                    const slReason = stealthSlOn ? 'Stealth SL' : 'Stop Loss';
                    const slOrderType = stealthSlOn ? 'STEALTH SL (STP)' : 'STOP LOSS (STP)';
                    // On opening gap or real tick gap through SL, close at actual market gap price (slippage); intrabar OHLC closes at SL level.
                    const execSlPx = (opts.isGapOpen || opts.isTick) ? curPx : effSl;
                    const exitMeta = {
                        exitOrderType: slOrderType,
                        exitRequestedPrice: effSl,
                        hitTarget: 'sl',
                        overrideSl: effSl,
                        overrideTp: effTp,
                        stealthSl: stealthSlOn,
                        stealthTp: stealthTpOn,
                        dynSl: dynSlPx
                    };
                    if (execMode === 'fyers' || pos.executionMode === 'fyers') {
                        postMergedPositions.push(pos);
                        fyersExitQueue.push({ symbol: pos.rawSymbol || pos.symbol, type: isBuyPos ? 'SELL' : 'BUY', lots: pos.lots, price: execSlPx, reason: slReason, exitMeta });
                    } else {
                        const slPnl = this._computePositionPnL(pos, execSlPx, spec);
                        pos.profit = slPnl.profit;
                        pos.pips = slPnl.pips;
                        this._finalizeClose(acc.id, sc, hot, pos, execSlPx, slReason, ts, iso, exitMeta);
                    }
                    dirty = true;
                    closes++;
                    continue;
                }
            }
            postMergedPositions.push(pos);
        }
        hot.positions = postMergedPositions;
        for (const fx of fyersExitQueue) {
            this._executeFillOnScope(acc.id, sc, hot, {
                symbol: fx.symbol,
                type: fx.type,
                lots: fx.lots,
                price: fx.price,
                requestedPrice: fx.exitMeta ? fx.exitMeta.exitRequestedPrice : fx.price,
                orderType: fx.exitMeta ? fx.exitMeta.exitOrderType : 'MARKET',
                hitTarget: fx.exitMeta ? fx.exitMeta.hitTarget : '',
                _exitMeta: fx.exitMeta || null,
                comment: fx.reason,
                _closeReason: fx.reason,
                ts,
                iso
            });
        }

        const findTargetPosForReduceOnly = (o) => {
            const ordSide = String(o.type || '').toUpperCase().startsWith('BUY') ? 'BUY' : 'SELL';
            const oppOpen = (hot.positions || []).filter(p =>
                p &&
                cleanSym(p.symbol) === cleanSym(o.symbol) &&
                String(p.type || '').toUpperCase() !== ordSide &&
                Number(p.lots || 0) > 1e-6 &&
                (acc.brokerBindMode !== 'strict_broker_server' || this._itemMatchesChartFeed(acc, p, feedCtx))
            );
            if (!o._netUnpackedScope && o.netParentTicket) {
                const exact = oppOpen.find(p => Number(p.ticket) === Number(o.netParentTicket));
                if (exact) return { pos: exact, totalLots: Number(exact.lots || 0), list: [exact] };
                if (execMode !== 'fyers') return { pos: null, totalLots: 0, list: [] };
            }
            const totalLots = oppOpen.reduce((s, p) => s + Number(p.lots || 0), 0);
            return { pos: oppOpen[0] || null, totalLots, list: oppOpen };
        };
        const nextOrders = [];
        for (const ord of (hot.orders || [])) {
            if (cleanSym(ord.symbol) !== cSym || (feedCtx && !this._itemMatchesChartFeed(acc, ord, feedCtx))) {
                nextOrders.push(ord);
                continue;
            }
            if (ord.reduceOnly) {
                const tgtInfo = findTargetPosForReduceOnly(ord);
                if (!tgtInfo.pos || !(tgtInfo.totalLots > 1e-6)) {
                    if (hot.stealthTargets) delete hot.stealthTargets[String(ord.ticket)];
                    dirty = true;
                    continue;
                }
            }
            let trig = false;
            let fillPx = ord.price;
            const useMktGapFill = !opts.isHistoricalIntrabar || opts.isGapOpen || opts.isTick;
            if (ord.type === 'BUY_LIMIT' && adjAsk <= ord.price) { trig = true; fillPx = useMktGapFill ? adjAsk : Number(ord.price); }
            else if (ord.type === 'SELL_LIMIT' && adjBid >= ord.price) { trig = true; fillPx = useMktGapFill ? adjBid : Number(ord.price); }
            else if (ord.type === 'BUY_STOP' && adjAsk >= ord.price) { trig = true; fillPx = useMktGapFill ? adjAsk : Number(ord.price); }
            else if (ord.type === 'SELL_STOP' && adjBid <= ord.price) { trig = true; fillPx = useMktGapFill ? adjBid : Number(ord.price); }
            if (trig) {
                let execLots = Number(ord.lots || 0);
                if (ord.reduceOnly) {
                    const tgtInfo = findTargetPosForReduceOnly(ord);
                    if (tgtInfo && tgtInfo.totalLots > 0) execLots = Math.min(execLots, tgtInfo.totalLots);
                    else execLots = 0;
                }
                if (execLots > 1e-6) {
                    this._executeFillOnScope(acc.id, sc, hot, {
                        ticket: ord.ticket,
                        symbol: ord.symbol,
                        type: ord.type.startsWith('BUY') ? 'BUY' : 'SELL',
                        lots: execLots,
                        price: fillPx,
                        requestedPrice: Number(ord.requestedPrice || ord.price || fillPx),
                        orderType: ord.reduceOnly ? (ord.netExitRole === 'tp' ? 'SPLIT TP (LMT)' : (ord.netExitRole === 'sl' ? 'SPLIT SL (STP)' : 'REDUCE LIMIT')) : (ord.orderType || (ord.exact_limit ? 'EXACT LIMIT' : ord.type)),
                        hitTarget: ord.netExitRole === 'tp' ? 'tp' : (ord.netExitRole === 'sl' ? 'sl' : ''),
                        sl: ord.reduceOnly ? 0 : ord.sl,
                        tp: ord.reduceOnly ? 0 : ord.tp,
                        hideSl: Boolean(ord.hide_sl),
                        hideTp: Boolean(ord.hide_tp),
                        _reduceOnly: Boolean(ord.reduceOnly),
                        netParentTicket: ord.netParentTicket || null,
                        _netUnpackedScope: ord._netUnpackedScope || '',
                        _closeReason: ord.netExitRole === 'tp' ? 'Partial TP' : (ord.netExitRole === 'sl' ? 'Partial SL' : undefined),
                        comment: ord.reduceOnly ? (ord.netExitRole === 'tp' ? 'Partial Split TP' : (ord.netExitRole === 'sl' ? 'Partial Split SL' : 'Partial Split Exit')) : `Order #${ord.ticket} Filled`,
                        ts,
                        iso,
                        entryTimeframe: ord.entryTimeframe,
                        ownerTabId: ord.ownerTabId || this.getTabId()
                    });
                }
                dirty = true;
                fills++;
            } else {
                nextOrders.push(ord);
            }
        }
        hot.orders = nextOrders;

        if (dirty && typeof this._recordSymCheckpoint === 'function') {
            this._recordSymCheckpoint(hot, cSym, ts, balBeforeSym);
        }

        if (opts.updateCursor) {
            hot.replayCursorSec = Math.floor(ts / 1000);
        }
        return { dirty, pnlDirty, fills, closes };
    };

    engine.getReplayCatchUpTargets = function () {
        const out = [];
        for (const acc of (this._meta?.accounts || [])) {
            if (!acc || acc.replayPermission === 'forward_only') continue;
            const sc = acc.replayPermission === 'both_isolated' ? 'replay' : 'main';
            const hot = this._ensureScopeHot(acc.id, sc);
            const symSet = new Set();
            for (const p of (hot.positions || [])) { if (p && p.symbol) symSet.add(p.symbol); }
            for (const o of (hot.orders || [])) { if (o && o.symbol) symSet.add(o.symbol); }
            let queuedCount = 0;
            if (hot.replayActionQueue) {
                for (const s of Object.keys(hot.replayActionQueue)) {
                    if (Array.isArray(hot.replayActionQueue[s]) && hot.replayActionQueue[s].length > 0) {
                        symSet.add(s);
                        queuedCount += hot.replayActionQueue[s].length;
                    }
                }
            }
            if (symSet.size > 0) {
                out.push({
                    accountId: acc.id,
                    scope: sc,
                    accountName: acc.name,
                    symbols: Array.from(symSet),
                    cursorSec: Number(hot.replayCursorSec || 0),
                    queuedCount
                });
            }
        }
        return out;
    };

    engine.evaluateBarOnScope = function (accountId, scope, symbol, bar, opts = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc || !bar) return { dirty: false, fills: 0, closes: 0 };
        const hot = this._ensureScopeHot(acc.id, scope);
        const spec = this.getSymbolSpec(symbol, acc.id);
        const cSym = cleanSym(symbol);
        const feedCtx = acc.brokerBindMode === 'strict_broker_server' ? this.getUnderlyingFeedContext(symbol) : null;
        const barMs = Number(bar.time) > 1e12 ? Number(bar.time) : Number(bar.time) * 1000;
        const { ts, iso } = this._nowIso(barMs);
        let qApplied = 0;
        if (typeof this._processQueuedActionsForBar === 'function') {
            const qRes = this._processQueuedActionsForBar(acc, scope, hot, cSym, barMs, Number(bar.open ?? bar.close ?? 0), spec);
            qApplied = Number(qRes?.executed || 0);
        }
        const oNum = Number(bar.open ?? bar.close ?? 0);
        const hNum = Number(bar.high ?? bar.close ?? oNum);
        const lNum = Number(bar.low ?? bar.close ?? oNum);
        const cNum = Number(bar.close ?? oNum);
        const isFlatTick = Math.abs(oNum - hNum) < 1e-12 && Math.abs(hNum - lNum) < 1e-12 && Math.abs(lNum - cNum) < 1e-12;
        const isUp = cNum >= oNum;
        const pts = isFlatTick
            ? [{ px: cNum, isGapOpen: true, isTick: true, isHistoricalIntrabar: false }]
            : [
                { px: oNum, isGapOpen: true, isTick: false, isHistoricalIntrabar: false },
                { px: isUp ? lNum : hNum, isGapOpen: false, isTick: false, isHistoricalIntrabar: true },
                { px: isUp ? hNum : lNum, isGapOpen: false, isTick: false, isHistoricalIntrabar: true },
                { px: cNum, isGapOpen: false, isTick: false, isHistoricalIntrabar: true }
            ];
        let totalFills = qApplied;
        let totalCloses = 0;
        let anyDirty = qApplied > 0;
        let anyPnlDirty = false;
        for (const step of pts) {
            const p = Number(step.px);
            if (!Number.isFinite(p) || p <= 0) continue;
            let adjBid = p;
            let adjAsk = p;
            if (spec.spreadPips > 0) {
                const half = (spec.spreadPips * spec.pipUnit) / 2;
                adjBid = p - half;
                adjAsk = p + half;
            }
            const r = this._evaluateScopeTick(acc, scope, hot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, {
                updateCursor: opts.updateCursor !== false,
                isGapOpen: step.isGapOpen,
                isTick: step.isTick,
                isHistoricalIntrabar: step.isHistoricalIntrabar
            });
            if (r.dirty) anyDirty = true;
            if (r.pnlDirty) anyPnlDirty = true;
            totalFills += r.fills;
            totalCloses += r.closes;
        }
        if (opts.updateLiveWatermark) {
            if (!hot.liveLastEvalBySym) hot.liveLastEvalBySym = {};
            hot.liveLastEvalBySym[cSym] = Math.max(Number(hot.liveLastEvalBySym[cSym] || 0), barMs);
        }
        if (!opts.deferPersist && (anyDirty || anyPnlDirty)) {
            this._persistHot(hot.scopeKey, 'replay_catchup');
        }
        return { dirty: anyDirty, pnlDirty: anyPnlDirty, fills: totalFills, closes: totalCloses };
    };

    engine.flushScopeAfterCatchUp = function (accountId, scope, opts = {}) {
        const hot = this._ensureScopeHot(accountId, scope);
        if (hot) {
            if (!opts?.preserveQueue && hot.replayActionQueue && Object.keys(hot.replayActionQueue).length > 0) {
                hot.replayActionQueue = {};
            }
            hot.replayTicketMap = {};
        }
        this._persistHot(hot.scopeKey, 'replay_catchup');
        this.notifyListeners?.();
        try {
            const ui = window.TradeUIInstance;
            if (ui && window.TradingEngine?.getActiveBrokerKey(ui.currentSymbol) === 'paper') {
                ui.positions = this.getPositionsForChart ? this.getPositionsForChart(ui.currentSymbol) : this.getPositions();
                ui.orders = this.getOrdersForChart ? this.getOrdersForChart(ui.currentSymbol) : this.getOrders();
                ui.syncNativeChartLines?.();
                ui.renderOnChartWidget?.();
            }
            window.TVBrokerPanel?.renderOrPatch?.('paper', true);
        } catch (_) {}
    };

    engine.flushQueuedActionsToLive = function (accountId, scope, symbol, nowMs, refPx = 0) {
        const acc = this.getAccountById(accountId);
        if (!acc || !symbol) return { executed: 0 };
        const hot = this._ensureScopeHot(acc.id, scope);
        const cSym = cleanSym(symbol);
        const spec = this.getSymbolSpec(symbol, acc.id);
        let executed = 0;
        if (typeof this._processQueuedActionsForBar === 'function' && hot.replayActionQueue && Array.isArray(hot.replayActionQueue[cSym])) {
            const livePrice = Number(refPx || this.getLivePrice?.(symbol)?.bid || this.getLivePrice?.(symbol)?.last || 0);
            const r = this._processQueuedActionsForBar(acc, scope, hot, cSym, Number(nowMs || Date.now()), livePrice, spec);
            executed = Number(r?.executed || 0);
        }
        if (hot.replayActionQueue && hot.replayActionQueue[cSym]) {
            delete hot.replayActionQueue[cSym];
        }
        return { executed };
    };

    engine.isIndianMarket = function (symbol) {
        const raw = String(symbol || '').trim();
        if (!raw) return false;
        try {
            if (window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function') {
                return window.TradingEngine.getMarketType(raw) === 'indian';
            }
        } catch (_) {}
        const up = raw.toUpperCase();
        return up.startsWith('NSE:') || up.startsWith('BSE:') || up.startsWith('MCX:') || up.startsWith('NFO:') || up.startsWith('BFO:') || up.startsWith('CDS:') || up.includes('NIFTY') || up.includes('SENSEX');
    };

    engine.getSmallestTimeframePlan = function (symbol) {
        const indian = this.isIndianMarket(symbol);
        return indian
            ? { broker: 'fyers', primary: '5S', fallback: '1', candidates: ['5S', '1'] }
            : { broker: 'mt5', primary: '1T', fallback: '1', candidates: ['1T', '1'] };
    };

    engine._buildHistSymInfo = function (symbol) {
        const rawSym = String(symbol || '').trim();
        const clean = cleanSym(rawSym);
        const indian = this.isIndianMarket(rawSym);
        const prefix = rawSym.includes(':') ? rawSym.split(':')[0].toUpperCase() : '';
        const exch = (prefix === 'NSE' || prefix === 'BSE' || prefix === 'MCX' || prefix === 'NFO' || prefix === 'BFO' || prefix === 'CDS')
            ? prefix
            : (indian ? 'NSE' : prefix);
        try {
            const subs = window.TVBarReplay?.subscribers;
            if (subs && typeof subs.values === 'function') {
                for (const s of subs.values()) {
                    if (s?.symbolInfo && cleanSym(s.symbolInfo.name) === clean) return s.symbolInfo;
                }
            }
        } catch (_) {}
        return { name: rawSym || clean, ticker: rawSym || clean, exchange: exch || '' };
    };

    engine._fetchHistRangeSingleRes = async function (symbol, tf, fromSec, toSec, opts = {}) {
        const clean = cleanSym(symbol);
        const indian = this.isIndianMarket(symbol);
        const accId = opts.accountId || null;
        const fromMs = Math.floor(Number(fromSec || 0) * 1000);
        const toMs = Math.floor(Number(toSec || 0) * 1000);
        const filterBars = (arr) => {
            if (!Array.isArray(arr) || !arr.length) return [];
            const out = [];
            for (const b of arr) {
                if (!b) continue;
                const bt = Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000;
                if (!Number.isFinite(bt) || bt < fromMs || bt > toMs) continue;
                out.push({ ...b, time: bt });
            }
            out.sort((a, b) => a.time - b.time);
            return out;
        };

        // 1. MT5 Direct Bridge (supports '1T' real ticks + '1' 1m + '5'...)
        if (!indian && window.MT5API && typeof window.MT5API.fetchBars === 'function') {
            const mt5Acc = window.MT5API.getActiveAccount?.() || (Array.isArray(window.MT5API.accounts) ? window.MT5API.accounts[0] : null);
            const mt5Online = Boolean(mt5Acc && (mt5Acc.connected || mt5Acc.is_connected || window.MT5API.isConnected));
            if (mt5Online) {
                try {
                    const isTickTf = String(tf).toUpperCase() === '1T';
                    const maxSpanForTicks = isTickTf ? 3600 : (toSec - fromSec + 60);
                    if ((toSec - fromSec) <= maxSpanForTicks || !isTickTf) {
                        const bars = await Promise.race([
                            window.MT5API.fetchBars(clean, tf, fromSec, toSec, 5000, mt5Acc.id, { fastBoot: Boolean(opts.fastBoot) }),
                            new Promise(r => setTimeout(() => r([]), isTickTf ? 4000 : 4500))
                        ]);
                        const f = filterBars(bars);
                        if (f.length > 0) return f;
                    }
                } catch (_) {}
            }
        }

        // 2. MT5 Parquet (1m / 5m / 1h — Parquet does not archive 1T/5S)
        if (!indian && !String(tf).toUpperCase().endsWith('T') && !String(tf).toUpperCase().endsWith('S')
            && window.MT5_HF_SYNC_ENABLED === true && window.MT5ParquetIndex && typeof window.MT5ParquetIndex.queryBars === 'function') {
            try {
                const mt5Acc = window.MT5API?.getActiveAccount?.();
                const srv = (mt5Acc && mt5Acc.server) ? mt5Acc.server : 'MT5';
                const pq = await window.MT5ParquetIndex.queryBars(srv, clean, tf, Math.max(0, fromSec - 60), toSec, 12000, false);
                const f = filterBars(pq && pq.bars);
                if (f.length > 0) return f;
            } catch (_) {}
        }

        // 3. Fyers / Datafeed fallback ('5S' or '1' on Indian, or '1T'/'1' via Datafeed mocks)
        if (window.Datafeed && typeof window.Datafeed.getBars === 'function') {
            const symInfo = this._buildHistSymInfo(symbol);
            try {
                if (opts.bypassReplay !== false) window._tvReplayBypassDepth = (window._tvReplayBypassDepth || 0) + 1;
                const fetched = await Promise.race([
                    new Promise((resolve) => {
                        try {
                            const p = window.Datafeed.getBars(
                                symInfo,
                                String(tf),
                                { from: fromSec, to: toSec, countBack: 5000, firstDataRequest: false, _tvReplayBypass: opts.bypassReplay !== false },
                                (bars) => resolve(bars || []),
                                () => resolve([])
                            );
                            if (p && typeof p.catch === 'function') p.catch(() => resolve([]));
                        } catch (_) {
                            resolve([]);
                        }
                    }),
                    new Promise(r => setTimeout(() => r([]), opts.timeoutMs || 4500))
                ]);
                const f = filterBars(fetched);
                if (f.length > 0) return f;
            } catch (_) {} finally {
                if (opts.bypassReplay !== false) window._tvReplayBypassDepth = Math.max(0, (window._tvReplayBypassDepth || 1) - 1);
            }
        }
        return [];
    };

    engine.fetchSmallestHistoricalBars = async function (symbol, fromSec, toSec, opts = {}) {
        const fSec = Math.floor(Number(fromSec || 0));
        const tSec = Math.floor(Number(toSec || 0));
        if (!(tSec > fSec)) return { bars: [], sourceRes: '', plan: this.getSmallestTimeframePlan(symbol) };
        const plan = this.getSmallestTimeframePlan(symbol);
        const candidates = [...plan.candidates];
        if (opts.fallbackRes && !candidates.includes(String(opts.fallbackRes))) {
            candidates.push(String(opts.fallbackRes));
        }

        const cSym = cleanSym(symbol);
        if (opts.barsBySym && (Array.isArray(opts.barsBySym[cSym]) || Array.isArray(opts.barsBySym[symbol]))) {
            const injected = (opts.barsBySym[symbol] || opts.barsBySym[cSym]).filter((b) => {
                if (!b) return false;
                const bt = Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000;
                return bt > fSec * 1000 && bt <= tSec * 1000;
            }).map(b => ({ ...b, time: Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000 }))
              .sort((a, b) => a.time - b.time);
            return { bars: injected, sourceRes: opts.injectedRes || plan.primary, plan };
        }

        // Try smallest primary resolution first (MT5: '1T', Fyers: '5S')
        let primaryBars = [];
        const spanSec = tSec - fSec;
        const canTryPrimary = plan.primary === '5S' ? (spanSec <= 86400 * 30) : (spanSec <= 86400 * 5);
        if (canTryPrimary) {
            primaryBars = await this._fetchHistRangeSingleRes(symbol, plan.primary, fSec, tSec, opts);
        }

        if (primaryBars.length > 0) {
            // If fine ticks/5S start partway into the gap (e.g. terminal retained only recent ticks), backfill earlier head with 1m ('1')!
            const firstPrimarySec = Math.floor(Number(primaryBars[0].time) / 1000);
            if (firstPrimarySec - fSec > 180) {
                const headBars = await this._fetchHistRangeSingleRes(symbol, plan.fallback, fSec, firstPrimarySec - 1, opts);
                if (headBars.length > 0) {
                    const combined = [...headBars.filter(b => b.time < primaryBars[0].time), ...primaryBars];
                    return { bars: combined, sourceRes: `${plan.fallback}+${plan.primary}`, plan };
                }
            }
            return { bars: primaryBars, sourceRes: plan.primary, plan };
        }

        // Fallback to 1m ('1') all the time when ticks/'5S' are unavailable (or coarse chart TF if even '1' is absent on ancient ranges)
        for (let i = 1; i < candidates.length; i++) {
            const fbTf = candidates[i];
            const fbBars = await this._fetchHistRangeSingleRes(symbol, fbTf, fSec, tSec, opts);
            if (fbBars.length > 0) {
                return { bars: fbBars, sourceRes: fbTf, plan };
            }
        }
        return { bars: [], sourceRes: '', plan };
    };

    engine.scheduleOfflineCatchUp = function (delayMs = 200) {
        if (this._offlineCatchUpTimer) clearTimeout(this._offlineCatchUpTimer);
        this._offlineCatchUpTimer = setTimeout(() => {
            this._offlineCatchUpTimer = null;
            this.catchUpOfflineSessions().catch(() => {});
        }, Math.max(0, Number(delayMs || 0)));
    };

    engine.catchUpOfflineSessions = async function (opts = {}) {
        if (this._offlineCatchUpPromise) return this._offlineCatchUpPromise;
        if (!opts.ignoreActiveReplay && window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive()) {
            return { skipped: 'replay_active', totalFills: 0, totalCloses: 0 };
        }
        const run = async () => {
            const nowMs = Number(opts.nowMs || Date.now());
            const minGapMs = Number(opts.minGapMs ?? 60000);
            const fallbackRes = opts.fallbackRes || (window.tvWidget?.activeChart?.()?.resolution?.() || '60');
            if (!this._catchingUpScopeSymKeys) this._catchingUpScopeSymKeys = new Set();
            if (!this._offlineCatchUpDoneKeys) this._offlineCatchUpDoneKeys = new Set();

            const accList = Array.isArray(this._meta?.accounts) ? this._meta.accounts : [];
            const tasks = [];
            for (const acc of accList) {
                if (!acc) continue;
                const scopes = acc.replayPermission === 'both_isolated' ? ['main', 'replay'] : ['main'];
                for (const sc of scopes) {
                    const key = `${acc.id}::${sc}`;
                    if (!this._hydratedScopes.has(key) && !opts.skipHydrate) {
                        try { await this.hydrateScope(acc.id, sc); } catch (_) {}
                    }
                    const hot = this._ensureScopeHot(acc.id, sc);
                    const hasReplayCursor = Number(hot.replayCursorSec || 0) > 0;
                    if (sc === 'replay' && hasReplayCursor) continue;
                    if (acc.replayPermission === 'replay_dedicated' && hasReplayCursor) continue;

                    const symMap = new Map();
                    for (const p of (hot.positions || [])) {
                        if (!p || !p.symbol) continue;
                        const cSym = cleanSym(p.symbol);
                        if (!cSym) continue;
                        const prev = symMap.get(cSym);
                        const refTs = Number(p.open_ts || (p.open_time ? Date.parse(p.open_time) : 0) || nowMs);
                        if (!prev) symMap.set(cSym, { rawSym: p.rawSymbol || p.symbol, earliestItemTs: refTs });
                        else prev.earliestItemTs = Math.min(prev.earliestItemTs, refTs);
                    }
                    for (const o of (hot.orders || [])) {
                        if (!o || !o.symbol) continue;
                        const cSym = cleanSym(o.symbol);
                        if (!cSym) continue;
                        const prev = symMap.get(cSym);
                        const refTs = Number(o.ts || o.update_ts || (o.time ? Date.parse(o.time) : 0) || nowMs);
                        if (!prev) symMap.set(cSym, { rawSym: o.rawSymbol || o.symbol, earliestItemTs: refTs });
                        else prev.earliestItemTs = Math.min(prev.earliestItemTs, refTs);
                    }

                    for (const [cSym, info] of symMap.entries()) {
                        const lockKey = `${key}::${cSym}`;
                        if (this._offlineCatchUpDoneKeys.has(lockKey) && !opts.force) continue;
                        if (this.hasPendingTabReplayRestore?.(cSym)) continue;
                        if (this._isReplayOwnedByOtherLiveTab?.(acc.id, cSym)) continue;
                        const lastWm = Number((hot.liveLastEvalBySym && hot.liveLastEvalBySym[cSym]) || 0);
                        const fromMs = lastWm > 0 ? lastWm : info.earliestItemTs;
                        if (!(fromMs > 0) || (nowMs - fromMs) < minGapMs) {
                            this._offlineCatchUpDoneKeys.add(lockKey);
                            continue;
                        }
                        tasks.push({ accId: acc.id, sc, scopeKey: key, lockKey, cSym, rawSym: info.rawSym, fromMs });
                    }
                }
            }

            if (!tasks.length) return { caughtUp: 0, totalFills: 0, totalCloses: 0, resUsed: [] };

            let totalFills = 0;
            let totalCloses = 0;
            const resUsed = new Set();
            const dirtyScopes = new Set();

            for (const t of tasks) {
                this._catchingUpScopeSymKeys.add(t.lockKey);
                try {
                    const res = await this.fetchSmallestHistoricalBars(
                        t.rawSym,
                        Math.floor(t.fromMs / 1000),
                        Math.floor(nowMs / 1000),
                        { accountId: t.accId, fallbackRes, barsBySym: opts.barsBySym, injectedRes: opts.injectedRes }
                    );
                    if (res && res.sourceRes) resUsed.add(res.sourceRes);
                    const bars = (res && Array.isArray(res.bars)) ? res.bars : [];
                    let symDirty = false;
                    for (const bar of bars) {
                        if (!bar) continue;
                        const bt = Number(bar.time) > 1e12 ? Number(bar.time) : Number(bar.time) * 1000;
                        if (bt <= t.fromMs || bt > nowMs) continue;
                        const ev = this.evaluateBarOnScope(t.accId, t.sc, t.rawSym, { ...bar, time: bt }, {
                            deferPersist: true,
                            updateCursor: false,
                            updateLiveWatermark: true
                        });
                        if (ev.dirty) symDirty = true;
                        totalFills += Number(ev.fills || 0);
                        totalCloses += Number(ev.closes || 0);
                    }
                    const hot = this._ensureScopeHot(t.accId, t.sc);
                    if (!hot.liveLastEvalBySym) hot.liveLastEvalBySym = {};
                    hot.liveLastEvalBySym[t.cSym] = Math.max(Number(hot.liveLastEvalBySym[t.cSym] || 0), nowMs);
                    if (symDirty || bars.length > 0) dirtyScopes.add(`${t.accId}::${t.sc}`);
                    this._offlineCatchUpDoneKeys.add(t.lockKey);
                } finally {
                    this._catchingUpScopeSymKeys.delete(t.lockKey);
                }
            }

            for (const sk of dirtyScopes) {
                const [aId, scName] = sk.split('::');
                this.flushScopeAfterCatchUp(aId, scName, { preserveQueue: true });
            }
            if (totalFills > 0 || totalCloses > 0) {
                const resTag = Array.from(resUsed).join('/') || 'hist';
                window.FyersAPI?.showToast?.(
                    `Offline catch-up (${resTag}): ${totalFills} filled, ${totalCloses} SL/TP settled`,
                    'success'
                );
            }
            return { caughtUp: tasks.length, totalFills, totalCloses, resUsed: Array.from(resUsed) };
        };

        this._offlineCatchUpPromise = run().finally(() => { this._offlineCatchUpPromise = null; });
        return this._offlineCatchUpPromise;
    };

    engine.onPriceTick = function (symbol, bid, ask, tickTimeMs = null, meta = null) {
        if (!bid || !ask || isNaN(bid) || isNaN(ask)) return;
        if (window.TVBarReplay && window.TVBarReplay._isCatchingUp) return;
        const acc = this.getAccountById();
        if (!acc) return;
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        if (isReplay && !this.canTradeReplay(acc.id).ok) return;
        if (isReplay) {
            const rpSym = cleanSym(window.TVBarReplay.symbol || '');
            const cSymIn = cleanSym(symbol || '');
            const isReplayTick = Boolean(meta?._fromReplay || (tickTimeMs != null && Number.isFinite(Number(tickTimeMs))));
            if (!isReplayTick && (!rpSym || !cSymIn || rpSym === cSymIn)) return;
        }

        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cSym = cleanSym(symbol);
        const lockKey = `${hot.scopeKey}::${cSym}`;
        if (!isReplay && this._catchingUpScopeSymKeys && this._catchingUpScopeSymKeys.has(lockKey)) return;

        const spec = this.getSymbolSpec(symbol, acc.id);
        let adjBid = Number(bid);
        let adjAsk = Number(ask);
        if (spec.spreadPips > 0) {
            const half = (spec.spreadPips * spec.pipUnit) / 2;
            const mid = (adjBid + adjAsk) / 2;
            adjBid = mid - half;
            adjAsk = mid + half;
        }
        if (!this._lastQuotesBySym) this._lastQuotesBySym = Object.create(null);
        this._lastQuotesBySym[cSym] = { bid: adjBid, ask: adjAsk, ts: Date.now() };
        const feedCtx = acc.brokerBindMode === 'strict_broker_server' ? this.getUnderlyingFeedContext(symbol) : null;
        const { ts, iso } = this._nowIso(tickTimeMs);

        // Outside Replay: if replay_dedicated still has active positions/orders started in Replay, keep them running live;
        // if both_isolated still has open Replay positions/orders in 'replay' scope, keep that replay sub-ledger running too!
        // Never allow live ticks to prematurely fill/close un-exited Replay positions during reload restore or while another tab is actively replaying!
        const hasActiveOnScope = (h) => Boolean((h?.positions?.length > 0) || (h?.orders?.length > 0));
        if (!isReplay && acc.replayPermission === 'replay_dedicated' && !hasActiveOnScope(hot)) return;
        if (!isReplay && this.hasPendingTabReplayRestore(cSym)) return;
        const ownedByOtherReplayTab = !isReplay && this._isReplayOwnedByOtherLiveTab(acc.id, cSym);
        if (ownedByOtherReplayTab && acc.replayPermission === 'replay_dedicated') return;

        const savedUnexitedPrimary = !isReplay && acc.replayPermission === 'replay_dedicated'
            && Number(hot.replayCursorSec || 0) > 0
            && (!hot.replaySymbol || cleanSym(hot.replaySymbol) === cSym);

        // Hold back live tick if this live position/order has an uncaught closed-session gap >= 60s so historical catch-up runs first!
        if (!isReplay && !savedUnexitedPrimary && !(ownedByOtherReplayTab && sc === 'replay') && hasActiveOnScope(hot)) {
            const hasSymItem = Boolean((hot.positions || []).some(p => cleanSym(p.symbol) === cSym) || (hot.orders || []).some(o => cleanSym(o.symbol) === cSym));
            const lastWm = Number((hot.liveLastEvalBySym && hot.liveLastEvalBySym[cSym]) || 0);
            if (hasSymItem && lastWm > 0 && (Date.now() - lastWm) >= 60000 && (!this._offlineCatchUpDoneKeys || !this._offlineCatchUpDoneKeys.has(lockKey))) {
                this.scheduleOfflineCatchUp(10);
                return;
            }
        }

        const res = (savedUnexitedPrimary || ownedByOtherReplayTab && sc === 'replay')
            ? { dirty: false, pnlDirty: false, fills: 0, closes: 0 }
            : this._evaluateScopeTick(acc, sc, hot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, { updateCursor: isReplay });
        if (!isReplay && !savedUnexitedPrimary && !(ownedByOtherReplayTab && sc === 'replay')) {
            if (!hot.liveLastEvalBySym) hot.liveLastEvalBySym = {};
            const prevWm = Number(hot.liveLastEvalBySym[cSym] || 0);
            const nowWm = Date.now();
            hot.liveLastEvalBySym[cSym] = nowWm;
            if (!res.dirty && !res.pnlDirty && hasActiveOnScope(hot) && (nowWm - prevWm) >= 15000) {
                this._scheduleTickPersist(hot.scopeKey);
            }
        }
        if (!isReplay && acc.replayPermission === 'both_isolated' && !ownedByOtherReplayTab) {
            const repHot = this._ensureScopeHot(acc.id, 'replay');
            const repSavedUnexited = Number(repHot.replayCursorSec || 0) > 0 && (!repHot.replaySymbol || cleanSym(repHot.replaySymbol) === cSym);
            if (hasActiveOnScope(repHot) && !repSavedUnexited) {
                const repRes = this._evaluateScopeTick(acc, 'replay', repHot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, { updateCursor: false });
                if (repRes.dirty) this._persistHot(repHot.scopeKey, 'live_replay_cont');
                else if (repRes.pnlDirty) this._scheduleTickPersist(repHot.scopeKey);
            }
        }

        if (res.dirty) {
            this._persistHot(hot.scopeKey, 'tick_exec');
        } else if (res.pnlDirty) {
            this._syncEngineActiveState();
            this._scheduleTickPersist(hot.scopeKey);
            try {
                const ui = window.TradeUIInstance;
                if (ui && window.TradingEngine && window.TradingEngine.getActiveBrokerKey(ui.currentSymbol) === 'paper') {
                    ui.positions = typeof this.getPositionsForChart === 'function' ? this.getPositionsForChart(ui.currentSymbol) : this.getPositions();
                    ui.orders = typeof this.getOrdersForChart === 'function' ? this.getOrdersForChart(ui.currentSymbol) : this.getOrders();
                    ui.schedulePriceUiUpdate();
                }
            } catch (_) {}
            try { window.TVBrokerPanel?.onPaperQuoteTick?.(); } catch (_) {}
        }
    };

    engine._scaleFyersCharges = function (brk, weight = 1) {
        if (!brk || typeof brk !== 'object') return null;
        const w = Number.isFinite(Number(weight)) ? Math.max(0, Number(weight)) : 1;
        if (Math.abs(w - 1) < 1e-9) return { ...brk };
        const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
        const scaled = {
            ...brk,
            turnover: r2(Number(brk.turnover || 0) * w),
            buyTurnover: r2(Number(brk.buyTurnover || 0) * w),
            sellTurnover: r2(Number(brk.sellTurnover || 0) * w),
            brokerage: r2(Number(brk.brokerage || 0) * w),
            transaction: r2(Number(brk.transaction || 0) * w),
            stt: r2(Number(brk.stt || 0) * w),
            stamp: r2(Number(brk.stamp || 0) * w),
            sebi: r2(Number(brk.sebi || 0) * w),
            ipft: r2(Number(brk.ipft || 0) * w)
        };
        const gstBase = scaled.brokerage + scaled.transaction + scaled.sebi + scaled.ipft;
        scaled.gst = r2(0.18 * gstBase);
        scaled.total = r2(scaled.brokerage + scaled.transaction + scaled.stt + scaled.stamp + scaled.sebi + scaled.ipft + scaled.gst);
        return scaled;
    };

    engine._buildPaperOrderLegs = function (fills = []) {
        const list = Array.isArray(fills) ? fills : [];
        if (window.TVPropAudit && typeof window.TVPropAudit.aggregateOrderLegs === 'function') {
            return window.TVPropAudit.aggregateOrderLegs(list);
        }
        return list.map(f => ({
            ...f,
            fills: [f],
            fillCount: 1,
            _estCharge: Number(f?._estCharge ?? f?.charges ?? 0),
            _orderChargeBrk: f?._orderChargeBrk || f?.chargesBreakdown || null
        }));
    };

    engine._computeFyersTradeCharges = function ({ symbol = '', rawSymbol = '', qty = 1, openPrice = 0, closePrice = 0, side = 'BUY', plan = 'standard', ts = Date.now(), isExit = false } = {}) {
        const symForCalc = String(rawSymbol || symbol || '').trim();
        const prefSym = symForCalc.includes(':') ? symForCalc : (window.TradingEngine?.getMarketType?.(symForCalc) === 'indian' ? `NSE:${symForCalc}` : symForCalc);
        const turnOpen = Math.max(0, Number(qty || 0) * Number(openPrice || 0));
        const turnClose = Math.max(0, Number(qty || 0) * Number(closePrice || 0));
        const isBuyEntry = String(side || 'BUY').toUpperCase() !== 'SELL';
        const buyTurnover = isExit ? (isBuyEntry ? turnOpen : turnClose) : (isBuyEntry ? turnOpen : 0);
        const sellTurnover = isExit ? (isBuyEntry ? turnClose : turnOpen) : (isBuyEntry ? 0 : turnOpen);
        const buyOrderCount = isExit ? 1 : (isBuyEntry ? 1 : 0);
        const sellOrderCount = isExit ? 1 : (isBuyEntry ? 0 : 1);
        const tradeDate = new Date(Number(ts || Date.now()) + 19800000).toISOString().slice(0, 10);
        if (window.FyersAPI && typeof window.FyersAPI.calculateBrokerage === 'function') {
            return window.FyersAPI.calculateBrokerage({
                symbol: prefSym,
                productType: 'INTRADAY',
                buyTurnover,
                sellTurnover,
                buyOrderCount,
                sellOrderCount,
                plan: plan === 'prime' ? 'prime' : 'standard',
                contractNote: true,
                tradeDate
            });
        }
        if (typeof window.TVLazyLoadFeature === 'function') {
            try { Promise.all([window.TVLazyLoadFeature('features/fyers_history_reconcile.js'), window.TVLazyLoadFeature('features/fyers_symbol_spec.js')]).then(() => window.TVLazyLoadFeature('features/fyers_account_stream.js')).catch(() => {}); } catch (_) {}
        }
        // Lightweight synchronous fallback matching Fyers official rates when FyersAccountStream hasn't mounted yet
        const symU = prefSym.toUpperCase();
        const bare = symU.includes(':') ? symU.split(':').pop() : symU;
        const exch = symU.startsWith('MCX:') ? 'MCX' : (symU.startsWith('BSE:') ? 'BSE' : 'NSE');
        const isOpt = /(CE|PE)$/.test(bare);
        const isFut = /FUT$/.test(bare);
        const r2 = (n) => Math.round(((Number(n) || 0) + 1e-12) * 100) / 100;
        const cap = plan === 'prime' ? 15 : 20;
        const pct = (isOpt || isFut) ? (isOpt ? 100 : 0.0003) : 0.0003;
        const bBrok = (buyTurnover > 0 && buyOrderCount > 0) ? Math.min(cap * buyOrderCount, buyTurnover * pct) : 0;
        const sBrok = (sellTurnover > 0 && sellOrderCount > 0) ? Math.min(cap * sellOrderCount, sellTurnover * pct) : 0;
        const brokerage = r2(bBrok + sBrok);
        const exchRate = exch === 'MCX' ? (isOpt ? 0.000918 : 0.000039) : (isOpt ? 0.0004403 : (isFut ? 0.0000223 : 0.0000307));
        const transaction = r2((buyTurnover + sellTurnover) * exchRate);
        const sttRate = isOpt ? (exch === 'MCX' ? 0.0005 : 0.0015) : (isFut ? (exch === 'MCX' ? 0.0001 : 0.0002) : 0.00025);
        const stt = Math.round(sellTurnover * sttRate);
        const stampRate = (isOpt || exch === 'MCX') ? (isOpt ? 0.00003 : 0.00002) : (isFut ? 0.00002 : 0.00003);
        const stamp = r2(buyTurnover * stampRate);
        const sebi = r2((buyTurnover + sellTurnover) * 0.000001);
        const ipft = 0;
        const gst = r2(0.18 * (brokerage + transaction + sebi + ipft));
        const total = r2(brokerage + transaction + stt + stamp + sebi + ipft + gst);
        return {
            profileKey: `${exch}_${isOpt ? 'OPT' : (isFut ? 'FUT' : 'EQ')}`,
            exchange: exch,
            plan: plan === 'prime' ? 'prime' : 'standard',
            turnover: r2(buyTurnover + sellTurnover),
            buyTurnover: r2(buyTurnover),
            sellTurnover: r2(sellTurnover),
            brokerage, transaction, stt, stamp, sebi, ipft, gst, total
        };
    };

    engine.normalizeExecutionMode = function (mode, fallback = 'hybrid') {
        const m = String(mode || '').trim().toLowerCase();
        if (m === 'fyers' || m === 'netting' || m === 'net') return 'fyers';
        if (m === 'mt5' || m === 'hedging' || m === 'hedge') return 'mt5';
        if (m === 'hybrid' || m === 'one_way' || m === 'oneway') return 'hybrid';
        return fallback;
    };

    engine.getExecutionMode = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        if (acc && acc.executionMode) return this.normalizeExecutionMode(acc.executionMode, 'hybrid');
        return 'hybrid';
    };

    engine.checkCanSwitchExecutionMode = function (targetMode, accountId = null) {
        const next = this.normalizeExecutionMode(targetMode, 'hybrid');
        const acc = this.getAccountById(accountId);
        if (!acc) return { ok: false, blocked: true, code: 'NO_ACCOUNT', mixedSymbols: [], error: 'Account not found' };
        if (next === 'mt5') return { ok: true, blocked: false, code: '', mixedSymbols: [], error: '' };

        if (next === 'hybrid') {
            const mixedSet = new Set();
            for (const sc of ['main', 'replay']) {
                const hot = this._ensureScopeHot(acc.id, sc);
                const sidesBySym = new Map();
                const addSide = (sym, side) => {
                    const c = cleanSym(sym || '');
                    if (!c) return;
                    let s = sidesBySym.get(c);
                    if (!s) { s = new Set(); sidesBySym.set(c, s); }
                    s.add(side);
                };
                for (const p of (hot.positions || [])) {
                    if (p && Number(p.lots || 0) > 1e-6) addSide(p.symbol, String(p.type || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY');
                }
                for (const o of (hot.orders || [])) {
                    if (o && !o.reduceOnly && Number(o.lots || 0) > 1e-6) addSide(o.symbol, String(o.type || '').toUpperCase().startsWith('SELL') ? 'SELL' : 'BUY');
                }
                for (const [symKey, s] of sidesBySym.entries()) {
                    if (s.has('BUY') && s.has('SELL')) mixedSet.add(symKey);
                }
            }
            const mixedSymbols = Array.from(mixedSet);
            if (mixedSymbols.length > 0) {
                return {
                    ok: false,
                    blocked: true,
                    code: 'HYBRID_MIXED_CLEANUP_REQUIRED',
                    mixedSymbols,
                    error: `Clean up mixed BUY & SELL positions/orders on ${mixedSymbols.join(', ')} before switching to Hybrid 1-Way Mode.`
                };
            }
            return { ok: true, blocked: false, code: '', mixedSymbols: [], error: '' };
        }

        // next === 'fyers' (Netting Mode)
        const mixedPosSet = new Set();
        const dynConflictSet = new Set();
        for (const sc of ['main', 'replay']) {
            const hot = this._ensureScopeHot(acc.id, sc);
            const posBySym = new Map();
            for (const p of (hot.positions || [])) {
                if (!p || !(Number(p.lots || 0) > 1e-6)) continue;
                const c = cleanSym(p.symbol || '');
                if (!c) continue;
                const gKey = acc.brokerBindMode === 'strict_broker_server' ? `${c}|${p.feedBroker || ''}|${p.feedServer || ''}` : c;
                if (!posBySym.has(gKey)) posBySym.set(gKey, { sym: c, sides: new Set(), dynSigs: new Set() });
                const entry = posBySym.get(gKey);
                entry.sides.add(String(p.type || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY');
                const dr = hot.dynRules && hot.dynRules[String(p.ticket)];
                if (dr && (Number(dr.trigger_price) > 0 || Number(dr.hard_sl) > 0)) {
                    entry.dynSigs.add(`${Number(dr.trigger_price || 0)}:${Number(dr.hard_sl || 0)}:${String(dr.timeframe || '')}:${String(dr.exit_mode || '')}:${String(dr.exit_preset || '')}:${Number(dr.exit_price || 0)}:${Boolean(dr.wick_trail)}:${Boolean(dr.hide_sl)}`);
                }
            }
            for (const mt of Object.values(hot.mergedTargets || {})) {
                if (!mt || mt.role !== 'sl' || !mt.dynSl) continue;
                const dr = mt.dynSl;
                if (!(Number(dr.trigger_price) > 0 || Number(dr.hard_sl) > 0)) continue;
                const c = cleanSym(mt.symbol || '');
                if (!c) continue;
                const sig = `${Number(dr.trigger_price || 0)}:${Number(dr.hard_sl || 0)}:${String(dr.timeframe || '')}:${String(dr.exit_mode || '')}:${String(dr.exit_preset || '')}:${Number(dr.exit_price || 0)}:${Boolean(dr.wick_trail)}:${Boolean(dr.hide_sl)}`;
                for (const entry of posBySym.values()) {
                    if (entry.sym === c) entry.dynSigs.add(sig);
                }
            }
            for (const { sym, sides, dynSigs } of posBySym.values()) {
                if (sides.has('BUY') && sides.has('SELL')) mixedPosSet.add(sym);
                if (dynSigs.size > 1) dynConflictSet.add(sym);
            }
        }
        const mixedPosSyms = Array.from(mixedPosSet);
        if (mixedPosSyms.length > 0) {
            return {
                ok: false,
                blocked: true,
                code: 'NETTING_MIXED_CLEANUP_REQUIRED',
                mixedSymbols: mixedPosSyms,
                error: `Close or square off opposite BUY & SELL positions on ${mixedPosSyms.join(', ')} before switching to Netting Mode.`
            };
        }
        const dynConflictSyms = Array.from(dynConflictSet);
        if (dynConflictSyms.length > 0) {
            return {
                ok: false,
                blocked: true,
                code: 'NETTING_DYN_SL_CONFLICT',
                mixedSymbols: dynConflictSyms,
                error: `Clear or align differing Dynamic SL rules on ${dynConflictSyms.join(', ')} before merging into Netting Mode.`
            };
        }
        return { ok: true, blocked: false, code: '', mixedSymbols: [], error: '' };
    };

    engine.checkCanSwitchToHybrid = function (accountId = null) {
        return this.checkCanSwitchExecutionMode('hybrid', accountId);
    };

    engine.resolveDynSlConflictsForNetting = function (symbols = [], action = 'discard', chosenRule = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { ok: false };
        const symSet = new Set((symbols || []).map(s => cleanSym(s)).filter(Boolean));
        for (const sc of ['main', 'replay']) {
            const hot = this._ensureScopeHot(acc.id, sc);
            for (const sym of symSet) {
                const symPos = (hot.positions || []).filter(p => p && cleanSym(p.symbol) === sym && Number(p.lots || 0) > 1e-6);
                let refRule = chosenRule ? { ...chosenRule } : null;
                if (!refRule && action !== 'discard') {
                    for (const mt of Object.values(hot.mergedTargets || {})) {
                        if (mt && mt.role === 'sl' && cleanSym(mt.symbol) === sym && mt.dynSl) { refRule = { ...mt.dynSl }; break; }
                    }
                    if (!refRule) {
                        for (const p of symPos) {
                            const dr = hot.dynRules && hot.dynRules[String(p.ticket)];
                            if (dr) { refRule = { ...dr }; break; }
                        }
                    }
                }
                for (const mt of Object.values(hot.mergedTargets || {})) {
                    if (!mt || mt.role !== 'sl' || cleanSym(mt.symbol) !== sym) continue;
                    mt.dynSl = (action === 'discard' || !refRule) ? null : { ...refRule };
                }
                for (const p of symPos) {
                    if (action === 'discard' || !refRule) {
                        if (hot.dynRules) delete hot.dynRules[String(p.ticket)];
                    } else if (hot.dynRules && hot.dynRules[String(p.ticket)]) {
                        hot.dynRules[String(p.ticket)] = { ...hot.dynRules[String(p.ticket)], ...refRule, ticket: p.ticket, symbol: sym };
                    }
                }
            }
            this._persistHot(hot.scopeKey, 'dyn_conflict_resolve');
        }
        return { ok: true };
    };

    engine.setExecutionMode = async function (mode, accountId = null, opts = {}) {
        const next = this.normalizeExecutionMode(mode, 'hybrid');
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        if (next !== acc.executionMode) {
            let chk = this.checkCanSwitchExecutionMode(next, acc.id);
            if (!chk.ok && chk.code === 'NETTING_DYN_SL_CONFLICT' && opts && opts.dynConflictAction) {
                this.resolveDynSlConflictsForNetting(chk.mixedSymbols, opts.dynConflictAction, opts.chosenDynRule || null, acc.id);
                chk = this.checkCanSwitchExecutionMode(next, acc.id);
            }
            if (!chk.ok) return { success: false, blocked: true, code: chk.code, mixedSymbols: chk.mixedSymbols, dynConflicts: chk.dynConflicts || [], error: chk.error };
        }
        return this.updateAccount(acc.id, { executionMode: next });
    };

    engine.getDirectionalLock = function (symbol, accountId = null, feedCtx = null) {
        const acc = this.getAccountById(accountId);
        if (!acc || this.getExecutionMode(acc.id) !== 'hybrid') {
            return { lockedSide: null, activeSide: null, openCount: 0, pendingCount: 0, reason: '' };
        }
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cSym = cleanSym(symbol || '');
        const strictFeed = feedCtx || (acc.brokerBindMode === 'strict_broker_server' ? this.getUnderlyingFeedContext(symbol) : null);
        const matchSymFeed = (item) => item && cleanSym(item.symbol) === cSym && (!strictFeed || this._itemMatchesChartFeed(acc, item, strictFeed));
        const openPos = (hot.positions || []).filter(p => matchSymFeed(p) && Number(p.lots || 0) > 1e-6);
        const openPend = (hot.orders || []).filter(o => matchSymFeed(o) && !o.reduceOnly && Number(o.lots || 0) > 1e-6);
        let hasBuy = false, hasSell = false;
        for (const p of openPos) {
            if (String(p.type || '').toUpperCase() === 'SELL') hasSell = true;
            else hasBuy = true;
        }
        for (const o of openPend) {
            if (String(o.type || '').toUpperCase().startsWith('SELL')) hasSell = true;
            else hasBuy = true;
        }
        if (hasBuy && hasSell) {
            return {
                lockedSide: 'BOTH',
                activeSide: 'MIXED',
                openCount: openPos.length,
                pendingCount: openPend.length,
                reason: `Hybrid 1-Way Mode: Clean up mixed BUY & SELL exposure on ${cSym} to 0 before placing new orders.`
            };
        }
        const activeSide = hasBuy ? 'BUY' : (hasSell ? 'SELL' : null);
        if (!activeSide) return { lockedSide: null, activeSide: null, openCount: 0, pendingCount: 0, reason: '' };
        const lockedSide = activeSide === 'BUY' ? 'SELL' : 'BUY';
        return {
            lockedSide,
            activeSide,
            openCount: openPos.length,
            pendingCount: openPend.length,
            reason: `Hybrid 1-Way Mode: ${lockedSide} blocked while ${activeSide} ${openPos.length ? 'position' : 'pending order'} is open on ${cSym}. Close all to 0 first.`
        };
    };

    engine._splitOpenPositionTicket = function (hot, pos, keepLots, splitLots) {
        const curLots = Number(pos.lots || 0);
        const take = Math.round(Number(splitLots || 0) * 1e6) / 1e6;
        const remain = Math.round((curLots - take) * 1e6) / 1e6;
        if (!(take > 1e-6 && remain > 1e-6)) return null;
        const spec = this.getSymbolSpec(pos.symbol, hot.accountId);
        const feeMode = String(pos.feeMode || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        const ratio = take / curLots;
        const origCharges = pos.entryCharges ? { ...pos.entryCharges } : null;
        const splitCharges = (usesFyersFees && origCharges) ? this._scaleFyersCharges(origCharges, ratio) : null;
        const splitComm = usesFyersFees
            ? (splitCharges ? -Number(splitCharges.total || 0) : Math.round(Number(pos.commission || 0) * ratio * 100) / 100)
            : Math.round(Number(pos.commission || 0) * ratio * 100) / 100;
        const newTicket = (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
        const childPos = {
            ...pos,
            ticket: newTicket,
            lots: take,
            entryCharges: splitCharges,
            commission: splitComm,
            margin: this._computeMargin(pos.symbol, take, pos.open_price, spec)
        };
        const childPnl = this._computePositionPnL(childPos, Number(pos.current_price || pos.open_price), spec);
        childPos.profit = childPnl.profit;
        childPos.pips = childPnl.pips;
        pos.lots = remain;
        if (origCharges) pos.entryCharges = this._scaleFyersCharges(origCharges, 1 - ratio);
        pos.commission = Math.round((Number(pos.commission || 0) - splitComm) * 100) / 100;
        pos.margin = this._computeMargin(pos.symbol, remain, pos.open_price, spec);
        const remPnl = this._computePositionPnL(pos, Number(pos.current_price || pos.open_price), spec);
        pos.profit = remPnl.profit;
        pos.pips = remPnl.pips;
        if (hot.stealthTargets && hot.stealthTargets[String(pos.ticket)]) {
            hot.stealthTargets[String(newTicket)] = { ...hot.stealthTargets[String(pos.ticket)], ticket: newTicket };
        }
        if (hot.dynRules && hot.dynRules[String(pos.ticket)]) {
            hot.dynRules[String(newTicket)] = { ...hot.dynRules[String(pos.ticket)], ticket: newTicket };
        }
        if (hot.entryTimeframes && hot.entryTimeframes[String(pos.ticket)]) {
            hot.entryTimeframes[String(newTicket)] = hot.entryTimeframes[String(pos.ticket)];
        }
        const idx = (hot.positions || []).indexOf(pos);
        if (idx >= 0) hot.positions.splice(idx + 1, 0, childPos);
        else (hot.positions = hot.positions || []).push(childPos);
        return childPos;
    };

    engine._unwrapAllMergedTargetsToTickets = function (hot) {
        if (!hot || !hot.mergedTargets || typeof hot.mergedTargets !== 'object') return false;
        const entries = Object.entries(hot.mergedTargets);
        if (entries.length === 0) return false;
        const now = Date.now();
        const assignRoleToPos = (pos, mt) => {
            if (!pos || !mt) return;
            const px = Number(mt.price || 0);
            if (px > 0) {
                if (mt.role === 'sl') {
                    if (mt.hideTarget) {
                        hot.stealthTargets = hot.stealthTargets || {};
                        const curSt = hot.stealthTargets[String(pos.ticket)] || { ticket: pos.ticket, account_id: pos.account_id, symbol: pos.symbol, sl: 0, tp: 0, hide_sl: false, hide_tp: false };
                        curSt.sl = px;
                        curSt.hide_sl = true;
                        curSt.updated_at = now;
                        hot.stealthTargets[String(pos.ticket)] = curSt;
                        pos.sl = 0;
                    } else {
                        pos.sl = px;
                    }
                } else if (mt.hideTarget) {
                    hot.stealthTargets = hot.stealthTargets || {};
                    const curSt = hot.stealthTargets[String(pos.ticket)] || { ticket: pos.ticket, account_id: pos.account_id, symbol: pos.symbol, sl: 0, tp: 0, hide_sl: false, hide_tp: false };
                    curSt.tp = px;
                    curSt.hide_tp = true;
                    curSt.updated_at = now;
                    hot.stealthTargets[String(pos.ticket)] = curSt;
                    pos.tp = 0;
                } else {
                    pos.tp = px;
                }
            }
            if (mt.role === 'sl' && mt.dynSl && (Number(mt.dynSl.trigger_price) > 0 || Number(mt.dynSl.hard_sl) > 0)) {
                hot.dynRules = hot.dynRules || {};
                hot.dynRules[String(pos.ticket)] = { ...mt.dynSl, ticket: Number(pos.ticket), account_id: pos.account_id, symbol: pos.symbol };
            }
            pos.update_ts = now;
        };

        // Allocate each symbol+role pool cleanly via pinned + FIFO, auto-splitting positions mid-lot when boundaries divide a single entry (Q4)!
        const bySymRole = new Map();
        for (const [mtId, mt] of entries) {
            if (!mt || !(Number(mt.price) > 0)) { delete hot.mergedTargets[mtId]; continue; }
            const cSym = cleanSym(mt.symbol || '');
            const rKey = mt.role === 'sl' ? 'sl' : 'tp';
            const k = `${cSym}::${rKey}`;
            if (!bySymRole.has(k)) bySymRole.set(k, []);
            bySymRole.get(k).push(mt);
            delete hot.mergedTargets[mtId];
        }

        for (const [k, mtList] of bySymRole.entries()) {
            const [cSym, role] = k.split('::');
            const isTp = role === 'tp';
            mtList.sort((a, b) => {
                const sA = String(a.side || 'BUY').toUpperCase();
                if (isTp) return sA === 'BUY' ? (Number(a.price) - Number(b.price)) : (Number(b.price) - Number(a.price));
                return sA === 'BUY' ? (Number(b.price) - Number(a.price)) : (Number(a.price) - Number(b.price));
            });
            const assignedTickets = new Set();
            for (const mt of mtList) {
                const openFifo = (hot.positions || [])
                    .filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6 && !assignedTickets.has(Number(p.ticket)))
                    .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
                if (!openFifo.length) continue;
                const targetLots = (mt.isPoolExit && Number(mt.lots) > 1e-6)
                    ? Number(mt.lots)
                    : (Array.isArray(mt.tickets) && mt.tickets.length > 0
                        ? openFifo.filter(p => mt.tickets.map(Number).includes(Number(p.ticket))).reduce((s, p) => s + Number(p.lots || 0), 0)
                        : Number(mt.lots || 0));
                const pinnedList = Array.isArray(mt.pinnedTickets) && mt.pinnedTickets.length > 0
                    ? mt.pinnedTickets
                    : (!mt.isPoolExit && Array.isArray(mt.tickets) ? mt.tickets : []);
                const { allocs } = this._resolvePoolMatchAllocations(openFifo, targetLots, pinnedList, mt.ticketLots);
                for (const { pos, takeLots } of allocs) {
                    if (takeLots < Number(pos.lots || 0) - 1e-6) {
                        const remLots = _roundPoolLots(Number(pos.lots || 0) - takeLots);
                        const tailChild = this._splitOpenPositionTicket(hot, pos, takeLots, remLots);
                        if (tailChild) {
                            assignRoleToPos(pos, mt);
                            assignedTickets.add(Number(pos.ticket));
                        }
                    } else {
                        assignRoleToPos(pos, mt);
                        assignedTickets.add(Number(pos.ticket));
                    }
                }
            }
        }
        return true;
    };

    engine._unpackNettedPositionsToMode = function (accountId = null, targetMode = 'hybrid') {
        const modeOut = this.normalizeExecutionMode(targetMode, 'hybrid') === 'mt5' ? 'mt5' : 'hybrid';
        const acc = this.getAccountById(accountId);
        if (!acc) return { unpackedCount: 0, createdTickets: [] };
        const { ts, iso } = this._nowIso();
        const feeMode = String(acc.feeMode || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        let unpackedCount = 0;
        const createdTickets = [];

        for (const sc of ['main', 'replay']) {
            const hot = this._ensureScopeHot(acc.id, sc);
            if (!hot || !Array.isArray(hot.positions)) continue;
            let scopeChanged = false;
            if (modeOut === 'mt5' && this._unwrapAllMergedTargetsToTickets(hot)) {
                scopeChanged = true;
            }
            if (hot.positions.length === 0) {
                if (scopeChanged) this._persistHot(hot.scopeKey, 'unwrap_mt5');
                continue;
            }
            const usedTickets = new Set(hot.positions.map(p => Number(p && p.ticket)).filter(Boolean));
            const nextPositions = [];

            for (const pos of hot.positions) {
                if (!pos || Number(pos.lots || 0) <= 1e-6) continue;
                const posMode = String(pos.executionMode || '').toLowerCase();
                if (posMode !== 'fyers') {
                    if (posMode !== modeOut) {
                        pos.executionMode = modeOut;
                        scopeChanged = true;
                    }
                    nextPositions.push(pos);
                    continue;
                }

                scopeChanged = true;
                const sym = cleanSym(pos.symbol);
                const spec = this.getSymbolSpec(sym, acc.id);
                const contractSize = Number(pos.contractSize || spec.contractSize || 1);
                const origTicket = Number(pos.ticket);
                const fills = Array.isArray(pos.entryFills) ? pos.entryFills : [];
                const fifo = [];
                for (const f of fills) {
                    if (!f) continue;
                    const fLots = Number(f.lots || 0);
                    if (!(fLots > 1e-6)) continue;
                    const fType = String(f.type || (f.side === -1 ? 'SELL' : 'BUY')).toUpperCase();
                    if (fType === pos.type) {
                        fifo.push({
                            lots: fLots,
                            origLots: fLots,
                            price: Number(f.tradePrice || f.price || pos.open_price),
                            ts: Number(f.ts || f.time || pos.open_ts || ts),
                            iso: f.orderDateTime || pos.open_time || iso,
                            fillTicket: Number(f.orderNumber || f.tradeNumber || 0),
                            charges: Number(f.charges || f._estCharge || 0),
                            chargesBreakdown: f.chargesBreakdown || f._orderChargeBrk || null
                        });
                    } else {
                        let remConsume = fLots;
                        while (remConsume > 1e-6 && fifo.length > 0) {
                            const head = fifo[0];
                            if (head.lots <= remConsume + 1e-6) {
                                remConsume = Math.round((remConsume - head.lots) * 1e6) / 1e6;
                                fifo.shift();
                            } else {
                                head.lots = Math.round((head.lots - remConsume) * 1e6) / 1e6;
                                remConsume = 0;
                            }
                        }
                    }
                }
                const fifoSum = fifo.reduce((s, q) => s + Number(q.lots || 0), 0);
                const legs = (fifo.length > 0 && Math.abs(fifoSum - Number(pos.lots || 0)) <= 1e-3)
                    ? fifo
                    : [{
                        lots: Number(pos.lots || 0),
                        origLots: Number(pos.lots || 0),
                        price: Number(pos.open_price || 0),
                        ts: Number(pos.open_ts || ts),
                        iso: pos.open_time || iso,
                        fillTicket: origTicket,
                        charges: Number(pos.entryCharges?.total || Math.abs(Math.min(0, Number(pos.commission || 0))) || 0),
                        chargesBreakdown: pos.entryCharges || null
                    }];

                const origSt = (hot.stealthTargets && hot.stealthTargets[String(origTicket)]) ? { ...hot.stealthTargets[String(origTicket)] } : null;
                const origDyn = (hot.dynRules && hot.dynRules[String(origTicket)]) ? { ...hot.dynRules[String(origTicket)] } : null;
                const tpHidden = Boolean(origSt && origSt.hide_tp && Number(origSt.tp) > 0);
                const slHidden = Boolean(origSt && origSt.hide_sl && Number(origSt.sl) > 0);
                const effTp = tpHidden ? Number(origSt.tp) : Number(pos.tp || 0);
                const effSl = slHidden ? Number(origSt.sl) : Number(pos.sl || 0);
                const childTickets = [];
                let totalChildLots = 0;

                for (let i = 0; i < legs.length; i++) {
                    const leg = legs[i];
                    const legLots = Math.round(Number(leg.lots || 0) * 1e6) / 1e6;
                    if (!(legLots > 1e-6)) continue;
                    let cTicket = origTicket;
                    if (i > 0 || usedTickets.has(cTicket) && i > 0) {
                        const cand = Number(leg.fillTicket || 0);
                        if (cand > 0 && Number.isFinite(cand) && !usedTickets.has(cand)) {
                            cTicket = cand;
                        } else {
                            cTicket = (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
                        }
                    }
                    usedTickets.add(cTicket);
                    childTickets.push(cTicket);
                    totalChildLots = Math.round((totalChildLots + legLots) * 1e6) / 1e6;

                    const w = leg.origLots > 0 ? Math.min(1, legLots / leg.origLots) : 1;
                    const legBrk = (usesFyersFees && leg.chargesBreakdown)
                        ? (w < 0.999999 ? this._scaleFyersCharges(leg.chargesBreakdown, w) : { ...leg.chargesBreakdown })
                        : null;
                    const legFee = legBrk
                        ? Number(legBrk.total || 0)
                        : Math.round(Number(leg.charges || 0) * w * 100) / 100;
                    const legComm = usesFyersFees
                        ? (legFee > 0 ? -legFee : 0)
                        : Math.round(legLots * Number(spec.commissionPerLot || 0) * 100) / 100;
                    const curPx = Number(pos.current_price || leg.price);
                    const childPnl = this._computePositionPnL({
                        symbol: sym,
                        rawSymbol: pos.rawSymbol || sym,
                        type: pos.type,
                        lots: legLots,
                        contractSize,
                        open_price: leg.price
                    }, curPx, spec);

                    const isHybridOut = modeOut === 'hybrid';
                    const childPos = {
                        ticket: cTicket,
                        account_id: acc.id,
                        scope: sc,
                        executionMode: modeOut,
                        productType: pos.productType || 'INTRADAY',
                        symbol: sym,
                        rawSymbol: pos.rawSymbol || sym,
                        type: pos.type,
                        lots: legLots,
                        contractSize,
                        open_price: leg.price,
                        current_price: curPx,
                        sl: isHybridOut ? 0 : (slHidden ? 0 : effSl),
                        tp: isHybridOut ? 0 : (tpHidden ? 0 : effTp),
                        profit: childPnl.profit,
                        pips: childPnl.pips,
                        commission: legComm,
                        entryCharges: legBrk,
                        feeMode,
                        margin: this._computeMargin(sym, legLots, leg.price, spec),
                        feedBroker: pos.feedBroker,
                        feedServer: pos.feedServer,
                        entryTimeframe: pos.entryTimeframe || null,
                        open_ts: leg.ts,
                        update_ts: ts,
                        open_time: leg.iso,
                        ownerTabId: pos.ownerTabId || null,
                        comment: pos.comment || (modeOut === 'mt5' ? 'Hedged Unpacked Order' : 'Hybrid Unpacked Order')
                    };
                    if (!isHybridOut && origSt && (tpHidden || slHidden)) {
                        hot.stealthTargets = hot.stealthTargets || {};
                        hot.stealthTargets[String(cTicket)] = {
                            ...origSt,
                            ticket: cTicket,
                            updated_at: ts
                        };
                    }
                    if (!isHybridOut && origDyn) {
                        hot.dynRules = hot.dynRules || {};
                        hot.dynRules[String(cTicket)] = {
                            ...origDyn,
                            ticket: cTicket
                        };
                    }
                    nextPositions.push(childPos);
                    createdTickets.push(cTicket);
                    unpackedCount++;
                }

                if (modeOut === 'hybrid' && childTickets.length >= 1) {
                    hot.mergedTargets = hot.mergedTargets || {};
                    if (hot.stealthTargets) delete hot.stealthTargets[String(origTicket)];
                    if (hot.dynRules) delete hot.dynRules[String(origTicket)];
                    if (effTp > 0) {
                        const mtTpId = `POOL_TP_UNPACK_${origTicket}_${ts}`;
                        hot.mergedTargets[mtTpId] = {
                            id: mtTpId,
                            account_id: acc.id,
                            scope: sc,
                            symbol: sym,
                            role: 'tp',
                            side: pos.type,
                            price: effTp,
                            tickets: childTickets.slice(),
                            lots: totalChildLots,
                            isPoolExit: true,
                            pinnedTickets: [],
                            dynSl: null,
                            avgSuggestedPrice: effTp,
                            hideTarget: tpHidden,
                            created_at: ts,
                            updated_at: ts
                        };
                    }
                    const hasSplitSlOrds = Array.isArray(hot.orders) && hot.orders.some(o =>
                        o && o.reduceOnly && cleanSym(o.symbol) === sym && o.netExitRole === 'sl' && Number(o.lots || 0) > 1e-6 && Number(o.price || 0) > 0
                    );
                    const dynFallbackSl = (!hasSplitSlOrds && origDyn) ? Number(origDyn.hard_sl || origDyn.trigger_price || 0) : 0;
                    const poolSlPx = effSl > 0 ? effSl : dynFallbackSl;
                    if (poolSlPx > 0) {
                        const mtSlId = `POOL_SL_UNPACK_${origTicket}_${ts}`;
                        hot.mergedTargets[mtSlId] = {
                            id: mtSlId,
                            account_id: acc.id,
                            scope: sc,
                            symbol: sym,
                            role: 'sl',
                            side: pos.type,
                            price: poolSlPx,
                            tickets: childTickets.slice(),
                            lots: totalChildLots,
                            isPoolExit: true,
                            pinnedTickets: [],
                            dynSl: origDyn ? { ...origDyn, ticket: null, hard_sl: poolSlPx } : null,
                            avgSuggestedPrice: poolSlPx,
                            hideTarget: slHidden,
                            created_at: ts,
                            updated_at: ts
                        };
                    } else if (origDyn) {
                        hot._pendingUnpackDynBySym = hot._pendingUnpackDynBySym || {};
                        hot._pendingUnpackDynBySym[sym] = { ...origDyn, ticket: null };
                    }
                }
                if (Array.isArray(hot.orders) && hot.orders.length > 0 && childTickets.length > 1) {
                    for (const o of hot.orders) {
                        if (o && o.reduceOnly && cleanSym(o.symbol) === sym && Number(o.netParentTicket) === origTicket) {
                            o._netUnpackedScope = 'symbol';
                        }
                    }
                }
            }

            if (scopeChanged) {
                hot.positions = nextPositions;
            }
            if (modeOut === 'hybrid') {
                hot.mergedTargets = hot.mergedTargets || {};
                const openLotsBySym = new Map();
                const sideBySym = new Map();
                for (const p of (hot.positions || [])) {
                    if (!p || !(Number(p.lots || 0) > 1e-6)) continue;
                    const symK = cleanSym(p.symbol);
                    openLotsBySym.set(symK, _roundPoolLots((openLotsBySym.get(symK) || 0) + Number(p.lots || 0)));
                    if (!sideBySym.has(symK)) sideBySym.set(symK, String(p.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY');
                }
                // Upgrade any legacy non-pool MT_*_UNPACK entries to Exit Pools
                for (const mt of Object.values(hot.mergedTargets)) {
                    if (!mt || mt.isPoolExit) continue;
                    if (String(mt.id || '').startsWith('MT_TP_UNPACK_') || String(mt.id || '').startsWith('MT_SL_UNPACK_')) {
                        mt.isPoolExit = true;
                        mt.pinnedTickets = Array.isArray(mt.pinnedTickets) ? mt.pinnedTickets : [];
                        const mtSym = cleanSym(mt.symbol);
                        const mtRole = mt.role === 'sl' ? 'sl' : 'tp';
                        for (const t of (mt.tickets || [])) {
                            const tpPos = (hot.positions || []).find(p => Number(p.ticket) === Number(t) && cleanSym(p.symbol) === mtSym);
                            if (tpPos) {
                                if (mtRole === 'sl') tpPos.sl = 0;
                                else tpPos.tp = 0;
                            }
                            if (hot.stealthTargets && hot.stealthTargets[String(t)]) {
                                const st = hot.stealthTargets[String(t)];
                                if (mtRole === 'sl') { st.sl = 0; st.hide_sl = false; }
                                else { st.tp = 0; st.hide_tp = false; }
                                if (!st.hide_sl && !st.hide_tp) delete hot.stealthTargets[String(t)];
                            }
                            if (mtRole === 'sl' && hot.dynRules && hot.dynRules[String(t)]) {
                                if (!mt.dynSl) mt.dynSl = { ...hot.dynRules[String(t)], ticket: null };
                                delete hot.dynRules[String(t)];
                            }
                        }
                        scopeChanged = true;
                    }
                }
                // Convert Net reduceOnly split exit orders (netExitRole === 'tp'|'sl') into Exit Pools
                if (Array.isArray(hot.orders) && hot.orders.length > 0) {
                    const keepOrders = [];
                    const pendingDyn = hot._pendingUnpackDynBySym || null;
                    for (const o of hot.orders) {
                        const role = (o && o.reduceOnly && (o.netExitRole === 'tp' || o.netExitRole === 'sl')) ? o.netExitRole : null;
                        const oSym = role ? cleanSym(o.symbol) : '';
                        const openLots = role ? Number(openLotsBySym.get(oSym) || 0) : 0;
                        const oPx = role ? Number(o.price || 0) : 0;
                        const oLots = role ? Number(o.lots || 0) : 0;
                        if (role && openLots > 1e-6 && oPx > 0 && oLots > 1e-6) {
                            let usedPoolLots = 0;
                            for (const m of Object.values(hot.mergedTargets)) {
                                if (m && m.isPoolExit && cleanSym(m.symbol) === oSym && (m.role === 'sl' ? 'sl' : 'tp') === role) {
                                    usedPoolLots = _roundPoolLots(usedPoolLots + Number(m.lots || 0));
                                }
                            }
                            const freeLots = Math.max(0, _roundPoolLots(openLots - usedPoolLots));
                            const allocLots = Math.min(oLots, freeLots);
                            if (allocLots > 1e-6) {
                                const oSt = hot.stealthTargets ? hot.stealthTargets[String(o.ticket)] : null;
                                const oDyn = role === 'sl' && hot.dynRules ? hot.dynRules[String(o.ticket)] : null;
                                const attachedDyn = oDyn
                                    ? { ...oDyn, ticket: null, hard_sl: oPx }
                                    : (role === 'sl' && pendingDyn && pendingDyn[oSym] ? { ...pendingDyn[oSym], ticket: null, hard_sl: oPx } : null);
                                if (role === 'sl' && pendingDyn && pendingDyn[oSym] && attachedDyn) delete pendingDyn[oSym];
                                const isHidden = role === 'tp'
                                    ? Boolean(o.hide_tp || (oSt && oSt.hide_tp))
                                    : Boolean(o.hide_sl || (oSt && oSt.hide_sl));
                                const poolId = `POOL_${role.toUpperCase()}_SPLIT_${o.ticket}_${ts}`;
                                hot.mergedTargets[poolId] = {
                                    id: poolId,
                                    account_id: acc.id,
                                    scope: sc,
                                    symbol: oSym,
                                    role,
                                    side: sideBySym.get(oSym) || (String(o.type || '').toUpperCase().startsWith('SELL') ? 'BUY' : 'SELL'),
                                    price: oPx,
                                    lots: allocLots,
                                    isPoolExit: true,
                                    pinnedTickets: [],
                                    tickets: [],
                                    dynSl: attachedDyn,
                                    avgSuggestedPrice: oPx,
                                    hideTarget: isHidden,
                                    created_at: ts,
                                    updated_at: ts
                                };
                            }
                            if (hot.stealthTargets) delete hot.stealthTargets[String(o.ticket)];
                            if (hot.dynRules) delete hot.dynRules[String(o.ticket)];
                            scopeChanged = true;
                            continue;
                        }
                        keepOrders.push(o);
                    }
                    if (keepOrders.length !== hot.orders.length) hot.orders = keepOrders;
                }
                delete hot._pendingUnpackDynBySym;
                // Convert any per-ticket position targets (e.g. from Hedge / MT5 mode) into Hybrid Exit Pools
                const symBuckets = new Map();
                for (const p of (hot.positions || [])) {
                    if (!p || !(Number(p.lots || 0) > 1e-6)) continue;
                    const pSym = cleanSym(p.symbol);
                    if (!symBuckets.has(pSym)) symBuckets.set(pSym, []);
                    symBuckets.get(pSym).push(p);
                }
                let hedgePoolSeq = 0;
                for (const [hSym, symPosList] of symBuckets.entries()) {
                    const totalOpenLots = Number(openLotsBySym.get(hSym) || 0);
                    if (!(totalOpenLots > 1e-6)) continue;
                    const symSide = sideBySym.get(hSym) || 'BUY';
                    for (const role of ['tp', 'sl']) {
                        let usedPoolLots = 0;
                        for (const m of Object.values(hot.mergedTargets)) {
                            if (m && m.isPoolExit && cleanSym(m.symbol) === hSym && (m.role === 'sl' ? 'sl' : 'tp') === role) {
                                usedPoolLots = _roundPoolLots(usedPoolLots + Number(m.lots || 0));
                            }
                        }
                        let freeLots = Math.max(0, _roundPoolLots(totalOpenLots - usedPoolLots));
                        const groups = new Map();
                        for (const p of symPosList) {
                            const tStr = String(p.ticket);
                            const st = hot.stealthTargets ? hot.stealthTargets[tStr] : null;
                            const dr = role === 'sl' && hot.dynRules ? hot.dynRules[tStr] : null;
                            const isHidden = Boolean(st && (role === 'sl' ? (st.hide_sl && Number(st.sl) > 0) : (st.hide_tp && Number(st.tp) > 0)));
                            const rawPx = role === 'sl'
                                ? (isHidden ? Number(st.sl) : Number(p.sl || (dr && (dr.hard_sl || dr.trigger_price)) || 0))
                                : (isHidden ? Number(st.tp) : Number(p.tp || 0));
                            const px = Number(rawPx || 0);
                            if (!(px > 0) && !(role === 'sl' && dr && (Number(dr.trigger_price) > 0 || Number(dr.hard_sl) > 0))) continue;
                            const effPx = px > 0 ? px : Number(dr.hard_sl || dr.trigger_price || 0);
                            if (!(effPx > 0)) continue;
                            const dynSig = dr ? `${Number(dr.trigger_price || 0)}:${String(dr.timeframe || '')}:${Number(dr.hard_sl || 0)}:${String(dr.exit_mode || '')}` : '';
                            const bKey = `${effPx}:${isHidden ? 1 : 0}:${dynSig}`;
                            if (!groups.has(bKey)) {
                                groups.set(bKey, {
                                    price: effPx,
                                    hideTarget: isHidden,
                                    dynSl: dr ? { ...dr, ticket: null, hard_sl: effPx } : null,
                                    lots: 0,
                                    tickets: []
                                });
                            }
                            const grp = groups.get(bKey);
                            grp.lots = _roundPoolLots(grp.lots + Number(p.lots || 0));
                            grp.tickets.push(Number(p.ticket));
                            if (role === 'sl') p.sl = 0;
                            else p.tp = 0;
                            p.update_ts = ts;
                            if (st) {
                                if (role === 'sl') { st.sl = 0; st.hide_sl = false; }
                                else { st.tp = 0; st.hide_tp = false; }
                                if (!st.hide_sl && !st.hide_tp) delete hot.stealthTargets[tStr];
                            }
                            if (role === 'sl' && hot.dynRules && hot.dynRules[tStr]) {
                                delete hot.dynRules[tStr];
                            }
                            scopeChanged = true;
                        }
                        if (groups.size === 0) continue;
                        // Remove any stale legacy non-pool mergedTargets on covered tickets
                        const coveredSet = new Set();
                        for (const g of groups.values()) {
                            for (const tNum of g.tickets) coveredSet.add(Number(tNum));
                        }
                        for (const [mId, m] of Object.entries(hot.mergedTargets)) {
                            if (m && !m.isPoolExit && cleanSym(m.symbol) === hSym && (m.role === 'sl' ? 'sl' : 'tp') === role) {
                                const mTix = Array.isArray(m.tickets) ? m.tickets.map(Number) : [];
                                if (mTix.some(t => coveredSet.has(t))) delete hot.mergedTargets[mId];
                            }
                        }
                        const bucketList = Array.from(groups.values());
                        const isUniformFull = bucketList.length === 1 && bucketList[0].lots >= totalOpenLots - 1e-6;
                        for (const grp of bucketList) {
                            const allocLots = Math.min(grp.lots, freeLots);
                            if (!(allocLots > 1e-6)) continue;
                            freeLots = Math.max(0, _roundPoolLots(freeLots - allocLots));
                            hedgePoolSeq++;
                            const poolId = `POOL_${role.toUpperCase()}_HEDGE_${ts}_${hedgePoolSeq}`;
                            hot.mergedTargets[poolId] = {
                                id: poolId,
                                account_id: acc.id,
                                scope: sc,
                                symbol: hSym,
                                role,
                                side: symSide,
                                price: grp.price,
                                lots: allocLots,
                                isPoolExit: true,
                                pinnedTickets: isUniformFull ? [] : grp.tickets.slice(),
                                tickets: grp.tickets.slice(),
                                dynSl: grp.dynSl,
                                avgSuggestedPrice: grp.price,
                                hideTarget: grp.hideTarget,
                                created_at: ts,
                                updated_at: ts
                            };
                            scopeChanged = true;
                        }
                    }
                }
                for (const mt of Object.values(hot.mergedTargets)) {
                    if (mt && mt.isPoolExit) this._syncPoolEntryCoverage(hot, mt);
                }
            }

            if (scopeChanged) {
                this._persistHot(hot.scopeKey, `unpack_${modeOut}`);
            }
        }
        return { unpackedCount, createdTickets };
    };

    engine._unpackNettedPositionsToHybrid = function (accountId = null) {
        return this._unpackNettedPositionsToMode(accountId, 'hybrid');
    };

    engine._packPositionsToNetting = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { packedCount: 0, netTickets: [] };
        const { ts, iso } = this._nowIso();
        const feeMode = String(acc.feeMode || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        let packedCount = 0;
        const netTickets = [];
        const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

        for (const sc of ['main', 'replay']) {
            const hot = this._ensureScopeHot(acc.id, sc);
            if (!hot || !Array.isArray(hot.positions) || hot.positions.length === 0) continue;

            const groups = new Map();
            for (const p of hot.positions) {
                if (!p || !(Number(p.lots || 0) > 1e-6)) continue;
                const sym = cleanSym(p.symbol || '');
                const gKey = acc.brokerBindMode === 'strict_broker_server' ? `${sym}|${p.feedBroker || ''}|${p.feedServer || ''}` : sym;
                if (!groups.has(gKey)) groups.set(gKey, []);
                groups.get(gKey).push(p);
            }

            const nextPositions = [];
            const packedSyncList = [];
            let scopeChanged = false;

            for (const grpRaw of groups.values()) {
                if (grpRaw.length === 1 && String(grpRaw[0].executionMode || '').toLowerCase() === 'fyers') {
                    nextPositions.push(grpRaw[0]);
                    continue;
                }
                scopeChanged = true;
                const grp = grpRaw.slice().sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0));
                const first = grp[0];
                const sym = cleanSym(first.symbol);
                const spec = this.getSymbolSpec(sym, acc.id);
                const feedCtx = this.getUnderlyingFeedContext(first.rawSymbol || sym);
                const contractSize = Number(first.contractSize || spec.contractSize || 1);
                const sideU = String(first.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
                const netTicket = Number(first.ticket);
                const ticketSet = new Set(grp.map(p => Number(p.ticket)));

                // Collect active mergedTargets covering any ticket in this group
                const groupMt = { tp: [], sl: [] };
                const mtToDelete = [];
                if (hot.mergedTargets) {
                    for (const [mtId, mt] of Object.entries(hot.mergedTargets)) {
                        if (!mt || !Array.isArray(mt.tickets)) continue;
                        if (mt.tickets.some(t => ticketSet.has(Number(t)))) {
                            const rKey = mt.role === 'sl' ? 'sl' : 'tp';
                            groupMt[rKey].push(mt);
                            mtToDelete.push(mtId);
                        }
                    }
                }
                const getMergedForTicket = (tNum, role) => {
                    for (const mt of groupMt[role]) {
                        if (mt.tickets.some(t => Number(t) === Number(tNum)) && Number(mt.price) > 0) return mt;
                    }
                    return null;
                };

                // Map existing reduceOnly split TP/SL lots already explicitly bound to specific tickets
                const boundSplitLots = { tp: new Map(), sl: new Map() };
                for (const o of (hot.orders || [])) {
                    if (!o || !o.reduceOnly || cleanSym(o.symbol) !== sym) continue;
                    const oSide = String(o.type || '').toUpperCase().startsWith('BUY') ? 'BUY' : 'SELL';
                    if (oSide === sideU) continue;
                    const role = o.netExitRole === 'sl' ? 'sl' : (o.netExitRole === 'tp' ? 'tp' : null);
                    if (role && !o._netUnpackedScope && o.netParentTicket && ticketSet.has(Number(o.netParentTicket))) {
                        const prevL = Number(boundSplitLots[role].get(Number(o.netParentTicket)) || 0);
                        boundSplitLots[role].set(Number(o.netParentTicket), Math.round((prevL + Number(o.lots || 0)) * 1e6) / 1e6);
                    }
                    o.netParentTicket = netTicket;
                    delete o._netUnpackedScope;
                }

                let totalLots = 0;
                let weightedNum = 0;
                let totalFees = 0;
                let realizedProfit = 0;
                let buyQty = 0;
                let sellQty = 0;
                const entryFills = [];
                let sharedDynRule = null;

                for (const p of grp) {
                    const pLots = Number(p.lots || 0);
                    totalLots = Math.round((totalLots + pLots) * 1e6) / 1e6;
                    weightedNum += pLots * Number(p.open_price || 0);
                    const pFeeAbs = usesFyersFees
                        ? Number(p.totalFeesPaid || Math.abs(Math.min(0, Number(p.commission || 0))) || p.entryCharges?.total || 0)
                        : Math.abs(Number(p.commission || 0));
                    totalFees = r2(totalFees + pFeeAbs);
                    realizedProfit = r2(realizedProfit + Number(p.realized_profit || 0));
                    if (String(p.executionMode || '').toLowerCase() === 'fyers' && Array.isArray(p.entryFills) && p.entryFills.length > 0) {
                        for (const fl of p.entryFills) entryFills.push({ ...fl });
                        buyQty += Number(p.buyQty || 0);
                        sellQty += Number(p.sellQty || 0);
                    } else {
                        const qU = Math.round(pLots * contractSize * 1e6) / 1e6;
                        if (sideU === 'BUY') buyQty += qU;
                        else sellQty += qU;
                        entryFills.push({
                            tradeNumber: String(p.ticket),
                            orderNumber: String(p.ticket),
                            symbol: p.rawSymbol || sym,
                            type: sideU,
                            side: sideU === 'SELL' ? -1 : 1,
                            productType: p.productType || 'INTRADAY',
                            tradedQty: qU,
                            lots: pLots,
                            tradePrice: Number(p.open_price || 0),
                            tradeValue: r2(qU * Number(p.open_price || 0)),
                            charges: pFeeAbs,
                            chargesBreakdown: p.entryCharges || null,
                            ts: Number(p.open_ts || ts),
                            time: Number(p.open_ts || ts),
                            orderDateTime: p.open_time || iso,
                            _estCharge: pFeeAbs,
                            _orderChargeBrk: p.entryCharges || null
                        });
                    }
                    const dr = hot.dynRules && hot.dynRules[String(p.ticket)];
                    if (dr && (Number(dr.trigger_price) > 0 || Number(dr.hard_sl) > 0) && !sharedDynRule) {
                        sharedDynRule = { ...dr, ticket: netTicket };
                    }
                }

                // Resolve TP & SL across merged group (supports pooled exits + per-ticket targets; uniform on main card, distinct/partial into reduceOnly split orders)
                const oppSide = sideU === 'BUY' ? 'SELL' : 'BUY';
                const resolveRole = (role) => {
                    const specs = [];
                    let pooledCoveredLots = 0;
                    const pooledMtSpecs = [];
                    for (const mt of groupMt[role]) {
                        if (!mt || !(Number(mt.price) > 0)) continue;
                        if (mt.isPoolExit) {
                            const l = Math.min(totalLots, Math.max(0, Number(mt.lots || 0)));
                            if (l > 1e-6) {
                                pooledMtSpecs.push({ price: Number(mt.price), hide: Boolean(mt.hideTarget), lots: l });
                                pooledCoveredLots = Math.round((pooledCoveredLots + l) * 1e6) / 1e6;
                            }
                            if (role === 'sl' && mt.dynSl && (Number(mt.dynSl.trigger_price) > 0 || Number(mt.dynSl.hard_sl) > 0) && !sharedDynRule) {
                                sharedDynRule = { ...mt.dynSl, ticket: netTicket };
                            }
                        }
                    }
                    if (pooledMtSpecs.length > 0) {
                        for (const s of pooledMtSpecs) specs.push(s);
                    }
                    // Also gather any legacy non-pool mergedTargets & unpooled individual ticket targets
                    for (const p of grp) {
                        const st = hot.stealthTargets && hot.stealthTargets[String(p.ticket)];
                        const mt = getMergedForTicket(p.ticket, role);
                        if (mt && mt.isPoolExit) continue;
                        const isStealth = role === 'tp'
                            ? Boolean(mt ? mt.hideTarget : (st && st.hide_tp && Number(st.tp) > 0))
                            : Boolean(mt ? mt.hideTarget : (st && st.hide_sl && Number(st.sl) > 0));
                        const px = Number(mt ? mt.price : (role === 'tp' ? ((st && st.hide_tp && Number(st.tp) > 0) ? st.tp : p.tp) : ((st && st.hide_sl && Number(st.sl) > 0) ? st.sl : p.sl)) || 0);
                        const coveredByExistingSplit = Number(boundSplitLots[role].get(Number(p.ticket)) || 0);
                        const remLots = Math.max(0, Math.round((Number(p.lots || 0) - coveredByExistingSplit) * 1e6) / 1e6);
                        specs.push({ price: px, hide: isStealth, lots: remLots, ticket: p.ticket });
                    }
                    const withTarget = specs.filter(s => s.price > 1e-6 && s.lots > 1e-6);
                    if (withTarget.length === 0) return { mainPrice: 0, mainHide: false, splitSpecs: [] };
                    const firstPx = withTarget[0].price;
                    const sumWithTarget = Math.round(withTarget.reduce((s, x) => s + Number(x.lots || 0), 0) * 1e6) / 1e6;
                    const coversAllLots = Math.abs(sumWithTarget - totalLots) <= 1e-4;
                    const allSamePrice = withTarget.every(s => Math.abs(s.price - firstPx) <= 1e-6 && s.hide === withTarget[0].hide);
                    const hasExistingSplitOrders = (hot.orders || []).some(o => o && o.reduceOnly && cleanSym(o.symbol) === sym && o.netExitRole === role && Number(o.lots || 0) > 1e-6);
                    if (coversAllLots && allSamePrice && !hasExistingSplitOrders) {
                        return { mainPrice: firstPx, mainHide: withTarget[0].hide, splitSpecs: [] };
                    }
                    // Aggregate differing/subset exit targets by (price, hide) -> reduceOnly split orders
                    const agg = new Map();
                    for (const s of withTarget) {
                        const k = `${s.price}:${s.hide ? 1 : 0}`;
                        if (!agg.has(k)) agg.set(k, { price: s.price, hide: s.hide, lots: 0 });
                        const cur = agg.get(k);
                        cur.lots = Math.round((cur.lots + s.lots) * 1e6) / 1e6;
                    }
                    return { mainPrice: 0, mainHide: false, splitSpecs: Array.from(agg.values()) };
                };

                const tpRes = resolveRole('tp');
                const slRes = resolveRole('sl');

                // Clean up child stealthTargets, dynRules, mergedTargets
                for (const mtId of mtToDelete) {
                    if (hot.mergedTargets) delete hot.mergedTargets[mtId];
                }
                for (const tNum of ticketSet) {
                    if (hot.stealthTargets) delete hot.stealthTargets[String(tNum)];
                    if (hot.dynRules) delete hot.dynRules[String(tNum)];
                }
                if (sharedDynRule) {
                    hot.dynRules = hot.dynRules || {};
                    hot.dynRules[String(netTicket)] = sharedDynRule;
                }
                if ((tpRes.mainHide && tpRes.mainPrice > 0) || (slRes.mainHide && slRes.mainPrice > 0)) {
                    hot.stealthTargets = hot.stealthTargets || {};
                    hot.stealthTargets[String(netTicket)] = {
                        ticket: netTicket,
                        account_id: acc.id,
                        symbol: sym,
                        tp: tpRes.mainHide ? tpRes.mainPrice : 0,
                        sl: slRes.mainHide ? slRes.mainPrice : 0,
                        hide_tp: Boolean(tpRes.mainHide && tpRes.mainPrice > 0),
                        hide_sl: Boolean(slRes.mainHide && slRes.mainPrice > 0),
                        updated_at: ts
                    };
                }

                // Spawn reduceOnly split exit orders for any non-uniform per-order TPs/SLs
                hot.orders = hot.orders || [];
                for (const [role, splitSpecs] of [['tp', tpRes.splitSpecs], ['sl', slRes.splitSpecs]]) {
                    for (const sp of splitSpecs) {
                        if (!(sp.lots > 1e-6 && sp.price > 0)) continue;
                        const splitTicket = (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
                        const splitOrd = {
                            ticket: splitTicket,
                            account_id: acc.id,
                            scope: sc,
                            ownerTabId: first.ownerTabId || this.getTabId(),
                            symbol: sym,
                            rawSymbol: first.rawSymbol || feedCtx.rawSymbol || sym,
                            type: `${oppSide}_${role === 'tp' ? 'LIMIT' : 'STOP'}`,
                            lots: sp.lots,
                            price: sp.price,
                            sl: 0,
                            tp: 0,
                            hide_tp: role === 'tp' && Boolean(sp.hide),
                            hide_sl: role === 'sl' && Boolean(sp.hide),
                            reduceOnly: true,
                            netExitRole: role,
                            netParentTicket: netTicket,
                            entryTimeframe: first.entryTimeframe || null,
                            feedBroker: first.feedBroker || feedCtx.brokerKey,
                            feedServer: first.feedServer || feedCtx.server,
                            time: iso,
                            ts,
                            update_ts: ts,
                            comment: `Split ${role.toUpperCase()} (${sp.lots})`
                        };
                        hot.orders.push(splitOrd);
                        if (sp.hide) {
                            hot.stealthTargets = hot.stealthTargets || {};
                            hot.stealthTargets[String(splitTicket)] = {
                                ticket: splitTicket,
                                account_id: acc.id,
                                symbol: sym,
                                tp: role === 'tp' ? sp.price : 0,
                                sl: role === 'sl' ? sp.price : 0,
                                hide_tp: role === 'tp',
                                hide_sl: role === 'sl',
                                updated_at: ts
                            };
                        }
                    }
                }

                const avgOpen = totalLots > 0 ? Number((weightedNum / totalLots).toFixed(6)) : Number(first.open_price || 0);
                const curPx = Number(grp[grp.length - 1].current_price || avgOpen);
                const netPnl = this._computePositionPnL({
                    symbol: sym,
                    rawSymbol: first.rawSymbol || sym,
                    type: sideU,
                    lots: totalLots,
                    contractSize,
                    open_price: avgOpen
                }, curPx, spec);

                const netPos = {
                    ticket: netTicket,
                    account_id: acc.id,
                    scope: sc,
                    executionMode: 'fyers',
                    productType: first.productType || 'INTRADAY',
                    symbol: sym,
                    rawSymbol: first.rawSymbol || sym,
                    type: sideU,
                    lots: totalLots,
                    buyQty,
                    sellQty,
                    contractSize,
                    open_price: avgOpen,
                    current_price: curPx,
                    sl: slRes.mainHide ? 0 : slRes.mainPrice,
                    tp: tpRes.mainHide ? 0 : tpRes.mainPrice,
                    profit: netPnl.profit,
                    realized_profit: realizedProfit,
                    pips: netPnl.pips,
                    commission: totalFees > 0 ? -totalFees : 0,
                    totalFeesPaid: totalFees,
                    entryCharges: totalFees > 0 ? { total: totalFees } : null,
                    entryFills,
                    feeMode,
                    margin: this._computeMargin(sym, totalLots, avgOpen, spec),
                    feedBroker: first.feedBroker || feedCtx.brokerKey,
                    feedServer: first.feedServer || feedCtx.server,
                    entryTimeframe: first.entryTimeframe || null,
                    open_ts: Number(first.open_ts || ts),
                    update_ts: ts,
                    open_time: first.open_time || iso,
                    ownerTabId: first.ownerTabId || null,
                    comment: first.comment || 'Netted Position'
                };
                packedSyncList.push({ sym, netPos });
                nextPositions.push(netPos);
                netTickets.push(netTicket);
                packedCount++;
            }

            if (scopeChanged) {
                hot.positions = nextPositions;
                for (const { sym: sSym, netPos: sPos } of packedSyncList) {
                    this._syncReduceOnlyOrdersForScope(hot, sSym, sPos);
                }
                this._persistHot(hot.scopeKey, 'pack_netting');
            }
        }
        return { packedCount, netTickets };
    };

    engine._pruneTicketFromMergedTargets = function (hot, ticket, unwrapSingle = true) {
        if (!hot || !hot.mergedTargets || typeof hot.mergedTargets !== 'object') return false;
        const tNum = Number(ticket);
        let changed = false;
        for (const [mtId, mt] of Object.entries(hot.mergedTargets)) {
            if (!mt || !Array.isArray(mt.tickets)) continue;
            const filtered = mt.tickets.filter(t => Number(t) !== tNum);
            if (filtered.length === mt.tickets.length) continue;
            changed = true;
            if (filtered.length === 0 || (unwrapSingle && filtered.length === 1)) {
                if (unwrapSingle && filtered.length === 1) {
                    const remPos = (hot.positions || []).find(p => Number(p.ticket) === Number(filtered[0]));
                    if (remPos) {
                        if (mt.role === 'sl') {
                            if (mt.hideTarget) {
                                hot.stealthTargets = hot.stealthTargets || {};
                                const curSt = hot.stealthTargets[String(remPos.ticket)] || { ticket: remPos.ticket, account_id: remPos.account_id, symbol: remPos.symbol, sl: 0, tp: 0, hide_sl: false, hide_tp: false };
                                curSt.sl = Number(mt.price || 0);
                                curSt.hide_sl = true;
                                curSt.updated_at = Date.now();
                                hot.stealthTargets[String(remPos.ticket)] = curSt;
                            } else if (!(Number(remPos.sl) > 0)) {
                                remPos.sl = Number(mt.price || 0);
                            }
                        } else if (mt.hideTarget) {
                            hot.stealthTargets = hot.stealthTargets || {};
                            const curSt = hot.stealthTargets[String(remPos.ticket)] || { ticket: remPos.ticket, account_id: remPos.account_id, symbol: remPos.symbol, sl: 0, tp: 0, hide_sl: false, hide_tp: false };
                            curSt.tp = Number(mt.price || 0);
                            curSt.hide_tp = true;
                            curSt.updated_at = Date.now();
                            hot.stealthTargets[String(remPos.ticket)] = curSt;
                        } else if (!(Number(remPos.tp) > 0)) {
                            remPos.tp = Number(mt.price || 0);
                        }
                    }
                }
                delete hot.mergedTargets[mtId];
            } else {
                mt.tickets = filtered;
                mt.lots = (hot.positions || [])
                    .filter(p => filtered.includes(Number(p.ticket)))
                    .reduce((s, p) => s + Number(p.lots || 0), 0);
                mt.updated_at = Date.now();
            }
        }
        return changed;
    };

    const _roundPoolLots = (v) => Math.round(Number(v || 0) * 1e6) / 1e6;

    engine._resolvePoolMatchAllocations = function (positionsFifo, targetLots, pinnedTickets = [], ticketLotsMap = null) {
        const list = Array.isArray(positionsFifo) ? positionsFifo : [];
        let rem = _roundPoolLots(targetLots);
        if (!(rem > 1e-6) || list.length === 0) return { allocs: [], matchedTickets: [], allocatedLots: 0 };
        const allocByTicket = new Map();
        const usedByTicket = new Map();

        const takeFromPos = (p, wantedLots) => {
            if (!p || !(rem > 1e-6)) return;
            const tKey = Number(p.ticket);
            const curOpen = Number(p.lots || 0);
            const alreadyTaken = Number(usedByTicket.get(tKey) || 0);
            const avail = _roundPoolLots(curOpen - alreadyTaken);
            if (!(avail > 1e-6)) return;
            const take = _roundPoolLots(Math.min(avail, rem, wantedLots > 0 ? wantedLots : avail));
            if (!(take > 1e-6)) return;
            usedByTicket.set(tKey, _roundPoolLots(alreadyTaken + take));
            allocByTicket.set(tKey, { pos: p, takeLots: _roundPoolLots((allocByTicket.get(tKey)?.takeLots || 0) + take) });
            rem = _roundPoolLots(rem - take);
        };

        // 1. Explicit ticketLots override if supplied
        if (ticketLotsMap && typeof ticketLotsMap === 'object') {
            for (const p of list) {
                const tl = Number(ticketLotsMap[String(p.ticket)] || 0);
                if (tl > 1e-6) takeFromPos(p, tl);
            }
        }
        // 2. Pinned order overrides in exact user-specified priority order
        if (Array.isArray(pinnedTickets) && pinnedTickets.length > 0 && rem > 1e-6) {
            const posByT = new Map(list.map(p => [Number(p.ticket), p]));
            for (const pt of pinnedTickets) {
                const p = posByT.get(Number(pt));
                if (p) takeFromPos(p, rem);
            }
        }
        // 3. Remaining pool FIFO oldest-first
        if (rem > 1e-6) {
            for (const p of list) {
                if (!(rem > 1e-6)) break;
                takeFromPos(p, rem);
            }
        }
        const allocs = Array.from(allocByTicket.values());
        const matchedTickets = allocs.map(a => Number(a.pos.ticket));
        const allocatedLots = _roundPoolLots(allocs.reduce((s, a) => s + a.takeLots, 0));
        return { allocs, matchedTickets, allocatedLots };
    };

    engine._syncPoolEntryCoverage = function (hot, mt) {
        if (!hot || !mt) return mt;
        const cSym = cleanSym(mt.symbol || '');
        const mtSide = String(mt.side || '').toUpperCase();
        const openFifo = (hot.positions || [])
            .filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6 && (!mtSide || String(p.type || '').toUpperCase() === mtSide))
            .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        const openSet = new Set(openFifo.map(p => Number(p.ticket)));
        if (Array.isArray(mt.pinnedTickets)) {
            mt.pinnedTickets = mt.pinnedTickets.map(Number).filter(t => openSet.has(t));
        }
        if (mt.isPoolExit) {
            const { allocs, matchedTickets } = this._resolvePoolMatchAllocations(openFifo, mt.lots, mt.pinnedTickets || [], mt.ticketLots);
            mt.tickets = matchedTickets;
            mt.allocations = allocs.map(a => ({ ticket: Number(a.pos.ticket), lots: a.takeLots, openPrice: Number(a.pos.open_price || 0) }));
        } else {
            mt.tickets = (mt.tickets || []).map(Number).filter(t => openSet.has(t));
            mt.lots = _roundPoolLots(mt.tickets.reduce((s, t) => {
                const p = openFifo.find(x => Number(x.ticket) === t);
                return s + Number(p?.lots || 0);
            }, 0));
        }
        return mt;
    };

    engine._rebalanceExitPoolAfterQtyChange = function (hot, cSym, curMarketPx = 0) {
        if (!hot || !hot.mergedTargets || typeof hot.mergedTargets !== 'object' || !cSym) return false;
        const symPos = (hot.positions || [])
            .filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6)
            .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        const totalOpen = _roundPoolLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
        const weightedEntry = totalOpen > 0
            ? (symPos.reduce((s, p) => s + Number(p.lots || 0) * Number(p.open_price || 0), 0) / totalOpen)
            : 0;
        const refPx = Number(curMarketPx || 0) > 0 ? Number(curMarketPx) : weightedEntry;
        const side = symPos[0] ? (String(symPos[0].type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') : 'BUY';
        let changed = false;

        if (!(totalOpen > 1e-6)) {
            for (const [mtId, mt] of Object.entries(hot.mergedTargets)) {
                if (mt && cleanSym(mt.symbol) === cSym) {
                    delete hot.mergedTargets[mtId];
                    changed = true;
                }
            }
            return changed;
        }

        for (const role of ['tp', 'sl']) {
            const list = [];
            for (const [mtId, mt] of Object.entries(hot.mergedTargets)) {
                if (!mt || cleanSym(mt.symbol) !== cSym || (mt.role === 'sl' ? 'sl' : 'tp') !== role) continue;
                this._syncPoolEntryCoverage(hot, mt);
                if (!mt.isPoolExit && (!mt.tickets || mt.tickets.length === 0)) {
                    delete hot.mergedTargets[mtId];
                    changed = true;
                    continue;
                }
                if (mt.isPoolExit && !(Number(mt.lots || 0) > 1e-6)) {
                    delete hot.mergedTargets[mtId];
                    changed = true;
                    continue;
                }
                list.push(mt);
            }
            // Count any legacy individual per-ticket targets not in pool so sum never exceeds open qty
            let indLots = 0;
            for (const p of symPos) {
                const coveredByLegacy = list.some(m => !m.isPoolExit && (m.tickets || []).includes(Number(p.ticket)));
                if (coveredByLegacy) continue;
                const st = hot.stealthTargets && hot.stealthTargets[String(p.ticket)];
                const indPx = role === 'tp'
                    ? Number((st && st.hide_tp && Number(st.tp) > 0) ? st.tp : p.tp || 0)
                    : Number((st && st.hide_sl && Number(st.sl) > 0) ? st.sl : p.sl || 0);
                if (indPx > 0) indLots = _roundPoolLots(indLots + Number(p.lots || 0));
            }

            let sumPool = _roundPoolLots(list.reduce((s, m) => s + Number(m.lots || 0), 0));
            const maxAllowedPool = Math.max(0, _roundPoolLots(totalOpen - indLots));
            // Q2: Trim furthest exit from current market price first (preserving tightest protection / nearest TP)!
            if (sumPool > maxAllowedPool + 1e-6) {
                const byFurthest = list.slice().sort((a, b) => {
                    const pA = Number(a.price || 0);
                    const pB = Number(b.price || 0);
                    const dA = role === 'tp'
                        ? (side === 'BUY' ? -pA : pA) // highest BUY TP or lowest SELL TP first
                        : (side === 'BUY' ? pA : -pA); // lowest BUY SL or highest SELL SL first
                    const dB = role === 'tp'
                        ? (side === 'BUY' ? -pB : pB)
                        : (side === 'BUY' ? pB : -pB);
                    if (Math.abs(dA - dB) > 1e-9) return dA - dB;
                    // Fallback: furthest absolute distance from refPx, then newest
                    const absDiff = Math.abs(pB - refPx) - Math.abs(pA - refPx);
                    if (Math.abs(absDiff) > 1e-9) return absDiff;
                    return Number(b.created_at || 0) - Number(a.created_at || 0);
                });
                let excess = _roundPoolLots(sumPool - maxAllowedPool);
                for (const m of byFurthest) {
                    if (!(excess > 1e-6)) break;
                    const curL = Number(m.lots || 0);
                    if (!(curL > 1e-6)) continue;
                    if (excess >= curL - 1e-6) {
                        delete hot.mergedTargets[String(m.id)];
                        excess = _roundPoolLots(excess - curL);
                        changed = true;
                    } else {
                        m.lots = _roundPoolLots(curL - excess);
                        m.updated_at = Date.now();
                        this._syncPoolEntryCoverage(hot, m);
                        excess = 0;
                        changed = true;
                    }
                }
            }
            for (const m of list) {
                if (hot.mergedTargets[String(m.id)]) this._syncPoolEntryCoverage(hot, m);
            }
        }
        return changed;
    };

    engine._executePoolExitClose = function (acc, sc, hot, mt, exitPrice, reason, ts, iso, extraCloseOpts = null, feedCtx = null) {
        if (!acc || !hot || !mt) return 0;
        const cSym = cleanSym(mt.symbol || '');
        const mtSide = String(mt.side || '').toUpperCase();
        const openFifo = (hot.positions || [])
            .filter(p =>
                p &&
                cleanSym(p.symbol) === cSym &&
                Number(p.lots || 0) > 1e-6 &&
                (!mtSide || String(p.type || '').toUpperCase() === mtSide) &&
                (!feedCtx || this._itemMatchesChartFeed(acc, p, feedCtx))
            )
            .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        if (openFifo.length === 0) {
            delete hot.mergedTargets[String(mt.id)];
            return 0;
        }
        const targetLots = (mt.isPoolExit && Number(mt.lots) > 1e-6)
            ? Number(mt.lots)
            : openFifo.filter(p => (mt.tickets || []).map(Number).includes(Number(p.ticket))).reduce((s, p) => s + Number(p.lots || 0), 0);
        const pinned = Array.isArray(mt.pinnedTickets) && mt.pinnedTickets.length > 0
            ? mt.pinnedTickets
            : (!mt.isPoolExit ? (mt.tickets || []) : []);
        const { allocs } = this._resolvePoolMatchAllocations(openFifo, targetLots, pinned, mt.ticketLots);
        delete hot.mergedTargets[String(mt.id)];
        if (allocs.length === 0) {
            this._rebalanceExitPoolAfterQtyChange(hot, cSym, exitPrice);
            return 0;
        }

        const feeMode = String(acc.feeMode || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        const firstPos = allocs[0].pos;
        const spec = this.getSymbolSpec(firstPos.symbol, acc.id);
        const totalQtyUnits = allocs.reduce((s, a) => s + a.takeLots * Number(a.pos.contractSize || spec.contractSize || 1), 0);
        const entrySideU = String(firstPos.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const exitSideU = entrySideU === 'BUY' ? 'SELL' : 'BUY';
        let combinedExitCharges = null;
        if (usesFyersFees && totalQtyUnits > 0) {
            combinedExitCharges = this._computeFyersTradeCharges({
                symbol: firstPos.symbol,
                rawSymbol: firstPos.rawSymbol || firstPos.symbol,
                qty: totalQtyUnits,
                openPrice: Number(exitPrice || 0),
                side: exitSideU,
                plan: feeMode === 'fyers_prime' ? 'prime' : 'standard',
                ts,
                isExit: false
            });
        }
        const totalCombinedExitFee = Number(combinedExitCharges?.total || 0);
        let assignedExitFee = 0;
        const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
        let closedCnt = 0;

        const isMergedExec = allocs.length >= 2 || !mt.isPoolExit;
        const poolRole = mt.role === 'sl' ? 'sl' : 'tp';
        const resolvedPoolOrderType = extraCloseOpts?.exitOrderType || (isMergedExec
            ? (poolRole === 'tp' ? (mt.hideTarget ? 'STEALTH TP (Merged)' : 'MERGED TP (LMT)') : (mt.hideTarget ? 'STEALTH SL (Merged)' : 'MERGED SL (STP)'))
            : (poolRole === 'tp' ? (mt.hideTarget ? 'STEALTH TP (LMT)' : 'TAKE PROFIT (LMT)') : (mt.hideTarget ? 'STEALTH SL (STP)' : 'STOP LOSS (STP)')));
        for (let i = 0; i < allocs.length; i++) {
            const { pos, takeLots } = allocs[i];
            const curLots = Number(pos.lots || 0);
            const isPartialPos = takeLots < curLots - 1e-6;
            const ratio = curLots > 0 ? (takeLots / curLots) : 1;
            const posContract = Number(pos.contractSize || spec.contractSize || 1);
            const qU = takeLots * posContract;

            let targetPosObj = pos;
            if (isPartialPos) {
                const origCharges = pos.entryCharges ? { ...pos.entryCharges } : null;
                const partEntryCharges = (usesFyersFees && origCharges) ? this._scaleFyersCharges(origCharges, ratio) : null;
                const partComm = usesFyersFees
                    ? (partEntryCharges ? -Number(partEntryCharges.total || 0) : r2(Number(pos.commission || 0) * ratio))
                    : r2(Number(pos.commission || 0) * ratio);
                targetPosObj = {
                    ...pos,
                    lots: takeLots,
                    entryCharges: partEntryCharges,
                    commission: partComm
                };
                pos.lots = _roundPoolLots(curLots - takeLots);
                if (origCharges) pos.entryCharges = this._scaleFyersCharges(origCharges, 1 - ratio);
                pos.commission = r2(Number(pos.commission || 0) - partComm);
                pos.margin = this._computeMargin(pos.symbol, pos.lots, pos.open_price, spec);
                const remPnl = this._computePositionPnL(pos, exitPrice, spec);
                pos.profit = remPnl.profit;
                pos.pips = remPnl.pips;
            } else {
                const pIdx = (hot.positions || []).indexOf(pos);
                if (pIdx >= 0) hot.positions.splice(pIdx, 1);
            }

            const pnl = this._computePositionPnL(targetPosObj, exitPrice, spec);
            targetPosObj.profit = pnl.profit;
            targetPosObj.pips = pnl.pips;

            let closeOpts = null;
            if (usesFyersFees && combinedExitCharges && totalQtyUnits > 0) {
                const weight = qU / totalQtyUnits;
                const isLast = i === allocs.length - 1;
                const shareBrk = this._scaleFyersCharges(combinedExitCharges, weight);
                const shareExitFee = isLast ? r2(totalCombinedExitFee - assignedExitFee) : r2(totalCombinedExitFee * weight);
                assignedExitFee = r2(assignedExitFee + shareExitFee);
                const entryPaid = Number(targetPosObj.entryCharges?.total || Math.abs(Math.min(0, Number(targetPosObj.commission || 0))) || 0);
                const totalFee = r2(entryPaid + shareExitFee);
                const totalBrk = {
                    ...(targetPosObj.entryCharges || {}),
                    ...(shareBrk || {}),
                    total: totalFee,
                    brokerage: r2(Number(targetPosObj.entryCharges?.brokerage || 0) + Number(shareBrk?.brokerage || 0)),
                    transaction: r2(Number(targetPosObj.entryCharges?.transaction || 0) + Number(shareBrk?.transaction || 0)),
                    stt: r2(Number(targetPosObj.entryCharges?.stt || 0) + Number(shareBrk?.stt || 0)),
                    stamp: r2(Number(targetPosObj.entryCharges?.stamp || 0)),
                    sebi: r2(Number(targetPosObj.entryCharges?.sebi || 0) + Number(shareBrk?.sebi || 0)),
                    ipft: r2(Number(targetPosObj.entryCharges?.ipft || 0) + Number(shareBrk?.ipft || 0)),
                    gst: r2(Number(targetPosObj.entryCharges?.gst || 0) + Number(shareBrk?.gst || 0))
                };
                if (shareBrk) shareBrk.total = shareExitFee;
                closeOpts = {
                    ...(extraCloseOpts || {}),
                    exitOrderType: resolvedPoolOrderType,
                    preserveTicketMeta: isPartialPos,
                    exitCommOverride: shareExitFee,
                    exitOnlyChargesOverride: shareBrk,
                    totalChargesOverride: totalBrk,
                    skipMergedPrune: true
                };
            } else {
                closeOpts = { ...(extraCloseOpts || {}), exitOrderType: resolvedPoolOrderType, preserveTicketMeta: isPartialPos, skipMergedPrune: true };
            }
            this._finalizeClose(acc.id, sc, hot, targetPosObj, exitPrice, reason, ts, iso, closeOpts);
            closedCnt++;
        }
        // Q2: Rebalance remaining pool exits (furthest-first OCO trim) if total open qty shrunk below remaining TP/SL pool lots!
        this._rebalanceExitPoolAfterQtyChange(hot, cSym, exitPrice);
        return closedCnt;
    };

    engine.getExitPoolSummary = function (symbol = null, accountId = null, scopeOverride = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { symbol: '', side: null, totalOpenLots: 0, tp: { allocatedLots: 0, remainingFreeLots: 0, entries: [] }, sl: { allocatedLots: 0, remainingFreeLots: 0, entries: [] } };
        const sc = scopeOverride || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cSym = cleanSym(symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || '');
        const symPos = (hot.positions || [])
            .filter(p => p && (!cSym || cleanSym(p.symbol) === cSym) && Number(p.lots || 0) > 1e-6)
            .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        const totalOpenLots = _roundPoolLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
        const side = symPos[0] ? (String(symPos[0].type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') : null;
        const mts = this.getMergedTargets(cSym || null, acc.id, sc);
        const buildRoleSummary = (role) => {
            const entries = mts.filter(m => m && (m.role === 'sl' ? 'sl' : 'tp') === role);
            const poolLots = _roundPoolLots(entries.reduce((s, m) => s + Number(m.lots || 0), 0));
            let indLots = 0;
            for (const p of symPos) {
                const inLegacy = entries.some(m => !m.isPoolExit && (m.tickets || []).map(Number).includes(Number(p.ticket)));
                if (inLegacy) continue;
                const st = hot.stealthTargets && hot.stealthTargets[String(p.ticket)];
                const px = role === 'tp'
                    ? Number((st && st.hide_tp && Number(st.tp) > 0) ? st.tp : p.tp || 0)
                    : Number((st && st.hide_sl && Number(st.sl) > 0) ? st.sl : p.sl || 0);
                if (px > 0) indLots = _roundPoolLots(indLots + Number(p.lots || 0));
            }
            const allocatedLots = _roundPoolLots(poolLots + indLots);
            const remainingFreeLots = Math.max(0, _roundPoolLots(totalOpenLots - allocatedLots));
            return { allocatedLots, poolLots, individualLots: indLots, remainingFreeLots, entries };
        };
        return {
            symbol: cSym,
            side,
            totalOpenLots,
            tp: buildRoleSummary('tp'),
            sl: buildRoleSummary('sl')
        };
    };

    engine.createPoolExit = function ({ symbol, role = 'tp', price, lots = null, pinnedTickets = [], dynSl = null, hideTarget = false, avgSuggestedPrice = null, accountId = null, _scopeOverride = null, _skipPersist = false, _skipUiSync = false } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        if (this.getExecutionMode(acc.id) !== 'hybrid') return { success: false, error: 'Exit Pool is only available in Hybrid mode' };
        const sc = _scopeOverride || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.mergedTargets = hot.mergedTargets || {};
        const cSym = cleanSym(symbol || '');
        const cleanRole = String(role || 'tp').toLowerCase() === 'sl' ? 'sl' : 'tp';
        const px = Number(price || 0);
        if (!(px > 0)) return { success: false, error: 'Valid exit price required' };

        const summary = this.getExitPoolSummary(cSym, acc.id, sc);
        if (!(summary.totalOpenLots > 1e-6)) return { success: false, error: 'No open position qty on symbol' };
        const roleSum = summary[cleanRole];
        const freeLots = roleSum.remainingFreeLots;
        const reqLots = (lots != null && Number(lots) > 0) ? _roundPoolLots(Number(lots)) : freeLots;
        if (!(freeLots > 1e-6)) {
            return {
                success: false,
                code: 'POOL_QTY_EXCEEDED',
                remainingFreeLots: 0,
                totalOpenLots: summary.totalOpenLots,
                error: `All ${summary.totalOpenLots} lots already have ${cleanRole.toUpperCase()} exits allocated. Split or adjust an existing exit first.`
            };
        }
        if (reqLots > freeLots + 1e-6) {
            return {
                success: false,
                code: 'POOL_QTY_EXCEEDED',
                remainingFreeLots: freeLots,
                totalOpenLots: summary.totalOpenLots,
                error: `Only ${freeLots} unallocated lot(s) free for ${cleanRole.toUpperCase()} (requested ${reqLots}).`
            };
        }

        const symPos = (hot.positions || [])
            .filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6)
            .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        const now = Date.now();
        const mtId = `POOL_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
        const mt = {
            id: mtId,
            account_id: acc.id,
            scope: sc,
            symbol: cSym,
            role: cleanRole,
            side: summary.side || 'BUY',
            price: px,
            lots: reqLots,
            isPoolExit: true,
            pinnedTickets: Array.from(new Set((pinnedTickets || []).map(Number).filter(t => symPos.some(p => Number(p.ticket) === t)))),
            tickets: [],
            dynSl: (cleanRole === 'sl' && dynSl && typeof dynSl === 'object') ? { ...dynSl } : null,
            avgSuggestedPrice: Number(avgSuggestedPrice || px),
            hideTarget: Boolean(hideTarget),
            created_at: now,
            updated_at: now
        };
        this._syncPoolEntryCoverage(hot, mt);
        hot.mergedTargets[mtId] = mt;
        if (!_skipPersist) this._persistHot(hot.scopeKey, 'pool_exit_add');
        if (!_skipUiSync) {
            try {
                const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
                if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                    uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                    uiNow.syncNativeChartLines?.();
                    requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
                }
            } catch (_) {}
        }
        return { success: true, mergedTarget: { ...mt } };
    };

    engine.splitPoolExit = function ({ id, splitLots, newPrice, newDynSl = undefined, hideTarget = undefined, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const mt = hot.mergedTargets && hot.mergedTargets[String(id)];
        if (!mt) return { success: false, error: 'Pool exit not found' };
        const curLots = Number(mt.lots || 0);
        const take = _roundPoolLots(splitLots);
        const rem = _roundPoolLots(curLots - take);
        const px = Number(newPrice || mt.price || 0);
        if (!(take > 1e-6 && rem > 1e-6 && px > 0)) {
            return { success: false, error: 'Invalid split quantity or price' };
        }
        mt.isPoolExit = true;
        mt.lots = rem;
        mt.updated_at = Date.now();
        this._syncPoolEntryCoverage(hot, mt);

        const now = Date.now();
        const newId = `POOL_${String(mt.role || 'tp').toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
        const newMt = {
            ...mt,
            id: newId,
            price: px,
            lots: take,
            isPoolExit: true,
            pinnedTickets: Array.isArray(mt.pinnedTickets) ? mt.pinnedTickets.slice() : [],
            dynSl: newDynSl !== undefined ? (newDynSl ? { ...newDynSl } : null) : (mt.dynSl ? { ...mt.dynSl } : null),
            hideTarget: hideTarget !== undefined ? Boolean(hideTarget) : Boolean(mt.hideTarget),
            created_at: now,
            updated_at: now
        };
        this._syncPoolEntryCoverage(hot, newMt);
        hot.mergedTargets[newId] = newMt;
        this._persistHot(hot.scopeKey, 'pool_exit_split');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, mergedTarget: { ...mt }, splitTarget: { ...newMt } };
    };

    engine.mergePoolExits = function ({ symbol, role = 'tp', ids = [], sourceTickets = [], price, dynAction = null, dynRule = null, hideTarget = false, avgSuggestedPrice = null, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        if (this.getExecutionMode(acc.id) !== 'hybrid') return { success: false, error: 'Exit Pool merge requires Hybrid mode' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.mergedTargets = hot.mergedTargets || {};
        const cSym = cleanSym(symbol || '');
        const cleanRole = String(role || 'tp').toLowerCase() === 'sl' ? 'sl' : 'tp';
        const px = Number(price || 0);
        if (!(px > 0)) return { success: false, error: 'Valid merge price required' };

        const srcMts = (ids || []).map(idVal => hot.mergedTargets[String(idVal)]).filter(m => m && m.role === cleanRole && cleanSym(m.symbol) === cSym);
        const srcTicketNums = Array.from(new Set((sourceTickets || []).map(Number).filter(Number.isFinite)));
        const srcPositions = (hot.positions || []).filter(p => srcTicketNums.includes(Number(p.ticket)) && cleanSym(p.symbol) === cSym);

        // Collect all active DynSL rules across involved pool entries & source tickets (Q3)
        const dynEntries = [];
        const sigSet = new Set();
        for (const m of srcMts) {
            if (cleanRole === 'sl' && m.dynSl && (Number(m.dynSl.trigger_price) > 0 || Number(m.dynSl.hard_sl) > 0)) {
                dynEntries.push({ source: m.id, rule: { ...m.dynSl } });
                sigSet.add(`${Number(m.dynSl.trigger_price || 0)}:${Number(m.dynSl.timeframe || '')}:${Number(m.dynSl.hard_sl || 0)}`);
            }
        }
        for (const p of srcPositions) {
            const dr = cleanRole === 'sl' && hot.dynRules ? hot.dynRules[String(p.ticket)] : null;
            if (dr && (Number(dr.trigger_price) > 0 || Number(dr.hard_sl) > 0)) {
                dynEntries.push({ source: `#${p.ticket}`, rule: { ...dr } });
                sigSet.add(`${Number(dr.trigger_price || 0)}:${Number(dr.timeframe || '')}:${Number(dr.hard_sl || 0)}`);
            }
        }
        if (cleanRole === 'sl' && dynEntries.length > 0 && !dynAction) {
            return {
                success: false,
                code: 'DYN_SL_CONFIRM_REQUIRED',
                dynRules: dynEntries,
                hasMultipleDistinct: sigSet.size > 1,
                error: 'Dynamic SL detected on merged SL exits — choose Keep, Modify, or Discard.'
            };
        }

        let mergedDynSl = null;
        if (cleanRole === 'sl' && dynEntries.length > 0 && dynAction !== 'discard') {
            if (dynAction === 'modify') {
                const baseR = (dynRule && typeof dynRule === 'object') ? { ...dynEntries[0].rule, ...dynRule } : { ...dynEntries[0].rule };
                const customTrig = (dynRule && Number(dynRule.trigger_price) > 0 && Number(dynRule.trigger_price) !== Number(dynEntries[0].rule.trigger_price))
                    ? Number(dynRule.trigger_price)
                    : px;
                mergedDynSl = { ...baseR, trigger_price: customTrig, hard_sl: px };
            } else {
                mergedDynSl = { ...dynEntries[0].rule, hard_sl: px };
            }
        }

        let combinedLots = 0;
        const pinnedSet = new Set();
        for (const m of srcMts) {
            this._syncPoolEntryCoverage(hot, m);
            combinedLots = _roundPoolLots(combinedLots + Number(m.lots || 0));
            for (const pt of (m.pinnedTickets || [])) pinnedSet.add(Number(pt));
            delete hot.mergedTargets[String(m.id)];
        }
        const now = Date.now();
        for (const p of srcPositions) {
            combinedLots = _roundPoolLots(combinedLots + Number(p.lots || 0));
            if (cleanRole === 'sl') p.sl = 0;
            else p.tp = 0;
            p.update_ts = now;
            if (hot.stealthTargets && hot.stealthTargets[String(p.ticket)]) {
                const st = hot.stealthTargets[String(p.ticket)];
                if (cleanRole === 'sl') { st.sl = 0; st.hide_sl = false; }
                else { st.tp = 0; st.hide_tp = false; }
                if (!st.hide_sl && !st.hide_tp) delete hot.stealthTargets[String(p.ticket)];
            }
            if (cleanRole === 'sl' && hot.dynRules && hot.dynRules[String(p.ticket)]) {
                delete hot.dynRules[String(p.ticket)];
            }
        }
        const symPos = (hot.positions || []).filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6);
        const totalOpenLots = _roundPoolLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
        combinedLots = Math.min(totalOpenLots, combinedLots);
        if (!(combinedLots > 1e-6)) return { success: false, error: 'Nothing to merge' };

        const side = symPos[0] ? (String(symPos[0].type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') : 'BUY';
        const mtId = `POOL_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
        const mt = {
            id: mtId,
            account_id: acc.id,
            scope: sc,
            symbol: cSym,
            role: cleanRole,
            side,
            price: px,
            lots: combinedLots,
            isPoolExit: true,
            pinnedTickets: Array.from(pinnedSet),
            tickets: [],
            dynSl: mergedDynSl,
            avgSuggestedPrice: Number(avgSuggestedPrice || px),
            hideTarget: Boolean(hideTarget),
            created_at: now,
            updated_at: now
        };
        this._syncPoolEntryCoverage(hot, mt);
        hot.mergedTargets[mtId] = mt;
        this._persistHot(hot.scopeKey, 'pool_exit_merge');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, mergedTarget: { ...mt } };
    };

    engine.convertToPoolExit = function ({ symbol = null, role = 'sl', ticket = null, orderTicket = null, price = null, dynAction = null, dynRule = null, hideTarget = undefined, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        if (this.getExecutionMode(acc.id) !== 'hybrid') return { success: false, error: 'Exit Pool requires Hybrid mode' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.mergedTargets = hot.mergedTargets || {};
        const cleanRole = String(role || 'sl').toLowerCase() === 'tp' ? 'tp' : 'sl';
        const now = Date.now();

        if (orderTicket != null && String(orderTicket) !== '') {
            const ordIdx = (hot.orders || []).findIndex(o => o && String(o.ticket) === String(orderTicket));
            if (ordIdx < 0) return { success: false, error: 'Split order not found' };
            const ord = hot.orders[ordIdx];
            const cSym = cleanSym(symbol || ord.symbol || '');
            const ordRole = (ord.netExitRole === 'tp' || ord.netExitRole === 'sl') ? ord.netExitRole : cleanRole;
            const px = Number(price || ord.price || 0);
            if (!(px > 0)) return { success: false, error: 'Valid target price required' };
            const symPos = (hot.positions || []).filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6);
            const totalOpenLots = _roundPoolLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
            let usedPoolLots = 0;
            for (const m of Object.values(hot.mergedTargets)) {
                if (m && m.isPoolExit && cleanSym(m.symbol) === cSym && (m.role === 'sl' ? 'sl' : 'tp') === ordRole) {
                    usedPoolLots = _roundPoolLots(usedPoolLots + Number(m.lots || 0));
                }
            }
            const freeLots = Math.max(0, _roundPoolLots(totalOpenLots - usedPoolLots));
            const allocLots = Math.min(Number(ord.lots || 0), freeLots);
            if (!(allocLots > 1e-6)) {
                return { success: false, code: 'POOL_QTY_EXCEEDED', error: `No unallocated ${ordRole.toUpperCase()} qty free to pool.` };
            }
            const oSt = hot.stealthTargets ? hot.stealthTargets[String(ord.ticket)] : null;
            const oDyn = ordRole === 'sl' && hot.dynRules ? hot.dynRules[String(ord.ticket)] : null;
            const isHidden = hideTarget !== undefined
                ? Boolean(hideTarget)
                : Boolean(ordRole === 'tp' ? (ord.hide_tp || (oSt && oSt.hide_tp)) : (ord.hide_sl || (oSt && oSt.hide_sl)));
            const mtId = `POOL_${ordRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
            const side = symPos[0] ? (String(symPos[0].type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') : 'BUY';
            const mt = {
                id: mtId,
                account_id: acc.id,
                scope: sc,
                symbol: cSym,
                role: ordRole,
                side,
                price: px,
                lots: allocLots,
                isPoolExit: true,
                pinnedTickets: [],
                tickets: [],
                dynSl: oDyn && dynAction !== 'discard' ? { ...oDyn, ticket: null, hard_sl: px } : null,
                avgSuggestedPrice: px,
                hideTarget: isHidden,
                created_at: now,
                updated_at: now
            };
            this._syncPoolEntryCoverage(hot, mt);
            hot.mergedTargets[mtId] = mt;
            hot.orders.splice(ordIdx, 1);
            if (hot.stealthTargets) delete hot.stealthTargets[String(ord.ticket)];
            if (hot.dynRules) delete hot.dynRules[String(ord.ticket)];
            this._persistHot(hot.scopeKey, 'pool_exit_convert');
            try {
                const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
                if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                    uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                    uiNow.orders = this.getOrdersForChart ? this.getOrdersForChart(uiNow.currentSymbol) : this.getOrders();
                    uiNow.syncNativeChartLines?.();
                    requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
                }
            } catch (_) {}
            return { success: true, mergedTarget: { ...mt } };
        }

        const pos = (hot.positions || []).find(p => p && String(p.ticket) === String(ticket));
        if (!pos) return { success: false, error: 'Position ticket not found' };
        const cSym = cleanSym(symbol || pos.symbol || '');
        const st = hot.stealthTargets ? hot.stealthTargets[String(pos.ticket)] : null;
        const dr = cleanRole === 'sl' && hot.dynRules ? hot.dynRules[String(pos.ticket)] : null;
        const hiddenBySt = Boolean(st && (cleanRole === 'sl' ? (st.hide_sl && Number(st.sl) > 0) : (st.hide_tp && Number(st.tp) > 0)));
        const rawPx = cleanRole === 'sl'
            ? (hiddenBySt ? Number(st.sl) : Number(pos.sl || (dr && (dr.hard_sl || dr.trigger_price)) || 0))
            : (hiddenBySt ? Number(st.tp) : Number(pos.tp || 0));
        const px = Number(price || rawPx || 0);
        if (!(px > 0)) return { success: false, error: `No ${cleanRole.toUpperCase()} target set on #${pos.ticket}` };

        let resolvedDyn = null;
        if (cleanRole === 'sl' && (dr || dynRule) && dynAction !== 'discard') {
            const baseR = { ...(dr || {}), ...(dynRule && typeof dynRule === 'object' ? dynRule : {}) };
            resolvedDyn = { ...baseR, ticket: null, hard_sl: px };
        }
        const isHidden = hideTarget !== undefined ? Boolean(hideTarget) : hiddenBySt;

        // Remove any legacy non-pool mergedTarget holding this ticket for the same role
        for (const [mId, m] of Object.entries(hot.mergedTargets)) {
            if (m && !m.isPoolExit && (m.role === 'sl' ? 'sl' : 'tp') === cleanRole && Array.isArray(m.tickets) && m.tickets.map(Number).includes(Number(pos.ticket))) {
                delete hot.mergedTargets[mId];
            }
        }

        const symPos = (hot.positions || []).filter(p => p && cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6);
        const totalOpenLots = _roundPoolLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
        let usedPoolLots = 0;
        for (const m of Object.values(hot.mergedTargets)) {
            if (m && m.isPoolExit && cleanSym(m.symbol) === cSym && (m.role === 'sl' ? 'sl' : 'tp') === cleanRole) {
                usedPoolLots = _roundPoolLots(usedPoolLots + Number(m.lots || 0));
            }
        }
        const freeLots = Math.max(0, _roundPoolLots(totalOpenLots - usedPoolLots));
        const allocLots = Math.min(Number(pos.lots || 0), freeLots);
        if (!(allocLots > 1e-6)) {
            return { success: false, code: 'POOL_QTY_EXCEEDED', error: `No unallocated ${cleanRole.toUpperCase()} qty free to pool.` };
        }

        if (cleanRole === 'sl') pos.sl = 0;
        else pos.tp = 0;
        pos.update_ts = now;
        if (st) {
            if (cleanRole === 'sl') { st.sl = 0; st.hide_sl = false; }
            else { st.tp = 0; st.hide_tp = false; }
            if (!st.hide_sl && !st.hide_tp) delete hot.stealthTargets[String(pos.ticket)];
        }
        if (cleanRole === 'sl' && hot.dynRules && hot.dynRules[String(pos.ticket)]) {
            delete hot.dynRules[String(pos.ticket)];
        }

        const mtId = `POOL_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
        const mt = {
            id: mtId,
            account_id: acc.id,
            scope: sc,
            symbol: cSym,
            role: cleanRole,
            side: String(pos.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
            price: px,
            lots: allocLots,
            isPoolExit: true,
            pinnedTickets: [],
            tickets: [Number(pos.ticket)],
            dynSl: resolvedDyn,
            avgSuggestedPrice: px,
            hideTarget: isHidden,
            created_at: now,
            updated_at: now
        };
        this._syncPoolEntryCoverage(hot, mt);
        hot.mergedTargets[mtId] = mt;
        this._persistHot(hot.scopeKey, 'pool_exit_convert');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, mergedTarget: { ...mt } };
    };

    engine._executeMergedTargetClose = function (acc, sc, hot, targetPositions, exitPrice, reason, ts, iso, extraCloseOpts = null) {
        if (!acc || !hot || !Array.isArray(targetPositions) || targetPositions.length === 0) return;
        const firstPos = targetPositions[0];
        const synthMt = {
            id: `LEGACY_${Date.now()}`,
            symbol: firstPos.symbol,
            side: firstPos.type,
            role: extraCloseOpts?.hitTarget || 'tp',
            price: exitPrice,
            isPoolExit: false,
            tickets: targetPositions.map(p => Number(p.ticket)),
            lots: targetPositions.reduce((s, p) => s + Number(p.lots || 0), 0)
        };
        this._executePoolExitClose(acc, sc, hot, synthMt, exitPrice, reason, ts, iso, extraCloseOpts, null);
    };

    engine.getMergedTargets = function (symbol = null, accountId = null, scopeOverride = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return [];
        const sc = scopeOverride || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.mergedTargets = hot.mergedTargets || {};
        const cSym = symbol ? cleanSym(symbol) : null;
        const posByTicket = new Map((hot.positions || []).map(p => [Number(p.ticket), p]));
        const out = [];
        for (const mt of Object.values(hot.mergedTargets)) {
            if (!mt || (cSym && cleanSym(mt.symbol) !== cSym)) continue;
            this._syncPoolEntryCoverage(hot, mt);
            if (mt.isPoolExit) {
                if (!(Number(mt.lots || 0) > 1e-6) || (mt.tickets || []).length === 0) continue;
                out.push({ ...mt, tickets: mt.tickets.slice(), allocations: Array.isArray(mt.allocations) ? mt.allocations.slice() : [], lots: Number(mt.lots) });
            } else {
                const validTickets = (mt.tickets || []).map(Number).filter(t => posByTicket.has(t));
                if (validTickets.length === 0) continue;
                const totalLots = _roundPoolLots(validTickets.reduce((s, t) => s + Number(posByTicket.get(t)?.lots || 0), 0));
                out.push({ ...mt, tickets: validTickets, lots: totalLots });
            }
        }
        return out;
    };

    engine.setMergedTarget = function ({ id = null, symbol, role = 'tp', price, tickets = [], lots = null, pinnedTickets = undefined, dynSl = undefined, isPoolExit = undefined, avgSuggestedPrice = null, hideTarget = false, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        if (this.getExecutionMode(acc.id) !== 'hybrid') return { success: false, error: 'Merged TP/SL is only available in Hybrid mode' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.mergedTargets = hot.mergedTargets || {};
        const cSym = cleanSym(symbol || '');
        const cleanRole = String(role || 'tp').toLowerCase() === 'sl' ? 'sl' : 'tp';
        const px = Number(price || 0);
        if (!(px > 0)) return { success: false, error: 'Valid target price required' };
        const uniqReq = Array.from(new Set((tickets || []).map(Number).filter(Number.isFinite)));
        const matchedPos = (hot.positions || []).filter(p => uniqReq.includes(Number(p.ticket)) && cleanSym(p.symbol) === cSym);
        if (Boolean(isPoolExit) || (lots != null && Number(lots) > 0 && uniqReq.length <= 1)) {
            if (id && hot.mergedTargets[String(id)]) {
                return this.modifyMergedTarget({ id, price: px, lots, pinnedTickets, dynSl, hideTarget, accountId: acc.id });
            }
            return this.createPoolExit({ symbol: cSym, role: cleanRole, price: px, lots, pinnedTickets: pinnedTickets ?? uniqReq, dynSl, hideTarget, avgSuggestedPrice, accountId: acc.id });
        }
        if (matchedPos.length < 2 && !id) return { success: false, error: 'Select at least 2 open positions to merge' };
        if (matchedPos.length === 0) {
            if (id) return this.deleteMergedTarget({ id, accountId: acc.id });
            return { success: false, error: 'No matching open positions' };
        }
        if (id && matchedPos.length === 1 && hot.mergedTargets[String(id)] && !hot.mergedTargets[String(id)].isPoolExit) {
            const prevMt = hot.mergedTargets[String(id)];
            prevMt.price = px;
            return this.splitMergedTarget({ id, keepTarget: true, accountId: acc.id });
        }
        const side = String(matchedPos[0].type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const sameSidePos = matchedPos.filter(p => String(p.type || '').toUpperCase() === side);
        const finalTickets = sameSidePos.map(p => Number(p.ticket));
        const finalTicketSet = new Set(finalTickets);
        const totalLots = _roundPoolLots(sameSidePos.reduce((s, p) => s + Number(p.lots || 0), 0));
        for (const [oldId, oldMt] of Object.entries(hot.mergedTargets)) {
            if (!oldMt || oldMt.role !== cleanRole || cleanSym(oldMt.symbol) !== cSym) continue;
            if (id && oldId === String(id)) continue;
            if (oldMt.isPoolExit) {
                this._syncPoolEntryCoverage(hot, oldMt);
                const absorbedLots = _roundPoolLots((oldMt.allocations || [])
                    .filter(a => finalTicketSet.has(Number(a.ticket)))
                    .reduce((s, a) => s + Number(a.lots || 0), 0));
                if (absorbedLots > 1e-6) {
                    oldMt.lots = _roundPoolLots(Number(oldMt.lots || 0) - absorbedLots);
                    if (!(oldMt.lots > 1e-6)) delete hot.mergedTargets[oldId];
                    else this._syncPoolEntryCoverage(hot, oldMt);
                }
                continue;
            }
            oldMt.tickets = (oldMt.tickets || []).filter(t => !finalTicketSet.has(Number(t)));
            if (oldMt.tickets.length === 0) delete hot.mergedTargets[oldId];
            else oldMt.lots = _roundPoolLots(oldMt.tickets.reduce((s, t) => {
                const pp = (hot.positions || []).find(x => Number(x.ticket) === Number(t));
                return s + Number(pp?.lots || 0);
            }, 0));
        }
        const now = Date.now();
        for (const pos of sameSidePos) {
            if (cleanRole === 'sl') pos.sl = 0;
            else pos.tp = 0;
            pos.update_ts = now;
            if (hot.stealthTargets && hot.stealthTargets[String(pos.ticket)]) {
                const st = hot.stealthTargets[String(pos.ticket)];
                if (cleanRole === 'sl') { st.sl = 0; st.hide_sl = false; }
                else { st.tp = 0; st.hide_tp = false; }
                if (!st.hide_sl && !st.hide_tp) delete hot.stealthTargets[String(pos.ticket)];
            }
        }
        const mtId = id ? String(id) : `MT_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
        const prev = hot.mergedTargets[mtId];
        const mt = {
            id: mtId,
            account_id: acc.id,
            scope: sc,
            symbol: cSym,
            role: cleanRole,
            side,
            price: px,
            tickets: finalTickets,
            lots: totalLots,
            isPoolExit: Boolean(prev?.isPoolExit),
            pinnedTickets: pinnedTickets !== undefined ? pinnedTickets : (prev?.pinnedTickets || []),
            dynSl: dynSl !== undefined ? dynSl : (prev?.dynSl || null),
            avgSuggestedPrice: Number(avgSuggestedPrice || prev?.avgSuggestedPrice || px),
            hideTarget: Boolean(hideTarget),
            created_at: prev?.created_at || now,
            updated_at: now
        };
        hot.mergedTargets[mtId] = mt;
        this._persistHot(hot.scopeKey, 'merged_target');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, mergedTarget: { ...mt } };
    };

    engine.modifyMergedTarget = function ({ id, price, lots = undefined, pinnedTickets = undefined, dynSl = undefined, hideTarget, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const mt = hot.mergedTargets && hot.mergedTargets[String(id)];
        if (!mt) return { success: false, error: 'Merged target not found' };
        if (lots != null && Number(lots) > 0) {
            const newL = _roundPoolLots(Number(lots));
            const sum = this.getExitPoolSummary(mt.symbol, acc.id);
            const rKey = mt.role === 'sl' ? 'sl' : 'tp';
            const otherAlloc = _roundPoolLots(Math.max(0, sum[rKey].allocatedLots - Number(mt.lots || 0)));
            if (newL + otherAlloc > sum.totalOpenLots + 1e-6) {
                return {
                    success: false,
                    code: 'POOL_QTY_EXCEEDED',
                    remainingFreeLots: Math.max(0, _roundPoolLots(sum.totalOpenLots - otherAlloc)),
                    totalOpenLots: sum.totalOpenLots,
                    error: `Max ${Math.max(0, _roundPoolLots(sum.totalOpenLots - otherAlloc))} lots available on this exit`
                };
            }
            mt.isPoolExit = true;
            mt.lots = newL;
        }
        if (price != null && Number(price) > 0) mt.price = Number(price);
        if (pinnedTickets !== undefined) {
            mt.isPoolExit = true;
            mt.pinnedTickets = Array.isArray(pinnedTickets) ? pinnedTickets.map(Number).filter(Number.isFinite) : [];
        }
        if (dynSl !== undefined) mt.dynSl = dynSl ? { ...dynSl } : null;
        if (hideTarget !== undefined) mt.hideTarget = Boolean(hideTarget);
        mt.updated_at = Date.now();
        this._syncPoolEntryCoverage(hot, mt);
        this._persistHot(hot.scopeKey, 'merged_target_mod');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, mergedTarget: { ...mt } };
    };

    engine.deleteMergedTarget = function ({ id, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        if (hot.mergedTargets && hot.mergedTargets[String(id)]) {
            delete hot.mergedTargets[String(id)];
            this._persistHot(hot.scopeKey, 'merged_target_del');
            try {
                const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
                if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                    uiNow.syncNativeChartLines?.();
                    requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
                }
            } catch (_) {}
        }
        return { success: true };
    };

    const _restoreIndividualTargetFromMt = (hot, pos, mt) => {
        if (!pos || !mt || !(Number(mt.price) > 0)) return;
        const px = Number(mt.price);
        if (mt.role === 'sl') pos.sl = mt.hideTarget ? 0 : px;
        else pos.tp = mt.hideTarget ? 0 : px;
        pos.update_ts = Date.now();
        if (mt.hideTarget) {
            hot.stealthTargets = hot.stealthTargets || {};
            const st = hot.stealthTargets[String(pos.ticket)] || { hide_tp: false, tp: 0, hide_sl: false, sl: 0 };
            if (mt.role === 'sl') { st.hide_sl = true; st.sl = px; pos.sl = 0; }
            else { st.hide_tp = true; st.tp = px; pos.tp = 0; }
            hot.stealthTargets[String(pos.ticket)] = st;
        }
    };

    engine.detachTicketFromMergedTarget = function ({ id, ticket, keepTarget = true, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const mt = hot.mergedTargets && hot.mergedTargets[String(id)];
        if (!mt) return { success: false, error: 'Merged target not found' };
        const tNum = Number(ticket);
        const detPos = (hot.positions || []).find(p => Number(p.ticket) === tNum);
        if (keepTarget && detPos) _restoreIndividualTargetFromMt(hot, detPos, mt);
        const remaining = (mt.tickets || []).map(Number).filter(t => t !== tNum && (hot.positions || []).some(p => Number(p.ticket) === t));
        let unmerged = false;
        let updatedMt = null;
        if (mt.isPoolExit) {
            if (Array.isArray(mt.pinnedTickets)) mt.pinnedTickets = mt.pinnedTickets.map(Number).filter(t => t !== tNum);
            const detLots = detPos ? Number(detPos.lots || 0) : 0;
            mt.lots = _roundPoolLots(Math.max(0, Number(mt.lots || 0) - detLots));
            if (!(mt.lots > 1e-6)) {
                unmerged = true;
                delete hot.mergedTargets[String(id)];
            } else {
                mt.updated_at = Date.now();
                this._syncPoolEntryCoverage(hot, mt);
                updatedMt = { ...mt };
            }
        } else if (remaining.length <= 1) {
            unmerged = true;
            if (remaining.length === 1 && keepTarget) {
                const remPos = (hot.positions || []).find(p => Number(p.ticket) === remaining[0]);
                if (remPos) _restoreIndividualTargetFromMt(hot, remPos, mt);
            }
            delete hot.mergedTargets[String(id)];
        } else {
            mt.tickets = remaining;
            mt.lots = _roundPoolLots(remaining.reduce((s, t) => {
                const p = (hot.positions || []).find(x => Number(x.ticket) === t);
                return s + Number(p?.lots || 0);
            }, 0));
            mt.updated_at = Date.now();
            updatedMt = { ...mt };
        }
        this._persistHot(hot.scopeKey, 'merged_target_detach');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, unmerged, mergedTarget: updatedMt };
    };

    engine.splitMergedTarget = function ({ id, keepTarget = true, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const mt = hot.mergedTargets && hot.mergedTargets[String(id)];
        if (!mt) return { success: false, error: 'Merged target not found' };
        if (keepTarget) {
            const tSet = new Set((mt.tickets || []).map(Number));
            for (const p of (hot.positions || [])) {
                if (tSet.has(Number(p.ticket))) _restoreIndividualTargetFromMt(hot, p, mt);
            }
        }
        delete hot.mergedTargets[String(id)];
        this._persistHot(hot.scopeKey, 'merged_target_split');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine?.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                uiNow.syncNativeChartLines?.();
                requestAnimationFrame?.(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
            }
        } catch (_) {}
        return { success: true, unmerged: true };
    };

    engine.closeMergedTarget = function ({ id, closePrice = null, accountId = null } = {}) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const mt = hot.mergedTargets && hot.mergedTargets[String(id)];
        if (!mt) return { success: false, error: 'Merged target not found' };
        const quote = this._lastQuotesBySym && this._lastQuotesBySym[cleanSym(mt.symbol)];
        const fillPx = Number(closePrice) > 0
            ? Number(closePrice)
            : (mt.side === 'BUY' ? Number(quote?.bid || mt.price) : Number(quote?.ask || mt.price));
        const { ts, iso } = this._nowIso();
        const reasonLabel = mt.role === 'sl' ? 'Merged Stop Loss' : 'Merged Take Profit';
        const closedCount = this._executePoolExitClose(acc, sc, hot, mt, fillPx, reasonLabel, ts, iso, {
            hitTarget: mt.role === 'sl' ? 'sl' : 'tp',
            exitOrderType: mt.role === 'sl' ? 'MERGED SL (MKT)' : 'MERGED TP (MKT)',
            exitRequestedPrice: Number(mt.price || fillPx)
        });
        if (!closedCount) {
            this._persistHot(hot.scopeKey, 'merged_target_empty');
            return { success: false, error: 'No open positions covered by exit' };
        }
        this._persistHot(hot.scopeKey, 'merged_target_close');
        return { success: true, closedCount, price: fillPx };
    };

    engine.getOrderLog = function (accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        const hot = this._ensureScopeHot(accId, sc);
        return Array.isArray(hot.orderLog) ? hot.orderLog : [];
    };

    engine.getFillLog = function (accountId = null, scope = null) {
        const accId = accountId || this.getTabAccountId();
        const sc = scope || this.getActiveScope(accId);
        const hot = this._ensureScopeHot(accId, sc);
        return Array.isArray(hot.fillLog) ? hot.fillLog : [];
    };

    engine._recordOrderEvent = function (hot, ordEv) {
        if (!hot) return;
        if (!Array.isArray(hot.orderLog)) hot.orderLog = [];
        const oid = String(ordEv.id || ordEv.ticket || '');
        const ordEvTs = Number(ordEv.ts || Date.now());
        const rec = {
            id: oid,
            id_fyers: String(ordEv.id_fyers || oid),
            ticket: Number(ordEv.ticket || oid) || oid,
            account_id: hot.accountId,
            symbol: ordEv.rawSymbol || ordEv.symbol,
            side: String(ordEv.side || '').toUpperCase() === 'SELL' ? -1 : 1,
            orderType: ordEv.orderType || `${String(ordEv.side || 'BUY').toUpperCase()} MARKET`,
            productType: ordEv.productType || 'INTRADAY',
            qty: Number(ordEv.qty || 0),
            filledQty: Number(ordEv.filledQty || 0),
            tradedQty: Number(ordEv.tradedQty ?? ordEv.filledQty ?? 0),
            remainingQuantity: Number(ordEv.remainingQuantity || 0),
            limitPrice: Number(ordEv.limitPrice || 0),
            stopPrice: Number(ordEv.stopPrice || 0),
            askedPrice: Number(ordEv.askedPrice || ordEv.requestedPrice || ordEv.limitPrice || ordEv.stopPrice || 0),
            tradedPrice: Number(ordEv.tradedPrice || 0),
            statusCode: Number(ordEv.statusCode != null ? ordEv.statusCode : 6),
            status: ordEv.status || 'Pending',
            message: ordEv.message || '',
            ordSource: ordEv.ordSource || ordEv.orderTag || (hot.scope === 'replay' ? 'Paper Replay' : 'Paper'),
            orderTag: ordEv.orderTag || (hot.scope === 'replay' ? 'Paper Replay' : 'Paper'),
            ts: ordEvTs,
            time: ordEvTs,
            orderDateTime: ordEv.orderDateTime || new Date(ordEvTs).toISOString(),
            update_ts: ordEvTs
        };
        const idx = hot.orderLog.findIndex(x => String(x.id) === oid);
        if (idx >= 0) hot.orderLog[idx] = rec;
        else hot.orderLog.unshift(rec);
        if (hot.orderLog.length > 250) hot.orderLog.length = 250;
    };

    engine._recordFillEvent = function (hot, fillEv) {
        if (!hot) return;
        if (!Array.isArray(hot.fillLog)) hot.fillLog = [];
        const rec = {
            tradeNumber: String(fillEv.tradeNumber || fillEv.ticket || Date.now()),
            orderNumber: String(fillEv.orderNumber || fillEv.ticket || ''),
            symbol: fillEv.rawSymbol || fillEv.symbol,
            type: String(fillEv.side || fillEv.type || 'BUY').toUpperCase(),
            side: String(fillEv.side || fillEv.type || 'BUY').toUpperCase() === 'SELL' ? -1 : 1,
            productType: fillEv.productType || 'INTRADAY',
            tradedQty: Number(fillEv.qty || fillEv.lots || 0),
            lots: Number(fillEv.lots || 0),
            tradePrice: Number(fillEv.price || 0),
            askedPrice: Number(fillEv.askedPrice || fillEv.requestedPrice || fillEv.price || 0),
            orderType: String(fillEv.orderType || ''),
            reason: String(fillEv.reason || ''),
            hitTarget: String(fillEv.hitTarget || ''),
            tradeValue: Math.round(Number(fillEv.qty || fillEv.lots || 0) * Number(fillEv.price || 0) * 100) / 100,
            charges: Number(fillEv.charges || 0),
            chargesBreakdown: fillEv.chargesBreakdown || null,
            ts: Number(fillEv.ts || Date.now()),
            time: Number(fillEv.ts || Date.now()),
            orderDateTime: fillEv.iso || new Date(Number(fillEv.ts || Date.now())).toISOString(),
            _estCharge: Number(fillEv.charges || 0),
            _orderChargeBrk: fillEv.chargesBreakdown || null
        };
        hot.fillLog.unshift(rec);
        if (hot.fillLog.length > 350) hot.fillLog.length = 350;
        return rec;
    };

    engine._syncReduceOnlyOrdersForScope = function (hot, symClean, remainingPos = null, excludeTicket = null) {
        if (!hot || !Array.isArray(hot.orders)) return;
        const nextOrds = [];
        const openSymPos = (hot.positions || []).filter(p =>
            p &&
            cleanSym(p.symbol) === symClean &&
            Number(p.lots || 0) > 1e-6 &&
            (excludeTicket == null || Number(p.ticket) !== Number(excludeTicket))
        );
        const remLotsFallback = (remainingPos && Number(remainingPos.lots) > 1e-6) ? Number(remainingPos.lots) : 0;
        const posSideFallback = remainingPos ? String(remainingPos.type || '').toUpperCase() : '';
        const bucketMap = new Map();
        for (const o of hot.orders) {
            if (!o || !o.reduceOnly || cleanSym(o.symbol) !== symClean) {
                nextOrds.push(o);
                continue;
            }
            const oSide = String(o.type || '').toUpperCase().startsWith('BUY') ? 'BUY' : 'SELL';
            const oppOpen = openSymPos.filter(p => String(p.type || '').toUpperCase() !== oSide);
            let bucketKey = '';
            let capLots = 0;
            if (!o._netUnpackedScope && o.netParentTicket && openSymPos.length > 0) {
                const parent = oppOpen.find(p => Number(p.ticket) === Number(o.netParentTicket));
                if (parent) {
                    bucketKey = `p:${parent.ticket}:${o.netExitRole || 'other'}`;
                    capLots = Number(parent.lots || 0);
                } else if (remainingPos && Number(remainingPos.ticket) === Number(o.netParentTicket) && posSideFallback !== oSide && remLotsFallback > 1e-6) {
                    bucketKey = `p:${remainingPos.ticket}:${o.netExitRole || 'other'}`;
                    capLots = remLotsFallback;
                }
            } else if (oppOpen.length > 0) {
                bucketKey = `s:${oSide}:${o.netExitRole || 'other'}`;
                capLots = oppOpen.reduce((s, p) => s + Number(p.lots || 0), 0);
            } else if (remLotsFallback > 1e-6 && posSideFallback && oSide !== posSideFallback) {
                bucketKey = `f:${o.netExitRole || 'other'}`;
                capLots = remLotsFallback;
            }

            if (!(capLots > 1e-6) || !bucketKey) {
                if (hot.stealthTargets) delete hot.stealthTargets[String(o.ticket)];
                if (hot.dynRules) delete hot.dynRules[String(o.ticket)];
                continue;
            }
            if (!bucketMap.has(bucketKey)) bucketMap.set(bucketKey, { cap: capLots, orders: [] });
            bucketMap.get(bucketKey).orders.push(o);
        }
        for (const { cap: initCap, orders } of bucketMap.values()) {
            let cap = initCap;
            for (const o of orders) {
                if (cap <= 1e-6) {
                    if (hot.stealthTargets) delete hot.stealthTargets[String(o.ticket)];
                    if (hot.dynRules) delete hot.dynRules[String(o.ticket)];
                    continue;
                }
                const useLots = Math.min(Number(o.lots || 0), cap);
                if (useLots > 1e-6) {
                    o.lots = Math.round(useLots * 1e6) / 1e6;
                    cap = Math.round((cap - o.lots) * 1e6) / 1e6;
                    nextOrds.push(o);
                }
            }
        }
        hot.orders = nextOrds;
    };

    engine._executeReduceOnlyCloseOnScope = function (accountId, scope, hot, { ticket, symbol, rawSymbol, sideU, lots, price, requestedPrice = 0, orderType = '', hitTarget = '', ts, iso, comment, _closeReason, netParentTicket = null, _netUnpackedScope = '' }) {
        const acc = this.getAccountById(accountId);
        const spec = this.getSymbolSpec(symbol, accountId);
        const feedCtx = this.getUnderlyingFeedContext(rawSymbol || symbol);
        const cSym = cleanSym(symbol);
        const rawSym = feedCtx.rawSymbol || rawSymbol || symbol;
        const contractSize = Number(spec.contractSize || 1);
        const feeMode = String((acc && acc.feeMode) || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        const px = Number(price || 0);
        const exitAsked = Number(requestedPrice || px);
        const cReasonLower = String(_closeReason || comment || '').toLowerCase();
        const exitHitTarget = hitTarget || (cReasonLower.includes('tp') || cReasonLower.includes('take profit') ? 'tp' : (cReasonLower.includes('sl') || cReasonLower.includes('stop loss') ? 'sl' : ''));
        const exitOrdType = String(orderType || (exitHitTarget === 'tp' ? 'SPLIT TP (LMT)' : (exitHitTarget === 'sl' ? 'SPLIT SL (STP)' : 'REDUCE LIMIT')));
        const finalTicket = ticket || (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);

        let candidates = (hot.positions || []).filter(p =>
            p &&
            cleanSym(p.symbol) === cSym &&
            String(p.type || '').toUpperCase() !== sideU &&
            Number(p.lots || 0) > 1e-6 &&
            (!acc || acc.brokerBindMode !== 'strict_broker_server' || this._itemMatchesChartFeed(acc, p, feedCtx))
        );
        if (!_netUnpackedScope && netParentTicket) {
            candidates = candidates.filter(p => Number(p.ticket) === Number(netParentTicket));
        } else {
            candidates = candidates.slice().sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0));
        }

        let remToClose = Number(lots || 0);
        let closedTotal = 0;
        let lastAffectedPos = null;
        for (const p of candidates) {
            if (!(remToClose > 1e-6)) break;
            const curLots = Number(p.lots || 0);
            if (!(curLots > 1e-6)) continue;
            const takeLots = Math.min(curLots, remToClose);
            const reason = _closeReason || comment || 'Split Target';
            if (takeLots < curLots - 1e-6) {
                const ratio = takeLots / curLots;
                const origCharges = p.entryCharges ? { ...p.entryCharges } : null;
                const partEntryCharges = (usesFyersFees && origCharges) ? this._scaleFyersCharges(origCharges, ratio) : null;
                const partComm = usesFyersFees
                    ? (partEntryCharges ? -Number(partEntryCharges.total || 0) : Math.round(Number(p.commission || 0) * ratio * 100) / 100)
                    : Math.round(Number(p.commission || 0) * ratio * 100) / 100;
                const partPnl = this._computePositionPnL({ ...p, lots: takeLots }, px, spec);
                const partPos = {
                    ...p,
                    lots: takeLots,
                    profit: partPnl.profit,
                    pips: partPnl.pips,
                    entryCharges: partEntryCharges,
                    commission: partComm
                };
                p.lots = Math.round((curLots - takeLots) * 1e6) / 1e6;
                if (origCharges) p.entryCharges = this._scaleFyersCharges(origCharges, 1 - ratio);
                p.commission = Math.round((Number(p.commission || 0) - partComm) * 100) / 100;
                p.margin = this._computeMargin(p.symbol, p.lots, p.open_price, spec);
                p.current_price = px;
                const remPnl = this._computePositionPnL(p, px, spec);
                p.profit = remPnl.profit;
                p.pips = remPnl.pips;
                if (hot.mergedTargets) {
                    for (const mt of Object.values(hot.mergedTargets)) {
                        if (mt && Array.isArray(mt.tickets) && mt.tickets.includes(Number(p.ticket))) {
                            mt.lots = (hot.positions || []).filter(hp => mt.tickets.includes(Number(hp.ticket))).reduce((s, hp) => s + Number(hp.lots || 0), 0);
                        }
                    }
                }
                this._finalizeClose(accountId, scope, hot, partPos, px, reason, ts, iso, {
                    preserveTicketMeta: true,
                    skipMergedPrune: true,
                    exitOrderType: exitOrdType,
                    exitRequestedPrice: exitAsked,
                    hitTarget: exitHitTarget,
                    overrideTp: exitHitTarget === 'tp' && exitAsked > 0 ? exitAsked : undefined,
                    overrideSl: exitHitTarget === 'sl' && exitAsked > 0 ? exitAsked : undefined
                });
                lastAffectedPos = p;
            } else {
                const pIdx = (hot.positions || []).indexOf(p);
                if (pIdx >= 0) hot.positions.splice(pIdx, 1);
                const fullPnl = this._computePositionPnL(p, px, spec);
                p.profit = fullPnl.profit;
                p.pips = fullPnl.pips;
                this._finalizeClose(accountId, scope, hot, p, px, reason, ts, iso, {
                    exitOrderType: exitOrdType,
                    exitRequestedPrice: exitAsked,
                    hitTarget: exitHitTarget,
                    overrideTp: exitHitTarget === 'tp' && exitAsked > 0 ? exitAsked : undefined,
                    overrideSl: exitHitTarget === 'sl' && exitAsked > 0 ? exitAsked : undefined
                });
                lastAffectedPos = p;
            }
            closedTotal = Math.round((closedTotal + takeLots) * 1e6) / 1e6;
            remToClose = Math.round((remToClose - takeLots) * 1e6) / 1e6;
        }
        if (closedTotal > 1e-6) {
            const qtyUnits = Math.round(closedTotal * contractSize * 1e6) / 1e6;
            this._recordOrderEvent(hot, {
                id: String(finalTicket),
                ticket: finalTicket,
                symbol: cSym,
                rawSymbol: rawSym,
                side: sideU,
                orderType: `${sideU} REDUCE`,
                qty: qtyUnits,
                filledQty: qtyUnits,
                remainingQuantity: 0,
                tradedPrice: px,
                statusCode: 2,
                status: 'Filled',
                message: _closeReason || comment || 'Split Target Executed',
                ts,
                orderDateTime: iso
            });
            this._syncReduceOnlyOrdersForScope(hot, cSym, null);
        }
        return lastAffectedPos || { ticket: finalTicket, symbol: cSym, closed: true, reduceOnly: true };
    };

    engine._normalizeOrderMethodLabel = function (rawType = '', sideU = '') {
        let s = String(rawType || '').trim().toUpperCase();
        if (!s) return 'MARKET';
        s = s.replace(/_/g, ' ');
        if (sideU && s.startsWith(sideU + ' ')) s = s.slice(sideU.length + 1).trim();
        if (s === 'BUY' || s === 'SELL' || s === 'MKT') return 'MARKET';
        if (s === 'EXACT_LIMIT' || s === 'EXACT LIMIT') return 'EXACT LIMIT';
        if (s === 'STOP_LIMIT' || s === 'STOP LIMIT') return 'STOP LIMIT';
        return s;
    };

    engine._executeFillOnScope = function (accountId, scope, hot, { ticket, symbol, rawSymbol, type, lots, price, requestedPrice = 0, orderType = '', hitTarget = '', _exitMeta = null, sl, tp, hideSl = false, hideTp = false, comment, ts, iso, entryTimeframe, productType, ownerTabId = null, _closeReason = null, _reduceOnly = false, netParentTicket = null, _netUnpackedScope = '' }) {
        const effOwnerTabId = ownerTabId || this.getTabId();
        const acc = this.getAccountById(accountId);
        const spec = this.getSymbolSpec(symbol, accountId);
        const feedCtx = this.getUnderlyingFeedContext(rawSymbol || symbol);
        const feeMode = String((acc && acc.feeMode) || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        const execMode = this.getExecutionMode(accountId);
        const sideU = String(type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const ordMethodNorm = this._normalizeOrderMethodLabel(orderType || (comment && comment.includes('Limit') ? 'LIMIT' : 'MARKET'), sideU);
        const reqPxNum = Number(requestedPrice || (_exitMeta && _exitMeta.exitRequestedPrice) || price || 0);
        const cSym = cleanSym(symbol);
        const rawSym = feedCtx.rawSymbol || rawSymbol || symbol;
        const contractSize = Number(spec.contractSize || 1);
        const finalTicket = ticket || (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
        const hasLegacyFyersPos = Boolean(_closeReason) && (hot.positions || []).some(p =>
            p && cleanSym(p.symbol) === cSym && String(p.executionMode || '').toLowerCase() === 'fyers' &&
            (!acc || acc.brokerBindMode !== 'strict_broker_server' || this._itemMatchesChartFeed(acc, p, feedCtx))
        );

        if (execMode === 'fyers' || hasLegacyFyersPos) {
            const qtyUnits = Number(lots || 0) * contractSize;
            const px = Number(price || 0);
            let legCharges = null;
            let legFee = 0;
            if (usesFyersFees) {
                legCharges = this._computeFyersTradeCharges({
                    symbol: cSym,
                    rawSymbol: rawSym,
                    qty: qtyUnits,
                    openPrice: px,
                    side: sideU,
                    plan: feeMode === 'fyers_prime' ? 'prime' : 'standard',
                    ts,
                    isExit: false
                });
                legFee = Number(legCharges?.total || 0);
            } else {
                legFee = Math.round(Number(lots || 0) * Number(spec.commissionPerLot || 0) * 100) / 100;
            }
            if (legFee > 0) {
                hot.balance = Math.round((Number(hot.balance) - legFee) * 100) / 100;
                dbStore.addLedger({
                    accountId, scope, symbol: cSym, ts, time: iso, kind: 'trade_charges',
                    amount: -legFee, balanceAfter: hot.balance,
                    note: `Order Charges ${sideU} ${lots} ${cSym} #${finalTicket}`
                }).catch(() => {});
            }

            const fillRec = this._recordFillEvent(hot, {
                ticket: finalTicket,
                tradeNumber: `${finalTicket}`,
                orderNumber: String(finalTicket),
                symbol: cSym,
                rawSymbol: rawSym,
                side: sideU,
                lots: Number(lots),
                qty: qtyUnits,
                price: px,
                askedPrice: reqPxNum || px,
                orderType: ordMethodNorm,
                reason: _closeReason || comment || '',
                hitTarget: hitTarget || (_exitMeta && _exitMeta.hitTarget) || '',
                charges: legFee,
                chargesBreakdown: legCharges,
                ts,
                iso
            });
            this._recordOrderEvent(hot, {
                id: String(finalTicket),
                ticket: finalTicket,
                symbol: cSym,
                rawSymbol: rawSym,
                side: sideU,
                orderType: `${sideU} ${ordMethodNorm}`,
                qty: qtyUnits,
                filledQty: qtyUnits,
                remainingQuantity: 0,
                askedPrice: reqPxNum || px,
                limitPrice: ordMethodNorm.includes('LIMIT') ? (reqPxNum || px) : 0,
                stopPrice: ordMethodNorm.includes('STOP') ? (reqPxNum || px) : 0,
                tradedPrice: px,
                statusCode: 2,
                status: 'Filled',
                message: _closeReason || comment || 'Paper Executed',
                ts,
                orderDateTime: iso
            });

            hot.positions = hot.positions || [];
            const matchIdx = hot.positions.findIndex(p =>
                cleanSym(p.symbol) === cSym &&
                (acc.brokerBindMode !== 'strict_broker_server' || this._itemMatchesChartFeed(acc, p, feedCtx))
            );

            // Case 1: No existing net position on symbol -> open fresh net position
            if (matchIdx === -1) {
                if (entryTimeframe) {
                    hot.entryTimeframes = hot.entryTimeframes || {};
                    hot.entryTimeframes[String(finalTicket)] = String(entryTimeframe);
                }
                const pos = {
                    ticket: finalTicket,
                    account_id: accountId,
                    scope,
                    executionMode: 'fyers',
                    productType: productType || 'INTRADAY',
                    symbol: cSym,
                    rawSymbol: rawSym,
                    type: sideU,
                    lots: Number(lots),
                    buyQty: sideU === 'BUY' ? qtyUnits : 0,
                    sellQty: sideU === 'SELL' ? qtyUnits : 0,
                    contractSize,
                    open_price: px,
                    entryOrderType: ordMethodNorm,
                    entryAskedPrice: reqPxNum || px,
                    entryExecPrice: px,
                    current_price: px,
                    sl: Number(sl || 0),
                    tp: Number(tp || 0),
                    profit: 0,
                    realized_profit: 0,
                    pips: 0,
                    commission: legFee > 0 ? -legFee : 0,
                    totalFeesPaid: legFee,
                    entryCharges: legCharges,
                    entryFills: [fillRec],
                    feeMode,
                    margin: this._computeMargin(symbol, lots, px, spec),
                    feedBroker: feedCtx.brokerKey,
                    feedServer: feedCtx.server,
                    entryTimeframe: entryTimeframe || null,
                    open_ts: ts,
                    update_ts: ts,
                    open_time: iso,
                    ownerTabId: effOwnerTabId,
                    comment: comment || (scope === 'replay' ? 'Replay Net Position' : 'Paper Net Position')
                };
                hot.positions.unshift(pos);
                return pos;
            }

            const pos = hot.positions[matchIdx];
            pos.entryFills = Array.isArray(pos.entryFills) ? pos.entryFills : [];
            pos.entryFills.push(fillRec);
            pos.totalFeesPaid = Math.round((Number(pos.totalFeesPaid || Math.abs(Math.min(0, Number(pos.commission || 0)))) + legFee) * 100) / 100;
            pos.commission = pos.totalFeesPaid > 0 ? -pos.totalFeesPaid : 0;
            pos.update_ts = ts;

            // Case 2: Same direction -> Average into merged net position (preserving distinct TP/SL levels as split reduce-only exit legs)
            if (pos.type === sideU) {
                const prevLots = Number(pos.lots || 0);
                const addLots = Number(lots || 0);
                const combLots = Math.round((prevLots + addLots) * 1e6) / 1e6;
                const posSt = hot.stealthTargets && hot.stealthTargets[String(pos.ticket)];
                const prevTp = (posSt && posSt.hide_tp && Number(posSt.tp) > 0) ? Number(posSt.tp) : Number(pos.tp || 0);
                const prevSl = (posSt && posSt.hide_sl && Number(posSt.sl) > 0) ? Number(posSt.sl) : Number(pos.sl || 0);
                const newTp = Number(tp || 0);
                const newSl = Number(sl || 0);
                hot.orders = hot.orders || [];
                const spawnSplitNetLeg = (legRole, legLots, legPx, legHide = false) => {
                    if (!(legLots > 1e-6) || !(legPx > 0)) return;
                    const oppSide = pos.type === 'BUY' ? 'SELL' : 'BUY';
                    const legType = legRole === 'tp' ? `${oppSide}_LIMIT` : `${oppSide}_STOP`;
                    const existingSame = hot.orders.find(o => o && o.reduceOnly && o.netExitRole === legRole && cleanSym(o.symbol) === cSym && Math.abs(Number(o.price || 0) - legPx) <= 1e-6);
                    if (existingSame) {
                        existingSame.lots = Math.round((Number(existingSame.lots || 0) + legLots) * 1e6) / 1e6;
                        if (legHide) {
                            if (legRole === 'tp') existingSame.hide_tp = true;
                            else existingSame.hide_sl = true;
                        }
                        return;
                    }
                    const legTicket = (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
                    hot.orders.push({
                        ticket: legTicket,
                        account_id: accountId,
                        scope,
                        ownerTabId: effOwnerTabId,
                        symbol: cSym,
                        rawSymbol: rawSym,
                        type: legType,
                        lots: Math.round(legLots * 1e6) / 1e6,
                        price: legPx,
                        sl: 0,
                        tp: 0,
                        hide_tp: legRole === 'tp' && Boolean(legHide),
                        hide_sl: legRole === 'sl' && Boolean(legHide),
                        reduceOnly: true,
                        netExitRole: legRole,
                        netParentTicket: pos.ticket,
                        entryTimeframe: entryTimeframe || pos.entryTimeframe || null,
                        feedBroker: feedCtx.brokerKey,
                        feedServer: feedCtx.server,
                        time: iso,
                        ts,
                        update_ts: ts,
                        comment: `Net ${legRole.toUpperCase()} (${legLots})`,
                    });
                };

                pos.open_price = combLots > 0 ? ((Number(pos.open_price) * prevLots) + (px * addLots)) / combLots : px;
                pos.lots = combLots;
                pos.buyQty = Number(pos.buyQty || 0) + (sideU === 'BUY' ? qtyUnits : 0);
                pos.sellQty = Number(pos.sellQty || 0) + (sideU === 'SELL' ? qtyUnits : 0);
                pos.current_price = px;
                const hasTpLegs = hot.orders.some(o => o && o.reduceOnly && o.netExitRole === 'tp' && cleanSym(o.symbol) === cSym);
                if (prevTp > 0 && newTp > 0 && Math.abs(prevTp - newTp) > 1e-6) {
                    spawnSplitNetLeg('tp', prevLots, prevTp, Boolean(posSt && posSt.hide_tp));
                    spawnSplitNetLeg('tp', addLots, newTp, Boolean(hideTp));
                    pos.tp = 0;
                    if (posSt) { posSt.hide_tp = false; posSt.tp = 0; }
                } else if (hasTpLegs && newTp > 0) {
                    spawnSplitNetLeg('tp', addLots, newTp, Boolean(hideTp));
                } else if (newTp > 0) {
                    pos.tp = newTp;
                }
                const hasSlLegs = hot.orders.some(o => o && o.reduceOnly && o.netExitRole === 'sl' && cleanSym(o.symbol) === cSym);
                if (prevSl > 0 && newSl > 0 && Math.abs(prevSl - newSl) > 1e-6) {
                    spawnSplitNetLeg('sl', prevLots, prevSl, Boolean(posSt && posSt.hide_sl));
                    spawnSplitNetLeg('sl', addLots, newSl, Boolean(hideSl));
                    pos.sl = 0;
                    if (posSt) { posSt.hide_sl = false; posSt.sl = 0; }
                } else if (hasSlLegs && newSl > 0) {
                    spawnSplitNetLeg('sl', addLots, newSl, Boolean(hideSl));
                } else if (newSl > 0) {
                    pos.sl = newSl;
                }
                if (posSt && !posSt.hide_sl && !posSt.hide_tp) delete hot.stealthTargets[String(pos.ticket)];
                pos.margin = this._computeMargin(symbol, pos.lots, pos.open_price, spec);
                const curPnl = this._computePositionPnL(pos, px, spec);
                pos.profit = curPnl.profit;
                pos.pips = curPnl.pips;
                return pos;
            }

            // Case 3: Opposite direction -> Reduce, Square-Off (0->0 Campaign), or Reversal Crossing 0
            const openLots = Number(pos.lots || 0);
            const inLots = Number(lots || 0);
            const closingLots = Math.min(openLots, inLots);
            const remPosLots = Math.round((openLots - closingLots) * 1e6) / 1e6;
            const excessLots = Math.round((inLots - closingLots) * 1e6) / 1e6;
            let closeExitFee = legFee;
            let closeExitBrk = legCharges;
            let revFee = 0;
            let revBrk = null;
            if (excessLots > 1e-6 && inLots > 0) {
                const wClose = closingLots / inLots;
                closeExitBrk = this._scaleFyersCharges(fillRec.chargesBreakdown || fillRec._orderChargeBrk, wClose);
                const rawCloseFee = (usesFyersFees && closeExitBrk)
                    ? Number(closeExitBrk.total || 0)
                    : (Math.round(legFee * wClose * 100) / 100);
                closeExitFee = Math.min(legFee, Math.max(0, Math.round(rawCloseFee * 100) / 100));
                revFee = Math.max(0, Math.round((legFee - closeExitFee) * 100) / 100);
                const origBrk = fillRec.chargesBreakdown || fillRec._orderChargeBrk;
                if (origBrk && closeExitBrk) {
                    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
                    revBrk = { ...origBrk };
                    for (const k of ['turnover', 'buyTurnover', 'sellTurnover', 'brokerage', 'transaction', 'stt', 'stamp', 'sebi', 'ipft', 'gst']) {
                        revBrk[k] = Math.max(0, r2(Number(origBrk[k] || 0) - Number(closeExitBrk[k] || 0)));
                    }
                    revBrk.total = revFee;
                }
                const splitCloseQty = Math.round(closingLots * contractSize * 1e6) / 1e6;
                pos.entryFills[pos.entryFills.length - 1] = {
                    ...fillRec,
                    lots: closingLots,
                    tradedQty: splitCloseQty,
                    tradeValue: Math.round(splitCloseQty * px * 100) / 100,
                    _origQty: qtyUnits,
                    _chargeWeight: wClose,
                    _splitReversal: true,
                    charges: closeExitFee,
                    _estCharge: closeExitFee,
                    chargesBreakdown: closeExitBrk,
                    _orderChargeBrk: closeExitBrk
                };
                pos.totalFeesPaid = Math.max(0, Math.round((Number(pos.totalFeesPaid || 0) - revFee) * 100) / 100);
                pos.commission = pos.totalFeesPaid > 0 ? -pos.totalFeesPaid : 0;
            }
            const diffPts = pos.type === 'BUY' ? (px - Number(pos.open_price)) : (Number(pos.open_price) - px);
            const realizedGross = Math.round((diffPts * closingLots * contractSize) * 100) / 100;
            pos.buyQty = Number(pos.buyQty || 0) + (sideU === 'BUY' ? (closingLots * contractSize) : 0);
            pos.sellQty = Number(pos.sellQty || 0) + (sideU === 'SELL' ? (closingLots * contractSize) : 0);
            pos.realized_profit = Math.round((Number(pos.realized_profit || 0) + realizedGross) * 100) / 100;
            hot.balance = Math.round((Number(hot.balance || 0) + realizedGross) * 100) / 100;

            if (Math.abs(realizedGross) >= 0.005) {
                dbStore.addLedger({
                    accountId, scope, symbol: cleanSym(pos.symbol), ts: ts + 1, time: iso, kind: 'trade_pnl',
                    amount: realizedGross, balanceAfter: hot.balance,
                    note: `${pos.type} Net Exit ${closingLots} ${pos.symbol} #${pos.ticket} @ ${px}`
                }).catch(() => {});
            }

            if (remPosLots > 1e-6) {
                // Partial reduction: net position remains open with reduced lots
                pos.lots = remPosLots;
                pos.current_price = px;
                pos.margin = this._computeMargin(symbol, pos.lots, pos.open_price, spec);
                const remPnl = this._computePositionPnL(pos, px, spec);
                pos.profit = remPnl.profit;
                pos.pips = remPnl.pips;
                this._syncReduceOnlyOrdersForScope(hot, cSym, pos);
                return pos;
            }

            // Net position reached 0! Close campaign completely into History & P&L
            const netStSnap = (hot.stealthTargets && hot.stealthTargets[String(pos.ticket)]) ? { ...hot.stealthTargets[String(pos.ticket)] } : null;
            const netDynSnap = (hot.dynRules && hot.dynRules[String(pos.ticket)]) ? { ...hot.dynRules[String(pos.ticket)] } : null;
            const netClosedSl = Number((_exitMeta && _exitMeta.overrideSl) || (netStSnap && netStSnap.hide_sl && Number(netStSnap.sl) > 0 ? netStSnap.sl : pos.sl) || 0);
            const netClosedTp = Number((_exitMeta && _exitMeta.overrideTp) || (netStSnap && netStSnap.hide_tp && Number(netStSnap.tp) > 0 ? netStSnap.tp : pos.tp) || 0);
            const netClosedDynSl = Number((_exitMeta && _exitMeta.dynSl) || (netDynSnap && netDynSnap.trigger_price) || 0);
            const netStealthSl = Boolean((_exitMeta && _exitMeta.stealthSl) || (netStSnap && netStSnap.hide_sl && Number(netStSnap.sl) > 0));
            const netStealthTp = Boolean((_exitMeta && _exitMeta.stealthTp) || (netStSnap && netStSnap.hide_tp && Number(netStSnap.tp) > 0));
            const netReasonStr = _closeReason || (excessLots > 1e-6 ? 'Reversed @ 0' : 'Squared Off (0→0)');
            const netRLower = String(netReasonStr).toLowerCase();
            const netHitTarget = hitTarget || (_exitMeta && _exitMeta.hitTarget) || (netRLower.includes('dynamic sl') ? 'dyn_sl' : (netRLower.includes('take profit') || netRLower.includes('stealth tp') || netRLower.includes('split tp') ? 'tp' : (netRLower.includes('stop loss') || netRLower.includes('stealth sl') || netRLower.includes('split sl') ? 'sl' : '')));
            hot.positions.splice(matchIdx, 1);
            if (hot.stealthTargets) delete hot.stealthTargets[String(pos.ticket)];
            if (hot.dynRules) delete hot.dynRules[String(pos.ticket)];
            this._syncReduceOnlyOrdersForScope(hot, cSym, null);
            const campGross = Number(pos.realized_profit || 0);
            const campFees = Number(pos.totalFeesPaid || 0);
            const campNet = Math.round((campGross - campFees) * 100) / 100;
            const paperFills = (pos.entryFills || []).slice();
            const paperOrdLegs = this._buildPaperOrderLegs(paperFills);
            const entryFillsArr = paperFills.filter(f => f && String(f.type || '').toUpperCase() === String(pos.type || '').toUpperCase());
            const exitFillsArr = paperFills.filter(f => f && String(f.type || '').toUpperCase() !== String(pos.type || '').toUpperCase());
            const entryTypesSet = Array.from(new Set(entryFillsArr.map(f => String(f.orderType || '')).filter(Boolean)));
            const campEntryOrderType = entryTypesSet.length ? entryTypesSet.join(' + ') : (pos.entryOrderType || 'MARKET');
            const eAskSum = entryFillsArr.reduce((s, f) => s + Number(f.askedPrice || f.tradePrice || 0) * Number(f.lots || 0), 0);
            const eLotSum = entryFillsArr.reduce((s, f) => s + Number(f.lots || 0), 0);
            const campEntryAskedPx = eLotSum > 1e-8 ? (eAskSum / eLotSum) : Number(pos.entryAskedPrice || pos.open_price || 0);
            const campExitOrderType = String((_exitMeta && _exitMeta.exitOrderType) || ordMethodNorm || (excessLots > 1e-6 ? 'REVERSAL' : 'MARKET CLOSE'));
            const campExitAskedPx = Number((_exitMeta && _exitMeta.exitRequestedPrice) || reqPxNum || px);
            // Combine charges breakdown across order legs (plus entry vs exit sub-totals)
            const mergeBrkList = (items) => {
                let accB = null;
                for (const fl of items) {
                    const b = fl && (fl._orderChargeBrk || fl.chargesBreakdown);
                    if (!b) continue;
                    if (!accB) accB = { ...b };
                    else {
                        for (const k of ['turnover', 'buyTurnover', 'sellTurnover', 'brokerage', 'transaction', 'stt', 'stamp', 'sebi', 'ipft', 'gst', 'total']) {
                            accB[k] = Math.round((Number(accB[k] || 0) + Number(b[k] || 0)) * 100) / 100;
                        }
                    }
                }
                return accB;
            };
            const combinedBrk = mergeBrkList(paperOrdLegs.length ? paperOrdLegs : paperFills);
            const campEntryCharges = mergeBrkList(entryFillsArr);
            const campExitCharges = mergeBrkList(exitFillsArr);
            const totalEntryLots = entryFillsArr.reduce((s, f) => s + Number(f.lots || 0), 0) || openLots;
            const row = {
                accountId,
                scope,
                ticket: pos.ticket,
                campaignId: `paper_net_${pos.ticket}_${ts}`,
                isCampaign: true,
                executionMode: 'fyers',
                feeMode,
                productType: pos.productType || 'INTRADAY',
                symbol: pos.symbol,
                rawSymbol: pos.rawSymbol || pos.symbol,
                type: pos.type,
                lots: totalEntryLots,
                open_price: pos.open_price,
                close_price: px,
                entryOrderType: campEntryOrderType,
                entryAskedPrice: campEntryAskedPx,
                entryExecPrice: Number(pos.open_price || 0),
                exitOrderType: campExitOrderType,
                exitAskedPrice: campExitAskedPx,
                exitExecPrice: px,
                sl: netClosedSl,
                tp: netClosedTp,
                stealth_sl: netStealthSl,
                stealth_tp: netStealthTp,
                dyn_sl: netClosedDynSl,
                hitTarget: netHitTarget,
                open_time: pos.open_time,
                open_ts: pos.open_ts || Date.parse(pos.open_time) || ts,
                close_time: iso,
                close_ts: ts,
                durationMs: Math.max(0, ts - Number(pos.open_ts || ts)),
                gross_profit: campGross,
                profit: campNet,
                commission: campFees > 0 ? -campFees : 0,
                chargesBreakdown: combinedBrk,
                entryCharges: campEntryCharges,
                exitCharges: campExitCharges,
                orderLegs: paperOrdLegs,
                fills: paperFills,
                legs: paperFills,
                orderCount: paperOrdLegs.length,
                fillCount: paperFills.length,
                hasReversalFlip: excessLots > 1e-6,
                hasSplitReversal: excessLots > 1e-6 || paperFills.some(f => f && f._splitReversal),
                reason: netReasonStr,
                comment: pos.comment || ''
            };
            const list = this._historyMemCache.get(hot.scopeKey) || [];
            list.unshift(row);
            if (list.length > 400) list.length = 400;
            this._historyMemCache.set(hot.scopeKey, list);
            dbStore.addHistory(row).then(() => {
                dbStore.computeStats(accountId, scope).then(st => {
                    this._statsCache.set(hot.scopeKey, st);
                    try { this._notifyListeners(); } catch (_) {}
                });
            }).catch(() => {});

            if (excessLots > 1e-6) {
                // Crossing 0 -> Open new opposite-side net position for remaining quantity
                const revTicket = (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
                const revQty = Math.round(excessLots * contractSize * 1e6) / 1e6;
                const revFill = {
                    ...fillRec,
                    tradeNumber: `${revTicket}`,
                    lots: excessLots,
                    tradedQty: revQty,
                    tradeValue: Math.round(revQty * px * 100) / 100,
                    _origQty: qtyUnits,
                    _chargeWeight: 1 - (closingLots / inLots),
                    _splitReversal: true,
                    charges: revFee,
                    _estCharge: revFee,
                    chargesBreakdown: revBrk,
                    _orderChargeBrk: revBrk
                };
                const newPos = {
                    ticket: revTicket,
                    account_id: accountId,
                    scope,
                    executionMode: 'fyers',
                    productType: productType || 'INTRADAY',
                    symbol: cSym,
                    rawSymbol: rawSym,
                    type: sideU,
                    lots: excessLots,
                    buyQty: sideU === 'BUY' ? revQty : 0,
                    sellQty: sideU === 'SELL' ? revQty : 0,
                    contractSize,
                    open_price: px,
                    entryOrderType: ordMethodNorm,
                    entryAskedPrice: reqPxNum || px,
                    entryExecPrice: px,
                    current_price: px,
                    sl: Number(sl || 0),
                    tp: Number(tp || 0),
                    profit: 0,
                    realized_profit: 0,
                    pips: 0,
                    commission: revFee > 0 ? -revFee : 0,
                    totalFeesPaid: revFee,
                    entryFills: [revFill],
                    feeMode,
                    margin: this._computeMargin(symbol, excessLots, px, spec),
                    feedBroker: feedCtx.brokerKey,
                    feedServer: feedCtx.server,
                    entryTimeframe: entryTimeframe || null,
                    open_ts: ts,
                    update_ts: ts,
                    open_time: iso,
                    comment: 'Reversed @ 0'
                };
                hot.positions.unshift(newPos);
                return newPos;
            }
            return { ticket: pos.ticket, symbol: pos.symbol, closed: true, profit: campNet };
        }

        if (_reduceOnly) {
            return this._executeReduceOnlyCloseOnScope(accountId, scope, hot, {
                ticket: finalTicket,
                symbol: cSym,
                rawSymbol: rawSym,
                sideU,
                lots,
                price,
                requestedPrice: reqPxNum || price,
                orderType: ordMethodNorm,
                hitTarget,
                ts,
                iso,
                comment,
                _closeReason,
                netParentTicket,
                _netUnpackedScope
            });
        }

        let entryCharges = null;
        let comm = 0;
        let posCommission = 0;
        if (usesFyersFees) {
            entryCharges = this._computeFyersTradeCharges({
                symbol,
                rawSymbol: rawSym,
                qty: Number(lots || 0) * contractSize,
                openPrice: Number(price || 0),
                side: type,
                plan: feeMode === 'fyers_prime' ? 'prime' : 'standard',
                ts,
                isExit: false
            });
            comm = Number(entryCharges?.total || 0);
            posCommission = comm > 0 ? -comm : 0;
        } else {
            comm = Math.round(Number(lots || 0) * Number(spec.commissionPerLot || 0) * 100) / 100;
            posCommission = comm;
        }
        if (comm > 0) {
            hot.balance = Math.round((Number(hot.balance) - comm) * 100) / 100;
        }
        if (entryTimeframe) {
            hot.entryTimeframes = hot.entryTimeframes || {};
            hot.entryTimeframes[String(finalTicket)] = String(entryTimeframe);
        }
        const pos = {
            ticket: finalTicket,
            account_id: accountId,
            scope,
            executionMode: this.getExecutionMode(accountId),
            symbol: cSym,
            rawSymbol: rawSym,
            type: sideU,
            lots: Number(lots),
            contractSize,
            open_price: Number(price),
            entryOrderType: ordMethodNorm,
            entryAskedPrice: reqPxNum || Number(price),
            entryExecPrice: Number(price),
            current_price: Number(price),
            sl: Number(sl || 0),
            tp: Number(tp || 0),
            profit: 0,
            pips: 0,
            commission: posCommission,
            entryCharges,
            feeMode,
            margin: this._computeMargin(symbol, lots, price, spec),
            feedBroker: feedCtx.brokerKey,
            feedServer: feedCtx.server,
            entryTimeframe: entryTimeframe || (hot.entryTimeframes && hot.entryTimeframes[String(finalTicket)]) || null,
            open_ts: ts,
            update_ts: ts,
            open_time: iso,
            ownerTabId: effOwnerTabId,
            comment: comment || (scope === 'replay' ? 'Replay Paper Trade' : 'Paper Trade')
        };
        hot.positions = hot.positions || [];
        hot.positions.unshift(pos);
        // Q6: In Hybrid mode, preset TP/SL/Stealth/DynSL on a filled order auto-join the decoupled Exit Pool.
        if (this.getExecutionMode(accountId) === 'hybrid') {
            const stOrd = (hot.stealthTargets && hot.stealthTargets[String(finalTicket)]) || null;
            const dynOrd = (hot.dynRules && hot.dynRules[String(finalTicket)]) ? { ...hot.dynRules[String(finalTicket)] } : null;
            const effTp = Number(tp || (stOrd && stOrd.hide_tp ? stOrd.tp : 0) || 0);
            const effSl = Number(sl || (stOrd && stOrd.hide_sl ? stOrd.sl : 0) || 0);
            const effHideTp = Boolean(hideTp || (stOrd && stOrd.hide_tp && Number(stOrd.tp || tp || 0) > 0));
            const effHideSl = Boolean(hideSl || (stOrd && stOrd.hide_sl && Number(stOrd.sl || sl || 0) > 0));
            const fillQty = Number(pos.lots || lots || 0);
            if (fillQty > 1e-6 && (effTp > 0 || effSl > 0 || dynOrd)) {
                pos.tp = 0;
                pos.sl = 0;
                if (stOrd) delete hot.stealthTargets[String(finalTicket)];
                if (dynOrd) delete hot.dynRules[String(finalTicket)];
                if (effTp > 0) {
                    this.createPoolExit({ symbol: cSym, role: 'tp', price: effTp, lots: fillQty, hideTarget: effHideTp, accountId, _scopeOverride: scope, _skipPersist: true, _skipUiSync: true });
                }
                if (effSl > 0 || dynOrd) {
                    const slPx = effSl > 0 ? effSl : Number(dynOrd?.trigger_price || 0);
                    if (slPx > 0) {
                        this.createPoolExit({ symbol: cSym, role: 'sl', price: slPx, lots: fillQty, dynSl: dynOrd, hideTarget: effHideSl, accountId, _scopeOverride: scope, _skipPersist: true, _skipUiSync: true });
                    }
                }
            }
        }
        if (usesFyersFees && comm > 0) {
            dbStore.addLedger({
                accountId,
                scope,
                symbol: cSym,
                ts,
                time: iso,
                kind: 'trade_charges',
                amount: -comm,
                balanceAfter: hot.balance,
                note: `Entry Charges ${pos.type} ${pos.lots} ${pos.symbol} #${pos.ticket} (Brok + Taxes)`
            }).catch(() => {});
        }
        return pos;
    };

    engine._finalizeClose = function (accountId, scope, hot, pos, exitPrice, reason, ts, iso, closeOpts = null) {
        const preserveMeta = Boolean(closeOpts && closeOpts.preserveTicketMeta);
        const stSnap = (hot.stealthTargets && hot.stealthTargets[String(pos.ticket)]) ? { ...hot.stealthTargets[String(pos.ticket)] } : null;
        const dynSnap = (hot.dynRules && hot.dynRules[String(pos.ticket)]) ? { ...hot.dynRules[String(pos.ticket)] } : null;
        let poolTp = 0, poolSl = 0, poolDynSl = 0, poolHideTp = false, poolHideSl = false;
        if (hot.mergedTargets && typeof hot.mergedTargets === 'object') {
            const pSym = cleanSym(pos.symbol);
            for (const mt of Object.values(hot.mergedTargets)) {
                if (!mt || cleanSym(mt.symbol) !== pSym) continue;
                const covers = Array.isArray(mt.tickets) && mt.tickets.map(Number).includes(Number(pos.ticket));
                if (!covers) continue;
                if (mt.role === 'tp' && Number(mt.price) > 0 && !(poolTp > 0)) { poolTp = Number(mt.price); poolHideTp = Boolean(mt.hideTarget); }
                if (mt.role === 'sl') {
                    if (Number(mt.price) > 0 && !(poolSl > 0)) { poolSl = Number(mt.price); poolHideSl = Boolean(mt.hideTarget); }
                    if (mt.dynSl && Number(mt.dynSl.trigger_price || 0) > 0 && !(poolDynSl > 0)) poolDynSl = Number(mt.dynSl.trigger_price);
                }
            }
        }
        const closedSl = Number((closeOpts && closeOpts.overrideSl !== undefined ? closeOpts.overrideSl : ((stSnap && stSnap.hide_sl && Number(stSnap.sl) > 0 ? stSnap.sl : pos.sl) || poolSl)) || 0);
        const closedTp = Number((closeOpts && closeOpts.overrideTp !== undefined ? closeOpts.overrideTp : ((stSnap && stSnap.hide_tp && Number(stSnap.tp) > 0 ? stSnap.tp : pos.tp) || poolTp)) || 0);
        const closedDynSl = Number((closeOpts && closeOpts.dynSl !== undefined ? closeOpts.dynSl : ((dynSnap && dynSnap.trigger_price) || poolDynSl)) || 0);
        const stealthSlFlag = Boolean((closeOpts && closeOpts.stealthSl) || (stSnap && stSnap.hide_sl && Number(stSnap.sl) > 0) || poolHideSl);
        const stealthTpFlag = Boolean((closeOpts && closeOpts.stealthTp) || (stSnap && stSnap.hide_tp && Number(stSnap.tp) > 0) || poolHideTp);
        const reasonLower = String(reason || '').toLowerCase();
        const resolvedHitTarget = (closeOpts && closeOpts.hitTarget)
            || (reasonLower.includes('dynamic sl') || reasonLower.includes('dyn sl') ? 'dyn_sl'
                : (reasonLower.includes('take profit') || reasonLower.includes('stealth tp') || reasonLower.includes('split tp') ? 'tp'
                    : (reasonLower.includes('stop loss') || reasonLower.includes('stealth sl') || reasonLower.includes('split sl') ? 'sl' : '')));
        const resolvedExitOrderType = String((closeOpts && closeOpts.exitOrderType)
            || (resolvedHitTarget === 'tp' ? (stealthTpFlag ? 'STEALTH TP (LMT)' : 'TAKE PROFIT (LMT)')
                : (resolvedHitTarget === 'dyn_sl' ? 'DYNAMIC SL'
                    : (resolvedHitTarget === 'sl' ? (stealthSlFlag ? 'STEALTH SL (STP)' : 'STOP LOSS (STP)') : 'MARKET CLOSE'))));
        const resolvedExitAsked = Number((closeOpts && closeOpts.exitRequestedPrice) || pos.current_price || exitPrice || 0);
        if (!preserveMeta) {
            if (hot.stealthTargets) delete hot.stealthTargets[String(pos.ticket)];
            if (hot.dynRules) delete hot.dynRules[String(pos.ticket)];
        }
        if (!(closeOpts && closeOpts.skipMergedPrune)) {
            this._pruneTicketFromMergedTargets(hot, pos.ticket, true);
            if (this.getExecutionMode(accountId) === 'hybrid') {
                this._rebalanceExitPoolAfterQtyChange(hot, cleanSym(pos.symbol), exitPrice);
            }
        }
        if (!preserveMeta) this._syncReduceOnlyOrdersForScope(hot, cleanSym(pos.symbol), null, Number(pos.ticket));
        const acc = this.getAccountById(accountId);
        const grossPnl = Number(pos.profit || 0);
        const feeMode = String(pos.feeMode || (acc && acc.feeMode) || 'custom_lot');
        const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
        let totalCharges = null;
        let exitOnlyCharges = null;
        let rowCommission = pos.commission || 0;
        let rowProfit = grossPnl;
        let exitComm = 0;
        const spec = this.getSymbolSpec(pos.symbol, accountId);
        const qtyUnits = Number(pos.lots || 0) * Number(pos.contractSize || spec.contractSize || 1);
        const entrySideU = String(pos.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const exitSideU = entrySideU === 'BUY' ? 'SELL' : 'BUY';
        if (usesFyersFees) {
            if (closeOpts && closeOpts.exitCommOverride !== undefined) {
                exitOnlyCharges = closeOpts.exitOnlyChargesOverride || null;
                totalCharges = closeOpts.totalChargesOverride || null;
                exitComm = Number(closeOpts.exitCommOverride || 0);
                const rtTotal = Number(totalCharges?.total || (Number(pos.entryCharges?.total || Math.abs(Math.min(0, Number(pos.commission || 0))) || 0) + exitComm));
                rowCommission = rtTotal > 0 ? -rtTotal : 0;
                rowProfit = Math.round((grossPnl - rtTotal) * 100) / 100;
            } else {
                totalCharges = this._computeFyersTradeCharges({
                    symbol: pos.symbol,
                    rawSymbol: pos.rawSymbol || pos.symbol,
                    qty: qtyUnits,
                    openPrice: Number(pos.open_price || 0),
                    closePrice: Number(exitPrice || 0),
                    side: entrySideU,
                    plan: feeMode === 'fyers_prime' ? 'prime' : 'standard',
                    ts,
                    isExit: true
                });
                exitOnlyCharges = this._computeFyersTradeCharges({
                    symbol: pos.symbol,
                    rawSymbol: pos.rawSymbol || pos.symbol,
                    qty: qtyUnits,
                    openPrice: Number(exitPrice || 0),
                    side: exitSideU,
                    plan: feeMode === 'fyers_prime' ? 'prime' : 'standard',
                    ts,
                    isExit: false
                });
                const rtTotal = Number(totalCharges?.total || 0);
                const entryPaid = Number(pos.entryCharges?.total || Math.abs(Math.min(0, Number(pos.commission || 0))) || 0);
                exitComm = Math.round((rtTotal - entryPaid) * 100) / 100;
                rowCommission = rtTotal > 0 ? -rtTotal : 0;
                rowProfit = Math.round((grossPnl - rtTotal) * 100) / 100;
            }
        }
        const entryFeeNum = usesFyersFees
            ? Number(pos.entryCharges?.total || Math.abs(Math.min(0, Number(pos.commission || 0))) || 0)
            : Math.max(0, Number(pos.commission || 0));
        const exitFeeNum = usesFyersFees ? Math.max(0, Number(exitComm || exitOnlyCharges?.total || 0)) : 0;
        const openTsMs = pos.open_ts || Date.parse(pos.open_time) || ts;
        const openIso = pos.open_time || new Date(openTsMs).toISOString();
        const closeIso = iso || new Date(ts).toISOString();
        const synthLegs = [
            {
                ticket: `${pos.ticket}_IN`,
                orderNumber: `${pos.ticket}-IN`,
                tradeNumber: `${pos.ticket}-IN`,
                symbol: pos.symbol,
                rawSymbol: pos.rawSymbol || pos.symbol,
                productType: pos.productType || (usesFyersFees ? 'INTRADAY' : ''),
                type: entrySideU,
                side: entrySideU === 'BUY' ? 1 : -1,
                lots: pos.lots,
                tradedQty: qtyUnits,
                orderType: pos.entryOrderType || 'MARKET',
                askedPrice: Number(pos.entryAskedPrice || pos.open_price || 0),
                price: pos.open_price,
                tradePrice: pos.open_price,
                tradeValue: Math.round(qtyUnits * Number(pos.open_price || 0) * 100) / 100,
                time: openTsMs,
                orderDateTime: openIso,
                _estCharge: entryFeeNum,
                _orderChargeBrk: pos.entryCharges || null
            },
            {
                ticket: `${pos.ticket}_OUT`,
                orderNumber: `${pos.ticket}-OUT`,
                tradeNumber: `${pos.ticket}-OUT`,
                symbol: pos.symbol,
                rawSymbol: pos.rawSymbol || pos.symbol,
                productType: pos.productType || (usesFyersFees ? 'INTRADAY' : ''),
                type: exitSideU,
                side: exitSideU === 'BUY' ? 1 : -1,
                lots: pos.lots,
                tradedQty: qtyUnits,
                orderType: resolvedExitOrderType,
                askedPrice: resolvedExitAsked,
                reason: reason || 'Closed',
                hitTarget: resolvedHitTarget,
                price: exitPrice,
                tradePrice: exitPrice,
                tradeValue: Math.round(qtyUnits * Number(exitPrice || 0) * 100) / 100,
                time: ts,
                orderDateTime: closeIso,
                _estCharge: exitFeeNum,
                _orderChargeBrk: exitOnlyCharges || null
            }
        ];
        hot.balance = Math.round((Number(hot.balance || 0) + grossPnl - exitComm) * 100) / 100;
        const row = {
            accountId,
            scope,
            ticket: pos.ticket,
            symbol: pos.symbol,
            rawSymbol: pos.rawSymbol || pos.symbol,
            productType: pos.productType || (usesFyersFees ? 'INTRADAY' : ''),
            executionMode: pos.executionMode || 'mt5',
            feeMode,
            type: pos.type,
            lots: pos.lots,
            open_price: pos.open_price,
            close_price: exitPrice,
            entryOrderType: pos.entryOrderType || 'MARKET',
            entryAskedPrice: Number(pos.entryAskedPrice || pos.open_price || 0),
            entryExecPrice: Number(pos.entryExecPrice || pos.open_price || 0),
            exitOrderType: resolvedExitOrderType,
            exitAskedPrice: resolvedExitAsked,
            exitExecPrice: Number(exitPrice || 0),
            sl: closedSl,
            tp: closedTp,
            stealth_sl: stealthSlFlag,
            stealth_tp: stealthTpFlag,
            dyn_sl: closedDynSl,
            hitTarget: resolvedHitTarget,
            open_time: openIso,
            open_ts: openTsMs,
            close_time: closeIso,
            close_ts: ts,
            durationMs: Math.max(0, ts - openTsMs),
            gross_profit: grossPnl,
            profit: rowProfit,
            commission: rowCommission,
            chargesBreakdown: totalCharges,
            entryCharges: pos.entryCharges || null,
            exitCharges: exitOnlyCharges || null,
            legs: synthLegs,
            pips: pos.pips || 0,
            reason: reason || 'Closed',
            comment: pos.comment || ''
        };
        const list = this._historyMemCache.get(hot.scopeKey) || [];
        list.unshift(row);
        if (list.length > 400) list.length = 400;
        this._historyMemCache.set(hot.scopeKey, list);
        dbStore.addHistory(row).then(() => {
            dbStore.computeStats(accountId, scope).then(st => {
                this._statsCache.set(hot.scopeKey, st);
                try { this._notifyListeners(); } catch (_) {}
            });
        }).catch(() => {});
        if (usesFyersFees && Math.abs(exitComm) >= 0.005) {
            const balBeforeExitFee = Math.round((hot.balance + exitComm) * 100) / 100;
            const symTag = cleanSym(pos.symbol);
            dbStore.addLedger({
                accountId,
                scope,
                symbol: symTag,
                ts,
                time: iso,
                kind: 'trade_pnl',
                amount: grossPnl,
                balanceAfter: balBeforeExitFee,
                note: `${row.type} ${row.lots} ${row.symbol} #${row.ticket} (${reason})`
            }).catch(() => {});
            dbStore.addLedger({
                accountId,
                scope,
                symbol: symTag,
                ts: ts + 1,
                time: iso,
                kind: 'trade_charges',
                amount: -exitComm,
                balanceAfter: hot.balance,
                note: `Exit Charges ${row.type} ${row.lots} ${row.symbol} #${row.ticket} (Brok + STT/CTT + GST)`
            }).catch(() => {});
        } else {
            dbStore.addLedger({
                accountId,
                scope,
                symbol: cleanSym(pos.symbol),
                ts,
                time: iso,
                kind: 'trade_pnl',
                amount: grossPnl,
                balanceAfter: hot.balance,
                note: `${row.type} ${row.lots} ${row.symbol} #${row.ticket} (${reason})`
            }).catch(() => {});
        }
    };

    engine.placeOrder = function (params = {}) {
        const acc = this.getAccountById(params.accountId || null);
        if (!acc) return { success: false, error: 'No active paper account' };
        const symCheck = this.canTradeSymbol(params.symbol, acc.id);
        if (!symCheck.ok) return { success: false, error: symCheck.reason };

        if (!params._internalBypass) {
            const chartConf = this.getSameChartPendingConflict(params.symbol, acc.id);
            if (chartConf && chartConf.hasConflict) {
                return { success: false, code: chartConf.reasonCode, error: chartConf.reason };
            }
        }

        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        if (!params._internalBypass) {
            if (isReplay) {
                const repCheck = this.canTradeReplay(acc.id);
                if (!repCheck.ok) return { success: false, error: repCheck.reason };
            } else {
                const liveCheck = this.canTradeLive(acc.id);
                if (!liveCheck.ok) return { success: false, error: liveCheck.reason };
            }
        }

        const sc = params._scopeOverride || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cSym = cleanSym(params.symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || 'XAUUSD');
        const sideU = String(params.type || params.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const ordType = String(params.orderType || 'market').toLowerCase();
        const feedCtx = this.getUnderlyingFeedContext(cSym);
        const isHybridMode = this.getExecutionMode(acc.id) === 'hybrid';
        if (!params.reduceOnly && !params._internalBypass) {
            if (isHybridMode && (params.isReverse || params._isReverse || /^(?:TV Rev\b|DOM Reverse\b)/i.test(String(params.comment || '')))) {
                return { success: false, blocked: true, code: 'HYBRID_REVERSE_BLOCKED', error: 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.' };
            }
            const dirLock = this.getDirectionalLock(cSym, acc.id, feedCtx);
            if (dirLock.lockedSide === sideU || dirLock.lockedSide === 'BOTH') {
                return { success: false, blocked: true, code: 'HYBRID_DIRECTION_LOCK', error: dirLock.reason };
            }
        }
        const ticket = Number(hot.nextTicket || 100101);
        hot.nextTicket = ticket + 1;
        const { ts, iso } = this._nowIso(params._replayExecTs || null);
        this._ensureSymBaseCheckpoint?.(hot, cSym);
        const balBeforePlace = Number(hot.balance || 0);
        const lots = Number(params.lots || 0.01);
        const targetPx = Number(params.price || 0);
        const rawSl = Number(params.sl || 0);
        const rawTp = Number(params.tp || 0);
        const globalSt = this.isGlobalStealthEnabled ? this.isGlobalStealthEnabled() : false;
        const hideSl = (params.hideSl !== undefined && params.hideSl !== null) ? Boolean(params.hideSl) : (globalSt && rawSl > 0);
        const hideTp = (params.hideTp !== undefined && params.hideTp !== null) ? Boolean(params.hideTp) : (globalSt && rawTp > 0);
        const sl = hideSl ? 0 : rawSl;
        const tp = hideTp ? 0 : rawTp;
        const entryTf = params.entryTimeframe || null;
        const comment = params.comment || (isReplay ? 'Replay Trade' : 'Paper Order');
        const recordPlacedReplay = (placedTicket) => {
            this._recordSymCheckpoint?.(hot, cSym, ts, balBeforePlace);
            if (isReplay || sc === 'replay') {
                this._appendReplayAction?.(hot, cSym, {
                    kind: 'place',
                    ts,
                    origTicket: placedTicket,
                    symbol: cSym,
                    rawSymbol: params.symbol || cSym,
                    payload: {
                        symbol: params.symbol || cSym,
                        type: sideU,
                        orderType: ordType,
                        lots,
                        price: targetPx,
                        sl: rawSl,
                        tp: rawTp,
                        hideSl,
                        hideTp,
                        comment,
                        productType: params.productType || 'INTRADAY',
                        entryTimeframe: entryTf
                    }
                });
            }
        };

        const ui = window.TradeUIInstance || window.TradeUI;
        const uiMatchesSym = Boolean(ui && cleanSym(ui.currentSymbol) === cSym);
        const symQuote = this._lastQuotesBySym && this._lastQuotesBySym[cSym];
        const replayPx = isReplay ? Number(window.TVBarReplay?.getCurrentPrice?.(cSym) || 0) : 0;
        const isIndSym = ui && typeof ui._isIndianSymbol === 'function' ? ui._isIndianSymbol(cSym) : /NIFTY|BANKNIFTY|FINNIFTY|SENSEX|INDIA/.test(cSym);
        const replaySpread = (replayPx > 0 && ui && typeof ui._computeSyntheticSpread === 'function')
            ? Number(ui._computeSyntheticSpread(replayPx, cSym) || 0)
            : (replayPx > 0 && isIndSym ? 0.05 : 0);
        const replayAsk = replayPx > 0 ? Number((replayPx + replaySpread).toFixed(isIndSym ? 2 : 5)) : 0;
        const liveAsk = isReplay
            ? Number(replayAsk || (uiMatchesSym && ui.currentAsk) || (symQuote && symQuote.ask) || targetPx || 1)
            : Number((symQuote && symQuote.ask) || (uiMatchesSym && ui.currentAsk) || targetPx || (ui && ui.currentAsk) || 1);
        const liveBid = isReplay
            ? Number(replayPx || (uiMatchesSym && ui.currentBid) || (symQuote && symQuote.bid) || targetPx || 1)
            : Number((symQuote && symQuote.bid) || (uiMatchesSym && ui.currentBid) || targetPx || (ui && ui.currentBid) || 1);

        const applyStealthOnPlace = (placedTicket, placedSym, skipStealthTargets = false) => {
            if (!skipStealthTargets && ((hideSl && rawSl > 0) || (hideTp && rawTp > 0))) {
                hot.stealthTargets = hot.stealthTargets || {};
                hot.stealthTargets[String(placedTicket)] = {
                    ticket: placedTicket,
                    account_id: acc.id,
                    symbol: placedSym,
                    sl: hideSl ? rawSl : 0,
                    tp: hideTp ? rawTp : 0,
                    hide_sl: Boolean(hideSl && rawSl > 0),
                    hide_tp: Boolean(hideTp && rawTp > 0),
                    updated_at: ts
                };
            }
            if (entryTf) {
                hot.entryTimeframes = hot.entryTimeframes || {};
                hot.entryTimeframes[String(placedTicket)] = String(entryTf);
            }
        };

        const syncUiAfterPlace = (placedTicket, kindLabel) => {
            try {
                if (ui && window.TradingEngine && window.TradingEngine.getActiveBrokerKey(ui.currentSymbol) === 'paper') {
                    ui.positions = this.getPositionsForChart ? this.getPositionsForChart(ui.currentSymbol) : this.getPositions();
                    ui.orders = this.getOrdersForChart ? this.getOrdersForChart(ui.currentSymbol) : this.getOrders();
                    ui.syncNativeChartLines?.();
                    const kickRedraw = () => {
                        try {
                            if (window.TradingEngine && window.TradingEngine.getActiveBrokerKey(ui.currentSymbol) !== 'paper') return;
                            const ent = ordType === 'market'
                                ? (ui.nativeLines && ui.nativeLines.get(placedTicket))
                                : (ui.nativeOrderLines && ui.nativeOrderLines.get(placedTicket));
                            const liveAd = ordType === 'market' ? (ent && ent.posLine) : (ent && ent.line);
                            const needSync = !ent || ent.destroyed || !liveAd || Boolean(liveAd._line && liveAd._line._isDestroyed);
                            if (needSync) {
                                if (ent && !ent.destroyed && !liveAd && ent.creatingPos && ent._creatingPosAt && (Date.now() - ent._creatingPosAt) > 1200) {
                                    ent.creatingPos = false;
                                }
                                ui.syncNativeChartLines?.();
                            } else {
                                ui._refreshOrderGroupHighlight?.();
                                window.TVHoverPriceScale?.redrawVisibleOrderLines?.();
                            }
                        } catch (_) {}
                    };
                    if (typeof requestAnimationFrame === 'function') {
                        requestAnimationFrame(() => requestAnimationFrame(kickRedraw));
                    }
                    setTimeout(kickRedraw, 160);
                }
                window.TVDiag?.log?.('paper_trade', `${kindLabel} #${placedTicket}`, {
                    symbol: cSym,
                    ordType,
                    side: sideU,
                    positionsLen: (hot.positions || []).length,
                    ordersLen: (hot.orders || []).length,
                    nativeLines: ui && ui.nativeLines ? ui.nativeLines.size : 0,
                    nativeOrderLines: ui && ui.nativeOrderLines ? ui.nativeOrderLines.size : 0
                });
            } catch (_) {}
        };

        const askedPxInit = Number(params.requestedPrice || targetPx || (sideU === 'BUY' ? liveAsk : liveBid) || 0);
        const ordMethodLabel = this._normalizeOrderMethodLabel(ordType, sideU);
        if (!isReplay && sc !== 'replay' && !params._replayExecTs) {
            if (!hot.liveLastEvalBySym) hot.liveLastEvalBySym = {};
            hot.liveLastEvalBySym[cSym] = Math.max(Number(hot.liveLastEvalBySym[cSym] || 0), ts);
            if (!this._offlineCatchUpDoneKeys) this._offlineCatchUpDoneKeys = new Set();
            this._offlineCatchUpDoneKeys.add(`${hot.scopeKey}::${cSym}`);
        }
        if (ordType === 'exact_limit') {
            const favorable = sideU === 'BUY' ? (liveAsk > 0 && liveAsk <= targetPx) : (liveBid > 0 && liveBid >= targetPx);
            if (favorable) {
                const fillPx = sideU === 'BUY' ? liveAsk : liveBid;
                if (params.reduceOnly) {
                    const oppSide = sideU === 'BUY' ? 'SELL' : 'BUY';
                    const oppLots = (hot.positions || []).filter(p => cleanSym(p.symbol) === cSym && String(p.type || '').toUpperCase() === oppSide).reduce((s, p) => s + (Number(p.lots) || 0), 0);
                    if (oppLots <= 1e-8) return { success: false, code: 'REDUCE_ONLY_NO_OPPOSING_POSITION', error: `Reduce-Only requires an open ${oppSide} position on ${cSym}.` };
                }
                const pos = this._executeFillOnScope(acc.id, sc, hot, { ticket, symbol: cSym, rawSymbol: params.symbol || cSym, productType: params.productType || 'INTRADAY', type: sideU, lots, price: fillPx, requestedPrice: askedPxInit || targetPx || fillPx, orderType: 'EXACT LIMIT', sl, tp, hideSl, hideTp, comment, ts, iso, entryTimeframe: entryTf, _reduceOnly: Boolean(params.reduceOnly) });
                applyStealthOnPlace(pos.ticket, cSym, isHybridMode);
                recordPlacedReplay(pos.ticket);
                this._persistHot(hot.scopeKey, 'place');
                syncUiAfterPlace(pos.ticket, 'exact_limit_fill');
                return { success: true, ticket: pos.ticket, fillPrice: fillPx, price: fillPx, pending: false, exact_limit: true };
            }
            const ord = { ticket, account_id: acc.id, scope: sc, ownerTabId: this.getTabId(), symbol: cSym, rawSymbol: feedCtx.rawSymbol || params.symbol || cSym, type: `${sideU}_LIMIT`, orderType: 'EXACT LIMIT', exact_limit: true, requestedPrice: targetPx, lots, price: targetPx, sl, tp, hide_tp: Boolean(hideTp), hide_sl: Boolean(hideSl), reduceOnly: Boolean(params.reduceOnly), netExitRole: params.netExitRole || null, netParentTicket: params.netParentTicket || null, entryTimeframe: entryTf, feedBroker: feedCtx.brokerKey, feedServer: feedCtx.server, time: iso, ts, update_ts: ts, comment };
            hot.orders.push(ord);
            this._recordOrderEvent(hot, { id: String(ord.ticket), ticket: ord.ticket, symbol: cSym, rawSymbol: ord.rawSymbol, side: sideU, orderType: `${sideU} EXACT LIMIT`, qty: lots, filledQty: 0, remainingQuantity: lots, limitPrice: targetPx, askedPrice: targetPx, statusCode: 6, status: 'Pending', message: comment, ts, orderDateTime: iso });
            applyStealthOnPlace(ord.ticket, cSym);
            recordPlacedReplay(ord.ticket);
            this._persistHot(hot.scopeKey, 'place');
            syncUiAfterPlace(ord.ticket, 'exact_limit_pending');
            return { success: true, ticket: ord.ticket, price: targetPx, pending: true, exact_limit: true };
        }
        if (ordType === 'market') {
            const fillPx = targetPx > 0 ? targetPx : (sideU === 'BUY' ? liveAsk : liveBid);
            const pos = this._executeFillOnScope(acc.id, sc, hot, { ticket, symbol: cSym, rawSymbol: params.symbol || cSym, productType: params.productType || 'INTRADAY', type: sideU, lots, price: fillPx, requestedPrice: askedPxInit || fillPx, orderType: 'MARKET', sl, tp, hideSl, hideTp, comment, ts, iso, entryTimeframe: entryTf });
            applyStealthOnPlace(pos.ticket, cSym, isHybridMode);
            recordPlacedReplay(pos.ticket);
            this._persistHot(hot.scopeKey, 'place');
            syncUiAfterPlace(pos.ticket, 'market_fill');
            return { success: true, ticket: pos.ticket, fillPrice: fillPx };
        }
        const pendingType = `${sideU}_${ordType.toUpperCase()}`;
        const ord = { ticket, account_id: acc.id, scope: sc, ownerTabId: this.getTabId(), symbol: cSym, rawSymbol: feedCtx.rawSymbol || params.symbol || cSym, type: pendingType, orderType: ordMethodLabel, requestedPrice: targetPx, lots, price: targetPx, sl, tp, hide_tp: Boolean(hideTp), hide_sl: Boolean(hideSl), reduceOnly: Boolean(params.reduceOnly), netExitRole: params.netExitRole || null, netParentTicket: params.netParentTicket || null, entryTimeframe: entryTf, feedBroker: feedCtx.brokerKey, feedServer: feedCtx.server, time: iso, ts, update_ts: ts, comment };
        hot.orders.push(ord);
        this._recordOrderEvent(hot, { id: String(ord.ticket), ticket: ord.ticket, symbol: cSym, rawSymbol: ord.rawSymbol, side: sideU, orderType: `${sideU} ${ordType.toUpperCase()}`, qty: lots, filledQty: 0, remainingQuantity: lots, limitPrice: ordType.includes('limit') ? targetPx : 0, stopPrice: ordType.includes('stop') ? targetPx : 0, askedPrice: targetPx, statusCode: 6, status: 'Pending', message: comment, ts, orderDateTime: iso });
        applyStealthOnPlace(ord.ticket, cSym);
        recordPlacedReplay(ord.ticket);
        this._persistHot(hot.scopeKey, 'place');
        syncUiAfterPlace(ord.ticket, 'pending_place');
        return { success: true, ticket: ord.ticket, pending: true };
    };

    engine.executeFill = function ({ ticket, symbol, type, lots, price, requestedPrice = 0, orderType = 'MARKET', sl, tp, comment }) {
        const acc = this.getAccountById();
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const { ts, iso } = this._nowIso();
        const pos = this._executeFillOnScope(acc.id, sc, hot, { ticket, symbol, type, lots, price, requestedPrice, orderType, sl, tp, comment, ts, iso });
        this._persistHot(hot.scopeKey, 'fill');
        return pos;
    };

    engine.closePosition = function (ticket, closeLots = null, closeOpts = null) {
        const opts = (closeOpts && typeof closeOpts === 'object') ? closeOpts : {};
        const acc = this.getAccountById(opts?.accountId || null);
        const sc = (opts && opts._scopeOverride) || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const idx = (hot.positions || []).findIndex(p => Number(p.ticket) === Number(ticket));
        if (idx === -1) return { success: false, error: 'Position not found' };
        const pos = hot.positions[idx];
        const cSym = cleanSym(pos.symbol);
        const curPx = pos.current_price || pos.open_price;
        const reqClosePx = Number((opts && opts.requestedPrice) || curPx || 0);
        const isPart = Boolean(closeLots && Number(closeLots) > 0 && Number(closeLots) < Number(pos.lots));
        const exitOrdType = String((opts && opts.exitOrderType) || (isPart ? 'MARKET CLOSE (Partial)' : 'MARKET CLOSE'));
        const closeReasonTxt = String((opts && opts.reason) || (isPart ? 'Partial Close' : 'Manual Close'));
        const { ts, iso } = this._nowIso(opts?._replayExecTs || null);
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        this._ensureSymBaseCheckpoint?.(hot, cSym);
        const balBeforeClose = Number(hot.balance || 0);
        const recClose = (closedLotsVal) => {
            this._recordSymCheckpoint?.(hot, cSym, ts, balBeforeClose);
            if (isReplay || sc === 'replay') {
                this._appendReplayAction?.(hot, cSym, {
                    kind: 'close_pos',
                    ts,
                    origTicket: pos.ticket,
                    symbol: cSym,
                    rawSymbol: pos.rawSymbol || cSym,
                    posType: pos.type,
                    closeLots: closedLotsVal ? Number(closedLotsVal) : null
                });
            }
        };

        if (this.getExecutionMode(acc.id) === 'fyers' || pos.executionMode === 'fyers') {
            const exitLots = isPart ? Number(closeLots) : Number(pos.lots);
            const oppSide = pos.type === 'BUY' ? 'SELL' : 'BUY';
            const fillOut = this._executeFillOnScope(acc.id, sc, hot, {
                symbol: pos.rawSymbol || pos.symbol,
                type: oppSide,
                lots: exitLots,
                price: curPx,
                requestedPrice: reqClosePx,
                orderType: exitOrdType,
                _exitMeta: { exitOrderType: exitOrdType, exitRequestedPrice: reqClosePx, hitTarget: '' },
                comment: isPart ? 'Partial Net Exit' : 'Manual Square-Off',
                _closeReason: closeReasonTxt,
                ts,
                iso
            });
            recClose(closeLots && exitLots < pos.lots ? exitLots : null);
            this._persistHot(hot.scopeKey, 'close');
            return { success: true, ticket, profit: fillOut?.profit ?? pos.realized_profit ?? 0, fill_price: curPx, partial: exitLots < pos.lots };
        }

        if (isPart) {
            const spec = this.getSymbolSpec(pos.symbol, acc.id);
            const curLots = Number(pos.lots || 0);
            const takeLots = Number(closeLots);
            const ratio = curLots > 0 ? (takeLots / curLots) : 0;
            const partPnl = this._computePositionPnL({ ...pos, lots: takeLots }, curPx, spec);
            const feeMode = String(pos.feeMode || acc.feeMode || 'custom_lot');
            const usesFyersFees = feeMode === 'fyers_standard' || feeMode === 'fyers_prime';
            const origCharges = pos.entryCharges ? { ...pos.entryCharges } : null;
            const partEntryCharges = (usesFyersFees && origCharges) ? this._scaleFyersCharges(origCharges, ratio) : null;
            const partComm = usesFyersFees
                ? (partEntryCharges ? -Number(partEntryCharges.total || 0) : Math.round(Number(pos.commission || 0) * ratio * 100) / 100)
                : Math.round(Number(pos.commission || 0) * ratio * 100) / 100;
            const partPos = { ...pos, lots: takeLots, profit: partPnl.profit, pips: partPnl.pips, entryCharges: partEntryCharges, commission: partComm };
            pos.lots = Math.round((curLots - takeLots) * 1e6) / 1e6;
            if (origCharges) pos.entryCharges = this._scaleFyersCharges(origCharges, 1 - ratio);
            pos.commission = Math.round((Number(pos.commission || 0) - partComm) * 100) / 100;
            pos.margin = this._computeMargin(pos.symbol, pos.lots, pos.open_price, spec);
            const remPnl = this._computePositionPnL(pos, curPx, spec);
            pos.profit = remPnl.profit;
            pos.pips = remPnl.pips;
            this._finalizeClose(acc.id, sc, hot, partPos, curPx, closeReasonTxt, ts, iso, { preserveTicketMeta: true, skipMergedPrune: true, exitOrderType: exitOrdType, exitRequestedPrice: reqClosePx, hitTarget: '' });
            this._syncReduceOnlyOrdersForScope(hot, cleanSym(pos.symbol), pos);
            if (this.getExecutionMode(acc.id) === 'hybrid') this._rebalanceExitPoolAfterQtyChange(hot, cSym, curPx);
            recClose(takeLots);
            this._persistHot(hot.scopeKey, 'close');
            return { success: true, partial: true, remainingLots: pos.lots, realized_profit: partPnl.profit };
        }

        hot.positions.splice(idx, 1);
        this._finalizeClose(acc.id, sc, hot, pos, curPx, closeReasonTxt, ts, iso, { exitOrderType: exitOrdType, exitRequestedPrice: reqClosePx, hitTarget: '' });
        recClose(null);
        this._persistHot(hot.scopeKey, 'close');
        return { success: true, ticket, profit: pos.profit, fill_price: curPx, realized_profit: pos.profit };
    };

    engine.cancelOrder = function (ticketOrParams, accountId = null) {
        const rawT = (ticketOrParams && typeof ticketOrParams === 'object') ? ticketOrParams.ticket : ticketOrParams;
        const accParam = (ticketOrParams && typeof ticketOrParams === 'object') ? (ticketOrParams.accountId || ticketOrParams.account_id || accountId) : accountId;
        const execTs = (ticketOrParams && typeof ticketOrParams === 'object') ? ticketOrParams._replayExecTs : null;
        const scopeOv = (ticketOrParams && typeof ticketOrParams === 'object') ? ticketOrParams._scopeOverride : null;
        const acc = this.getAccountById(accParam);
        const sc = scopeOv || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const idx = (hot.orders || []).findIndex(o => Number(o.ticket) === Number(rawT));
        if (idx === -1) return { success: false, error: 'Order not found' };
        const [removedOrd] = hot.orders.splice(idx, 1);
        const { ts, iso } = this._nowIso(execTs || null);
        const cSym = cleanSym(removedOrd?.symbol || '');
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        this._ensureSymBaseCheckpoint?.(hot, cSym);
        const balBeforeCancel = Number(hot.balance || 0);
        if (removedOrd) {
            const sideU = String(removedOrd.type || '').toUpperCase().startsWith('SELL') ? 'SELL' : 'BUY';
            this._recordOrderEvent(hot, { id: String(removedOrd.ticket), ticket: removedOrd.ticket, symbol: removedOrd.symbol, rawSymbol: removedOrd.rawSymbol, side: sideU, orderType: removedOrd.type, qty: removedOrd.lots, filledQty: 0, remainingQuantity: removedOrd.lots, limitPrice: removedOrd.price, statusCode: 1, status: 'Cancelled', message: 'Cancelled by user', ts, orderDateTime: iso });
        }
        if (hot.stealthTargets) delete hot.stealthTargets[String(rawT)];
        if (hot.dynRules) delete hot.dynRules[String(rawT)];
        if (cSym) {
            this._recordSymCheckpoint?.(hot, cSym, ts, balBeforeCancel);
            if (isReplay || sc === 'replay') {
                this._appendReplayAction?.(hot, cSym, {
                    kind: 'cancel_ord',
                    ts,
                    origTicket: removedOrd ? removedOrd.ticket : Number(rawT),
                    symbol: cSym,
                    rawSymbol: removedOrd?.rawSymbol || cSym
                });
            }
        }
        this._persistHot(hot.scopeKey, 'cancel');
        return { success: true };
    };

    engine.isGlobalStealthEnabled = function () {
        try { return localStorage.getItem('tv_stealth_enabled') === '1'; } catch (_) { return false; }
    };

    engine.setGlobalStealthEnabled = function (enabled) {
        const next = Boolean(enabled);
        try { localStorage.setItem('tv_stealth_enabled', next ? '1' : '0'); } catch (_) {}
        if (window.MT5API) window.MT5API.globalStealthEnabled = next;
        this.notifyListeners();
        try {
            window.TradeUIInstance?.renderOnChartWidget?.();
            window.TradeUIInstance?.syncNativeChartLines?.();
        } catch (_) {}
        return next;
    };

    engine._findPaperItemScope = function (ticket, accountId = null) {
        const acc = this.getAccountById(accountId);
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const tNum = Number(ticket);
        const pos = (hot.positions || []).find(p => Number(p.ticket) === tNum) || null;
        const ord = !pos ? ((hot.orders || []).find(o => Number(o.ticket) === tNum) || null) : null;
        return { acc, sc, hot, item: pos || ord, isOrder: Boolean(ord) };
    };

    engine.getStealthTarget = function (ticket, accountId = null) {
        const { hot } = this._findPaperItemScope(ticket, accountId);
        const r = hot && hot.stealthTargets ? hot.stealthTargets[String(ticket)] : null;
        return r ? { ...r } : null;
    };

    engine.getAllStealthTargets = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        return Object.values(hot.stealthTargets || {}).map(r => ({ ...r }));
    };

    engine.setStealthTarget = function ({ ticket, accountId = null, sl = undefined, tp = undefined, hideSl = undefined, hideTp = undefined }) {
        const { acc, hot, item } = this._findPaperItemScope(ticket, accountId);
        if (!item) return { success: false, error: 'Position/Order not found' };
        hot.stealthTargets = hot.stealthTargets || {};
        const key = String(ticket);
        const prev = hot.stealthTargets[key] || { ticket: Number(ticket), account_id: acc.id, symbol: item.symbol, sl: 0, tp: 0, hide_sl: false, hide_tp: false };
        const { ts: stTs } = this._nowIso();
        const nextRule = {
            ...prev,
            ticket: Number(ticket),
            account_id: acc.id,
            symbol: item.symbol,
            updated_at: stTs
        };
        if (hideSl !== undefined) nextRule.hide_sl = Boolean(hideSl);
        if (hideTp !== undefined) nextRule.hide_tp = Boolean(hideTp);
        if (sl !== undefined) {
            const vSl = Number(sl || 0);
            if (nextRule.hide_sl && vSl > 0) {
                nextRule.sl = vSl;
                item.sl = 0;
            } else {
                nextRule.sl = 0;
                item.sl = vSl;
                nextRule.hide_sl = false;
            }
        } else if (nextRule.hide_sl && !(nextRule.sl > 0) && Number(item.sl) > 0) {
            nextRule.sl = Number(item.sl);
            item.sl = 0;
        } else if (!nextRule.hide_sl && nextRule.sl > 0) {
            item.sl = Number(nextRule.sl);
            nextRule.sl = 0;
        }
        if (tp !== undefined) {
            const vTp = Number(tp || 0);
            if (nextRule.hide_tp && vTp > 0) {
                nextRule.tp = vTp;
                item.tp = 0;
            } else {
                nextRule.tp = 0;
                item.tp = vTp;
                nextRule.hide_tp = false;
            }
        } else if (nextRule.hide_tp && !(nextRule.tp > 0) && Number(item.tp) > 0) {
            nextRule.tp = Number(item.tp);
            item.tp = 0;
        } else if (!nextRule.hide_tp && nextRule.tp > 0) {
            item.tp = Number(nextRule.tp);
            nextRule.tp = 0;
        }
        item.update_ts = stTs;
        if (!nextRule.hide_sl && !nextRule.hide_tp) {
            delete hot.stealthTargets[key];
        } else {
            hot.stealthTargets[key] = nextRule;
        }
        this._persistHot(hot.scopeKey, 'stealth');
        try {
            const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
            if (uiNow && window.TradingEngine && window.TradingEngine.getActiveBrokerKey(uiNow.currentSymbol) === 'paper' && typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => requestAnimationFrame(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.()));
            }
        } catch (_) {}
        return { success: true, rule: (hot.stealthTargets[key] ? { ...hot.stealthTargets[key] } : null) };
    };

    engine.deleteStealthTarget = function (ticket, accountId = null, restoreToBroker = false) {
        const { hot, item } = this._findPaperItemScope(ticket, accountId);
        const key = String(ticket);
        const existing = hot && hot.stealthTargets ? hot.stealthTargets[key] : null;
        if (existing) {
            if (restoreToBroker && item) {
                if (existing.hide_sl && Number(existing.sl) > 0) item.sl = Number(existing.sl);
                if (existing.hide_tp && Number(existing.tp) > 0) item.tp = Number(existing.tp);
                item.update_ts = this._nowIso().ts;
            }
            delete hot.stealthTargets[key];
            this._persistHot(hot.scopeKey, 'stealth_del');
        }
        return { success: true };
    };

    engine.getDynamicSlRule = function (ticket, accountId = null) {
        const { hot } = this._findPaperItemScope(ticket, accountId);
        const r = hot && hot.dynRules ? hot.dynRules[String(ticket)] : null;
        return r ? { ...r } : null;
    };

    engine.setDynamicSlRule = function (params = {}) {
        const ticket = params.ticket;
        const { acc, hot, item } = this._findPaperItemScope(ticket, params.accountId || params.account_id);
        if (!item) return { success: false, error: 'Position/Order not found' };
        hot.dynRules = hot.dynRules || {};
        const { ts: dynTs } = this._nowIso();
        const rule = {
            ticket: Number(ticket),
            account_id: acc.id,
            symbol: item.symbol || cleanSym(params.symbol || ''),
            trigger_price: Number(params.triggerPrice || params.trigger_price || 0),
            timeframe: String(params.timeframe || params.fallbackTimeframe || '5'),
            exit_mode: String(params.exitMode || params.exit_mode || 'market'),
            exit_preset: String(params.exitPreset || params.exit_preset || 'last_candle_close'),
            exit_price: Number(params.exitPrice || params.exit_price || 0),
            wick_trail: params.wickTrail !== false && params.wick_trail !== false,
            hard_sl: Number(params.hardSl || params.hard_sl || 0),
            hard_sl_locked: Boolean(params.hardSlLocked || params.hard_sl_locked),
            hide_sl: Boolean(params.hideSl || params.hide_sl),
            state: 'active',
            updated_at: dynTs
        };
        hot.dynRules[String(ticket)] = rule;
        item.update_ts = dynTs;
        this._persistHot(hot.scopeKey, 'dyn_sl');
        return { success: true, rule: { ...rule } };
    };

    engine.deleteDynamicSlRule = function (ticket, accountId = null) {
        const { hot, item } = this._findPaperItemScope(ticket, accountId);
        if (hot && hot.dynRules && hot.dynRules[String(ticket)]) {
            delete hot.dynRules[String(ticket)];
            if (item) item.update_ts = this._nowIso().ts;
            this._persistHot(hot.scopeKey, 'dyn_sl_del');
        }
        return { success: true };
    };

    engine.getTradeEntryTimeframe = function (ticket, accountId = null) {
        const { hot, item } = this._findPaperItemScope(ticket, accountId);
        return (hot && hot.entryTimeframes && hot.entryTimeframes[String(ticket)]) || (item && item.entryTimeframe) || null;
    };

    engine.modifyPosition = function ({ ticket, accountId, sl, tp, hideSl, hideTp, _replayExecTs = null, _scopeOverride = null }) {
        const acc = this.getAccountById(accountId);
        const sc = _scopeOverride || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const pos = (hot.positions || []).find(p => Number(p.ticket) === Number(ticket));
        if (!pos) return { success: false, error: 'Position not found' };
        const cSym = cleanSym(pos.symbol);
        const { ts } = this._nowIso(_replayExecTs || null);
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        this._ensureSymBaseCheckpoint?.(hot, cSym);
        const balBeforeMod = Number(hot.balance || 0);
        const recordPosMod = () => {
            this._recordSymCheckpoint?.(hot, cSym, ts, balBeforeMod);
            if (isReplay || sc === 'replay') {
                this._appendReplayAction?.(hot, cSym, {
                    kind: 'modify_pos',
                    ts,
                    origTicket: pos.ticket,
                    symbol: cSym,
                    rawSymbol: pos.rawSymbol || cSym,
                    sl, tp, hideSl, hideTp
                });
            }
        };
        const syncPaperModifyRedraw = () => {
            try {
                const uiNow = typeof window !== 'undefined' ? window.TradeUIInstance : null;
                if (uiNow && window.TradingEngine && window.TradingEngine.getActiveBrokerKey(uiNow.currentSymbol) === 'paper') {
                    if (typeof requestAnimationFrame === 'function') {
                        requestAnimationFrame(() => requestAnimationFrame(() => {
                            try {
                                const d = uiNow.nativeLines && uiNow.nativeLines.get(Number(ticket));
                                const needSync = Boolean(d && ((sl > 0 && !d.slLine) || (tp > 0 && !d.tpLine)));
                                if (needSync) uiNow.syncNativeChartLines?.();
                                window.TVHoverPriceScale?.redrawVisibleOrderLines?.();
                            } catch (_) {}
                        }));
                    }
                }
            } catch (_) {}
        };
        if (hideSl !== undefined || hideTp !== undefined) {
            this.setStealthTarget({ ticket, accountId: acc.id, sl, tp, hideSl, hideTp });
            const stAfter = hot.stealthTargets && hot.stealthTargets[String(ticket)];
            recordPosMod();
            this._persistHot(hot.scopeKey, 'modify');
            syncPaperModifyRedraw();
            return {
                success: true,
                sl: (stAfter && stAfter.hide_sl && Number(stAfter.sl) > 0) ? Number(stAfter.sl) : pos.sl,
                tp: (stAfter && stAfter.hide_tp && Number(stAfter.tp) > 0) ? Number(stAfter.tp) : pos.tp,
                broker_sl: pos.sl,
                broker_tp: pos.tp
            };
        }
        const curSt = hot.stealthTargets && hot.stealthTargets[String(ticket)];
        if (sl !== undefined && sl !== null) {
            if (curSt && curSt.hide_sl && Number(sl) > 0) curSt.sl = Number(sl);
            else {
                if (curSt) { curSt.hide_sl = false; curSt.sl = 0; }
                pos.sl = Number(sl);
            }
        }
        if (tp !== undefined && tp !== null) {
            if (curSt && curSt.hide_tp && Number(tp) > 0) curSt.tp = Number(tp);
            else {
                if (curSt) { curSt.hide_tp = false; curSt.tp = 0; }
                pos.tp = Number(tp);
            }
        }
        if (curSt && !curSt.hide_sl && !curSt.hide_tp) delete hot.stealthTargets[String(ticket)];
        pos.update_ts = ts;
        recordPosMod();
        this._persistHot(hot.scopeKey, 'modify');
        syncPaperModifyRedraw();
        const stFinal = hot.stealthTargets && hot.stealthTargets[String(ticket)];
        return {
            success: true,
            sl: (stFinal && stFinal.hide_sl && Number(stFinal.sl) > 0) ? Number(stFinal.sl) : pos.sl,
            tp: (stFinal && stFinal.hide_tp && Number(stFinal.tp) > 0) ? Number(stFinal.tp) : pos.tp,
            broker_sl: pos.sl,
            broker_tp: pos.tp
        };
    };

    engine.modifyOrder = function ({ ticket, accountId, price, sl, tp, lots, hideSl, hideTp, reduceOnly, _replayExecTs = null, _scopeOverride = null }) {
        const acc = this.getAccountById(accountId);
        const sc = _scopeOverride || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const ord = (hot.orders || []).find(o => Number(o.ticket) === Number(ticket));
        if (!ord) return { success: false, error: 'Order not found' };
        const cSym = cleanSym(ord.symbol);
        if (reduceOnly !== undefined && reduceOnly !== null) {
            const wantRo = Boolean(reduceOnly);
            if (wantRo) {
                const oppSide = String(ord.type || '').toUpperCase() === 'BUY' ? 'SELL' : 'BUY';
                const oppLots = (hot.positions || [])
                    .filter(p => cleanSym(p.symbol) === cSym && String(p.type || '').toUpperCase() === oppSide)
                    .reduce((accSum, p) => accSum + (Number(p.lots) || 0), 0);
                if (oppLots <= 1e-8) {
                    return { success: false, code: 'REDUCE_ONLY_NO_OPPOSING_POSITION', error: `Reduce-Only requires an open ${oppSide} position on ${cSym}.` };
                }
            }
            ord.reduceOnly = wantRo;
        }
        const { ts } = this._nowIso(_replayExecTs || null);
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        this._ensureSymBaseCheckpoint?.(hot, cSym);
        const balBeforeMod = Number(hot.balance || 0);
        const recordOrdMod = () => {
            this._recordSymCheckpoint?.(hot, cSym, ts, balBeforeMod);
            if (isReplay || sc === 'replay') {
                this._appendReplayAction?.(hot, cSym, {
                    kind: 'modify_ord',
                    ts,
                    origTicket: ord.ticket,
                    symbol: cSym,
                    rawSymbol: ord.rawSymbol || cSym,
                    price, lots, sl, tp, hideSl, hideTp
                });
            }
        };
        if (price != null && Number(price) > 0) {
            ord.price = Number(price);
            ord.requestedPrice = Number(price);
        }
        if (lots != null && Number(lots) > 0) ord.lots = Number(lots);
        if (hideSl !== undefined || hideTp !== undefined) {
            this.setStealthTarget({ ticket, accountId: acc.id, sl, tp, hideSl, hideTp });
            recordOrdMod();
            this._persistHot(hot.scopeKey, 'modify');
            return { success: true, order: ord };
        }
        const curSt = hot.stealthTargets && hot.stealthTargets[String(ticket)];
        if (sl != null) {
            if (curSt && curSt.hide_sl && Number(sl) > 0) curSt.sl = Number(sl);
            else {
                if (curSt) { curSt.hide_sl = false; curSt.sl = 0; }
                ord.sl = Number(sl);
            }
        }
        if (tp != null) {
            if (curSt && curSt.hide_tp && Number(tp) > 0) curSt.tp = Number(tp);
            else {
                if (curSt) { curSt.hide_tp = false; curSt.tp = 0; }
                ord.tp = Number(tp);
            }
        }
        if (curSt && !curSt.hide_sl && !curSt.hide_tp) delete hot.stealthTargets[String(ticket)];
        ord.update_ts = ts;
        recordOrdMod();
        this._persistHot(hot.scopeKey, 'modify');
        const stFinal = hot.stealthTargets && hot.stealthTargets[String(ticket)];
        return {
            success: true,
            order: ord,
            sl: (stFinal && stFinal.hide_sl && Number(stFinal.sl) > 0) ? Number(stFinal.sl) : ord.sl,
            tp: (stFinal && stFinal.hide_tp && Number(stFinal.tp) > 0) ? Number(stFinal.tp) : ord.tp,
            broker_sl: ord.sl,
            broker_tp: ord.tp
        };
    };

    // =========================================================
    // Account Lifecycle: Add, Edit, Set, +/- Funds, Reset, Wipe, Delete
    // =========================================================
    engine.createAccount = async function (opts = {}) {
        const bindMode = opts.brokerBindMode === 'strict_broker_server' ? 'strict_broker_server' : 'any_broker';
        const curFeed = this.getUnderlyingFeedContext(opts.symbol || null);
        const chartCtx = this.getChartDefaultsContext(opts.symbol || null, opts);
        const acc = createDefaultAccountMeta({
            name: String((opts.name && String(opts.name).trim()) || this.buildDefaultAccountName(chartCtx)).trim(),
            currency: String(opts.currency || chartCtx.currency || 'USD').toUpperCase(),
            initialBalance: Math.max(10, Number(opts.initialBalance || 100000)),
            leverage: Math.max(1, Number(opts.leverage || chartCtx.leverage || 100)),
            commissionPerLot: Math.max(0, Number(opts.commissionPerLot || 0)),
            feeMode: opts.feeMode || chartCtx.feeMode || 'custom_lot',
            executionMode: opts.executionMode || chartCtx.executionMode || 'hybrid',
            spreadPips: Math.max(0, Number(opts.spreadPips || 0)),
            replayPermission: opts.replayPermission || chartCtx.replayPermission || 'forward_only',
            tickerMode: opts.tickerMode === 'whitelist' ? 'whitelist' : 'all',
            allowedTickers: Array.isArray(opts.allowedTickers) ? opts.allowedTickers : [],
            brokerBindMode: bindMode,
            boundBrokerKey: bindMode === 'strict_broker_server' ? String(opts.boundBrokerKey || curFeed.brokerKey || 'mt5').toLowerCase() : '',
            boundServer: bindMode === 'strict_broker_server' ? String(opts.boundServer ?? curFeed.server ?? '').trim() : '',
            boundAccountId: bindMode === 'strict_broker_server' ? String(opts.boundAccountId ?? '').trim() : ''
        });
        this._meta.accounts.push(acc);
        writeMetaRegistry(this._meta);

        const now = Date.now();
        for (const sc of ['main', 'replay']) {
            const hot = this._ensureScopeHot(acc.id, sc);
            hot.balance = acc.initialBalance;
            hot.initialBalance = acc.initialBalance;
            await dbStore.putOpenState({ ...hot });
            if (sc === 'main' || acc.replayPermission === 'both_isolated') {
                await dbStore.addLedger({
                    accountId: acc.id,
                    scope: sc,
                    ts: now,
                    time: new Date(now).toISOString(),
                    kind: 'deposit',
                    amount: acc.initialBalance,
                    balanceAfter: acc.initialBalance,
                    note: 'Initial Account Balance'
                });
            }
        }
        writeHotCache(this._hotCache);
        if (opts.switchTab !== false) {
            this.selectTabAccount(acc.id, this.isTabPaperMode());
        } else {
            this.notifyListeners();
        }
        return { success: true, account: acc };
    };

    engine.updateAccount = async function (accountId, patch = {}) {
        const acc = this._meta.accounts.find(a => a.id === accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        if (patch.name != null) acc.name = String(patch.name).trim() || acc.name;
        if (patch.currency != null) acc.currency = String(patch.currency).toUpperCase();
        if (patch.initialBalance != null && Number(patch.initialBalance) > 0) acc.initialBalance = Number(patch.initialBalance);
        if (patch.leverage != null && Number(patch.leverage) >= 1) acc.leverage = Number(patch.leverage);
        if (patch.commissionPerLot != null) acc.commissionPerLot = Math.max(0, Number(patch.commissionPerLot));
        if (patch.feeMode != null) acc.feeMode = String(patch.feeMode || 'custom_lot');
        if (patch.executionMode != null) {
            const reqMode = this.normalizeExecutionMode(patch.executionMode, acc.executionMode || 'hybrid');
            if (reqMode !== acc.executionMode) {
                const chk = this.checkCanSwitchExecutionMode(reqMode, acc.id);
                if (!chk.ok) return { success: false, blocked: true, code: chk.code, mixedSymbols: chk.mixedSymbols, dynConflicts: chk.dynConflicts || [], error: chk.error };
            }
            acc.executionMode = reqMode;
            if (reqMode === 'fyers') {
                this._packPositionsToNetting(acc.id);
            } else {
                this._unpackNettedPositionsToMode(acc.id, reqMode);
            }
        }
        if (patch.spreadPips != null) acc.spreadPips = Math.max(0, Number(patch.spreadPips));
        if (patch.replayPermission != null) acc.replayPermission = patch.replayPermission;
        if (patch.tickerMode != null) acc.tickerMode = patch.tickerMode === 'whitelist' ? 'whitelist' : 'all';
        if (Array.isArray(patch.allowedTickers)) acc.allowedTickers = patch.allowedTickers;
        if (patch.brokerBindMode != null) {
            acc.brokerBindMode = patch.brokerBindMode === 'strict_broker_server' ? 'strict_broker_server' : 'any_broker';
            if (acc.brokerBindMode === 'any_broker') {
                acc.boundBrokerKey = '';
                acc.boundServer = '';
            }
        }
        if (patch.boundBrokerKey != null) acc.boundBrokerKey = String(patch.boundBrokerKey || '').trim().toLowerCase();
        if (patch.boundServer != null) acc.boundServer = String(patch.boundServer || '').trim();
        acc.updatedAt = Date.now();
        writeMetaRegistry(this._meta);
        this._syncEngineActiveState();
        this.notifyListeners();
        if (window.TradeUIInstance) {
            const uiNow = window.TradeUIInstance;
            if (window.TradingEngine?.getActiveBrokerKey?.(uiNow.currentSymbol) === 'paper') {
                uiNow.positions = this.getPositionsForChart ? this.getPositionsForChart(uiNow.currentSymbol) : this.getPositions();
                uiNow.orders = this.getOrdersForChart ? this.getOrdersForChart(uiNow.currentSymbol) : this.getOrders();
            }
            uiNow.syncNativeChartLines?.();
            uiNow.renderOnChartWidget?.();
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => window.TVHoverPriceScale?.redrawVisibleOrderLines?.());
        }
        if (window.TVBrokerPanel) {
            window.TVBrokerPanel.renderOrPatch?.('paper', true);
            window.TVBrokerPanel.syncBadgesToDock?.();
        }
        if (bc) try { bc.postMessage({ type: 'meta', accountId }); } catch (_) {}
        return { success: true, account: acc };
    };

    engine.setBalance = function (amount, accountId = null, scope = null, note = 'Set Balance') {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const nextBal = Math.max(0, Math.round(Number(amount || 0) * 100) / 100);
        const delta = Math.round((nextBal - Number(hot.balance || 0)) * 100) / 100;
        hot.balance = nextBal;
        const now = Date.now();
        dbStore.addLedger({
            accountId: acc.id,
            scope: sc,
            ts: now,
            time: new Date(now).toISOString(),
            kind: 'set_balance',
            amount: delta,
            balanceAfter: nextBal,
            note
        }).catch(() => {});
        this._persistHot(hot.scopeKey, 'balance');
        return { success: true, balance: nextBal };
    };

    engine.adjustBalance = function (delta, accountId = null, scope = null, note = '') {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const d = Number(delta || 0);
        const nextBal = Math.max(0, Math.round((Number(hot.balance || 0) + d) * 100) / 100);
        hot.balance = nextBal;
        const now = Date.now();
        dbStore.addLedger({
            accountId: acc.id,
            scope: sc,
            ts: now,
            time: new Date(now).toISOString(),
            kind: d >= 0 ? 'deposit' : 'withdraw',
            amount: d,
            balanceAfter: nextBal,
            note: note || (d >= 0 ? 'Deposit Funds' : 'Withdraw Funds')
        }).catch(() => {});
        this._persistHot(hot.scopeKey, 'balance');
        return { success: true, balance: nextBal };
    };

    engine.resetAccount = function (newBalance = null, accountId = null, scope = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const target = newBalance != null ? Math.max(10, Number(newBalance)) : Number(hot.initialBalance || acc.initialBalance || 100000);
        hot.initialBalance = target;
        hot.balance = target;
        hot.positions = [];
        hot.orders = [];
        hot.orderLog = [];
        hot.fillLog = [];
        hot.dynRules = {};
        hot.stealthTargets = {};
        hot.symCashDeltas = {};
        hot.replayCheckpoints = {};
        hot.replayActionLog = {};
        hot.replayActionQueue = {};
        hot.replayTicketMap = {};
        hot.replayCursorSec = null;
        if (sc === 'main' && newBalance != null) {
            acc.initialBalance = target;
            writeMetaRegistry(this._meta);
        }
        const now = Date.now();
        dbStore.addLedger({
            accountId: acc.id,
            scope: sc,
            ts: now,
            time: new Date(now).toISOString(),
            kind: 'reset',
            amount: 0,
            balanceAfter: target,
            note: `Reset Balance to ${fmtMoney(target, acc.currency)}`
        }).catch(() => {});
        this._persistHot(hot.scopeKey, 'reset');
        return { success: true, balance: target };
    };

    // Full clean wipe: removes ALL open positions, pending orders, closed history, ledger, replay cursor while preserving account profile!
    engine.cleanWipeAccount = async function (accountId = null, scope = 'all') {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const scopes = scope === 'all' ? ['main', 'replay'] : [scope];
        const now = Date.now();
        for (const sc of scopes) {
            const key = `${acc.id}::${sc}`;
            await dbStore.deleteScopeRows('history', acc.id, sc);
            await dbStore.deleteScopeRows('ledger', acc.id, sc);
            const cleanHot = {
                scopeKey: key,
                accountId: acc.id,
                scope: sc,
                balance: Number(acc.initialBalance || 100000),
                initialBalance: Number(acc.initialBalance || 100000),
                positions: [],
                orders: [],
                orderLog: [],
                fillLog: [],
                nextTicket: 100101,
                dynRules: {},
                stealthTargets: {},
                mergedTargets: {},
                symCashDeltas: {},
                replayCheckpoints: {},
                replayActionLog: {},
                replayActionQueue: {},
                replayTicketMap: {},
                replayCursorSec: null,
                replaySymbol: '',
                replayResolution: ''
            };
            this._hotCache[key] = cleanHot;
            this._historyMemCache.set(key, []);
            this._statsCache.set(key, { totalTrades: 0, wins: 0, losses: 0, netProfit: 0, grossProfit: 0, grossLoss: 0, maxDrawdown: 0 });
            await dbStore.putOpenState(cleanHot);
            if (sc === 'main' || acc.replayPermission === 'both_isolated') {
                await dbStore.addLedger({
                    accountId: acc.id,
                    scope: sc,
                    ts: now,
                    time: new Date(now).toISOString(),
                    kind: 'wipe',
                    amount: Number(acc.initialBalance || 100000),
                    balanceAfter: Number(acc.initialBalance || 100000),
                    note: 'Clean Wipe — fresh start with original account settings'
                });
            }
        }
        writeHotCache(this._hotCache);
        this._syncEngineActiveState();
        this.notifyListeners();
        if (bc) try { bc.postMessage({ type: 'wipe', scopeKey: `${acc.id}::${scopes[0]}`, accountId: acc.id }); } catch (_) {}
        if (window.TradeUIInstance) {
            window.TradeUIInstance.clearAllNativeChartLines?.();
            window.TradeUIInstance.syncNativeChartLines?.();
            window.TradeUIInstance.renderOnChartWidget?.();
        }
        if (window.TVBrokerPanel) window.TVBrokerPanel.renderOrPatch?.('paper', true);
        return { success: true };
    };

    engine.getArchivedAccounts = function () {
        return Array.isArray(this._meta.archivedAccounts) ? this._meta.archivedAccounts.slice() : [];
    };

    engine.deleteAccount = async function (accountId) {
        if (!accountId) return { success: false, error: 'Missing account ID' };
        if (this._meta.accounts.length <= 1) {
            return { success: false, error: 'At least 1 Paper account must exist — use Clean Wipe instead.' };
        }
        const idx = this._meta.accounts.findIndex(a => a.id === accountId);
        if (idx === -1) return { success: false, error: 'Account not found' };
        const deletedAcc = { ...this._meta.accounts[idx] };
        const mainHot = this._hotCache[`${accountId}::main`] || null;
        const [histRows, ledRows, stMain] = await Promise.all([
            dbStore.getAllForScope('history', accountId, 'main', 5000).catch(() => []),
            dbStore.getAllForScope('ledger', accountId, 'main', 5000).catch(() => []),
            dbStore.computeStats(accountId, 'main').catch(() => null)
        ]);
        const archivedEntry = {
            ...deletedAcc,
            archived: true,
            archivedAt: Date.now(),
            summary: {
                balance: mainHot ? Number(mainHot.balance || 0) : Number(deletedAcc.initialBalance || 0),
                equity: mainHot ? Number(mainHot.balance || 0) : Number(deletedAcc.initialBalance || 0),
                netPnl: stMain ? Number(stMain.netProfit || 0) : 0,
                totalTrades: Array.isArray(histRows) ? histRows.length : 0,
                totalLedger: Array.isArray(ledRows) ? ledRows.length : 0
            }
        };
        if (!Array.isArray(this._meta.archivedAccounts)) this._meta.archivedAccounts = [];
        this._meta.archivedAccounts = [
            archivedEntry,
            ...this._meta.archivedAccounts.filter(a => a && a.id !== accountId)
        ].slice(0, 50);

        this._meta.accounts.splice(idx, 1);
        if (this._meta.defaultAccountId === accountId) {
            this._meta.defaultAccountId = this._meta.accounts[0].id;
        }
        writeMetaRegistry(this._meta);
        delete this._hotCache[`${accountId}::main`];
        delete this._hotCache[`${accountId}::replay`];
        this._historyMemCache.delete(`${accountId}::main`);
        this._historyMemCache.delete(`${accountId}::replay`);
        this._statsCache.delete(`${accountId}::main`);
        this._statsCache.delete(`${accountId}::replay`);
        writeHotCache(this._hotCache);
        // Preserve IndexedDB history, ledger & open_state for audit/scalability (do NOT wipe on delete)
        if (window.TVAccountArchiveDB) {
            await window.TVAccountArchiveDB.archiveAccount('paper', {
                accountId: deletedAcc.id,
                canonId: deletedAcc.id,
                label: deletedAcc.name || deletedAcc.id,
                server: deletedAcc.brokerServer || 'Paper',
                currency: deletedAcc.currency || 'USD',
                currencySym: currencySymbol(deletedAcc.currency || 'USD'),
                accountMeta: deletedAcc,
                summary: archivedEntry.summary
            }, {
                history: Array.isArray(histRows) ? histRows : [],
                ledger: Array.isArray(ledRows) ? ledRows : [],
                stats: stMain
            }).catch(() => {});
        }

        if (this.getTabAccountId() === accountId || sessionStorage.getItem(TAB_ACC_KEY) === accountId) {
            this.selectTabAccount(this._meta.accounts[0].id, this.isTabPaperMode());
        } else {
            this.notifyListeners();
        }
        if (bc) try { bc.postMessage({ type: 'delete', accountId }); } catch (_) {}
        if (window.TVBrokerPanel) window.TVBrokerPanel.renderOrPatch?.('paper', true);
        return { success: true };
    };

    engine.restoreArchivedAccount = async function (accountId) {
        if (!accountId || !Array.isArray(this._meta.archivedAccounts)) return { success: false, error: 'Archive not found' };
        const aIdx = this._meta.archivedAccounts.findIndex(a => a && a.id === accountId);
        if (aIdx === -1) return { success: false, error: 'Archived account not found' };
        const acc = { ...this._meta.archivedAccounts[aIdx] };
        delete acc.archived;
        delete acc.archivedAt;
        delete acc.summary;
        this._meta.archivedAccounts.splice(aIdx, 1);
        if (!this._meta.accounts.some(x => x.id === acc.id)) {
            this._meta.accounts.push(acc);
        }
        writeMetaRegistry(this._meta);
        await this.hydrateScope(acc.id, 'main');
        if (window.TVAccountArchiveDB) {
            await window.TVAccountArchiveDB.markActive('paper', acc.id).catch(() => {});
        }
        this.notifyListeners();
        if (window.TVBrokerPanel) window.TVBrokerPanel.renderOrPatch?.('paper', true);
        return { success: true, account: acc };
    };

    engine.purgeArchivedAccount = async function (accountId) {
        if (!accountId) return { success: false };
        if (Array.isArray(this._meta.archivedAccounts)) {
            this._meta.archivedAccounts = this._meta.archivedAccounts.filter(a => a && a.id !== accountId);
            writeMetaRegistry(this._meta);
        }
        await dbStore.deleteAccountAll(accountId);
        if (window.TVAccountArchiveDB) {
            await window.TVAccountArchiveDB.purgeArchive('paper', accountId).catch(() => {});
        }
        if (window.TVBrokerPanel) window.TVBrokerPanel.renderOrPatch?.('paper', true);
        return { success: true };
    };

    engine.clearHistory = function () {
        const acc = this.getAccountById();
        const sc = this.getActiveScope(acc.id);
        this.cleanWipeAccount(acc.id, sc);
        return { success: true };
    };

    // =========================================================
    // Replay Per-Ticker Checkpoints, Time-Travel Queue & Clean/Revert
    // =========================================================
    engine._cloneData = function (v) {
        try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; }
    };

    engine._cloneSymItems = function (arr, cSym) {
        return (Array.isArray(arr) ? arr : [])
            .filter(x => x && cleanSym(x.symbol) === cSym)
            .map(x => this._cloneData(x));
    };

    engine._cloneSymTicketMap = function (mapObj, hot, cSym) {
        const out = {};
        if (!mapObj || typeof mapObj !== 'object') return out;
        const tSet = new Set();
        for (const p of (hot?.positions || [])) { if (p && cleanSym(p.symbol) === cSym) tSet.add(String(p.ticket)); }
        for (const o of (hot?.orders || [])) { if (o && cleanSym(o.symbol) === cSym) tSet.add(String(o.ticket)); }
        for (const [k, v] of Object.entries(mapObj)) {
            if (tSet.has(String(k)) || (v && typeof v === 'object' && v.symbol && cleanSym(v.symbol) === cSym)) {
                out[k] = this._cloneData(v);
            }
        }
        return out;
    };

    engine._restoreSymSlice = function (hot, cSym, snap) {
        if (!hot || !cSym || !snap) return;
        const prevTSet = new Set();
        for (const p of (hot.positions || [])) { if (p && cleanSym(p.symbol) === cSym) prevTSet.add(String(p.ticket)); }
        for (const o of (hot.orders || [])) { if (o && cleanSym(o.symbol) === cSym) prevTSet.add(String(o.ticket)); }

        hot.positions = (hot.positions || []).filter(p => !p || cleanSym(p.symbol) !== cSym);
        hot.orders = (hot.orders || []).filter(o => !o || cleanSym(o.symbol) !== cSym);
        for (const p of (snap.positions || [])) hot.positions.push(this._cloneData(p));
        for (const o of (snap.orders || [])) hot.orders.push(this._cloneData(o));

        const cleanMapForSym = (mapObj, srcObj) => {
            const m = (mapObj && typeof mapObj === 'object') ? mapObj : {};
            for (const k of Object.keys(m)) {
                const v = m[k];
                if (prevTSet.has(String(k)) || (v && typeof v === 'object' && v.symbol && cleanSym(v.symbol) === cSym)) {
                    delete m[k];
                }
            }
            for (const [k, v] of Object.entries(srcObj || {})) {
                m[k] = this._cloneData(v);
            }
            return m;
        };
        hot.stealthTargets = cleanMapForSym(hot.stealthTargets, snap.stealthTargets);
        hot.dynRules = cleanMapForSym(hot.dynRules, snap.dynRules);
        hot.entryTimeframes = cleanMapForSym(hot.entryTimeframes, snap.entryTimeframes);

        hot.symCashDeltas = hot.symCashDeltas || {};
        const curDelta = Number(hot.symCashDeltas[cSym] || 0);
        const tgtDelta = Number(snap.symCashDelta || 0);
        const balDiff = Math.round((tgtDelta - curDelta) * 100) / 100;
        if (balDiff !== 0) {
            hot.balance = Math.round((Number(hot.balance || 0) + balDiff) * 100) / 100;
        }
        hot.symCashDeltas[cSym] = tgtDelta;
    };

    engine._ensureSymBaseCheckpoint = function (hot, cSym) {
        if (!hot || !cSym) return;
        hot.replayCheckpoints = hot.replayCheckpoints || {};
        hot.symCashDeltas = hot.symCashDeltas || {};
        if (!Array.isArray(hot.replayCheckpoints[cSym]) || hot.replayCheckpoints[cSym].length === 0) {
            hot.replayCheckpoints[cSym] = [{
                stateTs: 0,
                symCashDelta: Number(hot.symCashDeltas[cSym] || 0),
                positions: this._cloneSymItems(hot.positions, cSym),
                orders: this._cloneSymItems(hot.orders, cSym),
                stealthTargets: this._cloneSymTicketMap(hot.stealthTargets, hot, cSym),
                dynRules: this._cloneSymTicketMap(hot.dynRules, hot, cSym),
                entryTimeframes: this._cloneSymTicketMap(hot.entryTimeframes, hot, cSym)
            }];
        }
    };

    engine._recordSymCheckpoint = function (hot, cSym, eventTs, balBefore = null) {
        if (!hot || !cSym) return;
        this._ensureSymBaseCheckpoint(hot, cSym);
        hot.symCashDeltas = hot.symCashDeltas || {};
        if (balBefore !== null && Number.isFinite(Number(balBefore))) {
            const d = Math.round((Number(hot.balance || 0) - Number(balBefore)) * 100) / 100;
            if (d !== 0) {
                hot.symCashDeltas[cSym] = Math.round((Number(hot.symCashDeltas[cSym] || 0) + d) * 100) / 100;
            }
        }
        const list = hot.replayCheckpoints[cSym];
        const sTs = Math.max(1, Number(eventTs || Date.now()));
        const entry = {
            stateTs: sTs,
            symCashDelta: Number(hot.symCashDeltas[cSym] || 0),
            positions: this._cloneSymItems(hot.positions, cSym),
            orders: this._cloneSymItems(hot.orders, cSym),
            stealthTargets: this._cloneSymTicketMap(hot.stealthTargets, hot, cSym),
            dynRules: this._cloneSymTicketMap(hot.dynRules, hot, cSym),
            entryTimeframes: this._cloneSymTicketMap(hot.entryTimeframes, hot, cSym)
        };
        if (list.length > 0 && Number(list[list.length - 1].stateTs) === sTs) {
            list[list.length - 1] = entry;
        } else if (list.length === 0 || sTs > Number(list[list.length - 1].stateTs)) {
            list.push(entry);
        } else {
            const kept = list.filter(x => Number(x.stateTs || 0) < sTs);
            kept.push(entry);
            hot.replayCheckpoints[cSym] = kept;
        }
        if (hot.replayCheckpoints[cSym].length > 220) {
            hot.replayCheckpoints[cSym] = [hot.replayCheckpoints[cSym][0], ...hot.replayCheckpoints[cSym].slice(-180)];
        }
    };

    engine._appendReplayAction = function (hot, cSym, action) {
        if (!hot || !cSym || !action) return;
        hot.replayActionLog = hot.replayActionLog || {};
        const list = Array.isArray(hot.replayActionLog[cSym]) ? hot.replayActionLog[cSym] : (hot.replayActionLog[cSym] = []);
        const seq = (hot._replayActionSeq = Number(hot._replayActionSeq || 0) + 1);
        const ts = Number(action.ts || Date.now());
        list.push({
            ...action,
            id: action.id || `act_${ts}_${seq}`,
            seq,
            ts,
            iso: action.iso || new Date(ts).toISOString(),
            symbol: cSym
        });
        if (list.length > 600) list.splice(0, list.length - 600);
    };

    engine._describeQueuedAction = function (act) {
        if (!act) return '';
        if (act.kind === 'place') {
            const p = act.payload || {};
            const side = String(p.type || 'BUY').toUpperCase();
            const ot = String(p.orderType || 'market').toUpperCase();
            const lots = Number(p.lots || 0);
            const px = (ot !== 'MARKET' && Number(p.price) > 0) ? ` @ ${p.price}` : ' @ Mkt';
            return `${side} ${ot} ${lots}${px}`;
        }
        if (act.kind === 'modify_pos') {
            const parts = [];
            if (Number(act.sl) > 0) parts.push(`SL ${act.sl}`);
            if (Number(act.tp) > 0) parts.push(`TP ${act.tp}`);
            return `Modify Pos #${act.origTicket}${parts.length ? ` (${parts.join(' · ')})` : ''}`;
        }
        if (act.kind === 'modify_ord') {
            const parts = [];
            if (Number(act.price) > 0) parts.push(`@${act.price}`);
            if (Number(act.sl) > 0) parts.push(`SL ${act.sl}`);
            if (Number(act.tp) > 0) parts.push(`TP ${act.tp}`);
            return `Modify Ord #${act.origTicket}${parts.length ? ` (${parts.join(' ')})` : ''}`;
        }
        if (act.kind === 'cancel_ord') return `Cancel Order #${act.origTicket}`;
        if (act.kind === 'close_pos') return `${act.closeLots ? `Partial Close ${act.closeLots}` : 'Close'} Pos #${act.origTicket}`;
        return String(act.kind || 'Action');
    };

    engine.getQueuedFutureOrders = function (symbol = null, accountId = null, scope = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return [];
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const qMap = hot.replayActionQueue || {};
        const cSym = symbol ? cleanSym(symbol) : '';
        const list = [];
        const pushArr = (arr) => {
            if (!Array.isArray(arr)) return;
            for (const a of arr) {
                if (!a) continue;
                list.push({
                    ...a,
                    label: this._describeQueuedAction(a),
                    timeIst: formatReplayClockShort(Math.floor(Number(a.ts || 0) / 1000))
                });
            }
        };
        if (cSym) pushArr(qMap[cSym]);
        else {
            for (const arr of Object.values(qMap)) pushArr(arr);
        }
        return list.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0) || Number(a.seq || 0) - Number(b.seq || 0));
    };

    engine.isTimeTravelling = function (symbol = null, accountId = null) {
        const ui = window.TradeUIInstance || window.TradeUI;
        const sym = symbol || (ui && ui.currentSymbol) || window.TVBarReplay?.symbol || '';
        const acc = this.getAccountById(accountId);
        if (!acc) return false;
        const sc = this.getActiveScope(acc.id);
        const isRep = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive()) || sc === 'replay';
        if (!isRep) return false;
        return this.getQueuedFutureOrders(sym, acc.id, sc).length > 0;
    };

    engine.getQueuedActionEta = function (targetTsMs, symbol = null) {
        const rb = window.TVBarReplay;
        if (rb && typeof rb.getQueuedActionEta === 'function') {
            return rb.getQueuedActionEta(targetTsMs, symbol);
        }
        const targetMs = Number(targetTsMs || 0);
        const sym = symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || '';
        const saved = sym && typeof this.getSavedReplayCursor === 'function' ? this.getSavedReplayCursor(sym, null) : null;
        const curSec = Number(saved?.cutoffSec || 0) || Math.floor(Date.now() / 1000);
        const curMs = curSec * 1000;
        const diffMs = Math.max(0, targetMs - curMs);
        const totalMins = diffMs === 0 ? 0 : Math.max(1, Math.ceil(diffMs / 60000));
        const dd = Math.floor(totalMins / 1440);
        const hh = Math.floor((totalMins % 1440) / 60);
        const mm = totalMins % 60;
        const pad2 = (n) => String(n).padStart(2, '0');
        const dhmText = `${pad2(dd)}d ${pad2(hh)}h ${pad2(mm)}m`;
        let tfSec = 3600;
        try {
            const resStr = String(window.tvWidget?.activeChart?.()?.resolution?.() || '60').toUpperCase();
            if (/^\d+$/.test(resStr)) tfSec = Number(resStr) * 60;
            else if (resStr === '1D' || resStr === 'D') tfSec = 86400;
        } catch (_) {}
        const barsLeft = diffMs === 0 ? 0 : Math.max(0, Math.floor(diffMs / (tfSec * 1000)));
        const barWord = barsLeft === 1 ? 'bar' : 'bars';
        const barsText = `~${barsLeft} ${barWord}`;
        return {
            barsLeft,
            barsExact: false,
            barsText,
            barsShort: `~${barsLeft}b`,
            diffMs,
            dd,
            hh,
            mm,
            dhmText,
            combinedText: `${barsText} · ${dhmText}`
        };
    };

    engine.getTimeTravelChartSig = function (symbol = null) {
        if (!this.isTimeTravelling(symbol)) return '';
        const q = this.getQueuedFutureOrders(symbol);
        if (!q.length) return '';
        const curSec = Number(window.TVBarReplay?.cutoffSec || 0);
        return `${q.length}:${q[0].id || ''}:${Math.floor(curSec)}`;
    };

    engine.renderChartTimeTravelBannerHtml = function (symbol = null, theme = {}) {
        if (!this.isTimeTravelling(symbol)) return '';
        const q = this.getQueuedFutureOrders(symbol);
        if (!q.length) return '';
        const isDark = Boolean(theme && theme.isDark);
        const eta = this.getQueuedActionEta(q[0].ts, symbol);
        const etaLabel = `${eta.barsText} · ${eta.dhmText}`;
        return `<div id="tv-native-timetravel-banner" title="Time-Travelling: ${q.length} queued · Next (${escHtml(q[0].label || '')} @ ${escHtml(q[0].timeIst || '')}) in ${escHtml(etaLabel)}" style="margin-top:4px;padding:4px 8px;border-radius:6px;background:${isDark ? 'rgba(245,158,11,0.18)' : 'rgba(245,158,11,0.14)'};border:1px solid rgba(245,158,11,0.55);color:${isDark ? '#fbbf24' : '#b45309'};font-size:10px;font-weight:700;display:flex;flex-direction:column;gap:3px;max-width:340px;pointer-events:auto;cursor:pointer;backdrop-filter:blur(6px);"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span style="white-space:nowrap;">⏳ Time-Travelling · ${q.length} queued</span><div style="display:flex;align-items:center;gap:4px;flex-shrink:0;"><button id="tv-native-tt-ff" type="button" title="Instant fast-forward replay to next queued order (${escHtml(q[0].timeIst || '')})" style="border:1px solid rgba(41,98,255,0.55);background:rgba(41,98,255,0.22);color:${isDark ? '#93c5fd' : '#1d4ed8'};border-radius:4px;padding:1px 6px;font-size:9.5px;font-weight:800;cursor:pointer;flex-shrink:0;">⏩ Fast-Fwd</button><button id="tv-native-tt-view" type="button" style="border:1px solid rgba(245,158,11,0.55);background:rgba(245,158,11,0.24);color:inherit;border-radius:4px;padding:1px 6px;font-size:9.5px;font-weight:800;cursor:pointer;flex-shrink:0;">Queue</button></div></div><div style="font-size:9.5px;font-weight:700;font-variant-numeric:tabular-nums;opacity:0.95;">Next in ${escHtml(etaLabel)}</div></div>`;
    };

    engine.removeQueuedFutureOrder = function (actionId, symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const qMap = hot.replayActionQueue || {};
        const syms = symbol ? [cleanSym(symbol)] : Object.keys(qMap);
        let removed = false;
        for (const s of syms) {
            if (!Array.isArray(qMap[s])) continue;
            const before = qMap[s].length;
            qMap[s] = qMap[s].filter(a => a && String(a.id) !== String(actionId));
            if (qMap[s].length !== before) removed = true;
            if (qMap[s].length === 0) delete qMap[s];
        }
        if (removed) {
            this._persistHot(hot.scopeKey, 'time_travel_queue');
            this.notifyListeners();
            window.TradeUIInstance?.renderOnChartWidget?.();
            window.TVBrokerPanel?.renderOrPatch?.('paper', true);
            window.TVBarReplay?._renderBar?.();
        }
        return { success: removed };
    };

    engine.clearQueuedFutureOrders = function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        if (!hot.replayActionQueue) return { success: true, cleared: 0 };
        let cleared = 0;
        if (symbol) {
            const cSym = cleanSym(symbol);
            cleared = Array.isArray(hot.replayActionQueue[cSym]) ? hot.replayActionQueue[cSym].length : 0;
            delete hot.replayActionQueue[cSym];
        } else {
            for (const arr of Object.values(hot.replayActionQueue)) {
                cleared += Array.isArray(arr) ? arr.length : 0;
            }
            hot.replayActionQueue = {};
        }
        this._persistHot(hot.scopeKey, 'time_travel_queue');
        this.notifyListeners();
        window.TradeUIInstance?.renderOnChartWidget?.();
        window.TVBrokerPanel?.renderOrPatch?.('paper', true);
        window.TVBarReplay?._renderBar?.();
        return { success: true, cleared };
    };

    engine._executeReplayQueuedAction = function (acc, sc, hot, cSym, act, barMs, openPx, spec = null) {
        if (!act || !hot) return null;
        const execTs = Number(act.ts || barMs || Date.now());
        const tMap = hot.replayTicketMap || (hot.replayTicketMap = {});
        const resolveTicket = (origT) => (tMap[String(origT)] !== undefined ? tMap[String(origT)] : origT);
        const ui = window.TradeUIInstance || window.TradeUI;

        if (act.kind === 'place' && act.payload) {
            const p = { ...act.payload };
            const s = spec || this.getSymbolSpec(p.symbol || cSym, acc.id);
            const ref = Number(openPx || p.price || 0);
            let adjBid = ref;
            let adjAsk = ref;
            if (ref > 0 && s && s.spreadPips > 0) {
                const half = (s.spreadPips * s.pipUnit) / 2;
                adjBid = ref - half;
                adjAsk = ref + half;
            }
            if (ref > 0) {
                if (!this._lastQuotesBySym) this._lastQuotesBySym = Object.create(null);
                this._lastQuotesBySym[cSym] = { bid: adjBid, ask: adjAsk, ts: execTs };
                if (ui && cleanSym(ui.currentSymbol) === cSym) {
                    ui.currentBid = adjBid;
                    ui.currentAsk = adjAsk;
                }
            }
            const ordTypeLow = String(p.orderType || 'market').toLowerCase();
            // For market orders, execute at the live replay bar price (price = 0 lets placeOrder read liveAsk/liveBid)
            const res = this.placeOrder({
                ...p,
                accountId: acc.id,
                price: ordTypeLow === 'market' ? 0 : p.price,
                _internalBypass: true,
                _scopeOverride: sc,
                _replayExecTs: execTs
            });
            if (res && res.success && res.ticket && act.origTicket) {
                tMap[String(act.origTicket)] = res.ticket;
            }
            return res;
        }
        if (act.kind === 'modify_pos') {
            let tgtT = resolveTicket(act.origTicket);
            let found = (hot.positions || []).find(p => Number(p.ticket) === Number(tgtT));
            if (!found && this.getExecutionMode(acc.id) === 'fyers') {
                found = (hot.positions || []).find(p => cleanSym(p.symbol) === cSym);
            }
            if (!found) return { success: false, skipped: true };
            return this.modifyPosition({
                ticket: found.ticket,
                accountId: acc.id,
                sl: act.sl,
                tp: act.tp,
                hideSl: act.hideSl,
                hideTp: act.hideTp,
                _scopeOverride: sc,
                _replayExecTs: execTs
            });
        }
        if (act.kind === 'modify_ord') {
            const tgtT = resolveTicket(act.origTicket);
            const found = (hot.orders || []).find(o => Number(o.ticket) === Number(tgtT));
            if (!found) return { success: false, skipped: true };
            return this.modifyOrder({
                ticket: found.ticket,
                accountId: acc.id,
                price: act.price,
                lots: act.lots,
                sl: act.sl,
                tp: act.tp,
                hideSl: act.hideSl,
                hideTp: act.hideTp,
                _scopeOverride: sc,
                _replayExecTs: execTs
            });
        }
        if (act.kind === 'cancel_ord') {
            const tgtT = resolveTicket(act.origTicket);
            const found = (hot.orders || []).find(o => Number(o.ticket) === Number(tgtT));
            if (!found) return { success: false, skipped: true };
            return this.cancelOrder({ ticket: found.ticket, accountId: acc.id, _scopeOverride: sc, _replayExecTs: execTs });
        }
        if (act.kind === 'close_pos') {
            let tgtT = resolveTicket(act.origTicket);
            let found = (hot.positions || []).find(p => Number(p.ticket) === Number(tgtT));
            if (!found && this.getExecutionMode(acc.id) === 'fyers') {
                found = (hot.positions || []).find(p => cleanSym(p.symbol) === cSym && (!act.posType || p.type === act.posType));
            }
            if (!found) return { success: false, skipped: true };
            return this.closePosition(found.ticket, act.closeLots || null, { accountId: acc.id, _scopeOverride: sc, _replayExecTs: execTs });
        }
        return null;
    };

    engine._processQueuedActionsForBar = function (acc, scope, hot, cSym, barMs, openPx = 0, spec = null) {
        if (!hot || !cSym || !hot.replayActionQueue || !Array.isArray(hot.replayActionQueue[cSym]) || hot.replayActionQueue[cSym].length === 0) {
            return { executed: 0, remaining: 0, finishedNow: false };
        }
        const q = hot.replayActionQueue[cSym];
        const due = [];
        const keep = [];
        for (const a of q) {
            if (a && Number(a.ts || 0) <= Number(barMs)) due.push(a);
            else if (a) keep.push(a);
        }
        if (due.length === 0) return { executed: 0, remaining: q.length, finishedNow: false };
        due.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0) || Number(a.seq || 0) - Number(b.seq || 0));
        if (keep.length > 0) hot.replayActionQueue[cSym] = keep;
        else delete hot.replayActionQueue[cSym];

        let executed = 0;
        for (const act of due) {
            const r = this._executeReplayQueuedAction(acc, scope, hot, cSym, act, barMs, openPx, spec);
            if (r && r.success) {
                executed++;
                window.TradeUIInstance?.logActivity?.('Time-Travel', `${this._describeQueuedAction(act)} (${cSym})`);
            }
        }
        const finishedNow = keep.length === 0;
        return { executed, remaining: keep.length, finishedNow };
    };

    engine.processQueuedActionsUpTo = function (symbol, barMs, openPx = 0) {
        const acc = this.getAccountById();
        if (!acc) return { executed: 0, remaining: 0, finishedNow: false };
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cSym = cleanSym(symbol || '');
        if (!cSym) return { executed: 0, remaining: 0, finishedNow: false };
        const spec = this.getSymbolSpec(symbol || cSym, acc.id);
        const res = this._processQueuedActionsForBar(acc, sc, hot, cSym, barMs, openPx, spec);
        if (res.executed > 0 || res.finishedNow) {
            this._persistHot(hot.scopeKey, 'time_travel_exec');
            this.notifyListeners();
            try {
                const ui = window.TradeUIInstance;
                if (ui && window.TradingEngine?.getActiveBrokerKey(ui.currentSymbol) === 'paper') {
                    ui.positions = this.getPositionsForChart ? this.getPositionsForChart(ui.currentSymbol) : this.getPositions();
                    ui.orders = this.getOrdersForChart ? this.getOrdersForChart(ui.currentSymbol) : this.getOrders();
                    ui.syncNativeChartLines?.();
                    ui.renderOnChartWidget?.();
                }
                window.TVBrokerPanel?.renderOrPatch?.('paper', true);
            } catch (_) {}
            if (res.finishedNow) {
                window.FyersAPI?.showToast?.(`Time-Travel complete for ${cSym} — all queued orders replayed`, 'success');
            }
        }
        return res;
    };

    engine.cleanWipeSymbol = async function (symbol, accountId = null, scope = null) {
        const cSym = cleanSym(symbol || '');
        if (!cSym) return { success: false, error: 'Missing symbol' };
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false, error: 'Account not found' };
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const emptySnap = { symCashDelta: 0, positions: [], orders: [], stealthTargets: {}, dynRules: {}, entryTimeframes: {} };
        this._restoreSymSlice(hot, cSym, emptySnap);
        if (hot.symCashDeltas) delete hot.symCashDeltas[cSym];
        if (hot.replayCheckpoints) delete hot.replayCheckpoints[cSym];
        if (hot.replayActionLog) delete hot.replayActionLog[cSym];
        if (hot.replayActionQueue) delete hot.replayActionQueue[cSym];
        hot.orderLog = (hot.orderLog || []).filter(o => !o || cleanSym(o.symbol) !== cSym);
        hot.fillLog = (hot.fillLog || []).filter(f => !f || cleanSym(f.symbol) !== cSym);

        const memHist = this._historyMemCache.get(hot.scopeKey) || [];
        this._historyMemCache.set(hot.scopeKey, memHist.filter(h => !h || cleanSym(h.symbol) !== cSym));

        await dbStore.deleteSymbolRowsAfterTs('history', acc.id, sc, cSym, -Infinity);
        await dbStore.deleteSymbolRowsAfterTs('ledger', acc.id, sc, cSym, -Infinity);
        const now = Date.now();
        await dbStore.addLedger({
            accountId: acc.id,
            scope: sc,
            symbol: cSym,
            ts: now,
            time: new Date(now).toISOString(),
            kind: 'wipe',
            amount: 0,
            balanceAfter: hot.balance,
            note: `Clean Ticker ${cSym} — fresh start`
        }).catch(() => {});

        this._persistHot(hot.scopeKey, 'history_changed');
        await this.hydrateScope(acc.id, sc);
        window.TradeUIInstance?.clearAllNativeChartLines?.();
        window.TradeUIInstance?.syncNativeChartLines?.();
        window.TradeUIInstance?.renderOnChartWidget?.();
        window.TVBrokerPanel?.renderOrPatch?.('paper', true);
        window.TVBarReplay?._renderBar?.();
        return { success: true, symbol: cSym };
    };

    engine._rollbackSymbolToCutoff = async function (accId, sc, hot, cSym, cutoffMs) {
        const cps = Array.isArray(hot.replayCheckpoints && hot.replayCheckpoints[cSym]) ? hot.replayCheckpoints[cSym] : [];
        let targetCp = null;
        for (let i = cps.length - 1; i >= 0; i--) {
            if (Number(cps[i].stateTs || 0) <= cutoffMs) {
                targetCp = cps[i];
                break;
            }
        }
        if (targetCp) {
            this._restoreSymSlice(hot, cSym, targetCp);
            hot.replayCheckpoints[cSym] = cps.filter(cp => Number(cp.stateTs || 0) <= cutoffMs);
        } else {
            // Fallback for legacy pre-checkpoint trades
            const allHist = await dbStore.getAllForScope('history', accId, sc, 5000);
            const futureHist = allHist.filter(h => h && cleanSym(h.symbol) === cSym && Number(h.close_ts || Date.parse(h.close_time) || 0) > cutoffMs);
            const futurePnlSum = futureHist.reduce((s, h) => s + Number(h.profit || 0), 0);
            hot.positions = (hot.positions || []).filter(p => cleanSym(p.symbol) !== cSym || Number(p.open_ts || Date.parse(p.open_time) || 0) <= cutoffMs);
            hot.orders = (hot.orders || []).filter(o => cleanSym(o.symbol) !== cSym || Number(o.ts || Date.parse(o.time) || 0) <= cutoffMs);
            hot.balance = Math.round((Number(hot.balance || 0) - futurePnlSum) * 100) / 100;
        }
        hot.orderLog = (hot.orderLog || []).filter(o => !o || cleanSym(o.symbol) !== cSym || Number(o.ts || 0) <= cutoffMs);
        hot.fillLog = (hot.fillLog || []).filter(f => !f || cleanSym(f.symbol) !== cSym || Number(f.ts || 0) <= cutoffMs);
        const memHist = this._historyMemCache.get(hot.scopeKey) || [];
        this._historyMemCache.set(hot.scopeKey, memHist.filter(h => !h || cleanSym(h.symbol) !== cSym || Number(h.close_ts || Date.parse(h.close_time) || 0) <= cutoffMs));
        await dbStore.deleteSymbolRowsAfterTs('history', accId, sc, cSym, cutoffMs);
        await dbStore.deleteSymbolRowsAfterTs('ledger', accId, sc, cSym, cutoffMs);
    };

    engine.getOtherTickersStateStats = function (symbol = null, accountId = null, scope = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { openCount: 0, pendingCount: 0, historyCount: 0, totalCount: 0, activeSymbols: [] };
        const sc = scope || this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const ui = window.TradeUIInstance || window.TradeUI;
        const cSym = cleanSym(symbol || (ui && ui.currentSymbol) || hot.replaySymbol || '');
        const symSet = new Set();
        let openCount = 0;
        let pendingCount = 0;
        for (const p of (hot.positions || [])) {
            const ps = cleanSym(p?.symbol || '');
            if (p && (!cSym || ps !== cSym)) {
                openCount++;
                if (ps) symSet.add(ps);
            }
        }
        for (const o of (hot.orders || [])) {
            const os = cleanSym(o?.symbol || '');
            if (o && (!cSym || os !== cSym)) {
                pendingCount++;
                if (os) symSet.add(os);
            }
        }
        const historyCount = (this._historyMemCache.get(hot.scopeKey) || []).filter(h => h && (!cSym || cleanSym(h.symbol) !== cSym)).length;
        return {
            openCount,
            pendingCount,
            historyCount,
            totalCount: openCount + pendingCount + historyCount,
            activeSymbols: Array.from(symSet)
        };
    };

    // Replay Rewind Guard Helpers (Per-Ticker Scoped + Time-Travel Queue Support)
    engine.getReplayConflictStats = async function (targetCutoffSec, accountId = null, symbol = null) {
        const acc = this.getAccountById(accountId);
        if (!acc || !this.canTradeReplay(acc.id).ok) {
            return {
                hasConflict: false,
                canTimeTravel: false,
                futureOpen: 0,
                futurePending: 0,
                futureClosed: 0,
                futureActions: 0,
                existingQueued: 0,
                otherTickersCount: 0,
                otherTickersOpen: 0,
                otherTickersPending: 0,
                otherTickersHistory: 0,
                otherActiveSymbols: [],
                symbol: ''
            };
        }
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cutoffMs = Number(targetCutoffSec) * 1000;
        const ui = window.TradeUIInstance || window.TradeUI;
        const cSym = cleanSym(symbol || (ui && ui.currentSymbol) || hot.replaySymbol || '');
        const matchSym = (sym) => !cSym || cleanSym(sym) === cSym;

        const futureOpen = (hot.positions || []).filter(p => p && matchSym(p.symbol) && Number(p.open_ts || Date.parse(p.open_time) || 0) > cutoffMs).length;
        const futurePending = (hot.orders || []).filter(o => o && matchSym(o.symbol) && Number(o.ts || Date.parse(o.time) || 0) > cutoffMs).length;
        const futureClosed = cSym
            ? await dbStore.countSymbolHistoryAfterTs(acc.id, sc, cSym, cutoffMs)
            : await dbStore.countHistoryAfterTs(acc.id, sc, cutoffMs);
        const symLog = cSym && hot.replayActionLog && Array.isArray(hot.replayActionLog[cSym]) ? hot.replayActionLog[cSym] : [];
        const futureActions = symLog.filter(a => a && Number(a.ts || 0) > cutoffMs).length;
        const symQueue = cSym && hot.replayActionQueue && Array.isArray(hot.replayActionQueue[cSym]) ? hot.replayActionQueue[cSym] : [];
        const existingQueued = symQueue.filter(a => a && Number(a.ts || 0) > cutoffMs).length;

        const other = cSym ? this.getOtherTickersStateStats(cSym, acc.id, sc) : { openCount: 0, pendingCount: 0, historyCount: 0, totalCount: 0, activeSymbols: [] };
        const canTimeTravel = (futureActions > 0 || futurePending > 0 || futureOpen > 0);

        return {
            symbol: cSym,
            hasConflict: (futureOpen + futurePending + futureClosed + futureActions) > 0,
            canTimeTravel,
            futureOpen,
            futurePending,
            futureClosed,
            futureActions,
            existingQueued,
            otherTickersCount: other.totalCount,
            otherTickersOpen: other.openCount,
            otherTickersPending: other.pendingCount,
            otherTickersHistory: other.historyCount,
            otherActiveSymbols: other.activeSymbols
        };
    };

    engine.rewindReplayAfter = async function (targetCutoffSec, mode = 'revert_ticker', accountId = null, symbol = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = this.getActiveScope(acc.id);
        if (mode === 'wipe_all' || mode === 'wipe_replay') {
            await this.cleanWipeAccount(acc.id, sc);
            return { success: true, mode: 'wipe_all' };
        }
        const ui = window.TradeUIInstance || window.TradeUI;
        const cSym = cleanSym(symbol || (ui && ui.currentSymbol) || this._ensureScopeHot(acc.id, sc).replaySymbol || '');
        if (mode === 'clean_ticker') {
            if (cSym) return await this.cleanWipeSymbol(cSym, acc.id, sc);
            await this.cleanWipeAccount(acc.id, sc);
            return { success: true, mode: 'clean_ticker' };
        }

        const hot = this._ensureScopeHot(acc.id, sc);
        const cutoffMs = Number(targetCutoffSec) * 1000;
        if (mode === 'time_travel' && cSym) {
            hot.replayActionLog = hot.replayActionLog || {};
            hot.replayActionQueue = hot.replayActionQueue || {};
            const symLog = Array.isArray(hot.replayActionLog[cSym]) ? hot.replayActionLog[cSym] : [];
            const extracted = symLog.filter(a => a && Number(a.ts || 0) > cutoffMs);
            hot.replayActionLog[cSym] = symLog.filter(a => a && Number(a.ts || 0) <= cutoffMs);

            // Backwards-compatible synthesis if any live open pos / pending order > cutoffMs lacks an actionLog entry
            const trackedOrigTickets = new Set(extracted.map(a => String(a.origTicket || '')));
            for (const o of (hot.orders || [])) {
                const oTs = Number(o?.ts || Date.parse(o?.time) || 0);
                if (o && cleanSym(o.symbol) === cSym && oTs > cutoffMs && !trackedOrigTickets.has(String(o.ticket))) {
                    const [sidePart, ...typeParts] = String(o.type || 'BUY_LIMIT').split('_');
                    extracted.push({
                        id: `act_syn_${o.ticket}_${oTs}`,
                        seq: ++hot._replayActionSeq || 1,
                        kind: 'place',
                        ts: oTs,
                        origTicket: o.ticket,
                        symbol: cSym,
                        rawSymbol: o.rawSymbol || cSym,
                        payload: { symbol: o.rawSymbol || cSym, type: sidePart, orderType: typeParts.join('_').toLowerCase() || 'limit', lots: o.lots, price: o.price, sl: o.sl, tp: o.tp, comment: o.comment || 'Replay Order', entryTimeframe: o.entryTimeframe || null }
                    });
                }
            }
            for (const p of (hot.positions || [])) {
                const pTs = Number(p?.open_ts || Date.parse(p?.open_time) || 0);
                if (p && cleanSym(p.symbol) === cSym && pTs > cutoffMs && !trackedOrigTickets.has(String(p.ticket))) {
                    const stRule = hot.stealthTargets && hot.stealthTargets[String(p.ticket)];
                    const slSyn = (stRule && stRule.hide_sl && Number(stRule.sl) > 0) ? Number(stRule.sl) : p.sl;
                    const tpSyn = (stRule && stRule.hide_tp && Number(stRule.tp) > 0) ? Number(stRule.tp) : p.tp;
                    extracted.push({
                        id: `act_synp_${p.ticket}_${pTs}`,
                        seq: ++hot._replayActionSeq || 1,
                        kind: 'place',
                        ts: pTs,
                        origTicket: p.ticket,
                        symbol: cSym,
                        rawSymbol: p.rawSymbol || cSym,
                        payload: { symbol: p.rawSymbol || cSym, type: p.type, orderType: 'market', lots: p.lots, price: 0, sl: slSyn, tp: tpSyn, hideSl: Boolean(stRule && stRule.hide_sl), hideTp: Boolean(stRule && stRule.hide_tp), productType: p.productType || 'INTRADAY', comment: p.comment || 'Replay Trade', entryTimeframe: p.entryTimeframe || null }
                    });
                }
            }

            const existingQ = Array.isArray(hot.replayActionQueue[cSym]) ? hot.replayActionQueue[cSym] : [];
            const mergedById = new Map();
            for (const a of existingQ) { if (a && Number(a.ts || 0) > cutoffMs) mergedById.set(String(a.id), a); }
            for (const a of extracted) { if (a) mergedById.set(String(a.id), a); }
            const merged = Array.from(mergedById.values()).sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0) || Number(a.seq || 0) - Number(b.seq || 0));
            if (merged.length > 0) hot.replayActionQueue[cSym] = merged;
            else delete hot.replayActionQueue[cSym];

            await this._rollbackSymbolToCutoff(acc.id, sc, hot, cSym, cutoffMs);
        } else if (cSym) {
            // 'revert_ticker' or 'revert_future': discard future log & queue for THIS ticker only and roll back state
            if (hot.replayActionLog && Array.isArray(hot.replayActionLog[cSym])) {
                hot.replayActionLog[cSym] = hot.replayActionLog[cSym].filter(a => a && Number(a.ts || 0) <= cutoffMs);
            }
            if (hot.replayActionQueue && Array.isArray(hot.replayActionQueue[cSym])) {
                const remQ = hot.replayActionQueue[cSym].filter(a => a && Number(a.ts || 0) <= cutoffMs);
                if (remQ.length > 0) hot.replayActionQueue[cSym] = remQ;
                else delete hot.replayActionQueue[cSym];
            }
            await this._rollbackSymbolToCutoff(acc.id, sc, hot, cSym, cutoffMs);
        } else {
            const futureHist = (await dbStore.getAllForScope('history', acc.id, sc, 5000))
                .filter(h => Number(h.close_ts || Date.parse(h.close_time) || 0) > cutoffMs);
            const futurePnlSum = futureHist.reduce((s, h) => s + Number(h.profit || 0), 0);
            hot.positions = (hot.positions || []).filter(p => Number(p.open_ts || Date.parse(p.open_time) || 0) <= cutoffMs);
            hot.orders = (hot.orders || []).filter(o => Number(o.ts || Date.parse(o.time) || 0) <= cutoffMs);
            hot.balance = Math.round((Number(hot.balance || 0) - futurePnlSum) * 100) / 100;
            await dbStore.deleteAfterTs(acc.id, sc, cutoffMs);
        }

        hot.replayCursorSec = Number(targetCutoffSec);
        this._persistHot(hot.scopeKey, 'history_changed');
        await this.hydrateScope(acc.id, sc);
        window.TradeUIInstance?.clearAllNativeChartLines?.();
        window.TradeUIInstance?.syncNativeChartLines?.();
        window.TradeUIInstance?.renderOnChartWidget?.();
        window.TVBrokerPanel?.renderOrPatch?.('paper', true);
        window.TVBarReplay?._renderBar?.();
        return { success: true, mode, queuedCount: cSym && hot.replayActionQueue?.[cSym]?.length || 0 };
    };

    engine.saveReplayCursor = function (cutoffSec, symbol = '', resolution = '') {
        if (!this.isTabPaperMode()) return;
        const acc = this.getAccountById();
        if (!acc || !this.canTradeReplay(acc.id).ok) return;
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.replayCursorSec = Number(cutoffSec || 0) || null;
        hot.replayOwnerTabId = this.getTabId();
        if (symbol) hot.replaySymbol = symbol;
        if (resolution) hot.replayResolution = resolution;
        this._persistHot(hot.scopeKey, 'cursor');
    };

    engine.clearReplayCursor = function (accountId = null, scope = null, opts = {}) {
        const preserveQueue = Boolean(opts && opts.preserveQueue);
        const list = accountId ? [this.getAccountById(accountId)].filter(Boolean) : this.getAccounts();
        for (const acc of list) {
            const scopes = scope ? [scope] : (acc.replayPermission === 'both_isolated' ? ['replay', 'main'] : ['main']);
            for (const sc of scopes) {
                const key = `${acc.id}::${sc}`;
                const hot = this._hotCache[key];
                if (!hot) continue;
                const hasQueue = Boolean(hot.replayActionQueue && Object.keys(hot.replayActionQueue).length > 0);
                if (hot.replayCursorSec || hot.replaySymbol || hot.replayResolution || (!preserveQueue && hasQueue)) {
                    hot.replayCursorSec = null;
                    hot.replaySymbol = '';
                    hot.replayResolution = '';
                    if (!preserveQueue) {
                        if (hasQueue) hot.replayActionQueue = {};
                        hot.replayTicketMap = {};
                    }
                    writeHotCache(this._hotCache);
                    dbStore.putOpenState({ ...hot }).catch(() => {});
                }
            }
        }
        this._syncSandboxBorder();
        this.publishTabPresence?.(false);
    };

    // =========================================================
    // Account Switcher Popover Section + Paper Account CRUD Modal
    // =========================================================
    const PaperAccountsUI = {
        renderPopoverSection(pop, opts = {}) {
            const { cleanSym = '', rawSym = '', isDark = false, border = '#2a2e39', cardBg = '#1a1e2b', fg = '#e5e7eb', muted = '#9ca3af', bg = '#131722' } = opts;
            const checkSym = rawSym || cleanSym;
            const isTabPaper = engine.isTabPaperMode();
            const activePaperId = engine.getTabAccountId();
            const accounts = engine.getAccounts();
            const replayActive = Boolean(window.TVBarReplay && window.TVBarReplay.isActive());

            const eligibleAccounts = accounts.filter(acc => engine.isAccountEligibleForChart(acc.id, { symbol: checkSym, replayActive }).ok);
            const hiddenCount = accounts.length - eligibleAccounts.length;

            const rows = eligibleAccounts.map(acc => {
                const isCur = isTabPaper && acc.id === activePaperId;
                const sum = engine.getAccountSummary(acc.id);
                const elig = engine.isAccountEligibleForChart(acc.id, { symbol: checkSym, replayActive });
                const symOk = elig.symOk;
                const repOk = elig.modeOk;
                const permBadge = acc.replayPermission === 'replay_dedicated'
                    ? '<span style="padding:1px 4px;border-radius:3px;background:rgba(139,92,246,0.18);color:#a78bfa;font-size:9px;font-weight:700;">REPLAY</span>'
                    : (acc.replayPermission === 'both_isolated'
                        ? '<span style="padding:1px 4px;border-radius:3px;background:rgba(14,165,233,0.18);color:#38bdf8;font-size:9px;font-weight:700;">FWD+RPL</span>'
                        : '');
                const tickBadge = acc.tickerMode === 'whitelist' && acc.allowedTickers?.length
                    ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(245,158,11,0.16);color:#f59e0b;font-size:9px;font-weight:700;">${escHtml(acc.allowedTickers.slice(0, 2).join(','))}${acc.allowedTickers.length > 2 ? '…' : ''}</span>`
                    : '';
                const bindAccSuffix = (acc.boundAccountId && String(acc.boundAccountId).toLowerCase() !== String(acc.boundServer || '').toLowerCase()) ? ` #${acc.boundAccountId}` : '';
                const bindBadge = acc.brokerBindMode === 'strict_broker_server'
                    ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(59,130,246,0.16);color:#60a5fa;font-size:9px;font-weight:700;">🔒 ${escHtml((acc.boundServer || acc.boundBrokerKey || 'STRICT') + bindAccSuffix)}</span>`
                    : '';
                const feeBadge = acc.feeMode === 'fyers_prime'
                    ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(41,98,255,0.14);color:#2962ff;font-size:9px;font-weight:700;">FYERS Prime</span>`
                    : (acc.feeMode === 'fyers_standard'
                        ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(41,98,255,0.14);color:#2962ff;font-size:9px;font-weight:700;">FYERS Fees</span>`
                        : '');
                const chartConf = cleanSym ? engine.getSameChartPendingConflict(cleanSym, acc.id) : { hasConflict: false };
                const confBadge = chartConf.hasConflict
                    ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(245,158,11,0.18);color:#f59e0b;font-size:9px;font-weight:800;" title="${escHtml(chartConf.reason)}">⚠ ${escHtml(chartConf.shortLabel || `Pending ${cleanSym}`)}</span>`
                    : '';
                const rowBorder = isCur ? '#2962ff' : (chartConf.hasConflict ? 'rgba(245,158,11,0.45)' : border);
                const rowBg = isCur ? (isDark ? 'rgba(41,98,255,0.14)' : 'rgba(41,98,255,0.08)') : cardBg;
                const warnTxt = !symOk
                    ? (engine.canTradeSymbol(cleanSym, acc.id).reason || `Restricts ${escHtml(cleanSym)}`)
                    : (!repOk
                        ? 'No Replay Perm'
                        : (chartConf.hasConflict ? escHtml(chartConf.reason) : `${acc.leverage}:1 · ${acc.currency}`));
                return `
                    <div class="tv-paper-sw-row" data-paper-id="${escHtml(acc.id)}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;margin-bottom:4px;border-radius:6px;border:1px solid ${rowBorder};background:${rowBg};cursor:pointer;opacity:${symOk ? '1' : '0.68'};transition:background-color 60ms ease,border-color 60ms ease;">
                        <div style="min-width:0;">
                            <div style="display:flex;align-items:center;gap:5px;font-weight:700;font-size:11px;flex-wrap:wrap;">
                                <span style="width:7px;height:7px;border-radius:50%;background:${isCur ? '#2962ff' : '#787b86'};flex-shrink:0;"></span>
                                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(acc.name)}</span>
                                ${isCur ? '<span style="padding:1px 5px;border-radius:3px;background:#2962ff;color:#fff;font-size:8.5px;font-weight:700;">TAB ACTIVE</span>' : ''}
                                ${permBadge}${feeBadge}${tickBadge}${bindBadge}${confBadge}
                            </div>
                            <div style="font-size:9.5px;color:${symOk && repOk && !chartConf.hasConflict ? muted : '#f59e0b'};margin-top:2px;">${warnTxt}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                            <div style="text-align:right;font-weight:700;font-size:11px;font-variant-numeric:tabular-nums;">${fmtMoney(sum.equity, acc.currency)}</div>
                            <button type="button" class="tv-paper-sw-edit tv-pm-btn" data-paper-id="${escHtml(acc.id)}" title="Edit / Clean / Reset" style="height:24px;min-width:24px;padding:0 6px;border-radius:5px;border:1px solid ${border};background:${bg};color:${fg};font-size:11px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;">⚙</button>
                        </div>
                    </div>
                `;
            }).join('');

            return `
                <style>
                    #tv-acc-sw-paper-box .tv-pm-btn { transition: background-color 60ms ease, border-color 60ms ease, color 60ms ease, transform 60ms ease; }
                    #tv-acc-sw-paper-box .tv-pm-btn:hover { background:${isDark ? '#2a2e39' : '#f0f3fa'} !important; }
                    #tv-acc-sw-paper-box .tv-pm-btn:active { transform:scale(0.97); }
                    #tv-acc-sw-paper-box .tv-pm-pri:hover { background:#1e53e5 !important; border-color:#1e53e5 !important; }
                    #tv-acc-sw-paper-box .tv-paper-sw-row:hover { background:${isDark ? '#2a2e39' : '#f0f3fa'} !important; }
                </style>
                <div id="tv-acc-sw-paper-box" style="margin-bottom:8px;padding:8px;border-radius:8px;border:1px solid ${isTabPaper ? '#2962ff' : border};background:${isTabPaper ? (isDark ? 'rgba(41,98,255,0.10)' : 'rgba(41,98,255,0.05)') : cardBg};">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
                        <div style="display:flex;align-items:center;gap:6px;">
                            <span style="padding:1px 5px;border-radius:4px;background:#7c3aed;color:#fff;font-size:9px;font-weight:800;letter-spacing:0.3px;">PAPER</span>
                            <span style="font-weight:700;font-size:11px;">This Tab Execution</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;">
                            ${isTabPaper
                                ? `<button id="tv-paper-sw-exit" class="tv-pm-btn" type="button" style="padding:4px 8px;border-radius:5px;border:1px solid #089981;background:rgba(8,153,129,0.14);color:#089981;font-size:10.5px;font-weight:700;cursor:pointer;">Switch Tab to Live</button>`
                                : `<button id="tv-paper-sw-enter" class="tv-pm-btn tv-pm-pri" type="button" style="padding:4px 8px;border-radius:5px;border:1px solid #2962ff;background:#2962ff;color:#fff;font-size:10.5px;font-weight:700;cursor:pointer;">Use Paper Here</button>`}
                            <button id="tv-paper-sw-add" class="tv-pm-btn" type="button" title="New Paper Account" style="padding:4px 8px;border-radius:5px;border:1px solid ${border};background:${bg};color:${fg};font-size:10.5px;font-weight:600;cursor:pointer;">+ New</button>
                        </div>
                    </div>
                    ${rows || `<div style="padding:8px;text-align:center;color:${muted};font-size:10.5px;">${replayActive ? `No Paper account matches Replay criteria for <strong>${escHtml(cleanSym || 'chart')}</strong>.` : `No Paper account matches <strong>${escHtml(cleanSym || 'chart')}</strong> / server / Forward mode.`} Click <strong>+ New</strong> to create one.</div>`}
                    ${hiddenCount > 0 ? `<div style="font-size:9.5px;color:${muted};padding:3px 2px 0;">${hiddenCount} account${hiddenCount > 1 ? 's' : ''} hidden (${replayActive ? 'doesn\'t match Replay / ticker / server' : 'Replay-only or bound to another chart / server'})</div>` : ''}
                </div>
            `;
        },

        bindPopoverEvents(pop) {
            if (!pop) return;
            const enterBtn = pop.querySelector('#tv-paper-sw-enter');
            if (enterBtn) {
                enterBtn.onclick = (e) => {
                    e.stopPropagation();
                    pop.style.display = 'none';
                    engine.setTabPaperMode(true, engine.getTabAccountId());
                    window.FyersAPI?.showToast?.(`Tab locked to Paper Mode (${engine.getAccountById()?.name})`, 'info');
                };
            }
            const exitBtn = pop.querySelector('#tv-paper-sw-exit');
            if (exitBtn) {
                exitBtn.onclick = (e) => {
                    e.stopPropagation();
                    pop.style.display = 'none';
                    engine.setTabPaperMode(false);
                    window.FyersAPI?.showToast?.('Returned this tab to Live Broker routing', 'success');
                };
            }
            const addBtn = pop.querySelector('#tv-paper-sw-add');
            if (addBtn) {
                addBtn.onclick = (e) => {
                    e.stopPropagation();
                    pop.style.display = 'none';
                    this.openAccountModal(null);
                };
            }
            pop.querySelectorAll('.tv-paper-sw-edit').forEach(btn => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const id = btn.getAttribute('data-paper-id');
                    pop.style.display = 'none';
                    this.openAccountModal(id);
                };
            });
            pop.querySelectorAll('.tv-paper-sw-row').forEach(row => {
                row.onclick = (e) => {
                    if (e.target && e.target.closest('.tv-paper-sw-edit')) return;
                    e.stopPropagation();
                    const id = row.getAttribute('data-paper-id');
                    pop.style.display = 'none';
                    engine.selectTabAccount(id, true);
                    const acc = engine.getAccountById(id);
                    window.FyersAPI?.showToast?.(`Paper Mode active: ${acc ? acc.name : id}`, 'info');
                };
            });
        },

        openAccountModal(accountId = null, opts = {}) {
            const existing = document.getElementById('tv-paper-account-modal');
            if (existing) existing.remove();
            const isEdit = Boolean(accountId);
            const acc = isEdit ? engine.getAccountById(accountId) : null;
            const curTheme = (window.TradeUIInstance && window.TradeUIInstance.getTheme) ? window.TradeUIInstance.getTheme() : { isDark: true };
            const isDark = Boolean(curTheme && curTheme.isDark);
            const bg = isDark ? '#131722' : '#ffffff';
            const cardBg = isDark ? '#1e222d' : '#f8fafc';
            const border = isDark ? '#2a2e39' : '#d1d5db';
            const fg = isDark ? '#e5e7eb' : '#131722';
            const muted = isDark ? '#9ca3af' : '#64748b';
            const hoverBg = isDark ? '#2a2e39' : '#f0f3fa';
            const activeBg = isDark ? '#363a45' : '#e0e3eb';
            const sum = isEdit ? engine.getAccountSummary(acc.id) : null;

            const overlay = document.createElement('div');
            overlay.id = 'tv-paper-account-modal';
            overlay.style.cssText = 'position:fixed;inset:0;z-index:100095;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:8px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif;';
            overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

            const curFeed = engine.getUnderlyingFeedContext();
            const chartCtx = isEdit ? null : engine.getChartDefaultsContext(null, opts);
            const hasChartSym = Boolean(chartCtx && chartCtx.symbol);
            const hasFeedBind = Boolean(curFeed && (curFeed.server || curFeed.accountId || curFeed.brokerKey));
            const isReplayCreate = Boolean(!isEdit && (opts.isReplay ?? (chartCtx && chartCtx.isReplay)));
            const vals = {
                name: acc ? acc.name : (opts.defaultName || engine.buildDefaultAccountName(chartCtx)),
                currency: acc ? acc.currency : chartCtx.currency,
                initialBalance: acc ? acc.initialBalance : 100000,
                balanceNow: sum ? sum.balance : 100000,
                leverage: acc ? acc.leverage : chartCtx.leverage,
                commissionPerLot: acc ? (acc.commissionPerLot || 0) : 0,
                feeMode: (acc && acc.feeMode) ? acc.feeMode : (chartCtx ? chartCtx.feeMode : 'custom_lot'),
                executionMode: (acc && acc.executionMode) ? acc.executionMode : (chartCtx ? chartCtx.executionMode : 'mt5'),
                spreadPips: acc ? (acc.spreadPips || 0) : 0,
                replayPermission: acc ? acc.replayPermission : (opts.defaultReplayPermission || (isReplayCreate ? 'replay_dedicated' : chartCtx.replayPermission)),
                tickerMode: acc ? acc.tickerMode : (opts.defaultTickerMode || (hasChartSym ? 'whitelist' : 'all')),
                allowedTickers: acc && acc.allowedTickers ? acc.allowedTickers.join(', ') : (opts.defaultAllowedTickers || (chartCtx && chartCtx.symbol) || ''),
                brokerBindMode: acc ? (acc.brokerBindMode === 'strict_broker_server' ? 'strict_broker_server' : 'any_broker') : (opts.defaultBrokerBindMode || (hasFeedBind ? 'strict_broker_server' : 'any_broker')),
                boundBrokerKey: acc && acc.boundBrokerKey ? acc.boundBrokerKey : (curFeed.brokerKey || 'mt5'),
                boundServer: acc && acc.boundServer ? acc.boundServer : (curFeed.server || ''),
                boundAccountId: acc && acc.boundAccountId ? acc.boundAccountId : (curFeed.accountId || '')
            };

            const ctxSummary = chartCtx
                ? `${chartCtx.symbol || 'Active Chart'}${chartCtx.tfLabel ? ` · ${chartCtx.tfLabel}` : ''} · ${(chartCtx.server || chartCtx.brokerKey || 'MT5').toUpperCase()}${chartCtx.accountId && String(chartCtx.accountId).toLowerCase() !== String(chartCtx.server || '').toLowerCase() ? ` #${chartCtx.accountId}` : ''} (${chartCtx.currency})${isReplayCreate ? ' · Backtest Only' : ' · Forward Only'}`
                : '';

            overlay.innerHTML = `
                <style>
                    #tv-paper-account-modal * { box-sizing:border-box; }
                    #tv-paper-account-modal .tv-pm-card {
                        width:460px; max-width:calc(100vw - 16px); max-height:calc(100dvh - 16px);
                        display:flex; flex-direction:column; overflow:hidden;
                        background:${bg}; color:${fg}; border:1px solid ${border}; border-radius:10px;
                        box-shadow:0 16px 40px rgba(0,0,0,0.36);
                    }
                    #tv-paper-account-modal .tv-pm-hdr {
                        display:flex; align-items:center; justify-content:space-between; gap:8px;
                        padding:12px 16px; border-bottom:1px solid ${border}; flex-shrink:0;
                    }
                    #tv-paper-account-modal .tv-pm-body {
                        padding:12px 16px; overflow-y:auto; overscroll-behavior:contain; flex:1 1 auto;
                    }
                    #tv-paper-account-modal .tv-pm-ftr {
                        display:flex; justify-content:flex-end; align-items:center; gap:8px;
                        padding:10px 16px; border-top:1px solid ${border}; background:${bg}; flex-shrink:0;
                    }
                    #tv-paper-account-modal .tv-pm-grid {
                        display:grid; grid-template-columns:1fr 1fr; gap:10px; font-size:12px;
                    }
                    #tv-paper-account-modal .tv-pm-span2 { grid-column:span 2; }
                    #tv-paper-account-modal .tv-pm-lbl {
                        display:block; font-size:11px; color:${muted}; margin-bottom:4px; font-weight:600;
                    }
                    #tv-paper-account-modal .tv-pm-ctrl {
                        width:100%; height:34px; padding:0 10px; border-radius:6px;
                        border:1px solid ${border}; background:${cardBg}; color:${fg}; font-size:12.5px;
                        font-family:inherit; outline:none; transition:border-color 80ms ease, box-shadow 80ms ease;
                    }
                    #tv-paper-account-modal .tv-pm-ctrl:focus {
                        border-color:#2962ff; box-shadow:0 0 0 2px rgba(41,98,255,0.18);
                    }
                    #tv-paper-account-modal .tv-pm-b {
                        position:relative; z-index:0; display:inline-flex; align-items:center; justify-content:center; gap:5px;
                        height:32px; padding:0 12px; border-radius:6px; border:1px solid ${border};
                        background:transparent; color:${fg}; font-family:inherit; font-size:12.5px; font-weight:600;
                        cursor:pointer; white-space:nowrap; user-select:none;
                        transition:background-color 60ms ease, border-color 60ms ease, color 60ms ease, transform 60ms ease;
                    }
                    #tv-paper-account-modal .tv-pm-b:hover { background:${hoverBg}; }
                    #tv-paper-account-modal .tv-pm-b:active { background:${activeBg}; transform:scale(0.98); }
                    #tv-paper-account-modal .tv-pm-ico {
                        all:unset; box-sizing:border-box; width:28px; height:28px; border-radius:6px;
                        display:inline-flex; align-items:center; justify-content:center; cursor:pointer; color:${muted};
                        transition:background-color 60ms ease, color 60ms ease, transform 60ms ease;
                    }
                    #tv-paper-account-modal .tv-pm-ico:hover { background:${hoverBg}; color:${fg}; }
                    #tv-paper-account-modal .tv-pm-ico:active { background:${activeBg}; transform:scale(0.94); }
                    #tv-paper-account-modal .tv-pm-pri {
                        background:#2962ff; border-color:#2962ff; color:#ffffff;
                    }
                    #tv-paper-account-modal .tv-pm-pri:hover { background:#1e53e5; border-color:#1e53e5; }
                    #tv-paper-account-modal .tv-pm-pri:active { background:#1848cc; transform:scale(0.98); }
                    #tv-paper-account-modal .tv-pm-ctx {
                        margin-bottom:10px; padding:6px 10px; border-radius:6px; background:${cardBg}; border:1px solid ${border};
                        font-size:11px; color:${muted}; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;
                    }
                    @media (max-width: 540px) {
                        #tv-paper-account-modal .tv-pm-card { width:100%; max-height:calc(100dvh - 14px); }
                        #tv-paper-account-modal .tv-pm-hdr { padding:10px 12px; }
                        #tv-paper-account-modal .tv-pm-body { padding:10px 12px; }
                        #tv-paper-account-modal .tv-pm-ftr { padding:9px 12px; }
                        #tv-paper-account-modal .tv-pm-ftr .tv-pm-b { flex:1; height:36px; }
                        #tv-paper-account-modal .tv-pm-grid { grid-template-columns:1fr; gap:8px; }
                        #tv-paper-account-modal .tv-pm-span2 { grid-column:span 1; }
                        #tv-paper-account-modal .tv-pm-ctrl { height:36px; font-size:13px; }
                    }
                </style>
                <div class="tv-pm-card">
                    <div class="tv-pm-hdr">
                        <div style="font-weight:700;font-size:14px;display:flex;align-items:center;gap:7px;">
                            <span style="padding:2px 6px;border-radius:4px;background:#7c3aed;color:#fff;font-size:10px;font-weight:700;">PAPER</span>
                            <span>${isEdit ? 'Manage Paper Account' : 'Create Paper Account'}</span>
                        </div>
                        <button type="button" id="tv-pm-close" class="tv-pm-ico" aria-label="Close" title="Close">
                            <svg width="14" height="14" viewBox="0 0 17 17" fill="currentColor"><path d="m.58 1.42.82-.82 15 15-.82.82z"></path><path d="m.58 15.58 15-15 .82.82-15 15z"></path></svg>
                        </button>
                    </div>
                    <div class="tv-pm-body">
                        ${ctxSummary ? `<div class="tv-pm-ctx"><span>Defaults matched to chart</span><strong style="color:${fg};word-break:break-word;">${escHtml(ctxSummary)}</strong></div>` : ''}
                        <div class="tv-pm-grid">
                            <div class="tv-pm-span2">
                                <label class="tv-pm-lbl">Account Name</label>
                                <input id="tv-pm-name" class="tv-pm-ctrl" type="text" value="${escHtml(vals.name)}">
                            </div>
                            <div>
                                <label class="tv-pm-lbl">Currency</label>
                                <select id="tv-pm-cur" class="tv-pm-ctrl">
                                    ${['USD', 'INR', 'EUR', 'GBP', 'JPY'].map(c => `<option value="${c}" ${vals.currency === c ? 'selected' : ''}>${c}</option>`).join('')}
                                </select>
                            </div>
                            <div>
                                <label class="tv-pm-lbl">${isEdit ? 'Reset Default Balance' : 'Starting Balance'}</label>
                                <input id="tv-pm-initbal" class="tv-pm-ctrl" type="number" min="10" step="100" value="${vals.initialBalance}">
                            </div>
                            <div>
                                <label class="tv-pm-lbl">Leverage (e.g. 5 = 1:5, 100 = 1:100)</label>
                                <input id="tv-pm-lev" class="tv-pm-ctrl" type="number" min="1" max="2000" value="${vals.leverage}">
                            </div>
                            <div>
                                <label class="tv-pm-lbl">Synthetic Spread (pips · 0 = chart)</label>
                                <input id="tv-pm-spread" class="tv-pm-ctrl" type="number" min="0" step="0.1" value="${vals.spreadPips}" title="Fixed Spread Pips (0 = chart spread)">
                            </div>

                            <div class="tv-pm-span2">
                                <label class="tv-pm-lbl">Order Execution &amp; Position Mode</label>
                                <select id="tv-pm-execmode" class="tv-pm-ctrl">
                                    ${(() => {
                                        const chkHyb = isEdit ? engine.checkCanSwitchExecutionMode('hybrid', acc.id) : { ok: true };
                                        const chkMt5 = isEdit ? engine.checkCanSwitchExecutionMode('mt5', acc.id) : { ok: true };
                                        const chkNet = isEdit ? engine.checkCanSwitchExecutionMode('fyers', acc.id) : { ok: true };
                                        const opts = [
                                            { val: 'hybrid', chk: chkHyb, lbl: 'Hybrid 1-Way Hedging (Independent Tickets · Mergeable TP/SL · Lock Flip)' },
                                            { val: 'mt5', chk: chkMt5, lbl: 'MT5 Hedging Mode (Independent Tickets · SL/TP per Ticket)' },
                                            { val: 'fyers', chk: chkNet, lbl: 'FYERS Netting Mode (Merged Net Qty · 0→0 Exit / Flip)' }
                                        ];
                                        return opts.map(o => {
                                            const dis = Boolean(isEdit && vals.executionMode !== o.val && !o.chk.ok);
                                            const sel = vals.executionMode === o.val ? 'selected' : '';
                                            return `<option value="${o.val}" ${sel} ${dis ? `disabled title="${escHtml(o.chk.error || '')}"` : ''}>${o.lbl}${dis ? ' (Blocked — Cleanup Required)' : ''}</option>`;
                                        }).join('');
                                    })()}
                                </select>
                                ${(() => {
                                    if (!isEdit) return '';
                                    const blocks = ['hybrid', 'mt5', 'fyers']
                                        .filter(m => m !== vals.executionMode)
                                        .map(m => ({ m, chk: engine.checkCanSwitchExecutionMode(m, acc.id) }))
                                        .filter(x => !x.chk.ok);
                                    if (!blocks.length) return '';
                                    return `<div style="margin-top:5px;padding:6px 8px;border-radius:6px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.32);font-size:11px;color:#d97706;line-height:1.35;">${blocks.map(b => `<div>• <b>${b.m === 'hybrid' ? 'Hybrid' : (b.m === 'fyers' ? 'Netting' : 'Hedging')}</b>: ${escHtml(b.chk.error)}</div>`).join('')}</div>`;
                                })()}
                            </div>

                            <div class="tv-pm-span2">
                                <label class="tv-pm-lbl">Brokerage &amp; Taxes Structure</label>
                                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                                    <select id="tv-pm-feemode" class="tv-pm-ctrl" style="flex:1 1 210px;">
                                        <option value="custom_lot" ${vals.feeMode === 'custom_lot' ? 'selected' : ''}>Custom Per Lot (${vals.currency === 'INR' ? '₹' : '$'}/lot)</option>
                                        <option value="fyers_standard" ${vals.feeMode === 'fyers_standard' ? 'selected' : ''}>FYERS Official Standard (NSE/BSE/MCX · ₹20 cap)</option>
                                        <option value="fyers_prime" ${vals.feeMode === 'fyers_prime' ? 'selected' : ''}>FYERS Official Prime (NSE/BSE/MCX · ₹15 cap)</option>
                                    </select>
                                    <div id="tv-pm-comm-wrap" style="display:${vals.feeMode === 'custom_lot' ? 'flex' : 'none'};align-items:center;gap:5px;flex:0 0 120px;">
                                        <input id="tv-pm-comm" class="tv-pm-ctrl" type="number" min="0" step="0.5" value="${vals.commissionPerLot}" title="Commission per lot" placeholder="0 / lot">
                                    </div>
                                </div>
                                <div id="tv-pm-fyers-fee-note" style="display:${vals.feeMode !== 'custom_lot' ? 'block' : 'none'};margin-top:5px;padding:6px 8px;border-radius:6px;background:${cardBg};border:1px solid ${border};font-size:11px;color:${muted};line-height:1.35;">
                                    Uses the exact same FYERS Official Calculator (Brokerage + STT/CTT + Exch Txn + SEBI + Stamp + 18% GST) as live Fyers P&amp;L &amp; History.
                                </div>
                            </div>

                            <div class="tv-pm-span2">
                                <label class="tv-pm-lbl">Bar Replay Trading Permission</label>
                                <select id="tv-pm-replay" class="tv-pm-ctrl">
                                    <option value="forward_only" ${vals.replayPermission === 'forward_only' ? 'selected' : ''}>Forward Live-Market Only (Replay Trading Blocked)</option>
                                    <option value="replay_dedicated" ${vals.replayPermission === 'replay_dedicated' ? 'selected' : ''}>Replay Dedicated Backtest (Main Ledger = Replay)</option>
                                    <option value="both_isolated" ${vals.replayPermission === 'both_isolated' ? 'selected' : ''}>Both — Live + Isolated Replay Sub-Ledger</option>
                                </select>
                            </div>

                            <div class="tv-pm-span2">
                                <label class="tv-pm-lbl">Tradable Ticker Restriction</label>
                                <select id="tv-pm-tickmode" class="tv-pm-ctrl" style="margin-bottom:6px;">
                                    <option value="all" ${vals.tickerMode === 'all' ? 'selected' : ''}>Any / All Tickers Allowed</option>
                                    <option value="whitelist" ${vals.tickerMode === 'whitelist' ? 'selected' : ''}>Specific Tickers Only (comma-separated, * wildcards supported)</option>
                                </select>
                                <input id="tv-pm-ticklist" class="tv-pm-ctrl" type="text" placeholder="e.g. XAUUSD, EURUSD, NSE:*" value="${escHtml(vals.allowedTickers)}" style="display:${vals.tickerMode === 'whitelist' ? 'block' : 'none'};">
                            </div>

                            <div class="tv-pm-span2">
                                <label class="tv-pm-lbl">Broker &amp; Server Scope Binding</label>
                                <select id="tv-pm-bindmode" class="tv-pm-ctrl" style="margin-bottom:6px;">
                                    <option value="any_broker" ${vals.brokerBindMode === 'any_broker' ? 'selected' : ''}>Any Broker Feed (Shared Across Brokers for Matching Ticker)</option>
                                    <option value="strict_broker_server" ${vals.brokerBindMode === 'strict_broker_server' ? 'selected' : ''}>Strict Broker + Server Bound (Isolate Orders/Execution by Feed Server)</option>
                                </select>
                                <div id="tv-pm-bindwrap" style="display:${vals.brokerBindMode === 'strict_broker_server' ? 'flex' : 'none'};gap:6px;align-items:center;flex-wrap:wrap;">
                                    <select id="tv-pm-bindbroker" class="tv-pm-ctrl" style="width:90px;flex:0 0 90px;">
                                        <option value="mt5" ${vals.boundBrokerKey === 'mt5' ? 'selected' : ''}>MT5</option>
                                        <option value="fyers" ${vals.boundBrokerKey === 'fyers' ? 'selected' : ''}>Fyers</option>
                                    </select>
                                    <input id="tv-pm-bindserver" class="tv-pm-ctrl" type="text" placeholder="Server / Feed (e.g. Deriv-Demo / YA11841)" value="${escHtml(vals.boundServer)}" style="flex:1 1 120px;min-width:0;">
                                    <input id="tv-pm-bindaccount" class="tv-pm-ctrl" type="text" placeholder="Account ID (optional)" value="${escHtml(vals.boundAccountId)}" title="Restrict to exact broker account ID / login (leave blank for any account on that server)" style="flex:1 1 110px;min-width:0;">
                                    <button type="button" id="tv-pm-bindcap" class="tv-pm-b" title="Capture current chart feed broker, server &amp; account" style="height:34px;padding:0 10px;font-size:11.5px;">Current</button>
                                </div>
                            </div>
                        </div>

                        ${isEdit ? `
                            <div style="margin-top:12px;padding:10px;border-radius:8px;border:1px solid ${border};background:${cardBg};">
                                <div style="font-size:11.5px;font-weight:700;margin-bottom:8px;">Balance Adjustments &amp; Maintenance (Current: ${fmtMoney(vals.balanceNow, vals.currency)})</div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                                    <input id="tv-pm-amt" class="tv-pm-ctrl" type="number" step="100" placeholder="Amount" style="flex:1 1 100px;min-width:95px;background:${bg};">
                                    <button type="button" id="tv-pm-dep" class="tv-pm-b" style="border-color:#089981;color:#089981;font-size:11.5px;">+ Add</button>
                                    <button type="button" id="tv-pm-wdr" class="tv-pm-b" style="border-color:#f59e0b;color:#f59e0b;font-size:11.5px;">− Remove</button>
                                    <button type="button" id="tv-pm-setbal" class="tv-pm-b" style="border-color:#2962ff;color:#2962ff;font-size:11.5px;">Set Exact</button>
                                </div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    <button type="button" id="tv-pm-reset" class="tv-pm-b" style="background:${bg};font-size:11.5px;">↺ Reset Balance</button>
                                    <button type="button" id="tv-pm-wipe" class="tv-pm-b" style="border-color:#f59e0b;color:#f59e0b;font-size:11.5px;">Clean Wipe History</button>
                                    ${engine.getAccounts().length > 1 ? `<button type="button" id="tv-pm-del" class="tv-pm-b" style="border-color:#f23645;color:#f23645;font-size:11.5px;margin-left:auto;">Delete Account</button>` : ''}
                                </div>
                            </div>
                        ` : ''}
                    </div>
                    <div class="tv-pm-ftr">
                        <button type="button" id="tv-pm-cancel" class="tv-pm-b">Cancel</button>
                        <button type="button" id="tv-pm-save" class="tv-pm-b tv-pm-pri">${isEdit ? 'Save Changes' : 'Create & Switch Tab'}</button>
                    </div>
                </div>
            `;

            document.body.appendChild(overlay);
            overlay.querySelector('#tv-pm-close').onclick = () => overlay.remove();
            overlay.querySelector('#tv-pm-cancel').onclick = () => overlay.remove();
            const feeModeSel = overlay.querySelector('#tv-pm-feemode');
            const execModeSel = overlay.querySelector('#tv-pm-execmode');
            const commWrap = overlay.querySelector('#tv-pm-comm-wrap');
            const fyersFeeNote = overlay.querySelector('#tv-pm-fyers-fee-note');
            const curSel = overlay.querySelector('#tv-pm-cur');
            const syncFeeModeUi = () => {
                const isCust = feeModeSel.value === 'custom_lot';
                commWrap.style.display = isCust ? 'flex' : 'none';
                fyersFeeNote.style.display = isCust ? 'none' : 'block';
            };
            feeModeSel.onchange = syncFeeModeUi;
            if (!isEdit && curSel) {
                curSel.onchange = () => {
                    if (curSel.value === 'INR' && feeModeSel.value === 'custom_lot') {
                        feeModeSel.value = 'fyers_standard';
                        syncFeeModeUi();
                    }
                };
            }
            const tickModeSel = overlay.querySelector('#tv-pm-tickmode');
            const tickListIn = overlay.querySelector('#tv-pm-ticklist');
            tickModeSel.onchange = () => {
                tickListIn.style.display = tickModeSel.value === 'whitelist' ? 'block' : 'none';
                if (tickModeSel.value === 'whitelist' && !tickListIn.value.trim() && chartCtx && chartCtx.symbol) {
                    tickListIn.value = chartCtx.symbol;
                }
            };

            const bindModeSel = overlay.querySelector('#tv-pm-bindmode');
            const bindWrap = overlay.querySelector('#tv-pm-bindwrap');
            const bindBrokerSel = overlay.querySelector('#tv-pm-bindbroker');
            const bindServerIn = overlay.querySelector('#tv-pm-bindserver');
            const bindAccountIn = overlay.querySelector('#tv-pm-bindaccount');
            const bindCapBtn = overlay.querySelector('#tv-pm-bindcap');
            bindModeSel.onchange = () => {
                bindWrap.style.display = bindModeSel.value === 'strict_broker_server' ? 'flex' : 'none';
                if (bindModeSel.value === 'strict_broker_server' && (!bindServerIn.value.trim() || !bindAccountIn.value.trim())) {
                    const f = engine.getUnderlyingFeedContext();
                    bindBrokerSel.value = f.brokerKey === 'fyers' ? 'fyers' : 'mt5';
                    if (!bindServerIn.value.trim()) bindServerIn.value = f.server || '';
                    if (!bindAccountIn.value.trim()) bindAccountIn.value = f.accountId || '';
                }
            };
            bindCapBtn.onclick = () => {
                const f = engine.getUnderlyingFeedContext();
                bindBrokerSel.value = f.brokerKey === 'fyers' ? 'fyers' : 'mt5';
                bindServerIn.value = f.server || '';
                bindAccountIn.value = f.accountId || '';
            };

            overlay.querySelector('#tv-pm-save').onclick = async () => {
                const payload = {
                    name: overlay.querySelector('#tv-pm-name').value.trim(),
                    currency: overlay.querySelector('#tv-pm-cur').value,
                    initialBalance: Number(overlay.querySelector('#tv-pm-initbal').value || 100000),
                    leverage: Number(overlay.querySelector('#tv-pm-lev').value || 100),
                    feeMode: feeModeSel.value,
                    executionMode: execModeSel ? execModeSel.value : 'mt5',
                    commissionPerLot: Number(overlay.querySelector('#tv-pm-comm').value || 0),
                    spreadPips: Number(overlay.querySelector('#tv-pm-spread').value || 0),
                    replayPermission: overlay.querySelector('#tv-pm-replay').value,
                    tickerMode: tickModeSel.value,
                    allowedTickers: tickListIn.value.split(/[\s,]+/).map(s => s.trim().toUpperCase()).filter(Boolean),
                    brokerBindMode: bindModeSel.value,
                    boundBrokerKey: bindBrokerSel.value,
                    boundServer: bindServerIn.value.trim(),
                    boundAccountId: bindAccountIn ? bindAccountIn.value.trim() : ''
                };
                let savedAcc = null;
                if (isEdit) {
                    const upd = await engine.updateAccount(acc.id, payload);
                    if (upd && upd.success === false) {
                        window.FyersAPI?.showToast?.(upd.error || 'Clean up mixed BUY & SELL orders before switching to Hybrid Mode.', 'warning');
                        return;
                    }
                    savedAcc = upd && upd.account ? upd.account : engine.getAccountById(acc.id);
                    window.FyersAPI?.showToast?.(`Saved "${payload.name}"`, 'success');
                } else {
                    const cr = await engine.createAccount({ ...payload, switchTab: true });
                    savedAcc = cr && cr.account ? cr.account : engine.getAccountById();
                    engine.setTabPaperMode(true, savedAcc ? savedAcc.id : null);
                    window.FyersAPI?.showToast?.(`Created "${payload.name}" & activated Paper Mode`, 'success');
                }
                overlay.remove();
                if (opts && typeof opts.onSaved === 'function') {
                    try { opts.onSaved(savedAcc); } catch (_) {}
                }
            };

            if (isEdit) {
                const getAmt = () => Number(overlay.querySelector('#tv-pm-amt')?.value || 0);
                overlay.querySelector('#tv-pm-dep').onclick = () => {
                    const v = Math.abs(getAmt());
                    if (!(v > 0)) return;
                    engine.adjustBalance(v, acc.id, null, 'Manual Deposit');
                    overlay.remove();
                    this.openAccountModal(acc.id);
                };
                overlay.querySelector('#tv-pm-wdr').onclick = () => {
                    const v = Math.abs(getAmt());
                    if (!(v > 0)) return;
                    engine.adjustBalance(-v, acc.id, null, 'Manual Withdrawal');
                    overlay.remove();
                    this.openAccountModal(acc.id);
                };
                overlay.querySelector('#tv-pm-setbal').onclick = () => {
                    const v = getAmt();
                    if (!Number.isFinite(v) || v < 0) return;
                    engine.setBalance(v, acc.id, null, 'Manual Set Balance');
                    overlay.remove();
                    this.openAccountModal(acc.id);
                };
                overlay.querySelector('#tv-pm-reset').onclick = () => {
                    if (!confirm(`Reset "${acc.name}" balance to ${fmtMoney(acc.initialBalance, acc.currency)} and close open positions?`)) return;
                    engine.resetAccount(acc.initialBalance, acc.id);
                    window.FyersAPI?.showToast?.(`Reset "${acc.name}" balance`, 'info');
                    overlay.remove();
                };
                overlay.querySelector('#tv-pm-wipe').onclick = async () => {
                    if (!confirm(`Clean Wipe "${acc.name}"?\n\nAll open trades, pending orders, closed trade history & ledger entries will be erased permanently, keeping the exact same account settings.`)) return;
                    await engine.cleanWipeAccount(acc.id, 'all');
                    window.FyersAPI?.showToast?.(`Clean wiped "${acc.name}"`, 'success');
                    overlay.remove();
                };
                if (isEdit) window.TVIndicatorStrategy?.attachAccountModalButton?.(overlay, acc);
                const delBtn = overlay.querySelector('#tv-pm-del');
                if (delBtn) {
                    delBtn.onclick = async () => {
                        const mh = engine._hotCache[`${acc.id}::main`] || {}, rh = engine._hotCache[`${acc.id}::replay`] || {};
                        const openN = (Array.isArray(mh.positions) ? mh.positions.length : 0) + (Array.isArray(rh.positions) ? rh.positions.length : 0);
                        const ordN = (Array.isArray(mh.orders) ? mh.orders.length : 0) + (Array.isArray(rh.orders) ? rh.orders.length : 0);
                        const [hRows, lRows] = await Promise.all([dbStore.getAllForScope('history', acc.id, 'main', 5000).catch(() => []), dbStore.getAllForScope('ledger', acc.id, 'main', 5000).catch(() => [])]);
                        const msg = `Archive Paper account "${acc.name}"?\n\nRecords found: ${openN} open pos · ${ordN} pending ord · ${hRows.length} closed trades · ${lRows.length} ledger rows.\n\nIt will NOT be wiped — view, inspect P&L/History, restore, or permanently purge it anytime under Paper → All Accounts → Archived.`;
                        if (!confirm(msg)) return;
                        const r = await engine.deleteAccount(acc.id);
                        if (!r.success) window.FyersAPI?.showToast?.(r.error, 'error');
                        else window.FyersAPI?.showToast?.(`Archived "${acc.name}" — find it in Paper → All Accounts → Archived`, 'info', 5500);
                        overlay.remove();
                    };
                }
            }
        },

        renderAccountSwitcherModal(ui, pillEl, iframeDoc) {
            if (!ui) return;
            let pop = document.getElementById('tv-acc-switcher-popover');
            if (!pop) {
                pop = document.createElement('div');
                pop.id = 'tv-acc-switcher-popover';
                pop.onclick = (e) => e.stopPropagation();
                document.body.appendChild(pop);
            }
            const api = window.MT5API;
            const theme = ui.getTheme ? ui.getTheme() : { isDark: false };
            const isDark = Boolean(theme && theme.isDark);
            const bg = isDark ? '#131722' : '#ffffff';
            const cardBg = isDark ? '#1a1e2b' : '#f8fafc';
            const border = isDark ? '#2a2e39' : '#d1d5db';
            const fg = isDark ? '#e5e7eb' : '#131722';
            const muted = isDark ? '#9ca3af' : '#64748b';

            let topPx = 56;
            let leftPx = 220;
            try {
                const iframes = Array.from(document.querySelectorAll('#tv_chart_container iframe, iframe'));
                let effPill = pillEl;
                let effIframe = null;
                for (const fr of iframes) {
                    try {
                        const doc = fr.contentDocument || (fr.contentWindow && fr.contentWindow.document);
                        const w = doc && doc.getElementById('mt5-trade-widget');
                        if (w) {
                            effIframe = fr;
                            effPill = effPill || doc.getElementById('tv-native-acc-pill');
                            break;
                        }
                    } catch (_) {}
                }
                if (effPill) {
                    const pr = effPill.getBoundingClientRect();
                    const ir = effIframe ? effIframe.getBoundingClientRect() : { top: 0, left: 0 };
                    topPx = Math.max(44, Math.round(ir.top + pr.bottom + 6));
                    leftPx = Math.max(12, Math.min(window.innerWidth - 392, Math.round(ir.left + pr.left)));
                }
            } catch (_) {}

            pop.style.cssText = [
                'position: fixed',
                `top: ${topPx}px`,
                `left: ${leftPx}px`,
                'width: 376px',
                'max-width: calc(100vw - 24px)',
                'max-height: calc(100vh - 96px)',
                'overflow-y: auto',
                'z-index: 100042',
                'display: block',
                `background: ${bg}`,
                `border: 1px solid ${border}`,
                'border-radius: 10px',
                'padding: 10px 11px',
                'box-shadow: 0 16px 38px rgba(0,0,0,0.42)',
                `color: ${fg}`,
                'font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif',
                'font-size: 11.5px'
            ].join(';');

            const rawSym = String(ui.currentSymbol || (api && api.activeSymbol) || 'BTCUSD');
            const cleanSym = rawSym.split(':').pop().toUpperCase().trim();
            const curChartEx = rawSym.includes(':') ? rawSym.split(':')[0].toUpperCase().trim() : '';
            const isIndianMarket = ui._isIndianSymbol(rawSym);
            const activeBrokerKey = (window.TradingEngine && typeof window.TradingEngine.getActiveBrokerKey === 'function')
                ? window.TradingEngine.getActiveBrokerKey(rawSym)
                : (isIndianMarket ? 'fyers' : 'mt5');
            const items = (!isIndianMarket && api && typeof api.getAccountsForTicker === 'function') ? api.getAccountsForTicker(rawSym) : [];

            if (!isIndianMarket && api && typeof api.getSymbolsForAccount === 'function') {
                for (const it of items) {
                    if (!it.symbolKnown && it.account && it.account.is_connected && !ui._accSymFetchAttempted?.has(String(it.account.id))) {
                        if (!ui._accSymFetchAttempted) ui._accSymFetchAttempted = new Set();
                        ui._accSymFetchAttempted.add(String(it.account.id));
                        api.getSymbolsForAccount(it.account.id).then(() => {
                            const p = document.getElementById('tv-acc-switcher-popover');
                            if (p && p.style.display === 'block') ui._renderAccountSwitcherPopover(pillEl, iframeDoc);
                        }).catch(() => {});
                    }
                }
            }

            const supported = items.filter(it => it.supportsSymbol);
            const unsupported = items.filter(it => !it.supportsSymbol);

            const buildAccountTabUrl = (chosen) => {
                const u = new URL(window.location.href);
                u.searchParams.set('account_id', String(chosen.account.id));
                if (chosen.exchange && chosen.supportsSymbol) {
                    u.searchParams.set('symbol', `${chosen.exchange}:${cleanSym}`);
                } else if (!chosen.supportsSymbol) {
                    u.searchParams.delete('symbol');
                }
                return u.toString();
            };

            const renderRow = (it, disabled = false) => {
                const a = it.account;
                const nick = ui._escHtml(a.nickname || a.server || `#${a.login || a.id}`);
                const srv = ui._escHtml(a.server || a.broker_name || 'MT5');
                const loginStr = ui._escHtml(a.login || a.id);
                const bal = Number(a.balance || 0);
                const balTxt = Number.isFinite(bal) ? `$${bal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
                const sameEx = Boolean(!curChartEx || it.exchange === curChartEx);
                const dotCol = a.is_connected ? '#10b981' : '#f23645';
                const rowBorder = it.isActive ? '#2962ff' : border;
                const rowBg = it.isActive ? (isDark ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0.08)') : cardBg;
                const symTag = it.symbolKnown
                    ? (it.supportsSymbol ? `✓ ${ui._escHtml(it.brokerSymbol)}` : `No ${ui._escHtml(cleanSym)}`)
                    : 'MT5';
                const switchHint = !sameEx && it.supportsSymbol ? `↔ Chart ${ui._escHtml(it.exchange)}:${ui._escHtml(cleanSym)}` : '';
                return `
                    <div class="tv-acc-sw-row" data-acc-id="${ui._escHtml(a.id)}" data-disabled="${disabled ? '1' : '0'}" role="button" tabindex="${disabled ? '-1' : '0'}" style="width:100%;box-sizing:border-box;text-align:left;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;margin-bottom:5px;border-radius:7px;border:1px solid ${rowBorder};background:${rowBg};color:${fg};cursor:${disabled ? 'default' : 'pointer'};">
                        <div style="min-width:0;opacity:${disabled ? '0.55' : '1'};">
                            <div style="display:flex;align-items:center;gap:6px;font-weight:800;font-size:11.5px;">
                                <span style="width:7px;height:7px;border-radius:50%;background:${dotCol};flex-shrink:0;"></span>
                                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${nick}</span>
                                ${it.isActive ? `<span style="padding:1px 5px;border-radius:3px;background:#2962ff;color:#fff;font-size:9px;font-weight:800;">ACTIVE</span>` : ''}
                            </div>
                            <div style="font-size:10px;color:${muted};margin-top:2px;">${srv} · #${loginStr}${switchHint ? ` · <span style="color:#60a5fa;">${switchHint}</span>` : ''}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                            <div style="text-align:right;opacity:${disabled ? '0.55' : '1'};">
                                <div style="font-weight:800;font-size:11px;font-variant-numeric:tabular-nums;">${balTxt}</div>
                                <div style="font-size:9.5px;color:${it.supportsSymbol ? '#10b981' : '#f87171'};margin-top:1px;">${symTag}</div>
                            </div>
                            <button type="button" class="tv-acc-sw-newtab" data-acc-id="${ui._escHtml(a.id)}" title="Open ${nick} in a new browser tab" style="display:inline-flex;align-items:center;gap:2px;height:24px;padding:0 7px;border-radius:5px;border:1px solid ${border};background:${bg};color:${fg};font-size:10px;font-weight:700;cursor:pointer;white-space:nowrap;">↗<span>Tab</span></button>
                        </div>
                    </div>
                `;
            };

            const paperHtml = this.renderPopoverSection(pop, { cleanSym, rawSym, isDark, border, cardBg, fg, muted, bg });
            let brokerSectionHtml = '';
            const fApi = isIndianMarket ? (window.FyersAPI || null) : null;
            const fList = (fApi && typeof fApi.getAccounts === 'function') ? fApi.getAccounts() : [];
            const buildFyersTabUrl = (fa) => {
                const u = new URL(window.location.href);
                const key = (fApi && typeof fApi.getUrlAccountKey === 'function')
                    ? fApi.getUrlAccountKey(fa)
                    : (fa.fyId || fa.fy_id || fa.id);
                u.searchParams.set('account_id', String(key));
                if (rawSym) u.searchParams.set('symbol', rawSym);
                return u.toString();
            };
            if (isIndianMarket) {
                const activeFyersAcc = (fApi && typeof fApi.getActiveAccount === 'function') ? fApi.getActiveAccount() : null;
                const activeFyersId = activeFyersAcc ? String(activeFyersAcc.id) : '';
                const fSnap = (fApi && typeof fApi.getReadOnlySnapshot === 'function') ? fApi.getReadOnlySnapshot() : null;
                const fBal = Number(fSnap?.funds?.totalBalance ?? fSnap?.funds?.equity ?? fSnap?.funds?.availableBalance ?? 0) || 0;
                brokerSectionHtml = fList.length > 0
                    ? `
                        <div style="font-size:9.5px;font-weight:700;color:${muted};margin:4px 0 5px;">FYERS · Indian Markets (NSE / BSE / MCX)</div>
                        ${fList.map((fa) => {
                            const fOnline = Boolean(typeof fApi.isAccountExpired === 'function' && !fApi.isAccountExpired(fa));
                            const isCurFyers = Boolean(activeFyersId && String(fa.id) === activeFyersId);
                            const fIsActive = activeBrokerKey === 'fyers' && isCurFyers;
                            const fRowBorder = fIsActive ? '#2962ff' : border;
                            const fRowBg = fIsActive ? (isDark ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0.08)') : cardBg;
                            const fyCode = fa.fyId || fa.fy_id || fa.displayName || 'FYERS';
                            const subName = (fa.displayName && fa.displayName !== fyCode) ? `${fa.displayName} · ` : '';
                            const fBalTxt = (isCurFyers && fOnline)
                                ? `₹${fBal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                : (fOnline ? 'Connected' : 'Expired');
                            return `
                                <div class="tv-acc-sw-fyers-row" data-fy-id="${ui._escHtml(fa.id)}" role="button" tabindex="0" style="width:100%;box-sizing:border-box;text-align:left;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;margin-bottom:5px;border-radius:7px;border:1px solid ${fRowBorder};background:${fRowBg};color:${fg};cursor:pointer;">
                                    <div style="min-width:0;">
                                        <div style="display:flex;align-items:center;gap:6px;font-weight:800;font-size:11.5px;">
                                            <span style="width:7px;height:7px;border-radius:50%;background:${fOnline ? '#10b981' : '#f59e0b'};flex-shrink:0;"></span>
                                            <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${ui._escHtml(fyCode)}</span>
                                            ${fIsActive ? `<span style="padding:1px 5px;border-radius:3px;background:#2962ff;color:#fff;font-size:9px;font-weight:800;">ACTIVE</span>` : ''}
                                        </div>
                                        <div style="font-size:10px;color:${muted};margin-top:2px;">${ui._escHtml(subName)}Read-Only Feed</div>
                                    </div>
                                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                                        <div style="text-align:right;">
                                            <div style="font-weight:800;font-size:11px;font-variant-numeric:tabular-nums;">${fBalTxt}</div>
                                            <div style="font-size:9.5px;color:${fOnline ? '#10b981' : '#f59e0b'};margin-top:1px;">${fOnline ? 'View-Only' : 'Token Expired'}</div>
                                        </div>
                                        <button type="button" class="tv-acc-sw-fyers-newtab" data-fy-id="${ui._escHtml(fa.id)}" title="Open ${ui._escHtml(fyCode)} in a new browser tab" style="display:inline-flex;align-items:center;gap:2px;height:24px;padding:0 7px;border-radius:5px;border:1px solid ${border};background:${bg};color:${fg};font-size:10px;font-weight:700;cursor:pointer;white-space:nowrap;">↗<span>Tab</span></button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    `
                    : `<div style="padding:12px;text-align:center;color:${muted};font-size:11px;">FYERS account not connected. Connect FYERS or use Paper Trading above.</div>`;
            } else {
                brokerSectionHtml = `
                    ${supported.length > 0 ? supported.map(it => renderRow(it, false)).join('') : `<div style="padding:12px;text-align:center;color:${muted};font-size:11px;">No connected MT5 accounts found.</div>`}
                    ${unsupported.length > 0 ? `<div style="font-size:9.5px;font-weight:700;color:${muted};margin:6px 0 4px;">Other accounts (no ${ui._escHtml(cleanSym)})</div>${unsupported.map(it => renderRow(it, true)).join('')}` : ''}
                `;
            }
            pop.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;padding-bottom:6px;border-bottom:1px solid ${border};">
                    <div>
                        <div style="font-weight:800;font-size:12px;">Execution Account · ${ui._escHtml(cleanSym)}</div>
                        <div style="font-size:10px;color:${muted};">${isIndianMarket ? 'Indian Market (NSE / BSE / MCX) · Switch here or ↗ Tab per FYERS account' : 'Click to switch here · ↗ Tab opens a separate tab'}</div>
                    </div>
                    <button id="tv-acc-sw-close" type="button" style="background:none;border:none;color:${muted};font-size:13px;cursor:pointer;padding:0 3px;">✕</button>
                </div>
                ${paperHtml}
                ${brokerSectionHtml}
                <div style="margin-top:6px;padding-top:6px;border-top:1px solid ${border};display:flex;justify-content:flex-end;">
                    <button id="tv-acc-sw-manage" type="button" style="padding:4px 9px;border-radius:5px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:10.5px;font-weight:700;cursor:pointer;">${isIndianMarket ? '⚙ Connect / Manage FYERS Accounts…' : '⚙ Manage / Add Accounts…'}</button>
                </div>
            `;
            this.bindPopoverEvents(pop);
            if (window.TVAccountSwitcherUI && typeof window.TVAccountSwitcherUI.enhance === 'function') {
                window.TVAccountSwitcherUI.enhance(pop);
            }

            const openFyersInNewTab = (fyAccId) => {
                const chosen = fList.find(x => x && String(x.id) === String(fyAccId));
                if (!chosen) return;
                pop.style.display = 'none';
                window.open(buildFyersTabUrl(chosen), '_blank', 'noopener');
            };
            pop.querySelectorAll('.tv-acc-sw-fyers-newtab').forEach(tabBtn => {
                tabBtn.onclick = (e) => {
                    e.stopPropagation();
                    openFyersInNewTab(tabBtn.getAttribute('data-fy-id'));
                };
            });
            pop.querySelectorAll('.tv-acc-sw-fyers-row').forEach(row => {
                row.onauxclick = (e) => {
                    if (e.button === 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        openFyersInNewTab(row.getAttribute('data-fy-id'));
                    }
                };
                row.onclick = async (e) => {
                    const fyAccId = row.getAttribute('data-fy-id');
                    if (e && (e.metaKey || e.ctrlKey || e.shiftKey)) {
                        e.preventDefault();
                        openFyersInNewTab(fyAccId);
                        return;
                    }
                    pop.style.display = 'none';
                    if (window.TradingEngine && typeof window.TradingEngine.setBrokerMode === 'function') {
                        window.TradingEngine.setBrokerMode('fyers');
                    }
                    if (fApi && typeof fApi.setActiveAccount === 'function' && fyAccId) {
                        await fApi.setActiveAccount(fyAccId);
                    }
                    if (window.PaperTrading && typeof window.PaperTrading._syncSandboxBorder === 'function') {
                        window.PaperTrading._syncSandboxBorder();
                    }
                    ui.renderOnChartWidget();
                };
            });

            const closeBtn = pop.querySelector('#tv-acc-sw-close');
            if (closeBtn) closeBtn.onclick = () => { pop.style.display = 'none'; };
            const manageBtn = pop.querySelector('#tv-acc-sw-manage');
            if (manageBtn) {
                manageBtn.onclick = () => {
                    pop.style.display = 'none';
                    if (isIndianMarket) {
                        if (window.FyersUI && typeof window.FyersUI.showModal === 'function') {
                            window.FyersUI.showModal();
                        }
                    } else if (window.MT5UI && typeof window.MT5UI.openConnectModal === 'function') {
                        window.MT5UI.openConnectModal();
                    }
                };
            }
            const openAccountInNewTab = (targetId) => {
                if (!targetId) return;
                const chosen = items.find(x => String(x.account.id) === String(targetId));
                if (!chosen) return;
                pop.style.display = 'none';
                window.open(buildAccountTabUrl(chosen), '_blank', 'noopener');
            };
            pop.querySelectorAll('.tv-acc-sw-newtab').forEach(tabBtn => {
                tabBtn.onclick = (e) => {
                    e.stopPropagation();
                    openAccountInNewTab(tabBtn.getAttribute('data-acc-id'));
                };
            });
            pop.querySelectorAll('.tv-acc-sw-row').forEach(btn => {
                btn.onauxclick = (e) => {
                    if (e.button === 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        openAccountInNewTab(btn.getAttribute('data-acc-id'));
                    }
                };
                btn.onclick = async (e) => {
                    const targetId = btn.getAttribute('data-acc-id');
                    if (e && (e.metaKey || e.ctrlKey || e.shiftKey)) {
                        e.preventDefault();
                        openAccountInNewTab(targetId);
                        return;
                    }
                    if (btn.getAttribute('data-disabled') === '1') return;
                    pop.style.display = 'none';
                    if (!api || !targetId) return;
                    if (window.PaperTrading?.isTabPaperMode?.() || window.TradingEngine?.activeBrokerMode === 'paper') {
                        window.TradingEngine?.setBrokerMode?.('auto');
                    }
                    const chosen = items.find(x => String(x.account.id) === String(targetId));
                    if (!chosen) return;
                    const sameExchange = Boolean(curChartEx && chosen.exchange && curChartEx === chosen.exchange);
                    const nextSym = (!sameExchange && chosen.exchange) ? `${chosen.exchange}:${cleanSym}` : ui.currentSymbol;
                    ui._hasBrokerBidAsk = false;
                    ui.clearAllNativeChartLines();
                    await api.setActiveAccount(targetId, null, sameExchange);
                    const accNow = api.getActiveAccount();
                    const activeId = accNow ? String(accNow.id) : String(targetId);
                    if (nextSym && nextSym !== ui.currentSymbol) {
                        ui.currentSymbol = nextSym;
                    }
                    ui.positions = Array.isArray(api.positions) ? api.positions.filter(p => !p.account_id || String(p.account_id) === activeId) : [];
                    ui.orders = Array.isArray(api.orders) ? api.orders.filter(o => !o.account_id || String(o.account_id) === activeId) : [];
                    if (typeof api.subscribeQuotes === 'function') {
                        api.subscribeQuotes(ui.currentSymbol, null, ui._mt5TickHandler, activeId);
                    }
                    ui.syncNativeChartLines();
                    ui.renderOnChartWidget();
                    if (ui.isOrderTicketOpen) ui.renderSideOrderTicket();
                    if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel();
                    ui.updateBottomLauncherBadge();
                    if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                        const a = chosen.account;
                        window.FyersAPI.showToast(`Switched execution to ${a.nickname || a.server} (#${a.login || a.id})`, 'info');
                    }
                };
            });
        }
    };

    window.PaperAccountsUI = PaperAccountsUI;

    if (window.TradingEngine) {
        const te = window.TradingEngine;
        te.hasNoLiveAccountSetup = function (symbol = null) {
            if (this.getActiveBrokerKey(symbol) === 'paper') return false;
            const market = this.getMarketType(symbol);
            if (market === 'indian') {
                const fList = window.FyersAPI && typeof window.FyersAPI.getAccounts === 'function'
                    ? window.FyersAPI.getAccounts()
                    : (window.FyersAPI && Array.isArray(window.FyersAPI.accounts) ? window.FyersAPI.accounts : []);
                return !Array.isArray(fList) || fList.length === 0;
            }
            const mList = window.MT5API && Array.isArray(window.MT5API.accounts) ? window.MT5API.accounts : [];
            const mActive = window.MT5API && typeof window.MT5API.getActiveAccount === 'function' ? window.MT5API.getActiveAccount() : null;
            return (!Array.isArray(mList) || mList.length === 0) && !mActive;
        };
        te.getNoAccountAvailability = function (symbol = null) {
            if (!this.hasNoLiveAccountSetup(symbol)) return null;
            return {
                enabled: true,
                autoPaperFallback: true,
                reasonCode: 'no_account_auto_paper',
                reason: 'No broker configured — click to auto-connect Default Paper Account'
            };
        };
        te.ensurePaperOnNoAccount = function (symbol = null, reasonLabel = 'No broker account configured') {
            if (!this.hasNoLiveAccountSetup(symbol) || !window.PaperTrading) return false;
            const accs = typeof window.PaperTrading.getAccounts === 'function' ? window.PaperTrading.getAccounts() : [];
            const defId = (window.PaperTrading._meta && window.PaperTrading._meta.defaultAccountId)
                || (accs[0] && accs[0].id)
                || 'paper_default';
            if (typeof window.PaperTrading.setTabPaperMode === 'function') {
                window.PaperTrading.setTabPaperMode(true, defId);
            } else {
                this.setBrokerMode('paper', defId);
            }
            const acc = typeof window.PaperTrading.getAccountById === 'function' ? window.PaperTrading.getAccountById(defId) : null;
            if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                window.FyersAPI.showToast(`${reasonLabel} — auto-connected Default Paper Account (${acc ? acc.name : 'Paper Simulator'}).`, 'info');
            }
            return true;
        };
    }

    // Wire Paper local-DB Stealth/DynSL/Orders cleanly through TradingEngine & keep sandbox border/watermarks synced
    function installPaperAdapterAndSandboxHooks() {
        const te = window.TradingEngine;
        if (te && !te._tvPaperFullParityWired) {
            te._tvPaperFullParityWired = true;
            const paperAd = te.adapters && te.adapters.paper;
            if (paperAd) {
                paperAd.onOrderUpdate = (cb) => engine.onUpdate(() => cb(engine.getOrders()));
                paperAd.setDynamicSlRule = async (p) => engine.setDynamicSlRule(p || {});
                paperAd.deleteDynamicSlRule = async (t, a = null) => engine.deleteDynamicSlRule(t, a);
                paperAd.getDynamicSlRule = (t, a = null) => engine.getDynamicSlRule(t, a);
                paperAd.getTradeEntryTimeframe = (t, a = null) => engine.getTradeEntryTimeframe(t, a);
                paperAd.isGlobalStealthEnabled = () => engine.isGlobalStealthEnabled();
                paperAd.setGlobalStealthEnabled = (en) => engine.setGlobalStealthEnabled(en);
                paperAd.getStealthTarget = (t, a = null) => engine.getStealthTarget(t, a);
                paperAd.getAllStealthTargets = () => engine.getAllStealthTargets();
                paperAd.setStealthTarget = async (p) => engine.setStealthTarget(p || {});
                paperAd.deleteStealthTarget = async (t, a = null, r = false) => engine.deleteStealthTarget(t, a, r);
            }
            const routeSync = (fnName) => {
                const orig = te[fnName]?.bind(te);
                te[fnName] = function (...args) {
                    const ad = this.getActiveAdapter();
                    if (ad && typeof ad[fnName] === 'function') return ad[fnName](...args);
                    if (orig) return orig(...args);
                    return null;
                };
            };
            routeSync('getDynamicSlRule');
            routeSync('getTradeEntryTimeframe');
            routeSync('isGlobalStealthEnabled');
            routeSync('setGlobalStealthEnabled');
            routeSync('getStealthTarget');
            routeSync('getAllStealthTargets');
        }

        const ui = window.TradeUIInstance || window.TradeUI;
        if (ui && !ui._tvPaperOrdersSyncBound) {
            ui._tvPaperOrdersSyncBound = true;
            engine.onUpdate(() => {
                if (window.TradingEngine && window.TradingEngine.getActiveBrokerKey(ui.currentSymbol) === 'paper') {
                    ui.positions = engine.getPositionsForChart ? engine.getPositionsForChart(ui.currentSymbol) : engine.getPositions();
                    ui.orders = engine.getOrdersForChart ? engine.getOrdersForChart(ui.currentSymbol) : engine.getOrders();
                    ui.syncNativeChartLines?.();
                    if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                    ui.updateBottomLauncherBadge?.();
                }
            });
            const origWidget = ui.renderOnChartWidget?.bind(ui);
            if (origWidget) {
                ui.renderOnChartWidget = function (...args) {
                    const out = origWidget(...args);
                    engine._syncSandboxBorder();
                    return out;
                };
            }
        }
        window.addEventListener('mt5_accounts_updated', () => engine._syncSandboxBorder());
        window.addEventListener('fyers_connection_status', () => engine._syncSandboxBorder());
        window.addEventListener('fyers_accounts_updated', () => engine._syncSandboxBorder());
        window.addEventListener('tv:chartReady', () => {
            engine._lastWmSig = null;
            engine._syncSandboxBorder();
        });
        if (window.MT5API && typeof window.MT5API.onAccountUpdate === 'function' && !window._tvPaperAccHooked) {
            window._tvPaperAccHooked = true;
            window.MT5API.onAccountUpdate(() => engine._syncSandboxBorder());
        }
        try {
            const ch = window.tvWidget && typeof window.tvWidget.activeChart === 'function' ? window.tvWidget.activeChart() : null;
            if (ch && typeof ch.onSymbolChanged === 'function' && !ch._tvWmSymHooked) {
                ch._tvWmSymHooked = true;
                ch.onSymbolChanged().subscribe(null, () => {
                    engine._lastWmSig = null;
                    setTimeout(() => engine._syncSandboxBorder(), 80);
                });
            }
        } catch (_) {}
    }

    // Initial sync & refresh UI after IndexedDB hydration kicks off
    installPaperAdapterAndSandboxHooks();
    engine._syncEngineActiveState();
    engine.notifyListeners();
})(window);
