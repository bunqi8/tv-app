/**
 * Lazy-Loaded FlightRecorder Inspector & Crash Autopsy Modals (features/flight_recorder_modal.js)
 */
(function (window) {
    'use strict';

    const STATE = {
        filter: 'all', // 'all' | 'error' | 'warn'
        search: '',
        wide: false,
        expandedIds: new Set(),
        consoleHint: ''
    };

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function formatClock(ts) {
        try {
            const d = new Date(ts || Date.now());
            const p = (n) => String(n).padStart(2, '0');
            return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
        } catch (_) {
            return '--:--:--';
        }
    }

    function formatReadableMessage(msg) {
        const raw = String(msg || '');
        // Try formatting trailing or inline JSON blobs cleanly if compact JSON appears inside a string
        return raw.replace(/(\{[^{}\n]{12,}\}|\[[^\[\]\n]{12,}\])/g, (m) => {
            try {
                const parsed = JSON.parse(m);
                return '\n' + JSON.stringify(parsed, null, 2);
            } catch (_) {
                return m;
            }
        });
    }

    function replayEntryToConsole(fr, entry) {
        if (!fr || !entry) return false;
        const oc = fr._origConsole || {
            error: console.error.bind(console),
            warn: console.warn.bind(console),
            log: console.log.bind(console),
            group: console.group ? console.group.bind(console) : null,
            groupEnd: console.groupEnd ? console.groupEnd.bind(console) : null
        };
        const isWarn = entry.level === 'warn' || entry.type === 'console_warn';
        const rawArgs = fr._rawArgsById && fr._rawArgsById.get(entry.id);
        const hdr = `[FlightRecorder Replay · ${formatClock(entry.time)}${entry.source ? ' · ' + entry.source : ''}]`;
        try {
            if (oc.group) oc.group(hdr);
            if (rawArgs && rawArgs.length) {
                (isWarn ? oc.warn : oc.error)(...rawArgs);
            } else {
                (isWarn ? oc.warn : oc.error)(entry.message || '');
            }
            if (entry.stack) oc.log('Captured Stack:\n' + entry.stack);
            if (oc.groupEnd) oc.groupEnd();
            return true;
        } catch (_) {
            return false;
        }
    }

    function injectStyles() {
        if (document.getElementById('tv-fr-ui-style') || !document.head) return;
        const s = document.createElement('style');
        s.id = 'tv-fr-ui-style';
        s.textContent = `
            #tv-fr-inspector-modal { --fr-bg:#ffffff; --fr-sub:#f8fafd; --fr-bd:#e0e3eb; --fr-bds:#d1d4dc; --fr-fg:#131722; --fr-mut:#6a6d78; --fr-acc:#2962ff; --fr-ok:#089981; --fr-warn:#d97706; --fr-err:#f23645; --fr-hov:rgba(148,163,184,0.10);
                position:fixed; bottom:38px; right:12px; width:440px; max-width:calc(100vw - 20px); max-height:calc(100vh - 64px); display:flex; flex-direction:column; z-index:100025;
                background:var(--fr-bg); border:1px solid var(--fr-bd); border-radius:9px; box-shadow:0 10px 30px rgba(19,23,34,0.16); color:var(--fr-fg);
                font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif; font-size:11.5px; color-scheme:light; overflow:hidden; transition:width 0.14s ease; }
            #tv-fr-inspector-modal.fr-wide { width:min(760px, calc(100vw - 24px)); }
            #tv-fr-inspector-modal[data-theme="dark"] { --fr-bg:#1e222d; --fr-sub:#181c27; --fr-bd:#2a2e39; --fr-bds:#363c4e; --fr-fg:#d1d4dc; --fr-mut:#868993; --fr-hov:rgba(148,163,184,0.09); color-scheme:dark; }
            .fr-row { display:flex; justify-content:space-between; align-items:center; padding:5px 12px; border-bottom:1px solid var(--fr-bd); font-size:11px; flex-shrink:0; }
            .fr-det summary { cursor:pointer; color:var(--fr-mut); font-size:10.5px; list-style:none; user-select:none; }
            .fr-det summary::-webkit-details-marker { display:none; }
            #tv-fr-inspector-modal button { transition:transform 0.08s ease, filter 0.12s ease, opacity 0.12s ease, border-color 0.12s ease; }
            #tv-fr-inspector-modal button:hover:not(:disabled) { filter:brightness(0.95); }
            #tv-fr-inspector-modal button:active:not(:disabled) { transform:translateY(1px) scale(0.96); }
            .fr-chip { padding:2px 8px; border-radius:999px; border:1px solid var(--fr-bds); background:transparent; color:var(--fr-mut); font-size:10.5px; font-weight:600; cursor:pointer; }
            .fr-chip.active { background:var(--fr-acc); border-color:var(--fr-acc); color:#fff; }
            .fr-log-list { overflow-y:auto; max-height:290px; border-top:1px solid var(--fr-bd); border-bottom:1px solid var(--fr-bd); background:var(--fr-bg); }
            .fr-log-item { border-bottom:1px solid var(--fr-bd); }
            .fr-log-item:last-child { border-bottom:none; }
            .fr-log-head { padding:7px 10px; cursor:pointer; display:flex; flex-direction:column; gap:3px; transition:background-color 0.12s ease; }
            .fr-log-head:hover { background:var(--fr-hov); }
            .fr-log-msg-prev { font-size:11px; line-height:1.35; color:var(--fr-fg); display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; word-break:break-word; }
            .fr-log-detail { padding:8px 10px 9px; background:var(--fr-sub); border-top:1px dashed var(--fr-bd); display:flex; flex-direction:column; gap:7px; }
            .fr-pre { margin:0; padding:7px 9px; border-radius:5px; border:1px solid var(--fr-bd); background:var(--fr-bg); color:var(--fr-fg); font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:10.5px; line-height:1.45; white-space:pre-wrap; word-break:break-word; max-height:160px; overflow:auto; }
            @media (max-width:640px) { #tv-fr-inspector-modal, #tv-fr-inspector-modal.fr-wide { left:10px; right:10px; bottom:44px; width:auto; max-width:none; } }
        `;
        document.head.appendChild(s);
    }

    function renderInspectorContents(fr, modal) {
        const current = fr.takeSnapshot();
        const uptimeMinutes = Math.floor((Date.now() - fr.startTime) / 60000);
        const counts = typeof fr.getConsoleCounts === 'function' ? fr.getConsoleCounts() : { errCount: (fr.errors || []).length, warnCount: 0 };
        const allLogs = Array.isArray(fr.errors) ? fr.errors.slice().reverse() : [];
        const q = STATE.search.trim().toLowerCase();

        const filteredLogs = allLogs.filter((entry) => {
            if (!entry) return false;
            const isWarn = entry.level === 'warn' || entry.type === 'console_warn';
            if (STATE.filter === 'error' && isWarn) return false;
            if (STATE.filter === 'warn' && !isWarn) return false;
            if (q) {
                const hay = `${entry.message || ''} ${entry.source || ''} ${entry.type || ''} ${entry.stack || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const crash = fr._pendingCrashAutopsy;
        const crashHtml = crash ? `
            <div style="padding:7px 12px;background:rgba(217,119,6,0.08);border-bottom:1px solid var(--fr-bd);font-size:11px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0;">
                <span style="font-weight:600;color:#b45309;">Unclean exit (${crash.uptimeMinutes || 0}m)</span>
                <div style="display:flex;gap:5px;">
                    <button id="tv-fr-btn-view-crash" type="button" style="background:var(--fr-acc);color:#fff;border:none;border-radius:4px;padding:2px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">Report</button>
                    <button id="tv-fr-btn-dismiss-crash" type="button" style="background:var(--fr-bg);color:var(--fr-mut);border:1px solid var(--fr-bds);border-radius:4px;padding:2px 8px;font-size:10.5px;cursor:pointer;">Dismiss</button>
                </div>
            </div>
        ` : '';

        const typeBadge = (entry) => {
            const isWarn = entry.level === 'warn' || entry.type === 'console_warn';
            const lbl = entry.type === 'uncaught_exception' ? 'EXC' : (entry.type === 'unhandled_rejection' ? 'PROMISE' : (isWarn ? 'WARN' : 'ERROR'));
            const col = isWarn ? 'var(--fr-warn)' : 'var(--fr-err)';
            const bg = isWarn ? 'rgba(217,119,6,0.13)' : 'rgba(242,54,69,0.13)';
            return `<span style="display:inline-block;padding:1px 5px;border-radius:4px;font-size:9.5px;font-weight:700;color:${col};background:${bg};border:1px solid ${col}33;">${lbl}</span>`;
        };

        const logsHtml = filteredLogs.length ? filteredLogs.map((entry, idx) => {
            const id = entry.id || ('idx_' + idx);
            const isExpanded = STATE.expandedIds.has(id);
            const cnt = Number(entry.count || 1);
            const msgFormatted = formatReadableMessage(entry.message || '');
            return `
                <div class="fr-log-item" data-log-id="${escapeHtml(id)}">
                    <div class="fr-log-head" data-toggle-id="${escapeHtml(id)}" title="Click to ${isExpanded ? 'collapse' : 'expand'} details">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                            <div style="display:flex;align-items:center;gap:5px;min-width:0;">
                                <span style="font-size:10px;color:var(--fr-mut);">${isExpanded ? '▾' : '▸'}</span>
                                ${typeBadge(entry)}
                                ${cnt > 1 ? `<span style="font-size:10px;font-weight:700;color:var(--fr-mut);">×${cnt}</span>` : ''}
                                ${entry.source ? `<span style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;color:var(--fr-acc);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(entry.source)}</span>` : ''}
                            </div>
                            <span style="font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;flex-shrink:0;">${formatClock(entry.time)}</span>
                        </div>
                        ${!isExpanded ? `<div class="fr-log-msg-prev">${escapeHtml(entry.message || '')}</div>` : ''}
                    </div>
                    ${isExpanded ? `
                        <div class="fr-log-detail">
                            <pre class="fr-pre">${escapeHtml(msgFormatted)}</pre>
                            ${entry.stack ? `<div><div style="font-size:10px;font-weight:600;color:var(--fr-mut);margin-bottom:3px;">Stack Trace</div><pre class="fr-pre" style="max-height:110px;font-size:10px;color:var(--fr-mut);">${escapeHtml(entry.stack)}</pre></div>` : ''}
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                                <span style="font-size:10px;color:var(--fr-mut);">${entry.source ? `At ${escapeHtml(entry.source)}` : 'Captured via Console'}</span>
                                <div style="display:flex;gap:5px;">
                                    <button type="button" class="fr-btn-console" data-replay-id="${escapeHtml(id)}" title="Replay this log + objects into Browser DevTools Console (press Cmd+Opt+J / F12 to view)" style="background:var(--fr-acc);color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">&gt;_ Open in Console</button>
                                    <button type="button" class="fr-btn-copy" data-copy-id="${escapeHtml(id)}" style="background:var(--fr-bg);color:var(--fr-fg);border:1px solid var(--fr-bds);border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">Copy</button>
                                </div>
                            </div>
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('') : `<div style="padding:14px 12px;text-align:center;color:var(--fr-mut);font-size:11px;">${allLogs.length ? 'No matching console warnings or errors.' : 'No console warnings or errors captured yet.'}</div>`;

        modal.classList.toggle('fr-wide', Boolean(STATE.wide));
        modal.innerHTML = `
            <div style="padding:8px 12px;border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">
                <div style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;">
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                    <span>Diagnostics &amp; Console Logs</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                    <button id="tv-fr-btn-wide" type="button" title="${STATE.wide ? 'Compact width' : 'Wide view'}" style="background:var(--fr-sub);border:1px solid var(--fr-bds);border-radius:4px;color:var(--fr-fg);font-size:10.5px;font-weight:600;cursor:pointer;padding:2px 6px;">${STATE.wide ? '⤡' : '⤢'}</button>
                    <button id="tv-fr-btn-close-inspector" type="button" style="background:none;border:none;color:var(--fr-mut);font-size:14px;cursor:pointer;padding:0 3px;">✕</button>
                </div>
            </div>
            ${crashHtml}

            <div class="fr-row"><span style="color:var(--fr-mut);">Uptime · DOM · Cache</span><b>${Math.floor(uptimeMinutes / 60)}h ${uptimeMinutes % 60}m · ${current.dom.total} DOM · ${current.cache.keys} keys</b></div>
            <div class="fr-row"><span style="color:var(--fr-mut);">JS Memory</span><b>${current.mem ? `${current.mem.usedMB} / ${current.mem.limitMB} MB (${current.mem.pctOfLimit}%)` : 'N/A'}</b></div>
            <div class="fr-row"><span style="color:var(--fr-mut);">Console Errors &amp; Warnings</span><span><b style="color:${counts.errCount ? 'var(--fr-err)' : 'var(--fr-ok)'};">${counts.errCount} err</b> · <b style="color:${counts.warnCount ? 'var(--fr-warn)' : 'var(--fr-ok)'};">${counts.warnCount} warn</b></span></div>

            <div style="padding:6px 10px;background:var(--fr-sub);display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;flex-shrink:0;">
                <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" class="fr-chip ${STATE.filter === 'all' ? 'active' : ''}" data-fr-filter="all">All (${allLogs.length})</button>
                    <button type="button" class="fr-chip ${STATE.filter === 'error' ? 'active' : ''}" data-fr-filter="error">Errors (${counts.errCount})</button>
                    <button type="button" class="fr-chip ${STATE.filter === 'warn' ? 'active' : ''}" data-fr-filter="warn">Warnings (${counts.warnCount})</button>
                </div>
                <div style="display:flex;align-items:center;gap:5px;">
                    ${allLogs.length > 0 ? `<input id="tv-fr-log-search" type="search" value="${escapeHtml(STATE.search)}" placeholder="Filter…" style="padding:2px 6px;border-radius:4px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:10.5px;width:96px;">` : ''}
                    ${allLogs.length > 0 ? `<button id="tv-fr-btn-clear-logs" type="button" style="background:var(--fr-bg);color:var(--fr-err);border:1px solid var(--fr-bds);border-radius:4px;padding:2px 7px;font-size:10.5px;font-weight:600;cursor:pointer;">Clear</button>` : ''}
                </div>
            </div>
            ${STATE.consoleHint ? `<div style="padding:5px 10px;background:rgba(41,98,255,0.10);color:var(--fr-acc);font-size:10.5px;font-weight:600;border-top:1px solid var(--fr-bd);flex-shrink:0;">${escapeHtml(STATE.consoleHint)}</div>` : ''}
            <div class="fr-log-list">${logsHtml}</div>

            <div style="padding:8px 12px;background:var(--fr-sub);display:flex;flex-direction:column;gap:7px;flex-shrink:0;">
                <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:11px;color:var(--fr-mut);user-select:none;">
                    <input type="checkbox" id="tv-fr-cb-auto-dl" ${fr.settings.autoDownloadHourly ? 'checked' : ''} style="cursor:pointer;">
                    <span>Auto-download hourly log (.json)</span>
                </label>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button id="tv-fr-btn-dl-now" type="button" style="flex:1;background:var(--fr-acc);color:#fff;border:none;border-radius:4px;padding:5px 10px;font-weight:600;font-size:11px;cursor:pointer;">Export Flight Log</button>
                    ${fr._bootState && fr._bootState.lastReport ? `<button id="tv-fr-btn-dl-slowboot" type="button" style="background:var(--fr-bg);color:var(--fr-fg);border:1px solid var(--fr-bds);border-radius:4px;padding:5px 8px;font-size:11px;cursor:pointer;">Slow-Boot Log</button>` : ''}
                </div>
                <details class="fr-det">
                    <summary>Tools ▾</summary>
                    <button id="tv-fr-btn-test-crash" type="button" style="margin-top:6px;width:100%;background:var(--fr-bg);color:var(--fr-mut);border:1px solid var(--fr-bds);border-radius:4px;padding:4px 8px;font-size:10.5px;cursor:pointer;">Preview Crash Autopsy Modal</button>
                </details>
            </div>
        `;

        document.getElementById('tv-fr-btn-close-inspector').onclick = () => fr.closeInspectorModal();
        const wideBtn = document.getElementById('tv-fr-btn-wide');
        if (wideBtn) wideBtn.onclick = () => { STATE.wide = !STATE.wide; renderInspectorContents(fr, modal); };

        const viewCrashBtn = document.getElementById('tv-fr-btn-view-crash');
        if (viewCrashBtn && crash) viewCrashBtn.onclick = () => { modal.remove(); fr.showAutopsyModal(crash); };
        const dismissCrashBtn = document.getElementById('tv-fr-btn-dismiss-crash');
        if (dismissCrashBtn) {
            dismissCrashBtn.onclick = () => {
                fr._pendingCrashAutopsy = null;
                try { localStorage.removeItem('tv_fr_last_crash_report'); } catch (_) {}
                const lbl = document.getElementById('tv-fr-hud-mini-label');
                if (lbl && lbl.textContent === 'Crash') { lbl.textContent = ''; lbl.style.display = 'none'; }
                fr.updateHUD(fr.takeSnapshot());
                renderInspectorContents(fr, modal);
            };
        }

        modal.querySelectorAll('[data-fr-filter]').forEach((btn) => {
            btn.onclick = () => {
                STATE.filter = btn.getAttribute('data-fr-filter') || 'all';
                renderInspectorContents(fr, modal);
            };
        });
        const searchEl = document.getElementById('tv-fr-log-search');
        if (searchEl) {
            searchEl.oninput = (ev) => {
                const pos = ev.target.selectionStart;
                STATE.search = ev.target.value;
                renderInspectorContents(fr, modal);
                const re = document.getElementById('tv-fr-log-search');
                if (re) { re.focus(); try { re.setSelectionRange(pos, pos); } catch (_) {} }
            };
        }
        const clearLogsBtn = document.getElementById('tv-fr-btn-clear-logs');
        if (clearLogsBtn) {
            clearLogsBtn.onclick = () => {
                STATE.expandedIds.clear();
                STATE.consoleHint = '';
                if (typeof fr.clearErrors === 'function') fr.clearErrors();
                renderInspectorContents(fr, modal);
            };
        }

        modal.querySelectorAll('[data-toggle-id]').forEach((hdr) => {
            hdr.onclick = () => {
                const id = hdr.getAttribute('data-toggle-id');
                if (STATE.expandedIds.has(id)) STATE.expandedIds.delete(id);
                else STATE.expandedIds.add(id);
                renderInspectorContents(fr, modal);
            };
        });

        modal.querySelectorAll('[data-replay-id]').forEach((btn) => {
            btn.onclick = (ev) => {
                ev.stopPropagation();
                const id = btn.getAttribute('data-replay-id');
                const entry = (fr.errors || []).find((e, i) => (e && (e.id || 'idx_' + i)) === id);
                if (replayEntryToConsole(fr, entry)) {
                    STATE.consoleHint = 'Logged to Browser Console — press ⌥⌘J (Mac) / Ctrl+Shift+J or F12 if DevTools is closed.';
                    renderInspectorContents(fr, modal);
                }
            };
        });

        modal.querySelectorAll('[data-copy-id]').forEach((btn) => {
            btn.onclick = async (ev) => {
                ev.stopPropagation();
                const id = btn.getAttribute('data-copy-id');
                const entry = (fr.errors || []).find((e, i) => (e && (e.id || 'idx_' + i)) === id);
                if (!entry) return;
                const payload = `[${(entry.level || 'error').toUpperCase()}] ${new Date(entry.time || Date.now()).toISOString()}${entry.source ? ' (' + entry.source + ')' : ''}\n${entry.message || ''}${entry.stack ? '\n\nStack:\n' + entry.stack : ''}`;
                try {
                    await navigator.clipboard.writeText(payload);
                    btn.textContent = 'Copied ✓';
                } catch (_) {}
            };
        });

        document.getElementById('tv-fr-cb-auto-dl').onchange = (e) => {
            fr.settings.autoDownloadHourly = e.target.checked;
            fr.saveSettings();
            fr.showToast(`Hourly auto-download ${fr.settings.autoDownloadHourly ? 'ENABLED' : 'DISABLED'}`);
        };
        document.getElementById('tv-fr-btn-dl-now').onclick = () => fr.exportAndDownloadLog('manual');
        const slowBootBtn = document.getElementById('tv-fr-btn-dl-slowboot');
        if (slowBootBtn) slowBootBtn.onclick = () => fr.downloadSlowBootReport(fr._bootState.lastReport);
        document.getElementById('tv-fr-btn-test-crash').onclick = () => {
            modal.remove();
            const mockSession = {
                sessionId: 'test_crash_session',
                startTime: Date.now() - 3600000 * 4,
                lastHeartbeatTime: Date.now(),
                uptimeSec: 14400
            };
            const autopsy = fr.generateAutopsyReport(mockSession, fr.timeline.length ? fr.timeline : [fr.takeSnapshot()], fr.errors);
            fr.showAutopsyModal(autopsy);
        };
    }

    window.TVFlightRecorderRenderInspectorModal = function (fr) {
        if (!fr) return;
        const existing = document.getElementById('tv-fr-inspector-modal');
        if (existing) {
            existing.remove();
            if (typeof fr._syncHudExpanded === 'function') fr._syncHudExpanded();
            return;
        }
        if (typeof window.__tvCloseOtherFloatingPopups === 'function') {
            window.__tvCloseOtherFloatingPopups('fr');
        }
        if (typeof window.__tvEnsureIframePopupOutsideClose === 'function') {
            window.__tvEnsureIframePopupOutsideClose();
        }
        injectStyles();

        const isDark = Boolean((window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function' && window.TVBottomDock.getTheme().isDark) || document.documentElement.classList.contains('theme-dark'));
        const modal = document.createElement('div');
        modal.id = 'tv-fr-inspector-modal';
        modal.setAttribute('data-theme', isDark ? 'dark' : 'light');
        modal.onclick = (e) => { if (e) e.stopPropagation(); };

        document.body.appendChild(modal);
        renderInspectorContents(fr, modal);
        if (typeof fr._syncHudExpanded === 'function') fr._syncHudExpanded();

        if (!window.__tvFrLogsListenerInstalled) {
            window.__tvFrLogsListenerInstalled = true;
            window.addEventListener('tv_fr_logs_updated', () => {
                const openModal = document.getElementById('tv-fr-inspector-modal');
                if (openModal && window.FlightRecorder) renderInspectorContents(window.FlightRecorder, openModal);
            });
        }
    };

    window.TVFlightRecorderRenderAutopsyModal = function (fr, autopsy) {
        if (!fr || !autopsy || document.getElementById('tv-fr-autopsy-modal')) return;
        const diag = autopsy.diagnosis;
        const finalMem = autopsy.finalSnapshot ? autopsy.finalSnapshot.mem : null;
        const isOOM = diag.verdict === 'OUT_OF_MEMORY_KILL';
        const accent = isOOM ? '#f23645' : '#d97706';

        const modal = document.createElement('div');
        modal.id = 'tv-fr-autopsy-modal';
        modal.style.cssText = 'position:fixed;inset:0;background:rgba(19,23,34,0.38);z-index:9999999;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;color:#131722;';
        modal.innerHTML = `
            <div style="background:#ffffff;border:1px solid #e0e3eb;border-radius:8px;box-shadow:0 12px 36px rgba(19,23,34,0.16);width:92%;max-width:560px;max-height:86vh;display:flex;flex-direction:column;overflow:hidden;font-size:12px;">
                <div style="padding:11px 14px;border-bottom:1px solid #e0e3eb;display:flex;align-items:center;justify-content:space-between;">
                    <div>
                        <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:6px;">
                            <span style="color:${accent};">!</span>
                            <span>Unclean Session Exit Report</span>
                        </div>
                        <div style="font-size:11px;color:#6a6d78;margin-top:2px;">Ended ${new Date(autopsy.crashTime).toLocaleString()} · Ran ${autopsy.uptimeMinutes}m</div>
                    </div>
                    <button id="tv-fr-btn-close-modal" type="button" style="background:none;border:none;color:#6a6d78;font-size:16px;cursor:pointer;padding:2px 6px;">✕</button>
                </div>
                <div style="padding:12px 14px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;">
                    <div style="padding:9px 11px;border-radius:6px;background:${isOOM ? '#fef2f2' : '#fffbeb'};border:1px solid ${isOOM ? '#fecaca' : '#fde68a'};">
                        <div style="font-size:10px;font-weight:700;color:${accent};text-transform:uppercase;">${escapeHtml(diag.confidence)} Confidence Verdict</div>
                        <div style="font-weight:700;font-size:13px;margin:2px 0;">${escapeHtml(diag.headline)}</div>
                        <div style="color:#4b5563;line-height:1.4;">${escapeHtml(diag.summary)}</div>
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px;font-size:11px;">
                        <div style="padding:7px 9px;background:#f8fafd;border:1px solid #e0e3eb;border-radius:5px;"><span style="color:#6a6d78;">RAM:</span> <b>${finalMem ? `${finalMem.usedMB} / ${finalMem.limitMB} MB (${finalMem.pctOfLimit}%)` : 'N/A'}</b></div>
                        <div style="padding:7px 9px;background:#f8fafd;border:1px solid #e0e3eb;border-radius:5px;"><span style="color:#6a6d78;">Uptime / DOM:</span> <b>${autopsy.uptimeMinutes}m · ${autopsy.finalSnapshot && autopsy.finalSnapshot.dom ? autopsy.finalSnapshot.dom.total : '—'} nodes</b></div>
                    </div>
                    <ul style="margin:0;padding-left:18px;font-size:11.5px;color:#374151;line-height:1.45;">
                        ${diag.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}
                    </ul>
                    ${autopsy.recentErrors.length > 0 ? `<div style="font-family:monospace;font-size:10.5px;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;border-radius:5px;padding:7px 9px;max-height:84px;overflow-y:auto;">${autopsy.recentErrors.map((err) => `<div>• [${new Date(err.time).toLocaleTimeString()}] ${escapeHtml(err.message || 'Error')}</div>`).join('')}</div>` : ''}
                </div>
                <div style="padding:10px 14px;border-top:1px solid #e0e3eb;background:#f8fafd;display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="font-size:11px;color:#6a6d78;">Saved in browser diagnostics</span>
                    <div style="display:flex;gap:6px;">
                        <button id="tv-fr-btn-download-autopsy" type="button" style="background:#2962ff;color:#fff;border:none;border-radius:4px;padding:5px 10px;font-weight:600;font-size:11px;cursor:pointer;">Download JSON (${autopsy.fullTimeline.length})</button>
                        <button id="tv-fr-btn-dismiss" type="button" style="background:#fff;color:#131722;border:1px solid #d1d4dc;border-radius:4px;padding:5px 10px;font-weight:600;font-size:11px;cursor:pointer;">Dismiss</button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(modal);
        document.getElementById('tv-fr-btn-close-modal').onclick = () => modal.remove();
        document.getElementById('tv-fr-btn-dismiss').onclick = () => {
            fr._pendingCrashAutopsy = null;
            try { localStorage.removeItem('tv_fr_last_crash_report'); } catch (_) {}
            const lbl = document.getElementById('tv-fr-hud-mini-label');
            if (lbl && lbl.textContent === 'Crash') { lbl.textContent = ''; lbl.style.display = 'none'; }
            fr.updateHUD(fr.takeSnapshot());
            modal.remove();
        };
        document.getElementById('tv-fr-btn-download-autopsy').onclick = () => {
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const timeStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
            const filename = `tv_crash_autopsy_${autopsy.sessionId}_${timeStr}.json`;
            const blob = new Blob([JSON.stringify(autopsy, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 2000);
        };
    };
})(window);
