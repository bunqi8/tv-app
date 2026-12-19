/**
 * MT5 Fleet Manager Design Tokens, CSS & Crisp SVG Icon Kit (`window.TVMt5FleetStyles`)
 * Matches TradingView Indicators modal button, hover, click, row, and mobile UX.
 */
(function initMt5FleetStyles(global) {
    'use strict';

    const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Trebuchet MS', Roboto, Ubuntu, sans-serif";

    const SVG = Object.freeze({
        bolt: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>',
        accounts: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>',
        bridges: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="7" rx="1.5"/><rect x="2" y="14" width="20" height="7" rx="1.5"/><circle cx="6.5" cy="6.5" r="1" fill="currentColor"/><circle cx="6.5" cy="17.5" r="1" fill="currentColor"/></svg>',
        parquet: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/></svg>',
        sync: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
        check: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
        plus: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
        trash: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>',
        shield: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>',
        lock: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
        key: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5"/></svg>',
        link: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
        edit: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
        pause: '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
        play: '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
        search: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
        close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        eye: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
        details: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6"/></svg>',
        cpu: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4"/></svg>',
        qr: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v7h-6"/></svg>',
        cloud: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>',
        desktop: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    });

    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function buildCss(theme) {
        const isDark = Boolean(theme.isDark);
        const surfSubtle = isDark ? '#1c212d' : '#ffffff';
        const rowHover = isDark ? 'rgba(255,255,255,0.03)' : '#f8fafe';
        const tabHover = isDark ? 'rgba(255,255,255,0.06)' : '#f0f3fa';
        const borderHover = isDark ? '#3a4152' : '#cbd5e1';
        const primarySoft = isDark ? theme.primarySoft : '#eff6ff';
        const primaryBorder = isDark ? theme.primaryBorder : '#bfdbfe';
        const primaryInk = isDark ? '#60a5fa' : '#1d4ed8';

        return `
            #mt5-fleet-modal, #mt5-fleet-modal *, #mt5-fleet-modal *::before, #mt5-fleet-modal *::after {
                box-sizing: border-box !important;
            }
            #mt5-fleet-modal *::-webkit-scrollbar { width: 6px; height: 6px; }
            #mt5-fleet-modal *::-webkit-scrollbar-track { background: transparent; }
            #mt5-fleet-modal *::-webkit-scrollbar-thumb { background: ${isDark ? 'rgba(120,123,134,0.35)' : '#d1d4dc'}; border-radius: 3px; }
            .tv-fm-shell {
                background: ${theme.bg}; color: ${theme.text}; border: 1px solid ${theme.border};
                border-radius: 12px; width: min(880px, 95vw); max-height: 90vh;
                display: flex; flex-direction: column; box-shadow: 0 16px 48px rgba(0,0,0,0.22);
                overflow: hidden; font-family: ${FONT_STACK};
                transform: translateZ(0); backface-visibility: hidden; contain: layout style;
            }
            .tv-fm-header {
                display: flex; align-items: center; justify-content: space-between;
                padding: 12px 16px; background: ${theme.bg}; border-bottom: 1px solid ${theme.border};
                gap: 10px; flex-wrap: wrap; flex-shrink: 0;
            }
            .tv-fm-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
            .tv-fm-logo {
                width: 24px; height: 24px; border-radius: 6px; flex-shrink: 0;
                background: ${theme.primary}; color: #fff;
                display: inline-flex; align-items: center; justify-content: center;
            }
            .tv-fm-nav {
                display: inline-flex; align-items: center; gap: 4px;
                background: ${isDark ? 'rgba(0,0,0,0.26)' : '#f8fafc'}; padding: 3px;
                border-radius: 8px; border: 1px solid ${theme.border};
            }
            .tv-fm-tab {
                border: 1px solid transparent; border-radius: 6px; padding: 5px 10px; font-size: 11.5px; font-weight: 600;
                cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
                background: transparent; color: ${theme.textMuted}; transition: all 0.12s ease;
                white-space: nowrap; font-family: inherit; user-select: none; touch-action: manipulation;
            }
            .tv-fm-tab:hover { color: ${theme.text}; background: ${tabHover}; }
            .tv-fm-tab.is-active {
                background: ${surfSubtle}; color: ${theme.primary}; border-color: ${theme.border};
                box-shadow: 0 1px 3px rgba(0,0,0,0.06);
            }
            .tv-fm-body {
                padding: 12px 16px; overflow-y: auto; overflow-x: hidden; flex: 1 1 auto; min-height: 0;
                display: flex; flex-direction: column; gap: 10px;
                -webkit-overflow-scrolling: touch; touch-action: pan-y;
            }
            .tv-fm-body > * { flex-shrink: 0; }
            /* Indicators-matched button grammar */
            .tv-fm-btn {
                display: inline-flex; align-items: center; justify-content: center; gap: 5px;
                height: 26px; padding: 0 9px; border-radius: 6px; font-size: 11px; font-weight: 600;
                cursor: pointer; border: 1px solid ${theme.border}; background: ${surfSubtle}; color: ${theme.textMuted};
                transition: background-color 0.08s ease, border-color 0.08s ease, color 0.08s ease;
                white-space: nowrap; font-family: inherit; user-select: none; touch-action: manipulation; outline: none;
            }
            .tv-fm-btn svg, .tv-fm-tab svg, .tv-fm-eye-btn svg { pointer-events: none; }
            .tv-fm-btn:hover:not(:disabled) { background: ${tabHover}; color: ${theme.text}; border-color: ${borderHover}; }
            .tv-fm-btn:disabled { opacity: 0.55; cursor: not-allowed; }
            .tv-fm-btn-primary {
                background: ${primarySoft}; color: ${primaryInk}; border-color: ${primaryBorder};
            }
            .tv-fm-btn-primary:hover:not(:disabled) {
                background: ${theme.primary}; color: #ffffff; border-color: ${theme.primary};
            }
            .tv-fm-btn-soft {
                background: ${primarySoft}; color: ${primaryInk}; border-color: ${primaryBorder};
            }
            .tv-fm-btn-soft:hover:not(:disabled) {
                background: ${theme.primary}; color: #ffffff; border-color: ${theme.primary};
            }
            .tv-fm-btn-danger {
                background: ${surfSubtle}; color: ${theme.textMuted}; border-color: ${theme.border}; padding: 0 7px;
            }
            .tv-fm-btn-danger:hover:not(:disabled) {
                background: ${theme.errorSoft}; color: ${theme.error}; border-color: ${theme.errorBorder};
            }
            .tv-fm-btn-warn:hover:not(:disabled) {
                background: ${theme.warningSoft}; color: ${theme.warning}; border-color: ${theme.warningBorder};
            }
            .tv-fm-btn-success {
                background: ${theme.successSoft}; color: ${theme.success}; border-color: ${theme.successBorder};
            }
            .tv-fm-btn-success:hover:not(:disabled) {
                background: ${theme.success}; color: #ffffff; border-color: ${theme.success};
            }
            .tv-fm-btn-sm { height: 24px; padding: 0 8px; font-size: 10.5px; }
            .tv-fm-chip {
                display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 10px;
                font-size: 10px; font-weight: 600; line-height: 1.3; white-space: nowrap;
                border: 1px solid ${theme.border}; background: ${isDark ? '#1a1f2b' : '#f1f5f9'}; color: ${theme.textMuted};
            }
            .tv-fm-filter-chip {
                padding: 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 500; cursor: pointer;
                border: 1px solid ${theme.border}; background: ${isDark ? 'transparent' : '#f8fafe'}; color: ${theme.textMuted};
                transition: all 0.12s ease; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;
                user-select: none; font-family: inherit;
            }
            .tv-fm-filter-chip:hover { background: ${tabHover}; color: ${theme.text}; border-color: ${borderHover}; }
            .tv-fm-filter-chip.is-active {
                background: ${theme.primary}; color: #ffffff; border-color: ${theme.primary}; font-weight: 600;
            }
            .tv-fm-kpi-grid {
                display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px;
            }
            .tv-fm-kpi {
                background: ${theme.cardBg}; border: 1px solid ${theme.border}; border-radius: 8px;
                padding: 7px 10px; display: flex; flex-direction: column; gap: 2px; min-width: 0;
            }
            .tv-fm-kpi-lbl { font-size: 9.5px; font-weight: 700; color: ${theme.textMuted}; text-transform: uppercase; letter-spacing: 0.4px; }
            .tv-fm-kpi-val { font-size: 13.5px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .tv-fm-toolbar {
                display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
            }
            .tv-fm-filter-bar {
                display: flex; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; touch-action: pan-x;
            }
            .tv-fm-filter-bar::-webkit-scrollbar { display: none; }
            .tv-fm-action-bar {
                display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
            }
            .tv-fm-search-wrap {
                position: relative; display: flex; align-items: center; flex: 1 1 190px; max-width: 260px;
            }
            .tv-fm-search-wrap svg { position: absolute; left: 9px; color: ${theme.textMuted}; pointer-events: none; }
            .tv-fm-input {
                width: 100%; max-width: 100%; min-width: 0; height: 32px; padding: 5px 10px; border-radius: 7px; font-size: 11.5px;
                background: ${theme.inputBg}; color: ${theme.inputText}; border: 1px solid ${theme.inputBorder};
                outline: none; transition: border-color 0.12s ease, box-shadow 0.12s ease; font-family: inherit;
                line-height: 1.3; margin: 0;
            }
            .tv-fm-input:focus { border-color: ${theme.primary}; box-shadow: 0 0 0 2px ${theme.primarySoft}; }
            .tv-fm-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; max-width: 100%; width: 100%; }
            .tv-fm-label-row {
                display: flex; align-items: center; justify-content: space-between; gap: 6px;
                min-height: 22px; flex-wrap: nowrap;
            }
            .tv-fm-label {
                font-size: 10.5px; font-weight: 600; color: ${theme.text}; white-space: nowrap;
                display: inline-flex; align-items: center; gap: 4px; min-width: 0;
            }
            .tv-fm-label-actions { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
            .tv-fm-eye-wrap { position: relative; display: flex; align-items: center; width: 100%; min-width: 0; }
            .tv-fm-eye-wrap .tv-fm-input { padding-right: 34px; }
            .tv-fm-eye-btn {
                position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
                width: 24px; height: 24px; border-radius: 5px; background: transparent; border: none;
                cursor: pointer; color: ${theme.textMuted}; display: inline-flex; align-items: center; justify-content: center;
                transition: background-color 0.12s ease, color 0.12s ease;
            }
            .tv-fm-eye-btn:hover { background: ${tabHover}; color: ${theme.text}; }
            .tv-fm-picker-row { display: none; align-items: center; gap: 5px; flex-wrap: wrap; padding-top: 2px; }
            .tv-fm-status-pill {
                display: none; padding: 5px 9px; border-radius: 6px; font-size: 10.5px; font-weight: 600;
                line-height: 1.35; word-break: break-word;
            }
            .tv-fm-card {
                position: relative; background: ${theme.cardBg}; border: 1px solid ${theme.border};
                border-radius: 9px; padding: 10px 12px 10px 14px; display: flex; flex-direction: column; gap: 8px;
                flex-shrink: 0; overflow: visible;
            }
            .tv-fm-card:hover { border-color: ${borderHover}; }
            .tv-fm-card.is-feed { border-color: ${primaryBorder}; }
            .tv-fm-accent { position: absolute; left: 0; top: 0; bottom: 0; width: 3px; border-radius: 9px 0 0 9px; }
            .tv-fm-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
            .tv-fm-acc-main { display: flex; align-items: flex-start; gap: 8px; min-width: 0; flex: 1 1 250px; }
            .tv-fm-acc-title { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
            .tv-fm-acc-sub {
                display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 2px;
                font-size: 10.5px; color: ${theme.textMuted};
            }
            .tv-fm-acc-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; flex-wrap: wrap; }
            .tv-fm-stats {
                display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
                padding-top: 6px; border-top: 1px solid ${isDark ? 'rgba(255,255,255,0.06)' : '#f1f5f9'}; font-size: 11px;
                font-variant-numeric: tabular-nums;
            }
            .tv-fm-grid-3 { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.9fr) minmax(0, 1fr); gap: 10px; align-items: end; width: 100%; }
            .tv-fm-grid-2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; align-items: end; width: 100%; }
            .tv-fm-grid-3 > *, .tv-fm-grid-2 > * { min-width: 0; max-width: 100%; }
            .mt5-ghost-btn { background: ${surfSubtle} !important; color: ${theme.textMuted} !important; border: 1px solid ${theme.border} !important; transition: all 0.12s ease !important; }
            .mt5-ghost-btn:hover { background: ${tabHover} !important; color: ${theme.text} !important; border-color: ${borderHover} !important; }
            .mt5-btn-chart-symbol { background: ${primarySoft} !important; color: ${primaryInk} !important; border: 1px solid ${primaryBorder} !important; transition: all 0.12s ease !important; }
            .mt5-btn-chart-symbol:hover { background: ${theme.primary} !important; color: #ffffff !important; border-color: ${theme.primary} !important; }
            @media (max-width: 768px) {
                #mt5-fleet-modal { padding: 0 !important; align-items: stretch !important; justify-content: stretch !important; }
                .tv-fm-shell {
                    width: 100vw !important; max-width: 100vw !important; height: 100% !important; max-height: 100% !important;
                    border-radius: 0 !important; border: none !important; box-shadow: none !important;
                }
                .tv-fm-header { padding: 10px 12px 8px 12px; gap: 8px; }
                .tv-fm-nav { width: 100%; justify-content: flex-start; overflow-x: auto; touch-action: pan-x; scrollbar-width: none; order: 3; }
                .tv-fm-nav::-webkit-scrollbar { display: none; }
                .tv-fm-tab { flex: 1 0 auto; justify-content: center; padding: 6px 9px; font-size: 11.5px; }
                .tv-fm-body { padding: 10px 12px 16px 12px; gap: 9px; }
                .tv-fm-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
                .tv-fm-kpi-val { font-size: 12px; white-space: normal; word-break: break-word; line-height: 1.25; }
                .tv-fm-grid-3, .tv-fm-grid-2 { grid-template-columns: 1fr !important; }
                .tv-fm-label-row { flex-wrap: wrap; gap: 4px; }
                .tv-fm-search-wrap { max-width: none; flex: 1 1 100%; }
                .tv-fm-action-bar { width: 100%; flex-wrap: wrap; gap: 5px; }
                .tv-fm-acc-actions {
                    width: 100%; flex-wrap: wrap; gap: 5px; padding-top: 4px;
                }
                .tv-fm-input { font-size: 14px; height: 36px; }
                .tv-fm-btn { height: 29px; flex-shrink: 0; }
                .tv-fm-btn-sm { height: 27px; }
            }
        `;
    }

    global.TVMt5FleetStyles = { FONT_STACK, SVG, esc, buildCss };
})(typeof window !== 'undefined' ? window : globalThis);
