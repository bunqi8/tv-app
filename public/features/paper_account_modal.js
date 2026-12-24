/* Redesigned Manage / Create Paper Account Modal.
 * Tabbed, card-based UI with segmented controls, live eligibility preview,
 * Indicator Strategy integration, Pinned Ticker Cache inspector, and inline confirmations. */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-paper-account-modal';
    const STYLE_ID = 'tv-paper-account-modal-style';

    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function injectStyles() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${MODAL_ID} *{box-sizing:border-box;}
            #${MODAL_ID}{position:fixed;inset:0;z-index:100095;background:rgba(10,12,18,.62);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:10px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif;}
            #${MODAL_ID} .pm-card{width:620px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 18px);display:flex;flex-direction:column;overflow:hidden;background:var(--pm-bg);color:var(--pm-fg);border:1px solid var(--pm-bd);border-radius:12px;box-shadow:0 22px 54px rgba(0,0,0,.42);}
            #${MODAL_ID} .pm-hdr{padding:12px 16px;border-bottom:1px solid var(--pm-bd);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-shrink:0;}
            #${MODAL_ID} .pm-badge{background:rgba(124,58,237,.16);color:#8b5cf6;border:1px solid rgba(124,58,237,.35);font-size:10px;font-weight:800;padding:2px 7px;border-radius:5px;letter-spacing:.03em;}
            #${MODAL_ID} .pm-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;padding:8px 16px;background:var(--pm-sub);border-bottom:1px solid var(--pm-bd);flex-shrink:0;}
            #${MODAL_ID} .pm-kpi{display:flex;flex-direction:column;gap:1px;min-width:0;}
            #${MODAL_ID} .pm-kpi span{font-size:10px;color:var(--pm-mut);font-weight:600;white-space:nowrap;}
            #${MODAL_ID} .pm-kpi strong{font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
            #${MODAL_ID} .pm-tabs{display:flex;gap:4px;padding:8px 16px 0;border-bottom:1px solid var(--pm-bd);background:var(--pm-bg);overflow-x:auto;flex-shrink:0;}
            #${MODAL_ID} .pm-tab{all:unset;box-sizing:border-box;cursor:pointer;padding:7px 11px 9px;font-size:12px;font-weight:600;color:var(--pm-mut);border-bottom:2px solid transparent;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;transition:color .12s,border-color .12s;}
            #${MODAL_ID} .pm-tab:hover{color:var(--pm-fg);}
            #${MODAL_ID} .pm-tab.active{color:#2962ff;border-bottom-color:#2962ff;}
            #${MODAL_ID} .pm-body{padding:14px 16px;overflow-y:auto;overscroll-behavior:contain;flex:1 1 auto;display:flex;flex-direction:column;gap:12px;}
            #${MODAL_ID} .pm-sec{background:var(--pm-sub);border:1px solid var(--pm-bd);border-radius:9px;padding:11px 12px;display:flex;flex-direction:column;gap:8px;}
            #${MODAL_ID} .pm-sec-t{font-size:11px;font-weight:700;color:var(--pm-mut);text-transform:uppercase;letter-spacing:.04em;display:flex;align-items:center;justify-content:space-between;gap:8px;}
            #${MODAL_ID} .pm-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
            #${MODAL_ID} .pm-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}
            #${MODAL_ID} .pm-lbl{display:block;font-size:11px;font-weight:600;color:var(--pm-mut);margin-bottom:4px;}
            #${MODAL_ID} .pm-in{width:100%;height:33px;padding:0 10px;border-radius:6px;border:1px solid var(--pm-bd);background:var(--pm-bg);color:var(--pm-fg);font-size:12.5px;font-family:inherit;outline:none;}
            #${MODAL_ID} .pm-in:focus{border-color:#2962ff;box-shadow:0 0 0 2px rgba(41,98,255,.18);}
            #${MODAL_ID} .pm-seg{display:flex;gap:4px;flex-wrap:wrap;}
            #${MODAL_ID} .pm-chip{all:unset;box-sizing:border-box;cursor:pointer;height:27px;padding:0 10px;border-radius:6px;border:1px solid var(--pm-bd);background:var(--pm-bg);color:var(--pm-fg);font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;transition:all .1s;}
            #${MODAL_ID} .pm-chip:hover{background:var(--pm-hov);}
            #${MODAL_ID} .pm-chip.active{background:rgba(41,98,255,.13);border-color:#2962ff;color:#2962ff;}
            #${MODAL_ID} .pm-chip.purple.active{background:rgba(124,58,237,.14);border-color:#7c3aed;color:#7c3aed;}
            #${MODAL_ID} .pm-rcard{all:unset;box-sizing:border-box;cursor:pointer;padding:9px 10px;border-radius:8px;border:1px solid var(--pm-bd);background:var(--pm-bg);display:flex;flex-direction:column;gap:2px;transition:all .1s;text-align:left;}
            #${MODAL_ID} .pm-rcard:hover{border-color:#5b82f6;background:var(--pm-hov);}
            #${MODAL_ID} .pm-rcard.active{border-color:#2962ff;background:rgba(41,98,255,.10);box-shadow:inset 0 0 0 1px rgba(41,98,255,.25);}
            #${MODAL_ID} .pm-rcard strong{font-size:12px;color:var(--pm-fg);}
            #${MODAL_ID} .pm-rcard small{font-size:10.5px;color:var(--pm-mut);line-height:1.3;}
            #${MODAL_ID} .pm-btn{height:31px;padding:0 12px;border-radius:6px;border:1px solid var(--pm-bd);background:var(--pm-bg);color:var(--pm-fg);font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;white-space:nowrap;transition:all .1s;}
            #${MODAL_ID} .pm-btn:hover:not(:disabled){background:var(--pm-hov);}
            #${MODAL_ID} .pm-btn:disabled{opacity:.48;cursor:not-allowed;}
            #${MODAL_ID} .pm-btn.pri{background:#2962ff;border-color:#2962ff;color:#fff;}
            #${MODAL_ID} .pm-btn.pri:hover:not(:disabled){background:#1e53e5;}
            #${MODAL_ID} .pm-btn.ok{border-color:rgba(8,153,129,.45);color:#089981;background:rgba(8,153,129,.08);}
            #${MODAL_ID} .pm-btn.warn{border-color:rgba(245,158,11,.48);color:#d97706;background:rgba(245,158,11,.08);}
            #${MODAL_ID} .pm-btn.danger{border-color:rgba(242,54,69,.45);color:#f23645;background:rgba(242,54,69,.08);}
            #${MODAL_ID} .pm-btn.danger-solid{background:#f23645;border-color:#f23645;color:#fff;}
            #${MODAL_ID} .pm-btn.strat{border-color:rgba(124,58,237,.45);color:#7c3aed;background:rgba(124,58,237,.08);}
            #${MODAL_ID} .pm-ico{all:unset;box-sizing:border-box;width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;color:var(--pm-mut);}
            #${MODAL_ID} .pm-ico:hover{background:var(--pm-hov);color:var(--pm-fg);}
            #${MODAL_ID} .pm-note{padding:8px 10px;border-radius:7px;font-size:11.5px;line-height:1.4;}
            #${MODAL_ID} .pm-note.ok{background:rgba(8,153,129,.10);border:1px solid rgba(8,153,129,.30);color:var(--pm-fg);}
            #${MODAL_ID} .pm-note.warn{background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);color:#d97706;}
            #${MODAL_ID} .pm-note.info{background:rgba(41,98,255,.08);border:1px solid rgba(41,98,255,.25);color:var(--pm-fg);}
            #${MODAL_ID} .pm-pin-list{display:flex;flex-direction:column;gap:5px;max-height:185px;overflow-y:auto;}
            #${MODAL_ID} .pm-pin-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:6px;border:1px solid var(--pm-bd);background:var(--pm-bg);font-size:11.5px;}
            #${MODAL_ID} .pm-pill{font-size:10px;font-weight:700;padding:2px 6px;border-radius:999px;white-space:nowrap;}
            #${MODAL_ID} .pm-ftr{padding:10px 16px;border-top:1px solid var(--pm-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--pm-bg);flex-shrink:0;}
            @media(max-width:560px){#${MODAL_ID} .pm-kpis{grid-template-columns:repeat(3,minmax(0,1fr));}#${MODAL_ID} .pm-grid2,#${MODAL_ID} .pm-grid3{grid-template-columns:1fr;}}
        `;
        document.head.appendChild(st);
    }

    function curPresets(cur) {
        if (String(cur).toUpperCase() === 'INR') {
            return [{ l: '₹50k', v: 50000 }, { l: '₹1L', v: 100000 }, { l: '₹5L', v: 500000 }, { l: '₹10L', v: 1000000 }, { l: '₹25L', v: 2500000 }];
        }
        return [{ l: '10k', v: 10000 }, { l: '25k', v: 25000 }, { l: '50k', v: 50000 }, { l: '100k', v: 100000 }, { l: '250k', v: 250000 }];
    }

    function getBalanceDeltas(cur) {
        return String(cur).toUpperCase() === 'INR'
            ? [10000, 50000, 100000, -10000, -50000]
            : [1000, 5000, 10000, -1000, -5000];
    }

    function open(accountId, opts, deps) {
        const engine = (deps && deps.engine) || root.PaperTrading;
        const dbStore = (deps && deps.dbStore) || (engine && engine._db);
        const fmtMoney = (deps && deps.fmtMoney) || ((n, c) => `${c === 'INR' ? '₹' : '$'}${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
        if (!engine || typeof document === 'undefined') return;

        injectStyles();
        const existing = document.getElementById(MODAL_ID);
        if (existing) existing.remove();

        const options = opts && typeof opts === 'object' ? opts : {};
        const isEdit = Boolean(accountId);
        const acc = isEdit ? engine.getAccountById(accountId) : null;
        if (isEdit && !acc) return;

        const theme = (root.TradeUIInstance && root.TradeUIInstance.getTheme) ? root.TradeUIInstance.getTheme() : { isDark: true };
        const isDark = Boolean(theme && theme.isDark);
        const curFeed = engine.getUnderlyingFeedContext ? engine.getUnderlyingFeedContext() : {};
        const chartCtx = isEdit ? null : (engine.getChartDefaultsContext ? engine.getChartDefaultsContext(null, options) : {});
        const hasChartSym = Boolean(chartCtx && chartCtx.symbol);
        const hasFeedBind = Boolean(curFeed && (curFeed.server || curFeed.accountId || curFeed.brokerKey));
        const isReplayCreate = Boolean(!isEdit && (options.isReplay ?? (chartCtx && chartCtx.isReplay)));

        const vals = {
            name: acc ? acc.name : (options.defaultName || (engine.buildDefaultAccountName ? engine.buildDefaultAccountName(chartCtx) : 'Paper Account')),
            currency: acc ? acc.currency : (chartCtx.currency || 'USD'),
            initialBalance: acc ? Number(acc.initialBalance || 100000) : 100000,
            leverage: acc ? Number(acc.leverage || 100) : Number(chartCtx.leverage || 100),
            commissionPerLot: acc ? Number(acc.commissionPerLot || 0) : 0,
            feeMode: (acc && acc.feeMode) ? acc.feeMode : (chartCtx && chartCtx.feeMode ? chartCtx.feeMode : 'custom_lot'),
            executionMode: (acc && acc.executionMode) ? acc.executionMode : (chartCtx && chartCtx.executionMode ? chartCtx.executionMode : 'mt5'),
            spreadPips: acc ? Number(acc.spreadPips || 0) : 0,
            replayPermission: acc ? acc.replayPermission : (options.defaultReplayPermission || (isReplayCreate ? 'replay_dedicated' : (chartCtx.replayPermission || 'both_isolated'))),
            tickerMode: acc ? acc.tickerMode : (options.defaultTickerMode || (hasChartSym ? 'whitelist' : 'all')),
            allowedTickers: acc && Array.isArray(acc.allowedTickers) ? acc.allowedTickers.join(', ') : (options.defaultAllowedTickers || (chartCtx && chartCtx.symbol) || ''),
            brokerBindMode: acc ? (acc.brokerBindMode === 'strict_broker_server' ? 'strict_broker_server' : 'any_broker') : (options.defaultBrokerBindMode || (hasFeedBind ? 'strict_broker_server' : 'any_broker')),
            boundBrokerKey: acc && acc.boundBrokerKey ? acc.boundBrokerKey : (curFeed.brokerKey || 'mt5'),
            boundServer: acc && acc.boundServer ? acc.boundServer : (curFeed.server || ''),
            boundAccountId: acc && acc.boundAccountId ? acc.boundAccountId : (curFeed.accountId || '')
        };
        let initSnapJson = JSON.stringify(vals);
        let lastSavedAt = '';

        let activeTab = options.tab || 'rules';
        let confirmKind = null; // 'reset' | 'wipe' | 'archive'
        let archiveCounts = null;
        let pinRows = isEdit && root.TVPaperCachePin ? root.TVPaperCachePin.getAccountPinReport(acc.id) : [];
        let pfResSet = new Set(['1', '1D']);
        let pfDepthDays = 365;
        let pfCustomTicker = String((curFeed && (curFeed.symbol || curFeed.rawSymbol)) || '').split(':').pop() || '';
        let pfRunning = false, pfAbort = null, pfStatus = null;
        let pfCovRows = [], pfCovTicker = '', pfCovLoadedFor = '', pfGapExpKey = '';

        const overlay = document.createElement('div');
        overlay.id = MODAL_ID;
        overlay.style.cssText = isDark
            ? '--pm-bg:#131722;--pm-sub:#1b202e;--pm-bd:#2a2e39;--pm-fg:#e5e7eb;--pm-mut:#9ca3af;--pm-hov:#262b38;'
            : '--pm-bg:#ffffff;--pm-sub:#f6f8fb;--pm-bd:#d5d9e2;--pm-fg:#131722;--pm-mut:#64748b;--pm-hov:#eef2f7;';

        const onKey = (e) => {
            if (overlay.style.display === 'none') return;
            if (e.key === 'Escape') { e.stopPropagation(); closeModal(); }
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && isEdit) { e.preventDefault(); save(true); }
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(false); }
        };
        const closeModal = () => {
            document.removeEventListener('keydown', onKey, true);
            overlay.remove();
        };
        overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };
        document.addEventListener('keydown', onKey, true);

        const isDirty = () => JSON.stringify(vals) !== initSnapJson;
        const getSummary = () => (isEdit && engine.getAccountSummary) ? engine.getAccountSummary(acc.id) : null;
        const getOpenCounts = () => {
            if (!isEdit) return { pos: 0, ord: 0 };
            const mh = (engine._hotCache && engine._hotCache[`${acc.id}::main`]) || {};
            const rh = (engine._hotCache && engine._hotCache[`${acc.id}::replay`]) || {};
            return {
                pos: (Array.isArray(mh.positions) ? mh.positions.length : 0) + (Array.isArray(rh.positions) ? rh.positions.length : 0),
                ord: (Array.isArray(mh.orders) ? mh.orders.length : 0) + (Array.isArray(rh.orders) ? rh.orders.length : 0)
            };
        };

        const renderKpis = () => {
            if (!isEdit) return '';
            const sum = getSummary() || {};
            const cnt = getOpenCounts();
            const fPnl = Number(sum.floatingPnl || 0);
            const pnlCol = fPnl >= 0 ? '#089981' : '#f23645';
            return `
                <div class="pm-kpis">
                    <div class="pm-kpi"><span>Balance</span><strong>${escHtml(fmtMoney(sum.balance || vals.initialBalance, vals.currency))}</strong></div>
                    <div class="pm-kpi"><span>Equity</span><strong>${escHtml(fmtMoney(sum.equity || sum.balance || vals.initialBalance, vals.currency))}</strong></div>
                    <div class="pm-kpi"><span>U.PnL</span><strong style="color:${pnlCol};">${fPnl >= 0 ? '+' : ''}${escHtml(fmtMoney(fPnl, vals.currency))}</strong></div>
                    <div class="pm-kpi"><span>Open / Ord</span><strong>${cnt.pos}P · ${cnt.ord}O</strong></div>
                    <div class="pm-kpi"><span>Pinned Cache</span><strong style="color:#8b5cf6;">${pinRows.length} ticker${pinRows.length === 1 ? '' : 's'}</strong></div>
                </div>
            `;
        };

        const renderRulesTab = () => {
            const presets = curPresets(vals.currency);
            const execCards = [
                { id: 'mt5', t: 'MT5 Hedging', s: 'Independent tickets · SL/TP per ticket' },
                { id: 'hybrid', t: 'Hybrid 1-Way', s: 'Same-direction · Mergeable TP/SL' },
                { id: 'fyers', t: 'FYERS Netting', s: 'Merged 0→0 average position' }
            ];
            return `
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Identity &amp; Capital</span></div>
                    <div>
                        <label class="pm-lbl" for="tv-pm-name">Account Name</label>
                        <input id="tv-pm-name" class="pm-in" type="text" value="${escHtml(vals.name)}" placeholder="e.g. NIFTY 5m Swing">
                    </div>
                    <div class="pm-grid2">
                        <div>
                            <label class="pm-lbl">Currency</label>
                            <div class="pm-seg">
                                ${['USD', 'INR', 'EUR', 'GBP', 'JPY'].map((c) => `<button type="button" class="pm-chip ${vals.currency === c ? 'active' : ''}" data-pm-cur="${c}">${c}</button>`).join('')}
                            </div>
                        </div>
                        <div>
                            <label class="pm-lbl" for="tv-pm-initbal">Reset / Starting Balance</label>
                            <input id="tv-pm-initbal" class="pm-in" type="number" step="100" min="0" value="${escHtml(vals.initialBalance)}">
                            <div class="pm-seg" style="margin-top:5px;">
                                ${presets.map((p) => `<button type="button" class="pm-chip" data-pm-bal="${p.v}" style="height:22px;padding:0 7px;font-size:10.5px;">${p.l}</button>`).join('')}
                            </div>
                        </div>
                    </div>
                    <div class="pm-grid2">
                        <div>
                            <label class="pm-lbl" for="tv-pm-lev">Leverage (1:N)</label>
                            <input id="tv-pm-lev" class="pm-in" type="number" min="1" max="5000" value="${escHtml(vals.leverage)}">
                            <div class="pm-seg" style="margin-top:5px;">
                                ${[1, 5, 20, 50, 100, 500].map((lv) => `<button type="button" class="pm-chip ${Number(vals.leverage) === lv ? 'active' : ''}" data-pm-lev="${lv}" style="height:22px;padding:0 7px;font-size:10.5px;">1:${lv}</button>`).join('')}
                            </div>
                        </div>
                        <div>
                            <label class="pm-lbl" for="tv-pm-spread">Synthetic Spread (pips · 0 = chart)</label>
                            <input id="tv-pm-spread" class="pm-in" type="number" step="0.1" min="0" value="${escHtml(vals.spreadPips)}">
                        </div>
                    </div>
                </div>

                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Execution &amp; Position Mode</span></div>
                    <div class="pm-grid3">
                        ${execCards.map((c) => `<button type="button" class="pm-rcard ${vals.executionMode === c.id ? 'active' : ''}" data-pm-exec="${c.id}"><strong>${c.t}</strong><small>${c.s}</small></button>`).join('')}
                    </div>
                </div>

                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Brokerage &amp; Taxes Structure</span></div>
                    <div class="pm-seg">
                        ${[
                            { id: 'custom_lot', t: 'Custom $/Lot' },
                            { id: 'fyers_standard', t: 'FYERS Standard' },
                            { id: 'fyers_prime', t: 'FYERS Prime' }
                        ].map((f) => `<button type="button" class="pm-chip ${vals.feeMode === f.id ? 'active' : ''}" data-pm-fee="${f.id}">${f.t}</button>`).join('')}
                    </div>
                    ${vals.feeMode === 'custom_lot'
                        ? `<div style="display:flex;align-items:center;gap:8px;"><label class="pm-lbl" style="margin:0;white-space:nowrap;">Commission per lot</label><input id="tv-pm-comm" class="pm-in" type="number" step="0.5" min="0" value="${escHtml(vals.commissionPerLot)}" style="max-width:140px;"></div>`
                        : `<div class="pm-note info">Realistic Indian taxes &amp; brokerage (STT, exchange txn, GST, SEBI, stamp duty) applied automatically using ${vals.feeMode === 'fyers_prime' ? 'FYERS Prime' : 'FYERS Standard'} rates.</div>`}
                </div>
            `;
        };

        const renderScopeTab = () => {
            const curChartSym = (curFeed && (curFeed.symbol || curFeed.rawSymbol)) || (chartCtx && chartCtx.symbol) || '';
            const repCards = [
                { id: 'both_isolated', t: 'Live + Replay (Default)', s: 'Separate live & replay ledgers' },
                { id: 'all_isolated', t: 'All 3 Ledgers (+ BT)', s: 'Add Backtest scratchpad ledger' },
                { id: 'live_only', t: 'Forward Live Only', s: 'Replay trading blocked' },
                { id: 'replay_dedicated', t: 'Replay Backtest Only', s: 'Live orders blocked' }
            ];
            let eligHtml = '';
            if (isEdit && typeof engine.isAccountEligibleForChart === 'function') {
                const el = engine.isAccountEligibleForChart(acc.id);
                eligHtml = el.ok
                    ? `<div class="pm-note ok">✓ Currently eligible on active chart${curChartSym ? ` (<strong>${escHtml(curChartSym)}</strong>)` : ''}.</div>`
                    : `<div class="pm-note warn">🔒 Currently locked on active chart: ${escHtml(el.reason || 'Scope mismatch')}</div>`;
            }
            return `
                ${eligHtml}
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Bar Replay Trading Permission</span></div>
                    <div class="pm-grid2">
                        ${repCards.map((c) => `<button type="button" class="pm-rcard ${vals.replayPermission === c.id ? 'active' : ''}" data-pm-rep="${c.id}"><strong>${c.t}</strong><small>${c.s}</small></button>`).join('')}
                    </div>
                </div>
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Tradable Ticker Restriction</span></div>
                    <div class="pm-seg">
                        <button type="button" class="pm-chip ${vals.tickerMode === 'all' ? 'active' : ''}" data-pm-tmode="all">Any / All Tickers</button>
                        <button type="button" class="pm-chip ${vals.tickerMode === 'whitelist' ? 'active' : ''}" data-pm-tmode="whitelist">Specific Tickers Only</button>
                        ${curChartSym && vals.tickerMode === 'whitelist' ? `<button type="button" class="pm-chip" data-pm-addsym="${escHtml(curChartSym)}">+ Add ${escHtml(String(curChartSym).split(':').pop())}</button>` : ''}
                    </div>
                    ${vals.tickerMode === 'whitelist' ? `<input id="tv-pm-ticklist" class="pm-in" type="text" placeholder="e.g. XAUUSD, EURUSD, NSE:*" value="${escHtml(vals.allowedTickers)}">` : ''}
                </div>
                <div class="pm-sec">
                    <div class="pm-sec-t">
                        <span>Broker &amp; Server Scope Binding</span>
                        ${vals.brokerBindMode === 'strict_broker_server' ? `<button type="button" class="pm-chip" data-pm-capfeed="1" style="height:22px;padding:0 8px;font-size:10.5px;">Use Current Feed</button>` : ''}
                    </div>
                    <div class="pm-seg">
                        <button type="button" class="pm-chip ${vals.brokerBindMode === 'any_broker' ? 'active' : ''}" data-pm-bmode="any_broker">Any Broker Feed</button>
                        <button type="button" class="pm-chip ${vals.brokerBindMode === 'strict_broker_server' ? 'active' : ''}" data-pm-bmode="strict_broker_server">Strict Broker + Server</button>
                    </div>
                    ${vals.brokerBindMode === 'strict_broker_server' ? `
                        <div class="pm-seg">
                            <button type="button" class="pm-chip ${vals.boundBrokerKey === 'mt5' ? 'active' : ''}" data-pm-bbroker="mt5">MT5</button>
                            <button type="button" class="pm-chip ${vals.boundBrokerKey === 'fyers' ? 'active' : ''}" data-pm-bbroker="fyers">FYERS</button>
                        </div>
                        <div class="pm-grid2">
                            <div><label class="pm-lbl" for="tv-pm-bindserver">Server / Feed</label><input id="tv-pm-bindserver" class="pm-in" type="text" placeholder="e.g. Deriv-Demo / YA11841" value="${escHtml(vals.boundServer)}"></div>
                            <div><label class="pm-lbl" for="tv-pm-bindaccount">Broker Account ID (optional)</label><input id="tv-pm-bindaccount" class="pm-in" type="text" placeholder="Optional login ID" value="${escHtml(vals.boundAccountId)}"></div>
                        </div>
                    ` : ''}
                </div>
            `;
        };

        const renderStrategyCacheTab = () => {
            const php = root.TVPaperHistoryPrefetch;
            const tfList = php ? php.TF_PRESETS : [{ res: '1', label: '1m', hint: 'Base for all intraday' }, { res: '1D', label: '1D', hint: 'Base for D/W/M' }, { res: '5S', label: '5S ≤30d', hint: 'Opt-in · 30d rolling cap' }];
            const depthList = php ? php.DEPTH_PRESETS : [{ label: '90D', days: 90 }, { label: '6M', days: 183 }, { label: '1Y', days: 365 }, { label: '2Y', days: 730 }, { label: '5Y', days: 1825 }, { label: 'MAX', days: 3650 }];
            const pinHtml = pinRows.length
                ? `<div class="pm-pin-list">${pinRows.map((p) => `
                    <div class="pm-pin-row">
                        <strong style="min-width:0;overflow:hidden;text-overflow:ellipsis;cursor:pointer;" data-pm-cov-sym="${escHtml(p.ticker)}" title="View cached date ranges">${escHtml(p.ticker)}</strong>
                        <span style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                            <span class="pm-pill" style="${p.exclusive ? 'background:rgba(124,58,237,.14);color:#8b5cf6;' : 'background:rgba(100,116,139,.14);color:var(--pm-mut);'}">${p.exclusive ? 'Forever · 7d on purge' : `Shared (+${p.otherCount})`}</span>
                            <button type="button" class="pm-chip" data-pm-cov-sym="${escHtml(p.ticker)}" style="height:22px;padding:0 6px;font-size:10.5px;">Ranges</button>
                            <button type="button" class="pm-chip" data-pm-pf-one="${escHtml(p.ticker)}" ${pfRunning ? 'disabled' : ''} style="height:22px;padding:0 7px;font-size:10.5px;">Cache Full</button>
                        </span>
                    </div>`).join('')}</div>`
                : `<div class="pm-note info">No traded tickers pinned yet. As soon as this account executes a trade on any chart, that ticker's OHLCV cache stays pinned forever until this account is fully deleted (purged).</div>`;
            const isSub = Boolean(pfStatus && Number(pfStatus.subPct) > 0);
            const pct = isSub ? Math.min(99, Math.round(pfStatus.subPct)) : (pfStatus && pfStatus.totalChunks > 0 ? Math.min(100, Math.round((pfStatus.doneChunks / pfStatus.totalChunks) * 100)) : 0);
            const progHtml = pfStatus ? `
                <div style="padding:7px 9px;border-radius:6px;border:1px solid var(--pm-bd);background:var(--pm-bg);font-size:11px;display:flex;flex-direction:column;gap:4px;">
                    <div style="display:flex;justify-content:space-between;gap:8px;"><span><strong>${escHtml(pfStatus.current || '')}</strong></span><span style="white-space:nowrap;">${isSub ? `Turbo · ${pct}%` : `${pfStatus.doneChunks}/${pfStatus.totalChunks} (${pct}%)`}</span></div>
                    <div style="height:4px;background:var(--pm-bd);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#2962ff;transition:width .15s;"></div></div>
                    <div style="color:var(--pm-mut);">${pfStatus.skippedCached} cached · +${Number(pfStatus.fetchedBars || 0).toLocaleString()} bars${pfStatus.errors && pfStatus.errors.length ? ` · <span style="color:#d97706;">${pfStatus.errors.length} note(s): ${escHtml(pfStatus.errors[0])}</span>` : ''}</div>
                </div>` : '';
            return `
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>⚡ Indicator Strategy Automation</span></div>
                    <div style="font-size:11.5px;color:var(--pm-mut);line-height:1.4;">Attach declarative buy/sell/chain rules from any chart indicator directly to this Paper account (isolated in IndexedDB).</div>
                    <div id="tv-pm-strat-slot" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;"></div>
                </div>
                <div class="pm-sec">
                    <div class="pm-sec-t">
                        <span>📌 Pinned Cache &amp; On-Demand History (${pinRows.length})</span>
                        <div style="display:flex;gap:5px;">
                            <button type="button" class="pm-chip" data-pm-refresh-pins="1" style="height:22px;padding:0 8px;font-size:10.5px;">Refresh</button>
                            ${root.TVCacheManager && typeof root.TVCacheManager.open === 'function' ? `<button type="button" class="pm-chip" data-pm-open-cm="1" style="height:22px;padding:0 8px;font-size:10.5px;">Cache Manager</button>` : ''}
                        </div>
                    </div>
                    <div style="font-size:11px;color:var(--pm-mut);line-height:1.35;">Traded tickers pin <strong>1m &amp; 1D forever</strong> until this account is purged (then release to <strong>7d</strong> idle TTL). Seconds (<code>5S</code>) stay capped at the last <strong>30 days</strong> to prevent storage bloat.</div>
                    <div style="display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:7px;border:1px solid var(--pm-bd);background:var(--pm-bg);">
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                            <span style="font-size:10.5px;color:var(--pm-mut);font-weight:700;min-width:34px;">TFs:</span>
                            ${tfList.map((t) => `<button type="button" class="pm-chip ${pfResSet.has(t.res) ? 'active' : ''}" data-pm-pf-tf="${t.res}" style="height:22px;padding:0 8px;font-size:10.5px;" title="${escHtml(t.hint || '')}">${t.label}</button>`).join('')}
                            <span style="font-size:10px;color:var(--pm-mut);margin-left:2px;">1m builds 2m–4h · 1D builds W/M</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                            <span style="font-size:10.5px;color:var(--pm-mut);font-weight:700;min-width:34px;">Span:</span>
                            ${depthList.map((d) => `<button type="button" class="pm-chip purple ${pfDepthDays === d.days ? 'active' : ''}" data-pm-pf-depth="${d.days}" style="height:22px;padding:0 7px;font-size:10.5px;">${d.label}</button>`).join('')}
                        </div>
                        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                            <input id="tv-pm-pf-sym" class="pm-in" type="text" placeholder="Any ticker (e.g. NIFTY50-INDEX, XAUUSD)" value="${escHtml(pfCustomTicker)}" style="flex:1 1 140px;height:28px;font-size:11.5px;">
                            <button type="button" class="pm-btn pri" data-pm-pf-custom="1" ${pfRunning ? 'disabled' : ''} style="height:28px;padding:0 10px;font-size:11px;">Cache Ticker</button>
                            ${pinRows.length > 0 ? `<button type="button" class="pm-btn strat" data-pm-pf-all="1" ${pfRunning ? 'disabled' : ''} style="height:28px;padding:0 10px;font-size:11px;">Cache All (${pinRows.length})</button>` : ''}
                            ${pfRunning ? `<button type="button" class="pm-btn danger" data-pm-pf-stop="1" style="height:28px;padding:0 10px;font-size:11px;">Stop</button>` : ''}
                        </div>
                    </div>
                    ${progHtml}
                    ${php && php.renderCoverageTableHtml ? php.renderCoverageTableHtml(pfCovRows, pfCovTicker || pfCustomTicker, pfGapExpKey) : ''}
                    ${pinHtml}
                </div>
            `;
        };

        const renderActionsTab = () => {
            if (!isEdit) return '';
            const sum = getSummary() || {};
            const balNow = Number(sum.balance || vals.initialBalance);
            const deltas = getBalanceDeltas(vals.currency);
            const elig = typeof engine.isAccountEligibleForChart === 'function' ? engine.isAccountEligibleForChart(acc.id) : { ok: true };
            const canDelete = engine.getAccounts().length > 1;
            const confBox = confirmKind === 'reset'
                ? `<div class="pm-note warn" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>Reset balance to <strong>${escHtml(fmtMoney(vals.initialBalance, vals.currency))}</strong> and close open trades?</span><span style="display:flex;gap:6px;"><button type="button" class="pm-btn warn" data-pm-conf="reset">Confirm Reset</button><button type="button" class="pm-btn" data-pm-conf="cancel">Cancel</button></span></div>`
                : confirmKind === 'wipe'
                ? `<div class="pm-note warn" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>Erase ALL open trades, orders, history &amp; ledger permanently? Settings stay; unshared cache pins release to 7d.</span><span style="display:flex;gap:6px;"><button type="button" class="pm-btn danger-solid" data-pm-conf="wipe">Confirm Clean Wipe</button><button type="button" class="pm-btn" data-pm-conf="cancel">Cancel</button></span></div>`
                : confirmKind === 'archive'
                ? `<div class="pm-note warn" style="display:flex;flex-direction:column;gap:6px;">
                    <span><strong>Archive "${escHtml(acc.name)}"?</strong> ${archiveCounts ? `Records: ${archiveCounts.openN} open pos · ${archiveCounts.ordN} pending ord · ${archiveCounts.histN} closed trades · ${archiveCounts.ledN} ledger rows.` : 'Counting records…'}</span>
                    <span style="color:var(--pm-fg);">History &amp; pinned ticker caches stay preserved in IndexedDB under <strong>Paper → All Accounts → Saved / Deleted Accounts</strong> until permanently purged.</span>
                    <span style="display:flex;gap:6px;justify-content:flex-end;"><button type="button" class="pm-btn" data-pm-conf="cancel">Cancel</button><button type="button" class="pm-btn danger-solid" data-pm-conf="archive">Archive Account</button></span>
                   </div>`
                : '';
            return `
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Quick Actions</span></div>
                    <div class="pm-seg">
                        <button type="button" class="pm-btn pri" data-pm-act="activate" ${!elig.ok ? `disabled title="${escHtml(elig.reason || 'Scope locked')}"` : ''}>${elig.ok ? 'Set Active on Tab' : '🔒 Scope Locked'}</button>
                        <button type="button" class="pm-btn" data-pm-act="duplicate">Duplicate Rules</button>
                        <button type="button" class="pm-btn" data-pm-act="export">Export JSON</button>
                    </div>
                </div>
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Balance Adjustments</span><span>Current: <strong style="color:var(--pm-fg);">${escHtml(fmtMoney(balNow, vals.currency))}</strong></span></div>
                    <div class="pm-seg">
                        ${deltas.map((d) => `<button type="button" class="pm-chip" data-pm-delta="${d}" style="color:${d >= 0 ? '#089981' : '#d97706'};">${d >= 0 ? '+' : '−'}${Math.abs(d).toLocaleString()}</button>`).join('')}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <input id="tv-pm-amt" class="pm-in" type="number" step="100" placeholder="Custom amount" style="flex:1 1 130px;">
                        <button type="button" class="pm-btn ok" id="tv-pm-dep">+ Add</button>
                        <button type="button" class="pm-btn warn" id="tv-pm-wdr">− Remove</button>
                        <button type="button" class="pm-btn" id="tv-pm-setbal">Set Exact</button>
                    </div>
                </div>
                <div class="pm-sec">
                    <div class="pm-sec-t"><span>Maintenance &amp; Danger Zone</span></div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="pm-btn" id="tv-pm-reset">↺ Reset Balance</button>
                        <button type="button" class="pm-btn warn" id="tv-pm-wipe">Clean Wipe History</button>
                        ${canDelete ? `<button type="button" class="pm-btn danger" id="tv-pm-del" style="margin-left:auto;">Archive Account</button>` : `<span style="margin-left:auto;font-size:11px;color:var(--pm-mut);align-self:center;">Last required account</span>`}
                    </div>
                    ${confBox}
                </div>
            `;
        };

        const syncValsFromDom = () => {
            const n = overlay.querySelector('#tv-pm-name'); if (n) vals.name = n.value;
            const b = overlay.querySelector('#tv-pm-initbal'); if (b) vals.initialBalance = Number(b.value || 100000);
            const l = overlay.querySelector('#tv-pm-lev'); if (l) vals.leverage = Number(l.value || 100);
            const s = overlay.querySelector('#tv-pm-spread'); if (s) vals.spreadPips = Number(s.value || 0);
            const c = overlay.querySelector('#tv-pm-comm'); if (c) vals.commissionPerLot = Number(c.value || 0);
            const tl = overlay.querySelector('#tv-pm-ticklist'); if (tl) vals.allowedTickers = tl.value;
            const bs = overlay.querySelector('#tv-pm-bindserver'); if (bs) vals.boundServer = bs.value;
            const ba = overlay.querySelector('#tv-pm-bindaccount'); if (ba) vals.boundAccountId = ba.value;
        };

        const buildPayload = (nameOverride) => ({
            name: String(nameOverride != null ? nameOverride : (vals.name || '')).trim() || 'Paper Account',
            currency: vals.currency,
            initialBalance: Number(vals.initialBalance || 100000),
            leverage: Number(vals.leverage || 100),
            feeMode: vals.feeMode,
            executionMode: vals.executionMode,
            commissionPerLot: Number(vals.commissionPerLot || 0),
            spreadPips: Number(vals.spreadPips || 0),
            replayPermission: vals.replayPermission,
            tickerMode: vals.tickerMode,
            allowedTickers: String(vals.allowedTickers || '').split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean),
            brokerBindMode: vals.brokerBindMode,
            boundBrokerKey: vals.boundBrokerKey,
            boundServer: String(vals.boundServer || '').trim(),
            boundAccountId: String(vals.boundAccountId || '').trim()
        });

        const save = async (keepOpen = false) => {
            syncValsFromDom();
            const payload = buildPayload();
            let savedAcc = null;
            if (isEdit) {
                const upd = await engine.updateAccount(acc.id, payload);
                if (upd && upd.success === false) {
                    root.FyersAPI?.showToast?.(upd.error || 'Cannot save changes.', 'warning');
                    return;
                }
                savedAcc = upd && upd.account ? upd.account : engine.getAccountById(acc.id);
                initSnapJson = JSON.stringify(vals);
                lastSavedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                root.FyersAPI?.showToast?.(`Saved "${payload.name}"`, 'success');
                if (options && typeof options.onSaved === 'function') { try { options.onSaved(savedAcc); } catch (_) {} }
                if (keepOpen) { render(); return; }
            } else {
                const cr = await engine.createAccount({ ...payload, switchTab: true });
                savedAcc = cr && cr.account ? cr.account : engine.getAccountById();
                if (typeof engine.setTabPaperMode === 'function') engine.setTabPaperMode(true, savedAcc ? savedAcc.id : null);
                root.FyersAPI?.showToast?.(`Created "${payload.name}" & activated Paper Mode`, 'success');
                if (options && typeof options.onSaved === 'function') { try { options.onSaved(savedAcc); } catch (_) {} }
            }
            closeModal();
        };

        const render = () => {
            const tabs = isEdit
                ? [
                    { id: 'rules', l: 'Rules' },
                    { id: 'scope', l: 'Scope & Binding' },
                    { id: 'cache', l: `Strategy & Cache${pinRows.length ? ` (${pinRows.length})` : ''}` },
                    { id: 'actions', l: 'Funds & Actions' }
                  ]
                : [{ id: 'rules', l: 'Rules' }, { id: 'scope', l: 'Scope & Binding' }];
            if (!tabs.some((t) => t.id === activeTab)) activeTab = 'rules';
            const bodyHtml = activeTab === 'scope' ? renderScopeTab()
                : activeTab === 'cache' ? renderStrategyCacheTab()
                : activeTab === 'actions' ? renderActionsTab()
                : renderRulesTab();
            const dirty = isDirty();
            const isTabAct = isEdit && typeof engine.getTabAccountId === 'function' && String(engine.getTabAccountId()) === String(acc.id) && engine.isTabPaperMode?.();

            overlay.innerHTML = `
                <div class="pm-card" role="dialog" aria-modal="true" aria-label="${isEdit ? 'Manage Paper Account' : 'New Paper Account'}">
                    <div class="pm-hdr">
                        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                            <span class="pm-badge">PAPER</span>
                            <strong style="font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${isEdit ? escHtml(vals.name || acc.name) : 'New Paper Account'}</strong>
                            ${isTabAct ? `<span class="pm-pill" style="background:rgba(8,153,129,.14);color:#089981;">Active</span>` : ''}
                        </div>
                        <button type="button" class="pm-ico" id="tv-pm-close" aria-label="Close">✕</button>
                    </div>
                    ${renderKpis()}
                    <div class="pm-tabs">
                        ${tabs.map((t) => `<button type="button" class="pm-tab ${activeTab === t.id ? 'active' : ''}" data-pm-tab="${t.id}">${t.l}</button>`).join('')}
                    </div>
                    <div class="pm-body">${bodyHtml}</div>
                    <div class="pm-ftr">
                        <span id="tv-pm-dirty" style="font-size:11px;color:${dirty ? '#d97706' : (lastSavedAt ? '#089981' : 'var(--pm-mut)')};">${dirty ? '● Unsaved changes' : (lastSavedAt ? `✓ Saved ${lastSavedAt}` : (isEdit ? 'Ctrl+S save · Ctrl+Enter close' : 'Creates & activates on this tab'))}</span>
                        <div style="display:flex;gap:8px;">
                            <button type="button" class="pm-btn" id="tv-pm-cancel">${isEdit ? 'Close' : 'Cancel'}</button>
                            ${isEdit ? `<button type="button" class="pm-btn ok" id="tv-pm-save-keep" ${dirty ? '' : 'style="opacity:.78;"'}>Save</button>` : ''}
                            <button type="button" class="pm-btn pri" id="tv-pm-save">${isEdit ? 'Save & Close' : 'Create & Activate'}</button>
                        </div>
                    </div>
                </div>
            `;

            const updateDirtyLabel = () => {
                const el = overlay.querySelector('#tv-pm-dirty');
                if (!el) return;
                const d = isDirty();
                el.style.color = d ? '#d97706' : (lastSavedAt ? '#089981' : 'var(--pm-mut)');
                el.textContent = d ? '● Unsaved changes' : (lastSavedAt ? `✓ Saved ${lastSavedAt}` : (isEdit ? 'Ctrl+S save · Ctrl+Enter close' : 'Creates & activates on this tab'));
            };

            overlay.querySelector('#tv-pm-close').onclick = closeModal;
            overlay.querySelector('#tv-pm-cancel').onclick = closeModal;
            const saveKeepBtn = overlay.querySelector('#tv-pm-save-keep');
            if (saveKeepBtn) saveKeepBtn.onclick = () => save(true);
            overlay.querySelector('#tv-pm-save').onclick = () => save(false);
            overlay.querySelectorAll('[data-pm-tab]').forEach((b) => { b.onclick = () => { syncValsFromDom(); activeTab = b.getAttribute('data-pm-tab'); confirmKind = null; render(); }; });
            overlay.querySelectorAll('input').forEach((inp) => { inp.addEventListener('input', () => { syncValsFromDom(); updateDirtyLabel(); }); });

            overlay.querySelectorAll('[data-pm-cur]').forEach((b) => {
                b.onclick = () => {
                    syncValsFromDom();
                    vals.currency = b.getAttribute('data-pm-cur');
                    if (!isEdit && vals.currency === 'INR' && vals.feeMode === 'custom_lot') vals.feeMode = 'fyers_standard';
                    render();
                };
            });
            overlay.querySelectorAll('[data-pm-bal]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.initialBalance = Number(b.getAttribute('data-pm-bal')); render(); }; });
            overlay.querySelectorAll('[data-pm-lev]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.leverage = Number(b.getAttribute('data-pm-lev')); render(); }; });
            overlay.querySelectorAll('[data-pm-exec]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.executionMode = b.getAttribute('data-pm-exec'); render(); }; });
            overlay.querySelectorAll('[data-pm-fee]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.feeMode = b.getAttribute('data-pm-fee'); render(); }; });
            overlay.querySelectorAll('[data-pm-rep]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.replayPermission = b.getAttribute('data-pm-rep'); render(); }; });
            overlay.querySelectorAll('[data-pm-tmode]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.tickerMode = b.getAttribute('data-pm-tmode'); render(); }; });
            overlay.querySelectorAll('[data-pm-addsym]').forEach((b) => {
                b.onclick = () => {
                    syncValsFromDom();
                    const s = b.getAttribute('data-pm-addsym');
                    const cur = String(vals.allowedTickers || '').split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
                    if (s && !cur.includes(s.toUpperCase())) cur.push(s.toUpperCase());
                    vals.allowedTickers = cur.join(', ');
                    render();
                };
            });
            overlay.querySelectorAll('[data-pm-bmode]').forEach((b) => {
                b.onclick = () => {
                    syncValsFromDom();
                    vals.brokerBindMode = b.getAttribute('data-pm-bmode');
                    if (vals.brokerBindMode === 'strict_broker_server' && !vals.boundServer) {
                        const f = engine.getUnderlyingFeedContext ? engine.getUnderlyingFeedContext() : {};
                        vals.boundBrokerKey = f.brokerKey === 'fyers' ? 'fyers' : 'mt5';
                        vals.boundServer = f.server || '';
                        vals.boundAccountId = f.accountId || '';
                    }
                    render();
                };
            });
            overlay.querySelectorAll('[data-pm-bbroker]').forEach((b) => { b.onclick = () => { syncValsFromDom(); vals.boundBrokerKey = b.getAttribute('data-pm-bbroker'); render(); }; });
            overlay.querySelectorAll('[data-pm-capfeed]').forEach((b) => {
                b.onclick = () => {
                    syncValsFromDom();
                    const f = engine.getUnderlyingFeedContext ? engine.getUnderlyingFeedContext() : {};
                    vals.boundBrokerKey = f.brokerKey === 'fyers' ? 'fyers' : 'mt5';
                    vals.boundServer = f.server || '';
                    vals.boundAccountId = f.accountId || '';
                    render();
                };
            });

            if (activeTab === 'cache' && isEdit) {
                const slotEl = overlay.querySelector('#tv-pm-strat-slot');
                if (slotEl) {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'pm-btn strat';
                    const stratCfg = root.TVIndicatorStrategy?.getConfigSync?.(acc.id);
                    btn.textContent = stratCfg && stratCfg.enabled
                        ? `⚡ Strategy: ${stratCfg.indicatorName || 'Active'} (Edit…)`
                        : '⚡ Open Indicator Strategy…';
                    btn.onclick = () => {
                        syncValsFromDom();
                        if (root.TVIndicatorStrategy && typeof root.TVIndicatorStrategy.openModal === 'function') {
                            overlay.style.display = 'none';
                            root.TVIndicatorStrategy.openModal(acc.id, {
                                onClose: () => {
                                    if (document.getElementById(MODAL_ID) === overlay) {
                                        overlay.style.display = 'flex';
                                        render();
                                    }
                                }
                            }).catch(() => {
                                if (document.getElementById(MODAL_ID) === overlay) overlay.style.display = 'flex';
                            });
                        } else if (root.TVIndicatorStrategy && typeof root.TVIndicatorStrategy.attachAccountModalButton === 'function') {
                            root.TVIndicatorStrategy.attachAccountModalButton(overlay, acc);
                            const injected = overlay.querySelector('#tv-pm-strategy');
                            if (injected) injected.click();
                        } else {
                            root.FyersAPI?.showToast?.('Indicator Strategy module is loading — try again in a second.', 'info');
                        }
                    };
                    slotEl.appendChild(btn);
                }
                const loadCov = async (sym) => {
                    const php = root.TVPaperHistoryPrefetch;
                    const t = String(sym || '').trim();
                    if (!php || !t || typeof php.getTickerCoverageSummary !== 'function') return;
                    pfCovTicker = t.toUpperCase(); pfCovLoadedFor = pfCovTicker;
                    pfCovRows = await php.getTickerCoverageSummary(t).catch(() => []);
                    if (document.getElementById(MODAL_ID) === overlay && activeTab === 'cache') render();
                };
                if ((pfCustomTicker || '').trim() && pfCovLoadedFor !== pfCustomTicker.trim().toUpperCase()) loadCov(pfCustomTicker);
                const rfBtn = overlay.querySelector('[data-pm-refresh-pins]');
                if (rfBtn) rfBtn.onclick = async () => {
                    if (root.TVPaperCachePin) {
                        await root.TVPaperCachePin.hydrateAllAccountPins(true);
                        pinRows = root.TVPaperCachePin.getAccountPinReport(acc.id);
                    }
                    await loadCov(pfCustomTicker || pfCovTicker);
                };
                overlay.querySelectorAll('[data-pm-cov-sym]').forEach((el) => {
                    el.onclick = () => { pfCustomTicker = el.getAttribute('data-pm-cov-sym') || pfCustomTicker; loadCov(pfCustomTicker); };
                });
                overlay.querySelectorAll('[data-pm-toggle-gaps]').forEach((el) => {
                    el.onclick = () => { const k = el.getAttribute('data-pm-toggle-gaps') || ''; pfGapExpKey = pfGapExpKey === k ? '' : k; render(); };
                });
                overlay.querySelectorAll('[data-pm-fill-gaps]').forEach((el) => {
                    el.onclick = async () => {
                        const [br, sym, res] = String(el.getAttribute('data-pm-fill-gaps') || '').split('|');
                        if (!br || !sym || !res || !root.TVPaperHistoryPrefetch?.fillSeriesGaps) return;
                        el.disabled = true; el.textContent = 'Filling…';
                        const out = await root.TVPaperHistoryPrefetch.fillSeriesGaps(br, sym, res);
                        if (out.remainingGaps === 0) pfGapExpKey = '';
                        const msg = out.remainingGaps === 0
                            ? `Closed ${out.filled}/${out.total} gap(s) for ${sym} ${res} — 0 remaining`
                            : `Checked ${out.filled}/${out.total} gap(s) for ${sym} ${res} — ${out.remainingGaps} still open${out.errors.length ? ` (${out.errors[0]})` : ''}`;
                        root.FyersAPI?.showToast?.(msg, (out.errors.length || out.remainingGaps > 0) ? 'warning' : 'success', 5000);
                        await loadCov(pfCustomTicker || pfCovTicker);
                    };
                });
                overlay.querySelectorAll('[data-pm-del-series]').forEach((el) => {
                    el.onclick = async () => {
                        const [br, sym, res] = String(el.getAttribute('data-pm-del-series') || '').split('|');
                        if (!br || !sym || !res || !root.TVBarCache?.deleteSeries) return;
                        await root.TVBarCache.deleteSeries(br, sym, res);
                        root.FyersAPI?.showToast?.(`Deleted cached ${res} series for ${sym}`, 'info');
                        await loadCov(pfCustomTicker || pfCovTicker);
                    };
                });
                overlay.querySelectorAll('[data-pm-pin-ticker]').forEach((el) => { el.onclick = async () => { const sym = el.getAttribute('data-pm-pin-ticker'); if (sym && acc && root.TVPaperCachePin?.recordTradeSymbol) { root.TVPaperCachePin.recordTradeSymbol(acc.id, sym); root.FyersAPI?.showToast?.(`Pinned ${sym} forever on "${acc.name}"`, 'success'); render(); await loadCov(sym); } }; });
                const cmBtn = overlay.querySelector('[data-pm-open-cm]');
                if (cmBtn) cmBtn.onclick = () => { root.TVCacheManager?.open?.(); };
                const runPrefetch = async (list) => {
                    const php = root.TVPaperHistoryPrefetch;
                    if (!php || pfRunning || !list.length) {
                        if (!php) root.FyersAPI?.showToast?.('History prefetcher loading — try again in a second.', 'info');
                        return;
                    }
                    if (!pfResSet.size) pfResSet.add('1');
                    pfRunning = true; pfAbort = new AbortController();
                    pfStatus = { doneChunks: 0, totalChunks: 1, skippedCached: 0, fetchedBars: 0, errors: [], current: 'Planning…' };
                    render();
                    try {
                        const res = await php.prefetchTickers({
                            tickers: list, resList: Array.from(pfResSet), depthDays: pfDepthDays, account: acc, signal: pfAbort.signal,
                            onProgress: (st) => { pfStatus = st; if (document.getElementById(MODAL_ID) === overlay && activeTab === 'cache') render(); }
                        });
                        pfStatus = { ...res, current: res.aborted ? 'Stopped' : 'Complete' };
                        await loadCov(list[0] || pfCustomTicker);
                        root.FyersAPI?.showToast?.(`${res.aborted ? 'Stopped' : 'Cached'} ${list.length} ticker(s): +${Number(res.fetchedBars || 0).toLocaleString()} bars (${res.skippedCached} already cached)`, res.errors.length ? 'warning' : 'success', 5000);
                    } finally {
                        pfRunning = false; pfAbort = null;
                        if (document.getElementById(MODAL_ID) === overlay && activeTab === 'cache') render();
                    }
                };
                overlay.querySelectorAll('[data-pm-pf-tf]').forEach((b) => {
                    b.onclick = () => { const r = b.getAttribute('data-pm-pf-tf'); if (pfResSet.has(r) && pfResSet.size > 1) pfResSet.delete(r); else pfResSet.add(r); render(); };
                });
                overlay.querySelectorAll('[data-pm-pf-depth]').forEach((b) => {
                    b.onclick = () => { pfDepthDays = Number(b.getAttribute('data-pm-pf-depth') || 365); render(); };
                });
                const pfSymIn = overlay.querySelector('#tv-pm-pf-sym');
                if (pfSymIn) {
                    pfSymIn.oninput = () => { pfCustomTicker = pfSymIn.value; };
                    pfSymIn.onchange = () => { loadCov(pfSymIn.value); };
                }
                overlay.querySelectorAll('[data-pm-pf-one]').forEach((b) => { b.onclick = () => runPrefetch([b.getAttribute('data-pm-pf-one')]); });
                const pfCustBtn = overlay.querySelector('[data-pm-pf-custom]');
                if (pfCustBtn) pfCustBtn.onclick = () => { const v = String(pfSymIn ? pfSymIn.value : pfCustomTicker).trim(); if (v) runPrefetch([v]); };
                const pfAllBtn = overlay.querySelector('[data-pm-pf-all]');
                if (pfAllBtn) pfAllBtn.onclick = () => runPrefetch(pinRows.map((p) => p.ticker));
                const pfStopBtn = overlay.querySelector('[data-pm-pf-stop]');
                if (pfStopBtn) pfStopBtn.onclick = () => { pfAbort?.abort(); };
            }

            if (activeTab === 'actions' && isEdit) {
                const getAmt = () => Number(overlay.querySelector('#tv-pm-amt')?.value || 0);
                overlay.querySelectorAll('[data-pm-delta]').forEach((b) => {
                    b.onclick = () => {
                        const d = Number(b.getAttribute('data-pm-delta') || 0);
                        if (!d) return;
                        engine.adjustBalance(d, acc.id, null, d > 0 ? 'Quick Deposit' : 'Quick Withdrawal');
                        render();
                    };
                });
                const dep = overlay.querySelector('#tv-pm-dep'); if (dep) dep.onclick = () => { const v = Math.abs(getAmt()); if (v > 0) { engine.adjustBalance(v, acc.id, null, 'Manual Deposit'); render(); } };
                const wdr = overlay.querySelector('#tv-pm-wdr'); if (wdr) wdr.onclick = () => { const v = Math.abs(getAmt()); if (v > 0) { engine.adjustBalance(-v, acc.id, null, 'Manual Withdrawal'); render(); } };
                const sb = overlay.querySelector('#tv-pm-setbal'); if (sb) sb.onclick = () => { const v = getAmt(); if (Number.isFinite(v) && v >= 0) { engine.setBalance(v, acc.id, null, 'Manual Set Balance'); render(); } };

                overlay.querySelectorAll('[data-pm-act]').forEach((b) => {
                    b.onclick = async () => {
                        const act = b.getAttribute('data-pm-act');
                        if (act === 'activate') {
                            if (root.TradingEngine?.setBrokerMode) root.TradingEngine.setBrokerMode('paper', acc.id);
                            else engine.setTabPaperMode?.(true, acc.id);
                            root.FyersAPI?.showToast?.(`Active Paper account: ${acc.name}`, 'success');
                            render();
                        } else if (act === 'duplicate') {
                            syncValsFromDom();
                            const cr = await engine.createAccount({ ...buildPayload(`${String(vals.name || 'Paper Account').trim()} (Copy)`), switchTab: false });
                            root.FyersAPI?.showToast?.(cr && cr.success !== false ? `Duplicated "${vals.name}"` : 'Failed to duplicate account', cr && cr.success !== false ? 'success' : 'error');
                        } else if (act === 'export') {
                            const data = { exportedAt: new Date().toISOString(), account: { id: acc.id, name: acc.name, ...vals }, summary: getSummary(), open: getOpenCounts(), pinnedTickers: pinRows };
                            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url; a.download = `paper-${String(acc.name || acc.id).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
                            a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
                        }
                    };
                });

                const rst = overlay.querySelector('#tv-pm-reset'); if (rst) rst.onclick = () => { confirmKind = 'reset'; render(); };
                const wp = overlay.querySelector('#tv-pm-wipe'); if (wp) wp.onclick = () => { confirmKind = 'wipe'; render(); };
                const dl = overlay.querySelector('#tv-pm-del'); if (dl) dl.onclick = async () => {
                    confirmKind = 'archive'; archiveCounts = null; render();
                    const oc = getOpenCounts();
                    const [hRows, lRows] = dbStore && dbStore.getAllForScope
                        ? await Promise.all([dbStore.getAllForScope('history', acc.id, 'main', 5000).catch(() => []), dbStore.getAllForScope('ledger', acc.id, 'main', 5000).catch(() => [])])
                        : [[], []];
                    archiveCounts = { openN: oc.pos, ordN: oc.ord, histN: Array.isArray(hRows) ? hRows.length : 0, ledN: Array.isArray(lRows) ? lRows.length : 0 };
                    if (document.getElementById(MODAL_ID) === overlay && confirmKind === 'archive') render();
                };
                overlay.querySelectorAll('[data-pm-conf]').forEach((b) => {
                    b.onclick = async () => {
                        const k = b.getAttribute('data-pm-conf');
                        if (k === 'cancel') { confirmKind = null; render(); }
                        else if (k === 'reset') { engine.resetAccount(acc.initialBalance, acc.id); root.FyersAPI?.showToast?.(`Reset "${acc.name}" balance`, 'info'); closeModal(); }
                        else if (k === 'wipe') { await engine.cleanWipeAccount(acc.id, 'all'); root.FyersAPI?.showToast?.(`Clean wiped "${acc.name}"`, 'success'); closeModal(); }
                        else if (k === 'archive') {
                            const r = await engine.deleteAccount(acc.id);
                            if (!r || !r.success) root.FyersAPI?.showToast?.((r && r.error) || 'Failed to archive', 'error');
                            else root.FyersAPI?.showToast?.(`Archived "${acc.name}" — view in Paper → All Accounts → Saved / Deleted Accounts`, 'info', 5500);
                            closeModal();
                        }
                    };
                });
            }
        };

        render();
        document.body.appendChild(overlay);
        if (isEdit && root.TVPaperCachePin && typeof root.TVPaperCachePin.hydrateAllAccountPins === 'function') {
            root.TVPaperCachePin.hydrateAllAccountPins().then(() => {
                pinRows = root.TVPaperCachePin.getAccountPinReport(acc.id);
                if (document.getElementById(MODAL_ID) === overlay && activeTab === 'cache') render();
                else if (document.getElementById(MODAL_ID) === overlay) {
                    const kpiEl = overlay.querySelector('.pm-kpis .pm-kpi:last-child strong');
                    if (kpiEl) kpiEl.textContent = `${pinRows.length} ticker${pinRows.length === 1 ? '' : 's'}`;
                }
            }).catch(() => {});
        }
    }

    const api = { open, curPresets, getBalanceDeltas };
    if (root) root.TVPaperAccountModal = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
