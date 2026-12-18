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
