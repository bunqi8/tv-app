/**
 * Unified Compressed Local Bar Cache (IndexedDB + DuckDB Parquet ZSTD Level 7)
 * ---------------------------------------------------------------------------
 * Caches OHLCV bars locally (FYERS & MT5): Seconds 30d max, Intraday 7d idle TTL, Daily+ forever.
 * Compression: DuckDB Parquet ZSTD lvl-7 (gzip columnar fallback); gapless coverage & write locks.
 */
(function (global) {
    'use strict';

    const DB_NAME = 'tv_compressed_bar_cache_v1';
    const DB_VERSION = 1;
    const SCHEMA_VER = 2;
    const META_STORE = 'meta';
    const BLOB_STORE = 'blobs';
    const ONE_DAY_MS = 86400 * 1000;
    const SECONDS_RETENTION_MS = 30 * ONE_DAY_MS;
    const INTRADAY_IDLE_TTL_MS = 7 * ONE_DAY_MS;
    const MAX_MEM_META = 400;
    const MAX_HOT_SERIES = 4;

    let _dbPromise = null;
    const _metaCache = new Map();
    const _hotBars = new Map();
    const _writeLocks = new Map();
    function getHotBars(key) { const b = _hotBars.get(key); if (!b) return null; _hotBars.delete(key); _hotBars.set(key, b); return b; }
    function setHotBars(key, bars) {
        if (!Array.isArray(bars) || !bars.length) { _hotBars.delete(key); return; }
        _hotBars.delete(key);
        if (_hotBars.size >= MAX_HOT_SERIES) { const oldest = _hotBars.keys().next().value; if (oldest) _hotBars.delete(oldest); }
        _hotBars.set(key, bars);
    }
    function sliceBarsByMs(bars, fromMs, toMs) {
        const n = bars ? bars.length : 0;
        if (!n) return [];
        let lo = 0, hi = n;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (bars[mid].time < fromMs) lo = mid + 1; else hi = mid; }
        const startIdx = lo;
        lo = startIdx; hi = n;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (bars[mid].time <= toMs) lo = mid + 1; else hi = mid; }
        return startIdx < lo ? bars.slice(startIdx, lo) : [];
    }
    let _hydrated = false;
    let _hydratePromise = null;
    let _pruneScheduled = false;
    let _clearEpoch = 0, _pqSeq = 0;

    function canonResolution(res) { const raw = String(res || '1').trim(); if (raw === '1m' || /^M1$/i.test(raw)) return '1'; if (/^5\s*s$/i.test(raw)) return '5S'; const s = raw.toUpperCase(); return s === '1D' || s === 'D' ? 'D' : (s === '1W' || s === 'W' ? 'W' : (s === '1M' || s === 'M' ? 'M' : (s || '1'))); } const isStrict3TF = (res) => { const c = canonResolution(res); return c === '1' || c === 'D' || c === '5S'; };
    function classifyResolution(res) { const s = canonResolution(res); return /^(\d*S|\d*T)$/.test(s) ? 'seconds' : (/^(\d*[DWM])$/.test(s) ? 'daily' : 'intraday'); }

    function getResolutionIntervalSec(res) {
        const s = canonResolution(res);
        if (s === 'D') return 86400;
        if (s === 'W') return 7 * 86400;
        if (s === 'M') return 30 * 86400;
        if (s.endsWith('S')) return Math.max(1, parseInt(s, 10) || 5);
        if (s.endsWith('T')) return 1;
        return Math.max(60, (parseInt(s, 10) || 1) * 60);
    }

    function makeSeriesKey(broker, symbol, res) {
        const br = String(broker || 'FYERS').toUpperCase().trim();
        const sym = String(symbol || '').toUpperCase().trim();
        return `${br}:${sym}::${canonResolution(res)}`;
    }

    function openDb() {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, DB_VERSION);
                req.onupgradeneeded = (e) => { const db = e.target.result; if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'key' }); if (!db.objectStoreNames.contains(BLOB_STORE)) db.createObjectStore(BLOB_STORE, { keyPath: 'key' }); };
                req.onsuccess = (e) => resolve(e.target.result);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        return _dbPromise;
    }
    async function idbGet(storeName, key) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => { try { const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key); req.onsuccess = () => resolve(req.result || null); req.onerror = () => resolve(null); } catch (_) { resolve(null); } });
    }
    async function idbGetAll(storeName) {
        const db = await openDb();
        if (!db) return [];
        return new Promise((resolve) => { try { const req = db.transaction(storeName, 'readonly').objectStore(storeName).getAll(); req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []); req.onerror = () => resolve([]); } catch (_) { resolve([]); } });
    }
    async function idbPutMany(writes, expectedEpoch = null) {
        const db = await openDb();
        if (!db || !writes.length || (expectedEpoch !== null && expectedEpoch !== _clearEpoch)) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(Array.from(new Set(writes.map((w) => w.store))), 'readwrite');
                for (const w of writes) { const st = tx.objectStore(w.store); if (w.op === 'delete') st.delete(w.key); else st.put(w.val); }
                tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    function setMemMeta(meta) {
        if (!meta || !meta.key) return;
        if (_metaCache.size >= MAX_MEM_META && !_metaCache.has(meta.key)) {
            const first = _metaCache.keys().next().value;
            if (first) _metaCache.delete(first);
        }
        _metaCache.set(meta.key, meta);
    }

    async function hydrateMeta() {
        if (_hydrated) return true;
        if (_hydratePromise) return await _hydratePromise;
        _hydratePromise = (async () => {
            const rows = await idbGetAll(META_STORE);
            for (let i = 0; i < rows.length && i < MAX_MEM_META; i++) {
                if (rows[i] && rows[i].key) setMemMeta(rows[i]);
            }
            _hydrated = true;
            if (!_pruneScheduled && typeof setTimeout === 'function') {
                _pruneScheduled = true;
                setTimeout(() => { pruneStaleCaches().catch(() => {}); }, 6000);
            }
            return true;
        })();
        return await _hydratePromise;
    }

    function sanitizeBars(bars) {
        if (!Array.isArray(bars) || !bars.length) return [];
        const map = new Map();
        for (let i = 0; i < bars.length; i++) {
            const b = bars[i];
            if (!b) continue;
            let t = Number(b.time ?? b.t ?? b[0]);
            if (!Number.isFinite(t) || t <= 0) continue;
            if (t < 1e10) t = Math.round(t * 1000); // 1e10 safely splits 1970-2286 sec vs ms (1e12 breaks pre-2001-09-09 ms!)
            const o = Number(b.open ?? b.o ?? b[1]);
            const h = Number(b.high ?? b.h ?? b[2]);
            const l = Number(b.low ?? b.l ?? b[3]);
            const c = Number(b.close ?? b.c ?? b[4]);
            const v = Number(b.volume ?? b.v ?? b[5] ?? 0);
            if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
            map.set(t, { time: t, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) && v >= 0 ? v : 0 });
        }
        return Array.from(map.values()).sort((a, b) => a.time - b.time);
    }

    function applySecondsRetention(bars, ranges, nowMs = Date.now()) {
        const cutoffMs = nowMs - SECONDS_RETENTION_MS;
        const cutoffSec = Math.floor(cutoffMs / 1000);
        const keptBars = bars.filter((b) => b.time >= cutoffMs);
        const keptRanges = [];
        for (const r of (ranges || [])) {
            if (!r || Number(r.end) <= cutoffSec) continue;
            keptRanges.push({ start: Math.max(Number(r.start), cutoffSec), end: Number(r.end), isEnd: false });
        }
        return { bars: keptBars, ranges: keptRanges };
    }

    function mergeCoverageRanges(existingRanges = [], newRange = null) {
        const all = [];
        for (const r of existingRanges) {
            if (r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start) {
                all.push({ start: Number(r.start), end: Number(r.end), isEnd: Boolean(r.isEnd) });
            }
        }
        if (newRange && Number.isFinite(newRange.start) && Number.isFinite(newRange.end) && newRange.end > newRange.start) {
            all.push({ start: Number(newRange.start), end: Number(newRange.end), isEnd: Boolean(newRange.isEnd) });
        }
        all.sort((a, b) => a.start - b.start || a.end - b.end);
        const merged = [];
        for (const r of all) {
            const prev = merged[merged.length - 1];
            if (prev && r.start <= prev.end) { prev.end = Math.max(prev.end, r.end); prev.isEnd = prev.isEnd || r.isEnd; }
            else merged.push({ ...r });
        }
        return merged;
    }

    function computeSafeCoveredRange({ reqFromSec, reqToSec, bars = [], isEnd = false, intervalSec = 60, maxBarsInChunk = 4500, nowSec = Math.floor(Date.now() / 1000) }) {
        const finalizedCap = nowSec - Math.max(1, Number(intervalSec) || 60);
        const endSec = Math.min(Number(reqToSec), finalizedCap);
        let startSec = Number(reqFromSec);
        // Guard against silent server countback truncation creating an invisible gap at startSec
        if (!isEnd && bars[0]) {
            const firstBarSec = Math.floor(Number(bars[0].time) / 1000);
            const hitCountCap = maxBarsInChunk > 0 && bars.length >= maxBarsInChunk;
            const suspiciousPrefixGap = bars.length >= 400 && (Number(reqToSec) - startSec) > (10 * 86400) && (firstBarSec - startSec) > Math.max(7 * 86400, (Number(intervalSec) || 60) * 200);
            if ((hitCountCap || suspiciousPrefixGap) && firstBarSec > startSec) startSec = firstBarSec;
        }
        if (!(endSec > startSec)) {
            return isEnd && reqToSec > reqFromSec ? { start: Number(reqFromSec), end: Math.min(Number(reqToSec), Math.max(Number(reqFromSec) + 1, finalizedCap)), isEnd: true } : null;
        }
        return { start: startSec, end: endSec, isEnd: Boolean(isEnd) };
    }

    function findUncoveredGaps(ranges = [], reqFromSec, reqToSec, opts = {}) {
        const from = Math.floor(Number(reqFromSec));
        const to = Math.ceil(Number(reqToSec));
        if (!(to > from)) return [];
        const sorted = mergeCoverageRanges(ranges);
        const gaps = [];
        let cursor = from;
        for (const r of sorted) {
            if (r.end <= cursor) continue;
            if (r.start >= to) break;
            if (r.start > cursor) gaps.push({ from: cursor, to: Math.min(to, r.start) });
            cursor = Math.max(cursor, r.end);
            if (cursor >= to) break;
        }
        if (cursor < to) gaps.push({ from: cursor, to });
        const nowSec = Number(opts.nowSec || Math.floor(Date.now() / 1000));
        const liveTailSec = Number(opts.liveTailSec || 0);
        if (liveTailSec > 0 && to > nowSec - liveTailSec) {
            const tailStart = Math.max(from, nowSec - liveTailSec);
            if (!gaps.some((g) => g.from <= tailStart && g.to >= to)) {
                gaps.push({ from: tailStart, to });
            }
        }
        gaps.sort((a, b) => a.from - b.from);
        const coalesced = [];
        for (const g of gaps) {
            const prev = coalesced[coalesced.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else coalesced.push({ ...g });
        }
        return coalesced;
    }

    function isRangeCovered(ranges = [], fromSec, toSec) {
        return findUncoveredGaps(ranges, fromSec, toSec).length === 0;
    }

    function planGapRequests(gaps = [], opts = {}) {
        if (!Array.isArray(gaps) || gaps.length === 0) return [];
        const nowSec = Number(opts.nowSec || Math.floor(Date.now() / 1000));
        const liveTailSec = Math.max(0, Number(opts.liveTailSec || 0));
        const updatedAtMs = Number(opts.updatedAtMs || 0);
        const windowSec = Math.max(3600, Number(opts.windowSec || 86400));
        const freshTailCooldownMs = opts.marketClosed ? 600000 : Math.max(10000, Math.min(45000, liveTailSec * 1000));
        if (gaps.length === 1 && liveTailSec > 0 && gaps[0].from >= nowSec - liveTailSec * 2 && updatedAtMs > 0 && (Date.now() - updatedAtMs) < freshTailCooldownMs) {
            return [];
        }
        const sorted = gaps.slice().sort((a, b) => a.from - b.from);
        const groups = [];
        for (const g of sorted) {
            const prev = groups[groups.length - 1];
            const bridgeSpan = prev ? (g.from - prev.to) : Infinity;
            if (prev && bridgeSpan <= Math.min(4 * 86400, windowSec * 0.1) && (g.to - prev.from) <= windowSec) {
                prev.to = Math.max(prev.to, g.to);
            } else {
                groups.push({ from: g.from, to: g.to });
            }
        }
        return groups;
    }

    function subtractCoveredFromSpans(spans = [], covStart = 0, covEnd = 0) {
        if (!Array.isArray(spans) || !spans.length || !(covEnd > covStart)) return Array.isArray(spans) ? spans : [];
        const out = [];
        for (const sp of spans) {
            if (!sp || !(sp.to > sp.from)) continue;
            if (sp.to <= covStart || sp.from >= covEnd) { out.push({ ...sp }); continue; }
            if (sp.from < covStart) out.push({ ...sp, to: covStart });
            if (sp.to > covEnd) out.push({ ...sp, from: covEnd });
        }
        return out;
    }

    function calcSpanOverlapSec(ranges = [], fromSec = 0, toSec = 0) {
        const f = Math.floor(Number(fromSec)), t = Math.ceil(Number(toSec));
        if (!(t > f)) return 0;
        let cov = 0;
        for (const r of mergeCoverageRanges(ranges)) {
            if (r.end <= f) continue;
            if (r.start >= t) break;
            cov += Math.max(0, Math.min(t, r.end) - Math.max(f, r.start));
        }
        return Math.min(t - f, cov);
    }

    function findNextEarlierBarSec(bars = [], beforeSec = 0) {
        if (!Array.isArray(bars) || bars.length === 0) return 0;
        const limitMs = Math.floor(Number(beforeSec) || 0) * 1000;
        let lo = 0, hi = bars.length - 1, ans = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const t = Number(bars[mid] && bars[mid].time);
            if (t < limitMs) { ans = t; lo = mid + 1; }
            else hi = mid - 1;
        }
        return ans > 0 ? Math.floor(ans / 1000) : 0;
    }

    function packColumnar(bars) {
        const n = bars.length;
        const arr = new Float64Array(n * 6);
        for (let i = 0; i < n; i++) {
            const b = bars[i];
            const off = i * 6;
            arr[off] = b.time;
            arr[off + 1] = b.open;
            arr[off + 2] = b.high;
            arr[off + 3] = b.low;
            arr[off + 4] = b.close;
            arr[off + 5] = b.volume;
        }
        return new Uint8Array(arr.buffer);
    }

    function unpackColumnar(u8) {
        if (!u8 || u8.byteLength < 48 || (u8.byteLength % 48) !== 0) return [];
        const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        const arr = new Float64Array(buf);
        const n = Math.floor(arr.length / 6);
        const out = new Array(n);
        for (let i = 0; i < n; i++) {
            const off = i * 6;
            out[i] = { time: arr[off], open: arr[off + 1], high: arr[off + 2], low: arr[off + 3], close: arr[off + 4], volume: arr[off + 5] };
        }
        return out;
    }

    async function gzipBytes(u8, mode) {
        const StreamCtor = mode === 'compress' ? global.CompressionStream : global.DecompressionStream;
        if (typeof StreamCtor !== 'function') return null;
        try {
            const cs = new StreamCtor('gzip');
            const writer = cs.writable.getWriter();
            const writePromise = writer.write(u8).then(() => writer.close());
            const resp = new global.Response(cs.readable);
            const buf = await resp.arrayBuffer();
            await writePromise;
            return new Uint8Array(buf);
        } catch (_) { return null; }
    }

    let _zstd7Ok = null;
    async function encodeWithDuckParquetZstd7(bars, keyHash) {
        const db = global.db;
        if (!db || typeof db.connect !== 'function' || typeof db.registerFileText !== 'function' || typeof db.copyFileToBuffer !== 'function') return null;
        const sfx = `${keyHash}_${++_pqSeq}`, csvName = `tv_bc_${sfx}.csv`, pqName = `tv_bc_${sfx}.parquet`;
        let conn = null;
        try {
            const lines = ['time,open,high,low,close,volume'];
            for (let i = 0; i < bars.length; i++) {
                const b = bars[i];
                lines.push(`${Math.round(b.time)},${b.open},${b.high},${b.low},${b.close},${b.volume}`);
            }
            await db.registerFileText(csvName, lines.join('\n'));
            conn = await db.connect();
            const baseSql = `SELECT CAST(time AS BIGINT) AS time, CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high, CAST(low AS DOUBLE) AS low, CAST(close AS DOUBLE) AS close, CAST(volume AS DOUBLE) AS volume FROM read_csv_auto('${csvName}', header=true) ORDER BY time`;
            if (_zstd7Ok !== false) {
                try { await conn.query(`COPY (${baseSql}) TO '${pqName}' (FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 7)`); _zstd7Ok = true; }
                catch (_) { _zstd7Ok = false; await conn.query(`COPY (${baseSql}) TO '${pqName}' (FORMAT PARQUET, COMPRESSION ZSTD)`); }
            } else {
                await conn.query(`COPY (${baseSql}) TO '${pqName}' (FORMAT PARQUET, COMPRESSION ZSTD)`);
            }
            const u8 = await db.copyFileToBuffer(pqName);
            return u8 && u8.byteLength > 0 ? new Uint8Array(u8) : null;
        } catch (_) { return null; } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(csvName); } catch (_) {}
            try { await db.dropFile?.(pqName); } catch (_) {}
        }
    }

    let _pqReg = new Map(), _lastPqErr = '', _lastEmptyVerified = true;
    if (global.addEventListener) try { global.addEventListener('DuckDBTerminated', () => _pqReg.clear()); } catch (_) {}
    async function decodeDuckParquet(u8, keyHash, fromMs = null, toMs = null, cacheKey = '', updatedAt = 0, barCount = 0) {
        _lastPqErr = ''; _lastEmptyVerified = true; let db = global.db;
        if (!db && typeof global._tvWaitForDuckDB === 'function') db = await global._tvWaitForDuckDB(8000);
        if (!db || typeof db.connect !== 'function' || typeof db.registerFileBuffer !== 'function') { _lastPqErr = 'duckdb_unavailable'; _lastEmptyVerified = false; return []; }
        if (global.TVParquetRead?.queryParquetBars) { const qr = await global.TVParquetRead.queryParquetBars(db, { u8, keyHash, fromMs, toMs, cacheKey, updatedAt, barCount, makeVfsName: () => `tv_rd_${keyHash}_${++_pqSeq}.parquet`, loadBlob: () => (cacheKey ? idbGet(BLOB_STORE, cacheKey) : null) }); _lastPqErr = qr.readFailed ? (qr.readError || 'parquet_read_error') : ''; _lastEmptyVerified = qr.emptyVerified !== false; return Array.isArray(qr.bars) ? qr.bars : []; }
        const reg = cacheKey ? _pqReg.get(cacheKey) : null, reuse = Boolean(reg && reg.updatedAt === updatedAt && updatedAt > 0), pqName = reuse ? reg.vfsName : `tv_rd_${keyHash}_${++_pqSeq}.parquet`;
        let conn = null;
        try {
            if (!reuse) { const src = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8); await db.registerFileBuffer(pqName, src.slice()); if (cacheKey && updatedAt > 0 && src.byteLength >= 2097152) { if (reg) try { await db.dropFile?.(reg.vfsName); } catch (_) {} while (_pqReg.size >= 2) { const ok = _pqReg.keys().next().value, ov = _pqReg.get(ok); _pqReg.delete(ok); try { await db.dropFile?.(ov.vfsName); } catch (_) {} } _pqReg.set(cacheKey, { vfsName: pqName, updatedAt }); } }
            conn = await db.connect(); const whereSql = (Number.isFinite(fromMs) && Number.isFinite(toMs)) ? ` WHERE time >= ${Math.floor(fromMs)} AND time <= ${Math.ceil(toMs)}` : '';
            const res = await conn.query(`SELECT time, open, high, low, close, volume FROM read_parquet('${pqName}')${whereSql} ORDER BY time`);
            const cT = res.getChild?.('time'), cO = res.getChild?.('open'), cH = res.getChild?.('high'), cL = res.getChild?.('low'), cC = res.getChild?.('close'), cV = res.getChild?.('volume');
            if (cT && cO && cH && cL && cC && cV && res.numRows >= 0) { const n = res.numRows, out = new Array(n); for (let i = 0; i < n; i++) out[i] = { time: Number(cT.get(i)), open: Number(cO.get(i)), high: Number(cH.get(i)), low: Number(cL.get(i)), close: Number(cC.get(i)), volume: Number(cV.get(i)) }; return out; }
            return res.toArray().map((r) => ({ time: Number(r.time), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: Number(r.volume) }));
        } catch (e) { _lastPqErr = String(e?.message || e); if (cacheKey) _pqReg.delete(cacheKey); console.warn('[TVBarCache] decodeDuckParquet:', _lastPqErr); return []; } finally { try { if (conn) await conn.close(); } catch (_) {} if (!_pqReg.has(cacheKey) || _pqReg.get(cacheKey)?.vfsName !== pqName) try { await db.dropFile?.(pqName); } catch (_) {} }
    }

    function hashKey(str) {
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
        return (h >>> 0).toString(36);
    }

    async function encodeBars(bars, key) {
        const clean = sanitizeBars(bars);
        const pq = await encodeWithDuckParquetZstd7(clean, hashKey(key));
        if (pq) return { codec: 'parquet_zstd_7', payload: pq };
        const packed = packColumnar(clean);
        const gz = await gzipBytes(packed, 'compress');
        if (gz) return { codec: 'tvpq_gzip', payload: gz };
        return { codec: 'tvpq_raw', payload: packed };
    }

    async function decodeBars(blobRec, key, fromMs = null, toMs = null, updatedAt = 0, barCount = 0) {
        if (!blobRec || !blobRec.payload) return [];
        const u8 = blobRec.payload instanceof Uint8Array ? blobRec.payload : new Uint8Array(blobRec.payload);
        const isParquet = String(blobRec.codec || '').toLowerCase().startsWith('parquet') || (u8.byteLength >= 4 && u8[0] === 80 && u8[1] === 65 && u8[2] === 82 && u8[3] === 49);
        if (isParquet) return sanitizeBars(await decodeDuckParquet(u8, hashKey(key), fromMs, toMs, key, Number(updatedAt || blobRec.updatedAt || 0), barCount));
        if (blobRec.codec === 'tvpq_gzip') {
            const raw = await gzipBytes(u8, 'decompress');
            return raw ? sanitizeBars(unpackColumnar(raw)) : [];
        }
        return sanitizeBars(unpackColumnar(u8));
    }

    async function withKeyLock(key, fn) {
        const prev = _writeLocks.get(key) || Promise.resolve();
        const run = () => (global.TVBarCacheTabSync?.withCrossTabLock ? global.TVBarCacheTabSync.withCrossTabLock(key, fn) : fn());
        const next = prev.then(run, run);
        _writeLocks.set(key, next);
        try { return await next; } finally { if (_writeLocks.get(key) === next) _writeLocks.delete(key); }
    }

    async function saveBars(broker, symbol, res, newBars, coverageInfo = null) { if (!isStrict3TF(res)) return { saved: 0, codec: 'none', confirmedDb: false, skippedDerived: true }; await hydrateMeta();
        const key = makeSeriesKey(broker, symbol, res);
        const tier = classifyResolution(res);
        const nowMs = Date.now(), opEpoch = _clearEpoch;
        return withKeyLock(key, async () => {
            if (opEpoch !== _clearEpoch) return { saved: 0, codec: 'none', confirmedDb: false, abortedByFlush: true };
            const existingMeta = await idbGet(META_STORE, key) || _metaCache.get(key), _iv = getResolutionIntervalSec(res), _ns = Math.floor(nowMs / 1000);
            const _rawInc = sanitizeBars(newBars), _skew = Math.min(10, Math.floor(_iv / 6)), cleanIncoming = global.TVBarCacheTabSync?.filterClosedBars ? global.TVBarCacheTabSync.filterClosedBars(_rawInc, _iv, _ns, _skew, { broker, symbol, res }) : _rawInc.filter((b) => Math.floor(b.time / 1000) + _iv + _skew <= _ns);
            let newRange = null;
            if (coverageInfo && coverageInfo.verifiedHttp200 === true && Number.isFinite(coverageInfo.fromSec) && Number.isFinite(coverageInfo.toSec)) {
                newRange = computeSafeCoveredRange({ reqFromSec: coverageInfo.fromSec, reqToSec: coverageInfo.toSec, bars: cleanIncoming, isEnd: Boolean(coverageInfo.isEnd), intervalSec: getResolutionIntervalSec(res), maxBarsInChunk: Number(coverageInfo.maxBarsInChunk || 4500), nowSec: Math.floor(nowMs / 1000) });
            }
            if (!cleanIncoming.length && existingMeta && existingMeta.barCount > 0 && Number(existingMeta.schemaVer || 0) >= SCHEMA_VER) {
                const mRanges = mergeCoverageRanges(existingMeta.ranges || [], newRange);
                const fSpans = newRange ? subtractCoveredFromSpans(existingMeta.failedSpans || [], newRange.start, newRange.end) : (existingMeta.failedSpans || []);
                const mOnly = { ...existingMeta, ranges: mRanges, failedSpans: fSpans.slice(-30), lastOpenedAt: nowMs, updatedAt: nowMs };
                const okM = await idbPutMany([{ store: META_STORE, key, val: mOnly }], opEpoch);
                if (okM && opEpoch === _clearEpoch) setMemMeta(mOnly);
                return { saved: existingMeta.barCount, codec: existingMeta.codec || 'none', ranges: okM ? mRanges : (existingMeta.ranges || []), confirmedDb: Boolean(okM) };
            }
            let existingBars = getHotBars(key);
            if (!existingBars) {
                if (existingMeta && existingMeta.tier !== 'seconds' && String(existingMeta.codec || '').startsWith('parquet') && (Number(existingMeta.compressedBytes || 0) >= 2097152 || Number(existingMeta.barCount || 0) >= 100000)) {
                    if (cleanIncoming.length > 0 && cleanIncoming.length < 150000) {
                        if (!global.TVParquetDelta && typeof global.TVLazyLoadFeature === 'function') await global.TVLazyLoadFeature('features/tv_bar_cache/parquet_delta.js?v=20261224pd2', { immediate: true }).catch(() => {});
                        if (global.TVParquetDelta?.saveIntoDelta) { const dr = await global.TVParquetDelta.saveIntoDelta({ mergeCoverageRanges, subtractCoveredFromSpans, schemaVer: SCHEMA_VER, metaStore: META_STORE, blobStore: BLOB_STORE, idbGet, idbPutMany, setMemMeta, getClearEpoch: () => _clearEpoch }, existingMeta, cleanIncoming, newRange, coverageInfo, key, nowMs, opEpoch); if (!dr?.tooLargeForDelta) return dr; }
                    }
                    const existingBlobLg = await idbGet(BLOB_STORE, key);
                    if (existingBlobLg && String(existingBlobLg.codec || '').startsWith('parquet')) { if (!global.TVParquetMerge && typeof global.TVLazyLoadFeature === 'function') await global.TVLazyLoadFeature('features/tv_bar_cache/parquet_merge.js?v=20261223pmg6', { immediate: true }).catch(() => {}); return global.TVParquetMerge?.saveBarsIntoLargeParquet ? global.TVParquetMerge.saveBarsIntoLargeParquet({ mergeCoverageRanges, subtractCoveredFromSpans, schemaVer: SCHEMA_VER, metaStore: META_STORE, blobStore: BLOB_STORE, idbPutMany, setMemMeta, getClearEpoch: () => _clearEpoch }, existingMeta, existingBlobLg, cleanIncoming, newRange, coverageInfo, key, nowMs, opEpoch) : { saved: existingMeta.barCount, codec: existingMeta.codec, ranges: existingMeta.ranges || [], confirmedDb: false, refusedOom: true }; }
                }
                const existingBlob = existingMeta ? await idbGet(BLOB_STORE, key) : null;
                existingBars = existingBlob ? await decodeBars(existingBlob, key) : [];
            }

            const map = new Map();
            for (const b of existingBars) map.set(b.time, b);
            for (const b of cleanIncoming) map.set(b.time, b);
            let mergedBars = Array.from(map.values()).sort((a, b) => a.time - b.time);

            let prevRanges = existingMeta ? (existingMeta.ranges || []) : [];
            if (existingMeta && existingMeta.broker === 'FYERS' && Number(existingMeta.schemaVer || 0) < SCHEMA_VER) {
                prevRanges = existingBars.length > 0
                    ? [{ start: Math.floor(existingBars[0].time / 1000), end: Math.floor(existingBars[existingBars.length - 1].time / 1000), isEnd: false }]
                    : [];
            }
            let mergedRanges = mergeCoverageRanges(prevRanges, newRange);

            if (tier === 'seconds') {
                const trimmed = applySecondsRetention(mergedBars, mergedRanges, nowMs);
                mergedBars = trimmed.bars;
                mergedRanges = trimmed.ranges;
            }

            if (mergedBars.length === 0 && mergedRanges.length === 0) return { saved: 0, codec: 'none', confirmedDb: false };

            const encoded = await encodeBars(mergedBars, key);
            setHotBars(key, mergedBars);
            let failedSpans = Array.isArray(existingMeta?.failedSpans) ? existingMeta.failedSpans.slice() : [];
            if (newRange && coverageInfo && coverageInfo.verifiedHttp200 === true) {
                failedSpans = subtractCoveredFromSpans(failedSpans, newRange.start, newRange.end);
            }
            const meta = { key, broker: String(broker || 'FYERS').toUpperCase(), symbol: String(symbol || '').toUpperCase().trim(), res: canonResolution(res), tier, schemaVer: SCHEMA_VER, ranges: mergedRanges, failedSpans: failedSpans.slice(-30), callHistory: Array.isArray(existingMeta?.callHistory) ? existingMeta.callHistory.slice(-30) : [], lastCallStatus: existingMeta?.lastCallStatus || null, wasteStats: existingMeta?.wasteStats || null, barCount: mergedBars.length, codec: encoded.codec, compressedBytes: encoded.payload.byteLength, earliestMs: mergedBars.length ? mergedBars[0].time : 0, latestMs: mergedBars.length ? mergedBars[mergedBars.length - 1].time : 0, lastOpenedAt: nowMs, updatedAt: nowMs };
            if (opEpoch !== _clearEpoch) return { saved: 0, codec: 'none', confirmedDb: false, abortedByFlush: true };
            const wroteOk = await idbPutMany([
                { store: META_STORE, key, val: meta },
                { store: BLOB_STORE, key, val: { key, codec: encoded.codec, payload: encoded.payload, updatedAt: nowMs } }
            ], opEpoch);
            // Confirm persistence in store DB before trusting range coverage in memory
            let confirmedDb = false;
            if (wroteOk) {
                const checkMeta = await idbGet(META_STORE, key);
                const checkBlob = await idbGet(BLOB_STORE, key);
                confirmedDb = Boolean(checkMeta && checkMeta.updatedAt === nowMs && checkMeta.barCount === mergedBars.length && checkBlob && checkBlob.updatedAt === nowMs);
            }
            if (confirmedDb && opEpoch === _clearEpoch) { setMemMeta(meta); global.TVBarCacheTabSync?.notifySeriesUpdated?.(meta); }
            return { saved: mergedBars.length, codec: encoded.codec, ranges: confirmedDb ? mergedRanges : (existingMeta ? existingMeta.ranges : []), confirmedDb };
        });
    }

    async function readBars(broker, symbol, res, fromSec = null, toSec = null, opts = {}) {
        await hydrateMeta();
        const key = makeSeriesKey(broker, symbol, res), nowMs = Number(opts.nowMs || Date.now()), meta = _metaCache.get(key) || await idbGet(META_STORE, key);
        if (global.TVPartitionStore?.readBars && (!meta || meta.migratedV3)) { const pr = await global.TVPartitionStore.readBars(broker, symbol, res, fromSec, toSec); if (pr?.hit) return { bars: pr.bars, allBars: [], ranges: meta?.ranges || [], tier: classifyResolution(res), covered: true, readFailed: false, readError: '', emptyVerified: true, isLargeParquet: false, codec: 'partition_v3', updatedAt: nowMs }; }
        if (!meta) return { bars: [], ranges: [], tier: classifyResolution(res), covered: false };

        let bars = getHotBars(key), partialRead = false, readFailed = false, readError = '';
        const fMs = fromSec != null ? Number(fromSec) * 1000 : null, tMs = toSec != null ? Number(toSec) * 1000 : null;
        if (!bars) {
            const reg = _pqReg.get(key), uAt = Number(meta.baseUpdatedAt || meta.updatedAt || 0), hasPr = Boolean(global.TVParquetRead?.hasRegistered?.(key, uAt)), reuseVfs = Boolean((hasPr || (reg && reg.updatedAt === uAt)) && fMs != null && tMs != null && meta.tier !== 'seconds' && opts.needAll !== true);
            const blob = reuseVfs ? { codec: meta.codec || 'parquet_zstd', payload: new Uint8Array([80, 65, 82, 49]), updatedAt: uAt } : await idbGet(BLOB_STORE, key);
            const canPushdown = Boolean(blob && String(blob.codec || '').startsWith('parquet') && fMs != null && tMs != null && Number(meta.schemaVer || 0) >= SCHEMA_VER && meta.tier !== 'seconds' && opts.needAll !== true);
            if (canPushdown) {
                bars = await decodeBars(blob, key, fMs, tMs, uAt, Number(meta.barCount || 0)); partialRead = bars.length > 0;
                if (!bars.length && _lastPqErr) { readFailed = true; readError = _lastPqErr; }
                else if (!bars.length && Number(meta.barCount || 0) > 0) { if (Number(meta.compressedBytes || 0) < 16777216) { bars = await decodeBars(blob, key, null, null, uAt, Number(meta.barCount || 0)); if (bars.length > 0) setHotBars(key, bars); } }
            } else {
                bars = blob ? await decodeBars(blob, key, null, null, uAt, Number(meta.barCount || 0)) : [];
                if (!bars.length && _lastPqErr) { readFailed = true; readError = _lastPqErr; }
                if (bars.length > 0 && !(Number(meta.deltaBars || 0) > 0)) setHotBars(key, bars);
            }
            if (Number(meta.deltaBars || 0) > 0) {
                if (!global.TVParquetDelta && typeof global.TVLazyLoadFeature === 'function') await global.TVLazyLoadFeature('features/tv_bar_cache/parquet_delta.js?v=20261224pd2', { immediate: true }).catch(() => {});
                if (global.TVParquetDelta?.mergeIntoRead) bars = await global.TVParquetDelta.mergeIntoRead(idbGet, BLOB_STORE, key, meta, bars, fMs, tMs, sliceBarsByMs);
                if (bars.length > 0 && readFailed) { readFailed = false; readError = ''; }
            }
        }
        let ranges = meta.ranges || [];
        if (meta.broker === 'FYERS' && Number(meta.schemaVer || 0) < SCHEMA_VER) {
            ranges = bars.length > 0
                ? [{ start: Math.floor(bars[0].time / 1000), end: Math.floor(bars[bars.length - 1].time / 1000), isEnd: false }]
                : [];
            meta.ranges = ranges;
            meta.schemaVer = SCHEMA_VER;
            setMemMeta(meta);
            const ep = _clearEpoch; idbPutMany([{ store: META_STORE, key, val: meta }], ep).catch(() => {});
        }
        if (meta.tier === 'seconds') {
            const trimmed = applySecondsRetention(bars, ranges, nowMs);
            bars = trimmed.bars;
            ranges = trimmed.ranges;
        }
        // Touch ALL cached timeframes for this ticker at most once/min so scrolling never spams IDB writes
        if (opts.touch !== false && (nowMs - Number(meta.lastOpenedAt || 0)) > 60000) touchSymbolAllTimeframes(broker, symbol, nowMs);

        const filtered = (!partialRead && fMs != null && tMs != null) ? sliceBarsByMs(bars, fMs, tMs) : bars;
        const covered = (fromSec != null && toSec != null) ? isRangeCovered(ranges, fromSec, Number(toSec)) : false;
        const isLargeParquet = Boolean(meta.tier !== 'seconds' && String(meta.codec || '').startsWith('parquet') && (Number(meta.compressedBytes || 0) >= 2097152 || Number(meta.barCount || 0) >= 100000));
        return { bars: filtered, allBars: partialRead ? [] : bars, ranges, tier: meta.tier, covered: readFailed ? false : covered, readFailed, readError, emptyVerified: _lastEmptyVerified, isLargeParquet, codec: meta.codec, updatedAt: Number(meta.updatedAt || 0) };
    }
    function touchSymbolAllTimeframes(broker, symbol, nowMs = Date.now()) {
        const br = String(broker || '').toUpperCase().trim(), rawSym = String(symbol || '').toUpperCase().trim(), bare = rawSym.includes(':') ? rawSym.split(':').pop() : rawSym;
        if (!bare) return 0;
        const writes = [];
        for (const m of _metaCache.values()) {
            if (!m || m.tier === 'daily' || (br && String(m.broker || '').toUpperCase() !== br)) continue;
            const ms = String(m.symbol || '').toUpperCase().trim(), mBare = ms.includes(':') ? ms.split(':').pop() : ms;
            if ((ms === rawSym || mBare === bare) && (nowMs - Number(m.lastOpenedAt || 0)) > 60000) { const updated = { ...m, lastOpenedAt: nowMs }; setMemMeta(updated); writes.push({ store: META_STORE, key: m.key, val: updated }); }
        }
        if (writes.length) { const ep = _clearEpoch; idbPutMany(writes, ep).catch(() => {}); }
        return writes.length;
    }
    function readCachedHot(broker, symbol, res, fromSec, toSec, opts = {}) {
        if (!_hydrated) return null;
        const key = makeSeriesKey(broker, symbol, res), meta = _metaCache.get(key), bars = getHotBars(key);
        if (!meta || !bars || !bars.length) return null;
        const ranges = meta.ranges || [], nowSec = Number(opts.nowSec || Math.floor(Date.now() / 1000));
        const gaps = findUncoveredGaps(ranges, fromSec, toSec, { nowSec, liveTailSec: Number(opts.liveTailSec || 0) });
        const planned = planGapRequests(gaps, { nowSec, liveTailSec: Number(opts.liveTailSec || 0), updatedAtMs: Number(meta.updatedAt || 0), marketClosed: Boolean(opts.marketClosed) });
        if (planned.length > 0) return null;
        if (opts.touch !== false) touchSymbolAllTimeframes(broker, symbol, Date.now());
        return { hit: true, bars: sliceBarsByMs(bars, Number(fromSec) * 1000, Number(toSec) * 1000), nextBarTimeSec: findNextEarlierBarSec(bars, fromSec), isEnd: ranges.some((r) => r.isEnd && r.start <= fromSec) };
    }

    async function getMeta(broker, symbol, res) {
        await hydrateMeta();
        const key = makeSeriesKey(broker, symbol, res);
        return _metaCache.get(key) || await idbGet(META_STORE, key);
    }

    async function recordCallAttempt(broker, symbol, res, entry = {}) {
        await hydrateMeta();
        const key = makeSeriesKey(broker, symbol, res);
        const nowMs = Date.now(), opEpoch = _clearEpoch;
        return withKeyLock(key, async () => {
            if (opEpoch !== _clearEpoch) return null;
            let meta = _metaCache.get(key) || await idbGet(META_STORE, key);
            if (!meta) {
                meta = { key, broker: String(broker || 'FYERS').toUpperCase(), symbol: String(symbol || '').toUpperCase().trim(), res: canonResolution(res), tier: classifyResolution(res), schemaVer: SCHEMA_VER, ranges: [], failedSpans: [], callHistory: [], barCount: 0, codec: 'none', compressedBytes: 0, earliestMs: 0, latestMs: 0, lastOpenedAt: nowMs, updatedAt: nowMs };
            }
            const fSec = Math.floor(Number(entry.fromSec || 0)), tSec = Math.ceil(Number(entry.toSec || 0));
            const ok = Boolean(entry.ok), reqSec = Math.max(0, tSec - fSec);
            const overlapSec = Number.isFinite(entry.preOverlapSec) ? Math.min(reqSec, Math.max(0, Number(entry.preOverlapSec))) : calcSpanOverlapSec(meta.ranges || [], fSec, tSec);
            const newSec = Math.max(0, reqSec - overlapSec), overlapPct = reqSec > 0 ? Math.round((overlapSec / reqSec) * 100) : 0;
            const coverageState = overlapPct >= 99 ? 'duplicate' : (overlapPct > 0 ? 'partial' : 'new');
            const logItem = { atMs: nowMs, fromSec: fSec, toSec: tSec, reqSec, overlapSec, newSec, overlapPct, coverageState, reason: String(entry.reason || 'auto'), endpoint: String(entry.endpoint || ''), status: Number(entry.status || 0), ok, outcome: String(entry.outcome || (ok ? 'ok' : 'failed')), bars: Number(entry.barsCount || 0), error: String(entry.error || '').slice(0, 90), tvFromSec: Number(entry.tvFromSec || 0), tvToSec: Number(entry.tvToSec || 0), gotFromSec: Number(entry.gotFromSec || 0), gotToSec: Number(entry.gotToSec || 0), rawBytes: Number(entry.rawBytes || 0), spanNote: String(entry.spanNote || ''), fallbackFrom: String(entry.fallbackFrom || '').slice(0, 90), completeness: String(entry.completeness || (ok ? 'full' : 'failed')) };
            const callHistory = Array.isArray(meta.callHistory) ? meta.callHistory.slice(-29) : [];
            callHistory.push(logItem);
            const ws = { totalCalls: 0, newCalls: 0, partialCalls: 0, duplicateCalls: 0, totalReqSec: 0, totalOverlapSec: 0, ...(meta.wasteStats || {}) };
            ws.totalCalls++; ws.totalReqSec += reqSec; ws.totalOverlapSec += overlapSec;
            if (coverageState === 'duplicate' && logItem.reason !== 'force_refresh') ws.duplicateCalls++;
            else if (coverageState === 'partial') ws.partialCalls++;
            else ws.newCalls++;
            let failedSpans = Array.isArray(meta.failedSpans) ? meta.failedSpans.slice() : [];
            if (ok && tSec > fSec) failedSpans = subtractCoveredFromSpans(failedSpans, fSec, tSec);
            else if (!ok && tSec > fSec) {
                const prevIdx = failedSpans.findIndex((s) => s && s.from === fSec && s.to === tSec);
                const rec = { from: fSec, to: tSec, status: logItem.status, error: logItem.error, attempts: (prevIdx >= 0 ? (failedSpans[prevIdx].attempts || 1) + 1 : 1), atMs: nowMs };
                if (prevIdx >= 0) failedSpans[prevIdx] = rec; else failedSpans.push(rec);
            }
            const nextMeta = { ...meta, callHistory, lastCallStatus: logItem, wasteStats: ws, failedSpans: failedSpans.slice(-30) };
            if (opEpoch !== _clearEpoch) return null;
            setMemMeta(nextMeta);
            await idbPutMany([{ store: META_STORE, key, val: nextMeta }], opEpoch);
            return nextMeta;
        });
    }

    function getSeriesReport(meta, nowMs = Date.now()) {
        if (!meta) return null;
        const ranges = mergeCoverageRanges(meta.ranges || []), nowSec = Math.floor(nowMs / 1000), spanStartSec = ranges.length ? ranges[0].start : (meta.earliestMs ? Math.floor(meta.earliestMs / 1000) : 0), spanEndSec = ranges.length ? ranges[ranges.length - 1].end : (meta.latestMs ? Math.ceil(meta.latestMs / 1000) : 0);
        const internalGaps = (spanEndSec > spanStartSec) ? findUncoveredGaps(ranges, spanStartSec, spanEndSec, { nowSec, liveTailSec: 0 }) : [], failedSpans = Array.isArray(meta.failedSpans) ? meta.failedSpans.filter((s) => s && s.to > s.from) : [];
        const pinInfo = global.TVPaperCachePin?.isSeriesPinned?.(meta), isPinnedSec = Boolean(pinInfo?.pinned && meta.tier === 'seconds');
        let ttlInfo = pinInfo?.pinned ? { neverExpires: !isPinnedSec, pinnedByPaper: true, pinnedAccounts: pinInfo.accountNames, expiresAtMs: isPinnedSec && meta.earliestMs > 0 ? meta.earliestMs + SECONDS_RETENTION_MS : 0, remainingMs: isPinnedSec && meta.earliestMs > 0 ? Math.max(0, meta.earliestMs + SECONDS_RETENTION_MS - nowMs) : Infinity, label: isPinnedSec ? '30d rolling cap (Paper pinned)' : pinInfo.label } : { neverExpires: true, expiresAtMs: 0, remainingMs: Infinity, label: 'Forever (Daily+)' };
        if (meta.tier !== 'daily' && !pinInfo?.pinned) {
            const idleExp = Number(meta.lastOpenedAt || meta.updatedAt || nowMs) + INTRADAY_IDLE_TTL_MS;
            const secExp = (meta.tier === 'seconds' && meta.earliestMs > 0) ? (meta.earliestMs + SECONDS_RETENTION_MS) : Infinity;
            const expiresAtMs = Math.min(idleExp, secExp), remainingMs = Math.max(0, expiresAtMs - nowMs), hrs = Math.floor(remainingMs / 3600000);
            ttlInfo = { neverExpires: false, expiresAtMs, remainingMs, label: remainingMs <= 0 ? 'Expired (Pending Clean)' : (hrs >= 24 ? `${Math.floor(hrs / 24)}d ${hrs % 24}h left` : `${hrs}h left`) };
        }
        return { key: meta.key, broker: meta.broker, symbol: meta.symbol, res: meta.res, tier: meta.tier, barCount: Number(meta.barCount || 0), deltaBars: Number(meta.deltaBars || 0), deltaBytes: Number(meta.deltaBytes || 0), codec: meta.codec || 'none', compressedBytes: Number(meta.compressedBytes || 0), earliestMs: Number(meta.earliestMs || 0), latestMs: Number(meta.latestMs || 0), spanStartSec, spanEndSec, ranges, internalGaps, failedSpans, isEndReached: ranges.some((r) => Boolean(r.isEnd)), lastCall: meta.lastCallStatus || null, wasteStats: meta.wasteStats || { totalCalls: 0, newCalls: 0, partialCalls: 0, duplicateCalls: 0, totalReqSec: 0, totalOverlapSec: 0 }, callHistory: Array.isArray(meta.callHistory) ? meta.callHistory.slice().reverse() : [], updatedAt: Number(meta.updatedAt || 0), ttlInfo };
    }
    async function listAllCaches(nowMs = Date.now()) {
        await hydrateMeta();
        return (await idbGetAll(META_STORE)).map((m) => getSeriesReport(m, nowMs)).filter(Boolean).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    async function clearLegacyFyersDb(broker = null, symbol = null, res = null) {
        if (typeof indexedDB === 'undefined' || (broker && String(broker).toUpperCase() !== 'FYERS')) return true;
        return new Promise((resolve) => {
            try {
                const req = indexedDB.open('fyers_cache_db');
                req.onsuccess = (e) => {
                    const db = e.target.result;
                    try {
                        const stores = ['history', 'deep_history', 'deep_history_ranges', 'deep_history_bars'].filter((s) => db.objectStoreNames.contains(s));
                        if (!stores.length) { db.close?.(); return resolve(true); }
                        const tx = db.transaction(stores, 'readwrite');
                        if (!symbol) { for (const s of stores) tx.objectStore(s).clear(); }
                        else {
                            const sym = String(symbol).toUpperCase().trim(), rc = canonResolution(res), ks = [`${sym}_${res}`, `${sym}_${rc}`, `${sym}_${rc === 'D' ? '1D' : rc}`];
                            if (db.objectStoreNames.contains('deep_history_ranges')) for (const k of ks) tx.objectStore('deep_history_ranges').delete(k);
                            if (db.objectStoreNames.contains('deep_history_bars')) { const bs = tx.objectStore('deep_history_bars'); if (bs.indexNames?.contains('symbol_res')) for (const k of ks) { const cr = bs.index('symbol_res').openKeyCursor(IDBKeyRange.only(k)); cr.onsuccess = () => { if (cr.result) { bs.delete(cr.result.primaryKey); cr.result.continue(); } }; } }
                        }
                        tx.oncomplete = () => { db.close?.(); resolve(true); }; tx.onerror = tx.onabort = () => { db.close?.(); resolve(false); };
                    } catch (_) { db.close?.(); resolve(false); }
                };
                req.onerror = req.onblocked = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }
    async function deleteSeries(broker, symbol, res) {
        const key = makeSeriesKey(broker, symbol, res); _pqReg.delete(key); global.TVParquetRead?.invalidate?.(key); global.TVParquetDelta?.evict?.(key); await global.TVPartitionStore?.deleteSeries?.(key)?.catch?.(() => {}); await clearLegacyFyersDb(broker, symbol, res);
        return withKeyLock(key, async () => { _metaCache.delete(key); _hotBars.delete(key); return await idbPutMany([{ store: META_STORE, op: 'delete', key }, { store: BLOB_STORE, op: 'delete', key }, { store: BLOB_STORE, op: 'delete', key: `${key}#delta` }]); });
    }
    async function clearAllCaches() {
        _clearEpoch++; _metaCache.clear(); _hotBars.clear(); _pqReg.clear(); global.TVParquetRead?.clear?.(); global.TVParquetDelta?.evict?.('');
        if (global._barsCache && typeof global._barsCache === 'object') for (const k of Object.keys(global._barsCache)) delete global._barsCache[k];
        if (global.BarLimitManager?.resetCounts) try { global.BarLimitManager.resetCounts(); } catch (_) {}
        const db = await openDb();
        const ok = db ? await new Promise((r) => { try { const tx = db.transaction([META_STORE, BLOB_STORE], 'readwrite'); tx.objectStore(META_STORE).clear(); tx.objectStore(BLOB_STORE).clear(); tx.oncomplete = () => r(true); tx.onerror = tx.onabort = () => r(false); } catch (_) { r(false); } }) : false;
        return Boolean(ok && (await clearLegacyFyersDb()));
    }

    async function resetSeriesCoverage(broker, symbol, res, opts = {}) {
        const key = makeSeriesKey(broker, symbol, res);
        return withKeyLock(key, async () => {
            const meta = _metaCache.get(key) || await idbGet(META_STORE, key);
            if (!meta) return false;
            if (opts && opts.purgeBars) {
                _metaCache.delete(key); _hotBars.delete(key); global.TVParquetDelta?.evict?.(key);
                return await idbPutMany([{ store: META_STORE, op: 'delete', key }, { store: BLOB_STORE, op: 'delete', key }, { store: BLOB_STORE, op: 'delete', key: `${key}#delta` }]);
            }
            let nextRanges = [];
            if (opts && Number.isFinite(opts.fromSec) && Number.isFinite(opts.toSec)) {
                nextRanges = subtractCoveredFromSpans(meta.ranges || [], opts.fromSec, opts.toSec);
            }
            const nextMeta = { ...meta, ranges: nextRanges, failedSpans: [], schemaVer: SCHEMA_VER, updatedAt: Date.now() };
            setMemMeta(nextMeta);
            return await idbPutMany([{ store: META_STORE, key, val: nextMeta }]);
        });
    }

    function hasCachedSymbol(broker, symbol, res) {
        const meta = _metaCache.get(makeSeriesKey(broker, symbol, res));
        return Boolean(meta && meta.barCount > 0);
    }

    async function pruneStaleCaches(nowMs = Date.now()) {
        await hydrateMeta();
        const allMeta = await idbGetAll(META_STORE);
        const writes = [];
        let removed = 0;
        let trimmedSeconds = 0;
        const idleCutoff = nowMs - INTRADAY_IDLE_TTL_MS;

        for (const m of allMeta) {
            if (!m || !m.key) continue;
            // Rule: Daily+ data NEVER deleted regardless of inactivity or offline tokens
            const isPinned = Boolean(global.TVPaperCachePin?.isSeriesPinned?.(m)?.pinned);
            if (m.tier === 'daily') continue;
            const lastAccess = Number(m.lastOpenedAt || m.updatedAt || 0);
            if (!isPinned && lastAccess > 0 && lastAccess < idleCutoff) {
                _metaCache.delete(m.key); _hotBars.delete(m.key);
                writes.push({ store: META_STORE, op: 'delete', key: m.key }, { store: BLOB_STORE, op: 'delete', key: m.key });
                removed++; continue;
            }
            if (m.tier === 'seconds' && m.earliestMs > 0 && m.earliestMs < nowMs - SECONDS_RETENTION_MS) {
                const blob = await idbGet(BLOB_STORE, m.key);
                if (blob) {
                    const bars = await decodeBars(blob, m.key), trimmed = applySecondsRetention(bars, m.ranges, nowMs);
                    if (!trimmed.bars.length) {
                        _metaCache.delete(m.key); _hotBars.delete(m.key);
                        writes.push({ store: META_STORE, op: 'delete', key: m.key }, { store: BLOB_STORE, op: 'delete', key: m.key });
                        removed++;
                    } else if (trimmed.bars.length < bars.length) {
                        const enc = await encodeBars(trimmed.bars, m.key); setHotBars(m.key, trimmed.bars);
                        const nextMeta = { ...m, ranges: trimmed.ranges, barCount: trimmed.bars.length, codec: enc.codec, compressedBytes: enc.payload.byteLength, earliestMs: trimmed.bars[0].time, latestMs: trimmed.bars[trimmed.bars.length - 1].time, updatedAt: nowMs };
                        setMemMeta(nextMeta);
                        writes.push({ store: META_STORE, key: m.key, val: nextMeta }, { store: BLOB_STORE, key: m.key, val: { key: m.key, codec: enc.codec, payload: enc.payload, updatedAt: nowMs } });
                        trimmedSeconds++;
                    }
                }
            }
        }
        if (writes.length > 0) await idbPutMany(writes);
        return { removed, trimmedSeconds };
    }

    function wrapMt5Api(mt5Api = global.MT5API) {
        if (global.TVMt5BarCache && typeof global.TVMt5BarCache.wrapMt5Api === 'function') return global.TVMt5BarCache.wrapMt5Api(mt5Api);
        if (!mt5Api || typeof mt5Api.fetchBars !== 'function' || mt5Api._tvBarCacheWrapped) return;
        const origFetchBars = mt5Api._tvOrigFetchBars || mt5Api.fetchBars.bind(mt5Api);
        mt5Api._tvOrigFetchBars = origFetchBars;
        mt5Api.fetchBars = async function (symbol, resolution, from = null, to = null, count = 500, accountId = null, opts = {}) {
            const cleanSym = String(symbol || 'EURUSD').split(':').pop().toUpperCase().trim();
            const acc = accountId ? ((mt5Api.accounts || []).find((a) => a && String(a.id) === String(accountId)) || mt5Api.getActiveAccount?.()) : mt5Api.getActiveAccount?.();
            const srv = String(acc?.server || '').toUpperCase().trim().replace(/[^A-Z0-9-]+/g, '_').replace(/^_+|_+$/g, '');
            const brNs = srv ? `MT5@${srv}` : (acc?.id || accountId ? `MT5@ACC_${String(acc?.id || accountId).toUpperCase().replace(/[^A-Z0-9-]+/g, '_')}` : 'MT5');
            const isRanged = Boolean(from && to && Number(to) > Number(from) && !(opts && opts.fastBoot));
            if (isRanged) {
                const cached = await readBars(brNs, cleanSym, resolution, from, to);
                if (cached.covered && cached.bars.length > 0) return cached.bars;
            }
            const liveBars = await origFetchBars(symbol, resolution, from, to, count, accountId, opts);
            if (Array.isArray(liveBars) && liveBars.length > 0) {
                const reqFrom = isRanged ? Number(from) : Math.floor(liveBars[0].time / 1000), reqTo = isRanged ? Number(to) : Math.ceil(liveBars[liveBars.length - 1].time / 1000);
                const maybeCap = liveBars.length >= Math.max(50, Number(count) || 500);
                if (isStrict3TF(resolution)) saveBars(brNs, cleanSym, resolution, liveBars, { fromSec: maybeCap ? Math.floor(liveBars[0].time / 1000) : reqFrom, toSec: maybeCap ? Math.ceil(liveBars[liveBars.length - 1].time / 1000) : reqTo, isEnd: false, verifiedHttp200: !maybeCap, maxBarsInChunk: Math.max(50, Number(count) || 500) }).catch(() => {});
                return liveBars;
            }
            if (!(opts && opts.noCacheFallback)) { const nowSec = Math.floor(Date.now() / 1000), cached = await readBars(brNs, cleanSym, resolution, from != null ? Number(from) : nowSec - 90 * 86400, to != null ? Number(to) : nowSec); if (cached.bars.length > 0) return cached.bars; }
            return liveBars;
        };
        mt5Api._tvBarCacheWrapped = true;
    }

    async function saveRawParquet(broker, symbol, res, payload, info = {}) { if (!isStrict3TF(res)) return { saved: 0, codec: 'none', confirmedDb: false, skippedDerived: true }; await hydrateMeta();
        const u8 = payload instanceof Uint8Array ? payload : (payload ? new Uint8Array(payload) : null);
        if (!u8 || !u8.byteLength || !(Number(info.barCount) > 0)) return { saved: 0, codec: 'none', confirmedDb: false };
        const key = makeSeriesKey(broker, symbol, res), tier = classifyResolution(res), nowMs = Date.now(), opEpoch = _clearEpoch;
        return withKeyLock(key, async () => {
            if (opEpoch !== _clearEpoch) return { saved: 0, codec: 'none', confirmedDb: false, abortedByFlush: true };
            const existingMeta = await idbGet(META_STORE, key) || _metaCache.get(key), existingBlob = existingMeta ? await idbGet(BLOB_STORE, key) : null;
            const eMs = Number(info.earliestMs || 0), lMs = Number(info.latestMs || 0), merger = global.TVParquetMerge;
            let f = { payload: u8, codec: String(info.codec || 'parquet_zstd_7'), barCount: Number(info.barCount), earliestMs: eMs, latestMs: lMs, refused: false };
            if (existingBlob && existingMeta && !merger?.isIncomingSuperset?.(existingMeta, info)) {
                f = merger ? await merger.mergeParquetBlobs(existingBlob, existingMeta, u8, info) : { ...f, refused: true, reason: 'Parquet merge unavailable' };
                if (f.refused) return { saved: 0, codec: 'none', confirmedDb: false, refusedOverwrite: true, reason: f.reason || 'Would overwrite wider cache' };
            }
            const fSec = Number(info.fromSec || (eMs > 0 ? Math.floor(eMs / 1000) : 0)), tSec = Number(info.toSec || (lMs > 0 ? Math.ceil(lMs / 1000) : 0)), finCap = Math.floor(nowMs / 1000) - getResolutionIntervalSec(res), mergedRanges = mergeCoverageRanges(existingMeta?.ranges || [], tSec > fSec && finCap > fSec ? { start: fSec, end: Math.min(tSec, finCap), isEnd: Boolean(info.isEnd) } : null);
            const meta = { key, broker: String(broker || 'MT5').toUpperCase(), symbol: String(symbol || '').toUpperCase().trim(), res: canonResolution(res), tier, schemaVer: SCHEMA_VER, ranges: mergedRanges, failedSpans: [], callHistory: Array.isArray(existingMeta?.callHistory) ? existingMeta.callHistory.slice(-30) : [], lastCallStatus: existingMeta?.lastCallStatus || null, wasteStats: existingMeta?.wasteStats || null, baseBarCount: f.barCount, baseUpdatedAt: nowMs, deltaBars: 0, deltaBytes: 0, deltaUpdatedAt: 0, barCount: f.barCount, codec: f.codec, compressedBytes: f.payload.byteLength, earliestMs: f.earliestMs, latestMs: f.latestMs, lastOpenedAt: nowMs, updatedAt: nowMs };
            _hotBars.delete(key); _pqReg.delete(key); global.TVParquetRead?.invalidate?.(key); global.TVParquetDelta?.evict?.(key); const wroteOk = await idbPutMany([{ store: META_STORE, key, val: meta }, { store: BLOB_STORE, key, val: { key, codec: f.codec, payload: f.payload, updatedAt: nowMs } }, { store: BLOB_STORE, op: 'delete', key: `${key}#delta` }], opEpoch);
            const confirmedDb = Boolean(wroteOk && opEpoch === _clearEpoch); if (confirmedDb) { setMemMeta(meta); global.TVBarCacheTabSync?.notifySeriesUpdated?.(meta); } return { saved: meta.barCount, codec: f.codec, ranges: confirmedDb ? mergedRanges : [], merged: Boolean(f.merged), confirmedDb };
        });
    }
    hydrateMeta().catch(() => {}); wrapMt5Api();
    global.TVBarCache = {
        canonResolution, classifyResolution, getResolutionIntervalSec, makeSeriesKey, sanitizeBars,
        mergeCoverageRanges, computeSafeCoveredRange, findUncoveredGaps, isRangeCovered,
        planGapRequests, subtractCoveredFromSpans, calcSpanOverlapSec, findNextEarlierBarSec,
        saveBars, saveRawParquet, readBars, readCachedHot, touchSymbolAllTimeframes, sliceBarsByMs, recordCallAttempt, getSeriesReport, listAllCaches,
        deleteSeries, clearAllCaches, resetSeriesCoverage, getMeta, hasCachedSymbol, getClearEpoch: () => _clearEpoch,
        evictHot: (k) => { _hotBars.delete(k); _metaCache.delete(k); _pqReg.delete(k); global.TVParquetRead?.invalidate?.(k); }, pruneStaleCaches, wrapMt5Api, encodeBars, decodeBars
    };
})(typeof window !== 'undefined' ? window : globalThis);
