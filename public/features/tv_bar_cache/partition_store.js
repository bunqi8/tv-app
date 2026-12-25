/* OPFS + IndexedDB Partitioned Parquet Store (`window.TVPartitionStore`).
 * Stores base-TF market data cleanly using `TVPartitionPlan`:
 *   - 1T / *T  : daily          (`YYYY-MM-DD.parquet`)
 *   - 5S / *S  : monthly_2m     (`YYYY-MM.parquet`, prev full month + active month; 3rd pruned instantly)
 *   - 1 / 1m   : yearly         (`YYYY.parquet`, sealed immutable past years)
 *   - D / 1D   : single_forever (`all.parquet`, never expires)
 * Uses OPFS primary (outside V8 heap, zero IDB structured-clone stalls) with automatic
 * IndexedDB (`tv_bar_partitions_v1`) fallback, Web Locks per `(key, partId)`, SHA-256
 * verification, lossless scaled-INT64 Parquet reads, and zero-loss lazy migration from
 * existing monolithic `tv_compressed_bar_cache_v1` blobs. */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_bar_partitions_v1';
    const MAN_STORE = 'manifests';
    const CHK_STORE = 'chunks';
    const OPFS_ROOT = 'tv_bar_partitions_v1';
    const _manCache = new Map();
    let _dbPromise = null;
    let _opfsOk = null;
    let _seq = 0;

    const P = () => root.TVPartitionPlan;

    async function sha256Hex(u8) {
        try {
            if (!root.crypto?.subtle) return '';
            const buf = await root.crypto.subtle.digest('SHA-256', u8 instanceof Uint8Array ? u8 : new Uint8Array(u8));
            return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
        } catch (_) { return ''; }
    }

    function openDb() {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(MAN_STORE)) db.createObjectStore(MAN_STORE, { keyPath: 'key' });
                    if (!db.objectStoreNames.contains(CHK_STORE)) db.createObjectStore(CHK_STORE, { keyPath: 'id' });
                };
                req.onsuccess = (e) => resolve(e.target.result);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        return _dbPromise;
    }

    async function idbOp(storeName, mode, fn) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, mode);
                const req = fn(tx.objectStore(storeName));
                if (!req) { tx.oncomplete = () => resolve(true); tx.onerror = tx.onabort = () => resolve(false); return; }
                req.onsuccess = () => resolve(req.result ?? null);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
    }

    async function getOpfsRoot() {
        if (_opfsOk === false) return null;
        if (!root.navigator?.storage?.getDirectory) { _opfsOk = false; return null; }
        try {
            const top = await root.navigator.storage.getDirectory();
            const dir = await top.getDirectoryHandle(OPFS_ROOT, { create: true });
            _opfsOk = true;
            return dir;
        } catch (_) { _opfsOk = false; return null; }
    }

    function chunkId(key, partId) { return `${key}::${partId}`; }

    async function putChunkBytes(key, partId, u8) {
        const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
        const dir = await getOpfsRoot();
        if (dir) {
            try {
                const sd = await dir.getDirectoryHandle(P().safeDirToken(key), { create: true });
                const fh = await sd.getFileHandle(`${partId}.parquet`, { create: true });
                const w = await fh.createWritable();
                await w.write(bytes);
                await w.close();
                return 'opfs';
            } catch (_) {}
        }
        const ok = await idbOp(CHK_STORE, 'readwrite', (st) => st.put({ id: chunkId(key, partId), payload: bytes, updatedAt: Date.now() }));
        return ok !== null ? 'idb' : '';
    }

    async function getChunkBytes(key, partId, storage = '') {
        if (storage !== 'idb') {
            const dir = await getOpfsRoot();
            if (dir) {
                try {
                    const sd = await dir.getDirectoryHandle(P().safeDirToken(key), { create: false });
                    const fh = await sd.getFileHandle(`${partId}.parquet`, { create: false });
                    const f = await fh.getFile();
                    return new Uint8Array(await f.arrayBuffer());
                } catch (_) {}
            }
        }
        const rec = await idbOp(CHK_STORE, 'readonly', (st) => st.get(chunkId(key, partId)));
        return rec?.payload ? (rec.payload instanceof Uint8Array ? rec.payload : new Uint8Array(rec.payload)) : null;
    }

    async function delChunkBytes(key, partId) {
        const dir = await getOpfsRoot();
        if (dir) {
            try {
                const sd = await dir.getDirectoryHandle(P().safeDirToken(key), { create: false });
                await sd.removeEntry(`${partId}.parquet`);
            } catch (_) {}
        }
        await idbOp(CHK_STORE, 'readwrite', (st) => st.delete(chunkId(key, partId)));
    }

    async function withSeriesLock(key, fn) {
        if (root.TVBarCacheTabSync?.withCrossTabLock) return root.TVBarCacheTabSync.withCrossTabLock(`part_man::${key}`, fn);
        return fn();
    }

    async function getManifest(key, opts = {}) {
        if (!opts.fresh && _manCache.has(key)) return _manCache.get(key);
        const rec = await idbOp(MAN_STORE, 'readonly', (st) => st.get(key));
        if (rec) _manCache.set(key, rec);
        else _manCache.delete(key);
        return rec || null;
    }

    async function putManifest(man) {
        if (!man?.key) return false;
        const next = { ...man, updatedAt: Date.now() };
        _manCache.set(man.key, next);
        const ok = await idbOp(MAN_STORE, 'readwrite', (st) => st.put(next));
        return ok !== null;
    }

    async function listManifests() {
        const rows = await idbOp(MAN_STORE, 'readonly', (st) => st.getAll());
        return Array.isArray(rows) ? rows : [];
    }

    function summarizeManifest(man) {
        const parts = Object.entries(man?.partitions || {});
        let bars = 0, bytes = 0, minMs = Infinity, maxMs = 0, sealed = 0;
        for (const [, p] of parts) {
            if (!p) continue;
            bars += Number(p.bars || 0);
            bytes += Number(p.bytes || 0);
            if (p.min_ms > 0 && p.min_ms < minMs) minMs = Number(p.min_ms);
            if (p.max_ms > maxMs) maxMs = Number(p.max_ms);
            if (p.state === 'sealed') sealed++;
        }
        return { partCount: parts.length, sealedCount: sealed, openCount: parts.length - sealed, bars, bytes, minMs: Number.isFinite(minMs) ? minMs : 0, maxMs, policy: man?.policy || '', storage: man?.storage || 'idb' };
    }

    async function encodePartitionParquet(db, bars, keyHash, partId) {
        const clean = bars.slice().sort((a, b) => a.time - b.time);
        const scale = P().detectPriceScale(clean);
        const sfx = `${keyHash}_${partId}_${++_seq}`;
        const csvName = `tv_pt_${sfx}.csv`, pqName = `tv_pt_${sfx}.parquet`;
        let conn = null;
        try {
            const lines = ['time,open,high,low,close,volume'];
            for (let i = 0; i < clean.length; i++) {
                const b = clean[i];
                if (scale > 0) lines.push(`${Math.round(b.time)},${Math.round(b.open * scale)},${Math.round(b.high * scale)},${Math.round(b.low * scale)},${Math.round(b.close * scale)},${b.volume || 0}`);
                else lines.push(`${Math.round(b.time)},${b.open},${b.high},${b.low},${b.close},${b.volume || 0}`);
            }
            await db.registerFileText(csvName, lines.join('\n'));
            conn = await db.connect();
            const ohlcCast = scale > 0
                ? 'CAST(open AS BIGINT) AS open, CAST(high AS BIGINT) AS high, CAST(low AS BIGINT) AS low, CAST(close AS BIGINT) AS close'
                : 'CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high, CAST(low AS DOUBLE) AS low, CAST(close AS DOUBLE) AS close';
            await conn.query(`COPY (SELECT CAST(time AS BIGINT) AS time, ${ohlcCast}, CAST(volume AS DOUBLE) AS volume FROM read_csv_auto('${csvName}', header=true) ORDER BY time) TO '${pqName}' (FORMAT PARQUET, COMPRESSION ZSTD)`);
            const buf = await db.copyFileToBuffer(pqName);
            const u8 = buf && buf.byteLength ? new Uint8Array(buf) : null;
            return { u8, codec: scale > 0 ? 'parquet_zstd_i64' : 'parquet_zstd', priceScale: scale, bars: clean.length, minMs: Math.round(clean[0].time), maxMs: Math.round(clean[clean.length - 1].time) };
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(csvName); } catch (_) {}
            try { await db.dropFile?.(pqName); } catch (_) {}
        }
    }

    async function decodeChunkWithDuck(db, u8, priceScale, fMs, tMs) {
        const pqName = `tv_prd_${++_seq}.parquet`;
        let conn = null;
        try {
            await db.registerFileBuffer(pqName, u8.slice());
            conn = await db.connect();
            const sc = Number(priceScale || 0);
            const whereSql = (fMs != null && tMs != null) ? ` WHERE time >= ${Math.floor(fMs)} AND time <= ${Math.ceil(tMs)}` : '';
            const cols = sc > 0
                ? `time, CAST(open AS DOUBLE) / ${sc}.0 AS open, CAST(high AS DOUBLE) / ${sc}.0 AS high, CAST(low AS DOUBLE) / ${sc}.0 AS low, CAST(close AS DOUBLE) / ${sc}.0 AS close, volume`
                : 'time, open, high, low, close, volume';
            const res = await conn.query(`SELECT ${cols} FROM read_parquet('${pqName}')${whereSql} ORDER BY time`);
            const cT = res.getChild?.('time'), cO = res.getChild?.('open'), cH = res.getChild?.('high'), cL = res.getChild?.('low'), cC = res.getChild?.('close'), cV = res.getChild?.('volume');
            if (cT && cO && cH && cL && cC && cV) {
                const n = Number(res.numRows || 0), out = new Array(n);
                for (let i = 0; i < n; i++) out[i] = { time: Number(cT.get(i)), open: Number(cO.get(i)), high: Number(cH.get(i)), low: Number(cL.get(i)), close: Number(cC.get(i)), volume: Number(cV.get(i)) };
                return out;
            }
            return res.toArray().map((r) => ({ time: Number(r.time), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: Number(r.volume) }));
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(pqName); } catch (_) {}
        }
    }

    async function writeRawChunk(broker, symbol, res, partId, u8, info = {}) {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes) return { ok: false, error: `Derived TF '${res}' rejected` };
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes}`;
        return withSeriesLock(key, async () => {
            const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
            const gotSha = await sha256Hex(bytes);
            if (info.sha256 && gotSha && gotSha !== String(info.sha256).toLowerCase()) {
                return { ok: false, error: 'SHA-256 mismatch' };
            }
            const pol = plan.policyForRes(normRes);
            // Always re-read fresh manifest from IDB under series lock so sibling tabs never clobber partitions
            const man = (await getManifest(key, { fresh: true })) || { schema_ver: plan.SCHEMA_VER, key, broker: String(broker || '').toUpperCase(), symbol: String(symbol || '').toUpperCase(), res: normRes, policy: pol.mode, tier: pol.tier, tz_basis: 'utc_epoch_ms', storage: 'opfs', partitions: {} };
            const prevPart = man.partitions?.[partId] || null;
            const incBars = Number(info.bars || 0);
            // Immutable seal guard: completed sealed years never change unless user explicitly forces refresh
            if (prevPart && prevPart.state === 'sealed' && Number(prevPart.bars || 0) > 0 && !info.forceRefresh) {
                return { ok: true, skippedSealed: true, storage: prevPart.storage || man.storage || 'opfs', sha256: prevPart.sha256 || '', bytes: Number(prevPart.bytes || 0), bars: Number(prevPart.bars || 0), partId };
            }
            if (prevPart && Number(prevPart.bars || 0) > incBars && !info.forceRefresh) {
                return { ok: true, skippedDowngrade: true, storage: prevPart.storage || man.storage || 'opfs', sha256: prevPart.sha256 || '', bytes: Number(prevPart.bytes || 0), bars: Number(prevPart.bars || 0), partId };
            }
            const storage = await putChunkBytes(key, partId, bytes);
            if (!storage) return { ok: false, error: 'Storage write failed' };
            const shouldSeal = pol.mode === 'yearly' || pol.mode === 'daily' || pol.mode === 'monthly_2m'
                ? Boolean(info.state === 'sealed' || (incBars > 0 && plan.isPartitionSealed(normRes, partId, Date.now(), 0, true)))
                : false;
            man.storage = storage;
            man.partitions[partId] = {
                sha256: gotSha || String(info.sha256 || ''),
                bytes: bytes.byteLength,
                bars: incBars,
                min_ms: Number(info.minMs || 0),
                max_ms: Number(info.maxMs || 0),
                codec: String(info.codec || 'parquet_zstd'),
                price_scale: Number(info.priceScale || 0),
                state: shouldSeal ? 'sealed' : 'open',
                source: String(info.source || prevPart?.source || 'live'),
                storage,
                updated_at: Date.now(),
            };
            if (pol.mode === 'daily') {
                const cutoff = new Date(Date.now() - plan.ROLLING_30D_MS).toISOString().slice(0, 10);
                for (const pid of Object.keys(man.partitions)) {
                    if (pid < cutoff) { await delChunkBytes(key, pid); delete man.partitions[pid]; }
                }
            } else if (pol.mode === 'monthly_2m' && plan.currentAndPrevYm) {
                const { prevYm } = plan.currentAndPrevYm(Date.now());
                // Strictly keep prev full month + current active month; remove 3rd-oldest & legacy rolling_30d instantly!
                for (const pid of Object.keys(man.partitions)) {
                    if (pid === 'rolling_30d' || pid < prevYm) { await delChunkBytes(key, pid); delete man.partitions[pid]; }
                }
            }
            const ok = await putManifest(man);
            return { ok, storage, sha256: gotSha, bytes: bytes.byteLength, partId };
        });
    }

    async function readBars(broker, symbol, res, fromSec, toSec) {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes) return { hit: false, bars: [] };
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes}`;
        const man = await getManifest(key);
        if (!man || !Object.keys(man.partitions || {}).length) return { hit: false, bars: [] };
        let db = root.db;
        if (!db && typeof root._tvWaitForDuckDB === 'function') db = await root._tvWaitForDuckDB(8000);
        if (!db) return { hit: false, bars: [], error: 'duckdb_unavailable' };
        const fMs = fromSec != null ? Number(fromSec) * 1000 : null;
        const tMs = toSec != null ? Number(toSec) * 1000 : null;
        const wantIds = plan.listPartitionsForRange(normRes, fMs ?? 0, tMs ?? Date.now()).filter((pid) => man.partitions[pid]);
        if (!wantIds.length) return { hit: true, bars: [], partCount: 0 };
        const all = [];
        for (const pid of wantIds) {
            const pMeta = man.partitions[pid];
            const bytes = await getChunkBytes(key, pid, pMeta.storage || man.storage);
            if (!bytes) continue;
            const partBars = await decodeChunkWithDuck(db, bytes, pMeta.price_scale, fMs, tMs);
            for (let i = 0; i < partBars.length; i++) all.push(partBars[i]);
        }
        all.sort((a, b) => a.time - b.time);
        return { hit: true, bars: all, partCount: wantIds.length, storage: man.storage };
    }

    async function migrateLegacySeries(broker, symbol, res, opts = {}) {
        const plan = P(), bc = root.TVBarCache;
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes || !bc?.getMeta || !bc?.readBars) return { ok: false, error: 'Unsupported TF or cache unavailable' };
        const brk = String(broker || '').toUpperCase(), sym = String(symbol || '').toUpperCase();
        const key = `${brk}:${sym}::${normRes}`;
        const meta = await bc.getMeta(brk, sym, normRes);
        if (!meta || !(Number(meta.barCount || 0) > 0)) return { ok: false, error: 'No legacy series found' };
        let db = root.db;
        if (!db && typeof root._tvWaitForDuckDB === 'function') db = await root._tvWaitForDuckDB(8000);
        if (!db) return { ok: false, error: 'DuckDB unavailable' };
        const pol = plan.policyForRes(normRes);
        const ids = plan.listPartitionsForRange(normRes, meta.earliestMs || 0, meta.latestMs || Date.now());
        let written = 0, totalBars = 0, totalBytes = 0;
        for (let i = 0; i < ids.length; i++) {
            const pid = ids[i];
            const b = plan.partitionBoundsMs(normRes, pid);
            if (!b) continue;
            opts.onProgress?.({ idx: i + 1, total: ids.length, partId: pid });
            const rd = await bc.readBars(brk, sym, normRes, Math.floor(b.startMs / 1000), Math.ceil((b.endMs - 1) / 1000), { touch: false });
            const bars = (rd?.bars || []).filter((x) => x.time >= b.startMs && x.time < b.endMs);
            if (!bars.length) continue;
            const enc = await encodePartitionParquet(db, bars, plan.safeDirToken(key), pid);
            if (!enc.u8) continue;
            const sealed = plan.isPartitionSealed(normRes, pid, Date.now(), 0, true);
            const wr = await writeRawChunk(brk, sym, normRes, pid, enc.u8, { bars: enc.bars, minMs: enc.minMs, maxMs: enc.maxMs, codec: enc.codec, priceScale: enc.priceScale, state: sealed ? 'sealed' : 'open' });
            if (wr.ok) { written++; totalBars += enc.bars; totalBytes += wr.bytes; }
        }
        const man = await getManifest(key);
        if (man) { man.legacy_bar_count = Number(meta.barCount || 0) + Number(meta.deltaBars || 0); man.migrated_at = Date.now(); await putManifest(man); }
        return { ok: written > 0, key, policy: pol.mode, partsWritten: written, totalBars, totalBytes, storage: man?.storage || 'idb' };
    }

    async function saveBars(broker, symbol, res, bars, opts = {}) {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes || !Array.isArray(bars) || !bars.length) return { ok: false, skipped: !normRes };
        let db = root.db;
        if (!db && typeof root._tvWaitForDuckDB === 'function') db = await root._tvWaitForDuckDB(8000);
        if (!db) return { ok: false, error: 'DuckDB unavailable' };
        const brk = String(broker || '').toUpperCase(), sym = String(symbol || '').toUpperCase();
        const key = `${brk}:${sym}::${normRes}`;
        const nowMs = Number(opts.nowMs || Date.now());
        // Never persist currently-forming unfinished bars into OPFS/IDB partitions
        const ivSec = root.TVBarCache?.getResolutionIntervalSec ? root.TVBarCache.getResolutionIntervalSec(normRes) : (normRes === 'D' ? 86400 : (normRes.endsWith('S') ? Math.max(1, parseInt(normRes, 10) || 5) : (normRes.endsWith('T') ? 1 : 60)));
        const nowSec = Math.floor(nowMs / 1000), skew = Math.min(10, Math.floor(ivSec / 6));
        const closedBars = opts.allowForming
            ? bars
            : (root.TVBarCacheTabSync?.filterClosedBars
                ? root.TVBarCacheTabSync.filterClosedBars(bars, ivSec, nowSec, skew, { broker: brk, symbol: sym, res: normRes })
                : bars.filter((b) => { const rt = Number(b?.time ?? b?.t ?? 0); if (!(rt > 0)) return false; const os = rt >= 1e10 ? Math.floor(rt / 1000) : Math.floor(rt); return (os + ivSec + skew) <= nowSec; }));
        if (!closedBars.length) return { ok: false, skipped: true, reason: 'only_forming_bars' };
        const buckets = plan.splitBarsByPartition(normRes, closedBars, nowMs);
        let written = 0, totalBytes = 0;
        for (const [pid, incBars] of buckets.entries()) {
            const man = await getManifest(key, { fresh: true });
            const existingMeta = man?.partitions?.[pid];
            let merged = incBars;
            if (existingMeta) {
                // Sealed closed years are strictly immutable during background chart saves
                if (existingMeta.state === 'sealed' && Number(existingMeta.bars || 0) > 0 && !opts.forceRefresh) continue;
                const oldBytes = await getChunkBytes(key, pid, existingMeta.storage || man?.storage);
                if (oldBytes) {
                    const oldBars = await decodeChunkWithDuck(db, oldBytes, existingMeta.price_scale, null, null).catch(() => []);
                    const map = new Map();
                    for (const b of oldBars) map.set(Number(b.time), b);
                    for (const b of incBars) map.set(Number(b.time), b);
                    merged = Array.from(map.values()).sort((a, b) => a.time - b.time);
                } else if (Number(existingMeta.bars || 0) > incBars.length) {
                    continue;
                }
            }
            if (plan.policyForRes(normRes)?.mode === 'monthly_2m' && plan.currentAndPrevYm) {
                const { prevYm } = plan.currentAndPrevYm(nowMs);
                if (pid === 'rolling_30d' || pid < prevYm) continue;
            }
            if (!merged.length) continue;
            const enc = await encodePartitionParquet(db, merged, plan.safeDirToken(key), pid);
            if (!enc.u8) continue;
            const sealed = plan.isPartitionSealed(normRes, pid, nowMs, 0, Boolean(opts.complete !== false));
            const wr = await writeRawChunk(brk, sym, normRes, pid, enc.u8, { bars: enc.bars, minMs: enc.minMs, maxMs: enc.maxMs, codec: enc.codec, priceScale: enc.priceScale, state: sealed ? 'sealed' : 'open' });
            if (wr.ok) { written++; totalBytes += wr.bytes; }
        }
        return { ok: written > 0, partsWritten: written, totalBytes, policy: plan.policyForRes(normRes)?.mode || '' };
    }

    async function deleteSeries(key) {
        const man = await getManifest(key);
        if (man?.partitions) {
            for (const pid of Object.keys(man.partitions)) await delChunkBytes(key, pid);
        }
        _manCache.delete(key);
        await idbOp(MAN_STORE, 'readwrite', (st) => st.delete(key));
    }

    async function evictPartition(key, partId, opts = {}) {
        const pid = String(partId || '');
        if (!pid) return { ok: false, error: 'Missing partition id' };
        const man = await getManifest(key, { fresh: true });
        const meta = man?.partitions?.[pid];
        if (!meta) return { ok: false, error: 'Not cached locally' };
        if (opts.requireHfVerified !== false && opts.hfVerified !== true) {
            return { ok: false, error: 'Refused: partition is not verified on Hugging Face' };
        }
        if (meta.state !== 'sealed' && opts.allowOpen !== true) {
            return { ok: false, error: 'Refused: active/live partition cannot be evicted' };
        }
        await delChunkBytes(key, pid);
        const nextParts = { ...(man.partitions || {}) };
        delete nextParts[pid];
        const ok = await putManifest({ ...man, partitions: nextParts });
        return { ok, evicted: pid, freedBytes: Number(meta.bytes || 0) };
    }

    async function getChunkForDiff(broker, symbol, res, partId) {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes) return null;
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes}`;
        const man = await getManifest(key, { fresh: true });
        const meta = man?.partitions?.[partId];
        if (!meta) return null;
        const bytes = await getChunkBytes(key, partId, meta.storage || man?.storage);
        return bytes ? { bytes, meta, key } : null;
    }

    async function encodeMergedBars(broker, symbol, res, partId, bars, opts = {}) {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes || !Array.isArray(bars) || !bars.length) return { ok: false, error: 'Empty merge' };
        let db = root.db;
        if (!db && typeof root._tvWaitForDuckDB === 'function') db = await root._tvWaitForDuckDB(8000);
        if (!db) return { ok: false, error: 'DuckDB unavailable' };
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes}`;
        const enc = await encodePartitionParquet(db, bars, plan.safeDirToken(key), partId);
        if (!enc.u8) return { ok: false, error: 'Parquet encode failed' };
        const sealed = Boolean(opts.sealed ?? plan.isPartitionSealed(normRes, partId, Date.now(), 0, true));
        return writeRawChunk(broker, symbol, normRes, partId, enc.u8, {
            bars: enc.bars, minMs: enc.minMs, maxMs: enc.maxMs,
            codec: enc.codec, priceScale: enc.priceScale,
            state: sealed ? 'sealed' : 'open', forceRefresh: Boolean(opts.forceRefresh),
        });
    }

    async function updateManifestMeta(key, patch = {}) {
        if (!key || !patch || typeof patch !== 'object') return null;
        return withSeriesLock(key, async () => {
            const cur = await getManifest(key, { fresh: true });
            if (!cur) return null;
            const next = { ...cur, partitions: { ...(cur.partitions || {}) } };
            for (const f of ['server_first_ms', 'inception_year', 'inception_source', 'tester_mode']) {
                if (patch[f] !== undefined && patch[f] !== '' && patch[f] !== 0) next[f] = patch[f];
            }
            if (patch.hccByPart && typeof patch.hccByPart === 'object') {
                for (const [pid, hcc] of Object.entries(patch.hccByPart)) {
                    if (next.partitions[pid] && hcc && typeof hcc === 'object') {
                        next.partitions[pid] = { ...next.partitions[pid], hcc };
                    }
                }
            }
            await putManifest(next);
            return next;
        });
    }

    async function _stageTokenDir(key, token = 'r1', create = false) {
        const dir = await getOpfsRoot();
        if (!dir) return null;
        try {
            return await dir.getDirectoryHandle(`_stage_${P().safeDirToken(`${key}_${token}`)}`, { create });
        } catch (_) { return null; }
    }

    async function stageRebuildChunk(broker, symbol, res, partId, u8, info = {}, token = 'r1') {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes) return { ok: false, error: `Derived TF '${res}' rejected` };
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes}`;
        const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
        const gotSha = await sha256Hex(bytes);
        if (info.sha256 && gotSha && gotSha !== String(info.sha256).toLowerCase()) {
            return { ok: false, error: 'SHA-256 mismatch during staging' };
        }
        const sd = await _stageTokenDir(key, token, true);
        if (sd) {
            try {
                const fh = await sd.getFileHandle(`${partId}.parquet`, { create: true });
                const w = await fh.createWritable();
                await w.write(bytes);
                await w.close();
                return { ok: true, storage: 'opfs', sha256: gotSha || String(info.sha256 || ''), bytes: bytes.byteLength, partId };
            } catch (_) {}
        }
        const ok = await idbOp(CHK_STORE, 'readwrite', (st) => st.put({ id: `__stg__${token}::${chunkId(key, partId)}`, payload: bytes, updatedAt: Date.now() }));
        return ok !== null ? { ok: true, storage: 'idb', sha256: gotSha || String(info.sha256 || ''), bytes: bytes.byteLength, partId } : { ok: false, error: 'Staging write failed' };
    }

    async function _readStagedChunk(key, partId, token = 'r1', storage = '') {
        if (storage !== 'idb') {
            const sd = await _stageTokenDir(key, token, false);
            if (sd) {
                try {
                    const fh = await sd.getFileHandle(`${partId}.parquet`, { create: false });
                    return new Uint8Array(await (await fh.getFile()).arrayBuffer());
                } catch (_) {}
            }
        }
        const rec = await idbOp(CHK_STORE, 'readonly', (st) => st.get(`__stg__${token}::${chunkId(key, partId)}`));
        return rec?.payload ? (rec.payload instanceof Uint8Array ? rec.payload : new Uint8Array(rec.payload)) : null;
    }

    async function discardStagedRebuild(broker, symbol, res, partIds = [], token = 'r1') {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes) return;
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes}`;
        const dir = await getOpfsRoot();
        if (dir) {
            try { await dir.removeEntry(`_stage_${P().safeDirToken(`${key}_${token}`)}`, { recursive: true }); } catch (_) {}
        }
        for (const pid of partIds) {
            await idbOp(CHK_STORE, 'readwrite', (st) => st.delete(`__stg__${token}::${chunkId(key, pid)}`));
        }
    }

    async function commitStagedRebuild(broker, symbol, res, entries = [], token = 'r1', metaPatch = {}) {
        const plan = P();
        const normRes = plan?.normalizeBaseRes(res);
        if (!normRes || !entries.length) return { ok: false, error: 'Nothing staged to commit' };
        const brk = String(broker || '').toUpperCase(), sym = String(symbol || '').toUpperCase();
        const key = `${brk}:${sym}::${normRes}`;
        return withSeriesLock(key, async () => {
            // 1. Pre-verify EVERY staged chunk exists and passes SHA-256 before touching live cache!
            const loaded = [];
            for (const ent of entries) {
                const u8 = await _readStagedChunk(key, ent.partId, token, ent.storage);
                if (!u8 || !u8.byteLength) return { ok: false, error: `Missing staged chunk ${ent.partId}` };
                const gotSha = await sha256Hex(u8);
                if (ent.sha256 && gotSha && gotSha !== String(ent.sha256).toLowerCase()) {
                    return { ok: false, error: `SHA-256 mismatch on staged ${ent.partId}` };
                }
                loaded.push({ ent, u8, sha: gotSha || String(ent.sha256 || '') });
            }
            const pol = plan.policyForRes(normRes);
            const cur = (await getManifest(key, { fresh: true })) || { schema_ver: plan.SCHEMA_VER, key, broker: brk, symbol: sym, res: normRes, policy: pol.mode, tier: pol.tier, tz_basis: 'utc_epoch_ms', storage: 'opfs', partitions: {} };
            const nextParts = {};
            let lastStorage = 'opfs';
            for (const { ent, u8, sha } of loaded) {
                const st = await putChunkBytes(key, ent.partId, u8);
                if (!st) return { ok: false, error: `Live write failed for ${ent.partId}` };
                lastStorage = st;
                const sealed = Boolean(ent.state === 'sealed' || (Number(ent.bars || 0) > 0 && plan.isPartitionSealed(normRes, ent.partId, Date.now(), 0, true)));
                nextParts[ent.partId] = {
                    sha256: sha, bytes: u8.byteLength, bars: Number(ent.bars || 0),
                    min_ms: Number(ent.minMs || 0), max_ms: Number(ent.maxMs || 0),
                    codec: String(ent.codec || 'parquet_zstd'), price_scale: Number(ent.priceScale || 0),
                    state: sealed ? 'sealed' : 'open', source: 'mt5_fresh_rebuild', storage: st, updated_at: Date.now(),
                };
            }
            // Prune obsolete partition files no longer present in the verified fresh rebuild
            for (const oldPid of Object.keys(cur.partitions || {})) {
                if (!nextParts[oldPid]) await delChunkBytes(key, oldPid);
            }
            const nextMan = { ...cur, storage: lastStorage, partitions: nextParts };
            for (const f of ['server_first_ms', 'inception_year', 'inception_source', 'tester_mode']) {
                if (metaPatch[f] !== undefined && metaPatch[f] !== '' && metaPatch[f] !== 0) nextMan[f] = metaPatch[f];
            }
            const ok = await putManifest(nextMan);
            await discardStagedRebuild(brk, sym, normRes, entries.map((e) => e.partId), token);
            return { ok, committed: loaded.length, storage: lastStorage, bytes: loaded.reduce((s, x) => s + x.u8.byteLength, 0) };
        });
    }

    const api = {
        DB_NAME, OPFS_ROOT, sha256Hex,
        getManifest, putManifest, updateManifestMeta, listManifests, summarizeManifest,
        getChunkForDiff, encodeMergedBars,
        stageRebuildChunk, commitStagedRebuild, discardStagedRebuild,
        writeRawChunk, saveBars, readBars, migrateLegacySeries, deleteSeries,
    };
    if (root) root.TVPartitionStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
