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
        { id: 'max', label: 'MAX', days: 3650 }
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
        if (/^\d*(D|W|M)$/.test(s)) return Math.min(req, 7300); // up to 20Y
        return Math.min(req, 1825);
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
                const chunks = buildChunks(nowSec - effDays * DAY_SEC, nowSec, chunkSec);
                const meta = findCachedMeta(broker, fetchSym, res, cacheList);
                jobs.push({ ticker: normalizeBareTicker(t), fetchSym, broker, res, chunks, meta });
            }
        }

        const totalChunks = jobs.reduce((acc, j) => acc + j.chunks.length, 0);
        const stats = { doneChunks: 0, totalChunks, skippedCached: 0, fetchedBars: 0, errors: [], stoppedEarly: 0, aborted: false };

        for (const job of jobs) {
            let emptyStreak = 0;
            const ranges = (job.meta && Array.isArray(job.meta.ranges)) ? job.meta.ranges : [];
            const isMt5 = job.broker.startsWith('MT5');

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
                try {
                    if (isMt5) {
                        if (!root.MT5API?.fetchBars) throw new Error('MT5 API not connected');
                        const bars = await root.MT5API.fetchBars(job.fetchSym, job.res, chunk.from, chunk.to, 50000, null, { noCacheFallback: false });
                        const n = Array.isArray(bars) ? bars.length : 0;
                        stats.fetchedBars += n;
                        if (n === 0) emptyStreak++; else emptyStreak = 0;
                    } else {
                        if (!root.FyersAPI?.getDeepHistory) throw new Error('FYERS API not ready');
                        const r = await root.FyersAPI.getDeepHistory(job.fetchSym, job.res, chunk.from, chunk.to, 'paper_prefetch');
                        const n = Array.isArray(r?.data) ? r.data.length : 0;
                        stats.fetchedBars += n;
                        if (r?.hadError) {
                            const msg = String(r.error || r.message || 'Fetch error');
                            stats.errors.push(`${job.ticker} ${job.res}: ${msg}`);
                            if (isHardStopError(msg)) { stats.stoppedEarly++; stats.doneChunks += (job.chunks.length - i); break; }
                            emptyStreak++;
                        } else if (n === 0) emptyStreak++;
                        else emptyStreak = 0;
                    }
                } catch (err) {
                    const msg = (err && err.message) || String(err);
                    stats.errors.push(`${job.ticker} ${job.res}: ${msg}`);
                    if (isHardStopError(msg)) { stats.stoppedEarly++; stats.doneChunks += (job.chunks.length - i); break; }
                    emptyStreak++;
                }

                stats.doneChunks++;
                if (emptyStreak >= 2) {
                    stats.stoppedEarly++;
                    stats.doneChunks += (job.chunks.length - i - 1);
                    break;
                }
                if (i < job.chunks.length - 1) await sleep(220);
            }
        }
        onProgress({ ...stats, current: stats.aborted ? 'Stopped' : 'Complete' });
        return stats;
    }

    async function getTickerCoverageSummary(ticker) {
        const bc = root.TVBarCache;
        if (!bc || typeof bc.listAllCaches !== 'function') return [];
        const bare = normalizeBareTicker(ticker);
        const list = await bc.listAllCaches().catch(() => []);
        return list.filter((m) => m && normalizeBareTicker(m.symbol || m.key) === bare && m.barCount > 0)
            .map((m) => ({ broker: m.broker, res: m.res, barCount: m.barCount, earliestMs: m.earliestMs, latestMs: m.latestMs, label: m.ttlInfo?.label || '' }));
    }

    const api = {
        TF_PRESETS, DEPTH_PRESETS, normalizeBareTicker, hasFyersIndusAuth, getChunkWindowSec, getEffectiveDays,
        buildChunks, inferBrokerForTicker, resolveSymbolForFetch, isHardStopError,
        prefetchTickers, getTickerCoverageSummary
    };
    if (root) root.TVPaperHistoryPrefetch = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
