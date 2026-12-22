/* Safe, Refcounted DuckDB Parquet Reader for TVBarCache.
 * - Deduplicates concurrent registrations for the same (cacheKey, updatedAt) so parallel
 *   scroll-back getBars calls never double-read 75+ MB blobs from IndexedDB or double-copy RAM.
 * - Refcounts active DuckDB VFS handles so dropFile NEVER deletes a file mid-query.
 * - Retries once via loadBlob() if an externally dropped VFS handle disappears.
 * - Probes Parquet footer metadata (MIN/MAX/COUNT) when pushdown unexpectedly returns 0 rows
 *   on a non-empty file, auto-converting seconds->ms timestamps if detected, and logs
 *   rate-limited structured diagnostics visible in FlightRecorder Console Logs. */
(function (root) {
    'use strict';

    const MAX_VFS_ENTRIES = 2;
    const LARGE_BYTES = 2 * 1024 * 1024;
    const DIAG_COOLDOWN_MS = 30000;

    const _reg = new Map();       // cacheKey -> { vfsName, updatedAt, byteLength, refCount, db }
    const _inflight = new Map();  // `${cacheKey}@${updatedAt}` -> Promise<entry>
    const _pendingDrops = [];     // Array<{ db, vfsName }>
    const _diagAt = new Map();    // key -> last warn ms
    let _activeReads = 0;
    let _lastError = '';
    let _seq = 0;

    function clear(reason = '') {
        _inflight.clear();
        for (const e of _reg.values()) {
            if (e && e.db && e.vfsName && reason !== 'terminated') {
                try { Promise.resolve(e.db.dropFile?.(e.vfsName)).catch(() => {}); } catch (_) {}
            }
        }
        _reg.clear();
        _pendingDrops.length = 0;
        if (reason === 'terminated') _diagAt.clear();
    }

    if (root && typeof root.addEventListener === 'function') {
        try { root.addEventListener('DuckDBTerminated', () => clear('terminated')); } catch (_) {}
    }

    function warnOnce(tag, key, payload) {
        const now = Date.now();
        const prev = _diagAt.get(`${tag}:${key}`) || 0;
        if (now - prev < DIAG_COOLDOWN_MS) return;
        _diagAt.set(`${tag}:${key}`, now);
        try { console.warn(`[TVBarCache] ${tag}:`, payload); } catch (_) {}
    }

    async function flushPendingDrops() {
        while (_pendingDrops.length > 0) {
            const item = _pendingDrops.shift();
            if (!item || !item.db || !item.vfsName) continue;
            try { await item.db.dropFile?.(item.vfsName); } catch (_) {}
        }
    }

    function scheduleDrop(db, vfsName) {
        if (!db || !vfsName) return;
        _pendingDrops.push({ db, vfsName });
        flushPendingDrops().catch(() => {});
    }

    function evictEntry(cacheKey, entry) {
        if (!entry) return;
        if (_reg.get(cacheKey) === entry) _reg.delete(cacheKey);
        if (entry.refCount <= 0) scheduleDrop(entry.db, entry.vfsName);
        else entry.evicted = true;
    }

    function enforceBound(excludeKey) {
        if (_reg.size < MAX_VFS_ENTRIES) return;
        for (const [k, e] of Array.from(_reg.entries())) {
            if (_reg.size < MAX_VFS_ENTRIES) break;
            if (k === excludeKey) continue;
            if (e.refCount <= 0) evictEntry(k, e);
        }
    }

    function hasRegistered(cacheKey, updatedAt = 0) {
        if (!cacheKey || !(Number(updatedAt) > 0) || !root.db) return false;
        const e = _reg.get(cacheKey);
        return Boolean(e && !e.evicted && e.db === root.db && e.updatedAt === Number(updatedAt));
    }

    function invalidate(cacheKey) {
        if (!cacheKey) return;
        for (const k of Array.from(_inflight.keys())) {
            if (k.startsWith(`${cacheKey}@`)) _inflight.delete(k);
        }
        const e = _reg.get(cacheKey);
        if (e) evictEntry(cacheKey, e);
    }

    function release(entry) {
        if (!entry) return;
        entry.refCount = Math.max(0, (entry.refCount || 0) - 1);
        if (entry.refCount === 0 && (entry.evicted || entry.ephemeral)) {
            scheduleDrop(entry.db, entry.vfsName);
        }
    }

    function extractRows(res, timeScale = 1) {
        if (!res) return [];
        const cT = res.getChild?.('time');
        const cO = res.getChild?.('open');
        const cH = res.getChild?.('high');
        const cL = res.getChild?.('low');
        const cC = res.getChild?.('close');
        const cV = res.getChild?.('volume');
        if (cT && cO && cH && cL && cC && cV && Number(res.numRows) >= 0) {
            const n = Number(res.numRows);
            const out = new Array(n);
            for (let i = 0; i < n; i++) {
                out[i] = {
                    time: Number(cT.get(i)) * timeScale,
                    open: Number(cO.get(i)),
                    high: Number(cH.get(i)),
                    low: Number(cL.get(i)),
                    close: Number(cC.get(i)),
                    volume: Number(cV.get(i))
                };
            }
            return out;
        }
        if (typeof res.toArray === 'function') {
            return res.toArray().map((r) => ({
                time: Number(r.time) * timeScale,
                open: Number(r.open),
                high: Number(r.high),
                low: Number(r.low),
                close: Number(r.close),
                volume: Number(r.volume)
            }));
        }
        return [];
    }

    async function acquireEntry(db, opts) {
        const cacheKey = String(opts.cacheKey || '');
        const updatedAt = Number(opts.updatedAt || 0);
        const canCache = Boolean(cacheKey && updatedAt > 0);
        if (canCache) {
            const existing = _reg.get(cacheKey);
            if (existing && !existing.evicted && existing.db === db && existing.updatedAt === updatedAt) {
                existing.refCount++;
                // Refresh LRU position
                _reg.delete(cacheKey);
                _reg.set(cacheKey, existing);
                return existing;
            }
            if (existing && existing.db !== db) evictEntry(cacheKey, existing);
        }

        const inflightKey = canCache ? `${cacheKey}@${updatedAt}` : '';
        if (inflightKey && _inflight.has(inflightKey)) {
            const shared = await _inflight.get(inflightKey);
            if (shared && !shared.evicted && shared.db === db) {
                shared.refCount++;
                return shared;
            }
        }

        const loadPromise = (async () => {
            let src = opts.u8;
            if ((!src || src.byteLength < 16 || opts.forceReload) && typeof opts.loadBlob === 'function') {
                const blob = await opts.loadBlob();
                src = blob && blob.payload ? (blob.payload instanceof Uint8Array ? blob.payload : new Uint8Array(blob.payload)) : null;
            } else if (src && !(src instanceof Uint8Array)) {
                src = new Uint8Array(src);
            }
            if (!src || src.byteLength < 16) throw new Error('parquet_blob_empty');
            const vfsName = typeof opts.makeVfsName === 'function'
                ? opts.makeVfsName()
                : `tv_rd_${opts.keyHash || 'pq'}_${++_seq}.parquet`;
            await db.registerFileBuffer(vfsName, src.slice());
            const isLarge = canCache && src.byteLength >= LARGE_BYTES;
            const entry = {
                vfsName,
                updatedAt,
                byteLength: src.byteLength,
                refCount: 0,
                db,
                evicted: false,
                ephemeral: !isLarge
            };
            if (isLarge) {
                const prev = _reg.get(cacheKey);
                if (prev && prev !== entry) evictEntry(cacheKey, prev);
                enforceBound(cacheKey);
                _reg.set(cacheKey, entry);
            }
            return entry;
        })();

        if (inflightKey) _inflight.set(inflightKey, loadPromise);
        try {
            const entry = await loadPromise;
            entry.refCount++;
            return entry;
        } finally {
            if (inflightKey && _inflight.get(inflightKey) === loadPromise) _inflight.delete(inflightKey);
        }
    }

    function isMissingVfsError(errMsg) {
        const s = String(errMsg || '').toLowerCase();
        return s.includes('no files found') || s.includes('cannot open file') || s.includes('file does not exist') || s.includes('io error');
    }

    async function queryParquetBars(db, opts = {}) {
        _lastError = '';
        if (!db || typeof db.connect !== 'function' || typeof db.registerFileBuffer !== 'function') {
            _lastError = 'duckdb_unavailable';
            return { bars: [], readFailed: true, readError: _lastError, emptyVerified: false };
        }
        const fromMs = Number.isFinite(opts.fromMs) ? Number(opts.fromMs) : null;
        const toMs = Number.isFinite(opts.toMs) ? Number(opts.toMs) : null;
        const barCount = Number(opts.barCount || 0);
        const cacheKey = String(opts.cacheKey || '');
        const hasRange = fromMs !== null && toMs !== null;

        _activeReads++;
        let lastErr = '';
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                let entry = null;
                let conn = null;
                try {
                    entry = await acquireEntry(db, attempt === 0 ? opts : { ...opts, u8: null, forceReload: true });
                    conn = await db.connect();
                    const whereSql = hasRange ? ` WHERE time >= ${Math.floor(fromMs)} AND time <= ${Math.ceil(toMs)}` : '';
                    const res = await conn.query(`SELECT time, open, high, low, close, volume FROM read_parquet('${entry.vfsName}')${whereSql} ORDER BY time`);
                    let bars = extractRows(res, 1);

                    // Footer metadata probe if pushdown unexpectedly returned 0 rows on a populated file
                    let emptyVerified = hasRange;
                    if (!bars.length && hasRange && barCount > 0) {
                        emptyVerified = false;
                        try {
                            let probe = entry.metaProbe;
                            if (!probe) {
                                const metaRes = await conn.query(`SELECT MIN(time) AS min_t, MAX(time) AS max_t, COUNT(*) AS cnt FROM read_parquet('${entry.vfsName}')`);
                                const row = metaRes && typeof metaRes.toArray === 'function' ? metaRes.toArray()[0] : null;
                                probe = { minT: Number(row?.min_t || 0), maxT: Number(row?.max_t || 0), cnt: Number(row?.cnt || 0) };
                                if (probe.cnt > 0 && probe.maxT > 0) entry.metaProbe = probe;
                            }
                            const { minT, maxT, cnt } = probe;
                            if (maxT > 0 && maxT < 1e10 && cnt > 0) {
                                // Time column stored in seconds instead of ms — retry in seconds and normalize!
                                const fSec = Math.floor(fromMs / 1000), tSec = Math.ceil(toMs / 1000);
                                const resSec = await conn.query(`SELECT time, open, high, low, close, volume FROM read_parquet('${entry.vfsName}') WHERE time >= ${fSec} AND time <= ${tSec} ORDER BY time`);
                                bars = extractRows(resSec, 1000);
                                if (bars.length > 0) {
                                    warnOnce('parquet_sec_unit', cacheKey, { key: cacheKey, minT, maxT, cnt, recovered: bars.length });
                                    return { bars, readFailed: false, readError: '', emptyVerified: true, normalizedSec: true };
                                }
                            }
                            if (cnt === 0) {
                                _lastError = 'parquet_empty_file';
                                warnOnce('parquet_empty_file', cacheKey, { key: cacheKey, metaBarCount: barCount });
                                return { bars: [], readFailed: true, readError: _lastError, emptyVerified: false };
                            }
                            emptyVerified = (minT > 0 && maxT > 0 && (toMs < minT || fromMs > maxT || (minT <= toMs && maxT >= fromMs)));
                            const spanMs = Math.max(0, Math.ceil(toMs) - Math.floor(fromMs));
                            const isNormalClosedGap = minT > 0 && maxT > 0 && (spanMs <= 4 * 86400000 || toMs < minT || fromMs > maxT);
                            if (!isNormalClosedGap) {
                                warnOnce('parquet_empty_window', cacheKey, { key: cacheKey, barCount: cnt, fromMs: Math.floor(fromMs), toMs: Math.ceil(toMs), minT, maxT });
                            }
                        } catch (pe) {
                            warnOnce('parquet_probe_err', cacheKey, { key: cacheKey, err: String(pe?.message || pe) });
                        }
                    }
                    return { bars, readFailed: false, readError: '', emptyVerified };
                } catch (e) {
                    lastErr = String((e && e.message) || e || 'parquet_read_error');
                    if (entry) evictEntry(cacheKey, entry);
                    if (attempt === 0 && isMissingVfsError(lastErr) && typeof opts.loadBlob === 'function') {
                        continue;
                    }
                    _lastError = lastErr;
                    warnOnce('parquet_read_failed', cacheKey, { key: cacheKey, byteLength: entry?.byteLength || 0, fromMs, toMs, err: lastErr });
                    return { bars: [], readFailed: true, readError: lastErr, emptyVerified: false };
                } finally {
                    try { if (conn) await conn.close(); } catch (_) {}
                    if (entry) release(entry);
                }
            }
            _lastError = lastErr || 'parquet_read_retry_exhausted';
            return { bars: [], readFailed: true, readError: _lastError, emptyVerified: false };
        } finally {
            _activeReads = Math.max(0, _activeReads - 1);
        }
    }

    const api = {
        LARGE_BYTES,
        MAX_VFS_ENTRIES,
        hasRegistered,
        invalidate,
        clear,
        getActiveReadCount: () => _activeReads,
        getLastError: () => _lastError,
        getRegisteredCount: () => _reg.size,
        queryParquetBars
    };
    if (root) root.TVParquetRead = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
