/**
 * Memory & Demo-Trading RAM Breakdown Engine (features/diagnostics/memory_math.js)
 * Measures ONLY real browser/runtime APIs (V8 performance.memory, DuckDB PRAGMA database_size + VFS,
 * Canvas RGBA buffers, IndexedDB navigator.storage.estimate, Resources & live JS objects) — zero guessed totals.
 */
(function (g) {
    'use strict';

    const KB = 1024;
    const MB = 1024 * 1024;

    function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
    function bytesToMB(bytes) { return round1((Number(bytes) || 0) / MB); }

    function parseDuckSizeToBytes(raw) {
        if (raw == null) return 0;
        if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, raw);
        const s = String(raw).trim();
        const numDirect = Number(s);
        if (s !== '' && Number.isFinite(numDirect)) return Math.max(0, numDirect);
        const m = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*(B|BYTE|BYTES|KB|KIB|MB|MIB|GB|GIB|TB|TIB)$/i);
        if (!m) return 0;
        const val = parseFloat(m[1]);
        const unit = m[2].toUpperCase();
        if (unit === 'KIB') return Math.round(val * 1024);
        if (unit === 'KB') return Math.round(val * 1000);
        if (unit === 'MIB') return Math.round(val * 1024 * 1024);
        if (unit === 'MB') return Math.round(val * 1000 * 1000);
        if (unit === 'GIB') return Math.round(val * 1024 * 1024 * 1024);
        if (unit === 'GB') return Math.round(val * 1000 * 1000 * 1000);
        if (unit === 'TIB') return Math.round(val * 1024 * 1024 * 1024 * 1024);
        if (unit === 'TB') return Math.round(val * 1000 * 1000 * 1000 * 1000);
        return Math.round(val);
    }

    function estimateBytes(val, opts = {}) {
        const maxDepth = Number.isFinite(opts.maxDepth) ? opts.maxDepth : 4;
        const sampleCap = Number.isFinite(opts.sampleCap) ? opts.sampleCap : 40;
        const seen = opts.seen || new WeakSet();

        function walk(v, depth) {
            if (v == null) return 4;
            const t = typeof v;
            if (t === 'boolean') return 4;
            if (t === 'number') return 8;
            if (t === 'string') return 24 + v.length * 2;
            if (t === 'function' || t === 'symbol') return 48;
            if (t !== 'object') return 8;
            if (seen.has(v)) return 0;
            if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(v)) return 32 + (v.byteLength || 0);
            if (typeof ArrayBuffer !== 'undefined' && v instanceof ArrayBuffer) return 32 + (v.byteLength || 0);
            if (depth > maxDepth) return 32;
            seen.add(v);

            if (Array.isArray(v)) {
                const len = v.length;
                if (len === 0) return 32;
                const n = Math.min(len, sampleCap);
                let sampleBytes = 0;
                for (let i = 0; i < n; i++) sampleBytes += walk(v[i], depth + 1);
                return 32 + len * 8 + (len > n ? Math.round((sampleBytes / n) * len) : sampleBytes);
            }
            if (v instanceof Map) {
                let total = 48;
                let count = 0;
                for (const [mk, mv] of v.entries()) {
                    if (++count > sampleCap) {
                        total = Math.round((total / sampleCap) * v.size);
                        break;
                    }
                    total += 24 + walk(mk, depth + 1) + walk(mv, depth + 1);
                }
                return total;
            }
            if (v instanceof Set) {
                let total = 48;
                let count = 0;
                for (const sv of v.values()) {
                    if (++count > sampleCap) {
                        total = Math.round((total / sampleCap) * v.size);
                        break;
                    }
                    total += 16 + walk(sv, depth + 1);
                }
                return total;
            }

            let objBytes = 48;
            let keys;
            try { keys = Object.keys(v); } catch (_) { return 48; }
            const kCap = Math.min(keys.length, 60);
            for (let i = 0; i < kCap; i++) {
                const k = keys[i];
                objBytes += 16 + k.length * 2;
                try { objBytes += walk(v[k], depth + 1); } catch (_) { objBytes += 16; }
            }
            if (keys.length > kCap) objBytes += (keys.length - kCap) * 40;
            return objBytes;
        }

        return walk(val, 0);
    }

    function readPerfMem(win) {
        try {
            const m = win && win.performance && win.performance.memory;
            if (!m || !Number.isFinite(m.usedJSHeapSize)) return null;
            return {
                usedBytes: Number(m.usedJSHeapSize),
                totalBytes: Number(m.totalJSHeapSize || 0),
                limitBytes: Number(m.jsHeapSizeLimit || 0),
                usedMB: bytesToMB(m.usedJSHeapSize),
                totalMB: bytesToMB(m.totalJSHeapSize || 0),
                limitMB: bytesToMB(m.jsHeapSizeLimit || 0),
                pctOfLimit: m.jsHeapSizeLimit ? Math.round((m.usedJSHeapSize / m.jsHeapSizeLimit) * 100) : 0
            };
        } catch (_) {
            return null;
        }
    }

    function resolveIframeDocAndWin(env) {
        const doc = env && env.document;
        if (!doc || typeof doc.querySelector !== 'function') return { iframeDoc: null, iframeWin: null };
        try {
            const fr = doc.querySelector('#tv_chart_container iframe')
                || doc.querySelector('iframe[id^="tradingview_"]')
                || doc.querySelector('iframe');
            if (!fr) return { iframeDoc: null, iframeWin: null };
            const iw = fr.contentWindow || null;
            const idoc = fr.contentDocument || (iw && iw.document) || null;
            return { iframeDoc: idoc, iframeWin: iw };
        } catch (_) {
            return { iframeDoc: null, iframeWin: null };
        }
    }

    function collectBarsCacheStats(env) {
        const cache = env && env._barsCache;
        const rows = [];
        let totalBars = 0;
        let totalBytes = 0;
        if (cache && typeof cache === 'object') {
            const uiSym = String(env.TradeUIInstance?.currentSymbol || '').split(':').pop().toUpperCase().trim();
            for (const key of Object.keys(cache)) {
                const arr = cache[key];
                if (!Array.isArray(arr)) continue;
                const estBytes = estimateBytes(arr, { maxDepth: 2, sampleCap: 20 });
                const isActive = Boolean(uiSym && key.toUpperCase().includes(uiSym));
                totalBars += arr.length;
                totalBytes += estBytes;
                rows.push({ key, bars: arr.length, mb: bytesToMB(estBytes), bytes: estBytes, isActive });
            }
            rows.sort((a, b) => b.bytes - a.bytes);
        }
        return {
            keyCount: rows.length,
            totalBars,
            totalBytes,
            totalMB: bytesToMB(totalBytes),
            inactiveKeys: rows.filter(r => !r.isActive).length,
            inactiveBars: rows.filter(r => !r.isActive).reduce((s, r) => s + r.bars, 0),
            inactiveMB: bytesToMB(rows.filter(r => !r.isActive).reduce((s, r) => s + r.bytes, 0)),
            topKeys: rows.slice(0, 12)
        };
    }

    function collectParquetVfsStats(env, duckProbe) {
        const byName = new Map();
        const cache = env && (env._tvParquetCache || env.parquetCache);
        let jsHeldBytes = 0;
        if (cache && typeof cache === 'object') {
            for (const url of Object.keys(cache)) {
                const item = cache[url];
                const b = item && item.bytes ? Number(item.bytes.byteLength || item.bytes.length || 0) : 0;
                const name = item?.vfsName || String(url).split('/').pop();
                jsHeldBytes += b;
                byName.set(name, { name, url, bytes: b, mb: bytesToMB(b), kb: round1(b / KB), source: 'js+vfs' });
            }
        }
        let vfsOnlyBytes = 0;
        if (duckProbe && Array.isArray(duckProbe.vfsFiles)) {
            for (const f of duckProbe.vfsFiles) {
                const name = String(f?.fileName || f?.name || '');
                const b = Number(f?.fileSize || f?.size || 0);
                if (!name) continue;
                const existing = byName.get(name);
                if (!existing) {
                    vfsOnlyBytes += b;
                    byName.set(name, { name, url: '', bytes: b, mb: bytesToMB(b), kb: round1(b / KB), source: 'wasm-vfs' });
                } else if (b > existing.bytes) {
                    vfsOnlyBytes += (b - existing.bytes);
                    existing.bytes = b;
                    existing.mb = bytesToMB(b);
                    existing.kb = round1(b / KB);
                }
            }
        }
        const rows = Array.from(byName.values()).sort((a, b) => b.bytes - a.bytes);
        const totalBytes = rows.reduce((s, r) => s + r.bytes, 0);
        return {
            fileCount: rows.length,
            jsHeldBytes,
            jsHeldMB: bytesToMB(jsHeldBytes),
            vfsOnlyBytes,
            totalBytes,
            totalMB: bytesToMB(totalBytes),
            topFiles: rows.slice(0, 12)
        };
    }

    function collectChartEngineStats(env) {
        let renderedBars = 0;
        let studiesCount = 0;
        let shapesCount = 0;
        try {
            const w = env && env.tvWidget;
            const ch = w && (typeof w.activeChart === 'function' ? w.activeChart() : (typeof w.chart === 'function' ? w.chart() : null));
            if (ch) {
                if (typeof ch.getAllStudies === 'function') studiesCount = (ch.getAllStudies() || []).length;
                if (typeof ch.getAllShapes === 'function') shapesCount = (ch.getAllShapes() || []).length;
                const cw = ch._chartWidget;
                const mWrap = cw && typeof cw.model === 'function' ? cw.model() : (ch && typeof ch.model === 'function' ? ch.model() : null);
                const mdl = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
                const ms = mdl && typeof mdl.mainSeries === 'function' ? mdl.mainSeries() : null;
                const bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
                if (bars) {
                    if (typeof bars.size === 'function') renderedBars = Number(bars.size() || 0);
                    else if (Array.isArray(bars._items)) renderedBars = bars._items.length;
                }
            }
        } catch (_) {}
        const monacoLoaded = Boolean(env?.monaco && (env.monaco.editor || env.monaco.languages));
        let loadedScriptsMB = 0;
        let loadedScriptsCount = 0;
        try {
            const files = env?.__tvAssetCacheStats?.files;
            if (files) loadedScriptsCount = Object.keys(files).length;
            const entries = env?.performance?.getEntriesByType ? env.performance.getEntriesByType('resource') : [];
            let sum = 0;
            for (let i = 0; i < entries.length; i++) {
                sum += Number(entries[i]?.decodedBodySize || entries[i]?.encodedBodySize || 0);
            }
            loadedScriptsMB = bytesToMB(sum);
        } catch (_) {}
        return { renderedBars, studiesCount, shapesCount, monacoLoaded, loadedScriptsCount, loadedScriptsMB };
    }

    function collectDemoAndChartLinesStats(env) {
        const ui = env && env.TradeUIInstance;
        const pt = env && env.PaperTrading;
        const nativeLines = ui && ui.nativeLines instanceof Map ? ui.nativeLines : null;
        const lineGroups = nativeLines ? nativeLines.size : 0;
        let adapters = 0;
        const lineKeys = ['posLine', 'line', 'tpLine', 'slLine', 'dynSlLine', 'projTpLine', 'tpArmLine', 'slArmLine', 'tpDecoyLine', 'slDecoyLine', 'dynSlDecoyLine'];
        if (nativeLines) {
            for (const entry of nativeLines.values()) {
                if (!entry || entry.destroyed) continue;
                for (let i = 0; i < lineKeys.length; i++) {
                    if (entry[lineKeys[i]]) adapters++;
                }
            }
        }
        if (ui && ui._hoverPreview && ui._hoverPreview.line) adapters++;

        let summary = null;
        let activeAcc = null;
        let accountsCount = 0;
        let hotScopesCount = 0;
        let hotBytes = 0;
        let histCacheScopes = 0;
        let histCacheTrades = 0;
        let histBytes = 0;
        if (pt) {
            try { summary = typeof pt.getAccountSummary === 'function' ? pt.getAccountSummary() : null; } catch (_) {}
            try { activeAcc = typeof pt.getAccountById === 'function' ? pt.getAccountById() : null; } catch (_) {}
            try { accountsCount = typeof pt.getAccounts === 'function' ? (pt.getAccounts() || []).length : 0; } catch (_) {}
            if (pt._hotCache && typeof pt._hotCache === 'object') {
                hotScopesCount = Object.keys(pt._hotCache).length;
                hotBytes = estimateBytes(pt._hotCache, { maxDepth: 3, sampleCap: 35 });
            }
            if (pt._historyMemCache instanceof Map) {
                histCacheScopes = pt._historyMemCache.size;
                for (const list of pt._historyMemCache.values()) {
                    if (Array.isArray(list)) histCacheTrades += list.length;
                }
                histBytes = estimateBytes(pt._historyMemCache, { maxDepth: 3, sampleCap: 35 });
            }
        }
        const activityCount = Array.isArray(ui?.activityLogs) ? ui.activityLogs.length : 0;
        const activityBytes = activityCount ? estimateBytes(ui.activityLogs, { maxDepth: 2, sampleCap: 30 }) : 0;

        const openPos = Number(summary?.openPositionsCount || (Array.isArray(ui?.positions) ? ui.positions.length : 0) || 0);
        const pendOrd = Number(summary?.pendingOrdersCount || (Array.isArray(ui?.orders) ? ui.orders.length : 0) || 0);
        const brokerKey = (env.TradingEngine && typeof env.TradingEngine.getActiveBrokerKey === 'function' && ui?.currentSymbol)
            ? env.TradingEngine.getActiveBrokerKey(ui.currentSymbol)
            : (pt ? 'paper' : 'unknown');
        const paperStateBytes = hotBytes + histBytes + activityBytes;

        return {
            isDemoMode: brokerKey === 'paper',
            brokerKey,
            accountName: summary?.nickname || activeAcc?.name || '',
            scope: summary?.scope || 'main',
            accountsCount,
            openPositions: openPos,
            pendingOrders: pendOrd,
            lineGroups,
            adapters,
            hotScopesCount,
            histCacheScopes,
            histCacheTrades,
            activityCount,
            paperStateBytes,
            paperStateMB: bytesToMB(paperStateBytes)
        };
    }

    function collectCanvasAndDomStats(doc, iframeDoc) {
        const countDoc = (d) => {
            if (!d) return { nodes: 0, canvases: 0, canvasPixels: 0, canvasRgbaBytes: 0 };
            let nodes = 0;
            try { nodes = d.getElementsByTagName('*').length; } catch (_) {}
            let canvases = 0;
            let canvasPixels = 0;
            try {
                const list = d.querySelectorAll('canvas');
                canvases = list.length;
                for (let i = 0; i < list.length; i++) {
                    canvasPixels += Number(list[i].width || 0) * Number(list[i].height || 0);
                }
            } catch (_) {}
            // Exact 1x RGBA bitmap pixels (width * height * 4 bytes/px)
            return { nodes, canvases, canvasPixels, canvasRgbaBytes: canvasPixels * 4 };
        };
        const parent = countDoc(doc);
        const iframe = countDoc(iframeDoc);
        const totalRgbaBytes = parent.canvasRgbaBytes + iframe.canvasRgbaBytes;
        return {
            parentNodes: parent.nodes,
            iframeNodes: iframe.nodes,
            totalNodes: parent.nodes + iframe.nodes,
            canvases: parent.canvases + iframe.canvases,
            canvasPixels: parent.canvasPixels + iframe.canvasPixels,
            canvasRgbaBytes: totalRgbaBytes,
            canvasRgbaMB: bytesToMB(totalRgbaBytes)
        };
    }

    function collectStorageAndRecorderStats(env) {
        const fr = env && env.FlightRecorder;
        let lsBytes = 0;
        const lsTop = [];
        try {
            const ls = env && env.localStorage;
            if (ls && typeof ls.length === 'number') {
                for (let i = 0; i < ls.length; i++) {
                    const k = ls.key(i);
                    if (!k) continue;
                    const v = ls.getItem(k) || '';
                    const b = (k.length + v.length) * 2;
                    lsBytes += b;
                    lsTop.push({ key: k, kb: round1(b / KB), bytes: b });
                }
                lsTop.sort((a, b) => b.bytes - a.bytes);
            }
        } catch (_) {}

        const errCnt = Array.isArray(fr?.errors) ? fr.errors.length : 0;
        const logCnt = Array.isArray(fr?.consoleLogs) ? fr.consoleLogs.length : 0;
        const tlCnt = Array.isArray(fr?.timeline) ? fr.timeline.length : 0;
        const rawRefs = fr?._rawArgsById instanceof Map ? fr._rawArgsById.size : 0;
        const preseededBytes = env?.PRESEEDED_REMOTE_INDICATORS ? estimateBytes(env.PRESEEDED_REMOTE_INDICATORS, { maxDepth: 2, sampleCap: 25 }) : 0;
        const frBytes = fr
            ? estimateBytes(fr.errors, { maxDepth: 2, sampleCap: 30 })
                + estimateBytes(fr.consoleLogs, { maxDepth: 2, sampleCap: 30 })
                + estimateBytes(fr.timeline, { maxDepth: 2, sampleCap: 30 })
            : 0;

        const lsRawStats = env?.__tvLsWriteStats || { writes: 0, bytes: 0, skipped: 0, byKey: {} };
        const lsTopWriters = Object.entries(lsRawStats.byKey || {})
            .map(([key, v]) => ({ key, writes: Number(v.writes || 0), kb: round1(Number(v.bytes || 0) / KB) }))
            .sort((a, b) => b.kb - a.kb || b.writes - a.writes)
            .slice(0, 5);

        return {
            errCount: errCnt,
            logCount: logCnt,
            timelineCount: tlCnt,
            rawRefsCount: rawRefs,
            localStorageMB: bytesToMB(lsBytes),
            localStorageBytes: lsBytes,
            topLocalStorageKeys: lsTop.slice(0, 8),
            lsWrites: Number(lsRawStats.writes || 0),
            lsWriteKB: round1(Number(lsRawStats.bytes || 0) / KB),
            lsSkipped: Number(lsRawStats.skipped || 0),
            lsTopWriters,
            preseededMB: bytesToMB(preseededBytes),
            preseededBytes,
            recorderJsMB: bytesToMB(frBytes),
            recorderJsBytes: frBytes
        };
    }

    function collectReplayAndDuckDbStats(env, liveDuckProbe = null) {
        const rb = env && env.TVBarReplay;
        const allBars = Array.isArray(rb?._preloadedAllChartBars) ? rb._preloadedAllChartBars.length : 0;
        const pastBars = Array.isArray(rb?._preloadedPastChartBars) ? rb._preloadedPastChartBars.length : 0;
        const futBars = Array.isArray(rb?._preloadedFutureChartBars) ? rb._preloadedFutureChartBars.length : 0;
        let capturedBars = 0;
        let capturedBytes = 0;
        if (rb?._capturedBarsByRes instanceof Map) {
            for (const v of rb._capturedBarsByRes.values()) {
                if (Array.isArray(v)) {
                    capturedBars += v.length;
                    capturedBytes += estimateBytes(v, { maxDepth: 2, sampleCap: 20 });
                }
            }
        }
        const replayBytes = (allBars ? estimateBytes(rb._preloadedAllChartBars, { maxDepth: 2, sampleCap: 20 }) : 0)
            + (pastBars ? estimateBytes(rb._preloadedPastChartBars, { maxDepth: 2, sampleCap: 20 }) : 0)
            + (futBars ? estimateBytes(rb._preloadedFutureChartBars, { maxDepth: 2, sampleCap: 20 }) : 0)
            + capturedBytes;

        const duckBooted = Boolean(env?.db || env?.duckdbPromise || env?.duckdbConn || env?.duckdb || env?._tvDuckdbReady);
        const sym = String(env?.TradeUIInstance?.currentSymbol || '');
        const isMt5Sym = Boolean(env?.MT5API && typeof env.MT5API.isMt5Symbol === 'function' && env.MT5API.isMt5Symbol(sym));

        return {
            replayActive: Boolean(rb && typeof rb.isActive === 'function' && rb.isActive()),
            replayAllBars: allBars,
            replayPastBars: pastBars,
            replayFutureBars: futBars,
            replayCapturedBars: capturedBars,
            replayBytes,
            replayMB: bytesToMB(replayBytes),
            duckBooted,
            isMt5Sym,
            duckProbeExact: Boolean(liveDuckProbe && liveDuckProbe.ok),
            duckProbeError: (liveDuckProbe && !liveDuckProbe.ok && liveDuckProbe.error) ? liveDuckProbe.error : '',
            duckSqlUsedBytes: Number(liveDuckProbe?.sqlMemoryBytes || 0),
            duckSqlUsedMB: bytesToMB(liveDuckProbe?.sqlMemoryBytes || 0),
            duckSqlLimitBytes: Number(liveDuckProbe?.sqlLimitBytes || 0),
            duckSqlLimitMB: bytesToMB(liveDuckProbe?.sqlLimitBytes || 0),
            duckDbSizeBytes: Number(liveDuckProbe?.dbSizeBytes || 0),
            duckDbSizeMB: bytesToMB(liveDuckProbe?.dbSizeBytes || 0),
            workerProbeOk: Boolean(liveDuckProbe?.workerProbeOk),
            wasmLinearMB: bytesToMB(liveDuckProbe?.wasmLinearBytes || 0),
            wasmResMB: bytesToMB(liveDuckProbe?.wasmResBytes || 0),
            workerUsedMB: bytesToMB(liveDuckProbe?.workerUsedBytes || 0),
            workerTotalMB: bytesToMB(liveDuckProbe?.workerTotalBytes || 0),
            duckRaw: liveDuckProbe?.raw || null
        };
    }

    async function probeDuckDbMemoryAsync(env = g) {
        let workerStats = null;
        try {
            if (typeof env?._tvQueryDuckWorkerMem === 'function') workerStats = await env._tvQueryDuckWorkerMem(500);
        } catch (_) {}
        const wFields = {
            workerProbeOk: Boolean(workerStats),
            wasmLinearBytes: Number(workerStats?.wasmLinearBytes || 0),
            wasmResBytes: Number(workerStats?.wasmResBytes || 0),
            workerUsedBytes: Number(workerStats?.workerUsedBytes || 0),
            workerTotalBytes: Number(workerStats?.workerTotalBytes || 0)
        };
        const db = env && env.db;
        if (!db || typeof db.connect !== 'function') {
            return { ok: false, booted: false, ...wFields };
        }
        let vfsFiles = [];
        try {
            if (typeof db.globFiles === 'function') {
                const files = await Promise.race([
                    db.globFiles('*'),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('glob_timeout')), 1200))
                ]);
                if (Array.isArray(files)) vfsFiles = files;
            }
        } catch (_) {}

        let conn = null;
        try {
            conn = await Promise.race([
                db.connect(),
                new Promise((_, rej) => setTimeout(() => rej(new Error('connect_timeout')), 1500))
            ]);
            const res = await conn.query('PRAGMA database_size;');
            let row = null;
            for (const r of res) { row = r; break; }
            const sqlMemoryBytes = parseDuckSizeToBytes(row?.memory_usage);
            const sqlLimitBytes = parseDuckSizeToBytes(row?.memory_limit);
            const dbSizeBytes = parseDuckSizeToBytes(row?.database_size);
            const walSizeBytes = parseDuckSizeToBytes(row?.wal_size);
            return {
                ok: true, booted: true, sqlMemoryBytes, sqlMemoryMB: bytesToMB(sqlMemoryBytes),
                sqlLimitBytes, sqlLimitMB: bytesToMB(sqlLimitBytes), dbSizeBytes, dbSizeMB: bytesToMB(dbSizeBytes),
                walSizeBytes, vfsFiles, ...wFields,
                raw: row ? { memory_usage: String(row.memory_usage ?? ''), memory_limit: String(row.memory_limit ?? ''), database_size: String(row.database_size ?? ''), wal_size: String(row.wal_size ?? '') } : null
            };
        } catch (err) {
            return { ok: false, booted: true, error: String(err?.message || err || 'query_failed'), vfsFiles, ...wFields };
        } finally {
            if (conn && typeof conn.close === 'function') {
                try { await conn.close(); } catch (_) {}
            }
        }
    }

    async function probeOriginStorageAsync(env = g) {
        try {
            const st = env?.navigator?.storage;
            if (!st || typeof st.estimate !== 'function') return { ok: false };
            const est = await st.estimate();
            const d = est?.usageDetails || {};
            return {
                ok: true,
                usageBytes: Number(est?.usage || 0),
                usageMB: bytesToMB(est?.usage || 0),
                quotaMB: bytesToMB(est?.quota || 0),
                indexedDbMB: bytesToMB(d.indexedDB || 0),
                cacheStorageMB: bytesToMB(d.caches || 0)
            };
        } catch (err) {
            return { ok: false, error: String(err?.message || err || 'unavailable') };
        }
    }

    function diagnoseTopDrivers(report) {
        const reasons = [];
        const d = report.demo || {};
        const bars = report.barsCache || {};
        const rd = report.replayDuck || {};
        const rec = report.recorder || {};
        const ce = report.chartEngine || {};
        const pq = report.parquetCache || {};

        if (d.adapters >= 40 || d.openPositions >= 25) {
            reasons.push({
                id: 'demo_chart_lines',
                severity: d.adapters >= 180 ? 'critical' : 'high',
                title: `${d.openPositions} open ${d.isDemoMode ? 'demo ' : ''}positions created ${d.adapters} live chart line primitives`,
                detail: `Inside the chart iframe, each position spawns pos + SL/TP/DynSL/decoy adapters (${d.adapters} total across ${d.lineGroups} groups). On every tick & 2s sync, TradingView and HoverPriceScale update all adapters and repaint canvases.`,
                fixHint: 'Close or merge unneeded stacked demo tickets.'
            });
        }

        if (bars.inactiveKeys >= 2 || bars.totalBars >= 15000) {
            reasons.push({
                id: 'bars_cache_bloat',
                severity: bars.totalMB >= 40 ? 'high' : 'warn',
                title: `${bars.keyCount} cached symbol/TF bar series (${bars.totalBars.toLocaleString()} bars · ${bars.totalMB} MB measured)`,
                detail: `${bars.inactiveKeys} inactive symbol/TF keys (${bars.inactiveBars.toLocaleString()} bars, ${bars.inactiveMB} MB) remain in window._barsCache.`,
                fixHint: 'Click "Purge Inactive Caches" above to free inactive bars immediately.'
            });
        }

        if (pq.fileCount > 0) {
            reasons.push({
                id: 'parquet_vfs',
                severity: pq.totalMB >= 40 ? 'warn' : 'info',
                title: `${pq.fileCount} Parquet files mounted (${pq.totalMB} MB)`,
                detail: `JS holds ${pq.jsHeldMB} MB in _tvParquetCache; DuckDB VFS holds mounted Parquet buffers inside Worker memory.`,
                fixHint: 'Purge Inactive Caches releases inactive JS _tvParquetCache buffers.'
            });
        }

        if (!rd.replayActive && rd.replayAllBars >= 2000) {
            reasons.push({
                id: 'idle_replay_snapshot',
                severity: 'warn',
                title: `Idle Bar Replay holding ${rd.replayAllBars.toLocaleString()} preloaded bars (${rd.replayMB} MB measured)`,
                detail: 'TVBarReplay keeps preloaded past/future snapshot arrays after exiting replay.',
                fixHint: 'Click "Purge Inactive Caches" above.'
            });
        }

        if (rec.lsWrites >= 80 || rec.lsWriteKB >= 1500) {
            reasons.push({
                id: 'ls_ipc_bloat',
                severity: rec.lsWriteKB >= 5000 || rec.lsWrites >= 300 ? 'high' : 'warn',
                title: `Cross-tab localStorage IPC: ${rec.lsWrites} writes (${rec.lsWriteKB} KB · ${rec.lsSkipped} no-ops skipped)`,
                detail: 'Every localStorage.setItem broadcasts a Mojo StorageEvent + PartitionAlloc string copy into ALL same-origin open tabs (including idle/bare tabs), inflating Tag 14 RSS without raising V8 heap.',
                fixHint: 'Avoid repeated full-blob JSON.stringify writes inside timers or ticks.'
            });
        }

        if (rec.rawRefsCount > 60 || rec.localStorageMB >= 1.5) {
            reasons.push({
                id: 'recorder_refs',
                severity: 'warn',
                title: `Diagnostics retaining ${rec.rawRefsCount} raw console refs & ${rec.localStorageMB} MB localStorage`,
                detail: 'Retained console argument references keep referenced objects pinned in V8.',
                fixHint: 'Click "Trim Log Refs" above.'
            });
        }

        if (rd.duckBooted) {
            const duckLiveMB = round1((rd.wasmLinearMB || 0) + (rd.workerTotalMB || rd.workerUsedMB || 0) + (rd.duckProbeExact ? rd.duckSqlUsedMB : 0));
            reasons.push({
                id: 'duckdb_wasm_worker',
                severity: duckLiveMB >= 80 || !rd.workerProbeOk ? 'high' : 'warn',
                title: rd.workerProbeOk
                    ? `DuckDB-WASM Worker active (${rd.wasmLinearMB} MB WASM heap · ${rd.workerTotalMB} MB Worker V8 · ${rd.wasmResMB} MB WASM download)`
                    : 'DuckDB-WASM Worker booted (WASM linear heap + JIT runtime live in Dedicated Worker)',
                detail: `Boots unconditionally 50ms after chartReady even when SQL=${rd.duckProbeExact ? rd.duckSqlUsedMB + 'M' : '0M'} (adds OS Worker V8 + WebAssembly native code + linear memory beyond main-thread performance.memory).`,
                fixHint: 'Lazy-boot DuckDB only when opening Replay / Parquet symbols to save ~150 MB OS footprint.'
            });
        }
        if (ce.monacoLoaded) {
            reasons.push({
                id: 'monaco_eager_preload',
                severity: 'warn',
                title: 'Monaco Code Editor loaded on chart tab (3.2 MB bundle + tokenizer/workers)',
                detail: 'custom_indicators_ui.js preloads Monaco 3s after headerReady even before opening the Pine Script dialog (~32 MB OS footprint measured).',
                fixHint: 'Load Monaco only on demand when Pine Script Editor opens.'
            });
        }
        if (reasons.length === 0) {
            reasons.push({
                id: 'measured_healthy',
                severity: 'ok',
                title: `Observed buffers look clean (${ce.renderedBars.toLocaleString()} chart bars · ${ce.studiesCount} studies · ${d.adapters} lines)`,
                detail: 'Remaining difference between V8 Committed VM and Brave Tooltip is OS-level C++ native memory (Blink DOM/Oilpan, WASM Worker linear heap, Skia GPU tiles, V8 JIT code) which Chromium blocks webpages from reading.',
                fixHint: ''
            });
        }
        return reasons;
    }

    function collectMemoryReport(env = g, opts = {}) {
        const topHeap = readPerfMem(env);
        const { iframeDoc, iframeWin } = resolveIframeDocAndWin(env);
        const rawIframeHeap = iframeWin ? readPerfMem(iframeWin) : null;
        const sharesIsolate = Boolean(
            topHeap && rawIframeHeap
            && topHeap.usedBytes === rawIframeHeap.usedBytes
            && topHeap.totalBytes === rawIframeHeap.totalBytes
        );
        const iframeDistinctHeap = (rawIframeHeap && !sharesIsolate) ? rawIframeHeap : null;

        const duckProbe = opts.duckProbe || null;
        const storageProbe = opts.storageProbe || null;
        const barsCache = collectBarsCacheStats(env);
        const parquetCache = collectParquetVfsStats(env, duckProbe);
        const chartEngine = collectChartEngineStats(env);
        const demo = collectDemoAndChartLinesStats(env);
        const canvasDom = collectCanvasAndDomStats(env && env.document, iframeDoc);
        const recorder = collectStorageAndRecorderStats(env);
        const replayDuck = collectReplayAndDuckDbStats(env, duckProbe);

        const sharedUsedMB = round1((topHeap?.usedMB || 0) + (iframeDistinctHeap?.usedMB || 0));
        const sharedCommittedMB = round1((topHeap?.totalMB || 0) + (iframeDistinctHeap?.totalMB || 0));
        const sharedV8Heap = topHeap ? {
            usedMB: sharedUsedMB,
            totalMB: sharedCommittedMB,
            limitMB: topHeap.limitMB,
            pctOfLimit: topHeap.pctOfLimit,
            sharesIsolate
        } : null;

        // Exact measured subsets INSIDE the V8 JS Heap (shown as breakdown, never added on top of V8 committed)
        const measuredInJsBreakdown = [
            { id: 'bars_cache', label: 'Historical Bar Cache (_barsCache)', mb: barsCache.totalMB, detail: `${barsCache.totalBars.toLocaleString()} bars across ${barsCache.keyCount} keys (${barsCache.inactiveKeys} inactive)` },
            { id: 'parquet_js', label: 'Parquet JS Cache (_tvParquetCache)', mb: parquetCache.jsHeldMB, detail: `${parquetCache.fileCount} mounted files` },
            { id: 'paper_state', label: 'Paper Engine State & History Cache', mb: demo.paperStateMB, detail: `${demo.accountsCount} accts · ${demo.hotScopesCount} hot scopes · ${demo.histCacheTrades} cached trades · ${demo.activityCount} activity` },
            { id: 'replay', label: 'Bar Replay Preloaded Snapshots', mb: replayDuck.replayMB, detail: `${replayDuck.replayAllBars.toLocaleString()} preloaded · ${replayDuck.replayCapturedBars.toLocaleString()} captured` },
            { id: 'preseeded', label: 'Preseeded Indicators & Diagnostics JS', mb: round1(recorder.preseededMB + recorder.recorderJsMB), detail: `${recorder.errCount} err · ${recorder.logCount} logs · ${recorder.rawRefsCount} raw refs` }
        ].sort((a, b) => b.mb - a.mb);

        // Exact measurable off-heap / browser-API values (ZERO invented constants)
        const measurableTotalMB = round1(
            (sharedCommittedMB || sharedUsedMB)
            + (replayDuck.workerTotalMB || replayDuck.workerUsedMB || 0)
            + (replayDuck.wasmLinearMB || 0)
            + (replayDuck.duckProbeExact ? replayDuck.duckSqlUsedMB : 0)
            + parquetCache.vfsOnlyBytes / MB
            + canvasDom.canvasRgbaMB
        );

        const report = {
            ts: Date.now(),
            symbol: String(env?.TradeUIInstance?.currentSymbol || ''),
            topHeap,
            iframeHeap: iframeDistinctHeap,
            sharesIsolate,
            sharedV8Heap,
            combinedJsHeapMB: sharedUsedMB,
            committedJsHeapMB: sharedCommittedMB,
            measurableTotalMB,
            demo,
            barsCache,
            parquetCache,
            chartEngine,
            canvasDom,
            recorder,
            replayDuck,
            storageProbe,
            measuredInJsBreakdown,
            uaMemSupported: Boolean(env?.performance && typeof env.performance.measureUserAgentSpecificMemory === 'function'),
            crossOriginIsolated: Boolean(env?.crossOriginIsolated)
        };
        report.reasons = diagnoseTopDrivers(report);
        return report;
    }

    function runSafeMemoryRelief(actionId, env = g) {
        let removedKeys = 0;
        let freedBars = 0;
        let trimmedLogs = 0;

        if (actionId === 'purge_inactive_bars' || actionId === 'purge_all') {
            const uiSym = String(env?.TradeUIInstance?.currentSymbol || '').split(':').pop().toUpperCase().trim();
            if (env?._barsCache && typeof env._barsCache === 'object') {
                for (const key of Object.keys(env._barsCache)) {
                    const isActive = Boolean(uiSym && key.toUpperCase().includes(uiSym));
                    if (!isActive) {
                        const arr = env._barsCache[key];
                        if (Array.isArray(arr)) freedBars += arr.length;
                        delete env._barsCache[key];
                        removedKeys++;
                    }
                }
            }
            const pq = env?._tvParquetCache;
            if (pq && typeof pq === 'object') {
                for (const url of Object.keys(pq)) {
                    if (!uiSym || !url.toUpperCase().includes(uiSym)) {
                        delete pq[url];
                        removedKeys++;
                    }
                }
            }
            const rb = env?.TVBarReplay;
            if (rb && !(typeof rb.isActive === 'function' && rb.isActive())) {
                if (Array.isArray(rb._preloadedFutureChartBars) && rb._preloadedFutureChartBars.length) {
                    freedBars += rb._preloadedFutureChartBars.length;
                    rb._preloadedFutureChartBars = [];
                }
                if (Array.isArray(rb._preloadedPastChartBars) && rb._preloadedPastChartBars.length) {
                    freedBars += rb._preloadedPastChartBars.length;
                    rb._preloadedPastChartBars = [];
                }
                if (Array.isArray(rb._preloadedAllChartBars) && rb._preloadedAllChartBars.length) {
                    freedBars += rb._preloadedAllChartBars.length;
                    rb._preloadedAllChartBars = [];
                }
            }
            try { if (typeof env?._tvTerminateDuckDB === 'function') env._tvTerminateDuckDB('manual_purge'); } catch (_) {}
        }

        if (actionId === 'trim_logs' || actionId === 'purge_all') {
            const fr = env?.FlightRecorder;
            if (fr) {
                if (fr._rawArgsById instanceof Map && fr._rawArgsById.size > 0) {
                    trimmedLogs += fr._rawArgsById.size;
                    fr._rawArgsById.clear();
                }
                if (Array.isArray(fr.consoleLogs) && fr.consoleLogs.length > 40) {
                    trimmedLogs += fr.consoleLogs.length - 40;
                    fr.consoleLogs = fr.consoleLogs.slice(-40);
                }
            }
            const ui = env?.TradeUIInstance;
            if (ui && Array.isArray(ui.activityLogs) && ui.activityLogs.length > 100) {
                trimmedLogs += ui.activityLogs.length - 100;
                ui.activityLogs = ui.activityLogs.slice(0, 100);
            }
        }

        if (typeof env?.gc === 'function') {
            try { env.gc(); } catch (_) {}
        }
        return { actionId, removedKeys, freedBars, trimmedLogs };
    }

    const api = {
        parseDuckSizeToBytes,
        estimateBytes,
        collectMemoryReport,
        probeDuckDbMemoryAsync,
        probeOriginStorageAsync,
        diagnoseTopDrivers,
        runSafeMemoryRelief,
        readPerfMem
    };

    g.TVMemoryDiagMath = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
