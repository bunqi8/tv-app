/**
 * Unified P&L Analytics & Deep Order Breakdown Explorer (MT5 · FYERS · Paper)
 * Lazy-loaded strictly post-chart init to keep boot critical path zero-impact.
 */
(function (global) {
    'use strict';

    const SVG_ICO = {
        chart: '<svg width="13" height="13" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 13.5 6.8 9l3.2 2.8 5.5-6.3"/><path d="M12.5 5.5h3v3"/></svg>',
        csv: '<svg width="13" height="13" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3v8.5M5.8 8.5 9 11.7l3.2-3.2"/><path d="M3.5 14.5h11"/></svg>',
        sync: '<svg width="13" height="13" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 7A5.8 5.8 0 0 0 4.8 4.8L3 6.5M3 3.2v3.3h3.3"/><path d="M3.5 11a5.8 5.8 0 0 0 9.7 2.2L15 11.5M15 14.8v-3.3h-3.3"/></svg>',
        close: '<svg width="11" height="11" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg>'
    };

    function fmtCompactTick(v, sym = '₹') {
        const n = Number(v || 0);
        if (!Number.isFinite(n) || Math.abs(n) < 0.01) return `${sym}0`;
        const sign = n > 0 ? '+' : '-';
        const a = Math.abs(n);
        if (a >= 10000000) return `${sign}${sym}${(a / 10000000).toFixed(2)}Cr`;
        if (a >= 100000) return `${sign}${sym}${(a / 100000).toFixed(1)}L`;
        if (a >= 1000) return `${sign}${sym}${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k`;
        return `${sign}${sym}${a.toFixed(0)}`;
    }

    function ensurePnlStyles() {
        if (typeof document === 'undefined' || document.getElementById('tv-pnl-analytics-styles')) return;
        const st = document.createElement('style');
        st.id = 'tv-pnl-analytics-styles';
        st.textContent = `
            .tv-pnl-wrap {
                padding: 10px 14px 18px;
                display: flex;
                flex-direction: column;
                gap: 10px;
                box-sizing: border-box;
                width: 100%;
                min-width: 0;
            }
            .tv-pnl-sticky-kpis {
                display: none;
                position: sticky;
                top: 2px;
                z-index: 15;
                padding: 4px 7px;
                border-radius: 7px;
                align-items: center;
                justify-content: space-between;
                gap: 5px;
                overflow-x: auto;
                flex-wrap: nowrap;
                scrollbar-width: none;
                -webkit-overflow-scrolling: touch;
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                box-shadow: 0 3px 12px rgba(15, 23, 42, 0.12);
                box-sizing: border-box;
                max-width: 100%;
            }
            .tv-pnl-sticky-kpis::-webkit-scrollbar { display: none; }
            .tv-pnl-wrap.tv-pnl-past-kpis .tv-pnl-sticky-kpis {
                display: flex;
            }
            .tv-pnl-skpi-item {
                display: inline-flex;
                align-items: baseline;
                gap: 4px;
                white-space: nowrap;
                flex-shrink: 0;
                font-size: 10.5px;
                padding: 2px 6px;
                border-radius: 5px;
                font-variant-numeric: tabular-nums;
            }
            .tv-pnl-skpi-lbl {
                font-size: 9.5px;
                font-weight: 600;
                opacity: 0.72;
            }
            .tv-pnl-skpi-val {
                font-weight: 700;
            }
            .tv-pnl-official-bar {
                border-radius: 8px;
                padding: 8px 12px;
                display: flex;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 8px 12px;
                font-size: 11px;
                box-sizing: border-box;
            }
            .tv-pnl-official-metrics {
                display: flex;
                align-items: center;
                gap: 6px 12px;
                flex-wrap: wrap;
                min-width: 0;
            }
            .tv-pnl-official-actions {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-wrap: wrap;
                flex-shrink: 0;
            }
            .tv-pnl-kpi-grid {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(146px, 1fr));
                gap: 8px;
                width: 100%;
            }
            .tv-pnl-kpi-card {
                padding: 8px 10px;
                border-radius: 8px;
                min-width: 0;
                box-sizing: border-box;
            }
            .tv-pnl-grid-2 {
                display: grid;
                grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
                gap: 10px;
                width: 100%;
            }
            .tv-pnl-insights-grid {
                display: grid;
                grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                gap: 10px;
                width: 100%;
            }
            .tv-pnl-grid-3 {
                display: grid;
                grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.9fr) minmax(0, 1.45fr);
                gap: 10px;
                align-items: start;
                width: 100%;
            }
            .tv-pnl-grid-3.is-compact {
                grid-template-columns: minmax(0, 1fr) minmax(0, 1.45fr);
            }
            .tv-pnl-card {
                border-radius: 8px;
                min-width: 0;
                overflow: hidden;
                box-sizing: border-box;
            }
            .tv-pnl-chart-card {
                border-radius: 8px;
                padding: 10px 12px 8px;
                min-width: 0;
                overflow: hidden;
                box-sizing: border-box;
            }
            .tv-pnl-chart-frame {
                display: flex;
                align-items: stretch;
                gap: 6px;
                width: 100%;
                min-width: 0;
            }
            .tv-pnl-yaxis {
                width: 48px;
                flex-shrink: 0;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
                text-align: right;
                font-size: 9.5px;
                font-variant-numeric: tabular-nums;
                line-height: 1;
                padding: 2px 0;
                user-select: none;
            }
            .tv-pnl-plot-col {
                flex: 1 1 0%;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }
            .tv-pnl-xaxis {
                display: flex;
                justify-content: space-between;
                gap: 4px;
                margin-top: 4px;
                font-size: 9.5px;
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
                overflow: hidden;
                user-select: none;
            }
            .tv-bp-pnl-bar rect.tv-pnl-bar-fill {
                transition: opacity 0.12s ease, filter 0.12s ease;
            }
            .tv-bp-pnl-bar:hover rect.tv-pnl-bar-fill {
                filter: brightness(1.14);
                opacity: 1 !important;
            }
            .tv-pnl-tbl-scroll {
                overflow: auto;
                -webkit-overflow-scrolling: touch;
                width: 100%;
            }
            .tv-pnl-mini-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 8px;
                margin-top: 8px;
            }
            .tv-pnl-insight-tile {
                padding: 8px 10px;
                border-radius: 7px;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 3px;
                box-sizing: border-box;
            }
            .tv-pnl-insight-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                font-size: 10px;
                min-width: 0;
            }
            .tv-pnl-insight-sym {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                min-width: 0;
            }
            @media (max-width: 1080px) {
                .tv-pnl-grid-3 {
                    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                }
                .tv-pnl-grid-3 > :last-child {
                    grid-column: 1 / -1;
                }
                .tv-pnl-grid-3.is-compact {
                    grid-template-columns: minmax(0, 1fr);
                }
            }
            @media (max-width: 860px) {
                .tv-pnl-grid-2,
                .tv-pnl-insights-grid,
                .tv-pnl-grid-3 {
                    grid-template-columns: minmax(0, 1fr);
                }
                .tv-pnl-grid-3 > :last-child {
                    grid-column: auto;
                }
            }
            .tv-pnl-mob-pills {
                display: none;
            }
            .tv-pnl-detail-metrics-grid {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
                gap: 8px;
                font-size: 11.5px;
            }
            .tv-pnl-detail-fees-grid {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
                gap: 6px;
                font-size: 11px;
            }
            .tv-pnl-mob-only-cell,
            .tv-pnl-mob-trade-meta {
                display: none;
            }
            @media (max-width: 720px) {
                .tv-pnl-wrap {
                    padding: 6px 8px 12px;
                    gap: 6px;
                }
                .tv-pnl-official-bar {
                    padding: 5px 8px;
                    gap: 4px 8px;
                    font-size: 10px;
                    line-height: 1.35;
                }
                .tv-pnl-kpi-grid {
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                    gap: 5px;
                }
                .tv-pnl-kpi-card {
                    padding: 5px 7px;
                }
                .tv-pnl-chart-card {
                    padding: 6px 8px 5px;
                }
                .tv-pnl-yaxis {
                    width: 38px;
                    font-size: 9px;
                }
                .tv-pnl-mini-grid {
                    gap: 5px;
                    margin-top: 5px;
                }
                .tv-pnl-insight-tile {
                    padding: 6px 7px;
                    gap: 2px;
                }
                .tv-pnl-mob-pills {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    overflow-x: auto;
                    flex-wrap: nowrap;
                    padding: 1px 0;
                    scrollbar-width: none;
                    -webkit-overflow-scrolling: touch;
                }
                .tv-pnl-mob-pills::-webkit-scrollbar { display: none; }
                .tv-pnl-mob-sec-btn {
                    flex-shrink: 0;
                    height: 23px !important;
                    min-block-size: 23px !important;
                    padding: 0 8px !important;
                    font-size: 10.5px !important;
                    border-radius: 999px !important;
                }
                .tv-pnl-wrap[data-mob-sec="charts"] .tv-pnl-sec-official,
                .tv-pnl-wrap[data-mob-sec="charts"] .tv-pnl-sec-kpis,
                .tv-pnl-wrap[data-mob-sec="charts"] .tv-pnl-grid-3 { display: none !important; }
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-sec-official,
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-sec-kpis,
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-sec-charts,
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-insights-grid,
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-sec-symbols,
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-sec-trades { display: none !important; }
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-sec-official,
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-sec-kpis,
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-sec-charts,
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-insights-grid,
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-sec-summary,
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-sec-trades { display: none !important; }
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-sec-official,
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-sec-kpis,
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-sec-charts,
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-insights-grid,
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-sec-summary,
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-sec-symbols { display: none !important; }
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-tbl-scroll,
                .tv-pnl-wrap[data-mob-sec="symbols"] .tv-pnl-tbl-scroll,
                .tv-pnl-wrap[data-mob-sec="trades"] .tv-pnl-tbl-scroll { max-height: none !important; }
                .tv-pnl-tbl-scroll { overflow-x: hidden !important; }
                .tv-pnl-mob-tbl,
                .tv-pnl-mob-tbl tbody {
                    display: block !important;
                    width: 100% !important;
                    min-width: 0 !important;
                }
                .tv-pnl-mob-tbl thead { display: none !important; }
                .tv-pnl-mob-tbl td { border-bottom: none !important; padding: 0 !important; min-width: 0; }
                .tv-pnl-tbl-summary tbody tr {
                    display: grid !important;
                    grid-template-columns: auto auto auto minmax(0, 1fr);
                    gap: 2px 10px;
                    padding: 6px 9px;
                    border-bottom: 1px solid rgba(128,128,128,0.16);
                    align-items: baseline;
                }
                .tv-pnl-tbl-summary td[data-col="period"] { grid-column: 1 / 4; grid-row: 1; font-size: 11.5px; }
                .tv-pnl-tbl-summary td[data-col="net"] { grid-column: 4; grid-row: 1; justify-self: end; text-align: right; font-size: 11.5px; }
                .tv-pnl-tbl-summary td[data-col="trades"] { grid-column: 1; grid-row: 2; font-size: 10px; opacity: 0.8; }
                .tv-pnl-tbl-summary td[data-col="trades"]::after { content: " trd"; opacity: 0.7; }
                .tv-pnl-tbl-summary td[data-col="wr"] { grid-column: 2; grid-row: 2; font-size: 10px; opacity: 0.8; }
                .tv-pnl-tbl-summary td[data-col="gross"] { grid-column: 3; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-summary td[data-col="chg"] { grid-column: 4; grid-row: 2; justify-self: end; text-align: right; font-size: 10px; }
                .tv-pnl-tbl-sym tbody tr {
                    display: grid !important;
                    grid-template-columns: auto auto minmax(0, 1fr) auto;
                    gap: 3px 8px;
                    padding: 6px 9px;
                    border-bottom: 1px solid rgba(128,128,128,0.16);
                    align-items: center;
                }
                .tv-pnl-tbl-sym td[data-col="sym"] { grid-column: 1 / 4; grid-row: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; }
                .tv-pnl-tbl-sym td[data-col="net"] { grid-column: 4; grid-row: 1; justify-self: end; text-align: right; white-space: nowrap; font-size: 11.5px; }
                .tv-pnl-tbl-sym td[data-col="trades"] { grid-column: 1; grid-row: 2; font-size: 10px; opacity: 0.8; white-space: nowrap; }
                .tv-pnl-tbl-sym td[data-col="trades"]::after { content: " trd"; opacity: 0.7; }
                .tv-pnl-tbl-sym td[data-col="wr"] { grid-column: 2; grid-row: 2; font-size: 10px; opacity: 0.8; white-space: nowrap; }
                .tv-pnl-tbl-sym td[data-col="wr"]::after { content: " win"; opacity: 0.7; }
                .tv-pnl-tbl-sym td[data-col="gross"] { display: block !important; grid-column: 3; grid-row: 2; font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
                .tv-pnl-tbl-sym td[data-col="chg"] { grid-column: 4; grid-row: 2; justify-self: end; text-align: right; font-size: 10px; white-space: nowrap; }
                .tv-pnl-tbl-trades tbody tr.tv-bp-pnl-trade-row {
                    display: grid !important;
                    grid-template-columns: auto minmax(0, 1fr) auto;
                    gap: 3px 8px;
                    padding: 7px 9px;
                    border-bottom: 1px solid rgba(128,128,128,0.16);
                    align-items: center;
                }
                .tv-pnl-tbl-trades td[data-col="sym"] { grid-column: 1 / 3; grid-row: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; }
                .tv-pnl-tbl-trades td[data-col="net"] { grid-column: 3; grid-row: 1; justify-self: end; text-align: right; white-space: nowrap; font-size: 12px; }
                .tv-pnl-tbl-trades td[data-col="side"] { grid-column: 1; grid-row: 2; white-space: nowrap; font-size: 10.5px; }
                .tv-pnl-tbl-trades td[data-col="px"] { grid-column: 2; grid-row: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; }
                .tv-pnl-tbl-trades td[data-col="chg"] { grid-column: 3; grid-row: 2; justify-self: end; text-align: right; white-space: nowrap; font-size: 10px; }
                .tv-pnl-tbl-trades td[data-col="act"] { grid-column: 1 / 4; grid-row: 3; display: flex; align-items: center; justify-content: flex-end; gap: 6px; padding-top: 2px !important; }
                .tv-pnl-mob-trade-meta { display: inline-flex !important; align-items: center; gap: 5px; margin-right: auto; font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; font-variant-numeric: tabular-nums; }
                .tv-bp-pnl-detail { padding: 8px 9px !important; gap: 8px !important; }
                .tv-pnl-detail-metrics-grid,
                .tv-pnl-detail-fees-grid {
                    grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
                    gap: 4px !important;
                    font-size: 10px !important;
                }
                .tv-pnl-detail-metrics-grid > div,
                .tv-pnl-detail-fees-grid > div {
                    padding: 4px 6px !important;
                }
                .tv-pnl-tbl-orders tbody tr {
                    display: grid !important;
                    grid-template-columns: auto auto minmax(0, 1fr) auto;
                    gap: 2px 8px;
                    padding: 6px 8px;
                    border-bottom: 1px solid rgba(128,128,128,0.16);
                    align-items: baseline;
                }
                .tv-pnl-tbl-orders td[data-col="ord"] { grid-column: 1 / 4; grid-row: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
                .tv-pnl-tbl-orders td[data-col="fee"] { grid-column: 4; grid-row: 1; justify-self: end; text-align: right; font-size: 11px; }
                .tv-pnl-tbl-orders td[data-col="side"] { grid-column: 1; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-orders td[data-col="qty"] { grid-column: 2; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-orders td[data-col="px"] { grid-column: 3; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-orders td[data-col="val"] { grid-column: 4; grid-row: 2; justify-self: end; text-align: right; font-size: 10px; }
                .tv-pnl-tbl-orders td[data-col="time"] { grid-column: 1 / 5; grid-row: 3; font-size: 9.5px; }
                .tv-pnl-tbl-legs tbody tr.tv-bp-detail-leg-row {
                    display: grid !important;
                    grid-template-columns: auto auto auto minmax(0, 1fr);
                    gap: 2px 8px;
                    padding: 6px 8px;
                    border-bottom: 1px solid rgba(128,128,128,0.16);
                    align-items: center;
                }
                .tv-pnl-tbl-legs td[data-col="fill"] { grid-column: 1 / 4; grid-row: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
                .tv-pnl-tbl-legs td[data-col="fee"] { grid-column: 4; grid-row: 1; justify-self: end; text-align: right; font-size: 11px; }
                .tv-pnl-tbl-legs td[data-col="side"] { grid-column: 1; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-legs td[data-col="qty"] { grid-column: 2; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-legs td[data-col="px"] { grid-column: 3; grid-row: 2; font-size: 10px; }
                .tv-pnl-tbl-legs td[data-col="val"] { grid-column: 4; grid-row: 2; justify-self: end; text-align: right; font-size: 10px; }
                .tv-pnl-tbl-legs td[data-col="time"] { grid-column: 1 / 3; grid-row: 3; font-size: 9.5px; }
                .tv-pnl-tbl-legs td[data-col="act"] { grid-column: 3 / 5; grid-row: 3; justify-self: end; }
            }
        `;
        document.head.appendChild(st);
    }

    function escHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtNum(v, dec = 2) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '0.00';
        return n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    }

    function fmtSigned(v, sym = '₹', dec = 2) {
        const n = Number(v || 0);
        if (!Number.isFinite(n) || Math.abs(n) < 0.0005) return `${sym}0.00`;
        const sign = n > 0 ? '+' : '-';
        return `${sign}${sym}${fmtNum(Math.abs(n), dec)}`;
    }

    function toMs(raw) {
        const n = Number(raw || 0);
        if (!(n > 0)) return 0;
        return n > 1e11 ? n : n * 1000;
    }

    function getTzDateParts(ms, tzMode, serverOffSec = 0) {
        let adjMs = ms;
        if (tzMode === 'ist') adjMs = ms + 19800000;
        else if (tzMode === 'server') adjMs = ms + (Number(serverOffSec || 0) * 1000);
        const d = new Date(adjMs);
        return {
            year: d.getUTCFullYear(),
            month: d.getUTCMonth() + 1,
            day: d.getUTCDate(),
            dow: d.getUTCDay(), // 0 Sun .. 6 Sat
            isoDate: d.toISOString().slice(0, 10)
        };
    }

    const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function getPeriodMeta(ms, granularity, tzMode, serverOffSec) {
        const p = getTzDateParts(ms, tzMode, serverOffSec);
        if (granularity === 'day') {
            return {
                key: p.isoDate,
                label: `${String(p.day).padStart(2, '0')} ${MONTHS_SHORT[p.month - 1]} ${p.year}`,
                shortLabel: `${p.day} ${MONTHS_SHORT[p.month - 1]}`,
                sortVal: Date.parse(p.isoDate)
            };
        }
        if (granularity === 'week') {
            const diffToMon = (p.dow + 6) % 7;
            const monMs = Date.UTC(p.year, p.month - 1, p.day) - (diffToMon * 86400000);
            const sunMs = monMs + (6 * 86400000);
            const md = new Date(monMs);
            const sd = new Date(sunMs);
            const mIso = md.toISOString().slice(0, 10);
            const mLbl = `${md.getUTCDate()} ${MONTHS_SHORT[md.getUTCMonth()]}`;
            const sLbl = `${sd.getUTCDate()} ${MONTHS_SHORT[sd.getUTCMonth()]}`;
            return {
                key: `W:${mIso}`,
                label: `${mLbl} – ${sLbl} ${md.getUTCFullYear()}`,
                shortLabel: mLbl,
                sortVal: monMs
            };
        }
        if (granularity === 'month') {
            const ym = `${p.year}-${String(p.month).padStart(2, '0')}`;
            return {
                key: `M:${ym}`,
                label: `${MONTHS_SHORT[p.month - 1]} ${p.year}`,
                shortLabel: `${MONTHS_SHORT[p.month - 1]} ${String(p.year).slice(-2)}`,
                sortVal: Date.UTC(p.year, p.month - 1, 1)
            };
        }
        // year (Indian FY label if FYERS / IST context alongside calendar year)
        const fyStart = p.month >= 4 ? p.year : (p.year - 1);
        return {
            key: `Y:${p.year}`,
            label: `${p.year} (FY ${fyStart}-${String(fyStart + 1).slice(-2)})`,
            shortLabel: String(p.year),
            sortVal: Date.UTC(p.year, 0, 1)
        };
    }

    function normalizeRowsForAnalytics(brokerKey, rows) {
        const out = [];
        for (let i = 0; i < (rows || []).length; i++) {
            const r = rows[i];
            if (!r || r.kind === 'balance' || r.kind === 'ledger') continue;
            if (r.isOpenInventory || r.isPriorWindowExit) continue;
            if (r.isExpiredContract && Number(r.close_price || 0) === 0 && Number(r.gross_profit || 0) === 0) continue;
            const tMs = toMs(r.closeTime || r.close_ts || r.close_time || r.lastFillTime || r.time || r.openTime || r.open_ts || r.open_time || 0);
            if (!(tMs > 0)) continue;
            const net = Number(r.profit || 0);
            const gross = Number(r.gross_profit != null ? r.gross_profit : net);
            const charges = brokerKey === 'fyers'
                ? Math.abs(Number(r.commission || 0))
                : Math.abs(Number(r.commission || 0) + Number(r.swap || 0));
            out.push({
                idx: i,
                row: r,
                tMs,
                net,
                gross,
                charges
            });
        }
        return out;
    }

    function computeAggregate(items, granularity, tzMode, serverOffSec) {
        const periodMap = new Map();
        let totalNet = 0;
        let totalGross = 0;
        let totalCharges = 0;
        let winCount = 0;
        let lossCount = 0;
        let winSum = 0;
        let lossSum = 0;

        const chron = items.slice().sort((a, b) => a.tMs - b.tMs);
        let peakEq = 0;
        let minEq = 0;
        let runEq = 0;
        let maxDd = 0;
        let curWinStrk = 0;
        let curLossStrk = 0;
        let maxWinStreak = 0;
        let maxLossStreak = 0;
        let bestTrade = null;
        let worstTrade = null;
        let durSum = 0;
        let durCnt = 0;
        const buyStats = { count: 0, wins: 0, net: 0 };
        const sellStats = { count: 0, wins: 0, net: 0 };
        const chargeMix = { brokerage: 0, stt: 0, otherTax: 0, gst: 0, total: 0 };
        const equityPoints = [];

        const dayPmCache = new Map();
        const offsetMs = tzMode === 'ist' ? 19800000 : (tzMode === 'server' ? (Number(serverOffSec || 0) * 1000) : 0);

        for (const it of chron) {
            totalNet += it.net;
            totalGross += it.gross;
            totalCharges += it.charges;
            if (it.net > 0) {
                winCount++;
                winSum += it.net;
                curWinStrk++;
                curLossStrk = 0;
                if (curWinStrk > maxWinStreak) maxWinStreak = curWinStrk;
            } else if (it.net < 0) {
                lossCount++;
                lossSum += Math.abs(it.net);
                curLossStrk++;
                curWinStrk = 0;
                if (curLossStrk > maxLossStreak) maxLossStreak = curLossStrk;
            }
            if (!bestTrade || it.net > bestTrade.net) bestTrade = { symbol: it.row.symbol || '', net: it.net };
            if (!worstTrade || it.net < worstTrade.net) worstTrade = { symbol: it.row.symbol || '', net: it.net };
            const dMs = Number(it.row.durationMs || 0);
            if (dMs > 0) { durSum += dMs; durCnt++; }
            const sideU = String(it.row.type || '').toUpperCase();
            const sb = sideU === 'SELL' ? sellStats : buyStats;
            sb.count++;
            sb.net += it.net;
            if (it.net > 0) sb.wins++;
            const cb = it.row.chargesBreakdown;
            if (cb) {
                chargeMix.brokerage += Number(cb.brokerage || 0);
                chargeMix.stt += Number(cb.stt || 0);
                chargeMix.otherTax += Number(cb.transaction || 0) + Number(cb.stamp || 0) + Number(cb.sebi || 0) + Number(cb.ipft || 0);
                chargeMix.gst += Number(cb.gst || 0);
                chargeMix.total += Number(cb.total || 0);
            }

            runEq += it.net;
            if (runEq > peakEq) peakEq = runEq;
            if (runEq < minEq) minEq = runEq;
            const dd = peakEq - runEq;
            if (dd > maxDd) maxDd = dd;
            equityPoints.push({
                tMs: it.tMs,
                eq: runEq,
                peak: peakEq,
                dd,
                sym: it.row.symbol,
                type: sideU,
                lots: Number(it.row.lots || 0),
                net: it.net
            });

            const dayInt = Math.floor((it.tMs + offsetMs) / 86400000);
            let pm = dayPmCache.get(dayInt);
            if (!pm) {
                pm = getPeriodMeta(it.tMs, granularity, tzMode, serverOffSec);
                dayPmCache.set(dayInt, pm);
            }
            let b = periodMap.get(pm.key);
            if (!b) {
                b = {
                    key: pm.key,
                    label: pm.label,
                    shortLabel: pm.shortLabel,
                    sortVal: pm.sortVal,
                    trades: [],
                    net: 0,
                    gross: 0,
                    charges: 0,
                    wins: 0,
                    losses: 0,
                    best: -Infinity,
                    worst: Infinity
                };
                periodMap.set(pm.key, b);
            }
            b.trades.push(it.row);
            b.net += it.net;
            b.gross += it.gross;
            b.charges += it.charges;
            if (it.net > 0) b.wins++;
            else if (it.net < 0) b.losses++;
            if (it.net > b.best) b.best = it.net;
            if (it.net < b.worst) b.worst = it.net;
        }

        const periodsAsc = Array.from(periodMap.values()).sort((a, b) => a.sortVal - b.sortVal);
        const periodsDesc = periodsAsc.slice().reverse();
        let profitablePeriods = 0;
        let losingPeriods = 0;
        for (const b of periodsAsc) {
            b.trades.sort((a, x) => toMs(x.closeTime || x.close_ts || x.close_time || x.lastFillTime || x.time || x.openTime || x.open_ts || x.open_time) - toMs(a.closeTime || a.close_ts || a.close_time || a.lastFillTime || a.time || a.openTime || a.open_ts || a.open_time));
            if (b.best === -Infinity) b.best = 0;
            if (b.worst === Infinity) b.worst = 0;
            if (b.net > 0.005) profitablePeriods++;
            else if (b.net < -0.005) losingPeriods++;
        }

        const totalTrades = chron.length;
        const winRate = totalTrades > 0 ? (winCount / totalTrades) * 100 : 0;
        const profitFactor = lossSum > 0 ? (winSum / lossSum) : (winSum > 0 ? Infinity : 0);
        const avgWin = winCount > 0 ? (winSum / winCount) : 0;
        const avgLoss = lossCount > 0 ? (-lossSum / lossCount) : 0;
        const expectancy = totalTrades > 0 ? (totalNet / totalTrades) : 0;
        const recoveryFactor = maxDd > 0 ? (totalNet / maxDd) : (totalNet > 0 ? Infinity : 0);
        const avgDurationMs = durCnt > 0 ? Math.round(durSum / durCnt) : 0;
        const currentDd = Math.max(0, peakEq - runEq);
        let bestPeriod = null;
        let worstPeriod = null;
        for (const p of periodsAsc) {
            if (!bestPeriod || p.net > bestPeriod.net) bestPeriod = p;
            if (!worstPeriod || p.net < worstPeriod.net) worstPeriod = p;
        }

        return {
            totalNet, totalGross, totalCharges, totalTrades,
            winCount, lossCount, winRate, profitFactor, avgWin, avgLoss,
            maxDd, currentDd, peakEq, minEq, expectancy, recoveryFactor,
            maxWinStreak, maxLossStreak, bestTrade, worstTrade,
            buyStats, sellStats, avgDurationMs, profitablePeriods, losingPeriods, chargeMix,
            bestPeriod, worstPeriod, periodsAsc, periodsDesc, equityPoints
        };
    }

    function renderBarSvg(periodsAsc, selectedKey, sym, theme, chartH = 180) {
        if (!periodsAsc.length) {
            return `<div style="height:${chartH}px;display:flex;align-items:center;justify-content:center;color:${theme.muted};font-size:11.5px;">No closed trades in this range</div>`;
        }
        const W = 1000;
        const H = 200;
        const shown = periodsAsc.slice(-180);
        const maxPos = Math.max(0, ...shown.map((b) => b.net));
        const minNeg = Math.min(0, ...shown.map((b) => b.net));
        const yMax = maxPos > 0 ? maxPos : (minNeg < 0 ? Math.abs(minNeg) * 0.15 : 1);
        const yMin = minNeg < 0 ? minNeg : (maxPos > 0 ? -maxPos * 0.08 : -1);
        const span = Math.max(1e-6, yMax - yMin);
        const yOf = (v) => 6 + ((yMax - v) / span) * (H - 12);
        const zeroY = yOf(0);
        const slotW = W / shown.length;
        const barW = Math.max(2.2, Math.min(44, slotW * 0.70));

        const barsSvg = shown.map((b, i) => {
            const x = (i * slotW) + ((slotW - barW) / 2);
            const valY = yOf(b.net);
            const isPos = b.net >= 0;
            const y = isPos ? valY : zeroY;
            const hPx = Math.max(3, Math.abs(valY - zeroY));
            const col = isPos ? '#089981' : '#f23645';
            const isSel = selectedKey && b.key === selectedKey;
            const op = selectedKey ? (isSel ? '1' : '0.38') : '0.9';
            const stroke = isSel ? `stroke="${theme.accent}" stroke-width="2" vector-effect="non-scaling-stroke"` : '';
            const tip = `${b.label} · Net ${fmtSigned(b.net, sym)} | Gross ${fmtSigned(b.gross, sym)} | Charges -${sym}${fmtNum(b.charges)} | ${b.trades.length} trades`;
            return `
                <g class="tv-bp-pnl-bar" data-period-key="${escHtml(b.key)}" data-tv-tooltip="${escHtml(tip)}" style="cursor:pointer;">
                    <rect x="${(i * slotW).toFixed(2)}" y="0" width="${slotW.toFixed(2)}" height="${H}" fill="transparent"></rect>
                    <rect class="tv-pnl-bar-fill" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${hPx.toFixed(2)}" fill="${col}" opacity="${op}" ${stroke}></rect>
                </g>
            `;
        }).join('');

        const midY1 = yOf(yMax * 0.5);
        const midY2 = yOf(yMin * 0.5);
        const tickIdxs = [];
        const tickCount = Math.min(6, shown.length);
        if (tickCount === 1) {
            tickIdxs.push(0);
        } else {
            for (let t = 0; t < tickCount; t++) {
                tickIdxs.push(Math.round((t / (tickCount - 1)) * (shown.length - 1)));
            }
        }
        const xTicksHtml = Array.from(new Set(tickIdxs)).map((idx) => `<span>${escHtml(shown[idx].shortLabel)}</span>`).join('');

        return `
            <div class="tv-pnl-chart-frame">
                <div class="tv-pnl-yaxis" style="height:${chartH}px;color:${theme.muted};">
                    <span>${escHtml(fmtCompactTick(yMax, sym))}</span>
                    <span>${escHtml(yMax > 0 && yMin < 0 ? `${sym}0` : fmtCompactTick((yMax + yMin) / 2, sym))}</span>
                    <span>${escHtml(fmtCompactTick(yMin, sym))}</span>
                </div>
                <div class="tv-pnl-plot-col">
                    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${chartH}px;display:block;">
                        <line x1="0" y1="${midY1.toFixed(1)}" x2="${W}" y2="${midY1.toFixed(1)}" stroke="${theme.border}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3,4" vector-effect="non-scaling-stroke"></line>
                        <line x1="0" y1="${midY2.toFixed(1)}" x2="${W}" y2="${midY2.toFixed(1)}" stroke="${theme.border}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3,4" vector-effect="non-scaling-stroke"></line>
                        <line x1="0" y1="${zeroY.toFixed(1)}" x2="${W}" y2="${zeroY.toFixed(1)}" stroke="${theme.border}" stroke-width="1.2" stroke-dasharray="4,3" vector-effect="non-scaling-stroke"></line>
                        ${barsSvg}
                    </svg>
                    <div class="tv-pnl-xaxis" style="color:${theme.muted};">${xTicksHtml}</div>
                </div>
            </div>
        `;
    }

    function renderEquitySvg(equityPoints, sym, theme, chartH = 180) {
        if (!equityPoints.length) {
            return `<div style="height:${chartH}px;display:flex;align-items:center;justify-content:center;color:${theme.muted};font-size:11.5px;">Equity curve appears after closed trades</div>`;
        }
        const W = 1000;
        const H = 200;
        const pts = [{ eq: 0, peak: 0, tMs: equityPoints[0].tMs }, ...equityPoints];
        const minV = Math.min(0, ...pts.map((p) => p.eq));
        const maxV = Math.max(0, ...pts.map((p) => p.eq));
        const span = Math.max(1e-6, maxV - minV);
        const yOf = (v) => 8 + ((maxV - v) / span) * (H - 16);
        const xOf = (i) => (pts.length > 1 ? (i / (pts.length - 1)) * W : W / 2);

        const coords = pts.map((p, i) => `${xOf(i).toFixed(2)},${yOf(p.eq).toFixed(2)}`);
        const peakCoords = pts.map((p, i) => `${xOf(i).toFixed(2)},${yOf(p.peak != null ? p.peak : p.eq).toFixed(2)}`);
        const zeroY = yOf(0);
        const areaCoords = [`${xOf(0).toFixed(2)},${zeroY.toFixed(2)}`, ...coords, `${xOf(pts.length - 1).toFixed(2)},${zeroY.toFixed(2)}`].join(' ');
        const ddAreaCoords = [...peakCoords, ...coords.slice().reverse()].join(' ');
        const endEq = pts[pts.length - 1].eq;
        const lineCol = endEq >= 0 ? '#089981' : '#f23645';
        const areaCol = endEq >= 0 ? 'rgba(8,153,129,0.16)' : 'rgba(242,54,69,0.14)';
        const startLbl = (() => {
            const d = getTzDateParts(pts[0].tMs, 'ist');
            return `${d.day} ${MONTHS_SHORT[d.month - 1]}`;
        })();
        const midLbl = (() => {
            const d = getTzDateParts(pts[Math.floor((pts.length - 1) / 2)].tMs, 'ist');
            return `${d.day} ${MONTHS_SHORT[d.month - 1]}`;
        })();
        const endLbl = (() => {
            const d = getTzDateParts(pts[pts.length - 1].tMs, 'ist');
            return `${d.day} ${MONTHS_SHORT[d.month - 1]}`;
        })();

        return `
            <div class="tv-pnl-chart-frame">
                <div class="tv-pnl-yaxis" style="height:${chartH}px;color:${theme.muted};">
                    <span>${escHtml(fmtCompactTick(maxV, sym))}</span>
                    <span>${escHtml(maxV > 0 && minV < 0 ? `${sym}0` : fmtCompactTick((maxV + minV) / 2, sym))}</span>
                    <span>${escHtml(fmtCompactTick(minV, sym))}</span>
                </div>
                <div class="tv-pnl-plot-col">
                    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${chartH}px;display:block;">
                        <line x1="0" y1="${(H * 0.25).toFixed(1)}" x2="${W}" y2="${(H * 0.25).toFixed(1)}" stroke="${theme.border}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="3,4" vector-effect="non-scaling-stroke"></line>
                        <line x1="0" y1="${(H * 0.75).toFixed(1)}" x2="${W}" y2="${(H * 0.75).toFixed(1)}" stroke="${theme.border}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="3,4" vector-effect="non-scaling-stroke"></line>
                        <line x1="0" y1="${zeroY.toFixed(1)}" x2="${W}" y2="${zeroY.toFixed(1)}" stroke="${theme.border}" stroke-width="1.2" stroke-dasharray="4,3" vector-effect="non-scaling-stroke"></line>
                        <polygon points="${ddAreaCoords}" fill="rgba(242,54,69,0.09)"></polygon>
                        <polygon points="${areaCoords}" fill="${areaCol}"></polygon>
                        <polyline points="${peakCoords.join(' ')}" fill="none" stroke="${theme.muted}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2,3" vector-effect="non-scaling-stroke"></polyline>
                        <polyline points="${coords.join(' ')}" fill="none" stroke="${lineCol}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></polyline>
                    </svg>
                    <div class="tv-pnl-xaxis" style="color:${theme.muted};">
                        <span>${escHtml(startLbl)}</span>
                        <span>${escHtml(midLbl)}</span>
                        <span>${escHtml(endLbl)}</span>
                    </div>
                </div>
            </div>
        `;
    }

    function buildOrderGroups(item, brokerKey, snap) {
        const legs = Array.isArray(item.legs) && item.legs.length ? item.legs : [item];
        const ordHist = (snap && (snap.historyOrders || snap.allOrders)) || [];
        const ordMetaMap = new Map();
        for (const o of ordHist) {
            const k = String(o.id_fyers || o.id || '');
            if (k) ordMetaMap.set(k, o);
        }

        const groups = new Map();
        const plan = (window.FyersAPI && typeof window.FyersAPI.getRatePlan === 'function') ? window.FyersAPI.getRatePlan() : 'standard';
        const hasCalc = brokerKey === 'fyers' && window.FyersAPI && typeof window.FyersAPI.calculateBrokerage === 'function';

        for (const lg of legs) {
            const oid = String(lg.orderNumber || lg.order || lg.ticket || `fill_${groups.size}`);
            let g = groups.get(oid);
            if (!g) {
                const meta = ordMetaMap.get(oid) || null;
                const s = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                g = {
                    oid,
                    side: s,
                    meta,
                    qty: 0,
                    val: 0,
                    weight: 0,
                    charge: 0,
                    time: Number(lg.time || lg.updatedAtMs || 0),
                    ref: lg,
                    fills: []
                };
                groups.set(oid, g);
            }
            const q = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
            const p = Number(lg.tradePrice || lg.price || lg.close_price || lg.open_price || 0);
            const v = Number(lg.tradeValue || 0) || (q * p);
            g.qty += q;
            g.val += v;
            const w = lg._chargeWeight != null ? Number(lg._chargeWeight) : 1;
            g.weight = lg._chargeWeight != null ? (g.weight + w) : 1;
            g.charge += Number(lg._estCharge || 0);
            if (Array.isArray(lg.fills) && lg.fills.length) {
                for (const rf of lg.fills) g.fills.push(rf);
            } else {
                g.fills.push(lg);
            }
        }

        const list = [];
        for (const g of groups.values()) {
            const avgPx = g.qty > 0 ? (g.val / g.qty) : 0;
            const ordW = Math.min(1, Math.max(0.0001, g.weight || 1));
            const isSynth = /^[A-Z]{2}\d{5,}0{4,}$/i.test(g.oid) || /^EXP_/i.test(g.oid);
            const isExpiryZero = isSynth && avgPx === 0;
            const zeroBrokerage = isSynth && avgPx > 0;
            let brk = null;
            const refBrk = g.ref && (g.ref._orderChargeBrk || g.ref.chargesBreakdown);
            if (refBrk && (refBrk.calibratedOfficial || !hasCalc || g.fills.length > 0)) {
                brk = { ...refBrk };
            } else if (hasCalc) {
                const fullTurn = isExpiryZero ? 0 : (ordW < 0.9999 ? (g.val / ordW) : g.val);
                const rawBrk = window.FyersAPI.calculateBrokerage({
                    symbol: item.symbol || g.ref.symbol || '',
                    exchange: g.ref.exchange || item.exchange || 0,
                    segment: g.ref.segment || item.segment || 0,
                    productType: g.ref.productType || item.productType || '',
                    buyTurnover: (!isExpiryZero && g.side === 'BUY') ? fullTurn : 0,
                    sellTurnover: (!isExpiryZero && g.side === 'SELL') ? fullTurn : 0,
                    buyOrderCount: (!isExpiryZero && !zeroBrokerage && g.side === 'BUY') ? 1 : 0,
                    sellOrderCount: (!isExpiryZero && !zeroBrokerage && g.side === 'SELL') ? 1 : 0,
                    plan,
                    contractNote: true,
                    tradeDate: Number(g.time || (g.ref && (g.ref.time || g.ref.updatedAtMs)) || 0),
                    zeroBrokerage: isExpiryZero || zeroBrokerage
                });
                if (ordW < 0.9999 && rawBrk) {
                    const r2 = (n) => Math.round((Number(n) || 0) * ordW * 100) / 100;
                    brk = {
                        ...rawBrk,
                        turnover: r2(rawBrk.turnover),
                        brokerage: r2(rawBrk.brokerage),
                        transaction: r2(rawBrk.transaction),
                        stt: r2(rawBrk.stt),
                        stamp: r2(rawBrk.stamp),
                        sebi: r2(rawBrk.sebi),
                        ipft: r2(rawBrk.ipft),
                        gst: r2(rawBrk.gst),
                        total: r2(rawBrk.total)
                    };
                } else {
                    brk = rawBrk;
                }
            }
            list.push({
                ...g,
                avgPx,
                brk,
                effectiveCharge: brk ? brk.total : g.charge
            });
        }
        return list;
    }

    function renderDetailInspectorHtml({ brokerKey, item, snap, theme, formatTime, fmtDur, inspectReturnContext = null }) {
        const sym = snap ? (snap.currencySym || '₹') : '₹';
        const isFyers = brokerKey === 'fyers';
        const pxDec = isFyers ? 2 : 3;
        const qtyDec = isFyers ? 0 : 2;
        const net = Number(item.profit || 0);
        const gross = Number(item.gross_profit != null ? item.gross_profit : net);
        const charges = isFyers ? Math.abs(Number(item.commission || 0)) : Math.abs(Number(item.commission || 0) + Number(item.swap || 0));
        const netCol = net >= 0 ? '#089981' : '#f23645';
        const brk = item.chargesBreakdown;
        const orderGroups = buildOrderGroups(item, brokerKey, snap);
        const legs = Array.isArray(item.fills) && item.fills.length ? item.fills : (Array.isArray(item.legs) && item.legs.length ? item.legs : [item]);
        const qtyBase = Number(item.totalEntryQty || item.lots || 0);
        const ptsBreakEven = qtyBase > 0 ? (charges / qtyBase) : 0;
        const ptsCaptured = Number(item.open_price) > 0 && Number(item.close_price) > 0
            ? ((String(item.type || '').toUpperCase() === 'SELL' ? (item.open_price - item.close_price) : (item.close_price - item.open_price)))
            : 0;
        const durStr = fmtDur ? fmtDur(item.durationMs) : '—';

        // Also compute alternative Standard vs Prime comparison when on FYERS
        let primeComp = null;
        if (isFyers && brk && window.FyersAPI && typeof window.FyersAPI.calculateBrokerage === 'function') {
            const altPlan = brk.plan === 'prime' ? 'standard' : 'prime';
            let altTotal = 0;
            for (const og of orderGroups) {
                const rawAlt = window.FyersAPI.calculateBrokerage({
                    symbol: item.symbol || '',
                    exchange: og.ref.exchange || item.exchange || 0,
                    segment: og.ref.segment || item.segment || 0,
                    productType: og.ref.productType || item.productType || '',
                    buyTurnover: og.side === 'BUY' ? og.val : 0,
                    sellTurnover: og.side === 'SELL' ? og.val : 0,
                    plan: altPlan,
                    contractNote: true
                });
                altTotal += rawAlt ? rawAlt.total : 0;
            }
            primeComp = { altPlan, altTotal: Math.round(altTotal * 100) / 100 };
        }

        const feeRowsHtml = brk ? `
            <div style="padding:10px 12px;border:1px solid ${theme.border};border-radius:7px;background:${theme.subBg};">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                    <strong style="font-size:12px;">FYERS Calculator Itemized Breakdown (${escHtml(String(brk.plan || 'standard').toUpperCase())} · ₹${brk.capPerOrder || 20}/ord)</strong>
                    ${primeComp ? `<span style="font-size:11px;color:${theme.muted};">${primeComp.altPlan.toUpperCase()} would be <strong>${sym}${fmtNum(primeComp.altTotal, 2)}</strong></span>` : ''}
                </div>
                <div class="tv-pnl-detail-fees-grid">
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">Turnover</div><strong>${sym}${fmtNum(brk.turnover, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">Brokerage</div><strong>${sym}${fmtNum(brk.brokerage, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">Transaction (Exch+CM)</div><strong>${sym}${fmtNum(brk.transaction, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">CTT / STT</div><strong>${sym}${fmtNum(brk.stt, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">GST (18%)</div><strong>${sym}${fmtNum(brk.gst, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">SEBI Charges</div><strong>${sym}${fmtNum(brk.sebi, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">Stamp Duty</div><strong>${sym}${fmtNum(brk.stamp, 2)}</strong></div>
                    ${brk.exchange === 'NSE' ? `<div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">NSE IPFT</div><strong>${sym}${fmtNum(brk.ipft, 2)}</strong></div>` : ''}
                    <div style="padding:6px 8px;border-radius:5px;background:rgba(242,54,69,0.08);border:1px solid rgba(242,54,69,0.28);"><div style="color:#f23645;">Total Charges</div><strong style="color:#f23645;">-${sym}${fmtNum(brk.total, 2)}</strong></div>
                    <div style="padding:6px 8px;border-radius:5px;background:${theme.bg};border:1px solid ${theme.border};"><div style="color:${theme.muted};">Break-Even Pts</div><strong>${sym}${fmtNum(ptsBreakEven, 2)}</strong></div>
                </div>
            </div>
        ` : '';

        return `
            <div class="tv-bp-pnl-detail" style="margin-top:10px;border:1px solid ${theme.accent};border-radius:8px;background:${theme.bg};padding:12px 14px;display:flex;flex-direction:column;gap:12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;border-bottom:1px solid ${theme.border};padding-bottom:8px;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:13.5px;">${escHtml(item.symbol || '—')}</strong>
                        ${item.productType ? `<span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(item.productType)}</span>` : ''}
                        <span class="tv-bp-pill" style="background:${item.type === 'BUY' ? 'rgba(8,153,129,0.14)' : 'rgba(242,54,69,0.14)'};color:${item.type === 'BUY' ? '#089981' : '#f23645'};">${escHtml(item.type)} ${escHtml(window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyInline(item, snap && snap.positions, qtyDec, isFyers) : fmtNum(item.lots, qtyDec))}</span>
                        <span style="font-size:12px;font-weight:700;color:${netCol};">Net ${fmtSigned(net, sym)}</span>
                        <span style="font-size:11px;color:${theme.muted};">Gross ${fmtSigned(gross, sym)} · Charges -${sym}${fmtNum(charges, 2)} · ${escHtml(durStr)}</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        ${inspectReturnContext ? `<button type="button" class="tv-bp-btn tv-bp-detail-back-origin" style="background:${theme.pillBg};color:${theme.accent};border-color:rgba(41,98,255,0.38);font-weight:700;" title="Return to the same trade and scroll position">← ${escHtml(inspectReturnContext.label || 'Back to History')}</button>` : ''}
                        <button type="button" class="tv-bp-btn tv-bp-detail-csv" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};" title="Download this trade's full itemized fee, order &amp; fill breakdown as CSV">${SVG_ICO.csv}<span>Trade CSV</span></button>
                        <button type="button" class="tv-bp-btn tv-bp-detail-replay" style="background:rgba(124,58,237,0.12);color:${theme.isDark ? '#c4b5fd' : '#6d28d9'};border-color:rgba(124,58,237,0.38);font-weight:700;" title="Replay this historical trade live on chart">▶ <span>Replay Trade</span></button>
                        <button type="button" class="tv-bp-btn tv-bp-detail-chart" style="background:${theme.accent};color:#fff;">${SVG_ICO.chart}<span>Chart Flow</span></button>
                        <button type="button" class="tv-bp-btn tv-bp-detail-close" style="background:${theme.pillBg};color:${theme.text};border-color:${theme.border};" title="Close Trade Inspector">${SVG_ICO.close}<span>Close</span></button>
                    </div>
                </div>

                <div class="tv-pnl-detail-metrics-grid">
                    <div style="padding:7px 9px;border-radius:6px;background:${theme.subBg};border:1px solid ${theme.border};"><div style="color:${theme.muted};font-size:10.5px;">Open Price</div><strong>${item.open_price > 0 ? `${sym}${fmtNum(item.open_price, pxDec)}` : '—'}</strong></div>
                    <div style="padding:7px 9px;border-radius:6px;background:${theme.subBg};border:1px solid ${theme.border};"><div style="color:${theme.muted};font-size:10.5px;">Close Price</div><strong>${item.close_price > 0 ? `${sym}${fmtNum(item.close_price, pxDec)}` : (item.isExpiredContract ? '₹0 (Expired)' : '—')}</strong></div>
                    <div style="padding:7px 9px;border-radius:6px;background:${theme.subBg};border:1px solid ${theme.border};"><div style="color:${theme.muted};font-size:10.5px;">Points Captured</div><strong style="color:${ptsCaptured >= 0 ? '#089981' : '#f23645'};">${ptsCaptured !== 0 ? fmtSigned(ptsCaptured, '', 2) : '—'}</strong></div>
                    <div style="padding:7px 9px;border-radius:6px;background:${theme.subBg};border:1px solid ${theme.border};"><div style="color:${theme.muted};font-size:10.5px;">Orders / Fills</div><strong>${orderGroups.length} orders · ${legs.length} fills</strong></div>
                    <div style="padding:7px 9px;border-radius:6px;background:${theme.subBg};border:1px solid ${theme.border};"><div style="color:${theme.muted};font-size:10.5px;">Entry Time</div><strong>${escHtml(formatTime(item.openTime || item.open_ts || item.open_time, legs[0]))}</strong></div>
                    <div style="padding:7px 9px;border-radius:6px;background:${theme.subBg};border:1px solid ${theme.border};"><div style="color:${theme.muted};font-size:10.5px;">Exit Time</div><strong>${escHtml(formatTime(item.closeTime || item.close_ts || item.close_time || item.lastFillTime || item.time, legs[legs.length - 1]))}</strong></div>
                </div>

                ${feeRowsHtml}

                <div>
                    <div style="font-size:11.5px;font-weight:700;margin-bottom:5px;color:${theme.text};">Order-by-Order Breakdown (${orderGroups.length})</div>
                    <div style="overflow-x:auto;border:1px solid ${theme.border};border-radius:6px;">
                        <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-orders" style="font-size:11px;">
                            <thead><tr>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Order #</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Side / Type</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Qty</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Avg Price</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Turnover</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Order Fee</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Source / Time</th>
                            </tr></thead>
                            <tbody>
                                ${orderGroups.map((og) => {
                                    const m = og.meta;
                                    const ordTypeLbl = m ? `${og.side} (${m.orderType || ''})` : og.side;
                                    const srcLbl = m && m.ordSource ? m.ordSource : '';
                                    const brkTip = og.brk ? `Brok ${sym}${fmtNum(og.brk.brokerage)} | Txn ${sym}${fmtNum(og.brk.transaction)} | STT ${sym}${fmtNum(og.brk.stt)} | GST ${sym}${fmtNum(og.brk.gst)} | SEBI ${sym}${fmtNum(og.brk.sebi)} | Stamp ${sym}${fmtNum(og.brk.stamp)}` : '';
                                    return `
                                        <tr>
                                            <td data-col="ord" style="padding:5px 8px;border-bottom:1px solid ${theme.border};"><strong>#${escHtml(og.oid)}</strong>${og.fills.length > 1 ? ` <span style="color:${theme.muted};">(${og.fills.length} fills)</span>` : ''}</td>
                                            <td data-col="side" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-weight:700;color:${og.side === 'BUY' ? '#089981' : '#f23645'};">${escHtml(ordTypeLbl)}</td>
                                            <td data-col="qty" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyCell({ item: og, totalQtyOverride: og.qty, positions: snap && snap.positions, qtyDec, theme, isFyers }) : fmtNum(og.qty, qtyDec)}</td>
                                            <td data-col="px" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${sym}${fmtNum(og.avgPx, pxDec)}</td>
                                            <td data-col="val" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${sym}${fmtNum(og.val, 2)}</td>
                                            <td data-col="fee" style="padding:5px 8px;border-bottom:1px solid ${theme.border};color:#f23645;font-variant-numeric:tabular-nums;" title="${escHtml(brkTip)}">${og.effectiveCharge > 0 ? `-${sym}${fmtNum(og.effectiveCharge, 2)}` : '—'}</td>
                                            <td data-col="time" style="padding:5px 8px;border-bottom:1px solid ${theme.border};color:${theme.muted};">${srcLbl ? `${escHtml(srcLbl)} · ` : ''}${escHtml(formatTime(og.time, og.ref))}</td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div>
                    <div style="font-size:11.5px;font-weight:700;margin-bottom:5px;color:${theme.text};">Execution Fills Ledger (${legs.length}) — click any leg to point chart to that fill within the full campaign</div>
                    <div style="overflow-x:auto;border:1px solid ${theme.border};border-radius:6px;">
                        <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-legs" style="font-size:11px;">
                            <thead><tr>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Fill # / Order #</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Side</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Qty</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Price</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Value</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Est. Fee</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};">Time</th>
                                <th style="padding:5px 8px;border-bottom:1px solid ${theme.border};background:${theme.subBg};text-align:right;">Chart</th>
                            </tr></thead>
                            <tbody>
                                ${legs.map((lg, lIdx) => {
                                    const lSide = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                                    const lQty = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                                    const lPx = Number(lg.tradePrice || lg.price || lg.close_price || 0);
                                    const lVal = Number(lg.tradeValue || (lQty * lPx));
                                    const lFee = Math.abs(Number(lg._estCharge || lg.commission || 0));
                                    return `
                                        <tr class="tv-bp-detail-leg-row" data-leg-idx="${lIdx}" style="cursor:pointer;" title="Point chart to Fill #${lIdx + 1} while displaying full campaign flow">
                                            <td data-col="fill" style="padding:5px 8px;border-bottom:1px solid ${theme.border};">#${escHtml(lg.tradeNumber || lg.ticket || (lIdx + 1))}${lg.orderNumber ? ` · Ord #${escHtml(lg.orderNumber)}` : ''}</td>
                                            <td data-col="side" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-weight:700;color:${lSide === 'BUY' ? '#089981' : '#f23645'};">${escHtml(lSide)}</td>
                                            <td data-col="qty" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatQtyCell({ item: lg, totalQtyOverride: lQty, positions: snap && snap.positions, qtyDec, theme, isFyers }) : fmtNum(lQty, qtyDec)}</td>
                                            <td data-col="px" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${sym}${fmtNum(lPx, pxDec)}</td>
                                            <td data-col="val" style="padding:5px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${sym}${fmtNum(lVal, 2)}</td>
                                            <td data-col="fee" style="padding:5px 8px;border-bottom:1px solid ${theme.border};color:#f23645;font-variant-numeric:tabular-nums;">${lFee > 0 ? `-${sym}${fmtNum(lFee, 2)}` : '—'}</td>
                                            <td data-col="time" style="padding:5px 8px;border-bottom:1px solid ${theme.border};color:${theme.muted};">${escHtml(formatTime(lg.time || lg.updatedAtMs, lg))}</td>
                                            <td data-col="act" style="padding:5px 8px;border-bottom:1px solid ${theme.border};text-align:right;"><button type="button" class="tv-bp-btn tv-bp-detail-leg-chart" data-leg-idx="${lIdx}" style="height:20px;padding:0 6px;font-size:10px;background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">📍 Point Leg</button></td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    function resolveFyersScopedOfficial(snap, fFrom = '', fTo = '') {
        const rs = (snap && snap.reportsSummary) || {};
        const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        const rawCharges = Array.isArray(snap && snap.historyCharges) ? snap.historyCharges : [];
        const filtCharges = rawCharges.filter((c) => {
            const ds = String(c.dateStr || c.date || '').trim();
            if (!fFrom && !fTo) return true;
            if (!ds || ds === '—') return false;
            if (fFrom && ds < fFrom) return false;
            if (fTo && ds > fTo) return false;
            return true;
        });
        let filtBrok = null;
        let filtTaxes = null;
        let filtTot = null;
        if (filtCharges.length > 0 || ((fFrom || fTo) && rawCharges.length > 0)) {
            filtBrok = r2(filtCharges.reduce((s, c) => s + Number(c.brokerage || 0), 0));
            filtTot = r2(filtCharges.reduce((s, c) => s + Number(c.total || 0), 0));
            filtTaxes = r2(Math.max(0, filtTot - filtBrok));
        }

        // Match exact FY window(s) in byFy when Date Filter covers complete FY(s) (e.g. Last FY 2025-04-01..2026-03-31)
        const byFy = rs.byFy || {};
        let scopedRealised = rs.realised ? {
            gross: Number(rs.realised.gross_realised_pnl || 0),
            charges: Number(rs.realised.total_charges || 0),
            net: Number(rs.realised.net_realised_pnl || 0),
            scopeLabel: 'All FYs'
        } : null;
        let scopedLedger = rs.ledger ? {
            opening: Number(rs.ledger.opening_balance || 0),
            closing: Number(rs.ledger.closing_balance || 0),
            fundsAdded: Number(rs.ledger.funds_added || 0),
            fundsWithdrawn: Number(rs.ledger.funds_withdrawn || 0),
            scopeLabel: 'All FYs'
        } : null;

        if ((fFrom || fTo) && Object.keys(byFy).length > 0) {
            const fKeys = Object.keys(byFy).sort();
            const overlapping = fKeys.filter((fk) => {
                const c = byFy[fk] && byFy[fk].computed;
                if (!c) return false;
                if (fTo && c.fromDate > fTo) return false;
                if (fFrom && c.toDate < fFrom) return false;
                return true;
            });
            const exactFullFy = overlapping.length > 0 && overlapping.every((fk) => {
                const c = byFy[fk].computed;
                return (!fFrom || fFrom <= c.fromDate) && (!fTo || fTo >= c.toDate || (c.toDate > todayIsoIst() && fTo >= todayIsoIst()));
            });
            if (overlapping.length > 0) {
                const realEntries = overlapping.map((fk) => ({ fk, c: byFy[fk].computed })).filter((x) => x.c && x.c.hasRealised);
                if (realEntries.length > 0) {
                    const gSum = r2(realEntries.reduce((s, x) => s + x.c.grossRealised, 0));
                    const cSum = filtTot !== null ? filtTot : r2(realEntries.reduce((s, x) => s + x.c.totalCharges, 0));
                    const fyLbl = exactFullFy ? (realEntries.length === 1 ? `FY ${realEntries[0].fk}` : `${realEntries.length} FYs`) : `FY ${realEntries.map((x) => x.fk).join(', ')}`;
                    scopedRealised = {
                        gross: gSum,
                        charges: cSum,
                        net: exactFullFy ? (realEntries.length === 1 ? r2(gSum - cSum) : r2(realEntries.reduce((s, x) => s + x.c.netRealised, 0))) : r2(gSum - cSum),
                        scopeLabel: fyLbl,
                        isPartialRange: !exactFullFy
                    };
                }
                const ledEntries = overlapping.map((fk) => ({ fk, c: byFy[fk].computed })).filter((x) => x.c && x.c.ledgerClose !== null);
                if (ledEntries.length > 0 && exactFullFy) {
                    scopedLedger = {
                        opening: Number(ledEntries[0].c.ledgerOpen || 0),
                        closing: Number(ledEntries[ledEntries.length - 1].c.ledgerClose || 0),
                        fundsAdded: r2(ledEntries.reduce((s, x) => s + Number(x.c.fundsAdded || 0), 0)),
                        fundsWithdrawn: r2(ledEntries.reduce((s, x) => s + Number(x.c.fundsWithdrawn || 0), 0)),
                        scopeLabel: ledEntries.length === 1 ? `FY ${ledEntries[0].fk}` : `${ledEntries.length} FYs`
                    };
                }
            }
        }

        let nonTradeFees = rs.ledger && rs.ledger.non_trade_fees != null ? Number(rs.ledger.non_trade_fees || 0) : 0;
        let nonTradeCount = rs.ledger && rs.ledger.non_trade_count != null ? Number(rs.ledger.non_trade_count || 0) : 0;
        const rawLedger = Array.isArray(snap && snap.historyLedger) ? snap.historyLedger : [];
        if (rawLedger.length > 0 && global.FyersAPI && typeof global.FyersAPI.classifyLedgerEntry === 'function') {
            let ntSum = 0;
            let ntCnt = 0;
            for (const le of rawLedger) {
                const ds = String((le && (le.dateStr || le.date)) || '').trim();
                if (fFrom && (!ds || ds === '—' || ds < fFrom)) continue;
                if (fTo && (!ds || ds === '—' || ds > fTo)) continue;
                const cat = global.FyersAPI.classifyLedgerEntry(le);
                if (cat && (cat.id === 'dp_charges' || cat.id === 'charges_fees')) {
                    ntSum += Number(le.credit || 0) - Number(le.debit || 0);
                    ntCnt += 1;
                }
            }
            nonTradeFees = r2(ntSum);
            nonTradeCount = ntCnt;
        } else if ((fFrom || fTo) && Object.keys(byFy).length > 0) {
            const ov = Object.keys(byFy).filter((fk) => {
                const c = byFy[fk] && byFy[fk].computed;
                return c && (!fTo || c.fromDate <= fTo) && (!fFrom || c.toDate >= fFrom);
            });
            if (ov.length > 0) {
                nonTradeFees = r2(ov.reduce((s, fk) => s + Number(byFy[fk].computed.nonTradeFees || 0), 0));
                nonTradeCount = ov.reduce((s, fk) => s + Number(byFy[fk].computed.nonTradeCount || 0), 0);
            }
        }

        const offBrok = filtBrok !== null ? filtBrok : (rs.charges ? Number(rs.charges.total_brokerage || 0) : 0);
        const offTaxes = filtTaxes !== null ? filtTaxes : (rs.charges ? Number(rs.charges.total_taxes_and_charges || 0) : 0);
        const offChg = filtTot !== null ? filtTot : (rs.charges ? Number(rs.charges.grand_total || 0) : (scopedRealised ? scopedRealised.charges : null));
        const offGross = scopedRealised ? scopedRealised.gross : null;
        const offNet = scopedRealised
            ? ((offChg !== null && offGross !== null && scopedRealised.scopeLabel !== 'All FYs') ? r2(offGross - offChg) : (offGross !== null && offChg !== null ? r2(offGross - offChg) : scopedRealised.net))
            : null;
        const hasOffChg = filtTot !== null || Boolean(rs.charges);
        if (scopedLedger) {
            scopedLedger.netFundsFlow = r2(scopedLedger.fundsAdded - scopedLedger.fundsWithdrawn);
            scopedLedger.actualNetChange = r2(scopedLedger.closing - scopedLedger.opening);
            scopedLedger.tradingFeesNet = r2(scopedLedger.actualNetChange - scopedLedger.netFundsFlow);
        }
        const canReconcileCash = Boolean(scopedLedger && offNet !== null && !Boolean(scopedRealised && scopedRealised.isPartialRange));
        const unclassifiedAdj = canReconcileCash ? r2(scopedLedger.tradingFeesNet - offNet - nonTradeFees) : 0;
        const accountCashNet = canReconcileCash ? scopedLedger.tradingFeesNet : (offNet !== null ? r2(offNet + nonTradeFees) : null);
        return {
            hasOffReal: Boolean(scopedRealised),
            hasOffChg,
            hasOffLed: Boolean(scopedLedger),
            offGross,
            offBrok,
            offTaxes,
            offChg,
            offNet,
            nonTradeFees,
            nonTradeCount,
            unclassifiedAdj,
            canReconcileCash,
            accountCashNet,
            realScopeLabel: scopedRealised ? scopedRealised.scopeLabel : '',
            isPartialRealRange: Boolean(scopedRealised && scopedRealised.isPartialRange),
            ledger: scopedLedger,
            filtCharges
        };
    }

    function todayIsoIst() {
        return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    }

    let _pnlRenderMemo = null;

    function renderPanelHtml({ brokerKey, rows, snap, theme, state, formatTime, fmtDur, thStyle, isFullscreen = false }) {
        ensurePnlStyles();
        const sym = snap ? (snap.currencySym || '₹') : '₹';
        const isFyers = brokerKey === 'fyers';
        const pxDec = isFyers ? 2 : 3;
        const qtyDec = isFyers ? 0 : 2;
        const gran = (state && state.granularity) || 'day';
        const tzMode = (state && state.tzMode) || 'ist';
        const serverOffSec = (state && state.serverOffSec) || 0;
        const eqMode = (state && state.equityMode) === 'time' ? 'time' : 'sequence';
        const selPeriodKey = (state && state.selectedPeriodKey) || '';
        const inspectTrade = (state && state.inspectedTrade) || null;
        const mobSec = (state && state.mobSection) || 'all';
        const isMobViewport = typeof window !== 'undefined' && (window.innerWidth || 1200) <= 720;
        const chartH = isMobViewport ? 116 : (isFullscreen ? 210 : 152);
        const tblMaxH = isMobViewport ? 240 : (isFullscreen ? 340 : 250);

        const rowsArr = Array.isArray(rows) ? rows : [];
        const fFrom = (state && state.fromDate) || '';
        const fTo = (state && state.toDate) || '';
        const memoSymKey = `${(state && state.symbolFilter) || ''}|${(state && Array.isArray(state.selectedSymbols) ? state.selectedSymbols.join(',') : '')}|${fFrom}|${fTo}`;
        const m = _pnlRenderMemo;
        let skippedOpen = 0;
        let skippedPrior = 0;
        let skippedExpFut = 0;
        let cleanItems;
        let agg;
        let allSortedDesc;

        if (m && m.brokerKey === brokerKey && m.rowsLen === rowsArr.length && m.firstRef === rowsArr[0] && m.lastRef === rowsArr[rowsArr.length - 1] && m.gran === gran && m.tzMode === tzMode && m.serverOffSec === serverOffSec && m.symKey === memoSymKey) {
            skippedOpen = m.skippedOpen;
            skippedPrior = m.skippedPrior;
            skippedExpFut = m.skippedExpFut;
            cleanItems = m.cleanItems;
            agg = m.agg;
            allSortedDesc = m.allSortedDesc;
        } else {
            for (const r of rowsArr) {
                if (!r || r.kind === 'balance' || r.kind === 'ledger') continue;
                if (r.isOpenInventory) skippedOpen++;
                else if (r.isPriorWindowExit) skippedPrior++;
                else if (r.isExpiredContract && Number(r.close_price || 0) === 0 && Number(r.gross_profit || 0) === 0) skippedExpFut++;
            }
            cleanItems = normalizeRowsForAnalytics(brokerKey, rowsArr);
            agg = computeAggregate(cleanItems, gran, tzMode, serverOffSec);
            allSortedDesc = cleanItems.slice().sort((a, b) => b.tMs - a.tMs).map((it) => it.row);
            _pnlRenderMemo = {
                brokerKey,
                rowsLen: rowsArr.length,
                firstRef: rowsArr[0],
                lastRef: rowsArr[rowsArr.length - 1],
                gran,
                tzMode,
                serverOffSec,
                symKey: memoSymKey,
                skippedOpen,
                skippedPrior,
                skippedExpFut,
                cleanItems,
                agg,
                allSortedDesc,
            };
        }
        const selPeriod = selPeriodKey ? agg.periodsAsc.find((p) => p.key === selPeriodKey) : null;
        const shownTrades = selPeriod ? selPeriod.trades : allSortedDesc;

        // Symbol-wise aggregation (across currently selected period or all filtered)
        const symMap = new Map();
        for (const t of shownTrades) {
            const sName = String(t.symbol || 'UNKNOWN');
            let b = symMap.get(sName);
            if (!b) {
                b = { symbol: sName, count: 0, wins: 0, gross: 0, charges: 0, net: 0 };
                symMap.set(sName, b);
            }
            const net = Number(t.profit || 0);
            const gross = Number(t.gross_profit != null ? t.gross_profit : net);
            const chg = isFyers ? Math.abs(Number(t.commission || 0)) : Math.abs(Number(t.commission || 0) + Number(t.swap || 0));
            b.count += 1;
            if (net > 0) b.wins += 1;
            else if (net === 0 && gross > 0) b.wins += 1;
            b.gross += gross;
            b.charges += chg;
            b.net += net;
        }
        const symbolRows = Array.from(symMap.values()).sort((a, b) => b.net - a.net);

        // FYERS Official Statement Reconciliation (from /realised-pnl-history, /charges-history, /ledger-history)
        let fyersOfficialHtml = '';
        const csvBtnLabel = selPeriod
            ? '⬇ Export Period P&amp;L CSV'
            : ((fFrom || fTo) ? '⬇ Export Range P&amp;L CSV' : '⬇ Export Full P&amp;L CSV');
        if (isFyers) {
            const hm = (snap && snap.historyMeta) || {};
            const off = resolveFyersScopedOfficial(snap, fFrom, fTo);
            const unreconCount = skippedOpen + skippedPrior + skippedExpFut;
            const unreconHints = [
                skippedPrior > 0 ? `${skippedPrior} carry-forward/prior-window` : '',
                skippedExpFut > 0 ? `${skippedExpFut} expired futures MTM` : '',
                skippedOpen > 0 ? `${skippedOpen} open inventory` : ''
            ].filter(Boolean).join(', ');
            const realScopeTag = off.realScopeLabel ? ` (${escHtml(off.realScopeLabel)}${off.isPartialRealRange ? ' · FY Statement' : ''})` : '';

            const showNonTrade = Math.abs(off.nonTradeFees || 0) >= 0.01;
            const showUnclass = off.canReconcileCash && Math.abs(off.unclassifiedAdj || 0) >= 0.01;
            const cashEquationTip = off.ledger && off.canReconcileCash
                ? `Funds Flow (${fmtSigned(off.ledger.netFundsFlow, sym)}) + Trading Net (${fmtSigned(off.offNet, sym)})${showNonTrade ? ` + Ledger Fees (${fmtSigned(off.nonTradeFees, sym)})` : ''}${showUnclass ? ` + Other Ledger Adj (${fmtSigned(off.unclassifiedAdj, sym)})` : ''} = Closing (${sym}${fmtNum(off.ledger.closing, 2)})`
                : 'Ledger Closing Balance';

            fyersOfficialHtml = `
                <div class="tv-pnl-official-bar tv-pnl-sec-official" style="border:1px solid ${theme.border};background:${theme.isDark ? 'rgba(41,98,255,0.08)' : 'rgba(41,98,255,0.04)'};">
                    <div class="tv-pnl-official-metrics">
                        <strong style="color:${theme.accent};">Official Statement vs Tradebook:</strong>
                        ${off.offGross !== null ? `<span>Official Gross${realScopeTag}: <strong style="color:${off.offGross >= 0 ? '#089981' : '#f23645'};">${fmtSigned(off.offGross, sym)}</strong></span>` : ''}
                        ${off.offChg !== null ? `<span>Exact Billed Charges${(fFrom || fTo) ? ' (Range)' : ''}: <strong style="color:#f23645;">-${sym}${fmtNum(off.offChg, 2)}</strong>${off.hasOffChg ? ` <span style="color:${theme.muted};">(Brok ${sym}${fmtNum(off.offBrok, 2)} · Taxes ${sym}${fmtNum(off.offTaxes, 2)})</span>` : ''}</span>` : ''}
                        ${off.offNet !== null ? `<span>Official Trading Net${realScopeTag}: <strong style="color:${off.offNet >= 0 ? '#089981' : '#f23645'};font-size:12px;">${fmtSigned(off.offNet, sym)}</strong></span>` : ''}
                        ${showNonTrade ? `<span title="Non-trade Ledger fees (Call &amp; Trade / auto square-off / DP / AMC) excluded from trading contract notes (${off.nonTradeCount} entries)">Ledger Fees${off.nonTradeCount > 0 ? ` (${off.nonTradeCount})` : ''}: <strong style="color:${off.nonTradeFees >= 0 ? '#089981' : '#f23645'};">${fmtSigned(off.nonTradeFees, sym)}</strong></span>` : ''}
                        ${showUnclass ? `<span title="Remaining Ledger difference outside Trading Net and tagged Non-Trade Fees (see Ledger tab)">Other Ledger Adj: <strong style="color:${off.unclassifiedAdj >= 0 ? '#089981' : '#f23645'};">${fmtSigned(off.unclassifiedAdj, sym)}</strong></span>` : ''}
                        ${off.ledger ? `<span title="${escHtml(cashEquationTip)}">Ledger Closing: <strong>${sym}${fmtNum(off.ledger.closing, 2)}</strong> <span style="color:${theme.muted};">(Net Flow ${fmtSigned(off.ledger.netFundsFlow, sym)} · In ${sym}${fmtNum(off.ledger.fundsAdded, 0)} / Out ${sym}${fmtNum(off.ledger.fundsWithdrawn, 0)})</span></span>` : ''}
                        ${unreconCount > 0 ? `<span style="color:#d97706;">Excluded from local 0→0 campaigns: ${escHtml(unreconHints)}</span>` : ''}
                    </div>
                    ${(!off.hasOffReal && !off.hasOffChg) ? `
                    <div class="tv-pnl-official-actions">
                        <button type="button" class="tv-bp-btn tv-bp-fyers-sync-reports" ${hm.reportsLoading ? 'disabled' : ''} style="height:24px;padding:0 9px;background:${theme.accent};color:#fff;">${SVG_ICO.sync}<span>${hm.reportsLoading ? 'Syncing Official Reports…' : 'Sync Official P&amp;L / Charges'}</span></button>
                    </div>` : ''}
                </div>
            `;
        }

        const pfStr = agg.profitFactor === Infinity ? '∞' : (agg.profitFactor > 0 ? fmtNum(agg.profitFactor, 2) : '0.00');
        const rfStr = agg.recoveryFactor === Infinity ? '∞' : fmtNum(agg.recoveryFactor, 2);
        const kpiCard = (lbl, val, sub = '', col = theme.text, barHtml = '') => `
            <div class="tv-pnl-kpi-card" style="border:1px solid ${theme.border};background:${theme.subBg};">
                <div style="font-size:10px;color:${theme.muted};margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(lbl)}</div>
                <div style="font-size:14px;font-weight:800;color:${col};font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(val)}</div>
                ${sub ? `<div style="font-size:10px;color:${theme.muted};margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(sub)}</div>` : ''}
                ${barHtml}
            </div>
        `;
        const winBarHtml = agg.totalTrades > 0
            ? `<div style="height:3px;border-radius:99px;background:rgba(242,54,69,0.28);margin-top:5px;overflow:hidden;"><div style="height:100%;width:${Math.min(100, Math.max(0, agg.winRate)).toFixed(1)}%;background:#089981;"></div></div>`
            : '';

        const feeMixHtml = (() => {
            const m = agg.chargeMix;
            const tot = m && m.total > 0 ? m.total : 0;
            if (!(tot > 0)) return '';
            const pct = (v) => Math.max(0, (v / tot) * 100);
            const parts = [
                { lbl: 'Brok', val: m.brokerage, col: '#2962ff' },
                { lbl: 'STT/CTT', val: m.stt, col: '#f59e0b' },
                { lbl: 'Exch/Stamp', val: m.otherTax, col: '#8b5cf6' },
                { lbl: 'GST', val: m.gst, col: '#ec4899' }
            ].filter((p) => p.val > 0);
            return `
                <div style="margin-top:6px;">
                    <div style="display:flex;height:5px;border-radius:99px;overflow:hidden;background:${theme.border};">
                        ${parts.map((p) => `<div style="width:${pct(p.val).toFixed(2)}%;background:${p.col};" title="${p.lbl}: ${sym}${fmtNum(p.val, 2)} (${pct(p.val).toFixed(1)}%)"></div>`).join('')}
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:6px 10px;margin-top:5px;font-size:10px;color:${theme.muted};">
                        ${parts.map((p) => `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:6px;height:6px;border-radius:50%;background:${p.col};"></span>${p.lbl} <strong style="color:${theme.text};">${sym}${fmtNum(p.val, 0)}</strong> (${pct(p.val).toFixed(0)}%)</span>`).join('')}
                    </div>
                </div>
            `;
        })();

        const insightsHtml = agg.totalTrades > 0 ? (() => {
            const buyWr = agg.buyStats.count ? (agg.buyStats.wins / agg.buyStats.count) * 100 : 0;
            const sellWr = agg.sellStats.count ? (agg.sellStats.wins / agg.sellStats.count) * 100 : 0;
            const profPeriodPct = agg.periodsAsc.length ? (agg.profitablePeriods / agg.periodsAsc.length) * 100 : 0;
            return `
            <div class="tv-pnl-insights-grid">
                <div class="tv-pnl-chart-card" style="border:1px solid ${theme.border};background:${theme.subBg};">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:11.5px;">Long vs Short &amp; Fee Mix</strong>
                        <span style="font-size:10.5px;color:${theme.muted};">Gross → Net retention: <strong style="color:${agg.totalGross > 0 && agg.totalNet >= 0 ? '#089981' : theme.text};font-variant-numeric:tabular-nums;">${agg.totalGross > 0 ? `${fmtNum((agg.totalNet / agg.totalGross) * 100, 1)}%` : '—'}</strong></span>
                    </div>
                    <div class="tv-pnl-mini-grid">
                        <div class="tv-pnl-insight-tile" style="border:1px solid ${theme.border};border-left:3px solid #089981;background:${theme.bg};">
                            <div class="tv-pnl-insight-head">
                                <span style="color:#089981;font-weight:800;letter-spacing:0.2px;">BUY · ${agg.buyStats.count}</span>
                                <span class="tv-bp-pill" style="background:rgba(8,153,129,0.12);color:#089981;font-size:9.5px;padding:1px 6px;">${fmtNum(buyWr, 0)}% Win</span>
                            </div>
                            <div style="font-size:13px;font-weight:800;color:${agg.buyStats.net >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(agg.buyStats.net, sym)}</div>
                            <div style="height:3px;border-radius:99px;background:rgba(128,128,128,0.18);overflow:hidden;"><div style="height:100%;width:${Math.min(100, Math.max(0, buyWr)).toFixed(1)}%;background:#089981;"></div></div>
                        </div>
                        <div class="tv-pnl-insight-tile" style="border:1px solid ${theme.border};border-left:3px solid #f23645;background:${theme.bg};">
                            <div class="tv-pnl-insight-head">
                                <span style="color:#f23645;font-weight:800;letter-spacing:0.2px;">SELL · ${agg.sellStats.count}</span>
                                <span class="tv-bp-pill" style="background:rgba(242,54,69,0.12);color:#f23645;font-size:9.5px;padding:1px 6px;">${fmtNum(sellWr, 0)}% Win</span>
                            </div>
                            <div style="font-size:13px;font-weight:800;color:${agg.sellStats.net >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(agg.sellStats.net, sym)}</div>
                            <div style="height:3px;border-radius:99px;background:rgba(128,128,128,0.18);overflow:hidden;"><div style="height:100%;width:${Math.min(100, Math.max(0, sellWr)).toFixed(1)}%;background:#f23645;"></div></div>
                        </div>
                    </div>
                    ${feeMixHtml}
                </div>
                <div class="tv-pnl-chart-card" style="border:1px solid ${theme.border};background:${theme.subBg};">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:11.5px;">Edge, Streaks &amp; Extremes</strong>
                        <span style="font-size:10.5px;color:${theme.muted};">Profitable Periods: <strong style="color:${profPeriodPct >= 50 ? '#089981' : theme.text};font-variant-numeric:tabular-nums;">${agg.profitablePeriods}/${agg.periodsAsc.length} (${fmtNum(profPeriodPct, 0)}%)</strong></span>
                    </div>
                    <div class="tv-pnl-mini-grid">
                        <div class="tv-pnl-insight-tile" style="border:1px solid ${theme.border};background:${theme.bg};">
                            <div style="color:${theme.muted};font-size:10px;font-weight:600;">Expectancy / Trade</div>
                            <div style="display:flex;align-items:baseline;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                                <strong style="font-size:13px;font-weight:800;color:${agg.expectancy >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(agg.expectancy, sym)}</strong>
                                <span style="color:${theme.muted};font-size:10px;">Hold ${escHtml(fmtDur ? (fmtDur(agg.avgDurationMs) || '—') : '—')}</span>
                            </div>
                        </div>
                        <div class="tv-pnl-insight-tile" style="border:1px solid ${theme.border};background:${theme.bg};">
                            <div style="color:${theme.muted};font-size:10px;font-weight:600;">Max Win / Loss Streak</div>
                            <div style="display:flex;align-items:baseline;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                                <span style="font-size:13px;font-weight:800;font-variant-numeric:tabular-nums;"><strong style="color:#089981;">${agg.maxWinStreak}W</strong> <span style="color:${theme.muted};font-weight:500;">/</span> <strong style="color:#f23645;">${agg.maxLossStreak}L</strong></span>
                                <span style="color:${theme.muted};font-size:10px;">RF ${rfStr}</span>
                            </div>
                        </div>
                        ${agg.bestTrade ? `<div class="tv-pnl-insight-tile" style="border:1px solid rgba(8,153,129,0.28);background:${theme.bg};" data-tv-tooltip="Best Trade: ${escHtml(agg.bestTrade.symbol)} (${escHtml(fmtSigned(agg.bestTrade.net, sym))})"><div class="tv-pnl-insight-head" style="color:${theme.muted};"><span style="font-weight:600;flex-shrink:0;">Best Trade</span><span class="tv-pnl-insight-sym" style="font-weight:600;">${escHtml(agg.bestTrade.symbol)}</span></div><strong style="font-size:13px;font-weight:800;color:#089981;font-variant-numeric:tabular-nums;">${fmtSigned(agg.bestTrade.net, sym)}</strong></div>` : ''}
                        ${agg.worstTrade ? `<div class="tv-pnl-insight-tile" style="border:1px solid rgba(242,54,69,0.28);background:${theme.bg};" data-tv-tooltip="Worst Trade: ${escHtml(agg.worstTrade.symbol)} (${escHtml(fmtSigned(agg.worstTrade.net, sym))})"><div class="tv-pnl-insight-head" style="color:${theme.muted};"><span style="font-weight:600;flex-shrink:0;">Worst Trade</span><span class="tv-pnl-insight-sym" style="font-weight:600;">${escHtml(agg.worstTrade.symbol)}</span></div><strong style="font-size:13px;font-weight:800;color:#f23645;font-variant-numeric:tabular-nums;">${fmtSigned(agg.worstTrade.net, sym)}</strong></div>` : ''}
                    </div>
                </div>
            </div>`;
        })() : '';

        const symFilterActive = String((state && state.symbolFilter) || '').trim();
        const symSelectedList = (state && Array.isArray(state.selectedSymbols) && state.selectedSymbols.length) ? state.selectedSymbols : [];
        const activeSymLabel = symSelectedList.length ? symSelectedList.join(', ') : symFilterActive;
        const symChipHtml = activeSymLabel
            ? `<button type="button" class="tv-bp-btn tv-bp-pnl-clear-sym" style="height:20px;padding:0 7px;font-size:10px;background:rgba(41,98,255,0.12);color:${theme.accent};border-color:rgba(41,98,255,0.35);" title="Clear symbol filter">Symbol: ${escHtml(activeSymLabel)} ✕</button>`
            : '';
        const stripPrefix = (s) => String(s || '').trim().toUpperCase().replace(/^[A-Z0-9_-]+:/, '');
        const symMatchesRow = (sbSym) => {
            if (!activeSymLabel) return false;
            const c = stripPrefix(sbSym);
            if (symSelectedList.length) return symSelectedList.some((x) => stripPrefix(x) === c || String(x).toUpperCase() === String(sbSym).toUpperCase());
            return stripPrefix(symFilterActive) === c || symFilterActive.toUpperCase() === String(sbSym).toUpperCase();
        };

        const symPanelHtml = isFullscreen ? `
            <div class="tv-pnl-card tv-pnl-sec-symbols" style="border:1px solid ${theme.border};">
                <div style="padding:7px 10px;background:${theme.subBg};border-bottom:1px solid ${theme.border};display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                    <strong style="font-size:11.5px;">Symbol Breakdown (${symbolRows.length})</strong>
                    <span style="display:inline-flex;align-items:center;gap:6px;">
                        ${symChipHtml}
                        <span style="font-size:10px;color:${theme.muted};">Sorted by Net P&amp;L</span>
                    </span>
                </div>
                <div class="tv-pnl-tbl-scroll" style="max-height:${tblMaxH}px;">
                    <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-sym" style="font-size:11px;">
                        <thead><tr>
                            <th style="${thStyle}">Symbol</th>
                            <th style="${thStyle}">Trades</th>
                            <th style="${thStyle}">Win%</th>
                            <th style="${thStyle}">Charges</th>
                            <th style="${thStyle}">Net P&amp;L</th>
                        </tr></thead>
                        <tbody>
                            ${symbolRows.map((sb) => {
                                const wr = sb.count > 0 ? (sb.wins / sb.count) * 100 : 0;
                                const isSymSel = symMatchesRow(sb.symbol);
                                return `
                                    <tr class="tv-bp-pnl-sym-row" data-sym="${escHtml(sb.symbol)}" style="cursor:pointer;background:${isSymSel ? (theme.isDark ? 'rgba(41,98,255,0.18)' : 'rgba(41,98,255,0.09)') : 'transparent'};" data-tv-tooltip="Click to filter History/P&amp;L by ${escHtml(sb.symbol)}">
                                        <td data-col="sym" style="padding:6px 8px;border-bottom:1px solid ${theme.border};"><strong>${escHtml(sb.symbol)}</strong></td>
                                        <td data-col="trades" style="padding:6px 8px;border-bottom:1px solid ${theme.border};">${sb.count}</td>
                                        <td data-col="wr" style="padding:6px 8px;border-bottom:1px solid ${theme.border};">${fmtNum(wr, 0)}%</td>
                                        <td data-col="gross" class="tv-pnl-mob-only-cell" style="padding:6px 8px;border-bottom:1px solid ${theme.border};color:${theme.muted};">Gross <span style="font-weight:600;color:${sb.gross >= 0 ? '#089981' : '#f23645'};">${fmtSigned(sb.gross, sym)}</span></td>
                                        <td data-col="chg" style="padding:6px 8px;border-bottom:1px solid ${theme.border};color:#f23645;font-variant-numeric:tabular-nums;">-${sym}${fmtNum(sb.charges, 2)}</td>
                                        <td data-col="net" style="padding:6px 8px;border-bottom:1px solid ${theme.border};font-weight:700;color:${sb.net >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(sb.net, sym)}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        ` : '';

        const mobSecDefs = [
            { id: 'all', label: 'All' },
            { id: 'charts', label: 'Charts' },
            { id: 'summary', label: `${gran.charAt(0).toUpperCase() + gran.slice(1)} (${agg.periodsDesc.length})` },
            ...(isFullscreen ? [{ id: 'symbols', label: `Symbols (${symbolRows.length})` }] : []),
            { id: 'trades', label: `Trades (${shownTrades.length})` }
        ];
        const mobActSt = `background:${theme.isDark ? theme.accent : '#131722'};color:#fff;border-color:transparent;`;
        const mobDefSt = `background:${theme.bg};color:${theme.text};border:1px solid ${theme.border};`;
        const mobNavHtml = `<div class="tv-pnl-mob-pills">${mobSecDefs.map((s) => `<button type="button" class="tv-bp-btn tv-pnl-mob-sec-btn" data-sec="${s.id}" style="${mobSec === s.id ? mobActSt : mobDefSt}">${escHtml(s.label)}</button>`).join('')}</div>`;

        const topWinnerLabel = symbolRows.length
            ? `${stripPrefix(symbolRows[0].symbol)} ${fmtSigned(symbolRows[0].net, sym, 0)}`
            : (agg.bestPeriod ? `${agg.bestPeriod.shortLabel} ${fmtSigned(agg.bestPeriod.net, sym, 0)}` : '—');
        const topWinnerCol = symbolRows.length
            ? (symbolRows[0].net >= 0 ? '#089981' : '#f23645')
            : (agg.bestPeriod && agg.bestPeriod.net >= 0 ? '#089981' : theme.text);
        const stickyItems = [
            { lbl: 'Net', val: fmtSigned(agg.totalNet, sym), col: agg.totalNet >= 0 ? '#089981' : '#f23645' },
            { lbl: 'Chg', val: `-${sym}${fmtNum(agg.totalCharges, 2)}`, col: '#f23645' },
            { lbl: 'Win', val: `${fmtNum(agg.winRate, 1)}% (${agg.winCount}W/${agg.lossCount}L)`, col: agg.winRate >= 50 ? '#089981' : '#f23645' },
            { lbl: 'PF', val: pfStr, col: agg.profitFactor >= 1 ? '#089981' : '#f23645' },
            { lbl: 'DD', val: agg.maxDd > 0 ? `-${sym}${fmtNum(agg.maxDd, 0)}` : `${sym}0`, col: '#f23645' },
            { lbl: 'Top', val: topWinnerLabel, col: topWinnerCol }
        ];
        const stickyKpiBg = theme.isDark ? 'rgba(24,28,39,0.95)' : 'rgba(255,255,255,0.96)';
        const stickyChipBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)';
        const stickyKpisHtml = `
            <div class="tv-pnl-sticky-kpis" style="background:${stickyKpiBg};border:1px solid ${theme.border};">
                ${stickyItems.map((it) => `<span class="tv-pnl-skpi-item" style="background:${stickyChipBg};"><span class="tv-pnl-skpi-lbl" style="color:${theme.muted};">${escHtml(it.lbl)}</span><span class="tv-pnl-skpi-val" style="color:${it.col};">${escHtml(it.val)}</span></span>`).join('')}
            </div>
        `;

        const expOut = global.TVPnlTablesView?.renderExplorerHtml?.({
            state: state?.tableState, brokerKey, isFyers, sym, pxDec, qtyDec, theme, gran, periodsAsc: agg.periodsAsc, symbolRows, baseTrades: shownTrades, selPeriod, selPeriodKey, symChipHtml, activeSymLabel, symMatchesRow, inspectTrade, formatTime, fmtDur, fmtNum, fmtSigned, svgChart: SVG_ICO.chart, isFullscreen, isMob: isMobViewport, mobSec, snap,
            tradesPgState: { page: state?.tradesPage || 1, pageSize: state?.tradesPageSize || 100 }, symbolsPgState: { page: state?.symbolsPage || 1, pageSize: state?.symbolsPageSize || 100 }, periodsPgState: { page: state?.periodsPage || 1, pageSize: state?.periodsPageSize || 100 }
        }) || null;
        const finalShownTrades = expOut ? expOut.shownTrades : shownTrades;
        const focusCls = (expOut && expOut.isExpanded && !isMobViewport) ? ' tv-pnl-focus-tables' : '';
        return { shownTrades: finalShownTrades, html: `<div class="tv-pnl-wrap tv-bp-pnl-wrap${focusCls}" data-mob-sec="${escHtml(mobSec)}">
                    ${stickyKpisHtml}
                    ${mobNavHtml}
                    ${fyersOfficialHtml}
                    <div class="tv-pnl-kpi-grid tv-pnl-sec-kpis">
                        ${kpiCard('Net P&L', fmtSigned(agg.totalNet, sym), `Gross: ${fmtSigned(agg.totalGross, sym)}`, agg.totalNet >= 0 ? '#089981' : '#f23645')}
                        ${kpiCard('Total Charges', `-${sym}${fmtNum(agg.totalCharges, 2)}`, `${agg.totalTrades} closed · Avg -${sym}${fmtNum(agg.totalTrades ? agg.totalCharges / agg.totalTrades : 0, 2)}`, '#f23645')}
                        ${kpiCard('Win Rate', `${fmtNum(agg.winRate, 1)}%`, `${agg.winCount}W / ${agg.lossCount}L`, agg.winRate >= 50 ? '#089981' : '#f23645', winBarHtml)}
                        ${kpiCard('Profit Factor', pfStr, `Avg ${fmtSigned(agg.avgWin, sym, 0)} / ${fmtSigned(agg.avgLoss, sym, 0)}`, agg.profitFactor >= 1 ? '#089981' : '#f23645')}
                        ${kpiCard('Max Drawdown', agg.maxDd > 0 ? `-${sym}${fmtNum(agg.maxDd, 2)}` : `${sym}0.00`, agg.bestPeriod ? `Best ${agg.bestPeriod.shortLabel}: ${fmtSigned(agg.bestPeriod.net, sym, 0)}` : '', '#f23645')}
                        ${isFullscreen && symbolRows.length ? kpiCard('Top Winner', symbolRows[0].symbol, fmtSigned(symbolRows[0].net, sym), symbolRows[0].net >= 0 ? '#089981' : '#f23645') : ''}
                    </div>

                    <div class="tv-pnl-grid-2 tv-pnl-sec-charts">
                        <div class="tv-pnl-chart-card" style="border:1px solid ${theme.border};background:${theme.subBg};">
                            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
                                <strong style="font-size:11.5px;">${escHtml(gran.charAt(0).toUpperCase() + gran.slice(1))}-wise Net P&amp;L (click bar to filter)</strong>
                                <span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">
                                    ${symChipHtml}
                                    ${selPeriod ? `<button type="button" class="tv-bp-btn tv-bp-pnl-clear-period" style="height:20px;padding:0 7px;font-size:10px;background:rgba(41,98,255,0.12);color:${theme.accent};border-color:rgba(41,98,255,0.35);">Showing: ${escHtml(selPeriod.label)} ✕</button>` : `<span style="font-size:10.5px;color:${theme.muted};">${agg.periodsAsc.length} periods${agg.periodsAsc.length > 180 ? ' (latest 180)' : ''}</span>`}
                                </span>
                            </div>
                            ${(typeof window !== 'undefined' && window.TVEquityCurveInteractive && typeof window.TVEquityCurveInteractive.renderBarHtml === 'function')
                                ? window.TVEquityCurveInteractive.renderBarHtml({ periodsAsc: agg.periodsAsc, selectedKey: selPeriodKey, sym, theme, chartH, instanceKey: brokerKey })
                                : renderBarSvg(agg.periodsAsc, selPeriodKey, sym, theme, chartH)}
                        </div>
                        <div class="tv-pnl-chart-card" style="border:1px solid ${theme.border};background:${theme.subBg};">
                            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
                                <strong style="font-size:11.5px;">Cumulative Equity Curve (Net)</strong>
                                <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                    <span style="display:inline-flex;border:1px solid ${theme.border};border-radius:5px;overflow:hidden;background:${theme.bg};" role="group" aria-label="Equity X-axis Scale">
                                        <button type="button" class="tv-bp-btn tv-bp-pnl-eq-mode" data-eq-mode="sequence" title="Space points evenly by closed trade index" style="height:20px;min-block-size:20px;padding:0 7px;border:none;border-radius:0;font-size:10px;${eqMode === 'sequence' ? `background:${theme.accent};color:#fff;font-weight:700;` : `background:transparent;color:${theme.muted};`}">Seq</button>
                                        <button type="button" class="tv-bp-btn tv-bp-pnl-eq-mode" data-eq-mode="time" title="Space points proportionally by timestamp (Time Scale)" style="height:20px;min-block-size:20px;padding:0 7px;border:none;border-radius:0;font-size:10px;${eqMode === 'time' ? `background:${theme.accent};color:#fff;font-weight:700;` : `background:transparent;color:${theme.muted};`}">Time</button>
                                    </span>
                                    <span style="font-size:10.5px;color:${theme.muted};font-variant-numeric:tabular-nums;">Peak <strong style="color:#089981;">${escHtml(fmtSigned(agg.peakEq, sym, 0))}</strong> · Cur <strong style="color:${agg.totalNet >= 0 ? '#089981' : '#f23645'};">${escHtml(fmtSigned(agg.totalNet, sym))}</strong></span>
                                </span>
                            </div>
                            ${(typeof window !== 'undefined' && window.TVEquityCurveInteractive && typeof window.TVEquityCurveInteractive.renderHtml === 'function')
                                ? window.TVEquityCurveInteractive.renderHtml({ equityPoints: agg.equityPoints, sym, theme, chartH, mode: eqMode, tzMode, serverOffSec, instanceKey: brokerKey })
                                : renderEquitySvg(agg.equityPoints, sym, theme, chartH)}
                        </div>
                    </div>

                    ${insightsHtml}

                    ${expOut ? expOut.html : `<div class="tv-pnl-grid-3${isFullscreen ? '' : ' is-compact'}">
                        <div class="tv-pnl-card tv-pnl-sec-summary" style="border:1px solid ${theme.border};">
                            <div style="padding:7px 10px;background:${theme.subBg};border-bottom:1px solid ${theme.border};font-size:11.5px;font-weight:700;">${escHtml(gran.charAt(0).toUpperCase() + gran.slice(1))} Summary (${agg.periodsDesc.length})</div>
                            <div class="tv-pnl-tbl-scroll" style="max-height:${tblMaxH}px;">
                                <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-summary" style="font-size:11px;">
                                    <thead><tr><th style="${thStyle}">Period</th><th style="${thStyle}">Trades</th><th style="${thStyle}">Win%</th><th style="${thStyle}">Gross</th><th style="${thStyle}">Charges</th><th style="${thStyle}">Net P&amp;L</th></tr></thead>
                                    <tbody>
                                        ${agg.periodsDesc.map((b) => {
                                            const wr = b.trades.length > 0 ? (b.wins / b.trades.length) * 100 : 0;
                                            const isSel = selPeriodKey === b.key;
                                            return `
                                                <tr class="tv-bp-pnl-period-row" data-period-key="${escHtml(b.key)}" style="cursor:pointer;background:${isSel ? (theme.isDark ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0.08)') : 'transparent'};">
                                                    <td data-col="period" style="padding:6px 8px;border-bottom:1px solid ${theme.border};"><strong>${escHtml(b.label)}</strong></td>
                                                    <td data-col="trades" style="padding:6px 8px;border-bottom:1px solid ${theme.border};">${b.trades.length}</td>
                                                    <td data-col="wr" style="padding:6px 8px;border-bottom:1px solid ${theme.border};">${fmtNum(wr, 0)}%</td>
                                                    <td data-col="gross" style="padding:6px 8px;border-bottom:1px solid ${theme.border};color:${b.gross >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(b.gross, sym)}</td>
                                                    <td data-col="chg" style="padding:6px 8px;border-bottom:1px solid ${theme.border};color:#f23645;font-variant-numeric:tabular-nums;">-${sym}${fmtNum(b.charges, 2)}</td>
                                                    <td data-col="net" style="padding:6px 8px;border-bottom:1px solid ${theme.border};font-weight:700;color:${b.net >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(b.net, sym)}</td>
                                                </tr>
                                            `;
                                        }).join('')}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        ${symPanelHtml}

                        <div class="tv-pnl-card tv-pnl-sec-trades" style="border:1px solid ${theme.border};">
                            <div style="padding:7px 10px;background:${theme.subBg};border-bottom:1px solid ${theme.border};display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <strong style="font-size:11.5px;">Trades ${selPeriod ? `(${escHtml(selPeriod.label)})` : '(All Filtered)'} — ${shownTrades.length.toLocaleString()}</strong>
                                <span style="font-size:10.5px;color:${theme.muted};">Click row for full breakdown</span>
                            </div>
                            <div class="tv-pnl-tbl-scroll" style="max-height:${tblMaxH}px;">
                                <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-trades" style="font-size:11px;">
                                    <thead><tr><th style="${thStyle}">Symbol</th><th style="${thStyle}">Side · Qty</th><th style="${thStyle}">Open → Close</th><th style="${thStyle}">Charges</th><th style="${thStyle}">Net P&amp;L</th><th style="${thStyle};text-align:right;">Explore</th></tr></thead>
                                    <tbody>
                                        ${(() => {
                                            const kit = typeof window !== 'undefined' ? window.TVBrokerUIKit : null, pg = kit?.paginate ? kit.paginate(shownTrades, state?.tradesPage || 1, state?.tradesPageSize || 100) : { rows: shownTrades.slice(0, Number(state?.tradesLimit) || 100), start: 0 };
                                            return pg.rows.length ? pg.rows.map((t, tIdx) => { const absIdx = pg.start + tIdx;
                                            const net = Number(t.profit || 0);
                                            const gross = Number(t.gross_profit != null ? t.gross_profit : net);
                                            const chg = isFyers ? Math.abs(Number(t.commission || 0)) : Math.abs(Number(t.commission || 0) + Number(t.swap || 0));
                                            const isInsp = inspectTrade && (inspectTrade === t || (inspectTrade.campaignId && inspectTrade.campaignId === t.campaignId));
                                            const tDur = fmtDur(t.openTime || t.open_ts || t.open_time, t.closeTime || t.close_ts || t.close_time || t.lastFillTime || t.time);
                                            const fillCnt = Array.isArray(t.legs) && t.legs.length ? `${t.legs.length}f` : '';
                                            const metaParts = [`Gross ${fmtSigned(gross, sym)}`, tDur, fillCnt].filter(Boolean).join(' · ');
                                            return `
                                                <tr class="tv-bp-pnl-trade-row" data-pnl-idx="${absIdx}" style="cursor:pointer;background:${isInsp ? (theme.isDark ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0.08)') : 'transparent'};">
                                                    <td data-col="sym" style="padding:6px 8px;border-bottom:1px solid ${theme.border};"><strong>${escHtml(t.symbol || '—')}</strong>${t.productType ? ` <span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(t.productType)}</span>` : ''}</td>
                                                    <td data-col="side" style="padding:6px 8px;border-bottom:1px solid ${theme.border};font-weight:700;color:${t.type === 'BUY' ? '#089981' : '#f23645'};">${window.TVFyersHistoryReconcile ? window.TVFyersHistoryReconcile.formatSideQtyCell(t, snap && snap.positions, qtyDec, theme, isFyers) : `${escHtml(t.type)} ${fmtNum(t.lots, qtyDec)}`}</td>
                                                    <td data-col="px" style="padding:6px 8px;border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${fmtNum(t.open_price, pxDec)} → ${t.close_price > 0 ? fmtNum(t.close_price, pxDec) : '₹0 (Exp)'}</td>
                                                    <td data-col="chg" style="padding:6px 8px;border-bottom:1px solid ${theme.border};color:#f23645;font-variant-numeric:tabular-nums;">-${sym}${fmtNum(chg, 2)}</td>
                                                    <td data-col="net" style="padding:6px 8px;border-bottom:1px solid ${theme.border};font-weight:700;color:${net >= 0 ? '#089981' : '#f23645'};font-variant-numeric:tabular-nums;">${fmtSigned(net, sym)}</td>
                                                    <td data-col="act" style="padding:6px 8px;border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                                                        <span class="tv-pnl-mob-trade-meta" style="color:${theme.muted};">${escHtml(metaParts)}</span>
                                                        <button type="button" class="tv-bp-btn tv-bp-pnl-replay" data-pnl-idx="${absIdx}" style="height:22px;padding:0 6px;background:rgba(124,58,237,0.10);color:${theme.isDark ? '#c4b5fd' : '#6d28d9'};" title="Replay trade live on chart">▶</button>
                                                        <button type="button" class="tv-bp-btn tv-bp-pnl-chart" data-pnl-idx="${absIdx}" style="height:22px;padding:0 6px;background:transparent;color:${theme.text};" title="Show on Chart">${SVG_ICO.chart}</button>
                                                        <button type="button" class="tv-bp-btn tv-bp-pnl-inspect" data-pnl-idx="${absIdx}" style="height:22px;padding:0 7px;font-size:10.5px;${isInsp ? `background:${theme.accent};color:#fff;` : `background:transparent;color:${theme.text};`}" title="Open Order &amp; Fee Breakdown">Details</button>
                                                    </td>
                                                </tr>
                                            `;
                                        }).join('') : `<tr><td colspan="6" style="padding:18px 10px;text-align:center;color:${theme.muted};font-size:11.5px;">${symChipHtml ? `No closed P&amp;L trades match "${escHtml(activeSymLabel)}". ` : 'No closed trades found for this filter.'} ${symChipHtml}</td></tr>`;
                                        })()}
                                    </tbody>
                                </table>
                            </div>
                            ${typeof window !== 'undefined' && window.TVBrokerUIKit?.renderPaginationHtml ? window.TVBrokerUIKit.renderPaginationHtml('pnl_trades', window.TVBrokerUIKit.paginate(shownTrades, state?.tradesPage || 1, state?.tradesPageSize || 100), theme) : ''}
                        </div>
                    </div>`}

                    ${inspectTrade ? renderDetailInspectorHtml({ brokerKey, item: inspectTrade, snap, theme, formatTime, fmtDur, inspectReturnContext: state && state.inspectReturnContext }) : ''}
                </div>
            `
        };
    }

    function csvCell(v) {
        if (v === null || v === undefined) return '""';
        if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '""';
        const s = String(v);
        if (/^-?\d+(\.\d+)?$/.test(s)) return s;
        const safe = /^[=+\-@]/.test(s) ? (`'${s}`) : s;
        return `"${safe.replace(/"/g, '""')}"`;
    }

    function pushCsvRow(lines, arr) {
        lines.push(arr.map(csvCell).join(','));
    }

    /**
     * Generates a complete multi-section UTF-8 CSV report covering KPIs, Period Summary,
     * Symbol Breakdown, Trade/Campaign Itemized Charges, Order-by-Order & Fill Audit,
     * and (for FYERS) Official Day-wise Statement Charges.
     */
    function buildFullCsvReport({ brokerKey, rows, snap, state, formatTime, fmtDur, reversalMode = '', symbolFilter = '', singleTrade = null }) {
        const isFyers = brokerKey === 'fyers';
        const pxDec = isFyers ? 2 : 4;
        const qtyDec = isFyers ? 0 : 2;
        const gran = (state && state.granularity) || 'day';
        const tzMode = (state && state.tzMode) || 'ist';
        const serverOffSec = (state && state.serverOffSec) || 0;
        const selPeriodKey = (state && state.selectedPeriodKey) || '';
        const fFrom = (state && state.fromDate) || '';
        const fTo = (state && state.toDate) || '';
        const accLabel = (snap && snap.targetAccount && (snap.targetAccount.displayName || snap.targetAccount.nickname || snap.targetAccount.fyId || snap.targetAccount.id)) || brokerKey.toUpperCase();

        const targetRows = singleTrade ? [singleTrade] : (rows || []);
        const allItems = normalizeRowsForAnalytics(brokerKey, targetRows);
        const fullAgg = computeAggregate(allItems, gran, tzMode, serverOffSec);
        const selPeriod = (!singleTrade && selPeriodKey) ? fullAgg.periodsAsc.find((p) => p.key === selPeriodKey) : null;
        const agg = selPeriod
            ? computeAggregate(normalizeRowsForAnalytics(brokerKey, selPeriod.trades), gran, tzMode, serverOffSec)
            : fullAgg;
        const shownTrades = selPeriod
            ? selPeriod.trades
            : allItems.slice().sort((a, b) => b.tMs - a.tMs).map((it) => it.row);

        const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        const nFix = (v, d = 2) => Number.isFinite(Number(v)) ? Number(v).toFixed(d) : '';
        const lines = [];

        // 1. Summary & Official Reconciliation
        pushCsvRow(lines, ['[SUMMARY & KPI OVERVIEW]']);
        pushCsvRow(lines, ['Metric', 'Value']);
        pushCsvRow(lines, ['Report Scope', singleTrade ? `Single Trade Inspector (${singleTrade.symbol || ''})` : 'Full P&L Analytics']);
        pushCsvRow(lines, ['Broker', String(brokerKey || '').toUpperCase()]);
        pushCsvRow(lines, ['Account', accLabel]);
        if (isFyers) pushCsvRow(lines, ['Reversal Grouping Mode', reversalMode === 'split_at_zero' ? 'Split @0' : '0->0 Flip']);
        pushCsvRow(lines, ['Granularity', gran.toUpperCase()]);
        pushCsvRow(lines, ['Timezone', tzMode.toUpperCase()]);
        pushCsvRow(lines, ['Date Filter', (fFrom || fTo) ? `${fFrom || 'Start'} to ${fTo || 'Today'}` : 'All Dates']);
        if (selPeriod) pushCsvRow(lines, ['Selected Period Filter', selPeriod.label]);
        if (symbolFilter) pushCsvRow(lines, ['Symbol Filter', symbolFilter]);
        pushCsvRow(lines, ['Total Closed Trades', agg.totalTrades]);
        pushCsvRow(lines, ['Winning Trades', agg.winCount]);
        pushCsvRow(lines, ['Losing Trades', agg.lossCount]);
        pushCsvRow(lines, ['Win Rate (%)', nFix(agg.winRate, 2)]);
        pushCsvRow(lines, ['Profit Factor', agg.profitFactor === Infinity ? 'INF' : nFix(agg.profitFactor, 2)]);
        pushCsvRow(lines, ['Gross P&L', nFix(agg.totalGross, 2)]);
        pushCsvRow(lines, ['Total Charges & Swap', nFix(-agg.totalCharges, 2)]);
        pushCsvRow(lines, ['Net P&L', nFix(agg.totalNet, 2)]);
        pushCsvRow(lines, ['Average Win', nFix(agg.avgWin, 2)]);
        pushCsvRow(lines, ['Average Loss', nFix(agg.avgLoss, 2)]);
        pushCsvRow(lines, ['Max Drawdown', nFix(agg.maxDd > 0 ? -agg.maxDd : 0, 2)]);
        if (agg.bestPeriod) pushCsvRow(lines, ['Best Period', `${agg.bestPeriod.label} (${nFix(agg.bestPeriod.net, 2)})`]);
        if (agg.worstPeriod) pushCsvRow(lines, ['Worst Period', `${agg.worstPeriod.label} (${nFix(agg.worstPeriod.net, 2)})`]);

        if (isFyers && snap && snap.reportsSummary && !singleTrade) {
            const off = resolveFyersScopedOfficial(snap, fFrom, fTo);
            const scopeNote = off.realScopeLabel ? ` (${off.realScopeLabel})` : '';
            if (off.hasOffReal && off.offGross !== null) {
                pushCsvRow(lines, [`FYERS Official Gross Realised P&L${scopeNote}`, nFix(off.offGross, 2)]);
                pushCsvRow(lines, [`FYERS Official Net Realised P&L${scopeNote}`, nFix(off.offNet, 2)]);
            }
            if (off.hasOffChg && off.offChg !== null) {
                pushCsvRow(lines, ['FYERS Official Billed Charges', nFix(-off.offChg, 2)]);
                pushCsvRow(lines, ['FYERS Official Billed Brokerage', nFix(off.offBrok, 2)]);
                pushCsvRow(lines, ['FYERS Official Statutory & Taxes', nFix(off.offTaxes, 2)]);
            }
            if (Math.abs(off.nonTradeFees || 0) >= 0.01) {
                pushCsvRow(lines, ['FYERS Ledger Non-Trade Fees (Sq-off/DP/AMC)', nFix(off.nonTradeFees, 2)]);
            }
            if (off.canReconcileCash && Math.abs(off.unclassifiedAdj || 0) >= 0.01) {
                pushCsvRow(lines, ['FYERS Ledger Other Unclassified Adjustment', nFix(off.unclassifiedAdj, 2)]);
            }
            if (off.ledger) {
                const ledTag = off.ledger.scopeLabel ? ` (${off.ledger.scopeLabel})` : '';
                pushCsvRow(lines, [`FYERS Ledger Closing Balance${ledTag}`, nFix(off.ledger.closing, 2)]);
                pushCsvRow(lines, [`FYERS Ledger Opening Balance${ledTag}`, nFix(off.ledger.opening, 2)]);
                pushCsvRow(lines, [`FYERS Ledger Net Funds Flow${ledTag}`, nFix(off.ledger.netFundsFlow, 2)]);
                pushCsvRow(lines, [`FYERS Ledger Trading & Fees Net${ledTag}`, nFix(off.ledger.tradingFeesNet, 2)]);
                pushCsvRow(lines, [`FYERS Ledger Actual Net Change${ledTag}`, nFix(off.ledger.actualNetChange, 2)]);
            }
        }
        lines.push('');

        // 2. Period Breakdown
        if (!singleTrade) {
            pushCsvRow(lines, [`[${gran.toUpperCase()} PERIOD SUMMARY]`]);
            pushCsvRow(lines, ['PeriodKey', 'PeriodLabel', 'Trades', 'Wins', 'Losses', 'WinRatePct', 'GrossPnl', 'Charges', 'NetPnl', 'BestTradeNet', 'WorstTradeNet']);
            for (const b of agg.periodsDesc) {
                const wr = b.trades.length > 0 ? (b.wins / b.trades.length) * 100 : 0;
                pushCsvRow(lines, [
                    b.key, b.label, b.trades.length, b.wins, b.losses, nFix(wr, 1),
                    nFix(b.gross, 2), nFix(-b.charges, 2), nFix(b.net, 2),
                    nFix(b.best, 2), nFix(b.worst, 2)
                ]);
            }
            lines.push('');

            // 3. Symbol Breakdown
            const symMap = new Map();
            for (const t of shownTrades) {
                const sName = String(t.symbol || 'UNKNOWN');
                const b = symMap.get(sName) || { symbol: sName, count: 0, wins: 0, gross: 0, charges: 0, net: 0 };
                const net = Number(t.profit || 0);
                const gross = Number(t.gross_profit != null ? t.gross_profit : net);
                const chg = isFyers ? Math.abs(Number(t.commission || 0)) : Math.abs(Number(t.commission || 0) + Number(t.swap || 0));
                b.count += 1;
                if (net > 0 || (net === 0 && gross > 0)) b.wins += 1;
                b.gross += gross;
                b.charges += chg;
                b.net += net;
                symMap.set(sName, b);
            }
            const symbolRows = Array.from(symMap.values()).sort((a, b) => b.net - a.net);
            pushCsvRow(lines, ['[SYMBOL BREAKDOWN]']);
            pushCsvRow(lines, ['Symbol', 'Trades', 'Wins', 'WinRatePct', 'GrossPnl', 'Charges', 'NetPnl']);
            for (const sb of symbolRows) {
                const wr = sb.count > 0 ? (sb.wins / sb.count) * 100 : 0;
                pushCsvRow(lines, [sb.symbol, sb.count, sb.wins, nFix(wr, 1), nFix(sb.gross, 2), nFix(-sb.charges, 2), nFix(sb.net, 2)]);
            }
            lines.push('');
        }

        // 4. Trades & Itemized Charges
        pushCsvRow(lines, ['[TRADES & ITEMIZED CHARGES]']);
        pushCsvRow(lines, [
            'TradeOrCampaignId', 'Symbol', 'ProductType', 'Side', 'Qty', 'OrderCount', 'FillCount',
            'ReversalStatus', 'OpenPrice', 'ClosePrice', 'PointsCaptured', 'GrossPnl',
            'Turnover', 'Brokerage', 'ExchangeTxnCharges', 'STT_CTT', 'StampDuty', 'SEBI_Charges', 'NSE_IPFT', 'GST',
            'Swap', 'TotalCharges', 'NetPnl', 'BreakEvenPts', 'Duration', 'OpenTime', 'CloseTime'
        ]);
        for (let idx = 0; idx < shownTrades.length; idx++) {
            const t = shownTrades[idx];
            const cid = String(t.campaignId || t.positionId || t.ticket || t.orderNumber || `C_${idx + 1}`);
            const net = Number(t.profit || 0);
            const gross = Number(t.gross_profit != null ? t.gross_profit : net);
            const swap = Number(t.swap || 0);
            const chg = isFyers ? Math.abs(Number(t.commission || 0)) : Math.abs(Number(t.commission || 0) + swap);
            const brk = t.chargesBreakdown || null;
            const legs = Array.isArray(t.legs) && t.legs.length ? t.legs : [t];
            const ordGroups = buildOrderGroups(t, brokerKey, snap);
            const ptsCaptured = Number(t.open_price) > 0 && Number(t.close_price) > 0
                ? (String(t.type || '').toUpperCase() === 'SELL' ? (t.open_price - t.close_price) : (t.close_price - t.open_price))
                : 0;
            const qtyBase = Number(t.totalEntryQty || t.lots || 0);
            const breakEven = qtyBase > 0 ? (chg / qtyBase) : 0;
            const revTag = t.hasSplitReversal ? 'Split @0' : (t.hasReversalFlip ? '0->0 Flip' : (t.isExpiredContract ? 'Expired' : ''));
            const oTime = formatTime ? formatTime(t.openTime || t.open_ts || t.open_time || t.time, legs[0]) : '';
            const cTime = formatTime ? formatTime(t.closeTime || t.close_ts || t.close_time || t.lastFillTime || t.time, legs[legs.length - 1]) : '';
            const dStr = fmtDur ? fmtDur(t.durationMs) : '';

            pushCsvRow(lines, [
                cid, t.symbol || '', t.productType || '', t.type || '', nFix(t.lots, qtyDec),
                t.orderCount || ordGroups.length, legs.length, revTag,
                Number(t.open_price) > 0 ? nFix(t.open_price, pxDec) : '',
                Number(t.close_price) > 0 ? nFix(t.close_price, pxDec) : (t.isExpiredContract ? '0 (Expired)' : ''),
                ptsCaptured !== 0 ? nFix(ptsCaptured, pxDec) : '',
                nFix(gross, 2),
                brk ? nFix(brk.turnover, 2) : '',
                brk ? nFix(brk.brokerage, 2) : nFix(Math.abs(Number(t.commission || 0)), 2),
                brk ? nFix(brk.transaction, 2) : '',
                brk ? nFix(brk.stt, 2) : '',
                brk ? nFix(brk.stamp, 2) : '',
                brk ? nFix(brk.sebi, 2) : '',
                brk ? nFix(brk.ipft, 2) : '',
                brk ? nFix(brk.gst, 2) : '',
                nFix(swap, 2), nFix(-chg, 2), nFix(net, 2),
                nFix(breakEven, 2), dStr, oTime, cTime
            ]);
        }
        lines.push('');

        // 5. Order-by-Order & Fill Audit
        pushCsvRow(lines, ['[ORDER-BY-ORDER & FILLS AUDIT]']);
        pushCsvRow(lines, [
            'TradeOrCampaignId', 'Symbol', 'OrderNumber', 'ExchOrdId', 'Side', 'OrderType', 'Status', 'Source',
            'Qty', 'AvgFillPrice', 'OrderTurnover', 'Brokerage', 'ExchangeTxnCharges', 'STT_CTT', 'StampDuty',
            'SEBI_Charges', 'GST', 'OrderTotalCharge', 'FillsCount', 'FillIds', 'FillPricesAndQtys', 'OrderTime'
        ]);
        for (let idx = 0; idx < shownTrades.length; idx++) {
            const t = shownTrades[idx];
            const cid = String(t.campaignId || t.positionId || t.ticket || t.orderNumber || `C_${idx + 1}`);
            const ordGroups = buildOrderGroups(t, brokerKey, snap);
            for (const og of ordGroups) {
                const ob = og.brk;
                const om = og.meta || {};
                const fillIds = og.fills.map((lg) => String(lg.tradeNumber || lg.ticket || lg.deal || '')).filter(Boolean).join(' | ');
                const fillsSummary = og.fills.map((lg) => {
                    const q = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                    const p = Number(lg.tradePrice || lg.price || lg.close_price || lg.open_price || 0);
                    return `${q}@${p}`;
                }).join(' | ');
                pushCsvRow(lines, [
                    cid, t.symbol || '', og.oid, om.exchOrdId || (og.ref && og.ref.exchangeOrderNo) || '',
                    og.side, om.orderType || (og.ref && og.ref.orderType) || '', om.status || '', om.ordSource || '',
                    nFix(og.qty, qtyDec), nFix(og.avgPx, pxDec), nFix(og.val, 2),
                    ob ? nFix(ob.brokerage, 2) : '',
                    ob ? nFix(ob.transaction, 2) : '',
                    ob ? nFix(ob.stt, 2) : '',
                    ob ? nFix(ob.stamp, 2) : '',
                    ob ? nFix(ob.sebi, 2) : '',
                    ob ? nFix(ob.gst, 2) : '',
                    nFix(-Number(og.effectiveCharge || 0), 2),
                    og.fills.length, fillIds, fillsSummary,
                    formatTime ? formatTime(og.time || (og.ref && og.ref.updatedAtMs), og.ref) : ''
                ]);
            }
        }

        // 6. FYERS Official Day-Wise Charges History
        if (isFyers && snap && Array.isArray(snap.historyCharges) && !singleTrade) {
            const filtChg = snap.historyCharges.filter((c) => {
                const ds = String(c.dateStr || c.date || '').trim();
                if (!fFrom && !fTo) return true;
                if (!ds || ds === '—') return false;
                if (fFrom && ds < fFrom) return false;
                if (fTo && ds > fTo) return false;
                return true;
            });
            if (filtChg.length > 0) {
                lines.push('');
                pushCsvRow(lines, ['[FYERS OFFICIAL DAY-WISE CHARGES STATEMENT]']);
                pushCsvRow(lines, ['Date', 'Turnover', 'Brokerage', 'STT_CTT', 'ExchangeTxnCharges', 'SEBI', 'StampDuty', 'IPFT', 'GST', 'TotalCharges']);
                for (const c of filtChg) {
                    pushCsvRow(lines, [
                        c.dateStr || c.date || '',
                        nFix(c.turnover, 2), nFix(c.brokerage, 2), nFix(c.stt, 2),
                        nFix(c.transactionCharges, 2), nFix(c.sebi, 2), nFix(c.stamp, 2),
                        nFix(c.ipft, 2), nFix(c.gst, 2), nFix(c.total, 2)
                    ]);
                }
            }
        }

        return '\uFEFF' + lines.join('\r\n');
    }

    global.TVPnlAnalytics = {
        renderPanelHtml,
        renderDetailInspectorHtml,
        resolveFyersScopedOfficial,
        computeAggregate,
        buildOrderGroups,
        buildFullCsvReport
    };
})(window);
