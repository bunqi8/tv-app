/**
 * Live Chart Gap Self-Healing Module (`window.TVLiveGapHeal`)
 * ---------------------------------------------------------------------------
 * Guarantees reconnect/wake candles always match authoritative broker server
 * OHLCV without leaving missing bars, truncated mid-drop bars, or floating
 * single-minute bars stitched across an unhealed outage.
 *
 * Strictly O(1) bounded memory and zero localStorage writes.
 */
(function (global) {
    'use strict';

    const MAX_TRACKED_KEYS = 24;
    const MAX_HEALED_BREAK_SIGS = 32;
    const RETRY_DELAYS_MS = [2500, 5000, 10000, 20000];
    const RESET_COOLDOWN_MS = 8000;
    const FORCE_FRESH_TTL_MS = 15000;
    const MAX_RECENT_TAIL_SCAN = 24;
    const MAX_GAP_FOR_BACKFILL_BARS = 5000;
    const MAX_EMPTY_RETRIES_BEFORE_RESET = 2;

    const _pendingByKey = new Map();
    const _forceFreshBySymRes = new Map();
    const _healedBreakSigs = new Map();
    let _retryTimer = null;
    let _lastResetAt = 0;

    function _boundSet(map, key, value, maxSize) {
        map.delete(key);
        map.set(key, value);
        while (map.size > maxSize) {
            const oldest = map.keys().next().value;
            if (oldest === undefined) break;
            map.delete(oldest);
        }
    }

    function _cleanSym(sym) {
        return String(sym || '').split(':').pop().toUpperCase().trim();
    }

    function resolutionToMs(res) {
        const r = String(res || '').toUpperCase().trim();
        if (r === 'D' || r === '1D') return 86400 * 1000;
        if (r === 'W' || r === '1W') return 7 * 86400 * 1000;
        if (r === 'M' || r === '1M') return 30 * 86400 * 1000;
        if (r.endsWith('T')) return 0;
        if (r.endsWith('S')) return Math.max(1, parseInt(r, 10) || 1) * 1000;
        const m = parseInt(r, 10);
        return (!isNaN(m) && m > 0) ? m * 60 * 1000 : 5 * 60 * 1000;
    }

    function _syncGlobalPendingMirror() {
        const out = {};
        _pendingByKey.forEach((v, k) => { out[k] = v; });
        global._tvPendingGapHeal = out;
    }

    function markPending(unifiedKey, cacheKey, info = {}) {
        const prev = _pendingByKey.get(unifiedKey) || _pendingByKey.get(cacheKey) || null;
        const now = Date.now();
        const entry = {
            fromMs: Number(info.fromMs || prev?.fromMs || 0),
            toMs: Number(info.toMs || prev?.toMs || 0),
            symbol: _cleanSym(info.symbol || prev?.symbol || unifiedKey.split('_')[0]),
            resolution: String(info.resolution || prev?.resolution || unifiedKey.split('_').pop() || '1'),
            reason: String(info.reason || prev?.reason || 'gap_fetch_failed'),
            attempts: Number(info.attempts != null ? info.attempts : ((prev?.attempts || 0) + 1)),
            failedAt: now,
            firstFailedAt: Number(prev?.firstFailedAt || now),
        };
        if (unifiedKey) _boundSet(_pendingByKey, unifiedKey, entry, MAX_TRACKED_KEYS);
        if (cacheKey && cacheKey !== unifiedKey) _boundSet(_pendingByKey, cacheKey, entry, MAX_TRACKED_KEYS);
        _syncGlobalPendingMirror();
        return entry;
    }

    function clearPending(unifiedKey, cacheKey) {
        let removed = false;
        if (unifiedKey && _pendingByKey.delete(unifiedKey)) removed = true;
        if (cacheKey && _pendingByKey.delete(cacheKey)) removed = true;
        if (unifiedKey) {
            const suffix = `_${unifiedKey}`;
            for (const k of Array.from(_pendingByKey.keys())) {
                if (k.endsWith(suffix)) { _pendingByKey.delete(k); removed = true; }
            }
        }
        if (removed) _syncGlobalPendingMirror();
        return removed;
    }

    function getPending(unifiedKey, cacheKey) {
        return (unifiedKey && _pendingByKey.get(unifiedKey)) || (cacheKey && _pendingByKey.get(cacheKey)) || null;
    }

    function hasPending(cleanSymbol = '', resolution = '') {
        if (_pendingByKey.size === 0) return false;
        if (!cleanSymbol) return true;
        const sym = _cleanSym(cleanSymbol);
        const res = String(resolution || '').trim();
        for (const [k, v] of _pendingByKey.entries()) {
            if (v && v.symbol === sym && (!res || v.resolution === res || k.startsWith(`${sym}_`))) return true;
            if (res && (k === `${sym}_${res}` || k.endsWith(`_${sym}_${res}`))) return true;
        }
        return false;
    }

    function markForceFresh(cleanSymbol, resolutions = []) {
        const sym = _cleanSym(cleanSymbol);
        if (!sym) return;
        const until = Date.now() + FORCE_FRESH_TTL_MS;
        const uniq = new Set(resolutions.filter(Boolean).map((r) => String(r).trim()));
        if (uniq.size === 0) uniq.add('*');
        uniq.forEach((r) => _boundSet(_forceFreshBySymRes, `${sym}_${r}`, until, MAX_TRACKED_KEYS));
    }

    function consumeForceFresh(generalCacheKey, symbol = '', resolution = '') {
        if (_forceFreshBySymRes.size === 0) return false;
        const now = Date.now();
        const keyStr = String(generalCacheKey || '');
        const sym = _cleanSym(symbol || keyStr.split('_').slice(-2, -1)[0] || '');
        const res = String(resolution || keyStr.split('_').pop() || '').trim();
        let hit = false;
        for (const [k, until] of Array.from(_forceFreshBySymRes.entries())) {
            if (until < now) { _forceFreshBySymRes.delete(k); continue; }
            const [kSym, kRes] = [k.slice(0, k.lastIndexOf('_')), k.slice(k.lastIndexOf('_') + 1)];
            const matchesSym = Boolean(sym ? kSym === sym : keyStr.toUpperCase().includes(`_${kSym}_`) || keyStr.toUpperCase().startsWith(`${kSym}_`));
            const matchesRes = (kRes === '*' || !res || kRes === res || keyStr.endsWith(`_${kRes}`));
            if (matchesSym && matchesRes) {
                _forceFreshBySymRes.delete(k);
                hit = true;
            }
        }
        return hit;
    }

    function clearChartMemoryCaches(cleanSymbol, resolutions = []) {
        const sym = _cleanSym(cleanSymbol);
        if (!sym) return;
        const resSet = new Set(resolutions.filter(Boolean).map((r) => String(r).trim()));
        const matchesKey = (k) => {
            const up = String(k || '').toUpperCase();
            if (!(up === sym || up.startsWith(`${sym}_`) || up.includes(`_${sym}_`))) return false;
            if (resSet.size === 0) return true;
            for (const r of resSet) {
                if (String(k).endsWith(`_${r}`)) return true;
            }
            return false;
        };
        for (const mapObj of [global._barsCache, global._tvLastBar, global._tvMaxChartTime]) {
            if (!mapObj || typeof mapObj !== 'object') continue;
            for (const k of Object.keys(mapObj)) {
                if (matchesKey(k)) delete mapObj[k];
            }
        }
    }

    function _collectRecentBars(chart) {
        const out = [];
        try {
            const ms = chart?._chartWidget?.model?.()?.mainSeries?.();
            const bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
            if (!bars || typeof bars.each !== 'function') return out;
            bars.each((_idx, b) => {
                if (b && Number.isFinite(Number(b[0]))) {
                    out.push(Number(b[0]));
                }
                return false;
            });
        } catch (_) {}
        return out.length > MAX_RECENT_TAIL_SCAN ? out.slice(out.length - MAX_RECENT_TAIL_SCAN) : out;
    }

    /**
     * Detects a missing intraday slot inside the chart's most recent tail bars
     * (e.g. `17:55Z -> 18:05Z` missing `18:00Z` after an outage/timeout).
     * Deduplicates break signatures so genuine broker daily rollover / weekend
     * closures trigger at most ONE verification reset and never loop.
     */
    function findUnverifiedTailGap(chart, cleanSymbol, chartRes, nowMs = Date.now()) {
        const tfMs = resolutionToMs(chartRes);
        if (!(tfMs >= 1000 && tfMs <= 3600 * 1000)) return null;
        const tfSec = Math.round(tfMs / 1000);
        const timesSec = _collectRecentBars(chart);
        if (timesSec.length < 2) return null;
        const sym = _cleanSym(cleanSymbol);
        const nowSec = Math.floor(nowMs / 1000);
        const maxLookbackSec = 14 * 86400;

        for (let i = timesSec.length - 1; i >= 1; i--) {
            const prevSec = timesSec[i - 1];
            const nextSec = timesSec[i];
            if ((nowSec - nextSec) > maxLookbackSec) break;
            const deltaSec = nextSec - prevSec;
            if (deltaSec > (tfSec * 1.5) && deltaSec < (4 * 86400)) {
                const sig = `${sym}_${chartRes}_${prevSec}_${nextSec}`;
                if (_healedBreakSigs.has(sig)) continue;
                return { sig, prevSec, nextSec, deltaSec };
            }
        }
        return null;
    }

    function recordHealedBreakSig(sig) {
        if (!sig) return;
        _boundSet(_healedBreakSigs, sig, Date.now(), MAX_HEALED_BREAK_SIGS);
    }

    function shouldResetOnRefresh(chart, cleanSymbol, chartRes, lastBarObj, opts = {}, nowMs = Date.now()) {
        const sym = _cleanSym(cleanSymbol);
        const activeRes = String(opts.activeRes || '').trim();
        if (hasPending(sym, chartRes) || (activeRes && hasPending(sym, activeRes))) {
            return { reset: true, reason: 'pending_gap_heal' };
        }
        if (opts.afterWake || opts.fromWsOpen || opts.wasDisconnected) {
            const tailGap = findUnverifiedTailGap(chart, sym, chartRes, nowMs);
            if (tailGap) {
                return { reset: true, reason: 'wake_tail_gap', sig: tailGap.sig };
            }
            const tfMs = resolutionToMs(activeRes || chartRes);
            if (tfMs > 0 && tfMs <= 3600 * 1000 && lastBarObj && Number(lastBarObj.time) > 0) {
                const ageMs = nowMs - Number(lastBarObj.time);
                if (ageMs > (tfMs * 2.2) && ageMs < (14 * 86400 * 1000)) {
                    const barSec = Math.floor(Number(lastBarObj.time) / 1000);
                    const sig = `${sym}_${chartRes}_stale_${barSec}`;
                    if (!_healedBreakSigs.has(sig)) {
                        return { reset: true, reason: 'wake_stale_tail', sig };
                    }
                }
            }
        }
        return { reset: false, reason: '' };
    }

    function triggerFreshReset(chart, cleanSymbol, chartRes, activeRes = '', opts = {}) {
        if (!chart || typeof chart.resetData !== 'function') return false;
        if (global.TVBarReplay?.isActive?.() || Number(global._tvGetBarsInFlight || 0) > 0) return false;
        const now = Date.now();
        if (!opts.bypassCooldown && _lastResetAt && (now - _lastResetAt) < RESET_COOLDOWN_MS) return false;
        _lastResetAt = now;
        global._lastGapResetAt = now;
        if (opts.sig) recordHealedBreakSig(opts.sig);
        const sym = _cleanSym(cleanSymbol);
        const resolutions = [String(chartRes || '').trim(), String(activeRes || '').trim()].filter(Boolean);
        clearPending(`${sym}_${chartRes}`);
        if (activeRes) clearPending(`${sym}_${activeRes}`);
        if (global._tvPendingTailStitch) {
            for (const k of Object.keys(global._tvPendingTailStitch)) {
                if (k.toUpperCase().includes(sym)) delete global._tvPendingTailStitch[k];
            }
        }
        markForceFresh(sym, resolutions);
        clearChartMemoryCaches(sym, resolutions);
        try {
            chart.resetData();
            return true;
        } catch (_) {
            return false;
        }
    }

    function scheduleRetry(api, attempt = 0) {
        if (_retryTimer || attempt >= RETRY_DELAYS_MS.length) return;
        const delay = RETRY_DELAYS_MS[attempt];
        _retryTimer = setTimeout(() => {
            _retryTimer = null;
            if (!hasPending()) return;
            const mt5 = api || global.MT5API;
            if (mt5 && typeof mt5.refreshActiveChart === 'function') {
                mt5.refreshActiveChart(false, { bypassCooldown: true, fromGapRetry: true });
            }
            if (hasPending()) scheduleRetry(mt5, attempt + 1);
        }, delay);
    }

    function _dedupeSortedValid(bars, minTimeMs, maxTimeMs) {
        const map = new Map();
        for (const b of (Array.isArray(bars) ? bars : [])) {
            const bt = Number(b && b.time);
            const bc = Number(b && b.close);
            if (!Number.isFinite(bt) || !Number.isFinite(bc)) continue;
            if (bt < minTimeMs || bt > maxTimeMs) continue;
            map.set(bt, {
                time: bt,
                open: Number(b.open),
                high: Number(b.high),
                low: Number(b.low),
                close: bc,
                volume: Number(b.volume || 0),
            });
        }
        return Array.from(map.values()).sort((a, b) => a.time - b.time);
    }

    /**
     * Repairs a live subscription gap inclusively from `minReplayTime` (so a
     * truncated mid-drop candle is overwritten with authoritative server OHLCV).
     * Never permits a live tick to jump across an unhealed outage hole.
     */
    async function healLiveGap(ctx) {
        const {
            mt5Api,
            symbol,
            resolution,
            accountId,
            unifiedKey,
            cacheKey,
            minReplayTime,
            targetBarTime,
            tfMs,
            dispatchBar,
            setLastBar,
            getChart,
            chartRes,
        } = ctx;

        const gapDelta = targetBarTime - minReplayTime;
        const pendingTailStitch = Boolean(global._tvPendingTailStitch && (global._tvPendingTailStitch[unifiedKey] || global._tvPendingTailStitch[cacheKey]));

        if (gapDelta > (MAX_GAP_FOR_BACKFILL_BARS * tfMs)) {
            const chart = typeof getChart === 'function' ? getChart() : global.tvWidget?.activeChart?.();
            triggerFreshReset(chart, symbol, chartRes || resolution, resolution, { bypassCooldown: false });
            return { handled: true, abortLiveJump: true, resetTriggered: true };
        }

        if (!mt5Api || typeof mt5Api.fetchBars !== 'function') {
            markPending(unifiedKey, cacheKey, { fromMs: minReplayTime, toMs: targetBarTime, symbol, resolution, reason: 'mt5_api_unavailable' });
            return { handled: true, abortLiveJump: true, failed: true };
        }

        const missedCount = Math.min(MAX_GAP_FOR_BACKFILL_BARS, Math.ceil(gapDelta / tfMs) + 12);
        // Inclusive floor (NO +1) so the interrupted prior candle is repaired with exact server OHLCV
        const gapFromSec = Math.floor(minReplayTime / 1000);
        const gapToSec = Math.ceil(targetBarTime / 1000) + 60;
        const gapOpts = {
            liveGap: true,
            bypassCacheRead: true,
            deferPersist: true,
            bypassBackoff: true,
            wsTimeoutMs: 2500,
            httpTimeoutMs: 7500,
        };
        const rawFetch = mt5Api._tvOrigFetchBars || mt5Api.fetchBars;
        let gapBars = await Promise.race([
            mt5Api.fetchBars(symbol, resolution, gapFromSec, gapToSec, missedCount, accountId, gapOpts),
            new Promise((res) => setTimeout(() => res(null), 11500)),
        ]);
        if (gapBars === null && rawFetch !== mt5Api.fetchBars) {
            gapBars = await Promise.race([
                rawFetch.call(mt5Api, symbol, resolution, gapFromSec, gapToSec, missedCount, accountId, { ...gapOpts, wsTimeoutMs: 1500, httpTimeoutMs: 6500 }),
                new Promise((res) => setTimeout(() => res([]), 9000)),
            ]);
        }

        const validGapBars = _dedupeSortedValid(gapBars, minReplayTime, targetBarTime);
        if (validGapBars.length > 0) {
            for (const gb of validGapBars) {
                if (typeof dispatchBar === 'function') dispatchBar(gb, true);
                if (typeof setLastBar === 'function') setLastBar({ ...gb });
            }
            clearPending(unifiedKey, cacheKey);
            if (global._tvPendingTailStitch) {
                delete global._tvPendingTailStitch[unifiedKey];
                delete global._tvPendingTailStitch[cacheKey];
            }
            const lastValid = validGapBars[validGapBars.length - 1];
            return {
                handled: true,
                healedCount: validGapBars.length,
                abortLiveJump: Number(lastValid.time) >= targetBarTime,
            };
        }

        const entry = markPending(unifiedKey, cacheKey, {
            fromMs: minReplayTime,
            toMs: targetBarTime,
            symbol,
            resolution,
            reason: gapBars === null ? 'timeout' : 'empty_response',
        });

        if (pendingTailStitch || gapDelta > (30 * tfMs) || entry.attempts >= MAX_EMPTY_RETRIES_BEFORE_RESET) {
            const chart = typeof getChart === 'function' ? getChart() : global.tvWidget?.activeChart?.();
            triggerFreshReset(chart, symbol, chartRes || resolution, resolution, { bypassCooldown: false });
        } else {
            scheduleRetry(mt5Api, 0);
        }

        // Hold back the live tick past the hole until server bars are retrieved or resetData reloads cleanly
        return { handled: true, abortLiveJump: true, failed: true, attempts: entry.attempts };
    }

    function maybeHealOnRefresh(api, chart, cleanSymbol, chartRes, lastBarObj, opts = {}) {
        const activeRes = (api && api.activeResolution) || chartRes;
        const decision = shouldResetOnRefresh(chart, cleanSymbol, chartRes, lastBarObj, {
            ...opts,
            activeRes,
            wasDisconnected: Boolean((api && api.wasDisconnected) || opts?.wasDisconnected),
        });
        if (!decision.reset) return false;
        const nowMs = Date.now(), bypass = Boolean(opts && opts.bypassCooldown);
        if (!bypass && api && api._lastChartResetAt && (nowMs - api._lastChartResetAt) < 5000) return true;
        if (api && (api.isConnected || true)) api._lastChartResetAt = nowMs;
        if (global._tvPendingTailStitch) {
            for (const k of Object.keys(global._tvPendingTailStitch)) {
                if (k.endsWith(`_${cleanSymbol}_${chartRes}`)) delete global._tvPendingTailStitch[k];
            }
        }
        if (api) api.wasDisconnected = false;
        console.log(`[MT5API] 🔄 Healing chart gap (${decision.reason}) for ${cleanSymbol} from server truth...`);
        triggerFreshReset(chart, cleanSymbol, chartRes, activeRes, { bypassCooldown: bypass, sig: decision.sig });
        return true;
    }

    global.TVLiveGapHeal = {
        resolutionToMs,
        markPending,
        clearPending,
        getPending,
        hasPending,
        markForceFresh,
        consumeForceFresh,
        clearChartMemoryCaches,
        findUnverifiedTailGap,
        recordHealedBreakSig,
        shouldResetOnRefresh,
        maybeHealOnRefresh,
        triggerFreshReset,
        scheduleRetry,
        healLiveGap,
    };
})(typeof window !== 'undefined' ? window : globalThis);
