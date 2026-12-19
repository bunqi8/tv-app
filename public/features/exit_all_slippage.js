(function () {
    'use strict';

    /**
     * Lazy-loaded Exit All Slippage tracker, compact bulk receipt modal, and non-overlapping summary notices.
     * Loaded post-chartReady to keep trade_ui.js under the Chart-First boot budget.
     */
    function _resolveNonChartQuote(ui, symClean, isBuy) {
        const sources = [
            window.MT5API && window.MT5API.liveQuotes,
            ui && ui.liveQuotes
        ];
        for (const qMap of sources) {
            if (!qMap || typeof qMap !== 'object') continue;
            const q = qMap instanceof Map
                ? (qMap.get(symClean) || qMap.get(`DERIV:${symClean}`))
                : (qMap[symClean] || qMap[`DERIV:${symClean}`]);
            if (q && typeof q === 'object') {
                const px = Number(isBuy ? (q.bid || q.last || 0) : (q.ask || q.last || 0));
                if (px > 0) return px;
            }
        }
        return 0;
    }

    function snapshotPositions(ui, positions) {
        const chartSym = ui._normalizeCleanSymbol(ui.currentSymbol);
        const liveBid = Number(ui.currentBid || 0);
        const liveAsk = Number(ui.currentAsk || 0);
        return (positions || []).map((p) => {
            const rawType = p.type;
            const isBuy = typeof rawType === 'number' ? rawType === 0 : !/SELL|SHORT|^1$/i.test(String(rawType ?? 'BUY').trim());
            const symClean = ui._normalizeCleanSymbol(p.symbol || ui.currentSymbol);
            const dec = ui._getSymbolDecimals(p.symbol || ui.currentSymbol);
            const quotePx = (chartSym && symClean === chartSym)
                ? (isBuy ? liveBid : liveAsk)
                : _resolveNonChartQuote(ui, symClean, isBuy);
            const expectedExitPx = (quotePx > 0 ? quotePx : 0) || Number(p.current_price || 0);
            const expectedGrossPnl = (expectedExitPx > 0 && typeof ui._estimatePositionPnlAtPrice === 'function')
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

    function fmtDur(ms) {
        const v = Number(ms);
        if (!Number.isFinite(v) || v < 0) return '—';
        if (v < 1000) return `${Math.round(v)}ms`;
        if (v < 60000) return `${(v / 1000).toFixed(2)}s`;
        const m = Math.floor(v / 60000);
        const s = ((v % 60000) / 1000).toFixed(1);
        return `${m}m ${s}s`;
    }

    function fmtClockMs(ms) {
        const v = Number(ms);
        if (!Number.isFinite(v) || v <= 0) return '—';
        const d = new Date(v);
        const p2 = (n) => String(n).padStart(2, '0');
        const p3 = (n) => String(n).padStart(3, '0');
        return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${p3(d.getMilliseconds())}`;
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
        let slippedCount = 0;
        let worstSlipPts = 0;
        let worstSlipMoney = 0;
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
            if (Number.isFinite(pre.expectedGrossPnl)) totalExpectedAllClosed += pre.expectedGrossPnl;
            if (pre.pos) carryClosed += Number(pre.pos.swap || 0);

            const fillPx = Number(res.fill_price || res.fillPrice || 0);
            const reqPx = Number(res.requested_price || res.req_price || 0);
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
            if ((clickToFillPts != null && clickToFillPts < -0.5) || (slip != null && slip < -0.005)) {
                slippedCount++;
            }
            if (clickToFillPts != null && clickToFillPts < worstSlipPts) worstSlipPts = clickToFillPts;
            if (slip != null && slip < worstSlipMoney) worstSlipMoney = slip;

            const pxPart = (pre.expectedExitPx > 0 && fillPx > 0)
                ? `${pre.expectedExitPx.toFixed(pre.dec)}→${fillPx.toFixed(pre.dec)}`
                : '';
            const ptsPart = clickToFillPts != null ? ` (${clickToFillPts >= 0 ? '+' : ''}${Math.round(clickToFillPts)} pts)` : '';
            const slipTxt = slip != null ? `${slip >= 0 ? '+' : '-'}${currencySym}${Math.abs(slip).toFixed(2)}` : 'Closed';
            breakdown.push(`#${pre.ticket} ${pre.isBuy ? 'BUY' : 'SELL'} ${pre.symbol}${pxPart ? ' ' + pxPart : ''}: ${slipTxt}${ptsPart}`);
            items.push({
                seq: idx + 1,
                ticket: pre.ticket,
                symbol: pre.symbol,
                isBuy: pre.isBuy,
                lots: pre.lots,
                dec: pre.dec,
                expectedExitPx: pre.expectedExitPx,
                reqPx,
                fillPx,
                expectedGross: expGross,
                actualGross,
                slipMoney: slip,
                slipPts: clickToFillPts,
                dealTimeMsc: Number(res.deal_time_msc || 0)
            });
        });

        if (closedCount === 0) return null;

        if (measuredCount === 0 && Number.isFinite(Number(balanceBefore)) && Number.isFinite(Number(balanceAfter))) {
            totalExpectedGross = totalExpectedAllClosed;
            totalActualGross = (Number(balanceAfter) - Number(balanceBefore)) - carryClosed;
            totalSlippageMoney = totalActualGross - totalExpectedGross;
            measuredCount = closedCount;
        }

        const fmtSigned = (v) => `${v >= 0 ? '+' : '-'}${currencySym}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (measuredCount === 0) {
            return {
                measuredCount: 0, hasEstimate: false, currencySym,
                totalExpectedGross: totalExpectedAllClosed, totalActualGross: null,
                totalSlippageMoney: 0, totalSlippagePts: null,
                slippedCount: 0, ptsCount: 0, avgPts: null, worstSlipPts: 0, worstSlipMoney: 0,
                kind: 'flat', summaryLabel: 'Exited at Market',
                pnlNote: `Exp ${fmtSigned(totalExpectedAllClosed)}`,
                toastClause: `Exp ${fmtSigned(totalExpectedAllClosed)} · Market closed`,
                breakdownText: breakdown.join(' | '), items
            };
        }

        const kind = totalSlippageMoney < -0.005 ? 'cost' : (totalSlippageMoney > 0.005 ? 'gain' : 'flat');
        const summaryLabel = kind === 'cost'
            ? `Slippage Cost: ${fmtSigned(totalSlippageMoney)}`
            : (kind === 'gain' ? `Slippage: ${fmtSigned(totalSlippageMoney)} gain` : `Slippage: ${currencySym}0.00`);
        const avgPtsNote = ptsCount > 0 ? ` (${totalSlippagePts >= 0 ? '+' : ''}${Math.round(totalSlippagePts)} pts)` : '';
        const pnlNote = `Exp ${fmtSigned(totalExpectedGross)} → Actual ${fmtSigned(totalActualGross)}`;
        return {
            measuredCount, hasEstimate: true, currencySym,
            totalExpectedGross, totalActualGross, totalSlippageMoney,
            totalSlippagePts: ptsCount > 0 ? totalSlippagePts : null,
            slippedCount, ptsCount,
            avgPts: ptsCount > 0 ? (totalSlippagePts / ptsCount) : null,
            worstSlipPts, worstSlipMoney,
            kind, summaryLabel, pnlNote,
            toastClause: `${summaryLabel}${avgPtsNote} · ${pnlNote}`,
            breakdownText: breakdown.join(' | '), items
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
                execKind: 'none',
                durationMs: 0,
                message: txt
            });
        }
    }

    function _openBulkHistoryView(ui) {
        if (window.TVBulkOrderLedger && typeof window.TVBulkOrderLedger.openPanelTab === 'function') {
            window.TVBulkOrderLedger.openPanelTab(ui);
        }
    }

    function _emitExitNoticeBar(ui, summaryText, slippageInfo, receipt) {
        const capturedReceipt = receipt || (ui && (ui._exitAllReceipt || ui._lastExitAllReceipt)) || null;
        if (typeof window === 'undefined' || !window.TVNotify || typeof window.TVNotify.show !== 'function') {
            if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                window.FyersAPI.showToast(summaryText, slippageInfo && slippageInfo.totalSlippageMoney < -0.005 ? 'warning' : 'success', 0);
            }
            return;
        }
        const isCost = Boolean(slippageInfo && slippageInfo.totalSlippageMoney < -0.005);
        const ledgerId = (capturedReceipt && capturedReceipt._ledgerId) || null;
        const actions = [];
        if (slippageInfo && Array.isArray(slippageInfo.items) && slippageInfo.items.length > 0) {
            actions.push({
                label: 'Receipt',
                onClick: () => {
                    const targetReceipt = capturedReceipt || (ui && (ui._lastExitAllReceipt || ui._exitAllReceipt));
                    if (ui && targetReceipt) renderReceiptModal(ui, targetReceipt);
                }
            });
        }
        if (window.TVBulkOrderLedger) {
            actions.push({
                label: 'History',
                onClick: () => _openBulkHistoryView(ui)
            });
            actions.push({
                label: 'Discard',
                onClick: () => {
                    window.TVBulkOrderLedger.discardActiveCloseSummary(ledgerId, ui);
                }
            });
        }
        window.TVNotify.show({
            id: 'tv-exit-all-slippage-bar',
            type: isCost ? 'warning' : 'success',
            icon: isCost ? '⚡' : '✓',
            execKind: 'closed',
            durationMs: 0,
            closable: !window.TVBulkOrderLedger,
            message: summaryText,
            actions: actions.length ? actions : undefined
        });
    }

    function showPersistentNotice(ui, summaryText, slippageInfo, receipt = null, opts = {}) {
        const capturedReceipt = receipt || (ui && (ui._exitAllReceipt || ui._lastExitAllReceipt)) || null;
        if (capturedReceipt && ui) {
            ui._lastExitAllReceipt = capturedReceipt;
            ui._lastExitAllReceiptAt = Date.now();
        }
        if (!opts.fromRestore && window.TVBulkOrderLedger && typeof window.TVBulkOrderLedger.recordBulkClose === 'function' && capturedReceipt) {
            const bKey = (window.TradingEngine && window.TradingEngine.getActiveBrokerKey && window.TradingEngine.getActiveBrokerKey()) || 'mt5';
            window.TVBulkOrderLedger.recordBulkClose({ receipt: capturedReceipt, summaryText, brokerKey: bKey });
        }
        const isCost = Boolean(slippageInfo && slippageInfo.totalSlippageMoney < -0.005);
        if (!opts.fromRestore && typeof window !== 'undefined' && window.TVAlertsHub && typeof window.TVAlertsHub.sendAlert === 'function') {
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
        const modal = typeof document !== 'undefined' ? document.getElementById('tv-exit-all-confirm-modal') : null;
        const modalOpen = Boolean(modal && modal.style.display !== 'none' && ui && ui._exitAllReceipt);
        if (modalOpen) {
            if (typeof window !== 'undefined' && window.TVNotify && typeof window.TVNotify.dismiss === 'function') {
                window.TVNotify.dismiss('tv-exit-all-slippage-bar');
            }
            ui._deferredExitNotice = { summaryText, slippageInfo, receipt: capturedReceipt };
            return;
        }
        _emitExitNoticeBar(ui, summaryText, slippageInfo, capturedReceipt);
    }

    function flushDeferredNotice(ui) {
        if (!ui || !ui._deferredExitNotice) return;
        const d = ui._deferredExitNotice;
        ui._deferredExitNotice = null;
        _emitExitNoticeBar(ui, d.summaryText, d.slippageInfo, d.receipt);
    }

    function _renderItemsRows(items, { dense, curSym, fg, muted, border, rowBg, altRowBg, esc, fmtSigned }) {
        if (!items.length) {
            return `<div style="padding:18px 12px;text-align:center;font-size:11.5px;color:${muted};">No matching fills in this filter.</div>`;
        }
        return items.map((it, idx) => {
            const hasSlip = it.slipMoney != null && Number.isFinite(it.slipMoney);
            const itColor = !hasSlip ? muted : (it.slipMoney < -0.005 ? '#f23645' : (it.slipMoney > 0.005 ? '#089981' : muted));
            const expStr = it.expectedExitPx > 0 ? it.expectedExitPx.toFixed(it.dec) : '—';
            const fillStr = it.fillPx > 0 ? it.fillPx.toFixed(it.dec) : 'Mkt';
            const hasPts = it.slipPts != null && Number.isFinite(it.slipPts);
            const ptsVal = hasPts ? Math.round(it.slipPts) : 0;
            const ptsColor = !hasPts ? muted : (ptsVal < 0 ? '#f23645' : (ptsVal > 0 ? '#089981' : muted));
            const itPts = hasPts ? `${ptsVal >= 0 ? '+' : ''}${ptsVal}p` : '';
            const realStr = it.actualGross != null ? fmtSigned(it.actualGross) : fmtSigned(it.expectedGross);
            const bgCol = dense ? (idx % 2 === 1 ? altRowBg : rowBg) : rowBg;

            if (dense) {
                return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-bottom:1px solid ${border};background:${bgCol};font-variant-numeric:tabular-nums;">
                    <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;">
                        <span style="font-size:10px;color:${muted};width:22px;flex-shrink:0;">#${it.seq || (idx + 1)}</span>
                        <span style="padding:1px 5px;border-radius:3px;font-size:9.5px;font-weight:800;flex-shrink:0;background:${it.isBuy ? 'rgba(41,98,255,0.14)' : 'rgba(242,54,69,0.14)'};color:${it.isBuy ? '#2962ff' : '#f23645'};">${it.isBuy ? 'B' : 'S'}</span>
                        <span style="font-weight:700;font-size:11.5px;color:${fg};white-space:nowrap;">${esc(it.symbol)}</span>
                        <span style="font-size:10.5px;color:${muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${it.lots} · #${esc(it.ticket)}</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                        <span style="font-size:10.5px;color:${muted};white-space:nowrap;">${esc(expStr)}→<strong style="color:${fg};">${esc(fillStr)}</strong>${itPts ? ` <span style="font-weight:800;color:${ptsColor};">(${esc(itPts)})</span>` : ''}</span>
                        <span style="min-width:58px;text-align:right;">
                            <span style="display:block;font-size:11.5px;font-weight:800;color:${itColor};">${hasSlip ? esc(fmtSigned(it.slipMoney)) : '—'}</span>
                            <span style="display:block;font-size:9.5px;color:${muted};">${esc(realStr)}</span>
                        </span>
                    </div>
                </div>`;
            }

            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;margin-bottom:6px;border-radius:8px;border:1px solid ${border};background:${bgCol};">
                <div style="min-width:0;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span style="padding:1px 6px;border-radius:4px;font-size:10px;font-weight:800;background:${it.isBuy ? 'rgba(41,98,255,0.14)' : 'rgba(242,54,69,0.14)'};color:${it.isBuy ? '#2962ff' : '#f23645'};">${it.isBuy ? 'BUY' : 'SELL'}</span>
                        <span style="font-weight:800;font-size:12px;color:${fg};">${esc(it.symbol)}</span>
                        <span style="font-size:11px;color:${muted};">${it.lots} lot · #${esc(it.ticket)}</span>
                    </div>
                    <div style="font-size:11px;color:${muted};margin-top:3px;font-variant-numeric:tabular-nums;">
                        Expected <strong style="color:${fg};">${esc(expStr)}</strong> → Filled <strong style="color:${fg};">${esc(fillStr)}</strong>${hasPts ? ` <span style="font-weight:700;color:${ptsColor};">(${ptsVal >= 0 ? '+' : ''}${ptsVal} pts)</span>` : ''}
                    </div>
                </div>
                <div style="text-align:right;flex-shrink:0;font-variant-numeric:tabular-nums;">
                    <div style="font-size:12.5px;font-weight:800;color:${itColor};">${hasSlip ? esc(fmtSigned(it.slipMoney)) : '—'}</div>
                    <div style="font-size:10px;color:${muted};">${esc(realStr)}</div>
                </div>
            </div>`;
        }).join('');
    }

    function renderReceiptModal(ui, receipt) {
        if (!ui || !receipt || typeof document === 'undefined') return;
        ui._exitAllReceipt = receipt;
        ui._lastExitAllReceipt = receipt;
        ui._lastExitAllReceiptAt = Date.now();
        if (typeof window !== 'undefined' && window.TVNotify && typeof window.TVNotify.dismiss === 'function') {
            window.TVNotify.dismiss('tv-exit-all-slippage-bar');
        }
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
        const altRowBg = isDark ? '#141822' : '#f8fafc';
        const border = isDark ? '#2a2e39' : '#e2e8f0';
        const fg = isDark ? '#e5e7eb' : '#131722';
        const muted = isDark ? '#9ca3af' : '#64748b';
        const s = receipt.slippage;
        const curSym = (s && s.currencySym) || receipt.currencySym || '$';
        const fmtSigned = (v) => `${v >= 0 ? '+' : '-'}${curSym}${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const slipColor = s && s.totalSlippageMoney < -0.005 ? '#f23645' : (s && s.totalSlippageMoney > 0.005 ? '#089981' : fg);
        const ptsStr = (s && s.totalSlippagePts != null) ? `${s.totalSlippagePts >= 0 ? '+' : ''}${Math.round(s.totalSlippagePts)} pts` : '';
        const esc = (v) => ui._escHtml(v);

        modal.style.cssText = [
            'position: fixed', 'inset: 0', 'width: 100%', 'height: 100%', 'z-index: 100060',
            'background: rgba(15, 23, 42, 0.56)', 'backdrop-filter: blur(2px)',
            'display: flex', 'align-items: center', 'justify-content: center',
            'padding: 12px', 'box-sizing: border-box',
            'font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif'
        ].join(';');

        const tInfo = receipt.timing || {};
        const calledMs = Number(tInfo.calledAtMs || 0);
        const execMs = Number(tInfo.executedAtMs || 0);
        const diffMs = (calledMs > 0 && execMs >= calledMs) ? (execMs - calledMs) : (Number.isFinite(Number(tInfo.diffMs)) ? Number(tInfo.diffMs) : null);
        const srvMs = Number(tInfo.serverExecMs || 0);
        const execT = String(tInfo.execTransport || '').toLowerCase();
        const rateNum = Number(tInfo.ratePerSec || 0);
        const transportPillHtml = execT === 'mql5_async'
            ? `<span style="padding:1px 7px;border-radius:999px;font-weight:800;background:rgba(8,153,129,0.14);color:#089981;">⚡ MQL5 Async${rateNum > 0 ? ` · ${rateNum >= 10 ? Math.round(rateNum) : rateNum.toFixed(1)}/s` : ''}</span>`
            : (execT === 'mt5_sync' ? `<span style="padding:1px 7px;border-radius:999px;font-weight:700;background:${rowBg};border:1px solid ${border};color:${muted};">MT5 Sync${rateNum > 0 ? ` · ${rateNum >= 10 ? Math.round(rateNum) : rateNum.toFixed(1)}/s` : ''}</span>` : '');
        const timingHtml = (calledMs > 0 || diffMs != null) ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 14px;border-bottom:1px solid ${border};background:${cardBg};font-size:10.5px;font-variant-numeric:tabular-nums;">
                <span style="color:${muted};">Called <strong style="color:${fg};">${esc(fmtClockMs(calledMs))}</strong></span>
                <span style="color:${muted};">Executed <strong style="color:${fg};">${esc(fmtClockMs(execMs))}</strong></span>
                <span style="display:inline-flex;align-items:center;gap:6px;">
                    ${transportPillHtml}
                    <span style="padding:1px 7px;border-radius:999px;font-weight:800;background:${diffMs != null && diffMs > 5000 ? 'rgba(245,158,11,0.16)' : 'rgba(41,98,255,0.12)'};color:${diffMs != null && diffMs > 5000 ? '#d97706' : '#2962ff'};">Diff ${esc(fmtDur(diffMs))}</span>
                    ${srvMs > 0 ? `<span style="color:${muted};">MT5 ${esc(fmtDur(srvMs))}</span>` : ''}
                </span>
            </div>` : '';

        const allItems = (s && Array.isArray(s.items)) ? s.items : [];
        const isBulk = allItems.length > 4;
        const slippedOnly = allItems.filter(it => (it.slipPts != null && it.slipPts < -0.5) || (it.slipMoney != null && it.slipMoney < -0.005));
        const flatOrGain = allItems.filter(it => !((it.slipPts != null && it.slipPts < -0.5) || (it.slipMoney != null && it.slipMoney < -0.005)));
        let filterMode = 'all';
        let sortMode = (isBulk && slippedOnly.length > 0) ? 'worst' : 'seq';

        const chipCss = (active) => `height:22px;padding:0 8px;border-radius:999px;border:1px solid ${active ? '#2962ff' : border};background:${active ? 'rgba(41,98,255,0.14)' : rowBg};color:${active ? '#2962ff' : muted};font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;`;
        const toolbarHtml = isBulk ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 14px;border-bottom:1px solid ${border};background:${bg};">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <button type="button" data-receipt-filter="all" style="${chipCss(true)}">All (${allItems.length})</button>
                    <button type="button" data-receipt-filter="slipped" style="${chipCss(false)}">Slipped (${slippedOnly.length})</button>
                    <button type="button" data-receipt-filter="flat" style="${chipCss(false)}">Flat/Gain (${flatOrGain.length})</button>
                </div>
                <div style="display:flex;align-items:center;gap:6px;font-size:10.5px;color:${muted};">
                    ${s && s.avgPts != null ? `<span>Avg <strong style="color:${slipColor};">${Math.round(s.avgPts)}p</strong> · Max <strong style="color:#f23645;">${Math.round(s.worstSlipPts)}p</strong></span>` : ''}
                    <button type="button" id="tv-exit-receipt-sort" style="${chipCss(true)}">${sortMode === 'worst' ? 'Sort: Worst Slip' : 'Sort: Fill Order'}</button>
                </div>
            </div>` : '';

        modal.innerHTML = `
            <div id="tv-exit-all-card" style="width:min(600px,100%);margin:0 auto;max-height:calc(100dvh - 24px);display:flex;flex-direction:column;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;box-shadow:0 24px 56px rgba(0,0,0,0.45);overflow:hidden;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border-bottom:1px solid ${border};background:${cardBg};">
                    <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                        <span style="font-size:14px;font-weight:800;color:${receipt.kind === 'open' ? '#089981' : (receipt.failed > 0 ? '#f59e0b' : '#089981')};">${receipt.kind === 'open' ? 'Bulk Open Details' : 'Exit All Receipt'}</span>
                        <span style="padding:2px 7px;border-radius:5px;font-size:10.5px;font-weight:700;background:${isDark ? '#23293a' : '#e2e8f0'};color:${fg};">${esc(receipt.accBadgeLabel || 'Account')}</span>
                        <span style="font-size:11px;color:${muted};">${receipt.kind === 'open' ? 'Placed' : 'Closed'} ${receipt.closed}${receipt.cancelled > 0 ? ` · Cancelled ${receipt.cancelled} ord` : ''}${receipt.failed > 0 ? ` · ${receipt.failed} failed` : ''}</span>
                    </div>
                    <button id="tv-exit-receipt-x" type="button" style="background:none;border:none;color:${muted};font-size:16px;cursor:pointer;padding:2px 6px;">✕</button>
                </div>
                ${timingHtml}
                ${(s && s.hasEstimate !== false) ? `
                    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:10px 14px;border-bottom:1px solid ${border};background:${rowBg};font-variant-numeric:tabular-nums;">
                        <div>
                            <div style="font-size:10px;color:${muted};text-transform:uppercase;font-weight:700;">Expected P&amp;L</div>
                            <div style="font-size:14px;font-weight:800;margin-top:2px;color:${s.totalExpectedGross >= 0 ? '#089981' : '#f23645'};">${esc(fmtSigned(s.totalExpectedGross))}</div>
                        </div>
                        <div>
                            <div style="font-size:10px;color:${muted};text-transform:uppercase;font-weight:700;">Actual Realized</div>
                            <div style="font-size:14px;font-weight:800;margin-top:2px;color:${s.totalActualGross != null ? (s.totalActualGross >= 0 ? '#089981' : '#f23645') : muted};">${s.totalActualGross != null ? esc(fmtSigned(s.totalActualGross)) : '—'}</div>
                        </div>
                        <div>
                            <div style="font-size:10px;color:${muted};text-transform:uppercase;font-weight:700;">${s.totalSlippageMoney > 0.005 ? 'Slippage Gain' : (s.totalSlippageMoney < -0.005 ? 'Slippage Cost' : 'Net Slippage')}</div>
                            <div style="font-size:14px;font-weight:800;margin-top:2px;color:${s.hasEstimate !== false ? slipColor : muted};">${s.hasEstimate !== false ? esc(fmtSigned(s.totalSlippageMoney)) : '—'}${ptsStr ? ` <span style="font-size:10px;font-weight:700;">(${esc(ptsStr)})</span>` : ''}</div>
                        </div>
                    </div>` : ''}
                ${toolbarHtml}
                <div id="tv-exit-receipt-list" style="padding:${isBulk ? '0' : '12px 14px'};overflow-y:auto;flex:1 1 auto;min-height:0;overscroll-behavior:contain;"></div>
                <div style="padding:10px 14px calc(10px + env(safe-area-inset-bottom,0px));border-top:1px solid ${border};background:${cardBg};display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:8px;">
                        <button id="tv-exit-receipt-history" type="button" style="height:30px;padding:0 12px;border-radius:6px;border:1px solid ${border};background:transparent;color:${fg};font-size:11.5px;font-weight:700;cursor:pointer;">Bulk History${(window.TVBulkOrderLedger && window.TVBulkOrderLedger.getSnapshot) ? ` (${window.TVBulkOrderLedger.getSnapshot().count})` : ''}</button>
                        <span style="font-size:10.5px;color:${muted};">${isBulk ? 'Compact mode' : ''}</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${(receipt.kind !== 'open' && window.TVBulkOrderLedger) ? `<button id="tv-exit-receipt-discard" type="button" style="height:32px;padding:0 14px;border-radius:6px;border:1px solid rgba(242,54,69,0.45);background:rgba(242,54,69,0.12);color:#f23645;font-size:12px;font-weight:800;cursor:pointer;">Discard Summary</button>` : ''}
                        <button id="tv-exit-receipt-done" type="button" style="height:32px;padding:0 18px;border-radius:6px;border:none;background:#2962ff;color:#ffffff;font-size:12px;font-weight:800;cursor:pointer;">${receipt.kind === 'open' ? 'Close' : 'Keep Docked'}</button>
                    </div>
                </div>
            </div>`;

        const listEl = modal.querySelector('#tv-exit-receipt-list');
        const refreshList = () => {
            if (!listEl) return;
            const base = filterMode === 'slipped' ? slippedOnly : (filterMode === 'flat' ? flatOrGain : allItems);
            const sorted = sortMode === 'worst'
                ? base.slice().sort((a, b) => (a.slipMoney ?? 0) - (b.slipMoney ?? 0) || (a.slipPts ?? 0) - (b.slipPts ?? 0) || (a.seq - b.seq))
                : base;
            listEl.innerHTML = sorted.length || allItems.length
                ? _renderItemsRows(sorted, { dense: isBulk, curSym, fg, muted, border, rowBg, altRowBg, esc, fmtSigned })
                : `<div style="font-size:12px;color:${muted};">Closed ${receipt.closed} position(s).</div>`;
        };
        refreshList();

        modal.querySelectorAll('[data-receipt-filter]').forEach((btn) => {
            btn.onclick = () => {
                filterMode = btn.getAttribute('data-receipt-filter') || 'all';
                modal.querySelectorAll('[data-receipt-filter]').forEach((b) => {
                    b.style.cssText = chipCss(b.getAttribute('data-receipt-filter') === filterMode);
                });
                refreshList();
            };
        });
        const sortBtn = modal.querySelector('#tv-exit-receipt-sort');
        if (sortBtn) {
            sortBtn.onclick = () => {
                sortMode = sortMode === 'worst' ? 'seq' : 'worst';
                sortBtn.textContent = sortMode === 'worst' ? 'Sort: Worst Slip' : 'Sort: Fill Order';
                sortBtn.style.cssText = chipCss(true);
                refreshList();
            };
        }
        const card = modal.querySelector('#tv-exit-all-card');
        if (card) card.onclick = (e) => e.stopPropagation();
        const rx = modal.querySelector('#tv-exit-receipt-x');
        if (rx) rx.onclick = () => ui.closeExitAllConfirmModal();
        const rh = modal.querySelector('#tv-exit-receipt-history');
        if (rh) rh.onclick = () => {
            ui.closeExitAllConfirmModal();
            _openBulkHistoryView(ui);
        };
        const rdis = modal.querySelector('#tv-exit-receipt-discard');
        if (rdis) rdis.onclick = () => {
            if (window.TVBulkOrderLedger) {
                window.TVBulkOrderLedger.discardActiveCloseSummary(receipt._ledgerId || null, ui);
            }
            ui.closeExitAllConfirmModal();
        };
        const rd = modal.querySelector('#tv-exit-receipt-done');
        if (rd) rd.onclick = () => ui.closeExitAllConfirmModal();
    }

    window.TVExitAllSlippage = {
        snapshotPositions,
        summarizeSlippage,
        showProcessingNotice,
        showPersistentNotice,
        flushDeferredNotice,
        renderReceiptModal
    };
})();
