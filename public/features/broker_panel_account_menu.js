/**
 * Rich, Minimal & Scalable Broker Account Picker (`window.TVBrokerAccountMenu`)
 * -----------------------------------------------------------------------------
 * Replaces the raw native `<select class="tv-bp-select">` in `broker_panel.js`
 * with a clean hairline trigger button + searchable popover showing:
 *   - Live status dot, Account Name, Equity/Balance (tabular-nums)
 *   - Running Position (`3P`) & Pending Order (`2O`) badges + live P&L
 *   - Filter pills: All / Running / Ready / Locked (scales to 100+ accounts)
 *   - Smart order: Active -> Running (pos/ord) -> Ready -> Locked
 *   - Keyboard nav (↑/↓, Enter, Esc) + Strategy badge if attached
 * Keeps the original hidden `<select>` in sync so all existing handlers work.
 */
(function (root) {
    'use strict';

    const POP_ID = 'tv-bp-acc-menu-pop';
    const STYLE_ID = 'tv-bp-acc-menu-style';
    let _activePop = null;
    let _activeTrigger = null;
    let _activeFilter = 'all'; // 'all' | 'running' | 'ready' | 'locked'
    let _activeQuery = '';

    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtMoney(v, sym = '$') {
        const n = Number(v);
        if (!Number.isFinite(n)) return '';
        const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
        return `${n < 0 ? '-' : ''}${sym}${abs}`;
    }

    function isDarkTheme() {
        try {
            if (root.TradeUIInstance && typeof root.TradeUIInstance.getTheme === 'function') {
                return Boolean(root.TradeUIInstance.getTheme().isDark);
            }
            return String(root.tvWidget?.getTheme?.() || '').toLowerCase() === 'dark'
                || (typeof document !== 'undefined' && document.documentElement.classList.contains('theme-dark'));
        } catch (_) { return false; }
    }

    function ensureStyle() {
        if (typeof document === 'undefined' || !document.head) return;
        const dark = isDarkTheme();
        const bg = dark ? '#181b22' : '#ffffff';
        const sub = dark ? '#1f242e' : '#f6f8fc';
        const hover = dark ? 'rgba(255,255,255,0.06)' : '#f0f4ff';
        const bd = dark ? 'rgba(255,255,255,0.11)' : '#e2e8f0';
        const fg = dark ? '#e5e7eb' : '#0f172a';
        const mut = dark ? '#94a3b8' : '#64748b';
        const pri = '#2962ff';
        const css = `
            .tv-bam-trig {
                display: inline-flex; align-items: center; gap: 6px;
                height: 26px; padding: 0 6px 0 2px; border: none; background: transparent;
                color: ${fg}; font-size: 12px; font-weight: 600; cursor: pointer;
                max-width: min(320px, 52vw); min-width: 0; border-radius: 5px;
                transition: background-color 80ms ease;
            }
            .tv-bam-trig:hover { background: ${hover}; }
            .tv-bam-trig:focus-visible { outline: 2px solid ${pri}; outline-offset: 1px; }
            .tv-bam-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .tv-bam-eq { font-variant-numeric: tabular-nums; color: ${mut}; font-size: 11px; font-weight: 600; flex-shrink: 0; }
            .tv-bam-pill {
                display: inline-flex; align-items: center; height: 16px; padding: 0 5px;
                border-radius: 999px; font-size: 9.5px; font-weight: 700; flex-shrink: 0;
                font-variant-numeric: tabular-nums; letter-spacing: 0.01em; white-space: nowrap;
            }
            .tv-bam-pill-pos { background: rgba(41,98,255,0.14); color: #2962ff; }
            .tv-bam-pill-ord { background: rgba(245,158,11,0.16); color: #d97706; }
            .tv-bam-pill-act { background: #2962ff; color: #fff; }
            .tv-bam-pill-lock { background: rgba(100,116,139,0.14); color: ${mut}; }
            .tv-bam-pill-strat { background: rgba(124,58,237,0.14); color: #7c3aed; }
            .tv-bam-chev { font-size: 9px; color: ${mut}; flex-shrink: 0; }
            #${POP_ID} {
                position: fixed; z-index: 100030; width: min(440px, 95vw);
                max-height: min(460px, 72vh); display: flex; flex-direction: column;
                background: ${bg}; color: ${fg}; border: 1px solid ${bd};
                border-radius: 11px; overflow: hidden;
                box-shadow: 0 18px 46px rgba(15,23,42,${dark ? '0.55' : '0.18'}), 0 2px 8px rgba(15,23,42,0.08);
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            .tv-bam-hd { padding: 8px 9px 7px; border-bottom: 1px solid ${bd}; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
            .tv-bam-search {
                width: 100%; box-sizing: border-box; height: 28px; padding: 0 9px;
                border-radius: 7px; border: 1px solid ${bd}; background: ${sub}; color: ${fg};
                font-size: 11.5px; outline: none;
            }
            .tv-bam-search:focus { border-color: ${pri}; background: ${bg}; box-shadow: 0 0 0 3px rgba(41,98,255,0.14); }
            .tv-bam-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
            .tv-bam-tab {
                height: 21px; padding: 0 8px; border-radius: 999px; border: 1px solid ${bd};
                background: transparent; color: ${mut}; font-size: 10px; font-weight: 700;
                cursor: pointer; transition: all 80ms ease; white-space: nowrap;
            }
            .tv-bam-tab:hover { background: ${hover}; color: ${fg}; }
            .tv-bam-tab.is-on { background: ${pri}; border-color: ${pri}; color: #fff; }
            .tv-bam-list { overflow-y: auto; overflow-x: hidden; padding: 5px; flex: 1 1 auto; scrollbar-width: thin; }
            .tv-bam-row {
                display: flex; flex-direction: column; gap: 2px; padding: 7px 8px;
                margin-bottom: 3px; border-radius: 7px; border: 1px solid transparent;
                cursor: pointer; transition: background-color 80ms ease, border-color 80ms ease, transform 70ms ease;
            }
            .tv-bam-row:hover, .tv-bam-row.is-kbd { background: ${hover}; border-color: rgba(41,98,255,0.28); }
            .tv-bam-row:active { transform: scale(0.992); }
            .tv-bam-row.is-sel { background: ${dark ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0.08)'}; border-color: rgba(41,98,255,0.45); box-shadow: inset 3px 0 0 ${pri}; }
            .tv-bam-row.is-lock { opacity: 0.68; }
            .tv-bam-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
            .tv-bam-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
            .tv-bam-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
            .tv-bam-rn { font-size: 12px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .tv-bam-req { font-size: 11.5px; font-weight: 700; font-variant-numeric: tabular-nums; flex-shrink: 0; }
            .tv-bam-sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10.5px; color: ${mut}; padding-left: 13px; }
            .tv-bam-badges { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
            .tv-bam-acts { display:inline-flex; align-items:center; gap:3px; margin-left:4px; }
            .tv-bam-qa { height:18px; padding:0 5px; border-radius:4px; border:1px solid ${bd}; background:${bg}; color:${mut}; font-size:9.5px; font-weight:700; cursor:pointer; line-height:1; }
            .tv-bam-qa:hover { color:${fg}; border-color:${pri}; }
            .tv-bam-qa.dan:hover { color:#dc2626; border-color:rgba(220,38,38,0.5); }
            .tv-bam-ft { padding:6px 8px; border-top:1px solid ${bd}; display:flex; align-items:center; justify-content:space-between; gap:6px; flex-shrink:0; background:${sub}; }
            .tv-bam-empty { padding: 18px 8px; text-align: center; font-size: 11px; color: ${mut}; }
            .tv-bp-hdr-bar { flex-wrap: nowrap !important; gap: 8px !important; align-items: center !important; overflow-x: auto !important; scrollbar-width: none !important; }
            .tv-bp-hdr-bar::-webkit-scrollbar { display: none !important; }
            .tv-bp-toolbar { flex-wrap: nowrap !important; gap: 4px !important; overflow: visible !important; flex-shrink: 0 !important; }
            .tv-bp-kpis { flex-wrap: nowrap !important; gap: 10px !important; overflow: hidden !important; flex: 0 1 auto !important; }
            .tv-bp-kpi { flex-shrink: 0 !important; }
            .tv-bp-kpi:nth-child(n+6) { display: none !important; }
            .tv-bp-exit-paper-btn { border: 1px solid rgba(245,158,11,0.55) !important; background: rgba(245,158,11,0.10) !important; color: ${dark ? '#fbbf24' : '#b45309'} !important; font-weight: 700 !important; transition: all 90ms ease !important; }
            .tv-bp-exit-paper-btn:hover { background: rgba(242,54,69,0.14) !important; border-color: rgba(242,54,69,0.55) !important; color: #f23645 !important; }
            .tv-bp-subtabs-row { flex-wrap: wrap !important; row-gap: 4px !important; }
            .tv-bp-paper-other-banner { flex-wrap: wrap !important; row-gap: 4px !important; }
            .tv-bp-btn { height: 26px !important; padding: 0 7px !important; font-size: 11px !important; white-space: nowrap !important; }
            .tv-bp-fund-grp .tv-bp-paper-dep-in { width: 54px !important; height: 24px !important; }
            .tv-dock-tab-btn.is-offline { --tv-dock-tab-accent: #f23645 !important; background: rgba(242,54,69,0.08) !important; border-color: rgba(242,54,69,0.42) !important; }
            .tv-dock-tab-btn.is-offline .tv-dock-tab-title { opacity: 0.78; }
            .tv-dock-tab-btn.is-degraded { --tv-dock-tab-accent: #d97706 !important; background: rgba(245,158,11,0.08) !important; border-color: rgba(245,158,11,0.42) !important; }
            .tv-dock-tab-btn.is-algo-off { --tv-dock-tab-accent: #f23645 !important; border-color: rgba(242,54,69,0.42) !important; }
            .tv-dock-tab-btn.is-inspecting { border-style: dashed !important; border-color: rgba(41,98,255,0.55) !important; }
            .tv-dock-tab-btn::before { content: ''; width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; display: none; }
            .tv-dock-tab-btn[data-dock-tab="mt5"]::before, .tv-dock-tab-btn[data-dock-tab="fyers"]::before { display: inline-block; background: #089981; }
            .tv-dock-tab-btn.is-offline::before, .tv-dock-tab-btn.is-algo-off::before { background: #f23645 !important; }
            .tv-dock-tab-btn.is-degraded::before { background: #f59e0b !important; }
            .tv-dock-tab-btn.is-paper-active::before { display: inline-block; background: #7c3aed; }
        `;
        let st = document.getElementById(STYLE_ID);
        if (!st) {
            st = document.createElement('style');
            st.id = STYLE_ID;
            document.head.appendChild(st);
        }
        if (st.textContent !== css) st.textContent = css;
    }

    function buildItems(brokerKey, snap) {
        const rawAccounts = (snap && Array.isArray(snap.accounts)) ? snap.accounts : [];
        const unifiedStrats = new Set();
        for (const a of rawAccounts) {
            if (a && String(a.id || '').startsWith('paper_temp_strat_') && a.strategyName) {
                unifiedStrats.add(String(a.strategyName).trim().toLowerCase());
            }
        }
        // Hide obsolete plain `paper_temp_*` duplicate whenever a unified strategy account exists for the same strategy
        const accounts = brokerKey === 'paper'
            ? rawAccounts.filter((a) => {
                if (!a) return false;
                const id = String(a.id || '');
                if (id.startsWith('paper_temp_') && !id.startsWith('paper_temp_strat_') && !id.startsWith('paper_temp_hl_') && !id.startsWith('paper_temp_tv_')) {
                    const nm = String(a.strategyName || '').trim().toLowerCase();
                    if (nm && unifiedStrats.has(nm)) return false;
                }
                return true;
            })
            : rawAccounts;
        const targetId = snap && snap.targetAccount ? String(snap.targetAccount.id || snap.targetAccount.fy_id || '') : '';
        const sym = (snap && snap.currencySym) || '$';
        const items = accounts.map((a) => {
            const id = String(a.id || a.fyId || a.fy_id || '');
            const isActive = id === String(snap.activeAccountId || '');
            const isSelected = id === targetId;
            const rawName = brokerKey === 'fyers'
                ? (a.displayName || a.name || a.fyId || a.fy_id || 'Fyers')
                : (a.nickname || a.name || a.broker || a.fy_id || `MT5 #${a.login || id}`);
            const subParts = [];
            if (brokerKey === 'paper') {
                if (a.currency) subParts.push(String(a.currency).toUpperCase());
                if (a.boundServer) subParts.push(String(a.boundServer));
                if (a.replayPermission === 'replay_dedicated' || a.replayPermission === 'replay_only') subParts.push('Replay Only');
                else if (root.TVPaperModeScopes?.hasBacktestLedger?.(a, root.PaperTrading) || a.replayPermission === 'all_isolated') subParts.push('3 Ledgers');
                else if (a.replayPermission === 'both_isolated') subParts.push('Live + Replay');
            } else if (brokerKey === 'mt5') {
                if (a.server) subParts.push(a.server);
                if (a.login) subParts.push(`#${a.login}`);
            } else if (a.fyId || a.fy_id) {
                subParts.push(String(a.fyId || a.fy_id));
            }
            const posCnt = brokerKey === 'paper' && a.totalAllPos != null
                ? Number(a.totalAllPos)
                : (Array.isArray(a.positions) ? a.positions.length : (brokerKey === 'fyers' && isActive ? (snap.positions || []).length : 0));
            const ordCnt = brokerKey === 'paper' && a.totalAllOrd != null
                ? Number(a.totalAllOrd)
                : (Array.isArray(a.orders) ? a.orders.length : (brokerKey === 'fyers' && isActive ? (snap.orders || []).length : 0));
            let eq = NaN;
            if (brokerKey === 'mt5' && root.TVBrokerPanel && typeof root.TVBrokerPanel.getMt5AccountMetrics === 'function') {
                eq = root.TVBrokerPanel.getMt5AccountMetrics(a).equity;
            } else if (brokerKey === 'fyers') {
                eq = (isActive && snap.funds) ? Number(snap.equity) : NaN;
            } else {
                eq = Number(a.equity != null ? a.equity : a.balance);
            }
            const paperElig = (brokerKey === 'paper' && root.PaperTrading && typeof root.PaperTrading.isAccountEligibleForChart === 'function')
                ? root.PaperTrading.isAccountEligibleForChart(id)
                : { ok: true, reason: '' };
            const locked = !paperElig.ok;
            const online = brokerKey === 'mt5' ? (a.connected !== false && a.is_connected !== false) : (brokerKey === 'fyers' ? Boolean(snap.connected || isActive) : true);
            const stratCfg = (brokerKey === 'paper' && root.TVIndicatorStrategy && typeof root.TVIndicatorStrategy.getConfigSync === 'function')
                ? root.TVIndicatorStrategy.getConfigSync(id)
                : null;
            const stratName = brokerKey === 'paper'
                ? String((root.TVPaperStrategyTabs?.resolveStrategyForAccount?.(id)) || (stratCfg && stratCfg.indicatorName) || a.strategyName || '').trim()
                : '';
            const hasStrategy = Boolean(stratName);
            const plotEntry = hasStrategy ? (root.TVStrategyPlotController?.getEntry?.(id) || null) : null;
            const isTempAcc = Boolean(a.ephemeral || id.startsWith('paper_temp_'));
            const stStore = root.TVStrategySnapshotStore;
            const isPersistentStrat = Boolean(a.persistentSandbox || stStore?.isPersistentSandboxId?.(id));
            const ledgers = isPersistentStrat && stStore?.getAccountLedgersSync ? stStore.getAccountLedgersSync(id) : { hl: null, tv: null };
            const hasHl = Boolean(a.hasHlLedger || ledgers.hl);
            const hasTv = Boolean(a.hasTvLedger || ledgers.tv);
            const srcKind = hasHl && hasTv ? 'hl_tv' : (hasTv ? 'tv_chart' : (hasHl ? 'headless' : String(a.signalSource || stStore?.parseSourceFromAccountId?.(id) || '')));
            const totalSz = (Number(ledgers.hl?.sizeBytes || 0) + Number(ledgers.tv?.sizeBytes || 0)) || Number(a.snapshotSizeBytes || 0);
            const srvTag = isPersistentStrat && stStore?.shortBrokerDisplay ? stStore.shortBrokerDisplay(a.boundBrokerLabel || a.boundServer || ledgers.hl?.broker || ledgers.tv?.broker || '') : '';
            if (srvTag && !subParts.some((x) => String(x).toLowerCase() === srvTag.toLowerCase())) subParts.push(srvTag);
            if (isPersistentStrat && totalSz > 0 && stStore?.formatBytes) subParts.push(stStore.formatBytes(totalSz));
            const dotColor = locked ? '#94a3b8' : (!online ? '#f23645' : (posCnt > 0 || ordCnt > 0 ? '#2962ff' : '#089981'));
            const searchBlob = `${rawName} ${subParts.join(' ')} ${stratName} ${srcKind} ${id}`.toLowerCase();
            const bamd = root.TVBrokerAccountMenuDetails;
            const accCur = String(a.currency || (brokerKey === 'fyers' ? 'INR' : 'USD')).toUpperCase();
            const rowCurSym = bamd?.resolveCurrencySym ? bamd.resolveCurrencySym(accCur, sym) : (accCur === 'INR' ? '₹' : sym);
            const breakdown = (brokerKey === 'paper' && bamd?.buildPaperBreakdown) ? bamd.buildPaperBreakdown(a, root.PaperTrading, stStore, root.TVTempPaper) : null;
            return {
                id, name: rawName, sub: subParts.join(' · ') || brokerKey.toUpperCase(),
                currency: breakdown?.currency || accCur,
                eq, eqText: fmtMoney(eq, breakdown?.curSym || rowCurSym), posCnt, ordCnt,
                isActive, isSelected, locked, lockReason: paperElig.reason || '',
                online, hasStrategy, stratName, isTempAcc, isPersistentStrat, srcKind, breakdown,
                isPlotted: Boolean(plotEntry?.plotEnabled),
                dotColor, searchBlob,
            };
        });
        items.sort((a, b) => {
            if (a.isPersistentStrat !== b.isPersistentStrat) return a.isPersistentStrat ? 1 : -1;
            if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
            if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
            const aRun = (a.posCnt > 0 || a.ordCnt > 0) ? 1 : 0;
            const bRun = (b.posCnt > 0 || b.ordCnt > 0) ? 1 : 0;
            if (aRun !== bRun) return bRun - aRun;
            if (a.posCnt !== b.posCnt) return b.posCnt - a.posCnt;
            if (a.ordCnt !== b.ordCnt) return b.ordCnt - a.ordCnt;
            if (a.locked !== b.locked) return a.locked ? 1 : -1;
            return a.name.localeCompare(b.name);
        });
        return items;
    }

    function filterItems(items, filter, query) {
        const q = String(query || '').trim().toLowerCase();
        return items.filter((it) => {
            if (filter === 'running' && !(it.posCnt > 0 || it.ordCnt > 0)) return false;
            if (filter === 'ready' && it.locked) return false;
            if (filter === 'locked' && !it.locked) return false;
            if (q && !it.searchBlob.includes(q)) return false;
            return true;
        });
    }

    function closePopover() {
        if (_activePop && _activePop.parentNode) _activePop.remove();
        _activePop = null;
        _activeTrigger = null;
    }

    function positionPopover(pop, trig) {
        if (!pop || !trig || typeof window === 'undefined') return;
        const r = trig.getBoundingClientRect();
        const vh = window.innerHeight || 800;
        const vw = window.innerWidth || 1200;
        const left = Math.max(8, Math.min(r.left, vw - Math.min(440, vw - 16) - 8));
        pop.style.left = `${left}px`;
        if (r.top > vh * 0.42) {
            pop.style.bottom = `${Math.max(8, vh - r.top + 6)}px`;
            pop.style.top = 'auto';
        } else {
            pop.style.top = `${Math.min(vh - 120, r.bottom + 6)}px`;
            pop.style.bottom = 'auto';
        }
    }

    function openPopover(brokerKey, snap, sel, trig) {
        ensureStyle();
        if (_activePop && _activeTrigger === trig) { closePopover(); return; }
        closePopover();
        const items = buildItems(brokerKey, snap);
        const cbNow = getChartBrokerKey();
        const isChartMatch = !cbNow || cbNow === brokerKey;
        const cntAll = items.length;
        const cntRun = items.filter((x) => x.posCnt > 0 || x.ordCnt > 0).length;
        const cntReady = items.filter((x) => !x.locked).length;
        const cntLock = items.filter((x) => x.locked).length;

        const pop = document.createElement('div');
        pop.id = POP_ID;
        pop.setAttribute('role', 'listbox');
        const showTabs = brokerKey === 'paper' || cntLock > 0 || cntRun > 0;
        pop.innerHTML = `
            <div class="tv-bam-hd">
                <input class="tv-bam-search" type="text" placeholder="Search ${cntAll} ${brokerKey.toUpperCase()} account${cntAll === 1 ? '' : 's'}…" value="${esc(_activeQuery)}">
                ${showTabs ? `<div class="tv-bam-tabs">
                    <button type="button" class="tv-bam-tab${_activeFilter === 'all' ? ' is-on' : ''}" data-f="all">All (${cntAll})</button>
                    <button type="button" class="tv-bam-tab${_activeFilter === 'running' ? ' is-on' : ''}" data-f="running">Running (${cntRun})</button>
                    ${cntLock > 0 ? `<button type="button" class="tv-bam-tab${_activeFilter === 'ready' ? ' is-on' : ''}" data-f="ready">Ready (${cntReady})</button>
                    <button type="button" class="tv-bam-tab${_activeFilter === 'locked' ? ' is-on' : ''}" data-f="locked">Locked (${cntLock})</button>` : ''}
                </div>` : ''}
            </div>
            <div class="tv-bam-list"></div>
            ${brokerKey === 'paper' ? `<div class="tv-bam-ft">${(() => { const bamd = root.TVBrokerAccountMenuDetails; const tot = root.TVStrategySnapshotStore?.getTotalSizeBytes?.() || 0; const f = root.TVStrategySnapshotStore?.formatBytes; return bamd?.renderFooterSummaryHtml ? bamd.renderFooterSummaryHtml(items, tot, f) : `<span style="font-size:10px;color:var(--tv-bam-mut,#64748b);">${tot > 0 ? `Saved snapshots: ${f(tot)}` : 'Paper Simulator'}</span>`; })()}<button type="button" class="tv-bam-qa tv-bam-launch" style="height:22px;padding:0 8px;color:#2563eb;border-color:rgba(37,99,235,0.4);flex-shrink:0;">+ Test Strategy</button></div>` : ''}
        `;
        document.body.appendChild(pop);
        _activePop = pop;
        _activeTrigger = trig;
        positionPopover(pop, trig);

        const listEl = pop.querySelector('.tv-bam-list');
        const searchEl = pop.querySelector('.tv-bam-search');
        const bamdUi = root.TVBrokerAccountMenuDetails;
        bamdUi?.ensureStyles?.();
        let kbdIdx = 0;

        const renderRows = () => {
            const vis = filterItems(items, _activeFilter, _activeQuery);
            if (!vis.length) {
                listEl.innerHTML = `<div class="tv-bam-empty">No matching accounts</div>`;
                return;
            }
            if (kbdIdx >= vis.length) kbdIdx = 0;
            listEl.innerHTML = vis.map((it, i) => {
                const showStratHdr = brokerKey === 'paper' && it.isPersistentStrat && (i === 0 || !vis[i - 1].isPersistentStrat);
                const hdr = showStratHdr ? `<div style="padding:5px 8px 3px;font-size:9.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:${isDarkTheme() ? '#94a3b8' : '#64748b'};opacity:.85;">Strategy Accounts (Saved)</div>` : '';
                const srcBadge = it.isPersistentStrat && it.srcKind ? `<span class="tv-bam-pill" style="${it.srcKind === 'tv_chart' ? 'background:rgba(8,153,129,0.14);color:#047857;' : (it.srcKind === 'hl_tv' ? 'background:rgba(99,102,241,0.14);color:#4338ca;' : 'background:rgba(37,99,235,0.14);color:#1d4ed8;')}">${it.srcKind === 'hl_tv' ? 'HL·TV' : (it.srcKind === 'tv_chart' ? 'TV' : 'HL')}</span>` : '';
                const modeTag = it.isPersistentStrat ? (() => {
                    const stS = root.TVStrategySnapshotStore;
                    const mSum = stS?.getAccountModesSummarySync?.(it.id);
                    const tp = root.TVTempPaper;
                    const activeM = [];
                    if (mSum?.bt?.hl || mSum?.bt?.tv || tp?.hasModeLedgerData?.(it.id, 'backtest')) activeM.push('BT');
                    if (mSum?.live?.hl || mSum?.live?.tv || tp?.hasModeLedgerData?.(it.id, 'live')) activeM.push('LIVE');
                    if (mSum?.replay?.hl || mSum?.replay?.tv || tp?.hasModeLedgerData?.(it.id, 'replay')) activeM.push('RPL');
                    return activeM.length > 1 ? `<span class="tv-bam-pill" style="background:rgba(15,23,42,0.08);color:#475569;" title="Isolated scopes with saved data">${activeM.join('·')}</span>` : '';
                })() : '';
                return `${hdr}<div class="tv-bam-row${it.isSelected ? ' is-sel' : ''}${it.locked ? ' is-lock' : ''}${i === kbdIdx ? ' is-kbd' : ''}" data-id="${esc(it.id)}" role="option" aria-selected="${it.isSelected ? 'true' : 'false'}" title="${esc(it.locked ? it.lockReason : it.name)}">
                    <div class="tv-bam-top">
                        <div class="tv-bam-left">
                            <span class="tv-bam-dot" style="background:${it.dotColor};"></span>
                            <span class="tv-bam-rn">${esc(it.name)}</span>
                            ${srcBadge}${modeTag}
                            ${it.isActive ? (isChartMatch ? '<span class="tv-bam-pill tv-bam-pill-act">ACTIVE</span>' : '<span class="tv-bam-pill tv-bam-pill-lock">DEFAULT</span>') : ''}
                            ${it.hasStrategy ? `<span class="tv-bam-pill tv-bam-pill-strat" title="Indicator Strategy: ${esc(it.stratName)}">⚡</span>` : ''}
                            ${it.locked ? '<span class="tv-bam-pill tv-bam-pill-lock">🔒 Locked</span>' : ''}
                        </div>
                        ${it.eqText ? `<span class="tv-bam-eq" style="color:${it.isSelected ? '#2962ff' : ''};">${esc(it.eqText)}</span>` : ''}
                    </div>
                    <div class="tv-bam-sub">
                        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.sub)}</span>
                        <span class="tv-bam-badges">
                            ${it.posCnt > 0 ? `<span class="tv-bam-pill tv-bam-pill-pos">${it.posCnt} pos</span>` : ''}
                            ${it.ordCnt > 0 ? `<span class="tv-bam-pill tv-bam-pill-ord">${it.ordCnt} ord</span>` : ''}
                            ${it.hasStrategy ? `<span class="tv-bam-acts"><button type="button" class="tv-bam-qa" data-qa="plot" data-id="${esc(it.id)}" data-strat="${esc(it.stratName)}" title="${it.isPlotted ? 'Unplot from chart (keeps data)' : 'Plot on chart'}">${it.isPlotted ? 'Unplot' : 'Plot'}</button><button type="button" class="tv-bam-qa dan" data-qa="remove" data-id="${esc(it.id)}" data-strat="${esc(it.stratName)}" title="${it.isPersistentStrat ? 'Detach or delete saved strategy account' : (it.isTempAcc ? 'Remove temp strategy' : 'Pause or detach strategy')}">✕</button></span>` : ''}
                        </span>
                    </div>
                    ${bamdUi?.renderBreakdownHtml ? bamdUi.renderBreakdownHtml(it, snap.paperScope || '') : ''}
                </div>`;
            }).join('');
            listEl.querySelectorAll('[data-qa-scope]').forEach((chip) => {
                chip.onclick = (e) => {
                    e.stopPropagation();
                    const aid = chip.getAttribute('data-id');
                    const sc = chip.getAttribute('data-qa-scope');
                    closePopover();
                    if (!aid || !sc) return;
                    if (sel && sel.value !== aid) { sel.value = aid; sel.dispatchEvent(new Event('change', { bubbles: true })); }
                    setTimeout(() => {
                        root.TVPaperModeScopes?.switchPaperScope?.(aid, sc);
                        try { root.dispatchEvent(new CustomEvent('tv_paper_account_inspected', { detail: { accountId: aid, scope: sc } })); } catch (_) {}
                    }, 0);
                };
            });
            listEl.querySelectorAll('[data-qa]').forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const act = btn.getAttribute('data-qa'), aid = btn.getAttribute('data-id'), sn = btn.getAttribute('data-strat');
                    closePopover();
                    if (act === 'plot') await root.TVStrategyPlotController?.toggleStudyPlot?.({ strategyName: sn, accountId: aid });
                    else if (act === 'remove') await root.TVStrategyLifecycle?.removeStrategyFromUi?.(sn, aid);
                };
            });
            listEl.querySelectorAll('.tv-bam-row').forEach((row) => {
                row.onclick = () => {
                    const nextId = row.getAttribute('data-id');
                    closePopover();
                    if (sel && nextId && sel.value !== nextId) {
                        sel.value = nextId;
                        sel.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    if (brokerKey === 'paper' && nextId) {
                        try { root.dispatchEvent(new CustomEvent('tv_paper_account_inspected', { detail: { accountId: nextId } })); } catch (_) {}
                    }
                };
            });
        };

        renderRows();
        pop.querySelector('.tv-bam-launch')?.addEventListener('click', (e) => { e.stopPropagation(); closePopover(); root.TVStrategyLauncher?.openModal?.('backtest'); });
        pop.querySelectorAll('.tv-bam-tab').forEach((tb) => {
            tb.onclick = () => {
                _activeFilter = tb.getAttribute('data-f') || 'all';
                pop.querySelectorAll('.tv-bam-tab').forEach((x) => x.classList.toggle('is-on', x === tb));
                kbdIdx = 0;
                renderRows();
            };
        });
        if (searchEl) {
            searchEl.oninput = () => { _activeQuery = searchEl.value || ''; kbdIdx = 0; renderRows(); };
            searchEl.onkeydown = (e) => {
                const vis = filterItems(items, _activeFilter, _activeQuery);
                if (e.key === 'ArrowDown') { e.preventDefault(); kbdIdx = Math.min(vis.length - 1, kbdIdx + 1); renderRows(); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); kbdIdx = Math.max(0, kbdIdx - 1); renderRows(); }
                else if (e.key === 'Enter' && vis[kbdIdx]) {
                    e.preventDefault();
                    const nextId = vis[kbdIdx].id;
                    closePopover();
                    if (sel && sel.value !== nextId) { sel.value = nextId; sel.dispatchEvent(new Event('change', { bubbles: true })); }
                } else if (e.key === 'Escape') { e.preventDefault(); closePopover(); }
            };
            setTimeout(() => { try { searchEl.focus(); } catch (_) {} }, 10);
        }

        const onOutside = (e) => {
            if (!_activePop) { document.removeEventListener('pointerdown', onOutside, true); return; }
            if (!_activePop.contains(e.target) && (!_activeTrigger || !_activeTrigger.contains(e.target))) {
                closePopover();
                document.removeEventListener('pointerdown', onOutside, true);
            }
        };
        document.addEventListener('pointerdown', onOutside, true);
    }

    function enhance(brokerKey, slot, snap, sel) {
        if (!sel || !sel.parentElement || typeof document === 'undefined') return;
        ensureStyle();
        const wrap = sel.parentElement;
        const items = buildItems(brokerKey, snap);
        const cur = items.find((x) => x.isSelected) || items[0];
        if (!cur) return;
        sel.style.display = 'none';
        let trig = wrap.querySelector('.tv-bam-trig');
        if (!trig) {
            trig = document.createElement('button');
            trig.type = 'button';
            trig.className = 'tv-bam-trig';
            wrap.appendChild(trig);
        }
        trig.innerHTML = `
            <span class="tv-bam-name">${esc(cur.name)}</span>
            ${cur.eqText ? `<span class="tv-bam-eq">${esc(cur.eqText)}</span>` : ''}
            ${cur.posCnt > 0 ? `<span class="tv-bam-pill tv-bam-pill-pos">${cur.posCnt}P</span>` : ''}
            ${cur.ordCnt > 0 ? `<span class="tv-bam-pill tv-bam-pill-ord">${cur.ordCnt}O</span>` : ''}
            ${cur.hasStrategy ? `<span class="tv-bam-pill tv-bam-pill-strat" title="Indicator Strategy: ${esc(cur.stratName)}">⚡</span>` : ''}
            ${cur.locked ? '<span class="tv-bam-pill tv-bam-pill-lock">🔒</span>' : ''}
            <span class="tv-bam-chev">▾</span>
        `;
        trig.onclick = (e) => { e.stopPropagation(); openPopover(brokerKey, snap, sel, trig); };
    }

    function handleBackToActive(panel, brokerKey) {
        if (!panel) return;
        panel.confirmActionKey = null;
        if (brokerKey === 'paper') {
            panel.inspectedPaperAccountId = null;
            panel.paperHistoryPage = 0; panel.paperLedgerPage = 0; panel.paperPagedHistory = null; panel.paperPagedLedger = null;
            panel.renderOrPatch('paper', true);
            panel.syncBadgesToDock();
        } else if (brokerKey === 'fyers') {
            panel.renderOrPatch('fyers', true);
        } else {
            panel.inspectedMt5AccountId = null;
            panel.renderOrPatch('mt5', true);
            panel.syncBadgesToDock();
            panel._syncInspectQuoteLoop?.();
        }
    }

    function getChartBrokerKey() {
        try {
            if (root.TradingEngine && typeof root.TradingEngine.getActiveBrokerKey === 'function') {
                return root.TradingEngine.getActiveBrokerKey();
            }
            if (root.PaperTrading && typeof root.PaperTrading.isTabPaperMode === 'function' && root.PaperTrading.isTabPaperMode()) {
                return 'paper';
            }
        } catch (_) {}
        return '';
    }

    function renderHeaderStatusHtml(brokerKey, snap, theme = {}) {
        const tAcc = snap && snap.targetAccount;
        const chartBroker = getChartBrokerKey();
        const isChartMatch = !chartBroker || chartBroker === brokerKey;
        const accColor = theme.accent || '#2962ff';
        const mutColor = theme.muted || '#64748b';
        const txtColor = theme.text || '#0f172a';
        const bdColor = theme.border || '#cbd5e1';
        const bLbl = String(brokerKey || '').toUpperCase();

        // Paper works universally on ANY chart
        if (brokerKey === 'paper') {
            if (chartBroker && chartBroker !== 'paper') {
                return `<button type="button" class="tv-bp-btn tv-bp-set-active" style="background:${accColor};color:#fff;" title="Activate Paper Mode on this tab with this account (works on any chart)">Set Active</button>`;
            }
            if (snap && snap.isInspectingOther) {
                return `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.10);color:${accColor};">Inspecting</span><button type="button" class="tv-bp-btn tv-bp-back-active" style="background:transparent;color:${txtColor};border-color:${bdColor};">Back</button><button type="button" class="tv-bp-btn tv-bp-set-active" style="background:${accColor};color:#fff;">Set Active</button>`;
            }
            return tAcc ? `<span class="tv-bp-pill tv-bp-mob-hide" style="background:rgba(8,153,129,0.10);color:#089981;font-weight:600;">Active</span>` : '';
        }

        // Real brokers (MT5 / FYERS): distinguish active-on-this-chart vs other-market default
        const otherMarketTip = `Current chart is ${String(chartBroker || 'other').toUpperCase()} — open a ${bLbl} chart (${brokerKey === 'fyers' ? 'NSE/BSE/MCX' : 'Forex/Gold/Crypto'}) to trade this account.`;
        if (!isChartMatch) {
            if (snap && snap.isInspectingOther) {
                return `<span class="tv-bp-pill" style="background:rgba(100,116,139,0.14);color:${mutColor};font-weight:600;" title="${esc(otherMarketTip)}">${bLbl} Only</span><button type="button" class="tv-bp-btn tv-bp-back-active" style="background:transparent;color:${txtColor};border-color:${bdColor};">Back</button><button type="button" class="tv-bp-btn tv-bp-set-active" style="background:transparent;color:${txtColor};border-color:${bdColor};" title="${esc(otherMarketTip)} Save as default ${bLbl} account.">Set Default</button>`;
            }
            return tAcc ? `<span class="tv-bp-pill tv-bp-mob-hide" style="background:rgba(100,116,139,0.14);color:${mutColor};font-weight:600;" title="${esc(otherMarketTip)}">${bLbl} Default</span>` : '';
        }

        if (snap && snap.isInspectingOther) {
            return `<span class="tv-bp-pill" style="background:rgba(41,98,255,0.10);color:${accColor};">Inspecting</span><button type="button" class="tv-bp-btn tv-bp-back-active" style="background:transparent;color:${txtColor};border-color:${bdColor};">Back</button><button type="button" class="tv-bp-btn tv-bp-set-active" style="background:${accColor};color:#fff;">Set Active</button>`;
        }
        return tAcc ? `<span class="tv-bp-pill tv-bp-mob-hide" style="background:rgba(8,153,129,0.10);color:#089981;font-weight:600;">Active</span>` : '';
    }

    async function handleSetActive(panel, brokerKey, snap) {
        if (!panel || !snap || !snap.targetAccount) return;
        const id = String(snap.targetAccount.id || snap.targetAccount.fy_id || '');
        const label = snap.targetAccount.name || snap.targetAccount.nickname || id;
        const toast = (m, t = 'info', ms = 4500) => root.FyersAPI?.showToast?.(m, t, ms);
        const cbNow = getChartBrokerKey();
        const isOtherMarket = cbNow && cbNow !== brokerKey;
        const okMsg = (b) => isOtherMarket
            ? `Default ${b} account set to ${label} (open a ${b} chart to trade it)`
            : `Active ${b} account: ${label}`;
        panel.confirmActionKey = null;
        if (brokerKey === 'paper') {
            const pt = root.PaperTrading;
            if (!pt) { toast('Paper Trading engine is still loading.', 'warning'); return; }
            const elig = typeof pt.isAccountEligibleForChart === 'function' ? pt.isAccountEligibleForChart(id) : { ok: true };
            if (!elig.ok) { toast(`Cannot activate "${label}": ${elig.reason || 'Restricted for this chart / server / mode. Open matching chart or edit Rules.'}`, 'warning', 6000); return; }
            if (root.TradingEngine && typeof root.TradingEngine.setBrokerMode === 'function') root.TradingEngine.setBrokerMode('paper', id);
            else if (typeof pt.setTabPaperMode === 'function') pt.setTabPaperMode(true, id);
            else if (typeof pt.selectTabAccount === 'function') pt.selectTabAccount(id, true);
            panel.inspectedPaperAccountId = null;
            panel.paperHistoryPage = 0; panel.paperLedgerPage = 0; panel.paperPagedHistory = null; panel.paperPagedLedger = null;
            panel.renderOrPatch('paper', true);
            panel.syncBadgesToDock();
            toast(`Active Paper account: ${label}`, 'success');
        } else if (brokerKey === 'fyers') {
            if (!root.FyersAPI?.setActiveAccount) { toast('FYERS API not ready.', 'warning'); return; }
            try { await root.FyersAPI.setActiveAccount(id); panel.renderOrPatch('fyers', true); toast(okMsg('FYERS'), isOtherMarket ? 'info' : 'success'); }
            catch (err) { toast(`Failed to activate "${label}": ${(err && err.message) || err}`, 'error'); }
        } else if (root.MT5API) {
            try {
                const res = await root.MT5API.setActiveAccount(id, null, false);
                if (res && res.success === false) { toast(`Cannot activate "${label}": ${res.error || 'MT5 rejected switch.'}`, 'warning'); return; }
                panel.inspectedMt5AccountId = null;
                panel.renderOrPatch('mt5', true);
                panel.syncBadgesToDock();
                panel._syncInspectQuoteLoop?.();
                toast(okMsg('MT5'), isOtherMarket ? 'info' : 'success');
            } catch (err) { toast(`Failed to activate "${label}": ${(err && err.message) || err}`, 'error'); }
        } else {
            toast('Active broker API is not ready yet.', 'warning');
        }
    }

    function getHeaderState(brokerKey, snap) {
        const tAcc = snap && snap.targetAccount;
        const chartBroker = getChartBrokerKey();
        const isChartMatch = !chartBroker || chartBroker === brokerKey;
        const isInsp = Boolean(snap && snap.isInspectingOther);
        if (brokerKey === 'paper') {
            if (chartBroker && chartBroker !== 'paper') return { mode: 'paper_off', label: 'Set Active', showExitPaper: false, showBack: false };
            if (isInsp) return { mode: 'paper_inspect', label: 'Inspecting', showExitPaper: false, showBack: true };
            return { mode: 'paper_active', label: 'Active', showExitPaper: Boolean(tAcc), showBack: false };
        }
        if (!isChartMatch) {
            return isInsp
                ? { mode: 'other_inspect', label: `${String(brokerKey).toUpperCase()} Only`, showExitPaper: false, showBack: true, actionLabel: 'Set Default' }
                : { mode: 'other_default', label: `${String(brokerKey).toUpperCase()} Default`, showExitPaper: false, showBack: false };
        }
        return isInsp
            ? { mode: 'broker_inspect', label: 'Inspecting', showExitPaper: false, showBack: true, actionLabel: 'Set Active' }
            : { mode: 'broker_active', label: 'Active', showExitPaper: false, showBack: false };
    }

    let _pbdLoading = null, _pcpLoading = null;
    function ensurePaperModules() {
        if (!_pcpLoading && typeof root.TVLazyLoadFeature === 'function') {
            _pcpLoading = Promise.all([
                root.TVLazyLoadFeature('features/paper_cache_pin.js?v=20261219pcp1', { immediate: true }),
                root.TVLazyLoadFeature('features/paper_history_prefetch.js?v=20261224phpK', { immediate: true }),
                root.TVLazyLoadFeature('features/broker_account_menu_details.js?v=20261224bamd2', { immediate: true }),
                root.TVLazyLoadFeature('features/paper_account_modal/styles.js?v=20261224pamF', { immediate: true }),
                root.TVLazyLoadFeature('features/paper_account_modal/strategy_modal.js?v=20261224pamF', { immediate: true }),
                root.TVLazyLoadFeature('features/paper_account_modal/normal_extras.js?v=20261224pamF', { immediate: true }),
                root.TVLazyLoadFeature('features/paper_account_modal.js?v=20261224pamG', { immediate: true })
            ]).then(() => {
                setTimeout(() => { root.TVPaperCachePin?.hydrateAllAccountPins?.().catch(() => {}); }, 1500);
            }).catch(() => { _pcpLoading = null; });
        }
    }
    ensurePaperModules();
    function enhancePaperBulkDelete(panel, slot, snap) {
        if (!slot || typeof document === 'undefined') return;
        const run = () => {
            if (panel && panel.subTabs && panel.subTabs.paper !== 'all_accounts') return;
            root.TVPaperBulkDelete?.enhance?.(panel, slot, snap);
        };
        if (root.TVPaperBulkDelete && typeof root.TVPaperBulkDelete.enhance === 'function') { run(); return; }
        if (!_pbdLoading && typeof root.TVLazyLoadFeature === 'function') {
            _pbdLoading = root.TVLazyLoadFeature('features/paper_bulk_delete.js?v=20261219pbd1', { immediate: true })
                .then(run)
                .catch(() => { _pbdLoading = null; });
        }
    }

    const api = { enhance, enhancePaperBulkDelete, buildItems, filterItems, openPopover, closePopover, renderHeaderStatusHtml, getHeaderState, handleBackToActive, handleSetActive };
    if (root) root.TVBrokerAccountMenu = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
