/**
 * Validate-First MT5 Order Reconciliation & Auto-Heal (`window.TVMt5OrderReconcile`)
 * -----------------------------------------------------------------------------------
 * Pure helper (zero DOM / localStorage writes; runs cleanly under `node --test`).
 * Prevents false "Order expired in queue before dispatch (never sent to broker — safe
 * to retry)" or timeout rejection toasts when the trade actually filled on MT5:
 *   1. Snapshots existing position/order tickets BEFORE `placeOrder` dispatches.
 *   2. On any timeout / queue-expiry / transport error, validates against LIVE MT5
 *      positions (and pending orders for limit/stop) BEFORE returning a failure.
 *   3. If a matching new fill is found, calls `TVConnectionHealth.recordOrderOk(...)`
 *      and returns `{ success: true, reconciled: true, ... }` (zero scary error UI).
 *   4. Only reports "safe to retry" if a LIVE broker read succeeded with no new fill;
 *      otherwise warns the user to check Positions before retrying.
 */
(function (root) {
    'use strict';

    const UNCERTAIN_ERR_RE = /expired in queue|expired_before_dispatch|timed out|timeout|network error|failed to fetch|remoteprotocol|socket closed|disconnected before|connection lost/i;

    function normSym(s) {
        return String(s || '').trim().split(':').pop().toUpperCase();
    }

    function normSide(raw) {
        const u = String(raw || '').trim().toUpperCase();
        if (u === '0' || u.startsWith('BUY')) return 'BUY';
        if (u === '1' || u.startsWith('SELL')) return 'SELL';
        return u;
    }

    function isPendingOrderType(effectiveType) {
        const u = String(effectiveType || '').trim().toUpperCase();
        return u.includes('LIMIT') || u.includes('STOP');
    }

    function getAccountRows(api, field, accountId) {
        if (!api) return [];
        const tid = String(accountId || '').trim();
        const acc = tid && Array.isArray(api.accounts)
            ? api.accounts.find((a) => a && String(a.id) === tid)
            : null;
        if (acc && Array.isArray(acc[field])) return acc[field];
        if (!tid || String(api.activeAccountId || '') === tid) {
            return Array.isArray(api[field]) ? api[field] : [];
        }
        return [];
    }

    function snapshotTickets(api, accountId) {
        const posTickets = new Set();
        const ordTickets = new Set();
        for (const p of getAccountRows(api, 'positions', accountId)) {
            if (p && p.ticket !== undefined && p.ticket !== null) posTickets.add(String(p.ticket));
        }
        for (const o of getAccountRows(api, 'orders', accountId)) {
            if (o && o.ticket !== undefined && o.ticket !== null) ordTickets.add(String(o.ticket));
        }
        return { posTickets, ordTickets, atMs: Date.now() };
    }

    function shouldValidateOrderFailure(res, errMsg = '') {
        if (!res && !errMsg) return false;
        if (res && res.success) return false;
        if (res && (res.blocked || res.code === 'HYBRID_DIRECTION_LOCK' || res.code === 'HYBRID_REVERSE_BLOCKED')) return false;
        if (res && (res.expired_before_dispatch || res.uncertainTimeout)) return true;
        const txt = String((res && res.error) || errMsg || '');
        return UNCERTAIN_ERR_RE.test(txt);
    }

    function findMatchingNewFill(list, seenTickets, want = {}) {
        const rows = Array.isArray(list) ? list : [];
        const wantSym = normSym(want.symbol);
        const wantSide = normSide(want.side || want.type);
        const wantLots = Number(want.lots || 0);
        const wantAcc = String(want.accountId || '').trim();
        const seen = seenTickets instanceof Set ? seenTickets : new Set();

        let best = null;
        let bestScore = -1;
        for (const r of rows) {
            if (!r || r.ticket === undefined || r.ticket === null) continue;
            const tk = String(r.ticket);
            if (seen.has(tk)) continue;
            if (wantAcc && r.account_id !== undefined && r.account_id !== null && String(r.account_id) !== wantAcc) continue;
            if (wantSym && normSym(r.symbol) !== wantSym) continue;
            if (wantSide && normSide(r.type) !== wantSide) continue;
            const rLots = Number(r.lots !== undefined ? r.lots : (r.volume || 0));
            if (wantLots > 0 && rLots > 0 && Math.abs(rLots - wantLots) > 0.0001) continue;
            const score = Number(r.open_time || r.time || 0) || Number(r.ticket) || 0;
            if (score >= bestScore) { bestScore = score; best = r; }
        }
        return best;
    }

    async function readLiveList(api, ep, accountId, isPending) {
        if (!api || !ep) return { ok: false, list: [] };
        const action = isPending ? 'get_orders' : 'get_positions';
        const key = isPending ? 'orders' : 'positions';
        const path = isPending ? '/api/orders' : '/api/positions';
        if (typeof api.wsRequest === 'function') {
            try {
                const wsRes = await api.wsRequest(ep.id, { action, account_id: String(accountId) }, 3500);
                if (wsRes && wsRes.success && Array.isArray(wsRes[key])) {
                    return { ok: true, list: wsRes[key] };
                }
            } catch (_) {}
        }
        if (ep.url && typeof root.fetch === 'function') {
            try {
                const headers = typeof api.getReqHeaders === 'function' ? api.getReqHeaders(ep) : {};
                const resp = await root.fetch(`${ep.url}${path}?account_id=${encodeURIComponent(accountId)}`, { headers });
                if (resp && resp.ok) {
                    const data = await resp.json();
                    if (data && Array.isArray(data[key])) return { ok: true, list: data[key] };
                }
            } catch (_) {}
        }
        return { ok: false, list: [] };
    }

    function sleep(ms) {
        return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
    }

    async function reconcilePlaceResult({ api, ep, accountId, symbol, side, effectiveType, lots, preSnapshot, rawRes, delayMs = 350, maxChecks = 3 }) {
        if (!shouldValidateOrderFailure(rawRes)) return rawRes;
        const isPending = isPendingOrderType(effectiveType);
        const snap = preSnapshot || { posTickets: new Set(), ordTickets: new Set() };
        const seen = isPending ? snap.ordTickets : snap.posTickets;
        let verifiedLive = false;

        const attempts = Math.max(1, Number(maxChecks || 3));
        for (let i = 0; i < attempts; i++) {
            if (i > 0) await sleep(delayMs);
            const live = await readLiveList(api, ep, accountId, isPending);
            if (!live.ok) continue;
            verifiedLive = true;
            const found = findMatchingNewFill(live.list, seen, { symbol, side, lots, accountId });
            if (found) {
                try {
                    if (isPending && typeof api.fetchOrders === 'function') api.fetchOrders(accountId, { force: true }).catch?.(() => {});
                    if (typeof api.fetchPositions === 'function') api.fetchPositions(accountId, { force: true }).catch?.(() => {});
                    root.TVConnectionHealth?.recordOrderOk?.('mt5', accountId);
                } catch (_) {}
                return {
                    success: true,
                    reconciled: true,
                    pending: isPending,
                    ticket: found.ticket,
                    symbol: found.symbol || symbol,
                    type: normSide(found.type || side),
                    order_type: effectiveType,
                    lots: Number(found.lots !== undefined ? found.lots : (found.volume || lots)),
                    price: Number(found.open_price ?? found.price_open ?? found.price ?? 0),
                    sl: Number(found.sl || 0),
                    tp: Number(found.tp || 0),
                    account_id: accountId,
                };
            }
        }

        if (verifiedLive) {
            return {
                ...(rawRes && typeof rawRes === 'object' ? rawRes : {}),
                success: false,
                expired_before_dispatch: Boolean(rawRes && rawRes.expired_before_dispatch),
                verifiedNotFilled: true,
                uncertainTimeout: false,
                error: isPending
                    ? 'Pending order not found on MT5 (verified live) — safe to retry.'
                    : 'Order did not fill on MT5 (verified against live Positions) — safe to retry.',
            };
        }
        return {
            ...(rawRes && typeof rawRes === 'object' ? rawRes : {}),
            success: false,
            expired_before_dispatch: false,
            verifiedNotFilled: false,
            uncertainTimeout: true,
            error: 'Order status unverified (live Positions unreachable) — check MT5 Positions before retrying.',
        };
    }

    async function finalizePlace(api, ep, accountId, symbol, effectiveType, lots, preSnapshot, outRes) {
        if (outRes && outRes.success) {
            try { root.TVConnectionHealth?.recordOrderOk?.('mt5', accountId); } catch (_) {}
            return outRes;
        }
        if (shouldValidateOrderFailure(outRes)) {
            return reconcilePlaceResult({ api, ep, accountId, symbol, side: effectiveType, effectiveType, lots: Number(lots), preSnapshot, rawRes: outRes });
        }
        return outRes;
    }

    const api = {
        UNCERTAIN_ERR_RE,
        normSym,
        normSide,
        isPendingOrderType,
        snapshotTickets,
        shouldValidateOrderFailure,
        findMatchingNewFill,
        readLiveList,
        reconcilePlaceResult,
        finalizePlace,
    };
    if (root) root.TVMt5OrderReconcile = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
