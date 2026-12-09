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
    const SYNC_CHANNEL = 'tv_paper_sync_v1';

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
            spreadPips: 0,
            replayPermission: 'forward_only', // 'forward_only' | 'replay_dedicated' | 'both_isolated'
            tickerMode: 'all', // 'all' | 'whitelist'
            allowedTickers: [],
            brokerBindMode: 'any_broker', // 'any_broker' | 'strict_broker_server'
            boundBrokerKey: '',
            boundServer: '',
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

    function writeHotCache(cache) {
        try {
            localStorage.setItem(HOT_CACHE_KEY, JSON.stringify(cache));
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
        try {
            if (enabled) {
                sessionStorage.setItem(TAB_MODE_KEY, '1');
                if (accountId && this._meta.accounts.some(a => a.id === accountId)) {
                    sessionStorage.setItem(TAB_ACC_KEY, accountId);
                } else if (!sessionStorage.getItem(TAB_ACC_KEY)) {
                    sessionStorage.setItem(TAB_ACC_KEY, this.getTabAccountId());
                }
            } else {
                sessionStorage.removeItem(TAB_MODE_KEY);
            }
        } catch (_) {}
        if (window.TradingEngine) {
            window.TradingEngine.activeBrokerMode = enabled ? 'paper' : (localStorage.getItem('tv_trading_broker_mode') || 'auto');
            if (window.TradingEngine.activeBrokerMode === 'paper' && !enabled) window.TradingEngine.activeBrokerMode = 'auto';
        }
        this._syncEngineActiveState();
        this.notifyListeners();
        if (window.TradingEngine) {
            window.TradingEngine.notifyPositionListeners();
        }
        if (window.TradeUIInstance) {
            window.TradeUIInstance.detectSymbolChange?.();
            window.TradeUIInstance.clearAllNativeChartLines?.();
            window.TradeUIInstance.syncNativeChartLines?.();
            window.TradeUIInstance.renderOnChartWidget?.();
            window.TradeUIInstance.renderHeader?.();
            if (window.TradeUIInstance.isOrderTicketOpen) window.TradeUIInstance.renderSideOrderTicket?.();
        }
        if (window.TVBrokerPanel && typeof window.TVBrokerPanel.renderAll === 'function') {
            window.TVBrokerPanel.syncBadgesToDock?.();
            window.TVBrokerPanel.renderOrPatch?.('paper', true);
        }
    };

    engine.selectTabAccount = function (accountId, enablePaperMode = false) {
        if (!accountId || !this._meta.accounts.some(a => a.id === accountId)) return false;
        try {
            sessionStorage.setItem(TAB_ACC_KEY, accountId);
            if (enablePaperMode) sessionStorage.setItem(TAB_MODE_KEY, '1');
        } catch (_) {}
        this.hydrateScope(accountId, this.getActiveScope(accountId));
        this._syncEngineActiveState();
        if (enablePaperMode && window.TradingEngine) {
            window.TradingEngine.activeBrokerMode = 'paper';
            window.TradingEngine.notifyPositionListeners();
        }
        this.notifyListeners();
        if (window.TradeUIInstance) {
            window.TradeUIInstance.clearAllNativeChartLines?.();
            window.TradeUIInstance.syncNativeChartLines?.();
            window.TradeUIInstance.renderOnChartWidget?.();
            window.TradeUIInstance.renderHeader?.();
        }
        if (window.TVBrokerPanel) {
            window.TVBrokerPanel.syncBadgesToDock?.();
            window.TVBrokerPanel.renderOrPatch?.('paper', true);
        }
        return true;
    };

    engine.getAccounts = function () {
        return (this._meta.accounts || []).map(a => ({ ...a }));
    };

    engine.getAccountById = function (accountId = null) {
        const id = accountId || this.getTabAccountId();
        return (this._meta.accounts || []).find(a => a.id === id) || (this._meta.accounts || [])[0];
    };

    engine.getActiveScope = function (accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return 'main';
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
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
                nextTicket: 100101,
                dynRules: {},
                stealthTargets: {},
                replayCursorSec: null,
                replaySymbol: '',
                replayResolution: ''
            };
        }
        return this._hotCache[key];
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
            label = acc
                ? `PAPER SANDBOX · ${acc.name}${isStrict && acc.boundServer ? ` · ${acc.boundServer}` : ''}`
                : 'PAPER SANDBOX';
            borderCol = '#7c3aed';
            shadowRgba = 'rgba(167,139,250,0.48)';
            glowRgba = 'rgba(124,58,237,0.16)';
            wmHeadline = 'PAPER';
            wmSubline = acc ? `${acc.name} · ${acc.currency || 'USD'} 1:${acc.leverage || 100}` : 'Paper Simulator';
            wmColor = 'rgba(124, 58, 237, 0.13)';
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
            document.body.classList.remove('tv-paper-sandbox-on', 'tv-demo-sandbox-on');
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
        writeHotCache(this._hotCache);
        dbStore.putOpenState({ ...rec }).catch(() => {});
        if (bc) {
            try { bc.postMessage({ type: broadcastReason, scopeKey: targetKey, accountId: acc?.id, ts: Date.now() }); } catch (_) {}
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
                    writeHotCache(this._hotCache);
                    dbStore.putOpenState({ ...rec }).catch(() => {});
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
    })();

    // Cross-tab BroadcastChannel sync
    if (bc) {
        bc.onmessage = (ev) => {
            const msg = ev && ev.data;
            if (!msg) return;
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
            if (window.TradeUIInstance) {
                window.TradeUIInstance.syncNativeChartLines?.();
                window.TradeUIInstance.renderOnChartWidget?.();
            }
            if (window.TVBrokerPanel) {
                window.TVBrokerPanel.renderOrPatch?.('paper', true);
                window.TVBrokerPanel.syncBadgesToDock?.();
            }
        };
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
        return {
            symbol: symClean,
            rawSymbol: rawSym,
            brokerKey: curFeed.brokerKey || 'mt5',
            server: curFeed.server || '',
            tfLabel,
            rawRes,
            currency: defCurrency,
            leverage: defLeverage,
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
        let available = false;
        if (brokerKey === 'fyers') {
            const fAcc = window.FyersAPI && typeof window.FyersAPI.getActiveAccount === 'function' ? window.FyersAPI.getActiveAccount() : null;
            server = String((fAcc && (fAcc.broker_server || fAcc.id || fAcc.name)) || (prefix || 'FYERS')).trim();
            available = Boolean(window.FyersAPI && (window.FyersAPI.isConnected || fAcc));
        } else {
            const m = window.MT5API;
            const mAcc = m && typeof m.getActiveAccount === 'function' ? m.getActiveAccount() : null;
            if (mAcc) {
                server = String(mAcc.server || mAcc.broker || mAcc.name || mAcc.login || '').trim();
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
            available: Boolean(available || server)
        };
    };

    engine.canTradeFeed = function (symbol = null, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc || acc.brokerBindMode !== 'strict_broker_server') return { ok: true };
        const ctx = this.getUnderlyingFeedContext(symbol);
        const reqBroker = String(acc.boundBrokerKey || '').trim().toLowerCase();
        const reqServer = String(acc.boundServer || '').trim();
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
        return { ok: true };
    };

    engine._itemMatchesChartFeed = function (acc, item, feedCtx) {
        if (!acc || acc.brokerBindMode !== 'strict_broker_server') return true;
        const ctx = feedCtx || this.getUnderlyingFeedContext();
        const reqBroker = String(acc.boundBrokerKey || (item && item.feedBroker) || '').trim().toLowerCase();
        const reqServer = String(acc.boundServer || (item && item.feedServer) || '').trim();
        if (reqBroker && ctx.brokerKey !== reqBroker) return false;
        if (reqServer && (!ctx.server || ctx.server.toLowerCase() !== reqServer.toLowerCase())) return false;
        return true;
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

    engine._computePositionPnL = function (pos, priceNow, spec) {
        const diff = pos.type === 'BUY' ? (priceNow - pos.open_price) : (pos.open_price - priceNow);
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

    engine._evaluateScopeTick = function (acc, sc, hot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, opts = {}) {
        let dirty = false;
        let pnlDirty = false;
        let fills = 0;
        let closes = 0;

        const nextPositions = [];
        for (const pos of (hot.positions || [])) {
            if (cleanSym(pos.symbol) !== cSym || (feedCtx && !this._itemMatchesChartFeed(acc, pos, feedCtx))) {
                nextPositions.push(pos);
                continue;
            }
            const curPx = pos.type === 'BUY' ? adjBid : adjAsk;
            const pnl = this._computePositionPnL(pos, curPx, spec);
            if (pos.current_price !== curPx || pos.profit !== pnl.profit) {
                pos.current_price = curPx;
                pos.pips = pnl.pips;
                pos.profit = pnl.profit;
                pnlDirty = true;
            }
            const stRule = (hot.stealthTargets && hot.stealthTargets[String(pos.ticket)]) || null;
            const effTp = (stRule && stRule.hide_tp && Number(stRule.tp) > 0) ? Number(stRule.tp) : Number(pos.tp || 0);
            const effSl = (stRule && stRule.hide_sl && Number(stRule.sl) > 0) ? Number(stRule.sl) : Number(pos.sl || 0);
            if (effTp > 0) {
                const tpHit = pos.type === 'BUY' ? (adjBid >= effTp) : (adjAsk <= effTp);
                if (tpHit) {
                    const tpPnl = this._computePositionPnL(pos, effTp, spec);
                    pos.profit = tpPnl.profit;
                    pos.pips = tpPnl.pips;
                    this._finalizeClose(acc.id, sc, hot, pos, effTp, (stRule && stRule.hide_tp) ? 'Stealth TP' : 'Take Profit', ts, iso);
                    dirty = true;
                    closes++;
                    continue;
                }
            }
            if (effSl > 0) {
                const slHit = pos.type === 'BUY' ? (adjBid <= effSl) : (adjAsk >= effSl);
                if (slHit) {
                    const slPnl = this._computePositionPnL(pos, effSl, spec);
                    pos.profit = slPnl.profit;
                    pos.pips = slPnl.pips;
                    this._finalizeClose(acc.id, sc, hot, pos, effSl, (stRule && stRule.hide_sl) ? 'Stealth SL' : 'Stop Loss', ts, iso);
                    dirty = true;
                    closes++;
                    continue;
                }
            }
            nextPositions.push(pos);
        }
        hot.positions = nextPositions;

        const nextOrders = [];
        for (const ord of (hot.orders || [])) {
            if (cleanSym(ord.symbol) !== cSym || (feedCtx && !this._itemMatchesChartFeed(acc, ord, feedCtx))) {
                nextOrders.push(ord);
                continue;
            }
            let trig = false;
            let fillPx = ord.price;
            if (ord.type === 'BUY_LIMIT' && adjAsk <= ord.price) { trig = true; fillPx = adjAsk; }
            else if (ord.type === 'SELL_LIMIT' && adjBid >= ord.price) { trig = true; fillPx = adjBid; }
            else if (ord.type === 'BUY_STOP' && adjAsk >= ord.price) { trig = true; fillPx = adjAsk; }
            else if (ord.type === 'SELL_STOP' && adjBid <= ord.price) { trig = true; fillPx = adjBid; }
            if (trig) {
                this._executeFillOnScope(acc.id, sc, hot, {
                    ticket: ord.ticket,
                    symbol: ord.symbol,
                    type: ord.type.startsWith('BUY') ? 'BUY' : 'SELL',
                    lots: ord.lots,
                    price: fillPx,
                    sl: ord.sl,
                    tp: ord.tp,
                    comment: `Order #${ord.ticket} Filled`,
                    ts,
                    iso,
                    entryTimeframe: ord.entryTimeframe
                });
                dirty = true;
                fills++;
            } else {
                nextOrders.push(ord);
            }
        }
        hot.orders = nextOrders;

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
            if (symSet.size > 0) {
                out.push({
                    accountId: acc.id,
                    scope: sc,
                    accountName: acc.name,
                    symbols: Array.from(symSet),
                    cursorSec: Number(hot.replayCursorSec || 0)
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
        const isUp = Number(bar.close) >= Number(bar.open);
        const pts = isUp ? [bar.open, bar.low, bar.high, bar.close] : [bar.open, bar.high, bar.low, bar.close];
        let totalFills = 0;
        let totalCloses = 0;
        let anyDirty = false;
        let anyPnlDirty = false;
        for (const px of pts) {
            const p = Number(px);
            if (!Number.isFinite(p) || p <= 0) continue;
            let adjBid = p;
            let adjAsk = p;
            if (spec.spreadPips > 0) {
                const half = (spec.spreadPips * spec.pipUnit) / 2;
                adjBid = p - half;
                adjAsk = p + half;
            }
            const r = this._evaluateScopeTick(acc, scope, hot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, { updateCursor: opts.updateCursor !== false });
            if (r.dirty) anyDirty = true;
            if (r.pnlDirty) anyPnlDirty = true;
            totalFills += r.fills;
            totalCloses += r.closes;
        }
        if (!opts.deferPersist && (anyDirty || anyPnlDirty)) {
            this._persistHot(hot.scopeKey, 'replay_catchup');
        }
        return { dirty: anyDirty, pnlDirty: anyPnlDirty, fills: totalFills, closes: totalCloses };
    };

    engine.flushScopeAfterCatchUp = function (accountId, scope) {
        const hot = this._ensureScopeHot(accountId, scope);
        this._persistHot(hot.scopeKey, 'replay_catchup');
    };

    engine.onPriceTick = function (symbol, bid, ask, tickTimeMs = null) {
        if (!bid || !ask || isNaN(bid) || isNaN(ask)) return;
        const acc = this.getAccountById();
        if (!acc) return;
        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        if (isReplay && !this.canTradeReplay(acc.id).ok) return;

        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const spec = this.getSymbolSpec(symbol, acc.id);
        let adjBid = Number(bid);
        let adjAsk = Number(ask);
        if (spec.spreadPips > 0) {
            const half = (spec.spreadPips * spec.pipUnit) / 2;
            const mid = (adjBid + adjAsk) / 2;
            adjBid = mid - half;
            adjAsk = mid + half;
        }
        const cSym = cleanSym(symbol);
        const feedCtx = acc.brokerBindMode === 'strict_broker_server' ? this.getUnderlyingFeedContext(symbol) : null;
        const { ts, iso } = this._nowIso(tickTimeMs);

        // Outside Replay: if replay_dedicated still has active positions/orders started in Replay, keep them running live;
        // if both_isolated still has open Replay positions/orders in 'replay' scope, keep that replay sub-ledger running too!
        const hasActiveOnScope = (h) => Boolean((h?.positions?.length > 0) || (h?.orders?.length > 0));
        if (!isReplay && acc.replayPermission === 'replay_dedicated' && !hasActiveOnScope(hot)) return;

        const res = this._evaluateScopeTick(acc, sc, hot, cSym, adjBid, adjAsk, feedCtx, spec, ts, iso, { updateCursor: isReplay });
        if (!isReplay && acc.replayPermission === 'both_isolated') {
            const repHot = this._ensureScopeHot(acc.id, 'replay');
            if (hasActiveOnScope(repHot)) {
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

    engine._executeFillOnScope = function (accountId, scope, hot, { ticket, symbol, type, lots, price, sl, tp, comment, ts, iso, entryTimeframe }) {
        const spec = this.getSymbolSpec(symbol, accountId);
        const feedCtx = this.getUnderlyingFeedContext(symbol);
        const comm = Math.round(Number(lots || 0) * Number(spec.commissionPerLot || 0) * 100) / 100;
        if (comm > 0) {
            hot.balance = Math.round((Number(hot.balance) - comm) * 100) / 100;
        }
        const finalTicket = ticket || (hot.nextTicket = Number(hot.nextTicket || 100101) + 1);
        if (entryTimeframe) {
            hot.entryTimeframes = hot.entryTimeframes || {};
            hot.entryTimeframes[String(finalTicket)] = String(entryTimeframe);
        }
        const pos = {
            ticket: finalTicket,
            account_id: accountId,
            scope,
            symbol: cleanSym(symbol),
            type: String(type || 'BUY').toUpperCase(),
            lots: Number(lots),
            open_price: Number(price),
            current_price: Number(price),
            sl: Number(sl || 0),
            tp: Number(tp || 0),
            profit: 0,
            pips: 0,
            commission: comm,
            margin: this._computeMargin(symbol, lots, price, spec),
            feedBroker: feedCtx.brokerKey,
            feedServer: feedCtx.server,
            entryTimeframe: entryTimeframe || (hot.entryTimeframes && hot.entryTimeframes[String(finalTicket)]) || null,
            open_ts: ts,
            update_ts: ts,
            open_time: iso,
            comment: comment || (scope === 'replay' ? 'Replay Paper Trade' : 'Paper Trade')
        };
        hot.positions = hot.positions || [];
        hot.positions.unshift(pos);
        return pos;
    };

    engine._finalizeClose = function (accountId, scope, hot, pos, exitPrice, reason, ts, iso) {
        if (hot.stealthTargets) delete hot.stealthTargets[String(pos.ticket)];
        if (hot.dynRules) delete hot.dynRules[String(pos.ticket)];
        const pnl = Number(pos.profit || 0);
        hot.balance = Math.round((Number(hot.balance || 0) + pnl) * 100) / 100;
        const row = {
            accountId,
            scope,
            ticket: pos.ticket,
            symbol: pos.symbol,
            type: pos.type,
            lots: pos.lots,
            open_price: pos.open_price,
            close_price: exitPrice,
            open_time: pos.open_time,
            open_ts: pos.open_ts || Date.parse(pos.open_time) || ts,
            close_time: iso,
            close_ts: ts,
            profit: pnl,
            commission: pos.commission || 0,
            pips: pos.pips || 0,
            reason: reason || 'Closed',
            comment: pos.comment || ''
        };
        const list = this._historyMemCache.get(hot.scopeKey) || [];
        list.unshift(row);
        if (list.length > 400) list.length = 400;
        this._historyMemCache.set(hot.scopeKey, list);
        dbStore.addHistory(row).then(() => {
            dbStore.computeStats(accountId, scope).then(st => this._statsCache.set(hot.scopeKey, st));
        }).catch(() => {});
        dbStore.addLedger({
            accountId,
            scope,
            ts,
            time: iso,
            kind: 'trade_pnl',
            amount: pnl,
            balanceAfter: hot.balance,
            note: `${row.type} ${row.lots} ${row.symbol} #${row.ticket} (${reason})`
        }).catch(() => {});
    };

    engine.placeOrder = function (params = {}) {
        const acc = this.getAccountById(params.accountId || null);
        if (!acc) return { success: false, error: 'No active paper account' };
        const symCheck = this.canTradeSymbol(params.symbol, acc.id);
        if (!symCheck.ok) return { success: false, error: symCheck.reason };

        const isReplay = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
        if (isReplay) {
            const repCheck = this.canTradeReplay(acc.id);
            if (!repCheck.ok) return { success: false, error: repCheck.reason };
        } else {
            const liveCheck = this.canTradeLive(acc.id);
            if (!liveCheck.ok) return { success: false, error: liveCheck.reason };
        }

        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cSym = cleanSym(params.symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || 'XAUUSD');
        const ticket = Number(hot.nextTicket || 100101);
        hot.nextTicket = ticket + 1;
        const { ts, iso } = this._nowIso();
        const sideU = String(params.type || params.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const ordType = String(params.orderType || 'market').toLowerCase();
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

        const ui = window.TradeUIInstance || window.TradeUI;
        const liveAsk = Number((ui && ui.currentAsk) || targetPx || 1);
        const liveBid = Number((ui && ui.currentBid) || targetPx || 1);
        const feedCtx = this.getUnderlyingFeedContext(cSym);

        const applyStealthOnPlace = (placedTicket, placedSym) => {
            if ((hideSl && rawSl > 0) || (hideTp && rawTp > 0)) {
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
                            const needSync = ordType === 'market'
                                ? !(ui.nativeLines && ui.nativeLines.has(placedTicket))
                                : !(ui.nativeOrderLines && ui.nativeOrderLines.has(placedTicket));
                            if (needSync) ui.syncNativeChartLines?.();
                            else window.TVHoverPriceScale?.redrawVisibleOrderLines?.();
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

        if (ordType === 'exact_limit') {
            const favorable = sideU === 'BUY' ? (liveAsk > 0 && liveAsk <= targetPx) : (liveBid > 0 && liveBid >= targetPx);
            if (favorable) {
                const fillPx = sideU === 'BUY' ? liveAsk : liveBid;
                const pos = this._executeFillOnScope(acc.id, sc, hot, { ticket, symbol: cSym, type: sideU, lots, price: fillPx, sl, tp, comment, ts, iso, entryTimeframe: entryTf });
                applyStealthOnPlace(pos.ticket, cSym);
                this._persistHot(hot.scopeKey, 'place');
                syncUiAfterPlace(pos.ticket, 'exact_limit_fill');
                return { success: true, ticket: pos.ticket, fillPrice: fillPx, price: fillPx, pending: false, exact_limit: true };
            }
            const ord = { ticket, account_id: acc.id, scope: sc, symbol: cSym, type: `${sideU}_LIMIT`, lots, price: targetPx, sl, tp, entryTimeframe: entryTf, feedBroker: feedCtx.brokerKey, feedServer: feedCtx.server, time: iso, ts, update_ts: ts, comment };
            hot.orders.push(ord);
            applyStealthOnPlace(ord.ticket, cSym);
            this._persistHot(hot.scopeKey, 'place');
            syncUiAfterPlace(ord.ticket, 'exact_limit_pending');
            return { success: true, ticket: ord.ticket, price: targetPx, pending: true, exact_limit: true };
        }
        if (ordType === 'market') {
            const fillPx = targetPx > 0 ? targetPx : (sideU === 'BUY' ? liveAsk : liveBid);
            const pos = this._executeFillOnScope(acc.id, sc, hot, { ticket, symbol: cSym, type: sideU, lots, price: fillPx, sl, tp, comment, ts, iso, entryTimeframe: entryTf });
            applyStealthOnPlace(pos.ticket, cSym);
            this._persistHot(hot.scopeKey, 'place');
            syncUiAfterPlace(pos.ticket, 'market_fill');
            return { success: true, ticket: pos.ticket, fillPrice: fillPx };
        }
        const pendingType = `${sideU}_${ordType.toUpperCase()}`;
        const ord = { ticket, account_id: acc.id, scope: sc, symbol: cSym, type: pendingType, lots, price: targetPx, sl, tp, entryTimeframe: entryTf, feedBroker: feedCtx.brokerKey, feedServer: feedCtx.server, time: iso, ts, update_ts: ts, comment };
        hot.orders.push(ord);
        applyStealthOnPlace(ord.ticket, cSym);
        this._persistHot(hot.scopeKey, 'place');
        syncUiAfterPlace(ord.ticket, 'pending_place');
        return { success: true, ticket: ord.ticket, pending: true };
    };

    engine.executeFill = function ({ ticket, symbol, type, lots, price, sl, tp, comment }) {
        const acc = this.getAccountById();
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const { ts, iso } = this._nowIso();
        const pos = this._executeFillOnScope(acc.id, sc, hot, { ticket, symbol, type, lots, price, sl, tp, comment, ts, iso });
        this._persistHot(hot.scopeKey, 'fill');
        return pos;
    };

    engine.closePosition = function (ticket, closeLots = null) {
        const acc = this.getAccountById();
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const idx = (hot.positions || []).findIndex(p => Number(p.ticket) === Number(ticket));
        if (idx === -1) return { success: false, error: 'Position not found' };
        const pos = hot.positions[idx];
        const curPx = pos.current_price || pos.open_price;
        const { ts, iso } = this._nowIso();

        if (closeLots && Number(closeLots) < Number(pos.lots)) {
            const ratio = Number(closeLots) / Number(pos.lots);
            const realizedPnl = Math.round((Number(pos.profit || 0) * ratio) * 100) / 100;
            hot.balance = Math.round((Number(hot.balance) + realizedPnl) * 100) / 100;
            const partPos = { ...pos, lots: Number(closeLots), profit: realizedPnl };
            this._finalizeClose(acc.id, sc, hot, partPos, curPx, 'Partial Close', ts, iso);
            pos.lots = Math.round((Number(pos.lots) - Number(closeLots)) * 100) / 100;
            pos.profit = Math.round((Number(pos.profit || 0) * (1 - ratio)) * 100) / 100;
            this._persistHot(hot.scopeKey, 'close');
            return { success: true, partial: true, remainingLots: pos.lots, realized_profit: realizedPnl };
        }

        hot.positions.splice(idx, 1);
        this._finalizeClose(acc.id, sc, hot, pos, curPx, 'Manual Close', ts, iso);
        this._persistHot(hot.scopeKey, 'close');
        return { success: true, ticket, profit: pos.profit, fill_price: curPx, realized_profit: pos.profit };
    };

    engine.cancelOrder = function (ticketOrParams, accountId = null) {
        const rawT = (ticketOrParams && typeof ticketOrParams === 'object') ? ticketOrParams.ticket : ticketOrParams;
        const accParam = (ticketOrParams && typeof ticketOrParams === 'object') ? (ticketOrParams.accountId || ticketOrParams.account_id || accountId) : accountId;
        const acc = this.getAccountById(accParam);
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const idx = (hot.orders || []).findIndex(o => Number(o.ticket) === Number(rawT));
        if (idx === -1) return { success: false, error: 'Order not found' };
        hot.orders.splice(idx, 1);
        if (hot.stealthTargets) delete hot.stealthTargets[String(rawT)];
        if (hot.dynRules) delete hot.dynRules[String(rawT)];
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
        const nextRule = {
            ...prev,
            ticket: Number(ticket),
            account_id: acc.id,
            symbol: item.symbol,
            updated_at: Date.now()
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
        item.update_ts = Date.now();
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
                item.update_ts = Date.now();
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
            updated_at: Date.now()
        };
        hot.dynRules[String(ticket)] = rule;
        item.update_ts = Date.now();
        this._persistHot(hot.scopeKey, 'dyn_sl');
        return { success: true, rule: { ...rule } };
    };

    engine.deleteDynamicSlRule = function (ticket, accountId = null) {
        const { hot, item } = this._findPaperItemScope(ticket, accountId);
        if (hot && hot.dynRules && hot.dynRules[String(ticket)]) {
            delete hot.dynRules[String(ticket)];
            if (item) item.update_ts = Date.now();
            this._persistHot(hot.scopeKey, 'dyn_sl_del');
        }
        return { success: true };
    };

    engine.getTradeEntryTimeframe = function (ticket, accountId = null) {
        const { hot, item } = this._findPaperItemScope(ticket, accountId);
        return (hot && hot.entryTimeframes && hot.entryTimeframes[String(ticket)]) || (item && item.entryTimeframe) || null;
    };

    engine.modifyPosition = function ({ ticket, accountId, sl, tp, hideSl, hideTp }) {
        const acc = this.getAccountById(accountId);
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const pos = (hot.positions || []).find(p => Number(p.ticket) === Number(ticket));
        if (!pos) return { success: false, error: 'Position not found' };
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
        pos.update_ts = Date.now();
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

    engine.modifyOrder = function ({ ticket, accountId, price, sl, tp, lots, hideSl, hideTp }) {
        const acc = this.getAccountById(accountId);
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const ord = (hot.orders || []).find(o => Number(o.ticket) === Number(ticket));
        if (!ord) return { success: false, error: 'Order not found' };
        if (price != null && Number(price) > 0) ord.price = Number(price);
        if (lots != null && Number(lots) > 0) ord.lots = Number(lots);
        if (hideSl !== undefined || hideTp !== undefined) {
            this.setStealthTarget({ ticket, accountId: acc.id, sl, tp, hideSl, hideTp });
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
        ord.update_ts = Date.now();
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
            spreadPips: Math.max(0, Number(opts.spreadPips || 0)),
            replayPermission: opts.replayPermission || chartCtx.replayPermission || 'forward_only',
            tickerMode: opts.tickerMode === 'whitelist' ? 'whitelist' : 'all',
            allowedTickers: Array.isArray(opts.allowedTickers) ? opts.allowedTickers : [],
            brokerBindMode: bindMode,
            boundBrokerKey: bindMode === 'strict_broker_server' ? String(opts.boundBrokerKey || curFeed.brokerKey || 'mt5').toLowerCase() : '',
            boundServer: bindMode === 'strict_broker_server' ? String(opts.boundServer ?? curFeed.server ?? '').trim() : ''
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
            window.TradeUIInstance.syncNativeChartLines?.();
            window.TradeUIInstance.renderOnChartWidget?.();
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
                nextTicket: 100101,
                dynRules: {},
                stealthTargets: {},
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

    // Replay Rewind Guard Helpers
    engine.getReplayConflictStats = async function (targetCutoffSec, accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc || !this.canTradeReplay(acc.id).ok) {
            return { hasConflict: false, futureOpen: 0, futurePending: 0, futureClosed: 0 };
        }
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        const cutoffMs = Number(targetCutoffSec) * 1000;
        const futureOpen = (hot.positions || []).filter(p => Number(p.open_ts || Date.parse(p.open_time) || 0) > cutoffMs).length;
        const futurePending = (hot.orders || []).filter(o => Number(o.ts || Date.parse(o.time) || 0) > cutoffMs).length;
        const futureClosed = await dbStore.countHistoryAfterTs(acc.id, sc, cutoffMs);
        return {
            hasConflict: (futureOpen + futurePending + futureClosed) > 0,
            futureOpen,
            futurePending,
            futureClosed
        };
    };

    engine.rewindReplayAfter = async function (targetCutoffSec, mode = 'revert_future', accountId = null) {
        const acc = this.getAccountById(accountId);
        if (!acc) return { success: false };
        const sc = this.getActiveScope(acc.id);
        if (mode === 'wipe_replay') {
            await this.cleanWipeAccount(acc.id, sc);
            return { success: true };
        }
        const hot = this._ensureScopeHot(acc.id, sc);
        const cutoffMs = Number(targetCutoffSec) * 1000;
        // Sum future trade profits being undone so account balance reverts cleanly to pre-future state
        const futureHist = (await dbStore.getAllForScope('history', acc.id, sc, 5000))
            .filter(h => Number(h.close_ts || Date.parse(h.close_time) || 0) > cutoffMs);
        const futurePnlSum = futureHist.reduce((s, h) => s + Number(h.profit || 0), 0);
        hot.positions = (hot.positions || []).filter(p => Number(p.open_ts || Date.parse(p.open_time) || 0) <= cutoffMs);
        hot.orders = (hot.orders || []).filter(o => Number(o.ts || Date.parse(o.time) || 0) <= cutoffMs);
        hot.balance = Math.round((Number(hot.balance || 0) - futurePnlSum) * 100) / 100;
        await dbStore.deleteAfterTs(acc.id, sc, cutoffMs);
        hot.replayCursorSec = Number(targetCutoffSec);
        this._persistHot(hot.scopeKey, 'history_changed');
        await this.hydrateScope(acc.id, sc);
        return { success: true };
    };

    engine.saveReplayCursor = function (cutoffSec, symbol = '', resolution = '') {
        if (!this.isTabPaperMode()) return;
        const acc = this.getAccountById();
        if (!acc || !this.canTradeReplay(acc.id).ok) return;
        const sc = this.getActiveScope(acc.id);
        const hot = this._ensureScopeHot(acc.id, sc);
        hot.replayCursorSec = Number(cutoffSec || 0) || null;
        if (symbol) hot.replaySymbol = symbol;
        if (resolution) hot.replayResolution = resolution;
        this._persistHot(hot.scopeKey, 'cursor');
    };

    // =========================================================
    // Account Switcher Popover Section + Paper Account CRUD Modal
    // =========================================================
    const PaperAccountsUI = {
        renderPopoverSection(pop, opts = {}) {
            const { cleanSym = '', isDark = false, border = '#2a2e39', cardBg = '#1a1e2b', fg = '#e5e7eb', muted = '#9ca3af', bg = '#131722' } = opts;
            const isTabPaper = engine.isTabPaperMode();
            const activePaperId = engine.getTabAccountId();
            const accounts = engine.getAccounts();
            const replayActive = Boolean(window.TVBarReplay && window.TVBarReplay.isActive());

            const eligibleAccounts = replayActive
                ? accounts.filter(acc => engine.canTradeReplay(acc.id).ok && engine.canTradeSymbol(cleanSym, acc.id).ok)
                : accounts;
            const hiddenCount = accounts.length - eligibleAccounts.length;

            const rows = eligibleAccounts.map(acc => {
                const isCur = isTabPaper && acc.id === activePaperId;
                const sum = engine.getAccountSummary(acc.id);
                const symOk = engine.canTradeSymbol(cleanSym, acc.id).ok;
                const repOk = !replayActive || engine.canTradeReplay(acc.id).ok;
                const permBadge = acc.replayPermission === 'replay_dedicated'
                    ? '<span style="padding:1px 4px;border-radius:3px;background:rgba(139,92,246,0.18);color:#a78bfa;font-size:9px;font-weight:700;">REPLAY</span>'
                    : (acc.replayPermission === 'both_isolated'
                        ? '<span style="padding:1px 4px;border-radius:3px;background:rgba(14,165,233,0.18);color:#38bdf8;font-size:9px;font-weight:700;">FWD+RPL</span>'
                        : '');
                const tickBadge = acc.tickerMode === 'whitelist' && acc.allowedTickers?.length
                    ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(245,158,11,0.16);color:#f59e0b;font-size:9px;font-weight:700;">${escHtml(acc.allowedTickers.slice(0, 2).join(','))}${acc.allowedTickers.length > 2 ? '…' : ''}</span>`
                    : '';
                const bindBadge = acc.brokerBindMode === 'strict_broker_server'
                    ? `<span style="padding:1px 4px;border-radius:3px;background:rgba(59,130,246,0.16);color:#60a5fa;font-size:9px;font-weight:700;">🔒 ${escHtml(acc.boundServer || acc.boundBrokerKey || 'STRICT')}</span>`
                    : '';
                const rowBorder = isCur ? '#8b5cf6' : border;
                const rowBg = isCur ? (isDark ? 'rgba(139,92,246,0.18)' : 'rgba(139,92,246,0.09)') : cardBg;
                const warnTxt = !symOk ? (engine.canTradeSymbol(cleanSym, acc.id).reason || `Restricts ${escHtml(cleanSym)}`) : (!repOk ? 'No Replay Perm' : `${acc.leverage}:1 · ${acc.currency}`);
                return `
                    <div class="tv-paper-sw-row" data-paper-id="${escHtml(acc.id)}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;margin-bottom:4px;border-radius:7px;border:1px solid ${rowBorder};background:${rowBg};cursor:pointer;opacity:${symOk ? '1' : '0.68'};">
                        <div style="min-width:0;">
                            <div style="display:flex;align-items:center;gap:5px;font-weight:800;font-size:11px;">
                                <span style="width:7px;height:7px;border-radius:50%;background:${isCur ? '#8b5cf6' : '#64748b'};flex-shrink:0;"></span>
                                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(acc.name)}</span>
                                ${isCur ? '<span style="padding:1px 5px;border-radius:3px;background:#7c3aed;color:#fff;font-size:8.5px;font-weight:800;">TAB ACTIVE</span>' : ''}
                                ${permBadge}${tickBadge}${bindBadge}
                            </div>
                            <div style="font-size:9.5px;color:${symOk && repOk ? muted : '#f59e0b'};margin-top:2px;">${warnTxt}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                            <div style="text-align:right;font-weight:800;font-size:11px;font-variant-numeric:tabular-nums;">${fmtMoney(sum.equity, acc.currency)}</div>
                            <button type="button" class="tv-paper-sw-edit" data-paper-id="${escHtml(acc.id)}" title="Edit / Clean / Reset" style="height:22px;padding:0 6px;border-radius:4px;border:1px solid ${border};background:${bg};color:${fg};font-size:10px;cursor:pointer;">⚙</button>
                        </div>
                    </div>
                `;
            }).join('');

            return `
                <div id="tv-acc-sw-paper-box" style="margin-bottom:8px;padding:8px;border-radius:8px;border:1px solid ${isTabPaper ? '#7c3aed' : border};background:${isTabPaper ? (isDark ? 'rgba(124,58,237,0.12)' : 'rgba(124,58,237,0.06)') : cardBg};">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
                        <div style="display:flex;align-items:center;gap:6px;">
                            <span style="padding:1px 5px;border-radius:4px;background:#7c3aed;color:#fff;font-size:9px;font-weight:900;letter-spacing:0.3px;">PAPER</span>
                            <span style="font-weight:800;font-size:11px;">This Tab Execution</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;">
                            ${isTabPaper
                                ? `<button id="tv-paper-sw-exit" type="button" style="padding:3px 7px;border-radius:5px;border:1px solid #10b981;background:rgba(16,185,129,0.14);color:#10b981;font-size:10px;font-weight:800;cursor:pointer;">Switch Tab to Live</button>`
                                : `<button id="tv-paper-sw-enter" type="button" style="padding:3px 7px;border-radius:5px;border:1px solid #7c3aed;background:#7c3aed;color:#fff;font-size:10px;font-weight:800;cursor:pointer;">Use Paper Here</button>`}
                            <button id="tv-paper-sw-add" type="button" title="New Paper Account" style="padding:3px 7px;border-radius:5px;border:1px solid ${border};background:${bg};color:${fg};font-size:10px;font-weight:700;cursor:pointer;">+ New</button>
                        </div>
                    </div>
                    ${rows || `<div style="padding:8px;text-align:center;color:${muted};font-size:10.5px;">No Paper account matches Replay criteria for ${escHtml(cleanSym)}. Click <strong>+ New</strong> to create one.</div>`}
                    ${hiddenCount > 0 ? `<div style="font-size:9.5px;color:${muted};padding:3px 2px 0;">${hiddenCount} account${hiddenCount > 1 ? 's' : ''} hidden (doesn't match Replay / symbol / broker settings)</div>` : ''}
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
            const sum = isEdit ? engine.getAccountSummary(acc.id) : null;

            const overlay = document.createElement('div');
            overlay.id = 'tv-paper-account-modal';
            overlay.style.cssText = 'position:fixed;inset:0;z-index:100095;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;';
            overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

            const curFeed = engine.getUnderlyingFeedContext();
            const chartCtx = isEdit ? null : engine.getChartDefaultsContext(null, opts);
            const vals = {
                name: acc ? acc.name : (opts.defaultName || engine.buildDefaultAccountName(chartCtx)),
                currency: acc ? acc.currency : chartCtx.currency,
                initialBalance: acc ? acc.initialBalance : 100000,
                balanceNow: sum ? sum.balance : 100000,
                leverage: acc ? acc.leverage : chartCtx.leverage,
                commissionPerLot: acc ? (acc.commissionPerLot || 0) : 0,
                spreadPips: acc ? (acc.spreadPips || 0) : 0,
                replayPermission: acc ? acc.replayPermission : chartCtx.replayPermission,
                tickerMode: acc ? acc.tickerMode : (opts.defaultTickerMode || 'all'),
                allowedTickers: acc && acc.allowedTickers ? acc.allowedTickers.join(', ') : (opts.defaultAllowedTickers || chartCtx?.symbol || ''),
                brokerBindMode: acc && acc.brokerBindMode === 'strict_broker_server' ? 'strict_broker_server' : 'any_broker',
                boundBrokerKey: acc && acc.boundBrokerKey ? acc.boundBrokerKey : (curFeed.brokerKey || 'mt5'),
                boundServer: acc && acc.boundServer ? acc.boundServer : (curFeed.server || '')
            };

            const ctxSummary = chartCtx
                ? `${chartCtx.symbol || 'Active Chart'}${chartCtx.tfLabel ? ` · ${chartCtx.tfLabel}` : ''} · ${(chartCtx.server || chartCtx.brokerKey || 'MT5').toUpperCase()} (${chartCtx.currency})${chartCtx.isReplay ? ' · Replay' : ''}`
                : '';

            overlay.innerHTML = `
                <div style="width:450px;max-width:100%;max-height:90vh;overflow-y:auto;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;padding:16px;box-shadow:0 22px 48px rgba(0,0,0,0.45);">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:${ctxSummary ? '6px' : '12px'};padding-bottom:8px;border-bottom:1px solid ${border};">
                        <div style="font-weight:800;font-size:14px;display:flex;align-items:center;gap:7px;">
                            <span style="padding:2px 6px;border-radius:4px;background:#7c3aed;color:#fff;font-size:10px;">PAPER</span>
                            <span>${isEdit ? 'Manage Paper Account' : 'Create Paper Account'}</span>
                        </div>
                        <button type="button" id="tv-pm-close" style="background:none;border:none;color:${muted};font-size:16px;cursor:pointer;">✕</button>
                    </div>
                    ${ctxSummary ? `<div style="margin-bottom:10px;padding:5px 8px;border-radius:6px;background:${cardBg};border:1px solid ${border};font-size:11px;color:${muted};display:flex;justify-content:space-between;align-items:center;gap:6px;"><span>Defaults matched to opened chart</span><strong style="color:${fg};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(ctxSummary)}</strong></div>` : ''}

                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:12px;">
                        <div style="grid-column:span 2;">
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Account Name</label>
                            <input id="tv-pm-name" type="text" value="${escHtml(vals.name)}" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                        </div>
                        <div>
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Currency</label>
                            <select id="tv-pm-cur" style="width:100%;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                                ${['USD', 'INR', 'EUR', 'GBP', 'JPY'].map(c => `<option value="${c}" ${vals.currency === c ? 'selected' : ''}>${c}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">${isEdit ? 'Reset Default Balance' : 'Starting Balance'}</label>
                            <input id="tv-pm-initbal" type="number" min="10" step="100" value="${vals.initialBalance}" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                        </div>
                        <div>
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Leverage (e.g. 100 = 1:100)</label>
                            <input id="tv-pm-lev" type="number" min="1" max="2000" value="${vals.leverage}" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                        </div>
                        <div>
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Comm / Lot · Synthetic Spread (pips)</label>
                            <div style="display:flex;gap:6px;">
                                <input id="tv-pm-comm" type="number" min="0" step="0.5" value="${vals.commissionPerLot}" title="Commission per lot" style="width:50%;box-sizing:border-box;padding:7px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                                <input id="tv-pm-spread" type="number" min="0" step="0.1" value="${vals.spreadPips}" title="Fixed Spread Pips (0 = chart spread)" style="width:50%;box-sizing:border-box;padding:7px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                            </div>
                        </div>

                        <div style="grid-column:span 2;">
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Bar Replay Trading Permission</label>
                            <select id="tv-pm-replay" style="width:100%;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                                <option value="forward_only" ${vals.replayPermission === 'forward_only' ? 'selected' : ''}>Forward Live-Market Only (Replay Trading Blocked)</option>
                                <option value="replay_dedicated" ${vals.replayPermission === 'replay_dedicated' ? 'selected' : ''}>Replay Dedicated Backtest (Main Ledger = Replay)</option>
                                <option value="both_isolated" ${vals.replayPermission === 'both_isolated' ? 'selected' : ''}>Both — Live + Isolated Replay Sub-Ledger</option>
                            </select>
                        </div>

                        <div style="grid-column:span 2;">
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Tradable Ticker Restriction</label>
                            <select id="tv-pm-tickmode" style="width:100%;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;margin-bottom:6px;">
                                <option value="all" ${vals.tickerMode === 'all' ? 'selected' : ''}>Any / All Tickers Allowed</option>
                                <option value="whitelist" ${vals.tickerMode === 'whitelist' ? 'selected' : ''}>Specific Tickers Only (comma-separated, * wildcards supported)</option>
                            </select>
                            <input id="tv-pm-ticklist" type="text" placeholder="e.g. XAUUSD, EURUSD, NSE:*" value="${escHtml(vals.allowedTickers)}" style="width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;display:${vals.tickerMode === 'whitelist' ? 'block' : 'none'};">
                        </div>

                        <div style="grid-column:span 2;">
                            <label style="display:block;font-size:10.5px;color:${muted};margin-bottom:3px;font-weight:700;">Broker & Server Scope Binding (e.g. XAUUSD on Broker A vs Broker B)</label>
                            <select id="tv-pm-bindmode" style="width:100%;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;margin-bottom:6px;">
                                <option value="any_broker" ${vals.brokerBindMode === 'any_broker' ? 'selected' : ''}>Any Broker Feed (Shared Across Brokers for Matching Ticker)</option>
                                <option value="strict_broker_server" ${vals.brokerBindMode === 'strict_broker_server' ? 'selected' : ''}>Strict Broker + Server Bound (Isolate Orders/Execution by Feed Server)</option>
                            </select>
                            <div id="tv-pm-bindwrap" style="display:${vals.brokerBindMode === 'strict_broker_server' ? 'flex' : 'none'};gap:6px;align-items:center;">
                                <select id="tv-pm-bindbroker" style="width:92px;padding:7px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                                    <option value="mt5" ${vals.boundBrokerKey === 'mt5' ? 'selected' : ''}>MT5</option>
                                    <option value="fyers" ${vals.boundBrokerKey === 'fyers' ? 'selected' : ''}>Fyers</option>
                                </select>
                                <input id="tv-pm-bindserver" type="text" placeholder="Broker server (e.g. Exness-MT5Real)" value="${escHtml(vals.boundServer)}" style="flex:1;min-width:0;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12px;">
                                <button type="button" id="tv-pm-bindcap" title="Capture current chart feed server" style="padding:7px 8px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;">Current</button>
                            </div>
                        </div>
                    </div>

                    ${isEdit ? `
                        <div style="margin-top:12px;padding:10px;border-radius:8px;border:1px solid ${border};background:${cardBg};">
                            <div style="font-size:11px;font-weight:800;margin-bottom:7px;">Balance Adjustments & Maintenance (Current: ${fmtMoney(vals.balanceNow, vals.currency)})</div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                                <input id="tv-pm-amt" type="number" step="100" placeholder="Amount" style="flex:1;min-width:95px;padding:6px 8px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:12px;">
                                <button type="button" id="tv-pm-dep" style="padding:6px 9px;border-radius:6px;border:1px solid #10b981;background:rgba(16,185,129,0.14);color:#10b981;font-size:11px;font-weight:800;cursor:pointer;">+ Add</button>
                                <button type="button" id="tv-pm-wdr" style="padding:6px 9px;border-radius:6px;border:1px solid #f59e0b;background:rgba(245,158,11,0.14);color:#f59e0b;font-size:11px;font-weight:800;cursor:pointer;">− Remove</button>
                                <button type="button" id="tv-pm-setbal" style="padding:6px 9px;border-radius:6px;border:1px solid #2962ff;background:rgba(41,98,255,0.14);color:#60a5fa;font-size:11px;font-weight:800;cursor:pointer;">Set Exact</button>
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button type="button" id="tv-pm-reset" style="padding:6px 9px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:11px;font-weight:700;cursor:pointer;">↺ Reset Balance</button>
                                <button type="button" id="tv-pm-wipe" style="padding:6px 9px;border-radius:6px;border:1px solid #f59e0b;background:rgba(245,158,11,0.12);color:#f59e0b;font-size:11px;font-weight:800;cursor:pointer;">🧹 Clean Wipe All History</button>
                                ${engine.getAccounts().length > 1 ? `<button type="button" id="tv-pm-del" style="padding:6px 9px;border-radius:6px;border:1px solid #f23645;background:rgba(242,54,69,0.14);color:#f23645;font-size:11px;font-weight:800;cursor:pointer;margin-left:auto;">🗑 Delete Account</button>` : ''}
                            </div>
                        </div>
                    ` : ''}

                    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
                        <button type="button" id="tv-pm-cancel" style="padding:7px 14px;border-radius:6px;border:1px solid ${border};background:transparent;color:${fg};font-size:12px;font-weight:700;cursor:pointer;">Cancel</button>
                        <button type="button" id="tv-pm-save" style="padding:7px 16px;border-radius:6px;border:none;background:#7c3aed;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">${isEdit ? 'Save Changes' : 'Create & Switch Tab'}</button>
                    </div>
                </div>
            `;

            document.body.appendChild(overlay);
            overlay.querySelector('#tv-pm-close').onclick = () => overlay.remove();
            overlay.querySelector('#tv-pm-cancel').onclick = () => overlay.remove();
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
            const bindCapBtn = overlay.querySelector('#tv-pm-bindcap');
            bindModeSel.onchange = () => {
                bindWrap.style.display = bindModeSel.value === 'strict_broker_server' ? 'flex' : 'none';
                if (bindModeSel.value === 'strict_broker_server' && !bindServerIn.value.trim()) {
                    const f = engine.getUnderlyingFeedContext();
                    bindBrokerSel.value = f.brokerKey === 'fyers' ? 'fyers' : 'mt5';
                    bindServerIn.value = f.server || '';
                }
            };
            bindCapBtn.onclick = () => {
                const f = engine.getUnderlyingFeedContext();
                bindBrokerSel.value = f.brokerKey === 'fyers' ? 'fyers' : 'mt5';
                bindServerIn.value = f.server || '';
            };

            overlay.querySelector('#tv-pm-save').onclick = async () => {
                const payload = {
                    name: overlay.querySelector('#tv-pm-name').value.trim(),
                    currency: overlay.querySelector('#tv-pm-cur').value,
                    initialBalance: Number(overlay.querySelector('#tv-pm-initbal').value || 100000),
                    leverage: Number(overlay.querySelector('#tv-pm-lev').value || 100),
                    commissionPerLot: Number(overlay.querySelector('#tv-pm-comm').value || 0),
                    spreadPips: Number(overlay.querySelector('#tv-pm-spread').value || 0),
                    replayPermission: overlay.querySelector('#tv-pm-replay').value,
                    tickerMode: tickModeSel.value,
                    allowedTickers: tickListIn.value.split(/[\s,]+/).map(s => s.trim().toUpperCase()).filter(Boolean),
                    brokerBindMode: bindModeSel.value,
                    boundBrokerKey: bindBrokerSel.value,
                    boundServer: bindServerIn.value.trim()
                };
                let savedAcc = null;
                if (isEdit) {
                    const upd = await engine.updateAccount(acc.id, payload);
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
                const delBtn = overlay.querySelector('#tv-pm-del');
                if (delBtn) {
                    delBtn.onclick = async () => {
                        if (!confirm(`Permanently delete Paper account "${acc.name}" and all its trade history?`)) return;
                        const r = await engine.deleteAccount(acc.id);
                        if (!r.success) window.FyersAPI?.showToast?.(r.error, 'error');
                        else window.FyersAPI?.showToast?.(`Deleted "${acc.name}"`, 'info');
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

            const paperHtml = this.renderPopoverSection(pop, { cleanSym, isDark, border, cardBg, fg, muted, bg });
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
                    if (window.TradingEngine && window.TradingEngine.activeBrokerMode === 'paper') {
                        window.TradingEngine.setBrokerMode('auto');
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
