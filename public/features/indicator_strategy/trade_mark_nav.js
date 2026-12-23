/**
 * Trade Mark HUD Prev/Next/First/Last Navigator (`window.TVTradeMarkNav`)
 * -----------------------------------------------------------------------
 * Extends `#tv-hist-clear-overlay` (zero duplication of chart drawing code) with:
 *   - Full pagination: `⏮` (First), `◀ Prev`, `i / N`, `Next ▶`, `⏭` (Last)
 *   - Cross-page History stepping when viewing paginated Paper/MT5/Fyers tables
 *   - `« Load Older` button for TV Chart Only chains: shifts chart left like manual
 *     scroll so TradingView lazy-loads older candles & plotted strategy signals
 *   - Keyboard shortcuts: `Home` (first), `End` (last), `[` (prev), `]` (next)
 */
(function (root) {
    'use strict';

    let _chainNav = null; // { list, idx, symbol, stratName, brokerKey, snap, loadingOlder }
    let _keyWired = false;
    const NAV_ID = 'tv-tmn-row';

    function chainToTradeItem(chain, fallbackSym, stratName) {
        if (!chain) return null;
        const entries = Array.isArray(chain.entries) ? chain.entries : [];
        const exits = Array.isArray(chain.exits) ? chain.exits : [];
        const firstEn = entries[0] || {};
        const lastEx = exits.length ? exits[exits.length - 1] : null;
        const isLong = String(chain.direction || '').toUpperCase() === 'LONG';
        const sideTok = isLong ? 'BUY' : 'SELL';
        const isOpen = String(chain.status || '').toUpperCase() === 'OPEN';
        const openMs = Number(chain.startTime || firstEn.time || 0);
        const closeMs = isOpen ? 0 : Number(chain.endTime || lastEx?.time || 0);
        const sym = String(chain.symbol || fallbackSym || '').trim();
        const qty = Number(chain.totalEntryQty || firstEn.qty || 0.01);
        const pnl = Number(isOpen ? (chain.unrealizedPnL || 0) : (chain.netPnL || 0));
        return {
            kind: 'trade',
            symbol: sym,
            rawSymbol: sym,
            type: sideTok,
            side: sideTok,
            action: sideTok,
            direction: isLong ? 'LONG' : 'SHORT',
            openTime: openMs,
            closeTime: closeMs,
            time: closeMs || openMs,
            open_price: Number(chain.avgEntryPrice || firstEn.price || 0),
            close_price: (!isOpen && lastEx) ? Number(lastEx.price || 0) : 0,
            volume: qty,
            lots: qty,
            qty,
            tradedQty: qty,
            profit: pnl,
            ticket: chain.chainId || `C${chain.chainNumber || ''}`,
            comment: `[CHAIN #${chain.chainNumber || ''}${chain.chainId ? ' ' + chain.chainId : ''}]${stratName ? ' ' + stratName : ''}`,
            _fromChain: chain,
        };
    }

    function matchTradeIndex(list, tradeItem) {
        if (!Array.isArray(list) || !tradeItem) return -1;
        const exact = list.indexOf(tradeItem);
        if (exact >= 0) return exact;
        const tOpen = Number(tradeItem.openTime || 0);
        const tClose = Number(tradeItem.closeTime || tradeItem.time || 0);
        const tSym = String(tradeItem.rawSymbol || tradeItem.symbol || '').split(':').pop().toUpperCase();
        const tTkt = String(tradeItem.ticket || tradeItem.positionId || '');
        return list.findIndex((it) => {
            if (!it) return false;
            if (tTkt && String(it.ticket || it.positionId || '') === tTkt) return true;
            const sym = String(it.rawSymbol || it.symbol || '').split(':').pop().toUpperCase();
            return sym === tSym && Number(it.openTime || 0) === tOpen && Number(it.closeTime || it.time || 0) === tClose;
        });
    }

    function syncLatestChains() {
        if (!_chainNav || !_chainNav.stratName || _chainNav.isCompare) return;
        const sim = root.StrategyEngine?.resultsByStrategy?.get?.(_chainNav.stratName);
        if (!sim) return;
        const latest = [...(sim.openChains || []), ...(sim.closedChains || [])];
        if (!latest.length) return;
        const curCh = _chainNav.list[_chainNav.idx];
        _chainNav.list = latest;
        if (curCh) {
            const found = latest.findIndex((c) => c && c.startTime === curCh.startTime && c.direction === curCh.direction);
            if (found >= 0) _chainNav.idx = found;
            else _chainNav.idx = Math.max(0, Math.min(latest.length - 1, _chainNav.idx));
        }
    }

    function jumpToChainIndex(targetIdx) {
        if (!_chainNav || !_chainNav.list.length) return false;
        syncLatestChains();
        const bp = root.TVBrokerPanel;
        if (!bp?.jumpChartToTrade) return false;
        const safe = Math.max(0, Math.min(_chainNav.list.length - 1, Math.floor(Number(targetIdx || 0))));
        _chainNav.idx = safe;
        const ch = _chainNav.list[safe];
        const item = chainToTradeItem(ch, _chainNav.symbol, _chainNav.stratName);
        if (!item) return false;
        const snap = _chainNav.snap || bp.getBrokerSnapshot?.(_chainNav.brokerKey || 'paper');
        bp.jumpChartToTrade(item, true, snap, null);
        return true;
    }

    function stepChain(dir) {
        if (!_chainNav || !_chainNav.list.length) return false;
        return jumpToChainIndex((_chainNav.idx + dir + _chainNav.list.length) % _chainNav.list.length);
    }

    let _loadingOlderDirect = false;
    async function loadOlderOnChart(stratName, btnEl, opts = {}) {
        const navState = opts.navState || null;
        if (navState ? navState.loadingOlder : _loadingOlderDirect) return false;
        const ch = root.tvWidget?.activeChart?.();
        const br = root.TVStrategyTesterBridge;
        if (!ch || typeof ch.getVisibleRange !== 'function' || typeof ch.setVisibleRange !== 'function') {
            root.FyersAPI?.showToast?.('Chart viewport unavailable for loading older bars', 'warning', 2200);
            return false;
        }
        if (navState) navState.loadingOlder = true;
        else _loadingOlderDirect = true;
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Loading…'; }
        const buf = stratName ? br?.getBuffer?.(stratName) : null;
        const prevSigCnt = buf?.chartSignals?.length || 0;
        const prevSim = stratName ? root.StrategyEngine?.resultsByStrategy?.get?.(stratName) : null;
        const prevChainCnt = navState ? navState.list.length : ((prevSim?.openChains?.length || 0) + (prevSim?.closedChains?.length || 0));
        let firstBarSec = 0;
        try {
            const bars = ch?._chartWidget?.model?.()?.mainSeries?.()?.bars?.();
            firstBarSec = Number(bars?.first?.()?.value?.[0] || 0);
        } catch (_) {}
        const prevBarsCnt = (() => { try { return Number(ch?._chartWidget?.model?.()?.mainSeries?.()?.bars?.()?.size?.() || 0); } catch (_) { return 0; } })();
        try {
            const vr = ch.getVisibleRange() || {};
            const resSec = (() => {
                try {
                    const r = String(ch.resolution?.() || '5');
                    return root.StrategyEngine?.getResolutionInSeconds?.(r) || root.TVChartPlotGuard?.resolutionToSecSafe?.(r) || 300;
                } catch (_) { return 300; }
            })();
            const maxStepSec = Math.max(86400 * 3, resSec * 5000);
            const spanSec = Math.max(3600, Math.round(Number(vr.to || 0) - Number(vr.from || 0)) || 86400);
            const oldestChain = navState?.list?.[navState.list.length - 1];
            const oldestSec = Math.floor(Number(oldestChain?.startTime || 0) / 1000) || Number(vr.from || 0);
            const leftEdge = firstBarSec > 0 ? Math.min(Number(vr.from || firstBarSec), firstBarSec) : Math.min(Number(vr.from || oldestSec), oldestSec);
            const targetTo = Math.max(60, leftEdge);
            const targetFrom = Math.max(0, targetTo - Math.min(Math.max(spanSec * 2, 86400 * 3), maxStepSec));
            // Shift viewport past left edge to trigger TradingView's native scroll lazy-load
            ch.setVisibleRange({ from: targetFrom, to: targetTo });
            const t0 = Date.now();
            while (Date.now() - t0 < 10000) {
                await new Promise((r) => setTimeout(r, 300));
                const inFlight = Number(root._tvGetBarsInFlight || 0);
                const nowSigCnt = buf?.chartSignals?.length || 0;
                const nowBarsCnt = (() => { try { return Number(ch?._chartWidget?.model?.()?.mainSeries?.()?.bars?.()?.size?.() || 0); } catch (_) { return 0; } })();
                if ((nowSigCnt > prevSigCnt || nowBarsCnt > prevBarsCnt) && inFlight === 0 && Date.now() - t0 > 900) break;
                if (inFlight === 0 && Date.now() - t0 > 2600) break;
            }
            const sim = stratName ? root.StrategyEngine?.resultsByStrategy?.get?.(stratName) : null;
            const rebuilt = sim ? [...(sim.openChains || []), ...(sim.closedChains || [])] : [];
            if (rebuilt.length > prevChainCnt) {
                if (navState) {
                    navState.list = rebuilt;
                    jumpToChainIndex(Math.min(rebuilt.length - 1, prevChainCnt));
                }
                const delta = rebuilt.length - prevChainCnt;
                root.FyersAPI?.showToast?.(`Loaded +${delta} older chain(s) (${rebuilt.length} total)`, 'success', 2600);
                return true;
            }
            root.FyersAPI?.showToast?.(
                Number(root._tvGetBarsInFlight || 0) > 0
                    ? 'Still loading older bars from broker/cache — wait a moment and click Load Older again'
                    : 'Reached oldest loaded chart data (or try Load Older again to scroll further)',
                'info',
                2800
            );
            return false;
        } finally {
            if (navState) navState.loadingOlder = false;
            else _loadingOlderDirect = false;
            if (btnEl && btnEl.isConnected) { btnEl.disabled = false; btnEl.textContent = '« Load Older'; }
        }
    }

    async function loadOlderChartChains(btnEl) {
        if (!_chainNav || _chainNav.loadingOlder) return false;
        return loadOlderOnChart(_chainNav.stratName, btnEl, { navState: _chainNav });
    }

    function getNavContext(flowMeta, brokerKey) {
        const bp = root.TVBrokerPanel;
        const item = flowMeta?.tradeItem || null;
        if (_chainNav && item && item._fromChain && _chainNav.list.length > 0) {
            syncLatestChains();
            const canLoadOlder = Boolean(_chainNav.stratName && root.TVStrategyTesterBridge?.getSignalSource?.(_chainNav.stratName) === 'tv_chart');
            return {
                mode: 'chain',
                label: 'Chain',
                idx: _chainNav.idx,
                total: _chainNav.list.length,
                canLoadOlder,
                jump: (i) => jumpToChainIndex(i),
                step: (dir) => stepChain(dir),
                extraLabel: (() => {
                    const ch = _chainNav.list[_chainNav.idx];
                    return ch?.chainId ? String(ch.chainId) : '';
                })(),
            };
        }
        if (item && !item._fromChain) _chainNav = null;
        if (item && item.isPosition) {
            const posList = Array.isArray(bp?._renderedPositionRows) ? bp._renderedPositionRows : [];
            const pIdx = matchTradeIndex(posList, item);
            const fhr = root.TVFyersHistoryReconcile;
            if (pIdx >= 0 && posList.length > 0 && fhr?.positionToTradeItem) {
                const snap = flowMeta?.snap || bp.getBrokerSnapshot?.(brokerKey);
                const jumpPos = (i) => {
                    const safe = Math.max(0, Math.min(posList.length - 1, i));
                    const pItem = fhr.positionToTradeItem(posList[safe], { panel: bp, brokerKey, snap });
                    if (pItem && pItem.openTime > 0) bp.jumpChartToTrade(pItem, true, snap, null);
                };
                return {
                    mode: 'position',
                    label: 'Position',
                    idx: pIdx,
                    total: posList.length,
                    canLoadOlder: false,
                    extraLabel: posList[pIdx]?.ticket ? `#${posList[pIdx].ticket}` : '',
                    jump: jumpPos,
                    step: (dir) => jumpPos((pIdx + dir + posList.length) % posList.length),
                };
            }
        }
        const rows = Array.isArray(bp?._renderedHistoryRows) ? bp._renderedHistoryRows : [];
        const idx = matchTradeIndex(rows, item);
        if (idx >= 0 && rows.length > 0) {
            const snap = flowMeta?.snap || bp.getBrokerSnapshot?.(brokerKey);
            const jumpOrder = (i) => {
                const safe = Math.max(0, Math.min(rows.length - 1, i));
                if (rows[safe]) bp.jumpChartToTrade(rows[safe], Boolean(bp._renderedHistoryIsPaired), snap, null);
            };
            return {
                mode: 'order',
                label: 'Order',
                idx,
                total: rows.length,
                canLoadOlder: false,
                extraLabel: '',
                jump: jumpOrder,
                step: (dir) => jumpOrder((idx + dir + rows.length) % rows.length),
            };
        }
        return null;
    }

    function openChainOnChart(chains, idx, opts = {}) {
        const list = (Array.isArray(chains) ? chains : []).filter(Boolean);
        if (!list.length) return false;
        const bp = root.TVBrokerPanel;
        if (!bp?.jumpChartToTrade) return false;
        const safeIdx = Math.max(0, Math.min(list.length - 1, Math.floor(Number(idx || 0))));
        const brokerKey = opts.brokerKey || 'paper';
        _chainNav = {
            list,
            idx: safeIdx,
            symbol: String(opts.symbol || '').trim(),
            stratName: String(opts.stratName || '').trim(),
            brokerKey,
            snap: opts.snap || bp.getBrokerSnapshot?.(brokerKey) || null,
            isCompare: Boolean(opts.isCompare),
            loadingOlder: false,
        };
        return jumpToChainIndex(safeIdx);
    }

    let _lastAttach = null; // { overlayEl, flowMeta, brokerKey }
    function wireEvents() {
        if (_keyWired || typeof window === 'undefined') return;
        _keyWired = true;
        window.addEventListener('keydown', (e) => {
            const map = { '[': '[data-tmn-act="older"]', ']': '[data-tmn-act="newer"]', Home: '[data-tmn-act="oldest"]', End: '[data-tmn-act="newest"]' };
            const sel = map[e.key];
            if (!sel) return;
            const tg = e.target;
            if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT' || tg.isContentEditable)) return;
            const ov = document.getElementById('tv-hist-clear-overlay');
            const btn = ov?.querySelector(sel);
            if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
        });
        // Live-refresh HUD counter & re-enable `Last ⏭` when TV lazy-loads older chains
        window.addEventListener('strategy_performance_updated', () => {
            if (!_chainNav || !_lastAttach?.overlayEl?.isConnected) return;
            const prevLen = _chainNav.list.length;
            const prevIdx = _chainNav.idx;
            syncLatestChains();
            if (_chainNav.list.length !== prevLen || _chainNav.idx !== prevIdx) {
                attach(_lastAttach.overlayEl, _lastAttach.flowMeta, _lastAttach.brokerKey);
            }
        });
    }

    function attach(overlayEl, flowMeta, brokerKey) {
        if (!overlayEl || typeof document === 'undefined') return false;
        wireEvents();
        _lastAttach = { overlayEl, flowMeta, brokerKey };
        overlayEl.querySelector(`#${NAV_ID}`)?.remove();
        const nav = getNavContext(flowMeta, brokerKey);
        if (!nav || (nav.total < 2 && !nav.canLoadOlder)) return false;
        // Unified chronological numbering matching chart X-axis & Chains table:
        // list[0] = Newest (#N), list[total-1] = Oldest (#1).
        const rank = nav.total - nav.idx;
        const posTag = nav.idx === 0 ? ' · Newest' : (nav.idx === nav.total - 1 ? ' · Oldest' : '');
        const bs = 'height:22px;min-block-size:22px;padding:0 7px;font-size:10.5px;font-weight:700;border-radius:5px;cursor:pointer;';
        const row = document.createElement('div');
        row.id = NAV_ID;
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:4px;margin-top:5px;padding-top:5px;border-top:1px solid rgba(128,134,155,0.22);font-size:10.5px;flex-wrap:wrap;';
        row.innerHTML = `
            <span style="display:inline-flex;gap:3px;">
                <button type="button" class="tv-bp-btn" data-tmn-act="oldest" title="Jump to Oldest loaded ${nav.label} #1 (Home)" style="${bs}" ${nav.idx >= nav.total - 1 ? 'disabled' : ''}>⏮ #1</button>
                <button type="button" class="tv-bp-btn" data-tmn-act="older" title="Step Older / Left on chart ([)" style="${bs}" ${nav.idx >= nav.total - 1 ? 'disabled' : ''}>◀ Older</button>
            </span>
            <span style="font-weight:700;font-variant-numeric:tabular-nums;opacity:0.9;padding:0 4px;">${nav.label} #${rank} / ${nav.total}${posTag}${nav.extraLabel ? ` · ${nav.extraLabel}` : ''}</span>
            <span style="display:inline-flex;gap:3px;">
                <button type="button" class="tv-bp-btn" data-tmn-act="newer" title="Step Newer / Right on chart (])" style="${bs}" ${nav.idx <= 0 ? 'disabled' : ''}>Newer ▶</button>
                <button type="button" class="tv-bp-btn" data-tmn-act="newest" title="Jump to Newest ${nav.label} #${nav.total} (End)" style="${bs}" ${nav.idx <= 0 ? 'disabled' : ''}>#${nav.total} ⏭</button>
                ${nav.canLoadOlder ? `<button type="button" class="tv-bp-btn" data-tmn-act="load-older" title="Scroll chart left to lazy-load older candles & plotted strategy signals" style="${bs}color:#1d4ed8;border-color:rgba(37,99,235,0.35);">« Load Older</button>` : ''}
            </span>
        `;
        row.querySelector('[data-tmn-act="oldest"]').onclick = (e) => { e.stopPropagation(); nav.jump(nav.total - 1); };
        row.querySelector('[data-tmn-act="older"]').onclick = (e) => { e.stopPropagation(); if (nav.idx < nav.total - 1) nav.jump(nav.idx + 1); };
        row.querySelector('[data-tmn-act="newer"]').onclick = (e) => { e.stopPropagation(); if (nav.idx > 0) nav.jump(nav.idx - 1); };
        row.querySelector('[data-tmn-act="newest"]').onclick = (e) => { e.stopPropagation(); nav.jump(0); };
        const olderBtn = row.querySelector('[data-tmn-act="load-older"]');
        if (olderBtn) olderBtn.onclick = (e) => { e.stopPropagation(); loadOlderChartChains(olderBtn); };
        overlayEl.appendChild(row);
        return true;
    }

    const api = {
        chainToTradeItem,
        matchTradeIndex,
        openChainOnChart,
        jumpToChainIndex,
        stepChain,
        loadOlderOnChart,
        loadOlderChartChains,
        clearChainNav: () => { _chainNav = null; _lastAttach = null; },
        attach,
    };
    if (root) root.TVTradeMarkNav = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
