/**
 * Streaming Cached-Bar Loader & Auto-Run Memory Guard (`window.TVStrategyStreamLoader`)
 * ------------------------------------------------------------------------------------
 * Pure module (zero DOM, zero `<head>` bytes; runs directly in `node --test`).
 * Prevents V8 JavaScript OOM crashes when strategies run against multi-million-bar
 * caches (e.g. `MT5@DERIV-DEMO:XAUUSD::1` with 5.56M bars / 16 years):
 *   1. Streams multi-year reads AND `1m -> higher TF` / `D -> W|M` aggregations chunk-by-chunk
 *      directly into `evaluator.feedChunk(...)` with a single boundary `carry` bucket,
 *      eliminating the 1.1M+ bar in-memory `bucketMap` spike (~600+ MB saved).
 *   2. Uses half-year (`180d`) chunks when `barCount > 1.5M` so each DuckDB Arrow->JS
 *      materialization stays small.
 *   3. Defers passive auto-backtests on chart study-add when the cached series exceeds
 *      `AUTO_RUN_MAX_BARS` (500K) or V8 heap usage exceeds 55% of `jsHeapSizeLimit`
 *      (explicit `Run All` / `+ Test Strategy` always runs immediately via streaming).
 */
(function (root) {
    'use strict';

    const YEAR_SEC = 365 * 86400;
    const HALF_YEAR_SEC = 180 * 86400;
    const AUTO_RUN_MAX_BARS = 500000;
    const STREAM_HALF_YEAR_THRESHOLD = 1500000;
    const HEAP_DEFER_RATIO = 0.55;

    function pickChunkSpanSec(barCount) {
        return Number(barCount || 0) > STREAM_HALF_YEAR_THRESHOLD ? HALF_YEAR_SEC : YEAR_SEC;
    }

    function resolveSessionOffsetMin(symbol, explicitMin) {
        if (Number.isFinite(Number(explicitMin))) return Number(explicitMin);
        const s = String(symbol || '').trim().toUpperCase();
        if (!s) return 0;
        // Indian NSE/BSE equity & index sessions open at 09:15 IST (03:45 UTC = 225 min)
        if ((/^(NSE|BSE):/.test(s) || /-(INDEX|EQ|FUT)$/i.test(s)) && !/^MCX:/.test(s)) return 225;
        return 0;
    }

    function aggregateBars(bars, tfMinutes, opts = {}) {
        const list = Array.isArray(bars) ? bars : [];
        const isStrTf = tfMinutes === 'W' || tfMinutes === 'M';
        const tfNum = Number(tfMinutes || 1);
        if (!list.length || (!isStrTf && !(tfNum > 0 && tfNum !== 1))) return list.slice();
        const bucketMs = isStrTf ? 86400000 : (tfNum * 60000);
        const offMin = !isStrTf ? resolveSessionOffsetMin(opts.symbol, opts.sessionOffsetMin) : 0;
        const offMs = (offMin > 0 && (offMin % tfNum !== 0)) ? ((offMin % tfNum) * 60000) : 0;
        const bucketOf = (t) => {
            if (tfMinutes === 'W') { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); }
            if (tfMinutes === 'M') { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
            return offMs ? (Math.floor((t - offMs) / bucketMs) * bucketMs + offMs) : (Math.floor(t / bucketMs) * bucketMs);
        };
        const out = [];
        let cur = null, curBucket = -1;
        for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (!b || !Number.isFinite(Number(b.time))) continue;
            const bucket = bucketOf(Number(b.time));
            if (bucket !== curBucket) {
                if (cur) out.push(cur);
                curBucket = bucket;
                cur = { time: bucket, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume || 0) };
            } else {
                const h = Number(b.high), l = Number(b.low);
                if (h > cur.high) cur.high = h;
                if (l < cur.low) cur.low = l;
                cur.close = Number(b.close);
                cur.volume += Number(b.volume || 0);
            }
        }
        if (cur) out.push(cur);
        return out;
    }

    function createStreamingAggregator(aggregateBarsFn, aggArg) {
        const fn = typeof aggregateBarsFn === 'function' ? aggregateBarsFn : aggregateBars;
        let carry = null;
        return {
            pushChunk(rawBars) {
                if (!Array.isArray(rawBars) || !rawBars.length) return [];
                const agg = fn(rawBars, aggArg);
                if (!agg.length) return [];
                const merged = [];
                const pool = carry ? [carry, ...agg] : agg;
                pool.sort((a, b) => Number(a.time) - Number(b.time));
                for (let i = 0; i < pool.length; i++) {
                    const cur = pool[i];
                    if (!cur) continue;
                    const prev = merged.length ? merged[merged.length - 1] : null;
                    if (prev && prev.time === cur.time) {
                        if (Number(cur.high) > Number(prev.high)) prev.high = Number(cur.high);
                        if (Number(cur.low) < Number(prev.low)) prev.low = Number(cur.low);
                        prev.close = Number(cur.close);
                        prev.volume = Number(prev.volume || 0) + Number(cur.volume || 0);
                    } else {
                        merged.push({ ...cur });
                    }
                }
                carry = merged.length ? merged.pop() : null;
                return merged;
            },
            flush() {
                if (!carry) return [];
                const last = carry;
                carry = null;
                return [last];
            },
        };
    }

    async function streamToEvaluator(opts = {}) {
        const {
            bc, broker, readSym, readRes, startSec, endSec, totalBarCount,
            evaluator, willAggregate, aggregateBars, aggArg, onProgress, shouldCancel,
        } = opts;
        const spanSec = pickChunkSpanSec(totalBarCount);
        const totalSpan = Math.max(1, endSec - startSec);
        const aggStream = willAggregate ? createStreamingAggregator(aggregateBars, aggArg) : null;
        for (let cFrom = startSec; cFrom <= endSec; cFrom += spanSec) {
            if (typeof shouldCancel === 'function' && shouldCancel()) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
            const cTo = Math.min(endSec, cFrom + spanSec);
            const rd = await bc.readBars(broker, readSym, readRes, cFrom, cTo, { touch: false });
            if (typeof shouldCancel === 'function' && shouldCancel()) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
            const chunk = (rd && Array.isArray(rd.bars)) ? rd.bars : [];
            if (chunk.length) {
                const feed = aggStream ? aggStream.pushChunk(chunk) : chunk;
                if (feed.length) {
                    const fr = await evaluator.feedChunk(feed, null, shouldCancel);
                    if (fr === -1 || (typeof shouldCancel === 'function' && shouldCancel())) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
                }
            }
            if (typeof onProgress === 'function') {
                onProgress(Math.min(99, Math.round(((cTo - startSec) / totalSpan) * 100)), 'stream', new Date(cTo * 1000).getUTCFullYear());
            }
            if (cFrom === endSec) break;
            if (typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 0));
        }
        if (typeof shouldCancel === 'function' && shouldCancel()) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
        if (aggStream) {
            const tail = aggStream.flush();
            if (tail.length) {
                const fr = await evaluator.feedChunk(tail, null, shouldCancel);
                if (fr === -1 || (typeof shouldCancel === 'function' && shouldCancel())) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
            }
        }
        return evaluator.finish();
    }

    function pickHigherCoverageCache(exact, base) {
        if (!exact) return base || null;
        if (!base) return exact;
        const spanOf = (m) => {
            const e = Number(m?.earliestMs || 0) || (Number(m?.spanStartSec || 0) * 1000);
            const l = Number(m?.latestMs || 0) || (Number(m?.spanEndSec || 0) * 1000);
            return (e > 0 && l > e) ? (l - e) : 0;
        };
        const eSpan = spanOf(exact), bSpan = spanOf(base);
        const eCnt = Number(exact.barCount || 0), bCnt = Number(base.barCount || 0);
        // Never let a small partial slice (e.g. 9d / 1,886b 5m window) shadow a multi-year 1m/D cache
        if (bSpan > 0 && (eSpan === 0 || bSpan > eSpan * 1.5) && bCnt > eCnt * 2) return base;
        if (eSpan === 0 && bSpan === 0 && bCnt > eCnt * 4) return base;
        return exact;
    }

    function pickBestCacheMeta(caches, sym, res, brokerHint = '') {
        const list = Array.isArray(caches) ? caches : [];
        const cleanBare = String(sym || '').split(':').pop().toUpperCase().trim();
        const isFyers = /^(NSE|BSE|MCX):/i.test(sym) || /-(INDEX|EQ|FUT)$/i.test(cleanBare);
        const normRes = (r) => {
            const s = String(r || '').trim().toUpperCase();
            if (s === '1D' || s === 'D1' || s === 'DAY' || s === 'DAILY') return 'D';
            if (s === '1W' || s === 'W1' || s === 'WEEK' || s === 'WEEKLY') return 'W';
            if (s === '1MO' || s === '1MN' || s === 'MN1' || s === 'MN' || s === 'MONTH' || s === 'MONTHLY') return 'M';
            return s;
        };
        let pool = list.filter((m) => {
            if (!m || !(m.barCount > 0)) return false;
            const mBare = String(m.symbol || '').split(':').pop().toUpperCase().trim();
            if (cleanBare && mBare !== cleanBare && !mBare.startsWith(cleanBare) && !cleanBare.startsWith(mBare)) return false;
            return !cleanBare || isFyers === String(m.broker || '').toUpperCase().startsWith('FYERS');
        });
        if (!pool.length && cleanBare) pool = list.filter((m) => m && m.barCount > 0 && String(m.symbol || '').split(':').pop().toUpperCase().trim() === cleanBare);
        const bU = String(brokerHint || '').trim().toUpperCase();
        const bPool = bU ? pool.filter((m) => String(m.broker || '').trim().toUpperCase() === bU) : [];
        if (bPool.length) pool = bPool;
        const wr = normRes(res);
        const exact = pool.find((m) => normRes(m.res) === wr) || null;
        const base = /^\d+$/.test(wr)
            ? (pool.find((m) => normRes(m.res) === '1') || null)
            : ((wr === 'W' || wr === 'M') ? (pool.find((m) => normRes(m.res) === 'D') || null) : null);
        return pickHigherCoverageCache(exact, base);
    }

    function evaluateDeferReason(barCount, memInfo = null) {
        const bc = Number(barCount || 0);
        if (bc > AUTO_RUN_MAX_BARS) {
            return { defer: true, barCount: bc, reason: 'large_cache', label: `${bc.toLocaleString()} cached bars — click Run All` };
        }
        const used = Number(memInfo?.usedJSHeapSize || 0);
        const lim = Number(memInfo?.jsHeapSizeLimit || 0);
        if (used > 0 && lim > 0 && (used / lim) > HEAP_DEFER_RATIO) {
            return { defer: true, barCount: bc, reason: 'high_heap', label: 'High memory — click Run All' };
        }
        return { defer: false, barCount: bc, reason: '', label: '' };
    }

    async function shouldDeferAutoCachedRun(sym, res, opts = {}) {
        const memInfo = opts.memInfo !== undefined ? opts.memInfo : (root.performance?.memory || null);
        const bc = opts.barCache || root.TVBarCache;
        let barCount = Number(opts.barCount || 0);
        if (!barCount && bc && typeof bc.listAllCaches === 'function') {
            try {
                const list = await bc.listAllCaches();
                const best = pickBestCacheMeta(list, sym, res, opts.broker || '');
                barCount = Number(best?.barCount || 0);
            } catch (_) {}
        }
        return evaluateDeferReason(barCount, memInfo);
    }

    const api = {
        YEAR_SEC,
        HALF_YEAR_SEC,
        AUTO_RUN_MAX_BARS,
        STREAM_HALF_YEAR_THRESHOLD,
        HEAP_DEFER_RATIO,
        pickChunkSpanSec,
        resolveSessionOffsetMin,
        aggregateBars,
        createStreamingAggregator,
        streamToEvaluator,
        pickHigherCoverageCache,
        pickBestCacheMeta,
        evaluateDeferReason,
        shouldDeferAutoCachedRun,
    };
    if (root) root.TVStrategyStreamLoader = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
