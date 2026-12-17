/**
 * Memory & Demo-Trading RAM Breakdown Engine (features/diagnostics/memory_math.js)
 * Accurate non-double-counted telemetry across V8 Isolate, Chart Engine, Demo Lines, Parquet, DuckDB & Caches.
 */
(function (g) {
    'use strict';

    const KB = 1024;
    const MB = 1024 * 1024;

    function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
    function bytesToMB(bytes) { return round1((Number(bytes) || 0) / MB); }

    /**
     * Bounded, cycle-safe byte estimator that samples large arrays/Maps cleanly.
     */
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

    function collectParquetVfsStats(env) {
        const cache = env && (env._tvParquetCache || env.parquetCache);
        const rows = [];
        let totalBytes = 0;
        if (cache && typeof cache === 'object') {
            for (const url of Object.keys(cache)) {
                const item = cache[url];
                const b = item && item.bytes ? Number(item.bytes.byteLength || item.bytes.length || 0) : 0;
                totalBytes += b;
                rows.push({
                    name: item?.vfsName || String(url).split('/').pop(),
                    url,
                    mb: bytesToMB(b),
                    kb: round1(b / KB),
                    bytes: b
                });
            }
            rows.sort((a, b) => b.bytes - a.bytes);
        }
        return {
            fileCount: rows.length,
            totalBytes,
            totalMB: bytesToMB(totalBytes),
            topFiles: rows.slice(0, 10)
        };
    }

    function collectChartEngineStats(env) {
        let renderedBars = 0;
        let studiesCount = 0;
        let shapesCount = 0;
        let studyNames = [];
        try {
            const w = env && env.tvWidget;
            const ch = w && (typeof w.activeChart === 'function' ? w.activeChart() : (typeof w.chart === 'function' ? w.chart() : null));
            if (ch) {
                if (typeof ch.getAllStudies === 'function') {
                    const st = ch.getAllStudies() || [];
                    studiesCount = st.length;
                    studyNames = st.slice(0, 8).map(s => String(s?.name || '')).filter(Boolean);
                }
                if (typeof ch.getAllShapes === 'function') {
                    shapesCount = (ch.getAllShapes() || []).length;
                }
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
        return {
            renderedBars,
            studiesCount,
            shapesCount,
            studyNames,
            monacoLoaded,
            loadedScriptsCount,
            loadedScriptsMB
        };
    }

    function collectDemoAndChartLinesStats(env) {
        const ui = env && env.TradeUIInstance;
        const pt = env && env.PaperTrading;
        const nativeLines = ui && ui.nativeLines instanceof Map ? ui.nativeLines : null;
        let lineGroups = nativeLines ? nativeLines.size : 0;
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
                const keys = Object.keys(pt._hotCache);
                hotScopesCount = keys.length;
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

        const estimatedNativeLineBytes = adapters * 420 * KB;
        const paperStateBytes = hotBytes + histBytes + activityBytes;

        return {
            isDemoMode: brokerKey === 'paper',
            brokerKey,
            accountName: summary?.nickname || activeAcc?.name || '',
            scope: summary?.scope || 'main',
            replayPermission: summary?.replayPermission || activeAcc?.replayPermission || '',
            accountsCount,
            openPositions: openPos,
            pendingOrders: pendOrd,
            lineGroups,
            adapters,
            hotScopesCount,
            histCacheScopes,
            histCacheTrades,
            activityCount,
            lineEstMB: bytesToMB(estimatedNativeLineBytes),
            paperStateMB: bytesToMB(paperStateBytes),
            estimatedNativeLineBytes,
            paperStateBytes
        };
    }

    function collectCanvasAndDomStats(doc, iframeDoc) {
        const countDoc = (d) => {
            if (!d) return { nodes: 0, canvases: 0, canvasPixels: 0, canvasBytes: 0, scripts: 0 };
            let nodes = 0;
            try { nodes = d.getElementsByTagName('*').length; } catch (_) {}
            let scripts = 0;
            try { scripts = d.getElementsByTagName('script').length; } catch (_) {}
            let canvases = 0;
            let canvasPixels = 0;
            try {
                const list = d.querySelectorAll('canvas');
                canvases = list.length;
                for (let i = 0; i < list.length; i++) {
                    const c = list[i];
                    canvasPixels += Number(c.width || 0) * Number(c.height || 0);
                }
            } catch (_) {}
            return { nodes, canvases, canvasPixels, canvasBytes: canvasPixels * 4 * 2, scripts };
        };
        const parent = countDoc(doc);
        const iframe = countDoc(iframeDoc);
        return {
            parentNodes: parent.nodes,
            iframeNodes: iframe.nodes,
            totalNodes: parent.nodes + iframe.nodes,
            canvases: parent.canvases + iframe.canvases,
            canvasPixels: parent.canvasPixels + iframe.canvasPixels,
            canvasEstBytes: parent.canvasBytes + iframe.canvasBytes,
            canvasEstMB: bytesToMB(parent.canvasBytes + iframe.canvasBytes),
            scripts: parent.scripts + iframe.scripts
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
        const notifCnt = Array.isArray(fr?.notifications) ? fr.notifications.length : 0;
        const preseededBytes = env?.PRESEEDED_REMOTE_INDICATORS ? estimateBytes(env.PRESEEDED_REMOTE_INDICATORS, { maxDepth: 2, sampleCap: 25 }) : 0;
        const frBytes = (fr ? estimateBytes(fr.errors, { maxDepth: 2, sampleCap: 30 }) + estimateBytes(fr.consoleLogs, { maxDepth: 2, sampleCap: 30 }) + estimateBytes(fr.timeline, { maxDepth: 2, sampleCap: 30 }) : 0) + preseededBytes;

        return {
            errCount: errCnt,
            logCount: logCnt,
            timelineCount: tlCnt,
            rawRefsCount: rawRefs,
            notifCount: notifCnt,
            localStorageMB: bytesToMB(lsBytes),
            localStorageBytes: lsBytes,
            topLocalStorageKeys: lsTop.slice(0, 8),
            preseededMB: bytesToMB(preseededBytes),
            recorderEstMB: bytesToMB(frBytes + lsBytes),
            recorderEstBytes: frBytes + lsBytes
        };
    }

    function collectReplayAndDuckDbStats(env, parquetStats = null, liveDuckProbe = null) {
        const rb = env && env.TVBarReplay;
        const allBars = Array.isArray(rb?._preloadedAllChartBars) ? rb._preloadedAllChartBars.length : 0;
        const pastBars = Array.isArray(rb?._preloadedPastChartBars) ? rb._preloadedPastChartBars.length : 0;
        const futBars = Array.isArray(rb?._preloadedFutureChartBars) ? rb._preloadedFutureChartBars.length : 0;
        let capturedBars = 0;
        if (rb?._capturedBarsByRes instanceof Map) {
            for (const v of rb._capturedBarsByRes.values()) {
                if (Array.isArray(v)) capturedBars += v.length;
            }
        }
        const replayBytes = (allBars + pastBars + futBars + capturedBars) * 112;

        // duckdb-init.js assigns window.db
        const duckBooted = Boolean(env?.db || env?.duckdbPromise || env?.duckdbConn || env?.duckdb || env?._tvDuckdbReady);
        const sym = String(env?.TradeUIInstance?.currentSymbol || '');
        const isMt5Sym = Boolean(env?.MT5API && typeof env.MT5API.isMt5Symbol === 'function' && env.MT5API.isMt5Symbol(sym));
        const parquetFolders = env?.SyncManager?.latestFolders ? Object.keys(env.SyncManager.latestFolders).length : 0;
        const vfsBytes = Number(parquetStats?.totalBytes || 0);
        const duckLiveBytes = (liveDuckProbe && liveDuckProbe.ok && Number.isFinite(liveDuckProbe.totalBytes))
            ? Number(liveDuckProbe.totalBytes)
            : 0;
        // Emscripten/WASM linear heap + DedicatedWorker runtime floor (~140MB base) + live DuckDB allocator/VFS
        const duckEstBytes = duckBooted ? Math.max((isMt5Sym ? 180 * MB : 140 * MB) + duckLiveBytes + vfsBytes, duckLiveBytes) : 0;

        return {
            replayActive: Boolean(rb && typeof rb.isActive === 'function' && rb.isActive()),
            replayAllBars: allBars,
            replayPastBars: pastBars,
            replayFutureBars: futBars,
            replayCapturedBars: capturedBars,
            replayEstMB: bytesToMB(replayBytes),
            replayEstBytes: replayBytes,
            duckBooted,
            duckLimitMB: 1024,
            duckLiveMB: bytesToMB(duckLiveBytes),
            duckLiveTags: liveDuckProbe?.tags || [],
            duckProbeExact: Boolean(liveDuckProbe && liveDuckProbe.ok),
            isMt5Sym,
            parquetFolders,
            duckEstMB: bytesToMB(duckEstBytes),
            duckEstBytes
        };
    }

    async function probeDuckDbMemoryAsync(env = g) {
        const db = env && env.db;
        if (!db || typeof db.connect !== 'function') {
            return { ok: false, booted: false, totalBytes: 0, tags: [] };
        }
        let conn = null;
        try {
            conn = await Promise.race([
                db.connect(),
                new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1200))
            ]);
            const res = await conn.query('SELECT tag, CAST(SUM(memory_usage_bytes) AS DOUBLE) AS bytes FROM duckdb_memory() GROUP BY tag ORDER BY bytes DESC');
            const tags = [];
            let totalBytes = 0;
            for (const row of res) {
                const b = Number(row.bytes || 0);
                totalBytes += b;
                tags.push({ tag: String(row.tag || 'UNKNOWN'), mb: bytesToMB(b), bytes: b });
            }
            return { ok: true, booted: true, totalBytes, totalMB: bytesToMB(totalBytes), tags };
        } catch (err) {
            return { ok: false, booted: true, error: String(err?.message || err || 'unavailable'), totalBytes: 0, tags: [] };
        } finally {
            if (conn && typeof conn.close === 'function') {
                try { await conn.close(); } catch (_) {}
            }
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
        const sharedUsed = report.sharedV8Heap ? report.sharedV8Heap.usedMB : 0;
        const sharedComm = report.sharedV8Heap ? report.sharedV8Heap.totalMB : 0;

        if (d.adapters >= 40 || d.openPositions >= 25) {
            reasons.push({
                id: 'demo_chart_lines',
                severity: d.adapters >= 180 ? 'critical' : 'high',
                title: `${d.openPositions} open ${d.isDemoMode ? 'demo ' : ''}positions created ${d.adapters} live chart line primitives`,
                detail: `Inside the chart iframe, each position spawns pos + SL/TP/DynSL/decoy adapters (~${d.adapters} total). On every price tick and 2s sync, TradingView & HoverPriceScale update and re-render all ${d.adapters} adapters + canvas draw hooks (~${d.lineEstMB} MB estimated + continuous V8/Skia churn).`,
                fixHint: 'Close/merge stacked demo positions or reduce concurrent TP/SL lines to drop iframe & compositor load.'
            });
        }

        if (rd.duckBooted) {
            const liveStr = rd.duckProbeExact
                ? `DuckDB allocator reports ${rd.duckLiveMB} MB live + ${pq.fileCount} Parquet VFS files (${pq.totalMB} MB) + ~140–180 MB WASM/Worker runtime`
                : `window.db Worker is booted (cap ${rd.duckLimitMB} MB · ~140–180 MB WASM linear runtime + ${pq.totalMB} MB Parquet buffers, invisible to performance.memory)`;
            reasons.push({
                id: 'duckdb_worker',
                severity: rd.duckEstMB >= 400 ? 'high' : 'info',
                title: `DuckDB-WASM DedicatedWorker active (~${rd.duckEstMB} MB off-heap + VFS)`,
                detail: `${liveStr}.`,
                fixHint: 'Purging unused Parquet buffers or closing duplicate chart tabs releases WASM Worker memory.'
            });
        }

        if (sharedComm > sharedUsed + 20) {
            reasons.push({
                id: 'v8_committed_vs_live',
                severity: 'info',
                title: `V8 committed heap (${sharedComm} MB) vs live JS objects (${sharedUsed} MB)`,
                detail: `Brave counts all committed V8 heap pages (${sharedComm} MB), compiled JIT/CodeCache, Blink C++ DOM/Oilpan, and Skia GPU canvas surfaces across the shared outer window + TradingView iframe isolate (${ce.renderedBars.toLocaleString()} chart bars, ${ce.studiesCount} studies, ${report.canvasDom.canvases} canvases).`,
                fixHint: ''
            });
        }

        if (bars.inactiveKeys >= 2 || bars.totalBars >= 15000) {
            reasons.push({
                id: 'bars_cache_bloat',
                severity: bars.totalMB >= 40 ? 'high' : 'warn',
                title: `${bars.keyCount} cached symbol/TF bar series (${bars.totalBars.toLocaleString()} bars · ~${bars.totalMB} MB)`,
                detail: `${bars.inactiveKeys} inactive keys (${bars.inactiveBars.toLocaleString()} bars, ~${bars.inactiveMB} MB) stay pinned in window._barsCache.`,
                fixHint: 'Click "Purge Inactive Caches" above to release inactive bar & Parquet buffers.'
            });
        }

        if (!rd.replayActive && rd.replayAllBars >= 2000) {
            reasons.push({
                id: 'idle_replay_snapshot',
                severity: 'warn',
                title: `Idle Bar Replay holding ${rd.replayAllBars.toLocaleString()} preloaded bars (~${rd.replayEstMB} MB)`,
                detail: 'TVBarReplay keeps preloaded past/future snapshot arrays after exiting replay.',
                fixHint: 'Click "Purge Inactive Caches" above.'
            });
        }

        if (rec.rawRefsCount > 60 || rec.localStorageMB >= 1.5) {
            reasons.push({
                id: 'recorder_refs',
                severity: 'warn',
                title: `Diagnostics retaining ${rec.rawRefsCount} raw console refs & ${rec.localStorageMB} MB localStorage`,
                detail: 'Console log refs stay alive in memory until trimmed.',
                fixHint: 'Click "Trim Log Refs" above.'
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

        const barsCache = collectBarsCacheStats(env);
        const parquetCache = collectParquetVfsStats(env);
        const chartEngine = collectChartEngineStats(env);
        const demo = collectDemoAndChartLinesStats(env);
        const canvasDom = collectCanvasAndDomStats(env && env.document, iframeDoc);
        const recorder = collectStorageAndRecorderStats(env);
        const replayDuck = collectReplayAndDuckDbStats(env, parquetCache, opts.duckProbe || null);

        const sharedUsedMB = round1((topHeap?.usedMB || 0) + (iframeDistinctHeap?.usedMB || 0));
        const sharedCommittedMB = round1((topHeap?.totalMB || 0) + (iframeDistinctHeap?.totalMB || 0));
        const sharedV8Heap = topHeap ? {
            usedMB: sharedUsedMB,
            totalMB: sharedCommittedMB,
            limitMB: topHeap.limitMB,
            pctOfLimit: topHeap.pctOfLimit,
            sharesIsolate
        } : null;

        // Baseline native Chromium renderer overhead (Blink, PartitionAlloc, Skia, V8 CodeCache + chart_engine C++)
        const rendererBaseMB = 135;
        const estimatedProcessTotalMB = round1(
            (sharedCommittedMB || sharedUsedMB) + replayDuck.duckEstMB + canvasDom.canvasEstMB + (demo.lineEstMB * 0.5) + rendererBaseMB
        );

        const components = [
            {
                id: 'v8_heap',
                label: 'Shared V8 JS Heap (Outer + Chart Iframe Isolate)',
                estimatedMB: sharedCommittedMB || sharedUsedMB,
                exact: Boolean(sharedV8Heap),
                countText: sharedV8Heap ? `${sharedUsedMB} MB live objects · ${sharedCommittedMB} MB committed VM (${sharedV8Heap.pctOfLimit}% of ${sharedV8Heap.limitMB}MB cap)` : 'Unavailable',
                severity: sharedUsedMB >= 400 ? 'high' : 'ok',
                color: '#059669'
            },
            {
                id: 'duckdb',
                label: 'DuckDB-WASM DedicatedWorker + Parquet VFS',
                estimatedMB: replayDuck.duckEstMB,
                exact: replayDuck.duckProbeExact,
                countText: replayDuck.duckBooted
                    ? `${replayDuck.duckProbeExact ? `Allocator ${replayDuck.duckLiveMB} MB + ` : ''}${parquetCache.fileCount} Parquet files (${parquetCache.totalMB} MB) · Worker WASM runtime (~140–180 MB)`
                    : 'Not booted',
                severity: replayDuck.duckEstMB >= 400 ? 'high' : (replayDuck.duckBooted ? 'warn' : 'ok'),
                color: '#7c3aed'
            },
            {
                id: 'chromium_base',
                label: 'Blink, Skia, V8 JIT CodeCache & ChartEngine C++',
                estimatedMB: rendererBaseMB,
                exact: false,
                countText: `${chartEngine.renderedBars.toLocaleString()} chart bars · ${chartEngine.studiesCount} studies · ${chartEngine.loadedScriptsCount} modules (${chartEngine.loadedScriptsMB} MB)${chartEngine.monacoLoaded ? ' · Monaco' : ''}`,
                severity: 'info',
                color: '#475569'
            },
            {
                id: 'demo_lines',
                label: `Chart Line Primitives (${demo.openPositions} pos / ${demo.pendingOrders} ord)`,
                estimatedMB: demo.lineEstMB,
                exact: false,
                countText: `${demo.adapters} native TV adapters across ${demo.lineGroups} groups`,
                severity: demo.adapters >= 180 ? 'critical' : (demo.adapters >= 40 ? 'high' : 'ok'),
                color: '#2563eb'
            },
            {
                id: 'canvas_dom',
                label: 'Canvas Backing Surfaces & DOM',
                estimatedMB: canvasDom.canvasEstMB,
                exact: false,
                countText: `${canvasDom.canvases} canvases · ${canvasDom.totalNodes} DOM nodes (${canvasDom.iframeNodes} iframe)`,
                severity: canvasDom.totalNodes >= 8000 ? 'warn' : 'ok',
                color: '#0ea5e9'
            },
            {
                id: 'bars_cache',
                label: 'Historical Bar Cache (_barsCache)',
                estimatedMB: barsCache.totalMB,
                exact: false,
                countText: `${barsCache.totalBars.toLocaleString()} bars in ${barsCache.keyCount} keys (${barsCache.inactiveKeys} inactive)`,
                severity: barsCache.totalMB >= 40 ? 'warn' : 'ok',
                color: '#d97706'
            },
            {
                id: 'paper_state',
                label: 'Paper Engine State & History Cache',
                estimatedMB: demo.paperStateMB,
                exact: false,
                countText: `${demo.accountsCount} accts · ${demo.hotScopesCount} hot scopes · ${demo.histCacheTrades} cached trades · ${demo.activityCount} activity`,
                severity: demo.paperStateMB >= 25 ? 'warn' : 'ok',
                color: '#db2777'
            },
            {
                id: 'replay',
                label: 'Bar Replay Preloaded Snapshots',
                estimatedMB: replayDuck.replayEstMB,
                exact: false,
                countText: `${replayDuck.replayAllBars.toLocaleString()} preloaded · ${replayDuck.replayCapturedBars.toLocaleString()} captured`,
                severity: (!replayDuck.replayActive && replayDuck.replayEstMB >= 10) ? 'warn' : 'ok',
                color: '#ea580c'
            },
            {
                id: 'recorder_ls',
                label: 'Diagnostics, Preseeded Indicators & LocalStorage',
                estimatedMB: recorder.recorderEstMB,
                exact: false,
                countText: `${recorder.errCount} err · ${recorder.logCount} logs · ${recorder.rawRefsCount} refs · LS ${recorder.localStorageMB} MB`,
                severity: (recorder.rawRefsCount > 60 || recorder.localStorageMB >= 2) ? 'warn' : 'ok',
                color: '#64748b'
            }
        ].sort((a, b) => b.estimatedMB - a.estimatedMB);

        const report = {
            ts: Date.now(),
            symbol: String(env?.TradeUIInstance?.currentSymbol || ''),
            topHeap,
            iframeHeap: iframeDistinctHeap,
            sharesIsolate,
            sharedV8Heap,
            combinedJsHeapMB: sharedUsedMB,
            committedJsHeapMB: sharedCommittedMB,
            estimatedProcessTotalMB,
            demo,
            barsCache,
            parquetCache,
            chartEngine,
            canvasDom,
            recorder,
            replayDuck,
            components,
            uaMemSupported: Boolean(env?.performance && typeof env.performance.measureUserAgentSpecificMemory === 'function')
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
        estimateBytes,
        collectMemoryReport,
        probeDuckDbMemoryAsync,
        diagnoseTopDrivers,
        runSafeMemoryRelief,
        readPerfMem
    };

    g.TVMemoryDiagMath = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
