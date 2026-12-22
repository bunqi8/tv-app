/* Zero-JS-Object Non-Destructive Parquet Merge Helper (DuckDB WASM).
 * Merges an incoming ZSTD Parquet blob into an existing IndexedDB Parquet blob:
 * - Never overwrites or drops older/newer bars outside the incoming range.
 * - Deduplicates by exact millisecond `time` (incoming row wins on collision).
 * - Sorts strictly ascending (`ORDER BY time`) inside DuckDB columnar memory.
 * - Fast-paths when there is no existing blob or incoming strictly covers existing.
 * - Refuses destructive overwrite if existing data lies outside incoming and DuckDB is unavailable. */
(function (root) {
    'use strict';

    let _seq = 0;
    let _zstd7Supported = null;

    async function copyToParquet(conn, selectSql, outName) {
        if (_zstd7Supported !== false) {
            try {
                await conn.query(`COPY (${selectSql}) TO '${outName}' (FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 7)`);
                _zstd7Supported = true;
                return 'parquet_zstd_7';
            } catch (_) {
                _zstd7Supported = false;
            }
        }
        await conn.query(`COPY (${selectSql}) TO '${outName}' (FORMAT PARQUET, COMPRESSION ZSTD)`);
        return 'parquet_zstd';
    }

    function isIncomingSuperset(existingMeta, incomingInfo) {
        if (!existingMeta || !(Number(existingMeta.barCount) > 0)) return true;
        const oldE = Number(existingMeta.earliestMs || 0);
        const oldL = Number(existingMeta.latestMs || 0);
        const newE = Number(incomingInfo && incomingInfo.earliestMs || 0);
        const newL = Number(incomingInfo && incomingInfo.latestMs || 0);
        if (!(oldE > 0) || !(oldL > 0)) return true;
        if (!(newE > 0) || !(newL > 0)) return false;
        return newE <= oldE && newL >= oldL;
    }

    function isParquetCodec(codec) {
        const c = String(codec || '').toLowerCase();
        return c === 'parquet_zstd_7' || c === 'parquet_zstd' || c === 'parquet_snappy' || c.startsWith('parquet');
    }

    async function mergeParquetBlobs(existingBlob, existingMeta, incomingU8, incomingInfo) {
        const incU8 = incomingU8 instanceof Uint8Array ? incomingU8 : new Uint8Array(incomingU8);
        const incMeta = {
            payload: incU8,
            codec: String((incomingInfo && incomingInfo.codec) || 'parquet_zstd_7'),
            barCount: Number((incomingInfo && incomingInfo.barCount) || 0),
            earliestMs: Number((incomingInfo && incomingInfo.earliestMs) || 0),
            latestMs: Number((incomingInfo && incomingInfo.latestMs) || 0),
            merged: false,
            refused: false
        };

        // Fast path: no existing series or incoming strictly covers the entire existing span
        if (!existingBlob || !existingBlob.payload || isIncomingSuperset(existingMeta, incomingInfo)) {
            return incMeta;
        }

        // Only DuckDB-merge when both sides are Parquet blobs
        if (!isParquetCodec(existingBlob.codec) || !isParquetCodec(incMeta.codec)) {
            return { ...incMeta, refused: true, reason: 'Existing cache uses non-Parquet codec; refusing destructive overwrite' };
        }

        let db = root.db;
        if (!db && typeof root._tvWaitForDuckDB === 'function') {
            try { db = await root._tvWaitForDuckDB(8000); } catch (_) { db = null; }
        }
        if (!db || typeof db.connect !== 'function' || typeof db.registerFileBuffer !== 'function') {
            return { ...incMeta, refused: true, reason: 'DuckDB unavailable to safely merge with existing wider cache' };
        }

        const seq = ++_seq;
        const oldName = `tv_mrg_old_${seq}.parquet`;
        const newName = `tv_mrg_new_${seq}.parquet`;
        const outName = `tv_mrg_out_${seq}.parquet`;
        let conn = null;
        try {
            const oldU8 = existingBlob.payload instanceof Uint8Array ? existingBlob.payload : new Uint8Array(existingBlob.payload);
            await db.registerFileBuffer(oldName, oldU8.slice());
            await db.registerFileBuffer(newName, incU8.slice());
            conn = await db.connect();
            const oldLatest = Number(existingMeta && existingMeta.latestMs || 0);
            const newEarliest = Number(incomingInfo && incomingInfo.earliestMs || 0);
            const isDisjointNewer = Boolean(incomingInfo && incomingInfo.incomingPreSortedDeduped === true) && oldLatest > 0 && newEarliest > oldLatest;
            const unionSql = isDisjointNewer
                ? `
                SELECT CAST(time AS BIGINT) AS time, CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high,
                       CAST(low AS DOUBLE) AS low, CAST(close AS DOUBLE) AS close, CAST(volume AS DOUBLE) AS volume
                FROM read_parquet('${oldName}')
                UNION ALL
                SELECT CAST(time AS BIGINT) AS time, CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high,
                       CAST(low AS DOUBLE) AS low, CAST(close AS DOUBLE) AS close, CAST(volume AS DOUBLE) AS volume
                FROM read_parquet('${newName}')
            `
                : `
                SELECT CAST(time AS BIGINT) AS time, CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high,
                       CAST(low AS DOUBLE) AS low, CAST(close AS DOUBLE) AS close, CAST(volume AS DOUBLE) AS volume
                FROM (
                    SELECT time, open, high, low, close, volume, 1 AS _pri FROM read_parquet('${oldName}')
                    UNION ALL
                    SELECT time, open, high, low, close, volume, 2 AS _pri FROM read_parquet('${newName}')
                )
                QUALIFY ROW_NUMBER() OVER (PARTITION BY time ORDER BY _pri DESC) = 1
                ORDER BY time
            `;
            const codec = await copyToParquet(conn, unionSql, outName);
            const statRes = await conn.query(`SELECT COUNT(*) AS cnt, MIN(time) AS min_t, MAX(time) AS max_t FROM read_parquet('${outName}')`);
            const row = statRes && typeof statRes.toArray === 'function' ? statRes.toArray()[0] : null;
            const outBuf = await db.copyFileToBuffer(outName);
            const outU8 = outBuf && outBuf.byteLength > 0 ? new Uint8Array(outBuf) : null;
            if (!outU8 || !row || !(Number(row.cnt) > 0)) {
                return { ...incMeta, refused: true, reason: 'DuckDB merge produced empty output' };
            }
            return {
                payload: outU8,
                codec,
                barCount: Number(row.cnt),
                earliestMs: Number(row.min_t || 0),
                latestMs: Number(row.max_t || 0),
                merged: true,
                refused: false
            };
        } catch (err) {
            return { ...incMeta, refused: true, reason: (err && err.message) || 'DuckDB merge failed' };
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(oldName); } catch (_) {}
            try { await db.dropFile?.(newName); } catch (_) {}
            try { await db.dropFile?.(outName); } catch (_) {}
        }
    }

    const LARGE_PARQUET_BYTES = 2 * 1024 * 1024;
    const LARGE_PARQUET_BARS = 100000;

    function isLargeParquet(existingBlob, existingMeta) {
        if (!existingBlob || !existingBlob.payload || !existingMeta) return false;
        if (existingMeta.tier === 'seconds' || !isParquetCodec(existingBlob.codec)) return false;
        return Number(existingMeta.compressedBytes || 0) >= LARGE_PARQUET_BYTES || Number(existingMeta.barCount || 0) >= LARGE_PARQUET_BARS;
    }

    async function mergeBarsIntoParquetBlob(existingBlob, existingMeta, incomingBars) {
        const dedup = new Map();
        if (Array.isArray(incomingBars)) {
            for (let i = 0; i < incomingBars.length; i++) {
                const b = incomingBars[i];
                const t = Number(b && b.time);
                if (b && Number.isFinite(t) && Number.isFinite(Number(b.close))) dedup.set(Math.round(t), b);
            }
        }
        const clean = Array.from(dedup.entries()).sort((a, b) => a[0] - b[0]).map(([, b]) => b);
        if (!clean.length) return { refused: true, reason: 'No incoming bars to merge' };
        if (!existingBlob || !existingBlob.payload || !isParquetCodec(existingBlob.codec)) {
            return { refused: true, reason: 'Existing cache is not a Parquet blob' };
        }
        let db = root.db;
        if (!db && typeof root._tvWaitForDuckDB === 'function') {
            try { db = await root._tvWaitForDuckDB(8000); } catch (_) { db = null; }
        }
        if (!db || typeof db.connect !== 'function' || typeof db.registerFileBuffer !== 'function' || typeof db.registerFileText !== 'function') {
            return { refused: true, reason: 'DuckDB unavailable for safe incremental Parquet merge' };
        }
        const seq = ++_seq;
        const csvName = `tv_inc_d_${seq}.csv`;
        const deltaName = `tv_inc_d_${seq}.parquet`;
        let conn = null;
        try {
            const lines = ['time,open,high,low,close,volume'];
            for (let i = 0; i < clean.length; i++) {
                const b = clean[i];
                lines.push(`${Math.round(b.time)},${b.open},${b.high},${b.low},${b.close},${b.volume ?? 0}`);
            }
            await db.registerFileText(csvName, lines.join('\n'));
            conn = await db.connect();
            const dSql = `SELECT CAST(time AS BIGINT) AS time, CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high, CAST(low AS DOUBLE) AS low, CAST(close AS DOUBLE) AS close, CAST(volume AS DOUBLE) AS volume FROM read_csv_auto('${csvName}', header=true) ORDER BY time`;
            const codec = await copyToParquet(conn, dSql, deltaName);
            const deltaBuf = await db.copyFileToBuffer(deltaName);
            if (!deltaBuf || !deltaBuf.byteLength) return { refused: true, reason: 'DuckDB delta Parquet empty' };
            const deltaU8 = new Uint8Array(deltaBuf);
            const merged = await mergeParquetBlobs(existingBlob, existingMeta, deltaU8, {
                codec,
                barCount: clean.length,
                earliestMs: Math.round(clean[0].time),
                latestMs: Math.round(clean[clean.length - 1].time),
                incomingPreSortedDeduped: true
            });
            return merged;
        } catch (err) {
            return { refused: true, reason: (err && err.message) || 'Incremental DuckDB merge failed' };
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(csvName); } catch (_) {}
            try { await db.dropFile?.(deltaName); } catch (_) {}
        }
    }

    const _mergeInFlight = new Set();
    const _lastLargeMergeAt = new Map();
    const LARGE_MERGE_COOLDOWN_MS = 120000;

    async function saveBarsIntoLargeParquet(deps, existingMeta, existingBlob, cleanIncoming, newRange, coverageInfo, key, nowMs, opEpoch) {
        // Never block interactive timeframe switches or stall DuckDB WASM for minutes rewriting a multi-million-bar blob
        // just to append a small/medium live tail (< 5000 bars). Full historical writes (isEnd / >= 5000 bars) proceed.
        const isInteractiveTail = cleanIncoming.length < 5000 && !coverageInfo?.isEnd;
        const prevAt = _lastLargeMergeAt.get(key) || 0;
        const chartBusy = Number(root._tvGetBarsInFlight || 0) > 0 || root.__tvChartReady === false;
        if (_mergeInFlight.has(key) || (isInteractiveTail && (chartBusy || root.TVParquetRead?.getActiveReadCount?.() > 0)) || (isInteractiveTail && prevAt > 0 && (nowMs - prevAt) < LARGE_MERGE_COOLDOWN_MS)) {
            return { saved: existingMeta.barCount, codec: existingMeta.codec, ranges: existingMeta.ranges || [], confirmedDb: false, deferredByRead: true };
        }
        _mergeInFlight.add(key);
        try {
            const m = await mergeBarsIntoParquetBlob(existingBlob, existingMeta, cleanIncoming);
            if (m.refused) return { saved: existingMeta.barCount, codec: existingMeta.codec, ranges: existingMeta.ranges || [], confirmedDb: false, refusedOom: true, reason: m.reason };
            const mr = deps.mergeCoverageRanges(existingMeta.ranges || [], newRange);
            const fs = (newRange && coverageInfo?.verifiedHttp200 === true) ? deps.subtractCoveredFromSpans(existingMeta.failedSpans || [], newRange.start, newRange.end) : (existingMeta.failedSpans || []);
            const meta = { ...existingMeta, schemaVer: deps.schemaVer, ranges: mr, failedSpans: fs.slice(-30), barCount: m.barCount, codec: m.codec, compressedBytes: m.payload.byteLength, earliestMs: m.earliestMs, latestMs: m.latestMs, lastOpenedAt: nowMs, updatedAt: nowMs };
            if (opEpoch !== deps.getClearEpoch()) return { saved: 0, codec: 'none', confirmedDb: false, abortedByFlush: true };
            const okP = await deps.idbPutMany([{ store: deps.metaStore, key, val: meta }, { store: deps.blobStore, key, val: { key, codec: m.codec, payload: m.payload, updatedAt: nowMs } }], opEpoch);
            if (okP && opEpoch === deps.getClearEpoch()) {
                _lastLargeMergeAt.set(key, nowMs);
                root.TVParquetRead?.invalidate?.(key);
                deps.setMemMeta(meta);
                root.TVBarCacheTabSync?.notifySeriesUpdated?.(meta);
            }
            return { saved: m.barCount, codec: m.codec, ranges: okP ? mr : (existingMeta.ranges || []), confirmedDb: Boolean(okP), merged: true };
        } finally {
            _mergeInFlight.delete(key);
        }
    }

    const api = { LARGE_PARQUET_BYTES, LARGE_PARQUET_BARS, isIncomingSuperset, isParquetCodec, isLargeParquet, mergeParquetBlobs, mergeBarsIntoParquetBlob, saveBarsIntoLargeParquet };
    if (root) root.TVParquetMerge = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
