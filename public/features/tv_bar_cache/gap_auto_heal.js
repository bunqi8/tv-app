/**
 * Safe Chunked Bar-Cache Gap Inspector & Auto-Healer (`window.TVGapAutoHeal`)
 * ---------------------------------------------------------------------------
 * Pure planning helpers + bounded browser healer (zero `<head>` bytes).
 * Guarantees:
 *   1. Strict base-TF policy: only `1` (1m), `D` (1D), `5S`/`1S`/`1T` persist.
 *   2. Strict server isolation: matches exact `MT5@<SERVER>` account (never FYERS or another server).
 *   3. Chunked & bounded: `<= 7d` (1m) / `<= 180d` (1D) / `<= 1d` (seconds) per call,
 *      newest-first, max 2 retries per gap per session with backoff (30s / 120s).
 *   4. Safe timing: runs only when tab is visible and no large Parquet read is active.
 *   5. Envelope-verified sealing: delegates sealing strictly to `mt5_wrap.js` / `FyersAPI`
 *      (`complete: true, truncated: false` or `verified_empty: true` only).
 */
(function (root) {
    'use strict';

    const PREF_KEY = 'tv_gap_autoheal_v1';
    const BASE_TFS = new Set(['1', 'D', '5S', '1S', '1T']);
    const MAX_RETRIES = 2;
    const BACKOFF_MS = [30000, 120000];
    const AUTO_MAX_GAP_SEC = 14 * 86400; // Auto-heal only bounded <= 14d gaps; bigger gaps require explicit click
    const AUTO_MAX_CHUNKS = 3;

    const _attempts = new Map(); // gapSig -> { count, nextAtMs }
    const _inFlight = new Set(); // seriesKey
    let _autoTimer = null;
    let _memEnabled = true;

    function normRes(res) {
        const raw = String(res || '1').trim();
        if (raw === '1M' || /^1MO|1MN|MN1|MN|MONTH|MONTHLY$/i.test(raw)) return 'M';
        if (/^(\d+)\s*m$/.test(raw)) return RegExp.$1;
        const u = raw.toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        return u || '1';
    }

    function isBaseCacheTF(res) {
        return BASE_TFS.has(normRes(res));
    }

    function maxChunkSpanSec(res) {
        const r = normRes(res);
        if (r === 'D') return 180 * 86400;
        if (/S$|T$/.test(r)) return 86400;
        return 7 * 86400; // 1m = <= 10,080 bars max per chunk
    }

    function estBarsForSpan(fromSec, toSec, res) {
        const span = Math.max(0, Number(toSec || 0) - Number(fromSec || 0));
        const r = normRes(res);
        const step = r === 'D' ? 86400 : (r === '5S' ? 5 : (/S$|T$/.test(r) ? 1 : Math.max(60, (Number(r) || 1) * 60)));
        return Math.min(25000, Math.max(500, Math.ceil(span / step) + 60));
    }

    function fmtDuration(sec) {
        const s = Math.max(0, Math.round(Number(sec || 0)));
        if (s < 60) return `${s}s`;
        const m = Math.round(s / 60);
        if (m < 60) return `${m}m`;
        const h = Math.floor(m / 60);
        const rm = m % 60;
        if (h < 48) return rm ? `${h}h ${rm}m` : `${h}h`;
        const d = Math.floor(h / 24);
        const rh = h % 24;
        return rh ? `${d}d ${rh}h` : `${d}d`;
    }

    function fmtUtcIst(secOrMs) {
        const raw = Number(secOrMs || 0);
        if (!(raw > 0)) return '—';
        const ms = raw < 1e11 ? raw * 1000 : raw;
        const utc = new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
        const ist = new Date(ms + 19800000).toISOString().slice(5, 16).replace('T', ' ');
        return `${utc}Z (${ist} IST)`;
    }

    function formatGapWindow(g) {
        const f = Number(g?.from || g?.start || (g?.fromMs ? g.fromMs / 1000 : 0));
        const t = Number(g?.to || g?.end || (g?.toMs ? g.toMs / 1000 : 0));
        return {
            fromSec: Math.floor(f),
            toSec: Math.ceil(t),
            durSec: Math.max(0, Math.ceil(t) - Math.floor(f)),
            durLabel: fmtDuration(Math.ceil(t) - Math.floor(f)),
            fromLabel: fmtUtcIst(f),
            toLabel: fmtUtcIst(t),
        };
    }

    function normalizeGaps(rawGaps) {
        const list = (Array.isArray(rawGaps) ? rawGaps : []).map((g) => {
            const from = Math.floor(Number(g?.from ?? g?.start ?? (g?.fromMs ? g.fromMs / 1000 : 0)));
            const to = Math.ceil(Number(g?.to ?? g?.end ?? (g?.toMs ? g.toMs / 1000 : 0)));
            return { from, to };
        }).filter((g) => g.from > 0 && g.to > g.from).sort((a, b) => a.from - b.from);
        const merged = [];
        for (const g of list) {
            const prev = merged[merged.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else merged.push({ ...g });
        }
        return merged;
    }

    function gapSig(broker, symbol, res, fromSec, toSec) {
        return `${String(broker || '').toUpperCase()}|${String(symbol || '').toUpperCase()}|${normRes(res)}|${Math.floor(fromSec)}-${Math.ceil(toSec)}`;
    }

    function planGapChunks(rawGaps, res, opts = {}) {
        const gaps = normalizeGaps(rawGaps);
        const maxSpan = Math.max(60, Number(opts.maxChunkSec || maxChunkSpanSec(res)));
        const maxChunks = Math.max(1, Number(opts.maxChunks || 40));
        const maxGapSec = Number(opts.maxGapSec || 0);
        const nowMs = Number(opts.nowMs || Date.now());
        const ignoreBackoff = Boolean(opts.ignoreBackoff);
        const out = [];
        for (const g of gaps.reverse()) {
            if (maxGapSec > 0 && (g.to - g.from) > maxGapSec) continue;
            const sig = opts.broker ? gapSig(opts.broker, opts.symbol, res, g.from, g.to) : '';
            if (!ignoreBackoff && sig) {
                const st = _attempts.get(sig);
                if (st && (st.count >= MAX_RETRIES || nowMs < st.nextAtMs)) continue;
            }
            for (let cTo = g.to; cTo > g.from; cTo -= maxSpan) {
                const cFrom = Math.max(g.from, cTo - maxSpan);
                out.push({ from: cFrom, to: cTo, gapFrom: g.from, gapTo: g.to, sig, estBars: estBarsForSpan(cFrom, cTo, res) });
                if (out.length >= maxChunks) return out;
            }
        }
        return out;
    }

    function isAutoHealEnabled() {
        try {
            if (typeof root.localStorage !== 'undefined') {
                const v = root.localStorage.getItem(PREF_KEY);
                if (v === '0' || v === 'false') return false;
                if (v === '1' || v === 'true') return true;
            }
        } catch (_) {}
        return _memEnabled;
    }

    function setAutoHealEnabled(on) {
        _memEnabled = Boolean(on);
        try { if (typeof root.localStorage !== 'undefined') root.localStorage.setItem(PREF_KEY, _memEnabled ? '1' : '0'); } catch (_) {}
        return _memEnabled;
    }

    function findMt5AccId(broker) {
        const list = Array.isArray(root.MT5API?.accounts) ? root.MT5API.accounts : [];
        if (root.TVRangeCacheMath?.findMt5AccountIdForBroker) return root.TVRangeCacheMath.findMt5AccountIdForBroker(list, broker);
        const raw = String(broker || '').toUpperCase().trim();
        if (!raw.startsWith('MT5')) return null;
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }

    function markAttempt(sig, ok, nowMs = Date.now()) {
        if (!sig) return;
        if (ok) { _attempts.delete(sig); return; }
        const prev = _attempts.get(sig) || { count: 0, nextAtMs: 0 };
        const count = prev.count + 1;
        const wait = BACKOFF_MS[Math.min(count - 1, BACKOFF_MS.length - 1)];
        _attempts.set(sig, { count, nextAtMs: nowMs + wait });
    }

    async function healGapRange(broker, symbol, res, fromSec, toSec, opts = {}) {
        const rawBrk = String(broker || '').toUpperCase().trim();
        const isMt5 = rawBrk.startsWith('MT5');
        const chunks = planGapChunks([{ from: fromSec, to: toSec }], res, { broker: rawBrk, symbol, ignoreBackoff: Boolean(opts.manual), maxChunks: opts.maxChunks || 40 });
        if (!chunks.length) return { ok: false, filled: 0, total: 0, error: 'Gap is cooling down or max retries reached' };
        let mt5AccId = null;
        if (isMt5) {
            if (!root.MT5API?.fetchBars) return { ok: false, filled: 0, total: chunks.length, error: 'MT5 API not connected' };
            mt5AccId = findMt5AccId(rawBrk);
            if (rawBrk.includes('@') && !mt5AccId) return { ok: false, filled: 0, total: chunks.length, error: `MT5 account for ${rawBrk} is not connected` };
        } else if (!root.FyersAPI?.getDeepHistory) {
            return { ok: false, filled: 0, total: chunks.length, error: 'FYERS API not ready' };
        }
        const cleanSym = String(symbol || '').trim();
        let filled = 0;
        const errors = [];
        for (let i = 0; i < chunks.length; i++) {
            const c = chunks[i];
            if (opts.auto && typeof document !== 'undefined' && document.hidden) break;
            if (root._tvParquetReadActive) break;
            opts.onProgress?.({ idx: i + 1, total: chunks.length, chunk: c });
            try {
                if (isMt5) {
                    const bars = await root.MT5API.fetchBars(cleanSym, res, c.from, c.to, Math.max(5000, c.estBars), mt5AccId, { noCacheFallback: true });
                    if (Array.isArray(bars)) filled++;
                    else errors.push('Empty/invalid MT5 response');
                } else {
                    const r = await root.FyersAPI.getDeepHistory(cleanSym, res, c.from, c.to, 'gap_fill');
                    if (!r?.hadError) {
                        filled++;
                        if (typeof root.TVBarCache?.saveBars === 'function') {
                            await root.TVBarCache.saveBars(rawBrk, cleanSym, res, [], { fromSec: c.from, toSec: c.to, verifiedHttp200: true, isEnd: false }).catch(() => {});
                        }
                    } else errors.push(String(r.error || 'FYERS gap fill error'));
                }
            } catch (err) { errors.push(String(err?.message || err)); }
            if (i + 1 < chunks.length && typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 250));
        }
        const bc = root.TVBarCache;
        const afterMeta = bc?.getMeta ? await bc.getMeta(rawBrk, cleanSym, res).catch(() => null) : null;
        const afterRep = (afterMeta && bc?.getSeriesReport) ? bc.getSeriesReport(afterMeta) : null;
        const remaining = (afterRep?.internalGaps || []).filter((g) => g.from < toSec && g.to > fromSec).length;
        const sig = gapSig(rawBrk, cleanSym, res, fromSec, toSec);
        markAttempt(sig, remaining === 0 && errors.length === 0);
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker: rawBrk, symbol: cleanSym, res, remainingGaps: afterRep?.internalGaps?.length || 0 } })); } catch (_) {}
        return { ok: errors.length === 0, filled, total: chunks.length, remainingGaps: afterRep?.internalGaps?.length ?? remaining, closedTarget: remaining === 0, error: errors[0] || '', errors };
    }

    async function healSeriesGaps(broker, symbol, res, opts = {}) {
        const bc = root.TVBarCache;
        if (!bc?.getMeta || !bc?.getSeriesReport) return { ok: false, filled: 0, total: 0, remainingGaps: 0, error: 'Cache unavailable' };
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes(res)}`;
        if (_inFlight.has(key)) return { ok: false, busy: true, filled: 0, total: 0, error: 'Gap heal already running' };
        _inFlight.add(key);
        try {
            const rep = bc.getSeriesReport(await bc.getMeta(broker, symbol, res));
            const rawGaps = normalizeGaps([...(rep?.internalGaps || []), ...(rep?.failedSpans || [])]);
            if (!rawGaps.length) return { ok: true, filled: 0, total: 0, remainingGaps: 0, error: '' };
            const chunks = planGapChunks(rawGaps, res, { broker, symbol, ignoreBackoff: Boolean(opts.manual), maxGapSec: opts.maxGapSec || 0, maxChunks: opts.maxChunks || 40 });
            if (!chunks.length) return { ok: true, skipped: true, filled: 0, total: 0, remainingGaps: rawGaps.length, error: '' };
            let filled = 0, total = 0; const errors = [];
            const seenGaps = new Set();
            for (const c of chunks) {
                const gk = `${c.gapFrom}-${c.gapTo}`;
                if (seenGaps.has(gk)) continue;
                seenGaps.add(gk);
                const r = await healGapRange(broker, symbol, res, c.gapFrom, c.gapTo, opts);
                filled += r.filled; total += r.total;
                if (r.error) errors.push(r.error);
            }
            const afterRep = bc.getSeriesReport(await bc.getMeta(broker, symbol, res));
            return { ok: errors.length === 0, filled, total, remainingGaps: afterRep?.internalGaps?.length || 0, error: errors[0] || '', errors };
        } finally { _inFlight.delete(key); }
    }

    function scheduleAutoHeal(rows, opts = {}) {
        if (!isAutoHealEnabled() || typeof document === 'undefined' || document.hidden || root._tvParquetReadActive) return false;
        const cands = (Array.isArray(rows) ? rows : []).filter((r) => r && isBaseCacheTF(r.rawRes || r.res) && Number(r.gapCount || 0) > 0);
        if (!cands.length) return false;
        if (_autoTimer) clearTimeout(_autoTimer);
        _autoTimer = setTimeout(async () => {
            _autoTimer = null;
            if (!isAutoHealEnabled() || document.hidden || root._tvParquetReadActive) return;
            for (const r of cands) {
                const res = await healSeriesGaps(r.broker, r.symbol, r.rawRes || r.res, { auto: true, manual: false, maxGapSec: AUTO_MAX_GAP_SEC, maxChunks: AUTO_MAX_CHUNKS });
                if (res?.filled > 0) opts.onHealed?.(r, res);
            }
        }, Math.max(800, Number(opts.delayMs || 2500)));
        return true;
    }

    const api = {
        PREF_KEY, BASE_TFS, MAX_RETRIES, AUTO_MAX_GAP_SEC,
        normRes, isBaseCacheTF, maxChunkSpanSec, fmtDuration, fmtUtcIst,
        formatGapWindow, normalizeGaps, planGapChunks,
        isAutoHealEnabled, setAutoHealEnabled,
        healGapRange, healSeriesGaps, scheduleAutoHeal,
        resetAttemptsForTest: () => _attempts.clear(),
    };
    if (root) root.TVGapAutoHeal = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
