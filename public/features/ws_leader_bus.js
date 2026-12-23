/* Cross-Tab WebSocket Leader Election & Realtime Event Fan-Out Bus.
 * Zero <head> budget cost (lazy-loaded immediately before fyers_account_stream.js).
 *
 * - Elects exactly ONE Leader tab per `lockPrefix:accountKey` via the Web Locks API
 *   (`navigator.locks`), so every broker account opens at most 1 Order WebSocket and
 *   runs at most 1 background REST/history sync across ALL open browser tabs.
 * - Fan-outs live snapshots and WS order/position/trade/funds deltas to every Follower
 *   tab (including MT5 / Deriv / other-broker tabs) over `BroadcastChannel` in < 1ms
 *   with ZERO `localStorage` writes (protects Chromium Tag 14 PartitionAlloc RSS).
 * - Automatic failover: closing/crashing/reloading the Leader tab immediately releases
 *   its Web Lock and promotes a waiting Follower with zero polling or stale locks.
 * - Paper accounts never touch this bus. */
(function (root) {
    'use strict';

    const DEFAULT_CHANNEL = 'tv_fyers_live_bus_v1';
    const M2M_THROTTLE_MS = 1000;
    const IMMEDIATE_EVENTS = new Set([
        'fyers_orders_updated',
        'fyers_positions_updated',
        'fyers_trades_updated',
        'fyers_funds_updated',
        'fyers_holdings_updated',
        'fyers_profile_updated',
        'fyers_account_snapshot_updated',
        'fyers_order_ws_status'
    ]);
    const PASS_EVENTS = new Set([
        'fyers_history_progress',
        'fyers_history_updated'
    ]);

    function makeTabId() {
        return `wlb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }

    function createLeaderBus(opts = {}) {
        const channelName = String(opts.channelName || DEFAULT_CHANNEL);
        const lockPrefix = String(opts.lockPrefix || 'tv_ws_leader');
        const tabId = String(opts.tabId || makeTabId());
        const locksApi = opts.locks !== undefined
            ? opts.locks
            : (root.navigator && root.navigator.locks && typeof root.navigator.locks.request === 'function' ? root.navigator.locks : null);
        const BcCtor = opts.BroadcastChannel !== undefined
            ? opts.BroadcastChannel
            : (typeof root.BroadcastChannel === 'function' ? root.BroadcastChannel : null);

        let _bc = null;
        let _acctKey = '';
        let _isLeader = false;
        let _closed = false;
        let _gen = 0;
        let _releaseLock = null;
        let _waitAbort = null;

        function ensureChannel() {
            if (_closed || _bc || !BcCtor) return _bc;
            try {
                _bc = new BcCtor(channelName);
                _bc.onmessage = (ev) => {
                    const msg = ev && ev.data;
                    if (!msg || typeof msg !== 'object' || msg.tabId === tabId) return;
                    if (!_acctKey || msg.acctKey !== _acctKey) return;
                    if (typeof opts.onMessage === 'function') {
                        try { opts.onMessage(msg, { isLeader: _isLeader, acctKey: _acctKey }); } catch (_) {}
                    }
                };
            } catch (_) {
                _bc = null;
            }
            return _bc;
        }

        function post(type, payload = {}) {
            if (_closed || !_acctKey) return false;
            const bc = ensureChannel();
            if (!bc) return false;
            try {
                bc.postMessage({ v: 1, type, tabId, acctKey: _acctKey, ts: Date.now(), ...payload });
                return true;
            } catch (_) {
                return false;
            }
        }

        function releaseLockOnly() {
            _isLeader = false;
            if (_waitAbort) {
                try { _waitAbort.abort(); } catch (_) {}
                _waitAbort = null;
            }
            if (_releaseLock) {
                const fn = _releaseLock;
                _releaseLock = null;
                try { fn(); } catch (_) {}
            }
        }

        function holdLock(key, gen) {
            return new Promise((resolve) => {
                if (_closed || gen !== _gen || _acctKey !== key) {
                    resolve();
                    return;
                }
                _isLeader = true;
                _releaseLock = () => { _releaseLock = null; resolve(); };
                if (typeof opts.onBecomeLeader === 'function') {
                    try { opts.onBecomeLeader(key); } catch (_) {}
                }
            });
        }

        function queuePromotion(key, gen) {
            if (!locksApi || _closed || gen !== _gen) return;
            const ac = typeof AbortController === 'function' ? new AbortController() : null;
            _waitAbort = ac;
            const reqOpts = ac ? { signal: ac.signal } : undefined;
            try {
                const p = reqOpts
                    ? locksApi.request(`${lockPrefix}:${key}`, reqOpts, () => holdLock(key, gen))
                    : locksApi.request(`${lockPrefix}:${key}`, () => holdLock(key, gen));
                if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch (_) {}
        }

        function elect(accountKey, forceReelect = false) {
            const key = String(accountKey || '').trim();
            if (!key) {
                release();
                return 'none';
            }
            if (!forceReelect && key === _acctKey && (_isLeader || _waitAbort)) {
                return _isLeader ? 'leader' : 'follower';
            }
            releaseLockOnly();
            _acctKey = key;
            _gen += 1;
            const gen = _gen;
            ensureChannel();

            if (!locksApi) {
                _isLeader = true;
                if (typeof opts.onBecomeLeader === 'function') opts.onBecomeLeader(key);
                return 'leader';
            }

            try {
                locksApi.request(`${lockPrefix}:${key}`, { ifAvailable: true }, (lock) => {
                    if (_closed || gen !== _gen || _acctKey !== key) return;
                    if (lock) return holdLock(key, gen);
                    _isLeader = false;
                    if (typeof opts.onBecomeFollower === 'function') {
                        try { opts.onBecomeFollower(key); } catch (_) {}
                    }
                    queuePromotion(key, gen);
                }).catch(() => {
                    if (!_closed && gen === _gen && _acctKey === key && !_isLeader && typeof opts.onBecomeLeader === 'function') {
                        _isLeader = true;
                        opts.onBecomeLeader(key);
                    }
                });
            } catch (_) {
                _isLeader = true;
                if (typeof opts.onBecomeLeader === 'function') opts.onBecomeLeader(key);
            }
            return _isLeader ? 'leader' : 'pending';
        }

        function release() {
            _gen += 1;
            _acctKey = '';
            releaseLockOnly();
        }

        function close() {
            if (_closed) return;
            _closed = true;
            release();
            if (_bc) {
                try { _bc.close(); } catch (_) {}
                _bc = null;
            }
        }

        return {
            tabId,
            elect,
            post,
            release,
            close,
            isLeader: () => _isLeader,
            getAccountKey: () => _acctKey
        };
    }

    function packFyersState(engine, evName = '') {
        const st = (engine && engine.state) || {};
        return {
            evName,
            wsConnected: Boolean(engine.orderWsConnected),
            wsConnecting: Boolean(engine.orderWsConnecting),
            dataSource: st.dataSource || 'none',
            funds: st.funds || null,
            positions: Array.isArray(st.positions) ? st.positions : [],
            positionsOverall: st.positionsOverall || { count_total: 0, count_open: 0, pl_total: 0, pl_realized: 0, pl_unrealized: 0 },
            orders: Array.isArray(st.orders) ? st.orders : [],
            allOrders: Array.isArray(st.allOrders) ? st.allOrders : [],
            trades: Array.isArray(st.trades) ? st.trades : [],
            holdings: Array.isArray(st.holdings) ? st.holdings : [],
            holdingsOverall: st.holdingsOverall || { count_total: 0, total_investment: 0, total_current_value: 0, total_pl: 0, pnl_perc: 0 },
            profile: st.profile || null,
            lastUpdatedMs: Number(st.lastUpdatedMs || 0),
            lastRestSyncMs: Number(st.lastRestSyncMs || 0),
            lastWsMessageMs: Number(st.lastWsMessageMs || 0),
            lastError: String(st.lastError || '')
        };
    }

    function applyFyersState(engine, msg, emitLocal) {
        if (!engine || !msg) return;
        const st = engine.state;
        const prevWs = Boolean(engine._leaderWsConnected);
        engine._leaderWsConnected = Boolean(msg.wsConnected);
        engine._leaderWsConnecting = Boolean(msg.wsConnecting);
        engine._wsStandby = false;
        if (msg.funds !== undefined) st.funds = msg.funds;
        if (Array.isArray(msg.positions)) st.positions = msg.positions;
        if (msg.positionsOverall && typeof msg.positionsOverall === 'object') st.positionsOverall = msg.positionsOverall;
        if (Array.isArray(msg.orders)) st.orders = msg.orders;
        if (Array.isArray(msg.allOrders)) st.allOrders = msg.allOrders;
        if (Array.isArray(msg.trades)) st.trades = msg.trades;
        if (Array.isArray(msg.holdings)) st.holdings = msg.holdings;
        if (msg.holdingsOverall && typeof msg.holdingsOverall === 'object') st.holdingsOverall = msg.holdingsOverall;
        if (msg.profile !== undefined) st.profile = msg.profile;
        if (msg.lastUpdatedMs) st.lastUpdatedMs = Math.max(Number(st.lastUpdatedMs || 0), Number(msg.lastUpdatedMs));
        if (msg.lastRestSyncMs) st.lastRestSyncMs = Math.max(Number(st.lastRestSyncMs || 0), Number(msg.lastRestSyncMs));
        if (msg.lastWsMessageMs) st.lastWsMessageMs = Math.max(Number(st.lastWsMessageMs || 0), Number(msg.lastWsMessageMs));
        if (msg.lastError !== undefined) st.lastError = String(msg.lastError || '');
        st.dataSource = msg.wsConnected ? 'ws' : (msg.dataSource || (st.lastRestSyncMs ? 'rest' : 'none'));

        if (prevWs !== engine._leaderWsConnected) {
            emitLocal('fyers_order_ws_status', { connected: engine._leaderWsConnected, dataSource: st.dataSource, viaLeader: true });
        }
        const ev = String(msg.evName || '');
        if (ev === 'fyers_orders_updated') emitLocal(ev, { orders: st.orders, allOrders: st.allOrders, viaLeader: true });
        else if (ev === 'fyers_positions_updated') emitLocal(ev, { positions: st.positions, overall: st.positionsOverall, viaLeader: true });
        else if (ev === 'fyers_trades_updated') emitLocal(ev, { trades: st.trades, viaLeader: true });
        else if (ev === 'fyers_funds_updated') emitLocal(ev, { funds: st.funds, viaLeader: true });
        else if (ev === 'fyers_holdings_updated') emitLocal(ev, { holdings: st.holdings, overall: st.holdingsOverall, viaLeader: true });
        else if (ev === 'fyers_profile_updated') emitLocal(ev, { profile: st.profile, viaLeader: true });
        emitLocal('fyers_account_snapshot_updated', engine.getReadOnlySnapshot());
    }

    function attachFyers(engine, active, changed, opts = {}, deps = {}) {
        if (!engine || !active) return false;
        const acctKey = String(active.id || active.fyId || '').trim();
        if (!acctKey) return false;

        if (!engine._leaderBus) {
            const origEmit = engine._emit.bind(engine);
            let lastM2mAt = 0;
            let reqTimer = null;
            let gotStateSinceFollow = false;

            const bus = createLeaderBus({
                channelName: deps.channelName || DEFAULT_CHANNEL,
                lockPrefix: deps.lockPrefix || 'tv_fyers_ws_leader',
                locks: deps.locks,
                BroadcastChannel: deps.BroadcastChannel,
                onBecomeLeader: () => {
                    if (reqTimer) { clearTimeout(reqTimer); reqTimer = null; }
                    engine._wsFollowing = false;
                    engine._leaderWsConnected = false;
                    engine._leaderWsConnecting = false;
                    engine._wsStandby = false;
                    const p = engine._leaderOpts || {};
                    if (!engine.orderWsConnected && !engine.orderWsConnecting && engine.hasApiAccessToken()) {
                        engine.connectOrderWebSocket(true);
                    }
                    if (p.changed || !engine.state.lastRestSyncMs || p.force) {
                        engine.refreshAccountSnapshot({ force: Boolean(p.force), reason: 'leader_init' }).catch(() => {});
                    }
                    engine._syncRestFallbackState();
                    if (!engine._eagerHistoryTimer) {
                        engine._eagerHistoryTimer = setTimeout(() => {
                            engine._eagerHistoryTimer = null;
                            if (!engine._wsFollowing && engine.hasApiAccessToken()) {
                                engine.syncAllHistoricalReports().catch(() => {});
                            }
                        }, 1100);
                    }
                    bus.post('state', packFyersState(engine, 'fyers_account_snapshot_updated'));
                },
                onBecomeFollower: () => {
                    gotStateSinceFollow = false;
                    engine._wsFollowing = true;
                    engine._wsStandby = false;
                    if (engine._eagerHistoryTimer) { clearTimeout(engine._eagerHistoryTimer); engine._eagerHistoryTimer = null; }
                    engine.disconnectOrderWebSocket({ manual: true, silent: true });
                    engine._stopRestFallback();
                    bus.post('req_state');
                    origEmit('fyers_account_snapshot_updated', engine.getReadOnlySnapshot());
                    if (reqTimer) clearTimeout(reqTimer);
                    reqTimer = setTimeout(() => {
                        reqTimer = null;
                        if (engine._wsFollowing && !gotStateSinceFollow) bus.post('req_state');
                    }, 350);
                },
                onMessage: (msg, meta) => {
                    if (msg.type === 'req_state' && meta.isLeader) {
                        bus.post('state', packFyersState(engine));
                    } else if (msg.type === 'req_sync' && meta.isLeader) {
                        engine.refreshAccountSnapshot({ force: Boolean(msg.force), reason: 'follower_req' }).catch(() => {});
                    } else if (msg.type === 'state' && engine._wsFollowing) {
                        gotStateSinceFollow = true;
                        applyFyersState(engine, msg, origEmit);
                    } else if (msg.type === 'ev' && engine._wsFollowing && msg.name && PASS_EVENTS.has(msg.name)) {
                        origEmit(msg.name, msg.detail);
                    }
                }
            });

            engine._emit = (name, detail) => {
                origEmit(name, detail);
                if (!bus.isLeader()) return;
                if (IMMEDIATE_EVENTS.has(name)) {
                    bus.post('state', packFyersState(engine, name));
                } else if (name === 'fyers_quote_m2m_updated') {
                    const now = Date.now();
                    if ((now - lastM2mAt) >= M2M_THROTTLE_MS) {
                        lastM2mAt = now;
                        bus.post('state', packFyersState(engine, name));
                    }
                } else if (PASS_EVENTS.has(name)) {
                    bus.post('ev', { name, detail });
                }
            };

            engine._leaderBus = bus;
            if (typeof root.addEventListener === 'function') {
                root.addEventListener('pagehide', () => {
                    if (reqTimer) { clearTimeout(reqTimer); reqTimer = null; }
                    bus.close();
                }, { once: true });
            }
        }

        engine._leaderOpts = { changed: Boolean(changed), force: Boolean(opts && opts.force) };
        const role = engine._leaderBus.elect(acctKey);
        if (role === 'follower' && opts && opts.force) {
            engine._leaderBus.post('req_sync', { force: true });
        }
        return true;
    }

    function releaseFyers(engine) {
        if (engine && engine._leaderBus) engine._leaderBus.release();
        if (engine) {
            engine._wsFollowing = false;
            engine._leaderWsConnected = false;
            engine._leaderWsConnecting = false;
            engine._wsStandby = false;
        }
    }

    root.TVWsLeaderBus = {
        DEFAULT_CHANNEL,
        createLeaderBus,
        packFyersState,
        applyFyersState,
        attachFyers,
        releaseFyers
    };
})(typeof window !== 'undefined' ? window : globalThis);
