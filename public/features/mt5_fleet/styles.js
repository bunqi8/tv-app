/**
 * MT5 Fleet Manager Design Tokens, CSS & Crisp SVG Icon Kit (`window.TVMt5FleetStyles`)
 * Matches TradingView & TVOrderUI design language with responsive mobile support.
 */
(function initMt5FleetStyles(global) {
    'use strict';

    const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Trebuchet MS', Roboto, sans-serif";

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
        search: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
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
        const surf2 = theme.isDark ? '#1a1f2b' : '#f1f4fa';
        const pillTrack = theme.isDark ? 'rgba(0,0,0,0.34)' : 'rgba(15,23,42,0.06)';
        const hoverBg = theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)';
        return `
            #mt5-fleet-modal, #mt5-fleet-modal *, #mt5-fleet-modal *::before, #mt5-fleet-modal *::after {
                box-sizing: border-box !important;
            }
            #mt5-fleet-modal *::-webkit-scrollbar { width: 6px; height: 6px; }
            #mt5-fleet-modal *::-webkit-scrollbar-track { background: transparent; }
            #mt5-fleet-modal *::-webkit-scrollbar-thumb { background: rgba(120,123,134,0.35); border-radius: 4px; }
            .tv-fm-shell {
                background: ${theme.bg}; color: ${theme.text}; border: 1px solid ${theme.border};
                border-radius: 12px; width: min(920px, 96vw); max-height: 90vh;
                display: flex; flex-direction: column; box-shadow: ${theme.shadow};
                overflow: hidden; font-family: ${FONT_STACK};
            }
            .tv-fm-header {
                display: flex; align-items: center; justify-content: space-between;
                padding: 10px 14px; background: ${theme.cardBg}; border-bottom: 1px solid ${theme.border};
                gap: 10px; flex-wrap: wrap;
            }
            .tv-fm-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
            .tv-fm-logo {
                width: 26px; height: 26px; border-radius: 7px; flex-shrink: 0;
                background: linear-gradient(135deg, #2962ff 0%, #089981 100%); color: #fff;
                display: inline-flex; align-items: center; justify-content: center;
                box-shadow: 0 2px 8px rgba(41,98,255,0.28);
            }
            .tv-fm-nav {
                display: inline-flex; align-items: center; gap: 3px;
                background: ${pillTrack}; padding: 3px; border-radius: 8px; border: 1px solid ${theme.border};
            }
            .tv-fm-tab {
                border: none; border-radius: 6px; padding: 5px 11px; font-size: 11.5px; font-weight: 600;
                cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
                background: transparent; color: ${theme.textMuted}; transition: all 0.14s ease;
                white-space: nowrap; font-family: inherit;
            }
            .tv-fm-tab:hover { color: ${theme.text}; background: ${hoverBg}; }
            .tv-fm-tab.is-active { background: ${theme.primary}; color: #fff; box-shadow: 0 1px 4px rgba(41,98,255,0.3); }
            .tv-fm-body {
                padding: 12px 14px; overflow-y: auto; overflow-x: hidden; flex: 1;
                display: flex; flex-direction: column; gap: 10px;
            }
            .tv-fm-btn {
                display: inline-flex; align-items: center; justify-content: center; gap: 5px;
                height: 27px; padding: 0 10px; border-radius: 6px; font-size: 11px; font-weight: 600;
                cursor: pointer; border: 1px solid ${theme.border}; background: ${theme.pillBg}; color: ${theme.text};
                transition: all 0.13s ease; white-space: nowrap; font-family: inherit; touch-action: manipulation;
            }
            .tv-fm-btn:hover:not(:disabled) { border-color: ${theme.primaryBorder}; color: ${theme.primary}; background: ${theme.primarySoft}; }
            .tv-fm-btn:disabled { opacity: 0.55; cursor: not-allowed; }
            .tv-fm-btn-primary { background: ${theme.primary}; color: #fff; border-color: transparent; }
            .tv-fm-btn-primary:hover:not(:disabled) { background: #1e53e5; color: #fff; border-color: transparent; }
            .tv-fm-btn-soft { background: ${theme.primarySoft}; color: ${theme.primary}; border-color: ${theme.primaryBorder}; }
            .tv-fm-btn-danger { background: transparent; color: ${theme.error}; border-color: ${theme.errorBorder}; padding: 0 8px; }
            .tv-fm-btn-danger:hover:not(:disabled) { background: ${theme.errorSoft}; color: ${theme.error}; border-color: ${theme.error}; }
            .tv-fm-btn-warn { background: ${theme.warningSoft}; color: ${theme.warning}; border-color: ${theme.warningBorder}; }
            .tv-fm-btn-success { background: ${theme.successSoft}; color: ${theme.success}; border-color: ${theme.successBorder}; }
            .tv-fm-btn-sm { height: 24px; padding: 0 8px; font-size: 10.5px; }
            .tv-fm-chip {
                display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 999px;
                font-size: 10px; font-weight: 600; line-height: 1.3; white-space: nowrap;
                border: 1px solid ${theme.border}; background: ${surf2}; color: ${theme.textMuted};
            }
            .tv-fm-kpi-grid {
                display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px;
            }
            .tv-fm-kpi {
                background: ${theme.cardBg}; border: 1px solid ${theme.border}; border-radius: 8px;
                padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; min-width: 0;
            }
            .tv-fm-kpi-lbl { font-size: 10px; font-weight: 600; color: ${theme.textMuted}; text-transform: uppercase; letter-spacing: 0.3px; }
            .tv-fm-kpi-val { font-size: 14px; font-weight: 700; font-family: ${FONT_STACK}; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .tv-fm-toolbar {
                display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
            }
            .tv-fm-search-wrap {
                position: relative; display: flex; align-items: center; flex: 1 1 200px; max-width: 280px;
            }
            .tv-fm-search-wrap svg { position: absolute; left: 9px; color: ${theme.textMuted}; pointer-events: none; }
            .tv-fm-input {
                width: 100%; height: 28px; padding: 4px 10px; border-radius: 6px; font-size: 11px;
                background: ${theme.inputBg}; color: ${theme.inputText}; border: 1px solid ${theme.inputBorder};
                outline: none; transition: border-color 0.14s ease; font-family: inherit;
            }
            .tv-fm-input:focus { border-color: ${theme.primary}; }
            .tv-fm-card {
                position: relative; background: ${theme.cardBg}; border: 1px solid ${theme.border};
                border-radius: 9px; padding: 9px 12px 9px 14px; display: flex; flex-direction: column; gap: 7px;
                transition: border-color 0.15s ease, box-shadow 0.15s ease; overflow: hidden;
            }
            .tv-fm-card:hover { border-color: ${theme.primaryBorder}; }
            .tv-fm-card.is-feed { border-color: ${theme.primary}; box-shadow: 0 0 0 1px rgba(41,98,255,0.16); }
            .tv-fm-accent { position: absolute; left: 0; top: 0; bottom: 0; width: 3.5px; }
            .tv-fm-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
            .tv-fm-stats {
                display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
                padding-top: 6px; border-top: 1px solid rgba(120,123,134,0.14); font-size: 11px;
                font-variant-numeric: tabular-nums;
            }
            .tv-fm-grid-3 { display: grid; grid-template-columns: 1.1fr 1.9fr 1fr; gap: 8px; align-items: start; }
            .tv-fm-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
            .mt5-ghost-btn { background: ${theme.pillBg} !important; color: ${theme.text} !important; border: 1px solid ${theme.border} !important; }
            .mt5-ghost-btn:hover { background: ${hoverBg} !important; color: ${theme.primary} !important; border-color: ${theme.primaryBorder} !important; }
            .mt5-btn-chart-symbol { background: ${theme.primarySoft} !important; color: ${theme.primary} !important; border: 1px solid ${theme.primaryBorder} !important; }
            @media (max-width: 720px) {
                #mt5-fleet-modal { padding: 0 !important; align-items: flex-end !important; }
                .tv-fm-shell { width: 100vw !important; max-width: 100vw !important; max-height: 92vh !important; border-radius: 14px 14px 0 0 !important; border-bottom: none !important; }
                .tv-fm-header { padding: 9px 10px; gap: 8px; }
                .tv-fm-nav { width: 100%; justify-content: space-between; order: 3; }
                .tv-fm-tab { flex: 1; justify-content: center; padding: 6px 6px; font-size: 11px; }
                .tv-fm-body { padding: 10px; gap: 8px; }
                .tv-fm-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
                .tv-fm-grid-3, .tv-fm-grid-2 { grid-template-columns: 1fr !important; }
                .tv-fm-input { font-size: 14px; height: 34px; }
                .tv-fm-btn { height: 31px; }
                .tv-fm-btn-sm { height: 28px; }
                .tv-fm-search-wrap { max-width: none; }
            }
        `;
    }

    global.TVMt5FleetStyles = { FONT_STACK, SVG, esc, buildCss };
})(typeof window !== 'undefined' ? window : globalThis);
