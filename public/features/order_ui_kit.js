/**
 * Shared Order UI Design System & Component Kit (`window.TVOrderUI`)
 *
 * Single source of truth for:
 *  - Semantic color tokens (Buy, Sell, TP, SL, Dynamic SL, Stealth, Danger, Warning)
 *  - Unified typography & input/button sizing tokens (desktop + mobile)
 *  - Canonical SVG icon library (Trash for delete/close/cancel/remove, Check for save/apply,
 *    Undo for discard/revert, Close (✕) for dismissing drawers/modals only, Edit, Reverse, Stealth, Bolt)
 *  - Shared CSS normalization for Side Order Ticket mobile sheet & unified controls
 */
(function (window) {
    'use strict';

    if (window.TVOrderUI && window.TVOrderUI.__v === 1) return;

    const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Trebuchet MS', Roboto, sans-serif";

    const COLORS = Object.freeze({
        buy: '#2962ff',
        sell: '#f23645',
        danger: '#f23645',
        dangerHover: '#dc2626',
        tp: '#089981',
        sl: '#f97316',
        dynSl: '#8b5cf6',
        stealth: '#0d9488',
        marketWarn: '#d97706',
        lastClose: '#0284c7',
        lastCloseBright: '#0ea5e9',
    });

    const ICONS = Object.freeze({
        trash: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>',
        check: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><polyline points="20 6 9 17 4 12"/></svg>',
        undo: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>',
        close: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true" style="flex-shrink:0;"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        edit: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
        reverse: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5"/></svg>',
        stealth: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
        retry: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
        bolt: '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true" style="flex-shrink:0;"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>',
        market: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
        candle: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><line x1="8" y1="3" x2="8" y2="21"/><rect x="5" y="7" width="6" height="8" rx="1" fill="currentColor" fill-opacity="0.25"/><line x1="17" y1="5" x2="17" y2="20"/><rect x="14" y="9" width="6" height="6" rx="1"/></svg>',
        pin: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>',
        plus: '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" style="flex-shrink:0;"><path d="M7 2.5v9M2.5 7h9"/></svg>',
        minus: '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" style="flex-shrink:0;"><path d="M2.5 7h9"/></svg>',
    });

    function svgSized(name, sizePx = 12) {
        const raw = ICONS[name] || '';
        if (!raw || sizePx === 12) return raw;
        return raw.replace(/width="\d+"/, `width="${sizePx}"`).replace(/height="\d+"/, `height="${sizePx}"`);
    }

    function renderReduceOnlyPillHtml({ active = false, disabled = false, dividerColor = '#2a2e39', mutedColor = '#787b86' } = {}) {
        const title = disabled
            ? 'Reduce-Only applies to Limit/Stop pending orders'
            : (active ? 'Reduce-Only ON: closes opposing position only, never adds exposure' : 'Reduce-Only OFF: click to mark pending order as Reduce-Only');
        return `<button id="tv-pend-inline-ro" type="button" class="tv-seg-btn" ${disabled ? 'disabled' : ''} title="${title}" style="height:19px;padding:0 6px;border:1px solid ${active ? '#0284c7' : dividerColor};border-radius:4px;background:${active ? 'rgba(14,165,233,0.22)' : 'transparent'};color:${active ? '#0284c7' : mutedColor};font-size:9.5px;font-weight:800;cursor:${disabled ? 'not-allowed' : 'pointer'};opacity:${disabled ? '0.45' : '1'};display:inline-flex;align-items:center;">RO</button>`;
    }

    function renderTicketReduceOnlyHtml(checked, theme) {
        const on = Boolean(checked);
        return `<label title="Reduce-Only: pending order only closes opposing position and never adds exposure" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;padding:6px 9px;border-radius:6px;border:1px solid ${on ? '#0284c7' : theme.border};background:${on ? 'rgba(14,165,233,0.12)' : 'transparent'};cursor:pointer;font-size:12px;font-weight:600;color:${on ? '#0284c7' : theme.text};"><span>Reduce-Only <span style="font-size:10px;opacity:0.75;">(Pending)</span></span><input type="checkbox" id="tv-ticket-reduce-only-check" ${on ? 'checked' : ''} style="accent-color:#0284c7;width:14px;height:14px;cursor:pointer;" /></label>`;
    }

    function ensureSharedStyles() {
        if (typeof document === 'undefined' || !document.head) return;
        const prev = document.getElementById('tv-order-ui-kit-styles');
        const ver = 'oui-v1';
        if (prev && prev.dataset.v === ver) return;
        const st = prev || document.createElement('style');
        st.id = 'tv-order-ui-kit-styles';
        st.dataset.v = ver;
        st.textContent = `
            #tv-target-confirm-bar,
            #tv-target-confirm-actions,
            #tv-cluster-picker,
            #tv-mobile-order-hud,
            #tv-expanded-cluster-bar,
            #tv-universal-orders-pill,
            #tv-trading-side-ticket,
            #tv-exit-all-confirm-modal,
            #tv-trade-settings-modal,
            .tv-bp-wrap {
                font-family: ${FONT_STACK} !important;
            }
            .tv-oui-icon-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
                cursor: pointer;
                user-select: none;
                -webkit-user-select: none;
                touch-action: manipulation;
                transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
            }
            .tv-oui-icon-btn:active {
                transform: scale(0.96);
            }
            @media (max-width: 720px) {
                #tv-trading-side-ticket {
                    width: min(360px, calc(100vw - 16px)) !important;
                    left: 50% !important;
                    right: auto !important;
                    top: auto !important;
                    bottom: calc(44px + env(safe-area-inset-bottom, 0px)) !important;
                    transform: translateX(-50%) !important;
                    max-height: min(84vh, calc(100vh - 64px)) !important;
                    border-radius: 14px !important;
                    border: 1px solid rgba(148, 163, 184, 0.28) !important;
                    box-shadow: 0 14px 36px rgba(15, 23, 42, 0.28) !important;
                    z-index: 10075 !important;
                    overflow: hidden !important;
                }
                #tv-trading-side-ticket input,
                #tv-trading-side-ticket select {
                    font-size: 16px !important;
                }
                #tv-trading-side-ticket button {
                    touch-action: manipulation;
                }
                #mt5-fleet-manager-modal > div,
                #broker-manager-modal > div {
                    width: calc(100vw - 16px) !important;
                    max-width: calc(100vw - 16px) !important;
                    max-height: calc(100vh - 24px) !important;
                    border-radius: 12px !important;
                }
            }
        `;
        if (!prev) document.head.appendChild(st);
    }

    ensureSharedStyles();

    window.TVOrderUI = {
        __v: 1,
        FONT_STACK,
        COLORS,
        ICONS,
        svgSized,
        renderReduceOnlyPillHtml,
        renderTicketReduceOnlyHtml,
        ensureSharedStyles,
    };
})(window);
