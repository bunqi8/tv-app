/**
 * Dedicated Strategy Account Modal (`window.TVPaperAccountModalStrategy`)
 * -----------------------------------------------------------------------
 * Purpose-built management popup for unified Strategy Accounts (`paper_temp_strat_*`)
 * so users never see irrelevant manual-trading controls (leverage, synthetic spread,
 * FYERS tax toggle, ticker whitelist, manual deposits) that don't persist on strategy runs.
 */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-paper-account-modal';
    const esc = (v) => String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function fmtCur(n, cur = 'USD') {
        const x = Number(n);
        if (!Number.isFinite(x)) return '—';
        const sym = cur === 'INR' ? '₹' : (cur === 'EUR' ? '€' : (cur === 'GBP' ? '£' : '$'));
        return `${x < 0 ? '−' : ''}${sym}${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: x % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
    }

    function syncBadge(state) {
        const s = String(state || '').toLowerCase();
        if (s === 'synced') return '<span class="pm-pill ok">● Synced</span>';
        if (s === 'deep_warmup') return '<span class="pm-pill warn">⚠ Deep hist</span>';
        if (s === 'modified') return '<span class="pm-pill warn">⚠ Modified</span>';
        if (s === 'offline') return '<span class="pm-pill mut">○ Offline</span>';
        if (s === 'fetching_gap' || s === 'catching_up') return '<span class="pm-pill acc">↻ Syncing…</span>';
        return '<span class="pm-pill mut">Empty</span>';
    }

    function buildModeRows(accountId, stStore, tp) {
        const mSum = stStore?.getAccountModesSummarySync?.(accountId) || {
            bt: { hl: null, tv: null }, live: { hl: null, tv: null }, replay: { hl: null, tv: null }, activeModes: [],
        };
        const defs = [
            { key: 'bt', runMode: 'backtest', label: 'Backtest', badge: 'BT', desc: 'All Cached historical bars + delta catch-up' },
            { key: 'live', runMode: 'live', label: 'Paper Live', badge: 'LIVE', desc: 'Realtime closed-bar forward simulation' },
            { key: 'replay', runMode: 'replay', label: 'Paper Replay', badge: 'RPL', desc: 'Bar Replay step-by-step (warmup only before cut)' },
        ];
        return defs.map((d) => {
            const hl = mSum[d.key]?.hl || null;
            const tv = mSum[d.key]?.tv || null;
            const mem = tp?.getModeSummary?.(accountId, d.runMode) || { exists: false, trades: 0, openPos: 0, balance: 0 };
            return { ...d, hl, tv, mem, hasData: Boolean(hl || tv || mem.trades > 0 || mem.openPos > 0) };
        });
    }

    function open(acc, opts = {}, deps = {}) {
        const engine = deps.engine || root.PaperTrading;
        const stStore = root.TVStrategySnapshotStore;
        const tp = root.TVTempPaper;
        const styles = root.TVPaperAccountModalStyles;
        if (!acc || typeof document === 'undefined') return;

        styles?.inject?.(MODAL_ID);
        document.getElementById(MODAL_ID)?.remove();

        const theme = root.TradeUIInstance?.getTheme?.() || { isDark: false };
        const isDark = Boolean(theme.isDark);
        const bm = stStore?.resolveBoundMetaSync?.(acc.id) || {};
        const cur = String(bm.currency || acc.currency || 'USD').toUpperCase();
        const stratName = String(acc.strategyName || bm.strategyName || root.TVPaperStrategyTabs?.resolveStrategyForAccount?.(acc.id) || 'Strategy');
        const fmtBytes = (b) => stStore?.formatBytes ? stStore.formatBytes(b || 0) : `${Math.round((b || 0) / 1024)} KB`;

        let activeTab = opts.tab === 'actions' ? 'actions' : 'overview';
        let confirmAction = null; // { kind: 'clear' | 'delete', mode?: string, src?: string, label?: string }

        const overlay = document.createElement('div');
        overlay.id = MODAL_ID;
        overlay.style.cssText = styles?.getThemeVars ? styles.getThemeVars(isDark) : '';

        const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
        const close = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); };
        overlay.onclick = (e) => { if (e.target === overlay) close(); };
        document.addEventListener('keydown', onKey, true);

        const render = () => {
            const rows = buildModeRows(acc.id, stStore, tp);
            const totalBytes = rows.reduce((s, r) => s + Number(r.hl?.sizeBytes || 0) + Number(r.tv?.sizeBytes || 0), 0);
            const btRow = rows[0];
            const hlEq = btRow.hl?.summary?.endingEquity;
            const tvEq = btRow.tv?.summary?.endingEquity;
            const activeBadges = rows.filter((r) => r.hasData).map((r) => r.badge);
            const isTabAct = engine?.getTabAccountId?.() === acc.id;
            const plotEntry = root.TVStrategyPlotController?.getEntry?.(acc.id) || null;
            const targetPill = [bm.symbol, bm.res ? `${bm.res}${/^\d+$/.test(bm.res) ? 'm' : ''}` : '', bm.brokerLabel || bm.server, cur].filter(Boolean).join(' · ');
            const totalSigs = rows.reduce((s, r) => s + Number(r.hl?.signalCount || 0) + Number(r.tv?.signalCount || 0), 0);

            const fmtSpan = (m) => {
                const a = Number(m?.barSource?.anchorStartMs || 0), b = Number(m?.barSource?.lastBarMs || 0);
                return (a > 0 && b > 0) ? `${new Date(a).getUTCFullYear()}→${new Date(b).getUTCFullYear()}` : '';
            };
            const renderOverview = () => `
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Bound Strategy &amp; Target</span><span class="pm-pill ok">Paper Only · No Broker Orders</span></div>
                    <div class="pm-kv">
                        <div class="pm-kv-box span2"><span>Strategy Script</span><strong title="${esc(stratName)}">${esc(stratName)}</strong></div>
                        <div class="pm-kv-box"><span>Symbol / TF</span><strong>${esc([bm.symbol || '—', bm.res ? `${bm.res}${/^\d+$/.test(bm.res) ? 'm' : ''}` : ''].filter(Boolean).join(' · '))}</strong></div>
                        <div class="pm-kv-box"><span>Feed / Currency</span><strong>${esc([bm.brokerLabel || bm.server || 'Default', cur].filter(Boolean).join(' · '))}</strong></div>
                    </div>
                    <div class="pm-seg">
                        <button type="button" class="pm-btn pri sm" data-sm-act="open-strat">Open Strategy Tab</button>
                        <button type="button" class="pm-btn sm" data-sm-act="open-chains">Open Chains</button>
                        <button type="button" class="pm-btn sm" data-sm-act="toggle-plot">${plotEntry?.plotEnabled ? 'Unplot from Chart' : 'Plot on Chart'}</button>
                        ${!isTabAct ? `<button type="button" class="pm-btn sm ok" data-sm-act="activate">Use on Tab</button>` : `<span class="pm-pill ok" style="padding:4px 8px;">✓ Active on Tab</span>`}
                    </div>
                </div>
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Saved Ledgers · 3 Modes</span><span style="font-size:10px;text-transform:none;font-weight:600;">Preserved even if bar cache is flushed</span></div>
                    ${rows.map((r) => {
                        const renderSide = (src, title, meta) => {
                            const has = Boolean(meta);
                            const eq = has ? fmtCur(meta.summary?.endingEquity, cur) : '—';
                            const netPnl = has ? Number(meta.summary?.netProfit) : NaN;
                            const pnlHtml = Number.isFinite(netPnl) && netPnl !== 0 ? `<span style="font-size:10.5px;font-weight:700;color:${netPnl > 0 ? '#059669' : '#dc2626'};">(${netPnl > 0 ? '+' : ''}${esc(fmtCur(netPnl, cur))})</span>` : '';
                            const sigs = has ? `${Number(meta.signalCount || 0).toLocaleString()} sigs` : 'No snapshot yet';
                            const openPos = has && Number(meta.summary?.openPosCount || 0) > 0 ? `${meta.summary.openPosCount} open` : '';
                            const note = [fmtSpan(meta), sigs, openPos, has ? fmtBytes(meta.sizeBytes) : '', meta?.barSource?.sourceRes || ''].filter(Boolean).join(' · ');
                            const needsRerun = has && (meta.syncState === 'deep_warmup' || meta.syncState === 'modified');
                            const emptyLbl = src === 'tv_chart' ? 'Grab TV' : (r.key === 'live' ? 'Start Live' : (r.key === 'replay' ? 'Start Replay' : 'Run'));
                            return `<div class="pm-lrow">
                                <div class="pm-lrow-info">
                                    <div class="pm-lrow-title"><span class="pm-pill ${src === 'tv_chart' ? 'ok' : 'acc'}">${esc(r.badge)} · ${src === 'tv_chart' ? 'TV' : 'HL'}</span><span>${esc(title)}</span><strong>${esc(eq)}</strong>${pnlHtml}${has ? syncBadge(meta.syncState) : ''}</div>
                                    <div class="pm-lrow-sub">${esc(note)}</div>
                                </div>
                                <div class="pm-seg">
                                    ${needsRerun ? `<button type="button" class="pm-btn sm pri" data-sm-rerun="${esc(r.runMode)}" data-sm-src="${src}" title="Recompute all cached bars to clear ${esc(meta.syncState)} warning">↻ Full Rerun</button>` : ''}
                                    <button type="button" class="pm-btn sm" data-sm-open="${esc(r.runMode)}" data-sm-src="${src}">${has ? 'Open' : emptyLbl}</button>
                                    ${has ? `<button type="button" class="pm-btn sm danger" data-sm-clear="${esc(r.runMode)}" data-sm-src="${src}" data-sm-lbl="${esc(`${r.label} (${src === 'tv_chart' ? 'TV' : 'HL'})`)}">Clear</button>` : ''}
                                </div>
                            </div>`;
                        };
                        return `${renderSide('headless', `${r.label} · Headless`, r.hl)}${r.tv ? renderSide('tv_chart', `${r.label} · TV Chart`, r.tv) : (r.key === 'bt' ? renderSide('tv_chart', `${r.label} · TV Chart`, null) : '')}`;
                    }).join('')}
                </div>
            `;

            const renderActions = () => `
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Quick Actions</span></div>
                    <div class="pm-seg">
                        <button type="button" class="pm-btn pri" data-sm-act="open-strat">Open Strategy Controls</button>
                        <button type="button" class="pm-btn strat" data-sm-act="promote">Copy Rules to Manual Paper</button>
                        <button type="button" class="pm-btn" data-sm-act="export">Export Summary JSON</button>
                    </div>
                    <div style="font-size:11px;color:var(--pm-mut);line-height:1.4;">"Copy Rules to Manual Paper" creates a fresh blank manual Paper account (does not copy ${esc(totalSigs.toLocaleString())} strategy signals). Snapshots use IndexedDB (${esc(fmtBytes(totalBytes))}) separately from bar cache.</div>
                </div>
                <div class="pm-sec danger">
                    <div class="pm-sec-t"><span style="color:#dc2626;">Danger Zone</span></div>
                    <div style="font-size:11px;color:var(--pm-mut);line-height:1.35;">Deleting this strategy account removes only its saved snapshot (${esc(fmtBytes(totalBytes))}). Your downloaded OHLCV bar cache stays completely untouched.</div>
                    <div class="pm-seg">
                        ${btRow.hl ? `<button type="button" class="pm-btn warn" data-sm-clear="backtest" data-sm-src="headless" data-sm-lbl="Backtest (HL)">Clear Backtest HL</button>` : ''}
                        ${btRow.tv ? `<button type="button" class="pm-btn warn" data-sm-clear="backtest" data-sm-src="tv_chart" data-sm-lbl="Backtest (TV)">Clear Backtest TV</button>` : ''}
                        <button type="button" class="pm-btn danger" id="tv-sm-delete" style="margin-left:auto;">Delete Strategy Account</button>
                    </div>
                    ${confirmAction ? `<div class="pm-note warn" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <span>${confirmAction.kind === 'delete'
                            ? `Permanently delete <strong>${esc(acc.name)}</strong> (${esc(fmtBytes(totalBytes))} · ${esc(totalSigs.toLocaleString())} signals across all ledgers)?`
                            : `Clear saved <strong>${esc(confirmAction.label)}</strong> snapshot only? Other modes and ledgers stay untouched.`}</span>
                        <span class="pm-seg">
                            <button type="button" class="pm-btn sm" data-sm-conf="cancel">Cancel</button>
                            <button type="button" class="pm-btn sm danger-solid" data-sm-conf="yes">${confirmAction.kind === 'delete' ? 'Delete Permanently' : 'Confirm Clear'}</button>
                        </span>
                    </div>` : ''}
                </div>
            `;

            overlay.innerHTML = `
                <div class="pm-card" role="dialog" aria-modal="true" aria-label="Strategy Account Info">
                    <div class="pm-hdr">
                        <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
                            <span class="pm-badge strat">STRATEGY</span>
                            <strong style="font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(acc.name)}</strong>
                            ${targetPill ? `<span class="pm-pill mut">${esc(targetPill)}</span>` : ''}
                        </div>
                        <button type="button" class="pm-ico" id="tv-sm-close" aria-label="Close">✕</button>
                    </div>
                    <div class="pm-kpis k4">
                        <div class="pm-kpi"><span>Snapshots</span><strong>${esc(fmtBytes(totalBytes))}</strong><small>${totalSigs.toLocaleString()} signals</small></div>
                        <div class="pm-kpi"><span>Backtest (HL)</span><strong>${esc(hlEq != null ? fmtCur(hlEq, cur) : '—')}</strong><small>${btRow.hl ? `${Number(btRow.hl.signalCount || 0).toLocaleString()} sigs` : 'Empty'}</small></div>
                        <div class="pm-kpi"><span>Backtest (TV)</span><strong>${esc(tvEq != null ? fmtCur(tvEq, cur) : '—')}</strong><small>${btRow.tv ? `${Number(btRow.tv.signalCount || 0).toLocaleString()} sigs` : 'Empty'}</small></div>
                        <div class="pm-kpi"><span>Saved Modes</span><strong>${esc(activeBadges.length ? activeBadges.join(' · ') : 'None')}</strong><small>3 isolated scopes</small></div>
                    </div>
                    <div class="pm-tabs">
                        <button type="button" class="pm-tab ${activeTab === 'overview' ? 'active' : ''}" data-sm-tab="overview">Overview &amp; Ledgers</button>
                        <button type="button" class="pm-tab ${activeTab === 'actions' ? 'active' : ''}" data-sm-tab="actions">Actions &amp; Danger</button>
                    </div>
                    <div class="pm-body">${activeTab === 'actions' ? renderActions() : renderOverview()}</div>
                    <div class="pm-ftr">
                        <span style="font-size:11px;color:var(--pm-mut);">Edit parameters &amp; sizing inside the <b>Strategy</b> sub-tab.</span>
                        <button type="button" class="pm-btn pri" id="tv-sm-done">Done</button>
                    </div>
                </div>
            `;

            overlay.querySelector('#tv-sm-close').onclick = close;
            overlay.querySelector('#tv-sm-done').onclick = close;
            overlay.querySelectorAll('[data-sm-tab]').forEach((b) => { b.onclick = () => { activeTab = b.getAttribute('data-sm-tab'); confirmAction = null; render(); }; });
            overlay.querySelectorAll('[data-sm-act]').forEach((b) => {
                b.onclick = async () => {
                    const act = b.getAttribute('data-sm-act');
                    if (act === 'open-strat' || act === 'open-chains') {
                        if (root.TVBrokerPanel) { root.TVBrokerPanel.inspectedPaperAccountId = acc.id; root.TVBrokerPanel.renderOrPatch?.('paper', true); }
                        root.TVPaperStrategyTabs?.openSubTab?.(act === 'open-chains' ? 'chains' : 'strategy');
                        close();
                    } else if (act === 'toggle-plot') {
                        await root.TVStrategyPlotController?.toggleStudyPlot?.({ strategyName: stratName, accountId: acc.id });
                        render();
                    } else if (act === 'activate') {
                        engine?.selectTabAccount?.(acc.id, true);
                        root.FyersAPI?.showToast?.(`Active Paper account: ${acc.name}`, 'success');
                        render();
                    } else if (act === 'promote') {
                        await root.TVStrategyTesterBridge?.saveSandboxAsPaperAccount?.(stratName);
                        close();
                    } else if (act === 'export') {
                        const data = { exportedAt: new Date().toISOString(), accountId: acc.id, name: acc.name, strategyName: stratName, bound: bm, modes: rows.map((r) => ({ mode: r.runMode, hl: r.hl?.summary || null, tv: r.tv?.summary || null, hlSignals: r.hl?.signalCount || 0, tvSignals: r.tv?.signalCount || 0 })) };
                        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a'); a.href = url; a.download = `strategy-${String(acc.id).slice(0, 40)}.json`; a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }
                };
            });
            overlay.querySelectorAll('[data-sm-rerun]').forEach((b) => {
                b.onclick = () => {
                    const rm = b.getAttribute('data-sm-rerun') || 'backtest';
                    const src = b.getAttribute('data-sm-src') || 'headless';
                    const br = root.TVStrategyTesterBridge;
                    if (root.TVBrokerPanel) { root.TVBrokerPanel.inspectedPaperAccountId = acc.id; root.TVBrokerPanel.renderOrPatch?.('paper', true); }
                    br?.setSignalSource?.(stratName, src);
                    root.TVPaperStrategyTabs?.openSubTab?.('strategy');
                    if (rm === 'backtest' && src === 'headless') br?.runAllCachedForStrategy?.(stratName, { force: true, forceFull: true, bypassCache: true });
                    close();
                };
            });
            overlay.querySelectorAll('[data-sm-open]').forEach((b) => {
                b.onclick = async () => {
                    const rm = b.getAttribute('data-sm-open') || 'backtest';
                    const src = b.getAttribute('data-sm-src') || 'headless';
                    root.TVStrategyTesterBridge?.setSignalSource?.(stratName, src);
                    if (root.TVPaperModeScopes?.switchStrategyMode) await root.TVPaperModeScopes.switchStrategyMode(stratName, acc.id, rm, { silent: true });
                    if (root.TVBrokerPanel) { root.TVBrokerPanel.inspectedPaperAccountId = acc.id; root.TVBrokerPanel.renderOrPatch?.('paper', true); }
                    root.TVPaperStrategyTabs?.openSubTab?.(rm === 'backtest' ? 'chains' : 'positions');
                    close();
                };
            });
            overlay.querySelectorAll('[data-sm-clear]').forEach((b) => {
                b.onclick = () => {
                    confirmAction = { kind: 'clear', mode: b.getAttribute('data-sm-clear'), src: b.getAttribute('data-sm-src'), label: b.getAttribute('data-sm-lbl') };
                    activeTab = 'actions';
                    render();
                };
            });
            overlay.querySelector('#tv-sm-delete')?.addEventListener('click', () => { confirmAction = { kind: 'delete' }; render(); });
            overlay.querySelectorAll('[data-sm-conf]').forEach((b) => {
                b.onclick = async () => {
                    const v = b.getAttribute('data-sm-conf');
                    if (v !== 'yes' || !confirmAction) { confirmAction = null; render(); return; }
                    if (confirmAction.kind === 'delete') {
                        await root.TVStrategySnapshotManager?.deleteStrategyAccount?.(acc.id);
                        root.FyersAPI?.showToast?.(`Deleted strategy account "${acc.name}"`, 'info');
                        close();
                    } else {
                        await root.TVStrategySnapshotManager?.deleteLedger?.(acc.id, confirmAction.src, confirmAction.mode);
                        root.FyersAPI?.showToast?.(`Cleared ${confirmAction.label}`, 'info');
                        confirmAction = null;
                        render();
                    }
                };
            });
        };

        render();
        document.body.appendChild(overlay);
    }

    const api = { MODAL_ID, buildModeRows, open };
    if (root) root.TVPaperAccountModalStrategy = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
