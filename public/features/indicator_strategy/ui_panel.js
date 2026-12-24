/**
 * Minimal Modal UI for Paper Account Indicator Strategy Adapter
 * -------------------------------------------------------------
 * Allows picking any indicator (local/remote/default/built-in), configuring
 * rule mode (signals(ctx) hook vs no-code plot rule), trade-chain mode,
 * sizing, SL/TP, running an instant backtest on cached bars, and inspecting
 * trade chains recorded on the Paper account.
 */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-ind-strat-modal';

    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function isDark() {
        try {
            if (root.TradeUIInstance && typeof root.TradeUIInstance.getTheme === 'function') {
                return Boolean(root.TradeUIInstance.getTheme().isDark);
            }
            return String(root.tvWidget?.getTheme?.() || '').toLowerCase() === 'dark';
        } catch (_) { return false; }
    }

    function fmtMoney(v) {
        const n = Number(v || 0);
        return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
    }

    async function openModal(accountId, opts) {
        if (typeof document === 'undefined' || !document.body) return;
        const old = document.getElementById(MODAL_ID);
        if (old) old.remove();
        const options = opts && typeof opts === 'object' ? opts : {};
        const hasBack = typeof options.onClose === 'function';
        const store = root.TVIndicatorStrategyStore;
        const M = root.TVIndicatorStrategyMath;
        const runner = root.TVIndicatorStrategyRunner;
        const pt = root.PaperTrading;
        if (!store || !M || !runner) return;

        const targetId = String(accountId || (pt && typeof pt.getActiveAccountId === 'function' ? pt.getActiveAccountId() : 'paper_default'));
        const acc = pt && typeof pt.getAccountById === 'function' ? pt.getAccountById(targetId) : null;
        const existing = await store.getConfig(targetId);
        const cfg = M.normalizeConfig(existing || M.DEFAULT_RULE_CONFIG);
        const indicators = store.listAvailableIndicators();
        const rt = runner.getRuntime(targetId);
        const dark = isDark();

        const bg = dark ? '#181b22' : '#ffffff';
        const sub = dark ? '#1f242e' : '#f8fafc';
        const bd = dark ? 'rgba(255,255,255,0.12)' : '#e2e8f0';
        const fg = dark ? '#e5e7eb' : '#0f172a';
        const mut = dark ? '#94a3b8' : '#64748b';
        const pri = '#2962ff';

        const indOpts = ['<option value="">— Select indicator —</option>'];
        for (const ind of indicators) {
            const val = `${ind.source}::${ind.name}`;
            const sel = cfg.indicatorName && cfg.indicatorName.toLowerCase() === ind.name.toLowerCase() ? 'selected' : '';
            const badge = ind.hasHook ? ' [hook]' : '';
            indOpts.push(`<option value="${esc(val)}" data-id="${esc(ind.id || '')}" ${sel}>${esc(ind.name)} (${esc(ind.source)})${badge}</option>`);
        }

        const ruleOpOpts = (cur) => [
            ['cross_over', 'Crosses Over'],
            ['cross_under', 'Crosses Under'],
            ['above', 'Is Above'],
            ['below', 'Is Below'],
            ['state_flip_up', 'Flips Up (>0)'],
            ['state_flip_down', 'Flips Down (<0)'],
        ].map(([v, lbl]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${lbl}</option>`).join('');

        const operandOpts = (cur) => [
            ['close', 'Close'], ['open', 'Open'], ['high', 'High'], ['low', 'Low'],
            ['plot_0', 'Plot 0'], ['plot_1', 'Plot 1'],
            ['ema_fast', 'EMA Fast'], ['ema_slow', 'EMA Slow'], ['value', 'Value'],
        ].map(([v, lbl]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${lbl}</option>`).join('');

        const historyRows = pt && typeof pt.getHistory === 'function' ? (pt.getHistory(targetId) || []) : [];
        const openPos = pt && typeof pt.getPositions === 'function' ? (pt.getPositions(targetId) || []) : [];
        const chains = M.groupHistoryByChain(historyRows, openPos);

        const overlay = document.createElement('div');
        overlay.id = MODAL_ID;
        overlay.style.cssText = 'position:fixed;inset:0;z-index:100105;background:rgba(15,23,42,0.52);display:flex;align-items:center;justify-content:center;padding:12px;';
        overlay.innerHTML = `
            <div style="width:min(680px,96vw);max-height:88vh;display:flex;flex-direction:column;background:${bg};color:${fg};border:1px solid ${bd};border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,0.35);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;overflow:hidden;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid ${bd};">
                    <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                        ${hasBack ? `<button id="tvis-back" type="button" style="height:28px;padding:0 10px;border-radius:6px;border:1px solid ${bd};background:${sub};color:${fg};font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;">← Back</button>` : ''}
                        <div style="min-width:0;">
                            <div style="font-size:14px;font-weight:700;">Indicator Strategy · ${esc(acc ? acc.name : targetId)}</div>
                            <div style="font-size:11px;color:${mut};">Attach any indicator as core logic — rules &amp; trade chains live in IndexedDB (zero script mutation).</div>
                        </div>
                    </div>
                    <button id="tvis-close" type="button" style="border:none;background:transparent;color:${mut};font-size:18px;cursor:pointer;padding:2px 6px;" title="${hasBack ? 'Back to Manage Paper Account' : 'Close'}">✕</button>
                </div>
                <div style="overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;background:${sub};border:1px solid ${bd};border-radius:8px;">
                        <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;cursor:pointer;">
                            <input id="tvis-enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''}> Enable Indicator Strategy on this Paper Account
                        </label>
                        ${rt.repaint.repaintCount > 0 ? `<span style="font-size:10px;font-weight:700;padding:2px 6px;border-radius:999px;background:rgba(245,158,11,0.18);color:#d97706;">Repainting (${rt.repaint.repaintCount})</span>` : `<span style="font-size:10px;color:${mut};">Hash: ${esc(M.computeRuleHash(cfg))}</span>`}
                    </div>

                    <div style="display:grid;grid-template-columns:1.5fr 1fr;gap:10px;">
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Indicator Core
                            <select id="tvis-ind" style="height:32px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 8px;font-size:12px;">${indOpts.join('')}</select>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Signal Adapter
                            <select id="tvis-mode" style="height:32px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 8px;font-size:12px;">
                                <option value="hook" ${cfg.ruleMode === 'hook' ? 'selected' : ''}>Indicator signals(ctx) hook</option>
                                <option value="plot_rule" ${cfg.ruleMode === 'plot_rule' ? 'selected' : ''}>No-Code Plot Rule</option>
                            </select>
                        </label>
                    </div>

                    <div id="tvis-rules-box" style="display:${cfg.ruleMode === 'plot_rule' ? 'flex' : 'none'};flex-direction:column;gap:6px;padding:10px;border:1px solid ${bd};border-radius:8px;background:${sub};">
                        <div style="font-size:11px;font-weight:700;color:${fg};">Declarative Entry Rules (Plot / Price)</div>
                        <div style="display:grid;grid-template-columns:56px 1fr 1fr 1fr 70px;gap:6px;align-items:center;font-size:11px;">
                            <span style="color:#089981;font-weight:700;">BUY</span>
                            <select id="tvis-bl" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};">${operandOpts(cfg.buyRule.left)}</select>
                            <select id="tvis-bop" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};">${ruleOpOpts(cfg.buyRule.op)}</select>
                            <select id="tvis-br" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};">${operandOpts(cfg.buyRule.right)}</select>
                            <input id="tvis-bv" type="number" step="any" value="${esc(cfg.buyRule.value)}" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};padding:0 6px;">
                        </div>
                        <div style="display:grid;grid-template-columns:56px 1fr 1fr 1fr 70px;gap:6px;align-items:center;font-size:11px;">
                            <span style="color:#f23645;font-weight:700;">SELL</span>
                            <select id="tvis-sl" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};">${operandOpts(cfg.sellRule.left)}</select>
                            <select id="tvis-sop" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};">${ruleOpOpts(cfg.sellRule.op)}</select>
                            <select id="tvis-sr" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};">${operandOpts(cfg.sellRule.right)}</select>
                            <input id="tvis-sv" type="number" step="any" value="${esc(cfg.sellRule.value)}" style="height:28px;border:1px solid ${bd};border-radius:5px;background:${bg};color:${fg};padding:0 6px;">
                        </div>
                    </div>

                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Chain Mode
                            <select id="tvis-chain" style="height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 6px;">
                                <option value="sequential" ${cfg.chainMode === 'sequential' ? 'selected' : ''}>Sequential (1 chain)</option>
                                <option value="pyramid" ${cfg.chainMode === 'pyramid' ? 'selected' : ''}>Pyramid (max N legs)</option>
                                <option value="concurrent" ${cfg.chainMode === 'concurrent' ? 'selected' : ''}>Concurrent</option>
                            </select>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Execution Timing
                            <select id="tvis-timing" style="height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 6px;">
                                <option value="bar_close" ${cfg.execTiming === 'bar_close' ? 'selected' : ''}>Bar Close (default)</option>
                                <option value="intrabar" ${cfg.execTiming === 'intrabar' ? 'selected' : ''}>Intrabar</option>
                            </select>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Max Legs / Warmup
                            <div style="display:flex;gap:4px;">
                                <input id="tvis-legs" type="number" min="1" max="50" value="${esc(cfg.maxLegs)}" title="Max pyramid legs" style="width:50%;height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 6px;">
                                <input id="tvis-warm" type="number" min="0" max="5000" value="${esc(cfg.warmupBars)}" title="Warm-up bars to skip" style="width:50%;height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 6px;">
                            </div>
                        </label>
                    </div>

                    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Sizing
                            <select id="tvis-szmode" style="height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 6px;">
                                <option value="fixed_lots" ${cfg.sizingMode === 'fixed_lots' ? 'selected' : ''}>Fixed Lots</option>
                                <option value="equity_pct" ${cfg.sizingMode === 'equity_pct' ? 'selected' : ''}>% Equity</option>
                                <option value="risk_pct" ${cfg.sizingMode === 'risk_pct' ? 'selected' : ''}>% Risk (SL)</option>
                            </select>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">Size Value
                            <input id="tvis-szval" type="number" step="any" value="${esc(cfg.sizingMode === 'equity_pct' ? cfg.equityPct : (cfg.sizingMode === 'risk_pct' ? cfg.riskPct : cfg.fixedLots))}" style="height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 6px;">
                        </label>
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">SL (mode / val)
                            <div style="display:flex;gap:4px;">
                                <select id="tvis-slm" style="width:52%;height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};font-size:11px;"><option value="none" ${cfg.slMode === 'none' ? 'selected' : ''}>Off</option><option value="points" ${cfg.slMode === 'points' ? 'selected' : ''}>Pts</option><option value="pct" ${cfg.slMode === 'pct' ? 'selected' : ''}>%</option></select>
                                <input id="tvis-slv" type="number" step="any" value="${esc(cfg.slValue)}" style="width:48%;height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 4px;">
                            </div>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:${mut};">TP (mode / val)
                            <div style="display:flex;gap:4px;">
                                <select id="tvis-tpm" style="width:52%;height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};font-size:11px;"><option value="none" ${cfg.tpMode === 'none' ? 'selected' : ''}>Off</option><option value="points" ${cfg.tpMode === 'points' ? 'selected' : ''}>Pts</option><option value="pct" ${cfg.tpMode === 'pct' ? 'selected' : ''}>%</option></select>
                                <input id="tvis-tpv" type="number" step="any" value="${esc(cfg.tpValue)}" style="width:48%;height:30px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 4px;">
                            </div>
                        </label>
                    </div>

                    <div style="display:flex;gap:14px;font-size:11.5px;">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input id="tvis-rev" type="checkbox" ${cfg.reverseOnOpposite ? 'checked' : ''}> Reverse on opposite signal</label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input id="tvis-plot" type="checkbox" ${cfg.autoPlot ? 'checked' : ''}> Auto-plot indicator on chart</label>
                    </div>

                    <div style="display:grid;grid-template-columns:1.2fr 0.7fr 0.7fr;gap:8px;align-items:end;padding:8px 10px;border-radius:8px;border:1px solid ${bd};background:${sub};">
                        <label style="display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:${mut};">Backtest Symbol
                            <input id="tvis-bt-sym" type="text" value="${esc((() => { try { return String(root.tvWidget?.activeChart?.()?.symbol?.() || root.TradeUIInstance?.currentSymbol || ''); } catch (_) { return String(root.TradeUIInstance?.currentSymbol || ''); } })())}" placeholder="e.g. BTCUSD" style="height:28px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 7px;font-size:11.5px;">
                        </label>
                        <label style="display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:${mut};">Timeframe
                            <select id="tvis-bt-res" style="height:28px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 5px;font-size:11.5px;">
                                ${['1', '5', '15', '60', '240', '1D'].map((r) => `<option value="${r}" ${r === (() => { try { return String(root.tvWidget?.activeChart?.()?.resolution?.() || '5'); } catch (_) { return '5'; } })() ? 'selected' : ''}>${r === '1D' ? '1D' : (Number(r) >= 60 ? `${Number(r) / 60}h` : `${r}m`)}</option>`).join('')}
                            </select>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:${mut};">Depth
                            <select id="tvis-bt-days" style="height:28px;border:1px solid ${bd};border-radius:6px;background:${bg};color:${fg};padding:0 5px;font-size:11.5px;">
                                <option value="all" selected>All Cached</option>
                                <option value="30">30D</option>
                                <option value="90">90D</option>
                                <option value="180">180D</option>
                                <option value="365">1Y</option>
                                <option value="1825">5Y</option>
                            </select>
                        </label>
                    </div>

                    <div id="tvis-bt-out" style="padding:10px;border-radius:8px;border:1px solid ${bd};background:${sub};font-size:11.5px;color:${mut};">
                        Click <b>Run Instant Backtest</b> to evaluate cached bars in memory (no chart paging).
                    </div>

                    ${chains.length ? `
                        <div style="padding:10px;border-radius:8px;border:1px solid ${bd};background:${sub};">
                            <div style="font-size:11px;font-weight:700;margin-bottom:6px;">Account Trade Chains (${chains.length})</div>
                            <div style="max-height:140px;overflow-y:auto;">
                                <table style="width:100%;border-collapse:collapse;font-size:11px;">
                                    <thead><tr style="color:${mut};text-align:left;"><th style="padding:3px 4px;">Chain</th><th>Side</th><th>Legs</th><th>Lots</th><th style="text-align:right;">Net P&amp;L</th></tr></thead>
                                    <tbody>${chains.slice(0, 30).map((c) => `<tr><td style="padding:3px 4px;font-weight:700;">${esc(c.chainId)}</td><td>${esc(c.side)}</td><td>${c.legs}${c.openLegs ? ` (${c.openLegs} open)` : ''}</td><td>${c.totalLots}</td><td style="text-align:right;color:${c.netPnL >= 0 ? '#089981' : '#f23645'};font-weight:700;">${fmtMoney(c.netPnL)}</td></tr>`).join('')}</tbody>
                                </table>
                            </div>
                        </div>
                    ` : ''}
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px;border-top:1px solid ${bd};">
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button id="tvis-bt" type="button" style="height:32px;padding:0 12px;border-radius:7px;border:1px solid ${bd};background:${sub};color:${fg};font-size:12px;font-weight:700;cursor:pointer;">▶ Run Instant Backtest</button>
                        ${cfg.indicatorName ? `<button id="tvis-open-tab" type="button" style="height:32px;padding:0 10px;border-radius:7px;border:1px solid rgba(37,99,235,0.4);background:rgba(37,99,235,0.08);color:#2563eb;font-size:11.5px;font-weight:700;cursor:pointer;">Open Tab</button><button id="tvis-detach" type="button" style="height:32px;padding:0 10px;border-radius:7px;border:1px solid rgba(220,38,38,0.4);background:rgba(220,38,38,0.08);color:#dc2626;font-size:11.5px;font-weight:700;cursor:pointer;">Detach</button>` : ''}
                    </div>
                    <div style="display:flex;gap:8px;">
                        <button id="tvis-cancel" type="button" style="height:32px;padding:0 12px;border-radius:7px;border:1px solid ${bd};background:transparent;color:${fg};font-size:12px;cursor:pointer;">${hasBack ? '← Back' : 'Close'}</button>
                        <button id="tvis-save" type="button" style="height:32px;padding:0 14px;border-radius:7px;border:none;background:${pri};color:#fff;font-size:12px;font-weight:700;cursor:pointer;">Save &amp; Apply</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const modeSel = overlay.querySelector('#tvis-mode');
        const rulesBox = overlay.querySelector('#tvis-rules-box');
        modeSel.onchange = () => { rulesBox.style.display = modeSel.value === 'plot_rule' ? 'flex' : 'none'; };

        const readForm = () => {
            const indSel = overlay.querySelector('#tvis-ind');
            const rawInd = String(indSel.value || '');
            const sep = rawInd.indexOf('::');
            const indSource = sep > 0 ? rawInd.slice(0, sep) : 'local';
            const indName = sep > 0 ? rawInd.slice(sep + 2) : '';
            const opt = indSel.options[indSel.selectedIndex];
            const szMode = overlay.querySelector('#tvis-szmode').value;
            const szVal = Number(overlay.querySelector('#tvis-szval').value || 0.01);
            return M.normalizeConfig({
                enabled: overlay.querySelector('#tvis-enabled').checked,
                indicatorName: indName,
                indicatorSource: indSource,
                indicatorId: opt ? (opt.getAttribute('data-id') || '') : '',
                ruleMode: modeSel.value,
                execTiming: overlay.querySelector('#tvis-timing').value,
                chainMode: overlay.querySelector('#tvis-chain').value,
                maxLegs: Number(overlay.querySelector('#tvis-legs').value || 3),
                warmupBars: Number(overlay.querySelector('#tvis-warm').value || 0),
                reverseOnOpposite: overlay.querySelector('#tvis-rev').checked,
                autoPlot: overlay.querySelector('#tvis-plot').checked,
                sizingMode: szMode,
                fixedLots: szMode === 'fixed_lots' ? szVal : cfg.fixedLots,
                equityPct: szMode === 'equity_pct' ? szVal : cfg.equityPct,
                riskPct: szMode === 'risk_pct' ? szVal : cfg.riskPct,
                slMode: overlay.querySelector('#tvis-slm').value,
                slValue: Number(overlay.querySelector('#tvis-slv').value || 0),
                tpMode: overlay.querySelector('#tvis-tpm').value,
                tpValue: Number(overlay.querySelector('#tvis-tpv').value || 0),
                buyRule: {
                    enabled: true,
                    left: overlay.querySelector('#tvis-bl').value,
                    op: overlay.querySelector('#tvis-bop').value,
                    right: overlay.querySelector('#tvis-br').value,
                    value: Number(overlay.querySelector('#tvis-bv').value || 0),
                },
                sellRule: {
                    enabled: true,
                    left: overlay.querySelector('#tvis-sl').value,
                    op: overlay.querySelector('#tvis-sop').value,
                    right: overlay.querySelector('#tvis-sr').value,
                    value: Number(overlay.querySelector('#tvis-sv').value || 0),
                },
            });
        };

        const finish = (saved = false) => {
            document.removeEventListener('keydown', onEsc, true);
            overlay.remove();
            if (hasBack) {
                try { options.onClose({ saved }); } catch (_) {}
            }
        };
        const onEsc = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); finish(false); }
        };
        document.addEventListener('keydown', onEsc, true);
        overlay.onclick = (e) => { if (e.target === overlay) finish(false); };
        const backBtn = overlay.querySelector('#tvis-back');
        if (backBtn) backBtn.onclick = () => finish(false);
        overlay.querySelector('#tvis-close').onclick = () => finish(false);
        overlay.querySelector('#tvis-cancel').onclick = () => finish(false);
        overlay.querySelector('#tvis-bt').onclick = async () => {
            const outEl = overlay.querySelector('#tvis-bt-out');
            outEl.innerHTML = 'Running backtest over cached bars…';
            const btSym = String(overlay.querySelector('#tvis-bt-sym')?.value || '').trim();
            const btRes = String(overlay.querySelector('#tvis-bt-res')?.value || '5').trim();
            const btDaysRaw = String(overlay.querySelector('#tvis-bt-days')?.value || 'all').trim();
            const res = await runner.runInstantBacktest(targetId, readForm(), { symbol: btSym, resolution: btRes, lookbackDays: btDaysRaw === 'all' ? 'all' : Number(btDaysRaw || 0) });
            if (!res || res.error) {
                outEl.innerHTML = `<span style="color:#d97706;">${esc((res && res.error) || 'Backtest unavailable')}</span>`;
                return;
            }
            const pnlCol = res.netPnL >= 0 ? '#089981' : '#f23645';
            const spanTxt = (res.rangeStartMs > 0 && res.rangeEndMs > 0) ? `${new Date(res.rangeStartMs).toISOString().slice(0, 10)} → ${new Date(res.rangeEndMs).toISOString().slice(0, 10)}` : '';
            outEl.innerHTML = `<div style="display:flex;gap:14px;flex-wrap:wrap;color:${fg};">
                <span>Net: <b style="color:${pnlCol};">${fmtMoney(res.netPnL)}</b></span>
                <span>Trades: <b>${res.totalTrades}</b> (${res.winCount}W / ${res.lossCount}L)</span>
                <span>Win Rate: <b>${res.winRatePct}%</b></span>
                <span>PF: <b>${res.profitFactor}</b></span>
                <span>Max DD: <b>${res.maxDrawdownPct}%</b></span>
                <span style="color:${mut};">${res.broker ? `${esc(res.broker)} · ` : ''}${res.sourceNote ? `${esc(res.sourceNote)} · ` : ''}${res.barsCount.toLocaleString()} bars${res.isAllCached ? ' (All Cached)' : ''}${spanTxt ? ` · ${spanTxt}` : ''}${res.usedFallbackEma ? ' · EMA(9/21) preview' : (res.strategyName ? ` · ${esc(res.strategyName)}` : '')}</span>
            </div>`;
        };
        overlay.querySelector('#tvis-open-tab')?.addEventListener('click', () => {
            if (root.PaperTrading?.selectTabAccount) root.PaperTrading.selectTabAccount(targetId, false);
            if (root.TVBrokerPanel) root.TVBrokerPanel.inspectedPaperAccountId = targetId;
            root.TVBottomDock?.openTab?.('paper');
            root.TVPaperStrategyTabs?.openSubTab?.('strategy');
            finish(false);
        });
        overlay.querySelector('#tvis-detach')?.addEventListener('click', async () => {
            if (root.TVStrategyLifecycle?.detachSavedAccountStrategy) {
                await root.TVStrategyLifecycle.detachSavedAccountStrategy(targetId, cfg.indicatorName, { pauseOnly: false });
            } else {
                await store.saveConfig(targetId, { ...cfg, enabled: false, indicatorName: '', autoPlot: false });
                runner.removePlottedIndicator(targetId);
            }
            finish(true);
        });
        overlay.querySelector('#tvis-save').onclick = async () => {
            const next = readForm();
            await store.saveConfig(targetId, next);
            if (next.enabled && next.autoPlot && next.indicatorName) {
                runner.plotIndicatorOnChart(targetId, next).catch(() => {});
            } else {
                runner.removePlottedIndicator(targetId);
            }
            root.FyersAPI?.showToast?.(
                next.enabled ? `Strategy saved: ${next.indicatorName || 'Rule'} (${next.chainMode})` : 'Indicator strategy disabled',
                'success'
            );
            finish(true);
        };
    }

    function attachAccountModalButton(overlay, acc) {
        if (!overlay || !acc || !acc.id || typeof document === 'undefined') return;
        const wipeBtn = overlay.querySelector('#tv-pm-wipe');
        if (!wipeBtn || !wipeBtn.parentElement || overlay.querySelector('#tv-pm-strategy')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'tv-pm-strategy';
        btn.className = 'tv-pm-b';
        btn.style.cssText = 'border-color:#2962ff;color:#2962ff;font-size:11.5px;';
        const existing = root.TVIndicatorStrategyStore?.getConfigSync?.(acc.id);
        btn.textContent = existing && existing.enabled
            ? `⚡ Strategy: ${existing.indicatorName || 'Active'}`
            : '⚡ Indicator Strategy…';
        btn.onclick = () => {
            overlay.style.display = 'none';
            openModal(acc.id, { onClose: () => { overlay.style.display = 'flex'; } });
        };
        wipeBtn.insertAdjacentElement('afterend', btn);
    }

    const api = { openModal, attachAccountModalButton };
    if (root) root.TVIndicatorStrategyUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
