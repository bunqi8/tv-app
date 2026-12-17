/**
 * Memory & Demo-Trading RAM Breakdown Panel UI (features/diagnostics/memory_panel_ui.js)
 * Renders inside Console Logs & Diagnostics modal ('ram' tab).
 */
(function (window) {
    'use strict';

    let _uaProbeState = null;
    let _duckProbe = null;
    let _duckProbeInFlight = false;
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
        return { fg: 'var(--fr-acc)', bg: 'rgba(37,99,235,0.11)', bd: 'rgba(37,99,235,0.3)', label: 'INFO' };
    }

    function kickDuckProbe() {
        if (_duckProbeInFlight || !window.db || !window.TVMemoryDiagMath?.probeDuckDbMemoryAsync) return;
        _duckProbeInFlight = true;
        window.TVMemoryDiagMath.probeDuckDbMemoryAsync(window)
            .then((res) => {
                _duckProbe = res;
                _duckProbeInFlight = false;
                if (_lastRefreshFn && document.getElementById('tv-fr-inspector-modal')) _lastRefreshFn();
            })
            .catch(() => { _duckProbeInFlight = false; });
    }

    async function runDeepOsProbe() {
        if (!window.performance || typeof window.performance.measureUserAgentSpecificMemory !== 'function') {
            _uaProbeState = {
                ok: false,
                note: 'Chromium restricts measureUserAgentSpecificMemory() unless COOP/COEP headers are enabled. Without it, JS only sees V8 JS Heap + DuckDB SQL allocator; Blink C++, V8 CodeSpace, Emscripten WASM base (~150 MB), and GPU Skia canvas pages make up the rest of Brave Tab Tooltip.'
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
            _uaProbeState = { ok: false, note: (err && err.message) ? err.message : 'Cross-origin isolation required for full OS breakdown.' };
        }
        if (_lastRefreshFn) _lastRefreshFn();
    }

    function renderStackedBar(components) {
        const active = components.filter(c => c.estimatedMB > 0);
        const total = active.reduce((s, c) => s + c.estimatedMB, 0);
        if (!(total > 0)) return '';
        const segs = active.map((c) => {
            const pct = Math.max(1.5, Math.round((c.estimatedMB / total) * 1000) / 10);
            return `<div title="${esc(c.label)}: ${c.exact ? '' : '~'}${c.estimatedMB} MB" style="width:${pct}%;background:${c.color};height:100%;"></div>`;
        }).join('');
        return `<div style="display:flex;width:100%;height:9px;border-radius:999px;overflow:hidden;background:var(--fr-bd);gap:1px;margin:6px 0 8px;">${segs}</div>`;
    }

    function renderBodyHtml(report) {
        const liveHeap = report.sharedV8Heap ? `${report.sharedV8Heap.usedMB} MB` : 'N/A';
        const commHeap = report.sharedV8Heap ? `${report.sharedV8Heap.totalMB} MB` : 'N/A';
        const duckMB = report.replayDuck.duckBooted ? `~${report.replayDuck.duckEstMB} MB` : '0 MB';
        const ce = report.chartEngine || {};
        const d = report.demo || {};

        const summaryCards = `
            <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-bottom:8px;">
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#059669;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">V8 JS HEAP (SHARED)</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${esc(liveHeap)}</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">Committed VM: ${esc(commHeap)}</div>
                </div>
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#7c3aed;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">DUCKDB WASM WORKER</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${esc(duckMB)}</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">${report.replayDuck.duckBooted ? (report.replayDuck.duckProbeExact ? `Live SQL: ${report.replayDuck.duckLiveMB}M · ${report.parquetCache.fileCount} pq` : 'Booted (hidden off-heap)') : 'Idle / not started'}</div>
                </div>
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#2563eb;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">CHART &amp; DEMO LINES</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">${d.adapters} lines</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">${ce.renderedBars.toLocaleString()} bars · ${ce.studiesCount} studies</div>
                </div>
                <div class="fr-log-item" style="margin:0;padding:7px 9px;border-left-color:#475569;">
                    <div style="font-size:9.5px;color:var(--fr-mut);font-weight:700;">EST. BRAVE TAB TOTAL</div>
                    <div style="font-size:14px;font-weight:800;font-variant-numeric:tabular-nums;">~${report.estimatedProcessTotalMB} MB</div>
                    <div style="font-size:9.5px;color:var(--fr-mut);">V8 + WASM + Blink/Canvas C++</div>
                </div>
            </div>
        `;

        const demoBanner = d.isDemoMode ? `
            <div class="fr-log-item" style="padding:7px 10px;border-left-color:${d.openPositions >= 25 ? '#ea580c' : 'var(--fr-acc)'};background:rgba(37,99,235,0.06);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span style="font-size:11px;font-weight:700;color:var(--fr-fg);">
                        Demo / Paper Mode: ${esc(d.accountName || 'Paper')} (${esc(d.scope)}) · ${esc(report.symbol || 'Chart')}
                    </span>
                    <span style="font-size:10.5px;font-weight:700;color:var(--fr-acc);font-variant-numeric:tabular-nums;">
                        ${d.openPositions} pos · ${d.pendingOrders} ord · ${d.adapters} native chart lines
                    </span>
                </div>
                <div style="font-size:10.5px;color:var(--fr-mut);margin-top:3px;line-height:1.35;">
                    Outer window + TradingView iframe share 1 V8 Isolate (${esc(liveHeap)} live / ${esc(commHeap)} committed). Brave Tooltip shows total OS Process Private Memory (~${report.estimatedProcessTotalMB} MB est.) by adding DuckDB DedicatedWorker WASM + Blink/Skia/ChartEngine C++.
                </div>
            </div>
        ` : '';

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

        const totalShown = report.components.reduce((s, c) => s + (c.estimatedMB || 0), 0) || 1;
        const rowsHtml = report.components.map((c) => {
            const sc = sevColors(c.severity);
            const share = Math.round(((c.estimatedMB || 0) / totalShown) * 100);
            return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-bottom:1px solid var(--fr-bd);font-size:11px;">
                    <div style="display:flex;align-items:center;gap:7px;min-width:0;flex:1;">
                        <span style="width:8px;height:8px;border-radius:2px;background:${c.color};flex-shrink:0;"></span>
                        <div style="min-width:0;">
                            <div style="font-weight:700;color:var(--fr-fg);">${esc(c.label)}</div>
                            <div style="font-size:10px;color:var(--fr-mut);">${esc(c.countText)}</div>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;font-variant-numeric:tabular-nums;">
                        <span style="font-size:10px;color:var(--fr-mut);">${share}%</span>
                        <span style="font-weight:800;color:${c.estimatedMB > 0 ? 'var(--fr-fg)' : 'var(--fr-mut)'};min-width:62px;text-align:right;">${c.exact ? '' : '~'}${c.estimatedMB} MB</span>
                        <span style="padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;color:${sc.fg};background:${sc.bg};min-width:52px;text-align:center;">${sc.label}</span>
                    </div>
                </div>
            `;
        }).join('');

        const pqHtml = (report.parquetCache.topFiles || []).length ? report.parquetCache.topFiles.map((f) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:10.5px;border-bottom:1px dashed var(--fr-bd);">
                <span style="font-family:ui-monospace,monospace;color:var(--fr-fg);">${esc(f.name)}</span>
                <span style="color:var(--fr-mut);font-variant-numeric:tabular-nums;">${f.mb >= 0.1 ? `${f.mb} MB` : `${f.kb} KB`}</span>
            </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--fr-mut);">No Parquet VFS buffers mounted.</div>';

        const barKeysHtml = (report.barsCache.topKeys || []).length ? report.barsCache.topKeys.map((k) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:10.5px;border-bottom:1px dashed var(--fr-bd);">
                <span style="font-family:ui-monospace,monospace;color:var(--fr-fg);">${esc(k.key)} ${k.isActive ? '<b style="color:var(--fr-ok);">(ACTIVE)</b>' : '<span style="color:var(--fr-mut);">(inactive)</span>'}</span>
                <span style="color:var(--fr-mut);font-variant-numeric:tabular-nums;">${k.bars.toLocaleString()} bars · ~${k.mb} MB</span>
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
                uaHtml = `<div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-acc);font-size:11px;">Running browser measureUserAgentSpecificMemory()…</div>`;
            } else if (_uaProbeState.ok) {
                const items = (_uaProbeState.breakdown || []).slice(0, 6).map(b => `<li>${esc(b.scope)} (${esc(b.types)}): <b>${b.mb} MB</b></li>`).join('');
                uaHtml = `<div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-ok);font-size:11px;"><b>OS Memory Probe Total: ${_uaProbeState.totalMB} MB</b><ul style="margin:4px 0 0 16px;padding:0;">${items}</ul></div>`;
            } else {
                uaHtml = `<div class="fr-log-item" style="padding:7px 10px;border-left-color:var(--fr-mut);font-size:10.5px;color:var(--fr-mut);">${esc(_uaProbeState.note)}</div>`;
            }
        }

        return `
            ${summaryCards}
            ${demoBanner}
            ${uaHtml}
            <div style="font-size:11px;font-weight:800;color:var(--fr-mut);margin:8px 0 4px;text-transform:uppercase;letter-spacing:0.3px;">Why RAM Is Used (Live Diagnosis)</div>
            ${reasonsHtml}
            <div style="font-size:11px;font-weight:800;color:var(--fr-mut);margin:10px 0 2px;text-transform:uppercase;letter-spacing:0.3px;">Memory Breakdown By Subsystem</div>
            ${renderStackedBar(report.components)}
            <div style="border:1px solid var(--fr-bd);border-radius:7px;background:var(--fr-bg);overflow:hidden;margin-bottom:8px;">${rowsHtml}</div>
            <details style="margin-bottom:6px;border:1px solid var(--fr-bd);border-radius:7px;padding:6px 9px;background:var(--fr-bg);">
                <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--fr-fg);">Parquet VFS Files (${report.parquetCache.fileCount} files · ${report.parquetCache.totalMB} MB)</summary>
                <div style="margin-top:6px;">${pqHtml}</div>
            </details>
            <details style="margin-bottom:6px;border:1px solid var(--fr-bd);border-radius:7px;padding:6px 9px;background:var(--fr-bg);">
                <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--fr-fg);">Top Cached Bar Series (${report.barsCache.keyCount} keys · ${report.barsCache.totalBars.toLocaleString()} bars · ~${report.barsCache.totalMB} MB)</summary>
                <div style="margin-top:6px;">${barKeysHtml}</div>
            </details>
            <details style="margin-bottom:6px;border:1px solid var(--fr-bd);border-radius:7px;padding:6px 9px;background:var(--fr-bg);">
                <summary style="cursor:pointer;font-size:11px;font-weight:700;color:var(--fr-fg);">Top LocalStorage Keys (${report.recorder.localStorageMB} MB total · Preseeded: ~${report.recorder.preseededMB} MB)</summary>
                <div style="margin-top:6px;">${lsKeysHtml}</div>
            </details>
        `;
    }

    function render(modal, fr, ctx) {
        if (!modal || !window.TVMemoryDiagMath) return;
        const { crashHtml = '', tabsRibbonHtml = '', sizeBtnLabel = 'Size: Auto', onTabSwitch, onRefresh } = ctx || {};
        _lastRefreshFn = onRefresh || null;
        if (!_duckProbe && !_duckProbeInFlight && window.db) {
            kickDuckProbe();
        }
        const report = window.TVMemoryDiagMath.collectMemoryReport(window, { duckProbe: _duckProbe });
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
                    <button id="tv-fr-ram-purge-bars" type="button" class="fr-btn-sm">Purge Inactive Caches</button>
                    <button id="tv-fr-ram-trim-logs" type="button" class="fr-btn-sm">Trim Log Refs</button>
                    <button id="tv-fr-ram-ua-probe" type="button" class="fr-btn-sm">Deep OS Probe</button>
                </div>
                <button id="tv-fr-ram-copy" type="button" class="fr-btn-sm">Copy JSON Report</button>
            </div>
            <div class="fr-log-list">${renderBodyHtml(report)}</div>
        `;

        const refreshBtn = document.getElementById('tv-fr-ram-refresh');
        if (refreshBtn) refreshBtn.onclick = () => {
            _duckProbe = null;
            kickDuckProbe();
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
