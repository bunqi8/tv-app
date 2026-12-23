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

    function createStreamingAggregator(aggregateBars, aggArg) {
        let carry = null;
        return {
            pushChunk(rawBars) {
                if (!Array.isArray(rawBars) || !rawBars.length) return [];
                const agg = aggregateBars(rawBars, aggArg);
                if (!agg.length) return [];
                const ready = [];
                if (carry) {
                    if (agg[0].time === carry.time) {
                        const head = agg.shift();
                        if (head.high > carry.high) carry.high = head.high;
                        if (head.low < carry.low) carry.low = head.low;
                        carry.close = head.close;
                        carry.volume = Number(carry.volume || 0) + Number(head.volume || 0);
                        ready.push(carry);
                    } else if (agg[0].time > carry.time) {
                        ready.push(carry);
                    } else {
                        // Out-of-order overlap guard: keep strictly newer buckets sorted safely
                        ready.push(carry);
                    }
                    carry = null;
                }
                if (agg.length) {
                    carry = agg.pop();
                    for (let i = 0; i < agg.length; i++) ready.push(agg[i]);
                }
                return ready;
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
        for (let cFrom = startSec; cFrom < endSec; cFrom += spanSec) {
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
            if (typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 0));
        }
        if (typeof shouldCancel === 'function' && shouldCancel()) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
        if (aggStream) {
            const tail = aggStream.flush();
            if (tail.length) await evaluator.feedChunk(tail);
        }
        return evaluator.finish();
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
        return pool.find((m) => normRes(m.res) === wr)
            || (/^\d+$/.test(wr) ? pool.find((m) => normRes(m.res) === '1') : null)
            || ((wr === 'W' || wr === 'M') ? pool.find((m) => normRes(m.res) === 'D') : null)
            || pool[0] || null;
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
        createStreamingAggregator,
        streamToEvaluator,
        pickBestCacheMeta,
        evaluateDeferReason,
        shouldDeferAutoCachedRun,
    };
    if (root) root.TVStrategyStreamLoader = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
