/**
 * Multi-Broker Separated Accounts & Zero-Lag Real-Time Orders Panel
 *
 * Features:
 *  - Separate tabs per broker (MT5, Fyers, Paper Trading) matching TradingView & StrategyTester
 *  - Fixed-width live account pill on the MT5 tab (60fps RAF updates, zero horizontal flicker)
 *  - Opaque sticky table headers (zero text bleeding during scroll)
 *  - Zero-popup inline editing & inline delete/exit confirmation inside the same row
 *  - Full Dynamic Candle-Close SL + Stealth SL/TP editing on both positions & orders
 *  - Real-time bidirectional sync: edit on Chart OR in Panel, see both update live, Save anywhere
 */
(function (window) {
    'use strict';

    if (window.TVBrokerPanel) return;

    function escHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    const _ouiBp = window.TVOrderUI && window.TVOrderUI.ICONS;
    const BP_SVG = {
        chart: '<svg viewBox="0 0 18 18" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 14.5h13"/><path d="M4.5 11V7.5M4.5 5.5v2M8.5 12V5M8.5 3.5V5M12.5 11.5V6.5M12.5 4.5v2"/><rect x="3.5" y="7.5" width="2" height="3.5" rx="0.4" fill="currentColor" stroke="none"/><rect x="7.5" y="5" width="2" height="4.5" rx="0.4" fill="currentColor" stroke="none"/><rect x="11.5" y="6.5" width="2" height="3.5" rx="0.4" fill="currentColor" stroke="none"/></svg>',
        inspect: '<svg viewBox="0 0 18 18" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="4.8"/><path d="M11.6 11.6L15 15"/></svg>',
        pin: '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="6.5" r="2.2"/><path d="M8 14s4.5-4 4.5-7.5a4.5 4.5 0 1 0-9 0C3.5 10 8 14 8 14Z"/></svg>',
        sync: '<svg viewBox="0 0 18 18" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 7.5A5.8 5.8 0 0 0 4.6 5.2L3.2 6.6M3.2 3.4v3.2h3.2"/><path d="M3.5 10.5a5.8 5.8 0 0 0 9.9 2.3l1.4-1.4M14.8 14.6v-3.2h-3.2"/></svg>',
        close: (_ouiBp && _ouiBp.close) || '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg>',
        cal: '<svg viewBox="0 0 18 18" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3.5" width="13" height="12" rx="2"/><path d="M2.5 7.5h13M6 2v3M12 2v3"/></svg>',
        chevDown: '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5l3 3 3-3"/></svg>',
        chevUp: '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5l3-3 3 3"/></svg>',
        chevLeft: '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 2.5L4 6l3.5 3.5"/></svg>',
        chevRight: '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>',
        warn: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 14.2 13H1.8L8 2.2Z"/><path d="M8 6.4v3.2"/><circle cx="8" cy="11.3" r="0.6" fill="currentColor" stroke="none"/></svg>',
        stealth: (_ouiBp && _ouiBp.stealth) || '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 8s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4Z"/><circle cx="8" cy="8" r="1.5"/><path d="M2.5 2.5l11 11"/></svg>',
        check: (_ouiBp && _ouiBp.check) || '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 7.3 5.6 10l5.6-6"/></svg>',
        csv: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M5.2 7.5 8 10.3l2.8-2.8M3 13h10"/></svg>',
        edit: (_ouiBp && _ouiBp.edit) || '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 2.6a1.4 1.4 0 0 1 2 2L5.5 12.3l-2.8.7.7-2.8 7.8-7.6Z"/></svg>',
        rev: (_ouiBp && _ouiBp.reverse) || '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5.5h9l-2.5-2.5M13 10.5H4l2.5 2.5"/></svg>',
        eye: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8Z"/><circle cx="8" cy="8" r="1.7"/></svg>',
        bolt: (_ouiBp && _ouiBp.bolt) || '<svg viewBox="0 0 14 14" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M8.1 1.3 2.8 8h4l-.9 4.7L11.2 6h-4l.9-4.7Z"/></svg>',
        link: '<svg viewBox="0 0 14 14" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M5.8 8.2 8.2 5.8M4.5 6.8 3.4 7.9a2.1 2.1 0 0 0 3 3l1.1-1.1M9.5 7.2l1.1-1.1a2.1 2.1 0 0 0-3-3L6.5 4.2"/></svg>',
        replay: '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M4.5 3.2v9.6L12.5 8 4.5 3.2Z"/></svg>',
        plus: (_ouiBp && _ouiBp.plus) || '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>',
        minus: (_ouiBp && _ouiBp.minus) || '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M2.5 7h9"/></svg>',
        sliders: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="6" cy="4.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="10.5" cy="8" r="1.4" fill="currentColor" stroke="none"/><circle cx="5.5" cy="11.5" r="1.4" fill="currentColor" stroke="none"/></svg>',
        rotateCcw: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 6.5A5.2 5.2 0 1 1 3.7 11"/><path d="M3.2 2.8v3.7h3.7"/></svg>',
        trash: (_ouiBp && _ouiBp.trash) || '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 4.5h10.4M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.2a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.2"/></svg>',
        undo: (_ouiBp && _ouiBp.undo) || '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6.5h6a3.5 3.5 0 1 1 0 7H7"/><path d="M6 4 3.2 6.5 6 9"/></svg>',
        layers: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2 14 5.2 8 8.4 2 5.2 8 2Z"/><path d="M2 8.2 8 11.4 14 8.2"/><path d="M2 11.2 8 14.4 14 11.2"/></svg>'
    };

    function fmtNum(v, dec = 2) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '—';
        const factor = Math.pow(10, dec);
        const rounded = Math.round(n * factor) / factor;
        const fixedStr = rounded.toFixed(dec);
        const dotIdx = fixedStr.indexOf('.');
        let minDec = 0;
        if (dotIdx >= 0) {
            minDec = fixedStr.slice(dotIdx + 1).replace(/0+$/, '').length;
        }
        return rounded.toLocaleString('en-US', { minimumFractionDigits: minDec, maximumFractionDigits: minDec });
    }

    function fmtSignedMoney(v, sym = '$') {
        const n = Number(v || 0);
        if (!Number.isFinite(n)) return '—';
        const sign = n > 0.004 ? '+' : (n < -0.004 ? '−' : '');
        const absRounded = Math.round(Math.abs(n) * 100) / 100;
        if (absRounded === 0) return `${sym}0`;
        const fixedStr = absRounded.toFixed(2);
        const dotIdx = fixedStr.indexOf('.');
        const minDec = dotIdx >= 0 ? fixedStr.slice(dotIdx + 1).replace(/0+$/, '').length : 0;
        return `${sign}${sym}${absRounded.toLocaleString('en-US', { minimumFractionDigits: minDec, maximumFractionDigits: minDec })}`;
    }

    function fmtTimeCell(raw) {
        if (raw == null || raw === '') return '—';
        const num = Number(raw);
        if (Number.isFinite(num) && num > 1e9) {
            const ms = num < 1e12 ? num * 1000 : num;
            const d = new Date(ms);
            if (!isNaN(d.getTime())) {
                const showYear = d.getFullYear() !== new Date().getFullYear();
                return d.toLocaleString(undefined, {
                    ...(showYear ? { year: 'numeric' } : {}),
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                });
            }
        }
        return String(raw);
    }

    function cleanSymName(raw) {
        return String(raw || '').split(':').pop().trim().toUpperCase();
    }

    function toEpochMs(v) {
        if (v == null || v === '') return 0;
        const n = Number(v);
        if (Number.isFinite(n)) return n > 0 && n < 1e11 ? n * 1000 : n;
        const p = Date.parse(String(v));
        return Number.isFinite(p) ? p : 0;
    }

    function getItemLastUpdatedMs(item) {
        if (!item) return 0;
        return Math.max(
            toEpochMs(item.update_ts),
            toEpochMs(item.modify_ts),
            toEpochMs(item.time_update_msc),
            toEpochMs(item.time_setup_msc),
            toEpochMs(item.open_ts),
            toEpochMs(item.ts),
            toEpochMs(item.time),
            toEpochMs(item.open_time)
        );
    }

    function sortByLatestUpdate(list) {
        if (!Array.isArray(list) || list.length <= 1) return Array.isArray(list) ? list : [];
        return [...list].sort((a, b) => {
            const ta = getItemLastUpdatedMs(a);
            const tb = getItemLastUpdatedMs(b);
            return (tb - ta) || (Number(b.ticket || b.id || 0) - Number(a.ticket || a.id || 0));
        });
    }

    const DYN_TF_OPTIONS = [
        { val: '1', label: '1m' },
        { val: '3', label: '3m' },
        { val: '5', label: '5m' },
        { val: '15', label: '15m' },
        { val: '30', label: '30m' },
        { val: '60', label: '1h' },
        { val: '240', label: '4h' },
        { val: '1D', label: '1D' }
    ];

    class MultiBrokerPanel {
        constructor() {
            this.slots = new Map();
            this.structSigByBroker = new Map();
            this.activeBroker = 'mt5';
            this.subTabs = {
                mt5: 'positions',
                fyers: 'positions',
                paper: 'positions'
            };
            this.fyersOrdersShowAll = false;
            this.fyersHistoryMode = 'trades'; // 'trades' | 'orders'
            this.fyersHistOrderStatuses = new Set(['executed']);
            this.fyersLiveOrderStatuses = new Set(['executed']);
            this.inspectedMt5AccountId = null;
            this.inspectedPaperAccountId = null;
            this.inspectedPaperScope = 'auto'; // 'auto' | 'main' | 'replay'
            this.paperHistoryPage = 0;
            this.paperLedgerPage = 0;
            this.paperPagedHistory = null;
            this.paperPagedLedger = null;
            this.symbolFilter = '';
            this.selectedSymbols = new Set();
            this.symbolPickerOpen = false;
            this._symSuggestEl = null;
            this._symAnchorEl = null;
            this._symSuggestBroker = 'mt5';
            this._symOutsideBound = false;
            this._prevLivePxByKey = new Map();
            this._livePxFlashTimers = new Map();
            this._livePxFlashColors = new Map();
            this.historyCache = new Map();
            this.historyViewMode = 'paired';
            this.reversalMode = 'keep_flip';
            this.historyRangePreset = 'all';
            this.historyFromDate = '';
            this.historyToDate = '';
            this.expandedCampaignKeys = new Set();
            this.pnlGranularity = 'month'; this.pnlEquityMode = 'sequence';
            this.mt5LedgerTxFilter = 'all'; this.mt5LedgerSelectedTypes = null; this.mt5LedgerLimit = 200;
            this.pnlSelectedPeriodKey = '';
            this.pnlMobSection = 'all';
            this.pnlInspectedTrade = null;
            this._pnlInspectReturn = null;
            this._flashHistReturnKey = '';
            this._pendingScrollToDetail = false;
            this._pendingRestoreScrollTop = null;
            this._pnlShownTrades = [];
            this._pnlPreFullscreen = null;
            this._wideTabPreState = null;
            this._wideTabSessionPref = null;
            this.fyersLedgerTxFilter = 'all';
            this.fyersLedgerSelectedTypes = null;
            this.historyTzMode = (typeof localStorage !== 'undefined' && localStorage.getItem('tv_bp_hist_tz')) || 'ist';
            this._autoHistRequested = new Set();
            this._histChartHighlightIds = [];
            this._histFocusIds = [];
            this._histFlowState = null;
            this._histJumpGen = 0;
            this._histOverlayEl = null;
            this._renderedHistoryRows = [];
            this._renderedHistoryIsPaired = true;
            this.confirmActionKey = null; // e.g. 'pos:123', 'ord:456', 'exit_acc:acc1'
            this.exitSelectedTickers = new Map();
            this.exitingAccountKeys = new Set();
            this.reverseDockDraft = null; // { key, kind, brokerKey, accountId, ticket, symbol, origSide, oppSide, origPrice, lots, decimals, step, revMode, sending, err }
            this.inlineDraft = null;      // { key, kind, brokerKey, accountId, item, tp, sl, hideTp, hideSl, price, lots, dynEnabled, dynTrigger, dynTf, dynExitMode, dynExitPrice, dynWickTrail, hadExistingDyn, saving, err }
            this._pendingRefreshRaf = null;
            this._inspectQuoteTimer = null;
            this._inspectQuoteInFlight = false;
            this.mobileDetailsOpen = false;
            this.mobileSubtabsOpen = false;
            this.fyersSyncMatrixOnlyErrors = false;
            this.expandedMobileRows = new Set();
            this._selectInteractingUntil = 0;
            this.tableRowLimits = new Map(); this._tablePages = new Map();
            this.getPg = (k, d = 100) => { const c = this._tablePages.get(k); return { page: c?.page || 1, pageSize: c?.pageSize || d }; };
            this.setPg = (k, p = {}) => { const o = this.getPg(k, p.pageSize || 100); this._tablePages.set(k, { page: p.page != null ? Math.max(1, +p.page || 1) : o.page, pageSize: p.pageSize != null ? Math.max(10, +p.pageSize || 100) : o.pageSize }); };
            this.archivedInspect = { mt5: null, fyers: null, paper: null };

            this.injectStyles();
            this.bindLiveListeners();
            const dock = window.TVBottomDock;
            if (dock && dock.isOpen && dock.activeTabId && dock.slots && dock.slots.has(dock.activeTabId)) {
                if (dock.activeTabId === 'mt5' || dock.activeTabId === 'fyers' || dock.activeTabId === 'paper') {
                    this.mount(dock.activeTabId, dock.slots.get(dock.activeTabId));
                }
            }
        }

        getTheme() {
            const tradeUI = window.TradeUIInstance;
            if (tradeUI && typeof tradeUI.getTheme === 'function') {
                try {
                    const t = tradeUI.getTheme();
                    return {
                        isDark: Boolean(t.isDark),
                        bg: t.panelBg || (t.isDark ? '#131722' : '#ffffff'),
                        subBg: t.isDark ? '#181c27' : '#f8fafc',
                        pillBg: t.isDark ? '#242936' : '#f1f5f9',
                        text: t.text || (t.isDark ? '#d1d4dc' : '#131722'),
                        muted: t.textMuted || (t.isDark ? '#868993' : '#64748b'),
                        border: t.border || (t.isDark ? '#2a2e39' : '#e2e8f0'),
                        accent: '#2962ff'
                    };
                } catch (_) {}
            }
            const isDark = document.documentElement.classList.contains('theme-dark');
            return {
                isDark,
                bg: isDark ? '#131722' : '#ffffff',
                subBg: isDark ? '#181c27' : '#f8fafc',
                pillBg: isDark ? '#242936' : '#f1f5f9',
                text: isDark ? '#d1d4dc' : '#131722',
                muted: isDark ? '#868993' : '#64748b',
                border: isDark ? '#2a2e39' : '#e2e8f0',
                accent: '#2962ff'
            };
        }

        injectStyles() {
            if (document.getElementById('tv-broker-panel-styles')) return;
            const style = document.createElement('style');
            style.id = 'tv-broker-panel-styles';
            style.textContent = `
                .tv-bp-wrap {
                    display: flex;
                    flex-direction: column;
                    width: 100%;
                    height: 100%;
                    min-height: 0;
                    min-width: 0;
                    box-sizing: border-box;
                    contain: layout style;
                    position: relative;
                    font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif;
                    font-size: 12px;
                }
                .tv-bp-chrome-collapse {
                    display: grid;
                    grid-template-rows: 1fr;
                    opacity: 1;
                    flex-shrink: 0;
                    overflow: hidden;
                    transition: grid-template-rows 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.16s ease;
                }
                .tv-bp-chrome-inner {
                    min-height: 0;
                    overflow: hidden;
                    display: flex;
                    flex-direction: column;
                }
                .tv-bp-wrap.tv-bp-hdr-collapsed .tv-bp-chrome-collapse {
                    grid-template-rows: 0fr;
                    opacity: 0;
                    pointer-events: none;
                }
                .tv-bp-hdr-reveal-btn,
                .tv-bp-btn.tv-bp-hdr-reveal-btn {
                    display: none;
                    position: absolute;
                    bottom: 8px;
                    right: 16px;
                    z-index: 18;
                    height: 24px;
                    padding: 0 10px;
                    border-radius: 999px;
                    font-size: 10.5px;
                    font-weight: 700;
                    cursor: pointer;
                    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
                }
                .tv-bp-wrap.tv-bp-hdr-collapsed .tv-bp-hdr-reveal-btn,
                .tv-bp-wrap.tv-bp-hdr-collapsed .tv-bp-btn.tv-bp-hdr-reveal-btn {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                }
                @media (prefers-reduced-motion: reduce) {
                    .tv-bp-chrome-collapse { transition: none !important; }
                }
                .tv-bp-header {
                    display: flex;
                    flex-direction: column;
                    width: 100%;
                    flex-shrink: 0;
                    box-sizing: border-box;
                    interpolate-size: allow-keywords;
                }
                .tv-bp-hdr-bar {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 5px 12px;
                    min-block-size: 38px;
                    flex-wrap: nowrap;
                    box-sizing: border-box;
                    width: 100%;
                    overflow: hidden;
                }
                .tv-bp-acc-group {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    min-inline-size: 0;
                    flex-shrink: 0;
                    flex-wrap: nowrap;
                }
                .tv-bp-toolbar {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    flex-shrink: 0;
                    flex-wrap: nowrap;
                }
                .tv-bp-sep {
                    inline-size: 1px;
                    block-size: 14px;
                    flex-shrink: 0;
                    opacity: 0.7;
                }
                .tv-bp-select-wrap {
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    height: 28px;
                    padding: 0 8px;
                    border-radius: 6px;
                    border: 1px solid #cbd5e1;
                    font-weight: 600;
                    min-inline-size: 0;
                }
                .tv-bp-select {
                    border: none;
                    outline: none;
                    background: transparent;
                    font-size: 12px;
                    font-weight: 600;
                    cursor: pointer;
                    width: clamp(138px, 14vw, 190px);
                    max-width: clamp(138px, 14vw, 190px);
                    text-overflow: ellipsis;
                }
                .tv-bp-btn {
                    position: relative;
                    z-index: 0;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 5px;
                    min-block-size: 26px;
                    height: 26px;
                    padding: 0 9px;
                    border-radius: 6px;
                    font-size: 11.5px;
                    font-weight: 500;
                    line-height: 1;
                    letter-spacing: -0.01em;
                    cursor: pointer;
                    border: 1px solid var(--bp-br, rgba(148, 163, 184, 0.35));
                    background: transparent;
                    color: var(--bp-fg, inherit);
                    white-space: nowrap;
                    box-sizing: border-box;
                    user-select: none;
                    -webkit-tap-highlight-color: transparent;
                    transition: background-color 80ms ease, border-color 80ms ease, color 80ms ease, transform 70ms ease, opacity 80ms ease;
                }
                .tv-bp-btn > svg, .tv-bp-btn > span, .tv-bp-icon-btn > svg, .tv-bp-hist-expand > svg, .tv-bp-mob-sub-trigger > svg, .tv-bp-mob-qtab > svg {
                    pointer-events: none;
                }
                .tv-bp-btn svg, .tv-bp-icon-btn svg, .tv-bp-hist-expand svg, .tv-bp-mob-sub-trigger svg, .tv-bp-mob-qtab svg {
                    width: 12px;
                    height: 12px;
                    flex-shrink: 0;
                    display: block;
                    pointer-events: none;
                }
                .tv-bp-btn:focus-visible, .tv-bp-select:focus-visible, .tv-bp-icon-btn:focus-visible, .tv-bp-subtab:focus-visible {
                    outline: 2px solid #2962ff;
                    outline-offset: 1px;
                }
                .tv-bp-btn-ghost {
                    background: var(--bp-bg, transparent);
                    color: var(--bp-fg, inherit);
                    border-color: var(--bp-br, #e0e3eb);
                }
                .tv-bp-btn-primary {
                    background: rgba(41, 98, 255, 0.08);
                    color: #2962ff;
                    border-color: rgba(41, 98, 255, 0.28);
                    font-weight: 600;
                }
                .tv-bp-btn-primary.is-on {
                    background: #2962ff;
                    color: #ffffff;
                    border-color: #2962ff;
                }
                .tv-bp-btn-soft-accent {
                    background: rgba(124, 58, 237, 0.09);
                    color: #6d28d9;
                    border-color: rgba(124, 58, 237, 0.28);
                    font-weight: 600;
                }
                .tv-bp-dark .tv-bp-btn-soft-accent {
                    color: #c4b5fd;
                    background: rgba(139, 92, 246, 0.14);
                    border-color: rgba(139, 92, 246, 0.34);
                }
                .tv-bp-btn-danger {
                    background: transparent;
                    color: #f23645;
                    border-color: rgba(242, 54, 69, 0.28);
                    font-weight: 600;
                }
                .tv-bp-btn-danger.is-armed {
                    background: #f23645;
                    color: #ffffff;
                    border-color: #f23645;
                }
                .tv-bp-btn-danger:disabled {
                    color: var(--bp-muted, #64748b);
                    border-color: var(--bp-br, #e0e3eb);
                    background: transparent;
                }
                .tv-bp-btn-ok {
                    background: rgba(8, 153, 129, 0.09);
                    color: #089981;
                    border-color: rgba(8, 153, 129, 0.28);
                    font-weight: 600;
                }
                .tv-bp-tag {
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    height: 24px;
                    padding: 0 8px;
                    border-radius: 6px;
                    font-size: 10.5px;
                    font-weight: 700;
                    letter-spacing: 0.35px;
                    white-space: nowrap;
                    box-sizing: border-box;
                }
                .tv-bp-tag-paper {
                    background: rgba(124, 58, 237, 0.09);
                    color: #6d28d9;
                    border: 1px solid rgba(124, 58, 237, 0.24);
                }
                .tv-bp-dark .tv-bp-tag-paper {
                    background: rgba(139, 92, 246, 0.14);
                    color: #c4b5fd;
                    border-color: rgba(139, 92, 246, 0.3);
                }
                .tv-bp-fund-grp {
                    display: inline-flex;
                    align-items: center;
                    height: 26px;
                    border-radius: 6px;
                    border: 1px solid var(--bp-br, #e0e3eb);
                    background: var(--bp-bg, transparent);
                    overflow: hidden;
                    flex-shrink: 0;
                    box-sizing: border-box;
                    transition: border-color 80ms ease;
                }
                .tv-bp-exec-seg {
                    display: inline-flex;
                    align-items: center;
                    height: 26px;
                    border-radius: 6px;
                    border: 1px solid var(--bp-br, #e0e3eb);
                    background: var(--bp-bg, transparent);
                    overflow: hidden;
                    flex-shrink: 0;
                    box-sizing: border-box;
                }
                .tv-bp-exec-pill {
                    appearance: none;
                    border: none;
                    border-right: 1px solid var(--bp-br, #e0e3eb);
                    background: transparent;
                    color: var(--bp-muted, #64748b);
                    height: 100%;
                    padding: 0 8px;
                    font-size: 11px;
                    font-weight: 600;
                    line-height: 1;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    white-space: nowrap;
                    transition: background-color 80ms ease, color 80ms ease, opacity 80ms ease;
                }
                .tv-bp-exec-pill:last-child {
                    border-right: none;
                }
                .tv-bp-exec-pill > span {
                    pointer-events: none;
                }
                .tv-bp-exec-pill:not(:disabled):not(.is-on):hover {
                    background: rgba(148, 163, 184, 0.12);
                    color: var(--bp-fg, inherit);
                }
                .tv-bp-exec-pill.is-on[data-mode="mt5"] {
                    background: rgba(148, 163, 184, 0.22);
                    color: var(--bp-fg, inherit);
                    font-weight: 700;
                }
                .tv-bp-exec-pill.is-on[data-mode="hybrid"] {
                    background: rgba(124, 58, 237, 0.14);
                    color: #6d28d9;
                    font-weight: 700;
                }
                .tv-bp-dark .tv-bp-exec-pill.is-on[data-mode="hybrid"] {
                    background: rgba(139, 92, 246, 0.22);
                    color: #c4b5fd;
                }
                .tv-bp-exec-pill.is-on[data-mode="fyers"] {
                    background: rgba(41, 98, 255, 0.14);
                    color: #2962ff;
                    font-weight: 700;
                }
                .tv-bp-exec-pill:disabled {
                    opacity: 0.42;
                    cursor: not-allowed;
                }
                .tv-bp-fund-grp:focus-within {
                    border-color: #2962ff;
                }
                .tv-bp-fund-grp .tv-bp-paper-dep-in {
                    width: 66px;
                    height: 100%;
                    padding: 0 7px;
                    border: none !important;
                    outline: none;
                    background: transparent !important;
                    font-size: 11px;
                    font-variant-numeric: tabular-nums;
                    box-sizing: border-box;
                }
                .tv-bp-fund-grp .tv-bp-fund-btn {
                    height: 100%;
                    min-block-size: 24px;
                    border: none !important;
                    border-left: 1px solid var(--bp-br, #e0e3eb) !important;
                    border-radius: 0 !important;
                    padding: 0 8px;
                    gap: 3px;
                    font-size: 11px;
                    font-weight: 600;
                    background: transparent;
                }
                .tv-bp-fund-grp .tv-bp-fund-add {
                    color: #089981;
                }
                .tv-bp-fund-grp .tv-bp-fund-sub {
                    color: var(--bp-muted, #64748b);
                }
                @media (hover: hover) {
                    .tv-bp-btn:not(:disabled):hover {
                        background-color: var(--bp-hover, rgba(128, 134, 155, 0.10));
                    }
                    .tv-bp-btn-ghost:not(:disabled):hover {
                        background-color: var(--bp-hover, #f0f3fa);
                        border-color: var(--bp-br-strong, #cbd5e1);
                    }
                    .tv-bp-btn-primary:not(:disabled):hover {
                        background-color: #2962ff !important;
                        color: #ffffff !important;
                        border-color: #2962ff !important;
                    }
                    .tv-bp-btn-primary.is-on:not(:disabled):hover {
                        background-color: #1e53e5 !important;
                        border-color: #1e53e5 !important;
                    }
                    .tv-bp-btn-soft-accent:not(:disabled):hover {
                        background-color: rgba(124, 58, 237, 0.16);
                        border-color: rgba(124, 58, 237, 0.45);
                    }
                    .tv-bp-dark .tv-bp-btn-soft-accent:not(:disabled):hover {
                        background-color: rgba(139, 92, 246, 0.24);
                        border-color: rgba(139, 92, 246, 0.55);
                    }
                    .tv-bp-btn-danger:not(:disabled):hover {
                        background-color: rgba(242, 54, 69, 0.10);
                        border-color: rgba(242, 54, 69, 0.5);
                    }
                    .tv-bp-btn-danger.is-armed:not(:disabled):hover {
                        background-color: #dc2626 !important;
                    }
                    .tv-bp-btn-ok:not(:disabled):hover {
                        background-color: rgba(8, 153, 129, 0.16);
                        border-color: rgba(8, 153, 129, 0.5);
                    }
                    .tv-bp-fund-grp .tv-bp-fund-add:not(:disabled):hover {
                        background-color: rgba(8, 153, 129, 0.12) !important;
                        color: #089981 !important;
                    }
                    .tv-bp-fund-grp .tv-bp-fund-sub:not(:disabled):hover {
                        background-color: rgba(245, 158, 11, 0.12) !important;
                        color: #d97706 !important;
                    }
                    .tv-bp-subtab:hover {
                        background-color: var(--bp-hover, rgba(128, 134, 155, 0.10));
                    }
                }
                .tv-bp-btn:not(:disabled):active,
                .tv-bp-icon-btn:not(:disabled):active,
                .tv-bp-subtab:active {
                    transform: scale(0.97);
                }
                .tv-bp-btn:disabled {
                    opacity: 0.44;
                    cursor: default;
                }
                .tv-bp-pos-row, .tv-bp-ord-row, .tv-bp-hist-row {
                    content-visibility: auto;
                    contain-intrinsic-size: auto 29px;
                }
                @media (prefers-reduced-motion: no-preference) {
                    .tv-bp-select-wrap {
                        transition: background-color 0.14s ease, border-color 0.14s ease;
                    }
                }
                @media (pointer: coarse) {
                    .tv-bp-btn, .tv-bp-fund-grp { min-block-size: 30px; height: 30px; }
                }
                .tv-bp-kpis {
                    display: flex;
                    align-items: center;
                    gap: 9px;
                    padding: 0 8px;
                    flex: 1 1 0;
                    min-width: 0;
                    overflow-x: auto;
                    scrollbar-width: none;
                    box-sizing: border-box;
                    white-space: nowrap;
                }
                .tv-bp-kpis::-webkit-scrollbar { display: none; }
                .tv-bp-kpi {
                    display: flex;
                    flex-direction: column;
                    gap: 0px;
                    flex-shrink: 0;
                    min-width: 70px;
                }
                @media (min-width: 721px) and (max-width: 1240px) {
                    .tv-bp-hdr-bar { flex-wrap: wrap; row-gap: 4px; }
                    .tv-bp-kpis { flex: 1 0 100%; order: 3; border-left: none !important; border-top: 1px solid var(--bp-br, #e0e3eb); padding: 4px 2px 0; }
                }
                @media (min-width: 721px) and (max-width: 1480px) {
                    .tv-bp-hdr-bar:has(.tv-bp-paper-badge) { flex-wrap: wrap; row-gap: 4px; }
                    .tv-bp-hdr-bar:has(.tv-bp-paper-badge) .tv-bp-kpis { flex: 1 0 100%; order: 3; border-left: none !important; border-top: 1px solid var(--bp-br, #e0e3eb); padding: 4px 2px 0; }
                }
                .tv-bp-kpi-lbl {
                    font-size: 9.5px;
                    font-weight: 500;
                    letter-spacing: 0.02em;
                    line-height: 1.1;
                }
                .tv-bp-kpi-val {
                    font-size: 11.5px;
                    font-weight: 600;
                    font-variant-numeric: tabular-nums;
                    line-height: 1.2;
                }
                #tv-bp-exit-ticker-bar {
                    display: grid;
                    grid-template-rows: 0fr;
                    opacity: 0;
                    border-top: 1px solid transparent;
                    overflow: hidden;
                    box-sizing: border-box;
                    width: 100%;
                    transition: grid-template-rows 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, border-color 0.2s ease;
                }
                #tv-bp-exit-ticker-bar[data-open="true"] {
                    grid-template-rows: 1fr;
                    opacity: 1;
                }
                #tv-bp-exit-ticker-bar[hidden] {
                    display: none;
                }
                #tv-bp-exit-ticker-bar.tv-bp-exit-no-anim,
                #tv-bp-exit-ticker-bar.tv-bp-exit-no-anim .tv-bp-exit-bar-inner {
                    transition: none !important;
                }
                .tv-bp-exit-bar-inner {
                    min-height: 0;
                    overflow: hidden;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 10px;
                    padding: 0 14px;
                    flex-wrap: nowrap;
                    width: 100%;
                    box-sizing: border-box;
                    transform: translateY(-4px);
                    transition: padding-block 0.22s cubic-bezier(0.22, 1, 0.36, 1), transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
                }
                #tv-bp-exit-ticker-bar[data-open="true"] .tv-bp-exit-bar-inner {
                    padding: 6px 14px;
                    transform: translateY(0);
                }
                .tv-bp-exit-left {
                    flex: 1 1 auto;
                    min-width: 0;
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    overflow-x: auto;
                    scrollbar-width: none;
                    white-space: nowrap;
                }
                .tv-bp-exit-left::-webkit-scrollbar { display: none; }
                .tv-bp-exit-right {
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    flex-shrink: 0;
                }
                @starting-style {
                    #tv-bp-exit-ticker-bar[data-open="true"] {
                        grid-template-rows: 0fr;
                        opacity: 0;
                    }
                    #tv-bp-exit-ticker-bar[data-open="true"] .tv-bp-exit-bar-inner {
                        padding-block: 0;
                        transform: translateY(-4px);
                    }
                }
                @media (prefers-reduced-motion: reduce) {
                    #tv-bp-exit-ticker-bar, .tv-bp-exit-bar-inner, .tv-bp-pos-row, .tv-bp-ord-row {
                        transition: none !important;
                        transform: none !important;
                    }
                }
                .tv-bp-subbar {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    flex-wrap: wrap;
                    gap: 6px 10px;
                    padding: 5px 12px;
                    flex-shrink: 0;
                    max-width: 100%;
                    box-sizing: border-box;
                }
                .tv-bp-subtabs {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    flex: 1 1 auto;
                    min-width: 0;
                    overflow-x: auto;
                    scrollbar-width: none;
                    touch-action: pan-x;
                    -webkit-overflow-scrolling: touch;
                    overscroll-behavior-x: contain;
                }
                .tv-bp-subtabs::-webkit-scrollbar { display: none; }
                .tv-bp-subtools {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 5px;
                    flex: 0 1 auto;
                    max-width: 100%;
                    margin-left: auto;
                }
                .tv-bp-filter-row {
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    flex: 0 1 auto;
                    min-width: 0;
                    max-width: 100%;
                }
                .tv-bp-subbar-syncrow {
                    flex: 1 0 100%;
                    width: 100%;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 4px 8px;
                    border-radius: 6px;
                    font-size: 11px;
                    line-height: 1.3;
                    box-sizing: border-box;
                }
                .tv-bp-subbar-syncrow-txt {
                    flex: 1 1 auto;
                    min-width: 0;
                    overflow-wrap: anywhere;
                }
                #tv-hist-clear-overlay {
                    position: fixed;
                    top: 52px;
                    right: 78px;
                    z-index: 220;
                    display: flex;
                    flex-direction: column;
                    gap: 5px;
                    padding: 6px 9px;
                    border-radius: 9px;
                    max-width: min(560px, calc(100vw - 140px));
                    box-sizing: border-box;
                    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.18);
                    font-size: 11.5px;
                    font-weight: 600;
                    backdrop-filter: blur(8px);
                    -webkit-backdrop-filter: blur(8px);
                }
                .tv-hist-ov-top {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    min-width: 0;
                }
                .tv-hist-ov-meta {
                    display: flex;
                    align-items: center;
                    gap: 5px;
                    flex: 1 1 auto;
                    min-width: 0;
                    overflow: hidden;
                }
                .tv-hist-ov-sym {
                    font-weight: 700;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    max-width: 185px;
                }
                .tv-hist-ov-desc {
                    font-weight: 500;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    min-width: 0;
                }
                .tv-hist-ov-legs {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    overflow-x: auto;
                    flex-wrap: nowrap;
                    scrollbar-width: none;
                    -webkit-overflow-scrolling: touch;
                    padding-top: 2px;
                }
                .tv-hist-ov-legs::-webkit-scrollbar { display: none; }
                .tv-hist-ov-leg-chip {
                    flex-shrink: 0;
                    height: 22px;
                    padding: 0 7px;
                    border-radius: 5px;
                    font-size: 10.5px;
                    font-weight: 600;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    white-space: nowrap;
                    font-variant-numeric: tabular-nums;
                    transition: transform 0.08s ease, background-color 0.12s ease, border-color 0.12s ease;
                }
                .tv-hist-ov-leg-chip:active { transform: scale(0.95); }
                @media (max-width: 720px) {
                    #tv-hist-clear-overlay {
                        top: 46px;
                        left: 8px;
                        right: 8px;
                        max-width: calc(100vw - 16px);
                        padding: 6px 8px;
                    }
                    .tv-hist-ov-sym { max-width: 120px; }
                    .tv-bp-filter-row {
                        width: 100%;
                        flex: 1 1 100%;
                        flex-wrap: nowrap;
                    }
                }
                .tv-bp-seg {
                    display: inline-flex;
                    align-items: center;
                    border-radius: 6px;
                    overflow: hidden;
                    flex-shrink: 0;
                }
                .tv-bp-seg .tv-bp-btn {
                    border: none !important;
                    border-radius: 0 !important;
                    height: 24px;
                    min-block-size: 24px;
                    padding: 0 8px;
                }
                .tv-bp-ledger-kpis {
                    display: grid;
                    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
                    gap: 8px;
                    padding: 10px 14px;
                }
                .tv-bp-ledger-kpi-card {
                    border-radius: 8px;
                    padding: 8px 11px;
                    display: flex;
                    flex-direction: column;
                    gap: 3px;
                    min-width: 0;
                }
                .tv-bp-ledger-kpi-lbl {
                    font-size: 10.5px;
                    font-weight: 600;
                    letter-spacing: 0.01em;
                }
                .tv-bp-ledger-kpi-val {
                    font-size: 15px;
                    font-weight: 700;
                    font-variant-numeric: tabular-nums;
                    line-height: 1.2;
                }
                .tv-bp-ledger-kpi-sub {
                    font-size: 10.5px;
                    font-variant-numeric: tabular-nums;
                    line-height: 1.3;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                #tv-bp-date-popover {
                    position: fixed;
                    z-index: 100120;
                    width: 292px;
                    max-width: calc(100vw - 16px);
                    max-height: calc(100dvh - 20px);
                    overflow-y: auto;
                    border-radius: 8px;
                    padding: 10px;
                    box-sizing: border-box;
                    font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif;
                    box-shadow: 0 10px 30px rgba(15, 23, 42, 0.24);
                    user-select: none;
                }
                .tv-bp-cal-grid {
                    display: grid;
                    grid-template-columns: repeat(7, 1fr);
                    gap: 2px 0;
                    text-align: center;
                }
                .tv-bp-cal-cell {
                    height: 28px;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 12px;
                    font-variant-numeric: tabular-nums;
                    border: none;
                    background: transparent;
                    cursor: pointer;
                    border-radius: 6px;
                    padding: 0;
                    transition: background-color 60ms ease, color 60ms ease, transform 70ms ease;
                }
                .tv-bp-cal-cell:active:not(:disabled) { transform: scale(0.93); }
                .tv-bp-cal-cell:disabled { opacity: 0.32; cursor: default; }
                .tv-bp-subtab {
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    height: 26px;
                    padding: 0 10px;
                    border-radius: 6px;
                    border: none;
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                    white-space: nowrap;
                    flex-shrink: 0;
                    -webkit-tap-highlight-color: transparent;
                    transition: background-color 60ms ease, color 60ms ease, transform 70ms ease;
                }
                .tv-bp-subtab svg {
                    width: 12px;
                    height: 12px;
                    flex-shrink: 0;
                    opacity: 0.88;
                }
                .tv-bp-mob-sub-row {
                    display: none;
                }
                .tv-bp-hist-tz-mob {
                    display: none !important;
                }
                .tv-bp-hist-row {
                    cursor: pointer;
                }
                .tv-bp-hist-row td {
                    padding: 4px 12px;
                    line-height: 1.25;
                }
                .tv-bp-hist-row:hover td {
                    background: rgba(41, 98, 255, 0.06);
                }
                .tv-bp-fy-sync-scroll {
                    width: 100%;
                    max-width: 100%;
                    max-height: clamp(120px, 34vh, 230px);
                    overflow: auto;
                    overscroll-behavior: contain;
                    -webkit-overflow-scrolling: touch;
                    box-sizing: border-box;
                }
                #tv-bottom-dock.dock-fullscreen .tv-bp-fy-sync-scroll {
                    max-height: min(44vh, 360px);
                }
                .tv-bp-fy-sync-scroll table {
                    width: 100%;
                    border-collapse: collapse;
                    font-size: 10.5px;
                    white-space: nowrap;
                }
                .tv-bp-fy-sync-scroll thead th {
                    position: sticky;
                    top: 0;
                    z-index: 2;
                }
                .tv-bp-fy-sync-err-list {
                    display: flex;
                    flex-direction: column;
                    gap: 3px;
                    padding: 6px 8px;
                    font-size: 10.5px;
                    line-height: 1.35;
                }
                .tv-bp-fy-sync-err-item {
                    display: flex;
                    align-items: baseline;
                    gap: 6px;
                    flex-wrap: wrap;
                }
                @media (max-width: 720px) {
                    .tv-bp-fy-sync-banner {
                        padding: 6px 10px !important;
                    }
                    .tv-bp-fy-sync-scroll {
                        max-height: min(38vh, 240px);
                    }
                }
                .tv-bp-body {
                    flex: 1 1 0%;
                    min-height: 0;
                    min-width: 0;
                    overflow: auto;
                    overscroll-behavior: contain;
                    touch-action: pan-y;
                    position: relative;
                    padding-bottom: 28px;
                    scroll-padding-bottom: 32px;
                }
                .tv-bp-hist-return-flash {
                    background: rgba(41, 98, 255, 0.14) !important;
                    outline: 1px solid rgba(41, 98, 255, 0.45);
                    outline-offset: -1px;
                }
                .tv-bp-table {
                    width: 100%;
                    border-collapse: separate;
                    border-spacing: 0;
                    text-align: left;
                    font-size: 12px;
                    white-space: nowrap;
                }
                .tv-bp-table thead th {
                    position: sticky;
                    top: 0;
                    z-index: 6;
                    padding: 7px 12px;
                    font-size: 11px;
                    font-weight: 600;
                }
                .tv-bp-table td {
                    padding: 6px 12px;
                    font-variant-numeric: tabular-nums;
                }
                .tv-bp-ledger-table {
                    table-layout: auto;
                    width: 100%;
                }
                .tv-bp-ledger-table td.tv-bp-ledger-desc {
                    white-space: normal;
                    word-break: break-word;
                    overflow-wrap: anywhere;
                    min-width: 180px;
                    max-width: 440px;
                    line-height: 1.32;
                }
                .tv-bp-ledger-table th.tv-bp-ledger-num,
                .tv-bp-ledger-table td.tv-bp-ledger-num {
                    white-space: nowrap;
                    text-align: right;
                    min-width: 98px;
                    padding-left: 14px;
                    font-variant-numeric: tabular-nums;
                }
                .tv-bp-table tbody tr:not(.tv-bp-inline-edit-row):hover {
                    background: rgba(100, 116, 139, 0.06);
                }
                .tv-bp-dbl-edit:hover {
                    text-decoration: underline dashed rgba(41, 98, 255, 0.55);
                    text-underline-offset: 3px;
                }
                .tv-bp-ed-cell {
                    display: inline-flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 4px;
                }
                .tv-bp-pill {
                    display: inline-flex;
                    align-items: center;
                    padding: 2px 7px;
                    border-radius: 4px;
                    font-size: 10.5px;
                    font-weight: 700;
                }
                .tv-bp-icon-btn {
                    background: transparent;
                    border: 1px solid transparent;
                    border-radius: 6px;
                    width: 24px;
                    height: 24px;
                    padding: 0;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    cursor: pointer;
                    font-size: 11.5px;
                    font-weight: 600;
                    transition: background-color 60ms ease, transform 70ms ease;
                }
                .tv-bp-icon-btn:hover {
                    background: rgba(100, 116, 139, 0.14);
                }
                .tv-bp-sym-filter-wrap {
                    position: relative;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    flex-wrap: nowrap;
                }
                .tv-bp-sym-chip {
                    display: inline-flex;
                    align-items: center;
                    gap: 3px;
                    height: 20px;
                    padding: 0 6px;
                    border-radius: 4px;
                    font-size: 10.5px;
                    font-weight: 700;
                    cursor: pointer;
                    border: 1px solid rgba(41, 98, 255, 0.38);
                    background: rgba(41, 98, 255, 0.12);
                    color: #2962ff;
                    white-space: nowrap;
                    flex-shrink: 0;
                }
                .tv-bp-sym-chip:hover {
                    background: rgba(41, 98, 255, 0.20);
                }
                #tv-bp-sym-suggest {
                    position: fixed;
                    z-index: 10095;
                    min-width: 224px;
                    max-width: min(310px, calc(100vw - 16px));
                    max-height: min(260px, 46vh);
                    display: flex;
                    flex-direction: column;
                    border-radius: 8px;
                    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.24);
                    overflow: hidden;
                    font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif;
                    font-size: 11.5px;
                }
                .tv-bp-sym-opt {
                    display: flex;
                    align-items: center;
                    gap: 7px;
                    padding: 5px 9px;
                    cursor: pointer;
                    user-select: none;
                }
                .tv-bp-sym-opt:hover {
                    background: rgba(100, 116, 139, 0.10);
                }
                .tv-bp-live-px {
                    transition: none;
                }
                .tv-bp-inline-editor {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 8px;
                    padding: 8px 12px;
                    font-size: 11px;
                    white-space: normal;
                }
                .tv-bp-ed-field {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                }
                .tv-bp-ed-input {
                    height: 23px;
                    width: 72px;
                    padding: 0 5px;
                    border-radius: 4px;
                    font-size: 11px;
                    font-weight: 700;
                    font-variant-numeric: tabular-nums;
                    outline: none;
                    box-sizing: border-box;
                }
                .tv-bp-ed-select {
                    height: 23px;
                    padding: 0 4px;
                    border-radius: 4px;
                    font-size: 10.5px;
                    font-weight: 600;
                    outline: none;
                }
                .tv-bp-stealth-btn {
                    height: 23px;
                    padding: 0 5px;
                    border-radius: 4px;
                    font-size: 10.5px;
                    cursor: pointer;
                    border: 1px solid transparent;
                }
                .tv-bp-flt-wrap {
                    display: flex;
                    flex-direction: column;
                    gap: 10px;
                    padding: 10px 14px 16px;
                }
                .tv-bp-flt-toolbar {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 10px;
                    flex-wrap: wrap;
                    padding: 8px 10px;
                    border-radius: 7px;
                }
                .tv-bp-flt-section {
                    border-radius: 8px;
                    overflow: hidden;
                }
                .tv-bp-flt-sec-hd {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 7px 12px;
                    font-size: 11.5px;
                    font-weight: 700;
                }
                .tv-bp-flt-qty-box {
                    display: inline-flex;
                    align-items: center;
                    gap: 2px;
                }
                .tv-bp-flt-step {
                    width: 20px;
                    height: 22px;
                    border-radius: 4px;
                    font-size: 12px;
                    font-weight: 700;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                }
                .tv-bp-flt-qty {
                    width: 56px;
                    height: 22px;
                    padding: 0 4px;
                    border-radius: 4px;
                    font-size: 11px;
                    font-weight: 700;
                    text-align: center;
                    font-variant-numeric: tabular-nums;
                    outline: none;
                    box-sizing: border-box;
                }
                .tv-bp-mob-kpis-btn,
                .tv-bp-kpis-mob-drawer {
                    display: none;
                }
                @media (max-width: 720px) {
                    .tv-bp-header {
                        padding: 0;
                    }
                    .tv-bp-hdr-bar {
                        display: flex;
                        align-items: center;
                        gap: 6px;
                        padding: 5px 8px;
                        min-block-size: 34px;
                        width: 100%;
                        flex-wrap: nowrap;
                        overflow-x: auto;
                        scrollbar-width: none;
                        -webkit-overflow-scrolling: touch;
                    }
                    .tv-bp-hdr-bar::-webkit-scrollbar { display: none; }
                    .tv-bp-acc-group, .tv-bp-toolbar {
                        flex-wrap: nowrap;
                        gap: 4px;
                        flex-shrink: 0;
                    }
                    .tv-bp-select-wrap {
                        height: 26px;
                        padding: 0 6px;
                        min-width: 118px;
                        max-width: 168px;
                    }
                    .tv-bp-select {
                        max-width: 150px;
                        width: 100%;
                        font-size: 11.5px;
                    }
                    .tv-bp-btn {
                        min-block-size: 24px;
                        height: 24px;
                        padding: 0 7px;
                        font-size: 10.5px;
                    }
                    .tv-bp-mob-hide {
                        display: none !important;
                    }
                    .tv-bp-mob-kpis-btn {
                        display: inline-flex;
                        align-items: center;
                        gap: 4px;
                        flex-shrink: 0;
                    }
                    #tv-bp-exit-ticker-bar[data-open="true"] .tv-bp-exit-bar-inner {
                        padding: 5px 8px;
                        gap: 6px;
                    }
                    .tv-bp-hdr-bar .tv-bp-kpis {
                        display: none !important;
                    }
                    .tv-bp-kpis-mob-drawer {
                        display: flex;
                        flex: 0 0 auto;
                        width: 100%;
                        flex-wrap: nowrap;
                        overflow-x: auto;
                        gap: 12px;
                        padding: 5px 8px;
                        box-sizing: border-box;
                        scrollbar-width: none;
                        -webkit-overflow-scrolling: touch;
                    }
                    .tv-bp-kpis-mob-drawer::-webkit-scrollbar { display: none; }
                    .tv-bp-kpi {
                        flex-shrink: 0;
                        min-width: 56px;
                    }
                    .tv-bp-kpi-lbl {
                        font-size: 9px;
                    }
                    .tv-bp-kpi-val {
                        font-size: 11px;
                    }
                    .tv-bp-prop-guard {
                        padding: 2px 8px !important;
                        min-height: 24px !important;
                        gap: 6px !important;
                    }
                    .tv-bp-subbar {
                        flex-direction: column;
                        align-items: stretch;
                        padding: 5px 8px;
                        gap: 5px;
                    }
                    .tv-bp-mob-sub-row {
                        display: flex;
                        align-items: center;
                        gap: 5px;
                        width: 100%;
                        min-width: 0;
                    }
                    .tv-bp-mob-sub-trigger {
                        flex: 0 1 auto;
                        min-width: 0;
                        height: 26px !important;
                        min-block-size: 26px !important;
                        padding: 0 9px !important;
                        font-size: 11px !important;
                        font-weight: 700 !important;
                        gap: 5px !important;
                    }
                    .tv-bp-mob-sub-trigger span {
                        overflow: hidden;
                        text-overflow: ellipsis;
                        white-space: nowrap;
                    }
                    .tv-bp-mob-qtab {
                        height: 24px !important;
                        min-block-size: 24px !important;
                        padding: 0 7px !important;
                        font-size: 10.5px !important;
                        flex-shrink: 0;
                    }
                    .tv-bp-subtabs {
                        display: none;
                    }
                    .tv-bp-subtabs.tv-bp-mob-open {
                        display: grid;
                        grid-template-columns: repeat(3, minmax(0, 1fr));
                        gap: 4px;
                        width: 100%;
                        overflow: visible;
                        padding: 3px 0 2px;
                    }
                    .tv-bp-subtab {
                        padding: 0 7px;
                        height: 28px;
                        font-size: 10.5px;
                        justify-content: flex-start;
                        width: 100%;
                        min-width: 0;
                        box-sizing: border-box;
                    }
                    .tv-bp-subtab span {
                        overflow: hidden;
                        text-overflow: ellipsis;
                        white-space: nowrap;
                    }
                    .tv-bp-subtools {
                        width: 100%;
                        margin-left: 0;
                        justify-content: flex-start;
                        gap: 5px;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-subbar {
                        flex-direction: row !important;
                        align-items: center !important;
                        flex-wrap: nowrap !important;
                        overflow-x: auto !important;
                        gap: 4px !important;
                        padding: 3px 8px !important;
                        scrollbar-width: none;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-subbar::-webkit-scrollbar { display: none; }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-mob-sub-row {
                        width: auto !important;
                        flex: 0 0 auto !important;
                        gap: 4px !important;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-subtools {
                        width: auto !important;
                        flex: 1 0 auto !important;
                        flex-wrap: nowrap !important;
                        gap: 4px !important;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-subbar button:has(> svg),
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-toolbar button:has(> svg) {
                        gap: 0 !important;
                        padding: 0 6px !important;
                        min-width: 24px !important;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-subbar button:has(> svg) > span,
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-toolbar button:has(> svg) > span {
                        display: none !important;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-sym-filter-wrap {
                        flex: 0 0 auto !important;
                        min-width: 68px !important;
                    }
                    .tv-bp-wrap.tv-bp-mob-compact-icons .tv-bp-filter-sym {
                        width: 72px !important;
                        min-width: 68px !important;
                    }
                    .tv-bp-sym-filter-wrap {
                        flex: 1 1 112px;
                        min-width: 104px;
                        max-width: 100%;
                    }
                    .tv-bp-filter-sym {
                        width: 100% !important;
                        min-width: 0 !important;
                        height: 24px !important;
                        font-size: 11px !important;
                    }
                    .tv-bp-hist-tz-mob {
                        display: inline-flex !important;
                    }
                    .tv-bp-table.tv-bp-mob-cards,
                    .tv-bp-table.tv-bp-mob-cards tbody {
                        display: block;
                        width: 100%;
                    }
                    .tv-bp-table.tv-bp-mob-cards thead {
                        display: none;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr {
                        display: flex;
                        flex-wrap: wrap;
                        align-items: center;
                        gap: 4px 6px;
                        padding: 7px 10px;
                        width: 100%;
                        box-sizing: border-box;
                        border-bottom: 1px solid rgba(100, 116, 139, 0.20);
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr::after {
                        content: '';
                        flex-basis: 100%;
                        height: 0;
                        order: 9;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody td {
                        border-bottom: none !important;
                        padding: 0 !important;
                        white-space: nowrap;
                        box-sizing: border-box;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(1) { order: 1; font-size: 11.5px; max-width: 142px; overflow: hidden; text-overflow: ellipsis; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(1) span { font-size: 10px !important; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(2) { order: 2; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(2) .tv-bp-pill { font-size: 9.5px; padding: 1px 5px; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(3) { order: 3; font-size: 10.5px; opacity: 0.85; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(3)::before { content: '×'; opacity: 0.65; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(8) { order: 4; margin-left: auto; font-size: 12px; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(9) { order: 14; flex: 1 1 100%; font-size: 10.5px; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(9)::before { content: 'Upd '; opacity: 0.6; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(10) { order: 5; }
                    .tv-bp-table.tv-bp-mob-ord tbody td:nth-child(7) { order: 4; margin-left: auto; }
                    .tv-bp-table.tv-bp-mob-ord tbody td:nth-child(7) .tv-bp-pill { font-size: 9.5px; padding: 1px 5px; }
                    .tv-bp-table.tv-bp-mob-ord tbody td:nth-child(8) { order: 14; flex: 1 1 100%; font-size: 10.5px; }
                    .tv-bp-table.tv-bp-mob-ord tbody td:nth-child(8)::before { content: 'Upd '; opacity: 0.6; }
                    .tv-bp-table.tv-bp-mob-ord tbody td:nth-child(9) { order: 5; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(4),
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(5),
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(6),
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(7) {
                        flex: 0 0 calc(50% - 4px);
                        max-width: calc(50% - 4px);
                        overflow: hidden;
                        text-overflow: ellipsis;
                        font-size: 11px;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(4) { order: 10; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(4)::before { content: 'Ent '; opacity: 0.6; }
                    .tv-bp-table.tv-bp-mob-ord tbody td:nth-child(4)::before { content: 'Px '; opacity: 0.6; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(5) { order: 11; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(5)::before { content: 'TP '; opacity: 0.65; color: #089981; font-weight: 700; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(6) { order: 12; }
                    .tv-bp-table.tv-bp-mob-cards tbody td:nth-child(6)::before { content: 'SL '; opacity: 0.78; color: #f97316; font-weight: 700; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(7) { order: 13; }
                    .tv-bp-table.tv-bp-mob-pos tbody td:nth-child(7)::before { content: 'Now '; opacity: 0.6; }
                    .tv-bp-table.tv-bp-mob-cards.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) {
                        padding: 6px 10px;
                    }
                    .tv-bp-table.tv-bp-mob-cards.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row)::after {
                        display: none;
                    }
                    .tv-bp-table.tv-bp-mob-cards.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) td:nth-child(4),
                    .tv-bp-table.tv-bp-mob-cards.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) td:nth-child(5),
                    .tv-bp-table.tv-bp-mob-cards.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) td:nth-child(6),
                    .tv-bp-table.tv-bp-mob-pos.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) td:nth-child(7),
                    .tv-bp-table.tv-bp-mob-pos.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) td:nth-child(9),
                    .tv-bp-table.tv-bp-mob-ord.tv-bp-mob-dense tbody tr:not(.tv-bp-mob-row-open):not(.tv-bp-inline-edit-row) td:nth-child(8) {
                        display: none;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row {
                        gap: 6px 8px;
                        padding: 8px 10px;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row td::before {
                        display: none !important;
                    }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(3) {
                        order: 3;
                    }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(3)::before {
                        display: inline !important;
                        content: '×';
                        opacity: 0.65;
                    }
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(3),
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(4) {
                        display: flex !important;
                        align-items: center;
                        gap: 5px;
                        flex: 0 0 calc(50% - 4px);
                        max-width: calc(50% - 4px);
                    }
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(3) { order: 10; }
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(4) { order: 11; }
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(3)::before {
                        display: inline !important;
                        content: 'Qty';
                        font-size: 10.5px;
                        font-weight: 700;
                        opacity: 0.7;
                        flex-shrink: 0;
                    }
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(4)::before {
                        display: inline !important;
                        content: 'Px';
                        font-size: 10.5px;
                        font-weight: 700;
                        opacity: 0.7;
                        flex-shrink: 0;
                    }
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(3) .tv-bp-ed-input,
                    .tv-bp-table.tv-bp-mob-ord tbody tr.tv-bp-inline-edit-row td:nth-child(4) .tv-bp-ed-input {
                        flex: 1 1 auto;
                        width: 100% !important;
                        min-width: 0;
                    }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(4),
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(7) {
                        display: block !important;
                        flex: 0 0 calc(50% - 4px);
                        max-width: calc(50% - 4px);
                    }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(4) { order: 10; }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(7) { order: 11; }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(4)::before { display: inline !important; content: 'Ent '; opacity: 0.65; }
                    .tv-bp-table.tv-bp-mob-pos tbody tr.tv-bp-inline-edit-row td:nth-child(7)::before { display: inline !important; content: 'Now '; opacity: 0.65; }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row td:nth-child(5),
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row td:nth-child(6) {
                        display: block !important;
                        flex: 1 1 100%;
                        max-width: 100%;
                        white-space: normal;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row td:nth-child(5) { order: 12; }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row td:nth-child(6) { order: 13; }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-cell {
                        display: flex;
                        width: 100%;
                        gap: 6px;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-cell .tv-bp-ed-input {
                        flex: 1 1 88px;
                        min-width: 72px;
                    }
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-input,
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-select,
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-stealth-btn,
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-seedtp,
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-seedsl,
                    .tv-bp-table.tv-bp-mob-cards tbody tr.tv-bp-inline-edit-row .tv-bp-ed-seeddyn {
                        height: 28px !important;
                        font-size: 12px !important;
                    }
                    .tv-bp-icon-btn {
                        width: 26px;
                        height: 26px;
                        font-size: 13.5px;
                    }
                    .tv-bp-fy-sync-banner {
                        padding: 6px 10px !important;
                    }
                    .tv-bp-fy-sync-scroll {
                        max-height: min(38vh, 240px);
                    }
                    .tv-bp-body {
                        -webkit-overflow-scrolling: touch;
                    }
                    .tv-bp-table:not(.tv-bp-mob-cards):not(.tv-bp-ledger-table) thead th {
                        padding: 6px 8px;
                        font-size: 10.5px;
                    }
                    .tv-bp-table:not(.tv-bp-mob-cards):not(.tv-bp-ledger-table) td {
                        padding: 5px 8px;
                        font-size: 11px;
                    }
                    .tv-bp-ledger-summary {
                        padding: 8px 10px !important;
                        display: grid !important;
                        grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                        gap: 6px !important;
                    }
                    .tv-bp-ledger-summary > .tv-bp-ledger-kpi-card {
                        padding: 7px 9px !important;
                    }
                    .tv-bp-ledger-kpi-val {
                        font-size: 13.5px !important;
                    }
                    .tv-bp-ledger-kpi-sub {
                        white-space: normal !important;
                        font-size: 10px !important;
                    }
                    .tv-bp-ledger-chips {
                        padding: 6px 10px !important;
                        flex-wrap: nowrap !important;
                        overflow-x: auto !important;
                        scrollbar-width: none;
                        -webkit-overflow-scrolling: touch;
                    }
                    .tv-bp-ledger-chips::-webkit-scrollbar { display: none; }
                    .tv-bp-ledger-chips > * { flex-shrink: 0; }
                    .tv-bp-ledger-table,
                    .tv-bp-ledger-table tbody {
                        display: block;
                        width: 100%;
                    }
                    .tv-bp-ledger-table thead {
                        display: none;
                    }
                    .tv-bp-ledger-table tbody tr {
                        display: flex;
                        flex-wrap: wrap;
                        align-items: center;
                        gap: 3px 8px;
                        padding: 8px 10px;
                        border-bottom: 1px solid rgba(128, 128, 128, 0.22);
                    }
                    .tv-bp-ledger-table tbody td {
                        border-bottom: none !important;
                        padding: 0 !important;
                        min-width: 0 !important;
                        max-width: none !important;
                        font-size: 11px;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(1) {
                        order: 1;
                        font-weight: 600;
                        font-size: 11px;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(3) {
                        order: 2;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(5),
                    .tv-bp-ledger-table tbody td:nth-child(6) {
                        order: 3;
                        margin-left: auto;
                        font-size: 12px;
                        text-align: right;
                    }
                    .tv-bp-ledger-table tbody td.tv-bp-led-empty {
                        display: none;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(4) {
                        order: 4;
                        flex: 1 1 100%;
                        font-size: 11px;
                        line-height: 1.35;
                        margin-top: 2px;
                        opacity: 0.9;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(2) {
                        order: 5;
                        font-size: 10px;
                        margin-top: 2px;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(2)::before {
                        content: 'Ref ';
                        opacity: 0.65;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(7) {
                        order: 6;
                        margin-left: auto;
                        font-size: 10.5px;
                        margin-top: 2px;
                    }
                    .tv-bp-ledger-table tbody td:nth-child(7)::before {
                        content: 'Bal ';
                        opacity: 0.65;
                        font-weight: 500;
                    }
                    .tv-bp-hist-table,
                    .tv-bp-hist-table tbody,
                    .tv-bp-mob-gen-cards,
                    .tv-bp-mob-gen-cards tbody {
                        display: block;
                        width: 100%;
                    }
                    .tv-bp-hist-table thead,
                    .tv-bp-mob-gen-cards thead {
                        display: none;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-row,
                    .tv-bp-mob-gen-cards tbody tr {
                        display: flex;
                        flex-wrap: wrap;
                        align-items: center;
                        gap: 4px 8px;
                        padding: 7px 10px;
                        width: 100%;
                        box-sizing: border-box;
                        border-bottom: 1px solid rgba(100, 116, 139, 0.20);
                    }
                    .tv-bp-hist-table tbody td,
                    .tv-bp-mob-gen-cards tbody td {
                        border-bottom: none !important;
                        padding: 0 !important;
                        min-width: 0;
                        max-width: 100%;
                        font-size: 11px;
                        white-space: nowrap;
                    }
                    /* Mobile redesigned compact 3-row History Card */
                    .tv-bp-hist-table tbody tr.tv-bp-hist-row:not(.tv-bp-hist-leg-row) {
                        gap: 3px 6px;
                        padding: 7px 10px;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-row:not(.tv-bp-hist-leg-row)::after {
                        content: '';
                        flex-basis: 100%;
                        height: 0;
                        order: 5;
                    }
                    .tv-bp-hist-table tbody td[data-col="sym"],
                    .tv-bp-mob-gen-cards tbody td[data-col="sym"],
                    .tv-bp-mob-gen-cards tbody td[data-col="acct"] {
                        order: 1;
                        flex: 1 1 auto;
                        min-width: 0;
                        font-size: 11.5px;
                        white-space: normal;
                        line-height: 1.25;
                        word-break: break-word;
                    }
                    .tv-bp-hist-table tbody td[data-col="sym"] .tv-bp-pill {
                        font-size: 9px;
                        padding: 0 4px;
                    }
                    .tv-bp-hist-table tbody td[data-col="side"] {
                        order: 2;
                        font-size: 10.5px;
                    }
                    .tv-bp-hist-table tbody td[data-col="qty"] {
                        order: 3;
                        font-size: 10.5px;
                        opacity: 0.85;
                    }
                    .tv-bp-hist-table tbody td[data-col="qty"]::before { content: '×'; opacity: 0.6; }
                    .tv-bp-mob-gen-cards tbody td[data-col="side"] { order: 4; }
                    .tv-bp-mob-gen-cards tbody td[data-col="qty"] { order: 6; font-size: 11px; }
                    .tv-bp-mob-gen-cards tbody td[data-col="qty"]::before { content: 'Qty '; opacity: 0.62; }
                    .tv-bp-hist-table tbody td[data-col="prod"] { display: none; }
                    .tv-bp-mob-gen-cards tbody td[data-col="prod"] { order: 5; }
                    .tv-bp-hist-table tbody td[data-col="net"],
                    .tv-bp-mob-gen-cards tbody td[data-col="net"] {
                        order: 4;
                        margin-left: auto;
                        font-size: 12px;
                        font-weight: 700;
                        text-align: right;
                    }
                    .tv-bp-hist-table tbody td[data-col="net"] .tv-bp-hist-submeta {
                        justify-content: flex-end;
                        font-size: 9.5px;
                    }
                    .tv-bp-mob-gen-cards tbody td[data-col="status"] {
                        order: 2;
                        margin-left: auto;
                    }
                    .tv-bp-hist-table tbody td[data-col="act"] {
                        order: 12;
                        margin-left: auto;
                        flex-shrink: 0;
                    }
                    .tv-bp-hist-table tbody td[data-col="act"] .tv-bp-btn {
                        height: 21px !important;
                        min-block-size: 21px !important;
                        padding: 0 5px !important;
                        font-size: 10px !important;
                    }
                    .tv-bp-hist-table tbody td[data-col="act"] .tv-bp-hist-chart-btn > span,
                    .tv-bp-hist-table tbody td[data-col="act"] .tv-bp-hist-replay-btn > span {
                        display: none;
                    }
                    .tv-bp-mob-gen-cards tbody td[data-col="act"] {
                        order: 3;
                        flex-shrink: 0;
                    }
                    .tv-bp-hist-table tbody td[data-col="open"] {
                        order: 6;
                        flex: 1 1 46%;
                        font-size: 11px;
                        white-space: normal;
                    }
                    .tv-bp-hist-table tbody td[data-col="open"]::before { content: 'In '; opacity: 0.6; font-size: 10px; }
                    .tv-bp-hist-table tbody td[data-col="close"] {
                        order: 7;
                        flex: 1 1 46%;
                        font-size: 11px;
                        white-space: normal;
                        text-align: right;
                    }
                    .tv-bp-hist-table tbody td[data-col="close"]::before { content: 'Out '; opacity: 0.6; font-size: 10px; }
                    .tv-bp-hist-table tbody td[data-col="close"] > span {
                        align-items: flex-end;
                    }
                    .tv-bp-mob-gen-cards tbody td[data-col="avg"] { order: 7; font-size: 11px; }
                    .tv-bp-mob-gen-cards tbody td[data-col="avg"]::before { content: 'Avg '; opacity: 0.62; }
                    .tv-bp-hist-table tbody td[data-col="px"],
                    .tv-bp-mob-gen-cards tbody td[data-col="px"] { order: 6; font-size: 11px; }
                    .tv-bp-hist-table tbody td[data-col="px"]::before,
                    .tv-bp-mob-gen-cards tbody td[data-col="px"]::before { content: 'Px '; opacity: 0.62; }
                    .tv-bp-mob-gen-cards tbody td[data-col="ltp"] { order: 8; font-size: 11px; }
                    .tv-bp-mob-gen-cards tbody td[data-col="ltp"]::before { content: 'LTP '; opacity: 0.62; }
                    .tv-bp-hist-table tbody td[data-col="val"],
                    .tv-bp-mob-gen-cards tbody td[data-col="val"] { order: 7; font-size: 11px; }
                    .tv-bp-hist-table tbody td[data-col="val"]::before,
                    .tv-bp-mob-gen-cards tbody td[data-col="val"]::before { content: 'Val '; opacity: 0.62; }
                    .tv-bp-mob-gen-cards tbody td[data-col="realized"] { order: 9; font-size: 10.5px; }
                    .tv-bp-mob-gen-cards tbody td[data-col="realized"]::before { content: 'Real '; opacity: 0.62; }
                    .tv-bp-mob-gen-cards tbody td[data-col="unr"] { order: 10; font-size: 10.5px; }
                    .tv-bp-mob-gen-cards tbody td[data-col="unr"]::before { content: 'Unr '; opacity: 0.62; }
                    .tv-bp-hist-table tbody td[data-col="fee"] {
                        order: 8;
                        flex: 1 1 100%;
                        font-size: 10.5px;
                        white-space: normal;
                    }
                    .tv-bp-hist-table tbody td[data-col="fee"]::before { content: 'Fee '; opacity: 0.6; }
                    .tv-bp-hist-table tbody td[data-col="fee"] > span {
                        flex-direction: row !important;
                        flex-wrap: wrap;
                        align-items: baseline;
                        gap: 0 5px;
                    }
                    .tv-bp-hist-table tbody td[data-col="fee"] .tv-bp-hist-submeta {
                        margin-top: 0;
                        font-size: 9.5px;
                    }
                    .tv-bp-hist-table tbody td[data-col="swap"] { order: 9; font-size: 10px; }
                    .tv-bp-hist-table tbody td[data-col="swap"]::before { content: 'Swp '; opacity: 0.6; }
                    .tv-bp-hist-table tbody td[data-col="sltp"] {
                        order: 10;
                        flex: 1 1 auto;
                        font-size: 10.5px;
                        white-space: normal;
                    }
                    .tv-bp-hist-table tbody td[data-col="sltp"].tv-bp-hist-empty-sltp { display: none; }
                    .tv-bp-mob-gen-cards tbody td[data-col="ord"] { order: 9; font-size: 10.5px; }
                    .tv-bp-mob-gen-cards tbody td[data-col="msg"] { order: 11; flex: 1 1 100%; font-size: 10.5px; white-space: normal; opacity: 0.85; }
                    .tv-bp-hist-table tbody td[data-col="time"],
                    .tv-bp-mob-gen-cards tbody td[data-col="time"] {
                        order: 11;
                        flex: 1 1 auto;
                        font-size: 10px;
                        opacity: 0.82;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row {
                        margin-left: 8px;
                        width: calc(100% - 8px);
                        border-left: 2px solid #2962ff;
                        padding: 5px 8px;
                        gap: 2px 6px;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="legid"] {
                        order: 1;
                        flex: 1 1 auto;
                        padding-left: 0 !important;
                        font-size: 10.5px;
                        white-space: normal;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="side"] { order: 2; }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="qty"] { order: 3; }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="act"] { order: 4; margin-left: auto; }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="px"] {
                        order: 5;
                        flex: 1 1 55%;
                        font-size: 10.5px;
                        white-space: normal;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="px"]::before { content: ''; }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="legno"] { display: none; }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="fee"] {
                        order: 6;
                        flex: 1 1 100%;
                        font-size: 10px;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="fee"]::before { content: 'Fee '; opacity: 0.6; }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-leg-row td[data-col="time"] {
                        order: 7;
                        font-size: 9.5px;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-detail-row {
                        display: block !important;
                        padding: 0 !important;
                    }
                    .tv-bp-hist-table tbody tr.tv-bp-hist-detail-row > td {
                        display: block !important;
                        width: 100% !important;
                        white-space: normal !important;
                    }
                    .tv-bp-hist-detail-grid {
                        grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                        gap: 5px !important;
                        padding: 6px 8px !important;
                    }
                    .tv-bp-hist-detail-card {
                        padding: 5px 7px !important;
                        font-size: 10px !important;
                        line-height: 1.3 !important;
                    }
                }
                .tv-bp-hist-detail-grid {
                    display: grid;
                    grid-template-columns: repeat(4, minmax(0, 1fr));
                    gap: 6px;
                    padding: 6px 10px;
                }
                .tv-bp-hist-detail-card {
                    border-radius: 5px;
                    padding: 6px 8px;
                    font-size: 10.5px;
                    line-height: 1.35;
                    min-width: 0;
                    word-break: break-word;
                }
                .tv-bp-hist-submeta {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 4px;
                    margin-top: 2px;
                    font-size: 10px;
                    line-height: 1.25;
                    font-variant-numeric: tabular-nums;
                }
                .tv-bp-hist-method-tag {
                    display: inline-flex;
                    align-items: center;
                    padding: 0 4px;
                    height: 15px;
                    border-radius: 3px;
                    font-size: 9.5px;
                    font-weight: 700;
                    letter-spacing: 0.02em;
                    white-space: nowrap;
                }
            `;
            document.head.appendChild(style);
        }

        isWideSubtab(sub) {
            return sub === 'pnl' || sub === 'ledger';
        }

        syncPnlAutoFullscreen(brokerKey, activeSub) {
            const dock = window.TVBottomDock;
            if (!dock || typeof dock.setFullscreen !== 'function') return;
            if (!dock.isOpen) {
                if (!dock._chartJumpRestore) {
                    this._pnlPreFullscreen = null;
                    this._wideTabPreState = null;
                }
                return;
            }
            if (this.isWideSubtab(activeSub)) {
                if (dock.activeTabId !== brokerKey && typeof dock.openTab === 'function') {
                    dock.openTab(brokerKey, { userInitiated: true });
                } else if (dock.slots && dock.slots.get(brokerKey) && !dock.slots.get(brokerKey).classList.contains('active') && typeof dock.mountTab === 'function') {
                    dock.mountTab(brokerKey);
                }
                if (this._wideTabPreState === null) {
                    this._wideTabPreState = {
                        isFullscreen: Boolean(dock.isFullscreen),
                        height: Number(dock.height || 310)
                    };
                    this._pnlPreFullscreen = Boolean(dock.isFullscreen);
                }
                const pref = this._wideTabSessionPref;
                if (!pref || pref.fullscreen !== false) {
                    if (!dock.isFullscreen) {
                        dock.setFullscreen(true, { skipMount: true });
                    }
                } else {
                    const targetH = Math.max(180, Number(pref.height || dock.height || 310));
                    dock.height = targetH;
                    if (dock.isFullscreen) {
                        dock.setFullscreen(false, { skipMount: true });
                    } else {
                        dock.syncLayout();
                    }
                }
            } else if (this._wideTabPreState !== null) {
                const prev = this._wideTabPreState;
                this._wideTabPreState = null;
                this._pnlPreFullscreen = null;
                if (Number(prev.height) > 0) dock.height = Number(prev.height);
                dock.setFullscreen(Boolean(prev.isFullscreen), { skipMount: true });
                dock.syncLayout();
            }
        }

        restorePnlAutoFullscreenIfNeeded(nextDockTabId = '') {
            const dock = window.TVBottomDock;
            if (!dock || typeof dock.setFullscreen !== 'function') return;
            if (nextDockTabId && this.slots.has(nextDockTabId) && this.isWideSubtab(this.subTabs[nextDockTabId])) {
                return;
            }
            if (this._wideTabPreState !== null) {
                const prev = this._wideTabPreState;
                this._wideTabPreState = null;
                this._pnlPreFullscreen = null;
                if (dock.isOpen) {
                    if (Number(prev.height) > 0) dock.height = Number(prev.height);
                    dock.setFullscreen(Boolean(prev.isFullscreen), { skipMount: true });
                    dock.syncLayout();
                }
            }
        }

        onUserDockResized({ isFullscreen, height } = {}) {
            const dock = window.TVBottomDock;
            if (!dock || !dock.isOpen) return;
            const activeTab = dock.activeTabId;
            if (!this.slots.has(activeTab)) return;
            const curSub = this.subTabs[activeTab] || 'positions';
            if (this.isWideSubtab(curSub)) {
                this._wideTabSessionPref = {
                    fullscreen: Boolean(isFullscreen),
                    height: Number(height || dock.height || 310)
                };
            } else if (this._wideTabPreState !== null) {
                this._wideTabPreState = {
                    isFullscreen: Boolean(isFullscreen),
                    height: Number(height || dock.height || 310)
                };
                this._pnlPreFullscreen = Boolean(isFullscreen);
            }
        }

        mount(brokerKey, slotEl) {
            if (!slotEl) return;
            this.activeBroker = brokerKey;
            this.slots.set(brokerKey, slotEl);
            if (brokerKey === 'fyers' && window.FyersAPI) {
                if (typeof window.FyersAPI.connectOrderWebSocket === 'function') {
                    window.FyersAPI.connectOrderWebSocket();
                }
                if (typeof window.FyersAPI.refreshAccountSnapshot === 'function') {
                    window.FyersAPI.refreshAccountSnapshot({ force: false, reason: 'panel_mount' }).catch(() => {});
                }
            }
            this.syncPnlAutoFullscreen(brokerKey, this.subTabs[brokerKey] || 'positions');
            this.renderOrPatch(brokerKey, true);
            this.syncBadgesToDock();
            this._syncInspectQuoteLoop();
        }

        unmount(brokerKey) {
            if (this.activeBroker === brokerKey) {
                this.activeBroker = null;
            }
            const slot = this.slots.get(brokerKey);
            if (slot && slot.querySelectorAll('tbody tr').length >= 25) {
                slot.innerHTML = '';
                slot._liveElMap = null;
                this.structSigByBroker.delete(brokerKey);
            }
            this.tableRowLimits.delete(`${brokerKey}:positions`);
            this.tableRowLimits.delete(`${brokerKey}:orders`);
            this._syncInspectQuoteLoop();
        }

        getMt5Accounts() {
            const api = window.MT5API;
            return (api && Array.isArray(api.accounts)) ? api.accounts : [];
        }

        getTargetMt5Account() {
            const api = window.MT5API;
            const accs = this.getMt5Accounts();
            if (!accs.length) return null;
            const activeId = api && api.activeAccountId ? String(api.activeAccountId) : '';
            if (this.inspectedMt5AccountId) {
                const found = accs.find((a) => String(a.id) === String(this.inspectedMt5AccountId));
                if (found) return found;
            }
            return accs.find((a) => String(a.id) === activeId) || (api && api.getActiveAccount && api.getActiveAccount()) || accs[0];
        }

        getDynRule(item, fallbackAccId = null) {
            if (!item || item.ticket == null) return null;
            const accId = item.account_id || fallbackAccId || null;
            if (window.TradingEngine && typeof window.TradingEngine.getDynamicSlRule === 'function') {
                const r = window.TradingEngine.getDynamicSlRule(item.ticket, accId);
                if (r) return r;
            }
            if (window.MT5API && typeof window.MT5API.getDynamicSlRule === 'function') {
                return window.MT5API.getDynamicSlRule(item.ticket, accId);
            }
            return null;
        }

        getStealthRule(item, fallbackAccId = null) {
            if (!item || item.ticket == null) return null;
            const accId = item.account_id || fallbackAccId || null;
            if (String(accId || '').startsWith('paper') || item.scope === 'main' || item.scope === 'replay') {
                if (window.PaperTrading && typeof window.PaperTrading.getStealthTarget === 'function') {
                    try {
                        const pr = window.PaperTrading.getStealthTarget(item.ticket, accId);
                        if (pr) return pr;
                    } catch (_) {}
                }
            }
            const ui = window.TradeUIInstance;
            if (ui && typeof ui._getStealthRuleForPos === 'function') {
                try {
                    const r = ui._getStealthRuleForPos(accId && !item.account_id ? { ...item, account_id: accId } : item);
                    if (r) return r;
                } catch (_) {}
            }
            if (window.MT5API && typeof window.MT5API.getStealthTarget === 'function') {
                try { return window.MT5API.getStealthTarget(item.ticket, accId); } catch (_) {}
            }
            return null;
        }

        getEffectiveTarget(item, field, accId = null) {
            if (!item) return { price: 0, stealth: false };
            const st = this.getStealthRule(item, accId);
            if (field === 'tp') {
                if (st && st.hide_tp && Number(st.tp) > 0) return { price: Number(st.tp), stealth: true };
                const raw = Number(item.tp || item.virtual_tp || item.hidden_tp || (st && Number(st.tp) > 0 ? st.tp : 0) || 0);
                return { price: raw, stealth: Boolean(item.hide_tp || (st && st.hide_tp)) };
            }
            if (st && st.hide_sl && Number(st.sl) > 0) return { price: Number(st.sl), stealth: true };
            const raw = Number(item.sl || item.virtual_sl || item.hidden_sl || (st && Number(st.sl) > 0 ? st.sl : 0) || 0);
            return { price: raw, stealth: Boolean(item.hide_sl || (st && st.hide_sl)) };
        }

        setChartHoverTicket(ticketOrNull, itemSym = null, isInspectingOther = false) {
            const ui = window.TradeUIInstance;
            if (!ui) return;
            if (ticketOrNull != null) {
                if (isInspectingOther) return;
                if (itemSym && ui.currentSymbol && cleanSymName(itemSym) !== cleanSymName(ui.currentSymbol)) return;
            }
            const parsed = ticketOrNull == null ? null : ((Number.isFinite(Number(ticketOrNull)) && String(Number(ticketOrNull)) === String(ticketOrNull)) ? Number(ticketOrNull) : ticketOrNull);
            ui._hoverFromDock = parsed != null;
            if (parsed != null) {
                ui._activeClusterSelection = null;
                ui._hoveredClusterKey = null;
                if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.hideDesktopClusterPicker === 'function') {
                    window.TVHoverPriceScale.hideDesktopClusterPicker(ui);
                }
            }
            const iframeDoc = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc(null) : (document.querySelector('iframe')?.contentDocument || null);
            if (typeof ui._applyChartHoverState === 'function' && (ui._getChartGroupCount() >= 1 || (ui.nativeOrderLines && ui.nativeOrderLines.size > 0))) {
                ui._applyChartHoverState(parsed, null, iframeDoc);
            } else {
                ui._hoveredOrderTicket = parsed;
                if (typeof ui._refreshOrderGroupHighlight === 'function') ui._refreshOrderGroupHighlight(iframeDoc);
                if (typeof ui._layoutOverlappingChartLines === 'function') ui._layoutOverlappingChartLines();
            }
        }

        _lookupQuoteForSymbol(symRaw, accountId = null) {
            const sym = cleanSymName(symRaw);
            if (!sym) return null;
            const ui = window.TradeUIInstance;
            const api = window.MT5API;
            const activeId = api && api.activeAccountId ? String(api.activeAccountId) : '';
            const accIdStr = accountId ? String(accountId).trim() : '';
            const isChartAcc = !accIdStr || !activeId || accIdStr === activeId;

            if (isChartAcc && ui && cleanSymName(ui.currentSymbol) === sym) {
                const bid = Number(ui.currentBid || 0);
                const ask = Number(ui.currentAsk || 0);
                const last = Number(ui.currentLivePrice || 0);
                if (bid > 0 || ask > 0 || last > 0) {
                    return { bid: bid || last || ask, ask: ask || last || bid, last: last || bid || ask };
                }
            }
            if (accIdStr && api && api._liveQuotesByAccountSymbol) {
                const nowMs = Date.now();
                const accDirect = api._liveQuotesByAccountSymbol.get(`${accIdStr}:${sym}`);
                if (accDirect && (!accDirect.updatedAt || (nowMs - accDirect.updatedAt) < 15000)) return accDirect;
                if (typeof api.canonicalizeSymbol === 'function') {
                    const canon = api.canonicalizeSymbol(sym);
                    const accCanon = canon ? api._liveQuotesByAccountSymbol.get(`${accIdStr}:${canon}`) : null;
                    if (accCanon && (!accCanon.updatedAt || (nowMs - accCanon.updatedAt) < 15000)) return accCanon;
                }
            }
            if (ui && cleanSymName(ui.currentSymbol) === sym) {
                const bid = Number(ui.currentBid || 0);
                const ask = Number(ui.currentAsk || 0);
                const last = Number(ui.currentLivePrice || 0);
                if (bid > 0 || ask > 0 || last > 0) {
                    return { bid: bid || last || ask, ask: ask || last || bid, last: last || bid || ask };
                }
            }
            if (api && api._liveQuotesBySymbol) {
                const direct = api._liveQuotesBySymbol.get(sym);
                if (direct) return direct;
                if (typeof api.canonicalizeSymbol === 'function') {
                    const canon = api.canonicalizeSymbol(sym);
                    const cHit = canon ? api._liveQuotesBySymbol.get(canon) : null;
                    if (cHit) return cHit;
                }
            }
            if (window._tvLatestMarketPrice) {
                const p = Number(window._tvLatestMarketPrice[sym] || window._tvLatestMarketPrice[String(symRaw || '').toUpperCase()] || 0);
                if (p > 0) return { bid: p, ask: p, last: p };
            }
            return null;
        }

        estimateMt5PosLivePnl(pos, fallbackAccId = null) {
            const carry = Number(pos.swap || 0) + Number(pos.commission || 0);
            const ui = window.TradeUIInstance;
            const accId = (pos && pos.account_id) ? String(pos.account_id) : (fallbackAccId ? String(fallbackAccId) : '');
            const q = this._lookupQuoteForSymbol(pos.symbol, accId);
            if (q && ui && typeof ui._estimatePositionPnlAtPrice === 'function') {
                const isBuy = String(pos.type || 'BUY').toUpperCase() === 'BUY';
                const livePx = (isBuy ? Number(q.bid || 0) : Number(q.ask || 0)) || Number(q.last || 0);
                if (livePx > 0) {
                    return {
                        pnl: ui._estimatePositionPnlAtPrice(pos, livePx) + carry,
                        livePx
                    };
                }
            }
            return {
                pnl: Number(pos.profit || 0) + carry,
                livePx: Number(pos.current_price || pos.price_current || pos.open_price || 0)
            };
        }

        _isMt5AccActiveTarget(acc) {
            const api = window.MT5API;
            if (!acc || !api) return false;
            const aid = String(acc.id || '');
            const activeId = api.activeAccountId ? String(api.activeAccountId) : '';
            if (activeId && aid && aid === activeId) return true;
            const actAcc = typeof api.getActiveAccount === 'function' ? api.getActiveAccount() : null;
            if (!actAcc) return false;
            if (String(actAcc.id || '') === aid) return true;
            const aLogin = String(acc.login || '').trim();
            const actLogin = String(actAcc.login || '').trim();
            const aSrv = String(acc.server || '').trim().toLowerCase();
            const actSrv = String(actAcc.server || '').trim().toLowerCase();
            return Boolean(aLogin && actLogin && aLogin === actLogin && (!aSrv || !actSrv || aSrv === actSrv));
        }

        _matchesPosOrOrdAccount(item, acc) {
            if (!item || !acc) return false;
            const itemAid = String(item.account_id || '').trim();
            if (!itemAid) return true;
            const accId = String(acc.id || '').trim();
            const altAccId = String(acc.account_id || '').trim();
            const cleanAccId = accId.replace(/^mt5_/, '');
            const cleanItemAid = itemAid.replace(/^mt5_/, '');
            const login = String(acc.login || '').trim();
            return itemAid === accId ||
                (altAccId && itemAid === altAccId) ||
                (cleanAccId && cleanItemAid === cleanAccId) ||
                (login && (itemAid === login || cleanItemAid === login));
        }

        getMt5AccountMetrics(acc) {
            if (!acc) {
                return {
                    positions: [], orders: [], history: [],
                    balance: 0, equity: 0, unrealizedPnl: 0,
                    margin: 0, freeMargin: 0, marginPct: 100, currencySym: '$'
                };
            }
            const api = window.MT5API;
            const isActiveTarget = this._isMt5AccActiveTarget(acc);
            const posMap = new Map();
            const pushPos = (list) => {
                if (!Array.isArray(list)) return;
                for (let i = 0; i < list.length; i++) {
                    const p = list[i];
                    if (!p || p.ticket == null) continue;
                    if (!this._matchesPosOrOrdAccount(p, acc)) continue;
                    const key = String(p.ticket);
                    if (!posMap.has(key)) {
                        posMap.set(key, p);
                    } else {
                        const prev = posMap.get(key);
                        if ((!prev.current_price && p.current_price) || (!prev.profit && p.profit)) {
                            posMap.set(key, { ...prev, ...p });
                        }
                    }
                }
            };
            pushPos(acc.positions);
            const accHadEmptyPos = posMap.size === 0;
            if (isActiveTarget) {
                if (api && Array.isArray(api.positions)) pushPos(api.positions);
                const ui = window.TradeUIInstance;
                const uiBrokerKey = (window.TradingEngine && ui && typeof window.TradingEngine.getActiveBrokerKey === 'function')
                    ? window.TradingEngine.getActiveBrokerKey(ui.currentSymbol)
                    : 'mt5';
                if (ui && uiBrokerKey === 'mt5') {
                    if (typeof ui._getAccountOpenPositions === 'function') {
                        try {
                            const uiOpen = ui._getAccountOpenPositions();
                            const apiEmpty = api && Array.isArray(api.positions) && api.positions.length === 0;
                            const uiEmpty = !Array.isArray(ui.positions) || ui.positions.length === 0;
                            pushPos((apiEmpty && uiEmpty) ? uiOpen.filter((p) => p && p.account_id) : uiOpen);
                        } catch (_) {}
                    } else if (Array.isArray(ui.positions)) {
                        pushPos(ui.positions);
                    }
                }
            }
            const positions = Array.from(posMap.values());

            if (accHadEmptyPos && positions.length > 0 && api && typeof api.fetchPositions === 'function') {
                const aidStr = String(acc.id);
                const nowMs = Date.now();
                if (!this._posRecoverCooldown) this._posRecoverCooldown = new Map();
                const lastTry = this._posRecoverCooldown.get(aidStr) || 0;
                if (nowMs - lastTry > 2000) {
                    this._posRecoverCooldown.set(aidStr, nowMs);
                    Promise.resolve().then(() => api.fetchPositions(aidStr).catch(() => {}));
                }
            }

            const ordMap = new Map();
            const pushOrd = (list) => {
                if (!Array.isArray(list)) return;
                for (let i = 0; i < list.length; i++) {
                    const o = list[i];
                    if (!o) continue;
                    const oid = o.ticket != null ? o.ticket : o.id;
                    if (oid == null) continue;
                    if (!this._matchesPosOrOrdAccount(o, acc)) continue;
                    const key = String(oid);
                    if (!ordMap.has(key)) ordMap.set(key, o);
                }
            };
            pushOrd(acc.orders);
            if (isActiveTarget) {
                if (api && Array.isArray(api.orders)) pushOrd(api.orders);
                const ui = window.TradeUIInstance;
                if (ui && Array.isArray(ui.orders)) pushOrd(ui.orders);
            }
            const orders = Array.from(ordMap.values());

            const aid = String(acc.id);
            const history = (window.TVMt5HistorySync && window.TVMt5HistorySync.getPanelHistory)
                ? window.TVMt5HistorySync.getPanelHistory(this, api, aid, acc)
                : (this.historyCache.get(aid) || (Array.isArray(acc.history) ? acc.history : []));

            let unrealizedPnl = 0;
            const accIdStr = String(acc.id || '');
            for (let i = 0; i < positions.length; i++) {
                unrealizedPnl += this.estimateMt5PosLivePnl(positions[i], accIdStr).pnl;
            }

            const balance = Number(acc.balance || 0);
            const serverEq = acc.equity != null ? Number(acc.equity) : balance;
            if (positions.length === 0 && serverEq > 0 && Math.abs(serverEq - balance) >= 0.005) {
                unrealizedPnl = serverEq - balance;
            }
            const equity = positions.length > 0 ? (balance + unrealizedPnl) : (serverEq > 0 ? serverEq : balance);
            const margin = Number(acc.margin || 0);
            const freeMargin = acc.margin_free != null ? Number(acc.margin_free) : Math.max(0, equity - margin);
            const marginPct = margin > 0 ? (equity / margin) * 100 : (equity > 0 ? 100 : 0);
            const currencySym = String(acc.currency || 'USD').toUpperCase() === 'INR' ? '₹' : '$';

            return { positions: sortByLatestUpdate(positions), orders: sortByLatestUpdate(orders), history, balance, equity, unrealizedPnl, margin, freeMargin, marginPct, currencySym };
        }

        buildArchivedSnapshot(brokerKey, bundle) {
            const accRec = (bundle && bundle.account) || {};
            const rec = (bundle && bundle.records) || {};
            const sum = accRec.summary || {};
            const curSym = accRec.currencySym || (brokerKey === 'fyers' ? '₹' : '$');
            const hRows = sortByLatestUpdate(Array.isArray(rec.history) ? rec.history : []);
            const hOrds = sortByLatestUpdate(Array.isArray(rec.historyOrders) ? rec.historyOrders : []);
            const hLed = Array.isArray(rec.ledger) ? rec.ledger : [];
            const hChg = rec.chargesBreakdown || [];
            const hReal = Array.isArray(rec.realisedPnl) ? rec.realisedPnl : [];
            const tAcc = {
                id: accRec.accountId || accRec.canonId || 'archived',
                login: accRec.login || '',
                fyId: accRec.fyId || accRec.canonId || '',
                fy_id: accRec.fyId || accRec.canonId || '',
                nickname: `${accRec.label || accRec.canonId || 'Archived'} (Archived)`,
                name: accRec.label || accRec.canonId || 'Archived',
                displayName: accRec.label || accRec.canonId || 'Archived',
                server: accRec.server || '',
                currency: accRec.currency || (brokerKey === 'fyers' ? 'INR' : 'USD'),
                connected: false
            };
            return {
                brokerKey,
                isArchivedReadOnly: true,
                archivedAt: accRec.archivedAt || 0,
                archiveKey: accRec.archiveKey || '',
                readOnly: true,
                connected: false,
                hasApiToken: brokerKey === 'fyers',
                accounts: [tAcc],
                targetAccount: tAcc,
                activeAccountId: String(tAcc.id),
                isInspectingOther: false,
                positions: [],
                positionsOverall: { count_total: 0, count_open: 0, pl_total: 0, pl_realized: 0, pl_unrealized: 0 },
                orders: [],
                allOrders: [],
                trades: [],
                history: hRows,
                historyTrades: hRows,
                historyOrders: hOrds,
                historyLedger: hLed,
                historyCharges: hChg,
                historyRealisedPnl: hReal,
                reportsSummary: { realised: null, charges: null, ledger: null, byFy: {} },
                historyMeta: {
                    loadedOnce: true,
                    reportsLoadedOnce: true,
                    loading: false,
                    reportsLoading: false,
                    syncManifest: rec.syncManifest || {},
                    error: ''
                },
                holdings: [],
                holdingsOverall: { count_total: 0, total_investment: 0, total_current_value: 0, total_pl: 0, pnl_perc: 0 },
                funds: rec.funds || null,
                profile: rec.profile || null,
                balance: Number(sum.balance || 0),
                equity: Number(sum.equity != null ? sum.equity : (sum.balance || 0)),
                unrealizedPnl: 0,
                realizedPnl: Number(sum.netPnl || 0),
                margin: 0,
                freeMargin: Number(sum.balance || 0),
                collaterals: 0,
                marginPct: 100,
                currencySym: curSym
            };
        }

        renderArchivedAccountsSection(brokerKey, theme, thStyle) {
            const db = window.TVAccountArchiveDB;
            let list = db && typeof db.getCachedArchivedSync === 'function' ? db.getCachedArchivedSync(brokerKey) : [];
            if (brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.getArchivedAccounts === 'function') {
                const seen = new Set(list.map((a) => String(a.accountId || a.canonId || '').toUpperCase()));
                for (const pa of window.PaperTrading.getArchivedAccounts()) {
                    const pid = String(pa.id || '').toUpperCase();
                    if (!pid || seen.has(pid)) continue;
                    seen.add(pid);
                    list = list.concat([{
                        archiveKey: `paper::${pid}`,
                        brokerKey: 'paper',
                        accountId: pa.id,
                        canonId: pa.id,
                        label: pa.name || pa.id,
                        server: pa.brokerServer || 'Paper',
                        currencySym: (String(pa.currency || '').toUpperCase() === 'INR') ? '₹' : '$',
                        archivedAt: pa.archivedAt || 0,
                        summary: pa.summary || {},
                        _paperMetaOnly: true
                    }]);
                }
            }
            if (!list.length) return '';
            const activeArchKey = this.archivedInspect && this.archivedInspect[brokerKey] && this.archivedInspect[brokerKey].account
                ? this.archivedInspect[brokerKey].account.archiveKey
                : '';
            return `
                <div style="margin:12px 14px 10px;border:1px solid ${theme.border};border-radius:7px;overflow:hidden;background:${theme.bg};">
                    <div style="padding:7px 12px;background:${theme.subBg};border-bottom:1px solid ${theme.border};display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:11.5px;color:${theme.text};">Saved / Deleted Accounts in IndexedDB (${list.length})</strong>
                        <span style="font-size:10.5px;color:${theme.muted};">P&amp;L, Ledger &amp; History remain preserved after account deletion</span>
                    </div>
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Account</th>
                            <th style="${thStyle}">Archived</th>
                            <th style="${thStyle}">Records</th>
                            <th style="${thStyle}">Balance / Net P&amp;L</th>
                            <th style="${thStyle};text-align:right;">Actions</th>
                        </tr></thead>
                        <tbody>
                            ${list.map((a) => {
                                const sum = a.summary || {};
                                const cur = a.currencySym || (brokerKey === 'fyers' ? '₹' : '$');
                                const net = Number(sum.netPnl || 0);
                                const netCol = net >= 0 ? '#089981' : '#f23645';
                                const isInsp = activeArchKey && activeArchKey === a.archiveKey;
                                const purgeKey = `purge_arch:${brokerKey}:${a.archiveKey}`;
                                const isConfPurge = this.confirmActionKey === purgeKey;
                                const recParts = [
                                    sum.totalTrades ? `${sum.totalTrades} trades` : '',
                                    sum.totalOrders ? `${sum.totalOrders} orders` : '',
                                    sum.totalLedger ? `${sum.totalLedger} ledger` : ''
                                ].filter(Boolean).join(' · ') || 'Saved in IndexedDB';
                                return `
                                    <tr style="background:${isInsp ? (theme.isDark ? 'rgba(41,98,255,0.10)' : 'rgba(41,98,255,0.05)') : 'transparent'};">
                                        <td data-col="acct" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(a.label || a.canonId)}</strong>${a.server ? ` <span style="color:${theme.muted};font-size:10.5px;">· ${escHtml(a.server)}</span>` : ''}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;">${a.archivedAt ? escHtml(fmtTimeCell(a.archivedAt)) : 'Archived'}</td>
                                        <td data-col="msg" style="border-bottom:1px solid ${theme.border};font-size:11px;color:${theme.muted};">${escHtml(recParts)}</td>
                                        <td data-col="net" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;"><span>${cur}${fmtNum(sum.balance || 0)}</span> · <strong style="color:${netCol};">${fmtSignedMoney(net, cur)}</strong></td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                            <button type="button" class="tv-bp-btn tv-bp-inspect-archived" data-arch-key="${escHtml(a.archiveKey)}" data-arch-id="${escHtml(a.accountId || a.canonId || '')}" style="background:${isInsp ? theme.accent : theme.pillBg};color:${isInsp ? '#fff' : theme.text};border-color:${theme.border};">${isInsp ? 'Inspecting' : 'Inspect P&amp;L / History'}</button>
                                            ${brokerKey === 'paper' ? `<button type="button" class="tv-bp-btn tv-bp-restore-archived" data-arch-id="${escHtml(a.accountId || a.canonId || '')}" style="background:rgba(8,153,129,0.12);color:#089981;border-color:rgba(8,153,129,0.35);">Restore</button>` : ''}
                                            ${isConfPurge
                                                ? `<button type="button" class="tv-bp-btn tv-bp-purge-archived-confirm" data-arch-key="${escHtml(a.archiveKey)}" data-arch-id="${escHtml(a.accountId || a.canonId || '')}" style="background:#f23645;color:#fff;">Confirm Delete</button>
                                                   <button type="button" class="tv-bp-btn tv-bp-confirm-cancel" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Cancel</button>`
                                                : `<button type="button" class="tv-bp-btn tv-bp-confirm-arm" data-confirm-key="${escHtml(purgeKey)}" style="background:transparent;color:${theme.muted};border-color:${theme.border};" title="Permanently delete saved archive from IndexedDB">Purge</button>`}
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            `;
        }

        getBrokerSnapshot(brokerKey) {
            if (this.archivedInspect && this.archivedInspect[brokerKey]) {
                return this.buildArchivedSnapshot(brokerKey, this.archivedInspect[brokerKey]);
            }
            if (brokerKey === 'mt5') {
                const api = window.MT5API;
                const accs = this.getMt5Accounts();
                const target = this.getTargetMt5Account();
                const activeId = api && api.activeAccountId ? String(api.activeAccountId) : (target ? String(target.id) : '');
                const m = this.getMt5AccountMetrics(target);
                return {
                    brokerKey: 'mt5',
                    connected: Boolean(api && api.isConnected && accs.length > 0),
                    accounts: accs,
                    targetAccount: target,
                    activeAccountId: activeId,
                    isInspectingOther: Boolean(target && activeId && String(target.id) !== activeId),
                    ...m
                };
            }

            if (brokerKey === 'fyers') {
                const fApi = window.FyersAPI;
                const accs = (fApi && typeof fApi.getAccounts === 'function') ? fApi.getAccounts() : [];
                const active = (fApi && typeof fApi.getActiveAccount === 'function') ? fApi.getActiveAccount() : null;
                const expired = Boolean(!active || (fApi && typeof fApi.isAccountExpired === 'function' && fApi.isAccountExpired(active)));
                const rs = (fApi && typeof fApi.getReadOnlySnapshot === 'function') ? fApi.getReadOnlySnapshot() : null;
                const positions = rs && Array.isArray(rs.positions) ? sortByLatestUpdate(rs.positions) : [];
                const workingOrders = rs && Array.isArray(rs.orders) ? sortByLatestUpdate(rs.orders) : [];
                const allOrders = rs && Array.isArray(rs.allOrders) ? sortByLatestUpdate(rs.allOrders) : workingOrders;
                const trades = rs && Array.isArray(rs.trades) ? sortByLatestUpdate(rs.trades) : [];
                const holdings = rs && Array.isArray(rs.holdings) ? rs.holdings : [];
                const historyTrades = rs && Array.isArray(rs.historyTrades) ? rs.historyTrades : [];
                const historyOrders = rs && Array.isArray(rs.historyOrders) ? rs.historyOrders : [];
                const historyLedger = rs && Array.isArray(rs.historyLedger) ? rs.historyLedger : [];
                const historyCharges = rs && Array.isArray(rs.historyCharges) ? rs.historyCharges : [];
                const historyRealisedPnl = rs && Array.isArray(rs.historyRealisedPnl) ? rs.historyRealisedPnl : [];
                const reportsSummary = (rs && rs.reportsSummary) || { realised: null, charges: null, ledger: null, byFy: {} };
                // Merge today's /tradebook fills (scaling MCX lots by qtyMulti_com) + historical /trade-history into one chronological ledger
                const unifiedHistory = (fApi && typeof fApi.buildUnifiedExecutionHistory === 'function')
                    ? fApi.buildUnifiedExecutionHistory(positions, trades, historyTrades)
                    : [];
                const historyMeta = (rs && rs.historyMeta) || { fromDate: '', toDate: '', pageNo: 1, pageSize: 100, loading: false, loadedOnce: false, hasMoreTrades: false, hasMoreOrders: false, error: '' };
                return {
                    brokerKey: 'fyers',
                    readOnly: true,
                    connected: Boolean(active && !expired),
                    hasApiToken: rs ? Boolean(rs.hasApiToken) : Boolean(active && active.apiAccessToken && !expired),
                    accounts: accs,
                    targetAccount: active,
                    activeAccountId: active ? String(active.id || active.fyId || active.fy_id) : '',
                    isInspectingOther: false,
                    positions,
                    positionsOverall: rs ? rs.positionsOverall : { count_total: 0, count_open: 0, pl_total: 0, pl_realized: 0, pl_unrealized: 0 },
                    orders: workingOrders,
                    allOrders,
                    trades,
                    history: unifiedHistory,
                    historyTrades,
                    historyOrders,
                    historyLedger,
                    historyCharges,
                    historyRealisedPnl,
                    reportsSummary,
                    historyMeta,
                    holdings,
                    holdingsOverall: rs ? rs.holdingsOverall : { count_total: 0, total_investment: 0, total_current_value: 0, total_pl: 0, pnl_perc: 0 },
                    funds: rs ? rs.funds : null,
                    profile: rs ? rs.profile : null,
                    balance: rs ? Number(rs.balance || 0) : 0,
                    equity: rs ? Number(rs.equity || 0) : 0,
                    unrealizedPnl: rs ? Number(rs.unrealizedPnl || 0) : 0,
                    realizedPnl: rs ? Number(rs.realizedPnl || 0) : 0,
                    margin: rs ? Number(rs.margin || 0) : 0,
                    freeMargin: rs ? Number(rs.freeMargin || 0) : 0,
                    collaterals: rs ? Number(rs.collaterals || 0) : 0,
                    marginPct: rs ? Number(rs.marginPct || 100) : 100,
                    currencySym: '₹',
                    orderWsConnected: Boolean(rs && rs.orderWsConnected),
                    orderWsConnecting: Boolean(rs && rs.orderWsConnecting),
                    orderWsViaLeader: Boolean(rs && rs.orderWsViaLeader),
                    orderWsStandby: Boolean(rs && rs.orderWsStandby),
                    dataSource: (rs && rs.dataSource) || 'none',
                    lastUpdatedMs: (rs && rs.lastUpdatedMs) || 0,
                    lastRestSyncMs: (rs && rs.lastRestSyncMs) || 0,
                    lastWsMessageMs: (rs && rs.lastWsMessageMs) || 0,
                    lastError: (rs && rs.lastError) || '',
                    rateLimitStats: rs ? rs.rateLimitStats : null
                };
            }

            const pt = window.PaperTrading;
            const accountsRaw = (pt && typeof pt.getAccounts === 'function') ? pt.getAccounts() : [{ id: 'paper_default', name: 'Paper Simulator', currency: 'USD' }];
            const tabActiveId = (pt && typeof pt.getTabAccountId === 'function') ? pt.getTabAccountId() : 'paper_default';
            const targetId = (this.inspectedPaperAccountId && accountsRaw.some(a => a.id === this.inspectedPaperAccountId))
                ? this.inspectedPaperAccountId
                : tabActiveId;
            const targetMeta = accountsRaw.find(a => a.id === targetId) || accountsRaw[0];
            const effectiveScope = (this.inspectedPaperScope === 'main' || this.inspectedPaperScope === 'replay' || this.inspectedPaperScope === 'backtest')
                ? this.inspectedPaperScope
                : ((pt && typeof pt.getActiveScope === 'function') ? pt.getActiveScope(targetId) : 'main');
            const summary = (pt && typeof pt.getAccountSummary === 'function') ? pt.getAccountSummary(targetId, effectiveScope) : {
                balance: 100000, equity: 100000, floatingPnl: 0, usedMargin: 0, freeMargin: 100000, currency: 'USD'
            };
            const positions = sortByLatestUpdate((pt && typeof pt.getPositions === 'function') ? pt.getPositions(targetId, effectiveScope) : []);
            const orders = sortByLatestUpdate((pt && typeof pt.getOrders === 'function') ? pt.getOrders(targetId, effectiveScope) : []);
            const memHistory = (pt && typeof pt.getHistory === 'function') ? pt.getHistory(targetId, effectiveScope) : [];
            const curHistPage = Number(this.paperHistoryPage || 0);
            const pagedKey = `${targetId}::${effectiveScope}::${curHistPage}`;
            const pagedMatch = Boolean(this.paperPagedHistory && this.paperPagedHistory.key === pagedKey);
            const pagedTotal = pagedMatch ? Number(this.paperPagedHistory.totalCount || 0) : 0;
            const pagedSize = pagedMatch ? Math.max(1, Number(this.paperPagedHistory.pageSize || 100)) : 100;
            const expectedPageLen = Math.min(memHistory.length, pagedSize);
            const pagedStale = Boolean(pagedMatch && curHistPage === 0 && (pagedTotal < memHistory.length || (this.paperPagedHistory.items || []).length < expectedPageLen || Number(summary.closedTradesCount || 0) > pagedTotal));
            if (pagedStale) this.paperPagedHistory = null;
            const isTempAcc = String(targetId || '').startsWith('paper_temp_');
            const hasHistFilter = Boolean(this.historyFromDate || this.historyToDate || (this.selectedSymbols && this.selectedSymbols.size > 0) || (this.symbolFilter && this.symbolFilter.trim()));
            const isTempHistFull = (this.subTabs.paper === 'pnl' || (this.subTabs.paper === 'history' && hasHistFilter)) && isTempAcc && memHistory.length > 0;
            const history = isTempHistFull
                ? memHistory
                : ((pagedMatch && !pagedStale)
                    ? this.paperPagedHistory.items
                    : (this.subTabs.paper === 'history' && isTempAcc ? memHistory.slice(curHistPage * 100, (curHistPage + 1) * 100) : memHistory));
            if (pt && typeof pt.hydrateScope === 'function') {
                const hydKey = `${targetId}::${effectiveScope}`;
                const alreadyHyd = pt._hydratedScopes && pt._hydratedScopes.has && pt._hydratedScopes.has(hydKey);
                if (!alreadyHyd && (!this._paperHydrateReq || !this._paperHydrateReq.has(hydKey))) {
                    if (!this._paperHydrateReq) this._paperHydrateReq = new Set();
                    this._paperHydrateReq.add(hydKey);
                    pt.hydrateScope(targetId, effectiveScope).catch(() => {});
                }
            }
            const paperOrdersLog = (pt && typeof pt.getOrderLog === 'function') ? sortByLatestUpdate(pt.getOrderLog(targetId, effectiveScope)) : orders;
            const paperFillLog = (pt && typeof pt.getFillLog === 'function') ? pt.getFillLog(targetId, effectiveScope) : [];
            const execMode = (pt && typeof pt.getExecutionMode === 'function')
                ? pt.getExecutionMode(targetId)
                : ((targetMeta && targetMeta.executionMode) || 'mt5');
            const openRealized = positions.reduce((s, p) => s + Number(p.realized_profit || 0), 0);
            const closedRealized = history.reduce((s, h) => s + Number(h.profit || 0), 0);
            const activeOverview = (pt && typeof pt.getAllAccountsActiveOverview === 'function')
                ? pt.getAllAccountsActiveOverview(targetId, effectiveScope)
                : null;
            const ovByAcc = new Map((activeOverview && Array.isArray(activeOverview.accounts) ? activeOverview.accounts : []).map(x => [String(x.accountId), x]));
            const mappedAccounts = accountsRaw.map(a => {
                const aid = String(a.id);
                const accInspectScope = aid === targetId ? effectiveScope : 'main';
                const s = (pt && typeof pt.getAccountSummary === 'function')
                    ? pt.getAccountSummary(aid, accInspectScope)
                    : { balance: a.initialBalance || 100000, equity: a.initialBalance || 100000 };
                const ovAcc = ovByAcc.get(aid) || null;
                const mainScope = ovAcc && ovAcc.main ? ovAcc.main : null;
                const replayScope = ovAcc && ovAcc.replay ? ovAcc.replay : null;
                const backtestScope = ovAcc && ovAcc.backtest ? ovAcc.backtest : null;
                return {
                    ...a,
                    nickname: a.name || a.id,
                    balance: s.balance,
                    equity: s.equity,
                    positions: (pt && typeof pt.getPositions === 'function') ? pt.getPositions(aid, accInspectScope) : [],
                    orders: (pt && typeof pt.getOrders === 'function') ? pt.getOrders(aid, accInspectScope) : [],
                    mainScope,
                    replayScope,
                    backtestScope,
                    totalAllPos: ovAcc ? ovAcc.totalPos : ((mainScope ? mainScope.posCount : 0) + (replayScope ? replayScope.posCount : 0) + (backtestScope ? backtestScope.posCount : 0)),
                    totalAllOrd: ovAcc ? ovAcc.totalOrd : ((mainScope ? mainScope.ordCount : 0) + (replayScope ? replayScope.ordCount : 0) + (backtestScope ? backtestScope.ordCount : 0)),
                    connected: true
                };
            });
            const targetAccount = mappedAccounts.find(a => a.id === targetId) || mappedAccounts[0];
            const unrealizedPnl = positions.reduce((s, p) => s + Number(p.profit || 0), 0);
            const balance = Number(summary.balance || 0);
            const equity = positions.length > 0 ? (balance + unrealizedPnl) : Number(summary.equity || balance);
            const margin = Number(summary.usedMargin || 0);
            const freeMargin = Number(summary.freeMargin != null ? summary.freeMargin : Math.max(0, equity - margin));
            const curCode = String((targetMeta && targetMeta.currency) || summary.currency || 'USD').toUpperCase();
            const currencySym = curCode === 'INR' ? '₹' : (curCode === 'EUR' ? '€' : (curCode === 'GBP' ? '£' : (curCode === 'JPY' ? '¥' : '$')));
            const curChartSym = (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || window.tvActiveSymbol || '';
            const chartPendingConflict = (pt && typeof pt.getSameChartPendingConflict === 'function' && curChartSym)
                ? pt.getSameChartPendingConflict(curChartSym, targetId)
                : { hasConflict: false };
            const queuedFutureOrders = (pt && typeof pt.getQueuedFutureOrders === 'function')
                ? pt.getQueuedFutureOrders(null, targetId, effectiveScope)
                : [];
            const chartTimeTravelling = Boolean(pt && typeof pt.isTimeTravelling === 'function' && pt.isTimeTravelling(curChartSym, targetId));
            return {
                brokerKey: 'paper',
                paperUiStyle: execMode,
                executionMode: execMode,
                chartPendingConflict,
                queuedFutureOrders,
                chartTimeTravelling,
                activeOverview,
                connected: true,
                accounts: mappedAccounts,
                targetAccount,
                activeAccountId: tabActiveId,
                isInspectingOther: targetId !== tabActiveId,
                paperScope: effectiveScope,
                positions, orders,
                allOrders: paperOrdersLog,
                trades: paperFillLog,
                history,
                historyOrders: paperOrdersLog,
                realizedPnl: Math.round((openRealized + closedRealized) * 100) / 100,
                collaterals: 0,
                holdingsOverall: { count_total: 0, total_investment: 0, total_current_value: 0, total_pl: 0, pnl_perc: 0 },
                totalHistoryCount: Number(summary.closedTradesCount || history.length || 0),
                balance, equity, unrealizedPnl, margin, freeMargin,
                marginPct: margin > 0 ? (equity / margin) * 100 : 100,
                currencySym
            };
        }

        renderPaperQueuedOrdersBannerHtml(snap, theme) {
            if (!snap || snap.brokerKey !== 'paper') return '';
            const raw = Array.isArray(snap.queuedFutureOrders) ? snap.queuedFutureOrders : [];
            const shown = raw.filter((a) => a && this.matchesSymbolFilter(a.symbol));
            if (!shown.length) return '';
            const pt = window.PaperTrading;
            const getEta = (a) => (pt && typeof pt.getQueuedActionEta === 'function')
                ? pt.getQueuedActionEta(a.ts, a.symbol)
                : { barsText: '', dhmText: '', combinedText: '' };
            const firstEta = getEta(shown[0]);
            return `
                <div style="margin:6px 0 10px;border:1px solid rgba(245,158,11,0.45);background:rgba(245,158,11,0.08);border-radius:8px;padding:8px 10px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                        <div style="display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:800;color:#f59e0b;flex-wrap:wrap;">
                            <span>⏳ Time-Travelling · Queued Future Orders (${shown.length})</span>
                            ${firstEta.combinedText ? `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.14);color:#2962ff;font-size:10px;font-variant-numeric:tabular-nums;">Next: ${escHtml(firstEta.combinedText)}</span>` : ''}
                            <span style="font-size:10.5px;font-weight:500;color:${theme.muted};">Auto-executes at original timestamp &amp; adds/nets onto new positions</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <button type="button" class="tv-bp-btn tv-bp-tt-ff-next" data-tt-id="${escHtml(shown[0].id)}" data-tt-sym="${escHtml(shown[0].symbol || '')}" title="Instant fast-forward to next queued order" style="height:22px;padding:0 8px;font-size:10.5px;font-weight:700;color:#2962ff;background:rgba(41,98,255,0.12);border:1px solid rgba(41,98,255,0.35);">⏩ Next</button>
                            <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-tt-clear" style="height:22px;padding:0 8px;font-size:10.5px;color:#f59e0b;border-color:rgba(245,158,11,0.42);">Clear Queue</button>
                        </div>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:4px;">
                        ${shown.slice(0, 40).map((a) => {
                            const rowEta = getEta(a);
                            return `
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:6px;background:${theme.bg};border:1px solid ${theme.border};font-size:11.5px;">
                                <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;flex-wrap:wrap;">
                                    <span class="tv-bp-pill" style="background:rgba(245,158,11,0.16);color:#f59e0b;font-size:10px;">⏳ Time-Travelling</span>
                                    <strong style="color:${theme.text};">${escHtml(a.symbol || '')}</strong>
                                    <span style="color:${theme.text};font-weight:600;">${escHtml(a.label || '')}</span>
                                    <span style="color:${theme.muted};font-size:10.5px;">@ ${escHtml(a.timeIst || '')}</span>
                                    ${rowEta.combinedText ? `<span style="color:#f59e0b;font-size:10.5px;font-weight:700;font-variant-numeric:tabular-nums;">(${escHtml(rowEta.combinedText)} left)</span>` : ''}
                                </div>
                                <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                                    <button type="button" class="tv-bp-btn tv-bp-tt-ff" data-tt-id="${escHtml(a.id)}" data-tt-sym="${escHtml(a.symbol || '')}" title="Instant fast-forward replay to this queued order" style="height:22px;padding:0 7px;font-size:10.5px;font-weight:700;color:#2962ff;background:rgba(41,98,255,0.12);border:1px solid rgba(41,98,255,0.35);">⏩ Fast-Fwd</button>
                                    <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-tt-skip" data-tt-id="${escHtml(a.id)}" data-tt-sym="${escHtml(a.symbol || '')}" title="Skip this queued order" style="height:22px;min-width:22px;padding:0 6px;font-size:11px;color:${theme.muted};flex-shrink:0;">✕ Skip</button>
                                </div>
                            </div>
                        `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        renderPaperOtherActiveBannerHtml(snap, theme, viewSub = 'positions') {
            if (!snap || snap.brokerKey !== 'paper') return '';
            const ov = snap.activeOverview;
            if (!ov || !Array.isArray(ov.otherAccountsSummary) || ov.otherAccountsSummary.length === 0) return '';
            const chipsHtml = ov.otherAccountsSummary.map((o) => {
                const targetSub = (viewSub === 'orders' && o.ordCount > 0)
                    ? 'orders'
                    : (o.posCount > 0 ? 'positions' : 'orders');
                const cntParts = [];
                if (o.posCount > 0) cntParts.push(`${o.posCount}P`);
                if (o.ordCount > 0) cntParts.push(`${o.ordCount}O`);
                return `
                    <button type="button" class="tv-bp-btn tv-bp-paper-inspect-acc" data-account="${escHtml(o.accountId)}" data-scope="${escHtml(o.scope)}" data-subtab="${targetSub}" title="Inspect ${escHtml(o.label)} (${cntParts.join(' / ')})" style="height:22px;padding:0 8px;font-size:10.5px;font-weight:700;background:${theme.bg};color:${theme.text};border:1px solid rgba(245,158,11,0.42);">
                        <span style="width:6px;height:6px;border-radius:50%;background:#f59e0b;display:inline-block;"></span>
                        <span>${escHtml(o.label)}</span>
                        <span style="color:#d97706;">${escHtml(cntParts.join('·'))}</span>
                    </button>
                `;
            }).join('');
            return `
                <div class="tv-bp-paper-other-banner" style="margin:4px 0 8px;padding:6px 10px;border-radius:7px;border:1px solid rgba(245,158,11,0.38);background:rgba(245,158,11,0.08);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
                        <span style="width:7px;height:7px;border-radius:50%;background:#f59e0b;flex-shrink:0;"></span>
                        <span style="font-size:11px;font-weight:700;color:#d97706;">Active trades in other Paper accounts (${ov.otherPositions}P / ${ov.otherOrders}O):</span>
                        ${chipsHtml}
                    </div>
                    <button type="button" class="tv-bp-btn tv-bp-paper-goto-all" style="height:22px;padding:0 8px;font-size:10.5px;font-weight:700;background:rgba(245,158,11,0.16);color:#d97706;border:1px solid rgba(245,158,11,0.45);flex-shrink:0;">View All (${ov.totalPositions}P · ${ov.totalOrders}O)</button>
                </div>
            `;
        }

        renderPaperAllAccountsActiveHtml(snap, theme, thStyle) {
            if (!snap || snap.brokerKey !== 'paper') return '';
            const ov = snap.activeOverview;
            if (!ov || !Array.isArray(ov.items)) return '';
            const allItems = ov.items;
            const filtered = allItems.filter((it) => it && this.matchesSymbolFilter(it.symbol));
            const curTabId = String(snap.activeAccountId || '');
            return `
                <div class="tv-bp-paper-all-active-wrap" style="margin-top:14px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid ${theme.border};background:${theme.isDark ? 'rgba(255,255,255,0.02)' : 'rgba(19,23,34,0.02)'};">
                        <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                            <strong style="font-size:12px;color:${theme.text};">Active Positions &amp; Pending Orders Across All Paper Accounts</strong>
                            <span class="tv-bp-pill" style="background:rgba(41,98,255,0.12);color:${theme.accent};font-size:10.5px;font-weight:700;">${ov.totalPositions} Pos · ${ov.totalOrders} Ord</span>
                        </div>
                        <span style="font-size:11px;color:${theme.muted};">${filtered.length !== allItems.length ? `Showing ${filtered.length} of ${allItems.length} (filtered)` : `${allItems.length} active total`}</span>
                    </div>
                    ${!filtered.length
                        ? `<div style="padding:18px;text-align:center;color:${theme.muted};font-size:12px;">${allItems.length > 0 ? 'No active items matching the current symbol filter.' : 'No open positions or pending orders across any Paper account or Replay ledger.'}</div>`
                        : `
                        <table class="tv-bp-table tv-bp-mob-gen-cards tv-bp-paper-all-active-table">
                            <thead><tr>
                                <th style="${thStyle}">Kind</th>
                                <th style="${thStyle}">Account / Ledger</th>
                                <th style="${thStyle}">Symbol / Ticket</th>
                                <th style="${thStyle}">Side / Type</th>
                                <th style="${thStyle}">Qty</th>
                                <th style="${thStyle}">Entry / Price</th>
                                <th style="${thStyle}">TP / SL</th>
                                <th style="${thStyle}">Floating PnL</th>
                                <th style="${thStyle}text-align:right;">Inspect</th>
                            </tr></thead>
                            <tbody>
                                ${filtered.map((it) => {
                                    const isPos = it.kind === 'position';
                                    const isBuy = String(it.side || '').includes('BUY');
                                    const pnlVal = Number(it.pnl || 0);
                                    const pnlCol = pnlVal >= 0 ? '#089981' : '#f23645';
                                    const targetSub = isPos ? 'positions' : 'orders';
                                    const tpStr = it.tp > 0 ? fmtNum(it.tp, 2) : '—';
                                    const slStr = it.sl > 0 ? fmtNum(it.sl, 2) : '—';
                                    const isCurInspect = Boolean(it.isCurrentTarget);
                                    const isTabAct = it.accountId === curTabId;
                                    const elig = (window.PaperTrading && typeof window.PaperTrading.isAccountEligibleForChart === 'function')
                                        ? window.PaperTrading.isAccountEligibleForChart(it.accountId)
                                        : { ok: true, reason: '' };
                                    return `
                                        <tr data-symbol="${escHtml(it.symbol)}" style="background:${isCurInspect ? (theme.isDark ? 'rgba(124,58,237,0.06)' : 'rgba(124,58,237,0.03)') : 'transparent'};">
                                            <td data-col="kind" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isPos ? 'rgba(41,98,255,0.12)' : 'rgba(245,158,11,0.14)'};color:${isPos ? theme.accent : '#d97706'};font-weight:700;">${isPos ? 'POS' : 'ORD'}</span></td>
                                            <td data-col="acct" style="border-bottom:1px solid ${theme.border};">
                                                <strong>${escHtml(it.accountName)}</strong>
                                                ${it.scope === 'replay' ? `<span class="tv-bp-pill" style="background:rgba(124,58,237,0.14);color:#7c3aed;font-size:9.5px;">Replay</span>` : ''}
                                                ${isCurInspect ? `<span class="tv-bp-pill" style="background:rgba(8,153,129,0.12);color:#089981;font-size:9.5px;">Viewing</span>` : ''}
                                            </td>
                                            <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-sym-jump" data-symbol="${escHtml(it.symbol)}" style="font-weight:700;cursor:pointer;text-decoration:underline dotted;" title="Open ${escHtml(it.symbol)} on chart">${escHtml(it.symbol)}</span> <span style="color:${theme.muted};font-size:10.5px;">#${escHtml(it.ticket)}</span></td>
                                            <td data-col="side" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(it.side)}</span></td>
                                            <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;"><strong>${escHtml(it.qty)}</strong></td>
                                            <td data-col="px" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${fmtNum(it.price, 2)}</td>
                                            <td data-col="tpsl" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;color:${theme.muted};">${tpStr} / ${slStr}</td>
                                            <td data-col="pnl" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${isPos ? pnlCol : theme.muted};font-variant-numeric:tabular-nums;">${isPos ? fmtSignedMoney(pnlVal, it.currencySym) : 'Pending'}</td>
                                            <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                                <button type="button" class="tv-bp-btn tv-bp-paper-inspect-acc" data-account="${escHtml(it.accountId)}" data-scope="${escHtml(it.scope)}" data-subtab="${targetSub}" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">${isPos ? 'Open Pos' : 'Open Ord'}</button>
                                                ${!isTabAct ? `<button type="button" class="tv-bp-btn tv-bp-paper-activate-acc" data-account="${escHtml(it.accountId)}" ${!elig.ok ? `disabled title="${escHtml(elig.reason)}" style="opacity:0.5;cursor:not-allowed;background:${theme.pillBg};color:${theme.muted};border-color:${theme.border};"` : 'style="background:#7c3aed;color:#fff;"'}>${!elig.ok ? '🔒 Locked' : 'Use on Tab'}</button>` : ''}
                                            </td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    `}
                </div>
            `;
        }

        _resolveVisibleBrokerKey() {
            const dock = window.TVBottomDock;
            if (dock && dock.isOpen && dock.activeTabId) {
                if (!this.slots.has(dock.activeTabId) && dock.slots && dock.slots.has(dock.activeTabId) &&
                    (dock.activeTabId === 'mt5' || dock.activeTabId === 'fyers' || dock.activeTabId === 'paper')) {
                    this.mount(dock.activeTabId, dock.slots.get(dock.activeTabId));
                }
                if (this.slots.has(dock.activeTabId)) {
                    this.activeBroker = dock.activeTabId;
                    return dock.activeTabId;
                }
            }
            if (this.activeBroker && this.slots.has(this.activeBroker)) return this.activeBroker;
            return null;
        }

        onLiveTickOrAccountSync(accDisp = null) {
            this.syncBadgesToDock(accDisp);
            const brokerKey = this._resolveVisibleBrokerKey();
            if (brokerKey) {
                this.renderOrPatch(brokerKey, false);
            }
        }

        onMt5QuoteTick() {
            if (this._quoteTickRaf) return;
            const nowMs = performance.now();
            const mt5Api = window.MT5API;
            const posCnt = mt5Api && Array.isArray(mt5Api.positions) ? mt5Api.positions.length : 0;
            if (posCnt >= 40 && this._lastMt5TickRenderAt && (nowMs - this._lastMt5TickRenderAt) < 90) {
                return;
            }
            this._quoteTickRaf = requestAnimationFrame(() => {
                this._quoteTickRaf = null;
                this._lastMt5TickRenderAt = performance.now();
                this.syncBadgesToDock();
                const brokerKey = this._resolveVisibleBrokerKey();
                if (brokerKey === 'mt5') {
                    this.renderOrPatch('mt5', false);
                }
            });
        }

        onPaperQuoteTick() {
            if (this._paperTickRaf) return;
            this._paperTickRaf = requestAnimationFrame(() => {
                this._paperTickRaf = null;
                this.syncBadgesToDock();
                if (this._resolveVisibleBrokerKey() !== 'paper') return;
                const slot = this.slots.get('paper');
                const snap = this.getBrokerSnapshot('paper');
                const activeSub = this.subTabs.paper || 'positions';
                if (slot && snap) {
                    this.patchLiveNumbers('paper', slot, snap, activeSub);
                }
            });
        }

        /**
         * Bidirectional sync: Chart orderline / floating confirm bar -> inline table editor row.
         */
        onChartPendingEditChanged(pending) {
            if (!pending || !pending.ticket) return;
            const isPend = pending.actionType === 'edit_pending_order' || pending.actionType === 'modify_pending_target';
            const isPos = pending.actionType === 'edit_both' || pending.actionType === 'modify_target' || pending.actionType === 'modify_dyn_sl';
            if (!isPend && !isPos) return;

            const kind = isPend ? 'order' : 'pos';
            const key = `${kind}:${pending.ticket}`;
            const curItem = isPend
                ? ((pending.data && pending.data.ord) || pending.ord)
                : ((pending.data && pending.data.pos) || pending.fallbackPos);
            if (!curItem) return;

            const existingDyn = this.getDynRule(curItem, curItem.account_id);
            const stagedDyn = pending.stagedDynRule !== undefined ? pending.stagedDynRule : existingDyn;
            const isDynLine = pending.actionType === 'modify_dyn_sl' || (!pending.isTpEdit && pending.slMode === 'dyn');

            let tp = '';
            let sl = '';
            if (pending.actionType === 'edit_both' || pending.actionType === 'edit_pending_order') {
                tp = pending._rawTp !== undefined ? pending._rawTp : (Number(pending.nextTp || 0) > 0 ? String(pending.nextTp) : '');
                sl = pending._rawSl !== undefined ? pending._rawSl : (Number(pending.nextSl || 0) > 0 ? String(pending.nextSl) : '');
            } else if (pending.actionType === 'modify_target' || pending.actionType === 'modify_pending_target') {
                const effOtherTp = this.getEffectiveTarget(curItem, 'tp', curItem.account_id).price;
                const effOtherSl = this.getEffectiveTarget(curItem, 'sl', curItem.account_id).price;
                tp = pending.isTpEdit
                    ? (Number(pending.nextPrice || 0) > 0 ? String(pending.nextPrice) : '')
                    : (effOtherTp > 0 ? String(effOtherTp) : '');
                sl = !pending.isTpEdit
                    ? (Number(pending.nextPrice || 0) > 0 ? String(pending.nextPrice) : '')
                    : (effOtherSl > 0 ? String(effOtherSl) : '');
            } else {
                const effTp = this.getEffectiveTarget(curItem, 'tp', curItem.account_id).price;
                const effSl = this.getEffectiveTarget(curItem, 'sl', curItem.account_id).price;
                tp = effTp > 0 ? String(effTp) : '';
                sl = effSl > 0 ? String(effSl) : '';
            }

            const dynTrigger = isDynLine
                ? (Number(pending.nextPrice || 0) > 0 ? String(pending.nextPrice) : '')
                : (stagedDyn && Number(stagedDyn.trigger_price) > 0 ? String(stagedDyn.trigger_price) : '');
            const dynEnabled = isDynLine ? true : Boolean(stagedDyn && Number(stagedDyn.trigger_price) > 0);
            const dynTf = (isDynLine ? pending.dynTf : (stagedDyn && stagedDyn.timeframe)) || '5';
            const dynExitMode = (isDynLine ? pending.dynExitMode : (stagedDyn && stagedDyn.exit_mode)) || 'market';
            const dynExitPreset = (isDynLine ? pending.dynExitPreset : (stagedDyn && stagedDyn.exit_preset)) || (dynExitMode === 'specific_price' ? 'last_candle_close' : 'market');
            const dynExitPrice = isDynLine ? pending.dynExitPrice : (stagedDyn && stagedDyn.exit_price);
            const dynWickTrail = isDynLine ? (pending.dynWickTrail !== false) : (stagedDyn ? stagedDyn.wick_trail !== false : true);
            const dynHardSl = isDynLine ? pending.dynHardSl : (stagedDyn && stagedDyn.hard_sl);
            const dynStealth = isDynLine ? Boolean(pending.dynStealth) : Boolean(stagedDyn && stagedDyn.hide_sl);

            const ui = window.TradeUIInstance;
            const decimals = (ui && typeof ui._getSymbolDecimals === 'function') ? ui._getSymbolDecimals(curItem.symbol) : 2;
            const keepRawOrFmt = (raw, prevStr) => {
                if (raw === '' || raw === null || raw === undefined) return '';
                const n = Number(raw);
                if (!Number.isFinite(n) || n <= 0) return '';
                if (prevStr !== undefined && prevStr !== '' && Number(prevStr) === n) return String(prevStr);
                return typeof raw === 'string' && raw.trim() !== '' ? raw : n.toFixed(decimals);
            };
            const fmtOpt = (v, prevStr) => keepRawOrFmt(v, prevStr);

            const prev = this.inlineDraft;
            const wasSameKey = Boolean(prev && prev.key === key);
            const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
            const focusedSel = (cls) => Boolean(activeEl && activeEl.classList && activeEl.classList.contains(cls));

            const nextTpStr = (wasSameKey && focusedSel('tv-bp-ed-tp')) ? prev.tp : fmtOpt(tp, wasSameKey ? prev.tp : undefined);
            const nextSlStr = (wasSameKey && focusedSel('tv-bp-ed-sl')) ? prev.sl : fmtOpt(sl, wasSameKey ? prev.sl : undefined);
            const nextPxStr = isPend ? ((wasSameKey && focusedSel('tv-bp-ed-price')) ? prev.price : fmtOpt(pending.nextPrice || curItem.price, wasSameKey ? prev.price : undefined)) : '';
            const nextLotsStr = isPend ? ((wasSameKey && focusedSel('tv-bp-ed-lots')) ? prev.lots : String(pending.nextLots || curItem.lots || 0.01)) : String(curItem.lots || 0.01);
            const nextDynTrigStr = (wasSameKey && focusedSel('tv-bp-ed-dyntrig')) ? prev.dynTrigger : fmtOpt(dynTrigger, wasSameKey ? prev.dynTrigger : undefined);
            const nextDynExitPxStr = (wasSameKey && focusedSel('tv-bp-ed-dynexitpx')) ? prev.dynExitPrice : fmtOpt(dynExitPrice, wasSameKey ? prev.dynExitPrice : undefined);
            const nextDynHardSlStr = (wasSameKey && focusedSel('tv-bp-ed-dynhardsl')) ? prev.dynHardSl : fmtOpt(dynHardSl, wasSameKey ? prev.dynHardSl : undefined);
            const nextHideTp = pending.hideTp !== undefined ? Boolean(pending.hideTp) : Boolean(this.getStealthRule(curItem)?.hide_tp);
            const nextHideSl = pending.hideSl !== undefined ? Boolean(pending.hideSl) : Boolean(this.getStealthRule(curItem)?.hide_sl);
            const nextSaving = pending.status === 'sending';
            const nextErr = pending.status === 'error' ? (pending.statusText || 'Error') : '';

            const structureChanged = !wasSameKey ||
                prev.dynEnabled !== dynEnabled ||
                prev.dynExitMode !== dynExitMode ||
                prev.dynExitPreset !== dynExitPreset ||
                prev.dynWickTrail !== dynWickTrail ||
                prev.hideTp !== nextHideTp ||
                prev.hideSl !== nextHideSl ||
                prev.dynStealth !== dynStealth ||
                prev.saving !== nextSaving ||
                prev.err !== nextErr ||
                (!prev.tp !== !nextTpStr) ||
                (!prev.sl !== !nextSlStr);

            this.inlineDraft = {
                key,
                kind,
                brokerKey: (window.TradingEngine && window.TradingEngine.getActiveBrokerKey()) || 'mt5',
                accountId: curItem.account_id ? String(curItem.account_id) : (window.MT5API ? String(window.MT5API.activeAccountId || '') : ''),
                item: curItem,
                decimals,
                tp: nextTpStr,
                sl: nextSlStr,
                hideTp: nextHideTp,
                hideSl: nextHideSl,
                lots: nextLotsStr,
                price: nextPxStr,
                dynEnabled,
                dynTrigger: nextDynTrigStr,
                dynTf,
                dynExitMode,
                dynExitPreset,
                dynExitPrice: nextDynExitPxStr,
                dynWickTrail,
                dynHardSl: nextDynHardSlStr,
                dynHardSlUserEdited: Boolean(pending._hardSlUserEdited),
                dynStealth,
                hadExistingDyn: Boolean(existingDyn),
                saving: nextSaving,
                err: nextErr
            };

            const broker = this.inlineDraft.brokerKey;
            if (this.activeBroker === broker && this.slots.has(broker)) {
                if (!structureChanged) {
                    this._syncDraftToInlineInputs(this.slots.get(broker));
                } else {
                    this.renderOrPatch(broker, true);
                }
            }
        }

        onChartPendingEditDismissed(ticket) {
            if (!this.inlineDraft) return;
            if (ticket == null || String(this.inlineDraft.item.ticket) !== String(ticket)) return;
            const broker = this.inlineDraft.brokerKey;
            this.inlineDraft = null;
            if (this.activeBroker === broker && this.slots.has(broker)) {
                this.renderOrPatch(broker, true);
            }
        }

        _syncDraftToInlineInputs(slot) {
            if (!slot || !this.inlineDraft) return;
            const row = slot.querySelector('.tv-bp-inline-edit-row');
            if (!row) {
                this.renderOrPatch(this.inlineDraft.brokerKey, true);
                return;
            }
            const setVal = (sel, v) => {
                const el = row.querySelector(sel);
                if (el && document.activeElement !== el && el.value !== String(v)) {
                    el.value = String(v);
                }
            };
            setVal('.tv-bp-ed-tp', this.inlineDraft.tp);
            setVal('.tv-bp-ed-sl', this.inlineDraft.sl);
            setVal('.tv-bp-ed-price', this.inlineDraft.price);
            setVal('.tv-bp-ed-lots', this.inlineDraft.lots);
            setVal('.tv-bp-ed-dyntrig', this.inlineDraft.dynTrigger);
            setVal('.tv-bp-ed-dyntf', this.inlineDraft.dynTf);
            const exitVal = this.inlineDraft.dynExitMode === 'specific_price'
                ? `specific_price:${this.inlineDraft.dynExitPreset || 'last_candle_close'}`
                : 'market';
            setVal('.tv-bp-ed-dynmode', exitVal);
            setVal('.tv-bp-ed-dynexitpx', this.inlineDraft.dynExitPrice);
            setVal('.tv-bp-ed-dynhardsl', this.inlineDraft.dynHardSl);
            const dynCb = row.querySelector('.tv-bp-ed-dynon');
            if (dynCb && document.activeElement !== dynCb) dynCb.checked = Boolean(this.inlineDraft.dynEnabled);
            const dynWickCb = row.querySelector('.tv-bp-ed-dynwick');
            if (dynWickCb && document.activeElement !== dynWickCb) dynWickCb.checked = this.inlineDraft.dynWickTrail !== false;
        }

        syncBadgesToDock(accDisp = null) {
            const dock = window.TVBottomDock;
            if (!dock || typeof dock.updateTabLiveText !== 'function') return;

            const theme = this.getTheme();
            const mt5Api = window.MT5API;
            const activeAcc = (mt5Api && typeof mt5Api.getActiveAccount === 'function')
                ? mt5Api.getActiveAccount()
                : (this.getMt5Accounts()[0] || null);
            const mt5Online = Boolean(
                mt5Api && mt5Api.isConnected && activeAcc &&
                activeAcc.connected !== false && activeAcc.is_connected !== false
            );

            const accs = this.getMt5Accounts();
            let totalPosAll = 0;
            let totalOrdAll = 0;
            let totalHistAll = 0;
            let otherActiveAccCount = 0;
            const activeAccId = activeAcc ? String(activeAcc.id) : '';
            const activeSummaryParts = [];
            for (const a of accs) {
                if (!a) continue;
                const aid = String(a.id || '');
                const aPos = (aid === activeAccId)
                    ? this.getMt5AccountMetrics(a).positions.length
                    : (Array.isArray(a.positions) ? a.positions.length : 0);
                const aOrd = (aid === activeAccId)
                    ? this.getMt5AccountMetrics(a).orders.length
                    : (Array.isArray(a.orders) ? a.orders.length : 0);
                const cachedHist = this.historyCache.get(aid);
                const aHist = (cachedHist && cachedHist.length) || (Array.isArray(a.history) ? a.history.length : 0);
                totalPosAll += aPos;
                totalOrdAll += aOrd;
                totalHistAll += aHist;
                if (aid !== activeAccId && (aPos > 0 || aOrd > 0)) {
                    otherActiveAccCount++;
                    const aLbl = (a.nickname || `MT5 #${a.login || aid}`).slice(0, 14);
                    activeSummaryParts.push(`${aLbl}: ${aPos}P/${aOrd}O`);
                }
            }

            const chartBrokerId = (typeof dock.getChartBrokerId === 'function') ? dock.getChartBrokerId() : 'mt5';
            const mt5BadgeText = (totalPosAll > 0 && totalOrdAll > 0)
                ? `${totalPosAll}P·${totalOrdAll}O`
                : (totalPosAll > 0 ? String(totalPosAll) : (totalOrdAll > 0 ? `${totalOrdAll}O` : ''));
            const mt5HasAnyData = Boolean(mt5Online || totalPosAll > 0 || totalOrdAll > 0 || totalHistAll > 0);
            const mt5Visible = Boolean(mt5Online || totalPosAll > 0 || totalOrdAll > 0 || totalHistAll > 0 || (dock.isOpen && dock.activeTabId === 'mt5'));

            const buildMt5Identity = (acc) => {
                if (!acc) return { tabLabel: '', fullTip: 'MT5' };
                const nick = String(acc.nickname || '').trim();
                const login = String(acc.login || acc.account_number || acc.id || '').trim();
                const name = String(acc.name || '').trim();
                const tabLabel = (nick || login).slice(0, 14);
                const dispName = nick || name;
                const fullTip = (login && dispName && login !== dispName)
                    ? `#${login} (${dispName})`
                    : (login ? `#${login}${name && name !== login ? ` (${name})` : ''}` : (dispName || 'MT5'));
                return { tabLabel, fullTip, dispName: dispName || (login ? `MT5 #${login}` : 'MT5') };
            };

            if (mt5Online) {
                const m = this.getMt5AccountMetrics(activeAcc);
                const useDisp = accDisp && accDisp.activeBrokerKey === 'mt5' && accDisp.balanceText;
                const rawEqStr = useDisp ? accDisp.balanceText : `${m.currencySym}${fmtNum(m.equity)}`;
                const eqText = rawEqStr.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
                const pnlVal = useDisp ? accDisp.openPnl : m.unrealizedPnl;
                const pnlText = (Math.abs(pnlVal) >= 0.005) ? ` (${fmtSignedMoney(pnlVal, m.currencySym)})` : '';
                const mt5Ident = buildMt5Identity(activeAcc);
                const liveCol = Math.abs(pnlVal) >= 0.005
                    ? (pnlVal >= 0 ? '#089981' : '#f23645')
                    : theme.text;
                const inspTag = (this.inspectedMt5AccountId && String(this.inspectedMt5AccountId) !== String(activeAcc.id)) ? 'Inspecting' : '';
                const flt = (window.TVFleetMirror && typeof window.TVFleetMirror.getDiscoveryState === 'function')
                    ? window.TVFleetMirror.getDiscoveryState()
                    : null;
                const fltPending = (flt && flt.counts && flt.counts.pending) || 0;
                const diffCnt = (flt && flt.counts && flt.counts.diff) || 0;
                const algoOff = Boolean(activeAcc.connected !== false && activeAcc.is_connected !== false && activeAcc.trade_allowed === false);
                const subBadgeText = inspTag || (diffCnt > 0 ? `⚠ ${diffCnt}` : (algoOff ? '⊘ Algo OFF' : ''));
                const balOnlyText = `${eqText}${pnlText}`;
                const propEval = this.getPropEvaluation('mt5', {
                    targetAccount: activeAcc,
                    balance: m.balance,
                    equity: m.equity,
                    unrealizedPnl: m.unrealizedPnl,
                    margin: m.margin,
                    freeMargin: m.freeMargin,
                    marginPct: m.marginPct,
                    currencySym: m.currencySym,
                    positions: m.positions,
                    orders: m.orders,
                    history: m.history
                });
                const quickJumps = [
                    { id: 'positions', label: 'Positions', count: totalPosAll, showWhenNonZero: true },
                    { id: 'orders', label: 'Orders', count: totalOrdAll, showWhenNonZero: true },
                    { id: 'fleet', label: 'Fleet', count: fltPending, diffCount: diffCnt, alwaysVisible: true },
                    { id: 'all_accounts', label: 'All Accounts', count: accs.length },
                    ...(propEval ? [{ id: 'prop_rules', label: 'Rules Audit', count: null, alertLevel: propEval.overall }] : []),
                    { id: 'history', label: 'History', count: m.history.length },
                    { id: 'pnl', label: 'P&L', count: null },
                    { id: 'ledger', label: 'Ledger', count: null },
                    { id: 'activity', label: 'Activity', count: null }
                ];
                const fleetHint = otherActiveAccCount > 0 ? ` · Other MT5 active (${activeSummaryParts.join(', ')})` : '';

                const mt5Health = window.TVConnectionHealth?.evaluateMt5Health?.(window.MT5API, activeAcc) || null;
                const mt5Sub = mt5Health ? (mt5Health.state === 'online' ? subBadgeText : mt5Health.shortBadge) : subBadgeText;
                const mt5Col = mt5Health && mt5Health.state !== 'online' ? mt5Health.color : liveCol;
                const mt5Tip = mt5Health ? `${mt5Ident.fullTip} · ${mt5Health.label} (${mt5Health.tooltip}) · Equity ${eqText}${pnlText}${fleetHint}${algoOff ? ' | Algo OFF' : ''}` : `${mt5Ident.fullTip} · Equity ${eqText}${pnlText}${fleetHint}${algoOff ? ' | Algo OFF' : ''}`;
                dock.updateTabLiveText('mt5', {
                    title: mt5Ident.tabLabel,
                    liveText: balOnlyText,
                    openLiveText: balOnlyText,
                    closedLiveText: balOnlyText,
                    liveColor: mt5Col,
                    liveTitle: mt5Tip,
                    badge: mt5BadgeText,
                    otherActiveCount: otherActiveAccCount,
                    subBadge: mt5Sub,
                    algoOff,
                    connected: mt5Health ? mt5Health.state === 'online' : true,
                    visible: mt5Visible,
                    quickJumps
                });
            } else {
                const mt5OffIdent = buildMt5Identity(activeAcc);
                const offEp = activeAcc && window.MT5API?.getEndpointForAccount?.(activeAcc.id) || (window.MT5API?.endpoints || []).find(e => e && e.enabled);
                const isDnsPending = Boolean(offEp && offEp._offlineReason === 'tunnel_dns_nxdomain');
                const offStatusText = mt5HasAnyData ? (isDnsPending ? 'Tunnel DNS' : 'Offline') : '';
                const offTip = isDnsPending ? `${mt5OffIdent.fullTip} · Quick Tunnel DNS offline/propagating — auto-recovery active` : (activeAcc ? `${mt5OffIdent.fullTip} · Account/Bridge Offline — click Sync to recover` : 'No MT5 account added — click to connect');
                dock.updateTabLiveText('mt5', {
                    title: mt5OffIdent.tabLabel,
                    liveText: offStatusText,
                    openLiveText: isDnsPending ? 'Tunnel DNS' : 'Offline',
                    closedLiveText: offStatusText,
                    liveColor: isDnsPending ? '#ff9800' : theme.muted,
                    liveTitle: offTip,
                    badge: mt5BadgeText,
                    otherActiveCount: otherActiveAccCount,
                    subBadge: '',
                    algoOff: false,
                    connected: false,
                    visible: mt5Visible,
                    quickJumps: []
                });
            }

            const fyersSnap = this.getBrokerSnapshot('fyers');
            const fPosCnt = fyersSnap.positions.filter((p) => Number(p.netQty || 0) !== 0).length;
            const fOrdCnt = fyersSnap.orders.length;
            const fHoldCnt = Array.isArray(fyersSnap.holdings) ? fyersSnap.holdings.length : 0;
            const fTradeCnt = Array.isArray(fyersSnap.trades) ? fyersSnap.trades.length : 0;
            const fyersOnline = Boolean(fyersSnap.connected && fyersSnap.targetAccount);
            const fyersHasData = Boolean(fPosCnt > 0 || fOrdCnt > 0 || fTradeCnt > 0 || fHoldCnt > 0);
            const fyersVisible = Boolean(fyersOnline || fyersHasData || (dock.isOpen && dock.activeTabId === 'fyers'));
            if (fyersSnap.connected && fyersSnap.targetAccount) {
                const fName = String(fyersSnap.targetAccount.fyId || fyersSnap.targetAccount.fy_id || fyersSnap.targetAccount.displayName || fyersSnap.targetAccount.name || '').slice(0, 14);
                const fPnl = Number(fyersSnap.unrealizedPnl || 0);
                const fEq = Number(fyersSnap.equity || fyersSnap.balance || 0);
                const hasFunds = Boolean(fyersSnap.funds);
                const fEqStr = hasFunds ? `₹${fmtNum(fEq)}`.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1') : '';
                const fPnlTxt = (hasFunds && Math.abs(fPnl) >= 0.005) ? ` (${fmtSignedMoney(fPnl, '₹')})` : '';
                const fLiveCol = (hasFunds && Math.abs(fPnl) >= 0.005)
                    ? (fPnl >= 0 ? '#089981' : '#f23645')
                    : (fyersSnap.orderWsConnected ? '#089981' : theme.text);
                const fBadge = (fPosCnt > 0 && fOrdCnt > 0)
                    ? `${fPosCnt}P·${fOrdCnt}O`
                    : (fPosCnt > 0 ? String(fPosCnt) : (fOrdCnt > 0 ? `${fOrdCnt}O` : ''));
                const fQuickJumps = [
                    { id: 'positions', label: 'Positions', count: fyersSnap.positions.length, showWhenNonZero: true },
                    { id: 'orders', label: 'Orders', count: fOrdCnt, showWhenNonZero: true },
                    { id: 'trades', label: 'Trades', count: fTradeCnt },
                    { id: 'holdings', label: 'Holdings', count: fHoldCnt },
                    { id: 'history', label: 'History', count: (fyersSnap.historyTrades || []).length },
                    { id: 'pnl', label: 'P&L', count: null },
                    { id: 'ledger', label: 'Ledger', count: (fyersSnap.historyLedger || []).length || null },
                    { id: 'all_accounts', label: 'Accounts', count: fyersSnap.accounts.length },
                    { id: 'activity', label: 'Activity', count: null }
                ];
                const fyHealth = window.TVConnectionHealth?.evaluateFyersHealth?.(window.FyersAPI, fyersSnap) || null;
                const fySub = fyHealth ? fyHealth.shortBadge : (fyersSnap.orderWsConnected ? 'WS' : '');
                const fyCol = fyHealth && fyHealth.state !== 'online' ? fyHealth.color : fLiveCol;
                const fyTip = fyHealth ? `${fName || 'Account'} · ${fyHealth.label} · ${fyHealth.tooltip}` : `${fName || 'Account'} · Read-Only · ${fyersSnap.orderWsConnected ? 'Order WS Live' : 'REST Fallback'}`;
                dock.updateTabLiveText('fyers', {
                    title: fName,
                    liveText: `${fEqStr}${fPnlTxt}`,
                    openLiveText: `${fEqStr}${fPnlTxt}`,
                    closedLiveText: `${fEqStr}${fPnlTxt}`,
                    liveColor: fyCol,
                    liveTitle: fyTip,
                    badge: fBadge,
                    subBadge: fySub,
                    otherActiveCount: 0,
                    connected: fyHealth ? (fyHealth.state === 'online' || fyHealth.state === 'standby') : true,
                    visible: fyersVisible,
                    quickJumps: fQuickJumps
                });
            } else {
                const fOffAcc = fyersSnap.targetAccount || (fyersSnap.accounts && fyersSnap.accounts[0]) || null;
                const fOffId = fOffAcc ? String(fOffAcc.fyId || fOffAcc.fy_id || fOffAcc.displayName || fOffAcc.name || '').slice(0, 14) : '';
                dock.updateTabLiveText('fyers', {
                    title: fOffId,
                    liveText: fyersHasData ? 'Offline' : '',
                    openLiveText: 'Offline',
                    closedLiveText: fyersHasData ? 'Offline' : '',
                    liveColor: theme.muted,
                    liveTitle: fyersSnap.accounts.length > 0 ? `${fOffId || 'Account'} Offline / Token Expired — click to refresh` : 'No account added — click to connect',
                    badge: '',
                    subBadge: '',
                    otherActiveCount: 0,
                    connected: false,
                    visible: fyersVisible,
                    quickJumps: []
                });
            }

            const paperSnap = this.getBrokerSnapshot('paper');
            const paperOv = paperSnap.activeOverview || null;
            const paperPosAll = paperOv ? Number(paperOv.totalPositions || 0) : paperSnap.positions.length;
            const paperOrdAll = paperOv ? Number(paperOv.totalOrders || 0) : paperSnap.orders.length;
            const paperCnt = paperPosAll + paperOrdAll;
            const paperOtherCnt = paperOv ? Number(paperOv.otherActiveCount || 0) : 0;
            const paperBadgeText = (paperPosAll > 0 && paperOrdAll > 0)
                ? `${paperPosAll}P·${paperOrdAll}O`
                : (paperPosAll > 0 ? String(paperPosAll) : (paperOrdAll > 0 ? `${paperOrdAll}O` : ''));
            const paperPnl = Number(paperSnap.unrealizedPnl || 0);
            const pSym = paperSnap.currencySym || '$';
            const paperEqNum = Number(paperSnap.equity || 0);
            const paperEqStr = `${pSym}${fmtNum(paperEqNum)}`;
            const paperPnlTxt = Math.abs(paperPnl) >= 0.005 ? ` (${fmtSignedMoney(paperPnl, pSym)})` : '';
            const paperEqTxt = `${paperEqStr}${paperPnlTxt}`;
            const isTabPaper = Boolean(window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode());
            const paperHistTotal = Number(paperSnap.totalHistoryCount || paperSnap.history.length || 0);
            const chartBrokerOnline = (chartBrokerId === 'fyers') ? Boolean(fyersOnline || fyersHasData) : Boolean(mt5Online || totalPosAll > 0 || totalOrdAll > 0 || totalHistAll > 0);
            const noRealBrokersVisible = !mt5Visible && !fyersVisible;
            const showPaperFallback = Boolean(!chartBrokerOnline || noRealBrokersVisible);
            const showPaperLive = Boolean(isTabPaper || dock.activeTabId === 'paper' || paperCnt > 0 || showPaperFallback);
            const paperVisible = Boolean(window.PaperTrading || isTabPaper || paperCnt > 0 || paperHistTotal > 0 || paperSnap.accounts.length > 0 || (window.PaperTrading?.getArchivedAccounts?.().length > 0) || (dock.isOpen && dock.activeTabId === 'paper') || showPaperFallback);
            if (typeof dock.setBrokerTabOrderForPaper === 'function') {
                dock.setBrokerTabOrderForPaper(isTabPaper, chartBrokerId);
            }
            const paperStyle = paperSnap.paperUiStyle || paperSnap.executionMode || 'mt5';
            const paperQuickJumps = paperStyle === 'fyers'
                ? [
                    { id: 'positions', label: 'Positions', count: paperPosAll, showWhenNonZero: true },
                    { id: 'orders', label: 'Orders', count: paperOrdAll, showWhenNonZero: true },
                    { id: 'trades', label: 'Trades', count: (paperSnap.trades || []).length },
                    { id: 'all_accounts', label: 'All Accounts', count: paperSnap.accounts.length },
                    { id: 'history', label: 'History', count: paperSnap.totalHistoryCount || paperSnap.history.length },
                    { id: 'pnl', label: 'P&L', count: null },
                    { id: 'ledger', label: 'Ledger', count: null },
                    { id: 'activity', label: 'Activity', count: null }
                ]
                : [
                    { id: 'positions', label: 'Positions', count: paperPosAll, showWhenNonZero: true },
                    { id: 'orders', label: 'Orders', count: paperOrdAll, showWhenNonZero: true },
                    { id: 'all_accounts', label: 'All Accounts', count: paperSnap.accounts.length },
                    { id: 'history', label: 'History', count: paperSnap.totalHistoryCount || paperSnap.history.length },
                    { id: 'pnl', label: 'P&L', count: null },
                    { id: 'ledger', label: 'Ledger', count: null },
                    { id: 'activity', label: 'Activity', count: null }
                ];
            const paperRawName = String((paperSnap.targetAccount && paperSnap.targetAccount.name) || '').trim();
            const paperRawId = String((paperSnap.targetAccount && paperSnap.targetAccount.id) || '').trim();
            const paperTabId = (paperRawName && !/^paper(\s+account)?$/i.test(paperRawName))
                ? paperRawName.slice(0, 18)
                : ((paperRawId && paperRawId !== 'paper_default') ? paperRawId.slice(0, 18) : 'Sim');
            const paperOtherHint = (paperOv && paperOv.otherSummaryText) ? ` · Other Paper active (${paperOv.otherSummaryText})` : '';
            dock.updateTabLiveText('paper', {
                title: paperTabId,
                liveText: showPaperLive ? paperEqTxt : '',
                openLiveText: paperEqTxt,
                closedLiveText: showPaperLive ? paperEqTxt : '',
                liveColor: Math.abs(paperPnl) >= 0.005 ? (paperPnl >= 0 ? '#089981' : '#f23645') : (isTabPaper ? '#8b5cf6' : theme.text),
                liveTitle: `${paperTabId} · Equity ${paperEqTxt}${paperOtherHint}`,
                badge: paperBadgeText,
                otherActiveCount: paperOtherCnt,
                connected: paperVisible,
                visible: paperVisible,
                quickJumps: paperQuickJumps
            });

            if (!this._syncingAvailability && typeof dock.syncActiveTabForAvailability === 'function') {
                this._syncingAvailability = true;
                try { dock.syncActiveTabForAvailability(); } finally { this._syncingAvailability = false; }
            }
        }

        getPropEvaluation(brokerKey, snap) {
            if (brokerKey !== 'mt5' || !snap || !snap.targetAccount) return null;
            const pa = window.TVPropAudit && window.TVPropAudit.manager;
            if (!pa || typeof pa.getAccountRules !== 'function') return null;
            const cfg = pa.getAccountRules(String(snap.targetAccount.id));
            if (!cfg) return null;
            return pa.evaluateAccountRules(snap.targetAccount, snap, snap.history || [], snap.positions || []);
        }

        getActiveFilterSymbols(snap) {
            const counts = new Map();
            const add = (rawSym, kind) => {
                const s = cleanSymName(rawSym);
                if (!s) return;
                let entry = counts.get(s);
                if (!entry) {
                    entry = { sym: s, posCount: 0, ordCount: 0, histCount: 0 };
                    counts.set(s, entry);
                }
                if (kind === 'pos') entry.posCount++;
                else if (kind === 'ord') entry.ordCount++;
                else entry.histCount++;
            };
            const positions = (snap && Array.isArray(snap.positions)) ? snap.positions : [];
            const orders = (snap && Array.isArray(snap.orders)) ? snap.orders : [];
            const history = (snap && Array.isArray(snap.history)) ? snap.history : [];
            positions.forEach((p) => add(p && (p.symbol || p.ticker), 'pos'));
            orders.forEach((o) => add(o && (o.symbol || o.ticker), 'ord'));
            history.forEach((h) => add(h && (h.symbol || h.ticker), 'hist'));
            if (this.selectedSymbols && this.selectedSymbols.size > 0) {
                for (const s of this.selectedSymbols) {
                    if (!counts.has(s)) counts.set(s, { sym: s, posCount: 0, ordCount: 0, histCount: 0 });
                }
            }
            return Array.from(counts.values()).sort((a, b) => {
                const aLive = a.posCount + a.ordCount;
                const bLive = b.posCount + b.ordCount;
                if ((aLive > 0) !== (bLive > 0)) return aLive > 0 ? -1 : 1;
                if (aLive !== bLive) return bLive - aLive;
                if (a.histCount !== b.histCount) return b.histCount - a.histCount;
                return a.sym.localeCompare(b.sym);
            });
        }

        matchesSymbolFilter(rawSym) {
            const rawU = String(rawSym || '').trim().toUpperCase();
            const s = cleanSymName(rawSym);
            if (!s && !rawU) return false;
            if (this.selectedSymbols && this.selectedSymbols.size > 0) {
                return this.selectedSymbols.has(s) || this.selectedSymbols.has(rawU);
            }
            const symQ = this.symbolFilter.trim().toUpperCase();
            if (!symQ) return true;
            const cleanQ = cleanSymName(symQ);
            return rawU.includes(symQ) || s.includes(symQ) || (cleanQ ? s.includes(cleanQ) : false);
        }

        closeSymbolSuggestDropdown() {
            this.symbolPickerOpen = false;
            this._symAnchorEl = null;
            if (this._symSuggestEl) {
                this._symSuggestEl.style.display = 'none';
            }
        }

        renderSymbolSuggestDropdown(brokerKey, anchorEl, snap) {
            if (!anchorEl || !document.body) {
                this.closeSymbolSuggestDropdown();
                return;
            }
            this.symbolPickerOpen = true;
            this._symAnchorEl = anchorEl;
            this._symSuggestBroker = brokerKey;
            const theme = this.getTheme();
            const q = this.symbolFilter.trim().toUpperCase();
            const allSyms = this.getActiveFilterSymbols(snap);
            const activeSub = this.subTabs[brokerKey] || 'positions';
            const filteredList = allSyms.filter((item) => {
                const hasLive = (item.posCount + item.ordCount) > 0;
                const isSel = this.selectedSymbols.has(item.sym);
                if (!q && !hasLive && !isSel && activeSub !== 'history' && activeSub !== 'pnl' && activeSub !== 'ledger') return false;
                if (q) return item.sym.includes(q);
                return true;
            });

            let pop = this._symSuggestEl;
            if (!pop || !document.body.contains(pop)) {
                pop = document.createElement('div');
                pop.id = 'tv-bp-sym-suggest';
                document.body.appendChild(pop);
                this._symSuggestEl = pop;
            }
            if (!this._symOutsideBound) {
                this._symOutsideBound = true;
                document.addEventListener('pointerdown', (ev) => {
                    if (!this.symbolPickerOpen) return;
                    const t = ev.target;
                    if (this._symSuggestEl && this._symSuggestEl.contains(t)) return;
                    if (t && t.closest && t.closest('.tv-bp-sym-filter-wrap')) return;
                    this.closeSymbolSuggestDropdown();
                }, true);
            }

            const rect = anchorEl.getBoundingClientRect();
            if (!anchorEl.isConnected || rect.width <= 0 || rect.height <= 0) {
                this.closeSymbolSuggestDropdown();
                return;
            }
            const vw = window.innerWidth || 1200;
            const vh = window.innerHeight || 800;
            const popW = Math.min(280, Math.max(210, vw - 16));
            const left = Math.max(8, Math.min(vw - popW - 8, Math.round(rect.right - popW)));
            const spaceAbove = rect.top - 8;
            const spaceBelow = vh - rect.bottom - 8;
            const openAbove = spaceAbove >= 140 || spaceAbove >= spaceBelow;

            pop.style.background = theme.bg;
            pop.style.color = theme.text;
            pop.style.border = `1px solid ${theme.border}`;
            pop.style.width = `${popW}px`;
            pop.style.left = `${left}px`;
            if (openAbove) {
                pop.style.top = 'auto';
                pop.style.bottom = `${Math.max(8, Math.round(vh - rect.top + 4))}px`;
                pop.style.maxHeight = `${Math.min(270, Math.max(110, Math.floor(spaceAbove)))}px`;
            } else {
                pop.style.bottom = 'auto';
                pop.style.top = `${Math.max(8, Math.round(rect.bottom + 4))}px`;
                pop.style.maxHeight = `${Math.min(270, Math.max(110, Math.floor(spaceBelow)))}px`;
            }
            pop.style.display = 'flex';

            const rowsHtml = filteredList.length
                ? filteredList.map((item) => {
                    const checked = this.selectedSymbols.has(item.sym);
                    const badges = [];
                    if (item.posCount > 0) badges.push(`${item.posCount}P`);
                    if (item.ordCount > 0) badges.push(`${item.ordCount}O`);
                    if (!badges.length && item.histCount > 0) badges.push(`${item.histCount}H`);
                    const badgeTxt = badges.join(' · ') || '0';
                    return `
                        <div class="tv-bp-sym-opt" data-sym="${escHtml(item.sym)}" style="border-bottom:1px solid ${theme.border};${checked ? 'background:rgba(41,98,255,0.08);' : ''}">
                            <input type="checkbox" ${checked ? 'checked' : ''} tabindex="-1" style="margin:0;accent-color:${theme.accent};cursor:pointer;">
                            <span style="font-weight:700;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;">${escHtml(item.sym)}</span>
                            <span style="font-size:10px;font-weight:600;color:${theme.muted};font-variant-numeric:tabular-nums;">${escHtml(badgeTxt)}</span>
                            <button type="button" class="tv-bp-sym-only" data-sym="${escHtml(item.sym)}" title="Filter only ${escHtml(item.sym)}" style="height:18px;padding:0 5px;border-radius:3px;border:1px solid ${theme.border};background:${theme.pillBg};color:${theme.text};font-size:9.5px;font-weight:600;cursor:pointer;">Only</button>
                        </div>
                    `;
                }).join('')
                : `<div style="padding:14px 10px;text-align:center;color:${theme.muted};font-size:11px;">No active symbols match "${escHtml(q)}".</div>`;

            pop.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 9px;background:${theme.subBg};border-bottom:1px solid ${theme.border};flex-shrink:0;">
                    <span style="font-size:10.5px;font-weight:700;color:${theme.muted};text-transform:uppercase;letter-spacing:0.3px;">Active Symbols${this.selectedSymbols.size ? ` (${this.selectedSymbols.size})` : ''}</span>
                    <span style="display:inline-flex;align-items:center;gap:4px;">
                        <button type="button" class="tv-bp-sym-all" style="height:19px;padding:0 6px;border-radius:4px;border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};font-size:10px;font-weight:600;cursor:pointer;">All</button>
                        ${(this.selectedSymbols.size > 0 || this.symbolFilter) ? `<button type="button" class="tv-bp-sym-reset" style="height:19px;padding:0 6px;border-radius:4px;border:1px solid rgba(242,54,69,0.35);background:rgba(242,54,69,0.10);color:#f23645;font-size:10px;font-weight:600;cursor:pointer;">Clear</button>` : ''}
                    </span>
                </div>
                <div style="overflow-y:auto;overscroll-behavior:contain;flex:1 1 auto;">
                    ${rowsHtml}
                </div>
            `;

            const syncAfterSelect = () => {
                const slotNow = this.slots.get(brokerKey);
                const snapNow = this.getBrokerSnapshot(brokerKey);
                this.renderOrPatch(brokerKey, true);
                const newWrap = slotNow ? slotNow.querySelector('.tv-bp-sym-filter-wrap') : null;
                if (this.symbolPickerOpen && newWrap) {
                    this.renderSymbolSuggestDropdown(brokerKey, newWrap, snapNow);
                }
            };

            pop.querySelectorAll('.tv-bp-sym-only').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const s = btn.getAttribute('data-sym');
                    if (!s) return;
                    this.selectedSymbols = new Set([s]);
                    this.symbolFilter = '';
                    this.pnlSelectedPeriodKey = '';
                    this.closeSymbolSuggestDropdown();
                    this.renderOrPatch(brokerKey, true);
                };
            });
            pop.querySelectorAll('.tv-bp-sym-opt').forEach((row) => {
                row.onclick = (e) => {
                    if (e.target && e.target.closest('.tv-bp-sym-only')) return;
                    e.stopPropagation();
                    const s = row.getAttribute('data-sym');
                    if (!s) return;
                    if (this.selectedSymbols.has(s)) this.selectedSymbols.delete(s);
                    else this.selectedSymbols.add(s);
                    this.pnlSelectedPeriodKey = '';
                    syncAfterSelect();
                };
            });
            const allBtn = pop.querySelector('.tv-bp-sym-all');
            if (allBtn) {
                allBtn.onclick = (e) => {
                    e.stopPropagation();
                    const liveItems = allSyms.filter((it) => (it.posCount + it.ordCount) > 0 || activeSub === 'history' || activeSub === 'pnl' || activeSub === 'ledger');
                    this.selectedSymbols = new Set(liveItems.map((it) => it.sym));
                    this.pnlSelectedPeriodKey = '';
                    syncAfterSelect();
                };
            }
            const rstBtn = pop.querySelector('.tv-bp-sym-reset');
            if (rstBtn) {
                rstBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.selectedSymbols.clear();
                    this.symbolFilter = '';
                    this.pnlSelectedPeriodKey = '';
                    syncAfterSelect();
                };
            }
        }

        computeStructureSignature(brokerKey, snap, activeSub) {
            const targetId = snap.targetAccount ? String(snap.targetAccount.id || snap.targetAccount.fy_id || '') : '';
            const symQ = this.symbolFilter.trim().toUpperCase();
            const symSelSig = this.selectedSymbols && this.selectedSymbols.size > 0
                ? Array.from(this.selectedSymbols).sort().join(',')
                : '';
            const posSig = snap.positions.map((p) => {
                const accId = p.account_id ? String(p.account_id) : targetId;
                const tpEff = this.getEffectiveTarget(p, 'tp', accId);
                const slEff = this.getEffectiveTarget(p, 'sl', accId);
                const dyn = this.getDynRule(p, accId);
                const uTs = activeSub === 'positions' ? getItemLastUpdatedMs(p) : 0;
                return `${p.ticket}:${tpEff.price}:${tpEff.stealth ? 1 : 0}:${slEff.price}:${slEff.stealth ? 1 : 0}:${p.lots || ''}:${dyn ? `${dyn.trigger_price}:${dyn.timeframe}:${dyn.exit_mode}` : ''}:${uTs}`;
            }).join(',');
            const ordSig = snap.orders.map((o) => {
                const accId = o.account_id ? String(o.account_id) : targetId;
                const tpEff = this.getEffectiveTarget(o, 'tp', accId);
                const slEff = this.getEffectiveTarget(o, 'sl', accId);
                const dyn = this.getDynRule(o, accId);
                const uTs = activeSub === 'orders' ? getItemLastUpdatedMs(o) : 0;
                return `${o.ticket || o.id}:${o.price || ''}:${tpEff.price}:${tpEff.stealth ? 1 : 0}:${slEff.price}:${slEff.stealth ? 1 : 0}:${dyn ? dyn.trigger_price : ''}:${uTs}`;
            }).join(',');
            const pa = window.TVPropAudit && window.TVPropAudit.manager;
            const algoStateVal = snap.targetAccount && snap.targetAccount.is_connected !== false && snap.targetAccount.trade_allowed !== undefined
                ? (snap.targetAccount.trade_allowed ? 1 : 0)
                : -1;
            const accSig = snap.accounts.map((a) => {
                const aid = a.id || a.fy_id;
                const pc = (brokerKey === 'mt5' && pa) ? pa.getAccountRules(aid) : null;
                const hasEq = Number(a.equity != null ? a.equity : (a.balance || 0)) > 0 ? 1 : 0;
                const algoBit = a.trade_allowed ? 1 : 0;
                return `${aid}:${a.connected !== false}:${hasEq}:${algoBit}:${pc ? pc.updatedAt : 0}`;
            }).join(',');
            const dockFsBit = (window.TVBottomDock && window.TVBottomDock.isFullscreen) ? 1 : 0;
            const ledTypesSig = this.fyersLedgerSelectedTypes instanceof Set
                ? Array.from(this.fyersLedgerSelectedTypes).sort().join(',')
                : 'ALL';
            const mt5LedTypesSig = this.mt5LedgerSelectedTypes instanceof Set
                ? Array.from(this.mt5LedgerSelectedTypes).sort().join(',')
                : 'ALL';
            const histSig = (activeSub === 'history' || activeSub === 'pnl' || activeSub === 'ledger')
                ? `${this.historyViewMode}:${this.reversalMode}:${this.historyRangePreset}:${this.historyFromDate}:${this.historyToDate}:${this.historyTzMode}:${snap.history.length}:${this._histChartHighlightIds.length > 0 ? 1 : 0}:${Array.from(this.expandedCampaignKeys || []).join(',')}:${this.pnlGranularity}:${this.pnlEquityMode || 'sequence'}:${this.pnlSelectedPeriodKey}:${this.pnlMobSection || 'all'}:${window.TVPnlTablesView?.stateSig?.(this.pnlTableState) || ''}:${this.pnlInspectedTrade ? (this.pnlInspectedTrade.campaignId || this.pnlInspectedTrade.ticket || 1) : 0}:${this._pnlInspectReturn ? 1 : 0}:${this._flashHistReturnKey ? 1 : 0}:${dockFsBit}:${this.fyersLedgerTxFilter}:${ledTypesSig}:${this.mt5LedgerTxFilter}:${mt5LedTypesSig}:${this.mt5LedgerLimit}:${(snap.historyMeta && snap.historyMeta.loading) ? 1 : 0}:${(snap.historyMeta && snap.historyMeta.reportsLoading) ? 1 : 0}:${(snap.historyMeta && snap.historyMeta.syncProgress) || ''}`
                : `${this.historyTzMode}:${snap.history.length > 0 ? 1 : 0}:${snap.history.length}`;
            const propEvalSig = this.getPropEvaluation(brokerKey, snap);
            const propSig = propEvalSig ? `${propEvalSig.cfg.updatedAt}:${propEvalSig.cfg.selectedRuleId || 'daily_loss'}:${propEvalSig.overall}` : '';
            const actLen = (activeSub === 'activity' && window.TradeUIInstance) ? String(window.TradeUIInstance.activityLogs.length) : '';
            const editSig = this.inlineDraft ? `${this.inlineDraft.key}:${this.inlineDraft.dynEnabled}:${this.inlineDraft.dynExitMode}:${this.inlineDraft.hideTp}:${this.inlineDraft.hideSl}:${this.inlineDraft.saving}:${this.inlineDraft.err}` : '';
            let fltSig = '';
            if (brokerKey === 'mt5' && window.TVFleetMirror && typeof window.TVFleetMirror.getDiscoveryState === 'function') {
                const flt = window.TVFleetMirror.getDiscoveryState();
                const diffSig = (flt.linkedDiffs || []).map((d) => d.sig).join(',');
                const linkSig = Array.from((flt.linkByTicket || new Map()).entries()).map(([k, v]) => `${k}:${v.memberCount}:${v.pendingUpdate ? v.pendingUpdate.sig : ''}`).join(',');
                const pendSig = activeSub === 'fleet'
                    ? (flt.pendingGroups || []).map((g) => `${g.accountId}:${g.items.map((it) => `${it.ticket}:${it.targets.entry}:${it.targets.tp}:${it.targets.sl}:${it.scaledLots}:${it.isSyncedToActive ? it.syncedToTicket : 0}`).join(';')}`).join(',')
                    : `${(flt.counts && flt.counts.pending) || 0}`;
                const ghostSig = activeSub === 'fleet'
                    ? Array.from((window.TVFleetMirror.plottedGhosts || new Map()).keys()).sort().join(',')
                    : '';
                const lm = activeSub === 'fleet'
                    ? `${window.TVFleetMirror.lotMode || 'source'}:${window.TVFleetMirror.fixedLots || 0.01}`
                    : '';
                fltSig = `${flt.canonSym || ''}|${diffSig}|${linkSig}|${pendSig}|${ghostSig}|${lm}`;
            }
            const isMobDenseSig = (window.innerWidth || 1200) <= 720
                ? (activeSub === 'positions'
                    ? (this.isMobDenseRows(brokerKey, snap.positions.length) ? 'DP1' : 'DP0')
                    : (activeSub === 'orders' ? (this.isMobDenseRows(brokerKey, snap.orders.length) ? 'DO1' : 'DO0') : ''))
                : '';
            const exitSelSig = this.confirmActionKey && this.confirmActionKey.startsWith('exit_acc:')
                ? Array.from((this.exitSelectedTickers.get(this.confirmActionKey) || [])).sort().join(',')
                : '';
            const revSig = this.reverseDockDraft ? `${this.reverseDockDraft.key}:${this.reverseDockDraft.step}:${this.reverseDockDraft.revMode}:${this.reverseDockDraft.sending}:${this.reverseDockDraft.err}` : '';
            const rowLim = (activeSub === 'positions' || activeSub === 'orders')
                ? (this.tableRowLimits.get(`${brokerKey}:${activeSub}`) || 60)
                : 0;
            const shMeta = snap.historyMeta && snap.historyMeta.syncHealth;
            const shSig = shMeta ? `${shMeta.verifiedCount}:${shMeta.failedCount}:${shMeta.partialCount}:${shMeta.pendingCount}:${shMeta.allVerified ? 1 : 0}` : '';
            const histOrdStSig = this.fyersHistOrderStatuses instanceof Set ? Array.from(this.fyersHistOrderStatuses).sort().join(',') : 'ALL';
            const liveOrdStSig = this.fyersLiveOrderStatuses instanceof Set ? Array.from(this.fyersLiveOrderStatuses).sort().join(',') : 'ALL';
            const execSig = (window.TradingEngine && typeof window.TradingEngine.getBrokerExecutionMode === 'function')
                ? window.TradingEngine.getBrokerExecutionMode(brokerKey)
                : '';
            const ovSig = snap.activeOverview
                ? `${snap.activeOverview.totalPositions}:${snap.activeOverview.totalOrders}:${snap.activeOverview.otherActiveCount}:${activeSub === 'all_accounts' ? (snap.activeOverview.items || []).map(i => `${i.kind}:${i.accountId}:${i.scope}:${i.ticket}`).join(',') : ''}`
                : '';
            const chartBrokerSig = window.TradingEngine?.getActiveBrokerKey ? window.TradingEngine.getActiveBrokerKey() : (window.PaperTrading?.isTabPaperMode?.() ? 'paper' : brokerKey);
            const pmSig = (brokerKey === 'paper') ? (chartBrokerSig === 'paper' ? 'PM1' : 'PM0') : `CB:${chartBrokerSig}`;
            const fyersSig = (brokerKey === 'fyers' || brokerKey === 'paper')
                ? `${brokerKey === 'fyers' ? 'FY' : 'PP'}:${pmSig}:${execSig}:${snap.executionMode || 'mt5'}:${snap.paperUiStyle || 'mt5'}:${snap.paperScope || 'main'}:${ovSig}:${snap.hasApiToken ? 1 : 0}:${snap.orderWsConnected ? 1 : 0}:${snap.orderWsConnecting ? 1 : 0}:${snap.orderWsStandby ? 1 : 0}:${snap.dataSource || ''}:${snap.rateLimitStats ? snap.rateLimitStats.plan : ''}:${this.fyersOrdersShowAll ? 1 : 0}:${this.fyersHistoryMode}:${histOrdStSig}:${liveOrdStSig}:${this.fyersSyncMatrixOpen ? 1 : 0}:${this.fyersSyncMatrixOnlyErrors ? 1 : 0}:${shSig}:${(snap.allOrders || []).length}:${(snap.trades || []).length}:${(snap.holdings || []).length}:${(snap.historyTrades || []).length}:${(snap.historyOrders || []).length}:${(snap.historyLedger || []).length}:${(snap.historyCharges || []).length}:${(snap.historyRealisedPnl || []).length}:${snap.totalHistoryCount || 0}:${snap.historyMeta ? `${snap.historyMeta.loading}:${snap.historyMeta.reportsLoading ? 1 : 0}:${snap.historyMeta.reportsLoadedOnce ? 1 : 0}:${snap.historyMeta.pageNo}:${snap.historyMeta.fromDate}:${snap.historyMeta.toDate}:${snap.historyMeta.priorFyLoaded ? 1 : 0}:${snap.historyMeta.fullHistoryComplete ? 1 : 0}:${snap.historyMeta.error || ''}:${snap.historyMeta.reportsError || ''}` : ''}:${snap.funds ? 1 : 0}:${snap.profile ? 1 : 0}:${snap.lastError || ''}`
                : `MT5:${pmSig}:${execSig}`;
            return [
                brokerKey, targetId, snap.activeAccountId, snap.isInspectingOther,
                activeSub, this.mobileSubtabsOpen ? 1 : 0, this.mobileDetailsOpen ? 1 : 0, rowLim, symQ, symSelSig, accSig, posSig, ordSig, histSig, propSig, actLen, fltSig,
                algoStateVal, this.confirmActionKey || '', revSig, exitSelSig, Array.from(this.exitingAccountKeys).sort().join(','), editSig, isMobDenseSig, fyersSig, this.getTheme().isDark
            ].join('|');
        }

        isMobDenseRows(brokerKey, count) {
            if ((window.innerWidth || 1200) > 720 || !(count > 1)) return false;
            const slotEl = this.slots.get(brokerKey);
            const bodyEl = slotEl && slotEl.querySelector('.tv-bp-body');
            const dock = window.TVBottomDock;
            const availH = (bodyEl && bodyEl.clientHeight > 40)
                ? bodyEl.clientHeight
                : Math.max(120, ((dock && dock.isOpen ? (dock.isFullscreen ? window.innerHeight : dock.height) : 310) - 72));
            return (count * 76) > availH;
        }

        getServerOffsetSec(snap, leg = null) {
            if (leg && leg.broker_offset_sec != null && Number.isFinite(Number(leg.broker_offset_sec))) {
                return Number(leg.broker_offset_sec);
            }
            const firstWithOff = (snap && Array.isArray(snap.history))
                ? snap.history.find((h) => h && h.broker_offset_sec != null)
                : null;
            if (firstWithOff) return Number(firstWithOff.broker_offset_sec);
            const acc = snap && snap.targetAccount;
            if (acc && acc.broker_offset_sec != null && Number.isFinite(Number(acc.broker_offset_sec))) {
                return Number(acc.broker_offset_sec);
            }
            const srv = String((acc && acc.server) || '').toLowerCase();
            if (srv.includes('deriv')) return 0;
            return 7200;
        }

        getHistoryTzLabel(snap) {
            if (this.historyTzMode === 'utc') return 'UTC';
            if (this.historyTzMode === 'server') {
                const offSec = this.getServerOffsetSec(snap);
                const offHrs = Math.round((offSec / 3600) * 10) / 10;
                return `Server UTC${offHrs >= 0 ? `+${offHrs}` : offHrs}`;
            }
            return 'IST';
        }

        cycleHistoryTzMode(brokerKey) {
            const order = ['ist', 'server', 'utc'];
            const idx = order.indexOf(this.historyTzMode);
            this.historyTzMode = order[(idx + 1) % order.length];
            try {
                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('tv_bp_hist_tz', this.historyTzMode);
                }
            } catch (_) {}
            this.renderOrPatch(brokerKey, true);
        }

        formatHistoryTime(rawTime, snap, leg = null) {
            if (rawTime == null || rawTime === '') return '—';
            const ms = toEpochMs(rawTime);
            if (!(ms > 0)) return '—';
            const isServer = this.historyTzMode === 'server';
            const targetTz = this.historyTzMode === 'ist' ? 'Asia/Kolkata' : 'UTC';
            const effMs = isServer
                ? ((leg && Number(leg.time_server_ms) > 0) ? Number(leg.time_server_ms) : (ms + this.getServerOffsetSec(snap, leg) * 1000))
                : ms;
            if (!this._histFmtCache) this._histFmtCache = new Map();
            const yrKey = `yr|${targetTz}`;
            let yrFmt = this._histFmtCache.get(yrKey);
            if (!yrFmt) { yrFmt = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: targetTz }); this._histFmtCache.set(yrKey, yrFmt); }
            const nowYear = this._histNowYear && (Date.now() - (this._histNowYearAt || 0) < 60000) ? this._histNowYear : (this._histNowYearAt = Date.now(), this._histNowYear = new Map());
            let curYr = nowYear.get(targetTz);
            if (!curYr) { curYr = yrFmt.format(new Date()); nowYear.set(targetTz, curYr); }
            const showYear = yrFmt.format(new Date(effMs)) !== curYr;
            const fKey = `${targetTz}|${showYear ? 1 : 0}`;
            let fmt = this._histFmtCache.get(fKey);
            if (!fmt) {
                fmt = new Intl.DateTimeFormat('en-US', {
                    ...(showYear ? { year: 'numeric' } : {}),
                    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: targetTz
                });
                this._histFmtCache.set(fKey, fmt);
            }
            return fmt.format(new Date(effMs));
        }

        renderUpdatedHeaderBtnHtml(snap, theme, label = 'Updated') {
            const tzLabel = this.getHistoryTzLabel(snap);
            return `<button type="button" class="tv-bp-btn tv-bp-hist-tz" title="Click to switch timezone inline: IST → Server → UTC" style="height:20px;min-block-size:20px;padding:0 6px;background:${theme.bg};color:${theme.accent};border-color:${theme.border};font-size:10.5px;"><span>${escHtml(label)} (${escHtml(tzLabel)})</span>${BP_SVG.sync}</button>`;
        }

        formatUpdatedCellHtml(item, snap, theme) {
            const ms = getItemLastUpdatedMs(item);
            if (!(ms > 0)) return `<span style="color:${theme.muted};">—</span>`;
            const formatted = this.formatHistoryTime(ms, snap, item);
            const tzShort = this.historyTzMode === 'utc' ? 'UTC' : (this.historyTzMode === 'server' ? 'SRV' : 'IST');
            return `<span class="tv-bp-upd-wrap" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-variant-numeric:tabular-nums;"><span style="color:${theme.muted};font-size:11px;">${escHtml(formatted)}</span><button type="button" class="tv-bp-btn tv-bp-hist-tz" title="Switch Timezone (IST / Server / UTC)" style="height:17px;padding:0 4px;font-size:9px;font-weight:700;background:${theme.pillBg};color:${theme.accent};border-color:${theme.border};border-radius:3px;">${tzShort}</button></span>`;
        }

        renderOrPatch(brokerKey, forceRebuild = false) {
            const slot = this.slots.get(brokerKey);
            if (!slot) return;
            const snap = this.getBrokerSnapshot(brokerKey);
            const targetId = snap.targetAccount ? String(snap.targetAccount.id || '') : '';
            if (brokerKey === 'mt5' && targetId && window.MT5API && window.MT5API.isConnected && !this.historyCache.has(targetId) && !this._autoHistRequested.has(targetId)) {
                this._autoHistRequested.add(targetId);
                setTimeout(() => this.loadMt5History(targetId), 50);
            }
            let activeSub = this.subTabs[brokerKey] || 'positions';
            const propEval = this.getPropEvaluation(brokerKey, snap);
            if (activeSub === 'prop_rules' && !propEval) {
                activeSub = 'positions';
                this.subTabs[brokerKey] = 'positions';
            }
            const nextSig = this.computeStructureSignature(brokerKey, snap, activeSub);

            if (!forceRebuild && this.structSigByBroker.get(brokerKey) === nextSig && slot.firstElementChild) {
                this.patchLiveNumbers(brokerKey, slot, snap, activeSub);
                return;
            }

            const activeEl = document.activeElement;
            const isSelectBusy = Date.now() < (this._selectInteractingUntil || 0);
            if (!forceRebuild && (isSelectBusy || (activeEl && slot.contains(activeEl) && (activeEl.tagName === 'SELECT' || activeEl.classList.contains('tv-bp-ed-input'))))) {
                this.patchLiveNumbers(brokerKey, slot, snap, activeSub);
                return;
            }

            this.structSigByBroker.set(brokerKey, nextSig);
            const theme = this.getTheme();
            const bodyEl = slot.querySelector('.tv-bp-body');
            const prevScrollTop = bodyEl ? bodyEl.scrollTop : 0;
            const prevMatrixScrollEl = slot.querySelector('.tv-bp-fy-sync-scroll');
            const prevMatrixTop = prevMatrixScrollEl ? prevMatrixScrollEl.scrollTop : Number(slot._tvMatrixScrollTop || 0);
            const prevMatrixLeft = prevMatrixScrollEl ? prevMatrixScrollEl.scrollLeft : Number(slot._tvMatrixScrollLeft || 0);
            const prevSubTabsEl = slot.querySelector('.tv-bp-subtabs');
            const prevSubTabsScrollLeft = prevSubTabsEl ? prevSubTabsEl.scrollLeft : Number(slot._tvSubTabsScrollLeft || 0);

            const filteredPos = snap.positions.filter((p) => this.matchesSymbolFilter(p.symbol));
            const filteredOrd = snap.orders.filter((o) => this.matchesSymbolFilter(o.symbol));

            const isMobNow = (window.innerWidth || 1200) <= 720;
            const isMobOrdersNow = isMobNow
                && (activeSub === 'orders' || (brokerKey === 'fyers' && activeSub === 'history' && this.fyersHistoryMode === 'orders'));
            const forceUncollapsed = Boolean(this.inlineDraft || this.reverseDockDraft || this.confirmActionKey);
            const isMobHistoryNow = isMobNow && activeSub === 'history';
            if (forceUncollapsed) {
                slot._tvHdrCollapsed = false;
                slot._tvMobCompactIcons = false;
            }
            const isDockFsNow = Boolean(window.TVBottomDock && window.TVBottomDock.isFullscreen);
            if (!isMobNow || (isDockFsNow && !isMobHistoryNow)) slot._tvMobCompactIcons = false;
            if (!forceUncollapsed && isMobHistoryNow) slot._tvMobCompactIcons = true;
            const keepCollapsed = !forceUncollapsed && Boolean(slot._tvHdrCollapsed && prevScrollTop >= (isMobOrdersNow ? 1 : 16));
            const keepCompactIcons = !forceUncollapsed && !this.mobileSubtabsOpen && isMobNow && (
                isMobHistoryNow || (!isDockFsNow && Boolean(slot._tvMobCompactIcons && prevScrollTop >= 1))
            );
            slot._tvHdrCollapsed = keepCollapsed;
            slot._tvMobCompactIcons = keepCompactIcons;
            const curWrap = slot.firstElementChild && slot.firstElementChild.classList && slot.firstElementChild.classList.contains('tv-bp-wrap') ? slot.firstElementChild : null;
            const curChromeInner = curWrap ? curWrap.querySelector('.tv-bp-chrome-inner') : null;
            const curToolbar = curWrap ? curWrap.querySelector('.tv-bp-toolbar') : null;
            const teRef = window.TradingEngine;
            const execAvailSig = (teRef && typeof teRef.canSwitchExecutionMode === 'function')
                ? ['mt5', 'hybrid', 'fyers'].map(m => teRef.canSwitchExecutionMode(m, brokerKey, snap.targetAccount?.id)?.code || 'ok').join(',')
                : '';
            const cbToolbarSig = teRef?.getActiveBrokerKey ? teRef.getActiveBrokerKey() : (window.PaperTrading?.isTabPaperMode?.() ? 'paper' : '');
            const eligSig = (brokerKey === 'paper' && window.PaperTrading?.isAccountEligibleForChart && snap.targetAccount?.id) ? (window.PaperTrading.isAccountEligibleForChart(snap.targetAccount.id)?.ok ? 'E1' : 'E0') : '';
            const toolbarOnlySig = `${brokerKey}:${cbToolbarSig}:${eligSig}:${snap.activeAccountId}:${snap.targetAccount ? (snap.targetAccount.id || snap.targetAccount.fy_id || '') : ''}:${snap.accounts.length}:${Boolean(snap.isArchivedReadOnly)}:${Boolean(snap.isInspectingOther)}:${snap.connected ? 1 : 0}:${snap.executionMode || ''}:${window.TradingEngine?.getBrokerExecutionMode?.(brokerKey) || ''}:${execAvailSig}:${snap.paperScope || ''}:${snap.chartPendingConflict?.hasConflict ? 1 : 0}:${this.confirmActionKey || ''}:${Array.from(this.exitingAccountKeys || []).sort().join(',')}:${this.mobileDetailsOpen ? 1 : 0}:${theme.isDark ? 1 : 0}:${snap.positions.length}:${snap.orders.length}:${snap.targetAccount?.trade_allowed ? 1 : 0}:${snap.orderWsConnected ? 1 : 0}:${snap.orderWsConnecting ? 1 : 0}:${snap.orderWsStandby ? 1 : 0}:${snap.hasApiToken ? 1 : 0}:${this.fyersSyncMatrixOpen ? 1 : 0}:${(snap.historyMeta && snap.historyMeta.syncProgress) || ''}`;
            const canPreserveChrome = Boolean(curWrap && curChromeInner && curToolbar && slot._tvToolbarSig === toolbarOnlySig && slot._tvChromeTheme === (theme.isDark ? '1' : '0'));
            const nextSubHtml = this.renderSubBarHtml(brokerKey, snap, activeSub, theme);
            const nextBodyHtml = this.renderBodyHtml(brokerKey, snap, activeSub, filteredPos, filteredOrd, theme);

            if (canPreserveChrome) {
                curWrap.className = `tv-bp-wrap${theme.isDark ? ' tv-bp-dark' : ''}${keepCollapsed ? ' tv-bp-hdr-collapsed' : ''}${keepCompactIcons ? ' tv-bp-mob-compact-icons' : ''}`;
                const curSub = curWrap.querySelector('.tv-bp-subbar');
                if (curSub) {
                    curSub.outerHTML = nextSubHtml;
                }
                const curBody = curWrap.querySelector('.tv-bp-body');
                if (curBody) curBody.innerHTML = nextBodyHtml;
            } else {
                const nextChromeHtml = `${this.renderHeaderHtml(brokerKey, snap, theme)}${brokerKey === 'fyers' ? this.renderFyersSyncBannerHtml(snap, theme) : ''}`;
                slot._tvToolbarSig = toolbarOnlySig;
                slot._tvChromeTheme = theme.isDark ? '1' : '0';
                slot.innerHTML = `
                    <div class="tv-bp-wrap${theme.isDark ? ' tv-bp-dark' : ''}${keepCollapsed ? ' tv-bp-hdr-collapsed' : ''}${keepCompactIcons ? ' tv-bp-mob-compact-icons' : ''}" style="--bp-bg:${theme.bg};--bp-sub:${theme.subBg || theme.bg};--bp-fg:${theme.text};--bp-muted:${theme.muted};--bp-br:${theme.border};--bp-br-strong:${theme.isDark ? '#434651' : '#b2b5be'};--bp-hover:${theme.isDark ? '#2a2e39' : '#f0f3fa'};--bp-pill:${theme.pillBg};--bp-accent:${theme.accent};background:${theme.bg};color:${theme.text};">
                        <div class="tv-bp-chrome-collapse">
                            <div class="tv-bp-chrome-inner">
                                ${nextChromeHtml}
                            </div>
                        </div>
                        ${nextSubHtml}
                        <div class="tv-bp-body" style="background:${theme.bg};contain:layout style;">
                            ${nextBodyHtml}
                        </div>
                        <button type="button" class="tv-bp-btn tv-bp-hdr-reveal-btn" title="Expand account summary &amp; broker tabs" style="background:${theme.subBg};color:${theme.accent};border:1px solid ${theme.border};">${BP_SVG.chevDown}<span>Header</span></button>
                    </div>
                `;
            }

            const newSubTabsEl = slot.querySelector('.tv-bp-subtabs');
            if (newSubTabsEl) {
                if (prevSubTabsScrollLeft > 0) newSubTabsEl.scrollLeft = prevSubTabsScrollLeft;
                newSubTabsEl.addEventListener('scroll', () => {
                    slot._tvSubTabsScrollLeft = newSubTabsEl.scrollLeft;
                }, { passive: true });
            }

            const liveMap = new Map();
            slot.querySelectorAll('[data-live]').forEach((el) => {
                const k = el.getAttribute('data-live');
                if (!k) return;
                let arr = liveMap.get(k);
                if (!arr) { arr = []; liveMap.set(k, arr); }
                arr.push(el);
            });
            slot._liveElMap = liveMap;
            if (canPreserveChrome) this.patchLiveNumbers(brokerKey, slot, snap, activeSub);

            const wrapEl = slot.querySelector('.tv-bp-wrap');
            const newMatrixScroll = slot.querySelector('.tv-bp-fy-sync-scroll');
            if (newMatrixScroll) {
                if (prevMatrixTop > 0) newMatrixScroll.scrollTop = prevMatrixTop;
                if (prevMatrixLeft > 0) newMatrixScroll.scrollLeft = prevMatrixLeft;
                newMatrixScroll.addEventListener('scroll', () => {
                    slot._tvMatrixScrollTop = newMatrixScroll.scrollTop;
                    slot._tvMatrixScrollLeft = newMatrixScroll.scrollLeft;
                }, { passive: true });
            }
            const newBody = slot.querySelector('.tv-bp-body');
            if (newBody) {
                if (this._pendingRestoreScrollTop !== null) {
                    const targetTop = Math.max(0, Number(this._pendingRestoreScrollTop || 0));
                    this._pendingRestoreScrollTop = null;
                    slot._tvScrollCollapseLockUntil = Date.now() + 380;
                    newBody.scrollTop = targetTop;
                    slot._tvLastScrollTop = targetTop;
                    requestAnimationFrame(() => {
                        newBody.scrollTop = targetTop;
                        slot._tvLastScrollTop = newBody.scrollTop || 0;
                        const flashRow = newBody.querySelector('.tv-bp-hist-return-flash');
                        if (flashRow) {
                            const br = newBody.getBoundingClientRect();
                            const rr = flashRow.getBoundingClientRect();
                            if (rr.top < br.top || rr.bottom > br.bottom) {
                                flashRow.scrollIntoView({ block: 'nearest' });
                            }
                        }
                    });
                } else if (this._pendingScrollToDetail && activeSub === 'pnl') {
                    this._pendingScrollToDetail = false;
                    requestAnimationFrame(() => {
                        const detEl = newBody.querySelector('.tv-bp-pnl-detail');
                        if (detEl) detEl.scrollIntoView({ block: 'start' });
                    });
                } else if (prevScrollTop > 0) {
                    slot._tvScrollCollapseLockUntil = Date.now() + 380;
                    newBody.scrollTop = prevScrollTop;
                    slot._tvLastScrollTop = newBody.scrollTop || 0;
                    requestAnimationFrame(() => {
                        if (newBody && Math.abs((newBody.scrollTop || 0) - prevScrollTop) > 4) {
                            newBody.scrollTop = prevScrollTop;
                            slot._tvLastScrollTop = newBody.scrollTop || 0;
                        }
                    });
                }
            }
            if (keepCollapsed && newBody && (newBody.scrollHeight - newBody.clientHeight) <= 36) {
                slot._tvHdrCollapsed = false;
                if (wrapEl) wrapEl.classList.remove('tv-bp-hdr-collapsed');
            }
            if (newBody && !newBody._tvScrollPatchBound) {
                newBody._tvScrollPatchBound = true;
                slot._tvLastScrollTop = newBody.scrollTop || 0;
                slot._tvLastCompactTop = newBody.scrollTop || 0;
                slot._tvScrollCollapseLockUntil = 0;
                slot._tvCompactCollapseLockUntil = 0;
                const setHeaderCollapsed = (collapsed) => {
                    const next = Boolean(collapsed) && !this.inlineDraft && !this.reverseDockDraft && !this.confirmActionKey;
                    if (Boolean(slot._tvHdrCollapsed) === next) return;
                    slot._tvHdrCollapsed = next;
                    slot._tvScrollCollapseLockUntil = Date.now() + 280;
                    if (next) slot._tvCompactCollapseLockUntil = Date.now() + 340;
                    if (wrapEl) wrapEl.classList.toggle('tv-bp-hdr-collapsed', next);
                    slot._tvLastScrollTop = newBody.scrollTop || 0;
                };
                const isMobHistoryAlwaysCompact = () => (window.innerWidth || 1200) <= 720
                    && (this.subTabs[brokerKey] || 'positions') === 'history';
                const isMobCompactAllowed = () => (window.innerWidth || 1200) <= 720
                    && (!(window.TVBottomDock && window.TVBottomDock.isFullscreen) || isMobHistoryAlwaysCompact());
                const setMobCompactIcons = (compact) => {
                    const effectiveCompact = isMobHistoryAlwaysCompact() ? true : Boolean(compact);
                    const next = effectiveCompact && isMobCompactAllowed() && !this.mobileSubtabsOpen && !this.inlineDraft && !this.reverseDockDraft && !this.confirmActionKey;
                    if (Boolean(slot._tvMobCompactIcons) === next) return;
                    slot._tvMobCompactIcons = next;
                    if (next && !isMobHistoryAlwaysCompact()) slot._tvCompactCollapseLockUntil = Date.now() + 340;
                    if (wrapEl) wrapEl.classList.toggle('tv-bp-mob-compact-icons', next);
                    slot._tvLastCompactTop = newBody.scrollTop || 0;
                };
                if (isMobHistoryAlwaysCompact()) setMobCompactIcons(true);
                const isMobOrdersActive = () => {
                    if ((window.innerWidth || 1200) > 720) return false;
                    const curSub = this.subTabs[brokerKey] || 'positions';
                    return curSub === 'orders' || (brokerKey === 'fyers' && curSub === 'history' && this.fyersHistoryMode === 'orders');
                };
                const updatePnlStickyKpis = () => {
                    if (this.subTabs[brokerKey] !== 'pnl') return;
                    const pnlWrap = wrapEl ? wrapEl.querySelector('.tv-pnl-wrap') : null;
                    if (!pnlWrap) return;
                    const kpiEl = pnlWrap.querySelector('.tv-pnl-sec-kpis');
                    const curScroll = newBody.scrollTop || 0;
                    if (curScroll <= 6) {
                        pnlWrap.classList.remove('tv-pnl-past-kpis');
                        return;
                    }
                    const kpiVis = Boolean(kpiEl && kpiEl.offsetHeight > 0);
                    if (!kpiVis) {
                        pnlWrap.classList.toggle('tv-pnl-past-kpis', curScroll >= 24);
                        return;
                    }
                    const bodyR = newBody.getBoundingClientRect();
                    const kpiR = kpiEl.getBoundingClientRect();
                    const wasPast = pnlWrap.classList.contains('tv-pnl-past-kpis');
                    const nextPast = wasPast
                        ? (kpiR.bottom <= bodyR.top + 56 || kpiR.top <= bodyR.top - 8)
                        : (kpiR.bottom <= bodyR.top + 16 || kpiR.top <= bodyR.top - 24);
                    pnlWrap.classList.toggle('tv-pnl-past-kpis', nextPast);
                };
                updatePnlStickyKpis();
                newBody.addEventListener('scroll', () => {
                    updatePnlStickyKpis();
                    requestAnimationFrame(updatePnlStickyKpis);
                    const now = Date.now();
                    const curTop = newBody.scrollTop || 0;
                    const mobOrd = isMobOrdersActive();
                    const prevCompactTop = slot._tvLastCompactTop || 0;
                    const deltaCompactY = curTop - prevCompactTop;
                    slot._tvLastCompactTop = curTop;
                    if (isMobCompactAllowed()) {
                        if (now < (slot._tvCompactCollapseLockUntil || 0)) {
                            // Ignore passive scrollTop clamping caused by header/subbar shrink right after collapsing
                        } else if (isMobHistoryAlwaysCompact()) {
                            setMobCompactIcons(true);
                        } else {
                            const compactOverflow = (newBody.scrollHeight - newBody.clientHeight) > (mobOrd ? 1 : 12);
                            if (!slot._tvMobCompactIcons && compactOverflow && (mobOrd ? (curTop >= 1 || deltaCompactY >= 1) : (deltaCompactY >= 3 && curTop >= 4))) {
                                setMobCompactIcons(true);
                            } else if (slot._tvMobCompactIcons && (deltaCompactY <= -6 || curTop <= 2)) {
                                setMobCompactIcons(false);
                            }
                        }
                    } else if (slot._tvMobCompactIcons) {
                        setMobCompactIcons(false);
                    }
                    if (now < (slot._tvScrollCollapseLockUntil || 0)) {
                        slot._tvLastScrollTop = curTop;
                    } else {
                        const prevTop = slot._tvLastScrollTop || 0;
                        const deltaY = curTop - prevTop;
                        const minRoom = mobOrd ? 1 : ((window.innerWidth || 1200) <= 720 ? 120 : 48);
                        const canOverflow = (newBody.scrollHeight - newBody.clientHeight) > minRoom;
                        if (!slot._tvHdrCollapsed && canOverflow && (mobOrd ? (curTop >= 1 || deltaY >= 1) : (deltaY > 18 && curTop > 44))) {
                            setHeaderCollapsed(true);
                        } else if (slot._tvHdrCollapsed && (mobOrd ? ((curTop <= 6 && deltaY < 0) || deltaY < -20) : (curTop <= 4 || deltaY < -24))) {
                            setHeaderCollapsed(false);
                        } else {
                            slot._tvLastScrollTop = curTop;
                        }
                    }
                    if (slot._liveElMap && slot._liveElMap.size > 60 && !this._scrollPatchRaf) {
                        this._scrollPatchRaf = requestAnimationFrame(() => {
                            this._scrollPatchRaf = null;
                            const sNow = this.getBrokerSnapshot(brokerKey);
                            if (sNow) this.patchLiveNumbers(brokerKey, slot, sNow, this.subTabs[brokerKey] || 'positions');
                        });
                    }
                }, { passive: true });
                newBody.addEventListener('wheel', (e) => {
                    if (isMobCompactAllowed() && !isMobHistoryAlwaysCompact()) {
                        const mobOrdW = isMobOrdersActive();
                        if (!slot._tvMobCompactIcons && e.deltaY >= (mobOrdW ? 1 : 6) && (newBody.scrollHeight - newBody.clientHeight) > (mobOrdW ? 1 : 12)) {
                            setMobCompactIcons(true);
                        } else if (slot._tvMobCompactIcons && (e.deltaY <= -8 || (newBody.scrollTop || 0) <= 2)) {
                            setMobCompactIcons(false);
                        }
                    }
                    if (slot._tvHdrCollapsed && e.deltaY < -14 && (newBody.scrollTop || 0) <= 24) {
                        setHeaderCollapsed(false);
                    }
                }, { passive: true });
                let touchY0 = 0;
                newBody.addEventListener('touchstart', (e) => {
                    touchY0 = (e.touches && e.touches[0]) ? e.touches[0].clientY : 0;
                }, { passive: true });
                newBody.addEventListener('touchmove', (e) => {
                    if (!e.touches || !e.touches[0]) return;
                    const dyFinger = e.touches[0].clientY - touchY0;
                    const mobOrdT = isMobOrdersActive();
                    if (isMobCompactAllowed() && !isMobHistoryAlwaysCompact() && (newBody.scrollHeight - newBody.clientHeight) > (mobOrdT ? 1 : 12)) {
                        if (!slot._tvMobCompactIcons && (mobOrdT ? dyFinger <= -1 : dyFinger <= -10)) {
                            setMobCompactIcons(true);
                        } else if (slot._tvMobCompactIcons && dyFinger >= 12) {
                            setMobCompactIcons(false);
                        }
                    }
                    if (!slot._tvHdrCollapsed && mobOrdT && dyFinger <= -1 && (newBody.scrollHeight - newBody.clientHeight) > 1) {
                        setHeaderCollapsed(true);
                        return;
                    }
                    if (!slot._tvHdrCollapsed || (newBody.scrollTop || 0) > 12) return;
                    if (dyFinger > 22) setHeaderCollapsed(false);
                }, { passive: true });
            }
            const revealBtn = slot.querySelector('.tv-bp-hdr-reveal-btn');
            if (revealBtn) {
                revealBtn.onclick = (e) => {
                    e.stopPropagation();
                    slot._tvHdrCollapsed = false;
                    slot._tvMobCompactIcons = false;
                    slot._tvScrollCollapseLockUntil = Date.now() + 280;
                    if (wrapEl) wrapEl.classList.remove('tv-bp-hdr-collapsed', 'tv-bp-mob-compact-icons');
                };
            }

            this.bindSlotEvents(brokerKey, slot, snap);
            this._suppressExitBarEntry = false;
            if (this.symbolPickerOpen && this._symSuggestBroker === brokerKey) {
                const newWrap = slot.querySelector('.tv-bp-sym-filter-wrap');
                if (newWrap) this.renderSymbolSuggestDropdown(brokerKey, newWrap, snap);
                else this.closeSymbolSuggestDropdown();
            }
        }

        patchLiveNumbers(brokerKey, slot, snap, activeSub) {
            const theme = this.getTheme();
            const liveMap = slot._liveElMap;
            const getLiveEls = (key) => {
                if (liveMap) return liveMap.get(key) || null;
                return slot.querySelectorAll(`[data-live="${key}"]`);
            };
            const setText = (keyOrSelector, text, color = null) => {
                const key = keyOrSelector.startsWith('[data-live="') ? keyOrSelector.slice(12, -2) : keyOrSelector;
                const els = getLiveEls(key);
                if (!els || !els.length) return;
                for (let j = 0; j < els.length; j++) {
                    const el = els[j];
                    if (el.textContent !== text) el.textContent = text;
                    if (color && el.style.color !== color) el.style.color = color;
                }
            };

            const pnlColor = snap.unrealizedPnl > 0.004 ? '#089981' : (snap.unrealizedPnl < -0.004 ? '#f23645' : theme.text);
            setText('balance', `${snap.currencySym}${fmtNum(snap.balance)}`);
            setText('equity', `${snap.currencySym}${fmtNum(snap.equity)}`);
            setText('upnl', fmtSignedMoney(snap.unrealizedPnl, snap.currencySym), pnlColor);
            setText('margin', `${snap.currencySym}${fmtNum(snap.margin)}`);
            setText('freemargin', `${snap.currencySym}${fmtNum(snap.freeMargin)}`);
            setText('marginpct', snap.margin > 0 ? `${fmtNum(snap.marginPct, 1)}%` : '∞');
            const isFyersLive = brokerKey === 'fyers' || (brokerKey === 'paper' && (snap.paperUiStyle === 'fyers' || snap.executionMode === 'fyers'));
            if (isFyersLive) {
                const rPnl = Number(snap.realizedPnl || 0);
                setText('fyers-rpnl', fmtSignedMoney(rPnl, snap.currencySym), rPnl > 0.004 ? '#089981' : (rPnl < -0.004 ? '#f23645' : theme.text));
                const hPnl = Number((snap.holdingsOverall && snap.holdingsOverall.total_pl) || 0);
                setText('fyers-hpnl', fmtSignedMoney(hPnl, snap.currencySym), hPnl > 0.004 ? '#089981' : (hPnl < -0.004 ? '#f23645' : theme.text));
                if (activeSub === 'holdings' && Array.isArray(snap.holdings)) {
                    for (const h of snap.holdings) {
                        setText(`fyers-hold-ltp-${h.id}`, h.ltp ? fmtNum(h.ltp, 2) : '—');
                        setText(`fyers-hold-val-${h.id}`, `${snap.currencySym}${fmtNum(h.marketVal)}`);
                        setText(`fyers-hold-pnl-${h.id}`, fmtSignedMoney(h.pl, snap.currencySym), Number(h.pl) >= 0 ? '#089981' : '#f23645');
                    }
                }
            }

            const selEl = slot.querySelector('.tv-bp-select');
            const isSelectBusy = Date.now() < (this._selectInteractingUntil || 0);
            if (selEl && snap.targetAccount && document.activeElement !== selEl && !isSelectBusy) {
                const tAcc = snap.targetAccount;
                const tAid = String(tAcc.id || tAcc.fyId || tAcc.fy_id || '');
                const opt = Array.from(selEl.options || []).find((o) => String(o.value) === tAid);
                if (opt) {
                    const label = brokerKey === 'fyers'
                        ? `${tAcc.displayName || tAcc.name || tAcc.fyId || tAcc.fy_id || 'Fyers'}${tAcc.fyId || tAcc.fy_id ? ` (${tAcc.fyId || tAcc.fy_id})` : ''}`
                        : (tAcc.nickname || tAcc.broker || tAcc.fy_id || `MT5 #${tAcc.login || tAid}`);
                    const isChartActive = tAid === String(snap.activeAccountId);
                    const posCnt = snap.positions.length;
                    const ordCnt = snap.orders.length;
                    const eqSuffix = (brokerKey === 'fyers' && !snap.funds) ? '' : ` · ${snap.currencySym}${fmtNum(snap.equity)}`;
                    const tagStr = [isChartActive ? 'Active' : '', posCnt ? `${posCnt} pos` : '', ordCnt ? `${ordCnt} ord` : ''].filter(Boolean).join(', ');
                    const nextOptTxt = `${label}${eqSuffix}${tagStr ? ` (${tagStr})` : ''}`;
                    if (opt.textContent !== nextOptTxt) opt.textContent = nextOptTxt;
                }
            }

            if (activeSub === 'positions') {
                const targetId = snap.targetAccount ? String(snap.targetAccount.id || '') : '';
                const nowMs = Date.now();
                if (!this._flashExpiryMap) this._flashExpiryMap = new Map();
                let loIdx = 0;
                let hiIdx = snap.positions.length - 1;
                if (snap.positions.length > 40) {
                    const bodyBox = slot.querySelector('.tv-bp-body');
                    if (bodyBox) {
                        const sTop = bodyBox.scrollTop || 0;
                        const cH = bodyBox.clientHeight || 260;
                        loIdx = Math.max(0, Math.floor(sTop / 30) - 6);
                        hiIdx = Math.min(snap.positions.length - 1, Math.ceil((sTop + cH) / 30) + 6);
                    }
                }
                for (let i = loIdx; i <= hiIdx; i++) {
                    const p = snap.positions[i];
                    const pxKeyLive = `pos-px-${p.ticket}`;
                    const pnlKeyLive = `pos-pnl-${p.ticket}`;
                    if (liveMap && !liveMap.has(pxKeyLive) && !liveMap.has(pnlKeyLive)) continue;
                    const est = brokerKey === 'mt5'
                        ? this.estimateMt5PosLivePnl(p, targetId)
                        : { pnl: Number(p.profit || 0), livePx: Number(p.current_price || p.open_price || 0) };
                    const pxKey = `${brokerKey}:${p.ticket}`;
                    const nextPx = Number(est.livePx || 0);
                    const prevPx = this._prevLivePxByKey.get(pxKey);
                    let pxCol = theme.text;
                    if (nextPx > 0) {
                        if (prevPx !== undefined && Math.abs(nextPx - prevPx) > 1e-9) {
                            pxCol = nextPx > prevPx ? '#089981' : '#f23645';
                            this._livePxFlashColors.set(pxKey, pxCol);
                            this._flashExpiryMap.set(pxKey, { brokerKey, liveKey: pxKeyLive, exp: nowMs + 650 });
                        } else if (this._livePxFlashColors.has(pxKey)) {
                            const fRec = this._flashExpiryMap.get(pxKey);
                            if (fRec && nowMs < fRec.exp) {
                                pxCol = this._livePxFlashColors.get(pxKey);
                            } else {
                                this._livePxFlashColors.delete(pxKey);
                                this._flashExpiryMap.delete(pxKey);
                            }
                        }
                        this._prevLivePxByKey.set(pxKey, nextPx);
                    }
                    setText(pxKeyLive, nextPx ? fmtNum(nextPx, isFyersLive ? 2 : 3) : '—', pxCol);
                    setText(pnlKeyLive, fmtSignedMoney(est.pnl, snap.currencySym), est.pnl >= 0 ? '#089981' : '#f23645');
                    if (isFyersLive) {
                        const unReal = Number(p.unrealized_profit != null ? p.unrealized_profit : est.pnl);
                        setText(`fyers-pos-unr-${p.ticket}`, fmtSignedMoney(unReal, snap.currencySym), unReal >= 0 ? '#089981' : '#f23645');
                    }
                }
                if (this._flashExpiryMap.size > 0 && !this._flashSweepTimer) {
                    this._flashSweepTimer = setTimeout(() => {
                        this._flashSweepTimer = null;
                        const tNow = Date.now();
                        const restCol = this.getTheme().text;
                        for (const [k, rec] of this._flashExpiryMap.entries()) {
                            if (tNow >= rec.exp) {
                                this._flashExpiryMap.delete(k);
                                this._livePxFlashColors.delete(k);
                                const curSlot = this.slots.get(rec.brokerKey);
                                const els = curSlot && curSlot._liveElMap ? curSlot._liveElMap.get(rec.liveKey) : null;
                                if (els) {
                                    for (let j = 0; j < els.length; j++) els[j].style.color = restCol;
                                }
                            }
                        }
                    }, 680);
                }
            } else if (activeSub === 'all_accounts' && brokerKey === 'mt5') {
                for (let i = 0; i < snap.accounts.length; i++) {
                    const a = snap.accounts[i];
                    const m = this.getMt5AccountMetrics(a);
                    setText(`acc-eq-${a.id}`, `${m.currencySym}${fmtNum(m.equity)}`);
                    setText(`acc-pnl-${a.id}`, fmtSignedMoney(m.unrealizedPnl, m.currencySym), m.unrealizedPnl >= 0 ? '#089981' : '#f23645');
                }
            }
            const propNow = Date.now();
            if (!this._lastPropLiveAt || propNow - this._lastPropLiveAt >= 200 || activeSub === 'prop_rules') {
                this._lastPropLiveAt = propNow;
                const propEval = this.getPropEvaluation(brokerKey, snap);
                if (propEval) {
                    const sc = { safe: '#089981', pass: '#089981', caution: '#d97706', critical: '#f23645', breached: '#f23645', info: '#2962ff' };
                    const dailyR = propEval.rules.find((r) => r.id === 'daily_loss');
                    const maxR = propEval.rules.find((r) => r.id === 'max_loss');
                    setText('prop-daily-rem', propEval.dailyLimitUsd > 0 ? `${propEval.currencySym}${fmtNum(Math.max(0, propEval.dailyHeadroom))}` : 'None', dailyR ? (sc[dailyR.status] || theme.text) : theme.text);
                    setText('prop-max-rem', propEval.maxLimitUsd > 0 ? `${propEval.currencySym}${fmtNum(Math.max(0, propEval.maxHeadroom))}` : 'None', maxR ? (sc[maxR.status] || theme.text) : theme.text);
                    setText('prop-safe-risk', `${propEval.currencySym}${fmtNum(propEval.safeRiskUsd)}`);
                    setText('prop-sel-headline', propEval.selectedRule.headline, sc[propEval.selectedRule.status] || theme.text);
                    setText('prop-sel-guide', propEval.selectedRule.guide);
                    if (activeSub === 'prop_rules') {
                        setText('prop-top-day-bal', `${propEval.currencySym}${fmtNum(propEval.dayStartBalance)}`);
                        setText('prop-top-eq-ref', `${propEval.currencySym}${fmtNum(propEval.dailyRef)}`);
                        setText('prop-top-closed-pnl', fmtSignedMoney(propEval.todaysClosedPnl, propEval.currencySym), propEval.todaysClosedPnl >= 0 ? '#089981' : '#f23645');
                        for (let i = 0; i < propEval.rules.length; i++) {
                            const r = propEval.rules[i];
                            const rCol = sc[r.status] || theme.text;
                            setText(`prop-card-head-${r.id}`, r.headline, rCol);
                            setText(`prop-card-sub-${r.id}`, r.subline);
                            setText(`prop-card-guide-${r.id}`, r.guide);
                            const barEls = getLiveEls(`prop-card-bar-${r.id}`);
                            const barEl = barEls && barEls[0];
                            if (barEl) {
                                const pct = Math.max(0, Math.min(100, Number(r.usedPct || 0)));
                                barEl.style.width = `${pct.toFixed(1)}%`;
                                barEl.style.background = rCol;
                            }
                        }
                    }
                }
            }
        }

        renderHeaderHtml(brokerKey, snap, theme) {
            const tAcc = snap.targetAccount;
            const targetId = tAcc ? String(tAcc.id || tAcc.fy_id || '') : '';
            const accOptions = snap.accounts.map((a) => {
                const aid = String(a.id || a.fyId || a.fy_id || '');
                const isChartActive = aid === String(snap.activeAccountId);
                const label = brokerKey === 'fyers'
                    ? `${a.displayName || a.name || a.fyId || a.fy_id || 'Fyers'}${a.fyId || a.fy_id ? ` (${a.fyId || a.fy_id})` : ''}`
                    : (a.nickname || a.broker || a.fy_id || `MT5 #${a.login || aid}`);
                const posCnt = brokerKey === 'paper' && a.totalAllPos != null
                    ? a.totalAllPos
                    : (Array.isArray(a.positions) ? a.positions.length : (brokerKey === 'fyers' && isChartActive ? snap.positions.length : 0));
                const ordCnt = brokerKey === 'paper' && a.totalAllOrd != null
                    ? a.totalAllOrd
                    : (Array.isArray(a.orders) ? a.orders.length : (brokerKey === 'fyers' && isChartActive ? snap.orders.length : 0));
                const accEqVal = (brokerKey === 'mt5')
                    ? this.getMt5AccountMetrics(a).equity
                    : (brokerKey === 'fyers' ? (isChartActive && snap.funds ? snap.equity : NaN) : Number(a.equity != null ? a.equity : a.balance));
                const eqStr = Number.isFinite(accEqVal)
                    ? ` · ${snap.currencySym}${fmtNum(accEqVal)}`
                    : '';
                const paperElig = (brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.isAccountEligibleForChart === 'function')
                    ? window.PaperTrading.isAccountEligibleForChart(aid)
                    : { ok: true };
                const lockTag = !paperElig.ok ? '🔒 Chart/Mode Locked' : '';
                const tagStr = [isChartActive ? 'Active' : '', lockTag, posCnt ? `${posCnt} pos` : '', ordCnt ? `${ordCnt} ord` : ''].filter(Boolean).join(', ');
                return `<option value="${escHtml(aid)}" ${targetId === aid ? 'selected' : ''}>${escHtml(label)}${escHtml(eqStr)}${tagStr ? ` (${escHtml(tagStr)})` : ''}</option>`;
            }).join('');

            const isOnline = brokerKey === 'mt5'
                ? Boolean(tAcc && tAcc.connected !== false && snap.connected)
                : snap.connected;
            const dotCol = isOnline ? '#089981' : '#f23645';

            const exitKey = `exit_acc:${brokerKey}:${targetId}`;
            const isConfirmingExit = this.confirmActionKey === exitKey;
            const activeExitScopeSym = isConfirmingExit && this.exitSelectedTickers.get(exitKey)
                ? Array.from(this.exitSelectedTickers.get(exitKey)).sort().join(',')
                : 'ALL';
            const isExitingAcc = this.exitingAccountKeys.has(`${exitKey}:ALL`)
                || this.exitingAccountKeys.has(`${exitKey}:${activeExitScopeSym}`);
            const openCnt = snap.positions.length;
            const ordCnt = snap.orders.length;

            const allItems = [...snap.positions, ...snap.orders];
            const allTickers = Array.from(new Set(allItems.map(it => cleanSymName(it.symbol || it.ticker || '')).filter(Boolean)));
            let exitSelSet = this.exitSelectedTickers.get(exitKey);
            if (isConfirmingExit) {
                if (!exitSelSet) {
                    exitSelSet = new Set(allTickers);
                    this.exitSelectedTickers.set(exitKey, exitSelSet);
                } else {
                    for (const s of Array.from(exitSelSet)) { if (!allTickers.includes(s)) exitSelSet.delete(s); }
                }
            }
            const selItems = isConfirmingExit && exitSelSet
                ? allItems.filter(it => exitSelSet.has(cleanSymName(it.symbol || it.ticker || '')))
                : allItems;
            const selTotalCnt = selItems.length;
            const selPosCnt = isConfirmingExit && exitSelSet
                ? snap.positions.filter(p => exitSelSet.has(cleanSymName(p.symbol || p.ticker || ''))).length
                : openCnt;
            const selPnl = isConfirmingExit
                ? (exitSelSet
                    ? snap.positions
                        .filter(p => exitSelSet.has(cleanSymName(p.symbol || p.ticker || '')))
                        .reduce((acc, p) => acc + (brokerKey === 'mt5' ? (this.estimateMt5PosLivePnl(p, targetId).pnl || 0) : Number(p.profit || 0)), 0)
                    : Number(snap.unrealizedPnl || 0))
                : 0;

            const svgSync = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"/><path d="M13.5 2.5v3h-3"/></svg>';
            const svgBolt = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8l1-5.5z"/></svg>';
            const svgClose = '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>';

            let exitBtnHtml = '';
            const hasOpen = openCnt > 0 || ordCnt > 0;
            const baseExitLabel = openCnt > 0 ? `Exit All (${openCnt})` : (ordCnt > 0 ? `Cancel Orders (${ordCnt})` : 'Exit All');
            if (isExitingAcc) {
                exitBtnHtml = `
                    <button type="button" class="tv-bp-btn tv-bp-btn-danger is-armed tv-bp-exit-busy" disabled style="opacity:0.78;cursor:wait;">
                        <span>Exiting (${openCnt + ordCnt})…</span>
                    </button>
                `;
            } else {
                exitBtnHtml = `
                    <button type="button" aria-expanded="${isConfirmingExit ? 'true' : 'false'}" aria-controls="tv-bp-exit-ticker-bar" class="tv-bp-btn tv-bp-btn-danger${isConfirmingExit ? ' is-armed tv-bp-exit-arm-active' : ''} tv-bp-exit-arm" data-confirm-key="${escHtml(exitKey)}" ${hasOpen ? '' : 'disabled'}>
                        ${svgClose}<span>${baseExitLabel}</span>${hasOpen ? `<span style="font-size:9px;opacity:0.8;">${isConfirmingExit ? '▴' : '▾'}</span>` : ''}
                    </button>
                `;
            }
            const showExitBar = Boolean(isConfirmingExit && !isExitingAcc && hasOpen);
            const exitDrawerInnerHtml = showExitBar ? this.renderExitDrawerInnerHtml(brokerKey, snap, theme) : '';
            const exitTickerBarHtml = showExitBar
                ? `<div id="tv-bp-exit-ticker-bar" data-open="true" class="${this._suppressExitBarEntry ? 'tv-bp-exit-no-anim' : ''}" style="background:${theme.isDark ? 'rgba(242,54,69,0.07)' : 'rgba(242,54,69,0.045)'};border-top-color:${theme.border};"><div class="tv-bp-exit-bar-inner">${exitDrawerInnerHtml}</div></div>`
                : `<div id="tv-bp-exit-ticker-bar" hidden style="background:${theme.isDark ? 'rgba(242,54,69,0.07)' : 'rgba(242,54,69,0.045)'};"><div class="tv-bp-exit-bar-inner"></div></div>`;

            const EXEC_MODE_ITEMS = [
                { mode: 'mt5', label: 'Hedge', tip: 'MT5 Hedging Mode: Independent tickets, both BUY & SELL allowed' },
                { mode: 'hybrid', label: 'Hybrid', tip: 'Hybrid 1-Way Mode: Independent cards, same-direction only, mergeable TP/SL' },
                { mode: 'fyers', label: 'Net', tip: 'Netting Mode: 1 net position per symbol, 0→0 campaign & splits' }
            ];
            const renderExecModeSegHtml = (bKey, activeMode, accIdForCheck = null) => {
                const segCls = bKey === 'paper' ? 'tv-bp-paper-execpill' : 'tv-bp-broker-execpill';
                const btns = EXEC_MODE_ITEMS.map((item) => {
                    const isOn = activeMode === item.mode;
                    let chk = { ok: true, error: '' };
                    if (!isOn) {
                        if (window.TradingEngine && typeof window.TradingEngine.canSwitchExecutionMode === 'function') {
                            chk = window.TradingEngine.canSwitchExecutionMode(item.mode, bKey, accIdForCheck);
                        } else if (bKey === 'fyers' && item.mode !== 'fyers') {
                            chk = { ok: false, error: 'Live FYERS enforces Netting on the exchange server.' };
                        } else if (bKey === 'mt5' && item.mode === 'fyers') {
                            chk = { ok: false, error: 'Live MT5 uses ticket-based execution — Netting unavailable.' };
                        }
                    }
                    const disabled = !isOn && chk && chk.ok === false;
                    const tipText = disabled ? `Disabled: ${chk.error || item.tip}` : item.tip;
                    return `<button type="button" class="tv-bp-exec-pill ${segCls}${isOn ? ' is-on' : ''}" data-broker="${escHtml(bKey)}" data-mode="${item.mode}" aria-pressed="${isOn ? 'true' : 'false'}" ${disabled ? 'disabled' : ''} title="${escHtml(tipText)}"><span>${item.label}</span></button>`;
                }).join('');
                return `<div class="tv-bp-exec-seg" role="group" aria-label="Execution Mode">${btns}</div>`;
            };
            const curBrokerExec = (window.TradingEngine && typeof window.TradingEngine.getBrokerExecutionMode === 'function')
                ? window.TradingEngine.getBrokerExecutionMode(brokerKey)
                : (brokerKey === 'fyers' ? 'fyers' : (brokerKey === 'mt5' ? 'mt5' : 'hybrid'));

            let controlsRight = '';
            if (snap.isArchivedReadOnly) {
                controlsRight = `
                    <span class="tv-bp-tag" style="background:rgba(245,158,11,0.12);color:#d97706;border:1px solid rgba(245,158,11,0.28);">Archived (IndexedDB Read-Only)</span>
                    <button type="button" class="tv-bp-btn tv-bp-btn-primary is-on tv-bp-exit-archived">← Back to Live</button>
                `;
            } else if (brokerKey === 'mt5') {
                const isAlgoOn = Boolean(tAcc && tAcc.trade_allowed);
                const isAsyncReady = Boolean(isAlgoOn && tAcc && tAcc.async_bridge && tAcc.async_bridge.ready);
                const canToggleAlgo = Boolean(tAcc && tAcc.connected !== false && tAcc.is_connected !== false);
                const algoBtnHtml = canToggleAlgo
                    ? `<button type="button" aria-pressed="${isAlgoOn ? 'true' : 'false'}" class="tv-bp-btn ${isAlgoOn ? 'tv-bp-btn-ok' : 'tv-bp-btn-danger'} tv-bp-algo-toggle" data-account="${escHtml(targetId)}" data-enabled="${isAlgoOn ? '1' : '0'}" title="${isAlgoOn ? (isAsyncReady ? 'MT5 Algo Trading ON · MQL5 Async EA Ready' : 'MT5 Algo Trading is ON — click to disable') : 'MT5 Algo Trading is OFF (blocks orders & SL/TP drag) — click to enable'}">${svgBolt}<span>${isAlgoOn ? (isAsyncReady ? 'Algo ON · ⚡ Async' : 'Algo ON') : 'Algo OFF'}</span></button>`
                    : '';
                controlsRight = `
                    ${renderExecModeSegHtml('mt5', curBrokerExec, targetId)}
                    ${algoBtnHtml}
                    <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-refresh" title="Refresh positions & orders">${svgSync}<span>Sync</span></button>
                    <span class="tv-bp-sep" role="separator" aria-orientation="vertical" style="background:${theme.border};"></span>
                    ${exitBtnHtml}
                `;
            } else if (brokerKey === 'paper') {
                const isPaperExecOnTab = Boolean(window.TradingEngine?.getActiveBrokerKey ? window.TradingEngine.getActiveBrokerKey() === 'paper' : window.PaperTrading?.isTabPaperMode?.());
                const isTabPaper = Boolean(isPaperExecOnTab && targetId === snap.activeAccountId);
                const targetElig = (window.PaperTrading && typeof window.PaperTrading.isAccountEligibleForChart === 'function')
                    ? window.PaperTrading.isAccountEligibleForChart(targetId)
                    : { ok: true, reason: '' };
                const paperMode = (window.TradingEngine && window.TradingEngine.normalizeExecutionMode)
                    ? window.TradingEngine.normalizeExecutionMode(snap.executionMode, 'hybrid')
                    : (snap.executionMode || 'hybrid');
                const scopeBtnHtml = (tAcc && tAcc.replayPermission === 'both_isolated' && !window.TVPaperModeScopes)
                    ? `<button type="button" class="tv-bp-btn ${snap.paperScope === 'replay' ? 'tv-bp-btn-soft-accent' : 'tv-bp-btn-ghost'} tv-bp-paper-scope" data-scope="${snap.paperScope === 'replay' ? 'main' : 'replay'}" title="Switch between Live Forward ledger and Isolated Replay Sub-Ledger"><span>${snap.paperScope === 'replay' ? 'Replay Ledger' : 'Live Ledger'}</span></button>`
                    : '';
                const pConf = snap.chartPendingConflict;
                const conflictBadgeHtml = (pConf && pConf.hasConflict)
                    ? `<button type="button" class="tv-bp-btn tv-bp-paper-conflict-tag" title="${escHtml(pConf.reason || '')}" style="background:rgba(245,158,11,0.14);color:#f59e0b;border:1px solid rgba(245,158,11,0.42);"><span>⚠ ${escHtml(pConf.symbol || '')} Pending${!pConf.otherTabLive && pConf.canTakeOver ? ' · Resume' : ''}</span></button>`
                    : '';
                const ttCnt = Array.isArray(snap.queuedFutureOrders) ? snap.queuedFutureOrders.length : 0;
                const ttBadgeHtml = ttCnt > 0
                    ? `<button type="button" class="tv-bp-btn tv-bp-paper-tt-tag" title="Time-Travelling active — ${ttCnt} queued future order(s) waiting for replay timestamp" style="background:rgba(245,158,11,0.16);color:#f59e0b;border:1px solid rgba(245,158,11,0.5);"><span>⏳ Time-Travelling (${ttCnt})</span></button>`
                    : '';
                const otherOv = snap.activeOverview;
                const otherActiveBadgeHtml = (otherOv && otherOv.otherActiveCount > 0)
                    ? `<button type="button" class="tv-bp-btn tv-bp-paper-other-active" title="Active trades in other Paper accounts or ledgers (${escHtml(otherOv.otherSummaryText || '')}) — click to view all" style="background:rgba(245,158,11,0.14);color:#d97706;border:1px solid rgba(245,158,11,0.45);font-weight:700;"><span style="width:6px;height:6px;border-radius:50%;background:#f59e0b;display:inline-block;"></span><span>${otherOv.otherActiveCount} Active Elsewhere</span></button>`
                    : '';
                const tabLockTitle = (!isTabPaper && !targetElig.ok)
                    ? targetElig.reason
                    : 'Lock/Unlock this browser tab to Paper Mode';
                const tabLockDisabled = (!isTabPaper && !targetElig.ok);
                const lockPillHtml = !targetElig.ok
                    ? `<button type="button" class="tv-bp-btn tv-bp-paper-edit" title="${escHtml(targetElig.reason)} — click to change account Rules" style="background:rgba(245,158,11,0.12);color:#d97706;border:1px solid rgba(245,158,11,0.4);"><span>🔒 Scope Locked</span></button>`
                    : '';
                const tabLockBtnHtml = (snap.isInspectingOther || !isTabPaper)
                    ? ''
                    : `<button type="button" class="tv-bp-btn tv-bp-paper-tablock tv-bp-exit-paper-btn" ${tabLockDisabled ? 'disabled' : ''} title="Turn OFF Paper Mode and return this tab to Live broker execution"><span>↩ Exit Paper</span></button>`;
                controlsRight = `
                    ${lockPillHtml}
                    ${otherActiveBadgeHtml}
                    ${ttBadgeHtml}
                    ${conflictBadgeHtml}
                    ${renderExecModeSegHtml('paper', paperMode, targetId)}
                    ${tabLockBtnHtml}
                    ${scopeBtnHtml}
                    <span class="tv-bp-sep" role="separator" aria-orientation="vertical" style="background:${theme.border};"></span>
                    <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-paper-new">${BP_SVG.plus}<span>New</span></button>
                    <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-paper-edit" title="${String(targetId || '').startsWith('paper_temp_') ? 'View strategy ledgers, snapshots & actions' : 'Account rules, ledgers, scope & funds'}">${BP_SVG.sliders}<span>${String(targetId || '').startsWith('paper_temp_') ? 'Account' : 'Rules'}</span></button>
                    <div class="tv-bp-fund-grp" role="group" aria-label="Paper Funds">
                        <input class="tv-bp-paper-dep-in" type="number" step="100" placeholder="Amount" style="color:${theme.text};">
                        <button type="button" class="tv-bp-btn tv-bp-fund-btn tv-bp-fund-add tv-bp-paper-dep" title="Add funds">${BP_SVG.plus}<span>Add</span></button>
                        <button type="button" class="tv-bp-btn tv-bp-fund-btn tv-bp-fund-sub tv-bp-paper-wdr" title="Withdraw funds">${BP_SVG.minus}<span>Sub</span></button>
                    </div>
                    <span class="tv-bp-sep" role="separator" aria-orientation="vertical" style="background:${theme.border};"></span>
                    <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-paper-reset" title="Reset balance to initial amount">${BP_SVG.rotateCcw}<span>Reset</span></button>
                    <button type="button" class="tv-bp-btn tv-bp-btn-danger tv-bp-paper-wipe" title="Clean wipe all trades & history preserving account settings">${BP_SVG.trash}<span>Clean</span></button>
                    ${exitBtnHtml}
                `;
            } else if (brokerKey === 'fyers') {
                const rl = snap.rateLimitStats;
                const wsLive = Boolean(snap.orderWsConnected);
                const wsConn = Boolean(snap.orderWsConnecting);
                const wsStandby = Boolean(!wsLive && !wsConn && snap.orderWsStandby);
                const wsLbl = !snap.connected
                    ? 'Expired'
                    : (!snap.hasApiToken ? 'WebUI Only' : (wsLive ? (snap.orderWsViaLeader ? 'WS Live (Shared Tab) · Read-Only' : 'WS Live · Read-Only') : (wsConn ? 'WS Connecting…' : (wsStandby ? 'Standby · Non-FYERS Tab' : 'REST Fallback · Read-Only'))));
                const wsCol = wsLive ? '#089981' : (wsStandby ? '#787b86' : (snap.connected && snap.hasApiToken ? '#d97706' : '#f23645'));
                const wsBg = wsLive ? 'rgba(8,153,129,0.10)' : (wsStandby ? 'rgba(120,123,134,0.12)' : (snap.connected && snap.hasApiToken ? 'rgba(245,158,11,0.10)' : 'rgba(242,54,69,0.10)'));
                const rlTip = rl
                    ? `Plan: ${String(rl.plan || 'standard').toUpperCase()} | Tx API: ${rl.tx.used1m}/${rl.tx.official1m}/min (${rl.tx.used1d}/${rl.tx.official1d}/day) | Data API: ${rl.data.used1m}/${rl.data.official1m}/min (${rl.data.used1d}/${rl.data.official1d}/day)`
                    : 'FYERS API Rate Limiter Active';
                controlsRight = `
                    <span class="tv-bp-tag" title="${escHtml(rlTip)}" style="background:${wsBg};color:${wsCol};border:1px solid ${wsCol}33;"><span style="width:6px;height:6px;border-radius:50%;background:currentColor;"></span><span>${escHtml(wsLbl)}</span></span>
                    ${renderExecModeSegHtml('fyers', curBrokerExec, null)}
                    ${snap.hasApiToken ? `<button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-fyers-sync" title="Sync account funds, positions, orders, trades & holdings (rate-limit guarded)">${svgSync}<span>Sync</span></button>` : ''}
                    <button type="button" class="tv-bp-btn tv-bp-btn-primary tv-bp-open-fyers">Manage Session</button>
                `;
            }

            const pnlColor = snap.unrealizedPnl > 0.004 ? '#089981' : (snap.unrealizedPnl < -0.004 ? '#f23645' : theme.text);
            const showFyersKpis = brokerKey === 'fyers' || (brokerKey === 'paper' && (snap.paperUiStyle === 'fyers' || snap.executionMode === 'fyers'));
            const kpisInnerHtml = showFyersKpis ? (() => {
                const rpnl = Number(snap.realizedPnl || 0);
                const hpnl = Number((snap.holdingsOverall && snap.holdingsOverall.total_pl) || 0);
                const rCol = rpnl > 0.004 ? '#089981' : (rpnl < -0.004 ? '#f23645' : theme.text);
                const hCol = hpnl > 0.004 ? '#089981' : (hpnl < -0.004 ? '#f23645' : theme.text);
                return `
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Balance</span><span class="tv-bp-kpi-val" data-live="balance">${snap.currencySym}${fmtNum(snap.balance)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Equity</span><span class="tv-bp-kpi-val" data-live="equity">${snap.currencySym}${fmtNum(snap.equity)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Unrealized</span><span class="tv-bp-kpi-val" data-live="upnl" style="color:${pnlColor};">${fmtSignedMoney(snap.unrealizedPnl, snap.currencySym)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Realized</span><span class="tv-bp-kpi-val" data-live="fyers-rpnl" style="color:${rCol};">${fmtSignedMoney(rpnl, snap.currencySym)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Utilized</span><span class="tv-bp-kpi-val" data-live="margin">${snap.currencySym}${fmtNum(snap.margin)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Available</span><span class="tv-bp-kpi-val" data-live="freemargin">${snap.currencySym}${fmtNum(snap.freeMargin)}</span></div>
                        ${brokerKey === 'fyers' ? `
                            <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Collateral</span><span class="tv-bp-kpi-val">${snap.currencySym}${fmtNum(snap.collaterals)}</span></div>
                            <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Holdings PnL</span><span class="tv-bp-kpi-val" data-live="fyers-hpnl" style="color:${hCol};">${fmtSignedMoney(hpnl, snap.currencySym)}</span></div>
                        ` : ''}
                `;
            })() : (() => {
                const ht = ((brokerKey === 'mt5' || brokerKey === 'paper') && window.TVPropAudit && typeof window.TVPropAudit.computeAccountHistoryTotals === 'function')
                    ? window.TVPropAudit.computeAccountHistoryTotals(snap.history)
                    : null;
                const htProfCol = ht && ht.hasHistory ? (ht.netProfit >= 0 ? '#089981' : '#f23645') : theme.muted;
                const htSwpCol = ht && ht.hasHistory ? (ht.swap >= 0 ? (ht.swap > 0 ? '#089981' : theme.text) : '#f23645') : theme.muted;
                const htComCol = ht && ht.hasHistory ? (ht.commission < 0 ? '#f23645' : theme.text) : theme.muted;
                const htTip = ht && ht.hasHistory ? `Gross: ${fmtSignedMoney(ht.grossProfit, snap.currencySym)} | Swap: ${fmtSignedMoney(ht.swap, snap.currencySym)} | Comm: ${fmtSignedMoney(ht.commission, snap.currencySym)}` : 'No closed trades yet';
                return `
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Balance</span><span class="tv-bp-kpi-val" data-live="balance">${snap.currencySym}${fmtNum(snap.balance)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Equity</span><span class="tv-bp-kpi-val" data-live="equity">${snap.currencySym}${fmtNum(snap.equity)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">U.PnL</span><span class="tv-bp-kpi-val" data-live="upnl" style="color:${pnlColor};">${fmtSignedMoney(snap.unrealizedPnl, snap.currencySym)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Margin</span><span class="tv-bp-kpi-val" data-live="margin">${snap.currencySym}${fmtNum(snap.margin)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Free</span><span class="tv-bp-kpi-val" data-live="freemargin">${snap.currencySym}${fmtNum(snap.freeMargin)}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Mgn%</span><span class="tv-bp-kpi-val" data-live="marginpct">${snap.margin > 0 ? `${fmtNum(snap.marginPct, 1)}%` : '∞'}</span></div>
                        <span class="tv-bp-sep" style="background:${theme.border};height:18px;"></span>
                        ${brokerKey === 'mt5' ? `<div class="tv-bp-kpi" title="Sum of deposits & balance credits"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Deposit</span><span class="tv-bp-kpi-val" data-live="hist-deposit">${ht && ht.hasHistory ? `${snap.currencySym}${fmtNum(ht.deposit)}` : '—'}</span></div>` : ''}
                        <div class="tv-bp-kpi" title="${escHtml(htTip)}"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Profit</span><span class="tv-bp-kpi-val" data-live="hist-profit" style="color:${htProfCol};">${ht && ht.hasHistory ? fmtSignedMoney(ht.netProfit, snap.currencySym) : '—'}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Swap</span><span class="tv-bp-kpi-val" data-live="hist-swap" style="color:${htSwpCol};">${ht && ht.hasHistory ? fmtSignedMoney(ht.swap, snap.currencySym) : '—'}</span></div>
                        <div class="tv-bp-kpi"><span class="tv-bp-kpi-lbl" style="color:${theme.muted};">Comm</span><span class="tv-bp-kpi-val" data-live="hist-comm" style="color:${htComCol};">${ht && ht.hasHistory ? fmtSignedMoney(ht.commission, snap.currencySym) : '—'}</span></div>
                `;
            })();
            const kpisStripHtml = `<div class="tv-bp-kpis" style="border-left:1px solid ${theme.border};">${kpisInnerHtml}</div>`;
            const kpisMobDrawerHtml = this.mobileDetailsOpen
                ? `<div class="tv-bp-kpis tv-bp-kpis-mob-drawer" style="background:${theme.subBg || theme.bg};border-top:1px solid ${theme.border};">${kpisInnerHtml}</div>`
                : '';
            return `
                <div class="tv-bp-header" style="background:${theme.bg};border-bottom:1px solid ${theme.border};">
                    <div class="tv-bp-hdr-bar">
                        <div class="tv-bp-acc-group" role="group" aria-label="Account Selection">
                            <div class="tv-bp-select-wrap" style="background:${theme.subBg};border-color:${snap.isInspectingOther ? theme.accent : theme.border};">
                                <span style="width:7px;height:7px;border-radius:50%;background:${dotCol};flex-shrink:0;pointer-events:none;"></span>
                                ${snap.accounts.length > 0
                                    ? `<select class="tv-bp-select" aria-label="Broker Account" style="color:${theme.text};">${accOptions}</select>`
                                    : `<span style="font-size:11.5px;color:${theme.muted};">No ${escHtml(brokerKey.toUpperCase())} account connected</span>`}
                            </div>
                            ${window.TVBrokerAccountMenu?.renderHeaderStatusHtml ? window.TVBrokerAccountMenu.renderHeaderStatusHtml(brokerKey, snap, theme) : (snap.isInspectingOther ? `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.10);color:${theme.accent};">Inspecting</span><button type="button" class="tv-bp-btn tv-bp-back-active">Back</button><button type="button" class="tv-bp-btn tv-bp-set-active" style="background:${theme.accent};color:#fff;">Set Active</button>` : (tAcc ? `<span class="tv-bp-pill tv-bp-mob-hide" style="background:rgba(8,153,129,0.10);color:#089981;font-weight:600;">Active</span>` : ''))}
                        </div>

                        ${kpisStripHtml}

                        <div class="tv-bp-toolbar" role="toolbar" focusgroup="toolbar wrap" aria-label="Account Actions">
                            <button type="button" aria-expanded="${this.mobileDetailsOpen ? 'true' : 'false'}" class="tv-bp-btn tv-bp-mob-kpis-btn" title="Show / Hide full account details" style="background:${this.mobileDetailsOpen ? 'rgba(41,98,255,0.12)' : 'transparent'};color:${this.mobileDetailsOpen ? theme.accent : theme.text};border-color:${this.mobileDetailsOpen ? 'rgba(41,98,255,0.4)' : theme.border};">
                                <span>Eq <strong data-live="equity">${snap.currencySym}${fmtNum(snap.equity)}</strong></span>
                                <span data-live="upnl" style="color:${pnlColor};font-weight:700;">${fmtSignedMoney(snap.unrealizedPnl, snap.currencySym)}</span>
                                <span>${this.mobileDetailsOpen ? '▴' : '▾'}</span>
                            </button>
                            ${controlsRight}
                        </div>
                    </div>

                    ${kpisMobDrawerHtml}
                    ${exitTickerBarHtml}
                </div>
                ${this.renderPropGuardStripHtml(brokerKey, snap, theme)}
            `;
        }

        renderExitDrawerInnerHtml(brokerKey, snap, theme) {
            const targetId = snap.targetAccount ? String(snap.targetAccount.id || snap.targetAccount.fy_id || '') : '';
            const exitKey = `exit_acc:${brokerKey}:${targetId}`;
            const openCnt = snap.positions.length;
            const allItems = [...snap.positions, ...snap.orders];
            const allTickers = Array.from(new Set(allItems.map(it => cleanSymName(it.symbol || it.ticker || '')).filter(Boolean)));
            let exitSelSet = this.exitSelectedTickers.get(exitKey);
            if (!exitSelSet) {
                exitSelSet = new Set(allTickers);
                this.exitSelectedTickers.set(exitKey, exitSelSet);
            } else {
                for (const s of Array.from(exitSelSet)) { if (!allTickers.includes(s)) exitSelSet.delete(s); }
            }
            const selItems = allItems.filter(it => exitSelSet.has(cleanSymName(it.symbol || it.ticker || '')));
            const selTotalCnt = selItems.length;
            const selPosCnt = snap.positions.filter(p => exitSelSet.has(cleanSymName(p.symbol || p.ticker || ''))).length;
            const selOrdCnt = Math.max(0, selTotalCnt - selPosCnt);
            const selPnl = snap.positions
                .filter(p => exitSelSet.has(cleanSymName(p.symbol || p.ticker || '')))
                .reduce((acc, p) => acc + (brokerKey === 'mt5' ? (this.estimateMt5PosLivePnl(p, targetId).pnl || 0) : Number(p.profit || 0)), 0);
            const chipCss = (on, col) => `height:22px;min-block-size:22px;padding:0 9px;border-radius:999px;border:1px solid ${on ? col : theme.border};background:${on ? (col === '#2962ff' ? 'rgba(41,98,255,0.12)' : 'rgba(242,54,69,0.12)') : theme.bg};color:${on ? col : theme.muted};font-size:11px;font-weight:600;cursor:pointer;flex-shrink:0;`;
            const multiTicker = allTickers.length > 1;
            const chips = multiTicker ? allTickers.map((sym) => {
                const on = exitSelSet.has(sym);
                const pCnt = snap.positions.filter(it => cleanSymName(it.symbol || it.ticker || '') === sym).length;
                const oCnt = snap.orders.filter(it => cleanSymName(it.symbol || it.ticker || '') === sym).length;
                const cntTxt = (pCnt > 0 && oCnt > 0) ? `${pCnt}p+${oCnt}o` : String(pCnt || oCnt);
                return `<button type="button" aria-pressed="${on ? 'true' : 'false'}" class="tv-bp-btn tv-bp-exit-tick-chip" data-exit-key="${escHtml(exitKey)}" data-ticker="${escHtml(sym)}" style="${chipCss(on, '#f23645')}">${on ? '✓ ' : ''}${escHtml(sym)} <span style="opacity:0.75;font-weight:500;">${cntTxt}</span></button>`;
            }).join('') : '';
            const selPnlCol = selPnl > 0.004 ? '#089981' : (selPnl < -0.004 ? '#f23645' : theme.muted);
            const selPnlHtml = (selPosCnt > 0)
                ? `<span style="font-size:11px;font-weight:700;color:${selPnlCol};font-variant-numeric:tabular-nums;flex-shrink:0;">Est. ${fmtSignedMoney(selPnl, snap.currencySym)}</span>`
                : '';
            const scopeCountTxt = (selPosCnt > 0 && selOrdCnt > 0)
                ? `${selPosCnt} pos + ${selOrdCnt} ord`
                : (selPosCnt > 0 ? `${selPosCnt} pos` : `${selOrdCnt} ord`);
            const leftHtml = multiTicker
                ? `
                    <span style="font-size:11px;font-weight:600;color:${theme.muted};flex-shrink:0;">Close (${exitSelSet.size}/${allTickers.length})</span>
                    <span class="tv-bp-sep" style="background:${theme.border};"></span>
                    <button type="button" class="tv-bp-btn tv-bp-exit-tick-all" data-exit-key="${escHtml(exitKey)}" style="${chipCss(exitSelSet.size === allTickers.length, '#2962ff')}">All</button>
                    <button type="button" class="tv-bp-btn tv-bp-exit-tick-none" data-exit-key="${escHtml(exitKey)}" style="${chipCss(exitSelSet.size === 0, '#f23645')}">None</button>
                    ${chips}
                    ${selPnlHtml ? `<span class="tv-bp-sep" style="background:${theme.border};"></span>${selPnlHtml}` : ''}
                `
                : `
                    <span style="font-size:11px;font-weight:600;color:${theme.text};flex-shrink:0;">Close ${escHtml(allTickers[0] || 'All')} (${scopeCountTxt})</span>
                    ${selPnlHtml ? `<span class="tv-bp-sep" style="background:${theme.border};"></span>${selPnlHtml}` : ''}
                `;
            const confirmBtnLabel = selTotalCnt > 0
                ? (selPosCnt > 0
                    ? (selOrdCnt > 0 ? `Confirm Exit (${selPosCnt} + ${selOrdCnt} ord)` : `Confirm Exit (${selPosCnt})`)
                    : `Confirm Cancel (${selOrdCnt})`)
                : 'Select Ticker';
            return `
                <div class="tv-bp-exit-left">${leftHtml}</div>
                <div class="tv-bp-exit-right" role="group" aria-label="Confirm Exit">
                    <button type="button" class="tv-bp-btn tv-bp-exit-confirm" data-account="${escHtml(targetId)}" data-confirm-key="${escHtml(exitKey)}" ${selTotalCnt === 0 ? 'disabled' : ''} style="height:24px;min-block-size:24px;background:#f23645;color:#fff;opacity:${selTotalCnt === 0 ? '0.45' : '1'};cursor:${selTotalCnt === 0 ? 'not-allowed' : 'pointer'};">${confirmBtnLabel}</button>
                    <button type="button" class="tv-bp-btn tv-bp-confirm-cancel" style="height:24px;min-block-size:24px;background:${theme.bg};color:${theme.text};border-color:${theme.border};">Cancel</button>
                </div>
            `;
        }

        renderPropGuardStripHtml(brokerKey, snap, theme) {
            const evalRes = this.getPropEvaluation(brokerKey, snap);
            if (!evalRes) return '';
            const cfg = evalRes.cfg;
            const targetId = String(snap.targetAccount.id);
            const statusStyle = (st) => {
                if (st === 'breached' || st === 'critical') return { fg: '#f23645', bg: 'rgba(242,54,69,0.12)', br: 'rgba(242,54,69,0.4)' };
                if (st === 'caution') return { fg: '#d97706', bg: 'rgba(245,158,11,0.12)', br: 'rgba(245,158,11,0.45)' };
                if (st === 'info') return { fg: theme.accent, bg: 'rgba(41,98,255,0.10)', br: 'rgba(41,98,255,0.35)' };
                return { fg: '#089981', bg: 'rgba(8,153,129,0.12)', br: 'rgba(8,153,129,0.38)' };
            };
            const ov = statusStyle(evalRes.overall);
            const sel = evalRes.selectedRule;
            const selSt = statusStyle(sel.status);
            const dailyR = evalRes.rules.find((r) => r.id === 'daily_loss');
            const maxR = evalRes.rules.find((r) => r.id === 'max_loss');
            const dailyCol = dailyR ? statusStyle(dailyR.status).fg : theme.text;
            const maxCol = maxR ? statusStyle(maxR.status).fg : theme.text;
            const ruleOpts = evalRes.rules.map((r) => `<option value="${escHtml(r.id)}" ${r.id === sel.id ? 'selected' : ''}>${escHtml(r.title)} (${escHtml(r.badge)})</option>`).join('');

            return `
                <div class="tv-bp-prop-guard" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};padding:3px 12px;display:flex;align-items:center;gap:8px;min-height:28px;white-space:nowrap;overflow-x:auto;">
                    <button type="button" class="tv-bp-btn tv-bp-prop-open-audit" title="Open full Prop Rules Audit cards" style="background:${ov.bg};color:${ov.fg};border-color:${ov.br};padding:1px 7px;height:21px;font-size:11px;flex-shrink:0;">🛡 ${escHtml(cfg.firmName || 'The5ers')} · ${escHtml(cfg.programName)} ${escHtml(cfg.phaseLabel)} ($${Math.round(Number(cfg.initialBalance || cfg.accountSize || 0) / 1000)}K)</button>
                    <span style="font-size:11px;color:${theme.muted};flex-shrink:0;">Daily: <strong data-live="prop-daily-rem" style="color:${dailyCol};">${evalRes.dailyLimitUsd > 0 ? `${evalRes.currencySym}${fmtNum(Math.max(0, evalRes.dailyHeadroom))}` : 'None'}</strong></span>
                    <span style="font-size:11px;color:${theme.muted};flex-shrink:0;">Max: <strong data-live="prop-max-rem" style="color:${maxCol};">${evalRes.maxLimitUsd > 0 ? `${evalRes.currencySym}${fmtNum(Math.max(0, evalRes.maxHeadroom))}` : 'None'}</strong></span>
                    <span style="font-size:11px;color:${theme.muted};flex-shrink:0;">Risk: <strong data-live="prop-safe-risk" style="color:${theme.text};">${evalRes.currencySym}${fmtNum(evalRes.safeRiskUsd)}</strong></span>
                    <span style="color:${theme.border};flex-shrink:0;">|</span>
                    <select class="tv-bp-prop-rule-select" title="Select rule for live status guide" style="height:21px;padding:0 6px;border-radius:4px;border:1px solid ${selSt.fg};background:${theme.bg};color:${theme.text};font-size:11px;font-weight:600;outline:none;flex-shrink:0;cursor:pointer;">${ruleOpts}</select>
                    <span data-live="prop-sel-headline" title="${escHtml(sel.guide)}" style="font-size:11px;font-weight:700;color:${selSt.fg};flex-shrink:0;">${escHtml(sel.headline)}</span>
                    <span data-live="prop-sel-guide" title="${escHtml(sel.guide)}" style="font-size:11px;color:${theme.muted};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:120px;">${escHtml(sel.guide)}</span>
                    ${!evalRes.historyLoaded ? `<button type="button" class="tv-bp-btn tv-bp-load-history" style="background:${theme.bg};color:${theme.accent};border-color:${theme.border};padding:1px 7px;height:21px;font-size:10.5px;flex-shrink:0;">↻ Deals</button>` : ''}
                    <button type="button" class="tv-bp-btn tv-bp-prop-config" data-account="${escHtml(targetId)}" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};padding:1px 7px;height:21px;font-size:11px;flex-shrink:0;">⚙ Rules</button>
                </div>
            `;
        }

        getSubTabIconSvg(id) {
            const icons = {
                positions: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 5.5L8 2.5l6 3-6 3-6-3z"/><path d="M2 8.5l6 3 6-3"/><path d="M2 11.5l6 3 6-3"/></svg>',
                orders: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="M8 4.8v3.5l2.4 1.4"/></svg>',
                trades: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 5h10M10.5 2.5L13 5l-2.5 2.5M13 11H3M5.5 8.5L3 11l2.5 2.5"/></svg>',
                holdings: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="4" width="11" height="9" rx="1.5"/><path d="M5.5 4V2.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V4"/></svg>',
                fleet: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="3.5" cy="8" r="1.7"/><circle cx="12.5" cy="4" r="1.7"/><circle cx="12.5" cy="12" r="1.7"/><path d="M5 7.2l5.9-2.5M5 8.8l5.9 2.5"/></svg>',
                all_accounts: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2 6.5h12M10.5 9.5h2"/></svg>',
                prop_rules: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 1.8l5 2v4c0 3.3-2.1 5.6-5 6.5-2.9-.9-5-3.2-5-6.5v-4l5-2z"/><path d="M5.7 8l1.6 1.6 3-3.2"/></svg>',
                history: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 4.5V2.5M3 4.5H5M3 4.5A5.5 5.5 0 1 1 2.7 9.5"/><path d="M8 5.2v3l2 1.2"/></svg>',
                pnl: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 13.5h11"/><rect x="3.5" y="7.5" width="2" height="4" rx=".4"/><rect x="7" y="4" width="2" height="7.5" rx=".4"/><rect x="10.5" y="5.5" width="2" height="6" rx=".4"/></svg>',
                ledger: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="2" width="10" height="12" rx="1.4"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3"/></svg>',
                bulk_ledger: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.2" y="2.5" width="11.6" height="11" rx="1.5"/><path d="M5 6h6M5 9h6M5 11.8h4"/></svg>',
                activity: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1.8 8.5h2.7l1.6-4 2.5 7 1.7-3h3.9"/></svg>',
            };
            return icons[id] || '';
        }

        renderReverseDockHtml(d, theme) {
            if (!d) return '';
            if (d.sending) {
                return `<span style="color:#d97706;font-weight:700;font-size:11px;">Reversing…</span>`;
            }
            const oppCol = d.oppSide === 'BUY' ? '#2962ff' : '#f23645';
            const oppLbl = d.oppSide === 'BUY' ? 'Long' : 'Short';
            if (d.step === 'choose') {
                return `
                    <span style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:center;">
                        <button type="button" class="tv-bp-btn tv-bp-rev-pick" data-mode="market" title="Reverse immediately at live Market price" style="background:rgba(217,119,6,0.14);color:#d97706;border-color:rgba(217,119,6,0.45);height:22px;padding:0 7px;font-weight:700;">⇄ ${oppLbl} Mkt</button>
                        <button type="button" class="tv-bp-btn tv-bp-rev-pick" data-mode="exact" title="Reverse at exact entry price ${fmtNum(d.origPrice, d.decimals)}" style="background:rgba(41,98,255,0.12);color:${theme.accent};border-color:rgba(41,98,255,0.4);height:22px;padding:0 7px;font-weight:700;">@ ${fmtNum(d.origPrice, d.decimals)}</button>
                        <button type="button" class="tv-bp-btn tv-bp-rev-cancel" title="Cancel reverse" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:22px;padding:0 6px;">✕</button>
                    </span>
                `;
            }
            const targetDesc = d.revMode === 'market' ? 'Market' : `@ ${fmtNum(d.origPrice, d.decimals)}`;
            return `
                <span style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:center;">
                    <button type="button" class="tv-bp-btn tv-bp-rev-go" title="Confirm reverse: ${d.kind === 'order' ? 'cancel order' : 'close position'} & place ${oppLbl} ${targetDesc}" style="background:${oppCol};color:#fff;height:22px;padding:0 8px;font-weight:700;">Confirm ${oppLbl} ${targetDesc}</button>
                    <button type="button" class="tv-bp-btn tv-bp-rev-back" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:22px;padding:0 6px;">Back</button>
                    <button type="button" class="tv-bp-btn tv-bp-rev-cancel" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:22px;padding:0 6px;">✕</button>
                </span>
            `;
        }

        _isHybridExecMode(brokerKey, accountId = null, symbol = null, item = null) {
            try {
                if (item && String(item.executionMode || '').toLowerCase() === 'hybrid') return true;
                if (brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.getExecutionMode === 'function') {
                    return window.PaperTrading.getExecutionMode(accountId) === 'hybrid';
                }
                const uiSym = symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || null;
                if (window.TradingEngine && typeof window.TradingEngine.getBrokerExecutionMode === 'function') {
                    return window.TradingEngine.getBrokerExecutionMode(brokerKey, uiSym) === 'hybrid';
                }
                if (window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function') {
                    return window.TradingEngine.isHybridMode(uiSym);
                }
            } catch (_) {}
            return false;
        }

        openReverseDockDraft(brokerKey, kind, item, accountId) {
            if (!item) return;
            const ui = window.TradeUIInstance;
            const symChk = item.symbol || (ui && ui.currentSymbol) || '';
            if (this._isHybridExecMode(brokerKey, accountId || item.account_id, symChk, item)) {
                const msg = 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.';
                try { ui?.showToast?.(msg, 'error'); window.FyersAPI?.showToast?.(msg, 'error'); } catch (_) {}
                this.reverseDockDraft = null;
                this.renderOrPatch(brokerKey, true);
                return false;
            }
            const ticket = item.ticket || item.id;
            const key = `rev:${kind}:${ticket}`;
            if (this.reverseDockDraft && this.reverseDockDraft.key === key) {
                this.reverseDockDraft = null;
                this.renderOrPatch(brokerKey, true);
                return;
            }
            this.confirmActionKey = null;
            this.inlineDraft = null;
            const sym = item.symbol || (ui && ui.currentSymbol) || '';
            const decimals = (ui && typeof ui._getSymbolDecimals === 'function') ? ui._getSymbolDecimals(sym) : 2;
            const rawSide = String(item.type || item.orderType || 'BUY').toUpperCase();
            const origSide = rawSide.includes('SELL') ? 'SELL' : 'BUY';
            const oppSide = origSide === 'BUY' ? 'SELL' : 'BUY';
            const rawPx = Number(kind === 'order' ? (item.price || item.open_price || 0) : (item.open_price || item.price_open || 0));
            const origPrice = (ui && typeof ui._roundTargetPrice === 'function' && rawPx > 0)
                ? ui._roundTargetPrice(rawPx, sym)
                : Number(rawPx.toFixed(decimals));
            const lots = Number(item.lots != null ? item.lots : (item.qty || 0.01));
            this.reverseDockDraft = {
                key,
                kind,
                brokerKey,
                accountId: accountId || item.account_id || null,
                ticket,
                symbol: sym,
                origSide,
                oppSide,
                origPrice,
                lots,
                decimals,
                step: 'choose',
                revMode: null,
                sending: false,
                err: '',
            };
            this.renderOrPatch(brokerKey, true);
        }

        async executeDockReverse(brokerKey) {
            const d = this.reverseDockDraft;
            if (!d || d.sending) return;
            const ui = window.TradeUIInstance;
            if (this._isHybridExecMode(brokerKey, d.accountId, d.symbol)) {
                const msg = 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.';
                d.sending = false;
                d.err = msg;
                try { ui?.showToast?.(msg, 'error'); window.FyersAPI?.showToast?.(msg, 'error'); } catch (_) {}
                this.renderOrPatch(brokerKey, true);
                return { success: false, blocked: true, code: 'HYBRID_REVERSE_BLOCKED', error: msg };
            }
            d.sending = true;
            d.err = '';
            this.renderOrPatch(brokerKey, true);
            try {
                const { kind, ticket, accountId, symbol, origSide, oppSide, origPrice, lots, revMode, decimals } = d;
                const isPending = kind === 'order';
                let exitRes = null;
                if (brokerKey === 'mt5' && window.MT5API) {
                    exitRes = isPending
                        ? await window.MT5API.cancelPendingOrder({ ticket, accountId })
                        : await window.MT5API.closePosition({ ticket, lots, accountId });
                } else if (brokerKey === 'paper' && window.PaperTrading) {
                    exitRes = isPending
                        ? window.PaperTrading.cancelOrder(ticket)
                        : window.PaperTrading.closePosition(ticket, lots);
                } else if (window.TradingEngine) {
                    exitRes = isPending
                        ? await window.TradingEngine.cancelOrder({ ticket, accountId })
                        : await window.TradingEngine.closePosition({ ticket, lots, accountId });
                }
                if (!exitRes || exitRes.success === false) {
                    throw new Error((exitRes && (exitRes.error || exitRes.detail)) || (isPending ? 'Cancel failed' : 'Close failed'));
                }

                const isMarket = revMode === 'market';
                let engOrdType = isMarket ? 'market' : 'exact_limit';
                if (!isMarket) {
                    const clean = cleanSymName(symbol);
                    let bid = 0;
                    let ask = 0;
                    const q = (brokerKey === 'mt5' && window.MT5API && window.MT5API.liveQuotes)
                        ? window.MT5API.liveQuotes[clean] || window.MT5API.liveQuotes[symbol]
                        : null;
                    if (q) {
                        bid = Number(q.bid || 0);
                        ask = Number(q.ask || 0);
                    }
                    if (!(bid > 0) && ui && cleanSymName(ui.currentSymbol) === clean) {
                        if (typeof ui.syncPricesWithChart === 'function') ui.syncPricesWithChart();
                        bid = Number(ui.currentBid || 0);
                        ask = Number(ui.currentAsk || 0);
                    }
                    const refPx = oppSide === 'BUY' ? (ask || bid) : (bid || ask);
                    if (refPx > 0 && ((oppSide === 'BUY' && origPrice > refPx) || (oppSide === 'SELL' && origPrice < refPx))) {
                        engOrdType = 'stop';
                    }
                }
                const shortT = String(ticket || '').slice(-4);
                const payload = {
                    symbol,
                    accountId,
                    type: oppSide,
                    orderType: engOrdType,
                    exactLimit: !isMarket && engOrdType === 'exact_limit',
                    lots,
                    price: isMarket ? 0 : origPrice,
                    sl: 0,
                    tp: 0,
                    comment: isMarket ? `TV Rev Mkt #${shortT}` : `TV Rev Exact #${shortT}`,
                    isReverse: true,
                };
                let placeRes = null;
                if (brokerKey === 'mt5' && window.MT5API) {
                    placeRes = await window.MT5API.placeOrder(payload);
                } else if (brokerKey === 'paper' && window.PaperTrading) {
                    placeRes = window.PaperTrading.placeOrder(payload);
                } else if (window.TradingEngine) {
                    placeRes = await window.TradingEngine.placeOrder(payload);
                }
                if (!placeRes || placeRes.success === false) {
                    throw new Error((placeRes && (placeRes.error || placeRes.detail)) || 'Opposite order failed');
                }
                this.reverseDockDraft = null;
                if (ui) {
                    if (typeof ui.logActivity === 'function') {
                        ui.logActivity('Reverse Order', `#${shortT} ${origSide}→${oppSide} ${isMarket ? '@ Market' : `@ ${Number(origPrice).toFixed(decimals || 2)}`}`);
                    }
                    if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
                }
            } catch (err) {
                d.sending = false;
                d.err = String((err && err.message) || err || 'Reverse failed');
            } finally {
                this.renderOrPatch(brokerKey, true);
                this.scheduleRefresh(brokerKey);
                this.syncBadgesToDock();
            }
        }

        getHistoryPresetBounds(preset) {
            const istNow = new Date(Date.now() + 19800000);
            const today = istNow.toISOString().slice(0, 10);
            const shiftDays = (n) => new Date(Date.now() + 19800000 + (n * 86400000)).toISOString().slice(0, 10);
            const y = istNow.getUTCFullYear();
            const m = istNow.getUTCMonth() + 1;
            const curFyStart = m >= 4 ? y : (y - 1);
            if (preset === 'today') return { from: today, to: today };
            if (preset === '7d') return { from: shiftDays(-6), to: today };
            if (preset === '30d') return { from: shiftDays(-29), to: today };
            if (preset === 'this_fy') return { from: `${curFyStart}-04-01`, to: today };
            if (preset === 'last_fy') return { from: `${curFyStart - 1}-04-01`, to: `${curFyStart}-03-31` };
            return { from: '', to: '' };
        }

        setHistoryDateFilter(brokerKey, preset, fromDate = '', toDate = '') {
            this.historyRangePreset = preset || 'all';
            if (this.historyRangePreset === 'custom') {
                this.historyFromDate = String(fromDate || '').trim();
                this.historyToDate = String(toDate || '').trim();
            } else {
                const b = this.getHistoryPresetBounds(this.historyRangePreset);
                this.historyFromDate = b.from;
                this.historyToDate = b.to;
            }
            this.paperHistoryPage = 0;
            if (typeof this.setPg === 'function') this.setPg('hist', { page: 1 });
            this.closeDateRangePopover();
            this.renderOrPatch(brokerKey, true);
            try { window.dispatchEvent(new CustomEvent('tv_bp_date_filter_changed', { detail: { brokerKey, preset: this.historyRangePreset, fromDate: this.historyFromDate, toDate: this.historyToDate } })); } catch (_) {}
        }

        getHistoryDateButtonLabel() {
            const p = this.historyRangePreset || 'all';
            if (p === 'today') return 'Today';
            if (p === '7d') return '7D';
            if (p === '30d') return '30D';
            if (p === 'this_fy') return 'This FY';
            if (p === 'last_fy') return 'Last FY';
            if (this.historyFromDate || this.historyToDate) {
                const fmtS = (iso) => {
                    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
                    if (!m) return iso || '…';
                    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    const yr = m[1].slice(2);
                    return `${months[Number(m[2]) - 1] || m[2]} ${Number(m[3])} '${yr}`;
                };
                if (this.historyFromDate && this.historyToDate) {
                    return this.historyFromDate === this.historyToDate
                        ? fmtS(this.historyFromDate)
                        : `${fmtS(this.historyFromDate)} – ${fmtS(this.historyToDate)}`;
                }
                return this.historyFromDate ? `From ${fmtS(this.historyFromDate)}` : `Until ${fmtS(this.historyToDate)}`;
            }
            return 'All Dates';
        }

        closeDateRangePopover() {
            if (this._datePopoverDocHandler) {
                document.removeEventListener('pointerdown', this._datePopoverDocHandler, true);
                this._datePopoverDocHandler = null;
            }
            if (this._datePopoverKeyHandler) {
                document.removeEventListener('keydown', this._datePopoverKeyHandler, true);
                this._datePopoverKeyHandler = null;
            }
            const existing = document.getElementById('tv-bp-date-popover');
            if (existing) existing.remove();
        }

        openDateRangePopover(brokerKey, anchorEl) {
            const prev = document.getElementById('tv-bp-date-popover');
            const sameAnchor = prev && anchorEl && prev.getAttribute('data-anchor-broker') === brokerKey;
            this.closeDateRangePopover();
            if (sameAnchor) return;

            const theme = this.getTheme();
            const istToday = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
            const initRef = (this.historyToDate && /^\d{4}-\d{2}-\d{2}$/.test(this.historyToDate))
                ? this.historyToDate
                : ((this.historyFromDate && /^\d{4}-\d{2}-\d{2}$/.test(this.historyFromDate)) ? this.historyFromDate : istToday);
            let viewYear = Number(initRef.slice(0, 4)) || Number(istToday.slice(0, 4));
            let viewMonth = (Number(initRef.slice(5, 7)) || (Number(istToday.slice(5, 7)))) - 1;
            let draftPreset = this.historyRangePreset || 'all';
            let draftFrom = this.historyFromDate || '';
            let draftTo = this.historyToDate || '';

            const pop = document.createElement('div');
            pop.id = 'tv-bp-date-popover';
            pop.setAttribute('data-anchor-broker', brokerKey);
            pop.style.background = theme.isDark ? '#1e222d' : '#ffffff';
            pop.style.color = theme.text;
            pop.style.border = `1px solid ${theme.border}`;
            document.body.appendChild(pop);

            const positionPop = () => {
                if (!anchorEl || !anchorEl.getBoundingClientRect) return;
                const r = anchorEl.getBoundingClientRect();
                const pw = pop.offsetWidth || 292;
                const ph = pop.offsetHeight || 340;
                const vw = window.innerWidth || 1200;
                const vh = window.innerHeight || 800;
                let left = Math.min(r.left, vw - pw - 8);
                if (left < 8) left = 8;
                let top = r.bottom + 6;
                if (top + ph > vh - 8 && r.top - ph - 6 >= 8) {
                    top = r.top - ph - 6;
                } else if (top + ph > vh - 8) {
                    top = Math.max(8, vh - ph - 8);
                }
                pop.style.left = `${Math.round(left)}px`;
                pop.style.top = `${Math.round(top)}px`;
            };

            const presets = [
                { id: 'all', label: 'All' },
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7D' },
                { id: '30d', label: '30D' },
                { id: 'this_fy', label: 'This FY' },
                { id: 'last_fy', label: 'Last FY' }
            ];
            const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
            const pad2 = (n) => (n < 10 ? `0${n}` : `${n}`);

            const renderCal = () => {
                const firstDowMon = (new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay() + 6) % 7;
                const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
                const cells = [];
                for (let i = 0; i < firstDowMon; i += 1) {
                    cells.push('<span></span>');
                }
                for (let d = 1; d <= daysInMonth; d += 1) {
                    const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
                    const isFuture = iso > istToday;
                    const isStart = draftFrom && iso === draftFrom;
                    const isEnd = draftTo && iso === draftTo;
                    const inMid = draftFrom && draftTo && iso > draftFrom && iso < draftTo;
                    const isToday = iso === istToday;
                    let bg = 'transparent';
                    let col = theme.text;
                    let fw = '500';
                    let br = '6px';
                    let ring = isToday ? `box-shadow:inset 0 0 0 1px ${theme.accent};` : '';
                    if (isStart || isEnd) {
                        bg = theme.accent;
                        col = '#ffffff';
                        fw = '700';
                        ring = '';
                    } else if (inMid) {
                        bg = theme.isDark ? 'rgba(41,98,255,0.22)' : 'rgba(41,98,255,0.12)';
                        col = theme.accent;
                        fw = '600';
                        br = '2px';
                    }
                    cells.push(`<button type="button" class="tv-bp-cal-cell" data-cal-iso="${iso}" ${isFuture ? 'disabled' : ''} style="background:${bg};color:${col};font-weight:${fw};border-radius:${br};${ring}">${d}</button>`);
                }

                const presetHtml = presets.map((p) => {
                    const on = draftPreset === p.id;
                    return `<button type="button" class="tv-bp-btn tv-bp-cal-preset" data-preset="${p.id}" style="height:22px;min-block-size:22px;padding:0 7px;font-size:10.5px;background:${on ? theme.accent : theme.subBg};color:${on ? '#fff' : theme.text};border-color:${on ? theme.accent : theme.border};">${escHtml(p.label)}</button>`;
                }).join('');

                const rangeDesc = (draftFrom || draftTo)
                    ? `${draftFrom || '…'} → ${draftTo || draftFrom || '…'}`
                    : 'All History';

                pop.innerHTML = `
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                        <span style="font-size:11.5px;font-weight:700;color:${theme.text};">Date Range</span>
                        <span style="font-size:10.5px;color:${theme.muted};font-variant-numeric:tabular-nums;">${escHtml(rangeDesc)}</span>
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:9px;padding-bottom:8px;border-bottom:1px solid ${theme.border};">
                        ${presetHtml}
                    </div>
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                        <button type="button" class="tv-bp-icon-btn tv-bp-cal-prev" title="Previous month" style="color:${theme.text};">${BP_SVG.chevLeft}</button>
                        <strong style="font-size:12.5px;font-weight:700;color:${theme.text};">${escHtml(monthNames[viewMonth])} ${viewYear}</strong>
                        <button type="button" class="tv-bp-icon-btn tv-bp-cal-next" title="Next month" style="color:${theme.text};">${BP_SVG.chevRight}</button>
                    </div>
                    <div class="tv-bp-cal-grid" style="margin-bottom:3px;font-size:10.5px;font-weight:600;color:${theme.muted};">
                        <span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span><span>Su</span>
                    </div>
                    <div class="tv-bp-cal-grid" style="margin-bottom:9px;">
                        ${cells.join('')}
                    </div>
                    <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;padding-top:8px;border-top:1px solid ${theme.border};">
                        <button type="button" class="tv-bp-btn tv-bp-cal-clear" style="height:24px;min-block-size:24px;background:${theme.bg};color:${theme.muted};border-color:${theme.border};">Clear</button>
                        <button type="button" class="tv-bp-btn tv-bp-cal-apply" style="height:24px;min-block-size:24px;background:${theme.accent};color:#fff;">Apply</button>
                    </div>
                `;

                pop.querySelectorAll('.tv-bp-cal-preset').forEach((b) => {
                    b.onclick = (e) => {
                        e.stopPropagation();
                        const pid = b.getAttribute('data-preset') || 'all';
                        this.setHistoryDateFilter(brokerKey, pid);
                    };
                });
                const prevM = pop.querySelector('.tv-bp-cal-prev');
                if (prevM) prevM.onclick = (e) => {
                    e.stopPropagation();
                    viewMonth -= 1;
                    if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
                    renderCal();
                };
                const nextM = pop.querySelector('.tv-bp-cal-next');
                if (nextM) nextM.onclick = (e) => {
                    e.stopPropagation();
                    viewMonth += 1;
                    if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
                    renderCal();
                };
                pop.querySelectorAll('.tv-bp-cal-cell').forEach((cell) => {
                    cell.onclick = (e) => {
                        e.stopPropagation();
                        const iso = cell.getAttribute('data-cal-iso');
                        if (!iso) return;
                        draftPreset = 'custom';
                        if (!draftFrom || (draftFrom && draftTo)) {
                            draftFrom = iso;
                            draftTo = '';
                        } else if (iso < draftFrom) {
                            draftTo = draftFrom;
                            draftFrom = iso;
                        } else {
                            draftTo = iso;
                        }
                        renderCal();
                    };
                });
                const clrBtn = pop.querySelector('.tv-bp-cal-clear');
                if (clrBtn) clrBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.setHistoryDateFilter(brokerKey, 'all');
                };
                const appBtn = pop.querySelector('.tv-bp-cal-apply');
                if (appBtn) appBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (!draftFrom && !draftTo) {
                        this.setHistoryDateFilter(brokerKey, 'all');
                    } else {
                        this.setHistoryDateFilter(brokerKey, draftPreset === 'custom' || !draftPreset ? 'custom' : draftPreset, draftFrom || draftTo, draftTo || draftFrom);
                    }
                };
            };

            renderCal();
            positionPop();

            this._datePopoverDocHandler = (e) => {
                if (!pop.contains(e.target) && (!anchorEl || !anchorEl.contains(e.target))) {
                    this.closeDateRangePopover();
                }
            };
            this._datePopoverKeyHandler = (e) => {
                if (e.key === 'Escape') this.closeDateRangePopover();
            };
            document.addEventListener('pointerdown', this._datePopoverDocHandler, true);
            document.addEventListener('keydown', this._datePopoverKeyHandler, true);
        }

        matchesHistoryDateFilter(item) {
            if (!this.historyFromDate && !this.historyToDate) return true;
            if (!item) return false;
            const ms = toEpochMs(item.closeTime || item.close_ts || item.lastFillTime || item.openTime || item.open_ts || item.time || item.updatedAtMs || 0);
            if (!(ms > 0)) return false;
            if (this.historyFromDate) {
                const fromMs = Date.parse(`${this.historyFromDate}T00:00:00+05:30`);
                if (Number.isFinite(fromMs) && ms < fromMs) return false;
            }
            if (this.historyToDate) {
                const toMs = Date.parse(`${this.historyToDate}T23:59:59.999+05:30`);
                if (Number.isFinite(toMs) && ms > toMs) return false;
            }
            return true;
        }

        getCampaignOrderLegs(item) {
            if (!item || typeof item !== 'object') return [];
            if (Array.isArray(item.orderLegs) && item.orderLegs.length > 0) return item.orderLegs;
            const raw = Array.isArray(item.legs) ? item.legs : [];
            if (!raw.length) return [];
            const paMod = window.TVPropAudit;
            if (paMod && typeof paMod.aggregateOrderLegs === 'function') {
                return paMod.aggregateOrderLegs(raw);
            }
            return raw;
        }

        getPairedHistoryRows(brokerKey, snap) {
            if (!snap || !Array.isArray(snap.history) || !snap.history.length) return null;
            const paMod = window.TVPropAudit;
            if (!paMod || typeof paMod.buildPairedTradeHistory !== 'function') return null;
            if (brokerKey === 'fyers') {
                const posArr = snap.positions || [];
                const chgArr = snap.historyCharges || [];
                const revMode = this.reversalMode || 'keep_flip';
                const c = this._fyersPairedCache;
                if (c && c.hRef === snap.history && c.hLen === snap.history.length && c.pRef === posArr && c.pLen === posArr.length && c.cRef === chgArr && c.cLen === chgArr.length && c.rev === revMode) {
                    return c.rows;
                }
                const estimateCampaignCharges = (window.FyersAPI && typeof window.FyersAPI.estimateCampaignCharges === 'function')
                    ? (cmp) => window.FyersAPI.estimateCampaignCharges(cmp)
                    : null;
                const list = paMod.buildPairedTradeHistory(snap.history, posArr, {
                    mode: 'zero_to_zero',
                    reversalMode: revMode,
                    estimateCampaignCharges
                });
                if (window.FyersAPI && typeof window.FyersAPI.calibrateCampaignsToOfficialCharges === 'function') {
                    window.FyersAPI.calibrateCampaignsToOfficialCharges(list, chgArr);
                }
                this._fyersPairedCache = {
                    hRef: snap.history,
                    hLen: snap.history.length,
                    pRef: posArr,
                    pLen: posArr.length,
                    cRef: chgArr,
                    cLen: chgArr.length,
                    rev: revMode,
                    rows: list
                };
                return list;
            }
            const posArr = snap.positions || [];
            const firstRef = snap.history[0] || null;
            const mc = this._mt5PairedCache;
            if (mc && mc.broker === brokerKey && mc.hRef === snap.history && mc.firstRef === firstRef && mc.hLen === snap.history.length && mc.pRef === posArr && mc.pLen === posArr.length) {
                return mc.rows;
            }
            const mt5Rows = paMod.buildPairedTradeHistory(snap.history, posArr, {
                includeOpenLots: false,
                estimateCharges: null
            });
            this._mt5PairedCache = {
                broker: brokerKey,
                hRef: snap.history,
                firstRef,
                hLen: snap.history.length,
                pRef: posArr,
                pLen: posArr.length,
                rows: mt5Rows
            };
            return mt5Rows;
        }

        renderFyersSyncBannerHtml(snap, theme) {
            const hm = (snap && snap.historyMeta) || {};
            const ss = (hm && hm.syncState) || {};
            const sh = (hm && hm.syncHealth) || {};
            const errCnt = Number(sh.failedCount || 0) + Number(sh.partialCount || 0);
            const issues = Array.isArray(sh.issues) ? sh.issues : [];
            const isPaused = Boolean(ss.paused || ss.userPaused);
            const showActive = Boolean(hm.loading || hm.reportsLoading || ss.active || ss.userPaused);
            const showIssues = Boolean(!showActive && errCnt > 0 && issues.length > 0);
            const showMatrix = Boolean(this.fyersSyncMatrixOpen && Array.isArray(sh.fys) && sh.fys.length > 0);
            const show = showActive || showIssues || showMatrix;
            const pct = Math.max(2, Math.min(100, Math.round(Number(ss.pct || (hm.loading || hm.reportsLoading ? 8 : 0)))));
            const lbl = hm.syncProgress || ss.label || (hm.reportsLoading ? 'Syncing P&L & Ledger…' : (hm.loading ? 'Syncing FYERS history…' : ''));
            const barCol = isPaused ? '#f59e0b' : theme.accent;
            const pausedFlag = ss.userPaused ? '1' : '0';
            const busyFlag = (hm.loading || hm.reportsLoading) ? '1' : '0';
            const matrixSig = showMatrix
                ? `${sh.verifiedCount}:${sh.failedCount}:${sh.partialCount}:${sh.pendingCount}:${sh.totalCells}:${this.fyersSyncMatrixOnlyErrors ? 1 : 0}:${busyFlag}`
                : '0';
            const bannerMode = `${show ? 1 : 0}:${showActive ? 1 : 0}:${pausedFlag}:${showIssues ? 1 : 0}:${matrixSig}`;
            const actBtn = ss.userPaused
                ? `<button type="button" class="tv-bp-btn tv-bp-fy-sync-resume" style="height:20px;min-block-size:20px;padding:0 8px;font-size:10px;background:${theme.accent};color:#fff;">▶ Resume</button>`
                : `<button type="button" class="tv-bp-btn tv-bp-fy-sync-pause" style="height:20px;min-block-size:20px;padding:0 8px;font-size:10px;background:${theme.bg};color:${theme.text};border-color:${theme.border};">⏸ Pause</button>`;

            const issueBannerHtml = showIssues ? (() => {
                const top = issues[0];
                const topMsg = `${top.fyKey} ${top.endpoint}${top.httpStatus ? ` (HTTP ${top.httpStatus})` : ''}${top.error ? `: ${top.error}` : ''}`;
                return `
                    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                        <span style="display:inline-flex;align-items:center;gap:6px;color:#d97706;font-weight:600;min-width:0;">
                            ${BP_SVG.warn}
                            <span>Incomplete sync (${errCnt} failed · ${Number(sh.verifiedCount || 0)}/${Number(sh.totalCells || 0)} verified HTTP 200) — ${escHtml(topMsg)}</span>
                        </span>
                        <span style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0;flex-wrap:wrap;">
                            <button type="button" class="tv-bp-btn tv-bp-fy-retry-missing" style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;background:#d97706;color:#fff;" title="Fetch ONLY failed/missing endpoints (already-verified FYs use 0 API calls)">${BP_SVG.sync}<span>Retry Missing</span></button>
                            <button type="button" class="tv-bp-btn tv-bp-fy-mark-all-synced" style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;background:rgba(8,153,129,0.12);color:#089981;border-color:rgba(8,153,129,0.38);font-weight:700;" title="Manually verify &amp; mark all un-retriable error cells as synced">${BP_SVG.check}<span>Mark Errors Synced</span></button>
                            <button type="button" class="tv-bp-btn tv-bp-fy-inspect-sync" style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;background:${theme.bg};color:${theme.text};border-color:${theme.border};" title="Inspect per-FY HTTP 200 verification status">${showMatrix ? 'Hide Status' : 'Inspect'}</button>
                        </span>
                    </div>
                `;
            })() : '';

            const matrixHtml = showMatrix ? (() => {
                const fmtCell = (c, label, fyKey, epKey) => {
                    if (!c) {
                        return `<button type="button" class="tv-bp-btn tv-bp-fy-mark-cell-synced" data-fy="${escHtml(fyKey)}" data-ep="${escHtml(epKey)}" style="height:20px;min-block-size:20px;padding:0 6px;font-size:10px;background:transparent;color:${theme.muted};border-color:${theme.border};" title="Pending — click to manually mark verified/synced">Pending</button>`;
                    }
                    if (c.status === 'verified') {
                        const tsStr = c.verifiedAt ? new Date(c.verifiedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : '';
                        const tag = c.autoZeroSkipped ? 'Zero' : (c.manualVerified ? 'Man' : String(c.httpStatus || 200));
                        const tipTxt = c.autoZeroSkipped
                            ? `${label} skipped (all FY Trades/Orders/Charges/Ledger are 0)${tsStr ? ` @ ${tsStr} IST` : ''}`
                            : (c.manualVerified ? `${label} manually marked verified/synced${tsStr ? ` @ ${tsStr} IST` : ''}` : `${label} verified HTTP ${c.httpStatus || 200}${tsStr ? ` @ ${tsStr} IST` : ''}`);
                        return `<span class="tv-bp-pill" style="background:rgba(8,153,129,0.12);color:#089981;font-size:10px;font-weight:700;" title="${escHtml(tipTxt)}">${BP_SVG.check} ${escHtml(tag)} · ${Number(c.rowCount || 0)}</span>`;
                    }
                    if (c.status === 'failed' || c.status === 'partial' || c.status === 'truncated') {
                        const badgeTxt = c.status === 'truncated' ? 'Trunc' : (c.httpStatus ? `HTTP ${c.httpStatus}` : 'Err');
                        return `<button type="button" class="tv-bp-pill tv-bp-fy-mark-cell-synced" data-fy="${escHtml(fyKey)}" data-ep="${escHtml(epKey)}" style="border:1px solid rgba(242,54,69,0.35);background:rgba(242,54,69,0.12);color:#f23645;font-size:10px;font-weight:700;cursor:pointer;" title="${escHtml(c.error || c.status)} · Click to mark synced">${BP_SVG.warn} ${badgeTxt} ✓</button>`;
                    }
                    return `<button type="button" class="tv-bp-btn tv-bp-fy-mark-cell-synced" data-fy="${escHtml(fyKey)}" data-ep="${escHtml(epKey)}" style="height:20px;min-block-size:20px;padding:0 6px;font-size:10px;background:transparent;color:${theme.muted};border-color:${theme.border};" title="Click to manually mark verified/synced">Pending</button>`;
                };
                const isRowIssue = (r) => ['trades', 'orders', 'realised', 'charges', 'ledger'].some((ep) => {
                    const st = r && r[ep] && r[ep].status;
                    return st === 'failed' || st === 'partial' || st === 'truncated';
                });
                const errRows = sh.fys.filter(isRowIssue);
                const onlyErr = Boolean(this.fyersSyncMatrixOnlyErrors && errRows.length > 0);
                const visibleFys = onlyErr ? errRows : sh.fys;
                const epLabel = { trades: 'Trades', orders: 'Orders', realised: 'Realised P&L', charges: 'Charges', ledger: 'Ledger' };
                const errListHtml = issues.length > 0 ? `
                    <div class="tv-bp-fy-sync-err-list" style="border-bottom:1px solid ${theme.border};background:rgba(242,54,69,0.06);">
                        ${issues.map((it) => `
                            <div class="tv-bp-fy-sync-err-item" style="justify-content:space-between;">
                                <span style="display:inline-flex;align-items:baseline;gap:6px;flex-wrap:wrap;min-width:0;">
                                    <span style="font-weight:700;color:#f23645;flex-shrink:0;">${escHtml(it.fyKey)} · ${escHtml(epLabel[it.endpoint] || it.endpoint)}${it.httpStatus ? ` (HTTP ${it.httpStatus})` : ''}</span>
                                    <span style="color:${theme.text};word-break:break-word;">— ${escHtml(it.error || it.status || 'Failed')}</span>
                                </span>
                                <button type="button" class="tv-bp-btn tv-bp-fy-mark-cell-synced" data-fy="${escHtml(it.fyKey)}" data-ep="${escHtml(it.endpoint)}" style="height:19px;min-block-size:19px;padding:0 6px;font-size:10px;background:rgba(8,153,129,0.12);color:#089981;border-color:rgba(8,153,129,0.35);flex-shrink:0;" title="Manually verify &amp; mark this cell as synced">${BP_SVG.check}<span>Mark Synced</span></button>
                            </div>
                        `).join('')}
                    </div>
                ` : '';
                return `
                    <div class="tv-bp-fy-sync-matrix" style="margin-top:4px;padding-top:6px;border-top:1px solid ${theme.border};display:flex;flex-direction:column;gap:6px;min-width:0;">
                        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                            <span style="font-size:11px;font-weight:700;color:${theme.text};">FYERS Cache &amp; HTTP 200 Verification Ledger (${Number(sh.verifiedCount || 0)}/${Number(sh.totalCells || 0)} cells verified)</span>
                            <span style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:5px;">
                                ${errRows.length > 0 ? `
                                    <span class="tv-bp-seg" style="border:1px solid ${theme.border};background:${theme.bg};">
                                        <button type="button" class="tv-bp-btn tv-bp-fy-matrix-filter" data-fy-filter="all" style="height:20px!important;min-block-size:20px!important;font-size:10px;${!onlyErr ? `background:${theme.text};color:${theme.bg};` : `background:transparent;color:${theme.text};`}">All (${sh.fys.length})</button>
                                        <button type="button" class="tv-bp-btn tv-bp-fy-matrix-filter" data-fy-filter="errors" style="height:20px!important;min-block-size:20px!important;font-size:10px;${onlyErr ? `background:#f23645;color:#fff;` : `background:transparent;color:#f23645;`}">Errors (${errCnt})</button>
                                    </span>
                                ` : ''}
                                ${errCnt > 0 ? `<button type="button" class="tv-bp-btn tv-bp-fy-mark-all-synced" style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;background:rgba(8,153,129,0.12);color:#089981;border-color:rgba(8,153,129,0.38);font-weight:700;" title="Manually verify &amp; mark all error cells as synced">${BP_SVG.check}<span>Mark Errors Synced</span></button>` : ''}
                                ${errCnt > 0 || Number(sh.pendingCount || 0) > 0 ? `<button type="button" class="tv-bp-btn tv-bp-fy-retry-missing" ${hm.loading || hm.reportsLoading ? 'disabled' : ''} style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;background:${theme.accent};color:#fff;">${BP_SVG.sync}<span>Retry Missing Only</span></button>` : ''}
                                <button type="button" class="tv-bp-btn tv-bp-fy-force-verify" ${hm.loading || hm.reportsLoading ? 'disabled' : ''} style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;background:${theme.bg};color:${theme.text};border-color:${theme.border};" title="Force full HTTP 200 re-check across all FYs &amp; overwrite stale cache">${BP_SVG.sync}<span>Re-Verify All</span></button>
                                <button type="button" class="tv-bp-btn tv-bp-fy-inspect-sync" style="height:22px;min-block-size:22px;width:22px;padding:0;background:${theme.bg};color:${theme.muted};border-color:${theme.border};" title="Close verification matrix">${BP_SVG.close}</button>
                            </span>
                        </div>
                        <div class="tv-bp-fy-sync-scroll" style="border:1px solid ${theme.border};border-radius:6px;background:${theme.bg};">
                            ${errListHtml}
                            <table>
                                <thead><tr style="color:${theme.muted};text-align:left;border-bottom:1px solid ${theme.border};">
                                    <th style="padding:5px 8px;background:${theme.subBg};">FY</th><th style="padding:5px 8px;background:${theme.subBg};">Trades</th><th style="padding:5px 8px;background:${theme.subBg};">Orders</th><th style="padding:5px 8px;background:${theme.subBg};">Realised P&amp;L</th><th style="padding:5px 8px;background:${theme.subBg};">Charges</th><th style="padding:5px 8px;background:${theme.subBg};">Ledger</th>
                                </tr></thead>
                                <tbody>
                                    ${visibleFys.map((f) => `
                                        <tr style="border-bottom:1px solid ${theme.border};">
                                            <td style="padding:4px 8px;font-weight:700;">${escHtml(f.fyKey)}</td>
                                            <td style="padding:4px 8px;">${fmtCell(f.trades, 'Trades', f.fyKey, 'trades')}</td>
                                            <td style="padding:4px 8px;">${fmtCell(f.orders, 'Orders', f.fyKey, 'orders')}</td>
                                            <td style="padding:4px 8px;">${fmtCell(f.realised, 'Realised P&L', f.fyKey, 'realised')}</td>
                                            <td style="padding:4px 8px;">${fmtCell(f.charges, 'Charges', f.fyKey, 'charges')}</td>
                                            <td style="padding:4px 8px;">${fmtCell(f.ledger, 'Ledger', f.fyKey, 'ledger')}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </div>
                `;
            })() : '';

            return `
                <div class="tv-bp-fy-sync-banner" data-banner-mode="${escHtml(bannerMode)}" style="display:${show ? 'flex' : 'none'};flex-direction:column;gap:4px;padding:5px 14px 6px;background:${theme.subBg};border-top:1px solid ${theme.border};font-size:11px;width:100%;max-width:100%;box-sizing:border-box;">
                    ${showActive ? `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;">
                            <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${isPaused ? '#d97706' : theme.text};font-weight:600;">
                                <span class="tv-bp-fy-sync-dot" style="width:7px;height:7px;border-radius:50%;background:${barCol};flex-shrink:0;"></span>
                                <span class="tv-bp-fy-sync-lbl" style="overflow:hidden;text-overflow:ellipsis;">${escHtml(lbl)}</span>
                            </span>
                            <span style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">
                                <span class="tv-bp-fy-sync-pct" style="font-size:10.5px;color:${theme.muted};font-variant-numeric:tabular-nums;">${pct}%</span>
                                ${actBtn}
                            </span>
                        </div>
                        <div style="height:3px;width:100%;border-radius:99px;background:${theme.border};overflow:hidden;">
                            <div class="tv-bp-fy-sync-bar" style="height:100%;width:${pct}%;background:${barCol};transition:width 0.25s ease;"></div>
                        </div>
                    ` : issueBannerHtml}
                    ${matrixHtml}
                </div>
            `;
        }

        patchFyersSyncProgress(slot, snap) {
            if (!slot || !snap) return;
            const banner = slot.querySelector('.tv-bp-fy-sync-banner');
            if (!banner) return;
            const tmp = document.createElement('div');
            tmp.innerHTML = this.renderFyersSyncBannerHtml(snap, this.getTheme());
            const next = tmp.firstElementChild;
            if (!next) return;
            const prevMode = banner.getAttribute('data-banner-mode');
            const nextMode = next.getAttribute('data-banner-mode');
            if (prevMode && nextMode && prevMode === nextMode) {
                const lblA = banner.querySelector('.tv-bp-fy-sync-lbl');
                const lblB = next.querySelector('.tv-bp-fy-sync-lbl');
                if (lblA && lblB) lblA.textContent = lblB.textContent;
                if (lblA && lblA.parentElement && lblB && lblB.parentElement) lblA.parentElement.style.color = lblB.parentElement.style.color;
                const dotA = banner.querySelector('.tv-bp-fy-sync-dot');
                const dotB = next.querySelector('.tv-bp-fy-sync-dot');
                if (dotA && dotB) dotA.style.background = dotB.style.background;
                const pctA = banner.querySelector('.tv-bp-fy-sync-pct');
                const pctB = next.querySelector('.tv-bp-fy-sync-pct');
                if (pctA && pctB) pctA.textContent = pctB.textContent;
                const barA = banner.querySelector('.tv-bp-fy-sync-bar');
                const barB = next.querySelector('.tv-bp-fy-sync-bar');
                if (barA && barB) {
                    barA.style.width = barB.style.width;
                    barA.style.background = barB.style.background;
                }
                return;
            }
            const oldScroll = banner.querySelector('.tv-bp-fy-sync-scroll');
            const savedTop = oldScroll ? oldScroll.scrollTop : Number(slot._tvMatrixScrollTop || 0);
            const savedLeft = oldScroll ? oldScroll.scrollLeft : Number(slot._tvMatrixScrollLeft || 0);
            banner.replaceWith(next);
            const newScroll = next.querySelector('.tv-bp-fy-sync-scroll');
            if (newScroll) {
                if (savedTop > 0) newScroll.scrollTop = savedTop;
                if (savedLeft > 0) newScroll.scrollLeft = savedLeft;
                newScroll.addEventListener('scroll', () => {
                    slot._tvMatrixScrollTop = newScroll.scrollTop;
                    slot._tvMatrixScrollLeft = newScroll.scrollLeft;
                }, { passive: true });
            }
            this.structSigByBroker.set('fyers', this.computeStructureSignature('fyers', snap, this.subTabs.fyers || 'positions'));
        }

        getFyersOrderStatusBucket(o) {
            if (!o) return 'other';
            const code = Number(o.statusCode || 0);
            if (code === 2) return 'executed';
            if (code === 5) return 'rejected';
            if (code === 1 || code === 7) return 'cancelled';
            if (code === 4 || code === 6) return 'pending';
            const s = String(o.status || '').toLowerCase();
            if (s.includes('exec') || s.includes('fill') || s.includes('complete') || s.includes('trad')) return 'executed';
            if (s.includes('rej')) return 'rejected';
            if (s.includes('cancel')) return 'cancelled';
            if (s.includes('pend') || s.includes('transit') || s.includes('work') || s.includes('open')) return 'pending';
            return 'other';
        }

        matchesFyersOrderStatus(o, selectedSet) {
            if (!(selectedSet instanceof Set)) return true;
            if (selectedSet.size === 0) return false;
            return selectedSet.has(this.getFyersOrderStatusBucket(o));
        }

        renderFyersOrderStatusFilterHtml(baseList, selectedSet, scopeName, theme, actBtnStyle, defBtnStyle, segBorder) {
            const counts = { executed: 0, rejected: 0, cancelled: 0, pending: 0, other: 0 };
            (baseList || []).forEach((o) => {
                const k = this.getFyersOrderStatusBucket(o);
                counts[k] = (counts[k] || 0) + 1;
            });
            const sel = selectedSet instanceof Set ? selectedSet : null;
            const total = (baseList || []).length;
            const defs = [
                { key: 'executed', label: 'Executed', always: true },
                { key: 'rejected', label: 'Rejected', always: true },
                { key: 'cancelled', label: 'Cancelled', always: true },
                { key: 'pending', label: 'Pending', always: false },
                { key: 'other', label: 'Other', always: false }
            ].filter((d) => d.always || counts[d.key] > 0 || (sel && sel.has(d.key)));
            const allOn = sel === null;
            const allBtn = `<button type="button" class="tv-bp-btn tv-bp-ord-status-all" data-scope="${scopeName}" style="${allOn ? actBtnStyle : defBtnStyle}" title="Show all order statuses">All (${total})</button>`;
            const pillBtns = defs.map((d) => {
                const isOn = sel !== null && sel.has(d.key);
                return `<button type="button" class="tv-bp-btn tv-bp-ord-status-btn" data-scope="${scopeName}" data-status="${d.key}" aria-pressed="${isOn ? 'true' : 'false'}" style="${isOn ? actBtnStyle : defBtnStyle}" title="Toggle ${d.label} orders (multi-select)">${d.label} (${counts[d.key] || 0})</button>`;
            }).join('');
            return `<span class="tv-bp-seg tv-bp-ord-status-seg" style="${segBorder}">${allBtn}${pillBtns}</span>`;
        }

        renderSubBarHtml(brokerKey, snap, activeSub, theme) {
            const flt = (brokerKey === 'mt5' && window.TVFleetMirror && typeof window.TVFleetMirror.getDiscoveryState === 'function')
                ? window.TVFleetMirror.getDiscoveryState()
                : null;
            const fltPending = (flt && flt.counts && flt.counts.pending) || 0;
            const fltDiff = (flt && flt.counts && flt.counts.diff) || 0;
            const fltLabel = fltDiff > 0
                ? `Fleet (⚠ ${fltDiff})`
                : `Fleet (${fltPending})`;
            const propEval = this.getPropEvaluation(brokerKey, snap);
            const paperIsFyers = brokerKey === 'paper' && (snap.paperUiStyle === 'fyers' || snap.executionMode === 'fyers');
            const tabs = brokerKey === 'mt5'
                ? [
                    { id: 'positions', label: `Positions (${snap.positions.length})` },
                    { id: 'orders', label: `Orders (${snap.orders.length})` },
                    { id: 'fleet', label: fltLabel, hasAlert: fltDiff > 0 },
                    { id: 'all_accounts', label: `All Accounts (${snap.accounts.length})` },
                    ...(propEval ? [{ id: 'prop_rules', label: 'Rules Audit', hasAlert: propEval.overall === 'critical' || propEval.overall === 'breached' }] : []),
                    { id: 'history', label: `History (${snap.history.length})` },
                    { id: 'bulk_ledger', label: `Bulk (${(window.TVBulkOrderLedger && window.TVBulkOrderLedger.getSnapshot) ? window.TVBulkOrderLedger.getSnapshot().count : 0})`, hasAlert: Boolean(window.TVBulkOrderLedger && window.TVBulkOrderLedger.getActiveCloseRecord && window.TVBulkOrderLedger.getActiveCloseRecord()) },
                    { id: 'pnl', label: 'P&L' },
                    { id: 'ledger', label: 'Ledger' },
                    { id: 'activity', label: 'Activity' }
                ]
                : (brokerKey === 'paper'
                    ? (() => {
                        const otherOv = snap.activeOverview;
                        const otherAccCnt = otherOv ? Number(otherOv.otherActiveCount || 0) : 0;
                        const allAccTip = (otherOv && otherOv.otherSummaryText)
                            ? `Active trades in other Paper accounts/ledgers: ${otherOv.otherSummaryText}`
                            : 'View all Paper accounts and active positions/orders';
                        return paperIsFyers
                            ? [
                                { id: 'positions', label: `Positions (${snap.positions.length})` },
                                { id: 'orders', label: `Orders (${snap.orders.length})`, tip: "Pending working Limit/Stop orders — toggle \"All Orders\" inside for today's executed orders" },
                                { id: 'trades', label: `Trades (${(snap.trades || []).length})`, tip: "Today's individual execution fills (/tradebook)" },
                                { id: 'all_accounts', label: `Accounts (${snap.accounts.length})`, hasAlert: otherAccCnt > 0, tip: allAccTip },
                                { id: 'history', label: `History (${snap.totalHistoryCount || snap.history.length})` },
                                { id: 'bulk_ledger', label: `Bulk (${(window.TVBulkOrderLedger && window.TVBulkOrderLedger.getSnapshot) ? window.TVBulkOrderLedger.getSnapshot().count : 0})` },
                                { id: 'pnl', label: 'P&L' },
                                { id: 'ledger', label: 'Ledger' },
                                { id: 'activity', label: 'Activity' }
                            ]
                            : [
                                { id: 'positions', label: `Positions (${snap.positions.length})` },
                                { id: 'orders', label: `Orders (${snap.orders.length})` },
                                { id: 'all_accounts', label: `All Accounts (${snap.accounts.length})`, hasAlert: otherAccCnt > 0, tip: allAccTip },
                                { id: 'history', label: `History (${snap.totalHistoryCount || snap.history.length})` },
                                { id: 'bulk_ledger', label: `Bulk (${(window.TVBulkOrderLedger && window.TVBulkOrderLedger.getSnapshot) ? window.TVBulkOrderLedger.getSnapshot().count : 0})` },
                                { id: 'pnl', label: 'P&L' },
                                { id: 'ledger', label: 'Ledger' },
                                { id: 'activity', label: 'Activity' }
                            ];
                    })()
                    : [
                        { id: 'positions', label: `Positions (${snap.positions.length})`, tip: "Today's open & squared-off net positions (/positions)" },
                        { id: 'orders', label: `Orders (${snap.orders.length})`, tip: "Pending Limit/Stop orders (/orders) — toggle \"Show All Today's Orders\" inside to include filled/cancelled" },
                        { id: 'trades', label: `Trades (${(snap.trades || []).length})`, tip: "Today's individual execution fills (/tradebook) — a single order may split into multiple fills" },
                        { id: 'holdings', label: `Holdings (${(snap.holdings || []).length})` },
                        { id: 'history', label: `History (${snap.history ? snap.history.length : (snap.historyTrades || []).length})` },
                        { id: 'pnl', label: 'P&L' },
                        { id: 'ledger', label: `Ledger${(snap.historyLedger && snap.historyLedger.length) ? ` (${snap.historyLedger.length})` : ''}` },
                        { id: 'all_accounts', label: `Accounts (${snap.accounts.length})` },
                        { id: 'activity', label: 'Activity' }
                    ]);

            const tabsHtml = tabs.map((t) => {
                const isAct = t.id === activeSub;
                const alertStyle = (!isAct && t.hasAlert)
                    ? 'background:rgba(245,158,11,0.16);color:#d97706;border:1px solid rgba(245,158,11,0.45);'
                    : `background:${isAct ? (theme.isDark ? theme.accent : '#131722') : theme.pillBg};color:${isAct ? '#ffffff' : theme.text};`;
                return `<button type="button" class="tv-bp-subtab" data-subtab="${t.id}"${t.tip ? ` title="${escHtml(t.tip)}"` : ''} style="${alertStyle}">${this.getSubTabIconSvg(t.id)}<span>${escHtml(t.label)}</span></button>`;
            }).join('');
            const activeTabObj = tabs.find((t) => t.id === activeSub) || tabs[0];
            const mobQuickTabs = tabs
                .filter((t) => t.id !== activeSub && ((t.id === 'positions' || t.id === 'orders' || t.id === 'history' || t.id === 'pnl') && (/\(\d+/.test(t.label) || t.id === 'pnl')))
                .slice(0, 2);
            const mobQuickHtml = mobQuickTabs.map((t) => (
                `<button type="button" class="tv-bp-btn tv-bp-mob-qtab" data-subtab="${t.id}" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};">${this.getSubTabIconSvg(t.id)}<span>${escHtml(t.label)}</span></button>`
            )).join('');
            const mobSubRowHtml = `
                <div class="tv-bp-mob-sub-row">
                    <button type="button" class="tv-bp-btn tv-bp-mob-sub-trigger" aria-expanded="${this.mobileSubtabsOpen ? 'true' : 'false'}" style="background:${theme.isDark ? theme.accent : '#131722'};color:#fff;border-color:transparent;">
                        ${activeTabObj ? this.getSubTabIconSvg(activeTabObj.id) : ''}
                        <span>${escHtml(activeTabObj ? activeTabObj.label : 'Views')}</span>
                        ${this.mobileSubtabsOpen ? BP_SVG.chevDown : BP_SVG.chevRight}
                    </button>
                    ${mobQuickHtml}
                </div>
            `;

            let historyControlsHtml = '';
            let filterSyncBadgeHtml = '';
            let syncDedicatedRowHtml = '';
            const clearHlBtnHtml = this._histChartHighlightIds.length > 0
                ? `<button type="button" class="tv-bp-btn tv-bp-hist-clear-hl" style="background:rgba(242,54,69,0.10);color:#f23645;border-color:rgba(242,54,69,0.35);" title="Remove trade highlight from chart">${BP_SVG.close}<span>Clear Mark</span></button>`
                : '';
            const actBtnStyle = `background:${theme.isDark ? theme.accent : '#131722'};color:#fff;border-color:transparent;`;
            const defBtnStyle = `background:${theme.bg};color:${theme.text};border-color:${theme.border};`;
            const segBorder = `border:1px solid ${theme.border};`;
            const isFyersHist = brokerKey === 'fyers';
            const buildDateFilterHtml = () => {
                const dateActive = Boolean(this.historyRangePreset !== 'all' || this.historyFromDate || this.historyToDate);
                const lbl = this.getHistoryDateButtonLabel();
                return `<button type="button" class="tv-bp-btn tv-bp-date-trigger" style="${dateActive ? `background:${theme.isDark ? 'rgba(41,98,255,0.22)' : 'rgba(41,98,255,0.10)'};color:${theme.accent};border-color:${theme.accent};` : defBtnStyle}" title="Filter by Date Range">${BP_SVG.cal}<span>${escHtml(lbl)}</span>${BP_SVG.chevDown}</button>`;
            };
            if (activeSub === 'history' && brokerKey === 'mt5') {
                const pairedAll = this.getPairedHistoryRows('mt5', snap);
                const tradeOnlyCount = pairedAll ? pairedAll.filter((r) => r.kind === 'trade').length : snap.history.length;
                const usePaired = this.historyViewMode !== 'raw';
                historyControlsHtml = `
                    ${pairedAll ? `
                        <span class="tv-bp-seg" style="${segBorder}">
                            <button type="button" class="tv-bp-btn tv-bp-hist-mode" data-mode="paired" style="${usePaired ? actBtnStyle : defBtnStyle}">Paired (${tradeOnlyCount})</button>
                            <button type="button" class="tv-bp-btn tv-bp-hist-mode" data-mode="raw" style="${!usePaired ? actBtnStyle : defBtnStyle}">Raw (${snap.history.length})</button>
                        </span>
                    ` : ''}
                    ${buildDateFilterHtml()}
                    ${clearHlBtnHtml}
                    <button type="button" class="tv-bp-btn tv-bp-hist-tz tv-bp-hist-tz-mob" title="Switch History Timezone (IST / Server / UTC)" style="${defBtnStyle}"><span>${escHtml(this.getHistoryTzLabel(snap))}</span>${BP_SVG.sync}</button>
                    <button type="button" class="tv-bp-btn tv-bp-load-history" style="${defBtnStyle}" title="Sync latest deals from MT5">${BP_SVG.sync}<span>Sync</span></button>
                `;
            } else if ((activeSub === 'history' || activeSub === 'ledger' || activeSub === 'pnl') && brokerKey === 'paper' && !snap.isArchivedReadOnly && window.PaperTrading && typeof window.PaperTrading.queryHistoryPaged === 'function') {
                const targetId = snap.targetAccount ? String(snap.targetAccount.id) : 'paper_default';
                const pScope = snap.paperScope || 'main';
                const isLed = activeSub === 'ledger';
                const isPnl = activeSub === 'pnl';
                const pageIdx = isLed ? (this.paperLedgerPage || 0) : (isPnl ? 0 : (this.paperHistoryPage || 0));
                const isTempAcc = String(targetId || '').startsWith('paper_temp_');
                const isTempPnl = isPnl && isTempAcc;
                const isFilteredTemp = !isLed && !isPnl && isTempAcc && Boolean(this.historyFromDate || this.historyToDate || (this.selectedSymbols && this.selectedSymbols.size > 0) || (this.symbolFilter && this.symbolFilter.trim()));
                const pageSz = isPnl ? 400 : 100;
                const cacheObj = isLed ? this.paperPagedLedger : this.paperPagedHistory;
                const wantKey = `${targetId}::${pScope}::${pageIdx}`;
                const needLargerPage = isPnl && !isTempPnl && cacheObj && Number(cacheObj.pageSize || 100) < pageSz && Number(cacheObj.totalCount || 0) > (cacheObj.items || []).length;
                if (!isTempPnl && !isFilteredTemp && (!cacheObj || cacheObj.key !== wantKey || needLargerPage)) {
                    const loadKey = `${activeSub}::${wantKey}::${pageSz}`;
                    const isStaleBlocked = Boolean(this._paperPageBlocked && this._paperPageBlocked.key === loadKey && (Date.now() - this._paperPageBlocked.at) < 2000);
                    if (this._paperPageLoadingKey !== loadKey && !isStaleBlocked) {
                        this._paperPageLoadingKey = loadKey;
                        const fn = isLed ? window.PaperTrading.queryLedgerPaged : window.PaperTrading.queryHistoryPaged;
                        fn.call(window.PaperTrading, pageIdx, pageSz, targetId, pScope).then((res) => {
                            if (this._paperPageLoadingKey === loadKey) this._paperPageLoadingKey = null;
                            const safeRes = (res && typeof res === 'object') ? res : { totalCount: 0, items: [], page: pageIdx, pageSize: pageSz };
                            const normRes = { ...safeRes, key: wantKey, pageSize: Math.max(1, Number(safeRes.pageSize || pageSz)) };
                            if (isLed) this.paperPagedLedger = normRes; else this.paperPagedHistory = normRes;
                            const expectTotal = Math.max(Number(snap.totalHistoryCount || 0), Number(normRes.totalCount || 0));
                            const stillShort = !isLed && pageIdx === 0 && (Number(normRes.totalCount || 0) < expectTotal || (normRes.items || []).length < Math.min(Number(normRes.totalCount || 0), normRes.pageSize));
                            this._paperPageBlocked = stillShort ? { key: loadKey, at: Date.now() } : ((this._paperPageBlocked && this._paperPageBlocked.key === loadKey) ? null : this._paperPageBlocked);
                            if (this.subTabs.paper === activeSub) this.renderOrPatch('paper', true);
                        }).catch(() => {
                            if (this._paperPageLoadingKey === loadKey) this._paperPageLoadingKey = null;
                            this._paperPageBlocked = { key: loadKey, at: Date.now() };
                        });
                    }
                }
                if (isPnl) {
                    const grans = [
                        { id: 'day', label: 'Day' },
                        { id: 'week', label: 'Week' },
                        { id: 'month', label: 'Month' },
                        { id: 'year', label: 'Year' }
                    ];
                    const granBtns = grans.map((g) => {
                        const on = this.pnlGranularity === g.id;
                        return `<button type="button" class="tv-bp-btn tv-bp-pnl-gran" data-gran="${g.id}" style="${on ? actBtnStyle : defBtnStyle}">${g.label}</button>`;
                    }).join('');
                    historyControlsHtml = `
                        <span class="tv-bp-seg" style="${segBorder}">${granBtns}</span>
                        ${buildDateFilterHtml()}
                        ${clearHlBtnHtml}
                        <button type="button" class="tv-bp-btn tv-bp-hist-tz tv-bp-hist-tz-mob" title="Switch P&L Timezone (IST / Server / UTC)" style="${defBtnStyle}"><span>${escHtml(this.getHistoryTzLabel(snap))}</span>${BP_SVG.sync}</button>
                    `;
                } else {
                    const tot = cacheObj ? Number(cacheObj.totalCount || 0) : Number(snap.totalHistoryCount || 0);
                    const maxPg = Math.max(0, Math.ceil(tot / 100) - 1);
                    const pairedAll = !isLed ? this.getPairedHistoryRows('paper', snap) : null;
                    const pairedCnt = pairedAll ? pairedAll.filter((r) => r.kind === 'trade').length : snap.history.length;
                    const isOrdersMode = !isLed && paperIsFyers && this.fyersHistoryMode === 'orders';
                    const usePaired = !isLed && !isOrdersMode && Boolean(pairedAll) && this.historyViewMode !== 'raw';
                    const useRaw = !isLed && !isOrdersMode && !usePaired;
                    const histOrdStatusHtml = (isOrdersMode && paperIsFyers)
                        ? this.renderFyersOrderStatusFilterHtml((snap.historyOrders || []).filter((o) => this.matchesSymbolFilter(o.symbol) && this.matchesHistoryDateFilter(o)), this.fyersHistOrderStatuses, 'hist', theme, actBtnStyle, defBtnStyle, segBorder)
                        : '';
                    const viewToggleHtml = (!isLed && (pairedAll || paperIsFyers))
                        ? `<span class="tv-bp-seg" style="${segBorder}">
                               ${pairedAll ? `<button type="button" class="tv-bp-btn ${paperIsFyers ? 'tv-bp-fyers-hist-mode' : 'tv-bp-hist-mode'}" data-mode="paired" style="${usePaired ? actBtnStyle : defBtnStyle}">Paired (${pairedCnt})</button>` : ''}
                               <button type="button" class="tv-bp-btn ${paperIsFyers ? 'tv-bp-fyers-hist-mode' : 'tv-bp-hist-mode'}" data-mode="raw" style="${useRaw ? actBtnStyle : defBtnStyle}">Raw (${snap.history.length})</button>
                               ${paperIsFyers ? `<button type="button" class="tv-bp-btn tv-bp-fyers-hist-mode" data-mode="orders" style="${isOrdersMode ? actBtnStyle : defBtnStyle}">Orders (${(snap.historyOrders || []).length})</button>` : ''}
                           </span>`
                        : '';
                    const pagerHtml = (maxPg > 0 && !isFilteredTemp)
                        ? `<span class="tv-bp-seg" style="${segBorder};align-items:center;" title="Database page (${tot.toLocaleString()} total records)">
                               <button type="button" class="tv-bp-btn tv-bp-paper-page" data-kind="${activeSub}" data-dir="-1" ${pageIdx <= 0 ? 'disabled' : ''} style="${defBtnStyle};min-width:24px;padding:0 5px;">${BP_SVG.chevLeft}</button>
                               <span style="padding:0 6px;font-size:10.5px;color:${theme.muted};font-variant-numeric:tabular-nums;white-space:nowrap;">DB ${pageIdx + 1}/${maxPg + 1} · ${tot.toLocaleString()}</span>
                               <button type="button" class="tv-bp-btn tv-bp-paper-page" data-kind="${activeSub}" data-dir="1" ${pageIdx >= maxPg ? 'disabled' : ''} style="${defBtnStyle};min-width:24px;padding:0 5px;">${BP_SVG.chevRight}</button>
                           </span>`
                        : '';
                    historyControlsHtml = `
                        ${viewToggleHtml}
                        ${histOrdStatusHtml}
                        ${!isLed ? buildDateFilterHtml() : ''}
                        ${clearHlBtnHtml}
                        ${!isLed ? `<button type="button" class="tv-bp-btn tv-bp-hist-tz tv-bp-hist-tz-mob" title="Switch History Timezone (IST / Server / UTC)" style="${defBtnStyle}"><span>${escHtml(this.getHistoryTzLabel(snap))}</span>${BP_SVG.sync}</button>` : ''}
                        ${pagerHtml}
                    `;
                }
            } else if ((brokerKey === 'fyers' || paperIsFyers) && activeSub === 'orders') {
                const actCnt = snap.orders.length;
                const allCnt = (snap.allOrders || []).length;
                const liveStatusHtml = this.fyersOrdersShowAll
                    ? this.renderFyersOrderStatusFilterHtml((snap.allOrders || []).filter((o) => this.matchesSymbolFilter(o.symbol)), this.fyersLiveOrderStatuses, 'live', theme, actBtnStyle, defBtnStyle, segBorder)
                    : '';
                historyControlsHtml = `
                    <span class="tv-bp-seg" style="${segBorder}">
                        <button type="button" class="tv-bp-btn tv-bp-fyers-ord-scope" data-show-all="0" style="${!this.fyersOrdersShowAll ? actBtnStyle : defBtnStyle}">Working (${actCnt})</button>
                        <button type="button" class="tv-bp-btn tv-bp-fyers-ord-scope" data-show-all="1" style="${this.fyersOrdersShowAll ? actBtnStyle : defBtnStyle}">All Day (${allCnt})</button>
                    </span>
                    ${liveStatusHtml}
                `;
            } else if (brokerKey === 'fyers' && activeSub === 'history') {
                const hm = snap.historyMeta || {};
                const isOrdersMode = this.fyersHistoryMode === 'orders';
                const pairedAll = this.getPairedHistoryRows('fyers', snap);
                const pairedCnt = pairedAll ? pairedAll.filter((r) => r.kind === 'trade').length : snap.history.length;
                const usePaired = !isOrdersMode && Boolean(pairedAll) && this.historyViewMode !== 'raw';
                const useRaw = !isOrdersMode && !usePaired;
                const revSwitcherHtml = '';
                const histOrdStatusHtml = isOrdersMode
                    ? this.renderFyersOrderStatusFilterHtml((snap.historyOrders || []).filter((o) => this.matchesSymbolFilter(o.symbol) && this.matchesHistoryDateFilter(o)), this.fyersHistOrderStatuses, 'hist', theme, actBtnStyle, defBtnStyle, segBorder)
                    : '';
                const syncProgHtml = hm.syncProgress
                    ? `<span style="font-size:10.5px;color:${theme.accent};font-weight:600;">${escHtml(hm.syncProgress)}</span>`
                    : '';
                const syncHealth = hm.syncHealth || {};
                const shErrCnt = Number(syncHealth.failedCount || 0) + Number(syncHealth.partialCount || 0);
                const shTot = Number(syncHealth.totalCells || 0);
                const shVer = Number(syncHealth.verifiedCount || 0);
                filterSyncBadgeHtml = shTot > 0
                    ? `<button type="button" class="tv-bp-btn tv-bp-fy-inspect-sync" style="height:24px;min-block-size:24px;padding:0 7px;font-size:10.5px;flex-shrink:0;${shErrCnt > 0 ? 'background:rgba(242,54,69,0.10);color:#f23645;border-color:rgba(242,54,69,0.35);' : (syncHealth.allVerified ? 'background:rgba(8,153,129,0.10);color:#089981;border-color:rgba(8,153,129,0.35);' : defBtnStyle)}" title="Inspect per-FY HTTP 200 cache verification status">${shErrCnt > 0 ? BP_SVG.warn : BP_SVG.check}<span>${shErrCnt > 0 ? `${shErrCnt} Err` : `${shVer}/${shTot} · 200`}</span></button>`
                    : '';
                const syncRawText = String(hm.syncProgress || '').trim();
                const hasVerboseSync = Boolean(syncRawText && (syncRawText.length > 18 || hm.loading || hm.reportsLoading));
                if (hasVerboseSync) {
                    syncDedicatedRowHtml = `<div class="tv-bp-subbar-syncrow" style="background:${theme.bg};border:1px solid ${theme.border};color:${theme.accent};"><span class="tv-bp-subbar-syncrow-txt">${BP_SVG.sync} <strong>Sync:</strong> ${escHtml(syncRawText)}</span></div>`;
                }
                historyControlsHtml = `
                    <span class="tv-bp-seg" style="${segBorder}">
                        ${pairedAll ? `<button type="button" class="tv-bp-btn tv-bp-fyers-hist-mode" data-mode="paired" style="${usePaired ? actBtnStyle : defBtnStyle}">Paired (${pairedCnt})</button>` : ''}
                        <button type="button" class="tv-bp-btn tv-bp-fyers-hist-mode" data-mode="raw" style="${useRaw ? actBtnStyle : defBtnStyle}">Raw (${snap.history.length})</button>
                        <button type="button" class="tv-bp-btn tv-bp-fyers-hist-mode" data-mode="orders" style="${isOrdersMode ? actBtnStyle : defBtnStyle}">Orders (${(snap.historyOrders || []).length})</button>
                    </span>
                    ${histOrdStatusHtml}
                    ${revSwitcherHtml}
                    ${buildDateFilterHtml()}
                    ${clearHlBtnHtml}
                    <button type="button" class="tv-bp-btn tv-bp-hist-tz tv-bp-hist-tz-mob" title="Switch History Timezone (IST / Server / UTC)" style="${defBtnStyle}"><span>${escHtml(this.getHistoryTzLabel(snap))}</span>${BP_SVG.sync}</button>
                    ${(syncRawText && !hasVerboseSync) ? `<span style="font-size:10.5px;color:${theme.accent};font-weight:600;">${escHtml(syncRawText)}</span>` : ''}
                    ${!hm.fullHistoryComplete && !hm.priorFyLoaded ? `<button type="button" class="tv-bp-btn tv-bp-fyers-prior-fy" ${hm.loading ? 'disabled' : ''} style="${defBtnStyle}" title="Backfill all prior Financial Years &amp; cache locally">${BP_SVG.cal}<span>+ Prior FY</span></button>` : ''}
                    <button type="button" class="tv-bp-btn tv-bp-fyers-hist-load" ${hm.loading ? 'disabled' : ''} style="${defBtnStyle}" title="Sync latest FYERS trade/order history">${BP_SVG.sync}<span>${hm.loading ? 'Syncing…' : 'Sync'}</span></button>
                `;
            } else if (activeSub === 'pnl') {
                const grans = [
                    { id: 'day', label: 'Day' },
                    { id: 'week', label: 'Week' },
                    { id: 'month', label: 'Month' },
                    { id: 'year', label: 'Year' }
                ];
                const granBtns = grans.map((g) => {
                    const on = this.pnlGranularity === g.id;
                    return `<button type="button" class="tv-bp-btn tv-bp-pnl-gran" data-gran="${g.id}" style="${on ? actBtnStyle : defBtnStyle}">${g.label}</button>`;
                }).join('');
                const fyersRevHtml = '';
                const pHm = snap.historyMeta || {};
                const pSh = pHm.syncHealth || {};
                const pErrCnt = Number(pSh.failedCount || 0) + Number(pSh.partialCount || 0);
                const pTot = Number(pSh.totalCells || 0);
                const pVer = Number(pSh.verifiedCount || 0);
                if (isFyersHist && pTot > 0) {
                    filterSyncBadgeHtml = `<button type="button" class="tv-bp-btn tv-bp-fy-inspect-sync" style="height:24px;min-block-size:24px;padding:0 7px;font-size:10.5px;flex-shrink:0;${pErrCnt > 0 ? 'background:rgba(242,54,69,0.10);color:#f23645;border-color:rgba(242,54,69,0.35);' : (pSh.allVerified ? 'background:rgba(8,153,129,0.10);color:#089981;border-color:rgba(8,153,129,0.35);' : defBtnStyle)}" title="Inspect per-FY HTTP 200 cache verification status">${pErrCnt > 0 ? BP_SVG.warn : BP_SVG.check}<span>${pErrCnt > 0 ? `${pErrCnt} Err` : `${pVer}/${pTot} · 200`}</span></button>`;
                }
                const pSyncTxt = String(pHm.syncProgress || '').trim();
                if (isFyersHist && pSyncTxt && (pSyncTxt.length > 18 || pHm.loading || pHm.reportsLoading)) {
                    syncDedicatedRowHtml = `<div class="tv-bp-subbar-syncrow" style="background:${theme.bg};border:1px solid ${theme.border};color:${theme.accent};"><span class="tv-bp-subbar-syncrow-txt">${BP_SVG.sync} <strong>Sync:</strong> ${escHtml(pSyncTxt)}</span></div>`;
                }
                historyControlsHtml = `
                    <span class="tv-bp-seg" style="${segBorder}">${granBtns}</span>
                    ${fyersRevHtml}
                    ${buildDateFilterHtml()}
                    ${clearHlBtnHtml}
                `;
            } else if (brokerKey === 'fyers' && activeSub === 'ledger') {
                const hm = snap.historyMeta || {};
                const lSh = hm.syncHealth || {};
                const lErrCnt = Number(lSh.failedCount || 0) + Number(lSh.partialCount || 0);
                const lTot = Number(lSh.totalCells || 0);
                const lVer = Number(lSh.verifiedCount || 0);
                if (lTot > 0) {
                    filterSyncBadgeHtml = `<button type="button" class="tv-bp-btn tv-bp-fy-inspect-sync" style="height:24px;min-block-size:24px;padding:0 7px;font-size:10.5px;flex-shrink:0;${lErrCnt > 0 ? 'background:rgba(242,54,69,0.10);color:#f23645;border-color:rgba(242,54,69,0.35);' : (lSh.allVerified ? 'background:rgba(8,153,129,0.10);color:#089981;border-color:rgba(8,153,129,0.35);' : defBtnStyle)}" title="Inspect per-FY HTTP 200 cache verification status">${lErrCnt > 0 ? BP_SVG.warn : BP_SVG.check}<span>${lErrCnt > 0 ? `${lErrCnt} Err` : `${lVer}/${lTot} · 200`}</span></button>`;
                }
                const lSyncTxt = String(hm.syncProgress || '').trim();
                if (lSyncTxt && (lSyncTxt.length > 18 || hm.loading || hm.reportsLoading)) {
                    syncDedicatedRowHtml = `<div class="tv-bp-subbar-syncrow" style="background:${theme.bg};border:1px solid ${theme.border};color:${theme.accent};"><span class="tv-bp-subbar-syncrow-txt">${BP_SVG.sync} <strong>Sync:</strong> ${escHtml(lSyncTxt)}</span></div>`;
                }
                const txBtns = [
                    { id: 'all', label: 'All Flows', tip: 'Show both Credit and Debit ledger entries' },
                    { id: 'credit', label: 'Credits', tip: 'Show only entries that credited funds to your ledger (+)' },
                    { id: 'debit', label: 'Debits', tip: 'Show only entries that debited funds from your ledger (-)' }
                ].map((f) => {
                    const curMode = (this.fyersLedgerTxFilter === 'credit' || this.fyersLedgerTxFilter === 'debit') ? this.fyersLedgerTxFilter : 'all';
                    const on = curMode === f.id;
                    return `<button type="button" class="tv-bp-btn tv-bp-fyers-ledger-type" data-tx-filter="${f.id}" title="${f.tip}" style="${on ? actBtnStyle : defBtnStyle}">${f.label}</button>`;
                }).join('');
                historyControlsHtml = `
                    <span class="tv-bp-seg" style="${segBorder}">${txBtns}</span>
                    ${buildDateFilterHtml()}
                    <button type="button" class="tv-bp-btn tv-bp-fyers-ledger-sync" ${hm.reportsLoading ? 'disabled' : ''} style="${defBtnStyle}" title="Sync FYERS official Ledger, Charges &amp; Realised P&amp;L statements">${BP_SVG.sync}<span>${hm.reportsLoading ? 'Syncing…' : 'Sync'}</span></button>
                `;
            } else if (brokerKey === 'mt5' && activeSub === 'ledger') {
                historyControlsHtml = `${buildDateFilterHtml()}<button type="button" class="tv-bp-btn tv-bp-hist-tz tv-bp-hist-tz-mob" title="Switch Timezone (IST / Server / UTC)" style="${defBtnStyle}"><span>${escHtml(this.getHistoryTzLabel(snap))}</span>${BP_SVG.sync}</button><button type="button" class="tv-bp-btn tv-bp-load-history" style="${defBtnStyle}" title="Sync latest deals from MT5">${BP_SVG.sync}<span>Sync</span></button>`;
            } else if (clearHlBtnHtml) {
                historyControlsHtml = clearHlBtnHtml;
            }

            const selSyms = this.selectedSymbols ? Array.from(this.selectedSymbols) : [];
            const isNarrow = (window.innerWidth || 1200) <= 720;
            let symChipsHtml = '';
            if (selSyms.length > 0) {
                if (isNarrow && selSyms.length > 1) {
                    symChipsHtml = `<button type="button" class="tv-bp-sym-chip tv-bp-sym-chip-all" title="${escHtml(selSyms.join(', '))} (click to clear)">${escHtml(selSyms[0])} +${selSyms.length - 1} ${BP_SVG.close}</button>`;
                } else {
                    const shown = selSyms.slice(0, 2);
                    const rest = selSyms.length - shown.length;
                    symChipsHtml = shown.map((s) => `<button type="button" class="tv-bp-sym-chip" data-sym="${escHtml(s)}" title="Remove ${escHtml(s)} filter">${escHtml(s)} ${BP_SVG.close}</button>`).join('')
                        + (rest > 0 ? `<span class="tv-bp-sym-chip tv-bp-sym-chip-more" title="${escHtml(selSyms.slice(2).join(', '))}">+${rest}</span>` : '');
                }
            }
            const hasFilterActive = selSyms.length > 0 || Boolean(this.symbolFilter);
            const showSymFilter = activeSub === 'positions' || activeSub === 'orders' || activeSub === 'history' || activeSub === 'pnl' || activeSub === 'trades' || activeSub === 'holdings' || activeSub === 'activity' || (activeSub === 'ledger' && (brokerKey === 'fyers' || brokerKey === 'mt5'));

            return `
                <div class="tv-bp-subbar" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};">
                    ${mobSubRowHtml}
                    <div class="tv-bp-subtabs${this.mobileSubtabsOpen ? ' tv-bp-mob-open' : ''}">${tabsHtml}</div>
                    <div class="tv-bp-subtools">
                        ${historyControlsHtml}
                        <div class="tv-bp-filter-row">
                            ${showSymFilter ? `<div class="tv-bp-sym-filter-wrap">
                                ${symChipsHtml}
                                <input class="tv-bp-filter-sym" type="text" value="${escHtml(this.symbolFilter)}" placeholder="${activeSub === 'ledger' ? 'Search ledger...' : (selSyms.length > 0 ? 'Add symbol...' : 'Filter symbol...')}" style="height:24px;width:${isNarrow ? '106px' : '120px'};padding:0 ${hasFilterActive ? '20px' : '8px'} 0 8px;border-radius:6px;border:1px solid ${selSyms.length > 0 ? theme.accent : theme.border};background:${theme.bg};color:${theme.text};font-size:11px;outline:none;box-sizing:border-box;">
                                ${hasFilterActive ? `<button type="button" class="tv-bp-sym-clear-btn" title="Clear symbol filter" style="position:absolute;right:4px;top:50%;transform:translateY(-50%);border:none;background:transparent;color:${theme.muted};display:inline-flex;align-items:center;padding:2px;cursor:pointer;">${BP_SVG.close}</button>` : ''}
                            </div>` : ''}
                            ${filterSyncBadgeHtml}
                            <button type="button" class="tv-bp-btn tv-bp-export-csv" title="Export active tab view to CSV (exports Full or Selected-Range P&amp;L report when P&amp;L tab is open)" style="background:${theme.bg};color:${theme.muted};border-color:${theme.border};">${BP_SVG.csv}<span>CSV</span></button>
                        </div>
                    </div>
                    ${syncDedicatedRowHtml}
                </div>
            `;
        }

        renderInlineTpCellHtml(theme) {
            const d = this.inlineDraft;
            if (!d) return '';
            const hasTp = String(d.tp || '').trim() !== '' && Number(d.tp) > 0;
            return `
                <span class="tv-bp-ed-cell">
                    <button type="button" class="tv-bp-ed-seedtp" title="${hasTp ? 'TP active' : 'Drop draggable TP line on chart'}" style="height:22px;padding:0 5px;border-radius:4px;border:1px solid ${hasTp ? 'transparent' : 'rgba(8,153,129,0.55)'};background:${hasTp ? 'transparent' : 'rgba(8,153,129,0.14)'};color:#089981;font-size:10.5px;font-weight:800;cursor:pointer;">${hasTp ? 'TP' : '+TP'}</button>
                    <input class="tv-bp-ed-input tv-bp-ed-tp" type="number" step="any" placeholder="None" value="${escHtml(d.tp)}" style="background:${theme.bg};color:${theme.text};border:1px solid #089981;">
                    <button type="button" class="tv-bp-stealth-btn tv-bp-ed-hidetp" title="Toggle Stealth Hidden TP" style="background:${d.hideTp ? 'rgba(13,148,136,0.22)' : theme.bg};border-color:${d.hideTp ? '#0d9488' : theme.border};color:${d.hideTp ? '#0d9488' : theme.muted};opacity:${d.hideTp ? '1' : '0.6'};display:inline-flex;align-items:center;justify-content:center;">${BP_SVG.stealth}</button>
                </span>
            `;
        }

        renderInlineSlCellHtml(theme) {
            const d = this.inlineDraft;
            if (!d) return '';
            const tfOpts = DYN_TF_OPTIONS.map((o) => `<option value="${o.val}" ${String(d.dynTf) === o.val ? 'selected' : ''}>${o.label}</option>`).join('');
            const wickOn = d.dynWickTrail !== false;
            const exitVal = d.dynExitMode === 'specific_price'
                ? `specific_price:${d.dynExitPreset || 'last_candle_close'}`
                : 'market';
            const exitOptions = [
                ['market', 'Exit: Mkt'],
                ['specific_price:last_candle_close', 'Px: Last Close'],
                ...(wickOn ? [['specific_price:final_trigger', 'Px: Final Trig']] : []),
                ['specific_price:initial_trigger', wickOn ? 'Px: Init Trig' : 'Px: Trig'],
                ['specific_price:cost_to_cost', 'Px: C2C'],
                ['specific_price:initial_entry', 'Px: Entry'],
                ['specific_price:custom', 'Px: Custom']
            ].map(([val, lbl]) => `<option value="${val}" ${exitVal === val ? 'selected' : ''}>${lbl}</option>`).join('');
            const hasSl = String(d.sl || '').trim() !== '' && Number(d.sl) > 0;
            const hasTrig = String(d.dynTrigger || '').trim() !== '' && Number(d.dynTrigger) > 0;

            return `
                <span class="tv-bp-ed-cell" style="white-space:normal;">
                    <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;font-weight:700;font-size:10.5px;color:#8b5cf6;padding:1px 5px;border-radius:4px;background:${d.dynEnabled ? 'rgba(139,92,246,0.14)' : 'transparent'};border:1px solid ${d.dynEnabled ? 'rgba(139,92,246,0.45)' : theme.border};" title="Toggle Dynamic Candle-Close SL">
                        <input class="tv-bp-ed-dynon" type="checkbox" ${d.dynEnabled ? 'checked' : ''}> ⚡ Dyn
                    </label>
                    ${d.dynEnabled ? `
                        <button type="button" class="tv-bp-ed-seeddyn" title="Drop draggable Dyn SL trigger line on chart" style="height:22px;padding:0 5px;border-radius:4px;border:1px solid ${hasTrig ? 'transparent' : 'rgba(139,92,246,0.55)'};background:${hasTrig ? 'transparent' : 'rgba(139,92,246,0.15)'};color:#8b5cf6;font-size:10.5px;font-weight:800;cursor:pointer;">${hasTrig ? 'Trig' : '+Trig'}</button>
                        <input class="tv-bp-ed-input tv-bp-ed-dyntrig" type="number" step="any" placeholder="Trigger Px" value="${escHtml(d.dynTrigger)}" style="background:${theme.bg};color:${theme.text};border:1px solid #8b5cf6;">
                        <select class="tv-bp-ed-select tv-bp-ed-dyntf" title="Candle close timeframe" style="background:${theme.bg};color:${theme.text};border:1px solid ${theme.border};">${tfOpts}</select>
                        <select class="tv-bp-ed-select tv-bp-ed-dynmode" title="Action once candle closes beyond SL" style="background:${theme.bg};color:${theme.text};border:1px solid ${theme.border};">${exitOptions}</select>
                        ${d.dynExitMode === 'specific_price' && d.dynExitPreset === 'custom' ? `
                            <input class="tv-bp-ed-input tv-bp-ed-dynexitpx" type="number" step="any" placeholder="Exit Px" value="${escHtml(d.dynExitPrice)}" style="background:${theme.bg};color:${theme.text};border:1px solid #8b5cf6;">
                        ` : ''}
                        <label style="display:inline-flex;align-items:center;gap:2px;cursor:pointer;font-size:10.5px;color:${theme.muted};" title="Follow Wick extrema">
                            <input class="tv-bp-ed-dynwick" type="checkbox" ${wickOn ? 'checked' : ''}> Wick
                        </label>
                        <span style="color:#f97316;font-weight:700;font-size:10.5px;">Safe</span>
                        <input class="tv-bp-ed-input tv-bp-ed-dynhardsl" type="number" step="any" placeholder="Safe SL" value="${escHtml(d.dynHardSl || '')}" title="Safety Hard MT5 SL" style="width:68px;background:${theme.bg};color:${theme.text};border:1px solid #f97316;">
                        <button type="button" class="tv-bp-stealth-btn tv-bp-ed-dynstealth" title="Stealth Hide Safety SL & Exit TP from broker" style="background:${d.dynStealth ? 'rgba(13,148,136,0.22)' : theme.bg};border-color:${d.dynStealth ? '#0d9488' : theme.border};color:${d.dynStealth ? '#0d9488' : theme.muted};opacity:${d.dynStealth ? '1' : '0.6'};display:inline-flex;align-items:center;justify-content:center;">${BP_SVG.stealth}</button>
                    ` : `
                        <button type="button" class="tv-bp-ed-seedsl" title="${hasSl ? 'SL active' : 'Drop draggable SL line on chart'}" style="height:22px;padding:0 5px;border-radius:4px;border:1px solid ${hasSl ? 'transparent' : 'rgba(249,115,22,0.55)'};background:${hasSl ? 'transparent' : 'rgba(249,115,22,0.14)'};color:#f97316;font-size:10.5px;font-weight:800;cursor:pointer;">${hasSl ? 'SL' : '+SL'}</button>
                        <input class="tv-bp-ed-input tv-bp-ed-sl" type="number" step="any" placeholder="None" value="${escHtml(d.sl)}" style="background:${theme.bg};color:${theme.text};border:1px solid #f97316;">
                        <button type="button" class="tv-bp-stealth-btn tv-bp-ed-hidesl" title="Toggle Stealth Hidden SL" style="background:${d.hideSl ? 'rgba(13,148,136,0.22)' : theme.bg};border-color:${d.hideSl ? '#0d9488' : theme.border};color:${d.hideSl ? '#0d9488' : theme.muted};opacity:${d.hideSl ? '1' : '0.6'};display:inline-flex;align-items:center;justify-content:center;">${BP_SVG.stealth}</button>
                    `}
                </span>
            `;
        }

        renderFyersBodyHtml(snap, activeSub, positions, orders, theme, thStyle) {
            if (activeSub === 'activity') {
                return this.renderActivityBodyHtml('fyers', snap, theme, thStyle);
            }

            if (activeSub === 'all_accounts') {
                const accs = snap.accounts || [];
                const prof = snap.profile;
                const rl = snap.rateLimitStats;
                const planVal = (rl && rl.plan) || 'standard';
                const profileCard = prof ? `
                    <div style="margin:10px 14px 4px;padding:10px 12px;border-radius:7px;border:1px solid ${theme.border};background:${theme.subBg};display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:11.5px;">
                        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                            <span><strong style="color:${theme.text};">${escHtml(prof.name || prof.fy_id)}</strong> <span style="color:${theme.muted};">(${escHtml(prof.fy_id)})</span></span>
                            ${prof.email_id ? `<span style="color:${theme.muted};">${escHtml(prof.email_id)}</span>` : ''}
                            ${prof.mobile_number ? `<span style="color:${theme.muted};">${escHtml(prof.mobile_number)}</span>` : ''}
                            ${prof.pan ? `<span style="color:${theme.muted};">PAN ${escHtml(prof.pan)}</span>` : ''}
                            <span class="tv-bp-pill" style="background:${prof.ddpi_enabled ? 'rgba(8,153,129,0.12)' : theme.pillBg};color:${prof.ddpi_enabled ? '#089981' : theme.muted};">DDPI: ${prof.ddpi_enabled ? 'ON' : 'OFF'}</span>
                            <span class="tv-bp-pill" style="background:${prof.mtf_enabled ? 'rgba(8,153,129,0.12)' : theme.pillBg};color:${prof.mtf_enabled ? '#089981' : theme.muted};">MTF: ${prof.mtf_enabled ? 'ON' : 'OFF'}</span>
                        </div>
                        <span class="tv-bp-pill" style="background:rgba(41,98,255,0.10);color:${theme.accent};font-weight:700;">Read-Only Mode (Bridge Pending)</span>
                    </div>
                ` : '';

                const rlBar = rl ? `
                    <div style="margin:6px 14px 10px;padding:8px 12px;border-radius:7px;border:1px solid ${theme.border};background:${theme.bg};display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:11px;color:${theme.muted};">
                        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                            <strong style="color:${theme.text};">FYERS v3 Rate Limits</strong>
                            <span>Tx+User: <strong>${rl.tx.used1m}/${rl.tx.official1m}</strong>/min · <strong>${rl.tx.used1d}/${rl.tx.official1d}</strong>/day</span>
                            <span>Data: <strong>${rl.data.used1m}/${rl.data.official1m}</strong>/min · <strong>${rl.data.used1d}/${rl.data.official1d}</strong>/day</span>
                            <span>WS Symbols: <strong>${(window.FyersAPI && window.FyersAPI.subscribedHsmSymbols ? window.FyersAPI.subscribedHsmSymbols.size : 0)}/${rl.wsMaxSymbols}</strong></span>
                            <span>Order WS: <strong style="color:${snap.orderWsConnected ? '#089981' : (snap.orderWsStandby ? '#787b86' : '#d97706')};">${snap.orderWsConnected ? (snap.orderWsViaLeader ? 'Connected (Shared Tab)' : 'Connected') : (snap.orderWsStandby ? 'Standby (non-FYERS tab)' : 'Disconnected (REST Fallback)')}</strong></span>
                        </div>
                        <label style="display:inline-flex;align-items:center;gap:6px;">
                            <span>Plan:</span>
                            <select class="tv-bp-fyers-plan" style="height:22px;padding:0 6px;border-radius:4px;border:1px solid ${theme.border};background:${theme.subBg};color:${theme.text};font-size:11px;font-weight:600;">
                                <option value="standard" ${planVal === 'standard' ? 'selected' : ''}>Standard (5/50 Data · 10/200 Tx)</option>
                                <option value="prime" ${planVal === 'prime' ? 'selected' : ''}>Prime (10/500 API · 5k WS)</option>
                            </select>
                        </label>
                    </div>
                ` : '';

                const accRows = !accs.length
                    ? `<div style="padding:28px;text-align:center;color:${theme.muted};">No Fyers accounts linked yet. Click <strong>Manage Session</strong> above to log in.</div>`
                    : `
                        <table class="tv-bp-table tv-bp-mob-gen-cards">
                            <thead><tr>
                                <th style="${thStyle}">Account / User ID</th><th style="${thStyle}">App ID</th><th style="${thStyle}">API Token</th><th style="${thStyle}">Status</th><th style="${thStyle}text-align:right;">Manage</th>
                            </tr></thead>
                            <tbody>
                                ${accs.map((a) => {
                                    const aid = String(a.id || a.fyId || a.fy_id || '');
                                    const fyId = a.fyId || a.fy_id || '';
                                    const appId = a.appId || a.app_id || '';
                                    const expired = window.FyersAPI && typeof window.FyersAPI.isAccountExpired === 'function' ? window.FyersAPI.isAccountExpired(a) : false;
                                    const isAct = snap.targetAccount && String(snap.targetAccount.id || snap.targetAccount.fyId || snap.targetAccount.fy_id) === aid;
                                    const hasApiTok = Boolean(a.apiAccessToken && String(a.apiAccessToken).trim());
                                    return `
                                        <tr>
                                            <td data-col="acct" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(a.displayName || a.name || fyId || 'Fyers')}</strong> <span style="color:${theme.muted};font-size:11px;">(${escHtml(fyId)})</span></td>
                                            <td data-col="appid" style="border-bottom:1px solid ${theme.border};">${escHtml(appId || '—')}</td>
                                            <td data-col="tok" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${hasApiTok ? 'rgba(8,153,129,0.12)' : 'rgba(245,158,11,0.12)'};color:${hasApiTok ? '#089981' : '#d97706'};">${hasApiTok ? 'API v3 + WS Ready' : 'WebUI Only'}</span></td>
                                            <td data-col="status" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${expired ? 'rgba(242,54,69,0.12)' : 'rgba(8,153,129,0.12)'};color:${expired ? '#f23645' : '#089981'};">${expired ? 'Expired' : (isAct ? 'Active' : 'Ready')}</span></td>
                                            <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;">
                                                ${!isAct ? `<button type="button" class="tv-bp-btn tv-bp-fyers-set-active" data-account="${escHtml(aid)}" style="background:${theme.accent};color:#fff;">Set Active</button>` : ''}
                                                <button type="button" class="tv-bp-btn tv-bp-open-fyers" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Manage Session</button>
                                            </td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    `;
                return `${profileCard}${rlBar}${accRows}${this.renderArchivedAccountsSection('fyers', theme, thStyle)}`;
            }

            if (snap.brokerKey !== 'paper' && !snap.accounts.length && !snap.isArchivedReadOnly) {
                return `
                    <div style="padding:32px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:10px;">
                        <span>No FYERS account linked yet. Link your FYERS v3 session to view real-time funds, positions, orders &amp; holdings (Read-Only).</span>
                        <button type="button" class="tv-bp-btn tv-bp-open-fyers" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">Connect Fyers Session</button>
                    </div>
                `;
            }

            if (snap.brokerKey !== 'paper' && !snap.hasApiToken && !snap.isArchivedReadOnly) {
                return `
                    <div style="padding:28px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:8px;">
                        <span>FYERS account <strong>${escHtml(snap.fyId || 'Active')}</strong> has no valid API v3 Access Token (only WebUI session or expired token).</span>
                        <span style="font-size:11px;">Open <strong>Manage Session</strong> to authenticate an API v3 token for real-time General WebSocket &amp; account read-only endpoints.</span>
                        <button type="button" class="tv-bp-btn tv-bp-open-fyers" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">Manage Fyers Session</button>
                    </div>
                `;
            }

            const errBanner = snap.lastError
                ? `<div style="padding:6px 14px;background:rgba(245,158,11,0.12);border-bottom:1px solid rgba(245,158,11,0.35);color:#d97706;font-size:11px;font-weight:600;">${escHtml(snap.lastError)}</div>`
                : '';

            if (activeSub === 'positions') {
                if (!positions.length) {
                    const msg = snap.positions.length > 0 ? 'No FYERS positions match your symbol filter.' : 'No positions reported for this session today.';
                    return `${errBanner}<div style="padding:30px;text-align:center;color:${theme.muted};">${escHtml(msg)}</div>`;
                }
                const symFmtCol = (val, cur = '₹') => fmtSignedMoney(val, cur);
                return `
                    ${errBanner}
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Segment</th><th style="${thStyle}">Product</th><th style="${thStyle}">Side</th><th style="${thStyle}" title="Net Quantity &amp; Lots Breakdown">Net Qty (B/S)</th><th style="${thStyle}">Avg Price</th><th style="${thStyle}">LTP</th><th style="${thStyle}">Realized</th><th style="${thStyle}">Unrealized</th><th style="${thStyle}">Total PnL</th><th style="${thStyle}">${this.renderUpdatedHeaderBtnHtml(snap, theme, 'Updated')}</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${positions.map((p) => {
                                const isFlat = Number(p.netQty || 0) === 0;
                                const isBuy = Number(p.side || 0) > 0;
                                const sideBg = isFlat ? theme.pillBg : (isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)');
                                const sideCol = isFlat ? theme.muted : (isBuy ? '#089981' : '#f23645');
                                const sideLbl = isFlat ? 'Closed' : (isBuy ? 'Long' : 'Short');
                                const rCol = Number(p.realized_profit || 0) >= 0 ? '#089981' : '#f23645';
                                const uCol = Number(p.unrealized_profit || 0) >= 0 ? '#089981' : '#f23645';
                                const tCol = Number(p.pl || 0) >= 0 ? '#089981' : '#f23645';
                                return `
                                    <tr class="tv-bp-fyers-row" data-symbol="${escHtml(p.symbol)}" data-row-kind="pos" style="cursor:pointer;opacity:${isFlat ? '0.68' : '1'};">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(p.symbol)}</strong>${p.exchangeName ? ` <span style="color:${theme.muted};font-size:10.5px;">${escHtml(p.exchangeName)}</span>` : ''}</td>
                                        <td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(p.productType || '—')}</span></td>
                                        <td data-col="side" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${sideBg};color:${sideCol};">${sideLbl}</span></td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatPositionQtyCell(p, theme) : `<strong>${escHtml(p.netQty)}</strong> <span style="color:${theme.muted};font-size:10.5px;">(${escHtml(p.buyQty)}B/${escHtml(p.sellQty)}S)</span>`}</td>
                                        <td data-col="avg" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${p.netAvg > 0 ? fmtNum(p.netAvg, 2) : '—'}</td>
                                        <td data-col="ltp" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;" data-live="pos-px-${escHtml(p.ticket)}">${p.ltp > 0 ? fmtNum(p.ltp, 2) : '—'}</td>
                                        <td data-col="realized" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;color:${rCol};">${symFmtCol(p.realized_profit)}</td>
                                        <td data-col="unr" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;color:${uCol};" data-live="fyers-pos-unr-${escHtml(p.ticket)}">${isFlat ? '—' : symFmtCol(p.unrealized_profit)}</td>
                                        <td data-col="net" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;font-weight:700;color:${tCol};" data-live="pos-pnl-${escHtml(p.ticket)}">${symFmtCol(p.pl)}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};">${this.formatUpdatedCellHtml(p, snap, theme)}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;"><button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-sym-chart-btn" data-symbol="${escHtml(p.symbol)}" data-row-kind="pos" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Open ${escHtml(p.symbol)} on chart">${BP_SVG.chart}<span>Chart</span></button></td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }

            if (activeSub === 'orders') {
                const ttSectionHtml = this.renderPaperQueuedOrdersBannerHtml(snap, theme);
                const rawList = this.fyersOrdersShowAll ? (snap.allOrders || snap.orders) : snap.orders;
                const preStatusOrders = rawList.filter((o) => this.matchesSymbolFilter(o.symbol));
                const shownOrders = this.fyersOrdersShowAll
                    ? preStatusOrders.filter((o) => this.matchesFyersOrderStatus(o, this.fyersLiveOrderStatuses))
                    : preStatusOrders;
                if (!shownOrders.length) {
                    if (ttSectionHtml) return `${errBanner}${ttSectionHtml}`;
                    if (this.fyersOrdersShowAll && preStatusOrders.length > 0) {
                        return `${errBanner}<div style="padding:28px;text-align:center;color:${theme.muted};"><div>No orders match the selected status filter.</div><div style="margin-top:10px;display:inline-flex;gap:6px;"><button type="button" class="tv-bp-btn tv-bp-ord-status-reset" data-scope="live" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Show Executed</button><button type="button" class="tv-bp-btn tv-bp-ord-status-all" data-scope="live" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Show All (${preStatusOrders.length})</button></div></div>`;
                    }
                    const hasAllDay = !this.fyersOrdersShowAll && (snap.allOrders || []).length > 0;
                    return `${errBanner}<div style="padding:30px;text-align:center;color:${theme.muted};">${hasAllDay ? 'No pending/transit orders right now. Switch to <strong>All Day</strong> to view filled/canceled/rejected orders.' : 'No orders found for this session.'}</div>`;
                }
                const stBadge = (code, label) => {
                    if (code === 2) return 'background:rgba(8,153,129,0.14);color:#089981;';
                    if (code === 5) return 'background:rgba(242,54,69,0.14);color:#f23645;';
                    if (code === 1 || code === 7) return `background:${theme.pillBg};color:${theme.muted};`;
                    return `background:rgba(41,98,255,0.12);color:${theme.accent};`;
                };
                return `
                    ${errBanner}
                    ${ttSectionHtml}
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Order ID</th><th style="${thStyle}">Type</th><th style="${thStyle}">Product</th><th style="${thStyle}">Qty (Fill / Rem)</th><th style="${thStyle}">Limit / Stop</th><th style="${thStyle}">Traded Px</th><th style="${thStyle}">Status</th><th style="${thStyle}">Remarks / Tag</th><th style="${thStyle}">${this.renderUpdatedHeaderBtnHtml(snap, theme, 'Time')}</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${shownOrders.slice(0, 150).map((o) => {
                                const isBuy = Number(o.side) === 1;
                                const pxStr = o.limitPrice > 0 && o.stopPrice > 0
                                    ? `${fmtNum(o.limitPrice, 2)} / Tr ${fmtNum(o.stopPrice, 2)}`
                                    : (o.limitPrice > 0 ? fmtNum(o.limitPrice, 2) : (o.stopPrice > 0 ? `Tr ${fmtNum(o.stopPrice, 2)}` : 'Market'));
                                return `
                                    <tr class="tv-bp-fyers-row" data-symbol="${escHtml(o.symbol)}" data-row-kind="order" style="cursor:pointer;">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(o.symbol)}</strong> <span style="color:${theme.muted};font-size:10.5px;">#${escHtml(o.id)}</span>${o.exchOrdId ? `<div style="color:${theme.muted};font-size:10px;">Exch #${escHtml(o.exchOrdId)}</div>` : ''}</td>
                                        <td data-col="side" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(o.orderType)}</span></td>
                                        <td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(o.productType || '—')}</span></td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatOrderQtyCell(o, snap.positions, theme, 'live') : `<strong>${escHtml(o.qty)}</strong> <span style="color:${theme.muted};font-size:10.5px;">(${escHtml(o.filledQty)}/${escHtml(o.remainingQuantity)})</span>`}</td>
                                        <td data-col="px" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${escHtml(pxStr)}</td>
                                        <td data-col="avg" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${o.tradedPrice > 0 ? fmtNum(o.tradedPrice, 2) : '—'}</td>
                                        <td data-col="status" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="${stBadge(o.statusCode, o.status)}">${escHtml(o.status)}</span></td>
                                        <td data-col="msg" style="border-bottom:1px solid ${theme.border};max-width:220px;overflow:hidden;text-overflow:ellipsis;color:${theme.muted};font-size:11px;" title="${escHtml(o.message || '')}">${o.orderTag ? `<span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};margin-right:4px;">${escHtml(o.orderTag)}</span>` : ''}${escHtml(o.message || '—')}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;">${escHtml(o.orderDateTime || '—')}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;"><button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-sym-chart-btn" data-symbol="${escHtml(o.symbol)}" data-row-kind="order" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Open ${escHtml(o.symbol)} on chart">${BP_SVG.chart}<span>Chart</span></button></td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }

            if (activeSub === 'trades') {
                const shownTrades = (snap.trades || []).filter((t) => this.matchesSymbolFilter(t.symbol));
                if (!shownTrades.length) {
                    return `${errBanner}<div style="padding:30px;text-align:center;color:${theme.muted};">No executed trades in tradebook today.</div>`;
                }
                return `
                    ${errBanner}
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Trade #</th><th style="${thStyle}">Order # / Exch #</th><th style="${thStyle}">Side</th><th style="${thStyle}">Product</th><th style="${thStyle}" title="Total Quantity &amp; Lots Breakdown">Qty (Lots)</th><th style="${thStyle}">Trade Price</th><th style="${thStyle}">Value</th><th style="${thStyle}">Time</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${shownTrades.slice(0, 150).map((t, idx) => {
                                const isBuy = Number(t.side) === 1;
                                if (idx === 0) {
                                    this._renderedHistoryRows = shownTrades.slice(0, 150);
                                    this._renderedHistoryIsPaired = false;
                                }
                                return `
                                    <tr class="tv-bp-hist-row tv-bp-fyers-row" data-symbol="${escHtml(t.symbol)}" data-row-kind="trade" data-hist-idx="${idx}" style="cursor:pointer;" title="Click to open chart at execution candle">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(t.symbol)}</strong> <span style="color:${theme.muted};font-size:10.5px;">#${escHtml(t.tradeNumber)}</span></td>
                                        <td data-col="ord" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;">#${escHtml(t.orderNumber)}${t.exchangeOrderNo ? ` · ${escHtml(t.exchangeOrderNo)}` : ''}</td>
                                        <td data-col="side" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(t.type)}</span></td>
                                        <td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(t.productType || '—')}</span></td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyCell({ item: t, positions: snap.positions, qtyDec: 0, theme, isFyers: true }) : escHtml(t.tradedQty)}</td>
                                        <td data-col="px" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${fmtNum(t.tradePrice, 2)}</td>
                                        <td data-col="val" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${escHtml(snap.currencySym || '₹')}${fmtNum(t.tradeValue, 2)}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;">${escHtml(t.orderDateTime || '—')}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;"><button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-sym-chart-btn" data-symbol="${escHtml(t.symbol)}" data-row-kind="trade" data-hist-idx="${idx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Open ${escHtml(t.symbol)} chart at execution">${BP_SVG.chart}<span>Chart</span></button></td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }

            if (activeSub === 'holdings') {
                const shownHold = (snap.holdings || []).filter((h) => this.matchesSymbolFilter(h.symbol));
                if (!shownHold.length) {
                    return `${errBanner}<div style="padding:30px;text-align:center;color:${theme.muted};">No holdings found on this account.</div>`;
                }
                const ov = snap.holdingsOverall || {};
                const ovPlCol = Number(ov.total_pl || 0) >= 0 ? '#089981' : '#f23645';
                return `
                    ${errBanner}
                    <div style="padding:6px 14px;background:${theme.subBg};border-bottom:1px solid ${theme.border};display:flex;align-items:center;gap:16px;font-size:11.5px;flex-wrap:wrap;">
                        <span>Invested: <strong>₹${fmtNum(ov.total_investment || 0)}</strong></span>
                        <span>Current Value: <strong>₹${fmtNum(ov.total_current_value || 0)}</strong></span>
                        <span>Holdings P&amp;L: <strong style="color:${ovPlCol};">${fmtSignedMoney(ov.total_pl || 0, '₹')}</strong></span>
                    </div>
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / ISIN</th><th style="${thStyle}">Type</th><th style="${thStyle}">Qty (Rem / T1)</th><th style="${thStyle}">Avg Cost</th><th style="${thStyle}">LTP</th><th style="${thStyle}">Market Value</th><th style="${thStyle}">P&amp;L</th><th style="${thStyle}">P&amp;L %</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${shownHold.map((h) => {
                                const pCol = Number(h.pl || 0) >= 0 ? '#089981' : '#f23645';
                                return `
                                    <tr class="tv-bp-fyers-row" data-symbol="${escHtml(h.symbol)}" data-row-kind="holding" style="cursor:pointer;">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(h.symbol)}</strong> <span style="color:${theme.muted};font-size:10.5px;">${escHtml(h.isin || '')}</span></td>
                                        <td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(h.holdingType || 'CNC')}</span></td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;"><strong>${escHtml(h.quantity)}</strong> <span style="color:${theme.muted};font-size:10.5px;">(${escHtml(h.remainingQuantity)}/${escHtml(h.t1Quantity)} T1)</span></td>
                                        <td data-col="avg" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">₹${fmtNum(h.costPrice, 2)}</td>
                                        <td data-col="ltp" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;" data-live="fyers-hold-ltp-${escHtml(h.id)}">₹${fmtNum(h.ltp, 2)}</td>
                                        <td data-col="val" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;" data-live="fyers-hold-val-${escHtml(h.id)}">₹${fmtNum(h.marketVal, 2)}</td>
                                        <td data-col="net" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;font-weight:700;color:${pCol};" data-live="fyers-hold-pnl-${escHtml(h.id)}">${fmtSignedMoney(h.pl, '₹')} (${Number(h.pnlPercent || 0) >= 0 ? '+' : ''}${fmtNum(h.pnlPercent || 0, 2)}%)</td>
                                        <td data-col="msg" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;font-weight:700;color:${pCol};">${Number(h.pnlPercent || 0) >= 0 ? '+' : ''}${fmtNum(h.pnlPercent || 0, 2)}%</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;"><button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-sym-chart-btn" data-symbol="${escHtml(h.symbol)}" data-row-kind="holding" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Open ${escHtml(h.symbol)} on chart">${BP_SVG.chart}<span>Chart</span></button></td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }

            if (activeSub === 'ledger') {
                return `${errBanner}${this.renderFyersLedgerView(snap, theme, thStyle)}`;
            }

            if (activeSub === 'pnl') {
                const hm = snap.historyMeta || {};
                const hasAnyHist = Boolean((snap.history && snap.history.length) || (snap.historyOrders && snap.historyOrders.length));
                if (hm.loading && !hm.loadedOnce && !hasAnyHist) {
                    return `${errBanner}<div style="padding:32px;text-align:center;color:${theme.muted};">Loading FYERS historical reports (current financial year)…</div>`;
                }
                if (!hm.loadedOnce && !hasAnyHist) {
                    return `${errBanner}<div style="padding:32px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:10px;">
                        <span>Load past FYERS executed trades to build Day / Week / Month / Year P&amp;L analytics.</span>
                        <button type="button" class="tv-bp-btn tv-bp-fyers-hist-load" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">${BP_SVG.sync}<span>Load Trade &amp; Order History</span></button>
                    </div>`;
                }
                return `${errBanner}${this.renderPnlAnalyticsView('fyers', snap, theme, thStyle)}`;
            }

            if (activeSub === 'history') {
                const hm = snap.historyMeta || {};
                const hasAnyHist = Boolean((snap.history && snap.history.length) || (snap.historyOrders && snap.historyOrders.length));
                if (hm.loading && !hm.loadedOnce && !hasAnyHist) {
                    return `${errBanner}<div style="padding:32px;text-align:center;color:${theme.muted};">Loading FYERS historical reports (current financial year)…</div>`;
                }
                if (hm.error && !hasAnyHist) {
                    return `${errBanner}<div style="padding:28px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:8px;">
                        <span style="color:#f23645;font-weight:600;">${escHtml(hm.error)}</span>
                        <button type="button" class="tv-bp-btn tv-bp-fyers-hist-load" style="background:${theme.accent};color:#fff;">${BP_SVG.sync}<span>Retry Load History</span></button>
                    </div>`;
                }
                if (!hm.loadedOnce && !hasAnyHist) {
                    return `${errBanner}<div style="padding:32px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:10px;">
                        <span>Load past FYERS executed trades &amp; orders (defaults to current financial year, or pick a date range above).</span>
                        <button type="button" class="tv-bp-btn tv-bp-fyers-hist-load" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">${BP_SVG.sync}<span>Load Trade &amp; Order History</span></button>
                    </div>`;
                }
                const histWarnBanner = hm.error
                    ? `<div style="padding:5px 14px;background:rgba(245,158,11,0.10);border-bottom:1px solid rgba(245,158,11,0.3);color:#d97706;font-size:11px;">${escHtml(hm.error)}</div>`
                    : '';

                if (this.fyersHistoryMode !== 'orders') {
                    return `${errBanner}${histWarnBanner}${this.renderUnifiedHistoryTable('fyers', snap, theme, thStyle)}`;
                }

                const tzHeaderBtn = `<button type="button" class="tv-bp-btn tv-bp-hist-tz" title="Click to switch timezone: IST → Server → UTC" style="height:20px;min-block-size:20px;padding:0 6px;background:${theme.bg};color:${theme.accent};border-color:${theme.border};font-size:10.5px;"><span>Time (${escHtml(this.getHistoryTzLabel(snap))})</span>${BP_SVG.sync}</button>`;
                const preStatusOrdList = (snap.historyOrders || []).filter((o) => this.matchesSymbolFilter(o.symbol) && this.matchesHistoryDateFilter(o));
                const ordList = preStatusOrdList.filter((o) => this.matchesFyersOrderStatus(o, this.fyersHistOrderStatuses));
                if (!ordList.length) {
                    if (preStatusOrdList.length > 0) {
                        return `${errBanner}<div style="padding:28px;text-align:center;color:${theme.muted};"><div>No historical orders match the selected status filter.</div><div style="margin-top:10px;display:inline-flex;gap:6px;"><button type="button" class="tv-bp-btn tv-bp-ord-status-reset" data-scope="hist" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Show Executed</button><button type="button" class="tv-bp-btn tv-bp-ord-status-all" data-scope="hist" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Show All (${preStatusOrdList.length})</button></div></div>`;
                    }
                    return `${errBanner}<div style="padding:30px;text-align:center;color:${theme.muted};">No historical orders found for the selected date range / filter.</div>`;
                }
                const ordSlice = ordList.slice(0, 150);
                this._renderedHistoryRows = ordSlice;
                this._renderedHistoryIsPaired = false;
                return `
                    ${errBanner}
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Order #</th><th style="${thStyle}">Side / Type</th><th style="${thStyle}">Product</th><th style="${thStyle}">Qty (Traded/Total)</th><th style="${thStyle}">Traded / Limit Px</th><th style="${thStyle}">Status</th><th style="${thStyle}">Source / Reason</th><th style="${thStyle}">${tzHeaderBtn}</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${ordSlice.map((o, rIdx) => {
                                const isBuy = Number(o.side) === 1;
                                const stLower = String(o.status || '').toLowerCase();
                                const stStyle = stLower.includes('exec')
                                    ? 'background:rgba(8,153,129,0.14);color:#089981;'
                                    : (stLower.includes('rej') ? 'background:rgba(242,54,69,0.14);color:#f23645;' : `background:${theme.pillBg};color:${theme.muted};`);
                                const curSym = snap.currencySym || '₹';
                                const pxStr = o.tradedPrice > 0
                                    ? `${curSym}${fmtNum(o.tradedPrice, 2)}${o.limitPrice > 0 && o.limitPrice !== o.tradedPrice ? ` (Lmt ${curSym}${fmtNum(o.limitPrice, 2)})` : ''}`
                                    : (o.limitPrice > 0 ? `Lmt ${curSym}${fmtNum(o.limitPrice, 2)}` : '—');
                                const ordIdStr = o.id_fyers || o.id || o.ticket || '';
                                const tradedQtyVal = (o.tradedQty != null && o.tradedQty !== '') ? o.tradedQty : (o.filledQty != null ? o.filledQty : 0);
                                const rawTimeVal = o.time || o.ts || o.orderDateTime || 0;
                                const timeStr = rawTimeVal ? this.formatHistoryTime(rawTimeVal, snap, o) : '—';
                                const ordSrcStr = o.ordSource || o.orderTag || '—';
                                return `
                                    <tr class="tv-bp-hist-row tv-bp-fyers-row" data-hist-idx="${rIdx}" data-symbol="${escHtml(o.symbol)}">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(o.symbol)}</strong> <span style="color:${theme.muted};font-size:10.5px;">#${escHtml(ordIdStr)}</span>${o.exchOrdId ? `<div style="color:${theme.muted};font-size:10px;">Exch #${escHtml(o.exchOrdId)}</div>` : ''}</td>
                                        <td data-col="side" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(o.orderType)}</span></td>
                                        <td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(o.productType || '—')}</span></td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatOrderQtyCell(o, snap.positions, theme, 'hist') : `<strong>${escHtml(tradedQtyVal)}</strong> / ${escHtml(o.qty)}`}</td>
                                        <td data-col="px" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${escHtml(pxStr)}</td>
                                        <td data-col="status" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="${stStyle}">${escHtml(o.status)}</span></td>
                                        <td data-col="msg" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;max-width:200px;overflow:hidden;text-overflow:ellipsis;" title="${escHtml(o.rejectionReason || o.message || '')}">${escHtml(ordSrcStr)}${o.rejectionReason ? ` · ${escHtml(o.rejectionReason)}` : ''}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;font-variant-numeric:tabular-nums;">${escHtml(timeStr)}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                            <span style="display:inline-flex;align-items:center;gap:4px;">
                                                <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-hist-chart-btn" data-hist-idx="${rIdx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Show on Chart">${BP_SVG.chart}<span>Chart</span></button>
                                                <button type="button" class="tv-bp-btn tv-bp-btn-primary tv-bp-hist-replay-btn" data-hist-idx="${rIdx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Replay &amp; trade this setup live on chart">${BP_SVG.replay}<span>Replay</span></button>
                                            </span>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }

            return this.renderFyersBodyHtml(snap, 'positions', positions, orders, theme, thStyle);
        }

        renderUnifiedHistoryTable(brokerKey, snap, theme, thStyle) {
            const paMod = window.TVPropAudit;
            const pairedAll = this.getPairedHistoryRows(brokerKey, snap);
            const usePaired = Boolean(pairedAll && this.historyViewMode !== 'raw');
            const hasSymFilter = Boolean((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim());
            const hasDateFilter = Boolean(this.historyFromDate || this.historyToDate);
            const rowMatchesAll = (r) => (!hasSymFilter || this.matchesSymbolFilter(r.symbol)) && (!hasDateFilter || this.matchesHistoryDateFilter(r));
            const rowsList = usePaired
                ? pairedAll.filter(rowMatchesAll)
                : (snap.history || []).filter(rowMatchesAll);
            if (!rowsList.length) {
                return `<div style="padding:30px;text-align:center;color:${theme.muted};">${(hasSymFilter || hasDateFilter) ? 'No trade history matches the active symbol/date filter.' : 'No trade history found yet.'}</div>`;
            }

            const isFyers = brokerKey === 'fyers' || (brokerKey === 'paper' && (snap.paperUiStyle === 'fyers' || snap.executionMode === 'fyers'));
            const pxDec = isFyers ? 2 : 3;
            const qtyLbl = isFyers ? 'Qty' : 'Lots';
            const qtyDec = isFyers ? 0 : 2;
            const showSlTp = !isFyers || brokerKey === 'paper';
            const hasAnySwap = rowsList.some(r => Math.abs(Number(r.swap || 0)) > 0.004);
            const showSwap = !isFyers && (brokerKey === 'mt5' || hasAnySwap);
            const showComm = true;
            const showProd = isFyers;
            const formatFeeTip = (brk, curSym) => {
                if (!brk) return '';
                return `Est. (${String(brk.plan || 'standard').toUpperCase()} ₹${brk.capPerOrder || 20}/ord) · Brokerage: ${curSym}${fmtNum(brk.brokerage, 2)} | STT/CTT: ${curSym}${fmtNum(brk.stt, 2)} | Exch+CM: ${curSym}${fmtNum(brk.transaction, 2)} | Stamp: ${curSym}${fmtNum(brk.stamp, 2)} | SEBI: ${curSym}${fmtNum(brk.sebi, 2)}${brk.ipft ? ` | IPFT: ${curSym}${fmtNum(brk.ipft, 2)}` : ''} | GST 18%: ${curSym}${fmtNum(brk.gst, 2)} · Turnover: ${curSym}${fmtNum(brk.turnover, 2)}`;
            };
            const compactOrdBadge = (rawMethod) => {
                const u = String(rawMethod || '').trim().toUpperCase().replace(/_/g, ' ');
                if (!u) return '';
                if (u === 'MARKET') return 'MKT';
                if (u === 'MARKET CLOSE') return 'MKT CLOSE';
                if (u === 'MARKET CLOSE (PARTIAL)') return 'PARTIAL MKT';
                if (u === 'MARKET CLOSE (FORCED)') return 'FORCED MKT';
                if (u === 'EXACT LIMIT') return 'EXACT LMT';
                if (u === 'LIMIT') return 'LMT';
                if (u === 'STOP') return 'STP';
                if (u === 'STOP LIMIT') return 'STP LMT';
                if (u === 'TAKE PROFIT (LMT)' || u === 'TAKE PROFIT') return 'TP LMT';
                if (u === 'STEALTH TP (LMT)' || u === 'STEALTH TP') return 'STEALTH TP';
                if (u === 'STOP LOSS (STP)' || u === 'STOP LOSS') return 'SL STP';
                if (u === 'STEALTH SL (STP)' || u === 'STEALTH SL') return 'STEALTH SL';
                if (u === 'DYNAMIC SL' || u === 'DYN SL') return 'DYN SL';
                if (u === 'SPLIT TP (LMT)' || u === 'SPLIT TP') return 'SPLIT TP';
                if (u === 'SPLIT SL (STP)' || u === 'SPLIT SL') return 'SPLIT SL';
                if (u === 'REDUCE LIMIT') return 'REDUCE LMT';
                return u.length > 14 ? u.slice(0, 13) + '…' : u;
            };
            const methodChipStyle = (badge, isExit = false) => {
                const u = String(badge || '').toUpperCase();
                if (u.includes('TP')) return 'background:rgba(8,153,129,0.13);color:#089981;';
                if (u.includes('DYN')) return 'background:rgba(139,92,246,0.14);color:#8b5cf6;';
                if (u.includes('SL') || u.includes('FORCED')) return 'background:rgba(242,54,69,0.13);color:#f23645;';
                if (u.includes('EXACT') || u.includes('LMT') || u.includes('STP')) return 'background:rgba(41,98,255,0.12);color:#2962ff;';
                return isExit ? `background:${theme.pillBg};color:${theme.text};` : `background:${theme.pillBg};color:${theme.muted};`;
            };
            const renderInlineFeeChips = (brk, entryChg, exitChg, commVal, swpVal, curSym, showSwapCol) => {
                const chips = [];
                if (brk) {
                    if (Number(brk.brokerage) > 0) chips.push(`Brk ${curSym}${fmtNum(brk.brokerage, 2)}`);
                    if (Number(brk.stt) > 0) chips.push(`STT ${curSym}${fmtNum(brk.stt, 2)}`);
                    if (Number(brk.gst) > 0) chips.push(`GST ${curSym}${fmtNum(brk.gst, 2)}`);
                    const exchStSebi = Number(brk.transaction || 0) + Number(brk.stamp || 0) + Number(brk.sebi || 0) + Number(brk.ipft || 0);
                    if (exchStSebi > 0.004) chips.push(`+Tax ${curSym}${fmtNum(exchStSebi, 2)}`);
                } else {
                    const eTot = Number((entryChg && entryChg.total) || 0);
                    const xTot = Number((exitChg && exitChg.total) || 0);
                    if (eTot > 0 || xTot > 0) {
                        chips.push(`In ${curSym}${fmtNum(eTot, 2)} + Out ${curSym}${fmtNum(xTot, 2)}`);
                    } else if (commVal !== 0) {
                        chips.push(`Comm ${fmtSignedMoney(commVal, curSym)}`);
                    }
                    if (!showSwapCol && swpVal !== 0) chips.push(`Swap ${fmtSignedMoney(swpVal, curSym)}`);
                }
                return chips.length
                    ? `<div class="tv-bp-hist-submeta" style="color:${theme.muted};">${chips.map(c => `<span>${escHtml(c)}</span>`).join('<span style="opacity:0.45;">·</span>')}</div>`
                    : '';
            };
            const resolveRowProvenance = (rowObj) => {
                const legsArr = Array.isArray(rowObj.legs) ? rowObj.legs : [];
                const ordL = Array.isArray(rowObj.orderLegs) && rowObj.orderLegs.length ? rowObj.orderLegs : legsArr;
                const rowSide = String(rowObj.type || 'BUY').toUpperCase();
                const inLeg = ordL.find(l => l && String(l.type || '').toUpperCase() === rowSide) || legsArr[0] || null;
                const outLeg = ordL.slice().reverse().find(l => l && String(l.type || '').toUpperCase() !== rowSide) || (legsArr.length > 1 ? legsArr[legsArr.length - 1] : null);
                const cTxt = String(rowObj.comment || rowObj.reason || '');
                const hit = String(rowObj.hitTarget || '').toLowerCase();
                let eMethod = String(rowObj.entryOrderType || (inLeg && inLeg.orderType) || '');
                if (!eMethod && cTxt) {
                    if (/exact/i.test(cTxt)) eMethod = 'EXACT LIMIT';
                    else if (/limit/i.test(cTxt)) eMethod = 'LIMIT';
                    else if (/stop/i.test(cTxt)) eMethod = 'STOP';
                    else if (/market|mkt|paper|replay/i.test(cTxt)) eMethod = 'MARKET';
                }
                let xMethod = String(rowObj.exitOrderType || (outLeg && outLeg.orderType) || '');
                if (!xMethod) {
                    if (hit === 'tp') xMethod = rowObj.stealth_tp ? 'STEALTH TP (LMT)' : 'TAKE PROFIT (LMT)';
                    else if (hit === 'dyn_sl') xMethod = 'DYNAMIC SL';
                    else if (hit === 'sl') xMethod = rowObj.stealth_sl ? 'STEALTH SL (STP)' : 'STOP LOSS (STP)';
                    else if (hit === 'so') xMethod = 'STOP OUT';
                    else if (rowObj.reason && typeof rowObj.reason === 'string') xMethod = String(rowObj.reason);
                }
                const entryExec = Number(rowObj.entryExecPrice || rowObj.open_price || 0);
                const entryAsked = Number(rowObj.entryAskedPrice || (inLeg && (inLeg.askedPrice || inLeg.requestedPrice || inLeg.limitPrice)) || 0);
                const exitExec = Number(rowObj.exitExecPrice || rowObj.close_price || 0);
                const exitAsked = Number(rowObj.exitAskedPrice || (outLeg && (outLeg.askedPrice || outLeg.requestedPrice || outLeg.limitPrice)) || (hit === 'tp' ? rowObj.tp : (hit === 'sl' ? rowObj.sl : (hit === 'dyn_sl' ? rowObj.dyn_sl : 0))) || 0);
                return { eMethod, xMethod, entryExec, entryAsked, exitExec, exitAsked, inLeg, outLeg, hit };
            };
            const pairedColCount = 8 + (showProd ? 1 : 0) + (showSlTp ? 1 : 0) + (showSwap ? 1 : 0) + (showComm ? 1 : 0);
            const tzLabel = this.getHistoryTzLabel(snap);
            const tzHeaderBtn = `<button type="button" class="tv-bp-btn tv-bp-hist-tz" title="Click to switch timezone: IST → Server → UTC" style="height:20px;min-block-size:20px;padding:0 6px;background:${theme.bg};color:${theme.accent};border-color:${theme.border};font-size:10.5px;"><span>Time (${escHtml(tzLabel)})</span>${BP_SVG.sync}</button>`;
            const histPg = window.TVBrokerUIKit?.paginate?.(rowsList, this.getPg('hist', 100).page, this.getPg('hist', 100).pageSize) || { rows: rowsList.slice(0, 100) };
            const sliceRows = histPg.rows, histPager = window.TVBrokerUIKit?.renderPaginationHtml?.('hist', histPg, theme) || '';
            this._renderedHistoryRows = sliceRows; this._renderedHistoryIsPaired = usePaired;

            if (usePaired) {
                return `
                    <table class="tv-bp-table tv-bp-hist-table tv-bp-hist-paired">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / ${isFyers ? 'Trade #' : 'Position'}</th>
                            ${showProd ? `<th style="${thStyle}">Product</th>` : ''}
                            <th style="${thStyle}">Side</th><th style="${thStyle}">${qtyLbl}</th><th style="${thStyle}">Open</th><th style="${thStyle}">Close</th>
                            ${showSlTp ? `<th style="${thStyle}">SL / TP</th>` : ''}
                            ${showSwap ? `<th style="${thStyle}">Swap</th>` : ''}
                            ${showComm ? `<th style="${thStyle}" title="${isFyers ? 'Estimated Brokerage + STT/CTT + Exch + SEBI + Stamp + GST (FYERS Calculator)' : ''}">${isFyers ? 'Est. Charges' : 'Comm'}</th>` : ''}
                            <th style="${thStyle}">Net Profit</th><th style="${thStyle}">${tzHeaderBtn}</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${sliceRows.map((r, rIdx) => {
                                const mainLeg = Array.isArray(r.legs) && r.legs.length ? r.legs[r.legs.length - 1] : null;
                                const openLeg = Array.isArray(r.legs) && r.legs.length ? r.legs[0] : null;
                                if (r.kind === 'balance' || r.kind === 'ledger') {
                                    const lProf = Number(r.profit || 0);
                                    return `
                                        <tr class="tv-bp-hist-row" data-hist-idx="${rIdx}" title="Balance ledger record">
                                            <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(r.symbol || 'BALANCE')}</strong> <span style="color:${theme.muted};font-size:11px;">#${escHtml(r.ticket || '')}</span></td>
                                            ${showProd ? `<td data-col="prod" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>` : ''}
                                            <td data-col="side" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(r.type || 'BALANCE')}</td>
                                            <td data-col="qty" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>
                                            <td data-col="open" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>
                                            <td data-col="close" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>
                                            ${showSlTp ? `<td data-col="sltp" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>` : ''}
                                            ${showSwap ? `<td data-col="swap" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>` : ''}
                                            ${showComm ? `<td data-col="fee" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">—</td>` : ''}
                                            <td data-col="net" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${lProf >= 0 ? '#089981' : '#f23645'};">${fmtSignedMoney(lProf, snap.currencySym)}</td>
                                            <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(this.formatHistoryTime(r.closeTime || r.time, snap, mainLeg))}</td>
                                            <td data-col="act" style="border-bottom:1px solid ${theme.border};"></td>
                                        </tr>
                                    `;
                                }
                                const net = Number(r.profit || 0);
                                const gross = Number(r.gross_profit != null ? r.gross_profit : net);
                                const swp = Number(r.swap || 0);
                                const comm = Number(r.commission || 0);
                                const sideCol = r.type === 'BUY' ? '#089981' : '#f23645';
                                const cKey = String(r.campaignId || `${r.symbol || ''}_${r.ticket || rIdx}_${r.openTime || 0}`);
                                const ordLegs = r.isCampaign ? this.getCampaignOrderLegs(r) : [];
                                const hasLegs = ordLegs.length > 0;
                                const canExpandTrade = r.kind !== 'balance';
                                const isExpanded = Boolean(canExpandTrade && this.expandedCampaignKeys && this.expandedCampaignKeys.has(cKey));
                                const expandBtn = canExpandTrade
                                    ? `<button type="button" class="tv-bp-hist-expand" data-camp-key="${escHtml(cKey)}" title="${isExpanded ? 'Collapse execution, TP/SL & fee details' : `Expand full execution, TP/SL & fee breakout${hasLegs ? ` (${ordLegs.length} legs)` : ''}`}" style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-right:5px;padding:0;border:1px solid ${theme.border};border-radius:5px;background:${isExpanded ? theme.accent : theme.subBg};color:${isExpanded ? '#fff' : theme.text};cursor:pointer;vertical-align:middle;transition:background-color 60ms ease,transform 70ms ease;">${isExpanded ? BP_SVG.chevDown : BP_SVG.chevRight}</button>`
                                    : '';
                                const prov = resolveRowProvenance(r);
                                const eBadge = compactOrdBadge(prov.eMethod);
                                const xBadge = compactOrdBadge(prov.xMethod);
                                const tags = [
                                    r.isExpiredContract ? `<span class="tv-bp-pill" style="background:rgba(245,158,11,0.14);color:#d97706;">Expired</span>` : '',
                                    r.isPriorWindowExit ? `<span class="tv-bp-pill" style="background:rgba(245,158,11,0.12);color:#d97706;" title="Exit without opening leg in current FY — click + Prior FY above">Prior FY</span>` : '',
                                    r.isOpenInventory ? `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.10);color:${theme.accent};">Open</span>` : '',
                                    r.isCrossProductConverted ? `<span class="tv-bp-pill" style="background:rgba(139,92,246,0.12);color:#8b5cf6;">Converted</span>` : '',
                                    r.hasReversalFlip ? `<span class="tv-bp-pill" style="background:rgba(139,92,246,0.12);color:#8b5cf6;">Flipped</span>` : '',
                                    r.hasSplitReversal ? `<span class="tv-bp-pill" style="background:rgba(14,165,233,0.12);color:#0284c7;" title="Reversal order split proportionally at 0">Split @0</span>` : '',
                                    (r.isCampaign && r.fillCount > 1) ? `<span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.muted};">×${r.fillCount} fills</span>` : '',
                                    (!r.isCampaign && r.isPartialExit) ? `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.10);color:${theme.accent};">Partial${r.stillPartiallyOpen ? ' (Open)' : ''}</span>` : '',
                                    (!r.isCampaign && r.isScaledIn) ? `<span class="tv-bp-pill" style="background:rgba(139,92,246,0.12);color:#8b5cf6;">Scaled ×${r.inCount || 2}</span>` : '',
                                    r.orphanOut ? `<span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.muted};">Prior Window</span>` : ''
                                ].filter(Boolean).join(' ');
                                let slTpHtml = '';
                            let hasRawSltp = false;
                                let hasSlTpTargets = false;
                                if (showSlTp) {
                                    const hitTarget = prov.hit;
                                    const slExec = hitTarget === 'sl';
                                    const dynExec = hitTarget === 'dyn_sl';
                                    const tpExec = hitTarget === 'tp';
                                    const soExec = hitTarget === 'so';
                                    const fmtTargetChip = (lbl, pxVal, isExec, col, isStealth = false, titleHint = '') => {
                                        if (!(pxVal > 0) && !isExec) return '';
                                        const stBadge = isStealth ? '🥷 ' : '';
                                        const txt = pxVal > 0 ? `${stBadge}${lbl} ${fmtNum(pxVal, pxDec)}` : `${stBadge}${lbl}`;
                                        if (isExec) {
                                            return `<span style="display:inline-flex;align-items:center;gap:2px;padding:0 5px;border-radius:3px;background:${col === '#089981' ? 'rgba(8,153,129,0.14)' : (col === '#8b5cf6' ? 'rgba(139,92,246,0.14)' : 'rgba(242,54,69,0.14)')};color:${col};border:1px solid ${col === '#089981' ? 'rgba(8,153,129,0.4)' : (col === '#8b5cf6' ? 'rgba(139,92,246,0.4)' : 'rgba(242,54,69,0.4)')};font-weight:700;" title="${escHtml(titleHint || lbl)} executed on close">✓ ${txt} (Hit)</span>`;
                                        }
                                        return `<span style="color:${col};opacity:${(slExec || tpExec || dynExec) ? '0.68' : '1'};" title="${escHtml(titleHint || lbl)} set when closed">${txt}</span>`;
                                    };
                                    const targetParts = [
                                        fmtTargetChip('SL', Number(r.sl || 0), slExec, '#f23645', Boolean(r.stealth_sl), r.stealth_sl ? 'Stealth SL' : 'Hard SL'),
                                        fmtTargetChip('⚡Dyn', Number(r.dyn_sl || 0), dynExec, '#8b5cf6', false, 'Dynamic SL'),
                                        fmtTargetChip('TP', Number(r.tp || 0), tpExec, '#089981', Boolean(r.stealth_tp), r.stealth_tp ? 'Stealth TP' : 'Take Profit'),
                                        soExec ? `<span style="color:#f23645;font-weight:700;">⚡ SO</span>` : ''
                                    ].filter(Boolean);
                                    hasSlTpTargets = targetParts.length > 0;
                                    slTpHtml = hasSlTpTargets
                                        ? `<span class="tv-bp-hist-sltp" style="font-size:11px;display:inline-flex;align-items:center;flex-wrap:wrap;gap:5px;">${targetParts.join(`<span style="color:${theme.muted};opacity:0.45;">·</span>`)}</span>`
                                        : `<span style="color:${theme.muted};" title="${escHtml(prov.xMethod || 'No SL/TP set')}">—</span>`;
                                }
                                const feeTip = r.chargesBreakdown
                                    ? `Gross: ${fmtSignedMoney(gross, snap.currencySym)} | Charges: ${fmtSignedMoney(comm, snap.currencySym)} | Net: ${fmtSignedMoney(net, snap.currencySym)}\n${formatFeeTip(r.chargesBreakdown, snap.currencySym)}`
                                    : `Gross: ${fmtSignedMoney(gross, snap.currencySym)}${showSwap ? ` | Swap: ${fmtSignedMoney(swp, snap.currencySym)}` : ''}${showComm ? ` | Comm: ${fmtSignedMoney(comm, snap.currencySym)}` : ''}`;
                                const commTip = r.chargesBreakdown ? formatFeeTip(r.chargesBreakdown, snap.currencySym) : '';
                                const inlineFeeHtml = renderInlineFeeChips(r.chargesBreakdown, r.entryCharges, r.exitCharges, comm, swp, snap.currencySym, showSwap);
                                const durStr = paMod && typeof paMod.fmtDuration === 'function' ? paMod.fmtDuration(r.durationMs) : '';
                                const closeStr = r.closeTime > 0 ? this.formatHistoryTime(r.closeTime, snap, mainLeg) : (r.openTime > 0 ? this.formatHistoryTime(r.openTime, snap, openLeg) : '—');
                                const openStr = (r.openTime && Number(r.openTime) !== Number(r.closeTime)) ? this.formatHistoryTime(r.openTime, snap, openLeg) : '';
                                const timeTip = openStr ? `Open: ${openStr}${r.closeTime > 0 ? ` → Close: ${closeStr}` : ''}${durStr && durStr !== '—' ? ` (${durStr})` : ''}` : closeStr;
                                const idLbl = isFyers
                                    ? (r.isCampaign ? `${r.orderCount || r.fillCount || 1} ord · #${r.ticket || ''}` : `#${r.ticket || r.positionId || ''}`)
                                    : `Pos #${r.positionId || r.ticket || ''}`;
                                const openAskDiff = prov.entryAsked > 0 && prov.entryExec > 0 ? Math.abs(prov.entryExec - prov.entryAsked) : 0;
                                const openAskHtml = prov.entryExec > 0
                                    ? `<span style="display:inline-flex;flex-direction:column;vertical-align:top;" title="Entry ${escHtml(prov.eMethod || 'MARKET')} · Asked: ${prov.entryAsked > 0 ? fmtNum(prov.entryAsked, pxDec) : fmtNum(prov.entryExec, pxDec)} · Exec: ${fmtNum(prov.entryExec, pxDec)}"><span>${fmtNum(prov.entryExec, pxDec)}${eBadge ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(eBadge, false)}">${escHtml(eBadge)}</span>` : ''}</span>${openAskDiff > 1e-6 ? `<span class="tv-bp-hist-submeta" style="color:#d97706;">Ask ${fmtNum(prov.entryAsked, pxDec)}</span>` : ''}</span>`
                                    : '—';
                                const closePxMain = r.close_price > 0
                                    ? fmtNum(r.close_price, pxDec)
                                    : (r.isExpiredContract && r.close_price === 0 && !r.isOpenInventory && !r.isPriorWindowExit ? '₹0 (Exp)' : '—');
                                const closeAskDiff = prov.exitAsked > 0 && prov.exitExec > 0 ? Math.abs(prov.exitExec - prov.exitAsked) : 0;
                                const closePxHtml = (r.close_price > 0 || xBadge)
                                    ? `<span style="display:inline-flex;flex-direction:column;vertical-align:top;" title="Exit ${escHtml(prov.xMethod || 'MARKET CLOSE')} · Asked: ${prov.exitAsked > 0 ? fmtNum(prov.exitAsked, pxDec) : closePxMain} · Exec: ${closePxMain}"><span>${closePxMain}${xBadge ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(xBadge, true)}">${escHtml(xBadge)}</span>` : ''}</span>${closeAskDiff > 1e-6 && r.close_price > 0 ? `<span class="tv-bp-hist-submeta" style="color:#d97706;">Ask ${fmtNum(prov.exitAsked, pxDec)}</span>` : ''}</span>`
                                    : closePxMain;
                                const hideNetProfit = r.isOpenInventory || r.isPriorWindowExit || (r.isExpiredContract && r.close_price === 0 && Number(r.gross_profit) === 0);
                                const showGrossSub = !hideNetProfit && (Math.abs(gross - net) >= 0.005 || Math.abs(comm) >= 0.005);
                                const netHtml = hideNetProfit
                                    ? `<span style="color:${theme.muted};font-weight:600;">—</span>`
                                    : `<span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span style="font-weight:700;color:${net >= 0 ? '#089981' : '#f23645'};" title="${escHtml(feeTip)}">${fmtSignedMoney(net, snap.currencySym)}</span>${showGrossSub ? `<span class="tv-bp-hist-submeta" style="color:${theme.muted};">Gross ${fmtSignedMoney(gross, snap.currencySym)}</span>` : ''}</span>`;
                                const detailStripHtml = isExpanded ? (() => {
                                    const cardBg = theme.isDark ? 'rgba(255,255,255,0.035)' : 'rgba(19,23,34,0.03)';
                                    const eSlip = (prov.entryAsked > 0 && prov.entryExec > 0) ? (prov.entryExec - prov.entryAsked) : 0;
                                    const xSlip = (prov.exitAsked > 0 && prov.exitExec > 0) ? (prov.exitExec - prov.exitAsked) : 0;
                                    const fmtSlip = (dVal) => Math.abs(dVal) > 1e-6 ? `<span style="color:#d97706;">${dVal > 0 ? '+' : ''}${fmtNum(dVal, pxDec)}</span>` : `<span style="color:#089981;">0 (Exact)</span>`;
                                    const brkObj = r.chargesBreakdown || null;
                                    const eFeeDisp = r.entryCharges ? Number(r.entryCharges.total || 0) : 0;
                                    const xFeeDisp = r.exitCharges ? Number(r.exitCharges.total || 0) : 0;
                                    const feeLines = brkObj
                                        ? [
                                            ['Brokerage', brkObj.brokerage],
                                            ['STT / CTT', brkObj.stt],
                                            ['Exch + CM', brkObj.transaction],
                                            ['Stamp Duty', brkObj.stamp],
                                            ['SEBI + IPFT', Number(brkObj.sebi || 0) + Number(brkObj.ipft || 0)],
                                            ['GST (18%)', brkObj.gst]
                                        ].filter(([, v]) => Number(v || 0) > 0).map(([k, v]) => `<span>${escHtml(k)}: <strong>${escHtml(snap.currencySym)}${fmtNum(v, 2)}</strong></span>`).join(' · ')
                                        : `${comm !== 0 ? `<span>Comm: <strong>${fmtSignedMoney(comm, snap.currencySym)}</strong></span>` : '<span>Comm: <strong>0</strong></span>'}${swp !== 0 ? ` · <span>Swap: <strong>${fmtSignedMoney(swp, snap.currencySym)}</strong></span>` : ''}`;
                                    const slDispTxt = Number(r.sl || 0) > 0 ? `${r.stealth_sl ? '🥷 ' : ''}${fmtNum(r.sl, pxDec)}` : 'Not set';
                                    const dynDispTxt = Number(r.dyn_sl || 0) > 0 ? `⚡ ${fmtNum(r.dyn_sl, pxDec)}` : '';
                                    const tpDispTxt = Number(r.tp || 0) > 0 ? `${r.stealth_tp ? '🥷 ' : ''}${fmtNum(r.tp, pxDec)}` : 'Not set';
                                    const hitStatusTxt = prov.hit === 'tp' ? '✓ TP Executed'
                                        : (prov.hit === 'dyn_sl' ? '✓ Dynamic SL Executed'
                                            : (prov.hit === 'sl' ? '✓ SL Executed'
                                                : (prov.hit === 'so' ? '⚡ Stop Out' : (r.isOpenInventory ? 'Still Open' : `Closed via ${prov.xMethod || 'Manual Close'}`))));
                                    const hitBadgeCol = prov.hit === 'tp' ? '#089981' : (prov.hit === 'dyn_sl' ? '#8b5cf6' : (prov.hit === 'sl' || prov.hit === 'so' ? '#f23645' : theme.muted));
                                    return `
                                        <tr class="tv-bp-hist-detail-row" style="background:${theme.isDark ? 'rgba(255,255,255,0.018)' : 'rgba(19,23,34,0.018)'};">
                                            <td colspan="${pairedColCount}" style="padding:0;border-bottom:1px solid ${theme.border};">
                                                <div class="tv-bp-hist-detail-grid">
                                                    <div class="tv-bp-hist-detail-card" style="background:${cardBg};border:1px solid ${theme.border};">
                                                        <div style="font-weight:700;color:${sideCol};margin-bottom:3px;">ENTRY · ${escHtml(r.type || 'BUY')} ${escHtml(prov.eMethod || 'MARKET')}</div>
                                                        <div>Asked: <strong>${prov.entryAsked > 0 ? fmtNum(prov.entryAsked, pxDec) : '—'}</strong> · Exec: <strong>${prov.entryExec > 0 ? fmtNum(prov.entryExec, pxDec) : '—'}</strong></div>
                                                        <div style="color:${theme.muted};font-size:10.5px;">Diff: ${fmtSlip(eSlip)}${r.entryCharges ? ` · Entry Fee: <strong>${escHtml(snap.currencySym)}${fmtNum(eFeeDisp, 2)}</strong>` : ''}</div>
                                                        ${openStr ? `<div style="color:${theme.muted};font-size:10px;">At ${escHtml(openStr)}</div>` : ''}
                                                    </div>
                                                    <div class="tv-bp-hist-detail-card" style="background:${cardBg};border:1px solid ${theme.border};">
                                                        <div style="font-weight:700;color:${theme.text};margin-bottom:3px;">EXIT · ${escHtml(prov.xMethod || 'MARKET CLOSE')}</div>
                                                        <div>Asked: <strong>${prov.exitAsked > 0 ? fmtNum(prov.exitAsked, pxDec) : '—'}</strong> · Exec: <strong>${prov.exitExec > 0 ? fmtNum(prov.exitExec, pxDec) : closePxMain}</strong></div>
                                                        <div style="color:${theme.muted};font-size:10.5px;">Diff: ${fmtSlip(xSlip)}${r.exitCharges ? ` · Exit Fee: <strong>${escHtml(snap.currencySym)}${fmtNum(xFeeDisp, 2)}</strong>` : ''}</div>
                                                        <div style="color:${theme.muted};font-size:10px;">At ${escHtml(closeStr)}${durStr && durStr !== '—' ? ` · Dur ${escHtml(durStr)}` : ''}</div>
                                                    </div>
                                                    <div class="tv-bp-hist-detail-card" style="background:${cardBg};border:1px solid ${theme.border};">
                                                        <div style="font-weight:700;color:${hitBadgeCol};margin-bottom:3px;">TP / SL · ${escHtml(hitStatusTxt)}</div>
                                                        <div>SL Set: <strong style="color:${Number(r.sl) > 0 ? '#f23645' : theme.muted};">${escHtml(slDispTxt)}</strong>${dynDispTxt ? ` · <strong style="color:#8b5cf6;">${escHtml(dynDispTxt)}</strong>` : ''}</div>
                                                        <div>TP Set: <strong style="color:${Number(r.tp) > 0 ? '#089981' : theme.muted};">${escHtml(tpDispTxt)}</strong></div>
                                                        ${r.reason ? `<div style="color:${theme.muted};font-size:10px;">Reason: ${escHtml(String(r.reason))}</div>` : ''}
                                                    </div>
                                                    <div class="tv-bp-hist-detail-card" style="background:${cardBg};border:1px solid ${theme.border};">
                                                        <div style="font-weight:700;color:${theme.text};margin-bottom:3px;">FEE &amp; P&amp;L BREAKOUT</div>
                                                        <div>Gross: <strong style="color:${gross >= 0 ? '#089981' : '#f23645'};">${fmtSignedMoney(gross, snap.currencySym)}</strong> · Fees: <strong style="color:${comm < 0 ? '#f23645' : theme.text};">${fmtSignedMoney(comm, snap.currencySym)}</strong> · Net: <strong style="color:${net >= 0 ? '#089981' : '#f23645'};">${fmtSignedMoney(net, snap.currencySym)}</strong></div>
                                                        <div style="color:${theme.muted};font-size:10.5px;margin-top:2px;">${feeLines || 'No extra charges'}</div>
                                                        ${brkObj && Number(brkObj.turnover) > 0 ? `<div style="color:${theme.muted};font-size:10px;">Turnover: ${escHtml(snap.currencySym)}${fmtNum(brkObj.turnover, 2)} (${escHtml(String(brkObj.plan || 'standard').toUpperCase())})</div>` : ''}
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    `;
                                })() : '';
                                const legRowsHtml = (isExpanded && hasLegs) ? ordLegs.map((lg, lIdx) => {
                                    const lSide = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                                    const lIsBuy = lSide === 'BUY';
                                    const lQty = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                                    const lPx = Number(lg.tradePrice || lg.price || lg.close_price || 0);
                                    const lAsked = Number(lg.askedPrice || lg.requestedPrice || lg.limitPrice || 0);
                                    const lOrdType = compactOrdBadge(lg.orderType || '');
                                    const lFee = Number(lg._estCharge || 0);
                                    const lBrk = lg._orderChargeBrk || lg.chargesBreakdown || null;
                                    const lFeeTip = lBrk ? formatFeeTip(lBrk, snap.currencySym) : '';
                                    const lFeeInline = lBrk ? renderInlineFeeChips(lBrk, null, null, -lFee, 0, snap.currencySym, false) : '';
                                    const lTime = Number(lg.time || lg.updatedAtMs || 0);
                                    const lTimeStr = lTime > 0 ? this.formatHistoryTime(lTime, snap, lg) : (lg.orderDateTime || '—');
                                    const lFillsN = Number(lg.fillCount || (Array.isArray(lg.fills) ? lg.fills.length : 1));
                                    const ordLabel = lg.orderNumber
                                        ? (lFillsN > 1 ? `Ord #${escHtml(lg.orderNumber)}` : `${(lg.tradeNumber || lg.ticket) ? `#${escHtml(lg.tradeNumber || lg.ticket)} · ` : ''}Ord #${escHtml(lg.orderNumber)}`)
                                        : `#${escHtml(lg.tradeNumber || lg.ticket || '')}`;
                                    const fillSubBadge = lFillsN > 1 ? ` <span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.muted};">${lFillsN} fills</span>` : '';
                                    return `
                                        <tr class="tv-bp-hist-row tv-bp-hist-leg-row" data-hist-idx="${rIdx}" data-leg-idx="${lIdx}" data-symbol="${escHtml(lg.symbol || r.symbol || '')}" title="Click to plot full order flow on chart &amp; point directly to this order leg" style="cursor:pointer;background:${theme.isDark ? 'rgba(255,255,255,0.025)' : 'rgba(19,23,34,0.025)'};">
                                            <td data-col="legid" style="border-bottom:1px solid ${theme.border};padding-left:28px;font-size:11px;color:${theme.muted};">↳ ${ordLabel}${lOrdType ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(lOrdType, !lIsBuy)}">${escHtml(lOrdType)}</span>` : ''}${fillSubBadge}${lg._splitReversal ? ` <span class="tv-bp-pill" style="background:rgba(14,165,233,0.12);color:#0284c7;">Split ${fmtNum(lQty, qtyDec)}/${fmtNum(lg._origQty || lQty, qtyDec)}</span>` : ''}</td>
                                            ${showProd ? `<td data-col="prod" style="border-bottom:1px solid ${theme.border};font-size:10.5px;color:${theme.muted};">${escHtml(lg.productType || '—')}</td>` : ''}
                                            <td data-col="side" style="border-bottom:1px solid ${theme.border};font-size:10.5px;font-weight:700;color:${lIsBuy ? '#089981' : '#f23645'};">${escHtml(lSide)}</td>
                                            <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-size:11px;font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyCell({ item: lg, totalQtyOverride: lQty, positions: snap.positions, qtyDec, theme, isFyers }) : fmtNum(lQty, qtyDec)}</td>
                                            <td data-col="px" style="border-bottom:1px solid ${theme.border};font-size:11px;font-variant-numeric:tabular-nums;" colspan="2">${snap.currencySym}${fmtNum(lPx, pxDec)}${lAsked > 0 && Math.abs(lAsked - lPx) > 1e-6 ? ` <span style="color:#d97706;font-size:10px;">(Ask ${fmtNum(lAsked, pxDec)})</span>` : ''} <span style="color:${theme.muted};font-size:10px;">· Val ${snap.currencySym}${fmtNum(Number(lg.tradeValue || (lQty * lPx)), 0)}</span></td>
                                            ${showSlTp ? `<td data-col="sltp" style="border-bottom:1px solid ${theme.border};font-size:10px;color:${theme.muted};">${lg.reason ? escHtml(lg.reason) : ''}</td>` : ''}
                                            ${showSwap ? `<td data-col="swap" style="border-bottom:1px solid ${theme.border};"></td>` : ''}
                                            ${showComm ? `<td data-col="fee" style="border-bottom:1px solid ${theme.border};font-size:11px;font-variant-numeric:tabular-nums;color:${lFee > 0 ? '#f23645' : theme.muted};" title="${escHtml(lFeeTip)}"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${lFee > 0 ? fmtSignedMoney(-lFee, snap.currencySym) : '—'}</span>${lFeeInline}</span></td>` : ''}
                                            <td data-col="legno" style="border-bottom:1px solid ${theme.border};font-size:10.5px;color:${theme.muted};">Leg ${lIdx + 1}</td>
                                            <td data-col="time" style="border-bottom:1px solid ${theme.border};font-size:10.5px;color:${theme.muted};font-variant-numeric:tabular-nums;">${escHtml(lTimeStr)}</td>
                                            <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;"><button type="button" class="tv-bp-btn tv-bp-hist-leg-chart" data-hist-idx="${rIdx}" data-leg-idx="${lIdx}" style="height:22px;min-block-size:22px;padding:0 7px;font-size:10.5px;background:${theme.pillBg};color:${theme.accent};border-color:${theme.border};" title="Show full campaign flow &amp; point chart to this order leg">${BP_SVG.pin}<span>Leg</span></button></td>
                                        </tr>
                                    `;
                                }).join('') : '';
                                const isReturnFlash = Boolean(this._flashHistReturnKey && this._flashHistReturnKey === cKey);
                                return `
                                    <tr class="tv-bp-hist-row tv-bp-hist-expandable${isReturnFlash ? ' tv-bp-hist-return-flash' : ''}" data-hist-idx="${rIdx}" data-row-key="${escHtml(cKey)}" data-camp-key="${escHtml(cKey)}" data-symbol="${escHtml(r.symbol || '')}" title="Click row to expand/collapse execution, TP/SL &amp; fee details · Click Chart to plot on chart" style="cursor:pointer;">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};">${expandBtn}<strong>${escHtml(r.symbol || '—')}</strong> <span style="color:${theme.muted};font-size:11px;">${escHtml(idLbl)}</span> ${tags}</td>
                                        ${showProd ? `<td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(r.productType || '—')}</span></td>` : ''}
                                        <td data-col="side" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${sideCol};">${escHtml(r.type || 'TRADE')}</td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyCell({ item: r, totalQtyOverride: r.lots, extraTotalLots: r.isPartialExit ? Number(r.totalPosLots || 0) : 0, positions: snap.positions, qtyDec, theme, isFyers }) : `${fmtNum(r.lots, qtyDec)}${r.isPartialExit && r.totalPosLots && Number(r.totalPosLots) > Number(r.lots) ? `<span style="color:${theme.muted};font-size:10.5px;"> / ${fmtNum(r.totalPosLots, qtyDec)}</span>` : ''}`}</td>
                                        <td data-col="open" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${openAskHtml}</td>
                                        <td data-col="close" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${closePxHtml}</td>
                                        ${showSlTp ? `<td data-col="sltp" class="${hasSlTpTargets ? '' : 'tv-bp-hist-empty-sltp'}" style="border-bottom:1px solid ${theme.border};">${slTpHtml}</td>` : ''}
                                        ${showSwap ? `<td data-col="swap" style="border-bottom:1px solid ${theme.border};color:${swp > 0.004 ? '#089981' : (swp < -0.004 ? '#f23645' : theme.muted)};">${swp !== 0 ? fmtSignedMoney(swp, snap.currencySym) : `${snap.currencySym}0.00`}</td>` : ''}
                                        ${showComm ? `<td data-col="fee" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;color:${comm < -0.004 ? '#f23645' : (comm > 0.004 ? '#089981' : theme.muted)};" title="${escHtml(commTip)}"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${comm !== 0 ? fmtSignedMoney(comm, snap.currencySym) : `${snap.currencySym}0`}</span>${inlineFeeHtml}</span></td>` : ''}
                                        <td data-col="net" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${netHtml}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;font-variant-numeric:tabular-nums;" title="${escHtml(timeTip)}">${durStr && durStr !== '—' ? `<strong style="color:${theme.text};">${escHtml(durStr)}</strong> · ` : ''}${escHtml(closeStr)}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                            <span style="display:inline-flex;align-items:center;gap:4px;">
                                                <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-hist-chart-btn" data-hist-idx="${rIdx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Plot trade flow on chart">${BP_SVG.chart}<span>Chart</span></button>
                                                <button type="button" class="tv-bp-btn tv-bp-btn-primary tv-bp-hist-replay-btn" data-hist-idx="${rIdx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Replay &amp; trade this trade setup live">${BP_SVG.replay}<span>Replay</span></button>
                                                <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-hist-inspect-btn" data-hist-idx="${rIdx}" style="width:26px;height:24px;min-block-size:24px;padding:0;color:${theme.accent};" title="Open in P&amp;L Deep Order &amp; Fee Breakdown">${BP_SVG.inspect}</button>
                                            </span>
                                        </td>
                                    </tr>
                                    ${detailStripHtml}
                                    ${legRowsHtml}
                                `;
                            }).join('')}
                        </tbody>
                    </table>${histPager}
                `;
            }

            return `
                <table class="tv-bp-table tv-bp-hist-table tv-bp-hist-raw">
                    <thead><tr>
                        <th style="${thStyle}">Symbol / ${isFyers ? 'Trade #' : 'Ticket'}</th>
                        ${showProd ? `<th style="${thStyle}">Product</th>` : ''}
                        <th style="${thStyle}">Side</th><th style="${thStyle}">${qtyLbl}</th><th style="${thStyle}">${isFyers ? 'Price' : 'Open'}</th>
                        ${!isFyers ? `<th style="${thStyle}">Close</th><th style="${thStyle}">SL / TP</th>${showSwap ? `<th style="${thStyle}">Swap</th>` : ''}<th style="${thStyle}">Comm</th><th style="${thStyle}">Profit</th>` : `<th style="${thStyle}">Value</th><th style="${thStyle}" title="Estimated Brokerage + STT/CTT + Exch + SEBI + Stamp + GST">Est. Charges</th>`}
                        <th style="${thStyle}">${tzHeaderBtn}</th><th style="${thStyle};text-align:right;">Chart</th>
                    </tr></thead>
                    <tbody>
                        ${sliceRows.map((h, rIdx) => {
                            const prof = Number(h.profit || 0);
                            const swp = Number(h.swap || 0);
                            const fyLegBrk = (isFyers && window.FyersAPI && typeof window.FyersAPI.estimateTradeCharges === 'function')
                                ? window.FyersAPI.estimateTradeCharges(h)
                                : null;
                            const comm = fyLegBrk ? -Number(fyLegBrk.total || 0) : (Number(h.commission || 0) + Number(h.fee || 0));
                            const rawCommTip = fyLegBrk ? formatFeeTip(fyLegBrk, snap.currencySym) : '';
                            const pxVal = Number(h.close_price || h.tradePrice || h.price || 0);
                            const qtyVal = Number(h.lots ?? h.tradedQty ?? h.volume ?? 0);
                            const valAmt = Number(h.tradeValue || (qtyVal * pxVal) || 0);
                            let slTpHtml = '';
                            let hasRawSltp = false;
                            const rProv = resolveRowProvenance(h);
                            const rEBadge = compactOrdBadge(rProv.eMethod);
                            const rXBadge = compactOrdBadge(rProv.xMethod);
                            const rFeeBrk = h.chargesBreakdown || fyLegBrk || null;
                            const rawComm = rFeeBrk ? -Number(rFeeBrk.total || comm) : comm;
                            const rawFeeInline = renderInlineFeeChips(rFeeBrk, h.entryCharges, h.exitCharges, rawComm, swp, snap.currencySym, !isFyers);
                            if (!isFyers || brokerKey === 'paper') {
                                const rHit = rProv.hit || h.exit_reason || '';
                                const slExec = rHit === 'sl';
                                const dynExec = rHit === 'dyn_sl';
                                const tpExec = rHit === 'tp';
                                const fmtRawTgt = (lbl, pv, isExec, col, isSt = false) => {
                                    if (!(pv > 0) && !isExec) return '';
                                    const stB = isSt ? '🥷 ' : '';
                                    const txt = pv > 0 ? `${stB}${lbl} ${fmtNum(pv, pxDec)}` : `${stB}${lbl}`;
                                    if (isExec) {
                                        return `<span style="display:inline-flex;align-items:center;gap:2px;padding:0 5px;border-radius:3px;background:${col === '#089981' ? 'rgba(8,153,129,0.14)' : (col === '#8b5cf6' ? 'rgba(139,92,246,0.14)' : 'rgba(242,54,69,0.14)')};color:${col};border:1px solid ${col === '#089981' ? 'rgba(8,153,129,0.4)' : (col === '#8b5cf6' ? 'rgba(139,92,246,0.4)' : 'rgba(242,54,69,0.4)')};font-weight:700;" title="${escHtml(lbl)} executed">✓ ${txt} (Hit)</span>`;
                                    }
                                    return `<span style="color:${col};opacity:${(slExec || tpExec || dynExec) ? '0.68' : '1'};">${txt}</span>`;
                                };
                                const rawTgtParts = [
                                    fmtRawTgt('SL', Number(h.sl || 0), slExec, '#f23645', Boolean(h.stealth_sl)),
                                    fmtRawTgt('⚡Dyn', Number(h.dyn_sl || 0), dynExec, '#8b5cf6', false),
                                    fmtRawTgt('TP', Number(h.tp || 0), tpExec, '#089981', Boolean(h.stealth_tp)),
                                    rHit === 'so' ? `<span style="color:#f23645;font-weight:700;">⚡ SO</span>` : ''
                                ].filter(Boolean);
                                hasRawSltp = rawTgtParts.length > 0;
                                slTpHtml = hasRawSltp
                                    ? `<span class="tv-bp-hist-sltp" style="font-size:11px;display:inline-flex;align-items:center;flex-wrap:wrap;gap:5px;">${rawTgtParts.join(`<span style="color:${theme.muted};opacity:0.45;">·</span>`)}</span>`
                                    : `<span style="color:${theme.muted};">—</span>`;
                            }
                            const isBuy = String(h.type || '').toUpperCase() === 'BUY';
                            const sideBadge = isFyers
                                ? `<span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(h.type || 'TRADE')}</span>`
                                : `${escHtml(h.type || 'TRADE')}${h.entry ? ` <span style="color:${theme.muted};font-size:10.5px;">(${escHtml(h.entry)})</span>` : ''}`;
                            const tMs = h.closeTime || h.close_ts || h.close_time || h.time;
                            const timeDisp = tMs > 0 ? this.formatHistoryTime(tMs, snap, h) : (h.orderDateTime || '—');
                            const rawGross = h.gross_profit != null ? Number(h.gross_profit) : prof;
                            return `
                                <tr class="tv-bp-hist-row" data-hist-idx="${rIdx}" data-symbol="${escHtml(h.symbol || '')}" title="Click to jump chart to execution candle">
                                    <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(h.symbol || '—')}</strong> <span style="color:${theme.muted};font-size:11px;">#${escHtml(h.ticket || h.tradeNumber || h.deal || '')}${h.orderNumber ? ` · Ord #${escHtml(h.orderNumber)}` : ''}</span></td>
                                    ${showProd ? `<td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(h.productType || '—')}</span></td>` : ''}
                                    <td data-col="side" style="border-bottom:1px solid ${theme.border};">${sideBadge}</td>
                                    <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${(isFyers && window.TVFyersHistoryReconcile && qtyVal > 0) ? window.TVFyersHistoryReconcile.formatQtyCell({ item: h, totalQtyOverride: qtyVal, positions: snap.positions, qtyDec, theme, isFyers: true }) : escHtml(qtyVal || '—')}</td>
                                    ${isFyers ? `
                                        <td data-col="px" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${escHtml(snap.currencySym || '₹')}${fmtNum(pxVal, 2)}${rEBadge ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(rEBadge, false)}">${escHtml(rEBadge)}</span>` : ''}${rXBadge && pxVal !== Number(h.open_price || 0) ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(rXBadge, true)}">${escHtml(rXBadge)}</span>` : ''}</span>${Number(h.open_price || 0) > 0 && pxVal > 0 && Number(h.open_price) !== pxVal ? `<span class="tv-bp-hist-submeta" style="color:${theme.muted};">In ${fmtNum(h.open_price, pxDec)} → Out ${fmtNum(pxVal, pxDec)}</span>` : ''}</span></td>
                                        <td data-col="val" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${escHtml(snap.currencySym || '₹')}${fmtNum(valAmt, 2)}</span>${slTpHtml ? `<span class="tv-bp-hist-submeta">${slTpHtml}</span>` : ''}</span></td>
                                        <td data-col="fee" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;color:${comm < -0.004 ? '#f23645' : theme.muted};" title="${escHtml(rawCommTip)}"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${comm !== 0 ? fmtSignedMoney(comm, snap.currencySym || '₹') : `${escHtml(snap.currencySym || '₹')}0`}</span>${rawFeeInline}</span></td>
                                    ` : `
                                        <td data-col="open" style="border-bottom:1px solid ${theme.border};"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${h.open_price ? fmtNum(h.open_price, pxDec) : '—'}${rEBadge ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(rEBadge, false)}">${escHtml(rEBadge)}</span>` : ''}</span>${rProv.entryAsked > 0 && h.open_price > 0 && Math.abs(rProv.entryAsked - Number(h.open_price)) > 1e-6 ? `<span class="tv-bp-hist-submeta" style="color:#d97706;">Ask ${fmtNum(rProv.entryAsked, pxDec)}</span>` : ''}</span></td>
                                        <td data-col="close" style="border-bottom:1px solid ${theme.border};"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${pxVal ? fmtNum(pxVal, pxDec) : '—'}${rXBadge ? ` <span class="tv-bp-hist-method-tag" style="${methodChipStyle(rXBadge, true)}">${escHtml(rXBadge)}</span>` : ''}</span>${rProv.exitAsked > 0 && pxVal > 0 && Math.abs(rProv.exitAsked - pxVal) > 1e-6 ? `<span class="tv-bp-hist-submeta" style="color:#d97706;">Ask ${fmtNum(rProv.exitAsked, pxDec)}</span>` : ''}</span></td>
                                        <td data-col="sltp" class="${hasRawSltp ? '' : 'tv-bp-hist-empty-sltp'}" style="border-bottom:1px solid ${theme.border};">${slTpHtml}</td>
                                        ${showSwap ? `<td data-col="swap" style="border-bottom:1px solid ${theme.border};color:${swp < -0.004 ? '#f23645' : theme.muted};">${swp !== 0 ? fmtSignedMoney(swp, snap.currencySym) : `${snap.currencySym}0.00`}</td>` : ''}
                                        <td data-col="fee" style="border-bottom:1px solid ${theme.border};color:${comm < -0.004 ? '#f23645' : theme.muted};"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${comm !== 0 ? fmtSignedMoney(comm, snap.currencySym) : `${snap.currencySym}0.00`}</span>${rawFeeInline}</span></td>
                                        <td data-col="net" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${prof >= 0 ? '#089981' : '#f23645'};"><span style="display:inline-flex;flex-direction:column;vertical-align:top;"><span>${fmtSignedMoney(prof, snap.currencySym)}</span>${Math.abs(rawGross - prof) >= 0.005 ? `<span class="tv-bp-hist-submeta" style="color:${theme.muted};font-weight:500;">Gross ${fmtSignedMoney(rawGross, snap.currencySym)}</span>` : ''}</span></td>
                                    `}
                                    <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;font-variant-numeric:tabular-nums;">${escHtml(timeDisp)}</td>
                                    <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                        <span style="display:inline-flex;align-items:center;gap:4px;">
                                            <button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-hist-chart-btn" data-hist-idx="${rIdx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Show on chart">${BP_SVG.chart}<span>Chart</span></button>
                                            <button type="button" class="tv-bp-btn tv-bp-btn-primary tv-bp-hist-replay-btn" data-hist-idx="${rIdx}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Replay &amp; trade this setup live">${BP_SVG.replay}<span>Replay</span></button>
                                        </span>
                                    </td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>${histPager}
            `;
        }

        renderPnlAnalyticsView(brokerKey, snap, theme, thStyle) {
            if (!window.TVPnlAnalytics || typeof window.TVPnlAnalytics.renderPanelHtml !== 'function') {
                return `<div style="padding:28px;text-align:center;color:${theme.muted};">Loading P&amp;L Analytics module…</div>`;
            }
            const pairedAll = this.getPairedHistoryRows(brokerKey, snap);
            const hasSymFilter = Boolean((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim());
            const hasDateFilter = Boolean(this.historyFromDate || this.historyToDate);
            const rowMatchesAll = (r) => (!hasSymFilter || this.matchesSymbolFilter(r.symbol)) && (!hasDateFilter || this.matchesHistoryDateFilter(r));
            const rows = (pairedAll || snap.history || []).filter(rowMatchesAll);
            const serverOffSec = snap.targetAccount ? Number(snap.targetAccount.tzOffsetSec || 0) : 0;
            const out = window.TVPnlAnalytics.renderPanelHtml({
                brokerKey,
                rows,
                snap,
                theme,
                state: {
                    granularity: this.pnlGranularity || 'month',
                    equityMode: this.pnlEquityMode || 'sequence',
                    mobSection: this.pnlMobSection || 'all',
                    tzMode: this.historyTzMode || 'ist',
                    serverOffSec,
                    fromDate: this.historyFromDate || '',
                    toDate: this.historyToDate || '',
                    selectedPeriodKey: this.pnlSelectedPeriodKey || '',
                    inspectedTrade: this.pnlInspectedTrade || null,
                    inspectReturnContext: (this._pnlInspectReturn && this.pnlInspectedTrade)
                        ? { label: this._pnlInspectReturn.subTab === 'orders' ? 'Back to Orders' : 'Back to History' }
                        : null,
                    symbolFilter: this.symbolFilter || '', tableState: this.pnlTableState || null, tradesPage: this.getPg('pnl_trades', 100).page, tradesPageSize: this.getPg('pnl_trades', 100).pageSize, symbolsPage: this.getPg('pnl_symbols', 100).page, symbolsPageSize: this.getPg('pnl_symbols', 100).pageSize, periodsPage: this.getPg('pnl_periods', 100).page, periodsPageSize: this.getPg('pnl_periods', 100).pageSize, selectedSymbols: this.selectedSymbols ? Array.from(this.selectedSymbols) : []
                },
                formatTime: (tMs, ref) => this.formatHistoryTime(tMs, snap, ref),
                fmtDur: (ms) => (window.TVPropAudit && typeof window.TVPropAudit.fmtDuration === 'function' ? window.TVPropAudit.fmtDuration(ms) : ''),
                thStyle,
                isFullscreen: Boolean(window.TVBottomDock && window.TVBottomDock.isFullscreen)
            });
            this._pnlShownTrades = out.shownTrades || [];
            this._pnlIsPaired = Boolean(pairedAll);
            return out.html;
        }

        classifyLedgerEntry(le) {
            if (window.FyersAPI && typeof window.FyersAPI.classifyLedgerEntry === 'function') {
                return window.FyersAPI.classifyLedgerEntry(le);
            }
            const txU = String((le && le.transactionType) || '').toUpperCase();
            return { id: 'other', label: txU && txU !== 'ENTRY' ? txU : 'Other' };
        }

        renderFyersLedgerView(snap, theme, thStyle) {
            const hm = snap.historyMeta || {};
            const ss = hm.syncState || {};
            const allEntries = Array.isArray(snap.historyLedger) ? snap.historyLedger : [];
            if ((hm.reportsLoading || hm.loading) && !allEntries.length) {
                const pct = Math.max(5, Math.min(99, Math.round(Number(ss.pct || 12))));
                const msg = hm.syncProgress || 'Regulated background sync in progress (respecting FYERS rate limits)…';
                return `
                    <div style="padding:28px 20px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:10px;max-width:420px;margin:0 auto;">
                        <div style="font-weight:700;color:${theme.text};font-size:12.5px;">Syncing FYERS Official Ledger</div>
                        <div style="font-size:11.5px;color:${ss.paused ? '#d97706' : theme.muted};">${escHtml(msg)}</div>
                        <div style="width:100%;height:4px;border-radius:99px;background:${theme.border};overflow:hidden;">
                            <div style="height:100%;width:${pct}%;background:${ss.paused ? '#f59e0b' : theme.accent};transition:width 0.25s ease;"></div>
                        </div>
                    </div>
                `;
            }
            if (!allEntries.length && !hm.reportsLoadedOnce) {
                return `
                    <div style="padding:32px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:10px;">
                        <span>Load your FYERS Official Ledger statement (Funds Added, Withdrawn, Trade Settlements, DP/Margin Charges &amp; Running Balance).</span>
                        <button type="button" class="tv-bp-btn tv-bp-fyers-ledger-sync" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">${BP_SVG.sync}<span>Load Official Ledger Statement</span></button>
                    </div>
                `;
            }
            const q = String(this.symbolFilter || '').trim().toLowerCase();
            const hasDateFilter = Boolean(this.historyFromDate || this.historyToDate);
            const dateBaseEntries = allEntries.filter((le) => {
                if (hasDateFilter && !this.matchesHistoryDateFilter(le)) return false;
                return true;
            });

            // Build dynamic category list across entries matching current date filter
            const catOrder = ['funds_in', 'funds_out', 'internal_transfer', 'settlement', 'dp_charges', 'charges_fees', 'opening_balance', 'other'];
            const catMap = new Map();
            for (const le of (dateBaseEntries.length ? dateBaseEntries : allEntries)) {
                const cat = this.classifyLedgerEntry(le);
                const cur = catMap.get(cat.id) || { id: cat.id, label: cat.label, count: 0 };
                cur.count += 1;
                catMap.set(cat.id, cur);
            }
            const catList = Array.from(catMap.values()).sort((a, b) => {
                const ia = catOrder.indexOf(a.id);
                const ib = catOrder.indexOf(b.id);
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            });
            this._fyersLedgerLastCategories = catList.map((c) => c.id);

            const selTypes = this.fyersLedgerSelectedTypes instanceof Set ? this.fyersLedgerSelectedTypes : null;
            const isNoneSelected = selTypes !== null && selTypes.size === 0;
            const isAllSelected = selTypes === null || (catList.length > 0 && catList.every((c) => selTypes.has(c.id)));
            const txMode = this.fyersLedgerTxFilter || 'all';

            const filtered = dateBaseEntries.filter((le) => {
                if (txMode === 'credit' && !(Number(le.credit) > 0)) return false;
                if (txMode === 'debit' && !(Number(le.debit) > 0)) return false;
                if (selTypes !== null) {
                    const cat = this.classifyLedgerEntry(le);
                    if (!selTypes.has(cat.id)) return false;
                }
                if (q) {
                    const cat = this.classifyLedgerEntry(le);
                    const hay = `${le.dateStr || ''} ${le.voucherNumber || ''} ${le.transactionType || ''} ${cat.label} ${le.description || ''}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            });

            // Accurate accounting summary over the active date window + filtered rows breakdown
            const ledSum = (snap.reportsSummary && snap.reportsSummary.ledger) || {};
            const useGlobalSummary = !hasDateFilter && Boolean(ledSum && (ledSum.closing_balance != null || ledSum.opening_balance != null));
            let closeBal = 0;
            let openBal = 0;
            let fundsAdded = 0;
            let fundsWithdrawn = 0;
            if (useGlobalSummary) {
                closeBal = Number(ledSum.closing_balance || 0);
                openBal = Number(ledSum.opening_balance || 0);
                fundsAdded = Number(ledSum.funds_added || 0);
                fundsWithdrawn = Number(ledSum.funds_withdrawn || 0);
            } else if (dateBaseEntries.length > 0) {
                const newest = dateBaseEntries[0];
                const oldest = dateBaseEntries[dateBaseEntries.length - 1];
                closeBal = Number(newest.runningBalance || 0);
                openBal = Number(oldest.runningBalance || 0) - Number(oldest.credit || 0) + Number(oldest.debit || 0);
                for (const le of dateBaseEntries) {
                    const cat = this.classifyLedgerEntry(le);
                    if (cat.id === 'funds_in') fundsAdded += Number(le.credit || 0);
                    else if (cat.id === 'funds_out') fundsWithdrawn += Number(le.debit || 0);
                }
            }
            const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
            const netFundsFlow = r2(fundsAdded - fundsWithdrawn);
            const actualNetChange = r2(closeBal - openBal);
            const tradingFeesNet = r2(actualNetChange - netFundsFlow);
            const offScoped = (window.TVPnlAnalytics && typeof window.TVPnlAnalytics.resolveFyersScopedOfficial === 'function')
                ? window.TVPnlAnalytics.resolveFyersScopedOfficial(snap, this.historyFromDate || '', this.historyToDate || '')
                : null;
            let taggedNonTrade = 0;
            let taggedNonTradeCnt = 0;
            for (const le of dateBaseEntries) {
                const cat = this.classifyLedgerEntry(le);
                if (cat.id === 'dp_charges' || cat.id === 'charges_fees') {
                    taggedNonTrade += Number(le.credit || 0) - Number(le.debit || 0);
                    taggedNonTradeCnt += 1;
                }
            }
            taggedNonTrade = r2(taggedNonTrade);
            const offTradeNet = (offScoped && offScoped.hasOffReal && offScoped.offNet !== null && !offScoped.isPartialRealRange) ? offScoped.offNet : null;
            const otherLedgerAdj = (offTradeNet !== null) ? r2(tradingFeesNet - offTradeNet - taggedNonTrade) : 0;

            const nonOpenRows = filtered.filter((l) => this.classifyLedgerEntry(l).id !== 'opening_balance');
            const flowRows = nonOpenRows.length > 0 ? nonOpenRows : filtered;
            const exclOpenCnt = filtered.length - flowRows.length;
            const totalCreditFilt = r2(flowRows.reduce((s, l) => s + Number(l.credit || 0), 0));
            const totalDebitFilt = r2(flowRows.reduce((s, l) => s + Number(l.debit || 0), 0));
            const filteredNet = r2(totalCreditFilt - totalDebitFilt);
            const creditCnt = flowRows.filter((l) => Number(l.credit || 0) > 0).length;
            const debitCnt = flowRows.filter((l) => Number(l.debit || 0) > 0).length;
            const hasSubFilter = hasDateFilter || txMode !== 'all' || !isAllSelected || Boolean(q);
            const fmtSignedInr = (val) => `${val >= 0 ? '+' : '-'}₹${fmtNum(Math.abs(val), 2)}`;
            const cardStyle = `border:1px solid ${theme.border};background:${theme.bg};`;
            const chipBase = (on) => `height:23px;min-block-size:23px;padding:0 9px;border-radius:999px;border:1px solid ${on ? theme.accent : theme.border};background:${on ? (theme.isDark ? 'rgba(41,98,255,0.22)' : 'rgba(41,98,255,0.10)') : theme.bg};color:${on ? theme.accent : theme.muted};font-size:10.5px;font-weight:600;cursor:pointer;`;

            const typeChipsHtml = catList.length > 0 ? `
                <div class="tv-bp-ledger-chips" style="padding:6px 14px;display:flex;align-items:center;flex-wrap:wrap;gap:5px;background:${theme.bg};border-bottom:1px solid ${theme.border};font-size:11px;">
                    <span style="color:${theme.muted};font-size:10.5px;font-weight:600;margin-right:2px;">Entry Types:</span>
                    <button type="button" class="tv-bp-btn tv-bp-ledger-cat-all" style="${chipBase(isAllSelected)}" title="Select all ledger entry types">All</button>
                    <button type="button" class="tv-bp-btn tv-bp-ledger-cat-none" style="${chipBase(isNoneSelected)}" title="Deselect all types to pick one or more cleanly">None</button>
                    <span class="tv-bp-sep" style="background:${theme.border};margin:0 2px;"></span>
                    ${catList.map((c) => {
                        const on = selTypes === null || selTypes.has(c.id);
                        return `<button type="button" class="tv-bp-btn tv-bp-ledger-cat-btn" data-cat-id="${escHtml(c.id)}" aria-pressed="${on ? 'true' : 'false'}" style="${chipBase(on)}" title="Toggle ${escHtml(c.label)} entries">${on ? BP_SVG.check : ''}<span>${escHtml(c.label)}</span> <span style="opacity:0.7;">(${c.count})</span></button>`;
                    }).join('')}
                    ${hasSubFilter ? `<span style="margin-left:auto;color:${theme.muted};font-size:10.5px;">Showing <strong>${filtered.length}</strong> / ${allEntries.length} rows</span>` : ''}
                </div>
            ` : '';

            const tradeSubParts = [];
            if (offTradeNet !== null) tradeSubParts.push(`Official ${fmtSignedInr(offTradeNet)}`);
            if (Math.abs(taggedNonTrade) >= 0.01) tradeSubParts.push(`Fees (${taggedNonTradeCnt}) ${fmtSignedInr(taggedNonTrade)}`);
            if (offTradeNet !== null && Math.abs(otherLedgerAdj) >= 0.01) tradeSubParts.push(`Adj ${fmtSignedInr(otherLedgerAdj)}`);
            const tradeSubText = tradeSubParts.length ? tradeSubParts.join(' · ') : 'Realised P&L & DP/AMC fees';

            return `
                <div class="tv-bp-ledger-summary tv-bp-ledger-kpis" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};">
                    <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Closing & Opening balance across ${hasDateFilter ? 'selected range' : 'statement'}">
                        <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">Closing Balance</span>
                        <span class="tv-bp-ledger-kpi-val" style="color:${theme.accent};">₹${fmtNum(closeBal, 2)}</span>
                        <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">Opening ₹${fmtNum(openBal, 2)} · Net Δ <strong style="color:${actualNetChange >= 0 ? '#089981' : '#f23645'};">${fmtSignedInr(actualNetChange)}</strong></span>
                    </div>
                    <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Net Funds Flow = Funds Added minus Funds Withdrawn">
                        <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">Net Funds Flow</span>
                        <span class="tv-bp-ledger-kpi-val" style="color:${netFundsFlow >= 0 ? '#089981' : '#f23645'};">${fmtSignedInr(netFundsFlow)}</span>
                        <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">In <span style="color:#089981;">+₹${fmtNum(fundsAdded, 2)}</span> · Out <span style="color:${fundsWithdrawn > 0 ? '#f23645' : theme.muted};">${fundsWithdrawn > 0 ? `-₹${fmtNum(fundsWithdrawn, 2)}` : '₹0.00'}</span></span>
                    </div>
                    <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Actual Net Change (${fmtSignedInr(actualNetChange)}) − Net Funds Flow (${fmtSignedInr(netFundsFlow)}) = ${fmtSignedInr(tradingFeesNet)}">
                        <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">Trading &amp; Fees Net</span>
                        <span class="tv-bp-ledger-kpi-val" style="color:${tradingFeesNet >= 0 ? '#089981' : '#f23645'};">${fmtSignedInr(tradingFeesNet)}</span>
                        <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};" title="${escHtml(tradeSubText)}">${escHtml(tradeSubText)}</span>
                    </div>
                    <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Sum of Credits and Debits across currently visible filtered rows${exclOpenCnt > 0 ? ` (excludes ${exclOpenCnt} FY carry-forward Opening Balance memo row${exclOpenCnt > 1 ? 's' : ''})` : ''}">
                        <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">${hasSubFilter ? 'Filtered Flow' : 'Ledger Total Flow'}</span>
                        <span class="tv-bp-ledger-kpi-val" style="color:${filteredNet >= 0 ? '#089981' : '#f23645'};">${fmtSignedInr(filteredNet)}</span>
                        <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">Cr <span style="color:#089981;">+₹${fmtNum(totalCreditFilt, 2)}</span> (${creditCnt}) · Dr <span style="color:#f23645;">-₹${fmtNum(totalDebitFilt, 2)}</span> (${debitCnt})${exclOpenCnt > 0 ? ' · excl. Open Bal' : ''}</span>
                    </div>
                </div>
                ${typeChipsHtml}
                ${!filtered.length ? `<div style="padding:28px;text-align:center;color:${theme.muted};">${isNoneSelected ? 'No ledger entry types selected — click <strong>All</strong> or pick one or more entry types above.' : 'No ledger entries match the active Type / Date / Search filters.'}</div>` : (() => {
                    const flPgSt = this.getPg('fyers_ledger', 100);
                    const flPg = window.TVBrokerUIKit?.paginate ? window.TVBrokerUIKit.paginate(filtered, flPgSt.page, flPgSt.pageSize) : { rows: filtered.slice(0, 100), total: filtered.length, page: 1, pageSize: 100, totalPages: 1, start: 0, end: Math.min(filtered.length, 100) };
                    const flPager = window.TVBrokerUIKit?.renderPaginationHtml?.('fyers_ledger', flPg, theme) || '';
                    return `
                    <table class="tv-bp-table tv-bp-ledger-table">
                        <thead><tr>
                            <th style="${thStyle}">Date</th><th style="${thStyle}">Voucher #</th><th style="${thStyle}">Category / Type</th><th style="${thStyle}">Narration / Description</th><th class="tv-bp-ledger-num" style="${thStyle}">Credit</th><th class="tv-bp-ledger-num" style="${thStyle}">Debit</th><th class="tv-bp-ledger-num" style="${thStyle}">Running Balance</th>
                        </tr></thead>
                        <tbody>
                            ${flPg.rows.map((l) => {
                                const cat = this.classifyLedgerEntry(l);
                                const txRaw = String(l.transactionType || '').trim();
                                return `
                                    <tr>
                                        <td style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;white-space:nowrap;">${escHtml(l.dateStr || '—')}</td>
                                        <td style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;white-space:nowrap;">${escHtml(l.voucherNumber || '—')}</td>
                                        <td style="border-bottom:1px solid ${theme.border};white-space:nowrap;">
                                            <span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(cat.label)}</span>
                                            ${txRaw && txRaw.toUpperCase() !== cat.label.toUpperCase() ? `<span style="color:${theme.muted};font-size:10px;margin-left:3px;">(${escHtml(txRaw)})</span>` : ''}
                                        </td>
                                        <td class="tv-bp-ledger-desc" style="border-bottom:1px solid ${theme.border};" title="${escHtml(l.description || '')}">${escHtml(l.description || '—')}</td>
                                        <td class="tv-bp-ledger-num${l.credit > 0 ? '' : ' tv-bp-led-empty'}" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${l.credit > 0 ? '#089981' : theme.muted};">${l.credit > 0 ? `+₹${fmtNum(l.credit, 2)}` : '—'}</td>
                                        <td class="tv-bp-ledger-num${l.debit > 0 ? '' : ' tv-bp-led-empty'}" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${l.debit > 0 ? '#f23645' : theme.muted};">${l.debit > 0 ? `-₹${fmtNum(l.debit, 2)}` : '—'}</td>
                                        <td class="tv-bp-ledger-num" style="border-bottom:1px solid ${theme.border};font-weight:700;">₹${fmtNum(l.runningBalance || 0, 2)}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>${flPager}`;
                })()}
            `;
        }

        renderBodyHtml(brokerKey, snap, activeSub, positions, orders, theme) {
            const thStyle = `background:${theme.subBg};color:${theme.muted};box-shadow:inset 0 -1px 0 ${theme.border};`;
            const paperIsFyers = brokerKey === 'paper' && (snap.paperUiStyle === 'fyers' || snap.executionMode === 'fyers');

            if (activeSub === 'activity') {
                return this.renderActivityBodyHtml(brokerKey, snap, theme, thStyle);
            }

            if (activeSub === 'bulk_ledger') return (window.TVBulkOrderLedger && window.TVBulkOrderLedger.renderPanelTabHtml) ? window.TVBulkOrderLedger.renderPanelTabHtml(theme, this.bulkLedgerFilter || 'all', this.symbolFilter, this.getPg('bulk_ledger', 50)) : `<div style="padding:20px;text-align:center;color:${theme.muted};font-size:12px;">Loading Bulk Ledger…</div>`;

            if (brokerKey === 'fyers' || (paperIsFyers && (activeSub === 'trades' || (activeSub === 'history' && this.fyersHistoryMode === 'orders')))) {
                return this.renderFyersBodyHtml(snap, activeSub, positions, orders, theme, thStyle);
            }

            if (activeSub === 'all_accounts' && brokerKey === 'paper') {
                const targetId = snap.targetAccount ? String(snap.targetAccount.id) : 'paper_default';
                const activeId = String(snap.activeAccountId || 'paper_default');
                const pt = window.PaperTrading;
                return `
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Account</th><th style="${thStyle}">Accounting Mode</th><th style="${thStyle}">Currency</th><th style="${thStyle}">Status</th><th style="${thStyle}">Balance</th><th style="${thStyle}">Equity</th><th style="${thStyle}">Floating PnL</th><th style="${thStyle}">Open / Ord</th><th style="${thStyle}text-align:right;">Manage</th>
                        </tr></thead>
                        <tbody>
                            ${(snap.accounts || []).map((a) => {
                                const aid = String(a.id);
                                const mode = (pt && typeof pt.getExecutionMode === 'function') ? pt.getExecutionMode(aid) : (a.executionMode || 'hybrid');
                                const modeLabel = mode === 'fyers' ? 'FYERS Net' : (mode === 'hybrid' ? 'Hybrid 1-Way' : 'MT5 Hedge');
                                const modeBg = mode === 'fyers' ? 'rgba(41,98,255,0.12)' : (mode === 'hybrid' ? 'rgba(124,58,237,0.12)' : theme.pillBg);
                                const modeCol = mode === 'fyers' ? theme.accent : (mode === 'hybrid' ? '#7c3aed' : theme.text);
                                const modeBd = mode === 'fyers' ? 'rgba(41,98,255,0.35)' : (mode === 'hybrid' ? 'rgba(124,58,237,0.35)' : theme.border);
                                const isTabAct = aid === activeId;
                                const isInsp = aid === targetId;
                                const inspectScope = isInsp ? (snap.paperScope || 'main') : 'main';
                                const pSum = (pt && typeof pt.getAccountSummary === 'function') ? pt.getAccountSummary(aid, inspectScope) : null;
                                const cur = String(a.currency || 'USD').toUpperCase();
                                const curSym = cur === 'INR' ? '₹' : (cur === 'EUR' ? '€' : (cur === 'GBP' ? '£' : (cur === 'JPY' ? '¥' : '$')));
                                const bal = Number(pSum ? pSum.balance : (a.balance || 0));
                                const eq = Number(pSum ? pSum.equity : (a.equity || bal));
                                const fPnl = Number(pSum ? pSum.floatingPnl : 0);
                                const pnlCol = fPnl >= 0 ? '#089981' : '#f23645';
                                const mScope = a.mainScope || { posCount: Array.isArray(a.positions) ? a.positions.length : 0, ordCount: Array.isArray(a.orders) ? a.orders.length : 0 };
                                const rScope = a.replayScope || null;
                                const mainCntHtml = `${mScope.posCount} pos / ${mScope.ordCount} ord`;
                                const repCntHtml = (rScope && (rScope.posCount > 0 || rScope.ordCount > 0 || a.replayPermission === 'both_isolated' || a.replayPermission === 'all_isolated'))
                                    ? `<div style="margin-top:2px;"><button type="button" class="tv-bp-btn tv-bp-paper-inspect-acc" data-account="${escHtml(aid)}" data-scope="replay" data-subtab="${rScope.ordCount > 0 && rScope.posCount === 0 ? 'orders' : 'positions'}" style="height:18px;padding:0 6px;font-size:10px;background:${(rScope.posCount + rScope.ordCount) > 0 ? 'rgba(245,158,11,0.14)' : 'rgba(124,58,237,0.10)'};color:${(rScope.posCount + rScope.ordCount) > 0 ? '#d97706' : '#7c3aed'};border-color:${(rScope.posCount + rScope.ordCount) > 0 ? 'rgba(245,158,11,0.4)' : 'rgba(124,58,237,0.28)'};">Replay: ${rScope.posCount}P / ${rScope.ordCount}O</button></div>`
                                    : '';
                                const bScope = a.backtestScope || null;
                                const btCntHtml = (bScope && (bScope.posCount > 0 || bScope.ordCount > 0 || a.replayPermission === 'all_isolated'))
                                    ? `<div style="margin-top:2px;"><button type="button" class="tv-bp-btn tv-bp-paper-inspect-acc" data-account="${escHtml(aid)}" data-scope="backtest" data-subtab="positions" style="height:18px;padding:0 6px;font-size:10px;background:rgba(37,99,235,0.10);color:#2563eb;border-color:rgba(37,99,235,0.28);">BT: ${bScope.posCount}P / ${bScope.ordCount}O</button></div>`
                                    : '';
                                return `
                                    <tr style="background:${isInsp ? (theme.isDark ? 'rgba(41,98,255,0.08)' : 'rgba(41,98,255,0.04)') : 'transparent'};">
                                        <td data-col="acct" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(a.name || a.nickname || aid)}</strong> ${isTabAct ? `<span class="tv-bp-pill" style="background:rgba(124,58,237,0.14);color:#7c3aed;">Tab Active</span>` : ''}</td>
                                        <td data-col="mode" style="border-bottom:1px solid ${theme.border};"><button type="button" class="tv-bp-btn tv-bp-paper-acc-mode" data-account="${escHtml(aid)}" style="height:22px;min-block-size:22px;padding:0 8px;background:${modeBg};color:${modeCol};border-color:${modeBd};font-weight:700;" title="Cycle MT5 Hedge / FYERS Net / Hybrid 1-Way">${modeLabel}</button></td>
                                        <td data-col="curr" style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(cur)} · 1:${escHtml(a.leverage || 100)}</td>
                                        <td data-col="status" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:rgba(124,58,237,0.12);color:#7c3aed;">PAPER</span></td>
                                        <td data-col="bal" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${curSym}${fmtNum(bal)}</td>
                                        <td data-col="eq" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;"><strong>${curSym}${fmtNum(eq)}</strong></td>
                                        <td data-col="net" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${pnlCol};font-variant-numeric:tabular-nums;">${fmtSignedMoney(fPnl, curSym)}</td>
                                        <td data-col="cnt" style="border-bottom:1px solid ${theme.border};">${mainCntHtml}${repCntHtml}${btCntHtml}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                            ${(() => {
                                                const accElig = (pt && typeof pt.isAccountEligibleForChart === 'function')
                                                    ? pt.isAccountEligibleForChart(aid)
                                                    : { ok: true, reason: '' };
                                                return `
                                                    <button type="button" class="tv-bp-btn tv-bp-paper-inspect-acc" data-account="${escHtml(aid)}" data-scope="main" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Inspect</button>
                                                    ${!isTabAct ? `<button type="button" class="tv-bp-btn tv-bp-paper-activate-acc" data-account="${escHtml(aid)}" ${!accElig.ok ? `disabled title="${escHtml(accElig.reason)}" style="opacity:0.5;cursor:not-allowed;background:${theme.pillBg};color:${theme.muted};border-color:${theme.border};"` : 'style="background:#7c3aed;color:#fff;"'}>${!accElig.ok ? '🔒 Locked' : 'Use on Tab'}</button>` : ''}
                                                    <button type="button" class="tv-bp-btn tv-bp-paper-edit-acc" data-account="${escHtml(aid)}" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">${String(aid || '').startsWith('paper_temp_') ? 'Account' : 'Rules'}</button>
                                                `;
                                            })()}
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                    ${this.renderPaperAllAccountsActiveHtml(snap, theme, thStyle)}
                    ${this.renderArchivedAccountsSection('paper', theme, thStyle)}
                `;
            }

            if (activeSub === 'positions' && paperIsFyers) {
                const otherPaperBannerHtml = this.renderPaperOtherActiveBannerHtml(snap, theme, 'positions');
                if (!positions.length) {
                    if (snap.positions.length > 0 && ((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim())) {
                        return `
                            ${otherPaperBannerHtml}
                            <div style="padding:28px 16px;display:flex;flex-direction:column;align-items:center;gap:8px;color:${theme.muted};">
                                <span>No open paper positions matching the active symbol filter.</span>
                                <button type="button" class="tv-bp-btn tv-bp-filter-clear" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:26px;padding:0 12px;">Clear Filter</button>
                            </div>
                        `;
                    }
                    return `
                        ${otherPaperBannerHtml}
                        <div style="padding:32px 16px;display:flex;flex-direction:column;align-items:center;gap:10px;color:${theme.muted};">
                            <span>No open netted positions on <strong>${escHtml((snap.targetAccount && (snap.targetAccount.nickname || snap.targetAccount.id)) || 'PAPER')}</strong></span>
                            <button type="button" class="tv-bp-btn tv-bp-new-order" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">+ New Order</button>
                        </div>
                    `;
                }
                const targetId = snap.targetAccount ? String(snap.targetAccount.id || '') : '';
                const densePos = this.isMobDenseRows(brokerKey, positions.length);
                const pPg = window.TVBrokerUIKit?.paginate?.(positions, this.getPg(`${brokerKey}:positions`, 50).page, this.getPg(`${brokerKey}:positions`, 50).pageSize) || { rows: positions.slice(0, 50) };
                const shownPositions = pPg.rows, posPager = window.TVBrokerUIKit?.renderPaginationHtml?.(`${brokerKey}:positions`, pPg, theme) || '';
                return `
                    ${otherPaperBannerHtml}
                    <table class="tv-bp-table tv-bp-mob-cards tv-bp-mob-pos${densePos ? ' tv-bp-mob-dense' : ''}">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Net Pos</th><th style="${thStyle}">Product</th><th style="${thStyle}">Side</th><th style="${thStyle}">Net Qty (B/S)</th><th style="${thStyle}">Avg Price</th><th style="${thStyle}">LTP</th><th style="${thStyle}">TP</th><th style="${thStyle}">SL / Dyn SL</th><th style="${thStyle}">Realized</th><th style="${thStyle}">Unrealized</th><th style="${thStyle}">${this.renderUpdatedHeaderBtnHtml(snap, theme, 'Updated')}</th><th style="${thStyle}text-align:center;">Actions</th>
                        </tr></thead>
                        <tbody>
                            ${shownPositions.map((p) => {
                                const isBuy = String(p.type || 'BUY').toUpperCase() === 'BUY';
                                const accId = p.account_id ? String(p.account_id) : targetId;
                                const unReal = Number(p.profit || 0);
                                const realPnl = Number(p.realized_profit || 0);
                                const livePx = Number(p.current_price || p.open_price || 0);
                                const rCol = realPnl >= 0 ? '#089981' : '#f23645';
                                const uCol = unReal >= 0 ? '#089981' : '#f23645';
                                const netQtySigned = isBuy ? Number(p.lots || 0) : -Number(p.lots || 0);
                                const buyQ = Number(p.buyQty || (isBuy ? p.lots : 0) || 0);
                                const sellQ = Number(p.sellQty || (!isBuy ? p.lots : 0) || 0);
                                const tpEff = this.getEffectiveTarget(p, 'tp', accId);
                                const slEff = this.getEffectiveTarget(p, 'sl', accId);
                                const tpCellHtml = tpEff.price > 0 ? `${fmtNum(tpEff.price, 2)}${tpEff.stealth ? ' <span title="Stealth Hidden TP" style="font-size:10px;">🥷</span>' : ''}` : '—';
                                const slCellHtml = slEff.price > 0 ? `${fmtNum(slEff.price, 2)}${slEff.stealth ? ' <span title="Stealth Hidden SL" style="font-size:10px;">🥷</span>' : ''}` : '—';
                                const dynRule = this.getDynRule(p, accId);
                                const dynTag = (dynRule && Number(dynRule.trigger_price) > 0)
                                    ? ` <span class="tv-bp-pill tv-bp-dbl-edit" data-edit-kind="pos" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-field="dynTrigger" title="Double-click to edit Dynamic SL Trigger" style="background:rgba(139,92,246,0.14);color:#8b5cf6;">⚡ ${fmtNum(dynRule.trigger_price, 2)}</span>`
                                    : '';
                                const rowEditKey = `pos:${p.ticket}`;
                                const revRowKey = `rev:${rowEditKey}`;
                                const isEditing = Boolean(this.inlineDraft && this.inlineDraft.key === rowEditKey);
                                const isReversing = Boolean(this.reverseDockDraft && this.reverseDockDraft.key === revRowKey);
                                const isConfirmDel = this.confirmActionKey === rowEditKey;
                                const dErr = isEditing && this.inlineDraft.err
                                    ? `<div style="color:#f23645;font-size:10px;font-weight:700;">! ${escHtml(this.inlineDraft.err)}</div>`
                                    : (isReversing && this.reverseDockDraft.err ? `<div style="color:#f23645;font-size:10px;font-weight:700;">! ${escHtml(this.reverseDockDraft.err)}</div>` : '');
                                const actionsHtml = isEditing
                                    ? `<span style="display:inline-flex;align-items:center;gap:4px;">
                                           <button type="button" class="tv-bp-btn tv-bp-ed-save" ${this.inlineDraft.saving ? 'disabled' : ''} style="background:#089981;color:#fff;height:23px;min-block-size:23px;padding:0 8px;">${this.inlineDraft.saving ? '<span>Saving…</span>' : `${BP_SVG.check}<span>Save</span>`}</button>
                                           <button type="button" class="tv-bp-btn tv-bp-ed-discard" title="Discard changes" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};width:24px;height:23px;min-block-size:23px;padding:0;">${BP_SVG.undo}</button>
                                       </span>`
                                    : (isReversing
                                        ? this.renderReverseDockHtml(this.reverseDockDraft, theme)
                                        : (isConfirmDel
                                            ? `<button type="button" class="tv-bp-btn tv-bp-pos-close-confirm" data-ticket="${escHtml(p.ticket)}" data-lots="${escHtml(p.lots || '')}" data-account="${escHtml(accId)}" style="background:#f23645;color:#fff;height:22px;min-block-size:22px;padding:0 7px;">${BP_SVG.trash}<span>Confirm Close</span></button>
                                               <button type="button" class="tv-bp-btn tv-bp-confirm-cancel" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.undo}<span>Cancel</span></button>`
                                            : `<button type="button" class="tv-bp-icon-btn tv-bp-sym-chart-btn" data-symbol="${escHtml(p.symbol)}" data-ticket="${escHtml(p.ticket)}" data-row-kind="pos" title="Plot open position on chart" style="color:${theme.accent};">${BP_SVG.chart}</button><button type="button" class="tv-bp-icon-btn tv-bp-pos-edit" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" title="Edit TP / SL / Dyn SL" style="color:${theme.text};">${BP_SVG.edit}</button>
                                               ${this._isHybridExecMode(brokerKey, accId, p.symbol, p) ? '' : `<button type="button" class="tv-bp-icon-btn tv-bp-pos-rev" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" title="Reverse Net Position" style="color:#d97706;">${BP_SVG.rev}</button>`}
                                               <button type="button" class="tv-bp-icon-btn tv-bp-confirm-arm" data-confirm-key="${escHtml(rowEditKey)}" title="Square Off Position" style="color:#f23645;">${BP_SVG.trash}</button>`));
                                const slDblField = (dynRule && Number(dynRule.trigger_price) > 0) ? 'dynHardSl' : 'sl';
                                const rowBg = isEditing ? (theme.isDark ? 'background:rgba(41,98,255,0.12);' : 'background:#eef4ff;') : '';
                                const cellBorder = isEditing ? `1px solid ${theme.accent}` : `1px solid ${theme.border}`;
                                const isExpandedMob = this.expandedMobileRows && this.expandedMobileRows.has(rowEditKey);
                                return `
                                    <tr class="tv-bp-pos-row ${isEditing ? 'tv-bp-inline-edit-row' : ''}${isExpandedMob ? ' tv-bp-mob-row-open' : ''}" data-row-key="${escHtml(rowEditKey)}" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-kind="pos" data-symbol="${escHtml(p.symbol || '')}" style="cursor:pointer;${rowBg}">
                                        <td style="border-bottom:${cellBorder};"><strong>${escHtml(p.symbol)}</strong> <span class="tv-bp-pill" style="background:rgba(124,58,237,0.12);color:#7c3aed;font-size:9.5px;">PAPER</span> <span style="color:${theme.muted};font-size:10.5px;">#${escHtml(p.ticket)}</span>${dErr}</td>
                                        <td style="border-bottom:${cellBorder};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(p.productType || 'INTRADAY')}</span></td>
                                        <td style="border-bottom:${cellBorder};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${isBuy ? 'Long' : 'Short'}</span></td>
                                        <td style="border-bottom:${cellBorder};font-variant-numeric:tabular-nums;"><strong>${escHtml(netQtySigned)}</strong> <span style="color:${theme.muted};font-size:10.5px;">(${escHtml(buyQ)}B/${escHtml(sellQ)}S)</span></td>
                                        <td style="border-bottom:${cellBorder};font-variant-numeric:tabular-nums;">${fmtNum(p.open_price, 2)}</td>
                                        <td class="tv-bp-live-px" style="border-bottom:${cellBorder};color:${this._livePxFlashColors.get(`${brokerKey}:${p.ticket}`) || theme.text};" data-live="pos-px-${escHtml(p.ticket)}">${livePx ? fmtNum(livePx, 2) : '—'}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="pos" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-field="tp"`} style="border-bottom:${cellBorder};">${isEditing ? this.renderInlineTpCellHtml(theme) : tpCellHtml}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="pos" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-field="${slDblField}"`} style="border-bottom:${cellBorder};">${isEditing ? this.renderInlineSlCellHtml(theme) : `${slCellHtml}${dynTag}`}</td>
                                        <td style="border-bottom:${cellBorder};font-variant-numeric:tabular-nums;color:${rCol};">${fmtSignedMoney(realPnl, snap.currencySym)}</td>
                                        <td style="border-bottom:${cellBorder};font-weight:700;color:${uCol};" data-live="pos-pnl-${escHtml(p.ticket)}">${fmtSignedMoney(unReal, snap.currencySym)}</td>
                                        <td style="border-bottom:${cellBorder};">${this.formatUpdatedCellHtml(p, snap, theme)}</td>
                                        <td style="border-bottom:${cellBorder};text-align:center;">${actionsHtml}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>${posPager}
                `;
            }

            if (activeSub === 'orders' && paperIsFyers && this.fyersOrdersShowAll) {
                const otherPaperBannerHtml = this.renderPaperOtherActiveBannerHtml(snap, theme, 'orders');
                const preStatusOrders = (snap.allOrders || snap.orders || []).filter((o) => this.matchesSymbolFilter(o.symbol));
                const shownAll = preStatusOrders.filter((o) => this.matchesFyersOrderStatus(o, this.fyersLiveOrderStatuses));
                if (!shownAll.length) {
                    return preStatusOrders.length > 0
                        ? `${otherPaperBannerHtml}<div style="padding:28px;text-align:center;color:${theme.muted};"><div>No orders match the selected status filter.</div><div style="margin-top:10px;display:inline-flex;gap:6px;"><button type="button" class="tv-bp-btn tv-bp-ord-status-reset" data-scope="live" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Show Executed</button><button type="button" class="tv-bp-btn tv-bp-ord-status-all" data-scope="live" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Show All (${preStatusOrders.length})</button></div></div>`
                        : `${otherPaperBannerHtml}<div style="padding:32px;text-align:center;color:${theme.muted};">No Paper orders placed today yet.</div>`;
                }
                const stBadge = (code) => {
                    if (code === 2) return 'background:rgba(8,153,129,0.14);color:#089981;';
                    if (code === 5) return 'background:rgba(242,54,69,0.14);color:#f23645;';
                    if (code === 1 || code === 7) return `background:${theme.pillBg};color:${theme.muted};`;
                    return `background:rgba(41,98,255,0.12);color:${theme.accent};`;
                };
                return `
                    ${otherPaperBannerHtml}
                    <table class="tv-bp-table tv-bp-mob-gen-cards">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Order ID</th><th style="${thStyle}">Type</th><th style="${thStyle}">Product</th><th style="${thStyle}">Qty (Fill / Rem)</th><th style="${thStyle}">Limit / Stop</th><th style="${thStyle}">Traded Px</th><th style="${thStyle}">Status</th><th style="${thStyle}">Tag</th><th style="${thStyle}">${this.renderUpdatedHeaderBtnHtml(snap, theme, 'Time')}</th><th style="${thStyle};text-align:right;">Chart</th>
                        </tr></thead>
                        <tbody>
                            ${shownAll.slice(0, 150).map((o) => {
                                const isBuy = Number(o.side) === 1;
                                const pxStr = o.limitPrice > 0 ? fmtNum(o.limitPrice, 2) : (o.stopPrice > 0 ? `Tr ${fmtNum(o.stopPrice, 2)}` : 'Market');
                                return `
                                    <tr class="tv-bp-fyers-row" data-symbol="${escHtml(o.symbol)}" data-row-kind="order" style="cursor:pointer;">
                                        <td data-col="sym" style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(o.symbol)}</strong> <span style="color:${theme.muted};font-size:10.5px;">#${escHtml(o.id)}</span></td>
                                        <td data-col="side" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(o.orderType)}</span></td>
                                        <td data-col="prod" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(o.productType || 'INTRADAY')}</span></td>
                                        <td data-col="qty" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatOrderQtyCell(o, snap.positions, theme, 'live') : `<strong>${escHtml(o.qty)}</strong> <span style="color:${theme.muted};font-size:10.5px;">(${escHtml(o.filledQty)}/${escHtml(o.remainingQuantity)})</span>`}</td>
                                        <td data-col="px" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${escHtml(pxStr)}</td>
                                        <td data-col="avg" style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${o.tradedPrice > 0 ? fmtNum(o.tradedPrice, 2) : '—'}</td>
                                        <td data-col="status" style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="${stBadge(o.statusCode)}">${escHtml(o.status)}</span></td>
                                        <td data-col="msg" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;">${escHtml(o.orderTag || o.ordSource || o.message || '—')}</td>
                                        <td data-col="time" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;font-variant-numeric:tabular-nums;">${escHtml(this.formatHistoryTime(o.time || o.ts || o.orderDateTime, snap, o))}</td>
                                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;"><button type="button" class="tv-bp-btn tv-bp-btn-ghost tv-bp-sym-chart-btn" data-symbol="${escHtml(o.symbol)}" data-row-kind="order" style="height:24px;min-block-size:24px;padding:0 8px;font-size:11px;" title="Open ${escHtml(o.symbol)} on chart">${BP_SVG.chart}<span>Chart</span></button></td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }

            if (activeSub === 'positions') {
                const otherPaperBannerHtml = brokerKey === 'paper' ? this.renderPaperOtherActiveBannerHtml(snap, theme, 'positions') : '';
                if (!positions.length) {
                    if (snap.positions.length > 0 && ((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim())) {
                        return `
                            ${otherPaperBannerHtml}
                            <div style="padding:28px 16px;display:flex;flex-direction:column;align-items:center;gap:8px;color:${theme.muted};">
                                <span>No open positions matching the active symbol filter.</span>
                                <button type="button" class="tv-bp-btn tv-bp-filter-clear" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:26px;padding:0 12px;">Clear Filter</button>
                            </div>
                        `;
                    }
                    return `
                        ${otherPaperBannerHtml}
                        <div style="padding:32px 16px;display:flex;flex-direction:column;align-items:center;gap:10px;color:${theme.muted};">
                            <span>No open positions on <strong>${escHtml((snap.targetAccount && (snap.targetAccount.nickname || snap.targetAccount.id)) || brokerKey.toUpperCase())}</strong></span>
                            <button type="button" class="tv-bp-btn tv-bp-new-order" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">+ New Order</button>
                        </div>
                    `;
                }
                const targetId = snap.targetAccount ? String(snap.targetAccount.id || '') : '';
                const flt = (brokerKey === 'mt5' && !snap.isInspectingOther && window.TVFleetMirror && typeof window.TVFleetMirror.getDiscoveryState === 'function')
                    ? window.TVFleetMirror.getDiscoveryState()
                    : null;
                const densePos = this.isMobDenseRows(brokerKey, positions.length);
                const posPg = window.TVBrokerUIKit?.paginate?.(positions, this.getPg(`${brokerKey}:positions`, 50).page, this.getPg(`${brokerKey}:positions`, 50).pageSize) || { rows: positions.slice(0, 50) };
                const shownPositions = posPg.rows, posPager = window.TVBrokerUIKit?.renderPaginationHtml?.(`${brokerKey}:positions`, posPg, theme) || '';
                return `
                    ${otherPaperBannerHtml}
                    <table class="tv-bp-table tv-bp-mob-cards tv-bp-mob-pos${densePos ? ' tv-bp-mob-dense' : ''}">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Ticket</th><th style="${thStyle}">Side</th><th style="${thStyle}">Lots</th><th style="${thStyle}">Entry</th><th style="${thStyle}">TP</th><th style="${thStyle}">SL / Dyn SL</th><th style="${thStyle}">Live Price</th><th style="${thStyle}">Unrealized PnL</th><th style="${thStyle}">${this.renderUpdatedHeaderBtnHtml(snap, theme, 'Updated')}</th><th style="${thStyle}text-align:center;">Actions</th>
                        </tr></thead>
                        <tbody>
                            ${shownPositions.map((p) => {
                                const isBuy = String(p.type || 'BUY').toUpperCase() === 'BUY';
                                const accId = p.account_id ? String(p.account_id) : targetId;
                                const est = brokerKey === 'mt5' ? this.estimateMt5PosLivePnl(p, accId) : { pnl: Number(p.profit || 0), livePx: Number(p.current_price || p.open_price || 0) };
                                const pnlCol = est.pnl >= 0 ? '#089981' : '#f23645';
                                const tpEff = this.getEffectiveTarget(p, 'tp', accId);
                                const slEff = this.getEffectiveTarget(p, 'sl', accId);
                                const tpVal = tpEff.price;
                                const slVal = slEff.price;
                                const tpCellHtml = tpVal > 0
                                    ? `${fmtNum(tpVal, 3)}${tpEff.stealth ? ' <span title="Stealth Hidden TP" style="font-size:10px;">🥷</span>' : ''}`
                                    : '—';
                                const slCellHtml = slVal > 0
                                    ? `${fmtNum(slVal, 3)}${slEff.stealth ? ' <span title="Stealth Hidden SL" style="font-size:10px;">🥷</span>' : ''}`
                                    : '—';
                                const dynRule = this.getDynRule(p, accId);
                                const dynTag = (dynRule && Number(dynRule.trigger_price) > 0)
                                    ? ` <span class="tv-bp-pill tv-bp-dbl-edit" data-edit-kind="pos" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-field="dynTrigger" title="Double-click to edit Dynamic SL Trigger" style="background:rgba(139,92,246,0.14);color:#8b5cf6;">⚡ ${fmtNum(dynRule.trigger_price, 2)}</span>`
                                    : '';
                                const lMeta = flt && flt.linkByTicket ? flt.linkByTicket.get(String(p.ticket)) : null;
                                const linkPillHtml = lMeta
                                    ? ` <span class="tv-bp-pill" title="Linked with: ${escHtml((lMeta.peerLabels || []).join(', '))}" style="background:rgba(41,98,255,0.12);color:${theme.accent};font-size:10px;">🔗${lMeta.memberCount}</span>`
                                    : '';
                                const diffItem = lMeta && lMeta.pendingUpdate ? lMeta.pendingUpdate : null;
                                const diffPillHtml = diffItem
                                    ? `<div style="margin-top:2px;"><span class="tv-bp-pill" title="${escHtml(diffItem.diffs.join(' · '))}" style="background:rgba(245,158,11,0.16);color:#d97706;font-size:10px;">⚠ ${escHtml(diffItem.diffs.join(', '))}</span></div>`
                                    : '';
                                const rowEditKey = `pos:${p.ticket}`;
                                const revRowKey = `rev:${rowEditKey}`;
                                const isEditing = Boolean(this.inlineDraft && this.inlineDraft.key === rowEditKey);
                                const isReversing = Boolean(this.reverseDockDraft && this.reverseDockDraft.key === revRowKey);
                                const isConfirmDel = this.confirmActionKey === rowEditKey;
                                const canOfferHidden = Boolean(
                                    isEditing && this.inlineDraft.err && brokerKey === 'mt5' &&
                                    ((Number(this.inlineDraft.tp) > 0 && !this.inlineDraft.hideTp) || (Number(this.inlineDraft.sl) > 0 && !this.inlineDraft.hideSl)) &&
                                    /10018|10017|10016|10021|10031|market\s*(is\s*)?closed|invalid\s*stops|trading\s*disabled|too\s*close|freeze|off\s*quotes|broker\s*rejected/i.test(String(this.inlineDraft.err || ''))
                                );
                                const dErr = isEditing && this.inlineDraft.err
                                    ? `<div style="color:#f23645;font-size:10px;font-weight:700;">! ${escHtml(this.inlineDraft.err)}${canOfferHidden ? ' — Set Hidden on bridge?' : ''}</div>`
                                    : (isReversing && this.reverseDockDraft.err ? `<div style="color:#f23645;font-size:10px;font-weight:700;">! ${escHtml(this.reverseDockDraft.err)}</div>` : '');

                                const fleetQuickHtml = (!isEditing && !isReversing && !isConfirmDel && diffItem)
                                    ? `<span style="display:inline-flex;align-items:center;gap:3px;margin-right:4px;">
                                           <button type="button" class="tv-bp-btn tv-bp-flt-review" data-diff-sig="${escHtml(diffItem.sig)}" title="Review peer change on chart" style="background:rgba(245,158,11,0.16);color:#d97706;border-color:rgba(245,158,11,0.4);height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.eye}<span>Review</span></button>
                                           <button type="button" class="tv-bp-btn tv-bp-flt-confirm" data-diff-sig="${escHtml(diffItem.sig)}" title="Confirm & apply update" style="background:#089981;color:#fff;height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.check}</button>
                                           <button type="button" class="tv-bp-btn tv-bp-flt-reject" data-diff-sig="${escHtml(diffItem.sig)}" title="Reject update & unlink immediately" style="background:${theme.pillBg};color:#f23645;border-color:${theme.border};height:22px;min-block-size:22px;padding:0 6px;">Unlink</button>
                                       </span>`
                                    : '';

                                const actionsHtml = isEditing
                                    ? `<span style="display:inline-flex;align-items:center;gap:4px;">
                                           ${canOfferHidden ? `<button type="button" class="tv-bp-btn tv-bp-ed-save-hidden" ${this.inlineDraft.saving ? 'disabled' : ''} title="Save TP/SL as Hidden (Stealth) on bridge (executes/arms when market opens)" style="background:rgba(13,148,136,0.16);color:#0d9488;border-color:rgba(13,148,136,0.45);height:23px;min-block-size:23px;padding:0 7px;font-weight:800;">${BP_SVG.stealth}<span>Hidden</span></button>` : ''}
                                           <button type="button" class="tv-bp-btn tv-bp-ed-save" ${this.inlineDraft.saving ? 'disabled' : ''} title="Save changes (Enter)" style="background:#089981;color:#fff;height:23px;min-block-size:23px;padding:0 8px;">${this.inlineDraft.saving ? '<span>Saving…</span>' : `${BP_SVG.check}<span>Save</span>`}</button>
                                           <button type="button" class="tv-bp-btn tv-bp-ed-discard" title="Cancel edit (Esc)" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};width:24px;height:23px;min-block-size:23px;padding:0;">${BP_SVG.undo}</button>
                                       </span>`
                                    : (isReversing
                                        ? this.renderReverseDockHtml(this.reverseDockDraft, theme)
                                        : (isConfirmDel
                                            ? `<button type="button" class="tv-bp-btn tv-bp-pos-close-confirm" data-ticket="${escHtml(p.ticket)}" data-lots="${escHtml(p.lots || '')}" data-account="${escHtml(accId)}" style="background:#f23645;color:#fff;height:22px;min-block-size:22px;padding:0 7px;">${BP_SVG.trash}<span>Confirm Close</span></button>
                                               <button type="button" class="tv-bp-btn tv-bp-pos-close-last" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" title="Exit at Last Close Limit (or instant Market if already favored)" style="background:#0284c7;color:#fff;height:22px;min-block-size:22px;padding:0 6px;">Last Close</button>
                                               <button type="button" class="tv-bp-btn tv-bp-confirm-cancel" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.undo}<span>Cancel</span></button>`
                                            : `${fleetQuickHtml}<button type="button" class="tv-bp-icon-btn tv-bp-sym-chart-btn" data-symbol="${escHtml(p.symbol)}" data-ticket="${escHtml(p.ticket)}" data-row-kind="pos" title="Plot open position on chart" style="color:${theme.accent};">${BP_SVG.chart}</button><button type="button" class="tv-bp-icon-btn tv-bp-pos-edit" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" title="Edit TP / SL / Dyn SL inline" style="color:${theme.text};">${BP_SVG.edit}</button>
                                               ${this._isHybridExecMode(brokerKey, accId, p.symbol, p) ? '' : `<button type="button" class="tv-bp-icon-btn tv-bp-pos-rev" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" title="Reverse Position (Exact or Market)" style="color:#d97706;">${BP_SVG.rev}</button>`}
                                               <button type="button" class="tv-bp-icon-btn tv-bp-confirm-arm" data-confirm-key="${escHtml(rowEditKey)}" title="Close Position" style="color:#f23645;">${BP_SVG.trash}</button>`));

                                const slDblField = (dynRule && Number(dynRule.trigger_price) > 0) ? 'dynHardSl' : 'sl';
                                const rowBg = isEditing
                                    ? (theme.isDark ? 'background:rgba(41,98,255,0.12);' : 'background:#eef4ff;')
                                    : (diffItem ? 'background:rgba(245,158,11,0.06);' : '');
                                const cellBorder = isEditing ? `1px solid ${theme.accent}` : `1px solid ${theme.border}`;

                                const isExpandedMob = this.expandedMobileRows && this.expandedMobileRows.has(rowEditKey);
                                const activeExKey = `exit_acc:${brokerKey}:${targetId}`;
                                const exSelSet = this.confirmActionKey === activeExKey ? this.exitSelectedTickers.get(activeExKey) : null;
                                const isSkippedExit = Boolean(exSelSet && !exSelSet.has(cleanSymName(p.symbol || '')));
                                return `
                                    <tr class="tv-bp-pos-row ${isEditing ? 'tv-bp-inline-edit-row' : ''}${isExpandedMob ? ' tv-bp-mob-row-open' : ''}" data-row-key="${escHtml(rowEditKey)}" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-kind="pos" data-symbol="${escHtml(p.symbol || '')}" style="cursor:pointer;${rowBg}${isSkippedExit ? 'opacity:0.38;' : ''}">
                                        <td style="border-bottom:${cellBorder};"><strong>${escHtml(p.symbol)}</strong> <span style="color:${theme.muted};font-size:11px;">#${escHtml(p.ticket)}</span>${linkPillHtml}${diffPillHtml}${dErr}</td>
                                        <td style="border-bottom:${cellBorder};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${isBuy ? 'Long' : 'Short'}</span></td>
                                        <td style="border-bottom:${cellBorder};">${escHtml(p.lots != null ? p.lots : (p.qty || 0))}</td>
                                        <td style="border-bottom:${cellBorder};">${fmtNum(p.open_price, 3)}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="pos" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-field="tp" title="Double-click to edit TP"`} style="border-bottom:${cellBorder};">${isEditing ? this.renderInlineTpCellHtml(theme) : tpCellHtml}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="pos" data-ticket="${escHtml(p.ticket)}" data-account="${escHtml(accId)}" data-edit-field="${slDblField}" title="Double-click to edit SL / Dyn SL"`} style="border-bottom:${cellBorder};">${isEditing ? this.renderInlineSlCellHtml(theme) : `${slCellHtml}${dynTag}`}</td>
                                        <td class="tv-bp-live-px" style="border-bottom:${cellBorder};color:${this._livePxFlashColors.get(`${brokerKey}:${p.ticket}`) || theme.text};" data-live="pos-px-${escHtml(p.ticket)}">${est.livePx ? fmtNum(est.livePx, 3) : '—'}</td>
                                        <td style="border-bottom:${cellBorder};font-weight:700;color:${pnlCol};" data-live="pos-pnl-${escHtml(p.ticket)}">${fmtSignedMoney(est.pnl, snap.currencySym)}</td>
                                        <td style="border-bottom:${cellBorder};">${this.formatUpdatedCellHtml(p, snap, theme)}</td>
                                        <td style="border-bottom:${cellBorder};text-align:center;">${actionsHtml}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>${posPager}
                `;
            }

            if (activeSub === 'orders') {
                const otherPaperBannerHtml = brokerKey === 'paper' ? this.renderPaperOtherActiveBannerHtml(snap, theme, 'orders') : '';
                const ttSectionHtml = this.renderPaperQueuedOrdersBannerHtml(snap, theme);
                if (!orders.length) {
                    if (ttSectionHtml) return `${otherPaperBannerHtml}${ttSectionHtml}`;
                    if (snap.orders.length > 0 && ((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim())) {
                        return `
                            ${otherPaperBannerHtml}
                            <div style="padding:28px 16px;display:flex;flex-direction:column;align-items:center;gap:8px;color:${theme.muted};">
                                <span>No working orders matching the active symbol filter.</span>
                                <button type="button" class="tv-bp-btn tv-bp-filter-clear" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:26px;padding:0 12px;">Clear Filter</button>
                            </div>
                        `;
                    }
                    return `${otherPaperBannerHtml}<div style="padding:32px;text-align:center;color:${theme.muted};">No working or pending orders on this account.</div>`;
                }
                const targetId = snap.targetAccount ? String(snap.targetAccount.id || '') : '';
                const flt = (brokerKey === 'mt5' && !snap.isInspectingOther && window.TVFleetMirror && typeof window.TVFleetMirror.getDiscoveryState === 'function')
                    ? window.TVFleetMirror.getDiscoveryState()
                    : null;
                const denseOrd = this.isMobDenseRows(brokerKey, orders.length);
                const ordPg = window.TVBrokerUIKit?.paginate?.(orders, this.getPg(`${brokerKey}:orders`, 50).page, this.getPg(`${brokerKey}:orders`, 50).pageSize) || { rows: orders.slice(0, 50) };
                const shownOrders = ordPg.rows, ordPager = window.TVBrokerUIKit?.renderPaginationHtml?.(`${brokerKey}:orders`, ordPg, theme) || '';
                return `
                    ${otherPaperBannerHtml}
                    ${ttSectionHtml}
                    <table class="tv-bp-table tv-bp-mob-cards tv-bp-mob-ord${denseOrd ? ' tv-bp-mob-dense' : ''}">
                        <thead><tr>
                            <th style="${thStyle}">Symbol / Ticket</th><th style="${thStyle}">Type</th><th style="${thStyle}">Lots</th><th style="${thStyle}">Price</th><th style="${thStyle}">TP</th><th style="${thStyle}">SL / Dyn SL</th><th style="${thStyle}">Status</th><th style="${thStyle}">${this.renderUpdatedHeaderBtnHtml(snap, theme, 'Updated')}</th><th style="${thStyle}text-align:center;">Actions</th>
                        </tr></thead>
                        <tbody>
                            ${shownOrders.map((o) => {
                                const tid = o.ticket || o.id;
                                const ordType = String(o.type || o.orderType || 'PENDING').toUpperCase();
                                const isBuy = ordType.includes('BUY'), isRo = Boolean(o.reduceOnly || o.reduce_only);
                                const accId = o.account_id ? String(o.account_id) : targetId;
                                const tpEff = this.getEffectiveTarget(o, 'tp', accId);
                                const slEff = this.getEffectiveTarget(o, 'sl', accId);
                                const tpCellHtml = tpEff.price > 0
                                    ? `${fmtNum(tpEff.price, 3)}${tpEff.stealth ? ' <span title="Stealth Hidden TP" style="font-size:10px;">🥷</span>' : ''}`
                                    : '—';
                                const slCellHtml = slEff.price > 0
                                    ? `${fmtNum(slEff.price, 3)}${slEff.stealth ? ' <span title="Stealth Hidden SL" style="font-size:10px;">🥷</span>' : ''}`
                                    : '—';
                                const dynRule = this.getDynRule(o, accId);
                                const dynTag = (dynRule && Number(dynRule.trigger_price) > 0)
                                    ? ` <span class="tv-bp-pill tv-bp-dbl-edit" data-edit-kind="order" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" data-edit-field="dynTrigger" title="Double-click to edit Dynamic SL Trigger" style="background:rgba(139,92,246,0.14);color:#8b5cf6;">⚡ ${fmtNum(dynRule.trigger_price, 2)}</span>`
                                    : '';
                                const lMeta = flt && flt.linkByTicket ? flt.linkByTicket.get(String(tid)) : null;
                                const linkPillHtml = lMeta
                                    ? ` <span class="tv-bp-pill" title="Linked with: ${escHtml((lMeta.peerLabels || []).join(', '))}" style="background:rgba(41,98,255,0.12);color:${theme.accent};font-size:10px;">🔗${lMeta.memberCount}</span>`
                                    : '';
                                const diffItem = lMeta && lMeta.pendingUpdate ? lMeta.pendingUpdate : null;
                                const diffPillHtml = diffItem
                                    ? `<div style="margin-top:2px;"><span class="tv-bp-pill" title="${escHtml(diffItem.diffs.join(' · '))}" style="background:rgba(245,158,11,0.16);color:#d97706;font-size:10px;">⚠ ${escHtml(diffItem.diffs.join(', '))}</span></div>`
                                    : '';
                                const rowEditKey = `order:${tid}`;
                                const revRowKey = `rev:${rowEditKey}`;
                                const isEditing = Boolean(this.inlineDraft && this.inlineDraft.key === rowEditKey);
                                const isReversing = Boolean(this.reverseDockDraft && this.reverseDockDraft.key === revRowKey);
                                const isConfirmDel = this.confirmActionKey === rowEditKey;
                                const canOfferHidden = Boolean(
                                    isEditing && this.inlineDraft.err && brokerKey === 'mt5' &&
                                    ((Number(this.inlineDraft.tp) > 0 && !this.inlineDraft.hideTp) || (Number(this.inlineDraft.sl) > 0 && !this.inlineDraft.hideSl)) &&
                                    /10018|10017|10016|10021|10031|market\s*(is\s*)?closed|invalid\s*stops|trading\s*disabled|too\s*close|freeze|off\s*quotes|broker\s*rejected/i.test(String(this.inlineDraft.err || ''))
                                );
                                const dErr = isEditing && this.inlineDraft.err
                                    ? `<div style="color:#f23645;font-size:10px;font-weight:700;">! ${escHtml(this.inlineDraft.err)}${canOfferHidden ? ' — Set Hidden on bridge?' : ''}</div>`
                                    : (isReversing && this.reverseDockDraft.err ? `<div style="color:#f23645;font-size:10px;font-weight:700;">! ${escHtml(this.reverseDockDraft.err)}</div>` : '');

                                const fleetQuickHtml = (!isEditing && !isReversing && !isConfirmDel && diffItem)
                                    ? `<span style="display:inline-flex;align-items:center;gap:3px;margin-right:4px;">
                                           <button type="button" class="tv-bp-btn tv-bp-flt-review" data-diff-sig="${escHtml(diffItem.sig)}" title="Review peer change on chart" style="background:rgba(245,158,11,0.16);color:#d97706;border-color:rgba(245,158,11,0.4);height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.eye}<span>Review</span></button>
                                           <button type="button" class="tv-bp-btn tv-bp-flt-confirm" data-diff-sig="${escHtml(diffItem.sig)}" title="Confirm & apply update" style="background:#089981;color:#fff;height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.check}</button>
                                           <button type="button" class="tv-bp-btn tv-bp-flt-reject" data-diff-sig="${escHtml(diffItem.sig)}" title="Reject update & unlink immediately" style="background:${theme.pillBg};color:#f23645;border-color:${theme.border};height:22px;min-block-size:22px;padding:0 6px;">Unlink</button>
                                       </span>`
                                    : '';

                                const actionsHtml = isEditing
                                    ? `<span style="display:inline-flex;align-items:center;gap:4px;">
                                           ${canOfferHidden ? `<button type="button" class="tv-bp-btn tv-bp-ed-save-hidden" ${this.inlineDraft.saving ? 'disabled' : ''} title="Save TP/SL as Hidden (Stealth) on bridge (executes/arms when market opens)" style="background:rgba(13,148,136,0.16);color:#0d9488;border-color:rgba(13,148,136,0.45);height:23px;min-block-size:23px;padding:0 7px;font-weight:800;">${BP_SVG.stealth}<span>Hidden</span></button>` : ''}
                                           <button type="button" class="tv-bp-btn tv-bp-ed-save" ${this.inlineDraft.saving ? 'disabled' : ''} title="Save changes (Enter)" style="background:#089981;color:#fff;height:23px;min-block-size:23px;padding:0 8px;">${this.inlineDraft.saving ? '<span>Saving…</span>' : `${BP_SVG.check}<span>Save</span>`}</button>
                                           <button type="button" class="tv-bp-btn tv-bp-ed-discard" title="Cancel edit (Esc)" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};width:24px;height:23px;min-block-size:23px;padding:0;">${BP_SVG.undo}</button>
                                       </span>`
                                    : (isReversing
                                        ? this.renderReverseDockHtml(this.reverseDockDraft, theme)
                                        : (isConfirmDel
                                            ? `<button type="button" class="tv-bp-btn tv-bp-ord-cancel-confirm" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" style="background:#f23645;color:#fff;height:22px;min-block-size:22px;padding:0 7px;">${BP_SVG.trash}<span>Confirm Cancel</span></button>
                                               <button type="button" class="tv-bp-btn tv-bp-confirm-cancel" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};height:22px;min-block-size:22px;padding:0 6px;">${BP_SVG.undo}<span>Keep</span></button>`
                                            : `${fleetQuickHtml}<button type="button" class="tv-bp-icon-btn tv-bp-sym-chart-btn" data-symbol="${escHtml(o.symbol)}" data-ticket="${escHtml(tid)}" data-row-kind="order" title="Open ${escHtml(o.symbol)} on chart" style="color:${theme.accent};">${BP_SVG.chart}</button><button type="button" class="tv-bp-icon-btn tv-bp-ord-edit" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" title="Edit Order / SL / TP / Dyn SL inline" style="color:${theme.text};">${BP_SVG.edit}</button>
                                               ${this._isHybridExecMode(brokerKey, accId, o.symbol, o) ? '' : `<button type="button" class="tv-bp-icon-btn tv-bp-ord-rev" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" title="Reverse Pending Order (Exact or Market)" style="color:#d97706;">${BP_SVG.rev}</button>`}
                                               <button type="button" class="tv-bp-icon-btn tv-bp-confirm-arm" data-confirm-key="${escHtml(rowEditKey)}" title="Cancel Order" style="color:#f23645;">${BP_SVG.trash}</button>`));

                                const slDblField = (dynRule && Number(dynRule.trigger_price) > 0) ? 'dynHardSl' : 'sl';
                                const rowBg = isEditing
                                    ? (theme.isDark ? 'background:rgba(41,98,255,0.12);' : 'background:#eef4ff;')
                                    : (diffItem ? 'background:rgba(245,158,11,0.06);' : '');
                                const cellBorder = isEditing ? `1px solid ${theme.accent}` : `1px solid ${theme.border}`;

                                const isExpandedMobOrd = this.expandedMobileRows && this.expandedMobileRows.has(rowEditKey);
                                return `
                                    <tr class="tv-bp-ord-row ${isEditing ? 'tv-bp-inline-edit-row' : ''}${isExpandedMobOrd ? ' tv-bp-mob-row-open' : ''}" data-row-key="${escHtml(rowEditKey)}" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" data-edit-kind="order" data-symbol="${escHtml(o.symbol || '')}" style="cursor:pointer;${rowBg}">
                                        <td style="border-bottom:${cellBorder};"><strong>${escHtml(o.symbol)}</strong> <span style="color:${theme.muted};font-size:11px;">#${escHtml(tid)}</span>${linkPillHtml}${diffPillHtml}${dErr}</td>
                                        <td style="border-bottom:${cellBorder};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#089981' : '#f23645'};">${escHtml(ordType)}</span>${isRo ? ' <span class="tv-bp-pill" title="Reduce-Only Pending Order (closes opposing position only)" style="background:rgba(14,165,233,0.16);color:#0284c7;font-weight:800;font-size:10px;">RO</span>' : ''}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="order" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" data-edit-field="lots" title="Double-click to edit Lots"`} style="border-bottom:${cellBorder};">${isEditing ? `<input class="tv-bp-ed-input tv-bp-ed-lots" type="number" step="0.01" min="0.01" value="${escHtml(this.inlineDraft.lots)}" style="width:58px;background:${theme.bg};color:${theme.text};border:1px solid ${theme.border};">` : escHtml(o.lots != null ? o.lots : (o.qty || 0))}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="order" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" data-edit-field="price" title="Double-click to edit Entry Price"`} style="border-bottom:${cellBorder};">${isEditing ? `<input class="tv-bp-ed-input tv-bp-ed-price" type="number" step="any" value="${escHtml(this.inlineDraft.price)}" style="background:${theme.bg};color:${theme.text};border:1px solid ${theme.accent};">` : fmtNum(o.price || o.open_price, 3)}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="order" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" data-edit-field="tp" title="Double-click to edit TP"`} style="border-bottom:${cellBorder};">${isEditing ? this.renderInlineTpCellHtml(theme) : tpCellHtml}</td>
                                        <td ${isEditing ? '' : `class="tv-bp-dbl-edit" data-edit-kind="order" data-ticket="${escHtml(tid)}" data-account="${escHtml(accId)}" data-edit-field="${slDblField}" title="Double-click to edit SL / Dyn SL"`} style="border-bottom:${cellBorder};">${isEditing ? this.renderInlineSlCellHtml(theme) : `${slCellHtml}${dynTag}`}</td>
                                        <td style="border-bottom:${cellBorder};">${isEditing ? `<button type="button" class="tv-bp-btn tv-bp-ed-ro" title="Toggle Reduce-Only for this pending order" style="height:22px;min-block-size:22px;padding:0 7px;border:1px solid ${this.inlineDraft.reduceOnly ? '#0284c7' : theme.border};background:${this.inlineDraft.reduceOnly ? 'rgba(14,165,233,0.20)' : theme.pillBg};color:${this.inlineDraft.reduceOnly ? '#0284c7' : theme.muted};font-weight:800;font-size:10px;">${this.inlineDraft.reduceOnly ? 'RO ON' : 'RO OFF'}</button>` : `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.1);color:${theme.accent};">${escHtml(o.status || 'Working')}</span>`}</td>
                                        <td style="border-bottom:${cellBorder};">${this.formatUpdatedCellHtml(o, snap, theme)}</td>
                                        <td style="border-bottom:${cellBorder};text-align:center;">${actionsHtml}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>${ordPager}
                `;
            }

            if (activeSub === 'fleet' && brokerKey === 'mt5') {
                return this.renderFleetTabHtml(snap, theme, thStyle);
            }

            if (activeSub === 'all_accounts' && brokerKey === 'mt5') {
                const pa = window.TVPropAudit && window.TVPropAudit.manager;
                return `
                    <table class="tv-bp-table">
                        <thead><tr>
                            <th style="${thStyle}">Account</th><th style="${thStyle}">Server / Login</th><th style="${thStyle}">Status</th><th style="${thStyle}">Balance</th><th style="${thStyle}">Equity</th><th style="${thStyle}">Floating PnL</th><th style="${thStyle}">Open / Ord</th><th style="${thStyle}">Prop Rules</th><th style="${thStyle}text-align:right;">Manage</th>
                        </tr></thead>
                        <tbody>
                            ${snap.accounts.map((a) => {
                                const m = this.getMt5AccountMetrics(a);
                                const isAct = String(a.id) === String(snap.activeAccountId);
                                const isInsp = snap.targetAccount && String(a.id) === String(snap.targetAccount.id);
                                const pnlCol = m.unrealizedPnl >= 0 ? '#089981' : '#f23645';
                                const online = a.connected !== false;
                                const exKey = `exit_acc:mt5:${a.id}`;
                                const isConfEx = this.confirmActionKey === exKey;
                                const hasOpen = m.positions.length > 0 || m.orders.length > 0;
                                const pCfg = pa ? pa.getAccountRules(a.id) : null;
                                const propBtnHtml = pCfg
                                    ? `<button type="button" class="tv-bp-btn tv-bp-prop-config" data-account="${escHtml(a.id)}" style="background:rgba(8,153,129,0.12);color:#089981;border-color:rgba(8,153,129,0.4);">🛡 ${escHtml(pCfg.firmName || '5ers')} · ${escHtml(pCfg.programName)} ${escHtml(pCfg.phaseLabel)}</button>`
                                    : `<button type="button" class="tv-bp-btn tv-bp-prop-config" data-account="${escHtml(a.id)}" style="background:${theme.pillBg};color:${theme.muted};border-color:${theme.border};">+ Set Prop Rules</button>`;
                                return `
                                    <tr style="background:${isInsp ? (theme.isDark ? 'rgba(41,98,255,0.08)' : 'rgba(41,98,255,0.04)') : 'transparent'};">
                                        <td style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(a.nickname || a.broker || `Account ${a.id}`)}</strong> ${isAct ? `<span class="tv-bp-pill" style="background:rgba(8,153,129,0.12);color:#089981;">Active</span>` : ''}</td>
                                        <td style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(a.server || '—')} · #${escHtml(a.login || a.id)}</td>
                                        <td style="border-bottom:1px solid ${theme.border};"><span style="color:${online ? '#089981' : '#f23645'};font-weight:700;">● ${online ? 'Live' : 'Offline'}</span></td>
                                        <td style="border-bottom:1px solid ${theme.border};">${m.currencySym}${fmtNum(m.balance)}</td>
                                        <td style="border-bottom:1px solid ${theme.border};" data-live="acc-eq-${escHtml(a.id)}"><strong>${m.currencySym}${fmtNum(m.equity)}</strong></td>
                                        <td style="border-bottom:1px solid ${theme.border};font-weight:700;color:${pnlCol};" data-live="acc-pnl-${escHtml(a.id)}">${fmtSignedMoney(m.unrealizedPnl, m.currencySym)}</td>
                                        <td style="border-bottom:1px solid ${theme.border};">${m.positions.length} pos / ${m.orders.length} ord</td>
                                        <td style="border-bottom:1px solid ${theme.border};">${propBtnHtml}</td>
                                        <td style="border-bottom:1px solid ${theme.border};text-align:right;">
                                            ${online ? `<button type="button" class="tv-bp-btn tv-bp-algo-toggle" data-account="${escHtml(a.id)}" data-enabled="${a.trade_allowed ? '1' : '0'}" title="${a.trade_allowed ? 'Algo Trading ON — click to toggle' : 'Algo Trading OFF — click to enable'}" style="background:${a.trade_allowed ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.14)'};color:${a.trade_allowed ? '#089981' : '#f23645'};border-color:${a.trade_allowed ? 'rgba(8,153,129,0.38)' : 'rgba(242,54,69,0.45)'};">${a.trade_allowed ? '🤖 ON' : '⚠ Enable Algo'}</button>` : ''}
                                            <button type="button" class="tv-bp-btn tv-bp-inspect-acc" data-account="${escHtml(a.id)}" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Inspect</button>
                                            ${!isAct ? `<button type="button" class="tv-bp-btn tv-bp-activate-acc" data-account="${escHtml(a.id)}" style="background:${theme.accent};color:#fff;">Set Active</button>` : ''}
                                            ${hasOpen ? (isConfEx
                                                ? `<button type="button" class="tv-bp-btn tv-bp-exit-confirm" data-account="${escHtml(a.id)}" style="background:#f23645;color:#fff;">Confirm Exit</button>
                                                   <button type="button" class="tv-bp-btn tv-bp-confirm-cancel" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Cancel</button>`
                                                : `<button type="button" class="tv-bp-btn tv-bp-confirm-arm" data-confirm-key="${escHtml(exKey)}" style="background:rgba(242,54,69,0.12);color:#f23645;border-color:rgba(242,54,69,0.4);">Exit All</button>`) : ''}
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                    ${this.renderArchivedAccountsSection('mt5', theme, thStyle)}
                `;
            }

            if (activeSub === 'prop_rules' && brokerKey === 'mt5') {
                const evalRes = this.getPropEvaluation(brokerKey, snap);
                if (!evalRes) {
                    return `<div style="padding:28px;text-align:center;color:${theme.muted};">No prop rules active for this account.</div>`;
                }
                const cfg = evalRes.cfg;
                const statusStyle = (st) => {
                    if (st === 'breached' || st === 'critical') return { fg: '#f23645', bg: 'rgba(242,54,69,0.12)', lbl: st.toUpperCase() };
                    if (st === 'caution') return { fg: '#d97706', bg: 'rgba(245,158,11,0.14)', lbl: 'CAUTION' };
                    if (st === 'pass') return { fg: '#089981', bg: 'rgba(8,153,129,0.14)', lbl: 'MET' };
                    if (st === 'info') return { fg: theme.accent, bg: 'rgba(41,98,255,0.10)', lbl: 'RULE' };
                    return { fg: '#089981', bg: 'rgba(8,153,129,0.12)', lbl: 'SAFE' };
                };
                return `
                    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:12px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                            <div style="font-size:12px;color:${theme.muted};display:flex;gap:14px;flex-wrap:wrap;">
                                <span>Server Day (UTC+${cfg.serverUtcOffsetHours ?? 3}): <strong style="color:${theme.text};">${escHtml(evalRes.dayKey)}</strong></span>
                                <span>Day Start Bal: <strong data-live="prop-top-day-bal" style="color:${theme.text};">${evalRes.currencySym}${fmtNum(evalRes.dayStartBalance)}</strong></span>
                                <span>Day Eq Ref: <strong data-live="prop-top-eq-ref" style="color:${theme.text};">${evalRes.currencySym}${fmtNum(evalRes.dailyRef)}</strong></span>
                                <span>Today Closed PnL: <strong data-live="prop-top-closed-pnl" style="color:${evalRes.todaysClosedPnl >= 0 ? '#089981' : '#f23645'};">${fmtSignedMoney(evalRes.todaysClosedPnl, evalRes.currencySym)}</strong></span>
                                <span>Max Floor: <strong style="color:${theme.text};">${evalRes.maxFloor > 0 ? `${evalRes.currencySym}${fmtNum(evalRes.maxFloor)}` : '—'}</strong></span>
                            </div>
                            <div style="display:flex;gap:6px;">
                                <button type="button" class="tv-bp-btn tv-bp-load-history" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">${BP_SVG.sync}<span>Sync History</span></button>
                                <button type="button" class="tv-bp-btn tv-bp-prop-config" data-account="${escHtml(snap.targetAccount.id)}" style="background:${theme.accent};color:#fff;">⚙ Edit / Refetch Live Rules</button>
                            </div>
                        </div>
                        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:10px;">
                            ${evalRes.rules.map((r) => {
                                const st = statusStyle(r.status);
                                const isSel = r.id === evalRes.selectedRule.id;
                                const pct = Math.max(0, Math.min(100, Number(r.usedPct || 0)));
                                return `
                                    <div class="tv-bp-prop-select-rule" data-rule-id="${escHtml(r.id)}" style="cursor:pointer;padding:10px 12px;border-radius:7px;border:1px solid ${isSel ? st.fg : theme.border};background:${theme.subBg};box-shadow:${isSel ? `0 0 0 1px ${st.fg}` : 'none'};display:flex;flex-direction:column;gap:6px;">
                                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                                            <strong style="font-size:12px;">${escHtml(r.title)} <span style="color:${theme.muted};font-weight:600;">(${escHtml(r.badge)})</span></strong>
                                            <span class="tv-bp-pill" data-live="prop-card-badge-${escHtml(r.id)}" style="background:${st.bg};color:${st.fg};">${st.lbl}</span>
                                        </div>
                                        <div data-live="prop-card-head-${escHtml(r.id)}" style="font-size:12.5px;font-weight:700;color:${st.fg};">${escHtml(r.headline)}</div>
                                        <div style="height:5px;border-radius:3px;background:${theme.border};overflow:hidden;">
                                            <div data-live="prop-card-bar-${escHtml(r.id)}" style="height:100%;width:${pct.toFixed(1)}%;background:${st.fg};"></div>
                                        </div>
                                        <div data-live="prop-card-sub-${escHtml(r.id)}" style="font-size:11px;color:${theme.muted};">${escHtml(r.subline)}</div>
                                        <div data-live="prop-card-guide-${escHtml(r.id)}" style="font-size:11px;color:${theme.text};line-height:1.4;border-top:1px dashed ${theme.border};padding-top:5px;">${escHtml(r.guide)}</div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `;
            }

            if (activeSub === 'ledger' && brokerKey === 'mt5') {
                return (window.TVMt5Ledger && window.TVMt5Ledger.renderFromPanel) ? window.TVMt5Ledger.renderFromPanel(this, snap, theme, thStyle) : `<div style="padding:28px;text-align:center;color:${theme.muted};">Loading MT5 Ledger…</div>`;
            }

            if (activeSub === 'ledger' && brokerKey !== 'paper') {
                return this.renderFyersLedgerView(snap, theme, thStyle);
            }

            if (activeSub === 'pnl') {
                return this.renderPnlAnalyticsView(brokerKey, snap, theme, thStyle);
            }

            if (activeSub === 'history') {
                if (!snap.history.length) {
                    return `
                        <div style="padding:28px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:8px;">
                            <span>No cached trade history loaded for this account yet.</span>
                            ${brokerKey === 'mt5' ? `<button type="button" class="tv-bp-btn tv-bp-load-history" style="background:${theme.accent};color:#fff;">Load Account History</button>` : ''}
                        </div>
                    `;
                }
                return this.renderUnifiedHistoryTable(brokerKey, snap, theme, thStyle);
            }

            if (activeSub === 'ledger' && brokerKey === 'paper') {
                const targetId = snap.targetAccount ? String(snap.targetAccount.id) : 'paper_default';
                const pScope = snap.paperScope || 'main';
                const pgData = (snap.isArchivedReadOnly && Array.isArray(snap.historyLedger))
                    ? snap.historyLedger
                    : ((this.paperPagedLedger && this.paperPagedLedger.key === `${targetId}::${pScope}::${this.paperLedgerPage || 0}`)
                        ? this.paperPagedLedger.items
                        : []);
                if (!pgData || !pgData.length) {
                    return `<div style="padding:28px;text-align:center;color:${theme.muted};">No ledger entries recorded for this scope yet.</div>${this.renderArchivedAccountsSection('paper', theme, thStyle)}`;
                }
                return `
                    <table class="tv-bp-table">
                        <thead><tr>
                            <th style="${thStyle}">Time</th><th style="${thStyle}">Type</th><th style="${thStyle}">Amount</th><th style="${thStyle}">Balance After</th><th style="${thStyle}">Note</th>
                        </tr></thead>
                        <tbody>
                            ${pgData.map((l) => {
                                const amt = Number(l.amount || 0);
                                return `
                                    <tr>
                                        <td style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(this.formatHistoryTime(l.ts || l.time, snap))}</td>
                                        <td style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(String(l.kind || 'entry').toUpperCase())}</span></td>
                                        <td style="border-bottom:1px solid ${theme.border};font-weight:700;color:${amt >= 0 ? '#089981' : '#f23645'};">${fmtSignedMoney(amt, snap.currencySym)}</td>
                                        <td style="border-bottom:1px solid ${theme.border};font-weight:700;">${snap.currencySym}${fmtNum(l.balanceAfter || 0)}</td>
                                        <td style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(l.note || '—')}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                    ${this.renderArchivedAccountsSection('paper', theme, thStyle)}
                `;
            }

            return this.renderActivityBodyHtml(brokerKey, snap, theme, thStyle);
        }

        renderActivityBodyHtml(brokerKey, snap, theme, thStyle) {
            const allLogs = (window.TradeUIInstance && Array.isArray(window.TradeUIInstance.activityLogs))
                ? window.TradeUIInstance.activityLogs
                : [];
            const activeAccId = snap && snap.targetAccount ? String(snap.targetAccount.id || snap.targetAccount.fy_id || '') : '';
            const brokerNameMatch = (bStr) => {
                const bl = String(bStr || '').toLowerCase();
                if (!bl) return brokerKey === 'paper';
                if (brokerKey === 'paper') return bl.includes('paper');
                if (brokerKey === 'fyers') return bl.includes('fyers');
                if (brokerKey === 'mt5') return bl.includes('mt5') || bl.includes('metatrader') || (!bl.includes('paper') && !bl.includes('fyers'));
                return true;
            };
            const isTickerOrAccountEvent = (l) => {
                const ev = String(l.event || '').trim();
                if (!ev) return false;
                if (/^chart navigation$/i.test(ev)) return false;
                return /(position|order|limit|fill|dynamic sl|reverse|inline|batch|pending|exit all|deposit|withdraw|reset|algo|account)/i.test(ev);
            };
            const hasActSymFilter = Boolean((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim());
            const logs = allLogs.filter((l) => {
                if (!l || !isTickerOrAccountEvent(l)) return false;
                if (!brokerNameMatch(l.broker)) return false;
                if (activeAccId.startsWith('paper_temp_') && !l.accountId || (l.accountId && activeAccId && String(l.accountId) !== activeAccId)) return false;
                if (hasActSymFilter && !this.matchesSymbolFilter(l.symbol || l.details || '')) return false;
                return true;
            });
            if (!logs.length) {
                return `<div style="padding:28px;text-align:center;color:${theme.muted};">No ${escHtml(brokerKey.toUpperCase())} ticker/account activity logged${hasActSymFilter ? ' matching filter' : ''} in this session.</div>`;
            }
            const actPg = window.TVBrokerUIKit?.paginate?.(logs, this.getPg(`${brokerKey}:activity`, 50).page, this.getPg(`${brokerKey}:activity`, 50).pageSize) || { rows: logs.slice(0, 50) };
            const actPager = window.TVBrokerUIKit?.renderPaginationHtml?.(`${brokerKey}:activity`, actPg, theme) || '';
            return `
                <table class="tv-bp-table">
                    <thead><tr>
                        <th style="${thStyle}">Time</th><th style="${thStyle}">Event</th><th style="${thStyle}">Account / Broker</th><th style="${thStyle}">Details</th>
                    </tr></thead>
                    <tbody>
                        ${actPg.rows.map((l) => `
                            <tr>
                                <td style="border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(l.time)}</td>
                                <td style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(l.event)}</strong></td>
                                <td style="border-bottom:1px solid ${theme.border};">${escHtml(l.broker || brokerKey.toUpperCase())}${l.symbol ? ` · <span style="color:${theme.accent};font-weight:700;">${escHtml(l.symbol)}</span>` : ''}</td>
                                <td style="border-bottom:1px solid ${theme.border};">${escHtml(l.details)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>${actPager}
            `;
        }

        renderFleetTabHtml(snap, theme, thStyle) {
            const fm = window.TVFleetMirror;
            if (!fm || typeof fm.getDiscoveryState !== 'function') {
                return `<div style="padding:28px;text-align:center;color:${theme.muted};">Fleet sync engine is initializing...</div>`;
            }
            const flt = fm.getDiscoveryState();
            const lotMode = fm.lotMode || 'source';
            const fixedLots = fm.fixedLots || 0.01;
            const ghostCount = fm.plottedGhosts ? fm.plottedGhosts.size : 0;

            const toolbarHtml = `
                <div class="tv-bp-flt-toolbar" style="background:${theme.subBg};border:1px solid ${theme.border};">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span class="tv-bp-pill" style="background:rgba(41,98,255,0.12);color:${theme.accent};font-size:11px;">Chart: ${escHtml(flt.canonSym || '—')}</span>
                        <span style="color:${theme.muted};font-size:11.5px;">Copying into <strong style="color:${theme.text};">${escHtml(flt.activeAccLabel || 'Active Account')}</strong> · Pending orders only</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span style="color:${theme.muted};font-size:11px;">Default Qty:</span>
                        <select class="tv-bp-flt-lotmode" style="height:24px;padding:0 6px;border-radius:5px;border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};font-size:11px;">
                            <option value="source" ${lotMode === 'source' ? 'selected' : ''}>1:1 Source Lots</option>
                            <option value="ratio" ${lotMode === 'ratio' ? 'selected' : ''}>Scale by Balance</option>
                            <option value="fixed" ${lotMode === 'fixed' ? 'selected' : ''}>Fixed Lots</option>
                        </select>
                        ${lotMode === 'fixed' ? `<input class="tv-bp-flt-fixedlots" type="number" step="0.01" min="0.01" value="${escHtml(fixedLots)}" style="width:62px;height:24px;padding:0 5px;border-radius:5px;border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};font-size:11px;font-weight:700;">` : ''}
                        ${ghostCount > 0 ? `<button type="button" class="tv-bp-btn tv-bp-flt-clear-ghosts" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};height:24px;">Clear Chart Previews (${ghostCount})</button>` : ''}
                        <button type="button" class="tv-bp-btn tv-bp-flt-sync" style="background:${theme.bg};color:${theme.text};border-color:${theme.border};height:24px;">${BP_SVG.sync}<span>Sync Now</span></button>
                    </div>
                </div>
            `;

            const diffsHtml = flt.linkedDiffs && flt.linkedDiffs.length ? `
                <div class="tv-bp-flt-section" style="border:1px solid rgba(245,158,11,0.45);background:${theme.isDark ? 'rgba(245,158,11,0.06)' : 'rgba(245,158,11,0.04)'};">
                    <div class="tv-bp-flt-sec-hd" style="border-bottom:1px solid rgba(245,158,11,0.28);color:#d97706;">
                        <span style="display:inline-flex;align-items:center;gap:5px;">${BP_SVG.warn}<span>Incoming Updates for Linked Orders (${flt.linkedDiffs.length})</span></span>
                        <span style="font-weight:500;font-size:11px;color:${theme.muted};">Review on chart before updating, or Reject &amp; Unlink to keep separate</span>
                    </div>
                    <table class="tv-bp-table">
                        <tbody>
                            ${flt.linkedDiffs.map((d) => {
                                const sym = (d.targetTrade && d.targetTrade.symbol) || flt.canonSym || '';
                                return `
                                    <tr>
                                        <td style="border-bottom:1px solid ${theme.border};">
                                            <strong>${escHtml(sym)}</strong>
                                            <span style="color:${theme.muted};font-size:11px;">#${escHtml(d.targetTicket)}</span>
                                            <span class="tv-bp-pill" style="margin-left:4px;background:${theme.pillBg};color:${theme.muted};font-size:10px;">${d.targetIsPending ? 'Pending' : 'Position'}</span>
                                        </td>
                                        <td style="border-bottom:1px solid ${theme.border};">
                                            <span style="color:${theme.muted};font-size:11px;">Changed on</span> <strong>${escHtml(d.sourceAccountLabel)}</strong>${d.sourceTicket ? ` <span style="color:${theme.muted};">#${escHtml(d.sourceTicket)}</span>` : ''}:
                                            <strong style="color:#d97706;margin-left:4px;">${escHtml(d.diffs.join(' · '))}</strong>
                                        </td>
                                        <td style="border-bottom:1px solid ${theme.border};text-align:right;">
                                            <span style="display:inline-flex;align-items:center;gap:5px;">
                                                <button type="button" class="tv-bp-btn tv-bp-flt-review" data-diff-sig="${escHtml(d.sig)}" style="background:${theme.bg};color:#d97706;border-color:rgba(245,158,11,0.5);height:24px;min-block-size:24px;padding:0 8px;">${BP_SVG.eye}<span>${d.isExitPrompt ? 'Review Close' : 'Review on Chart'}</span></button>
                                                <button type="button" class="tv-bp-btn tv-bp-flt-confirm" data-diff-sig="${escHtml(d.sig)}" style="background:${d.isExitPrompt ? '#f23645' : '#089981'};color:#fff;height:24px;min-block-size:24px;padding:0 8px;">${BP_SVG.check}<span>${d.isExitPrompt ? 'Confirm Close' : 'Confirm Update'}</span></button>
                                                <button type="button" class="tv-bp-btn tv-bp-flt-reject" data-diff-sig="${escHtml(d.sig)}" style="background:${theme.pillBg};color:#f23645;border-color:${theme.border};height:24px;min-block-size:24px;padding:0 8px;">${BP_SVG.close}<span>Reject &amp; Unlink</span></button>
                                            </span>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            ` : '';

            const peerRows = [];
            (flt.pendingGroups || []).forEach((grp) => {
                (grp.items || []).forEach((it) => peerRows.push(it));
            });

            const pendingSectionHtml = `
                <div class="tv-bp-flt-section" style="border:1px solid ${theme.border};">
                    <div class="tv-bp-flt-sec-hd" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.text};">
                        <span>Other Accounts · ${escHtml(flt.canonSym || 'Chart')} Pending Orders (${peerRows.length})</span>
                        <span style="font-weight:500;font-size:11px;color:${theme.muted};">Copy places a linked pending order on ${escHtml(flt.activeAccLabel || 'this account')}</span>
                    </div>
                    ${peerRows.length ? `
                        <table class="tv-bp-table">
                            <thead><tr>
                                <th style="${thStyle}">Account / Ticket</th><th style="${thStyle}">Type</th><th style="${thStyle}">Peer Qty</th><th style="${thStyle}">Entry</th><th style="${thStyle}">TP</th><th style="${thStyle}">SL / Dyn SL</th><th style="${thStyle}">Copy Qty</th><th style="${thStyle}text-align:right;">Actions</th>
                            </tr></thead>
                            <tbody>
                                ${peerRows.map((it) => {
                                    const t = it.targets || {};
                                    const isBuy = String(t.side || 'BUY').toUpperCase() === 'BUY';
                                    const isGhosted = fm.plottedGhosts && fm.plottedGhosts.has(it.key);
                                    const ovVal = fm.qtyOverrides && fm.qtyOverrides.has(it.key) ? fm.qtyOverrides.get(it.key) : it.scaledLots;
                                    const dynTag = (t.dynRule && Number(t.dynRule.trigger_price) > 0)
                                        ? ` <span class="tv-bp-pill" style="background:rgba(139,92,246,0.14);color:#8b5cf6;font-size:10px;">⚡ ${fmtNum(t.dynRule.trigger_price, flt.decimals)}</span>`
                                        : '';
                                    const syncedTag = it.isSyncedToActive
                                        ? ` <span class="tv-bp-pill" style="background:rgba(8,153,129,0.14);color:#089981;font-size:10px;">🔗 Linked ↔ #${escHtml(it.syncedToTicket)}</span>`
                                        : '';
                                    return `
                                        <tr data-flt-key="${escHtml(it.key)}">
                                            <td style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(it.accountLabel)}</strong> <span style="color:${theme.muted};font-size:11px;">#${escHtml(it.ticket)}</span>${syncedTag}</td>
                                            <td style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isBuy ? 'rgba(41,98,255,0.12)' : 'rgba(242,54,69,0.12)'};color:${isBuy ? '#2962ff' : '#f23645'};">${escHtml(t.orderType || (isBuy ? 'BUY LIMIT' : 'SELL LIMIT'))}</span></td>
                                            <td style="border-bottom:1px solid ${theme.border};">${escHtml(t.lots)}</td>
                                            <td style="border-bottom:1px solid ${theme.border};font-weight:700;">${fmtNum(t.entry, flt.decimals)}</td>
                                            <td style="border-bottom:1px solid ${theme.border};color:#089981;">${t.tp > 0 ? `${fmtNum(t.tp, flt.decimals)}${t.hideTp ? ' 🥷' : ''}` : '—'}</td>
                                            <td style="border-bottom:1px solid ${theme.border};color:#d97706;">${t.sl > 0 ? `${fmtNum(t.sl, flt.decimals)}${t.hideSl ? ' 🥷' : ''}` : '—'}${dynTag}</td>
                                            <td style="border-bottom:1px solid ${theme.border};">
                                                <span class="tv-bp-flt-qty-box">
                                                    <button type="button" class="tv-bp-flt-step" data-key="${escHtml(it.key)}" data-dir="-1" style="background:${theme.pillBg};color:${theme.text};border:1px solid ${theme.border};">−</button>
                                                    <input class="tv-bp-flt-qty" data-key="${escHtml(it.key)}" type="number" step="0.01" min="0.01" value="${escHtml(ovVal)}" style="background:${theme.bg};color:${theme.text};border:1px solid ${theme.border};">
                                                    <button type="button" class="tv-bp-flt-step" data-key="${escHtml(it.key)}" data-dir="1" style="background:${theme.pillBg};color:${theme.text};border:1px solid ${theme.border};">+</button>
                                                </span>
                                            </td>
                                            <td style="border-bottom:1px solid ${theme.border};text-align:right;">
                                                <span style="display:inline-flex;align-items:center;gap:5px;">
                                                    <button type="button" class="tv-bp-btn tv-bp-flt-ghost" data-key="${escHtml(it.key)}" title="Preview peer order lines on chart" style="background:${isGhosted ? 'rgba(41,98,255,0.16)' : theme.bg};color:${isGhosted ? theme.accent : theme.text};border-color:${isGhosted ? theme.accent : theme.border};height:24px;padding:0 7px;">👁 ${isGhosted ? 'Previewing' : 'Preview'}</button>
                                                    <button type="button" class="tv-bp-btn tv-bp-flt-copy" data-key="${escHtml(it.key)}" style="background:${it.isSyncedToActive ? theme.pillBg : theme.accent};color:${it.isSyncedToActive ? theme.text : '#fff'};border-color:${it.isSyncedToActive ? theme.border : 'transparent'};height:24px;padding:0 9px;">${it.isSyncedToActive ? 'Copy Again' : 'Copy & Link'}</button>
                                                </span>
                                            </td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    ` : `<div style="padding:20px;text-align:center;color:${theme.muted};font-size:12px;">No pending orders for <strong>${escHtml(flt.canonSym || 'this ticker')}</strong> on other connected MT5 accounts.</div>`}
                </div>
            `;

            const groupsHtml = flt.linkedGroups && flt.linkedGroups.length ? `
                <div class="tv-bp-flt-section" style="border:1px solid ${theme.border};">
                    <div class="tv-bp-flt-sec-hd" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.text};">
                        <span>🔗 Linked Orders (${flt.linkedGroups.length})</span>
                        <span style="font-weight:500;font-size:11px;color:${theme.muted};">Linked orders sync Entry / TP / SL / Dyn SL / Close even after fill (independent lots)</span>
                    </div>
                    <table class="tv-bp-table">
                        <tbody>
                            ${flt.linkedGroups.map((g) => {
                                const peerChips = (g.peers || []).map((p) =>
                                    `<span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};font-size:10px;">${escHtml(p.accountLabel)} #${escHtml(p.ticket)} · ${p.isPending ? 'Pending' : 'Position'}</span>`
                                ).join(' ') + (g.exitedPeers || []).map((ep) =>
                                    `<span class="tv-bp-pill" style="background:rgba(242,54,69,0.12);color:#f23645;font-size:10px;">${escHtml(ep.account_id)} #${escHtml(ep.ticket)} · ${escHtml(ep.reason || 'closed')}</span>`
                                ).join(' ');
                                return `
                                    <tr>
                                        <td style="border-bottom:1px solid ${theme.border};"><strong>${escHtml(g.curSymbol)}</strong> <span style="color:${theme.muted};font-size:11px;">#${escHtml(g.curTicket)}</span></td>
                                        <td style="border-bottom:1px solid ${theme.border};"><span style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;">${peerChips || `<span style="color:${theme.muted};font-size:11px;">Standalone peer</span>`}</span></td>
                                        <td style="border-bottom:1px solid ${theme.border};">
                                            ${g.pendingUpdate ? `<span class="tv-bp-pill" style="background:rgba(245,158,11,0.16);color:#d97706;font-size:10px;">⚠ ${escHtml(g.pendingUpdate.diffs.join(', '))}</span>` : `<span class="tv-bp-pill" style="background:rgba(8,153,129,0.12);color:#089981;font-size:10px;">Synced ✓</span>`}
                                        </td>
                                        <td style="border-bottom:1px solid ${theme.border};text-align:right;">
                                            <button type="button" class="tv-bp-btn tv-bp-flt-unlink-grp" data-account="${escHtml(g.curAccountId)}" data-ticket="${escHtml(g.curTicket)}" style="background:${theme.pillBg};color:#f23645;border-color:${theme.border};height:22px;padding:0 8px;">Unlink</button>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            ` : '';

            return `<div class="tv-bp-flt-wrap">${toolbarHtml}${diffsHtml}${pendingSectionHtml}${groupsHtml}</div>`;
        }

        seedPanelTargetPrice(draft, field) {
            const ui = window.TradeUIInstance;
            if (!ui || !draft || !draft.item) return 0;
            const item = draft.item;
            const sym = item.symbol || ui.currentSymbol;
            if (!sym || ui._normalizeCleanSymbol(sym) !== ui._normalizeCleanSymbol(ui.currentSymbol)) return 0;
            const isOrd = draft.kind === 'order';
            const data = isOrd
                ? (ui.nativeOrderLines ? ui.nativeOrderLines.get(item.ticket) : null)
                : (ui.nativeLines ? ui.nativeLines.get(item.ticket) : null);
            const posLike = isOrd ? ui._asPositionLikeForOrd(item) : item;
            const entryPx = Number(isOrd ? (draft.price || item.price) : item.open_price) || 0;
            const oppVal = field === 'tp' ? Number(draft.sl || 0) : Number(draft.tp || 0);
            const anchorLine = (data && (isOrd ? data.line : data.posLine)) || null;
            const seeded = ui._computeQuickSeedPendingTargetPrice(posLike, field === 'tp' ? 'tp' : 'sl', entryPx, oppVal, anchorLine);
            if (!(seeded > 0)) return 0;
            const dec = ui._getSymbolDecimals(sym);
            const seededStr = seeded.toFixed(dec);
            if (field === 'dyn_sl') {
                draft.dynEnabled = true;
                draft.dynTrigger = seededStr;
                if (!draft.dynHardSl || !(Number(draft.dynHardSl) > 0)) {
                    const hs = ui._resolveSafetyHardSlForDyn(posLike, seeded, { _hardSlUserEdited: Boolean(draft.dynHardSlUserEdited) });
                    if (hs > 0) draft.dynHardSl = hs.toFixed(dec);
                }
            } else if (field === 'tp') {
                draft.tp = seededStr;
            } else if (field === 'sl') {
                draft.sl = seededStr;
            }
            this.syncPanelEditToChart(draft);
            return seeded;
        }

        syncPanelEditToChart(draft) {
            const ui = window.TradeUIInstance;
            if (!ui || !draft || !draft.item) return false;
            const item = draft.item;
            const sym = item.symbol || ui.currentSymbol;
            if (!sym || ui._normalizeCleanSymbol(sym) !== ui._normalizeCleanSymbol(ui.currentSymbol)) return false;
            const accId = draft.accountId || item.account_id;
            if (draft.brokerKey === 'mt5' && accId && window.MT5API && window.MT5API.activeAccountId && String(accId) !== String(window.MT5API.activeAccountId)) {
                return false;
            }
            const isOrd = draft.kind === 'order';
            const data = isOrd
                ? (ui.nativeOrderLines ? ui.nativeOrderLines.get(item.ticket) : null)
                : (ui.nativeLines ? ui.nativeLines.get(item.ticket) : null);
            const posLike = isOrd ? ui._asPositionLikeForOrd(item) : item;
            const decimals = ui._getSymbolDecimals(sym);
            const norm = (v) => (Number(v) > 0) ? (ui._roundTargetPrice(Number(v), sym) || Number(Number(v).toFixed(decimals))) : 0;
            const nextTp = norm(draft.tp);
            const nextSl = norm(draft.sl);
            const nextPx = isOrd ? norm(draft.price) : 0;
            const dynTrigger = (draft.dynEnabled && Number(draft.dynTrigger) > 0) ? norm(draft.dynTrigger) : 0;
            const defTf = ui._getDefaultDynamicSlTimeframe(posLike);
            const dynExitMode = draft.dynExitMode || 'market';
            const dynExitPreset = dynExitMode === 'specific_price' ? (draft.dynExitPreset || 'last_candle_close') : 'market';
            const dynExitPrice = (dynExitMode === 'specific_price' && dynExitPreset === 'custom' && Number(draft.dynExitPrice) > 0)
                ? norm(draft.dynExitPrice)
                : 0;
            const dynHardSl = draft.dynEnabled && Number(draft.dynHardSl) > 0
                ? norm(draft.dynHardSl)
                : (draft.dynEnabled && dynTrigger > 0
                    ? ui._resolveSafetyHardSlForDyn(posLike, dynTrigger, { _hardSlUserEdited: Boolean(draft.dynHardSlUserEdited), dynExitMode, dynExitPreset, dynExitPrice })
                    : nextSl);
            const dynStealth = Boolean(draft.dynStealth !== undefined ? draft.dynStealth : draft.hideSl);
            const stagedDynRule = draft.dynEnabled && dynTrigger > 0 ? {
                ticket: item.ticket,
                symbol: sym,
                trigger_price: dynTrigger,
                timeframe: draft.dynTf || defTf.timeframe,
                fallback_timeframe: ui._getActiveChartResolution(),
                exit_mode: dynExitMode,
                exit_preset: dynExitPreset,
                exit_price: dynExitPrice,
                hard_sl: dynHardSl,
                wick_trail: draft.dynWickTrail !== false,
                hide_sl: dynStealth,
                hide_tp: dynStealth
            } : (draft.hadExistingDyn ? null : undefined);

            if (data && !data.destroyed) {
                data.pendingTpPrice = nextTp;
                data.pendingTpCancel = nextTp === 0 && Number(item.tp || 0) > 0;
                data.pendingSlPrice = draft.dynEnabled ? (dynHardSl > 0 ? dynHardSl : null) : nextSl;
                data.pendingSlCancel = !draft.dynEnabled && nextSl === 0 && Number(item.sl || 0) > 0;
                data.pendingDynSlPrice = dynTrigger > 0 ? dynTrigger : null;
                data.pendingDynSlCancel = dynTrigger === 0 && Boolean(draft.hadExistingDyn);
                if (isOrd && nextPx > 0 && data.line && data.lastPrice !== nextPx) {
                    data.lastPrice = nextPx;
                    try { data.line.setPrice(nextPx); } catch (_) {}
                }
            }
            if (String(ui._focusedOrderTicket) !== String(item.ticket)) {
                ui._focusedOrderTicket = item.ticket;
            }

            const existingPend = ui._pendingTargetConfirm;
            const sameTicket = Boolean(existingPend && String(existingPend.ticket) === String(item.ticket));
            const wantAction = draft.dynEnabled ? 'modify_dyn_sl' : (isOrd ? 'edit_pending_order' : 'edit_both');
            const barEl = document.getElementById('tv-target-confirm-bar');
            const canPatchInPlace = Boolean(
                sameTicket &&
                barEl &&
                existingPend.actionType === wantAction &&
                existingPend.status === 'idle' &&
                !draft._forceChartRebuild
            );

            if (wantAction === 'modify_dyn_sl') {
                const existingDynRule = ui._getDynamicSlRuleForPos(posLike);
                const dynObj = (canPatchInPlace ? existingPend : {
                    actionType: 'modify_dyn_sl',
                    key: `${item.ticket}:dyn_sl`,
                    ticket: item.ticket,
                    data,
                    fallbackPos: posLike,
                    ord: isOrd ? item : undefined,
                    lineObj: (data && (data.dynSlLine || (isOrd ? data.line : data.posLine))) || null,
                    field: 'dyn_sl',
                    isTpEdit: false,
                    prevPrice: Number((existingDynRule && existingDynRule.trigger_price) || 0),
                    mode: 'edit',
                    status: 'idle',
                    statusText: '',
                    isDraft: !draft.hadExistingDyn,
                    decimals,
                    slMode: 'dyn'
                });
                dynObj.data = data;
                dynObj.fallbackPos = posLike;
                dynObj.nextPrice = dynTrigger;
                dynObj.dynTf = draft.dynTf || defTf.timeframe;
                dynObj.dynExitMode = dynExitMode;
                dynObj.dynExitPreset = dynExitPreset;
                dynObj.dynExitPrice = dynExitPrice;
                dynObj.dynWickTrail = draft.dynWickTrail !== false;
                dynObj.dynHardSl = dynHardSl;
                dynObj._hardSlUserEdited = Boolean(draft.dynHardSlUserEdited);
                dynObj.dynStealth = dynStealth;
                ui._pendingTargetConfirm = dynObj;
                if (data) ui._syncDynSlConfirmChartLines(dynObj);
                if (canPatchInPlace) {
                    const syncDomVal = (sel, val) => {
                        const el = barEl.querySelector(sel);
                        if (el && document.activeElement !== el) el.value = val;
                    };
                    syncDomVal('#tv-target-price-input', dynTrigger > 0 ? dynTrigger.toFixed(decimals) : '');
                    syncDomVal('#tv-dyn-tf-select', dynObj.dynTf);
                    syncDomVal('#tv-dyn-hardsl-input', dynObj.dynHardSl > 0 ? Number(dynObj.dynHardSl).toFixed(decimals) : '');
                    syncDomVal('#tv-dyn-exit-input', dynObj.dynExitPrice > 0 ? Number(dynObj.dynExitPrice).toFixed(decimals) : '');
                    ui._syncRRGuidesForPending(dynObj);
                    ui.syncNativeChartLines();
                    return true;
                }
                ui._renderTargetConfirmBar({ skipNotifyPanel: true, skipFocus: true });
                ui.syncNativeChartLines();
                return true;
            }

            if (canPatchInPlace) {
                existingPend.nextTp = nextTp;
                existingPend.nextSl = nextSl;
                existingPend.hideTp = Boolean(draft.hideTp);
                existingPend.hideSl = Boolean(draft.hideSl);
                existingPend.stagedDynRule = stagedDynRule;
                if (isOrd) {
                    existingPend.nextLots = Number(draft.lots || item.lots || 0.01);
                    existingPend.nextPrice = nextPx || Number(item.price || 0);
                }
                const setChartInp = (sel, numVal) => {
                    const el = barEl.querySelector(sel);
                    if (el && document.activeElement !== el) {
                        el.value = numVal > 0 ? Number(numVal).toFixed(decimals) : '';
                    }
                };
                if (isOrd) {
                    setChartInp('#tv-pend-inline-tp', nextTp);
                    setChartInp('#tv-pend-inline-sl', nextSl);
                    setChartInp('#tv-pend-inline-price', existingPend.nextPrice);
                    const lIn = barEl.querySelector('#tv-pend-inline-lots');
                    if (lIn && document.activeElement !== lIn) lIn.value = String(existingPend.nextLots);
                } else {
                    setChartInp('#tv-prot-inline-tp', nextTp);
                    setChartInp('#tv-prot-inline-sl', nextSl);
                }
                if (data && data.pendingDynSlPrice && !draft.dynEnabled) {
                    ui._removeTargetDecoyLine(data, 'dyn_sl');
                    data.pendingDynSlPrice = null;
                }
                ui.syncNativeChartLines();
                ui._syncRRGuidesForPending(existingPend);
                return true;
            }

            if (isOrd) {
                ui._pendingTargetConfirm = {
                    actionType: 'edit_pending_order',
                    key: `${item.ticket}:edit_pending_order`,
                    ticket: item.ticket,
                    ord: item,
                    data,
                    fallbackPos: posLike,
                    lineObj: (data && data.line) || null,
                    isTpEdit: false,
                    prevLots: Number(item.lots || 0.01),
                    nextLots: Number(draft.lots || item.lots || 0.01),
                    prevPrice: Number(item.price || 0),
                    nextPrice: nextPx || Number(item.price || 0),
                    prevTp: Number(item.tp || 0),
                    nextTp,
                    prevSl: Number(item.sl || 0),
                    nextSl,
                    hideTp: Boolean(draft.hideTp),
                    hideSl: Boolean(draft.hideSl),
                    stagedDynRule,
                    mode: 'edit_pending_order',
                    status: 'idle',
                    statusText: '',
                    decimals
                };
            } else {
                ui._pendingTargetConfirm = {
                    actionType: 'edit_both',
                    key: `${item.ticket}:edit_both`,
                    ticket: item.ticket,
                    data,
                    fallbackPos: item,
                    lineObj: (data && data.posLine) || null,
                    isTpEdit: false,
                    prevTp: ui._getEffectiveTargetPrice(item, 'tp'),
                    prevSl: ui._getEffectiveTargetPrice(item, 'sl'),
                    nextTp,
                    nextSl,
                    hideTp: Boolean(draft.hideTp),
                    hideSl: Boolean(draft.hideSl),
                    stagedDynRule,
                    prevPrice: Number(item.open_price || 0),
                    nextPrice: 0,
                    mode: 'edit_both',
                    status: 'idle',
                    statusText: '',
                    decimals
                };
            }
            ui._renderTargetConfirmBar({ skipNotifyPanel: true, skipFocus: true });
            ui.syncNativeChartLines();
            return true;
        }

        openInlineEditor(brokerKey, kind, item, accountId, focusField = null) {
            const ui = window.TradeUIInstance;
            const decimals = (ui && typeof ui._getSymbolDecimals === 'function') ? ui._getSymbolDecimals(item.symbol) : 2;
            const dynRule = this.getDynRule(item, accountId);
            const stealth = this.getStealthRule(item, accountId);
            const effTp = this.getEffectiveTarget(item, 'tp', accountId);
            const effSl = this.getEffectiveTarget(item, 'sl', accountId);
            const fmtOpt = (v) => (Number(v) > 0 ? Number(v).toFixed(decimals) : '');

            this.confirmActionKey = null;
            this.reverseDockDraft = null;
            this.inlineDraft = {
                key: `${kind}:${item.ticket || item.id}`,
                kind,
                brokerKey,
                accountId: String(accountId || item.account_id || ''),
                item,
                decimals,
                tp: fmtOpt(effTp.price),
                sl: fmtOpt(effSl.price),
                hideTp: Boolean(effTp.stealth),
                hideSl: Boolean(effSl.stealth),
                reduceOnly: kind === 'order' ? Boolean(item.reduceOnly || item.reduce_only) : false,
                lots: String(item.lots || 0.01),
                price: kind === 'order' ? fmtOpt(item.price || item.open_price) : '',
                dynEnabled: Boolean(dynRule && Number(dynRule.trigger_price) > 0),
                dynTrigger: fmtOpt(dynRule && dynRule.trigger_price),
                dynTf: (dynRule && dynRule.timeframe) || '5',
                dynExitMode: (dynRule && dynRule.exit_mode) || 'market',
                dynExitPreset: (dynRule && dynRule.exit_preset) || ((dynRule && dynRule.exit_mode === 'specific_price') ? 'last_candle_close' : 'market'),
                dynExitPrice: fmtOpt(dynRule && dynRule.exit_price),
                dynWickTrail: dynRule ? dynRule.wick_trail !== false : true,
                dynHardSl: fmtOpt((dynRule && dynRule.hard_sl) || effSl.price),
                dynHardSlUserEdited: Boolean(dynRule && dynRule.hard_sl_locked),
                dynStealth: Boolean((dynRule && dynRule.hide_sl) || (stealth && stealth.hide_sl)),
                hadExistingDyn: Boolean(dynRule),
                _pendingFocusField: focusField || (kind === 'order' ? 'price' : 'tp'),
                saving: false,
                err: ''
            };

            this.syncPanelEditToChart(this.inlineDraft);
            this.renderOrPatch(brokerKey, true);
        }

        discardInlineEditor(brokerKey = null) {
            if (!this.inlineDraft) return;
            const ui = window.TradeUIInstance;
            const t = this.inlineDraft.item ? this.inlineDraft.item.ticket : null;
            const bKey = brokerKey || this.inlineDraft.brokerKey || this.activeBroker;
            this.inlineDraft = null;
            if (ui && ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(t)) {
                ui._dismissTargetConfirmBar({ revert: true, skipNotifyPanel: true });
            }
            this.renderOrPatch(bKey, true);
        }

        async commitInlineEditor() {
            const d = this.inlineDraft;
            if (!d || d.saving) return;
            const ui = window.TradeUIInstance;
            d.saving = true;
            d.err = '';
            this.renderOrPatch(d.brokerKey, true);

            try {
                const item = d.item;
                const nextTp = d.tp !== '' ? Number(d.tp) : 0;
                const nextSl = d.dynEnabled
                    ? (d.dynHardSl !== '' && Number(d.dynHardSl) > 0 ? Number(d.dynHardSl) : Number(d.sl || item.sl || 0))
                    : (d.sl !== '' ? Number(d.sl) : 0);
                const nextPx = d.price !== '' ? Number(d.price) : Number(item.price || 0);
                const nextLots = d.lots !== '' ? Number(d.lots) : Number(item.lots || 0.01);
                if (!Number.isFinite(nextTp) || nextTp < 0 || !Number.isFinite(nextSl) || nextSl < 0) {
                    throw new Error('Invalid TP/SL');
                }

                let finalTicket = item.ticket || item.id;
                const editAccId = d.accountId || item.account_id || (window.MT5API ? window.MT5API.activeAccountId : '');
                if (d.brokerKey === 'mt5' && window.TVFleetMirror && typeof window.TVFleetMirror.markSelfEdited === 'function') {
                    window.TVFleetMirror.markSelfEdited(editAccId, finalTicket);
                }
                if (d.kind === 'order') {
                    if (!(nextPx > 0) || !(nextLots > 0)) throw new Error('Invalid Entry/Lots');
                    if (d.brokerKey === 'paper' && window.PaperTrading) {
                        const res = window.PaperTrading.modifyOrder({ ticket: finalTicket, accountId: d.accountId || item.account_id, price: nextPx, lots: nextLots, tp: nextTp, sl: nextSl, hideTp: d.hideTp, hideSl: d.dynEnabled ? Boolean(d.dynStealth) : d.hideSl, ...(Boolean(d.reduceOnly) !== Boolean(item.reduceOnly || item.reduce_only) ? { reduceOnly: Boolean(d.reduceOnly) } : {}) });
                        if (!res || res.success === false) throw new Error((res && res.error) || 'Paper order update failed');
                        item.update_ts = Date.now();
                    } else if (d.brokerKey === 'mt5' && window.MT5API) {
                        const res = await window.MT5API.modifyPendingOrder({ ticket: finalTicket, accountId: d.accountId || item.account_id, lots: nextLots, price: nextPx, tp: nextTp, sl: nextSl, hideTp: d.hideTp, hideSl: d.dynEnabled ? Boolean(d.dynStealth) : d.hideSl, ...(Boolean(d.reduceOnly) !== Boolean(item.reduceOnly || item.reduce_only) ? { reduceOnly: Boolean(d.reduceOnly) } : {}) });
                        if (!res || res.success === false) throw new Error((res && res.error) || 'Broker rejected order update');
                        finalTicket = res.new_ticket || res.ticket || finalTicket;
                        item.update_ts = Date.now();
                    }
                } else {
                    if (d.brokerKey === 'paper' && window.PaperTrading) {
                        const res = window.PaperTrading.modifyPosition({
                            ticket: finalTicket,
                            accountId: d.accountId || item.account_id,
                            tp: nextTp,
                            sl: d.dynEnabled ? undefined : nextSl,
                            hideTp: d.hideTp,
                            hideSl: d.dynEnabled ? undefined : d.hideSl
                        });
                        if (!res || res.success === false) throw new Error((res && res.error) || 'Paper SL/TP update failed');
                        item.update_ts = Date.now();
                    } else if (d.brokerKey === 'mt5' && window.MT5API) {
                        const prevTpEff = this.getEffectiveTarget(item, 'tp', d.accountId);
                        const needBrokerModify = !d.dynEnabled || nextTp !== prevTpEff.price || Boolean(d.hideTp) !== Boolean(prevTpEff.stealth);
                        if (needBrokerModify) {
                            const res = await window.MT5API.modifyPosition({
                                ticket: finalTicket,
                                accountId: d.accountId || item.account_id,
                                tp: nextTp,
                                sl: d.dynEnabled ? undefined : nextSl,
                                hideTp: d.hideTp,
                                hideSl: d.dynEnabled ? undefined : d.hideSl
                            });
                            if (!res || res.success === false) throw new Error((res && res.error) || 'Broker rejected SL/TP');
                            item.update_ts = Date.now();
                        }
                    }
                }

                // Persist or remove Dynamic Candle-Close SL rule cleanly
                if (window.TradingEngine) {
                    const accId = d.accountId || item.account_id;
                    if (d.dynEnabled && Number(d.dynTrigger) > 0 && typeof window.TradingEngine.setDynamicSlRule === 'function') {
                        const exitMode = d.dynExitMode || 'market';
                        const exitPreset = exitMode === 'specific_price' ? (d.dynExitPreset || 'last_candle_close') : 'market';
                        const exitPrice = (exitMode === 'specific_price' && exitPreset === 'custom') ? Number(d.dynExitPrice || 0) : 0;
                        await window.TradingEngine.setDynamicSlRule({
                            accountId: accId,
                            ticket: finalTicket,
                            symbol: item.symbol,
                            triggerPrice: Number(d.dynTrigger),
                            timeframe: d.dynTf || '5',
                            fallbackTimeframe: d.dynTf || '5',
                            exitMode,
                            exitPreset,
                            exitPrice,
                            hardSl: Number(nextSl || 0),
                            digits: d.decimals,
                            wickTrail: d.dynWickTrail !== false,
                            hardSlLocked: Boolean(d.dynHardSlUserEdited),
                            hideSl: Boolean(d.dynStealth),
                            hideTp: Boolean(d.hideTp || d.dynStealth)
                        });
                    } else if (!d.dynEnabled && d.hadExistingDyn && typeof window.TradingEngine.deleteDynamicSlRule === 'function') {
                        await window.TradingEngine.deleteDynamicSlRule(finalTicket, accId, item.symbol);
                    }
                }

                if (ui) {
                    if (ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(item.ticket)) {
                        ui._dismissTargetConfirmBar({ revert: false, skipNotifyPanel: true });
                    }
                    ui.logActivity('Inline Save', `${d.kind === 'order' ? 'Order' : 'Position'} #${finalTicket} updated`);
                    ui.syncNativeChartLines();
                }

                this.inlineDraft = null;
                if (d.brokerKey === 'mt5' && window.MT5API) {
                    await Promise.allSettled([
                        window.MT5API.fetchPositions(d.accountId),
                        window.MT5API.fetchOrders(d.accountId),
                        typeof window.MT5API.fetchStealthTargets === 'function' ? window.MT5API.fetchStealthTargets(d.accountId) : Promise.resolve(),
                        typeof window.MT5API.fetchDynamicSlRules === 'function' ? window.MT5API.fetchDynamicSlRules(d.accountId) : Promise.resolve(),
                        typeof window.MT5API.fetchFleetMirrorSnapshot === 'function' ? window.MT5API.fetchFleetMirrorSnapshot() : Promise.resolve()
                    ]);
                }
                this.renderOrPatch(d.brokerKey, true);
                this.syncBadgesToDock();
            } catch (err) {
                d.saving = false;
                d.err = (err && err.message) ? err.message : 'Save failed';
                this.renderOrPatch(d.brokerKey, true);
            }
        }

        bindSlotEvents(brokerKey, slot, snap) {
            const ui = window.TradeUIInstance;

            const sel = slot.querySelector('.tv-bp-select');
            if (sel) {
                if (!sel._tvSelEventsBound) {
                    sel._tvSelEventsBound = true;
                    const holdSelect = () => { this._selectInteractingUntil = Date.now() + 12000; };
                    sel.addEventListener('pointerdown', holdSelect, { passive: true });
                    sel.addEventListener('touchstart', holdSelect, { passive: true });
                    sel.addEventListener('focus', holdSelect, { passive: true });
                    sel.addEventListener('blur', () => { this._selectInteractingUntil = 0; });
                }
                sel.onchange = async (e) => {
                    this._selectInteractingUntil = 0;
                    const id = String(e.target.value);
                    this.confirmActionKey = null;
                    this.inlineDraft = null;
                    if (brokerKey === 'mt5') {
                        const actId = window.MT5API && window.MT5API.activeAccountId ? String(window.MT5API.activeAccountId) : '';
                        this.inspectedMt5AccountId = (actId && id === actId) ? null : id;
                        this.renderOrPatch('mt5', true);
                        this.syncBadgesToDock();
                        this._syncInspectQuoteLoop();
                        this._pollInspectQuotesOnce();
                        if (window.MT5API) {
                            Promise.allSettled([
                                window.MT5API.fetchPositions(id),
                                window.MT5API.fetchOrders(id)
                            ]).then(() => this.scheduleRefresh('mt5'));
                        }
                    } else if (brokerKey === 'paper') {
                        this.inspectedPaperAccountId = id;
                        this.inspectedPaperScope = 'auto';
                        this.paperHistoryPage = 0;
                        this.paperLedgerPage = 0;
                        this.paperPagedHistory = null;
                        this.paperPagedLedger = null;
                        if (window.PaperTrading && typeof window.PaperTrading.hydrateScope === 'function') {
                            window.PaperTrading.hydrateScope(id);
                        }
                        this.renderOrPatch('paper', true);
                        this.syncBadgesToDock();
                    } else if (brokerKey === 'fyers' && window.FyersAPI && typeof window.FyersAPI.setActiveAccount === 'function') {
                        await window.FyersAPI.setActiveAccount(id);
                        this.renderOrPatch('fyers', true);
                    }
                };
                window.TVBrokerAccountMenu?.enhance?.(brokerKey, slot, snap, sel);
            }

            const backBtn = slot.querySelector('.tv-bp-back-active');
            if (backBtn) backBtn.onclick = () => window.TVBrokerAccountMenu?.handleBackToActive?.(this, brokerKey);
            const setActBtn = slot.querySelector('.tv-bp-set-active');
            if (setActBtn && snap.targetAccount) setActBtn.onclick = () => window.TVBrokerAccountMenu?.handleSetActive?.(this, brokerKey, snap);

            const exitArchBtn = slot.querySelector('.tv-bp-exit-archived');
            if (exitArchBtn) {
                exitArchBtn.onclick = () => {
                    this.archivedInspect[brokerKey] = null;
                    this.pnlInspectedTrade = null;
                    this.renderOrPatch(brokerKey, true);
                };
            }
            slot.querySelectorAll('.tv-bp-inspect-archived').forEach((btn) => {
                btn.onclick = async () => {
                    const aKey = btn.getAttribute('data-arch-key');
                    const aId = btn.getAttribute('data-arch-id');
                    const db = window.TVAccountArchiveDB;
                    let bundle = db && typeof db.getArchiveBundle === 'function' ? await db.getArchiveBundle(brokerKey, aKey || aId) : null;
                    if (!bundle && brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.queryHistoryPaged === 'function' && aId) {
                        const [hp, lp] = await Promise.all([
                            window.PaperTrading.queryHistoryPaged(0, 2000, aId, 'main').catch(() => ({ items: [] })),
                            window.PaperTrading.queryLedgerPaged(0, 2000, aId, 'main').catch(() => ({ items: [] }))
                        ]);
                        const pa = (window.PaperTrading.getArchivedAccounts?.() || []).find(x => x.id === aId) || { id: aId, name: aId };
                        bundle = {
                            account: { archiveKey: aKey, accountId: aId, label: pa.name || aId, currencySym: (String(pa.currency || '').toUpperCase() === 'INR') ? '₹' : '$', summary: pa.summary || {}, archivedAt: pa.archivedAt || 0 },
                            records: { history: hp.items || [], ledger: lp.items || [] }
                        };
                    }
                    if (bundle) {
                        this.archivedInspect[brokerKey] = bundle;
                        if (this.subTabs[brokerKey] === 'all_accounts' || this.subTabs[brokerKey] === 'positions') {
                            this.subTabs[brokerKey] = 'pnl';
                            this.pnlGranularity = 'month';
                            this.syncPnlAutoFullscreen(brokerKey, 'pnl');
                        }
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-restore-archived').forEach((btn) => {
                btn.onclick = async () => {
                    const aId = btn.getAttribute('data-arch-id');
                    if (brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.restoreArchivedAccount === 'function') {
                        await window.PaperTrading.restoreArchivedAccount(aId);
                        this.archivedInspect.paper = null;
                        this.renderOrPatch('paper', true);
                        this.syncBadgesToDock();
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-purge-archived-confirm').forEach((btn) => {
                btn.onclick = async () => {
                    const aKey = btn.getAttribute('data-arch-key');
                    const aId = btn.getAttribute('data-arch-id');
                    this.confirmActionKey = null;
                    if (brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.purgeArchivedAccount === 'function') {
                        await window.PaperTrading.purgeArchivedAccount(aId);
                    } else if (window.TVAccountArchiveDB && typeof window.TVAccountArchiveDB.purgeArchive === 'function') {
                        await window.TVAccountArchiveDB.purgeArchive(brokerKey, aKey || aId);
                    }
                    if (this.archivedInspect[brokerKey] && this.archivedInspect[brokerKey].account && this.archivedInspect[brokerKey].account.archiveKey === aKey) {
                        this.archivedInspect[brokerKey] = null;
                    }
                    this.renderOrPatch(brokerKey, true);
                };
            });

            const fyersSyncBtn = slot.querySelector('.tv-bp-fyers-sync');
            if (fyersSyncBtn && window.FyersAPI && typeof window.FyersAPI.refreshAccountSnapshot === 'function') {
                fyersSyncBtn.onclick = async () => {
                    fyersSyncBtn.disabled = true;
                    fyersSyncBtn.textContent = 'Syncing…';
                    try {
                        if (typeof window.FyersAPI.connectOrderWebSocket === 'function') {
                            window.FyersAPI.connectOrderWebSocket();
                        }
                        const res = await window.FyersAPI.refreshAccountSnapshot({ force: true, includeProfile: true, reason: 'manual_sync' });
                        if (res && res.rateLimited && window.FyersAPI.showToast) {
                            window.FyersAPI.showToast(res.error || 'FYERS rate limit protection active', 'warning');
                        }
                    } finally {
                        this.renderOrPatch('fyers', true);
                        this.syncBadgesToDock();
                    }
                };
            }

            slot.querySelectorAll('.tv-bp-fyers-ord-scope').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    this.fyersOrdersShowAll = b.getAttribute('data-show-all') === '1';
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-ord-status-all').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const sc = b.getAttribute('data-scope') === 'live' ? 'live' : 'hist';
                    if (sc === 'live') this.fyersLiveOrderStatuses = null;
                    else this.fyersHistOrderStatuses = null;
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-ord-status-reset').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const sc = b.getAttribute('data-scope') === 'live' ? 'live' : 'hist';
                    if (sc === 'live') this.fyersLiveOrderStatuses = new Set(['executed']);
                    else this.fyersHistOrderStatuses = new Set(['executed']);
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-ord-status-btn').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const sc = b.getAttribute('data-scope') === 'live' ? 'live' : 'hist';
                    const key = b.getAttribute('data-status');
                    if (!key) return;
                    const prop = sc === 'live' ? 'fyersLiveOrderStatuses' : 'fyersHistOrderStatuses';
                    const cur = this[prop];
                    if (!(cur instanceof Set)) {
                        this[prop] = new Set([key]);
                    } else {
                        const next = new Set(cur);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        this[prop] = next;
                    }
                    this.renderOrPatch(brokerKey, true);
                };
            });

            const runFyersHistFetch = async (pageOverride = null, forceRefresh = false) => {
                if (!window.FyersAPI || typeof window.FyersAPI.fetchFyersHistory !== 'function') return;
                const fromIn = slot.querySelector('.tv-bp-hist-from');
                const toIn = slot.querySelector('.tv-bp-hist-to');
                const fromDate = fromIn ? fromIn.value : undefined;
                const toDate = toIn ? toIn.value : undefined;
                const snapNow = this.getBrokerSnapshot('fyers');
                const curPg = Math.max(1, Number((snapNow.historyMeta && snapNow.historyMeta.pageNo) || 1));
                const pageNo = pageOverride !== null ? Math.max(1, pageOverride) : curPg;
                await window.FyersAPI.fetchFyersHistory({ fromDate, toDate, pageNo, force: Boolean(forceRefresh) });
                this.renderOrPatch('fyers', true);
            };
            slot.querySelectorAll('.tv-bp-rev-mode').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const rev = b.getAttribute('data-rev') === 'split_at_zero' ? 'split_at_zero' : 'keep_flip';
                    this.reversalMode = rev;
                    try {
                        if (typeof localStorage !== 'undefined') localStorage.setItem('tv_bp_rev_mode', rev);
                    } catch (_) {}
                    this.renderOrPatch(brokerKey, true);
                };
            });
            const dateTriggerBtn = slot.querySelector('.tv-bp-date-trigger');
            if (dateTriggerBtn) {
                dateTriggerBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.openDateRangePopover(brokerKey, dateTriggerBtn);
                };
            }
            slot.querySelectorAll('.tv-bp-hist-preset').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const preset = b.getAttribute('data-preset') || 'all';
                    this.setHistoryDateFilter(brokerKey, preset);
                };
            });
            const hFromIn = slot.querySelector('.tv-bp-hist-from');
            const hToIn = slot.querySelector('.tv-bp-hist-to');
            if (hFromIn) {
                hFromIn.onchange = () => {
                    this.setHistoryDateFilter(brokerKey, 'custom', hFromIn.value, hToIn ? hToIn.value : '');
                };
            }
            if (hToIn) {
                hToIn.onchange = () => {
                    this.setHistoryDateFilter(brokerKey, 'custom', hFromIn ? hFromIn.value : '', hToIn.value);
                };
            }
            slot.querySelectorAll('.tv-bp-fyers-hist-mode').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const mode = b.getAttribute('data-mode') || 'paired';
                    if (mode === 'orders') {
                        this.fyersHistoryMode = 'orders';
                    } else {
                        this.fyersHistoryMode = 'trades';
                        this.historyViewMode = (mode === 'raw') ? 'raw' : 'paired';
                    }
                    this.renderOrPatch(brokerKey, true);
                };
            });
            const fHistLoad = slot.querySelector('.tv-bp-fyers-hist-load');
            if (fHistLoad) fHistLoad.onclick = (e) => {
                e.stopPropagation();
                if (!this.historyFromDate && !this.historyToDate && window.FyersAPI && typeof window.FyersAPI.loadPriorFyHistory === 'function') {
                    window.FyersAPI.loadPriorFyHistory().then(() => this.renderOrPatch('fyers', true));
                } else {
                    runFyersHistFetch(1, true);
                }
            };
            const fPriorFyBtn = slot.querySelector('.tv-bp-fyers-prior-fy');
            if (fPriorFyBtn && window.FyersAPI && typeof window.FyersAPI.loadPriorFyHistory === 'function') {
                fPriorFyBtn.onclick = async (e) => {
                    e.stopPropagation();
                    fPriorFyBtn.disabled = true;
                    fPriorFyBtn.textContent = 'Loading…';
                    await window.FyersAPI.loadPriorFyHistory();
                    this.renderOrPatch('fyers', true);
                };
            }
            slot.querySelectorAll('.tv-bp-fyers-hist-page').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const dir = Number(b.getAttribute('data-dir') || 0);
                    const snapNow = this.getBrokerSnapshot('fyers');
                    const curPg = Math.max(1, Number((snapNow.historyMeta && snapNow.historyMeta.pageNo) || 1));
                    runFyersHistFetch(Math.max(1, curPg + dir));
                };
            });

            slot.querySelectorAll('.tv-bp-fyers-set-active').forEach((b) => {
                b.onclick = async (e) => {
                    e.stopPropagation();
                    const aid = b.getAttribute('data-account');
                    if (aid && window.FyersAPI && typeof window.FyersAPI.setActiveAccount === 'function') {
                        await window.FyersAPI.setActiveAccount(aid);
                        this.renderOrPatch('fyers', true);
                        this.syncBadgesToDock();
                    }
                };
            });

            const fPlanSel = slot.querySelector('.tv-bp-fyers-plan');
            if (fPlanSel && window.FyersAPI && typeof window.FyersAPI.setRatePlan === 'function') {
                fPlanSel.onchange = (e) => {
                    window.FyersAPI.setRatePlan(e.target.value);
                    this.renderOrPatch('fyers', true);
                };
            }

            const refreshBtn = slot.querySelector('.tv-bp-refresh');
            if (refreshBtn && window.MT5API) {
                refreshBtn.onclick = async () => {
                    refreshBtn.textContent = 'Syncing...';
                    refreshBtn.disabled = true;
                    try {
                        if (window.TVMt5TunnelGuard?.fastRecoverEndpoints) {
                            await window.TVMt5TunnelGuard.fastRecoverEndpoints(window.MT5API, { manual: true });
                        } else {
                            await window.MT5API.syncAllEndpointsFromGist?.(false).catch(() => null);
                            await window.MT5API.syncAccounts?.(true).catch(() => null);
                        }
                        if (snap.targetAccount) {
                            const id = String(snap.targetAccount.id);
                            await Promise.allSettled([window.MT5API.fetchPositions(id), window.MT5API.fetchOrders(id)]);
                        }
                    } finally {
                        refreshBtn.disabled = false;
                        this.renderOrPatch('mt5', true);
                        this.syncBadgesToDock();
                    }
                };
            }

            const closeExitDrawerSmoothly = (exKey) => {
                this.confirmActionKey = null;
                if (exKey && exKey.startsWith('exit_acc:')) this.exitSelectedTickers.delete(exKey);
                const snapNow = this.getBrokerSnapshot(brokerKey);
                const activeSubNow = this.subTabs[brokerKey] || 'positions';
                this.structSigByBroker.set(brokerKey, this.computeStructureSignature(brokerKey, snapNow, activeSubNow));
                slot.querySelectorAll('tr.tv-bp-pos-row, tr.tv-bp-ord-row').forEach((tr) => { tr.style.opacity = ''; });
                const armEl = slot.querySelector('.tv-bp-exit-arm');
                if (armEl) {
                    armEl.setAttribute('aria-expanded', 'false');
                    armEl.classList.remove('tv-bp-exit-arm-active');
                    armEl.style.background = 'rgba(242,54,69,0.10)';
                    armEl.style.borderColor = 'rgba(242,54,69,0.35)';
                    const carets = armEl.querySelectorAll('span');
                    if (carets.length > 1) carets[carets.length - 1].textContent = '▾';
                }
                const barEl = slot.querySelector('#tv-bp-exit-ticker-bar');
                if (!barEl || !barEl.hasAttribute('data-open')) {
                    this.renderOrPatch(brokerKey, true);
                    return;
                }
                barEl.classList.remove('tv-bp-exit-no-anim');
                void barEl.offsetHeight;
                barEl.removeAttribute('data-open');
                barEl.style.borderTopColor = 'transparent';
                const transitions = typeof barEl.getAnimations === 'function'
                    ? barEl.getAnimations().filter(a => typeof CSSTransition !== 'undefined' ? a instanceof CSSTransition : true)
                    : [];
                const finishHide = () => {
                    if (this.confirmActionKey === null && barEl && !barEl.hasAttribute('data-open')) {
                        barEl.hidden = true;
                    }
                };
                if (transitions.length > 0) {
                    Promise.race([
                        Promise.allSettled(transitions.map(t => t.finished)),
                        new Promise(r => setTimeout(r, 260))
                    ]).then(finishHide);
                } else {
                    finishHide();
                }
            };

            const syncExitRowDimming = (exKey) => {
                const selSet = exKey && this.confirmActionKey === exKey ? this.exitSelectedTickers.get(exKey) : null;
                slot.querySelectorAll('tr.tv-bp-pos-row, tr.tv-bp-ord-row').forEach((tr) => {
                    const sym = cleanSymName(tr.getAttribute('data-symbol') || '');
                    tr.style.opacity = (selSet && sym && !selSet.has(sym)) ? '0.38' : '';
                });
            };

            const bindExitBarControls = (barEl) => {
                if (!barEl) return;
                barEl.querySelectorAll('.tv-bp-exit-tick-all').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const key = btn.getAttribute('data-exit-key');
                        const snapNow = this.getBrokerSnapshot(brokerKey);
                        const syms = Array.from(new Set([...snapNow.positions, ...snapNow.orders].map(it => cleanSymName(it.symbol || it.ticker || '')).filter(Boolean)));
                        if (key) this.exitSelectedTickers.set(key, new Set(syms));
                        updateExitDrawerInPlace(key);
                    };
                });
                barEl.querySelectorAll('.tv-bp-exit-tick-none').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const key = btn.getAttribute('data-exit-key');
                        if (key) this.exitSelectedTickers.set(key, new Set());
                        updateExitDrawerInPlace(key);
                    };
                });
                barEl.querySelectorAll('.tv-bp-exit-tick-chip').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const key = btn.getAttribute('data-exit-key');
                        const sym = cleanSymName(btn.getAttribute('data-ticker') || '');
                        if (!key || !sym) return;
                        let set = this.exitSelectedTickers.get(key);
                        if (!set) {
                            set = new Set();
                            this.exitSelectedTickers.set(key, set);
                        }
                        if (set.has(sym)) set.delete(sym);
                        else set.add(sym);
                        updateExitDrawerInPlace(key);
                    };
                });
                barEl.querySelectorAll('.tv-bp-confirm-cancel').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        closeExitDrawerSmoothly(this.confirmActionKey);
                    };
                });
                barEl.querySelectorAll('.tv-bp-exit-confirm').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const exKey = btn.getAttribute('data-confirm-key') || `exit_acc:${brokerKey}:${btn.getAttribute('data-account')}`;
                        const selSet = this.exitSelectedTickers.get(exKey);
                        const selArr = selSet ? Array.from(selSet) : null;
                        this.confirmActionKey = null;
                        this.exitSelectedTickers.delete(exKey);
                        this.executeExitAccountTrades(brokerKey, btn.getAttribute('data-account'), selArr);
                    };
                });
            };

            const updateExitDrawerInPlace = (exKey) => {
                const snapNow = this.getBrokerSnapshot(brokerKey);
                const themeNow = this.getTheme();
                const barEl = slot.querySelector('#tv-bp-exit-ticker-bar');
                const innerEl = barEl && barEl.querySelector('.tv-bp-exit-bar-inner');
                if (!barEl || !innerEl) {
                    this._suppressExitBarEntry = true;
                    this.renderOrPatch(brokerKey, true);
                    return;
                }
                const leftEl = innerEl.querySelector('.tv-bp-exit-left');
                const prevScrollLeft = leftEl ? leftEl.scrollLeft : 0;
                innerEl.innerHTML = this.renderExitDrawerInnerHtml(brokerKey, snapNow, themeNow);
                const nextLeft = innerEl.querySelector('.tv-bp-exit-left');
                if (nextLeft && prevScrollLeft > 0) nextLeft.scrollLeft = prevScrollLeft;
                bindExitBarControls(barEl);
                syncExitRowDimming(exKey);
                const activeSubNow = this.subTabs[brokerKey] || 'positions';
                this.structSigByBroker.set(brokerKey, this.computeStructureSignature(brokerKey, snapNow, activeSubNow));
            };

            const openExitDrawerSmoothly = (exKey) => {
                this.confirmActionKey = exKey;
                if (exKey && exKey.startsWith('exit_acc:')) this.exitSelectedTickers.delete(exKey);
                const snapNow = this.getBrokerSnapshot(brokerKey);
                const themeNow = this.getTheme();
                const barEl = slot.querySelector('#tv-bp-exit-ticker-bar');
                const innerEl = barEl && barEl.querySelector('.tv-bp-exit-bar-inner');
                if (!barEl || !innerEl) {
                    this._suppressExitBarEntry = false;
                    this.renderOrPatch(brokerKey, true);
                    return;
                }
                const armEl = slot.querySelector('.tv-bp-exit-arm');
                if (armEl) {
                    armEl.setAttribute('aria-expanded', 'true');
                    armEl.classList.add('tv-bp-exit-arm-active');
                    armEl.style.background = 'rgba(242,54,69,0.18)';
                    armEl.style.borderColor = '#f23645';
                    const carets = armEl.querySelectorAll('span');
                    if (carets.length > 1) carets[carets.length - 1].textContent = '▴';
                }
                innerEl.innerHTML = this.renderExitDrawerInnerHtml(brokerKey, snapNow, themeNow);
                bindExitBarControls(barEl);
                syncExitRowDimming(exKey);
                const activeSubNow = this.subTabs[brokerKey] || 'positions';
                this.structSigByBroker.set(brokerKey, this.computeStructureSignature(brokerKey, snapNow, activeSubNow));
                barEl.classList.remove('tv-bp-exit-no-anim');
                barEl.removeAttribute('data-open');
                barEl.hidden = false;
                barEl.style.borderTopColor = 'transparent';
                void barEl.offsetHeight;
                const openFrame = () => {
                    if (this.confirmActionKey !== exKey) return;
                    barEl.setAttribute('data-open', 'true');
                    barEl.style.borderTopColor = themeNow.border;
                };
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(openFrame);
                else openFrame();
            };

            slot.querySelectorAll('.tv-bp-show-more-rows').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const sub = btn.getAttribute('data-sub') || 'positions';
                    const k = `${brokerKey}:${sub}`;
                    this.tableRowLimits.set(k, (this.tableRowLimits.get(k) || 60) + 60);
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-show-all-rows').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const sub = btn.getAttribute('data-sub') || 'positions';
                    this.tableRowLimits.set(`${brokerKey}:${sub}`, Number.MAX_SAFE_INTEGER);
                    this.renderOrPatch(brokerKey, true);
                };
            });
            // Inline confirmation arm / cancel / ticker selection / execute (zero browser popups!)
            slot.querySelectorAll('.tv-bp-confirm-arm, .tv-bp-exit-arm').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const key = btn.getAttribute('data-confirm-key');
                    if (btn.classList.contains('tv-bp-exit-arm') && key && key.startsWith('exit_acc:')) {
                        if (this.confirmActionKey === key) closeExitDrawerSmoothly(key);
                        else openExitDrawerSmoothly(key);
                        return;
                    }
                    if (key && key.startsWith('exit_acc:')) this.exitSelectedTickers.delete(key);
                    this._suppressExitBarEntry = false;
                    this.reverseDockDraft = null;
                    this.confirmActionKey = key;
                    this.renderOrPatch(brokerKey, true);
                };
            });
            bindExitBarControls(slot.querySelector('#tv-bp-exit-ticker-bar'));
            slot.querySelectorAll('.tv-bp-confirm-cancel').forEach((btn) => {
                if (btn.closest('#tv-bp-exit-ticker-bar')) return;
                btn.onclick = (e) => {
                    e.stopPropagation();
                    this.confirmActionKey = null;
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.onkeydown = (e) => {
                if (e.key === 'Escape' && this.confirmActionKey && this.confirmActionKey.startsWith('exit_acc:')) {
                    e.stopPropagation();
                    closeExitDrawerSmoothly(this.confirmActionKey);
                }
            };

            if (!slot._tvSubtabDelegated) {
                slot._tvSubtabDelegated = true;
                const activateSubtab = (btn) => {
                    if (!btn) return;
                    const nextSub = btn.getAttribute('data-subtab');
                    this.mobileSubtabsOpen = false;
                    if (!nextSub || this.subTabs[brokerKey] === nextSub) {
                        this.renderOrPatch(brokerKey, true);
                        return;
                    }
                    this.subTabs[brokerKey] = nextSub;
                    this.confirmActionKey = null;
                    this.reverseDockDraft = null;
                    this._flashHistReturnKey = '';
                    if (nextSub === 'pnl') {
                        this.pnlGranularity = 'month';
                        this.historyRangePreset = 'all';
                        this.historyFromDate = '';
                        this.historyToDate = '';
                        this.pnlSelectedPeriodKey = '';
                        this.pnlInspectedTrade = null;
                        this._pnlInspectReturn = null;
                    } else {
                        this._pnlInspectReturn = null;
                    }
                    slot._tvHdrCollapsed = false;
                    slot._tvMobCompactIcons = false;
                    slot._tvLastScrollTop = 0;
                    slot._tvLastCompactTop = 0;
                    slot._tvScrollCollapseLockUntil = Date.now() + 260;
                    slot._tvCompactCollapseLockUntil = 0;
                    this.syncPnlAutoFullscreen(brokerKey, nextSub);
                    const snapNow = this.getBrokerSnapshot(brokerKey);
                    const aidNow = snapNow && snapNow.targetAccount ? String(snapNow.targetAccount.id) : '';
                    const histStale = !this.historyCache.has(aidNow) || (Date.now() - Number(this._histFetchedAt?.get(aidNow) || 0) > 8000);
                    if ((nextSub === 'history' || nextSub === 'pnl' || nextSub === 'ledger' || nextSub === 'prop_rules') && brokerKey === 'mt5' && aidNow && histStale) this.loadMt5History(aidNow); else if ((nextSub === 'history' || nextSub === 'pnl') && brokerKey === 'fyers' && window.FyersAPI && typeof window.FyersAPI.fetchFyersHistory === 'function' && (!snapNow || !snapNow.historyMeta || (!snapNow.historyMeta.loadedOnce && !snapNow.historyMeta.loading))) {
                        window.FyersAPI.fetchFyersHistory({ pageNo: 1 }).catch(() => {});
                    } else if (nextSub === 'ledger' && brokerKey === 'fyers' && window.FyersAPI && typeof window.FyersAPI.syncOfficialReports === 'function' && (!snapNow || !snapNow.historyMeta || (!snapNow.historyMeta.reportsLoadedOnce && !snapNow.historyMeta.reportsLoading))) {
                        window.FyersAPI.syncOfficialReports({}).catch(() => {});
                    }
                    this.renderOrPatch(brokerKey, true);
                };
                slot.addEventListener('pointerdown', (e) => {
                    if (e.button !== undefined && e.button !== 0) return;
                    if (e.pointerType && e.pointerType !== 'mouse') return;
                    const btn = e.target && e.target.closest ? e.target.closest('.tv-bp-subtab, .tv-bp-mob-qtab') : null;
                    if (!btn || !slot.contains(btn) || btn.classList.contains('tv-pst-subtab')) return;
                    slot._tvLastSubtabDownAt = Date.now();
                    activateSubtab(btn);
                });
                slot.addEventListener('click', (e) => {
                    const trig = e.target && e.target.closest ? e.target.closest('.tv-bp-mob-sub-trigger') : null;
                    if (trig && slot.contains(trig)) {
                        e.stopPropagation();
                        this.mobileSubtabsOpen = !this.mobileSubtabsOpen;
                        this.renderOrPatch(brokerKey, true);
                        return;
                    }
                    if (Date.now() - (slot._tvLastSubtabDownAt || 0) < 350 && e.detail > 0) return;
                    if (window.TVBulkOrderLedger && typeof window.TVBulkOrderLedger.handlePanelClick === 'function' && window.TVBulkOrderLedger.handlePanelClick(e, slot, this, brokerKey)) return;
                    const btn = e.target && e.target.closest ? e.target.closest('.tv-bp-subtab, .tv-bp-mob-qtab') : null;
                    if (!btn || !slot.contains(btn) || btn.classList.contains('tv-pst-subtab')) return;
                    activateSubtab(btn);
                });
            }

            const symIn = slot.querySelector('.tv-bp-filter-sym');
            const symWrap = slot.querySelector('.tv-bp-sym-filter-wrap');
            if (symIn) {
                symIn.onfocus = () => {
                    if (symWrap) this.renderSymbolSuggestDropdown(brokerKey, symWrap, this.getBrokerSnapshot(brokerKey));
                };
                symIn.onclick = (e) => {
                    e.stopPropagation();
                    if (symWrap) this.renderSymbolSuggestDropdown(brokerKey, symWrap, this.getBrokerSnapshot(brokerKey));
                };
                symIn.oninput = (e) => {
                    this.symbolFilter = e.target.value || '';
                    this.pnlSelectedPeriodKey = '';
                    this.symbolPickerOpen = true;
                    this.renderOrPatch(brokerKey, true);
                    const restored = slot.querySelector('.tv-bp-filter-sym');
                    if (restored) {
                        restored.focus();
                        restored.setSelectionRange(restored.value.length, restored.value.length);
                    }
                };
                symIn.onkeydown = (e) => {
                    if (e.key === 'Escape') {
                        this.closeSymbolSuggestDropdown();
                        symIn.blur();
                    }
                };
            }
            slot.querySelectorAll('.tv-bp-sym-chip').forEach((chip) => {
                chip.onclick = (e) => {
                    e.stopPropagation();
                    const s = chip.getAttribute('data-sym');
                    if (s) this.selectedSymbols.delete(s);
                    else this.selectedSymbols.clear();
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-sym-clear-btn, .tv-bp-filter-clear').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    this.selectedSymbols.clear();
                    this.symbolFilter = '';
                    this.pnlSelectedPeriodKey = '';
                    this.closeSymbolSuggestDropdown();
                    this.renderOrPatch(brokerKey, true);
                };
            });

            const exportBtn = slot.querySelector('.tv-bp-export-csv');
            if (exportBtn) exportBtn.onclick = () => this.exportCsv(brokerKey, snap);

            const newOrdBtn = slot.querySelector('.tv-bp-new-order');
            if (newOrdBtn && ui && typeof ui.openOrderTicket === 'function') {
                newOrdBtn.onclick = () => ui.openOrderTicket('BUY');
            }

            slot.querySelectorAll('.tv-bp-open-fyers').forEach((b) => {
                b.onclick = () => {
                    if (window.FyersUI && typeof window.FyersUI.openModal === 'function') window.FyersUI.openModal();
                };
            });

            const targetPaperId = (snap && snap.targetAccount && snap.targetAccount.id) ? snap.targetAccount.id : (window.PaperTrading ? window.PaperTrading.getTabAccountId() : 'paper_default');
            const targetPaperScope = (snap && snap.paperScope) ? snap.paperScope : 'main';
            const getPaperAmt = () => Math.abs(parseFloat(slot.querySelector('.tv-bp-paper-dep-in')?.value || '0'));

            const conflictBtn = slot.querySelector('.tv-bp-paper-conflict-tag');
            if (conflictBtn) {
                conflictBtn.onclick = () => {
                    const pConf = snap && snap.chartPendingConflict;
                    if (!pConf || !pConf.hasConflict) return;
                    if (pConf.otherTabLive) {
                        window.FyersAPI?.showToast?.(pConf.reason, 'warning');
                    } else {
                        window.PaperTrading?.takeOverSameChartConflict?.(null, targetPaperId);
                    }
                };
            }

            const tabLockBtn = slot.querySelector('.tv-bp-paper-tablock');
            if (tabLockBtn && window.TradingEngine) {
                tabLockBtn.onclick = () => {
                    const isPaperExecOnTab = Boolean(window.TradingEngine?.getActiveBrokerKey ? window.TradingEngine.getActiveBrokerKey() === 'paper' : window.PaperTrading?.isTabPaperMode?.());
                    const isSameActive = Boolean(isPaperExecOnTab && window.PaperTrading?.getTabAccountId?.() === targetPaperId);
                    if (isSameActive) {
                        this.inspectedPaperAccountId = null;
                        window.TradingEngine.setBrokerMode('auto');
                        const inRep = Boolean(window.TVBarReplay?.isActive?.());
                        window.FyersAPI?.showToast?.(inRep ? 'Paper Mode OFF — exit Bar Replay to place live orders.' : 'Paper Mode OFF — returned to Live execution', inRep ? 'warning' : 'success');
                    } else {
                        const elig = (window.PaperTrading && typeof window.PaperTrading.isAccountEligibleForChart === 'function')
                            ? window.PaperTrading.isAccountEligibleForChart(targetPaperId)
                            : { ok: true };
                        if (!elig.ok) {
                            window.FyersAPI?.showToast?.(elig.reason || 'Account is restricted for this chart / server / mode', 'warning');
                            return;
                        }
                        this.inspectedPaperAccountId = null;
                        window.TradingEngine.setBrokerMode('paper', targetPaperId);
                        window.FyersAPI?.showToast?.(`Active Paper account: ${snap.targetAccount?.name || targetPaperId}`, 'success');
                    }
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            }

            const scopeBtn = slot.querySelector('.tv-bp-paper-scope');
            if (scopeBtn) {
                scopeBtn.onclick = () => {
                    this.inspectedPaperScope = scopeBtn.getAttribute('data-scope') || 'main';
                    this.paperHistoryPage = 0;
                    this.paperLedgerPage = 0;
                    this.paperPagedHistory = null;
                    this.paperPagedLedger = null;
                    window.PaperTrading?.hydrateScope?.(targetPaperId, this.inspectedPaperScope);
                    this.renderOrPatch('paper', true);
                };
            }

            const newAccBtn = slot.querySelector('.tv-bp-paper-new');
            if (newAccBtn) newAccBtn.onclick = () => window.PaperAccountsUI?.openAccountModal?.(null);

            slot.querySelectorAll('.tv-bp-paper-edit').forEach((btn) => { btn.onclick = () => window.PaperAccountsUI?.openAccountModal?.(targetPaperId); });

            const modeToastLabels = { mt5: 'MT5 Hedging (Tickets)', fyers: 'FYERS Netting (Merged 0→0)', hybrid: 'Hybrid 1-Way Hedging (Same-Dir · Mergeable TP/SL)' };
            const cycleExecMode = (m) => m === 'mt5' ? 'fyers' : (m === 'fyers' ? 'hybrid' : 'mt5');

            slot.querySelectorAll('.tv-bp-broker-execpill').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const bKey = btn.getAttribute('data-broker') || brokerKey;
                    const nextM = btn.getAttribute('data-mode');
                    if (!nextM || !window.TradingEngine || typeof window.TradingEngine.setBrokerExecutionMode !== 'function') return;
                    if (window.TradingEngine.getBrokerExecutionMode(bKey) === nextM) return;
                    const res = await window.TradingEngine.setBrokerExecutionMode(nextM, bKey);
                    if (res && res.success === false) {
                        if (res.code === 'NETTING_DYN_SL_CONFLICT' && window.TVDraftOrderModes?.openDynSlSwitchConflictPrompt) {
                            window.TVDraftOrderModes.openDynSlSwitchConflictPrompt(res, async (dynConflictAction) => {
                                const r2 = await window.TradingEngine.setBrokerExecutionMode(nextM, bKey, null, { dynConflictAction });
                                if (r2 && r2.success !== false) {
                                    window.FyersAPI?.showToast?.(`${bKey.toUpperCase()} Execution Mode: ${modeToastLabels[nextM] || nextM}`, 'info');
                                } else {
                                    window.FyersAPI?.showToast?.(r2?.error || 'Mode switch blocked.', 'warning');
                                }
                                this.renderOrPatch(bKey, true);
                                this.syncBadgesToDock();
                            });
                            return;
                        }
                        window.FyersAPI?.showToast?.(res.error || 'Mode switch blocked.', 'warning');
                        this.renderOrPatch(bKey, true);
                        return;
                    }
                    window.FyersAPI?.showToast?.(`${bKey.toUpperCase()} Execution Mode: ${modeToastLabels[nextM] || nextM}`, 'info');
                    this.renderOrPatch(bKey, true);
                    this.syncBadgesToDock();
                };
            });

            slot.querySelectorAll('.tv-bp-paper-execpill').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const nextM = btn.getAttribute('data-mode');
                    if (!nextM || !window.PaperTrading || typeof window.PaperTrading.setExecutionMode !== 'function') return;
                    if (window.PaperTrading.getExecutionMode(targetPaperId) === nextM) return;
                    const res = await window.PaperTrading.setExecutionMode(nextM, targetPaperId);
                    if (res && res.success === false) {
                        if (res.code === 'NETTING_DYN_SL_CONFLICT' && window.TVDraftOrderModes?.openDynSlSwitchConflictPrompt) {
                            window.TVDraftOrderModes.openDynSlSwitchConflictPrompt(res, async (dynConflictAction) => {
                                const r2 = await window.PaperTrading.setExecutionMode(nextM, targetPaperId, { dynConflictAction });
                                if (r2 && r2.success !== false) {
                                    window.FyersAPI?.showToast?.(`Paper Accounting Mode: ${modeToastLabels[nextM] || nextM}`, 'info');
                                } else {
                                    window.FyersAPI?.showToast?.(r2?.error || 'Mode switch blocked.', 'warning');
                                }
                                this.renderOrPatch('paper', true);
                                this.syncBadgesToDock();
                            });
                            return;
                        }
                        window.FyersAPI?.showToast?.(res.error || 'Mode switch blocked.', 'warning');
                        this.renderOrPatch('paper', true);
                        return;
                    }
                    window.FyersAPI?.showToast?.(`Paper Accounting Mode: ${modeToastLabels[nextM] || nextM}`, 'info');
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            });

            slot.querySelectorAll('.tv-bp-paper-acc-mode').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const aid = btn.getAttribute('data-account');
                    if (!aid || !window.PaperTrading || typeof window.PaperTrading.setExecutionMode !== 'function') return;
                    const curM = window.PaperTrading.getExecutionMode(aid);
                    const nextM = cycleExecMode(curM);
                    const res = await window.PaperTrading.setExecutionMode(nextM, aid);
                    if (res && res.success === false) {
                        if (res.code === 'NETTING_DYN_SL_CONFLICT' && window.TVDraftOrderModes?.openDynSlSwitchConflictPrompt) {
                            window.TVDraftOrderModes.openDynSlSwitchConflictPrompt(res, async (dynConflictAction) => {
                                await window.PaperTrading.setExecutionMode(nextM, aid, { dynConflictAction });
                                this.renderOrPatch('paper', true);
                                this.syncBadgesToDock();
                            });
                            return;
                        }
                        window.FyersAPI?.showToast?.(res.error || 'Mode switch blocked — clean up conflicting positions/orders first.', 'warning');
                    }
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            });
            slot.querySelectorAll('.tv-bp-paper-inspect-acc').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const aid = btn.getAttribute('data-account');
                    if (!aid) return;
                    const sc = btn.getAttribute('data-scope');
                    const sub = btn.getAttribute('data-subtab');
                    this.inspectedPaperAccountId = aid;
                    if (sc === 'main' || sc === 'replay' || sc === 'backtest') {
                        this.inspectedPaperScope = sc;
                        window.TVPaperModeScopes?.setScopeOverride?.(aid, sc);
                    } else {
                        this.inspectedPaperScope = null;
                    }
                    this.subTabs.paper = (sub === 'orders' || sub === 'positions') ? sub : 'positions';
                    this.paperHistoryPage = 0;
                    this.paperLedgerPage = 0;
                    this.paperPagedHistory = null;
                    this.paperPagedLedger = null;
                    window.PaperTrading?.hydrateScope?.(aid, this.inspectedPaperScope || null);
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            });
            slot.querySelectorAll('.tv-bp-paper-other-active, .tv-bp-paper-goto-all').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    this.subTabs.paper = 'all_accounts';
                    this.renderOrPatch('paper', true);
                };
            });
            slot.querySelectorAll('.tv-bp-paper-activate-acc').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const aid = btn.getAttribute('data-account');
                    if (!aid || !window.PaperTrading) return;
                    const elig = (typeof window.PaperTrading.isAccountEligibleForChart === 'function')
                        ? window.PaperTrading.isAccountEligibleForChart(aid)
                        : { ok: true };
                    if (!elig.ok) {
                        window.FyersAPI?.showToast?.(elig.reason || 'Account is restricted for this chart / server / mode', 'warning');
                        return;
                    }
                    if (window.TradingEngine && typeof window.TradingEngine.setBrokerMode === 'function') {
                        window.TradingEngine.setBrokerMode('paper', aid);
                    } else if (typeof window.PaperTrading.selectTabAccount === 'function') {
                        window.PaperTrading.selectTabAccount(aid, true);
                    }
                    this.inspectedPaperAccountId = null;
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            });
            slot.querySelectorAll('.tv-bp-paper-edit-acc').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const aid = btn.getAttribute('data-account');
                    if (aid) window.PaperAccountsUI?.openAccountModal?.(aid);
                };
            });
            if (brokerKey === 'paper' && this.subTabs.paper === 'all_accounts') window.TVBrokerAccountMenu?.enhancePaperBulkDelete?.(this, slot, snap);

            const depBtn = slot.querySelector('.tv-bp-paper-dep');
            if (depBtn && window.PaperTrading) {
                depBtn.onclick = () => {
                    const amt = getPaperAmt();
                    if (!(amt > 0)) return;
                    if (typeof window.PaperTrading.adjustBalance === 'function') {
                        window.PaperTrading.adjustBalance(amt, targetPaperId, targetPaperScope, 'Dock Deposit');
                    } else {
                        window.PaperTrading.setBalance((window.PaperTrading.state.balance || 100000) + amt);
                    }
                    if (ui) ui.logActivity('Paper Deposit', `+${snap.currencySym}${amt.toFixed(2)}`);
                    this.paperPagedLedger = null;
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            }

            const wdrBtn = slot.querySelector('.tv-bp-paper-wdr');
            if (wdrBtn && window.PaperTrading) {
                wdrBtn.onclick = () => {
                    const amt = getPaperAmt();
                    if (!(amt > 0)) return;
                    if (typeof window.PaperTrading.adjustBalance === 'function') {
                        window.PaperTrading.adjustBalance(-amt, targetPaperId, targetPaperScope, 'Dock Withdrawal');
                    } else {
                        window.PaperTrading.setBalance(Math.max(0, (window.PaperTrading.state.balance || 0) - amt));
                    }
                    if (ui) ui.logActivity('Paper Withdraw', `−${snap.currencySym}${amt.toFixed(2)}`);
                    this.paperPagedLedger = null;
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            }

            const resetBtn = slot.querySelector('.tv-bp-paper-reset');
            if (resetBtn && window.PaperTrading) {
                resetBtn.onclick = () => {
                    window.PaperTrading.resetAccount(null, targetPaperId, targetPaperScope);
                    this.paperPagedLedger = null;
                    this.renderOrPatch('paper', true);
                    this.syncBadgesToDock();
                };
            }

            const wipeBtn = slot.querySelector('.tv-bp-paper-wipe');
            if (wipeBtn && window.PaperTrading) {
                wipeBtn.onclick = (ev) => {
                    ev.stopPropagation();
                    const ex = document.getElementById('tv-paper-clean-modal');
                    if (ex) { ex.remove(); return; }
                    const curSymRaw = (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || window.TVBarReplay?.symbol || '';
                    const curSymClean = String(curSymRaw || '').split(':').pop().toUpperCase().trim();
                    const other = typeof window.PaperTrading.getOtherTickersStateStats === 'function'
                        ? window.PaperTrading.getOtherTickersStateStats(curSymRaw, targetPaperId, targetPaperScope)
                        : { openCount: 0, pendingCount: 0, historyCount: 0, activeSymbols: [] };
                    const hasOtherActive = (other.openCount + other.pendingCount) > 0;
                    const otherSymsTxt = (other.activeSymbols && other.activeSymbols.length)
                        ? other.activeSymbols.slice(0, 3).join(', ') + (other.activeSymbols.length > 3 ? '…' : '')
                        : 'other tickers';

                    const thm = this.getTheme();
                    const popBg = thm.isDark ? '#1e222d' : '#ffffff';
                    const popBorder = thm.isDark ? '#2a2e39' : '#e0e3eb';
                    const hoverBg = thm.isDark ? '#2a2e39' : '#f0f3fa';
                    const fgCol = thm.isDark ? '#d1d4dc' : '#131722';
                    const r = wipeBtn.getBoundingClientRect();
                    const winW = window.innerWidth || 1200;
                    const winH = window.innerHeight || 800;
                    const estW = Math.min(316, Math.max(240, winW - 16));
                    const leftPx = Math.max(8, Math.min(winW - estW - 8, Math.round(r.right - estW)));
                    const showAbove = r.top > 190;
                    const posStyle = showAbove
                        ? `bottom:${Math.max(8, Math.round(winH - r.top + 6))}px;`
                        : `top:${Math.min(winH - 180, Math.round(r.bottom + 6))}px;`;

                    const ov = document.createElement('div');
                    ov.id = 'tv-paper-clean-modal';
                    ov.setAttribute('role', 'dialog');
                    ov.style.cssText = `
                        position:fixed;left:${leftPx}px;${posStyle}z-index:100110;
                        width:${estW}px;max-width:calc(100vw - 16px);
                        background:${popBg};color:${fgCol};border:1px solid ${popBorder};border-radius:8px;
                        padding:6px;box-shadow:0 8px 28px rgba(0,0,0,0.22);
                        font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:13px;
                        pointer-events:auto;box-sizing:border-box;
                    `;
                    ov.innerHTML = `
                        <style>
                            #tv-paper-clean-modal .tv-pc-row {
                                all:unset;box-sizing:border-box;width:100%;display:flex;align-items:flex-start;gap:8px;
                                padding:7px 9px;border-radius:6px;cursor:pointer;text-align:left;color:${fgCol};
                                transition:background-color 60ms ease;
                            }
                            #tv-paper-clean-modal .tv-pc-row:hover { background:${hoverBg}; }
                            #tv-paper-clean-modal .tv-pc-x { all:unset;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;cursor:pointer;color:${thm.muted};font-size:12px;flex-shrink:0; }
                            #tv-paper-clean-modal .tv-pc-x:hover { background:${hoverBg};color:${fgCol}; }
                        </style>
                        <div style="padding:3px 6px 5px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
                            <span style="font-size:11px;font-weight:600;letter-spacing:0.4px;color:${thm.muted};text-transform:uppercase;">Clean · ${escHtml(targetPaperScope)}</span>
                            <button type="button" id="tv-pc-cancel" class="tv-pc-x" title="Close">✕</button>
                        </div>
                        <div style="height:1px;background:${popBorder};margin:2px 4px 4px;"></div>
                        ${curSymClean ? `
                        <button type="button" id="tv-pc-sym" class="tv-pc-row">
                            <span style="width:18px;text-align:center;flex-shrink:0;">🗑</span>
                            <span style="flex:1;min-width:0;">
                                <span style="display:block;font-size:12.5px;font-weight:600;">Clean ${escHtml(curSymClean)} Only</span>
                                <span style="display:block;font-size:11px;color:${thm.muted};">Fresh start for this ticker</span>
                            </span>
                        </button>` : ''}
                        <button type="button" id="tv-pc-all" class="tv-pc-row">
                            <span style="width:18px;text-align:center;flex-shrink:0;color:#f23645;">🧹</span>
                            <span style="flex:1;min-width:0;">
                                <span id="tv-pc-all-title" style="display:block;font-size:12.5px;font-weight:600;color:#f23645;">Clean Full Record (All Tickers)</span>
                                <span id="tv-pc-all-sub" style="display:block;font-size:11px;color:${thm.muted};">${hasOtherActive
                                    ? `<span style="color:#f59e0b;font-weight:600;">⚠ Warns: ${other.openCount} open, ${other.pendingCount} pending on ${escHtml(otherSymsTxt)}</span>`
                                    : `Fresh start across all tickers (${escHtml(targetPaperScope)})`}</span>
                            </span>
                        </button>
                    `;
                    document.body.appendChild(ov);

                    const closePop = () => {
                        document.removeEventListener('mousedown', onOut, true);
                        document.removeEventListener('keydown', onKey, true);
                        try { ov.remove(); } catch (_) {}
                    };
                    const onOut = (e) => {
                        if (ov && !ov.contains(e.target) && e.target !== wipeBtn && !wipeBtn.contains(e.target)) closePop();
                    };
                    const onKey = (e) => {
                        if (e.key === 'Escape') closePop();
                    };
                    setTimeout(() => {
                        document.addEventListener('mousedown', onOut, true);
                        document.addEventListener('keydown', onKey, true);
                    }, 0);

                    const finishClean = async () => {
                        this.paperHistoryPage = 0;
                        this.paperLedgerPage = 0;
                        this.paperPagedHistory = null;
                        this.paperPagedLedger = null;
                        this.renderOrPatch('paper', true);
                        this.syncBadgesToDock();
                    };
                    const symBtn = ov.querySelector('#tv-pc-sym');
                    if (symBtn) {
                        symBtn.onclick = async () => {
                            closePop();
                            await window.PaperTrading.cleanWipeSymbol?.(curSymClean, targetPaperId, targetPaperScope);
                            await finishClean();
                        };
                    }
                    let allArmed = false;
                    ov.querySelector('#tv-pc-all').onclick = async (e) => {
                        e.stopPropagation();
                        if (hasOtherActive && !allArmed) {
                            allArmed = true;
                            const tEl = ov.querySelector('#tv-pc-all-title');
                            const sEl = ov.querySelector('#tv-pc-all-sub');
                            if (tEl) tEl.textContent = `⚠ Confirm Wipe All (${other.openCount} open, ${other.pendingCount} pending)?`;
                            if (sEl) sEl.innerHTML = `<span style="color:#f23645;font-weight:600;">Click again to wipe ${escHtml(otherSymsTxt)} too</span>`;
                            return;
                        }
                        closePop();
                        if (typeof window.PaperTrading.cleanWipeAccount === 'function') {
                            await window.PaperTrading.cleanWipeAccount(targetPaperId, targetPaperScope);
                        } else {
                            window.PaperTrading.resetAccount();
                        }
                        await finishClean();
                    };
                    ov.querySelector('#tv-pc-cancel').onclick = closePop;
                };
            }

            const ttTag = slot.querySelector('.tv-bp-paper-tt-tag');
            if (ttTag) {
                ttTag.onclick = (e) => {
                    e.stopPropagation();
                    if (this.subTabs.paper !== 'orders') {
                        this.subTabs.paper = 'orders';
                        this.renderOrPatch('paper', true);
                    } else {
                        window.TVBarReplay?.openTimeTravelPopover?.();
                    }
                };
            }
            slot.querySelectorAll('.tv-bp-tt-ff, .tv-bp-tt-ff-next').forEach((b) => {
                b.onclick = async (e) => {
                    e.stopPropagation();
                    const actId = b.getAttribute('data-tt-id') || null;
                    const actSym = b.getAttribute('data-tt-sym') || null;
                    await window.TVBarReplay?.fastForwardToQueuedOrder?.(actId, actSym);
                };
            });
            slot.querySelectorAll('.tv-bp-tt-skip').forEach((b) => {
                b.onclick = (e) => {
                    e.stopPropagation();
                    const actId = b.getAttribute('data-tt-id');
                    const actSym = b.getAttribute('data-tt-sym') || '';
                    window.PaperTrading?.removeQueuedFutureOrder?.(actId, actSym || null, targetPaperId);
                };
            });
            const ttClearBtn = slot.querySelector('.tv-bp-tt-clear');
            if (ttClearBtn) {
                ttClearBtn.onclick = (e) => {
                    e.stopPropagation();
                    const curSymRaw = (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || '';
                    const fltSym = this.selectedSymbols && this.selectedSymbols.size === 1 ? Array.from(this.selectedSymbols)[0] : '';
                    window.PaperTrading?.clearQueuedFutureOrders?.(fltSym || (this.symbolFilter.trim() ? curSymRaw : null), targetPaperId);
                };
            }

            slot.querySelectorAll('.tv-bp-paper-page').forEach((pBtn) => {
                pBtn.onclick = () => {
                    const dir = Number(pBtn.getAttribute('data-dir') || 0);
                    const kind = pBtn.getAttribute('data-kind') || 'history';
                    if (kind === 'ledger') {
                        this.paperLedgerPage = Math.max(0, (this.paperLedgerPage || 0) + dir);
                        this.paperPagedLedger = null;
                    } else {
                        this.paperHistoryPage = Math.max(0, (this.paperHistoryPage || 0) + dir);
                        this.paperPagedHistory = null;
                    }
                    this.renderOrPatch('paper', true);
                };
            });

            slot.querySelectorAll('.tv-bp-pos-row, .tv-bp-ord-row').forEach((row) => {
                const tAttr = row.getAttribute('data-ticket');
                const rowKeyAttr = row.getAttribute('data-row-key');
                const symAttr = row.getAttribute('data-symbol') || '';
                row.addEventListener('touchstart', () => {
                    if (ui) ui._lastTouchInteractAt = Date.now();
                }, { passive: true });
                row.onmouseenter = () => {
                    if (ui && (Date.now() - (ui._lastTouchInteractAt || 0)) < 750) return;
                    this.setChartHoverTicket(tAttr, symAttr, snap.isInspectingOther);
                };
                row.onmouseleave = () => {
                    if (ui && (ui._touchHoverPinned || (Date.now() - (ui._lastTouchInteractAt || 0)) < 750)) return;
                    this.setChartHoverTicket(null);
                };
                row.onclick = (e) => {
                    if (e.target && e.target.closest('button, input, a, select, label')) return;
                    const isMobTap = (window.innerWidth || 1200) <= 720 || (ui && (Date.now() - (ui._lastTouchInteractAt || 0)) < 1500);
                    if (rowKeyAttr && isMobTap) {
                        if (this.expandedMobileRows.has(rowKeyAttr)) {
                            this.expandedMobileRows.delete(rowKeyAttr);
                            row.classList.remove('tv-bp-mob-row-open');
                        } else {
                            this.expandedMobileRows.add(rowKeyAttr);
                            row.classList.add('tv-bp-mob-row-open');
                        }
                    }
                    const selTxt = (typeof window !== 'undefined' && window.getSelection) ? String(window.getSelection() || '').trim() : '';
                    const isBusyRow = Boolean(row.classList.contains('tv-bp-inline-edit-row') || (rowKeyAttr && ((this.inlineDraft && this.inlineDraft.key === rowKeyAttr) || (this.reverseDockDraft && this.reverseDockDraft.key === `rev:${rowKeyAttr}`) || this.confirmActionKey === rowKeyAttr)));
                    if (!isMobTap && !isBusyRow && !selTxt && !(e.target && e.target.closest('.tv-bp-dbl-edit')) && window.TVFyersHistoryReconcile?.navigateRowChart) {
                        window.TVFyersHistoryReconcile.navigateRowChart(row, { panel: this, brokerKey, snap });
                        return;
                    }
                    if (tAttr && ui && !snap.isInspectingOther) {
                        const num = Number(tAttr);
                        const parsed = Number.isFinite(num) && String(num) === tAttr ? num : tAttr;
                        if (typeof ui.setFocusedOrderTicket === 'function') {
                            ui.setFocusedOrderTicket(parsed);
                        }
                        if ((Date.now() - (ui._lastTouchInteractAt || 0)) < 1500) {
                            ui._touchHoverPinned = true;
                            this.setChartHoverTicket(tAttr, symAttr, false);
                        }
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-pos-edit').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const accId = btn.getAttribute('data-account') || null;
                    const key = `pos:${ticket}`;
                    if (this.inlineDraft && this.inlineDraft.key === key) {
                        this.onChartPendingEditDismissed(ticket);
                        if (ui && ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(ticket)) {
                            ui._dismissTargetConfirmBar({ revert: true, skipNotifyPanel: true });
                        }
                        return;
                    }
                    const pos = snap.positions.find((p) => Number(p.ticket) === ticket);
                    if (pos) this.openInlineEditor(brokerKey, 'pos', pos, accId);
                };
            });

            slot.querySelectorAll('.tv-bp-pos-rev').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const accId = btn.getAttribute('data-account') || null;
                    const pos = snap.positions.find((p) => Number(p.ticket) === ticket);
                    if (pos) this.openReverseDockDraft(brokerKey, 'pos', pos, accId);
                };
            });

            slot.querySelectorAll('.tv-bp-pos-close-last').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const accId = btn.getAttribute('data-account') || null;
                    const pos = snap.positions.find((p) => Number(p.ticket) === ticket);
                    this.confirmActionKey = null;
                    btn.disabled = true;
                    try {
                        if (ui && pos && typeof ui._executeClosePositionAtLastClose === 'function') {
                            const d = ui.nativeLines ? ui.nativeLines.get(ticket) : null;
                            await ui._executeClosePositionAtLastClose({ actionType: 'close_position', ticket, data: d, fallbackPos: { ...pos, account_id: accId || pos.account_id }, decimals: ui._getSymbolDecimals(pos.symbol) });
                        }
                    } finally {
                        this.scheduleRefresh(brokerKey);
                        this.syncBadgesToDock();
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-pos-close-confirm').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    if (window.TVMt5BulkClose?.handleRowCloseConfirm) {
                        return window.TVMt5BulkClose.handleRowCloseConfirm(this, ui, brokerKey, btn);
                    }
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const lots = Number(btn.getAttribute('data-lots')) || null;
                    const accountId = btn.getAttribute('data-account') || null;
                    this.confirmActionKey = null;
                    btn.disabled = true;
                    const done = () => { this.scheduleRefresh(brokerKey); this.syncBadgesToDock(); };
                    if (brokerKey === 'paper' && window.PaperTrading) { window.PaperTrading.closePosition(ticket, lots); done(); }
                    else if (window.TradingEngine) window.TradingEngine.closePosition({ ticket, lots, accountId, optimistic: !lots }).finally(done);
                };
            });

            slot.querySelectorAll('.tv-bp-ord-edit').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const accId = btn.getAttribute('data-account') || null;
                    const key = `order:${ticket}`;
                    if (this.inlineDraft && this.inlineDraft.key === key) {
                        this.onChartPendingEditDismissed(ticket);
                        if (ui && ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(ticket)) {
                            ui._dismissTargetConfirmBar({ revert: true, skipNotifyPanel: true });
                        }
                        return;
                    }
                    const ord = snap.orders.find((o) => Number(o.ticket || o.id) === ticket);
                    if (ord) this.openInlineEditor(brokerKey, 'order', ord, accId);
                };
            });

            slot.querySelectorAll('.tv-bp-ord-rev').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const accId = btn.getAttribute('data-account') || null;
                    const ord = snap.orders.find((o) => Number(o.ticket || o.id) === ticket);
                    if (ord) this.openReverseDockDraft(brokerKey, 'order', ord, accId);
                };
            });

            slot.querySelectorAll('.tv-bp-rev-pick').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    if (!this.reverseDockDraft) return;
                    this.reverseDockDraft.revMode = btn.getAttribute('data-mode') === 'exact' ? 'exact' : 'market';
                    this.reverseDockDraft.step = 'confirm';
                    this.reverseDockDraft.err = '';
                    this.renderOrPatch(brokerKey, true);
                };
            });

            slot.querySelectorAll('.tv-bp-rev-back').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    if (!this.reverseDockDraft) return;
                    this.reverseDockDraft.step = 'choose';
                    this.reverseDockDraft.err = '';
                    this.renderOrPatch(brokerKey, true);
                };
            });

            slot.querySelectorAll('.tv-bp-rev-cancel').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    this.reverseDockDraft = null;
                    this.renderOrPatch(brokerKey, true);
                };
            });

            slot.querySelectorAll('.tv-bp-rev-go').forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    this.executeDockReverse(brokerKey);
                };
            });

            slot.querySelectorAll('.tv-bp-ord-cancel-confirm').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const ticket = Number(btn.getAttribute('data-ticket'));
                    const accountId = btn.getAttribute('data-account') || null;
                    this.confirmActionKey = null;
                    btn.disabled = true;
                    try {
                        if (brokerKey === 'mt5' && window.MT5API) {
                            await window.MT5API.cancelPendingOrder({ ticket, accountId });
                            if (typeof window.MT5API.fetchFleetMirrorSnapshot === 'function') {
                                setTimeout(() => window.MT5API.fetchFleetMirrorSnapshot().catch(() => {}), 250);
                            }
                        } else if (brokerKey === 'paper' && window.PaperTrading) {
                            window.PaperTrading.cancelOrder(ticket);
                        } else if (window.TradingEngine) {
                            await window.TradingEngine.cancelOrder({ ticket, accountId });
                        }
                        if (ui) {
                            ui.logActivity('Order Cancelled', `Order #${ticket} cancelled`);
                            ui.syncNativeChartLines();
                        }
                    } finally {
                        this.scheduleRefresh(brokerKey);
                        this.syncBadgesToDock();
                    }
                };
            });

            // Double-click any value cell -> open same-line editor focused & selected on that exact field
            slot.querySelectorAll('.tv-bp-dbl-edit').forEach((cell) => {
                cell.ondblclick = (e) => {
                    e.stopPropagation();
                    const kind = cell.getAttribute('data-edit-kind') || 'pos';
                    const ticket = Number(cell.getAttribute('data-ticket'));
                    const accId = cell.getAttribute('data-account') || null;
                    const field = cell.getAttribute('data-edit-field') || null;
                    const item = kind === 'order'
                        ? snap.orders.find((o) => Number(o.ticket || o.id) === ticket)
                        : snap.positions.find((p) => Number(p.ticket) === ticket);
                    if (item) this.openInlineEditor(brokerKey, kind, item, accId, field);
                };
            });

            // Inline editor bidirectional listeners (right inside the row)
            const edRow = slot.querySelector('.tv-bp-inline-edit-row');
            if (edRow && this.inlineDraft) {
                const syncToChart = () => {
                    this.syncPanelEditToChart(this.inlineDraft);
                };
                edRow.onkeydown = (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        ev.stopPropagation();
                        this.commitInlineEditor();
                    } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        ev.stopPropagation();
                        this.discardInlineEditor(brokerKey);
                    }
                };
                const bindInp = (sel, field) => {
                    const el = edRow.querySelector(sel);
                    if (!el) return;
                    el.oninput = () => {
                        this.inlineDraft[field] = el.value;
                        syncToChart();
                    };
                };
                bindInp('.tv-bp-ed-tp', 'tp');
                bindInp('.tv-bp-ed-sl', 'sl');
                bindInp('.tv-bp-ed-price', 'price');
                bindInp('.tv-bp-ed-lots', 'lots');
                bindInp('.tv-bp-ed-dyntrig', 'dynTrigger');
                bindInp('.tv-bp-ed-dynexitpx', 'dynExitPrice');
                const hardSlEl = edRow.querySelector('.tv-bp-ed-dynhardsl');
                if (hardSlEl) {
                    hardSlEl.oninput = () => {
                        this.inlineDraft.dynHardSl = hardSlEl.value;
                        this.inlineDraft.dynHardSlUserEdited = true;
                        syncToChart();
                    };
                }

                const bindSeed = (sel, field) => {
                    const b = edRow.querySelector(sel);
                    if (!b) return;
                    b.onclick = () => {
                        this.seedPanelTargetPrice(this.inlineDraft, field);
                        this.inlineDraft._pendingFocusField = field === 'dyn_sl' ? 'dynTrigger' : field;
                        this.renderOrPatch(brokerKey, true);
                    };
                };
                bindSeed('.tv-bp-ed-seedtp', 'tp');
                bindSeed('.tv-bp-ed-seedsl', 'sl');
                bindSeed('.tv-bp-ed-seeddyn', 'dyn_sl');

                const hTpBtn = edRow.querySelector('.tv-bp-ed-hidetp');
                if (hTpBtn) hTpBtn.onclick = () => {
                    this.inlineDraft.hideTp = !this.inlineDraft.hideTp;
                    syncToChart();
                    this.renderOrPatch(brokerKey, true);
                };
                const hSlBtn = edRow.querySelector('.tv-bp-ed-hidesl');
                if (hSlBtn) hSlBtn.onclick = () => {
                    this.inlineDraft.hideSl = !this.inlineDraft.hideSl;
                    syncToChart();
                    this.renderOrPatch(brokerKey, true);
                };
                const roBtn = edRow.querySelector('.tv-bp-ed-ro');
                if (roBtn) roBtn.onclick = () => { this.inlineDraft.reduceOnly = !this.inlineDraft.reduceOnly; this.renderOrPatch(brokerKey, true); };
                const dynStealthBtn = edRow.querySelector('.tv-bp-ed-dynstealth');
                if (dynStealthBtn) dynStealthBtn.onclick = () => {
                    this.inlineDraft.dynStealth = !this.inlineDraft.dynStealth;
                    syncToChart();
                    this.renderOrPatch(brokerKey, true);
                };
                const dynOnCb = edRow.querySelector('.tv-bp-ed-dynon');
                if (dynOnCb) dynOnCb.onchange = () => {
                    this.inlineDraft.dynEnabled = dynOnCb.checked;
                    if (this.inlineDraft.dynEnabled) {
                        if (!this.inlineDraft.dynTrigger && this.inlineDraft.sl && Number(this.inlineDraft.sl) > 0) {
                            this.inlineDraft.dynTrigger = this.inlineDraft.sl;
                        }
                        if ((!this.inlineDraft.dynTrigger || !(Number(this.inlineDraft.dynTrigger) > 0))) {
                            this.seedPanelTargetPrice(this.inlineDraft, 'dyn_sl');
                        } else if (!this.inlineDraft.dynHardSl && ui && typeof ui._resolveSafetyHardSlForDyn === 'function') {
                            const hs = ui._resolveSafetyHardSlForDyn(this.inlineDraft.item, Number(this.inlineDraft.dynTrigger || 0), {});
                            if (hs > 0) this.inlineDraft.dynHardSl = hs.toFixed(this.inlineDraft.decimals);
                        }
                        this.inlineDraft._pendingFocusField = 'dynTrigger';
                    } else {
                        this.inlineDraft._pendingFocusField = 'sl';
                    }
                    syncToChart();
                    this.renderOrPatch(brokerKey, true);
                };
                const dynTfSel = edRow.querySelector('.tv-bp-ed-dyntf');
                if (dynTfSel) dynTfSel.onchange = () => {
                    this.inlineDraft.dynTf = dynTfSel.value;
                    syncToChart();
                };
                const dynModeSel = edRow.querySelector('.tv-bp-ed-dynmode');
                if (dynModeSel) dynModeSel.onchange = () => {
                    const val = dynModeSel.value;
                    if (val === 'market') {
                        this.inlineDraft.dynExitMode = 'market';
                        this.inlineDraft.dynExitPreset = 'market';
                    } else {
                        const [, preset] = val.split(':');
                        this.inlineDraft.dynExitMode = 'specific_price';
                        this.inlineDraft.dynExitPreset = preset || 'last_candle_close';
                    }
                    if (!this.inlineDraft.dynHardSlUserEdited && ui && typeof ui._resolveSafetyHardSlForDyn === 'function') {
                        const hs = ui._resolveSafetyHardSlForDyn(this.inlineDraft.item, Number(this.inlineDraft.dynTrigger || 0), {
                            dynExitMode: this.inlineDraft.dynExitMode,
                            dynExitPreset: this.inlineDraft.dynExitPreset,
                            dynExitPrice: Number(this.inlineDraft.dynExitPrice || 0)
                        });
                        if (hs > 0) this.inlineDraft.dynHardSl = hs.toFixed(this.inlineDraft.decimals);
                    }
                    syncToChart();
                    this.renderOrPatch(brokerKey, true);
                };
                const dynWickCb = edRow.querySelector('.tv-bp-ed-dynwick');
                if (dynWickCb) dynWickCb.onchange = () => {
                    this.inlineDraft.dynWickTrail = dynWickCb.checked;
                    if (!this.inlineDraft.dynWickTrail && this.inlineDraft.dynExitPreset === 'final_trigger') {
                        this.inlineDraft.dynExitPreset = 'initial_trigger';
                    }
                    syncToChart();
                    this.renderOrPatch(brokerKey, true);
                };

                const saveHiddenBtn = edRow.querySelector('.tv-bp-ed-save-hidden');
                if (saveHiddenBtn) {
                    saveHiddenBtn.onclick = (e) => {
                        e.stopPropagation();
                        if (this.inlineDraft) {
                            if (Number(this.inlineDraft.tp) > 0) this.inlineDraft.hideTp = true;
                            if (Number(this.inlineDraft.sl) > 0) this.inlineDraft.hideSl = true;
                            this.inlineDraft.err = null;
                        }
                        this.commitInlineEditor();
                    };
                }
                const saveBtn = edRow.querySelector('.tv-bp-ed-save');
                if (saveBtn) saveBtn.onclick = (e) => { e.stopPropagation(); this.commitInlineEditor(); };
                const discBtn = edRow.querySelector('.tv-bp-ed-discard');
                if (discBtn) discBtn.onclick = (e) => { e.stopPropagation(); this.discardInlineEditor(brokerKey); };

                if (this.inlineDraft._pendingFocusField) {
                    const focusMap = {
                        tp: '.tv-bp-ed-tp',
                        sl: '.tv-bp-ed-sl',
                        dynTrigger: '.tv-bp-ed-dyntrig',
                        dynHardSl: '.tv-bp-ed-dynhardsl',
                        lots: '.tv-bp-ed-lots',
                        price: '.tv-bp-ed-price'
                    };
                    const targetSel = focusMap[this.inlineDraft._pendingFocusField] || '.tv-bp-ed-tp';
                    delete this.inlineDraft._pendingFocusField;
                    const focusEl = edRow.querySelector(targetSel);
                    if (focusEl) {
                        try {
                            focusEl.focus();
                            if (typeof focusEl.select === 'function') focusEl.select();
                        } catch (_) {}
                    }
                }
            }

            slot.querySelectorAll('.tv-bp-inspect-acc').forEach((btn) => {
                btn.onclick = () => {
                    const id = btn.getAttribute('data-account');
                    this.inspectedMt5AccountId = id;
                    this.subTabs.mt5 = 'positions';
                    this.confirmActionKey = null;
                    this.renderOrPatch('mt5', true);
                    this.syncBadgesToDock();
                    this._syncInspectQuoteLoop();
                    this._pollInspectQuotesOnce();
                    if (id && window.MT5API) {
                        Promise.allSettled([
                            window.MT5API.fetchPositions(id),
                            window.MT5API.fetchOrders(id)
                        ]).then(() => this.scheduleRefresh('mt5'));
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-activate-acc').forEach((btn) => {
                btn.onclick = async () => {
                    const id = btn.getAttribute('data-account');
                    if (window.MT5API && id) {
                        await window.MT5API.setActiveAccount(id, null, false);
                        this.inspectedMt5AccountId = null;
                        this.renderOrPatch('mt5', true);
                        this.syncBadgesToDock();
                        this._syncInspectQuoteLoop();
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-load-history').forEach((btn) => {
                if (snap.targetAccount) {
                    btn.onclick = () => this.loadMt5History(String(snap.targetAccount.id));
                }
            });

            slot.querySelectorAll('.tv-bp-hist-mode').forEach((btn) => {
                btn.onclick = () => {
                    this.historyViewMode = btn.getAttribute('data-mode') || 'paired';
                    this.renderOrPatch(brokerKey, true);
                };
            });

            slot.querySelectorAll('.tv-bp-hist-tz').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) { e.stopPropagation(); }
                    this.cycleHistoryTzMode(brokerKey);
                };
            });

            const clrHlBtn = slot.querySelector('.tv-bp-hist-clear-hl');
            if (clrHlBtn) {
                clrHlBtn.onclick = () => {
                    this.clearHistoryChartHighlight();
                    this.renderOrPatch(brokerKey, true);
                };
            }

            const mobKpiBtn = slot.querySelector('.tv-bp-mob-kpis-btn');
            if (mobKpiBtn) {
                mobKpiBtn.onclick = () => {
                    this.mobileDetailsOpen = !this.mobileDetailsOpen;
                    this.renderOrPatch(brokerKey, true);
                };
            }

            slot.querySelectorAll('.tv-bp-algo-toggle').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const accId = btn.getAttribute('data-account');
                    const curOn = btn.getAttribute('data-enabled') === '1';
                    if (!window.MT5API || !accId) return;
                    btn.disabled = true;
                    btn.textContent = curOn ? 'Disabling…' : 'Enabling…';
                    try {
                        const res = await window.MT5API.setAutoTrading(accId, !curOn);
                        if (ui && typeof ui.logActivity === 'function') {
                            ui.logActivity('MT5 Algo Trading', `${res && res.trade_allowed ? 'Enabled' : 'Disabled'} on account ${accId}`);
                        }
                    } finally {
                        btn.disabled = false;
                        this.renderOrPatch('mt5', true);
                        this.syncBadgesToDock();
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-hist-expand').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const cKey = btn.getAttribute('data-camp-key');
                    if (!cKey) return;
                    if (!this.expandedCampaignKeys) this.expandedCampaignKeys = new Set();
                    if (this.expandedCampaignKeys.has(cKey)) this.expandedCampaignKeys.delete(cKey);
                    else this.expandedCampaignKeys.add(cKey);
                    this.renderOrPatch(brokerKey, true);
                };
            });

            slot.querySelectorAll('.tv-bp-hist-chart-btn').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-hist-idx'));
                    const item = Number.isInteger(idx) ? this._renderedHistoryRows[idx] : null;
                    if (item) this.jumpChartToTrade(item, this._renderedHistoryIsPaired, snap, null);
                };
            });

            slot.querySelectorAll('.tv-bp-hist-replay-btn').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-hist-idx'));
                    const item = Number.isInteger(idx) ? this._renderedHistoryRows[idx] : null;
                    if (item) this.replayHistoricalTrade(item, snap, null);
                };
            });

            slot.querySelectorAll('.tv-bp-hist-inspect-btn').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-hist-idx'));
                    const item = Number.isInteger(idx) ? this._renderedHistoryRows[idx] : null;
                    if (item) {
                        const curBodyEl = slot.querySelector('.tv-bp-body');
                        const rowEl = btn.closest('tr');
                        const rKey = rowEl ? (rowEl.getAttribute('data-row-key') || rowEl.getAttribute('data-camp-key') || '') : String(item.campaignId || '');
                        this._pnlInspectReturn = {
                            brokerKey,
                            subTab: this.subTabs[brokerKey] || 'history',
                            scrollTop: curBodyEl ? Number(curBodyEl.scrollTop || 0) : 0,
                            rowKey: rKey,
                            symbol: item.symbol || ''
                        };
                        this._flashHistReturnKey = '';
                        this._pendingScrollToDetail = true;
                        this.pnlSelectedPeriodKey = '';
                        this.pnlInspectedTrade = item;
                        this.subTabs[brokerKey] = 'pnl';
                        this.syncPnlAutoFullscreen(brokerKey, 'pnl');
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-hist-leg-chart').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-hist-idx'));
                    const legIdx = Number(btn.getAttribute('data-leg-idx'));
                    const item = Number.isInteger(idx) ? this._renderedHistoryRows[idx] : null;
                    const specificLeg = (item && Number.isInteger(legIdx)) ? (this.getCampaignOrderLegs(item)[legIdx] || null) : null;
                    if (item) this.jumpChartToTrade(item, this._renderedHistoryIsPaired, snap, specificLeg);
                };
            });

            if (window.TVFyersHistoryReconcile && typeof window.TVFyersHistoryReconcile.bindRowChartNav === 'function') window.TVFyersHistoryReconcile.bindRowChartNav(slot, { panel: this, brokerKey, snap });
            slot.querySelectorAll('.tv-bp-hist-row').forEach((row) => {
                if (row.getAttribute('data-row-kind') === 'trade') return;
                row.onclick = (e) => {
                    if (e && e.target && e.target.closest && e.target.closest('button, input, a')) return;
                    if (row.classList.contains('tv-bp-hist-leg-row')) {
                        const idx = Number(row.getAttribute('data-hist-idx'));
                        const legIdx = Number(row.getAttribute('data-leg-idx'));
                        const item = Number.isInteger(idx) ? this._renderedHistoryRows[idx] : null;
                        const specificLeg = (item && Number.isInteger(legIdx)) ? (this.getCampaignOrderLegs(item)[legIdx] || null) : null;
                        if (item) this.jumpChartToTrade(item, this._renderedHistoryIsPaired, snap, specificLeg);
                        return;
                    }
                    if (row.classList.contains('tv-bp-hist-expandable')) {
                        const cKey = row.getAttribute('data-camp-key');
                        if (!cKey) return;
                        if (!this.expandedCampaignKeys) this.expandedCampaignKeys = new Set();
                        if (this.expandedCampaignKeys.has(cKey)) this.expandedCampaignKeys.delete(cKey);
                        else this.expandedCampaignKeys.add(cKey);
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            });

            if (window.TVEquityCurveInteractive && typeof window.TVEquityCurveInteractive.bind === 'function') {
                window.TVEquityCurveInteractive.bind(slot);
            }
            window.TVBrokerUIKit?.bindPagination?.(slot, (k, p) => { if (!k) return; this.setPg(k, p); this.renderOrPatch(brokerKey, true); });
            window.TVPnlTablesView?.bindPanel?.(slot, this, brokerKey);
            slot.querySelectorAll('.tv-bp-pnl-gran').forEach((btn) => { btn.onclick = () => { this.pnlGranularity = btn.getAttribute('data-gran') || 'month'; this.pnlSelectedPeriodKey = ''; this.pnlInspectedTrade = null; this.setPg('pnl_trades', { page: 1 }); this.renderOrPatch(brokerKey, true); }; });
            slot.querySelectorAll('.tv-bp-pnl-eq-mode').forEach((btn) => { btn.onclick = () => { this.pnlEquityMode = btn.getAttribute('data-eq-mode') === 'time' ? 'time' : 'sequence'; this.renderOrPatch(brokerKey, true); }; });
            slot.querySelectorAll('.tv-pnl-mob-sec-btn').forEach((btn) => { btn.onclick = () => { this.pnlMobSection = btn.getAttribute('data-sec') || 'all'; this.renderOrPatch(brokerKey, true); }; });

            const togglePnlPeriod = (key) => {
                if (!key) return;
                this.pnlSelectedPeriodKey = this.pnlSelectedPeriodKey === key ? '' : key; this.pnlInspectedTrade = null; this.setPg('pnl_trades', { page: 1 }); this.renderOrPatch(brokerKey, true);
            };
            slot.querySelectorAll('.tv-bp-pnl-bar').forEach((el) => {
                el.onclick = () => togglePnlPeriod(el.getAttribute('data-period-key') || '');
            });
            slot.querySelectorAll('.tv-bp-pnl-period-row').forEach((el) => {
                el.onclick = () => togglePnlPeriod(el.getAttribute('data-period-key') || '');
            });
            slot.querySelectorAll('.tv-bp-pnl-clear-period').forEach((btn) => {
                btn.onclick = () => {
                    this.pnlSelectedPeriodKey = '';
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-chart').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-pnl-idx'));
                    const item = Number.isInteger(idx) && Array.isArray(this._pnlShownTrades) ? this._pnlShownTrades[idx] : null;
                    if (item) this.jumpChartToTrade(item, Boolean(this._pnlIsPaired), snap, null);
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-replay').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-pnl-idx'));
                    const item = Number.isInteger(idx) && Array.isArray(this._pnlShownTrades) ? this._pnlShownTrades[idx] : null;
                    if (item) this.replayHistoricalTrade(item, snap, null);
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-inspect').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const idx = Number(btn.getAttribute('data-pnl-idx'));
                    const item = Number.isInteger(idx) && Array.isArray(this._pnlShownTrades) ? this._pnlShownTrades[idx] : null;
                    if (item) {
                        this.pnlInspectedTrade = item;
                        if ((window.innerWidth || 1200) <= 720) this._pendingScrollToDetail = true;
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-trade-row').forEach((row) => {
                row.onclick = (e) => {
                    if (e && e.target && e.target.closest && e.target.closest('button, input, a')) return;
                    const idx = Number(row.getAttribute('data-pnl-idx'));
                    const item = Number.isInteger(idx) && Array.isArray(this._pnlShownTrades) ? this._pnlShownTrades[idx] : null;
                    if (item) {
                        this.pnlInspectedTrade = item;
                        if ((window.innerWidth || 1200) <= 720) this._pendingScrollToDetail = true;
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-detail-back-origin').forEach((btn) => {
                btn.onclick = () => {
                    const ret = this._pnlInspectReturn;
                    this.pnlInspectedTrade = null;
                    this._pendingScrollToDetail = false;
                    if (ret && ret.brokerKey === brokerKey) {
                        this._pnlInspectReturn = null;
                        this.subTabs[brokerKey] = ret.subTab || 'history';
                        this._pendingRestoreScrollTop = Number(ret.scrollTop || 0);
                        this._flashHistReturnKey = ret.rowKey || '';
                        slot._tvHdrCollapsed = false;
                        this.syncPnlAutoFullscreen(brokerKey, this.subTabs[brokerKey]);
                    }
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-detail-close').forEach((btn) => {
                btn.onclick = () => {
                    this.pnlInspectedTrade = null;
                    this._pnlInspectReturn = null;
                    this._pendingScrollToDetail = false;
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-detail-chart').forEach((btn) => {
                btn.onclick = () => {
                    if (this.pnlInspectedTrade) {
                        this.jumpChartToTrade(this.pnlInspectedTrade, Boolean(this._pnlIsPaired), snap, null);
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-detail-replay').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    if (this.pnlInspectedTrade) {
                        this.replayHistoricalTrade(this.pnlInspectedTrade, snap, null);
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-detail-csv').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    if (this.pnlInspectedTrade) this.exportCsv(brokerKey, snap, this.pnlInspectedTrade);
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-export-csv').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    this.exportCsv(brokerKey, snap);
                };
            });
            slot.querySelectorAll('.tv-bp-detail-leg-chart').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const lIdx = Number(btn.getAttribute('data-leg-idx'));
                    const t = this.pnlInspectedTrade;
                    const leg = (t && Array.isArray(t.legs) && Number.isInteger(lIdx)) ? (t.legs[lIdx] || null) : null;
                    if (t) this.jumpChartToTrade(t, Boolean(this._pnlIsPaired), snap, leg);
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-clear-sym').forEach((btn) => {
                btn.onclick = (e) => {
                    if (e) e.stopPropagation();
                    this.symbolFilter = '';
                    if (this.selectedSymbols) this.selectedSymbols.clear();
                    this.pnlSelectedPeriodKey = '';
                    this.pnlInspectedTrade = null;
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-pnl-sym-row').forEach((row) => {
                row.onclick = () => {
                    const sym = row.getAttribute('data-sym') || '';
                    if (!sym) return;
                    if (this.selectedSymbols) this.selectedSymbols.clear();
                    const curC = cleanSymName(this.symbolFilter);
                    const nextC = cleanSymName(sym);
                    this.symbolFilter = (this.symbolFilter === sym || (curC && nextC && curC === nextC)) ? '' : sym; this.pnlSelectedPeriodKey = ''; this.pnlInspectedTrade = null; this.setPg('pnl_trades', { page: 1 }); this.renderOrPatch(brokerKey, true);
                };
            });
            if (window.TVMt5Ledger && typeof window.TVMt5Ledger.bind === 'function') window.TVMt5Ledger.bind(slot, this, brokerKey, snap);
            slot.querySelectorAll('.tv-bp-fyers-ledger-type').forEach((btn) => {
                btn.onclick = () => {
                    this.fyersLedgerTxFilter = btn.getAttribute('data-tx-filter') || 'all';
                    this.setPg('fyers_ledger', { page: 1 });
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-ledger-cat-all').forEach((btn) => {
                btn.onclick = () => {
                    this.fyersLedgerSelectedTypes = null;
                    this.setPg('fyers_ledger', { page: 1 });
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-ledger-cat-none').forEach((btn) => {
                btn.onclick = () => {
                    this.fyersLedgerSelectedTypes = new Set();
                    this.setPg('fyers_ledger', { page: 1 });
                    this.renderOrPatch(brokerKey, true);
                };
            });
            slot.querySelectorAll('.tv-bp-ledger-cat-btn').forEach((btn) => {
                btn.onclick = () => {
                    const cid = btn.getAttribute('data-cat-id');
                    if (!cid) return;
                    const allCats = Array.isArray(this._fyersLedgerLastCategories) ? this._fyersLedgerLastCategories : [];
                    if (!(this.fyersLedgerSelectedTypes instanceof Set)) {
                        const next = new Set(allCats);
                        next.delete(cid);
                        this.fyersLedgerSelectedTypes = next;
                    } else {
                        if (this.fyersLedgerSelectedTypes.has(cid)) this.fyersLedgerSelectedTypes.delete(cid);
                        else this.fyersLedgerSelectedTypes.add(cid);
                        if (allCats.length > 0 && allCats.every((c) => this.fyersLedgerSelectedTypes.has(c))) {
                            this.fyersLedgerSelectedTypes = null;
                        }
                    }
                    this.renderOrPatch(brokerKey, true);
                };
            });
            if (!slot._tvFySyncDelegated) {
                slot._tvFySyncDelegated = true;
                slot.addEventListener('click', (e) => {
                    const pauseBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-sync-pause') : null;
                    if (pauseBtn && window.FyersAPI && typeof window.FyersAPI.pauseHistorySync === 'function') {
                        e.stopPropagation();
                        window.FyersAPI.pauseHistorySync();
                        return;
                    }
                    const resumeBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-sync-resume') : null;
                    if (resumeBtn && window.FyersAPI && typeof window.FyersAPI.resumeHistorySync === 'function') {
                        e.stopPropagation();
                        window.FyersAPI.resumeHistorySync();
                        return;
                    }
                    const retryBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-retry-missing') : null;
                    if (retryBtn && window.FyersAPI && typeof window.FyersAPI.retryMissingSync === 'function') {
                        e.stopPropagation();
                        window.FyersAPI.retryMissingSync().then(() => this.renderOrPatch('fyers', true)).catch(() => {});
                        return;
                    }
                    const verifyBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-force-verify') : null;
                    if (verifyBtn && window.FyersAPI && typeof window.FyersAPI.forceVerifyAllSync === 'function') {
                        e.stopPropagation();
                        window.FyersAPI.forceVerifyAllSync().then(() => this.renderOrPatch('fyers', true)).catch(() => {});
                        return;
                    }
                    const inspectBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-inspect-sync') : null;
                    if (inspectBtn) {
                        e.stopPropagation();
                        this.fyersSyncMatrixOpen = !this.fyersSyncMatrixOpen;
                        this.renderOrPatch('fyers', true);
                        return;
                    }
                    const matFilterBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-matrix-filter') : null;
                    if (matFilterBtn) {
                        e.stopPropagation();
                        this.fyersSyncMatrixOnlyErrors = matFilterBtn.getAttribute('data-fy-filter') === 'errors';
                        this.renderOrPatch('fyers', true);
                        return;
                    }
                    const markAllBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-mark-all-synced') : null;
                    if (markAllBtn && window.FyersAPI && typeof window.FyersAPI.markAllFailedCellsVerified === 'function') {
                        e.stopPropagation();
                        window.FyersAPI.markAllFailedCellsVerified();
                        this.renderOrPatch('fyers', true);
                        return;
                    }
                    const markCellBtn = e.target && e.target.closest ? e.target.closest('.tv-bp-fy-mark-cell-synced') : null;
                    if (markCellBtn && window.FyersAPI && typeof window.FyersAPI.markManifestCellVerified === 'function') {
                        e.stopPropagation();
                        const fk = markCellBtn.getAttribute('data-fy') || '';
                        const ep = markCellBtn.getAttribute('data-ep') || '';
                        if (fk && ep) {
                            window.FyersAPI.markManifestCellVerified(fk, ep, 'Manual');
                            this.renderOrPatch('fyers', true);
                        }
                    }
                });
            }
            slot.querySelectorAll('.tv-bp-fyers-ledger-sync, .tv-bp-fyers-sync-reports').forEach((btn) => {
                btn.onclick = () => {
                    if (window.FyersAPI && typeof window.FyersAPI.syncOfficialReports === 'function') {
                        window.FyersAPI.syncOfficialReports({ force: true }).catch(() => {});
                    }
                };
            });
            slot.querySelectorAll('.tv-bp-fyers-open-ledger').forEach((btn) => {
                btn.onclick = () => {
                    this.subTabs.fyers = 'ledger';
                    slot._tvHdrCollapsed = false;
                    this.syncPnlAutoFullscreen('fyers', 'ledger');
                    if (window.FyersAPI && typeof window.FyersAPI.syncOfficialReports === 'function') {
                        window.FyersAPI.syncOfficialReports({}).catch(() => {});
                    }
                    this.renderOrPatch('fyers', true);
                };
            });
            slot.querySelectorAll('.tv-bp-detail-leg-row').forEach((row) => {
                row.onclick = (e) => {
                    if (e && e.target && e.target.closest && e.target.closest('button, input, a')) return;
                    const lIdx = Number(row.getAttribute('data-leg-idx'));
                    const t = this.pnlInspectedTrade;
                    const leg = (t && Array.isArray(t.legs) && Number.isInteger(lIdx)) ? (t.legs[lIdx] || null) : null;
                    if (t) this.jumpChartToTrade(t, Boolean(this._pnlIsPaired), snap, leg);
                };
            });

            slot.querySelectorAll('.tv-bp-prop-config').forEach((btn) => {
                btn.onclick = () => {
                    const accId = btn.getAttribute('data-account') || (snap.targetAccount && String(snap.targetAccount.id));
                    const acc = snap.accounts.find((a) => String(a.id) === String(accId)) || snap.targetAccount;
                    if (acc && window.TVPropAudit && window.TVPropAudit.manager) {
                        window.TVPropAudit.manager.openRulesModal(acc, this.getTheme());
                    }
                };
            });

            slot.querySelectorAll('.tv-bp-prop-select-rule').forEach((btn) => {
                btn.onclick = () => {
                    const ruleId = btn.getAttribute('data-rule-id');
                    const pa = window.TVPropAudit && window.TVPropAudit.manager;
                    if (pa && snap.targetAccount && ruleId) {
                        pa.setSelectedRule(String(snap.targetAccount.id), ruleId);
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            });

            const propRuleSel = slot.querySelector('.tv-bp-prop-rule-select');
            if (propRuleSel) {
                propRuleSel.onchange = () => {
                    const pa = window.TVPropAudit && window.TVPropAudit.manager;
                    if (pa && snap.targetAccount && propRuleSel.value) {
                        pa.setSelectedRule(String(snap.targetAccount.id), propRuleSel.value);
                        this.renderOrPatch(brokerKey, true);
                    }
                };
            }

            const propOpenAuditBtn = slot.querySelector('.tv-bp-prop-open-audit');
            if (propOpenAuditBtn) {
                propOpenAuditBtn.onclick = () => {
                    this.subTabs[brokerKey] = 'prop_rules';
                    if (snap.targetAccount && !this.historyCache.has(String(snap.targetAccount.id))) {
                        this.loadMt5History(String(snap.targetAccount.id));
                    }
                    this.renderOrPatch(brokerKey, true);
                };
            }

            if (brokerKey === 'mt5' && window.TVFleetMirror) {
                const fm = window.TVFleetMirror;
                const flt = typeof fm.getDiscoveryState === 'function' ? fm.getDiscoveryState() : null;
                const findDiffBySig = (sig) => (flt && flt.linkedDiffs ? flt.linkedDiffs.find((d) => String(d.sig) === String(sig)) : null);

                const lotModeSel = slot.querySelector('.tv-bp-flt-lotmode');
                if (lotModeSel) {
                    lotModeSel.onchange = () => {
                        fm.lotMode = lotModeSel.value || 'source';
                        if (typeof fm._savePrefs === 'function') fm._savePrefs();
                        fm.qtyOverrides?.clear();
                        this.renderOrPatch('mt5', true);
                    };
                }
                const fixedIn = slot.querySelector('.tv-bp-flt-fixedlots');
                if (fixedIn) {
                    fixedIn.onchange = () => {
                        const v = parseFloat(fixedIn.value);
                        if (v > 0) {
                            fm.fixedLots = v;
                            if (typeof fm._savePrefs === 'function') fm._savePrefs();
                            fm.qtyOverrides?.clear();
                            this.renderOrPatch('mt5', true);
                        }
                    };
                }
                const syncBtn = slot.querySelector('.tv-bp-flt-sync');
                if (syncBtn && window.MT5API && typeof window.MT5API.fetchFleetMirrorSnapshot === 'function') {
                    syncBtn.onclick = async () => {
                        syncBtn.disabled = true;
                        await window.MT5API.fetchFleetMirrorSnapshot().catch(() => {});
                        this.renderOrPatch('mt5', true);
                        this.syncBadgesToDock();
                    };
                }
                const clrBtn = slot.querySelector('.tv-bp-flt-clear-ghosts');
                if (clrBtn && typeof fm.clearAllGhosts === 'function') {
                    clrBtn.onclick = () => {
                        fm.clearAllGhosts();
                        this.renderOrPatch('mt5', true);
                    };
                }
                slot.querySelectorAll('.tv-bp-flt-qty').forEach((inp) => {
                    inp.oninput = () => {
                        const k = inp.getAttribute('data-key');
                        const v = parseFloat(inp.value);
                        if (k && v > 0 && fm.qtyOverrides) fm.qtyOverrides.set(k, v);
                    };
                });
                slot.querySelectorAll('.tv-bp-flt-step').forEach((btn) => {
                    btn.onclick = () => {
                        const k = btn.getAttribute('data-key');
                        const dir = Number(btn.getAttribute('data-dir') || 1);
                        const row = btn.closest('tr');
                        const inp = row ? row.querySelector('.tv-bp-flt-qty') : null;
                        if (!k || !inp) return;
                        const step = parseFloat(inp.step || '0.01') || 0.01;
                        const cur = parseFloat(inp.value) || 0.01;
                        const next = Math.max(0.01, Math.round((cur + dir * step) * 1000) / 1000);
                        inp.value = String(next);
                        if (fm.qtyOverrides) fm.qtyOverrides.set(k, next);
                    };
                });
                slot.querySelectorAll('tr[data-flt-key]').forEach((row) => {
                    const k = row.getAttribute('data-flt-key');
                    if (!k) return;
                    row.addEventListener('mouseenter', () => {
                        const ui = fm && typeof fm._getTradeUI === 'function' ? fm._getTradeUI() : window.TradeUIInstance;
                        if (ui && window.TVHoverPriceScale && typeof window.TVHoverPriceScale.sync === 'function') {
                            window.TVHoverPriceScale.sync(ui, `__FLEET__:${k}`, null);
                        }
                    });
                    row.addEventListener('mouseleave', () => {
                        const ui = fm && typeof fm._getTradeUI === 'function' ? fm._getTradeUI() : window.TradeUIInstance;
                        if (ui && fm && typeof fm._syncPreviewPriceScale === 'function') {
                            fm._syncPreviewPriceScale(ui, null);
                        } else if (ui && window.TVHoverPriceScale && typeof window.TVHoverPriceScale.sync === 'function') {
                            window.TVHoverPriceScale.sync(ui, null, null);
                        }
                    });
                });
                slot.querySelectorAll('.tv-bp-flt-ghost').forEach((btn) => {
                    btn.onclick = () => {
                        const k = btn.getAttribute('data-key');
                        if (k && typeof fm.toggleGhostPlot === 'function') {
                            fm.toggleGhostPlot(k);
                        }
                    };
                });
                slot.querySelectorAll('.tv-bp-flt-copy').forEach((btn) => {
                    btn.onclick = () => {
                        const k = btn.getAttribute('data-key');
                        const item = flt && flt.allByKey ? flt.allByKey.get(k) : null;
                        const ov = (fm.qtyOverrides && k && fm.qtyOverrides.has(k)) ? fm.qtyOverrides.get(k) : null;
                        if (item && typeof fm.clonePendingToDraft === 'function') {
                            fm.clonePendingToDraft(item, ov);
                        }
                    };
                });
                slot.querySelectorAll('.tv-bp-flt-review').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const d = findDiffBySig(btn.getAttribute('data-diff-sig'));
                        if (d && typeof fm.reviewUpdateOnChart === 'function') fm.reviewUpdateOnChart(d);
                    };
                });
                slot.querySelectorAll('.tv-bp-flt-confirm').forEach((btn) => {
                    btn.onclick = async (e) => {
                        e.stopPropagation();
                        const d = findDiffBySig(btn.getAttribute('data-diff-sig'));
                        if (!d) return;
                        btn.disabled = true;
                        if (d.isExitPrompt && typeof fm.mirrorCloseLinked === 'function') {
                            fm.mirrorCloseLinked(d);
                            btn.disabled = false;
                        } else if (typeof fm.confirmUpdateDirect === 'function') {
                            await fm.confirmUpdateDirect(d);
                        }
                    };
                });
                slot.querySelectorAll('.tv-bp-flt-reject').forEach((btn) => {
                    btn.onclick = async (e) => {
                        e.stopPropagation();
                        const d = findDiffBySig(btn.getAttribute('data-diff-sig'));
                        if (!d || typeof fm.rejectAndUnlink !== 'function') return;
                        btn.disabled = true;
                        await fm.rejectAndUnlink(d);
                    };
                });
                slot.querySelectorAll('.tv-bp-flt-unlink-grp').forEach((btn) => {
                    btn.onclick = async (e) => {
                        e.stopPropagation();
                        const accId = btn.getAttribute('data-account');
                        const tkt = Number(btn.getAttribute('data-ticket'));
                        if (!accId || !tkt || typeof fm.rejectAndUnlink !== 'function') return;
                        btn.disabled = true;
                        await fm.rejectAndUnlink(accId, tkt);
                    };
                });
            }
        }

        loadMt5History(accountId, forceFull = false) {
            if (window.TVMt5HistorySync && window.TVMt5HistorySync.loadPanelHistory) {
                return window.TVMt5HistorySync.loadPanelHistory(this, accountId, forceFull);
            }
        }

        async executeExitAccountTrades(brokerKey, accountId, selectedSymbols = null) {
            const ui = window.TradeUIInstance;
            const exitKey = `exit_acc:${brokerKey}:${accountId}`;
            const symFilter = Array.isArray(selectedSymbols) ? new Set(selectedSymbols.map(cleanSymName).filter(Boolean)) : null;
            const symScope = symFilter && symFilter.size > 0 ? Array.from(symFilter).sort().join(',') : 'ALL';
            const scopeLockKey = `${exitKey}:${symScope}`;
            if (this.exitingAccountKeys.has(scopeLockKey) || this.exitingAccountKeys.has(`${exitKey}:ALL`)) return;
            const symMatch = (it) => !symFilter || symFilter.has(cleanSymName(it.symbol || it.ticker || ''));
            if (ui) ui._suppressMt5CloseNotifUntil = Date.now() + 300000;
            if (brokerKey === 'paper' && window.PaperTrading) {
                const pos = window.PaperTrading.getPositions().slice().filter(symMatch);
                const ords = window.PaperTrading.getOrders().slice().filter(symMatch);
                if (!pos.length && !ords.length) return;
                const calledAtMs = Date.now();
                const balBefore = Number(window.PaperTrading.state ? window.PaperTrading.state.balance : NaN);
                const preSnapshots = (ui && typeof ui._snapshotPositionsForExit === 'function')
                    ? (await (typeof ui._ensureExitAllSlippageFeature === 'function' ? ui._ensureExitAllSlippageFeature() : Promise.resolve()), ui._snapshotPositionsForExit(pos))
                    : [];
                const closeResponses = pos.map(p => window.PaperTrading.closePosition(p.ticket));
                for (const o of ords) window.PaperTrading.cancelOrder(o.ticket || o.id);
                const executedAtMs = Date.now();
                const diffMs = Math.max(0, executedAtMs - calledAtMs);
                const diffLabel = diffMs < 1000 ? `${diffMs}ms` : `${(diffMs / 1000).toFixed(2)}s`;
                const balAfter = Number(window.PaperTrading.state ? window.PaperTrading.state.balance : NaN);
                const slip = (pos.length > 0 && ui && typeof ui._summarizeExitAllSlippage === 'function')
                    ? ui._summarizeExitAllSlippage({ preSnapshots, closeResponses, currencySym: '$', balanceBefore: balBefore, balanceAfter: balAfter })
                    : null;
                if (ui) {
                    ui.logActivity('Paper Exit All', `Exited ${pos.length} pos, ${ords.length} ord in ${diffLabel}${slip ? ` · ${slip.toastClause}` : ''}`);
                    ui.syncNativeChartLines();
                    if (slip) {
                        const receipt = { closed: pos.length, failed: 0, cancelled: ords.length, accBadgeLabel: 'Paper Trading', currencySym: '$', slippage: slip, timing: { calledAtMs, executedAtMs, diffMs, serverExecMs: null } };
                        ui._exitAllReceipt = receipt;
                        ui._lastExitAllReceipt = receipt;
                        ui._lastExitAllReceiptAt = Date.now();
                        if (typeof ui._renderExitAllReceiptModal === 'function') ui._renderExitAllReceiptModal(receipt);
                        if (typeof ui._showPersistentExitSlippageNotice === 'function') {
                            ui._showPersistentExitSlippageNotice(`Exited ${pos.length} paper trade${pos.length === 1 ? '' : 's'} (${diffLabel}) · ${slip.toastClause}`, slip, receipt);
                        }
                    }
                }
                this.renderOrPatch('paper', true);
                this.syncBadgesToDock();
                return;
            }

            if (brokerKey !== 'mt5' || !window.MT5API) return;
            const acc = this.getMt5Accounts().find((a) => String(a.id) === String(accountId)) || this.getTargetMt5Account();
            if (!acc) return;

            const pos = (Array.isArray(acc.positions) ? acc.positions : []).filter(symMatch);
            const ords = (Array.isArray(acc.orders) ? acc.orders : []).filter(symMatch);
            if (!pos.length && !ords.length) return;
            this.exitingAccountKeys.add(scopeLockKey);
            this.renderOrPatch('mt5', true);
            const totalCnt = pos.length + ords.length;
            const accLabel = acc.nickname || `MT5 #${acc.login || acc.id}`;
            if (ui) ui._suppressMt5CloseNotifUntil = Date.now() + 300000;
            const updateBarMsg = (txt) => {
                if (window.TVNotify && typeof window.TVNotify.show === 'function') {
                    window.TVNotify.show({ id: 'tv-exit-all-slippage-bar', type: 'info', icon: '⏳', execKind: 'none', durationMs: 0, message: txt });
                }
            };
            updateBarMsg(`Exiting ${totalCnt} trade${totalCnt === 1 ? '' : 's'} on ${accLabel}…`);
            let showedFinalBar = false;
            try {
                const calledAtMs = Date.now();
                const balBefore = Number(acc.balance);
                const preSnapshots = (ui && typeof ui._snapshotPositionsForExit === 'function')
                    ? (await (typeof ui._ensureExitAllSlippageFeature === 'function' ? ui._ensureExitAllSlippageFeature() : Promise.resolve()), ui._snapshotPositionsForExit(pos))
                    : [];
                let closeResponses = [];
                let serverExecMs = null;
                let execTransport = '';
                let ratePerSec = null;
                let eaWallUs = null;
                if (typeof window.MT5API.closeAllPositions === 'function') {
                    const batchRes = await window.MT5API.closeAllPositions({
                        accountId: String(acc.id),
                        symbols: symFilter ? Array.from(symFilter) : null,
                        tickets: pos.map((p) => Number(p.ticket)),
                        includePending: ords.length > 0,
                        onProgress: (prog) => {
                            if (prog && prog.total > 0) {
                                const tag = (window.TVMt5BulkClose && window.TVMt5BulkClose.formatExecTag) ? window.TVMt5BulkClose.formatExecTag(prog.transport) : '';
                                const extra = (tag && tag !== 'WS') ? ` · ${tag}` : '';
                                updateBarMsg(`Exiting ${Math.min(prog.done || 0, prog.total)}/${prog.total} on ${accLabel}${extra}…`);
                            }
                        }
                    });
                    if (batchRes && batchRes.serverExecMs != null && Number.isFinite(Number(batchRes.serverExecMs))) {
                        serverExecMs = Number(batchRes.serverExecMs);
                    }
                    if (batchRes && batchRes.execTransport) execTransport = String(batchRes.execTransport);
                    if (batchRes && batchRes.ratePerSec != null && Number.isFinite(Number(batchRes.ratePerSec))) ratePerSec = Number(batchRes.ratePerSec);
                    if (batchRes && batchRes.eaWallUs != null && Number.isFinite(Number(batchRes.eaWallUs))) eaWallUs = Number(batchRes.eaWallUs);
                    const rawResList = Array.isArray(batchRes && batchRes.results) ? batchRes.results : [];
                    const byTkt = new Map(rawResList.filter(r => r && r.ticket != null).map(r => [String(r.ticket), r]));
                    closeResponses = pos.map(p => byTkt.get(String(p.ticket)) || { success: Boolean(batchRes && batchRes.success), ticket: p.ticket });
                } else {
                    const closeSettled = pos.length
                        ? await Promise.allSettled(pos.map((p) => window.MT5API.closePosition({ ticket: p.ticket, lots: p.lots, accountId: String(acc.id) })))
                        : [];
                    if (ords.length) {
                        await Promise.allSettled(ords.map((o) => window.MT5API.cancelPendingOrder({ ticket: o.ticket || o.id, accountId: String(acc.id) })));
                    }
                    closeResponses = closeSettled.map(r => (r.status === 'fulfilled' && r.value) ? r.value : { success: false });
                }
                const executedAtMs = Date.now();
                const diffMs = Math.max(0, executedAtMs - calledAtMs);
                const diffLabel = diffMs < 1000 ? `${diffMs}ms` : `${(diffMs / 1000).toFixed(2)}s`;
                await Promise.allSettled([
                    window.MT5API.fetchPositions(String(acc.id), { _confirmCloseCheck: true }),
                    window.MT5API.fetchOrders(String(acc.id)),
                    typeof window.MT5API.syncAccounts === 'function' ? window.MT5API.syncAccounts(true) : Promise.resolve()
                ]);
                const accAfter = this.getMt5Accounts().find((a) => String(a.id) === String(acc.id));
                const balFromResp = closeResponses.reduce((accB, r) => (r && r.balance_after != null && Number.isFinite(Number(r.balance_after)) ? Number(r.balance_after) : accB), NaN);
                const balAfter = (accAfter && Number.isFinite(Number(accAfter.balance))) ? Number(accAfter.balance) : balFromResp;
                const curSym = String(acc.currency || 'USD').toUpperCase() === 'INR' ? '₹' : '$';
                const slip = (pos.length > 0 && ui && typeof ui._summarizeExitAllSlippage === 'function')
                    ? ui._summarizeExitAllSlippage({ preSnapshots, closeResponses, currencySym: curSym, balanceBefore: balBefore, balanceAfter: balAfter })
                    : null;
                const closedOk = closeResponses.filter(r => r && r.success !== false).length;
                const failedCnt = closeResponses.length - closedOk;
                if (ui) {
                    ui.logActivity('MT5 Exit All', `Exited ${pos.length} pos, ${ords.length} ord on ${accLabel} in ${diffLabel}${slip ? ` · ${slip.toastClause}` : ''}`);
                    ui.syncNativeChartLines();
                    if (closedOk > 0 && slip) {
                        const rateBadge = ratePerSec ? ` · ${ratePerSec >= 10 ? Math.round(ratePerSec) : ratePerSec.toFixed(1)}/s` : '';
                        const asyncTag = execTransport === 'mql5_async' ? ' · ⚡ MQL5 Async' : '';
                        const receipt = {
                            closed: closedOk,
                            failed: failedCnt,
                            cancelled: ords.length,
                            accBadgeLabel: accLabel,
                            currencySym: curSym,
                            slippage: slip,
                            timing: { calledAtMs, executedAtMs, diffMs, serverExecMs, execTransport: execTransport || undefined, ratePerSec: ratePerSec || undefined, eaWallUs: eaWallUs || undefined }
                        };
                        ui._exitAllReceipt = receipt;
                        ui._lastExitAllReceipt = receipt;
                        ui._lastExitAllReceiptAt = Date.now();
                        if (typeof ui._renderExitAllReceiptModal === 'function') ui._renderExitAllReceiptModal(receipt);
                        if (typeof ui._showPersistentExitSlippageNotice === 'function') {
                            ui._showPersistentExitSlippageNotice(`Exited ${closedOk} trade${closedOk === 1 ? '' : 's'} (${diffLabel}${rateBadge}) · ${slip.toastClause}${asyncTag}`, slip, receipt);
                            showedFinalBar = true;
                        }
                    } else if (ords.length > 0 && window.TVNotify && typeof window.TVNotify.show === 'function') {
                        window.TVNotify.show({ id: 'tv-exit-all-slippage-bar', type: 'success', icon: '✓', execKind: 'closed', durationMs: 4500, message: `Cancelled ${ords.length} pending order${ords.length === 1 ? '' : 's'} on ${accLabel} (${diffLabel})` });
                        showedFinalBar = true;
                    }
                }
            } finally {
                this.exitingAccountKeys.delete(scopeLockKey);
                if (ui) ui._suppressMt5CloseNotifUntil = Date.now() + 4000;
                if (!showedFinalBar && window.TVNotify && typeof window.TVNotify.dismiss === 'function') {
                    window.TVNotify.dismiss('tv-exit-all-slippage-bar');
                }
                this.renderOrPatch('mt5', true);
                this.syncBadgesToDock();
            }
        }

        buildPnlFullCsvContent(brokerKey, snap, singleTrade = null) {
            if (!window.TVPnlAnalytics || typeof window.TVPnlAnalytics.buildFullCsvReport !== 'function') return null;
            const pairedAll = this.getPairedHistoryRows(brokerKey, snap);
            const hasSymFilter = Boolean((this.selectedSymbols && this.selectedSymbols.size > 0) || this.symbolFilter.trim());
            const hasDateFilter = Boolean(this.historyFromDate || this.historyToDate);
            const rowMatchesAll = (r) => (!hasSymFilter || this.matchesSymbolFilter(r.symbol)) && (!hasDateFilter || this.matchesHistoryDateFilter(r));
            const rows = (pairedAll || snap.history || []).filter(rowMatchesAll);
            const serverOffSec = snap.targetAccount ? Number(snap.targetAccount.tzOffsetSec || 0) : 0;
            const symList = this.selectedSymbols && this.selectedSymbols.size > 0
                ? Array.from(this.selectedSymbols).join(', ')
                : this.symbolFilter.trim();
            return window.TVPnlAnalytics.buildFullCsvReport({
                brokerKey,
                rows,
                snap,
                state: {
                    granularity: this.pnlGranularity || 'month',
                    equityMode: this.pnlEquityMode || 'sequence',
                    mobSection: this.pnlMobSection || 'all',
                    tzMode: this.historyTzMode || 'ist',
                    serverOffSec,
                    fromDate: this.historyFromDate || '',
                    toDate: this.historyToDate || '',
                    selectedPeriodKey: this.pnlSelectedPeriodKey || ''
                },
                formatTime: (tMs, ref) => this.formatHistoryTime(tMs, snap, ref),
                fmtDur: (ms) => (window.TVPropAudit && typeof window.TVPropAudit.fmtDuration === 'function' ? window.TVPropAudit.fmtDuration(ms) : ''),
                reversalMode: this.reversalMode || 'keep_flip',
                symbolFilter: symList,
                singleTrade
            });
        }

        exportCsv(brokerKey, snap, singleTrade = null) {
            const rows = [];
            const sub = this.subTabs[brokerKey];
            let rawCsvText = null;
            let filename = `${brokerKey}_${sub || 'positions'}.csv`;
            if (sub === 'pnl') {
                rawCsvText = this.buildPnlFullCsvContent(brokerKey, snap, singleTrade);
                if (rawCsvText) {
                    const dayTag = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
                    const rangeTag = (this.historyFromDate || this.historyToDate)
                        ? `${this.historyFromDate || 'start'}_to_${this.historyToDate || dayTag}`
                        : (this.pnlSelectedPeriodKey ? `period_${String(this.pnlSelectedPeriodKey).replace(/[^A-Za-z0-9_-]+/g, '_')}` : dayTag);
                    filename = singleTrade
                        ? `${brokerKey}_pnl_trade_${String(singleTrade.symbol || 'detail').replace(/[^A-Za-z0-9_-]+/g, '_')}_${dayTag}.csv`
                        : `${brokerKey}_pnl_report_${rangeTag}.csv`;
                }
            }
            const isFyersExp = brokerKey === 'fyers' || (brokerKey === 'paper' && (snap.paperUiStyle === 'fyers' || snap.executionMode === 'fyers'));
            if (rawCsvText === null) {
                if (sub === 'history' && isFyersExp && this.fyersHistoryMode === 'orders') {
                    rows.push('OrderId,ExchOrdId,Symbol,SideType,Product,TotalQty,FilledQty,Lots,PerLotSize,TradedPrice,LimitPrice,Status,Source,RejectionReason,OrderDateTime');
                    (snap.historyOrders || []).filter((o) => this.matchesSymbolFilter(o.symbol) && this.matchesHistoryDateFilter(o) && this.matchesFyersOrderStatus(o, this.fyersHistOrderStatuses)).forEach((o) => { const b = window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown(o, snap.positions, 'order') : { totalQty: o.qty, filledUnits: o.tradedQty, lotsUsed: o.qty, perLotSize: 1 }; rows.push(`"${o.id_fyers}","${o.exchOrdId || ''}","${o.symbol}","${o.orderType}","${o.productType}",${b.totalQty},${b.filledUnits},${b.lotsUsed},${b.perLotSize},${o.tradedPrice},${o.limitPrice},"${o.status}","${o.ordSource || ''}","${o.rejectionReason || ''}","${o.orderDateTime}"`); });
                } else if (sub === 'history') {
                    const paired = this.getPairedHistoryRows(brokerKey, snap);
                    if (paired && this.historyViewMode !== 'raw') {
                        rows.push(`PositionId,Symbol,Side,Qty,Lots,PerLotSize,OpenPrice,ClosePrice,SL,TP,GrossProfit,Swap,Commission,NetProfit,OpenTime(${this.getHistoryTzLabel(snap)}),CloseTime(${this.getHistoryTzLabel(snap)})`);
                        paired.filter((r) => this.matchesSymbolFilter(r.symbol) && this.matchesHistoryDateFilter(r)).forEach((r) => { const b = (isFyersExp && window.TVFyersHistoryReconcile) ? window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown(r, snap.positions, 'trade') : { totalQty: r.lots, lotsUsed: r.lots, perLotSize: 1 }; rows.push(`${r.positionId || r.ticket},"${r.symbol}",${r.type},${b.totalQty},${b.lotsUsed},${b.perLotSize},${r.open_price || ''},${r.close_price || ''},${r.sl || ''},${r.tp || ''},${r.gross_profit ?? r.profit},${r.swap || 0},${r.commission || 0},${r.profit || 0},"${this.formatHistoryTime(r.openTime, snap)}","${this.formatHistoryTime(r.closeTime || r.time, snap)}"`); });
                    } else {
                        rows.push(`Ticket,Symbol,Side,Qty,Lots,PerLotSize,OpenPrice,ClosePrice,SL,TP,Swap,Commission,Profit,Time(${this.getHistoryTzLabel(snap)})`);
                        (snap.history || []).filter((h) => this.matchesSymbolFilter(h.symbol) && this.matchesHistoryDateFilter(h)).forEach((h) => {
                            const fyBrk = (brokerKey === 'fyers' && window.FyersAPI && typeof window.FyersAPI.estimateTradeCharges === 'function') ? window.FyersAPI.estimateTradeCharges(h) : null;
                            const feeVal = fyBrk ? -Number(fyBrk.total || 0) : (Number(h.commission || 0) + Number(h.fee || 0));
                            const b = (isFyersExp && window.TVFyersHistoryReconcile) ? window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown(h, snap.positions, 'trade') : { totalQty: h.lots ?? h.tradedQty ?? h.volume ?? '', lotsUsed: h.lots ?? h.tradedQty ?? h.volume ?? '', perLotSize: 1 };
                            rows.push(`${h.ticket || h.tradeNumber || h.deal || ''},"${h.symbol || ''}",${h.type || ''},${b.totalQty},${b.lotsUsed},${b.perLotSize},${h.open_price || ''},${h.close_price || h.tradePrice || h.price || ''},${h.sl || ''},${h.tp || ''},${h.swap || 0},${feeVal},${h.profit || 0},"${this.formatHistoryTime(h.closeTime || h.time, snap, h)}"`);
                        });
                    }
                } else if (isFyersExp) {
                    if (sub === 'orders') {
                        const list = (this.fyersOrdersShowAll
                            ? (snap.allOrders || snap.orders).filter((o) => this.matchesFyersOrderStatus(o, this.fyersLiveOrderStatuses))
                            : snap.orders
                        ).filter((o) => this.matchesSymbolFilter(o.symbol));
                        rows.push('OrderId,ExchOrdId,Symbol,SideType,Product,TotalQty,FilledQty,RemainingQty,Lots,PerLotSize,LimitPrice,StopPrice,TradedPrice,Status,OrderDateTime,Tag');
                        list.forEach((o) => { const b = window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown(o, snap.positions, 'order') : { totalQty: o.qty, filledUnits: o.filledQty, remUnits: o.remainingQuantity, lotsUsed: o.qty, perLotSize: 1 }; rows.push(`"${o.id}","${o.exchOrdId || ''}","${o.symbol}","${o.orderType}","${o.productType}",${b.totalQty},${b.filledUnits},${b.remUnits},${b.lotsUsed},${b.perLotSize},${o.limitPrice},${o.stopPrice},${o.tradedPrice},"${o.status}","${o.orderDateTime}","${o.orderTag || ''}"`); });
                    } else if (sub === 'trades') {
                        rows.push('TradeNo,OrderNo,ExchOrderNo,Symbol,Type,Product,TotalQty,LotsUsed,PerLotSize,Price,Value,OrderDateTime');
                        (snap.trades || []).forEach((t) => { const b = window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown(t, snap.positions, 'trade') : { totalQty: t.tradedQty, lotsUsed: t.tradedQty, perLotSize: 1 }; rows.push(`"${t.tradeNumber}","${t.orderNumber}","${t.exchangeOrderNo}","${t.symbol}","${t.type}","${t.productType}",${b.totalQty},${b.lotsUsed},${b.perLotSize},${t.tradePrice},${t.tradeValue},"${t.orderDateTime}"`); });
                    } else if (sub === 'holdings') {
                        rows.push('Symbol,ISIN,Type,Qty,RemainingQty,T1Qty,CostPrice,LTP,MarketValue,PnL,PnLPct');
                        (snap.holdings || []).forEach((h) => rows.push(`"${h.symbol}","${h.isin}","${h.holdingType}",${h.quantity},${h.remainingQuantity},${h.t1Quantity},${h.costPrice},${h.ltp},${h.marketVal},${h.pl},${Number(h.pnlPercent || 0).toFixed(2)}`));
                    } else if (sub === 'ledger') {
                        rows.push('Date,VoucherNo,Type,Description,Credit,Debit,RunningBalance');
                        (snap.historyLedger || []).forEach((l) => rows.push(`"${l.dateStr}","${l.voucherNumber || ''}","${l.transactionType || ''}","${String(l.description || '').replace(/"/g, '""')}",${l.credit || 0},${l.debit || 0},${l.runningBalance || 0}`));
                    } else {
                        rows.push('Id,Symbol,Product,Side,NetQty,NetLots,PerLotSize,BuyAvg,SellAvg,NetAvg,LTP,RealizedPnL,UnrealizedPnL,TotalPnL');
                        snap.positions.forEach((p) => { const b = window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown(p, null, 'position') : { totalQty: p.netQty ?? p.lots, lotsUsed: p.netQty ?? p.lots, perLotSize: 1 }; rows.push(`"${p.id || p.ticket}","${p.symbol}","${p.productType || 'INTRADAY'}","${p.type}",${b.totalQty},${b.netLots ?? b.lotsUsed},${b.perLotSize},${p.buyAvg || p.open_price || 0},${p.sellAvg || 0},${p.netAvg || p.open_price || 0},${p.ltp || p.current_price || 0},${p.realized_profit || 0},${p.unrealized_profit ?? p.profit ?? 0},${p.pl ?? p.profit ?? 0}`); });
                    }
                } else if (sub === 'orders') {
                    rows.push('Ticket,Symbol,Type,Lots,Price,TP,SL,Status');
                    snap.orders.forEach((o) => rows.push(`${o.ticket || o.id},${o.symbol},${o.type},${o.lots},${o.price || o.open_price},${o.tp || ''},${o.sl || ''},${o.status || 'Working'}`));
                } else {
                    rows.push('Ticket,Symbol,Side,Lots,OpenPrice,TP,SL,Profit');
                    snap.positions.forEach((p) => rows.push(`${p.ticket},${p.symbol},${p.type},${p.lots},${p.open_price},${p.tp || ''},${p.sl || ''},${p.profit || 0}`));
                }
            }
            const csvPayload = rawCsvText !== null ? rawCsvText : rows.join('\n');
            const blob = new Blob([csvPayload], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }

        _removeHistoryHighlightOverlay() {
            if (this._histOverlayEl && this._histOverlayEl.parentNode) {
                try { this._histOverlayEl.remove(); } catch (_) {}
            }
            this._histOverlayEl = null;
        }

        _panChartPreservingZoom(chart, focusSec, anchorSpanSec) {
            if (!chart || !(focusSec > 0)) return;
            const resSec = this._getChartResolutionSec(chart);
            const span = Math.max(resSec * 20, Number(anchorSpanSec || resSec * 120));
            const halfSpan = Math.max(resSec * 10, Math.floor(span / 2));
            const from = focusSec - halfSpan;
            const to = from + span;
            try {
                if (typeof chart.setVisibleRange === 'function') {
                    chart.setVisibleRange({ from, to });
                }
            } catch (_) {}
        }

        _clearHistoryFocusMarkers() {
            if (!this._histFocusIds || !this._histFocusIds.length) return;
            try {
                const chart = window.tvWidget && window.tvWidget.activeChart && window.tvWidget.activeChart();
                if (chart && typeof chart.removeEntity === 'function') {
                    for (const id of this._histFocusIds) {
                        try { chart.removeEntity(id, { disableUndo: true }); } catch (_) {}
                    }
                }
            } catch (_) {}
            this._histFocusIds = [];
        }

        _focusCampaignLegOnChart(legIdx, opts = {}) {
            const st = this._histFlowState;
            if (!st || !Array.isArray(st.legs) || !st.legs.length) return;
            const idx = Math.max(0, Math.min(st.legs.length - 1, Number(legIdx || 0)));
            const leg = st.legs[idx];
            if (!leg || !(leg.sec > 0)) return;
            st.activeLegIdx = idx;
            const chart = (window.tvWidget && window.tvWidget.activeChart && window.tvWidget.activeChart()) || st.chart;
            if (chart && opts.pan !== false) {
                const curSnap = this._captureChartZoomSnapshot(chart);
                const span = (curSnap.spanSec > 0 ? curSnap.spanSec : st.anchorSpanSec);
                this._panChartPreservingZoom(chart, leg.sec, span);
            }
            if (opts.drawMarker !== false && chart && typeof chart.createShape === 'function') {
                this._clearHistoryFocusMarkers();
                const gen = this._histJumpGen;
                const trackFocus = (pr) => {
                    Promise.resolve(pr).then((id) => {
                        if (!id) return;
                        if (this._histJumpGen !== gen) {
                            try { chart.removeEntity(id, { disableUndo: true }); } catch (_) {}
                            return;
                        }
                        this._histFocusIds.push(id);
                    }).catch(() => {});
                };
                trackFocus(chart.createShape({ time: leg.sec }, {
                    shape: 'vertical_line',
                    lock: true,
                    disableSelection: true,
                    disableSave: true,
                    disableUndo: true,
                    overrides: { linecolor: '#f59e0b', linewidth: 2, linestyle: 0 }
                }));
                if (leg.px > 0) {
                    const qtyDec = st.qtyDec != null ? st.qtyDec : 2;
                    const pxDec = st.pxDec != null ? st.pxDec : 2;
                    trackFocus(chart.createShape({ time: leg.sec, price: leg.px }, {
                        shape: leg.side === 'BUY' ? 'arrow_up' : 'arrow_down',
                        text: `★ #${idx + 1} ${leg.side} ${fmtNum(leg.qty, qtyDec)} @ ${fmtNum(leg.px, pxDec)}`,
                        lock: true,
                        disableSelection: true,
                        disableSave: true,
                        disableUndo: true,
                        overrides: { color: '#f59e0b', arrowColor: '#f59e0b', fontsize: 12, bold: true }
                    }));
                }
            }
            if (this._histOverlayEl) {
                const theme = this.getTheme();
                this._histOverlayEl.querySelectorAll('.tv-hist-ov-leg-chip').forEach((ch) => {
                    const isAct = Number(ch.getAttribute('data-leg-idx')) === idx;
                    ch.style.background = isAct ? (theme.isDark ? theme.accent : '#131722') : (theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)');
                    ch.style.color = isAct ? '#fff' : theme.text;
                    ch.style.borderColor = isAct ? 'transparent' : theme.border;
                    if (isAct && typeof ch.scrollIntoView === 'function') {
                        try { ch.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) {}
                    }
                });
                const ctr = this._histOverlayEl.querySelector('.tv-hist-ov-counter');
                if (ctr) ctr.textContent = `${idx + 1}/${st.legs.length}`;
            }
        }

        _revertHistoryChartBack(brokerKey) {
            const st = this._histFlowState;
            const prevSymbol = st ? st.prevSymbol : '';
            const prevRange = st ? st.prevVisibleRange : null;
            this.clearHistoryChartHighlight();
            try {
                if (window.TVBarReplay && window.TVBarReplay.active && window.TVBarReplay._tradeReplayCtx) {
                    window.TVBarReplay.exitReplay();
                } else if (window.TVBarReplay && window.TVBarReplay._tradeReplayCtx) {
                    window.TVBarReplay.clearTradeReplayContext(true);
                }
            } catch (_) {}
            try {
                const chart = window.tvWidget && window.tvWidget.activeChart && window.tvWidget.activeChart();
                const curSymbol = chart && typeof chart.symbol === 'function' ? String(chart.symbol() || '') : '';
                if (chart && prevSymbol && curSymbol && prevSymbol.toUpperCase() !== curSymbol.toUpperCase() && typeof chart.setSymbol === 'function') {
                    chart.setSymbol(prevSymbol, () => {
                        if (prevRange && Number(prevRange.to) > Number(prevRange.from) && typeof chart.setVisibleRange === 'function') {
                            try { chart.setVisibleRange(prevRange); } catch (_) {}
                        }
                    });
                } else if (chart && prevRange && Number(prevRange.to) > Number(prevRange.from) && typeof chart.setVisibleRange === 'function') {
                    chart.setVisibleRange(prevRange);
                }
            } catch (_) {}
            if (window.TVBottomDock && typeof window.TVBottomDock.restoreAfterChartJump === 'function') {
                window.TVBottomDock.restoreAfterChartJump();
            } else {
                this.renderOrPatch(brokerKey || this.activeBroker || 'mt5', true);
            }
        }

        _syncTradeReplayOverlay(ctx, cutoffSec, completed = false) {
            if (typeof document === 'undefined' || !ctx) return;
            const theme = this.getTheme();
            const legs = Array.isArray(ctx.legs) ? ctx.legs : [];
            const cut = Number(cutoffSec || 0);
            const curEl = document.getElementById('tv-hist-clear-overlay');
            if (curEl && curEl.getAttribute('data-mode') === 'trade_replay' && curEl.__tvReplayCtx === ctx) {
                const badgeEl = curEl.querySelector('.tv-hist-rp-badge');
                if (badgeEl) {
                    badgeEl.textContent = completed ? 'PAUSED AT EXIT' : 'REPLAY';
                    badgeEl.style.background = completed ? 'rgba(8,153,129,0.14)' : 'rgba(41,98,255,0.14)';
                    badgeEl.style.color = completed ? '#089981' : theme.accent;
                }
                let doneCnt = 0;
                curEl.querySelectorAll('.tv-hist-ov-leg-chip').forEach((ch) => {
                    const idx = Number(ch.getAttribute('data-leg-idx'));
                    const lg = legs[idx];
                    const triggered = Boolean(lg && lg.sec <= cut);
                    if (triggered) doneCnt++;
                    ch.style.opacity = triggered ? '1' : '0.48';
                    ch.style.borderStyle = triggered ? 'solid' : 'dashed';
                    ch.style.background = triggered
                        ? (theme.isDark ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.06)')
                        : 'transparent';
                });
                const ctrEl = curEl.querySelector('.tv-hist-ov-counter');
                if (ctrEl) ctrEl.textContent = `${doneCnt}/${legs.length}`;
                return;
            }

            this._removeHistoryHighlightOverlay();
            const el = document.createElement('div');
            el.id = 'tv-hist-clear-overlay';
            el.setAttribute('data-mode', 'trade_replay');
            el.__tvReplayCtx = ctx;
            this._histFlowState = {
                legs,
                prevSymbol: ctx.prevSymbol || '',
                prevVisibleRange: ctx.prevVisibleRange || null,
                tradeItem: ctx.item || null,
                snap: ctx.snap || null
            };
            el.style.cssText = `border:1px solid ${theme.border};background:${theme.isDark ? 'rgba(24,28,39,0.94)' : 'rgba(255,255,255,0.95)'};color:${theme.text};`;

            let doneCnt = 0;
            const chipsHtml = legs.map((lg, i) => {
                const triggered = Boolean(lg && lg.sec <= cut);
                if (triggered) doneCnt++;
                const sideCol = lg.side === 'BUY' ? '#089981' : '#f23645';
                return `<button type="button" class="tv-hist-ov-leg-chip" data-leg-idx="${i}" style="border:1px ${triggered ? 'solid' : 'dashed'} ${theme.border};background:${triggered ? (theme.isDark ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.06)') : 'transparent'};color:${theme.text};opacity:${triggered ? '1' : '0.48'};" title="${escHtml(lg.label || '')}"><span style="color:${sideCol};font-weight:800;">${i + 1}</span><span>${escHtml(lg.shortLabel || lg.label || `Pt ${i + 1}`)}</span></button>`;
            }).join('');

            const flowSummary = `${ctx.side || 'BUY'} ${fmtNum(ctx.lots, ctx.qtyDec)}${!ctx.isOpenInventory ? ` · ${fmtSignedMoney(ctx.netProfit, ctx.currencySym || '$')}` : ''}`;
            el.innerHTML = `
                <div class="tv-hist-ov-top">
                    <button type="button" class="tv-bp-btn tv-bp-hist-back-overlay-btn" title="Exit replay and return to previous view" style="height:23px;min-block-size:23px;padding:0 7px;border-radius:6px;border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};font-size:10.5px;font-weight:600;cursor:pointer;flex-shrink:0;">← Back</button>
                    <span class="tv-hist-rp-badge" style="height:20px;padding:0 6px;border-radius:5px;display:inline-flex;align-items:center;font-size:9.5px;font-weight:800;letter-spacing:0.3px;flex-shrink:0;background:${completed ? 'rgba(8,153,129,0.14)' : 'rgba(41,98,255,0.14)'};color:${completed ? '#089981' : theme.accent};">${completed ? 'PAUSED AT EXIT' : 'REPLAY'}</span>
                    <div class="tv-hist-ov-meta">
                        <span class="tv-hist-ov-sym" style="color:${theme.accent};">${escHtml(ctx.displaySymbol || '')}</span>
                        <span class="tv-hist-ov-desc" style="color:${theme.muted};">${escHtml(flowSummary)}</span>
                    </div>
                    <button type="button" class="tv-bp-btn tv-bp-hist-restart-overlay-btn" title="Restart replay before trade entry" style="height:23px;min-block-size:23px;padding:0 7px;border-radius:6px;border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};font-size:10.5px;font-weight:600;cursor:pointer;flex-shrink:0;">${BP_SVG.rotateCcw}<span>Restart</span></button>
                    <button type="button" class="tv-bp-btn tv-bp-hist-clear-overlay-btn" title="Clear trade markers" style="height:23px;min-block-size:23px;padding:0 7px;border-radius:6px;border:1px solid rgba(242,54,69,0.35);background:rgba(242,54,69,0.08);color:#f23645;font-size:10.5px;font-weight:600;cursor:pointer;flex-shrink:0;">${BP_SVG.close}<span>Clear</span></button>
                </div>
                ${legs.length > 0 ? `<div class="tv-hist-ov-legs">${chipsHtml}<span class="tv-hist-ov-counter" style="font-size:10px;color:${theme.muted};flex-shrink:0;padding:0 3px;">${doneCnt}/${legs.length}</span></div>` : ''}
            `;

            const backBtn = el.querySelector('.tv-bp-hist-back-overlay-btn');
            if (backBtn) {
                backBtn.onclick = (e) => {
                    e.stopPropagation();
                    this._revertHistoryChartBack(ctx.brokerKey);
                };
            }
            const restartBtn = el.querySelector('.tv-bp-hist-restart-overlay-btn');
            if (restartBtn) {
                restartBtn.onclick = async (e) => {
                    e.stopPropagation();
                    if (window.TVBarReplay && ctx.startCutSec > 0) {
                        await window.TVBarReplay.jumpToTimestamp(ctx.startCutSec, true, ctx);
                    }
                };
            }
            const clearBtn = el.querySelector('.tv-bp-hist-clear-overlay-btn');
            if (clearBtn) {
                clearBtn.onclick = (e) => {
                    e.stopPropagation();
                    this._removeHistoryHighlightOverlay();
                    try { window.TVBarReplay?.clearTradeReplayContext?.(true); } catch (_) {}
                };
            }
            el.querySelectorAll('.tv-hist-ov-leg-chip').forEach((ch) => {
                ch.onclick = (e) => {
                    e.stopPropagation();
                    const idx = Number(ch.getAttribute('data-leg-idx'));
                    const lg = legs[idx];
                    if (lg && lg.sec > 0 && window.TVBarReplay && window.TVBarReplay.active && lg.sec > Number(window.TVBarReplay.cutoffSec || 0)) {
                        window.FyersAPI?.showToast?.('Upcoming leg — step or press Play to reach this candle live', 'info');
                    }
                };
            });
            document.body.appendChild(el);
            this._histOverlayEl = el;
        }

        _showHistoryHighlightOverlay(symbol, descText, brokerKey, flowMeta = null) {
            this._removeHistoryHighlightOverlay();
            if (typeof document === 'undefined') return;
            const host = document.getElementById('tv_chart_container') || document.body;
            if (!host) return;
            if (flowMeta) {
                this._histFlowState = flowMeta;
            }
            const theme = this.getTheme();
            const pg = window.TVChartPlotGuard;
            const rawLegs = (flowMeta && Array.isArray(flowMeta.legs)) ? flowMeta.legs : [];
            const maxChips = pg?.MAX_CAMPAIGN_LEGS || 60;
            const actRaw = flowMeta && Number.isFinite(Number(flowMeta.activeLegIdx)) ? [Number(flowMeta.activeLegIdx)] : [];
            const legs = rawLegs.length > maxChips ? (pg?.sampleItems ? pg.sampleItems(rawLegs, maxChips, actRaw).items : rawLegs.slice(0, maxChips)) : rawLegs;
            const totalLegs = Math.max(rawLegs.length, Number(flowMeta && flowMeta.totalLegsCount || 0));
            const activeIdx = flowMeta && Number.isFinite(Number(flowMeta.activeLegIdx)) ? Number(flowMeta.activeLegIdx) : -1;
            const el = document.createElement('div');
            el.id = 'tv-hist-clear-overlay';
            el.style.cssText = `border:1px solid ${theme.border};background:${theme.isDark ? 'rgba(24,28,39,0.94)' : 'rgba(255,255,255,0.95)'};color:${theme.text};`;

            const legsRowHtml = legs.length > 0 ? `
                <div class="tv-hist-ov-legs">
                    ${legs.length > 1 ? `<button type="button" class="tv-bp-btn tv-hist-ov-prev" title="Previous plotted point" style="height:22px;min-block-size:22px;padding:0 6px;font-size:10px;background:${theme.bg};color:${theme.text};border-color:${theme.border};">◀</button>` : ''}
                    ${legs.map((lg, i) => {
                        const isAct = i === activeIdx;
                        const sideCol = lg.side === 'BUY' ? '#089981' : '#f23645';
                        return `<button type="button" class="tv-hist-ov-leg-chip" data-leg-idx="${i}" style="border:1px solid ${isAct ? 'transparent' : theme.border};background:${isAct ? (theme.isDark ? theme.accent : '#131722') : (theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)')};color:${isAct ? '#fff' : theme.text};" title="Hover or tap to jump chart to ${escHtml(lg.label || '')}"><span style="color:${isAct ? '#fff' : sideCol};font-weight:800;">${i + 1}</span><span>${escHtml(lg.shortLabel || lg.label || `Pt ${i + 1}`)}</span></button>`;
                    }).join('')}
                    ${legs.length > 1 ? `<button type="button" class="tv-bp-btn tv-hist-ov-next" title="Next plotted point" style="height:22px;min-block-size:22px;padding:0 6px;font-size:10px;background:${theme.bg};color:${theme.text};border-color:${theme.border};">▶</button><span class="tv-hist-ov-counter" style="font-size:10px;color:${theme.muted};flex-shrink:0;padding:0 2px;">${activeIdx >= 0 ? `${activeIdx + 1}/${legs.length}` : `0/${legs.length}`}${totalLegs > legs.length ? ` (${totalLegs} total)` : ''}</span>` : ''}
                </div>
            ` : '';

            el.innerHTML = `
                <div class="tv-hist-ov-top">
                    <button type="button" class="tv-bp-btn tv-bp-hist-back-overlay-btn" title="Back to previous view" style="height:23px;min-block-size:23px;padding:0 7px;border-radius:6px;border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};font-size:10.5px;font-weight:700;cursor:pointer;flex-shrink:0;">← Back</button>
                    <div class="tv-hist-ov-meta">
                        <span class="tv-hist-ov-sym" style="color:${theme.accent};">${escHtml(symbol || '')}</span>
                        <span class="tv-hist-ov-desc" style="color:${theme.muted};">${escHtml(descText || 'Trade Marked')}</span>
                    </div>
                    ${flowMeta && flowMeta.tradeItem && !flowMeta.tradeItem.isPosition ? `<button type="button" class="tv-bp-btn tv-bp-hist-replay-overlay-btn" title="Replay &amp; trade this historical trade live on chart" style="height:23px;min-block-size:23px;padding:0 8px;border-radius:6px;border:1px solid rgba(41,98,255,0.4);background:rgba(41,98,255,0.14);color:${theme.accent};font-size:10.5px;font-weight:700;cursor:pointer;flex-shrink:0;">${BP_SVG.replay}<span>Replay</span></button>` : ''}
                    <button type="button" class="tv-bp-btn tv-bp-hist-clear-overlay-btn" style="height:23px;min-block-size:23px;padding:0 7px;border-radius:6px;border:1px solid rgba(242,54,69,0.4);background:rgba(242,54,69,0.12);color:#f23645;font-size:10.5px;font-weight:700;cursor:pointer;flex-shrink:0;">${BP_SVG.close}<span>Clear</span></button>
                </div>
                ${legsRowHtml}
            `;
            const backBtn = el.querySelector('.tv-bp-hist-back-overlay-btn');
            if (backBtn) {
                backBtn.onclick = (e) => {
                    e.stopPropagation();
                    this._revertHistoryChartBack(brokerKey);
                };
            }
            const replayOvBtn = el.querySelector('.tv-bp-hist-replay-overlay-btn');
            if (replayOvBtn && flowMeta && flowMeta.tradeItem) {
                replayOvBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.replayHistoricalTrade(flowMeta.tradeItem, flowMeta.snap || this.getBrokerSnapshot(brokerKey), null);
                };
            }
            const clearBtn = el.querySelector('.tv-bp-hist-clear-overlay-btn');
            if (clearBtn) {
                clearBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.clearHistoryChartHighlight();
                    this.renderOrPatch(brokerKey || this.activeBroker || 'mt5', true);
                };
            }
            let hoverTimer = null;
            el.querySelectorAll('.tv-hist-ov-leg-chip').forEach((ch) => {
                const idxVal = Number(ch.getAttribute('data-leg-idx'));
                ch.onmouseenter = () => {
                    if (hoverTimer) clearTimeout(hoverTimer);
                    hoverTimer = setTimeout(() => this._focusCampaignLegOnChart(idxVal), 55);
                };
                ch.onmouseleave = () => {
                    if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
                };
                ch.onclick = (e) => {
                    e.stopPropagation();
                    if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
                    this._focusCampaignLegOnChart(idxVal);
                };
            });
            const prevBtn = el.querySelector('.tv-hist-ov-prev');
            if (prevBtn && legs.length > 1) {
                prevBtn.onclick = (e) => {
                    e.stopPropagation();
                    const cur = this._histFlowState ? Number(this._histFlowState.activeLegIdx) : -1;
                    const nextIdx = cur <= 0 ? (legs.length - 1) : (cur - 1);
                    this._focusCampaignLegOnChart(nextIdx);
                };
            }
            const nextBtn = el.querySelector('.tv-hist-ov-next');
            if (nextBtn && legs.length > 1) {
                nextBtn.onclick = (e) => {
                    e.stopPropagation();
                    const cur = this._histFlowState ? Number(this._histFlowState.activeLegIdx) : -1;
                    const nextIdx = (cur < 0 || cur >= legs.length - 1) ? 0 : (cur + 1);
                    this._focusCampaignLegOnChart(nextIdx);
                };
            }
            document.body.appendChild(el);
            this._histOverlayEl = el;
            window.TVTradeMarkNav?.attach?.(el, flowMeta, brokerKey);
        }

        clearHistoryChartHighlight(keepJumpWin = false) {
            this._histJumpGen = (this._histJumpGen || 0) + 1;
            this._removeHistoryHighlightOverlay();
            this._clearHistoryFocusMarkers();
            this._histFlowState = null;
            if (!keepJumpWin && window._tvHistJumpWindow?.active) {
                try { window.TVHistJumpWindow?.clear?.(window.tvWidget?.activeChart?.(), { restoreRange: false }); } catch (_) {}
            }
            if (!this._histChartHighlightIds || !this._histChartHighlightIds.length) return;
            try {
                const chart = window.tvWidget && window.tvWidget.activeChart && window.tvWidget.activeChart();
                if (chart && typeof chart.removeEntity === 'function') {
                    for (const id of this._histChartHighlightIds) {
                        try { chart.removeEntity(id, { disableUndo: true }); } catch (_) {}
                    }
                }
            } catch (_) {}
            this._histChartHighlightIds = [];
        }

        _captureChartZoomSnapshot(chart) {
            const snap = { spanSec: 0, barSpacing: 0, visBars: 0 };
            if (!chart) return snap;
            try {
                if (typeof chart.getVisibleRange === 'function') {
                    const vr = chart.getVisibleRange();
                    if (vr && Number(vr.to) > Number(vr.from)) {
                        snap.spanSec = Number(vr.to) - Number(vr.from);
                    }
                }
            } catch (_) {}
            try {
                const cw = chart._chartWidget;
                const mWrap = cw && typeof cw.model === 'function' ? cw.model() : (typeof chart.model === 'function' ? chart.model() : null);
                const model = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
                const ts = model && typeof model.timeScale === 'function' ? model.timeScale() : null;
                if (ts) {
                    if (typeof ts.barSpacing === 'function') {
                        const bs = Number(ts.barSpacing());
                        if (Number.isFinite(bs) && bs > 0) snap.barSpacing = bs;
                    }
                    if (typeof ts.visibleBarsStrictRange === 'function') {
                        const vbr = ts.visibleBarsStrictRange();
                        if (vbr && typeof vbr.firstBar === 'function' && typeof vbr.lastBar === 'function') {
                            const cnt = Number(vbr.lastBar()) - Number(vbr.firstBar());
                            if (cnt > 2) snap.visBars = Math.round(cnt);
                        }
                    }
                }
            } catch (_) {}
            return snap;
        }

        _getChartResolutionSec(chart) {
            try {
                const res = chart && typeof chart.resolution === 'function' ? String(chart.resolution()) : '5';
                if (window.StrategyEngine && typeof window.StrategyEngine.getResolutionInSeconds === 'function') {
                    return window.StrategyEngine.getResolutionInSeconds(res) || 300;
                }
                const upper = res.toUpperCase();
                if (upper.endsWith('D')) return (parseInt(upper, 10) || 1) * 86400;
                if (upper.endsWith('W')) return (parseInt(upper, 10) || 1) * 604800;
                const mins = parseInt(upper, 10);
                if (Number.isFinite(mins) && mins > 0) return mins * 60;
            } catch (_) {}
            return 300;
        }

        _notifyChartJumpError(msg, type = 'warning') {
            const txt = String(msg || 'Chart data unavailable for this symbol');
            try {
                if (window.TVNotify && typeof window.TVNotify.show === 'function') {
                    window.TVNotify.show({ id: 'tv-chart-jump-notice', type, icon: type === 'error' ? '✕' : '⚠', durationMs: 5500, message: txt });
                } else if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                    window.FyersAPI.showToast(txt, type);
                } else if (window.TradeUIInstance && typeof window.TradeUIInstance.logActivity === 'function') {
                    window.TradeUIInstance.logActivity('Chart Navigation', txt);
                }
            } catch (_) {}
        }

        async _verifyAndPreloadTradeChartData({ targetSym, brokerKey, chart, resStr, tMinSec, tMaxSec, isExpiredHint = false, symAlreadyMatches = false }) {
            const clean = cleanSymName(targetSym).replace(/[^A-Z0-9]/g, '');
            const rawSym = cleanSymName(targetSym);
            const upperFull = String(targetSym || '').trim().toUpperCase();
            const isFyersSym = brokerKey === 'fyers' || /^(NSE|BSE|MCX):/i.test(targetSym);

            let genKey = `${clean}_${resStr}`;
            const candidateKeys = new Set([genKey, `${rawSym}_${resStr}`, `${upperFull}_${resStr}`]);
            if (isFyersSym) {
                candidateKeys.add(`${upperFull.replace(/:/g, '_')}_${resStr}`);
            } else if (window.MT5API) {
                const acc = typeof window.MT5API.getActiveAccount === 'function' ? window.MT5API.getActiveAccount() : null;
                const accId = (acc && acc.id) ? acc.id : 'default';
                genKey = `MT5_${accId}_${clean}_${resStr}`;
                candidateKeys.add(genKey);
            }

            const cacheCoversOrHasBars = (bars) => {
                if (!Array.isArray(bars) || bars.length === 0) return false;
                if (!(tMinSec > 0)) return true;
                const firstMs = Number(bars[0] && bars[0].time || 0);
                const lastMs = Number(bars[bars.length - 1] && bars[bars.length - 1].time || 0);
                const padMs = 7 * 86400 * 1000;
                return (firstMs <= (tMaxSec * 1000 + padMs) && lastMs >= (tMinSec * 1000 - padMs)) || !isExpiredHint;
            };

            const seedPreloadedBars = (bars, source) => {
                if (!Array.isArray(bars) || !bars.length) return;
                const dedup = new Map();
                for (const b of bars) {
                    if (b && Number(b.time) > 0 && Number.isFinite(Number(b.close))) dedup.set(Number(b.time), b);
                }
                const sorted = Array.from(dedup.values()).sort((a, b) => Number(a.time) - Number(b.time));
                if (!sorted.length) return;
                if (!window._barsCache) window._barsCache = {};
                if (!window._tvPreloadedBarsMeta) window._tvPreloadedBarsMeta = {};
                const cur = window._barsCache[genKey] || [];
                const mergedMap = new Map();
                for (const b of cur) { if (b && Number(b.time) > 0) mergedMap.set(Number(b.time), b); }
                for (const b of sorted) mergedMap.set(Number(b.time), b);
                const mergedSorted = Array.from(mergedMap.values()).sort((a, b) => Number(a.time) - Number(b.time));
                const pg = window.TVChartPlotGuard;
                window._barsCache[genKey] = pg?.trimBarsCache ? pg.trimBarsCache(mergedSorted, pg.MAX_CACHE_BARS, tMinSec > 0 ? tMinSec * 1000 : 0) : mergedSorted.slice(-25000);
                window._tvPreloadedBarsMeta[genKey] = { verifiedAt: Date.now(), symbol: targetSym, source };
            };

            // 1. Check active chart loaded bars if symbol is already active
            if (symAlreadyMatches && chart) {
                try {
                    const cw = chart._chartWidget;
                    const mWrap = cw && typeof cw.model === 'function' ? cw.model() : (typeof chart.model === 'function' ? chart.model() : null);
                    const model = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
                    const ms = model && typeof model.mainSeries === 'function' ? model.mainSeries() : null;
                    const barsObj = ms && typeof ms.bars === 'function' ? ms.bars() : null;
                    const items = barsObj && (typeof barsObj.items === 'function' ? barsObj.items() : (Array.isArray(barsObj._items) ? barsObj._items : null));
                    if (Array.isArray(items) && items.length > 0) {
                        const toSecLocal = (b) => {
                            const rawT = b && (b.time != null ? b.time : (Array.isArray(b.value) ? b.value[0] : 0));
                            const n = Number(rawT || 0);
                            return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
                        };
                        const fSec = toSecLocal(items[0]);
                        const lSec = toSecLocal(items[items.length - 1]);
                        if (!(tMinSec > 0) || (fSec <= tMaxSec + 7 * 86400 && lSec >= tMinSec - 7 * 86400)) {
                            return { ok: true, source: 'chart' };
                        }
                    }
                } catch (_) {}
            }

            // 2. Check local in-memory window._barsCache
            if (window._barsCache) {
                for (const k of candidateKeys) {
                    const bList = window._barsCache[k];
                    if (cacheCoversOrHasBars(bList)) {
                        seedPreloadedBars(bList, 'barsCache');
                        return { ok: true, source: 'barsCache' };
                    }
                }
            }

            // 3. Check local DuckDB / Parquet files via Datafeed
            const nowSec = Math.floor(Date.now() / 1000);
            const exchGuess = isFyersSym
                ? (targetSym.includes(':') ? targetSym.split(':')[0].toUpperCase() : 'NSE')
                : 'MT5';
            const rawFromSec = tMinSec > 0 ? Math.max(0, tMinSec - 5 * 86400) : (nowSec - 30 * 86400);
            const rawToSec = Math.min(nowSec, Math.max((tMaxSec > 0 ? tMaxSec : nowSec) + 5 * 86400, rawFromSec + 10 * 86400));
            const pgPre = window.TVChartPlotGuard;
            const preloadWin = pgPre?.clampPreloadWindow ? pgPre.clampPreloadWindow(rawFromSec, rawToSec, resStr, nowSec) : { from: rawFromSec, to: rawToSec };
            const baseFromSec = preloadWin.from, baseToSec = preloadWin.to;
            if (window.Datafeed && typeof window.Datafeed.resolveParquetFiles === 'function') {
                try {
                    const symInfoMock = { name: targetSym, ticker: targetSym, exchange: exchGuess };
                    const pFiles = await window.Datafeed.resolveParquetFiles(symInfoMock, resStr, baseFromSec, baseToSec);
                    if (Array.isArray(pFiles) && pFiles.length > 0) {
                        return { ok: true, source: 'parquet' };
                    }
                } catch (_) {}
            }

            // 4. Check FYERS IndexedDB history store locally before touching network
            if (isFyersSym && window.FyersAPI && window.FyersAPI.dbPromise) {
                try {
                    const db = await window.FyersAPI.dbPromise;
                    const prefix = `${targetSym}_${resStr}_`;
                    const idbBars = await new Promise((resolve) => {
                        const tx = db.transaction('history', 'readonly');
                        const req = tx.objectStore('history').getAll();
                        req.onsuccess = () => {
                            const rows = Array.isArray(req.result) ? req.result : [];
                            const hit = rows.find((r) => r && typeof r.cacheKey === 'string' && r.cacheKey.startsWith(prefix) && Array.isArray(r.data) && r.data.length > 0 && cacheCoversOrHasBars(r.data));
                            resolve(hit ? hit.data : null);
                        };
                        req.onerror = () => resolve(null);
                    });
                    if (Array.isArray(idbBars) && idbBars.length > 0) {
                        seedPreloadedBars(idbBars, 'idb');
                        return { ok: true, source: 'idb' };
                    }
                } catch (_) {}
            }

            // 5. Single API verification call (cached straight into window._barsCache so TV Datafeed doesn't refetch)
                if (isFyersSym) {
                if (!window.FyersAPI || (!window.FyersAPI.token && !window.FyersAPI.hasWebuiHistoryAuth?.()) || (typeof window.FyersAPI.getDeepHistory !== 'function' && typeof window.FyersAPI.getHistory !== 'function')) {
                    return { ok: false, reason: `No local chart data for ${targetSym} (FYERS API is not connected).` };
                }
                const isIntraday = /^\d+$/.test(String(resStr));
                const maxSpanSec = isIntraday ? (85 * 86400) : (350 * 86400);
                const spanTo = Math.min(nowSec, (nowSec - baseFromSec) <= maxSpanSec ? nowSec : baseToSec);
                const spanFrom = Math.max(0, Math.min(baseFromSec, spanTo - 5 * 86400));
                let lastErr = '';
                try {
                    if (typeof window.FyersAPI._ensureBarHistoryHooks === 'function') await window.FyersAPI._ensureBarHistoryHooks();
                    const res = typeof window.FyersAPI.getDeepHistory === 'function'
                        ? await window.FyersAPI.getDeepHistory(targetSym, resStr, spanFrom, spanTo)
                        : { data: await window.FyersAPI.getHistory(targetSym, resStr, spanFrom, spanTo) };
                    const bars = Array.isArray(res) ? res : (res && Array.isArray(res.data) ? res.data : []);
                    if (bars.length > 0) {
                        seedPreloadedBars(bars, 'fyers_api');
                        return { ok: true, source: 'fyers_api' };
                    }
                    if (res && res.errorMsg) lastErr = res.errorMsg;
                } catch (_) {}
                const looksOptOrFut = isExpiredHint || /\d{2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|[1-9OND]\d{2})\d*(CE|PE|FUT)$/i.test(rawSym);
                return {
                    ok: false,
                    reason: (looksOptOrFut && !window.FyersAPI.token)
                        ? `Chart data not available for ${targetSym} — expired F&O endpoint requires an active FYERS API Access Token.`
                        : (lastErr
                            ? `No historical chart data for ${targetSym}: ${lastErr}`
                            : `No historical chart data found for ${targetSym} on local cache or FYERS API.`)
                };
            }

            if (window.MT5API && window.MT5API.isConnected && typeof window.MT5API.fetchBars === 'function') {
                const acc = typeof window.MT5API.getActiveAccount === 'function' ? window.MT5API.getActiveAccount() : null;
                const accId = (acc && acc.id) ? acc.id : 'default';
                try {
                    const bars = await window.MT5API.fetchBars(rawSym, resStr, baseFromSec, baseToSec, 400, accId);
                    if (Array.isArray(bars) && bars.length > 0) {
                        seedPreloadedBars(bars, 'mt5_api');
                        return { ok: true, source: 'mt5_api' };
                    }
                } catch (_) {}
            }
            return { ok: false, reason: `Chart data unavailable for ${targetSym} locally and broker bridge returned no bars.` };
        }

        async jumpChartToTrade(item, isPaired, snap, specificLeg = null) {
            if (!item || item.kind === 'balance' || item.kind === 'ledger') return;
            if (window.TVPropAudit && typeof window.TVPropAudit.isBalanceOrLedgerDeal === 'function' && window.TVPropAudit.isBalanceOrLedgerDeal(item)) {
                return;
            }
            if (this._chartJumpInFlight) return;
            const targetItem = specificLeg || item;
            const hasFullFlowWithLeg = Boolean(specificLeg && isPaired && item.kind === 'trade');
            const jumpIsPaired = Boolean(isPaired && (!specificLeg || hasFullFlowWithLeg));
            const widget = window.tvWidget;
            const chart = widget && typeof widget.activeChart === 'function' ? widget.activeChart() : null;
            if (!chart) return;

            const toSec = (v) => {
                const n = Number(v || 0);
                if (!n) return 0;
                return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
            };
            const flowItem = hasFullFlowWithLeg ? item : targetItem;
            const rawCloseMs = Number(flowItem.closeTime || flowItem.lastFillTime || flowItem.time || 0);
            const closeSec = toSec(rawCloseMs);
            const openSecRaw = toSec(flowItem.openTime || 0);
            const legFocusSec = specificLeg ? toSec(specificLeg.time || specificLeg.updatedAtMs || specificLeg.closeTime || specificLeg.openTime || 0) : 0;
            const primarySec = openSecRaw || closeSec || legFocusSec;
            if (!(primarySec > 0)) return;
            const ordLegsForJump = (jumpIsPaired && item.isCampaign) ? this.getCampaignOrderLegs(item) : [];
            const hasMultiLegs = Boolean(ordLegsForJump.length > 1);
            const hasPairedExit = Boolean(jumpIsPaired && item.kind === 'trade' && ((openSecRaw > 0 && closeSec > 0 && Number(item.open_price) > 0 && Number(item.close_price) > 0) || hasMultiLegs));
            const openSec = hasPairedExit ? (openSecRaw || primarySec) : (closeSec || primarySec);
            const effCloseSec = hasPairedExit ? (closeSec || openSec) : (closeSec || primarySec);
            let checkMinSec = Math.min(openSec, effCloseSec);
            let checkMaxSec = Math.max(openSec, effCloseSec);
            if (ordLegsForJump.length > 0) {
                for (const lg of ordLegsForJump) {
                    const s = toSec(lg.time || lg.updatedAtMs || 0);
                    if (s > 0) {
                        checkMinSec = Math.min(checkMinSec, s);
                        checkMaxSec = Math.max(checkMaxSec, s);
                    }
                }
            }

            const brokerKey = (snap && snap.brokerKey) || this.activeBroker || 'mt5';
            const rawFull = String(targetItem.rawSymbol || item.rawSymbol || targetItem.symbol || item.symbol || '').trim();
            const rawSym = cleanSymName(rawFull);
            const curFull = String(typeof chart.symbol === 'function' ? chart.symbol() : '').trim();
            const curChartSym = cleanSymName(curFull);
            const isIndianSym = brokerKey === 'fyers' || /^(NSE|BSE|MCX):/i.test(rawFull) || (!rawFull.includes(':') && window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function' && window.TradingEngine.getMarketType(rawFull) === 'indian');
            const symAlreadyMatches = (isIndianSym || rawFull.includes(':'))
                ? (rawFull && (rawFull.toUpperCase() === curFull.toUpperCase() || cleanSymName(rawFull) === curChartSym))
                : (rawSym && rawSym === curChartSym);
            const exch = (window.MT5API && typeof window.MT5API.getCleanBrokerExchange === 'function')
                ? window.MT5API.getCleanBrokerExchange(snap ? snap.targetAccount : null)
                : 'MT5';
            const targetSym = rawFull.includes(':')
                ? rawFull
                : (isIndianSym ? `NSE:${rawSym}` : (exch ? `${exch}:${rawSym}` : rawSym));
            const resStr = typeof chart.resolution === 'function' ? String(chart.resolution()) : '5';

            this._chartJumpInFlight = true;
            let verifyRes = { ok: true };
            try {
                verifyRes = await this._verifyAndPreloadTradeChartData({
                    targetSym: targetSym || rawFull,
                    brokerKey: isIndianSym ? 'fyers' : brokerKey,
                    chart,
                    resStr,
                    tMinSec: checkMinSec,
                    tMaxSec: checkMaxSec,
                    isExpiredHint: Boolean(item.isExpiredContract),
                    symAlreadyMatches
                });
            } finally {
                this._chartJumpInFlight = false;
            }
            if (!verifyRes || !verifyRes.ok) {
                this._notifyChartJumpError((verifyRes && verifyRes.reason) || `Historical chart data unavailable for ${targetSym || rawFull}`, 'warning');
                return;
            }

            let prevVisRange = null;
            try {
                if (typeof chart.getVisibleRange === 'function') prevVisRange = chart.getVisibleRange();
            } catch (_) {}

            const prevOrigin = window.TVHistJumpWindow?.getSavedOrigin?.();
            if (!prevOrigin && window.TVBottomDock?.minimizeForChartJump) window.TVBottomDock.minimizeForChartJump({ prevSymbol: curFull, prevVisibleRange: prevVisRange });
            const keepOriginSym = prevOrigin?.prevSymbol || curFull;
            const keepOriginRange = prevOrigin?.prevVisibleRange || prevVisRange;

            this.clearHistoryChartHighlight(true);
            const preZoom = this._captureChartZoomSnapshot(chart);
            const jumpGen = this._histJumpGen;

            const performJumpAndDraw = async () => {
                if (this._histJumpGen !== jumpGen) return;
                const activeChart = widget && typeof widget.activeChart === 'function' ? widget.activeChart() : chart;
                if (!activeChart) return;
                const resSec = this._getChartResolutionSec(activeChart);
                const curZoom = this._captureChartZoomSnapshot(activeChart);
                const pg = window.TVChartPlotGuard;
                const rawAnchorSpanSec = (curZoom.spanSec > 0 ? curZoom.spanSec : (preZoom.spanSec > 0 ? preZoom.spanSec : resSec * 120));
                const anchorSpanSec = pg?.clampVisibleSpanSec ? pg.clampVisibleSpanSec(rawAnchorSpanSec, resSec) : rawAnchorSpanSec;
                const targetBarSpacing = preZoom.barSpacing > 0 ? preZoom.barSpacing : curZoom.barSpacing;
                const targetVisBars = preZoom.visBars > 0 ? preZoom.visBars : curZoom.visBars;

                const legFocusPx = specificLeg ? Number(specificLeg.tradePrice || specificLeg.price || specificLeg.close_price || 0) : 0;
                const legFocusSide = specificLeg ? String(specificLeg.type || (Number(specificLeg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase() : '';
                const legFocusQty = specificLeg ? Number(specificLeg.tradedQty ?? specificLeg.lots ?? specificLeg.volume ?? 0) : 0;
                const tMin = checkMinSec;
                const tMax = checkMaxSec;
                const anchorFocusSec = legFocusSec > 0 ? legFocusSec : tMin;
                const hj = window.TVHistJumpWindow;
                if (hj?.planTransition) {
                    const act = hj.planTransition(activeChart, anchorFocusSec, resSec, resStr);
                    if (act === 'exit_to_live') { hj.clear(activeChart, { restoreRange: false }); await new Promise((r) => setTimeout(r, 350)); }
                    else if (act === 'enter' || act === 'switch') {
                        const resWin = await hj.activate(activeChart, { targetSym: targetSym || rawFull, brokerKey: isIndianSym ? 'fyers' : brokerKey, resStr, resSec, focusSec: anchorFocusSec, snap, prevSymbol: keepOriginSym, prevVisibleRange: keepOriginRange });
                        if (this._histJumpGen !== jumpGen) return;
                        if (!resWin?.ok) { this._notifyChartJumpError(resWin?.reason || `Historical data unavailable for ${targetSym || rawFull}`, 'warning'); return; }
                    }
                }
                const inHistWin = Boolean(window._tvHistJumpWindow?.active);

                let drawn = false;
                const drawShapes = () => {
                    if (drawn || this._histJumpGen !== jumpGen) return;
                    drawn = true;
                    // If real bar data loaded around tMin with overnight gaps that skewed barSpacing, align bar count cleanly without zooming
                    try {
                        if (targetBarSpacing > 0 && targetVisBars > 8) {
                            const cw = activeChart._chartWidget;
                            const mWrap = cw && typeof cw.model === 'function' ? cw.model() : null;
                            const model = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
                            const ms = model && typeof model.mainSeries === 'function' ? model.mainSeries() : null;
                            const ts = model && typeof model.timeScale === 'function' ? model.timeScale() : null;
                            const bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
                            const items = bars && (typeof bars.items === 'function' ? bars.items() : (Array.isArray(bars._items) ? bars._items : null));
                            if (ts && items && items.length > 10 && typeof ts.barSpacing === 'function' && Math.abs(ts.barSpacing() - targetBarSpacing) > 0.35) {
                                const getBarSec = (b) => {
                                    const rawT = b && (b.time != null ? b.time : (Array.isArray(b.value) ? b.value[0] : 0));
                                    return toSec(rawT);
                                };
                                let lo = 0, hi = items.length - 1, matchIdx = -1;
                                while (lo <= hi) {
                                    const mid = (lo + hi) >> 1;
                                    const bt = getBarSec(items[mid]);
                                    if (bt <= anchorFocusSec) { matchIdx = mid; lo = mid + 1; } else { hi = mid - 1; }
                                }
                                if (matchIdx >= 0 && typeof ts.setBarSpacing === 'function') {
                                    const lastIdx = items.length - 1;
                                    const leftOffsetBars = Math.max(4, Math.floor(targetVisBars * 0.22));
                                    const desiredRightIdx = matchIdx + (targetVisBars - leftOffsetBars);
                                    const rightOffset = desiredRightIdx - lastIdx;
                                    ts.setBarSpacing(targetBarSpacing);
                                    if (typeof ts.setRightOffset === 'function') ts.setRightOffset(rightOffset);
                                }
                            }
                        }
                    } catch (_) {}

                    const sym = snap ? snap.currencySym : '$';
                    const pxDec = brokerKey === 'fyers' ? 2 : 3;
                    const qtyDec = brokerKey === 'fyers' ? 0 : 2;
                    const shapeJobs = [];
                    const trackShape = (pr) => {
                        shapeJobs.push(Promise.resolve(pr).then((id) => {
                            if (!id) return;
                            if (this._histJumpGen !== jumpGen) {
                                try { activeChart.removeEntity(id, { disableUndo: true }); } catch (_) {}
                                return;
                            }
                            this._histChartHighlightIds.push(id);
                        }).catch(() => {}));
                    };
                    if (!hasPairedExit) {
                        const px = Number(targetItem.close_price || targetItem.tradePrice || targetItem.tradedPrice || targetItem.price || targetItem.open_price || 0);
                        const qVal = Number(targetItem.tradedQty ?? targetItem.lots ?? targetItem.volume ?? 0);
                        const sideRaw = String(targetItem.type || (Number(targetItem.side) === 1 ? 'BUY' : (Number(targetItem.side) === -1 ? 'SELL' : ''))).toUpperCase();
                        const isBuy = sideRaw.includes('BUY');
                        const col = isBuy ? '#089981' : '#f23645';
                        const idNum = targetItem.ticket || targetItem.tradeNumber || targetItem.id_fyers || targetItem.id || '';
                        const qPart = qVal > 0 ? ` ${brokerKey === 'fyers' && window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyInline(targetItem, snap && snap.positions, qtyDec, true) : fmtNum(qVal, qtyDec)}` : '';
                        const fillSec = closeSec || primarySec;
                        const singleLeg = [{ sec: fillSec, px, side: isBuy ? 'BUY' : 'SELL', qty: qVal, label: `${sideRaw}${qPart} @ ${px > 0 ? fmtNum(px, pxDec) : '—'}`, shortLabel: `${sideRaw}${qPart} @ ${px > 0 ? fmtNum(px, pxDec) : '—'}` }];
                        if (typeof activeChart.createShape === 'function') {
                            trackShape(activeChart.createShape({ time: fillSec }, {
                                shape: 'vertical_line',
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { linecolor: col, linewidth: 2, linestyle: 1 }
                            }));
                            if (px > 0) {
                                trackShape(activeChart.createShape({ time: fillSec, price: px }, {
                                    shape: isBuy ? 'arrow_up' : 'arrow_down',
                                    text: `#${idNum} ${sideRaw}${qPart}${targetItem.isOpenInventory ? ' (OPEN)' : ''} @ ${fmtNum(px, pxDec)}`,
                                    lock: true,
                                    disableSelection: true,
                                    disableSave: true,
                                    disableUndo: true,
                                    overrides: { color: col, arrowColor: col, fontsize: 11, bold: true }
                                }));
                            }
                        }
                        this._showHistoryHighlightOverlay(targetItem.symbol || item.symbol, `${sideRaw}${qPart} @ ${px > 0 ? fmtNum(px, pxDec) : '—'}`, brokerKey, {
                            legs: singleLeg,
                            activeLegIdx: 0,
                            chart: activeChart,
                            anchorSpanSec,
                            pxDec,
                            qtyDec,
                            prevSymbol: curFull,
                            prevVisibleRange: prevVisRange,
                            tradeItem: item,
                            snap
                        });
                        Promise.allSettled(shapeJobs).then(() => this.renderOrPatch(brokerKey, true));
                        return;
                    }

                    // Paired trade / campaign: draw native TradingView indicator background shading + boundary lines + Buy/Sell qty arrows
                    const net = Number(item.profit || 0);
                    const isWin = item.isOpenInventory ? true : (net >= 0);
                    const tlCol = item.isOpenInventory ? '#2962ff' : (isWin ? '#089981' : '#f23645');
                    const pOpen = Number(item.open_price || item.close_price || 0);
                    const pClose = Number(item.close_price || item.open_price || 0);
                    const baseOpts = { lock: true, disableSelection: true, disableSave: true, disableUndo: true };
                    const halfPad = tMax === tMin ? Math.max(30, Math.floor(resSec * 0.6)) : 0;
                    const plotWin = pg?.clampPlotWindow ? pg.clampPlotWindow(tMin, tMax, resSec, anchorFocusSec, { halfPad }) : { from: tMin - halfPad, to: tMax + halfPad, clamped: false };
                    const boxFrom = plotWin.from, boxTo = plotWin.to;
                    if (typeof activeChart.createStudy === 'function') {
                        try {
                            trackShape(activeChart.createStudy('Trade Flow Highlight', true, false, { from_sec: boxFrom, to_sec: boxTo, color_idx: item.isOpenInventory ? 2 : (isWin ? 0 : 1), res_sec: resSec }, null, { disableUndo: true }));
                        } catch (_) {}
                    }
                    if (typeof activeChart.createMultipointShape === 'function') {
                        if (!item.isOpenInventory && pOpen > 0 && pClose > 0) {
                            const dT = Math.max(1, effCloseSec - openSec);
                            const lineFrom = Math.max(openSec, boxFrom), lineTo = Math.min(effCloseSec, boxTo);
                            if (lineTo > lineFrom) {
                                const pxFrom = pOpen + (pClose - pOpen) * ((lineFrom - openSec) / dT);
                                const pxTo = pOpen + (pClose - pOpen) * ((lineTo - openSec) / dT);
                                trackShape(activeChart.createMultipointShape([{ time: lineFrom, price: pxFrom }, { time: lineTo, price: pxTo }], { shape: 'trend_line', ...baseOpts, overrides: { linecolor: tlCol, linewidth: 2, linestyle: 2 } }));
                            }
                        }
                        if (Number(item.sl) > 0) trackShape(activeChart.createMultipointShape([{ time: boxFrom, price: Number(item.sl) }, { time: boxTo, price: Number(item.sl) }], { shape: 'trend_line', ...baseOpts, overrides: { linecolor: '#f23645', linewidth: 1, linestyle: 2 } }));
                        if (Number(item.tp) > 0) trackShape(activeChart.createMultipointShape([{ time: boxFrom, price: Number(item.tp) }, { time: boxTo, price: Number(item.tp) }], { shape: 'trend_line', ...baseOpts, overrides: { linecolor: '#089981', linewidth: 1, linestyle: 2 } }));
                    }
                    const plottedPoints = [];
                    let totalLegsCount = 0;
                    if (typeof activeChart.createShape === 'function') {
                        if (tMin >= boxFrom && tMin <= boxTo) trackShape(activeChart.createShape({ time: tMin }, { shape: 'vertical_line', ...baseOpts, overrides: { linecolor: '#2962ff', linewidth: 1, linestyle: 2 } }));
                        if (tMax > tMin && tMax >= boxFrom && tMax <= boxTo) trackShape(activeChart.createShape({ time: tMax }, { shape: 'vertical_line', ...baseOpts, overrides: { linecolor: tlCol, linewidth: 1, linestyle: 2 } }));

                        const dur = (window.TVPropAudit && typeof window.TVPropAudit.fmtDuration === 'function') ? window.TVPropAudit.fmtDuration(item.durationMs) : '';
                        const campOrderLegs = item.isCampaign ? this.getCampaignOrderLegs(item) : [];
                        if (item.isCampaign && campOrderLegs.length > 0) {
                            const initSide = String(item.type || 'BUY').toUpperCase();
                            const clustered = [];
                            const clusterMap = new Map();
                            for (const lg of campOrderLegs) {
                                const lSec = toSec(lg.time || lg.updatedAtMs || 0) || primarySec;
                                const lSide = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                                const lPx = Number(lg.tradePrice || lg.price || lg.close_price || 0);
                                const lQty = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                                if (!(lPx > 0) || !(lSec > 0)) continue;
                                const ck = `${lSec}_${lSide}_${lPx}`;
                                let grp = clusterMap.get(ck);
                                if (!grp) { grp = { sec: lSec, side: lSide, px: lPx, qty: 0 }; clusterMap.set(ck, grp); clustered.push(grp); }
                                grp.qty += lQty;
                            }
                            totalLegsCount = clustered.length;
                            const lastExitIdx = clustered.map((g, i) => g.side !== initSide ? i : -1).filter((i) => i >= 0).pop();
                            const mustKeep = lastExitIdx >= 0 ? [lastExitIdx] : [];
                            if (legFocusSec > 0) { const fIdx = clustered.findIndex((g) => Math.abs(g.sec - legFocusSec) <= 60); if (fIdx >= 0) mustKeep.push(fIdx); }
                            const maxCamp = pg?.MAX_CAMPAIGN_LEGS || 60;
                            const sampled = pg?.sampleItems ? pg.sampleItems(clustered, maxCamp, mustKeep) : { items: clustered.slice(0, maxCamp), indices: clustered.slice(0, maxCamp).map((_, i) => i) };
                            sampled.items.forEach((g, sIdx) => {
                                const cIdx = sampled.indices[sIdx];
                                const isEntryLeg = g.side === initSide, isFinalExit = !item.isOpenInventory && cIdx === lastExitIdx;
                                const prefix = isEntryLeg ? (cIdx === 0 ? 'IN' : 'ADD') : (isFinalExit ? 'OUT' : 'PARTIAL');
                                const suffix = isFinalExit ? ` (${fmtSignedMoney(net, sym)}${dur ? `, ${dur}` : ''})` : '';
                                const lbl = `${prefix} ${g.side} ${fmtNum(g.qty, qtyDec)} @ ${fmtNum(g.px, pxDec)}${suffix}`;
                                const shortLabel = `${prefix} ${g.side} ${brokerKey === 'fyers' && window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyInline({ ...item, tradedQty: g.qty, lots: g.qty }, snap && snap.positions, qtyDec, true) : fmtNum(g.qty, qtyDec)} @ ${fmtNum(g.px, pxDec)}`;
                                plottedPoints.push({ sec: g.sec, side: g.side, px: g.px, qty: g.qty, label: lbl, shortLabel });
                                if (g.sec < boxFrom || g.sec > boxTo) return;
                                const col = g.side === 'BUY' ? '#089981' : '#f23645';
                                trackShape(activeChart.createShape({ time: g.sec, price: g.px }, { shape: g.side === 'BUY' ? 'arrow_up' : 'arrow_down', text: lbl, ...baseOpts, overrides: { color: col, arrowColor: col, fontsize: 11, bold: true } }));
                            });
                        } else {
                            const isBuy = String(item.type || '').toUpperCase() === 'BUY', exitSide = isBuy ? 'SELL' : 'BUY';
                            if (pOpen > 0) {
                                const inLbl = `IN ${item.type} ${fmtNum(item.lots, qtyDec)} @ ${fmtNum(pOpen, pxDec)}`;
                                plottedPoints.push({ sec: openSec, side: isBuy ? 'BUY' : 'SELL', px: pOpen, qty: Number(item.lots || 0), label: inLbl, shortLabel: inLbl });
                                if (openSec >= boxFrom && openSec <= boxTo) trackShape(activeChart.createShape({ time: openSec, price: pOpen }, { shape: isBuy ? 'arrow_up' : 'arrow_down', text: inLbl, ...baseOpts, overrides: { color: isBuy ? '#089981' : '#f23645', arrowColor: isBuy ? '#089981' : '#f23645', fontsize: 11, bold: true } }));
                            }
                            if (pClose > 0 && !item.isOpenInventory) {
                                const outShort = `OUT ${exitSide} ${fmtNum(item.lots, qtyDec)} @ ${fmtNum(pClose, pxDec)}`;
                                const outLbl = `${outShort} (${fmtSignedMoney(net, sym)}${dur ? `, ${dur}` : ''})`;
                                plottedPoints.push({ sec: effCloseSec, side: exitSide, px: pClose, qty: Number(item.lots || 0), label: outLbl, shortLabel: outShort });
                                if (effCloseSec >= boxFrom && effCloseSec <= boxTo) trackShape(activeChart.createShape({ time: effCloseSec, price: pClose }, { shape: exitSide === 'BUY' ? 'arrow_up' : 'arrow_down', text: outLbl, ...baseOpts, overrides: { color: '#f23645', arrowColor: '#f23645', fontsize: 11, bold: true } }));
                            }
                        }
                    }

                    let activeLegIdx = -1;
                    if (legFocusSec > 0 && plottedPoints.length > 0) {
                        activeLegIdx = plottedPoints.findIndex((p) => Math.abs(p.sec - legFocusSec) <= 2 && (!(legFocusPx > 0) || Math.abs(p.px - legFocusPx) < 0.05));
                        if (activeLegIdx < 0) activeLegIdx = plottedPoints.findIndex((p) => Math.abs(p.sec - legFocusSec) <= 60);
                    }
                    const legsCount = totalLegsCount || plottedPoints.length || (Array.isArray(item.legs) ? item.legs.length : 1);
                    const flowSummary = `${item.type} ${fmtNum(item.lots, qtyDec)}${legsCount > 1 ? ` · ${legsCount} pts` : ''}${item.isOpenInventory ? ` · OPEN · ${fmtSignedMoney(net, sym)}` : ` · ${fmtSignedMoney(net, sym)}`}${inHistWin ? ' · hist window' : (plotWin.clamped ? ' · range clamped' : '')}`;
                    this._showHistoryHighlightOverlay(item.symbol, flowSummary, brokerKey, {
                        legs: plottedPoints,
                        totalLegsCount: totalLegsCount || plottedPoints.length,
                        activeLegIdx,
                        chart: activeChart,
                        anchorSpanSec,
                        pxDec,
                        qtyDec,
                        prevSymbol: keepOriginSym,
                        prevVisibleRange: keepOriginRange,
                        tradeItem: item,
                        snap
                    });
                    if (legFocusSec > 0 && activeLegIdx >= 0) {
                        this._focusCampaignLegOnChart(activeLegIdx, { pan: false, drawMarker: true });
                    } else if (legFocusSec > 0 && typeof activeChart.createShape === 'function') {
                        const focusTrack = (pr) => {
                            Promise.resolve(pr).then((id) => {
                                if (!id) return;
                                if (this._histJumpGen !== jumpGen) {
                                    try { activeChart.removeEntity(id, { disableUndo: true }); } catch (_) {}
                                    return;
                                }
                                this._histFocusIds.push(id);
                            }).catch(() => {});
                        };
                        focusTrack(activeChart.createShape({ time: legFocusSec }, {
                            shape: 'vertical_line',
                            lock: true,
                            disableSelection: true,
                            disableSave: true,
                            disableUndo: true,
                            overrides: { linecolor: '#f59e0b', linewidth: 2, linestyle: 0 }
                        }));
                        if (legFocusPx > 0) {
                            focusTrack(activeChart.createShape({ time: legFocusSec, price: legFocusPx }, {
                                shape: legFocusSide === 'BUY' ? 'arrow_up' : 'arrow_down',
                                text: `★ LEG ${legFocusSide} ${fmtNum(legFocusQty, qtyDec)} @ ${fmtNum(legFocusPx, pxDec)}`,
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { color: '#f59e0b', arrowColor: '#f59e0b', fontsize: 12, bold: true }
                            }));
                        }
                    }
                    Promise.allSettled(shapeJobs).then(() => this.renderOrPatch(brokerKey, true));
                };

                // Open cleanly in normal/current zoom anchored on the target leg or trade range (NEVER zoom in or out)
                const halfSpan = Math.max(resSec * 10, Math.floor(anchorSpanSec / 2));
                const tradeSpan = Math.max(0, tMax - tMin);
                const rangeFrom = legFocusSec > 0
                    ? (legFocusSec - halfSpan)
                    : ((hasPairedExit && tradeSpan > 0 && tradeSpan <= Math.floor(anchorSpanSec * 0.55))
                        ? (Math.floor((tMin + tMax) / 2) - halfSpan)
                        : (tMin - Math.max(resSec * 8, Math.floor(anchorSpanSec * 0.22))));
                const rangeTo = rangeFrom + Math.max(resSec * 20, anchorSpanSec);

                try {
                    if (typeof activeChart.setVisibleRange === 'function') {
                        const p = activeChart.setVisibleRange({ from: rangeFrom, to: rangeTo }, () => { if (inHistWin) hj?.enableAutoScale?.(activeChart); setTimeout(drawShapes, 120); });
                        if (p && typeof p.then === 'function') {
                            p.then(() => { if (inHistWin) hj?.enableAutoScale?.(activeChart); setTimeout(drawShapes, 120); }).catch(() => drawShapes());
                        }
                    }
                } catch (_) {}
                setTimeout(drawShapes, 350);
            };

            if (rawFull && !symAlreadyMatches && typeof chart.setSymbol === 'function') {
                try {
                    chart.setSymbol(targetSym, () => setTimeout(performJumpAndDraw, 450));
                    return;
                } catch (_) {}
            }
            performJumpAndDraw();
        }

        async replayHistoricalTrade(item, snap, specificLeg = null) {
            if (!item || item.kind === 'balance' || item.kind === 'ledger') return;
            if (window.TVPropAudit && typeof window.TVPropAudit.isBalanceOrLedgerDeal === 'function' && window.TVPropAudit.isBalanceOrLedgerDeal(item)) {
                return;
            }
            const widget = window.tvWidget;
            const chart = widget && typeof widget.activeChart === 'function' ? widget.activeChart() : null;
            if (!chart) return;

            const toSec = (v) => {
                if (typeof v === 'string' && v.trim() && Number.isNaN(Number(v))) {
                    const p = Date.parse(v);
                    return Number.isFinite(p) ? Math.floor(p / 1000) : 0;
                }
                const n = Number(v || 0);
                if (!n) return 0;
                return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
            };
            const targetItem = specificLeg || item;
            const openSecRaw = toSec(item.openTime || item.open_ts || item.open_time || (specificLeg && (specificLeg.time || specificLeg.updatedAtMs)) || 0);
            const closeSecRaw = toSec(item.closeTime || item.close_ts || item.close_time || item.lastFillTime || item.time || 0);
            const focusSec = specificLeg
                ? toSec(specificLeg.time || specificLeg.updatedAtMs || specificLeg.closeTime || specificLeg.openTime || openSecRaw || closeSecRaw)
                : (openSecRaw || closeSecRaw);
            if (!(focusSec > 0)) {
                this._notifyChartJumpError('Historical trade timestamp unavailable for replay.', 'warning');
                return;
            }

            const brokerKey = (snap && snap.brokerKey) || this.activeBroker || 'mt5';
            const rawFull = String(targetItem.rawSymbol || item.rawSymbol || targetItem.symbol || item.symbol || '').trim();
            const rawSym = cleanSymName(rawFull);
            const curFull = String(typeof chart.symbol === 'function' ? chart.symbol() : '').trim();
            const curChartSym = cleanSymName(curFull);
            const isIndianSym = brokerKey === 'fyers' || /^(NSE|BSE|MCX):/i.test(rawFull) || (!rawFull.includes(':') && window.TradingEngine && typeof window.TradingEngine.getMarketType === 'function' && window.TradingEngine.getMarketType(rawFull) === 'indian');
            const symAlreadyMatches = (isIndianSym || rawFull.includes(':'))
                ? (rawFull && (rawFull.toUpperCase() === curFull.toUpperCase() || cleanSymName(rawFull) === curChartSym))
                : (rawSym && rawSym === curChartSym);
            const exch = (window.MT5API && typeof window.MT5API.getCleanBrokerExchange === 'function')
                ? window.MT5API.getCleanBrokerExchange(snap ? snap.targetAccount : null)
                : 'MT5';
            const targetSym = rawFull.includes(':')
                ? rawFull
                : (isIndianSym ? `NSE:${rawSym}` : (exch ? `${exch}:${rawSym}` : rawSym));
            const resStr = typeof chart.resolution === 'function' ? String(chart.resolution()) : '5';
            const resSec = this._getChartResolutionSec(chart);
            const dur = (window.TVPropAudit && typeof window.TVPropAudit.fmtDuration === 'function') ? window.TVPropAudit.fmtDuration(item.durationMs) : '';
            const sym = snap ? snap.currencySym : '$';
            const pxDec = brokerKey === 'fyers' ? 2 : 3;
            const qtyDec = brokerKey === 'fyers' ? 0 : 2;
            const net = Number(item.profit || 0);
            const pOpen = Number(item.open_price || item.close_price || 0);
            const pClose = Number(item.close_price || item.open_price || 0);

            const legsOut = [];
            const replayOrdLegs = item.isCampaign ? this.getCampaignOrderLegs(item) : [];
            if (item.isCampaign && replayOrdLegs.length > 0) {
                const initSide = String(item.type || 'BUY').toUpperCase();
                const clusterMap = new Map();
                const clustered = [];
                for (const lg of replayOrdLegs) {
                    const lSec = toSec(lg.time || lg.updatedAtMs || 0) || openSecRaw || closeSecRaw;
                    const lSide = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                    const lPx = Number(lg.tradePrice || lg.price || lg.close_price || 0);
                    const lQty = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                    if (!(lPx > 0) || !(lSec > 0)) continue;
                    const ck = `${lSec}_${lSide}_${lPx}`;
                    let grp = clusterMap.get(ck);
                    if (!grp) {
                        grp = { sec: lSec, side: lSide, px: lPx, qty: 0 };
                        clusterMap.set(ck, grp);
                        clustered.push(grp);
                    }
                    grp.qty += lQty;
                }
                clustered.sort((a, b) => a.sec - b.sec);
                const lastExitIdx = clustered.map((g, i) => g.side !== initSide ? i : -1).filter((i) => i >= 0).pop();
                clustered.forEach((g, cIdx) => {
                    const isEntryLeg = g.side === initSide;
                    const isFinalExit = !item.isOpenInventory && cIdx === lastExitIdx;
                    const prefix = isEntryLeg ? (cIdx === 0 ? 'IN' : 'ADD') : (isFinalExit ? 'OUT' : 'PARTIAL');
                    const suffix = isFinalExit ? ` (${fmtSignedMoney(net, sym)}${dur ? `, ${dur}` : ''})` : '';
                    const shortLabel = `${prefix} ${g.side} ${brokerKey === 'fyers' && window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyInline({ ...item, tradedQty: g.qty, lots: g.qty }, snap && snap.positions, qtyDec, true) : fmtNum(g.qty, qtyDec)} @ ${fmtNum(g.px, pxDec)}`;
                    legsOut.push({ sec: g.sec, side: g.side, px: g.px, qty: g.qty, label: `${shortLabel}${suffix}`, shortLabel, isFinalExit });
                });
            } else {
                const isBuy = String(item.type || '').toUpperCase().includes('BUY');
                const entrySide = isBuy ? 'BUY' : 'SELL';
                const exitSide = isBuy ? 'SELL' : 'BUY';
                const openSecPt = openSecRaw || focusSec;
                const closeSecPt = closeSecRaw || focusSec;
                if (pOpen > 0 && openSecPt > 0) {
                    const inLbl = `IN ${entrySide} ${brokerKey === 'fyers' && window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyInline(item, snap && snap.positions, qtyDec, true) : fmtNum(item.lots, qtyDec)} @ ${fmtNum(pOpen, pxDec)}`;
                    legsOut.push({ sec: openSecPt, side: entrySide, px: pOpen, qty: Number(item.lots || 0), label: inLbl, shortLabel: inLbl, isFinalExit: false });
                }
                if (pClose > 0 && closeSecPt > 0 && !item.isOpenInventory) {
                    const outShort = `OUT ${exitSide} ${brokerKey === 'fyers' && window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyInline(item, snap && snap.positions, qtyDec, true) : fmtNum(item.lots, qtyDec)} @ ${fmtNum(pClose, pxDec)}`;
                    const outLbl = `${outShort} (${fmtSignedMoney(net, sym)}${dur ? `, ${dur}` : ''})`;
                    legsOut.push({ sec: closeSecPt, side: exitSide, px: pClose, qty: Number(item.lots || 0), label: outLbl, shortLabel: outShort, isFinalExit: true });
                }
            }
            legsOut.sort((a, b) => a.sec - b.sec);

            const tradeOpenSec = (legsOut.length > 0 ? legsOut[0].sec : 0) || openSecRaw || focusSec;
            const maxLegSec = legsOut.length > 0 ? legsOut[legsOut.length - 1].sec : 0;
            const tradeEndSec = !item.isOpenInventory ? Math.max(closeSecRaw || 0, maxLegSec || 0) : 0;
            const anchorSec = specificLeg ? focusSec : tradeOpenSec;
            const leadSec = Math.max(300, resSec * 5);
            const cutSec = Math.max(1, anchorSec - leadSec);
            const checkMax = Math.max(anchorSec, tradeEndSec || anchorSec);

            const verifyRes = await this._verifyAndPreloadTradeChartData({
                targetSym: targetSym || rawFull,
                brokerKey: isIndianSym ? 'fyers' : brokerKey,
                chart,
                resStr,
                tMinSec: cutSec,
                tMaxSec: checkMax,
                isExpiredHint: Boolean(item.isExpiredContract),
                symAlreadyMatches
            });
            if (!verifyRes || !verifyRes.ok) {
                this._notifyChartJumpError((verifyRes && verifyRes.reason) || `Historical chart data unavailable for ${targetSym || rawFull}`, 'warning');
                return;
            }

            let prevVisRange = null;
            try { if (typeof chart.getVisibleRange === 'function') prevVisRange = chart.getVisibleRange(); } catch (_) {}

            this.clearHistoryChartHighlight();
            if (window.TVBottomDock && window.TVBottomDock.isOpen && (window.TVBottomDock.isFullscreen || window.TVBottomDock.height > (window.innerHeight || 800) * 0.45)) {
                if (typeof window.TVBottomDock.minimizeForChartJump === 'function') {
                    window.TVBottomDock.minimizeForChartJump({ prevSymbol: curFull, prevVisibleRange: prevVisRange });
                } else if (typeof window.TVBottomDock.close === 'function') {
                    window.TVBottomDock.close();
                }
            }

            if (!window.TVBarReplay && typeof window.TVLazyLoadFeature === 'function') {
                try { await window.TVLazyLoadFeature('features/bar_replay.js'); } catch (_) {}
            }
            const replay = window.TVBarReplay;
            if (!replay || typeof replay.jumpToTimestamp !== 'function') {
                this._notifyChartJumpError('Bar Replay module unavailable.', 'error');
                return;
            }

            const tradeReplayCtx = {
                symbol: targetSym || rawFull,
                displaySymbol: item.symbol || targetSym || rawFull,
                brokerKey,
                openSec: tradeOpenSec,
                endSec: tradeEndSec,
                isOpenInventory: Boolean(item.isOpenInventory),
                isWin: item.isOpenInventory ? true : (net >= 0),
                netProfit: net,
                currencySym: sym,
                pxDec,
                qtyDec,
                lots: Number(item.lots || 0),
                side: String(item.type || 'BUY').toUpperCase(),
                openPrice: pOpen,
                closePrice: pClose,
                sl: Number(item.sl || 0),
                tp: Number(item.tp || 0),
                durationText: dur,
                legs: legsOut,
                prevSymbol: curFull,
                prevVisibleRange: prevVisRange,
                item,
                snap
            };

            const startCut = async () => {
                try {
                    replay.openPanel();
                    await replay.jumpToTimestamp(cutSec, true, tradeReplayCtx);
                    this._syncTradeReplayOverlay(replay._tradeReplayCtx || tradeReplayCtx, replay.cutoffSec || cutSec, Boolean(replay._tradeReplayCtx?.completed));
                } catch (_) {}
            };

            if (rawFull && !symAlreadyMatches && typeof chart.setSymbol === 'function') {
                try {
                    let cutStarted = false;
                    const runOnce = () => {
                        if (cutStarted) return;
                        cutStarted = true;
                        setTimeout(startCut, 280);
                    };
                    setTimeout(runOnce, 1000);
                    chart.setSymbol(targetSym, runOnce);
                    return;
                } catch (_) {}
            }
            await startCut();
        }

        async _pollInspectQuotesOnce() {
            if (this._inspectQuoteInFlight) return;
            const dock = window.TVBottomDock;
            const api = window.MT5API;
            if (!api || !api.isConnected || typeof api.fetchQuotes !== 'function') return;
            if (typeof document !== 'undefined' && document.hidden) return;
            if (!dock || !dock.isOpen || this._resolveVisibleBrokerKey() !== 'mt5') return;

            const target = this.getTargetMt5Account();
            if (!target || !target.id) return;
            const ep = typeof api.getEndpointForAccount === 'function' ? api.getEndpointForAccount(target.id) : null;
            if (ep && ep.status !== 'online') return;
            const targetId = String(target.id);
            const activeId = api.activeAccountId ? String(api.activeAccountId) : '';
            const isInspecting = Boolean(this.inspectedMt5AccountId && activeId && targetId !== activeId);
            const ui = window.TradeUIInstance;
            const chartSym = cleanSymName(ui && ui.currentSymbol);
            const m = this.getMt5AccountMetrics(target);
            const syms = [];
            const seen = new Set();
            for (let i = 0; i < m.positions.length; i++) {
                const s = cleanSymName(m.positions[i] && m.positions[i].symbol);
                if (!s || seen.has(s)) continue;
                if (isInspecting || s !== chartSym) {
                    seen.add(s);
                    syms.push(s);
                }
            }
            if (!syms.length) return;

            this._inspectQuoteInFlight = true;
            try {
                await api.fetchQuotes(syms, targetId);
                this.onMt5QuoteTick();
            } catch (_) {
            } finally {
                this._inspectQuoteInFlight = false;
            }
        }

        _syncInspectQuoteLoop() {
            const dock = window.TVBottomDock, api = window.MT5API;
            const hasOnlineEp = Boolean(api && (api.endpoints || []).some(e => e && e.enabled && e.status === 'online'));
            const shouldRun = Boolean(dock && dock.isOpen && this._resolveVisibleBrokerKey() === 'mt5' && api && api.isConnected && hasOnlineEp);
            if (!shouldRun) {
                if (this._inspectQuoteTimer) {
                    clearInterval(this._inspectQuoteTimer);
                    this._inspectQuoteTimer = null;
                }
                return;
            }
            if (!this._inspectQuoteTimer) {
                this._inspectQuoteTimer = setInterval(() => this._pollInspectQuotesOnce(), 450);
            }
        }

        scheduleRefresh(brokerKey = null) {
            if (this._pendingRefreshRaf) return;
            this._pendingRefreshRaf = requestAnimationFrame(() => {
                this._pendingRefreshRaf = null;
                this.syncBadgesToDock();
                const dock = window.TVBottomDock;
                if (!dock || !dock.isOpen) return;
                const resolved = this._resolveVisibleBrokerKey();
                if (!resolved || (brokerKey && brokerKey !== resolved)) return;
                if (this.slots.has(resolved)) {
                    this.renderOrPatch(resolved, false);
                }
            });
        }

        _triggerEagerAccountHydration() {
            const api = window.MT5API;
            const target = this.getTargetMt5Account();
            const targetId = target ? String(target.id) : (api && api.activeAccountId ? String(api.activeAccountId) : '');
            if (api && api.isConnected && targetId) {
                if (!this._eagerOrderHydrated) this._eagerOrderHydrated = new Set();
                if (!this._eagerOrderHydrated.has(targetId) && typeof api.fetchOrders === 'function') {
                    this._eagerOrderHydrated.add(targetId);
                    api.fetchOrders(targetId).catch(() => {});
                }
                if (!this._autoHistRequested.has(targetId)) {
                    this._autoHistRequested.add(targetId);
                    this.loadMt5History(targetId).catch(() => {});
                }
            }
        }

        bindLiveListeners() {
            [
                'mt5_accounts_updated', 'mt5_positions_updated', 'mt5_orders_updated',
                'fyers_accounts_updated', 'fyers_connection_status', 'fyers_accounts_migrated', 'fyers_token_refreshed',
                'fyers_positions_updated', 'fyers_orders_updated', 'fyers_trades_updated',
                'fyers_funds_updated', 'fyers_holdings_updated', 'fyers_profile_updated',
                'fyers_history_updated', 'fyers_order_ws_status', 'fyers_account_snapshot_updated'
            ].forEach((evName) => {
                window.addEventListener(evName, () => {
                    if (evName === 'mt5_accounts_updated') this._triggerEagerAccountHydration();
                    this.scheduleRefresh(evName.startsWith('fyers') ? 'fyers' : 'mt5');
                    this.syncBadgesToDock();
                });
            });
            window.addEventListener('tv_account_archive_updated', (ev) => {
                const bk = ev && ev.detail && ev.detail.brokerKey;
                if (bk) this.scheduleRefresh(bk);
                else {
                    this.scheduleRefresh('mt5');
                    this.scheduleRefresh('fyers');
                    this.scheduleRefresh('paper');
                }
            });
            window.addEventListener('fyers_history_progress', () => {
                const dock = window.TVBottomDock;
                if (!dock || !dock.isOpen || this._resolveVisibleBrokerKey() !== 'fyers') return;
                const slot = this.slots.get('fyers');
                const snap = this.getBrokerSnapshot('fyers');
                if (slot && snap) this.patchFyersSyncProgress(slot, snap);
            });
            window.addEventListener('fyers_quote_m2m_updated', () => {
                this.syncBadgesToDock();
                if (this._resolveVisibleBrokerKey() === 'fyers') {
                    const slot = this.slots.get('fyers');
                    const snap = this.getBrokerSnapshot('fyers');
                    if (slot && snap) this.patchLiveNumbers('fyers', slot, snap, this.subTabs.fyers || 'positions');
                }
            });
            if (window.MT5API && typeof window.MT5API.onPositionUpdate === 'function') {
                window.MT5API.onPositionUpdate((posList) => {
                    const target = this.getTargetMt5Account();
                    const aid = target ? String(target.id) : (window.MT5API.activeAccountId ? String(window.MT5API.activeAccountId) : '');
                    if (aid && Array.isArray(posList)) {
                        if (!this._prevPosTicketsByAcc) this._prevPosTicketsByAcc = new Map();
                        const nextSet = new Set(posList.map((p) => String(p.ticket)));
                        const prevSet = this._prevPosTicketsByAcc.get(aid);
                        this._prevPosTicketsByAcc.set(aid, nextSet);
                        if (prevSet && prevSet.size > 0) {
                            let closedOne = false;
                            for (const tk of prevSet) {
                                if (!nextSet.has(tk)) { closedOne = true; break; }
                            }
                            if (closedOne) {
                                setTimeout(() => this.loadMt5History(aid).catch(() => {}), 500);
                            }
                        }
                    }
                    this.scheduleRefresh('mt5');
                });
            }
            if (window.MT5API && typeof window.MT5API.onOrderUpdate === 'function') {
                window.MT5API.onOrderUpdate(() => this.scheduleRefresh('mt5'));
            }
            if (window.MT5API && typeof window.MT5API.onStealthUpdate === 'function') {
                window.MT5API.onStealthUpdate(() => this.scheduleRefresh('mt5'));
            }
            if (window.MT5API && typeof window.MT5API.onDynamicSlUpdate === 'function') {
                window.MT5API.onDynamicSlUpdate(() => this.scheduleRefresh('mt5'));
            }
            if (window.MT5API && typeof window.MT5API.onFleetMirrorUpdate === 'function') {
                window.MT5API.onFleetMirrorUpdate(() => this.scheduleRefresh('mt5'));
            }
            if (window.MT5API && typeof window.MT5API.onCopierLinksUpdate === 'function') {
                window.MT5API.onCopierLinksUpdate(() => this.scheduleRefresh('mt5'));
            }
            if (window.MT5API && typeof window.MT5API.onAccountUpdate === 'function') {
                window.MT5API.onAccountUpdate(() => {
                    this._triggerEagerAccountHydration();
                    this.scheduleRefresh('mt5');
                });
            }
            if (window.PaperTrading && typeof window.PaperTrading.onUpdate === 'function') {
                window.PaperTrading.onUpdate(() => {
                    this.paperPagedHistory = null;
                    this.paperPagedLedger = null;
                    this.scheduleRefresh('paper');
                    this.syncBadgesToDock();
                });
            }
            window.addEventListener('tv_paper_mode_changed', () => { this.structSigByBroker.clear(); this.slots.forEach((s) => { if (s) s._tvToolbarSig = ''; }); const vis = this._resolveVisibleBrokerKey(); this.renderOrPatch('paper', true); if (vis && vis !== 'paper') this.renderOrPatch(vis, true); this.syncBadgesToDock(); });
            window.addEventListener('resize', () => {
                if ((window.innerWidth || 1200) <= 720) {
                    const visKey = this._resolveVisibleBrokerKey();
                    if (visKey) this.scheduleRefresh(visKey);
                }
            });

            // Eager post-chart background hydration so Orders & History counts and main-screen KPIs appear immediately without clicking tabs
            setTimeout(() => {
                this._triggerEagerAccountHydration();
                this.syncBadgesToDock();
            }, 250);
        }
    }

    window.TVBrokerPanel = new MultiBrokerPanel();
})(window);
