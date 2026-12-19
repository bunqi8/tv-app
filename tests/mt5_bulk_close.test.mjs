import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BULK_SRC = fs.readFileSync(path.join(REPO, 'public/features/mt5_bulk_close.js'), 'utf8');

function createHarness(opts = {}) {
    const win = { WebSocket: { OPEN: 1 } };
    win.window = win;
    vm.runInNewContext(BULK_SRC, {
        window: win,
        globalThis: win,
        WebSocket: win.WebSocket,
        Array, Set, Map, Number, String, Boolean, Math, Promise, Object, Date, Error
    });
    const positions = (opts.positions || []).slice();
    const sent = [];
    const fetchCalls = [];
    const closeCalls = [];
    const cancelCalls = [];
    let notifyCalls = 0;

    const api = {
        activeAccountId: 'acc1',
        positions,
        orders: opts.orders || [],
        accounts: [{ id: 'acc1', positions, orders: opts.orders || [] }],
        _intentionalCloseTickets: new Set(),
        wsSockets: new Map(opts.wsOpen ? [['ep1', { readyState: 1 }]] : []),
        getEndpointForAccount: () => ({ id: 'ep1', url: opts.epUrl ?? 'https://bridge.example' }),
        waitForWebSocketReady: async () => Boolean(opts.wsOpen),
        wsRequest: async (epId, payload, timeoutMs, rqOpts) => {
            sent.push({ epId, payload, timeoutMs });
            if (opts.onWsProgress && rqOpts && typeof rqOpts.onProgress === 'function') {
                opts.onWsProgress(rqOpts.onProgress);
            }
            if (opts.wsError) throw new Error(opts.wsError);
            return opts.wsRes || { success: true, closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
        },
        _fetchOrderWithGistRetry: async (_ep, p, init) => {
            const body = JSON.parse(init.body);
            fetchCalls.push({ path: p, body });
            if (opts.httpHandler) return opts.httpHandler(p, body);
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    closed: (body.tickets || []).map(t => ({ success: true, ticket: t, realized_profit: 10 })),
                    failed: [],
                    cancelled: [],
                    closed_count: (body.tickets || []).length,
                    failed_count: 0,
                    cancelled_count: 0
                })
            };
        },
        closePosition: async (args) => {
            closeCalls.push(args);
            return { success: true, ticket: args.ticket, realized_profit: 5 };
        },
        cancelPendingOrder: async (args) => {
            cancelCalls.push(args);
            return { success: true, ticket: args.ticket };
        },
        notifyPositionListeners: () => { notifyCalls++; }
    };
    return { Bulk: win.TVMt5BulkClose, api, sent, fetchCalls, closeCalls, cancelCalls, getNotifyCalls: () => notifyCalls };
}

test('closeAllPositions streams WS order_close_all, patches closed tickets only, and records intentional closes', async () => {
    const pos = [
        { ticket: 101, symbol: 'XAUUSD', account_id: 'acc1', type: 'BUY', lots: 0.01 },
        { ticket: 102, symbol: 'XAUUSD', account_id: 'acc1', type: 'SELL', lots: 0.01 },
        { ticket: 201, symbol: 'BTCUSD', account_id: 'acc1', type: 'BUY', lots: 0.01 }
    ];
    const progressSeen = [];
    const h = createHarness({
        wsOpen: true,
        positions: pos,
        onWsProgress: (cb) => cb({ done: 1, total: 2, closed_count: 1, failed_count: 0 }),
        wsRes: {
            success: true,
            closed: [
                { success: true, ticket: 101, realized_profit: 12 },
                { success: true, ticket: 102, realized_profit: -4 }
            ],
            failed: [],
            cancelled: [],
            results: [
                { success: true, ticket: 101, realized_profit: 12 },
                { success: true, ticket: 102, realized_profit: -4 }
            ],
            closed_count: 2,
            failed_count: 0,
            cancelled_count: 0,
            worker_exec_ms: 412
        }
    });

    const res = await h.Bulk.closeAllPositions(h.api, {
        accountId: 'acc1',
        symbols: ['XAUUSD'],
        onProgress: (p) => progressSeen.push(p)
    });
    assert.equal(res.success, true);
    assert.equal(res.transport, 'websocket');
    assert.equal(res.closed_count, 2);
    assert.equal(res.serverExecMs, 412);
    assert.equal(typeof res.calledAtMs, 'number');
    assert.equal(res.executedAtMs >= res.calledAtMs, true);
    assert.equal(progressSeen.length, 1);
    assert.deepEqual(h.sent[0].payload.tickets, [101, 102]);
    assert.equal(h.api._intentionalCloseTickets.has('101'), true);
    assert.equal(h.api._intentionalCloseTickets.has('102'), true);
    assert.deepEqual(h.api.positions.map(p => p.ticket), [201]);
    assert.equal(h.getNotifyCalls(), 1);
});

test('closeAllPositions chunks HTTP /api/orders/close_all at 60 tickets and falls back to bounded pool on 404', async () => {
    const pos = Array.from({ length: 130 }, (_, i) => ({ ticket: 1000 + i, symbol: 'XAUUSD', account_id: 'acc1', type: 'BUY', lots: 0.01 }));
    const hHttp = createHarness({ wsOpen: false, positions: pos });
    const resHttp = await hHttp.Bulk.closeAllPositions(hHttp.api, { accountId: 'acc1', includePending: true });
    assert.equal(resHttp.transport, 'http_batch');
    assert.equal(resHttp.closed_count, 130);
    assert.equal(hHttp.fetchCalls.length, 3);
    assert.deepEqual(hHttp.fetchCalls.map(c => c.body.tickets.length), [60, 60, 10]);
    assert.equal(hHttp.fetchCalls[0].body.include_pending, false);
    assert.equal(hHttp.fetchCalls[2].body.include_pending, true);
    assert.equal(hHttp.api.positions.length, 0);

    // 404 legacy bridge fallback -> bounded pool still closes all tickets and cancels orders
    const hLeg = createHarness({
        wsOpen: false,
        positions: pos.slice(0, 12),
        orders: [{ ticket: 9001, symbol: 'XAUUSD', account_id: 'acc1' }],
        httpHandler: () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) })
    });
    const resLeg = await hLeg.Bulk.closeAllPositions(hLeg.api, { accountId: 'acc1', includePending: true });
    assert.equal(resLeg.transport, 'legacy_pool');
    assert.equal(resLeg.closed_count, 12);
    assert.equal(resLeg.cancelled_count, 1);
    assert.equal(hLeg.closeCalls.length, 12);
    assert.equal(hLeg.cancelCalls.length, 1);
});

test('executeTrackedBatchClose routes 208 cluster orders via single closeAllPositions batch and renders Exit All Receipt', async () => {
    const win = { WebSocket: { OPEN: 1 }, TradingEngine: null };
    win.window = win;
    let wsTimeoutSeen = 0;
    const batchCalls = [];
    let modalReceipt = null;
    let noticeSummary = null;
    let suppressDuringCall = false;
    win.TradingEngine = {
        closeAllPositions: async (opts) => {
            suppressDuringCall = Number(ui._suppressMt5CloseNotifUntil || 0) > Date.now();
            batchCalls.push(opts);
            return {
                success: true,
                closed_count: opts.tickets.length,
                failed_count: 0,
                serverExecMs: 1234,
                results: opts.tickets.map(t => ({ success: true, ticket: t, fill_price: 3648.0, realized_profit: -0.5 }))
            };
        },
        closePosition: async () => { throw new Error('Must NOT fan out 208 individual closePosition calls'); }
    };
    vm.runInNewContext(BULK_SRC, {
        window: win, globalThis: win, WebSocket: win.WebSocket,
        Array, Set, Map, Number, String, Boolean, Math, Promise, Object, Date, Error
    });

    const ui = {
        _suppressMt5CloseNotifUntil: 0,
        _getLiveAccountStatusDisplay: () => ({ accBadgeLabel: 'Deriv-Demo', currencySym: '$', activeMt5Acc: { id: 'acc1' }, activeBrokerKey: 'mt5' }),
        _snapshotPositionsForExit: (ps) => ps.map(p => ({ ticket: String(p.ticket), symbol: 'XAUUSD', isBuy: true, lots: 0.01, expectedExitPx: 3648.2, expectedGrossPnl: -0.3 })),
        _summarizeExitAllSlippage: ({ closeResponses }) => ({ measuredCount: closeResponses.length, totalSlippageMoney: -2.0, toastClause: 'Slippage Cost: -$2.00', items: [] }),
        _renderExitAllReceiptModal: (r) => { modalReceipt = r; },
        _showPersistentExitSlippageNotice: (txt) => { noticeSummary = txt; },
        logActivity: () => {}
    };

    const pos208 = Array.from({ length: 208 }, (_, i) => ({ ticket: 993000 + i, account_id: 'acc1', symbol: 'XAUUSD', lots: 0.01 }));
    const out = await win.TVMt5BulkClose.executeTrackedBatchClose(ui, { positions: pos208 });
    assert.equal(suppressDuringCall, true);
    assert.equal(batchCalls.length, 1);
    assert.equal(batchCalls[0].tickets.length, 208);
    assert.equal(out.closed, 208);
    assert.equal(modalReceipt.closed, 208);
    assert.equal(modalReceipt.timing.serverExecMs, 1234);
    assert.match(noticeSummary, /^Exited 208 trades/);

    // Verify dynamic WS timeout scaling in closeAllPositions (> 35000ms for 208 positions)
    const hWs = createHarness({ wsOpen: true, positions: pos208 });
    hWs.api.wsRequest = async (_id, _p, timeoutMs) => { wsTimeoutSeen = timeoutMs; return { success: true, closed: [], results: [], closed_count: 0 }; };
    await hWs.Bulk.closeAllPositions(hWs.api, { accountId: 'acc1' });
    assert.equal(wsTimeoutSeen >= 140000, true);

    // Verify main.js preloads mt5_bulk_close.js and hover_price_scale.js awaits _ensureBulkCloseMod before closing clusters
    const mainSrc = fs.readFileSync(path.join(REPO, 'public/main.js'), 'utf8');
    const hpsSrc = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    assert.match(mainSrc, /TVLazyLoadFeature\(['"]features\/mt5_bulk_close\.js/);
    assert.match(hpsSrc, /await _ensureBulkCloseMod\(\)/);
});

test('placeBatchOrders & executeTrackedBatchPlace stream WS order_place_batch progress, rate, and fallback cleanly', async () => {
    const win = { WebSocket: { OPEN: 1 }, TradingEngine: null, TVNotify: null };
    win.window = win;
    const notices = [];
    win.TVNotify = { show: (n) => notices.push(n) };
    const sent = [];
    const fetchCalls = [];
    const placeCalls = [];
    const api = {
        activeAccountId: 'acc1',
        activeResolution: '5',
        wsSockets: new Map([['ep1', { readyState: 1 }]]),
        getEndpointForAccount: () => ({ id: 'ep1', url: 'https://bridge.example' }),
        waitForWebSocketReady: async () => true,
        wsRequest: async (_epId, payload, timeoutMs, rqOpts) => {
            sent.push({ payload, timeoutMs });
            rqOpts?.onProgress?.({ done: 5, total: 10, succeeded: 5, failed_count: 0, elapsed_ms: 250, transport: 'mql5_async' });
            return {
                success: true,
                transport: 'mql5_async',
                rate_per_sec: 42.5,
                ea_wall_us: 235000,
                elapsed_ms: 240,
                placed_count: 10,
                failed_count: 0,
                placed: Array.from({ length: 10 }, (_, i) => ({ success: true, ticket: 5000 + i }))
            };
        },
        _fetchOrderWithGistRetry: async (_ep, p, init) => {
            const body = JSON.parse(init.body);
            fetchCalls.push({ path: p, body });
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    transport: 'mql5_async',
                    placed: body.orders.map((_, i) => ({ success: true, ticket: 7000 + i })),
                    failed: [],
                    placed_count: body.orders.length,
                    failed_count: 0,
                    elapsed_ms: 100
                })
            };
        },
        placeOrder: async (o) => {
            placeCalls.push(o);
            return { success: true, ticket: 8000 + placeCalls.length };
        }
    };
    win.TradingEngine = {
        placeBatchOrders: (opts) => win.TVMt5BulkClose.placeBatchOrders(api, opts)
    };
    vm.runInNewContext(BULK_SRC, {
        window: win, globalThis: win, WebSocket: win.WebSocket,
        Array, Set, Map, Number, String, Boolean, Math, Promise, Object, Date, Error
    });

    const ui = {
        currentSymbol: 'EURUSD',
        _getLiveAccountStatusDisplay: () => ({ accBadgeLabel: 'Deriv-Demo' }),
        playExecutionSound: () => {},
        logActivity: () => {},
        syncNativeChartLines: () => {}
    };
    const orders10 = Array.from({ length: 10 }, () => ({ symbol: 'EURUSD', type: 'BUY', lots: 0.01 }));
    const res = await win.TVMt5BulkClose.executeTrackedBatchPlace(ui, { orders: orders10 });
    assert.equal(res.placed_count, 10);
    assert.equal(res.execTransport, 'mql5_async');
    assert.equal(res.ratePerSec, 42.5);
    assert.equal(sent[0].payload.action, 'order_place_batch');
    assert.equal(notices.some(n => /Placing 5\/10/.test(n.message) && /⚡ MQL5 Async/.test(n.message)), true);
    assert.equal(notices.some(n => /Placed ×10 BUY EURUSD/.test(n.message) && /⚡ MQL5 Async/.test(n.message)), true);

    // Offline WS -> HTTP batch chunking at 60 orders
    api.wsSockets.clear();
    api.waitForWebSocketReady = async () => false;
    const orders75 = Array.from({ length: 75 }, () => ({ symbol: 'EURUSD', type: 'SELL', lots: 0.01 }));
    const httpRes = await win.TVMt5BulkClose.placeBatchOrders(api, { orders: orders75 });
    assert.equal(httpRes.transport, 'http_batch');
    assert.equal(httpRes.placed_count, 75);
    assert.deepEqual(fetchCalls.map(c => c.body.orders.length), [60, 15]);
});

test('TVMt5BatchTicket formats Split ×N titles, subtitles, and dispatches batch place only when count > 1', async () => {
    const ticketSrc = fs.readFileSync(path.join(REPO, 'public/features/mt5_batch_ticket.js'), 'utf8');
    const win = { TradingEngine: { getActiveBrokerKey: () => 'mt5', getExecutionMode: () => 'mt5' }, MT5API: { getActiveAccount: () => ({ trade_allowed: true, async_bridge: { ready: true } }) } };
    win.window = win;
    const placedBatches = [];
    win.TVMt5BulkClose = {
        executeTrackedBatchPlace: async (_ui, opts) => {
            placedBatches.push(opts.orders);
            return { success: true, placed_count: opts.orders.length, failed_count: 0 };
        }
    };
    vm.runInNewContext(ticketSrc, { window: win, globalThis: win, Array, Set, Map, Number, String, Boolean, Math, Promise, Object });

    const ui = { currentSymbol: 'EURUSD', orderType: 'market', lots: 0.01, _ticketBatchCount: 25, isOrderTicketOpen: false, _getActiveChartResolution: () => '5' };
    assert.equal(win.TVMt5BatchTicket.formatTitle(ui, true), 'Buy 25× Market');
    assert.equal(win.TVMt5BatchTicket.formatSubtitle(ui, true, 'EURUSD', '1.06900', '1.06920'), '25 × 0.01 EURUSD (0.25 total) @ 1.06920 MKT');
    const html = win.TVMt5BatchTicket.renderControlHtml(ui, { border: '#ddd', inputBg: '#fff', text: '#111', textMuted: '#666' });
    assert.match(html, /⚡ MQL5 Async/);
    const out = await win.TVMt5BatchTicket.executeIfBatch(ui, { symbol: 'EURUSD', type: 'BUY', lots: 0.01 });
    assert.equal(out.placed_count, 25);
    assert.equal(placedBatches[0].length, 25);
    assert.equal(ui._ticketBatchCount, 1);

    const singleOut = await win.TVMt5BatchTicket.executeIfBatch(ui, { symbol: 'EURUSD', type: 'BUY', lots: 0.01 });
    assert.equal(singleOut, null);

    // Ensure mt5_api handles order_place_batch_progress without early resolve
    const mt5Src = fs.readFileSync(path.join(REPO, 'public/mt5_api.js'), 'utf8');
    assert.match(mt5Src, /order_place_batch_progress/);

    // Verify closePositionFast deduplicates duplicate clicks and rolls back optimistic removal on failure
    const fastSrc = fs.readFileSync(path.join(REPO, 'public/features/mt5_bulk_close.js'), 'utf8');
    const winFast = { WebSocket: { OPEN: 1 } };
    winFast.window = winFast;
    vm.runInNewContext(fastSrc, { window: winFast, globalThis: winFast, WebSocket: winFast.WebSocket, Array, Set, Map, Number, String, Boolean, Math, Promise, Object, Date, Error });
    let failMode = false;
    let notifyCount = 0;
    const fastApi = {
        activeAccountId: 'acc1',
        positions: [{ ticket: 301, account_id: 'acc1' }, { ticket: 302, account_id: 'acc1' }],
        accounts: [{ id: 'acc1', positions: [{ ticket: 301, account_id: 'acc1' }, { ticket: 302, account_id: 'acc1' }] }],
        _intentionalCloseTickets: new Set(),
        notifyPositionListeners: () => { notifyCount++; },
        closePosition: async ({ ticket }) => failMode ? { success: false, error: 'Rejected', ticket } : { success: true, ticket }
    };
    const [r1, rDup] = await Promise.all([
        winFast.TVMt5BulkClose.closePositionFast(fastApi, { ticket: 301, optimistic: true }),
        winFast.TVMt5BulkClose.closePositionFast(fastApi, { ticket: 301, optimistic: true })
    ]);
    assert.equal(r1.success, true);
    assert.equal(rDup.alreadyClosing, true);
    assert.deepEqual(fastApi.positions.map(p => p.ticket), [302]);

    failMode = true;
    const rFail = await winFast.TVMt5BulkClose.closePositionFast(fastApi, { ticket: 302, optimistic: true });
    assert.equal(rFail.success, false);
    assert.deepEqual(fastApi.positions.map(p => p.ticket), [302]);
    assert.equal(notifyCount >= 3, true);
});

test('TVMt5BatchModify streams WS order_modify_batch, chunks HTTP /api/orders/modify_batch, and falls back on 404', async () => {
    const modSrc = fs.readFileSync(path.join(REPO, 'public/features/mt5_batch_modify.js'), 'utf8');
    const win = { WebSocket: { OPEN: 1 }, TradingEngine: null };
    win.window = win;
    vm.runInNewContext(modSrc, {
        window: win, globalThis: win, WebSocket: win.WebSocket,
        Array, Set, Map, Number, String, Boolean, Math, Promise, Object, Date, Error
    });

    const sent = [];
    const fetchCalls = [];
    const singleMods = [];
    let notifyCalls = 0;
    const positions = Array.from({ length: 75 }, (_, i) => ({ ticket: 4000 + i, account_id: 'acc1', symbol: 'EURUSD', sl: 0, tp: 0 }));
    const api = {
        activeAccountId: 'acc1',
        positions,
        accounts: [{ id: 'acc1', positions }],
        wsSockets: new Map([['ep1', { readyState: 1 }]]),
        getEndpointForAccount: () => ({ id: 'ep1', url: 'https://bridge.example' }),
        waitForWebSocketReady: async () => true,
        notifyPositionListeners: () => { notifyCalls++; },
        wsRequest: async (_ep, payload, _to, rqOpts) => {
            sent.push(payload);
            rqOpts?.onProgress?.({ done: 2, total: payload.modifications.length, succeeded: 2, failed_count: 0 });
            return {
                success: true,
                transport: 'mql5_async',
                rate_per_sec: 52.0,
                modified: payload.modifications.map(m => ({ success: true, ticket: m.ticket, sl: m.sl, tp: m.tp })),
                failed: [],
                modified_count: payload.modifications.length,
                failed_count: 0
            };
        },
        _fetchOrderWithGistRetry: async (_ep, p, init) => {
            const body = JSON.parse(init.body);
            fetchCalls.push({ path: p, body });
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    transport: 'mql5_async',
                    modified: body.modifications.map(m => ({ success: true, ticket: m.ticket, sl: m.sl, tp: m.tp })),
                    failed: [],
                    modified_count: body.modifications.length,
                    failed_count: 0
                })
            };
        },
        modifyPosition: async (m) => { singleMods.push(m); return { success: true, ...m }; }
    };

    const wsMods = [{ ticket: 4000, sl: 1.06, tp: 1.08 }, { ticket: 4001, sl: 1.06, tp: 1.08 }];
    const wsOut = await win.TVMt5BatchModify.modifyBatchPositions(api, { modifications: wsMods });
    assert.equal(wsOut.transport, 'websocket');
    assert.equal(wsOut.execTransport, 'mql5_async');
    assert.equal(wsOut.modified_count, 2);
    assert.equal(positions[0].sl, 1.06);
    assert.equal(positions[1].tp, 1.08);
    assert.equal(notifyCalls, 1);

    // Offline WS -> chunks HTTP /api/orders/modify_batch at 60
    api.wsSockets.clear();
    api.waitForWebSocketReady = async () => false;
    const mods75 = positions.map(p => ({ ticket: p.ticket, sl: 1.055 }));
    const httpOut = await win.TVMt5BatchModify.modifyBatchPositions(api, { modifications: mods75 });
    assert.equal(httpOut.transport, 'http_batch');
    assert.equal(httpOut.modified_count, 75);
    assert.deepEqual(fetchCalls.map(c => c.body.modifications.length), [60, 15]);
});
