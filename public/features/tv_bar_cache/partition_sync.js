/* Resumable Parallel Partition Sync Client (`window.TVPartitionSync`).
 * Consumes `/api/history/partitions/manifest` and `/api/history/partitions/chunk`
 * from `mt5-bridge-server`, strictly locked to the matched `MT5@<SERVER>` account
 * (never falls back to FYERS or another server).
 * - Diffs local vs remote SHA-256 so unchanged sealed partitions transfer 0 bytes.
 * - Downloads up to 3 chunks concurrently with per-chunk SHA-256 check + immediate
 *   manifest checkpointing (disconnects resume at the exact next missing partition). */
(function (root) {
    'use strict';

    const CONCURRENCY = 3;
    const MAX_CHUNK_RETRIES = 2;

    async function fetchJson(url, headers, signal) {
        const resp = await fetch(url, { method: 'GET', headers, signal });
        if (!resp) return { ok: false, status: 0, error: 'Network error' };
        if (!resp.ok) return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
        return { ok: true, status: resp.status, data: await resp.json() };
    }

    async function downloadOneChunk(target, sym, res, p, signal) {
        const url = `${target.base}/api/history/partitions/chunk?symbol=${encodeURIComponent(sym)}&part_id=${encodeURIComponent(p.part_id)}&resolution=${encodeURIComponent(res)}&from_ts=${Number(p.from_ts || 0)}&to_ts=${Number(p.to_ts || 0)}&account_id=${encodeURIComponent(target.accountId || '')}`;
        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
            if (signal?.aborted) return { ok: false, aborted: true };
            try {
                const resp = await fetch(url, { method: 'GET', headers: target.headers, signal });
                if (!resp?.ok) throw new Error(`HTTP ${resp?.status || 0}`);
                const ct = String(resp.headers.get('Content-Type') || '');
                if (ct.includes('application/json')) {
                    const j = await resp.json();
                    return { ok: true, empty: true, bars: Number(j.bars || 0), partId: p.part_id };
                }
                const u8 = new Uint8Array(await resp.arrayBuffer());
                const hdrSha = String(resp.headers.get('X-Content-SHA256') || p.sha256 || '').toLowerCase();
                const bars = Number(resp.headers.get('X-Bar-Count') || p.bars || 0);
                const priceScale = Number(resp.headers.get('X-Price-Scale') || p.price_scale || 0);
                const codec = String(resp.headers.get('X-Parquet-Codec') || p.codec || 'parquet_zstd');
                const state = String(resp.headers.get('X-Partition-State') || p.state || 'open');
                const minMs = Number(resp.headers.get('X-Earliest-Ms') || p.min_ms || 0);
                const maxMs = Number(resp.headers.get('X-Latest-Ms') || p.max_ms || 0);
                const wr = await root.TVPartitionStore.writeRawChunk(target.brokerNs, sym, res, p.part_id, u8, { sha256: hdrSha, bars, priceScale, codec, state, minMs, maxMs });
                if (!wr.ok) throw new Error(wr.error || 'Chunk write failed');
                return { ok: true, bars, bytes: wr.bytes, partId: p.part_id, storage: wr.storage };
            } catch (err) {
                if (signal?.aborted) return { ok: false, aborted: true };
                if (attempt >= MAX_CHUNK_RETRIES) return { ok: false, error: String(err?.message || err), partId: p.part_id };
                await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
        }
        return { ok: false, error: 'Retry exhausted', partId: p.part_id };
    }

    async function syncSeriesPartitions(target, sym, res, fromSec, toSec, opts = {}) {
        const plan = root.TVPartitionPlan, store = root.TVPartitionStore;
        if (!plan || !store || !target?.base) return { handled: false, fallbackReason: 'Partition modules unavailable' };
        const normRes = plan.normalizeBaseRes(res);
        if (!normRes) return { handled: false, fallbackReason: `Derived TF '${res}' skipped` };
        const manUrl = `${target.base}/api/history/partitions/manifest?symbol=${encodeURIComponent(sym)}&resolution=${encodeURIComponent(normRes)}&from_ts=${Number(fromSec || 0)}&to_ts=${Number(toSec || 0)}&account_id=${encodeURIComponent(target.accountId || '')}`;
        const mResp = await fetchJson(manUrl, target.headers, opts.signal);
        if (!mResp.ok) {
            return { handled: false, fallbackReason: mResp.status === 404 ? 'HTTP 404' : (mResp.error || 'Manifest error') };
        }
        const remote = mResp.data;
        if (!remote?.success || !Array.isArray(remote.partitions)) return { handled: false, fallbackReason: remote?.error || 'Invalid manifest' };
        const key = `${String(target.brokerNs || '').toUpperCase()}:${String(sym || '').toUpperCase()}::${normRes}`;
        const localMan = await store.getManifest(key);
        const todo = remote.partitions.filter((p) => {
            const loc = localMan?.partitions?.[p.part_id];
            if (!loc || !loc.bars) return true;
            if (p.state === 'sealed' && loc.state === 'sealed') {
                return Boolean(p.sha256 && loc.sha256 && p.sha256 !== loc.sha256);
            }
            return true; // open partition always refreshes
        });
        const total = todo.length;
        if (!total) return { handled: true, skipped: true, downloaded: 0, barsCount: 0, totalPartitions: remote.partitions.length, policy: remote.policy };

        let done = 0, totalBars = 0, totalBytes = 0, aborted = false;
        const errors = [];
        let cursor = 0;
        const worker = async () => {
            while (cursor < todo.length && !aborted) {
                const idx = cursor++;
                const p = todo[idx];
                opts.onProgress?.({ done, total, partId: p.part_id, policy: remote.policy, label: `${sym} · ${normRes} · ${p.part_id} (${done + 1}/${total})` });
                const resOne = await downloadOneChunk(target, sym, normRes, p, opts.signal);
                done++;
                if (resOne.aborted) { aborted = true; return; }
                if (resOne.ok) { totalBars += Number(resOne.bars || 0); totalBytes += Number(resOne.bytes || 0); }
                else errors.push(`${p.part_id}: ${resOne.error || 'failed'}`);
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
        return {
            handled: true, aborted, downloaded: done - errors.length,
            totalToDownload: total, totalPartitions: remote.partitions.length,
            barsCount: totalBars, bytes: totalBytes, policy: remote.policy, errors,
        };
    }

    const api = { CONCURRENCY, syncSeriesPartitions };
    if (root) root.TVPartitionSync = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
