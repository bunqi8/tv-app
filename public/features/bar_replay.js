/**
 * Universal TradingView-Style Bar Replay Engine & Native UI
 * - Matches TradingView's Desktop & Mobile Bar Replay layout, header icon/tooltip, and SVGs.
 * - Live vertical blue cut line + dimmed future preview veil during Bar Select.
 * - Zero-leak historical cutoff (`TVBarReplayBridge`) + instant snapshot & multi-source
 *   smallest-timeframe playback (`MT5ParquetIndex` / `MT5API` / `FyersAPI` / `Datafeed`).
 */
(function (window) {
    'use strict';
    if (window.__tvBarReplayLoaded) return;
    window.__tvBarReplayLoaded = true;

    const M = window.TVReplayMath;
    const {
        SPEED_STEPS,
        MAX_REPLAY_SPEED,
        MIN_REPLAY_SPEED,
        MIN_SLIDER_BARS_PER_SEC,
        MAX_SLIDER_BARS_PER_SEC,
        DEFAULT_SPEED_IDX,
        IST_OFFSET_MS,
        TAB_REPLAY_SESSION_KEY,
        REPLAY_PREFS_KEY,
        REPLAY_HOLD_DEFAULTS_KEY,
        DEFAULT_HOLD_BACK_BPS,
        DEFAULT_HOLD_FWD_BPS,
        MIN_HOLD_BPS,
        MAX_HOLD_BPS,
        DEFAULT_SUPPORTED_INTERVALS,
        SVG,
        speedValToSliderPos,
        sliderPosToSpeedVal,
        formatSpeedMeta,
        sanitizeHoldMaxBps,
        calcStepHoldPaceRate,
        calcStepHoldIntervalMs,
        escHtml,
        cleanSymName,
        inferIndianExchange,
        fullSymName,
        resolutionToSec,
        resolutionLabel,
        bucketStartMs,
        toIstShiftedDate,
        fmtAxisDate,
        fmtIstClock,
        parseIstIsoToSec
    } = M;

    class BarReplayController {
        constructor() {
            this.panelOpen = false;
            this.active = false;
            this.selectingBar = false;
            this.playing = false;
            this.cutoffSec = 0;
            this._speedIdx = DEFAULT_SPEED_IDX >= 0 ? DEFAULT_SPEED_IDX : 8; // default 10x (10 bars/s when Bar Pace not locked)
            this.customSpeed = null;
            this.updateInterval = 'auto'; // 'auto' (follows open chart TF) or <= chartRes TF
            this._paceMode = 'off';       // 'off' | 'live_tick' | 'bar_pace'
            this.paceAnchorSec = 60;      // base timeframe (sec) at which pace anchor was captured
            this.paceAnchorStepRaw = 'auto';
            this.paceAnchorStepSec = 60;
            this.paceAnchorRate = 1;
            this.startMode = 'bar';       // 'bar' | 'date' | 'first' | 'random'
            this.intrabarTicks = true;
            this.keepViewport = true;     // default ON: preserve chart visible range when cutting/stepping with Select Bar
            this.pauseOnScroll = true;    // default ON: pause Bar Replay when user scrolls/pans chart during playback
            this._scrollPauseCleanup = null;
            this._ignoreChartScrollUntilMs = 0;
            this._lastCutRecoveryState = null;
            this._pendingPreservedViewport = null;
            this._appliedPrefsKey = '';
            this._ctxListenersBound = false;
            this.symbol = '';
            this.chartRes = '60';
            this.sourceRes = '60';
            this.openMenu = null;         // 'start_point' | 'speed' | 'interval' | null

            this.subscribers = new Map();
            this._lastDeliveredBarByRes = new Map();
            this._anchorOffsetByRes = new Map();
            this._preloadedFutureChartBars = []; // instant in-memory snapshot captured BEFORE cut!
            this._preloadedAllChartBars = [];    // captures existing bars so First/Random bar also works instantly!
            this._preloadedAllRes = '';
            this._capturedBarsByRes = new Map(); // resolution-keyed snapshots so exitReplay never cross-contaminates TF caches
            this._capturedCacheEntries = new Map();
            this._liveLastSecBeforeReplay = 0;
            this._pendingScrollSec = 0;
            this._cutViewportGen = 0;
            this._cutViewportTimers = [];
            this._userMovedViewport = false;
            this._userGestureCleanup = null;
            this._didInitialCutScroll = false;

            this._tradeReplayCtx = null;
            this._tradeReplayStudyId = null;
            this._tradeReplayStudyRes = '';
            this._tradeReplayLineIds = [];
            this._tradeReplayLegIds = new Map();
            this._tradeReplayEntryDrawn = false;
            this._tradeReplayExitDrawn = false;
            this._tradeReplaySlTpEndSec = 0;
            this._queue = [];
            this._queueFetchedToSec = 0;
            this._rawForwardBars = [];
            this._rawForwardSourceRes = '';
            this._rawForwardTargetRes = '';
            this._rawForwardCursorIdx = 0;
            this._rawForwardSubIdx = 0;
            this._rawForwardLastSec = 0;
            this._prefetchPromise = null;
            this._prefetchGen = 0;
            this._lastFetchHadError = false;
            this._lastFetchErrMsg = '';
            this._pausedOnDataGap = null;
            this._pastWarnCache = new Map();
            this._lastPlayPersistAt = 0;
            this._lastPlayUiTickAt = 0;
            this._lastPlayTtUiAt = 0;
            this._internalBypass = false;
            this._playTimer = null;
            this._hoverSec = 0;
            this._hoverClientX = 0;
            this._crosshairUnsub = null;
            this._selectCleanup = null;
            this._veilEl = null;

            this._barEl = null;
            this._menuEl = null;
            this._tipEl = null;
            this._tipTimer = null;
            this._tipOwner = null;
            this._barPointerInside = false;
            this._barAnchorOffsetPx = 0;
            this._playPosLockUntil = 0;
            this._stepHoldGen = 0;
            this._stepHoldDir = '';
            this._stepHoldSource = '';
            this._stepHoldTimer = null;
            this._stepHoldSkipClickDir = '';
            this._stepHoldSkipClickUntil = 0;
            this._stepHoldInFlight = false;
            this._holdDefaults = this._readGlobalHoldDefaults();
            this._intervalSubBound = false;
            this._headerBtn = null;
            this._outsideMenuClick = null;
            this._kbdBoundDocs = new WeakSet();
            this._onKeyDown = null;
            this._tabRestoreFinished = false;
            this._installBridge();
            this._bindKeyboardShortcuts(document);
            this._bindContextPrefListeners();
            setTimeout(() => this._applySavedReplayPrefsForContext(false), 120);
        }

        _readAllReplayPrefs() {
            try {
                const raw = localStorage.getItem(REPLAY_PREFS_KEY);
                const parsed = raw ? JSON.parse(raw) : null;
                return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
            } catch (_) {
                return {};
            }
        }

        _writeAllReplayPrefs(map) {
            try {
                const entries = Object.entries(map || {});
                if (entries.length > 200) {
                    entries.sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0));
                    map = Object.fromEntries(entries.slice(0, 200));
                }
                localStorage.setItem(REPLAY_PREFS_KEY, JSON.stringify(map));
            } catch (_) {}
        }

        _sanitizeHoldMaxBps(val, fallback) {
            return sanitizeHoldMaxBps(val, fallback);
        }

        _readGlobalHoldDefaults() {
            let parsed = null;
            try {
                const raw = localStorage.getItem(REPLAY_HOLD_DEFAULTS_KEY);
                parsed = raw ? JSON.parse(raw) : null;
            } catch (_) {}
            return {
                backMaxBps: this._sanitizeHoldMaxBps(parsed?.backMaxBps, DEFAULT_HOLD_BACK_BPS),
                fwdMaxBps: this._sanitizeHoldMaxBps(parsed?.fwdMaxBps, DEFAULT_HOLD_FWD_BPS)
            };
        }

        getHoldSpeedDefaults() {
            if (!this._holdDefaults || typeof this._holdDefaults !== 'object') {
                this._holdDefaults = this._readGlobalHoldDefaults();
            }
            return { ...this._holdDefaults };
        }

        setHoldSpeedDefaults(next = {}, persist = true) {
            const cur = this.getHoldSpeedDefaults();
            const updated = {
                backMaxBps: next && next.backMaxBps !== undefined ? this._sanitizeHoldMaxBps(next.backMaxBps, cur.backMaxBps) : cur.backMaxBps,
                fwdMaxBps: next && next.fwdMaxBps !== undefined ? this._sanitizeHoldMaxBps(next.fwdMaxBps, cur.fwdMaxBps) : cur.fwdMaxBps
            };
            this._holdDefaults = updated;
            if (persist) {
                try {
                    localStorage.setItem(REPLAY_HOLD_DEFAULTS_KEY, JSON.stringify({ ...updated, updatedAt: Date.now() }));
                } catch (_) {}
            }
            if (this.panelOpen && this._barEl) this._syncBarState();
            try { window.dispatchEvent(new CustomEvent('tv_bar_replay_hold_defaults_changed', { detail: { ...updated } })); } catch (_) {}
            return { ...updated };
        }

        resetHoldSpeedDefaults() {
            return this.setHoldSpeedDefaults({
                backMaxBps: DEFAULT_HOLD_BACK_BPS,
                fwdMaxBps: DEFAULT_HOLD_FWD_BPS
            }, true);
        }

        _getActiveAccountScopeTag(symbolHint = null) {
            try {
                const pt = window.PaperTrading;
                if (pt && typeof pt.isTabPaperMode === 'function' && pt.isTabPaperMode()) {
                    const pid = String((typeof pt.getTabAccountId === 'function' ? pt.getTabAccountId() : '') || 'paper_default').trim();
                    return `paper:${pid}`;
                }
                const sym = String(symbolHint || this.symbol || window.TradingEngine?.getActiveSymbol?.() || window.TradeUIInstance?.currentSymbol || window.tvActiveSymbol || '').trim();
                const isIndian = Boolean(window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function' && window.TradingEngine.getMarketType(sym) === 'indian');
                if (isIndian) {
                    const fAcc = window.FyersAPI && typeof window.FyersAPI.getActiveAccount === 'function' ? window.FyersAPI.getActiveAccount() : null;
                    const fid = String((fAcc && (fAcc.fyId || fAcc.fy_id || fAcc.id)) || 'default').trim();
                    return `fyers:${fid}`;
                }
                const mAcc = window.MT5API && typeof window.MT5API.getActiveAccount === 'function' ? window.MT5API.getActiveAccount() : null;
                const mid = String((mAcc && (mAcc.login || mAcc.account_number || mAcc.id)) || 'default').trim();
                return `mt5:${mid}`;
            } catch (_) {
                return 'default';
            }
        }

        _getPrefsContextKey(symbolOverride = null, accountOverride = null) {
            let sym = String(symbolOverride || this.symbol || window.TradeUIInstance?.currentSymbol || window.tvActiveSymbol || '').trim();
            if (!sym) {
                try {
                    const { chart } = this._getChartAndIframe();
                    if (chart && typeof chart.symbol === 'function') sym = String(chart.symbol() || '').trim();
                } catch (_) {}
            }
            const clean = cleanSymName(sym);
            if (!clean) return '';
            const accTag = String(accountOverride || this._getActiveAccountScopeTag(sym) || 'default');
            return `${clean}::${accTag}`;
        }

        _saveReplayPrefsForContext(symbolOverride = null, accountOverride = null) {
            const key = this._getPrefsContextKey(symbolOverride, accountOverride);
            if (!key) return false;
            this._appliedPrefsKey = key;
            const map = this._readAllReplayPrefs();
            map[key] = {
                updateInterval: String(this.updateInterval || 'auto'),
                speedIdx: Number(this._speedIdx),
                customSpeed: (this.customSpeed != null && Number(this.customSpeed) > 0) ? Number(this.customSpeed) : null,
                paceMode: String(this._paceMode || 'off'),
                autoTfPace: Boolean(this.autoTfPace),
                paceAnchorSec: Number(this.paceAnchorSec || 60),
                paceAnchorStepRaw: String(this.paceAnchorStepRaw || 'auto'),
                paceAnchorStepSec: Number(this.paceAnchorStepSec || 60),
                paceAnchorRate: Number(this.paceAnchorRate || 1),
                keepViewport: Boolean(this.keepViewport),
                pauseOnScroll: Boolean(this.pauseOnScroll),
                updatedAt: Date.now()
            };
            this._writeAllReplayPrefs(map);
            return true;
        }

        _applySavedReplayPrefsForContext(force = false, symbolOverride = null, accountOverride = null) {
            if ((this.active || this._restoringTabSession) && !force) return false;
            const key = this._getPrefsContextKey(symbolOverride, accountOverride);
            if (!key) return false;
            if (!force && this._appliedPrefsKey === key) return false;
            this._appliedPrefsKey = key;
            const map = this._readAllReplayPrefs();
            const entry = map[key];
            if (entry && typeof entry === 'object') {
                if (entry.updateInterval) this.updateInterval = String(entry.updateInterval);
                if (Number.isFinite(Number(entry.speedIdx)) && SPEED_STEPS[Number(entry.speedIdx)]) {
                    this._speedIdx = Number(entry.speedIdx);
                }
                if (entry.customSpeed != null && Number(entry.customSpeed) > 0) {
                    this.customSpeed = Math.min(MAX_REPLAY_SPEED, Math.max(MIN_REPLAY_SPEED, Number(entry.customSpeed)));
                } else {
                    this.customSpeed = null;
                }
                if (entry.paceMode === 'bar_pace' || entry.paceMode === 'live_tick' || entry.paceMode === 'off') {
                    this._paceMode = entry.paceMode;
                } else {
                    this.autoTfPace = Boolean(entry.autoTfPace);
                }
                if (Number(entry.paceAnchorSec) > 0) this.paceAnchorSec = Number(entry.paceAnchorSec);
                if (entry.paceAnchorStepRaw) this.paceAnchorStepRaw = String(entry.paceAnchorStepRaw);
                if (Number(entry.paceAnchorStepSec) > 0) this.paceAnchorStepSec = Number(entry.paceAnchorStepSec);
                if (Number(entry.paceAnchorRate) > 0) this.paceAnchorRate = Number(entry.paceAnchorRate);
                if (this._paceMode === 'bar_pace') {
                    this.updateInterval = this._resolveAdaptedStepForChartRes(this.chartRes || '60');
                }
                this.keepViewport = entry.keepViewport !== undefined ? Boolean(entry.keepViewport) : true;
                this.pauseOnScroll = entry.pauseOnScroll !== undefined ? Boolean(entry.pauseOnScroll) : true;
            } else if (!this.active && !this._restoringTabSession) {
                this.updateInterval = 'auto';
                this._speedIdx = DEFAULT_SPEED_IDX >= 0 ? DEFAULT_SPEED_IDX : 8;
                this.customSpeed = null;
                this._paceMode = 'off';
                this.keepViewport = true;
                this.pauseOnScroll = true;
            }
            if (this.playing) {
                this.pause();
                this.play();
            } else if (this.panelOpen && this._barEl) {
                this._syncBarState();
            }
            return Boolean(entry);
        }

        _bindContextPrefListeners() {
            if (this._ctxListenersBound) return;
            this._ctxListenersBound = true;
            const onCtxChange = () => {
                this._applySavedReplayPrefsForContext(false);
            };
            window.addEventListener('mt5_accounts_updated', onCtxChange);
            window.addEventListener('storage', (ev) => {
                if (ev && ev.key === REPLAY_HOLD_DEFAULTS_KEY) {
                    this._holdDefaults = this._readGlobalHoldDefaults();
                    if (this.panelOpen && this._barEl) this._syncBarState();
                }
            });
            window.addEventListener('fyers_accounts_updated', onCtxChange);
            window.addEventListener('fyers_connection_status', onCtxChange);
            const tryBindHooks = () => {
                if (!this._ptPrefsBound && window.PaperTrading && typeof window.PaperTrading.onUpdate === 'function') {
                    this._ptPrefsBound = true;
                    window.PaperTrading.onUpdate(() => {
                        this._applySavedReplayPrefsForContext(false);
                    });
                }
                if (!this._mt5PrefsBound && window.MT5API && typeof window.MT5API.onAccountUpdate === 'function') {
                    this._mt5PrefsBound = true;
                    window.MT5API.onAccountUpdate(() => {
                        this._applySavedReplayPrefsForContext(false);
                    });
                }
                try {
                    const { chart } = this._getChartAndIframe();
                    if (chart && typeof chart.onSymbolChanged === 'function' && !chart._tvRpSymPrefsBound) {
                        chart._tvRpSymPrefsBound = true;
                        chart.onSymbolChanged().subscribe(null, () => {
                            try { this.symbol = this._resolveTrackedSymbol(chart.symbol() || this.symbol || ''); } catch (_) {}
                            setTimeout(() => this._applySavedReplayPrefsForContext(false), 30);
                        });
                    }
                } catch (_) {}
            };
            tryBindHooks();
            setTimeout(tryBindHooks, 400);
            setTimeout(tryBindHooks, 1500);
        }

        setKeepViewport(enabled = true) {
            this.keepViewport = Boolean(enabled);
            this._saveReplayPrefsForContext();
            this._persistTabReplaySession();
            this._syncBarState();
            return this.keepViewport;
        }

        setPauseOnScroll(enabled = true) {
            this.pauseOnScroll = Boolean(enabled);
            this._saveReplayPrefsForContext();
            this._persistTabReplaySession();
            this._syncBarState();
            return this.pauseOnScroll;
        }

        _markProgrammaticChartScroll(durationMs = 450) {
            this._ignoreChartScrollUntilMs = Math.max(this._ignoreChartScrollUntilMs || 0, Date.now() + Math.max(100, Number(durationMs || 450)));
        }

        _unbindScrollPauseListeners() {
            if (typeof this._scrollPauseCleanup === 'function') {
                try { this._scrollPauseCleanup(); } catch (_) {}
                this._scrollPauseCleanup = null;
            }
        }

        _bindScrollPauseListeners() {
            this._unbindScrollPauseListeners();
            if (!this.active || !this.playing) return;
            const { doc } = this._getChartAndIframe();
            const cleanups = [];
            const triggerPause = () => {
                if (!this.active || !this.playing || !this.pauseOnScroll) return;
                if (this._fastForwarding) return;
                this.pause('scroll');
            };

            if (doc) {
                let dragOrigin = null;
                const onWheel = () => triggerPause();
                const onPointerDown = (e) => {
                    if (e && e.button != null && e.button !== 0) return;
                    dragOrigin = { x: Number(e.clientX || 0), y: Number(e.clientY || 0) };
                };
                const onPointerMove = (e) => {
                    if (!dragOrigin) return;
                    if (e && typeof e.buttons === 'number' && e.buttons === 0) { dragOrigin = null; return; }
                    const dx = Math.abs(Number(e.clientX || 0) - dragOrigin.x);
                    const dy = Math.abs(Number(e.clientY || 0) - dragOrigin.y);
                    if (dx >= 6 || dy >= 6) {
                        dragOrigin = null;
                        triggerPause();
                    }
                };
                const onPointerUp = () => { dragOrigin = null; };
                const onTouchStart = (e) => {
                    const t = e && e.touches && e.touches[0];
                    if (t) dragOrigin = { x: Number(t.clientX || 0), y: Number(t.clientY || 0) };
                };
                const onTouchMove = (e) => {
                    if (!dragOrigin) return;
                    const t = e && e.touches && e.touches[0];
                    if (!t) return;
                    if (Math.abs(Number(t.clientX || 0) - dragOrigin.x) >= 6 || Math.abs(Number(t.clientY || 0) - dragOrigin.y) >= 6) {
                        dragOrigin = null;
                        triggerPause();
                    }
                };
                doc.addEventListener('wheel', onWheel, { passive: true, capture: true });
                doc.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
                doc.addEventListener('pointermove', onPointerMove, { passive: true, capture: true });
                doc.addEventListener('pointerup', onPointerUp, { passive: true, capture: true });
                doc.addEventListener('pointercancel', onPointerUp, { passive: true, capture: true });
                doc.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
                doc.addEventListener('touchmove', onTouchMove, { passive: true, capture: true });
                doc.addEventListener('touchend', onPointerUp, { passive: true, capture: true });
                cleanups.push(() => {
                    doc.removeEventListener('wheel', onWheel, true);
                    doc.removeEventListener('pointerdown', onPointerDown, true);
                    doc.removeEventListener('pointermove', onPointerMove, true);
                    doc.removeEventListener('pointerup', onPointerUp, true);
                    doc.removeEventListener('pointercancel', onPointerUp, true);
                    doc.removeEventListener('touchstart', onTouchStart, true);
                    doc.removeEventListener('touchmove', onTouchMove, true);
                    doc.removeEventListener('touchend', onPointerUp, true);
                });
            }

            this._scrollPauseCleanup = () => {
                for (const fn of cleanups) { try { fn(); } catch (_) {} }
            };
        }

        _getMainPriceScaleApi(chart = null) {
            try {
                const c = chart || this._getChartAndIframe().chart;
                if (!c || typeof c.getPanes !== 'function') return null;
                const pane = (c.getPanes() || [])[0];
                if (!pane) return null;
                const psApi = (typeof pane.getMainSourcePriceScale === 'function' && pane.getMainSourcePriceScale())
                    || (typeof pane.getRightPriceScales === 'function' && pane.getRightPriceScales()[0])
                    || null;
                if (!psApi || typeof psApi.getVisiblePriceRange !== 'function' || typeof psApi.setVisiblePriceRange !== 'function') return null;
                const mode = typeof psApi.getMode === 'function' ? psApi.getMode() : 0;
                if (mode === 2 || mode === 3) return null; // % / indexed modes ignore price range
                return psApi;
            } catch (_) {
                return null;
            }
        }

        _captureViewportSnapshot(chart = null) {
            const c = chart || this._getChartAndIframe().chart;
            if (!c || typeof c.getVisibleRange !== 'function') return null;
            try {
                const vr = c.getVisibleRange();
                if (!vr) return null;
                const from = Number(vr.from);
                const to = Number(vr.to);
                if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) return null;
                const snap = { from, to };
                const psApi = this._getMainPriceScaleApi(c);
                if (psApi) {
                    try {
                        const isAuto = typeof psApi.isAutoScale === 'function' ? Boolean(psApi.isAutoScale()) : true;
                        const pVr = psApi.getVisiblePriceRange();
                        snap.psAuto = isAuto;
                        if (pVr && Number.isFinite(Number(pVr.from)) && Number.isFinite(Number(pVr.to)) && Number(pVr.to) > Number(pVr.from)) {
                            snap.psFrom = Number(pVr.from);
                            snap.psTo = Number(pVr.to);
                        }
                    } catch (_) {}
                }
                return snap;
            } catch (_) {
                return null;
            }
        }

        _bindViewportSessionSync() {
            if (!this._unloadViewportSyncBound) {
                this._unloadViewportSyncBound = true;
                const flushNow = () => {
                    if (this.active && !this._restoringTabSession && !(this._pendingPreservedViewport && !this._userMovedViewport)) {
                        this._persistTabReplaySession();
                    }
                };
                window.addEventListener('pagehide', flushNow);
                window.addEventListener('beforeunload', flushNow);
                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'hidden') flushNow();
                });
            }
            const scheduleDebouncedPersist = () => {
                if (!this.active || this._restoringTabSession || (this._pendingPreservedViewport && !this._userMovedViewport)) return;
                if (this._vpPersistTimer) clearTimeout(this._vpPersistTimer);
                this._vpPersistTimer = setTimeout(() => {
                    this._vpPersistTimer = null;
                    if (this.active && !this._restoringTabSession && !(this._pendingPreservedViewport && !this._userMovedViewport)) {
                        this._persistTabReplaySession();
                    }
                }, 180);
            };
            try {
                const { chart, doc } = this._getChartAndIframe();
                if (chart && typeof chart.onVisibleRangeChanged === 'function' && !chart._tvRpVpSyncBound) {
                    chart._tvRpVpSyncBound = true;
                    chart.onVisibleRangeChanged().subscribe(null, scheduleDebouncedPersist);
                }
                if (doc && !doc._tvRpVpSyncBound) {
                    doc._tvRpVpSyncBound = true;
                    doc.addEventListener('wheel', scheduleDebouncedPersist, { passive: true, capture: true });
                    doc.addEventListener('pointerup', scheduleDebouncedPersist, { passive: true, capture: true });
                    doc.addEventListener('touchend', scheduleDebouncedPersist, { passive: true, capture: true });
                }
            } catch (_) {}
        }

        _persistTabReplaySession() {
            if (!this.active || !(this.cutoffSec > 0) || !this.symbol) return;
            try {
                const pt = window.PaperTrading;
                let prevSaved = null;
                try {
                    const rawPrev = sessionStorage.getItem(TAB_REPLAY_SESSION_KEY);
                    prevSaved = rawPrev ? JSON.parse(rawPrev) : null;
                } catch (_) { prevSaved = null; }
                const vpLocked = Boolean(this._restoringTabSession || (this._pendingPreservedViewport && !this._userMovedViewport));
                const pendingVp = (this._pendingPreservedViewport && Number(this._pendingPreservedViewport.to) > Number(this._pendingPreservedViewport.from))
                    ? this._pendingPreservedViewport
                    : null;
                const hasSeries = !vpLocked && this._getLiveSeriesBarState().size > 0;
                const curVr = vpLocked
                    ? pendingVp
                    : (hasSeries ? this._captureViewportSnapshot() : null);
                const useFrom = curVr ? Number(curVr.from) : (prevSaved && Number(prevSaved.viewFrom) > 0 ? Number(prevSaved.viewFrom) : 0);
                const useTo = curVr ? Number(curVr.to) : (prevSaved && Number(prevSaved.viewTo) > 0 ? Number(prevSaved.viewTo) : 0);
                const usePsAuto = curVr && curVr.psAuto !== undefined
                    ? Boolean(curVr.psAuto)
                    : (prevSaved && prevSaved.psAuto !== undefined ? Boolean(prevSaved.psAuto) : true);
                const usePsFrom = (curVr && Number(curVr.psFrom) > 0)
                    ? Number(curVr.psFrom)
                    : (prevSaved && Number(prevSaved.psFrom) > 0 ? Number(prevSaved.psFrom) : 0);
                const usePsTo = (curVr && Number(curVr.psTo) > 0)
                    ? Number(curVr.psTo)
                    : (prevSaved && Number(prevSaved.psTo) > 0 ? Number(prevSaved.psTo) : 0);
                sessionStorage.setItem(TAB_REPLAY_SESSION_KEY, JSON.stringify({
                    active: true,
                    symbol: String(this.symbol || ''),
                    chartRes: String(this.chartRes || '60'),
                    cutoffSec: Number(this.cutoffSec || 0),
                    updateInterval: String(this.updateInterval || 'auto'),
                    paceMode: String(this._paceMode || 'off'),
                    autoTfPace: Boolean(this.autoTfPace),
                    paceAnchorSec: Number(this.paceAnchorSec || 60),
                    paceAnchorStepRaw: String(this.paceAnchorStepRaw || 'auto'),
                    paceAnchorStepSec: Number(this.paceAnchorStepSec || 60),
                    paceAnchorRate: Number(this.paceAnchorRate || 1),
                    keepViewport: Boolean(this.keepViewport),
                    pauseOnScroll: Boolean(this.pauseOnScroll),
                    viewFrom: useFrom,
                    viewTo: useTo,
                    psAuto: usePsAuto,
                    psFrom: usePsFrom,
                    psTo: usePsTo,
                    speedIdx: Number(this._speedIdx),
                    customSpeed: this.customSpeed > 0 ? Number(this.customSpeed) : null,
                    paperAccountId: (pt && typeof pt.isTabPaperMode === 'function' && pt.isTabPaperMode() && typeof pt.getTabAccountId === 'function')
                        ? String(pt.getTabAccountId() || '')
                        : '',
                    tabId: (pt && typeof pt.getTabId === 'function') ? String(pt.getTabId() || '') : '',
                    updatedAt: Date.now()
                }));
            } catch (_) {}
        }

        _clearTabReplaySession() {
            try { sessionStorage.removeItem(TAB_REPLAY_SESSION_KEY); } catch (_) {}
        }

        async restoreSavedTabSession() {
            if (this._tabRestoreStarted) return false;
            this._tabRestoreStarted = true;
            let saved = null;
            try {
                const raw = sessionStorage.getItem(TAB_REPLAY_SESSION_KEY);
                saved = raw ? JSON.parse(raw) : null;
            } catch (_) { saved = null; }

            if (!saved || !saved.active || !(Number(saved.cutoffSec) > 0) || !saved.symbol) {
                this._tabRestoreFinished = true;
                return false;
            }
            if (this.active) {
                this._tabRestoreFinished = true;
                return false;
            }

            const t0 = Date.now();
            while (Date.now() - t0 < 5000) {
                const { chart } = this._getChartAndIframe();
                const st = this._getLiveSeriesBarState();
                const ui = window.TradeUIInstance;
                let curSym = '';
                try { curSym = chart && typeof chart.symbol === 'function' ? String(chart.symbol() || '') : ''; } catch (_) {}
                const chartReady = Boolean(window.__tvChartReady) && (!ui || typeof ui.isChartReadyForTradingPrimitives !== 'function' || ui.isChartReadyForTradingPrimitives(chart));
                if (chart && curSym && st.size >= 2 && (chartReady || (Date.now() - t0) > 2500)) break;
                await new Promise(r => setTimeout(r, 100));
            }
            // Let initial boot getBars/subscribeBars settle before calling chart.resetData()
            await new Promise(r => setTimeout(r, 260));

            const { chart } = this._getChartAndIframe();
            let curSym = '';
            try { curSym = chart && typeof chart.symbol === 'function' ? String(chart.symbol() || '') : ''; } catch (_) {}
            if (!curSym || cleanSymName(curSym) !== cleanSymName(saved.symbol)) {
                this._tabRestoreFinished = true;
                return false;
            }

            try {
                if (saved.paperAccountId && window.PaperTrading && typeof window.PaperTrading.getAccountById === 'function') {
                    const pAcc = window.PaperTrading.getAccountById(saved.paperAccountId);
                    if (pAcc && typeof window.PaperTrading.selectTabAccount === 'function') {
                        window.PaperTrading.selectTabAccount(pAcc.id, true);
                    }
                }
                this.symbol = this._resolveTrackedSymbol(curSym, null, saved.symbol);
                if (saved.updateInterval) this.updateInterval = String(saved.updateInterval);
                if (saved.paceMode === 'bar_pace' || saved.paceMode === 'live_tick' || saved.paceMode === 'off') {
                    this._paceMode = saved.paceMode;
                } else {
                    this.autoTfPace = Boolean(saved.autoTfPace);
                }
                if (Number(saved.paceAnchorSec) > 0) this.paceAnchorSec = Number(saved.paceAnchorSec);
                if (saved.paceAnchorStepRaw) this.paceAnchorStepRaw = String(saved.paceAnchorStepRaw);
                if (Number(saved.paceAnchorStepSec) > 0) this.paceAnchorStepSec = Number(saved.paceAnchorStepSec);
                if (Number(saved.paceAnchorRate) > 0) this.paceAnchorRate = Number(saved.paceAnchorRate);
                this.keepViewport = saved.keepViewport !== undefined ? Boolean(saved.keepViewport) : true;
                this.pauseOnScroll = saved.pauseOnScroll !== undefined ? Boolean(saved.pauseOnScroll) : true;
                if (Number.isFinite(Number(saved.speedIdx)) && SPEED_STEPS[Number(saved.speedIdx)]) {
                    this._speedIdx = Number(saved.speedIdx);
                }
                if (Number(saved.customSpeed) > 0) {
                    this.customSpeed = Math.min(MAX_REPLAY_SPEED, Math.max(MIN_REPLAY_SPEED, Number(saved.customSpeed)));
                } else {
                    this.customSpeed = null;
                }
                this._appliedPrefsKey = this._getPrefsContextKey(curSym);
                if (saved.chartRes && chart && typeof chart.resolution === 'function' && String(chart.resolution()) !== String(saved.chartRes) && typeof chart.setResolution === 'function') {
                    await new Promise((resolve) => {
                        let done = false;
                        const fin = () => { if (!done) { done = true; resolve(); } };
                        setTimeout(fin, 1200);
                        try { chart.setResolution(String(saved.chartRes), fin); } catch (_) { fin(); }
                    });
                }
                this._restoringTabSession = true;
                const savedVr = (Number(saved.viewFrom) > 0 && Number(saved.viewTo) > Number(saved.viewFrom) && Number(saved.viewFrom) <= Number(saved.cutoffSec))
                    ? {
                        from: Number(saved.viewFrom),
                        to: Number(saved.viewTo),
                        psAuto: saved.psAuto !== undefined ? Boolean(saved.psAuto) : true,
                        psFrom: Number(saved.psFrom || 0),
                        psTo: Number(saved.psTo || 0)
                    }
                    : null;
                try {
                    await this.jumpToTimestamp(Number(saved.cutoffSec), !savedVr, undefined, {
                        preserveViewport: Boolean(savedVr),
                        preservedViewportRange: savedVr
                    });
                } finally {
                    this._restoringTabSession = false;
                    if (!this._pendingPreservedViewport) {
                        this._persistTabReplaySession();
                    }
                }
            } finally {
                this._tabRestoreFinished = true;
            }
            if (this.active && this.cutoffSec > 0) {
                this._scheduleCutViewportAlign(this.cutoffSec);
                setTimeout(() => { if (this.active && !this._userMovedViewport) this._ensureReplayPriceScaleVisible(); }, 180);
            }

            try {
                const pt = window.PaperTrading;
                if (pt) {
                    if (typeof pt.hydrateScope === 'function') {
                        await pt.hydrateScope(pt.getTabAccountId(), pt.getActiveScope());
                    }
                    pt.publishTabPresence?.(false);
                }
                this._notifyTradingStateChanged();
                const posCnt = pt && pt.isTabPaperMode?.() ? (pt.getPositions?.() || []).length : 0;
                const ordCnt = pt && pt.isTabPaperMode?.() ? (pt.getOrders?.() || []).length : 0;
                const extra = (posCnt || ordCnt) ? ` · ${posCnt} open, ${ordCnt} pending` : '';
                window.FyersAPI?.showToast?.(`Restored Bar Replay (${fmtIstClock(Number(saved.cutoffSec) * 1000)})${extra}`, 'info');
            } catch (_) {}
            return true;
        }

        _installBridge() {
            const self = this;
            window.TVBarReplayBridge = {
                isCuttingHistory(symbolInfo) {
                    if (!self.active || !(self.cutoffSec > 0)) return false;
                    if (!symbolInfo || !self.symbol) return true;
                    return cleanSymName(symbolInfo.name) === cleanSymName(self.symbol);
                },
                getCutoffSec() {
                    return self.cutoffSec || 0;
                },
                getStepSec(res) {
                    return resolutionToSec(res);
                },
                onPastError(errMsg, gotCount, fromSec, toSec) {
                    self.onPastHistoryStatus({ hadError: true, errMsg, gotCount, requestedFrom: fromSec, requestedTo: toSec });
                },
                convertBarsForChartTf(bars, targetRes, cutSec) {
                    return self.convertBarsForChartTf(bars, targetRes, cutSec);
                },
                getPreloadedPastBars(symbolInfo, resolution, fromSec, toSec) {
                    if (!self.active || !(self.cutoffSec > 0)) return null;
                    if (cleanSymName(symbolInfo?.name) !== cleanSymName(self.symbol)) return null;
                    if (String(resolution || '') !== String(self.chartRes || '')) return null;
                    const arr = self._preloadedPastChartBars;
                    if (!Array.isArray(arr) || arr.length < 15) return null;
                    const cutMs = self.cutoffSec * 1000;
                    const filtered = arr.filter(b => b && b.time <= cutMs);
                    if (filtered.length >= 15) {
                        setTimeout(() => self._onCutDeliveredInternal(symbolInfo, resolution, filtered), 25);
                        return filtered;
                    }
                    return null;
                },
                onCutBarsDelivered(symbolInfo, resolution, bars) {
                    self._onCutDeliveredInternal(symbolInfo, resolution, bars);
                },
                onGetBarsSettled() {
                    self._onGetBarsSettled();
                },
                onSubscribe(symbolInfo, resolution, onRealtimeCallback, subscriberUID, onResetCacheNeededCallback) {
                    self.subscribers.set(subscriberUID, { symbolInfo, resolution, onRealtimeCallback, onResetCacheNeededCallback });
                    if (self.active) {
                        if (self._exitReleaseTimer) { clearTimeout(self._exitReleaseTimer); self._exitReleaseTimer = null; }
                        const newSym = self._resolveTrackedSymbol(symbolInfo?.name || self.symbol || '', symbolInfo);
                        if (newSym && cleanSymName(newSym) !== cleanSymName(self.symbol)) {
                            self.symbol = newSym;
                            self._applySavedReplayPrefsForContext(false, newSym);
                            self._queue = [];
                            self._rawForwardBars = [];
                            self._preloadedFutureChartBars = [];
                            self._preloadedAllChartBars = [];
                            self._preloadedAllRes = '';
                            if (self._capturedBarsByRes) self._capturedBarsByRes.clear();
                            if (self._capturedCacheEntries) self._capturedCacheEntries.clear();
                            if (self._earliestRenderedMsByRes) self._earliestRenderedMsByRes.clear();
                            self._queueFetchedToSec = self.cutoffSec;
                            self._prefetchPromise = null;
                            self._prefetchGen = (self._prefetchGen || 0) + 1;
                            self._prefetchQueue();
                        } else if (newSym) {
                            self._applySavedReplayPrefsForContext(false, newSym);
                        }
                        self.chartRes = String(resolution || self.chartRes);
                        self._renderBar();
                        return true;
                    }
                    return false;
                },
                onUnsubscribe(subscriberUID) {
                    const had = self.subscribers.has(subscriberUID);
                    self.subscribers.delete(subscriberUID);
                    return self.active && had;
                }
            };
        }

        isActive() { return Boolean(this.active); }
        getCurrentTimeMs() { return this.active && this.cutoffSec > 0 ? this.cutoffSec * 1000 : Date.now(); }
        getCurrentPrice(sym = this.symbol, res = this.chartRes) {
            if (!this.active) return 0;
            const targetClean = cleanSymName(sym || this.symbol);
            const selfClean = cleanSymName(this.symbol);
            if (targetClean && selfClean && targetClean !== selfClean) return 0;
            const key = `${selfClean || targetClean}_${String(res || this.chartRes || '60')}`;
            const delivered = this._lastDeliveredBarByRes?.get?.(key);
            const dc = Number(delivered?.close);
            if (Number.isFinite(dc) && dc > 0) return dc;
            if (this._lastDeliveredBarByRes?.size) {
                for (const [k, bar] of this._lastDeliveredBarByRes.entries()) {
                    if (!selfClean || k.startsWith(`${selfClean}_`)) {
                        const bc = Number(bar?.close);
                        if (Number.isFinite(bc) && bc > 0) return bc;
                    }
                }
            }
            const past = this._preloadedPastChartBars;
            if (Array.isArray(past) && past.length) {
                const pc = Number(past[past.length - 1]?.close);
                if (Number.isFinite(pc) && pc > 0) return pc;
            }
            return 0;
        }
        _syncReplayQuoteNow(closePx, barMs = 0) {
            const c = Number(closePx);
            if (!Number.isFinite(c) || c <= 0) return;
            const ui = window.TradeUIInstance || window.TradeUI;
            const isInd = ui && typeof ui._isIndianSymbol === 'function'
                ? ui._isIndianSymbol(this.symbol)
                : (window.TradingEngine?.getMarketType?.(this.symbol) === 'indian');
            const spread = (ui && typeof ui._computeSyntheticSpread === 'function')
                ? Number(ui._computeSyntheticSpread(c, this.symbol) || 0)
                : (isInd ? 0.05 : Number((c * 0.0001).toFixed(5)));
            const askPx = Number((c + spread).toFixed(isInd ? 2 : 5));
            const tsMs = Number(barMs || (this.cutoffSec ? this.cutoffSec * 1000 : 0) || Date.now());
            if (ui) {
                ui._hasBrokerBidAsk = false;
                ui.lastLiveCandlePrice = c;
            }
            if (window.PaperTrading && typeof window.PaperTrading.onPriceTick === 'function') {
                try { window.PaperTrading.onPriceTick(this.symbol, c, askPx, tsMs, { _fromReplay: true }); } catch (_) {}
            }
            if (ui && typeof ui.onLivePriceUpdate === 'function') {
                try { ui.onLivePriceUpdate(c, this.symbol, c, askPx, { _fromReplay: true }); } catch (_) {}
            }
        }

        getTheme() {
            const ui = window.TradeUIInstance;
            if (ui && typeof ui.getTheme === 'function') {
                try { return ui.getTheme(); } catch (_) {}
            }
            return { isDark: document.documentElement.classList.contains('theme-dark') };
        }

        _getChartAndIframe() {
            const w = window.tvWidget;
            let chart = null;
            try { chart = w && typeof w.activeChart === 'function' ? w.activeChart() : null; } catch (_) {}
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe[id^="tradingview_"]');
            const doc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
            return { w, chart, iframe, doc };
        }

        // =========================================================
        // Header Toolbar Button (Exact TradingView Replay Button)
        // =========================================================
        injectButton(targetEl, iframeDoc) {
            if (!iframeDoc) return;
            this._bindKeyboardShortcuts(iframeDoc);
            this._ensureIntervalSync();
            const exist = iframeDoc.getElementById('tv-header-bar-replay-btn');
            if (exist) {
                this._headerBtn = exist;
                this._updateHeaderBtnState();
                return;
            }
            // Place cleanly right after Alert or Indicators button matching TradingView layout
            const alertWrap = iframeDoc.getElementById('header-toolbar-alerts-hub');
            const indWrap = iframeDoc.getElementById('header-toolbar-indicators');
            const anchor = alertWrap || indWrap || targetEl;
            if (!anchor || !anchor.parentNode) return;

            if (!iframeDoc.getElementById('tv-header-replay-style')) {
                const st = iframeDoc.createElement('style');
                st.id = 'tv-header-replay-style';
                st.textContent = `
                    #header-toolbar-bar-replay { display: inline-flex; align-items: center; height: 100%; }
                    #tv-header-bar-replay-btn .tv-rp-hdr-lbl { display: inline-block; }
                    @media (max-width: 767px) {
                        #tv-header-bar-replay-btn.withText-ptpAHg8E { padding-right: 5px !important; padding-left: 5px !important; }
                        #tv-header-bar-replay-btn .tv-rp-hdr-lbl { display: none !important; }
                    }
                `;
                (iframeDoc.head || iframeDoc.documentElement).appendChild(st);
            }

            const wrap = iframeDoc.createElement('div');
            wrap.className = 'group-MBOVGQRI';
            wrap.id = 'header-toolbar-bar-replay';
            wrap.innerHTML = `
                <div class="wrap-n5bmFxyX">
                    <button id="tv-header-bar-replay-btn" type="button" tabindex="-1"
                        aria-label="Bar Replay" data-role="button" data-tooltip="Bar Replay"
                        class="button-OhqNVIYA button-ptpAHg8E withText-ptpAHg8E button-GwQQdU8S apply-common-tooltip isInteractive-GwQQdU8S accessible-GwQQdU8S">
                        <span role="img" class="icon-GwQQdU8S" aria-hidden="true">${SVG.headerReplay}</span>
                        <div class="js-button-text text-GwQQdU8S tv-rp-hdr-lbl">Replay</div>
                    </button>
                </div>
            `;
            anchor.parentNode.insertBefore(wrap, anchor.nextSibling);

            const btn = wrap.querySelector('#tv-header-bar-replay-btn');
            if (btn) {
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (this.panelOpen) this.closePanel();
                    else this.openPanel();
                };
                this._headerBtn = btn;
                this._updateHeaderBtnState();
            }
        }

        _updateHeaderBtnState() {
            const btn = this._headerBtn;
            if (!btn) return;
            const on = Boolean(this.panelOpen || this.active);
            btn.classList.toggle('isActive-GwQQdU8S', on);
            btn.classList.toggle('pressed-GwQQdU8S', on);
            const tip = this.active ? `Bar Replay (${fmtIstClock(this.cutoffSec * 1000)})` : 'Bar Replay';
            btn.setAttribute('data-tooltip', tip);
            btn.setAttribute('aria-label', tip);
            try { btn.dispatchEvent(new CustomEvent('common-tooltip-update')); } catch (_) {}
        }

        _bindKeyboardShortcuts(targetDoc) {
            if (!targetDoc) return;
            if (!this._onKeyDown) {
                this._onKeyDown = (e) => {
                    if (!this.panelOpen || !this.active) return;
                    const t = e.target;
                    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(String(t.tagName || '').toUpperCase()))) return;
                    if (document.getElementById('tv-replay-date-modal') || document.getElementById('tv-replay-rewind-modal')) return;
                    if (e.code === 'Space' || e.key === ' ') {
                        if (e.ctrlKey || e.metaKey || e.altKey) return;
                        e.preventDefault();
                        e.stopPropagation();
                        this.togglePlay();
                    } else if (e.shiftKey && e.key === 'ArrowDown') {
                        e.preventDefault();
                        e.stopPropagation();
                        this.togglePlay();
                    } else if (e.shiftKey && e.key === 'ArrowRight') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!e.repeat || this._stepHoldDir !== 'fwd') this._startStepHold('fwd', 'kbd');
                    } else if (e.shiftKey && e.key === 'ArrowLeft') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!e.repeat || this._stepHoldDir !== 'back') this._startStepHold('back', 'kbd');
                    }
                };
                this._onKeyUp = (e) => {
                    if (this._stepHoldSource === 'kbd' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Shift')) {
                        this._stopStepHold();
                    }
                };
            }
            if (!this._kbdBoundDocs) this._kbdBoundDocs = new WeakSet();
            if (this._kbdBoundDocs.has(targetDoc)) return;
            this._kbdBoundDocs.add(targetDoc);
            try { targetDoc.addEventListener('keydown', this._onKeyDown, true); } catch (_) {}
            try { targetDoc.addEventListener('keyup', this._onKeyUp, true); } catch (_) {}
        }

        get autoTfPace() { return this._paceMode === 'live_tick' || this._paceMode === 'bar_pace'; }
        set autoTfPace(v) {
            this._paceMode = v ? (this._paceMode === 'bar_pace' ? 'bar_pace' : 'live_tick') : 'off';
        }
        get paceMode() { return this._paceMode || 'off'; }
        set paceMode(v) {
            this._paceMode = (v === 'live_tick' || v === 'bar_pace') ? v : 'off';
        }

        get speedIdx() { return this._speedIdx; }
        set speedIdx(v) {
            const n = Number(v);
            if (Number.isFinite(n) && SPEED_STEPS[n]) {
                this._speedIdx = n;
                this.customSpeed = null;
            }
        }

        _getCurrentSpeedMeta() {
            if (this.customSpeed != null && Number(this.customSpeed) > 0) {
                return formatSpeedMeta(Number(this.customSpeed));
            }
            return SPEED_STEPS[this._speedIdx] || SPEED_STEPS[DEFAULT_SPEED_IDX >= 0 ? DEFAULT_SPEED_IDX : 12];
        }

        _reanchorBarPace() {
            if (this._paceMode !== 'bar_pace') return;
            const curSec = Math.max(0.05, resolutionToSec(this.chartRes || '60'));
            const stepRaw = String(this.updateInterval || 'auto');
            this.paceAnchorSec = curSec;
            this.paceAnchorStepRaw = stepRaw;
            this.paceAnchorStepSec = (stepRaw === 'auto') ? curSec : Math.max(0.05, resolutionToSec(stepRaw));
            this.paceAnchorRate = this._getCurrentSpeedMeta().val;
        }

        _resolveAdaptedStepForChartRes(targetRes = this.chartRes) {
            if (this._paceMode !== 'bar_pace') return String(this.updateInterval || 'auto');
            if (this.paceAnchorStepRaw === 'auto') return 'auto';
            const curSec = Math.max(0.05, resolutionToSec(targetRes || '60'));
            const anchorSec = Math.max(0.05, Number(this.paceAnchorSec || curSec));
            const anchorStepSec = Math.max(0.05, Number(this.paceAnchorStepSec || anchorSec));
            if (anchorStepSec >= anchorSec * 0.99) return 'auto';

            const idealStepSec = anchorStepSec * (curSec / anchorSec);
            const anchorWasTick = String(this.paceAnchorStepRaw || '').toUpperCase().endsWith('T');
            const subOpts = this.getUpdateIntervalOptionsForRes(targetRes).filter(o => o && o.val !== 'auto');
            if (!subOpts.length) return 'auto';

            // Avoid hopping from non-tick charts into ultra-dense tick synthesis unless chart itself is <= 1s
            const nonTickPool = (!anchorWasTick && curSec > 1.5)
                ? subOpts.filter(o => !String(o.val).toUpperCase().endsWith('T'))
                : subOpts;
            const basePool = nonTickPool.length ? nonTickPool : subOpts;
            const strictSub = basePool.filter(o => o.sec < curSec * 0.999);
            const pool = strictSub.length ? strictSub : basePool;

            let best = pool[0];
            let bestDist = Infinity;
            for (const o of pool) {
                const dist = Math.abs(Math.log(Math.max(0.0005, o.sec) / Math.max(0.0005, idealStepSec)));
                if (dist < bestDist - 1e-9 || (Math.abs(dist - bestDist) <= 1e-9 && o.sec < best.sec)) {
                    best = o;
                    bestDist = dist;
                }
            }
            if (!best || best.sec >= curSec * 0.999) return 'auto';
            return best.val;
        }

        _formatBarDuration(sec) {
            const s = Number(sec || 0);
            if (!Number.isFinite(s) || s <= 0) return '—';
            if (s < 0.5) {
                const barsPerSec = 1 / s;
                const bpsStr = barsPerSec >= 10
                    ? String(Math.round(barsPerSec))
                    : String(Number(barsPerSec.toFixed(1)));
                return `~${bpsStr} bars/s`;
            }
            if (s < 1) return `~${s.toFixed(2)}s/bar`;
            if (s < 10) return `~${s.toFixed(1)}s/bar`;
            if (s < 60) return `~${Math.round(s)}s/bar`;
            if (s < 3600) return `~${(s / 60).toFixed(1)}m/bar`;
            return `~${(s / 3600).toFixed(1)}h/bar`;
        }

        setSpeed(val, reschedulePlaying = true, preserveBarPaceAnchor = false) {
            const clamped = Math.min(MAX_REPLAY_SPEED, Math.max(MIN_REPLAY_SPEED, Number(val || 1)));
            const exactIdx = SPEED_STEPS.findIndex(s => Math.abs(s.val - clamped) < 1e-6);
            if (exactIdx >= 0) {
                this._speedIdx = exactIdx;
                this.customSpeed = null;
            } else {
                this.customSpeed = clamped;
            }
            if (!preserveBarPaceAnchor && this._paceMode === 'bar_pace') {
                this._reanchorBarPace();
            }
            this._saveReplayPrefsForContext();
            this._persistTabReplaySession();
            if (reschedulePlaying && this.playing) {
                this.pause();
                this.play();
            } else {
                this._syncBarState();
            }
            return this._getCurrentSpeedMeta();
        }

        _getEffectivePlaybackPlan() {
            const sp = this._getCurrentSpeedMeta();
            const curSec = Math.max(0.05, resolutionToSec(this.chartRes || '60'));
            const anchorSec = Math.max(0.05, Number(this.paceAnchorSec || curSec));
            let baseRate = sp.val;
            let tfMult = 1;
            let adaptedStepTf = String(this.updateInterval || 'auto');

            if (this._paceMode === 'live_tick') {
                tfMult = curSec / anchorSec;
            } else if (this._paceMode === 'bar_pace') {
                adaptedStepTf = this._resolveAdaptedStepForChartRes(this.chartRes);
                baseRate = Math.min(MAX_REPLAY_SPEED, Math.max(MIN_REPLAY_SPEED, Number(this.paceAnchorRate || sp.val)));
                const anchorStepSec = (this.paceAnchorStepRaw === 'auto')
                    ? anchorSec
                    : Math.max(0.05, Number(this.paceAnchorStepSec || anchorSec));
                const anchorTicksPerBar = (this.paceAnchorStepRaw === 'auto') ? 1 : Math.max(1, anchorSec / anchorStepSec);
                const effStepSec = (adaptedStepTf === 'auto') ? curSec : Math.max(0.05, resolutionToSec(adaptedStepTf));
                const curTicksPerBar = (adaptedStepTf === 'auto') ? 1 : Math.max(1, curSec / effStepSec);
                tfMult = curTicksPerBar / anchorTicksPerBar;
            }

            const effTfForBar = this._paceMode === 'bar_pace' ? adaptedStepTf : this._getEffectiveStepTf();
            const effStepSecNow = (effTfForBar === 'auto') ? curSec : Math.max(0.05, resolutionToSec(effTfForBar));
            const curTicksForBar = (effTfForBar === 'auto') ? 1 : Math.max(1, curSec / effStepSecNow);

            const effectiveRate = Math.min(MAX_REPLAY_SPEED, Math.max(MIN_REPLAY_SPEED, Number((baseRate * tfMult).toFixed(2))));
            let intervalMs;
            let batch;
            if (effectiveRate <= 20) {
                intervalMs = Math.max(40, Math.round(1000 / effectiveRate));
                batch = 1;
            } else if (effectiveRate <= 500) {
                intervalMs = 40;
                batch = Math.max(1, Math.round(effectiveRate / 25));
            } else {
                intervalMs = 25;
                batch = Math.max(1, Math.round(effectiveRate / 40));
            }
            return {
                mode: this._paceMode || 'off',
                baseRate,
                tfMult,
                effectiveRate,
                intervalMs,
                batch,
                adaptedStepTf,
                secPerBar: curTicksForBar / Math.max(MIN_REPLAY_SPEED, effectiveRate),
                scaled: Boolean(this.autoTfPace && Math.abs(tfMult - 1) > 0.01)
            };
        }

        applyBarPacePreset(enable = true) {
            this._paceMode = enable ? 'bar_pace' : 'off';
            if (this._paceMode === 'bar_pace') {
                this.intrabarTicks = true;
                this._reanchorBarPace();
            }
            this._saveReplayPrefsForContext();
            this._persistTabReplaySession();
            if (this.playing) {
                this.pause();
                this.play();
            } else {
                this._renderBar();
            }
            const plan = this._getEffectivePlaybackPlan();
            const stepDesc = this.updateInterval === 'auto' ? '1 bar/step' : `${resolutionLabel(this.updateInterval)} sub-bars`;
            window.FyersAPI?.showToast?.(
                this._paceMode === 'bar_pace'
                    ? `Lock Bar Pace ON (${this._formatBarDuration(plan.secPerBar)} · ${stepDesc} from ${resolutionLabel(this.chartRes)})`
                    : 'Lock Bar Pace disabled',
                'info'
            );
            return this._paceMode === 'bar_pace';
        }

        applyLiveTickPreset(enable = true) {
            this._paceMode = enable ? 'live_tick' : 'off';
            if (this._paceMode === 'live_tick') {
                this.paceAnchorSec = Math.max(0.05, resolutionToSec(this.chartRes || '1'));
                this.intrabarTicks = true;
                this.updateInterval = '1S';
                if (this.active) {
                    this._queue = [];
                    this._rawForwardBars = [];
                    this._rawForwardCursorIdx = 0;
                    this._rawForwardSubIdx = 0;
                    this._rawForwardLastSec = 0;
                    this._queueFetchedToSec = this.cutoffSec;
                    this._prefetchQueue();
                }
            } else if (this.updateInterval === '1S') {
                this.updateInterval = 'auto';
            }
            this._saveReplayPrefsForContext();
            this._persistTabReplaySession();
            if (this.playing) {
                this.pause();
                this.play();
            } else {
                this._renderBar();
            }
            window.FyersAPI?.showToast?.(
                this._paceMode === 'live_tick'
                    ? `Live Tick Pace active (1s ticks + Auto TF speed scaling from ${resolutionLabel(this.chartRes)})`
                    : 'Live Tick Pace disabled',
                'info'
            );
            return this._paceMode === 'live_tick';
        }

        _syncPaceForChartResChange(nextRes) {
            if (this._paceMode === 'bar_pace') {
                this.updateInterval = this._resolveAdaptedStepForChartRes(nextRes);
                this._saveReplayPrefsForContext();
                this._persistTabReplaySession();
            } else if (this._paceMode === 'off' && this.updateInterval !== 'auto' && resolutionToSec(this.updateInterval) > resolutionToSec(nextRes)) {
                this.updateInterval = 'auto';
                this._saveReplayPrefsForContext();
            }
        }

        _ensureIntervalSync() {
            if (this._intervalSubBound) return;
            const { chart } = this._getChartAndIframe();
            if (!chart || typeof chart.onIntervalChanged !== 'function') return;
            this._intervalSubBound = true;
            try {
                this.chartRes = String(chart.resolution() || this.chartRes || '60');
                chart.onIntervalChanged().subscribe(null, (interval) => {
                    const nextRes = String(interval || chart.resolution() || this.chartRes || '60');
                    const changed = nextRes !== this.chartRes;
                    const wasPlaying = this.playing;
                    this.chartRes = nextRes;
                    if (changed) this._syncPaceForChartResChange(nextRes);
                    if (changed && this.active) {
                        this._preloadedPastChartBars = [];
                        this._preloadedFutureChartBars = [];
                        this._queue = [];
                        this._rawForwardBars = [];
                        this._rawForwardCursorIdx = 0;
                        this._rawForwardSubIdx = 0;
                        this._rawForwardLastSec = 0;
                        this._queueFetchedToSec = this.cutoffSec;
                        this._prefetchPromise = null;
                        this._prefetchGen = (this._prefetchGen || 0) + 1;
                        this._lastDeliveredBarByRes.clear();
                        this._anchorOffsetByRes.clear();
                        this._pendingScrollSec = this.cutoffSec;
                        this._prefetchQueue();
                        if (wasPlaying && this.autoTfPace) {
                            this.pause();
                            this.play();
                        }
                    }
                    if (this.panelOpen) this._renderBar();
                });
            } catch (_) {}
        }

        getChartTfOptions() {
            const sub = Array.from(this.subscribers.values())[0];
            const rawSymRes = (sub && sub.symbolInfo && Array.isArray(sub.symbolInfo.supported_resolutions))
                ? sub.symbolInfo.supported_resolutions
                : (window._tvLastResolvedSymbolInfo && Array.isArray(window._tvLastResolvedSymbolInfo.supported_resolutions)
                    ? window._tvLastResolvedSymbolInfo.supported_resolutions
                    : DEFAULT_SUPPORTED_INTERVALS);
            const bySec = new Map();
            const addRes = (r) => {
                const raw = String(r || '').trim();
                if (!raw) return;
                const up = raw.toUpperCase();
                const norm = (up === 'D' || up === '1D') ? '1D'
                    : (up === 'W' || up === '1W') ? '1W'
                    : (up === 'M' || up === '1M') ? '1M'
                    : raw;
                const sec = resolutionToSec(norm);
                if (!bySec.has(sec)) bySec.set(sec, { val: norm, label: resolutionLabel(norm), sec });
            };
            for (const r of rawSymRes) addRes(r);
            addRes(this.chartRes);
            return Array.from(bySec.values()).sort((a, b) => a.sec - b.sec);
        }

        async setChartTimeframe(newRes) {
            const target = String(newRes || '').trim();
            if (!target) return false;
            const { chart } = this._getChartAndIframe();
            const wasPlaying = this.playing;
            this.pause();
            this._closeMenus();
            this.chartRes = target;
            this._syncPaceForChartResChange(target);
            if (this.active) {
                this._preloadedPastChartBars = [];
                this._preloadedFutureChartBars = [];
                this._queue = [];
                this._rawForwardBars = [];
                this._rawForwardCursorIdx = 0;
                this._rawForwardSubIdx = 0;
                this._rawForwardLastSec = 0;
                this._queueFetchedToSec = this.cutoffSec;
                this._prefetchPromise = null;
                this._prefetchGen = (this._prefetchGen || 0) + 1;
                this._lastDeliveredBarByRes.clear();
                this._anchorOffsetByRes.clear();
                this._pendingScrollSec = this.cutoffSec;
                this._purgeSymbolDataCache(this.symbol);
                if (window.PaperTrading && typeof window.PaperTrading.saveReplayCursor === 'function') {
                    window.PaperTrading.saveReplayCursor(this.cutoffSec, this.symbol, target);
                }
                this._persistTabReplaySession();
            }
            if (chart && typeof chart.setResolution === 'function') {
                try {
                    await new Promise((resolve) => {
                        let done = false;
                        const fin = () => { if (!done) { done = true; resolve(); } };
                        setTimeout(fin, 1200);
                        chart.setResolution(target, fin);
                    });
                } catch (_) {}
            }
            if (this.active) {
                this._prefetchQueue();
                this._notifyTradingStateChanged();
                if (this._tradeReplayCtx) {
                    this._resetTradeReplayShapes(true);
                    setTimeout(() => { if (this.active) this._syncTradeReplayVisuals(); }, 180);
                }
                if (this.cutoffSec > 0) {
                    this._scheduleCutViewportAlign(this.cutoffSec);
                }
                if (wasPlaying) this.play();
            }
            this._renderBar();
            return true;
        }

        getUpdateIntervalOptionsForRes(res) {
            const chartSec = resolutionToSec(res || this.chartRes);
            const sub = Array.from(this.subscribers.values())[0];
            const rawSymRes = (sub && sub.symbolInfo && Array.isArray(sub.symbolInfo.supported_resolutions))
                ? sub.symbolInfo.supported_resolutions
                : (window._tvLastResolvedSymbolInfo && Array.isArray(window._tvLastResolvedSymbolInfo.supported_resolutions)
                    ? window._tvLastResolvedSymbolInfo.supported_resolutions
                    : DEFAULT_SUPPORTED_INTERVALS);
            const bySec = new Map();
            const addRes = (r) => {
                const raw = String(r || '').trim();
                if (!raw) return;
                const up = raw.toUpperCase();
                const norm = (up === 'D' || up === '1D') ? '1D'
                    : (up === 'W' || up === '1W') ? '1W'
                    : (up === 'M' || up === '1M') ? '1M'
                    : raw;
                const sec = resolutionToSec(norm);
                if (sec <= chartSec && !bySec.has(sec)) {
                    bySec.set(sec, { val: norm, label: resolutionLabel(norm), sec });
                }
            };
            for (const r of rawSymRes) addRes(r);
            addRes(res || this.chartRes);
            const items = Array.from(bySec.values()).sort((a, b) => a.sec - b.sec);
            return [
                { val: 'auto', label: 'Auto', desc: resolutionLabel(res || this.chartRes), sec: chartSec },
                ...items.map(it => ({ val: it.val, label: it.label, desc: '', sec: it.sec }))
            ];
        }

        getUpdateIntervalOptions() {
            return this.getUpdateIntervalOptionsForRes(this.chartRes);
        }

        openPanel() {
            this.panelOpen = true;
            this._ensureIntervalSync();
            const { chart, doc } = this._getChartAndIframe();
            if (doc) this._bindKeyboardShortcuts(doc);
            if (chart) {
                try {
                    this.symbol = this._resolveTrackedSymbol(chart.symbol() || this.symbol || 'XAUUSD');
                    this.chartRes = String(chart.resolution() || this.chartRes || '60');
                } catch (_) {}
            }
            this._applySavedReplayPrefsForContext(false);
            this._captureCurrentSeriesBars(chart);
            this._updateHeaderBtnState();
            this._renderBar();
            // Just like TradingView: opening Replay enters Select Bar mode immediately unless already cut!
            if (!this.active) {
                this.startSelectBar();
            }
        }

        closePanel() {
            if (this.active) {
                this.requestExitReplay();
                return;
            }
            this._stopStepHold();
            this.stopSelectBar();
            this._closeMenus();
            this._hideBarTooltip();
            this.panelOpen = false;
            if (this._barEl) this._barEl.style.display = 'none';
            this._lastBarGeomSig = '';
            this._syncNoticeHubClearance();
            this._updateHeaderBtnState();
        }

        _captureCurrentSeriesBars(chart, opts = {}) {
            const barsOut = [];
            try {
                // 1. Live TV series collection
                const ui = window.TradeUIInstance;
                const coll = ui && typeof ui._getChartActiveBarsCollection === 'function' ? ui._getChartActiveBarsCollection(chart) : null;
                const list = coll && coll.barsList;
                if (list) {
                    const rawItems = Array.isArray(list._items) && Number.isFinite(list._start) && Number.isFinite(list._end)
                        ? list._items.slice(list._start, list._end)
                        : (typeof list.items === 'function' ? list.items() : []);
                    for (const row of rawItems) {
                        const v = row && row.value;
                        if (Array.isArray(v) && v.length >= 5) {
                            const tRaw = Number(v[0]);
                            const tMs = tRaw > 1e12 ? tRaw : tRaw * 1000;
                            barsOut.push({ time: tMs, open: Number(v[1]), high: Number(v[2]), low: Number(v[3]), close: Number(v[4]), volume: Number(v[5] || 1) });
                        }
                    }
                }
            } catch (_) {}
            // 2. Fallback / merge from Datafeed's _barsCache (or existing preloaded bars for this same resolution)
            try {
                const clean = cleanSymName(this.symbol);
                let liveRes = String(this.chartRes || '60');
                try { if (chart && typeof chart.resolution === 'function') liveRes = String(chart.resolution() || liveRes); } catch (_) {}
                const m = new Map();
                if (opts && opts.mergeExisting && this._preloadedAllRes === liveRes && Array.isArray(this._preloadedAllChartBars)) {
                    for (const b of this._preloadedAllChartBars) {
                        if (b && b.time > 0) m.set(Number(b.time), b);
                    }
                }
                for (const b of barsOut) m.set(b.time, b);
                const firstRenderedMs = barsOut.length >= 15 ? Math.min(...barsOut.map(b => Number(b.time || Infinity))) : Infinity;
                if (!this.active && window._barsCache) {
                    if (!this._capturedCacheEntries) this._capturedCacheEntries = new Map();
                    for (const [k, arr] of Object.entries(window._barsCache)) {
                        if (k.toUpperCase().includes(clean) && Array.isArray(arr) && arr.length >= 15) {
                            this._capturedCacheEntries.delete(k);
                            this._capturedCacheEntries.set(k, arr.slice());
                            while (this._capturedCacheEntries.size > 8) {
                                const oldest = this._capturedCacheEntries.keys().next().value;
                                if (oldest === undefined) break;
                                this._capturedCacheEntries.delete(oldest);
                            }
                            if (k.endsWith(`_${liveRes}`)) {
                                for (const b of arr) {
                                    const bt = Number(b && b.time);
                                    // Avoid mixing alternate-offset cache bars into an already-loaded live series
                                    if (bt > 0 && (barsOut.length < 15 || bt < firstRenderedMs)) {
                                        if (!m.has(bt)) m.set(bt, { time: bt, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume || 1) });
                                    }
                                }
                            }
                        }
                    }
                }
                const sorted = Array.from(m.values()).sort((a, b) => a.time - b.time);
                if (sorted.length > 0) {
                    if (!this._capturedBarsByRes) this._capturedBarsByRes = new Map();
                    if (!this._earliestRenderedMsByRes) this._earliestRenderedMsByRes = new Map();
                    if (!this.active && sorted.length >= 15) {
                        this._capturedBarsByRes.delete(liveRes);
                        this._capturedBarsByRes.set(liveRes, sorted);
                        while (this._capturedBarsByRes.size > 4) {
                            const oldestRes = this._capturedBarsByRes.keys().next().value;
                            if (oldestRes === undefined) break;
                            this._capturedBarsByRes.delete(oldestRes);
                        }
                    }
                    if (barsOut.length >= 15 && Number.isFinite(firstRenderedMs) && firstRenderedMs < Infinity) {
                        const prevEarliest = this._earliestRenderedMsByRes.get(liveRes) || Infinity;
                        if (!this.active || firstRenderedMs < prevEarliest) {
                            this._earliestRenderedMsByRes.set(liveRes, firstRenderedMs);
                        }
                    }
                    // Never shrink a richer full-history capture during replay cuts/jumps
                    if (this.active && this._preloadedAllRes === liveRes && Array.isArray(this._preloadedAllChartBars) && this._preloadedAllChartBars.length > 0) {
                        this._mergeBarsIntoPreloaded(sorted, liveRes);
                    } else {
                        this._preloadedAllChartBars = sorted;
                        this._preloadedAllRes = liveRes;
                    }
                    if (!this.active) {
                        this._liveLastSecBeforeReplay = Math.floor(sorted[sorted.length - 1].time / 1000);
                    }
                }
            } catch (_) {}
        }

        _normalizeBarList(arr) {
            if (!Array.isArray(arr) || !arr.length) return [];
            const m = new Map();
            for (const b of arr) {
                if (!b) continue;
                const tRaw = Number(b.time ?? b[0]);
                if (!(tRaw > 0)) continue;
                const tMs = tRaw > 1e12 ? Math.floor(tRaw) : Math.floor(tRaw * 1000);
                const close = Number(b.close ?? b[4]);
                if (!Number.isFinite(close)) continue;
                m.set(tMs, {
                    time: tMs,
                    open: Number(b.open ?? b[1] ?? close),
                    high: Number(b.high ?? b[2] ?? close),
                    low: Number(b.low ?? b[3] ?? close),
                    close,
                    volume: Number(b.volume ?? b[5] ?? 1)
                });
            }
            return Array.from(m.values()).sort((a, b) => a.time - b.time);
        }

        _mergeBarsIntoPreloaded(newBars = [], res = null) {
            const targetRes = String(res || this.chartRes || '60');
            const incoming = this._normalizeBarList(newBars);
            if (!incoming.length) return [];
            const cur = (this._preloadedAllRes === targetRes && Array.isArray(this._preloadedAllChartBars))
                ? this._preloadedAllChartBars
                : (this._capturedBarsByRes?.get(targetRes) || []);
            const rawMerged = this._normalizeBarList(cur.concat(incoming));
            const merged = rawMerged.length > 20000 ? rawMerged.slice(-20000) : rawMerged;
            this._preloadedAllChartBars = merged;
            this._preloadedAllRes = targetRes;
            if (!this._capturedBarsByRes) this._capturedBarsByRes = new Map();
            const existingCap = this._capturedBarsByRes.get(targetRes) || [];
            if (merged.length >= existingCap.length) {
                this._capturedBarsByRes.set(targetRes, merged);
            }
            return merged;
        }

        _collectLocalAvailableBars(resOverride = null) {
            const { chart } = this._getChartAndIframe();
            const res = String(resOverride || this.chartRes || '60');
            const clean = cleanSymName(this.symbol || '');
            this._captureCurrentSeriesBars(chart);

            const parts = [];
            if (this._preloadedAllRes === res && Array.isArray(this._preloadedAllChartBars)) {
                parts.push(...this._preloadedAllChartBars);
            }
            if (this._capturedBarsByRes && Array.isArray(this._capturedBarsByRes.get(res))) {
                parts.push(...this._capturedBarsByRes.get(res));
            }
            const suffix = `_${res}`;
            if (this._capturedCacheEntries && clean) {
                for (const [k, arr] of this._capturedCacheEntries.entries()) {
                    if (k.toUpperCase().includes(clean) && k.endsWith(suffix) && Array.isArray(arr)) {
                        parts.push(...arr);
                    }
                }
            }
            if (window._barsCache && clean) {
                for (const [k, arr] of Object.entries(window._barsCache)) {
                    if (k.toUpperCase().includes(clean) && k.endsWith(suffix) && Array.isArray(arr)) {
                        parts.push(...arr);
                    }
                }
            }
            const bars = this._normalizeBarList(parts);
            const earliestSec = bars.length ? Math.floor(bars[0].time / 1000) : 0;
            const latestSec = bars.length ? Math.floor(bars[bars.length - 1].time / 1000) : 0;
            const earliestRenderedMs = Number(this._earliestRenderedMsByRes?.get(res) || 0);
            const earliestRenderedSec = earliestRenderedMs > 0 ? Math.floor(earliestRenderedMs / 1000) : 0;
            return { bars, earliestSec, latestSec, earliestRenderedSec, res };
        }

        _pickAnchorInAvailableBars(bars, preferEarliest = true, minAnchorSec = 0) {
            if (!Array.isArray(bars) || !bars.length) return 0;
            let scope = bars;
            if (preferEarliest && minAnchorSec > 0) {
                const firstRenderedIdx = bars.findIndex(b => Math.floor(Number(b.time) / 1000) >= minAnchorSec);
                if (firstRenderedIdx >= 0 && (bars.length - firstRenderedIdx) >= 15) {
                    scope = bars.slice(firstRenderedIdx);
                }
            }
            if (preferEarliest) {
                const idx = scope.length > 20
                    ? Math.min(20, Math.floor(scope.length * 0.15))
                    : Math.min(scope.length - 1, Math.max(0, Math.min(4, Math.floor(scope.length * 0.25))));
                return Math.floor(Number(scope[idx].time) / 1000);
            }
            const idx = Math.floor(scope.length / 2);
            return Math.floor(Number(scope[idx].time) / 1000);
        }

        async _probeHistoryWindow(fromSec, toSec, resOverride = null) {
            const sym = String(this.symbol || '');
            const clean = cleanSymName(sym);
            const res = String(resOverride || this.chartRes || '60');
            const fSec = Math.max(0, Math.floor(Number(fromSec || 0)));
            const tSec = Math.max(fSec + 1, Math.floor(Number(toSec || 0)));
            const symUp = sym.toUpperCase();
            const isIndian = (window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function')
                ? (window.TradingEngine.getMarketType(sym) === 'indian')
                : (clean.includes('NIFTY') || symUp.startsWith('NSE:') || symUp.startsWith('BSE:') || symUp.startsWith('MCX:') || symUp.startsWith('NFO:'));

            let bars = [];
            let hadError = false;
            let errorMsg = '';

            if (isIndian && (window.FyersAPI?.token || window.FyersAPI?.hasWebuiHistoryAuth?.()) && typeof window.FyersAPI.getDeepHistory === 'function') {
                try {
                    const fySym = this._canonicalFyersSym(sym);
                    const invInfo = window.FyersAPI.isSymbolHistoryInvalid?.(fySym);
                    if (invInfo?.invalid) {
                        return { bars: [], hadError: true, invalidSymbol: true, errorMsg: invInfo.msg };
                    }
                    const reqRes = (/^\d*(S|T)$/i.test(res) && fSec < (Math.floor(Date.now() / 1000) - 29 * 86400)) ? '1' : res;
                    let r = await Promise.race([
                        window.FyersAPI.getDeepHistory(fySym, reqRes, fSec, tSec),
                        new Promise(resolve => setTimeout(() => resolve({ data: [], hadError: true, errorMsg: 'History request timeout' }), 7000))
                    ]);
                    if (reqRes !== '1' && /^\d*(S|T)$/i.test(reqRes) && r?.hadError && /invalid input|seconds/i.test(String(r?.errorMsg || ''))) {
                        r = await Promise.race([window.FyersAPI.getDeepHistory(fySym, '1', fSec, tSec), new Promise(resolve => setTimeout(() => resolve({ data: [], hadError: true, errorMsg: 'History request timeout' }), 7000))]);
                    }
                    bars = this._normalizeBarList(Array.isArray(r) ? r : (r?.data || []));
                    hadError = Boolean(r?.hadError);
                    errorMsg = String(r?.errorMsg || '');
                } catch (e) {
                    hadError = true;
                    errorMsg = String(e?.message || e || 'Fyers history error');
                }
            } else if (window.Datafeed && typeof window.Datafeed.getBars === 'function') {
                const sub = Array.from(this.subscribers.values()).find(s => cleanSymName(s?.symbolInfo?.name) === clean);
                const symInfo = (sub && sub.symbolInfo) ? this._sanitizeSymInfo(sub.symbolInfo, clean) : this._buildReplaySymInfo(clean);
                try {
                    window._tvReplayBypassDepth = (window._tvReplayBypassDepth || 0) + 1;
                    const out = await Promise.race([
                        new Promise((resolve) => {
                            window.Datafeed.getBars(
                                symInfo,
                                res,
                                { from: fSec, to: tSec, countBack: 500, firstDataRequest: false, _tvReplayBypass: true },
                                (resBars) => resolve({ bars: resBars || [], hadError: false, errorMsg: '' }),
                                (err) => resolve({ bars: [], hadError: true, errorMsg: String(err || 'History fetch failed') })
                            );
                        }),
                        new Promise(resolve => setTimeout(() => resolve({ bars: [], hadError: true, errorMsg: 'History request timeout' }), 7000))
                    ]);
                    bars = this._normalizeBarList(out.bars);
                    hadError = Boolean(out.hadError);
                    errorMsg = String(out.errorMsg || '');
                } catch (e) {
                    hadError = true;
                    errorMsg = String(e?.message || e || 'History fetch error');
                } finally {
                    window._tvReplayBypassDepth = Math.max(0, (window._tvReplayBypassDepth || 1) - 1);
                }
            } else {
                hadError = true;
                errorMsg = 'Broker history feed unavailable';
            }

            if (bars.length > 0) {
                this._mergeBarsIntoPreloaded(bars, res);
            }
            return { bars, hadError, errorMsg };
        }

        async _fallbackToAvailableBars(errMsg = '', sourceLabel = 'Bar Replay', localSnap = null, requestedSec = 0) {
            const local = (localSnap && localSnap.bars) ? localSnap : this._collectLocalAvailableBars();
            const reason = String(errMsg || 'No history returned by API').trim();
            if (local.bars.length > 0) {
                if (!Array.isArray(this._preloadedAllChartBars) || local.bars.length > this._preloadedAllChartBars.length) {
                    this._preloadedAllChartBars = local.bars.slice();
                    this._preloadedAllRes = String(local.res || this.chartRes || '60');
                }
                const rangeStr = `${fmtIstClock(local.earliestSec * 1000)} – ${fmtIstClock(local.latestSec * 1000)}`;
                const reqStr = requestedSec > 0 ? ` for ${fmtIstClock(requestedSec * 1000)}` : '';
                window.FyersAPI?.showToast?.(
                    `${sourceLabel}: ${reason}${reqStr} — showing available data (${local.bars.length} bars · ${rangeStr})`,
                    'warning'
                );
                const fallbackSec = this._pickAnchorInAvailableBars(local.bars, true, Number(local.earliestRenderedSec || 0));
                if (fallbackSec > 0) {
                    return await this.jumpToTimestamp(fallbackSec, true, undefined, this._buildJumpOptions(fallbackSec, {
                        skipRecovery: true,
                        autoKeepFuture: true
                    }));
                }
            } else {
                window.FyersAPI?.showToast?.(
                    `${sourceLabel}: ${reason} — no cached chart bars available.`,
                    'warning'
                );
                if (!this.active) {
                    this.stopSelectBar();
                } else {
                    await this.exitReplay();
                }
            }
            return false;
        }

        // =========================================================
        // 1. TradingView Hover Blue Cut Line & Future Veil
        // =========================================================
        startSelectBar() {
            this.stopSelectBar();
            this.clearTradeReplayContext(true);
            const { chart, doc } = this._getChartAndIframe();
            if (!chart || !doc) return;
            this.startMode = 'bar';
            this.selectingBar = true;
            this._hoverSec = 0;
            this._closeMenus();
            this._renderBar();

            const chartPane = doc.querySelector('.chart-gui-wrapper') || doc.querySelector('.chart-markup-table') || doc.body;
            const prevCursor = chartPane ? chartPane.style.cursor : '';
            if (chartPane) chartPane.style.cursor = 'crosshair';

            // Create vertical blue line + dimmed right veil overlay inside chart pane
            const { isDark } = this.getTheme();
            const veil = doc.createElement('div');
            veil.id = 'tv-replay-hover-veil';
            veil.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:18;display:none;';
            veil.innerHTML = `
                <div id="tv-rp-veil-right" style="position:fixed;top:0;bottom:28px;right:0;background:${isDark ? 'rgba(19,23,34,0.66)' : 'rgba(255,255,255,0.68)'};pointer-events:none;"></div>
                <div id="tv-rp-veil-line" style="position:fixed;top:0;bottom:28px;width:2px;background:#2962ff;pointer-events:none;box-shadow:0 0 6px rgba(41,98,255,0.35);">
                    <div style="position:absolute;top:52%;left:50%;transform:translate(-50%,-50%);width:24px;height:24px;border-radius:50%;background:#2962ff;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.3);">${SVG.scissors}</div>
                </div>
                <div id="tv-rp-veil-date" style="position:fixed;bottom:4px;transform:translateX(-50%);padding:3px 9px;border-radius:4px;background:#2962ff;color:#fff;font-size:11px;font-weight:700;white-space:nowrap;font-family:-apple-system,BlinkMacSystemFont,Roboto,sans-serif;box-shadow:0 2px 6px rgba(0,0,0,0.28);"></div>
            `;
            doc.body.appendChild(veil);
            this._veilEl = veil;

            const vLine = veil.querySelector('#tv-rp-veil-line');
            const vRight = veil.querySelector('#tv-rp-veil-right');
            const vDate = veil.querySelector('#tv-rp-veil-date');

            const getPlotPane = () => doc.querySelector('.chart-gui-wrapper') || doc.querySelector('.chart-markup-table') || chartPane;

            const updateVeilPosition = (clientX, timeSec = null) => {
                const paneEl = getPlotPane();
                if (!veil || !paneEl) return;
                const r = paneEl.getBoundingClientRect();
                if (clientX < r.left || clientX > r.right) { veil.style.display = 'none'; return; }
                const docWinH = (doc.defaultView && doc.defaultView.innerHeight) || window.innerHeight || 600;
                const clampedX = Math.max(r.left, Math.min(r.right, clientX));
                veil.style.display = 'block';
                vLine.style.left = `${Math.round(clampedX)}px`;
                vLine.style.top = `${Math.round(r.top)}px`;
                vLine.style.bottom = `${Math.max(24, docWinH - r.bottom)}px`;
                vRight.style.left = `${Math.round(clampedX)}px`;
                vRight.style.top = `${Math.round(r.top)}px`;
                vRight.style.bottom = `${Math.max(24, docWinH - r.bottom)}px`;
                vRight.style.width = `${Math.max(0, Math.round(r.right - clampedX))}px`;
                vDate.style.left = `${Math.round(Math.max(r.left + 64, Math.min(r.right - 64, clampedX)))}px`;
                vDate.style.top = `${Math.round(Math.min(docWinH - 24, r.bottom + 2))}px`;
                const tMs = (timeSec && timeSec > 0) ? timeSec * 1000 : (this._hoverSec > 0 ? this._hoverSec * 1000 : 0);
                vDate.textContent = tMs > 0 ? fmtAxisDate(tMs) : 'Tap bar to start replay';
            };

            try {
                this.symbol = this._resolveTrackedSymbol(chart.symbol() || this.symbol);
                this.chartRes = String(chart.resolution() || this.chartRes);
                if (typeof chart.crossHairMoved === 'function') {
                    const sub = chart.crossHairMoved();
                    const handler = (param) => {
                        if (!this.selectingBar) return;
                        if (param && param.time) {
                            this._hoverSec = Number(param.time);
                            if (this._hoverClientX > 0) updateVeilPosition(this._hoverClientX, this._hoverSec);
                        }
                    };
                    if (sub && typeof sub.subscribe === 'function') {
                        sub.subscribe(null, handler);
                        this._crosshairUnsub = () => { try { sub.unsubscribe(null, handler); } catch (_) {} };
                    }
                }
            } catch (_) {}

            const resolveTimeAtX = (x) => {
                const paneEl = getPlotPane();
                const rect = paneEl ? paneEl.getBoundingClientRect() : null;
                const localX = rect ? Math.max(0, Math.min(rect.width, x - rect.left)) : 0;
                if (this._hoverSec > 0 && Math.abs(x - (this._hoverClientX || 0)) <= 4) {
                    return this._hoverSec;
                }
                try {
                    const ts = chart.getTimeScale && chart.getTimeScale();
                    if (ts && typeof ts.coordinateToTime === 'function') {
                        const t = ts.coordinateToTime(localX);
                        if (t && Number(t) > 0) return Number(t);
                    }
                } catch (_) {}
                try {
                    const cw = chart._chartWidget;
                    const mdl = cw && cw.model && cw.model().model ? cw.model().model() : null;
                    const tsMdl = mdl && typeof mdl.timeScale === 'function' ? mdl.timeScale() : null;
                    if (tsMdl && typeof tsMdl.coordinateToIndex === 'function') {
                        const barIdx = tsMdl.coordinateToIndex(localX);
                        if (typeof tsMdl.indexToUserTime === 'function') {
                            const ut = tsMdl.indexToUserTime(barIdx);
                            const tVal = (ut && typeof ut.getTime === 'function') ? Math.floor(ut.getTime() / 1000) : Number(ut || 0);
                            if (tVal > 0) return tVal;
                        }
                    }
                } catch (_) {}
                // Fallback estimate from visible range -> snap to nearest live bar timestamp
                try {
                    const vr = chart.getVisibleRange && chart.getVisibleRange();
                    if (vr && vr.from && vr.to && rect && rect.width > 0) {
                        const frac = Math.max(0, Math.min(1, localX / rect.width));
                        const rawT = Math.floor(vr.from + frac * (vr.to - vr.from));
                        const ui = window.TradeUIInstance;
                        const coll = ui && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart) : null;
                        const bl = coll && coll.barsList;
                        if (bl && Array.isArray(bl._items) && bl._end > bl._start) {
                            let bestSec = 0;
                            let bestDiff = Infinity;
                            for (let idx = bl._start; idx < bl._end; idx++) {
                                const tvRaw = Number(bl._items[idx]?.value?.[0] || 0);
                                const sec = tvRaw > 1e12 ? Math.floor(tvRaw / 1000) : Math.floor(tvRaw);
                                if (sec > 0) {
                                    const d = Math.abs(sec - rawT);
                                    if (d < bestDiff) { bestDiff = d; bestSec = sec; }
                                }
                            }
                            if (bestSec > 0) return bestSec;
                        }
                        return rawT;
                    }
                } catch (_) {}
                return this._hoverSec > 0 ? this._hoverSec : 0;
            };

            const isBlockedTarget = (t) => Boolean(
                t && t.closest && t.closest('#tv-native-onchart-trade-widget, #tv-mob-quick-draft-bar, #tv-mob-pin-left, #tv-mob-pin-right, .layout__area--left, .chart-controls-bar, .price-axis-container, .price-axis, button, [role="button"], .tv-dialog, #overlap-manager-root [class*="dialog"]')
            );

            let activeTouchTap = null;
            let lastCommitTs = 0;

            const commitSelectionAt = async (clientX, ev) => {
                if (!this.selectingBar) return;
                const nowTs = Date.now();
                if (nowTs - lastCommitTs < 250) return;
                const paneEl = getPlotPane();
                if (paneEl) {
                    const pr = paneEl.getBoundingClientRect();
                    if (clientX < pr.left - 8 || clientX > pr.right + 8) return;
                }
                const cutT = resolveTimeAtX(clientX);
                if (!(cutT > 0)) return;
                lastCommitTs = nowTs;
                if (ev) {
                    try { if (ev.cancelable) ev.preventDefault(); } catch (_) {}
                    try { ev.stopPropagation(); } catch (_) {}
                    if (typeof ev.stopImmediatePropagation === 'function') {
                        try { ev.stopImmediatePropagation(); } catch (_) {}
                    }
                }
                this.stopSelectBar();
                await this.jumpToTimestamp(cutT, !this.keepViewport, undefined, { preserveViewport: this.keepViewport });
            };

            const onPointerDown = (ev) => {
                if (!this.selectingBar || !ev || ev.isPrimary === false) return;
                if (isBlockedTarget(ev.target)) return;
                activeTouchTap = {
                    id: ev.pointerId,
                    x: ev.clientX,
                    y: ev.clientY,
                    ts: Date.now(),
                    moved: false,
                    pointerType: ev.pointerType || 'mouse'
                };
                if (ev.pointerType === 'touch') {
                    this._hoverClientX = ev.clientX;
                    const t = resolveTimeAtX(ev.clientX);
                    if (t > 0) this._hoverSec = t;
                    updateVeilPosition(ev.clientX, t);
                }
            };

            const onPointerMove = (ev) => {
                if (!this.selectingBar || !ev) return;
                if (activeTouchTap && ev.pointerId === activeTouchTap.id) {
                    if (Math.hypot(ev.clientX - activeTouchTap.x, ev.clientY - activeTouchTap.y) > 14) {
                        activeTouchTap.moved = true;
                    }
                }
                this._hoverClientX = ev.clientX;
                const t = resolveTimeAtX(ev.clientX);
                updateVeilPosition(ev.clientX, t);
            };

            const onPointerUp = async (ev) => {
                if (!this.selectingBar || !ev) return;
                const tap = (activeTouchTap && ev.pointerId === activeTouchTap.id) ? activeTouchTap : null;
                if (tap) activeTouchTap = null;
                if (isBlockedTarget(ev.target)) return;
                // On touch/pen (where TV canvas often suppresses synthetic click), commit directly on clean short tap!
                if (ev.pointerType !== 'mouse') {
                    const isShortTap = tap
                        ? (!tap.moved && (Date.now() - tap.ts) < 900)
                        : true;
                    if (!isShortTap) return;
                    await commitSelectionAt(ev.clientX, ev);
                }
            };

            const onTouchEndFallback = async (ev) => {
                if (!this.selectingBar || !ev) return;
                if (Date.now() - lastCommitTs < 250) return;
                if (ev.touches && ev.touches.length > 0) return;
                const ct = ev.changedTouches && ev.changedTouches[0];
                if (!ct) return;
                if (isBlockedTarget(ev.target)) return;
                if (activeTouchTap && activeTouchTap.moved) {
                    activeTouchTap = null;
                    return;
                }
                activeTouchTap = null;
                await commitSelectionAt(ct.clientX, ev);
            };

            const onPointerCancel = () => {
                activeTouchTap = null;
            };

            const onClickCapture = async (ev) => {
                if (!this.selectingBar || !ev) return;
                if (isBlockedTarget(ev.target)) return;
                await commitSelectionAt(ev.clientX, ev);
            };
            const onKey = (ev) => {
                if (ev.key === 'Escape') this.stopSelectBar();
            };

            doc.addEventListener('pointerdown', onPointerDown, true);
            doc.addEventListener('pointermove', onPointerMove, true);
            doc.addEventListener('pointerup', onPointerUp, true);
            doc.addEventListener('pointercancel', onPointerCancel, true);
            doc.addEventListener('touchend', onTouchEndFallback, true);
            doc.addEventListener('click', onClickCapture, true);
            doc.addEventListener('keydown', onKey, true);
            window.addEventListener('keydown', onKey, true);
            this._selectCleanup = () => {
                if (chartPane) chartPane.style.cursor = prevCursor || '';
                doc.removeEventListener('pointerdown', onPointerDown, true);
                doc.removeEventListener('pointermove', onPointerMove, true);
                doc.removeEventListener('pointerup', onPointerUp, true);
                doc.removeEventListener('pointercancel', onPointerCancel, true);
                doc.removeEventListener('touchend', onTouchEndFallback, true);
                doc.removeEventListener('click', onClickCapture, true);
                doc.removeEventListener('keydown', onKey, true);
                window.removeEventListener('keydown', onKey, true);
            };
        }

        stopSelectBar() {
            this.selectingBar = false;
            if (this._crosshairUnsub) { try { this._crosshairUnsub(); } catch (_) {} this._crosshairUnsub = null; }
            if (this._selectCleanup) { try { this._selectCleanup(); } catch (_) {} this._selectCleanup = null; }
            if (this._veilEl) { try { this._veilEl.remove(); } catch (_) {} this._veilEl = null; }
            this._renderBar();
        }

        // =========================================================
        // 2. Cut History & Reset Chart Cleanly
        // =========================================================
        _clearCutViewportTimers() {
            if (Array.isArray(this._cutViewportTimers)) {
                for (const id of this._cutViewportTimers) clearTimeout(id);
                this._cutViewportTimers = [];
            }
            if (this._userGestureCleanup) {
                try { this._userGestureCleanup(); } catch (_) {}
                this._userGestureCleanup = null;
            }
        }

        _onCutDeliveredInternal(symbolInfo, resolution, bars) {
            if (!Array.isArray(bars) || !bars.length) return;
            this._pendingChartReset = null;
            const last = bars[bars.length - 1];
            const clean = cleanSymName(symbolInfo?.name || this.symbol);
            const key = `${clean}_${resolution}`;
            const stepMs = resolutionToSec(resolution) * 1000;
            if (this._pendingPreservedViewport && String(resolution || '') === String(this.chartRes || '')) {
                const vr = this._pendingPreservedViewport;
                const cutGen = this._cutViewportGen;
                for (const d of [25, 160, 420]) {
                    const tid = setTimeout(() => {
                        if (!this.active || cutGen !== this._cutViewportGen || this._userMovedViewport) return;
                        this._applyPreservedViewportRange(vr);
                    }, d);
                    this._cutViewportTimers.push(tid);
                }
            } else if (this._pendingScrollSec > 0 && String(resolution || '') === String(this.chartRes || '')) {
                const targetCut = this._pendingScrollSec;
                this._pendingScrollSec = 0;
                const lastSec = Number(last.time) > 1e12 ? Math.floor(Number(last.time) / 1000) : Math.floor(Number(last.time));
                const anchorSec = Math.min(targetCut, lastSec > 0 ? lastSec : targetCut);
                setTimeout(() => this._ensureReplayCutViewport(anchorSec, this._cutViewportGen, true), 45);
            }
            setTimeout(() => { if (this.active && !this._userMovedViewport) this._ensureReplayPriceScaleVisible(); }, 60);
            let anchorTimeMs = Number(last.time);
            try {
                const ui = window.TradeUIInstance;
                const { chart } = this._getChartAndIframe();
                const coll = ui && chart && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart) : null;
                const bl = coll && coll.barsList;
                if (bl && Array.isArray(bl._items) && bl._end > bl._start) {
                    const v = bl._items[bl._end - 1]?.value;
                    if (Array.isArray(v) && Number(v[0]) > 0) {
                        const tRaw = Number(v[0]);
                        anchorTimeMs = tRaw > 1e12 ? tRaw : tRaw * 1000;
                    }
                }
            } catch (_) {}
            const prevDelivered = this._lastDeliveredBarByRes.get(key);
            const deliveredTimeMs = Number(last.time || 0);
            // Never let older historical pan-left backfill chunks overwrite the active replay cut bar & live quotes!
            if (prevDelivered && Number(prevDelivered.time || 0) > deliveredTimeMs) {
                return;
            }
            let modeOff = 0;
            if (stepMs > 0 && stepMs < 86400000) {
                modeOff = this._computeSafeAnchorOffsetMs(bars, resolution, stepMs, anchorTimeMs);
                this._anchorOffsetByRes.set(key, modeOff);
            }
            const bucketedLastTime = (stepMs > 0 && stepMs < 86400000) ? bucketStartMs(deliveredTimeMs, resolution, modeOff) : deliveredTimeMs;
            let aggOpen = Number(last.open), aggHigh = Number(last.high), aggLow = Number(last.low), aggClose = Number(last.close), aggVol = Number(last.volume || 1);
            if (stepMs > 0 && stepMs < 86400000 && bucketedLastTime !== deliveredTimeMs) {
                let firstSet = false;
                for (let bi = Math.max(0, bars.length - 240); bi < bars.length; bi++) {
                    const b = bars[bi]; if (!b) continue;
                    const bt = Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000;
                    if (bucketStartMs(bt, resolution, modeOff) !== bucketedLastTime) continue;
                    if (!firstSet) { aggOpen = Number(b.open); aggHigh = Number(b.high); aggLow = Number(b.low); aggClose = Number(b.close); aggVol = Number(b.volume || 0); firstSet = true; }
                    else { aggHigh = Math.max(aggHigh, Number(b.high)); aggLow = Math.min(aggLow, Number(b.low)); aggClose = Number(b.close); aggVol += Number(b.volume || 0); }
                }
            }
            this._lastDeliveredBarByRes.set(key, {
                time: bucketedLastTime, open: aggOpen, high: aggHigh, low: aggLow, close: aggClose, volume: aggVol || 1, _lastSrcMs: deliveredTimeMs
            });
            if (this.active && String(resolution || '') === String(this.chartRes || '')) {
                try {
                    const lastPx = Number(last.close || 0);
                    if (lastPx > 0) {
                        this._syncReplayQuoteNow(lastPx, deliveredTimeMs || (Number(this.cutoffSec || 0) * 1000));
                    }
                } catch (_) {}
                if (this._tradeReplayCtx) {
                    const syncVis = () => {
                        if (!this.active || !this._tradeReplayCtx) return;
                        this._syncTradeReplayVisuals();
                        if (!this._tradeReplayStudyId && !(this._getLiveSeriesBarState().size > 0)) {
                            setTimeout(() => { if (this.active) this._syncTradeReplayVisuals(); }, 180);
                        }
                    };
                    setTimeout(syncVis, 55);
                }
            }
        }

        _ensureReplayPriceScaleVisible(chart = null) {
            try {
                const cObj = chart || this._getChartAndIframe().chart;
                if (!cObj) return false;
                let psApi = null;
                try {
                    const panes = typeof cObj.getPanes === 'function' ? cObj.getPanes() : [];
                    const rightScales = panes && panes[0] && typeof panes[0].getRightPriceScales === 'function' ? panes[0].getRightPriceScales() : [];
                    psApi = rightScales && rightScales[0] ? rightScales[0] : null;
                } catch (_) {}
                let internalPs = null;
                try {
                    internalPs = cObj._chartWidget?.model?.()?.model?.()?.mainSeries?.()?.priceScale?.() || null;
                } catch (_) {}

                const ui = window.TradeUIInstance;
                if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.cancel === 'function' && ui && !ui._hoveredOrderTicket && !ui._pendingTargetConfirm) {
                    window.TVHoverPriceScale.cancel(ui);
                }

                let minLow = Infinity;
                let maxHigh = -Infinity;
                try {
                    const coll = ui && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(cObj) : null;
                    const bl = coll && coll.barsList;
                    let vr = null;
                    try { vr = typeof cObj.getVisibleRange === 'function' ? cObj.getVisibleRange() : null; } catch (_) {}
                    const vFrom = vr && Number.isFinite(Number(vr.from)) ? Number(vr.from) : 0;
                    const vTo = vr && Number.isFinite(Number(vr.to)) ? Number(vr.to) : Infinity;
                    if (bl && Array.isArray(bl._items) && bl._end > bl._start) {
                        const start = Math.max(bl._start, bl._end - 160);
                        for (let i = start; i < bl._end; i++) {
                            const v = bl._items[i]?.value;
                            if (!v) continue;
                            const rawT = Number(v[0] || 0);
                            const tSec = rawT > 1e12 ? Math.floor(rawT / 1000) : Math.floor(rawT);
                            if (vFrom > 0 && tSec > 0 && (tSec < vFrom || tSec > vTo)) continue;
                            const hi = Number(v[2]);
                            const lo = Number(v[3]);
                            if (Number.isFinite(lo) && lo > 0 && lo < minLow) minLow = lo;
                            if (Number.isFinite(hi) && hi > 0 && hi > maxHigh) maxHigh = hi;
                        }
                    }
                } catch (_) {}
                if (!(minLow < Infinity && maxHigh > -Infinity) && Array.isArray(this._preloadedPastChartBars) && this._preloadedPastChartBars.length) {
                    const tail = this._preloadedPastChartBars.slice(-80);
                    for (const b of tail) {
                        const lo = Number(b?.low ?? b?.close);
                        const hi = Number(b?.high ?? b?.close);
                        if (Number.isFinite(lo) && lo > 0 && lo < minLow) minLow = lo;
                        if (Number.isFinite(hi) && hi > 0 && hi > maxHigh) maxHigh = hi;
                    }
                }

                let curPr = null;
                try {
                    curPr = psApi && typeof psApi.getVisiblePriceRange === 'function' ? psApi.getVisiblePriceRange() : null;
                } catch (_) {}
                const isAuto = psApi && typeof psApi.isAutoScale === 'function' ? Boolean(psApi.isAutoScale()) : true;
                const hasBand = Number.isFinite(minLow) && Number.isFinite(maxHigh) && maxHigh >= minLow;
                const offScreen = Boolean(
                    hasBand && curPr && Number.isFinite(curPr.from) && Number.isFinite(curPr.to) &&
                    (Math.max(curPr.from, curPr.to) < minLow || Math.min(curPr.from, curPr.to) > maxHigh)
                );

                if (hasBand && (!isAuto || offScreen)) {
                    const span = Math.max(maxHigh - minLow, maxHigh * 0.002, 1);
                    const padLo = minLow - span * 0.14;
                    const padHi = maxHigh + span * 0.14;
                    try {
                        if (psApi && typeof psApi.setPriceRange === 'function') psApi.setPriceRange({ from: padLo, to: padHi });
                    } catch (_) {}
                    try {
                        if (psApi && typeof psApi.setAutoScale === 'function') psApi.setAutoScale(true);
                    } catch (_) {}
                    try {
                        if (internalPs && typeof internalPs.setMode === 'function') internalPs.setMode({ autoScale: true });
                    } catch (_) {}
                    if (typeof requestAnimationFrame === 'function') {
                        requestAnimationFrame(() => {
                            try {
                                if (psApi && typeof psApi.setAutoScale === 'function') psApi.setAutoScale(true);
                            } catch (_) {}
                        });
                    }
                    return true;
                }
                if (!isAuto && psApi && typeof psApi.setAutoScale === 'function') {
                    psApi.setAutoScale(true);
                    return true;
                }
            } catch (_) {}
            return false;
        }

        _ensureReplayCutViewport(targetCut, gen, forceSet = false) {
            if (!this.active || gen !== this._cutViewportGen || this._userMovedViewport) return false;
            const { chart } = this._getChartAndIframe();
            if (!chart || typeof chart.setVisibleRange !== 'function') return false;
            const st = this._getLiveSeriesBarState();
            if (!(st.size > 0)) return false;

            const barSec = Math.max(1, resolutionToSec(this.chartRes));
            const cut = Number(targetCut || this.cutoffSec || 0);
            const anchorSec = st.lastSec > 0 ? (cut > 0 ? Math.min(cut, st.lastSec) : st.lastSec) : cut;
            if (!(anchorSec > 0)) return false;

            // Check whether current visible range already cleanly frames anchorSec on the right side
            try {
                if (this._didInitialCutScroll && !forceSet && typeof chart.getVisibleRange === 'function') {
                    const vr = chart.getVisibleRange();
                    if (vr && Number.isFinite(Number(vr.from)) && Number.isFinite(Number(vr.to))) {
                        const vFrom = Number(vr.from);
                        const vTo = Number(vr.to);
                        if (anchorSec >= vFrom + barSec * 4 && anchorSec <= vTo + barSec * 2 && vTo <= anchorSec + barSec * 45) {
                            this._ensureReplayPriceScaleVisible(chart);
                            return true;
                        }
                    }
                }
            } catch (_) {}

            let fromSec = 0;
            try {
                const ui = window.TradeUIInstance;
                const coll = ui && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart) : null;
                const bl = coll && coll.barsList;
                if (bl && Array.isArray(bl._items) && (bl._end - bl._start) >= 12) {
                    const lookIdx = Math.max(bl._start, bl._end - 75);
                    const rawT = Number(bl._items[lookIdx]?.value?.[0] || 0);
                    const tSec = rawT > 1e12 ? Math.floor(rawT / 1000) : Math.floor(rawT);
                    if (tSec > 0 && tSec < anchorSec) {
                        fromSec = Math.min(tSec, anchorSec - barSec * 12);
                    }
                }
            } catch (_) {}
            if (!(fromSec > 0)) {
                fromSec = Math.max(0, anchorSec - barSec * 80);
            }
            const toSec = anchorSec + barSec * 12;
            try {
                this._markProgrammaticChartScroll(450);
                Promise.resolve(chart.setVisibleRange({ from: fromSec, to: toSec })).then(() => {
                    if (this.active && !this._userMovedViewport) {
                        this._applyPriceScaleForViewport(chart, { from: fromSec, to: toSec, psAuto: true });
                    }
                }).catch(() => {});
                this._applyPriceScaleForViewport(chart, { from: fromSec, to: toSec, psAuto: true });
                this._didInitialCutScroll = true;
            } catch (_) {}
            this._ensureReplayPriceScaleVisible(chart);
            return false;
        }

        _applyPriceScaleForViewport(chart, vr) {
            const psApi = this._getMainPriceScaleApi(chart);
            if (!psApi) return;
            try {
                if (vr && vr.psAuto === false && Number.isFinite(Number(vr.psFrom)) && Number.isFinite(Number(vr.psTo)) && Number(vr.psTo) > Number(vr.psFrom)) {
                    if (typeof psApi.setAutoScale === 'function') psApi.setAutoScale(false);
                    psApi.setVisiblePriceRange({ from: Number(vr.psFrom), to: Number(vr.psTo) });
                    return;
                }
                if (typeof psApi.setAutoScale === 'function') psApi.setAutoScale(true);
                const ui = window.TradeUIInstance;
                const bl = ui && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart)?.barsList : null;
                if (!bl || !Array.isArray(bl._items) || bl._end <= bl._start) return;
                let lo = Infinity;
                let hi = -Infinity;
                const vFrom = Number(vr?.from || 0);
                const vTo = Number(vr?.to || 0);
                for (let idx = bl._start; idx < bl._end; idx++) {
                    const v = bl._items[idx]?.value;
                    if (!Array.isArray(v) || v.length < 5) continue;
                    const tRaw = Number(v[0]);
                    const tSec = tRaw > 1e12 ? Math.floor(tRaw / 1000) : Math.floor(tRaw);
                    if (vTo > vFrom && (tSec < vFrom || tSec > vTo)) continue;
                    const bLow = Number(v[3]);
                    const bHigh = Number(v[2]);
                    if (Number.isFinite(bLow) && bLow < lo) lo = bLow;
                    if (Number.isFinite(bHigh) && bHigh > hi) hi = bHigh;
                }
                if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
                const curPs = psApi.getVisiblePriceRange();
                if (curPs && (Number(curPs.to) < lo || Number(curPs.from) > hi)) {
                    const pad = Math.max(0.05, (hi - lo) * 0.12);
                    psApi.setVisiblePriceRange({ from: lo - pad, to: hi + pad });
                    if (typeof psApi.setAutoScale === 'function') psApi.setAutoScale(true);
                }
            } catch (_) {}
        }

        _isViewportAligned(chart, vr) {
            if (!chart || !vr || typeof chart.getVisibleRange !== 'function') return false;
            try {
                const cur = chart.getVisibleRange();
                if (!cur || !Number.isFinite(Number(cur.from)) || !Number.isFinite(Number(cur.to))) return false;
                const span = Math.max(1, Number(vr.to) - Number(vr.from));
                const tol = Math.max(60, span * 0.08);
                if (Math.abs(Number(cur.from) - Number(vr.from)) > tol || Math.abs(Number(cur.to) - Number(vr.to)) > tol) return false;
                const psApi = this._getMainPriceScaleApi(chart);
                if (psApi && vr.psAuto === false && Number.isFinite(Number(vr.psFrom)) && Number.isFinite(Number(vr.psTo)) && Number(vr.psTo) > Number(vr.psFrom)) {
                    const pCur = psApi.getVisiblePriceRange();
                    const pSpan = Math.max(0.0001, Number(vr.psTo) - Number(vr.psFrom));
                    if (!pCur || Math.abs(Number(pCur.from) - Number(vr.psFrom)) > pSpan * 0.15 || Math.abs(Number(pCur.to) - Number(vr.psTo)) > pSpan * 0.15) {
                        return false;
                    }
                }
                return true;
            } catch (_) {
                return false;
            }
        }

        _applyPreservedViewportRange(vr) {
            if (!vr || !this.active) return false;
            const { chart } = this._getChartAndIframe();
            if (!chart || typeof chart.setVisibleRange !== 'function') return false;
            const st = this._getLiveSeriesBarState();
            if (!(st.size > 0)) return false;
            try {
                this._markProgrammaticChartScroll(450);
                Promise.resolve(chart.setVisibleRange({ from: Number(vr.from), to: Number(vr.to) })).then(() => {
                    if (this.active && !this._userMovedViewport) {
                        this._applyPriceScaleForViewport(chart, vr);
                    }
                }).catch(() => {});
                this._applyPriceScaleForViewport(chart, vr);
                this._didInitialCutScroll = true;
                return true;
            } catch (_) {
                return false;
            }
        }

        _schedulePreservedViewportRestore(vr) {
            this._clearCutViewportTimers();
            this._cutViewportGen = (this._cutViewportGen || 0) + 1;
            const gen = this._cutViewportGen;
            this._userMovedViewport = false;
            this._pendingPreservedViewport = vr ? { ...vr, from: Number(vr.from), to: Number(vr.to) } : null;
            if (!this._pendingPreservedViewport) return;

            const { doc } = this._getChartAndIframe();
            if (doc) {
                const cancelRestore = () => {
                    this._userMovedViewport = true;
                    this._pendingPreservedViewport = null;
                    this._persistTabReplaySession();
                };
                doc.addEventListener('wheel', cancelRestore, { passive: true, once: true, capture: true });
                doc.addEventListener('pointerdown', cancelRestore, { passive: true, once: true, capture: true });
                this._userGestureCleanup = () => {
                    doc.removeEventListener('wheel', cancelRestore, true);
                    doc.removeEventListener('pointerdown', cancelRestore, true);
                };
            }

            const startedAt = Date.now();
            let settledCount = 0;
            const tickRestore = () => {
                if (!this.active || gen !== this._cutViewportGen || this._userMovedViewport || !this._pendingPreservedViewport) return;
                const { chart } = this._getChartAndIframe();
                const applied = this._applyPreservedViewportRange(this._pendingPreservedViewport);
                if (applied && this._isViewportAligned(chart, this._pendingPreservedViewport)) {
                    settledCount++;
                } else {
                    settledCount = 0;
                }
                if (this._tradeReplayCtx) this._syncTradeReplayVisuals();
                const elapsed = Date.now() - startedAt;
                if (settledCount >= 2 && elapsed >= 600) {
                    this._pendingPreservedViewport = null;
                    this._persistTabReplaySession();
                    return;
                }
                if (elapsed < 6000) {
                    const tid = setTimeout(tickRestore, elapsed < 1000 ? 120 : 220);
                    this._cutViewportTimers.push(tid);
                } else {
                    this._pendingPreservedViewport = null;
                    this._persistTabReplaySession();
                }
            };
            const firstTid = setTimeout(tickRestore, 60);
            this._cutViewportTimers.push(firstTid);
        }

        _scheduleCutViewportAlign(targetCut) {
            this._clearCutViewportTimers();
            this._pendingPreservedViewport = null;
            this._cutViewportGen = (this._cutViewportGen || 0) + 1;
            const gen = this._cutViewportGen;
            this._userMovedViewport = false;
            this._didInitialCutScroll = false;

            const { doc } = this._getChartAndIframe();
            if (doc) {
                const cancelAutoAlign = () => { this._userMovedViewport = true; };
                doc.addEventListener('wheel', cancelAutoAlign, { passive: true, once: true, capture: true });
                doc.addEventListener('pointerdown', cancelAutoAlign, { passive: true, once: true, capture: true });
                this._userGestureCleanup = () => {
                    doc.removeEventListener('wheel', cancelAutoAlign, true);
                    doc.removeEventListener('pointerdown', cancelAutoAlign, true);
                };
            }

            const delays = [90, 260, 560, 980, 1600];
            for (let i = 0; i < delays.length; i++) {
                const tid = setTimeout(() => {
                    if (!this.active || gen !== this._cutViewportGen) return;
                    this._ensureReplayCutViewport(targetCut, gen, i === 0);
                    if (this._tradeReplayCtx) this._syncTradeReplayVisuals();
                }, delays[i]);
                this._cutViewportTimers.push(tid);
            }
        }

        async jumpToTimestamp(targetSec, scrollRange = true, tradeCtx = undefined, opts = {}) {
            const cutSec = Math.floor(Number(targetSec || 0));
            if (!(cutSec > 0)) return false;

            const { chart: preChart } = this._getChartAndIframe();
            let symNow = String(this.symbol || '');
            if (preChart && typeof preChart.symbol === 'function') {
                try { symNow = String(preChart.symbol() || symNow); } catch (_) {}
            }
            const isRewind = !opts?.skipRewindGuard && (!this.active || cutSec < this.cutoffSec);
            if (isRewind && !tradeCtx && !this._restoringTabSession && window.PaperTrading && typeof window.PaperTrading.getReplayConflictStats === 'function' && window.PaperTrading.isTabPaperMode()) {
                const conf = await window.PaperTrading.getReplayConflictStats(cutSec, null, symNow);
                if (conf && conf.hasConflict) {
                    if (opts?.autoKeepFuture) {
                        await window.PaperTrading.rewindReplayAfter(cutSec, 'time_travel', null, symNow);
                    } else {
                        this._stopStepHold();
                        const action = await this._promptRewindChoice(cutSec, conf);
                        if (!action) return false;
                        await window.PaperTrading.rewindReplayAfter(cutSec, action, null, symNow);
                    }
                }
            }

            this.pause();
            this._closeMenus();
            if (tradeCtx !== undefined) {
                this._resetTradeReplayShapes(false);
                if (tradeCtx) {
                    this._tradeReplayCtx = {
                        ...tradeCtx,
                        startCutSec: cutSec,
                        completed: Boolean(tradeCtx.endSec > 0 && cutSec >= tradeCtx.endSec)
                    };
                }
            } else if (this._tradeReplayCtx) {
                if (this._tradeReplayCtx.endSec > 0 && cutSec < this._tradeReplayCtx.endSec) {
                    this._tradeReplayCtx.completed = false;
                }
            }

            const { chart } = this._getChartAndIframe();
            if (chart) {
                try {
                    this.symbol = this._resolveTrackedSymbol(chart.symbol() || this.symbol);
                    this.chartRes = String(chart.resolution() || this.chartRes);
                } catch (_) {}
            }

            const wantPreserveVp = Boolean(opts && opts.preserveViewport && !tradeCtx);
            let preservedVr = null;
            if (wantPreserveVp) {
                const candVr = (opts && opts.preservedViewportRange) ? opts.preservedViewportRange : this._captureViewportSnapshot(chart);
                if (candVr && Number.isFinite(Number(candVr.from)) && Number.isFinite(Number(candVr.to)) && Number(candVr.to) > Number(candVr.from) && Number(candVr.from) <= cutSec) {
                    preservedVr = { ...candVr, from: Number(candVr.from), to: Number(candVr.to) };
                }
            }

            // Always capture/merge visible series bars BEFORE purging caches so re-selecting an earlier/first bar keeps its exact close!
            this._captureCurrentSeriesBars(chart, { mergeExisting: this.active });
            const cutMs = cutSec * 1000;
            this._preloadedPastChartBars = (this._preloadedAllChartBars || []).filter(b => b.time <= cutMs);
            this._preloadedFutureChartBars = (this._preloadedAllChartBars || []).filter(b => b.time > cutMs);

            this.active = true;
            this.panelOpen = true;
            this.cutoffSec = cutSec;
            this._queue = [];
            this._rawForwardBars = [];
            this._rawForwardCursorIdx = 0;
            this._rawForwardSubIdx = 0;
            this._rawForwardLastSec = 0;
            this._queueFetchedToSec = cutSec;
            this._prefetchPromise = null;
            this._prefetchGen = (this._prefetchGen || 0) + 1;
            this._lastFetchHadError = false;
            this._lastFetchErrMsg = '';
            this._pausedOnDataGap = null;
            this._lastDeliveredBarByRes.clear();
            this._anchorOffsetByRes.clear();

            if (!opts?.skipRecovery) {
                this._lastCutRecoveryState = { attempted: false, prevCut: this.active ? Number(this.cutoffSec || 0) : 0, sourceMode: String(this.startMode || 'bar') };
            }
            this._purgeSymbolDataCache(this.symbol);
            const ui = window.TradeUIInstance || window.TradeUI;
            if (ui) {
                ui._hasBrokerBidAsk = false;
                ui.lastLiveCandlePrice = 0;
                ui.currentBid = 0;
                ui.currentAsk = 0;
            }
            if (window.PaperTrading && window.PaperTrading._lastQuotesBySym) {
                const cSym = cleanSymName(this.symbol);
                if (cSym) delete window.PaperTrading._lastQuotesBySym[cSym];
            }
            const lastPastBar = this._preloadedPastChartBars.length ? this._preloadedPastChartBars[this._preloadedPastChartBars.length - 1] : null;
            if (lastPastBar && Number(lastPastBar.close) > 0) {
                const seedKey = `${cleanSymName(this.symbol)}_${String(this.chartRes || '60')}`;
                this._lastDeliveredBarByRes.set(seedKey, {
                    time: Number(lastPastBar.time), open: Number(lastPastBar.open),
                    high: Number(lastPastBar.high), low: Number(lastPastBar.low),
                    close: Number(lastPastBar.close), volume: Number(lastPastBar.volume || 1),
                    _isPreResetSeed: true
                });
                this._syncReplayQuoteNow(lastPastBar.close, lastPastBar.time || cutMs);
            }
            this._markProgrammaticChartScroll(650);
            this._resetChartForReplay(chart, preservedVr ? false : scrollRange, '', preservedVr);
            this._notifyTradingStateChanged();
            try { window.dispatchEvent(new CustomEvent('tv_bar_replay_cut_changed', { detail: { active: true, cutoffSec: cutSec, symbol: this.symbol, resolution: this.chartRes, isRewind } })); } catch (_) {}

            const nowMs = Date.now();
            if (!opts?.deferPersist || (nowMs - (this._lastBackPersistAt || 0)) >= 400) {
                this._lastBackPersistAt = nowMs;
                if (window.PaperTrading && typeof window.PaperTrading.saveReplayCursor === 'function') {
                    window.PaperTrading.saveReplayCursor(cutSec, this.symbol, this.chartRes);
                }
                this._persistTabReplaySession();
                window.PaperTrading?.publishTabPresence?.(false);
            }

            // Kick off prefetch immediately unless deferred during rapid backward hold
            if (!opts?.deferPrefetch) this._prefetchQueue();
            this._bindViewportSessionSync();
            this._updateHeaderBtnState();
            this._renderBar();
            return true;
        }

        _syncChartContextFromWidget() {
            const { chart } = this._getChartAndIframe();
            if (!chart) return;
            try {
                const s = typeof chart.symbol === 'function' ? String(chart.symbol() || '') : '';
                const r = typeof chart.resolution === 'function' ? String(chart.resolution() || '') : '';
                if (s) this.symbol = this._resolveTrackedSymbol(s);
                if (r) this.chartRes = r;
            } catch (_) {}
        }

        _buildJumpOptions(targetSec, extraOpts = {}) {
            if (!this.keepViewport) return { ...extraOpts, preserveViewport: false };
            let curVp = this._captureViewportSnapshot();
            if ((!curVp || !(curVp.to > curVp.from)) && this._pendingPreservedViewport && this._pendingPreservedViewport.to > this._pendingPreservedViewport.from) {
                curVp = this._pendingPreservedViewport;
            }
            if (!curVp || !(curVp.to > curVp.from)) {
                return { ...extraOpts, preserveViewport: false };
            }
            const tSec = Math.floor(Number(targetSec || 0));
            const span = Math.max(60, curVp.to - curVp.from);
            // Keep exact viewport when jumping inside the right/middle viewing window (preserving plenty of left context bars);
            // if targetSec sits too close to the left edge (<18% into viewport) or outside it, shift the window while preserving exact zoom span & price scale!
            if (tSec >= (curVp.from + span * 0.18) && tSec <= curVp.to) {
                return { ...extraOpts, preserveViewport: true, preservedViewportRange: { ...curVp } };
            }
            const curCut = Number(this.cutoffSec || 0);
            const rawRightRatio = (this.active && curCut >= curVp.from && curCut <= curVp.to)
                ? (curVp.to - curCut) / span
                : 0.16;
            const rightRatio = Math.min(0.22, Math.max(0.06, rawRightRatio));
            let from = Math.max(0, Math.round(tSec - span * (1 - rightRatio)));
            const firstLocal = Array.isArray(this._preloadedAllChartBars) && this._preloadedAllChartBars.length > 0
                ? Math.floor(Number(this._preloadedAllChartBars[0].time || 0) / 1000)
                : 0;
            if (firstLocal > 0 && from < firstLocal && tSec >= firstLocal) {
                from = firstLocal;
            }
            const to = Math.max(Math.round(from + span), Math.round(tSec + span * 0.08));
            return {
                ...extraOpts,
                preserveViewport: true,
                preservedViewportRange: {
                    from,
                    to,
                    psAuto: curVp.psAuto,
                    psFrom: curVp.psFrom,
                    psTo: curVp.psTo
                }
            };
        }

        async jumpToFirstAvailable() {
            this.stopSelectBar();
            this._syncChartContextFromWidget();
            this.startMode = 'first';
            this.clearTradeReplayContext(true);
            const local = this._collectLocalAvailableBars();
            const clean = cleanSymName(this.symbol);
            const barSec = Math.max(1, resolutionToSec(this.chartRes));
            const nowSec = Math.floor(Date.now() / 1000);
            let candidateSec = 0;

            try {
                if (window.Datafeed && typeof window.Datafeed.getEarliestParquetTime === 'function') {
                    const ex = String(this.symbol || '').includes(':') ? String(this.symbol).split(':')[0] : '';
                    const pq = await Promise.race([
                        window.Datafeed.getEarliestParquetTime({ name: this.symbol || clean, ticker: this.symbol || clean, exchange: ex }),
                        new Promise(r => setTimeout(() => r(Infinity), 700))
                    ]);
                    if (Number.isFinite(pq) && pq > 0 && pq < nowSec - 300) {
                        candidateSec = Math.floor(pq);
                    }
                }
            } catch (_) {}

            if (!(candidateSec > 0)) {
                const isIndian = window.TradingEngine?.getMarketType?.(this.symbol) === 'indian';
                const eMs = window._symbolEarliestTime && window._symbolEarliestTime[clean];
                if (!isIndian && eMs && Number.isFinite(Number(eMs))) {
                    candidateSec = Math.floor(Number(eMs) / 1000);
                }
            }

            if (candidateSec > 0 && (local.bars.length === 0 || candidateSec < local.earliestSec - barSec * 15)) {
                const probeTo = Math.min(local.earliestSec || nowSec, candidateSec + Math.max(barSec * 250, 86400 * 5));
                const probe = await this._probeHistoryWindow(candidateSec, probeTo, this.chartRes);
                if (probe.bars.length > 0) {
                    if (probe.hadError) {
                        window.FyersAPI?.showToast?.(
                            `First available date: ${probe.errorMsg || 'partial history'} — starting from earliest loaded bar (${fmtIstClock(probe.bars[0].time)}).`,
                            'warning'
                        );
                    }
                    const anchor = this._pickAnchorInAvailableBars(probe.bars, true);
                    await this.jumpToTimestamp(anchor, true, undefined, this._buildJumpOptions(anchor));
                    return;
                }
                await this._fallbackToAvailableBars(probe.errorMsg || 'Earliest API range returned no data', 'First available date', local, candidateSec);
                return;
            }

            if (local.bars.length > 0) {
                const lookbackFrom = Math.max(0, local.earliestSec - Math.max(86400 * 30, barSec * 400));
                const probe = await this._probeHistoryWindow(lookbackFrom, local.earliestSec, this.chartRes);
                const merged = this._collectLocalAvailableBars();
                if (probe.hadError) {
                    await this._fallbackToAvailableBars(probe.errorMsg || 'Failed to fetch earlier history', 'First available date', merged);
                    return;
                }
                const targetSec = this._pickAnchorInAvailableBars(merged.bars, true, Number(merged.earliestRenderedSec || 0));
                await this.jumpToTimestamp(targetSec, true, undefined, this._buildJumpOptions(targetSec));
                return;
            }

            const initFrom = nowSec - Math.max(86400 * 30, barSec * 120);
            const initProbe = await this._probeHistoryWindow(initFrom, nowSec, this.chartRes);
            if (initProbe.bars.length > 0) {
                if (initProbe.hadError) {
                    window.FyersAPI?.showToast?.(
                        `First available date: ${initProbe.errorMsg || 'partial history'} — showing ${initProbe.bars.length} available bars.`,
                        'warning'
                    );
                }
                const initAnchor = this._pickAnchorInAvailableBars(initProbe.bars, true);
                await this.jumpToTimestamp(initAnchor, true, undefined, this._buildJumpOptions(initAnchor));
                return;
            }
            await this._fallbackToAvailableBars(initProbe.errorMsg || 'No historical bars available', 'First available date', this._collectLocalAvailableBars(), initFrom);
        }

        async _jumpToRequestedDate(targetSec) {
            const sec = Math.floor(Number(targetSec || 0));
            if (!(sec > 0)) return false;
            this.stopSelectBar();
            this._syncChartContextFromWidget();
            this.startMode = 'date';
            this.clearTradeReplayContext(true);
            const barSec = Math.max(1, resolutionToSec(this.chartRes));
            const nowSec = Math.floor(Date.now() / 1000);
            let local = this._collectLocalAvailableBars();

            // Fast-path if the target date already has local bars on-hand up to & including sec
            const hasLocalAtOrBefore = local.bars.length > 0 && Math.floor(local.bars[0].time / 1000) <= sec;
            if (hasLocalAtOrBefore && sec <= (local.latestSec + barSec * 5)) {
                return await this.jumpToTimestamp(sec, true, undefined, this._buildJumpOptions(sec));
            }

            const probeFrom = Math.max(0, sec - Math.max(barSec * 220, 86400 * 7));
            const probeTo = Math.min(nowSec, Math.max(sec + barSec * 60, local.earliestSec > sec ? Math.min(local.earliestSec, sec + 86400) : sec + barSec * 60));
            const probe = await this._probeHistoryWindow(probeFrom, probeTo, this.chartRes);
            local = this._collectLocalAvailableBars();
            const hasBarsForDate = local.bars.some(b => Math.floor(Number(b.time) / 1000) <= sec);
            if (hasBarsForDate && !probe.hadError) {
                return await this.jumpToTimestamp(sec, true, undefined, this._buildJumpOptions(sec));
            }
            if (hasBarsForDate && probe.hadError) {
                window.FyersAPI?.showToast?.(
                    `Date jump: ${probe.errorMsg || 'partial history'} — showing available bars near ${fmtIstClock(sec * 1000)}.`,
                    'warning'
                );
                return await this.jumpToTimestamp(sec, true, undefined, this._buildJumpOptions(sec));
            }
            return await this._fallbackToAvailableBars(
                probe.errorMsg || 'No data returned for selected date',
                'Date jump',
                local,
                sec
            );
        }

        async jumpToRandomBar() {
            this.stopSelectBar();
            this._syncChartContextFromWidget();
            this.startMode = 'random';
            this.clearTradeReplayContext(true);
            let local = this._collectLocalAvailableBars();
            const nowSec = Math.floor(Date.now() / 1000);
            const barSec = Math.max(1, resolutionToSec(this.chartRes));
            const fySym = this._canonicalFyersSym(this.symbol);
            const fyInvalid = Boolean(window.FyersAPI?.isSymbolHistoryInvalid?.(fySym)?.invalid);

            if (local.bars.length < 30 && !fyInvalid) {
                const probeTo = local.earliestSec > 0 ? local.earliestSec : nowSec;
                const probeFrom = Math.max(0, probeTo - Math.max(86400 * 30, barSec * 250));
                const probe = await this._probeHistoryWindow(probeFrom, probeTo, this.chartRes);
                local = this._collectLocalAvailableBars();
                if (probe.hadError) {
                    if (local.bars.length === 0) {
                        await this._fallbackToAvailableBars(probe.errorMsg || 'Failed to load bars for Random bar', 'Random bar', local);
                        return;
                    }
                    window.FyersAPI?.showToast?.(
                        `Random bar: ${probe.errorMsg || 'API fetch failed'} — picking from ${local.bars.length} available bars (${fmtIstClock(local.earliestSec * 1000)} – ${fmtIstClock(local.latestSec * 1000)}).`,
                        'warning'
                    );
                }
            }

            const minRend = Number(local.earliestRenderedSec || 0);
            const renderedList = (minRend > 0) ? local.bars.filter(b => Math.floor(Number(b.time) / 1000) >= minRend) : [];
            const list = renderedList.length >= 15 ? renderedList : local.bars;
            if (list.length > 0) {
                const lo = list.length > 30
                    ? Math.min(list.length - 10, Math.max(5, Math.floor(list.length * 0.1)))
                    : Math.min(list.length - 1, Math.max(0, Math.floor(list.length * 0.1)));
                const hi = list.length > 30
                    ? Math.max(lo + 1, Math.floor(list.length * 0.92))
                    : Math.max(lo + 1, list.length);
                let pool = list.slice(lo, hi);
                if (this.active && this.cutoffSec > 0 && pool.length > 1) {
                    const diffPool = pool.filter(b => Math.floor(Number(b.time) / 1000) !== Number(this.cutoffSec));
                    if (diffPool.length > 0) pool = diffPool;
                }
                const pick = pool[Math.floor(Math.random() * pool.length)] || list[Math.min(list.length - 1, lo)];
                if (pick && pick.time > 0) {
                    const pickSec = Math.floor(pick.time / 1000);
                    await this.jumpToTimestamp(pickSec, true, undefined, this._buildJumpOptions(pickSec));
                    return;
                }
            }
            await this._fallbackToAvailableBars('No historical bars available', 'Random bar', local);
        }

        // Modal prompts extracted to features/replay/modals_ui.js

        _purgeSymbolDataCache(sym) {
            const clean = cleanSymName(sym);
            for (const mapObj of [window._barsCache, window._tvLastBar, window._tvMaxChartTime]) {
                if (!mapObj) continue;
                for (const k of Object.keys(mapObj)) {
                    if (!clean || k.toUpperCase().includes(clean)) delete mapObj[k];
                }
            }
        }

        _onGetBarsSettled() {
            const pend = this._pendingChartReset;
            if (!pend || Number(window._tvGetBarsInFlight || 0) > 0) return;
            const { chart, guardSym, isReplay } = pend;
            if (Boolean(isReplay) !== Boolean(this.active)) {
                this._pendingChartReset = null;
                return;
            }
            if (this.active && this._getLiveSeriesBarState().size > 0 && Number(pend.cutSec || 0) === Number(this.cutoffSec || 0)) {
                this._pendingChartReset = null;
                return;
            }
            this._pendingChartReset = null;
            if (this._resetChartTimer) {
                clearTimeout(this._resetChartTimer);
                this._resetChartTimer = null;
            }
            this._resetChartTimer = setTimeout(() => {
                this._resetChartTimer = null;
                if (Boolean(isReplay) !== Boolean(this.active)) return;
                if (isReplay && Number(pend.cutSec || 0) !== Number(this.cutoffSec || 0)) return;
                try {
                    if (guardSym && typeof chart?.symbol === 'function' && cleanSymName(chart.symbol()) !== guardSym) return;
                    if (window.tvWidget && typeof window.tvWidget.resetCache === 'function') window.tvWidget.resetCache();
                    else if (typeof window._tvResetCache === 'function' && window._tvResetCacheUid) window._tvResetCache();
                    if (chart && typeof chart.resetData === 'function') chart.resetData();
                } catch (_) {}
            }, 15);
        }

        _resetChartForReplay(chart, scrollRange = false, expectedSym = '', preservedVr = null) {
            this._pendingPreservedViewport = preservedVr ? { ...preservedVr, from: Number(preservedVr.from), to: Number(preservedVr.to) } : null;
            this._pendingScrollSec = (!preservedVr && scrollRange && this.cutoffSec > 0) ? this.cutoffSec : 0;
            const guardSym = cleanSymName(expectedSym || this.symbol || '');
            if (this._resetChartTimer) {
                clearTimeout(this._resetChartTimer);
                this._resetChartTimer = null;
            }
            const resetReq = {
                chart,
                guardSym,
                isReplay: Boolean(this.active),
                cutSec: Number(this.cutoffSec || 0)
            };
            if (Number(window._tvGetBarsInFlight || 0) > 0) {
                // Defer clean reset until in-flight getBars settles so TradingView does not drop resetData()
                this._pendingChartReset = resetReq;
            } else {
                this._pendingChartReset = null;
                try {
                    if (window.tvWidget && typeof window.tvWidget.resetCache === 'function') {
                        window.tvWidget.resetCache();
                    } else if (typeof window._tvResetCache === 'function' && window._tvResetCacheUid) {
                        window._tvResetCache();
                    }
                    if (chart && typeof chart.resetData === 'function') {
                        this._resetChartTimer = setTimeout(() => {
                            this._resetChartTimer = null;
                            try {
                                if (guardSym && typeof chart.symbol === 'function' && cleanSymName(chart.symbol()) !== guardSym) return;
                                chart.resetData();
                            } catch(_) {}
                        }, 20);
                    }
                } catch (_) {}
            }
            if (preservedVr) {
                this._schedulePreservedViewportRestore(preservedVr);
            } else if (scrollRange && this.cutoffSec > 0) {
                this._scheduleCutViewportAlign(this.cutoffSec);
            }
        }

        async requestExitReplay(anchorEl = null) {
            if (!this.active) { this.exitReplay(); return true; }
            const pt = window.PaperTrading;
            const targets = (pt && typeof pt.getReplayCatchUpTargets === 'function')
                ? pt.getReplayCatchUpTargets()
                : [];
            const totalQ = targets.reduce((s, t) => s + Number(t.queuedCount || 0), 0);
            if (!(totalQ > 0)) {
                this.exitReplay();
                return true;
            }
            this.pause();
            this._closeMenus();
            const choice = await this._promptExitWithFutureOrders(targets, anchorEl);
            if (!choice) return false;
            this.exitReplay({ dropQueued: choice === 'discard' });
            return true;
        }

        exitReplay(opts = {}) {
            this._stopStepHold();
            this.pause();
            this._stopStepHold();
            this.stopSelectBar();
            this._closeMenus();
            this._clearCutViewportTimers();
            this._cutViewportGen = (this._cutViewportGen || 0) + 1;
            this.clearTradeReplayContext(true);
            const { chart } = this._getChartAndIframe();
            const wasSym = this.symbol;
            let liveChartRes = String(this.chartRes || '60');
            try { if (chart && typeof chart.resolution === 'function') liveChartRes = String(chart.resolution() || liveChartRes); } catch (_) {}
            const wasRes = liveChartRes;
            const wasCutSec = Number(this.cutoffSec || 0);
            const wasLiveLastSec = Number(this._liveLastSecBeforeReplay || 0);
            const queueSnap = (this._queue || []).slice();
            const rawSnap = (this._rawForwardBars || []).slice(this._rawForwardCursorIdx || 0);
            const futSnap = (this._preloadedFutureChartBars || []).slice();
            const dropQueued = Boolean(opts && opts.dropQueued);
            const catchUpTargets = (window.PaperTrading && typeof window.PaperTrading.getReplayCatchUpTargets === 'function')
                ? window.PaperTrading.getReplayCatchUpTargets()
                : [];
            const hasQueuedForCatchUp = !dropQueued && catchUpTargets.some(t => Number(t.queuedCount || 0) > 0);
            this._clearTabReplaySession();
            this._tabRestoreFinished = true;
            // NEVER write bars from another TF (or tiny <15 stubs) into wasRes cache key!
            const resSnap = (this._capturedBarsByRes && this._capturedBarsByRes.get(wasRes))
                || (this._preloadedAllRes === wasRes && this._preloadedAllChartBars.length >= 15 ? this._preloadedAllChartBars : null);
            const restoreBars = Array.isArray(resSnap) && resSnap.length >= 15 ? resSnap.slice() : [];
            this.active = false;
            this.panelOpen = false;
            this.cutoffSec = 0;
            try { window.dispatchEvent(new CustomEvent('tv_bar_replay_cut_changed', { detail: { active: false, cutoffSec: 0, symbol: this.symbol, resolution: this.chartRes, isRewind: false } })); } catch (_) {}
            if (window.PaperTrading && typeof window.PaperTrading.clearReplayCursor === 'function') {
                window.PaperTrading.clearReplayCursor(null, null, { preserveQueue: hasQueuedForCatchUp });
            }
            this._queue = [];
            this._rawForwardBars = [];
            this._rawForwardCursorIdx = 0;
            this._rawForwardSubIdx = 0;
            this._rawForwardLastSec = 0;
            this._preloadedPastChartBars = [];
            this._preloadedFutureChartBars = [];
            this._prefetchPromise = null;
            this._prefetchGen = (this._prefetchGen || 0) + 1;
            this._lastDeliveredBarByRes.clear();
            this._anchorOffsetByRes.clear();
            this._purgeSymbolDataCache(wasSym);
            if (wasSym) {
                if (!window._barsCache) window._barsCache = {};
                const clean = cleanSymName(wasSym);
                if (restoreBars.length >= 15) {
                    window._barsCache[`${clean}_${wasRes}`] = restoreBars;
                    const isMt5Sym = String(wasSym).toUpperCase().startsWith('MT5:') || Boolean(window.MT5API?.isMt5Symbol?.(clean));
                    if (isMt5Sym) {
                        const acc = window.MT5API?.getActiveAccount?.();
                        const mt5Key = `MT5_${acc ? acc.id : 'default'}_${clean}_${wasRes}`;
                        if (!window._barsCache[mt5Key]) window._barsCache[mt5Key] = restoreBars;
                    }
                }
                if (this._capturedCacheEntries) {
                    for (const [ck, cArr] of this._capturedCacheEntries.entries()) {
                        if (ck.toUpperCase().includes(clean) && Array.isArray(cArr) && cArr.length >= 15) {
                            window._barsCache[ck] = cArr.slice();
                        }
                    }
                }
                if (typeof window._tvPruneBarsCache === 'function') {
                    window._tvPruneBarsCache(`${clean}_${wasRes}`);
                }
            }
            if (this._exitReleaseTimer) clearTimeout(this._exitReleaseTimer);
            this._exitReleaseTimer = setTimeout(() => {
                this._exitReleaseTimer = null;
                if (this.active) return;
                this._preloadedAllChartBars = [];
                this._preloadedAllRes = '';
                this._preloadedPastChartBars = [];
                this._preloadedFutureChartBars = [];
                if (this._capturedBarsByRes) this._capturedBarsByRes.clear();
                if (this._capturedCacheEntries) this._capturedCacheEntries.clear();
                if (this._earliestRenderedMsByRes) this._earliestRenderedMsByRes.clear();
            }, 8000);

            if (this._barEl) this._barEl.style.display = 'none';
            this._unbindScrollPauseListeners();
            this._markProgrammaticChartScroll(650);
            this._updateHeaderBtnState();

            if (catchUpTargets.length > 0 && wasCutSec > 0) this._isCatchingUp = true;
            this._resetChartForReplay(chart, false, wasSym);
            this._notifyTradingStateChanged();
            if (!this._isCatchingUp) {
                try {
                    const ui = window.TradeUIInstance;
                    if (ui) {
                        ui._hasBrokerBidAsk = false;
                        ui.lastLiveCandlePrice = null;
                        ui.syncPricesWithChart?.();
                        ui.updatePrices?.();
                    }
                } catch (_) {}
            }
            window.FyersAPI?.showToast?.('Returned to real-time chart', 'info');

            // Ensure viewport scrolls cleanly back to latest live bars and never lands on "No data here"
            const barSec = Math.max(1, resolutionToSec(wasRes));
            const ensureLiveViewport = (attempt = 0) => {
                if (this.active) return;
                const { chart: curChart } = this._getChartAndIframe();
                if (!curChart) return;
                if (wasSym && typeof curChart.symbol === 'function' && cleanSymName(curChart.symbol()) !== cleanSymName(wasSym)) return;
                const st = this._getLiveSeriesBarState();
                const targetTailSec = st.lastSec || wasLiveLastSec || (restoreBars.length ? Math.floor(restoreBars[restoreBars.length - 1].time / 1000) : 0);
                if (st.size === 0 && attempt === 0) {
                    // Re-seed cached bars if missing, never purge valid restored resolution bars
                    if (wasSym && restoreBars.length > 0) {
                        if (!window._barsCache) window._barsCache = {};
                        window._barsCache[`${cleanSymName(wasSym)}_${wasRes}`] = restoreBars.slice();
                    }
                    this._resetChartForReplay(curChart, false, wasSym);
                    setTimeout(() => ensureLiveViewport(1), 900);
                    return;
                }
                if (targetTailSec > 0 && typeof curChart.setVisibleRange === 'function') {
                    let needScroll = st.size === 0 || (wasCutSec > 0 && (targetTailSec - wasCutSec) > barSec * 4);
                    try {
                        const vr = curChart.getVisibleRange ? curChart.getVisibleRange() : null;
                        if (vr && Number.isFinite(vr.to) && (targetTailSec - Number(vr.to)) > barSec * 15) needScroll = true;
                    } catch (_) {}
                    if (needScroll) {
                        const from = Math.max(0, targetTailSec - barSec * 120);
                        const to = targetTailSec + barSec * 10;
                        try { Promise.resolve(curChart.setVisibleRange({ from, to })).catch(() => {}); } catch (_) {}
                    }
                }
                if (st.size > 0 && !this._isCatchingUp) {
                    try { window.TradeUIInstance?.syncPricesWithChart?.(); window.TradeUIInstance?.updatePrices?.(); } catch (_) {}
                }
            };
            setTimeout(() => ensureLiveViewport(0), 1200);

            if (catchUpTargets.length > 0 && wasCutSec > 0) {
                this._lastCatchUpPromise = this._catchUpReplayTradesToLive(catchUpTargets, wasSym, wasCutSec, queueSnap, rawSnap, futSnap).catch(() => {});
            }
        }

        async _fetchForwardRangeDirect(symStr, tf, fromSec, toSec) {
            const pt = window.PaperTrading;
            if (pt && typeof pt.fetchSmallestHistoricalBars === 'function') {
                const res = await pt.fetchSmallestHistoricalBars(symStr, fromSec, toSec, { fallbackRes: tf || this.chartRes || '60', bypassReplay: true });
                if (res && Array.isArray(res.bars) && res.bars.length > 0) return res.bars;
            }
            const clean = cleanSymName(symStr);
            const symUp = String(symStr || '').toUpperCase();
            const isIndian = (window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function')
                ? (window.TradingEngine.getMarketType(symStr) === 'indian')
                : (clean.includes('NIFTY') || symUp.startsWith('NSE:') || symUp.startsWith('BSE:') || symUp.startsWith('MCX:'));
            if (!isIndian) {
                const acc = window.MT5API?.getActiveAccount?.();
                if (!acc || !window.MT5API?.isConnected) return [];
                if (typeof window.MT5API.fetchBars === 'function') {
                    try {
                        const bars = await window.MT5API.fetchBars(clean, tf, fromSec, toSec, 2000, acc.id);
                        if (Array.isArray(bars) && bars.length > 0) return bars;
                    } catch (_) {}
                }
            }
            if (window.Datafeed && typeof window.Datafeed.getBars === 'function') {
                const sub = Array.from(this.subscribers.values()).find(s => cleanSymName(s?.symbolInfo?.name) === clean);
                const symInfo = (sub && sub.symbolInfo) ? this._sanitizeSymInfo(sub.symbolInfo, clean) : this._buildReplaySymInfo(clean);
                try {
                    window._tvReplayBypassDepth = (window._tvReplayBypassDepth || 0) + 1;
                    const fetched = await Promise.race([
                        new Promise((resolve) => {
                            window.Datafeed.getBars(symInfo, tf, { from: fromSec, to: toSec, countBack: 1500, firstDataRequest: false, _tvReplayBypass: true },
                                (bars) => resolve(bars || []),
                                () => resolve([])
                            ).catch(() => resolve([]));
                        }),
                        new Promise(r => setTimeout(() => r([]), 4500))
                    ]);
                    if (Array.isArray(fetched) && fetched.length > 0) return fetched;
                } catch (_) {} finally {
                    window._tvReplayBypassDepth = Math.max(0, (window._tvReplayBypassDepth || 1) - 1);
                }
            }
            return [];
        }

        async _catchUpReplayTradesToLive(targets, wasSym, wasCutSec, queueSnap, rawSnap, futSnap) {
            this._isCatchingUp = true;
            try {
                const pt = window.PaperTrading;
                if (!pt || typeof pt.evaluateBarOnScope !== 'function') return;
                const nowSec = Math.floor(Date.now() / 1000);
                let totalFills = 0;
                let totalCloses = 0;
                let remainingOpen = 0;
                const wasClean = cleanSymName(wasSym);

                for (const tgt of targets) {
                    const startSec = Math.max(Number(tgt.cursorSec || 0), Number(wasCutSec || 0));
                    if (!(startSec > 0) || startSec >= nowSec) continue;
                    for (const sym of tgt.symbols) {
                        const cSym = cleanSymName(sym);
                        let bars = [];
                        const map = new Map();
                        if (cSym === wasClean) {
                            const pushArr = (arr) => {
                                if (!Array.isArray(arr)) return;
                                for (const b of arr) {
                                    if (!b) continue;
                                    const bt = Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000;
                                    if (bt > startSec * 1000 && bt <= nowSec * 1000 && !map.has(bt)) {
                                        map.set(bt, { ...b, time: bt });
                                    }
                                }
                            };
                            pushArr(rawSnap);
                            pushArr(futSnap);
                            if (map.size === 0) pushArr(queueSnap);
                            bars = Array.from(map.values()).sort((a, b) => a.time - b.time);
                        }
                        // Evaluate already-captured local/future bars synchronously first (0ms latency)
                        for (const b of bars) {
                            const r = pt.evaluateBarOnScope(tgt.accountId, tgt.scope, sym, b, { deferPersist: true, updateCursor: false });
                            totalFills += Number(r.fills || 0);
                            totalCloses += Number(r.closes || 0);
                        }
                        const lastMs = bars.length ? bars[bars.length - 1].time : startSec * 1000;
                        if (Math.floor(lastMs / 1000) < nowSec - 90) {
                            const tail = await this._fetchForwardRangeDirect(sym, '1', Math.floor(lastMs / 1000), nowSec);
                            const tailBars = [];
                            for (const b of tail) {
                                const bt = Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000;
                                if (bt > lastMs && bt <= nowSec * 1000 && !map.has(bt)) {
                                    map.set(bt, { ...b, time: bt });
                                    tailBars.push({ ...b, time: bt });
                                }
                            }
                            tailBars.sort((a, b) => a.time - b.time);
                            for (const b of tailBars) {
                                const r = pt.evaluateBarOnScope(tgt.accountId, tgt.scope, sym, b, { deferPersist: true, updateCursor: false });
                                totalFills += Number(r.fills || 0);
                                totalCloses += Number(r.closes || 0);
                            }
                        }
                        if (typeof pt.flushQueuedActionsToLive === 'function') {
                            const lastKnownPx = Number((bars[bars.length - 1] && bars[bars.length - 1].close) || 0);
                            const fq = pt.flushQueuedActionsToLive(tgt.accountId, tgt.scope, sym, nowSec * 1000, lastKnownPx);
                            totalFills += Number(fq?.executed || 0);
                        }
                    }
                    pt.flushScopeAfterCatchUp?.(tgt.accountId, tgt.scope);
                    const hot = pt._ensureScopeHot?.(tgt.accountId, tgt.scope);
                    if (hot) remainingOpen += (hot.positions?.length || 0) + (hot.orders?.length || 0);
                }
                this._notifyTradingStateChanged();
                if (totalFills > 0 || totalCloses > 0) {
                    window.FyersAPI?.showToast?.(
                        `Replay catch-up to live: ${totalFills} filled, ${totalCloses} SL/TP settled${remainingOpen > 0 ? ` · ${remainingOpen} continuing live` : ''}`,
                        'success'
                    );
                } else if (remainingOpen > 0) {
                    window.FyersAPI?.showToast?.(`Replay trades (${remainingOpen}) continuing live on real-time chart`, 'info');
                }
            } finally {
                this._isCatchingUp = false;
                try {
                    const ui = window.TradeUIInstance;
                    if (ui) {
                        ui._hasBrokerBidAsk = false;
                        ui.lastLiveCandlePrice = null;
                        ui.syncPricesWithChart?.();
                        ui.updatePrices?.();
                    }
                } catch (_) {}
            }
        }

        _notifyTradingStateChanged() {
            window.PaperTrading?.publishTabPresence?.(false);
            if (window.TradingEngine) window.TradingEngine.notifyPositionListeners();
            if (window.TradeUIInstance) {
                window.TradeUIInstance.clearAllNativeChartLines?.();
                window.TradeUIInstance.syncNativeChartLines?.();
                window.TradeUIInstance.renderOnChartWidget?.();
            }
            if (window.TVBrokerPanel) {
                window.TVBrokerPanel.renderOrPatch?.('paper', true);
                window.TVBrokerPanel.syncBadgesToDock?.();
            }
        }

        // =========================================================
        // 3. Promise-Safe Smallest-TF Prefetch & Playback
        // =========================================================
        _getEffectiveStepTf() {
            return (this.updateInterval && this.updateInterval !== 'auto')
                ? String(this.updateInterval)
                : String(this.chartRes || '60');
        }

        _buildSubBarsForParent(parentBar, srcSec, targetTf, targetSec, afterMs, startSubIdx, maxEmit, ignoreQueue = false) {
            const t0 = Number(parentBar.time);
            const o = Number(parentBar.open);
            const h = Number(parentBar.high);
            const l = Number(parentBar.low);
            const c = Number(parentBar.close);
            const v = Math.max(1, Number(parentBar.volume || 1));
            const isTickTf = String(targetTf).toUpperCase().endsWith('T');
            let N;
            let stepMs;
            if (isTickTf) {
                const tickMult = Math.max(1, parseInt(targetTf, 10) || 1);
                N = Math.max(4, Math.min(240, Math.round(Math.min(srcSec, 60) * (tickMult >= 100 ? 0.5 : 2))));
                stepMs = Math.max(1, Math.floor((srcSec * 1000) / N));
            } else {
                stepMs = Math.max(1000, Math.round(targetSec * 1000));
                N = Math.max(2, Math.floor((srcSec * 1000) / stepMs));
            }
            const out = [];
            const isUp = c >= o;
            const k1 = Math.max(1, Math.floor(N * 0.24));
            const k2 = Math.max(k1 + 1, Math.floor(N * 0.72));
            const w1 = isUp ? l : h;
            const w2 = isUp ? h : l;
            const span = Math.max(0, h - l);
            const priceAtIdx = (idx) => {
                if (idx <= 0) return o;
                if (idx === k1) return w1;
                if (idx === k2) return w2;
                if (idx >= N - 1) return c;
                let base;
                if (idx < k1) base = o + (w1 - o) * (idx / k1);
                else if (idx < k2) base = w1 + (w2 - w1) * ((idx - k1) / (k2 - k1));
                else base = w2 + (c - w2) * ((idx - k2) / Math.max(1, (N - 1 - k2)));
                const ripple = Math.sin((idx * 1.73 + (t0 % 997) * 0.13) * 2.1) * span * 0.055;
                return Math.max(l, Math.min(h, base + ripple));
            };
            const lastQueueMs = (!ignoreQueue && this._queue.length) ? Number(this._queue[this._queue.length - 1].time) : afterMs;
            let prevCursorMs = lastQueueMs;
            let prevPx = startSubIdx > 0 ? priceAtIdx(startSubIdx - 1) : o;
            let idx = Math.max(0, startSubIdx);
            const volPerStep = Math.max(1, Math.round(v / N));
            while (idx < N && out.length < maxEmit) {
                const tRaw = t0 + idx * stepMs;
                if (tRaw > afterMs && tRaw > prevCursorMs) {
                    const nextPx = priceAtIdx(idx);
                    const subO = prevPx;
                    const subC = nextPx;
                    out.push({
                        time: tRaw,
                        open: subO,
                        high: Math.max(subO, subC),
                        low: Math.min(subO, subC),
                        close: subC,
                        volume: volPerStep
                    });
                    prevCursorMs = tRaw;
                    prevPx = subC;
                } else {
                    prevPx = priceAtIdx(idx);
                }
                idx++;
            }
            return { bars: out, nextSubIdx: idx, finishedParent: idx >= N };
        }

        _clipParentSpanSec(parentBar, nextParentBar, defaultSpanSec) {
            const t0 = Number(parentBar && parentBar.time || 0);
            if (!(t0 > 0)) return Math.max(1, defaultSpanSec);
            let spanSec = Math.max(1, defaultSpanSec);
            if (nextParentBar && Number(nextParentBar.time) > t0) {
                const gapSec = Math.floor((Number(nextParentBar.time) - t0) / 1000);
                if (gapSec > 0 && gapSec < spanSec) spanSec = gapSec;
            }
            return Math.max(1, spanSec);
        }

        _drainRawSourceToQueue(targetBatch = 420) {
            if (!Array.isArray(this._rawForwardBars) || this._rawForwardCursorIdx >= this._rawForwardBars.length) return 0;
            const effTf = this._getEffectiveStepTf();
            const targetSec = resolutionToSec(effTf);
            const srcRes = this._rawForwardSourceRes || this.sourceRes || this.chartRes;
            const srcSec = Math.max(1, resolutionToSec(srcRes));
            const afterMs = this._queue.length
                ? Number(this._queue[this._queue.length - 1].time)
                : (this.cutoffSec * 1000);
            let added = 0;

            if (targetSec >= srcSec && !String(effTf).toUpperCase().endsWith('T')) {
                while (this._rawForwardCursorIdx < this._rawForwardBars.length && added < targetBatch) {
                    const b = this._rawForwardBars[this._rawForwardCursorIdx++];
                    if (!b) continue;
                    const bt = Number(b.time);
                    if (bt > afterMs && (!this._queue.length || bt > Number(this._queue[this._queue.length - 1].time))) {
                        this._queue.push(b);
                        added++;
                    }
                    this._rawForwardLastSec = Math.max(this._rawForwardLastSec || 0, Math.floor(bt / 1000));
                }
                return added;
            }

            while (this._rawForwardCursorIdx < this._rawForwardBars.length && added < targetBatch) {
                const parent = this._rawForwardBars[this._rawForwardCursorIdx];
                if (!parent) { this._rawForwardCursorIdx++; this._rawForwardSubIdx = 0; continue; }
                const nextParent = this._rawForwardBars[this._rawForwardCursorIdx + 1] || null;
                const activeSpanSec = this._clipParentSpanSec(parent, nextParent, srcSec);
                const need = targetBatch - added;
                const chunk = this._buildSubBarsForParent(parent, activeSpanSec, effTf, targetSec, afterMs, this._rawForwardSubIdx || 0, need);
                for (const sb of chunk.bars) {
                    this._queue.push(sb);
                    added++;
                }
                this._rawForwardLastSec = Math.max(this._rawForwardLastSec || 0, Math.floor((Number(parent.time) + activeSpanSec * 1000) / 1000));
                if (chunk.finishedParent) {
                    this._rawForwardCursorIdx++;
                    this._rawForwardSubIdx = 0;
                } else {
                    this._rawForwardSubIdx = chunk.nextSubIdx;
                    break;
                }
            }
            if (this._rawForwardCursorIdx >= 1000 && this._rawForwardBars.length > 1000) {
                this._rawForwardBars = this._rawForwardBars.slice(this._rawForwardCursorIdx);
                this._rawForwardCursorIdx = 0;
            }
            return added;
        }

        convertBarsForChartTf(srcBars, targetRes, cutSec = 0) {
            if (!Array.isArray(srcBars) || !srcBars.length) return [];
            const cutMs = cutSec > 0 ? cutSec * 1000 : Infinity;
            const cleanBars = srcBars
                .map(b => b ? ({ time: Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume || 1) }) : null)
                .filter(b => b && Number.isFinite(b.time) && b.time <= cutMs && Number.isFinite(b.close))
                .sort((a, b) => a.time - b.time);
            if (!cleanBars.length) return [];
            let diffs = [];
            for (let i = 1; i < Math.min(cleanBars.length, 30); i++) {
                const d = Math.floor((cleanBars[i].time - cleanBars[i - 1].time) / 1000);
                if (d > 0) diffs.push(d);
            }
            const srcSec = diffs.length ? Math.min(...diffs) : 60;
            const targetSec = resolutionToSec(targetRes);
            if (targetSec >= srcSec) {
                const map = new Map();
                for (const b of cleanBars) {
                    const bt = bucketStartMs(b.time, targetRes, 0);
                    if (bt > cutMs) continue;
                    const prev = map.get(bt);
                    if (!prev) map.set(bt, { time: bt, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
                    else {
                        prev.high = Math.max(prev.high, b.high);
                        prev.low = Math.min(prev.low, b.low);
                        prev.close = b.close;
                        prev.volume += b.volume;
                    }
                }
                return Array.from(map.values()).sort((a, b) => a.time - b.time);
            }
            const tailParents = cleanBars.slice(-Math.max(4, Math.ceil(360 / Math.max(2, Math.round(srcSec / Math.max(0.25, targetSec))))));
            const out = [];
            for (const p of tailParents) {
                const sub = this._buildSubBarsForParent(p, srcSec, targetRes, targetSec, 0, 0, 600, true);
                for (const sb of sub.bars) {
                    if (sb.time <= cutMs) out.push(sb);
                }
            }
            return out.slice(-500);
        }

        onPastHistoryStatus(info = {}) {
            if (!this.active || !info || !info.hadError) return;
            const symKey = cleanSymName(this.symbol || '');
            const errMsg = String(info.errMsg || 'History API error').trim();
            const key = `${symKey}:${errMsg}`;
            const now = Date.now();
            const prev = Number(this._pastWarnCache?.get(key) || 0);
            if (now - prev < 6000) return;
            if (!this._pastWarnCache) this._pastWarnCache = new Map();
            this._pastWarnCache.set(key, now);
            const got = Number(info.gotCount || 0);
            const stNow = this._getLiveSeriesBarState();
            const isEmptySeries = !(stNow && stNow.size > 0);
            const msg = got > 0
                ? `Past history incomplete (${errMsg}) — using ${got} available bars; playback allowed.`
                : `Past history unavailable further back (${errMsg}) — staying on available bars.`;
            window.FyersAPI?.showToast?.(msg, 'warning');
            if (got === 0 && isEmptySeries && this._lastCutRecoveryState && !this._lastCutRecoveryState.attempted) {
                this._lastCutRecoveryState.attempted = true;
                setTimeout(() => {
                    if (!this.active) return;
                    const stCheck = this._getLiveSeriesBarState();
                    if (stCheck && stCheck.size > 0) return;
                    const localNow = this._collectLocalAvailableBars();
                    if (localNow.bars.length > 0) {
                        this._fallbackToAvailableBars(errMsg, 'Replay history', localNow, this.cutoffSec);
                    }
                }, 120);
            }
        }

        _getQueueTargets(plan = null) {
            const p = plan || this._getEffectivePlaybackPlan();
            const eff = Math.max(1, Number(p?.effectiveRate || 1));
            if (eff <= 250) return { minBuf: 240, maxBuf: 600 };
            const minBuf = Math.min(4000, Math.max(600, Math.ceil(eff * 1.5)));
            const maxBuf = Math.min(6000, Math.max(900, Math.ceil(eff * 2.5)));
            return { minBuf, maxBuf };
        }

        _prefetchQueue() {
            if (!this.active) return Promise.resolve();
            if (this._prefetchPromise) return this._prefetchPromise;
            const { minBuf, maxBuf } = this._getQueueTargets();
            if (this._queue.length >= maxBuf) return Promise.resolve();

            const drainCap = maxBuf <= 600 ? 420 : Math.min(1800, Math.max(420, maxBuf - this._queue.length));
            if (this._drainRawSourceToQueue(drainCap) > 0 && this._queue.length >= minBuf) {
                return Promise.resolve();
            }

            const myGen = (this._prefetchGen || 0);
            const tok = {};
            this._prefetchTok = tok;
            const p = (async () => {
                try {
                    const nowSec = Math.floor(Date.now() / 1000) + 300;
                    let startSec = Math.max(this.cutoffSec, this._rawForwardLastSec || 0, this._queueFetchedToSec || this.cutoffSec);
                    const clean = cleanSymName(this.symbol);
                    const chartStep = resolutionToSec(this.chartRes);
                    // Skip cleanly across multi-day market-closed / weekend / holiday windows without overshooting the next trading open
                    for (let hop = 0; hop < 10 && startSec < nowSec; hop++) {
                        if (!this.active || myGen !== (this._prefetchGen || 0) || this._queue.length >= maxBuf) break;
                        const rawBars = await this._fetchFinestForwardBars(clean, startSec, nowSec);
                        if (!this.active || myGen !== (this._prefetchGen || 0) || this._queue.length >= maxBuf) break;
                        const srcRes = this.sourceRes || this.chartRes;
                        const srcSpanMs = Math.max(1000, resolutionToSec(srcRes) * 1000);
                        const overlapStartMs = startSec * 1000;
                        const relevant = Array.isArray(rawBars)
                            ? rawBars.filter(b => b && (Number(b.time) + srcSpanMs) > overlapStartMs).sort((a, b) => Number(a.time) - Number(b.time))
                            : [];
                        if (relevant.length > 0) {
                            let finalRel = relevant;
                            const firstRelSec = Math.floor(Number(relevant[0].time) / 1000);
                            const gapFromSec = Math.floor(Number(startSec || 0));
                            const maxSafeJumpSec = chartStep >= 86400 ? (chartStep * 5) : (20 * 3600);
                            if (gapFromSec > 0 && firstRelSec > gapFromSec + maxSafeJumpSec) {
                                const gf = await this._fillReplayGapIfNeeded(clean, gapFromSec, firstRelSec, this.sourceRes || this.chartRes);
                                if (gf && gf.bars.length > 0) {
                                    const seenT = new Set(gf.bars.map(b => Number(b.time)));
                                    finalRel = gf.bars.concat(relevant.filter(b => !seenT.has(Number(b.time)))).sort((a, b) => Number(a.time) - Number(b.time));
                                } else if (gf && gf.hadError) {
                                    this._reportReplayDataGap(gapFromSec, firstRelSec, gf.errMsg || 'API failed to fill gap');
                                    this._pausedOnDataGap = { fromSec: gapFromSec, toSec: firstRelSec, error: gf.errMsg || 'API failed to fill gap' };
                                    this._lastFetchHadError = true;
                                    this._lastFetchErrMsg = gf.errMsg || 'API failed to fill gap';
                                    if (this.playing) this.pause();
                                    break;
                                } else if (gf && !gf.verifiedEmpty) {
                                    this._reportReplayDataGap(gapFromSec, firstRelSec, 'No bars returned for gap');
                                }
                            }
                            this._lastFetchHadError = false;
                            this._lastFetchErrMsg = '';
                            if (!(this._pausedOnDataGap && this._pausedOnDataGap.fromSec === gapFromSec)) this._pausedOnDataGap = null;
                            this._rawForwardBars = finalRel;
                            this._rawForwardSourceRes = srcRes;
                            this._rawForwardTargetRes = this._getEffectiveStepTf();
                            this._rawForwardCursorIdx = 0;
                            this._rawForwardSubIdx = 0;
                            const lastRawMs = Number(finalRel[finalRel.length - 1].time);
                            this._rawForwardLastSec = Math.floor((lastRawMs + srcSpanMs) / 1000);
                            this._queueFetchedToSec = Math.max(startSec + 1, this._rawForwardLastSec);
                            this._drainRawSourceToQueue(drainCap);
                            if (this._queue.length > 0) break;
                            startSec = Math.max(startSec + 60, this._queueFetchedToSec);
                        } else if (this._lastFetchHadError || window.FyersAPI?.isSymbolHistoryInvalid?.(this.symbol)?.invalid) {
                            // Server/rate-limit error or expired/invalid symbol: NEVER skip forward or spam hops
                            break;
                        } else {
                            startSec = Math.min(nowSec, startSec + Math.max(86400, chartStep * 60));
                            this._queueFetchedToSec = startSec;
                        }
                    }
                } catch (err) {
                    console.warn('[TVBarReplay] prefetch error:', err);
                    this._lastFetchHadError = true;
                    if (!this._lastFetchErrMsg) this._lastFetchErrMsg = String((err && err.message) || err || 'Prefetch error');
                } finally {
                    if (this._prefetchTok === tok) {
                        this._prefetchTok = null;
                        this._prefetchPromise = null;
                    }
                }
            })();
            if (this._prefetchTok === tok) this._prefetchPromise = p;
            return p;
        }

        _resolveTrackedSymbol(rawSym, symInfo = null, hintSym = '') {
            const raw = String(rawSym || '').trim();
            if (!raw) return String(this.symbol || '');
            const bare = cleanSymName(raw);
            if (raw.includes(':')) {
                const fixed = fullSymName(raw);
                return fixed || raw;
            }
            if (symInfo && typeof symInfo === 'object') {
                const fromInfo = fullSymName(symInfo);
                if (fromInfo && fromInfo.includes(':')) return fromInfo;
            }
            const sub = Array.from(this.subscribers.values()).find(s => cleanSymName(s?.symbolInfo?.name || s?.symbolInfo?.ticker) === bare);
            if (sub && sub.symbolInfo) {
                const fromSub = fullSymName(sub.symbolInfo);
                if (fromSub && fromSub.includes(':')) return fromSub;
            }
            for (const cand of [hintSym, this.symbol]) {
                const cs = String(cand || '').trim();
                if (cs && cs.includes(':') && cleanSymName(cs) === bare) return fullSymName(cs) || cs;
            }
            const inferredEx = inferIndianExchange(raw);
            return inferredEx ? `${inferredEx}:${bare}` : raw;
        }

        _canonicalFyersSym(rawSym = this.symbol) {
            const tracked = this._resolveTrackedSymbol(rawSym);
            const norm = window.FyersAPI?.normalizeSymbol ? window.FyersAPI.normalizeSymbol(tracked) : '';
            if (norm && norm.includes(':')) return norm;
            const full = fullSymName(tracked);
            return (full && full.includes(':')) ? full : (norm || tracked);
        }

        _sanitizeSymInfo(info, cleanFallback = '') {
            if (!info || typeof info !== 'object') return this._buildReplaySymInfo(cleanFallback);
            const raw = String(info.ticker || info.full_name || info.name || cleanFallback || '').trim();
            const bare = cleanSymName(raw || cleanFallback);
            const ex = inferIndianExchange(raw || bare, String(info.exchange || '').trim().toUpperCase());
            if (!ex || ex === String(info.exchange || '').trim().toUpperCase()) return info;
            return { ...info, exchange: ex, ticker: `${ex}:${bare}`, full_name: `${ex}:${bare}` };
        }

        _buildReplaySymInfo(clean) {
            const bare = cleanSymName(clean || this.symbol);
            const sub = Array.from(this.subscribers.values()).find(s => cleanSymName(s?.symbolInfo?.name || s?.symbolInfo?.ticker) === bare) || Array.from(this.subscribers.values())[0];
            if (sub && sub.symbolInfo && sub.symbolInfo.exchange && (!bare || cleanSymName(sub.symbolInfo.name || sub.symbolInfo.ticker) === bare)) {
                return this._sanitizeSymInfo(sub.symbolInfo, bare);
            }
            const rawSym = this._resolveTrackedSymbol(String(this.symbol || clean || '').trim(), sub?.symbolInfo);
            const prefix = rawSym.includes(':') ? rawSym.split(':')[0].toUpperCase() : '';
            const isInd = Boolean(window.__tvIsIndianSymbol?.(rawSym) || window.TradingEngine?.getMarketType?.(rawSym) === 'indian');
            const exch = inferIndianExchange(rawSym, (prefix === 'NSE' || prefix === 'BSE' || prefix === 'MCX' || prefix === 'NFO' || prefix === 'BFO' || prefix === 'CDS') ? prefix : (isInd ? 'NSE' : (prefix || '')));
            const full = exch ? `${exch}:${bare || cleanSymName(rawSym)}` : (rawSym || clean);
            return { name: full, ticker: full, full_name: full, exchange: exch };
        }

        async _fetchDatafeedBarsWithRetry(symInfo, tf, winFrom, winTo, countBack = 800) {
            window._tvReplayBypassDepth = (window._tvReplayBypassDepth || 0) + 1;
            try {
            let lastErr = '';
            for (let attempt = 0; attempt < 3; attempt++) {
                const res = await Promise.race([
                    new Promise((resolve) => {
                        try {
                            const p = window.Datafeed.getBars(
                                symInfo,
                                tf,
                                { from: winFrom, to: winTo, countBack, firstDataRequest: false, _tvReplayBypass: true },
                                (bars) => resolve({ bars: bars || [], hadError: false, errMsg: '' }),
                                (err) => resolve({ bars: [], hadError: true, errMsg: String(err || 'Server error') })
                            );
                            if (p && typeof p.catch === 'function') {
                                p.catch((e) => resolve({ bars: [], hadError: true, errMsg: String(e?.message || e || 'Fetch error') }));
                            }
                        } catch (e) {
                            resolve({ bars: [], hadError: true, errMsg: String(e?.message || e || 'Fetch error') });
                        }
                    }),
                    new Promise((r) => setTimeout(() => r({ bars: [], hadError: true, errMsg: 'Request timeout' }), 6500))
                ]);
                if (!res.hadError || res.bars.length > 0) return res;
                lastErr = res.errMsg || 'Server error';
                if (/invalid symbol|expired contract|not configured|token/i.test(lastErr)) break;
                if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
            return { bars: [], hadError: true, errMsg: lastErr };
            } finally {
                window._tvReplayBypassDepth = Math.max(0, (window._tvReplayBypassDepth || 1) - 1);
            }
        }

        async _fillReplayGapIfNeeded(clean, gapFromSec, gapToSec, resHint = '1') {
            const gF = Math.max(0, Math.floor(Number(gapFromSec || 0)));
            const gT = Math.max(gF + 1, Math.floor(Number(gapToSec || 0)));
            if (gT <= gF + 60) return { bars: [], hadError: false, verifiedEmpty: true };
            this._gapFillAttempted = this._gapFillAttempted || new Map();
            const gKey = `${clean}|${resHint}|${Math.floor(gF / 3600)}|${Math.floor(gT / 3600)}`;
            const prev = this._gapFillAttempted.get(gKey);
            if (prev && (Date.now() - prev.at) < 120000) return prev.result;
            const symUp = String(this.symbol || '').toUpperCase();
            const isInd = (window.TradingEngine?.getMarketType?.(this.symbol) === 'indian') || clean.includes('NIFTY') || /^(NSE|BSE|MCX|NFO|BFO|CDS):/.test(symUp);
            const tf = (/^\d*(S|T)$/i.test(String(resHint)) && gF < (Math.floor(Date.now() / 1000) - 29 * 86400)) ? '1' : String(resHint || '1');
            let result = { bars: [], hadError: false, errMsg: '', verifiedEmpty: false };
            try {
                if (isInd && (window.FyersAPI?.token || window.FyersAPI?.hasWebuiHistoryAuth?.()) && typeof window.FyersAPI.getDeepHistory === 'function') {
                    const fySym = this._canonicalFyersSym(this.symbol || clean);
                    const r = await Promise.race([
                        window.FyersAPI.getDeepHistory(fySym, tf, gF, gT),
                        new Promise(resolve => setTimeout(() => resolve({ data: [], hadError: true, errorMsg: 'Gap-fill timeout' }), 9000))
                    ]);
                    const rawList = Array.isArray(r) ? r : (r?.data || []);
                    const filtered = this._normalizeBarList(rawList).filter(b => b.time > gF * 1000 && b.time < gT * 1000);
                    result = { bars: filtered, hadError: Boolean(r?.hadError), errMsg: String(r?.errorMsg || ''), verifiedEmpty: Boolean(!r?.hadError && filtered.length === 0) };
                } else if (!isInd && window.MT5API && typeof window.MT5API.fetchBars === 'function') {
                    const acc = window.MT5API.getActiveAccount?.();
                    const safeTf = (String(tf).toUpperCase().endsWith('T') && (gT - gF) > 3600) ? '1' : tf;
                    const rawList = await window.MT5API.fetchBars(clean, safeTf, gF, gT, 5000, acc?.id || null);
                    const filtered = this._normalizeBarList(rawList || []).filter(b => b.time > gF * 1000 && b.time < gT * 1000);
                    result = { bars: filtered, hadError: false, errMsg: '', verifiedEmpty: filtered.length === 0 };
                }
            } catch (e) {
                result = { bars: [], hadError: true, errMsg: String(e?.message || e || 'Gap-fill error'), verifiedEmpty: false };
            }
            this._gapFillAttempted.set(gKey, { at: Date.now(), result });
            return result;
        }

        _reportReplayDataGap(fromSec, toSec, reason = '') {
            const key = `${cleanSymName(this.symbol)}|${Math.floor(fromSec / 3600)}|${Math.floor(toSec / 3600)}`;
            this._reportedGapKeys = this._reportedGapKeys || new Map();
            const now = Date.now();
            if (now - (this._reportedGapKeys.get(key) || 0) < 30000) return;
            this._reportedGapKeys.set(key, now);
            const spanDays = ((toSec - fromSec) / 86400).toFixed(1);
            const msg = `Replay data gap (${spanDays}d): ${fmtIstClock(fromSec * 1000)} → ${fmtIstClock(toSec * 1000)}${reason ? ` (${reason})` : ''} — paused so gap is visible.`;
            console.warn('[TVBarReplay]', msg);
            try { window.FyersAPI?.showToast?.(msg, 'warning', 9000); } catch (_) {}
        }

        async _fetchFinestForwardBars(clean, fromSec, nowSec) {
            this._lastFetchHadError = false;
            this._lastFetchErrMsg = '';
            const chartSec = resolutionToSec(this.chartRes);
            const effTf = this._getEffectiveStepTf();
            const effSec = resolutionToSec(effTf);
            const isAtChartTf = (effSec >= chartSec || effTf === String(this.chartRes));
            const symUp = String(this.symbol || '').toUpperCase();
            const isIndian = (window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function')
                ? (window.TradingEngine.getMarketType(this.symbol) === 'indian')
                : (clean.includes('NIFTY') || symUp.startsWith('NSE:') || symUp.startsWith('BSE:') || symUp.startsWith('MCX:'));

            let candidateTfs;
            const plan = window.PaperTrading?.getSmallestTimeframePlan?.(this.symbol);
            if (isAtChartTf) {
                candidateTfs = [String(this.chartRes)];
            } else if (isIndian) {
                // Fyers: 5S/15S only exist for ~30d; skip straight to 1m for older replay dates (zero wasted Invalid input calls)
                const secTooOld = fromSec < (Math.floor(Date.now() / 1000) - 29 * 86400);
                const finePref = secTooOld ? ['1', String(this.chartRes)] : (effSec < 60 ? ['5S', '15S', '1', String(this.chartRes)] : [effTf, '5S', '1', String(this.chartRes)]);
                candidateTfs = Array.from(new Set(finePref.filter(tf => tf !== '1S' && !String(tf).toUpperCase().endsWith('T') && (!secTooOld || !/^\d*S$/i.test(String(tf))))));
                if (!candidateTfs.length) candidateTfs = ['1'];
            } else {
                // MT5: smallest real TF is Ticks ('1T') when available, else 1m ('1')
                const finePref = effSec < 60
                    ? [effTf, ...(plan ? plan.candidates : ['1T', '1']), '1S', '5S', '15S', String(this.chartRes)]
                    : [effTf, ...(plan ? plan.candidates : ['1T', '1']), String(this.chartRes)];
                candidateTfs = Array.from(new Set(finePref));
            }

            const maxPreloadJumpSec = chartSec >= 86400 ? (chartSec * 5) : (20 * 3600);
            if (isAtChartTf && this._preloadedFutureChartBars && this._preloadedFutureChartBars.length > 0) {
                const srcSpanMs = Math.max(1000, chartSec * 1000);
                const rem = this._preloadedFutureChartBars.filter(b => (Number(b.time) + srcSpanMs) > fromSec * 1000);
                if (rem.length > 0 && (Math.floor(Number(rem[0].time) / 1000) - fromSec) <= maxPreloadJumpSec) {
                    this.sourceRes = String(this.chartRes);
                    return rem;
                }
            }

            let firstErrMsg = '';

            // 1. Archival Parquet chunks via MT5ParquetIndex
            if (window.MT5_HF_SYNC_ENABLED === true && window.MT5ParquetIndex && typeof window.MT5ParquetIndex.queryBars === 'function') {
                const acc = window.MT5API?.getActiveAccount?.();
                const srv = (acc && acc.server) ? acc.server : 'MT5';
                for (const tf of candidateTfs) {
                    const tfSec = resolutionToSec(tf);
                    if (tfSec > chartSec && tf !== String(this.chartRes)) continue;
                    const winTo = Math.min(nowSec, fromSec + Math.max(86400 * 5, tfSec * 4000));
                    try {
                        const res = await window.MT5ParquetIndex.queryBars(srv, clean, tf, Math.max(0, fromSec - Math.round(tfSec)), winTo, 12000, false);
                        if (res && Array.isArray(res.bars) && res.bars.length > 0) {
                            const spanMs = Math.max(1000, tfSec * 1000);
                            const filtered = res.bars.filter(b => (Number(b.time) + spanMs) > fromSec * 1000);
                            if (filtered.length > 0) {
                                this.sourceRes = tf;
                                return filtered;
                            }
                        }
                    } catch (e) {
                        if (!firstErrMsg) firstErrMsg = String(e?.message || 'Parquet read error');
                    }
                }
            }

            // 2. Direct MT5 Bridge forward slice
            if (!isIndian && window.MT5API && typeof window.MT5API.fetchBars === 'function') {
                const acc = window.MT5API.getActiveAccount?.();
                const accId = acc ? acc.id : null;
                if (acc) {
                    for (const tf of candidateTfs) {
                        const tfSec = resolutionToSec(tf);
                        if (tfSec > chartSec && tf !== String(this.chartRes)) continue;
                        const effFetchSec = Math.max(1, tfSec);
                        const winTo = Math.min(nowSec, fromSec + Math.round(effFetchSec * 1200));
                        try {
                            const rawBars = await window.MT5API.fetchBars(clean, tf, Math.max(0, fromSec - Math.round(effFetchSec)), winTo, 1500, accId);
                            if (Array.isArray(rawBars) && rawBars.length > 0) {
                                const spanMs = Math.max(1000, effFetchSec * 1000);
                                const filtered = rawBars.filter(b => b && (Number(b.time) + spanMs) > fromSec * 1000).sort((a, b) => a.time - b.time);
                                if (filtered.length > 0) {
                                    this._lastFetchHadError = false;
                                    this._lastFetchErrMsg = '';
                                    this.sourceRes = tf;
                                    return filtered;
                                }
                            }
                        } catch (e) {
                            const msg = String(e?.message || 'Bridge fetch error');
                            if (!firstErrMsg) firstErrMsg = msg;
                            this._lastFetchHadError = true;
                            this._lastFetchErrMsg = firstErrMsg;
                            return [];
                        }
                    }
                }
            }

            // 3. Fyers / Datafeed bypass fetch — tries fine TF first and preserves API error state
            const symInfo = this._buildReplaySymInfo(clean);
            if (window.Datafeed && typeof window.Datafeed.getBars === 'function' && (window.FyersAPI?.token || !isAtChartTf)) {
                const tryTfs = isIndian ? candidateTfs : [effSec < 60 ? '1' : effTf, String(this.chartRes || '60')];
                for (const tf of Array.from(new Set(tryTfs))) {
                    const tfSec = Math.max(1, resolutionToSec(tf));
                    if (!isIndian && tfSec < 60) continue;
                    const winFrom = Math.max(0, fromSec - Math.round(tfSec));
                    const winTo = Math.min(nowSec, fromSec + Math.max(86400 * 5, tfSec * 800));
                    const { bars: fetched, hadError, errMsg } = await this._fetchDatafeedBarsWithRetry(symInfo, tf, winFrom, winTo, 800);
                    if (fetched.length > 0) {
                        const spanMs = Math.max(1000, tfSec * 1000);
                        const filtered = fetched.filter(b => b && (Number(b.time) + spanMs) > fromSec * 1000).sort((a, b) => a.time - b.time);
                        if (filtered.length > 0) {
                            this._lastFetchHadError = false;
                            this._lastFetchErrMsg = '';
                            this.sourceRes = tf;
                            return filtered;
                        }
                    }
                    if (hadError) {
                        if (/^\d*(S|T)$/i.test(String(tf || '')) && /invalid input|seconds/i.test(String(errMsg || ''))) continue;
                        this._lastFetchHadError = true;
                        this._lastFetchErrMsg = errMsg || firstErrMsg || 'History fetch error';
                        return [];
                    }
                }
            }

            // 4. Fallback to captured future chart bars ONLY if contiguous (or after proactive gap fill attempt)
            const symHistoryInvalid = Boolean(isIndian && window.FyersAPI?.isSymbolHistoryInvalid?.(this.symbol)?.invalid);
            if ((!this._lastFetchHadError && !firstErrMsg || symHistoryInvalid) && this._preloadedFutureChartBars && this._preloadedFutureChartBars.length > 0) {
                const spanMs = Math.max(1000, chartSec * 1000);
                const rem = this._preloadedFutureChartBars.filter(b => (Number(b.time) + spanMs) > fromSec * 1000);
                if (rem.length > 0) {
                    const firstRemSec = Math.floor(Number(rem[0].time) / 1000);
                    if (firstRemSec > fromSec + maxPreloadJumpSec && !symHistoryInvalid) {
                        const gf = await this._fillReplayGapIfNeeded(clean, fromSec, firstRemSec, this.chartRes || '1');
                        if (gf && gf.bars.length > 0) {
                            this._lastFetchHadError = false; this._lastFetchErrMsg = ''; this.sourceRes = String(this.chartRes);
                            const seenT = new Set(gf.bars.map(b => Number(b.time)));
                            return gf.bars.concat(rem.filter(b => !seenT.has(Number(b.time)))).sort((a, b) => Number(a.time) - Number(b.time));
                        }
                        if (gf && gf.hadError) {
                            this._reportReplayDataGap(fromSec, firstRemSec, gf.errMsg || 'API failed to fill gap');
                            this._lastFetchHadError = true; this._lastFetchErrMsg = gf.errMsg || 'Gap-fill failed';
                            return [];
                        }
                    }
                    this._lastFetchHadError = false;
                    this._lastFetchErrMsg = '';
                    this.sourceRes = String(this.chartRes);
                    return rem;
                }
            }
            if (symHistoryInvalid) {
                this._lastFetchHadError = false;
                this._lastFetchErrMsg = '';
                return [];
            }

            if (window.Datafeed && typeof window.Datafeed.getBars === 'function') {
                const tf = String(this.chartRes || '60');
                const tfSec = Math.max(1, resolutionToSec(tf));
                const winTo = Math.min(nowSec, fromSec + Math.max(86400 * 5, tfSec * 800));
                const { bars: fetched, hadError, errMsg } = await this._fetchDatafeedBarsWithRetry(symInfo, tf, Math.max(0, fromSec - tfSec), winTo, 800);
                if (fetched.length > 0) {
                    const spanMs = Math.max(1000, tfSec * 1000);
                    const filtered = fetched.filter(b => b && (Number(b.time) + spanMs) > fromSec * 1000).sort((a, b) => a.time - b.time);
                    if (filtered.length > 0) {
                        this._lastFetchHadError = false;
                        this._lastFetchErrMsg = '';
                        this.sourceRes = tf;
                        return filtered;
                    }
                }
                if (hadError || firstErrMsg) {
                    this._lastFetchHadError = true;
                    this._lastFetchErrMsg = errMsg || firstErrMsg || 'History fetch error';
                }
            } else if (firstErrMsg) {
                this._lastFetchHadError = true;
                this._lastFetchErrMsg = firstErrMsg;
            }
            return [];
        }

        play() {
            if (!this.active) { this.startSelectBar(); return; }
            if (this.playing) return;
            this._pausedOnDataGap = null;
            this._lastFetchHadError = false;
            this._lastFetchErrMsg = '';
            this._playPosLockUntil = Date.now() + 2500;
            const { doc } = this._getChartAndIframe();
            if (doc) this._bindKeyboardShortcuts(doc);
            this.playing = true;
            this._bindScrollPauseListeners();
            this._renderBar();
            let lastStepMs = performance.now();
            let accumSteps = 0;
            const scheduleNext = (delayOverride = null) => {
                if (!this.playing || !this.active) return;
                const plan = this._getEffectivePlaybackPlan();
                const effRate = Math.max(MIN_REPLAY_SPEED, Number(plan.effectiveRate || 1));
                const isHighSpeed = effRate > 25;
                const targetDelay = delayOverride != null ? delayOverride : (isHighSpeed ? 33 : plan.intervalMs);
                this._playTimer = setTimeout(async () => {
                    if (!this.playing || !this.active) return;
                    if (this.subscribers.size === 0) await this._waitForSubscriber(1500);
                    const frameStart = performance.now();
                    const planNow = this._getEffectivePlaybackPlan();
                    const rateNow = Math.max(MIN_REPLAY_SPEED, Number(planNow.effectiveRate || 1));
                    let batch = 1;
                    if (rateNow > 25) {
                        const dtSec = Math.min(0.10, Math.max(0.012, (frameStart - lastStepMs) / 1000));
                        lastStepMs = frameStart;
                        accumSteps += dtSec * rateNow;
                        batch = Math.max(1, Math.min(350, Math.floor(accumSteps)));
                        accumSteps = Math.max(0, accumSteps - batch);
                        if (this._queue.length > 0 && batch > this._queue.length) batch = this._queue.length;
                    } else {
                        lastStepMs = frameStart;
                        accumSteps = 0;
                    }
                    const { minBuf } = this._getQueueTargets(planNow);
                    if (this._queue.length > 0 && this._queue.length < minBuf && !this._lastFetchHadError && !this._prefetchPromise) {
                        this._prefetchQueue();
                    }
                    await this.advanceSteps(batch);
                    if (!this.playing || !this.active) return;
                    const { minBuf: minBufAfter } = this._getQueueTargets(planNow);
                    if (this._queue.length < minBufAfter && !this._lastFetchHadError && !this._prefetchPromise) {
                        this._prefetchQueue();
                    }
                    const spentMs = performance.now() - frameStart;
                    const restMs = rateNow > 25 ? Math.max(14, 33 - spentMs) : Math.max(10, planNow.intervalMs - spentMs);
                    scheduleNext(restMs);
                }, targetDelay);
            };
            scheduleNext();
        }

        pause(reason = 'user') {
            this._playPosLockUntil = Date.now() + 2500;
            const wasPlaying = this.playing;
            this.playing = false;
            this._lastPauseReason = String(reason || 'user');
            this._unbindScrollPauseListeners();
            if (this._playTimer) { clearTimeout(this._playTimer); this._playTimer = null; }
            if (wasPlaying && this.active && this.cutoffSec > 0) {
                if (window.PaperTrading && typeof window.PaperTrading.saveReplayCursor === 'function') {
                    window.PaperTrading.saveReplayCursor(this.cutoffSec, this.symbol, this.chartRes);
                }
                this._persistTabReplaySession();
                if (window.PaperTrading?.isTimeTravelling?.(this.symbol)) {
                    window.TradeUIInstance?.renderOnChartWidget?.();
                    if (window.TVBrokerPanel?.activeBroker === 'paper') {
                        window.TVBrokerPanel.renderOrPatch?.('paper', false);
                    }
                }
            }
            this._renderBar();
        }

        togglePlay() {
            if (this.playing) this.pause();
            else this.play();
        }

        _computeSafeAnchorOffsetMs(bars, res, stepMs, fallbackMs = 0) {
            const times = [];
            if (Array.isArray(bars)) {
                for (let i = Math.max(0, bars.length - 80); i < bars.length; i++) {
                    const raw = bars[i] && (Array.isArray(bars[i].value) ? bars[i].value[0] : bars[i].time);
                    const n = Number(raw || 0);
                    if (n > 0) times.push(n > 1e12 ? n : n * 1000);
                }
            }
            const isInd = Boolean(window.__tvIsIndianSymbol?.(this.symbol) || /^(NSE|BSE|MCX|NFO|BFO|CDS):/i.test(String(this.symbol || '')));
            const defaultOff = (isInd && stepMs >= 3600000) ? (900000 % stepMs) : 0; // NSE opens 09:15 IST
            if (times.length >= 3) {
                const diffs = [];
                for (let i = 1; i < times.length; i++) { const d = times[i] - times[i - 1]; if (d > 0) diffs.push(d); }
                diffs.sort((a, b) => a - b);
                const medDiff = diffs.length ? diffs[Math.floor(diffs.length / 2)] : stepMs;
                if (medDiff < stepMs * 0.8) return defaultOff; // Base-TF finer bars (e.g. 1m inside 5m chart)
                const counts = new Map();
                for (const t of times) { const o = ((t % stepMs) + stepMs) % stepMs; counts.set(o, (counts.get(o) || 0) + 1); }
                let bestO = defaultOff, bestC = -1;
                for (const [o, c] of counts.entries()) { if (c > bestC) { bestC = c; bestO = o; } }
                return bestO;
            }
            return fallbackMs > 0 && stepMs < 3600000 ? defaultOff : (fallbackMs > 0 ? (((fallbackMs % stepMs) + stepMs) % stepMs) : defaultOff);
        }

        _getAnchorOffsetMs(cleanSym, res) {
            const key = `${cleanSym}_${res}`;
            if (this._anchorOffsetByRes && this._anchorOffsetByRes.has(key)) return this._anchorOffsetByRes.get(key);
            const stepMs = resolutionToSec(res) * 1000;
            if (stepMs > 0 && stepMs < 86400000) {
                try {
                    const ui = window.TradeUIInstance, { chart } = this._getChartAndIframe();
                    const bl = ui && chart && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart)?.barsList : null;
                    if (bl && Array.isArray(bl._items) && bl._end > bl._start) {
                        const slice = bl._items.slice(Math.max(bl._start, bl._end - 80), bl._end);
                        const off = this._computeSafeAnchorOffsetMs(slice, res, stepMs, 0);
                        this._anchorOffsetByRes.set(key, off);
                        return off;
                    }
                } catch (_) {}
                const isInd = Boolean(window.__tvIsIndianSymbol?.(this.symbol) || /^(NSE|BSE|MCX|NFO|BFO|CDS):/i.test(String(this.symbol || '')));
                if (isInd && stepMs >= 3600000) return 900000 % stepMs;
            }
            return 0;
        }

        async _waitForSubscriber(maxMs = 2000) {
            const deadline = Date.now() + maxMs;
            while (this.active && this.subscribers.size === 0 && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 35));
            }
        }

        _getLiveSeriesBarState() {
            try {
                const ui = window.TradeUIInstance;
                const { chart } = this._getChartAndIframe();
                const bl = ui && chart && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart)?.barsList : null;
                const size = bl && typeof bl.size === 'function' ? bl.size() : 0;
                const lastVal = (bl && Array.isArray(bl._items) && bl._end > bl._start) ? bl._items[bl._end - 1]?.value : null;
                const lastT = Array.isArray(lastVal) ? Number(lastVal[0] || 0) : 0;
                return { size, lastSec: lastT > 1e12 ? Math.floor(lastT / 1000) : Math.floor(lastT) };
            } catch (_) {
                return { size: 0, lastSec: 0 };
            }
        }

        async stepBackOneChartBar(opts = {}) {
            if (!this.active) { this.startSelectBar(); return false; }
            this.pause();
            const { chart } = this._getChartAndIframe();
            const ui = window.TradeUIInstance;
            const cutMs = Number(this.cutoffSec || 0) * 1000;
            const barSec = Math.max(1, resolutionToSec(this.chartRes || '60'));

            // Merge live rendered series bars with _preloadedAllChartBars so backward/forward never drops candles
            const byTimeMs = new Map();
            if (Array.isArray(this._preloadedAllChartBars)) {
                for (const b of this._preloadedAllChartBars) {
                    if (b && Number(b.time) > 0) {
                        const tMs = Number(b.time) > 1e12 ? Number(b.time) : Number(b.time) * 1000;
                        byTimeMs.set(tMs, { ...b, time: tMs });
                    }
                }
            }
            try {
                const coll = ui && chart && ui._getChartActiveBarsCollection ? ui._getChartActiveBarsCollection(chart) : null;
                const bl = coll && coll.barsList;
                if (bl && Array.isArray(bl._items) && bl._end > bl._start) {
                    for (let idx = bl._start; idx < bl._end; idx++) {
                        const v = bl._items[idx]?.value;
                        if (Array.isArray(v) && v.length >= 5) {
                            const tRaw = Number(v[0]);
                            const tMs = tRaw > 1e12 ? tRaw : tRaw * 1000;
                            if (tMs > 0) {
                                byTimeMs.set(tMs, { time: tMs, open: Number(v[1]), high: Number(v[2]), low: Number(v[3]), close: Number(v[4]), volume: Number(v[5] || 1) });
                            }
                        }
                    }
                }
            } catch (_) {}

            const allSorted = Array.from(byTimeMs.values()).sort((a, b) => a.time - b.time);
            if (allSorted.length > 0 && (!this._preloadedAllRes || String(this._preloadedAllRes) === String(this.chartRes))) {
                this._preloadedAllChartBars = allSorted;
                this._preloadedAllRes = String(this.chartRes || '');
            }

            const off = this._getAnchorOffsetMs(cleanSymName(this.symbol), this.chartRes);
            const curBucket = bucketStartMs(Number(this.cutoffSec || 0) * 1000, this.chartRes, off);
            const pastSecs = allSorted
                .map(b => Math.floor(b.time / 1000))
                .filter(s => s > 0 && s <= Number(this.cutoffSec || 0));

            // Pick the latest bar in N earlier candle buckets (default 1) so Forward/Backward stay symmetric
            const barsCount = Math.max(1, Math.min(24, Math.floor(Number(opts?.barsCount || 1))));
            let prevSec = 0;
            let lastBucket = curBucket;
            let bucketsMoved = 0;
            for (let i = pastSecs.length - 1; i >= 0; i--) {
                const s = pastSecs[i];
                if (s >= Number(this.cutoffSec || 0)) continue;
                const sb = bucketStartMs(s * 1000, this.chartRes, off);
                if (sb < lastBucket) {
                    lastBucket = sb;
                    prevSec = s;
                    bucketsMoved++;
                    if (bucketsMoved >= barsCount) break;
                }
            }
            if (!(prevSec > 0) && pastSecs.length >= 2) {
                const candidate = pastSecs[Math.max(0, pastSecs.length - 1 - barsCount)];
                if (candidate > 0 && candidate < Number(this.cutoffSec || 0)) prevSec = candidate;
            }
            if (!(prevSec > 0) || prevSec >= Number(this.cutoffSec)) {
                window.FyersAPI?.showToast?.('Reached earliest available Replay bar', 'info');
                return false;
            }

            let preservedVr = null;
            if (this.keepViewport) {
                const vr = this._captureViewportSnapshot(chart);
                if (vr) {
                    if (prevSec >= vr.from + barSec) {
                        preservedVr = vr;
                    } else {
                        const span = Math.max(barSec * 20, vr.to - vr.from);
                        const newFrom = Math.max(0, prevSec - Math.min(span * 0.35, barSec * 12));
                        preservedVr = { from: newFrom, to: newFrom + span };
                    }
                }
            }

            const ok = await this.jumpToTimestamp(prevSec, !this.keepViewport, undefined, {
                preserveViewport: Boolean(this.keepViewport && preservedVr),
                preservedViewportRange: preservedVr,
                autoKeepFuture: true,
                deferPrefetch: Boolean(opts && opts.fromHold),
                deferPersist: Boolean(opts && opts.fromHold)
            });
            return Boolean(ok);
        }

        async stepOneChartBar(barsCount = 1, opts = {}) {
            if (!this.active) { this.startSelectBar(); return false; }
            const fromHold = Boolean(opts && opts.fromHold);
            if (this.playing) this.pause();
            if (!fromHold && this.subscribers.size === 0) await this._waitForSubscriber(200);
            if (this._queue.length === 0) await this._prefetchQueue();
            if (!this._queue.length) {
                window.FyersAPI?.showToast?.(
                    this._lastFetchHadError ? `Server error fetching Replay bars (${this._lastFetchErrMsg || 'retry'})` : 'Reached latest available historical bar',
                    this._lastFetchHadError ? 'warning' : 'info'
                );
                return false;
            }
            const targetMoves = Math.max(1, Math.min(80, Math.floor(Number(barsCount || 1))));
            if (!fromHold || targetMoves === 1) {
                const beforeState = this._getLiveSeriesBarState();
                const off = this._getAnchorOffsetMs(cleanSymName(this.symbol), this.chartRes);
                // Step across closed-session gaps / sub-bars until at least N visible candle buckets advance
                for (let attempt = 0; attempt < 96 && this._queue.length > 0; attempt++) {
                    const curBucket = bucketStartMs(this.cutoffSec * 1000, this.chartRes, off);
                    let lastTargetBkt = null;
                    let distinctBkts = 0;
                    let count = 0;
                    while (count < this._queue.length) {
                        const bkt = bucketStartMs(this._queue[count].time, this.chartRes, off);
                        if (lastTargetBkt === null) {
                            if (bkt > curBucket) {
                                lastTargetBkt = bkt;
                                distinctBkts = 1;
                            }
                        } else if (bkt > lastTargetBkt) {
                            if (distinctBkts >= targetMoves) break;
                            lastTargetBkt = bkt;
                            distinctBkts++;
                        }
                        count++;
                    }
                    await this.advanceSteps(Math.max(1, count), { fromHold });
                    if (lastTargetBkt !== null && distinctBkts >= targetMoves) break;
                    if (!fromHold && targetMoves === 1) await new Promise(r => setTimeout(r, 8));
                    const afterState = this._getLiveSeriesBarState();
                    if (!beforeState.size || afterState.size > beforeState.size || afterState.lastSec > beforeState.lastSec) break;
                    if (this._queue.length === 0) await this._prefetchQueue();
                }
                return true;
            }
            const off = this._getAnchorOffsetMs(cleanSymName(this.symbol), this.chartRes);
            const curBucket = bucketStartMs(this.cutoffSec * 1000, this.chartRes, off);
            let lastTargetBkt = null;
            let distinctBkts = 0;
            let count = 0;
            while (count < this._queue.length) {
                const bkt = bucketStartMs(this._queue[count].time, this.chartRes, off);
                if (lastTargetBkt === null) {
                    if (bkt > curBucket) {
                        lastTargetBkt = bkt;
                        distinctBkts = 1;
                    }
                } else if (bkt > lastTargetBkt) {
                    if (distinctBkts >= targetMoves) break;
                    lastTargetBkt = bkt;
                    distinctBkts++;
                }
                count++;
            }
            await this.advanceSteps(Math.max(1, count), { fromHold: true });
            return true;
        }

        _getStepHoldPaceRate(dir, repeatElapsedMs = 0) {
            return calcStepHoldPaceRate(dir, repeatElapsedMs, this.getHoldSpeedDefaults());
        }

        _getStepHoldIntervalMs(dir, repeatElapsedMs = 0) {
            return calcStepHoldIntervalMs(dir, repeatElapsedMs, this.getHoldSpeedDefaults());
        }

        _stopStepHold() {
            const wasDir = this._stepHoldDir;
            this._stepHoldGen = (this._stepHoldGen || 0) + 1;
            this._stepHoldDir = '';
            this._stepHoldSource = '';
            if (this._stepHoldTimer) {
                clearTimeout(this._stepHoldTimer);
                this._stepHoldTimer = null;
            }
            if (this._holdPointerCapture) {
                try {
                    const { btn, id } = this._holdPointerCapture;
                    if (btn && id != null && typeof btn.releasePointerCapture === 'function' && btn.hasPointerCapture?.(id)) {
                        btn.releasePointerCapture(id);
                    }
                } catch (_) {}
                this._holdPointerCapture = null;
            }
            if (this._stepHoldSkipClickDir) {
                this._stepHoldSkipClickUntil = Date.now() + 260;
            }
            if (this._barEl) {
                this._barEl.querySelector('#tv-rp-step-back')?.classList.remove('tv-rp-hold');
                this._barEl.querySelector('#tv-rp-step')?.classList.remove('tv-rp-hold');
            }
            if (wasDir && this.active && this.cutoffSec > 0) {
                if (window.PaperTrading && typeof window.PaperTrading.saveReplayCursor === 'function') {
                    window.PaperTrading.saveReplayCursor(this.cutoffSec, this.symbol, this.chartRes);
                }
                this._persistTabReplaySession();
                if (wasDir === 'back' && this._queue.length === 0) this._prefetchQueue();
                if (window.PaperTrading?.isTimeTravelling?.(this.symbol)) {
                    window.TradeUIInstance?.renderOnChartWidget?.();
                    if (window.TVBrokerPanel?.activeBroker === 'paper') {
                        window.TVBrokerPanel.renderOrPatch?.('paper', false);
                    }
                }
                this._renderBar();
            }
        }

        _bindGlobalHoldRelease() {
            if (this._globalHoldReleaseBound) return;
            this._globalHoldReleaseBound = true;
            const stop = () => { if (this._stepHoldDir) this._stopStepHold(); };
            const stopOnWindowBlur = (e) => {
                // Capture-phase blur catches unrelated child element blurs across the DOM; only stop if the browser window itself blurs
                if (!this._stepHoldDir) return;
                if (e && e.target !== window) return;
                if (document.activeElement && document.activeElement.tagName === 'IFRAME' && !document.hidden) return;
                this._stopStepHold();
            };
            const stopOnVis = () => {
                if (document.hidden && this._stepHoldDir) this._stopStepHold();
            };
            window.addEventListener('pointerup', stop, true);
            window.addEventListener('pointercancel', stop, true);
            window.addEventListener('blur', stopOnWindowBlur);
            document.addEventListener('visibilitychange', stopOnVis, true);
        }

        _startStepHold(dir, source = 'btn', btnEl = null, pointerId = null) {
            if (!this.active) {
                if (dir === 'fwd' || dir === 'back') this.startSelectBar();
                return;
            }
            this._bindGlobalHoldRelease();
            this._stopStepHold();
            if (btnEl && pointerId != null && typeof btnEl.setPointerCapture === 'function') {
                try {
                    btnEl.setPointerCapture(pointerId);
                    this._holdPointerCapture = { btn: btnEl, id: pointerId };
                } catch (_) {}
            }
            const gen = ++this._stepHoldGen;
            this._stepHoldDir = dir;
            this._stepHoldSource = source;
            if (btnEl && btnEl.classList) btnEl.classList.add('tv-rp-hold');

            const runOne = async (fromHold, barsCount = 1) => {
                if (this._stepHoldInFlight) return null;
                this._stepHoldInFlight = true;
                try {
                    if (!this.active) return false;
                    if (dir === 'fwd') {
                        return await this.stepOneChartBar(barsCount, { fromHold });
                    }
                    const ok = await this.stepBackOneChartBar({ fromHold, barsCount });
                    if (!ok) return false;
                    if (fromHold && barsCount === 1) {
                        const settleEnd = Date.now() + 45;
                        while (Date.now() < settleEnd && this._stepHoldGen === gen && this.active) {
                            const st = this._getLiveSeriesBarState();
                            if (st.lastSec > 0 && st.lastSec <= Number(this.cutoffSec || 0)) break;
                            await new Promise(r => setTimeout(r, 14));
                        }
                    }
                    return true;
                } finally {
                    this._stepHoldInFlight = false;
                    if (!this._stepHoldDir && this.active) {
                        this._renderBar();
                    }
                }
            };

            runOne(true, 1);

            let repeatOriginMs = 0;
            let lastFrameMs = 0;
            let holdAccum = 0;
            const tickRepeat = async () => {
                if (this._stepHoldGen !== gen || !this.active) { this._stopStepHold(); return; }
                if (document.getElementById('tv-replay-rewind-modal') || document.getElementById('tv-replay-date-modal')) {
                    this._stopStepHold();
                    return;
                }
                const iterStart = performance.now();
                if (!repeatOriginMs) {
                    repeatOriginMs = iterStart;
                    lastFrameMs = iterStart;
                }
                while (this._stepHoldInFlight && this._stepHoldGen === gen) {
                    await new Promise(r => setTimeout(r, 10));
                }
                if (this._stepHoldGen !== gen || !this.active) return;

                const frameNow = performance.now();
                const elapsed = frameNow - repeatOriginMs;
                const targetRate = this._getStepHoldPaceRate(dir, elapsed);
                const rawTargetGap = Math.round(1000 / Math.max(1, targetRate));
                let barsCount = 1;
                if (rawTargetGap < 45) {
                    const dtMs = Math.min(180, Math.max(12, frameNow - lastFrameMs));
                    holdAccum += (dtMs * targetRate) / 1000;
                    barsCount = Math.max(1, Math.min(dir === 'back' ? 24 : 48, Math.floor(holdAccum)));
                    holdAccum = Math.max(0, holdAccum - barsCount);
                } else {
                    holdAccum = 0;
                }
                lastFrameMs = frameNow;

                if (dir === 'fwd' && this._queue.length < Math.max(240, Math.ceil(targetRate * 2)) && !this._lastFetchHadError && !this._prefetchPromise) {
                    this._prefetchQueue();
                }

                const ok = await runOne(true, barsCount);
                if (this._stepHoldGen !== gen || ok === false) {
                    this._stopStepHold();
                    return;
                }
                if (dir === 'fwd' && this._queue.length < Math.max(240, Math.ceil(targetRate * 2)) && !this._lastFetchHadError && !this._prefetchPromise) {
                    this._prefetchQueue();
                }
                const targetGap = rawTargetGap < 45 ? 25 : rawTargetGap;
                const spent = performance.now() - iterStart;
                const nextDelay = Math.max(10, Math.round(targetGap - spent));
                this._stepHoldTimer = setTimeout(tickRepeat, nextDelay);
            };

            // Initial press pause (~280ms) ensures short single-clicks move exact 1 bar cleanly before accelerating at 1 b/s
            this._stepHoldTimer = setTimeout(tickRepeat, 280);
        }

        async advanceSteps(n = 1, opts = {}) {
            if (!this.active) return;
            if (this._queue.length === 0) await this._prefetchQueue();
            if (!this._queue.length) {
                const hadErr = Boolean(this._lastFetchHadError);
                const errMsg = String(this._lastFetchErrMsg || 'API fetch error').trim();
                const atTime = this.cutoffSec > 0 ? fmtIstClock(this.cutoffSec * 1000) : '';
                if (hadErr) {
                    this._pausedOnDataGap = { cutoffSec: this.cutoffSec, errMsg, timeIst: atTime };
                }
                this.pause();
                window.FyersAPI?.showToast?.(
                    hadErr
                        ? `⚠️ Replay paused${atTime ? ` at ${atTime}` : ''} — mid-range data fetch failed (${errMsg}). Click Play to retry.`
                        : 'Reached end of historical replay data',
                    hadErr ? 'warning' : 'info'
                );
                return;
            }
            let count = Math.min(n, this._queue.length);
            const tCtx = this._tradeReplayCtx;
            if (tCtx && !tCtx.completed && tCtx.endSec > 0) {
                for (let k = 0; k < count; k++) {
                    const barSec = Math.floor(Number(this._queue[k].time) / 1000);
                    if (barSec >= tCtx.endSec) {
                        count = k + 1;
                        break;
                    }
                }
            }
            const pt = window.PaperTrading;
            const ui = window.TradeUIInstance;
            const hasQueued = Boolean(pt && typeof pt.processQueuedActionsUpTo === 'function' && pt.getQueuedFutureOrders?.(this.symbol)?.length > 0);
            const hasActivePaper = Boolean(pt && typeof pt.onPriceTick === 'function' && (
                (typeof pt.getPositionsForChart === 'function' ? pt.getPositionsForChart(this.symbol)?.length : pt.getPositions?.()?.length)
                || (typeof pt.getOrdersForChart === 'function' ? pt.getOrdersForChart(this.symbol)?.length : pt.getOrders?.()?.length)
            ));
            const spreadSamplePx = Number(this._queue[count - 1]?.close || 0);
            const sharedSpread = (ui && typeof ui._computeSyntheticSpread === 'function' && spreadSamplePx > 0)
                ? ui._computeSyntheticSpread(spreadSamplePx, this.symbol)
                : 0.0;
            const isInd = Boolean(ui && typeof ui._isIndianSymbol === 'function' && ui._isIndianSymbol(this.symbol));
            const batchMeta = { ui, pt, hasQueued, hasActivePaper, spread: sharedSpread, isInd };

            const slice = this._queue.splice(0, count);
            for (let i = 0; i < slice.length; i++) {
                this._applyReplayBar(slice[i], i === slice.length - 1, batchMeta);
            }

            const nowMs = Date.now();
            const isPlaying = Boolean(this.playing);
            const isFastStream = isPlaying || Boolean(opts && opts.fromHold);
            if (!isFastStream || (nowMs - (this._lastPlayPersistAt || 0)) >= 400) {
                this._lastPlayPersistAt = nowMs;
                if (pt && typeof pt.saveReplayCursor === 'function') {
                    pt.saveReplayCursor(this.cutoffSec, this.symbol, this.chartRes);
                }
                this._persistTabReplaySession();
            }
            if (tCtx) {
                const hitEndNow = !tCtx.completed && tCtx.endSec > 0 && this.cutoffSec >= tCtx.endSec;
                if (hitEndNow) tCtx.completed = true;
                this._syncTradeReplayVisuals();
                if (hitEndNow) {
                    this.pause();
                    window.FyersAPI?.showToast?.('Trade replay finished — paused at exit', 'info');
                    return;
                }
            }
            if (isFastStream) {
                this._syncPlayingTickUi();
            } else {
                if (pt?.isTimeTravelling?.(this.symbol)) {
                    ui?.renderOnChartWidget?.();
                    if (window.TVBrokerPanel?.activeBroker === 'paper') {
                        window.TVBrokerPanel.renderOrPatch?.('paper', false);
                    }
                    if (this.openMenu === 'time_travel') {
                        const ttAnchor = this._barEl?.querySelector('#tv-rp-tt-btn');
                        if (ttAnchor) this._openPopoverMenu('time_travel', ttAnchor);
                    }
                }
                this._renderBar();
            }
        }

        _syncPlayingTickUi() {
            if (!this._barEl || !this.panelOpen) return;
            const nowMs = Date.now();
            if ((nowMs - (this._lastPlayUiTickAt || 0)) < 70) return;
            this._lastPlayUiTickAt = nowMs;
            const isMobile = (window.innerWidth || 1200) <= 680;
            const clkEl = this._barEl.querySelector('#tv-rp-clock');
            if (clkEl && this.active && !isMobile) {
                const effSec = resolutionToSec(this._getEffectiveStepTf());
                const nextTxt = fmtIstClock(this.cutoffSec * 1000, effSec < 60);
                if (clkEl.textContent !== nextTxt) clkEl.textContent = nextTxt;
            }
            if ((nowMs - (this._lastPlayTtUiAt || 0)) >= 400) {
                this._lastPlayTtUiAt = nowMs;
                const pt = window.PaperTrading;
                if (pt?.isTimeTravelling?.(this.symbol)) {
                    window.TradeUIInstance?.renderOnChartWidget?.();
                    if (window.TVBrokerPanel?.activeBroker === 'paper') {
                        window.TVBrokerPanel.renderOrPatch?.('paper', false);
                    }
                    const ttBtn = this._barEl.querySelector('#tv-rp-tt-btn');
                    const ttQueue = pt.getQueuedFutureOrders?.(this.symbol) || [];
                    if (ttBtn && ttQueue.length > 0) {
                        const nextEta = this.getQueuedActionEta(ttQueue[0].ts, this.symbol);
                        const nextTtTxt = isMobile
                            ? `⏳${ttQueue.length}·${nextEta.barsShort}`
                            : `⏳ ${ttQueue.length} Queued · ${nextEta.barsShort} (${nextEta.dhmText})`;
                        if (ttBtn.textContent !== nextTtTxt) ttBtn.textContent = nextTtTxt;
                    }
                }
            }
        }

        _applyReplayBar(srcBar, isBatchTail = true, batchMeta = null) {
            const barMs = Number(srcBar.time);
            this.cutoffSec = Math.floor(barMs / 1000);
            if (isBatchTail) this._markProgrammaticChartScroll(400);
            const ui = batchMeta ? batchMeta.ui : window.TradeUIInstance;
            const pt = batchMeta ? batchMeta.pt : window.PaperTrading;
            const hasQueued = batchMeta ? batchMeta.hasQueued : Boolean(pt && typeof pt.processQueuedActionsUpTo === 'function');
            const hasActivePaper = batchMeta ? batchMeta.hasActivePaper : Boolean(pt && typeof pt.onPriceTick === 'function');
            const isInd = batchMeta ? batchMeta.isInd : Boolean(ui && typeof ui._isIndianSymbol === 'function' && ui._isIndianSymbol(this.symbol));
            const dec = isInd ? 2 : 5;
            const spread = batchMeta ? batchMeta.spread : ((ui && typeof ui._computeSyntheticSpread === 'function')
                ? ui._computeSyntheticSpread(Number(srcBar.close), this.symbol)
                : 0.0);

            if (hasQueued && pt && typeof pt.processQueuedActionsUpTo === 'function') {
                const openPx = Number(srcBar.open ?? srcBar.close ?? 0);
                if (openPx > 0 && ui && typeof ui.onLivePriceUpdate === 'function' && cleanSymName(ui.currentSymbol) === cleanSymName(this.symbol)) {
                    ui.onLivePriceUpdate(openPx, this.symbol, openPx, Number((openPx + spread).toFixed(dec)), { _fromReplay: true });
                }
                pt.processQueuedActionsUpTo(this.symbol, barMs, openPx);
            }

            if (pt && typeof pt.onPriceTick === 'function' && (isBatchTail || hasActivePaper)) {
                const isUp = Number(srcBar.close) >= Number(srcBar.open);
                const pts = (this.intrabarTicks && (isBatchTail || hasActivePaper))
                    ? (isUp ? [srcBar.open, srcBar.low, srcBar.high, srcBar.close] : [srcBar.open, srcBar.high, srcBar.low, srcBar.close])
                    : [srcBar.close];
                for (let j = 0; j < pts.length; j++) {
                    const numPx = Number(pts[j]);
                    const askPx = Number((numPx + spread).toFixed(dec));
                    pt.onPriceTick(this.symbol, numPx, askPx, barMs);
                }
            }

            if (isBatchTail && ui && typeof ui.onLivePriceUpdate === 'function') {
                const c = Number(srcBar.close);
                ui.onLivePriceUpdate(c, this.symbol, c, Number((c + spread).toFixed(dec)), { _fromReplay: true });
            }

            if (this._pendingChartReset || this._resetChartTimer) return;
            const liveSerState = this._getLiveSeriesBarState();
            for (const sub of this.subscribers.values()) {
                if (!sub || typeof sub.onRealtimeCallback !== 'function') continue;
                const clean = cleanSymName(sub.symbolInfo?.name || this.symbol);
                const res = String(sub.resolution || this.chartRes);
                const key = `${clean}_${res}`;
                const off = this._getAnchorOffsetMs(clean, res);
                const bTime = bucketStartMs(barMs, res, off);
                if (liveSerState.lastSec > 0 && Math.floor(bTime / 1000) < liveSerState.lastSec) continue;
                const prev = this._lastDeliveredBarByRes.get(key);
                if (prev && bTime < prev.time) continue;
                const bucketChanged = Boolean(prev && prev.time !== bTime);
                let outBar;
                if (prev && prev.time === bTime) {
                    if (prev._lastSrcMs && barMs <= prev._lastSrcMs) continue;
                    outBar = {
                        time: bTime,
                        open: prev.open,
                        high: Math.max(prev.high, Number(srcBar.high)),
                        low: Math.min(prev.low, Number(srcBar.low)),
                        close: Number(srcBar.close),
                        volume: Number(prev.volume || 0) + Number(srcBar.volume || 0),
                        _lastSrcMs: barMs
                    };
                } else {
                    outBar = {
                        time: bTime,
                        open: Number(srcBar.open),
                        high: Number(srcBar.high),
                        low: Number(srcBar.low),
                        close: Number(srcBar.close),
                        volume: Number(srcBar.volume || 1),
                        _lastSrcMs: barMs
                    };
                }
                if (bucketChanged && prev) {
                    try { sub.onRealtimeCallback(prev); } catch (_) {}
                    try { window.dispatchEvent(new CustomEvent('tv_bar_replay_bar', { detail: { bar: prev, closed: true, symbol: sub?.symbolInfo?.name || '', resolution: sub?.resolution || '' } })); } catch (_) {}
                }
                this._lastDeliveredBarByRes.set(key, outBar);
                if (isBatchTail || !prev) {
                    try { sub.onRealtimeCallback(outBar); } catch (_) {}
                    try { window.dispatchEvent(new CustomEvent('tv_bar_replay_bar', { detail: { bar: outBar, closed: false, symbol: sub?.symbolInfo?.name || '', resolution: sub?.resolution || '' } })); } catch (_) {}
                }
            }
        }

        // =========================================================
        // 4. Bottom Replay Bar & Dock Layout (Menus/Modals in features/replay/)
        // =========================================================
        _computeBarDockMetrics() {
            const isMobile = (window.innerWidth || 1200) <= 680;
            const minBottom = isMobile ? 42 : 44;
            const winH = window.innerHeight || 800;
            const dock = window.TVBottomDock;
            const dockBar = document.getElementById('tv-bottom-dock');
            if (dock && typeof dock.isFullscreen === 'boolean') {
                if (dock.isFullscreen) {
                    return { hiddenByFullscreen: true, bottomPx: minBottom, isMobile };
                }
                const dockOpen = Boolean(dock.isOpen);
                const rawH = dockBar ? Math.max(0, Math.round(winH - dockBar.getBoundingClientRect().top)) : 0;
                const dockH = dockOpen
                    ? (rawH > 0 ? rawH : Math.round(dock.height || 310))
                    : (dockBar && !dockBar.classList.contains('tv-dock-boot-hidden') ? Math.min(54, Math.max(36, rawH || 38)) : 0);
                if (dockH > Math.round(winH * 0.62)) {
                    return { hiddenByFullscreen: true, bottomPx: minBottom, isMobile };
                }
                const bottomPx = dockH > 0 ? Math.max(minBottom, dockH + 6) : minBottom;
                return { hiddenByFullscreen: false, bottomPx, isMobile };
            }
            if (!dockBar || dockBar.classList.contains('tv-dock-boot-hidden')) {
                return { hiddenByFullscreen: false, bottomPx: minBottom, isMobile };
            }
            const rect = dockBar.getBoundingClientRect();
            const isFs = dockBar.classList.contains('dock-fullscreen') || rect.top <= 48;
            const isOpen = dockBar.classList.contains('dock-open');
            const rawOff = Math.max(0, Math.round(winH - rect.top));
            if (isFs || rawOff > Math.round(winH * 0.62)) {
                return { hiddenByFullscreen: true, bottomPx: minBottom, isMobile };
            }
            const safeOff = isOpen ? rawOff : Math.min(54, rawOff);
            return { hiddenByFullscreen: false, bottomPx: safeOff > 0 ? Math.max(minBottom, safeOff + 6) : minBottom, isMobile };
        }

        _bindDockPositionObservers() {
            if (this._dockObsBound) return;
            this._dockObsBound = true;
            const syncPos = () => this._syncBarPosition();
            window.addEventListener('resize', syncPos, { passive: true });
            const attachToDock = () => {
                const dockBar = document.getElementById('tv-bottom-dock');
                if (!dockBar || this._dockElObserved === dockBar) return;
                this._dockElObserved = dockBar;
                if (typeof ResizeObserver === 'function') {
                    const ro = new ResizeObserver(syncPos);
                    ro.observe(dockBar);
                }
                if (typeof MutationObserver === 'function') {
                    const mo = new MutationObserver(syncPos);
                    mo.observe(dockBar, { attributes: true, attributeFilter: ['class', 'style'] });
                }
            };
            attachToDock();
            if (!this._dockElObserved) setTimeout(attachToDock, 400);
        }

        _syncNoticeHubClearance() {
            try {
                if (window.TVBottomDock && typeof window.TVBottomDock.syncLayout === 'function') {
                    window.TVBottomDock.syncLayout();
                    return;
                }
                const winH = window.innerHeight || 800;
                let minBot = 40;
                if (this._barEl && this.panelOpen && this._barEl.style.display !== 'none') {
                    const rpRect = this._barEl.getBoundingClientRect();
                    if (rpRect && rpRect.height > 0 && rpRect.top > 0) {
                        minBot = Math.max(minBot, Math.round(winH - rpRect.top) + 6);
                    }
                }
                ['tv-top-notice-hub', 'tv-back-notice-hub'].forEach((hid) => {
                    const hub = document.getElementById(hid);
                    if (hub) hub.style.bottom = `${minBot}px`;
                });
            } catch (_) {}
        }

        _syncBarPosition(skipNoticeSync = false) {
            if (!this._barEl || !this.panelOpen) return;
            const { hiddenByFullscreen, bottomPx, isMobile } = this._computeBarDockMetrics();
            if (hiddenByFullscreen) {
                this._hideBarTooltip();
                this._closeMenus();
                this._barEl.style.display = 'none';
                const nextSig = 'hidden';
                if (!skipNoticeSync && this._lastBarGeomSig !== nextSig) {
                    this._lastBarGeomSig = nextSig;
                    this._syncNoticeHubClearance();
                } else {
                    this._lastBarGeomSig = nextSig;
                }
                return;
            }
            if (this._barEl.style.display === 'none') {
                this._barEl.style.display = isMobile ? 'flex' : 'inline-flex';
            }
            this._barEl.style.bottom = bottomPx + 'px';
            if (!isMobile) {
                let off = Number(this._barAnchorOffsetPx || 0);
                if (off !== 0) {
                    const vw = window.innerWidth || 1200;
                    const barW = this._barEl.getBoundingClientRect().width || 0;
                    if (barW > 0) {
                        const minLeft = 8;
                        const maxLeft = Math.max(8, vw - barW - 8);
                        const baseLeft = (vw - barW) / 2;
                        const desiredLeft = Math.max(minLeft, Math.min(maxLeft, baseLeft + off));
                        off = Math.round((desiredLeft - baseLeft) * 10) / 10;
                        this._barAnchorOffsetPx = off;
                    }
                    this._barEl.style.left = `calc(50% + ${off}px)`;
                } else {
                    this._barEl.style.left = '50%';
                }
            }
            const nextSig = `vis_${bottomPx}`;
            if (!skipNoticeSync && this._lastBarGeomSig !== nextSig) {
                this._lastBarGeomSig = nextSig;
                this._syncNoticeHubClearance();
            } else {
                this._lastBarGeomSig = nextSig;
            }
        }

        _syncBarState() {
            if (!this._barEl || !this.panelOpen) return;
            if (!this._ptBound && window.PaperTrading && typeof window.PaperTrading.onUpdate === 'function') {
                this._ptBound = true;
                window.PaperTrading.onUpdate(() => {
                    if (this.panelOpen && this._barEl) this._syncBarState();
                });
            }
            const { isDark } = this.getTheme();
            const isMobile = (window.innerWidth || 1200) <= 680;
            const muted = '#787b86';
            const playBtn = this._barEl.querySelector('#tv-rp-play');
            const keepPlayPin = !isMobile && playBtn && (this._barPointerInside || Date.now() < (this._playPosLockUntil || 0));
            const playLeftBefore = keepPlayPin ? playBtn.getBoundingClientRect().left : 0;
            if (!isMobile && !keepPlayPin && this._barAnchorOffsetPx) {
                this._barAnchorOffsetPx = 0;
            }
            const sp = this._getCurrentSpeedMeta();
            const chartTfLabel = resolutionLabel(this.chartRes || '60');
            const ivLabel = this.updateInterval === 'auto' ? chartTfLabel : resolutionLabel(this.updateInterval);
            const sym = this.symbol || window.TradingEngine?.getActiveSymbol?.() || '';
            const pt = window.PaperTrading;
            const isPaper = Boolean(pt && pt.isTabPaperMode && pt.isTabPaperMode()) || Boolean(window.TradingEngine && window.TradingEngine.getActiveBrokerKey(sym) === 'paper');
            const repChk = (pt && typeof pt.canTradeReplay === 'function') ? pt.canTradeReplay() : { ok: true };
            const symChk = (pt && typeof pt.canTradeSymbol === 'function') ? pt.canTradeSymbol(sym) : { ok: true };
            const repAllowed = isPaper && Boolean(repChk && repChk.ok && symChk && symChk.ok);

            const paperBtn = this._barEl.querySelector('#tv-rp-paper-btn');
            if (paperBtn) {
                if (!pt) {
                    paperBtn.style.display = 'none';
                } else {
                    paperBtn.style.display = 'inline-flex';
                    paperBtn.classList.toggle('tv-rp-open', this.openMenu === 'paper_acc');
                    const curAcc = typeof pt.getAccountById === 'function' ? pt.getAccountById() : null;
                    if (isPaper) {
                        const rawName = (curAcc && curAcc.name) ? curAcc.name : 'Paper';
                        const shortName = rawName.length > (isMobile ? 9 : 13) ? rawName.slice(0, (isMobile ? 8 : 12)) + '…' : rawName;
                        paperBtn.style.color = repAllowed ? (isDark ? '#c4b5fd' : '#6d28d9') : '#f23645';
                        paperBtn.textContent = (isMobile ? (repAllowed ? `P·${shortName}` : 'FWD') : `Paper · ${shortName}`) + ' ▾';
                        paperBtn.setAttribute('data-tooltip', repAllowed
                            ? `Paper Replay (${rawName}) — click to switch account`
                            : `Paper blocked: ${(!repChk.ok ? repChk.reason : symChk.reason) || 'Check account criteria'}`);
                    } else {
                        paperBtn.style.color = isDark ? '#9ca3af' : '#4b5563';
                        paperBtn.textContent = (isMobile ? 'Paper' : 'Use Paper') + ' ▾';
                        paperBtn.setAttribute('data-tooltip', 'Switch into Paper Trading & select Replay account');
                    }
                }
            }

            const ttBtn = this._barEl.querySelector('#tv-rp-tt-btn');
            const ttQueue = (pt && typeof pt.getQueuedFutureOrders === 'function') ? pt.getQueuedFutureOrders(sym) : [];
            const isTimeTravellingNow = Boolean(this.active && isPaper && ttQueue.length > 0);
            if (ttBtn) {
                ttBtn.style.display = isTimeTravellingNow ? 'inline-flex' : 'none';
                if (isTimeTravellingNow) {
                    const nextEta = this.getQueuedActionEta(ttQueue[0].ts, sym);
                    ttBtn.classList.toggle('tv-rp-open', this.openMenu === 'time_travel');
                    ttBtn.textContent = isMobile
                        ? `⏳${ttQueue.length}·${nextEta.barsShort}`
                        : `⏳ ${ttQueue.length} Queued · ${nextEta.barsShort} (${nextEta.dhmText})`;
                    ttBtn.style.color = isDark ? '#fbbf24' : '#b45309';
                    ttBtn.style.background = isDark ? 'rgba(245,158,11,0.14)' : 'rgba(245,158,11,0.12)';
                    ttBtn.style.borderRadius = '5px';
                    ttBtn.style.fontVariantNumeric = 'tabular-nums';
                    ttBtn.setAttribute('data-tooltip', `Time-Travelling: ${ttQueue.length} queued · Next in ${nextEta.barsText} (${nextEta.dhmText}) — click to view/fast-forward`);
                }
            }
            if (this._barEl) {
                this._barEl.style.borderColor = isTimeTravellingNow ? '#f59e0b' : (isDark ? '#2a2e39' : '#e0e3eb');
            }

            const cutBtn = this._barEl.querySelector('#tv-rp-cut');
            if (cutBtn) cutBtn.classList.toggle('tv-rp-act', Boolean(this.selectingBar));
            const caretBtn = this._barEl.querySelector('#tv-rp-caret');
            if (caretBtn) {
                caretBtn.classList.toggle('tv-rp-open', this.openMenu === 'start_point');
                caretBtn.setAttribute('data-tooltip', `Select starting point · Maintain view: ${this.keepViewport ? 'ON' : 'OFF'} · Pause on scroll: ${this.pauseOnScroll ? 'ON' : 'OFF'}`);
            }

            if (playBtn) {
                playBtn.disabled = !this.active;
                playBtn.classList.toggle('tv-rp-act', Boolean(this.playing));
                playBtn.setAttribute('data-tooltip', this.playing ? 'Pause (Space)' : 'Play (Space)');
                const targetKind = this.playing ? 'pause' : 'play';
                if (playBtn.getAttribute('data-icon') !== targetKind) {
                    playBtn.setAttribute('data-icon', targetKind);
                    playBtn.innerHTML = this.playing ? SVG.pause : SVG.play;
                }
            }
            const hDefs = this.getHoldSpeedDefaults();
            const stepBackBtn = this._barEl.querySelector('#tv-rp-step-back');
            if (stepBackBtn) {
                stepBackBtn.disabled = !this.active;
                stepBackBtn.setAttribute('data-tooltip', `Back one candle · Hold up to ${hDefs.backMaxBps} b/s (Shift+Left)`);
            }
            const stepBtn = this._barEl.querySelector('#tv-rp-step');
            if (stepBtn) {
                stepBtn.disabled = !this.active;
                stepBtn.setAttribute('data-tooltip', `Forward · Hold up to ${hDefs.fwdMaxBps} b/s (Shift+Right)`);
            }

            const spdBtn = this._barEl.querySelector('#tv-rp-speed');
            if (spdBtn) {
                const plan = this._getEffectivePlaybackPlan();
                spdBtn.classList.toggle('tv-rp-open', this.openMenu === 'speed');
                spdBtn.classList.toggle('tv-rp-act', Boolean(this.autoTfPace));
                const iconPfx = this._paceMode === 'bar_pace' ? '🎯' : (this._paceMode === 'live_tick' ? '⚡' : '');
                const lbl = iconPfx ? `${iconPfx}${plan.effectiveRate}x` : sp.label;
                if (spdBtn.textContent !== lbl) spdBtn.textContent = lbl;
                if (this._paceMode === 'bar_pace') {
                    const barDurTxt = this._formatBarDuration(plan.secPerBar);
                    const effStepLbl = this.updateInterval === 'auto' ? '1 bar/step' : `${resolutionLabel(this.updateInterval)} step`;
                    spdBtn.setAttribute('data-tooltip', `Lock Bar Pace ON (${barDurTxt} · ${effStepLbl} · ${plan.effectiveRate} upd/s)`);
                } else if (this._paceMode === 'live_tick') {
                    spdBtn.setAttribute('data-tooltip', `Live Tick Pace ON (${plan.baseRate}x × ${plan.tfMult.toFixed(2)} = ${plan.effectiveRate} ticks/s)`);
                } else {
                    spdBtn.setAttribute('data-tooltip', `Replay speed (${sp.desc})`);
                }
            }
            const ctfBtn = this._barEl.querySelector('#tv-rp-charttf');
            if (ctfBtn) {
                ctfBtn.classList.toggle('tv-rp-open', this.openMenu === 'chart_tf');
                const ctfTxt = `${chartTfLabel} ▾`;
                if (ctfBtn.textContent !== ctfTxt) ctfBtn.textContent = ctfTxt;
                ctfBtn.setAttribute('data-tooltip', `Chart timeframe (${chartTfLabel})`);
            }
            const ivBtn = this._barEl.querySelector('#tv-rp-interval');
            if (ivBtn) {
                ivBtn.classList.toggle('tv-rp-open', this.openMenu === 'interval');
                if (ivBtn.textContent !== ivLabel) ivBtn.textContent = ivLabel;
                ivBtn.setAttribute('data-tooltip', `Step interval (${this.updateInterval === 'auto' ? `Auto (${chartTfLabel})` : ivLabel})`);
            }
            const rtBtn = this._barEl.querySelector('#tv-rp-realtime');
            if (rtBtn) rtBtn.disabled = !this.active;

            const clkEl = this._barEl.querySelector('#tv-rp-clock');
            if (clkEl) {
                const showClk = Boolean(this.active && !isMobile);
                clkEl.style.display = showClk ? 'inline-flex' : 'none';
                if (showClk) {
                    const hasGapPause = Boolean(this._pausedOnDataGap);
                    clkEl.style.color = hasGapPause ? '#f59e0b' : muted;
                    const effSec = resolutionToSec(this._getEffectiveStepTf());
                    clkEl.textContent = fmtIstClock(this.cutoffSec * 1000, effSec < 60);
                    clkEl.setAttribute('data-tooltip', hasGapPause
                        ? `Paused on mid-range API gap (${this._pausedOnDataGap.errMsg}) — click Play to retry`
                        : 'Jump to Date (IST)');
                }
            }
            this._bindDockPositionObservers();
            if (keepPlayPin && playLeftBefore > 0 && playBtn) {
                const playLeftAfter = playBtn.getBoundingClientRect().left;
                if (playLeftAfter > 0 && Math.abs(playLeftAfter - playLeftBefore) > 0.25) {
                    this._barAnchorOffsetPx = (this._barAnchorOffsetPx || 0) + (playLeftBefore - playLeftAfter);
                }
            }
            this._syncBarPosition();
        }

        _renderBar() {
            if (!this.panelOpen) {
                this._hideBarTooltip();
                if (this._barEl) this._barEl.style.display = 'none';
                if (this._lastBarGeomSig) {
                    this._lastBarGeomSig = '';
                    this._syncNoticeHubClearance();
                }
                return;
            }
            if (!this._barEl) {
                const el = document.createElement('div');
                el.id = 'tv-bar-replay-toolbar';
                document.body.appendChild(el);
                this._barEl = el;
            }
            this._bindBarTooltips();
            const { isDark } = this.getTheme();
            const isMobile = (window.innerWidth || 1200) <= 680;
            const bg = isDark ? '#131722' : '#ffffff';
            const border = isDark ? '#2a2e39' : '#e0e3eb';
            const fg = isDark ? '#d1d4dc' : '#131722';
            const muted = '#787b86';
            const hoverBg = isDark ? '#2a2e39' : '#f0f3fa';
            const activeBg = isDark ? '#2962ff' : '#f0f3fa';
            const activeCol = isDark ? '#ffffff' : '#2962ff';
            const openBg = isDark ? '#2a2e39' : '#e0e3eb';

            const { hiddenByFullscreen, bottomPx } = this._computeBarDockMetrics();

            this._barEl.style.cssText = isMobile
                ? `position:fixed;left:0;right:0;bottom:${bottomPx}px;z-index:100046;height:38px;display:${hiddenByFullscreen ? 'none' : 'flex'};align-items:center;justify-content:space-between;pointer-events:auto;background:${bg};color:${fg};border-top:1px solid ${border};border-bottom:1px solid ${border};box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif;transition:opacity .15s ease;`
                : `position:fixed;left:50%;transform:translateX(-50%);bottom:${bottomPx}px;z-index:100046;height:38px;max-width:calc(100vw - 24px);display:${hiddenByFullscreen ? 'none' : 'inline-flex'};align-items:center;pointer-events:auto;background:${bg};color:${fg};border:1px solid ${border};border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,0.16);padding:0 2px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif;transition:opacity .15s ease;`;

            const layoutSig = `${isDark ? 'd' : 'l'}_${isMobile ? 'm' : 'w'}_rp7`;
            if (this._barEl.__tvLayoutSig === layoutSig && this._barEl.querySelector('#tv-rp-step-back') && this._barEl.querySelector('#tv-rp-play')) {
                this._syncBarState();
                return;
            }
            this._barEl.__tvLayoutSig = layoutSig;

            this._barEl.innerHTML = `
                <style>
                    #tv-bar-replay-toolbar .tv-rp-scroll { display:flex;align-items:center;height:100%;overflow-x:auto;scrollbar-width:none;padding:0 2px;flex:1;pointer-events:auto; }
                    #tv-bar-replay-toolbar .tv-rp-scroll::-webkit-scrollbar { display:none; }
                    #tv-bar-replay-toolbar .tv-rp-div { width:1px;height:18px;background:${border};margin:0 4px;flex-shrink:0; }
                    #tv-bar-replay-toolbar .tv-rp-b {
                        all:unset;position:relative;z-index:0;box-sizing:border-box;height:100%;display:inline-flex;align-items:center;justify-content:center;
                        flex-shrink:0;pointer-events:auto;cursor:pointer;color:${fg};padding:0 7px;font-size:13px;font-weight:500;font-family:inherit;white-space:nowrap;
                        transition:background-color 60ms ease,opacity 60ms ease,color 60ms ease;
                    }
                    #tv-bar-replay-toolbar .tv-rp-b:before {
                        content:"";position:absolute;inset:2px;border-radius:6px;z-index:-1;pointer-events:none;transition:background-color 60ms ease;
                    }
                    #tv-bar-replay-toolbar .tv-rp-b:hover:not(:disabled):before { background-color:${hoverBg}; }
                    #tv-bar-replay-toolbar .tv-rp-b.tv-rp-act { color:${activeCol}; }
                    #tv-bar-replay-toolbar .tv-rp-b.tv-rp-act:before { background-color:${activeBg}; }
                    #tv-bar-replay-toolbar .tv-rp-b.tv-rp-open:before,
                    #tv-bar-replay-toolbar .tv-rp-b.tv-rp-hold:before { background-color:${openBg}; }
                    #tv-bar-replay-toolbar .tv-rp-b.tv-rp-holdbtn { touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none; }
                    #tv-bar-replay-toolbar .tv-rp-b:disabled { opacity:0.38;cursor:default; }
                    #tv-bar-replay-toolbar .tv-rp-b svg { display:block;pointer-events:none; }
                </style>
                <div class="tv-rp-scroll">
                    <button type="button" id="tv-rp-paper-btn" class="tv-rp-b apply-common-tooltip" data-tooltip="Paper Trading Replay account" style="display:none;font-size:11.5px;font-weight:700;padding:0 8px;"></button>
                    <div style="display:inline-flex;align-items:center;height:100%;flex-shrink:0;">
                        <button type="button" id="tv-rp-cut" class="tv-rp-b apply-common-tooltip" data-tooltip="Select bar" style="gap:4px;padding:0 ${isMobile ? '6px' : '8px'};">
                            ${SVG.selectBar}
                            ${isMobile ? '' : '<span>Select bar</span>'}
                        </button>
                        <button type="button" id="tv-rp-caret" class="tv-rp-b apply-common-tooltip" data-tooltip="Select starting point" style="padding:0 5px;width:22px;min-width:22px;">
                            ${SVG.caret}
                        </button>
                    </div>
                    <div class="tv-rp-div"></div>
                    <button type="button" id="tv-rp-step-back" class="tv-rp-b tv-rp-holdbtn apply-common-tooltip" data-tooltip="Back one candle · Hold to rewind faster (Shift+Left)" style="width:34px;min-width:34px;padding:0;">
                        ${SVG.backward}
                    </button>
                    <button type="button" id="tv-rp-play" class="tv-rp-b apply-common-tooltip" data-tooltip="Play" data-icon="play" style="width:34px;min-width:34px;padding:0;">
                        ${SVG.play}
                    </button>
                    <button type="button" id="tv-rp-step" class="tv-rp-b tv-rp-holdbtn apply-common-tooltip" data-tooltip="Forward · Hold to step faster (Shift+Right)" style="width:34px;min-width:34px;padding:0;">
                        ${SVG.forward}
                    </button>
                    <button type="button" id="tv-rp-speed" class="tv-rp-b apply-common-tooltip" data-tooltip="Replay speed" style="width:68px;min-width:68px;padding:0 4px;text-align:center;font-variant-numeric:tabular-nums;"></button>
                    <button type="button" id="tv-rp-charttf" class="tv-rp-b apply-common-tooltip" data-tooltip="Chart timeframe" style="min-width:48px;font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums;"></button>
                    <button type="button" id="tv-rp-interval" class="tv-rp-b apply-common-tooltip" data-tooltip="Step interval" style="min-width:40px;font-variant-numeric:tabular-nums;"></button>
                    <div class="tv-rp-div"></div>
                    <button type="button" id="tv-rp-realtime" class="tv-rp-b apply-common-tooltip" data-tooltip="Jump to real-time chart" style="width:34px;min-width:34px;padding:0;">
                        ${SVG.realtime}
                    </button>
                    <button type="button" id="tv-rp-tt-btn" class="tv-rp-b apply-common-tooltip" data-tooltip="Time-Travelling: Queued Future Orders" style="display:none;font-size:11px;font-weight:700;padding:0 8px;margin-left:2px;"></button>
                    <button type="button" id="tv-rp-clock" class="tv-rp-b apply-common-tooltip" data-tooltip="Jump to Date (IST)" style="display:none;margin:0 2px;padding:0 6px;width:148px;min-width:148px;color:${muted};font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;"></button>
                </div>
                <div style="display:flex;align-items:center;height:100%;border-left:1px solid ${border};padding:0 2px;flex-shrink:0;">
                    <button type="button" id="tv-rp-exit" class="tv-rp-b apply-common-tooltip" data-tooltip="Exit Bar Replay" style="width:34px;min-width:34px;padding:0;color:${muted};">${SVG.close}</button>
                </div>
            `;

            const paperBtnEl = this._barEl.querySelector('#tv-rp-paper-btn');
            if (paperBtnEl) paperBtnEl.onclick = (e) => { e.stopPropagation(); this._openPopoverMenu('paper_acc', paperBtnEl); };
            const ttBtnEl = this._barEl.querySelector('#tv-rp-tt-btn');
            if (ttBtnEl) ttBtnEl.onclick = (e) => { e.stopPropagation(); this._openPopoverMenu('time_travel', ttBtnEl); };
            this._barEl.querySelector('#tv-rp-cut').onclick = () => {
                if (this.selectingBar) this.stopSelectBar();
                else this.startSelectBar();
            };
            const caretBtn = this._barEl.querySelector('#tv-rp-caret');
            if (caretBtn) caretBtn.onclick = (e) => { e.stopPropagation(); this._openPopoverMenu('start_point', caretBtn); };
            const bindHoldStepBtn = (btn, dir, singleFn) => {
                if (!btn) return;
                btn.addEventListener('contextmenu', (e) => { e.preventDefault(); });
                btn.addEventListener('dragstart', (e) => { e.preventDefault(); });
                btn.addEventListener('pointerdown', (e) => {
                    if (e.pointerType === 'mouse' && e.button !== 0) return;
                    if (!this.active) return;
                    this._stepHoldSkipClickDir = dir;
                    this._stepHoldSkipClickUntil = Date.now() + 8000;
                    this._startStepHold(dir, 'btn', btn, e.pointerId);
                });
                const stopHold = () => {
                    if (this._stepHoldDir === dir) this._stopStepHold();
                };
                btn.addEventListener('pointerup', stopHold);
                btn.addEventListener('pointercancel', stopHold);
                btn.onclick = () => {
                    if (this._stepHoldSkipClickDir === dir && Date.now() < this._stepHoldSkipClickUntil) {
                        this._stepHoldSkipClickDir = '';
                        this._stepHoldSkipClickUntil = 0;
                        return;
                    }
                    singleFn();
                };
            };
            bindHoldStepBtn(this._barEl.querySelector('#tv-rp-step-back'), 'back', () => this.stepBackOneChartBar());
            this._barEl.querySelector('#tv-rp-play').onclick = () => this.togglePlay();
            bindHoldStepBtn(this._barEl.querySelector('#tv-rp-step'), 'fwd', () => this.stepOneChartBar());
            const spdBtn = this._barEl.querySelector('#tv-rp-speed');
            if (spdBtn) spdBtn.onclick = (e) => { e.stopPropagation(); this._openPopoverMenu('speed', spdBtn); };
            const ctfBtn = this._barEl.querySelector('#tv-rp-charttf');
            if (ctfBtn) ctfBtn.onclick = (e) => { e.stopPropagation(); this._openPopoverMenu('chart_tf', ctfBtn); };
            const ivBtn = this._barEl.querySelector('#tv-rp-interval');
            if (ivBtn) ivBtn.onclick = (e) => { e.stopPropagation(); this._openPopoverMenu('interval', ivBtn); };
            const rtBtn = this._barEl.querySelector('#tv-rp-realtime');
            if (rtBtn) rtBtn.onclick = () => this.requestExitReplay(rtBtn);
            const clkEl = this._barEl.querySelector('#tv-rp-clock');
            if (clkEl) clkEl.onclick = () => this.openDateJumpModal();
            const exitBtn = this._barEl.querySelector('#tv-rp-exit');
            if (exitBtn) exitBtn.onclick = () => this.closePanel();
            this._syncBarState();
        }
    }

    if (Array.isArray(window.TVReplayMixins)) {
        for (const applyMixin of window.TVReplayMixins) {
            if (typeof applyMixin === 'function') applyMixin(BarReplayController.prototype);
        }
    }

    window.TVBarReplay = new BarReplayController();
    if (!document.getElementById('tv-bar-replay-hud-css')) {
        const st = document.createElement('style');
        st.id = 'tv-bar-replay-hud-css';
        st.textContent = `body.tv-hud-hidden #tv-bar-replay-toolbar, body.tv-drawing-active #tv-bar-replay-toolbar { opacity: 0 !important; pointer-events: none !important; }`;
        document.head.appendChild(st);
    }

    if (window.tvWidget && typeof window.tvWidget.headerReady === 'function') {
        window.tvWidget.headerReady().then(() => {
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe[id^="tradingview_"]');
            const iframeDoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
            const targetEl = window.__tvResolveHeaderToolbarTarget ? window.__tvResolveHeaderToolbarTarget(iframeDoc) : null;
            if (targetEl && iframeDoc) window.TVBarReplay.injectButton(targetEl, iframeDoc);
        }).catch(() => {});
    }
    setTimeout(() => { window.TVBarReplay?.restoreSavedTabSession?.(); }, 80);
})(window);
