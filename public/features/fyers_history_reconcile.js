/**
 * FYERS History & Manifest Reconciliation Helpers
 * ---------------------------------------------------------------------------
 * Modular helper module extracted from fyers_account_stream.js:
 *  1) IST FY key/date helpers & cached FY row counting (prevents incremental
 *     2-day sync deltas from overwriting full-FY manifest rowCounts to 0).
 *  2) Manifest reconciliation & healing for stale cached HTTP 200 zero counts.
 *  3) Unified execution history builder scaling MCX /tradebook lots by qtyMulti_com
 *     to match /trade-history contract units cleanly.
 */
(function (global) {
    'use strict';

    function normalizeIstDayStr(val) {
        if (!val) return '';
        if (typeof val === 'string') {
            const s = val.trim();
            if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
            const ms = Date.parse(s);
            if (Number.isFinite(ms) && ms > 0) return new Date(ms + 19800000).toISOString().slice(0, 10);
            return '';
        }
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
            const ms = n < 1e12 ? n * 1000 : n;
            return new Date(ms + 19800000).toISOString().slice(0, 10);
        }
        return '';
    }

    function currentFyKeyIst() {
        const d = new Date(Date.now() + 19800000);
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth() + 1;
        const sy = m >= 4 ? y : (y - 1);
        return `FY${sy}-${sy + 1}`;
    }

    function normalizeFyKey(fk) {
        const m = /^(?:FY)?(\d{4})-(\d{4})$/i.exec(String(fk || '').trim());
        return m ? `FY${m[1]}-${m[2]}` : String(fk || '').trim();
    }

    function fyKeyForDateStr(dateStr) {
        const m = /^(\d{4})-(\d{2})-\d{2}/.exec(String(dateStr || '').trim());
        if (!m) return currentFyKeyIst();
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const sy = mo >= 4 ? y : (y - 1);
        return `FY${sy}-${sy + 1}`;
    }

    function fyBoundsFromKey(fk) {
        const m = /^(?:FY)?(\d{4})-(\d{4})$/i.exec(String(fk || '').trim());
        if (!m) return { fyKey: fk, fromDate: '', toDate: '' };
        return { fyKey: `FY${m[1]}-${m[2]}`, fromDate: `${m[1]}-04-01`, toDate: `${m[2]}-03-31` };
    }

    function countCachedRowsForFy(state, fyKey, epName) {
        const nk = normalizeFyKey(fyKey);
        if (!nk || !state) return 0;
        const listMap = {
            trades: state.historyTrades,
            orders: state.historyOrders,
            realised: state.historyRealisedPnl,
            charges: state.historyCharges,
            ledger: state.historyLedger
        };
        const src = listMap[epName];
        if (!Array.isArray(src) || src.length === 0) return 0;
        let count = 0;
        for (let i = 0; i < src.length; i++) {
            const row = src[i];
            if (!row) continue;
            if (epName === 'realised' && row.fyKey) {
                if (normalizeFyKey(row.fyKey) === nk) count++;
                continue;
            }
            const ms = Number(row.updatedAtMs || row.time || row.closeTime || 0);
            const ds = ms > 0
                ? normalizeIstDayStr(ms)
                : normalizeIstDayStr(row.dateStr || row.date || row.orderDateTime || '');
            if (ds && fyKeyForDateStr(ds) === nk) count++;
        }
        return count;
    }

    function reconcileManifestRowCounts(state, syncMeta) {
        const man = syncMeta && syncMeta.syncManifest;
        if (!man || typeof man !== 'object' || !state) return false;
        syncMeta.fyCounts = syncMeta.fyCounts || {};
        let changed = false;
        for (const fk of Object.keys(man)) {
            const nk = normalizeFyKey(fk);
            const fyB = fyBoundsFromKey(nk);
            const fyObj = man[fk];
            if (!fyObj || typeof fyObj !== 'object') continue;
            for (const ep of ['trades', 'orders']) {
                const cell = fyObj[ep];
                if (!cell || cell.status !== 'verified') continue;
                const cachedCnt = countCachedRowsForFy(state, nk, ep);
                const isPartialWindow = Boolean(cell.fromDate && fyB && fyB.fromDate && cell.fromDate > fyB.fromDate);
                if (cachedCnt > Number(cell.rowCount || 0) || (isPartialWindow && cachedCnt > 0 && Number(cell.rowCount || 0) === 0)) {
                    cell.rowCount = Math.max(Number(cell.rowCount || 0), cachedCnt);
                    if (isPartialWindow && fyB && fyB.fromDate) cell.fromDate = fyB.fromDate;
                    changed = true;
                }
            }
            const trCnt = Number((fyObj.trades && fyObj.trades.rowCount) || countCachedRowsForFy(state, nk, 'trades') || 0);
            const orCnt = Number((fyObj.orders && fyObj.orders.rowCount) || countCachedRowsForFy(state, nk, 'orders') || 0);
            if (trCnt + orCnt > Number(syncMeta.fyCounts[nk] || 0)) {
                syncMeta.fyCounts[nk] = trCnt + orCnt;
                changed = true;
            }
        }
        return changed;
    }

    function buildUnifiedExecutionHistory(positions = [], trades = [], historyTrades = [], cleanSymKeyFn = null) {
        const cleanFn = typeof cleanSymKeyFn === 'function'
            ? cleanSymKeyFn
            : (s) => String(s || '').toUpperCase().trim().split(':').pop();
        const multBySym = new Map();
        for (const p of (positions || [])) {
            if (!p) continue;
            const m = Number(p.qtyMulti_com || 1);
            if (m > 1 && p.symbol) {
                const u = String(p.symbol).toUpperCase().trim();
                multBySym.set(u, m);
                multBySym.set(cleanFn(u), m);
            }
        }
        const keyOf = (t) => String(t.tradeNumber || t.id || t.ticket || `${t.orderNumber || ''}_${t.time || t.updatedAtMs || ''}`);
        const histMap = new Map();
        const histIdSet = new Set();
        for (const t of (historyTrades || [])) {
            if (!t) continue;
            const key = keyOf(t);
            if (!key) continue;
            histIdSet.add(key);
            const merged = { ...t };
            if (!merged.time) merged.time = Number(merged.closeTime || merged.updatedAtMs || 0);
            if (!merged.closeTime) merged.closeTime = merged.time;
            if (merged.price == null) merged.price = Number(merged.tradePrice || merged.close_price || 0);
            if (merged.volume == null) merged.volume = Number(merged.lots ?? merged.tradedQty ?? 0);
            if (merged.lots == null) merged.lots = merged.volume;
            if (!merged.ticket) merged.ticket = String(merged.tradeNumber || merged.orderNumber || merged.id || '');
            merged.isExecutionFill = true;
            merged.open_price = 0;
            histMap.set(key, merged);
        }
        for (const t of (trades || [])) {
            if (!t) continue;
            const key = keyOf(t);
            if (!key || histIdSet.has(key)) continue;
            const merged = { ...t };
            if (!merged.time) merged.time = Number(merged.closeTime || merged.updatedAtMs || 0);
            if (!merged.closeTime) merged.closeTime = merged.time;
            const px = Number(merged.tradePrice ?? merged.price ?? merged.close_price ?? 0);
            if (merged.price == null) merged.price = px;
            let q = Number(merged.tradedQty ?? merged.lots ?? merged.volume ?? 0);
            let tv = Number(merged.tradeValue ?? (q * px));
            const uSym = String(merged.symbol || '').toUpperCase().trim();
            const mult = multBySym.get(uSym) || multBySym.get(cleanFn(uSym)) || 1;
            // Fyers /tradebook returns MCX quantities in lots (1 * px) whereas /trade-history returns contract units (lots * qtyMulti_com * px)
            if (mult > 1 && !merged._qtyMultiApplied && q > 0 && px > 0 && Math.abs(tv - (q * px)) <= Math.max(1, px * 0.05)) {
                q = Math.round(q * mult * 10000) / 10000;
                tv = Math.round(tv * mult * 100) / 100;
                merged.tradedQty = q;
                merged.lots = q;
                merged.volume = q;
                merged.tradeValue = tv;
                merged._qtyMultiApplied = mult;
            } else {
                if (merged.volume == null) merged.volume = q;
                if (merged.lots == null) merged.lots = q;
            }
            if (!merged.ticket) merged.ticket = String(merged.tradeNumber || merged.orderNumber || merged.id || '');
            merged.isExecutionFill = true;
            merged.open_price = 0;
            histMap.set(key, merged);
        }
        return Array.from(histMap.values()).sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
    }

    global.TVFyersHistoryReconcile = {
        normalizeIstDayStr,
        fyKeyForDateStr,
        normalizeFyKey,
        fyBoundsFromKey,
        countCachedRowsForFy,
        reconcileManifestRowCounts,
        buildUnifiedExecutionHistory
    };
})(typeof window !== 'undefined' ? window : globalThis);
