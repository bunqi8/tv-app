/**
 * Scalable bulk close & cancellation client helper extracted from mt5_api.js.
 * Uses WebSocket streaming `order_close_all` (with progress heartbeat keeping timers alive),
 * chunked HTTP `/api/orders/close_all` fallback, and bounded-concurrency legacy fallback.
 */
(function (globalScope) {
    'use strict';

    function formatExecTag(transport) {
        const t = String(transport || '').trim().toLowerCase();
        if (t === 'mql5_async') return '⚡ MQL5 Async';
        if (t === 'mt5_sync') return 'MT5 Sync';
        if (t === 'websocket') return 'WS';
        if (t === 'http_batch') return 'HTTP Batch';
        if (t === 'legacy_pool') return 'Pool';
        return t ? t.toUpperCase() : '';
    }

    function _formatProgressSuffix(prog) {
        if (!prog || typeof prog !== 'object') return '';
        const parts = [];
        const tag = formatExecTag(prog.transport || prog.execTransport);
        if (tag && tag !== 'WS') parts.push(tag);
        const em = Number(prog.elapsed_ms);
        const done = Number(prog.done || 0);
        if (Number.isFinite(em) && em > 0) {
            parts.push(em < 1000 ? `${Math.round(em)}ms` : `${(em / 1000).toFixed(1)}s`);
            if (done > 0) {
                const rate = done / (em / 1000);
                if (Number.isFinite(rate) && rate > 0) parts.push(`${rate >= 10 ? Math.round(rate) : rate.toFixed(1)}/s`);
            }
        }
        return parts.length ? ` (${parts.join(' · ')})` : '';
    }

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
                const rawExecT = resObj && resObj.transport ? String(resObj.transport) : '';
                const execTransport = rawExecT || transport;
                const rateVal = resObj && resObj.rate_per_sec != null ? Number(resObj.rate_per_sec) : null;
                const eaUsVal = resObj && resObj.ea_wall_us != null ? Number(resObj.ea_wall_us) : null;
                return {
                    ...resObj,
                    transport,
                    execTransport,
                    ratePerSec: Number.isFinite(rateVal) ? rateVal : null,
                    eaWallUs: Number.isFinite(eaUsVal) ? eaUsVal : null,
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
        let execTransport = '';
        let wireTransport = '';
        let ratePerSec = null;
        let eaWallUs = null;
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
                                notifyBar('info', '⏳', `Closing ${Math.min(baseDone + (prog.done || 0), posList.length)}/${posList.length} on ${badge}${_formatProgressSuffix(prog)}…`);
                            }
                        } : null
                    });
                    if (res && res.serverExecMs != null && Number.isFinite(Number(res.serverExecMs))) serverExecMs += Number(res.serverExecMs);
                    if (res && res.execTransport) execTransport = String(res.execTransport);
                    if (res && res.transport) wireTransport = String(res.transport);
                    if (res && res.ratePerSec != null && Number.isFinite(Number(res.ratePerSec))) ratePerSec = Number(res.ratePerSec);
                    if (res && res.eaWallUs != null && Number.isFinite(Number(res.eaWallUs))) eaWallUs = Number(res.eaWallUs);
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
                    const timingMeta = {
                        calledAtMs,
                        executedAtMs,
                        diffMs,
                        serverExecMs: serverExecMs || null,
                        execTransport: execTransport || undefined,
                        wireTransport: wireTransport || undefined,
                        ratePerSec: ratePerSec || undefined,
                        eaWallUs: eaWallUs || undefined
                    };
                    const receipt = {
                        closed: closedOk,
                        failed: failedCnt,
                        cancelled: cancelledOk,
                        accBadgeLabel: badge,
                        currencySym: curSym,
                        slippage: slip,
                        timing: timingMeta
                    };
                    ui._exitAllReceipt = receipt;
                    ui._lastExitAllReceipt = receipt;
                    ui._lastExitAllReceiptAt = Date.now();
                    if (typeof ui._renderExitAllReceiptModal === 'function') ui._renderExitAllReceiptModal(receipt);
                    const execBadge = formatExecTag(execTransport);
                    const rateBadge = ratePerSec ? ` · ${ratePerSec >= 10 ? Math.round(ratePerSec) : ratePerSec.toFixed(1)}/s` : '';
                    const transportClause = (execBadge && execTransport === 'mql5_async') ? ` · ${execBadge}${rateBadge}` : '';
                    if (typeof ui._showPersistentExitSlippageNotice === 'function') {
                        ui._showPersistentExitSlippageNotice(`Exited ${closedOk} trade${closedOk === 1 ? '' : 's'} (${diffLabel}${rateBadge}) · ${slip.toastClause}${execTransport === 'mql5_async' ? ' · ⚡ MQL5 Async' : ''}`, slip, receipt);
                    }
                    if (typeof ui.logActivity === 'function') {
                        ui.logActivity('Batch Closed', `×${closedOk} (${diffLabel}${transportClause}) · ${slip.toastClause}`, badge);
                    }
                }
            }
            if (failedCnt > 0 && closedOk === 0 && globalScope.TVNotify && typeof globalScope.TVNotify.dismiss === 'function') {
                globalScope.TVNotify.dismiss('tv-exit-all-slippage-bar');
            }
            return { success: failedCnt === 0, closed: closedOk, cancelled: cancelledOk, failed: failedCnt, results: closeResponses, execTransport: execTransport || null, wireTransport: wireTransport || null, ratePerSec, timing: { calledAtMs, executedAtMs, diffMs, serverExecMs: serverExecMs || null, execTransport: execTransport || undefined, ratePerSec: ratePerSec || undefined } };
        } finally {
            if (ui) ui._suppressMt5CloseNotifUntil = Date.now() + 4000;
        }
    }

    async function placeBatchOrders(api, { accountId = null, orders = [], maxInflight = null, onProgress = null } = {}) {
        try {
            if (!api) return { success: false, error: 'MT5API unavailable', placed: [], failed: [], results: [], placed_count: 0, failed_count: 0 };
            const targetAcc = accountId || api.activeAccountId;
            const ep = api.getEndpointForAccount(targetAcc);
            if (!ep) return { success: false, error: 'Bridge endpoint offline', placed: [], failed: [], results: [], placed_count: 0, failed_count: 0 };
            const normOrders = (Array.isArray(orders) ? orders : []).filter(Boolean).map((o) => ({
                symbol: String(o.symbol || 'EURUSD').split(':').pop().trim(),
                type: String(o.type || o.side || 'BUY').toUpperCase(),
                lots: Number(o.lots || 0.01),
                sl: Number(o.sl || 0),
                tp: Number(o.tp || 0),
                comment: String(o.comment || 'TV Batch'),
                entry_timeframe: o.entry_timeframe || o.entryTimeframe || api.activeResolution || null,
                hide_sl: Boolean(o.hide_sl ?? o.hideSl),
                hide_tp: Boolean(o.hide_tp ?? o.hideTp)
            }));
            if (normOrders.length === 0) {
                return { success: true, placed: [], failed: [], results: [], placed_count: 0, failed_count: 0, transport: 'none' };
            }

            const startedAt = Date.now();
            const refreshAfter = () => {
                try { api.fetchPositions?.(targetAcc)?.catch?.(() => {}); } catch (_) {}
            };
            if (api && typeof api === 'object') {
                api._suppressOpenNotifUntil = Date.now() + 60000;
            }
            const finishPlace = (resObj, transport) => {
                const placedArr = Array.isArray(resObj.placed) ? resObj.placed : [];
                const failedArr = Array.isArray(resObj.failed) ? resObj.failed : [];
                if (api && api._intentionalOpenTickets) {
                    placedArr.forEach((it) => {
                        if (it && it.ticket != null) api._intentionalOpenTickets.add(String(it.ticket));
                    });
                }
                if (api) api._suppressOpenNotifUntil = Date.now() + 4500;
                const srvExec = resObj && (resObj.worker_exec_ms != null ? Number(resObj.worker_exec_ms) : (resObj.elapsed_ms != null ? Number(resObj.elapsed_ms) : null));
                const rawExecT = resObj && resObj.transport ? String(resObj.transport) : '';
                const rateVal = resObj && resObj.rate_per_sec != null ? Number(resObj.rate_per_sec) : null;
                const eaUsVal = resObj && resObj.ea_wall_us != null ? Number(resObj.ea_wall_us) : null;
                refreshAfter();
                const executedAtMs = Date.now();
                return {
                    ...resObj,
                    placed: placedArr,
                    failed: failedArr,
                    results: Array.isArray(resObj.results) ? resObj.results : [...placedArr, ...failedArr],
                    placed_count: resObj.placed_count != null ? Number(resObj.placed_count) : placedArr.length,
                    failed_count: resObj.failed_count != null ? Number(resObj.failed_count) : failedArr.length,
                    transport,
                    execTransport: rawExecT || transport,
                    ratePerSec: Number.isFinite(rateVal) ? rateVal : null,
                    eaWallUs: Number.isFinite(eaUsVal) ? eaUsVal : null,
                    calledAtMs: startedAt,
                    executedAtMs,
                    latencyMs: executedAtMs - startedAt,
                    serverExecMs: Number.isFinite(srvExec) ? srvExec : null
                };
            };

            const sock = api.wsSockets && api.wsSockets.get(ep.id);
            let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
            if (!wsReady && typeof api.waitForWebSocketReady === 'function') {
                wsReady = await api.waitForWebSocketReady(ep.id, 1800);
            }

            let legacyFallbackNeeded = false;
            if (wsReady) {
                try {
                    const wsTimeoutMs = Math.max(45000, Math.min(240000, Math.max(1, normOrders.length) * 700));
                    const wsRes = await api.wsRequest(ep.id, {
                        action: 'order_place_batch',
                        account_id: targetAcc,
                        orders: normOrders,
                        ...(maxInflight != null ? { max_inflight: Number(maxInflight) } : {})
                    }, wsTimeoutMs, { onProgress });
                    if (wsRes && (wsRes.placed_count !== undefined || Array.isArray(wsRes.placed) || wsRes.success !== undefined)) {
                        if (wsRes.success === false && /unknown action/i.test(String(wsRes.error || ''))) {
                            legacyFallbackNeeded = true;
                        } else {
                            return finishPlace(wsRes, 'websocket');
                        }
                    }
                } catch (wsErr) {
                    if (/unknown action/i.test(String(wsErr && wsErr.message || ''))) legacyFallbackNeeded = true;
                }
            }

            if (!legacyFallbackNeeded && ep.url && typeof api._fetchOrderWithGistRetry === 'function') {
                const CHUNK = 60;
                const allPlaced = [];
                const allFailed = [];
                let workerExecMs = 0;
                let lastExecT = '';
                let done = 0;
                for (let i = 0; i < normOrders.length; i += CHUNK) {
                    const chunk = normOrders.slice(i, i + CHUNK);
                    const res = await api._fetchOrderWithGistRetry(ep, '/api/orders/place_batch', {
                        method: 'POST',
                        body: JSON.stringify({
                            account_id: targetAcc,
                            orders: chunk,
                            ...(maxInflight != null ? { max_inflight: Number(maxInflight) } : {})
                        })
                    });
                    if (res.status === 404 || res.status === 405) {
                        legacyFallbackNeeded = true;
                        break;
                    }
                    const data = await res.json().catch(() => null);
                    if (!res.ok || !data) {
                        const errMsg = (data && (data.detail || data.error)) || `HTTP ${res.status}`;
                        chunk.forEach((o) => allFailed.push({ success: false, symbol: o.symbol, error: errMsg }));
                    } else {
                        (data.placed || []).forEach(p => allPlaced.push(p));
                        (data.failed || []).forEach(f => allFailed.push(f));
                        if (data.transport) lastExecT = String(data.transport);
                        const wMs = data.worker_exec_ms != null ? data.worker_exec_ms : data.elapsed_ms;
                        if (wMs != null && Number.isFinite(Number(wMs))) workerExecMs += Number(wMs);
                    }
                    done += chunk.length;
                    if (typeof onProgress === 'function') {
                        try { onProgress({ done, total: normOrders.length, succeeded: allPlaced.length, failed_count: allFailed.length, transport: lastExecT || 'http_batch', elapsed_ms: Date.now() - startedAt }); } catch (_) {}
                    }
                }
                if (!legacyFallbackNeeded) {
                    const totalMs = Math.max(1, Date.now() - startedAt);
                    return finishPlace({
                        success: allFailed.length === 0,
                        placed: allPlaced,
                        failed: allFailed,
                        results: [...allPlaced, ...allFailed],
                        placed_count: allPlaced.length,
                        failed_count: allFailed.length,
                        transport: lastExecT || 'http_batch',
                        elapsed_ms: workerExecMs || totalMs,
                        worker_exec_ms: workerExecMs || null,
                        rate_per_sec: Number(((allPlaced.length / totalMs) * 1000).toFixed(1))
                    }, 'http_batch');
                }
            }

            const placed = [];
            const failed = [];
            const poolSize = Math.min(6, Math.max(1, normOrders.length));
            let cursor = 0;
            const runWorker = async () => {
                while (cursor < normOrders.length) {
                    const o = normOrders[cursor++];
                    const r = await api.placeOrder({ ...o, orderType: 'market', accountId: targetAcc });
                    if (r && r.success !== false) placed.push(r);
                    else failed.push({ ...(r || {}), success: false, symbol: o.symbol });
                    if (typeof onProgress === 'function') {
                        try { onProgress({ done: placed.length + failed.length, total: normOrders.length, succeeded: placed.length, failed_count: failed.length, transport: 'legacy_pool', elapsed_ms: Date.now() - startedAt }); } catch (_) {}
                    }
                }
            };
            await Promise.all(Array.from({ length: poolSize }, runWorker));
            const totalMs = Math.max(1, Date.now() - startedAt);
            return finishPlace({
                success: failed.length === 0,
                placed,
                failed,
                results: [...placed, ...failed],
                placed_count: placed.length,
                failed_count: failed.length,
                transport: 'mt5_sync',
                rate_per_sec: Number(((placed.length / totalMs) * 1000).toFixed(1))
            }, 'legacy_pool');
        } catch (e) {
            return { success: false, error: e.message, placed: [], failed: [], results: [], placed_count: 0, failed_count: 0 };
        }
    }

    async function executeTrackedBatchPlace(ui, { orders = [], accLabel = '' } = {}) {
        const list = Array.isArray(orders) ? orders.filter(Boolean) : [];
        if (!list.length) return { success: true, placed_count: 0, failed_count: 0, placed: [], failed: [] };
        const te = globalScope.TradingEngine;
        if (!te) return { success: false, placed_count: 0, failed_count: list.length, placed: [], failed: [], error: 'TradingEngine unavailable' };
        const accDisp = (ui && typeof ui._getLiveAccountStatusDisplay === 'function') ? ui._getLiveAccountStatusDisplay() : {};
        const badge = accLabel || accDisp.accBadgeLabel || 'Account';
        const symLabel = String(list[0].symbol || (ui && ui.currentSymbol) || '').split(':').pop().trim();
        const sideLabel = String(list[0].type || list[0].side || 'BUY').toUpperCase();
        const notifyBar = (type, icon, msg, execKind = 'none', durationMs = 0) => {
            if (globalScope.TVNotify && typeof globalScope.TVNotify.show === 'function') {
                globalScope.TVNotify.show({ id: 'tv-batch-place-bar', type, icon, execKind, durationMs, message: msg });
            }
        };
        const t0 = Date.now();
        if (ui) ui._suppressMt5OpenNotifUntil = Date.now() + 60000;
        notifyBar('info', '⚡', `Placing ${list.length}× ${sideLabel} ${symLabel} on ${badge}…`);
        const res = typeof te.placeBatchOrders === 'function'
            ? await te.placeBatchOrders({
                orders: list,
                onProgress: (prog) => {
                    if (prog && prog.total > 0) {
                        notifyBar('info', '⚡', `Placing ${Math.min(prog.done || 0, prog.total)}/${prog.total} ${sideLabel} ${symLabel}${_formatProgressSuffix(prog)}…`);
                    }
                }
            })
            : { success: false, placed_count: 0, failed_count: list.length, placed: [], failed: [] };
        if (ui) ui._suppressMt5OpenNotifUntil = Date.now() + 4500;
        const diffMs = Math.max(0, Date.now() - t0);
        const diffLabel = diffMs < 1000 ? `${diffMs}ms` : `${(diffMs / 1000).toFixed(2)}s`;
        const okCnt = Number(res.placed_count || (res.placed && res.placed.length) || 0);
        const failCnt = Number(res.failed_count || (res.failed && res.failed.length) || 0);
        const tag = formatExecTag(res.execTransport || res.transport);
        const rateStr = res.ratePerSec ? ` · ${res.ratePerSec >= 10 ? Math.round(res.ratePerSec) : res.ratePerSec.toFixed(1)}/s` : '';
        const placedList = Array.isArray(res.placed) ? res.placed : [];
        const totalLotsPlaced = placedList.reduce((acc, it) => acc + (Number(it?.lots || it?.volume || 0) || 0), 0)
            || list.slice(0, okCnt).reduce((acc, it) => acc + (Number(it?.lots || 0) || 0), 0);
        let pxSum = 0;
        let pxWeight = 0;
        placedList.forEach((it) => {
            const p = Number(it?.price || it?.open_price || 0);
            const w = Number(it?.lots || it?.volume || 1) || 1;
            if (p > 0) { pxSum += p * w; pxWeight += w; }
        });
        const avgPx = pxWeight > 0 ? (pxSum / pxWeight) : 0;
        const execFmt = (globalScope.TVExecNotify && typeof globalScope.TVExecNotify.formatBatchPlaceSummary === 'function')
            ? globalScope.TVExecNotify.formatBatchPlaceSummary({
                placedCount: okCnt,
                requestedCount: list.length,
                failedCount: failCnt,
                side: sideLabel,
                symbol: symLabel,
                totalLots: totalLotsPlaced,
                avgPrice: avgPx,
                execTag: tag,
                elapsedMs: diffMs,
            })
            : null;
        const finalMsg = okCnt > 0
            ? (execFmt ? `${execFmt.title} · ${execFmt.message}` : `Placed ×${okCnt} ${sideLabel} ${symLabel} in ${diffLabel}${rateStr}${tag ? ` · ${tag}` : ''}${failCnt > 0 ? ` (${failCnt} failed)` : ''}`)
            : `Batch order failed (${failCnt || list.length} rejected)`;
        notifyBar(failCnt > 0 && okCnt === 0 ? 'error' : (failCnt > 0 ? 'warning' : 'success'), okCnt > 0 ? '✓' : '!', finalMsg, okCnt > 0 ? 'opened' : 'none', 6500);
        const executedAtMs = Date.now();
        if (globalScope.TVBulkOrderLedger && typeof globalScope.TVBulkOrderLedger.recordBulkOpen === 'function' && (okCnt > 0 || failCnt > 0)) {
            const bKey = (globalScope.TradingEngine && typeof globalScope.TradingEngine.getActiveBrokerKey === 'function')
                ? globalScope.TradingEngine.getActiveBrokerKey(symLabel)
                : 'mt5';
            globalScope.TVBulkOrderLedger.recordBulkOpen({
                placed: res.placed || [],
                failed: res.failed || [],
                requestedOrders: list,
                timing: {
                    calledAtMs: t0,
                    executedAtMs,
                    diffMs,
                    serverExecMs: res.serverExecMs || null,
                    execTransport: res.execTransport || res.transport || undefined,
                    ratePerSec: res.ratePerSec || undefined,
                    eaWallUs: res.eaWallUs || undefined,
                },
                accBadgeLabel: badge,
                currencySym: accDisp.currencySym || '$',
                brokerKey: bKey,
                summaryText: finalMsg,
            });
        }
        if (ui) {
            if (okCnt > 0 && typeof ui.playExecutionSound === 'function') ui.playExecutionSound();
            if (typeof ui.logActivity === 'function') ui.logActivity('Batch Placed', finalMsg, badge);
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
        }
        return { ...res, timing: { calledAtMs: t0, executedAtMs: t0 + diffMs, diffMs } };
    }

    async function closePositionFast(api, { ticket, lots = null, accountId = null, optimistic = false } = {}) {
        if (!api) return { success: false, error: 'MT5API unavailable' };
        const tKey = ticket != null ? String(ticket) : '';
        api._inFlightCloseTickets = api._inFlightCloseTickets || new Set();
        if (!lots && tKey && api._inFlightCloseTickets.has(tKey)) {
            return { success: true, alreadyClosing: true, ticket: Number(ticket) };
        }
        const targetAcc = accountId || api.activeAccountId;
        const rollback = [];
        const takeSnapshot = () => {
            rollback.push({ target: 'root', list: Array.isArray(api.positions) ? api.positions.slice() : null });
            (api.accounts || []).forEach(a => {
                if (Array.isArray(a.positions)) rollback.push({ acc: a, list: a.positions.slice() });
            });
        };
        const restoreSnapshot = () => {
            rollback.forEach(s => {
                if (s.target === 'root' && s.list) api.positions = s.list;
                else if (s.acc && s.list) s.acc.positions = s.list;
            });
            if (Array.isArray(api.positions) && typeof api.notifyPositionListeners === 'function') {
                api.notifyPositionListeners(api.positions);
            }
        };
        const removeOptimistic = () => {
            const filterOut = (list) => Array.isArray(list)
                ? list.filter(p => !(String(p.ticket) === String(ticket) && (!targetAcc || !p.account_id || String(p.account_id) === String(targetAcc))))
                : list;
            const beforeLen = Array.isArray(api.positions) ? api.positions.length : 0;
            api.positions = filterOut(api.positions);
            (api.accounts || []).forEach(a => {
                if (Array.isArray(a.positions)) a.positions = filterOut(a.positions);
            });
            if (Array.isArray(api.positions) && api.positions.length !== beforeLen && typeof api.notifyPositionListeners === 'function') {
                api.notifyPositionListeners(api.positions);
            }
        };
        if (optimistic && !lots && tKey) {
            api._inFlightCloseTickets.add(tKey);
            api._intentionalCloseTickets?.add(tKey);
            takeSnapshot();
            removeOptimistic();
        }
        try {
            const res = await api.closePosition({ ticket, lots, accountId: targetAcc });
            if (optimistic && !lots && res && res.success === false) {
                api._intentionalCloseTickets?.delete(tKey);
                restoreSnapshot();
            }
            return res;
        } catch (err) {
            if (optimistic && !lots) {
                api._intentionalCloseTickets?.delete(tKey);
                restoreSnapshot();
            }
            return { success: false, error: err?.message || 'Close failed' };
        } finally {
            if (tKey && api._inFlightCloseTickets) api._inFlightCloseTickets.delete(tKey);
        }
    }

    function handleRowCloseConfirm(panel, ui, brokerKey, btn) {
        if (!panel || !btn) return;
        const ticket = Number(btn.getAttribute('data-ticket'));
        const lots = Number(btn.getAttribute('data-lots')) || null;
        const accountId = btn.getAttribute('data-account') || null;
        panel.confirmActionKey = null;
        btn.disabled = true;
        const row = btn.closest('tr');
        if (row && !lots) row.style.opacity = '0.45';
        const finish = (res) => {
            if (res && res.success === false) {
                if (row) row.style.opacity = '1';
                btn.disabled = false;
                if (globalScope.FyersAPI?.showToast) globalScope.FyersAPI.showToast(`Close #${ticket} failed: ${res.error || 'Error'}`, 'error');
            } else if (ui && !(res && res.alreadyClosing)) {
                ui.logActivity('Position Closed', `Ticket #${ticket} closed`);
                ui.syncNativeChartLines();
            }
            panel.scheduleRefresh(brokerKey);
            panel.syncBadgesToDock();
        };
        if (brokerKey === 'mt5' && globalScope.MT5API) {
            closePositionFast(globalScope.MT5API, { ticket, lots, accountId, optimistic: !lots }).then((res) => {
                if (res && res.success !== false && typeof globalScope.MT5API.fetchFleetMirrorSnapshot === 'function') {
                    setTimeout(() => globalScope.MT5API.fetchFleetMirrorSnapshot().catch(() => {}), 250);
                }
                finish(res);
            }).catch((err) => finish({ success: false, error: err?.message }));
        } else if (brokerKey === 'paper' && globalScope.PaperTrading) {
            finish(globalScope.PaperTrading.closePosition(ticket, lots));
        } else if (globalScope.TradingEngine) {
            globalScope.TradingEngine.closePosition({ ticket, lots, accountId, optimistic: !lots }).then(finish).catch((err) => finish({ success: false, error: err?.message }));
        }
    }

    globalScope.TVMt5BulkClose = { closeAllPositions, executeTrackedBatchClose, placeBatchOrders, executeTrackedBatchPlace, closePositionFast, handleRowCloseConfirm, formatExecTag };
})(typeof window !== 'undefined' ? window : globalThis);
