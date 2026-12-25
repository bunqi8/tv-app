/* Hugging Face v3 Sealed Archive Client (`window.TVHfArchiveClient`).
 * Primary CDN source for completed past partitions (0 VPS load, works even when VPS is offline!):
 *   - 1m : completed past years (`data/{server}/{symbol}/1m/YYYY.parquet`)
 *   - 5S : completed past months (`data/{server}/{symbol}/5S/YYYY-MM.parquet`)
 *   - 1D : single file cut strictly at Dec 31 prev year (`data/{server}/{symbol}/1D/all.parquet`)
 * Strictly read-only, bounded 8s timeout, 15m in-memory manifest cache, 0 localStorage writes. */
(function (root) {
    'use strict';

    const DEFAULT_MT5_REPO = 'bnq-ii/tv-archive-mt5';
    const DEFAULT_FYERS_REPO = 'bnq-ii/tv-archive-fyers';
    const FETCH_TIMEOUT_MS = 8000;
    const MAN_TTL_MS = 15 * 60 * 1000;
    const MISS_TTL_MS = 10 * 60 * 1000;
    const _manCache = new Map(); // `${repo}::${srv}/${sym}` -> { atMs, miss, data }
    const _catCache = new Map(); // `${repo}` -> { atMs, miss, data }
    const _catInFlight = new Map(); // repo -> Promise

    function sanitizeServerSlug(brokerOrServer) {
        const raw = String(brokerOrServer || '').replace(/^MT5@/i, '').trim().toLowerCase();
        return raw.replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 48) || 'default';
    }

    function sanitizeSymbolSlug(symbol) {
        return String(symbol || '').trim().toUpperCase().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 48) || 'SYMBOL';
    }

    function repoForBroker(brokerNs) {
        return String(brokerNs || '').toUpperCase().startsWith('FYERS') ? DEFAULT_FYERS_REPO : DEFAULT_MT5_REPO;
    }

    function tfDirForRes(res) {
        const r = root.TVPartitionPlan?.normalizeBaseRes ? root.TVPartitionPlan.normalizeBaseRes(res) : String(res || '').toUpperCase();
        if (r === '1') return '1m';
        if (r === 'D') return '1D';
        if (r === '5S') return '5S';
        return '';
    }

    function isArchivedPartEligible(res, partId, nowMs = Date.now()) {
        const tf = tfDirForRes(res);
        if (!tf) return false;
        const dt = new Date(Number(nowMs || Date.now()));
        const curYr = dt.getUTCFullYear();
        const curYm = `${curYr}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
        const pid = String(partId || '').trim();
        if (tf === '1m') return /^\d{4}$/.test(pid) && Number(pid) < curYr;
        if (tf === '5S') return /^\d{4}-\d{2}$/.test(pid) && pid < curYm;
        return tf === '1D' && pid === 'all';
    }

    async function fetchWithTimeout(url, signal, timeoutMs = FETCH_TIMEOUT_MS) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        const onOuter = () => ctrl?.abort();
        if (signal) {
            if (signal.aborted) { if (timer) clearTimeout(timer); return null; }
            signal.addEventListener?.('abort', onOuter, { once: true });
        }
        try {
            return await fetch(url, { method: 'GET', signal: ctrl ? ctrl.signal : signal, cache: 'default' });
        } catch (_) {
            return null;
        } finally {
            if (timer) clearTimeout(timer);
            signal?.removeEventListener?.('abort', onOuter);
        }
    }

    function getTickerHfLinks(brokerNs, symbol) {
        const repo = repoForBroker(brokerNs);
        const srv = sanitizeServerSlug(brokerNs);
        const sym = sanitizeSymbolSlug(symbol);
        const base = `https://huggingface.co/datasets/${repo}`;
        return {
            repo,
            serverSlug: srv,
            symbolSlug: sym,
            repoUrl: base,
            manifestUrl: `${base}/blob/main/manifests/${srv}/${sym}.json`,
            dataDirUrl: `${base}/tree/main/data/${srv}/${sym}`,
        };
    }

    async function fetchCatalog(brokerNs, signal, opts = {}) {
        const repo = repoForBroker(brokerNs);
        const hit = _catCache.get(repo);
        if (!opts?.force && hit && (Date.now() - hit.atMs) < (hit.miss ? MISS_TTL_MS : MAN_TTL_MS)) {
            return hit.miss ? null : hit.data;
        }
        if (!opts?.force && _catInFlight.has(repo)) return _catInFlight.get(repo);
        const rawBase = `https://huggingface.co/datasets/${repo}/resolve/main/catalog.json`;
        const url = opts?.force ? `${rawBase}?t=${Date.now()}` : rawBase;
        const p = (async () => {
            const resp = await fetchWithTimeout(url, signal);
            if (!resp || !resp.ok) {
                _catCache.set(repo, { atMs: Date.now(), miss: true, data: null });
                return null;
            }
            try {
                const data = await resp.json();
                if (data && typeof data.symbols === 'object') {
                    _catCache.set(repo, { atMs: Date.now(), miss: false, data });
                    return data;
                }
            } catch (_) {}
            _catCache.set(repo, { atMs: Date.now(), miss: true, data: null });
            return null;
        })().finally(() => { _catInFlight.delete(repo); });
        _catInFlight.set(repo, p);
        return p;
    }

    async function fetchSymbolManifest(brokerNs, symbol, signal, opts = {}) {
        const repo = repoForBroker(brokerNs);
        const srv = sanitizeServerSlug(brokerNs);
        const sym = sanitizeSymbolSlug(symbol);
        const ck = `${repo}::${srv}/${sym}`;
        const hit = _manCache.get(ck);
        if (!opts?.force && hit && (Date.now() - hit.atMs) < (hit.miss ? MISS_TTL_MS : MAN_TTL_MS)) {
            return hit.miss ? null : hit.data;
        }
        // Pre-check catalog.json first (1 tiny 200 OK JSON) so unarchived servers/tickers NEVER trigger red 404s!
        const cat = await fetchCatalog(brokerNs, signal, opts);
        if (cat && cat.symbols && !cat.symbols[`${srv}/${sym}`]) {
            _manCache.set(ck, { atMs: Date.now(), miss: true, data: null });
            if (_manCache.size > 150) _manCache.delete(_manCache.keys().next().value);
            return null;
        }
        const rawBase = `https://huggingface.co/datasets/${repo}/resolve/main/manifests/${srv}/${sym}.json`;
        const url = opts?.force ? `${rawBase}?t=${Date.now()}` : rawBase;
        const resp = await fetchWithTimeout(url, signal);
        if (!resp || !resp.ok) {
            _manCache.set(ck, { atMs: Date.now(), miss: true, data: null });
            if (_manCache.size > 150) _manCache.delete(_manCache.keys().next().value);
            return null;
        }
        try {
            const data = await resp.json();
            if (data && data.timeframes) {
                _manCache.set(ck, { atMs: Date.now(), miss: false, data });
                return data;
            }
        } catch (_) {}
        _manCache.set(ck, { atMs: Date.now(), miss: true, data: null });
        return null;
    }

    async function tryFetchSealedPartition(brokerNs, symbol, res, partId, signal) {
        if (!isArchivedPartEligible(res, partId)) return { ok: false, reason: 'active_or_ineligible' };
        const tf = tfDirForRes(res);
        const man = await fetchSymbolManifest(brokerNs, symbol, signal);
        const entry = man?.timeframes?.[tf]?.[String(partId)];
        if (!entry || !entry.file || entry.sealed !== true) return { ok: false, reason: 'not_archived' };
        const repo = repoForBroker(brokerNs);
        const url = `https://huggingface.co/datasets/${repo}/resolve/main/${entry.file}`;
        const resp = await fetchWithTimeout(url, signal, 20000);
        if (!resp || !resp.ok) return { ok: false, reason: `http_${resp?.status || 0}` };
        try {
            const u8 = new Uint8Array(await resp.arrayBuffer());
            if (!u8.byteLength) return { ok: false, reason: 'empty' };
            if (entry.sha256 && root.TVPartitionStore?.sha256Hex) {
                const got = await root.TVPartitionStore.sha256Hex(u8);
                if (got && got !== String(entry.sha256).toLowerCase()) return { ok: false, reason: 'sha_mismatch' };
            }
            return {
                ok: true, source: 'hf_archive', repo, u8,
                sha256: String(entry.sha256 || '').toLowerCase(),
                bars: Number(entry.bars || 0),
                bytes: u8.byteLength,
                minMs: Number(entry.min_ms || 0),
                maxMs: Number(entry.max_ms || 0),
                codec: String(entry.codec || 'parquet_zstd'),
                priceScale: Number(entry.price_scale || 0),
                state: tf === '1D' ? 'open' : 'sealed',
            };
        } catch (err) {
            return { ok: false, reason: String(err?.message || err) };
        }
    }

    async function buildFallbackManifest(brokerNs, symbol, res, signal) {
        const tf = tfDirForRes(res);
        if (!tf) return null;
        const man = await fetchSymbolManifest(brokerNs, symbol, signal);
        const bucket = man?.timeframes?.[tf];
        if (!bucket || !Object.keys(bucket).length) return null;
        const partitions = Object.values(bucket).map((e) => ({
            part_id: String(e.part_id),
            from_ts: Math.floor(Number(e.min_ms || 0) / 1000),
            to_ts: Math.ceil(Number(e.max_ms || 0) / 1000),
            state: tf === '1D' ? 'open' : 'sealed',
            sha256: e.sha256, bytes: e.bytes, bars: e.bars,
            min_ms: e.min_ms, max_ms: e.max_ms, codec: e.codec, price_scale: e.price_scale,
            source: 'hf_archive',
        })).sort((a, b) => a.part_id.localeCompare(b.part_id));
        return {
            success: true, schema_ver: 3, symbol, res: tf === '1m' ? '1' : (tf === '1D' ? 'D' : '5S'),
            policy: tf === '1m' ? 'yearly' : (tf === '1D' ? 'single_forever' : 'monthly'),
            server_first_ms: Number(man.inception_ms || 0),
            inception_year: man.inception_ms ? new Date(man.inception_ms).getUTCFullYear() : 0,
            inception_source: 'hf_archive',
            tester_mode: 'hf_cdn',
            partitions,
        };
    }

    function compareSeriesWithHf(sel, hfMan) {
        const tf = tfDirForRes(sel?.res);
        const bucket = (hfMan && tf && hfMan.timeframes && hfMan.timeframes[tf]) ? hfMan.timeframes[tf] : {};
        const hfIds = Object.keys(bucket).filter((k) => bucket[k] && bucket[k].sealed === true).sort();
        const localParts = (sel?.partitions && typeof sel.partitions === 'object') ? sel.partitions : {};
        const byPartId = {};
        let matched = 0, localOnly = 0, shaDiff = 0;
        const hfOnlyParts = [];
        for (const pid of hfIds) {
            const loc = localParts[pid];
            const he = bucket[pid];
            if (!loc || !Number(loc.bars || 0)) {
                byPartId[pid] = { status: 'hf_only', hfEntry: he };
                hfOnlyParts.push(pid);
            } else if (tf !== '1D' && loc.sha256 && he.sha256 && String(loc.sha256).toLowerCase() !== String(he.sha256).toLowerCase()) {
                const sameData = Number(loc.bars) === Number(he.bars)
                    && Number(loc.min_ms || 0) === Number(he.min_ms || 0)
                    && Number(loc.max_ms || 0) === Number(he.max_ms || 0);
                if (sameData) {
                    byPartId[pid] = { status: 'hf_match', bytesDiffer: true, hfEntry: he };
                    matched++;
                } else {
                    byPartId[pid] = { status: 'sha_diff', hfEntry: he };
                    shaDiff++;
                }
            } else {
                byPartId[pid] = { status: 'hf_match', hfEntry: he };
                matched++;
            }
        }
        const nowMs = Date.now();
        for (const [pid, loc] of Object.entries(localParts)) {
            if (byPartId[pid]) continue;
            if (isArchivedPartEligible(sel?.res, pid, nowMs) && loc && loc.state === 'sealed' && Number(loc.bars || 0) > 0) {
                byPartId[pid] = { status: 'local_only' };
                localOnly++;
            } else {
                byPartId[pid] = { status: 'live' };
            }
        }
        const yrsCount = Object.keys(hfMan?.timeframes?.['1m'] || {}).length;
        const hasDaily = Boolean(hfMan?.timeframes?.['1D']?.all?.sealed);
        const has5s = Object.keys(hfMan?.timeframes?.['5S'] || {}).length;
        const summaryParts = [];
        if (yrsCount) summaryParts.push(`${yrsCount} yr${yrsCount === 1 ? '' : 's'} 1m`);
        if (hasDaily) summaryParts.push('1D');
        if (has5s) summaryParts.push(`${has5s} mo 5s`);
        return {
            hasManifest: Boolean(hfMan && hfMan.timeframes),
            tfDir: tf,
            onHfCount: hfIds.length,
            matched, localOnly, shaDiff,
            hfOnlyParts,
            byPartId,
            summaryText: summaryParts.length ? `On HF: ${summaryParts.join(' + ')}` : 'Not on HF yet',
        };
    }

    function clearCache() { _manCache.clear(); _catCache.clear(); _catInFlight.clear(); }

    const api = {
        DEFAULT_MT5_REPO, DEFAULT_FYERS_REPO,
        sanitizeServerSlug, sanitizeSymbolSlug, repoForBroker, tfDirForRes,
        isArchivedPartEligible, getTickerHfLinks, fetchCatalog, fetchSymbolManifest,
        compareSeriesWithHf, tryFetchSealedPartition, buildFallbackManifest, clearCache,
    };
    if (root) root.TVHfArchiveClient = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
