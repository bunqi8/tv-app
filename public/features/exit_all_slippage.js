(function () {
    'use strict';

    /**
     * Lazy-loaded Exit All Slippage tracker, persistent notice bar, and Exit All Receipt modal.
     * Loaded post-chartReady to keep trade_ui.js under the Chart-First boot budget.
     */
    function snapshotPositions(ui, positions) {
        const chartSym = ui._normalizeCleanSymbol(ui.currentSymbol);
        const liveBid = Number(ui.currentBid || 0);
        const liveAsk = Number(ui.currentAsk || 0);
        return (positions || []).map((p) => {
            const rawType = p.type;
            const isBuy = typeof rawType === 'number' ? rawType === 0 : !/SELL|SHORT|^1$/i.test(String(rawType ?? 'BUY').trim());
            const symClean = ui._normalizeCleanSymbol(p.symbol || ui.currentSymbol);
            const dec = ui._getSymbolDecimals(p.symbol || ui.currentSymbol);
            const expectedExitPx = (chartSym && symClean === chartSym)
                ? ((isBuy ? liveBid : liveAsk) || Number(p.current_price || 0))
                : Number(p.current_price || 0);
            const expectedGrossPnl = (chartSym && symClean === chartSym && expectedExitPx > 0 && typeof ui._estimatePositionPnlAtPrice === 'function')
                ? ui._estimatePositionPnlAtPrice(p, expectedExitPx)
                : Number(p.profit || 0);
            return {
                ticket: String(p.ticket),
                symbol: symClean || 'TRADE',
                isBuy,
                lots: Number(p.lots || 0),
                dec,
                pos: p,
                expectedExitPx,
                expectedGrossPnl
            };
        });
    }

    function summarizeSlippage(ui, { preSnapshots = [], closeResponses = [], currencySym = '$', balanceBefore = null, balanceAfter = null } = {}) {
        let closedCount = 0;
        let measuredCount = 0;
        let totalExpectedGross = 0;
        let totalExpectedAllClosed = 0;
        let totalActualGross = 0;
        let totalSlippageMoney = 0;
        let totalSlippagePts = 0;
        let ptsCount = 0;
        const breakdown = [];
        const items = [];

        const byTicket = new Map();
        (closeResponses || []).forEach((r) => {
            if (r && r.success !== false && r.ticket != null) {
                byTicket.set(String(r.ticket), r);
            }
        });

        let carryClosed = 0;
        (preSnapshots || []).forEach((pre, idx) => {
            const res = byTicket.get(pre.ticket) || closeResponses[idx];
            if (!res || res.success === false) return;
            closedCount++;
            if (Number.isFinite(pre.expectedGrossPnl)) {
                totalExpectedAllClosed += pre.expectedGrossPnl;
            }
            if (pre.pos) {
                carryClosed += Number(pre.pos.swap || 0);
            }

            const fillPx = Number(res.fill_price || res.fillPrice || 0);
            let actualGross = null;
            if (res.realized_profit != null && Number.isFinite(Number(res.realized_profit))) {
                actualGross = Number(res.realized_profit);
            } else if (fillPx > 0 && pre.pos && typeof ui._estimatePositionPnlAtPrice === 'function') {
                actualGross = ui._estimatePositionPnlAtPrice(pre.pos, fillPx);
            } else if (res.pre_profit != null && Number.isFinite(Number(res.pre_profit))) {
                actualGross = Number(res.pre_profit);
            }

            const point = Number(res.point || 0);
            let clickToFillPts = null;
            if (fillPx > 0 && pre.expectedExitPx > 0 && point > 0) {
                const sign = pre.isBuy ? 1 : -1;
                clickToFillPts = ((fillPx - pre.expectedExitPx) * sign) / point;
                totalSlippagePts += clickToFillPts;
                ptsCount++;
            } else if (res.slippage_pts != null && Number.isFinite(Number(res.slippage_pts))) {
                clickToFillPts = Number(res.slippage_pts);
                totalSlippagePts += clickToFillPts;
                ptsCount++;
            }

            const expGross = Number.isFinite(pre.expectedGrossPnl) ? pre.expectedGrossPnl : 0;
            const slip = actualGross != null ? (actualGross - expGross) : null;
            if (actualGross != null && Number.isFinite(pre.expectedGrossPnl)) {
                measuredCount++;
                totalExpectedGross += expGross;
                totalActualGross += actualGross;
                totalSlippageMoney += slip;
            }
            const pxPart = (pre.expectedExitPx > 0 && fillPx > 0)
                ? `${pre.expectedExitPx.toFixed(pre.dec)}→${fillPx.toFixed(pre.dec)}`
                : '';
            const ptsPart = clickToFillPts != null ? ` (${clickToFillPts >= 0 ? '+' : ''}${Math.round(clickToFillPts)} pts)` : '';
            const slipTxt = slip != null ? `${slip >= 0 ? '+' : '-'}${currencySym}${Math.abs(slip).toFixed(2)}` : 'Closed';
            breakdown.push(`#${pre.ticket} ${pre.isBuy ? 'BUY' : 'SELL'} ${pre.symbol}${pxPart ? ' ' + pxPart : ''}: ${slipTxt}${ptsPart}`);
            items.push({
                ticket: pre.ticket,
                symbol: pre.symbol,
                isBuy: pre.isBuy,
                lots: pre.lots,
                dec: pre.dec,
                expectedExitPx: pre.expectedExitPx,
                fillPx,
                expectedGross: expGross,
                actualGross,
                slipMoney: slip,
                slipPts: clickToFillPts
            });
        });

        if (closedCount === 0) return null;

        // If per-ticket realized_profit wasn't available, fall back to net balance delta across closed trades
        if (measuredCount === 0 && Number.isFinite(Number(balanceBefore)) && Number.isFinite(Number(balanceAfter))) {
            totalExpectedGross = totalExpectedAllClosed;
            totalActualGross = (Number(balanceAfter) - Number(balanceBefore)) - carryClosed;
            totalSlippageMoney = totalActualGross - totalExpectedGross;
            measuredCount = closedCount;
        }

        const fmtSigned = (v) => `${v >= 0 ? '+' : '-'}${currencySym}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (measuredCount === 0) {
            return {
                measuredCount: 0,
                hasEstimate: false,
                currencySym,
                totalExpectedGross: totalExpectedAllClosed,
                totalActualGross: null,
                totalSlippageMoney: 0,
                totalSlippagePts: null,
                kind: 'flat',
                summaryLabel: 'Exited at Market',
                pnlNote: `Exp ${fmtSigned(totalExpectedAllClosed)}`,
                toastClause: `Exp ${fmtSigned(totalExpectedAllClosed)} · Market closed`,
                breakdownText: breakdown.join(' | '),
                items
            };
        }

        const kind = totalSlippageMoney < -0.005 ? 'cost' : (totalSlippageMoney > 0.005 ? 'gain' : 'flat');
        const summaryLabel = kind === 'cost'
            ? `Slippage Cost: ${fmtSigned(totalSlippageMoney)}`
            : (kind === 'gain'
                ? `Slippage: ${fmtSigned(totalSlippageMoney)} gain`
                : `Slippage: ${currencySym}0.00`);
        const avgPtsNote = ptsCount > 0 ? ` (${totalSlippagePts >= 0 ? '+' : ''}${Math.round(totalSlippagePts)} pts)` : '';
        const pnlNote = `Exp ${fmtSigned(totalExpectedGross)} → Actual ${fmtSigned(totalActualGross)}`;
        return {
            measuredCount,
            hasEstimate: true,
            currencySym,
            totalExpectedGross,
            totalActualGross,
            totalSlippageMoney,
            totalSlippagePts: ptsCount > 0 ? totalSlippagePts : null,
            kind,
            summaryLabel,
            pnlNote,
            toastClause: `${summaryLabel}${avgPtsNote} · ${pnlNote}`,
            breakdownText: breakdown.join(' | '),
            items
        };
    }

    function showProcessingNotice(count, accLabel = '') {
        const label = accLabel ? ` on ${accLabel}` : '';
        const txt = `Exiting ${count} trade${count === 1 ? '' : 's'}${label}…`;
        if (typeof window !== 'undefined' && window.TVNotify && typeof window.TVNotify.show === 'function') {
            window.TVNotify.show({
                id: 'tv-exit-all-slippage-bar',
                type: 'info',
                icon: '⏳',
                durationMs: 0,
                message: txt
            });
        }
    }

    function showPersistentNotice(ui, summaryText, slippageInfo, receipt = null) {
        const capturedReceipt = receipt || (ui && (ui._exitAllReceipt || ui._lastExitAllReceipt)) || null;
        if (capturedReceipt && ui) ui._lastExitAllReceipt = capturedReceipt;
        if (typeof window === 'undefined' || !window.TVNotify || typeof window.TVNotify.show !== 'function') {
            if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                window.FyersAPI.showToast(summaryText, slippageInfo && slippageInfo.totalSlippageMoney < -0.005 ? 'warning' : 'success', 12000);
            }
            return;
        }
        const isCost = Boolean(slippageInfo && slippageInfo.totalSlippageMoney < -0.005);
        if (window.TVAlertsHub && typeof window.TVAlertsHub.sendAlert === 'function') {
            window.TVAlertsHub.sendAlert({
                category: 'mt5',
                severity: isCost ? 'HIGH' : 'NORMAL',
                title: 'Exit All Completed',
                message: summaryText,
                topicKey: 'mt5',
                dedupKey: `exit_all_${Math.floor(Date.now() / 3000)}`,
                dedupWindowSec: 3
            });
        }
        window.TVNotify.show({
            id: 'tv-exit-all-slippage-bar',
            type: isCost ? 'warning' : 'success',
            icon: isCost ? '⚡' : '✓',
            durationMs: 0,
            message: summaryText,
            actions: (slippageInfo && Array.isArray(slippageInfo.items) && slippageInfo.items.length > 0)
                ? [{
                    label: 'Details',
                    onClick: () => {
                        const targetReceipt = capturedReceipt || (ui && (ui._lastExitAllReceipt || ui._exitAllReceipt));
                        if (ui && targetReceipt) {
                            renderReceiptModal(ui, targetReceipt);
                        }
                    }
                }]
                : undefined
        });
    }

    function renderReceiptModal(ui, receipt) {
        if (!ui || !receipt || typeof document === 'undefined') return;
        ui._exitAllReceipt = receipt;
        ui._lastExitAllReceipt = receipt;
        let modal = document.getElementById('tv-exit-all-confirm-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'tv-exit-all-confirm-modal';
            modal.onclick = (e) => {
                if (e.target === modal && !ui._isExitingAll) ui.closeExitAllConfirmModal();
            };
            document.body.appendChild(modal);
        }
        const theme = ui.getTheme ? ui.getTheme() : { isDark: false };
        const isDark = Boolean(theme && theme.isDark);
        const bg = isDark ? '#131722' : '#ffffff';
        const cardBg = isDark ? '#1a1f2e' : '#f8fafc';
        const rowBg = isDark ? '#181c28' : '#ffffff';
        const border = isDark ? '#2a2e39' : '#e2e8f0';
        const fg = isDark ? '#e5e7eb' : '#131722';
        const muted = isDark ? '#9ca3af' : '#64748b';
        const s = receipt.slippage;
        const curSym = (s && s.currencySym) || receipt.currencySym || '$';
        const fmtSigned = (v) => `${v >= 0 ? '+' : '-'}${curSym}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const slipColor = s && s.totalSlippageMoney < -0.005 ? '#f23645' : (s && s.totalSlippageMoney > 0.005 ? '#089981' : fg);
        const ptsStr = (s && s.totalSlippagePts != null) ? `${s.totalSlippagePts >= 0 ? '+' : ''}${Math.round(s.totalSlippagePts)} pts` : '';

        modal.style.cssText = [
            'position: fixed',
            'inset: 0',
            'z-index: 100060',
            'background: rgba(15, 23, 42, 0.56)',
            'backdrop-filter: blur(2px)',
            'display: flex',
            'align-items: center',
            'justify-content: center',
            'padding: 16px',
            'font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif'
        ].join(';');

        const esc = (v) => ui._escHtml(v);
        const rowsHtml = (s && Array.isArray(s.items) ? s.items : []).map((it) => {
            const hasSlip = it.slipMoney != null && Number.isFinite(it.slipMoney);
            const itColor = !hasSlip ? muted : (it.slipMoney < -0.005 ? '#f23645' : (it.slipMoney > 0.005 ? '#089981' : muted));
            const expStr = it.expectedExitPx > 0 ? it.expectedExitPx.toFixed(it.dec) : '—';
            const fillStr = it.fillPx > 0 ? it.fillPx.toFixed(it.dec) : 'Market';
            const itPts = it.slipPts != null ? `${it.slipPts >= 0 ? '+' : ''}${Math.round(it.slipPts)} pts` : '';
            return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;margin-bottom:6px;border-radius:8px;border:1px solid ${border};background:${rowBg};">
                    <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <span style="padding:1px 6px;border-radius:4px;font-size:10px;font-weight:800;background:${it.isBuy ? 'rgba(41,98,255,0.14)' : 'rgba(242,54,69,0.14)'};color:${it.isBuy ? '#2962ff' : '#f23645'};">${it.isBuy ? 'BUY' : 'SELL'}</span>
                            <span style="font-weight:800;font-size:12px;color:${fg};">${esc(it.symbol)}</span>
                            <span style="font-size:11px;color:${muted};">${it.lots} lot · #${esc(it.ticket)}</span>
                        </div>
                        <div style="font-size:11px;color:${muted};margin-top:3px;font-variant-numeric:tabular-nums;">
                            Expected <strong style="color:${fg};">${esc(expStr)}</strong> → Filled <strong style="color:${fg};">${esc(fillStr)}</strong>${itPts ? ` (${esc(itPts)})` : ''}
                        </div>
                    </div>
                    <div style="text-align:right;flex-shrink:0;font-variant-numeric:tabular-nums;">
                        <div style="font-size:12.5px;font-weight:800;color:${itColor};">${hasSlip ? esc(fmtSigned(it.slipMoney)) : '—'}</div>
                        <div style="font-size:10px;color:${muted};">${it.actualGross != null ? esc(fmtSigned(it.actualGross)) : esc(fmtSigned(it.expectedGross))}</div>
                    </div>
                </div>
            `;
        }).join('');

        modal.innerHTML = `
            <div id="tv-exit-all-card" style="width:560px;max-width:100%;max-height:calc(100vh - 48px);display:flex;flex-direction:column;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;box-shadow:0 24px 56px rgba(0,0,0,0.45);overflow:hidden;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 15px;border-bottom:1px solid ${border};background:${cardBg};">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="font-size:14px;font-weight:800;color:${receipt.failed > 0 ? '#f59e0b' : '#089981'};">Exit All Receipt</span>
                        <span style="padding:2px 7px;border-radius:5px;font-size:10.5px;font-weight:700;background:${isDark ? '#23293a' : '#e2e8f0'};color:${fg};">${esc(receipt.accBadgeLabel || 'Account')}</span>
                        <span style="font-size:11px;color:${muted};">Closed ${receipt.closed}${receipt.cancelled > 0 ? ` · Cancelled ${receipt.cancelled} pend` : ''}${receipt.failed > 0 ? ` · ${receipt.failed} failed` : ''}</span>
                    </div>
                    <button id="tv-exit-receipt-x" type="button" style="background:none;border:none;color:${muted};font-size:16px;cursor:pointer;padding:2px 6px;">✕</button>
                </div>
                ${s ? `
                    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:12px 15px;border-bottom:1px solid ${border};background:${rowBg};font-variant-numeric:tabular-nums;">
                        <div>
                            <div style="font-size:10px;color:${muted};text-transform:uppercase;font-weight:700;">Expected P&amp;L</div>
                            <div style="font-size:14px;font-weight:800;margin-top:2px;color:${s.totalExpectedGross >= 0 ? '#089981' : '#f23645'};">${esc(fmtSigned(s.totalExpectedGross))}</div>
                        </div>
                        <div>
                            <div style="font-size:10px;color:${muted};text-transform:uppercase;font-weight:700;">Actual Realized</div>
                            <div style="font-size:14px;font-weight:800;margin-top:2px;color:${s.totalActualGross != null ? (s.totalActualGross >= 0 ? '#089981' : '#f23645') : muted};">${s.totalActualGross != null ? esc(fmtSigned(s.totalActualGross)) : '—'}</div>
                        </div>
                        <div>
                            <div style="font-size:10px;color:${muted};text-transform:uppercase;font-weight:700;">${s && s.totalSlippageMoney > 0.005 ? 'Slippage Gain' : (s && s.totalSlippageMoney < -0.005 ? 'Slippage Cost' : 'Net Slippage')}</div>
                            <div style="font-size:14px;font-weight:800;margin-top:2px;color:${s.hasEstimate !== false ? slipColor : muted};">${s.hasEstimate !== false ? esc(fmtSigned(s.totalSlippageMoney)) : '—'}${ptsStr ? ` <span style="font-size:10.5px;font-weight:700;">(${esc(ptsStr)})</span>` : ''}</div>
                        </div>
                    </div>
                ` : ''}
                <div style="padding:12px 15px;overflow-y:auto;flex:1 1 auto;">
                    ${rowsHtml || `<div style="font-size:12px;color:${muted};">Closed ${receipt.closed} position(s).</div>`}
                </div>
                <div style="padding:10px 15px;border-top:1px solid ${border};background:${cardBg};display:flex;align-items:center;justify-content:flex-end;">
                    <button id="tv-exit-receipt-done" type="button" style="height:32px;padding:0 18px;border-radius:6px;border:none;background:#2962ff;color:#ffffff;font-size:12px;font-weight:800;cursor:pointer;">Done</button>
                </div>
            </div>
        `;
        const card = modal.querySelector('#tv-exit-all-card');
        if (card) card.onclick = (e) => e.stopPropagation();
        const rx = modal.querySelector('#tv-exit-receipt-x');
        if (rx) rx.onclick = () => ui.closeExitAllConfirmModal();
        const rd = modal.querySelector('#tv-exit-receipt-done');
        if (rd) rd.onclick = () => ui.closeExitAllConfirmModal();
    }

    window.TVExitAllSlippage = {
        snapshotPositions,
        summarizeSlippage,
        showProcessingNotice,
        showPersistentNotice,
        renderReceiptModal
    };
})();
