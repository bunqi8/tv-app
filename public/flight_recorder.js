/**
 * Ultimate TradingView Frontend - Blackbox Flight Recorder & Crash Forensics Engine
 * 
 * Features:
 *  - Continuous 5-second telemetry heartbeat (V8 Heap, DOM nodes, Bar caches, WebSockets)
 *  - Synchronous localStorage ring-buffer (survives browser renderer process crash / "Aw, Snap!")
 *  - IndexedDB cumulative checkpoint store (preserves multi-day histories without quota issues)
 *  - 1-Hour Automated Flight Log Downloader (auto-exports timestamped JSON files while unattended overnight)
 *  - Automatic Post-Mortem Crash Autopsy on reload (detects abnormal termination, diagnoses root cause, renders forensic modal)
 *  - Sleek, compact bottom-right live HUD with interactive Diagnostics Inspector
 * 
 * Zero external dependencies. Safe against null/undefined.
 */

(function() {
    'use strict';

    if (window.__TV_FLIGHT_RECORDER_INSTALLED__) return;
    window.__TV_FLIGHT_RECORDER_INSTALLED__ = true;

    const STORAGE_KEY_SESSION = 'tv_fr_session_current';
    const STORAGE_KEY_LAST_CRASH = 'tv_fr_last_crash_report';
    const STORAGE_KEY_TIMELINE = 'tv_fr_timeline_ring';
    const STORAGE_KEY_ERRORS = 'tv_fr_errors_ring';
    const STORAGE_KEY_SETTINGS = 'tv_fr_settings';
    const DB_NAME = 'TV_FlightRecorder_DB';
    const DB_VERSION = 2;
    const STORE_CHECKPOINTS = 'hourly_checkpoints';
    const STORE_SLOW_BOOTS = 'slow_boot_reports';
    const SLOW_BOOT_CHART_READY_MS = 5000;
    const SLOW_BOOT_WIDGET_STALL_MS = 4000;
    const SLOW_BOOT_FREEZE_MS = 600;
    const SLOW_BOOT_SAFETY_CHECK_MS = 12000;

    const HEARTBEAT_INTERVAL_MS = 5000;         // 5 seconds
    const TIMELINE_MAX_ITEMS = 1440;             // 2 hours at 5s interval
    const ERRORS_MAX_ITEMS = 250;                // Last 250 grouped console/network errors & warnings
    const DEFAULT_AUTO_DL_INTERVAL_MS = 3600000; // 1 hour

    class FlightRecorder {
        constructor() {
            this.sessionId = 'sess_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7);
            this.startTime = Date.now();
            this.lastHeartbeatTime = Date.now();
            this.hourCount = 0;
            this.db = null;

            // Load user preferences
            this.settings = this.loadSettings();

            // In-memory ring buffers (mirrored to localStorage)
            this.timeline = [];
            this.errors = [];
            this._rawArgsById = new Map();
            this._origConsole = null;
            this._hudLogTimer = null;

            // UI elements
            this.hudPill = null;
            this.inspectorModal = null;
            this.autopsyModal = null;
            this._pendingSlowBootReport = null;
            this._pendingCrashAutopsy = null;
            this._bootState = {
                marks: [],
                longTasks: [],
                maxLongTaskMs: 0,
                chartReadyMs: null,
                bootWidgetMs: null,
                slowBootSaved: false,
                lastReport: null,
                longTaskObserver: null
            };

            // Initialize IndexedDB in background
            this.initIndexedDB();

            // Monitor initial chart boot passively (saves ONLY on significant delay)
            this.initSlowBootMonitor();

            // Intercept console & window errors
            this.installErrorInterceptors();

            // Check for previous session crash before overwriting session
            this.checkPreviousSessionCrash();

            // Register current session
            this.registerSessionStart();

            // Start heartbeat and hourly auto-downloader
            this.startHeartbeat();
            this.startHourlyDownloader();

            // Register orderly shutdown listeners
            this.installShutdownHandlers();

            // Mount HUD once DOM is ready
            this.initHUD();
        }

        // ==========================================
        // 1. Storage & Settings
        // ==========================================

        loadSettings() {
            try {
                const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
                if (raw) return JSON.parse(raw);
            } catch (_) {}
            return {
                autoDownloadHourly: false,
                autoDownloadIntervalMs: DEFAULT_AUTO_DL_INTERVAL_MS,
                enableHUD: true
            };
        }

        saveSettings() {
            try {
                localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(this.settings));
            } catch (_) {}
        }

        initIndexedDB() {
            try {
                if (!window.indexedDB) return;
                const req = window.indexedDB.open(DB_NAME, DB_VERSION);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
                        db.createObjectStore(STORE_CHECKPOINTS, { keyPath: 'id' });
                    }
                    if (!db.objectStoreNames.contains(STORE_SLOW_BOOTS)) {
                        db.createObjectStore(STORE_SLOW_BOOTS, { keyPath: 'id' });
                    }
                };
                req.onsuccess = (e) => {
                    this.db = e.target.result;
                    if (this._pendingSlowBootReport) {
                        const pending = this._pendingSlowBootReport;
                        this._pendingSlowBootReport = null;
            this._pendingCrashAutopsy = null;
                        this.saveSlowBootToIndexedDB(pending);
                    }
                };
            } catch (_) {}
        }

        saveCheckpointToIndexedDB(checkpoint) {
            if (!this.db) return;
            try {
                const tx = this.db.transaction([STORE_CHECKPOINTS], 'readwrite');
                const store = tx.objectStore(STORE_CHECKPOINTS);
                store.put(checkpoint);
            } catch (_) {}
        }

        // ==========================================
        // 1b. Non-Sensitive Slow-Boot Only Recorder
        // ==========================================

        _perfNow() {
            try {
                return (window.performance && typeof window.performance.now === 'function')
                    ? Math.round(window.performance.now())
                    : Math.max(0, Date.now() - this.startTime);
            } catch (_) {
                return 0;
            }
        }

        _maskSensitiveText(str, maxLen = 48) {
            if (typeof str !== 'string') return '';
            return str
                .replace(/https?:\/\/[^/\s]+\.trycloudflare\.com/gi, 'https://<tunnel-redacted>')
                .replace(/\b(?:ghp|gho|ghs|ghu|hf)_[A-Za-z0-9_-]{8,}\b/g, '<token-redacted>')
                .replace(/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, '<token-redacted>')
                .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?\b/g, '<jwt-redacted>')
                .replace(/\bgw_\d{4}-[A-Za-z]{3}-\d{2}_[A-Za-z0-9_-]+/g, '<gw-redacted>')
                .replace(/\d{6,}/g, '<id>')
                .slice(0, maxLen);
        }

        _sanitizeBootMeta(meta) {
            if (!meta || typeof meta !== 'object') return undefined;
            const out = {};
            const keys = Object.keys(meta).slice(0, 6);
            for (const k of keys) {
                const v = meta[k];
                if (typeof v === 'number' && Number.isFinite(v)) {
                    out[k] = Math.round(v);
                } else if (typeof v === 'boolean') {
                    out[k] = v;
                } else if (typeof v === 'string' && v.length <= 36 && /^[A-Za-z0-9_.:/\- ]+$/.test(v)) {
                    out[k] = this._maskSensitiveText(v, 36);
                }
            }
            return Object.keys(out).length ? out : undefined;
        }

        _sanitizeResourceName(rawUrl) {
            try {
                const u = new URL(String(rawUrl), window.location.origin);
                if (u.origin === window.location.origin) {
                    const cleanPath = this._maskSensitiveText(u.pathname.replace(/^\/+/, ''), 64);
                    return cleanPath || 'index.html';
                }
                const host = u.hostname.toLowerCase();
                if (host.endsWith('.trycloudflare.com')) {
                    return `https://<tunnel-redacted>${this._maskSensitiveText(u.pathname, 32)}`;
                }
                if (host.includes('github.com') || host.includes('githubusercontent.com')) {
                    return `https://${host}/<path-redacted>`;
                }
                if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
                    return `http://<private-host>${this._maskSensitiveText(u.pathname, 24)}`;
                }
                return `${u.protocol}//${host}${this._maskSensitiveText(u.pathname, 32)}`;
            } catch (_) {
                return '<resource>';
            }
        }

        _sanitizeStorageAudit() {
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
                    if (bytes >= 4096) {
                        topKeys.push({
                            key: this._maskSensitiveText(k, 48),
                            kb: +(bytes / 1024).toFixed(1)
                        });
                    }
                }
                topKeys.sort((a, b) => b.kb - a.kb);
            } catch (_) {}
            return {
                keyCount,
                totalKB: +(totalBytes / 1024).toFixed(1),
                topKeys: topKeys.slice(0, 10)
            };
        }

        _getUserAgentFamily() {
            const ua = (navigator.userAgent || '').toLowerCase();
            if (ua.includes('edg/')) return 'Edge';
            if (ua.includes('chrome/') || ua.includes('chromium/')) return 'Chromium';
            if (ua.includes('firefox/')) return 'Firefox';
            if (ua.includes('safari/')) return 'Safari';
            return 'Other';
        }

        initSlowBootMonitor() {
            try {
                if (typeof PerformanceObserver === 'function') {
                    const supported = PerformanceObserver.supportedEntryTypes || [];
                    if (supported.includes('longtask')) {
                        const obs = new PerformanceObserver((list) => {
                            if (this._bootState.chartReadyMs !== null) return;
                            for (const entry of list.getEntries()) {
                                const dur = Math.round(entry.duration || 0);
                                if (dur > this._bootState.maxLongTaskMs) {
                                    this._bootState.maxLongTaskMs = dur;
                                }
                                if (dur >= 100 && this._bootState.longTasks.length < 20) {
                                    this._bootState.longTasks.push({
                                        startMs: Math.round(entry.startTime || 0),
                                        durationMs: dur
                                    });
                                }
                            }
                        });
                        obs.observe({ entryTypes: ['longtask'] });
                        this._bootState.longTaskObserver = obs;
                    }
                }
            } catch (_) {}

            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', () => this.markBootPhase('dom_content_loaded'), { once: true });
            } else {
                this.markBootPhase('dom_content_loaded');
            }

            setTimeout(() => {
                if (this._bootState.chartReadyMs === null && !this._bootState.slowBootSaved) {
                    this.maybeRecordSlowBoot('watchdog_timeout');
                }
            }, SLOW_BOOT_SAFETY_CHECK_MS);
        }

        markBootPhase(name, meta) {
            if (!name || !this._bootState) return;
            const atMs = this._perfNow();
            const safeMeta = this._sanitizeBootMeta(meta);
            if (this._bootState.marks.length < 40) {
                this._bootState.marks.push(safeMeta ? { name: String(name).slice(0, 40), atMs, meta: safeMeta } : { name: String(name).slice(0, 40), atMs });
            }
            if (name === 'bootWidget_call' && this._bootState.bootWidgetMs === null) {
                this._bootState.bootWidgetMs = atMs;
            }
            if (name === 'chart_ready' && this._bootState.chartReadyMs === null) {
                this._bootState.chartReadyMs = atMs;
                if (this._bootState.longTaskObserver) {
                    try { this._bootState.longTaskObserver.disconnect(); } catch (_) {}
                    this._bootState.longTaskObserver = null;
                }
                this.maybeRecordSlowBoot('chart_ready');
            }
        }

        buildSanitizedSlowBootReport(reasons) {
            const p = window.performance;
            const nav = (p && typeof p.getEntriesByType === 'function') ? p.getEntriesByType('navigation')[0] : null;
            const resources = (p && typeof p.getEntriesByType === 'function') ? p.getEntriesByType('resource') : [];
            const slowResources = [];
            for (const r of resources) {
                const dur = Math.round(r.duration || 0);
                if (dur >= 150 || r.initiatorType === 'script') {
                    slowResources.push({
                        name: this._sanitizeResourceName(r.name),
                        type: String(r.initiatorType || 'other').slice(0, 16),
                        durationMs: dur,
                        ttfbMs: Math.max(0, Math.round((r.responseStart || 0) - (r.requestStart || 0))),
                        dlMs: Math.max(0, Math.round((r.responseEnd || 0) - (r.responseStart || 0))),
                        transferKB: r.transferSize ? +(r.transferSize / 1024).toFixed(1) : 0
                    });
                }
            }
            slowResources.sort((a, b) => b.durationMs - a.durationMs);

            const chartReadyMs = this._bootState.chartReadyMs;
            const bootWidgetMs = this._bootState.bootWidgetMs;
            const widgetPhaseMs = (chartReadyMs !== null && bootWidgetMs !== null)
                ? Math.max(0, chartReadyMs - bootWidgetMs)
                : null;

            return {
                id: 'slow_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                schema: 'tv_slow_boot_v1',
                recordedAt: new Date().toISOString(),
                reasons: reasons.slice(0, 6),
                summary: {
                    chartReadyMs,
                    elapsedMs: this._perfNow(),
                    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd || 0) : null,
                    bootWidgetMs,
                    widgetPhaseMs,
                    maxLongTaskMs: this._bootState.maxLongTaskMs,
                    longTaskCount: this._bootState.longTasks.length,
                    navType: nav ? String(nav.type || 'unknown') : 'unknown',
                    ttfbMs: nav ? Math.max(0, Math.round((nav.responseStart || 0) - (nav.requestStart || 0))) : null,
                    htmlDownloadMs: nav ? Math.max(0, Math.round((nav.responseEnd || 0) - (nav.responseStart || 0))) : null
                },
                milestones: this._bootState.marks.slice(),
                slowResources: slowResources.slice(0, 25),
                longTasks: this._bootState.longTasks.slice(0, 15),
                storageAudit: this._sanitizeStorageAudit(),
                userAgentFamily: this._getUserAgentFamily()
            };
        }

        maybeRecordSlowBoot(triggerSource) {
            if (!this._bootState || this._bootState.slowBootSaved) return;
            const elapsedMs = this._perfNow();
            const chartReadyMs = this._bootState.chartReadyMs;
            const widgetPhaseMs = (chartReadyMs !== null && this._bootState.bootWidgetMs !== null)
                ? Math.max(0, chartReadyMs - this._bootState.bootWidgetMs)
                : null;
            const reasons = [];
            if (chartReadyMs !== null && chartReadyMs > SLOW_BOOT_CHART_READY_MS) {
                reasons.push(`chart_ready_${chartReadyMs}ms_gt_${SLOW_BOOT_CHART_READY_MS}ms`);
            }
            if (widgetPhaseMs !== null && widgetPhaseMs > SLOW_BOOT_WIDGET_STALL_MS) {
                reasons.push(`widget_stall_${widgetPhaseMs}ms_gt_${SLOW_BOOT_WIDGET_STALL_MS}ms`);
            }
            if (this._bootState.maxLongTaskMs > SLOW_BOOT_FREEZE_MS) {
                reasons.push(`freeze_${this._bootState.maxLongTaskMs}ms_gt_${SLOW_BOOT_FREEZE_MS}ms`);
            }
            if (chartReadyMs === null && triggerSource === 'watchdog_timeout') {
                reasons.push(`chart_not_ready_after_${elapsedMs}ms`);
            }
            if (!reasons.length) return;

            this._bootState.slowBootSaved = true;
            const report = this.buildSanitizedSlowBootReport(reasons);
            this._bootState.lastReport = report;
            this.saveSlowBootToIndexedDB(report);

            // Only show the warning toast when total boot actually exceeds 5s or watchdog times out
            const shouldToast = triggerSource === 'watchdog_timeout'
                || (chartReadyMs !== null && chartReadyMs > SLOW_BOOT_CHART_READY_MS)
                || this._bootState.maxLongTaskMs > SLOW_BOOT_FREEZE_MS;
            if (!shouldToast) return;

            const showToast = () => this.showSlowBootToast(report);
            if (document.body) {
                showToast();
            } else {
                document.addEventListener('DOMContentLoaded', showToast, { once: true });
            }
        }

        saveSlowBootToIndexedDB(report) {
            if (!this.db) {
                this._pendingSlowBootReport = report;
                return;
            }
            try {
                const tx = this.db.transaction([STORE_SLOW_BOOTS], 'readwrite');
                const store = tx.objectStore(STORE_SLOW_BOOTS);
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
        }

        downloadSlowBootReport(report) {
            const target = report || this._bootState.lastReport;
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
        }

        showSlowBootToast(report) {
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
                        onClick: () => this.downloadSlowBootReport(report)
                    }
                ]
            });
        }

        // ==========================================
        // 2. Error & Console Interception
        // ==========================================

        _formatConsoleArgs(args) {
            // Strip CSS %c format directives so library logs read cleanly
            const out = [];
            for (let i = 0; i < args.length; i++) {
                const a = args[i];
                if (typeof a === 'string' && a.includes('%c') && i + 1 < args.length && typeof args[i + 1] === 'string') {
                    const cleaned = a.replace(/%c/g, '').trim();
                    if (cleaned) out.push(cleaned);
                    i++; // skip paired CSS string
                    continue;
                }
                if (a instanceof Error) {
                    out.push(a.stack ? String(a.stack) : `${a.name}: ${a.message}`);
                } else if (typeof a === 'string') {
                    out.push(a);
                } else {
                    try {
                        const seen = new WeakSet();
                        out.push(JSON.stringify(a, (k, v) => {
                            if (v && typeof v === 'object') {
                                if (seen.has(v)) return '[Circular]';
                                seen.add(v);
                            }
                            return v;
                        }, 2));
                    } catch (_) {
                        out.push(String(a));
                    }
                }
            }
            return out.join(' ').trim().slice(0, 1400);
        }

        _extractStackMeta(rawStack) {
            if (!rawStack || typeof rawStack !== 'string') return { source: '', stack: null };
            const lines = rawStack.split('\n').map((l) => l.trim()).filter(Boolean);
            const clean = [];
            let source = '';
            for (const ln of lines) {
                if (ln === 'Error' || ln.includes('flight_recorder.js') || ln.includes('_tvStaleSourceWarnGuard')) continue;
                const pretty = ln
                    .replace(/https?:\/\/[^/\s]+\/tv-app\/previews\/[^/\s]+\//g, '')
                    .replace(/https?:\/\/[^/\s]+\/tv-app\//g, '')
                    .replace(/https?:\/\/[^/\s]+\//g, '')
                    .replace(/\?v=[^:)\s]+/g, '');
                if (!source) {
                    const m = pretty.match(/([^\s(/]+:\d+:\d+)/);
                    if (m) source = m[1];
                }
                clean.push(pretty);
                if (clean.length >= 8) break;
            }
            return { source, stack: clean.length ? clean.join('\n') : null };
        }

        _cleanErrUrl(u){try{const p=new URL(String(u),location.href),q=new URLSearchParams(p.search);for(const k of['token','shield_token','key','api_key','secret'])if(q.has(k))q.set(k,'…');const s=q.toString();return(p.host===location.host?'':p.host)+p.pathname+(s?'?'+s:'');}catch(_){return String(u||'').slice(0,140);}}
        _hookWin(win){
            if(!win||win.__tvFrWinHooked)return;
            const self=this;
            try{win.__tvFrWinHooked=true;}catch(_){return;}
            win.addEventListener('error',(e)=>{
                if(e&&e.target&&e.target!==win){
                    const el=e.target,u=el.src||el.href||'';
                    if(u){const cu=self._cleanErrUrl(u);self.recordError({level:'error',type:'resource_error',message:`Failed <${String(el.tagName||'asset').toLowerCase()}> ${cu}`,source:cu,time:Date.now()});}
                    return;
                }
                const fc=String(e.filename||'unknown').replace(/https?:\/\/[^/]+\/(?:tv-app\/)?/,'').replace(/\?v=[^:]+/,'');
                const {stack}=self._extractStackMeta(e.error&&e.error.stack?e.error.stack:'');
                self.recordError({level:'error',type:'uncaught_exception',message:e.message||String(e),filename:e.filename||'unknown',lineno:e.lineno||0,colno:e.colno||0,source:fc&&e.lineno?`${fc}:${e.lineno}${e.colno?':'+e.colno:''}`:fc,stack:stack||(e.error&&e.error.stack?e.error.stack.slice(0,800):null),time:Date.now()});
            },true);
            win.addEventListener('unhandledrejection',(e)=>{
                const r=(e&&e.reason)||{},m=self._extractStackMeta(r.stack||'');
                self.recordError({level:'error',type:'unhandled_rejection',message:r.message||String(r),source:m.source,stack:m.stack||(r.stack?String(r.stack).slice(0,800):null),time:Date.now()});
            });
            try{
                const oc=win.console;if(!oc)return;
                const oe=oc.error,ow=oc.warn;
                if(win===window&&!self._origConsole)self._origConsole={error:oe.bind(oc),warn:ow.bind(oc),log:oc.log?oc.log.bind(oc):()=>{},group:oc.group?oc.group.bind(oc):null,groupEnd:oc.groupEnd?oc.groupEnd.bind(oc):null};
                const cap=(lvl,tp,fn,args)=>{try{const msg=self._formatConsoleArgs(args),ea=args.find(a=>a instanceof Error&&a.stack),m=self._extractStackMeta(ea?ea.stack:(new Error()).stack);self.recordError({level:lvl,type:tp,message:msg||`[Empty ${tp}]`,source:m.source,stack:m.stack,time:Date.now()},args);}catch(_){}return fn.apply(oc,args);};
                oc.error=function(...a){return cap('error','console_error',oe,a);};
                oc.warn=function(...a){return cap('warn','console_warn',ow,a);};
            }catch(_){}
        }
        _scanIframes(){try{const f=document.querySelectorAll?document.querySelectorAll('iframe'):[];for(let i=0;i<f.length;i++)try{if(f[i].contentWindow)this._hookWin(f[i].contentWindow);}catch(_){}}catch(_){}}
        installErrorInterceptors(){
            const self=this;this._hookWin(window);
            if(!window.__tvFrNetHooked&&typeof window.fetch==='function'){
                window.__tvFrNetHooked=true;const origF=window.fetch.bind(window);
                window.fetch=function(input,init){
                    const url=typeof input==='string'?input:(input&&input.url||''),mtd=((init&&init.method)||(input&&input.method)||'GET').toUpperCase(),sil=Boolean(init&&init._tvFrSilent),m=sil?{source:'',stack:null}:self._extractStackMeta((new Error()).stack);
                    return origF(input,init).then((res)=>{if(!sil&&res&&!res.ok&&res.status>=400)self.recordError({level:'error',type:'http_error',message:`${mtd} ${self._cleanErrUrl(url)} — HTTP ${res.status}${res.statusText?' '+res.statusText:''}`,source:m.source,stack:m.stack,time:Date.now()});return res;},(err)=>{if(!sil&&(!err||err.name!=='AbortError'))self.recordError({level:'error',type:'network_error',message:`${mtd} ${self._cleanErrUrl(url)} — ${(err&&err.message)||String(err||'Failed to fetch')}`,source:m.source,stack:m.stack,time:Date.now()});throw err;});
                };
            }
            if(!window.__tvFrWsHooked&&typeof window.WebSocket==='function'){
                window.__tvFrWsHooked=true;const NWS=window.WebSocket;
                window.WebSocket=class extends NWS{
                    constructor(url,p){super(url,p);const cu=self._cleanErrUrl(url),m=self._extractStackMeta((new Error()).stack);let se=false;
                    this.addEventListener('error',()=>{se=true;self.recordError({level:'error',type:'ws_error',message:`WebSocket '${cu}' connection failed`,source:m.source,stack:m.stack,time:Date.now()});});
                    this.addEventListener('close',(ev)=>{if(ev&&!ev.wasClean&&!se&&ev.code>=1006)self.recordError({level:'error',type:'ws_error',message:`WebSocket '${cu}' closed (${ev.code})`,source:m.source,stack:m.stack,time:Date.now()});});}
                };
            }
        }
        recordError(errObj,rawArgs){
            if(!errObj)return;
            const now=Number(errObj.time||Date.now()),lvl=errObj.level||(errObj.type==='console_warn'?'warn':'error'),norm={...errObj,level:lvl,time:now,count:Number(errObj.count||1)};
            let mi=-1;
            for(let i=this.errors.length-1;i>=Math.max(0,this.errors.length-25);i--){
                const it=this.errors[i];
                if(it&&it.level===norm.level&&it.type===norm.type&&it.message===norm.message&&(it.source||'')===(norm.source||'')&&(now-Number(it.time||0))<60000){mi=i;break;}
            }
            let eid='';
            if(mi>=0){
                const h=this.errors[mi];if(!h.firstTime)h.firstTime=h.time;h.count=Number(h.count||1)+1;h.time=now;eid=h.id;
                if(mi!==this.errors.length-1){this.errors.splice(mi,1);this.errors.push(h);}
            }else{
                eid='err_'+now.toString(36)+'_'+Math.random().toString(36).slice(2,6);norm.id=eid;this.errors.push(norm);
                if(this.errors.length>ERRORS_MAX_ITEMS){const d=this.errors.shift();if(d&&d.id)this._rawArgsById.delete(d.id);}
            }
            if (Array.isArray(rawArgs) && eid) {
                this._rawArgsById.set(eid, rawArgs.slice(0, 8));
                if (this._rawArgsById.size > 60) {
                    const firstKey = this._rawArgsById.keys().next().value;
                    if (firstKey) this._rawArgsById.delete(firstKey);
                }
            }
            try {
                localStorage.setItem(STORAGE_KEY_ERRORS, JSON.stringify(this.errors));
            } catch (_) {}
            if (!this._hudLogTimer) {
                this._hudLogTimer = setTimeout(() => {
                    this._hudLogTimer = null;
                    try { this.updateHUD(this.takeSnapshot()); } catch (_) {}
                    try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
                }, 80);
            }
        }

        getConsoleCounts() {
            let errCount = 0;
            let warnCount = 0;
            for (const e of (this.errors || [])) {
                if (!e) continue;
                const c = Math.max(1, Number(e.count || 1));
                if (e.level === 'warn' || e.type === 'console_warn') warnCount += c;
                else errCount += c;
            }
            return { errCount, warnCount, entryCount: (this.errors || []).length };
        }

        clearErrors() {
            this.errors = [];
            if (this._rawArgsById) this._rawArgsById.clear();
            try { localStorage.removeItem(STORAGE_KEY_ERRORS); } catch (_) {}
            try { this.updateHUD(this.takeSnapshot()); } catch (_) {}
            try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
        }

        // ==========================================
        // 3. Telemetry Snapshot & Heartbeat
        // ==========================================

        takeSnapshot() {
            const now = Date.now();

            // 1. Memory stats via Chrome performance.memory
            let mem = null;
            if (window.performance && window.performance.memory) {
                const pMem = window.performance.memory;
                mem = {
                    usedMB: Math.round((pMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10,
                    totalMB: Math.round((pMem.totalJSHeapSize / (1024 * 1024)) * 10) / 10,
                    limitMB: Math.round((pMem.jsHeapSizeLimit / (1024 * 1024)) * 10) / 10,
                    pctOfLimit: Math.round((pMem.usedJSHeapSize / pMem.jsHeapSizeLimit) * 100)
                };
            }

            // 2. DOM metrics + attach same-origin iframe error listeners
            this._scanIframes();
            const domCount = document.getElementsByTagName ? document.getElementsByTagName('*').length : 0;
            const iframes = document.querySelectorAll ? document.querySelectorAll('iframe').length : 0;
            const canvases = document.querySelectorAll ? document.querySelectorAll('canvas').length : 0;

            // 3. Chart & Datafeed caches
            let barCacheKeys = 0;
            let totalBarsApprox = 0;
            if (window._barsCache) {
                const keys = Object.keys(window._barsCache);
                barCacheKeys = keys.length;
                for (let i = 0; i < Math.min(keys.length, 30); i++) {
                    const b = window._barsCache[keys[i]];
                    if (Array.isArray(b)) totalBarsApprox += b.length;
                }
            }

            let lastBarKeys = 0;
            if (window._tvLastBar) {
                lastBarKeys = Object.keys(window._tvLastBar).length;
            }

            // 4. Broker / WebSockets stats
            let mt5Conns = 0;
            let mt5Accounts = 0;
            if (window.MT5API) {
                if (Array.isArray(window.MT5API.endpoints)) {
                    mt5Conns = window.MT5API.endpoints.filter(e => {
                        if (!e || !e.enabled) return false;
                        const sock = window.MT5API.wsSockets ? window.MT5API.wsSockets.get(e.id) : null;
                        return (sock && sock.readyState === WebSocket.OPEN) || e.status === 'online';
                    }).length;
                }
                if (Array.isArray(window.MT5API.accounts)) {
                    mt5Accounts = window.MT5API.accounts.filter(a => a && (a.is_connected || a.connected)).length;
                }
            }

            let fyersConnected = false;
            if (window.FyersAPI && window.FyersAPI.ws && window.FyersAPI.ws.readyState === 1) {
                fyersConnected = true;
            }

            return {
                t: now,
                mem: mem,
                dom: { total: domCount, iframes: iframes, canvases: canvases },
                cache: { keys: barCacheKeys, bars: totalBarsApprox, lastBars: lastBarKeys },
                net: { mt5Conns, mt5Accounts, fyers: fyersConnected },
                recentErrorsCount: this.errors.length
            };
        }

        startHeartbeat() {
            this.heartbeatTimer = setInterval(() => {
                try {
                    const snapshot = this.takeSnapshot();
                    this.lastHeartbeatTime = snapshot.t;

                    // Append to rolling timeline
                    this.timeline.push(snapshot);
                    if (this.timeline.length > TIMELINE_MAX_ITEMS) {
                        this.timeline.shift();
                    }

                    // Synchronously update localStorage
                    localStorage.setItem(STORAGE_KEY_TIMELINE, JSON.stringify(this.timeline));

                    // Update session record
                    const sessionData = {
                        sessionId: this.sessionId,
                        startTime: this.startTime,
                        lastHeartbeatTime: this.lastHeartbeatTime,
                        orderlyShutdown: false,
                        uptimeSec: Math.floor((this.lastHeartbeatTime - this.startTime) / 1000),
                        finalMem: snapshot.mem,
                        finalDom: snapshot.dom,
                        finalCache: snapshot.cache,
                        userAgent: navigator.userAgent
                    };
                    localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(sessionData));

                    // Update HUD display
                    this.updateHUD(snapshot);

                    // Multi-Tier Proactive Auto-Healer & Circuit-Breaker:
                    // Stage 1 (Memory >= 2200 MB / ~52% limit): Defensive cache & stream reset
                    // Stage 2 (Memory >= 2800 MB / ~67% limit): Deep flush & bridge socket reconnection
                    // Stage 3 (Memory >= 3400 MB / ~82% limit): Orderly state preservation & auto-reload before browser OOM kill
                    if (snapshot.mem) {
                        if (snapshot.mem.pctOfLimit >= 82 || snapshot.mem.usedMB >= 3400) {
                            this.triggerStage3AutoReloadCircuitBreaker(snapshot.mem);
                        } else if (snapshot.mem.pctOfLimit >= 67 || snapshot.mem.usedMB >= 2800) {
                            this.triggerStage2DeepPurge(snapshot.mem);
                        } else if (snapshot.mem.pctOfLimit >= 52 || snapshot.mem.usedMB >= 2200) {
                            this.triggerStage1DefensivePurge(snapshot.mem);
                        }
                    }
                } catch (_) {}
            }, HEARTBEAT_INTERVAL_MS);
        }

        triggerStage1DefensivePurge(mem) {
            const now = Date.now();
            if (this._lastStage1Purge && (now - this._lastStage1Purge < 90000)) return;
            this._lastStage1Purge = now;

            console.warn(`[FlightRecorder] ⚡ Tier-1 Proactive Auto-Heal: Memory at ${mem.usedMB} MB (${mem.pctOfLimit}% limit). Executing defensive cache & stream cleanup...`);

            this.recordError({
                type: 'auto_heal_stage1',
                message: `Tier-1 Memory Hygiene triggered at ${mem.usedMB} MB (${mem.pctOfLimit}% limit)`,
                time: now
            });

            // 1. Purge historical caches for all symbols except the active chart symbol
            let activeSym = '';
            try {
                if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                    activeSym = (window.tvWidget.activeChart().symbol() || '').replace(/[^A-Za-z0-9_]/g, '');
                }
            } catch (_) {}

            if (window._barsCache) {
                const keys = Object.keys(window._barsCache);
                for (let i = 0; i < keys.length; i++) {
                    const k = keys[i];
                    if (!activeSym || !k.includes(activeSym)) {
                        delete window._barsCache[k];
                    }
                }
            }

            // 2. Request TradingView to rerequest active series data (flushes stale barset)
            // Defer series reset while user is actively focused unless memory crosses 2,600 MB,
            // and never invoke onResetCacheNeededCallback directly (which can unhook real-time streaming).
            const isUserFocused = (window.TVFocusTracker && typeof window.TVFocusTracker.isFocusedAndActive === 'function')
                ? window.TVFocusTracker.isFocusedAndActive()
                : (!document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus()));

            if (!isUserFocused || mem.usedMB >= 2600) {
                try {
                    if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                        const chart = window.tvWidget.activeChart();
                        if (chart && typeof chart.resetData === 'function') {
                            chart.resetData();
                        }
                    }
                } catch (_) {}
            }

            if (window.gc) {
                try { window.gc(); } catch (_) {}
            }
        }

        triggerStage2DeepPurge(mem) {
            const now = Date.now();
            if (this._lastStage2Purge && (now - this._lastStage2Purge < 90000)) return;
            this._lastStage2Purge = now;

            console.warn(`[FlightRecorder] 🚨 Tier-2 Auto-Heal Deep Purge: Memory at ${mem.usedMB} MB (${mem.pctOfLimit}% limit). Flushing sockets and resetting engine buffers...`);

            this.recordError({
                type: 'auto_heal_stage2',
                message: `Tier-2 Deep Purge triggered at ${mem.usedMB} MB (${mem.pctOfLimit}% limit)`,
                time: now
            });

            this.triggerStage1DefensivePurge(mem);

            // Reconnect MT5 WebSockets to flush buffered frames
            if (window.MT5API && typeof window.MT5API.reconnectWebSocket === 'function') {
                try { window.MT5API.reconnectWebSocket(); } catch (_) {}
            }
            if (window.FyersAPI && typeof window.FyersAPI.reconnectWebSocket === 'function') {
                try { window.FyersAPI.reconnectWebSocket(); } catch (_) {}
            }

            this.showToast(`⚡ Auto-Healer: Deep memory purge executed (${mem.usedMB} MB)`);
        }

        triggerStage3AutoReloadCircuitBreaker(mem) {
            if (this._stage3ReloadTriggered) return;
            this._stage3ReloadTriggered = true;

            console.error(`[FlightRecorder] 🚨🚨 CRITICAL CIRCUIT-BREAKER: Memory reached ${mem.usedMB} MB (${mem.pctOfLimit}% limit). Executing orderly auto-reload to protect session state against Chrome OOM kill...`);

            this.recordError({
                type: 'auto_heal_stage3_reload',
                message: `Critical Circuit-Breaker: Orderly session refresh triggered at ${mem.usedMB} MB (${mem.pctOfLimit}% limit)`,
                time: Date.now()
            });

            // 1. Mark session as orderly with autoHealReload flag so autopsy modal knows this was intentional
            try {
                const raw = localStorage.getItem(STORAGE_KEY_SESSION);
                if (raw) {
                    const sess = JSON.parse(raw);
                    sess.orderlyShutdown = true;
                    sess.autoHealReload = true;
                    sess.shutdownTime = Date.now();
                    sess.finalMem = mem;
                    localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(sess));
                }
            } catch (_) {}

            // 2. Persist chart layout & state
            if (window.tvWidget && typeof window.tvWidget.saveChartToServer === 'function') {
                try { window.tvWidget.saveChartToServer(); } catch (_) {}
            }

            // 3. Save emergency checkpoint to IndexedDB and export file
            try {
                this.exportAndDownloadLog('auto_heal_checkpoint', false);
            } catch (_) {}

            // 4. Show visual countdown overlay
            const overlay = document.createElement('div');
            overlay.id = 'tv-auto-heal-notice';
            overlay.style.cssText = `
                position: fixed;
                top: 20px;
                right: 20px;
                max-width: 420px;
                background: rgba(19, 23, 34, 0.96);
                border: 1px solid #3b82f6;
                box-shadow: 0 12px 36px rgba(0,0,0,0.6);
                border-radius: 8px;
                padding: 14px 18px;
                z-index: 9999999;
                color: #ffffff;
                font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif;
            `;
            overlay.innerHTML = `
                <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 8px;">
                    <span style="font-size: 18px;">⚡</span>
                    <span style="font-size: 13.5px; font-weight: 700; color: #60a5fa;">Session Auto-Healer Active</span>
                </div>
                <div style="font-size: 12px; line-height: 1.5; color: #cbd5e1; margin-bottom: 10px;">
                    V8 memory reached <strong>${mem.usedMB} MB</strong>. Performing a seamless, state-preserving refresh in <span id="tv-auto-heal-countdown" style="color: #60a5fa; font-weight: 700;">3</span>s to prevent browser tab crash. All drawings and layouts are saved.
                </div>
                <div style="height: 3px; background: rgba(255,255,255,0.1); border-radius: 2px; overflow: hidden;">
                    <div style="height: 100%; background: #3b82f6; width: 100%;"></div>
                </div>
            `;
            document.body.appendChild(overlay);

            let remainingSec = 3;
            const cdInterval = setInterval(() => {
                remainingSec--;
                const cdEl = document.getElementById('tv-auto-heal-countdown');
                if (cdEl) cdEl.textContent = String(remainingSec);
                if (remainingSec <= 0) {
                    clearInterval(cdInterval);
                    window.location.reload();
                }
            }, 1000);
        }

        // Backward compatibility
        triggerEmergencyMemoryPurge(mem) {
            this.triggerStage1DefensivePurge(mem);
        }

        // ==========================================
        // 4. Hourly Automated Flight Log Downloader
        // ==========================================

        startHourlyDownloader() {
            const interval = this.settings.autoDownloadIntervalMs || DEFAULT_AUTO_DL_INTERVAL_MS;

            this.hourlyTimer = setInterval(() => {
                if (!this.settings.autoDownloadHourly) return;
                this.hourCount++;
                this.exportAndDownloadLog(`hour_${this.hourCount}`, true);
            }, interval);
        }

        exportAndDownloadLog(label = 'manual', isAutoHourly = false) {
            try {
                const now = new Date();
                const pad = (n) => String(n).padStart(2, '0');
                const timeStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
                const filename = `tv_flight_record_${this.sessionId}_${label}_${timeStr}.json`;

                const exportPayload = {
                    metadata: {
                        sessionId: this.sessionId,
                        exportedAt: now.toISOString(),
                        exportType: isAutoHourly ? 'hourly_automated_checkpoint' : 'manual_export',
                        sessionStartTime: new Date(this.startTime).toISOString(),
                        uptimeMinutes: Math.floor((Date.now() - this.startTime) / 60000),
                        userAgent: navigator.userAgent,
                        screen: {
                            width: window.screen ? window.screen.width : null,
                            height: window.screen ? window.screen.height : null,
                            devicePixelRatio: window.devicePixelRatio || 1
                        }
                    },
                    diagnosis: this.analyzeTelemetry(this.timeline, this.errors),
                    latestSnapshot: this.takeSnapshot(),
                    timeline: this.timeline,
                    errorLogs: this.errors
                };

                // Also save checkpoint to IndexedDB for persistent multi-day safety
                this.saveCheckpointToIndexedDB({
                    id: `${this.sessionId}_${label}_${Date.now()}`,
                    sessionId: this.sessionId,
                    timestamp: Date.now(),
                    label: label,
                    data: exportPayload
                });

                // Trigger automatic file download in browser
                const jsonStr = JSON.stringify(exportPayload, null, 2);
                const blob = new Blob([jsonStr], { type: 'application/json' });
                const url = URL.createObjectURL(blob);

                const a = document.createElement('a');
                a.style.display = 'none';
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                }, 2000);

                console.log(`[FlightRecorder] 💾 ${isAutoHourly ? 'Hourly automated checkpoint' : 'Flight log'} downloaded: ${filename}`);

                // Show discreet toast
                this.showToast(`💾 ${isAutoHourly ? 'Hourly Checkpoint Saved' : 'Flight Log Exported'}: ${filename}`);
            } catch (err) {
                console.error('[FlightRecorder] Failed to export flight log:', err);
            }
        }

        // ==========================================
        // 5. Shutdown & Crash Detection
        // ==========================================

        installShutdownHandlers() {
            const markOrderly = () => {
                try {
                    const raw = localStorage.getItem(STORAGE_KEY_SESSION);
                    if (raw) {
                        const sess = JSON.parse(raw);
                        sess.orderlyShutdown = true;
                        sess.shutdownTime = Date.now();
                        localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(sess));
                    }
                } catch (_) {}
            };

            window.addEventListener('beforeunload', markOrderly);
            window.addEventListener('pagehide', markOrderly);
        }

        registerSessionStart() {
            try {
                // Initialize clean buffers for new session
                this.timeline = [];
                this.errors = [];
                const sessionData = {
                    sessionId: this.sessionId,
                    startTime: this.startTime,
                    lastHeartbeatTime: this.lastHeartbeatTime,
                    orderlyShutdown: false,
                    uptimeSec: 0,
                    userAgent: navigator.userAgent
                };
                localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(sessionData));
                localStorage.setItem(STORAGE_KEY_TIMELINE, JSON.stringify([]));
                localStorage.setItem(STORAGE_KEY_ERRORS, JSON.stringify([]));
            } catch (_) {}
        }

        checkPreviousSessionCrash() {
            try {
                const prevSessionRaw = localStorage.getItem(STORAGE_KEY_SESSION);
                const prevTimelineRaw = localStorage.getItem(STORAGE_KEY_TIMELINE);
                const prevErrorsRaw = localStorage.getItem(STORAGE_KEY_ERRORS);

                if (!prevSessionRaw) return;
                const prevSession = JSON.parse(prevSessionRaw);
                const prevTimeline = prevTimelineRaw ? JSON.parse(prevTimelineRaw) : [];
                const prevErrors = prevErrorsRaw ? JSON.parse(prevErrorsRaw) : [];

                // Criteria for abnormal crash:
                // 1. orderlyShutdown is FALSE (neither beforeunload nor pagehide ran)
                // 2. Previous session ran for at least 30 seconds
                // 3. Last heartbeat was recorded in the past
                const wasAbnormal = prevSession.orderlyShutdown === false && 
                                   (prevSession.uptimeSec && prevSession.uptimeSec >= 25);

                if (prevSession.autoHealReload) {
                    const finalMB = prevSession.finalMem ? prevSession.finalMem.usedMB : '3400';
                    console.log(`[FlightRecorder] ✓ Session successfully auto-healed after reaching ${finalMB} MB. Continuing streaming seamlessly.`);
                    setTimeout(() => {
                        this.showToast(`⚡ Session Auto-Healed: Memory refreshed cleanly at ${finalMB} MB.`);
                    }, 2000);
                    return;
                }

                if (wasAbnormal && prevTimeline.length > 0) {
                    const autopsy = this.generateAutopsyReport(prevSession, prevTimeline, prevErrors);
                    // Store for pill badge & on-demand inspection (never auto-pop blocking overlay)
                    this._pendingCrashAutopsy = autopsy;
                    localStorage.setItem(STORAGE_KEY_LAST_CRASH, JSON.stringify(autopsy));
                    if (typeof this._syncHudExpanded === 'function') this._syncHudExpanded();
                } else {
                    try {
                        const saved = localStorage.getItem(STORAGE_KEY_LAST_CRASH);
                        if (saved) this._pendingCrashAutopsy = JSON.parse(saved);
                    } catch (_) {}
                }
            } catch (err) {
                console.error('[FlightRecorder] Error checking previous session crash:', err);
            }
        }

        // ==========================================
        // 6. Forensic Autopsy & Root Cause Analysis
        // ==========================================

        generateAutopsyReport(session, timeline, errors) {
            const diagnosis = this.analyzeTelemetry(timeline, errors);
            const crashTime = session.lastHeartbeatTime || (timeline[timeline.length - 1] ? timeline[timeline.length - 1].t : Date.now());

            return {
                sessionId: session.sessionId,
                startTime: session.startTime,
                crashTime: crashTime,
                uptimeMinutes: Math.floor((crashTime - session.startTime) / 60000),
                diagnosis: diagnosis,
                finalSnapshot: timeline[timeline.length - 1] || null,
                timelineTail: timeline.slice(-60), // Last 5 minutes at 5s interval
                recentErrors: errors.slice(-20),
                fullTimeline: timeline,
                fullErrors: errors
            };
        }

        analyzeTelemetry(timeline, errors) {
            if (typeof window.TVFlightRecorderAnalyzeTelemetry === 'function') {
                return window.TVFlightRecorderAnalyzeTelemetry(timeline, errors);
            }
            const last = timeline && timeline.length ? timeline[timeline.length - 1] : null;
            return {
                verdict: last ? 'SUMMARY' : 'UNKNOWN_TERMINATION',
                confidence: 'Moderate',
                headline: last ? 'Session Snapshot Recorded' : 'Insufficient telemetry data captured before termination.',
                summary: last && last.mem ? `Memory was ${last.mem.usedMB} MB (${last.mem.pctOfLimit}%).` : '',
                evidence: []
            };
        }

        // ==========================================
        // 7. UI: Crash Autopsy Modal
        // ==========================================

        _loadModal(fn) {
            if (this._loadingModal) return;
            this._loadingModal = true;
            const src = 'features/flight_recorder_modal.js?v=20261209frm10';
            const done = () => { this._loadingModal = false; fn(); };
            if (typeof window.TVLazyLoadFeature === 'function') window.TVLazyLoadFeature(src, { immediate: true }).then(done, () => { this._loadingModal = false; });
            else { const s = document.createElement('script'); s.src = src; s.onload = done; s.onerror = () => { this._loadingModal = false; }; (document.head || document.documentElement).appendChild(s); }
        }
        showAutopsyModal(autopsy) {
            if (typeof window.TVFlightRecorderRenderAutopsyModal === 'function') { window.TVFlightRecorderRenderAutopsyModal(this, autopsy); return; }
            this._loadModal(() => { if (typeof window.TVFlightRecorderRenderAutopsyModal === 'function') window.TVFlightRecorderRenderAutopsyModal(this, autopsy); });
        }

        // ==========================================
        // 8. UI: Live HUD & Diagnostics Inspector
        // ==========================================

        initHUD() {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', () => this.mountHUD());
            } else {
                this.mountHUD();
            }
        }

        mountHUD() {
            if (this.hudPill || document.getElementById('tv-fr-hud-pill')) return;

            this.hudPill = document.createElement('div');
            this.hudPill.id = 'tv-fr-hud-pill';
            this.hudHovered = false;
            this.hudPinned = (() => {
                try { return localStorage.getItem('tv_fr_hud_pinned') === '1'; } catch (_) { return false; }
            })();
            this.hudPill.style.cssText = 'position:relative;pointer-events:auto;background:#ffffff;border:1px solid #d1d4dc;border-radius:5px;height:22px;box-sizing:border-box;padding:0 6px;display:inline-flex;align-items:center;gap:4px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:11px;font-weight:600;color:#131722;cursor:pointer;user-select:none;flex-shrink:0;transition:transform 0.08s ease,background-color 0.14s ease,border-color 0.14s ease,box-shadow 0.14s ease;';

            this.hudPill.title = "Diagnostics (Click for details)";
            this.hudPill.innerHTML = `
                <span id="tv-fr-hud-dot" style="width:6px;height:6px;border-radius:50%;background:#089981;display:inline-block;flex-shrink:0;"></span>
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                <span id="tv-fr-hud-mini-label" style="display:none;font-size:11px;font-weight:600;line-height:1;white-space:nowrap;"></span>
            `;

            const isDarkTheme = () => Boolean((window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function' && window.TVBottomDock.getTheme().isDark) || document.documentElement.classList.contains('theme-dark'));
            const syncHudExpanded = () => {
                const dark = isDarkTheme();
                const open = Boolean(document.getElementById('tv-fr-inspector-modal'));
                const lbl = document.getElementById('tv-fr-hud-mini-label');
                const dot = document.getElementById('tv-fr-hud-dot');
                if (this._pendingCrashAutopsy && lbl && !lbl.textContent) {
                    lbl.textContent = 'Crash';
                    lbl.style.display = 'inline';
                    if (dot) dot.style.background = '#d97706';
                    this.hudPill.title = 'Previous session ended abruptly — Click to inspect or dismiss';
                }
                const hasLabel = Boolean(lbl && lbl.style.display !== 'none' && lbl.textContent);
                this.hudPill.style.padding = hasLabel ? '0 8px' : '0 6px';
                this.hudPill.style.height = '22px';
                this.hudPill.style.gap = '4px';
                this.hudPill.style.background = dark ? '#1e222d' : '#ffffff';
                this.hudPill.style.color = open ? '#2962ff' : (dark ? '#d1d4dc' : '#131722');
                this.hudPill.style.borderColor = open ? '#2962ff' : (dark ? '#363c4e' : '#d1d4dc');
                try { window.dispatchEvent(new CustomEvent('tv_hud_resize')); } catch (_) {}
            };
            this._syncHudExpanded = syncHudExpanded;

            this.hudPill.onmouseenter = () => {
                if (typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover)').matches) {
                    this.hudPill.style.background = isDarkTheme() ? '#2a2e39' : '#f0f3fa';
                }
            };
            this.hudPill.onmouseleave = () => syncHudExpanded();
            this.hudPill.onmousedown = (e) => { if (e) e.stopPropagation(); };
            this.hudPill.onclick = (e) => {
                if (e) e.stopPropagation();
                this.toggleInspectorModal();
                syncHudExpanded();
            };

            let dock = document.getElementById('tv-dock-status-slot') || document.getElementById('tv-bottom-status-dock');
            if (!dock) {
                dock = document.createElement('div');
                dock.id = 'tv-bottom-status-dock';
                dock.style.cssText = 'position:fixed;bottom:38px;right:12px;z-index:99998;display:inline-flex;align-items:center;gap:6px;pointer-events:none;opacity:0;transition:opacity 0.15s ease;';
                document.body.appendChild(dock);
                setTimeout(() => { if (!window.__tvBottomDockActive && window.__tvBottomDockFailed && dock.children.length > 0 && dock.style.display !== 'none') dock.style.opacity = '1'; }, 5000);
            }
            dock.appendChild(this.hudPill);
            syncHudExpanded();
            this._installGlobalPopupCloseListeners();
        }

        closeInspectorModal() {
            const existing = document.getElementById('tv-fr-inspector-modal');
            if (existing) {
                existing.remove();
                if (typeof this._syncHudExpanded === 'function') this._syncHudExpanded();
            }
        }

        _installGlobalPopupCloseListeners() {
            if (window.__tvGlobalPopupOutsideInstalled) return;
            window.__tvGlobalPopupOutsideInstalled = true;
            const closeAllIfOutside = (target, fromIframe = false) => {
                const has = (sel, allowIf) => Boolean((allowIf || !fromIframe) && target && target.closest && target.closest(sel));
                if (!has('#tv-fleet-mirror-popover') && !has('#tv-fleet-mirror-pill', 1) && window.TVFleetMirror?.isPopoverOpen) {
                    window.TVFleetMirror.isPopoverOpen = false;
                    const fp = document.getElementById('tv-fleet-mirror-popover');
                    if (fp) fp.style.display = 'none';
                    window.TVFleetMirror.refreshUI?.();
                }
                if (!has('#tv-acc-switcher-popover') && !has('#tv-native-acc-pill', 1)) {
                    const ap = document.getElementById('tv-acc-switcher-popover');
                    if (ap) ap.style.display = 'none';
                }
                if (!has('#tv-commit-popover') && !has('#tv-commit-pill') && window.TVCommitStatus?.isPopoverOpen) {
                    window.TVCommitStatus.isPopoverOpen = false;
                    if (window.TVCommitStatus.popover) window.TVCommitStatus.popover.style.display = 'none';
                    window.TVCommitStatus.render?.();
                }
                if (!has('#tv-fr-inspector-modal') && !has('#tv-fr-hud-pill') && document.getElementById('tv-fr-inspector-modal')) this.closeInspectorModal();
                if (!has('#tv-gh-api-modal') && window.TVGitHubApiInspector?.isOpen() && !has('#tv-gh-usage-details-btn')) window.TVGitHubApiInspector.close();
            };

            const closeAllForce = () => closeAllIfOutside(null, true);
            window.__tvCloseOtherFloatingPopups = (keepId) => {
                if (keepId !== 'fleet' && window.TVFleetMirror && window.TVFleetMirror.isPopoverOpen) {
                    window.TVFleetMirror.isPopoverOpen = false;
                    const fp = document.getElementById('tv-fleet-mirror-popover');
                    if (fp) fp.style.display = 'none';
                    if (typeof window.TVFleetMirror.refreshUI === 'function') window.TVFleetMirror.refreshUI();
                }
                if (keepId !== 'accSwitcher') {
                    const ap = document.getElementById('tv-acc-switcher-popover');
                    if (ap) ap.style.display = 'none';
                }
                if (keepId !== 'commit' && window.TVCommitStatus && window.TVCommitStatus.isPopoverOpen) {
                    window.TVCommitStatus.isPopoverOpen = false;
                    if (window.TVCommitStatus.popover) window.TVCommitStatus.popover.style.display = 'none';
                    if (typeof window.TVCommitStatus.render === 'function') window.TVCommitStatus.render();
                }
                if (keepId !== 'fr' && document.getElementById('tv-fr-inspector-modal')) {
                    this.closeInspectorModal();
                }
                if (keepId !== 'oci' && window.TVOciIpGuard && window.TVOciIpGuard.isPopoverOpen) {
                    window.TVOciIpGuard.togglePopover(false);
                }
                if (keepId !== 'ghApi' && window.TVGitHubApiInspector && window.TVGitHubApiInspector.isOpen()) {
                    window.TVGitHubApiInspector.close();
                }
            };

            document.addEventListener('pointerdown', (e) => closeAllIfOutside(e.target, false), true);
            document.addEventListener('keydown', (e) => {
                if (e && e.key === 'Escape') closeAllForce();
            }, true);

            const bindIframes = () => {
                const iframes = document.querySelectorAll('#tv_chart_container iframe, iframe');
                iframes.forEach((fr) => {
                    try {
                        const doc = fr.contentDocument || (fr.contentWindow && fr.contentWindow.document);
                        if (!doc || doc._tvPopupOutsideBound) return;
                        doc._tvPopupOutsideBound = true;
                        doc.addEventListener('pointerdown', (e) => closeAllIfOutside(e.target, true), true);
                        doc.addEventListener('mousedown', (e) => closeAllIfOutside(e.target, true), true);
                        doc.addEventListener('keydown', (e) => {
                            if (e && e.key === 'Escape') closeAllForce();
                        }, true);
                    } catch (_) {}
                });
            };
            window.__tvEnsureIframePopupOutsideClose = bindIframes;
            bindIframes();
            setInterval(bindIframes, 1200);
        }

        updateHUD(snapshot) {
            if (!this.hudPill) return;

            const ramEl = document.getElementById('tv-fr-hud-ram');
            const domEl = document.getElementById('tv-fr-hud-dom');
            const uptimeEl = document.getElementById('tv-fr-hud-uptime');
            const dotEl = document.getElementById('tv-fr-hud-dot');

            const miniLabelEl = document.getElementById('tv-fr-hud-mini-label');

            // Uptime
            const totalSec = Math.floor((snapshot.t - this.startTime) / 1000);
            const hrs = String(Math.floor(totalSec / 3600)).padStart(2, '0');
            const mins = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
            const secs = String(totalSec % 60).padStart(2, '0');
            if (uptimeEl) uptimeEl.textContent = `${hrs}:${mins}:${secs}`;

            // DOM count
            if (domEl && snapshot.dom) domEl.textContent = `DOM: ${snapshot.dom.total}`;

            // Memory, Console Errors/Warnings & Status Dot color (works even if performance.memory is unavailable)
            const { errCount, warnCount } = this.getConsoleCounts();
            const usedMB = snapshot.mem ? Math.round(snapshot.mem.usedMB) : 0;
            const pctOfLimit = snapshot.mem ? Number(snapshot.mem.pctOfLimit || 0) : 0;
            const isRamDanger = Boolean(snapshot.mem && (pctOfLimit > 85 || usedMB > 1800));
            const isRamWarn = Boolean(snapshot.mem && (pctOfLimit > 70 || usedMB > 1200));
            const hasCrash = Boolean(this._pendingCrashAutopsy);

            if (ramEl && snapshot.mem) ramEl.textContent = `RAM: ${snapshot.mem.usedMB} MB`;
            if (miniLabelEl) {
                let badgeTxt = '';
                if (isRamDanger || isRamWarn) badgeTxt = `${usedMB}M`;
                else if (errCount > 0 && warnCount > 0) badgeTxt = `${errCount} err · ${warnCount} warn`;
                else if (errCount > 0) badgeTxt = `${errCount} err`;
                else if (warnCount > 0) badgeTxt = `${warnCount} warn`;
                else if (hasCrash) badgeTxt = 'Crash';
                miniLabelEl.textContent = badgeTxt;
                miniLabelEl.style.display = badgeTxt ? 'inline' : 'none';
            }
            const ramInfo = snapshot.mem ? `RAM: ${usedMB} MB (${pctOfLimit}%) · ` : '';
            this.hudPill.title = `${hasCrash ? 'Previous unclean exit logged | ' : ''}${ramInfo}Errors: ${errCount} · Warnings: ${warnCount} (Click for details)`;
            if (dotEl) {
                dotEl.style.background = (isRamDanger || errCount > 0)
                    ? '#f23645'
                    : ((isRamWarn || warnCount > 0 || hasCrash) ? '#d97706' : '#089981');
            }
            if (typeof this._syncHudExpanded === 'function') this._syncHudExpanded();
        }

        toggleInspectorModal() {
            const existing = document.getElementById('tv-fr-inspector-modal');
            if (existing) { existing.remove(); this._syncHudExpanded?.(); return; }
            if (typeof window.TVFlightRecorderRenderInspectorModal === 'function') { window.TVFlightRecorderRenderInspectorModal(this); return; }
            this._loadModal(() => { if (typeof window.TVFlightRecorderRenderInspectorModal === 'function') window.TVFlightRecorderRenderInspectorModal(this); });
        }

        showToast(msg) {
            if (window.TVNotify) {
                window.TVNotify.show({ message: msg, type: 'info', durationMs: 3500 });
            }
        }
    }

    (function installUnifiedNoticeBar() {
        if (typeof window === 'undefined' || window.TVNotify) return;
        const barStates = new Map();
        const PRIORITY_BASE_MS = { low: 3200, normal: 5000, high: 8500, critical: 12000 };
        const PRIORITY_RANK = { low: 1, normal: 2, high: 3, critical: 4 };
        const detectDark = () => {
            try {
                if (window.TradeUIInstance && typeof window.TradeUIInstance.getTheme === 'function') {
                    return Boolean(window.TradeUIInstance.getTheme().isDark);
                }
                if (typeof document !== 'undefined') {
                    return Boolean(
                        (document.body && document.body.classList && document.body.classList.contains('theme-dark')) ||
                        (document.documentElement && document.documentElement.getAttribute('data-theme') === 'dark')
                    );
                }
            } catch (_) {}
            return false;
        };
        const THEMES = {
            light: {
                info: { bg: '#f8fafc', border: '#e2e8f0', accent: '#2962ff', text: '#1e293b', iconBg: 'rgba(41,98,255,0.12)', iconColor: '#2962ff', btnBg: '#e2e8f0', btnBorder: '#cbd5e1', btnText: '#0f172a', icon: 'i' },
                success: { bg: '#f0fdf4', border: '#bbf7d0', accent: '#089981', text: '#064e3b', iconBg: 'rgba(8,153,129,0.14)', iconColor: '#089981', btnBg: '#dcfce7', btnBorder: '#86efac', btnText: '#065f46', icon: '✓' },
                warning: { bg: '#fffbeb', border: '#fde68a', accent: '#f59e0b', text: '#78350f', iconBg: 'rgba(245,158,11,0.18)', iconColor: '#d97706', badgeBg: '#fef3c7', badgeText: '#b45309', btnBg: '#fef3c7', btnBorder: '#fcd34d', btnText: '#78350f', icon: '!' },
                error: { bg: '#fef2f2', border: '#fecaca', accent: '#f23645', text: '#7f1d1d', iconBg: 'rgba(242,54,69,0.14)', iconColor: '#f23645', badgeBg: '#fee2e2', badgeText: '#b91c1c', btnBg: '#fee2e2', btnBorder: '#fca5a5', btnText: '#991b1b', icon: '✕' }
            },
            dark: {
                info: { bg: '#1e222d', border: '#2a2e39', accent: '#3b82f6', text: '#e2e8f0', iconBg: 'rgba(59,130,246,0.16)', iconColor: '#60a5fa', btnBg: 'rgba(255,255,255,0.09)', btnBorder: 'rgba(255,255,255,0.18)', btnText: '#f8fafc', icon: 'i' },
                success: { bg: '#0f241f', border: '#17463a', accent: '#10b981', text: '#d1fae5', iconBg: 'rgba(16,185,129,0.18)', iconColor: '#34d399', btnBg: 'rgba(16,185,129,0.20)', btnBorder: 'rgba(52,211,153,0.35)', btnText: '#ecfdf5', icon: '✓' },
                warning: { bg: '#281c08', border: '#6b440c', accent: '#f59e0b', text: '#fef3c7', iconBg: 'rgba(245,158,11,0.20)', iconColor: '#fbbf24', badgeBg: 'rgba(245,158,11,0.24)', badgeText: '#fcd34d', btnBg: 'rgba(245,158,11,0.22)', btnBorder: 'rgba(251,191,36,0.38)', btnText: '#fef3c7', icon: '!' },
                error: { bg: '#2d1115', border: '#7f1d1d', accent: '#f23645', text: '#fee2e2', iconBg: 'rgba(242,54,69,0.22)', iconColor: '#f87171', badgeBg: 'rgba(242,54,69,0.26)', badgeText: '#fca5a5', btnBg: 'rgba(242,54,69,0.22)', btnBorder: 'rgba(248,113,113,0.40)', btnText: '#fee2e2', icon: '✕' }
            }
        };
        const resolvePriority = (type, explicitPriority, cleanMsg) => {
            if (explicitPriority && PRIORITY_RANK[explicitPriority]) return explicitPriority;
            const lowMsg = String(cleanMsg || '').toLowerCase();
            if (type === 'error') return 'critical';
            if (type === 'warning') return 'high';
            if (/crash|failed|rejected|disconnected|unauthorized|emergency/.test(lowMsg)) return 'high';
            if (type === 'success') return 'normal';
            if (/exiting|requesting|loading|switched|filter|checkpoint/.test(lowMsg)) return 'low';
            return 'low';
        };
        const syncDock = () => {
            try {
                if (window.TVBottomDock && typeof window.TVBottomDock.syncLayout === 'function') {
                    window.TVBottomDock.syncLayout();
                }
            } catch (_) {}
        };
        const ensureStyles = () => {
            if (!document.head || document.getElementById('tv-unified-notice-styles')) return;
            const st = document.createElement('style');
            st.id = 'tv-unified-notice-styles';
            st.textContent = `@keyframes tvNbShrink{from{transform:scaleX(1)}to{transform:scaleX(0)}}@keyframes tvNbEnter{0%{transform:translateY(8px) scale(0.985);opacity:0}100%{transform:translateY(0) scale(1);opacity:1}}@keyframes tvNbAttention{0%{box-shadow:0 0 0 0 var(--tv-nb-ring,rgba(41,98,255,0.45)),0 4px 14px var(--tv-nb-glow,rgba(15,23,42,0.16))}55%{box-shadow:0 0 0 4px var(--tv-nb-ring,rgba(41,98,255,0.22)),0 6px 20px var(--tv-nb-glow,rgba(15,23,42,0.28))}100%{box-shadow:0 0 0 0 rgba(0,0,0,0),0 4px 14px var(--tv-nb-glow,rgba(15,23,42,0.18))}}#tv-top-notice-hub,#tv-back-notice-hub{position:fixed;bottom:40px;left:12px;right:12px;width:auto;display:flex;flex-direction:column;gap:6px;align-items:flex-end;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif}#tv-top-notice-hub{z-index:2147483647}#tv-back-notice-hub{z-index:5}#tv-app-notice-stack{display:flex;flex-direction:column;gap:6px;align-items:inherit;width:100%;max-width:100%;pointer-events:none}#tv-top-notice-hub>*:not(#tv-app-notice-stack),#tv-back-notice-hub>*:not(#tv-app-notice-stack),.tv-nb-bar{pointer-events:auto!important;position:relative!important;top:auto!important;bottom:auto!important;left:auto!important;right:auto!important;margin:0!important;width:fit-content!important;max-width:100%!important;border-radius:8px!important;box-sizing:border-box!important}#tv-back-notice-hub .tv-nb-bar,#tv-back-notice-hub #tv-commit-alert-banner,#tv-back-notice-hub #tv-oci-ip-alert-banner{opacity:0.82!important}.tv-nb-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 12px;min-height:34px;overflow:hidden;font-size:12px;line-height:1.3;opacity:0;transition:opacity 0.18s ease,background-color 0.18s ease,transform 0.18s ease;animation:tvNbEnter 0.22s ease-out forwards}@media(max-width:720px){#tv-top-notice-hub,#tv-back-notice-hub{left:8px;right:8px;align-items:center}.tv-nb-bar{padding:6px 9px;margin:4px 6px;width:calc(100% - 12px);gap:6px;font-size:11px;min-height:34px}}.tv-nb-bar.tv-nb-pulse{animation:tvNbEnter 0.22s ease-out forwards,tvNbAttention 0.9s ease-out 2}.tv-nb-msg{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto;overflow:hidden}.tv-nb-ico{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;font-size:11.5px;font-weight:800;flex-shrink:0}.tv-nb-badge{font-size:9.5px;font-weight:800;letter-spacing:0.45px;text-transform:uppercase;padding:2px 7px;border-radius:4px;flex-shrink:0}.tv-nb-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.tv-nb-bar:hover .tv-nb-text{white-space:normal;word-break:break-word}.tv-nb-actions{display:inline-flex;align-items:center;gap:6px;flex-shrink:0}.tv-nb-btn{border:1px solid transparent;border-radius:5px;padding:3px 9px;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;transition:transform 0.08s ease,filter 0.14s ease,box-shadow 0.14s ease}.tv-nb-btn:hover{filter:brightness(1.08);box-shadow:0 1px 4px rgba(0,0,0,0.2);transform:translateY(-0.5px)}.tv-nb-btn:active{transform:translateY(1px) scale(0.95)!important;filter:brightness(0.9);box-shadow:none}.tv-nb-close,.tv-nb-icon{background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px;line-height:1;opacity:0.72;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;transition:transform 0.08s ease,background-color 0.14s ease,opacity 0.14s ease}.tv-nb-close:hover,.tv-nb-icon:hover{opacity:1;background:rgba(128,128,128,0.18)}.tv-nb-close:active,.tv-nb-icon:active{transform:scale(0.9)}.tv-nb-icon.active{opacity:1;background:rgba(128,128,128,0.22)}#tv-fr-hud-pill:hover{filter:brightness(0.96)}#tv-fr-hud-pill:active{transform:translateY(1px) scale(0.95)}.tv-nb-progress{position:absolute;left:0;right:0;bottom:0;height:2.5px;transform-origin:left center;opacity:0.72;pointer-events:none}.tv-nb-bar:hover .tv-nb-progress{animation-play-state:paused!important;opacity:1}`;
            document.head.appendChild(st);
        };
        const ensureHub = (behind = false) => {
            if (!document.body) return null;
            ensureStyles();
            const hid = behind ? 'tv-back-notice-hub' : 'tv-top-notice-hub';
            let hub = document.getElementById(hid);
            if (!hub) {
                hub = document.createElement('div');
                hub.id = hid;
                document.body.appendChild(hub);
                syncDock();
            }
            return hub;
        };
        const behindState = new Set();
        const mkSvg = (d, fill = 'none', rot = 0) => `<svg width="12" height="12" viewBox="0 0 16 16" fill="${fill}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"${rot ? ` style="transform:rotate(${rot}deg)"` : ''}><path d="${d}"/></svg>`;
        const ICO_BEHIND = mkSvg('M8 2v9M4.5 7.5 8 11l3.5-3.5M3 13.5h10');
        const ICO_FRONT = mkSvg('M8 14V5M4.5 8.5 8 5l3.5 3.5M3 2.5h10');
        const mkPinSvg = (pinned) => mkSvg('M5.5 2.5h5l-.8 3.8 2 2.2v1.2H4.3V8.5l2-2.2zM8 9.7v4.3', pinned ? 'currentColor' : 'none', pinned ? 0 : -28);
        const applyLayerBtn = (btn, behind) => {
            if (!btn) return;
            const t = behind ? 'Bring back on top of windows' : 'Send behind open windows after reading';
            btn.setAttribute('data-layer-btn', '1');
            btn.innerHTML = behind ? ICO_FRONT : ICO_BEHIND;
            btn.title = t;
            btn.setAttribute('aria-label', t);
        };
        const setElBehind = (el, behind, btn) => {
            if (!el) return;
            const hub = ensureHub(Boolean(behind));
            if (hub && el.parentElement !== hub) hub.appendChild(el);
            applyLayerBtn(btn, Boolean(behind));
        };
        const placeBanner = (el, alertKey, behindBtn) => {
            if (!el) return;
            const key = String(alertKey || el.id || 'banner');
            if (el._tvLastLayerKey && el._tvLastLayerKey !== key) behindState.delete(key);
            el._tvLastLayerKey = key;
            const isBehind = behindState.has(key);
            setElBehind(el, isBehind, behindBtn);
            if (behindBtn) {
                behindBtn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    const next = !behindState.has(key);
                    if (next) behindState.add(key); else behindState.delete(key);
                    setElBehind(el, next, behindBtn);
                };
            }
        };
        const getStack = () => {
            let stack = document.getElementById('tv-app-notice-stack');
            const hub = ensureHub(false);
            if (!stack && hub) {
                stack = document.createElement('div');
                stack.id = 'tv-app-notice-stack';
                hub.appendChild(stack);
            }
            return stack;
        };
        const clearBarTimer = (key) => {
            const st = barStates.get(key);
            if (st && st.timerId) {
                clearTimeout(st.timerId);
                st.timerId = null;
            }
        };
        const restartBarProgress = (bar, durationMs, accent) => {
            if (!bar) return;
            const prev = bar.querySelector('.tv-nb-progress');
            if (prev) prev.remove();
            if (bar.getAttribute('data-pinned') === '1' || !(Number(durationMs) > 0)) return;
            const prog = document.createElement('div');
            prog.className = 'tv-nb-progress';
            prog.style.background = accent;
            prog.style.animation = `tvNbShrink ${Number(durationMs)}ms linear forwards`;
            bar.appendChild(prog);
        };
        const scheduleBarDismiss = (key) => {
            clearBarTimer(key);
            const st = barStates.get(key);
            if (!st || st.hovered || st.pinned || !(Number(st.durationMs) > 0)) return;
            st.timerId = setTimeout(() => dismiss(key), Number(st.durationMs));
        };
        const dismiss = (id) => {
            if (!id) return;
            clearBarTimer(id);
            barStates.delete(id);
            behindState.delete('nb:' + id);
            const el = document.querySelector(`.tv-nb-bar[data-notice-id="${id}"]`);
            if (el) {
                el.style.opacity = '0';
                setTimeout(() => { if (el.parentNode) el.remove(); syncDock(); }, 180);
            }
        };
        const hasGroup = (groupKey) => {
            if (!groupKey) return false;
            const esc = CSS && CSS.escape ? CSS.escape(groupKey) : groupKey;
            return Boolean(document.querySelector(`.tv-nb-bar[data-group-key="${esc}"]`));
        };
        const show = ({ id, groupKey, batchTitle, mergeItem, replaceMessage = false, message, type = 'info', priority = null, durationMs = null, icon, actions, closable = true } = {}) => {
            if (typeof document === 'undefined' || !document.body) return null;
            const stack = getStack();
            if (!stack) return null;
            const cleanMsg = String(message || '').replace(/<[^>]+>/g, '');
            const prio = resolvePriority(type, priority, cleanMsg);
            const prioFloor = PRIORITY_BASE_MS[prio] || 4500;
            const requestedMs = durationMs === 0 ? 0 : (durationMs != null && Number.isFinite(Number(durationMs)) ? Math.max(Number(durationMs), prioFloor) : prioFloor);
            let autoGroupKey = groupKey || '';
            if (!autoGroupKey && !id) {
                const tktMatch = cleanMsg.match(/#(\d{6,})/);
                if (tktMatch) autoGroupKey = `ticket:${tktMatch[1]}`;
            }

            let bar = null;
            let key = id || '';
            if (id) {
                bar = document.querySelector(`.tv-nb-bar[data-notice-id="${id}"]`);
            } else if (autoGroupKey) {
                const escapedGk = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                    ? CSS.escape(autoGroupKey)
                    : autoGroupKey.replace(/"/g, '\\"');
                bar = document.querySelector(`.tv-nb-bar[data-group-key="${escapedGk}"]`);
                if (bar) key = bar.getAttribute('data-notice-id') || '';
            }
            if (!key) key = id || `nt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

            const isDark = detectDark();
            const themeSet = isDark ? THEMES.dark : THEMES.light;
            const pal = themeSet[type] || themeSet.info;
            let st = bar ? (barStates.get(key) || null) : null;

            if (!bar) {
                if (!id) {
                    const transients = Array.from(document.querySelectorAll('.tv-nb-bar[data-transient="1"]:not([data-pinned="1"])'));
                    while (transients.length >= 2) {
                        const old = transients.shift();
                        const oid = old.getAttribute('data-notice-id');
                        clearBarTimer(oid);
                        barStates.delete(oid);
                        behindState.delete('nb:' + oid);
                        old.remove();
                    }
                }
                bar = document.createElement('div');
                bar.className = 'tv-nb-bar';
                bar.setAttribute('data-notice-id', key);
                if (!id) bar.setAttribute('data-transient', '1');
                if (autoGroupKey) bar.setAttribute('data-group-key', autoGroupKey);
                bar.onmouseenter = () => {
                    const cur = barStates.get(key);
                    if (cur) {
                        cur.hovered = true;
                        clearBarTimer(key);
                    }
                };
                bar.onmouseleave = () => {
                    const cur = barStates.get(key);
                    if (cur) {
                        cur.hovered = false;
                        if (!cur.pinned) {
                            restartBarProgress(bar, cur.durationMs, cur.accent || pal.accent);
                            scheduleBarDismiss(key);
                        }
                    }
                };
                stack.appendChild(bar);
                st = { durationMs: requestedMs, hovered: false, pinned: false, timerId: null, items: [], batchTitle: batchTitle || '', priority: prio, accent: pal.accent };
                barStates.set(key, st);
            } else if (!st) {
                st = { durationMs: requestedMs, hovered: false, pinned: false, timerId: null, items: [], batchTitle: batchTitle || '', priority: prio, accent: pal.accent };
                barStates.set(key, st);
            }
            st.accent = pal.accent;

            let displayMsg = cleanMsg;
            if (replaceMessage) {
                st.items = [cleanMsg];
                st.durationMs = requestedMs === 0 ? 0 : (requestedMs || st.durationMs);
                st.priority = prio;
            } else if (autoGroupKey && (st.items.length > 0 || bar._rawMsg)) {
                const entry = String(mergeItem || cleanMsg).replace(/<[^>]+>/g, '').trim();
                if (!st.items.length && bar._rawMsg) st.items.push(bar._rawMsg);
                if (entry && !st.items.includes(entry)) st.items.push(entry);
                if (st.items.length > 1) {
                    const prefix = batchTitle || st.batchTitle;
                    displayMsg = prefix
                        ? `(${st.items.length}) ${prefix}: ${st.items.join(' · ')}`
                        : st.items.join(' · ');
                } else {
                    displayMsg = st.items[0] || cleanMsg;
                }
                const extraBatchMs = Math.min((st.items.length - 1) * 1200, 5000);
                st.durationMs = requestedMs === 0 ? 0 : Math.max(requestedMs + extraBatchMs, Number(st.durationMs) || 0);
                if (PRIORITY_RANK[prio] > PRIORITY_RANK[st.priority || 'low']) st.priority = prio;
            } else {
                const entry = String(mergeItem || cleanMsg).replace(/<[^>]+>/g, '').trim();
                st.items = entry ? [entry] : [];
                st.durationMs = requestedMs;
                st.priority = prio;
            }
            if (batchTitle) st.batchTitle = batchTitle;
            bar._rawMsg = displayMsg;

            const activePrio = st.priority || prio;
            const borderWidth = activePrio === 'critical' ? '2.5px' : ((activePrio === 'high' || activePrio === 'normal') ? '2px' : '1.5px');
            const leftBarWidth = (activePrio === 'critical') ? '7px' : (activePrio === 'high' ? '6px' : '5px');
            const glowMap = {
                info: ['rgba(41,98,255,0.22)', 'rgba(41,98,255,0.34)'],
                success: ['rgba(8,153,129,0.24)', 'rgba(8,153,129,0.38)'],
                warning: ['rgba(245,158,11,0.34)', 'rgba(245,158,11,0.48)'],
                error: ['rgba(242,54,69,0.42)', 'rgba(242,54,69,0.58)']
            };
            const [glowCol, ringCol] = glowMap[type] || glowMap.info;
            bar.style.background = pal.bg;
            bar.style.border = `${borderWidth} solid ${pal.accent}`;
            bar.style.borderLeft = `${leftBarWidth} solid ${pal.accent}`;
            if (bar.style.setProperty) {
                bar.style.setProperty('--tv-nb-glow', glowCol);
                bar.style.setProperty('--tv-nb-ring', ringCol);
            }
            bar.style.boxShadow = `0 4px 14px ${glowCol}`;
            bar.style.color = pal.text;
            if (bar.classList && typeof bar.classList.toggle === 'function') {
                bar.classList.toggle('tv-nb-pulse', activePrio === 'high' || activePrio === 'critical' || activePrio === 'normal');
            }

            bar.innerHTML = '';
            const msgWrap = document.createElement('div');
            msgWrap.className = 'tv-nb-msg';
            const icoSpan = document.createElement('span');
            icoSpan.className = 'tv-nb-ico';
            icoSpan.style.background = pal.iconBg;
            icoSpan.style.color = pal.iconColor;
            icoSpan.textContent = icon || pal.icon;
            msgWrap.appendChild(icoSpan);

            if (activePrio === 'critical' || activePrio === 'high') {
                const badge = document.createElement('span');
                badge.className = 'tv-nb-badge';
                badge.style.background = pal.badgeBg || pal.iconBg;
                badge.style.color = pal.badgeText || pal.accent;
                badge.textContent = activePrio === 'critical' ? 'CRITICAL' : 'HIGH';
                msgWrap.appendChild(badge);
            }

            const txtSpan = document.createElement('span');
            txtSpan.className = 'tv-nb-text';
            txtSpan.textContent = displayMsg;
            txtSpan.title = displayMsg;
            msgWrap.appendChild(txtSpan);

            const actWrap = document.createElement('div');
            actWrap.className = 'tv-nb-actions';
            if (Array.isArray(actions)) {
                actions.forEach((a) => {
                    if (!a || !a.label) return;
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.className = `tv-nb-btn${a.primary ? ' tv-nb-btn-primary' : ''}`;
                    b.style.background = a.primary ? pal.accent : pal.btnBg;
                    b.style.borderColor = a.primary ? pal.accent : pal.btnBorder;
                    b.style.color = a.primary ? '#ffffff' : pal.btnText;
                    b.textContent = a.label;
                    b.onclick = () => { if (typeof a.onClick === 'function') a.onClick(b); };
                    actWrap.appendChild(b);
                });
            }
            const pinBtn = document.createElement('button');
            pinBtn.type = 'button';
            pinBtn.setAttribute('data-pin-btn', '1');
            const updPin = (pinned) => {
                pinBtn.className = `tv-nb-icon${pinned ? ' active' : ''}`;
                pinBtn.style.color = pinned ? pal.accent : pal.text;
                pinBtn.innerHTML = mkPinSvg(pinned);
                const t = pinned ? 'Unpin notification (resume auto-dismiss)' : 'Pin notification (keep visible until closed)';
                pinBtn.title = t;
                pinBtn.setAttribute('aria-label', t);
                bar.setAttribute('data-pinned', pinned ? '1' : '0');
            };
            updPin(Boolean(st.pinned));
            pinBtn.onclick = (ev) => {
                if (ev && ev.stopPropagation) ev.stopPropagation();
                st.pinned = !st.pinned;
                updPin(st.pinned);
                if (st.pinned) {
                    clearBarTimer(key);
                    const p = bar.querySelector('.tv-nb-progress');
                    if (p) p.remove();
                } else {
                    restartBarProgress(bar, st.durationMs, st.accent || pal.accent);
                    scheduleBarDismiss(key);
                }
            };
            if (closable !== false) actWrap.appendChild(pinBtn);

            const layerBtn = document.createElement('button');
            layerBtn.type = 'button';
            layerBtn.className = 'tv-nb-icon';
            layerBtn.style.color = pal.text;
            const nbLayerKey = 'nb:' + key;
            applyLayerBtn(layerBtn, behindState.has(nbLayerKey));
            layerBtn.onclick = (ev) => {
                if (ev && ev.stopPropagation) ev.stopPropagation();
                const next = !behindState.has(nbLayerKey);
                if (next) behindState.add(nbLayerKey); else behindState.delete(nbLayerKey);
                if (next) { const bHub = ensureHub(true); if (bHub) bHub.appendChild(bar); }
                else { const s = getStack(); if (s) s.appendChild(bar); }
                applyLayerBtn(layerBtn, next);
            };
            actWrap.appendChild(layerBtn);

            const cls = document.createElement('button');
            cls.type = 'button';
            cls.className = 'tv-nb-close';
            cls.style.color = pal.text;
            cls.title = 'Dismiss';
            cls.textContent = '✕';
            cls.onclick = () => dismiss(key);
            if (closable !== false) actWrap.appendChild(cls);

            bar.append(msgWrap, actWrap);
            restartBarProgress(bar, st.durationMs, pal.accent);
            requestAnimationFrame(() => { bar.style.opacity = '1'; syncDock(); });

            scheduleBarDismiss(key);
            return key;
        };
        window.TVNotify = { show, dismiss, hasGroup, placeBanner, ensureHub };
    })();

    // Early Wave-1 GitHub API & Multi-PAT Quota Tracker + In-Flight Deduplication
    (function installEarlyGitHubTracker() {
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
        if (window.TVGitHubQuotaTracker && window.TVGitHubQuotaTracker._v2) return;
        const KEY = 'tv_gh_api_usage_v1';
        const inflight = new Map();
        const maskPat = (hdr) => {
            const raw = String(hdr || '').replace(/^(Bearer|token)\s+/i, '').trim();
            if (!raw) return 'none';
            return raw.length > 8 ? `${raw.slice(0, 4)}…${raw.slice(-4)}` : 'pat';
        };
        const classify = (u) => {
            const s = String(u || '').toLowerCase();
            if (s.includes('/rate_limit')) return 'quota';
            if (s.includes('/gists')) return 'gist';
            if (s.includes('tradingview-indicators') || s.includes('/git/trees')) return 'scripts';
            if (s.includes('bunqi8.github.io') || s.includes('/actions/workflows') || s.includes('/commits') || s.includes('/branches')) return 'status';
            if (s.includes('broker-private')) return 'engine';
            return 'other';
        };
        const cleanPath = (u) => {
            try {
                const p = new URL(String(u)).pathname.replace(/^\/+/, '');
                return p.replace(/gists\/([a-f0-9]{6})[a-f0-9]+/i, 'gists/$1…');
            } catch (_) { return String(u || '').slice(0, 80); }
        };
        const load = () => {
            const now = Date.now();
            try {
                const d = JSON.parse(localStorage.getItem(KEY) || '{}');
                const events = Array.isArray(d.events) ? d.events.filter(e => e && (now - Number(e.ts || 0)) <= 3600000).slice(-250) : [];
                return { events, latestHeader: d.latestHeader || null, byPat: d.byPat || {}, savedDup: Number(d.savedDup || 0) };
            } catch (_) { return { events: [], latestHeader: null, byPat: {}, savedDup: 0 }; }
        };
        const record = (urlStr, method, authHdr, res, meta = {}) => {
            const now = Date.now(), st = load(), src = classify(urlStr), path = cleanPath(urlStr), pat = maskPat(authHdr), code = res ? Number(res.status || 0) : 0;
            const isDup = !meta.saved && st.events.some(e => e && e.path === path && e.m === method && (now - e.ts) < 20000);
            if (meta.saved) { st.savedDup = (st.savedDup || 0) + 1; }
            let hdr = st.latestHeader;
            try {
                const h = res && res.headers;
                const rem = h && h.get('X-RateLimit-Remaining'), lim = h && h.get('X-RateLimit-Limit'), used = h && h.get('X-RateLimit-Used'), rst = h && h.get('X-RateLimit-Reset');
                if (rem !== null || lim !== null) {
                    hdr = { remaining: rem !== null ? +rem : null, limit: lim !== null ? +lim : null, used: used !== null ? +used : null, resetAtMs: rst ? +rst * 1000 : null, auth: pat !== 'none', pat, updatedAtMs: now };
                    st.byPat[pat] = { ...hdr };
                }
            } catch (_) {}
            if (!meta.saved) st.events.push({ ts: now, src, m: method, path, pat, auth: pat !== 'none', st: code, dup: isDup ? 1 : 0 });
            st.events = st.events.filter(e => (now - Number(e.ts || 0)) <= 3600000).slice(-250);
            try { localStorage.setItem(KEY, JSON.stringify({ events: st.events, latestHeader: hdr, byPat: st.byPat, savedDup: st.savedDup })); window.dispatchEvent(new CustomEvent('tv_gh_usage_updated')); } catch (_) {}
        };
        const HF_KEY = 'tv_hf_api_usage_v1';
        const loadHf = () => {
            const now = Date.now();
            try {
                const d = JSON.parse(localStorage.getItem(HF_KEY) || '{}');
                return { events: Array.isArray(d.events) ? d.events.filter(e => e && (now - Number(e.ts || 0)) <= 3600000).slice(-200) : [], latestHeader: d.latestHeader || null, savedDup: Number(d.savedDup || 0) };
            } catch (_) { return { events: [], latestHeader: null, savedDup: 0 }; }
        };
        const recordHf = (urlStr, method, res, saved) => {
            const now = Date.now(), st = loadHf(), path = cleanPath(urlStr), code = res ? Number(res.status || 0) : 0;
            if (saved) st.savedDup = (st.savedDup || 0) + 1;
            let hdr = st.latestHeader;
            try {
                const rl = res && res.headers && (res.headers.get('RateLimit') || res.headers.get('ratelimit') || '');
                const pol = res && res.headers && (res.headers.get('RateLimit-Policy') || res.headers.get('ratelimit-policy') || '');
                const rm = rl.match(/\br=(\d+)/), tm = rl.match(/\bt=(\d+)/), qm = pol.match(/\bq=(\d+)/), wm = pol.match(/\bw=(\d+)/);
                if (rm || qm) {
                    hdr = { remaining: rm ? +rm[1] : null, limit: qm ? +qm[1] : 500, windowSec: wm ? +wm[1] : 300, resetAtMs: tm ? (now + (+tm[1]) * 1000) : null, updatedAtMs: now };
                }
            } catch (_) {}
            if (!saved) st.events.push({ ts: now, m: method, path, st: code });
            st.events = st.events.filter(e => (now - Number(e.ts || 0)) <= 3600000).slice(-200);
            try { localStorage.setItem(HF_KEY, JSON.stringify({ events: st.events, latestHeader: hdr, savedDup: st.savedDup })); window.dispatchEvent(new CustomEvent('tv_gh_usage_updated')); } catch (_) {}
        };
        const origFetch = window.fetch.bind(window);
        window.fetch = function (input, init) {
            const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
            if (!urlStr) return origFetch(input, init);
            const isGh = String(urlStr).includes('api.github.com');
            const isHf = !isGh && String(urlStr).includes('huggingface.co/api/');
            if (!isGh && !isHf) return origFetch(input, init);
            const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
            if (isHf) {
                const pKey = `hf|${method}|${cleanPath(urlStr)}`;
                if (method === 'GET' && inflight.has(pKey)) { recordHf(urlStr, method, null, true); return inflight.get(pKey).then(r => r.clone()); }
                const p = origFetch(input, init).then((res) => { recordHf(urlStr, method, res, false); return res; }, (err) => { recordHf(urlStr, method, null, false); throw err; });
                if (method === 'GET') { inflight.set(pKey, p); p.finally(() => inflight.delete(pKey)).catch(() => {}); }
                return p;
            }
            let authHdr = '';
            try {
                const h = (init && init.headers) || (input && input.headers);
                authHdr = h ? (typeof h.get === 'function' ? h.get('Authorization') : (h.Authorization || h.authorization || '')) : '';
            } catch (_) {}
            const pKey = `${method}|${cleanPath(urlStr)}|${maskPat(authHdr)}`;
            if (method === 'GET' && !urlStr.includes('/rate_limit') && inflight.has(pKey)) {
                record(urlStr, method, authHdr, null, { saved: true });
                return inflight.get(pKey).then(r => r.clone());
            }
            const p = origFetch(input, init).then(
                (res) => { record(urlStr, method, authHdr, res); return res; },
                (err) => { record(urlStr, method, authHdr, null); throw err; }
            );
            if (method === 'GET' && !urlStr.includes('/rate_limit')) {
                inflight.set(pKey, p);
                p.finally(() => inflight.delete(pKey)).catch(() => {});
            }
            return p;
        };
        window.TVGitHubQuotaTracker = {
            _installed: true, _v2: true, _recordSaved: (u) => record(u, 'GET', '', null, { saved: true }),
            clear() { try { localStorage.removeItem(KEY); window.dispatchEvent(new CustomEvent('tv_gh_usage_updated')); } catch (_) {} },
            getDetailed() { return load(); },
            getStats() {
                const now = Date.now(), { events, latestHeader, byPat, savedDup } = load();
                let calls1m = 0, calls5m = 0, calls15m = 0, dup1h = 0, err403 = 0;
                const bySrc = { status: 0, scripts: 0, gist: 0, engine: 0, quota: 0, other: 0 };
                events.forEach(e => {
                    const age = now - Number(e.ts || 0);
                    if (age <= 60000) calls1m++;
                    if (age <= 300000) calls5m++;
                    if (age <= 900000) calls15m++;
                    if (e.dup) dup1h++;
                    if (+e.st === 403 || +e.st === 429) err403++;
                    bySrc[e.src || 'other'] = (bySrc[e.src || 'other'] || 0) + 1;
                });
                const oldest = events.length ? Number(events[0].ts || now) : now;
                const ratePerMin = events.length / Math.max(1, (now - oldest) / 60000);
                const hdr = (latestHeader && latestHeader.resetAtMs && latestHeader.resetAtMs < now - 120000) ? null : latestHeader;
                return { calls1h: events.length, calls15m, calls5m, calls1m, dup1h, savedDup, err403, bySrc, byPat, ratePerMin: +ratePerMin.toFixed(2), estPerHour: Math.round(ratePerMin * 60), header: hdr };
            }
        };
        window.TVHfQuotaTracker = {
            _record: (u, res) => recordHf(u, 'GET', res, false),
            clear() { try { localStorage.removeItem(HF_KEY); window.dispatchEvent(new CustomEvent('tv_gh_usage_updated')); } catch (_) {} },
            getDetailed() { return loadHf(); },
            getStats() {
                const now = Date.now(), { events, latestHeader, savedDup } = loadHf();
                let calls1m = 0, calls5m = 0, err429 = 0;
                events.forEach(e => { const age = now - Number(e.ts || 0); if (age <= 60000) calls1m++; if (age <= 300000) calls5m++; if (+e.st === 429) err429++; });
                const hdr = (latestHeader && latestHeader.resetAtMs && latestHeader.resetAtMs < now - 60000) ? null : latestHeader;
                return { calls1h: events.length, calls5m, calls1m, savedDup, err429, header: hdr };
            }
        };
    })();

    // Instantiate and expose globally
    window.FlightRecorder = new FlightRecorder();

})();
