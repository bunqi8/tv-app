/**
 * Unified Connection Health Evaluator for MT5 Fleet, FYERS & Active Chart
 * ---------------------------------------------------------------------------
 * Eliminates misleading solid-green dots when live ticks stall, order calls
 * time out, WebSockets drop to REST fallback, or accounts are offline.
 */
(function (global) {
    'use strict';

    const TICK_STALL_MS = 10000;
    const ORDER_ERR_TTL_MS = 45000;
    const COLORS = {
        online: '#089981',
        degraded: '#d97706',
        offline: '#f23645',
        paused: '#787b86'
    };

    const _orderIssues = new Map();
    const _bootAtMs = Date.now();
    const FYERS_WS_BOOT_GRACE_MS = 6000;

    function keyFor(broker, accId) {
        return `${String(broker || '').toLowerCase()}:${String(accId || 'default')}`;
    }

    function recordOrderError(broker, accId, msg = '', nowMs = Date.now()) {
        _orderIssues.set(keyFor(broker, accId), {
            message: String(msg || 'Order/close request failed').slice(0, 120),
            atMs: nowMs
        });
        global.TVHealCoord?.syncChartOverlay?.();
    }

    function recordOrderOk(broker, accId) {
        _orderIssues.delete(keyFor(broker, accId));
        global.TVHealCoord?.syncChartOverlay?.();
    }

    function getOrderIssue(broker, accId, nowMs = Date.now()) {
        const k = keyFor(broker, accId);
        const rec = _orderIssues.get(k);
        if (!rec) return null;
        if ((nowMs - rec.atMs) > ORDER_ERR_TTL_MS) {
            _orderIssues.delete(k);
            return null;
        }
        return rec;
    }

    function evaluateMt5Health(mt5Api, acc = null, opts = {}) {
        const nowMs = Number(opts.nowMs || Date.now());
        if (!mt5Api) {
            return { state: 'offline', color: COLORS.offline, label: 'Offline', shortBadge: 'OFF', tooltip: 'MT5 client not loaded', bridgeOnline: false, accountConnected: false, wsOpen: false, ticksStalled: false, orderIssue: null };
        }
        const targetAcc = acc || (typeof mt5Api.getActiveAccount === 'function' ? mt5Api.getActiveAccount() : null);
        if (targetAcc && targetAcc.paused) {
            return { state: 'paused', color: COLORS.paused, label: 'Paused', shortBadge: 'PAUSED', tooltip: 'Account paused', bridgeOnline: false, accountConnected: false, wsOpen: false, ticksStalled: false, orderIssue: null };
        }
        const ep = (targetAcc && typeof mt5Api.getEndpointForAccount === 'function')
            ? mt5Api.getEndpointForAccount(targetAcc.id)
            : (typeof mt5Api.getActiveEndpoint === 'function' ? mt5Api.getActiveEndpoint() : null);
        const bridgeOnline = Boolean(ep && ep.enabled !== false && ep.status === 'online');
        const isDnsPending = Boolean(ep && ep._offlineReason === 'tunnel_dns_nxdomain');
        const isUnauthorized = Boolean(ep && ep.status === 'unauthorized');
        const accountConnected = Boolean(targetAcc && targetAcc.is_connected);
        const sock = ep && mt5Api.wsSockets && typeof mt5Api.wsSockets.get === 'function' ? mt5Api.wsSockets.get(ep.id) : null;
        const wsOpen = Boolean(sock && sock.readyState === 1);
        const hasTickListenersForAcc = (() => {
            if (!mt5Api.tickListeners || mt5Api.tickListeners.size === 0) return false;
            for (const info of mt5Api.tickListeners.values()) {
                if (info && info.accountId && targetAcc && String(info.accountId) === String(targetAcc.id)) return true;
            }
            return false;
        })();
        const lastTickMs = Number(mt5Api._lastTickReceivedTime || 0);
        const tickAgeMs = lastTickMs > 0 ? (nowMs - lastTickMs) : 0;
        const ticksStalled = Boolean(bridgeOnline && accountConnected && hasTickListenersForAcc && opts.marketOpen !== false && lastTickMs > 0 && tickAgeMs >= TICK_STALL_MS);
        const orderIssue = getOrderIssue('mt5', targetAcc ? targetAcc.id : null, nowMs);

        const parts = [
            `Bridge: ${isUnauthorized ? 'Auth Rejected (401)' : (isDnsPending ? 'DNS Pending' : (bridgeOnline ? `Online${ep.ping ? ` (${ep.ping}ms)` : ''}` : 'Offline'))}`,
            `Account: ${targetAcc ? `#${targetAcc.login || targetAcc.id} (${accountConnected ? 'Connected' : 'Disconnected'})` : 'None'}`,
            `Stream: ${wsOpen ? (ticksStalled ? `WS Open · Ticks stalled ${Math.floor(tickAgeMs / 1000)}s` : 'WS Live') : (bridgeOnline ? 'REST Fallback' : 'Offline')}`
        ];
        if (orderIssue) parts.push(`Last Order Error: ${orderIssue.message}`);
        const tooltip = parts.join(' · ');

        if (isUnauthorized) return { state: 'offline', color: COLORS.offline, label: '401 Key Err', shortBadge: '401', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
        if (!bridgeOnline || !targetAcc || !accountConnected) {
            if (isDnsPending) return { state: 'degraded', color: COLORS.degraded, label: 'Tunnel DNS', shortBadge: 'DNS', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
            return { state: 'offline', color: COLORS.offline, label: !bridgeOnline ? 'Bridge Offline' : 'Acc Offline', shortBadge: 'OFF', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
        }
        if (orderIssue) return { state: 'degraded', color: COLORS.degraded, label: 'Order Timeout', shortBadge: 'ERR!', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
        if (ticksStalled) return { state: 'degraded', color: COLORS.degraded, label: 'Ticks Stalled', shortBadge: 'STALL', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
        if (!wsOpen) return { state: 'degraded', color: COLORS.degraded, label: 'REST Only', shortBadge: 'REST', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
        return { state: 'online', color: COLORS.online, label: 'Live · WS', shortBadge: 'WS', tooltip, bridgeOnline, accountConnected, wsOpen, ticksStalled, orderIssue };
    }

    function evaluateFyersHealth(fyersApi, fyersSnap = null, opts = {}) {
        const nowMs = Number(opts.nowMs || Date.now());
        const snap = fyersSnap || {};
        const connected = Boolean(snap.connected || (fyersApi && fyersApi.token));
        const hasApiToken = Boolean(snap.hasApiToken !== undefined ? snap.hasApiToken : (fyersApi && fyersApi.token));
        const hasWebui = Boolean(snap.hasWebuiToken !== undefined ? snap.hasWebuiToken : (fyersApi && typeof fyersApi.hasWebuiHistoryAuth === 'function' && fyersApi.hasWebuiHistoryAuth()));
        const wsOpen = Boolean(snap.orderWsConnected);
        const orderIssue = getOrderIssue('fyers', snap.targetAccount && (snap.targetAccount.fyId || snap.targetAccount.fy_id), nowMs);

        if (!connected && !hasWebui) {
            return { state: 'offline', color: COLORS.offline, label: 'Offline', shortBadge: 'OFF', tooltip: 'FYERS token missing or expired — click to reconnect', wsOpen: false, hasApiToken: false, hasWebuiToken: false, orderIssue };
        }
        if (!hasApiToken && hasWebui) {
            return { state: 'degraded', color: COLORS.degraded, label: 'WebUI Only', shortBadge: 'WEB', tooltip: 'FYERS WebUI session active (charts/data ok, API v3 token missing)', wsOpen: false, hasApiToken: false, hasWebuiToken: true, orderIssue };
        }
        if (orderIssue) {
            return { state: 'degraded', color: COLORS.degraded, label: 'Order Issue', shortBadge: 'ERR!', tooltip: `FYERS connected · Last order error: ${orderIssue.message}`, wsOpen, hasApiToken, hasWebuiToken: hasWebui, orderIssue };
        }
        if (!wsOpen && snap.orderWsStandby) {
            return { state: 'standby', color: COLORS.paused, label: 'Standby', shortBadge: 'IDLE', tooltip: 'FYERS API v3 ready · WS parked on non-FYERS tab (resumes live when viewing FYERS)', wsOpen: false, standby: true, hasApiToken, hasWebuiToken: hasWebui, orderIssue };
        }
        if (!wsOpen && snap.orderWsConnecting) {
            return { state: 'connecting', color: COLORS.paused, label: 'Connecting…', shortBadge: '…', tooltip: 'FYERS Order WebSocket connecting…', wsOpen: false, connecting: true, hasApiToken, hasWebuiToken: hasWebui, orderIssue };
        }
        if (!wsOpen) {
            return { state: 'degraded', color: COLORS.degraded, label: 'REST Only', shortBadge: 'REST', tooltip: 'FYERS API v3 active · Order WebSocket disconnected (REST fallback)', wsOpen: false, hasApiToken, hasWebuiToken: hasWebui, orderIssue };
        }
        return { state: 'online', color: COLORS.online, label: 'Live · WS', shortBadge: 'WS', tooltip: snap.orderWsViaLeader ? 'FYERS API v3 + Order WebSocket Live (shared via BroadcastChannel)' : 'FYERS API v3 + Order WebSocket Live (Read-Only)', wsOpen: true, viaLeader: Boolean(snap.orderWsViaLeader), hasApiToken, hasWebuiToken: hasWebui, orderIssue };
    }

    function detectOpenChartBroker(explicitKey = '') {
        if (explicitKey) return String(explicitKey).toLowerCase();
        // Always derive broker from the OPENED chart symbol first — NEVER from the bottom dock tab!
        try {
            const sym = String(global.tvWidget?.activeChart?.()?.symbol?.() || global.activeChartSymbol || '').toUpperCase().trim();
            if (sym) {
                if (sym.startsWith('MT5:')) return 'mt5';
                if (/^(NSE|BSE|MCX|NFO|BFO|CDS):/.test(sym)) return 'fyers';
                if (global.TradingEngine?.getMarketType?.(sym) === 'indian') return 'fyers';
                if (global.FyersAPI?.isFyersSymbol?.(sym)) return 'fyers';
                if (sym.includes(':')) return 'mt5';
            }
        } catch (_) {}
        return String((global.TVBrokerPanel && global.TVBrokerPanel.activeBroker) || 'mt5').toLowerCase();
    }

    function resolveOpenChartMt5Account(mt5Api) {
        if (!mt5Api) return null;
        try {
            const sym = String(global.tvWidget?.activeChart?.()?.symbol?.() || '').toUpperCase().trim();
            const exch = sym.includes(':') ? sym.split(':')[0] : '';
            if (exch && Array.isArray(mt5Api.accounts)) {
                const match = mt5Api.accounts.find((a) => {
                    if (!a) return false;
                    const ce = typeof mt5Api.getCleanBrokerExchange === 'function' ? String(mt5Api.getCleanBrokerExchange(a) || '').toUpperCase() : '';
                    return (ce && ce === exch) || String(a.server || '').toUpperCase().includes(exch) || String(a.nickname || '').toUpperCase().includes(exch);
                });
                if (match) return match;
            }
        } catch (_) {}
        return typeof mt5Api.getActiveAccount === 'function' ? mt5Api.getActiveAccount() : null;
    }

    function getActiveChartHealth(brokerKey = '', opts = {}) {
        const key = detectOpenChartBroker(brokerKey);
        if (key === 'paper') {
            return { state: 'online', color: '#2962ff', label: 'Paper Sandbox', shortBadge: 'SIM', tooltip: 'Local Paper Trading Sandbox (always online)', broker: 'paper' };
        }
        if (key === 'fyers') {
            const rawSnap = global.TVBrokerPanel && typeof global.TVBrokerPanel.getBrokerSnapshot === 'function' ? global.TVBrokerPanel.getBrokerSnapshot('fyers') : null;
            const nowMs = Number(opts.nowMs || Date.now());
            const inBootGrace = Boolean(global.FyersAPI?.token && (!rawSnap || (!rawSnap.orderWsConnected && !rawSnap.orderWsStandby && !rawSnap.lastError && !rawSnap.lastWsMessageMs)) && (nowMs - _bootAtMs) < FYERS_WS_BOOT_GRACE_MS);
            const snap = inBootGrace ? { ...(rawSnap || {}), connected: true, hasApiToken: true, orderWsConnecting: true } : rawSnap;
            return { ...evaluateFyersHealth(global.FyersAPI, snap, opts), broker: 'fyers' };
        }
        const chartAcc = resolveOpenChartMt5Account(global.MT5API);
        return { ...evaluateMt5Health(global.MT5API, chartAcc, opts), broker: 'mt5', accountId: chartAcc ? chartAcc.id : null };
    }

    function getFleetSummary(mt5Api, opts = {}) {
        const accs = (mt5Api && Array.isArray(mt5Api.accounts)) ? mt5Api.accounts : [];
        let online = 0, degraded = 0, offline = 0;
        const issues = [];
        for (const a of accs) {
            const h = evaluateMt5Health(mt5Api, a, opts);
            if (h.state === 'online') online++;
            else if (h.state === 'degraded') { degraded++; issues.push(`${a.nickname || a.login}: ${h.label}`); }
            else if (h.state === 'offline') { offline++; issues.push(`${a.nickname || a.login}: ${h.label}`); }
        }
        return { total: accs.length, online, degraded, offline, issues };
    }

    function installNoticeHook() {
        const notify = global.TVNotify;
        if (!notify || typeof notify.show !== 'function' || notify._tvHealthHooked) return;
        const orig = notify.show.bind(notify);
        notify.show = function (arg) {
            try {
                const msg = String((arg && arg.message) || '');
                const type = String((arg && arg.type) || '').toLowerCase();
                const src = String((arg && (arg.source || arg.broker)) || '').toLowerCase();
                const isPaperMsg = src === 'paper' || /\b(paper|strategy-only|sandbox|replay)\b/i.test(msg);
                const explicitRealBroker = /\b(mt5|fyers|deriv|exness|bridge)\b/i.test(msg);
                const inPaperMode = Boolean(global.PaperTrading && typeof global.PaperTrading.isTabPaperMode === 'function' && global.PaperTrading.isTabPaperMode());
                if ((type === 'error' || type === 'critical') && !isPaperMsg && (!inPaperMode || explicitRealBroker) && /order|position|close|modify|readtimeout|timed out/i.test(msg)) {
                    const active = global.MT5API && typeof global.MT5API.getActiveAccount === 'function' ? global.MT5API.getActiveAccount() : null;
                    recordOrderError(/fyers/i.test(msg) ? 'fyers' : 'mt5', active ? active.id : null, msg);
                } else if (type === 'success' && !isPaperMsg && (!inPaperMode || explicitRealBroker) && /filled|verified open|position opened|closed|order submitted|modified/i.test(msg)) {
                    const active = global.MT5API && typeof global.MT5API.getActiveAccount === 'function' ? global.MT5API.getActiveAccount() : null;
                    recordOrderOk(/fyers/i.test(msg) ? 'fyers' : 'mt5', active ? active.id : null);
                }
            } catch (_) {}
            return orig(arg);
        };
        notify._tvHealthHooked = true;
    }

    global.TVConnectionHealth = {
        COLORS, TICK_STALL_MS, ORDER_ERR_TTL_MS,
        recordOrderError, recordOrderOk, getOrderIssue,
        evaluateMt5Health, evaluateFyersHealth, getActiveChartHealth, getFleetSummary,
        installNoticeHook
    };

    installNoticeHook();
})(typeof window !== 'undefined' ? window : globalThis);
