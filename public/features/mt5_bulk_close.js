/**
 * Scalable bulk close & cancellation client helper extracted from mt5_api.js.
 * Uses WebSocket streaming `order_close_all` (with progress heartbeat keeping timers alive),
 * chunked HTTP `/api/orders/close_all` fallback, and bounded-concurrency legacy fallback.
 */
(function (globalScope) {
    'use strict';

    async function closeAllPositions(api, { accountId = null, symbols = null, tickets = null, includePending = false, onProgress = null } = {}) {
        try {
            if (!api) return { success: false, error: 'MT5API unavailable', closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
            const targetAcc = accountId || api.activeAccountId;
            const ep = api.getEndpointForAccount(targetAcc);
            if (!ep) return { success: false, error: 'Bridge endpoint offline', closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };

            const normSyms = Array.isArray(symbols) && symbols.length > 0
                ? symbols.map(s => String(s || '').split(':').pop().trim().toUpperCase()).filter(Boolean)
                : null;
            const symSet = normSyms ? new Set(normSyms) : null;
            const accObj = (api.accounts || []).find(a => String(a.id) === String(targetAcc));
            const accPosList = (accObj && Array.isArray(accObj.positions))
                ? accObj.positions
                : (Array.isArray(api.positions) ? api.positions.filter(p => !p.account_id || String(p.account_id) === String(targetAcc)) : []);
            const targetTickets = Array.isArray(tickets)
                ? Array.from(new Set(tickets.map(Number).filter(n => Number.isFinite(n) && n > 0)))
                : accPosList
                    .filter(p => !symSet || symSet.has(String(p.symbol || '').split(':').pop().trim().toUpperCase()))
                    .map(p => Number(p.ticket))
                    .filter(n => Number.isFinite(n) && n > 0);

            if (api._intentionalCloseTickets) {
                targetTickets.forEach(t => api._intentionalCloseTickets.add(String(t)));
            }

            const applyClosedBatchPatch = (closedIds) => {
                if (!closedIds || closedIds.size === 0) return;
                const filterOut = (list) => Array.isArray(list)
                    ? list.filter(p => !(closedIds.has(String(p.ticket)) && (!targetAcc || !p.account_id || String(p.account_id) === String(targetAcc))))
                    : list;
                const beforeLen = Array.isArray(api.positions) ? api.positions.length : 0;
                api.positions = filterOut(api.positions);
                (api.accounts || []).forEach(a => {
                    if (Array.isArray(a.positions)) a.positions = filterOut(a.positions);
                });
                if (Array.isArray(api.positions) && api.positions.length !== beforeLen) {
                    api.notifyPositionListeners(api.positions);
                }
            };

            const finalizeSuccess = (resObj, transport) => {
                const closedArr = Array.isArray(resObj.closed) ? resObj.closed : (Array.isArray(resObj.results) ? resObj.results.filter(r => r && r.success !== false) : []);
                const closedIds = new Set(closedArr.map(r => String(r.ticket)));
                if (api._intentionalCloseTickets) {
                    closedIds.forEach(id => api._intentionalCloseTickets.add(id));
                }
                applyClosedBatchPatch(closedIds);
                const executedAtMs = Date.now();
                const srvExec = resObj && (resObj.worker_exec_ms != null ? Number(resObj.worker_exec_ms) : (resObj.elapsed_ms != null ? Number(resObj.elapsed_ms) : null));
                return {
                    ...resObj,
                    transport,
                    calledAtMs: startedAt,
                    executedAtMs,
                    latencyMs: executedAtMs - startedAt,
                    serverExecMs: Number.isFinite(srvExec) ? srvExec : null
                };
            };

            const startedAt = Date.now();
            const sock = api.wsSockets && api.wsSockets.get(ep.id);
            let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
            if (!wsReady && typeof api.waitForWebSocketReady === 'function') {
                wsReady = await api.waitForWebSocketReady(ep.id, 1800);
            }

            let legacyFallbackNeeded = false;
            if (wsReady) {
                try {
                    const wsTimeoutMs = Math.max(45000, Math.min(240000, Math.max(1, targetTickets.length) * 700));
                    const wsRes = await api.wsRequest(ep.id, {
                        action: 'order_close_all',
                        account_id: targetAcc,
                        symbols: normSyms,
                        tickets: Array.isArray(tickets) ? targetTickets : (targetTickets.length > 0 ? targetTickets : null),
                        include_pending: Boolean(includePending)
                    }, wsTimeoutMs, { onProgress });
                    if (wsRes && (wsRes.closed_count !== undefined || Array.isArray(wsRes.results) || wsRes.success !== undefined)) {
                        if (wsRes.success === false && /unknown action/i.test(String(wsRes.error || ''))) {
                            legacyFallbackNeeded = true;
                        } else {
                            return { ...finalizeSuccess(wsRes, 'websocket'), latencyMs: Date.now() - startedAt };
                        }
                    }
                } catch (wsErr) {
                    if (/unknown action/i.test(String(wsErr && wsErr.message || ''))) legacyFallbackNeeded = true;
                }
            }

            // Chunked HTTP /api/orders/close_all (avoids Cloudflare 100s timeout and 180/min rate limits)
            if (!legacyFallbackNeeded && ep.url) {
                const CHUNK = 60;
                const chunks = [];
                for (let i = 0; i < targetTickets.length; i += CHUNK) chunks.push(targetTickets.slice(i, i + CHUNK));
                if (chunks.length === 0) chunks.push([]);
                const allClosed = [];
                const allFailed = [];
                const allCancelled = [];
                let balAfter = null;
                let workerExecMs = 0;
                let srvStartedAt = null;
                let srvCompletedAt = null;
                let done = 0;
                for (let idx = 0; idx < chunks.length; idx++) {
                    const cTkts = chunks[idx];
                    const isLast = idx === chunks.length - 1;
                    const res = await api._fetchOrderWithGistRetry(ep, '/api/orders/close_all', {
                        method: 'POST',
                        body: JSON.stringify({
                            account_id: targetAcc,
                            symbols: normSyms,
                            tickets: cTkts.length > 0 ? cTkts : (Array.isArray(tickets) ? [] : null),
                            include_pending: Boolean(includePending && isLast)
                        })
                    });
                    if (res.status === 404 || res.status === 405) {
                        legacyFallbackNeeded = true;
                        break;
                    }
                    const data = await res.json().catch(() => null);
                    if (!res.ok || !data) {
                        const errMsg = (data && (data.detail || data.error)) || `HTTP ${res.status}`;
                        cTkts.forEach(tk => allFailed.push({ success: false, ticket: tk, error: errMsg }));
                    } else {
                        (data.closed || []).forEach(c => allClosed.push(c));
                        (data.failed || []).forEach(f => allFailed.push(f));
                        (data.cancelled || []).forEach(o => allCancelled.push(o));
                        if (data.balance_after != null) balAfter = data.balance_after;
                        const wMs = data.worker_exec_ms != null ? data.worker_exec_ms : data.elapsed_ms;
                        if (wMs != null && Number.isFinite(Number(wMs))) workerExecMs += Number(wMs);
                        if (data.started_at_ms != null && srvStartedAt == null) srvStartedAt = Number(data.started_at_ms);
                        if (data.completed_at_ms != null) srvCompletedAt = Number(data.completed_at_ms);
                    }
                    done += cTkts.length;
                    if (typeof onProgress === 'function') {
                        try { onProgress({ done, total: targetTickets.length, closed_count: allClosed.length, failed_count: allFailed.length }); } catch (_) {}
                    }
                }
                if (!legacyFallbackNeeded) {
                    const out = {
                        success: allFailed.length === 0,
                        closed: allClosed,
                        failed: allFailed,
                        cancelled: allCancelled,
                        results: [...allClosed, ...allFailed],
                        closed_count: allClosed.length,
                        failed_count: allFailed.length,
                        cancelled_count: allCancelled.filter(c => c && c.success !== false).length,
                        balance_after: balAfter,
                        elapsed_ms: workerExecMs || (Date.now() - startedAt),
                        worker_exec_ms: workerExecMs || null,
                        started_at_ms: srvStartedAt,
                        completed_at_ms: srvCompletedAt
                    };
                    return finalizeSuccess(out, 'http_batch');
                }
            }

            // Legacy fallback: bounded concurrency pool (max 6 in-flight instead of 290 simultaneous)
            const closed = [];
            const failed = [];
            const poolSize = Math.min(6, Math.max(1, targetTickets.length));
            let cursor = 0;
            const runWorker = async () => {
                while (cursor < targetTickets.length) {
                    const tk = targetTickets[cursor++];
                    const r = await api.closePosition({ ticket: tk, accountId: targetAcc });
                    if (r && r.success !== false) closed.push(r);
                    else failed.push({ ...(r || {}), success: false, ticket: tk });
                    if (typeof onProgress === 'function') {
                        try { onProgress({ done: closed.length + failed.length, total: targetTickets.length, closed_count: closed.length, failed_count: failed.length }); } catch (_) {}
                    }
                }
            };
            await Promise.all(Array.from({ length: poolSize }, runWorker));
            const cancelled = [];
            if (includePending) {
                const ordList = (accObj && Array.isArray(accObj.orders) ? accObj.orders : (api.orders || []))
                    .filter(o => !symSet || symSet.has(String(o.symbol || '').split(':').pop().trim().toUpperCase()));
                for (const o of ordList) {
                    const cr = await api.cancelPendingOrder({ ticket: o.ticket || o.id, accountId: targetAcc });
                    cancelled.push(cr);
                }
            }
            const executedAtMs = Date.now();
            return {
                success: failed.length === 0,
                closed,
                failed,
                cancelled,
                results: [...closed, ...failed],
                closed_count: closed.length,
                failed_count: failed.length,
                cancelled_count: cancelled.filter(c => c && c.success !== false).length,
                transport: 'legacy_pool',
                calledAtMs: startedAt,
                executedAtMs,
                latencyMs: executedAtMs - startedAt
            };
        } catch (e) {
            return { success: false, error: e.message, closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
        }
    }

    async function executeTrackedBatchClose(ui, { positions = [], orders = [], accLabel = '' } = {}) {
        const posList = Array.isArray(positions) ? positions.filter(Boolean) : [];
        const ordList = Array.isArray(orders) ? orders.filter(Boolean) : [];
        if (!posList.length && !ordList.length) return { success: true, closed: 0, cancelled: 0, failed: 0 };
        const te = globalScope.TradingEngine;
        if (!te) return { success: false, closed: 0, cancelled: 0, failed: posList.length + ordList.length };

        if (ui && typeof ui._ensureExitAllSlippageFeature === 'function') {
            try { await ui._ensureExitAllSlippageFeature(); } catch (_) {}
        }
        const isBulk = posList.length >= 2;
        const accDisp = (ui && typeof ui._getLiveAccountStatusDisplay === 'function') ? ui._getLiveAccountStatusDisplay() : {};
        const badge = accLabel || accDisp.accBadgeLabel || 'Account';
        const curSym = accDisp.currencySym || '$';
        const preSnapshots = (posList.length && ui && typeof ui._snapshotPositionsForExit === 'function') ? ui._snapshotPositionsForExit(posList) : [];
        const calledAtMs = Date.now();
        if (ui) ui._suppressMt5CloseNotifUntil = Date.now() + 300000;
        const notifyBar = (type, icon, msg, execKind = 'none', durationMs = 0) => {
            if (globalScope.TVNotify && typeof globalScope.TVNotify.show === 'function') {
                globalScope.TVNotify.show({ id: 'tv-exit-all-slippage-bar', type, icon, execKind, durationMs, message: msg });
            }
        };
        if (isBulk) notifyBar('info', '⏳', `Closing ${posList.length} positions${ordList.length ? ` + ${ordList.length} ord` : ''}…`);

        let closedOk = 0;
        let failedCnt = 0;
        let cancelledOk = 0;
        let serverExecMs = 0;
        const byTkt = new Map();
        const groups = new Map();
        posList.forEach((p) => {
            const aid = String(p.account_id || p.accountId || (accDisp.activeMt5Acc && accDisp.activeMt5Acc.id) || 'default');
            if (!groups.has(aid)) groups.set(aid, []);
            groups.get(aid).push(p);
        });
        try {
            let doneSoFar = 0;
            for (const [aid, grpPos] of groups.entries()) {
                const tkts = grpPos.map(p => Number(p.ticket)).filter(t => Number.isFinite(t) && t > 0);
                if (typeof te.closeAllPositions === 'function' && accDisp.activeBrokerKey !== 'paper') {
                    const baseDone = doneSoFar;
                    const res = await te.closeAllPositions({
                        accountId: aid === 'default' ? null : aid,
                        tickets: tkts,
                        includePending: false,
                        onProgress: isBulk ? (prog) => {
                            if (prog && prog.total > 0) {
                                notifyBar('info', '⏳', `Closing ${Math.min(baseDone + (prog.done || 0), posList.length)}/${posList.length} on ${badge}…`);
                            }
                        } : null
                    });
                    if (res && res.serverExecMs != null && Number.isFinite(Number(res.serverExecMs))) serverExecMs += Number(res.serverExecMs);
                    ((res && res.results) || []).forEach((r) => {
                        if (r && r.ticket != null) byTkt.set(String(r.ticket), r);
                    });
                } else if (typeof te.closePosition === 'function') {
                    const settled = await Promise.allSettled(grpPos.map(p => te.closePosition({ ticket: p.ticket, lots: p.lots, accountId: p.account_id || (aid === 'default' ? undefined : aid) })));
                    settled.forEach((s, idx) => {
                        const t = grpPos[idx] && grpPos[idx].ticket;
                        const val = (s.status === 'fulfilled' && s.value) ? s.value : { success: false, ticket: t };
                        if (t != null) byTkt.set(String(t), val);
                    });
                }
                doneSoFar += grpPos.length;
            }
            for (const o of ordList) {
                const r = typeof te.cancelOrder === 'function'
                    ? await te.cancelOrder({ ticket: o.ticket || o.id, accountId: o.account_id || o.accountId }).catch(() => null)
                    : (globalScope.PaperTrading && typeof globalScope.PaperTrading.cancelOrder === 'function' ? globalScope.PaperTrading.cancelOrder(o.ticket || o.id) : null);
                if (!r || r.success !== false) cancelledOk++;
            }
            const executedAtMs = Date.now();
            const diffMs = Math.max(0, executedAtMs - calledAtMs);
            const diffLabel = diffMs < 1000 ? `${diffMs}ms` : `${(diffMs / 1000).toFixed(2)}s`;
            const closeResponses = posList.map((p) => {
                const r = byTkt.get(String(p.ticket)) || { success: false, ticket: p.ticket };
                if (r && r.success !== false) closedOk++;
                else failedCnt++;
                return r;
            });
            if (isBulk && ui && typeof ui._summarizeExitAllSlippage === 'function') {
                const slip = ui._summarizeExitAllSlippage({ preSnapshots, closeResponses, currencySym: curSym });
                if (slip) {
                    const receipt = {
                        closed: closedOk,
                        failed: failedCnt,
                        cancelled: cancelledOk,
                        accBadgeLabel: badge,
                        currencySym: curSym,
                        slippage: slip,
                        timing: { calledAtMs, executedAtMs, diffMs, serverExecMs: serverExecMs || null }
                    };
                    ui._exitAllReceipt = receipt;
                    ui._lastExitAllReceipt = receipt;
                    ui._lastExitAllReceiptAt = Date.now();
                    if (typeof ui._renderExitAllReceiptModal === 'function') ui._renderExitAllReceiptModal(receipt);
                    if (typeof ui._showPersistentExitSlippageNotice === 'function') {
                        ui._showPersistentExitSlippageNotice(`Exited ${closedOk} trade${closedOk === 1 ? '' : 's'} (${diffLabel}) · ${slip.toastClause}`, slip, receipt);
                    }
                    if (typeof ui.logActivity === 'function') {
                        ui.logActivity('Batch Closed', `×${closedOk} (${diffLabel}) · ${slip.toastClause}`, badge);
                    }
                }
            }
            if (failedCnt > 0 && closedOk === 0 && globalScope.TVNotify && typeof globalScope.TVNotify.dismiss === 'function') {
                globalScope.TVNotify.dismiss('tv-exit-all-slippage-bar');
            }
            return { success: failedCnt === 0, closed: closedOk, cancelled: cancelledOk, failed: failedCnt, results: closeResponses, timing: { calledAtMs, executedAtMs, diffMs, serverExecMs: serverExecMs || null } };
        } finally {
            if (ui) ui._suppressMt5CloseNotifUntil = Date.now() + 4000;
        }
    }

    globalScope.TVMt5BulkClose = { closeAllPositions, executeTrackedBatchClose };
})(typeof window !== 'undefined' ? window : globalThis);
