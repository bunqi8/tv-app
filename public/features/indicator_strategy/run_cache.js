/**
 * Bounded In-Memory LRU Run Cache for Headless Strategy Backtests (`window.TVStrategyRunCache`)
 * -------------------------------------------------------------------------------------------
 * Pure module (zero DOM, zero `<head>` bytes; runs directly in `node --test`).
 * Provides instant O(1) reuse when switching back to a previously computed
 * (strategy, codeHash, symbol, res, broker, cacheSig, signalInputs, tpPolicy)
 * and prevents visual-only / sizing / exec-mode tweaks from re-running 5.56M bars.
 *
 * Memory safety:
 *   - Strictly in-memory (zero localStorage / IndexedDB writes).
 *   - O(1)-bounded by both `maxEntries` (default 6) and `maxTotalSignals` (default 600K).
 */
(function (root) {
    'use strict';

    const VISUAL_OR_SIM_IDS = new Set([
        'in_showlines', 'in_showstatuscard', 'in_pastcount',
        'in_showoriginal', 'in_showbreaklabels', 'in_showtable',
        'in_showlabels', 'in_execmode', 'in_maxoverlap',
    ]);

    function normRes(r) {
        const s = String(r || '').trim().toUpperCase();
        if (s === '1D' || s === 'D1' || s === 'DAY' || s === 'DAILY') return 'D';
        if (s === '1W' || s === 'W1' || s === 'WEEK' || s === 'WEEKLY') return 'W';
        if (s === '1MO' || s === '1MN' || s === 'MN1' || s === 'MN' || s === 'MONTH' || s === 'MONTHLY') return 'M';
        return s;
    }

    function fnv1a(str) {
        const s = String(str || '');
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h.toString(36);
    }

    function isVisualOrSimOnlyInput(defOrId) {
        if (!defOrId) return false;
        const id = String(typeof defOrId === 'string' ? defOrId : (defOrId.id || '')).trim().toLowerCase();
        const grp = String(typeof defOrId === 'object' ? (defOrId.group || '') : '').trim().toLowerCase();
        if (grp === 'clean ui' || grp === 'display' || grp === 'visuals') return true;
        if (id && VISUAL_OR_SIM_IDS.has(id)) return true;
        return /^in_show[a-z0-9_]*$/.test(id);
    }

    function extractSignalInputsHash(defs, inputsObj) {
        const inp = inputsObj && typeof inputsObj === 'object' ? inputsObj : {};
        const list = Array.isArray(defs) ? defs : [];
        const pairs = [];
        if (list.length) {
            for (let i = 0; i < list.length; i++) {
                const d = list[i];
                if (!d || isVisualOrSimOnlyInput(d)) continue;
                const k = String(d.id || i);
                const raw = d.id && Object.prototype.hasOwnProperty.call(inp, d.id)
                    ? inp[d.id]
                    : (Object.prototype.hasOwnProperty.call(inp, i) ? inp[i] : d.defval);
                pairs.push([k, raw === undefined ? null : raw]);
            }
        } else {
            const keys = Object.keys(inp).sort();
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (isVisualOrSimOnlyInput(k)) continue;
                pairs.push([k, inp[k] === undefined ? null : inp[k]]);
            }
        }
        pairs.sort((a, b) => (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0)));
        return fnv1a(JSON.stringify(pairs));
    }

    function policyKey(tpPolicy, feeCtx) {
        if (!tpPolicy || typeof tpPolicy !== 'object') return 'auto';
        const tpMode = String(tpPolicy.tpMode || 'auto').toLowerCase();
        const slMode = String(tpPolicy.slMode || 'auto').toLowerCase();
        const tpRr = tpMode === 'manual' ? Number(tpPolicy.tpRr || 1) : 0;
        const slRr = slMode === 'manual' ? Number(tpPolicy.slRr || 1) : 0;
        if (!tpPolicy.coverFeesInTp) return `${tpMode}:${tpRr}|${slMode}:${slRr}`;
        const fFlags = `${tpPolicy.coverSpread !== false ? 1 : 0}${tpPolicy.coverSlippage !== false ? 1 : 0}${tpPolicy.coverCommission !== false ? 1 : 0}${tpPolicy.coverSwap !== false ? 1 : 0}${tpPolicy.coverBeTp !== false ? 1 : 0}`;
        const fc = feeCtx && typeof feeCtx === 'object' ? `${fcNum(feeCtx.contractSize)},${fcNum(feeCtx.pipUnit)},${fcNum(feeCtx.spreadPips)},${fcNum(feeCtx.slippagePips)},${fcNum(feeCtx.commissionPerLot)},${fcNum(feeCtx.swapPerLotPerDay)},${fcNum(feeCtx.swapTzOffsetSec)}` : '';
        return `${tpMode}:${tpRr}|${slMode}:${slRr}|fc:${fFlags}:${fc}`;
    }
    const fcNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

    function buildKey({ stratName, codeHash, sym, res, broker, barCount, endMs, defs, inputs, tpPolicy, feeCtx }) {
        const sKey = String(stratName || '').trim().toLowerCase();
        const symBare = String(sym || '').trim().split(':').pop().toUpperCase();
        const rNorm = normRes(res);
        const brk = String(broker || '').trim().toUpperCase();
        const sigHash = extractSignalInputsHash(defs, inputs);
        const pKey = policyKey(tpPolicy, feeCtx);
        return `${sKey}|${codeHash || '0'}|${brk}|${symBare}|${rNorm}|${Number(barCount || 0)}|${Number(endMs || 0)}|${sigHash}|${pKey}`;
    }

    async function getQuickCacheSig(bc, sym, res, wantBroker) {
        const listFn = bc && (typeof bc.getCacheMeta === 'function' ? bc.getCacheMeta.bind(bc) : (typeof bc.listAllCaches === 'function' ? bc.listAllCaches.bind(bc) : null));
        if (!listFn) return null;
        try {
            const all = await listFn();
            const cleanFull = String(sym || '').trim().toUpperCase();
            const cleanBare = cleanFull.split(':').pop().trim();
            const candidates = [];
            for (const m of (all || [])) {
                if (!m || !(m.barCount > 0)) continue;
                const mSym = String(m.symbol || '').trim().toUpperCase();
                if (mSym === cleanFull || mSym.split(':').pop() === cleanBare) candidates.push(m);
            }
            if (!candidates.length) return null;
            const wantBrokerU = String(wantBroker || '').trim().toUpperCase();
            const brkList = wantBrokerU ? candidates.filter((m) => String(m.broker || '').trim().toUpperCase() === wantBrokerU) : [];
            const pool = brkList.length ? brkList : candidates;
            const wantResNorm = normRes(res);
            const exact = pool.find((m) => normRes(m.res) === wantResNorm);
            const base1m = pool.find((m) => normRes(m.res) === '1');
            const baseD = pool.find((m) => normRes(m.res) === 'D');
            const baseS = pool.find((m) => normRes(m.res) === '5S' || normRes(m.res) === '1S');
            const isWm = wantResNorm === 'W' || wantResNorm === 'M';
            const isSec = /^\d+S$/.test(wantResNorm);
            const base = /^\d+$/.test(wantResNorm) ? base1m : (isWm ? baseD : (isSec ? baseS : null));
            const pick = root.TVStrategyStreamLoader?.pickHigherCoverageCache
                ? root.TVStrategyStreamLoader.pickHigherCoverageCache(exact, base)
                : (exact || base);
            if (!pick) return null;
            return { broker: String(pick.broker || ''), barCount: Number(pick.barCount || 0), endMs: Number(pick.latestMs || 0) };
        } catch (_) {
            return null;
        }
    }

    function createRunCache(opts = {}) {
        const maxEntries = Math.max(1, Number(opts.maxEntries || 6));
        const maxTotalSignals = Math.max(10000, Number(opts.maxTotalSignals || 600000));
        const map = new Map();
        let totalSignals = 0;

        function get(key) {
            if (!key || !map.has(key)) return null;
            const val = map.get(key);
            map.delete(key);
            map.set(key, val);
            return val;
        }

        function set(key, entry) {
            if (!key || !entry || !Array.isArray(entry.signals)) return false;
            const sigCount = entry.signals.length;
            if (sigCount > maxTotalSignals) return false;
            if (map.has(key)) {
                totalSignals -= map.get(key).signals.length;
                map.delete(key);
            }
            map.set(key, entry);
            totalSignals += sigCount;
            while (map.size > maxEntries || totalSignals > maxTotalSignals) {
                const oldestKey = map.keys().next().value;
                if (oldestKey === undefined) break;
                totalSignals -= map.get(oldestKey).signals.length;
                map.delete(oldestKey);
            }
            return true;
        }

        function clear() { map.clear(); totalSignals = 0; }
        function stats() { return { entries: map.size, totalSignals, maxEntries, maxTotalSignals }; }
        return { get, set, clear, stats };
    }

    function mergeLiveTail(signals, seen, chartSignals, endMs, dedupKeyFn, maxLen = 250000) {
        const cutoff = Number(endMs || 0);
        if (!(cutoff > 0) || !Array.isArray(signals) || !seen || !Array.isArray(chartSignals) || !chartSignals.length) return 0;
        let added = 0;
        let needSort = false;
        let prevMax = signals.length ? Number(signals[signals.length - 1].time || 0) : 0;
        for (let i = 0; i < chartSignals.length; i++) {
            const sig = chartSignals[i];
            const t = Number(sig && sig.time || 0);
            if (!(t > cutoff)) continue;
            const dk = dedupKeyFn(sig);
            if (seen.has(dk)) continue;
            seen.add(dk);
            if (prevMax > 0 && t < prevMax) needSort = true;
            else prevMax = t;
            signals.push(sig);
            added++;
        }
        if (needSort) signals.sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
        const cap = Math.max(10000, Number(maxLen || 250000));
        while (signals.length > cap) {
            const drop = signals.shift();
            if (drop) seen.delete(dedupKeyFn(drop));
        }
        return added;
    }

    const defaultCache = createRunCache();
    const api = {
        fnv1a,
        isVisualOrSimOnlyInput,
        extractSignalInputsHash,
        policyKey,
        buildKey,
        getQuickCacheSig,
        createRunCache,
        mergeLiveTail,
        get: defaultCache.get,
        set: defaultCache.set,
        clear: defaultCache.clear,
        stats: defaultCache.stats,
    };
    if (root) root.TVStrategyRunCache = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
