/* DuckDB-Backed Partition Diff, Pagination, CSV Export & Safe Merge Engine (`window.TVPartitionDiff`).
 * Zero-overwrite re-download verification:
 *   - Compares staged remote Parquet against local OPFS/IDB partition via DuckDB SQL FULL OUTER JOIN
 *   - Computes summary stats (added/removed/updated/same, affected date span, max delta close, day breakdown)
 *   - Supports paged SQL inspection (`queryDiffPage`, 25/page) & full CSV export (`exportDiffCsv`) for 50k+ diffs
 *   - Classifies every partition as:
 *       * 'identical'     -> keep existing sealed file untouched (zero writes)
 *       * 'additive_only' -> merge new bars sorted & deduplicated automatically
 *       * 'has_conflicts' -> hold summary + bounded refs (`< 26 MB` cap); NEVER overwrite without confirm (default = discard)
 *   - Zero localStorage writes; O(1) DOM/sample cap (`PAGE_SIZE = 25`). */
(function (root) {
    'use strict';

    const MAX_SAMPLES = 25;
    const PAGE_SIZE = 25;
    const MAX_STAGED_BYTES = 26 * 1024 * 1024;
    const PRICE_TOL = 1e-8;
    const VOL_TOL = 1e-6;
    let _seq = 0;

    function classifyDiffCounts(c = {}) {
        const added = Math.max(0, Number(c.added || 0));
        const removed = Math.max(0, Number(c.removed || 0));
        const updated = Math.max(0, Number(c.updated || 0));
        if (updated > 0 || removed > 0) return 'has_conflicts';
        if (added > 0) return 'additive_only';
        return 'identical';
    }

    function diffBarArrays(oldBars, newBars) {
        const oldMap = new Map();
        for (const b of (Array.isArray(oldBars) ? oldBars : [])) {
            const t = Math.round(Number(b?.time || 0));
            if (t > 0) oldMap.set(t, b);
        }
        const newMap = new Map();
        for (const b of (Array.isArray(newBars) ? newBars : [])) {
            const t = Math.round(Number(b?.time || 0));
            if (t > 0) newMap.set(t, b);
        }
        let added = 0, removed = 0, updated = 0, same = 0;
        let firstDiffMs = 0, lastDiffMs = 0, maxCloseDelta = 0, maxCloseDeltaPct = 0;
        const dayMap = new Map();
        const allDiffs = [];
        const noteDay = (ms, kind) => {
            if (!firstDiffMs || ms < firstDiffMs) firstDiffMs = ms;
            if (ms > lastDiffMs) lastDiffMs = ms;
            const d = new Date(ms).toISOString().slice(0, 10);
            const cur = dayMap.get(d) || { day: d, added: 0, updated: 0, removed: 0 };
            cur[kind]++;
            dayMap.set(d, cur);
        };
        const differs = (a, b) => (
            Math.abs(Number(a.open) - Number(b.open)) > PRICE_TOL ||
            Math.abs(Number(a.high) - Number(b.high)) > PRICE_TOL ||
            Math.abs(Number(a.low) - Number(b.low)) > PRICE_TOL ||
            Math.abs(Number(a.close) - Number(b.close)) > PRICE_TOL ||
            Math.abs(Number(a.volume || 0) - Number(b.volume || 0)) > VOL_TOL
        );
        for (const [t, nb] of newMap.entries()) {
            const ob = oldMap.get(t);
            if (!ob) {
                added++; noteDay(t, 'added');
                if (allDiffs.length < MAX_SAMPLES * 4) allDiffs.push({ kind: 'added', time: t, oldB: null, newB: nb });
            } else if (differs(ob, nb)) {
                updated++; noteDay(t, 'updated');
                const dc = Math.abs(Number(nb.close) - Number(ob.close));
                const dp = Number(ob.close) > 0 ? (dc / Number(ob.close)) * 100 : 0;
                if (dc > maxCloseDelta) maxCloseDelta = dc;
                if (dp > maxCloseDeltaPct) maxCloseDeltaPct = dp;
                if (allDiffs.length < MAX_SAMPLES * 4) allDiffs.push({ kind: 'updated', time: t, oldB: ob, newB: nb });
            } else same++;
        }
        for (const [t, ob] of oldMap.entries()) {
            if (!newMap.has(t)) {
                removed++; noteDay(t, 'removed');
                if (allDiffs.length < MAX_SAMPLES * 4) allDiffs.push({ kind: 'removed', time: t, oldB: ob, newB: null });
            }
        }
        const prio = { updated: 0, removed: 1, added: 2 };
        allDiffs.sort((a, b) => (prio[a.kind] - prio[b.kind]) || (b.time - a.time));
        const dayBreakdown = Array.from(dayMap.values()).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 10);
        return {
            status: classifyDiffCounts({ added, removed, updated }),
            added, removed, updated, same, oldCount: oldMap.size, newCount: newMap.size,
            firstDiffMs, lastDiffMs, maxCloseDelta, maxCloseDeltaPct, dayBreakdown,
            samples: allDiffs.slice(0, MAX_SAMPLES),
        };
    }

    function mergeBarsAddOnly(oldBars, newBars) {
        const map = new Map();
        for (const b of (Array.isArray(oldBars) ? oldBars : [])) {
            const t = Math.round(Number(b?.time || 0));
            if (t > 0) map.set(t, b);
        }
        for (const b of (Array.isArray(newBars) ? newBars : [])) {
            const t = Math.round(Number(b?.time || 0));
            if (t > 0 && !map.has(t)) map.set(t, b);
        }
        return Array.from(map.values()).sort((a, b) => Number(a.time) - Number(b.time));
    }

    const colSql = (alias, scale) => {
        const sc = Number(scale || 0);
        return sc > 0
            ? `CAST(${alias}.time AS BIGINT) AS time, CAST(${alias}.open AS DOUBLE)/${sc}.0 AS open, CAST(${alias}.high AS DOUBLE)/${sc}.0 AS high, CAST(${alias}.low AS DOUBLE)/${sc}.0 AS low, CAST(${alias}.close AS DOUBLE)/${sc}.0 AS close, CAST(${alias}.volume AS DOUBLE) AS volume`
            : `CAST(${alias}.time AS BIGINT) AS time, CAST(${alias}.open AS DOUBLE) AS open, CAST(${alias}.high AS DOUBLE) AS high, CAST(${alias}.low AS DOUBLE) AS low, CAST(${alias}.close AS DOUBLE) AS close, CAST(${alias}.volume AS DOUBLE) AS volume`;
    };
    const DIFF_COND = `(ABS(o.open-n.open)>${PRICE_TOL} OR ABS(o.high-n.high)>${PRICE_TOL} OR ABS(o.low-n.low)>${PRICE_TOL} OR ABS(o.close-n.close)>${PRICE_TOL} OR ABS(o.volume-n.volume)>${VOL_TOL})`;
    const filterWhereSql = (kind) => {
        if (kind === 'updated') return `(o.time IS NOT NULL AND n.time IS NOT NULL AND ${DIFF_COND})`;
        if (kind === 'removed') return '(n.time IS NULL)';
        if (kind === 'added') return '(o.time IS NULL)';
        return `(o.time IS NULL OR n.time IS NULL OR ${DIFF_COND})`;
    };
    const mapSqlRow = (r) => {
        const kind = String(r.kind);
        return {
            kind,
            time: Number(r.time),
            oldB: kind === 'added' ? null : { open: Number(r.o_o), high: Number(r.o_h), low: Number(r.o_l), close: Number(r.o_c), volume: Number(r.o_v) },
            newB: kind === 'removed' ? null : { open: Number(r.n_o), high: Number(r.n_h), low: Number(r.n_l), close: Number(r.n_c), volume: Number(r.n_v) },
        };
    };

    async function diffParquetBytes(db, oldBytes, oldScale, newBytes, newScale) {
        if (!db) throw new Error('DuckDB unavailable');
        const id = ++_seq;
        const oFile = `tv_dfo_${id}.parquet`, nFile = `tv_dfn_${id}.parquet`;
        let conn = null;
        try {
            await db.registerFileBuffer(oFile, oldBytes.slice());
            await db.registerFileBuffer(nFile, newBytes.slice());
            conn = await db.connect();
            const oSub = `(SELECT ${colSql('r', oldScale)} FROM read_parquet('${oFile}') r QUALIFY ROW_NUMBER() OVER (PARTITION BY r.time ORDER BY r.time)=1)`;
            const nSub = `(SELECT ${colSql('r', newScale)} FROM read_parquet('${nFile}') r QUALIFY ROW_NUMBER() OVER (PARTITION BY r.time ORDER BY r.time)=1)`;
            const cntRes = await conn.query(`
                WITH o AS ${oSub}, n AS ${nSub}
                SELECT
                    COUNT(*) FILTER (WHERE o.time IS NOT NULL)::DOUBLE AS old_cnt,
                    COUNT(*) FILTER (WHERE n.time IS NOT NULL)::DOUBLE AS new_cnt,
                    COUNT(*) FILTER (WHERE o.time IS NULL AND n.time IS NOT NULL)::DOUBLE AS added_cnt,
                    COUNT(*) FILTER (WHERE o.time IS NOT NULL AND n.time IS NULL)::DOUBLE AS removed_cnt,
                    COUNT(*) FILTER (WHERE o.time IS NOT NULL AND n.time IS NOT NULL AND ${DIFF_COND})::DOUBLE AS updated_cnt,
                    COUNT(*) FILTER (WHERE o.time IS NOT NULL AND n.time IS NOT NULL AND NOT ${DIFF_COND})::DOUBLE AS same_cnt,
                    MIN(COALESCE(n.time, o.time)) FILTER (WHERE o.time IS NULL OR n.time IS NULL OR ${DIFF_COND})::DOUBLE AS first_ms,
                    MAX(COALESCE(n.time, o.time)) FILTER (WHERE o.time IS NULL OR n.time IS NULL OR ${DIFF_COND})::DOUBLE AS last_ms,
                    MAX(ABS(n.close - o.close)) FILTER (WHERE o.time IS NOT NULL AND n.time IS NOT NULL AND ${DIFF_COND})::DOUBLE AS max_dc,
                    MAX(CASE WHEN o.close > 0 THEN (ABS(n.close - o.close) / o.close) * 100.0 ELSE 0 END) FILTER (WHERE o.time IS NOT NULL AND n.time IS NOT NULL AND ${DIFF_COND})::DOUBLE AS max_dp
                FROM o FULL OUTER JOIN n ON o.time = n.time
            `);
            const row = cntRes.toArray()[0] || {};
            const added = Number(row.added_cnt || 0), removed = Number(row.removed_cnt || 0), updated = Number(row.updated_cnt || 0);
            const same = Number(row.same_cnt || 0), oldCount = Number(row.old_cnt || 0), newCount = Number(row.new_cnt || 0);
            const firstDiffMs = Number(row.first_ms || 0), lastDiffMs = Number(row.last_ms || 0);
            const maxCloseDelta = Number(row.max_dc || 0), maxCloseDeltaPct = Number(row.max_dp || 0);
            const totalDiffs = added + removed + updated;
            const samples = [], dayBreakdown = [];
            if (totalDiffs > 0) {
                const sRes = await conn.query(`
                    WITH o AS ${oSub}, n AS ${nSub}
                    SELECT COALESCE(n.time, o.time)::DOUBLE AS time,
                        CASE WHEN o.time IS NULL THEN 'added' WHEN n.time IS NULL THEN 'removed' ELSE 'updated' END AS kind,
                        o.open AS o_o, o.high AS o_h, o.low AS o_l, o.close AS o_c, o.volume AS o_v,
                        n.open AS n_o, n.high AS n_h, n.low AS n_l, n.close AS n_c, n.volume AS n_v
                    FROM o FULL OUTER JOIN n ON o.time = n.time
                    WHERE ${filterWhereSql('all')}
                    ORDER BY CASE WHEN o.time IS NOT NULL AND n.time IS NOT NULL THEN 0 WHEN n.time IS NULL THEN 1 ELSE 2 END, COALESCE(n.time, o.time) DESC
                    LIMIT ${PAGE_SIZE}
                `);
                for (const r of sRes.toArray()) samples.push(mapSqlRow(r));
                if (totalDiffs > 50) {
                    const dRes = await conn.query(`
                        WITH o AS ${oSub}, n AS ${nSub}
                        SELECT strftime(to_timestamp(COALESCE(n.time, o.time) / 1000.0), '%Y-%m-%d') AS day,
                            COUNT(*) FILTER (WHERE o.time IS NULL)::DOUBLE AS added_c,
                            COUNT(*) FILTER (WHERE o.time IS NOT NULL AND n.time IS NOT NULL AND ${DIFF_COND})::DOUBLE AS updated_c,
                            COUNT(*) FILTER (WHERE n.time IS NULL)::DOUBLE AS removed_c
                        FROM o FULL OUTER JOIN n ON o.time = n.time
                        WHERE ${filterWhereSql('all')}
                        GROUP BY day ORDER BY day DESC LIMIT 10
                    `);
                    for (const dr of dRes.toArray()) dayBreakdown.push({ day: String(dr.day), added: Number(dr.added_c || 0), updated: Number(dr.updated_c || 0), removed: Number(dr.removed_c || 0) });
                }
            }
            return { status: classifyDiffCounts({ added, removed, updated }), added, removed, updated, same, oldCount, newCount, firstDiffMs, lastDiffMs, maxCloseDelta, maxCloseDeltaPct, dayBreakdown, samples };
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(oFile); } catch (_) {}
            try { await db.dropFile?.(nFile); } catch (_) {}
        }
    }

    async function queryDiffPage(entry, { filter = 'all', offset = 0, limit = PAGE_SIZE } = {}) {
        const db = root.db || (typeof root._tvWaitForDuckDB === 'function' ? await root._tvWaitForDuckDB(8000) : null);
        if (!db) return { ok: false, error: 'DuckDB unavailable', rows: [], total: 0 };
        const newBytes = entry?.stagedNewBytes;
        const oldBytes = entry?.stagedOldBytes || (await root.TVPartitionStore?.getChunkForDiff?.(entry.brokerNs, entry.symbol, entry.res, entry.partId))?.bytes;
        if (!oldBytes || !newBytes) return { ok: false, error: 'Buffers released (re-run compare to page further)', rows: [], total: 0 };
        const id = ++_seq, oFile = `tv_pg_o_${id}.parquet`, nFile = `tv_pg_n_${id}.parquet`;
        let conn = null;
        try {
            await db.registerFileBuffer(oFile, oldBytes.slice());
            await db.registerFileBuffer(nFile, newBytes.slice());
            conn = await db.connect();
            const oSub = `(SELECT ${colSql('r', entry.oldScale || 0)} FROM read_parquet('${oFile}') r QUALIFY ROW_NUMBER() OVER (PARTITION BY r.time ORDER BY r.time)=1)`;
            const nSub = `(SELECT ${colSql('r', entry.remoteMeta?.priceScale || 0)} FROM read_parquet('${nFile}') r QUALIFY ROW_NUMBER() OVER (PARTITION BY r.time ORDER BY r.time)=1)`;
            const w = filterWhereSql(filter);
            const totRes = await conn.query(`WITH o AS ${oSub}, n AS ${nSub} SELECT COUNT(*)::DOUBLE AS c FROM o FULL OUTER JOIN n ON o.time = n.time WHERE ${w}`);
            const total = Number(totRes.toArray()[0]?.c || 0);
            const sRes = await conn.query(`
                WITH o AS ${oSub}, n AS ${nSub}
                SELECT COALESCE(n.time, o.time)::DOUBLE AS time,
                    CASE WHEN o.time IS NULL THEN 'added' WHEN n.time IS NULL THEN 'removed' ELSE 'updated' END AS kind,
                    o.open AS o_o, o.high AS o_h, o.low AS o_l, o.close AS o_c, o.volume AS o_v,
                    n.open AS n_o, n.high AS n_h, n.low AS n_l, n.close AS n_c, n.volume AS n_v
                FROM o FULL OUTER JOIN n ON o.time = n.time WHERE ${w}
                ORDER BY CASE WHEN o.time IS NOT NULL AND n.time IS NOT NULL THEN 0 WHEN n.time IS NULL THEN 1 ELSE 2 END, COALESCE(n.time, o.time) DESC
                LIMIT ${Math.max(1, Math.min(5000, Number(limit || PAGE_SIZE)))} OFFSET ${Math.max(0, Number(offset || 0))}
            `);
            return { ok: true, rows: sRes.toArray().map(mapSqlRow), total, offset: Math.max(0, Number(offset || 0)), filter };
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(oFile); } catch (_) {}
            try { await db.dropFile?.(nFile); } catch (_) {}
        }
    }

    function rowsToCsv(rows) {
        const lines = ['time_utc,kind,local_open,local_high,local_low,local_close,local_vol,server_open,server_high,server_low,server_close,server_vol,delta_close'];
        for (const r of (rows || [])) {
            const iso = r.time > 0 ? new Date(r.time).toISOString() : '';
            const ob = r.oldB || {}, nb = r.newB || {};
            const dc = (r.oldB && r.newB) ? (Number(nb.close) - Number(ob.close)).toFixed(6) : '';
            lines.push([iso, r.kind, ob.open ?? '', ob.high ?? '', ob.low ?? '', ob.close ?? '', ob.volume ?? '', nb.open ?? '', nb.high ?? '', nb.low ?? '', nb.close ?? '', nb.volume ?? '', dc].join(','));
        }
        return lines.join('\n');
    }

    async function buildAddOnlyMergedParquet(db, oldBytes, oldScale, newBytes, newScale) {
        if (!db) throw new Error('DuckDB unavailable');
        const id = ++_seq, oFile = `tv_mgo_${id}.parquet`, nFile = `tv_mgn_${id}.parquet`, outFile = `tv_mgout_${id}.parquet`;
        let conn = null;
        try {
            await db.registerFileBuffer(oFile, oldBytes.slice());
            await db.registerFileBuffer(nFile, newBytes.slice());
            conn = await db.connect();
            await conn.query(`
                COPY (
                    SELECT * FROM (
                        SELECT *, 0 AS _prio FROM (SELECT ${colSql('r', oldScale)} FROM read_parquet('${oFile}') r)
                        UNION ALL
                        SELECT *, 1 AS _prio FROM (SELECT ${colSql('r', newScale)} FROM read_parquet('${nFile}') r)
                    )
                    QUALIFY ROW_NUMBER() OVER (PARTITION BY time ORDER BY _prio ASC) = 1
                    ORDER BY time ASC
                ) TO '${outFile}' (FORMAT PARQUET, COMPRESSION ZSTD)
            `);
            const st = (await conn.query(`SELECT COUNT(*)::DOUBLE AS cnt, MIN(time)::DOUBLE AS mn, MAX(time)::DOUBLE AS mx FROM read_parquet('${outFile}')`)).toArray()[0] || {};
            const buf = await db.copyFileToBuffer(outFile);
            return { u8: buf && buf.byteLength ? new Uint8Array(buf) : null, bars: Number(st.cnt || 0), minMs: Number(st.mn || 0), maxMs: Number(st.mx || 0), codec: 'parquet_zstd', priceScale: 0 };
        } finally {
            try { if (conn) await conn.close(); } catch (_) {}
            try { await db.dropFile?.(oFile); } catch (_) {}
            try { await db.dropFile?.(nFile); } catch (_) {}
            try { await db.dropFile?.(outFile); } catch (_) {}
        }
    }

    async function verifyAndMergeParts(opts = {}) {
        const { symbol, res, partIds, target, signal, onProgress } = opts;
        const plan = root.TVPartitionPlan, store = root.TVPartitionStore, sync = root.TVPartitionSync;
        const normRes = plan?.normalizeBaseRes?.(res);
        if (!normRes || !store || !sync || !target) return { ok: false, error: 'Only strict 3 base TFs (5s, 1m, 1D) can be downloaded.' };
        const db = root.db || (typeof root._tvWaitForDuckDB === 'function' ? await root._tvWaitForDuckDB(8000) : null);
        if (!db) return { ok: false, error: 'DuckDB unavailable for diff verification' };
        const nowSec = Math.floor(Date.now() / 1000);
        const fMin = normRes === 'D' ? 0 : Math.min(...partIds.map((pid) => Math.floor((plan.partitionBoundsMs(normRes, pid)?.startMs || 0) / 1000)));
        const tMax = Math.min(nowSec, Math.max(...partIds.map((pid) => Math.ceil((plan.partitionBoundsMs(normRes, pid)?.endMs || nowSec * 1000) / 1000))));
        onProgress?.({ done: 0, total: partIds.length, label: `${symbol} · checking server manifest…` });
        const manResp = await sync.fetchManifestWsFirst(target, symbol, normRes, fMin, tMax, signal);
        if (manResp.aborted) return { ok: false, aborted: true, results: [] };
        if (!manResp.ok || !Array.isArray(manResp.data?.partitions)) return { ok: false, error: manResp.error || 'Manifest unavailable', results: [] };
        const remoteById = new Map(manResp.data.partitions.map((p) => [String(p.part_id), p]));
        const wanted = partIds.filter((pid) => remoteById.has(String(pid)));
        const results = [];
        let stagedBytesKeep = 0;

        for (let i = 0; i < wanted.length; i++) {
            if (signal?.aborted) return { ok: false, aborted: true, results };
            const pid = String(wanted[i]), remP = remoteById.get(pid);
            onProgress?.({ done: i, total: wanted.length, label: `${symbol} · verifying ${pid} (${i + 1}/${wanted.length})…` });
            const raw = await sync.fetchRawChunkBytes(target, symbol, normRes, remP, signal, true);
            if (raw.aborted) return { ok: false, aborted: true, results };
            if (!raw.ok) { results.push({ partId: pid, status: 'error', error: raw.error || 'Download failed' }); continue; }
            if (raw.empty || !raw.u8 || !raw.bars) { results.push({ partId: pid, status: 'empty', added: 0, removed: 0, updated: 0, same: 0 }); continue; }
            const loc = await store.getChunkForDiff(target.brokerNs, symbol, normRes, pid);
            if (!loc || !loc.bytes) {
                const wr = await store.writeRawChunk(target.brokerNs, symbol, normRes, pid, raw.u8, { ...raw, forceRefresh: false });
                results.push({ partId: pid, status: wr.ok ? 'downloaded' : 'error', added: raw.bars, removed: 0, updated: 0, same: 0, error: wr.error || '' });
                continue;
            }
            const diff = await diffParquetBytes(db, loc.bytes, loc.meta?.price_scale || 0, raw.u8, raw.priceScale || 0);
            if (diff.status === 'identical') {
                results.push({ partId: pid, ...diff, autoAction: 'kept' });
            } else if (diff.status === 'additive_only') {
                const merged = await buildAddOnlyMergedParquet(db, loc.bytes, loc.meta?.price_scale || 0, raw.u8, raw.priceScale || 0);
                if (merged?.u8) {
                    const sealed = plan.isPartitionSealed(normRes, pid, Date.now(), 0, true);
                    await store.writeRawChunk(target.brokerNs, symbol, normRes, pid, merged.u8, { bars: merged.bars, minMs: merged.minMs, maxMs: merged.maxMs, codec: merged.codec, priceScale: 0, state: sealed ? 'sealed' : 'open', forceRefresh: true });
                    results.push({ partId: pid, ...diff, autoAction: 'merged_add_only', newCount: merged.bars });
                } else results.push({ partId: pid, ...diff, status: 'error', error: 'Merge failed' });
            } else {
                const keepInMem = stagedBytesKeep < MAX_STAGED_BYTES;
                if (keepInMem) stagedBytesKeep += raw.u8.byteLength;
                results.push({
                    partId: pid, ...diff, brokerNs: target.brokerNs, symbol, res: normRes,
                    oldScale: loc.meta?.price_scale || 0,
                    remoteMeta: { sha256: raw.sha256, bars: raw.bars, priceScale: raw.priceScale, codec: raw.codec, state: raw.state, minMs: raw.minMs, maxMs: raw.maxMs, remP },
                    stagedNewBytes: keepInMem ? raw.u8 : null,
                    stagedOldBytes: null, // Re-read from OPFS only when user pages or exports CSV
                    pageFilter: 'all', pageOffset: 0, pageTotal: diff.added + diff.removed + diff.updated, pageRows: diff.samples,
                });
            }
            onProgress?.({ done: i + 1, total: wanted.length, label: `${symbol} · verified ${pid} (${i + 1}/${wanted.length})` });
        }
        return { ok: true, results, brokerNs: target.brokerNs, symbol, res: normRes, serverFirstMs: Number(manResp.data?.server_first_ms || 0), inceptionYear: Number(manResp.data?.inception_year || 0) };
    }

    async function resolveConflict(entry, action, target) {
        if (!entry || action === 'discard') { entry.stagedNewBytes = null; entry.stagedOldBytes = null; return { ok: true, action: 'discarded' }; }
        const store = root.TVPartitionStore, sync = root.TVPartitionSync, plan = root.TVPartitionPlan;
        let newBytes = entry.stagedNewBytes, newScale = entry.remoteMeta?.priceScale || 0, rm = entry.remoteMeta || {};
        if (!newBytes && target && rm.remP) {
            const raw = await sync.fetchRawChunkBytes(target, entry.symbol, entry.res, rm.remP, null, true);
            if (!raw.ok || !raw.u8) return { ok: false, error: raw.error || 'Re-fetch failed' };
            newBytes = raw.u8; newScale = raw.priceScale || 0; rm = raw;
        }
        if (action === 'apply_new') {
            const wr = await store.writeRawChunk(entry.brokerNs, entry.symbol, entry.res, entry.partId, newBytes, { ...rm, priceScale: newScale, forceRefresh: true });
            entry.stagedNewBytes = null; entry.stagedOldBytes = null;
            return { ok: Boolean(wr.ok), action: 'applied', bars: rm.bars, error: wr.error || '' };
        }
        if (action === 'add_only') {
            const db = root.db || (typeof root._tvWaitForDuckDB === 'function' ? await root._tvWaitForDuckDB(8000) : null);
            const loc = await store.getChunkForDiff(entry.brokerNs, entry.symbol, entry.res, entry.partId);
            if (!db || !loc?.bytes) return { ok: false, error: 'Existing partition unavailable' };
            const merged = await buildAddOnlyMergedParquet(db, loc.bytes, loc.meta?.price_scale || 0, newBytes, newScale);
            const sealed = plan.isPartitionSealed(entry.res, entry.partId, Date.now(), 0, true);
            const wr = await store.writeRawChunk(entry.brokerNs, entry.symbol, entry.res, entry.partId, merged.u8, { bars: merged.bars, minMs: merged.minMs, maxMs: merged.maxMs, codec: merged.codec, priceScale: 0, state: sealed ? 'sealed' : 'open', forceRefresh: true });
            entry.stagedNewBytes = null; entry.stagedOldBytes = null;
            return { ok: Boolean(wr.ok), action: 'added_only', bars: merged.bars, error: wr.error || '' };
        }
        return { ok: false, error: 'Unknown action' };
    }

    const api = { MAX_SAMPLES, PAGE_SIZE, classifyDiffCounts, diffBarArrays, mergeBarsAddOnly, diffParquetBytes, queryDiffPage, rowsToCsv, buildAddOnlyMergedParquet, verifyAndMergeParts, resolveConflict };
    if (root) root.TVPartitionDiff = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
