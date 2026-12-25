/* Resumable Parallel Partition Sync Client (`window.TVPartitionSync`).
 * Consumes `/export_partition_manifest` (via MT5 WebSocket RPC `get_partition_manifest`
 * FIRST, HTTP fallback only if WS is unavailable) and streams binary Parquet chunks
 * via HTTP `FileResponse` (`/api/history/partitions/chunk`) so 5 MB files never block
 * live order/tick WebSocket frames.
 * Strictly locked to the matched `MT5@<SERVER>` account (never FYERS or another server). */
(function (root) {
    'use strict';

    const CONCURRENCY = 3;
    const MAX_CHUNK_RETRIES = 2;
    const _inFlightChunks = new Map(); // same-tab single-flight promise coalescing
    const _bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('tv_partition_sync_v1') : null;
    if (_bc) {
        if (typeof _bc.unref === 'function') _bc.unref();
        _bc.onmessage = (ev) => {
            const d = ev?.data;
            if (d && d.key && root.dispatchEvent) {
                try { root.dispatchEvent(new CustomEvent('tv_bar_cache_updated', { detail: { key: d.key, partId: d.partId, fromSiblingTab: true } })); } catch (_) {}
            }
        };
    }

    async function withPartLock(lockName, fn) {
        if (root.navigator?.locks?.request) return root.navigator.locks.request(lockName, fn);
        return fn();
    }

    async function fetchJson(url, headers, signal) {
        if (signal?.aborted) return { ok: false, aborted: true, status: 0, error: 'Aborted' };
        try {
            const resp = await fetch(url, { method: 'GET', headers, signal });
            if (!resp) return { ok: false, status: 0, error: 'Network error' };
            if (!resp.ok) return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
            return { ok: true, status: resp.status, data: await resp.json() };
        } catch (err) {
            if (signal?.aborted || err?.name === 'AbortError') return { ok: false, aborted: true, status: 0, error: 'Aborted' };
            return { ok: false, status: 0, error: String(err?.message || err) };
        }
    }

    async function fetchManifestWsFirst(target, sym, normRes, fromSec, toSec, signal) {
        if (signal?.aborted) return { ok: false, aborted: true, status: 0, error: 'Aborted' };
        const api = root.MT5API;
        // 1. Prefer WebSocket RPC whenever the matched endpoint socket is open
        if (api && typeof api.wsRequest === 'function') {
            const ep = (target.endpointId && api.endpoints?.find?.((e) => String(e.id) === String(target.endpointId)))
                || (target.accountId && api.getEndpointForAccount?.(target.accountId))
                || api.getActiveEndpoint?.();
            const ws = ep?.id && api.wsSockets?.get?.(ep.id);
            if (ws && ws.readyState === 1) {
                try {
                    const wsRes = await api.wsRequest(ep.id, {
                        action: 'get_partition_manifest',
                        symbol: sym,
                        resolution: normRes,
                        from_ts: Number(fromSec || 0),
                        to_ts: Number(toSec || 0),
                        account_id: target.accountId || null,
                    }, 12000);
                    if (signal?.aborted) return { ok: false, aborted: true, status: 0, error: 'Aborted' };
                    if (wsRes && wsRes.success && Array.isArray(wsRes.partitions)) {
                        return { ok: true, status: 200, transport: 'ws', data: wsRes };
                    }
                } catch (_) {}
            }
        }
        // 2. HTTP fallback only when WebSocket is disconnected or older bridge lacks WS action
        const manUrl = `${target.base}/api/history/partitions/manifest?symbol=${encodeURIComponent(sym)}&resolution=${encodeURIComponent(normRes)}&from_ts=${Number(fromSec || 0)}&to_ts=${Number(toSec || 0)}&account_id=${encodeURIComponent(target.accountId || '')}`;
        const hRes = await fetchJson(manUrl, target.headers, signal);
        return hRes.ok ? { ...hRes, transport: 'http' } : hRes;
    }

    async function downloadOneChunk(target, sym, res, p, signal, forceRefresh = false, hfOnly = false, skipHf = false) {
        const seriesKey = `${String(target.brokerNs || '').toUpperCase()}:${String(sym || '').toUpperCase()}::${res}`;
        const chunkKey = `${seriesKey}::${p.part_id}`;
        // Same-tab promise coalescing (when non-forceRefresh so independent diff verifies stay isolated)
        if (!forceRefresh && !skipHf && _inFlightChunks.has(chunkKey)) return _inFlightChunks.get(chunkKey);
        const exec = () => withPartLock(`sync_part::${chunkKey}`, async () => {
            if (signal?.aborted) return { ok: false, aborted: true };
            // Cross-tab reuse: if a sibling tab already saved/sealed this exact partition while we waited, skip HTTP!
            if (!forceRefresh && root.TVPartitionStore?.getManifest) {
                const curMan = await root.TVPartitionStore.getManifest(seriesKey, { fresh: true }).catch(() => null);
                const loc = curMan?.partitions?.[p.part_id];
                if (loc && Number(loc.bars || 0) > 0 && (loc.state === 'sealed' || (Date.now() - Number(loc.updated_at || 0)) < 15000)) {
                    return { ok: true, bars: Number(loc.bars), bytes: Number(loc.bytes || 0), partId: p.part_id, storage: loc.storage, state: loc.state, coalescedCrossTab: true };
                }
            }
            // 1. Completed past partitions: try public HF CDN Archive FIRST (unless skipHf or forceRefresh; 1D only when VPS offline)
            if (!forceRefresh && !skipHf && root.TVHfArchiveClient?.tryFetchSealedPartition && root.TVHfArchiveClient.isArchivedPartEligible?.(res, p.part_id) && (hfOnly || String(res || '').toUpperCase() !== 'D')) {
                const hfRes = await root.TVHfArchiveClient.tryFetchSealedPartition(target.brokerNs, sym, res, p.part_id, signal);
                if (hfRes?.ok && hfRes.u8) {
                    const wr = await root.TVPartitionStore.writeRawChunk(target.brokerNs, sym, res, p.part_id, hfRes.u8, {
                        sha256: hfRes.sha256, bars: hfRes.bars, priceScale: hfRes.priceScale, codec: hfRes.codec,
                        state: hfRes.state, minMs: hfRes.minMs, maxMs: hfRes.maxMs, source: 'hf_archive', forceRefresh: false,
                    });
                    if (wr.ok) {
                        try { _bc?.postMessage({ key: seriesKey, partId: p.part_id, bars: Number(wr.bars ?? hfRes.bars), state: hfRes.state, source: 'hf_archive' }); } catch (_) {}
                        return { ok: true, bars: Number(wr.bars ?? hfRes.bars), bytes: wr.bytes, partId: p.part_id, storage: wr.storage, state: hfRes.state, source: 'hf_archive' };
                    }
                }
            }
            const url = `${target.base}/api/history/partitions/chunk?symbol=${encodeURIComponent(sym)}&part_id=${encodeURIComponent(p.part_id)}&resolution=${encodeURIComponent(res)}&from_ts=${Number(p.from_ts || 0)}&to_ts=${Number(p.to_ts || 0)}&account_id=${encodeURIComponent(target.accountId || '')}${(forceRefresh || skipHf) ? '&force_refresh=1' : ''}`;
            for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
                if (signal?.aborted) return { ok: false, aborted: true };
                try {
                    const resp = await fetch(url, { method: 'GET', headers: target.headers, signal });
                    if (!resp?.ok) throw new Error(`HTTP ${resp?.status || 0}`);
                    const ct = String(resp.headers.get('Content-Type') || '');
                    if (ct.includes('application/json')) {
                        const j = await resp.json();
                        if (j?.already_on_hf === true || resp.headers.get('X-Archived-On-Hf') === '1') {
                            if (!skipHf && root.TVHfArchiveClient?.tryFetchSealedPartition) {
                                const hfRetry = await root.TVHfArchiveClient.tryFetchSealedPartition(target.brokerNs, sym, res, p.part_id, signal);
                                if (hfRetry?.ok && hfRetry.u8) {
                                    const wr = await root.TVPartitionStore.writeRawChunk(target.brokerNs, sym, res, p.part_id, hfRetry.u8, {
                                        sha256: hfRetry.sha256, bars: hfRetry.bars, priceScale: hfRetry.priceScale, codec: hfRetry.codec,
                                        state: hfRetry.state, minMs: hfRetry.minMs, maxMs: hfRetry.maxMs, source: 'hf_archive', forceRefresh: false,
                                    });
                                    if (wr.ok) {
                                        try { _bc?.postMessage({ key: seriesKey, partId: p.part_id, bars: Number(wr.bars ?? hfRetry.bars), state: hfRetry.state, source: 'hf_archive' }); } catch (_) {}
                                        return { ok: true, bars: Number(wr.bars ?? hfRetry.bars), bytes: wr.bytes, partId: p.part_id, storage: wr.storage, state: hfRetry.state, source: 'hf_archive', alreadyOnHf: true };
                                    }
                                }
                            }
                            return { ok: false, alreadyOnHf: true, error: 'Archived on HF (CDN unavailable — enable Skip HF to pull from MT5)', partId: p.part_id };
                        }
                        return { ok: true, empty: true, bars: Number(j.bars || 0), partId: p.part_id };
                    }
                    const u8 = new Uint8Array(await resp.arrayBuffer());
                    const hdrSha = String(resp.headers.get('X-Content-SHA256') || p.sha256 || '').toLowerCase();
                    const bars = Number(resp.headers.get('X-Bar-Count') || p.bars || 0);
                    const priceScale = Number(resp.headers.get('X-Price-Scale') || p.price_scale || 0);
                    const codec = String(resp.headers.get('X-Parquet-Codec') || p.codec || 'parquet_zstd');
                    const rawState = String(resp.headers.get('X-Partition-State') || p.state || 'open');
                    const autoSeal = Boolean(bars > 0 && root.TVPartitionPlan?.isPartitionSealed?.(res, p.part_id, Date.now(), 0, true));
                    const state = (rawState === 'sealed' || autoSeal) ? 'sealed' : 'open';
                    const minMs = Number(resp.headers.get('X-Earliest-Ms') || p.min_ms || 0);
                    const maxMs = Number(resp.headers.get('X-Latest-Ms') || p.max_ms || 0);
                    const wr = await root.TVPartitionStore.writeRawChunk(target.brokerNs, sym, res, p.part_id, u8, { sha256: hdrSha, bars, priceScale, codec, state, minMs, maxMs, forceRefresh });
                    if (!wr.ok) throw new Error(wr.error || 'Chunk write failed');
                    try { _bc?.postMessage({ key: seriesKey, partId: p.part_id, bars: Number(wr.bars ?? bars), state }); } catch (_) {}
                    return { ok: true, bars: Number(wr.bars ?? bars), bytes: wr.bytes, partId: p.part_id, storage: wr.storage, state, skippedDowngrade: Boolean(wr.skippedDowngrade), skippedSealed: Boolean(wr.skippedSealed) };
                } catch (err) {
                    if (signal?.aborted || err?.name === 'AbortError') return { ok: false, aborted: true };
                    if (attempt >= MAX_CHUNK_RETRIES) return { ok: false, error: String(err?.message || err), partId: p.part_id };
                    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
                }
            }
            return { ok: false, error: 'Retry exhausted', partId: p.part_id };
        });
        const prom = exec();
        if (!forceRefresh && !skipHf) {
            _inFlightChunks.set(chunkKey, prom);
            prom.finally(() => { if (_inFlightChunks.get(chunkKey) === prom) _inFlightChunks.delete(chunkKey); });
        }
        return prom;
    }

    async function syncSeriesPartitions(target, sym, res, fromSec, toSec, opts = {}) {
        if (opts.signal?.aborted) {
            return { handled: true, aborted: true, downloaded: 0, totalToDownload: 0, totalPartitions: 0, barsCount: 0, bytes: 0, errors: [] };
        }
        const plan = root.TVPartitionPlan, store = root.TVPartitionStore;
        if (!plan || !store || !target?.base) return { handled: false, fallbackReason: 'Partition modules unavailable' };
        const normRes = plan.normalizeBaseRes(res);
        if (!normRes) return { handled: false, fallbackReason: `Derived TF '${res}' skipped` };
        const skipHf = Boolean(opts.skipHf);
        const key = `${String(target.brokerNs || '').toUpperCase()}:${String(sym || '').toUpperCase()}::${normRes}`;
        let localMan = await store.getManifest(key, { fresh: true });
        let effFromSec = Number(fromSec || 0);
        // HF-first range advance: skip requesting already local+HF-sealed leading prefix from MT5 manifest
        if (!opts.forceRefresh && !skipHf && !opts.onlyPartId && (normRes === '1' || normRes === '5S') && root.TVHfArchiveClient?.fetchSymbolManifest && root.TVPartitionPlan?.partitionBoundsMs) {
            const hfMan = await root.TVHfArchiveClient.fetchSymbolManifest(target.brokerNs, sym, opts.signal).catch(() => null);
            const tfDir = normRes === '1' ? '1m' : '5S';
            const hfBucket = hfMan?.timeframes?.[tfDir];
            if (hfBucket && localMan?.partitions) {
                const startMs = effFromSec > 0 ? effFromSec * 1000 : Number(hfMan?.inception_ms || 0);
                const startCand = startMs > 0
                    ? (root.TVPartitionPlan.listPartitionsForRange?.(normRes, startMs, Math.max(startMs + 1000, Number(toSec || 0) * 1000)) || [])
                    : [];
                const asc = startCand.slice().sort();
                let advMs = 0;
                for (const pid of asc) {
                    const loc = localMan.partitions[pid];
                    if (hfBucket[pid]?.sealed === true && loc && loc.state === 'sealed' && Number(loc.bars || 0) > 0) {
                        const b = root.TVPartitionPlan.partitionBoundsMs(normRes, pid);
                        if (b?.endMs) advMs = b.endMs;
                    } else {
                        break;
                    }
                }
                if (advMs > 0) effFromSec = Math.max(effFromSec, Math.floor(advMs / 1000));
            }
        }
        opts.onProgress?.({ phase: 'manifest', done: 0, total: 0, skipped: 0, failed: 0, bars: 0, bytes: 0, label: `${sym} · ${normRes} · checking server partitions…`, errors: [] });
        let mResp = await fetchManifestWsFirst(target, sym, normRes, effFromSec, toSec, opts.signal);
        if (mResp.aborted) {
            return { handled: true, aborted: true, downloaded: 0, skippedCount: 0, totalToDownload: 0, totalPartitions: 0, barsCount: 0, bytes: 0, errors: [] };
        }
        // If Live MT5 VPS is offline/unreachable, fall back cleanly to public HF Archive manifest (unless skipHf)
        if (!mResp.ok && !skipHf && root.TVHfArchiveClient?.buildFallbackManifest) {
            const hfMan = await root.TVHfArchiveClient.buildFallbackManifest(target.brokerNs, sym, normRes, opts.signal).catch(() => null);
            if (hfMan?.success) mResp = { ok: true, status: 200, transport: 'hf_archive', data: hfMan };
        }
        if (!mResp.ok) {
            return { handled: false, fallbackReason: mResp.status === 404 ? 'HTTP 404' : (mResp.error || 'Manifest error') };
        }
        const remote = mResp.data;
        if (!remote?.success || !Array.isArray(remote.partitions)) return { handled: false, fallbackReason: remote?.error || 'Invalid manifest' };
        localMan = await store.getManifest(key, { fresh: true });
        if (store.updateManifestMeta && localMan && (remote.server_first_ms > 0 || remote.inception_year > 0 || remote.tester_mode)) {
            const hccByPart = {};
            for (const p of remote.partitions) if (p?.part_id && p?.hcc) hccByPart[String(p.part_id)] = p.hcc;
            store.updateManifestMeta(key, {
                server_first_ms: Number(remote.server_first_ms || 0),
                inception_year: Number(remote.inception_year || 0),
                inception_source: String(remote.inception_source || ''),
                tester_mode: String(remote.tester_mode || ''),
                hccByPart,
            }).catch(() => {});
        }
        const scopedParts = opts.onlyPartId
            ? remote.partitions.filter((p) => String(p.part_id) === String(opts.onlyPartId))
            : remote.partitions;
        const todo = opts.forceRefresh ? scopedParts.slice() : scopedParts.filter((p) => {
            const loc = localMan?.partitions?.[p.part_id];
            if (!loc || !loc.bars) return true;
            // Once a closed non-active year is sealed locally, never re-download or modify it unless forced
            if (loc.state === 'sealed' && Number(loc.bars || 0) > 0) return false;
            return true;
        });
        // Download missing partitions strictly earliest-to-now so inception finishes first for contiguous HF archival
        if (!opts.forceRefresh && todo.length > 1) {
            todo.sort((a, b) => String(a.part_id).localeCompare(String(b.part_id)));
        }
        const skippedCount = Math.max(0, scopedParts.length - todo.length);
        const total = todo.length;
        if (!total) {
            opts.onProgress?.({ phase: 'done', done: 0, total: 0, skipped: skippedCount, failed: 0, bars: 0, bytes: 0, policy: remote.policy, transport: mResp.transport, label: `${sym} · ${normRes} · already up to date (${skippedCount} cached)`, errors: [] });
            return { handled: true, skipped: true, skippedCount, manifestTransport: mResp.transport, downloaded: 0, totalToDownload: 0, barsCount: 0, totalPartitions: scopedParts.length, policy: remote.policy, serverFirstMs: Number(remote.server_first_ms || 0), inceptionYear: Number(remote.inception_year || 0), testerMode: String(remote.tester_mode || ''), errors: [] };
        }

        let done = 0, failed = 0, totalBars = 0, totalBytes = 0, aborted = false;
        const errors = [];
        let cursor = 0;
        const worker = async () => {
            while (cursor < todo.length && !aborted) {
                const idx = cursor++;
                const p = todo[idx];
                opts.onProgress?.({ phase: 'downloading', done, total, skipped: skippedCount, failed, bars: totalBars, bytes: totalBytes, partId: p.part_id, policy: remote.policy, transport: mResp.transport, label: `${sym} · ${normRes} · ${p.part_id} (${done + 1}/${total})`, errors: errors.slice(0, 3) });
                const resOne = await downloadOneChunk(target, sym, normRes, p, opts.signal, Boolean(opts.forceRefresh), mResp.transport === 'hf_archive', skipHf);
                done++;
                if (resOne.aborted) { aborted = true; return; }
                if (resOne.ok) { totalBars += Number(resOne.bars || 0); totalBytes += Number(resOne.bytes || 0); }
                else { failed++; errors.push(`${p.part_id}: ${resOne.error || 'failed'}`); }
                opts.onProgress?.({ phase: 'downloading', done, total, skipped: skippedCount, failed, bars: totalBars, bytes: totalBytes, partId: p.part_id, policy: remote.policy, transport: mResp.transport, label: `${sym} · ${normRes} · ${p.part_id} (${done}/${total})${resOne.ok ? (resOne.empty ? ' · empty' : '') : ' · failed'}`, errors: errors.slice(0, 3) });
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
        opts.onProgress?.({ phase: 'done', done, total, skipped: skippedCount, failed, bars: totalBars, bytes: totalBytes, policy: remote.policy, transport: mResp.transport, label: `${sym} · ${normRes} · ${aborted ? 'stopped' : (failed ? `done with ${failed} error(s)` : 'complete')}`, errors: errors.slice(0, 5) });
        return {
            handled: true, aborted, manifestTransport: mResp.transport, downloaded: done - failed,
            skippedCount, failedCount: failed,
            totalToDownload: total, totalPartitions: scopedParts.length,
            barsCount: totalBars, bytes: totalBytes, policy: remote.policy,
            serverFirstMs: Number(remote.server_first_ms || 0), inceptionYear: Number(remote.inception_year || 0), testerMode: String(remote.tester_mode || ''), errors,
        };
    }

    async function fetchRawChunkBytes(target, sym, res, p, signal, forceRefresh = true) {
        const url = `${target.base}/api/history/partitions/chunk?symbol=${encodeURIComponent(sym)}&part_id=${encodeURIComponent(p.part_id)}&resolution=${encodeURIComponent(res)}&from_ts=${Number(p.from_ts || 0)}&to_ts=${Number(p.to_ts || 0)}&account_id=${encodeURIComponent(target.accountId || '')}${forceRefresh ? '&force_refresh=1' : ''}`;
        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
            if (signal?.aborted) return { ok: false, aborted: true };
            try {
                const resp = await fetch(url, { method: 'GET', headers: target.headers, signal });
                if (!resp?.ok) throw new Error(`HTTP ${resp?.status || 0}`);
                const ct = String(resp.headers.get('Content-Type') || '');
                if (ct.includes('application/json')) {
                    const j = await resp.json();
                    return { ok: true, empty: true, bars: Number(j.bars || 0), partId: p.part_id, u8: null };
                }
                const u8 = new Uint8Array(await resp.arrayBuffer());
                const sha256 = String(resp.headers.get('X-Content-SHA256') || p.sha256 || '').toLowerCase();
                const bars = Number(resp.headers.get('X-Bar-Count') || p.bars || 0);
                const priceScale = Number(resp.headers.get('X-Price-Scale') || p.price_scale || 0);
                const codec = String(resp.headers.get('X-Parquet-Codec') || p.codec || 'parquet_zstd');
                const rawState = String(resp.headers.get('X-Partition-State') || p.state || 'open');
                const autoSeal = Boolean(bars > 0 && root.TVPartitionPlan?.isPartitionSealed?.(res, p.part_id, Date.now(), 0, true));
                const state = (rawState === 'sealed' || autoSeal) ? 'sealed' : 'open';
                const minMs = Number(resp.headers.get('X-Earliest-Ms') || p.min_ms || 0);
                const maxMs = Number(resp.headers.get('X-Latest-Ms') || p.max_ms || 0);
                return { ok: true, empty: false, partId: p.part_id, u8, sha256, bars, priceScale, codec, state, minMs, maxMs };
            } catch (err) {
                if (signal?.aborted || err?.name === 'AbortError') return { ok: false, aborted: true };
                if (attempt >= MAX_CHUNK_RETRIES) return { ok: false, error: String(err?.message || err), partId: p.part_id };
                await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
        }
        return { ok: false, error: 'Retry exhausted', partId: p.part_id };
    }

    const api = { CONCURRENCY, fetchManifestWsFirst, fetchRawChunkBytes, syncSeriesPartitions };
    if (root) root.TVPartitionSync = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
