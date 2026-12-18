/**
 * Shared Broker Modal UI Kit (`window.TVBrokerUIKit`)
 * Matches TradingView Indicators modal button hierarchy, hover/active feel,
 * calm minimal surfaces, crisp SVG icons, and mobile full-bleed responsive sheets.
 */
(function initBrokerUiKit(global) {
    'use strict';

    const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Trebuchet MS', Roboto, Ubuntu, sans-serif";

    const SVG = Object.freeze({
        users: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
        bolt: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>',
        refresh: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
        edit: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
        trash: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>',
        key: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5"/></svg>',
        globe: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        lock: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
        plus: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
        close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        eye: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
        copy: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        settings: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
        book: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        external: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    });

    function buildFyersCss(theme) {
        const isDark = Boolean(theme && theme.isDark);
        const bg = (theme && theme.bg) || (isDark ? '#1e222d' : '#ffffff');
        const cardBg = (theme && theme.cardBg) || (isDark ? '#131722' : '#f8fafc');
        const subtleSurface = isDark ? '#252936' : '#ffffff';
        const hoverBg = isDark ? '#2a2f3d' : '#f0f3fa';
        const border = (theme && theme.border) || (isDark ? '#2a2e39' : '#e0e3eb');
        const borderHover = isDark ? '#3c4355' : '#cbd5e1';
        const text = (theme && theme.text) || (isDark ? '#d1d4dc' : '#131722');
        const textMuted = (theme && theme.textMuted) || (isDark ? '#868993' : '#64748b');
        const primary = (theme && theme.primary) || '#2962FF';
        const primarySoft = isDark ? 'rgba(41, 98, 255, 0.14)' : '#eff6ff';
        const primaryBorder = isDark ? 'rgba(41, 98, 255, 0.34)' : '#bfdbfe';
        const primaryInk = isDark ? '#60a5fa' : '#1d4ed8';
        const dangerSoft = isDark ? 'rgba(242, 54, 69, 0.14)' : '#fef2f2';
        const dangerBorder = isDark ? 'rgba(242, 54, 69, 0.34)' : '#fecaca';
        const dangerInk = '#ef4444';

        return `
            @keyframes tvBmIn {
                from { opacity: 0; transform: scale(0.97) translateY(8px); }
                to { opacity: 1; transform: scale(1) translateY(0); }
            }
            #broker-manager-modal, #broker-manager-modal *, #broker-manager-modal *::before, #broker-manager-modal *::after {
                box-sizing: border-box !important;
            }
            .tv-bm-shell {
                background: ${bg}; color: ${text}; border: 1px solid ${border};
                border-radius: 12px; width: 640px; max-width: 95vw; max-height: 90vh;
                display: flex; flex-direction: column; overflow: hidden;
                box-shadow: 0 16px 48px rgba(0,0,0,0.22); font-family: ${FONT_STACK};
                animation: tvBmIn 0.15s cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
            }
            .tv-bm-header {
                display: flex; align-items: center; justify-content: space-between;
                padding: 12px 16px; background: ${bg}; gap: 10px; flex-shrink: 0;
            }
            .tv-bm-tabs {
                display: flex; align-items: center; gap: 4px; padding: 0 16px 10px 16px;
                border-bottom: 1px solid ${border}; background: ${bg};
                overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; flex-shrink: 0;
            }
            .tv-bm-tabs::-webkit-scrollbar { display: none; }
            .tv-bm-tab {
                border: 1px solid transparent; border-radius: 8px; padding: 6px 11px;
                font-size: 12px; font-weight: 600; cursor: pointer; background: transparent;
                color: ${textMuted}; display: inline-flex; align-items: center; gap: 6px;
                white-space: nowrap; flex-shrink: 0; transition: all 0.12s ease; user-select: none;
                font-family: inherit; touch-action: manipulation;
            }
            .tv-bm-tab:hover { background: ${hoverBg}; color: ${text}; }
            .tv-bm-tab.is-active {
                background: ${cardBg}; color: ${primary}; border-color: ${border};
                box-shadow: 0 1px 3px rgba(0,0,0,0.05);
            }
            .tv-bm-tab:active { transform: scale(0.97); }
            .tv-bm-body {
                padding: 14px 16px; overflow-y: auto; overflow-x: hidden; flex: 1;
                -webkit-overflow-scrolling: touch; touch-action: pan-y;
            }
            .tv-bm-body::-webkit-scrollbar { width: 6px; }
            .tv-bm-body::-webkit-scrollbar-thumb { background: ${isDark ? 'rgba(134,137,147,0.35)' : '#d1d4dc'}; border-radius: 3px; }
            .tv-bm-btn {
                display: inline-flex; align-items: center; justify-content: center; gap: 5px;
                height: 28px; padding: 0 10px; border-radius: 6px; font-size: 11.5px; font-weight: 600;
                cursor: pointer; border: 1px solid ${border}; background: ${subtleSurface}; color: ${textMuted};
                transition: all 0.12s ease; white-space: nowrap; font-family: inherit; user-select: none;
                touch-action: manipulation; outline: none; text-decoration: none;
            }
            .tv-bm-btn:hover:not(:disabled) { background: ${hoverBg}; color: ${text}; border-color: ${borderHover}; }
            .tv-bm-btn:active:not(:disabled) { transform: scale(0.97); }
            .tv-bm-btn:disabled { opacity: 0.55; cursor: not-allowed; }
            .tv-bm-btn-primary {
                background: ${primarySoft}; color: ${primaryInk}; border-color: ${primaryBorder};
            }
            .tv-bm-btn-primary:hover:not(:disabled) {
                background: ${primary}; color: #ffffff; border-color: ${primary};
            }
            .tv-bm-btn-solid {
                background: ${primary}; color: #ffffff; border-color: ${primary};
            }
            .tv-bm-btn-solid:hover:not(:disabled) {
                background: #1e53e5; border-color: #1e53e5; color: #ffffff;
            }
            .tv-bm-btn-danger {
                width: 28px; padding: 0; color: ${textMuted};
            }
            .tv-bm-btn-danger:hover:not(:disabled) {
                background: ${dangerSoft}; color: ${dangerInk}; border-color: ${dangerBorder};
            }
            .tv-bm-btn-close {
                width: 28px; height: 28px; padding: 0; border-radius: 6px; border: 1px solid transparent;
                background: transparent; color: ${textMuted}; cursor: pointer; display: inline-flex;
                align-items: center; justify-content: center; transition: all 0.12s ease;
            }
            .tv-bm-btn-close:hover { background: ${hoverBg}; color: ${text}; border-color: ${border}; }
            .tv-bm-btn-close:active { transform: scale(0.95); }
            .tv-bm-card {
                background: ${isDark ? '#181c27' : '#ffffff'}; border: 1px solid ${border};
                border-radius: 9px; padding: 12px 14px; margin-bottom: 10px;
                transition: border-color 0.12s ease, background-color 0.12s ease;
            }
            .tv-bm-card:hover { border-color: ${borderHover}; }
            .tv-bm-card.is-active { border-color: rgba(41,98,255,0.45); }
            .tv-bm-acc-top {
                display: flex; align-items: center; justify-content: space-between;
                gap: 10px; margin-bottom: 10px; flex-wrap: wrap;
            }
            .tv-bm-acc-actions {
                display: flex; align-items: center; gap: 5px; flex-shrink: 0; flex-wrap: wrap;
            }
            .tv-bm-token-list {
                background: ${cardBg}; border: 1px solid ${border}; border-radius: 7px; overflow: hidden;
            }
            .tv-bm-token-row {
                display: flex; justify-content: space-between; align-items: center; gap: 8px;
                padding: 7px 11px; border-bottom: 1px solid ${border}; font-size: 11.5px; flex-wrap: wrap;
            }
            .tv-bm-token-row:last-child { border-bottom: none; }
            .tv-bm-input {
                width: 100%; height: 34px; padding: 6px 10px; border-radius: 6px; font-size: 12.5px;
                background: ${theme.inputBg || bg}; color: ${theme.inputText || text};
                border: 1px solid ${theme.inputBorder || border}; outline: none; transition: border-color 0.12s ease;
            }
            .tv-bm-input:focus { border-color: ${primary}; }
            @media (max-width: 768px) {
                #broker-manager-modal { padding: 0 !important; align-items: stretch !important; justify-content: stretch !important; }
                .tv-bm-shell {
                    width: 100vw !important; max-width: 100vw !important; height: 100% !important; max-height: 100% !important;
                    border-radius: 0 !important; border: none !important; box-shadow: none !important;
                }
                .tv-bm-header { padding: 11px 14px 8px 14px; }
                .tv-bm-tabs { padding: 0 12px 8px 12px; gap: 6px; }
                .tv-bm-body { padding: 12px; }
                .tv-bm-card { padding: 11px 12px; }
                .tv-bm-acc-actions {
                    width: 100%; overflow-x: auto; flex-wrap: nowrap; padding-top: 4px;
                    scrollbar-width: none; -webkit-overflow-scrolling: touch; touch-action: pan-x;
                }
                .tv-bm-acc-actions::-webkit-scrollbar { display: none; }
                .tv-bm-btn { height: 31px; padding: 0 10px; font-size: 11.5px; flex-shrink: 0; }
                .tv-bm-btn-danger { width: 31px; padding: 0; }
                .tv-bm-input { height: 38px; font-size: 14px; }
            }
        `;
    }

    function renderTablePagerHtml(shown, total, moreCls, allCls, theme = {}) {
        const s = Number(shown || 0), t = Number(total || 0);
        if (!(t > s)) return '';
        const rem = t - s, step = Math.min(500, rem);
        const brd = theme.border || '#e0e3eb', bg = theme.subBg || theme.cardBg || 'transparent';
        const txt = theme.text || '#131722', mut = theme.muted || theme.textMuted || '#787b86', acc = theme.accent || theme.primary || '#2962FF';
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-top:1px solid ${brd};background:${bg};font-size:11px;flex-wrap:wrap;">`
            + `<span style="color:${mut};font-variant-numeric:tabular-nums;">Showing <strong style="color:${txt};">${s.toLocaleString()}</strong> of <strong style="color:${txt};">${t.toLocaleString()}</strong></span>`
            + `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">`
            + `<button type="button" class="tv-bp-btn ${moreCls}" style="height:24px;min-block-size:24px;padding:0 9px;background:rgba(41,98,255,0.1);color:${acc};border-color:rgba(41,98,255,0.3);font-size:11px;">+ Show ${step.toLocaleString()} More</button>`
            + `<button type="button" class="tv-bp-btn ${allCls}" style="height:24px;min-block-size:24px;padding:0 9px;background:transparent;color:${txt};border-color:${brd};font-size:11px;">Show All (${t.toLocaleString()})</button>`
            + `</span></div>`;
    }

    global.TVBrokerUIKit = { FONT_STACK, SVG, buildFyersCss, renderTablePagerHtml };
})(typeof window !== 'undefined' ? window : globalThis);
