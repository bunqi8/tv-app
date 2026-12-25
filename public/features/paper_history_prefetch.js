/* On-demand Full Historical Data Prefetcher for Paper Account tickers.
 * Reuses FYERS (FyersAPI.getDeepHistory) & MT5 (MT5API.fetchBars) into TVBarCache Parquet ZSTD-7.
 * Pure chunk/broker planning helpers exported via module.exports for Node unit testing. */
(function (root) {
    'use strict';

    const DAY_SEC = 86400;
    const TF_PRESETS = [
        { res: '1', label: '1m', hint: 'Base for all intraday (2m–4h)', maxDays: 1825 },
        { res: '1D', label: '1D', hint: 'Base for Daily / Weekly / Monthly', maxDays: 7300 },
        { res: '5S', label: '5S ≤30d', hint: 'Opt-in only — rolling 30-day cap to avoid browser storage bloat', maxDays: 30 }
    ];
    const DEPTH_PRESETS = [
        { id: '90d', label: '90D', days: 90 },
        { id: '6m', label: '6M', days: 183 },
        { id: '1y', label: '1Y', days: 365 },
        { id: '2y', label: '2Y', days: 730 },
        { id: '5y', label: '5Y', days: 1825 },
        { id: 'max', label: 'MAX', days: 13500 }
    ];

    function normalizeBareTicker(sym) {
        if (!sym) return '';
        const parts = String(sym).toUpperCase().trim().split(':').filter(Boolean);
        return parts.length ? parts[parts.length - 1].trim() : '';
    }

    function hasFyersIndusAuth() {
        const ind = root.FyersIndusHistory;
        if (!ind) return false;
        try {
            if (typeof ind.isCorsBlocked === 'function' && ind.isCorsBlocked()) return false;
            return Boolean(typeof ind.hasWebuiHistoryAuth === 'function' && ind.hasWebuiHistoryAuth());
        } catch (_) { return false; }
    }

    function getChunkWindowSec(broker, res, opts) {
        const s = String(res || '5').toUpperCase().trim();
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        const useIndus = (opts && typeof opts.useIndus === 'boolean') ? opts.useIndus : (!isMt5 && hasFyersIndusAuth());
        if (isMt5) {
            if (/^\d*(S|T)$/.test(s)) return 6 * 3600; // Matches fleet_worker.py 6h *S clamp
            if (/^\d*(D|W|M)$/.test(s)) return 20 * 365 * DAY_SEC;
            const mins = parseInt(s, 10) || 1;
            if (mins <= 1) return 30 * DAY_SEC;   // ~43k 1m bars (under 50k cap)
            if (mins <= 5) return 150 * DAY_SEC;  // ~43k 5m bars (under 50k cap)
            return 365 * DAY_SEC;
        }
        // FYERS Indus supports 20Y daily, 365d intraday, 30d seconds; Data API supports 366d daily, 100d intraday, 30d seconds
        if (/^\d*(D|W|M)$/.test(s)) return (useIndus ? 20 * 365 : 365) * DAY_SEC;
        if (/^\d*(S|T)$/.test(s)) return (useIndus ? 30 : 25) * DAY_SEC;
        return (useIndus ? 365 : 90) * DAY_SEC;
    }

    function getEffectiveDays(res, requestedDays, broker) {
        const req = Math.max(1, Number(requestedDays || 365));
        const s = String(res || '5').toUpperCase().trim();
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        if (/^\d*(S|T)$/.test(s)) return Math.min(req, isMt5 ? 1 : 30); // MT5 *S capped at 1d (4x6h) to protect worker RAM
        if (/^\d*(D|W|M)$/.test(s)) return Math.min(req, 13500); // ~37Y (back to 1990) — stops early on empty chunks
        // MT5 terminals hold full .hcc history back to 2004+ (e.g. XAUUSD 2004-06-11); FYERS stays at 15Y
        return Math.min(req, isMt5 ? 9125 : 5475);
    }

    function buildChunks(fromSec, toSec, chunkSec) {
        const lo = Math.floor(Number(fromSec || 0));
        const hi = Math.floor(Number(toSec || 0));
        const step = Math.max(60, Math.floor(Number(chunkSec || 90 * DAY_SEC)));
        if (!(hi > lo)) return [];
        const chunks = [];
        for (let end = hi; end > lo; end -= step) {
            chunks.push({ from: Math.max(lo, end - step), to: end });
        }
        return chunks;
    }

    function inferBrokerForTicker(ticker, acc, cacheMetas) {
        const raw = String(ticker || '').toUpperCase().trim();
        const bare = normalizeBareTicker(raw);
        if (acc && acc.brokerBindMode === 'strict_broker_server' && acc.boundBrokerKey) {
            return String(acc.boundBrokerKey).toUpperCase().startsWith('MT5') ? 'MT5' : 'FYERS';
        }
        if (Array.isArray(cacheMetas)) {
            const hit = cacheMetas.find((m) => m && normalizeBareTicker(m.symbol || m.key) === bare && m.broker);
            if (hit) return String(hit.broker).toUpperCase().startsWith('MT5') ? 'MT5' : 'FYERS';
        }
        if (/^(NSE|BSE|MCX):/.test(raw) || /-(INDEX|EQ|FUT)$/.test(bare) || /\d{2}[A-Z]{3}\d*(CE|PE|FUT)$/.test(bare)) return 'FYERS';
        if (/^(XAU|XAG|BTC|ETH|US30|US100|NAS100|SPX|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD)/.test(bare)) return 'MT5';
        return 'FYERS';
    }

    function resolveSymbolForFetch(ticker, broker, cacheMetas) {
        const raw = String(ticker || '').toUpperCase().trim();
        const bare = normalizeBareTicker(raw);
        if (raw.includes(':')) return raw;
        if (Array.isArray(cacheMetas)) {
            const hit = cacheMetas.find((m) => m && normalizeBareTicker(m.symbol || m.key) === bare && m.symbol);
            if (hit) return String(hit.symbol).toUpperCase().trim();
        }
        if (String(broker).toUpperCase().startsWith('MT5')) return bare;
        if (/-INDEX$/.test(bare)) return `NSE:${bare}`;
        return bare;
    }

    function isHardStopError(msg) {
        const s = String(msg || '').toLowerCase();
        return /limit|unauthorized|token|invalid symbol|valid symbol|expired f&o|rate|401|403|429|standard plan/.test(s);
    }

    function findCachedMeta(broker, symbol, res, cacheList) {
        const bare = normalizeBareTicker(symbol);
        const rc = root.TVBarCache?.canonResolution ? root.TVBarCache.canonResolution(res) : String(res || '').toUpperCase();
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        return (Array.isArray(cacheList) ? cacheList : []).find((m) => {
            if (!m) return false;
            const mMt5 = String(m.broker || '').toUpperCase().startsWith('MT5');
            if (mMt5 !== isMt5) return false;
            const mRes = root.TVBarCache?.canonResolution ? root.TVBarCache.canonResolution(m.res) : String(m.res || '').toUpperCase();
            return mRes === rc && normalizeBareTicker(m.symbol || m.key) === bare;
        }) || null;
    }

    function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

    async function sha256Hex(u8) {
        try {
            if (!root.crypto || !root.crypto.subtle) return '';
            const buf = await root.crypto.subtle.digest('SHA-256', u8);
            return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
        } catch (_) { return ''; }
    }

    function findMt5AccountForBroker(api, rawBrokerOrServer) {
        const list = Array.isArray(api?.accounts) ? api.accounts : [];
        const raw = String(rawBrokerOrServer || '').trim().toUpperCase().replace(/^MT5@/, '');
        if (!raw || raw === 'MT5') return null;
        const want = raw.replace(/[^A-Z0-9]+/g, '');
        const hits = list.filter((a) => a && a.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return hits.find((a) => a.connected !== false) || hits[0] || null;
    }

    function resolveMt5BridgeTargetForBroker(rawBrokerNs, account = null) {
        const api = root.MT5API;
        if (!api) return null;
        const raw = String(rawBrokerNs || '').trim();
        if (raw && raw.toUpperCase().startsWith('MT5@')) {
            const matched = findMt5AccountForBroker(api, raw);
            if (!matched) return null;
            const accId = String(matched.id);
            const ep = (typeof api.getEndpointForAccount === 'function' ? api.getEndpointForAccount(accId) : null)
                || (typeof api.getActiveEndpoint === 'function' ? api.getActiveEndpoint() : null);
            const base = ep?.url ? String(ep.url).replace(/\/+$/, '') : '';
            const key = ep?.apiKey ? String(ep.apiKey).trim() : '';
            if (!base || !key) return null;
            const srv = String(matched.server || raw.slice(4)).toUpperCase().trim().replace(/[^A-Z0-9-]+/g, '_').replace(/^_+|_+$/g, '');
            return {
                base,
                headers: { 'Authorization': `Bearer ${key}`, 'X-Bridge-Key': key, 'Content-Type': 'application/json' },
                accountId: accId,
                endpointId: ep?.id || '',
                brokerNs: srv ? `MT5@${srv}` : raw.toUpperCase(),
            };
        }
        return resolveMt5BridgeTarget(account);
    }

    function resolveMt5BridgeTarget(account) {
        const api = root.MT5API;
        if (!api) return null;
        const isBoundMt5 = String((account && account.boundBrokerKey) || '').toLowerCase().startsWith('mt5');
        const wantSrv = isBoundMt5 && account && account.boundServer ? String(account.boundServer).trim() : '';
        const hasAccList = Array.isArray(api.accounts) && api.accounts.length > 0;
        const matched = (wantSrv && hasAccList) ? findMt5AccountForBroker(api, wantSrv) : null;
        if (wantSrv && hasAccList && account?.brokerBindMode === 'strict_broker_server' && !matched) return null;
        const acc = matched || (typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null);
        const accId = acc && acc.id ? String(acc.id) : null;
        const ep = (accId && typeof api.getEndpointForAccount === 'function' ? api.getEndpointForAccount(accId) : null)
            || (typeof api.getActiveEndpoint === 'function' ? api.getActiveEndpoint() : null);
        const base = ep && ep.url ? String(ep.url).replace(/\/+$/, '') : '';
        const key = ep && ep.apiKey ? String(ep.apiKey).trim() : '';
        if (!base || !key) return null;
        const rawSrv = (acc && acc.server) || (matched ? wantSrv : (wantSrv || ''));
        const srv = String(rawSrv).toUpperCase().trim().replace(/[^A-Z0-9-]+/g, '_').replace(/^_+|_+$/g, '');
        const brokerNs = srv ? `MT5@${srv}` : (accId ? `MT5@ACC_${accId.toUpperCase().replace(/[^A-Z0-9-]+/g, '_')}` : 'MT5');
        return {
            base,
            headers: { 'Authorization': `Bearer ${key}`, 'X-Bridge-Key': key, 'Content-Type': 'application/json' },
            accountId: accId,
            endpointId: ep?.id || '',
            brokerNs
        };
    }

    function calcTurboStagePct(stage, meta, dlRatio) {
        const st = String(stage || (meta && meta.status) || '').toLowerCase();
        const elapsed = Math.max(0, Number(meta && meta.elapsed_sec || 0));
        const hccMb = Math.max(0, Number(meta && meta.hcc_mb || 0));
        if (st === 'queued' || st === 'starting') return 5;
        if (st === 'warming_hcc') return Math.min(34, 10 + Math.round(elapsed * 0.8 + Math.min(8, hccMb / 40)));
        if (st === 'packing_parquet') return Math.min(48, 36 + Math.round(Math.min(12, elapsed * 0.5)));
        if (st === 'downloading') return 50 + Math.round(Math.max(0, Math.min(1, Number(dlRatio || 0))) * 42);
        if (st === 'verifying') return 95;
        if (st === 'merging') return 98;
        return 10;
    }

    function blendTurboSubPct(stats, jobChunksLen, stagePct) {
        const total = Number(stats && stats.totalChunks || 0);
        const done = Number(stats && stats.doneChunks || 0);
        const span = Math.max(1, Number(jobChunksLen || 1));
        if (total > 0) return Math.min(99, Math.max(1, Math.round(((done + span * (stagePct / 100)) / total) * 100)));
        return Math.min(99, Math.max(1, Math.round(stagePct)));
    }

    async function tryMt5TurboParquetJob(job, fromSec, toSec, effDays, account, signal, onProgress, stats) {
        if (effDays < 180 || (job.res !== '1' && job.res !== '1D')) return { handled: false };
        const target = resolveMt5BridgeTarget(account);
        const bc = root.TVBarCache;
        const canSave = bc && (typeof bc.saveRawParquet === 'function' || (typeof bc.decodeBars === 'function' && typeof bc.saveBars === 'function'));
        if (!target || !canSave) return { handled: false };
        let jobId = '';
        const jobChunksLen = Array.isArray(job && job.chunks) ? job.chunks.length : 1;
        const emitTurbo = (stagePct, current) => onProgress({ ...stats, subPct: blendTurboSubPct(stats, jobChunksLen, stagePct), current });
        const cleanupRemote = () => {
            if (!jobId) return;
            fetch(`${target.base}/api/history/export/${jobId}`, { method: 'DELETE', headers: target.headers }).catch(() => {});
        };
        try {
            emitTurbo(calcTurboStagePct('starting'), `${job.ticker} · ${job.res} · MT5 Turbo .hcc warmup…`);
            const stResp = await fetch(`${target.base}/api/history/export/start`, {
                method: 'POST', headers: target.headers, signal,
                body: JSON.stringify({ symbol: job.fetchSym, resolution: job.res, from_ts: fromSec, to_ts: toSec, account_id: target.accountId })
            });
            if (!stResp || !stResp.ok) return { handled: false, fallbackReason: `HTTP ${stResp ? stResp.status : 0}` };
            const started = await stResp.json();
            jobId = String(started && started.job_id || '');
            if (!jobId) return { handled: false };

            let jobMeta = await new Promise((resolve) => {
                let latest = started;
                let lastEventAt = Date.now();
                let lastPollAt = 0;
                let finished = false;
                const hardCapAt = Date.now() + 660000; // 11m absolute ceiling
                const IDLE_WATCHDOG_MS = 45000;
                const FALLBACK_POLL_MS = 15000;

                const fmtProgLabel = (m) => {
                    const st = m.status === 'packing_parquet' ? 'packing ZSTD-7 Parquet' : (m.detail || 'warming .hcc');
                    const hcc = Number(m.hcc_mb || 0) > 0 ? ` · ${Number(m.hcc_mb).toFixed(1)} MB .hcc` : '';
                    const incMs = Number(m.server_first_ms || m.terminal_first_ms || 0);
                    const inc = (incMs > 0 && !String(st).toLowerCase().includes('inception')) ? ` · since ${fmtDate(incMs)}` : '';
                    const el = Number(m.elapsed_sec || 0) > 0 ? ` · ${Math.round(Number(m.elapsed_sec))}s` : '';
                    return `${job.ticker} · ${job.res} · MT5 ${st}${inc}${hcc}${el}`;
                };

                const isTerminal = (st) => st === 'ready' || st === 'empty' || st === 'error' || st === 'cancelled';

                let boundWs = null;
                const getActiveWs = () => {
                    const api = root.MT5API;
                    const ep = api && typeof api.getActiveEndpoint === 'function' ? api.getActiveEndpoint() : null;
                    return (api && api.wsSockets && ep && api.wsSockets.get(ep.id)) || (api && api.ws) || null;
                };
                const onWsMessage = (ev) => {
                    try {
                        const msg = typeof ev?.data === 'string' ? JSON.parse(ev.data) : null;
                        if (msg && msg.type === 'history_export_progress') applyUpdate(msg);
                    } catch (_) {}
                };
                const syncWsBinding = () => {
                    const cur = getActiveWs();
                    if (cur === boundWs) return;
                    try { boundWs?.removeEventListener?.('message', onWsMessage); } catch (_) {}
                    boundWs = cur;
                    try { boundWs?.addEventListener?.('message', onWsMessage); } catch (_) {}
                };
                const finish = (meta) => {
                    if (finished) return;
                    finished = true;
                    clearInterval(timer);
                    try { boundWs?.removeEventListener?.('message', onWsMessage); } catch (_) {}
                    try { root.removeEventListener?.('tv_mt5_history_export_progress', onWsProgress); } catch (_) {}
                    try { signal?.removeEventListener?.('abort', onAbort); } catch (_) {}
                    resolve(meta);
                };

                const applyUpdate = (m) => {
                    if (!m || String(m.job_id || '') !== jobId) return;
                    latest = m;
                    lastEventAt = Date.now(); // Reset idle watchdog on every live WS/poll update
                    if (isTerminal(m.status)) { finish(m); return; }
                    emitTurbo(calcTurboStagePct(m.status, m), fmtProgLabel(m));
                };

                const onWsProgress = (ev) => applyUpdate(ev && ev.detail);
                const onAbort = () => finish({ ...latest, status: 'aborted' });

                syncWsBinding();
                try { root.addEventListener?.('tv_mt5_history_export_progress', onWsProgress); } catch (_) {}
                try { signal?.addEventListener?.('abort', onAbort, { once: true }); } catch (_) {}
                if (signal && signal.aborted) { onAbort(); return; }

                const timer = setInterval(async () => {
                    const now = Date.now();
                    if (signal && signal.aborted) { onAbort(); return; }
                    if (now > hardCapAt) { finish({ ...latest, status: 'error', error: 'Export exceeded 11m ceiling' }); return; }
                    syncWsBinding(); // Auto-rebind if MT5 WebSocket reconnected mid-download
                    // Only poll HTTP status if no WebSocket progress arrived for >=15s (reconnect fallback)
                    if ((now - lastEventAt) >= FALLBACK_POLL_MS && (now - lastPollAt) >= FALLBACK_POLL_MS) {
                        lastPollAt = now;
                        try {
                            const pResp = await fetch(`${target.base}/api/history/export/status/${jobId}`, { method: 'GET', headers: target.headers, signal });
                            if (pResp && pResp.ok) {
                                applyUpdate(await pResp.json());
                                return;
                            }
                        } catch (_) {}
                    }
                    if ((now - lastEventAt) >= IDLE_WATCHDOG_MS) {
                        finish({ ...latest, status: 'error', error: 'Export stalled (no progress for 45s)' });
                    }
                }, 1500);
            });
            if (jobMeta.status === 'aborted') { cleanupRemote(); return { handled: true, aborted: true, barsCount: 0 }; }
            if (jobMeta.status === 'empty') {
                cleanupRemote();
                if (!jobMeta.verified_complete) {
                    return { handled: false, fallbackReason: jobMeta.error || 'MT5 export returned empty (unverified)' };
                }
                return { handled: true, barsCount: 0, verifiedComplete: true };
            }
            if (jobMeta.status !== 'ready') { cleanupRemote(); return { handled: false, fallbackReason: jobMeta.error || jobMeta.status }; }

            const totalBytes = Number(jobMeta.file_size || 0);
            emitTurbo(calcTurboStagePct('downloading', null, 0), `${job.ticker} · ${job.res} · Downloading ${(totalBytes / 1048576).toFixed(1)} MB Parquet…`);
            const dlResp = await fetch(`${target.base}/api/history/export/download/${jobId}`, { method: 'GET', headers: target.headers, signal });
            if (!dlResp || !dlResp.ok) { cleanupRemote(); return { handled: false }; }
            let u8 = null;
            if (dlResp.body && typeof dlResp.body.getReader === 'function' && totalBytes > 0) {
                const reader = dlResp.body.getReader();
                const chunks = [];
                let got = 0, lastUi = 0;
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value && value.byteLength) {
                        chunks.push(value);
                        got += value.byteLength;
                        const now = Date.now();
                        if (now - lastUi > 250) {
                            lastUi = now;
                            const ratio = got / totalBytes;
                            const dlPct = Math.min(100, Math.round(ratio * 100));
                            emitTurbo(calcTurboStagePct('downloading', null, ratio), `${job.ticker} · ${job.res} · Downloading ${(got / 1048576).toFixed(1)} / ${(totalBytes / 1048576).toFixed(1)} MB (${dlPct}%)`);
                        }
                    }
                }
                u8 = new Uint8Array(got);
                let off = 0;
                for (const c of chunks) { u8.set(c, off); off += c.byteLength; }
                chunks.length = 0;
            } else {
                u8 = new Uint8Array(await dlResp.arrayBuffer());
            }
            const expectedSha = String(dlResp.headers.get('X-Content-SHA256') || jobMeta.sha256 || '').toLowerCase();
            if (expectedSha) {
                emitTurbo(calcTurboStagePct('verifying'), `${job.ticker} · ${job.res} · Verifying SHA-256…`);
                const gotSha = await sha256Hex(u8);
                if (gotSha && gotSha !== expectedSha) { u8 = null; cleanupRemote(); return { handled: false, fallbackReason: 'SHA-256 mismatch' }; }
            }
            const codec = String(dlResp.headers.get('X-Parquet-Codec') || jobMeta.codec || 'parquet_zstd_7');
            const barCount = Number(dlResp.headers.get('X-Bar-Count') || jobMeta.bar_count || 0);
            const verifiedComplete = dlResp.headers.get('X-Verified-Complete') === '1' || Boolean(jobMeta.verified_complete);
            const serverFirstMs = Number(dlResp.headers.get('X-Server-First-Ms') || jobMeta.server_first_ms || 0);
            const terminalFirstMs = Number(dlResp.headers.get('X-Terminal-First-Ms') || jobMeta.terminal_first_ms || 0);
            const hccSynced = dlResp.headers.get('X-Hcc-Synced') === '1' || Boolean(jobMeta.hcc_synced);
            const inceptionSource = String(dlResp.headers.get('X-Inception-Source') || jobMeta.inception_source || '');
            const fileSize = u8.byteLength;

            // Non-destructive zero-decode save: merges in DuckDB if existing cache is wider (never overwrites!)
            if (typeof bc.saveRawParquet === 'function' && barCount > 0) {
                if (!root.TVParquetMerge && typeof root.TVLazyLoadFeature === 'function') {
                    await root.TVLazyLoadFeature('features/tv_bar_cache/parquet_merge.js?v=20261223pmg6', { immediate: true }).catch(() => {});
                }
                emitTurbo(calcTurboStagePct('merging'), `${job.ticker} · ${job.res} · Merging ${(fileSize / 1048576).toFixed(1)} MB Parquet into IndexedDB…`);
                const saved = await bc.saveRawParquet(target.brokerNs, job.fetchSym, job.res, u8, {
                    barCount, codec, fromSec, toSec, isEnd: verifiedComplete,
                    earliestMs: Number(jobMeta.earliest_ms || 0),
                    latestMs: Number(jobMeta.latest_ms || 0)
                });
                u8 = null;
                cleanupRemote();
                if (saved && saved.refusedOverwrite) return { handled: false, fallbackReason: saved.reason || 'Merge required' };
                if (!saved || !saved.confirmedDb) return { handled: false, fallbackReason: 'IndexedDB save failed' };
                return {
                    handled: true, barsCount: Number(saved.saved || barCount), merged: Boolean(saved.merged),
                    method: jobMeta.method || 'turbo_hcc', codec: saved.codec || codec, fileSize,
                    verifiedComplete, earliestMs: Number(jobMeta.earliest_ms || 0), latestMs: Number(jobMeta.latest_ms || 0),
                    serverFirstMs, terminalFirstMs, hccSynced, inceptionSource
                };
            }
            if (fileSize > 16 * 1024 * 1024) {
                u8 = null; cleanupRemote();
                return { handled: false, fallbackReason: 'Parquet >16 MB requires TVBarCache.saveRawParquet' };
            }
            const decoded = await bc.decodeBars({ codec, payload: u8 }, `${target.brokerNs}:${job.fetchSym}::${job.res}`);
            u8 = null;
            if (!Array.isArray(decoded) || !decoded.length) { cleanupRemote(); return { handled: false, fallbackReason: 'Parquet decode empty' }; }
            await bc.saveBars(target.brokerNs, job.fetchSym, job.res, decoded, { fromSec, toSec, verifiedHttp200: true, isEnd: verifiedComplete, maxBarsInChunk: 5000000 });
            cleanupRemote();
            return {
                handled: true, barsCount: decoded.length, method: jobMeta.method || 'turbo_hcc', codec, fileSize,
                verifiedComplete, earliestMs: Number(jobMeta.earliest_ms || 0), latestMs: Number(jobMeta.latest_ms || 0),
                serverFirstMs, terminalFirstMs, hccSynced, inceptionSource
            };
        } catch (err) {
            cleanupRemote();
            return { handled: false, fallbackReason: (err && err.message) || 'turbo_error' };
        }
    }

    async function prefetchTickers(opts) {
        const o = opts && typeof opts === 'object' ? opts : {};
        const tickers = Array.from(new Set((Array.isArray(o.tickers) ? o.tickers : [o.ticker]).map((t) => String(t || '').trim()).filter(Boolean)));
        const resList = Array.from(new Set((Array.isArray(o.resList) && o.resList.length ? o.resList : ['1', '1D']).map(String)));
        const requestedDays = Math.max(1, Number(o.depthDays || 365));
        const signal = o.signal || null;
        const onProgress = typeof o.onProgress === 'function' ? o.onProgress : () => {};
        const bc = root.TVBarCache;
        const nowSec = Math.floor(Date.now() / 1000);
        const cacheList = (bc && typeof bc.listAllCaches === 'function') ? await bc.listAllCaches().catch(() => []) : [];

        const jobs = [];
        for (const t of tickers) {
            const broker = o.broker ? String(o.broker).toUpperCase() : inferBrokerForTicker(t, o.account, cacheList);
            const fetchSym = resolveSymbolForFetch(t, broker, cacheList);
            for (const res of resList) {
                const effDays = getEffectiveDays(res, requestedDays, broker);
                const chunkSec = getChunkWindowSec(broker, res);
                const fromSec = nowSec - effDays * DAY_SEC;
                const chunks = buildChunks(fromSec, nowSec, chunkSec);
                const meta = findCachedMeta(broker, fetchSym, res, cacheList);
                jobs.push({ ticker: normalizeBareTicker(t), fetchSym, broker, res, fromSec, toSec: nowSec, effDays, chunks, meta });
            }
        }

        const totalChunks = jobs.reduce((acc, j) => acc + j.chunks.length, 0);
        const stats = { doneChunks: 0, totalChunks, skippedCached: 0, fetchedBars: 0, errors: [], stoppedEarly: 0, aborted: false };

        for (const job of jobs) {
            let emptyStreak = 0;
            const ranges = (job.meta && Array.isArray(job.meta.ranges)) ? job.meta.ranges : [];
            const isMt5 = job.broker.startsWith('MT5');
            const emptyLimit = isMt5 ? 2 : 1; // FYERS 200 no_data is authoritative end; MT5 cold .hcc uses 2-chunk guard

            if (isMt5) {
                if (!root.TVHfArchiveClient && typeof root.TVLazyLoadFeature === 'function') {
                    await root.TVLazyLoadFeature('features/tv_bar_cache/hf_archive_client.js?v=20261225hfa4', { immediate: true }).catch(() => {});
                }
                const pTarget = root.TVPartitionSync?.syncSeriesPartitions ? resolveMt5BridgeTargetForBroker(job.broker, o.account) : null;
                if (pTarget && root.TVPartitionPlan?.normalizeBaseRes?.(job.res)) {
                    const baseDone = stats.doneChunks;
                    const baseBars = stats.fetchedBars;
                    const baseSkipped = stats.skippedCached;
                    const ps = await root.TVPartitionSync.syncSeriesPartitions(pTarget, job.fetchSym, job.res, job.fromSec, job.toSec, {
                        signal,
                        forceRefresh: Boolean(o.forceRefresh),
                        skipHf: Boolean(o.skipHf),
                        onProgress: (st) => {
                            const pTot = Number(st.total || 0);
                            const pDone = Number(st.done || 0);
                            const pBars = Number(st.bars || 0);
                            const pSkip = Number(st.skipped || 0);
                            const pct = pTot > 0 ? Math.min(99, Math.round((pDone / pTot) * 100)) : 0;
                            const mappedDone = pTot > 0 ? (baseDone + Math.round((pDone / pTot) * job.chunks.length)) : baseDone;
                            onProgress({
                                ...stats,
                                partMode: true,
                                partDone: pDone,
                                partTotal: pTot,
                                doneChunks: pTot > 0 ? pDone : mappedDone,
                                totalChunks: pTot > 0 ? pTot : stats.totalChunks,
                                skippedCached: baseSkipped + pSkip,
                                fetchedBars: baseBars + pBars,
                                subPct: pct,
                                errors: Array.isArray(st.errors) && st.errors.length ? [...stats.errors, ...st.errors] : stats.errors,
                                current: `${st.label || job.ticker}${st.policy ? ` · ${st.policy}` : ''}`,
                            });
                        },
                    }).catch(() => ({ handled: false }));
                    if (ps?.handled) {
                        if (ps.aborted) { stats.aborted = true; onProgress({ ...stats, current: 'Stopped' }); return stats; }
                        stats.fetchedBars += Number(ps.barsCount || 0);
                        stats.skippedCached += Number(ps.skippedCount || 0);
                        stats.doneChunks += job.chunks.length;
                        stats.partitionsUsed = (stats.partitionsUsed || 0) + 1;
                        if (Array.isArray(ps.errors) && ps.errors.length) stats.errors.push(`${job.ticker} ${job.res}: ${ps.errors[0]}`);
                        onProgress({ ...stats, partMode: false, subPct: 0, current: `${job.ticker} · ${job.res} · Partitioned (${ps.policy || 'v3'}, ${ps.downloaded || 0}/${ps.totalToDownload || ps.totalPartitions || 0})` });
                        continue;
                    }
                }
                const turbo = await tryMt5TurboParquetJob(job, job.fromSec, job.toSec, job.effDays, o.account, signal, onProgress, stats);
                if (turbo.handled) {
                    if (turbo.aborted) { stats.aborted = true; onProgress({ ...stats, current: 'Stopped' }); return stats; }
                    stats.fetchedBars += Number(turbo.barsCount || 0);
                    stats.doneChunks += job.chunks.length;
                    stats.turboUsed = (stats.turboUsed || 0) + 1;
                    const incMs = Number(turbo.serverFirstMs || turbo.terminalFirstMs || 0);
                    const incSrcTag = turbo.inceptionSource === 'mql5_server_firstdate' ? 'MT5 server' : (incMs > 0 ? 'MT5 terminal' : '');
                    const incBadge = incMs > 0 ? ` · inception ${fmtDate(incMs)} (${incSrcTag})` : '';
                    if (turbo.verifiedComplete === false) {
                        const spanTxt = turbo.earliestMs ? ` (${fmtDate(turbo.earliestMs)} → ${fmtDate(turbo.latestMs)})` : '';
                        const srvTxt = turbo.serverFirstMs > 0 ? ` vs server inception ${fmtDate(turbo.serverFirstMs)}` : ' — terminal MaxBars or .hcc sync may be incomplete';
                        stats.errors.push(`${job.ticker} ${job.res}: Incomplete MT5 history${spanTxt}${srvTxt}`);
                    }
                    onProgress({ ...stats, current: `${job.ticker} · ${job.res} · Turbo Parquet (${Number(turbo.barsCount || 0).toLocaleString()} bars${incBadge})` });
                    continue;
                }
                if (turbo.fallbackReason && !/HTTP 404|HTTP 409/.test(String(turbo.fallbackReason))) {
                    stats.errors.push(`${job.ticker} ${job.res}: Turbo failed (${turbo.fallbackReason}) — trying chunks`);
                }
            }

            for (let i = 0; i < job.chunks.length; i++) {
                if (signal && signal.aborted) { stats.aborted = true; onProgress({ ...stats, current: 'Stopped' }); return stats; }
                const chunk = job.chunks[i];
                const covered = Boolean(bc && typeof bc.isRangeCovered === 'function' && ranges.length && bc.isRangeCovered(ranges, chunk.from, chunk.to));
                if (covered) {
                    stats.skippedCached++;
                    stats.doneChunks++;
                    onProgress({ ...stats, current: `${job.ticker} · ${job.res} (cached)` });
                    continue;
                }

                onProgress({ ...stats, current: `${job.ticker} · ${job.res} · ${job.broker} (${i + 1}/${job.chunks.length})` });
                let hadErr = false;
                try {
                    if (isMt5) {
                        if (!root.MT5API?.fetchBars) throw new Error('MT5 API not connected');
                        const hasSrv = job.broker.includes('@');
                        const accHit = hasSrv ? findMt5AccountForBroker(root.MT5API, job.broker) : null;
                        if (hasSrv && !accHit) throw new Error(`MT5 account for ${job.broker} is not connected`);
                        const bars = await root.MT5API.fetchBars(job.fetchSym, job.res, chunk.from, chunk.to, 50000, accHit ? accHit.id : null, { noCacheFallback: Boolean(o.forceRefresh) });
                        const n = Array.isArray(bars) ? bars.length : 0;
                        stats.fetchedBars += n;
                        if (n === 0) emptyStreak++; else emptyStreak = 0;
                    } else {
                        if (!root.FyersAPI?.getDeepHistory) throw new Error('FYERS API not ready');
                        const r = await root.FyersAPI.getDeepHistory(job.fetchSym, job.res, chunk.from, chunk.to, { reason: 'paper_prefetch' });
                        const n = Array.isArray(r?.data) ? r.data.length : 0;
                        stats.fetchedBars += n;
                        if (r?.hadError) {
                            hadErr = true;
                            const msg = String(r.error || r.message || 'Fetch error');
                            stats.errors.push(`${job.ticker} ${job.res}: ${msg}`);
                            if (isHardStopError(msg)) { stats.stoppedEarly++; stats.doneChunks += (job.chunks.length - i); break; }
                        } else if (n === 0) emptyStreak++;
                        else emptyStreak = 0;
                    }
                } catch (err) {
                    hadErr = true;
                    const msg = (err && err.message) || String(err);
                    stats.errors.push(`${job.ticker} ${job.res}: ${msg}`);
                    if (isHardStopError(msg)) { stats.stoppedEarly++; stats.doneChunks += (job.chunks.length - i); break; }
                }

                stats.doneChunks++;
                if (!hadErr && emptyStreak >= emptyLimit) {
                    stats.stoppedEarly++;
                    stats.doneChunks += (job.chunks.length - i - 1);
                    if (isMt5) stats.errors.push(`${job.ticker} ${job.res}: Stopped after 2 empty MT5 chunks (older .hcc may not be synced yet)`);
                    break;
                }
                if (i < job.chunks.length - 1) await sleep(220);
            }
        }
        onProgress({ ...stats, current: stats.aborted ? 'Stopped' : (stats.errors.length ? 'Complete (with warnings)' : 'Complete') });
        return stats;
    }

    function fmtDate(ms) {
        if (!ms || !Number.isFinite(ms)) return '—';
        if (ms > 1e14) return 'Bad TS (delete)';
        return new Date(ms).toISOString().slice(0, 10);
    }

    function fmtSpan(fromMs, toMs) {
        if (Number(fromMs) > 1e14 || Number(toMs) > 1e14) return 'corrupt';
        const d = Math.max(0, (Number(toMs || 0) - Number(fromMs || 0)) / 86400000);
        if (d >= 365) return `${(d / 365).toFixed(1)}y`;
        if (d >= 30) return `${Math.round(d / 30.4)}mo`;
        if (d >= 1) return `${Math.round(d)}d`;
        return d > 0 ? '<1d' : '—';
    }

    function fmtBytes(bytes) {
        const b = Number(bytes || 0);
        if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
        if (b >= 1024) return `${Math.round(b / 1024)} KB`;
        return b > 0 ? `${b} B` : '—';
    }

    function esc(v) {
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function isCanonicalRes(res) {
        const s = String(res || '').toUpperCase().trim();
        return s === '1' || s === '1M' || s === 'D' || s === '1D' || s === '5S';
    }

    function formatCoverageRow(m) {
        const rawGaps = Array.isArray(m.internalGaps) ? m.internalGaps.filter((g) => g && g.to > g.from) : [];
        const gaps = rawGaps.length || Number(m.gapCount || 0);
        const fromMs = Number(m.earliestMs || (m.spanStartSec ? m.spanStartSec * 1000 : 0));
        const toMs = Number(m.latestMs || (m.spanEndSec ? m.spanEndSec * 1000 : 0));
        const rawRes = String(m.res || '').toUpperCase();
        const tf = /^\d+$/.test(rawRes) ? `${rawRes}m` : rawRes;
        const gapList = rawGaps.map((g) => ({
            from: Number(g.from), to: Number(g.to),
            label: `${fmtDate(g.from * 1000)} → ${fmtDate(g.to * 1000)} (${fmtSpan(g.from * 1000, g.to * 1000)})`
        }));
        return {
            tf, rawRes, symbol: String(m.symbol || ''), broker: String(m.broker || '').toUpperCase(),
            redundant: !isCanonicalRes(rawRes), badTs: fromMs > 1e14 || toMs > 1e14,
            fromDate: fmtDate(fromMs), toDate: fmtDate(toMs), spanLabel: fmtSpan(fromMs, toMs),
            barCount: Number(m.barCount || 0), sizeLabel: fmtBytes(m.compressedBytes),
            gaps, gapList, isEnd: Boolean(m.isEndReached), ttlLabel: (m.ttlInfo && m.ttlInfo.label) || String(m.label || '')
        };
    }

    function renderCoverageTableHtml(rows, tickerLabel, expandedKey, activeAccountId = '') {
        if (!Array.isArray(rows) || !rows.length) {
            return tickerLabel ? `<div style="font-size:11px;color:var(--pm-mut);padding:6px 8px;border:1px dashed var(--pm-bd);border-radius:6px;">No local cached bars found for <strong>${esc(tickerLabel)}</strong> yet.</div>` : '';
        }
        const trs = rows.map((raw) => {
            const r = raw.fromDate ? raw : formatCoverageRow(raw);
            const sKey = `${r.broker}|${r.symbol}|${r.rawRes}`;
            const isExp = Boolean(expandedKey && expandedKey === sKey);
            const redBadge = r.redundant ? ` <span style="font-size:9px;padding:1px 4px;border-radius:4px;background:rgba(245,158,11,.16);color:#d97706;font-weight:700;" title="Built natively from 1m / 1D — safe to delete">derived</span>` : '';
            const st = r.badTs
                ? `<span style="color:#f23645;font-weight:700;">Corrupt TS</span>`
                : (r.gaps > 0
                    ? `<button type="button" class="pm-chip" data-pm-toggle-gaps="${esc(sKey)}" style="height:19px;padding:0 5px;font-size:9.5px;color:#d97706;border-color:rgba(245,158,11,.45);background:rgba(245,158,11,.10);" title="Show missing date spans">${r.gaps} gap${r.gaps > 1 ? 's' : ''} ${isExp ? '▾' : '▸'}</button>`
                    : (r.isEnd ? `<span style="color:#089981;font-weight:600;">Full</span>` : `<span style="color:var(--pm-mut);">OK</span>`));
            const ttlShort = String(r.ttlLabel || '').replace(/^Forever \(Paper:\s*([^)]+)\)$/i, 'By $1').slice(0, 22);
            const delBtn = r.symbol ? `<button type="button" class="pm-chip" data-pm-del-series="${esc(sKey)}" title="Delete cached ${esc(r.tf)} series" style="height:19px;padding:0 5px;font-size:9.5px;color:#f23645;border-color:rgba(242,54,69,.35);">✕</button>` : '';
            let gapRow = '';
            if (isExp && r.gapList && r.gapList.length) {
                const items = r.gapList.slice(0, 12).map((g) => `<span style="font-size:10px;padding:2px 6px;border-radius:4px;background:var(--pm-bg);border:1px solid var(--pm-bd);font-variant-numeric:tabular-nums;">${esc(g.label)}</span>`).join('');
                gapRow = `<tr style="border-top:1px dashed var(--pm-bd);background:rgba(245,158,11,.06);"><td colspan="6" style="padding:6px 8px;"><div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;"><strong style="font-size:10px;color:#d97706;">Missing:</strong>${items}${r.gapList.length > 12 ? `<span style="font-size:10px;color:var(--pm-mut);">+${r.gapList.length - 12} more</span>` : ''}</div><button type="button" class="pm-chip" data-pm-fill-gaps="${esc(sKey)}" style="height:22px;padding:0 8px;font-size:10.5px;color:#2962ff;border-color:rgba(41,98,255,.45);background:rgba(41,98,255,.08);">Fill Gaps</button></div></td></tr>`;
            }
            const brkShort = String(r.broker || '').replace(/^MT5@/i, '');
            return `<tr style="border-top:1px solid var(--pm-bd);"><td style="padding:5px 6px;white-space:nowrap;max-width:140px;overflow:hidden;text-overflow:ellipsis;" title="${esc(r.broker)}"><strong>${esc(r.tf)}</strong> <span style="color:var(--pm-mut);font-size:9.5px;">${esc(brkShort)}</span>${redBadge}</td><td style="padding:5px 6px;font-variant-numeric:tabular-nums;white-space:nowrap;font-size:10.2px;"><div>${esc(r.fromDate)} → ${esc(r.toDate)}</div><div style="color:var(--pm-mut);font-size:9.5px;">${esc(r.spanLabel)}</div></td><td style="padding:5px 6px;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;">${r.barCount.toLocaleString()}</td><td style="padding:5px 6px;text-align:right;color:var(--pm-mut);white-space:nowrap;">${esc(r.sizeLabel)}</td><td style="padding:5px 6px;text-align:right;white-space:nowrap;max-width:135px;overflow:hidden;text-overflow:ellipsis;" title="${esc(r.ttlLabel || '')}">${st}${ttlShort ? ` <span style="color:var(--pm-mut);font-size:9.5px;">· ${esc(ttlShort)}</span>` : ''}</td><td style="padding:5px 5px;text-align:right;">${delBtn}</td></tr>${gapRow}`;
        }).join('');
        const pinInfo = tickerLabel ? root.TVPaperCachePin?.isSeriesPinned?.({ symbol: tickerLabel }) : null;
        const isPinnedAny = Boolean(pinInfo?.pinned);
        const ownerIds = Array.isArray(pinInfo?.accountIds) ? pinInfo.accountIds : [];
        const isPinnedByThis = Boolean(activeAccountId && ownerIds.some((oid) => String(oid) === String(activeAccountId)));
        const pinLbl = !isPinnedAny ? '📌 Pin Forever' : (activeAccountId && !isPinnedByThis ? '📌 Pinned (Other)' : '📌 Pinned');
        const pinBtn = tickerLabel ? `<button type="button" class="pm-chip" data-pm-pin-ticker="${esc(tickerLabel)}" style="height:19px;padding:0 6px;font-size:9.5px;${isPinnedByThis ? 'color:#7c3aed;border-color:rgba(124,58,237,.45);background:rgba(124,58,237,.10);' : (isPinnedAny ? 'color:#64748b;' : '')}" title="${isPinnedByThis ? 'Pinned forever by this Paper account' : (isPinnedAny ? 'Pinned by another account — click to also pin to this account' : 'Keep this ticker\'s 1m & 1D cache forever on this Paper account')}">${pinLbl}</button>` : '';
        return `<div style="border:1px solid var(--pm-bd);border-radius:8px;overflow:hidden;background:var(--pm-card);"><div style="padding:5px 8px;font-size:10.5px;font-weight:700;color:var(--pm-mut);border-bottom:1px solid var(--pm-bd);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span>Cached Ranges · ${esc(tickerLabel || '')}</span><span style="display:flex;align-items:center;gap:6px;">${pinBtn}<span>Click gap to inspect</span></span></div><div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:10.5px;"><thead><tr style="color:var(--pm-mut);text-align:left;"><th style="padding:4px 6px;">TF / Feed</th><th style="padding:4px 6px;">Date Range</th><th style="padding:4px 6px;text-align:right;">Bars</th><th style="padding:4px 6px;text-align:right;">Size</th><th style="padding:4px 6px;text-align:right;">Health · Owner</th><th style="padding:4px 5px;"></th></tr></thead><tbody>${trs}</tbody></table></div></div>`;
    }

    async function fillSeriesGaps(broker, symbol, res) {
        const bc = root.TVBarCache;
        if (!bc || typeof bc.listAllCaches !== 'function') return { filled: 0, total: 0, remainingGaps: 0, errors: ['Cache unavailable'] };
        const findMeta = async () => {
            const list = await bc.listAllCaches().catch(() => []);
            return list.find((m) => m && String(m.broker || '').toUpperCase() === String(broker || '').toUpperCase() && String(m.symbol || '').toUpperCase() === String(symbol || '').toUpperCase() && String(m.res || '').toUpperCase() === String(res || '').toUpperCase()) || null;
        };
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        const mt5Acc = isMt5 && String(broker || '').includes('@') ? findMt5AccountForBroker(root.MT5API, broker) : null;
        if (isMt5 && String(broker || '').includes('@') && !mt5Acc) return { filled: 0, total: 0, remainingGaps: 0, errors: [`MT5 account for ${broker} is not connected`] };
        const meta = await findMeta();
        const gaps = (meta && Array.isArray(meta.internalGaps)) ? meta.internalGaps.filter((g) => g && g.to > g.from) : [];
        if (!gaps.length) return { filled: 0, total: 0, remainingGaps: 0, errors: [] };
        let filled = 0; const errors = [];
        for (const g of gaps.slice().reverse()) {
            try {
                if (isMt5) {
                    if (!root.MT5API?.fetchBars) throw new Error('MT5 API not connected');
                    const bars = await root.MT5API.fetchBars(symbol, res, g.from, g.to, 50000, mt5Acc ? mt5Acc.id : null, { noCacheFallback: true });
                    if (Array.isArray(bars)) filled++;
                } else {
                    if (!root.FyersAPI?.getDeepHistory) throw new Error('FYERS API not ready');
                    const r = await root.FyersAPI.getDeepHistory(symbol, res, g.from, g.to, { reason: 'gap_fill' });
                    if (!r?.hadError && !r?.fetchHadError) {
                        filled++;
                        // Always seal [g.from, g.to] on verified HTTP 200 (ok w/ boundary bar OR no_data)
                        if (typeof bc.saveBars === 'function') {
                            const sr = await bc.saveBars(broker, symbol, res, [], { fromSec: g.from, toSec: g.to, verifiedHttp200: true, isEnd: false });
                            if (sr && sr.confirmedDb === false) errors.push('IndexedDB write rejected');
                        }
                    } else errors.push(String(r.fetchErrorMsg || r.error || r.errorMsg || 'Gap fill error'));
                }
            } catch (err) { errors.push((err && err.message) || String(err)); }
        }
        const afterMeta = await findMeta();
        const remainingGaps = (afterMeta && Array.isArray(afterMeta.internalGaps)) ? afterMeta.internalGaps.filter((g) => g && g.to > g.from).length : 0;
        return { filled, total: gaps.length, remainingGaps, errors };
    }

    async function getTickerCoverageSummary(ticker) {
        const bc = root.TVBarCache;
        if (!bc || typeof bc.listAllCaches !== 'function') return [];
        const bare = normalizeBareTicker(ticker);
        const list = await bc.listAllCaches().catch(() => []);
        return list.filter((m) => m && normalizeBareTicker(m.symbol || m.key) === bare && m.barCount > 0)
            .map((m) => formatCoverageRow(m))
            .sort((a, b) => a.tf.localeCompare(b.tf));
    }

    const api = {
        TF_PRESETS, DEPTH_PRESETS, normalizeBareTicker, hasFyersIndusAuth, getChunkWindowSec, getEffectiveDays,
        buildChunks, inferBrokerForTicker, resolveSymbolForFetch, resolveMt5BridgeTarget, resolveMt5BridgeTargetForBroker, calcTurboStagePct, isHardStopError,
        formatCoverageRow, renderCoverageTableHtml, fillSeriesGaps, tryMt5TurboParquetJob, prefetchTickers, getTickerCoverageSummary
    };
    if (root) root.TVPaperHistoryPrefetch = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
