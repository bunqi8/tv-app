import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Reconcile = require('../public/features/mt5_order_reconcile.js');

test('shouldValidateOrderFailure targets uncertain/expiry errors and ignores clean broker rejects', () => {
    assert.equal(Reconcile.shouldValidateOrderFailure({ success: false, expired_before_dispatch: true, error: 'Order expired in queue before dispatch (never sent to broker — safe to retry)' }), true);
    assert.equal(Reconcile.shouldValidateOrderFailure({ success: false, uncertainTimeout: true, error: 'Order timed out' }), true);
    assert.equal(Reconcile.shouldValidateOrderFailure({ success: false, error: 'Failed to fetch' }), true);
    assert.equal(Reconcile.shouldValidateOrderFailure({ success: false, error: 'Insufficient margin' }), false);
    assert.equal(Reconcile.shouldValidateOrderFailure({ success: false, blocked: true, code: 'HYBRID_DIRECTION_LOCK', error: 'timeout word ignored' }), false);
    assert.equal(Reconcile.shouldValidateOrderFailure({ success: true }), false);
});

test('reconcilePlaceResult auto-heals false expired_before_dispatch when position actually filled on MT5', async () => {
    let cleared = null;
    globalThis.TVConnectionHealth = {
        recordOrderOk: (b, id) => { cleared = { b, id }; },
    };
    try {
        let calls = 0;
        const api = {
            activeAccountId: 'acc1',
            positions: [{ ticket: 1001, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3560 }],
            orders: [],
            accounts: [{ id: 'acc1', positions: [{ ticket: 1001, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3560 }], orders: [] }],
            wsRequest: async () => {
                calls++;
                if (calls === 1) return { success: true, positions: [{ ticket: 1001, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3560 }] };
                return {
                    success: true,
                    positions: [
                        { ticket: 1001, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3560 },
                        { ticket: 6547, symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3574.15, sl: 0, tp: 0, open_time: 1798038275 },
                    ],
                };
            },
            fetchPositions: async () => [],
        };
        const pre = Reconcile.snapshotTickets(api, 'acc1');
        const res = await Reconcile.reconcilePlaceResult({
            api, ep: { id: 'ep1', url: '' }, accountId: 'acc1',
            symbol: 'THE 5%ERS:XAUUSD', side: 'SELL', effectiveType: 'SELL', lots: 0.01,
            preSnapshot: pre,
            rawRes: { success: false, expired_before_dispatch: true, error: 'Order expired in queue before dispatch (never sent to broker — safe to retry)' },
            delayMs: 1, maxChecks: 3,
        });
        assert.equal(res.success, true);
        assert.equal(res.reconciled, true);
        assert.equal(res.ticket, 6547);
        assert.equal(res.price, 3574.15);
        assert.deepEqual(cleared, { b: 'mt5', id: 'acc1' });
    } finally {
        delete globalThis.TVConnectionHealth;
    }
});

test('reconcilePlaceResult distinguishes verified-not-filled vs unreachable live Positions', async () => {
    const apiLiveEmpty = {
        activeAccountId: 'acc1', positions: [], orders: [], accounts: [],
        wsRequest: async () => ({ success: true, positions: [] }),
    };
    const r1 = await Reconcile.reconcilePlaceResult({
        api: apiLiveEmpty, ep: { id: 'ep1', url: '' }, accountId: 'acc1',
        symbol: 'XAUUSD', side: 'SELL', effectiveType: 'SELL', lots: 0.01,
        preSnapshot: Reconcile.snapshotTickets(apiLiveEmpty, 'acc1'),
        rawRes: { success: false, expired_before_dispatch: true, error: 'Order expired' },
        delayMs: 1, maxChecks: 2,
    });
    assert.equal(r1.success, false);
    assert.equal(r1.verifiedNotFilled, true);
    assert.match(r1.error, /verified against live Positions.*safe to retry/i);

    const apiDown = {
        activeAccountId: 'acc1', positions: [], orders: [], accounts: [],
        wsRequest: async () => { throw new Error('ws down'); },
    };
    const r2 = await Reconcile.reconcilePlaceResult({
        api: apiDown, ep: { id: 'ep1', url: '' }, accountId: 'acc1',
        symbol: 'XAUUSD', side: 'SELL', effectiveType: 'SELL', lots: 0.01,
        preSnapshot: Reconcile.snapshotTickets(apiDown, 'acc1'),
        rawRes: { success: false, expired_before_dispatch: true, error: 'Order expired' },
        delayMs: 1, maxChecks: 2,
    });
    assert.equal(r2.success, false);
    assert.equal(r2.verifiedNotFilled, false);
    assert.equal(r2.uncertainTimeout, true);
    assert.doesNotMatch(r2.error, /safe to retry/i);
    assert.match(r2.error, /unverified.*check MT5 Positions/i);
});

test('reconcilePlaceResult handles pending orders separately from market positions', async () => {
    const api = {
        activeAccountId: 'acc1', positions: [], orders: [], accounts: [],
        wsRequest: async (_ep, req) => {
            assert.equal(req.action, 'get_orders');
            return { success: true, orders: [{ ticket: 9001, symbol: 'XAUUSD', type: 'BUY_LIMIT', lots: 0.02, price: 3550 }] };
        },
        fetchOrders: async () => [],
        fetchPositions: async () => [],
    };
    const r = await Reconcile.reconcilePlaceResult({
        api, ep: { id: 'ep1', url: '' }, accountId: 'acc1',
        symbol: 'XAUUSD', side: 'BUY_LIMIT', effectiveType: 'BUY_LIMIT', lots: 0.02,
        preSnapshot: Reconcile.snapshotTickets(api, 'acc1'),
        rawRes: { success: false, expired_before_dispatch: true, error: 'expired' },
        delayMs: 1, maxChecks: 2,
    });
    assert.equal(r.success, true);
    assert.equal(r.reconciled, true);
    assert.equal(r.pending, true);
    assert.equal(r.ticket, 9001);
});
