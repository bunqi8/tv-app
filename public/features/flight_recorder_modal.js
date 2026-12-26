/**
 * Lazy-Loaded Auto-Expanding Diagnostics & Console Logs Viewer (features/flight_recorder_modal.js)
 */
(function (window) {
    'use strict';

    const CONSOLE_TYPES_STORAGE_KEY = 'tv_fr_console_types_v1';
    const VALID_CONSOLE_TYPES = ['error', 'log', 'warn', 'ui'];
    const DEFAULT_CONSOLE_TYPES = ['error', 'warn'];

    function loadPersistedConsoleTypes() {
        try {
            const raw = localStorage.getItem(CONSOLE_TYPES_STORAGE_KEY);
            if (!raw) return new Set(DEFAULT_CONSOLE_TYPES);
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return new Set(DEFAULT_CONSOLE_TYPES);
            return new Set(arr.filter((t) => VALID_CONSOLE_TYPES.includes(t)));
        } catch (_) {
            return new Set(DEFAULT_CONSOLE_TYPES);
        }
    }

    function persistConsoleTypes() {
        try {
            localStorage.setItem(CONSOLE_TYPES_STORAGE_KEY, JSON.stringify(Array.from(STATE.selectedTypes)));
        } catch (_) {}
    }

    const SOURCE_CACHE = new Map();
    const STATE = {
        tab: 'logs', // 'logs' | 'orders' | 'notifications' | 'activity' | 'boot'
        orderCat: 'all', // 'all' | 'drag' | 'hover' | 'edit' | 'cluster' | 'touch' | 'sync'
        selectedTypes: loadPersistedConsoleTypes(), // Default: Errors & Warnings; persisted in localStorage across reloads
        checkedLogIds: new Set(),
        search: '',
        sizeMode: 'auto', // 'auto' | 'compact' | 'wide'
        expandedIds: new Set(),
        userCollapsedIds: new Set(),
        sourceVisibleIds: new Set(),
        autoExpandedLatestId: '',
        consoleHint: ''
    };

    function getNotificationHistory(fr) {
        try {
            if (fr && Array.isArray(fr.notifications)) return fr.notifications;
            if (window.TVNotify && typeof window.TVNotify.getHistory === 'function') return window.TVNotify.getHistory();
            const raw = JSON.parse(localStorage.getItem('tv_fr_notifications_v1') || '[]');
            return Array.isArray(raw) ? raw : [];
        } catch (_) {
            return [];
        }
    }

    function getAllActivityLogs() {
        try {
            if (window.TradeUIInstance && Array.isArray(window.TradeUIInstance.activityLogs)) return window.TradeUIInstance.activityLogs;
            const raw = JSON.parse(localStorage.getItem('tv_trading_activity_logs') || '[]');
            return Array.isArray(raw) ? raw : [];
        } catch (_) {
            return [];
        }
    }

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
        if (STATE.sizeMode === 'wide' || STATE.tab === 'cache' || STATE.tab === 'ram') return 'fr-size-wide';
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
            #tv-fr-inspector-modal.fr-size-wide { width:clamp(740px, 84vw, 1060px); }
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
        const consoleLogEntries = Array.isArray(fr.consoleLogs) ? fr.consoleLogs : [];
        const logCount = consoleLogEntries.reduce((acc, it) => acc + Math.max(1, Number((it && it.count) || 1)), 0);
        const uiList = getCombinedUiEvents(fr);
        const uiCount = uiList.length;
        const notifList = getNotificationHistory(fr);
        const activityList = getAllActivityLogs();
        const rawErrWarn = Array.isArray(fr.errors) ? fr.errors : [];
        const allLogs = rawErrWarn.concat(consoleLogEntries, uiList).filter(Boolean).sort((a, b) => Number(b.time || 0) - Number(a.time || 0));

        const getEntryCategory = (entry) => {
            if (!entry) return 'error';
            if (entry.type === 'ui_event' || entry.level === 'ui') return 'ui';
            if (entry.level === 'log' || entry.type === 'console_log') return 'log';
            if (entry.level === 'warn' || entry.type === 'console_warn') return 'warn';
            return 'error';
        };

        const q = STATE.search.trim().toLowerCase();
        const filteredLogs = allLogs.filter((entry) => {
            if (!entry) return false;
            const cat = getEntryCategory(entry);
            if (!STATE.selectedTypes.has(cat)) return false;
            if (q) {
                const hay = `${entry.message || ''} ${entry.category || ''} ${entry.source || ''} ${entry.type || ''} ${entry.meta ? JSON.stringify(entry.meta) : ''} ${entry.stack || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
        const filteredNotifs = notifList.filter((n) => {
            if (!n) return false;
            if (!q) return true;
            return `${n.message || ''} ${n.type || ''} ${n.priority || ''}`.toLowerCase().includes(q);
        });
        const filteredActivities = activityList.filter((a) => {
            if (!a) return false;
            if (!q) return true;
            return `${a.event || ''} ${a.details || ''} ${a.broker || ''} ${a.symbol || ''} ${a.status || ''}`.toLowerCase().includes(q);
        });
        const uiSortedDesc = uiList.slice().sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
        const matchOrderCat = (catVal) => {
            const c = String(catVal || '').toLowerCase();
            if (STATE.orderCat === 'all') return true;
            if (STATE.orderCat === 'drag') return c.includes('drag');
            if (STATE.orderCat === 'hover') return c.includes('hover');
            if (STATE.orderCat === 'edit') return c.includes('edit') || c.includes('confirm') || c.includes('chip') || c.includes('modal');
            if (STATE.orderCat === 'cluster') return c.includes('cluster');
            if (STATE.orderCat === 'touch') return c.includes('touch') || c.includes('tap');
            if (STATE.orderCat === 'sync') return c.includes('sync') || c.includes('chart_lines') || c.includes('paper') || c.includes('focus') || c.includes('mode');
            return true;
        };
        const filteredOrders = uiSortedDesc.filter((entry) => {
            if (!entry) return false;
            if (!matchOrderCat(entry.category)) return false;
            if (!q) return true;
            const hay = `${entry.category || ''} ${entry.message || ''} ${entry.meta ? JSON.stringify(entry.meta) : ''}`.toLowerCase();
            return hay.includes(q);
        });

        const bp = window.TVBootProgress;
        const bpSum = (bp && typeof bp.getSummary === 'function') ? bp.getSummary() : null;
        const bpMods = bp ? Array.from(bp.modules.values()) : [];

        const activeTabEntries = STATE.tab === 'notifications'
            ? filteredNotifs
            : (STATE.tab === 'activity' ? filteredActivities : (STATE.tab === 'orders' ? filteredOrders : (STATE.tab === 'boot' ? bpMods : filteredLogs)));
        const sizeCls = computeAutoSizeClass(STATE.tab === 'logs' ? allLogs : activeTabEntries);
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
            if (entry.level === 'log' || entry.type === 'console_log') {
                return `<span style="display:inline-block;padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;flex-shrink:0;color:var(--fr-ok);background:rgba(5,150,105,0.12);border:1px solid rgba(5,150,105,0.28);">LOG</span>`;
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

        const bootTabLbl = bpSum
            ? (bpSum.errCount > 0 ? `Boot (⚠ ${bpSum.errCount})` : (bpSum.ready ? `Boot (OK · ${bpSum.secs}s)` : `Boot (${bpSum.doneSt}/${bpSum.totalSt})`))
            : 'Boot';
        const ramHint = current.mem ? ` (${Math.round(current.mem.usedMB)}M)` : '';
        const tabsRibbonHtml = `
            <div style="padding:6px 11px;background:var(--fr-bg);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;gap:5px;flex-wrap:wrap;flex-shrink:0;">
                <button type="button" class="fr-chip ${STATE.tab === 'logs' ? 'active' : ''}" data-fr-view="logs">Console Logs (${counts.errCount + logCount + counts.warnCount + uiCount})</button>
                <button type="button" class="fr-chip ${STATE.tab === 'ram' ? 'active' : ''}" data-fr-view="ram">RAM Breakdown${ramHint}</button>
                <button type="button" class="fr-chip ${STATE.tab === 'cache' ? 'active' : ''}" data-fr-view="cache">Cache DB</button>
                <button type="button" class="fr-chip ${STATE.tab === 'orders' ? 'active' : ''}" data-fr-view="orders">Order Trace (${uiCount})</button>
                <button type="button" class="fr-chip ${STATE.tab === 'notifications' ? 'active' : ''}" data-fr-view="notifications">Notifications (${notifList.length})</button>
                <button type="button" class="fr-chip ${STATE.tab === 'activity' ? 'active' : ''}" data-fr-view="activity">All Activity (${activityList.length})</button>
                <button type="button" class="fr-chip ${STATE.tab === 'boot' ? 'active' : ''}" data-fr-view="boot">${bootTabLbl}</button>
            </div>
        `;

        if (STATE.tab === 'ram' || STATE.tab === 'cache') {
            const loadScript = (rel) => (typeof window.TVLazyLoadFeature === 'function' ? window.TVLazyLoadFeature(rel, { immediate: true }) : new Promise((res, rej) => { const s = document.createElement('script'); s.src = rel; s.onload = res; s.onerror = rej; document.head.appendChild(s); }));
            const isRam = STATE.tab === 'ram';
            const ready = isRam ? (window.TVMemoryDiagMath && window.TVMemoryDiagPanel && window.TVMemoryBootDiff && window.TVMemoryLiveTracker) : Boolean(window.TVCacheManagerUI);
            if (!ready) {
                modal.innerHTML = `<div class="fr-hd"><span>Console Logs &amp; Diagnostics</span></div>${tabsRibbonHtml}<div style="padding:18px;font-size:11.5px;color:var(--fr-mut);">Loading ${isRam ? 'RAM Breakdown analyzer' : 'Cache &amp; Gap Manager'}…</div>`;
                const reqs = isRam ? ['features/diagnostics/memory_math.js?v=20261217mem5', 'features/diagnostics/boot_diff.js?v=20261217mem5', 'features/diagnostics/live_tracker.js?v=20261217mem5', 'features/diagnostics/memory_panel_ui.js?v=20261217mem5'] : ['features/tv_bar_cache/partition_plan.js?v=20261225pp4', 'features/tv_bar_cache/partition_store.js?v=20261225ps11', 'features/tv_bar_cache/hf_archive_client.js?v=20261225hfa5', 'features/tv_bar_cache/partition_sync.js?v=20261225psy12', 'features/tv_bar_cache/partition_diff.js?v=20261225pdiff2', 'features/tv_bar_cache/cache_hub.js?v=20261225ch10', 'features/cache_manager/catalog_filters.js?v=20261225ccf1', 'features/cache_manager/styles.js?v=20261226cms14', 'features/cache_manager/inception_audit.js?v=20261225cia1', 'features/cache_manager/layout_shell.js?v=20261226cls6', 'features/cache_manager/partitions_view.js?v=20261226cpv4', 'features/cache_manager/vps_drawer.js?v=20261226cvd2', 'features/cache_manager/visual_plot.js?v=20261226vp2', 'features/cache_manager/repair_queue_ui.js?v=20261226rq2', 'features/cache_manager/gap_plot.js?v=20261226cgp4', 'features/cache_manager/chunk_inspector.js?v=20261226cci11', 'features/cache_manager/sync_actions.js?v=20261226sa2', 'features/cache_manager/fresh_rebuild.js?v=20261226frb7', 'features/cache_manager/hf_controls.js?v=20261226hfc14', 'features/cache_manager/diff_review_ui.js?v=20261225cdru4', 'features/cache_manager/detail_view.js?v=20261226cmd20', 'features/cache_manager/ui.js?v=20261226cm39'];
                Promise.all(reqs.map(loadScript))
                    .then(() => { if (document.body.contains(modal) && STATE.tab === (isRam ? 'ram' : 'cache')) renderInspectorContents(fr, modal); })
                    .catch(() => { if (document.body.contains(modal)) modal.textContent = 'Failed to load diagnostics module.'; });
                return;
            }
            const onTabSwitch = (nextTab) => { window.TVMemoryLiveTracker?.stopPolling?.(); STATE.tab = nextTab; renderInspectorContents(fr, modal); };
            const cycleSize = () => { const o = ['auto', 'wide', 'compact']; STATE.sizeMode = o[(o.indexOf(STATE.sizeMode) + 1) % o.length]; renderInspectorContents(fr, modal); };
            if (!isRam) { window.TVMemoryLiveTracker?.stopPolling?.(); return window.TVCacheManagerUI.render(modal, fr, { crashHtml, tabsRibbonHtml, sizeBtnLabel, onTabSwitch, onCycleSize: cycleSize }); }
            window.TVMemoryDiagPanel.render(modal, fr, { crashHtml, tabsRibbonHtml, sizeBtnLabel, onTabSwitch, onRefresh: () => renderInspectorContents(fr, modal) });
            const closeBtnR = document.getElementById('tv-fr-btn-close-inspector');
            if (closeBtnR) closeBtnR.onclick = () => { window.TVMemoryLiveTracker?.stopPolling?.(); fr.closeInspectorModal(); };
            const sizeBtnR = document.getElementById('tv-fr-btn-size-mode');
            if (sizeBtnR) sizeBtnR.onclick = cycleSize;
            return;
        } else {
            window.TVMemoryLiveTracker?.stopPolling?.();
        }

        if (STATE.tab === 'orders') {
            const fmtClockMs = (ts) => {
                try {
                    const d = new Date(ts || Date.now());
                    return `${formatClock(ts)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
                } catch (_) { return formatClock(ts); }
            };
            const catColor = (cat) => {
                const c = String(cat || '').toLowerCase();
                if (c.includes('drag')) return '#2563eb';
                if (c.includes('hover')) return '#0891b2';
                if (c.includes('edit') || c.includes('confirm')) return '#d97706';
                if (c.includes('cluster')) return '#7c3aed';
                if (c.includes('touch') || c.includes('tap')) return '#db2777';
                return '#059669';
            };
            const ordCats = [['all', 'All'], ['drag', 'Drag'], ['hover', 'Hover'], ['edit', 'Edit/Confirm'], ['cluster', 'Cluster'], ['touch', 'Touch'], ['sync', 'Sync/API']];
            const catChipsHtml = ordCats.map(([k, lbl]) => `<button type="button" class="fr-chip ${STATE.orderCat === k ? 'active' : ''}" data-fr-ordcat="${k}">${lbl}</button>`).join('');
            const ordRowsHtml = filteredOrders.length ? filteredOrders.map((e, idx) => {
                const id = e.id || ('ord_' + idx);
                const col = catColor(e.category);
                const metaPairs = e.meta && typeof e.meta === 'object'
                    ? Object.entries(e.meta).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')
                    : '';
                const isExp = STATE.expandedIds.has(id);
                const metaJson = (e.meta && Object.keys(e.meta).length) ? JSON.stringify(e.meta, null, 2) : '';
                return `
                    <div class="fr-log-item" style="border-left-color:${col};">
                        <div class="fr-log-head" data-toggle-id="${escapeHtml(id)}" title="Click to ${isExp ? 'collapse' : 'expand'} event metadata">
                            <span style="font-size:10px;color:var(--fr-mut);flex-shrink:0;">${isExp ? '▾' : '▸'}</span>
                            <span style="display:inline-block;padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;flex-shrink:0;color:${col};background:${col}1f;border:1px solid ${col}44;">${escapeHtml(String(e.category || 'UI').toUpperCase())}</span>
                            <span style="font-size:11px;font-weight:700;color:var(--fr-fg);flex-shrink:0;">${escapeHtml(e.message || '')}</span>
                            ${metaPairs ? `<span class="fr-log-msg-prev" style="color:var(--fr-mut);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;">${escapeHtml(metaPairs)}</span>` : '<span style="flex:1"></span>'}
                            <span style="font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;flex-shrink:0;">${fmtClockMs(e.time)}</span>
                        </div>
                        ${(isExp && metaJson) ? `<div class="fr-log-detail"><pre class="fr-pre">${escapeHtml(metaJson)}</pre></div>` : ''}
                    </div>
                `;
            }).join('') : `<div style="padding:18px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No order actions recorded yet. Interact with any order (hover, drag, edit, cluster) to trace every step live.</div>`;
            modal.innerHTML = `
                <div class="fr-hd">
                    <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:12.5px;flex-wrap:wrap;min-width:0;">
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                        <span>Console Logs &amp; Diagnostics</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                        <button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${sizeBtnLabel}</button>
                        <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close Diagnostics" title="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
                    </div>
                </div>
                ${crashHtml}
                ${tabsRibbonHtml}
                <div style="padding:7px 11px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
                    <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">${catChipsHtml}</div>
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <input id="tv-fr-log-search" type="search" value="${escapeHtml(STATE.search)}" placeholder="Filter #ticket, price, action…" style="padding:3px 7px;border-radius:5px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11px;min-width:140px;">
                        <button id="tv-fr-btn-copy-all" type="button" class="fr-btn-pri">Copy Trace (${filteredOrders.length})</button>
                        <button id="tv-fr-btn-clear-logs" type="button" class="fr-btn-sm" style="color:var(--fr-err);">Clear</button>
                    </div>
                </div>
                <div class="fr-log-list">${ordRowsHtml}</div>
            `;
        } else if (STATE.tab === 'boot') {
            const stHtml = bp ? bp.STAGES.map(([id, label]) => {
                const st = bp.stages[id] || { status: 'pending', ms: 0 };
                const c = st.status === 'ok' ? 'var(--fr-ok)' : (st.status === 'error' ? 'var(--fr-err)' : 'var(--fr-acc)');
                const mk = st.status === 'ok' ? '✓' : (st.status === 'error' ? '✕' : '⏳');
                return `<div class="fr-log-item" style="border-left-color:${c};padding:6px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;"><span style="font-size:11.5px;font-weight:700;color:${c};">${mk} ${escapeHtml(label)}</span><span style="font-size:10.5px;color:var(--fr-mut);font-variant-numeric:tabular-nums;">${st.ms ? `${st.ms}ms` : st.status}</span></div>`;
            }).join('') : '';
            const filtMods = bpMods.filter(m => !q || `${m.name} ${m.status} ${m.src}`.toLowerCase().includes(q));
            const modHtml = filtMods.length ? filtMods.map((m) => {
                const c = m.status === 'ok' ? 'var(--fr-ok)' : (m.status === 'error' ? 'var(--fr-err)' : 'var(--fr-acc)');
                const mk = m.status === 'ok' ? '✓' : (m.status === 'error' ? '✕' : '⏳');
                return `<div class="fr-log-item" style="border-left-color:${c};padding:5px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;"><span style="font-size:11px;color:var(--fr-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${mk} ${escapeHtml(m.name)}</span><span style="font-size:10px;color:var(--fr-mut);flex-shrink:0;font-variant-numeric:tabular-nums;">${m.src ? `${escapeHtml(m.src)} · ` : ''}${m.ms ? `${m.ms}ms` : m.status}</span></div>`;
            }).join('') : `<div style="padding:14px 12px;text-align:center;color:var(--fr-mut);font-size:11px;">No modules matching filter.</div>`;
            modal.innerHTML = `
                <div class="fr-hd">
                    <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:12.5px;flex-wrap:wrap;min-width:0;">
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                        <span>Console Logs &amp; Diagnostics</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                        <button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${sizeBtnLabel}</button>
                        <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close Diagnostics" title="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
                    </div>
                </div>
                ${crashHtml}
                ${tabsRibbonHtml}
                <div style="padding:7px 11px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
                    <input id="tv-fr-log-search" type="search" value="${escapeHtml(STATE.search)}" placeholder="Search loaded modules…" style="padding:3px 7px;border-radius:5px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11px;flex:1 1 150px;min-width:130px;">
                    <span style="font-size:11px;font-weight:700;color:${bpSum && bpSum.errCount ? 'var(--fr-err)' : (bpSum && bpSum.ready ? 'var(--fr-ok)' : 'var(--fr-acc)')};">${bpSum ? (bpSum.ready ? `✓ All Loaded OK (${bpSum.secs}s · ${bpSum.okMods} modules)` : `⏳ ${bpSum.activeLabel} (${bpSum.okMods}/${bpSum.totalMods})`) : 'Tracking idle'}</span>
                </div>
                <div class="fr-log-list">${stHtml}<div style="padding:6px 10px 3px;font-size:10px;font-weight:800;color:var(--fr-mut);text-transform:uppercase;letter-spacing:0.4px;">Loaded Modules (${bpSum ? bpSum.okMods : 0}/${bpSum ? bpSum.totalMods : 0})</div>${modHtml}</div>
            `;
        } else if (STATE.tab === 'notifications' || STATE.tab === 'activity') {
            const rowsHtml = STATE.tab === 'notifications'
                ? (filteredNotifs.length ? filteredNotifs.map((n) => {
                    const colMap = { error: 'var(--fr-err)', warning: 'var(--fr-warn)', success: 'var(--fr-ok)', info: 'var(--fr-acc)' };
                    const c = colMap[n.type] || 'var(--fr-acc)';
                    return `
                        <div class="fr-log-item" style="border-left-color:${c};padding:6px 10px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                            <div style="min-width:0;flex:1;">
                                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:2px;">
                                    <span style="padding:1px 5px;border-radius:4px;font-size:9px;font-weight:800;text-transform:uppercase;color:${c};background:rgba(148,163,184,0.12);">${escapeHtml(n.type || 'info')}</span>
                                    ${n.priority ? `<span style="font-size:9.5px;color:var(--fr-mut);">${escapeHtml(n.priority)}</span>` : ''}
                                    ${Number(n.count || 1) > 1 ? `<span style="font-size:9.5px;font-weight:700;color:var(--fr-mut);">×${n.count}</span>` : ''}
                                </div>
                                <div style="font-size:11px;line-height:1.35;color:var(--fr-fg);overflow-wrap:anywhere;">${escapeHtml(n.message || '')}</div>
                            </div>
                            <span style="font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;flex-shrink:0;">${formatClock(n.time)}</span>
                        </div>
                    `;
                }).join('') : `<div style="padding:18px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No notifications logged yet.</div>`)
                : (filteredActivities.length ? filteredActivities.map((a) => `
                    <div class="fr-log-item is-ui" style="padding:6px 10px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                        <div style="min-width:0;flex:1;">
                            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:2px;">
                                <strong style="font-size:11px;color:var(--fr-fg);">${escapeHtml(a.event || 'Event')}</strong>
                                ${a.broker ? `<span style="padding:1px 5px;border-radius:4px;font-size:9px;font-weight:700;color:var(--fr-acc);background:rgba(37,99,235,0.12);">${escapeHtml(a.broker)}</span>` : ''}
                                ${a.symbol ? `<span style="font-size:10px;font-weight:700;color:var(--fr-ok);">${escapeHtml(a.symbol)}</span>` : ''}
                            </div>
                            <div style="font-size:11px;line-height:1.35;color:var(--fr-mut);overflow-wrap:anywhere;">${escapeHtml(a.details || '')}</div>
                        </div>
                        <span style="font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;flex-shrink:0;">${escapeHtml(String(a.time || '').slice(11) || formatClock(a.ts))}</span>
                    </div>
                `).join('') : `<div style="padding:18px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No activity logs recorded yet.</div>`);

            modal.innerHTML = `
                <div class="fr-hd">
                    <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:12.5px;flex-wrap:wrap;min-width:0;">
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                        <span>Console Logs &amp; Diagnostics</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                        <button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${sizeBtnLabel}</button>
                        <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close Diagnostics" title="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
                    </div>
                </div>
                ${crashHtml}
                ${tabsRibbonHtml}
                <div style="padding:7px 11px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
                    <input id="tv-fr-log-search" type="search" value="${escapeHtml(STATE.search)}" placeholder="${STATE.tab === 'notifications' ? 'Search notifications…' : 'Search all activity…'}" style="padding:3px 7px;border-radius:5px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11px;flex:1 1 150px;min-width:130px;">
                    <div style="display:flex;align-items:center;gap:5px;">
                        <button id="tv-fr-btn-copy-all" type="button" class="fr-btn-sm">Copy (${activeTabEntries.length})</button>
                        <button id="tv-fr-btn-clear-logs" type="button" class="fr-btn-sm" style="color:var(--fr-err);">Clear</button>
                    </div>
                </div>
                <div class="fr-log-list">${rowsHtml}</div>
            `;
        } else {
            const anyCollapsed = filteredLogs.some((e, i) => !STATE.expandedIds.has(e.id || 'idx_' + i));
            const allCheckedCount = filteredLogs.filter((e, i) => STATE.checkedLogIds.has(e.id || 'idx_' + i)).length;
            const copyCount = allCheckedCount > 0 ? allCheckedCount : filteredLogs.length;
            const allFourSelected = ['error', 'log', 'warn', 'ui'].every((k) => STATE.selectedTypes.has(k));
            const logsHtml = filteredLogs.length ? filteredLogs.map((entry, idx) => {
                const id = entry.id || ('idx_' + idx);
                const cat = getEntryCategory(entry);
                const isUi = cat === 'ui';
                const isWarn = cat === 'warn';
                const isLog = cat === 'log';
                const isExpanded = STATE.expandedIds.has(id);
                const isChecked = STATE.checkedLogIds.has(id);
                const cnt = Number(entry.count || 1);
                const metaStr = (isUi && entry.meta && Object.keys(entry.meta).length) ? JSON.stringify(entry.meta, null, 2) : '';
                const msgFormatted = isUi ? `${entry.message || ''}${metaStr ? '\n' + metaStr : ''}` : formatReadableMessage(entry.message || '');
                const singleMsg = isUi
                    ? `${entry.message || ''}${metaStr ? ' · ' + JSON.stringify(entry.meta) : ''}`.replace(/\s+/g, ' ')
                    : String(entry.message || '').replace(/\s+/g, ' ');
                const timeSpan = (entry.firstTime && cnt > 1) ? `${formatClock(entry.firstTime)} → ${formatClock(entry.time)}` : formatClock(entry.time);
                const clsType = isUi ? 'is-ui' : (isWarn ? 'is-warn' : (isLog ? '' : 'is-err'));
                return `
                    <div class="fr-log-item ${clsType}" data-log-id="${escapeHtml(id)}" style="${isLog ? 'border-left-color:var(--fr-ok);' : ''}">
                        <div class="fr-log-head" data-toggle-id="${escapeHtml(id)}" title="Click to ${isExpanded ? 'collapse' : 'expand'} details">
                            <input type="checkbox" class="fr-log-cb" data-select-id="${escapeHtml(id)}" ${isChecked ? 'checked' : ''} title="Select log entry for copy" style="margin:0;cursor:pointer;flex-shrink:0;">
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
            }).join('') : `<div style="padding:18px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No logs match selected types/search.</div>`;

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
                ${tabsRibbonHtml}
                <div class="fr-vitals-ribbon">
                    <span style="color:var(--fr-mut);">Up <b>${Math.floor(uptimeMinutes / 60)}h ${uptimeMinutes % 60}m</b> · <button type="button" data-fr-view="ram" style="background:none;border:none;padding:0;color:var(--fr-acc);font:inherit;font-weight:700;cursor:pointer;text-decoration:underline;" title="Open full RAM Breakdown">V8 Heap ${current.mem ? `${current.mem.usedMB}M live (${current.mem.totalMB}M comm / ${current.mem.limitMB}M cap)` : 'N/A'}</button> · DOM <b>${current.dom.total}</b> · Cache <b>${current.cache.keys}k</b> · <button type="button" data-fr-view="cache" style="background:none;border:none;padding:0;color:var(--fr-acc);font:inherit;font-weight:700;cursor:pointer;text-decoration:underline;" title="Inspect Bar Cache &amp; Fill Gaps">Bar Cache DB</button></span>
                </div>

                <div style="padding:7px 11px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <button type="button" class="fr-chip ${STATE.selectedTypes.has('error') ? 'active' : ''}" data-fr-type="error">${STATE.selectedTypes.has('error') ? '✓ ' : ''}Errors (${counts.errCount})</button>
                        <button type="button" class="fr-chip ${STATE.selectedTypes.has('log') ? 'active' : ''}" data-fr-type="log">${STATE.selectedTypes.has('log') ? '✓ ' : ''}Logs (${logCount})</button>
                        <button type="button" class="fr-chip ${STATE.selectedTypes.has('warn') ? 'active' : ''}" data-fr-type="warn">${STATE.selectedTypes.has('warn') ? '✓ ' : ''}Warnings (${counts.warnCount})</button>
                        <button type="button" class="fr-chip ${STATE.selectedTypes.has('ui') ? 'active' : ''}" data-fr-type="ui">${STATE.selectedTypes.has('ui') ? '✓ ' : ''}UI Events (${uiCount})</button>
                        <button type="button" class="fr-chip ${allFourSelected ? 'active' : ''}" id="tv-fr-btn-toggle-all-types" title="Select all log categories">${allFourSelected ? '✓ All' : 'Select All'}</button>
                    </div>
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <input id="tv-fr-log-search" type="search" value="${escapeHtml(STATE.search)}" placeholder="Search message, file…" style="padding:3px 7px;border-radius:5px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11px;min-width:130px;">
                        <button id="tv-fr-btn-select-visible" type="button" class="fr-btn-sm" title="Check/Uncheck visible rows for Copy">${allCheckedCount > 0 && allCheckedCount === filteredLogs.length ? 'Uncheck Vis' : 'Check Vis'}</button>
                        <button id="tv-fr-btn-expand-all" type="button" class="fr-btn-sm">${anyCollapsed ? 'Expand All' : 'Collapse All'}</button>
                        <button id="tv-fr-btn-copy-all" type="button" class="fr-btn-sm" title="Copy strictly selected/checked logs only">${allCheckedCount > 0 ? `Copy Checked (${copyCount})` : `Copy Selected (${copyCount})`}</button>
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

        modal.querySelectorAll('[data-fr-view]').forEach((btn) => {
            btn.onclick = () => {
                STATE.tab = btn.getAttribute('data-fr-view') || 'logs';
                renderInspectorContents(fr, modal);
            };
        });
        modal.querySelectorAll('[data-fr-ordcat]').forEach((btn) => {
            btn.onclick = () => {
                STATE.orderCat = btn.getAttribute('data-fr-ordcat') || 'all';
                renderInspectorContents(fr, modal);
            };
        });
        modal.querySelectorAll('[data-fr-type]').forEach((btn) => {
            btn.onclick = () => {
                const t = btn.getAttribute('data-fr-type');
                if (!t) return;
                if (STATE.selectedTypes.has(t)) STATE.selectedTypes.delete(t);
                else STATE.selectedTypes.add(t);
                persistConsoleTypes();
                renderInspectorContents(fr, modal);
            };
        });
        const toggleAllTypesBtn = document.getElementById('tv-fr-btn-toggle-all-types');
        if (toggleAllTypesBtn) {
            toggleAllTypesBtn.onclick = () => {
                const allFour = VALID_CONSOLE_TYPES;
                if (allFour.every((k) => STATE.selectedTypes.has(k))) {
                    STATE.selectedTypes = new Set(DEFAULT_CONSOLE_TYPES);
                } else {
                    STATE.selectedTypes = new Set(allFour);
                }
                persistConsoleTypes();
                renderInspectorContents(fr, modal);
            };
        }
        const selectVisBtn = document.getElementById('tv-fr-btn-select-visible');
        if (selectVisBtn) {
            selectVisBtn.onclick = () => {
                const allChecked = filteredLogs.length > 0 && filteredLogs.every((e, i) => STATE.checkedLogIds.has(e.id || 'idx_' + i));
                filteredLogs.forEach((e, i) => {
                    const id = e.id || 'idx_' + i;
                    if (allChecked) STATE.checkedLogIds.delete(id);
                    else STATE.checkedLogIds.add(id);
                });
                renderInspectorContents(fr, modal);
            };
        }
        modal.querySelectorAll('.fr-log-cb[data-select-id]').forEach((cb) => {
            cb.onclick = (ev) => ev.stopPropagation();
            cb.onchange = () => {
                const id = cb.getAttribute('data-select-id');
                if (!id) return;
                if (cb.checked) STATE.checkedLogIds.add(id);
                else STATE.checkedLogIds.delete(id);
                const copyBtn = document.getElementById('tv-fr-btn-copy-all');
                if (copyBtn) {
                    const checkedNow = filteredLogs.filter((e, i) => STATE.checkedLogIds.has(e.id || 'idx_' + i)).length;
                    copyBtn.textContent = checkedNow > 0 ? `Copy Checked (${checkedNow})` : `Copy Selected (${filteredLogs.length})`;
                }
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
                let txt = '';
                if (STATE.tab === 'notifications') {
                    txt = filteredNotifs.map((n) => `[${String(n.type || 'info').toUpperCase()}] ${new Date(n.time || Date.now()).toISOString()} (${n.priority || 'low'})\n${n.message || ''}`).join('\n\n---\n\n');
                } else if (STATE.tab === 'activity') {
                    txt = filteredActivities.map((a) => `[${a.event || 'Event'}] ${a.time || ''} (${a.broker || ''}${a.symbol ? ' · ' + a.symbol : ''})\n${a.details || ''}`).join('\n\n---\n\n');
                } else if (STATE.tab === 'orders') {
                    txt = filteredOrders.slice().reverse().map((e) => {
                        const d = new Date(e.time || Date.now());
                        const ts = `${formatClock(e.time)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
                        const metaStr = (e.meta && Object.keys(e.meta).length) ? ' ' + JSON.stringify(e.meta) : '';
                        return `[${ts}] [${String(e.category || 'ui').toUpperCase()}] ${e.message || ''}${metaStr}`;
                    }).join('\n');
                } else {
                    const checkedItems = filteredLogs.filter((e, i) => STATE.checkedLogIds.has(e.id || 'idx_' + i));
                    const targetLogs = checkedItems.length > 0 ? checkedItems : filteredLogs;
                    txt = targetLogs.map((e) => {
                        const isUi = e.type === 'ui_event' || e.level === 'ui';
                        const body = isUi ? `${e.message || ''}${e.meta ? '\n' + JSON.stringify(e.meta, null, 2) : ''}` : `${e.message || ''}${e.stack ? '\n' + e.stack : ''}`;
                        return `[${(e.level || 'error').toUpperCase()}] ${new Date(e.time || Date.now()).toISOString()}${e.source ? ' (' + e.source + ')' : ''}\n${body}`;
                    }).join('\n\n---\n\n');
                }
                try {
                    await navigator.clipboard.writeText(txt);
                    copyAllBtn.textContent = 'Copied ✓';
                } catch (_) {}
            };
        }
        const clearLogsBtn = document.getElementById('tv-fr-btn-clear-logs');
        if (clearLogsBtn) {
            clearLogsBtn.onclick = () => {
                if (STATE.tab === 'notifications') {
                    if (typeof fr.clearNotifications === 'function') fr.clearNotifications();
                } else if (STATE.tab === 'activity') {
                    if (window.TradeUIInstance) {
                        window.TradeUIInstance.activityLogs = [];
                        if (typeof window.TradeUIInstance.saveActivityLogs === 'function') window.TradeUIInstance.saveActivityLogs();
                    }
                } else {
                    STATE.expandedIds.clear();
                    STATE.userCollapsedIds.clear();
                    STATE.checkedLogIds.clear();
                    STATE.autoExpandedLatestId = '';
                    STATE.consoleHint = '';
                    if (typeof fr.clearErrors === 'function') fr.clearErrors();
                    if (typeof fr.clearConsoleLogs === 'function') fr.clearConsoleLogs();
                    if (window.TVDiag && typeof window.TVDiag.clear === 'function') window.TVDiag.clear();
                    else {
                        if (Array.isArray(fr.uiEvents)) fr.uiEvents = [];
                        try { localStorage.removeItem('tv_fr_ui_events_v1'); } catch (_) {}
                    }
                }
                if (STATE.tab === 'orders') {
                    STATE.expandedIds.clear();
                    if (window.TVDiag && typeof window.TVDiag.clear === 'function') window.TVDiag.clear();
                    else {
                        if (Array.isArray(fr.uiEvents)) fr.uiEvents = [];
                        try { localStorage.removeItem('tv_fr_ui_events_v1'); } catch (_) {}
                    }
                }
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
            const entry = (fr.errors || []).concat(fr.consoleLogs || []).find((e, i) => (e && (e.id || 'idx_' + i)) === id);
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
                const entry = (fr.errors || []).concat(fr.consoleLogs || []).find((e, i) => (e && (e.id || 'idx_' + i)) === id);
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
                const entry = (fr.errors || []).concat(fr.consoleLogs || [], getCombinedUiEvents(fr)).find((e, i) => e && (e.id || 'idx_' + i) === id);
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

        if (window.__tvFrRequestedTab) {
            STATE.tab = window.__tvFrRequestedTab;
            window.__tvFrRequestedTab = '';
        }
        document.body.appendChild(modal);
        renderInspectorContents(fr, modal);
        if (typeof fr._syncHudExpanded === 'function') fr._syncHudExpanded();

        window.TVFlightRecorderRefreshModal = function () {
            const openModal = document.getElementById('tv-fr-inspector-modal');
            if (openModal && window.FlightRecorder) renderInspectorContents(window.FlightRecorder, openModal);
        };

        if (!window.__tvFrLogsListenerInstalled) {
            window.__tvFrLogsListenerInstalled = true;
            window.addEventListener('tv_fr_logs_updated', () => {
                if (STATE.tab === 'ram') return;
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

    window.TVFlightRecorderDownloadSlowBoot = function (fr, report) {
        const target = report || (fr && fr._bootState && fr._bootState.lastReport);
        if (!target) return;
        try {
            const blob = new Blob([JSON.stringify(target, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `tv_slow_boot_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (_) {}
    };

    window.TVFlightRecorderShowSlowBootToast = function (fr, report) {
        if (!document.body || !report || !window.TVNotify) return;
        const ms = report.summary.chartReadyMs !== null ? report.summary.chartReadyMs : report.summary.elapsedMs;
        const sec = (ms / 1000).toFixed(1);
        const jsonStr = JSON.stringify(report, null, 2);
        window.TVNotify.show({
            id: 'tv-fr-slowboot-toast',
            type: 'warning',
            icon: '⚠️',
            durationMs: 10000,
            message: `Slow boot (${sec}s) · Sanitized log saved`,
            actions: [
                {
                    label: 'Copy',
                    primary: true,
                    onClick: async (btn) => {
                        try {
                            await navigator.clipboard.writeText(jsonStr);
                            if (btn) btn.textContent = 'Copied';
                        } catch (_) {}
                    }
                },
                {
                    label: 'Download',
                    onClick: () => window.TVFlightRecorderDownloadSlowBoot(fr, report)
                }
            ]
        });
    };

    window.TVFlightRecorderBuildSlowBootReport = function (fr, reasons, triggerSource) {
        if (!fr || !fr._bootState) return;
        const p = window.performance;
        const nav = (p && typeof p.getEntriesByType === 'function') ? p.getEntriesByType('navigation')[0] : null;
        const resources = (p && typeof p.getEntriesByType === 'function') ? p.getEntriesByType('resource') : [];
        const slowResources = [];
        for (const r of resources) {
            const dur = Math.round(r.duration || 0);
            if (dur >= 150 || r.initiatorType === 'script') {
                slowResources.push({
                    name: fr._sanitizeResourceName(r.name),
                    type: String(r.initiatorType || 'other').slice(0, 16),
                    durationMs: dur,
                    ttfbMs: Math.max(0, Math.round((r.responseStart || 0) - (r.requestStart || 0))),
                    dlMs: Math.max(0, Math.round((r.responseEnd || 0) - (r.responseStart || 0))),
                    transferKB: r.transferSize ? +(r.transferSize / 1024).toFixed(1) : 0
                });
            }
        }
        slowResources.sort((a, b) => b.durationMs - a.durationMs);
        const topKeys = [];
        let totalBytes = 0;
        let keyCount = 0;
        try {
            keyCount = localStorage.length;
            for (let i = 0; i < keyCount; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                const v = localStorage.getItem(k) || '';
                const bytes = k.length + v.length;
                totalBytes += bytes;
                if (bytes >= 4096) topKeys.push({ key: fr._maskSensitiveText(k, 48), kb: +(bytes / 1024).toFixed(1) });
            }
            topKeys.sort((a, b) => b.kb - a.kb);
        } catch (_) {}
        const ua = (navigator.userAgent || '').toLowerCase();
        const uaFam = ua.includes('edg/') ? 'Edge' : (ua.includes('chrome/') || ua.includes('chromium/') ? 'Chromium' : (ua.includes('firefox/') ? 'Firefox' : (ua.includes('safari/') ? 'Safari' : 'Other')));
        const chartReadyMs = fr._bootState.chartReadyMs;
        const bootWidgetMs = fr._bootState.bootWidgetMs;
        const report = {
            id: 'slow_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            schema: 'tv_slow_boot_v1',
            recordedAt: new Date().toISOString(),
            reasons: reasons.slice(0, 6),
            summary: {
                chartReadyMs,
                elapsedMs: fr._perfNow(),
                domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd || 0) : null,
                bootWidgetMs,
                widgetPhaseMs: (chartReadyMs !== null && bootWidgetMs !== null) ? Math.max(0, chartReadyMs - bootWidgetMs) : null,
                maxLongTaskMs: fr._bootState.maxLongTaskMs,
                longTaskCount: fr._bootState.longTasks.length,
                navType: nav ? String(nav.type || 'unknown') : 'unknown',
                ttfbMs: nav ? Math.max(0, Math.round((nav.responseStart || 0) - (nav.requestStart || 0))) : null,
                htmlDownloadMs: nav ? Math.max(0, Math.round((nav.responseEnd || 0) - (nav.responseStart || 0))) : null
            },
            milestones: fr._bootState.marks.slice(),
            slowResources: slowResources.slice(0, 25),
            longTasks: fr._bootState.longTasks.slice(0, 15),
            storageAudit: { keyCount, totalKB: +(totalBytes / 1024).toFixed(1), topKeys: topKeys.slice(0, 10) },
            userAgentFamily: uaFam
        };
        fr._bootState.lastReport = report;
        if (fr.db) {
            try {
                const tx = fr.db.transaction(['slow_boot_reports'], 'readwrite');
                const store = tx.objectStore('slow_boot_reports');
                store.put(report);
                const keysReq = store.getAllKeys();
                keysReq.onsuccess = () => {
                    const keys = (keysReq.result || []).sort();
                    while (keys.length > 30) {
                        const oldest = keys.shift();
                        if (oldest !== undefined) store.delete(oldest);
                    }
                };
            } catch (_) {}
        } else {
            fr._pendingSlowBootReport = report;
        }
        const shouldToast = triggerSource === 'watchdog_timeout' || (chartReadyMs !== null && chartReadyMs > 5000) || fr._bootState.maxLongTaskMs > 600;
        if (shouldToast) {
            if (document.body) window.TVFlightRecorderShowSlowBootToast(fr, report);
            else document.addEventListener('DOMContentLoaded', () => window.TVFlightRecorderShowSlowBootToast(fr, report), { once: true });
        }
    };

    window.TVFlightRecorderRunHealer = function (fr, stage, mem) {
        if (!fr || !mem) return;
        const now = Date.now();
        const runStage1 = () => {
            if (fr._lastStage1Purge && (now - fr._lastStage1Purge < 90000)) return;
            fr._lastStage1Purge = now;
            console.warn(`[FlightRecorder] ⚡ Tier-1 Proactive Auto-Heal: Memory at ${mem.usedMB} MB (${mem.pctOfLimit}% limit).`);
            fr.recordError({ level: 'warn', type: 'auto_heal_stage1', message: `Tier-1 Memory Hygiene triggered at ${mem.usedMB} MB (${mem.pctOfLimit}% limit)`, time: now });
            let activeSym = '';
            try {
                if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                    activeSym = (window.tvWidget.activeChart().symbol() || '').replace(/[^A-Za-z0-9_]/g, '');
                }
            } catch (_) {}
            if (window._barsCache) {
                for (const k of Object.keys(window._barsCache)) {
                    if (!activeSym || !k.includes(activeSym)) delete window._barsCache[k];
                }
            }
            const isUserFocused = (window.TVFocusTracker && typeof window.TVFocusTracker.isFocusedAndActive === 'function')
                ? window.TVFocusTracker.isFocusedAndActive()
                : (!document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus()));
            if (!isUserFocused || mem.usedMB >= 2600) {
                try {
                    if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                        const chart = window.tvWidget.activeChart();
                        if (chart && typeof chart.resetData === 'function') chart.resetData();
                    }
                } catch (_) {}
            }
            if (window.gc) { try { window.gc(); } catch (_) {} }
        };
        if (stage === 1) { runStage1(); return; }
        if (stage === 2) {
            if (fr._lastStage2Purge && (now - fr._lastStage2Purge < 90000)) return;
            fr._lastStage2Purge = now;
            console.warn(`[FlightRecorder] 🚨 Tier-2 Auto-Heal Deep Purge: Memory at ${mem.usedMB} MB (${mem.pctOfLimit}% limit).`);
            fr.recordError({ level: 'warn', type: 'auto_heal_stage2', message: `Tier-2 Deep Purge triggered at ${mem.usedMB} MB (${mem.pctOfLimit}% limit)`, time: now });
            runStage1();
            if (window.MT5API && typeof window.MT5API.reconnectWebSocket === 'function') { try { window.MT5API.reconnectWebSocket(); } catch (_) {} }
            if (window.FyersAPI && typeof window.FyersAPI.reconnectWebSocket === 'function') { try { window.FyersAPI.reconnectWebSocket(); } catch (_) {} }
            fr.showToast(`⚡ Auto-Healer: Deep memory purge executed (${mem.usedMB} MB)`);
            return;
        }
        if (stage === 3) {
            if (fr._stage3ReloadTriggered) return;
            fr._stage3ReloadTriggered = true;
            console.error(`[FlightRecorder] 🚨🚨 CRITICAL CIRCUIT-BREAKER: Memory reached ${mem.usedMB} MB (${mem.pctOfLimit}% limit).`);
            fr.recordError({ type: 'auto_heal_stage3_reload', message: `Critical Circuit-Breaker: Orderly session refresh triggered at ${mem.usedMB} MB (${mem.pctOfLimit}% limit)`, time: now });
            try {
                const ts = window.sessionStorage || localStorage;
                const raw = ts.getItem('tv_fr_session_current');
                if (raw) {
                    const sess = JSON.parse(raw);
                    sess.orderlyShutdown = true; sess.autoHealReload = true; sess.shutdownTime = now; sess.finalMem = mem;
                    ts.setItem('tv_fr_session_current', JSON.stringify(sess));
                }
            } catch (_) {}
            if (window.tvWidget && typeof window.tvWidget.saveChartToServer === 'function') { try { window.tvWidget.saveChartToServer(); } catch (_) {} }
            try { window.TVFlightRecorderExportLog(fr, 'auto_heal_checkpoint', false); } catch (_) {}
            const overlay = document.createElement('div');
            overlay.id = 'tv-auto-heal-notice';
            overlay.style.cssText = 'position:fixed;top:20px;right:20px;max-width:420px;background:rgba(19,23,34,0.96);border:1px solid #3b82f6;box-shadow:0 12px 36px rgba(0,0,0,0.6);border-radius:8px;padding:14px 18px;z-index:9999999;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;';
            overlay.innerHTML = `<div style="font-size:13.5px;font-weight:700;color:#60a5fa;margin-bottom:6px;">⚡ Session Auto-Healer Active</div><div style="font-size:12px;line-height:1.5;color:#cbd5e1;">V8 memory reached <strong>${mem.usedMB} MB</strong>. Reloading cleanly in <span id="tv-auto-heal-countdown" style="color:#60a5fa;font-weight:700;">3</span>s.</div>`;
            document.body.appendChild(overlay);
            let rem = 3;
            const iv = setInterval(() => {
                rem--;
                const el = document.getElementById('tv-auto-heal-countdown');
                if (el) el.textContent = String(rem);
                if (rem <= 0) { clearInterval(iv); window.location.reload(); }
            }, 1000);
        }
    };

    window.TVFlightRecorderExportLog = function (fr, label = 'manual', isAutoHourly = false) {
        if (!fr) return;
        try {
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const timeStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
            const filename = `tv_flight_record_${fr.sessionId}_${label}_${timeStr}.json`;
            const exportPayload = {
                metadata: {
                    sessionId: fr.sessionId, exportedAt: now.toISOString(), exportType: isAutoHourly ? 'hourly_automated_checkpoint' : 'manual_export',
                    sessionStartTime: new Date(fr.startTime).toISOString(), uptimeMinutes: Math.floor((Date.now() - fr.startTime) / 60000),
                    userAgent: navigator.userAgent
                },
                diagnosis: fr.analyzeTelemetry(fr.timeline, fr.errors),
                latestSnapshot: fr.takeSnapshot(),
                timeline: fr.timeline,
                errorLogs: fr.errors,
                consoleLogs: fr.consoleLogs || [],
                uiEvents: getCombinedUiEvents(fr),
                notifications: fr.notifications || []
            };
            fr.saveCheckpointToIndexedDB({ id: `${fr.sessionId}_${label}_${Date.now()}`, sessionId: fr.sessionId, timestamp: Date.now(), label, data: exportPayload });
            const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none'; a.href = url; a.download = filename;
            document.body.appendChild(a); a.click();
            setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 2000);
            fr.showToast(`💾 ${isAutoHourly ? 'Hourly Checkpoint Saved' : 'Flight Log Exported'}: ${filename}`);
        } catch (err) {
            console.error('[FlightRecorder] Failed to export flight log:', err);
        }
    };
})(window);
