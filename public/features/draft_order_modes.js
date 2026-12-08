(function () {
    'use strict';

    /**
     * Chart-agnostic Draft Order modes helper (Market / Last Close / Fixed Limit & Stop).
     * Loaded lazily after tv:chartReady to keep initial boot critical path slim.
     */
    function getActiveBarsCollection(chart) {
        try {
            const cw = chart && chart._chartWidget;
            const model = cw && cw.model && cw.model().model ? cw.model().model() : null;
            const mainSeries = model && typeof model.mainSeries === 'function' ? model.mainSeries() : null;
            if (!mainSeries) return { model, mainSeries: null, barsList: null };
            const sData = typeof mainSeries.data === 'function' ? mainSeries.data() : null;
            const nsBars = (sData && typeof sData.nsBars === 'function')
                ? sData.nsBars()
                : (typeof mainSeries.nsBars === 'function' ? mainSeries.nsBars() : null);
            const regBars = (sData && typeof sData.bars === 'function')
                ? sData.bars()
                : (typeof mainSeries.bars === 'function' ? mainSeries.bars() : null);
            const hasNs = nsBars && (typeof nsBars.isEmpty === 'function' ? !nsBars.isEmpty() : (typeof nsBars.size === 'function' && nsBars.size() > 0));
            return { model, mainSeries, barsList: hasNs ? nsBars : regBars };
        } catch (_) {
            return { model: null, mainSeries: null, barsList: null };
        }
    }

    function getLastClosedClose(ui, sym) {
        try {
            if (!window.tvWidget) return 0;
            const chart = window.tvWidget.activeChart ? window.tvWidget.activeChart() : window.tvWidget.chart();
            const { barsList } = getActiveBarsCollection(chart);
            if (!barsList) return 0;
            let rawClose = NaN;
            if (Array.isArray(barsList._items) && Number.isFinite(barsList._start) && Number.isFinite(barsList._end)) {
                for (let idx = barsList._end - 2; idx >= barsList._start; idx--) {
                    const it = barsList._items[idx];
                    const c = it && it.value ? Number(it.value[4]) : NaN;
                    if (Number.isFinite(c) && c > 0) {
                        rawClose = c;
                        break;
                    }
                }
                if (!(rawClose > 0) && barsList._end - 1 >= barsList._start) {
                    const lastIt = barsList._items[barsList._end - 1];
                    const cLast = lastIt && lastIt.value ? Number(lastIt.value[4]) : NaN;
                    if (Number.isFinite(cLast) && cLast > 0) rawClose = cLast;
                }
            } else if (typeof barsList.lastIndex === 'function' && typeof barsList.valueAt === 'function') {
                const lastIdx = barsList.lastIndex();
                if (lastIdx != null) {
                    for (let step = 1; step <= 12; step++) {
                        const val = barsList.valueAt(lastIdx - step);
                        const c = val ? Number(val[4]) : NaN;
                        if (Number.isFinite(c) && c > 0) {
                            rawClose = c;
                            break;
                        }
                    }
                    if (!(rawClose > 0)) {
                        const valLast = barsList.valueAt(lastIdx);
                        const cLast = valLast ? Number(valLast[4]) : NaN;
                        if (Number.isFinite(cLast) && cLast > 0) rawClose = cLast;
                    }
                }
            }
            if (Number.isFinite(rawClose) && rawClose > 0) {
                const targetSym = sym || ui.currentSymbol;
                const dec = ui._getSymbolDecimals(targetSym);
                return ui._roundTargetPrice(rawClose, targetSym) || Number(rawClose.toFixed(dec));
            }
        } catch (_) {}
        return 0;
    }

    function getChartClickContext(ui, targetCanvas, clientX, clientY) {
        const price = ui._getMainChartPriceAtClientY(targetCanvas, clientY);
        if (!(price > 0)) return null;
        ui.syncPricesWithChart();
        const ask = Number(ui.currentAsk || 0);
        const bid = Number(ui.currentBid || 0);
        const side = (ask > 0 && price > ask) || (bid > 0 && price > bid) ? 'SELL' : 'BUY';
        const dec = ui._getSymbolDecimals(ui.currentSymbol);
        const refRaw = side === 'BUY' ? (ask || bid) : (bid || ask);
        const marketRefPrice = refRaw > 0
            ? (ui._roundTargetPrice(refRaw, ui.currentSymbol) || Number(refRaw.toFixed(dec)))
            : 0;
        let isFutureTime = false;
        let isNearMarket = false;
        let localX = NaN;
        let localY = NaN;
        try {
            const rect = targetCanvas.getBoundingClientRect();
            localX = clientX - rect.left;
            localY = clientY - rect.top;
            const chart = window.tvWidget && (window.tvWidget.activeChart ? window.tvWidget.activeChart() : window.tvWidget.chart());
            const { model, mainSeries, barsList } = getActiveBarsCollection(chart);
            const ts = model && typeof model.timeScale === 'function' ? model.timeScale() : null;
            if (ts && barsList) {
                const lastIdx = typeof barsList.lastIndex === 'function' ? barsList.lastIndex() : null;
                if (lastIdx != null) {
                    const floatIdx = typeof ts.coordinateToFloatIndex === 'function'
                        ? Number(ts.coordinateToFloatIndex(localX))
                        : (typeof ts.coordinateToIndex === 'function' ? Number(ts.coordinateToIndex(localX)) : NaN);
                    if (Number.isFinite(floatIdx) && floatIdx > lastIdx + 0.5) {
                        isFutureTime = true;
                    } else if (typeof ts.indexToCoordinate === 'function') {
                        const lastBarX = Number(ts.indexToCoordinate(lastIdx));
                        const spacing = typeof ts.barSpacing === 'function' ? Number(ts.barSpacing() || 6) : 6;
                        if (Number.isFinite(lastBarX) && localX > lastBarX + Math.max(4, spacing * 0.5)) {
                            isFutureTime = true;
                        }
                    }
                }
            }
            const mainPw = chart && chart._chartWidget && Array.isArray(chart._chartWidget._paneWidgets)
                ? chart._chartWidget._paneWidgets[0]
                : null;
            const ps = (mainSeries && typeof mainSeries.priceScale === 'function' ? mainSeries.priceScale() : null)
                || (mainPw && mainPw._state && typeof mainPw._state.defaultPriceScale === 'function' ? mainPw._state.defaultPriceScale() : null);
            const firstVal = mainSeries && typeof mainSeries.firstValue === 'function' ? mainSeries.firstValue() : null;
            if (ps && typeof ps.priceToCoordinate === 'function' && firstVal != null) {
                const yAsk = ask > 0 ? Number(ps.priceToCoordinate(ask, firstVal)) : NaN;
                const yBid = bid > 0 ? Number(ps.priceToCoordinate(bid, firstVal)) : NaN;
                const nearAsk = Number.isFinite(yAsk) && Math.abs(localY - yAsk) <= 14;
                const nearBid = Number.isFinite(yBid) && Math.abs(localY - yBid) <= 14;
                const inSpread = Number.isFinite(yAsk) && Number.isFinite(yBid)
                    && localY >= Math.min(yAsk, yBid) - 6
                    && localY <= Math.max(yAsk, yBid) + 6;
                if (nearAsk || nearBid || inSpread) isNearMarket = true;
            } else if (refRaw > 0) {
                const spread = (ask > 0 && bid > 0 && ask > bid) ? (ask - bid) : (refRaw * 0.00025);
                if (Math.abs(price - refRaw) <= Math.max(spread * 1.25, refRaw * 0.0005)) {
                    isNearMarket = true;
                }
            }
        } catch (_) {}
        return { price, side, isFutureTime, isNearMarket, marketRefPrice, localX, localY };
    }

    function resolveDraftKind(ui, side, price, lineObj, opts = {}) {
        const isBuy = String(side || 'BUY').toUpperCase() !== 'SELL';
        const ask = Number(ui.currentAsk || 0);
        const bid = Number(ui.currentBid || 0);
        const p = Number(price || 0);
        const dec = ui._getSymbolDecimals(ui.currentSymbol);
        const point = Math.pow(10, -dec);
        const spread = (ask > 0 && bid > 0 && ask > bid) ? (ask - bid) : 0;
        const ref = isBuy ? (ask || bid) : (bid || ask);
        const lockedToMkt = Boolean(!opts.ignoreLock && !opts.forcePending && ui._draftPendingOrder && ui._draftPendingOrder.draftMarketLock);
        let mktTol = Math.max(point * 15, spread * 1.15, ref > 0 ? ref * 0.00025 : 0, 1e-8);
        try {
            const ctxLine = lineObj || (ui._pendingTargetConfirm && ui._pendingTargetConfirm.lineObj);
            const ctx = ctxLine ? ui._getLinePaneContext(ctxLine) : null;
            if (ctx && ctx.ps && typeof ctx.ps.priceToCoordinate === 'function' && ctx.firstVal != null && ref > 0 && p > 0) {
                const yRef = Number(ctx.ps.priceToCoordinate(ref, ctx.firstVal));
                const yP = Number(ctx.ps.priceToCoordinate(p, ctx.firstVal));
                if (Number.isFinite(yRef) && Number.isFinite(yP)) {
                    const pxDist = Math.abs(yP - yRef);
                    const maxZoomCap = Math.max(spread * 2.5, point * 50, ref * 0.002);
                    if (pxDist <= 7 && Math.abs(p - ref) <= maxZoomCap) {
                        mktTol = Math.max(mktTol, Math.abs(p - ref) + point);
                    }
                }
            }
        } catch (_) {}
        const atAskNow = isBuy && ask > 0 && Math.abs(p - ask) <= mktTol;
        const atBidNow = !isBuy && bid > 0 && Math.abs(p - bid) <= mktTol;
        const isLastClose = Boolean(!opts.forceMarket && (opts.isLastClose !== undefined ? opts.isLastClose : (!opts.ignoreLock && ui._draftPendingOrder && ui._draftPendingOrder.draftPreset === 'last_close')));
        const isDiscountMarket = Boolean(isLastClose && !opts.forceMarket && p > 0 && ((isBuy && ask > 0 && p >= ask) || (!isBuy && bid > 0 && p <= bid)));
        const isMarketNow = Boolean(opts.forceMarket || isDiscountMarket || (!opts.forcePending && !isLastClose && (lockedToMkt || atAskNow || atBidNow)));
        let isStop = false;
        if (!isMarketNow) {
            if (isBuy && ask > 0 && p > ask) isStop = true;
            if (!isBuy && bid > 0 && p < bid) isStop = true;
        }
        const sideU = isBuy ? 'BUY' : 'SELL';
        const shortOrd = isStop ? 'STOP' : 'LIMIT';
        const kindLabel = isMarketNow ? `${sideU}_MARKET` : `${sideU}_${shortOrd}`;
        const displayLabel = isDiscountMarket
            ? `🕯 LAST CLOSE · ⚡ ${sideU} MKT (DISC)`
            : (isMarketNow
                ? `⚡ MARKET ${sideU} NOW`
                : (isLastClose ? `🕯 LAST CLOSE · ${sideU} ${shortOrd}` : `📌 ${sideU} ${shortOrd}`));
        return {
            isBuy,
            side: sideU,
            isStop,
            isMarketNow,
            isLastClose,
            isDiscountMarket,
            kindLabel,
            displayLabel,
            engineOrderType: isMarketNow ? 'market' : (isStop ? 'stop' : 'exact_limit'),
            color: (isMarketNow || isDiscountMarket) ? '#d97706' : (isLastClose ? '#0ea5e9' : (isBuy ? '#2962ff' : '#f23645'))
        };
    }

    function syncLiveDraftOrderState(ui, opts = {}) {
        const draft = ui._draftPendingOrder;
        if (!draft) return false;
        const currentSym = ui.currentSymbol.split(':').pop().toUpperCase().trim();
        const dSym = (draft.symbol || '').split(':').pop().toUpperCase().trim();
        if (dSym !== currentSym) return false;

        const dData = ui.nativeOrderLines ? ui.nativeOrderLines.get('__DRAFT__') : null;
        if (dData && dData._isDraftDragging) return false;
        const pxEl = document.getElementById('tv-pend-inline-price');
        if (pxEl && document.activeElement === pxEl) return false;

        const dDec = ui._getSymbolDecimals(currentSym);
        const anchorLine = dData && dData.line;
        let nextPx = Number(draft.price || 0);
        let nextType = draft.orderType;
        let nextMt5 = draft.mt5_type;

        if (draft.draftMarketLock) {
            const isBuyD = String(draft.type || 'BUY').toUpperCase() !== 'SELL';
            const refPx = isBuyD
                ? (Number(ui.currentAsk || 0) || Number(ui.currentBid || 0))
                : (Number(ui.currentBid || 0) || Number(ui.currentAsk || 0));
            if (refPx > 0) {
                nextPx = ui._roundTargetPrice(refPx, currentSym) || Number(refPx.toFixed(dDec));
                nextType = 'market';
                nextMt5 = `${isBuyD ? 'BUY' : 'SELL'}_MARKET`;
            }
        } else if (draft.draftPreset === 'last_close') {
            const liveClosePx = getLastClosedClose(ui, draft.symbol || ui.currentSymbol);
            if (liveClosePx > 0) {
                nextPx = liveClosePx;
                const dk = resolveDraftKind(ui, draft.type, nextPx, anchorLine, {
                    ignoreLock: true,
                    isLastClose: true
                });
                nextType = dk.isMarketNow ? 'market' : (dk.isStop ? 'stop' : 'limit');
                nextMt5 = dk.kindLabel;
            }
        } else if (nextPx > 0) {
            const dk = resolveDraftKind(ui, draft.type, nextPx, anchorLine, {
                ignoreLock: true,
                forcePending: true,
                isLastClose: false
            });
            nextType = dk.isStop ? 'stop' : 'limit';
            nextMt5 = dk.kindLabel;
        }

        const changed = nextPx !== Number(draft.price || 0)
            || nextType !== draft.orderType
            || nextMt5 !== draft.mt5_type;

        if (changed) {
            draft.price = nextPx;
            draft.orderType = nextType;
            draft.mt5_type = nextMt5;
            const activePend = ui._pendingTargetConfirm;
            if (activePend && activePend.actionType === 'edit_pending_order' && String(activePend.ticket) === '__DRAFT__') {
                activePend.nextPrice = nextPx;
                if (pxEl && nextPx > 0) pxEl.value = nextPx.toFixed(dDec);
                ui._syncRRGuidesForPending(activePend);
            }
            if (opts.refreshChartLine && anchorLine && dData && !dData.destroyed) {
                ui.applyPendingOrderLineProperties(anchorLine, draft, dData);
            }
        }
        return changed;
    }

    function styleDraftChartLine(ui, line, kindObj) {
        if (!line || !kindObj) return;
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const mktNow = Boolean(kindObj.isMarketNow);
        const lastCloseNow = Boolean(kindObj.isLastClose);
        const discNow = Boolean(lastCloseNow && (mktNow || kindObj.isDiscountMarket));
        const lineCol = (mktNow || discNow) ? '#d97706' : (lastCloseNow ? '#0ea5e9' : (kindObj.isBuy ? '#2962ff' : '#f23645'));
        try {
            line.setDirection(kindObj.isBuy ? 'buy' : 'sell');
            line.setLineStyle((mktNow || discNow) ? 0 : 2);
            line.setLineWidth(1);
            ui._styleOrderTargetLine(line, lineCol, 1);
            if (discNow) {
                if (typeof line.setBodyBackgroundColor === 'function') line.setBodyBackgroundColor(isDark ? '#451a03' : '#fef3c7');
                if (typeof line.setBodyTextColor === 'function') line.setBodyTextColor(isDark ? '#38bdf8' : '#b45309');
                if (typeof line.setQuantityTextColor === 'function') line.setQuantityTextColor('#ffffff');
            } else if (mktNow) {
                if (typeof line.setBodyBackgroundColor === 'function') line.setBodyBackgroundColor(isDark ? '#451a03' : '#fef3c7');
                if (typeof line.setBodyTextColor === 'function') line.setBodyTextColor(isDark ? '#fcd34d' : '#92400e');
                if (typeof line.setQuantityTextColor === 'function') line.setQuantityTextColor('#ffffff');
            } else if (lastCloseNow) {
                if (typeof line.setBodyBackgroundColor === 'function') line.setBodyBackgroundColor(isDark ? '#0c2d48' : '#e0f2fe');
                if (typeof line.setBodyTextColor === 'function') line.setBodyTextColor(isDark ? '#38bdf8' : '#0369a1');
                if (typeof line.setQuantityTextColor === 'function') line.setQuantityTextColor('#ffffff');
            }
            ui._forceLineRedraw(line);
        } catch (_) {}
    }

    const ICON_MKT_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    const ICON_CANDLE_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><line x1="8" y1="3" x2="8" y2="21"/><rect x="5" y="7" width="6" height="8" rx="1" fill="currentColor" fill-opacity="0.25"/><line x1="17" y1="5" x2="17" y2="20"/><rect x="14" y="9" width="6" height="6" rx="1"/></svg>';
    const ICON_PIN_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>';
    const ICON_CHECK_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polyline points="20 6 9 17 4 12"/></svg>';

    function getDraftModeVisuals({ isDark, isDraftBuy, draftInfo, dividerColor, mutedColor, isErr }) {
        const isLastClose = Boolean(draftInfo && draftInfo.isLastClose);
        const isDiscount = Boolean(isLastClose && (draftInfo.isMarketNow || draftInfo.isDiscountMarket));
        const pureMkt = Boolean(draftInfo && draftInfo.isMarketNow && !isLastClose);
        const isFixed = Boolean(draftInfo && !pureMkt && !isLastClose);
        const sideCol = isDraftBuy ? '#2962ff' : '#f23645';
        const borderCol = isErr ? '#f23645' : ((pureMkt || isDiscount) ? '#d97706' : (isLastClose ? '#0ea5e9' : sideCol));
        const barBg = (pureMkt || isDiscount)
            ? (isDark ? 'rgba(43,30,8,0.96)' : 'rgba(255,251,235,0.97)')
            : (isLastClose ? (isDark ? 'rgba(11,34,54,0.96)' : 'rgba(240,249,255,0.97)') : (isDark ? 'rgba(30,34,45,0.96)' : 'rgba(255,255,255,0.97)'));
        const glowShadow = (pureMkt || isDiscount)
            ? `0 0 0 1px ${borderCol}, 0 4px 14px rgba(217,119,6,0.28)`
            : (isLastClose ? `0 0 0 1px ${borderCol}, 0 4px 14px rgba(14,165,233,0.22)` : (isDark ? '0 4px 14px rgba(0,0,0,0.42)' : '0 4px 14px rgba(19,23,34,0.10)'));
        const pxLblTxt = pureMkt ? 'Mkt' : (isLastClose ? 'Close' : 'Px');
        const pxLblCol = (pureMkt || isDiscount) ? '#d97706' : (isLastClose ? (isDark ? '#38bdf8' : '#0284c7') : sideCol);
        const pxBgCol = (pureMkt || isDiscount)
            ? (isDark ? 'rgba(58,38,7,0.85)' : '#fef3c7')
            : (isLastClose ? (isDark ? 'rgba(12,45,72,0.85)' : '#e0f2fe') : (isDark ? 'rgba(19,23,34,0.78)' : '#f8fafc'));
        const fixedLbl = isFixed ? (draftInfo.isStop ? 'STOP' : 'LIMIT') : 'Limit';
        const badgeTxt = isDiscount ? 'DISCOUNT' : (pureMkt ? 'LIVE' : (isLastClose ? 'LIMIT' : 'FIXED'));
        const badgeTitle = isDiscount
            ? `Favored Discount: live ${isDraftBuy ? 'Ask' : 'Bid'} is already better than Last Close — clicking Place executes instant at Market discount!`
            : (pureMkt
                ? `Live Market tracking (${isDraftBuy ? 'Ask' : 'Bid'}) — updates continuously until placed`
                : (isLastClose
                    ? 'Tracks last closed candle close until placed (places LIMIT)'
                    : 'Fixed specified price (pinned where clicked/dragged)'));
        const badgeBg = (pureMkt || isDiscount) ? 'rgba(245,158,11,0.16)' : (isLastClose ? 'rgba(14,165,233,0.14)' : (isDark ? 'rgba(255,255,255,0.06)' : 'rgba(19,23,34,0.05)'));
        const badgeBdr = (pureMkt || isDiscount) ? 'rgba(217,119,6,0.55)' : (isLastClose ? 'rgba(14,165,233,0.5)' : dividerColor);
        const badgeCol = (pureMkt || isDiscount) ? (isDark ? '#fbbf24' : '#b45309') : (isLastClose ? (isDark ? '#38bdf8' : '#0369a1') : mutedColor);
        const confirmBg = (pureMkt || isDiscount) ? '#d97706' : (isLastClose ? '#0284c7' : sideCol);
        return { mktNow: pureMkt, isLastClose, isDiscount, isFixed, sideCol, borderCol, barBg, glowShadow, pxLblTxt, pxLblCol, pxBgCol, fixedLbl, badgeTxt, badgeTitle, badgeBg, badgeBdr, badgeCol, confirmBg };
    }

    function buildDraftModeBarHtml({ isDark, isDraftBuy, draftInfo, dividerColor, mutedColor }) {
        const v = getDraftModeVisuals({ isDark, isDraftBuy, draftInfo, dividerColor, mutedColor, isErr: false });
        const segBg = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(19,23,34,0.04)';
        return `<span style="display:inline-flex;align-items:center;height:19px;padding:1px;gap:1px;border:1px solid ${dividerColor};border-radius:5px;background:${segBg};"><button id="tv-pend-draft-snap-mkt" type="button" title="Market Mode: follows live ${isDraftBuy ? 'Ask' : 'Bid'} until placed" style="display:inline-flex;align-items:center;gap:3px;height:100%;padding:0 6px;border:none;border-radius:4px;background:${v.mktNow ? '#f59e0b' : 'transparent'};color:${v.mktNow ? '#111827' : mutedColor};font-size:9.5px;font-weight:${v.mktNow ? '800' : '600'};cursor:pointer;white-space:nowrap;">${ICON_MKT_SVG}Mkt</button><button id="tv-pend-draft-last-close" type="button" title="Last Close Mode: tracks last closed candle close on active chart style until placed (discount instant if already favored)" style="display:inline-flex;align-items:center;gap:3px;height:100%;padding:0 6px;border:none;border-radius:4px;background:${v.isLastClose ? '#0284c7' : 'transparent'};color:${v.isLastClose ? '#ffffff' : mutedColor};font-size:9.5px;font-weight:${v.isLastClose ? '800' : '600'};cursor:pointer;white-space:nowrap;">${ICON_CANDLE_SVG}Last Close</button><button id="tv-pend-draft-to-pend" type="button" title="Fixed Price Mode: pinned to your clicked/typed price (Limit or Stop)" style="display:inline-flex;align-items:center;gap:3px;height:100%;padding:0 6px;border:none;border-radius:4px;background:${v.isFixed ? v.sideCol : 'transparent'};color:${v.isFixed ? '#ffffff' : mutedColor};font-size:9.5px;font-weight:${v.isFixed ? '800' : '600'};cursor:pointer;white-space:nowrap;">${ICON_PIN_SVG}${v.fixedLbl}</button></span><button id="tv-pend-draft-exec-badge" type="button" title="${v.badgeTitle}" style="display:inline-flex;align-items:center;height:19px;padding:0 5px;border-radius:5px;background:${v.badgeBg};border:1px solid ${v.badgeBdr};color:${v.badgeCol};font-size:9px;font-weight:800;letter-spacing:0.25px;cursor:pointer;white-space:nowrap;">${v.badgeTxt}</button>`;
    }

    function updateDraftExecIndicator(ui, kindObj) {
        if (!kindObj) return;
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const isErr = Boolean(ui._pendingTargetConfirm && ui._pendingTargetConfirm.status === 'error');
        const mktNow = Boolean(kindObj.isMarketNow);
        const isLastClose = Boolean(kindObj.isLastClose);
        const isDiscount = Boolean(isLastClose && (mktNow || kindObj.isDiscountMarket));
        const barEl = document.getElementById('tv-target-confirm-bar');
        const indKey = `${kindObj.side}:${mktNow ? 1 : 0}:${kindObj.isStop ? 1 : 0}:${isLastClose ? 1 : 0}:${isDiscount ? 1 : 0}:${isDark ? 1 : 0}:${isErr ? 1 : 0}`;
        if (barEl && barEl.dataset && barEl.dataset.draftIndKey === indKey) return;
        if (barEl && barEl.dataset) barEl.dataset.draftIndKey = indKey;

        const dividerColor = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.12)';
        const mutedC = isDark ? '#787b86' : '#6a6d78';
        const v = getDraftModeVisuals({ isDark, isDraftBuy: kindObj.isBuy, draftInfo: kindObj, dividerColor, mutedColor: mutedC, isErr });
        const actEl = document.getElementById('tv-target-confirm-actions');
        const badgeEl = document.getElementById('tv-pend-draft-exec-badge');
        const applyBtn = document.getElementById('tv-target-confirm-apply');
        const pxEl = document.getElementById('tv-pend-inline-price');
        const pxLblEl = document.getElementById('tv-pend-inline-px-lbl');
        const snapBtnEl = document.getElementById('tv-pend-draft-snap-mkt');
        const toPendBtnEl = document.getElementById('tv-pend-draft-to-pend');
        const lastCloseBtnEl = document.getElementById('tv-pend-draft-last-close');

        for (const el of [barEl, actEl]) {
            if (!el) continue;
            el.style.borderTopColor = v.borderCol;
            el.style.borderBottomColor = v.borderCol;
            if (el === barEl) el.style.borderLeftColor = v.borderCol;
            if (el === actEl) el.style.borderRightColor = v.borderCol;
            el.style.background = v.barBg;
            el.style.boxShadow = v.glowShadow;
            if (el.dataset) el.dataset.borderColor = v.borderCol;
        }
        if (pxLblEl) {
            pxLblEl.textContent = v.pxLblTxt;
            pxLblEl.style.color = v.pxLblCol;
        }
        if (pxEl) {
            pxEl.style.borderColor = v.pxLblCol;
            pxEl.style.background = v.pxBgCol;
        }
        if (snapBtnEl) {
            snapBtnEl.style.display = 'inline-flex';
            snapBtnEl.style.background = v.mktNow ? '#f59e0b' : 'transparent';
            snapBtnEl.style.color = v.mktNow ? '#111827' : mutedC;
            snapBtnEl.style.fontWeight = v.mktNow ? '800' : '600';
        }
        if (lastCloseBtnEl) {
            lastCloseBtnEl.style.display = 'inline-flex';
            lastCloseBtnEl.style.background = v.isLastClose ? '#0284c7' : 'transparent';
            lastCloseBtnEl.style.color = v.isLastClose ? '#ffffff' : mutedC;
            lastCloseBtnEl.style.fontWeight = v.isLastClose ? '800' : '600';
        }
        if (toPendBtnEl) {
            toPendBtnEl.style.display = 'inline-flex';
            toPendBtnEl.innerHTML = `${ICON_PIN_SVG}${v.fixedLbl}`;
            toPendBtnEl.style.background = v.isFixed ? v.sideCol : 'transparent';
            toPendBtnEl.style.color = v.isFixed ? '#ffffff' : mutedC;
            toPendBtnEl.style.fontWeight = v.isFixed ? '800' : '600';
        }
        if (badgeEl) {
            badgeEl.textContent = v.badgeTxt;
            badgeEl.title = v.badgeTitle;
            badgeEl.style.background = v.badgeBg;
            badgeEl.style.border = `1px solid ${v.badgeBdr}`;
            badgeEl.style.color = v.badgeCol;
        }
        if (applyBtn && !isErr) {
            applyBtn.style.background = v.confirmBg;
            applyBtn.title = v.isDiscount
                ? `Favored Discount: executes instant ${kindObj.side} MARKET now (Enter)`
                : (v.mktNow
                    ? 'EXECUTES IMMEDIATELY AT MARKET (Enter)'
                    : `Place ${v.isLastClose ? 'Last Close ' : ''}${kindObj.isStop ? 'STOP' : 'LIMIT'} order on MT5 (Enter)`);
            applyBtn.innerHTML = v.isDiscount
                ? `<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:800;letter-spacing:0.2px;white-space:nowrap;">${ICON_CANDLE_SVG}${kindObj.side} DISC${ICON_CHECK_SVG}</span>`
                : (v.mktNow
                    ? `<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:800;letter-spacing:0.2px;white-space:nowrap;">${ICON_MKT_SVG}${kindObj.side} MKT${ICON_CHECK_SVG}</span>`
                    : (v.isLastClose
                        ? `<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:800;white-space:nowrap;">${ICON_CANDLE_SVG}PLACE LIMIT${ICON_CHECK_SVG}</span>`
                        : `<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:800;white-space:nowrap;">PLACE ${kindObj.isStop ? 'STOP' : 'LIMIT'}${ICON_CHECK_SVG}</span>`));
        }
    }

    function evaluateActiveCloseLastClose(ui, pos) {
        if (!ui || !pos) return { lastClosePx: 0, isBuy: true, exitRef: 0, isFavored: false };
        const lastClosePx = getLastClosedClose(ui, pos.symbol);
        const isBuy = String(pos.type || 'BUY').toUpperCase().includes('BUY');
        ui.syncPricesWithChart();
        const exitRef = isBuy
            ? (Number(ui.currentBid || 0) || Number(ui.currentAsk || 0) || Number(pos.current_price || 0))
            : (Number(ui.currentAsk || 0) || Number(ui.currentBid || 0) || Number(pos.current_price || 0));
        const isFavored = Boolean(lastClosePx > 0 && exitRef > 0 && (isBuy ? exitRef >= lastClosePx : exitRef <= lastClosePx));
        return { lastClosePx, isBuy, exitRef, isFavored };
    }

    function buildClosePosLastCloseActionHtml(ui, pos, dividerColor) {
        const info = evaluateActiveCloseLastClose(ui, pos);
        if (!(info.lastClosePx > 0)) return '';
        const dec = ui._getSymbolDecimals(pos.symbol);
        const pxStr = info.lastClosePx.toFixed(dec);
        const isDark = Boolean(ui && ui.getTheme && ui.getTheme().isDark);
        const fg = info.isFavored ? (isDark ? '#fbbf24' : '#d97706') : (isDark ? '#38bdf8' : '#0284c7');
        const bg = info.isFavored
            ? (isDark ? 'rgba(217,119,6,0.16)' : 'rgba(217,119,6,0.10)')
            : (isDark ? 'rgba(2,132,199,0.16)' : 'rgba(2,132,199,0.08)');
        const label = info.isFavored ? `${ICON_MKT_SVG}Last` : `${ICON_CANDLE_SVG}Last Close`;
        const title = info.isFavored
            ? `Favored Market (${info.exitRef.toFixed(dec)} vs Last Close ${pxStr}): click to close instantly at discount/favored Market`
            : `Exit via Limit TP at Last Close (${pxStr})`;
        return `<button id="tv-target-confirm-close-last-close" type="button" data-card-tone="${info.isFavored ? 'amber' : 'sky'}" title="${title}" style="cursor:pointer;border:none;border-left:1px solid ${dividerColor};height:100%;padding:0 7px;background:${bg};color:${fg};font-size:10px;font-weight:700;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;">${label}</button>`;
    }

    function syncDraftEntryLine(ui, data, line, fallbackOrd, commitMove = false) {
        const curOrd = data.ord || fallbackOrd;
        if (!curOrd || !line) return;
        const newPrice = line.getPrice();
        if (!(newPrice > 0)) return;
        data._isDraftDragging = !commitMove;
        const isDarkDrag = Boolean(ui.getTheme && ui.getTheme().isDark);
        const d = ui._getSymbolDecimals(curOrd.symbol || ui.currentSymbol);
        let p = ui._roundTargetPrice(newPrice, curOrd.symbol || ui.currentSymbol) || Number(newPrice.toFixed(d));
        const rawKind = ui._resolveDraftOrderKind(curOrd.type, p, line, { ignoreLock: true });
        const prevLocked = Boolean(curOrd.draftMarketLock);
        curOrd.draftPreset = null;
        curOrd.draftPendingLock = true;
        curOrd.specifiedPrice = p;
        if (!rawKind.isMarketNow) {
            curOrd.draftMarketLock = false;
        } else if (commitMove) {
            curOrd.draftMarketLock = true;
            curOrd.draftPendingLock = false;
            const refLive = rawKind.isBuy
                ? (Number(ui.currentAsk || 0) || Number(ui.currentBid || 0))
                : (Number(ui.currentBid || 0) || Number(ui.currentAsk || 0));
            if (refLive > 0) {
                p = ui._roundTargetPrice(refLive, curOrd.symbol || ui.currentSymbol) || Number(refLive.toFixed(d));
                try { line.setPrice(p); } catch (_) {}
            }
        }
        const nextKind = rawKind;
        curOrd.price = p;
        curOrd.orderType = nextKind.isMarketNow ? 'market' : (nextKind.isStop ? 'stop' : 'limit');
        curOrd.mt5_type = nextKind.kindLabel;
        data.lastPrice = p;
        const nxtTxt = nextKind.displayLabel;
        if (data.lastType !== nxtTxt) {
            data.lastType = nxtTxt;
            try { line.setText(nxtTxt); } catch (_) {}
        }
        const styleKey = `${nextKind.isBuy ? 'B' : 'S'}:${nextKind.isMarketNow ? 'MKT' : (nextKind.isLastClose ? 'LC' : 'PEND')}:${isDarkDrag ? 'D' : 'L'}`;
        if (data.lastDraftStyleKey !== styleKey) {
            data.lastDraftStyleKey = styleKey;
            styleDraftChartLine(ui, line, nextKind);
        }
        if (commitMove && prevLocked !== Boolean(curOrd.draftMarketLock)) {
            const activePendNow = ui._pendingTargetConfirm;
            if (activePendNow && activePendNow.actionType === 'edit_pending_order' && String(activePendNow.ticket) === String(curOrd.ticket)) {
                activePendNow.nextPrice = p;
                ui._renderTargetConfirmBar();
            }
        } else {
            updateDraftExecIndicator(ui, nextKind);
        }
        const activePend = ui._pendingTargetConfirm;
        if (activePend && activePend.actionType === 'edit_pending_order' && String(activePend.ticket) === String(curOrd.ticket)) {
            activePend.nextPrice = p;
            const pxIn = document.getElementById('tv-pend-inline-price');
            if (pxIn && document.activeElement !== pxIn) pxIn.value = p.toFixed(d);
            ui._syncRRGuidesForPending(activePend);
        }
        if (commitMove) {
            ui.syncNativeChartLines();
        }
    }

    function syncEntryDragMove(ui, data, line, fallbackOrd) {
        const curOrd = data.ord || fallbackOrd;
        if (!curOrd || !line) return;
        if (curOrd.isDraft) {
            syncDraftEntryLine(ui, data, line, fallbackOrd, false);
            return;
        }
        const np = line.getPrice();
        if (!(np > 0)) return;
        const dec = ui._getSymbolDecimals(curOrd.symbol || ui.currentSymbol);
        const p = ui._roundTargetPrice(np, curOrd.symbol || ui.currentSymbol) || Number(np.toFixed(dec));
        data.lastPrice = p;
        const bundle = (!curOrd.isDraft && typeof ui._getActiveClusterBundle === 'function')
            ? ui._getActiveClusterBundle(curOrd.ticket, 'pos')
            : null;
        const membersToMove = (bundle && bundle.count > 1)
            ? bundle.members.map(m => (m.data && m.data.ord) || m.ord || m.pos).filter(Boolean)
            : [curOrd];
        const hps = window.TVHoverPriceScale;
        const crossesMkt = Boolean(hps && typeof hps.isPendingCrossingMarket === 'function' && hps.isPendingCrossingMarket(ui, membersToMove, p, Number(curOrd.price || 0)));
        if (bundle && bundle.count > 1) {
            const nextTxt = crossesMkt ? `⚡ EXEC MKT? ×${bundle.count}` : `×${bundle.count} ${String(curOrd.orderType || 'LIMIT').toUpperCase()}`;
            if (data.lastText !== nextTxt) {
                data.lastText = nextTxt;
                try { line.setText(nextTxt); } catch (_) {}
            }
        } else if (crossesMkt) {
            const nextTxt = `⚡ EXEC MKT? ${p.toFixed(dec)}`;
            if (data.lastText !== nextTxt) {
                data.lastText = nextTxt;
                try { line.setText(nextTxt); } catch (_) {}
            }
        }
        const activePend = ui._pendingTargetConfirm;
        if (activePend && activePend.actionType === 'edit_pending_order' && String(activePend.ticket) === String(curOrd.ticket)) {
            activePend.nextPrice = p;
            const pxIn = document.getElementById('tv-pend-inline-price');
            if (pxIn && document.activeElement !== pxIn) pxIn.value = p.toFixed(dec);
            ui._syncRRGuidesForPending(activePend);
        }
    }

    async function commitEntryDragMove(ui, data, line, fallbackOrd, fallbackPrice = 0, explicitNewPrice = null, explicitPrevPrice = null, explicitForceConfirm = false) {
        const curOrd = data.ord || fallbackOrd;
        if (!curOrd || !line) return;
        if (curOrd.isDraft) {
            syncDraftEntryLine(ui, data, line, fallbackOrd, true);
            return;
        }
        const prevOrdPx = explicitPrevPrice > 0 ? Number(explicitPrevPrice) : Number(curOrd.price || fallbackPrice || 0);
        const newPrice = explicitNewPrice > 0 ? explicitNewPrice : line.getPrice();
        if (newPrice && newPrice > 0) {
            const sym = curOrd.symbol || ui.currentSymbol;
            const dec = ui._getSymbolDecimals(sym);
            const p = ui._roundTargetPrice(newPrice, sym) || Number(newPrice.toFixed(dec));
            const bundle = typeof ui._getActiveClusterBundle === 'function'
                ? ui._getActiveClusterBundle(curOrd.ticket, 'pos')
                : null;
            const membersToMove = (bundle && bundle.count > 1)
                ? bundle.members.map(m => (m.data && m.data.ord) || m.ord || m.pos).filter(Boolean)
                : [curOrd];
            const hps = window.TVHoverPriceScale;

            if (!explicitForceConfirm && hps && typeof hps.isPendingCrossingMarket === 'function' && hps.isPendingCrossingMarket(ui, membersToMove, p, prevOrdPx)) {
                if (typeof hps.queuePendingMarketCrossConfirm === 'function') {
                    hps.queuePendingMarketCrossConfirm(ui, {
                        data,
                        line,
                        curOrd,
                        members: membersToMove,
                        prevPrice: prevOrdPx,
                        nextPrice: p,
                        decimals: dec
                    });
                    return;
                }
            }

            if (membersToMove.length > 1 && hps && typeof hps.batchMovePendingOrders === 'function') {
                const batchRes = await hps.batchMovePendingOrders(ui, membersToMove, p);
                if (batchRes.okCount === 0 && batchRes.failMsg) {
                    if (window.FyersAPI && window.FyersAPI.showToast) {
                        window.FyersAPI.showToast(`Modify ${membersToMove.length} orders failed: ${batchRes.failMsg}`, 'error');
                    }
                    data.lastPrice = prevOrdPx;
                    try { line.setPrice(prevOrdPx); } catch (_) {}
                } else {
                    data.lastPrice = p;
                    if (data.ord) data.ord = { ...curOrd, price: p };
                    ui.syncNativeChartLines();
                }
            } else if (window.TradingEngine) {
                const res = await window.TradingEngine.modifyOrder({ ticket: curOrd.ticket, price: p, accountId: curOrd.account_id });
                if (res && res.success === false) {
                    if (window.FyersAPI && window.FyersAPI.showToast) {
                        window.FyersAPI.showToast(`Modify order #${curOrd.ticket} failed: ${res.error || 'Rejected'}`, 'error');
                    }
                    data.lastPrice = prevOrdPx;
                    try { line.setPrice(prevOrdPx); } catch (_) {}
                } else {
                    data.lastPrice = p;
                    if (data.ord) data.ord = { ...curOrd, price: p };
                    const activePend = ui._pendingTargetConfirm;
                    if (activePend && activePend.actionType === 'edit_pending_order' && String(activePend.ticket) === String(curOrd.ticket)) {
                        activePend.nextPrice = p;
                        const pxIn = document.getElementById('tv-pend-inline-price');
                        if (pxIn) pxIn.value = p.toFixed(dec);
                    }
                    ui.syncNativeChartLines();
                }
            } else if (window.PaperTrading) {
                window.PaperTrading.modifyOrder({ ticket: curOrd.ticket, price: p });
                data.lastPrice = p;
                if (data.ord) data.ord = { ...curOrd, price: p };
                ui.syncNativeChartLines();
            }
            if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel();
        }
    }

    function installMobileChartUiFixes(attempt = 0) {
        try {
            const iframe = document.querySelector('iframe[id^="tradingview_"]');
            const iframeDoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
            if (!iframeDoc || !iframeDoc.head) {
                if (attempt < 20) setTimeout(() => installMobileChartUiFixes(attempt + 1), 250);
                return;
            }
            if (!iframeDoc.getElementById('tv-mobile-ui-polish-css')) {
                const st = iframeDoc.createElement('style');
                st.id = 'tv-mobile-ui-polish-css';
                st.textContent = `
                    .tv-legend-acc-pill {
                        min-width: 0 !important;
                        overflow: hidden !important;
                    }
                    .tv-legend-acc-pill > span:nth-child(2) {
                        min-width: 0 !important;
                        overflow: hidden !important;
                        text-overflow: ellipsis !important;
                        white-space: nowrap !important;
                    }
                    @media (min-width: 721px) and (pointer: fine) {
                        #tv-mob-quick-draft-bar {
                            display: none !important;
                        }
                    }
                    @media (max-width: 560px) {
                        #header-toolbar-broker-manager,
                        #header-toolbar-mt5-manager,
                        #header-toolbar-option-chain,
                        #header-toolbar-watchlist,
                        #header-toolbar-trade-manager,
                        #header-toolbar-dataset-timing {
                            margin: 0 1px !important;
                        }
                    }
                    @media (max-width: 720px), (pointer: coarse) {
                        [data-qa-id="legend-sources-wrapper"] {
                            max-width: 100% !important;
                        }
                        #tv-native-onchart-trade-widget {
                            max-width: calc(100vw - 148px) !important;
                            max-height: 220px !important;
                            box-sizing: border-box !important;
                            overflow: hidden !important;
                            transition: max-height 0.24s ease, margin 0.24s ease, opacity 0.2s ease, visibility 0.24s ease !important;
                        }
                        body:not(.tv-mob-hud-visible) #tv-native-onchart-trade-widget {
                            display: none !important;
                            max-height: 0 !important;
                            min-height: 0 !important;
                            margin: 0 !important;
                            padding: 0 !important;
                            opacity: 0 !important;
                            visibility: hidden !important;
                            pointer-events: none !important;
                        }
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-series-item"] {
                            padding-bottom: 0 !important;
                            margin-bottom: 0 !important;
                        }
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-sources-wrapper"] {
                            margin-top: 2px !important;
                            padding-top: 0 !important;
                        }
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-source-item"]:not(.tv-mob-fade-study) {
                            min-height: 20px !important;
                            height: auto !important;
                            padding-top: 0 !important;
                            padding-bottom: 0 !important;
                        }
                        #tv-mob-quick-draft-bar {
                            position: absolute !important;
                            bottom: 48px !important;
                            left: var(--tv-mob-plot-cx, 50%) !important;
                            transform: translateX(-50%) !important;
                            max-width: calc(var(--tv-mob-plot-w, 100%) - 12px) !important;
                            z-index: 6 !important;
                            display: inline-flex !important;
                            align-items: center !important;
                            gap: 5px !important;
                            padding: 2px !important;
                            border-radius: 8px !important;
                            background: rgba(255, 255, 255, 0.88) !important;
                            border: 1px solid rgba(19, 23, 34, 0.14) !important;
                            backdrop-filter: blur(6px) !important;
                            -webkit-backdrop-filter: blur(6px) !important;
                            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12) !important;
                            transition: opacity 0.22s ease, visibility 0.22s ease !important;
                        }
                        .chart-widget--themed-dark #tv-mob-quick-draft-bar {
                            background: rgba(30, 34, 45, 0.90) !important;
                            border-color: rgba(255, 255, 255, 0.16) !important;
                            box-shadow: 0 3px 10px rgba(0, 0, 0, 0.38) !important;
                        }
                        body.tv-mob-hud-visible #tv-mob-quick-draft-bar {
                            opacity: 0 !important;
                            visibility: hidden !important;
                            pointer-events: none !important;
                        }
                        body:not(.tv-mob-hud-visible) #tv-mob-quick-draft-bar {
                            opacity: 0.96 !important;
                            visibility: visible !important;
                            pointer-events: auto !important;
                        }
                        .tv-mob-qd-btn {
                            height: 24px !important;
                            padding: 0 9px !important;
                            border-radius: 6px !important;
                            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
                            font-size: 10.5px !important;
                            font-weight: 800 !important;
                            letter-spacing: 0.2px !important;
                            cursor: pointer !important;
                            display: inline-flex !important;
                            align-items: center !important;
                            gap: 3px !important;
                            white-space: nowrap !important;
                            touch-action: manipulation !important;
                        }
                        .tv-mob-qd-sell {
                            background: rgba(242, 54, 69, 0.12) !important;
                            border: 1px solid rgba(242, 54, 69, 0.38) !important;
                            color: #f23645 !important;
                        }
                        .tv-mob-qd-buy {
                            background: rgba(41, 98, 255, 0.12) !important;
                            border: 1px solid rgba(41, 98, 255, 0.38) !important;
                            color: #2962ff !important;
                        }
                        body:not(.tv-mob-hud-visible) #tv-native-onchart-trade-widget .tv-dock-card,
                        body:not(.tv-mob-hud-visible) #tv-native-onchart-trade-widget .tv-dock-card * {
                            pointer-events: none !important;
                        }
                        body.tv-mob-hud-visible #tv-native-onchart-trade-widget {
                            opacity: 1 !important;
                            visibility: visible !important;
                        }
                        [data-qa-id="legend-sources-wrapper"] .tv-mob-fade-study,
                        [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-toggler-wrapper"],
                        [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-collapsed-sources-counter"] {
                            transition: opacity 0.28s ease, visibility 0.28s ease !important;
                        }
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-sources-wrapper"] .tv-mob-fade-study,
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-toggler-wrapper"],
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-collapsed-sources-counter"] {
                            opacity: 0 !important;
                            visibility: hidden !important;
                            pointer-events: none !important;
                        }
                        body:not(.tv-mob-hud-visible) [data-qa-id="legend-sources-wrapper"] .tv-mob-fade-study * {
                            pointer-events: none !important;
                        }
                        body.tv-mob-hud-visible [data-qa-id="legend-sources-wrapper"] .tv-mob-fade-study,
                        body.tv-mob-hud-visible [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-toggler-wrapper"],
                        body.tv-mob-hud-visible [data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-collapsed-sources-counter"] {
                            opacity: 1 !important;
                            visibility: visible !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-card {
                            flex-direction: column !important;
                            align-items: stretch !important;
                            width: 244px !important;
                            max-width: calc(100vw - 148px) !important;
                            box-sizing: border-box !important;
                            padding: 4px !important;
                            gap: 4px !important;
                            opacity: 0.96 !important;
                            background: rgba(255, 255, 255, 0.88) !important;
                            backdrop-filter: blur(6px) !important;
                            -webkit-backdrop-filter: blur(6px) !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-card.tv-dock-dark {
                            background: rgba(30, 34, 45, 0.90) !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dom-matrix {
                            min-width: 0 !important;
                            width: 100% !important;
                            grid-template-columns: 58px minmax(74px, 1fr) 58px !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dom-action-btn {
                            width: 100% !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-divider {
                            width: 100% !important;
                            height: 1px !important;
                            margin: 1px 0 !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-controls {
                            width: 100% !important;
                            min-width: 0 !important;
                            height: auto !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-ctrl-row {
                            width: 100% !important;
                            height: auto !important;
                            flex-wrap: nowrap !important;
                            gap: 4px !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-controls .tv-legend-acc-pill {
                            flex: 1 1 90px !important;
                            min-width: 0 !important;
                        }
                        #tv-native-onchart-trade-widget .tv-dock-controls .tv-dock-mini-btn {
                            flex: 1 1 0 !important;
                            height: 25px !important;
                            padding: 0 6px !important;
                        }
                        @media (max-width: 440px) {
                            #tv-native-onchart-trade-widget .tv-dock-card {
                                padding: 3px !important;
                                gap: 3px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dom-matrix {
                                grid-template-columns: 52px minmax(64px, 1fr) 52px !important;
                                gap: 3px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dom-action-btn {
                                width: 100% !important;
                                font-size: 8px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dom-price {
                                font-size: 11.5px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dom-quote-cell {
                                padding: 0 3px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dock-controls .tv-legend-lot-step {
                                width: 16px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dock-controls .tv-legend-lot-input {
                                width: 32px !important;
                                font-size: 10.5px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dock-controls .tv-legend-acc-pill {
                                flex: 1 1 68px !important;
                                padding: 0 5px !important;
                                font-size: 10px !important;
                            }
                            #tv-native-onchart-trade-widget .tv-dock-controls .tv-dock-mini-btn {
                                padding: 0 4px !important;
                                font-size: 9.5px !important;
                            }
                        }
                        .chart-widget .control-bar-wrapper {
                            width: auto !important;
                            left: var(--tv-mob-plot-cx, 50%) !important;
                            right: auto !important;
                            transform: translateX(-50%) !important;
                            max-width: calc(var(--tv-mob-plot-w, 100%) - 12px) !important;
                            z-index: 6 !important;
                        }
                        .chart-widget .control-bar:not(.control-bar__btn) {
                            display: flex !important;
                            align-items: center !important;
                            gap: 4px !important;
                            width: auto !important;
                            height: auto !important;
                            padding: 2px 4px !important;
                            background: transparent !important;
                            transition: opacity 0.16s ease, visibility 0.16s ease !important;
                        }
                        .chart-widget:not(.tv-mob-ctrl-visible) .control-bar:not(.control-bar__btn) {
                            opacity: 0 !important;
                            visibility: hidden !important;
                            pointer-events: none !important;
                        }
                        .chart-widget.tv-mob-ctrl-visible .control-bar:not(.control-bar__btn),
                        .chart-widget.tv-mob-ctrl-visible .control-bar.control-bar--hidden:not(.control-bar__btn) {
                            visibility: visible !important;
                            opacity: 0.94 !important;
                            pointer-events: auto !important;
                        }
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-zoom.js-hidden,
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-scroll.js-hidden,
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-zoom,
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-scroll,
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-reset-scale {
                            display: inline-flex !important;
                            align-items: center !important;
                            gap: 3px !important;
                            visibility: visible !important;
                            opacity: 1 !important;
                        }
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-zoom .control-bar__btn,
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-scroll .control-bar__btn,
                        .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-reset-scale .control-bar__btn {
                            display: inline-flex !important;
                            align-items: center !important;
                            justify-content: center !important;
                            visibility: visible !important;
                            opacity: 1 !important;
                            pointer-events: auto !important;
                            width: 26px !important;
                            height: 26px !important;
                            min-width: 26px !important;
                            min-height: 26px !important;
                            margin: 0 !important;
                            border-radius: 6px !important;
                            box-shadow: 0 1px 4px rgba(0, 0, 0, 0.16) !important;
                        }
                        @media (max-width: 440px) {
                            #tv-mob-quick-draft-bar {
                                gap: 3px !important;
                            }
                            .tv-mob-qd-btn {
                                height: 23px !important;
                                padding: 0 7px !important;
                                font-size: 10px !important;
                            }
                            .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-zoom,
                            .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-scroll,
                            .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-reset-scale {
                                gap: 2px !important;
                            }
                            .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-zoom .control-bar__btn,
                            .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-scroll .control-bar__btn,
                            .chart-widget.tv-mob-ctrl-visible .control-bar .control-bar__group.js-btn-group-reset-scale .control-bar__btn {
                                width: 24px !important;
                                height: 24px !important;
                                min-width: 24px !important;
                                min-height: 24px !important;
                            }
                        }
                    }
                `;
                iframeDoc.head.appendChild(st);
            }
            if (!iframeDoc._tvMobCtrlTapBound) {
                iframeDoc._tvMobCtrlTapBound = true;
                let mobHideTimer = null;
                let touchDrag = null;
                const IDLE_HIDE_MS = 3000;

                const isMobileOrTouchEnv = () => {
                    try {
                        return (window.innerWidth || 1200) <= 720 || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
                    } catch (_) {
                        return false;
                    }
                };

                const hideOverlays = () => {
                    try {
                        const hasFocusInHud = iframeDoc.activeElement && iframeDoc.activeElement.closest && iframeDoc.activeElement.closest('#tv-native-onchart-trade-widget');
                        const accPop = document.getElementById('tv-acc-switcher-popover');
                        const isAccOpen = Boolean(accPop && accPop.style.display !== 'none');
                        if (hasFocusInHud || isAccOpen) {
                            mobHideTimer = setTimeout(hideOverlays, IDLE_HIDE_MS);
                            return;
                        }
                    } catch (_) {}
                    iframeDoc.querySelectorAll('.chart-widget.tv-mob-ctrl-visible').forEach((cw) => {
                        cw.classList.remove('tv-mob-ctrl-visible');
                    });
                    if (iframeDoc.body) iframeDoc.body.classList.remove('tv-mob-hud-visible');
                };

                const scheduleHide = () => {
                    if (mobHideTimer) clearTimeout(mobHideTimer);
                    mobHideTimer = setTimeout(hideOverlays, IDLE_HIDE_MS);
                };

                const syncPlotCenter = (cwArg) => {
                    try {
                        const list = cwArg ? [cwArg] : Array.from(iframeDoc.querySelectorAll('.chart-widget'));
                        for (const cw of list) {
                            if (!cw) continue;
                            const plotEl = cw.querySelector('.chart-gui-wrapper');
                            if (!plotEl) continue;
                            const cwRect = cw.getBoundingClientRect();
                            const plotRect = plotEl.getBoundingClientRect();
                            if (plotRect.width > 40 && cwRect.width > 40) {
                                const cx = Math.round((plotRect.left - cwRect.left) + (plotRect.width / 2));
                                cw.style.setProperty('--tv-mob-plot-cx', `${cx}px`);
                                cw.style.setProperty('--tv-mob-plot-w', `${Math.round(plotRect.width)}px`);
                            }
                        }
                    } catch (_) {}
                };

                const revealAll = (cw) => {
                    if (iframeDoc.body) iframeDoc.body.classList.add('tv-mob-hud-visible');
                    const targetCw = cw || iframeDoc.querySelector('.chart-widget');
                    if (targetCw) targetCw.classList.add('tv-mob-ctrl-visible');
                    syncPlotCenter(targetCw);
                    scheduleHide();
                };

                const ensureQuickDraftBar = () => {
                    try {
                        const cw = iframeDoc.querySelector('.chart-widget');
                        if (!cw) return;
                        syncPlotCenter(cw);
                        if (cw.querySelector('#tv-mob-quick-draft-bar')) return;
                        const qdBar = iframeDoc.createElement('div');
                        qdBar.id = 'tv-mob-quick-draft-bar';
                        qdBar.innerHTML = `
                            <button id="tv-mob-qd-sell" type="button" class="tv-mob-qd-btn tv-mob-qd-sell" title="Draft Market Sell Order">↘ SELL MKT</button>
                            <button id="tv-mob-qd-buy" type="button" class="tv-mob-qd-btn tv-mob-qd-buy" title="Draft Market Buy Order">↗ BUY MKT</button>
                        `;
                        const triggerDraftMkt = (side) => {
                            const ui = window.TradeUIInstance;
                            if (!ui || typeof ui.openDraftOrderLine !== 'function') return;
                            const px = side === 'SELL'
                                ? (Number(ui.currentBid) || Number(ui.currentAsk) || null)
                                : (Number(ui.currentAsk) || Number(ui.currentBid) || null);
                            ui.openDraftOrderLine(side, px, { forceMarket: true });
                        };
                        qdBar.querySelector('#tv-mob-qd-sell').onclick = (e) => { e.stopPropagation(); triggerDraftMkt('SELL'); };
                        qdBar.querySelector('#tv-mob-qd-buy').onclick = (e) => { e.stopPropagation(); triggerDraftMkt('BUY'); };
                        cw.appendChild(qdBar);
                    } catch (_) {}
                };
                ensureQuickDraftBar();
                try {
                    if (typeof ResizeObserver === 'function') {
                        const plotRo = new ResizeObserver(() => syncPlotCenter());
                        iframeDoc.querySelectorAll('.chart-widget, .chart-gui-wrapper, .price-axis-container').forEach((el) => plotRo.observe(el));
                    }
                    window.addEventListener('resize', () => syncPlotCenter(), { passive: true });
                } catch (_) {}

                // Tag non-Volume study legend rows so Volume stays visible while other studies auto-hide after 3s
                const tagNonVolumeStudies = () => {
                    try {
                        ensureQuickDraftBar();
                        iframeDoc.querySelectorAll('[data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-source-item"]').forEach((item) => {
                            const titleEl = item.querySelector('[data-qa-id~="legend-source-title"]');
                            const rawTitle = String((titleEl && titleEl.textContent) || '').trim().toLowerCase();
                            const isVolume = rawTitle === 'volume' || rawTitle.startsWith('volume ');
                            item.classList.toggle('tv-mob-fade-study', !isVolume);
                        });
                    } catch (_) {}
                };
                tagNonVolumeStudies();
                try {
                    const legObs = new MutationObserver(() => tagNonVolumeStudies());
                    const legRoot = iframeDoc.querySelector('[data-qa-id="legend-sources-wrapper"]') || iframeDoc.body;
                    if (legRoot) legObs.observe(legRoot, { childList: true, subtree: true });
                } catch (_) {}

                // Initially show on mobile for 3s so user sees controls cleanly at load, then auto-hide
                if (isMobileOrTouchEnv()) {
                    revealAll(iframeDoc.querySelector('.chart-widget'));
                }

                const isQuickDraftTarget = (t) => Boolean(t && t.closest && t.closest('#tv-mob-quick-draft-bar'));
                const isHudOrConfirmTarget = (t) => Boolean(t && t.closest && t.closest('#tv-native-onchart-trade-widget, .tv-dock-card, .tv-order-inline-hud, .tv-confirm-pill, [data-qa-id="legend-sources-wrapper"]'));

                iframeDoc.addEventListener('pointerdown', (e) => {
                    if (!e || e.pointerType !== 'touch' || e.isPrimary === false) return;
                    if (isQuickDraftTarget(e.target)) return;
                    const cw = e.target && e.target.closest ? e.target.closest('.chart-widget') : null;
                    if (isHudOrConfirmTarget(e.target) || (e.target && e.target.closest && e.target.closest('.control-bar-wrapper'))) {
                        revealAll(cw);
                        return;
                    }
                    touchDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, cw };
                    if (cw) revealAll(cw);
                }, true);

                iframeDoc.addEventListener('pointermove', (e) => {
                    if (!e || e.pointerType !== 'touch') return;
                    if (isQuickDraftTarget(e.target)) return;
                    if (touchDrag && e.pointerId === touchDrag.id) {
                        if (Math.hypot(e.clientX - touchDrag.x, e.clientY - touchDrag.y) > 4) {
                            revealAll(touchDrag.cw || (e.target && e.target.closest ? e.target.closest('.chart-widget') : null));
                        }
                    } else {
                        const cw = e.target && e.target.closest ? e.target.closest('.chart-widget') : null;
                        if (cw) revealAll(cw);
                    }
                }, true);

                iframeDoc.addEventListener('touchmove', (e) => {
                    const t = e && e.target;
                    if (isQuickDraftTarget(t)) return;
                    const cw = t && t.closest ? t.closest('.chart-widget') : null;
                    if (cw || isHudOrConfirmTarget(t)) {
                        revealAll(cw);
                    }
                }, { passive: true, capture: true });

                iframeDoc.addEventListener('wheel', (e) => {
                    if (!isMobileOrTouchEnv()) return;
                    const cw = e && e.target && e.target.closest ? e.target.closest('.chart-widget') : null;
                    if (cw) revealAll(cw);
                }, { passive: true, capture: true });

                iframeDoc.addEventListener('pointerup', (e) => {
                    if (!e || e.pointerType !== 'touch') return;
                    if (touchDrag && e.pointerId === touchDrag.id) touchDrag = null;
                    if (isQuickDraftTarget(e.target)) return;
                    const cw = e.target && e.target.closest ? e.target.closest('.chart-widget') : null;
                    if (cw || isHudOrConfirmTarget(e.target)) {
                        revealAll(cw);
                    }
                }, true);

                iframeDoc.addEventListener('pointercancel', (e) => {
                    if (touchDrag && e && e.pointerId === touchDrag.id) touchDrag = null;
                }, true);
            }
        } catch (_) {}
    }

    installMobileChartUiFixes();

    window.TVDraftOrderModes = {
        getActiveBarsCollection,
        getLastClosedClose,
        getChartClickContext,
        resolveDraftKind,
        syncLiveDraftOrderState,
        styleDraftChartLine,
        getDraftModeVisuals,
        buildDraftModeBarHtml,
        updateDraftExecIndicator,
        evaluateActiveCloseLastClose,
        buildClosePosLastCloseActionHtml,
        syncEntryDragMove,
        commitEntryDragMove,
    };

    const PASSIVE_LINE_TOOLS = new Set(['', 'cursor', 'cross', 'arrow', 'dot']);

    function isDrawingToolNameActive(tool) {
        if (!tool) return false;
        return !PASSIVE_LINE_TOOLS.has(String(tool).trim().toLowerCase());
    }

    function installCleanChartMode(attempt = 0) {
        const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe');
        const iframeDoc = iframe && iframe.contentDocument;
        if (!iframeDoc || !iframeDoc.head || !iframeDoc.body || !window.tvWidget) {
            if (attempt < 30) setTimeout(() => installCleanChartMode(attempt + 1), 250);
            return;
        }
        if (iframeDoc.__tvCleanChartModeInstalled) return;
        iframeDoc.__tvCleanChartModeInstalled = true;

        if (!iframeDoc.getElementById('tv-mobile-clean-lock-styles')) {
            const st = iframeDoc.createElement('style');
            st.id = 'tv-mobile-clean-lock-styles';
            st.textContent = `
                @media (max-width: 720px), (pointer: coarse) {
                    body.tv-mob-clean-lock #tv-native-onchart-trade-widget,
                    body.tv-mob-clean-lock.tv-mob-hud-visible #tv-native-onchart-trade-widget,
                    body.tv-mob-clean-lock #tv-mob-quick-draft-bar,
                    body.tv-mob-clean-lock:not(.tv-mob-hud-visible) #tv-mob-quick-draft-bar,
                    body.tv-mob-clean-lock [data-tv-nonvol="1"],
                    body.tv-mob-clean-lock.tv-mob-hud-visible [data-tv-nonvol="1"],
                    body.tv-mob-clean-lock .tv-mob-nonvol-study,
                    body.tv-mob-clean-lock.tv-mob-hud-visible .tv-mob-nonvol-study,
                    body.tv-mob-clean-lock .chart-widget .control-bar,
                    body.tv-mob-clean-lock .chart-widget.tv-mob-ctrl-visible .control-bar {
                        opacity: 0 !important;
                        visibility: hidden !important;
                        pointer-events: none !important;
                    }
                    body.tv-mob-clean-lock [data-tv-nonvol="1"],
                    body.tv-mob-clean-lock.tv-mob-hud-visible [data-tv-nonvol="1"],
                    body.tv-mob-clean-lock .tv-mob-nonvol-study,
                    body.tv-mob-clean-lock.tv-mob-hud-visible .tv-mob-nonvol-study {
                        height: 0 !important;
                        min-height: 0 !important;
                        max-height: 0 !important;
                        margin: 0 !important;
                        padding-top: 0 !important;
                        padding-bottom: 0 !important;
                        border: none !important;
                        overflow: hidden !important;
                    }
                    body.tv-mob-clean-lock #tv-mob-quick-draft-bar,
                    body.tv-mob-clean-lock:not(.tv-mob-hud-visible) #tv-mob-quick-draft-bar {
                        transform: translateY(4px) scale(0.96) !important;
                    }
                }
            `;
            iframeDoc.head.appendChild(st);
        }

        const state = {
            crosshairHold: false,
            toolActive: false,
            active: false,
            holdTimer: null,
            holdPointerId: null,
            holdTouchActive: false,
            startX: 0,
            startY: 0,
            syncingDom: false,
        };

        const stripRevealedClasses = () => {
            if (!state.active || state.syncingDom) return;
            state.syncingDom = true;
            try {
                if (iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible')) {
                    iframeDoc.body.classList.remove('tv-mob-hud-visible');
                }
                const cws = iframeDoc.querySelectorAll('.chart-widget.tv-mob-ctrl-visible');
                for (const cw of cws) cw.classList.remove('tv-mob-ctrl-visible');
            } finally {
                state.syncingDom = false;
            }
        };

        const syncCleanLock = () => {
            const nextActive = Boolean(state.crosshairHold || state.toolActive);
            state.active = nextActive;
            if (!iframeDoc.body) return;
            if (nextActive) {
                iframeDoc.body.classList.add('tv-mob-clean-lock');
                stripRevealedClasses();
            } else {
                iframeDoc.body.classList.remove('tv-mob-clean-lock');
            }
        };

        const syncSelectedTool = () => {
            try {
                const w = window.tvWidget;
                const ch = w && (typeof w.selectedLineTool === 'function' ? w : (w.activeChart ? w.activeChart() : null));
                const tool = ch && typeof ch.selectedLineTool === 'function'
                    ? ch.selectedLineTool()
                    : (w && typeof w.selectedLineTool === 'function' ? w.selectedLineTool() : 'cursor');
                const nextToolActive = isDrawingToolNameActive(tool);
                if (nextToolActive !== state.toolActive) {
                    state.toolActive = nextToolActive;
                    syncCleanLock();
                }
            } catch (_) {}
        };

        const isChartPaneTouchTarget = (target) => {
            if (!target || !target.closest) return false;
            if (target.closest('#tv-native-onchart-trade-widget, #tv-mob-quick-draft-bar, .control-bar, .layout__area--left, .layout__area--top, .layout__area--right, .chart-controls-bar, [data-name="legend"]')) {
                return false;
            }
            if (target.closest('.price-axis, .time-axis')) return false;
            return target.tagName === 'CANVAS' || Boolean(target.closest('.chart-gui-wrapper'));
        };

        const isDraggingOrderLine = () => {
            const ui = window.TradeUI;
            return Boolean(ui && (ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)));
        };

        const clearHoldTimer = () => {
            if (state.holdTimer) {
                clearTimeout(state.holdTimer);
                state.holdTimer = null;
            }
        };

        const endCrosshairHold = () => {
            clearHoldTimer();
            state.holdPointerId = null;
            state.holdTouchActive = false;
            if (state.crosshairHold) {
                state.crosshairHold = false;
                syncCleanLock();
            }
        };

        const beginHoldCandidate = (clientX, clientY, target, pointerId = null, viaTouch = false) => {
            if (!isChartPaneTouchTarget(target) || isDraggingOrderLine()) return;
            clearHoldTimer();
            state.holdPointerId = pointerId;
            state.holdTouchActive = viaTouch;
            state.startX = clientX;
            state.startY = clientY;
            state.holdTimer = setTimeout(() => {
                state.holdTimer = null;
                if (isDraggingOrderLine()) return;
                state.crosshairHold = true;
                syncCleanLock();
            }, 250);
        };

        const checkHoldMove = (clientX, clientY) => {
            if (!state.holdTimer || state.crosshairHold) return;
            if (Math.hypot(clientX - state.startX, clientY - state.startY) > 10) {
                clearHoldTimer();
            }
        };

        iframeDoc.addEventListener('pointerdown', (e) => {
            setTimeout(syncSelectedTool, 40);
            if (!e || (e.pointerType !== 'touch' && e.pointerType !== 'pen')) return;
            beginHoldCandidate(e.clientX, e.clientY, e.target, e.pointerId, false);
        }, true);

        iframeDoc.addEventListener('pointermove', (e) => {
            if (!e) return;
            if (state.crosshairHold) {
                stripRevealedClasses();
                return;
            }
            if (state.holdPointerId != null && e.pointerId === state.holdPointerId) {
                checkHoldMove(e.clientX, e.clientY);
            }
        }, true);

        iframeDoc.addEventListener('touchstart', (e) => {
            if (!e || !e.touches) return;
            if (e.touches.length > 1) {
                endCrosshairHold();
                return;
            }
            if (e.touches.length !== 1 || state.holdTimer || state.crosshairHold) return;
            const t = e.touches[0];
            beginHoldCandidate(t.clientX, t.clientY, e.target, null, true);
        }, { passive: true, capture: true });

        iframeDoc.addEventListener('touchmove', (e) => {
            if (state.crosshairHold) {
                stripRevealedClasses();
                return;
            }
            if (state.holdTouchActive && e && e.touches && e.touches[0]) {
                checkHoldMove(e.touches[0].clientX, e.touches[0].clientY);
            }
        }, { passive: true, capture: true });

        iframeDoc.addEventListener('pointerup', (e) => {
            endCrosshairHold();
            setTimeout(syncSelectedTool, 60);
        }, true);
        iframeDoc.addEventListener('pointercancel', endCrosshairHold, true);
        iframeDoc.addEventListener('touchend', () => {
            endCrosshairHold();
            setTimeout(syncSelectedTool, 60);
        }, { passive: true, capture: true });
        iframeDoc.addEventListener('touchcancel', endCrosshairHold, true);
        iframeDoc.addEventListener('click', () => setTimeout(syncSelectedTool, 50), true);
        window.addEventListener('blur', endCrosshairHold);

        if (typeof MutationObserver === 'function' && iframeDoc.body) {
            const obs = new MutationObserver(() => {
                if (state.active) stripRevealedClasses();
            });
            obs.observe(iframeDoc.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
        }

        try {
            if (window.tvWidget && typeof window.tvWidget.subscribe === 'function') {
                window.tvWidget.subscribe('drawing_event', () => setTimeout(syncSelectedTool, 30));
            }
        } catch (_) {}

        setInterval(syncSelectedTool, 250);
        syncSelectedTool();

        window.TVDraftOrderModes.isCleanChartMode = () => Boolean(state.active);
        window.TVDraftOrderModes.syncCleanChartMode = () => {
            syncSelectedTool();
            syncCleanLock();
            return Boolean(state.active);
        };
    }

    function bindFullTooltipHost(doc) {
        if (!doc || !doc.head || !doc.body || doc.__tvGlobalFullTooltipsBound) return false;
        doc.__tvGlobalFullTooltipsBound = true;

        if (!doc.getElementById('tv-global-tooltip-styles')) {
            const st = doc.createElement('style');
            st.id = 'tv-global-tooltip-styles';
            st.textContent = `
                #tv-global-ui-tooltip {
                    display: none;
                    position: fixed;
                    z-index: 2147483647;
                    background: rgba(30, 34, 45, 0.97);
                    color: #f8fafc;
                    border: 1px solid rgba(255, 255, 255, 0.14);
                    border-radius: 6px;
                    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.36);
                    padding: 5px 9px;
                    font-size: 11.5px;
                    font-weight: 500;
                    line-height: 1.35;
                    font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
                    max-width: calc(100vw - 16px);
                    width: max-content;
                    white-space: normal;
                    word-break: normal;
                    overflow-wrap: break-word;
                    pointer-events: none;
                    box-sizing: border-box;
                }
                #overlap-manager-root [class*="common-tooltip"],
                #tv-global-ui-tooltip {
                    max-width: calc(100vw - 16px) !important;
                    white-space: normal !important;
                }
                @media (max-width: 720px), (pointer: coarse) {
                    body:not(.tv-mob-hud-visible) #tv-native-chart-tooltip,
                    body.tv-mob-clean-lock #tv-native-chart-tooltip,
                    body.tv-mob-clean-lock #tv-global-ui-tooltip {
                        display: none !important;
                        opacity: 0 !important;
                        visibility: hidden !important;
                        pointer-events: none !important;
                    }
                }
            `;
            doc.head.appendChild(st);
        }

        const ensureTipEl = () => {
            let tip = doc.getElementById('tv-global-ui-tooltip');
            if (!tip) {
                tip = doc.createElement('div');
                tip.id = 'tv-global-ui-tooltip';
                tip.setAttribute('role', 'tooltip');
                doc.body.appendChild(tip);
            } else if (tip.parentNode !== doc.body) {
                doc.body.appendChild(tip);
            }
            return tip;
        };

        let activeHost = null;
        let hoverTimer = null;
        let touchHoldTimer = null;
        let touchAutoHide = null;
        let touchStartX = 0;
        let touchStartY = 0;

        const clearHoverTimer = () => {
            if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
        };

        const restoreTitle = (el) => {
            if (!el || !el.hasAttribute || !el.hasAttribute('data-tv-orig-title')) return;
            const orig = el.getAttribute('data-tv-orig-title');
            el.removeAttribute('data-tv-orig-title');
            if (orig) el.setAttribute('title', orig);
        };

        const hideTip = () => {
            clearHoverTimer();
            if (touchAutoHide) { clearTimeout(touchAutoHide); touchAutoHide = null; }
            if (activeHost) {
                restoreTitle(activeHost);
                activeHost = null;
            }
            const tip = doc.getElementById('tv-global-ui-tooltip');
            if (tip) tip.style.display = 'none';
        };

        const positionTipNear = (tip, targetEl) => {
            const vw = doc.documentElement ? (doc.documentElement.clientWidth || 360) : 360;
            const vh = doc.documentElement ? (doc.documentElement.clientHeight || 600) : 600;
            const tr = targetEl.getBoundingClientRect();
            const r = tip.getBoundingClientRect();
            const left = Math.round(Math.min(Math.max(8, tr.left + tr.width / 2 - r.width / 2), Math.max(8, vw - r.width - 8)));
            let top = Math.round(tr.bottom + 6);
            if (top + r.height > vh - 8) {
                top = Math.round(Math.max(8, tr.top - r.height - 6));
            }
            tip.style.left = left + 'px';
            tip.style.top = top + 'px';
        };

        const showTipFor = (targetEl, text, { autoHideMs = 0 } = {}) => {
            const msg = String(text || '').trim();
            if (!msg || !targetEl || !targetEl.getBoundingClientRect || !targetEl.isConnected) return;
            const tr = targetEl.getBoundingClientRect();
            if (!tr || tr.width <= 0 || tr.height <= 0 || tr.width > 360 || tr.height > 90) return;
            if (activeHost && activeHost !== targetEl) restoreTitle(activeHost);
            activeHost = targetEl;
            if (targetEl.hasAttribute('title')) {
                const orig = targetEl.getAttribute('title');
                if (orig) targetEl.setAttribute('data-tv-orig-title', orig);
                targetEl.removeAttribute('title');
            }
            const tip = ensureTipEl();
            tip.textContent = msg;
            tip.style.visibility = 'hidden';
            tip.style.display = 'block';
            positionTipNear(tip, targetEl);
            tip.style.visibility = 'visible';
            if (touchAutoHide) clearTimeout(touchAutoHide);
            if (autoHideMs > 0) {
                touchAutoHide = setTimeout(hideTip, autoHideMs);
            }
        };

        const isAllowedTipControl = (el) => {
            if (!el || el.nodeType !== 1) return false;
            const tag = el.tagName;
            if (tag === 'IFRAME' || tag === 'CANVAS' || tag === 'BODY' || tag === 'HTML') return false;
            if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
            const role = el.getAttribute && el.getAttribute('role');
            if (role === 'button' || role === 'tab' || role === 'switch' || role === 'menuitem') return true;
            if (el.hasAttribute && (el.hasAttribute('data-tooltip') || el.hasAttribute('data-tv-tooltip'))) return true;
            const cls = typeof el.className === 'string' ? el.className : '';
            if (/status-dot|tv-bp-btn|tv-dock-qjump|tv-dock-tab|tv-legend-|badge|pill/i.test(cls)) return true;
            return false;
        };

        const findTipOwner = (node) => {
            if (!node || !node.closest) return null;
            if (node.closest('#tv-native-btn-ask-sell, #tv-native-btn-ask-buy, #tv-native-btn-bid-sell, #tv-native-btn-bid-buy, #tv-native-btn-mkt-sell, #tv-native-btn-mkt-buy, #tv-native-btn-sell, #tv-native-btn-buy')) {
                return null;
            }
            const owner = node.closest('[title], [data-tv-orig-title], [data-tooltip], [data-tv-tooltip]');
            if (!owner || !isAllowedTipControl(owner)) return null;
            return owner;
        };

        const readTipText = (el) => {
            if (!el || !el.getAttribute) return '';
            const txt = el.getAttribute('data-tv-tooltip') || el.getAttribute('title') || el.getAttribute('data-tv-orig-title') || el.getAttribute('data-tooltip') || '';
            if (/^financial\s+chart$/i.test(txt.trim())) return '';
            return txt;
        };

        doc.addEventListener('pointerover', (e) => {
            if (!e || e.pointerType === 'touch') return;
            const el = findTipOwner(e.target);
            if (!el) return;
            // Let TradingView's own toolbar buttons use their native common-tooltip (CSS wraps & observer clamps it)
            if (doc !== document && el.hasAttribute('data-tooltip') && !el.hasAttribute('title') && !el.hasAttribute('data-tv-orig-title')) {
                return;
            }
            const txt = readTipText(el);
            if (!txt) return;
            // Temporarily suppress native OS tooltip on controlled buttons while hover timer waits
            if (el.hasAttribute('title')) {
                const orig = el.getAttribute('title');
                if (orig) el.setAttribute('data-tv-orig-title', orig);
                el.removeAttribute('title');
            }
            clearHoverTimer();
            activeHost = el;
            hoverTimer = setTimeout(() => {
                hoverTimer = null;
                if (activeHost === el) showTipFor(el, txt);
            }, 380);
        }, true);

        doc.addEventListener('pointerout', (e) => {
            if (!activeHost) return;
            if (!e || (e.relatedTarget && activeHost.contains(e.relatedTarget))) return;
            if (e.target === activeHost || activeHost.contains(e.target)) hideTip();
        }, true);

        doc.addEventListener('pointerdown', (e) => {
            if (touchHoldTimer) { clearTimeout(touchHoldTimer); touchHoldTimer = null; }
            if (e && e.pointerType === 'touch') {
                const el = findTipOwner(e.target);
                const txt = el ? readTipText(el) : '';
                if (el && txt && e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'SELECT') {
                    touchStartX = e.clientX;
                    touchStartY = e.clientY;
                    touchHoldTimer = setTimeout(() => {
                        touchHoldTimer = null;
                        showTipFor(el, txt, { autoHideMs: 2800 });
                    }, 460);
                    return;
                }
            }
            hideTip();
        }, true);

        doc.addEventListener('pointermove', (e) => {
            if (!touchHoldTimer || !e) return;
            if (Math.hypot(e.clientX - touchStartX, e.clientY - touchStartY) > 10) {
                clearTimeout(touchHoldTimer);
                touchHoldTimer = null;
            }
        }, true);

        const cancelTouchTip = () => {
            if (touchHoldTimer) { clearTimeout(touchHoldTimer); touchHoldTimer = null; }
        };
        doc.addEventListener('pointerup', cancelTouchTip, true);
        doc.addEventListener('pointercancel', cancelTouchTip, true);
        doc.addEventListener('scroll', hideTip, true);

        // Also clamp any TradingView rendered tooltip popups (inside #overlap-manager-root only, never trigger buttons)
        if (typeof MutationObserver === 'function') {
            const clampTvTooltips = () => {
                const vw = doc.documentElement ? (doc.documentElement.clientWidth || 360) : 360;
                const nodes = doc.querySelectorAll('#overlap-manager-root [class*="common-tooltip"], #overlap-manager-root [role="tooltip"]');
                for (const n of nodes) {
                    const rect = n.getBoundingClientRect ? n.getBoundingClientRect() : null;
                    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                    if (rect.right > vw - 8 || rect.left < 8) {
                        const shift = rect.left < 8 ? (8 - rect.left) : ((vw - 8) - rect.right);
                        const curLeft = parseFloat(getComputedStyle(n).left);
                        if (Number.isFinite(curLeft)) n.style.left = `${Math.max(8, curLeft + shift)}px`;
                    }
                }
            };
            const root = doc.getElementById('overlap-manager-root') || doc.body;
            const obs = new MutationObserver(() => clampTvTooltips());
            obs.observe(root, { childList: true, subtree: true });
        }
        return true;
    }

    function installGlobalFullTooltips(attempt = 0) {
        bindFullTooltipHost(document);
        const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe');
        if (iframe && iframe.getAttribute && iframe.getAttribute('title')) {
            const it = iframe.getAttribute('title');
            if (!iframe.getAttribute('aria-label')) iframe.setAttribute('aria-label', it);
            iframe.removeAttribute('title');
        }
        const iframeDoc = iframe && iframe.contentDocument;
        if (iframeDoc && iframeDoc.head && iframeDoc.body) {
            bindFullTooltipHost(iframeDoc);
        } else if (attempt < 30) {
            setTimeout(() => installGlobalFullTooltips(attempt + 1), 250);
        }
    }

    window.TVDraftOrderModes.isCleanChartMode = () => false;
    window.TVDraftOrderModes.hideLegendTooltip = (ui, iframeDoc, tooltipId) => {
        if (ui && ui._nativeTooltipTimer) {
            clearTimeout(ui._nativeTooltipTimer);
            ui._nativeTooltipTimer = null;
        }
        const tip = iframeDoc && iframeDoc.getElementById(tooltipId);
        if (tip) tip.style.display = 'none';
    };
    window.TVDraftOrderModes.showLegendTooltip = (ui, widget, iframeDoc, tooltipId, targetEl, text, hotkey) => {
        if (!iframeDoc || !targetEl || !targetEl.isConnected) return;
        const existingTips = Array.from(iframeDoc.querySelectorAll('#' + tooltipId));
        const liveTip = existingTips[0];
        for (let i = 1; i < existingTips.length; i++) existingTips[i].remove();
        if (!liveTip) return;
        const wCs = widget ? getComputedStyle(widget) : null;
        if (wCs && (wCs.display === 'none' || wCs.visibility === 'hidden' || Number(wCs.opacity) <= 0.05)) {
            window.TVDraftOrderModes.hideLegendTooltip(ui, iframeDoc, tooltipId);
            return;
        }
        if (iframeDoc.body && liveTip.parentNode !== iframeDoc.body) iframeDoc.body.appendChild(liveTip);
        if (!iframeDoc._tvNativeTipDismissBound) {
            iframeDoc._tvNativeTipDismissBound = true;
            const hideFn = () => window.TVDraftOrderModes.hideLegendTooltip(ui, iframeDoc, tooltipId);
            iframeDoc.addEventListener('pointerdown', (ev) => {
                if (ev && ev.target && ev.target.closest && ev.target.closest('#' + (ui ? ui.legendWidgetId : 'tv-native-onchart-trade-widget'))) return;
                hideFn();
            }, true);
            iframeDoc.addEventListener('wheel', hideFn, { passive: true, capture: true });
            iframeDoc.addEventListener('pointercancel', hideFn, true);
        }
        if (ui && ui._nativeTooltipTimer) {
            clearTimeout(ui._nativeTooltipTimer);
            ui._nativeTooltipTimer = null;
        }
        if (hotkey) {
            liveTip.innerHTML = `<span>${text}</span><span style="color: rgba(255,255,255,0.3);">|</span><span style="background: rgba(255,255,255,0.18); border: 1px solid rgba(255,255,255,0.25); border-radius: 3px; padding: 1px 5px; font-size: 10.5px; font-weight: 600;">${hotkey}</span>`;
        } else {
            liveTip.innerHTML = `<span>${text}</span>`;
        }
        liveTip.style.visibility = 'hidden';
        liveTip.style.display = 'flex';
        const tr = targetEl.getBoundingClientRect();
        const wr = (widget && widget.getBoundingClientRect) ? widget.getBoundingClientRect() : tr;
        const tipRect = liveTip.getBoundingClientRect();
        const vw = iframeDoc.documentElement ? (iframeDoc.documentElement.clientWidth || 360) : 360;
        const vh = iframeDoc.documentElement ? (iframeDoc.documentElement.clientHeight || 600) : 600;
        const left = Math.round(Math.min(Math.max(8, tr.left), Math.max(8, vw - tipRect.width - 8)));
        let top = Math.round(wr.bottom + 6);
        if (top + tipRect.height > vh - 8) top = Math.round(Math.max(8, wr.top - tipRect.height - 6));
        liveTip.style.left = left + 'px';
        liveTip.style.top = top + 'px';
        liveTip.style.visibility = 'visible';
        if (ui && (Date.now() - (ui._lastTouchInteractAt || 0)) < 2500) {
            ui._nativeTooltipTimer = setTimeout(() => window.TVDraftOrderModes.hideLegendTooltip(ui, iframeDoc, tooltipId), 2200);
        }
    };

    const BROKER_HIDDEN_FALLBACK_RE = /10018|10017|10016|10021|10031|market\s*(is\s*)?closed|invalid\s*stops|trading\s*disabled|too\s*close|freeze|off\s*quotes|broker\s*rejected/i;

    function isBrokerHiddenFallbackEligible(pending) {
        if (!pending || pending.status !== 'error') return false;
        if (!BROKER_HIDDEN_FALLBACK_RE.test(String(pending.statusText || ''))) return false;
        const brokerKey = window.TradingEngine ? window.TradingEngine.getActiveBrokerKey(pending.ord?.symbol || pending.fallbackPos?.symbol || '') : 'mt5';
        if (brokerKey === 'paper') return false;
        if (pending.actionType === 'modify_target' || pending.actionType === 'modify_pending_target') {
            return !pending.hideTarget && Number(pending.nextPrice) > 0;
        }
        if (pending.actionType === 'edit_both' || pending.actionType === 'edit_pending_order') {
            return (Number(pending.nextTp) > 0 && !pending.hideTp) || (Number(pending.nextSl) > 0 && !pending.hideSl);
        }
        return false;
    }

    function buildHiddenFallbackActionHtml(pending, dividerColor) {
        if (!isBrokerHiddenFallbackEligible(pending)) return '';
        let lbl = 'Hidden';
        if (pending.actionType === 'modify_target' || pending.actionType === 'modify_pending_target') {
            lbl = pending.isTpEdit ? 'Hidden TP' : 'Hidden SL';
        } else if (pending.actionType === 'edit_both' || pending.actionType === 'edit_pending_order') {
            const needTp = Number(pending.nextTp) > 0 && !pending.hideTp;
            const needSl = Number(pending.nextSl) > 0 && !pending.hideSl;
            lbl = (needTp && needSl) ? 'Hidden SL/TP' : (needTp ? 'Hidden TP' : 'Hidden SL');
        }
        return `<button id="tv-target-confirm-set-hidden" type="button" title="Market closed or stops rejected on MT5 — save as ${lbl} on bridge (executes/arms when market opens)" style="cursor:pointer;border:none;border-left:1px solid ${dividerColor};height:100%;padding:0 8px;background:rgba(13,148,136,0.18);color:#0d9488;font-size:10px;font-weight:800;display:inline-flex;align-items:center;gap:3px;white-space:nowrap;">🥷 Set ${lbl}</button>`;
    }

    function formatBrokerRejectAskText(pending) {
        if (!isBrokerHiddenFallbackEligible(pending)) return String((pending && pending.statusText) || 'Failed');
        const raw = String(pending.statusText || '');
        const isClosed = /10018|market\s*(is\s*)?closed|10017|trading\s*disabled/i.test(raw);
        return isClosed
            ? `${raw} — Set Hidden on bridge?`
            : `${raw} — Set Hidden on bridge?`;
    }

    function bindHiddenFallbackAction(ui, actionsEl, pending) {
        if (!ui || !actionsEl || !pending) return;
        const btn = actionsEl.querySelector('#tv-target-confirm-set-hidden');
        if (!btn) return;
        btn.onclick = () => {
            if (pending.actionType === 'modify_target' || pending.actionType === 'modify_pending_target') {
                pending.hideTarget = true;
                pending.status = 'idle';
                pending.statusText = '';
                ui._confirmPendingTarget({ forceMarketConfirm: true });
            } else if (pending.actionType === 'edit_both') {
                if (Number(pending.nextTp) > 0) pending.hideTp = true;
                if (Number(pending.nextSl) > 0) pending.hideSl = true;
                pending.status = 'idle';
                pending.statusText = '';
                ui._applyInlineBothConfirm({ forceMarketConfirm: true });
            } else if (pending.actionType === 'edit_pending_order') {
                if (Number(pending.nextTp) > 0) pending.hideTp = true;
                if (Number(pending.nextSl) > 0) pending.hideSl = true;
                const d = ui._draftPendingOrder;
                if (d && String(pending.ticket) === '__DRAFT__') {
                    d.hide_tp = Boolean(pending.hideTp);
                    d.hide_sl = Boolean(pending.hideSl);
                }
                pending.status = 'idle';
                pending.statusText = '';
                ui._applyPendingOrderInlineConfirm();
            }
        };
    }

    window.TVDraftOrderModes.isBrokerHiddenFallbackEligible = isBrokerHiddenFallbackEligible;
    window.TVDraftOrderModes.buildHiddenFallbackActionHtml = buildHiddenFallbackActionHtml;
    window.TVDraftOrderModes.formatBrokerRejectAskText = formatBrokerRejectAskText;
    window.TVDraftOrderModes.bindHiddenFallbackAction = bindHiddenFallbackAction;

    installCleanChartMode();
    installGlobalFullTooltips();
})();
