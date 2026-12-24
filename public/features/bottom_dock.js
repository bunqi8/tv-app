/**
 * Unified Resizable & Pluggable Bottom Dock (Lazy-Loaded Post-Chart-Ready)
 *
 * Key guarantees:
 *  - Persistent tab buttons (never destroyed/rebuilt on badge/live-PnL ticks -> zero click drops)
 *  - Dedicated in-place live balance/PnL slot directly on the MT5 tab button
 *  - Preserves StrategyTesterUI native header/mode UI and independent floating popup across tab switches
 */
(function (window) {
    'use strict';

    if (window.TVBottomDock) return;

    const STORAGE_KEY = 'tv_bottom_dock_state_v2';
    const UI_DIAG_STORAGE_KEY = 'tv_fr_ui_events_v1';
    const STRIP_HEIGHT = 34;
    const MIN_HEIGHT = 180;

    let _liveMeasureCtx = null;
    function measureDockLiveSpanPx(text) {
        const s = String(text || '');
        if (!s) return 0;
        try {
            if (!_liveMeasureCtx && typeof document !== 'undefined') {
                const c = document.createElement('canvas');
                _liveMeasureCtx = c.getContext('2d');
                if (_liveMeasureCtx) {
                    _liveMeasureCtx.font = '600 11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
                }
            }
            if (_liveMeasureCtx) {
                const w = _liveMeasureCtx.measureText(s).width;
                if (Number.isFinite(w) && w > 0) return w;
            }
        } catch (_) {}
        return s.length * 6.8;
    }

    const UI_DIAG_MAX_MEM = 500;
    const UI_DIAG_MAX_STORE = 350;
    let _uiDiagSaveTimer = null;
    function _flushUiDiagStorage(buf) {
        if (_uiDiagSaveTimer) { clearTimeout(_uiDiagSaveTimer); _uiDiagSaveTimer = null; }
        try {
            const src = Array.isArray(buf) ? buf : (window.FlightRecorder && Array.isArray(window.FlightRecorder.uiEvents) ? window.FlightRecorder.uiEvents : (window.__tvPendingUiEvents || []));
            localStorage.setItem(UI_DIAG_STORAGE_KEY, JSON.stringify(src.slice(-UI_DIAG_MAX_STORE)));
        } catch (_) {}
    }
    if (typeof window !== 'undefined' && !window.__tvUiDiagPagehideBound) {
        window.__tvUiDiagPagehideBound = true;
        window.addEventListener('pagehide', () => _flushUiDiagStorage(null));
    }
    const _uiDiagThrottleMap = new Map();
    function recordUiDiag(category, message, meta = {}) {
        try {
            const now = Date.now();
            const entry = {
                id: 'ui_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
                time: now,
                level: 'ui',
                type: 'ui_event',
                category: String(category || 'ui'),
                source: `diag:${String(category || 'ui')}`,
                message: String(message || ''),
                meta: meta && typeof meta === 'object' ? meta : {}
            };
            const fr = window.FlightRecorder;
            let buf;
            if (fr) {
                if (!Array.isArray(fr.uiEvents)) {
                    try {
                        const saved = JSON.parse(localStorage.getItem(UI_DIAG_STORAGE_KEY) || '[]');
                        fr.uiEvents = Array.isArray(saved) ? saved : [];
                    } catch (_) { fr.uiEvents = []; }
                }
                buf = fr.uiEvents;
                if (typeof fr.recordUiEvent !== 'function') {
                    fr.recordUiEvent = (c, m, mt) => recordUiDiag(c, m, mt);
                }
            } else {
                window.__tvPendingUiEvents = window.__tvPendingUiEvents || [];
                buf = window.__tvPendingUiEvents;
            }
            buf.push(entry);
            if (buf.length > UI_DIAG_MAX_MEM) buf.splice(0, buf.length - UI_DIAG_MAX_MEM);
            if (!_uiDiagSaveTimer) {
                _uiDiagSaveTimer = setTimeout(() => _flushUiDiagStorage(buf), 350);
            }
            if (!window.__tvUiDiagNotifyTimer) {
                window.__tvUiDiagNotifyTimer = setTimeout(() => {
                    window.__tvUiDiagNotifyTimer = null;
                    try { window.dispatchEvent(new CustomEvent('tv_fr_logs_updated')); } catch (_) {}
                }, 140);
            }
        } catch (_) {}
    }

    const _prevDiagPending = (window.TVDiag && typeof window.TVDiag.getEvents === 'function') ? window.TVDiag.getEvents() : [];
    window.TVDiag = {
        log: (cat, msg, meta) => recordUiDiag(cat, msg, meta),
        logThrottled: (key, minMs, cat, msg, meta) => {
            const now = Date.now();
            const k = String(key || `${cat}:${msg}`);
            if ((now - (_uiDiagThrottleMap.get(k) || 0)) < (minMs || 150)) return false;
            _uiDiagThrottleMap.set(k, now);
            recordUiDiag(cat, msg, meta);
            return true;
        },
        clear: () => {
            if (window.FlightRecorder && Array.isArray(window.FlightRecorder.uiEvents)) window.FlightRecorder.uiEvents = [];
            window.__tvPendingUiEvents = [];
            try { localStorage.removeItem(UI_DIAG_STORAGE_KEY); } catch (_) {}
        },
        getEvents: () => {
            const fr = window.FlightRecorder;
            if (fr && Array.isArray(fr.uiEvents)) return fr.uiEvents.slice();
            return Array.isArray(window.__tvPendingUiEvents) ? window.__tvPendingUiEvents.slice() : [];
        }
    };
    if (window.FlightRecorder && typeof window.FlightRecorder.recordUiEvent !== 'function') {
        window.FlightRecorder.recordUiEvent = (c, m, mt) => recordUiDiag(c, m, mt);
        const pendingAll = (window.__tvPendingUiEvents || []).concat(_prevDiagPending);
        if (pendingAll.length) {
            const seen = new Set();
            window.FlightRecorder.uiEvents = (window.FlightRecorder.uiEvents || []).concat(pendingAll).filter((it) => {
                if (!it || !it.id || seen.has(it.id)) return false;
                seen.add(it.id);
                return true;
            }).slice(-UI_DIAG_MAX_MEM);
            window.__tvPendingUiEvents = [];
        }
    }

    class BottomDockManager {
        constructor() {
            this.tabs = new Map();
            this.tabOrder = [];
            this.tabEls = new Map(); // id -> { btn, titleEl, liveEl, badgeEl, subEl }
            this.activeTabId = 'mt5';
            this.userSelectedTabId = null;
            this._inspectingUnavailableTabId = null;
            this.isOpen = false;
            this.isFullscreen = false;
            this.height = 310;
            this.root = null;
            this.bodyEl = null;
            this.tabsEl = null;
            this.slots = new Map();
            this._statusObserver = null;
            this._lastLayoutSig = '';
            this._renderedOrderSig = '';
            this._savedWasOpen = false;
            this._bootRevealed = false;
            this._bootRevealPromise = null;

            this.loadState();
            this.injectStyles();
            this.buildDOM();
            this.bindResizer();
            this.registerBuiltInTabs();
            this.adoptStatusDock();
            this.bindGlobalSyncEvents();

            window.__tvBottomDockActive = true; this.syncLayout();
            if (typeof window.TVLazyLoadFeature === 'function') window.TVLazyLoadFeature('features/bottom_dock/dock_enhance.js', { immediate: true }).catch(() => {});
        }

        loadState() {
            try {
                const raw = localStorage.getItem(STORAGE_KEY);
                if (!raw) return;
                const parsed = JSON.parse(raw);
                if (typeof parsed.activeTabId === 'string' && parsed.activeTabId) {
                    this.activeTabId = parsed.activeTabId;
                }
                if (typeof parsed.userSelectedTabId === 'string' && parsed.userSelectedTabId) {
                    this.userSelectedTabId = parsed.userSelectedTabId;
                }
                if (typeof parsed.isOpen === 'boolean') {
                    // Keep collapsed during initial page load; restore open state only after chart + broker settle
                    this._savedWasOpen = parsed.isOpen;
                    this.isOpen = false;
                }
                if (Number.isFinite(Number(parsed.height)) && Number(parsed.height) >= MIN_HEIGHT) {
                    this.height = Number(parsed.height);
                }
            } catch (_) {}
        }

        saveState() {
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify({
                    activeTabId: this.activeTabId,
                    userSelectedTabId: this.userSelectedTabId || null,
                    isOpen: this._bootRevealed ? Boolean(this.isOpen) : Boolean(this._savedWasOpen),
                    height: Math.round(this.height || 310)
                }));
            } catch (_) {}
        }

        getTheme() {
            const tradeUI = window.TradeUIInstance;
            if (tradeUI && typeof tradeUI.getTheme === 'function') {
                try {
                    const t = tradeUI.getTheme();
                    return {
                        isDark: Boolean(t.isDark),
                        stripBg: t.isDark ? '#181c27' : '#f1f4f9',
                        panelBg: t.panelBg || (t.isDark ? '#131722' : '#ffffff'),
                        text: t.text || (t.isDark ? '#d1d4dc' : '#131722'),
                        textMuted: t.textMuted || (t.isDark ? '#868993' : '#64748b'),
                        border: t.border || (t.isDark ? '#2a2e39' : '#e0e3eb'),
                        hoverBg: t.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(19,23,34,0.05)',
                        accent: '#2962ff'
                    };
                } catch (_) {}
            }
            const isDark = document.documentElement.classList.contains('theme-dark');
            return {
                isDark,
                stripBg: isDark ? '#181c27' : '#f1f4f9',
                panelBg: isDark ? '#131722' : '#ffffff',
                text: isDark ? '#d1d4dc' : '#131722',
                textMuted: isDark ? '#868993' : '#64748b',
                border: isDark ? '#2a2e39' : '#e0e3eb',
                hoverBg: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(19,23,34,0.05)',
                accent: '#2962ff'
            };
        }

        injectStyles() {
            if (document.getElementById('tv-bottom-dock-styles')) return;
            const style = document.createElement('style');
            style.id = 'tv-bottom-dock-styles';
            style.textContent = `
                #tv-bottom-dock {
                    position: fixed;
                    bottom: 0;
                    left: 0;
                    right: 0;
                    z-index: 9998;
                    display: flex;
                    flex-direction: column;
                    box-sizing: border-box;
                    font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif;
                    box-shadow: 0 -2px 12px rgba(0, 0, 0, 0.06);
                }
                #tv-bottom-dock.tv-dock-boot-hidden {
                    display: none !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                }
                #tv-bottom-dock.dock-fullscreen {
                    top: 0 !important;
                    left: 0 !important;
                    right: 0 !important;
                    bottom: 0 !important;
                    width: 100vw !important;
                    height: 100vh !important;
                    z-index: 10005 !important;
                }
                #tv-dock-resizer {
                    position: absolute;
                    top: -6px;
                    left: 0;
                    right: 0;
                    height: 6px;
                    cursor: ns-resize;
                    z-index: 40;
                    display: none;
                    pointer-events: none;
                    touch-action: none;
                    user-select: none;
                    -webkit-user-select: none;
                }
                #tv-bottom-dock.dock-open #tv-dock-resizer {
                    display: block;
                    pointer-events: auto;
                }
                #tv-bottom-dock.dock-open.dock-fullscreen #tv-dock-resizer {
                    top: 0;
                    height: 8px;
                }
                #tv-dock-resizer:hover,
                #tv-dock-resizer.active {
                    background: linear-gradient(to bottom, transparent 2px, #2962ff 3px, #2962ff 5px, transparent 5px);
                }
                @media (max-width: 720px), (pointer: coarse) {
                    #tv-dock-resizer {
                        top: -12px;
                        height: 12px;
                    }
                    #tv-dock-resizer::after {
                        content: '';
                        position: absolute;
                        left: 50%;
                        top: 4px;
                        transform: translateX(-50%);
                        width: 40px;
                        height: 4px;
                        border-radius: 99px;
                        background: rgba(100, 116, 139, 0.45);
                        pointer-events: none;
                    }
                    #tv-dock-resizer.active::after {
                        background: #2962ff;
                        width: 56px;
                    }
                }
                #tv-dock-strip {
                    flex: 0 0 ${STRIP_HEIGHT}px;
                    height: ${STRIP_HEIGHT}px;
                    min-height: ${STRIP_HEIGHT}px;
                    max-height: ${STRIP_HEIGHT}px;
                    display: flex;
                    align-items: stretch;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 0 8px 0 6px;
                    box-sizing: border-box;
                    user-select: none;
                    position: relative;
                    z-index: 20;
                    overflow: hidden;
                }
                #tv-dock-tabs {
                    display: flex;
                    align-items: center;
                    gap: 0;
                    overflow-x: auto;
                    overflow-y: hidden;
                    scrollbar-width: none;
                    -webkit-overflow-scrolling: touch;
                    overscroll-behavior-x: contain;
                    touch-action: pan-x;
                    flex: 1 1 auto;
                    min-width: 0;
                    height: 100%;
                    padding-right: 4px;
                }
                #tv-dock-tabs::-webkit-scrollbar { display: none; }
                .tv-dock-tab-btn {
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    height: 26px;
                    margin: 4px 0;
                    padding: 0 9px;
                    border: 1px solid transparent;
                    border-radius: 6px;
                    background: transparent;
                    color: var(--tv-dock-muted, #64748b);
                    font-size: 12px;
                    font-weight: 600;
                    cursor: pointer;
                    white-space: nowrap;
                    flex-shrink: 0;
                    box-sizing: border-box;
                    position: relative;
                    z-index: 2;
                    touch-action: pan-x;
                    transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease, transform 0.08s ease;
                }
                @media (hover: hover) {
                    .tv-dock-tab-btn:not(.is-selected-open):not(.is-selected-closed):hover {
                        background: var(--tv-dock-hover-bg, rgba(19, 23, 34, 0.05));
                        color: var(--tv-dock-text, #131722);
                    }
                }
                .tv-dock-tab-btn:active {
                    transform: scale(0.98);
                }
                .tv-dock-tab-btn.is-selected-closed {
                    background: var(--tv-dock-selected-closed-bg, #ffffff);
                    color: var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff));
                    border-color: var(--tv-dock-selected-closed-border, rgba(41, 98, 255, 0.48));
                    box-shadow: inset 0 -2px 0 var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff)), 0 1px 3px var(--tv-dock-selected-closed-ring, rgba(41, 98, 255, 0.14));
                }
                .tv-dock-tab-btn.is-selected-closed.is-paper-active {
                    --tv-dock-tab-accent: #7c3aed;
                    background: var(--tv-dock-paper-closed-bg, rgba(124, 58, 237, 0.10));
                    border-color: rgba(124, 58, 237, 0.52);
                    box-shadow: inset 0 -2px 0 #7c3aed, 0 1px 3px rgba(124, 58, 237, 0.16);
                }
                .tv-dock-tab-btn.is-selected-open {
                    height: 30px;
                    margin: 4px 0 0 0;
                    border-radius: 7px 7px 0 0;
                    background: var(--tv-dock-panel-bg, #ffffff);
                    color: var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff));
                    border-color: var(--tv-dock-border, #e0e3eb);
                    border-bottom-color: transparent;
                    box-shadow: inset 0 2px 0 var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff));
                }
                .tv-dock-tab-btn.is-selected-open.is-paper-active {
                    --tv-dock-tab-accent: #7c3aed;
                }
                .tv-dock-tab-btn > *,
                .tv-dock-qjump-btn > * {
                    pointer-events: none;
                }
                .tv-dock-tab-live {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    box-sizing: border-box;
                    min-width: 0;
                    max-width: 210px;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 11px;
                    font-weight: 600;
                    font-variant-numeric: tabular-nums;
                }
                .tv-dock-live-main,
                .tv-dock-live-delta {
                    display: inline-block;
                    font-variant-numeric: tabular-nums;
                    white-space: nowrap;
                }
                #tv-bottom-dock:not(.dock-open) .tv-dock-tab-live {
                    max-width: 195px;
                }
                .tv-dock-tab-group {
                    position: relative;
                    display: inline-flex;
                    align-items: center;
                    gap: 3px;
                    flex-shrink: 0;
                    height: 100%;
                    box-sizing: border-box;
                }
                .tv-dock-tab-group.has-next-visible-tab {
                    margin-right: 13px;
                }
                .tv-dock-tab-group.has-next-visible-tab::after {
                    content: '';
                    position: absolute;
                    right: -7px;
                    top: 7px;
                    bottom: 7px;
                    width: 1px;
                    background: var(--tv-dock-sep, rgba(100, 116, 139, 0.28));
                    pointer-events: none;
                }
                @media (min-width: 721px) {
                    .tv-dock-tab-group { order: 1; }
                    .tv-dock-tab-group[data-dock-group="paper"] {
                        order: 90;
                        margin-left: auto;
                    }
                    .tv-dock-tab-group[data-dock-group="strategy"] {
                        order: 95;
                    }
                    .tv-dock-tab-group[data-dock-group="paper"]:not(.has-next-visible-tab) {
                        margin-right: 4px;
                    }
                    .tv-dock-tab-group.is-before-paper {
                        margin-right: 0;
                    }
                    .tv-dock-tab-group.is-before-paper::after {
                        display: none;
                    }
                }
                @keyframes tvDockQuickReveal {
                    from { opacity: 0; transform: translateX(-3px); }
                    to { opacity: 1; transform: translateX(0); }
                }
                .tv-dock-quick-jumps {
                    display: none !important;
                }
                #tv-bottom-dock.dock-open .tv-dock-quick-jumps {
                    display: none !important;
                }
                .tv-dock-qjump-btn {
                    display: none;
                    align-items: center;
                    justify-content: center;
                    gap: 3px;
                    height: 22px;
                    min-width: 24px;
                    padding: 0 6px;
                    border-radius: 6px;
                    border: 1px solid transparent;
                    font-size: 10.5px;
                    font-weight: 700;
                    cursor: pointer;
                    white-space: nowrap;
                    font-variant-numeric: tabular-nums;
                    box-sizing: border-box;
                    touch-action: pan-x;
                    transition: background 0.12s ease, border-color 0.12s ease, transform 0.08s ease;
                }
                .tv-dock-qjump-btn.is-idle-visible,
                .tv-dock-tab-group.is-connected.is-hover-expanded .tv-dock-qjump-btn {
                    display: inline-flex;
                }
                .tv-dock-qjump-btn:hover {
                    border-color: rgba(41, 98, 255, 0.45) !important;
                }
                .tv-dock-qjump-btn:active {
                    transform: scale(0.96);
                }
                .tv-dock-qjump-cnt {
                    font-size: 10px;
                    font-weight: 700;
                    opacity: 0.85;
                }
                .tv-dock-tab-badge {
                    position: relative;
                    font-size: 10px;
                    font-weight: 700;
                    min-width: 18px;
                    text-align: center;
                    padding: 1px 5px;
                    border-radius: 10px;
                    line-height: 1.3;
                    font-variant-numeric: tabular-nums;
                    transition: background-color 0.15s ease;
                }
                .tv-dock-tab-badge.has-other-active {
                    box-shadow: 0 0 0 1.5px rgba(245, 158, 11, 0.85);
                }
                .tv-dock-tab-badge.has-other-active::after {
                    content: '';
                    position: absolute;
                    top: -2px;
                    right: -2px;
                    width: 6px;
                    height: 6px;
                    border-radius: 50%;
                    background: #f59e0b;
                }
                .tv-dock-tab-sub {
                    font-size: 9.5px;
                    font-weight: 700;
                    padding: 1px 5px;
                    border-radius: 4px;
                    background: rgba(41, 98, 255, 0.12);
                    color: #2962ff;
                }
                #tv-dock-right {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    flex-shrink: 0;
                    padding-left: 6px;
                    border-left: 1px solid var(--tv-dock-sep, rgba(100, 116, 139, 0.24));
                }
                #tv-dock-notice-slot {
                    position: absolute;
                    bottom: 100%;
                    left: 0;
                    right: 0;
                    width: 100%;
                    pointer-events: none;
                    z-index: 25;
                }
                #tv-dock-notice-slot #tv-commit-alert-banner,
                #tv-dock-notice-slot .tv-nb-bar {
                    pointer-events: auto;
                }
                #tv-dock-notice-slot #tv-commit-alert-banner,
                #tv-dock-notice-slot #tv-app-notice-stack {
                    position: relative !important;
                    top: auto !important;
                    bottom: auto !important;
                    left: auto !important;
                    right: auto !important;
                    transform: none !important;
                    width: 100% !important;
                    max-width: none !important;
                    border-radius: 0 !important;
                    z-index: 15 !important;
                }
                #tv-dock-status-slot {
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    flex-shrink: 0;
                }
                #tv-dock-status-slot > * {
                    position: relative !important;
                    bottom: auto !important;
                    left: auto !important;
                    transform: none !important;
                }
                #tv-commit-pill { order: 1; }
                #tv-fr-hud-pill { order: 2; }
                #tv-oci-ip-pill { order: 3; }
                .tv-dock-win-btn {
                    position: relative;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 26px;
                    height: 26px;
                    border-radius: 6px;
                    border: none;
                    background: transparent;
                    cursor: pointer;
                    padding: 0;
                    transition: background-color 60ms ease, color 60ms ease, transform 80ms ease;
                }
                .tv-dock-win-btn:hover {
                    background: var(--tv-dock-hover-bg, rgba(19, 23, 34, 0.06));
                    color: var(--tv-dock-text, #131722) !important;
                }
                .tv-dock-win-btn:active {
                    transform: scale(0.95);
                }
                #tv-dock-body {
                    flex: 1 1 0%;
                    min-height: 0;
                    position: relative;
                    overflow: hidden;
                    display: none;
                }
                #tv-bottom-dock.dock-open #tv-dock-body {
                    display: flex;
                    flex-direction: column;
                }
                .tv-dock-slot {
                    width: 100%;
                    height: 100%;
                    display: none;
                    flex-direction: column;
                    min-height: 0;
                    min-width: 0;
                    overflow: hidden;
                }
                .tv-dock-slot.active {
                    display: flex;
                }
                /* Keep Strategy Tester's full original UI intact inside its slot, hiding only outer bottom-edge drag bar */
                #tv-dock-body #strategy-tester-panel:not(.detached) {
                    position: relative !important;
                    left: auto !important;
                    right: auto !important;
                    bottom: auto !important;
                    top: auto !important;
                    width: 100% !important;
                    height: 100% !important;
                    flex: 1 1 auto !important;
                    border-top: none !important;
                    box-shadow: none !important;
                    z-index: 1 !important;
                }
                #tv-dock-body #strategy-tester-panel:not(.detached) #st-drag-resizer,
                #tv-dock-body #strategy-tester-panel:not(.detached) #st-btn-collapse {
                    display: none !important;
                }
                #tv-trade-bottom-launcher,
                #tv-trade-bottom-panel,
                #st-launcher-pill {
                    display: none !important;
                }
                @media (max-width: 640px) {
                    #tv-dock-tabs #tv-dock-status-slot {
                        align-self: center;
                        margin-left: auto;
                        padding: 0 2px 0 4px;
                    }
                    #tv-dock-strip { padding: 0 4px; gap: 4px; }
                    .tv-dock-tab-group.has-next-visible-tab { margin-right: 8px; }
                    .tv-dock-tab-group.has-next-visible-tab::after { right: -4px; top: 8px; bottom: 8px; }
                    .tv-dock-tab-btn { min-width: 0 !important; padding: 0 7px; gap: 4px; font-size: 11px; height: 26px; }
                    .tv-dock-tab-btn.is-selected-open { height: 30px; }
                    .tv-dock-tab-live { min-width: 0; max-width: 145px; font-size: 10px; gap: 3px; }
                    .tv-dock-tab-badge { margin-left: 0 !important; min-width: 16px; padding: 1px 4px; font-size: 9.5px; }
                    .tv-dock-quick-jumps { display: none !important; }
                    #tv-dock-right { padding-left: 3px; gap: 2px; }
                    .tv-dock-win-btn { width: 22px; height: 22px; }
                }
                @media (max-width: 480px) {
                    #tv-dock-strip { padding: 0 3px; gap: 3px; }
                    .tv-dock-tab-btn { padding: 0 6px; gap: 3.5px; font-size: 10.5px; }
                    .tv-dock-tab-live { max-width: 115px; font-size: 10px; }
                    .tv-dock-live-delta { display: none !important; }
                }
            `;
            document.head.appendChild(style);
        }

        buildDOM() {
            const existing = document.getElementById('tv-bottom-dock');
            if (existing) existing.remove();

            const root = document.createElement('div');
            root.id = 'tv-bottom-dock';
            if (!this._bootRevealed) {
                root.classList.add('tv-dock-boot-hidden');
            }
            root.innerHTML = `
                <div id="tv-dock-resizer" title="Drag to resize (Double-click to toggle)"></div>
                <div id="tv-dock-notice-slot"></div>
                <div id="tv-dock-strip">
                    <div id="tv-dock-tabs"></div>
                    <div id="tv-dock-right">
                        <div id="tv-dock-status-slot"></div>
                        <button id="tv-dock-btn-detach" type="button" class="tv-dock-win-btn" title="Float Strategy window" style="display:none;">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
                        </button>
                        <button id="tv-dock-btn-maximize" type="button" class="tv-dock-win-btn" title="Maximize panel"></button>
                        <button id="tv-dock-btn-collapse" type="button" class="tv-dock-win-btn" title="Expand / Collapse panel"></button>
                    </div>
                </div>
                <div id="tv-dock-body"></div>
            `;
            document.body.appendChild(root);

            this.root = root;
            this.stripEl = root.querySelector('#tv-dock-strip');
            this.tabsEl = root.querySelector('#tv-dock-tabs');
            this.bodyEl = root.querySelector('#tv-dock-body');

            root.querySelector('#tv-dock-btn-collapse').onclick = () => this.toggleOpen();
            root.querySelector('#tv-dock-btn-maximize').onclick = () => this.toggleFullscreen();
            root.querySelector('#tv-dock-btn-detach').onclick = () => this.detachActiveTab();

            if (this.stripEl) {
                this.stripEl.addEventListener('dblclick', (e) => {
                    const t = e.target;
                    const blockedBy = (t && t.closest) ? t.closest('.tv-dock-tab-btn, .tv-dock-qjump-btn, .tv-dock-win-btn, button, a, input, select') : null;
                    recordUiDiag('dock', 'strip_dblclick', {
                        wasOpen: this.isOpen,
                        activeTab: this.activeTabId,
                        targetTag: t && t.tagName,
                        targetId: (t && t.id) || '',
                        blockedBy: blockedBy ? (blockedBy.id || blockedBy.className) : null
                    });
                    if (!this.isOpen || blockedBy) return;
                    this.collapse('dblclick_strip');
                });
            }

            if (this.tabsEl) {
                this._activeGesture = null;
                this._suppressClickTab = null;
                this._suppressClickUntil = 0;
                this._gestureSeq = 0;
                const describeEl = (el) => {
                    if (!el) return null;
                    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 3).join('.') : '';
                    return `${String(el.tagName || '').toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls : ''}`;
                };
                this.tabsEl.addEventListener('pointerdown', (e) => {
                    if (e.button !== undefined && e.button !== 0 && e.pointerType !== 'touch') {
                        recordUiDiag('dock', 'pointerdown_ignored_button', { button: e.button, pointerType: e.pointerType });
                        return;
                    }
                    const btn = e.target && e.target.closest ? e.target.closest('.tv-dock-tab-btn') : null;
                    const hitPt = Number.isFinite(e.clientX) && Number.isFinite(e.clientY) ? document.elementFromPoint(e.clientX, e.clientY) : null;
                    const r = btn ? btn.getBoundingClientRect() : null;
                    const g = {
                        seq: ++this._gestureSeq,
                        id: btn ? btn.dataset.dockTab : null,
                        x: e.clientX || 0,
                        y: e.clientY || 0,
                        at: Date.now(),
                        handled: false,
                        scrollLeft: this.tabsEl.scrollLeft || 0
                    };
                    this._activeGesture = g;
                    recordUiDiag('dock', 'pointerdown', {
                        seq: g.seq,
                        tabId: g.id,
                        pointerType: e.pointerType || 'mouse',
                        x: Math.round(g.x),
                        y: Math.round(g.y),
                        target: describeEl(e.target),
                        elAtPoint: describeEl(hitPt),
                        btnRect: r ? { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) } : null,
                        isOpen: this.isOpen,
                        activeTab: this.activeTabId
                    });
                }, true);
                this.tabsEl.addEventListener('pointerup', (e) => {
                    const g = this._activeGesture;
                    if (!g || !g.id) return;
                    const moved = Math.hypot((e.clientX || 0) - g.x, (e.clientY || 0) - g.y);
                    const dt = Date.now() - g.at;
                    const hitPt = Number.isFinite(e.clientX) && Number.isFinite(e.clientY) ? document.elementFromPoint(e.clientX, e.clientY) : null;
                    const upBtn = (e.target && e.target.closest ? e.target.closest('.tv-dock-tab-btn') : null) || (hitPt && hitPt.closest ? hitPt.closest('.tv-dock-tab-btn') : null);
                    const upTabId = upBtn ? upBtn.dataset.dockTab : null;
                    recordUiDiag('dock', 'pointerup', {
                        seq: g.seq,
                        downTab: g.id,
                        upTab: upTabId,
                        movedPx: Math.round(moved),
                        dtMs: dt,
                        handled: g.handled,
                        elAtPoint: describeEl(hitPt)
                    });
                    if (moved > 16 || dt > 750) return;
                    const targetTabId = upTabId || g.id;
                    // Fallback ONLY if native click failed to fire within 55ms; single gesture can never activate twice
                    setTimeout(() => {
                        if (g.handled) return;
                        g.handled = true;
                        this._suppressClickTab = targetTabId;
                        this._suppressClickUntil = Date.now() + 900;
                        this._activateTabByClick(targetTabId, 'pointerup_fallback', g);
                    }, 55);
                }, true);
                this.tabsEl.addEventListener('click', (e) => {
                    const btn = e.target && e.target.closest ? e.target.closest('.tv-dock-tab-btn') : null;
                    if (!btn) return;
                    const tabId = btn.dataset.dockTab;
                    if (this._suppressClickTab === tabId && Date.now() < (this._suppressClickUntil || 0)) {
                        this._suppressClickTab = null;
                        this._suppressClickUntil = 0;
                        recordUiDiag('dock', 'duplicate_click_suppressed', { tabId });
                        return;
                    }
                    const g = this._activeGesture;
                    if (g && g.id === tabId && g.handled) {
                        recordUiDiag('dock', 'click_already_handled', { seq: g.seq, tabId });
                        return;
                    }
                    if (g && g.id === tabId) g.handled = true;
                    this._activateTabByClick(tabId, 'native_click', g);
                });
            }

            this.applyTheme();
        }

        applyTheme() {
            if (!this.root) return;
            const theme = this.getTheme();
            const strip = this.root.querySelector('#tv-dock-strip');
            this.root.style.setProperty('--tv-dock-hover-bg', theme.hoverBg);
            this.root.style.setProperty('--tv-dock-panel-bg', theme.panelBg);
            this.root.style.setProperty('--tv-dock-text', theme.text);
            this.root.style.setProperty('--tv-dock-muted', theme.textMuted);
            this.root.style.setProperty('--tv-dock-border', theme.border);
            this.root.style.setProperty('--tv-dock-accent', theme.accent);
            this.root.style.setProperty('--tv-dock-selected-closed-bg', theme.isDark ? 'rgba(41, 98, 255, 0.22)' : '#ffffff');
            this.root.style.setProperty('--tv-dock-selected-closed-border', theme.isDark ? 'rgba(41, 98, 255, 0.60)' : 'rgba(41, 98, 255, 0.48)');
            this.root.style.setProperty('--tv-dock-selected-closed-ring', theme.isDark ? 'rgba(41, 98, 255, 0.26)' : 'rgba(41, 98, 255, 0.14)');
            this.root.style.setProperty('--tv-dock-paper-closed-bg', theme.isDark ? 'rgba(124, 58, 237, 0.24)' : 'rgba(124, 58, 237, 0.10)');
            this.root.style.setProperty('--tv-dock-sep', theme.isDark ? 'rgba(148, 163, 184, 0.24)' : 'rgba(100, 116, 139, 0.28)');
            this.root.style.setProperty('--tv-dock-qjump-bg', theme.isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(19, 23, 34, 0.05)'); this.root.style.setProperty('--tv-dock-strip-bg', theme.stripBg);
            this.root.style.background = theme.panelBg;
            this.root.style.borderTop = `1px solid ${theme.border}`;
            this.root.style.color = theme.text;
            if (strip) {
                strip.style.background = theme.stripBg;
                strip.style.borderBottom = this.isOpen ? `1px solid ${theme.border}` : 'none';
            }
            this.root.querySelectorAll('.tv-dock-win-btn').forEach((btn) => {
                btn.style.color = theme.textMuted;
            });
            this._renderQuickJumps();
            this.updateWindowButtons();
        }

        registerTab(def) {
            if (!def || !def.id) return;
            const existing = this.tabs.get(def.id);
            const merged = Object.assign({
                order: 50,
                visible: true,
                badge: '',
                subBadge: '',
                liveText: '',
                liveColor: '',
                liveTitle: '',
                canDetach: false
            }, existing || {}, def);

            this.tabs.set(def.id, merged);
            if (!this.tabOrder.includes(def.id)) {
                this.tabOrder.push(def.id);
            }
            this.tabOrder.sort((a, b) => (this.tabs.get(a)?.order || 50) - (this.tabs.get(b)?.order || 50));

            if (!this.slots.has(def.id) && this.bodyEl) {
                const slot = document.createElement('div');
                slot.className = 'tv-dock-slot';
                slot.id = `tv-dock-slot-${def.id}`;
                this.bodyEl.appendChild(slot);
                this.slots.set(def.id, slot);
            }
            this.renderTabs(true);
            if (this.isOpen && this.activeTabId === def.id) {
                this.mountTab(def.id);
            }
        }

        /**
         * Updates tab text/badges/live balance completely IN-PLACE without recreating DOM buttons.
         */
        updateTab(id, patch) {
            const tab = this.tabs.get(id);
            if (!tab) return;
            const prevVisible = tab.visible;
            Object.assign(tab, patch || {});
            if (prevVisible !== tab.visible) {
                this.renderTabs(false);
                this.updateWindowButtons();
            } else {
                this._patchTabButton(id);
            }
        }

        updateTabLiveText(id, { title = null, liveText = '', closedLiveText = null, openLiveText = null, liveColor = '', liveTitle = '', badge = null, subBadge = null, algoOff = null, quickJumps = null, connected = null, visible = null, otherActiveCount = null } = {}) {
            const tab = this.tabs.get(id);
            if (!tab) return;
            const prevVisible = tab.visible;
            if (title !== null) tab.title = String(title);
            tab.liveText = liveText;
            if (closedLiveText !== null) tab.closedLiveText = closedLiveText;
            else if (tab.closedLiveText === undefined) tab.closedLiveText = liveText;
            if (openLiveText !== null) tab.openLiveText = openLiveText;
            else if (tab.openLiveText === undefined) tab.openLiveText = liveText;
            tab.liveColor = liveColor;
            tab.liveTitle = liveTitle;
            if (badge !== null) tab.badge = badge;
            if (subBadge !== null) tab.subBadge = subBadge;
            if (algoOff !== null) tab.algoOff = Boolean(algoOff);
            if (connected !== null) tab.connected = Boolean(connected);
            if (visible !== null) tab.visible = Boolean(visible);
            if (otherActiveCount !== null) tab.otherActiveCount = Number(otherActiveCount || 0);
            if (quickJumps !== null) {
                tab.quickJumps = Array.isArray(quickJumps) ? quickJumps : [];
                this._renderQuickJumpsForTab(id);
            }
            if (prevVisible !== tab.visible) {
                this.renderTabs(false);
                this.updateWindowButtons();
            } else {
                this._patchTabButton(id);
            }
        }

        setBrokerTabOrderForPaper(isTabPaper, chartBroker = null) {
            const prefChartBroker = chartBroker || this.getChartBrokerId();
            const mt5Tab = this.tabs.get('mt5');
            const fyersTab = this.tabs.get('fyers');
            const paperTab = this.tabs.get('paper');
            const wantPaper = 30;
            const wantFyers = prefChartBroker === 'fyers' ? 10 : 20;
            const wantMt5 = prefChartBroker === 'mt5' ? 10 : 20;
            let changed = false;
            if (paperTab && paperTab.order !== wantPaper) { paperTab.order = wantPaper; changed = true; }
            if (fyersTab && fyersTab.order !== wantFyers) { fyersTab.order = wantFyers; changed = true; }
            if (mt5Tab && mt5Tab.order !== wantMt5) { mt5Tab.order = wantMt5; changed = true; }
            if (!changed) return;
            this.tabOrder.sort((a, b) => (this.tabs.get(a)?.order || 50) - (this.tabs.get(b)?.order || 50));
            this.renderTabs(true);
        }

        _getActiveChartSymbol() {
            let sym = '';
            try {
                if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                    sym = window.tvWidget.activeChart().symbol() || '';
                }
            } catch (_) {}
            if (!sym && window.TradeUIInstance && window.TradeUIInstance.currentSymbol) {
                sym = window.TradeUIInstance.currentSymbol;
            }
            if (!sym && typeof window.location !== 'undefined' && window.location.search) {
                try { sym = new URLSearchParams(window.location.search).get('symbol') || ''; } catch (_) {}
            }
            return String(sym || '').trim();
        }

        getChartBrokerId() {
            const activeSym = this._getActiveChartSymbol();
            const upper = activeSym.toUpperCase();
            if (
                upper.includes('NSE:') || upper.includes('BSE:') || upper.includes('MCX:') ||
                upper.includes('NFO:') || upper.includes('BFO:') || upper.includes('CDS:') ||
                upper.includes('NIFTY') || upper.includes('BANKNIFTY') || upper.includes('FINNIFTY') ||
                upper.includes('SENSEX') || upper.includes('BANKEX') || upper.includes('INDIAVIX') ||
                upper.includes('RELIANCE') || upper.includes('TCS') || upper.includes('INFY') ||
                upper.endsWith('-EQ') || upper.endsWith('-INDEX')
            ) {
                return 'fyers';
            }
            if (window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function') {
                return window.TradingEngine.getMarketType(activeSym) === 'indian' ? 'fyers' : 'mt5';
            }
            return 'mt5';
        }

        _getQuickJumpIconSvg(subId) {
            const icons = {
                positions: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 5.5L8 2.5l6 3-6 3-6-3z"/><path d="M2 8.5l6 3 6-3"/><path d="M2 11.5l6 3 6-3"/></svg>',
                orders: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="5.5"/><path d="M8 4.8v3.5l2.4 1.4"/></svg>',
                fleet: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="3.5" cy="8" r="1.7"/><circle cx="12.5" cy="4" r="1.7"/><circle cx="12.5" cy="12" r="1.7"/><path d="M5 7.2l5.9-2.5M5 8.8l5.9 2.5"/></svg>',
                all_accounts: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2 6.5h12M10.5 9.5h2"/></svg>',
                prop_rules: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 1.8l5 2v4c0 3.3-2.1 5.6-5 6.5-2.9-.9-5-3.2-5-6.5v-4l5-2z"/><path d="M5.7 8l1.6 1.6 3-3.2"/></svg>',
                ledger: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="2" width="10" height="12" rx="1.5"/><path d="M5.5 5.5h5M5.5 8.2h5M5.5 11h3"/></svg>',
                history: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 4.5V2.5M3 4.5H5M3 4.5A5.5 5.5 0 1 1 2.7 9.5"/><path d="M8 5.2v3l2 1.2"/></svg>',
                activity: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1.8 8.5h2.7l1.6-4 2.5 7 1.7-3h3.9"/></svg>',
            };
            return icons[subId] || '';
        }

        _renderQuickJumpsForTab(id) {
            const refs = this.tabEls.get(id);
            if (!refs) return;
            const wrap = refs.qjumpWrap;
            if (refs.groupEl) refs.groupEl.classList.remove('is-hover-expanded', 'is-connected');
            if (wrap && wrap.childElementCount > 0) {
                wrap.classList.remove('has-idle-items');
                wrap.innerHTML = '';
                refs.qjumpBtns.clear();
                refs.qjumpSig = '';
            }
        }

        _renderQuickJumps() {
            for (const id of this.tabOrder) {
                this._renderQuickJumpsForTab(id);
            }
        }

        registerBuiltInTabs() {
            const icons = {
                mt5: `<svg width="14" height="14" viewBox="0 0 56 56" xmlns="http://www.w3.org/2000/svg"><rect width="56" height="56" rx="10" fill="#16324F"/><path d="M10 38c3.5-8.5 9-14 14-14 3.5 0 5 2.8 5 6.5 0 4.5-3.2 7.5-7 7.5-2.8 0-4.8-1.5-5.6-3.8" fill="none" stroke="#38BDF8" stroke-width="5.2" stroke-linecap="round"/><path d="M21 20c4-4.5 9.5-7 14.5-5.5 4.2 1.3 6.5 5.4 5.5 10-.9 4-4.4 7-8.8 7-3.2 0-5.4-1.6-6.2-4" fill="none" stroke="#22C55E" stroke-width="5" stroke-linecap="round"/><path d="M28 40c5-1 10-4.5 15-12l3-4.5" fill="none" stroke="#F59E0B" stroke-width="5.2" stroke-linecap="round"/><circle cx="45" cy="21" r="3.5" fill="#FBBF24"/></svg>`,
                fyers: `<svg width="14" height="14" viewBox="0 0 56 56" xmlns="http://www.w3.org/2000/svg"><rect width="56" height="56" rx="8" fill="#436AF5"/><path d="M27 45V16H8l3.81 5.49h10.75v3.31h-9.25l3.19 4.52h6.06v9.53L27 45ZM30 45V16h18l-3.61 5.49H34.2v3.31h8.77l-3.02 4.52H34.2v9.53L30 45Z" fill="#fff"/></svg>`,
                paper: `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 56 56"><path fill="#2e2e2e" d="M48 0H8a8 8 0 0 0-8 8v40a8 8 0 0 0 8 8h40a8 8 0 0 0 8-8V8a8 8 0 0 0-8-8"/><path fill="#fff" d="M24 37h-7V26h-7v-7h14zm21.5-18L38 37h-8l7.5-18zM30 27a4 4 0 1 0 0-8 4 4 0 0 0 0 8"/></svg>`
            };
            const makeBrokerTab = (id, title, order) => ({
                id,
                title,
                order,
                visible: false,
                canDetach: false,
                icon: icons[id] || icons.paper,
                mount: (slot) => {
                    if (window.TVBrokerPanel) window.TVBrokerPanel.mount(id, slot);
                },
                unmount: () => {
                    if (window.TVBrokerPanel) window.TVBrokerPanel.unmount(id);
                }
            });

            this.registerTab(makeBrokerTab('mt5', '', 10));
            this.registerTab(makeBrokerTab('fyers', '', 20));
            this.registerTab(makeBrokerTab('paper', '', 30));

            this.registerTab({
                id: 'strategy',
                title: 'Strategy Tester',
                order: 40,
                visible: this.hasActiveStrategy(),
                canDetach: true,
                icon: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`,
                mount: (slot) => {
                    if (window.TVBrokerPanel && typeof window.TVBrokerPanel.restorePnlAutoFullscreenIfNeeded === 'function') {
                        window.TVBrokerPanel.restorePnlAutoFullscreenIfNeeded('strategy');
                    }
                    const st = window.StrategyTesterUI;
                    if (!st || !st.container) return;
                    if (st.isDetached) {
                        st.isDetached = false;
                        st.isCollapsed = false;
                        st.isFullscreen = false;
                        st.container.classList.remove('detached', 'collapsed', 'fullscreen');
                    }
                    if (st.container.parentElement !== slot) {
                        slot.appendChild(st.container);
                    }
                    st.container.style.display = 'flex';
                    st.updateHeaderActionButtons();
                    if (st.currentData) st.renderActiveTab();
                    this.updateTab('strategy', { subBadge: '' });
                },
                unmount: () => {
                    const st = window.StrategyTesterUI;
                    if (!st || !st.container || st.isDetached) return;
                    st.container.style.display = 'none';
                },
                detach: () => {
                    const st = window.StrategyTesterUI;
                    if (!st || !st.container) return;
                    if (!st.isDetached) {
                        if (st.container.parentElement !== document.body) {
                            document.body.appendChild(st.container);
                        }
                        st.toggleDetach();
                        st.container.style.display = 'flex';
                        this.updateTab('strategy', { subBadge: 'Floating' });
                        this.openTab(this.getPreferredBrokerTabId(), { ifOpen: true });
                    }
                }
            });
        }

        getBrokerOnlineFlags() {
            const mt5Api = window.MT5API;
            const mt5Acc = mt5Api && typeof mt5Api.getActiveAccount === 'function'
                ? mt5Api.getActiveAccount()
                : (mt5Api && Array.isArray(mt5Api.accounts) ? mt5Api.accounts[0] : null);
            const mt5Online = Boolean(
                mt5Api && mt5Api.isConnected && mt5Acc &&
                mt5Acc.connected !== false && mt5Acc.is_connected !== false
            );
            const fApi = window.FyersAPI;
            const fAcc = fApi && typeof fApi.getActiveAccount === 'function' ? fApi.getActiveAccount() : null;
            const fExp = Boolean(!fAcc || (fApi && typeof fApi.isAccountExpired === 'function' && fApi.isAccountExpired(fAcc)));
            const fyersOnline = Boolean(fAcc && !fExp);
            return { mt5Online, fyersOnline };
        }

        isTabAvailable(id) {
            if (!id || !this.tabs.has(id)) return false;
            const tab = this.tabs.get(id);
            if (!tab || !tab.visible) return false;
            if (id === 'mt5') return this.getBrokerOnlineFlags().mt5Online;
            if (id === 'fyers') return this.getBrokerOnlineFlags().fyersOnline;
            if (id === 'paper') return true;
            if (id === 'strategy') {
                const st = window.StrategyTesterUI;
                return Boolean(this.hasActiveStrategy() && !(st && st.isDetached));
            }
            return Boolean(tab.visible);
        }

        getPreferredBrokerTabId() {
            const isTabPaper = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
            if (isTabPaper) return 'paper';
            const chartBroker = this.getChartBrokerId();
            if (this.isTabAvailable(chartBroker)) return chartBroker;
            if (this.tabs.has('paper')) return 'paper';
            return chartBroker;
        }

        resolvePreferredTabId() {
            const isTabPaper = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
            if (!this.isOpen) {
                return this.getPreferredBrokerTabId();
            }
            if (isTabPaper) {
                if (this.userSelectedTabId && this.isTabAvailable(this.userSelectedTabId)) {
                    return this.userSelectedTabId;
                }
                return 'paper';
            }
            if (this.userSelectedTabId && this.isTabAvailable(this.userSelectedTabId)) {
                return this.userSelectedTabId;
            }
            return this.getPreferredBrokerTabId();
        }

        syncActiveTabForAvailability() {
            const isTabPaper = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
            const chartBroker = this.getChartBrokerId();
            this.setBrokerTabOrderForPaper(isTabPaper, chartBroker);
            const curPref = isTabPaper ? 'paper' : chartBroker;
            const prefChanged = (this._lastPrefBrokerId !== undefined && this._lastPrefBrokerId !== curPref);
            if (prefChanged || !this.isOpen) {
                this.userSelectedTabId = null;
                this._inspectingUnavailableTabId = null;
            }
            this._lastPrefBrokerId = curPref;
            if (this._inspectingUnavailableTabId) {
                if (this._inspectingUnavailableTabId === this.activeTabId && !this.isTabAvailable(this._inspectingUnavailableTabId)) {
                    return;
                }
                if (this.isTabAvailable(this._inspectingUnavailableTabId)) {
                    this._inspectingUnavailableTabId = null;
                }
            }
            const desiredId = this.resolvePreferredTabId();
            if (!desiredId || desiredId === this.activeTabId) return;
            this.activeTabId = desiredId;
            this.applyTheme();
            this.renderTabs(false);
            if (this.isOpen) {
                this.mountTab(desiredId);
            }
            this.updateWindowButtons();
            this.saveState();
            if (window.TVBrokerPanel && typeof window.TVBrokerPanel.syncBadgesToDock === 'function') {
                window.TVBrokerPanel.syncBadgesToDock();
            }
        }

        hasActiveStrategy() {
            if (window.TVPaperStrategyTabs && typeof window.TVPaperStrategyTabs.isUnifiedMode === 'function' && window.TVPaperStrategyTabs.isUnifiedMode()) {
                return false;
            }
            const st = window.StrategyTesterUI;
            if (!st) return false;
            if (st.currentData) return true;
            if (window.StrategyEngine && window.StrategyEngine.instances && window.StrategyEngine.instances.size > 0) return true;
            if (window.TVStrategyTesterBridge && typeof window.TVStrategyTesterBridge.hasAttachedStrategy === 'function' && window.TVStrategyTesterBridge.hasAttachedStrategy()) return true;
            return Boolean(st.container && st.container.style.display !== 'none');
        }

        _waitForBrokerStatusOnBoot() {
            if (this._bootStatusWaited) return Promise.resolve();
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const waitForSymbol = () => new Promise((resolve) => {
                if (this._getActiveChartSymbol() || window.__tvChartReady) { resolve(); return; }
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    clearTimeout(t);
                    clearInterval(iv);
                    resolve();
                };
                const t = setTimeout(finish, 900);
                const iv = setInterval(() => {
                    if (this._getActiveChartSymbol() || window.__tvChartReady) finish();
                }, 40);
                window.addEventListener('tv:chartReady', finish, { once: true });
            });
            return waitForSymbol().then(async () => {
                const chartBroker = this.getChartBrokerId();
                if (chartBroker === 'mt5' && window.MT5API) {
                    const m = window.MT5API;
                    const hasBridgeCfg = Boolean((Array.isArray(m.endpoints) && m.endpoints.length > 0) || (Array.isArray(m.accounts) && m.accounts.length > 0));
                    if (hasBridgeCfg && !m.isConnected) {
                        await new Promise((resolve) => {
                            let done = false;
                            const finish = () => {
                                if (done) return;
                                done = true;
                                clearTimeout(t);
                                window.removeEventListener('mt5_accounts_updated', onUpd);
                                resolve();
                            };
                            const onUpd = () => finish();
                            const t = setTimeout(finish, 1100);
                            window.addEventListener('mt5_accounts_updated', onUpd, { once: true });
                        });
                    }
                } else if (chartBroker === 'fyers' && window.FyersAPI) {
                    const f = window.FyersAPI;
                    if (f.accountStream && f.accountStream._restorePromise) {
                        await Promise.race([f.accountStream._restorePromise, delay(350)]).catch(() => {});
                    }
                    if (f._isRefreshing) {
                        await new Promise((resolve) => {
                            let done = false;
                            const finish = () => {
                                if (done) return;
                                done = true;
                                clearTimeout(t);
                                window.removeEventListener('fyers_connection_status', finish);
                                resolve();
                            };
                            const t = setTimeout(finish, 800);
                            window.addEventListener('fyers_connection_status', finish, { once: true });
                        });
                    }
                }
                this._bootStatusWaited = true;
            });
        }

        async applyInitialExistingPanels() {
            if (this._bootRevealPromise) return await this._bootRevealPromise;
            this._bootRevealPromise = (async () => {
                await this._waitForBrokerStatusOnBoot();
                if (window.TVBrokerPanel && typeof window.TVBrokerPanel.syncBadgesToDock === 'function') {
                    window.TVBrokerPanel.syncBadgesToDock();
                }
                if (this._manualBootOverride) {
                    this._bootRevealed = true;
                    if (this.root) this.root.classList.remove('tv-dock-boot-hidden');
                    this.renderTabs(false);
                    this.updateWindowButtons();
                    this.syncLayout();
                    return;
                }

                const st = window.StrategyTesterUI;
                let forcedOpenStrategy = false;
                if (st && st.container && this.hasActiveStrategy()) {
                    this.syncStrategyTab({ name: st.currentData && st.currentData.strategyName, detached: st.isDetached });
                    if (!st.isDetached && st.container.style.display !== 'none' && !st.isCollapsed) {
                        this.activeTabId = 'strategy';
                        forcedOpenStrategy = true;
                    }
                }
                if (!forcedOpenStrategy) {
                    const isTabPaper = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
                    const chartBroker = this.getChartBrokerId();
                    const curPref = isTabPaper ? 'paper' : (this.isTabAvailable(chartBroker) ? chartBroker : 'paper');
                    this._lastPrefBrokerId = curPref;
                    this.setBrokerTabOrderForPaper(isTabPaper, chartBroker);
                    if (this.userSelectedTabId && !this.isTabAvailable(this.userSelectedTabId)) {
                        this.userSelectedTabId = null;
                    }
                    this.activeTabId = this.resolvePreferredTabId();
                }

                this._bootRevealed = true;
                if (this.root) this.root.classList.remove('tv-dock-boot-hidden');
                this.applyTheme();
                this.renderTabs(true);

                // Re-apply last open state only AFTER page + chart + broker status are confirmed; never override explicit closed state
                if ((forcedOpenStrategy && this._savedWasOpen !== false) || this._savedWasOpen) {
                    this.openTab(this.activeTabId, { autoSync: true, fromBootRestore: true });
                } else {
                    this.isOpen = false;
                    this.updateWindowButtons();
                    this.syncLayout();
                }
            })();
            try {
                return await this._bootRevealPromise;
            } finally {
                this._bootRevealPromise = null;
            }
        }

        getVisibleTabs() {
            return this.tabOrder
                .map((id) => this.tabs.get(id))
                .filter((t) => t && t.visible);
        }

        _createTabButton(tab) {
            const groupEl = document.createElement('div');
            groupEl.className = 'tv-dock-tab-group';
            groupEl.dataset.dockGroup = tab.id;

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tv-dock-tab-btn';
            btn.dataset.dockTab = tab.id;

            const iconSpan = document.createElement('span');
            iconSpan.style.cssText = 'display:inline-flex;align-items:center;flex-shrink:0;';
            iconSpan.innerHTML = tab.icon || '';

            const titleEl = document.createElement('span');
            const liveEl = document.createElement('span');
            liveEl.className = 'tv-dock-tab-live';
            liveEl.style.display = 'none';
            const liveMainEl = document.createElement('span');
            liveMainEl.className = 'tv-dock-live-main';
            const liveDeltaEl = document.createElement('span');
            liveDeltaEl.className = 'tv-dock-live-delta';
            liveDeltaEl.style.display = 'none';
            liveEl.append(liveMainEl, liveDeltaEl);

            const badgeEl = document.createElement('span');
            badgeEl.className = 'tv-dock-tab-badge';
            badgeEl.style.display = 'none';

            const subEl = document.createElement('span');
            subEl.className = 'tv-dock-tab-sub';
            subEl.style.display = 'none';

            btn.append(iconSpan, titleEl, liveEl, badgeEl, subEl);

            const qjumpWrap = document.createElement('div');
            qjumpWrap.className = 'tv-dock-quick-jumps';
            qjumpWrap.dataset.qjumpTab = tab.id;
            if (tab.id === 'mt5') qjumpWrap.id = 'tv-dock-quick-jumps';
            groupEl.append(btn, qjumpWrap);

            // Reveal extra quick-jump buttons ONLY after hover & hold (~360ms), never on transient mouse pass
            let holdOpenTimer = null;
            let holdCloseTimer = null;
            let lastMoveX = null;
            let lastMoveY = null;
            const cancelOpen = () => {
                if (holdOpenTimer) { clearTimeout(holdOpenTimer); holdOpenTimer = null; }
            };
            const cancelClose = () => {
                if (holdCloseTimer) { clearTimeout(holdCloseTimer); holdCloseTimer = null; }
            };
            const scheduleExpand = (delayMs = 360) => {
                if (this.isOpen || !groupEl.classList.contains('is-connected')) return;
                if (groupEl.classList.contains('is-hover-expanded')) return;
                cancelOpen();
                holdOpenTimer = setTimeout(() => {
                    holdOpenTimer = null;
                    if (!this.isOpen && groupEl.classList.contains('is-connected')) {
                        groupEl.classList.add('is-hover-expanded');
                    }
                }, delayMs);
            };
            groupEl.addEventListener('pointerenter', (e) => {
                if (e && e.pointerType === 'touch') return;
                cancelClose();
                lastMoveX = e ? e.clientX : null;
                lastMoveY = e ? e.clientY : null;
                scheduleExpand(360);
            });
            groupEl.addEventListener('pointermove', (e) => {
                if (!e || e.pointerType === 'touch' || this.isOpen) return;
                if (groupEl.classList.contains('is-hover-expanded')) return;
                if (lastMoveX !== null && lastMoveY !== null) {
                    const step = Math.hypot(e.clientX - lastMoveX, e.clientY - lastMoveY);
                    if (step > 10) {
                        scheduleExpand(340);
                    }
                }
                lastMoveX = e.clientX;
                lastMoveY = e.clientY;
            }, { passive: true });
            groupEl.addEventListener('pointerleave', () => {
                cancelOpen();
                lastMoveX = null;
                lastMoveY = null;
                if (groupEl.classList.contains('is-hover-expanded')) {
                    cancelClose();
                    holdCloseTimer = setTimeout(() => {
                        holdCloseTimer = null;
                        groupEl.classList.remove('is-hover-expanded');
                    }, 180);
                }
            });
            groupEl._tvCollapseHover = () => {
                cancelOpen();
                cancelClose();
                groupEl.classList.remove('is-hover-expanded');
            };

            this.tabEls.set(tab.id, { groupEl, btn, qjumpWrap, qjumpBtns: new Map(), qjumpSig: '', titleEl, liveEl, liveMainEl, liveDeltaEl, badgeEl, subEl });
            this._patchTabButton(tab.id);
            return groupEl;
        }

        _activateTabByClick(tabId, source = 'click', gesture = null) {
            if (!tabId) return;
            this._lastTabClickAt = Date.now();
            const isFloatingStrategy = tabId === 'strategy' && Boolean(window.StrategyTesterUI && window.StrategyTesterUI.isDetached);
            const isActive = tabId === this.activeTabId;
            const prevOpen = this.isOpen;
            const prevActive = this.activeTabId;
            let action = 'openTab';
            if (isFloatingStrategy) {
                this.openTab('strategy', { userInitiated: true, source });
                action = 'open_floating_strategy';
            } else if (isActive && this.isOpen) {
                this.collapse('tab_toggle');
                action = 'collapse';
            } else {
                this.openTab(tabId, { userInitiated: true, source });
                action = 'open';
            }
            recordUiDiag('dock', 'tab_activated', {
                tabId,
                source,
                seq: gesture ? gesture.seq : null,
                action,
                wasOpen: prevOpen,
                wasActive: prevActive,
                nowOpen: this.isOpen,
                nowActive: this.activeTabId
            });
        }

        _patchTabButton(id) {
            const tab = this.tabs.get(id);
            const refs = this.tabEls.get(id);
            if (!tab || !refs) return;
            const theme = this.getTheme();
            const isActive = id === this.activeTabId;

            refs.btn.style.display = tab.visible ? 'inline-flex' : 'none';
            if (refs.groupEl) refs.groupEl.style.display = tab.visible ? 'inline-flex' : 'none';
            if (this.isOpen && refs.groupEl && typeof refs.groupEl._tvCollapseHover === 'function') {
                refs.groupEl._tvCollapseHover();
            }
            const isTabPaper = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
            refs.btn.classList.toggle('active', isActive);
            refs.btn.classList.toggle('is-selected-open', Boolean(isActive && this.isOpen));
            refs.btn.classList.toggle('is-selected-closed', Boolean(isActive && !this.isOpen));
            const subTxt = String(tab.subBadge || ''), isOff = Boolean((id === 'mt5' || id === 'fyers') && tab.connected === false);
            refs.btn.classList.toggle('is-paper-active', Boolean(isActive && id === 'paper' && isTabPaper));
            refs.btn.classList.toggle('is-offline', isOff); refs.btn.classList.toggle('is-degraded', Boolean(!isOff && /STALL|DEGRAD|DNS|OFFLINE|REST|⚠/i.test(subTxt)));
            refs.btn.classList.toggle('is-algo-off', Boolean(tab.algoOff && !isOff)); refs.btn.classList.toggle('is-inspecting', /Inspecting/i.test(subTxt));
            if (tab.liveTitle && refs.btn.title !== tab.liveTitle) {
                refs.btn.title = tab.liveTitle;
            }
            // Clear any legacy inline visual overrides so CSS hover/active stays crisp without flicker
            refs.btn.style.background = '';
            refs.btn.style.color = '';
            refs.btn.style.borderColor = '';
            refs.btn.style.borderTop = '';
            refs.btn.style.borderBottom = '';

            if (refs.titleEl.textContent !== (tab.title || '')) {
                refs.titleEl.textContent = tab.title || '';
            }
            refs.titleEl.style.display = tab.title ? 'inline' : 'none';

            const activeLiveText = this.isOpen
                ? (tab.openLiveText || tab.liveText)
                : (tab.closedLiveText || tab.liveText);

            const rawCtxTitle = String(tab.liveTitle || '').split('·')[0].trim();
            const liveCtxKey = `${rawCtxTitle}|${tab.connected ? 1 : 0}|${tab.badge ? 1 : 0}|${this.isOpen ? 1 : 0}`;
            if (refs._liveCtxKey !== liveCtxKey) {
                refs._liveCtxKey = liveCtxKey;
                refs._liveHighPx = 0;
                refs._mainHighPx = 0;
                refs._btnHighPx = 0;
            }

            if (activeLiveText) {
                const parenIdx = activeLiveText.indexOf(' (');
                const hasDelta = parenIdx > 0 && activeLiveText.endsWith(')') && tab.liveColor && tab.liveColor !== theme.text && tab.liveColor !== theme.textMuted;
                const mainPart = hasDelta ? activeLiveText.slice(0, parenIdx) : activeLiveText;
                const deltaPart = hasDelta ? activeLiveText.slice(parenIdx + 1) : '';
                if (refs.liveMainEl.textContent !== mainPart) refs.liveMainEl.textContent = mainPart;
                refs.liveMainEl.style.color = hasDelta ? theme.text : (tab.liveColor || theme.text);
                if (deltaPart) {
                    if (refs.liveDeltaEl.textContent !== deltaPart) refs.liveDeltaEl.textContent = deltaPart;
                    refs.liveDeltaEl.style.color = tab.liveColor;
                    refs.liveDeltaEl.style.display = 'inline-block';
                } else {
                    if (refs.liveDeltaEl.textContent !== '') refs.liveDeltaEl.textContent = '';
                    refs.liveDeltaEl.style.display = 'none';
                }
                // Keep balance, PnL & badge tight together (zero large gap) while preventing tick-to-tick .00/digit jitter
                const isMobile = (window.innerWidth || 1200) <= 640;
                if (refs.btn.style.minWidth) refs.btn.style.minWidth = '';
                if (refs.liveEl.style.minWidth) refs.liveEl.style.minWidth = '';
                if (!isMobile) {
                    const toShape = (str, withSign = false) => {
                        const s = String(str || '');
                        if (!s) return '';
                        const hasParen = s.startsWith('(') && s.endsWith(')');
                        const inner = hasParen ? s.slice(1, -1) : s;
                        let masked = inner.replace(/\d/g, '8').replace(/[+−-]/g, '−');
                        if (!masked.includes('.')) masked += '.88';
                        else masked = masked.replace(/\.8$/, '.88');
                        if (withSign && !masked.startsWith('−')) masked = '−' + masked;
                        return hasParen ? `(${masked})` : masked;
                    };
                    const mShape = toShape(mainPart, hasDelta ? false : /^[+−-]/.test(mainPart));
                    const mW = mShape ? Math.ceil(measureDockLiveSpanPx(mShape)) : 0;
                    const dShape = deltaPart ? toShape(deltaPart, true) : '';
                    const dW = dShape ? Math.ceil(measureDockLiveSpanPx(dShape)) : 0;
                    const mWStr = mW > 0 ? `${mW}px` : '';
                    const dWStr = dW > 0 ? `${dW}px` : '';
                    if (refs.liveMainEl.style.minWidth !== mWStr) refs.liveMainEl.style.minWidth = mWStr;
                    if (refs.liveDeltaEl.style.minWidth !== dWStr) refs.liveDeltaEl.style.minWidth = dWStr;
                } else {
                    if (refs.liveMainEl.style.minWidth) refs.liveMainEl.style.minWidth = '';
                    if (refs.liveDeltaEl.style.minWidth) refs.liveDeltaEl.style.minWidth = '';
                }
                refs.liveEl.style.color = theme.text;
                refs.liveEl.style.display = 'inline-flex';
            } else {
                refs._liveHighPx = 0;
                refs._mainHighPx = 0;
                refs._btnHighPx = 0;
                if (refs.btn.style.minWidth) refs.btn.style.minWidth = '';
                if (refs.liveMainEl.textContent !== '') refs.liveMainEl.textContent = '';
                if (refs.liveDeltaEl.textContent !== '') refs.liveDeltaEl.textContent = '';
                refs.liveMainEl.style.minWidth = '';
                refs.liveDeltaEl.style.minWidth = '';
                refs.liveEl.style.minWidth = '';
                refs.liveDeltaEl.style.display = 'none';
                refs.liveEl.style.display = 'none';
            }

            if (tab.badge) {
                if (refs.badgeEl.textContent !== tab.badge) refs.badgeEl.textContent = tab.badge;
                const badgeAccent = (id === 'paper' && isTabPaper) ? '#7c3aed' : theme.accent;
                refs.badgeEl.style.background = isActive ? badgeAccent : (theme.isDark ? '#2a2e39' : '#131722');
                refs.badgeEl.style.color = '#ffffff';
                if (refs.badgeEl.style.marginLeft) refs.badgeEl.style.marginLeft = '';
                refs.badgeEl.classList.toggle('has-other-active', Number(tab.otherActiveCount || 0) > 0);
                refs.badgeEl.style.display = 'inline-block';
            } else {
                refs.badgeEl.style.marginLeft = '';
                refs.badgeEl.classList.remove('has-other-active');
                refs.badgeEl.style.display = 'none';
            }

            if (tab.subBadge) {
                if (refs.subEl.textContent !== tab.subBadge) refs.subEl.textContent = tab.subBadge;
                const p = (bg, c, bd) => { const s = refs.subEl.style; s.background = bg; s.color = c; s.padding = bg ? '1px 6px' : ''; s.borderRadius = bg ? '999px' : ''; s.border = bd ? `1px solid ${bd}` : ''; s.fontWeight = bg ? '700' : ''; };
                if (tab.algoOff || /Algo OFF|OFFLINE|EXPIRED/i.test(subTxt)) p('rgba(242,54,69,0.14)', '#f23645', 'rgba(242,54,69,0.4)');
                else if (subTxt.startsWith('⚠') || /STALL|DEGRAD|DNS|REST/i.test(subTxt)) p('rgba(245,158,11,0.18)', '#d97706', 'rgba(245,158,11,0.4)');
                else if (/Inspecting/i.test(subTxt)) p('rgba(41,98,255,0.12)', '#2962ff', 'rgba(41,98,255,0.38)');
                else if (/^WS$/i.test(subTxt)) p('rgba(8,153,129,0.12)', '#089981', 'rgba(8,153,129,0.35)');
                else if (/^IDLE$/i.test(subTxt)) p('rgba(120,123,134,0.14)', '#787b86', 'rgba(120,123,134,0.35)');
                else p('', '', '');
                refs.subEl.style.display = 'inline-block';
            } else { refs.subEl.style.display = 'none'; } window.TVDockEnhance?.enhanceTab?.(this, id, refs, tab);
        }

        renderTabs(forceOrder = false) {
            if (!this.tabsEl) return;
            const visible = this.getVisibleTabs();
            if (!visible.some((t) => t.id === this.activeTabId) && visible.length) {
                this.activeTabId = visible[0].id;
            }

            const orderSig = this.tabOrder.join(',');
            const existingOrder = Array.from(this.tabsEl.children).map((el) => el && el.dataset && el.dataset.dockGroup).filter(Boolean).join(',');
            if (orderSig !== existingOrder || forceOrder && orderSig !== this._renderedOrderSig) {
                this._renderedOrderSig = orderSig;
                for (const id of this.tabOrder) {
                    const tab = this.tabs.get(id);
                    if (!tab) continue;
                    let refs = this.tabEls.get(id);
                    if (!refs) {
                        this._createTabButton(tab);
                        refs = this.tabEls.get(id);
                    }
                    if (refs && refs.groupEl) {
                        this.tabsEl.appendChild(refs.groupEl);
                    }
                }
            } else {
                this._renderedOrderSig = orderSig;
            }
            const visIds = visible.map((t) => t.id);
            const lastVisId = visIds[visIds.length - 1] || null;
            const leftVisIds = visIds.filter((id) => id !== 'paper' && id !== 'strategy');
            const lastLeftId = (visIds.includes('paper') && leftVisIds.length) ? leftVisIds[leftVisIds.length - 1] : null;
            for (const id of this.tabOrder) {
                this._patchTabButton(id);
                const refs = this.tabEls.get(id);
                const tab = this.tabs.get(id);
                if (refs && refs.groupEl) {
                    refs.groupEl.classList.toggle('has-next-visible-tab', Boolean(tab && tab.visible && id !== lastVisId));
                    refs.groupEl.classList.toggle('is-before-paper', Boolean(tab && tab.visible && id === lastLeftId));
                }
            }
            this._renderQuickJumps(); this.syncResponsiveStatusSlot(); window.TVDockEnhance?.renderContextBar?.(this);
        }

        mountTab(id) {
            const target = this.tabs.get(id);
            if (!target) return;
            const targetSlot = this.slots.get(id);
            for (const [tid, slot] of this.slots.entries()) {
                if (tid === id) continue;
                slot.classList.remove('active');
                const t = this.tabs.get(tid);
                if (t && typeof t.unmount === 'function') {
                    try { t.unmount(slot, this); } catch (_) {}
                }
            }
            if (targetSlot) {
                targetSlot.classList.add('active');
                if (typeof target.mount === 'function') {
                    try { target.mount(targetSlot, this); } catch (err) { console.error(`[TVBottomDock] mount ${id}:`, err); }
                }
            }
        }

        openTab(id, opts = {}) {
            if (opts?.ifOpen && !this.isOpen) { if (id && this.tabs.has(id)) { this.activeTabId = id; this.renderTabs(false); this.updateWindowButtons(); this.saveState(); } return; }
            if (!opts || opts.fromBootRestore !== true) {
                this._manualBootOverride = true;
            }
            if (!this._bootRevealed) {
                this._bootRevealed = true;
                if (this.root) this.root.classList.remove('tv-dock-boot-hidden');
                if (window.TVBrokerPanel && typeof window.TVBrokerPanel.syncBadgesToDock === 'function') {
                    window.TVBrokerPanel.syncBadgesToDock();
                }
            }
            const pendingRestore = (!opts || opts.autoSync !== true) ? this._chartJumpRestore : null;
            if (pendingRestore && (!opts.fromToggle && id && id !== pendingRestore.activeTabId)) {
                this._chartJumpRestore = null;
            }
            const activeRestore = (pendingRestore && (opts.fromToggle || !id || id === pendingRestore.activeTabId)) ? pendingRestore : null;
            if (activeRestore) {
                this._chartJumpRestore = null;
                this.height = Math.max(MIN_HEIGHT, Number(activeRestore.height || this.height || 310));
                if (window.TVBrokerPanel && activeRestore.subTab && window.TVBrokerPanel.subTabs) {
                    window.TVBrokerPanel.subTabs[activeRestore.activeTabId] = activeRestore.subTab;
                }
                if (window.TVBrokerPanel && activeRestore.wideTabPreState !== undefined) {
                    window.TVBrokerPanel._wideTabPreState = activeRestore.wideTabPreState;
                }
            }
            const targetId = activeRestore ? activeRestore.activeTabId : (this.tabs.has(id) ? id : this.resolvePreferredTabId());
            const tab = this.tabs.get(targetId);
            if (!tab) return;
            if (!tab.visible) tab.visible = true;
            if (!opts || (opts.autoSync !== true && opts.fromBootRestore !== true)) {
                this.userSelectedTabId = targetId;
                this._inspectingUnavailableTabId = this.isTabAvailable(targetId) ? null : targetId;
                const isTabPaperNow = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
                this._lastPrefBrokerId = isTabPaperNow ? 'paper' : this.getChartBrokerId();
            }
            const targetSlot = this.slots.get(targetId);
            const slotIsActive = Boolean(targetSlot && targetSlot.classList.contains('active'));
            const wasSame = this.isOpen && this.activeTabId === targetId && slotIsActive;
            this.activeTabId = targetId;
            this.isOpen = true;
            if (!wasSame) {
                if (typeof tab.beforeOpen === 'function') {
                    try { tab.beforeOpen(this); } catch (_) {}
                }
                this.applyTheme();
                this.renderTabs(false);
                this.mountTab(targetId);
                if (activeRestore && activeRestore.isFullscreen) {
                    this.setFullscreen(true, { skipMount: true });
                } else {
                    this.updateWindowButtons();
                    this.syncLayout();
                }
                this.saveState();
                if (activeRestore && Number(activeRestore.scrollTop) > 0 && targetSlot) {
                    const restoreY = Number(activeRestore.scrollTop);
                    const applyScroll = () => {
                        const b = targetSlot.querySelector('.tv-bp-body');
                        if (b) b.scrollTop = restoreY;
                    };
                    requestAnimationFrame(() => {
                        applyScroll();
                        setTimeout(applyScroll, 60);
                    });
                }
            } else if (opts && opts.userInitiated) {
                this.saveState();
            }
        }

        setChartJumpExtra(extra) {
            if (!extra || typeof extra !== 'object') return;
            if (!this._chartJumpRestore) {
                this._chartJumpRestore = { activeTabId: this.activeTabId, isFullscreen: Boolean(this.isFullscreen), height: Number(this.height || 310), scrollTop: 0 };
            }
            Object.assign(this._chartJumpRestore, extra);
        }

        restoreAfterChartJump() {
            const snap = this._chartJumpRestore;
            if (snap && snap.prevSymbol && typeof snap.onRestoreChart === 'function') {
                try { snap.onRestoreChart(snap); } catch (_) {}
            }
            if (snap && snap.activeTabId) {
                this.openTab(snap.activeTabId, { fromToggle: true, userInitiated: true });
                return true;
            }
            if (!this.isOpen) {
                this.openTab(this.activeTabId, { fromToggle: true, userInitiated: true });
                return true;
            }
            return false;
        }

        minimizeForChartJump(extraMeta = null) {
            if (!this.isOpen || !this.root) return false;
            const vh = window.innerHeight || (document.documentElement ? document.documentElement.clientHeight : 0) || 800;
            const dockH = Math.round(this.root.getBoundingClientRect().height || 0);
            if (!this.isFullscreen && dockH <= (vh * 0.5)) {
                if (extraMeta && typeof extraMeta === 'object') {
                    this._chartJumpExtraOnly = extraMeta;
                }
                return false;
            }
            const curTabId = this.activeTabId;
            const slot = curTabId && this.slots ? this.slots.get(curTabId) : null;
            const bodyEl = slot ? slot.querySelector('.tv-bp-body') : null;
            const bp = window.TVBrokerPanel;
            this._chartJumpRestore = {
                activeTabId: curTabId,
                isFullscreen: Boolean(this.isFullscreen),
                height: Number(this.height || 310),
                subTab: (bp && bp.subTabs && curTabId) ? bp.subTabs[curTabId] : null,
                wideTabPreState: bp ? bp._wideTabPreState : null,
                scrollTop: bodyEl ? Number(bodyEl.scrollTop || 0) : 0,
                ...(extraMeta && typeof extraMeta === 'object' ? extraMeta : {})
            };
            recordUiDiag('dock', 'minimizeForChartJump', { activeTabId: curTabId, dockH, vh, isFullscreen: this.isFullscreen });
            this.isOpen = false;
            this.isFullscreen = false;
            if (this.root) this.root.classList.remove('dock-fullscreen');
            for (const [tid, sl] of this.slots.entries()) {
                sl.classList.remove('active');
                const t = this.tabs.get(tid);
                if (t && typeof t.unmount === 'function') {
                    try { t.unmount(sl, this); } catch (_) {}
                }
            }
            this.applyTheme();
            this.renderTabs(false);
            this.updateWindowButtons();
            this.syncLayout();
            this.saveState();
            return true;
        }

        collapse(reason = 'api') {
            recordUiDiag('dock', 'collapse', { reason, activeTab: this.activeTabId, wasOpen: this.isOpen });
            this._chartJumpRestore = null;
            this.isOpen = false;
            this.isFullscreen = false;
            this.userSelectedTabId = null;
            this._inspectingUnavailableTabId = null;
            const chartPrefId = this.getPreferredBrokerTabId();
            if (chartPrefId && this.tabs.has(chartPrefId) && this.tabs.get(chartPrefId).visible) {
                this.activeTabId = chartPrefId;
            }
            if (this.root) this.root.classList.remove('dock-fullscreen');
            for (const [tid, slot] of this.slots.entries()) {
                slot.classList.remove('active');
                const t = this.tabs.get(tid);
                if (t && typeof t.unmount === 'function') {
                    try { t.unmount(slot, this); } catch (_) {}
                }
            }
            this.applyTheme();
            this.renderTabs(false);
            this.updateWindowButtons();
            this.syncLayout();
            this.saveState();
        }

        toggleOpen() {
            if (this.isOpen) {
                this.collapse();
            } else {
                this.openTab(this.activeTabId, { fromToggle: true, userInitiated: true });
            }
        }

        setFullscreen(flag, opts = {}) {
            const next = Boolean(flag);
            if (!this.isOpen && next) this.isOpen = true;
            if (this.isFullscreen === next) return false;
            this.isFullscreen = next;
            if (this.root) {
                this.root.classList.toggle('dock-fullscreen', this.isFullscreen);
            }
            if (!opts.skipMount) this.mountTab(this.activeTabId);
            this.updateWindowButtons();
            this.syncLayout();
            return true;
        }

        toggleFullscreen() {
            const next = !this.isFullscreen;
            const res = this.setFullscreen(next);
            if (window.TVBrokerPanel && typeof window.TVBrokerPanel.onUserDockResized === 'function') {
                window.TVBrokerPanel.onUserDockResized({ isFullscreen: this.isFullscreen, height: this.height, fromToggle: true });
            }
            return res;
        }

        detachActiveTab() {
            const tab = this.tabs.get(this.activeTabId);
            if (tab && tab.canDetach && typeof tab.detach === 'function') {
                tab.detach(this);
            }
        }

        updateWindowButtons() {
            if (!this.root) return;
            this.root.classList.toggle('dock-open', this.isOpen);

            const tab = this.tabs.get(this.activeTabId);
            const detachBtn = this.root.querySelector('#tv-dock-btn-detach');
            const maxBtn = this.root.querySelector('#tv-dock-btn-maximize');
            const colBtn = this.root.querySelector('#tv-dock-btn-collapse');

            if (detachBtn) {
                const canDetach = Boolean(this.isOpen && !this.isFullscreen && tab && tab.canDetach);
                detachBtn.style.display = canDetach ? 'inline-flex' : 'none';
            }
            if (maxBtn) {
                maxBtn.style.display = this.isOpen ? 'inline-flex' : 'none';
                maxBtn.innerHTML = this.isFullscreen
                    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
                    : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>`;
                maxBtn.title = this.isFullscreen ? 'Restore size' : 'Maximize panel';
            }
            if (colBtn) {
                colBtn.style.display = this.isFullscreen ? 'none' : 'inline-flex';
                colBtn.innerHTML = this.isOpen
                    ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`
                    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;
                colBtn.title = this.isOpen ? 'Collapse to bottom bar' : 'Expand panel';
            }
        }

        bindResizer() {
            const handle = this.root.querySelector('#tv-dock-resizer');
            if (!handle) return;
            let dragging = false;
            let activePointerId = null;
            let activeTouchId = null;
            let startY = 0;
            let startH = 0;
            let didMove = false;

            const beginDrag = (clientY, pointerId = null, touchId = null) => {
                if (!this.isOpen) return;
                dragging = true;
                didMove = false;
                activePointerId = pointerId;
                activeTouchId = touchId;
                startY = Number(clientY) || 0;
                startH = this.isFullscreen ? (window.innerHeight || 800) : (this.height || 310);
                handle.classList.add('active');
                document.body.classList.add('st-resizing', 'st-resizing-ns');
                document.querySelectorAll('iframe').forEach((f) => { f.style.pointerEvents = 'none'; });
            };

            const applyDragY = (clientY) => {
                if (!dragging || !Number.isFinite(clientY)) return;
                if (!didMove && Math.abs(startY - clientY) < 4) return;
                didMove = true;
                const minH = (window.innerWidth || 1200) <= 720 ? 150 : MIN_HEIGHT;
                const winH = window.innerHeight || 800;
                const maxH = Math.floor(winH * 0.92);
                const rawNext = startH + (startY - clientY);
                if (rawNext >= Math.floor(winH * 0.96)) {
                    this.isFullscreen = true;
                    this.height = Math.max(minH, Math.min(maxH, this.height || 310));
                    if (this.root) this.root.classList.add('dock-fullscreen');
                    this.updateWindowButtons();
                } else {
                    if (this.isFullscreen) {
                        this.isFullscreen = false;
                        if (this.root) this.root.classList.remove('dock-fullscreen');
                        this.updateWindowButtons();
                    }
                    this.height = Math.max(minH, Math.min(maxH, rawNext));
                }
                this.syncLayout();
            };

            const endDrag = () => {
                if (!dragging) return;
                dragging = false;
                if (activePointerId !== null) {
                    try { handle.releasePointerCapture(activePointerId); } catch (_) {}
                }
                activePointerId = null;
                activeTouchId = null;
                handle.classList.remove('active');
                document.body.classList.remove('st-resizing', 'st-resizing-ns');
                document.querySelectorAll('iframe').forEach((f) => { f.style.pointerEvents = ''; });
                if (didMove) {
                    if (window.TVBrokerPanel && typeof window.TVBrokerPanel.onUserDockResized === 'function') {
                        window.TVBrokerPanel.onUserDockResized({ isFullscreen: this.isFullscreen, height: this.height, fromDrag: true });
                    }
                    this.saveState();
                    window.dispatchEvent(new Event('resize'));
                }
            };

            handle.addEventListener('pointerdown', (e) => {
                if (!this.isOpen) return;
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                if (e.pointerType === 'touch') return; // handled by non-passive touchstart below for iOS/Android stability
                beginDrag(e.clientY, e.pointerId, null);
                try { handle.setPointerCapture(e.pointerId); } catch (_) {}
                e.preventDefault();
                e.stopPropagation();
            });

            window.addEventListener('pointermove', (e) => {
                if (!dragging || activeTouchId !== null) return;
                if (activePointerId !== null && e.pointerId !== activePointerId) return;
                applyDragY(e.clientY);
            }, { passive: false });

            window.addEventListener('pointerup', (e) => {
                if (!dragging || activeTouchId !== null) return;
                if (activePointerId !== null && e.pointerId !== activePointerId) return;
                endDrag();
            });

            window.addEventListener('pointercancel', (e) => {
                if (!dragging || activeTouchId !== null) return;
                if (activePointerId !== null && e.pointerId !== activePointerId) return;
                endDrag();
            });

            handle.addEventListener('touchstart', (e) => {
                if (!this.isOpen) return;
                const t = e.changedTouches && e.changedTouches[0];
                if (!t) return;
                beginDrag(t.clientY, null, t.identifier);
                try { e.preventDefault(); e.stopPropagation(); } catch (_) {}
            }, { passive: false });

            window.addEventListener('touchmove', (e) => {
                if (!dragging || activeTouchId === null) return;
                const list = e.touches || e.changedTouches || [];
                for (let i = 0; i < list.length; i++) {
                    if (list[i].identifier === activeTouchId) {
                        applyDragY(list[i].clientY);
                        try { e.preventDefault(); e.stopPropagation(); } catch (_) {}
                        return;
                    }
                }
            }, { passive: false, capture: true });

            const onTouchEnd = (e) => {
                if (!dragging || activeTouchId === null) return;
                const list = e.changedTouches || [];
                for (let i = 0; i < list.length; i++) {
                    if (list[i].identifier === activeTouchId) {
                        endDrag();
                        return;
                    }
                }
            };
            window.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
            window.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });
            handle.addEventListener('dblclick', () => this.toggleOpen());
        }

        syncLayout() {
            if (!this.root) return;
            const ui = window.TradeUIInstance;
            const isMobOverlay = (window.innerWidth || 1200) <= 720;
            const isSideDocked = Boolean(ui && ui.isOrderTicketOpen && ui.dockMode === 'docked' && !isMobOverlay);
            const sideWidth = isSideDocked ? 315 : 0;
            const hideForLandscape = Boolean(window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isLandscapeChromeHidden === 'function' && window.TVDraftOrderModes.isLandscapeChromeHidden());
            const winH = window.innerHeight || 800;
            const rawOpenH = Math.round(this.height || 310);
            const effStripH = window.TVDockEnhance?.getEffectiveStripHeight ? window.TVDockEnhance.getEffectiveStripHeight(STRIP_HEIGHT) : STRIP_HEIGHT;
            const cappedOpenH = winH <= 540 ? Math.min(rawOpenH, Math.max(effStripH + 60, Math.round(winH * 0.44))) : rawOpenH;
            const dockHeight = (!this._bootRevealed || hideForLandscape) ? 0 : (this.isFullscreen ? winH : (this.isOpen ? Math.max(effStripH + 80, cappedOpenH) : effStripH));
            if (window.TVBarReplay && typeof window.TVBarReplay._syncBarPosition === 'function') {
                window.TVBarReplay._syncBarPosition(true);
            }
            let hubBottom = (this.isFullscreen || hideForLandscape) ? 8 : (dockHeight + 6);
            const rpBar = document.getElementById('tv-bar-replay-toolbar');
            if (rpBar && !this.isFullscreen && !hideForLandscape && rpBar.style.display !== 'none') {
                const rpRect = rpBar.getBoundingClientRect();
                if (rpRect && rpRect.height > 0 && rpRect.top > 0) {
                    hubBottom = Math.max(hubBottom, Math.round(winH - rpRect.top) + 6);
                }
            }
            ['tv-top-notice-hub', 'tv-back-notice-hub'].forEach((hid) => {
                const hub = document.getElementById(hid);
                if (!hub) return;
                const mobPad = (window.innerWidth || 1200) <= 720 ? 8 : 12;
                hub.style.bottom = `calc(${hubBottom}px + env(safe-area-inset-bottom, 0px))`;
                hub.style.left = (isSideDocked && ui.dockSide === 'left') ? `${sideWidth + mobPad}px` : `${mobPad}px`;
                hub.style.right = (isSideDocked && ui.dockSide === 'right') ? `${sideWidth + mobPad}px` : `${mobPad}px`;
                hub.style.width = 'auto';
            });

            if (!this.isFullscreen) {
                this.root.style.height = `${dockHeight}px`;
                if (isSideDocked && ui.dockSide === 'right') {
                    this.root.style.left = '0';
                    this.root.style.right = `${sideWidth}px`;
                    this.root.style.width = `calc(100% - ${sideWidth}px)`;
                } else if (isSideDocked && ui.dockSide === 'left') {
                    this.root.style.left = `${sideWidth}px`;
                    this.root.style.right = '0';
                    this.root.style.width = `calc(100% - ${sideWidth}px)`;
                } else {
                    this.root.style.left = '0';
                    this.root.style.right = '0';
                    this.root.style.width = '100%';
                }
            }

            const chartCont = document.getElementById('tv_chart_container');
            if (chartCont) {
                if (this.isFullscreen) {
                    chartCont.style.display = 'none';
                } else {
                    chartCont.style.display = 'block';
                    if (isSideDocked && ui.dockSide === 'right') {
                        chartCont.style.width = `calc(100% - ${sideWidth}px)`;
                        chartCont.style.left = '0';
                        chartCont.style.right = `${sideWidth}px`;
                    } else if (isSideDocked && ui.dockSide === 'left') {
                        chartCont.style.width = `calc(100% - ${sideWidth}px)`;
                        chartCont.style.left = `${sideWidth}px`;
                        chartCont.style.right = '0';
                    } else {
                        chartCont.style.width = '100%';
                        chartCont.style.left = '0';
                        chartCont.style.right = '0';
                    }
                    chartCont.style.bottom = `${dockHeight}px`;
                    chartCont.style.height = `calc(100% - ${dockHeight}px)`;
                }
            }

            const layoutSig = `${this.isFullscreen}|${dockHeight}|${isSideDocked ? ui.dockSide : 'none'}`;
            if (layoutSig !== this._lastLayoutSig) {
                this._lastLayoutSig = layoutSig;
                window.dispatchEvent(new Event('resize'));
            }
            if (window.TVCommitStatus && window.TVCommitStatus.isPopoverOpen && typeof window.TVCommitStatus.syncPosition === 'function') {
                requestAnimationFrame(() => window.TVCommitStatus.syncPosition());
            }
        }

        syncTradingControls() {
            if (window.TVBrokerPanel && typeof window.TVBrokerPanel.syncBadgesToDock === 'function') {
                window.TVBrokerPanel.syncBadgesToDock();
            }
        }

        syncStrategyTab({ visible, name, activate = false, detached } = {}) {
            if (window.TVPaperStrategyTabs && typeof window.TVPaperStrategyTabs.isUnifiedMode === 'function' && window.TVPaperStrategyTabs.isUnifiedMode()) {
                this.updateTab('strategy', { visible: false, subBadge: '' });
                if (activate) window.TVPaperStrategyTabs.openSubTab?.('chains', { silent: !this.isOpen });
                if (this.activeTabId === 'strategy') this.openTab('paper', { ifOpen: true });
                return;
            }
            const st = window.StrategyTesterUI;
            const isVis = typeof visible === 'boolean' ? visible : this.hasActiveStrategy();
            const title = (name && String(name).trim()) || (st && st.currentData && st.currentData.strategyName) || 'Strategy Tester';
            const isDet = typeof detached === 'boolean' ? detached : Boolean(st && st.isDetached);

            this.updateTab('strategy', {
                visible: isVis,
                title: title.length > 26 ? title.slice(0, 25) + '…' : title,
                subBadge: isVis && isDet ? 'Floating' : ''
            });

            if (isVis && isDet) {
                if (st && st.container && st.container.parentElement !== document.body) {
                    document.body.appendChild(st.container);
                    st.container.style.display = 'flex';
                }
                if (this.activeTabId === 'strategy') this.openTab(this.resolvePreferredTabId(), { ifOpen: true });
                return;
            }

            if (isVis && activate && !isDet) {
                this.openTab('strategy', { userInitiated: true });
            } else if (!isVis && this.activeTabId === 'strategy') {
                this.syncActiveTabForAvailability();
            } else {
                this.syncActiveTabForAvailability();
            }
        }

        syncResponsiveStatusSlot() {
            if (!this.root) return;
            const slot = this.root.querySelector('#tv-dock-status-slot');
            const rightEl = this.root.querySelector('#tv-dock-right');
            if (!slot || !rightEl || !this.tabsEl) return;
            const isMobile = (window.innerWidth || 1200) <= 720;
            if (isMobile) {
                if (slot.parentElement !== this.tabsEl || slot !== this.tabsEl.lastElementChild) {
                    this.tabsEl.appendChild(slot);
                }
            } else {
                if (slot.parentElement !== rightEl) {
                    rightEl.insertBefore(slot, rightEl.firstChild);
                }
            }
        }

        adoptStatusDock() {
            const slot = this.root && this.root.querySelector('#tv-dock-status-slot');
            const noticeSlot = this.root && this.root.querySelector('#tv-dock-notice-slot');
            if (!slot) return;

            const movePillsAndBanner = () => {
                const oldDock = document.getElementById('tv-bottom-status-dock');
                if (oldDock && oldDock !== slot) {
                    while (oldDock.firstChild) {
                        slot.appendChild(oldDock.firstChild);
                    }
                    oldDock.style.display = 'none';
                }
                // Notifications and alert banners now stay pinned at the top of the screen (#tv-top-notice-hub)
                // so they are always visible above panels/modals and never pulled behind the bottom dock.
                if (noticeSlot && noticeSlot.children.length > 0) {
                    Array.from(noticeSlot.children).forEach((ch) => document.body.appendChild(ch));
                    this.syncLayout();
                }
                this.syncResponsiveStatusSlot();
            };
            movePillsAndBanner();

            try {
                this._statusObserver = new MutationObserver(() => movePillsAndBanner());
                this._statusObserver.observe(document.body, { childList: true, subtree: false });
                const oldDock = document.getElementById('tv-bottom-status-dock');
                if (oldDock) {
                    this._statusObserver.observe(oldDock, { childList: true });
                }
            } catch (_) {}
        }

        bindGlobalSyncEvents() {
            window.addEventListener('strategy_performance_updated', (e) => {
                const d = e && e.detail;
                this.syncStrategyTab({
                    visible: true,
                    name: d && d.strategyName,
                    activate: false
                });
            });
            window.addEventListener('strategy_list_updated', (e) => {
                const d = e && e.detail;
                const list = d && Array.isArray(d.strategies) ? d.strategies : [];
                this.syncStrategyTab({
                    visible: list.length > 0 || this.hasActiveStrategy(),
                    name: (d && d.activeStrategy) || list[0]
                });
            });
            ['mt5_accounts_updated', 'fyers_connection_status', 'fyers_accounts_migrated', 'fyers_token_refreshed'].forEach((evName) => {
                window.addEventListener(evName, () => this.syncActiveTabForAvailability());
            });
            window.addEventListener('resize', () => {
                this.syncResponsiveStatusSlot();
                if (this.isFullscreen && this.root) {
                    this.root.style.height = `${window.innerHeight}px`;
                }
            });
        }
    }

    window.TVBottomDock = new BottomDockManager();
})(window);
