/**
 * Clean Strategy Tester UI Overlay (Zero `<head>` Bytes)
 * -----------------------------------------------------
 * Removes duplication with the Paper Trading tab so each tab has one job:
 *   - Paper tab (Temp or Saved): Positions, Orders, Balance/Equity, P&L, History, Ledger, Activity.
 *   - Strategy tab (Strategy-only): Analytics (Equity/DD/Hold/L-S WR/Expectancy),
 *     Trade Chains (grouped multi-leg lineage), Settings, Parity Audit, and compact Date Range.
 *
 * Collapses the legacy 4-row header (~132px) into 2 compact rows (~58px):
 *   Row 1: Title · Analytics | Trade Chains | Settings · Seq | Over
 *   Row 2: Account | Paper ↗ | + Save | ⟳ Run All | Parity  ||  All|1Y|6M|3M|1M|Custom | Span | Count
 */
(function (root) {
    'use strict';

    const PRESETS = [
        { id: 'default', label: 'All' },
        { id: '1Y', label: '1Y' },
        { id: '6M', label: '6M' },
        { id: '3M', label: '3M' },
        { id: '1M', label: '1M' },
        { id: 'custom', label: 'Custom' },
    ];
    let _stylesInjected = false;
    let _tabsPatched = false;
    let _customOpen = false;

    function fmtIso(ms) {
        if (!(Number(ms) > 0)) return '—';
        try { return new Date(Number(ms)).toISOString().slice(0, 10); } catch (_) { return '—'; }
    }

    function esc(v) {
        return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    }

    function injectStyles() {
        if (_stylesInjected || typeof document === 'undefined') return;
        _stylesInjected = true;
        const st = document.createElement('style');
        st.id = 'tv-strat-clean-css';
        st.textContent = `
            /* Hide Strategy tabs duplicated by Paper tab (Positions/P&L/History/Ledger) */
            #strategy-tester-panel.tv-st-clean .st-tab[data-tab="overview"],
            #strategy-tester-panel.tv-st-clean .st-tab[data-tab="trades"],
            #strategy-tester-panel.tv-st-clean #st-range-bar,
            #strategy-tester-panel.tv-st-clean #st-insights-strip { display: none !important; }
            #strategy-tester-panel.tv-st-clean .st-header { padding: 4px 12px 3px !important; }
            #strategy-tester-panel.tv-st-clean .st-header-top { min-height: 22px !important; }
            #strategy-tester-panel.tv-st-clean .st-header-bottom { margin-top: 2px !important; }
            #st-paper-bridge-bar {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap;
                gap:6px; padding:4px 12px; border-bottom:1px solid #e2e8f0; background:#f8fafc;
                font-size:10.5px; color:#334155; font-variant-numeric:tabular-nums;
            }
            #st-paper-bridge-bar .stb-grp { display:inline-flex; align-items:center; flex-wrap:wrap; gap:5px; }
            #st-paper-bridge-bar .stb-btn {
                height:22px; padding:0 7px; border-radius:5px; border:1px solid #cbd5e1;
                background:#fff; color:#0f172a; font-size:10.5px; font-weight:600;
                cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:3px;
            }
            #st-paper-bridge-bar .stb-btn:hover { background:#f1f5f9; }
            #st-paper-bridge-bar .stb-btn.active {
                background:#2563eb; border-color:#2563eb; color:#fff;
            }
            #st-paper-bridge-bar .stb-range-btn {
                height:20px; padding:0 6px; border-radius:4px; border:1px solid #cbd5e1;
                background:#fff; color:#475569; font-size:10px; font-weight:600; cursor:pointer;
            }
            #st-paper-bridge-bar .stb-range-btn.active {
                background:#0f172a; border-color:#0f172a; color:#fff;
            }
            #st-custom-range-row {
                display:none; align-items:center; flex-wrap:wrap; gap:6px;
                padding:4px 12px; border-bottom:1px solid #e2e8f0; background:#fff; font-size:10.5px; color:#475569;
            }
            #st-custom-range-row.open { display:flex; }
            #st-custom-range-row input[type="date"] {
                height:22px; padding:0 6px; border:1px solid #cbd5e1; border-radius:4px; font-size:10.5px; color:#0f172a;
            }
            .tv-st-analytics-cards {
                display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:7px; margin-bottom:10px;
            }
            .tv-st-acard {
                padding:7px 9px; border:1px solid #e2e8f0; border-radius:7px; background:#f8fafc;
            }
            .tv-st-acard .lbl { font-size:10px; color:#64748b; font-weight:600; }
            .tv-st-acard .val { font-size:13px; color:#0f172a; font-weight:700; margin-top:2px; font-variant-numeric:tabular-nums; }
            .tv-st-acard .sub { font-size:10px; color:#64748b; margin-top:1px; }
            .tv-st-paper-callout {
                display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;
                padding:6px 10px; margin-bottom:8px; border-radius:6px;
                border:1px solid rgba(37,99,235,0.22); background:rgba(37,99,235,0.05); font-size:11px; color:#1e3a8a;
            }
        `;
        document.head.appendChild(st);
    }

    function applyCleanMode() {
        if (typeof document === 'undefined') return;
        injectStyles();
        const panel = document.getElementById('strategy-tester-panel');
        if (!panel) return;
        panel.classList.add('tv-st-clean');
        const perfTab = panel.querySelector('.st-tab[data-tab="performance"]');
        if (perfTab && perfTab.textContent.trim() !== 'Analytics') perfTab.textContent = 'Analytics';

        const ui = root.StrategyTesterUI;
        if (ui && (ui.activeTab === 'overview' || ui.activeTab === 'trades')) {
            ui.activeTab = 'chains';
            panel.querySelectorAll('.st-tab').forEach((t) => {
                t.classList.toggle('active', t.getAttribute('data-tab') === 'chains');
            });
            try { ui.saveState?.(); } catch (_) {}
        }
    }

    function buildPaperCallout(onOpenPaper, text) {
        const div = document.createElement('div');
        div.className = 'tv-st-paper-callout';
        div.innerHTML = `<span>${esc(text)}</span><button type="button" style="height:22px;padding:0 9px;border-radius:5px;border:1px solid rgba(37,99,235,0.45);background:#fff;color:#1d4ed8;font-size:10.5px;font-weight:700;cursor:pointer;">Open in Paper ↗</button>`;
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
                if (this.activeTab === 'overview' || this.activeTab === 'trades') {
                    this.activeTab = 'chains';
                }
                const out = origRender();
                // Prepend Strategy-only insight cards on Analytics tab
                if (this.activeTab === 'performance') {
                    const body = document.getElementById('st-body');
                    const name = bridge.getActiveStrategyName?.() || '';
                    const buf = bridge.getBuffer?.(name);
                    const pa = root.TVParityAudit;
                    if (body && pa && buf && buf.lastInsights && buf.lastInsights.totalChains > 0 && !body.querySelector('.tv-st-analytics-cards')) {
                        const ins = buf.lastInsights;
                        const grid = document.createElement('div');
                        grid.className = 'tv-st-analytics-cards';
                        grid.innerHTML = `
                            <div class="tv-st-acard"><div class="lbl">Avg Hold (Min–Max)</div><div class="val">${pa.fmtDuration(ins.avgHoldMs)}</div><div class="sub">${pa.fmtDuration(ins.minHoldMs)} – ${pa.fmtDuration(ins.maxHoldMs)}</div></div>
                            <div class="tv-st-acard"><div class="lbl">Long vs Short WR</div><div class="val">${ins.longWinRate}% / ${ins.shortWinRate}%</div><div class="sub">${ins.longCount}L / ${ins.shortCount}S chains</div></div>
                            <div class="tv-st-acard"><div class="lbl">Max DD Duration</div><div class="val">${pa.fmtDuration(ins.maxDdDurationMs)}</div><div class="sub">Peak → recovery</div></div>
                            <div class="tv-st-acard"><div class="lbl">Frequency &amp; Exp</div><div class="val">${ins.signalsPerDay} sig/d</div><div class="sub">Expectancy: ${ins.expectancy}</div></div>
                            <div class="tv-st-acard"><div class="lbl">Data Span</div><div class="val">${ins.barsEvaluated.toLocaleString()} bars</div><div class="sub">${fmtIso(ins.firstBarMs)} → ${fmtIso(ins.lastBarMs)}</div></div>
                            <div class="tv-st-acard"><div class="lbl">Trade Span</div><div class="val">${ins.totalChains} closed</div><div class="sub">${fmtIso(ins.firstSignalMs)} → ${fmtIso(ins.lastSignalMs)}</div></div>
                        `;
                        body.insertBefore(buildPaperCallout(() => bridge.openInPaper?.(name), 'Positions, Balance, Equity, P&L, History & Ledger live in the Paper tab.'), body.firstChild);
                        body.insertBefore(grid, body.firstChild);
                    }
                }
                // Replace bulky duplicate Open Position banner in Trade Chains with compact Paper link
                if (this.activeTab === 'chains') {
                    const body = document.getElementById('st-body');
                    const name = bridge.getActiveStrategyName?.() || '';
                    if (body) {
                        Array.from(body.children).forEach((el) => {
                            if (el.tagName === 'DIV' && /Active Open Position:/i.test(el.textContent || '')) {
                                el.style.display = 'none';
                            }
                        });
                        const cd = this.currentData;
                        if (cd && Array.isArray(cd.openChains) && cd.openChains.length > 0 && !body.querySelector('.tv-st-paper-callout')) {
                            body.insertBefore(buildPaperCallout(() => bridge.openInPaper?.(name), `${cd.openChains.length} open chain${cd.openChains.length > 1 ? 's' : ''} active — live P&L & Close live in Paper tab.`), body.firstChild);
                        }
                    }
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
                <select id="st-paper-mode-select" title="Ephemeral Temp Paper (auto-deletes on removal) or saved Paper Account"
                    style="height:22px;padding:0 6px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-size:10.5px;font-weight:600;cursor:pointer;">
                    <option value="__sandbox__">\u{1F9EA} Temp Paper</option>
                </select>
                <button type="button" id="st-target-lock-btn" class="stb-btn" title="Click to toggle target lock (pinned to symbol/TF vs follow active chart)">\u{1F4CC} —</button>
                <button type="button" id="st-paper-open-btn" class="stb-btn" title="Open in Paper tab for Positions, History, P&amp;L &amp; Ledger">Paper ↗</button>
                <button type="button" id="st-paper-save-btn" class="stb-btn" style="border-color:rgba(37,99,235,0.45);background:rgba(37,99,235,0.08);color:#2563eb;" title="Save into a permanent Paper Account">+ Save</button>
                <button type="button" id="st-run-all-btn" class="stb-btn" style="border-color:rgba(8,153,129,0.45);background:rgba(8,153,129,0.08);color:#0f766e;" title="Re-run local script over ALL cached bars">⟳ Run All</button>
                <span id="st-prog-wrap" style="display:none;align-items:center;width:72px;height:5px;border-radius:999px;background:#e2e8f0;overflow:hidden;"><span id="st-prog-fill" style="display:block;height:100%;width:0%;background:#059669;transition:width .12s linear;"></span></span>
                <button type="button" id="st-parity-btn" class="stb-btn" title="Compare chart-deployed signals vs All-Cached headless calculation">Parity</button>
                <button type="button" id="st-close-standalone-btn" class="stb-btn" style="display:none;border-color:rgba(239,68,68,0.4);color:#dc2626;" title="Close this standalone backtest and delete its Temp Paper account">✕ Close</button>
            </div>
            <div class="stb-grp">
                <div id="st-ui-presets" style="display:inline-flex;gap:2px;">
                    ${PRESETS.map((p) => `<button type="button" class="stb-range-btn" data-preset="${p.id}">${p.label}</button>`).join('')}
                </div>
                <span id="st-data-scope-pill" style="padding:1px 6px;border-radius:4px;border:1px solid #e2e8f0;background:#fff;color:#475569;font-size:10px;font-weight:600;white-space:nowrap;" title="Exact bar window &amp; trade span">—</span>
                <span id="st-ui-chain-count" style="padding:1px 6px;border-radius:4px;background:rgba(8,153,129,0.1);color:#047857;font-size:10px;font-weight:700;white-space:nowrap;">—</span>
            </div>
        `;

        const customRow = document.createElement('div');
        customRow.id = 'st-custom-range-row';
        customRow.innerHTML = `
            <span>Custom UTC Range:</span>
            <input type="date" id="st-ui-start-date" title="Start date (YYYY-MM-DD)" />
            <span>→</span>
            <input type="date" id="st-ui-end-date" title="End date (YYYY-MM-DD)" />
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="st-ui-live-end" checked />Latest bar</label>
            <button type="button" id="st-ui-apply-range" class="stb-btn active" style="height:22px;padding:0 10px;">Apply</button>
        `;

        rangeBar.parentNode.insertBefore(bar, rangeBar);
        rangeBar.parentNode.insertBefore(customRow, rangeBar);

        bar.querySelector('#st-paper-mode-select').addEventListener('change', (e) => {
            e.stopPropagation();
            bridge.setAccountMode(bridge.getActiveStrategyName(), e.target.value);
        });
        bar.querySelector('#st-paper-save-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.saveSandboxAsPaperAccount(bridge.getActiveStrategyName());
        });
        bar.querySelector('#st-run-all-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.runAllCachedForStrategy(bridge.getActiveStrategyName(), { force: true });
        });
        bar.querySelector('#st-parity-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.openParityAudit?.();
        });
        bar.querySelector('#st-paper-open-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.openInPaper?.(bridge.getActiveStrategyName());
        });
        bar.querySelector('#st-target-lock-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.toggleTargetLock?.(bridge.getActiveStrategyName());
        });
        bar.querySelector('#st-close-standalone-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.closeStrategy?.(bridge.getActiveStrategyName());
        });
        const stratSel = document.getElementById('st-strategy-select');
        if (stratSel && !stratSel.getAttribute('data-stb-wired')) {
            stratSel.setAttribute('data-stb-wired', '1');
            stratSel.addEventListener('change', (e) => {
                bridge.switchStrategy?.(e.target.value);
            });
        }
        bar.querySelectorAll('.stb-range-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const preset = btn.getAttribute('data-preset') || 'default';
                const name = bridge.getActiveStrategyName();
                const opts = bridge.getViewOpts(name);
                if (preset === 'custom') {
                    _customOpen = !_customOpen;
                    customRow.classList.toggle('open', _customOpen);
                    return;
                }
                _customOpen = false;
                customRow.classList.remove('open');
                opts.rangePreset = preset;
                opts.isLiveEnd = true;
                if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
                bridge.recalculate(name);
            });
        });
        customRow.querySelector('#st-ui-live-end').addEventListener('change', (e) => {
            customRow.querySelector('#st-ui-end-date').disabled = e.target.checked;
        });
        customRow.querySelector('#st-ui-apply-range').addEventListener('click', (e) => {
            e.stopPropagation();
            const name = bridge.getActiveStrategyName();
            const opts = bridge.getViewOpts(name);
            opts.rangePreset = 'custom';
            opts.startDate = customRow.querySelector('#st-ui-start-date').value || '';
            opts.endDate = customRow.querySelector('#st-ui-end-date').value || '';
            opts.isLiveEnd = Boolean(customRow.querySelector('#st-ui-live-end').checked);
            if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
            bridge.recalculate(name);
        });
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
            selEl.innerHTML = `<option value="__sandbox__" ${curSel === '__sandbox__' ? 'selected' : ''}>\u{1F9EA} Temp Paper</option>` +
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
            lockBtn.textContent = `${locked ? '\u{1F512}' : '\u{21BB}'} ${symShort}${resShort ? ` · ${resShort}` : ''}`;
            lockBtn.style.borderColor = locked ? 'rgba(37,99,235,0.45)' : '#cbd5e1';
            lockBtn.style.color = locked ? '#1d4ed8' : '#475569';
            lockBtn.title = locked
                ? 'Locked to this symbol/TF (click to follow active chart)'
                : 'Following active chart symbol/TF (click to lock)';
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
                parityBtn.style.cssText = 'height:22px;padding:0 7px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#64748b;font-size:10px;font-weight:600;cursor:pointer;white-space:nowrap;';
            } else if (p.status === 'match') {
                parityBtn.textContent = `✓ ${p.matched}/${p.overlapChart}`;
                parityBtn.style.cssText = 'height:22px;padding:0 7px;border-radius:5px;border:1px solid rgba(5,150,105,0.45);background:rgba(5,150,105,0.09);color:#047857;font-size:10px;font-weight:700;cursor:pointer;white-space:nowrap;';
            } else {
                parityBtn.textContent = `⚠ Drift ${p.matchPct}%`;
                parityBtn.style.cssText = 'height:22px;padding:0 7px;border-radius:5px;border:1px solid rgba(217,119,6,0.5);background:rgba(217,119,6,0.1);color:#b45309;font-size:10px;font-weight:700;cursor:pointer;white-space:nowrap;';
            }
        }

        const cd = root.StrategyTesterUI?.currentData;
        const dr = cd && cd.dateRange;
        const scopeEl = document.getElementById('st-data-scope-pill');
        if (scopeEl && !(info && info.busy)) {
            if (!isTemp) {
                scopeEl.textContent = 'Live Paper';
            } else if (dr && dr.firstBarDateStr) {
                const tr = dr.lastTradeDateStr ? ` · Trades ${dr.firstTradeDateStr}→${dr.lastTradeDateStr}` : '';
                const src = info && info.sourceNote ? ` (${info.sourceNote})` : '';
                scopeEl.textContent = `${dr.startDateStr} → ${dr.endDateStr}${src}`;
                scopeEl.title = `Bars: ${dr.firstBarDateStr} → ${dr.lastBarDateStr} (${Number((info && info.barsCount) || 0).toLocaleString()} bars)${tr}`;
            } else if (info && info.barsCount > 0) {
                scopeEl.textContent = `${fmtIso(info.startMs)} → ${fmtIso(info.endMs)} (${info.sourceNote || ''})`;
            } else if (info && info.error) {
                scopeEl.textContent = 'No cache';
                scopeEl.title = info.error;
            } else {
                scopeEl.textContent = 'Waiting…';
            }
        }
        const countEl = document.getElementById('st-ui-chain-count');
        if (countEl && cd && cd.summary) {
            const cl = Number(cd.summary.totalChains || 0);
            const op = Number(cd.summary.totalOpenChains || 0);
            countEl.textContent = op > 0 ? `${cl} + ${op} open` : `${cl} chains`;
        }
        const startIn = document.getElementById('st-ui-start-date');
        const endIn = document.getElementById('st-ui-end-date');
        const liveChk = document.getElementById('st-ui-live-end');
        if (dr && startIn && document.activeElement !== startIn && dr.startDateStr) startIn.value = dr.startDateStr;
        if (dr && endIn && document.activeElement !== endIn && dr.endDateStr) endIn.value = dr.endDateStr;
        if (liveChk && endIn) endIn.disabled = liveChk.checked;
    }

    const api = { injectStyles, applyCleanMode, patchStrategyTabs, injectControls, syncUI };
    if (root) root.TVStrategyBridgeUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
