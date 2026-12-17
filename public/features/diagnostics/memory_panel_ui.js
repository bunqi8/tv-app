/**
 * Memory & Demo-Trading RAM Breakdown Panel UI (features/diagnostics/memory_panel_ui.js)
 * Displays 100% real measured browser/DuckDB/Canvas/Storage/JS data inside Console Logs & Diagnostics.
 */
(function (window) {
    'use strict';

    let _uaProbeState = null;
    let _duckProbe = null;
    let _duckProbeInFlight = false;
    let _storageProbe = null;
    let _storageProbeInFlight = false;
    let _braveTooltipInputMB = '';
    let _lastRefreshFn = null;

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function sevColors(sev) {
        if (sev === 'critical') return { fg: 'var(--fr-err)', bg: 'rgba(220,38,38,0.12)', bd: 'rgba(220,38,38,0.34)', label: 'CRITICAL' };
        if (sev === 'high') return { fg: '#ea580c', bg: 'rgba(234,88,12,0.12)', bd: 'rgba(234,88,12,0.34)', label: 'HIGH' };
        if (sev === 'warn') return { fg: 'var(--fr-warn)', bg: 'rgba(217,119,6,0.12)', bd: 'rgba(217,119,6,0.34)', label: 'WARN' };
        if (sev === 'ok') return { fg: 'var(--fr-ok)', bg: 'rgba(5,150,105,0.11)', bd: 'rgba(5,150,105,0.3)', label: 'OK' };
        return { fg: 'var(--fr-acc)', bg: 'rgba(37,99,235,0.11)', bd: 'rgba(37,99,235,0.3)', label: 'REAL' };
    }

    function kickAsyncProbes() {
        const math = window.TVMemoryDiagMath;
        if (!math) return;
        if (!_duckProbeInFlight && !_duckProbe && window.db && math.probeDuckDbMemoryAsync) {
            _duckProbeInFlight = true;
            math.probeDuckDbMemoryAsync(window)
                .then((res) => {
                    _duckProbe = res;
                    _duckProbeInFlight = false;
                    if (_lastRefreshFn && document.getElementById('tv-fr-inspector-modal')) _lastRefreshFn();
                })
                .catch(() => { _duckProbeInFlight = false; });
        }
        if (!_storageProbeInFlight && !_storageProbe && math.probeOriginStorageAsync) {
            _storageProbeInFlight = true;
            math.probeOriginStorageAsync(window)
                .then((res) => {
                    _storageProbe = res;
                    _storageProbeInFlight = false;
                    if (_lastRefreshFn && document.getElementById('tv-fr-inspector-modal')) _lastRefreshFn();
                })
                .catch(() => { _storageProbeInFlight = false; });
        }
    }

    async function runDeepOsProbe() {
        if (!window.performance || typeof window.performance.measureUserAgentSpecificMemory !== 'function') {
            _uaProbeState = {
                ok: false,
                note: `measureUserAgentSpecificMemory() is disabled by Chromium unless crossOriginIsolated === true (currently ${window.crossOriginIsolated ? 'true' : 'false'}). Static GitHub Pages cannot set COOP/COEP headers without breaking cross-origin broker popups.`
            };
            if (_lastRefreshFn) _lastRefreshFn();
            return;
        }
        _uaProbeState = { loading: true };
        if (_lastRefreshFn) _lastRefreshFn();
        try {
            const res = await window.performance.measureUserAgentSpecificMemory();
            const totalMB = Math.round((Number(res?.bytes || 0) / (1024 * 1024)) * 10) / 10;
            const breakdown = Array.isArray(res?.breakdown) ? res.breakdown
                .filter(b => b && b.bytes > 0)
                .map(b => ({
                    mb: Math.round((b.bytes / (1024 * 1024)) * 10) / 10,
                    types: Array.isArray(b.types) ? b.types.join(', ') : '',
                    scope: (b.attribution && b.attribution[0] && (b.attribution[0].url || b.attribution[0].scope)) || 'unknown'
                }))
                .sort((a, b) => b.mb - a.mb) : [];
            _uaProbeState = { ok: true, totalMB, breakdown };
        } catch (err) {
            _uaProbeState = { ok: false, note: (err && err.message) ? err.message : 'Cross-origin isolation required for Chromium process memory API.' };
        }
        if (_lastRefreshFn) _lastRefreshFn();
    }

    function renderBodyHtml(report) {
        const liveHeap = report.sharedV8Heap ? `${report.sharedV8Heap.usedMB} MB` : 'N/A';
        const commHeap = report.sharedV8Heap ? `${report.sharedV8Heap.totalMB} MB` : 'N/A';
        const limitHeap = report.sharedV8Heap ? `${report.sharedV8Heap.limitMB} MB` : 'N/A';
        const rd = report.replayDuck || {};
        const d = report.demo || {};
        const ce = report.chartEngine || {};
        const st = report.storageProbe || null;

        const workerSumMB = Math.round(((rd.wasmLinearMB || 0) + (rd.workerTotalMB || rd.workerUsedMB || 0) + (rd.duckProbeExact ? rd.duckSqlUsedMB : 0)) * 10) / 10;
        const duckHasVfsOnly = Boolean(rd.duckProbeExact && workerSumMB === 0 && report.parquetCache.totalMB > 0);
        const duckCardVal = !rd.duckBooted
            ? '0 MB (Idle)'
            : (rd.workerProbeOk || rd.duckProbeExact
                ? (duckHasVfsOnly ? `${report.parquetCache.totalMB} MB VFS` : `${workerSumMB} MB`)
                : (_duckProbeInFlight ? 'Querying…' : `${report.parquetCache.totalMB} MB VFS`));
        const duckCardSub = !rd.duckBooted
            ? (window._tvDuckLastTerminated ? `Auto-reclaimed (${window._tvDuckLastTerminated.reason})` : 'Worker not started')
            : (rd.workerProbeOk
                ? `WASM ${rd.wasmLinearMB}M · Worker V8 ${rd.workerTotalMB}M · SQL ${rd.duckProbeExact ? rd.duckSqlUsedMB + 'M' : '—'} · ${report.parquetCache.fileCount} VFS`
                : (rd.duckProbeExact
                    ? `SQL ${rd.duckRaw?.memory_usage || rd.duckSqlUsedMB + 'M'} · Cap ${rd.duckRaw?.memory_limit || rd.duckSqlLimitMB + 'M'} · ${report.parquetCache.fileCount} VFS`
                    : (rd.duckProbeError ? `PRAGMA err: ${rd.duckProbeError}` : `${report.parquetCache.fileCount} VFS files (${report.parquetCache.totalMB}M)`)));

        const idbTxt = st && st.ok ? `IDB ${st.indexedDbMB}M` : 'IDB —';

        const summaryCards = `
            <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-bottom:8px;">
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#059669;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">V8 LIVE JS HEAP</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${esc(liveHeap)}</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">performance.memory.used</div>
                </div>
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#0891b2;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">V8 COMMITTED VM</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${esc(commHeap)}</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">Limit: ${esc(limitHeap)}</div>
                </div>
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#7c3aed;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">DUCKDB WASM (LIVE)</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${esc(duckCardVal)}</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(duckCardSub)}">${esc(duckCardSub)}</div>
                </div>
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#2563eb;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">CHART &amp; BUFFERS</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${report.canvasDom.canvasRgbaMB} MB RGBA</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">${d.adapters} lines · ${ce.renderedBars.toLocaleString()} bars · ${esc(idbTxt)}</div>
                </div>
            </div>
        `;

        const braveNum = parseFloat(_braveTooltipInputMB);
        const unmeasuredDelta = Number.isFinite(braveNum) && braveNum > 0
            ? Math.round((braveNum - report.measurableTotalMB) * 10) / 10
            : null;

        const apiTruthBox = `
            <div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-acc);background:rgba(37,99,235,0.06);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span style="font-size:11px;font-weight:700;color:var(--fr-fg);">
                        Measurable via Web APIs: ${report.measurableTotalMB} MB
                        <span style="font-weight:500;color:var(--fr-mut);">(V8 ${commHeap}${rd.workerProbeOk ? ` + DuckDB WASM ${rd.wasmLinearMB}M + Worker ${rd.workerTotalMB}M` : ''}${rd.duckProbeExact && rd.duckSqlUsedMB ? ` + SQL ${rd.duckSqlUsedMB}M` : ''} + Canvas ${report.canvasDom.canvasRgbaMB}M)</span>
                    </span>
                    <label style="display:inline-flex;align-items:center;gap:5px;font-size:10.5px;color:var(--fr-fg);">
                        Brave Tooltip MB:
                        <input id="tv-fr-brave-tooltip-mb" type="number" min="0" step="1" value="${esc(_braveTooltipInputMB)}" placeholder="e.g. 335" style="width:74px;padding:2px 5px;border-radius:4px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:10.5px;font-variant-numeric:tabular-nums;">
                    </label>
                </div>
                <div style="font-size:10.5px;color:var(--fr-mut);margin-top:4px;line-height:1.38;">
                    ${unmeasuredDelta !== null
                        ? `<b style="color:var(--fr-fg);">Reconciliation vs Brave (${braveNum} MB):</b> ${report.measurableTotalMB} MB directly measured + <b style="color:#ea580c;">${unmeasuredDelta} MB</b> OS-private C++ / WASM linear runtime / Blink / Skia GPU memory (Chromium blocks websites from reading macOS <code>phys_footprint</code> unless <code>crossOriginIsolated</code>).`
                        : `Brave's Tab Tooltip reads OS kernel <code>phys_footprint</code> (V8 Committed + WASM Worker runtime + Blink PartitionAlloc/DOM + Skia GPU surfaces). Chromium hides C++/OS-private memory from web scripts, so no guessed totals are shown above.`
                    }
                </div>
            </div>
        `;

        const inJsRows = report.measuredInJsBreakdown.map((item) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;border-bottom:1px solid var(--fr-bd);font-size:11px;">
                <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;color:var(--fr-fg);">${esc(item.label)}</div>
                    <div style="font-size:10px;color:var(--fr-mut);">${esc(item.detail)}</div>
                </div>
                <span style="font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);">${item.mb} MB</span>
            </div>
        `).join('');

        const nativeRows = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;border-bottom:1px solid var(--fr-bd);font-size:11px;">
                <div><div style="font-weight:700;">DuckDB-WASM Worker (WebAssembly.Memory + Worker V8 + SQL)</div><div style="font-size:10px;color:var(--fr-mut);">${esc(duckCardSub)}${rd.wasmResMB ? ` · Download ${rd.wasmResMB}M` : ''}</div></div>
                <span style="font-weight:800;font-variant-numeric:tabular-nums;">${rd.duckBooted ? (rd.workerProbeOk || rd.duckProbeExact ? `${workerSumMB} MB` : `${report.parquetCache.totalMB} MB VFS`) : '0 MB'}</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;border-bottom:1px solid var(--fr-bd);font-size:11px;">
                <div><div style="font-weight:700;">&lt;canvas&gt; RGBA Pixel Surfaces</div><div style="font-size:10px;color:var(--fr-mut);">${report.canvasDom.canvases} canvases · ${(report.canvasDom.canvasPixels / 1e6).toFixed(2)}M px (w×h×4 bytes)</div></div>
                <span style="font-weight:800;font-variant-numeric:tabular-nums;">${report.canvasDom.canvasRgbaMB} MB</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;border-bottom:1px solid var(--fr-bd);font-size:11px;">
                <div><div style="font-weight:700;">Chart Engine &amp; Demo Line Primitives</div><div style="font-size:10px;color:var(--fr-mut);">${d.openPositions} open pos · ${d.pendingOrders} orders · ${d.adapters} TV line adapters · ${ce.renderedBars.toLocaleString()} bars · ${ce.studiesCount} studies · ${report.canvasDom.totalNodes} DOM nodes</div></div>
                <span style="font-weight:700;color:var(--fr-mut);">Inside V8 + Blink</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;border-bottom:1px solid var(--fr-bd);font-size:11px;">
                <div><div style="font-weight:700;">Origin IndexedDB / Storage (Disk)</div><div style="font-size:10px;color:var(--fr-mut);">${st && st.ok ? `IndexedDB: ${st.indexedDbMB} MB · Cache: ${st.cacheStorageMB} MB · LocalStorage: ${report.recorder.localStorageMB} MB` : 'Checking navigator.storage.estimate()…'}</div></div>
                <span style="font-weight:800;font-variant-numeric:tabular-nums;">${st && st.ok ? `${st.usageMB} MB` : '—'}</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;font-size:11px;">
                <div><div style="font-weight:700;">Loaded Resources (performance.resource)</div><div style="font-size:10px;color:var(--fr-mut);">${ce.loadedScriptsCount} cached app modules · Monaco: ${ce.monacoLoaded ? 'Loaded' : 'Not loaded'}</div></div>
                <span style="font-weight:800;font-variant-numeric:tabular-nums;">${ce.loadedScriptsMB} MB</span>
            </div>
        `;

        const reasonsHtml = report.reasons.map((r) => {
            const sc = sevColors(r.severity);
            return `
                <div class="fr-log-item" style="padding:7px 10px;border-left-color:${sc.fg};">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:2px;">
                        <span style="padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;color:${sc.fg};background:${sc.bg};border:1px solid ${sc.bd};">${sc.label}</span>
                        <strong style="font-size:11px;color:var(--fr-fg);">${esc(r.title)}</strong>
                    </div>
                    <div style="font-size:10.5px;color:var(--fr-mut);line-height:1.38;">${esc(r.detail)}</div>
                    ${r.fixHint ? `<div style="font-size:10px;color:var(--fr-acc);margin-top:2px;">Tip: ${esc(r.fixHint)}</div>` : ''}
                </div>
            `;
        }).join('');

        const pqHtml = (report.parquetCache.topFiles || []).length ? report.parquetCache.topFiles.map((f) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:10.5px;border-bottom:1px dashed var(--fr-bd);">
                <span style="font-family:ui-monospace,monospace;color:var(--fr-fg);">${esc(f.name)} <span style="color:var(--fr-mut);">(${esc(f.source)})</span></span>
                <span style="color:var(--fr-mut);font-variant-numeric:tabular-nums;">${f.mb >= 0.1 ? `${f.mb} MB` : `${f.kb} KB`}</span>
            </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--fr-mut);">No Parquet VFS buffers mounted.</div>';

        const barKeysHtml = (report.barsCache.topKeys || []).length ? report.barsCache.topKeys.map((k) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:10.5px;border-bottom:1px dashed var(--fr-bd);">
                <span style="font-family:ui-monospace,monospace;color:var(--fr-fg);">${esc(k.key)} ${k.isActive ? '<b style="color:var(--fr-ok);">(ACTIVE)</b>' : '<span style="color:var(--fr-mut);">(inactive)</span>'}</span>
                <span style="color:var(--fr-mut);font-variant-numeric:tabular-nums;">${k.bars.toLocaleString()} bars · ${k.mb} MB</span>
            </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--fr-mut);">No keys in window._barsCache.</div>';

        const lsKeysHtml = (report.recorder.topLocalStorageKeys || []).length ? report.recorder.topLocalStorageKeys.map((k) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:10.5px;border-bottom:1px dashed var(--fr-bd);">
                <span style="font-family:ui-monospace,monospace;color:var(--fr-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(k.key)}</span>
                <span style="color:var(--fr-mut);font-variant-numeric:tabular-nums;flex-shrink:0;">${k.kb} KB</span>
            </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--fr-mut);">No localStorage entries readable.</div>';

        let uaHtml = '';
        if (_uaProbeState) {
            if (_uaProbeState.loading) {
                uaHtml = `<div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-acc);font-size:11px;">Running Chromium measureUserAgentSpecificMemory()…</div>`;
            } else if (_uaProbeState.ok) {
                const items = (_uaProbeState.breakdown || []).slice(0, 6).map(b => `<li>${esc(b.scope)} (${esc(b.types)}): <b>${b.mb} MB</b></li>`).join('');
                uaHtml = `<div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-ok);font-size:11px;"><b>Chromium OS Breakdown Total: ${_uaProbeState.totalMB} MB</b><ul style="margin:4px 0 0 16px;padding:0;">${items}</ul></div>`;
            } else {
                uaHtml = `<div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-mut);font-size:10.5px;color:var(--fr-mut);">${esc(_uaProbeState.note)}</div>`;
            }
        }

        const diffData = (window.TVMemoryBootDiff && typeof window.TVMemoryBootDiff.computeBootAndGrowthDiff === 'function')
            ? window.TVMemoryBootDiff.computeBootAndGrowthDiff(window.FlightRecorder, report)
            : { waterfall: [], baselineDiff: null };

        const fmtSigned = (v, unit = '') => {
            if (v == null || !Number.isFinite(v)) return '—';
            const sign = v > 0 ? '+' : '';
            return `${sign}${v}${unit}`;
        };

        const bd = diffData.baselineDiff;
        const growthBoxHtml = bd ? `
            <div class="fr-log-item" style="padding:7px 10px;border-left-color:${bd.usedDeltaMB > 40 ? '#ea580c' : 'var(--fr-ok)'};margin-top:6px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                    <strong style="font-size:11px;color:var(--fr-fg);">Post-Load Growth: ${esc(bd.label)} → Now (${bd.elapsedMin}m)</strong>
                    <span style="font-size:10.5px;font-weight:700;color:${bd.usedDeltaMB > 40 ? '#ea580c' : 'var(--fr-ok)'};font-variant-numeric:tabular-nums;">${fmtSigned(bd.usedDeltaMB, ' MB')} V8 Live${bd.elapsedMin >= 0.25 ? ` (${fmtSigned(bd.rateUsedMBPerMin, ' MB/m')})` : ''}</span>
                </div>
                <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;">
                    <div>V8 Live: <b style="color:var(--fr-fg);">${bd.baseUsedMB ?? '—'}→${bd.curUsedMB ?? '—'}M</b> (${fmtSigned(bd.usedDeltaMB, 'M')})</div>
                    <div>Committed: <b style="color:var(--fr-fg);">${bd.baseTotalMB ?? '—'}→${bd.curTotalMB ?? '—'}M</b> (${fmtSigned(bd.committedDeltaMB, 'M')})</div>
                    <div>DOM Nodes: <b style="color:var(--fr-fg);">${bd.baseDom}→${bd.curDom}</b> (${fmtSigned(bd.domDelta)})</div>
                    <div>Lines/Bars: <b style="color:var(--fr-fg);">${fmtSigned(bd.adaptersDelta)}L</b> · ${fmtSigned(bd.barsDelta)}B</div>
                </div>
            </div>
        ` : '';

        const wfRowsHtml = diffData.waterfall.length ? diffData.waterfall.map((w, idx) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 9px;border-bottom:1px dashed var(--fr-bd);font-size:10.5px;font-variant-numeric:tabular-nums;">
                <span style="font-weight:600;color:var(--fr-fg);">${esc(w.title)} <span style="color:var(--fr-mut);font-weight:400;">(${w.atSec}s)</span></span>
                <span style="color:var(--fr-mut);">
                    <b style="color:var(--fr-fg);">${w.usedMB != null ? `${w.usedMB}M` : '—'}</b> (${w.totalMB != null ? `${w.totalMB}M comm` : '—'}) · ${idx > 0 ? `<span style="color:${w.deltaUsedMB > 25 ? '#ea580c' : 'var(--fr-acc)'};">${fmtSigned(w.deltaUsedMB, 'M')}</span>` : 'start'} · ${w.domTotal} DOM
                </span>
            </div>
        `).join('') : '<div style="padding:6px 9px;font-size:10.5px;color:var(--fr-mut);">Reload tab once to capture stage-by-stage boot waterfall checkpoints.</div>';

        const liveSum = (window.TVMemoryLiveTracker && typeof window.TVMemoryLiveTracker.getSummary === 'function')
            ? window.TVMemoryLiveTracker.getSummary()
            : null;
        const liveWatchHtml = liveSum ? `
            <div class="fr-log-item" style="padding:7px 10px;border-left-color:${(liveSum.rateMBPerMin || 0) > 2 ? '#ea580c' : 'var(--fr-ok)'};margin-top:6px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div style="min-width:0;flex:1;">
                        <div style="font-size:11px;font-weight:700;color:var(--fr-fg);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <span>Live Trend (${liveSum.count} samples · ${liveSum.elapsedSec}s)</span>
                            <span style="font-variant-numeric:tabular-nums;color:${(liveSum.v8DeltaMB || 0) > 10 ? '#ea580c' : 'var(--fr-ok)'};">${liveSum.fmtDelta(liveSum.v8DeltaMB, 'M V8')}${liveSum.rateMBPerMin != null ? ` · ${liveSum.fmtDelta(liveSum.rateMBPerMin, ' MB/m')}` : ''}</span>
                            <span style="font-size:10px;font-weight:500;color:var(--fr-mut);">Min ${liveSum.minUsedMB ?? '—'}M · Peak ${liveSum.maxUsedMB ?? '—'}M</span>
                        </div>
                        <div style="font-size:10px;color:var(--fr-mut);margin-top:3px;font-variant-numeric:tabular-nums;">
                            ${liveSum.changedDrivers.length
                                ? `Active Δ: ${liveSum.changedDrivers.slice(0, 5).map(d => `<b style="color:var(--fr-fg);">${esc(d.label)}</b> ${liveSum.fmtDelta(d.delta, d.unit)}`).join(' · ')}`
                                : 'Stable — 0 subsystem growth detected during watch window.'}
                        </div>
                    </div>
                    ${liveSum.sparklineSvg}
                </div>
            </div>
        ` : '';

        return `
            ${summaryCards}
            ${apiTruthBox}
            ${liveWatchHtml}
            ${growthBoxHtml}
            ${uaHtml}
            <details open style="margin:6px 0;border:1px solid var(--fr-bd);border-radius:7px;background:var(--fr-bg);overflow:hidden;">
                <summary style="cursor:pointer;padding:6px 9px;font-size:11px;font-weight:700;color:var(--fr-fg);background:var(--fr-sub);">Initial Page-Load Memory Waterfall (${diffData.waterfall.length} phases captured${diffData.peak ? ` · Peak V8: ${diffData.peak.usedMB}M used / ${diffData.peak.totalMB}M comm${diffData.peak.atSec != null ? ` @ ${diffData.peak.atSec}s` : ''}` : ''})</summary>
                <div>${wfRowsHtml}</div>
            </details>
            <div style="font-size:11px;font-weight:800;color:var(--fr-mut);margin:8px 0 4px;text-transform:uppercase;letter-spacing:0.3px;">Findings</div>
            ${reasonsHtml}
            <div style="font-size:11px;font-weight:800;color:var(--fr-mut);margin:9px 0 4px;text-transform:uppercase;letter-spacing:0.3px;">Measured Off-Heap, DuckDB &amp; Browser Resources</div>
            <div style="border:1px solid var(--fr-bd);border-radius:7px;background:var(--fr-bg);overflow:hidden;margin-bottom:8px;">${nativeRows}</div>
            <div style="font-size:11px;font-weight:800;color:var(--fr-mut);margin:9px 0 4px;text-transform:uppercase;letter-spacing:0.3px;">Measured Data Inside V8 Heap (${esc(liveHeap)} live)</div>
            <div style="border:1px solid var(--fr-bd);border-radius:7px;background:var(--fr-bg);overflow:hidden;margin-bottom:8px;">${inJsRows}</div>
            <details style="margin-bottom:6px;border:1px solid var(--fr-bd);border-radius:7px;padding:6px 9px;background:var(--fr-bg);">
                <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--fr-fg);">Parquet VFS Files (${report.parquetCache.fileCount} files · ${report.parquetCache.totalMB} MB)</summary>
                <div style="margin-top:6px;">${pqHtml}</div>
            </details>
            <details style="margin-bottom:6px;border:1px solid var(--fr-bd);border-radius:7px;padding:6px 9px;background:var(--fr-bg);">
                <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--fr-fg);">Top Cached Bar Series (${report.barsCache.keyCount} keys · ${report.barsCache.totalBars.toLocaleString()} bars · ${report.barsCache.totalMB} MB)</summary>
                <div style="margin-top:6px;">${barKeysHtml}</div>
            </details>
            <details style="margin-bottom:6px;border:1px solid var(--fr-bd);border-radius:7px;padding:6px 9px;background:var(--fr-bg);">
                <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--fr-fg);">Top LocalStorage Keys &amp; Cross-Tab IPC (${report.recorder.localStorageMB} MB · ${report.recorder.lsWrites || 0} writes / ${report.recorder.lsWriteKB || 0} KB · ${report.recorder.lsSkipped || 0} no-ops skipped)</summary>
                <div style="margin-top:6px;">${lsKeysHtml}</div>
            </details>
        `;
    }

    function collectAndTrackReport() {
        const report = window.TVMemoryDiagMath.collectMemoryReport(window, {
            duckProbe: _duckProbe,
            storageProbe: _storageProbe
        });
        if (window.TVMemoryLiveTracker && typeof window.TVMemoryLiveTracker.recordSample === 'function') {
            window.TVMemoryLiveTracker.recordSample(report, _braveTooltipInputMB);
        }
        return report;
    }

    function bindBodyInputs(onRefresh) {
        const tipInput = document.getElementById('tv-fr-brave-tooltip-mb');
        if (tipInput) {
            tipInput.onchange = () => {
                _braveTooltipInputMB = tipInput.value;
                if (onRefresh) onRefresh();
            };
        }
    }

    function render(modal, fr, ctx) {
        if (!modal || !window.TVMemoryDiagMath) return;
        const { crashHtml = '', tabsRibbonHtml = '', sizeBtnLabel = 'Size: Auto', onTabSwitch, onRefresh } = ctx || {};
        _lastRefreshFn = onRefresh || null;
        kickAsyncProbes();

        const report = collectAndTrackReport();
        const tracker = window.TVMemoryLiveTracker || null;
        const liveOn = tracker ? tracker.isLiveEnabled() : false;
        modal.classList.remove('fr-size-empty', 'fr-size-compact', 'fr-size-medium', 'fr-size-wide');
        modal.classList.add('fr-size-wide');

        modal.innerHTML = `
            <div class="fr-hd">
                <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:12.5px;flex-wrap:wrap;min-width:0;">
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                    <span>Console Logs &amp; Diagnostics — RAM Breakdown</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    <button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${esc(sizeBtnLabel)}</button>
                    <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close Diagnostics" title="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
                </div>
            </div>
            ${crashHtml}
            ${tabsRibbonHtml}
            <div style="padding:7px 11px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;flex-shrink:0;">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <button id="tv-fr-ram-refresh" type="button" class="fr-btn-pri">Refresh Breakdown</button>
                    <button id="tv-fr-ram-live-toggle" type="button" class="fr-btn-sm" style="border-color:${liveOn ? '#059669' : 'var(--fr-bds)'};color:${liveOn ? '#059669' : 'var(--fr-fg)'};font-weight:700;">Live 2s: ${liveOn ? 'ON' : 'OFF'}</button>
                    <button id="tv-fr-ram-set-t0" type="button" class="fr-btn-sm" title="Capture current state as T0 baseline for growth tracking">Set Baseline T₀</button>
                    <button id="tv-fr-ram-purge-bars" type="button" class="fr-btn-sm">Purge Inactive Caches</button>
                    <button id="tv-fr-ram-trim-logs" type="button" class="fr-btn-sm">Trim Log Refs</button>
                    <button id="tv-fr-ram-ua-probe" type="button" class="fr-btn-sm">Deep OS Probe</button>
                </div>
                <button id="tv-fr-ram-copy" type="button" class="fr-btn-sm">Copy JSON Report</button>
            </div>
            <div id="tv-fr-ram-body" class="fr-log-list">${renderBodyHtml(report)}</div>
        `;

        bindBodyInputs(onRefresh);
        if (tracker && typeof tracker.startPolling === 'function') {
            tracker.startPolling(() => {
                const bodyEl = document.getElementById('tv-fr-ram-body');
                if (!bodyEl) return;
                if (document.activeElement && document.activeElement.id === 'tv-fr-brave-tooltip-mb') return;
                const y = bodyEl.scrollTop;
                const nextRep = collectAndTrackReport();
                bodyEl.innerHTML = renderBodyHtml(nextRep);
                bodyEl.scrollTop = y;
                bindBodyInputs(onRefresh);
                const ramTab = modal.querySelector('[data-fr-view="ram"]');
                if (ramTab && nextRep.sharedV8Heap) {
                    ramTab.textContent = `RAM Breakdown (${Math.round(nextRep.sharedV8Heap.usedMB)}M)`;
                }
            }, 2000);
        }
        const liveBtn = document.getElementById('tv-fr-ram-live-toggle');
        if (liveBtn && tracker) {
            liveBtn.onclick = () => {
                tracker.setLiveEnabled(!tracker.isLiveEnabled());
                if (onRefresh) onRefresh();
            };
        }
        const refreshBtn = document.getElementById('tv-fr-ram-refresh');
        if (refreshBtn) refreshBtn.onclick = () => {
            _duckProbe = null;
            _storageProbe = null;
            kickAsyncProbes();
            if (onRefresh) onRefresh();
        };
        const setT0Btn = document.getElementById('tv-fr-ram-set-t0');
        if (setT0Btn) setT0Btn.onclick = () => {
            if (tracker && typeof tracker.reset === 'function') tracker.reset();
            if (fr && typeof fr.captureMemoryBaseline === 'function') {
                fr.captureMemoryBaseline('manual_t0');
                if (typeof fr.showToast === 'function') fr.showToast('Baseline T₀ & Live Watch reset — growth Δ tracked from now');
            }
            if (onRefresh) onRefresh();
        };
        const purgeBtn = document.getElementById('tv-fr-ram-purge-bars');
        if (purgeBtn) purgeBtn.onclick = () => {
            const res = window.TVMemoryDiagMath.runSafeMemoryRelief('purge_inactive_bars', window);
            if (fr && typeof fr.showToast === 'function') fr.showToast(`Freed ${res.removedKeys} cache keys (${res.freedBars.toLocaleString()} bars)`);
            if (fr && typeof fr.updateHUD === 'function') fr.updateHUD(fr.takeSnapshot());
            if (onRefresh) onRefresh();
        };
        const trimBtn = document.getElementById('tv-fr-ram-trim-logs');
        if (trimBtn) trimBtn.onclick = () => {
            const res = window.TVMemoryDiagMath.runSafeMemoryRelief('trim_logs', window);
            if (fr && typeof fr.showToast === 'function') fr.showToast(`Trimmed ${res.trimmedLogs} diagnostic log refs`);
            if (fr && typeof fr.updateHUD === 'function') fr.updateHUD(fr.takeSnapshot());
            if (onRefresh) onRefresh();
        };
        const uaBtn = document.getElementById('tv-fr-ram-ua-probe');
        if (uaBtn) uaBtn.onclick = () => runDeepOsProbe();
        const copyBtn = document.getElementById('tv-fr-ram-copy');
        if (copyBtn) copyBtn.onclick = async () => {
            try {
                await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
                copyBtn.textContent = 'Copied ✓';
            } catch (_) {}
        };
        modal.querySelectorAll('[data-fr-view]').forEach((btn) => {
            btn.onclick = () => { if (onTabSwitch) onTabSwitch(btn.getAttribute('data-fr-view') || 'logs'); };
        });
    }

    window.TVMemoryDiagPanel = { render, runDeepOsProbe };
})(typeof window !== 'undefined' ? window : globalThis);
