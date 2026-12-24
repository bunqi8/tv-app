/* Fast O(delta) Sidecar Patch Store for Large Parquet Bar Caches (`window.TVParquetDelta`).
 * Avoids rewriting 50-100+ MB single-blob Parquet files (and DuckDB WASM 1 GB OOM crashes)
 * when healing small/medium interior gaps or appending live tails (< 150,000 bars).
 * - Stores sorted, deduplicated OHLCV bars in BLOB_STORE under `${key}#delta` (Float64 columnar).
 * - Leaves the base Parquet blob & `meta.baseUpdatedAt` untouched so TVParquetRead keeps its
 *   warm VFS handle with zero reload.
 * - Merges cleanly on read (delta wins on timestamp collision, strictly sorted ascending). */
(function (root) {
    'use strict';

    const DELTA_SUFFIX = '#delta';
    const MAX_DELTA_BARS = 150000;
    const MAX_CACHED_DELTAS = 8;
    const _deltaCache = new Map(); // `${key}@${deltaUpdatedAt}` -> Array<bar>

    function deltaKey(key) { return `${String(key || '')}${DELTA_SUFFIX}`; }

    function packBars(bars) {
        const n = bars.length;
        const arr = new Float64Array(n * 6);
        for (let i = 0; i < n; i++) {
            const b = bars[i], off = i * 6;
            arr[off] = Number(b.time);
            arr[off + 1] = Number(b.open);
            arr[off + 2] = Number(b.high);
            arr[off + 3] = Number(b.low);
            arr[off + 4] = Number(b.close);
            arr[off + 5] = Number(b.volume || 0);
        }
        return new Uint8Array(arr.buffer);
    }

    function toTypedBuffer(u8) {
        if (!u8 || u8.byteLength < 48 || (u8.byteLength % 48) !== 0) return new Float64Array(0);
        const src = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
        const aligned = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength);
        return new Float64Array(aligned);
    }

    function unpackBars(u8) {
        const arr = toTypedBuffer(u8);
        const n = Math.floor(arr.length / 6);
        const out = new Array(n);
        for (let i = 0; i < n; i++) {
            const off = i * 6;
            out[i] = { time: arr[off], open: arr[off + 1], high: arr[off + 2], low: arr[off + 3], close: arr[off + 4], volume: arr[off + 5] };
        }
        return out;
    }

    function sliceTypedBars(arr, fMs = null, tMs = null) {
        const n = arr ? Math.floor(arr.length / 6) : 0;
        if (!n) return [];
        let lo = 0, hi = n;
        if (fMs != null) {
            while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid * 6] < fMs) lo = mid + 1; else hi = mid; }
        }
        const start = lo;
        lo = start; hi = n;
        if (tMs != null) {
            while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid * 6] <= tMs) lo = mid + 1; else hi = mid; }
        }
        const end = lo, out = new Array(Math.max(0, end - start));
        for (let i = start; i < end; i++) {
            const off = i * 6;
            out[i - start] = { time: arr[off], open: arr[off + 1], high: arr[off + 2], low: arr[off + 3], close: arr[off + 4], volume: arr[off + 5] };
        }
        return out;
    }

    function mergeSorted(baseBars, deltaBars) {
        if (!deltaBars || !deltaBars.length) return Array.isArray(baseBars) ? baseBars : [];
        if (!baseBars || !baseBars.length) return deltaBars.slice();
        const map = new Map();
        for (let i = 0; i < baseBars.length; i++) {
            const b = baseBars[i];
            if (b && Number.isFinite(Number(b.time))) map.set(Number(b.time), b);
        }
        for (let i = 0; i < deltaBars.length; i++) {
            const b = deltaBars[i];
            if (b && Number.isFinite(Number(b.time))) map.set(Number(b.time), b);
        }
        return Array.from(map.values()).sort((a, b) => Number(a.time) - Number(b.time));
    }

    function cachePut(cacheKey, typedArr) {
        _deltaCache.delete(cacheKey);
        while (_deltaCache.size >= MAX_CACHED_DELTAS) {
            const old = _deltaCache.keys().next().value;
            if (old) _deltaCache.delete(old);
        }
        _deltaCache.set(cacheKey, typedArr);
    }

    function evict(key) {
        if (!key) { _deltaCache.clear(); return; }
        for (const k of Array.from(_deltaCache.keys())) {
            if (k.startsWith(`${key}@`)) _deltaCache.delete(k);
        }
    }

    async function loadDeltaTyped(idbGet, blobStore, key, deltaUpdatedAt = 0) {
        const ck = `${key}@${Number(deltaUpdatedAt || 0)}`;
        if (deltaUpdatedAt > 0 && _deltaCache.has(ck)) return _deltaCache.get(ck);
        const rec = await idbGet(blobStore, deltaKey(key));
        const arr = rec && rec.payload ? toTypedBuffer(rec.payload) : new Float64Array(0);
        if (deltaUpdatedAt > 0) cachePut(ck, arr);
        return arr;
    }

    async function loadDeltaBars(idbGet, blobStore, key, deltaUpdatedAt = 0) {
        return sliceTypedBars(await loadDeltaTyped(idbGet, blobStore, key, deltaUpdatedAt), null, null);
    }

    async function saveIntoDelta(deps, existingMeta, cleanIncoming, newRange, coverageInfo, key, nowMs, opEpoch) {
        if (!existingMeta || !Array.isArray(cleanIncoming) || !cleanIncoming.length) {
            return { saved: Number(existingMeta?.barCount || 0), codec: existingMeta?.codec || 'none', ranges: existingMeta?.ranges || [], confirmedDb: false, reason: 'No incoming bars' };
        }
        if (cleanIncoming.length >= MAX_DELTA_BARS) {
            return { tooLargeForDelta: true, confirmedDb: false };
        }
        const dk = deltaKey(key);
        const existingRec = Number(existingMeta.deltaBars || 0) > 0 ? await deps.idbGet(deps.blobStore, dk) : null;
        const prevBars = existingRec && existingRec.payload ? unpackBars(existingRec.payload) : [];
        const merged = mergeSorted(prevBars, cleanIncoming);
        if (merged.length > MAX_DELTA_BARS) {
            return { tooLargeForDelta: true, confirmedDb: false };
        }
        if (opEpoch !== deps.getClearEpoch()) {
            return { saved: 0, codec: 'none', confirmedDb: false, abortedByFlush: true };
        }
        const payload = packBars(merged);
        const mergedRanges = deps.mergeCoverageRanges(existingMeta.ranges || [], newRange);
        const failedSpans = (newRange && coverageInfo?.verifiedHttp200 === true)
            ? deps.subtractCoveredFromSpans(existingMeta.failedSpans || [], newRange.start, newRange.end)
            : (existingMeta.failedSpans || []);
        const baseBarCount = Number(existingMeta.baseBarCount || existingMeta.barCount || 0);
        const baseUpdatedAt = Number(existingMeta.baseUpdatedAt || existingMeta.updatedAt || nowMs);
        const earliestMs = Math.min(Number(existingMeta.earliestMs || Infinity), merged[0].time);
        const latestMs = Math.max(Number(existingMeta.latestMs || 0), merged[merged.length - 1].time);
        const meta = {
            ...existingMeta,
            schemaVer: deps.schemaVer,
            ranges: mergedRanges,
            failedSpans: failedSpans.slice(-30),
            baseBarCount,
            baseUpdatedAt,
            barCount: baseBarCount,
            deltaBars: merged.length,
            deltaBytes: payload.byteLength,
            deltaUpdatedAt: nowMs,
            earliestMs: Number.isFinite(earliestMs) ? earliestMs : merged[0].time,
            latestMs,
            lastOpenedAt: nowMs,
            updatedAt: nowMs,
        };
        const wroteOk = await deps.idbPutMany([
            { store: deps.metaStore, key, val: meta },
            { store: deps.blobStore, key: dk, val: { key: dk, codec: 'tvpq_raw', payload, barCount: merged.length, updatedAt: nowMs } },
        ], opEpoch);
        let confirmedDb = false;
        if (wroteOk && opEpoch === deps.getClearEpoch()) {
            const checkMeta = await deps.idbGet(deps.metaStore, key);
            const checkDelta = await deps.idbGet(deps.blobStore, dk);
            confirmedDb = Boolean(checkMeta && checkMeta.deltaUpdatedAt === nowMs && checkDelta && checkDelta.updatedAt === nowMs);
        }
        if (confirmedDb && opEpoch === deps.getClearEpoch()) {
            evict(key);
            cachePut(`${key}@${nowMs}`, toTypedBuffer(payload));
            deps.setMemMeta(meta);
            root.TVBarCacheTabSync?.notifySeriesUpdated?.(meta);
        }
        return {
            saved: baseBarCount,
            codec: meta.codec,
            ranges: confirmedDb ? mergedRanges : (existingMeta.ranges || []),
            confirmedDb,
            deltaMerged: confirmedDb,
            deltaBars: merged.length,
            deltaBytes: payload.byteLength,
            reason: confirmedDb ? '' : 'IndexedDB delta write could not be confirmed',
        };
    }

    async function mergeIntoRead(idbGet, blobStore, key, meta, baseBars, fMs, tMs) {
        if (!meta || !(Number(meta.deltaBars || 0) > 0)) return Array.isArray(baseBars) ? baseBars : [];
        const typed = await loadDeltaTyped(idbGet, blobStore, key, Number(meta.deltaUpdatedAt || 0));
        if (!typed.length) return Array.isArray(baseBars) ? baseBars : [];
        const sub = sliceTypedBars(typed, fMs, tMs);
        return sub.length ? mergeSorted(baseBars, sub) : (Array.isArray(baseBars) ? baseBars : []);
    }

    const api = { DELTA_SUFFIX, MAX_DELTA_BARS, deltaKey, packBars, toTypedBuffer, unpackBars, sliceTypedBars, mergeSorted, evict, loadDeltaTyped, loadDeltaBars, saveIntoDelta, mergeIntoRead };
    if (root) root.TVParquetDelta = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
