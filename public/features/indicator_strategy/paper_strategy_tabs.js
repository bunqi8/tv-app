/**
 * Unified Paper Trading <-> Strategy Sub-Tabs (Zero `<head>` Bytes)
 * ----------------------------------------------------------------
 * Retires the separate top-level Strategy dock tab so every strategy lives
 * cleanly inside **Paper Trading** whenever a strategy-backed Paper account
 * (`paper_temp_*` or a Saved Paper account with an attached strategy) is selected.
 *
 * Adds ONLY the 2 Strategy-unique sub-tabs next to native Paper tabs:
 *   - `Chains`    : grouped multi-leg trade chains (100-row pagination)
 *   - `Strategy`  : Paper Backtest / Paper Live / Paper Replay + Seq/Over + Sizing + Params
 * Strategy-unique analytics (`Sharpe / Sortino`, `Streaks`, `Avg Hold`, `L/S WR`,
 * `Max DD Dur`, `Expectancy`, `Cache Depth`, `Parity Audit`) are merged cleanly
 * into the native **P&L** tab via `#tv-pst-pnl-diag` (zero duplicate Equity/WR/PF).
 */
(function (root) {
    'use strict';

    const PANE_ID = 'tv-pst-pane';
    const PNL_DIAG_ID = 'tv-pst-pnl-diag';
    const SUB_IDS = ['chains', 'strategy'];
    let _activeSub = '';
    let _chainsPage = 1;
    let _chainsPageSize = 100;
    let _chainsSearch = '';
    let _chainsStatus = 'all';
    let _chainsDateField = 'start'; // 'start' | 'close' | 'overlap'
    let _chainsView = 'single'; // 'single' | 'compare'
    let _cmpFilter = 'all';
    let _cmpPage = 1;
    let _cmpPageSize = 100;
    let _cmpOverlapOnly = true;
    let _stylesDone = false;
    let _observer = null;
    let _wired = false;

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const fmtIso = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString().slice(0, 10) : '—');
    function fmtTime(ms) {
        if (!(Number(ms) > 0)) return '—';
        const d = new Date(Number(ms));
        const showYr = d.getFullYear() !== new Date().getFullYear();
        return new Intl.DateTimeFormat('en-US', {
            ...(showYr ? { year: 'numeric' } : {}),
            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
        }).format(d);
    }

    function injectStyles() {
        if (_stylesDone || typeof document === 'undefined') return;
        _stylesDone = true;
        const st = document.createElement('style');
        st.id = 'tv-pst-css';
        st.textContent = `
            .tv-pst-mode-badge { display:inline-flex; align-items:center; height:19px; padding:0 6px; border-radius:999px; font-size:9.5px; font-weight:800; letter-spacing:.03em; margin-left:4px; vertical-align:middle; white-space:nowrap; }
            .tv-pst-mb-backtest { background:rgba(37,99,235,0.12); color:#1d4ed8; }
            .tv-pst-mb-live { background:rgba(5,150,105,0.14); color:#047857; }
            .tv-pst-mb-replay { background:rgba(217,119,6,0.15); color:#b45309; }
            .tv-pst-subtab { border-color:rgba(37,99,235,0.28) !important; }
            .tv-pst-subtab.is-pst-on { background:rgba(37,99,235,0.12) !important; color:#1d4ed8 !important; font-weight:700 !important; }
            #${PANE_ID} { flex:1; min-height:0; overflow-y:auto; padding:8px 12px; background:#fff; color:#0f172a; font-size:11.5px; }
            .tv-pst-bar { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
            .tv-pst-grp { display:inline-flex; align-items:center; flex-wrap:wrap; gap:4px; }
            .tv-pst-mode-seg { display:inline-flex; padding:2px; border-radius:7px; background:#f1f5f9; border:1px solid #cbd5e1; gap:2px; }
            .tv-pst-mode-btn { height:24px; padding:0 10px; border:0; border-radius:5px; background:transparent; color:#475569; font-size:11px; font-weight:600; cursor:pointer; transition:all .12s; }
            .tv-pst-mode-btn:hover { color:#0f172a; background:rgba(255,255,255,0.7); }
            .tv-pst-mode-btn.active { background:#2563eb; color:#fff; box-shadow:0 1px 2px rgba(0,0,0,.15); }
            .tv-pst-mode-btn.live.active { background:#059669; }
            .tv-pst-mode-btn.replay.active { background:#d97706; }
            .tv-pst-btn { height:24px; padding:0 8px; border-radius:5px; border:1px solid #cbd5e1; background:#fff; color:#0f172a; font-size:10.5px; font-weight:600; cursor:pointer; transition:all .12s; white-space:nowrap; }
            .tv-pst-btn:hover { background:#f1f5f9; border-color:#94a3b8; }
            .tv-pst-btn:active { transform:scale(.97); }
            .tv-pst-btn.primary { background:#2563eb; border-color:#2563eb; color:#fff; }
            .tv-pst-btn.active { background:#0f172a; border-color:#0f172a; color:#fff; }
            .tv-pst-pill { display:inline-flex; align-items:center; gap:3px; height:22px; padding:0 7px; border-radius:5px; background:#f8fafc; border:1px solid #e2e8f0; font-size:10px; font-weight:600; color:#475569; font-variant-numeric:tabular-nums; }
            .tv-pst-tbl { width:100%; border-collapse:collapse; font-size:11px; font-variant-numeric:tabular-nums; }
            .tv-pst-tbl th { text-align:left; padding:5px 7px; font-size:10px; text-transform:uppercase; color:#64748b; border-bottom:1px solid #cbd5e1; background:#f8fafc; position:sticky; top:0; }
            .tv-pst-tbl td { padding:5px 7px; border-bottom:1px solid #f1f5f9; white-space:nowrap; }
            .tv-pst-tbl tbody tr:hover td { background:#f8fafc; }
            .tv-pst-cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:6px; margin-bottom:8px; }
            .tv-pst-card { padding:7px 9px; border:1px solid #e2e8f0; border-radius:7px; background:#f8fafc; }
            .tv-pst-card .l { font-size:10px; color:#64748b; font-weight:600; }
            .tv-pst-card .v { font-size:13px; color:#0f172a; font-weight:700; margin-top:2px; }
            .tv-pst-card .s { font-size:10px; color:#64748b; }
            .tv-pst-badge { padding:1px 6px; border-radius:4px; font-size:10px; font-weight:700; }
            .tv-pst-long { background:rgba(8,153,129,0.12); color:#047857; }
            .tv-pst-short { background:rgba(242,54,69,0.12); color:#b91c1c; }
            .tv-pst-open { background:rgba(16,185,129,0.14); color:#047857; }
            .tv-pst-closed { background:#f1f5f9; color:#475569; }
            .tv-pst-eq { width:100%; height:130px; border:1px solid #e2e8f0; border-radius:7px; background:#f8fafc; display:block; margin-bottom:8px; }
            .tv-pst-pnl-diag { display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px; padding:6px 10px; margin:0 0 8px; border:1px solid rgba(37,99,235,0.22); border-radius:8px; background:rgba(37,99,235,0.035); font-size:11px; color:#0f172a; }
            .tv-pst-pnl-diag .di { display:inline-flex; align-items:baseline; gap:4px; white-space:nowrap; font-variant-numeric:tabular-nums; }
            .tv-pst-pnl-diag .di span { color:#64748b; font-size:10px; font-weight:600; }
            .tv-pst-pnl-diag .di b { font-size:11px; color:#0f172a; }
            @media (max-width:680px) { .tv-pst-cards { grid-template-columns:repeat(2,1fr); } }
        `;
        document.head.appendChild(st);
        root.TVStrategyBridgeUI?.injectStyles?.();
    }

    function getInspectedAccountId() {
        const bp = root.TVBrokerPanel;
        const pt = root.PaperTrading;
        return String((bp && bp.inspectedPaperAccountId) || (pt && pt.getTabAccountId && pt.getTabAccountId()) || '');
    }

    let _lastAccountId = '';
    function resolveStrategyForAccount(accountId) {
        const id = String(accountId || getInspectedAccountId());
        if (!id) return '';
        const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(id);
        if (id.startsWith('paper_temp_')) {
            const acc = root.PaperTrading?.getAccountById?.(id) || null;
            if (acc && acc.strategyName) return String(acc.strategyName);
            const nm = root.TVStrategyTesterBridge?.getStrategyNameForAccount?.(id);
            if (nm) return nm;
            return (root.TVStrategySnapshotStore?.getMetaSync?.(id)?.strategyName) || '';
        }
        // Manual saved Paper accounts (incl. paper_default) show strategy tabs ONLY when explicitly bound in store
        return (cfg && cfg.indicatorName) ? String(cfg.indicatorName) : '';
    }

    function injectPnlDiagnostics() {
        if (typeof document === 'undefined') return;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        const bpBody = slot.querySelector('.tv-bp-body');
        if (!bpBody) return;
        const isPnl = root.TVBrokerPanel?.subTabs?.paper === 'pnl' && !_activeSub;
        const stratName = isPnl ? resolveStrategyForAccount(getInspectedAccountId()) : '';
        const existing = bpBody.querySelector(`#${PNL_DIAG_ID}`);
        if (!isPnl || !stratName) {
            if (existing) existing.remove();
            return;
        }
        const br = root.TVStrategyTesterBridge, aidPnl = getInspectedAccountId();
        const sim = aidPnl.startsWith('paper_temp_') ? (root.TVTempPaper?.getActiveSim?.(aidPnl) ?? null) : (root.StrategyEngine?.resultsByStrategy?.get?.(stratName) || null);
        if (!br || !sim) return;
        const pa = root.TVParityAudit, infoPnl = (aidPnl.startsWith('paper_temp_') && root.TVTempPaper?.getActiveCachedInfo?.(aidPnl)) || br.getBuffer?.(stratName)?.cachedInfo || null;
        const ins = (pa && sim) ? pa.computeStrategyInsights(sim, infoPnl) : null;
        const sum = (sim && sim.summary) || {};
        const key = `${stratName}|${sum.totalTrades || 0}|${ins?.barsEvaluated || 0}|${Number(sum.sharpeRatio || 0).toFixed(2)}`;
        if (existing && existing.getAttribute('data-pst-key') === key) return;
        injectStyles();
        const el = existing || document.createElement('div');
        el.id = PNL_DIAG_ID;
        el.className = 'tv-pst-pnl-diag';
        el.setAttribute('data-pst-key', key);
        el.innerHTML = `
            <span style="font-size:10px;font-weight:800;color:#1d4ed8;text-transform:uppercase;letter-spacing:.03em;">Strategy</span>
            <span class="di"><span>Sharpe/Sortino</span><b>${Number(sum.sharpeRatio || 0).toFixed(2)} / ${Number(sum.sortinoRatio || 0).toFixed(2)}</b></span>
            <span class="di"><span>Streaks</span><b>${sum.maxWinStreak || 0}W/${sum.maxLossStreak || 0}L</b></span>
            ${ins ? `
            <span class="di"><span>Hold</span><b>${pa.fmtDuration(ins.avgHoldMs)}</b> <span>(${pa.fmtDuration(ins.minHoldMs)}–${pa.fmtDuration(ins.maxHoldMs)})</span></span>
            <span class="di"><span>L/S WR</span><b>${ins.longWinRate}% / ${ins.shortWinRate}%</b> <span>(${ins.longCount}L/${ins.shortCount}S)</span></span>
            <span class="di"><span>DD Dur</span><b>${pa.fmtDuration(ins.maxDdDurationMs)}</b></span>
            <span class="di"><span>Exp</span><b>${ins.expectancy}</b> <span>(${ins.signalsPerDay}/d)</span></span>
            <span class="di"><span>Cache</span><b>${ins.barsEvaluated.toLocaleString()}b</b> <span>${fmtIso(ins.firstBarMs)}→${fmtIso(ins.lastBarMs)}</span></span>
            <span class="di"><span>Span</span><b>${ins.totalChains}</b> <span>${fmtIso(ins.firstSignalMs)}→${fmtIso(ins.lastSignalMs)}</span></span>
            ` : ''}
            <button type="button" class="tv-pst-btn" data-pst-act="parity" style="margin-left:auto;height:22px;padding:0 8px;">Parity Audit</button>
        `;
        el.querySelector('[data-pst-act="parity"]').onclick = (e) => { e.stopPropagation(); br.openParityAudit?.(stratName); };
        if (!existing) bpBody.insertBefore(el, bpBody.firstChild);
    }

    function renderChains(pane, stratName, sim, br) {
        const rawOpen = (sim && Array.isArray(sim.openChains)) ? sim.openChains : [];
        const rawClosed = (sim && Array.isArray(sim.closedChains)) ? sim.closedChains : [];
        const runMode = (br.getRunMode && br.getRunMode(stratName)) || 'backtest';
        const ls = root.TVLiveSession, aidCh = getInspectedAccountId();
        let sess = ls?.getSession?.(stratName, aidCh) || null;
        if (ls && (runMode === 'live' || runMode === 'replay') && (!sess || sess.mode !== runMode)) sess = ls.startSession(stratName, runMode, Date.now(), { accountId: aidCh });
        const filtered = (ls && (runMode === 'live' || runMode === 'replay'))
            ? ls.filterChains(stratName, rawOpen, rawClosed)
            : { open: rawOpen, closed: rawClosed, hiddenCount: 0, session: null };
        const open = filtered.open;
        const closed = filtered.closed;
        const all = [...open, ...closed];
        const bp = root.TVBrokerPanel;
        const theme = (bp && typeof bp.getTheme === 'function') ? bp.getTheme() : { isDark: false, bg: '#fff', subBg: '#f8fafc', border: '#e2e8f0', text: '#0f172a', muted: '#64748b', accent: '#2563eb' };
        pane.style.background = theme.bg; pane.style.color = theme.text;
        const dateActive = Boolean(bp && (bp.historyRangePreset !== 'all' || bp.historyFromDate || bp.historyToDate));
        const dateLabel = (bp && typeof bp.getHistoryDateButtonLabel === 'function') ? bp.getHistoryDateButtonLabel() : 'All Dates';
        const ctv = root.TVChainsTableView;
        const dateMatchFn = dateActive
            ? (c) => (ctv?.matchesDateBounds ? ctv.matchesDateBounds(c, bp.historyFromDate || '', bp.historyToDate || '', _chainsDateField) : bp.matchesHistoryDateFilter({ openTime: c.startTime, closeTime: c.endTime || c.startTime }))
            : null;
        const curSym = br.resolveDisplayCurrency?.(stratName, getInspectedAccountId()) === 'INR' ? '₹' : '$';
        const info = (aidCh.startsWith('paper_temp_') && root.TVTempPaper?.getActiveCachedInfo?.(aidCh)) || br.getBuffer?.(stratName)?.cachedInfo;
        const dr = sim && sim.dateRange;
        const isLiveOrRep = runMode === 'live' || runMode === 'replay';
        const isTvOnly = br.getSignalSource?.(stratName) === 'tv_chart';
        const hp = isLiveOrRep ? (ls?.getHistoryPolicy?.(stratName, runMode) || 'fresh') : 'fresh';
        const isIncHist = hp === 'include_history';
        const tvPreCnt = (isLiveOrRep && sess?.startedAtMs > 0) ? (br.getBuffer?.(stratName)?.chartSignals || []).filter((s) => s && s.closed !== false && Number(s.time || 0) < sess.startedAtMs && /^(BUY|SELL|LONG|SHORT)$/i.test(String(s.action || ''))).length : 0;
        const preCnt = isTvOnly ? filtered.hiddenCount : tvPreCnt;
        const spanTxt = (isLiveOrRep && sess) ? `${runMode === 'replay' ? '▶ Replay' : '● Live'}${isIncHist ? ' · +Pre-Start (TV)' : ` since ${ls.formatStartLabel(sess.startedAtMs)}`}`
            : (isTvOnly && root.TVStrategySettings?.resolveTvChartSpan ? root.TVStrategySettings.resolveTvChartSpan(br.getBuffer?.(stratName), sim)
                : ((dr && dr.firstBarDateStr) ? `${dr.startDateStr}→${dr.endDateStr} · ${Number(info?.barsCount || 0).toLocaleString()}b` : '—'));
        const pillStyle = isLiveOrRep
            ? (runMode === 'replay' ? 'background:rgba(217,119,6,0.1);border-color:rgba(217,119,6,0.35);color:#b45309;' : 'background:rgba(8,153,129,0.1);border-color:rgba(8,153,129,0.35);color:#047857;')
            : '';
        const emptyMsg = isLiveOrRep
            ? (isIncHist ? 'No plotted TV Chart signals yet — scroll left or plot indicator to pull history.' : `Clean ${runMode === 'replay' ? 'Replay' : 'Live'} view — no chains since <b>${esc(ls?.formatStartLabel?.(sess?.startedAtMs) || 'start')}</b>${preCnt ? ` <span style="color:#64748b;">(${preCnt} older TV chart entr${preCnt === 1 ? 'y' : 'ies'} hidden)</span>` : ''}.`)
            : 'No trade chains yet — click <b>⟳ Run All</b>.';

        const effView = isLiveOrRep ? 'single' : _chainsView;
        pane.innerHTML = `<div class="tv-pst-bar"><div class="tv-pst-grp">
            ${!isLiveOrRep ? `<div class="tv-pst-mode-seg"><button type="button" class="tv-pst-mode-btn ${effView === 'single' ? 'active' : ''}" data-pst-cv="single">Single</button><button type="button" class="tv-pst-mode-btn ${effView === 'compare' ? 'active' : ''}" data-pst-cv="compare" title="Compare TV Chart vs Headless chains side by side">Compare</button><button type="button" class="tv-pst-mode-btn ${effView === 'csv' ? 'active' : ''}" data-pst-cv="csv" title="Upload any two exported Chain CSV files to diff them side by side">CSV Diff</button></div>` : ''}
            <span class="tv-pst-pill" style="${pillStyle}">${esc(spanTxt)}</span>
            ${!isLiveOrRep ? `<div class="tv-pst-mode-seg" title="Switch internal ledger (Headless vs TV Chart) inside this account"><button type="button" class="tv-pst-mode-btn ${!isTvOnly ? 'active' : ''}" data-pst-src="headless">HL</button><button type="button" class="tv-pst-mode-btn ${isTvOnly ? 'active' : ''}" data-pst-src="tv_chart">TV</button></div>` : ''}
            ${(() => { if (isLiveOrRep) return ''; const aidNow = br.getBuffer?.(stratName)?.tempAccountId || getInspectedAccountId(); const mSnap = root.TVStrategySnapshotStore?.getMetaSync?.(aidNow, isTvOnly ? 'tv_chart' : 'headless', runMode); return (mSnap && root.TVStrategySnapshotSync?.renderStatusChipHtml) ? root.TVStrategySnapshotSync.renderStatusChipHtml(mSnap) : ''; })()}
            ${isLiveOrRep && sess ? `<button type="button" class="tv-pst-btn" data-pst-act="pick-start" title="Click any candle on chart to set start point (scroll freely)">Pick Start Bar</button><button type="button" class="tv-pst-btn" data-pst-act="reset-start" title="Move start line to NOW">↺ Start from Now</button><button type="button" class="tv-pst-btn${isIncHist ? ' active' : ''}" data-pst-act="toggle-pre" title="Toggle pre-start TV Chart signals across Positions, History, Ledger, P&amp;L &amp; Chains">${isIncHist ? 'Warmup Only' : `+Pre-Start (TV)${preCnt ? ` (${preCnt})` : ''}`}</button>` : ''}
        </div><div class="tv-pst-grp">
            ${!isLiveOrRep && !isTvOnly ? '<button type="button" class="tv-pst-btn" data-pst-act="catch-up" title="Fast delta sync: fetch only new bars since last saved snapshot">↻ Catch Up</button>' : ''}
            ${(isLiveOrRep || isTvOnly) ? '<button type="button" class="tv-pst-btn" data-pst-act="load-older" style="color:#1d4ed8;border-color:rgba(37,99,235,0.35);" title="Scroll chart left to load older candles &amp; signals">« Load Older</button>' : ''}
            ${((isLiveOrRep || isTvOnly) && findChartStudy(stratName)) ? '<button type="button" class="tv-pst-btn" data-pst-act="grab-tv" title="Re-run plotted TradingView study on loaded chart bars">⟳ Grab Chart</button>' : ''}
            ${!isLiveOrRep && root.TVChunkRecorder?.isRecording?.() ? `<span class="tv-pst-pill" style="color:#1d4ed8;">Rec ${root.TVChunkRecorder.getProgress()?.idx || 0}/${root.TVChunkRecorder.getProgress()?.total || 0}</span><button type="button" class="tv-pst-btn" data-pst-act="rec-cancel" style="color:#dc2626;">Stop Rec</button>` : (!isLiveOrRep && isTvOnly ? '<button type="button" class="tv-pst-btn" data-pst-act="rec-tv" title="Safely record native TV chart signals in 10k-bar chunks with warmup overlap">Record TV Chunks</button>' : '')}
            <button type="button" class="tv-pst-btn${root.TVChainOverlay?.isEnabled?.() ? ' active' : ''}" data-pst-act="toggle-ov" title="Toggle zoom-adaptive Trade Chain Overlay">Overlay: ${root.TVChainOverlay?.isEnabled?.() ? 'ON' : 'OFF'}</button>
            ${!isLiveOrRep ? '<button type="button" class="tv-pst-btn" data-pst-act="parity">Compare HL vs TV</button>' : ''}
        </div></div><div id="tv-pst-chains-body"></div>`;
        const cBody = pane.querySelector('#tv-pst-chains-body');
        if (effView === 'csv' && root.TVChainsCsvCompare?.renderCsvCompareTool) {
            root.TVChainsCsvCompare.renderCsvCompareTool(cBody, { theme, curSym });
        } else if (effView === 'compare' && root.TVChainCompare?.renderSideBySide) {
            const accIdNow = getInspectedAccountId();
            const cfgNow = root.TVIndicatorStrategyStore?.getConfigSync?.(accIdNow);
            const buf = br.getBuffer?.(stratName);
            const symNow = buf?.targetSym || cfgNow?.boundSymbol || (sess?.symbol || '');
            const resNow = buf?.targetRes || cfgNow?.boundRes || (sess?.res || 'D');
            const srvNow = cfgNow?.boundServer || root.TVIndicatorStrategyRunner?.getCurrentFeedMeta?.(symNow)?.server || 'default';
            const rec = root.TVChunkRecorder?.getRecordSync?.(accIdNow, stratName, symNow, resNow, srvNow);
            if (!rec && root.TVChunkRecorder?.getRecord && symNow) {
                root.TVChunkRecorder.getRecord(accIdNow, stratName, symNow, resNow, srvNow).then((r) => {
                    if (r && _activeSub === 'chains' && _chainsView === 'compare') renderPane(stratName);
                }).catch(() => {});
            }
            const tvMerged = [...(rec?.signals || []), ...(buf?.chartSignals || [])];
            const hlSigs = buf?.headlessSignals || [];
            root.TVChainCompare.renderSideBySide(cBody, {
                stratName, tvSignals: tvMerged, hlSignals: hlSigs, res: resNow, curSym, fmtTime, theme,
                dateActive, dateLabel, dateMatchFn,
                simOpts: br.getViewOpts?.(stratName) || {}, filter: _cmpFilter, page: _cmpPage, pageSize: _cmpPageSize, overlapOnly: _cmpOverlapOnly,
                onFilter: (f) => { _cmpFilter = f; _cmpPage = 1; renderPane(stratName); },
                onPageChange: (next) => { if (next.pageSize) _cmpPageSize = next.pageSize; if (next.page) _cmpPage = next.page; renderPane(stratName); },
                onToggleOverlap: (v) => { _cmpOverlapOnly = v; _cmpPage = 1; renderPane(stratName); },
                onRunHeadless: async () => {
                    root.FyersAPI?.showToast?.('Refreshing Headless ledger for comparison (TV ledger stays active)…', 'info', 2600);
                    await br.runAllCachedForStrategy?.(stratName, { symbol: symNow, resolution: resNow, force: true, compareOnly: true });
                    renderPane(stratName);
                },
                onInspectChain: (rows, rIdx) => {
                    const chains = rows.map((r) => r.tv || r.hl).filter(Boolean);
                    const target = rows[rIdx]?.tv || rows[rIdx]?.hl;
                    const ci = Math.max(0, chains.indexOf(target));
                    root.TVTradeMarkNav?.openChainOnChart?.(chains, ci, { symbol: symNow, stratName, brokerKey: 'paper', isCompare: true });
                },
            });
        } else if (root.TVChainsTableView?.renderSingleChains) {
            root.TVChainsTableView.renderSingleChains(cBody, {
                stratName, allChains: all, curSym, fmtTime, theme, emptyMsg,
                search: _chainsSearch, statusFilter: _chainsStatus,
                dateActive, dateLabel, dateField: _chainsDateField, dateMatchFn,
                page: _chainsPage, pageSize: _chainsPageSize,
                onDateFieldChange: (f) => { _chainsDateField = f || 'start'; _chainsPage = 1; renderPane(stratName); },
                onSearch: (q) => {
                    const keepFocus = document.activeElement?.classList?.contains('tv-ctv-search');
                    _chainsSearch = String(q || ''); _chainsPage = 1; renderPane(stratName);
                    if (keepFocus) { const el = pane.querySelector('.tv-ctv-search'); if (el) { el.focus(); const len = el.value.length; try { el.setSelectionRange(len, len); } catch (_) {} } }
                },
                onStatusFilter: (st) => { _chainsStatus = st || 'all'; _chainsPage = 1; renderPane(stratName); },
                onPageChange: (next) => { if (next.pageSize) _chainsPageSize = next.pageSize; if (next.page) _chainsPage = next.page; renderPane(stratName); },
                onInspectChain: (chainsList, idx) => { const bn = br.getBuffer?.(stratName), cn = root.TVIndicatorStrategyStore?.getConfigSync?.(getInspectedAccountId()); root.TVTradeMarkNav?.openChainOnChart?.(chainsList, idx, { symbol: bn?.targetSym || cn?.boundSymbol || root.tvWidget?.activeChart?.()?.symbol?.() || '', stratName, brokerKey: 'paper' }); },
            });
        }
        pane.querySelectorAll('[data-pst-cv]').forEach((b) => b.onclick = () => { _chainsView = b.getAttribute('data-pst-cv'); renderPane(stratName); });
        pane.querySelectorAll('[data-pst-src]').forEach((b) => b.onclick = async () => {
            const nextSrc = b.getAttribute('data-pst-src'), aidNow = getInspectedAccountId();
            if (root.TVPaperModeScopes?.switchStrategyLedger) await root.TVPaperModeScopes.switchStrategyLedger(stratName, aidNow, nextSrc);
            else br.setSignalSource?.(stratName, nextSrc);
            renderPane(stratName);
        });
        pane.querySelector('[data-pst-act="rec-cancel"]')?.addEventListener('click', () => root.TVChunkRecorder?.cancel?.());
        pane.querySelector('[data-pst-act="rec-tv"]')?.addEventListener('click', () => {
            const cr = root.TVChunkRecorder;
            if (!cr?.runRecording) return;
            const accIdNow = getInspectedAccountId();
            const cfgNow = root.TVIndicatorStrategyStore?.getConfigSync?.(accIdNow);
            const buf = br.getBuffer?.(stratName);
            const symNow = buf?.targetSym || cfgNow?.boundSymbol || root.tvWidget?.activeChart?.()?.symbol?.() || '';
            const resNow = buf?.targetRes || cfgNow?.boundRes || root.tvWidget?.activeChart?.()?.resolution?.() || 'D';
            const srvNow = cfgNow?.boundServer || root.TVIndicatorStrategyRunner?.getCurrentFeedMeta?.(symNow)?.server || 'default';
            cr.runRecording({
                accountId: accIdNow, strategyName: stratName, symbol: symNow, res: resNow, server: srvNow,
                inputs: br.getViewOpts?.(stratName)?.inputs || null,
                onProgress: () => renderPane(stratName),
                onDone: () => { _chainsView = 'compare'; renderPane(stratName); },
            }).then((out) => {
                if (out?.alreadySealed) root.FyersAPI?.showToast?.('TV record already sealed through latest cached bar', 'info', 2600);
                else if (out?.ok) root.FyersAPI?.showToast?.(`Recorded ${out.totalAdded} TV signals across ${out.chunksRun} chunk(s)`, 'success', 3200);
                else if (out?.error) root.FyersAPI?.showToast?.(out.error, 'warning', 3200);
                renderPane(stratName);
            });
        });
        pane.querySelector('[data-pst-act="load-older"]')?.addEventListener('click', (e) => { root.TVTradeMarkNav?.loadOlderOnChart?.(stratName, e.currentTarget).then(() => renderPane(stratName)); });
        pane.querySelector('[data-pst-act="grab-tv"]')?.addEventListener('click', () => {
            if (triggerChartSignalRescan(stratName)) root.FyersAPI?.showToast?.('Grabbing plotted TV Chart signals…', 'info', 2000);
        });
        pane.querySelector('[data-pst-act="catch-up"]')?.addEventListener('click', () => br.runAllCachedForStrategy?.(stratName, { force: true }).then(() => renderPane(stratName)));
        pane.querySelector('[data-pst-act="toggle-ov"]')?.addEventListener('click', () => { root.TVChainOverlay?.toggle?.(); renderPane(stratName); });
        pane.querySelector('[data-pst-act="parity"]')?.addEventListener('click', () => br.openParityAudit?.(stratName));
        pane.querySelector('[data-pst-act="pick-start"]')?.addEventListener('click', () => { ls?.startSelectBarOnChart?.(stratName, runMode, () => { _chainsPage = 0; renderPane(stratName); }); });
        pane.querySelector('[data-pst-act="reset-start"]')?.addEventListener('click', () => { ls?.startSession?.(stratName, runMode, Date.now()); ls?.syncLiveCatchUp?.(stratName); _chainsPage = 0; renderPane(stratName); });
        pane.querySelector('[data-pst-act="toggle-pre"]')?.addEventListener('click', async () => { await ls?.requestHistoryPolicy?.(stratName, isIncHist ? 'fresh' : 'include_history', { accountId: getInspectedAccountId(), mode: runMode }); _chainsPage = 1; renderPane(stratName); });
    }

    function findChartStudy(stratName) {
        const want = String(stratName || '').trim().toLowerCase();
        if (!want) return null;
        try {
            const ch = root.tvWidget?.activeChart?.();
            const list = (ch && typeof ch.getAllStudies === 'function') ? (ch.getAllStudies() || []) : [];
            return list.find((s) => s && String(s.name || '').trim().toLowerCase() === want) || null;
        } catch (_) { return null; }
    }

    function triggerChartSignalRescan(stratName) {
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch?.resetData || !findChartStudy(stratName)) return false;
            const run = (attempt) => {
                if (Number(root._tvGetBarsInFlight || 0) > 0 && attempt < 15) {
                    setTimeout(() => run(attempt + 1), 250);
                    return;
                }
                try { ch.resetData(); } catch (_) {}
            };
            run(0);
            return true;
        } catch (_) { return false; }
    }

    function modeBadgeLabel(mode) {
        if (mode === 'live') return '● PAPER LIVE';
        if (mode === 'replay') return '▶ PAPER REPLAY';
        return 'PAPER BT';
    }

    function renderStrategyControls(pane, stratName, br) {
        const mode = (br.getRunMode && br.getRunMode(stratName)) || 'backtest';
        const isReplayActive = Boolean(root.TVBarReplay?.isActive?.()), accId = getInspectedAccountId(), isTemp = accId.startsWith('paper_temp_'), chartStudy = findChartStudy(stratName);
        const srcMode = mode === 'backtest' ? ((isTemp && root.TVTempPaper?.getActiveView?.(accId)?.signalSource) || br.getSignalSource?.(stratName) || 'headless') : 'tv_chart';
        const isDarkTheme = Boolean(root.TVStrategyPanelUI?.isDark?.()), cfgNow = root.TVIndicatorStrategyStore?.getConfigSync?.(accId) || null, runner = root.TVIndicatorStrategyRunner;
        let curSym = '', curRes = '';
        try { const ch = root.tvWidget?.activeChart?.(); curSym = ch?.symbol?.() || ''; curRes = ch?.resolution?.() || ''; } catch (_) {}
        const feedNow = runner?.getCurrentFeedMeta?.(curSym) || { broker: '', server: '' };
        const comboOk = (!cfgNow || !runner?.checkStrategyCombo)
            ? true
            : runner.checkStrategyCombo(cfgNow, { indicatorName: stratName, symbol: curSym, resolution: curRes, broker: feedNow.broker, server: feedNow.server });
        const boundLbl = [cfgNow?.boundSymbol, cfgNow?.boundRes, cfgNow?.boundServer].filter(Boolean).join(' · ');
        const spui = root.TVStrategyPanelUI, bufNow = br.getBuffer?.(stratName), ledgers = root.TVStrategySnapshotStore?.getAccountLedgersSync?.(accId.startsWith('paper_temp_') ? accId : (bufNow?.tempAccountId || accId), mode) || { hl: null, tv: null };
        spui?.injectStyles?.();
        const topWrap = document.createElement('div');
        topWrap.className = `tvsp-root${isDarkTheme ? ' is-dark' : ''}`;
        topWrap.style.marginBottom = '8px';
        const sessNow = root.TVLiveSession?.getSession?.(stratName) || null;
        const sessionStartLabel = (sessNow && sessNow.startedAtMs > 0) ? (root.TVLiveSession?.formatStartLabel?.(sessNow.startedAtMs) || '') : '';
        topWrap.innerHTML = spui?.renderTopBarHtml
            ? spui.renderTopBarHtml({ runMode: mode, srcMode: mode === 'backtest' ? srcMode : 'tv_chart', tvSignalCount: (bufNow?.chartSignals || []).length, historyPolicy: root.TVLiveSession?.getHistoryPolicy?.(stratName, mode) || 'fresh', sessionStartLabel, awaitingReplayCut: Boolean(sessNow?.awaitingReplayCut), isTvOnly: mode !== 'backtest' || srcMode === 'tv_chart', chartStudy, isReplayActive, comboOk, boundLbl, isTemp, hlMeta: ledgers.hl, tvMeta: ledgers.tv, parity: bufNow?.lastParity || null, curSym: br.resolveDisplayCurrency?.(stratName, bufNow?.tempAccountId || accId) === 'INR' ? '₹' : '$', isRunning: Boolean(bufNow?.cachedBusy) })
            : '';
        const bodyWrap = document.createElement('div');
        pane.innerHTML = '';
        pane.appendChild(topWrap);
        pane.appendChild(bodyWrap);
        if (root.TVStrategySettings?.render) root.TVStrategySettings.render(bodyWrap, br, stratName);

        const modeBar = topWrap;
        modeBar.querySelectorAll('[data-rm]').forEach((b) => {
            b.onclick = async () => {
                const next = b.getAttribute('data-rm');
                if (root.TVPaperModeScopes?.switchStrategyMode) await root.TVPaperModeScopes.switchStrategyMode(stratName, bufNow?.tempAccountId || accId, next);
                else { await br.setRunMode?.(stratName, next); root.TVTempPaper?.switchStrategyModeView?.(bufNow?.tempAccountId || accId, next); }
                syncModeBadge(stratName); renderPane(stratName);
            };
        });
        modeBar.querySelectorAll('[data-src]').forEach((b) => {
            b.onclick = (e) => {
                if (e?.target?.closest?.('[data-lcard-act]')) return;
                const nextSrc = b.getAttribute('data-src'), aidNow = accId.startsWith('paper_temp_') ? accId : (bufNow?.tempAccountId || accId);
                if (nextSrc === srcMode) return;
                modeBar.querySelectorAll('[data-src]').forEach((el) => el.classList.toggle('is-act', el.getAttribute('data-src') === nextSrc));
                if (nextSrc === 'tv_chart') root.TVBacktestAutoSync?.unregister?.(stratName);
                const needGrab = nextSrc === 'tv_chart' && !ledgers.tv && !(bufNow?.chartSignals?.length) && Boolean(findChartStudy(stratName));
                root.FyersAPI?.showToast?.(nextSrc === 'tv_chart' ? (needGrab ? 'Switched to TV Chart ledger — grabbing plotted signals…' : 'Switched to TV Chart ledger') : 'Switched to Headless ledger', 'info', 2200);
                setTimeout(async () => {
                    if (root.TVPaperModeScopes?.switchStrategyLedger) await root.TVPaperModeScopes.switchStrategyLedger(stratName, aidNow, nextSrc);
                    else br.setSignalSource?.(stratName, nextSrc);
                    if (needGrab) triggerChartSignalRescan(stratName);
                    scheduleRenderPane(stratName);
                }, 0);
            };
        });
        modeBar.querySelectorAll('[data-lcard-act]').forEach((btn) => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const act = btn.getAttribute('data-lcard-act'), aidNow = accId.startsWith('paper_temp_') ? accId : (bufNow?.tempAccountId || accId), bmAct = root.TVStrategySnapshotStore?.resolveBoundMetaSync?.(aidNow) || null;
                const runTarget = { accountId: aidNow, ...(bmAct?.symbol ? { symbol: bmAct.symbol } : {}), ...(bmAct?.res ? { res: bmAct.res, resolution: bmAct.res } : {}), ...(bmAct?.broker ? { broker: bmAct.broker } : {}) };
                if (act === 'catch-up') { br.setSignalSource?.(stratName, 'headless'); const rCu = await br.runAllCachedForStrategy?.(stratName, { ...runTarget, force: true }); if (rCu?.error || rCu?.syncNote) root.FyersAPI?.showToast?.(rCu.error || rCu.syncNote, (rCu.error || /deep_warmup|modified|offline/.test(rCu.syncState || '')) ? 'warning' : 'success', 3400); }
                else if (act === 'full-rerun') {
                    if (ledgers.hl && root.TVStrategyLifecycle?.confirmModal && !(await root.TVStrategyLifecycle.confirmModal({ title: 'Run Full Rerun (HL)?', body: 'Recomputes all cached bars from scratch and replaces the saved Headless ledger.', confirmLabel: 'Full Rerun' }))) return;
                    br.setSignalSource?.(stratName, 'headless'); await br.runAllCachedForStrategy?.(stratName, { ...runTarget, force: true, forceFull: true, bypassCache: true });
                } else if (act === 'grab-tv') { br.setSignalSource?.(stratName, 'tv_chart'); triggerChartSignalRescan(stratName); }
                else if (act === 'clear-hl' || act === 'clear-tv') {
                    const src = act === 'clear-tv' ? 'tv_chart' : 'headless';
                    await root.TVStrategySnapshotManager?.deleteLedger?.(aidNow, src);
                    if (bufNow) { if (src === 'tv_chart') { bufNow.chartSignals = []; bufNow.chartSeen = new Set(); } else { bufNow.headlessSignals = []; bufNow.headlessActive = false; } if (br.getSignalSource?.(stratName) === src) { bufNow.signals = []; bufNow.seen = new Set(); } }
                    br.recalculate?.(stratName);
                }
                renderPane(stratName);
            };
        });
        modeBar.querySelectorAll('[data-mod-act]').forEach((btn) => {
            btn.onclick = async () => {
                const act = btn.getAttribute('data-mod-act'), aidNow = accId.startsWith('paper_temp_') ? accId : (bufNow?.tempAccountId || accId), bmAct = root.TVStrategySnapshotStore?.resolveBoundMetaSync?.(aidNow) || null;
                if (act === 'freeze') { root.TVStrategySnapshotStore?.updateMetaStatus?.(aidNow, { syncState: 'synced', syncNote: 'Kept frozen by user' }, srcMode); }
                else if (act === 'rerun') { await br.runAllCachedForStrategy?.(stratName, { accountId: aidNow, ...(bmAct?.symbol ? { symbol: bmAct.symbol } : {}), ...(bmAct?.res ? { res: bmAct.res, resolution: bmAct.res } : {}), ...(bmAct?.broker ? { broker: bmAct.broker } : {}), force: true, forceFull: true, bypassCache: true }); }
                renderPane(stratName);
            };
        });
        modeBar.querySelectorAll('[data-hp]').forEach((b) => { b.onclick = async () => { await root.TVLiveSession?.requestHistoryPolicy?.(stratName, b.getAttribute('data-hp'), { accountId: accId, mode }); renderPane(stratName); }; });
        modeBar.querySelector('#tv-pst-pick-start')?.addEventListener('click', () => root.TVLiveSession?.startSelectBarOnChart?.(stratName, mode, () => renderPane(stratName)));
        modeBar.querySelector('#tv-pst-reset-start')?.addEventListener('click', () => { root.TVLiveSession?.startSession?.(stratName, mode, Date.now(), { accountId: accId }); root.TVLiveSession?.syncLiveCatchUp?.(stratName); renderPane(stratName); });
        modeBar.querySelector('#tv-pst-grab-tv')?.addEventListener('click', () => { if (triggerChartSignalRescan(stratName)) root.FyersAPI?.showToast?.('Grabbing plotted TV Chart signals…', 'info', 2000); });
        modeBar.querySelector('#tv-pst-compare-btn')?.addEventListener('click', () => br.openParityAudit?.(stratName));
        const curAccId = () => getInspectedAccountId();
        topWrap.querySelector('#tv-pst-jump-bound')?.addEventListener('click', () => {
            const aid = curAccId();
            if (aid && root.TVStrategyPlotController?.jumpToTarget) root.TVStrategyPlotController.jumpToTarget(aid);
        });
        modeBar.querySelector('#tv-pst-plot-toggle')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            if (!btn || btn.disabled) return;
            const wasPlotted = Boolean(findChartStudy(stratName));
            btn.disabled = true;
            btn.textContent = wasPlotted ? 'Hiding…' : 'Plotting…';
            try {
                const pc = root.TVStrategyPlotController;
                const aid = curAccId();
                const buf = br.getBuffer?.(stratName) || null;
                if (pc?.toggleStudyPlot) {
                    const out = await pc.toggleStudyPlot({ strategyName: stratName, accountId: aid, buf });
                    if (out && !out.skipped) {
                        root.FyersAPI?.showToast?.(out.plotted ? `Plotted "${stratName}" on chart` : `Removed "${stratName}" from chart (data & results kept)`, out.plotted ? 'success' : 'info', 2200);
                    }
                }
            } catch (_) {}
            renderPane(stratName);
        });
        modeBar.querySelector('#tv-pst-start-replay')?.addEventListener('click', () => {
            root.TVBarReplay?.openPanel?.();
        });
        modeBar.querySelector('#tv-pst-save-live')?.addEventListener('click', () => {
            br.saveSandboxAsPaperAccount?.(stratName);
        });
        modeBar.querySelector('#tv-pst-close-test')?.addEventListener('click', async () => {
            const aid = curAccId(), slc = root.TVStrategyLifecycle;
            const out = slc?.removeStrategyFromUi ? await slc.removeStrategyFromUi(stratName, aid) : (root.TVStratTabSession?.cleanupTempStrategy?.(stratName, aid), br.closeStrategy?.(stratName, { skipCleanup: true }), { ok: true });
            if (out && !out.cancelled) { _activeSub = ''; hidePane(); }
        });
    }

    function hidePane() {
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        slot.classList.remove('tv-pst-open');
        const pane = slot.querySelector(`#${PANE_ID}`);
        if (pane) pane.style.display = 'none';
        const bpBody = slot.querySelector('.tv-bp-body');
        if (bpBody) bpBody.style.display = '';
        slot.querySelectorAll('.tv-pst-subtab').forEach((b) => b.classList.remove('is-pst-on'));
        const curNat = root.TVBrokerPanel?.subTabs?.paper;
        if (curNat) {
            slot.querySelectorAll('.tv-bp-subtab:not(.tv-pst-subtab)').forEach((b) => {
                if (b.hasAttribute('data-pst-orig-style')) {
                    b.setAttribute('style', b.getAttribute('data-pst-orig-style') || '');
                    b.removeAttribute('data-pst-orig-style');
                }
                b.classList.toggle('active', b.getAttribute('data-subtab') === curNat);
            });
        }
        if (curNat === 'pnl') setTimeout(injectPnlDiagnostics, 0);
        else bpBody?.querySelector(`#${PNL_DIAG_ID}`)?.remove();
    }

    let _renderTimer = null;
    function syncActiveTabHighlight(slot) {
        if (!slot || !_activeSub) return;
        slot.querySelectorAll('.tv-bp-subtab').forEach((b) => {
            const isPst = b.classList.contains('tv-pst-subtab');
            if (isPst) b.classList.toggle('is-pst-on', b.getAttribute('data-pst') === _activeSub);
            else {
                b.classList.remove('active');
                if (!b.hasAttribute('data-pst-orig-style') && b.getAttribute('style')) {
                    b.setAttribute('data-pst-orig-style', b.getAttribute('style'));
                }
                b.style.background = '';
                b.style.color = '';
            }
        });
    }
    function scheduleRenderPane(stratName) {
        if (_renderTimer) clearTimeout(_renderTimer);
        _renderTimer = setTimeout(() => {
            _renderTimer = null;
            if (_activeSub && stratName) renderPane(stratName);
        }, 60);
    }

    let _rendering = false;
    function renderPane(stratName) {
        if (_rendering) return;
        const slot = document.getElementById('tv-dock-slot-paper');
        const br = root.TVStrategyTesterBridge;
        if (!slot || !br || !_activeSub || !stratName) { hidePane(); return; }
        _rendering = true;
        try {
            injectStyles();
            let pane = slot.querySelector(`#${PANE_ID}`);
            const bpBody = slot.querySelector('.tv-bp-body');
            if (!pane && bpBody && bpBody.parentElement) {
                pane = document.createElement('div');
                pane.id = PANE_ID;
                bpBody.parentElement.insertBefore(pane, bpBody);
            }
            if (!pane) return;
            if (bpBody) bpBody.style.display = 'none';
            slot.classList.add('tv-pst-open');
            pane.style.display = 'block';
            syncActiveTabHighlight(slot);
            // Read strictly from this account's isolated active (mode, src) ledger — zero cross-account/ledger leak!
            const aid = getInspectedAccountId();
            const sim = aid.startsWith('paper_temp_')
                ? (root.TVTempPaper?.getActiveSim?.(aid) ?? null)
                : (root.StrategyEngine?.resultsByStrategy?.get?.(stratName) || null);
            if (_activeSub === 'chains') renderChains(pane, stratName, sim, br);
            else if (_activeSub === 'strategy') renderStrategyControls(pane, stratName, br);
        } finally {
            _rendering = false;
        }
    }

    function syncModeBadge(stratName) {
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        const tabsBar = slot.querySelector('.tv-bp-subtabs');
        if (!tabsBar) return;
        let badge = tabsBar.querySelector('#tv-pst-mode-badge');
        const accId = getInspectedAccountId();
        const mode = (root.TVStrategyTesterBridge?.getRunMode?.(stratName)) || 'backtest';
        const srcNow = mode === 'backtest' ? ((accId.startsWith('paper_temp_') && root.TVTempPaper?.getActiveView?.(accId)?.signalSource) || root.TVStrategyTesterBridge?.getSignalSource?.(stratName) || 'headless') : 'tv_chart';
        root.TVStrategyChrome?.sync?.(slot, stratName, accId, mode, srcNow);
        if (stratName && accId.startsWith('paper_temp_')) {
            if (root.TVPaperModeScopes?.getSavedStratView?.(accId)) root.TVPaperModeScopes?.restoreSavedStratView?.(stratName, accId);
            else if (!root.TVTempPaper?.hasLedgerEntry?.(accId, mode, srcNow)) root.TVStrategySnapshotManager?.ensureHydratedFromSnapshot?.(accId, mode, srcNow);
        }
        root.TVStrategyPanelUI?.ensureProgressMount?.(slot);
        root.TVStrategySnapshotUI?.syncHeaderLedgerPill?.(slot, stratName, srcNow);
        root.TVStrategySettings?.syncPersistentMismatchBar?.(slot, stratName, root.TVStrategyTesterBridge, accId, () => { syncModeBadge(stratName); if (_activeSub) renderPane(stratName); });
        if (!stratName) { badge?.remove(); tabsBar.querySelector('#tv-pst-lock-badge')?.remove(); return; }
        if (!badge) {
            badge = document.createElement('span');
            badge.id = 'tv-pst-mode-badge';
            tabsBar.appendChild(badge);
        }
        badge.className = `tv-pst-mode-badge tv-pst-mb-${mode}`;
        badge.textContent = modeBadgeLabel(mode);
        badge.title = `Paper-only Strategy Run Mode: ${mode.toUpperCase()} — never sends real broker orders (change in Strategy sub-tab)`;
        // Visual Strategy-Only lock badge + disable manual order toolbar buttons on strategy accounts
        const isLocked = Boolean(root.TVIndicatorStrategyRunner?.isStrategyOnlyAccount?.(accId));
        let lockEl = tabsBar.querySelector('#tv-pst-lock-badge');
        if (isLocked) {
            if (!lockEl) {
                lockEl = document.createElement('span');
                lockEl.id = 'tv-pst-lock-badge';
                lockEl.className = 'tv-pst-mode-badge';
                lockEl.style.cssText = 'background:rgba(15,23,42,0.08);color:#334155;border:1px solid rgba(15,23,42,0.18);';
                tabsBar.appendChild(lockEl);
            }
            const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(accId);
            const ss = root.TVStrategySettings;
            const mm = ss?.getTargetMismatchInfo?.(stratName, root.TVStrategyTesterBridge, accId);
            const comboBase = mm?.hasTarget ? `${mm.stratBase}${mm.stratRes ? ` · ${ss.fmtTf(mm.stratRes)}` : ''}` : [cfg?.boundSymbol, cfg?.boundRes].filter(Boolean).join(' · ');
            const srvTag = root.TVStrategySnapshotStore?.shortBrokerDisplay ? root.TVStrategySnapshotStore.shortBrokerDisplay(cfg?.boundServer || root.TVStrategySnapshotStore.getMetaSync?.(accId)?.broker || mm?.stratServer || '') : '';
            const combo = [comboBase, srvTag].filter(Boolean).join(' · ');
            lockEl.textContent = mm?.isMismatch ? `⚠ ${combo} ≠ Chart` : (combo ? `🔒 ${combo}` : '🔒 Strategy-Only');
            lockEl.style.cssText = mm?.isMismatch ? 'background:rgba(245,158,11,0.16);color:#92400e;border:1px solid rgba(217,119,6,0.45);' : 'background:rgba(15,23,42,0.08);color:#334155;border:1px solid rgba(15,23,42,0.18);';
            lockEl.title = mm?.isMismatch ? `Chart ≠ Strategy Data (${mm.reasons.join('+')}) — Strategy: ${mm.stratLabel} | Chart: ${mm.chartLabel}` : `Manual orders blocked on this Paper account${combo ? ` · Locked to ${combo}` : ''}`;
        } else if (lockEl) {
            lockEl.remove();
        }
        slot.querySelectorAll('.tv-bp-new-order, .tv-bp-fund-btn, .tv-bp-fund-add, .tv-bp-fund-sub, .tv-bp-paper-dep-in, .tv-bp-paper-clean, .tv-bp-confirm-arm').forEach((btn) => {
            const isCleanOrExit = btn.classList.contains('tv-bp-paper-clean') || btn.classList.contains('tv-bp-confirm-arm') || /new|add|sub|clean|exit/i.test(btn.textContent || '');
            if (!isCleanOrExit && btn.tagName !== 'INPUT') return;
            if (isLocked) {
                btn.disabled = true;
                btn.style.opacity = '0.45';
                btn.style.cursor = 'not-allowed';
                btn.title = 'Manual orders are blocked on Strategy-Only Paper accounts';
            } else {
                btn.disabled = false;
                btn.style.opacity = '';
                btn.style.cursor = '';
            }
        });
    }

    let _lastStratName = '';
    function wireSlotDelegation(slot) {
        if (!slot || slot._tvPstDelegated) return;
        slot._tvPstDelegated = true;
        const handlePstClick = (e, btn) => {
            e.stopPropagation();
            const next = btn.getAttribute('data-pst');
            if (!next || !SUB_IDS.includes(next)) return;
            _activeSub = next;
            const sn = resolveStrategyForAccount(getInspectedAccountId());
            if (sn) root.TVStratTabSession?.patchTabStrategy?.({ strategyName: sn, activeSub: next, dockOpen: true });
            renderPane(sn);
        };
        const dismissIfNative = (e) => {
            const pstBtn = e.target?.closest?.('.tv-pst-subtab');
            if (pstBtn && slot.contains(pstBtn)) {
                return pstBtn;
            }
            const natBtn = e.target?.closest?.('.tv-bp-subtab:not(.tv-pst-subtab), .tv-bp-mob-qtab, .tv-bp-paper-inspect-acc');
            if (natBtn && slot.contains(natBtn) && _activeSub) {
                const natSub = natBtn.getAttribute?.('data-subtab');
                if (natSub) root.TVStratTabSession?.patchTabStrategy?.({ activeSub: natSub });
                _activeSub = '';
                hidePane();
            }
            return null;
        };
        // Capture phase runs BEFORE broker_panel.js replaces .tv-bp-subbar and detaches e.target
        slot.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            const pstBtn = dismissIfNative(e);
            if (pstBtn) e.stopPropagation();
        }, true);
        slot.addEventListener('click', (e) => {
            const pstBtn = dismissIfNative(e);
            if (pstBtn) handlePstClick(e, pstBtn);
        }, true);
    }

    function injectSubTabs() {
        if (typeof document === 'undefined') return false;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return false;
        return runMuted(slot, () => {
        wireSlotDelegation(slot);
        const tabsBar = slot.querySelector('.tv-bp-subtabs');
        if (!tabsBar) return false;
        const curAcc = getInspectedAccountId();
        if (_lastAccountId && curAcc !== _lastAccountId) { _activeSub = ''; hidePane(); }
        _lastAccountId = curAcc;
        const stratName = resolveStrategyForAccount(curAcc);
        const existing = tabsBar.querySelectorAll('.tv-pst-subtab');
        if (!stratName) {
            existing.forEach((e) => e.remove());
            syncModeBadge('');
            _lastStratName = '';
            if (_activeSub) { _activeSub = ''; hidePane(); }
            return false;
        }
        injectStyles();
        if (existing.length === 0) {
            const defs = [
                { id: 'chains', label: 'Chains' },
                { id: 'strategy', label: 'Strategy' },
            ];
            defs.forEach((d) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tv-bp-subtab tv-pst-subtab';
                btn.setAttribute('data-pst', d.id);
                btn.textContent = d.label;
                tabsBar.appendChild(btn);
            });
        }
        syncModeBadge(stratName);
        if (!_activeSub) {
            const bpBody = slot.querySelector('.tv-bp-body');
            const pane = slot.querySelector(`#${PANE_ID}`);
            if ((pane && pane.style.display !== 'none') || (bpBody && bpBody.style.display === 'none')) hidePane();
        } else {
            syncActiveTabHighlight(slot);
        }
        injectPnlDiagnostics();
        if (_activeSub && (_lastStratName !== stratName || !slot.querySelector(`#${PANE_ID}`))) {
            _lastStratName = stratName;
            renderPane(stratName);
        } else {
            _lastStratName = stratName;
        }
        return true;
        });
    }

    let _inObserver = false;
    function runMuted(slot, fn) {
        if (_inObserver) return fn();
        _inObserver = true;
        if (_observer && typeof _observer.disconnect === 'function') _observer.disconnect();
        try { return fn(); }
        finally {
            _inObserver = false;
            if (_observer && slot && typeof _observer.observe === 'function') {
                if (typeof _observer.takeRecords === 'function') _observer.takeRecords();
                _observer.observe(slot, { childList: true, subtree: true });
            }
        }
    }
    function watchSlot() {
        if (_observer || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        _observer = new MutationObserver(() => {
            if (_inObserver) return;
            runMuted(slot, () => {
                if (!slot.querySelector('.tv-pst-subtab')) injectSubTabs();
                else if (!_activeSub) {
                    const pane = slot.querySelector(`#${PANE_ID}`);
                    const bpBody = slot.querySelector('.tv-bp-body');
                    if ((pane && pane.style.display !== 'none') || (bpBody && bpBody.style.display === 'none')) hidePane();
                    else if (root.TVBrokerPanel?.subTabs?.paper === 'pnl' && !slot.querySelector(`#${PNL_DIAG_ID}`)) injectPnlDiagnostics();
                }
            });
        });
        _observer.observe(slot, { childList: true, subtree: true });
    }

    function init() {
        if (_wired || typeof document === 'undefined') return;
        _wired = true;
        injectStyles();
        injectSubTabs();
        watchSlot();
        root.addEventListener('tv_paper_state_updated', () => { if (!_rendering) { watchSlot(); injectSubTabs(); } });
        root.addEventListener('tv_paper_account_inspected', () => { _activeSub = ''; hidePane(); injectSubTabs(); });
        root.addEventListener('tv_bottom_dock_tab_changed', () => { if (!_rendering) { watchSlot(); injectSubTabs(); } });
        root.addEventListener('tv_strategy_chart_ctx_changed', () => { const nm = resolveStrategyForAccount(getInspectedAccountId()); if (nm) syncModeBadge(nm); if (_activeSub && nm) scheduleRenderPane(nm); });
        root.addEventListener('tv_bp_date_filter_changed', () => {
            _chainsPage = 1; _cmpPage = 1;
            if (_activeSub === 'chains') scheduleRenderPane(resolveStrategyForAccount(getInspectedAccountId()));
        });
        root.addEventListener('strategy_performance_updated', (ev) => {
            const curNm = resolveStrategyForAccount(getInspectedAccountId());
            if (!curNm || (ev?.detail?.strategyName && ev.detail.strategyName !== curNm)) return;
            if (_activeSub) scheduleRenderPane(curNm); else injectPnlDiagnostics();
        });
        root.addEventListener('tv_snapshot_meta_updated', () => { if (_activeSub) scheduleRenderPane(resolveStrategyForAccount(getInspectedAccountId())); });
        root.addEventListener('tv_live_session_changed', () => { if (_activeSub) scheduleRenderPane(resolveStrategyForAccount(getInspectedAccountId())); });
        root.addEventListener('tv_chain_overlay_toggled', (ev) => { const on = Boolean(ev?.detail?.enabled ?? root.TVChainOverlay?.isEnabled?.()), b = document.querySelector('#tv-dock-slot-paper [data-pst-act="toggle-ov"]'); if (b) { b.classList.toggle('active', on); b.textContent = `Overlay: ${on ? 'ON' : 'OFF'}`; } });
        setTimeout(() => { watchSlot(); injectSubTabs(); }, 1200);
    }

    const api = {
        isUnifiedMode: () => true,
        openSubTab: (sub, opts = {}) => {
            const allowOpen = !opts || !opts.silent || Boolean(root.TVBottomDock?.isOpen);
            if (sub === 'analytics') {
                _activeSub = '';
                if (allowOpen) root.TVBottomDock?.openTab?.('paper');
                if (root.TVBrokerPanel) { root.TVBrokerPanel.subTabs.paper = 'pnl'; root.TVBrokerPanel.renderOrPatch?.('paper', true); }
                hidePane();
                setTimeout(injectPnlDiagnostics, 80);
                return;
            }
            if (!SUB_IDS.includes(sub)) return;
            _activeSub = sub;
            _lastAccountId = getInspectedAccountId();
            if (allowOpen) root.TVBottomDock?.openTab?.('paper');
            injectSubTabs();
            const snNow = resolveStrategyForAccount(_lastAccountId);
            if (snNow) renderPane(snNow);
            setTimeout(() => { _lastAccountId = getInspectedAccountId(); if (_activeSub === sub) { injectSubTabs(); renderPane(resolveStrategyForAccount(_lastAccountId)); } }, 60);
        },
        injectPnlDiagnostics,
        resolveStrategyForAccount,
        injectSubTabs,
        hidePane,
        init,
    };
    if (root) root.TVPaperStrategyTabs = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
