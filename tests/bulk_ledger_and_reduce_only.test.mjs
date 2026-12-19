import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('TVExecNotify summarizes mega-batches cleanly and coalesces burst fills/closes', () => {
    const mod = require(path.join(ROOT, 'public/features/mt5_exec_notify.js'));

    const lines = [
        'BUY XAUUSD +$1.20 (#1001)',
        'BUY XAUUSD -$0.40 (#1002)',
        'SELL XAUUSD +$2.10 (#1003)',
    ];
    const sum = mod.summarizeRawMessages(lines);
    assert.equal(sum.count, 3);
    assert.equal(sum.buyCount, 2);
    assert.equal(sum.sellCount, 1);
    assert.equal(sum.netPnl, 2.9);
    assert.match(sum.text, /XAUUSD/);
    assert.match(sum.text, /2 BUY \/ 1 SELL/);
    assert.match(sum.text, /Net \+\$2\.90/);

    const st = { items: [], totalCount: 0, batchTitle: 'Positions Closed' };
    mod.formatGroupDisplay(st, lines[0], 'Positions Closed', '');
    mod.formatGroupDisplay(st, lines[1], 'Positions Closed', '');
    const groupedTxt = mod.formatGroupDisplay(st, lines[2], 'Positions Closed', '');
    assert.match(groupedTxt, /^\(3\) Positions Closed: XAUUSD/);
    assert.doesNotMatch(groupedTxt, /\+1 more/);

    const flushed = [];
    const coal = new mod.BurstNotificationCoalescer({
        windowMs: 120,
        onFlush: (payload) => flushed.push(payload),
    });
    coal.enqueue({ kind: 'opened', accountId: 'acc1', ticket: 1, symbol: 'XAUUSD', side: 'BUY', lots: 0.02, price: 3650.0 });
    coal.enqueue({ kind: 'opened', accountId: 'acc1', ticket: 2, symbol: 'XAUUSD', side: 'BUY', lots: 0.03, price: 3650.2 });
    coal.flushAll();
    assert.equal(flushed.length, 1);
    assert.match(flushed[0].title, /Burst Filled ×2/);
    assert.match(flushed[0].message, /0\.05 lots/);

    const batchOpen = mod.formatBatchPlaceSummary({
        placedCount: 25,
        requestedCount: 25,
        side: 'BUY',
        symbol: 'XAUUSD',
        totalLots: 0.25,
        avgPrice: 3648.52,
        execTag: '⚡ MQL5 Async',
        elapsedMs: 250,
    });
    assert.match(batchOpen.title, /Order Filled ×25/);
    assert.match(batchOpen.message, /25\/25 BUY XAUUSD · 0\.25 lots · @ avg 3648\.52 · ⚡ MQL5 Async · 250ms · 100\.0\/s/);
});

test('TVBulkOrderLedger keeps bulk close active until explicit Discard and retains full close + open history', async () => {
    const ledger = require(path.join(ROOT, 'public/features/bulk_order_ledger.js'));
    ledger.clearHistory();
    await ledger.init();

    const closeRec = ledger.recordBulkClose({
        brokerKey: 'mt5',
        summaryText: 'Exited 2 trades · Net +$12.50',
        receipt: {
            closed: 2,
            failed: 0,
            cancelled: 1,
            accBadgeLabel: 'Deriv-Demo',
            currencySym: '$',
            timing: { calledAtMs: 1000, executedAtMs: 1320, diffMs: 320, serverExecMs: 180, execTransport: 'mql5_async', ratePerSec: 6.2 },
            slippage: {
                currencySym: '$',
                totalExpectedGross: 12.6,
                totalActualGross: 12.5,
                totalSlippageMoney: -0.10,
                totalSlippagePts: -10,
                items: [
                    { seq: 1, ticket: 101, symbol: 'XAUUSD', side: 'BUY', lots: 0.01, expectedPrice: 3650.0, closePrice: 3650.0, expectedPnl: 6.0, realizedProfit: 6.0, slipPts: 0, slipMoney: 0 },
                    { seq: 2, ticket: 102, symbol: 'XAUUSD', side: 'BUY', lots: 0.01, expectedPrice: 3650.0, closePrice: 3649.9, expectedPnl: 6.6, realizedProfit: 6.5, slipPts: -10, slipMoney: -0.10 },
                ],
            },
        },
    });
    assert.ok(closeRec && closeRec.id);
    assert.equal(ledger.getActiveCloseRecord().id, closeRec.id);
    assert.equal(ledger.getActiveCloseRecord().discarded, false);

    const openRec = ledger.recordBulkOpen({
        brokerKey: 'mt5',
        accBadgeLabel: 'Deriv-Demo',
        placed: [{ ticket: 201, symbol: 'XAUUSD', type: 'BUY', lots: 0.02, price: 3648.0 }],
        failed: [],
        requestedOrders: [{ symbol: 'XAUUSD', type: 'BUY', lots: 0.02, price: 3648.0 }],
        timing: { calledAtMs: 2000, executedAtMs: 2150, diffMs: 150, ratePerSec: 6.7 },
        summaryText: 'Placed ×1 BUY XAUUSD',
    });
    assert.equal(openRec.kind, 'open');
    // Recording a bulk open must NOT overwrite the active un-discarded bulk close summary!
    assert.equal(ledger.getActiveCloseRecord().id, closeRec.id);
    assert.equal(ledger.getSnapshot().count, 2);

    ledger.discardActiveCloseSummary(closeRec.id, null);
    assert.equal(ledger.getActiveCloseRecord(), null);
    // Record remains stored in historical ledger
    assert.equal(ledger.getSnapshot().count, 2);

    const html = ledger.renderPanelTabHtml({ isDark: false, text: '#111', muted: '#666', border: '#ddd', pillBg: '#eee', accent: '#2962ff' }, 'all', '');
    assert.match(html, /BULK CLOSE/);
    assert.match(html, /BULK OPEN/);
    assert.match(html, /Deriv-Demo/);

    ledger.deleteRecord(openRec.id);
    assert.equal(ledger.getSnapshot().count, 1);
    ledger.clearHistory();
    assert.equal(ledger.getSnapshot().count, 0);
});

test('paper_accounts modifyOrder and mt5_api forward reduceOnly cleanly without breaking Hybrid bypass', async () => {
    const store = new Map();
    const localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
    };
    const sandbox = {
        window: {},
        localStorage,
        sessionStorage: localStorage,
        document: {
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            createElement: () => ({ style: {}, dataset: {}, appendChild: () => {}, setAttribute: () => {} }),
            head: null,
            body: null,
        },
        navigator: { userAgent: 'node' },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        CustomEvent: function (t, d) { this.type = t; this.detail = d && d.detail; },
        console,
        setTimeout: (fn, ms, ...a) => { const id = setTimeout(fn, ms, ...a); id.unref?.(); return id; },
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Date,
        Math,
        JSON,
        URLSearchParams,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/paper_trading.js'), 'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/trade_manager.js'), 'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8'), sandbox);

    const pt = sandbox.window.PaperTrading;
    assert.ok(pt);
    const activeAcc = pt.getAccountById();
    const sc = pt.getActiveScope(activeAcc.id);
    const hot = pt._ensureScopeHot(activeAcc.id, sc);
    hot.positions = [];
    hot.orders = [{ ticket: 5001, symbol: 'XAUUSD', rawSymbol: 'XAUUSD', type: 'BUY', orderType: 'limit', lots: 0.02, price: 3640, sl: 0, tp: 0, reduceOnly: false }];

    // Toggling RO ON with 0 opposing positions rejects
    const rej = pt.modifyOrder({ ticket: 5001, accountId: activeAcc.id, reduceOnly: true });
    assert.equal(rej.success, false);
    assert.equal(rej.code, 'REDUCE_ONLY_NO_OPPOSING_POSITION');

    // Add opposing SELL position -> enabling RO succeeds & Hybrid allows opposite pending with reduceOnly
    hot.positions.push({ ticket: 6001, symbol: 'XAUUSD', rawSymbol: 'XAUUSD', type: 'SELL', lots: 0.05, openPrice: 3655, sl: 0, tp: 0 });
    const okMod = pt.modifyOrder({ ticket: 5001, accountId: activeAcc.id, reduceOnly: true });
    assert.equal(okMod.success, true);
    assert.equal(okMod.order.reduceOnly, true);

    // Check mt5_api placeOrder & modifyPendingOrder send reduce_only properly
    const fetchCalls = [];
    const mt5Sandbox = {
        window: {},
        localStorage,
        sessionStorage: localStorage,
        document: { addEventListener: () => {}, visibilityState: 'visible' },
        navigator: { onLine: true },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: (fn, ms, ...a) => { const id = setTimeout(fn, ms, ...a); id.unref?.(); return id; },
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        URLSearchParams,
        WebSocket: { OPEN: 1 },
        fetch: async (url, init) => {
            fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
            return { ok: true, status: 200, json: async () => ({ success: true, pending: true, ticket: 990000101, reduce_only: true }) };
        },
        TradingEngine: {
            isHybridMode: () => true,
            getHybridDirectionalLockAsync: async () => ({ lockedSide: 'BUY', reason: 'Hybrid locked' }),
        },
    };
    mt5Sandbox.window = mt5Sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), mt5Sandbox);
    const api = mt5Sandbox.window.MT5API;
    api.endpoints = [{ id: 'ep1', url: 'http://127.0.0.1:8000', enabled: true, status: 'online' }];
    api.accounts = [{ id: 'acc1', login: '202905108', endpointId: 'ep1', is_active: true }];
    api.activeAccountId = 'acc1';
    api.getEndpointForAccount = () => api.endpoints[0];
    api.waitForWebSocketReady = async () => false;

    const placeRes = await api.placeOrder({ symbol: 'XAUUSD', type: 'BUY', orderType: 'limit', price: 3640, lots: 0.02, reduceOnly: true });
    assert.equal(placeRes.success, true);
    const placeCall = fetchCalls.find(c => c.url.endsWith('/api/orders/place'));
    assert.ok(placeCall);
    assert.equal(placeCall.body.reduce_only, true);

    const modRes = await api.modifyPendingOrder({ ticket: 990000101, reduceOnly: false, accountId: 'acc1' });
    assert.equal(modRes.success, true);
    const modCall = fetchCalls.find(c => c.url.endsWith('/api/orders/pending/modify'));
    assert.ok(modCall);
    assert.equal(modCall.body.reduce_only, false);

    // Verify Paper exact_limit immediate favorable fill respects reduceOnly & rejects if 0 opposing
    hot.positions = [];
    sandbox.TradeUIInstance = { currentSymbol: 'XAUUSD', currentBid: 3695, currentAsk: 3696 };
    const exRej = pt.placeOrder({ symbol: 'XAUUSD', type: 'BUY', orderType: 'exact_limit', price: 3700, lots: 0.02, reduceOnly: true });
    assert.equal(exRej.success, false);
    assert.equal(exRej.code, 'REDUCE_ONLY_NO_OPPOSING_POSITION');
});

test('MT5Client circuit breaker curbs dead-tunnel poll/WS storms while recovering immediately on URL change', async () => {
    const store = new Map();
    const ls = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    let netCalls = [];
    let shouldFail = true;
    const sb = {
        window: {},
        localStorage: ls,
        sessionStorage: ls,
        document: { addEventListener: () => {}, visibilityState: 'visible', hidden: false },
        navigator: { onLine: true },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: (fn, ms, ...a) => { const id = setTimeout(fn, ms, ...a); id.unref?.(); return id; },
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        WebSocket: { OPEN: 1, CONNECTING: 0 },
        fetch: async (url) => {
            netCalls.push(String(url));
            if (shouldFail) throw new Error('Failed to fetch');
            return { ok: true, status: 200, json: async () => ({ accounts: [{ id: 'acc1', login: 202905108, is_connected: true }] }) };
        },
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    const api = sb.window.MT5API;
    await api._bootGistGatePromise?.catch?.(() => {});
    await api._activeSyncPromise?.catch?.(() => {});
    const ep = { id: 'ep1', name: 'oracle', url: 'https://dead-bridge.example.invalid', enabled: true, status: 'unknown', apiKey: 'k' };
    api.endpoints = [ep];
    api.activeEndpointId = 'ep1';
    api._bootGistGateSettled = true;
    api._secretsDecrypted = true;

    // 1st failure marks ep offline with backoff and stops subsequent background poll within cooldown
    netCalls = [];
    await api.syncAccounts(false);
    assert.equal(ep.status, 'offline');
    assert.equal(ep._failCount, 1);
    assert.ok(ep._nextRetryAt > Date.now());
    const countAfterFirst = netCalls.length;
    assert.equal(countAfterFirst, 1);

    // Background sync, fetchQuotes, and fetchPositions must skip dead REST URL during cooldown
    await api.syncAccounts(false);
    await api.fetchQuotes(['EURUSD'], 'acc1');
    await api.fetchPositions('acc1');
    assert.equal(netCalls.length, countAfterFirst);

    // Forced wake or network recovery resets backoff and recovers immediately when tunnel comes up
    shouldFail = false;
    await api.executeSelfHealingWakeRoutine(true);
    assert.equal(ep.status, 'online');
    assert.equal(ep._failCount, 0);
    assert.equal(ep._nextRetryAt, 0);
});
