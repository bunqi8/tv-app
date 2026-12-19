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
    // Global localStorage no-op deduplicator & cross-tab IPC meter: identical writes trigger 0 Mojo StorageEvents
    (function installLsDedup() {
        try {
            if (typeof Storage === 'undefined' || window.__tvLsDedupInstalled) return;
            window.__tvLsDedupInstalled = true;
            const st = window.__tvLsWriteStats = { writes: 0, bytes: 0, skipped: 0, byKey: {} };
            const origSet = Storage.prototype.setItem, origGet = Storage.prototype.getItem;
            Storage.prototype.setItem = function (k, v) {
                const key = String(k), str = String(v);
                if (this === window.localStorage) {
                    try { if (origGet.call(this, key) === str) { st.skipped++; return; } } catch (_) {}
                    st.writes++; st.bytes += str.length;
                    const rec = st.byKey[key] || (st.byKey[key] = { writes: 0, bytes: 0 });
                    rec.writes++; rec.bytes += str.length;
                }
                return origSet.apply(this, arguments);
            };
        } catch (_) {}
    })();

    const STORAGE_KEY_SESSION = 'tv_fr_session_current';
    const STORAGE_KEY_LAST_CRASH = 'tv_fr_last_crash_report';
    const STORAGE_KEY_TIMELINE = 'tv_fr_timeline_ring';
    const STORAGE_KEY_ERRORS = 'tv_fr_errors_ring';
    const STORAGE_KEY_NOTIFICATIONS = 'tv_fr_notifications_v1';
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
    const TIMELINE_MAX_ITEMS = 360;              // Rolling 30m timeline (keeps JSON light)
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
            this.consoleLogs = [];
            this.notifications = [];
            try {
                const rawNotifs = JSON.parse(localStorage.getItem(STORAGE_KEY_NOTIFICATIONS) || '[]');
                if (Array.isArray(rawNotifs)) this.notifications = rawNotifs.slice(0, 200);
            } catch (_) {}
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
                longTaskObserver: null,
                memCheckpoints: [],
                baselineT0: null,
                peakMem: null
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
                if (u.origin === window.location.origin) return this._maskSensitiveText(u.pathname.replace(/^\/+/, ''), 64) || 'index.html';
                const host = u.hostname.toLowerCase();
                if (host.endsWith('.trycloudflare.com')) return `https://<tunnel-redacted>${this._maskSensitiveText(u.pathname, 32)}`;
                if (host.includes('github.com') || host.includes('githubusercontent.com')) return `https://${host}/<path-redacted>`;
                if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return `http://<private-host>${this._maskSensitiveText(u.pathname, 24)}`;
                return `${u.protocol}//${host}${this._maskSensitiveText(u.pathname, 32)}`;
            } catch (_) { return '<resource>'; }
        }

        initSlowBootMonitor() {
            try {
                if (typeof PerformanceObserver === 'function' && (PerformanceObserver.supportedEntryTypes || []).includes('longtask')) {
                    const obs = new PerformanceObserver((list) => {
                        if (this._bootState.chartReadyMs !== null) return;
                        for (const entry of list.getEntries()) {
                            const dur = Math.round(entry.duration || 0);
                            if (dur > this._bootState.maxLongTaskMs) this._bootState.maxLongTaskMs = dur;
                            if (dur >= 100 && this._bootState.longTasks.length < 20) this._bootState.longTasks.push({ startMs: Math.round(entry.startTime || 0), durationMs: dur });
                        }
                    });
                    obs.observe({ entryTypes: ['longtask'] });
                    this._bootState.longTaskObserver = obs;
                }
            } catch (_) {}
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => this.markBootPhase('dom_content_loaded'), { once: true });
            else this.markBootPhase('dom_content_loaded');
            this.captureBootMemCheckpoint('page_boot');
            window.addEventListener('tv:wave2Ready', () => this.captureBootMemCheckpoint('wave2_ready'), { once: true });
            window.addEventListener('DuckDBReady', () => this.captureBootMemCheckpoint('duckdb_ready'), { once: true });
            setTimeout(() => { if (this._bootState && !this._bootState.baselineT0) this.captureMemoryBaseline('settled_t0'); }, 15000);
            setTimeout(() => { if (this._bootState.chartReadyMs === null && !this._bootState.slowBootSaved) this.maybeRecordSlowBoot('watchdog_timeout'); }, SLOW_BOOT_SAFETY_CHECK_MS);
        }

        captureBootMemCheckpoint(label, setBaseline = false) {
            if (!this._bootState) return null;
            const clean = String(label || 'checkpoint').slice(0, 32), list = this._bootState.memCheckpoints || (this._bootState.memCheckpoints = []);
            if (!setBaseline && (list.length >= 24 || list.some(c => c.label === clean))) return null;
            const snap = this.takeSnapshot(), ui = window.TradeUIInstance;
            let iframeDom = 0;
            try { const fr = document.querySelector('#tv_chart_container iframe, iframe[id^="tradingview_"]'); const d = fr && (fr.contentDocument || fr.contentWindow?.document); if (d?.getElementsByTagName) iframeDom = d.getElementsByTagName('*').length; } catch (_) {}
            const pt = { label: clean, atMs: this._perfNow(), ts: snap.t, usedMB: snap.mem ? snap.mem.usedMB : null, totalMB: snap.mem ? snap.mem.totalMB : null, domTotal: Number(snap.dom?.total || 0) + iframeDom, canvases: Number(snap.dom?.canvases || 0), barsTotal: Number(snap.cache?.bars || 0), adapters: ui?.nativeLines instanceof Map ? ui.nativeLines.size : 0, openPositions: Array.isArray(ui?.positions) ? ui.positions.length : 0 };
            if (setBaseline) this._bootState.baselineT0 = pt;
            if (list.length < 24 && !list.some(c => c.label === clean)) list.push(pt);
            return pt;
        }
        captureMemoryBaseline(label = 'settled_t0') { return this.captureBootMemCheckpoint(label, true); }

        markBootPhase(name, meta) {
            if (!name || !this._bootState) return;
            const atMs = this._perfNow();
            const safeMeta = this._sanitizeBootMeta(meta);
            if (this._bootState.marks.length < 40) this._bootState.marks.push(safeMeta ? { name: String(name).slice(0, 40), atMs, meta: safeMeta } : { name: String(name).slice(0, 40), atMs });
            if (name === 'bootWidget_call' && this._bootState.bootWidgetMs === null) { this._bootState.bootWidgetMs = atMs; this.captureBootMemCheckpoint('bootWidget_call'); }
            if (name === 'chart_ready' && this._bootState.chartReadyMs === null) {
                this._bootState.chartReadyMs = atMs;
                this.captureBootMemCheckpoint('chart_ready');
                setTimeout(() => { if (this._bootState && (!this._bootState.baselineT0 || this._bootState.baselineT0.label === 'settled_t0')) this.captureMemoryBaseline('settled_t0'); }, 2500);
                setTimeout(() => { this.captureBootMemCheckpoint('post_load_6s'); }, 6000);
                if (this._bootState.longTaskObserver) { try { this._bootState.longTaskObserver.disconnect(); } catch (_) {} this._bootState.longTaskObserver = null; }
                this.maybeRecordSlowBoot('chart_ready');
            }
        }

        saveSlowBootToIndexedDB(report) {
            if (!this.db) { this._pendingSlowBootReport = report; return; }
            try {
                const tx = this.db.transaction([STORE_SLOW_BOOTS], 'readwrite');
                const store = tx.objectStore(STORE_SLOW_BOOTS);
                store.put(report);
            } catch (_) {}
        }

        maybeRecordSlowBoot(triggerSource) {
            if (!this._bootState || this._bootState.slowBootSaved) return;
            const elapsedMs = this._perfNow();
            const chartReadyMs = this._bootState.chartReadyMs;
            const widgetPhaseMs = (chartReadyMs !== null && this._bootState.bootWidgetMs !== null)
                ? Math.max(0, chartReadyMs - this._bootState.bootWidgetMs)
                : null;
            const reasons = [];
            if (chartReadyMs !== null && chartReadyMs > SLOW_BOOT_CHART_READY_MS) reasons.push(`chart_ready_${chartReadyMs}ms_gt_${SLOW_BOOT_CHART_READY_MS}ms`);
            if (widgetPhaseMs !== null && widgetPhaseMs > SLOW_BOOT_WIDGET_STALL_MS) reasons.push(`widget_stall_${widgetPhaseMs}ms_gt_${SLOW_BOOT_WIDGET_STALL_MS}ms`);
            if (this._bootState.maxLongTaskMs > SLOW_BOOT_FREEZE_MS) reasons.push(`freeze_${this._bootState.maxLongTaskMs}ms_gt_${SLOW_BOOT_FREEZE_MS}ms`);
            if (chartReadyMs === null && triggerSource === 'watchdog_timeout') reasons.push(`chart_not_ready_after_${elapsedMs}ms`);
            if (!reasons.length) return;
            this._bootState.slowBootSaved = true;
            this._loadModal(() => { if (typeof window.TVFlightRecorderBuildSlowBootReport === 'function') window.TVFlightRecorderBuildSlowBootReport(this, reasons, triggerSource); });
        }

        downloadSlowBootReport(report) {
            this._loadModal(() => { if (typeof window.TVFlightRecorderDownloadSlowBoot === 'function') window.TVFlightRecorderDownloadSlowBoot(this, report); });
        }

        showSlowBootToast(report) {
            this._loadModal(() => { if (typeof window.TVFlightRecorderShowSlowBootToast === 'function') window.TVFlightRecorderShowSlowBootToast(this, report); });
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
                const oe=oc.error,ow=oc.warn,ol=oc.log;
                if(win===window&&!self._origConsole)self._origConsole={error:oe.bind(oc),warn:ow.bind(oc),log:ol?ol.bind(oc):()=>{},group:oc.group?oc.group.bind(oc):null,groupEnd:oc.groupEnd?oc.groupEnd.bind(oc):null};
                const cap=(lvl,tp,fn,args)=>{try{const msg=self._formatConsoleArgs(args),ea=args.find(a=>a instanceof Error&&a.stack),m=self._extractStackMeta(ea?ea.stack:(new Error()).stack);const payload={level:lvl,type:tp,message:msg||`[Empty ${tp}]`,source:m.source,stack:m.stack,time:Date.now()};if(lvl==='log')self.recordConsoleLog(payload,args);else self.recordError(payload,args);}catch(_){}return fn.apply(oc,args);};
                oc.error=function(...a){return cap('error','console_error',oe,a);};
                oc.warn=function(...a){return cap('warn','console_warn',ow,a);};
                if(typeof ol==='function')oc.log=function(...a){return cap('log','console_log',ol,a);};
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
            if (this._flushErrors) this._errorsDirty = true, this._schedulePersist('errors', 10000);
            if (!this._hudLogTimer) {
                this._hudLogTimer = setTimeout(() => {
                    this._hudLogTimer = null;
                    try { this.updateHUD(this.takeSnapshot()); } catch (_) {}
                    try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
                }, 80);
            }
        }

        recordConsoleLog(logObj, rawArgs) {
            if (!logObj) return;
            const now = Number(logObj.time || Date.now());
            const norm = { ...logObj, level: 'log', type: 'console_log', time: now, count: Number(logObj.count || 1) };
            let mi = -1;
            for (let i = this.consoleLogs.length - 1; i >= Math.max(0, this.consoleLogs.length - 15); i--) {
                const it = this.consoleLogs[i];
                if (it && it.message === norm.message && (it.source || '') === (norm.source || '') && (now - Number(it.time || 0)) < 15000) {
                    mi = i; break;
                }
            }
            let lid = '';
            if (mi >= 0) {
                const h = this.consoleLogs[mi];
                if (!h.firstTime) h.firstTime = h.time;
                h.count = Number(h.count || 1) + 1;
                h.time = now;
                lid = h.id;
                if (mi !== this.consoleLogs.length - 1) { this.consoleLogs.splice(mi, 1); this.consoleLogs.push(h); }
            } else {
                lid = 'log_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
                norm.id = lid;
                this.consoleLogs.push(norm);
                if (this.consoleLogs.length > ERRORS_MAX_ITEMS) {
                    const d = this.consoleLogs.shift();
                    if (d && d.id) this._rawArgsById.delete(d.id);
                }
            }
            if (Array.isArray(rawArgs) && lid) {
                this._rawArgsById.set(lid, rawArgs.slice(0, 6));
                if (this._rawArgsById.size > 60) {
                    const firstKey = this._rawArgsById.keys().next().value;
                    if (firstKey) this._rawArgsById.delete(firstKey);
                }
            }
            if (!this._hudLogUpdateTimer) {
                this._hudLogUpdateTimer = setTimeout(() => {
                    this._hudLogUpdateTimer = null;
                    try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
                }, 150);
            }
        }

        clearConsoleLogs() {
            this.consoleLogs = [];
            try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
        }

        recordNotification(entry) {
            if (!entry || !entry.message) return;
            const now = Number(entry.time || Date.now());
            const rec = {
                id: 'ntf_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
                time: now,
                type: entry.type || 'info',
                priority: entry.priority || 'low',
                message: String(entry.message || '').slice(0, 500),
                noticeId: entry.noticeId || ''
            };
            const top = this.notifications[0];
            if (top && top.message === rec.message && top.type === rec.type && (now - Number(top.time || 0)) < 2500) {
                top.count = Number(top.count || 1) + 1;
                top.time = now;
            } else {
                this.notifications.unshift(rec);
                if (this.notifications.length > 200) this.notifications.length = 200;
            }
            this._ntfsDirty = true; this._schedulePersist('ntfs', 5000);
            if (!this._hudLogUpdateTimer) {
                this._hudLogUpdateTimer = setTimeout(() => {
                    this._hudLogUpdateTimer = null;
                    try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
                }, 150);
            }
        }

        clearNotifications() {
            this.notifications = [];
            try { localStorage.removeItem(STORAGE_KEY_NOTIFICATIONS); } catch (_) {}
            try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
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

            // 1. Memory stats via Chrome performance.memory (same-origin iframe shares V8 isolate; never double-count)
            let mem = null;
            if (window.performance && window.performance.memory) {
                const pMem = window.performance.memory;
                const usedBytes = Number(pMem.usedJSHeapSize || 0);
                let distinctIframeBytes = 0;
                try {
                    const frEl = document.querySelector('#tv_chart_container iframe, iframe[id^="tradingview_"]');
                    const iMem = frEl && frEl.contentWindow && frEl.contentWindow.performance && frEl.contentWindow.performance.memory;
                    if (iMem && Number.isFinite(iMem.usedJSHeapSize)) {
                        const sameIsolate = (Number(iMem.usedJSHeapSize) === usedBytes && Number(iMem.totalJSHeapSize || 0) === Number(pMem.totalJSHeapSize || 0));
                        if (!sameIsolate) distinctIframeBytes = Number(iMem.usedJSHeapSize);
                    }
                } catch (_) {}
                const combUsed = usedBytes + distinctIframeBytes;
                mem = {
                    usedMB: Math.round((combUsed / (1024 * 1024)) * 10) / 10,
                    outerUsedMB: Math.round((usedBytes / (1024 * 1024)) * 10) / 10,
                    iframeUsedMB: Math.round((distinctIframeBytes / (1024 * 1024)) * 10) / 10,
                    totalMB: Math.round((Number(pMem.totalJSHeapSize || 0) / (1024 * 1024)) * 10) / 10,
                    limitMB: Math.round((Number(pMem.jsHeapSizeLimit || 0) / (1024 * 1024)) * 10) / 10,
                    pctOfLimit: pMem.jsHeapSizeLimit ? Math.round((combUsed / pMem.jsHeapSizeLimit) * 100) : 0
                };
                if (this._bootState && (!this._bootState.peakMem || mem.totalMB > this._bootState.peakMem.totalMB || mem.usedMB > this._bootState.peakMem.usedMB)) {
                    this._bootState.peakMem = { usedMB: Math.max(mem.usedMB, this._bootState.peakMem?.usedMB || 0), totalMB: Math.max(mem.totalMB, this._bootState.peakMem?.totalMB || 0), atMs: this._perfNow() };
                }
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
                for (let i = 0; i < keys.length; i++) {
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

        _schedulePersist(kind, delayMs = 8000) {
            if (kind === 'errors' && !this._errSaveTmr) this._errSaveTmr = setTimeout(() => { this._errSaveTmr = null; if (this._errorsDirty) { this._errorsDirty = false; try { localStorage.setItem(STORAGE_KEY_ERRORS, JSON.stringify(this.errors)); } catch (_) {} } }, delayMs);
            if (kind === 'ntfs' && !this._ntfSaveTmr) this._ntfSaveTmr = setTimeout(() => { this._ntfSaveTmr = null; if (this._ntfsDirty) { this._ntfsDirty = false; try { localStorage.setItem(STORAGE_KEY_NOTIFICATIONS, JSON.stringify(this.notifications)); } catch (_) {} } }, delayMs);
        }
        _flushLs() {
            if (this._errSaveTmr) { clearTimeout(this._errSaveTmr); this._errSaveTmr = null; }
            if (this._ntfSaveTmr) { clearTimeout(this._ntfSaveTmr); this._ntfSaveTmr = null; }
            if (this._errorsDirty) { this._errorsDirty = false; try { localStorage.setItem(STORAGE_KEY_ERRORS, JSON.stringify(this.errors)); } catch (_) {} }
            if (this._ntfsDirty) { this._ntfsDirty = false; try { localStorage.setItem(STORAGE_KEY_NOTIFICATIONS, JSON.stringify(this.notifications)); } catch (_) {} }
            try { window.__tvFlushApiUsage?.(); } catch (_) {}
        }
        get _flushErrors() { return true; }
        startHeartbeat() {
            this.heartbeatTimer = setInterval(() => {
                try {
                    const snapshot = this.takeSnapshot();
                    if (window.monaco && (window.monaco.editor || window.monaco.languages) && this._bootState && !this._bootState.monacoMarked) { this._bootState.monacoMarked = true; this.captureBootMemCheckpoint('monaco_ready'); }
                    this.lastHeartbeatTime = snapshot.t;
                    this.timeline.push(snapshot);
                    if (this.timeline.length > TIMELINE_MAX_ITEMS) this.timeline.shift();
                    // Persist timeline & session every 6th beat (~30s, or >=60s if hidden) to prevent cross-tab StorageEvent IPC storms
                    this._tlBeat = (this._tlBeat || 0) + 1;
                    const hidden = typeof document !== 'undefined' && document.hidden;
                    if (this._tlBeat % (hidden ? 12 : 6) === 0) {
                        localStorage.setItem(STORAGE_KEY_TIMELINE, JSON.stringify(this.timeline));
                        localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify({ sessionId: this.sessionId, startTime: this.startTime, lastHeartbeatTime: this.lastHeartbeatTime, orderlyShutdown: false, uptimeSec: Math.floor((this.lastHeartbeatTime - this.startTime) / 1000), finalMem: snapshot.mem, finalDom: snapshot.dom, finalCache: snapshot.cache, userAgent: navigator.userAgent }));
                    }
                    this.updateHUD(snapshot);
                    if (snapshot.mem) {
                        if (snapshot.mem.pctOfLimit >= 82 || snapshot.mem.usedMB >= 3400) this.triggerStage3AutoReloadCircuitBreaker(snapshot.mem);
                        else if (snapshot.mem.pctOfLimit >= 67 || snapshot.mem.usedMB >= 2800) this.triggerStage2DeepPurge(snapshot.mem);
                        else if (snapshot.mem.pctOfLimit >= 52 || snapshot.mem.usedMB >= 2200) this.triggerStage1DefensivePurge(snapshot.mem);
                        else if (snapshot.mem.usedMB >= 950 && window.TVMemoryDiagMath?.runSafeMemoryRelief) window.TVMemoryDiagMath.runSafeMemoryRelief('purge_all', window);
                    }
                } catch (_) {}
            }, HEARTBEAT_INTERVAL_MS);
        }

        triggerStage1DefensivePurge(mem) { this._loadModal(() => { if (typeof window.TVFlightRecorderRunHealer === 'function') window.TVFlightRecorderRunHealer(this, 1, mem); }); }
        triggerStage2DeepPurge(mem) { this._loadModal(() => { if (typeof window.TVFlightRecorderRunHealer === 'function') window.TVFlightRecorderRunHealer(this, 2, mem); }); }
        triggerStage3AutoReloadCircuitBreaker(mem) { this._loadModal(() => { if (typeof window.TVFlightRecorderRunHealer === 'function') window.TVFlightRecorderRunHealer(this, 3, mem); }); }
        triggerEmergencyMemoryPurge(mem) { this.triggerStage1DefensivePurge(mem); }

        startHourlyDownloader() {
            const interval = this.settings.autoDownloadIntervalMs || DEFAULT_AUTO_DL_INTERVAL_MS;
            this.hourlyTimer = setInterval(() => {
                if (!this.settings.autoDownloadHourly) return;
                this.hourCount++;
                this.exportAndDownloadLog(`hour_${this.hourCount}`, true);
            }, interval);
        }

        exportAndDownloadLog(label = 'manual', isAutoHourly = false) {
            this._loadModal(() => { if (typeof window.TVFlightRecorderExportLog === 'function') window.TVFlightRecorderExportLog(this, label, isAutoHourly); });
        }

        // ==========================================
        // 5. Shutdown & Crash Detection
        // ==========================================

        installShutdownHandlers() {
            const markOrderly = () => {
                try {
                    this._flushLs();
                    const raw = localStorage.getItem(STORAGE_KEY_SESSION);
                    if (raw) { const sess = JSON.parse(raw); sess.orderlyShutdown = true; sess.shutdownTime = Date.now(); localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(sess)); }
                } catch (_) {}
            };
            window.addEventListener('beforeunload', markOrderly); window.addEventListener('pagehide', markOrderly);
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
            const src = 'features/flight_recorder_modal.js?v=20261220frm13';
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
            try { this.updateHUD(this.takeSnapshot()); } catch (_) {}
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
            const bp = (typeof window !== 'undefined' && window.TVBootProgress) ? window.TVBootProgress : null;
            const bootInfo = bp && typeof bp.getSummary === 'function' ? bp.getSummary() : null;

            if (ramEl && snapshot.mem) ramEl.textContent = `RAM: ${snapshot.mem.usedMB} MB`;
            if (miniLabelEl) {
                let badgeTxt = '';
                if (isRamDanger || isRamWarn) badgeTxt = `${usedMB}M`;
                else if (errCount > 0 && warnCount > 0) badgeTxt = `${errCount} err · ${warnCount} warn`;
                else if (errCount > 0) badgeTxt = `${errCount} err`;
                else if (warnCount > 0) badgeTxt = `${warnCount} warn`;
                else if (bootInfo && bootInfo.errCount > 0) badgeTxt = `${bootInfo.errCount} mod err`;
                else if (hasCrash) badgeTxt = 'Crash';
                else if (bootInfo && !bootInfo.ready) badgeTxt = `Loading ${bootInfo.doneSt}/${bootInfo.totalSt}`;
                miniLabelEl.textContent = badgeTxt;
                miniLabelEl.style.display = badgeTxt ? 'inline' : 'none';
            }
            const ramInfo = snapshot.mem ? `RAM: ${usedMB} MB (${pctOfLimit}%) · ` : '';
            const bootTip = bootInfo
                ? (bootInfo.ready ? `Boot: OK (${bootInfo.secs}s · ${bootInfo.okMods} mods) · ` : `Loading ${bootInfo.activeLabel} (${bootInfo.doneSt}/${bootInfo.totalSt}) · `)
                : '';
            this.hudPill.title = `${bootTip}${hasCrash ? 'Previous unclean exit logged | ' : ''}${ramInfo}Errors: ${errCount} · Warnings: ${warnCount} (Click for details)`;
            if (dotEl) {
                dotEl.style.background = (isRamDanger || errCount > 0 || (bootInfo && bootInfo.errCount > 0))
                    ? '#f23645'
                    : ((isRamWarn || warnCount > 0 || hasCrash) ? '#d97706' : ((bootInfo && !bootInfo.ready) ? '#2962ff' : '#089981'));
            }
            if (typeof this._syncHudExpanded === 'function') this._syncHudExpanded();
        }

        toggleInspectorModal(preferredTab = null) {
            if (preferredTab && typeof window !== 'undefined') window.__tvFrRequestedTab = preferredTab;
            const existing = document.getElementById('tv-fr-inspector-modal');
            if (existing && !preferredTab) { existing.remove(); this._syncHudExpanded?.(); return; }
            if (existing && preferredTab && typeof window.TVFlightRecorderRenderInspectorModal === 'function') {
                existing.remove();
            }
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
            st.textContent = `@keyframes tvNbShrink{from{transform:scaleX(1)}to{transform:scaleX(0)}}@keyframes tvNbEnter{0%{transform:translateY(8px) scale(0.985);opacity:0}100%{transform:translateY(0) scale(1);opacity:1}}@keyframes tvNbAttention{0%{box-shadow:0 0 0 0 var(--tv-nb-ring,rgba(41,98,255,0.45)),0 4px 14px var(--tv-nb-glow,rgba(15,23,42,0.16))}55%{box-shadow:0 0 0 4px var(--tv-nb-ring,rgba(41,98,255,0.22)),0 6px 20px var(--tv-nb-glow,rgba(15,23,42,0.28))}100%{box-shadow:0 0 0 0 rgba(0,0,0,0),0 4px 14px var(--tv-nb-glow,rgba(15,23,42,0.18))}}#tv-top-notice-hub,#tv-back-notice-hub{position:fixed;bottom:calc(40px + env(safe-area-inset-bottom,0px));left:12px;right:12px;width:auto;max-height:calc(100dvh - 104px);overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:6px;align-items:flex-end;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif}#tv-top-notice-hub{z-index:2147483600}#tv-back-notice-hub{z-index:5}#tv-app-notice-stack{display:flex;flex-direction:column;gap:6px;align-items:inherit;width:100%;max-width:100%;pointer-events:none}#tv-top-notice-hub>*:not(#tv-app-notice-stack),#tv-back-notice-hub>*:not(#tv-app-notice-stack),.tv-nb-bar{pointer-events:auto!important;position:relative!important;top:auto!important;bottom:auto!important;left:auto!important;right:auto!important;margin:0!important;width:fit-content!important;max-width:min(540px,calc(100vw - 24px))!important;border-radius:8px!important;box-sizing:border-box!important}#tv-back-notice-hub .tv-nb-bar,#tv-back-notice-hub #tv-commit-alert-banner,#tv-back-notice-hub #tv-oci-ip-alert-banner{opacity:0.82!important}.tv-nb-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 12px;min-height:34px;overflow:hidden;font-size:12px;line-height:1.3;opacity:0;transition:opacity 0.18s ease,background-color 0.18s ease,transform 0.18s ease;animation:tvNbEnter 0.22s ease-out forwards}.tv-nb-bar.tv-nb-pulse{animation:tvNbEnter 0.22s ease-out forwards,tvNbAttention 0.9s ease-out 2}.tv-nb-msg{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto;overflow:hidden}.tv-nb-ico{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;font-size:11.5px;font-weight:800;flex-shrink:0}.tv-nb-badge{font-size:9.5px;font-weight:800;letter-spacing:0.45px;text-transform:uppercase;padding:2px 7px;border-radius:4px;flex-shrink:0}.tv-nb-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.tv-nb-bar.tv-nb-expanded{max-width:min(620px,calc(100vw - 24px))!important}.tv-nb-bar.tv-nb-expanded .tv-nb-text{white-space:normal;overflow-wrap:anywhere;word-break:normal;max-height:min(36vh,220px);overflow-y:auto}@media(hover:hover){.tv-nb-bar:hover .tv-nb-text{white-space:normal;overflow-wrap:anywhere;word-break:normal;max-height:min(36vh,220px);overflow-y:auto}}.tv-nb-actions{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}.tv-nb-btn{border:1px solid transparent;border-radius:5px;padding:3px 9px;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;transition:transform 0.08s ease,filter 0.14s ease,box-shadow 0.14s ease}.tv-nb-btn:hover{filter:brightness(1.08);box-shadow:0 1px 4px rgba(0,0,0,0.2);transform:translateY(-0.5px)}.tv-nb-btn:active{transform:translateY(1px) scale(0.95)!important;filter:brightness(0.9);box-shadow:none}.tv-nb-close,.tv-nb-icon{background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px;line-height:1;opacity:0.72;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;transition:transform 0.08s ease,background-color 0.14s ease,opacity 0.14s ease}.tv-nb-close:hover,.tv-nb-icon:hover{opacity:1;background:rgba(128,128,128,0.18)}.tv-nb-close:active,.tv-nb-icon:active{transform:scale(0.9)}.tv-nb-icon.active{opacity:1;background:rgba(128,128,128,0.22)}#tv-fr-hud-pill:hover{filter:brightness(0.96)}#tv-fr-hud-pill:active{transform:translateY(1px) scale(0.95)}.tv-nb-progress{position:absolute;left:0;right:0;bottom:0;height:2.5px;transform-origin:left center;opacity:0.72;pointer-events:none}.tv-nb-bar:hover .tv-nb-progress{animation-play-state:paused!important;opacity:1}@media(max-width:720px){#tv-top-notice-hub,#tv-back-notice-hub{left:8px;right:8px;max-height:calc(100dvh - 96px);align-items:stretch}#tv-app-notice-stack{align-items:stretch}.tv-nb-bar{padding:6px 9px!important;margin:0!important;width:100%!important;max-width:100%!important;min-width:0!important;gap:6px!important;font-size:11px!important;min-height:32px!important;align-items:center!important}.tv-nb-msg{gap:6px!important;min-width:0!important;flex:1 1 auto!important}.tv-nb-ico{width:19px!important;height:19px!important;font-size:10.5px!important;border-radius:5px!important}.tv-nb-badge{font-size:8.5px!important;padding:1px 5px!important}.tv-nb-text{white-space:normal!important;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;word-break:normal;line-height:1.3}.tv-nb-bar.tv-nb-expanded .tv-nb-text{-webkit-line-clamp:unset;display:block;max-height:min(34vh,200px);overflow-y:auto}.tv-nb-actions{gap:3px!important;flex-wrap:nowrap;flex-shrink:0;justify-content:flex-end}.tv-nb-btn{padding:3px 8px!important;font-size:10.5px!important}.tv-nb-close,.tv-nb-icon{padding:3px 4px!important;font-size:12px!important}}@media(max-width:560px){.tv-nb-ico,.tv-nb-icon[data-layer-btn="1"]{display:none!important}}`;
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
                st = { durationMs: requestedMs, hovered: false, pinned: false, timerId: null, items: [], totalCount: 0, batchTitle: batchTitle || '', priority: prio, accent: pal.accent };
                barStates.set(key, st);
            } else if (!st) {
                st = { durationMs: requestedMs, hovered: false, pinned: false, timerId: null, items: [], totalCount: 0, batchTitle: batchTitle || '', priority: prio, accent: pal.accent };
                barStates.set(key, st);
            }
            st.accent = pal.accent;

            let displayMsg = cleanMsg;
            if (replaceMessage) {
                st.items = [cleanMsg];
                st.totalCount = 1;
                st.durationMs = requestedMs === 0 ? 0 : (requestedMs || st.durationMs);
                st.priority = prio;
            } else if (autoGroupKey && (st.items.length > 0 || bar._rawMsg)) {
                const entry = String(mergeItem || cleanMsg).replace(/<[^>]+>/g, '').trim();
                if (!st.items.length && bar._rawMsg) { st.items.push(bar._rawMsg); st.totalCount = Math.max(st.totalCount || 0, 1); }
                if (typeof window !== 'undefined' && window.TVExecNotify && typeof window.TVExecNotify.formatGroupDisplay === 'function') {
                    displayMsg = window.TVExecNotify.formatGroupDisplay(st, entry, batchTitle, cleanMsg);
                } else {
                    if (entry && !st.items.includes(entry)) { st.totalCount = Math.max(st.totalCount || 0, st.items.length) + 1; if (st.items.length < 20) st.items.push(entry); }
                    const tc = Math.max(st.totalCount || 0, st.items.length);
                    const prefix = batchTitle || st.batchTitle;
                    displayMsg = tc > 1 ? `${prefix ? `(${tc}) ${prefix}: ` : ''}${tc > 2 ? `${st.items.slice(0, 2).join(' · ')} (+${tc - 2} more)` : st.items.join(' · ')}` : (st.items[0] || cleanMsg);
                }
                const tc = Math.max(st.totalCount || 0, st.items.length);
                st.durationMs = requestedMs === 0 ? 0 : Math.max(requestedMs + Math.min((tc - 1) * 1200, 5000), Number(st.durationMs) || 0);
                if (PRIORITY_RANK[prio] > PRIORITY_RANK[st.priority || 'low']) st.priority = prio;
            } else {
                const entry = String(mergeItem || cleanMsg).replace(/<[^>]+>/g, '').trim();
                st.items = entry ? [entry] : [];
                st.totalCount = entry ? 1 : 0;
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
            msgWrap.onclick = (ev) => {
                if (ev && ev.target && ev.target.closest && ev.target.closest('button')) return;
                bar.classList.toggle('tv-nb-expanded');
            };
            try {
                if (window.FlightRecorder && typeof window.FlightRecorder.recordNotification === 'function') {
                    window.FlightRecorder.recordNotification({ noticeId: key, type, priority: activePrio, message: displayMsg, time: Date.now() });
                }
            } catch (_) {}
            restartBarProgress(bar, st.durationMs, pal.accent);
            requestAnimationFrame(() => { bar.style.opacity = '1'; syncDock(); });

            scheduleBarDismiss(key);
            return key;
        };
        const getHistory = () => (window.FlightRecorder && Array.isArray(window.FlightRecorder.notifications)) ? window.FlightRecorder.notifications : [];
        const clearHistory = () => { if (window.FlightRecorder && typeof window.FlightRecorder.clearNotifications === 'function') window.FlightRecorder.clearNotifications(); };
        window.TVNotify = { show, dismiss, hasGroup, placeBanner, ensureHub, getHistory, clearHistory };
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
        let ghMem = null, ghTmr = null, hfMem = null, hfTmr = null;
        const flushApiUsage = window.__tvFlushApiUsage = () => {
            if (ghTmr) { clearTimeout(ghTmr); ghTmr = null; } if (hfTmr) { clearTimeout(hfTmr); hfTmr = null; }
            if (ghMem) { try { localStorage.setItem(KEY, JSON.stringify(ghMem)); } catch (_) {} ghMem = null; }
            if (hfMem) { try { localStorage.setItem(HF_KEY, JSON.stringify(hfMem)); } catch (_) {} hfMem = null; }
        };
        const record = (urlStr, method, authHdr, res, meta = {}) => {
            const now = Date.now(), st = ghMem || load(), src = classify(urlStr), path = cleanPath(urlStr), pat = maskPat(authHdr), code = res ? Number(res.status || 0) : 0;
            const isDup = !meta.saved && st.events.some(e => e && e.path === path && e.m === method && (now - e.ts) < 20000);
            if (meta.saved) st.savedDup = (st.savedDup || 0) + 1;
            let hdr = st.latestHeader;
            try {
                const h = res && res.headers, rem = h && h.get('X-RateLimit-Remaining'), lim = h && h.get('X-RateLimit-Limit'), used = h && h.get('X-RateLimit-Used'), rst = h && h.get('X-RateLimit-Reset');
                if (rem !== null || lim !== null) { hdr = { remaining: rem !== null ? +rem : null, limit: lim !== null ? +lim : null, used: used !== null ? +used : null, resetAtMs: rst ? +rst * 1000 : null, auth: pat !== 'none', pat, updatedAtMs: now }; st.byPat[pat] = { ...hdr }; }
            } catch (_) {}
            if (!meta.saved) st.events.push({ ts: now, src, m: method, path, pat, auth: pat !== 'none', st: code, dup: isDup ? 1 : 0 });
            st.events = st.events.filter(e => (now - Number(e.ts || 0)) <= 3600000).slice(-250);
            ghMem = { events: st.events, latestHeader: hdr, byPat: st.byPat, savedDup: st.savedDup };
            if (!ghTmr) ghTmr = setTimeout(() => { ghTmr = null; if (ghMem) { try { localStorage.setItem(KEY, JSON.stringify(ghMem)); } catch (_) {} ghMem = null; } }, 5000);
            try { window.dispatchEvent(new CustomEvent('tv_gh_usage_updated')); } catch (_) {}
        };
        const HF_KEY = 'tv_hf_api_usage_v1';
        const loadHf = () => {
            const now = Date.now();
            try { const d = JSON.parse(localStorage.getItem(HF_KEY) || '{}'); return { events: Array.isArray(d.events) ? d.events.filter(e => e && (now - Number(e.ts || 0)) <= 3600000).slice(-200) : [], latestHeader: d.latestHeader || null, savedDup: Number(d.savedDup || 0) }; } catch (_) { return { events: [], latestHeader: null, savedDup: 0 }; }
        };
        const recordHf = (urlStr, method, res, saved) => {
            const now = Date.now(), st = hfMem || loadHf(), path = cleanPath(urlStr), code = res ? Number(res.status || 0) : 0;
            if (saved) st.savedDup = (st.savedDup || 0) + 1;
            let hdr = st.latestHeader;
            try {
                const rl = res && res.headers && (res.headers.get('RateLimit') || res.headers.get('ratelimit') || ''), pol = res && res.headers && (res.headers.get('RateLimit-Policy') || res.headers.get('ratelimit-policy') || '');
                const rm = rl.match(/\br=(\d+)/), tm = rl.match(/\bt=(\d+)/), qm = pol.match(/\bq=(\d+)/), wm = pol.match(/\bw=(\d+)/);
                if (rm || qm) hdr = { remaining: rm ? +rm[1] : null, limit: qm ? +qm[1] : 500, windowSec: wm ? +wm[1] : 300, resetAtMs: tm ? (now + (+tm[1]) * 1000) : null, updatedAtMs: now };
            } catch (_) {}
            if (!saved) st.events.push({ ts: now, m: method, path, st: code });
            st.events = st.events.filter(e => (now - Number(e.ts || 0)) <= 3600000).slice(-200);
            hfMem = { events: st.events, latestHeader: hdr, savedDup: st.savedDup };
            if (!hfTmr) hfTmr = setTimeout(() => { hfTmr = null; if (hfMem) { try { localStorage.setItem(HF_KEY, JSON.stringify(hfMem)); } catch (_) {} hfMem = null; } }, 5000);
            try { window.dispatchEvent(new CustomEvent('tv_gh_usage_updated')); } catch (_) {}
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

    // Live Boot Progression: TVNotify banner initially while loading -> merges into existing FlightRecorder HUD pill & Diagnostics Boot tab
    (function installBootProgress() {
        if (window.TVBootProgress) return;
        const STAGES = [
            ['chart', 'Chart & Datafeed'],
            ['wave2', 'Core Trading Engines'],
            ['ui_kit', 'Order & Canvas Controls'],
            ['dock_modules', 'Dock & Broker Panels'],
            ['trade_lines', 'Account & Trade Lines']
        ];
        const cleanMod = (p) => String(p || '').split('?')[0].replace(/^.*\//, '');
        const bp = {
            t0: Date.now(), doneAt: 0, _nbKey: '', _nbDismissed: false, _scheduled: false,
            STAGES,
            stages: Object.fromEntries(STAGES.map(([id]) => [id, { status: 'pending', ms: 0 }])),
            modules: new Map(),
            markStage(id, status = 'ok') {
                const s = this.stages[id]; if (!s) return;
                s.status = status;
                if (status === 'ok' || status === 'error') s.ms = Math.max(1, Date.now() - this.t0);
                this._syncReady(); this.render();
            },
            trackModule(relPath, status = 'loading', src = '') {
                const name = cleanMod(relPath); if (!name) return;
                const prev = this.modules.get(name) || { name, relPath: String(relPath || ''), status: 'queued', startedAt: Date.now(), ms: 0, src: '' };
                if (status === 'loading' && prev.status !== 'ok') prev.startedAt = Date.now();
                prev.status = status; if (src) prev.src = src; if (relPath) prev.relPath = String(relPath);
                if (status === 'ok' || status === 'error') prev.ms = Math.max(1, Date.now() - (prev.startedAt || this.t0));
                this.modules.set(name, prev); this._syncReady(); this.render();
            },
            getSummary() {
                const doneSt = STAGES.filter(([id]) => this.stages[id].status === 'ok').length;
                const mods = Array.from(this.modules.values());
                const okMods = mods.filter(m => m.status === 'ok').length;
                const errCount = mods.filter(m => m.status === 'error').length;
                const act = STAGES.find(([id]) => this.stages[id].status !== 'ok') || STAGES[STAGES.length - 1];
                const ready = Boolean(this.doneAt && errCount === 0);
                return {
                    doneSt, totalSt: STAGES.length, okMods, totalMods: mods.length, errCount, ready,
                    secs: ready ? ((this.doneAt - this.t0) / 1000).toFixed(1) : '0.0',
                    activeLabel: act[1]
                };
            },
            _syncReady() {
                const sv = Object.values(this.stages), mv = Array.from(this.modules.values());
                const ok = sv.every(s => s.status === 'ok') && !mv.some(m => m.status === 'loading' || m.status === 'queued' || m.status === 'error');
                if (ok) { if (!this.doneAt) this.doneAt = Date.now(); }
                else { this.doneAt = 0; }
            },
            _openDetails() {
                window.FlightRecorder?.toggleInspectorModal?.('boot');
            },
            _syncNoticeBar(stateKey, msg, type, prio, durationMs, pct, isSpin) {
                const notify = window.TVNotify;
                if (!notify || typeof notify.show !== 'function' || this._nbDismissed || typeof document === 'undefined' || !document.body) return;
                if (!document.getElementById('tv-bp-spin-css')) {
                    const st = document.createElement('style'); st.id = 'tv-bp-spin-css';
                    st.textContent = `@keyframes tvBootSpin{to{transform:rotate(360deg)}}.tv-bp-spin{width:10px;height:10px;border:1.8px solid currentColor;border-top-color:transparent;border-radius:50%;animation:tvBootSpin .7s linear infinite;display:inline-block}`;
                    (document.head || document.documentElement).appendChild(st);
                }
                const existing = document.querySelector('.tv-nb-bar[data-notice-id="boot_progress"]');
                if (existing && this._nbKey === stateKey) {
                    const txt = existing.querySelector('.tv-nb-text');
                    if (txt) { txt.textContent = msg; txt.title = msg; }
                    let fill = existing.querySelector('.tv-boot-nb-prog');
                    if (isSpin) {
                        if (!fill) { fill = document.createElement('div'); fill.className = 'tv-nb-progress tv-boot-nb-prog'; fill.style.background = '#2962ff'; existing.appendChild(fill); }
                        fill.style.width = `${pct}%`;
                    } else if (fill) fill.remove();
                    return;
                }
                this._nbKey = stateKey;
                notify.show({
                    id: 'boot_progress',
                    replaceMessage: true,
                    message: msg,
                    type,
                    priority: prio,
                    durationMs,
                    icon: isSpin ? ' ' : (type === 'error' ? '!' : '✓'),
                    actions: [{ label: 'Details', primary: true, onClick: () => this._openDetails() }]
                });
                const bar = document.querySelector('.tv-nb-bar[data-notice-id="boot_progress"]');
                if (bar) {
                    if (isSpin) {
                        const ico = bar.querySelector('.tv-nb-ico');
                        if (ico) ico.innerHTML = '<span class="tv-bp-spin"></span>';
                        let fill = bar.querySelector('.tv-boot-nb-prog');
                        if (!fill) { fill = document.createElement('div'); fill.className = 'tv-nb-progress tv-boot-nb-prog'; fill.style.background = '#2962ff'; bar.appendChild(fill); }
                        fill.style.width = `${pct}%`;
                    }
                    const cls = bar.querySelector('.tv-nb-close');
                    if (cls && !cls._tvBootHook) { cls._tvBootHook = 1; cls.addEventListener('click', () => { this._nbDismissed = true; }); }
                }
            },
            render() {
                if (typeof document === 'undefined' || !document.body) {
                    if (!this._scheduled) {
                        this._scheduled = true;
                        document?.addEventListener?.('DOMContentLoaded', () => { this._scheduled = false; this.render(); }, { once: true });
                    }
                    return;
                }
                const s = this.getSummary();
                const pct = s.ready ? 100 : Math.min(96, Math.max(8, Math.round(((s.doneSt + s.okMods) / (s.totalSt + Math.max(1, s.totalMods))) * 100)));
                if (s.errCount > 0) {
                    this._syncNoticeBar(`err:${s.errCount}`, `Boot issues: ${s.errCount} module failed to load`, 'error', 'high', 0, 100, false);
                } else if (s.ready) {
                    this._syncNoticeBar('ready', `Everything loaded OK (${s.secs}s · ${s.okMods} modules)`, 'success', 'normal', 2800, 100, false);
                } else {
                    this._syncNoticeBar('loading', `Loading ${s.activeLabel}… (${s.doneSt}/${s.totalSt}${s.totalMods ? ` · ${s.okMods}/${s.totalMods}` : ''})`, 'info', 'low', 0, pct, true);
                }
                try {
                    const fr = window.FlightRecorder;
                    if (fr && fr.hudPill && typeof fr.updateHUD === 'function' && typeof fr.takeSnapshot === 'function') {
                        fr.updateHUD(fr.takeSnapshot());
                    }
                    if (document.getElementById('tv-fr-inspector-modal')) window.dispatchEvent(new CustomEvent('tv_fr_logs_updated'));
                } catch (_) {}
            }
        };
        window.TVBootProgress = bp;
        bp.render();
    })();

    // Instantiate and expose globally
    window.FlightRecorder = new FlightRecorder();

})();
