/**
 * Broker-Agnostic Trading Engine with Intelligent Multi-Broker Routing
 * Connects interactive on-chart trading with:
 *  1. Paper Trading (built-in simulation engine for all markets)
 *  2. MetaTrader 5 (Forex, Metals, Indices, Crypto)
 *  3. Fyers (NSE, BSE, MCX Indian equities & derivatives)
 */

(function(window) {
    'use strict';

    class TradingEngine {
        constructor() {
            this.adapters = {};
            const savedMode = localStorage.getItem('tv_trading_broker_mode') || 'auto';
            const tabPaper = Boolean(window.PaperTrading && typeof window.PaperTrading.isTabPaperMode === 'function' && window.PaperTrading.isTabPaperMode());
            this.activeBrokerMode = tabPaper ? 'paper' : ((savedMode === 'paper') ? 'auto' : savedMode); // 'paper' (per-tab), 'auto', 'mt5', 'fyers'
            this.positionListeners = new Set();
            this.initAdapters();
        }

        initAdapters() {
            // 1. Register Paper Trading Adapter (100% local simulation across any chart)
            this.registerBroker('paper', {
                name: 'Paper Trading',
                isReady: () => true,
                isConnected: () => true,
                getActiveAccount: () => window.PaperTrading ? window.PaperTrading.getAccountSummary() : null,
                getAccountSummary: () => window.PaperTrading ? window.PaperTrading.getAccountSummary() : {
                    connected: true,
                    brokerName: 'Paper Trading',
                    balance: 100000.00,
                    equity: 100000.00,
                    floatingPnl: 0.0,
                    usedMargin: 0.0,
                    freeMargin: 100000.00,
                    currency: 'USD'
                },
                getPositions: async () => window.PaperTrading ? window.PaperTrading.getPositions() : [],
                getOrders: async () => window.PaperTrading ? window.PaperTrading.getOrders() : [],
                cancelOrder: async (ticket) => window.PaperTrading ? window.PaperTrading.cancelOrder(ticket) : { success: false },
                getHistory: async () => window.PaperTrading ? window.PaperTrading.getHistory() : [],
                placeOrder: async (params) => {
                    if (!window.PaperTrading) return { success: false, error: 'Paper trading engine not loaded' };
                    return window.PaperTrading.placeOrder(params);
                },
                modifyPosition: async (params) => {
                    if (!window.PaperTrading) return { success: false };
                    return window.PaperTrading.modifyPosition(params);
                },
                modifyOrder: async (params) => {
                    if (!window.PaperTrading) return { success: false };
                    return window.PaperTrading.modifyOrder(params);
                },
                closePosition: async (params) => {
                    if (!window.PaperTrading) return { success: false };
                    return window.PaperTrading.closePosition(params.ticket, params.lots, params);
                },
                moveBreakEven: async (position) => {
                    if (!position || !position.ticket) return { success: false };
                    return window.PaperTrading.modifyPosition({ ticket: position.ticket, sl: position.open_price });
                },
                closePartial: async (position, percent = 50) => {
                    if (!position || !position.ticket) return { success: false };
                    const closeLots = Math.max(0.01, Math.round((position.lots * (percent / 100)) * 100) / 100);
                    return window.PaperTrading.closePosition(position.ticket, closeLots, { reason: 'Partial Close', exitOrderType: 'MARKET CLOSE (Partial)' });
                },
                onPositionUpdate: (cb) => {
                    if (window.PaperTrading) {
                        window.PaperTrading.onUpdate(() => cb(window.PaperTrading.getPositions()));
                    }
                }
            });

            // 2. Register MetaTrader 5 (MT5) Adapter
            this.registerBroker('mt5', {
                name: 'MetaTrader 5',
                isReady: () => Boolean(window.MT5API && window.MT5API.isConnected),
                isConnected: () => Boolean(window.MT5API && window.MT5API.isConnected && window.MT5API.getActiveAccount()),
                getActiveAccount: () => window.MT5API ? window.MT5API.getActiveAccount() : null,
                getAccountSummary: () => {
                    if (!window.MT5API) return null;
                    const acc = window.MT5API.getActiveAccount();
                    if (!acc) return null;
                    return {
                        connected: true,
                        brokerName: 'MetaTrader 5',
                        accountLogin: acc.login || acc.id,
                        server: acc.server,
                        balance: acc.balance || 0.0,
                        equity: acc.equity || acc.balance || 0.0,
                        floatingPnl: (acc.equity && acc.balance) ? (acc.equity - acc.balance) : 0.0,
                        usedMargin: acc.margin || 0.0,
                        freeMargin: acc.margin_free || acc.balance || 0.0,
                        currency: acc.currency || 'USD'
                    };
                },
                getPositions: async () => window.MT5API ? await window.MT5API.fetchPositions() : [],
                getOrders: async () => window.MT5API ? await window.MT5API.fetchOrders() : [],
                modifyOrder: async (params) => window.MT5API ? await window.MT5API.modifyPendingOrder(params || {}) : { success: false, error: 'MT5 API not initialized' },
                cancelOrder: async (ticketOrParams, accountId = null) => {
                    if (!window.MT5API) return { success: false, error: 'MT5 API not initialized' };
                    const ticket = (ticketOrParams && typeof ticketOrParams === 'object') ? ticketOrParams.ticket : ticketOrParams;
                    const accId = (ticketOrParams && typeof ticketOrParams === 'object') ? (ticketOrParams.accountId || ticketOrParams.account_id || accountId) : accountId;
                    return await window.MT5API.cancelPendingOrder({ ticket, accountId: accId });
                },
                getHistory: async () => window.MT5API ? await window.MT5API.fetchOrderHistory() : [],
                getSymbolSpec: (symbol, accountId = null) => window.MT5API ? window.MT5API.getSymbolSpec(symbol, accountId) : null,
                ensureSymbolSpec: async (symbol, accountId = null) => window.MT5API ? await window.MT5API.ensureSymbolSpec(symbol, accountId) : null,
                placeOrder: async (params) => {
                    if (!window.MT5API) return { success: false, error: 'MT5 API not initialized' };
                    const multiAccounts = Array.from(window.MT5API.multiAccountSelection || []);
                    if (multiAccounts.length > 1 || (params.broadcast && multiAccounts.length > 0)) {
                        return await window.MT5API.broadcastOrder({
                            accountIds: multiAccounts,
                            symbol: params.symbol,
                            type: params.type,
                            orderType: params.orderType,
                            price: params.price,
                            baseLots: params.lots,
                            sl: params.sl,
                            tp: params.tp,
                            hideSl: params.hideSl,
                            hideTp: params.hideTp,
                            exactLimit: params.exactLimit,
                            reduceOnly: Boolean(params.reduceOnly),
                            entryTimeframe: params.entryTimeframe || window.MT5API.activeResolution || null
                        });
                    }
                    return await window.MT5API.placeOrder(params);
                },
                modifyPosition: async (params) => {
                    if (!window.MT5API) return { success: false };
                    return await window.MT5API.modifyPosition(params);
                },
                setDynamicSlRule: async (params) => {
                    if (!window.MT5API) return { success: false };
                    return await window.MT5API.setDynamicSlRule(params);
                },
                deleteDynamicSlRule: async (ticket, accountId = null) => {
                    if (!window.MT5API) return { success: false };
                    return await window.MT5API.deleteDynamicSlRule(ticket, accountId);
                },
                getDynamicSlRule: (ticket, accountId = null) => {
                    return window.MT5API ? window.MT5API.getDynamicSlRule(ticket, accountId) : null;
                },
                getTradeEntryTimeframe: (ticket, accountId = null) => {
                    return window.MT5API ? window.MT5API.getTradeEntryTimeframe(ticket, accountId) : null;
                },
                isGlobalStealthEnabled: () => window.MT5API ? window.MT5API.isGlobalStealthEnabled() : false,
                setGlobalStealthEnabled: (enabled) => window.MT5API ? window.MT5API.setGlobalStealthEnabled(Boolean(enabled)) : false,
                getStealthTarget: (ticket, accountId = null) => window.MT5API ? window.MT5API.getStealthTarget(ticket, accountId) : null,
                getAllStealthTargets: () => window.MT5API ? window.MT5API.getAllStealthTargets() : [],
                setStealthTarget: async (params) => window.MT5API ? await window.MT5API.setStealthTarget(params) : { success: false },
                deleteStealthTarget: async (ticket, accountId = null, restoreToBroker = false) => window.MT5API ? await window.MT5API.deleteStealthTarget(ticket, accountId, restoreToBroker) : { success: false },
                closePosition: async (params) => {
                    if (!window.MT5API) return { success: false };
                    return await window.MT5API.closePosition(params);
                },
                closeAllPositions: async (params) => {
                    if (!window.MT5API) return { success: false, closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
                    return await window.MT5API.closeAllPositions(params);
                },
                placeBatchOrders: async (params) => {
                    if (!window.MT5API) return { success: false, placed: [], failed: [], results: [], placed_count: 0, failed_count: 0 };
                    return await window.MT5API.placeBatchOrders(params);
                },
                modifyBatchPositions: async (params) => {
                    if (!window.MT5API) return { success: false, modified: [], failed: [], results: [], modified_count: 0, failed_count: 0 };
                    return await window.MT5API.modifyBatchPositions(params);
                },
                moveBreakEven: async (position) => {
                    if (!position || !position.ticket) return { success: false };
                    const buffer = (position.type === 'BUY' ? 0.10 : -0.10) * (position.symbol.includes('JPY') ? 0.01 : 0.0001);
                    const bePrice = roundPrice(position.open_price + buffer, position.symbol);
                    return await window.MT5API.modifyPosition({
                        ticket: position.ticket,
                        sl: bePrice,
                        tp: position.tp || 0.0,
                        accountId: position.account_id
                    });
                },
                closePartial: async (position, percent = 50) => {
                    if (!position || !position.ticket) return { success: false };
                    const closeLots = Math.max(0.01, Math.round((position.lots * (percent / 100)) * 100) / 100);
                    return await window.MT5API.closePosition({
                        ticket: position.ticket,
                        lots: closeLots,
                        accountId: position.account_id
                    });
                },
                subscribeQuotes: (symbol, cb) => {
                    if (window.MT5API) window.MT5API.subscribeQuotes(symbol, cb);
                },
                onPositionUpdate: (cb) => {
                    if (window.MT5API) window.MT5API.onPositionUpdate(cb);
                },
                onOrderUpdate: (cb) => {
                    if (window.MT5API && typeof window.MT5API.onOrderUpdate === 'function') window.MT5API.onOrderUpdate(cb);
                }
            });

            // 3. Register Fyers Adapter (Indian Markets)
            this.registerBroker('fyers', {
                name: 'Fyers',
                isReady: () => Boolean(window.FyersAPI && window.FyersAPI.getActiveAccount()),
                isConnected: () => {
                    if (!window.FyersAPI) return false;
                    const acc = window.FyersAPI.getActiveAccount();
                    return Boolean(acc && !window.FyersAPI.isAccountExpired(acc));
                },
                getActiveAccount: () => window.FyersAPI ? window.FyersAPI.getActiveAccount() : null,
                getAccountSummary: () => {
                    if (!window.FyersAPI) return null;
                    if (typeof window.FyersAPI.getReadOnlyAccountSummary === 'function') {
                        return window.FyersAPI.getReadOnlyAccountSummary();
                    }
                    const acc = window.FyersAPI.getActiveAccount();
                    if (!acc) return null;
                    const snap = (typeof window.FyersAPI.getReadOnlySnapshot === 'function') ? window.FyersAPI.getReadOnlySnapshot() : null;
                    const f = (snap && snap.funds) || {};
                    const bal = Number(f.totalBalance ?? f.equity ?? f.availableBalance ?? 0) || 0;
                    const eq = Number(f.equity ?? bal) || bal;
                    return {
                        connected: true,
                        brokerName: 'Fyers',
                        accountLogin: acc.fy_id,
                        appId: acc.app_id,
                        balance: bal,
                        equity: eq,
                        floatingPnl: Number(f.realizedPnl || 0),
                        usedMargin: Number(f.utilizedAmount || 0),
                        freeMargin: Number(f.availableBalance || 0),
                        currency: 'INR'
                    };
                },
                getPositions: async () => [],
                getOrders: async () => [],
                cancelOrder: async () => ({ success: false }),
                getHistory: async () => [],
                placeOrder: async () => ({ success: false, error: 'Fyers order placement integration active' }),
                modifyPosition: async () => ({ success: false }),
                closePosition: async () => ({ success: false }),
                moveBreakEven: async () => ({ success: false }),
                closePartial: async () => ({ success: false }),
                subscribeQuotes: () => {},
                onPositionUpdate: () => {}
            });

            // Bind update listeners
            if (window.MT5API) {
                window.MT5API.onPositionUpdate((pos) => {
                    if (this.getActiveBrokerKey() === 'mt5') {
                        this.notifyPositionListeners(pos);
                    }
                });
            }
            if (window.PaperTrading) {
                window.PaperTrading.onUpdate(() => {
                    if (this.getActiveBrokerKey() === 'paper') {
                        this.notifyPositionListeners(window.PaperTrading.getPositions());
                    }
                });
            }
        }

        registerBroker(name, adapter) {
            this.adapters[name.toLowerCase()] = adapter;
        }

        setBrokerMode(mode, accountId = null) {
            const next = mode === 'paper' ? 'paper' : (mode || 'auto');
            if (next === 'paper') {
                this.activeBrokerMode = 'paper';
                if (window.PaperTrading && typeof window.PaperTrading.setTabPaperMode === 'function') {
                    window.PaperTrading.setTabPaperMode(true, accountId);
                    return;
                }
            } else {
                this.activeBrokerMode = next;
                try { localStorage.setItem('tv_trading_broker_mode', next); } catch (_) {}
                if (window.PaperTrading && typeof window.PaperTrading.setTabPaperMode === 'function') {
                    window.PaperTrading.setTabPaperMode(false);
                    return;
                }
            }
            this.notifyPositionListeners();
            if (window.TradeUI) {
                window.TradeUI.renderOnChartWidget();
                if (window.TradeUI.isPanelOpen) window.TradeUI.renderSidePanel();
            }
        }

        getMarketType(symbol = '') {
            let liveSym = symbol;
            if (!liveSym) {
                try {
                    if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                        liveSym = window.tvWidget.activeChart().symbol();
                    }
                } catch (_) {}
            }
            if (!liveSym && window.TradeUI && window.TradeUI.currentSymbol) {
                liveSym = window.TradeUI.currentSymbol;
            }
            if (!liveSym && typeof window !== 'undefined' && window.location && window.location.search) {
                try { liveSym = new URLSearchParams(window.location.search).get('symbol') || ''; } catch (_) {}
            }
            const sym = String(liveSym || '').toUpperCase().trim();
            if (!sym) return 'forex';
            if (typeof window !== 'undefined' && typeof window.__tvIsIndianSymbol === 'function') {
                return window.__tvIsIndianSymbol(sym) ? 'indian' : 'forex';
            }
            return /(?:NSE|BSE|MCX|NFO|BFO|CDS):|-(?:EQ|INDEX|BE|SM|BL|BZ|IL)$|^[A-Z0-9&-]+?\d{2}[A-Z]{3}\d+(?:\.\d+)?(?:CE|PE)$|^[A-Z0-9&-]+?\d+(?:CE|PE|FUT)$|NIFTY|SENSEX|BANKEX|CRUDEOIL|GOLDM|GOLDGUINEA|GOLDPETAL|SILVERM|NATURALGAS|NATGASMINI|COPPER|ZINC|RELIANCE|TCS|INFY|HDFCBANK|ICICIBANK|SBIN/.test(sym) ? 'indian' : 'forex';
        }

        getActiveBrokerKey(symbol = null) {
            if (this.activeBrokerMode === 'paper' || (window.PaperTrading && typeof window.PaperTrading.isTabPaperMode === 'function' && window.PaperTrading.isTabPaperMode())) {
                return 'paper';
            }
            // Chart market strictly governs live broker routing: an MT5 preference must NEVER bind onto an Indian/MCX/NSE/BSE chart (and vice versa).
            const market = this.getMarketType(symbol);
            return market === 'indian' ? 'fyers' : 'mt5';
        }

        getActiveAdapter(symbol = null) {
            const key = this.getActiveBrokerKey(symbol);
            return this.adapters[key] || this.adapters['mt5'];
        }

        isBrokerConnected(symbol = null) {
            const adapter = this.getActiveAdapter(symbol);
            if (!adapter) return false;
            return typeof adapter.isConnected === 'function' ? adapter.isConnected() : Boolean(adapter.isReady && adapter.isReady());
        }

        async placeOrder(params) {
            const sym = params ? params.symbol : null;
            const replayActive = Boolean(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive());
            if (replayActive && this.getActiveBrokerKey(sym) !== 'paper') {
                return { success: false, error: 'Bar Replay is active — switch this tab to Paper Mode or exit Replay to trade live.' };
            }
            if (!replayActive && this.ensurePaperOnNoAccount) this.ensurePaperOnNoAccount(sym);
            const adapter = this.getActiveAdapter(sym);
            if (!adapter) return { success: false, error: 'No active broker adapter.' };
            const sideU = String(params?.type || params?.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
            if (this.isHybridMode(sym) && !(params && (params.reduceOnly || params._internalBypass))) {
                const isRev = Boolean(params && (params.isReverse || params._isReverse || /^(?:TV Rev\b|DOM Reverse\b)/i.test(String(params.comment || ''))));
                if (isRev) {
                    const revErr = 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.';
                    try { window.TradeUIInstance?.showToast?.(revErr, 'error'); } catch (_) {}
                    return { success: false, blocked: true, code: 'HYBRID_REVERSE_BLOCKED', error: revErr };
                }
                const lock = await this.getHybridDirectionalLockAsync(sym);
                if (lock && (lock.lockedSide === sideU || lock.lockedSide === 'BOTH')) {
                    try { window.TradeUIInstance?.showToast?.(lock.reason, 'error'); } catch (_) {}
                    return { success: false, blocked: true, code: 'HYBRID_DIRECTION_LOCK', error: lock.reason };
                }
            }
            const enriched = (params && !params.entryTimeframe && window.MT5API && window.MT5API.activeResolution)
                ? { ...params, entryTimeframe: window.MT5API.activeResolution }
                : params;
            return await adapter.placeOrder(enriched);
        }

        async modifyPosition(params) {
            if (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive() && this.getActiveBrokerKey() !== 'paper') {
                return { success: false, error: 'Bar Replay active — live modifications disabled.' };
            }
            const adapter = this.getActiveAdapter();
            if (!adapter) return { success: false, error: 'No active broker adapter.' };
            return await adapter.modifyPosition(params);
        }

        async setDynamicSlRule(params) {
            const adapter = this.getActiveAdapter(params ? params.symbol : null);
            if (!adapter || typeof adapter.setDynamicSlRule !== 'function') {
                return window.MT5API ? await window.MT5API.setDynamicSlRule(params) : { success: false, error: 'Dynamic SL not supported' };
            }
            return await adapter.setDynamicSlRule(params);
        }

        async deleteDynamicSlRule(ticket, accountId = null, symbol = null) {
            const adapter = this.getActiveAdapter(symbol);
            if (!adapter || typeof adapter.deleteDynamicSlRule !== 'function') {
                return window.MT5API ? await window.MT5API.deleteDynamicSlRule(ticket, accountId) : { success: false, error: 'Dynamic SL not supported' };
            }
            return await adapter.deleteDynamicSlRule(ticket, accountId);
        }

        getDynamicSlRule(ticket, accountId = null) {
            return window.MT5API && typeof window.MT5API.getDynamicSlRule === 'function'
                ? window.MT5API.getDynamicSlRule(ticket, accountId)
                : null;
        }

        getTradeEntryTimeframe(ticket, accountId = null) {
            return window.MT5API && typeof window.MT5API.getTradeEntryTimeframe === 'function'
                ? window.MT5API.getTradeEntryTimeframe(ticket, accountId)
                : null;
        }

        isGlobalStealthEnabled() {
            return window.MT5API && typeof window.MT5API.isGlobalStealthEnabled === 'function'
                ? window.MT5API.isGlobalStealthEnabled()
                : false;
        }

        setGlobalStealthEnabled(enabled) {
            return window.MT5API && typeof window.MT5API.setGlobalStealthEnabled === 'function'
                ? window.MT5API.setGlobalStealthEnabled(Boolean(enabled))
                : false;
        }

        getStealthTarget(ticket, accountId = null) {
            return window.MT5API && typeof window.MT5API.getStealthTarget === 'function'
                ? window.MT5API.getStealthTarget(ticket, accountId)
                : null;
        }

        getAllStealthTargets() {
            return window.MT5API && typeof window.MT5API.getAllStealthTargets === 'function'
                ? window.MT5API.getAllStealthTargets()
                : [];
        }

        async setStealthTarget(params) {
            const adapter = this.getActiveAdapter(params ? params.symbol : null);
            if (!adapter || typeof adapter.setStealthTarget !== 'function') {
                return window.MT5API ? await window.MT5API.setStealthTarget(params) : { success: false, error: 'Stealth not supported' };
            }
            return await adapter.setStealthTarget(params);
        }

        async deleteStealthTarget(ticket, accountId = null, restoreToBroker = false, symbol = null) {
            const adapter = this.getActiveAdapter(symbol);
            if (!adapter || typeof adapter.deleteStealthTarget !== 'function') {
                return window.MT5API ? await window.MT5API.deleteStealthTarget(ticket, accountId, restoreToBroker) : { success: false, error: 'Stealth not supported' };
            }
            return await adapter.deleteStealthTarget(ticket, accountId, restoreToBroker);
        }

        async modifyOrder(params, brokerKey = null) {
            const adapter = brokerKey ? this.adapters[brokerKey] : this.getActiveAdapter();
            if (!adapter || typeof adapter.modifyOrder !== 'function') return { success: false, error: 'Modify order not supported' };
            return await adapter.modifyOrder(params);
        }

        async closePosition(params) {
            if (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive() && this.getActiveBrokerKey() !== 'paper') {
                return { success: false, error: 'Bar Replay active — live close disabled.' };
            }
            const adapter = this.getActiveAdapter();
            if (!adapter) return { success: false, error: 'No active broker adapter.' };
            return await adapter.closePosition(params);
        }

        async closeAllPositions(params = {}) {
            if (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive() && this.getActiveBrokerKey() !== 'paper') {
                return { success: false, error: 'Bar Replay active — live close disabled.', closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
            }
            const adapter = this.getActiveAdapter();
            if (!adapter) return { success: false, error: 'No active broker adapter.', closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
            if (typeof adapter.closeAllPositions === 'function') {
                return await adapter.closeAllPositions(params);
            }
            const posList = Array.isArray(params.tickets)
                ? params.tickets.map(t => ({ ticket: t, account_id: params.accountId }))
                : ((await this.getPositions()) || []).filter(p => !Array.isArray(params.symbols) || !params.symbols.length || params.symbols.map(s => String(s).split(':').pop().toUpperCase()).includes(String(p.symbol || '').split(':').pop().toUpperCase()));
            const settled = await Promise.allSettled(posList.map(p => adapter.closePosition({ ticket: p.ticket, lots: p.lots, accountId: params.accountId || p.account_id })));
            const closed = [];
            const failed = [];
            settled.forEach((r, idx) => {
                const v = r.status === 'fulfilled' && r.value ? r.value : { success: false, ticket: posList[idx]?.ticket };
                if (v.success !== false) closed.push(v);
                else failed.push(v);
            });
            return { success: failed.length === 0, closed, failed, cancelled: [], results: [...closed, ...failed], closed_count: closed.length, failed_count: failed.length, cancelled_count: 0 };
        }

        async placeBatchOrders(params = {}) {
            const orders = Array.isArray(params.orders) ? params.orders : [];
            if (!orders.length) return { success: true, placed: [], failed: [], results: [], placed_count: 0, failed_count: 0 };
            const adapter = this.getActiveAdapter(orders[0]?.symbol);
            if (!adapter) return { success: false, error: 'No active broker adapter.', placed: [], failed: [], results: [], placed_count: 0, failed_count: orders.length };
            if (typeof adapter.placeBatchOrders === 'function') {
                return await adapter.placeBatchOrders(params);
            }
            const placed = [];
            const failed = [];
            const settled = await Promise.allSettled(orders.map((o) => this.placeOrder({ ...o, orderType: o.orderType || 'market' })));
            settled.forEach((s, idx) => {
                const v = (s.status === 'fulfilled' && s.value) ? s.value : { success: false, symbol: orders[idx]?.symbol };
                if (v.success !== false) placed.push(v);
                else failed.push(v);
            });
            return { success: failed.length === 0, placed, failed, results: [...placed, ...failed], placed_count: placed.length, failed_count: failed.length, transport: 'concurrent_pool' };
        }

        async modifyBatchPositions(params = {}) {
            const mods = Array.isArray(params.modifications) ? params.modifications : [];
            if (!mods.length) return { success: true, modified: [], failed: [], results: [], modified_count: 0, failed_count: 0 };
            const adapter = this.getActiveAdapter(params.symbol);
            if (!adapter) return { success: false, error: 'No active broker adapter.', modified: [], failed: [], results: [], modified_count: 0, failed_count: mods.length };
            if (typeof adapter.modifyBatchPositions === 'function') {
                return await adapter.modifyBatchPositions(params);
            }
            const modified = [];
            const failed = [];
            const settled = await Promise.allSettled(mods.map((m) => this.modifyPosition({ ...m, accountId: params.accountId || m.accountId || m.account_id })));
            settled.forEach((s, idx) => {
                const v = (s.status === 'fulfilled' && s.value) ? s.value : { success: false, ticket: mods[idx]?.ticket };
                if (v.success !== false) modified.push(v);
                else failed.push(v);
            });
            return { success: failed.length === 0, modified, failed, results: [...modified, ...failed], modified_count: modified.length, failed_count: failed.length, transport: 'concurrent_pool' };
        }

        async moveBreakEven(position) {
            const adapter = this.getActiveAdapter(position ? position.symbol : null);
            if (!adapter || !adapter.moveBreakEven) return { success: false };
            return await adapter.moveBreakEven(position);
        }

        async closePartial(position, percent = 50) {
            const adapter = this.getActiveAdapter(position ? position.symbol : null);
            if (!adapter || !adapter.closePartial) return { success: false };
            return await adapter.closePartial(position, percent);
        }

        async flatten(symbol = null) {
            const targetSymbol = symbol || (window.TradeUI ? window.TradeUI.currentSymbol : null);
            const cleanSym = targetSymbol ? targetSymbol.split(':').pop().toUpperCase() : null;
            const res = await this.closeAllPositions({ symbols: cleanSym ? [cleanSym] : null });
            this.notifyPositionListeners();
            return { success: res?.success !== false, count: Number(res?.closed_count || 0), ...res };
        }

        async cancelAllOrders(symbol = null) {
            const targetSymbol = symbol || (window.TradeUI ? window.TradeUI.currentSymbol : null);
            const adapter = this.getActiveAdapter(targetSymbol);
            if (!adapter || typeof adapter.getOrders !== 'function') return { success: false };
            const orders = await adapter.getOrders();
            const cleanSym = targetSymbol ? targetSymbol.split(':').pop().toUpperCase() : null;
            const targetOrders = cleanSym ? orders.filter(o => o.symbol.split(':').pop().toUpperCase() === cleanSym) : orders;
            let count = 0;
            for (const o of targetOrders) {
                await this.cancelOrder(o.ticket || o.id);
                count++;
            }
            return { success: true, count };
        }

        async reverse(symbol = null) {
            const targetSymbol = symbol || (window.TradeUI ? window.TradeUI.currentSymbol : null);
            if (this.isHybridMode(targetSymbol)) {
                const err = 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.';
                try { window.TradeUIInstance?.showToast?.(err, 'error'); } catch (_) {}
                return { success: false, blocked: true, code: 'HYBRID_REVERSE_BLOCKED', error: err };
            }
            const adapter = this.getActiveAdapter(targetSymbol);
            if (!adapter || typeof adapter.getPositions !== 'function') return { success: false };
            const positions = await adapter.getPositions();
            const cleanSym = targetSymbol ? targetSymbol.split(':').pop().toUpperCase() : null;
            const targetPos = cleanSym ? positions.filter(p => p.symbol.split(':').pop().toUpperCase() === cleanSym) : positions;
            if (!targetPos || targetPos.length === 0) return { success: false, error: 'No position to reverse' };

            for (const pos of targetPos) {
                await this.closePosition({ ticket: pos.ticket, symbol: pos.symbol, lots: pos.lots });
                const oppositeSide = (pos.type === 'BUY' || pos.side === 'BUY') ? 'SELL' : 'BUY';
                await this.placeOrder({
                    symbol: pos.symbol,
                    side: oppositeSide,
                    orderType: 'market',
                    lots: pos.lots,
                    isReverse: true,
                    comment: 'DOM Reverse'
                });
            }
            this.notifyPositionListeners();
            return { success: true };
        }

        async getPositions(brokerKey = null) {
            const adapter = brokerKey ? this.adapters[brokerKey] : this.getActiveAdapter();
            if (!adapter || typeof adapter.getPositions !== 'function') return [];
            return await adapter.getPositions();
        }

        async getOrders(brokerKey = null) {
            const adapter = brokerKey ? this.adapters[brokerKey] : this.getActiveAdapter();
            if (!adapter || typeof adapter.getOrders !== 'function') return [];
            return await adapter.getOrders();
        }

        async cancelOrder(ticketOrParams, brokerKey = null, accountId = null) {
            const adapter = brokerKey ? this.adapters[brokerKey] : this.getActiveAdapter();
            if (!adapter || typeof adapter.cancelOrder !== 'function') return { success: false, error: 'Cancel order not supported' };
            return await adapter.cancelOrder(ticketOrParams, accountId);
        }

        async getHistory(brokerKey = null) {
            const adapter = brokerKey ? this.adapters[brokerKey] : this.getActiveAdapter();
            if (!adapter || typeof adapter.getHistory !== 'function') return [];
            return await adapter.getHistory();
        }

        getAccountSummary(brokerKey = null, symbol = null) {
            const adapter = brokerKey ? this.adapters[brokerKey] : this.getActiveAdapter(symbol);
            if (!adapter || typeof adapter.getAccountSummary !== 'function') return null;
            return adapter.getAccountSummary();
        }

        onPositionUpdate(cb) {
            this.positionListeners.add(cb);
            const adapter = this.getActiveAdapter();
            if (adapter && typeof adapter.getPositions === 'function') {
                adapter.getPositions().then(pos => cb(pos));
            }
        }

        notifyPositionListeners(positions = null) {
            if (positions === null) {
                const adapter = this.getActiveAdapter();
                if (adapter && typeof adapter.getPositions === 'function') {
                    adapter.getPositions().then(pos => {
                        this.positionListeners.forEach(cb => { try { cb(pos); } catch (_) {} });
                    });
                    return;
                }
            }
            this.positionListeners.forEach(cb => {
                try { cb(positions || []); } catch (_) {}
            });
        }

        normalizeExecutionMode(mode, fallback = 'hybrid') {
            const m = String(mode || '').trim().toLowerCase();
            if (m === 'fyers' || m === 'netting' || m === 'net') return 'fyers';
            if (m === 'mt5' || m === 'hedging' || m === 'hedge') return 'mt5';
            if (m === 'hybrid' || m === 'one_way' || m === 'oneway') return 'hybrid';
            return fallback;
        }

        getBrokerExecutionMode(brokerKey = null, symbol = null) {
            const key = brokerKey || this.getActiveBrokerKey(symbol);
            if (key === 'paper' && window.PaperTrading && typeof window.PaperTrading.getExecutionMode === 'function') {
                return this.normalizeExecutionMode(window.PaperTrading.getExecutionMode(), 'hybrid');
            }
            const def = key === 'fyers' ? 'fyers' : (key === 'mt5' ? 'mt5' : 'hybrid');
            try {
                const stored = localStorage.getItem(`tv_exec_mode_${key}`);
                if (stored) return this.normalizeExecutionMode(stored, def);
            } catch (_) {}
            return def;
        }

        _mixedSidesFor(positions, orders, filterSym = null) {
            const sidesBySym = new Map();
            const add = (sym, isSell, isPend) => {
                const c = this._cleanSymKey(sym);
                if (!c || (filterSym && c !== filterSym)) return;
                let s = sidesBySym.get(c);
                if (!s) { s = { buy: false, sell: false, openCount: 0, pendingCount: 0 }; sidesBySym.set(c, s); }
                if (isSell) s.sell = true; else s.buy = true;
                if (isPend) s.pendingCount++; else s.openCount++;
            };
            for (const p of (positions || [])) if (p && Math.abs(Number(p.lots || p.netQty || 0)) > 1e-6) add(p.symbol, String(p.type || '').toUpperCase() === 'SELL', false);
            for (const o of (orders || [])) if (o && !o.reduceOnly && Number(o.lots || 0) > 1e-6) add(o.symbol, String(o.type || '').toUpperCase().startsWith('SELL'), true);
            return sidesBySym;
        }

        canSwitchExecutionMode(targetMode, brokerKey = null, accountId = null, liveArrays = null) {
            const key = brokerKey || this.getActiveBrokerKey();
            const def = key === 'fyers' ? 'fyers' : (key === 'mt5' ? 'mt5' : 'hybrid');
            const next = this.normalizeExecutionMode(targetMode, def);
            if (key === 'paper' && window.PaperTrading?.checkCanSwitchExecutionMode) {
                return window.PaperTrading.checkCanSwitchExecutionMode(next, accountId);
            }
            if (key === 'fyers' && next !== 'fyers') {
                return { ok: false, blocked: true, code: 'LIVE_SERVER_MODE_LOCKED', mixedSymbols: [], error: 'Live FYERS enforces Netting on server.' };
            }
            if (key === 'mt5') {
                if (next === 'fyers') return { ok: false, blocked: true, code: 'LIVE_SERVER_MODE_LOCKED', mixedSymbols: [], error: 'Live MT5 uses ticket server execution; Netting unavailable.' };
                if (next === 'hybrid' && this.getBrokerExecutionMode(key) !== 'hybrid') {
                    const ui = window.TradeUIInstance || window.TradeUI;
                    const map = this._mixedSidesFor(liveArrays?.positions ?? (window.MT5API?.positions || ui?.positions), liveArrays?.orders ?? (window.MT5API?.orders || ui?.orders));
                    const mixedSymbols = Array.from(map.entries()).filter(([, s]) => s.buy && s.sell).map(([sym]) => sym);
                    if (mixedSymbols.length) {
                        return { ok: false, blocked: true, code: 'HYBRID_MIXED_CLEANUP_REQUIRED', mixedSymbols, error: `Clean up mixed BUY & SELL on ${mixedSymbols.join(', ')} before Hybrid Mode.` };
                    }
                }
            }
            return { ok: true, blocked: false, code: '', mixedSymbols: [], error: '' };
        }

        async setBrokerExecutionMode(mode, brokerKey = null, accountId = null, opts = {}) {
            const key = brokerKey || this.getActiveBrokerKey();
            const def = key === 'fyers' ? 'fyers' : (key === 'mt5' ? 'mt5' : 'hybrid');
            const next = this.normalizeExecutionMode(mode, def);
            if (key === 'paper' && window.PaperTrading?.setExecutionMode) {
                const res = await window.PaperTrading.setExecutionMode(next, accountId, opts);
                if (res && res.success === false) return res;
            } else {
                const ad = this.adapters[key] || this.getActiveAdapter(), ui = window.TradeUIInstance || window.TradeUI;
                const [positions, orders] = await Promise.all([
                    ad?.getPositions ? ad.getPositions().catch(() => ui?.positions || []) : (ui?.positions || []),
                    ad?.getOrders ? ad.getOrders().catch(() => ui?.orders || []) : (ui?.orders || [])
                ]);
                const chk = this.canSwitchExecutionMode(next, key, accountId, { positions, orders });
                if (!chk.ok) return { success: false, blocked: true, code: chk.code, mixedSymbols: chk.mixedSymbols, error: chk.error };
                try { localStorage.setItem(`tv_exec_mode_${key}`, next); } catch (_) {}
            }
            this.notifyPositionListeners();
            try { window.TradeUI?.renderOnChartWidget?.(); window.TradeUI?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, executionMode: next };
        }

        getExecutionMode(symbol = null) { return this.getBrokerExecutionMode(null, symbol); }
        isHybridMode(symbol = null) { return this.getExecutionMode(symbol) === 'hybrid'; }
        _cleanSymKey(sym = '') { return String(sym || '').trim().toUpperCase().replace(/^(?:NSE|BSE|MCX|NFO|BFO|CDS):/, ''); }

        _computeLockFromArrays(symbol, positions, orders) {
            const cSym = this._cleanSymKey(symbol), s = this._mixedSidesFor(positions, orders, cSym).get(cSym);
            if (!s) return { lockedSide: null, activeSide: null, openCount: 0, pendingCount: 0, reason: '' };
            if (s.buy && s.sell) return { lockedSide: 'BOTH', activeSide: 'MIXED', openCount: s.openCount, pendingCount: s.pendingCount, reason: `Hybrid 1-Way: Clean up mixed BUY & SELL on ${cSym} to 0 first.` };
            const activeSide = s.buy ? 'BUY' : 'SELL', lockedSide = activeSide === 'BUY' ? 'SELL' : 'BUY';
            return { lockedSide, activeSide, openCount: s.openCount, pendingCount: s.pendingCount, reason: `Hybrid 1-Way: ${lockedSide} blocked while ${activeSide} ${s.openCount ? 'position' : 'order'} open on ${cSym}.` };
        }
        getHybridDirectionalLock(symbol = null, extPos = null, extOrd = null) {
            const sym = symbol || window.TradeUIInstance?.currentSymbol || '';
            if (!this.isHybridMode(sym)) return { lockedSide: null, activeSide: null, openCount: 0, pendingCount: 0, reason: '' };
            if (this.getActiveBrokerKey(sym) === 'paper' && window.PaperTrading?.getDirectionalLock) return window.PaperTrading.getDirectionalLock(sym);
            const ui = window.TradeUIInstance || window.TradeUI;
            return this._computeLockFromArrays(sym, extPos || ui?.positions || [], extOrd || ui?.orders || []);
        }
        async getHybridDirectionalLockAsync(symbol = null) {
            const sym = symbol || window.TradeUIInstance?.currentSymbol || '';
            if (!this.isHybridMode(sym) || (this.getActiveBrokerKey(sym) === 'paper' && window.PaperTrading?.getDirectionalLock)) return this.getHybridDirectionalLock(sym);
            const ad = this.getActiveAdapter(sym);
            const [p, o] = await Promise.all([ad?.getPositions ? ad.getPositions().catch(() => []) : [], ad?.getOrders ? ad.getOrders().catch(() => []) : []]);
            return this.getHybridDirectionalLock(sym, p, o);
        }

        _poolSync(fn, sym, accId, defVal) {
            const k = this.getActiveBrokerKey(sym);
            if (!this.isHybridMode(sym)) return defVal;
            const pt = k === 'paper' ? window.PaperTrading : null;
            if (pt && pt[fn]) return pt[fn].call(pt, sym, accId);
            const live = window.TVDraftOrderModes?.liveMergedTargets;
            return (live && live[fn]) ? live[fn].call(live, k, sym) : defVal;
        }
        getMergedTargets(symbol = null, accountId = null) { return this._poolSync('getMergedTargets', symbol, accountId, []); }
        getExitPoolSummary(s = null, a = null) { return this._poolSync('getExitPoolSummary', s, a, { symbol: s || '', totalOpenLots: 0, tp: { allocatedLots: 0, remainingFreeLots: 0, entries: [] }, sl: { allocatedLots: 0, remainingFreeLots: 0, entries: [] } }); }
        async _poolAsync(fn, p = {}, r = true) {
            const k = this.getActiveBrokerKey(p.symbol);
            if (r && !this.isHybridMode(p.symbol)) return { success: false, error: 'Hybrid mode required' };
            const pt = k === 'paper' ? window.PaperTrading : null;
            if (pt && pt[fn]) return pt[fn].call(pt, p);
            const lv = window.TVDraftOrderModes?.liveMergedTargets;
            return (lv && lv[fn]) ? (lv[fn].length >= 3 ? lv[fn].call(lv, this, k, p) : lv[fn].call(lv, k, p)) : { success: false, error: 'Loading' };
        }
    }
    for (const [m, r] of [['createPoolExit',1],['splitPoolExit',0],['mergePoolExits',1],['convertToPoolExit',1],['setMergedTarget',1],['modifyMergedTarget',0],['deleteMergedTarget',0],['closeMergedTarget',0]]) {
        TradingEngine.prototype[m] = function (p = {}) { return this._poolAsync(m, p, Boolean(r)); };
    }

    function roundPrice(price, symbol) {
        if (!price) return 0.0;
        if (symbol.includes('JPY') || symbol.includes('US30') || symbol.includes('NAS')) {
            return Math.round(price * 100) / 100;
        }
        return Math.round(price * 100000) / 100000;
    }

    window.TradingEngine = new TradingEngine();

})(window);
