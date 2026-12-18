/**
 * Incremental Zero-Gap MT5 Deal History Sync & IndexedDB Store
 *
 * Extracted from mt5_api.js so boot bundle size stays lean while large
 * deal histories (10k-50k+ deals) persist locally in TVAccountArchiveDB,
 * sync via fast incremental `from_ts` deltas, and self-heal any missing deals
 * against `total_deals`.
 */
(function (global) {
    'use strict';

    function getArchiveLookupIds(api, accountId = null) {
        const targetId = accountId || (api && api.getActiveAccount && api.getActiveAccount() ? api.getActiveAccount().id : null);
        const idStr = targetId != null ? String(targetId) : '';
        const tAcc = ((api && api.accounts) || []).find(a => String(a.id) === idStr || String(a.login) === idStr) || null;
        const canonId = (tAcc && tAcc.login) ? `${tAcc.login}_${tAcc.server || ''}` : '';
        const out = [];
        if (canonId) out.push(canonId);
        if (idStr && !out.includes(idStr)) out.push(idStr);
        if (tAcc && tAcc.login && !out.includes(String(tAcc.login))) out.push(String(tAcc.login));
        return { targetId, idStr, tAcc, canonId: canonId || idStr, ids: out };
    }

    async function readArchiveRecord(api, accountId = null) {
        if (!global.TVAccountArchiveDB || typeof global.TVAccountArchiveDB.getRecords !== 'function') return null;
        const { ids } = getArchiveLookupIds(api, accountId);
        for (let i = 0; i < ids.length; i++) {
            try {
                const rec = await global.TVAccountArchiveDB.getRecords('mt5', ids[i]);
                if (rec && ((Array.isArray(rec.history) && rec.history.length > 0) || rec.syncManifest)) return rec;
            } catch (_) {}
        }
        return null;
    }

    async function warmHistoryFromIdb(api, accountId = null) {
        const { targetId, idStr, canonId } = getArchiveLookupIds(api, accountId);
        if (!targetId) return [];
        if (!api._idbHistoryMemCache) api._idbHistoryMemCache = new Map();
        const idbRec = await readArchiveRecord(api, targetId);
        if (idbRec && Array.isArray(idbRec.history) && idbRec.history.length > 0) {
            api._idbHistoryMemCache.set(idStr, idbRec.history);
            if (canonId && canonId !== idStr) api._idbHistoryMemCache.set(canonId, idbRec.history);
            if (!api._idbManifestCache) api._idbManifestCache = new Map();
            if (idbRec.syncManifest) api._idbManifestCache.set(idStr, idbRec.syncManifest);
            return idbRec.history;
        }
        return api.getCachedOrderHistorySync(idStr);
    }

    async function fetchOrderHistory(api, accountId = null, opts = {}) {
        const { targetId, idStr, tAcc, canonId } = getArchiveLookupIds(api, accountId);
        if (!api._idbHistoryMemCache) api._idbHistoryMemCache = new Map();
        if (!api._idbManifestCache) api._idbManifestCache = new Map();
        let cachedHistory = idStr ? (api._idbHistoryMemCache.get(idStr) || []) : [];
        let cachedManifest = idStr ? (api._idbManifestCache.get(idStr) || null) : null;
        let loadedFromIdb = cachedHistory.length > 0;

        if (!loadedFromIdb && targetId) {
            const idbRec = await readArchiveRecord(api, targetId);
            if (idbRec && Array.isArray(idbRec.history) && idbRec.history.length > 0) {
                cachedHistory = idbRec.history;
                loadedFromIdb = true;
                api._idbHistoryMemCache.set(idStr, cachedHistory);
                if (canonId && canonId !== idStr) api._idbHistoryMemCache.set(canonId, cachedHistory);
                if (idbRec.syncManifest) {
                    cachedManifest = idbRec.syncManifest;
                    api._idbManifestCache.set(idStr, cachedManifest);
                }
            }
        }
        if (!cachedHistory.length && targetId) {
            try {
                const cached = localStorage.getItem(`mt5_history_cache_${targetId}`);
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (Array.isArray(parsed)) cachedHistory = parsed;
                }
            } catch (_) {}
        }

        let liveHistory = [];
        let liveTotalDeals = null;
        let liveIsDelta = false;
        const saveCompactCache = (rows) => {
            if (!targetId) return;
            try { localStorage.setItem(`mt5_history_cache_${targetId}`, JSON.stringify((rows || []).slice(0, 300))); } catch (_) {}
        };

        const fetchFromBridge = async (ep, fromTsSec = 0) => {
            let gotRows = null;
            let gotTotal = null;
            let gotDelta = false;
            const reqFromTs = fromTsSec > 0 ? Math.floor(fromTsSec) : 0;
            try {
                const wsPayload = {
                    action: 'get_history',
                    account_id: targetId ? String(targetId) : null,
                    days: 3650,
                    limit: 0,
                    verify_total: 1,
                };
                if (reqFromTs > 0) wsPayload.from_ts = reqFromTs;
                const wsRes = await api.wsRequest(ep.id, wsPayload, 18000);
                if (wsRes && Array.isArray(wsRes.history)) {
                    gotRows = wsRes.history;
                    if (wsRes.total_deals != null && Number.isFinite(Number(wsRes.total_deals))) gotTotal = Number(wsRes.total_deals);
                    gotDelta = Boolean(wsRes.is_delta);
                    api._historyEndpointSupported = true;
                }
            } catch (_) {}

            if (gotRows === null && ep.url) {
                const qs = new URLSearchParams({ days: '3650', limit: '0', verify_total: '1' });
                if (targetId) qs.set('account_id', String(targetId));
                if (reqFromTs > 0) qs.set('from_ts', String(reqFromTs));
                const res = await fetch(`${ep.url}/api/history?${qs.toString()}`, {
                    headers: api.getReqHeaders(ep),
                    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined
                });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data.history)) {
                        gotRows = data.history;
                        if (data.total_deals != null && Number.isFinite(Number(data.total_deals))) gotTotal = Number(data.total_deals);
                        gotDelta = Boolean(data.is_delta);
                        api._historyEndpointSupported = true;
                    }
                } else if (res.status === 404) {
                    api._historyEndpointSupported = false;
                }
            }
            return { rows: gotRows, totalDeals: gotTotal, isDelta: gotDelta };
        };

        if (api._historyEndpointSupported !== false) {
            try {
                const ep = api.getEndpointForAccount(targetId);
                if (ep) {
                    let maxCacheSec = 0;
                    if (!opts.forceFull && loadedFromIdb && cachedHistory.length > 0 && (cachedHistory.length > 300 || (cachedManifest && cachedManifest.complete))) {
                        for (let i = 0; i < cachedHistory.length; i++) {
                            const h = cachedHistory[i];
                            if (!h) continue;
                            const ts = Number(h.time_server_ms || h.time || 0);
                            const sec = ts > 1e11 ? ts / 1000 : ts;
                            if (sec > maxCacheSec) maxCacheSec = sec;
                        }
                    }
                    const deltaFromSec = maxCacheSec > 900 ? (maxCacheSec - 900) : 0;
                    const firstRes = await fetchFromBridge(ep, deltaFromSec);
                    if (Array.isArray(firstRes.rows)) {
                        liveHistory = firstRes.rows;
                        liveTotalDeals = firstRes.totalDeals;
                        liveIsDelta = firstRes.isDelta && deltaFromSec > 0;
                    }
                }
            } catch (_) {}
        }

        const combineByTicket = (baseRows, extraRows) => {
            const combinedMap = new Map();
            (baseRows || []).forEach(h => { if (h && h.ticket != null) combinedMap.set(String(h.ticket), h); });
            (extraRows || []).forEach(h => {
                if (h && h.ticket != null && !combinedMap.has(String(h.ticket))) {
                    combinedMap.set(String(h.ticket), h);
                }
            });
            return combinedMap;
        };

        const localHistory = api.getStoredTradeHistory(targetId);
        let combinedMap = liveIsDelta
            ? combineByTicket([...liveHistory, ...cachedHistory], localHistory)
            : combineByTicket(liveHistory.length > 0 ? liveHistory : cachedHistory, localHistory);

        if (liveTotalDeals !== null && liveTotalDeals > combinedMap.size && api._historyEndpointSupported !== false) {
            try {
                const ep = api.getEndpointForAccount(targetId);
                if (ep) {
                    const fullRes = await fetchFromBridge(ep, 0);
                    if (Array.isArray(fullRes.rows) && fullRes.rows.length > 0) {
                        combinedMap = combineByTicket(fullRes.rows, [...cachedHistory, ...localHistory]);
                        liveTotalDeals = fullRes.totalDeals != null ? fullRes.totalDeals : fullRes.rows.length;
                    }
                }
            } catch (_) {}
        }

        const merged = Array.from(combinedMap.values());
        merged.sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
        if (idStr) {
            api._idbHistoryMemCache.set(idStr, merged);
            saveCompactCache(merged);
        }
        if (targetId && merged.length > 0 && global.TVAccountArchiveDB && typeof global.TVAccountArchiveDB.saveAccountSnapshot === 'function') {
            let minT = Infinity;
            let maxT = 0;
            let maxTicket = 0;
            for (let i = 0; i < merged.length; i++) {
                const r = merged[i];
                const tm = Number(r.time || 0);
                const tk = Number(r.ticket || 0);
                if (tm > 0 && tm < minT) minT = tm;
                if (tm > maxT) maxT = tm;
                if (tk > maxTicket) maxTicket = tk;
            }
            const syncManifest = {
                totalDeals: merged.length,
                serverTotalDeals: liveTotalDeals != null ? liveTotalDeals : merged.length,
                minTime: Number.isFinite(minT) ? minT : 0,
                maxTime: maxT,
                maxTicket,
                complete: liveTotalDeals == null || merged.length >= liveTotalDeals,
                verifiedAt: Date.now()
            };
            if (idStr) api._idbManifestCache.set(idStr, syncManifest);
            global.TVAccountArchiveDB.saveAccountSnapshot('mt5', {
                accountId: targetId,
                canonId: canonId || targetId,
                login: tAcc ? String(tAcc.login || '') : '',
                label: tAcc ? (tAcc.nickname || tAcc.broker || `MT5 #${tAcc.login || targetId}`) : `MT5 #${targetId}`,
                server: tAcc ? String(tAcc.server || '') : '',
                currency: tAcc ? String(tAcc.currency || 'USD') : 'USD',
                summary: tAcc ? { balance: Number(tAcc.balance || 0), equity: Number(tAcc.equity || tAcc.balance || 0) } : {}
            }, { history: merged, syncManifest }).catch(() => {});
        }
        return merged;
    }

    function getPanelHistory(panel, api, aid, acc) {
        let history = panel.historyCache.get(aid);
        if ((!history || history.length <= 300) && api && typeof api.getCachedOrderHistorySync === 'function') {
            const memIdb = api.getCachedOrderHistorySync(aid);
            if (Array.isArray(memIdb) && memIdb.length > (history ? history.length : 0)) {
                history = memIdb;
                panel.historyCache.set(aid, memIdb);
            }
        }
        if ((!history || history.length <= 300) && api && typeof api.warmHistoryFromIdb === 'function') {
            if (!panel._warmedIdbAccs) panel._warmedIdbAccs = new Set();
            if (!panel._warmedIdbAccs.has(aid)) {
                panel._warmedIdbAccs.add(aid);
                api.warmHistoryFromIdb(aid).then((fullRows) => {
                    if (Array.isArray(fullRows) && fullRows.length > 0) {
                        const cur = panel.historyCache.get(aid);
                        if (!cur || fullRows.length > cur.length) {
                            panel.historyCache.set(aid, fullRows);
                            panel.renderOrPatch('mt5', true);
                            panel.syncBadgesToDock();
                        }
                    }
                }).catch(() => {});
            }
        }
        if (!history && typeof localStorage !== 'undefined') {
            try {
                const cachedRaw = localStorage.getItem(`mt5_history_cache_${aid}`);
                if (cachedRaw) {
                    const parsed = JSON.parse(cachedRaw);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        panel.historyCache.set(aid, parsed);
                        history = parsed;
                    }
                }
            } catch (_) {}
        }
        return history || (Array.isArray(acc && acc.history) ? acc.history : []);
    }

    async function loadPanelHistory(panel, accountId, forceFull = false) {
        if (!global.MT5API || !accountId) return;
        const sid = String(accountId);
        if (panel._histLoadingInFlight && panel._histLoadingInFlight.has(sid)) {
            return panel._histLoadingInFlight.get(sid);
        }
        if (!panel._histLoadingInFlight) panel._histLoadingInFlight = new Map();
        (panel._histFetchedAt || (panel._histFetchedAt = new Map())).set(sid, Date.now());
        const p = (async () => {
            try {
                const deals = await fetchOrderHistory(global.MT5API, sid, { forceFull: Boolean(forceFull) });
                panel.historyCache.set(sid, Array.isArray(deals) ? deals : []);
                panel.renderOrPatch('mt5', true);
                panel.syncBadgesToDock();
            } finally {
                panel._histLoadingInFlight.delete(sid);
            }
        })();
        panel._histLoadingInFlight.set(sid, p);
        return p;
    }

    global.TVMt5HistorySync = {
        getArchiveLookupIds,
        readArchiveRecord,
        warmHistoryFromIdb,
        fetchOrderHistory,
        getPanelHistory,
        loadPanelHistory,
    };
})(typeof window !== 'undefined' ? window : globalThis);
