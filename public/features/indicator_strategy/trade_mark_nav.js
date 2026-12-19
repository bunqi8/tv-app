/**
 * Trade Mark HUD Prev/Next Order & Chain Navigator (`window.TVTradeMarkNav`)
 * --------------------------------------------------------------------------
 * Extends `#tv-hist-clear-overlay` (zero duplication of chart drawing code) with:
 *   - `◀ Prev Order` / `#i / N` / `Next Order ▶` for History trades
 *   - `◀ Prev Chain` / `#i / N` / `Next Chain ▶` for Strategy Chains (Single & Compare)
 *   - Optional keyboard shortcuts: `[` (prev) / `]` (next) when overlay is open
 */
(function (root) {
    'use strict';

    let _chainNav = null; // { list: [], idx: 0, symbol: '', stratName: '', brokerKey: 'paper', snap: null, isCompare: false }
    let _keyWired = false;
    const NAV_ID = 'tv-tmn-row';

    function chainToTradeItem(chain, fallbackSym, stratName) {
        if (!chain) return null;
        const entries = Array.isArray(chain.entries) ? chain.entries : [];
        const exits = Array.isArray(chain.exits) ? chain.exits : [];
        const firstEn = entries[0] || {};
        const lastEx = exits.length ? exits[exits.length - 1] : null;
        const isLong = String(chain.direction || '').toUpperCase() === 'LONG';
        const openMs = Number(chain.startTime || firstEn.time || 0);
        const closeMs = Number((chain.status === 'OPEN' ? 0 : (chain.endTime || lastEx?.time)) || 0);
        const sym = String(chain.symbol || fallbackSym || '').trim();
        const qty = Number(chain.totalEntryQty || firstEn.qty || 0.01);
        const pnl = Number(chain.status === 'OPEN' ? (chain.unrealizedPnL || 0) : (chain.netPnL || 0));
        return {
            kind: 'trade',
            symbol: sym,
            rawSymbol: sym,
            side: isLong ? 'BUY' : 'SELL',
            openTime: openMs,
            closeTime: closeMs || openMs,
            time: closeMs || openMs,
            open_price: Number(chain.avgEntryPrice || firstEn.price || 0),
            close_price: lastEx ? Number(lastEx.price || 0) : Number(chain.avgEntryPrice || firstEn.price || 0),
            volume: qty,
            lots: qty,
            qty,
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

    function getNavContext(flowMeta, brokerKey) {
        const bp = root.TVBrokerPanel;
        const item = flowMeta?.tradeItem || null;
        if (_chainNav && item && item._fromChain && _chainNav.list.length > 0) {
            return {
                mode: 'chain',
                label: 'Chain',
                idx: _chainNav.idx,
                total: _chainNav.list.length,
                step: (dir) => stepChain(dir),
                extraLabel: (() => {
                    const ch = _chainNav.list[_chainNav.idx];
                    return ch ? `#${ch.chainNumber || (_chainNav.idx + 1)}${ch.chainId ? ' ' + ch.chainId : ''}` : '';
                })(),
            };
        }
        // Clear stale chain mode when user jumps to a regular History order
        if (item && !item._fromChain) _chainNav = null;
        const rows = Array.isArray(bp?._renderedHistoryRows) ? bp._renderedHistoryRows : [];
        const idx = matchTradeIndex(rows, item);
        if (idx >= 0 && rows.length > 1) {
            const snap = flowMeta?.snap || bp.getBrokerSnapshot?.(brokerKey);
            return {
                mode: 'order',
                label: 'Order',
                idx,
                total: rows.length,
                extraLabel: '',
                step: (dir) => {
                    const nextIdx = (idx + dir + rows.length) % rows.length;
                    const nextItem = rows[nextIdx];
                    if (nextItem) bp.jumpChartToTrade(nextItem, Boolean(bp._renderedHistoryIsPaired), snap, null);
                },
            };
        }
        return null;
    }

    function stepChain(dir) {
        if (!_chainNav || !_chainNav.list.length) return false;
        const bp = root.TVBrokerPanel;
        if (!bp?.jumpChartToTrade) return false;
        const total = _chainNav.list.length;
        const nextIdx = (_chainNav.idx + dir + total) % total;
        _chainNav.idx = nextIdx;
        const ch = _chainNav.list[nextIdx];
        const item = chainToTradeItem(ch, _chainNav.symbol, _chainNav.stratName);
        if (!item) return false;
        const snap = _chainNav.snap || bp.getBrokerSnapshot?.(_chainNav.brokerKey || 'paper');
        bp.jumpChartToTrade(item, true, snap, null);
        return true;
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
        };
        const item = chainToTradeItem(list[safeIdx], _chainNav.symbol, _chainNav.stratName);
        if (!item) return false;
        bp.jumpChartToTrade(item, true, _chainNav.snap, null);
        return true;
    }

    function wireKeys() {
        if (_keyWired || typeof window === 'undefined') return;
        _keyWired = true;
        window.addEventListener('keydown', (e) => {
            if (e.key !== '[' && e.key !== ']') return;
            const tg = e.target;
            if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT' || tg.isContentEditable)) return;
            const ov = document.getElementById('tv-hist-clear-overlay');
            if (!ov) return;
            const btn = ov.querySelector(e.key === '[' ? '[data-tmn-dir="-1"]' : '[data-tmn-dir="1"]');
            if (btn) { e.preventDefault(); btn.click(); }
        });
    }

    function attach(overlayEl, flowMeta, brokerKey) {
        if (!overlayEl || typeof document === 'undefined') return false;
        wireKeys();
        overlayEl.querySelector(`#${NAV_ID}`)?.remove();
        const nav = getNavContext(flowMeta, brokerKey);
        if (!nav || nav.total < 2) return false;
        const row = document.createElement('div');
        row.id = NAV_ID;
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px;padding-top:5px;border-top:1px solid rgba(128,134,155,0.22);font-size:10.5px;';
        row.innerHTML = `
            <button type="button" class="tv-bp-btn" data-tmn-dir="-1" title="Previous ${nav.label} ([)" style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;font-weight:700;border-radius:5px;cursor:pointer;">◀ Prev ${nav.label}</button>
            <span style="font-weight:700;font-variant-numeric:tabular-nums;opacity:0.85;">${nav.label} ${nav.idx + 1} / ${nav.total}${nav.extraLabel ? ` · ${nav.extraLabel}` : ''}</span>
            <button type="button" class="tv-bp-btn" data-tmn-dir="1" title="Next ${nav.label} (])" style="height:22px;min-block-size:22px;padding:0 8px;font-size:10.5px;font-weight:700;border-radius:5px;cursor:pointer;">Next ${nav.label} ▶</button>
        `;
        row.querySelector('[data-tmn-dir="-1"]').onclick = (e) => { e.stopPropagation(); nav.step(-1); };
        row.querySelector('[data-tmn-dir="1"]').onclick = (e) => { e.stopPropagation(); nav.step(1); };
        overlayEl.appendChild(row);
        return true;
    }

    const api = {
        chainToTradeItem,
        matchTradeIndex,
        openChainOnChart,
        stepChain,
        clearChainNav: () => { _chainNav = null; },
        attach,
    };
    if (root) root.TVTradeMarkNav = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
