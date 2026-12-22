/**
 * Chunk-by-Chunk TradingView Chart Recorder (`window.TVChunkRecorder`)
 * --------------------------------------------------------------------
 * Safely records native TradingView chart-plotted `signals()` across huge
 * historical datasets WITHOUT crashing the browser by loading 100k+ candles:
 *   1. Slices cached history into **10,000-bar chunks** (oldest → newest).
 *   2. Prepends `warmupBars` extra prior candles (auto-detected from script
 *      `inputs`, e.g. EMA 200 → 250 warmup) so indicator state matches full load.
 *   3. Resets TV via the exact proven `TVBarReplayBridge` sequence
 *      (`tvWidget.resetCache()` + `chart.resetData()`) while serving ONLY the
 *      active `[warmupStart..chunkEnd]` slice through `datafeed.js`.
 *   4. Discards signals emitted during the warmup prefix, deduplicates, and
 *      **append-only merges** into an immutable IndexedDB record
 *      (`tv_strategy_tv_records_v1`) scoped to `(accountId, strategy, symbol, res, server)`.
 *   5. Already-sealed TV chunks are NEVER deleted or overwritten; future runs
 *      only record newly arrived candles (+ warmup prefix).
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_strategy_tv_records_v1';
    const STORE = 'records';
    const DEFAULT_CHUNK_BARS = 10000;
    const DEFAULT_WARMUP_BARS = 250;

    let _dbPromise = null;
    let _activeJob = null; // { strategyName, symbol, res, bars, chunkStartIdx, chunkEndIdx, warmupStartIdx, collected, lastSigAt, cancelled, progress }
    const _cache = new Map(); // recordKey -> record object

    function normSym(s) { return String(s || '').split(':').pop().trim().toUpperCase(); }
    function normRes(r) {
        const s = String(r || '').trim().toUpperCase();
        if (['1D', 'D1', 'DAY', 'DAILY'].includes(s)) return 'D';
        if (['1W', 'W1', 'WEEK', 'WEEKLY'].includes(s)) return 'W';
        if (['1MO', '1MN', 'MN1', 'MN', 'MONTH', 'MONTHLY'].includes(s)) return 'M';
        return s || 'D';
    }
    function recordKey(accountId, strategyName, symbol, res, server) {
        return [
            String(accountId || 'paper_temp').trim().toLowerCase(),
            String(strategyName || '').trim().toLowerCase(),
            normSym(symbol),
            normRes(res),
            String(server || 'default').trim().toLowerCase(),
        ].join('::');
    }

    function openDb() {
        if (_dbPromise) return _dbPromise;
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        _dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        return _dbPromise;
    }

    async function dbGet(key) {
        if (_cache.has(key)) return _cache.get(key);
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
                req.onsuccess = () => { const v = req.result || null; if (v) _cache.set(key, v); resolve(v); };
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
    }

    async function dbPut(rec) {
        if (!rec || !rec.key) return;
        _cache.set(rec.key, rec);
        const db = await openDb();
        if (!db) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put(rec);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    /**
     * Pure planner: splits `totalBars` into `[warmupStartIdx, chunkStartIdx, chunkEndIdx]`
     * slices (oldest → newest). Skips bars `<= resumeAfterMs` when resuming incrementally.
     */
    function buildChunkPlan(bars, opts = {}) {
        const list = Array.isArray(bars) ? bars : [];
        if (!list.length) return [];
        const chunkBars = Math.max(500, Math.min(30000, Math.floor(Number(opts.chunkBars || DEFAULT_CHUNK_BARS))));
        const warmupBars = Math.max(0, Math.min(2000, Math.floor(Number(opts.warmupBars ?? DEFAULT_WARMUP_BARS))));
        const resumeAfterMs = Number(opts.resumeAfterMs || 0);
        let firstNewIdx = 0;
        if (resumeAfterMs > 0) {
            firstNewIdx = list.findIndex((b) => Number(b?.time || 0) > resumeAfterMs);
            if (firstNewIdx === -1) return []; // already sealed through latest cached bar!
        }
        const plan = [];
        for (let start = firstNewIdx; start < list.length; start += chunkBars) {
            const end = Math.min(list.length - 1, start + chunkBars - 1);
            const warmStart = Math.max(0, start - warmupBars);
            plan.push({
                index: plan.length,
                warmupStartIdx: warmStart,
                chunkStartIdx: start,
                chunkEndIdx: end,
                warmupCount: start - warmStart,
                barCount: end - start + 1,
                chunkStartMs: Number(list[start].time),
                chunkEndMs: Number(list[end].time),
                sliceStartMs: Number(list[warmStart].time),
            });
        }
        return plan;
    }

    /**
     * Pure estimator: reads script `metainfo.inputs` numeric values to pick safe warmup bars.
     * e.g., EMA(200) → 250 warmup bars; EMA(10) → 60 warmup bars (min 50, max 1000).
     */
    function estimateWarmupBars(scriptSrc, overrideInputs = null) {
        if (root.TVWarmupEstimator?.estimateStrategyWarmup) {
            return Math.min(1000, Math.max(50, root.TVWarmupEstimator.estimateStrategyWarmup(scriptSrc, overrideInputs).recommendedBars));
        }
        let maxPeriod = 0;
        try {
            const src = String(scriptSrc || '');
            let defs = root.TVHeadlessPine?.parseScriptInputsMeta?.(src) || null;
            if (!Array.isArray(defs)) {
                const m = /\binputs\s*:\s*\[/.exec(src);
                if (m) {
                    let depth = 0, q = '', esc = false, end = -1;
                    const st = m.index + m[0].length - 1;
                    for (let i = st; i < src.length; i++) {
                        const c = src[i];
                        if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = ''; continue; }
                        if (c === '"' || c === "'" || c === '`') q = c;
                        else if (c === '[') depth++;
                        else if (c === ']' && --depth === 0) { end = i; break; }
                    }
                    if (end > st) defs = Function(`"use strict"; return (${src.slice(st, end + 1)});`)();
                }
            }
            if (Array.isArray(defs)) {
                defs.forEach((d, i) => {
                    if (!d || d.type === 'bool' || d.type === 'text' || Array.isArray(d.options)) return;
                    const raw = (overrideInputs && overrideInputs[d.id] !== undefined)
                        ? overrideInputs[d.id]
                        : ((overrideInputs && overrideInputs[i] !== undefined) ? overrideInputs[i] : d.defval);
                    const n = Number(raw);
                    if (Number.isFinite(n) && n >= 2 && n <= 1000 && n > maxPeriod) maxPeriod = Math.ceil(n);
                });
            }
        } catch (_) {}
        if (maxPeriod <= 0) return DEFAULT_WARMUP_BARS;
        return Math.min(1000, Math.max(50, maxPeriod + 50));
    }

    /**
     * Pure append-only merge: keeps ONLY signals inside `[chunkStartMs, chunkEndMs]`
     * (discarding warmup-prefix emissions) and never overwrites previously recorded signals.
     */
    function mergeChunkSignals(existingSignals, chunkSignals, chunkStartMs, chunkEndMs) {
        const dedupKey = (s) => `${Math.floor(Number(s?.time || 0))}|${String(s?.action || '').toUpperCase()}|${s?.tag || ''}`;
        const out = [];
        const seen = new Set();
        for (const s of (Array.isArray(existingSignals) ? existingSignals : [])) {
            if (!s || !(Number(s.time) > 0)) continue;
            const k = dedupKey(s);
            if (!seen.has(k)) { seen.add(k); out.push(s); }
        }
        let added = 0, droppedWarmup = 0;
        for (const s of (Array.isArray(chunkSignals) ? chunkSignals : [])) {
            if (!s || !(Number(s.time) > 0)) continue;
            const t = Number(s.time);
            if (t < chunkStartMs || t > chunkEndMs) { droppedWarmup++; continue; }
            const k = dedupKey(s);
            if (!seen.has(k)) { seen.add(k); out.push(s); added++; }
        }
        out.sort((a, b) => Number(a.time) - Number(b.time));
        return { signals: out, added, droppedWarmup };
    }

    function isActiveFor(symbolInfo) {
        if (!_activeJob || !_activeJob.sliceBars) return false;
        const s = normSym(symbolInfo?.ticker || symbolInfo?.name || symbolInfo?.symbol || '');
        return !s || s === _activeJob.normSymbol;
    }

    function serveGetBars(symbolInfo, resolution, periodParams, onHistoryCallback) {
        const bars = _activeJob?.sliceBars || [];
        const fromMs = Number(periodParams?.from || 0) * 1000;
        const toMs = Number(periodParams?.to || 0) * 1000;
        let out = bars;
        if (toMs > 0 && fromMs > 0 && !periodParams?.firstDataRequest) {
            out = bars.filter((b) => b.time >= fromMs && b.time <= toMs);
        }
        setTimeout(() => {
            try { onHistoryCallback(out, { noData: out.length === 0 }); } catch (_) {}
        }, 0);
    }

    function onChartSignal(strategyName, sig) {
        if (!_activeJob || !sig) return;
        if (String(strategyName || '').trim().toLowerCase() !== _activeJob.normStrategy) return;
        _activeJob.collected.push(sig);
        _activeJob.lastSigAt = Date.now();
    }

    function resetTvChartSafe(chart) {
        try {
            if (root.tvWidget && typeof root.tvWidget.resetCache === 'function') root.tvWidget.resetCache();
            else if (typeof root._tvResetCache === 'function' && root._tvResetCacheUid) root._tvResetCache();
            if (chart && typeof chart.resetData === 'function') chart.resetData();
        } catch (_) {}
    }

    async function waitForGetBarsIdle(maxMs = 4000) {
        const t0 = Date.now();
        while (Number(root._tvGetBarsInFlight || 0) > 0 && Date.now() - t0 < maxMs) {
            await new Promise((r) => setTimeout(r, 80));
        }
    }

    async function waitForChunkSettle(job, quietMs = 950, maxMs = 15000) {
        const start = Date.now();
        job.lastSigAt = start;
        await waitForGetBarsIdle(4000);
        while (!job.cancelled && Date.now() - start < maxMs) {
            await new Promise((r) => setTimeout(r, 150));
            const idle = Date.now() - job.lastSigAt;
            if (idle >= quietMs && Number(root._tvGetBarsInFlight || 0) === 0 && Date.now() - start >= 1200) break;
        }
    }

    async function getRecord(accountId, strategyName, symbol, res, server) {
        return dbGet(recordKey(accountId, strategyName, symbol, res, server));
    }

    function getRecordSync(accountId, strategyName, symbol, res, server) {
        return _cache.get(recordKey(accountId, strategyName, symbol, res, server)) || null;
    }

    function cancel() {
        if (_activeJob) _activeJob.cancelled = true;
    }

    async function runRecording(opts = {}) {
        if (_activeJob) return { ok: false, error: 'Recording already in progress' };
        const strategyName = String(opts.strategyName || '').trim();
        const accountId = String(opts.accountId || '').trim();
        const symbol = String(opts.symbol || '').trim();
        const res = normRes(opts.res || 'D');
        const server = String(opts.server || 'default').trim();
        const runner = root.TVIndicatorStrategyRunner;
        const hp = root.TVHeadlessPine;
        const chart = root.tvWidget?.activeChart?.();
        if (!strategyName || !symbol || !runner?.loadCachedBarsForBacktest || !chart) {
            return { ok: false, error: 'Chart, symbol, or cached bars unavailable' };
        }
        const loaded = await runner.loadCachedBarsForBacktest(symbol, res, { lookbackDays: 'all' });
        const bars = Array.isArray(loaded?.bars) ? loaded.bars : [];
        if (!bars.length) return { ok: false, error: 'No cached bars found for this symbol/timeframe' };

        const src = hp?.findLocalScriptSource?.(strategyName) || '';
        const warmupBars = Number(opts.warmupBars) >= 0 && opts.warmupBars !== undefined
            ? Number(opts.warmupBars) : estimateWarmupBars(src, opts.inputs);
        const chunkBars = Number(opts.chunkBars || DEFAULT_CHUNK_BARS);
        const key = recordKey(accountId, strategyName, symbol, res, server);
        const existing = (await dbGet(key)) || {
            key, accountId, strategyName, symbol, normSymbol: normSym(symbol), res, server,
            signals: [], recordedRanges: [], sealedEndMs: 0, warmupBars, chunkBars, updatedAt: 0,
        };
        const plan = buildChunkPlan(bars, { chunkBars, warmupBars, resumeAfterMs: opts.forceFull ? 0 : existing.sealedEndMs });
        if (!plan.length) {
            return { ok: true, alreadySealed: true, record: existing, chunksRun: 0 };
        }

        // Ensure strategy study is plotted so TV emits real signals()
        try {
            const list = chart.getAllStudies?.() || [];
            const hasStudy = list.some((st) => st && String(st.name || '').trim().toLowerCase() === strategyName.toLowerCase());
            if (!hasStudy && typeof chart.createStudy === 'function') await chart.createStudy(strategyName, false, false);
        } catch (_) {}

        const job = {
            strategyName, normStrategy: strategyName.toLowerCase(), normSymbol: normSym(symbol),
            sliceBars: null, collected: [], lastSigAt: 0, cancelled: false, progress: null,
        };
        _activeJob = job;
        let chunksRun = 0;
        let totalAdded = 0;
        try {
            for (const ch of plan) {
                if (job.cancelled) break;
                job.collected = [];
                job.sliceBars = bars.slice(ch.warmupStartIdx, ch.chunkEndIdx + 1);
                job.progress = { idx: ch.index + 1, total: plan.length, chunkStartMs: ch.chunkStartMs, chunkEndMs: ch.chunkEndMs, bars: ch.barCount, warmup: ch.warmupCount };
                opts.onProgress?.(job.progress);
                await waitForGetBarsIdle(4000);
                resetTvChartSafe(chart);
                await waitForChunkSettle(job, opts.quietMs || 950, opts.maxWaitMs || 15000);
                if (job.cancelled) break;

                const merged = mergeChunkSignals(existing.signals, job.collected, ch.chunkStartMs, ch.chunkEndMs);
                existing.signals = merged.signals;
                existing.recordedRanges.push({ startMs: ch.chunkStartMs, endMs: ch.chunkEndMs, bars: ch.barCount, warmupBars: ch.warmupCount, added: merged.added, droppedWarmup: merged.droppedWarmup, recordedAt: Date.now() });
                existing.sealedEndMs = Math.max(Number(existing.sealedEndMs || 0), ch.chunkEndMs);
                existing.warmupBars = warmupBars;
                existing.chunkBars = chunkBars;
                existing.updatedAt = Date.now();
                await dbPut(existing);
                chunksRun++;
                totalAdded += merged.added;
                await new Promise((r) => setTimeout(r, 80));
            }
            return { ok: !job.cancelled, cancelled: job.cancelled, chunksRun, totalAdded, record: existing };
        } finally {
            _activeJob = null;
            resetTvChartSafe(chart);
            opts.onDone?.(existing);
        }
    }

    const api = {
        DEFAULT_CHUNK_BARS,
        DEFAULT_WARMUP_BARS,
        recordKey,
        estimateWarmupBars,
        buildChunkPlan,
        mergeChunkSignals,
        isRecording: () => Boolean(_activeJob),
        isActiveFor,
        getProgress: () => _activeJob?.progress || null,
        serveGetBars,
        onChartSignal,
        getRecord,
        getRecordSync,
        runRecording,
        cancel,
    };
    if (root) root.TVChunkRecorder = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
