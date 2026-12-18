/**
 * Modular Split / Batch ×N order helper for the side Order Ticket.
 * Keeps trade_ui.js lean while exposing high-speed MQL5 Async batch execution.
 */
(function (globalScope) {
    'use strict';

    const PRESETS = [1, 5, 10, 25, 50, 100];
    const MAX_BATCH_COUNT = 1000;

    function clampCount(val) {
        const n = Math.floor(Number(val));
        if (!Number.isFinite(n) || n < 1) return 1;
        return Math.min(MAX_BATCH_COUNT, n);
    }

    function canShowForTicket(ui) {
        if (!ui) return false;
        const te = globalScope.TradingEngine;
        const bKey = (te && typeof te.getActiveBrokerKey === 'function') ? te.getActiveBrokerKey(ui.currentSymbol) : '';
        if (bKey === 'fyers') return false;
        const execMode = (te && typeof te.getExecutionMode === 'function') ? te.getExecutionMode(ui.currentSymbol) : '';
        if (execMode === 'fyers') return false;
        return ui.orderType === 'market';
    }

    function getCount(ui) {
        if (!canShowForTicket(ui)) return 1;
        return clampCount(ui._ticketBatchCount || 1);
    }

    function renderControlHtml(ui, theme) {
        if (!canShowForTicket(ui)) return '';
        const count = getCount(ui);
        const te = globalScope.TradingEngine;
        const bKey = (te && typeof te.getActiveBrokerKey === 'function') ? te.getActiveBrokerKey(ui.currentSymbol) : '';
        const mt5Acc = (bKey === 'mt5' && globalScope.MT5API && typeof globalScope.MT5API.getActiveAccount === 'function')
            ? globalScope.MT5API.getActiveAccount()
            : null;
        const asyncReady = Boolean(mt5Acc && mt5Acc.trade_allowed && mt5Acc.async_bridge && mt5Acc.async_bridge.ready);
        const modeChip = bKey === 'mt5'
            ? `<span style="padding:1px 6px;border-radius:999px;font-size:10px;font-weight:700;background:${asyncReady ? 'rgba(8,153,129,0.14)' : 'rgba(100,116,139,0.12)'};color:${asyncReady ? '#089981' : theme.textMuted};">${asyncReady ? '⚡ MQL5 Async' : 'MT5 Sync'}</span>`
            : '';
        const chipHtml = PRESETS.map((n) => {
            const on = count === n;
            return `<button type="button" class="tv-ticket-batch-chip" data-batch-n="${n}" aria-pressed="${on ? 'true' : 'false'}" style="height:22px;padding:0 7px;border-radius:5px;border:1px solid ${on ? '#2962ff' : theme.border};background:${on ? 'rgba(41,98,255,0.14)' : theme.inputBg};color:${on ? '#2962ff' : theme.text};font-size:11px;font-weight:${on ? '800' : '600'};cursor:pointer;">${n === 1 ? '1×' : `×${n}`}</button>`;
        }).join('');
        return `
            <div id="tv-ticket-batch-row" style="margin-bottom:9px;padding:7px 9px;border-radius:6px;border:1px solid ${count > 1 ? '#2962ff' : theme.border};background:${count > 1 ? 'rgba(41,98,255,0.06)' : 'transparent'};">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
                    <span style="font-size:11px;font-weight:700;color:${theme.text};">Orders Split</span>
                    ${modeChip}
                </div>
                <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                    ${chipHtml}
                    <input id="tv-ticket-batch-input" type="number" min="1" max="${MAX_BATCH_COUNT}" step="1" value="${count}" aria-label="Split order count" style="width:52px;height:22px;padding:0 5px;border-radius:5px;border:1px solid ${theme.border};background:${theme.inputBg};color:${theme.text};font-size:11px;font-weight:700;text-align:center;margin-left:auto;" />
                </div>
            </div>
        `;
    }

    function bindEvents(ui, panel) {
        if (!ui || !panel) return;
        panel.querySelectorAll('.tv-ticket-batch-chip').forEach((btn) => {
            btn.onclick = () => {
                ui._ticketBatchCount = clampCount(btn.getAttribute('data-batch-n'));
                ui.renderSideOrderTicket?.();
            };
        });
        const inp = panel.querySelector('#tv-ticket-batch-input');
        if (inp) {
            inp.onchange = () => {
                ui._ticketBatchCount = clampCount(inp.value);
                ui.renderSideOrderTicket?.();
            };
            inp.oninput = () => {
                const n = clampCount(inp.value);
                if (n !== ui._ticketBatchCount) {
                    ui._ticketBatchCount = n;
                    ui.updateTicketButtonSummary?.();
                }
            };
        }
    }

    function formatTitle(ui, isBuy) {
        const count = getCount(ui);
        const action = isBuy ? 'Buy' : 'Sell';
        if (count > 1 && ui.orderType === 'market') return `${action} ${count}× Market`;
        return null;
    }

    function formatSubtitle(ui, isBuy, displaySymbol, bidFormatted, askFormatted) {
        const count = getCount(ui);
        if (count <= 1 || ui.orderType !== 'market') return null;
        const cleanSym = ui._normalizeSymbolKey ? ui._normalizeSymbolKey(displaySymbol) : String(displaySymbol || '').split(':').pop();
        const refPrice = isBuy ? askFormatted : bidFormatted;
        const totLots = Number((Number(ui.lots || 0) * count).toFixed(4));
        return `${count} × ${ui.lots} ${cleanSym} (${totLots} total) @ ${refPrice} MKT`;
    }

    async function executeIfBatch(ui, { symbol, type, lots, sl = 0, tp = 0, hideSl = false, hideTp = false, entryTimeframe = null, btn = null } = {}) {
        const count = getCount(ui);
        if (count <= 1) return null;
        if (!globalScope.TVMt5BulkClose && typeof globalScope.TVLazyLoadFeature === 'function') {
            try { await globalScope.TVLazyLoadFeature('features/mt5_bulk_close.js?v=20261218bulk2'); } catch (_) {}
        }
        const sideU = String(type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const orders = Array.from({ length: count }, (_, idx) => ({
            symbol,
            type: sideU,
            lots: Number(lots),
            sl: Number(sl) || 0,
            tp: Number(tp) || 0,
            hideSl: Boolean(hideSl && sl > 0),
            hideTp: Boolean(hideTp && tp > 0),
            comment: `TV Batch #${idx + 1}`,
            entryTimeframe: entryTimeframe || ui._getActiveChartResolution?.() || null
        }));
        try {
            if (globalScope.TVMt5BulkClose && typeof globalScope.TVMt5BulkClose.executeTrackedBatchPlace === 'function') {
                return await globalScope.TVMt5BulkClose.executeTrackedBatchPlace(ui, { orders });
            }
            if (globalScope.TradingEngine && typeof globalScope.TradingEngine.placeBatchOrders === 'function') {
                return await globalScope.TradingEngine.placeBatchOrders({ orders });
            }
            return { success: false, error: 'Batch executor unavailable', placed_count: 0, failed_count: count };
        } finally {
            if (btn) btn.style.opacity = '1';
            ui._ticketBatchCount = 1;
            if (ui.isOrderTicketOpen && typeof ui.renderSideOrderTicket === 'function') ui.renderSideOrderTicket();
        }
    }

    globalScope.TVMt5BatchTicket = {
        PRESETS,
        MAX_BATCH_COUNT,
        clampCount,
        canShowForTicket,
        getCount,
        renderControlHtml,
        bindEvents,
        formatTitle,
        formatSubtitle,
        executeIfBatch
    };
})(typeof window !== 'undefined' ? window : globalThis);
