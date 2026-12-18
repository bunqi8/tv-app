/**
 * Scalable batch TP/SL modification helper for Hybrid Pools & Cluster edits.
 * Uses WebSocket streaming `order_modify_batch`, chunked HTTP fallback, and
 * bounded concurrency pool fallback for older bridges.
 */
(function (globalScope) {
    'use strict';

    async function modifyBatchPositions(api, { accountId = null, modifications = [], maxInflight = null, onProgress = null } = {}) {
        try {
            if (!api) return { success: false, error: 'MT5API unavailable', modified: [], failed: [], results: [], modified_count: 0, failed_count: 0 };
            const list = (Array.isArray(modifications) ? modifications : []).filter(m => m && Number(m.ticket) > 0);
            if (!list.length) return { success: true, modified: [], failed: [], results: [], modified_count: 0, failed_count: 0, transport: 'none' };

            const targetAcc = accountId || list.find(m => m.accountId || m.account_id)?.accountId || list.find(m => m.account_id)?.account_id || api.activeAccountId;
            const ep = api.getEndpointForAccount(targetAcc);
            if (!ep) return { success: false, error: 'Bridge endpoint offline', modified: [], failed: [], results: [], modified_count: 0, failed_count: list.length };

            const normMods = list.map((m) => {
                const row = { ticket: Number(m.ticket) };
                if (m.sl !== undefined && m.sl !== null && !Number.isNaN(Number(m.sl))) row.sl = Number(m.sl);
                if (m.tp !== undefined && m.tp !== null && !Number.isNaN(Number(m.tp))) row.tp = Number(m.tp);
                if (m.hideSl !== undefined || m.hide_sl !== undefined) row.hide_sl = Boolean(m.hideSl ?? m.hide_sl);
                if (m.hideTp !== undefined || m.hide_tp !== undefined) row.hide_tp = Boolean(m.hideTp ?? m.hide_tp);
                return row;
            });

            const applyLocalPatch = (modifiedArr) => {
                if (!Array.isArray(modifiedArr) || !modifiedArr.length) return;
                const byTkt = new Map();
                modifiedArr.forEach((r) => {
                    if (r && r.success !== false && r.ticket != null) byTkt.set(String(r.ticket), r);
                });
                if (!byTkt.size) return;
                let changed = false;
                const patchList = (arr) => {
                    if (!Array.isArray(arr)) return;
                    arr.forEach((p) => {
                        const r = byTkt.get(String(p.ticket));
                        if (!r || (targetAcc && p.account_id && String(p.account_id) !== String(targetAcc))) return;
                        if (r.broker_sl !== undefined) { p.sl = Number(r.broker_sl); changed = true; }
                        else if (r.sl !== undefined && r.sl !== null) { p.sl = Number(r.sl); changed = true; }
                        if (r.broker_tp !== undefined) { p.tp = Number(r.broker_tp); changed = true; }
                        else if (r.tp !== undefined && r.tp !== null) { p.tp = Number(r.tp); changed = true; }
                    });
                };
                patchList(api.positions);
                (api.accounts || []).forEach(a => patchList(a.positions));
                if (changed && typeof api.notifyPositionListeners === 'function') {
                    api.notifyPositionListeners(api.positions);
                }
            };

            const finish = (resObj, transport) => {
                const modArr = Array.isArray(resObj.modified) ? resObj.modified : [];
                const failArr = Array.isArray(resObj.failed) ? resObj.failed : [];
                applyLocalPatch(modArr);
                const rawExecT = resObj && resObj.transport ? String(resObj.transport) : '';
                const srvExec = resObj && (resObj.worker_exec_ms != null ? Number(resObj.worker_exec_ms) : (resObj.elapsed_ms != null ? Number(resObj.elapsed_ms) : null));
                const rateVal = resObj && resObj.rate_per_sec != null ? Number(resObj.rate_per_sec) : null;
                return {
                    ...resObj,
                    modified: modArr,
                    failed: failArr,
                    results: Array.isArray(resObj.results) ? resObj.results : [...modArr, ...failArr],
                    modified_count: resObj.modified_count != null ? Number(resObj.modified_count) : modArr.length,
                    failed_count: resObj.failed_count != null ? Number(resObj.failed_count) : failArr.length,
                    transport,
                    execTransport: rawExecT || transport,
                    ratePerSec: Number.isFinite(rateVal) ? rateVal : null,
                    calledAtMs: startedAt,
                    executedAtMs: Date.now(),
                    latencyMs: Date.now() - startedAt,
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
                    const wsTimeoutMs = Math.max(45000, Math.min(240000, Math.max(1, normMods.length) * 600));
                    const wsRes = await api.wsRequest(ep.id, {
                        action: 'order_modify_batch',
                        account_id: targetAcc,
                        modifications: normMods,
                        ...(maxInflight != null ? { max_inflight: Number(maxInflight) } : {})
                    }, wsTimeoutMs, { onProgress });
                    if (wsRes && (wsRes.modified_count !== undefined || Array.isArray(wsRes.modified) || wsRes.success !== undefined)) {
                        if (wsRes.success === false && /unknown action/i.test(String(wsRes.error || ''))) {
                            legacyFallbackNeeded = true;
                        } else {
                            return finish(wsRes, 'websocket');
                        }
                    }
                } catch (wsErr) {
                    if (/unknown action/i.test(String(wsErr && wsErr.message || ''))) legacyFallbackNeeded = true;
                }
            }

            if (!legacyFallbackNeeded && ep.url && typeof api._fetchOrderWithGistRetry === 'function') {
                const CHUNK = 60;
                const allMod = [];
                const allFail = [];
                let execMs = 0;
                let lastExecT = '';
                let done = 0;
                for (let i = 0; i < normMods.length; i += CHUNK) {
                    const chunk = normMods.slice(i, i + CHUNK);
                    const res = await api._fetchOrderWithGistRetry(ep, '/api/orders/modify_batch', {
                        method: 'POST',
                        body: JSON.stringify({
                            account_id: targetAcc,
                            modifications: chunk,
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
                        chunk.forEach(c => allFail.push({ success: false, ticket: c.ticket, error: errMsg }));
                    } else {
                        (data.modified || []).forEach(x => allMod.push(x));
                        (data.failed || []).forEach(x => allFail.push(x));
                        if (data.transport) lastExecT = String(data.transport);
                        const wMs = data.worker_exec_ms != null ? data.worker_exec_ms : data.elapsed_ms;
                        if (wMs != null && Number.isFinite(Number(wMs))) execMs += Number(wMs);
                    }
                    done += chunk.length;
                    if (typeof onProgress === 'function') {
                        try { onProgress({ done, total: normMods.length, succeeded: allMod.length, failed_count: allFail.length, transport: lastExecT || 'http_batch', elapsed_ms: Date.now() - startedAt }); } catch (_) {}
                    }
                }
                if (!legacyFallbackNeeded) {
                    return finish({
                        success: allFail.length === 0,
                        modified: allMod,
                        failed: allFail,
                        results: [...allMod, ...allFail],
                        modified_count: allMod.length,
                        failed_count: allFail.length,
                        transport: lastExecT || 'http_batch',
                        elapsed_ms: execMs || (Date.now() - startedAt)
                    }, 'http_batch');
                }
            }

            const modified = [];
            const failed = [];
            const poolSize = Math.min(6, Math.max(1, normMods.length));
            let cursor = 0;
            const runWorker = async () => {
                while (cursor < normMods.length) {
                    const m = normMods[cursor++];
                    const r = await api.modifyPosition({ ticket: m.ticket, sl: m.sl, tp: m.tp, hideSl: m.hide_sl, hideTp: m.hide_tp, accountId: targetAcc });
                    if (r && r.success !== false) modified.push(r);
                    else failed.push({ ...(r || {}), success: false, ticket: m.ticket });
                    if (typeof onProgress === 'function') {
                        try { onProgress({ done: modified.length + failed.length, total: normMods.length, succeeded: modified.length, failed_count: failed.length, transport: 'legacy_pool', elapsed_ms: Date.now() - startedAt }); } catch (_) {}
                    }
                }
            };
            await Promise.all(Array.from({ length: poolSize }, runWorker));
            return finish({
                success: failed.length === 0,
                modified,
                failed,
                results: [...modified, ...failed],
                modified_count: modified.length,
                failed_count: failed.length,
                transport: 'mt5_sync'
            }, 'legacy_pool');
        } catch (e) {
            return { success: false, error: e.message, modified: [], failed: [], results: [], modified_count: 0, failed_count: 0 };
        }
    }

    async function dispatchMods(mods, singleFallbackFn = null) {
        const list = (Array.isArray(mods) ? mods : []).filter(m => m && Number(m.ticket) > 0);
        if (!list.length) return { success: true, modified_count: 0 };
        const te = globalScope.TradingEngine;
        if (list.length >= 2 && te && typeof te.modifyBatchPositions === 'function') {
            return await te.modifyBatchPositions({ modifications: list });
        }
        const results = [];
        const fn = typeof singleFallbackFn === 'function'
            ? singleFallbackFn
            : ((m) => (te && typeof te.modifyPosition === 'function' ? te.modifyPosition(m) : null));
        for (const m of list) {
            try { results.push(await fn(m)); } catch (_) {}
        }
        return { success: true, modified_count: results.filter(r => r && r.success !== false).length };
    }

    globalScope.TVMt5BatchModify = { modifyBatchPositions, dispatchMods };
})(typeof window !== 'undefined' ? window : globalThis);
