/**
 * Minimal, Mobile-Friendly Strategy Tester UI Overlay (Zero `<head>` Bytes)
 * -------------------------------------------------------------------------
 * - Eliminates ALL duplicate Paper chrome & redundant inner Popout/Maximize buttons.
 * - Matches MT5 / Fyers / Paper scroll-collapse chrome so scrolling expands table area.
 * - Consistent TZ-aware date formatting (shows year whenever != current year).
 * - Crisp hover / active / press / focus-visible feedback + responsive mobile chips.
 */
(function (root) {
    'use strict';

    const PRESETS = [
        { id: 'default', label: 'All' }, { id: '1Y', label: '1Y' },
        { id: '6M', label: '6M' }, { id: '3M', label: '3M' },
        { id: '1M', label: '1M' }, { id: 'custom', label: 'Custom' },
    ];
    let _stylesInjected = false;
    let _tabsPatched = false;
    let _scrollBound = false;
    let _customOpen = false;

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const fmtIso = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString().slice(0, 10) : '—');
    const _dtCache = new Map();
    function fmtTableDate(raw) {
        const s = String(raw || '').trim();
        const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s*(.*)$/.exec(s);
        if (!m) return s;
        const dd = Number(m[1]), mm = Number(m[2]), yy = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        const d = new Date(Date.UTC(yy, mm - 1, dd));
        if (isNaN(d.getTime())) return s;
        const showYr = yy !== new Date().getFullYear();
        const k = showYr ? 'y' : 'n';
        let f = _dtCache.get(k);
        if (!f) {
            f = new Intl.DateTimeFormat('en-US', { ...(showYr ? { year: 'numeric' } : {}), month: 'short', day: 'numeric', timeZone: 'UTC' });
            _dtCache.set(k, f);
        }
        return `${f.format(d)}${m[4] ? `, ${m[4].toUpperCase()}` : ''}`;
    }

    function injectStyles() {
        if (_stylesInjected || typeof document === 'undefined') return;
        _stylesInjected = true;
        const st = document.createElement('style');
        st.id = 'tv-strat-clean-css';
        st.textContent = `
            #strategy-tester-panel.tv-st-clean .st-tab[data-tab="overview"],
            #strategy-tester-panel.tv-st-clean .st-tab[data-tab="trades"],
            #strategy-tester-panel.tv-st-clean #st-range-bar,
            #strategy-tester-panel.tv-st-clean #st-insights-strip,
            #strategy-tester-panel.tv-st-clean:not(.detached) .st-actions { display:none !important; }
            #strategy-tester-panel.tv-st-clean .st-header {
                display:flex !important; align-items:center !important; justify-content:space-between !important;
                flex-wrap:nowrap !important; gap:8px !important; padding:4px 10px !important; min-height:32px !important;
                transition:padding .15s ease;
            }
            #strategy-tester-panel.tv-st-clean .st-header-top { min-height:24px !important; flex:0 1 auto !important; padding:0 !important; border:0 !important; }
            #strategy-tester-panel.tv-st-clean .st-header-bottom { margin:0 !important; padding:0 !important; border:0 !important; flex:1 1 auto !important; justify-content:space-between !important; min-width:0; }
            #strategy-tester-panel.tv-st-clean .st-tabs { display:flex; align-items:center; gap:2px; overflow-x:auto; scrollbar-width:none; }
            #strategy-tester-panel.tv-st-clean .st-tabs::-webkit-scrollbar { display:none; }
            #strategy-tester-panel.tv-st-clean .st-tab {
                padding:4px 10px !important; border-radius:6px !important; font-size:11.5px !important; font-weight:600 !important;
                transition:background .12s, color .12s, transform .08s; white-space:nowrap;
            }
            #strategy-tester-panel.tv-st-clean .st-tab:hover { background:#f1f5f9 !important; color:#0f172a !important; }
            #strategy-tester-panel.tv-st-clean .st-tab:active { transform:scale(.97); }
            #strategy-tester-panel.tv-st-clean .st-tab.active { background:rgba(37,99,235,0.1) !important; color:#1d4ed8 !important; }
            #st-paper-bridge-bar {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:nowrap; gap:6px;
                padding:4px 10px; border-bottom:1px solid #e2e8f0; background:#f8fafc; overflow-x:auto; scrollbar-width:none;
                max-height:48px; opacity:1; font-size:10.5px; color:#334155; font-variant-numeric:tabular-nums;
                transition:max-height .18s ease, opacity .15s ease, padding .18s ease, border-color .18s ease;
            }
            #st-paper-bridge-bar::-webkit-scrollbar { display:none; }
            #strategy-tester-panel.tv-st-scrolled #st-paper-bridge-bar {
                max-height:0 !important; opacity:0 !important; padding-top:0 !important; padding-bottom:0 !important;
                border-bottom-color:transparent !important; overflow:hidden !important; pointer-events:none;
            }
            #strategy-tester-panel.tv-st-scrolled #st-custom-range-row { display:none !important; }
            #st-paper-bridge-bar .stb-grp { display:inline-flex; align-items:center; flex-wrap:nowrap; gap:4px; flex-shrink:0; }
            #st-paper-bridge-bar .stb-btn, #st-custom-range-row .stb-btn {
                height:24px; padding:0 8px; border-radius:5px; border:1px solid #cbd5e1; background:#fff; color:#0f172a;
                font-size:10.5px; font-weight:600; cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:3px;
                transition:background .12s, border-color .12s, color .12s, transform .08s;
            }
            #st-paper-bridge-bar .stb-btn:hover, #st-custom-range-row .stb-btn:hover { background:#f1f5f9; border-color:#94a3b8; }
            #st-paper-bridge-bar .stb-btn:active, #st-custom-range-row .stb-btn:active { transform:scale(.96); }
            #st-paper-bridge-bar .stb-btn:focus-visible, #st-paper-bridge-bar .stb-range-btn:focus-visible { outline:2px solid #2563eb; outline-offset:1px; }
            #st-paper-bridge-bar .stb-btn.active, #st-custom-range-row .stb-btn.active { background:#2563eb; border-color:#2563eb; color:#fff; }
            #st-paper-bridge-bar .stb-range-btn {
                height:22px; padding:0 6px; border-radius:4px; border:1px solid #cbd5e1; background:#fff; color:#475569;
                font-size:10px; font-weight:600; cursor:pointer; transition:background .12s, color .12s, transform .08s;
            }
            #st-paper-bridge-bar .stb-range-btn:hover { background:#e2e8f0; color:#0f172a; }
            #st-paper-bridge-bar .stb-range-btn:active { transform:scale(.95); }
            #st-paper-bridge-bar .stb-range-btn.active { background:#0f172a; border-color:#0f172a; color:#fff; }
            #st-custom-range-row {
                display:none; align-items:center; flex-wrap:wrap; gap:6px; padding:5px 10px;
                border-bottom:1px solid #e2e8f0; background:#fff; font-size:10.5px; color:#475569;
            }
            #st-custom-range-row.open { display:flex; }
            #st-custom-range-row input[type="date"] { height:24px; padding:0 6px; border:1px solid #cbd5e1; border-radius:5px; font-size:10.5px; color:#0f172a; }
            #strategy-tester-panel.tv-st-clean #st-body { padding:6px 10px !important; scroll-behavior:smooth; }
            #strategy-tester-panel.tv-st-clean .st-table tbody tr { transition:background .1s ease; cursor:pointer; }
            #strategy-tester-panel.tv-st-clean .st-table tbody tr:hover td { background:#f1f5f9 !important; }
            .tv-st-analytics-cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:6px; margin-bottom:8px; }
            .tv-st-acard { padding:7px 9px; border:1px solid #e2e8f0; border-radius:7px; background:#f8fafc; transition:border-color .12s; }
            .tv-st-acard:hover { border-color:#94a3b8; }
            .tv-st-acard .lbl { font-size:10px; color:#64748b; font-weight:600; }
            .tv-st-acard .val { font-size:13px; color:#0f172a; font-weight:700; margin-top:2px; font-variant-numeric:tabular-nums; }
            .tv-st-acard .sub { font-size:10px; color:#64748b; margin-top:1px; }
            .tv-st-paper-callout {
                display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;
                padding:5px 9px; margin-bottom:6px; border-radius:6px; border:1px solid rgba(37,99,235,0.22);
                background:rgba(37,99,235,0.05); font-size:11px; color:#1e3a8a;
            }
            .tvss-wrap { display:grid; grid-template-columns:repeat(auto-fit,minmax(275px,1fr)); gap:8px; width:100%; align-items:stretch; }
            .tvss-card { border:1px solid #e2e8f0; border-radius:9px; background:#f8fafc; padding:8px 10px; display:flex; flex-direction:column; gap:6px; box-sizing:border-box; }
            .tvss-title { font-size:11.5px; font-weight:700; color:#0f172a; display:flex; align-items:center; justify-content:space-between; gap:6px; }
            .tvss-sub { font-size:10px; font-weight:600; color:#64748b; font-variant-numeric:tabular-nums; }
            .tvss-seg { display:flex; flex-wrap:wrap; gap:5px; }
            .tvss-seg button {
                height:28px; padding:0 10px; border-radius:6px; border:1px solid #cbd5e1; background:#fff;
                color:#334155; font-size:11px; font-weight:600; cursor:pointer; transition:all .12s; flex:1 1 auto; white-space:nowrap;
            }
            .tvss-seg button:hover { border-color:#94a3b8; background:#f1f5f9; }
            .tvss-seg button.active { background:#2563eb; border-color:#2563eb; color:#fff; }
            .tvss-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(108px,1fr)); gap:7px; }
            .tvss-kpis { display:grid; grid-template-columns:repeat(3,1fr); gap:6px; margin-top:auto; }
            .tvss-kpi { padding:5px 7px; border-radius:6px; background:#fff; border:1px solid #e2e8f0; }
            .tvss-kpi .kl { font-size:9.5px; color:#64748b; font-weight:600; }
            .tvss-kpi .kv { font-size:12px; color:#0f172a; font-weight:700; font-variant-numeric:tabular-nums; margin-top:1px; }
            .tvss-ranges { display:flex; flex-wrap:wrap; gap:4px; }
            .tvss-rbtn { height:24px; padding:0 8px; border-radius:5px; border:1px solid #cbd5e1; background:#fff; color:#334155; font-size:10.5px; font-weight:600; cursor:pointer; transition:all .12s; }
            .tvss-rbtn:hover { background:#f1f5f9; }
            .tvss-rbtn.active { background:#0f172a; border-color:#0f172a; color:#fff; }
            .tvss-field { display:flex; flex-direction:column; gap:3px; font-size:10.5px; color:#475569; font-weight:600; }
            .tvss-field input { height:28px; padding:0 8px; border:1px solid #cbd5e1; border-radius:6px; background:#fff; color:#0f172a; font-size:12px; font-variant-numeric:tabular-nums; width:100%; box-sizing:border-box; }
            .tvss-field input:focus { outline:none; border-color:#2563eb; box-shadow:0 0 0 2px rgba(37,99,235,0.15); }
            .tvss-actions { display:flex; flex-wrap:wrap; gap:6px; }
            .tvss-btn {
                height:28px; padding:0 10px; border-radius:6px; border:1px solid #cbd5e1; background:#fff;
                color:#0f172a; font-size:11px; font-weight:600; cursor:pointer; transition:all .12s; white-space:nowrap;
            }
            .tvss-btn:hover { background:#f1f5f9; border-color:#94a3b8; }
            .tvss-btn:active { transform:scale(.97); }
            .tvss-btn.primary { background:#2563eb; border-color:#2563eb; color:#fff; }
            .tvss-btn.primary:hover { background:#1d4ed8; }
            .tvss-hint { font-size:10.5px; color:#64748b; line-height:1.35; }
            .tvss-mode-strip { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; padding:6px 10px; margin-bottom:8px; border-radius:8px; border:1px solid #e2e8f0; background:#f8fafc; font-size:11px; color:#334155; }
            .tvss-mode-strip.live { background:rgba(5,150,105,0.06); border-color:rgba(5,150,105,0.28); }
            .tvss-mode-strip.replay { background:rgba(217,119,6,0.07); border-color:rgba(217,119,6,0.3); }
            @media (max-width:720px) { .tvss-wrap { grid-template-columns:1fr; } }
            @media (max-width:680px) {
                #strategy-tester-panel.tv-st-clean .st-header { flex-wrap:wrap !important; gap:4px !important; }
                #strategy-tester-panel.tv-st-clean .st-tab { padding:5px 9px !important; font-size:11px !important; }
                #st-paper-bridge-bar .stb-btn { height:26px; padding:0 8px; font-size:10.5px; }
                #st-paper-bridge-bar .stb-range-btn { height:24px; padding:0 7px; }
                .tv-st-analytics-cards { grid-template-columns:repeat(2,1fr); }
            }
        `;
        document.head.appendChild(st);
    }

    function bindScrollCollapse() {
        if (_scrollBound || typeof document === 'undefined') return;
        const body = document.getElementById('st-body');
        const panel = document.getElementById('strategy-tester-panel');
        if (!body || !panel) return;
        _scrollBound = true;
        body.addEventListener('scroll', () => {
            const top = body.scrollTop || 0;
            if (top >= 20) panel.classList.add('tv-st-scrolled');
            else if (top <= 4) panel.classList.remove('tv-st-scrolled');
        }, { passive: true });
    }

    function applyCleanMode() {
        if (typeof document === 'undefined') return;
        injectStyles();
        bindScrollCollapse();
        const panel = document.getElementById('strategy-tester-panel');
        if (!panel) return;
        panel.classList.add('tv-st-clean');
        const perfTab = panel.querySelector('.st-tab[data-tab="performance"]');
        if (perfTab && perfTab.textContent.trim() !== 'Analytics') perfTab.textContent = 'Analytics';
        const ui = root.StrategyTesterUI;
        if (ui && (ui.activeTab === 'overview' || ui.activeTab === 'trades')) {
            ui.activeTab = 'chains';
            panel.querySelectorAll('.st-tab').forEach((t) => t.classList.toggle('active', t.getAttribute('data-tab') === 'chains'));
            try { ui.saveState?.(); } catch (_) {}
        }
    }

    function buildPaperCallout(onOpenPaper, text) {
        const div = document.createElement('div');
        div.className = 'tv-st-paper-callout';
        div.innerHTML = `<span>${esc(text)}</span><button type="button" style="height:22px;padding:0 9px;border-radius:5px;border:1px solid rgba(37,99,235,0.45);background:#fff;color:#1d4ed8;font-size:10.5px;font-weight:700;cursor:pointer;">Paper ↗</button>`;
        div.querySelector('button').onclick = (e) => { e.stopPropagation(); onOpenPaper(); };
        return div;
    }

    function patchStrategyTabs(bridge) {
        const ui = root.StrategyTesterUI;
        if (_tabsPatched || !ui) return false;
        _tabsPatched = true;
        if (typeof ui.renderActiveTab === 'function') {
            const origRender = ui.renderActiveTab.bind(ui);
            ui.renderActiveTab = function () {
                applyCleanMode();
                const panel = document.getElementById('strategy-tester-panel');
                const body = document.getElementById('st-body');
                if (panel && body && body.scrollTop <= 4) panel.classList.remove('tv-st-scrolled');
                if (this.activeTab === 'overview' || this.activeTab === 'trades') this.activeTab = 'chains';
                const name = bridge.getActiveStrategyName?.() || '';
                if (this.activeTab === 'settings' && body && root.TVStrategySettings?.render) {
                    root.TVStrategySettings.render(body, bridge);
                    return;
                }
                if (this.activeTab === 'performance' && (!this.currentData || !this.currentData.summary)) return;
                const out = origRender();
                if (this.activeTab === 'performance' && body) {
                    const buf = bridge.getBuffer?.(name);
                    const pa = root.TVParityAudit;
                    if (pa && buf && buf.lastInsights && buf.lastInsights.totalChains > 0 && !body.querySelector('.tv-st-analytics-cards')) {
                        const ins = buf.lastInsights;
                        const grid = document.createElement('div');
                        grid.className = 'tv-st-analytics-cards';
                        grid.innerHTML = `
                            <div class="tv-st-acard"><div class="lbl">Avg Hold (Min–Max)</div><div class="val">${pa.fmtDuration(ins.avgHoldMs)}</div><div class="sub">${pa.fmtDuration(ins.minHoldMs)} – ${pa.fmtDuration(ins.maxHoldMs)}</div></div>
                            <div class="tv-st-acard"><div class="lbl">Long vs Short WR</div><div class="val">${ins.longWinRate}% / ${ins.shortWinRate}%</div><div class="sub">${ins.longCount}L / ${ins.shortCount}S chains</div></div>
                            <div class="tv-st-acard"><div class="lbl">Max DD Duration</div><div class="val">${pa.fmtDuration(ins.maxDdDurationMs)}</div><div class="sub">Peak → recovery</div></div>
                            <div class="tv-st-acard"><div class="lbl">Frequency &amp; Exp</div><div class="val">${ins.signalsPerDay} sig/d</div><div class="sub">Expectancy: ${ins.expectancy}</div></div>
                            <div class="tv-st-acard"><div class="lbl">Cache Depth</div><div class="val">${ins.barsEvaluated.toLocaleString()} bars</div><div class="sub">${fmtIso(ins.firstBarMs)} → ${fmtIso(ins.lastBarMs)}</div></div>
                            <div class="tv-st-acard"><div class="lbl">Trade Span</div><div class="val">${ins.totalChains} closed</div><div class="sub">${fmtIso(ins.firstSignalMs)} → ${fmtIso(ins.lastSignalMs)}</div></div>
                        `;
                        body.insertBefore(buildPaperCallout(() => bridge.openInPaper?.(name), 'Positions, Balance, Equity, P&L, History & Ledger live in Paper.'), body.firstChild);
                        body.insertBefore(grid, body.firstChild);
                    }
                }
                if (this.activeTab === 'chains' && body) {
                    // Remove ALL duplicate/noisy info banners so Trade Chains gets full viewport height
                    Array.from(body.children).forEach((el) => {
                        if (el.tagName === 'DIV' && /Active Open Position:|Execution Mode:/i.test(el.textContent || '')) {
                            el.style.display = 'none';
                        }
                    });
                    // Normalize DD/MM/YY table dates -> consistent "Dec 10, 05:30 AM" (auto-year when != current year)
                    body.querySelectorAll('.st-table tbody tr td:nth-child(3), .st-table tbody tr td:nth-child(4)').forEach((td) => {
                        if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test((td.textContent || '').trim())) {
                            td.textContent = fmtTableDate(td.textContent);
                        }
                    });
                }
                return out;
            };
        }
        return true;
    }

    function injectControls(bridge) {
        if (typeof document === 'undefined') return false;
        applyCleanMode();
        if (document.getElementById('st-paper-bridge-bar')) { syncUI(bridge); return true; }
        const rangeBar = document.getElementById('st-range-bar');
        if (!rangeBar || !rangeBar.parentNode) return false;

        const bar = document.createElement('div');
        bar.id = 'st-paper-bridge-bar';
        bar.innerHTML = `
            <div class="stb-grp">
                <select id="st-paper-mode-select" title="Auto-saved Strategy Account (HL + TV ledgers) or saved Paper Account"
                    style="height:24px;padding:0 6px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-size:10.5px;font-weight:600;cursor:pointer;">
                    <option value="__sandbox__">Strategy Account (HL + TV)</option>
                </select>
                <button type="button" id="st-target-lock-btn" class="stb-btn" title="Toggle target lock (pinned symbol/TF vs follow active chart)">\u{1F512} —</button>
                <button type="button" id="st-paper-open-btn" class="stb-btn" title="Open in Paper tab (Positions, History, P&amp;L, Ledger)">Paper ↗</button>
                <button type="button" id="st-paper-save-btn" class="stb-btn" style="border-color:rgba(37,99,235,0.45);background:rgba(37,99,235,0.08);color:#2563eb;" title="Save to permanent Paper Account">+ Save</button>
                <button type="button" id="st-run-all-btn" class="stb-btn" style="border-color:rgba(8,153,129,0.45);background:rgba(8,153,129,0.08);color:#0f766e;" title="Re-run local script over ALL cached bars">⟳ Run All</button>
                <span id="st-prog-wrap" style="display:none;align-items:center;width:64px;height:5px;border-radius:999px;background:#e2e8f0;overflow:hidden;"><span id="st-prog-fill" style="display:block;height:100%;width:0%;background:#059669;transition:width .12s linear;"></span></span>
                <button type="button" id="st-parity-btn" class="stb-btn" title="Compare chart-deployed signals vs All-Cached headless calculation">Parity</button>
                <button type="button" id="st-close-standalone-btn" class="stb-btn" style="display:none;border-color:rgba(239,68,68,0.4);color:#dc2626;" title="Close standalone backtest">✕</button>
            </div>
            <div class="stb-grp">
                <div id="st-ui-presets" style="display:inline-flex;gap:2px;">
                    ${PRESETS.map((p) => `<button type="button" class="stb-range-btn" data-preset="${p.id}">${p.label}</button>`).join('')}
                </div>
                <span id="st-data-scope-pill" style="padding:2px 6px;border-radius:4px;border:1px solid #e2e8f0;background:#fff;color:#475569;font-size:10px;font-weight:600;white-space:nowrap;">—</span>
                <span id="st-ui-chain-count" style="padding:2px 6px;border-radius:4px;background:rgba(8,153,129,0.1);color:#047857;font-size:10px;font-weight:700;white-space:nowrap;">—</span>
            </div>
        `;
        const customRow = document.createElement('div');
        customRow.id = 'st-custom-range-row';
        customRow.innerHTML = `
            <span>UTC Range:</span>
            <input type="date" id="st-ui-start-date" title="Start date (YYYY-MM-DD)" />
            <span>→</span>
            <input type="date" id="st-ui-end-date" title="End date (YYYY-MM-DD)" />
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="st-ui-live-end" checked />Latest bar</label>
            <button type="button" id="st-ui-apply-range" class="stb-btn active">Apply</button>
        `;
        rangeBar.parentNode.insertBefore(bar, rangeBar);
        rangeBar.parentNode.insertBefore(customRow, rangeBar);

        bar.querySelector('#st-paper-mode-select').onchange = (e) => { e.stopPropagation(); bridge.setAccountMode(bridge.getActiveStrategyName(), e.target.value); };
        bar.querySelector('#st-paper-save-btn').onclick = (e) => { e.stopPropagation(); bridge.saveSandboxAsPaperAccount(bridge.getActiveStrategyName()); };
        bar.querySelector('#st-run-all-btn').onclick = (e) => { e.stopPropagation(); bridge.runAllCachedForStrategy(bridge.getActiveStrategyName(), { force: true }); };
        bar.querySelector('#st-parity-btn').onclick = (e) => { e.stopPropagation(); bridge.openParityAudit?.(); };
        bar.querySelector('#st-paper-open-btn').onclick = (e) => { e.stopPropagation(); bridge.openInPaper?.(bridge.getActiveStrategyName()); };
        bar.querySelector('#st-target-lock-btn').onclick = (e) => { e.stopPropagation(); bridge.toggleTargetLock?.(bridge.getActiveStrategyName()); };
        bar.querySelector('#st-close-standalone-btn').onclick = (e) => { e.stopPropagation(); bridge.closeStrategy?.(bridge.getActiveStrategyName()); };
        const stratSel = document.getElementById('st-strategy-select');
        if (stratSel && !stratSel.getAttribute('data-stb-wired')) {
            stratSel.setAttribute('data-stb-wired', '1');
            stratSel.addEventListener('change', (e) => bridge.switchStrategy?.(e.target.value));
        }
        bar.querySelectorAll('.stb-range-btn').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const preset = btn.getAttribute('data-preset') || 'default';
                const name = bridge.getActiveStrategyName();
                const opts = bridge.getViewOpts(name);
                if (preset === 'custom') { _customOpen = !_customOpen; customRow.classList.toggle('open', _customOpen); return; }
                _customOpen = false;
                customRow.classList.remove('open');
                opts.rangePreset = preset;
                opts.isLiveEnd = true;
                if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
                bridge.recalculate(name);
            };
        });
        customRow.querySelector('#st-ui-live-end').onchange = (e) => { customRow.querySelector('#st-ui-end-date').disabled = e.target.checked; };
        customRow.querySelector('#st-ui-apply-range').onclick = (e) => {
            e.stopPropagation();
            const name = bridge.getActiveStrategyName();
            const opts = bridge.getViewOpts(name);
            opts.rangePreset = 'custom';
            opts.startDate = customRow.querySelector('#st-ui-start-date').value || '';
            opts.endDate = customRow.querySelector('#st-ui-end-date').value || '';
            opts.isLiveEnd = Boolean(customRow.querySelector('#st-ui-live-end').checked);
            if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
            bridge.recalculate(name);
        };
        syncUI(bridge);
        return true;
    }

    function syncUI(bridge, strategyName) {
        if (typeof document === 'undefined') return;
        applyCleanMode();
        const selEl = document.getElementById('st-paper-mode-select');
        if (!selEl) return;
        const name = strategyName || bridge.getActiveStrategyName();
        const curSel = bridge.getSelectedAccountId(name);
        const pt = root.PaperTrading;
        const accounts = ((pt && typeof pt.getAccounts === 'function') ? (pt.getAccounts() || []) : []).filter((a) => a && !a.ephemeral);
        const sig = `${curSel}|${accounts.map((a) => `${a.id}:${a.name}`).join(',')}`;
        if (selEl.getAttribute('data-sig') !== sig) {
            selEl.setAttribute('data-sig', sig);
            selEl.innerHTML = `<option value="__sandbox__" ${curSel === '__sandbox__' ? 'selected' : ''}>Strategy Account (HL + TV)</option>` +
                accounts.map((a) => `<option value="${esc(a.id)}" ${curSel === String(a.id) ? 'selected' : ''}>Paper: ${esc(a.name)}</option>`).join('');
        }
        selEl.value = curSel;
        const isTemp = curSel === '__sandbox__';
        const saveBtn = document.getElementById('st-paper-save-btn');
        const runBtn = document.getElementById('st-run-all-btn');
        if (saveBtn) saveBtn.style.display = isTemp ? 'inline-flex' : 'none';
        if (runBtn) runBtn.style.display = isTemp ? 'inline-flex' : 'none';

        const buf = bridge.getBuffer?.(name);
        const info = buf && buf.cachedInfo;
        const lockBtn = document.getElementById('st-target-lock-btn');
        if (lockBtn) {
            const symShort = String((buf && buf.targetSym) || '').split(':').pop() || '—';
            const resShort = String((buf && buf.targetRes) || '').toUpperCase() || '';
            const locked = Boolean(buf && (buf.locked || buf.standalone));
            lockBtn.textContent = `${locked ? '\u{1F512}' : '\u{21BB}'} ${symShort}${resShort ? `·${resShort}` : ''}`;
            lockBtn.style.borderColor = locked ? 'rgba(37,99,235,0.45)' : '#cbd5e1';
            lockBtn.style.color = locked ? '#1d4ed8' : '#475569';
        }
        const closeBtn = document.getElementById('st-close-standalone-btn');
        if (closeBtn) closeBtn.style.display = (buf && buf.standalone) ? 'inline-flex' : 'none';

        const opts = bridge.getViewOpts?.(name) || { rangePreset: 'default' };
        document.querySelectorAll('#st-ui-presets .stb-range-btn').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-preset') === (opts.rangePreset || 'default'));
        });

        const parityBtn = document.getElementById('st-parity-btn');
        if (parityBtn) {
            const p = buf && buf.lastParity;
            if (!isTemp || !p || p.status === 'pending') {
                parityBtn.textContent = 'Parity: —';
                parityBtn.style.borderColor = '#cbd5e1'; parityBtn.style.background = '#fff'; parityBtn.style.color = '#64748b';
            } else if (p.status === 'match') {
                parityBtn.textContent = `✓ ${p.matched}/${p.overlapChart}`;
                parityBtn.style.borderColor = 'rgba(5,150,105,0.45)'; parityBtn.style.background = 'rgba(5,150,105,0.09)'; parityBtn.style.color = '#047857';
            } else {
                parityBtn.textContent = `⚠ Drift ${p.matchPct}%`;
                parityBtn.style.borderColor = 'rgba(217,119,6,0.5)'; parityBtn.style.background = 'rgba(217,119,6,0.1)'; parityBtn.style.color = '#b45309';
            }
        }

        const cd = root.StrategyTesterUI?.currentData;
        const dr = cd && cd.dateRange;
        const scopeEl = document.getElementById('st-data-scope-pill');
        if (scopeEl && !(info && info.busy)) {
            if (!isTemp) scopeEl.textContent = 'Live Paper';
            else if (dr && dr.firstBarDateStr) {
                const nBars = Number((info && info.barsCount) || 0);
                scopeEl.textContent = `${dr.startDateStr}→${dr.endDateStr} · ${nBars.toLocaleString()}b`;
                scopeEl.title = `Bars: ${dr.firstBarDateStr} → ${dr.lastBarDateStr} (${nBars.toLocaleString()} bars, ${info?.sourceNote || ''}) · Trades: ${dr.firstTradeDateStr || '—'} → ${dr.lastTradeDateStr || '—'}`;
            } else if (info && info.deferred) { scopeEl.textContent = 'Run All'; scopeEl.title = info.label || 'Large cache — click Run All to evaluate'; }
            else if (info && info.error) { scopeEl.textContent = 'No cache'; scopeEl.title = info.error; }
            else scopeEl.textContent = 'Waiting…';
        }
        const countEl = document.getElementById('st-ui-chain-count');
        if (countEl && cd && cd.summary) {
            const cl = Number(cd.summary.totalChains || 0), op = Number(cd.summary.totalOpenChains || 0);
            countEl.textContent = op > 0 ? `${cl}+${op}` : `${cl}`;
            countEl.title = `${cl} closed chain(s)${op ? `, ${op} open` : ''}`;
        }
        const sIn = document.getElementById('st-ui-start-date'), eIn = document.getElementById('st-ui-end-date'), lc = document.getElementById('st-ui-live-end');
        if (dr && sIn && document.activeElement !== sIn && dr.startDateStr) sIn.value = dr.startDateStr;
        if (dr && eIn && document.activeElement !== eIn && dr.endDateStr) eIn.value = dr.endDateStr;
        if (lc && eIn) eIn.disabled = lc.checked;
    }

    const api = { injectStyles, applyCleanMode, patchStrategyTabs, injectControls, syncUI, fmtTableDate };
    if (root) root.TVStrategyBridgeUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
