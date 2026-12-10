/**
 * Lightweight Synchronous Paper Trading Core (<head> / Wave-2 safe).
 * Full Multi-Account, IndexedDB Backtest Storage & UI live in features/paper_accounts.js.
 */
(function (window) {
    'use strict';

    const LEGACY_KEY = 'tv_paper_trading_account_v1';
    const META_KEY = 'tv_paper_meta_v2';
    const HOT_CACHE_KEY = 'tv_paper_hot_v2';
    const TAB_MODE_KEY = 'tv_tab_paper_mode';
    const TAB_ACC_KEY = 'tv_tab_paper_account_id';

    class PaperTradingEngine {
        constructor() {
            this.listeners = new Set();
            this._meta = this._loadMeta();
            this._hotCache = this._loadHot();
            this._initTabFromUrl();
            this.state = this._buildActiveState();
        }

        _initTabFromUrl() {
            try {
                const q = new URLSearchParams(window.location.search || '');
                const pAcc = q.get('paper_account');
                const pMode = q.get('paper');
                if (pAcc) {
                    sessionStorage.setItem(TAB_ACC_KEY, pAcc);
                    sessionStorage.setItem(TAB_MODE_KEY, '1');
                } else if (pMode === '1' || pMode === 'true') {
                    sessionStorage.setItem(TAB_MODE_KEY, '1');
                }
            } catch (_) {}
        }

        _loadMeta() {
            try {
                const raw = localStorage.getItem(META_KEY);
                if (raw) {
                    const p = JSON.parse(raw);
                    if (p && Array.isArray(p.accounts) && p.accounts.length) return p;
                }
            } catch (_) {}
            return {
                accounts: [{
                    id: 'paper_default', name: 'Paper Simulator', currency: 'USD',
                    initialBalance: 100000, leverage: 100, commissionPerLot: 0, spreadPips: 0,
                    replayPermission: 'forward_only', tickerMode: 'all', allowedTickers: []
                }],
                defaultAccountId: 'paper_default'
            };
        }

        _loadHot() {
            try { return JSON.parse(localStorage.getItem(HOT_CACHE_KEY) || '{}') || {}; } catch (_) { return {}; }
        }

        _buildActiveState() {
            const acc = this.getAccountById();
            const key = `${acc.id}::${this.getActiveScope(acc.id)}`;
            const hot = this._hotCache[key];
            if (hot) {
                return {
                    currency: acc.currency || 'USD',
                    initialBalance: Number(hot.initialBalance ?? acc.initialBalance ?? 100000),
                    balance: Number(hot.balance ?? acc.initialBalance ?? 100000),
                    positions: Array.isArray(hot.positions) ? hot.positions : [],
                    orders: Array.isArray(hot.orders) ? hot.orders : [],
                    history: [],
                    nextTicket: Number(hot.nextTicket || 100101)
                };
            }
            try {
                const leg = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
                if (leg && typeof leg === 'object') return Object.assign(this.getDefaultState(), leg);
            } catch (_) {}
            return this.getDefaultState();
        }

        getDefaultState() {
            return { currency: 'USD', initialBalance: 100000, balance: 100000, positions: [], orders: [], history: [], nextTicket: 100101 };
        }

        isTabPaperMode() {
            try { if (sessionStorage.getItem(TAB_MODE_KEY) === '1') return true; } catch (_) {}
            return false;
        }

        getTabAccountId() {
            try {
                const sid = sessionStorage.getItem(TAB_ACC_KEY);
                if (sid && this._meta.accounts.some(a => a.id === sid)) return sid;
            } catch (_) {}
            return this._meta.defaultAccountId || (this._meta.accounts[0] ? this._meta.accounts[0].id : 'paper_default');
        }

        setTabPaperMode(enabled, accountId = null) {
            try {
                if (enabled) {
                    sessionStorage.setItem(TAB_MODE_KEY, '1');
                    if (accountId) sessionStorage.setItem(TAB_ACC_KEY, accountId);
                } else {
                    sessionStorage.removeItem(TAB_MODE_KEY);
                }
            } catch (_) {}
            this.state = this._buildActiveState();
            this.notifyListeners();
        }

        getAccounts() { return (this._meta.accounts || []).slice(); }
        getAccountById(id = null) {
            const t = id || this.getTabAccountId();
            return (this._meta.accounts || []).find(a => a.id === t) || this._meta.accounts[0];
        }
        getActiveScope(id = null) {
            const acc = this.getAccountById(id);
            let isRep = Boolean(window.TVBarReplay && window.TVBarReplay.isActive && window.TVBarReplay.isActive());
            if (!isRep) {
                try {
                    const s = JSON.parse(sessionStorage.getItem('tv_tab_replay_session_v1') || 'null');
                    if (s && s.active && Number(s.cutoffSec) > 0) isRep = true;
                } catch (_) {}
            }
            return (isRep && acc && acc.replayPermission === 'both_isolated') ? 'replay' : 'main';
        }
        canTradeSymbol() { return { ok: true }; }
        canTradeReplay() {
            const acc = this.getAccountById();
            return (acc && (acc.replayPermission === 'replay_dedicated' || acc.replayPermission === 'both_isolated'))
                ? { ok: true }
                : { ok: false, reason: 'Enable Replay Permission on this Paper account first' };
        }

        onUpdate(cb) { this.listeners.add(cb); try { cb(this.getAccountSummary()); } catch (_) {} }
        notifyListeners() {
            const s = this.getAccountSummary();
            this.listeners.forEach(cb => { try { cb(s); } catch (_) {} });
        }
        saveState() {
            try {
                const acc = this.getAccountById();
                const key = `${acc.id}::${this.getActiveScope(acc.id)}`;
                this._hotCache[key] = Object.assign(this._hotCache[key] || { scopeKey: key, accountId: acc.id, scope: this.getActiveScope(acc.id) }, {
                    balance: this.state.balance, initialBalance: this.state.initialBalance,
                    positions: this.state.positions, orders: this.state.orders, nextTicket: this.state.nextTicket
                });
                localStorage.setItem(HOT_CACHE_KEY, JSON.stringify(this._hotCache));
            } catch (_) {}
            this.notifyListeners();
        }

        getPositions() { return this.state.positions || []; }
        getOrders() { return this.state.orders || []; }
        getHistory() { return this.state.history || []; }
        getAccount() { return this.getAccountSummary(); }
        getAccountSummary() {
            const acc = this.getAccountById();
            let fp = 0, um = 0;
            for (const p of (this.state.positions || [])) { fp += Number(p.profit || 0); um += Number(p.margin || 0); }
            const eq = Math.round((Number(this.state.balance || 0) + fp) * 100) / 100;
            return {
                connected: true, brokerName: 'Paper Trading', accountId: acc.id, nickname: acc.name,
                scope: this.getActiveScope(acc.id), replayPermission: acc.replayPermission,
                tickerMode: acc.tickerMode, allowedTickers: acc.allowedTickers || [], leverage: acc.leverage || 100,
                balance: Number(this.state.balance || 0), initialBalance: Number(this.state.initialBalance || 100000),
                equity: eq, floatingPnl: Math.round(fp * 100) / 100, usedMargin: Math.round(um * 100) / 100,
                freeMargin: Math.max(0, Math.round((eq - um) * 100) / 100), marginLevel: um > 0 ? (eq / um) * 100 : 0,
                currency: acc.currency || 'USD', openPositionsCount: (this.state.positions || []).length,
                closedTradesCount: (this.state.history || []).length
            };
        }

        onPriceTick() {}
        placeOrder(p) {
            const sym = String(p.symbol || 'XAUUSD').split(':').pop().toUpperCase();
            const ticket = this.state.nextTicket++;
            const px = Number(p.price || 1);
            const ord = { ticket, symbol: sym, type: `${String(p.type || 'BUY').toUpperCase()}_LIMIT`, lots: Number(p.lots || 0.01), price: px, sl: Number(p.sl || 0), tp: Number(p.tp || 0), time: new Date().toISOString() };
            if (p.orderType === 'market') {
                const pos = { ticket, symbol: sym, type: String(p.type || 'BUY').toUpperCase(), lots: Number(p.lots || 0.01), open_price: px, current_price: px, sl: Number(p.sl || 0), tp: Number(p.tp || 0), profit: 0, pips: 0, margin: 0, open_time: new Date().toISOString(), comment: p.comment || 'Paper' };
                this.state.positions.unshift(pos);
                this.saveState();
                return { success: true, ticket, fillPrice: px };
            }
            this.state.orders.push(ord);
            this.saveState();
            return { success: true, ticket, pending: true, price: px };
        }
        cancelOrder(t) {
            const i = this.state.orders.findIndex(o => o.ticket === t);
            if (i < 0) return { success: false };
            this.state.orders.splice(i, 1); this.saveState(); return { success: true };
        }
        closePosition(t) {
            const i = this.state.positions.findIndex(p => p.ticket === t);
            if (i < 0) return { success: false };
            this.state.positions.splice(i, 1); this.saveState(); return { success: true, ticket: t };
        }
        modifyPosition({ ticket, sl, tp }) {
            const p = this.state.positions.find(x => x.ticket === ticket);
            if (!p) return { success: false };
            if (sl != null) p.sl = Number(sl); if (tp != null) p.tp = Number(tp);
            this.saveState(); return { success: true };
        }
        modifyOrder({ ticket, price, sl, tp, lots }) {
            const o = this.state.orders.find(x => x.ticket === ticket);
            if (!o) return { success: false };
            if (price != null) o.price = Number(price); if (sl != null) o.sl = Number(sl); if (tp != null) o.tp = Number(tp); if (lots != null) o.lots = Number(lots);
            this.saveState(); return { success: true, order: o };
        }
        resetAccount(b = 100000) { this.state.balance = Number(b); this.state.initialBalance = Number(b); this.state.positions = []; this.state.orders = []; this.saveState(); return { success: true, balance: this.state.balance }; }
        clearHistory() { this.state.history = []; this.saveState(); return { success: true }; }
        setBalance(a) { this.state.balance = Math.max(0, Number(a)); this.saveState(); return { success: true, balance: this.state.balance }; }
    }

    window.PaperTrading = new PaperTradingEngine();
})(window);
