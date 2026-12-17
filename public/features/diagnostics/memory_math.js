/**
 * Memory & Demo-Trading RAM Breakdown Engine (features/diagnostics/memory_math.js)
 * Pure estimators + live telemetry collector for top window, chart iframe, demo lines, caches & DuckDB.
 */
(function (g) {
    'use strict';

    const KB = 1024;
    const MB = 1024 * 1024;

    function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
    function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
    function bytesToMB(bytes) { return round1((Number(bytes) || 0) / MB); }

    /**
     * Bounded, cycle-safe JSON/value byte estimator that samples large arrays to stay < 1ms.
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
            if (keys.length > kCap) {
                objBytes += (keys.length - kCap) * 40;
            }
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

        // Each native TradingView PositionLine/OrderLine allocates paneViews + priceAxisViews + offscreen text/Skia state inside iframe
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
                    const w = Number(c.width || 0);
                    const h = Number(c.height || 0);
                    canvasPixels += w * h;
                }
            } catch (_) {}
            // 4 bytes/px RGBA * ~2 (compositor backing + GPU/software mirror surface)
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

    function collectReplayAndDuckDbStats(env) {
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

        const duckBooted = Boolean(env?.duckdbPromise || env?.duckdbConn || env?.duckdb || env?._tvDuckdbReady);
        const sym = String(env?.TradeUIInstance?.currentSymbol || '');
        const isMt5Sym = Boolean(env?.MT5API && typeof env.MT5API.isMt5Symbol === 'function' && env.MT5API.isMt5Symbol(sym));
        const parquetFolders = env?.SyncManager?.latestFolders ? Object.keys(env.SyncManager.latestFolders).length : 0;
        // Worker runtime + Arrow/WASM heap baseline (~140MB idle, ~650MB+ active MT5 Parquet queries)
        const duckEstBytes = duckBooted ? (isMt5Sym ? 640 * MB : 160 * MB) : 0;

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
            isMt5Sym,
            parquetFolders,
            duckEstMB: bytesToMB(duckEstBytes),
            duckEstBytes
        };
    }

    function diagnoseTopDrivers(report) {
        const reasons = [];
        const d = report.demo || {};
        const bars = report.barsCache || {};
        const rd = report.replayDuck || {};
        const rec = report.recorder || {};
        const iframeMB = report.iframeHeap ? report.iframeHeap.usedMB : 0;
        const topMB = report.topHeap ? report.topHeap.usedMB : 0;

        if (d.adapters >= 40 || d.openPositions >= 25) {
            const sev = d.adapters >= 180 ? 'critical' : 'high';
            reasons.push({
                id: 'demo_chart_lines',
                severity: sev,
                title: `${d.openPositions} open ${d.isDemoMode ? 'demo ' : ''}positions created ${d.adapters} live chart line primitives`,
                detail: `Inside the chart iframe, each position spawns pos + SL/TP/DynSL/decoy adapters (~${d.adapters} total). On every price tick and 2s sync, TradingView & HoverPriceScale update and re-render all ${d.adapters} adapters + canvas draw hooks (~${d.lineEstMB} MB estimated + continuous V8/Skia churn).`,
                fixHint: 'Close/merge unneeded stacked tickets or reduce concurrent TP/SL lines; watch Iframe Heap drop cleanly.'
            });
        }

        if (iframeMB >= 120 || (topMB > 0 && iframeMB > topMB * 0.45)) {
            reasons.push({
                id: 'iframe_heap_hidden',
                severity: iframeMB >= 350 ? 'high' : 'info',
                title: `Chart iframe V8 heap (${iframeMB} MB) is separate from top-window heap (${topMB} MB)`,
                detail: `Previously Diagnostics only read window.performance.memory (${topMB} MB), hiding the TradingView iframe's own ${iframeMB} MB JS heap plus Skia/Canvas GPU buffers and Web Worker memory that Brave Task Manager counts.`,
                fixHint: 'Switch symbols/timeframes less without reloading or run Purge Inactive Caches below.'
            });
        }

        if (rd.duckBooted) {
            reasons.push({
                id: 'duckdb_worker',
                severity: rd.isMt5Sym ? 'high' : 'warn',
                title: `DuckDB-WASM worker active (${rd.duckLimitMB} MB ceiling · ~${rd.duckEstMB} MB est. off-heap)`,
                detail: `duckdb-init.js boots @duckdb/duckdb-wasm on every tab (${rd.isMt5Sym ? 'active on MT5 Parquet symbol' : 'even on non-MT5 Fyers/index tabs'}). WebAssembly Worker linear memory is invisible to performance.memory.`,
                fixHint: 'Keeping multiple chart tabs open multiplies DuckDB-WASM workers (each adds hundreds of MB in Activity Monitor).'
            });
        }

        if (bars.inactiveKeys >= 2 || bars.totalBars >= 15000) {
            reasons.push({
                id: 'bars_cache_bloat',
                severity: bars.totalMB >= 40 ? 'high' : 'warn',
                title: `${bars.keyCount} cached symbol/TF bar series (${bars.totalBars.toLocaleString()} bars · ~${bars.totalMB} MB JS objects)`,
                detail: `${bars.inactiveKeys} inactive symbol/timeframe keys (${bars.inactiveBars.toLocaleString()} bars, ~${bars.inactiveMB} MB) remain pinned in window._barsCache with no automatic LRU eviction until emergency OOM auto-heal.`,
                fixHint: 'Click "Purge Inactive Caches" below to drop stale symbol bar arrays immediately.'
            });
        }

        if (!rd.replayActive && rd.replayAllBars >= 2000) {
            reasons.push({
                id: 'idle_replay_snapshot',
                severity: 'warn',
                title: `Idle Bar Replay still holding ${rd.replayAllBars.toLocaleString()} preloaded bars (~${rd.replayEstMB} MB)`,
                detail: 'TVBarReplay keeps _preloadedAllChartBars / past / future snapshot arrays in RAM after exiting replay.',
                fixHint: 'Purge Inactive Caches also releases idle replay snapshots.'
            });
        }

        if (rec.rawRefsCount > 60 || rec.localStorageMB >= 1.5) {
            reasons.push({
                id: 'recorder_refs',
                severity: 'warn',
                title: `Diagnostics retaining ${rec.rawRefsCount} raw console refs & ${rec.localStorageMB} MB localStorage`,
                detail: 'FlightRecorder console logs & raw argument references stay alive in memory until trimmed or cleared.',
                fixHint: 'Click "Trim Log Refs" below to free retained console objects.'
            });
        }

        if (reasons.length === 0) {
            reasons.push({
                id: 'healthy_tab',
                severity: 'ok',
                title: 'No runaway JS cache detected in this snapshot',
                detail: 'Top heap, chart iframe heap, and tracked caches look normal right now. If Brave still reports > 1.5 GB, use "Run Deep OS Probe" (or note GPU/Skia Canvas compositor caches & Brave shared GPU/other tabs).',
                fixHint: ''
            });
        }

        return reasons;
    }

    function collectMemoryReport(env = g) {
        const topHeap = readPerfMem(env);
        const { iframeDoc, iframeWin } = resolveIframeDocAndWin(env);
        const iframeHeap = iframeWin ? readPerfMem(iframeWin) : null;
        const barsCache = collectBarsCacheStats(env);
        const demo = collectDemoAndChartLinesStats(env);
        const canvasDom = collectCanvasAndDomStats(env && env.document, iframeDoc);
        const recorder = collectStorageAndRecorderStats(env);
        const replayDuck = collectReplayAndDuckDbStats(env);

        const combinedJsHeapMB = round1((topHeap?.usedMB || 0) + (iframeHeap?.usedMB || 0));
        const totalEstOffHeapAndPrimitivesMB = round1(
            demo.lineEstMB + replayDuck.duckEstMB + canvasDom.canvasEstMB
        );
        const estimatedProcessTotalMB = round1(
            combinedJsHeapMB + replayDuck.duckEstMB + canvasDom.canvasEstMB + (demo.lineEstMB * 0.6)
        );

        const components = [
            {
                id: 'duckdb',
                label: 'DuckDB-WASM Worker (Off-Heap)',
                estimatedMB: replayDuck.duckEstMB,
                exact: false,
                countText: replayDuck.duckBooted ? `${replayDuck.isMt5Sym ? 'Active MT5/Parquet' : 'Booted idle'} · cap ${replayDuck.duckLimitMB}MB` : 'Not booted',
                severity: replayDuck.duckEstMB >= 400 ? 'high' : (replayDuck.duckBooted ? 'warn' : 'ok'),
                color: '#7c3aed'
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
                id: 'iframe_heap',
                label: 'TradingView Chart Iframe V8 Heap',
                estimatedMB: iframeHeap ? iframeHeap.usedMB : 0,
                exact: Boolean(iframeHeap),
                countText: iframeHeap ? `${iframeHeap.usedMB} / ${iframeHeap.limitMB} MB (${iframeHeap.pctOfLimit}%)` : 'Unavailable',
                severity: (iframeHeap?.usedMB || 0) >= 350 ? 'high' : 'ok',
                color: '#0891b2'
            },
            {
                id: 'top_heap',
                label: 'Outer Window V8 JS Heap',
                estimatedMB: topHeap ? topHeap.usedMB : 0,
                exact: Boolean(topHeap),
                countText: topHeap ? `${topHeap.usedMB} / ${topHeap.limitMB} MB (${topHeap.pctOfLimit}%)` : 'Unavailable',
                severity: (topHeap?.usedMB || 0) >= 400 ? 'high' : 'ok',
                color: '#059669'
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
            iframeHeap,
            combinedJsHeapMB,
            totalEstOffHeapAndPrimitivesMB,
            estimatedProcessTotalMB,
            demo,
            barsCache,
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
        diagnoseTopDrivers,
        runSafeMemoryRelief,
        readPerfMem
    };

    g.TVMemoryDiagMath = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
