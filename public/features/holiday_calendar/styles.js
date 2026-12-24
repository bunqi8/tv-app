/* Styles for the redesigned Holiday Calendar Modal (Desktop + Mobile responsive). */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-holiday-calendar-modal';
    const STYLE_ID = 'tv-holiday-calendar-css-v2';

    function ensureCss() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const old = document.getElementById('tv-holiday-calendar-css');
        if (old) old.remove();
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${MODAL_ID} {
                --hc-bg: var(--tv-color-popup-background, #ffffff);
                --hc-fg: var(--tv-color-popup-element-text, #131722);
                --hc-line: var(--tv-color-popup-element-divider-background, rgba(120,123,134,0.18));
                --hc-soft: rgba(120,123,134,0.06);
                --hc-accent: #2962ff;
                --hc-full: #dc2626;
                --hc-full-bg: rgba(239,68,68,0.14);
                --hc-early: #d97706;
                --hc-early-bg: rgba(245,158,11,0.18);
                --hc-part: #0284c7;
                --hc-part-bg: rgba(14,165,233,0.16);
                --hc-spec: #059669;
                --hc-spec-bg: rgba(16,185,129,0.16);
                --hc-extra: #7c3aed;
                --hc-extra-bg: rgba(168,85,247,0.16);
                --hc-open: #059669;
                position: fixed; inset: 0; z-index: 100050;
                display: flex; align-items: center; justify-content: center;
                background: rgba(10,14,22,0.52); backdrop-filter: blur(2px);
                padding: 16px;
                font: 400 13px/18px -apple-system,"system-ui","Trebuchet MS",Roboto,sans-serif;
            }
            #${MODAL_ID} * { box-sizing: border-box; }
            #${MODAL_ID} .hc-card {
                width: min(820px, 100%); max-height: min(90vh, 790px);
                display: flex; flex-direction: column; overflow: hidden;
                border-radius: 14px; background: var(--hc-bg); color: var(--hc-fg);
                border: 1px solid rgba(120,123,134,0.26);
                box-shadow: 0 22px 60px rgba(0,0,0,0.34);
            }
            #${MODAL_ID} .hc-head {
                flex-shrink: 0; display: flex; align-items: flex-start; justify-content: space-between;
                gap: 12px; padding: 14px 18px 10px; border-bottom: 1px solid var(--hc-line);
            }
            #${MODAL_ID} .hc-title { font-size: 16px; font-weight: 700; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; letter-spacing: -0.01em; }
            #${MODAL_ID} .hc-src-badge { font-size: 10.5px; font-weight: 600; padding: 2px 7px; border-radius: 999px; background: var(--hc-soft); opacity: 0.85; }
            #${MODAL_ID} .hc-sub { font-size: 11.5px; opacity: 0.68; margin-top: 2px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
            #${MODAL_ID} .hc-sub a { color: var(--hc-accent); text-decoration: none; font-weight: 500; }
            #${MODAL_ID} .hc-close { border: none; background: transparent; color: inherit; width: 30px; height: 30px; border-radius: 8px; font-size: 20px; line-height: 1; cursor: pointer; opacity: 0.65; flex-shrink: 0; }
            #${MODAL_ID} .hc-close:hover { background: var(--hc-soft); opacity: 1; }

            #${MODAL_ID} .hc-switcher {
                flex-shrink: 0; display: flex; gap: 6px; padding: 9px 18px; overflow-x: auto;
                scrollbar-width: none; border-bottom: 1px solid var(--hc-line); background: var(--hc-soft);
            }
            #${MODAL_ID} .hc-switcher::-webkit-scrollbar { display: none; }
            #${MODAL_ID} .hc-sw {
                flex-shrink: 0; display: inline-flex; align-items: center; gap: 5px;
                border: 1px solid rgba(120,123,134,0.22); background: var(--hc-bg); color: inherit;
                border-radius: 999px; padding: 4px 11px; font-size: 11.5px; font-weight: 500;
                white-space: nowrap; cursor: pointer; transition: all 0.12s;
            }
            #${MODAL_ID} .hc-sw:hover { border-color: rgba(41,98,255,0.45); }
            #${MODAL_ID} .hc-sw.active { background: var(--hc-accent); color: #fff; border-color: var(--hc-accent); font-weight: 600; }
            #${MODAL_ID} .hc-sw-dot { width: 6px; height: 6px; border-radius: 50%; background: #10b981; }
            #${MODAL_ID} .hc-sw.active .hc-sw-dot { background: #fff; }

            #${MODAL_ID} .hc-cards { flex-shrink: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 12px 18px 8px; }
            #${MODAL_ID} .hc-stat { border: 1px solid var(--hc-line); border-radius: 10px; padding: 9px 12px; background: var(--hc-soft); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
            #${MODAL_ID} .hc-stat-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
            #${MODAL_ID} .hc-stat-k { font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #${MODAL_ID} .hc-cd-pill { font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: rgba(41,98,255,0.12); color: var(--hc-accent); white-space: nowrap; }
            #${MODAL_ID} .hc-stat-v { font-size: 13.5px; font-weight: 700; display: flex; align-items: center; gap: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #${MODAL_ID} .hc-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
            #${MODAL_ID} .hc-stat-s { font-size: 11.5px; opacity: 0.72; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

            #${MODAL_ID} .hc-tabs {
                flex-shrink: 0; display: flex; align-items: center; gap: 4px;
                padding: 2px 18px 0; border-bottom: 1px solid var(--hc-line); overflow-x: auto; scrollbar-width: none;
            }
            #${MODAL_ID} .hc-tabs::-webkit-scrollbar { display: none; }
            #${MODAL_ID} .hc-tab {
                flex-shrink: 0; border: none; background: transparent; color: inherit;
                padding: 8px 11px; font-size: 12.5px; font-weight: 600; cursor: pointer;
                opacity: 0.62; border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap;
            }
            #${MODAL_ID} .hc-tab:hover { opacity: 0.9; }
            #${MODAL_ID} .hc-tab.active { opacity: 1; color: var(--hc-accent); border-bottom-color: var(--hc-accent); }
            #${MODAL_ID} .hc-tab-right { margin-left: auto; display: flex; align-items: center; gap: 6px; padding-bottom: 6px; flex-shrink: 0; }
            #${MODAL_ID} .hc-seg { display: inline-flex; border: 1px solid var(--hc-line); border-radius: 7px; padding: 2px; background: var(--hc-soft); }
            #${MODAL_ID} .hc-seg button { border: none; background: transparent; color: inherit; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 5px; cursor: pointer; opacity: 0.68; }
            #${MODAL_ID} .hc-seg button.active { background: var(--hc-bg); opacity: 1; color: var(--hc-accent); box-shadow: 0 1px 2px rgba(0,0,0,0.12); }
            #${MODAL_ID} .hc-yr-sel { border: 1px solid var(--hc-line); background: var(--hc-bg); color: inherit; border-radius: 6px; padding: 3px 7px; font-size: 11.5px; font-weight: 500; }

            #${MODAL_ID} .hc-body { overflow-y: auto; padding: 12px 18px 14px; flex: 1; min-height: 220px; -webkit-overflow-scrolling: touch; }

            /* Calendar Month View */
            #${MODAL_ID} .hcv-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
            #${MODAL_ID} .hcv-nav { display: flex; align-items: center; gap: 6px; }
            #${MODAL_ID} .hcv-btn { border: 1px solid var(--hc-line); background: var(--hc-bg); color: inherit; border-radius: 7px; min-width: 28px; height: 28px; padding: 0 8px; font-size: 12px; font-weight: 600; cursor: pointer; }
            #${MODAL_ID} .hcv-btn:hover { border-color: var(--hc-accent); color: var(--hc-accent); }
            #${MODAL_ID} .hcv-label { font-size: 14.5px; font-weight: 700; min-width: 132px; text-align: center; }
            #${MODAL_ID} .hcv-legend { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 11px; opacity: 0.78; }
            #${MODAL_ID} .hcv-leg { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
            #${MODAL_ID} .hcv-dow { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; margin-bottom: 4px; font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.55; text-align: center; }
            #${MODAL_ID} .hcv-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
            #${MODAL_ID} .hcv-cell {
                position: relative; min-height: 58px; border-radius: 9px; padding: 5px 6px;
                border: 1px solid var(--hc-line); background: var(--hc-bg);
                display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
                cursor: pointer; text-align: left; color: inherit; font: inherit;
                transition: transform 0.08s, border-color 0.1s;
            }
            #${MODAL_ID} .hcv-cell:hover { border-color: var(--hc-accent); }
            #${MODAL_ID} .hcv-cell.empty { background: transparent; border-color: transparent; cursor: default; pointer-events: none; }
            #${MODAL_ID} .hcv-cell.wknd { background: var(--hc-soft); opacity: 0.62; }
            #${MODAL_ID} .hcv-cell.full { background: var(--hc-full-bg); border-color: rgba(239,68,68,0.36); opacity: 1; }
            #${MODAL_ID} .hcv-cell.early_close { background: var(--hc-early-bg); border-color: rgba(245,158,11,0.40); opacity: 1; }
            #${MODAL_ID} .hcv-cell.morn_only, #${MODAL_ID} .hcv-cell.eve_only { background: var(--hc-part-bg); border-color: rgba(14,165,233,0.38); opacity: 1; }
            #${MODAL_ID} .hcv-cell.special { background: var(--hc-spec-bg); border-color: rgba(16,185,129,0.44); opacity: 1; }
            #${MODAL_ID} .hcv-cell.today { box-shadow: inset 0 0 0 2px var(--hc-accent); }
            #${MODAL_ID} .hcv-cell.sel { box-shadow: 0 0 0 2px var(--hc-accent); }
            #${MODAL_ID} .hcv-day { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1; }
            #${MODAL_ID} .hcv-cell.today .hcv-day { color: var(--hc-accent); }
            #${MODAL_ID} .hcv-tag { font-size: 9.5px; line-height: 11px; font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; opacity: 0.88; }
            #${MODAL_ID} .hcv-cell.full .hcv-tag { color: var(--hc-full); }
            #${MODAL_ID} .hcv-cell.early_close .hcv-tag { color: var(--hc-early); }
            #${MODAL_ID} .hcv-cell.morn_only .hcv-tag, #${MODAL_ID} .hcv-cell.eve_only .hcv-tag { color: var(--hc-part); }
            #${MODAL_ID} .hcv-cell.special .hcv-tag { color: var(--hc-spec); }
            #${MODAL_ID} .hcv-detail {
                margin-top: 10px; border: 1px solid var(--hc-line); border-radius: 10px;
                padding: 10px 12px; background: var(--hc-soft);
                display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
            }
            #${MODAL_ID} .hcv-det-title { font-size: 13.5px; font-weight: 700; }
            #${MODAL_ID} .hcv-det-sub { font-size: 11.5px; opacity: 0.76; margin-top: 2px; }
            #${MODAL_ID} .hcv-streak { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: rgba(239,68,68,0.12); color: var(--hc-full); }

            /* Year Heatmap View (12 mini-months) */
            #${MODAL_ID} .hcy-stats { display: flex; gap: 8px; flex-wrap: wrap; font-size: 11.5px; opacity: 0.8; }
            #${MODAL_ID} .hcy-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
            #${MODAL_ID} .hcy-mo {
                border: 1px solid var(--hc-line); border-radius: 9px; padding: 7px 8px;
                background: var(--hc-bg); cursor: pointer; text-align: left; color: inherit; font: inherit;
                transition: border-color 0.1s;
            }
            #${MODAL_ID} .hcy-mo:hover { border-color: var(--hc-accent); }
            #${MODAL_ID} .hcy-mo-h { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; font-weight: 700; margin-bottom: 4px; }
            #${MODAL_ID} .hcy-mo-cnt { font-size: 10px; font-weight: 600; opacity: 0.65; }
            #${MODAL_ID} .hcy-dots { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; font-size: 9px; text-align: center; font-variant-numeric: tabular-nums; }
            #${MODAL_ID} .hcy-d { height: 15px; line-height: 15px; border-radius: 3px; opacity: 0.7; }
            #${MODAL_ID} .hcy-d.wknd { opacity: 0.3; }
            #${MODAL_ID} .hcy-d.full { background: #ef4444; color: #fff; opacity: 1; font-weight: 700; }
            #${MODAL_ID} .hcy-d.early_close { background: #f59e0b; color: #fff; opacity: 1; font-weight: 700; }
            #${MODAL_ID} .hcy-d.morn_only, #${MODAL_ID} .hcy-d.eve_only { background: #0ea5e9; color: #fff; opacity: 1; font-weight: 700; }
            #${MODAL_ID} .hcy-d.special { background: #10b981; color: #fff; opacity: 1; font-weight: 700; }
            #${MODAL_ID} .hcy-d.today { outline: 1.5px solid var(--hc-accent); outline-offset: -1px; font-weight: 700; opacity: 1; }

            /* Agenda / List Cards (grouped by month) */
            #${MODAL_ID} .hcl-grp { margin-bottom: 12px; }
            #${MODAL_ID} .hcl-grp:last-child { margin-bottom: 0; }
            #${MODAL_ID} .hcl-mo { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.56; margin: 2px 0 6px; display: flex; justify-content: space-between; }
            #${MODAL_ID} .hcl-row {
                display: flex; align-items: center; gap: 11px; padding: 8px 10px; margin-bottom: 5px;
                border: 1px solid var(--hc-line); border-radius: 10px; background: var(--hc-bg);
                cursor: pointer; transition: border-color 0.1s;
            }
            #${MODAL_ID} .hcl-row:hover { border-color: var(--hc-accent); }
            #${MODAL_ID} .hcl-leaf {
                width: 42px; height: 42px; flex-shrink: 0; border-radius: 9px;
                background: var(--hc-soft); border: 1px solid var(--hc-line);
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                line-height: 1; font-variant-numeric: tabular-nums;
            }
            #${MODAL_ID} .hcl-leaf .m { font-size: 9px; font-weight: 700; text-transform: uppercase; opacity: 0.62; }
            #${MODAL_ID} .hcl-leaf .d { font-size: 16px; font-weight: 800; margin-top: 2px; }
            #${MODAL_ID} .hcl-leaf.full { background: var(--hc-full-bg); border-color: rgba(239,68,68,0.28); color: var(--hc-full); }
            #${MODAL_ID} .hcl-leaf.early_close { background: var(--hc-early-bg); border-color: rgba(245,158,11,0.32); color: var(--hc-early); }
            #${MODAL_ID} .hcl-leaf.morn_only, #${MODAL_ID} .hcl-leaf.eve_only { background: var(--hc-part-bg); border-color: rgba(14,165,233,0.30); color: var(--hc-part); }
            #${MODAL_ID} .hcl-leaf.special { background: var(--hc-spec-bg); border-color: rgba(16,185,129,0.34); color: var(--hc-spec); }
            #${MODAL_ID} .hcl-leaf.extra { background: var(--hc-extra-bg); border-color: rgba(168,85,247,0.32); color: var(--hc-extra); }
            #${MODAL_ID} .hcl-main { flex: 1; min-width: 0; }
            #${MODAL_ID} .hcl-name { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #${MODAL_ID} .hcl-meta { font-size: 11.5px; opacity: 0.68; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #${MODAL_ID} .hcl-right { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; flex-shrink: 0; }
            #${MODAL_ID} .hc-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 700; white-space: nowrap; }
            #${MODAL_ID} .hc-pill.full { background: var(--hc-full-bg); color: var(--hc-full); }
            #${MODAL_ID} .hc-pill.early_close { background: var(--hc-early-bg); color: var(--hc-early); }
            #${MODAL_ID} .hc-pill.morn_only, #${MODAL_ID} .hc-pill.eve_only { background: var(--hc-part-bg); color: var(--hc-part); }
            #${MODAL_ID} .hc-pill.special { background: var(--hc-spec-bg); color: var(--hc-spec); }
            #${MODAL_ID} .hc-pill.extra { background: var(--hc-extra-bg); color: var(--hc-extra); }
            #${MODAL_ID} .hcl-rel { font-size: 10.5px; opacity: 0.6; font-variant-numeric: tabular-nums; white-space: nowrap; }

            #${MODAL_ID} .hc-foot {
                flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
                gap: 10px; padding: 9px 18px; border-top: 1px solid var(--hc-line);
                background: var(--hc-soft); font-size: 11px;
            }
            #${MODAL_ID} .hc-foot-note { opacity: 0.7; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #${MODAL_ID} .hc-foot-acts { display: flex; gap: 6px; flex-shrink: 0; }
            #${MODAL_ID} .hc-act {
                border: 1px solid rgba(120,123,134,0.28); background: var(--hc-bg); color: inherit;
                border-radius: 7px; padding: 4px 10px; font-size: 11.5px; font-weight: 600; cursor: pointer; white-space: nowrap;
            }
            #${MODAL_ID} .hc-act:hover { border-color: var(--hc-accent); color: var(--hc-accent); }
            #${MODAL_ID} .hc-empty { padding: 30px 14px; text-align: center; opacity: 0.65; }

            /* Economic Events Tab (MT5 Native Calendar) */
            #${MODAL_ID} .hce-controls { display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; }
            #${MODAL_ID} .hce-alert-bar {
                display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
                padding: 6px 9px; border-radius: 9px; background: var(--hc-soft); border: 1px solid var(--hc-line);
            }
            #${MODAL_ID} .hce-ab-lbl { font-size: 11px; font-weight: 700; opacity: 0.78; white-space: nowrap; }
            #${MODAL_ID} .hce-ab-btns { display: flex; gap: 5px; flex-wrap: wrap; }
            #${MODAL_ID} .hce-chip.on { background: rgba(16,185,129,0.14); color: var(--hc-spec); border-color: rgba(16,185,129,0.38); opacity: 1; }
            #${MODAL_ID} .hce-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            #${MODAL_ID} .hce-refresh {
                margin-left: auto; border: 1px solid var(--hc-line); background: var(--hc-bg); color: inherit;
                border-radius: 7px; width: 28px; height: 26px; padding: 0;
                display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0;
            }
            #${MODAL_ID} .hce-refresh:hover { border-color: var(--hc-accent); color: var(--hc-accent); }
            #${MODAL_ID} .hce-refresh:disabled { opacity: 0.7; cursor: wait; }
            #${MODAL_ID} .hce-spin-ico { display: block; transform-origin: 50% 50%; flex-shrink: 0; }
            #${MODAL_ID} .hce-refresh.spinning { color: var(--hc-accent); border-color: var(--hc-accent); }
            #${MODAL_ID} .hce-refresh.spinning .hce-spin-ico { animation: hceSpin 0.85s linear infinite; }
            @keyframes hceSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
            #${MODAL_ID} .hce-chips { display: flex; gap: 5px; flex-wrap: wrap; }
            #${MODAL_ID} .hce-chip {
                border: 1px solid var(--hc-line); background: var(--hc-bg); color: inherit;
                border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: 600; cursor: pointer; opacity: 0.78;
            }
            #${MODAL_ID} .hce-chip.active { background: var(--hc-accent); color: #fff; border-color: var(--hc-accent); opacity: 1; }
            #${MODAL_ID} .hce-meta { font-size: 11px; opacity: 0.62; margin-bottom: 8px; font-variant-numeric: tabular-nums; }
            #${MODAL_ID} .hce-card {
                display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; margin-bottom: 5px;
                border: 1px solid var(--hc-line); border-left: 3px solid var(--hc-line);
                border-radius: 9px; background: var(--hc-bg);
            }
            #${MODAL_ID} .hce-card.imp-high { border-left-color: #ef4444; }
            #${MODAL_ID} .hce-card.imp-med { border-left-color: #f59e0b; }
            #${MODAL_ID} .hce-card.imp-hol { border-left-color: #8b5cf6; }
            #${MODAL_ID} .hce-time {
                width: 58px; flex-shrink: 0; display: flex; flex-direction: column; gap: 1px;
                font-variant-numeric: tabular-nums; line-height: 1.15;
            }
            #${MODAL_ID} .hce-time .t { font-size: 12.5px; font-weight: 700; }
            #${MODAL_ID} .hce-time .c { font-size: 10px; opacity: 0.62; }
            #${MODAL_ID} .hce-main { flex: 1; min-width: 0; }
            #${MODAL_ID} .hce-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
            #${MODAL_ID} .hce-cur {
                font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px;
                background: var(--hc-soft); border: 1px solid var(--hc-line); letter-spacing: 0.03em; flex-shrink: 0;
            }
            #${MODAL_ID} .hce-imp { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 999px; flex-shrink: 0; }
            #${MODAL_ID} .hce-imp.imp-high { background: var(--hc-full-bg); color: var(--hc-full); }
            #${MODAL_ID} .hce-imp.imp-med { background: var(--hc-early-bg); color: var(--hc-early); }
            #${MODAL_ID} .hce-imp.imp-low { background: var(--hc-soft); opacity: 0.75; }
            #${MODAL_ID} .hce-imp.imp-hol { background: rgba(139,92,246,0.16); color: #7c3aed; }
            #${MODAL_ID} .hce-name { font-size: 12.5px; font-weight: 600; min-width: 0; }
            #${MODAL_ID} .hce-vals { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 5px; font-variant-numeric: tabular-nums; }
            #${MODAL_ID} .hce-num {
                font-size: 11px; padding: 1px 6px; border-radius: 5px;
                background: var(--hc-soft); border: 1px solid var(--hc-line);
            }
            #${MODAL_ID} .hce-num em { font-style: normal; opacity: 0.58; margin-right: 3px; font-size: 10px; text-transform: uppercase; }
            #${MODAL_ID} .hce-num.beat { background: var(--hc-spec-bg); color: var(--hc-spec); border-color: rgba(16,185,129,0.34); font-weight: 700; }
            #${MODAL_ID} .hce-num.miss { background: var(--hc-full-bg); color: var(--hc-full); border-color: rgba(239,68,68,0.34); font-weight: 700; }

            @media (max-width: 720px) {
                #${MODAL_ID} .hcy-grid { grid-template-columns: repeat(3, 1fr); }
            }
            @media (max-width: 580px) {
                #${MODAL_ID} { padding: 0; align-items: flex-end; }
                #${MODAL_ID} .hc-card { width: 100%; max-height: 92vh; border-radius: 16px 16px 0 0; border-bottom: none; }
                #${MODAL_ID} .hc-head, #${MODAL_ID} .hc-switcher, #${MODAL_ID} .hc-cards, #${MODAL_ID} .hc-tabs, #${MODAL_ID} .hc-body, #${MODAL_ID} .hc-foot { padding-left: 12px; padding-right: 12px; }
                #${MODAL_ID} .hc-cards { grid-template-columns: 1fr 1fr; gap: 7px; }
                #${MODAL_ID} .hc-tabs { flex-wrap: wrap; }
                #${MODAL_ID} .hc-tab { padding: 7px 8px; font-size: 12px; }
                #${MODAL_ID} .hc-tab-right { margin-left: auto; padding: 3px 0 4px; }
                #${MODAL_ID} .hc-stat { padding: 7px 9px; }
                #${MODAL_ID} .hc-stat-v { font-size: 12.5px; }
                #${MODAL_ID} .hcv-cell { min-height: 44px; padding: 4px; align-items: center; justify-content: center; }
                #${MODAL_ID} .hcv-tag { display: none; }
                #${MODAL_ID} .hcv-cell.full::after, #${MODAL_ID} .hcv-cell.early_close::after, #${MODAL_ID} .hcv-cell.morn_only::after, #${MODAL_ID} .hcv-cell.eve_only::after, #${MODAL_ID} .hcv-cell.special::after {
                    content: ""; width: 5px; height: 5px; border-radius: 50%; margin-top: 2px;
                }
                #${MODAL_ID} .hcv-cell.full::after { background: var(--hc-full); }
                #${MODAL_ID} .hcv-cell.early_close::after { background: var(--hc-early); }
                #${MODAL_ID} .hcv-cell.morn_only::after, #${MODAL_ID} .hcv-cell.eve_only::after { background: var(--hc-part); }
                #${MODAL_ID} .hcv-cell.special::after { background: var(--hc-spec); }
                #${MODAL_ID} .hcy-grid { grid-template-columns: repeat(2, 1fr); gap: 8px; }
                #${MODAL_ID} .hcl-right .hcl-rel { display: none; }
                #${MODAL_ID} .hc-foot-note { display: none; }
                #${MODAL_ID} .hc-foot { justify-content: flex-end; }
            }
        `;
        document.head.appendChild(st);
    }

    root.TVHolidayCalStyles = { MODAL_ID, STYLE_ID, ensureCss };
})(typeof window !== 'undefined' ? window : globalThis);
