/**
 * Lazy-Loaded Auto-Expanding Diagnostics & Console Logs Viewer (features/flight_recorder_modal.js)
 */
(function (window) {
    'use strict';

    const SOURCE_CACHE = new Map();
    const STATE = {
        filter: 'all', // 'all' | 'error' | 'warn' | 'ui'
        search: '',
        sizeMode: 'auto', // 'auto' | 'compact' | 'wide'
        expandedIds: new Set(),
        userCollapsedIds: new Set(),
        sourceVisibleIds: new Set(),
        autoExpandedLatestId: '',
        consoleHint: ''
    };

    function getCombinedUiEvents(fr) {
        try {
            if (fr && Array.isArray(fr.uiEvents)) return fr.uiEvents;
            if (window.TVDiag && typeof window.TVDiag.getEvents === 'function') return window.TVDiag.getEvents();
            const raw = JSON.parse(localStorage.getItem('tv_fr_ui_events_v1') || '[]');
            return Array.isArray(raw) ? raw : [];
        } catch (_) {
            return [];
        }
    }

    function parseSourceLoc(srcStr, stackStr) {
        const stackMatch = String(stackStr || '').match(/((?:features\/)?[^\s(/]+\.m?js):(\d+)(?::(\d+))?/i);
        const srcMatch = String(srcStr || '').match(/((?:features\/)?[^\s(/]+\.m?js):(\d+)(?::(\d+))?/i);
        if (!srcMatch && !stackMatch) return null;
        const picked = (stackMatch && (!srcMatch || (!srcMatch[1].includes('/') && stackMatch[1].includes('/')))) ? stackMatch : (srcMatch || stackMatch);
        return { file: picked[1], line: Number(picked[2]), col: Number(picked[3] || 0) };
    }

    function resolveManifestRelPath(filePath, base) {
        const clean = String(filePath || '').replace(/^\/+/, '');
        if (!clean || clean.includes('/')) return clean;
        try {
            const snap = JSON.parse(localStorage.getItem('tv_asset_manifest_snap_v1::' + base) || 'null');
            const files = snap && snap.files;
            if (files && typeof files === 'object') {
                if (files[clean]) return clean;
                if (files[`features/${clean}`]) return `features/${clean}`;
            }
        } catch (_) {}
        return clean;
    }

    async function readScriptFromIdbCache(relPath, base) {
        if (typeof indexedDB === 'undefined') return null;
        try {
            const snap = JSON.parse(localStorage.getItem('tv_asset_manifest_snap_v1::' + base) || 'null');
            const sha = snap && snap.files && snap.files[relPath];
            if (!sha) return null;
            const db = await new Promise((resolve) => {
                const req = indexedDB.open('tv_asset_cache_v1', 1);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = req.onblocked = () => resolve(null);
            });
            if (!db || !db.objectStoreNames.contains('scripts')) return null;
            const hit = await new Promise((resolve) => {
                const tx = db.transaction('scripts', 'readonly');
                const getReq = tx.objectStore('scripts').get(`${relPath}@${sha}`);
                getReq.onsuccess = () => resolve(getReq.result || null);
                getReq.onerror = () => resolve(null);
            });
            return (hit && typeof hit.code === 'string' && hit.code.length > 0) ? hit.code : null;
        } catch (_) {
            return null;
        }
    }

    async function fetchSourceSnippet(loc) {
        if (!loc || !loc.file || !Number.isFinite(loc.line)) return null;
        const base = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
        const relFile = resolveManifestRelPath(loc.file, base);
        let text = SOURCE_CACHE.get(relFile);
        if (text === undefined) {
            text = await readScriptFromIdbCache(relFile, base);
            if (text === null) {
                const candidates = relFile.includes('/') ? [`${base}${relFile}`] : [`${base}${relFile}`, `${base}features/${relFile}`];
                for (const u of candidates) {
                    try {
                        const res = await fetch(u, { _tvFrSilent: true });
                        if (res && res.ok) {
                            text = await res.text();
                            break;
                        }
                    } catch (_) {}
                }
            }
            SOURCE_CACHE.set(relFile, text);
        }
        if (!text) return null;
        const lines = text.split('\n');
        const idx = Math.max(0, Math.min(lines.length - 1, loc.line - 1));
        const start = Math.max(0, idx - 4);
        const end = Math.min(lines.length, idx + 5);
        return {
            file: relFile,
            line: loc.line,
            slice: lines.slice(start, end).map((txt, i) => ({ num: start + i + 1, txt, hit: (start + i + 1) === loc.line }))
        };
    }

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

    function computeAutoSizeClass(logs) {
        if (STATE.sizeMode === 'compact') return 'fr-size-compact';
        if (STATE.sizeMode === 'wide') return 'fr-size-wide';
        if (!logs.length) return 'fr-size-empty';
        if (STATE.expandedIds.size >= 1) return 'fr-size-wide';
        return 'fr-size-medium';
    }

    function injectStyles() {
        if (document.getElementById('tv-fr-ui-style') || !document.head) return;
        const s = document.createElement('style');
        s.id = 'tv-fr-ui-style';
        s.textContent = `
            #tv-fr-inspector-modal {
                --fr-bg:#ffffff; --fr-sub:#f8fafc; --fr-card:#f1f5f9; --fr-bd:#e2e8f0; --fr-bds:#cbd5e1;
                --fr-fg:#0f172a; --fr-mut:#64748b; --fr-acc:#2563eb; --fr-ok:#059669; --fr-warn:#d97706; --fr-err:#dc2626;
                --fr-hov:rgba(148,163,184,0.10);
                position:fixed; bottom:38px; right:12px;
                width:370px; max-width:calc(100vw - 16px); max-height:calc(100dvh - 58px);
                display:flex; flex-direction:column; z-index:100025;
                background:var(--fr-bg); border:1px solid var(--fr-bd); border-radius:10px;
                box-shadow:0 14px 36px rgba(15,23,42,0.20); color:var(--fr-fg);
                font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif; font-size:11.5px; color-scheme:light;
                overflow:hidden; transition:width 0.16s ease, max-height 0.16s ease;
            }
            .fr-hd { position:sticky; top:0; z-index:6; background:var(--fr-bg); display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px 8px 12px; border-bottom:1px solid var(--fr-bd); flex-shrink:0; }
            #tv-fr-inspector-modal.fr-size-empty { width:370px; }
            #tv-fr-inspector-modal.fr-size-compact { width:440px; }
            #tv-fr-inspector-modal.fr-size-medium { width:clamp(500px, 58vw, 720px); }
            #tv-fr-inspector-modal.fr-size-wide { width:clamp(680px, 78vw, 980px); }
            #tv-fr-inspector-modal[data-theme="dark"] {
                --fr-bg:#131722; --fr-sub:#1e222d; --fr-card:#242937; --fr-bd:#2a2e39; --fr-bds:#363c4e;
                --fr-fg:#e2e8f0; --fr-mut:#94a3b8; --fr-acc:#60a5fa; --fr-ok:#34d399; --fr-warn:#fbbf24; --fr-err:#f87171;
                --fr-hov:rgba(148,163,184,0.09); color-scheme:dark;
            }
            .fr-row { display:flex; justify-content:space-between; align-items:center; padding:6px 12px; border-bottom:1px solid var(--fr-bd); font-size:11px; flex-shrink:0; }
            .fr-vitals-ribbon { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:6px 12px; border-bottom:1px solid var(--fr-bd); background:var(--fr-sub); font-size:11px; flex-wrap:wrap; flex-shrink:0; }
            .fr-det summary { cursor:pointer; color:var(--fr-mut); font-size:10.5px; list-style:none; user-select:none; }
            .fr-det summary::-webkit-details-marker { display:none; }
            #tv-fr-inspector-modal button { transition:transform 0.08s ease, filter 0.12s ease, opacity 0.12s ease, border-color 0.12s ease, background-color 0.12s ease; }
            #tv-fr-inspector-modal button:hover:not(:disabled) { filter:brightness(0.95); }
            #tv-fr-inspector-modal button:active:not(:disabled) { transform:translateY(1px) scale(0.96); }
            .fr-btn-sm { background:var(--fr-bg); color:var(--fr-fg); border:1px solid var(--fr-bds); border-radius:5px; padding:3px 8px; font-size:10.5px; font-weight:600; cursor:pointer; white-space:nowrap; }
            .fr-btn-pri { background:var(--fr-acc); color:#fff; border:none; border-radius:5px; padding:3px 9px; font-size:10.5px; font-weight:600; cursor:pointer; white-space:nowrap; }
            .fr-chip { padding:3px 9px; border-radius:999px; border:1px solid var(--fr-bds); background:transparent; color:var(--fr-mut); font-size:10.5px; font-weight:600; cursor:pointer; white-space:nowrap; }
            .fr-chip.active { background:var(--fr-acc); border-color:var(--fr-acc); color:#fff; }
            .fr-log-list { flex:1 1 auto; min-height:110px; max-height:56vh; overflow-y:auto; background:var(--fr-bg); }
            #tv-fr-inspector-modal.fr-size-wide .fr-log-list { max-height:64vh; }
            .fr-log-item { border-bottom:1px solid var(--fr-bd); border-left:3px solid transparent; }
            .fr-log-item.is-err { border-left-color:var(--fr-err); }
            .fr-log-item.is-warn { border-left-color:var(--fr-warn); }
            .fr-log-item.is-ui { border-left-color:var(--fr-acc); }
            .fr-log-item:last-child { border-bottom:none; }
            .fr-log-head { padding:5px 10px; cursor:pointer; display:flex; align-items:center; gap:6px; min-height:26px; transition:background-color 0.12s ease; }
            .fr-log-head:hover { background:var(--fr-hov); }
            .fr-log-msg-prev { font-size:11px; line-height:1.25; color:var(--fr-fg); flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .fr-log-detail { padding:8px 11px 10px; background:var(--fr-sub); border-top:1px dashed var(--fr-bd); display:flex; flex-direction:column; gap:7px; }
            .fr-pre { margin:0; padding:8px 10px; border-radius:6px; border:1px solid var(--fr-bd); background:var(--fr-bg); color:var(--fr-fg); font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:11px; line-height:1.45; white-space:pre-wrap; word-break:break-word; max-height:220px; overflow:auto; }
            @media (max-width:680px) {
                #tv-fr-inspector-modal, #tv-fr-inspector-modal.fr-size-empty, #tv-fr-inspector-modal.fr-size-compact,
                #tv-fr-inspector-modal.fr-size-medium, #tv-fr-inspector-modal.fr-size-wide {
                    left:8px; right:8px; top:auto; bottom:44px; width:auto; max-width:none; max-height:calc(100dvh - 58px);
                }
            }
        `;
        document.head.appendChild(s);
    }

    function syncDefaultExpanded(allLogs) {
        if (!allLogs.length) return;
        // Auto-expand latest log (or all if <=2) unless user explicitly collapsed it
        const targets = allLogs.length <= 2 ? allLogs : [allLogs[0]];
        for (const entry of targets) {
            const id = entry && entry.id;
            if (id && !STATE.userCollapsedIds.has(id) && STATE.autoExpandedLatestId !== id) {
                STATE.expandedIds.add(id);
            }
        }
        if (allLogs[0] && allLogs[0].id) STATE.autoExpandedLatestId = allLogs[0].id;
    }

    function renderInspectorContents(fr, modal) {
        const current = fr.takeSnapshot();
        const uptimeMinutes = Math.floor((Date.now() - fr.startTime) / 60000);
        const counts = typeof fr.getConsoleCounts === 'function'
            ? fr.getConsoleCounts()
            : { errCount: (fr.errors || []).length, warnCount: 0 };
        const uiList = getCombinedUiEvents(fr);
        const uiCount = uiList.length;
        const rawErrWarn = Array.isArray(fr.errors) ? fr.errors : [];
        const allLogs = rawErrWarn.concat(uiList).filter(Boolean).sort((a, b) => Number(b.time || 0) - Number(a.time || 0));

        const q = STATE.search.trim().toLowerCase();
        const filteredLogs = allLogs.filter((entry) => {
            if (!entry) return false;
            const isUi = entry.type === 'ui_event' || entry.level === 'ui';
            const isWarn = !isUi && (entry.level === 'warn' || entry.type === 'console_warn');
            if (STATE.filter === 'ui' && !isUi) return false;
            if (STATE.filter === 'error' && (isWarn || isUi)) return false;
            if (STATE.filter === 'warn' && !isWarn) return false;
            if (q) {
                const hay = `${entry.message || ''} ${entry.category || ''} ${entry.source || ''} ${entry.type || ''} ${entry.meta ? JSON.stringify(entry.meta) : ''} ${entry.stack || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const sizeCls = computeAutoSizeClass(allLogs);
        modal.classList.remove('fr-size-empty', 'fr-size-compact', 'fr-size-medium', 'fr-size-wide');
        modal.classList.add(sizeCls);

        const crash = fr._pendingCrashAutopsy;
        const crashHtml = crash ? `
            <div style="padding:7px 12px;background:rgba(217,119,6,0.08);border-bottom:1px solid var(--fr-bd);font-size:11px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0;">
                <span style="font-weight:600;color:#b45309;">Unclean exit (${crash.uptimeMinutes || 0}m)</span>
                <div style="display:flex;gap:5px;">
                    <button id="tv-fr-btn-view-crash" type="button" class="fr-btn-pri">Report</button>
                    <button id="tv-fr-btn-dismiss-crash" type="button" class="fr-btn-sm">Dismiss</button>
                </div>
            </div>
        ` : '';

        const typeBadge = (entry) => {
            if (entry.type === 'ui_event' || entry.level === 'ui') {
                const tag = String(entry.category || 'UI').toUpperCase().slice(0, 6);
                return `<span style="display:inline-block;padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;flex-shrink:0;color:var(--fr-acc);background:rgba(37,99,235,0.12);border:1px solid rgba(37,99,235,0.28);">${escapeHtml(tag)}</span>`;
            }
            const isWarn = entry.level === 'warn' || entry.type === 'console_warn';
            const lblMap = { uncaught_exception: 'EX', unhandled_rejection: 'PROMISE', network_error: 'NET', http_error: 'HTTP', ws_error: 'WS', resource_error: 'ASSET', console_warn: 'WARN', console_error: 'ERR' };
            const lbl = lblMap[entry.type] || (isWarn ? 'WARN' : 'ERR');
            const col = isWarn ? 'var(--fr-warn)' : 'var(--fr-err)';
            const bg = isWarn ? 'rgba(217,119,6,0.13)' : 'rgba(220,38,38,0.13)';
            return `<span style="display:inline-block;padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;flex-shrink:0;color:${col};background:${bg};border:1px solid ${col}33;">${lbl}</span>`;
        };

        const sizeBtnLabel = STATE.sizeMode === 'auto'
            ? 'Size: Auto'
            : (STATE.sizeMode === 'wide' ? 'Size: Wide' : 'Size: Compact');

        // When zero logs exist, show sleek compact Diagnostics card without empty toolbar clutter
        if (allLogs.length === 0) {
            modal.innerHTML = `
                <div class="fr-hd">
                    <div style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;">
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                        <span>Diagnostics</span>
                    </div>
                    <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close Diagnostics" title="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
                </div>
                ${crashHtml}
                <div class="fr-row"><span style="color:var(--fr-mut);">Session Uptime</span><b>${Math.floor(uptimeMinutes / 60)}h ${uptimeMinutes % 60}m</b></div>
                <div class="fr-row"><span style="color:var(--fr-mut);">JS Memory</span><b>${current.mem ? `${current.mem.usedMB} / ${current.mem.limitMB} MB (${current.mem.pctOfLimit}%)` : 'N/A'}</b></div>
                <div class="fr-row"><span style="color:var(--fr-mut);">DOM · Cache</span><b>${current.dom.total} nodes · ${current.cache.keys} keys</b></div>
                <div class="fr-row" style="background:rgba(5,150,105,0.06);">
                    <span style="color:var(--fr-mut);">Console Status</span>
                    <b style="color:var(--fr-ok);">Clean · 0 errors, 0 warnings</b>
                </div>
                <div style="padding:9px 12px;background:var(--fr-sub);display:flex;flex-direction:column;gap:8px;flex-shrink:0;">
                    <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:11px;color:var(--fr-mut);user-select:none;">
                        <input type="checkbox" id="tv-fr-cb-auto-dl" ${fr.settings.autoDownloadHourly ? 'checked' : ''} style="cursor:pointer;">
                        <span>Auto-download hourly log (.json)</span>
                    </label>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button id="tv-fr-btn-dl-now" type="button" class="fr-btn-pri" style="flex:1;padding:5px 10px;font-size:11px;">Export Flight Log</button>
                        ${fr._bootState && fr._bootState.lastReport ? `<button id="tv-fr-btn-dl-slowboot" type="button" class="fr-btn-sm" style="padding:5px 8px;font-size:11px;">Slow-Boot Log</button>` : ''}
                    </div>
                    <details class="fr-det">
                        <summary>Tools ▾</summary>
                        <button id="tv-fr-btn-test-crash" type="button" class="fr-btn-sm" style="margin-top:6px;width:100%;">Preview Crash Autopsy Modal</button>
                    </details>
                </div>
            `;
        } else {
            const anyCollapsed = filteredLogs.some((e, i) => !STATE.expandedIds.has(e.id || 'idx_' + i));
            const logsHtml = filteredLogs.length ? filteredLogs.map((entry, idx) => {
                const id = entry.id || ('idx_' + idx);
                const isUi = entry.type === 'ui_event' || entry.level === 'ui';
                const isWarn = !isUi && (entry.level === 'warn' || entry.type === 'console_warn');
                const isExpanded = STATE.expandedIds.has(id);
                const cnt = Number(entry.count || 1);
                const metaStr = (isUi && entry.meta && Object.keys(entry.meta).length) ? JSON.stringify(entry.meta, null, 2) : '';
                const msgFormatted = isUi ? `${entry.message || ''}${metaStr ? '\n' + metaStr : ''}` : formatReadableMessage(entry.message || '');
                const singleMsg = isUi
                    ? `${entry.message || ''}${metaStr ? ' · ' + JSON.stringify(entry.meta) : ''}`.replace(/\s+/g, ' ')
                    : String(entry.message || '').replace(/\s+/g, ' ');
                const timeSpan = (entry.firstTime && cnt > 1) ? `${formatClock(entry.firstTime)} → ${formatClock(entry.time)}` : formatClock(entry.time);
                return `
                    <div class="fr-log-item ${isUi ? 'is-ui' : (isWarn ? 'is-warn' : 'is-err')}" data-log-id="${escapeHtml(id)}">
                        <div class="fr-log-head" data-toggle-id="${escapeHtml(id)}" title="Click to ${isExpanded ? 'collapse' : 'expand'} details">
                            <span style="font-size:10px;color:var(--fr-mut);flex-shrink:0;">${isExpanded ? '▾' : '▸'}</span>
                            ${typeBadge(entry)}
                            ${cnt > 1 ? `<span style="font-size:9.5px;font-weight:800;color:var(--fr-mut);background:var(--fr-card);padding:0 5px;border-radius:4px;flex-shrink:0;">×${cnt}</span>` : ''}
                            <span class="fr-log-msg-prev">${escapeHtml(singleMsg)}</span>
                            ${entry.source ? `<span style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;color:var(--fr-acc);max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0;">${escapeHtml(entry.source)}</span>` : ''}
                            <span style="font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;flex-shrink:0;">${timeSpan}</span>
                        </div>
                        ${isExpanded ? `
                            <div class="fr-log-detail">
                                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                    <span style="font-size:10px;color:var(--fr-mut);">${cnt > 1 ? `Grouped <b>×${cnt}</b> (${timeSpan})` : `Logged at ${timeSpan}`}${entry.source ? ` · <code>${escapeHtml(entry.source)}</code>` : ''}</span>
                                    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                                        ${parseSourceLoc(entry.source, entry.stack) ? `<button type="button" class="fr-btn-sm" data-code-id="${escapeHtml(id)}" title="Show exact source code lines">${STATE.sourceVisibleIds.has(id) ? 'Hide Code' : '{ } Code'}</button>` : ''}
                                        <button type="button" class="fr-btn-pri" data-replay-id="${escapeHtml(id)}" title="Print log into Browser DevTools Console" style="padding:2px 7px;font-size:10px;">Print to DevTools</button>
                                        <button type="button" class="fr-btn-sm" data-copy-id="${escapeHtml(id)}" style="padding:2px 7px;font-size:10px;">Copy</button>
                                    </div>
                                </div>
                                <pre class="fr-pre">${escapeHtml(msgFormatted)}</pre>
                                ${STATE.sourceVisibleIds.has(id) ? `<div class="fr-code-slot" data-code-slot="${escapeHtml(id)}" style="font-size:10.5px;color:var(--fr-mut);">Loading source…</div>` : ''}
                                ${entry.stack ? `<div><div style="font-size:10px;font-weight:600;color:var(--fr-mut);margin-bottom:3px;">Stack Trace</div><pre class="fr-pre" style="max-height:130px;font-size:10.5px;color:var(--fr-mut);">${escapeHtml(entry.stack)}</pre></div>` : ''}
                            </div>
                        ` : ''}
                    </div>
                `;
            }).join('') : `<div style="padding:18px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No logs match current filter/search.</div>`;

            modal.innerHTML = `
                <div class="fr-hd">
                    <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:12.5px;flex-wrap:wrap;min-width:0;">
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                        <span>Console Logs &amp; Diagnostics</span>
                        ${counts.errCount > 0 ? `<span style="padding:1px 6px;border-radius:999px;font-size:10px;color:var(--fr-err);background:rgba(220,38,38,0.12);">${counts.errCount} err</span>` : ''}
                        ${counts.warnCount > 0 ? `<span style="padding:1px 6px;border-radius:999px;font-size:10px;color:var(--fr-warn);background:rgba(217,119,6,0.12);">${counts.warnCount} warn</span>` : ''}
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                        <button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm" title="Cycle panel width (Auto adapts to log volume &amp; length)">${sizeBtnLabel}</button>
                        <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close Diagnostics" title="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
                    </div>
                </div>
                ${crashHtml}

                <div class="fr-vitals-ribbon">
                    <span style="color:var(--fr-mut);">Up <b>${Math.floor(uptimeMinutes / 60)}h ${uptimeMinutes % 60}m</b> · RAM <b>${current.mem ? `${current.mem.usedMB}/${current.mem.limitMB}MB (${current.mem.pctOfLimit}%)` : 'N/A'}</b> · DOM <b>${current.dom.total}</b> · Cache <b>${current.cache.keys}k</b></span>
                </div>

                <div style="padding:7px 11px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <button type="button" class="fr-chip ${STATE.filter === 'all' ? 'active' : ''}" data-fr-filter="all">All (${counts.errCount + counts.warnCount + uiCount})</button>
                        <button type="button" class="fr-chip ${STATE.filter === 'ui' ? 'active' : ''}" data-fr-filter="ui">UI Events (${uiCount})</button>
                        <button type="button" class="fr-chip ${STATE.filter === 'error' ? 'active' : ''}" data-fr-filter="error">Errors (${counts.errCount})</button>
                        <button type="button" class="fr-chip ${STATE.filter === 'warn' ? 'active' : ''}" data-fr-filter="warn">Warnings (${counts.warnCount})</button>
                    </div>
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <input id="tv-fr-log-search" type="search" value="${escapeHtml(STATE.search)}" placeholder="Search message, file…" style="padding:3px 7px;border-radius:5px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11px;min-width:130px;">
                        <button id="tv-fr-btn-expand-all" type="button" class="fr-btn-sm">${anyCollapsed ? 'Expand All' : 'Collapse All'}</button>
                        <button id="tv-fr-btn-copy-all" type="button" class="fr-btn-sm">Copy All</button>
                        <button id="tv-fr-btn-clear-logs" type="button" class="fr-btn-sm" style="color:var(--fr-err);">Clear</button>
                    </div>
                </div>
                ${STATE.consoleHint ? `<div style="padding:5px 11px;background:rgba(37,99,235,0.10);color:var(--fr-acc);font-size:10.5px;font-weight:600;border-bottom:1px solid var(--fr-bd);flex-shrink:0;">${escapeHtml(STATE.consoleHint)}</div>` : ''}
                <div class="fr-log-list">${logsHtml}</div>

                <div style="padding:7px 12px;background:var(--fr-sub);border-top:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:10.5px;color:var(--fr-mut);user-select:none;">
                        <input type="checkbox" id="tv-fr-cb-auto-dl" ${fr.settings.autoDownloadHourly ? 'checked' : ''} style="cursor:pointer;">
                        <span>Hourly auto-export</span>
                    </label>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <button id="tv-fr-btn-test-crash" type="button" class="fr-btn-sm" style="color:var(--fr-mut);">Crash Preview</button>
                        ${fr._bootState && fr._bootState.lastReport ? `<button id="tv-fr-btn-dl-slowboot" type="button" class="fr-btn-sm">Slow-Boot Log</button>` : ''}
                        <button id="tv-fr-btn-dl-now" type="button" class="fr-btn-pri">Export Flight Log</button>
                    </div>
                </div>
            `;
        }

        document.getElementById('tv-fr-btn-close-inspector').onclick = () => fr.closeInspectorModal();
        const sizeBtn = document.getElementById('tv-fr-btn-size-mode');
        if (sizeBtn) {
            sizeBtn.onclick = () => {
                const order = ['auto', 'wide', 'compact'];
                STATE.sizeMode = order[(order.indexOf(STATE.sizeMode) + 1) % order.length];
                renderInspectorContents(fr, modal);
            };
        }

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
        const expandAllBtn = document.getElementById('tv-fr-btn-expand-all');
        if (expandAllBtn) {
            expandAllBtn.onclick = () => {
                const anyCollapsed = filteredLogs.some((e, i) => !STATE.expandedIds.has(e.id || 'idx_' + i));
                if (anyCollapsed) {
                    filteredLogs.forEach((e, i) => {
                        const id = e.id || 'idx_' + i;
                        STATE.expandedIds.add(id);
                        STATE.userCollapsedIds.delete(id);
                    });
                } else {
                    filteredLogs.forEach((e, i) => {
                        const id = e.id || 'idx_' + i;
                        STATE.expandedIds.delete(id);
                        STATE.userCollapsedIds.add(id);
                    });
                }
                renderInspectorContents(fr, modal);
            };
        }
        const copyAllBtn = document.getElementById('tv-fr-btn-copy-all');
        if (copyAllBtn) {
            copyAllBtn.onclick = async () => {
                const txt = filteredLogs.map((e) => {
                    const isUi = e.type === 'ui_event' || e.level === 'ui';
                    const body = isUi ? `${e.message || ''}${e.meta ? '\n' + JSON.stringify(e.meta, null, 2) : ''}` : `${e.message || ''}${e.stack ? '\n' + e.stack : ''}`;
                    return `[${(e.level || 'error').toUpperCase()}] ${new Date(e.time || Date.now()).toISOString()}${e.source ? ' (' + e.source + ')' : ''}\n${body}`;
                }).join('\n\n---\n\n');
                try {
                    await navigator.clipboard.writeText(txt);
                    copyAllBtn.textContent = 'Copied All ✓';
                } catch (_) {}
            };
        }
        const clearLogsBtn = document.getElementById('tv-fr-btn-clear-logs');
        if (clearLogsBtn) {
            clearLogsBtn.onclick = () => {
                STATE.expandedIds.clear();
                STATE.userCollapsedIds.clear();
                STATE.autoExpandedLatestId = '';
                STATE.consoleHint = '';
                if (typeof fr.clearErrors === 'function') fr.clearErrors();
                if (Array.isArray(fr.uiEvents)) fr.uiEvents = [];
                try { localStorage.removeItem('tv_fr_ui_events_v1'); } catch (_) {}
                renderInspectorContents(fr, modal);
            };
        }

        modal.querySelectorAll('[data-toggle-id]').forEach((hdr) => {
            hdr.onclick = () => {
                const id = hdr.getAttribute('data-toggle-id');
                if (STATE.expandedIds.has(id)) {
                    STATE.expandedIds.delete(id);
                    STATE.userCollapsedIds.add(id);
                } else {
                    STATE.expandedIds.add(id);
                    STATE.userCollapsedIds.delete(id);
                }
                renderInspectorContents(fr, modal);
            };
        });

        modal.querySelectorAll('[data-code-id]').forEach((btn) => {
            btn.onclick = (ev) => {
                ev.stopPropagation();
                const id = btn.getAttribute('data-code-id');
                if (STATE.sourceVisibleIds.has(id)) {
                    STATE.sourceVisibleIds.delete(id);
                } else {
                    STATE.sourceVisibleIds.add(id);
                    STATE.expandedIds.add(id);
                    STATE.userCollapsedIds.delete(id);
                }
                renderInspectorContents(fr, modal);
            };
        });

        modal.querySelectorAll('[data-code-slot]').forEach(async (slot) => {
            const id = slot.getAttribute('data-code-slot');
            const entry = (fr.errors || []).find((e, i) => (e && (e.id || 'idx_' + i)) === id);
            const loc = entry && parseSourceLoc(entry.source, entry.stack);
            const snip = await fetchSourceSnippet(loc);
            if (!document.body.contains(slot)) return;
            if (!snip) {
                slot.textContent = `Source snippet unavailable for ${loc ? loc.file : 'script'}.`;
                return;
            }
            const linesHtml = snip.slice.map((row) =>
                `<div style="padding:1px 6px;${row.hit ? 'background:rgba(245,158,11,0.22);font-weight:700;' : ''}">${row.hit ? '▶ ' : '  '}<span style="color:var(--fr-mut);user-select:none;">${String(row.num).padStart(4, ' ')} | </span>${escapeHtml(row.txt)}</div>`
            ).join('');
            slot.innerHTML = `<div style="font-size:10px;font-weight:600;color:var(--fr-mut);margin-bottom:3px;">Source: ${escapeHtml(snip.file)}:${snip.line}</div><pre class="fr-pre" style="max-height:150px;padding:4px 2px;">${linesHtml}</pre>`;
        });

        modal.querySelectorAll('[data-replay-id]').forEach((btn) => {
            btn.onclick = (ev) => {
                ev.stopPropagation();
                const id = btn.getAttribute('data-replay-id');
                const entry = (fr.errors || []).find((e, i) => (e && (e.id || 'idx_' + i)) === id);
                if (replayEntryToConsole(fr, entry)) {
                    STATE.consoleHint = 'Printed to Browser Console (web pages cannot force DevTools open — press ⌥⌘J / Ctrl+Shift+J / F12 to view, or click { } Code to view the line here).';
                    renderInspectorContents(fr, modal);
                }
            };
        });

        modal.querySelectorAll('[data-copy-id]').forEach((btn) => {
            btn.onclick = async (ev) => {
                ev.stopPropagation();
                const id = btn.getAttribute('data-copy-id');
                const entry = (fr.errors || []).concat(getCombinedUiEvents(fr)).find((e, i) => e && (e.id || 'idx_' + i) === id);
                if (!entry) return;
                const isUi = entry.type === 'ui_event' || entry.level === 'ui';
                const payload = isUi
                    ? `[UI ${String(entry.category || '').toUpperCase()}] ${new Date(entry.time || Date.now()).toISOString()}\n${entry.message || ''}\n${entry.meta ? JSON.stringify(entry.meta, null, 2) : ''}`
                    : `[${(entry.level || 'error').toUpperCase()}] ${new Date(entry.time || Date.now()).toISOString()}${entry.source ? ' (' + entry.source + ')' : ''}\n${entry.message || ''}${entry.stack ? '\n\nStack:\n' + entry.stack : ''}`;
                try {
                    await navigator.clipboard.writeText(payload);
                    btn.textContent = 'Copied ✓';
                } catch (_) {}
            };
        });

        const autoDlCb = document.getElementById('tv-fr-cb-auto-dl');
        if (autoDlCb) {
            autoDlCb.onchange = (e) => {
                fr.settings.autoDownloadHourly = e.target.checked;
                fr.saveSettings();
                fr.showToast(`Hourly auto-download ${fr.settings.autoDownloadHourly ? 'ENABLED' : 'DISABLED'}`);
            };
        }
        const dlNowBtn = document.getElementById('tv-fr-btn-dl-now');
        if (dlNowBtn) dlNowBtn.onclick = () => fr.exportAndDownloadLog('manual');
        const slowBootBtn = document.getElementById('tv-fr-btn-dl-slowboot');
        if (slowBootBtn) slowBootBtn.onclick = () => fr.downloadSlowBootReport(fr._bootState.lastReport);
        const testCrashBtn = document.getElementById('tv-fr-btn-test-crash');
        if (testCrashBtn) {
            testCrashBtn.onclick = () => {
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
    };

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

    window.TVFlightRecorderAnalyzeTelemetry = function (timeline, errors) {
        if (!timeline || timeline.length === 0) {
            return { verdict: 'UNKNOWN_TERMINATION', confidence: 'Low', headline: 'Insufficient telemetry data captured before termination.', evidence: [] };
        }
        const evidence = [];
        const last = timeline[timeline.length - 1];
        const first = timeline[0];
        let isOOM = false, isDOMLeak = false, isErrorStorm = false;
        if (last && last.mem) {
            const finalMB = last.mem.usedMB, limitMB = last.mem.limitMB, pct = last.mem.pctOfLimit;
            evidence.push(`Final V8 Heap Used: ${finalMB} MB / ${limitMB} MB (${pct}% of browser ceiling).`);
            if (first && first.mem) {
                const startMB = first.mem.usedMB;
                const durationHours = Math.max((last.t - first.t) / 3600000, 0.05);
                const growthMB = Math.round((finalMB - startMB) * 10) / 10;
                const growthStr = `${growthMB >= 0 ? '+' : ''}${growthMB}`;
                const rateMBPerHour = Math.round((growthMB / durationHours) * 10) / 10;
                evidence.push(`Memory Growth: Started at ${startMB} MB, climbed to ${finalMB} MB (${growthStr} MB at ${rateMBPerHour} MB/hour).`);
                if (pct >= 88 || finalMB > 1800 || (pct >= 80 && rateMBPerHour > 150)) isOOM = true;
            } else if (pct >= 88 || finalMB > 1800) isOOM = true;
        }
        if (last && last.dom) {
            evidence.push(`DOM Elements at death: ${last.dom.total} nodes (${last.dom.canvases} canvases, ${last.dom.iframes} iframes).`);
            if (first && first.dom && (last.dom.total - first.dom.total > 5000)) {
                isDOMLeak = true;
                evidence.push(`DOM Node Explosion: Grew by +${last.dom.total - first.dom.total} nodes during session.`);
            }
        }
        if (last && last.cache) {
            evidence.push(`Chart Bar Cache: ${last.cache.keys} cached symbol keys, ~${last.cache.bars} historical bars in memory.`);
        }
        const recentErrors = (errors || []).filter((e) => e.time >= (last.t - 60000));
        if (recentErrors.length >= 15) {
            isErrorStorm = true;
            evidence.push(`Error Storm: ${recentErrors.length} exceptions/warnings recorded in the final 60 seconds.`);
        }
        if (isOOM) {
            return { verdict: 'OUT_OF_MEMORY_KILL', confidence: 'Very High', headline: 'Chrome V8 Heap Exhaustion ("Aw, Snap!" Out of Memory)', summary: `The browser tab exceeded its V8 JavaScript heap ceiling (${last.mem.usedMB} MB used, ${last.mem.pctOfLimit}% of ${last.mem.limitMB} MB limit). Chrome abruptly killed the renderer process.`, evidence };
        }
        if (isDOMLeak) {
            return { verdict: 'DOM_LEAK_EXHAUSTION', confidence: 'High', headline: 'Unbounded DOM Tree Accumulation', summary: `DOM elements multiplied rapidly without release (${last.dom.total} nodes), exhausting GPU/renderer layout tree memory.`, evidence };
        }
        if (isErrorStorm) {
            return { verdict: 'EXCEPTION_STORM_LOOP', confidence: 'High', headline: 'High-Frequency Exception Loop / Thread Lock', summary: 'A flurry of runtime errors overwhelmed the event loop in the final minute before termination.', evidence };
        }
        return { verdict: 'ABRUPT_RENDERER_CRASH', confidence: 'Moderate', headline: 'Abrupt Browser Tab Crash (Chrome Renderer Terminated)', summary: `The tab ceased heartbeats abruptly without an orderly pagehide or beforeunload event. Memory was at ${last.mem ? last.mem.usedMB + ' MB' : 'unknown'}.`, evidence };
    };

    window.TVFlightRecorderRenderAutopsyModal = function (fr, autopsy) {
        if (!fr || !autopsy || document.getElementById('tv-fr-autopsy-modal')) return;
        if (autopsy.fullTimeline && autopsy.diagnosis && autopsy.diagnosis.verdict === 'SUMMARY' && typeof window.TVFlightRecorderAnalyzeTelemetry === 'function') {
            autopsy.diagnosis = window.TVFlightRecorderAnalyzeTelemetry(autopsy.fullTimeline, autopsy.fullErrors || []);
        }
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
