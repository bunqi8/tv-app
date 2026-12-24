/**
 * Strategy Snapshot Fingerprint, Delta Gap Fetch & Overlap Verification
 * ---------------------------------------------------------------------
 * Pure math + bounded async gap recovery (`window.TVStrategySnapshotSync`).
 * Runs directly under `node --test` (zero DOM required for core math).
 * Guarantees:
 *   1. Pinned fee/spread/spec fingerprint (kills silent live bid/ask drift).
 *   2. Minimal delta fetch even after `TVBarCache` is deleted (`lastBarMs - warmup .. now`).
 *   3. Warmup-tail overlap verification + spanning open-chain preservation.
 *   4. Zero silent seam mixing between `HL` and `TV`.
 */
(function (root) {
    'use strict';

    const DAY_MS = 86400000;
    const WIDEN_DAYS = [0, 30, 90];

    function fnv1a(str) {
        const s = String(str || '');
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h.toString(36);
    }

    function num(v, fb = 0) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    }

    function resToMs(res) {
        const u = String(res || '5').trim().toUpperCase();
        if (/^(\d+)S$/.test(u)) return Math.max(1000, Number(RegExp.$1) * 1000);
        if (u === 'D' || u === '1D' || u === 'D1') return DAY_MS;
        if (u === 'W' || u === '1W' || u === 'W1') return 7 * DAY_MS;
        if (u === 'M' || u === '1M' || u === '1MO' || u === 'MN') return 30 * DAY_MS;
        const mins = Number(u);
        return (Number.isFinite(mins) && mins > 0) ? mins * 60000 : 300000;
    }

    function extractInputsSig(defs, inputs) {
        if (root.TVStrategyRunCache?.extractSignalInputsHash) return root.TVStrategyRunCache.extractSignalInputsHash(defs, inputs);
        return fnv1a(JSON.stringify(inputs || {}));
    }

    function buildFingerprint(ctx = {}) {
        const codeHash = ctx.codeHash || fnv1a(ctx.code || '');
        const inputsHash = ctx.inputsHash || extractInputsSig(ctx.defs, ctx.inputs);
        const tp = ctx.tpPolicy || {};
        const tpM = String(tp.tpMode || 'auto').toLowerCase() === 'manual' ? 'manual' : 'auto';
        const slM = tpM === 'manual' ? 'auto' : (String(tp.slMode || 'auto').toLowerCase() === 'manual' ? 'manual' : 'auto');
        const tpSig = `${tpM}:${tpM === 'manual' ? num(tp.tpRr, 1) : 0}|${slM}:${slM === 'manual' ? num(tp.slRr, 1) : 0}|cf:${tp.coverFeesInTp ? 1 : 0}${tp.coverSpread !== false ? 1 : 0}${tp.coverSlippage !== false ? 1 : 0}${tp.coverCommission !== false ? 1 : 0}${tp.coverSwap !== false ? 1 : 0}${tp.coverBeTp !== false ? 1 : 0}`;
        const chPol = ctx.chainPolicy || tp;
        const chainSig = `${chPol.allowConcurrentChains ? 'C' : 'S'}:${num(chPol.maxConcurrentChains, 0)}`;
        const sz = ctx.sizing || {};
        const feeSig = `L:${num(sz.fixedLots, 0.01)}|C:${num(sz.commissionPerLot, 0)}|Sp:${num(sz.spreadPips, 0)}|Sl:${num(sz.slippagePips, 0)}|Sw:${num(sz.swapPerLotPerDay, 0)}|Tz:${num(sz.swapTzOffsetSec, 0)}`;
        const sp = ctx.spec || {};
        const specSig = `${String(sp.source || 'inferred')}|cs:${num(sp.contractSize, 1)}|pu:${num(sp.pipUnit, 0.01)}|dg:${num(sp.digits, 2)}`;
        const bs = ctx.barSource || {};
        const barSrcSig = `${String(bs.broker || '').toUpperCase()}|${String(bs.sourceRes || bs.res || '').toUpperCase()}|${num(bs.anchorStartMs, 0)}`;
        const fullHash = fnv1a([codeHash, inputsHash, tpSig, chainSig, feeSig, specSig, barSrcSig].join('||'));
        return {
            fullHash,
            codeHash,
            inputsHash,
            tpSig,
            chainSig,
            feeSig,
            specSig,
            barSrcSig,
            pinnedFees: {
                fixedLots: num(sz.fixedLots, 0.01),
                commissionPerLot: num(sz.commissionPerLot, 0),
                spreadPips: num(sz.spreadPips, 0),
                slippagePips: num(sz.slippagePips, 0),
                swapPerLotPerDay: num(sz.swapPerLotPerDay, 0),
                swapTzOffsetSec: num(sz.swapTzOffsetSec, 0),
                contractSize: num(sp.contractSize, 1),
                pipUnit: num(sp.pipUnit, 0.01),
                digits: num(sp.digits, 2),
                specSource: String(sp.source || 'inferred'),
            },
        };
    }

    function normTpSigForDiff(sig) {
        const parts = String(sig || '').split('|');
        const nPart = (p) => { const [m, r] = String(p || 'auto:0').split(':'); return m === 'manual' ? `manual:${num(r, 1)}` : 'auto:0'; };
        return `${nPart(parts[0])}|${nPart(parts[1])}|${parts[2] || 'cf:011111'}`;
    }

    function diffFingerprints(saved, current) {
        if (!saved || !current) return { changed: false, reasons: [] };
        if (saved.fullHash && saved.fullHash === current.fullHash) return { changed: false, reasons: [] };
        const reasons = [];
        if (saved.codeHash !== current.codeHash) reasons.push('code');
        if (saved.inputsHash !== current.inputsHash) reasons.push('inputs');
        if (normTpSigForDiff(saved.tpSig) !== normTpSigForDiff(current.tpSig)) reasons.push('tp_policy');
        if (saved.chainSig !== current.chainSig) reasons.push('chain_policy');
        if (saved.feeSig !== current.feeSig) reasons.push('fees');
        if (saved.specSig !== current.specSig) reasons.push('broker_spec');
        if (saved.barSrcSig !== current.barSrcSig) reasons.push('bar_source');
        return { changed: reasons.length > 0, reasons };
    }

    function computeDeltaWindow({ lastBarMs, res = '5', recommendedBars = 200, nowMs = Date.now(), widenStage = 0 } = {}) {
        const lastMs = num(lastBarMs, 0);
        const now = Math.max(lastMs, num(nowMs, Date.now()));
        const barMs = resToMs(res);
        const rec = Math.max(50, Math.min(5000, Math.ceil(num(recommendedBars, 200))));
        // Pad warmup by 1.5x for weekends/holidays/session gaps
        const baseWarmupMs = Math.max(rec * barMs * 1.5, 2 * DAY_MS);
        const stage = Math.max(0, Math.min(WIDEN_DAYS.length - 1, Math.floor(num(widenStage, 0))));
        const extraMs = WIDEN_DAYS[stage] > 0 ? WIDEN_DAYS[stage] * DAY_MS : 0;
        const warmupMs = Math.max(baseWarmupMs, extraMs);
        const fromMs = lastMs > 0 ? Math.max(0, Math.floor(lastMs - warmupMs)) : Math.max(0, Math.floor(now - warmupMs));
        const toMs = Math.floor(now);
        const estBars = Math.max(10, Math.ceil((toMs - fromMs) / barMs));
        return {
            fromMs,
            toMs,
            fromSec: Math.floor(fromMs / 1000),
            toSec: Math.ceil(toMs / 1000),
            warmupBars: rec,
            widenStage: stage,
            widenDays: WIDEN_DAYS[stage],
            estimatedBars: Math.min(100000, estBars),
        };
    }

    function defaultDedupKey(sig) {
        if (!sig) return '';
        const cid = String(sig.chainId || '').trim();
        const isLegacy = Boolean(cid && /^[A-Z]{1,6}\d+$/i.test(cid));
        return (cid && !isLegacy) ? `${sig.time}|${sig.action}|${cid}|${sig.tag || ''}` : `${sig.time}|${sig.action}|${sig.tag || ''}`;
    }

    function isSpanningAction(act) {
        const a = String(act || '').toUpperCase().trim();
        return a === 'UPDATE_SL' || a === 'MODIFY_SL' || a === 'UPDATE_TP' || a === 'MODIFY_TP' || a === 'UPDATE_LEVEL' || a === 'MODIFY' || a === 'CLOSE' || a === 'EXIT' || a === 'CLOSE_LEG' || a === 'EXIT_LEG' || a === 'CLOSE_CHAIN' || a === 'CANCEL_CHAIN';
    }

    function verifyOverlapAndMerge({ savedSignals = [], deltaSignals = [], overlapStartMs = 0, verifyStartMs = 0, cutoffMs = 0, dedupKeyFn = null, priceTol = 1e-4 } = {}) {
        const dkFn = typeof dedupKeyFn === 'function' ? dedupKeyFn : defaultDedupKey;
        const cut = num(cutoffMs, 0);
        const ovStart = Math.max(num(overlapStartMs, 0), num(verifyStartMs, 0));
        if (!(cut > 0)) return { ok: false, reason: 'invalid_cutoff', matchedOverlap: 0, mismatchCount: 0, samples: [], merged: savedSignals.slice(), addedCount: 0 };

        const savedOv = new Map();
        const deltaOv = new Map();
        const baseKept = [];
        const seenMerged = new Set();

        for (let i = 0; i < savedSignals.length; i++) {
            const s = savedSignals[i];
            if (!s) continue;
            const t = num(s.time, 0);
            if (t <= cut) {
                baseKept.push(s);
                seenMerged.add(dkFn(s));
                if (t >= ovStart) savedOv.set(dkFn(s), s);
            }
        }
        const tailFresh = [];
        for (let i = 0; i < deltaSignals.length; i++) {
            const s = deltaSignals[i];
            if (!s) continue;
            const t = num(s.time, 0);
            if (t >= ovStart && t <= cut) deltaOv.set(dkFn(s), s);
            else if (t > cut) tailFresh.push(s);
        }

        let matched = 0, mismatches = 0;
        const samples = [];
        // Compare saved overlap signals against delta overlap signals (skip edge bar at exact ovStart)
        for (const [k, sv] of savedOv.entries()) {
            const dv = deltaOv.get(k);
            if (!dv) {
                if (num(sv.time, 0) > ovStart) {
                    mismatches++;
                    if (samples.length < 4) samples.push({ kind: 'missing_in_delta', time: sv.time, action: sv.action, chainId: sv.chainId });
                }
                continue;
            }
            const dp = Math.abs(num(sv.price, 0) - num(dv.price, 0));
            const tol = Math.max(priceTol, Math.abs(num(sv.price, 0)) * 1e-6);
            if (dp > tol) {
                mismatches++;
                if (samples.length < 4) samples.push({ kind: 'price_diff', time: sv.time, action: sv.action, saved: sv.price, delta: dv.price });
            } else {
                matched++;
            }
        }
        // Extra signals emitted in delta inside the verified interior overlap
        const firstMatchedMs = matched > 0 ? ovStart : cut;
        if (savedOv.size > 0) {
            for (const [k, dv] of deltaOv.entries()) {
                if (!savedOv.has(k) && num(dv.time, 0) > firstMatchedMs) {
                    mismatches++;
                    if (samples.length < 4) samples.push({ kind: 'extra_in_delta', time: dv.time, action: dv.action, chainId: dv.chainId });
                }
            }
        }
        if (mismatches > 0) {
            return { ok: false, reason: 'overlap_mismatch', matchedOverlap: matched, mismatchCount: mismatches, samples, merged: savedSignals.slice(), addedCount: 0 };
        }
        // Append strictly post-cutoff signals (spanning open chains match by deterministic chainId automatically)
        let addedCount = 0;
        for (let i = 0; i < tailFresh.length; i++) {
            const s = tailFresh[i];
            const k = dkFn(s);
            if (seenMerged.has(k)) continue;
            seenMerged.add(k);
            baseKept.push(s);
            addedCount++;
        }
        if (addedCount > 0) baseKept.sort((a, b) => num(a.time, 0) - num(b.time, 0));
        return {
            ok: true,
            reason: '',
            matchedOverlap: matched,
            mismatchCount: 0,
            samples: [],
            merged: baseKept,
            addedCount,
            spanningCount: tailFresh.filter((s) => isSpanningAction(s.action)).length,
        };
    }

    function normalizeBarsMs(rawBars) {
        if (!Array.isArray(rawBars) || !rawBars.length) return [];
        const byT = new Map();
        for (let i = 0; i < rawBars.length; i++) {
            const b = rawBars[i];
            if (!b) continue;
            const rt = num(b.time ?? b.t, 0);
            if (!(rt > 0)) continue;
            const tMs = rt < 1e10 ? Math.floor(rt * 1000) : Math.floor(rt);
            byT.set(tMs, {
                time: tMs,
                open: num(b.open ?? b.o, 0),
                high: num(b.high ?? b.h, 0),
                low: num(b.low ?? b.l, 0),
                close: num(b.close ?? b.c, 0),
                volume: num(b.volume ?? b.v, 0),
            });
        }
        return Array.from(byT.values()).sort((a, b) => a.time - b.time);
    }

    function withTimeout(promise, ms = 12000) {
        let timer = null;
        return Promise.race([
            promise,
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); }),
        ]).finally(() => { if (timer) clearTimeout(timer); });
    }

    async function fetchDeltaBars({ symbol, res = '5', sourceRes = '', broker = '', fromSec, toSec, estimatedBars = 1000, timeoutMs = 12000 } = {}) {
        const sym = String(symbol || '').trim();
        if (!sym || !(toSec > fromSec)) return { ok: false, source: 'none', bars: [], reason: 'invalid_range' };
        const isFyers = /^(NSE|BSE|MCX):/i.test(sym) || /-(INDEX|EQ|FUT)$/i.test(sym);
        const srcLower = String(sourceRes || '').toLowerCase();
        const aggFrom1m = /from\s*1m\b/.test(srcLower) || (srcLower === '1' && String(res) !== '1');
        const aggFromD = /from\s*(?:1d|d)\b/.test(srcLower) || (srcLower === 'd' && /^(w|m)$/i.test(String(res)));
        const readRes = aggFrom1m ? '1' : (aggFromD ? 'D' : res);
        const aggArg = aggFrom1m ? Number(String(res).replace(/m$/i, '')) : (aggFromD ? String(res).toUpperCase() : 0);

        // 1. Fast path: TVBarCache using the EXACT SAME base resolution (`1m -> 5m` if snapshot used `5m from 1m`)
        try {
            const bc = root.TVBarCache;
            if (bc && typeof bc.readBars === 'function') {
                const cacheSym = isFyers ? sym : sym.split(':').pop().trim();
                const rd = await bc.readBars(broker || (isFyers ? 'FYERS' : ''), cacheSym, readRes, fromSec, toSec, { touch: false });
                let norm = normalizeBarsMs(rd && rd.bars);
                if (norm.length && aggArg && root.TVStrategyStreamLoader?.aggregateBars) {
                    norm = root.TVStrategyStreamLoader.aggregateBars(norm, aggArg, { symbol: sym });
                }
                const barMs = resToMs(res);
                const breakTolMs = Math.max(barMs * 8, resToMs(res) < DAY_MS ? 4 * 3600000 : 3 * DAY_MS);
                if (norm.length && (rd?.covered || norm[0].time <= (fromSec * 1000) + breakTolMs)) {
                    return { ok: true, source: aggArg ? `cache(${readRes}→${res})` : 'cache', bars: norm, reason: '' };
                }
            }
        } catch (_) {}

        // 2. Broker delta fallback (used when TVBarCache was deleted or lacks the slice)
        if (isFyers && root.FyersAPI) {
            try {
                const fn = root.FyersAPI.getDeepHistory || root.FyersAPI.getHistory;
                if (typeof fn === 'function') {
                    const out = await withTimeout(fn.call(root.FyersAPI, sym, res, fromSec, toSec), timeoutMs);
                    const bars = normalizeBarsMs(Array.isArray(out) ? out : (out && out.data));
                    if (bars.length) return { ok: true, source: 'fyers', bars, reason: '' };
                }
            } catch (e) {
                return { ok: false, source: 'fyers', bars: [], reason: String(e?.message || 'fyers_error') };
            }
        } else if (!isFyers && root.MT5API && typeof root.MT5API.fetchBars === 'function') {
            try {
                const cleanSym = sym.split(':').pop().trim();
                const cnt = Math.min(20000, Math.max(500, estimatedBars + 50));
                const wantBrk = String(broker || '').trim().toUpperCase();
                const mt5AccId = wantBrk.startsWith('MT5@')
                    ? (root.TVRangeCacheMath?.findMt5AccountIdForBroker?.(root.MT5API.accounts, wantBrk) || ((root.MT5API.accounts || []).find((a) => a?.id && String(a.server || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === wantBrk.slice(4).replace(/[^A-Z0-9]+/g, ''))?.id || null))
                    : null;
                if (wantBrk.startsWith('MT5@') && !mt5AccId) return { ok: false, source: 'mt5', bars: [], reason: `server_offline:${wantBrk}` };
                const out = await withTimeout(root.MT5API.fetchBars(cleanSym, res, fromSec, toSec, cnt, mt5AccId), timeoutMs);
                const bars = normalizeBarsMs(Array.isArray(out) ? out : (out && out.bars));
                if (bars.length) return { ok: true, source: 'mt5', bars, reason: '' };
            } catch (e) {
                return { ok: false, source: 'mt5', bars: [], reason: String(e?.message || 'mt5_error') };
            }
        }
        return { ok: false, source: 'none', bars: [], reason: 'offline_or_no_data' };
    }

    function renderStatusChipHtml(meta, opts = {}) {
        if (!meta) return '';
        const st = String(meta.syncState || 'synced').toLowerCase();
        const sz = root.TVStrategySnapshotStore?.formatBytes ? root.TVStrategySnapshotStore.formatBytes(meta.sizeBytes || 0) : '';
        const srcBadge = meta.signalSource === 'tv_chart' ? 'TV' : 'HL';
        const palette = {
            synced: ['rgba(8,153,129,0.12)', '#047857', 'rgba(8,153,129,0.32)', '● Saved'],
            catching_up: ['rgba(37,99,235,0.12)', '#1d4ed8', 'rgba(37,99,235,0.32)', '↻ Catching up…'],
            fetching_gap: ['rgba(37,99,235,0.12)', '#1d4ed8', 'rgba(37,99,235,0.32)', '↓ Fetching gap…'],
            modified: ['rgba(217,119,6,0.14)', '#b45309', 'rgba(217,119,6,0.38)', '⚠ Modified · Rerun'],
            deep_warmup: ['rgba(217,119,6,0.14)', '#b45309', 'rgba(217,119,6,0.38)', '⚠ Deep history needed'],
            offline: ['rgba(100,116,139,0.14)', '#475569', 'rgba(100,116,139,0.3)', '○ Offline · Frozen'],
            cap_reached: ['rgba(220,38,38,0.12)', '#b91c1c', 'rgba(220,38,38,0.34)', '⚠ Cap reached'],
        };
        const [bg, fg, bd, lbl] = palette[st] || palette.synced;
        const extra = opts.label || (sz ? `${lbl} · ${sz}` : lbl);
        const title = meta.syncNote || `Persistent ${srcBadge} snapshot (${Number(meta.signalCount || 0).toLocaleString()} signals · ${sz || '0 B'})`;
        return `<span class="tv-pst-pill" data-snap-chip="${srcBadge}" style="background:${bg};color:${fg};border-color:${bd};" title="${String(title).replace(/"/g, '&quot;')}">${extra}</span>`;
    }

    function renderLedgerCardsHtml({ hlMeta = null, tvMeta = null, activeSource = 'headless', curSym = '$', isRunning = false } = {}) {
        const fmt = (v) => {
            const n = Number(v);
            if (!Number.isFinite(n)) return '—';
            const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
            return `${n < 0 ? '−' : ''}${curSym}${abs}`;
        };
        const fmtSz = (b) => root.TVStrategySnapshotStore?.formatBytes ? root.TVStrategySnapshotStore.formatBytes(b || 0) : '';
        const card = (src, title, meta, actionsHtml) => {
            const isAct = activeSource === src;
            const eq = meta?.summary?.endingEquity;
            const posCnt = Number(meta?.summary?.openPosCount || 0);
            const sigs = Number(meta?.signalCount || 0);
            const chip = meta ? renderStatusChipHtml(meta, { label: meta.syncState === 'synced' ? `● Saved · ${fmtSz(meta.sizeBytes)}` : undefined })
                : `<span class="tv-pst-pill" style="opacity:.75;">Empty · Click to run</span>`;
            const srvLbl = root.TVStrategySnapshotStore?.shortBrokerDisplay ? root.TVStrategySnapshotStore.shortBrokerDisplay(meta?.broker || meta?.barSource?.broker || '') : '';
            const srcNote = meta?.barSource?.sourceRes || '';
            const metaBits = meta
                ? [srvLbl, srcNote && src === 'headless' ? srcNote : '', `${sigs.toLocaleString()} sigs`, posCnt ? `${posCnt} open` : ''].filter(Boolean).join(' · ')
                : (src === 'headless' ? 'All Cached + delta catch-up' : 'TradingView plotted study signals');
            const sub = metaBits;
            return `<div class="tvsp-lcard${isAct ? ' is-act' : ''}${src === 'tv_chart' ? ' is-tv' : ' is-hl'}" data-src="${src}" role="button" tabindex="0">
                <div class="tvsp-ltop">
                    <span class="tvsp-ltit"><span class="tvsp-ldot"></span>${title}${isAct ? '<span class="tvsp-ltag">ACTIVE</span>' : ''}</span>
                    <span class="tvsp-leq">${eq != null ? fmt(eq) : '—'}</span>
                </div>
                <div class="tvsp-lmid">${chip}<span class="tvsp-lsub">${sub}</span></div>
                <div class="tvsp-lacts">${actionsHtml}</div>
            </div>`;
        };
        const hlActs = `<button type="button" class="tvsp-btn sm" data-lcard-act="catch-up"${isRunning ? ' disabled' : ''}>↻ Catch Up</button><button type="button" class="tvsp-btn sm" data-lcard-act="full-rerun"${isRunning ? ' disabled' : ''}>↻ Full Rerun</button>${hlMeta ? '<button type="button" class="tvsp-btn sm danger" data-lcard-act="clear-hl" title="Clear Headless ledger only">Clear</button>' : ''}`;
        const tvActs = `<button type="button" class="tvsp-btn sm" data-lcard-act="grab-tv">Grab Chart</button>${tvMeta ? '<button type="button" class="tvsp-btn sm danger" data-lcard-act="clear-tv" title="Clear TV Chart ledger only">Clear</button>' : ''}`;
        return `<div class="tvsp-lgrid">${card('headless', 'Headless (HL)', hlMeta, hlActs)}${card('tv_chart', 'TV Chart (TV)', tvMeta, tvActs)}</div>`;
    }

    const api = {
        fnv1a,
        resToMs,
        buildFingerprint,
        diffFingerprints,
        computeDeltaWindow,
        verifyOverlapAndMerge,
        normalizeBarsMs,
        fetchDeltaBars,
        renderStatusChipHtml,
        renderLedgerCardsHtml,
    };
    if (root) root.TVStrategySnapshotSync = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
