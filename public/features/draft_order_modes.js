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

    const ICON_MKT_SVG = (window.TVOrderUI && window.TVOrderUI.ICONS.market) || '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    const ICON_CANDLE_SVG = (window.TVOrderUI && window.TVOrderUI.ICONS.candle) || '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><line x1="8" y1="3" x2="8" y2="21"/><rect x="5" y="7" width="6" height="8" rx="1" fill="currentColor" fill-opacity="0.25"/><line x1="17" y1="5" x2="17" y2="20"/><rect x="14" y="9" width="6" height="6" rx="1"/></svg>';
    const ICON_PIN_SVG = (window.TVOrderUI && window.TVOrderUI.ICONS.pin) || '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>';
    const ICON_CHECK_SVG = (window.TVOrderUI && window.TVOrderUI.ICONS.check) || '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polyline points="20 6 9 17 4 12"/></svg>';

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
        return `<span class="tv-draft-mode-wrap" style="display:inline-flex;align-items:center;height:19px;padding:1px;gap:1px;border:1px solid ${dividerColor};border-radius:5px;background:${segBg};"><button id="tv-pend-draft-snap-mkt" type="button" title="Market Mode: follows live ${isDraftBuy ? 'Ask' : 'Bid'} until placed" style="display:inline-flex;align-items:center;gap:3px;height:100%;padding:0 6px;border:none;border-radius:4px;background:${v.mktNow ? '#f59e0b' : 'transparent'};color:${v.mktNow ? '#111827' : mutedColor};font-size:9.5px;font-weight:${v.mktNow ? '800' : '600'};cursor:pointer;white-space:nowrap;">${ICON_MKT_SVG}Mkt</button><button id="tv-pend-draft-last-close" type="button" title="Last Close Mode: tracks last closed candle close on active chart style until placed (discount instant if already favored)" style="display:inline-flex;align-items:center;gap:3px;height:100%;padding:0 6px;border:none;border-radius:4px;background:${v.isLastClose ? '#0284c7' : 'transparent'};color:${v.isLastClose ? '#ffffff' : mutedColor};font-size:9.5px;font-weight:${v.isLastClose ? '800' : '600'};cursor:pointer;white-space:nowrap;">${ICON_CANDLE_SVG}Last Close</button><button id="tv-pend-draft-to-pend" type="button" title="Fixed Price Mode: pinned to your clicked/typed price (Limit or Stop)" style="display:inline-flex;align-items:center;gap:3px;height:100%;padding:0 6px;border:none;border-radius:4px;background:${v.isFixed ? v.sideCol : 'transparent'};color:${v.isFixed ? '#ffffff' : mutedColor};font-size:9.5px;font-weight:${v.isFixed ? '800' : '600'};cursor:pointer;white-space:nowrap;">${ICON_PIN_SVG}${v.fixedLbl}</button></span><button id="tv-pend-draft-exec-badge" type="button" title="${v.badgeTitle}" style="display:inline-flex;align-items:center;height:19px;padding:0 5px;border-radius:5px;background:${v.badgeBg};border:1px solid ${v.badgeBdr};color:${v.badgeCol};font-size:9px;font-weight:800;letter-spacing:0.25px;cursor:pointer;white-space:nowrap;">${v.badgeTxt}</button>`;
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
        return `<button id="tv-target-confirm-close-last-close" type="button" data-card-tone="${info.isFavored ? 'amber' : 'sky'}" title="${title}" style="cursor:pointer;border:none;border-right:1px solid ${dividerColor};height:100%;padding:0 7px;background:${bg};color:${fg};font-size:10px;font-weight:700;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;">${label}</button>`;
    }

    function _hideConfirmOverlaysForEntryDrag(ui, line) {
        if (line) line._tvIsEntryDragging = true;
        if (ui && !ui._isDraggingTargetLine) ui._isDraggingTargetLine = true;
        if (typeof document === 'undefined') return;
        const bar = document.getElementById('tv-target-confirm-bar');
        const actionsEl = document.getElementById('tv-target-confirm-actions');
        if (actionsEl && actionsEl.style.display !== 'none') actionsEl.style.display = 'none';
        if (bar && bar.style.display !== 'none') {
            try {
                if (document.activeElement && bar.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
            } catch (_) {}
            bar.style.display = 'none';
        }
        if (ui && typeof ui._forceLineRedraw === 'function' && line) {
            ui._forceLineRedraw(line);
        }
    }

    function _restoreConfirmOverlaysAfterEntryDrag(ui, line, ticket) {
        if (line) line._tvIsEntryDragging = false;
        const p = ui && ui._pendingTargetConfirm;
        if (!p || p.status !== 'idle' || String(p.ticket) !== String(ticket)) {
            if (ui && typeof ui._forceLineRedraw === 'function' && line) ui._forceLineRedraw(line);
            return;
        }
        if (p.actionType === 'edit_pending_order' || p.actionType === 'modify_pending_target' || p.actionType === 'modify_target' || p.actionType === 'modify_dyn_sl') {
            if (ui && ui._isDraggingTargetLine) ui._isDraggingTargetLine = false;
            if (typeof ui._renderTargetConfirmBar === 'function') {
                ui._renderTargetConfirmBar({ skipFocus: true });
            }
        }
    }

    function syncDraftEntryLine(ui, data, line, fallbackOrd, commitMove = false) {
        const curOrd = data.ord || fallbackOrd;
        if (!curOrd || !line) return;
        const newPrice = line.getPrice();
        if (!(newPrice > 0)) return;
        data._isDraftDragging = !commitMove;
        if (!commitMove) {
            _hideConfirmOverlaysForEntryDrag(ui, line);
        } else {
            line._tvIsEntryDragging = false;
            if (ui && ui._isDraggingTargetLine) ui._isDraggingTargetLine = false;
        }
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
            _restoreConfirmOverlaysAfterEntryDrag(ui, line, curOrd.ticket);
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
        data._isEntryDragging = true;
        if (!(data._dragStartPrice > 0) && Number(curOrd.price || 0) > 0) {
            data._dragStartPrice = Number(curOrd.price);
        }
        ui._isDraggingTargetLine = true;
        ui._draggingTargetTicket = curOrd.ticket;
        ui._activeEntryDragRef = { data, ord: curOrd, line };
        _hideConfirmOverlaysForEntryDrag(ui, line);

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
        const baseOrdPx = Number(data._dragStartPrice || curOrd.price || 0);
        const crossesMkt = Boolean(hps && typeof hps.isPendingCrossingMarket === 'function' && hps.isPendingCrossingMarket(ui, membersToMove, p, baseOrdPx));
        if (crossesMkt) {
            const nextTxt = (bundle && bundle.count > 1)
                ? `⚡ EXEC MKT? ×${bundle.count}`
                : `⚡ EXEC MKT? ${p.toFixed(dec)}`;
            if (data._dragCrossesMkt !== true) {
                data._dragCrossesMkt = true;
                data.lastDirDraft = null;
                data.lastType = null;
                try {
                    line.setLineStyle?.(0);
                    ui._styleOrderTargetLine?.(line, '#d97706', 1);
                } catch (_) {}
            }
            if (data.lastText !== nextTxt) {
                data.lastText = nextTxt;
                try { line.setText(nextTxt); } catch (_) {}
            }
        } else if (data._dragCrossesMkt === true || (data.lastText && String(data.lastText).includes('EXEC MKT?'))) {
            data._dragCrossesMkt = false;
            data.lastText = null;
            data.lastDirDraft = null;
            const isBuyO = String(curOrd.type || 'BUY').toUpperCase().includes('BUY');
            const rawKind = curOrd.mt5_type || (curOrd.orderType ? `${isBuyO ? 'BUY' : 'SELL'}_${String(curOrd.orderType).toUpperCase()}` : 'LIMIT');
            const minKind = String(rawKind).replace(/_/g, ' ').replace(/^(BUY|SELL)\s+/i, '').trim() || 'LIMIT';
            const restTxt = (bundle && bundle.count > 1) ? `×${bundle.count} ${minKind}` : minKind;
            data.lastType = restTxt;
            try {
                line.setLineStyle?.(2);
                ui._styleOrderTargetLine?.(line, isBuyO ? '#2962ff' : '#f23645', 1);
                line.setText(restTxt);
            } catch (_) {}
        }
        const activePend = ui._pendingTargetConfirm;
        if (activePend && String(activePend.ticket) === String(curOrd.ticket) && activePend.status === 'idle') {
            if (activePend.actionType === 'edit_pending_order') {
                activePend.nextPrice = p;
                const pxIn = document.getElementById('tv-pend-inline-price');
                if (pxIn && document.activeElement !== pxIn) pxIn.value = p.toFixed(dec);
                const pxLbl = document.getElementById('tv-pend-inline-px-lbl');
                if (pxLbl) {
                    pxLbl.textContent = crossesMkt ? 'MKT!' : 'Px';
                    pxLbl.style.color = crossesMkt ? '#d97706' : '#2962ff';
                }
                ui._syncRRGuidesForPending(activePend);
            } else if (activePend.actionType === 'pending_market_exec' || activePend.actionType === 'pending_batch_move') {
                hps?.updateLivePendingConfirmBar?.(ui, activePend, p, crossesMkt);
            }
        }
    }

    async function commitEntryDragMove(ui, data, line, fallbackOrd, fallbackPrice = 0, explicitNewPrice = null, explicitPrevPrice = null, explicitForceConfirm = false) {
        const curOrd = data.ord || fallbackOrd;
        if (!curOrd || !line) return;
        if (curOrd.isDraft) {
            syncDraftEntryLine(ui, data, line, fallbackOrd, true);
            return;
        }
        const newPrice = explicitNewPrice > 0 ? explicitNewPrice : line.getPrice();
        data._isEntryDragging = false;
        data._dragCrossesMkt = false;
        line._tvIsEntryDragging = false;
        if (ui._isDraggingTargetLine && String(ui._draggingTargetTicket) === String(curOrd.ticket)) {
            ui._isDraggingTargetLine = false;
            ui._draggingTargetTicket = null;
        }
        if (ui._activeEntryDragRef && ui._activeEntryDragRef.data === data) {
            ui._activeEntryDragRef = null;
        }
        const prevOrdPx = explicitPrevPrice > 0 ? Number(explicitPrevPrice) : Number(data._dragStartPrice || curOrd.price || fallbackPrice || 0);
        if (newPrice && newPrice > 0) {
            const sym = curOrd.symbol || ui.currentSymbol;
            const dec = ui._getSymbolDecimals(sym);
            const p = ui._roundTargetPrice(newPrice, sym) || Number(newPrice.toFixed(dec));
            const tickTol = Math.pow(10, -(dec + 1));
            const activePendNow = ui._pendingTargetConfirm;
            const isSamePendCross = Boolean(activePendNow && activePendNow.actionType === 'pending_market_exec' && String(activePendNow.ticket) === String(curOrd.ticket) && activePendNow.status === 'idle');
            const isSameBatchMove = Boolean(activePendNow && activePendNow.actionType === 'pending_batch_move' && String(activePendNow.ticket) === String(curOrd.ticket) && activePendNow.status === 'idle');

            if (prevOrdPx > 0 && Math.abs(p - prevOrdPx) <= tickTol) {
                data._dragStartPrice = 0;
                data.lastPrice = prevOrdPx;
                data.lastDirDraft = null;
                data.lastType = null;
                data.lastText = null;
                if ((isSamePendCross || isSameBatchMove) && typeof ui._dismissTargetConfirmBar === 'function') {
                    ui._dismissTargetConfirmBar({ revert: true });
                } else {
                    try { line.setPrice(prevOrdPx); } catch (_) {}
                    ui.syncNativeChartLines();
                    _restoreConfirmOverlaysAfterEntryDrag(ui, line, curOrd.ticket);
                }
                return;
            }

            const bundle = typeof ui._getActiveClusterBundle === 'function'
                ? ui._getActiveClusterBundle(curOrd.ticket, 'pos')
                : null;
            const membersToMove = (bundle && bundle.count > 1)
                ? bundle.members.map(m => (m.data && m.data.ord) || m.ord || m.pos).filter(Boolean)
                : [curOrd];
            const hps = window.TVHoverPriceScale;

            const isMktCross = Boolean(!explicitForceConfirm && hps && typeof hps.isPendingCrossingMarket === 'function' && hps.isPendingCrossingMarket(ui, membersToMove, p, prevOrdPx));
            if (membersToMove.length > 1 && !explicitForceConfirm && hps && typeof hps.queuePendingBatchMoveConfirm === 'function') {
                hps.queuePendingBatchMoveConfirm(ui, {
                    data,
                    line,
                    curOrd,
                    members: membersToMove,
                    prevPrice: prevOrdPx,
                    nextPrice: p,
                    decimals: dec,
                    isMarketCross: isMktCross
                });
                return;
            }
            if (isMktCross && hps && typeof hps.queuePendingMarketCrossConfirm === 'function') {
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

            if ((isSamePendCross || isSameBatchMove) && typeof ui._dismissTargetConfirmBar === 'function') {
                ui._dismissTargetConfirmBar({ revert: false });
            }
            data._dragStartPrice = 0;
            data.lastDirDraft = null;
            data.lastType = null;
            data.lastText = null;

            if (membersToMove.length > 1 && hps && typeof hps.batchMovePendingOrders === 'function') {
                data.lastPrice = p;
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
                    if (typeof ui.logActivity === 'function') ui.logActivity('Order Modified', `Pending ×${batchRes.okCount} @ ${p.toFixed(dec)}`);
                }
                ui.syncNativeChartLines();
            } else if (window.TradingEngine) {
                data.lastPrice = p;
                if (curOrd && !curOrd.isDraft) {
                    try { curOrd.price = p; } catch (_) {}
                }
                if (data.ord) data.ord = { ...curOrd, price: p };
                try { line.setPrice(p); } catch (_) {}
                const res = await window.TradingEngine.modifyOrder({ ticket: curOrd.ticket, price: p, accountId: curOrd.account_id });
                if (res && res.success === false) {
                    if (window.FyersAPI && window.FyersAPI.showToast) {
                        window.FyersAPI.showToast(`Modify order #${curOrd.ticket} failed: ${res.error || 'Rejected'}`, 'error');
                    }
                    data.lastPrice = prevOrdPx;
                    if (curOrd && !curOrd.isDraft && prevOrdPx > 0) {
                        try { curOrd.price = prevOrdPx; } catch (_) {}
                    }
                    if (data.ord) data.ord = { ...curOrd, price: prevOrdPx };
                    try { line.setPrice(prevOrdPx); } catch (_) {}
                    ui.syncNativeChartLines();
                } else {
                    data.lastPrice = p;
                    if (data.ord) data.ord = { ...curOrd, price: p };
                    try { line.setPrice(p); } catch (_) {}
                    const activePend = ui._pendingTargetConfirm;
                    if (activePend && activePend.actionType === 'edit_pending_order' && String(activePend.ticket) === String(curOrd.ticket)) {
                        activePend.nextPrice = p;
                        const pxIn = document.getElementById('tv-pend-inline-price');
                        if (pxIn) pxIn.value = p.toFixed(dec);
                    }
                    if (typeof ui.logActivity === 'function') ui.logActivity('Order Modified', `Pending #${curOrd.ticket} @ ${p.toFixed(dec)}`);
                    ui.syncNativeChartLines();
                }
            } else if (window.PaperTrading) {
                window.PaperTrading.modifyOrder({ ticket: curOrd.ticket, price: p });
                data.lastPrice = p;
                if (curOrd && !curOrd.isDraft) {
                    try { curOrd.price = p; } catch (_) {}
                }
                if (data.ord) data.ord = { ...curOrd, price: p };
                try { line.setPrice(p); } catch (_) {}
                if (typeof ui.logActivity === 'function') ui.logActivity('Order Modified', `Pending #${curOrd.ticket} @ ${p.toFixed(dec)}`);
                ui.syncNativeChartLines();
            }
            if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel();
            _restoreConfirmOverlaysAfterEntryDrag(ui, line, curOrd.ticket);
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
                    @media (min-width: 721px) and (pointer: fine) and (min-height: 541px) {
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
                    @media (max-width: 720px), (pointer: coarse), (max-height: 540px) and (orientation: landscape) {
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
                            top: var(--tv-mob-qd-top, 46px) !important;
                            left: var(--tv-mob-qd-left, 8px) !important;
                            bottom: auto !important;
                            transform: none !important;
                            max-width: calc(var(--tv-mob-plot-w, 100%) - 12px) !important;
                            z-index: 6 !important;
                            display: inline-flex !important;
                            align-items: center !important;
                            gap: 4px !important;
                            padding: 2px !important;
                            border-radius: 7px !important;
                            background: rgba(255, 255, 255, 0.88) !important;
                            border: 1px solid rgba(19, 23, 34, 0.14) !important;
                            backdrop-filter: blur(6px) !important;
                            -webkit-backdrop-filter: blur(6px) !important;
                            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.10) !important;
                            transition: opacity 0.18s ease, visibility 0.18s ease !important;
                        }
                        .chart-widget--themed-dark #tv-mob-quick-draft-bar {
                            background: rgba(30, 34, 45, 0.90) !important;
                            border-color: rgba(255, 255, 255, 0.16) !important;
                            box-shadow: 0 3px 10px rgba(0, 0, 0, 0.36) !important;
                        }
                        body.tv-mob-hud-visible #tv-mob-quick-draft-bar,
                        body.tv-mob-scrolling #tv-mob-native-placeholder-never,
                        body.tv-mob-scrolling #tv-native-onchart-trade-widget,
                        #tv-mob-quick-draft-bar.tv-mob-qd-unavailable,
                        body.tv-mob-hud-visible #tv-mob-quick-draft-bar.tv-mob-qd-unavailable,
                        body:not(.tv-mob-hud-visible) #tv-mob-quick-draft-bar.tv-mob-qd-unavailable {
                            display: none !important;
                            opacity: 0 !important;
                            visibility: hidden !important;
                            pointer-events: none !important;
                        }
                        body:not(.tv-mob-hud-visible) #tv-mob-quick-draft-bar:not(.tv-mob-qd-unavailable) {
                            opacity: 0.96 !important;
                            visibility: visible !important;
                            pointer-events: auto !important;
                        }
                        body.tv-mob-landscape-chrome-hidden .layout__area--top,
                        body.tv-mob-landscape-chrome-hidden .chart-controls-bar,
                        body.tv-mob-landscape-chrome-hidden .layout__area--bottom {
                            display: none !important;
                            height: 0 !important;
                            min-height: 0 !important;
                            max-height: 0 !important;
                            opacity: 0 !important;
                            visibility: hidden !important;
                            overflow: hidden !important;
                            pointer-events: none !important;
                            border-width: 0 !important;
                        }
                        body.tv-mob-landscape-chrome-hidden .layout__area--left,
                        body.tv-mob-landscape-chrome-hidden .layout__area--right,
                        body.tv-mob-landscape-chrome-hidden .layout__area--center,
                        body.tv-mob-landscape-chrome-hidden .layout__area--center > .chart-container,
                        body.tv-mob-landscape-chrome-hidden .chart-container,
                        body.tv-mob-landscape-chrome-hidden .chart-container > .chart-container-border,
                        body.tv-mob-landscape-chrome-hidden .chart-widget {
                            top: 0 !important;
                            bottom: 0 !important;
                            height: 100% !important;
                        }
                        .tv-mob-qd-btn {
                            position: relative !important;
                            overflow: hidden !important;
                            height: 22px !important;
                            padding: 0 7px !important;
                            border-radius: 5px !important;
                            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
                            font-size: 10px !important;
                            font-weight: 800 !important;
                            letter-spacing: 0.2px !important;
                            cursor: pointer !important;
                            display: inline-flex !important;
                            align-items: center !important;
                            gap: 3px !important;
                            white-space: nowrap !important;
                            touch-action: manipulation !important;
                            user-select: none !important;
                            -webkit-user-select: none !important;
                            transition: transform 0.08s ease, opacity 0.14s ease !important;
                        }
                        .tv-mob-qd-btn:active {
                            transform: scale(0.96) !important;
                        }
                        .tv-mob-qd-hold-fill {
                            position: absolute !important;
                            left: 0 !important;
                            top: 0 !important;
                            bottom: 0 !important;
                            width: 0% !important;
                            background: currentColor !important;
                            opacity: 0.24 !important;
                            pointer-events: none !important;
                            z-index: 0 !important;
                            border-radius: inherit !important;
                        }
                        .tv-mob-qd-lbl {
                            position: relative !important;
                            z-index: 1 !important;
                            pointer-events: none !important;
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
                const LEFT_TAP_HIDE_MS = 60000;
                const RIGHT_TAP_HIDE_MS = 15000;
                const TOP_TAP_HIDE_MS = 15000;
                const DOUBLE_TAP_HIDE_MS = 5000;
                let mobHudDelayMs = IDLE_HIDE_MS;
                let mobHudDeadlineAt = 0;

                if (!document.getElementById('tv-parent-landscape-chrome-styles')) {
                    const pLSt = document.createElement('style');
                    pLSt.id = 'tv-parent-landscape-chrome-styles';
                    pLSt.textContent = `
                        body.tv-mob-landscape-chrome-hidden #tv-bottom-dock {
                            display: none !important;
                            opacity: 0 !important;
                            visibility: hidden !important;
                            pointer-events: none !important;
                        }
                        body.tv-mob-landscape-chrome-hidden #tv_chart_container {
                            transition: none !important;
                            bottom: 0 !important;
                            height: 100% !important;
                        }
                        body.tv-mob-landscape-chrome-hidden #tv_chart_container > iframe {
                            height: 100% !important;
                        }
                    `;
                    document.head.appendChild(pLSt);
                }

                const isMobileOrTouchEnv = () => {
                    try {
                        const w = window.innerWidth || 1200;
                        const h = window.innerHeight || 900;
                        return w <= 720
                            || (w <= 960 && h > 0 && h <= 540 && w > h)
                            || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
                    } catch (_) {
                        return false;
                    }
                };

                const isMobileLandscapeEnv = () => {
                    try {
                        const w = window.innerWidth || 0;
                        const h = window.innerHeight || 0;
                        const coarse = (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
                            || Number(navigator.maxTouchPoints || 0) > 0;
                        return Boolean((coarse || w <= 960) && w > h && h > 0 && h <= 540);
                    } catch (_) {
                        return false;
                    }
                };

                let landscapeChromeHidden = false;
                const setLandscapeChromeHidden = (hidden) => {
                    const nextHidden = Boolean(hidden && isMobileLandscapeEnv());
                    const changed = nextHidden !== landscapeChromeHidden;
                    landscapeChromeHidden = nextHidden;
                    if (document.body) document.body.classList.toggle('tv-mob-landscape-chrome-hidden', nextHidden);
                    if (iframeDoc.body) iframeDoc.body.classList.toggle('tv-mob-landscape-chrome-hidden', nextHidden);
                    if (changed) {
                        try { window.TVBottomDock?.syncLayout?.(); } catch (_) {}
                        try { syncPinLayoutMetrics(true); } catch (_) {}
                    }
                };
                window.TVDraftOrderModes.isLandscapeChromeHidden = () => Boolean(landscapeChromeHidden && isMobileLandscapeEnv());

                const hideOverlays = () => {
                    try {
                        const hasFocusInHud = iframeDoc.activeElement && iframeDoc.activeElement.closest && iframeDoc.activeElement.closest('#tv-native-onchart-trade-widget');
                        const accPop = document.getElementById('tv-acc-switcher-popover');
                        const isAccOpen = Boolean(accPop && accPop.style.display !== 'none');
                        if (hasFocusInHud || isAccOpen) {
                            const waitMs = mobHudDelayMs || IDLE_HIDE_MS;
                            mobHudDeadlineAt = Date.now() + waitMs;
                            mobHideTimer = setTimeout(() => {
                                mobHudDeadlineAt = 0;
                                hideOverlays();
                            }, waitMs);
                            return;
                        }
                    } catch (_) {}
                    mobHudDeadlineAt = 0;
                    iframeDoc.querySelectorAll('.chart-widget.tv-mob-ctrl-visible').forEach((cw) => {
                        cw.classList.remove('tv-mob-ctrl-visible');
                    });
                    if (iframeDoc.body) iframeDoc.body.classList.remove('tv-mob-hud-visible');
                    if (isMobileLandscapeEnv()) setLandscapeChromeHidden(true);
                };

                // Mobile Left Drawing Toolbar & Right Price Scale Pin/Unpin Controller
                const PIN_LEFT_KEY = 'tv_mob_pin_left';
                const getPinRightKey = () => (isMobileLandscapeEnv() ? 'tv_mob_pin_right_land' : 'tv_mob_pin_right');
                const readPinPref = (key) => {
                    try { return localStorage.getItem(key) !== '0'; } catch (_) { return true; }
                };
                const writePinPref = (key, val) => {
                    try { localStorage.setItem(key, val ? '1' : '0'); } catch (_) {}
                };
                let lastPinOrientLand = isMobileLandscapeEnv();
                const pinState = {
                    leftPinned: readPinPref(PIN_LEFT_KEY),
                    rightPinned: readPinPref(getPinRightKey()),
                    leftHidden: false,
                    rightHidden: false,
                    leftTimer: null,
                    rightTimer: null,
                    leftDelayMs: DOUBLE_TAP_HIDE_MS,
                    rightDelayMs: DOUBLE_TAP_HIDE_MS,
                    leftDeadlineAt: 0,
                    rightDeadlineAt: 0,
                    scrollCooldownUntil: 0,
                };
                pinState.leftHidden = !pinState.leftPinned;
                pinState.rightHidden = !pinState.rightPinned;

                if (!iframeDoc.getElementById('tv-mobile-pin-panel-styles')) {
                    const pinSt = iframeDoc.createElement('style');
                    pinSt.id = 'tv-mobile-pin-panel-styles';
                    pinSt.textContent = `
                        .tv-mob-pin-btn {
                            display: none !important;
                        }
                        @media (max-width: 720px), (pointer: coarse) {
                            .layout__area--left {
                                transition: width 0.16s cubic-bezier(0.22, 1, 0.36, 1), min-width 0.16s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.14s ease, transform 0.16s cubic-bezier(0.22, 1, 0.36, 1) !important;
                                overflow: hidden !important;
                            }
                            body.tv-mob-hide-left .layout__area--left {
                                width: 0 !important;
                                min-width: 0 !important;
                                opacity: 0 !important;
                                transform: translateX(-14px) !important;
                                pointer-events: none !important;
                            }
                            .layout__area--center {
                                transition: left 0.16s cubic-bezier(0.22, 1, 0.36, 1), width 0.16s cubic-bezier(0.22, 1, 0.36, 1) !important;
                            }
                            body.tv-mob-hide-left .layout__area--center {
                                left: 0 !important;
                                width: 100% !important;
                            }
                            body.tv-mob-hide-left .layout__area--center > .chart-container,
                            body.tv-mob-hide-left .chart-container,
                            body.tv-mob-hide-left .chart-container > .chart-container-border {
                                left: 0 !important;
                                width: 100% !important;
                                max-width: 100% !important;
                                box-sizing: border-box !important;
                            }
                            body.tv-mob-hide-right .price-axis,
                            body.tv-mob-hide-right td.price-axis-container,
                            body.tv-mob-hide-right .chart-markup-table.price-axis-container {
                                width: 0 !important;
                                min-width: 0 !important;
                                max-width: 0 !important;
                                padding: 0 !important;
                                margin: 0 !important;
                                border-left-width: 0 !important;
                                border-right-width: 0 !important;
                                opacity: 0 !important;
                                visibility: hidden !important;
                                pointer-events: none !important;
                                overflow: hidden !important;
                            }
                            .price-axis,
                            td.price-axis-container {
                                transition: opacity 0.14s ease !important;
                            }
                        }
                        @media (max-width: 560px) {
                            .chart-controls-bar [data-name="time-zone-menu"] {
                                display: none !important;
                            }
                            .chart-controls-bar [class*="dateRangeWrapper-"],
                            .chart-controls-bar [class*="dateRangeExpanded-"] {
                                flex: 0 1 auto !important;
                                min-width: 0 !important;
                                width: auto !important;
                                margin-right: 0 !important;
                                padding-right: 0 !important;
                            }
                        }
                        @media (max-width: 440px) {
                            .chart-controls-bar [data-name="go-to-date"],
                            .chart-controls-bar [class*="dateRangeExpanded-"] [class*="separator-"] {
                                display: none !important;
                            }
                        }
                        @media (max-width: 720px), (pointer: coarse) {
                            .tv-mob-pin-btn {
                                position: fixed !important;
                                top: 52% !important;
                                transform: translateY(-50%) !important;
                                z-index: 26 !important;
                                width: 15px !important;
                                height: 28px !important;
                                padding: 0 !important;
                                display: inline-flex !important;
                                align-items: center !important;
                                justify-content: center !important;
                                border: 1px solid rgba(19, 23, 34, 0.14) !important;
                                background: #ffffff !important;
                                color: #787b86 !important;
                                cursor: pointer !important;
                                touch-action: manipulation !important;
                                box-shadow: none !important;
                                transition: left 0.16s cubic-bezier(0.22, 1, 0.36, 1), right 0.16s cubic-bezier(0.22, 1, 0.36, 1), transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.14s ease, color 0.14s ease, border-color 0.14s ease !important;
                            }
                            .chart-widget--themed-dark ~ .tv-mob-pin-btn,
                            body.tv-mob-dark .tv-mob-pin-btn {
                                background: #1e222d !important;
                                border-color: rgba(255, 255, 255, 0.16) !important;
                                color: #94a3b8 !important;
                            }
                            .tv-mob-pin-btn.tv-mob-pin-left {
                                left: var(--tv-mob-left-pin-x, 52px) !important;
                                border-left: none !important;
                                border-radius: 0 5px 5px 0 !important;
                            }
                            .tv-mob-pin-btn.tv-mob-pin-right {
                                right: var(--tv-mob-right-pin-x, 52px) !important;
                                border-right: none !important;
                                border-radius: 5px 0 0 5px !important;
                            }
                            .tv-mob-pin-btn[data-pinned="1"] {
                                color: #2962ff !important;
                                border-color: rgba(19, 23, 34, 0.16) !important;
                                opacity: 0.96 !important;
                            }
                            body.tv-mob-dark .tv-mob-pin-btn[data-pinned="1"] {
                                border-color: rgba(255, 255, 255, 0.18) !important;
                            }
                            .tv-mob-pin-btn[data-pinned="0"] {
                                opacity: 0.78 !important;
                            }
                            body.tv-mob-hide-left .tv-mob-pin-btn.tv-mob-pin-left,
                            body.tv-mob-hide-right .tv-mob-pin-btn.tv-mob-pin-right {
                                display: none !important;
                                opacity: 0 !important;
                                pointer-events: none !important;
                            }
                            body.tv-mob-left-native-collapsed:not(.tv-mob-hide-left) .tv-mob-pin-btn.tv-mob-pin-left {
                                display: none !important;
                                opacity: 0 !important;
                                pointer-events: none !important;
                                transform: translate(-100%, -50%) !important;
                            }
                        }
                    `;
                    iframeDoc.head.appendChild(pinSt);
                }

                const hookRightAxisOptimalWidths = () => {
                    try {
                        const w = window.tvWidget;
                        const ch = w && (typeof w.activeChart === 'function' ? w.activeChart() : (typeof w.chart === 'function' ? w.chart() : null));
                        const cw = ch && ch._chartWidget;
                        if (!cw) return null;
                        let newlyHooked = false;
                        const pws = typeof cw.paneWidgets === 'function'
                            ? (cw.paneWidgets() || [])
                            : (Array.isArray(cw._paneWidgets)
                                ? cw._paneWidgets
                                : (cw._paneWidgets && typeof cw._paneWidgets.value === 'function' ? (cw._paneWidgets.value() || []) : []));
                        const hookRightContainerObj = (rhs) => {
                            if (!rhs || rhs._tvMobHideHooked) return;
                            rhs._tvMobHideHooked = true;
                            newlyHooked = true;
                            const origOpt = rhs.optimalWidths;
                            const origGetW = rhs.getWidth;
                            if (typeof origOpt === 'function') {
                                rhs.optimalWidths = function () {
                                    const hideR = Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hide-right'));
                                    if (hideR && Array.isArray(this._priceAxisWidgets) && this._priceAxisWidgets.length > 0) {
                                        return this._priceAxisWidgets.map(() => 0);
                                    }
                                    try {
                                        const arr = origOpt.apply(this, arguments);
                                        if (hideR) return Array.isArray(arr) ? arr.map(() => 0) : 0;
                                        return arr;
                                    } catch (_) {
                                        const cnt = Array.isArray(this._priceAxisWidgets) ? this._priceAxisWidgets.length : 1;
                                        return hideR ? new Array(cnt).fill(0) : new Array(cnt).fill(52);
                                    }
                                };
                            }
                            if (typeof origGetW === 'function') {
                                rhs.getWidth = function () {
                                    if (iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hide-right')) return 0;
                                    return origGetW.apply(this, arguments);
                                };
                            }
                        };
                        for (let i = 0; i < pws.length; i++) {
                            const pw = pws[i];
                            const rhs = pw && (pw._rhsPriceAxisesContainer || (typeof pw.rightPriceAxisesContainer === 'function' ? pw.rightPriceAxisesContainer() : null));
                            hookRightContainerObj(rhs);
                        }
                        if (cw._timeAxisWidget && cw._timeAxisWidget._rhsStubContainer) {
                            hookRightContainerObj(cw._timeAxisWidget._rhsStubContainer);
                        }
                        if (cw && !cw._tvMobAdjHooked && typeof cw._adjustSize === 'function') {
                            cw._tvMobAdjHooked = true;
                            newlyHooked = true;
                            const origAdj = cw._adjustSize;
                            cw._adjustSize = function () {
                                try {
                                    const pList = typeof this.paneWidgets === 'function'
                                        ? (this.paneWidgets() || [])
                                        : (Array.isArray(this._paneWidgets) ? this._paneWidgets : []);
                                    for (let k = 0; k < pList.length; k++) {
                                        const pwK = pList[k];
                                        hookRightContainerObj(pwK && (pwK._rhsPriceAxisesContainer || (typeof pwK.rightPriceAxisesContainer === 'function' ? pwK.rightPriceAxisesContainer() : null)));
                                    }
                                    if (this._timeAxisWidget && this._timeAxisWidget._rhsStubContainer) {
                                        hookRightContainerObj(this._timeAxisWidget._rhsStubContainer);
                                    }
                                } catch (_) {}
                                return origAdj.apply(this, arguments);
                            };
                        }
                        if (cw && !cw._tvMobWidthHooked && typeof cw._width === 'function') {
                            cw._tvMobWidthHooked = true;
                            newlyHooked = true;
                            const origWidthFn = cw._width;
                            cw._width = function () {
                                if (iframeDoc.body && (iframeDoc.body.classList.contains('tv-mob-hide-left') || iframeDoc.body.classList.contains('tv-mob-hide-right')) && isMobileOrTouchEnv()) {
                                    const borderEl = iframeDoc.querySelector('.layout__area--center .chart-container-border') || iframeDoc.querySelector('.chart-container-border');
                                    const contEl = iframeDoc.querySelector('.layout__area--center .chart-container') || iframeDoc.querySelector('.chart-container');
                                    const wEl = borderEl || contEl;
                                    const liveW = wEl ? Math.floor(wEl.clientWidth || 0) : 0;
                                    if (liveW >= 160) return liveW;
                                }
                                return origWidthFn.apply(this, arguments);
                            };
                        }
                        if (cw && !cw._tvMobHeightHooked && typeof cw._height === 'function') {
                            cw._tvMobHeightHooked = true;
                            newlyHooked = true;
                            const origHeightFn = cw._height;
                            cw._height = function () {
                                if (iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-landscape-chrome-hidden') && isMobileLandscapeEnv()) {
                                    const centerEl = iframeDoc.querySelector('.layout__area--center');
                                    const borderEl = iframeDoc.querySelector('.layout__area--center .chart-container-border') || iframeDoc.querySelector('.chart-container-border');
                                    const liveH = Math.floor((centerEl && centerEl.clientHeight) || (borderEl && borderEl.clientHeight) || 0);
                                    if (liveH >= 120) return liveH;
                                }
                                return origHeightFn.apply(this, arguments);
                            };
                        }
                        return { w, cw, pws, newlyHooked };
                    } catch (_) {
                        return null;
                    }
                };

                const syncPinLayoutMetrics = (triggerResize = false) => {
                    try {
                        if (!iframeDoc.body) return;
                        const mob = isMobileOrTouchEnv();
                        const uiTheme = window.TradeUIInstance && typeof window.TradeUIInstance.getTheme === 'function'
                            ? window.TradeUIInstance.getTheme()
                            : null;
                        iframeDoc.body.classList.toggle('tv-mob-dark', Boolean(uiTheme && uiTheme.isDark));
                        if (!mob) {
                            iframeDoc.body.classList.remove('tv-mob-hide-left', 'tv-mob-hide-right', 'tv-mob-left-native-collapsed');
                            return;
                        }
                        const curOrientLand = isMobileLandscapeEnv();
                        if (curOrientLand !== lastPinOrientLand) {
                            lastPinOrientLand = curOrientLand;
                            pinState.rightPinned = readPinPref(getPinRightKey());
                            clearSideTimer('right');
                            pinState.rightHidden = !pinState.rightPinned;
                        }
                        const hideLeft = !pinState.leftPinned && pinState.leftHidden;
                        const hideRight = !pinState.rightPinned && pinState.rightHidden;
                        const prevL = iframeDoc.body.classList.contains('tv-mob-hide-left');
                        const prevR = iframeDoc.body.classList.contains('tv-mob-hide-right');
                        iframeDoc.body.classList.toggle('tv-mob-hide-left', hideLeft);
                        iframeDoc.body.classList.toggle('tv-mob-hide-right', hideRight);

                        const vw = iframeDoc.documentElement ? (iframeDoc.documentElement.clientWidth || 390) : 390;
                        const leftArea = iframeDoc.querySelector('.layout__area--left');
                        const leftCs = leftArea && iframeDoc.defaultView ? iframeDoc.defaultView.getComputedStyle(leftArea) : null;
                        const leftRect = (!hideLeft && leftArea) ? leftArea.getBoundingClientRect() : null;
                        const leftAreaVisible = Boolean(leftRect && leftRect.width > 8 && (!leftCs || (leftCs.display !== 'none' && leftCs.visibility !== 'hidden' && Number(leftCs.opacity || 1) > 0.05)));
                        // Also verify inner drawing toolbar isn't collapsed while outer .layout__area--left lingered
                        let innerToolVisible = leftAreaVisible;
                        if (leftAreaVisible && leftArea) {
                            const hasOpenChild = Array.from(leftArea.children || []).some((ch) => {
                                const r = ch && typeof ch.getBoundingClientRect === 'function' ? ch.getBoundingClientRect() : null;
                                const cs = r && iframeDoc.defaultView ? iframeDoc.defaultView.getComputedStyle(ch) : null;
                                return Boolean(r && r.width > 24 && r.height > 60 && (!cs || (cs.display !== 'none' && cs.visibility !== 'hidden')));
                            });
                            if (!hasOpenChild) innerToolVisible = false;
                        }
                        const nativeLeftCollapsed = !hideLeft && (!leftAreaVisible || !innerToolVisible);
                        iframeDoc.body.classList.toggle('tv-mob-left-native-collapsed', nativeLeftCollapsed);
                        const leftEdge = (!hideLeft && leftAreaVisible && innerToolVisible && leftRect) ? Math.max(0, Math.round(leftRect.right - 1)) : 0;

                        let rightEdge = 0;
                        if (!hideRight) {
                            const paxEls = Array.from(iframeDoc.querySelectorAll('.price-axis-container, .price-axis, td.price-axis-container'));
                            for (let i = 0; i < paxEls.length; i++) {
                                const r = paxEls[i].getBoundingClientRect();
                                if (r.width > 8 && r.height > 40 && r.left > vw * 0.35) {
                                    // Anchor pin flush to chart side of price-axis divider (never overlapping tick text)
                                    rightEdge = Math.max(rightEdge, Math.max(0, Math.round(vw - r.left)));
                                }
                            }
                            if (rightEdge < 12) rightEdge = 56;
                        }
                        iframeDoc.body.style.setProperty('--tv-mob-left-pin-x', `${leftEdge}px`);
                        iframeDoc.body.style.setProperty('--tv-mob-right-pin-x', `${rightEdge}px`);

                        const pinL = iframeDoc.getElementById('tv-mob-pin-left');
                        const pinR = iframeDoc.getElementById('tv-mob-pin-right');
                        const pinSvg = (pinned) => `<svg width="11" height="11" viewBox="0 0 24 24" fill="${pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(${pinned ? '0deg' : '38deg'});transition:transform 0.16s ease;"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
                        if (pinL) {
                            pinL.setAttribute('data-pinned', pinState.leftPinned ? '1' : '0');
                            pinL.title = pinState.leftPinned ? 'Drawing toolbar pinned (tap to unpin)' : 'Drawing toolbar unpinned (tap to pin)';
                            pinL.innerHTML = pinSvg(pinState.leftPinned);
                        }
                        if (pinR) {
                            pinR.setAttribute('data-pinned', pinState.rightPinned ? '1' : '0');
                            pinR.title = pinState.rightPinned ? 'Price scale pinned (tap to unpin)' : 'Price scale unpinned (tap to pin)';
                            pinR.innerHTML = pinSvg(pinState.rightPinned);
                        }

                        const applyChartContainerWidthSync = (ctx) => {
                            try {
                                const cw = ctx && ctx.cw ? ctx.cw : null;
                                const cwObj = cw;
                                const cont = iframeDoc.querySelector('.layout__area--center .chart-container') || iframeDoc.querySelector('.chart-container');
                                const center = iframeDoc.querySelector('.layout__area--center');
                                const borderEl = cont ? cont.querySelector('.chart-container-border') : null;
                                const availW = cont ? Math.floor(cont.clientWidth || cont.getBoundingClientRect().width || 0)
                                    : (center ? Math.floor(center.clientWidth || 0) : 0);
                                if (cwObj && availW >= 160 && cwObj._options && cwObj._options.width && typeof cwObj._options.width.setValue === 'function') {
                                    const targetW = borderEl ? Math.floor(borderEl.clientWidth || availW) : availW;
                                    const curW = typeof cwObj._options.width.value === 'function' ? cwObj._options.width.value() : 0;
                                    if (targetW >= 160 && Math.abs(curW - targetW) >= 2) {
                                        cwObj._options.width.setValue(targetW);
                                    }
                                }
                                const landHidden = Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-landscape-chrome-hidden'));
                                if (landHidden && center && cwObj && cwObj._options && cwObj._options.height && typeof cwObj._options.height.setValue === 'function') {
                                    const availH = Math.floor(center.clientHeight || center.getBoundingClientRect().height || 0);
                                    const curH = typeof cwObj._options.height.value === 'function' ? cwObj._options.height.value() : 0;
                                    if (availH >= 120 && Math.abs(curH - availH) >= 2) {
                                        cwObj._tvMobLandPrevH = cwObj._tvMobLandPrevH || curH;
                                        cwObj._options.height.setValue(availH);
                                    }
                                } else if (!landHidden && cwObj && cwObj._tvMobLandPrevH && cwObj._options && cwObj._options.height && typeof cwObj._options.height.setValue === 'function') {
                                    const restoreH = borderEl ? Math.floor(borderEl.clientHeight || 0) : cwObj._tvMobLandPrevH;
                                    cwObj._tvMobLandPrevH = 0;
                                    if (restoreH >= 120) cwObj._options.height.setValue(restoreH);
                                }
                            } catch (_) {}
                        };

                        const runStableAxisPass = (ctx) => {
                            try {
                                if (!ctx || !ctx.cw) return;
                                const pList = typeof ctx.cw.paneWidgets === 'function'
                                    ? (ctx.cw.paneWidgets() || [])
                                    : (Array.isArray(ctx.cw._paneWidgets) ? ctx.cw._paneWidgets : []);
                                for (let k = 0; k < pList.length; k++) {
                                    if (pList[k] && typeof pList[k].updatePriceAxisWidgets === 'function') {
                                        pList[k].updatePriceAxisWidgets();
                                    }
                                }
                                applyChartContainerWidthSync(ctx);
                                if (typeof ctx.cw.resize === 'function') ctx.cw.resize();
                                if (typeof ctx.cw._adjustSize === 'function') ctx.cw._adjustSize();
                                if (typeof ctx.cw.update === 'function') ctx.cw.update();
                                if (ctx.cw._model && typeof ctx.cw._model.fullUpdate === 'function') ctx.cw._model.fullUpdate();
                            } catch (_) {}
                        };

                        const preCtx = hookRightAxisOptimalWidths();
                        if (triggerResize || prevL !== hideLeft || prevR !== hideRight || (preCtx && preCtx.newlyHooked && (hideLeft || hideRight))) {
                            const tvCtx = preCtx || hookRightAxisOptimalWidths();
                            try {
                                const iw = iframe.contentWindow;
                                if (iw) iw.dispatchEvent(new Event('resize'));
                            } catch (_) {}
                            try {
                                if (tvCtx && tvCtx.w && typeof tvCtx.w._autoResizeChart === 'function') {
                                    tvCtx.w._autoResizeChart();
                                }
                            } catch (_) {}
                            runStableAxisPass(tvCtx);
                            for (const delayMs of [45, 180, 320]) {
                                setTimeout(() => {
                                    const tvCtxN = hookRightAxisOptimalWidths();
                                    try {
                                        const iwN = delayMs >= 180 ? iframe.contentWindow : null;
                                        if (iwN) iwN.dispatchEvent(new Event('resize'));
                                        if (tvCtxN && tvCtxN.w && typeof tvCtxN.w._autoResizeChart === 'function') {
                                            tvCtxN.w._autoResizeChart();
                                        }
                                    } catch (_) {}
                                    runStableAxisPass(tvCtxN);
                                    syncPlotCenter();
                                    if (window.TVHoverPriceScale) {
                                        if (typeof window.TVHoverPriceScale.syncUniversalOrdersPill === 'function') {
                                            window.TVHoverPriceScale.syncUniversalOrdersPill(window.TradeUIInstance, iframeDoc);
                                        }
                                        if (typeof window.TVHoverPriceScale.refreshOrderGroupHighlight === 'function') {
                                            window.TVHoverPriceScale.refreshOrderGroupHighlight(window.TradeUIInstance, iframeDoc);
                                        }
                                    }
                                }, delayMs);
                            }
                        }
                    } catch (_) {}
                };

                const clearSideTimer = (side) => {
                    if (side === 'left') {
                        if (pinState.leftTimer) clearTimeout(pinState.leftTimer);
                        pinState.leftTimer = null;
                        pinState.leftDeadlineAt = 0;
                    }
                    if (side === 'right') {
                        if (pinState.rightTimer) clearTimeout(pinState.rightTimer);
                        pinState.rightTimer = null;
                        pinState.rightDeadlineAt = 0;
                    }
                };

                const scheduleSideHide = (side, delayOverrideMs = null) => {
                    clearSideTimer(side);
                    if (side === 'left' && !pinState.leftPinned) {
                        if (typeof delayOverrideMs === 'number' && delayOverrideMs > 0) {
                            pinState.leftDelayMs = delayOverrideMs;
                        }
                        const waitMs = pinState.leftDelayMs || LEFT_TAP_HIDE_MS;
                        pinState.leftDeadlineAt = Date.now() + waitMs;
                        pinState.leftTimer = setTimeout(() => {
                            pinState.leftTimer = null;
                            pinState.leftDeadlineAt = 0;
                            if (!pinState.leftPinned) {
                                pinState.leftHidden = true;
                                syncPinLayoutMetrics(true);
                            }
                        }, waitMs);
                    }
                    if (side === 'right' && !pinState.rightPinned) {
                        if (typeof delayOverrideMs === 'number' && delayOverrideMs > 0) {
                            pinState.rightDelayMs = delayOverrideMs;
                        }
                        const waitMs = pinState.rightDelayMs || RIGHT_TAP_HIDE_MS;
                        pinState.rightDeadlineAt = Date.now() + waitMs;
                        pinState.rightTimer = setTimeout(() => {
                            pinState.rightTimer = null;
                            pinState.rightDeadlineAt = 0;
                            if (!pinState.rightPinned) {
                                pinState.rightHidden = true;
                                syncPinLayoutMetrics(true);
                            }
                        }, waitMs);
                    }
                };

                const isToolBlockingUi = () => {
                    const m = window.TVDraftOrderModes;
                    if (!m) return false;
                    if (typeof m.isCleanChartMode === 'function' && m.isCleanChartMode()) return true;
                    return Boolean(m._lastCleanEndAt && (Date.now() - m._lastCleanEndAt) < 350);
                };

                const revealUnpinnedSide = (side = 'both', delayOverrideMs = null) => {
                    if (!isMobileOrTouchEnv() || isToolBlockingUi()) return;
                    let changed = false;
                    if ((side === 'left' || side === 'both') && !pinState.leftPinned) {
                        if (pinState.leftHidden) changed = true;
                        pinState.leftHidden = false;
                        scheduleSideHide('left', delayOverrideMs);
                    }
                    if ((side === 'right' || side === 'both') && !pinState.rightPinned) {
                        if (pinState.rightHidden) changed = true;
                        pinState.rightHidden = false;
                        scheduleSideHide('right', delayOverrideMs);
                    }
                    syncPinLayoutMetrics(changed);
                };

                const hideUnpinnedOnScroll = () => {
                    if (!isMobileOrTouchEnv()) return;
                    let changed = false;
                    if (!pinState.leftPinned) {
                        clearSideTimer('left');
                        if (!pinState.leftHidden) {
                            pinState.leftHidden = true;
                            changed = true;
                        }
                    }
                    if (!pinState.rightPinned) {
                        clearSideTimer('right');
                        if (!pinState.rightHidden) {
                            pinState.rightHidden = true;
                            changed = true;
                        }
                    }
                    if (changed) syncPinLayoutMetrics(true);
                };

                const setMobilePin = (side, pinned) => {
                    const nextPinned = Boolean(pinned);
                    if (side === 'left') {
                        pinState.leftPinned = nextPinned;
                        writePinPref(PIN_LEFT_KEY, nextPinned);
                        if (nextPinned) {
                            clearSideTimer('left');
                            pinState.leftHidden = false;
                        } else {
                            pinState.leftHidden = false;
                            scheduleSideHide('left', DOUBLE_TAP_HIDE_MS);
                        }
                    } else if (side === 'right') {
                        pinState.rightPinned = nextPinned;
                        writePinPref(getPinRightKey(), nextPinned);
                        if (nextPinned) {
                            clearSideTimer('right');
                            pinState.rightHidden = false;
                        } else {
                            pinState.rightHidden = false;
                            scheduleSideHide('right', DOUBLE_TAP_HIDE_MS);
                        }
                    }
                    syncPinLayoutMetrics(true);
                };

                const ensurePinButtons = () => {
                    try {
                        if (!iframeDoc.body) return;
                        if (!iframeDoc.getElementById('tv-mob-pin-left')) {
                            const bL = iframeDoc.createElement('button');
                            bL.id = 'tv-mob-pin-left';
                            bL.type = 'button';
                            bL.className = 'tv-mob-pin-btn tv-mob-pin-left';
                            bL.setAttribute('aria-label', 'Pin or unpin left drawing toolbar');
                            bL.addEventListener('pointerdown', (ev) => ev.stopPropagation(), true);
                            bL.onclick = (ev) => {
                                ev.stopPropagation();
                                setMobilePin('left', !pinState.leftPinned);
                            };
                            iframeDoc.body.appendChild(bL);
                        }
                        if (!iframeDoc.getElementById('tv-mob-pin-right')) {
                            const bR = iframeDoc.createElement('button');
                            bR.id = 'tv-mob-pin-right';
                            bR.type = 'button';
                            bR.className = 'tv-mob-pin-btn tv-mob-pin-right';
                            bR.setAttribute('aria-label', 'Pin or unpin right price scale');
                            bR.addEventListener('pointerdown', (ev) => ev.stopPropagation(), true);
                            bR.onclick = (ev) => {
                                ev.stopPropagation();
                                setMobilePin('right', !pinState.rightPinned);
                            };
                            iframeDoc.body.appendChild(bR);
                        }
                        syncPinLayoutMetrics(false);
                    } catch (_) {}
                };

                window.TVDraftOrderModes.getMobilePinState = () => ({
                    leftPinned: pinState.leftPinned,
                    rightPinned: pinState.rightPinned,
                    leftHidden: !pinState.leftPinned && pinState.leftHidden,
                    rightHidden: !pinState.rightPinned && pinState.rightHidden,
                    leftDelayMs: pinState.leftDelayMs,
                    rightDelayMs: pinState.rightDelayMs,
                    leftRemainingMs: pinState.leftDeadlineAt > 0 ? Math.max(0, pinState.leftDeadlineAt - Date.now()) : 0,
                    rightRemainingMs: pinState.rightDeadlineAt > 0 ? Math.max(0, pinState.rightDeadlineAt - Date.now()) : 0,
                });
                window.TVDraftOrderModes.setMobilePin = setMobilePin;
                window.TVDraftOrderModes.revealMobileUnpinned = revealUnpinnedSide;
                window.TVDraftOrderModes.syncMobilePins = syncPinLayoutMetrics;
                window.TVDraftOrderModes._syncCleanPinHide = (cleanActiveNow) => {
                    if (!isMobileOrTouchEnv()) return;
                    if (cleanActiveNow) {
                        hideUnpinnedOnScroll();
                        hideMobHudImmediate();
                    } else {
                        syncPinLayoutMetrics(false);
                    }
                };

                ensurePinButtons();
                syncPinLayoutMetrics(false);

                const bindAxisObservers = () => {
                    try {
                        if (typeof ResizeObserver !== 'function') return;
                        if (!iframeDoc._tvMobAxisRo) {
                            iframeDoc._tvMobAxisRo = new ResizeObserver(() => syncPinLayoutMetrics(false));
                        }
                        const targets = iframeDoc.querySelectorAll('.layout__area--left, .price-axis-container, .price-axis, .layout__area--center, .chart-widget');
                        for (let i = 0; i < targets.length; i++) {
                            const el = targets[i];
                            if (el && !el._tvMobAxisObserved) {
                                el._tvMobAxisObserved = true;
                                iframeDoc._tvMobAxisRo.observe(el);
                            }
                        }
                    } catch (_) {}
                };

                let pinBootPollCount = 0;
                const runPinBootPoll = () => {
                    pinBootPollCount++;
                    const ctx = hookRightAxisOptimalWidths();
                    bindAxisObservers();
                    syncPinLayoutMetrics(false);
                    if (ctx && ctx.cw && ctx.pws && ctx.pws.length > 0) {
                        if (isMobileOrTouchEnv()) {
                            syncPinLayoutMetrics(!pinState.leftPinned || !pinState.rightPinned);
                        }
                        return;
                    }
                    if (pinBootPollCount < 40) setTimeout(runPinBootPoll, 150);
                };
                runPinBootPoll();
                try {
                    const readyPromise = window.tvWidget && typeof window.tvWidget.chartReady === 'function' ? window.tvWidget.chartReady() : null;
                    if (readyPromise && typeof readyPromise.then === 'function') {
                        readyPromise.then(() => {
                            bindAxisObservers();
                            if (isMobileOrTouchEnv()) {
                                syncPinLayoutMetrics(!pinState.leftPinned || !pinState.rightPinned);
                                setTimeout(() => { bindAxisObservers(); syncPinLayoutMetrics(false); }, 180);
                            }
                        }).catch(() => {});
                    }
                } catch (_) {}

                const scheduleHide = (delayOverrideMs = null) => {
                    if (mobHideTimer) clearTimeout(mobHideTimer);
                    if (typeof delayOverrideMs === 'number' && delayOverrideMs > 0) {
                        mobHudDelayMs = delayOverrideMs;
                    }
                    const waitMs = mobHudDelayMs || IDLE_HIDE_MS;
                    mobHudDeadlineAt = Date.now() + waitMs;
                    mobHideTimer = setTimeout(() => {
                        mobHudDeadlineAt = 0;
                        hideOverlays();
                    }, waitMs);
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
                                const plotLeftRel = Math.round(plotRect.left - cwRect.left);
                                const plotRightRel = Math.round(plotRect.right - cwRect.left);
                                const cx = Math.round(plotLeftRel + (plotRect.width / 2));
                                cw.style.setProperty('--tv-mob-plot-cx', `${cx}px`);
                                cw.style.setProperty('--tv-mob-plot-w', `${Math.round(plotRect.width)}px`);

                                const qdEl = cw.querySelector('#tv-mob-quick-draft-bar');
                                const qdW = (qdEl && qdEl.offsetWidth > 40) ? qdEl.offsetWidth : 134;
                                const srcItems = Array.from(cw.querySelectorAll('[data-qa-id="legend-sources-wrapper"] [data-qa-id="legend-source-item"]'));
                                const volItem = srcItems.find((el) => /\bvol/i.test((el.textContent || ''))) || srcItems[0] || null;
                                const seriesItem = cw.querySelector('[data-qa-id="legend-series-item"]');
                                let qdTop = 44;
                                let qdLeft = Math.max(6, plotLeftRel + 8);
                                if (volItem) {
                                    const vRect = volItem.getBoundingClientRect();
                                    if (vRect.height > 4) {
                                        const tParts = Array.from(volItem.querySelectorAll('[data-qa-id="legend-source-title"], [data-qa-id="legend-values-wrapper"] > *, [class*="valuesWrapper-"] > *'))
                                            .filter((el) => {
                                                const r = el.getBoundingClientRect();
                                                return r.width > 0 && r.height > 0 && r.right <= plotRect.right;
                                            });
                                        const textRightAbs = tParts.length
                                            ? Math.max(...tParts.map((el) => el.getBoundingClientRect().right))
                                            : (vRect.left + Math.min(115, Math.max(76, vRect.width * 0.45)));
                                        const textRightRel = Math.round(textRightAbs - cwRect.left);
                                        const vTopRel = Math.round(vRect.top - cwRect.top);
                                        if (textRightRel + 10 + qdW <= plotRightRel - 4) {
                                            qdTop = Math.max(4, vTopRel + Math.round((vRect.height - 24) / 2));
                                            qdLeft = Math.max(plotLeftRel + 6, textRightRel + 10);
                                        } else {
                                            qdTop = Math.max(4, Math.round(vRect.bottom - cwRect.top + 3));
                                            qdLeft = Math.max(6, plotLeftRel + 8);
                                        }
                                    }
                                } else if (seriesItem) {
                                    const sRect = seriesItem.getBoundingClientRect();
                                    if (sRect.height > 4) {
                                        qdTop = Math.max(4, Math.round(sRect.bottom - cwRect.top + 3));
                                    }
                                }
                                cw.style.setProperty('--tv-mob-qd-top', `${qdTop}px`);
                                cw.style.setProperty('--tv-mob-qd-left', `${qdLeft}px`);
                            }
                        }
                    } catch (_) {}
                };

                let mobScrolling = false;
                let mobScrollStopTimer = null;
                const clearScrollStopTimer = () => {
                    if (mobScrollStopTimer) {
                        clearTimeout(mobScrollStopTimer);
                        mobScrollStopTimer = null;
                    }
                };
                const hideMobHudImmediate = () => {
                    if (mobHideTimer) {
                        clearTimeout(mobHideTimer);
                        mobHideTimer = null;
                    }
                    mobHudDeadlineAt = 0;
                    iframeDoc.querySelectorAll('.chart-widget.tv-mob-ctrl-visible').forEach((cwEl) => {
                        cwEl.classList.remove('tv-mob-ctrl-visible');
                    });
                    if (iframeDoc.body) {
                        iframeDoc.body.classList.remove('tv-mob-hud-visible');
                        iframeDoc.body.classList.toggle('tv-mob-scrolling', Boolean(mobScrolling));
                    }
                    if (isMobileLandscapeEnv()) setLandscapeChromeHidden(true);
                };

                const revealAll = (cw, delayOverrideMs = null) => {
                    if (isMobileOrTouchEnv() && (mobScrolling || isToolBlockingUi())) return;
                    if (iframeDoc.body) {
                        iframeDoc.body.classList.remove('tv-mob-scrolling');
                        iframeDoc.body.classList.add('tv-mob-hud-visible');
                    }
                    const targetCw = cw || iframeDoc.querySelector('.chart-widget');
                    if (targetCw) targetCw.classList.add('tv-mob-ctrl-visible');
                    if (isMobileLandscapeEnv()) setLandscapeChromeHidden(false);
                    syncPlotCenter(targetCw);
                    scheduleHide(delayOverrideMs);
                };
                window.TVDraftOrderModes.getMobileHudState = () => ({
                    visible: Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible')),
                    scrolling: mobScrolling,
                    landscapeChromeHidden: Boolean(landscapeChromeHidden && isMobileLandscapeEnv()),
                    hudDelayMs: mobHudDelayMs,
                    hudRemainingMs: mobHudDeadlineAt > 0 ? Math.max(0, mobHudDeadlineAt - Date.now()) : 0,
                });

                const syncQuickDraftBarAvailability = () => {
                    try {
                        const qd = iframeDoc.getElementById('tv-mob-quick-draft-bar');
                        if (!qd) return false;
                        const ui = window.TradeUIInstance;
                        const widget = iframeDoc.getElementById('tv-native-onchart-trade-widget');
                        const widgetBlocked = Boolean(
                            widget && (
                                widget.getAttribute('data-trade-enabled') === 'false'
                                || widget.querySelector('.tv-dock-trade-disabled, .tv-dom-btn-disabled, #tv-dom-btn-buy-mkt[disabled], #tv-dom-btn-sell-mkt[disabled]')
                            )
                        );
                        let allowed = false;
                        if (!widgetBlocked && ui && (!ui.settings || ui.settings.showBuySellButtons !== false)) {
                            if (typeof ui._getTradeAvailability === 'function') {
                                const avail = ui._getTradeAvailability(ui.currentSymbol);
                                allowed = Boolean(avail && avail.enabled);
                            } else {
                                allowed = Boolean(!window.TradingEngine || window.TradingEngine.isBrokerConnected(ui.currentSymbol));
                            }
                        }
                        syncPlotCenter(qd.closest('.chart-widget'));
                        const mainHudVisible = Boolean(
                            iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible')
                            && widget && iframeDoc.defaultView && iframeDoc.defaultView.getComputedStyle(widget).display !== 'none'
                        );
                        qd.classList.toggle('tv-mob-qd-unavailable', !allowed);
                        if (allowed && !mainHudVisible) {
                            qd.style.removeProperty('display');
                        } else {
                            qd.style.setProperty('display', 'none', 'important');
                        }
                        if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.syncUniversalOrdersPill === 'function') {
                            window.TVHoverPriceScale.syncUniversalOrdersPill(ui, iframeDoc);
                        }
                        return allowed;
                    } catch (_) {
                        return false;
                    }
                };
                window.TVDraftOrderModes.syncQuickDraftBarAvailability = syncQuickDraftBarAvailability;

                const ensureQuickDraftBar = () => {
                    try {
                        const cw = iframeDoc.querySelector('.chart-widget');
                        if (!cw) return;
                        syncPlotCenter(cw);
                        let qdBar = cw.querySelector('#tv-mob-quick-draft-bar');
                        if (!qdBar) {
                            qdBar = iframeDoc.createElement('div');
                            qdBar.id = 'tv-mob-quick-draft-bar';
                            qdBar.innerHTML = `
                                <button id="tv-mob-qd-sell" type="button" class="tv-mob-qd-btn tv-mob-qd-sell" title="Tap: Draft Sell Mkt · Hold: Instant Sell Mkt"><span class="tv-mob-qd-hold-fill"></span><span class="tv-mob-qd-lbl">↘ SELL MKT</span></button>
                                <button id="tv-mob-qd-buy" type="button" class="tv-mob-qd-btn tv-mob-qd-buy" title="Tap: Draft Buy Mkt · Hold: Instant Buy Mkt"><span class="tv-mob-qd-hold-fill"></span><span class="tv-mob-qd-lbl">↗ BUY MKT</span></button>
                            `;
                            const triggerDraftMkt = (side) => {
                                const ui = window.TradeUIInstance;
                                if (!ui || typeof ui.openDraftOrderLine !== 'function') return;
                                if (typeof ui._ensureLiveBrokerReady === 'function' && !ui._ensureLiveBrokerReady()) return;
                                const px = side === 'SELL'
                                    ? (Number(ui.currentBid) || Number(ui.currentAsk) || null)
                                    : (Number(ui.currentAsk) || Number(ui.currentBid) || null);
                                ui.openDraftOrderLine(side, px, { forceMarket: true });
                            };
                            const triggerInstantMkt = (side) => {
                                const ui = window.TradeUIInstance;
                                if (!ui) return;
                                if (typeof ui.executeInstantOrder === 'function') {
                                    ui.executeInstantOrder(side);
                                } else {
                                    triggerDraftMkt(side);
                                }
                            };
                            const bindQuickDraftHoldBtn = (btn, side) => {
                                if (!btn || btn._tvHoldBound) return;
                                btn._tvHoldBound = true;
                                const HOLD_MS = 380;
                                const fill = btn.querySelector('.tv-mob-qd-hold-fill');
                                let hold = null;
                                let suppressClickUntil = 0;
                                const clearHold = () => {
                                    if (!hold) return;
                                    if (hold.timer) clearTimeout(hold.timer);
                                    if (hold.raf) cancelAnimationFrame(hold.raf);
                                    hold = null;
                                    if (fill) fill.style.width = '0%';
                                };
                                btn.addEventListener('pointerdown', (e) => {
                                    if (!e || e.button > 0) return;
                                    e.stopPropagation();
                                    clearHold();
                                    const t0 = performance.now();
                                    const cur = { id: e.pointerId, x: e.clientX, y: e.clientY, fired: false, moved: false, timer: null, raf: null };
                                    hold = cur;
                                    const tickFill = () => {
                                        if (hold !== cur || cur.fired || cur.moved) return;
                                        const pct = Math.min(100, Math.max(0, ((performance.now() - t0) / HOLD_MS) * 100));
                                        if (fill) fill.style.width = `${pct.toFixed(1)}%`;
                                        if (pct < 100) cur.raf = requestAnimationFrame(tickFill);
                                    };
                                    cur.raf = requestAnimationFrame(tickFill);
                                    cur.timer = setTimeout(() => {
                                        if (hold !== cur || cur.moved) return;
                                        cur.fired = true;
                                        suppressClickUntil = Date.now() + 550;
                                        if (fill) fill.style.width = '0%';
                                        try { if (navigator && typeof navigator.vibrate === 'function') navigator.vibrate(18); } catch (_) {}
                                        triggerInstantMkt(side);
                                    }, HOLD_MS);
                                }, true);
                                btn.addEventListener('pointermove', (e) => {
                                    if (!hold || !e || e.pointerId !== hold.id) return;
                                    if (Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 12) {
                                        hold.moved = true;
                                        clearHold();
                                    }
                                }, true);
                                btn.addEventListener('pointerup', (e) => {
                                    if (!e) return;
                                    e.stopPropagation();
                                    const cur = hold;
                                    const shouldTap = Boolean(cur && e.pointerId === cur.id && !cur.fired && !cur.moved);
                                    clearHold();
                                    if (shouldTap) {
                                        suppressClickUntil = Date.now() + 450;
                                        triggerDraftMkt(side);
                                    }
                                }, true);
                                btn.addEventListener('pointercancel', () => clearHold(), true);
                                btn.onclick = (e) => {
                                    if (e) e.stopPropagation();
                                    if (Date.now() < suppressClickUntil) return;
                                    triggerDraftMkt(side);
                                };
                            };
                            bindQuickDraftHoldBtn(qdBar.querySelector('#tv-mob-qd-sell'), 'SELL');
                            bindQuickDraftHoldBtn(qdBar.querySelector('#tv-mob-qd-buy'), 'BUY');
                            cw.appendChild(qdBar);
                        }
                        syncQuickDraftBarAvailability();
                    } catch (_) {}
                };
                ensureQuickDraftBar();
                setInterval(syncQuickDraftBarAvailability, 600);
                try {
                    const syncQuickDraftOnWidgetAttr = () => {
                        const wEl = iframeDoc.getElementById('tv-native-onchart-trade-widget');
                        if (!wEl || wEl._tvQdAttrObserved || typeof MutationObserver !== 'function') return;
                        wEl._tvQdAttrObserved = true;
                        new MutationObserver(() => syncQuickDraftBarAvailability()).observe(wEl, { attributes: true, attributeFilter: ['data-trade-enabled', 'data-connected'] });
                    };
                    syncQuickDraftOnWidgetAttr();
                    window.addEventListener('resize', () => {
                        syncPlotCenter();
                        if (!isMobileLandscapeEnv() && landscapeChromeHidden) setLandscapeChromeHidden(false);
                    }, { passive: true });
                    if (typeof ResizeObserver === 'function') {
                        const plotRo = new ResizeObserver(() => syncPlotCenter());
                        iframeDoc.querySelectorAll('.chart-widget, .chart-gui-wrapper, .price-axis-container').forEach((el) => plotRo.observe(el));
                    }
                } catch (_) {}

                // Tag non-Volume study legend rows so Volume stays visible while other studies auto-hide after 3s
                const tagNonVolumeStudies = () => {
                    try {
                        ensureQuickDraftBar();
                        const wEl = iframeDoc.getElementById('tv-native-onchart-trade-widget');
                        if (wEl && !wEl._tvQdAttrObserved && typeof MutationObserver === 'function') {
                            wEl._tvQdAttrObserved = true;
                            new MutationObserver(() => syncQuickDraftBarAvailability()).observe(wEl, { attributes: true, attributeFilter: ['data-trade-enabled', 'data-connected'] });
                        }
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
                const isInteractiveHudTarget = (t) => Boolean(t && t.closest && t.closest('#tv-native-onchart-trade-widget, .tv-dock-card, .tv-order-inline-hud, .tv-confirm-pill'));
                const isLeftToolbarTarget = (t) => Boolean(t && t.closest && t.closest('.layout__area--left'));
                const isRightScaleTarget = (t) => Boolean(t && t.closest && t.closest('.price-axis-container, .price-axis'));
                const isPinBtnTarget = (t) => Boolean(t && t.closest && t.closest('.tv-mob-pin-btn'));
                let pinTapCandidate = null;
                let rightScaleDrag = null;
                let lastChartTap = { at: 0, x: 0, y: 0 };
                let pendingHideTapTimer = null;
                const clearPendingHideTap = () => {
                    if (pendingHideTapTimer) {
                        clearTimeout(pendingHideTapTimer);
                        pendingHideTapTimer = null;
                    }
                };

                const classifyMobileTapZone = (clientX, clientY, target, cw) => {
                    try {
                        const vw = iframeDoc.documentElement ? (iframeDoc.documentElement.clientWidth || 390) : 390;
                        const cwRect = cw && typeof cw.getBoundingClientRect === 'function' ? cw.getBoundingClientRect() : null;
                        if (isLeftToolbarTarget(target) || clientX <= Math.max(40, cwRect ? (cwRect.left + 38) : 40)) {
                            return 'left';
                        }
                        if (isRightScaleTarget(target) || clientX >= Math.min(vw - 44, (cwRect ? cwRect.right : vw) - 44)) {
                            return 'right';
                        }
                        const legHit = target && target.closest && target.closest('[data-qa-id="legend-series-item"], [data-qa-id="legend-sources-wrapper"]');
                        if (legHit || (cwRect && clientY >= cwRect.top && clientY <= cwRect.top + 118)) {
                            return 'top';
                        }
                    } catch (_) {}
                    return 'center';
                };

                const stepHiddenRightPriceScale = (dragState, clientY) => {
                    try {
                        if (!dragState) return false;
                        const psApi = dragState.psApi;
                        if (psApi && typeof psApi.setVisiblePriceRange === 'function' && dragState.vr0) {
                            const dyTotal = clientY - dragState.y0;
                            const factor = Math.exp(Math.max(-1.6, Math.min(1.6, dyTotal * 0.0075)));
                            const min0 = Number(dragState.vr0.from);
                            const max0 = Number(dragState.vr0.to);
                            if (Number.isFinite(min0) && Number.isFinite(max0) && max0 > min0) {
                                const mid = (min0 + max0) * 0.5;
                                const half = ((max0 - min0) * 0.5) * factor;
                                if (half > 1e-9) {
                                    if (typeof psApi.setAutoScale === 'function') psApi.setAutoScale(false);
                                    if (dragState.ps && typeof dragState.ps.setAutoScale === 'function') dragState.ps.setAutoScale(false);
                                    psApi.setVisiblePriceRange({ from: mid - half, to: mid + half });
                                    dragState.lastY = clientY;
                                    return true;
                                }
                            }
                        }
                        if (!dragState.ps) return false;
                        const dy = clientY - dragState.lastY;
                        dragState.lastY = clientY;
                        if (!Number.isFinite(dy) || Math.abs(dy) < 0.25) return false;
                        const ps = dragState.ps;
                        if (typeof ps.isAutoScale === 'function' && ps.isAutoScale() && typeof ps.setAutoScale === 'function') {
                            ps.setAutoScale(false);
                        }
                        if (dragState.useModelScale && dragState.model && dragState.paneState && typeof dragState.model.scalePriceTo === 'function') {
                            const rect = dragState.paneRect;
                            const localY = rect ? (clientY - rect.top) : clientY;
                            dragState.model.scalePriceTo(dragState.paneState, dragState.ps, localY);
                            if (dragState.cw && typeof dragState.cw.update === 'function') dragState.cw.update();
                            return true;
                        }
                        if (dragState.useNativeScale && typeof ps.scaleTo === 'function') {
                            const rect = dragState.paneRect;
                            const localY = rect ? (clientY - rect.top) : clientY;
                            ps.scaleTo(localY);
                            if (dragState.cw && typeof dragState.cw.update === 'function') dragState.cw.update();
                            return true;
                        }
                        const pr = typeof ps.priceRange === 'function' ? ps.priceRange() : null;
                        if (!pr) return false;
                        const minV = typeof pr.minValue === 'function' ? Number(pr.minValue()) : Number(pr._minValue);
                        const maxV = typeof pr.maxValue === 'function' ? Number(pr.maxValue()) : Number(pr._maxValue);
                        if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return false;
                        const factor = Math.exp(Math.max(-0.35, Math.min(0.35, dy * 0.0075)));
                        const mid = (minV + maxV) * 0.5;
                        const half = ((maxV - minV) * 0.5) * factor;
                        if (!(half > 1e-9)) return false;
                        const nextMin = mid - half;
                        const nextMax = mid + half;
                        if (typeof pr.setMinValue === 'function' && typeof pr.setMaxValue === 'function') {
                            pr.setMinValue(nextMin);
                            pr.setMaxValue(nextMax);
                        } else if (typeof pr.clone === 'function') {
                            const cl = pr.clone();
                            cl._minValue = nextMin;
                            cl._maxValue = nextMax;
                            if (typeof ps.setPriceRange === 'function') ps.setPriceRange(cl);
                        } else {
                            pr._minValue = nextMin;
                            pr._maxValue = nextMax;
                        }
                        if (typeof ps.setPriceRange === 'function') ps.setPriceRange(pr);
                        if (dragState.cw && typeof dragState.cw.update === 'function') dragState.cw.update();
                        if (dragState.cw && dragState.cw._model && typeof dragState.cw._model.fullUpdate === 'function') dragState.cw._model.fullUpdate();
                        return true;
                    } catch (_) {
                        return false;
                    }
                };

                let suppressTvDblUntil = 0;
                let lastDoubleTapHandledAt = 0;
                const isPlotDblClickTarget = (t) => Boolean(
                    t && t.closest
                    && !t.closest('input, textarea, select, [contenteditable="true"], #tv-mob-quick-draft-bar, .tv-mob-pin-btn, #tv-native-onchart-trade-widget, .tv-dock-card, .tv-order-inline-hud, .tv-confirm-pill, .control-bar, .layout__area--left, [data-name*="dialog"], [data-dialog-name]')
                    && t.closest('.chart-widget, .layout__area--center, .chart-gui-wrapper, .chart-markup-table')
                );
                const revealAllThreeZones = (cw) => {
                    lastDoubleTapHandledAt = Date.now();
                    suppressTvDblUntil = lastDoubleTapHandledAt + 450;
                    clearPendingHideTap();
                    revealUnpinnedSide('both', DOUBLE_TAP_HIDE_MS);
                    revealAll(cw, DOUBLE_TAP_HIDE_MS);
                };

                iframeDoc.addEventListener('pointerdown', (e) => {
                    if (!e || e.pointerType !== 'touch' || e.isPrimary === false) return;
                    if (window.TVBarReplay && window.TVBarReplay.selectingBar) return;
                    if (isQuickDraftTarget(e.target) || isPinBtnTarget(e.target)) return;
                    const cw = (e.target && e.target.closest ? e.target.closest('.chart-widget') : null) || iframeDoc.querySelector('.chart-widget');
                    if (isLeftToolbarTarget(e.target)) {
                        clearPendingHideTap();
                        revealUnpinnedSide('left');
                        return;
                    }
                    if (isRightScaleTarget(e.target)) {
                        clearPendingHideTap();
                        revealUnpinnedSide('right');
                        return;
                    }
                    const hudCurrentlyVisible = Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible'));
                    if ((hudCurrentlyVisible && isInteractiveHudTarget(e.target)) || (e.target && e.target.closest && e.target.closest('.control-bar-wrapper'))) {
                        clearPendingHideTap();
                        mobScrolling = false;
                        clearScrollStopTimer();
                        revealAll(cw);
                        return;
                    }
                    const vw = iframeDoc.documentElement ? (iframeDoc.documentElement.clientWidth || 390) : 390;
                    const rightHiddenNow = Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hide-right'));
                    if (isMobileOrTouchEnv() && rightHiddenNow && e.clientX >= vw - 44) {
                        rightScaleDrag = {
                            id: e.pointerId,
                            x0: e.clientX,
                            y0: e.clientY,
                            lastY: e.clientY,
                            decided: false,
                            active: false,
                            useNativeScale: false,
                            ps: null,
                            cw: null,
                            paneRect: null,
                        };
                    } else {
                        rightScaleDrag = null;
                    }
                    touchDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, cw, moved: false };
                    pinTapCandidate = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, zone: classifyMobileTapZone(e.clientX, e.clientY, e.target, cw) };
                }, true);

                iframeDoc.addEventListener('pointermove', (e) => {
                    if (!e || e.pointerType !== 'touch') return;
                    if (rightScaleDrag && e.pointerId === rightScaleDrag.id) {
                        const dx = e.clientX - rightScaleDrag.x0;
                        const dy = e.clientY - rightScaleDrag.y0;
                        if (!rightScaleDrag.decided && Math.hypot(dx, dy) > 5) {
                            rightScaleDrag.decided = true;
                            if (Math.abs(dy) >= Math.abs(dx) * 1.15) {
                                const wTv = window.tvWidget;
                                const chTv = wTv && (typeof wTv.activeChart === 'function' ? wTv.activeChart() : (typeof wTv.chart === 'function' ? wTv.chart() : null));
                                const panesTv = chTv && typeof chTv.getPanes === 'function' ? chTv.getPanes() : null;
                                const pane0Tv = panesTv && panesTv[0] ? panesTv[0] : null;
                                const psApi = pane0Tv
                                    ? ((typeof pane0Tv.getMainSourcePriceScale === 'function' && pane0Tv.getMainSourcePriceScale())
                                        || (typeof pane0Tv.getRightPriceScales === 'function' && pane0Tv.getRightPriceScales()[0])
                                        || null)
                                    : null;
                                const vr0 = psApi && typeof psApi.getVisiblePriceRange === 'function' ? psApi.getVisiblePriceRange() : null;
                                const ctx = hookRightAxisOptimalWidths();
                                const pw0 = ctx && ctx.pws && ctx.pws[0];
                                const cwTv = ctx ? ctx.cw : (chTv && chTv._chartWidget);
                                const rhs0 = pw0 && (pw0._rhsPriceAxisesContainer || (typeof pw0.rightPriceAxisesContainer === 'function' ? pw0.rightPriceAxisesContainer() : null));
                                const paw0 = rhs0 && Array.isArray(rhs0._priceAxisWidgets) ? rhs0._priceAxisWidgets[0] : null;
                                const modelTv = cwTv && cwTv.model ? cwTv.model().model() : null;
                                const msTv = modelTv && typeof modelTv.mainSeries === 'function' ? modelTv.mainSeries() : null;
                                const ps = (paw0 && (paw0._priceScale || (typeof paw0.priceScale === 'function' ? paw0.priceScale() : null)))
                                    || (msTv && typeof msTv.priceScale === 'function' ? msTv.priceScale() : null)
                                    || (pw0 && pw0._state && typeof pw0._state.defaultPriceScale === 'function' ? pw0._state.defaultPriceScale() : null);
                                if ((psApi && vr0 && Number.isFinite(vr0.from) && Number.isFinite(vr0.to)) || ps) {
                                    rightScaleDrag.active = true;
                                    rightScaleDrag.cw = ctx ? ctx.cw : cwTv;
                                    rightScaleDrag.model = modelTv;
                                    rightScaleDrag.paneState = (pw0 && (pw0._state || (typeof pw0.state === 'function' ? pw0.state() : null))) || null;
                                    rightScaleDrag.psApi = psApi;
                                    rightScaleDrag.vr0 = vr0;
                                    rightScaleDrag.ps = ps;
                                    const paneEl = iframeDoc.querySelector('.chart-gui-wrapper');
                                    rightScaleDrag.paneRect = paneEl ? paneEl.getBoundingClientRect() : null;
                                    if (!psApi && modelTv && typeof modelTv.startScalePrice === 'function' && typeof modelTv.scalePriceTo === 'function' && rightScaleDrag.paneState) {
                                        try {
                                            const yStart = rightScaleDrag.paneRect ? (rightScaleDrag.y0 - rightScaleDrag.paneRect.top) : rightScaleDrag.y0;
                                            modelTv.startScalePrice(rightScaleDrag.paneState, ps, yStart);
                                            rightScaleDrag.useModelScale = true;
                                        } catch (_) {}
                                    } else if (!psApi && ps && typeof ps.startScale === 'function' && typeof ps.scaleTo === 'function') {
                                        try {
                                            const yStart = rightScaleDrag.paneRect ? (rightScaleDrag.y0 - rightScaleDrag.paneRect.top) : rightScaleDrag.y0;
                                            ps.startScale(yStart);
                                            rightScaleDrag.useNativeScale = true;
                                        } catch (_) {}
                                    }
                                    clearPendingHideTap();
                                    if (pinTapCandidate && pinTapCandidate.id === e.pointerId) pinTapCandidate.moved = true;
                                    if (touchDrag && touchDrag.id === e.pointerId) touchDrag.moved = true;
                                }
                            }
                        }
                        if (rightScaleDrag.active) {
                            e.stopPropagation();
                            if (e.cancelable) e.preventDefault();
                            stepHiddenRightPriceScale(rightScaleDrag, e.clientY);
                            return;
                        }
                    }
                    if (isQuickDraftTarget(e.target) || isPinBtnTarget(e.target)) return;
                    if (isLeftToolbarTarget(e.target)) {
                        if (!pinState.leftPinned) scheduleSideHide('left');
                        return;
                    }
                    if (isRightScaleTarget(e.target)) {
                        if (!pinState.rightPinned) scheduleSideHide('right');
                        return;
                    }
                    if (touchDrag && e.pointerId === touchDrag.id) {
                        if (Math.hypot(e.clientX - touchDrag.x, e.clientY - touchDrag.y) > 4) {
                            touchDrag.moved = true;
                            clearPendingHideTap();
                            if (pinTapCandidate && pinTapCandidate.id === e.pointerId) pinTapCandidate.moved = true;
                            if (isMobileOrTouchEnv()) {
                                mobScrolling = true;
                                clearScrollStopTimer();
                                hideMobHudImmediate();
                            }
                            hideUnpinnedOnScroll();
                        }
                    }
                }, true);

                iframeDoc.addEventListener('touchmove', (e) => {
                    if (rightScaleDrag && rightScaleDrag.active) {
                        e.stopPropagation();
                        if (e.cancelable) e.preventDefault();
                        return;
                    }
                    const t = e && e.target;
                    if (isQuickDraftTarget(t) || isPinBtnTarget(t)) return;
                    if (isLeftToolbarTarget(t)) {
                        if (!pinState.leftPinned) scheduleSideHide('left');
                        return;
                    }
                    if (isRightScaleTarget(t)) {
                        if (!pinState.rightPinned) scheduleSideHide('right');
                        return;
                    }
                    const cw = t && t.closest ? t.closest('.chart-widget') : null;
                    if (cw && !(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible') && isInteractiveHudTarget(t))) {
                        clearPendingHideTap();
                        if (isMobileOrTouchEnv()) {
                            mobScrolling = true;
                            clearScrollStopTimer();
                            hideMobHudImmediate();
                        }
                        hideUnpinnedOnScroll();
                    }
                }, { passive: false, capture: true });

                iframeDoc.addEventListener('wheel', (e) => {
                    if (!isMobileOrTouchEnv()) return;
                    const t = e && e.target;
                    if (isLeftToolbarTarget(t)) {
                        if (!pinState.leftPinned) scheduleSideHide('left');
                        return;
                    }
                    if (isRightScaleTarget(t)) {
                        if (!pinState.rightPinned) scheduleSideHide('right');
                        return;
                    }
                    const cw = t && t.closest ? t.closest('.chart-widget') : null;
                    if (cw) {
                        clearPendingHideTap();
                        mobScrolling = true;
                        hideMobHudImmediate();
                        hideUnpinnedOnScroll();
                        clearScrollStopTimer();
                        mobScrollStopTimer = setTimeout(() => {
                            mobScrollStopTimer = null;
                            mobScrolling = false;
                            if (iframeDoc.body) iframeDoc.body.classList.remove('tv-mob-scrolling');
                        }, 160);
                    }
                }, { passive: true, capture: true });

                const isAnyTapChromeVisible = () => {
                    const hudOn = Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible'));
                    const unpinnedLeftVis = !pinState.leftPinned && !pinState.leftHidden;
                    const unpinnedRightVis = !pinState.rightPinned && !pinState.rightHidden;
                    const landscapeVis = isMobileLandscapeEnv() && !landscapeChromeHidden;
                    return hudOn || unpinnedLeftVis || unpinnedRightVis || landscapeVis;
                };

                const finishTouchInteraction = (cw, isTapAction, tapEvt = null, tapZone = 'center') => {
                    clearScrollStopTimer();
                    mobScrolling = false;
                    if (iframeDoc.body) iframeDoc.body.classList.remove('tv-mob-scrolling');
                    if (!isTapAction || !cw || isToolBlockingUi()) return;
                    const cx = tapEvt ? Number(tapEvt.clientX || 0) : 0;
                    const cy = tapEvt ? Number(tapEvt.clientY || 0) : 0;
                    const now = Date.now();
                    const isDoubleTap = lastChartTap.at > 0
                        && (now - lastChartTap.at) <= 270
                        && Math.hypot(cx - lastChartTap.x, cy - lastChartTap.y) <= 36;
                    if (isDoubleTap) {
                        lastChartTap = { at: 0, x: 0, y: 0 };
                        revealAllThreeZones(cw);
                        return;
                    }
                    lastChartTap = { at: now, x: cx, y: cy };
                    if (isAnyTapChromeVisible()) {
                        clearPendingHideTap();
                        pendingHideTapTimer = setTimeout(() => {
                            pendingHideTapTimer = null;
                            hideMobHudImmediate();
                            hideUnpinnedOnScroll();
                            if (isMobileLandscapeEnv()) setLandscapeChromeHidden(true);
                        }, 235);
                        return;
                    }
                    // When all unpinned zones are hidden: single tap only opens the specific zone tapped!
                    if (tapZone === 'left' && !pinState.leftPinned) {
                        revealUnpinnedSide('left', LEFT_TAP_HIDE_MS);
                    } else if (tapZone === 'right' && !pinState.rightPinned) {
                        revealUnpinnedSide('right', RIGHT_TAP_HIDE_MS);
                    } else if (tapZone === 'top') {
                        revealAll(cw, TOP_TAP_HIDE_MS);
                    }
                };

                iframeDoc.addEventListener('pointerup', (e) => {
                    if (!e || e.pointerType !== 'touch') return;
                    if (window.TVBarReplay && window.TVBarReplay.selectingBar) return;
                    if (rightScaleDrag && e.pointerId === rightScaleDrag.id) {
                        const wasActive = Boolean(rightScaleDrag.active);
                        if (wasActive && rightScaleDrag.useModelScale && rightScaleDrag.model && rightScaleDrag.paneState && typeof rightScaleDrag.model.endScalePrice === 'function') {
                            try { rightScaleDrag.model.endScalePrice(rightScaleDrag.paneState, rightScaleDrag.ps); } catch (_) {}
                        }
                        if (wasActive && rightScaleDrag.useNativeScale && rightScaleDrag.ps && typeof rightScaleDrag.ps.endScale === 'function') {
                            try { rightScaleDrag.ps.endScale(); } catch (_) {}
                        }
                        rightScaleDrag = null;
                        if (wasActive) {
                            if (touchDrag && e.pointerId === touchDrag.id) touchDrag = null;
                            if (pinTapCandidate && e.pointerId === pinTapCandidate.id) pinTapCandidate = null;
                            e.stopPropagation();
                            return;
                        }
                    }
                    const wasTouchDrag = Boolean(touchDrag && e.pointerId === touchDrag.id && touchDrag.moved);
                    const dragCw = touchDrag && touchDrag.cw ? touchDrag.cw : null;
                    if (touchDrag && e.pointerId === touchDrag.id) touchDrag = null;
                    const tapInfo = (pinTapCandidate && pinTapCandidate.id === e.pointerId) ? pinTapCandidate : null;
                    const wasTap = Boolean(tapInfo && !tapInfo.moved);
                    if (tapInfo) pinTapCandidate = null;
                    if (isQuickDraftTarget(e.target) || isPinBtnTarget(e.target)) return;
                    const cw = dragCw || (e.target && e.target.closest ? e.target.closest('.chart-widget') : null) || iframeDoc.querySelector('.chart-widget');
                    const hudCurrentlyVisible = Boolean(iframeDoc.body && iframeDoc.body.classList.contains('tv-mob-hud-visible'));
                    if (hudCurrentlyVisible && isInteractiveHudTarget(e.target)) {
                        mobScrolling = false;
                        revealAll(cw);
                        return;
                    }
                    if (wasScrollingTouchNeeded(wasTouchDrag) || wasTap) {
                        finishTouchInteraction(cw, Boolean(wasTap && cw && !isLeftToolbarTarget(e.target) && !isRightScaleTarget(e.target)), e, tapInfo ? tapInfo.zone : 'center');
                    }
                }, true);

                function wasScrollingTouchNeeded(wasMoved) {
                    return Boolean(wasMoved || mobScrolling);
                }

                iframeDoc.addEventListener('touchend', (e) => {
                    if (e && Date.now() < suppressTvDblUntil && isPlotDblClickTarget(e.target)) {
                        try { if (e.cancelable) e.preventDefault(); } catch (_) {}
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        return;
                    }
                    if (e && e.touches && e.touches.length > 0) return;
                    if (!mobScrolling) return;
                    const cw = (e && e.target && e.target.closest ? e.target.closest('.chart-widget') : null) || iframeDoc.querySelector('.chart-widget');
                    finishTouchInteraction(cw, false);
                }, { passive: false, capture: true });

                iframeDoc.addEventListener('dblclick', (e) => {
                    if (!e || !isMobileOrTouchEnv()) return;
                    if (!isPlotDblClickTarget(e.target)) return;
                    try { e.preventDefault(); } catch (_) {}
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    if ((Date.now() - lastDoubleTapHandledAt) > 400 && !isToolBlockingUi()) {
                        const cw = (e.target && e.target.closest ? e.target.closest('.chart-widget') : null) || iframeDoc.querySelector('.chart-widget');
                        if (cw) revealAllThreeZones(cw);
                    }
                }, true);

                iframeDoc.addEventListener('pointercancel', (e) => {
                    if (rightScaleDrag && e && e.pointerId === rightScaleDrag.id) {
                        if (rightScaleDrag.active && rightScaleDrag.useNativeScale && rightScaleDrag.ps && typeof rightScaleDrag.ps.endScale === 'function') {
                            try { rightScaleDrag.ps.endScale(); } catch (_) {}
                        }
                        rightScaleDrag = null;
                    }
                    if (touchDrag && e && e.pointerId === touchDrag.id) touchDrag = null;
                    if (pinTapCandidate && e && e.pointerId === pinTapCandidate.id) pinTapCandidate = null;
                    if (mobScrolling) {
                        const cw = iframeDoc.querySelector('.chart-widget');
                        finishTouchInteraction(cw, false);
                    }
                }, true);
                try {
                    const leftElObs = iframeDoc.querySelector('.layout__area--left');
                    const axisObsTargets = Array.from(iframeDoc.querySelectorAll('.layout__area--left, .price-axis-container, .price-axis, .layout__area--center, .chart-widget'));
                    if (typeof ResizeObserver === 'function' && axisObsTargets.length > 0) {
                        const lro = new ResizeObserver(() => syncPinLayoutMetrics(false));
                        axisObsTargets.forEach((el) => lro.observe(el));
                    }
                    if (leftElObs) {
                        if (typeof MutationObserver === 'function') {
                            const lmo = new MutationObserver(() => syncPinLayoutMetrics(false));
                            lmo.observe(leftElObs, { attributes: true, childList: true, subtree: true, attributeFilter: ['class', 'style'] });
                        }
                        leftElObs.addEventListener('click', () => {
                            setTimeout(() => syncPinLayoutMetrics(false), 30);
                            setTimeout(() => syncPinLayoutMetrics(false), 180);
                        }, true);
                    }
                    const topElKeep = iframeDoc.querySelector('.layout__area--top');
                    if (topElKeep) {
                        topElKeep.addEventListener('pointerdown', () => {
                            if (isMobileLandscapeEnv() && !landscapeChromeHidden) scheduleHide();
                        }, true);
                    }
                    const dockElKeep = document.getElementById('tv-bottom-dock');
                    if (dockElKeep && !dockElKeep._tvMobLandscapeKeepBound) {
                        dockElKeep._tvMobLandscapeKeepBound = true;
                        dockElKeep.addEventListener('pointerdown', () => {
                            if (isMobileLandscapeEnv() && !landscapeChromeHidden) scheduleHide();
                        }, true);
                    }
                    iframeDoc.addEventListener('click', (ev) => {
                        const t = ev && ev.target;
                        if (t && t.closest && t.closest('[class*="toggleButton"], [data-name*="toolbar-visibility"], [data-name*="toggle-toolbar"]')) {
                            setTimeout(() => syncPinLayoutMetrics(false), 30);
                            setTimeout(() => syncPinLayoutMetrics(false), 180);
                        }
                    }, true);
                    window.addEventListener('resize', () => syncPinLayoutMetrics(false), { passive: true });
                } catch (_) {}
            }
        } catch (_) {}
    }

    window.TVDraftOrderModes = window.TVDraftOrderModes || {};
    installMobileChartUiFixes();

    Object.assign(window.TVDraftOrderModes, {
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
    });

    const PASSIVE_LINE_TOOLS = new Set(['', 'cursor', 'cross', 'arrow', 'arrow_cursor', 'dot']);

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
                body.tv-mob-clean-lock #tv-native-chart-tooltip,
                body.tv-mob-clean-lock #tv-global-ui-tooltip {
                    opacity: 0 !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                    transition: none !important;
                }
                @media (min-width: 721px) and (pointer: fine) {
                    body.tv-mob-clean-lock #tv-native-onchart-trade-widget,
                    body.tv-mob-clean-lock.tv-mob-hud-visible #tv-native-onchart-trade-widget {
                        opacity: 0.55 !important;
                        pointer-events: none !important;
                    }
                }
                @media (max-width: 720px), (pointer: coarse) {
                    body.tv-mob-clean-lock #tv-native-onchart-trade-widget,
                    body.tv-mob-clean-lock.tv-mob-hud-visible #tv-native-onchart-trade-widget,
                    body.tv-mob-clean-lock #tv-mob-quick-draft-bar,
                    body.tv-mob-clean-lock:not(.tv-mob-hud-visible) #tv-mob-quick-draft-bar {
                        opacity: 0 !important;
                        visibility: hidden !important;
                        pointer-events: none !important;
                        transition: none !important;
                    }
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
        if (!document.getElementById('tv-parent-clean-lock-styles')) {
            const pst = document.createElement('style');
            pst.id = 'tv-parent-clean-lock-styles';
            pst.textContent = `
                body.tv-tool-clean-lock #tv-cluster-picker,
                body.tv-tool-clean-lock #tv-mobile-order-hud {
                    opacity: 0 !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                }
                body.tv-tool-clean-lock #tv-universal-orders-pill {
                    opacity: 0.5 !important;
                    pointer-events: none !important;
                }
                @media (max-width: 720px), (pointer: coarse) {
                    body.tv-tool-clean-lock #tv-universal-orders-pill {
                        opacity: 0 !important;
                        visibility: hidden !important;
                        pointer-events: none !important;
                    }
                }
            `;
            document.head.appendChild(pst);
        }

        const state = {
            crosshairHold: false,
            toolActive: false,
            toolPlacing: false,
            toolEditing: false,
            active: false,
            holdTimer: null,
            holdPointerId: null,
            holdTouchActive: false,
            pointerDownInChart: false,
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

        const isDraggingOrderLine = () => {
            const ui = window.TradeUI;
            return Boolean(ui && (ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)));
        };

        const isUserDrawingSource = (s) => {
            if (!s) return false;
            if (s._tvSystemShape) return false;
            try {
                if (typeof s.userEditEnabled === 'function' && !s.userEditEnabled()) return false;
                const p = typeof s.properties === 'function' ? s.properties() : null;
                if (p && (p.disableSelection === true || (p.disableSelection && typeof p.disableSelection.value === 'function' && p.disableSelection.value() === true))) {
                    return false;
                }
            } catch (_) {}
            const tn = String((s.toolname || (typeof s.properties === 'function' && s.properties() && s.properties().toolname) || (s.constructor && s.constructor.name) || '')).toLowerCase();
            if (tn.includes('order') || tn.includes('position') || tn.includes('execution') || tn === 'cursor' || tn === 'dot' || tn === 'arrow') return false;
            return typeof s.points === 'function' || tn.startsWith('linetool') || Boolean(s._isLineTool);
        };

        const syncCleanLock = () => {
            const nextActive = Boolean(state.crosshairHold || state.toolActive || state.toolPlacing || state.toolEditing);
            const changed = nextActive !== state.active;
            state.active = nextActive;
            if (changed && !nextActive) {
                window.TVDraftOrderModes._lastCleanEndAt = Date.now();
            }
            if (document.body) {
                document.body.classList.toggle('tv-tool-clean-lock', nextActive);
            }
            if (iframeDoc.body) {
                if (nextActive) {
                    iframeDoc.body.classList.add('tv-mob-clean-lock');
                    stripRevealedClasses();
                } else {
                    iframeDoc.body.classList.remove('tv-mob-clean-lock');
                }
            }
            if (changed) {
                if (typeof window.TVDraftOrderModes._syncCleanPinHide === 'function') {
                    window.TVDraftOrderModes._syncCleanPinHide(nextActive);
                }
                if (window.TVHoverPriceScale) {
                    const ui = window.TradeUIInstance;
                    if (nextActive && ui) {
                        const sz = iframeDoc.getElementById('tv-hover-safe-zone');
                        if (sz) sz.style.display = 'none';
                    }
                    if (typeof window.TVHoverPriceScale.redrawVisibleOrderLines === 'function') {
                        window.TVHoverPriceScale.redrawVisibleOrderLines();
                    }
                    if (typeof window.TVHoverPriceScale.refreshOrderGroupHighlight === 'function' && ui) {
                        window.TVHoverPriceScale.refreshOrderGroupHighlight(ui, iframeDoc);
                    } else if (typeof window.TVHoverPriceScale.syncUniversalOrdersPill === 'function' && ui) {
                        window.TVHoverPriceScale.syncUniversalOrdersPill(ui, iframeDoc);
                    }
                }
            }
        };

        const getChartModelCtx = () => {
            try {
                const w = window.tvWidget;
                const ch = w && (typeof w.activeChart === 'function' ? w.activeChart() : (typeof w.chart === 'function' ? w.chart() : null));
                const cw = ch && ch._chartWidget;
                const mWrap = cw && typeof cw.model === 'function' ? cw.model() : null;
                const model = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : null;
                return { w, ch, cw, mWrap, model };
            } catch (_) {
                return { w: null, ch: null, cw: null, mWrap: null, model: null };
            }
        };

        const resolvePaneLocalPoint = (evOrOpt, cw) => {
            try {
                if (evOrOpt && evOrOpt.chartLocalPoint && Number.isFinite(evOrOpt.chartLocalPoint.x) && Number.isFinite(evOrOpt.chartLocalPoint.y)) {
                    return evOrOpt.chartLocalPoint;
                }
                const ui = window.TradeUIInstance;
                const cv = (ui && typeof ui._getMainChartPaneCanvas === 'function')
                    ? ui._getMainChartPaneCanvas(iframeDoc)
                    : (cw && cw._paneWidgets && cw._paneWidgets[0] && (cw._paneWidgets[0]._canvas || (typeof cw._paneWidgets[0].canvas === 'function' && cw._paneWidgets[0].canvas())));
                const rect = cv && typeof cv.getBoundingClientRect === 'function' ? cv.getBoundingClientRect() : null;
                if (evOrOpt && Number.isFinite(evOrOpt.clientX) && Number.isFinite(evOrOpt.clientY) && rect) {
                    return { x: evOrOpt.clientX - rect.left, y: evOrOpt.clientY - rect.top };
                }
                const t0 = evOrOpt && evOrOpt.touches && evOrOpt.touches[0];
                if (t0 && Number.isFinite(t0.clientX) && Number.isFinite(t0.clientY) && rect) {
                    return { x: t0.clientX - rect.left, y: t0.clientY - rect.top };
                }
                if (ui && Number.isFinite(ui._lastChartLocalX) && Number.isFinite(ui._lastChartLocalY)) {
                    return { x: ui._lastChartLocalX, y: ui._lastChartLocalY };
                }
            } catch (_) {}
            return null;
        };

        const isPointNearSelectedDrawingHandle = (evOrOpt) => {
            try {
                const { cw, mWrap, model } = getChartModelCtx();
                if (!cw || !mWrap || !model || typeof mWrap.selection !== 'function') return false;
                const sel = mWrap.selection();
                const all = sel && typeof sel.allSources === 'function' ? (sel.allSources() || []) : [];
                const userSel = Array.isArray(all) ? all.filter(isUserDrawingSource) : [];
                if (userSel.length === 0) return false;
                const pt = resolvePaneLocalPoint(evOrOpt, cw);
                if (!pt) return false;
                const ts = typeof model.timeScale === 'function' ? model.timeScale() : null;
                const pws = typeof cw.paneWidgets === 'function'
                    ? (cw.paneWidgets() || [])
                    : (Array.isArray(cw._paneWidgets) ? cw._paneWidgets : []);
                for (let i = 0; i < userSel.length; i++) {
                    const src = userSel[i];
                    if (src && src._anchorsPaneView && src._anchorsPaneView._data && Array.isArray(src._anchorsPaneView._data.items)) {
                        for (const item of src._anchorsPaneView._data.items) {
                            const ax = item && item.point ? item.point.x : (item && item.x);
                            const ay = item && item.point ? item.point.y : (item && item.y);
                            if (Number.isFinite(ax) && Number.isFinite(ay) && Math.hypot(pt.x - ax, pt.y - ay) <= 22) {
                                return true;
                            }
                        }
                    }
                    const paneState = (typeof model.paneForSource === 'function' ? model.paneForSource(src) : null)
                        || (pws[0] && pws[0]._state);
                    const ps = (typeof src.priceScale === 'function' && src.priceScale())
                        || (paneState && typeof paneState.defaultPriceScale === 'function' && paneState.defaultPriceScale());
                    const firstVal = ps && typeof ps.firstValue === 'function' ? ps.firstValue() : null;
                    const pts = typeof src.points === 'function' ? src.points() : null;
                    if (ts && ps && firstVal != null && Array.isArray(pts)) {
                        for (let j = 0; j < pts.length; j++) {
                            const pObj = pts[j];
                            if (!pObj) continue;
                            const px = typeof ts.indexToCoordinate === 'function' ? ts.indexToCoordinate(pObj.index) : NaN;
                            const py = typeof ps.priceToCoordinate === 'function' ? ps.priceToCoordinate(pObj.price, firstVal) : NaN;
                            if (Number.isFinite(px) && Number.isFinite(py) && Math.hypot(pt.x - px, pt.y - py) <= 22) {
                                return true;
                            }
                        }
                    }
                }
            } catch (_) {}
            return false;
        };

        const syncSelectedTool = (evOpt = null) => {
            try {
                const { w, ch, model } = getChartModelCtx();
                const tool = ch && typeof ch.selectedLineTool === 'function'
                    ? ch.selectedLineTool()
                    : (w && typeof w.selectedLineTool === 'function' ? w.selectedLineTool() : 'cursor');
                const nextToolActive = isDrawingToolNameActive(tool);
                let nextPlacing = false;
                let nextEditing = false;
                if (model) {
                    const cr = typeof model.lineBeingCreated === 'function' ? model.lineBeingCreated() : null;
                    if (cr && isUserDrawingSource(cr) && (nextToolActive || state.pointerDownInChart)) {
                        nextPlacing = true;
                    }
                    if (!isDraggingOrderLine()) {
                        const ed = typeof model.lineBeingEdited === 'function' ? model.lineBeingEdited() : null;
                        if (ed && isUserDrawingSource(ed)) nextEditing = true;
                        const moved = typeof model.sourcesBeingMoved === 'function' ? (model.sourcesBeingMoved() || []) : [];
                        if (!nextEditing && Array.isArray(moved) && moved.some(isUserDrawingSource)) {
                            nextEditing = true;
                        }
                        if (!nextEditing && state.pointerDownInChart && isPointNearSelectedDrawingHandle(evOpt)) {
                            nextEditing = true;
                        }
                    }
                }
                if (nextToolActive !== state.toolActive || nextPlacing !== state.toolPlacing || nextEditing !== state.toolEditing) {
                    state.toolActive = nextToolActive;
                    state.toolPlacing = nextPlacing;
                    state.toolEditing = nextEditing;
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
            if (e?.target?.closest?.('.tv-floating-toolbar, [data-name="drawing-toolbar"], #overlap-manager-root')) return; state.pointerDownInChart = isChartPaneTouchTarget(e?.target);
            syncSelectedTool(e);
            setTimeout(() => syncSelectedTool(e), 20);
            if (!e || (e.pointerType !== 'touch' && e.pointerType !== 'pen')) return;
            beginHoldCandidate(e.clientX, e.clientY, e.target, e.pointerId, false);
        }, true);

        iframeDoc.addEventListener('pointermove', (e) => {
            if (!e) return;
            syncSelectedTool(e);
            if (state.crosshairHold || state.active) {
                stripRevealedClasses();
            }
            if (state.holdPointerId != null && e.pointerId === state.holdPointerId) {
                checkHoldMove(e.clientX, e.clientY);
            }
        }, true);

        iframeDoc.addEventListener('touchstart', (e) => {
            syncSelectedTool(e);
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
            syncSelectedTool(e);
            if (state.crosshairHold || state.active) {
                stripRevealedClasses();
            }
            if (state.holdTouchActive && e && e.touches && e.touches[0]) {
                checkHoldMove(e.touches[0].clientX, e.touches[0].clientY);
            }
        }, { passive: true, capture: true });

        iframeDoc.addEventListener('pointerup', () => {
            state.pointerDownInChart = false;
            endCrosshairHold();
            syncSelectedTool();
            setTimeout(syncSelectedTool, 30);
        }, true);
        iframeDoc.addEventListener('pointercancel', () => { state.pointerDownInChart = false; endCrosshairHold(); syncSelectedTool(); }, true);
        iframeDoc.addEventListener('touchend', () => {
            state.pointerDownInChart = false;
            endCrosshairHold();
            syncSelectedTool();
            setTimeout(syncSelectedTool, 30);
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
        window.TVDraftOrderModes.isDrawingToolCleanMode = () => Boolean(state.toolActive || state.toolPlacing || state.toolEditing);
        window.TVDraftOrderModes.getCleanChartState = () => ({
            active: Boolean(state.active),
            crosshairHold: Boolean(state.crosshairHold),
            toolActive: Boolean(state.toolActive),
            toolPlacing: Boolean(state.toolPlacing),
            toolEditing: Boolean(state.toolEditing),
        });
        window.TVDraftOrderModes.isPointerBlockedByDrawingTool = (evOpt) => {
            try {
                if (state.toolActive || state.toolPlacing || state.toolEditing) return true;
                if (!isDraggingOrderLine()) {
                    const passive = Boolean(evOpt && evOpt.passiveHover); const { model } = getChartModelCtx();
                    if (model) {
                        const crNow = model.lineBeingCreated ? model.lineBeingCreated() : null;
                        if (crNow && isUserDrawingSource(crNow) && (state.toolActive || state.pointerDownInChart)) return true;
                        if (isUserDrawingSource(model.lineBeingEdited && model.lineBeingEdited())) return true;
                        if (!passive && isUserDrawingSource(model.hoveredSource && model.hoveredSource())) return true;
                        const moved = model.sourcesBeingMoved ? model.sourcesBeingMoved() : null;
                        if (Array.isArray(moved) && moved.some(isUserDrawingSource)) return true;
                    }
                    if (!passive && isPointNearSelectedDrawingHandle(evOpt)) return true;
                }
            } catch (_) {}
            return false;
        };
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
        let suppressedHosts = [];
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
            if (orig && !el.hasAttribute('title')) el.setAttribute('title', orig);
        };

        const suppressTitlesAlongPath = (node) => {
            let cur = node && node.nodeType === 1 ? node : (node && node.parentElement ? node.parentElement : null);
            while (cur && cur !== doc.documentElement) {
                if (cur.hasAttribute && cur.hasAttribute('title')) {
                    const orig = cur.getAttribute('title');
                    if (orig) cur.setAttribute('data-tv-orig-title', orig);
                    cur.removeAttribute('title');
                    if (!suppressedHosts.includes(cur)) suppressedHosts.push(cur);
                }
                cur = cur.parentElement;
            }
        };

        const restoreSuppressedTitles = (keepInsideEl = null) => {
            if (!suppressedHosts.length) return;
            const remaining = [];
            for (const el of suppressedHosts) {
                if (keepInsideEl && el && (el === keepInsideEl || (el.contains && el.contains(keepInsideEl)))) {
                    remaining.push(el);
                    continue;
                }
                restoreTitle(el);
            }
            suppressedHosts = remaining;
        };

        const hideTip = () => {
            clearHoverTimer();
            if (touchAutoHide) { clearTimeout(touchAutoHide); touchAutoHide = null; }
            if (activeHost) {
                restoreTitle(activeHost);
                activeHost = null;
            }
            restoreSuppressedTitles(null);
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
            if (!tr || tr.width <= 0 || tr.height <= 0 || tr.width > 760 || tr.height > 140) return;
            if (activeHost && activeHost !== targetEl) restoreTitle(activeHost);
            activeHost = targetEl;
            suppressTitlesAlongPath(targetEl);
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
            const tag = String(el.tagName || '').toUpperCase();
            if (tag === 'IFRAME' || tag === 'CANVAS' || tag === 'BODY' || tag === 'HTML' || tag === 'TABLE' || tag === 'TBODY' || tag === 'SVG') return false;
            if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
            const role = el.getAttribute && el.getAttribute('role');
            if (role === 'button' || role === 'tab' || role === 'switch' || role === 'menuitem') return true;
            if (el.hasAttribute && (el.hasAttribute('data-tooltip') || el.hasAttribute('data-tv-tooltip'))) return true;
            if (el.closest && el.closest('#tv-bottom-dock, .tv-bp-wrap, .tv-bp-pnl-wrap, #tv-order-confirm-wrap, .tv-confirm-card-ui, #tv-unified-order-pill, #tv-hist-clear-overlay')) {
                const tr = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                if (tr && tr.width > 0 && tr.height > 0 && tr.width <= 760 && tr.height <= 140) return true;
            }
            const cls = typeof el.className === 'string' ? el.className : '';
            if (/status-dot|tv-bp-btn|tv-bp-kpi|tv-dock-qjump|tv-dock-tab|tv-dock-win-btn|tv-legend-|badge|pill/i.test(cls)) return true;
            return false;
        };

        const findTipOwner = (node) => {
            if (!node || !node.closest) return null;
            if (node.closest('#tv-crosshair-quick-rail, #tv-bar-replay-toolbar, #tv-native-btn-ask-sell, #tv-native-btn-ask-buy, #tv-native-btn-bid-sell, #tv-native-btn-bid-buy, #tv-native-btn-mkt-sell, #tv-native-btn-mkt-buy, #tv-native-btn-sell, #tv-native-btn-buy')) {
                return null;
            }
            if (node.closest('.tv-legend-lot-wrap')) {
                const pop = doc.getElementById('tv-qty-history-pop');
                if (pop && pop.style.display !== 'none') return null;
                const uiCur = window.TradeUIInstance;
                if (uiCur && getQtyHistoryForSymbol(uiCur, uiCur.currentSymbol).length >= 2) return null;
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
            if (doc !== document && e.target?.closest?.('.tv-floating-toolbar, [data-name="drawing-toolbar"], #overlap-manager-root')) return;
            suppressTitlesAlongPath(e.target);
            const el = findTipOwner(e.target);
            if (!el) {
                clearHoverTimer();
                if (activeHost && !activeHost.contains(e.target)) {
                    activeHost = null;
                    const tip = doc.getElementById('tv-global-ui-tooltip');
                    if (tip) tip.style.display = 'none';
                }
                return;
            }
            // Let TradingView's own toolbar buttons use their native common-tooltip (CSS wraps & observer clamps it)
            if (doc !== document && el.hasAttribute('data-tooltip') && !el.hasAttribute('title') && !el.hasAttribute('data-tv-orig-title')) {
                return;
            }
            const txt = readTipText(el);
            if (!txt) return;
            if (activeHost === el) return;
            clearHoverTimer();
            activeHost = el;
            hoverTimer = setTimeout(() => {
                hoverTimer = null;
                if (activeHost === el) showTipFor(el, txt);
            }, 340);
        }, true);

        doc.addEventListener('pointerout', (e) => {
            const rel = e && e.relatedTarget;
            if (suppressedHosts.length) restoreSuppressedTitles(rel);
            if (!activeHost) return;
            if (rel && (rel === activeHost || activeHost.contains(rel))) return;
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
                const ov = doc.getElementById('overlap-manager-root'); if (!ov) return;
                const vw = doc.documentElement ? (doc.documentElement.clientWidth || 360) : 360;
                for (const n of ov.querySelectorAll('[class*="common-tooltip"], [role="tooltip"]')) {
                    const rect = n.getBoundingClientRect ? n.getBoundingClientRect() : null;
                    if (!rect || rect.width <= 0 || rect.height <= 0 || (rect.right <= vw - 8 && rect.left >= 8)) continue;
                    const shift = rect.left < 8 ? (8 - rect.left) : ((vw - 8) - rect.right);
                    const curLeft = parseFloat(getComputedStyle(n).left);
                    if (Number.isFinite(curLeft)) n.style.left = `${Math.max(8, curLeft + shift)}px`;
                }
            };
            const root = doc.getElementById('overlap-manager-root') || doc.body;
            let clampRaf = 0;
            const obs = new MutationObserver(() => { if (!clampRaf && doc.getElementById('overlap-manager-root')) clampRaf = requestAnimationFrame(() => { clampRaf = 0; clampTvTooltips(); }); });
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

    if (typeof window.TVDraftOrderModes.isCleanChartMode !== 'function') {
        window.TVDraftOrderModes.isCleanChartMode = () => false;
    }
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

    const QTY_HISTORY_STORAGE_KEY = 'tv_qty_history_v1';

    function _loadQtyHistoryMap() {
        try {
            const raw = localStorage.getItem(QTY_HISTORY_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function _saveQtyHistoryMap(map) {
        try {
            localStorage.setItem(QTY_HISTORY_STORAGE_KEY, JSON.stringify(map || {}));
        } catch (_) {}
    }

    function _resolveQtySymKey(ui, sym) {
        const s = sym || (ui && ui.currentSymbol) || '';
        if (ui && typeof ui._normalizeSymbolKey === 'function') return ui._normalizeSymbolKey(s);
        return String(s || '').split(':').pop().trim().toUpperCase();
    }

    function getQtyHistoryForSymbol(ui, sym = null) {
        const key = _resolveQtySymKey(ui, sym);
        if (!key) return [];
        const map = _loadQtyHistoryMap();
        const raw = Array.isArray(map[key]) ? map[key] : [];
        const clean = [];
        for (const item of raw) {
            const n = Number(item);
            if (!(n > 0)) continue;
            const snapped = (ui && typeof ui._snapLotsToSpec === 'function') ? ui._snapLotsToSpec(n, sym || key) : n;
            if (!clean.some((x) => Math.abs(x - snapped) < 1e-9)) {
                clean.push(snapped);
            }
            if (clean.length >= 5) break;
        }
        return clean;
    }

    function recordQtyForSymbol(ui, sym, qty) {
        const targetUi = ui || window.TradeUIInstance;
        const key = _resolveQtySymKey(targetUi, sym);
        const rawN = Number(qty);
        if (!key || !(rawN > 0)) return [];
        const snapped = (targetUi && typeof targetUi._snapLotsToSpec === 'function') ? targetUi._snapLotsToSpec(rawN, sym || key) : rawN;
        const map = _loadQtyHistoryMap();
        const prev = Array.isArray(map[key]) ? map[key].map(Number).filter((n) => n > 0) : [];
        const next = [snapped, ...prev.filter((n) => Math.abs(n - snapped) >= 1e-9)].slice(0, 5);
        map[key] = next;
        _saveQtyHistoryMap(map);
        return next;
    }

    function installQuantityHistoryPicker(attempt = 0) {
        const ui = window.TradeUIInstance;
        const ctor = window.TradeUI;
        const proto = (ctor && ctor.prototype) || (ui && Object.getPrototypeOf(ui));
        if (!ui || !proto) {
            if (attempt < 40) setTimeout(() => installQuantityHistoryPicker(attempt + 1), 200);
            return;
        }

        let qtySettleTimer = null;
        let pendingSettle = null;
        const flushPendingQty = () => {
            if (qtySettleTimer) {
                clearTimeout(qtySettleTimer);
                qtySettleTimer = null;
            }
            if (pendingSettle) {
                const { sym, val } = pendingSettle;
                pendingSettle = null;
                recordQtyForSymbol(window.TradeUIInstance || ui, sym, val);
            }
        };

        if (!proto._tvQtyHistoryPatched) {
            proto._tvQtyHistoryPatched = true;
            const origSetLots = proto.setLots;
            const origSyncDefault = proto._syncDefaultLotsForSymbol;
            proto.setLots = function (val, userExplicit = false) {
                const res = origSetLots.call(this, val, userExplicit);
                if (userExplicit) {
                    const sym = this.currentSymbol;
                    const finalVal = this.lots;
                    if (this._tvImmediateQtyRecord) {
                        pendingSettle = { sym, val: finalVal };
                        flushPendingQty();
                    } else {
                        pendingSettle = { sym, val: finalVal };
                        if (qtySettleTimer) clearTimeout(qtySettleTimer);
                        qtySettleTimer = setTimeout(flushPendingQty, 450);
                    }
                }
                return res;
            };
            proto._syncDefaultLotsForSymbol = function (symbol = this.currentSymbol, opts = {}) {
                flushPendingQty();
                const res = origSyncDefault.call(this, symbol, opts);
                const symKey = this._normalizeSymbolKey(symbol);
                const specMap = (this.settings && this.settings.symbolLots) || {};
                const hasExplicit = symKey && Object.prototype.hasOwnProperty.call(specMap, symKey) && Number(specMap[symKey]) > 0;
                if (!hasExplicit) {
                    const hist = getQtyHistoryForSymbol(this, symbol);
                    if (hist.length > 0 && hist[0] > 0) {
                        this.lots = this._snapLotsToSpec(hist[0], symbol);
                        if (!this.settings.symbolLots) this.settings.symbolLots = {};
                        this.settings.symbolLots[symKey] = this.lots;
                        this.saveSettings();
                        return this.lots;
                    }
                }
                return res;
            };
        }

        const wrapOrderHook = (obj, methodName) => {
            if (!obj || typeof obj[methodName] !== 'function' || obj[`_tvQtyHook_${methodName}`]) return;
            obj[`_tvQtyHook_${methodName}`] = true;
            const origFn = obj[methodName];
            obj[methodName] = function (params) {
                if (params && Number(params.lots) > 0) {
                    recordQtyForSymbol(window.TradeUIInstance || ui, params.symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol), Number(params.lots));
                }
                return origFn.apply(this, arguments);
            };
        };
        wrapOrderHook(window.TradingEngine, 'placeOrder');
        wrapOrderHook(window.PaperTrading, 'placeOrder');
        wrapOrderHook(window.MT5API, 'placeOrder');

        const bindIframeHover = (tries = 0) => {
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe');
            const iframeDoc = iframe && iframe.contentDocument;
            if (!iframeDoc || !iframeDoc.head || !iframeDoc.body) {
                if (tries < 40) setTimeout(() => bindIframeHover(tries + 1), 250);
                return;
            }
            if (iframeDoc._tvQtyHistoryBound) return;
            iframeDoc._tvQtyHistoryBound = true;

            if (!iframeDoc.getElementById('tv-qty-history-styles')) {
                const st = iframeDoc.createElement('style');
                st.id = 'tv-qty-history-styles';
                st.textContent = `
                    #tv-qty-history-pop {
                        position: fixed;
                        z-index: 2147483640;
                        display: none;
                        flex-direction: column;
                        gap: 4px;
                        padding: 5px 6px;
                        border-radius: 6px;
                        border: 1px solid rgba(19, 23, 34, 0.12);
                        background: rgba(255, 255, 255, 0.98);
                        color: #131722;
                        box-shadow: 0 4px 12px rgba(15, 23, 42, 0.10);
                        font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
                        box-sizing: border-box;
                        pointer-events: auto;
                    }
                    #tv-qty-history-pop[data-theme="dark"] {
                        background: #1e222d;
                        color: #d1d4dc;
                        border-color: rgba(255, 255, 255, 0.14);
                        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
                    }
                    .tv-qty-hist-hdr {
                        display: flex;
                        align-items: center;
                        justify-content: space-between;
                        gap: 10px;
                        font-size: 9px;
                        font-weight: 600;
                        letter-spacing: 0.25px;
                        color: #787b86;
                        line-height: 1;
                    }
                    .tv-qty-hist-hdr-sym {
                        text-transform: uppercase;
                        font-weight: 700;
                    }
                    .tv-qty-hist-hdr-spec {
                        opacity: 0.86;
                        font-variant-numeric: tabular-nums;
                    }
                    .tv-qty-hist-row {
                        display: flex;
                        align-items: center;
                        gap: 3px;
                        flex-wrap: nowrap;
                    }
                    .tv-qty-hist-chip {
                        height: 20px;
                        min-width: 26px;
                        padding: 0 6px;
                        border-radius: 4px;
                        border: 1px solid rgba(19, 23, 34, 0.12);
                        background: rgba(248, 249, 253, 0.9);
                        color: inherit;
                        font-size: 10.5px;
                        font-weight: 700;
                        font-variant-numeric: tabular-nums;
                        cursor: pointer;
                        display: inline-flex;
                        align-items: center;
                        justify-content: center;
                        line-height: 1;
                        transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
                    }
                    #tv-qty-history-pop[data-theme="dark"] .tv-qty-hist-chip {
                        border-color: rgba(255, 255, 255, 0.12);
                        background: rgba(255, 255, 255, 0.05);
                    }
                    .tv-qty-hist-chip:hover {
                        border-color: rgba(41, 98, 255, 0.55) !important;
                        color: #2962ff !important;
                    }
                    .tv-qty-hist-chip.is-active {
                        background: rgba(41, 98, 255, 0.12) !important;
                        border-color: rgba(41, 98, 255, 0.48) !important;
                        color: #2962ff !important;
                    }
                    #tv-qty-history-pop[data-theme="dark"] .tv-qty-hist-chip.is-active {
                        background: rgba(41, 98, 255, 0.22) !important;
                        color: #60a5fa !important;
                    }
                `;
                iframeDoc.head.appendChild(st);
            }

            let closeTimer = null;
            const ensurePop = () => {
                let pop = iframeDoc.getElementById('tv-qty-history-pop');
                if (!pop) {
                    pop = iframeDoc.createElement('div');
                    pop.id = 'tv-qty-history-pop';
                    pop.onmouseenter = () => {
                        if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
                    };
                    pop.onmouseleave = () => scheduleClose();
                    pop.onpointerdown = (ev) => ev.stopPropagation();
                    iframeDoc.body.appendChild(pop);
                }
                return pop;
            };
            const hidePop = () => {
                if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
                const pop = iframeDoc.getElementById('tv-qty-history-pop');
                if (pop) pop.style.display = 'none';
            };
            const scheduleClose = () => {
                if (closeTimer) clearTimeout(closeTimer);
                closeTimer = setTimeout(hidePop, 170);
            };
            const renderPopForWrap = (wrapEl) => {
                const liveUi = window.TradeUIInstance || ui;
                if (!wrapEl || !liveUi) return;
                if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
                flushPendingQty();
                const sym = liveUi.currentSymbol || '';
                const symShort = _resolveQtySymKey(liveUi, sym) || 'QTY';
                const curLot = Number(liveUi.lots || 0);
                let hist = getQtyHistoryForSymbol(liveUi, sym);
                if (hist.length < 2) {
                    hidePop();
                    return;
                }
                const globalTip = iframeDoc.getElementById('tv-global-ui-tooltip');
                if (globalTip) globalTip.style.display = 'none';
                if (wrapEl.getAttribute('title')) {
                    wrapEl.setAttribute('data-tv-orig-title', wrapEl.getAttribute('title'));
                    wrapEl.removeAttribute('title');
                }

                const isDark = Boolean(liveUi.getTheme && liveUi.getTheme().isDark);
                const pop = ensurePop();
                pop.setAttribute('data-theme', isDark ? 'dark' : 'light');
                const fmtLot = (v) => (typeof liveUi._formatLotsDisplay === 'function' ? liveUi._formatLotsDisplay(v, sym) : String(v));
                const volSpec = typeof liveUi._getSymbolVolumeSpec === 'function' ? liveUi._getSymbolVolumeSpec(sym) : (typeof liveUi.getVolumeSpec === 'function' ? liveUi.getVolumeSpec(sym) : null);
                const specStr = (volSpec && volSpec.min_lot != null) ? `Min ${volSpec.min_lot} · Step ${volSpec.lot_step}` : '';
                const chipsHtml = hist.slice(0, 5).map((q) => {
                    const isAct = curLot > 0 && Math.abs(Number(q) - curLot) < 1e-9;
                    return `<button type="button" class="tv-qty-hist-chip${isAct ? ' is-active' : ''}" data-qty="${q}">${fmtLot(q)}</button>`;
                }).join('');
                pop.innerHTML = `
                    <div class="tv-qty-hist-hdr"><span class="tv-qty-hist-hdr-sym">Last ${hist.length} · ${symShort}</span>${specStr ? `<span class="tv-qty-hist-hdr-spec">${specStr}</span>` : ''}</div>
                    <div class="tv-qty-hist-row">${chipsHtml}</div>
                `;
                pop.querySelectorAll('.tv-qty-hist-chip').forEach((chip) => {
                    chip.onclick = (ev) => {
                        ev.stopPropagation();
                        const val = Number(chip.getAttribute('data-qty'));
                        if (!(val > 0)) return;
                        liveUi._tvImmediateQtyRecord = true;
                        try {
                            liveUi.setLots(val, true);
                        } finally {
                            liveUi._tvImmediateQtyRecord = false;
                        }
                        const refreshedWrap = iframeDoc.querySelector('#tv-native-onchart-trade-widget .tv-legend-lot-wrap');
                        if (refreshedWrap) renderPopForWrap(refreshedWrap);
                    };
                });

                pop.style.visibility = 'hidden';
                pop.style.display = 'flex';
                const wr = wrapEl.getBoundingClientRect();
                const pr = pop.getBoundingClientRect();
                const vw = iframeDoc.documentElement ? (iframeDoc.documentElement.clientWidth || 390) : 390;
                const vh = iframeDoc.documentElement ? (iframeDoc.documentElement.clientHeight || 600) : 600;
                const left = Math.round(Math.min(Math.max(6, wr.left), Math.max(6, vw - pr.width - 6)));
                let top = Math.round(wr.bottom + 5);
                if (top + pr.height > vh - 6) top = Math.round(Math.max(6, wr.top - pr.height - 5));
                pop.style.left = `${left}px`;
                pop.style.top = `${top}px`;
                pop.style.visibility = 'visible';
            };

            iframeDoc.addEventListener('mouseover', (e) => {
                const wrap = e.target && e.target.closest ? e.target.closest('#tv-native-onchart-trade-widget .tv-legend-lot-wrap') : null;
                if (wrap) renderPopForWrap(wrap);
            }, true);
            iframeDoc.addEventListener('mouseout', (e) => {
                const wrap = e.target && e.target.closest ? e.target.closest('#tv-native-onchart-trade-widget .tv-legend-lot-wrap') : null;
                if (!wrap) return;
                const rel = e.relatedTarget;
                if (rel && ((wrap.contains && wrap.contains(rel)) || (rel.closest && rel.closest('#tv-qty-history-pop')))) return;
                scheduleClose();
            }, true);
            iframeDoc.addEventListener('change', (e) => {
                if (e.target && e.target.id === 'tv-native-lot-input') {
                    const liveUi = window.TradeUIInstance || ui;
                    if (liveUi && liveUi.lots > 0) {
                        recordQtyForSymbol(liveUi, liveUi.currentSymbol, liveUi.lots);
                    }
                }
            }, true);
            iframeDoc.addEventListener('pointerdown', (e) => {
                if (e.target && e.target.closest && e.target.closest('#tv-qty-history-pop, #tv-native-onchart-trade-widget .tv-legend-lot-wrap')) return;
                hidePop();
            }, true);
        };

        window.TVDraftOrderModes.getQtyHistory = (sym) => getQtyHistoryForSymbol(window.TradeUIInstance || ui, sym);
        window.TVDraftOrderModes.recordQtyForSymbol = (sym, qty) => recordQtyForSymbol(window.TradeUIInstance || ui, sym, qty);
        bindIframeHover();
    }

    function installOrderNotificationUpgrade(attempt = 0) {
        if (typeof document !== 'undefined' && document.head && !document.getElementById('tv-order-exec-toast-styles')) {
            const st = document.createElement('style');
            st.id = 'tv-order-exec-toast-styles';
            st.textContent = `
                .tv-nb-exec-pill {
                    display: inline-flex;
                    align-items: center;
                    gap: 3px;
                    height: 17px;
                    padding: 0 6px;
                    border-radius: 999px;
                    font-size: 9.5px;
                    font-weight: 800;
                    letter-spacing: 0.4px;
                    text-transform: uppercase;
                    flex-shrink: 0;
                    white-space: nowrap;
                }
                .tv-nb-bar[data-tv-exec-kind="executed"] {
                    border-width: 2px !important;
                    border-left-width: 6px !important;
                    background: linear-gradient(135deg, rgba(8,153,129,0.14), rgba(41,98,255,0.08)), #ffffff !important;
                    box-shadow: 0 6px 20px rgba(8,153,129,0.28), 0 0 0 1px rgba(8,153,129,0.22) !important;
                }
                html.theme-dark .tv-nb-bar[data-tv-exec-kind="executed"],
                body.theme-dark .tv-nb-bar[data-tv-exec-kind="executed"] {
                    background: linear-gradient(135deg, rgba(8,153,129,0.24), rgba(41,98,255,0.14)), #1e222d !important;
                }
                .tv-nb-bar[data-tv-exec-kind="executed"] .tv-nb-exec-pill {
                    background: #089981;
                    color: #ffffff;
                }
                .tv-nb-bar[data-tv-exec-kind="pending"] {
                    border-color: #6366f1 !important;
                    border-left: 5px solid #6366f1 !important;
                    box-shadow: 0 4px 14px rgba(99,102,241,0.22) !important;
                }
                .tv-nb-bar[data-tv-exec-kind="pending"] .tv-nb-exec-pill {
                    background: rgba(99,102,241,0.16);
                    color: #4f46e5;
                    border: 1px solid rgba(99,102,241,0.35);
                }
                .tv-nb-bar[data-tv-exec-kind="modified"] .tv-nb-exec-pill {
                    background: rgba(2,132,199,0.14);
                    color: #0284c7;
                    border: 1px solid rgba(2,132,199,0.32);
                }
                .tv-nb-bar[data-tv-exec-kind="closed"] .tv-nb-exec-pill {
                    background: rgba(242,54,69,0.14);
                    color: #f23645;
                    border: 1px solid rgba(242,54,69,0.32);
                }
            `;
            document.head.appendChild(st);
        }

        let lastBeepAt = 0;
        let lastBeepKind = '';
        const TICKET_DEDUP_TTL_MS = 60000, MAX_DEDUP_KEYS = 200;
        const lastToastByKey = new Map(), lastBeepByTicket = new Map();
        const pruneDedupMap = (map, nowMs) => {
            if (map.size <= MAX_DEDUP_KEYS) return;
            for (const [k, ts] of map.entries()) if ((nowMs - ts) > TICKET_DEDUP_TTL_MS) map.delete(k);
            while (map.size > MAX_DEDUP_KEYS) { const old = map.keys().next().value; if (old === undefined) break; map.delete(old); }
        };
        let _rawPlayExec = (window.TradeUIInstance && Object.getPrototypeOf(window.TradeUIInstance)?.playExecutionSound) || window.TradeUI?.prototype?.playExecutionSound || null;
        const canBeep = (execKind, ticketKey, nowMs) => {
            if (typeof document !== 'undefined' && document.hidden) return false;
            if (ticketKey && (nowMs - (lastBeepByTicket.get(ticketKey) || 0)) < TICKET_DEDUP_TTL_MS) return false;
            if (execKind === lastBeepKind && (nowMs - Math.max(lastBeepAt, Number(window.__tvLastExecBeepAt || 0))) < 1000) return false;
            lastBeepAt = window.__tvLastExecBeepAt = nowMs; lastBeepKind = execKind;
            if (ticketKey) { lastBeepByTicket.set(ticketKey, nowMs); pruneDedupMap(lastBeepByTicket, nowMs); }
            return true;
        };
        const playOrderBeep = (execKind = 'modified', ticketKey = '') => {
            try {
                const ui = window.TradeUIInstance;
                if ((ui?.settings?.soundEnabled === false) || !canBeep(execKind, ticketKey, Date.now())) return false;
                if (execKind === 'executed' && _rawPlayExec) {
                    _rawPlayExec.call(ui || window.TradeUIInstance);
                    return true;
                }
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return false;
                const ctx = new AudioCtx();
                if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume().catch(() => {});
                const now = ctx.currentTime;
                const tone = (freq, startOff, dur, gainPeak) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(freq, now + startOff);
                    gain.gain.setValueAtTime(gainPeak, now + startOff);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + startOff + dur);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + startOff);
                    osc.stop(now + startOff + dur);
                };
                if (execKind === 'executed') {
                    tone(1318.5, 0, 0.14, 0.12);
                    tone(1975.5, 0.07, 0.25, 0.15);
                } else if (execKind === 'pending') {
                    tone(880, 0, 0.14, 0.11);
                } else if (execKind === 'closed') {
                    tone(784, 0, 0.11, 0.10);
                    tone(587.3, 0.07, 0.16, 0.10);
                } else {
                    tone(1046.5, 0, 0.11, 0.09);
                }
                return true;
            } catch (_) {
                return false;
            }
        };

        const inferExecKind = (opts = {}) => {
            if (opts && opts.execKind === 'none') return null;
            if (opts && opts.execKind) return opts.execKind;
            const m = String((opts && opts.message) || '').toLowerCase();
            if (!m || /\bexiting\b/.test(m)) return null;
            if (/pending|limit armed|buy_limit|sell_limit|buy_stop|sell_stop|merged order|pending order/i.test(m) && !/filled|executed|opened/i.test(m)) return 'pending';
            if (/filled|executed|1-click|position opened|opened:|verified open|merged execution|mkt trigger/i.test(m)) return 'executed';
            if (/\b(closed|exited|cancelled|canceled|reverse)\b/i.test(m) || /slippage cost/i.test(m)) return 'closed';
            if (/\bsl\b|\btp\b|\bmodified\b|dynamic sl|protection updated|target set/i.test(m)) return 'modified';
            return null;
        };

        const EXEC_PILL_META = {
            executed: { label: 'Executed', icon: '⚡' },
            pending: { label: 'Pending', icon: '◇' },
            modified: { label: 'Updated', icon: '⚙' },
            closed: { label: 'Closed', icon: '✕' },
        };

        if (window.TVNotify && typeof window.TVNotify.show === 'function' && !window.TVNotify._tvExecStyled) {
            window.TVNotify._tvExecStyled = true;
            const origShow = window.TVNotify.show;
            window.TVNotify.show = function (opts = {}) {
                const execKind = inferExecKind(opts);
                const tktM = String(opts.groupKey || opts.message || '').match(/(\d{3,})/);
                const ticketKey = tktM && execKind ? `${tktM[1]}:${execKind}` : '';
                const dedupKey = ticketKey || `${opts.groupKey || 'any'}:${execKind}`;
                const nowMs = Date.now();
                if (execKind && !opts._fromLogActivity && !opts.batchTitle && (!opts.replaceMessage || (ticketKey && (nowMs - (lastToastByKey.get(ticketKey) || 0)) < TICKET_DEDUP_TTL_MS))) {
                    const prevAt = lastToastByKey.get(dedupKey) || 0;
                    const ttl = ticketKey ? TICKET_DEDUP_TTL_MS : 650;
                    if (prevAt > 0 && (nowMs - prevAt) < ttl) {
                        return null;
                    }
                }
                const key = origShow.apply(this, arguments);
                if (execKind && key && typeof document !== 'undefined') {
                    lastToastByKey.set(dedupKey, nowMs);
                    pruneDedupMap(lastToastByKey, nowMs);
                    const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(key) : key;
                    const bar = document.querySelector(`.tv-nb-bar[data-notice-id="${escId}"]`);
                    if (bar) {
                        bar.setAttribute('data-tv-exec-kind', execKind);
                        const meta = EXEC_PILL_META[execKind];
                        const msgWrap = bar.querySelector('.tv-nb-msg');
                        if (meta && msgWrap && !msgWrap.querySelector('.tv-nb-exec-pill')) {
                            const badge = document.createElement('span');
                            badge.className = 'tv-nb-exec-pill';
                            badge.textContent = `${meta.icon} ${meta.label}`;
                            const txtEl = msgWrap.querySelector('.tv-nb-text');
                            if (txtEl) msgWrap.insertBefore(badge, txtEl);
                            else msgWrap.appendChild(badge);
                        }
                    }
                    if (!opts._skipBeep) {
                        playOrderBeep(execKind, ticketKey);
                    }
                }
                return key;
            };
        }

        const ui = window.TradeUIInstance;
        const ctor = window.TradeUI;
        const proto = (ctor && ctor.prototype) || (ui && Object.getPrototypeOf(ui));
        if (!proto && attempt < 40) {
            setTimeout(() => installOrderNotificationUpgrade(attempt + 1), 200);
            return;
        }
        if (proto && typeof proto.playExecutionSound === 'function' && !proto._tvExecBeepWrapped) {
            proto._tvExecBeepWrapped = true;
            const origPlay = proto.playExecutionSound;
            if (!_rawPlayExec) _rawPlayExec = origPlay;
            proto.playExecutionSound = function (ticketKey = '') {
                if (!canBeep('executed', ticketKey, Date.now())) return;
                return origPlay.call(this);
            };
        }
        if (proto && !proto._tvNotifyLogWrapped) {
            proto._tvNotifyLogWrapped = true;
            const origLog = proto.logActivity;
            const ACTION_KIND = {
                '1-Click Fill': 'executed',
                'Exact Limit': 'executed',
                'Order Submitted': 'executed',
                'Pending Market Trigger': 'executed',
                'Merged Execution': 'executed',
                'Pending Order Placed': 'pending',
                'Merged Order': 'pending',
                'Order Modified': 'pending',
                'Position Modified': 'modified',
                'Dynamic SL': 'modified',
                'Batch Target Set': 'modified',
                'Batch Cluster Clear': 'modified',
                'Position Closed': 'closed',
                'Batch Closed': 'closed',
                'Order Cancelled': 'closed',
                'Orders Cancelled': 'closed',
                'Reverse Order': 'closed',
            };
            const DIRECT_TOASTED_TITLES = new Set(['1-Click Fill', 'Exact Limit', 'Order Submitted', 'Pending Order Placed', 'Position Closed', 'Order Cancelled']);
            proto.logActivity = function (title, details, ...rest) {
                const res = origLog ? origLog.call(this, title, details, ...rest) : undefined;
                let execKind = ACTION_KIND[title] || null;
                if (title === 'Exact Limit' && /limit|armed|pending/i.test(String(details || '')) && !/filled/i.test(String(details || ''))) {
                    execKind = 'pending';
                }
                if (execKind && !DIRECT_TOASTED_TITLES.has(title)) {
                    const tktM = String(details || '').match(/#(\d+)/);
                    const ticketKey = tktM ? `${tktM[1]}:${execKind}` : '';
                    playOrderBeep(execKind, ticketKey);
                    const nowMs = Date.now();
                    const dedupKey = ticketKey || `any:${execKind}`;
                    const prevShownAt = lastToastByKey.get(dedupKey) || 0;
                    const ttl = ticketKey ? TICKET_DEDUP_TTL_MS : 650;
                    if (!(prevShownAt > 0 && (nowMs - prevShownAt) < ttl) && window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                        const tType = execKind === 'executed' ? 'success' : (execKind === 'closed' ? 'warning' : 'info');
                        window.FyersAPI.showToast(`${title}: ${details || ''}`.trim(), tType, 4200, {
                            execKind,
                            _skipBeep: true,
                            _fromLogActivity: true,
                            groupKey: tktM ? `trade:${tktM[1]}` : undefined,
                            replaceMessage: Boolean(tktM),
                        });
                    }
                }
                return res;
            };
        }
        window.TVDraftOrderModes.playOrderBeep = playOrderBeep;
    }

    function isNettingPosition(ui, pos) {
        if (!pos) return false;
        const pMode = String(pos.executionMode || '').toLowerCase();
        if (pMode === 'fyers' || pMode === 'hybrid') return true;
        const brokerKey = window.TradingEngine ? window.TradingEngine.getActiveBrokerKey(pos.symbol || (ui && ui.currentSymbol)) : 'paper';
        if (brokerKey === 'paper' && window.PaperTrading && typeof window.PaperTrading.getExecutionMode === 'function') {
            const accMode = window.PaperTrading.getExecutionMode(pos.account_id);
            return accMode === 'fyers' || accMode === 'hybrid';
        }
        if (window.TradingEngine && typeof window.TradingEngine.getExecutionMode === 'function') {
            const teMode = window.TradingEngine.getExecutionMode(pos.symbol || (ui && ui.currentSymbol));
            return teMode === 'fyers' || teMode === 'hybrid';
        }
        return false;
    }

    function buildNetSplitChipHtml(ui, pending, curPos, opts) {
        if (!ui || !pending || !curPos || !opts) return '';
        const { isClosePos, isCancelOrder, isEditBoth, isDynActive, isDynLineEdit, badgeColor, textColor, pillInStyle } = opts;
        if (!isClosePos && !isCancelOrder && !isEditBoth && pending.hybridPoolCreate && pending.nextPrice > 0) {
            const sym = (curPos && curPos.symbol) || ui.currentSymbol;
            const minStep = (typeof ui._getLotStep === 'function') ? Number(ui._getLotStep(sym) || 0.01) : 0.01;
            const maxLots = Math.max(minStep, Math.round(Number(pending.hybridPoolMaxLots || pending.hybridPoolLots || (curPos && curPos.lots) || minStep) * 1e6) / 1e6);
            const curLots = Math.min(maxLots, Math.max(minStep, Math.round(Number(pending.hybridPoolLots || maxLots) * 1e6) / 1e6));
            pending.hybridPoolLots = curLots;
            const fmtQ = (v) => {
                const n = Math.round(Number(v || 0) * 1e6) / 1e6;
                return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
            };
            if (maxLots <= minStep + 1e-6) {
                return `<span style="padding:0 5px;height:18px;display:inline-flex;align-items:center;font-size:10px;font-weight:800;color:${badgeColor};">×${fmtQ(curLots)}</span>`;
            }
            return `<span id="tv-pool-qty-group" style="display:inline-flex;align-items:center;gap:0;height:18px;border:none;"><button id="tv-pool-qty-dec" type="button" title="Decrease pool qty (-${fmtQ(minStep)})" style="width:15px;height:100%;border:none;background:transparent;color:${textColor};font-weight:800;font-size:11px;padding:0;cursor:pointer;">&minus;</button><input id="tv-pool-qty" type="number" min="${minStep}" max="${maxLots}" step="${minStep}" inputmode="decimal" value="${fmtQ(curLots)}" title="Pool qty (${fmtQ(minStep)}–${fmtQ(maxLots)})" style="${pillInStyle(badgeColor, 34)}text-align:center;" /><button id="tv-pool-qty-inc" type="button" title="Increase pool qty (+${fmtQ(minStep)})" style="width:15px;height:100%;border:none;background:transparent;color:${textColor};font-weight:800;font-size:11px;padding:0;cursor:pointer;">+</button></span>`;
        }
        const isEligible = Boolean(
            !isClosePos && !isCancelOrder && !isEditBoth && !isDynActive && !isDynLineEdit &&
            !pending.clusterBundle && pending.actionType === 'modify_target' && pending.nextPrice > 0 &&
            isNettingPosition(ui, curPos)
        );
        if (!isEligible) return '';
        const minLots = (typeof ui._getLotStep === 'function') ? Number(ui._getLotStep(curPos.symbol) || 0.01) : 0.01;
        if (!(Number(curPos.lots || 0) > minLots + 1e-6)) return '';
        if (!(pending.netSplitLots > 0)) {
            const halfLots = Math.max(minLots, Number((Number(curPos.lots) / 2).toFixed(4)));
            pending.netSplitLots = typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(halfLots, curPos.symbol) : halfLots;
        }
        return `<button id="tv-net-split-toggle" type="button" class="tv-seg-btn tv-seg-mode${pending.netSplitMode ? ' is-on' : ''}" title="${pending.netSplitMode ? 'Split Leg ON: Adds partial TP/SL order without replacing full-position target' : 'Click to set a partial TP/SL leg at this price (Split Target)'}" style="cursor:pointer;color:${pending.netSplitMode ? badgeColor : textColor};display:inline-flex;align-items:center;">${pending.netSplitMode ? 'Split' : 'All'}</button>${pending.netSplitMode ? `<input id="tv-net-split-qty" type="number" min="${minLots}" max="${Number(curPos.lots)}" step="${minLots}" value="${Number(pending.netSplitLots || minLots)}" title="Partial qty to close at this ${pending.isTpEdit ? 'TP' : 'SL'}" style="${pillInStyle(badgeColor, 40)}" />` : ''}`;
    }

    function bindNetSplitControls(ui, bar, pending, curPos, syncTypedPrice) {
        if (!ui || !bar || !pending) return;
        const poolQtyIn = bar.querySelector('#tv-pool-qty');
        const poolDec = bar.querySelector('#tv-pool-qty-dec');
        const poolInc = bar.querySelector('#tv-pool-qty-inc');
        if (pending.hybridPoolCreate && (poolQtyIn || poolDec || poolInc)) {
            const sym = (curPos && curPos.symbol) || ui.currentSymbol;
            const minStep = (typeof ui._getLotStep === 'function') ? Number(ui._getLotStep(sym) || 0.01) : 0.01;
            const maxLots = Math.max(minStep, Math.round(Number(pending.hybridPoolMaxLots || pending.hybridPoolLots || (curPos && curPos.lots) || minStep) * 1e6) / 1e6);
            const fmtQ = (v) => {
                const n = Math.round(Number(v || 0) * 1e6) / 1e6;
                return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
            };
            const applyPoolLots = (rawVal, updateInput) => {
                if (typeof syncTypedPrice === 'function') syncTypedPrice();
                const snapped = typeof ui._snapLotsToSpec === 'function' ? Number(ui._snapLotsToSpec(rawVal, sym) || 0) : Number(rawVal || 0);
                const next = Math.min(maxLots, Math.max(minStep, Math.round((snapped > 0 ? snapped : minStep) * 1e6) / 1e6));
                pending.hybridPoolLots = next;
                pending.statusText = '';
                if (updateInput && poolQtyIn) poolQtyIn.value = fmtQ(next);
                if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            };
            if (poolDec) {
                poolDec.onclick = () => {
                    const cur = Number(poolQtyIn ? poolQtyIn.value : pending.hybridPoolLots) || maxLots;
                    applyPoolLots(cur - minStep, true);
                };
            }
            if (poolInc) {
                poolInc.onclick = () => {
                    const cur = Number(poolQtyIn ? poolQtyIn.value : pending.hybridPoolLots) || minStep;
                    applyPoolLots(cur + minStep, true);
                };
            }
            if (poolQtyIn) {
                poolQtyIn.oninput = () => {
                    const qv = Number(poolQtyIn.value || 0);
                    if (Number.isFinite(qv) && qv > 0) applyPoolLots(qv, false);
                };
                poolQtyIn.onkeydown = (ev) => {
                    if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); ui._confirmPendingTarget(); }
                    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); ui._dismissTargetConfirmBar({ revert: true }); }
                };
            }
        }
        const btnSplit = bar.querySelector('#tv-net-split-toggle');
        if (btnSplit) {
            btnSplit.onclick = () => {
                if (typeof syncTypedPrice === 'function') syncTypedPrice();
                pending.netSplitMode = !pending.netSplitMode;
                pending.statusText = '';
                ui._renderTargetConfirmBar();
            };
        }
        const splitQtyIn = bar.querySelector('#tv-net-split-qty');
        if (splitQtyIn) {
            splitQtyIn.oninput = () => {
                const qv = Number(splitQtyIn.value || 0);
                if (Number.isFinite(qv) && qv > 0) {
                    pending.netSplitLots = curPos ? Math.min(Number(curPos.lots || qv), qv) : qv;
                }
            };
            splitQtyIn.onkeydown = (ev) => {
                if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); ui._confirmPendingTarget(); }
                else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); ui._dismissTargetConfirmBar({ revert: true }); }
            };
        }
    }

    function confirmNetSplitOrder(ui, pending, curPos, isTpEdit, nextPrice) {
        if (!ui || !pending || !(nextPrice > 0) || !curPos) return null;
        if (pending.hybridPoolCreate) {
            if (!window.TradingEngine || typeof window.TradingEngine.createPoolExit !== 'function') return null;
            const role = isTpEdit ? 'tp' : 'sl';
            const sym = curPos.symbol || ui.currentSymbol;
            const sum = typeof window.TradingEngine.getExitPoolSummary === 'function'
                ? window.TradingEngine.getExitPoolSummary(sym, curPos.account_id)
                : null;
            const roleSum = sum && sum[role] ? sum[role] : null;
            const freeLots = roleSum ? Number(roleSum.remainingFreeLots || 0) : Number(curPos.lots || 0);
            if (!(freeLots > 1e-6)) {
                ui._dismissTargetConfirmBar?.({ revert: true });
                const firstEntry = roleSum && Array.isArray(roleSum.entries) && roleSum.entries[0] ? roleSum.entries[0] : null;
                if (firstEntry) {
                    window.FyersAPI?.showToast?.(`All ${role.toUpperCase()} qty allocated (${sum.totalOpenLots}). Split or adjust an existing exit.`, 'info');
                    openHybridManageMergedTarget(ui, firstEntry, null, { openSplit: true, seedSplitPrice: nextPrice });
                } else {
                    window.FyersAPI?.showToast?.(`All ${role.toUpperCase()} qty already allocated.`, 'warning');
                }
                return Promise.resolve(false);
            }
            const reqRaw = pending.hybridPoolLots != null ? Number(pending.hybridPoolLots) : freeLots;
            const reqSnapped = typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(reqRaw, sym) : reqRaw;
            const allocLots = Math.min(freeLots, Math.max(1e-6, Number(reqSnapped || freeLots)));
            const dynRule = (!isTpEdit && pending.slMode === 'dyn')
                ? {
                    trigger_price: nextPrice,
                    timeframe: pending.dynTf || ui._getDefaultDynamicSlTimeframe?.(curPos)?.timeframe || '15',
                    fallback_timeframe: ui._getActiveChartResolution?.() || '15',
                    exit_mode: pending.dynExitMode || 'market',
                    exit_preset: pending.dynExitMode === 'specific_price' ? (pending.dynExitPreset || 'last_candle_close') : 'market',
                    exit_price: (pending.dynExitMode === 'specific_price' && pending.dynExitPreset === 'custom') ? Number(pending.dynExitPrice || 0) : 0,
                    hard_sl: Number(pending.dynHardSl || 0),
                    wick_trail: pending.dynWickTrail !== false,
                    hide_sl: Boolean(pending.dynStealth || pending.hideTarget)
                }
                : null;
            pending.status = 'sending';
            pending.statusText = `Adding Pool ${role.toUpperCase()} (${allocLots})…`;
            ui._renderTargetConfirmBar();
            return Promise.resolve(window.TradingEngine.createPoolExit({
                symbol: sym,
                accountId: curPos.account_id,
                role,
                price: nextPrice,
                lots: allocLots,
                pinnedTickets: Array.isArray(pending.pinnedTickets) ? pending.pinnedTickets : [],
                dynSl: dynRule,
                hideTarget: Boolean(pending.hideTarget)
            })).then((res) => {
                if (res && res.success === false) {
                    if (res.code === 'POOL_QTY_EXCEEDED') {
                        ui._dismissTargetConfirmBar?.({ revert: true });
                        const existing = roleSum && Array.isArray(roleSum.entries) && roleSum.entries[0] ? roleSum.entries[0] : null;
                        if (existing) openHybridManageMergedTarget(ui, existing, null, { openSplit: true, seedSplitPrice: nextPrice });
                        window.FyersAPI?.showToast?.(res.error || 'Exit quantity exceeded.', 'info');
                        return false;
                    }
                    throw new Error(res.error || 'Pool exit creation failed');
                }
                ui.logActivity?.(`Pool ${role.toUpperCase()} Added`, `${allocLots} @ ${nextPrice.toFixed(pending.decimals || 2)}`);
                ui._dismissTargetConfirmBar?.({ revert: true });
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                if (res && res.mergedTarget && res.mergedTarget.id) {
                    maybePromptHybridProximityMerge(ui, { poolId: res.mergedTarget.id, role, targetPrice: nextPrice, symbol: sym });
                }
                return true;
            }).catch((err) => {
                pending.status = 'error';
                pending.statusText = String((err && err.message) || err);
                ui._renderTargetConfirmBar?.();
                return false;
            });
        }
        if (!pending.netSplitMode) return null;
        if (!window.TradingEngine || typeof window.TradingEngine.placeOrder !== 'function') return null;
        const maxLots = Number(curPos.lots || 0);
        const splitLotsRaw = Math.min(maxLots, Number(pending.netSplitLots || 0));
        const splitLots = typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(splitLotsRaw, curPos.symbol) : splitLotsRaw;
        if (!(splitLots > 0 && splitLots < maxLots - 1e-6)) return null;
        const oppSide = String(curPos.type || 'BUY').toUpperCase() === 'BUY' ? 'SELL' : 'BUY';
        const splitType = isTpEdit ? 'limit' : 'stop';
        pending.status = 'sending';
        pending.statusText = `Adding Split ${isTpEdit ? 'TP' : 'SL'} (${splitLots})…`;
        ui._renderTargetConfirmBar();
        return window.TradingEngine.placeOrder({
            symbol: curPos.symbol || ui.currentSymbol,
            accountId: curPos.account_id,
            type: oppSide,
            orderType: splitType,
            lots: splitLots,
            price: nextPrice,
            hideTp: isTpEdit && Boolean(pending.hideTarget),
            hideSl: !isTpEdit && Boolean(pending.hideTarget),
            reduceOnly: true,
            netExitRole: isTpEdit ? 'tp' : 'sl',
            netParentTicket: curPos.ticket,
            comment: `Split ${isTpEdit ? 'TP' : 'SL'} (${splitLots})`
        }).then((res) => {
            if (res && res.success === false) {
                throw new Error(res.error || 'Split target failed');
            }
            ui.logActivity(`Split ${isTpEdit ? 'TP' : 'SL'} Added`, `${splitLots} @ ${nextPrice.toFixed(pending.decimals || 2)}`);
            ui._dismissTargetConfirmBar({ revert: true });
            ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel();
        }).catch((err) => {
            pending.status = 'error';
            pending.statusText = String((err && err.message) || err);
            ui._renderTargetConfirmBar();
        });
    }

    function formatNetSplitOrderText(ui, ord, ordLike, ordPrice) {
        const netRole = ord.netExitRole;
        const ordSym = String(ord.symbol || '').split(':').pop().toUpperCase();
        const posList = Array.isArray(ui.positions) ? ui.positions : [];
        const parentPos = (ord.netParentTicket != null && posList.find(p => p && Number(p.ticket) === Number(ord.netParentTicket)))
            || posList.find(p => p && String(p.symbol || '').split(':').pop().toUpperCase() === ordSym)
            || null;
        const refPos = parentPos ? { ...parentPos, lots: Number(ord.lots || 0) } : ordLike;
        const netPnl = ui._estimatePositionPnlAtPrice(refPos, ordPrice);
        const cSym = ui._getCurrencySymbol();
        const netSign = netRole === 'tp' ? (netPnl >= 0 ? '+' : '-') : (netPnl > 0.004 ? '+' : '-');
        const isSt = Boolean(netRole === 'tp' ? ord.hide_tp : ord.hide_sl);
        return `${netRole.toUpperCase()} ${isSt ? '🥷 ' : ''}${netSign}${cSym}${Math.abs(netPnl).toFixed(2)}`;
    }

    // ======================== HYBRID 1-WAY MODE & MERGED TP/SL UI ========================
    function _getPriceToCoordFn(ui) {
        try {
            const chart = ui && ui.widget && typeof ui.widget.activeChart === 'function' ? ui.widget.activeChart() : null;
            const panes = chart && chart._chartWidget && typeof chart._chartWidget.paneWidgets === 'function'
                ? chart._chartWidget.paneWidgets() : null;
            const pw = Array.isArray(panes) ? panes[0] : null;
            const ps = pw && typeof pw.defaultPriceScale === 'function' ? pw.defaultPriceScale() : null;
            const mainSrc = chart && chart._chartWidget?.model?.()?.mainSeries?.();
            if (ps && typeof ps.priceToCoordinate === 'function' && mainSrc && typeof mainSrc.firstValue === 'function') {
                const firstVal = mainSrc.firstValue();
                if (firstVal != null) return (p) => ps.priceToCoordinate(Number(p), firstVal);
            }
        } catch (_) {}
        return null;
    }

    function syncHybridDomDirectionLocks(ui) {
        if (!ui || !window.TradingEngine) return;
        const sym = ui.currentSymbol || '';
        const isHybrid = Boolean(window.TradingEngine.isHybridMode && window.TradingEngine.isHybridMode(sym));
        const lock = isHybrid && window.TradingEngine.getHybridDirectionalLock
            ? window.TradingEngine.getHybridDirectionalLock(sym)
            : { lockedSide: null, reason: '' };
        const lockedSide = lock && lock.lockedSide ? String(lock.lockedSide).toUpperCase() : null;
        const lockReason = (lock && lock.reason) || '';
        const tradeAvail = typeof ui._getTradeAvailability === 'function' ? ui._getTradeAvailability(sym) : { enabled: true };

        const applyLockStateToDoc = (doc) => {
            if (!doc) return;
            doc.querySelectorAll('.tv-dom-action-btn[data-side], #tv-dom-btn-buy-mkt, #tv-dom-btn-sell-mkt').forEach((btn) => {
                const side = String(btn.getAttribute('data-side') || (btn.id === 'tv-dom-btn-sell-mkt' ? 'SELL' : 'BUY')).toUpperCase();
                const isSideLocked = Boolean(lockedSide && (side === lockedSide || lockedSide === 'BOTH'));
                btn.dataset.tvHybridLocked = isSideLocked ? '1' : '0';
                if (isSideLocked) {
                    btn.disabled = true;
                    btn.setAttribute('aria-disabled', 'true');
                    btn.classList.add('tv-dom-btn-disabled');
                    btn.style.opacity = '0.35';
                    btn.style.cursor = 'not-allowed';
                    btn.style.filter = 'grayscale(0.75)';
                    btn.title = lockReason;
                } else {
                    const baseDisabled = !tradeAvail.enabled;
                    btn.disabled = baseDisabled;
                    if (baseDisabled) {
                        btn.setAttribute('aria-disabled', 'true');
                        btn.classList.add('tv-dom-btn-disabled');
                        btn.style.opacity = '0.42';
                        btn.style.cursor = 'not-allowed';
                        btn.style.filter = 'grayscale(0.8)';
                    } else {
                        btn.removeAttribute('aria-disabled');
                        btn.classList.remove('tv-dom-btn-disabled');
                        btn.style.opacity = '';
                        btn.style.cursor = '';
                        btn.style.filter = '';
                        if (btn.title === lockReason || String(btn.title || '').startsWith('Hybrid 1-Way Mode:')) {
                            btn.title = '';
                        }
                    }
                }
            });
            const revBtn = doc.getElementById('tv-dom-btn-reverse');
            if (revBtn) {
                if (isHybrid) {
                    revBtn.disabled = true;
                    revBtn.style.opacity = '0.35';
                    revBtn.style.cursor = 'not-allowed';
                    revBtn.title = 'Reverse is disabled in Hybrid 1-Way Mode';
                } else {
                    const hasPos = Array.isArray(ui.positions) && ui.positions.some(p =>
                        p && String(p.symbol || '').split(':').pop().toUpperCase().trim() === String(sym || '').split(':').pop().toUpperCase().trim()
                    );
                    revBtn.disabled = !hasPos;
                    revBtn.style.opacity = hasPos ? '1' : '0.5';
                    revBtn.style.cursor = hasPos ? 'pointer' : 'not-allowed';
                }
            }
        };

        try {
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe');
            const iframeDoc = iframe && (iframe.contentDocument || iframe.contentWindow?.document);
            if (iframeDoc) applyLockStateToDoc(iframeDoc);
        } catch (_) {}
        applyLockStateToDoc(document);
    }

    function findHybridProximityMergeCandidates(ui, { ticket = null, poolId = null, role, targetPrice, symbol } = {}) {
        if (!ui || !window.TradingEngine || !window.TradingEngine.isHybridMode || !window.TradingEngine.isHybridMode(symbol)) return null;
        const cleanRole = String(role || '').toLowerCase();
        if (cleanRole !== 'tp' && cleanRole !== 'sl') return null;
        const refPx = Number(targetPrice || 0);
        if (!(refPx > 0)) return null;
        const cleanSymName = (s) => String(s || '').split(':').pop().toUpperCase().trim();
        const cSym = cleanSymName(symbol || ui.currentSymbol);
        const symPos = (Array.isArray(ui.positions) ? ui.positions : []).filter(p => p && cleanSymName(p.symbol) === cSym && Number(p.lots || 0) > 1e-6);
        if (symPos.length === 0) return null;

        const priceToY = _getPriceToCoordFn(ui);
        const refY = priceToY ? priceToY(refPx) : null;
        const isNear = (px) => {
            if (!(px > 0)) return false;
            const relDiff = Math.abs(px - refPx) / refPx;
            if (relDiff <= 0.0015) return true; // <= 0.15%
            if (priceToY && Number.isFinite(refY)) {
                const y2 = priceToY(px);
                if (Number.isFinite(y2) && Math.abs(y2 - refY) <= 14) return true;
            }
            return false;
        };

        const refSide = (() => {
            const rp = ticket != null ? symPos.find(p => String(p.ticket) === String(ticket)) : null;
            return rp ? String(rp.type || 'BUY').toUpperCase() : String(symPos[0].type || 'BUY').toUpperCase();
        })();
        const existingMts = typeof window.TradingEngine.getMergedTargets === 'function'
            ? (window.TradingEngine.getMergedTargets(cSym) || []).filter(m => m && m.role === cleanRole)
            : [];
        const mtByTicket = new Map();
        for (const mt of existingMts) {
            if (mt.isPoolExit) continue;
            for (const t of (mt.tickets || [])) mtByTicket.set(String(t), mt);
        }

        const matchedPoolIds = new Set();
        const matchedTickets = new Set();
        const candidates = [];
        let matchedExistingMtId = null;
        let hasPoolCandidates = Boolean(poolId);

        const trigMt = poolId ? existingMts.find(m => String(m.id) === String(poolId)) : null;
        if (trigMt) {
            hasPoolCandidates = true;
            matchedPoolIds.add(String(trigMt.id));
            candidates.push({
                isPool: Boolean(trigMt.isPoolExit),
                poolId: trigMt.id,
                ticket: trigMt.id,
                label: trigMt.isPoolExit ? `POOL · ${trigMt.lots}` : `MT ×${(trigMt.tickets || []).length}`,
                lots: Number(trigMt.lots || 0),
                openPrice: 0,
                targetPrice: refPx,
                dynSl: cleanRole === 'sl' ? (trigMt.dynSl || null) : null,
                isTriggerTicket: true
            });
        } else if (ticket != null) {
            const refPos = symPos.find(p => String(p.ticket) === String(ticket));
            if (refPos) {
                const refDyn = cleanRole === 'sl' && typeof ui._getDynamicSlRuleForPos === 'function' ? ui._getDynamicSlRuleForPos(refPos) : null;
                matchedTickets.add(String(refPos.ticket));
                candidates.push({
                    pos: refPos,
                    isPool: false,
                    ticket: refPos.ticket,
                    label: `#${refPos.ticket}`,
                    lots: Number(refPos.lots || 0),
                    openPrice: Number(refPos.open_price || 0),
                    targetPrice: refPx,
                    dynSl: refDyn || null,
                    isTriggerTicket: true
                });
            }
        }

        for (const mt of existingMts) {
            if (matchedPoolIds.has(String(mt.id))) continue;
            if (!mt.isPoolExit && ticket != null && (mt.tickets || []).some(t => String(t) === String(ticket))) continue;
            const mtPx = Number(mt.price || 0);
            if (!(mtPx > 0) || !isNear(mtPx)) continue;
            hasPoolCandidates = hasPoolCandidates || Boolean(mt.isPoolExit);
            if (!mt.isPoolExit && !matchedExistingMtId) matchedExistingMtId = mt.id;
            matchedPoolIds.add(String(mt.id));
            if (!mt.isPoolExit) {
                for (const p of symPos) {
                    if (!(mt.tickets || []).some(t => String(t) === String(p.ticket))) continue;
                    matchedTickets.add(String(p.ticket));
                }
            }
            candidates.push({
                isPool: true,
                poolId: mt.id,
                ticket: mt.id,
                label: mt.isPoolExit ? `POOL · ${mt.lots}` : `MT ×${(mt.tickets || []).length}`,
                lots: Number(mt.lots || 0),
                openPrice: 0,
                targetPrice: mtPx,
                dynSl: cleanRole === 'sl' ? (mt.dynSl || null) : null,
                isTriggerTicket: false
            });
        }

        for (const p of symPos) {
            if (ticket != null && String(p.ticket) === String(ticket)) continue;
            if (String(p.type || '').toUpperCase() !== refSide) continue;
            if (matchedTickets.has(String(p.ticket))) continue;
            const existingMt = mtByTicket.get(String(p.ticket));
            if (existingMt && matchedPoolIds.has(String(existingMt.id))) continue;
            const pTarget = existingMt
                ? Number(existingMt.price || 0)
                : (typeof ui._getEffectiveTargetPrice === 'function'
                    ? ui._getEffectiveTargetPrice(p, cleanRole)
                    : Number(cleanRole === 'tp' ? (p.tp || 0) : (p.sl || 0)));
            if (!(pTarget > 0) || !isNear(pTarget)) continue;
            if (existingMt && !matchedExistingMtId) matchedExistingMtId = existingMt.id;
            const pDyn = cleanRole === 'sl' ? (existingMt?.dynSl || (typeof ui._getDynamicSlRuleForPos === 'function' ? ui._getDynamicSlRuleForPos(p) : null)) : null;
            matchedTickets.add(String(p.ticket));
            candidates.push({
                pos: p,
                isPool: false,
                ticket: p.ticket,
                label: `#${p.ticket}`,
                lots: Number(p.lots || 0),
                openPrice: Number(p.open_price || 0),
                targetPrice: pTarget,
                dynSl: pDyn || null,
                isTriggerTicket: false
            });
        }

        if (candidates.length < 2) return null;
        return _buildHybridMergePayload(ui, {
            role: cleanRole,
            side: refSide,
            symbol: cSym,
            candidates,
            existingMtId: hasPoolCandidates ? null : matchedExistingMtId,
            hasPoolCandidates
        });
    }

    function _buildHybridMergePayload(ui, { role, side, symbol, candidates, existingMtId = null, hasPoolCandidates = false }) {
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(symbol) : 2;
        const roundPx = (px) => (typeof ui._roundTargetPrice === 'function' && px > 0)
            ? ui._roundTargetPrice(px, symbol)
            : Number(Number(px || 0).toFixed(dec));
        let sumLots = 0;
        let sumWeighted = 0;
        const uniquePrices = [];
        const seenPx = new Set();
        const dynRules = [];
        const dynSigs = new Set();
        for (const c of candidates) {
            const w = Math.max(1e-6, Number(c.lots || 0));
            const px = Number(c.targetPrice || 0);
            if (!(px > 0)) continue;
            sumLots += w;
            sumWeighted += w * px;
            const pxKey = roundPx(px).toFixed(dec);
            if (!seenPx.has(pxKey)) {
                seenPx.add(pxKey);
                uniquePrices.push({ ticket: c.label || `#${c.ticket}`, price: roundPx(px) });
            }
            if (role === 'sl' && c.dynSl && Number(c.dynSl.trigger_price || 0) > 0) {
                const dSig = `${Number(c.dynSl.trigger_price || 0)}:${String(c.dynSl.timeframe || '')}:${String(c.dynSl.exit_mode || '')}`;
                if (!dynSigs.has(dSig)) {
                    dynSigs.add(dSig);
                    dynRules.push(c.dynSl);
                }
            }
        }
        const weightedAvgPrice = sumLots > 0 ? roundPx(sumWeighted / sumLots) : roundPx(candidates[0]?.targetPrice || 0);
        let feeLabel = `${candidates.length} exits → 1 exit order`;
        try {
            const acc = window.PaperTrading && window.PaperTrading.getAccountById ? window.PaperTrading.getAccountById() : null;
            const feeMode = String(acc?.feeMode || '');
            if (feeMode === 'fyers_standard' || feeMode === 'fyers_prime') {
                const brokCap = feeMode === 'fyers_prime' ? 15 : 20;
                const savedTotal = Math.round((candidates.length - 1) * brokCap * 1.18 * 100) / 100;
                feeLabel = `Save ~₹${savedTotal.toFixed(2)} exit brokerage+GST`;
            }
        } catch (_) {}
        return {
            role,
            side,
            symbol,
            decimals: dec,
            candidates,
            existingMtId,
            hasPoolCandidates,
            dynRules,
            hasDynSl: dynRules.length > 0,
            weightedAvgPrice,
            uniquePrices,
            feeLabel
        };
    }

    function hideHybridMergePopover(ui, opts = {}) {
        const pop = document.getElementById('tv-hybrid-merge-popover') || document.getElementById('tv-hybrid-merge-modal');
        if (pop) {
            pop._tvManageMode = false;
            pop._tvPoolAddMode = false;
            pop._tvPoolAddMtId = null;
            pop._tvExplicitOpen = false;
            pop._tvFromClusterKey = null;
            pop._tvKeepClusterPicker = false;
            pop._tvReturnLabel = null;
            pop._tvClusterRect = null;
            pop.remove();
        }
        if (ui) {
            ui._isPointerInHybridMergePopover = false;
            ui._activeHybridMergeMtId = null;
            if (!opts || !opts.preserveClusterReturn) {
                ui._returnClusterSnapshot = null;
            }
            if (ui._hybridHoverExitTimer) {
                clearTimeout(ui._hybridHoverExitTimer);
                ui._hybridHoverExitTimer = null;
            }
        }
        if (window._tvHybridPopDismissBound) {
            const b = window._tvHybridPopDismissBound;
            try { document.removeEventListener('mousedown', b.down, true); } catch (_) {}
            try { document.removeEventListener('touchstart', b.down, true); } catch (_) {}
            try { document.removeEventListener('keydown', b.key, true); } catch (_) {}
            if (b.ifDoc) {
                try { b.ifDoc.removeEventListener('mousedown', b.ifDown, true); } catch (_) {}
                try { b.ifDoc.removeEventListener('touchstart', b.ifDown, true); } catch (_) {}
                try { b.ifDoc.removeEventListener('keydown', b.key, true); } catch (_) {}
            }
            window._tvHybridPopDismissBound = null;
        }
    }

    function _getViewportRectForAdapter(ui, ad) {
        if (!ui || !ad || typeof ui._getLineCanvasHitMetrics !== 'function') return null;
        const m = ui._getLineCanvasHitMetrics(ad);
        const c = m && m.cache;
        if (!c || !Number.isFinite(c.left) || !Number.isFinite(c.right) || c.right <= c.left) return null;
        const docRef = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
        const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function')
            ? ui._getMainChartPaneCanvas(docRef)
            : (docRef ? docRef.querySelector('canvas') : null);
        const cvRect = cv0 && typeof cv0.getBoundingClientRect === 'function' ? cv0.getBoundingClientRect() : null;
        const iframeEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
        const ifRect = iframeEl && typeof iframeEl.getBoundingClientRect === 'function' ? iframeEl.getBoundingClientRect() : { left: 0, top: 0 };
        if (!cvRect) return null;
        const ox = ifRect.left + cvRect.left;
        const oy = ifRect.top + cvRect.top;
        return {
            left: ox + c.left,
            right: ox + c.right,
            top: oy + c.top,
            bottom: oy + (Number.isFinite(c.bottom) ? c.bottom : (c.top + 22)),
            isLeft: Boolean(ad._tvBaseLineLoc && ad._tvBaseLineLoc.isLeft)
        };
    }

    function _resolveHybridPopoverAnchorRect(ui, rawInput) {
        if (rawInput && rawInput.anchorRect && Number.isFinite(rawInput.anchorRect.left)) return rawInput.anchorRect;
        if (!ui) return null;
        const mtId = rawInput && (rawInput.manageMt?.id || rawInput.existingMtId);
        if (mtId && ui._mergedTargetLines) {
            const mtData = ui._mergedTargetLines.get(`mt_${mtId}`);
            const r = _getViewportRectForAdapter(ui, mtData && (mtData.tpLine || mtData.slLine));
            if (r) return r;
        }
        const candList = Array.isArray(rawInput?.candidates) ? rawInput.candidates : [];
        const prefCand = candList.find(c => c && c.isTriggerTicket) || candList[0];
        if (prefCand && typeof ui._getAllChartGroupEntries === 'function') {
            const found = ui._getAllChartGroupEntries().find(([t, d]) => d && !d.destroyed && String(t) === String(prefCand.ticket));
            const ent = found && found[1];
            const ad = ent && (rawInput?.role === 'tp' ? ent.tpLine : (rawInput?.role === 'sl' ? ent.slLine : null)) || (ent && (ent.posLine || ent.line));
            const r = _getViewportRectForAdapter(ui, ad);
            if (r) return r;
        }
        const bar = document.getElementById('tv-target-confirm-bar');
        if (bar && bar.style.display !== 'none') {
            const br = bar.getBoundingClientRect();
            if (br && br.width > 0) return { left: br.left, right: br.right, top: br.top, bottom: br.bottom, isLeft: false };
        }
        const cp = document.getElementById('tv-cluster-picker');
        if (cp && cp.style.display !== 'none') {
            const cr = cp.getBoundingClientRect();
            if (cr && cr.width > 0) return { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, isLeft: false };
        }
        return null;
    }

    function _getReplayToolbarAvoidRect() {
        try {
            const rb = typeof document !== 'undefined' ? document.getElementById('tv-bar-replay-toolbar') : null;
            if (!rb || (rb.style && rb.style.display === 'none')) return null;
            const r = rb.getBoundingClientRect ? rb.getBoundingClientRect() : null;
            if (r && r.width > 0 && r.height > 0 && r.top > 0) {
                return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
            }
        } catch (_) {}
        return null;
    }

    function _collectHybridAvoidRects(ui, skipMtId = null) {
        const rects = [];
        const rbRect = _getReplayToolbarAvoidRect();
        if (rbRect) rects.push(rbRect);
        if (!ui || typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') return rects;
        const docRef = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
        const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function')
            ? ui._getMainChartPaneCanvas(docRef)
            : (docRef ? docRef.querySelector('canvas') : null);
        const cvR = cv0 && typeof cv0.getBoundingClientRect === 'function' ? cv0.getBoundingClientRect() : null;
        const iframeEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
        const ifR = iframeEl && typeof iframeEl.getBoundingClientRect === 'function' ? iframeEl.getBoundingClientRect() : { left: 0, top: 0 };
        if (!cvR) return rects;
        const ox = ifR.left + cvR.left;
        const oy = ifR.top + cvR.top;
        for (const [t, d] of ui._getAllChartGroupEntries()) {
            if (!d || d.destroyed) continue;
            if (skipMtId != null && String(t) === `mt_${skipMtId}`) continue;
            for (const ad of [d.posLine, d.line, d.tpLine, d.slLine, d.dynSlLine]) {
                if (!ad || ad._tvClusterHiddenPeer || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                const hm = ui._getLineCanvasHitMetrics(ad);
                const c = hm && hm.cache;
                if (!c || !Number.isFinite(c.left) || !Number.isFinite(c.right) || c.right <= c.left) continue;
                rects.push({ left: ox + c.left, right: ox + c.right, top: oy + c.top, bottom: oy + (Number.isFinite(c.bottom) ? c.bottom : (c.top + 22)) });
            }
        }
        return rects;
    }

    function _getMobileKeyboardInset() {
        try {
            const vv = typeof window !== 'undefined' ? window.visualViewport : null;
            const vh = window.innerHeight || 800;
            if (!vv) return 0;
            return Math.max(0, Math.round(vh - (vv.offsetTop + vv.height)));
        } catch (_) {
            return 0;
        }
    }

    function _buildQuickQtyValues(stepVal, maxVal, includeMax = true) {
        const step = Number(stepVal) > 1e-6 ? Number(stepVal) : 1;
        const max = Math.round(Number(maxVal || 0) * 1e6) / 1e6;
        if (!(max > 1e-6)) return [];
        const snap = (v) => {
            const k = Math.max(1, Math.round(v / step));
            return Math.min(max, Math.round(k * step * 1e6) / 1e6);
        };
        const out = [];
        const pushUnique = (v) => {
            const r = Math.round(Number(v || 0) * 1e6) / 1e6;
            if (r > 1e-6 && r <= max + 1e-6 && !out.some(x => Math.abs(x - r) < 1e-6)) out.push(r);
        };
        pushUnique(snap(step));
        if (max >= step * 2 - 1e-6) pushUnique(snap(step * 2));
        if (max >= step * 3 - 1e-6) pushUnique(snap(max / 2));
        if (max >= step * 5 - 1e-6 && out.length < 3) pushUnique(snap(max * 0.75));
        if (includeMax) pushUnique(max);
        return out.sort((a, b) => a - b).slice(0, 4);
    }

    function _positionHybridPopover(pop, anchorRect, avoidRects = null, opts = {}) {
        if (!pop) return;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const kbInset = _getMobileKeyboardInset();
        const rbRect = _getReplayToolbarAvoidRect();
        const effMaxBot = (l, w) => {
            const base = kbInset > 60 ? Math.max(120, vh - kbInset - 8) : (vh - 12);
            if (!rbRect) return base;
            const hOver = (l + w > rbRect.left - 8) && (l < rbRect.right + 8);
            return hOver ? Math.min(base, Math.max(80, Math.round(rbRect.top - 8))) : base;
        };
        const pr = pop.getBoundingClientRect();
        const pw = (pr && pr.width > 0) ? Math.round(pr.width) : (pop.offsetWidth || 260);
        const ph = (pr && pr.height > 0) ? Math.round(pr.height) : (pop.offsetHeight || 150);
        const cr = (opts && opts.keepClusterPicker && opts.clusterRect && Number.isFinite(opts.clusterRect.left))
            ? opts.clusterRect
            : null;
        const isCoarseMob = Boolean(typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
        const isNarrowMob = vw <= 680 && !cr && (isCoarseMob || kbInset > 60 || !(anchorRect && Number.isFinite(anchorRect.left)));
        if (isNarrowMob) {
            const left = Math.max(6, Math.round((vw - pw) / 2));
            const maxBotMob = effMaxBot(left, pw);
            const botMargin = kbInset > 60 ? 0 : (rbRect ? 0 : 44);
            const top = Math.max(44, Math.round(maxBotMob - ph - botMargin));
            pop.style.left = `${left}px`;
            pop.style.top = `${top}px`;
            return { crOverlap: 0 };
        }
        if (anchorRect && Number.isFinite(anchorRect.left)) {
            const clampL = (l) => Math.max(8, Math.min(vw - pw - 8, Math.round(l)));
            const clampT = (t, l = 8) => Math.max(8, Math.min(effMaxBot(l, pw) - ph, Math.round(t)));
            const cands = [];
            if (cr) {
                const cBelow = Math.round(cr.bottom);
                const hPrefLeft = clampL(anchorRect.isLeft ? cr.left : (cr.right - pw));
                if (cBelow + ph <= effMaxBot(hPrefLeft, pw)) {
                    pop.style.left = `${hPrefLeft}px`;
                    pop.style.top = `${cBelow}px`;
                    return { crOverlap: 0 };
                }
                const swapTop = clampT(anchorRect.top - 40, hPrefLeft);
                pop.style.left = `${hPrefLeft}px`;
                pop.style.top = `${swapTop}px`;
                const ix = Math.max(0, Math.min(hPrefLeft + pw, cr.right) - Math.max(hPrefLeft, cr.left));
                const iy = Math.max(0, Math.min(swapTop + ph, cr.bottom) - Math.max(swapTop, cr.top));
                return { crOverlap: Math.max(1, ix * iy) };
            } else {
                const prefLeft = clampL(anchorRect.isLeft ? anchorRect.left : (anchorRect.right - pw));
                const maxBotPref = effMaxBot(prefLeft, pw);
                const belowTop = Math.round(anchorRect.bottom + 6);
                const aboveTop = Math.round(anchorRect.top - ph - 6);
                const sideLeft = Math.round(anchorRect.left - pw - 6);
                const sideRight = Math.round(anchorRect.right + 6);
                if (belowTop + ph <= maxBotPref) cands.push({ left: prefLeft, top: belowTop, prio: 0 });
                if (aboveTop >= 8) cands.push({ left: prefLeft, top: aboveTop, prio: 1 });
                if (sideLeft >= 8) cands.push({ left: sideLeft, top: clampT(anchorRect.top - 4, sideLeft), prio: 2 });
                if (sideRight + pw <= vw - 8) cands.push({ left: sideRight, top: clampT(anchorRect.top - 4, sideRight), prio: 3 });
                if (!cands.length) {
                    const spaceBelow = maxBotPref - anchorRect.bottom;
                    const spaceAbove = anchorRect.top - 8;
                    cands.push({ left: prefLeft, top: clampT(spaceBelow >= spaceAbove ? belowTop : aboveTop, prefLeft), prio: 4 });
                }
            }
            const obs = Array.isArray(avoidRects) ? [...avoidRects] : [];
            if (rbRect && !obs.some(o => Math.abs(o.left - rbRect.left) < 2 && Math.abs(o.top - rbRect.top) < 2)) obs.push(rbRect);
            if (cr) obs.push(cr);
            const overlapArea = (cand) => {
                let area = 0;
                for (const r of obs) {
                    const pad = r === cr ? 0 : 4;
                    const ix = Math.max(0, Math.min(cand.left + pw + pad, r.right + pad) - Math.max(cand.left - pad, r.left - pad));
                    const iy = Math.max(0, Math.min(cand.top + ph + pad, r.bottom + pad) - Math.max(cand.top - pad, r.top - pad));
                    area += ix * iy;
                }
                return area;
            };
            cands.sort((a, b) => {
                const oa = overlapArea(a);
                const ob = overlapArea(b);
                if (oa !== ob) return oa - ob;
                return a.prio - b.prio;
            });
            const chosen = cands[0];
            pop.style.left = `${chosen.left}px`;
            pop.style.top = `${chosen.top}px`;
            let crOverlap = 0;
            if (cr) {
                const ix = Math.max(0, Math.min(chosen.left + pw, cr.right) - Math.max(chosen.left, cr.left));
                const iy = Math.max(0, Math.min(chosen.top + ph, cr.bottom) - Math.max(chosen.top, cr.top));
                if (ix > 1 && iy > 1) crOverlap = ix * iy;
            }
            return { crOverlap };
        } else {
            const left = Math.max(8, Math.round((vw - pw) / 2));
            const top = Math.max(8, vh - ph - 64);
            pop.style.left = `${left}px`;
            pop.style.top = `${top}px`;
            return { crOverlap: 0 };
        }
    }

    function _installHybridPopoverGlobalGuards(ui, pop) {
        if (window._tvHybridPopDismissBound) {
            const b = window._tvHybridPopDismissBound;
            try { document.removeEventListener('mousedown', b.down, true); } catch (_) {}
            try { document.removeEventListener('touchstart', b.down, true); } catch (_) {}
            try { document.removeEventListener('keydown', b.key, true); } catch (_) {}
            if (b.ifDoc) {
                try { b.ifDoc.removeEventListener('mousedown', b.ifDown, true); } catch (_) {}
                try { b.ifDoc.removeEventListener('touchstart', b.ifDown, true); } catch (_) {}
                try { b.ifDoc.removeEventListener('keydown', b.key, true); } catch (_) {}
            }
        }
        const onDown = (ev) => {
            const tgt = ev && ev.target;
            if (tgt && tgt.closest && tgt.closest('#tv-hybrid-merge-popover, #tv-cp-merge, #tv-target-confirm-bar, #tv-target-confirm-actions')) return;
            if (pop && pop._tvKeepClusterPicker && tgt && tgt.closest && tgt.closest('#tv-cluster-picker')) return;
            hideHybridMergePopover(ui);
        };
        const ifDown = (ev) => {
            if (pop && (pop._tvPoolAddMode || pop._tvExplicitOpen) && window.TVHoverPriceScale && typeof window.TVHoverPriceScale.findCardChipHit === 'function') {
                const chip = window.TVHoverPriceScale.findCardChipHit(ui, ev);
                if (chip && (chip.field === 'pool_add' || chip.field === 'pool_manage') && String(chip.mtId || '') === String(ui?._activeHybridMergeMtId || '')) return;
            }
            hideHybridMergePopover(ui);
        };
        const onKey = (ev) => {
            if (ev && ev.key === 'Escape') hideHybridMergePopover(ui);
        };
        const ifDoc = (ui && typeof ui._resolveIframeDoc === 'function') ? ui._resolveIframeDoc() : null;
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('touchstart', onDown, { passive: true, capture: true });
        document.addEventListener('keydown', onKey, true);
        if (ifDoc && typeof ifDoc.addEventListener === 'function') {
            ifDoc.addEventListener('mousedown', ifDown, true);
            ifDoc.addEventListener('touchstart', ifDown, { passive: true, capture: true });
            ifDoc.addEventListener('keydown', onKey, true);
        }
        window._tvHybridPopDismissBound = { down: onDown, ifDown, key: onKey, ifDoc };

        pop.onmouseenter = () => {
            if (ui) {
                ui._isPointerInHybridMergePopover = true;
                if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                if (ui._poolCloseHoverTimer) { clearTimeout(ui._poolCloseHoverTimer); ui._poolCloseHoverTimer = null; }
                if (ui._poolRowHoverDwellTimer) { clearTimeout(ui._poolRowHoverDwellTimer); ui._poolRowHoverDwellTimer = null; }
            }
        };
        pop.onfocusin = () => {
            pop._tvExplicitOpen = true;
            if (ui && ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
            if (ui && ui._poolCloseHoverTimer) { clearTimeout(ui._poolCloseHoverTimer); ui._poolCloseHoverTimer = null; }
        };
        pop.onmouseleave = (ev) => {
            if (ui) ui._isPointerInHybridMergePopover = false;
            const rel = ev && ev.relatedTarget;
            if (rel && rel.closest && rel.closest('#tv-hybrid-merge-popover, #tv-cluster-picker')) return;
            if (pop._tvManageMode && !pop._tvPoolAddMode && !pop._tvExplicitOpen && ui && !ui._pendingTargetConfirm && !ui._isDraggingTargetLine) {
                if (ui._hybridHoverExitTimer) clearTimeout(ui._hybridHoverExitTimer);
                ui._hybridHoverExitTimer = setTimeout(() => {
                    ui._hybridHoverExitTimer = null;
                    if (ui._isPointerInHybridMergePopover || ui._isPointerInClusterPicker) return;
                    if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.shouldKeepHoverAlive === 'function' && window.TVHoverPriceScale.shouldKeepHoverAlive(ui)) return;
                    if (pop._tvManageMode && !pop._tvPoolAddMode && !pop._tvExplicitOpen && ui._activeHybridMergeMtId && !ui._hoveredOrderTicket) {
                        hideHybridMergePopover(ui, { preserveClusterReturn: Boolean(ui._hoveredClusterKey) });
                    }
                }, 320);
            }
        };
        pop.onmousedown = (ev) => {
            pop._tvExplicitOpen = true;
            if (ui && ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
            if (ui && ui._poolCloseHoverTimer) { clearTimeout(ui._poolCloseHoverTimer); ui._poolCloseHoverTimer = null; }
            if (ev) ev.stopPropagation();
        };
    }

    function repositionHybridPopover(ui) {
        const pop = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
        if (!pop || pop.style.display === 'none') return;
        const mtId = ui && ui._activeHybridMergeMtId ? ui._activeHybridMergeMtId : null;
        _positionHybridPopover(pop, pop._tvLastAnchorRect || null, _collectHybridAvoidRects(ui, mtId), {
            keepClusterPicker: Boolean(pop._tvKeepClusterPicker),
            clusterRect: pop._tvClusterRect || null
        });
    }

    function openPoolAddQtyPopover(ui, rawMt) {
        if (!ui || !rawMt) return false;
        const cSym = String(rawMt.symbol || ui.currentSymbol || '').split(':').pop().toUpperCase().trim();
        const latestMts = (window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function')
            ? (window.TradingEngine.getMergedTargets(cSym) || [])
            : [];
        const mt = latestMts.find(m => m && String(m.id) === String(rawMt.id)) || rawMt;
        const mtEntry = (ui._mergedTargetLines && ui._mergedTargetLines.get(`mt_${mt.id}`)) || null;
        const ad = (mtEntry && (mt.role === 'tp' ? mtEntry.tpLine : mtEntry.slLine)) || null;
        if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.openInlinePoolAddConfirm === 'function') {
            return window.TVHoverPriceScale.openInlinePoolAddConfirm(ui, mt, ad, mtEntry);
        }
        return false;
    }

    function openHybridManageMergedTarget(ui, rawMt, anchorRect = null, opts = {}) {
        if (!ui || !rawMt) return;
        const cSym = String(rawMt.symbol || ui.currentSymbol || '').split(':').pop().toUpperCase().trim();
        const latestMts = (window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function')
            ? (window.TradingEngine.getMergedTargets(cSym) || [])
            : [];
        const mt = latestMts.find(m => m && String(m.id) === String(rawMt.id)) || rawMt;
        if (!mt || !(Number(mt.lots || 0) > 1e-6 || (Array.isArray(mt.tickets) && mt.tickets.length > 0))) {
            hideHybridMergePopover(ui);
            return;
        }
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const cardBg = isDark ? '#1e222d' : '#ffffff';
        const wrapBg = isDark ? 'rgba(22,26,35,0.97)' : 'rgba(255,255,255,0.98)';
        const text = isDark ? '#d1d4dc' : '#131722';
        const muted = isDark ? '#787b86' : '#64748b';
        const hair = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(19,23,34,0.10)';
        const role = mt.role === 'sl' ? 'sl' : 'tp';
        const roleCol = role === 'tp' ? '#089981' : '#f97316';
        const roleTag = role.toUpperCase();
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(mt.symbol) : 2;
        const roundPx = (px) => (typeof ui._roundTargetPrice === 'function' && px > 0)
            ? ui._roundTargetPrice(px, mt.symbol)
            : Number(Number(px || 0).toFixed(dec));
        const snapLots = (v) => (typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(v, mt.symbol) : Math.max(0.01, Math.round(Number(v || 0) * 1e6) / 1e6));
        const poolSummary = (window.TradingEngine && typeof window.TradingEngine.getExitPoolSummary === 'function')
            ? window.TradingEngine.getExitPoolSummary(cSym)
            : null;
        const freeLots = poolSummary && poolSummary[role] ? Math.max(0, Number(poolSummary[role].remainingFreeLots || 0)) : 0;
        const maxEditLots = Math.round((Number(mt.lots || 0) + freeLots) * 1e6) / 1e6;
        const symPos = (Array.isArray(ui.positions) ? ui.positions : []).filter(p => {
            if (!p || Number(p.lots || 0) <= 1e-6) return false;
            return String(p.symbol || '').split(':').pop().toUpperCase().trim() === cSym;
        }).sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        const totalOpenLots = Math.round(symPos.reduce((s, p) => s + Number(p.lots || 0), 0) * 1e6) / 1e6;
        const isPartialPool = Boolean(symPos.length > 1 && Number(mt.lots || 0) < totalOpenLots - 1e-6);

        const allocMap = new Map((Array.isArray(mt.allocations) ? mt.allocations : []).map(a => [String(a.ticket), Number(a.lots || 0)]));
        const pinnedSet = new Set((Array.isArray(mt.pinnedTickets) ? mt.pinnedTickets : []).map(String));
        const isPoolMode = Boolean(mt.isPoolExit);
        const mergedSet = new Set((mt.tickets || []).map(String));
        const otherRoleMts = latestMts.filter(m => m && m.role === role && String(m.id) !== String(mt.id));
        const attachable = isPoolMode ? [] : symPos.filter(p => {
            if (mergedSet.has(String(p.ticket))) return false;
            if (mt.side && String(p.type || '').toUpperCase() !== String(mt.side).toUpperCase()) return false;
            return !otherRoleMts.some(m => !m.isPoolExit && (m.tickets || []).some(t => String(t) === String(p.ticket)));
        });

        let pop = document.getElementById('tv-hybrid-merge-popover');
        const oldModal = document.getElementById('tv-hybrid-merge-modal');
        if (oldModal) oldModal.remove();
        if (!pop) {
            pop = document.createElement('div');
            pop.id = 'tv-hybrid-merge-popover';
            pop.setAttribute('role', 'region');
            pop.setAttribute('aria-label', 'Manage pool exit');
            document.body.appendChild(pop);
        }
        pop._tvManageMode = true;
        pop._tvPoolAddMode = false;
        pop._tvPoolAddMtId = null;
        pop._tvExplicitOpen = Boolean(opts && opts.explicit !== false);
        pop._tvKeepClusterPicker = Boolean(opts && opts.keepClusterPicker);
        pop._tvFromClusterKey = (opts && opts.fromClusterKey) ? String(opts.fromClusterKey) : null;
        pop._tvReturnLabel = (opts && opts.returnLabel) ? String(opts.returnLabel) : (ui._returnClusterSnapshot && ui._returnClusterSnapshot.label ? String(ui._returnClusterSnapshot.label) : null);
        pop._tvClusterRect = (opts && opts.clusterRect) || null;
        ui._activeHybridMergeMtId = String(mt.id);
        const cpEl = document.getElementById('tv-cluster-picker');
        if (!pop._tvKeepClusterPicker && cpEl && cpEl.style.display !== 'none') cpEl.style.display = 'none';
        const showBackToCluster = Boolean(ui._returnClusterSnapshot);
        const backLbl = pop._tvReturnLabel || (ui._returnClusterSnapshot && ui._returnClusterSnapshot.label) || 'Cluster';
        const structSig = `M2:${mt.id}:${mt.price}:${mt.lots}:${(mt.tickets || []).join(',')}:${Array.from(pinnedSet).join(',')}:${otherRoleMts.map(x => `${x.id}:${x.lots}`).join(',')}:${mt.dynSl ? mt.dynSl.trigger_price : 0}:${mt.hideTarget ? 1 : 0}:${opts.openSplit ? 1 : 0}:${showBackToCluster ? backLbl : ''}:${pop._tvKeepClusterPicker ? 1 : 0}:${isDark ? 1 : 0}`;
        const effAnchor = anchorRect || _resolveHybridPopoverAnchorRect(ui, { manageMt: mt });
        pop._tvLastAnchorRect = effAnchor || null;
        if (pop.style.display !== 'none' && pop._tvStructSig === structSig) {
            const posCached = _positionHybridPopover(pop, effAnchor, _collectHybridAvoidRects(ui, mt.id), { keepClusterPicker: pop._tvKeepClusterPicker, clusterRect: pop._tvClusterRect });
            if (pop._tvKeepClusterPicker && posCached && posCached.crOverlap > 0 && cpEl) {
                pop._tvKeepClusterPicker = false;
                pop._tvExplicitOpen = true;
                cpEl.style.display = 'none';
                if (ui) ui._isPointerInClusterPicker = false;
            }
            return;
        }
        pop._tvStructSig = structSig;
        const vwNow = window.innerWidth || 1280;
        const isMobPop = Boolean(vwNow <= 680 || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches));
        const lotSpec = typeof ui._getSymbolLotSpec === 'function' ? ui._getSymbolLotSpec(mt.symbol) : null;
        const lotStep = (lotSpec && Number(lotSpec.step) > 1e-6) ? Number(lotSpec.step) : (Number.isInteger(Number(mt.lots || 0)) ? 1 : snapLots(0));
        const canSplitQty = Number(mt.lots || 0) > lotStep + 1e-6;
        const defSplitQty = snapLots(Number(mt.lots || 0) / 2);
        const defSplitPx = roundPx(Number(opts.seedSplitPrice || mt.price || 0));
        const dynInfo = (role === 'sl' && mt.dynSl && Number(mt.dynSl.trigger_price || 0) > 0) ? mt.dynSl : null;
        const quickMainLots = _buildQuickQtyValues(lotStep, maxEditLots, true);
        const maxSplitLots = Math.max(lotStep, Math.round((Number(mt.lots || 0) - lotStep) * 1e6) / 1e6);
        const quickSplitLots = canSplitQty ? _buildQuickQtyValues(lotStep, maxSplitLots, true) : [];
        const fmtQtyLabel = (v) => {
            const n = Math.round(Number(v || 0) * 1e6) / 1e6;
            return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
        };
        const ctrlH = isMobPop ? 34 : 22;
        const chipH = isMobPop ? 26 : 18;
        const btnSmallH = isMobPop ? 28 : 18;
        const inFont = isMobPop ? 15 : 11.5;
        const popWCss = vwNow <= 680 ? 'width:min(430px,calc(100vw - 12px));' : 'width:max-content;min-width:294px;max-width:min(380px,calc(100vw - 16px));';
        pop.style.cssText = `position:fixed;left:-9999px;top:-9999px;z-index:10048;${popWCss}box-sizing:border-box;display:flex;flex-direction:column;gap:${isMobPop ? 6 : 4}px;padding:${isMobPop ? '8px 9px' : '6px 7px'};background:${wrapBg};border:1px solid ${roleCol};border-radius:${isMobPop ? 10 : 5}px;box-shadow:${isDark ? '0 4px 16px rgba(0,0,0,0.48)' : '0 3px 12px rgba(19,23,34,0.14)'};color:${text};font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,sans-serif;backdrop-filter:blur(8px);touch-action:manipulation;`;
        pop.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding-bottom:3px;border-bottom:1px solid ${hair};font-size:${isMobPop ? 12 : 10.5}px;">
                <span style="display:inline-flex;align-items:center;gap:5px;white-space:nowrap;">
                    ${showBackToCluster ? `<button id="tv-hm-back" type="button" title="Back to earlier cluster popup (${backLbl})" style="height:${btnSmallH}px;padding:0 ${isMobPop ? 8 : 6}px;border:1px solid #2962ff55;border-radius:4px;background:rgba(41,98,255,0.10);color:#2962ff;font-size:${isMobPop ? 11 : 9.5}px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:2px;">&#8592; ${backLbl}</button>` : ''}
                    <span style="padding:1px 5px;border-radius:3px;background:${roleCol}1f;color:${roleCol};border:1px solid ${roleCol}55;font-size:${isMobPop ? 11 : 10}px;font-weight:800;">${isPoolMode ? `${roleTag} · ${mt.lots}${isPartialPool ? ` / ${totalOpenLots}` : ''}` : `Pool ${roleTag} ×${mergedSet.size}`}</span>
                    <span style="color:${muted};font-weight:600;font-size:${isMobPop ? 11 : 10}px;">${freeLots > 1e-6 ? `${freeLots} free` : (isPartialPool ? `${otherRoleMts.length + 1} ${roleTag} splits` : (symPos.length > 1 ? `Covers all ${symPos.length} orders` : 'Full qty'))}</span>
                </span>
                <span style="display:inline-flex;align-items:center;gap:4px;">
                    ${freeLots > 1e-6 ? `<button id="tv-hm-addnew" type="button" title="Add new ${roleTag} exit for ${freeLots} unallocated lots" style="height:${btnSmallH}px;padding:0 ${isMobPop ? 8 : 5}px;border:1px solid ${roleCol}55;border-radius:4px;background:${roleCol}14;color:${roleCol};font-size:${isMobPop ? 11 : 9.5}px;font-weight:800;cursor:pointer;">+ New (${freeLots})</button>` : ''}
                    ${canSplitQty ? `<button id="tv-hm-togglesplit" type="button" title="Split part of this ${roleTag} to a second price level" style="height:${btnSmallH}px;padding:0 ${isMobPop ? 8 : 6}px;border:1px solid #7c3aed66;border-radius:4px;background:rgba(124,58,237,0.10);color:#7c3aed;font-size:${isMobPop ? 11 : 9.5}px;font-weight:800;cursor:pointer;">Split</button>` : ''}
                    ${(!isPoolMode && mergedSet.size >= 2) ? `<button id="tv-hm-split" type="button" title="Detach all tickets into individual ${roleTag} lines" style="height:${btnSmallH}px;padding:0 6px;border:1px solid rgba(242,54,69,0.45);border-radius:4px;background:rgba(242,54,69,0.08);color:#f23645;font-size:${isMobPop ? 11 : 9.5}px;font-weight:700;cursor:pointer;">Unmerge</button>` : ''}
                    <button id="tv-hm-x" type="button" title="Close" style="width:${btnSmallH}px;height:${btnSmallH}px;padding:0;border:none;background:transparent;color:${muted};font-size:${isMobPop ? 14 : 11}px;font-weight:700;cursor:pointer;">&#10005;</button>
                </span>
            </div>
            <div style="display:flex;align-items:center;gap:4px;">
                <input id="tv-hm-price" type="number" inputmode="decimal" step="any" value="${Number(mt.price).toFixed(dec)}" title="Exit Price" style="flex:1;min-width:86px;height:${ctrlH}px;padding:0 6px;border:1px solid ${hair};border-radius:5px;background:${cardBg};color:${text};font-size:${inFont}px;font-weight:700;outline:none;font-variant-numeric:tabular-nums;" />
                <div style="display:inline-flex;align-items:stretch;height:${ctrlH}px;border:1px solid ${hair};border-radius:5px;background:${cardBg};overflow:hidden;">
                    <button id="tv-hm-lots-dec" type="button" title="Decrease qty (-${fmtQtyLabel(lotStep)})" style="width:${isMobPop ? 28 : 20}px;height:100%;padding:0;border:none;border-right:1px solid ${hair};background:transparent;color:${text};font-size:${isMobPop ? 15 : 12}px;font-weight:800;cursor:pointer;">&#8722;</button>
                    <input id="tv-hm-lots" type="number" inputmode="decimal" step="any" min="0" max="${maxEditLots}" value="${Number(mt.lots)}" title="Exit Qty (max ${maxEditLots} · Scroll or +/-)" style="width:${isMobPop ? 46 : 38}px;height:100%;padding:0 3px;border:none;background:transparent;color:${text};font-size:${inFont}px;font-weight:700;text-align:center;outline:none;font-variant-numeric:tabular-nums;" />
                    <button id="tv-hm-lots-inc" type="button" title="Increase qty (+${fmtQtyLabel(lotStep)})" style="width:${isMobPop ? 28 : 20}px;height:100%;padding:0;border:none;border-left:1px solid ${hair};background:transparent;color:${text};font-size:${isMobPop ? 15 : 12}px;font-weight:800;cursor:pointer;">+</button>
                </div>
                <button id="tv-hm-stealth" type="button" title="Toggle Stealth Hide" style="height:${ctrlH}px;padding:0 ${isMobPop ? 8 : 5}px;border:1px solid ${mt.hideTarget ? '#0d9488' : hair};border-radius:5px;background:${mt.hideTarget ? 'rgba(13,148,136,0.16)' : cardBg};color:${mt.hideTarget ? '#0d9488' : muted};font-size:${isMobPop ? 14 : 10.5}px;cursor:pointer;">🥷</button>
                <button id="tv-hm-setpx" type="button" style="height:${ctrlH}px;padding:0 ${isMobPop ? 12 : 8}px;border:none;border-radius:5px;background:#7c3aed;color:#fff;font-size:${isMobPop ? 12.5 : 10.5}px;font-weight:700;cursor:pointer;">Save</button>
            </div>
            ${quickMainLots.length > 1 ? `
                <div id="tv-hm-qty-pills" style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                    <span style="font-size:${isMobPop ? 10.5 : 9.5}px;font-weight:700;color:${muted};">Qty:</span>
                    ${quickMainLots.map((qv) => {
                        const isMaxQ = Math.abs(qv - maxEditLots) < 1e-6;
                        const onQ = Math.abs(qv - Number(mt.lots || 0)) < 1e-6;
                        const lbl = isMaxQ ? `All ${fmtQtyLabel(qv)}` : fmtQtyLabel(qv);
                        return `<button type="button" class="tv-hm-qty-chip" data-qty="${qv}" style="height:${chipH}px;padding:0 ${isMobPop ? 9 : 6}px;border:1px solid ${onQ ? '#7c3aed' : hair};border-radius:4px;background:${onQ ? 'rgba(124,58,237,0.15)' : cardBg};color:${onQ ? '#7c3aed' : text};font-size:${isMobPop ? 11 : 9.5}px;font-weight:800;cursor:pointer;font-variant-numeric:tabular-nums;">${lbl}</button>`;
                    }).join('')}
                </div>
            ` : ''}
            <div id="tv-hm-split-box" style="display:${opts.openSplit && canSplitQty ? 'flex' : 'none'};flex-direction:column;gap:4px;padding:5px;border:1px dashed #7c3aed66;border-radius:5px;background:rgba(124,58,237,0.06);">
                <div style="display:flex;align-items:center;gap:4px;">
                    <span style="font-size:${isMobPop ? 11 : 10}px;font-weight:700;color:#7c3aed;white-space:nowrap;">Split</span>
                    <div style="display:inline-flex;align-items:stretch;height:${isMobPop ? 30 : 20}px;border:1px solid ${hair};border-radius:4px;background:${cardBg};overflow:hidden;">
                        <button id="tv-hm-sq-dec" type="button" style="width:${isMobPop ? 24 : 18}px;height:100%;padding:0;border:none;border-right:1px solid ${hair};background:transparent;color:${text};font-size:${isMobPop ? 13 : 11}px;font-weight:800;cursor:pointer;">&#8722;</button>
                        <input id="tv-hm-split-qty" type="number" inputmode="decimal" step="any" min="0" max="${Number(mt.lots)}" value="${defSplitQty}" style="width:${isMobPop ? 42 : 36}px;height:100%;padding:0 3px;border:none;background:transparent;color:${text};font-size:${isMobPop ? 14 : 10.5}px;font-weight:700;text-align:center;outline:none;" />
                        <button id="tv-hm-sq-inc" type="button" style="width:${isMobPop ? 24 : 18}px;height:100%;padding:0;border:none;border-left:1px solid ${hair};background:transparent;color:${text};font-size:${isMobPop ? 13 : 11}px;font-weight:800;cursor:pointer;">+</button>
                    </div>
                    <span style="font-size:${isMobPop ? 11 : 10}px;color:${muted};">@</span>
                    <input id="tv-hm-split-px" type="number" inputmode="decimal" step="any" value="${defSplitPx.toFixed(dec)}" style="flex:1;min-width:74px;height:${isMobPop ? 30 : 20}px;padding:0 5px;border:1px solid ${hair};border-radius:4px;background:${cardBg};color:${text};font-size:${isMobPop ? 14 : 10.5}px;font-weight:700;" />
                    <button id="tv-hm-split-go" type="button" style="height:${isMobPop ? 30 : 20}px;padding:0 ${isMobPop ? 10 : 7}px;border:none;border-radius:4px;background:#7c3aed;color:#fff;font-size:${isMobPop ? 11.5 : 10}px;font-weight:800;cursor:pointer;">Split</button>
                </div>
                ${quickSplitLots.length > 1 ? `
                    <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                        ${quickSplitLots.map((sq) => {
                            const onS = Math.abs(sq - defSplitQty) < 1e-6;
                            return `<button type="button" class="tv-hm-sq-chip" data-qty="${sq}" style="height:${isMobPop ? 24 : 17}px;padding:0 6px;border:1px solid ${onS ? '#7c3aed' : hair};border-radius:3px;background:${onS ? 'rgba(124,58,237,0.16)' : cardBg};color:${onS ? '#7c3aed' : text};font-size:${isMobPop ? 10.5 : 9}px;font-weight:800;cursor:pointer;">${fmtQtyLabel(sq)}</button>`;
                        }).join('')}
                    </div>
                ` : ''}
            </div>
            ${dynInfo ? `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 5px;border-radius:4px;border:1px solid rgba(139,92,246,0.35);background:rgba(139,92,246,0.08);font-size:10px;">
                    <span style="color:#8b5cf6;font-weight:700;">⚡ DynSL ${ui._formatDynTfLabel?.(dynInfo.timeframe) || dynInfo.timeframe} @ ${Number(dynInfo.trigger_price).toFixed(dec)}</span>
                    <button id="tv-hm-dyndrop" type="button" style="height:17px;padding:0 5px;border:1px solid rgba(242,54,69,0.4);border-radius:3px;background:transparent;color:#f23645;font-size:9.5px;font-weight:700;cursor:pointer;">Discard DynSL</button>
                </div>
            ` : ''}
            ${isPartialPool ? `
                <div style="display:flex;align-items:center;justify-content:space-between;font-size:9.5px;color:${muted};padding-top:1px;">
                    <span>Close order: <strong style="color:${pinnedSet.size ? '#7c3aed' : text};">${pinnedSet.size ? 'Pinned 1st → Oldest' : 'Oldest first (FIFO)'}</strong></span>
                    ${pinnedSet.size ? `<button id="tv-hm-fifo-reset" type="button" style="border:none;background:transparent;color:#7c3aed;font-size:9.5px;font-weight:700;cursor:pointer;padding:0;">Use FIFO</button>` : ''}
                </div>
            ` : ''}
            <div style="display:flex;flex-direction:column;gap:2px;max-height:140px;overflow-y:auto;">
                ${symPos.map(p => {
                    const tStr = String(p.ticket);
                    const covered = allocMap.get(tStr) || 0;
                    const isPinned = pinnedSet.has(tStr);
                    return `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:2px 4px;border-radius:4px;border:1px solid ${covered > 0 ? roleCol + '55' : hair};background:${cardBg};font-size:10.5px;">
                            <span style="display:inline-flex;align-items:center;gap:5px;white-space:nowrap;">
                                <span style="padding:0 4px;border-radius:3px;background:${mt.side === 'SELL' ? '#f23645' : '#2962ff'};color:#fff;font-size:9.5px;font-weight:700;">${mt.side === 'SELL' ? '-' : '+'}${p.lots}</span>
                                <strong>#${p.ticket}</strong>
                                <span style="color:${muted};font-variant-numeric:tabular-nums;">@ ${Number(p.open_price || 0).toFixed(dec)}</span>
                                ${(isPartialPool && covered > 0) ? `<span style="color:${roleCol};font-weight:800;font-size:9.5px;">(${covered})</span>` : ''}
                            </span>
                            <span style="display:inline-flex;align-items:center;gap:3px;">
                                ${isPartialPool ? `<button type="button" class="tv-hm-pin" data-ticket="${p.ticket}" title="${isPinned ? 'Closes 1st (click to reset to oldest-first)' : 'Close this order 1st when triggered'}" style="height:18px;padding:0 6px;border:1px solid ${isPinned ? '#7c3aed' : hair};border-radius:3px;background:${isPinned ? 'rgba(124,58,237,0.16)' : 'transparent'};color:${isPinned ? '#7c3aed' : muted};font-size:9.5px;font-weight:800;cursor:pointer;">${isPinned ? '1st' : 'Pick 1st'}</button>` : ''}
                                ${(!isPoolMode && mergedSet.has(tStr)) ? `<button type="button" class="tv-hm-detach" data-ticket="${p.ticket}" style="height:18px;padding:0 5px;border:1px solid ${roleCol}66;border-radius:3px;background:${roleCol}14;color:${roleCol};font-size:9.5px;font-weight:800;cursor:pointer;">Detach</button>` : ''}
                            </span>
                        </div>
                    `;
                }).join('')}
                ${otherRoleMts.map(om => `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:2px 4px;border-radius:4px;border:1px dashed #7c3aed55;background:transparent;font-size:10.5px;">
                        <span style="display:inline-flex;align-items:center;gap:5px;white-space:nowrap;">
                            <span style="padding:0 4px;border-radius:3px;background:rgba(124,58,237,0.14);color:#7c3aed;font-size:9.5px;font-weight:800;">POOL ${om.lots}</span>
                            <span style="color:${text};font-variant-numeric:tabular-nums;">@ ${Number(om.price).toFixed(dec)}</span>
                            ${om.dynSl ? `<span style="color:#8b5cf6;font-size:9.5px;">⚡</span>` : ''}
                        </span>
                        <button type="button" class="tv-hm-mergepool" data-poolid="${om.id}" style="height:18px;padding:0 6px;border:1px solid #7c3aed66;border-radius:3px;background:rgba(124,58,237,0.14);color:#7c3aed;font-size:9.5px;font-weight:800;cursor:pointer;">+ Merge</button>
                    </div>
                `).join('')}
                ${attachable.map(p => {
                    const pTgt = typeof ui._getEffectiveTargetPrice === 'function' ? ui._getEffectiveTargetPrice(p, role) : Number(p[role] || 0);
                    return `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:2px 4px;border-radius:4px;border:1px dashed ${hair};background:transparent;font-size:10.5px;opacity:0.9;">
                            <span style="display:inline-flex;align-items:center;gap:5px;white-space:nowrap;">
                                <span style="padding:0 4px;border-radius:3px;background:${muted}33;color:${text};font-size:9.5px;font-weight:700;">${mt.side === 'SELL' ? '-' : '+'}${p.lots}</span>
                                <strong>#${p.ticket}</strong>
                                <span style="color:${muted};font-variant-numeric:tabular-nums;">${pTgt > 0 ? `${roleTag} ${Number(pTgt).toFixed(dec)}` : `No ${roleTag}`}</span>
                            </span>
                            <button type="button" class="tv-hm-attach" data-ticket="${p.ticket}" title="Merge #${p.ticket} into this ${roleTag}" style="height:18px;padding:0 6px;border:1px solid #7c3aed66;border-radius:3px;background:rgba(124,58,237,0.12);color:#7c3aed;font-size:9.5px;font-weight:800;cursor:pointer;">+ Merge</button>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
        const posRes = _positionHybridPopover(pop, effAnchor, _collectHybridAvoidRects(ui, mt.id), { keepClusterPicker: pop._tvKeepClusterPicker, clusterRect: pop._tvClusterRect });
        if (pop._tvKeepClusterPicker && posRes && posRes.crOverlap > 0 && cpEl) {
            // No non-overlapping side room around #tv-cluster-picker: swap cleanly in-place under cursor with Back button
            pop._tvKeepClusterPicker = false;
            pop._tvExplicitOpen = true;
            cpEl.style.display = 'none';
            if (ui) ui._isPointerInClusterPicker = false;
            const vw2 = window.innerWidth || 1280;
            const vh2 = window.innerHeight || 800;
            const pR2 = pop.getBoundingClientRect ? pop.getBoundingClientRect() : null;
            const pw2 = (pR2 && pR2.width > 0) ? Math.round(pR2.width) : (pop.offsetWidth || 280);
            const ph2 = (pR2 && pR2.height > 0) ? Math.round(pR2.height) : (pop.offsetHeight || 220);
            const cr2 = pop._tvClusterRect || effAnchor;
            const prefL2 = cr2 && Number.isFinite(cr2.right) ? (effAnchor?.isLeft ? cr2.left : cr2.right - pw2) : effAnchor.left;
            const clampL2 = Math.max(8, Math.min(vw2 - pw2 - 8, Math.round(prefL2)));
            const rb2 = _getReplayToolbarAvoidRect();
            const maxBot2 = (rb2 && (clampL2 + pw2 > rb2.left - 8) && (clampL2 < rb2.right + 8))
                ? Math.min(vh2 - 12, Math.max(80, Math.round(rb2.top - 8)))
                : (vh2 - 12);
            const prefT2 = effAnchor && Number.isFinite(effAnchor.top) ? (effAnchor.top - 40) : (cr2 ? cr2.top : 100);
            pop.style.left = `${clampL2}px`;
            pop.style.top = `${Math.max(8, Math.min(maxBot2 - ph2, Math.round(prefT2)))}px`;
        }
        _installHybridPopoverGlobalGuards(ui, pop);

        const contOpts = {
            explicit: true,
            keepClusterPicker: Boolean(pop._tvKeepClusterPicker),
            fromClusterKey: pop._tvFromClusterKey || null,
            returnLabel: pop._tvReturnLabel || null,
            clusterRect: pop._tvClusterRect || null
        };
        const backBtn = pop.querySelector('#tv-hm-back');
        if (backBtn) {
            backBtn.onclick = () => {
                hideHybridMergePopover(ui, { preserveClusterReturn: true });
                if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.restoreLastClusterPicker === 'function') {
                    window.TVHoverPriceScale.restoreLastClusterPicker(ui);
                }
            };
        }
        const priceIn = pop.querySelector('#tv-hm-price');
        const lotsIn = pop.querySelector('#tv-hm-lots');
        const stealthBtn = pop.querySelector('#tv-hm-stealth');
        const splitBox = pop.querySelector('#tv-hm-split-box');
        let stealthState = Boolean(mt.hideTarget);
        const bindQtyControls = (inputEl, decId, incId, chipSel, maxCap) => {
            if (!inputEl) return;
            const refreshChips = () => {
                const v = Number(inputEl.value || 0);
                pop.querySelectorAll(chipSel).forEach((ch) => {
                    const q = Number(ch.getAttribute('data-qty') || 0);
                    const on = Math.abs(v - q) < 1e-6;
                    ch.style.borderColor = on ? '#7c3aed' : hair;
                    ch.style.background = on ? 'rgba(124,58,237,0.16)' : cardBg;
                    ch.style.color = on ? '#7c3aed' : text;
                });
            };
            const applyStepVal = (nextVal) => {
                const clamped = Math.min(maxCap, Math.max(lotStep, Math.round(nextVal * 1e6) / 1e6));
                const snapped = snapLots(clamped);
                inputEl.value = String(Math.min(maxCap, snapped));
                refreshChips();
            };
            const decEl = decId ? pop.querySelector(decId) : null;
            const incEl = incId ? pop.querySelector(incId) : null;
            if (decEl) decEl.onclick = () => applyStepVal(Number(inputEl.value || lotStep) - lotStep);
            if (incEl) incEl.onclick = () => applyStepVal(Number(inputEl.value || 0) + lotStep);
            pop.querySelectorAll(chipSel).forEach((ch) => {
                ch.onclick = () => applyStepVal(Number(ch.getAttribute('data-qty') || lotStep));
            });
            inputEl.oninput = refreshChips;
            inputEl.onwheel = (ev) => {
                if (!ev) return;
                ev.preventDefault();
                applyStepVal(Number(inputEl.value || 0) + (ev.deltaY < 0 ? lotStep : -lotStep));
            };
        };
        bindQtyControls(lotsIn, '#tv-hm-lots-dec', '#tv-hm-lots-inc', '.tv-hm-qty-chip', maxEditLots);
        bindQtyControls(pop.querySelector('#tv-hm-split-qty'), '#tv-hm-sq-dec', '#tv-hm-sq-inc', '.tv-hm-sq-chip', maxSplitLots);
        [priceIn, lotsIn].forEach((inp) => {
            if (!inp) return;
            inp.onkeydown = (ev) => {
                if (!ev) return;
                ev.stopPropagation();
                if (ev.key === 'Enter') { ev.preventDefault(); pop.querySelector('#tv-hm-setpx')?.click(); }
                else if (ev.key === 'Escape') { ev.preventDefault(); hideHybridMergePopover(ui); }
            };
        });
        [pop.querySelector('#tv-hm-split-qty'), pop.querySelector('#tv-hm-split-px')].forEach((inp) => {
            if (!inp) return;
            inp.onkeydown = (ev) => {
                if (!ev) return;
                ev.stopPropagation();
                if (ev.key === 'Enter') { ev.preventDefault(); pop.querySelector('#tv-hm-split-go')?.click(); }
                else if (ev.key === 'Escape') { ev.preventDefault(); hideHybridMergePopover(ui); }
            };
        });
        pop.querySelector('#tv-hm-x').onclick = () => hideHybridMergePopover(ui);
        if (stealthBtn) {
            stealthBtn.onclick = () => {
                stealthState = !stealthState;
                stealthBtn.style.borderColor = stealthState ? '#0d9488' : hair;
                stealthBtn.style.background = stealthState ? 'rgba(13,148,136,0.16)' : cardBg;
                stealthBtn.style.color = stealthState ? '#0d9488' : muted;
            };
        }
        const splitToggleBtn = pop.querySelector('#tv-hm-togglesplit');
        if (splitToggleBtn && splitBox) {
            splitToggleBtn.onclick = () => {
                splitBox.style.display = splitBox.style.display === 'none' ? 'flex' : 'none';
                _positionHybridPopover(pop, effAnchor, _collectHybridAvoidRects(ui, mt.id), { keepClusterPicker: pop._tvKeepClusterPicker, clusterRect: pop._tvClusterRect });
            };
        }
        const splitGoBtn = pop.querySelector('#tv-hm-split-go');
        if (splitGoBtn) {
            splitGoBtn.onclick = async () => {
                const sQty = snapLots(Number(pop.querySelector('#tv-hm-split-qty')?.value || 0));
                const sPx = roundPx(Number(pop.querySelector('#tv-hm-split-px')?.value || 0));
                if (!(sQty > 0 && sPx > 0)) return;
                const res = await window.TradingEngine?.splitPoolExit?.({ id: mt.id, splitLots: sQty, newPrice: sPx, symbol: mt.symbol });
                if (res && res.success === false) {
                    window.FyersAPI?.showToast?.(String(res.error || 'Split failed'), 'error');
                    return;
                }
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                window.FyersAPI?.showToast?.(`Split ${sQty} lots to ${roleTag} @ ${sPx.toFixed(dec)}`, 'success');
                if (res && res.mergedTarget) openHybridManageMergedTarget(ui, res.mergedTarget, effAnchor, contOpts);
                else hideHybridMergePopover(ui);
            };
        }
        const addNewBtn = pop.querySelector('#tv-hm-addnew');
        if (addNewBtn) {
            addNewBtn.onclick = async () => {
                const basePx = Number(mt.price || 0);
                const offPx = roundPx(role === 'tp' ? basePx * (mt.side === 'SELL' ? 0.998 : 1.002) : basePx * (mt.side === 'SELL' ? 1.002 : 0.998));
                const res = await window.TradingEngine?.createPoolExit?.({ symbol: mt.symbol, role, price: offPx > 0 ? offPx : basePx, lots: freeLots });
                if (res && res.success === false) {
                    window.FyersAPI?.showToast?.(String(res.error || 'Add failed'), 'error');
                    return;
                }
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                window.FyersAPI?.showToast?.(`Added ${roleTag} · ${freeLots} @ ${(offPx || basePx).toFixed(dec)}`, 'success');
                if (res && res.mergedTarget) openHybridManageMergedTarget(ui, res.mergedTarget, effAnchor, contOpts);
            };
        }
        const dynDropBtn = pop.querySelector('#tv-hm-dyndrop');
        if (dynDropBtn) {
            dynDropBtn.onclick = async () => {
                await window.TradingEngine?.modifyMergedTarget?.({ id: mt.id, price: mt.price, dynSl: null, symbol: mt.symbol });
                ui.syncNativeChartLines?.();
                const latest = (window.TradingEngine?.getMergedTargets?.(cSym) || []).find(m => String(m.id) === String(mt.id));
                if (latest) openHybridManageMergedTarget(ui, latest, effAnchor, contOpts);
            };
        }
        const fifoResetBtn = pop.querySelector('#tv-hm-fifo-reset');
        if (fifoResetBtn) {
            fifoResetBtn.onclick = async () => {
                await window.TradingEngine?.modifyMergedTarget?.({ id: mt.id, price: mt.price, pinnedTickets: [], symbol: mt.symbol });
                ui.syncNativeChartLines?.();
                const latest = (window.TradingEngine?.getMergedTargets?.(cSym) || []).find(m => String(m.id) === String(mt.id));
                if (latest) openHybridManageMergedTarget(ui, latest, effAnchor, contOpts);
            };
        }
        const unmergeBtn = pop.querySelector('#tv-hm-split');
        if (unmergeBtn) {
            unmergeBtn.onclick = async () => {
                const res = await window.TradingEngine?.splitMergedTarget?.({ id: mt.id, keepTarget: true, symbol: mt.symbol });
                if (res && res.success === false) {
                    window.FyersAPI?.showToast?.(String(res.error || 'Split failed'), 'error');
                    return;
                }
                hideHybridMergePopover(ui);
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                window.FyersAPI?.showToast?.(`Split ${mt.tickets.length} ${roleTag} orders back to individual lines`, 'success');
            };
        }
        pop.querySelector('#tv-hm-setpx').onclick = async () => {
            const val = roundPx(Number(priceIn && priceIn.value ? priceIn.value : 0));
            const nextLots = lotsIn ? snapLots(Math.min(maxEditLots, Math.max(0, Number(lotsIn.value || 0)))) : undefined;
            if (!(val > 0)) return;
            const res = await window.TradingEngine?.modifyMergedTarget?.({ id: mt.id, price: val, lots: nextLots, hideTarget: stealthState, symbol: mt.symbol });
            if (res && res.success === false) {
                window.FyersAPI?.showToast?.(String(res.error || 'Update failed'), 'error');
                return;
            }
            ui.syncNativeChartLines?.();
            if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
            window.FyersAPI?.showToast?.(`Updated ${roleTag} · ${nextLots ?? mt.lots} @ ${val.toFixed(dec)}`, 'success');
            const latest = (window.TradingEngine?.getMergedTargets?.(cSym) || []).find(m => String(m.id) === String(mt.id));
            if (latest) openHybridManageMergedTarget(ui, latest, effAnchor, contOpts);
        };
        pop.querySelectorAll('.tv-hm-pin').forEach((btn) => {
            btn.onclick = async () => {
                const t = Number(btn.getAttribute('data-ticket'));
                const curPins = Array.isArray(mt.pinnedTickets) ? mt.pinnedTickets.map(Number) : [];
                const nextPins = curPins.includes(t) ? curPins.filter(x => x !== t) : [t, ...curPins];
                await window.TradingEngine?.modifyMergedTarget?.({ id: mt.id, price: mt.price, pinnedTickets: nextPins, symbol: mt.symbol });
                ui.syncNativeChartLines?.();
                const latest = (window.TradingEngine?.getMergedTargets?.(cSym) || []).find(m => String(m.id) === String(mt.id));
                if (latest) openHybridManageMergedTarget(ui, latest, effAnchor, contOpts);
            };
        });
        pop.querySelectorAll('.tv-hm-mergepool').forEach((btn) => {
            btn.onclick = async () => {
                const otherId = btn.getAttribute('data-poolid');
                const other = otherRoleMts.find(x => String(x.id) === String(otherId));
                if (!other) return;
                const candList = [mt, other].map((m, i) => ({
                    isPool: true,
                    poolId: m.id,
                    ticket: m.id,
                    label: m.isPoolExit ? `POOL · ${m.lots}` : `MT ×${(m.tickets || []).length}`,
                    lots: Number(m.lots || 0),
                    openPrice: 0,
                    targetPrice: Number(m.price || 0),
                    dynSl: role === 'sl' ? (m.dynSl || null) : null,
                    isTriggerTicket: i === 0
                }));
                openHybridMergePrompt(ui, _buildHybridMergePayload(ui, {
                    role,
                    side: mt.side,
                    symbol: cSym,
                    candidates: candList,
                    hasPoolCandidates: true
                }));
            };
        });
        pop.querySelectorAll('.tv-hm-detach').forEach((btn) => {
            btn.onclick = async () => {
                const t = btn.getAttribute('data-ticket');
                const res = await window.TradingEngine?.detachFromMergedTarget?.({ id: mt.id, ticket: t, keepTarget: true, symbol: mt.symbol });
                if (res && res.success === false) {
                    window.FyersAPI?.showToast?.(String(res.error || 'Detach failed'), 'error');
                    return;
                }
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                window.FyersAPI?.showToast?.(`Detached #${t} to its own ${roleTag} @ ${Number(mt.price).toFixed(dec)}`, 'success');
                if (res && !res.unmerged && res.mergedTarget) openHybridManageMergedTarget(ui, res.mergedTarget, effAnchor, contOpts);
                else hideHybridMergePopover(ui);
            };
        });
        pop.querySelectorAll('.tv-hm-attach').forEach((btn) => {
            btn.onclick = async () => {
                const t = Number(btn.getAttribute('data-ticket'));
                const pxNow = roundPx(Number(priceIn && priceIn.value ? priceIn.value : mt.price));
                const nextTickets = Array.from(new Set([...(mt.tickets || []).map(Number), t]));
                const res = await window.TradingEngine?.setMergedTarget?.({
                    id: mt.id,
                    symbol: mt.symbol,
                    role: mt.role,
                    price: pxNow > 0 ? pxNow : mt.price,
                    tickets: nextTickets,
                    avgSuggestedPrice: mt.avgSuggestedPrice
                });
                if (res && res.success === false) {
                    window.FyersAPI?.showToast?.(String(res.error || 'Attach failed'), 'error');
                    return;
                }
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                window.FyersAPI?.showToast?.(`Merged #${t} into MT ${roleTag}`, 'success');
                if (res && res.mergedTarget) openHybridManageMergedTarget(ui, res.mergedTarget, effAnchor, contOpts);
            };
        });
    }

    function openHybridMergePrompt(ui, rawInput) {
        if (!ui || !rawInput || !Array.isArray(rawInput.candidates) || rawInput.candidates.length < 2) return;
        const payload = rawInput.weightedAvgPrice
            ? rawInput
            : _buildHybridMergePayload(ui, rawInput);
        const oldModal = document.getElementById('tv-hybrid-merge-modal');
        if (oldModal) oldModal.remove();
        let pop = document.getElementById('tv-hybrid-merge-popover');
        if (!pop) {
            pop = document.createElement('div');
            pop.id = 'tv-hybrid-merge-popover';
            pop.setAttribute('role', 'region');
            pop.setAttribute('aria-label', 'Merge close targets');
            document.body.appendChild(pop);
        }
        pop._tvManageMode = false;
        pop._tvStructSig = '';
        ui._activeHybridMergeMtId = payload.existingMtId ? String(payload.existingMtId) : null;

        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const wrapBg = isDark ? 'rgba(22,26,35,0.97)' : 'rgba(255,255,255,0.98)';
        const cardBg = isDark ? '#1e222d' : '#ffffff';
        const text = isDark ? '#d1d4dc' : '#131722';
        const muted = isDark ? '#787b86' : '#64748b';
        const border = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(19,23,34,0.10)';
        const roleCol = payload.role === 'tp' ? '#089981' : '#f97316';
        const dec = payload.decimals || 2;
        const roundPx = (px) => (typeof ui._roundTargetPrice === 'function' && px > 0)
            ? ui._roundTargetPrice(px, payload.symbol)
            : Number(Number(px || 0).toFixed(dec));

        const dynRulesList = Array.isArray(payload.dynRules) ? payload.dynRules : [];
        let dynChoice = dynRulesList.length > 1 ? 'modify' : 'keep';
        pop.style.cssText = `position:fixed;left:-9999px;top:-9999px;z-index:10048;width:max-content;min-width:268px;max-width:min(344px,calc(100vw - 16px));box-sizing:border-box;display:flex;flex-direction:column;gap:4px;padding:5px 6px;background:${wrapBg};border:1px solid ${roleCol};border-radius:5px;box-shadow:${isDark ? '0 4px 16px rgba(0,0,0,0.48)' : '0 3px 12px rgba(19,23,34,0.14)'};color:${text};font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,sans-serif;backdrop-filter:blur(8px);`;
        pop.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding-bottom:3px;border-bottom:1px solid ${border};font-size:10.5px;">
                <span style="display:inline-flex;align-items:center;gap:5px;white-space:nowrap;">
                    <span style="padding:1px 5px;border-radius:3px;background:${roleCol}1f;color:${roleCol};border:1px solid ${roleCol}55;font-size:10px;font-weight:800;">MERGE ${payload.role.toUpperCase()}</span>
                    <strong style="color:#089981;font-size:10.5px;">${payload.feeLabel}</strong>
                </span>
                <button id="tv-hm-x" type="button" title="Close" style="width:18px;height:18px;padding:0;border:none;background:transparent;color:${muted};font-size:11px;font-weight:700;cursor:pointer;">&#10005;</button>
            </div>
            <div id="tv-hm-list" style="display:flex;flex-direction:column;gap:2px;max-height:132px;overflow-y:auto;">
                ${payload.candidates.map((c, idx) => `
                    <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;cursor:pointer;padding:2px 4px;border-radius:4px;border:1px solid ${border};background:${cardBg};">
                        <span style="display:inline-flex;align-items:center;gap:5px;">
                            <input type="checkbox" class="tv-hm-chk" data-idx="${idx}" checked style="accent-color:#7c3aed;cursor:pointer;margin:0;">
                            <strong>${c.label || `#${c.ticket}`}</strong>
                            <span style="color:${muted};">${payload.side === 'BUY' ? '+' : '-'}${c.lots}</span>
                            ${c.dynSl ? `<span style="color:#8b5cf6;font-size:9.5px;font-weight:700;">⚡${Number(c.dynSl.trigger_price || 0).toFixed(dec)}</span>` : ''}
                        </span>
                        <span style="font-variant-numeric:tabular-nums;font-weight:700;color:${roleCol};">${Number(c.targetPrice).toFixed(dec)}</span>
                    </label>
                `).join('')}
            </div>
            ${(payload.role === 'sl' && dynRulesList.length > 0) ? `
                <div style="display:flex;flex-direction:column;gap:3px;padding:4px 5px;border-radius:4px;border:1px solid rgba(139,92,246,0.35);background:rgba(139,92,246,0.07);font-size:10px;">
                    <span style="color:#8b5cf6;font-weight:700;">⚡ Dynamic SL detected (${dynRulesList.length} rule${dynRulesList.length > 1 ? 's' : ''})</span>
                    <div style="display:flex;gap:4px;">
                        <button type="button" class="tv-hm-dynact" data-act="keep" style="flex:1;height:19px;border-radius:3px;border:1px solid ${dynChoice === 'keep' ? '#8b5cf6' : border};background:${dynChoice === 'keep' ? '#8b5cf6' : cardBg};color:${dynChoice === 'keep' ? '#fff' : text};font-size:9.5px;font-weight:700;cursor:pointer;">Keep</button>
                        <button type="button" class="tv-hm-dynact" data-act="modify" style="flex:1;height:19px;border-radius:3px;border:1px solid ${dynChoice === 'modify' ? '#8b5cf6' : border};background:${dynChoice === 'modify' ? '#8b5cf6' : cardBg};color:${dynChoice === 'modify' ? '#fff' : text};font-size:9.5px;font-weight:700;cursor:pointer;">Align Px</button>
                        <button type="button" class="tv-hm-dynact" data-act="discard" style="flex:1;height:19px;border-radius:3px;border:1px solid ${dynChoice === 'discard' ? '#f23645' : border};background:${dynChoice === 'discard' ? '#f23645' : cardBg};color:${dynChoice === 'discard' ? '#fff' : text};font-size:9.5px;font-weight:700;cursor:pointer;">Discard</button>
                    </div>
                </div>
            ` : ''}
            <div style="display:flex;flex-wrap:wrap;gap:4px;">
                <button type="button" class="tv-hm-pick is-active" data-px="${payload.weightedAvgPrice}" style="height:20px;padding:0 6px;border-radius:3px;border:1px solid #7c3aed;background:rgba(124,58,237,0.14);color:#7c3aed;font-size:10px;font-weight:800;cursor:pointer;">Avg ${payload.weightedAvgPrice.toFixed(dec)}</button>
                ${payload.uniquePrices.map(up => `
                    <button type="button" class="tv-hm-pick" data-px="${up.price}" style="height:20px;padding:0 6px;border-radius:3px;border:1px solid ${border};background:${cardBg};color:${text};font-size:10px;font-weight:700;cursor:pointer;">${up.ticket} &middot; ${up.price.toFixed(dec)}</button>
                `).join('')}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;padding-top:2px;">
                <input id="tv-hm-price" type="number" step="any" value="${payload.weightedAvgPrice}" style="flex:1;min-width:92px;height:22px;padding:0 6px;border:1px solid ${border};border-radius:4px;background:${cardBg};color:${text};font-size:11.5px;font-weight:700;box-sizing:border-box;outline:none;font-variant-numeric:tabular-nums;">
                <button id="tv-hm-cancel" type="button" style="height:22px;padding:0 8px;border-radius:4px;border:1px solid ${border};background:transparent;color:${text};font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;">Separate</button>
                <button id="tv-hm-confirm" type="button" style="height:22px;padding:0 9px;border-radius:4px;border:none;background:#7c3aed;color:#ffffff;font-size:10.5px;font-weight:800;cursor:pointer;white-space:nowrap;">Merge ${payload.candidates.length}</button>
            </div>
        `;
        _positionHybridPopover(pop, _resolveHybridPopoverAnchorRect(ui, rawInput));
        _installHybridPopoverGlobalGuards(ui, pop);
        pop.querySelectorAll('.tv-hm-dynact').forEach((db) => {
            db.onclick = () => {
                dynChoice = db.getAttribute('data-act') || 'keep';
                pop.querySelectorAll('.tv-hm-dynact').forEach((b) => {
                    const act = b.getAttribute('data-act');
                    const on = act === dynChoice;
                    const c = act === 'discard' ? '#f23645' : '#8b5cf6';
                    b.style.borderColor = on ? c : border;
                    b.style.background = on ? c : cardBg;
                    b.style.color = on ? '#fff' : text;
                });
            };
        });

        const priceIn = pop.querySelector('#tv-hm-price');
        const btnOk = pop.querySelector('#tv-hm-confirm');
        const btnCancel = pop.querySelector('#tv-hm-cancel');
        const btnX = pop.querySelector('#tv-hm-x');
        const pickBtns = Array.from(pop.querySelectorAll('.tv-hm-pick'));
        const closePopover = () => hideHybridMergePopover(ui);
        let userEditedPrice = false;

        const setPicked = (pxVal, activeBtn = null) => {
            if (priceIn) priceIn.value = String(pxVal);
            pickBtns.forEach((b) => {
                const on = activeBtn ? (b === activeBtn) : (Number(b.getAttribute('data-px')) === Number(pxVal));
                b.style.borderColor = on ? '#7c3aed' : border;
                b.style.background = on ? 'rgba(124,58,237,0.14)' : cardBg;
                b.style.color = on ? '#7c3aed' : text;
            });
        };

        if (priceIn) {
            priceIn.oninput = () => {
                userEditedPrice = true;
                pickBtns.forEach((b) => {
                    const match = Number(b.getAttribute('data-px')) === Number(priceIn.value);
                    b.style.borderColor = match ? '#7c3aed' : border;
                    b.style.background = match ? 'rgba(124,58,237,0.14)' : cardBg;
                    b.style.color = match ? '#7c3aed' : text;
                });
            };
            priceIn.onkeydown = (ev) => {
                if (!ev) return;
                ev.stopPropagation();
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    btnOk?.click?.();
                } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    closePopover();
                }
            };
        }
        pop.onkeydown = (ev) => { if (ev) ev.stopPropagation(); };

        pickBtns.forEach((b) => {
            b.onclick = () => {
                userEditedPrice = false;
                setPicked(Number(b.getAttribute('data-px')), b);
            };
        });

        pop.querySelectorAll('.tv-hm-chk').forEach((chk) => {
            chk.onchange = () => {
                const selected = payload.candidates.filter((_, idx) => pop.querySelector(`.tv-hm-chk[data-idx="${idx}"]`)?.checked);
                if (btnOk) {
                    btnOk.disabled = selected.length < 2;
                    btnOk.style.opacity = selected.length < 2 ? '0.45' : '1';
                    btnOk.textContent = selected.length >= 2 ? `Merge ${selected.length}` : 'Pick 2+';
                }
                if (selected.length > 0) {
                    const lotsSum = selected.reduce((s, c) => s + Math.max(1e-6, c.lots), 0);
                    const avgPx = roundPx(selected.reduce((s, c) => s + Math.max(1e-6, c.lots) * c.targetPrice, 0) / lotsSum);
                    const avgBtn = pickBtns[0];
                    if (avgBtn) {
                        avgBtn.setAttribute('data-px', String(avgPx));
                        avgBtn.textContent = `Avg ${avgPx.toFixed(dec)}`;
                    }
                    if (!userEditedPrice) {
                        setPicked(avgPx, avgBtn);
                    }
                }
            };
        });

        btnX.onclick = closePopover;
        btnCancel.onclick = closePopover;
        btnOk.onclick = async () => {
            const selected = payload.candidates.filter((_, idx) => pop.querySelector(`.tv-hm-chk[data-idx="${idx}"]`)?.checked);
            const chosenPx = Number(priceIn && priceIn.value ? priceIn.value : payload.weightedAvgPrice);
            if (selected.length < 2 || !(chosenPx > 0)) return;
            btnOk.disabled = true;
            btnOk.textContent = 'Merging…';
            try {
                const poolIds = selected.filter(c => c.isPool && c.poolId).map(c => c.poolId);
                const rawTickets = selected.filter(c => !c.isPool).map(c => c.ticket);
                let res;
                if ((poolIds.length > 0 || payload.hasDynSl) && typeof window.TradingEngine.mergePoolExits === 'function') {
                    const selDyn = selected.find(c => c.dynSl)?.dynSl || dynRulesList[0] || null;
                    res = await window.TradingEngine.mergePoolExits({
                        symbol: payload.symbol,
                        role: payload.role,
                        ids: poolIds,
                        sourceTickets: rawTickets,
                        price: chosenPx,
                        dynAction: payload.role === 'sl' ? dynChoice : 'discard',
                        dynRule: selDyn,
                        avgSuggestedPrice: payload.weightedAvgPrice
                    });
                } else {
                    res = await window.TradingEngine.setMergedTarget({
                        id: payload.existingMtId,
                        symbol: payload.symbol,
                        role: payload.role,
                        price: chosenPx,
                        tickets: selected.map(c => c.ticket),
                        avgSuggestedPrice: payload.weightedAvgPrice
                    });
                }
                if (res && res.success === false) throw new Error(res.error || 'Merge failed');
                closePopover();
                ui.syncNativeChartLines?.();
                if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                ui.logActivity?.(`Merged ${payload.role.toUpperCase()}`, `${selected.length} exits @ ${chosenPx.toFixed(dec)} (${payload.feeLabel})`);
                window.FyersAPI?.showToast?.(`Merged ${selected.length} ${payload.role.toUpperCase()} orders into 1 exit @ ${chosenPx.toFixed(dec)}`, 'success');
            } catch (err) {
                btnOk.disabled = false;
                btnOk.textContent = `Merge ${selected.length}`;
                window.FyersAPI?.showToast?.(String(err?.message || err), 'error');
            }
        };
    }

    function maybePromptHybridProximityMerge(ui, { ticket = null, poolId = null, role, targetPrice, symbol } = {}) {
        const match = findHybridProximityMergeCandidates(ui, { ticket, poolId, role, targetPrice, symbol });
        if (!match) return false;
        openHybridMergePrompt(ui, match);
        return true;
    }

    function _formatMergedTargetCardText(ui, mt, symPositions) {
        const roleTag = mt.role === 'sl' ? 'SL' : 'TP';
        const posByTicket = new Map((symPositions || []).map(p => [String(p.ticket), p]));
        const tSet = new Set((mt.tickets || []).map(String));
        let estPnl = 0;
        let fullTicketLots = 0;
        if (Array.isArray(mt.allocations) && mt.allocations.length > 0) {
            for (const al of mt.allocations) {
                const p = posByTicket.get(String(al.ticket));
                if (!p) continue;
                fullTicketLots += Number(p.lots || 0);
                if (typeof ui._estimatePositionPnlAtPrice === 'function') {
                    estPnl += Number(ui._estimatePositionPnlAtPrice({ ...p, lots: Number(al.lots || p.lots || 0) }, mt.price) || 0);
                }
            }
        } else {
            for (const p of (symPositions || [])) {
                if (!tSet.has(String(p.ticket))) continue;
                fullTicketLots += Number(p.lots || 0);
                if (typeof ui._estimatePositionPnlAtPrice === 'function') {
                    estPnl += Number(ui._estimatePositionPnlAtPrice(p, mt.price) || 0);
                }
            }
        }
        const cSym = typeof ui._getCurrencySymbol === 'function' ? ui._getCurrencySymbol() : '$';
        const sign = estPnl >= 0 ? '+' : '-';
        const dynBadge = (mt.role === 'sl' && mt.dynSl && Number(mt.dynSl.trigger_price || 0) > 0) ? ' ⚡' : '';
        const stealthBadge = mt.hideTarget ? ' 🥷' : '';
        const headLabel = mt.isPoolExit
            ? `POOL ${roleTag} · ${Number(mt.lots || 0)}`
            : `MT ${roleTag} ×${tSet.size}`;
        return `${headLabel}${dynBadge}${stealthBadge} (${sign}${cSym}${Math.abs(estPnl).toFixed(2)})`;
    }

    function syncMergedTargetChartLines(ui, chart, epoch, symClean) {
        if (!ui) return;
        if (!ui._mergedTargetLines) ui._mergedTargetLines = new Map();
        const isHybrid = Boolean(window.TradingEngine && window.TradingEngine.isHybridMode && window.TradingEngine.isHybridMode(ui.currentSymbol));
        const activeMts = (isHybrid && window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function')
            ? (window.TradingEngine.getMergedTargets(ui.currentSymbol) || [])
            : [];
        const activeKeys = new Set(activeMts.map(mt => `mt_${mt.id}`));

        for (const [k, data] of ui._mergedTargetLines.entries()) {
            if (!activeKeys.has(k) || !chart) {
                data.destroyed = true;
                try { if (data.tpLine) data.tpLine.remove(); } catch (_) {}
                try { if (data.slLine) data.slLine.remove(); } catch (_) {}
                ui._mergedTargetLines.delete(k);
            }
        }
        if (!chart || activeMts.length === 0) return;

        const engineSymPos = (window.TradingEngine && window.TradingEngine.getActiveBrokerKey?.(ui.currentSymbol) === 'paper' && window.PaperTrading)
            ? (typeof window.PaperTrading.getPositionsForChart === 'function' ? window.PaperTrading.getPositionsForChart(ui.currentSymbol) : window.PaperTrading.getPositions())
            : (Array.isArray(ui.positions) ? ui.positions : []);
        const symPos = (Array.isArray(engineSymPos) && engineSymPos.length) ? engineSymPos : (Array.isArray(ui.positions) ? ui.positions : []);
        for (const mt of activeMts) {
            const mtKey = `mt_${mt.id}`;
            const isTp = mt.role !== 'sl';
            const lineRoleProp = isTp ? 'tpLine' : 'slLine';
            const repPos = symPos.find(p => (mt.tickets || []).map(String).includes(String(p.ticket))) || {};
            const synthPos = {
                ...repPos,
                ticket: mtKey,
                symbol: mt.symbol || ui.currentSymbol,
                type: mt.side || repPos.type || 'BUY',
                lots: Number(mt.lots || 0),
                tp: isTp ? Number(mt.price) : 0,
                sl: isTp ? 0 : Number(mt.price),
                _mergedTarget: mt
            };
            let data = ui._mergedTargetLines.get(mtKey);
            if (!data) {
                data = {
                    isMergedTargetEntry: true,
                    mergedTarget: mt,
                    pos: synthPos,
                    posLine: null,
                    tpLine: null,
                    slLine: null,
                    dynSlLine: null,
                    destroyed: false,
                    creating: false,
                    configured: false
                };
                ui._mergedTargetLines.set(mtKey, data);
            } else {
                data.mergedTarget = mt;
                data.pos = synthPos;
            }

            const applyMtProps = (lineObj) => {
                if (!lineObj || data.destroyed) return;
                const col = isTp ? '#089981' : '#f97316';
                const qtyStr = typeof ui._formatPositionQuantityLabel === 'function'
                    ? ui._formatPositionQuantityLabel(synthPos)
                    : `${mt.side === 'SELL' ? '-' : '+'}${mt.lots}`;
                const txt = _formatMergedTargetCardText(ui, mt, symPos);
                const matchLabel = (Array.isArray(mt.pinnedTickets) && mt.pinnedTickets.length > 0) ? 'Pinned → FIFO' : 'FIFO';
                const tip = `${mt.isPoolExit ? 'Pool' : 'Merged'} ${mt.role.toUpperCase()} (${mt.lots} lots · ${matchLabel})${mt.dynSl ? ' ⚡ DynSL' : ''} — Drag to move · Click to split/pin`;
                if (!data.configured) {
                    data.configured = true;
                    if (isTp) data.tpConfigured = true;
                    else data.slConfigured = true;
                    lineObj
                        .setDirection(mt.side === 'BUY' ? 'sell' : 'buy')
                        .setLineStyle(1)
                        .setLineWidth(1)
                        .setExtendLeft(true);
                    try { if (typeof lineObj.setLineLength === 'function') lineObj.setLineLength(16, 'pixel'); } catch (_) {}
                    lineObj
                        .setCancelTooltip('')
                        .setModifyTooltip(tip)
                        .setCancellable(true)
                        .setEditable(true)
                        .onMove(() => {
                            const np = Number(lineObj.getPrice() || 0);
                            if (np > 0 && window.TradingEngine?.modifyMergedTarget) {
                                window.TradingEngine.modifyMergedTarget({ id: mt.id, price: np, symbol: mt.symbol });
                                ui.syncNativeChartLines?.();
                                maybePromptHybridProximityMerge(ui, { poolId: mt.id, role: mt.role, targetPrice: np, symbol: mt.symbol });
                            }
                        })
                        .onCancel(() => {
                            openMergedTargetEditor(ui, data, lineObj, { isDelete: true });
                        });
                    ui._styleOrderTargetLine?.(lineObj, col, 1);
                }
                const mtSum = (window.TradingEngine && typeof window.TradingEngine.getExitPoolSummary === 'function')
                    ? window.TradingEngine.getExitPoolSummary(mt.symbol)
                    : null;
                const freeLotsNow = mtSum && mtSum[mt.role] ? Math.max(0, Math.round(Number(mtSum[mt.role].remainingFreeLots || 0) * 1e6) / 1e6) : 0;
                const freeHint = freeLotsNow > 1e-6 ? ` · Click +${freeLotsNow} to add free qty` : '';
                const tipWithFree = `${tip}${freeHint}`;
                try {
                    lineObj._tvMergedTargetId = mt.id;
                    let dirtyMt = false;
                    if (data.lastPx !== mt.price) { lineObj.setPrice(mt.price); data.lastPx = mt.price; dirtyMt = true; }
                    if (data.lastTxt !== txt) { lineObj.setText(txt); data.lastTxt = txt; dirtyMt = true; }
                    if (data.lastQty !== qtyStr) { lineObj.setQuantity(qtyStr); data.lastQty = qtyStr; dirtyMt = true; }
                    if (data.lastFreeLots !== freeLotsNow) {
                        data.lastFreeLots = freeLotsNow;
                        try { lineObj.setModifyTooltip(tipWithFree); } catch (_) {}
                        dirtyMt = true;
                    }
                    if (dirtyMt) ui._forceLineRedraw?.(lineObj);
                } catch (_) {}
                if (!lineObj._tvOrderRendererPatched || String(lineObj._tvGroupTicket) !== mtKey) {
                    ui._patchLineOrderIdCanvasRenderer?.(lineObj, mtKey, null, mt.role);
                }
            };
            data._applyMergedTargetProps = () => applyMtProps(data[lineRoleProp]);

            const existingLine = data[lineRoleProp];
            if (!existingLine && !data.creating) {
                data.creating = true;
                chart.createOrderLine().then((lineObj) => {
                    data.creating = false;
                    if (!lineObj) return;
                    if (data.destroyed || epoch !== ui._lineEpoch || ui._mergedTargetLines.get(mtKey) !== data) {
                        try { lineObj.remove(); } catch (_) {}
                        return;
                    }
                    ui._markLineNonPersistent?.(lineObj);
                    data[lineRoleProp] = lineObj;
                    data.configured = false;
                    if (isTp) data.tpConfigured = false;
                    else data.slConfigured = false;
                    data.lastPx = null;
                    data.lastTxt = null;
                    data.lastQty = null;
                    data.lastFreeLots = null;
                    applyMtProps(lineObj);
                    ui._refreshOrderGroupHighlight?.();
                    ui._scheduleLayoutOverlappingLines?.(40);
                }).catch(() => { data.creating = false; });
            } else if (existingLine) {
                applyMtProps(existingLine);
            }
        }
    }

    function openMergedTargetEditor(ui, data, lineObj, opts = {}) {
        if (!ui || !data || !data.mergedTarget) return;
        const mt = data.mergedTarget;
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(mt.symbol) : 2;
        const isDel = Boolean(opts.isDelete);
        ui._pendingTargetConfirm = {
            actionType: isDel ? 'delete_merged_target' : 'modify_merged_target',
            _openedAt: Date.now(),
            key: `mt:${mt.id}:${isDel ? 'del' : 'edit'}`,
            ticket: `mt_${mt.id}`,
            mergedTargetId: mt.id,
            mergedTarget: mt,
            data,
            fallbackPos: data.pos,
            lineObj: lineObj || data.tpLine || data.slLine,
            field: mt.role,
            isTpEdit: mt.role !== 'sl',
            isDelete: isDel,
            prevPrice: Number(mt.price || 0),
            nextPrice: isDel ? 0 : Number(mt.price || 0),
            mode: 'edit',
            status: 'idle',
            statusText: '',
            decimals: dec
        };
        ui._renderTargetConfirmBar?.();
    }

    async function executeMergedTargetConfirmAction(ui, pending) {
        if (!ui || !pending || !pending.mergedTargetId || !window.TradingEngine) return false;
        pending.status = 'sending';
        pending.statusText = pending.isDelete || pending.nextPrice === 0 ? 'Clearing…' : 'Updating…';
        ui._renderTargetConfirmBar?.();
        try {
            if (pending.isDelete || pending.nextPrice === 0) {
                await window.TradingEngine.deleteMergedTarget({ id: pending.mergedTargetId, symbol: pending.mergedTarget?.symbol });
                pending.status = 'done';
                pending.statusText = 'Cleared';
            } else {
                const sym = pending.mergedTarget?.symbol || ui.currentSymbol;
                const rounded = ui._roundTargetPrice?.(pending.nextPrice, sym) || Number(pending.nextPrice);
                await window.TradingEngine.modifyMergedTarget({ id: pending.mergedTargetId, price: rounded, symbol: sym });
                pending.status = 'done';
                pending.statusText = 'Updated';
            }
            ui.syncNativeChartLines?.();
            ui._renderTargetConfirmBar?.();
            setTimeout(() => {
                if (ui._pendingTargetConfirm === pending) ui._dismissTargetConfirmBar?.({ revert: false });
            }, 900);
            return true;
        } catch (err) {
            pending.status = 'error';
            pending.statusText = String(err?.message || err);
            ui._renderTargetConfirmBar?.();
            return false;
        }
    }

    function openProtectionModalImpl(ui, pos, opts = {}) {
        let modal = document.getElementById(ui.settingsModalId);
        if (!modal) {
            modal = document.createElement('div');
            modal.id = ui.settingsModalId;
            document.body.appendChild(modal);
        }

        const theme = ui.getTheme();
        const isBuy = String(pos.type || 'BUY').toUpperCase() === 'BUY';
        const decimals = ui._getSymbolDecimals(pos.symbol);
        const curRule = ui._getDynamicSlRuleForPos(pos);
        const defTfInfo = ui._getDefaultDynamicSlTimeframe(pos);
        const selectedTf = (curRule && curRule.timeframe) ? ui._normalizeDynTf(curRule.timeframe) : defTfInfo.timeframe;
        const dynEnabledInit = Boolean(curRule || opts.focusDynSl);
        let exitMode = (curRule && curRule.exit_mode === 'specific_price') ? 'specific_price' : 'market';
        let exitPreset = (curRule && curRule.exit_preset && curRule.exit_preset !== 'market') ? curRule.exit_preset : 'last_candle_close';
        let wickTrailInit = curRule ? (curRule.wick_trail !== false) : true;
        if (!wickTrailInit && exitPreset === 'final_trigger') exitPreset = 'initial_trigger';
        const initTriggerVal = (curRule && Number(curRule.trigger_price) > 0)
            ? Number(curRule.trigger_price).toFixed(decimals)
            : (Number(pos.sl) > 0 ? Number(pos.sl).toFixed(decimals) : '');
        const c2cPrice = ui._estimateCostToCostPrice(pos);
        const openPriceRounded = ui._roundTargetPrice(Number(pos.open_price || 0), pos.symbol);
        const initExitCustomVal = (curRule && Number(curRule.exit_price) > 0)
            ? Number(curRule.exit_price).toFixed(decimals)
            : (openPriceRounded > 0 ? openPriceRounded.toFixed(decimals) : '');

        const tfList = [
            ['1', '1m'], ['3', '3m'], ['5', '5m'], ['15', '15m'], ['30', '30m'],
            ['60', '1H'], ['240', '4H'], ['D', '1D']
        ];
        if (!tfList.some(([v]) => v === selectedTf)) tfList.unshift([selectedTf, ui._formatDynTfLabel(selectedTf)]);
        const tfSourceHint = defTfInfo.source === 'entry'
            ? `Default: Entry TF (${ui._formatDynTfLabel(defTfInfo.timeframe)})`
            : `Default: Chart TF (${ui._formatDynTfLabel(defTfInfo.timeframe)})`;

        modal.style.cssText = `
            position: fixed;
            top: 0; left: 0; right: 0; bottom: 0;
            background: rgba(0,0,0,0.45);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 100000;
            font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
        `;

        modal.innerHTML = `
            <div style="
                background: ${theme.panelBg};
                border: 1px solid ${theme.border};
                border-radius: 10px;
                width: 390px;
                max-width: calc(100vw - 24px);
                box-shadow: 0 12px 32px rgba(0,0,0,0.3);
                overflow: hidden;
            ">
                <div style="padding: 12px 16px; border-bottom: 1px solid ${theme.border}; display: flex; justify-content: space-between; align-items: center;">
                    <strong style="color: ${theme.text}; font-size: 13.5px;">Modify Position Protection</strong>
                    <button id="tv-prot-close" style="background: transparent; border: none; font-size: 14px; color: ${theme.textMuted}; cursor: pointer;">✕</button>
                </div>
                <div style="padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; font-size: 12px; max-height: 82vh; overflow-y: auto;">
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="color: ${theme.textMuted};">Ticket #${pos.ticket} · Entry ${openPriceRounded.toFixed(decimals)}</span>
                        <strong style="color: ${isBuy ? '#2962ff' : '#f23645'};">${pos.type} ${pos.lots} ${pos.symbol}</strong>
                    </div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                        <div>
                            <label style="display: block; margin-bottom: 4px; color: ${theme.textMuted}; font-weight: 600;">Take Profit</label>
                            <input type="number" id="tv-prot-tp-in" step="any" value="${ui._getEffectiveTargetPrice(pos, 'tp') || ''}" placeholder="0.00 (None)" style="width: 100%; box-sizing: border-box; border: 1px solid ${theme.border}; border-radius: 4px; padding: 6px 8px; font-size: 12px; outline: none; background: ${theme.inputBg}; color: ${theme.text};">
                            <label style="display: inline-flex; align-items: center; gap: 5px; margin-top: 5px; cursor: pointer; font-size: 11px; color: #0d9488; font-weight: 600;">
                                <input type="checkbox" id="tv-prot-hide-tp" ${(() => { const sr = ui._getStealthRuleForPos(pos); return (sr ? Boolean(sr.hide_tp) : ui._isGlobalStealthEnabled()) ? 'checked' : ''; })()} style="accent-color: #0d9488; width: 13px; height: 13px; cursor: pointer;" />
                                ${(window.TVOrderUI && window.TVOrderUI.ICONS.stealth) || ''}<span>Hide TP from broker</span>
                            </label>
                        </div>
                        <div>
                            <label id="tv-prot-sl-label" style="display: block; margin-bottom: 4px; color: #f97316; font-weight: 600;">Hard MT5 SL</label>
                            <input type="number" id="tv-prot-sl-in" step="any" value="${ui._getEffectiveTargetPrice(pos, 'sl') || ''}" placeholder="0.00 (None)" style="width: 100%; box-sizing: border-box; border: 1px solid #f97316; border-radius: 4px; padding: 6px 8px; font-size: 12px; outline: none; background: ${theme.inputBg}; color: ${theme.text};">
                            <label style="display: inline-flex; align-items: center; gap: 5px; margin-top: 5px; cursor: pointer; font-size: 11px; color: #0d9488; font-weight: 600;">
                                <input type="checkbox" id="tv-prot-hide-sl" ${(() => { const sr = ui._getStealthRuleForPos(pos); return (sr ? Boolean(sr.hide_sl) : ui._isGlobalStealthEnabled()) ? 'checked' : ''; })()} style="accent-color: #0d9488; width: 13px; height: 13px; cursor: pointer;" />
                                ${(window.TVOrderUI && window.TVOrderUI.ICONS.stealth) || ''}<span>Hide SL from broker</span>
                            </label>
                        </div>
                    </div>

                    <div style="margin-top: 2px; padding: 10px; border: 1px solid rgba(139,92,246,0.4); border-radius: 6px; background: rgba(139,92,246,0.06);">
                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                            <label style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-weight: 700; color: ${theme.text};">
                                <input type="checkbox" id="tv-prot-dyn-enable" ${dynEnabledInit ? 'checked' : ''} style="accent-color: #8b5cf6; width: 14px; height: 14px; cursor: pointer;" />
                                <span>Dynamic SL (Candle Close)</span>
                            </label>
                            ${curRule ? `<span style="font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 3px; background: rgba(139,92,246,0.18); color: #8b5cf6;">${curRule.state === 'awaiting_exit_price' ? 'Awaiting Exit' : 'Armed'}</span>` : ''}
                        </div>
                        <div id="tv-prot-dyn-body" style="display: ${dynEnabledInit ? 'flex' : 'none'}; flex-direction: column; gap: 8px; margin-top: 9px;">
                            <div style="display: grid; grid-template-columns: 1.25fr 0.75fr; gap: 8px;">
                                <div>
                                    <label style="display: block; margin-bottom: 3px; font-size: 11px; color: ${theme.textMuted}; font-weight: 600;">Close ${isBuy ? 'Below' : 'Above'} Trigger Price</label>
                                    <input type="number" id="tv-prot-dyn-trigger" step="any" value="${initTriggerVal}" placeholder="Trigger price" style="width: 100%; box-sizing: border-box; border: 1px solid #8b5cf6; border-radius: 4px; padding: 5px 8px; font-size: 12px; font-weight: 600; outline: none; background: ${theme.inputBg}; color: ${theme.text};">
                                </div>
                                <div>
                                    <label style="display: block; margin-bottom: 3px; font-size: 11px; color: ${theme.textMuted}; font-weight: 600;">Timeframe</label>
                                    <select id="tv-prot-dyn-tf" style="width: 100%; box-sizing: border-box; border: 1px solid ${theme.border}; border-radius: 4px; padding: 5px 6px; font-size: 12px; font-weight: 600; outline: none; background: ${theme.inputBg}; color: ${theme.text};">
                                        ${tfList.map(([v, l]) => `<option value="${v}"${v === selectedTf ? ' selected' : ''}>${l}</option>`).join('')}
                                    </select>
                                </div>
                            </div>
                            <div style="font-size: 10.5px; color: ${theme.textMuted}; margin-top: -4px;">${tfSourceHint}</div>
                            <label style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 11px; font-weight: 600; color: ${theme.text};" title="If a candle wicks past trigger without closing beyond it, shift next trigger to that candle's low (BUY) / high (SELL) and adjust 1x Safety SL automatically">
                                <input type="checkbox" id="tv-prot-dyn-wick" ${wickTrailInit ? 'checked' : ''} style="accent-color: #8b5cf6; width: 13px; height: 13px; cursor: pointer;" />
                                <span>Follow Wick (shift trigger to lowest low / highest high until closed beyond)</span>
                            </label>
                            <div>
                                <label style="display: block; margin-bottom: 4px; font-size: 11px; color: ${theme.textMuted}; font-weight: 600;">When Candle Closes Beyond Trigger</label>
                                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px;">
                                    <button type="button" id="tv-prot-mode-mkt" style="padding: 5px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; cursor: pointer; border: 1px solid ${exitMode === 'market' ? '#8b5cf6' : theme.border}; background: ${exitMode === 'market' ? '#8b5cf6' : 'transparent'}; color: ${exitMode === 'market' ? '#fff' : theme.text};">Execute at Market</button>
                                    <button type="button" id="tv-prot-mode-px" style="padding: 5px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; cursor: pointer; border: 1px solid ${exitMode === 'specific_price' ? '#8b5cf6' : theme.border}; background: ${exitMode === 'specific_price' ? '#8b5cf6' : 'transparent'}; color: ${exitMode === 'specific_price' ? '#fff' : theme.text};">Specific Exit Price</button>
                                </div>
                            </div>
                            <div id="tv-prot-dyn-px-wrap" style="display: ${exitMode === 'specific_price' ? 'flex' : 'none'}; flex-direction: column; gap: 6px;">
                                <div id="tv-prot-dyn-presets" style="display: flex; flex-wrap: wrap; gap: 4px;">
                                    ${[
                                        ['last_candle_close', 'Last Close'],
                                        ...(wickTrailInit ? [['initial_trigger', 'Init Trig'], ['final_trigger', 'Final Trig']] : [['initial_trigger', 'Trigger Price']]),
                                        ['cost_to_cost', `Cost2Cost (${c2cPrice.toFixed(decimals)})`],
                                        ['initial_entry', `Entry (${openPriceRounded.toFixed(decimals)})`],
                                        ['custom', 'Custom']
                                    ].map(([pKey, pLbl]) => `<button type="button" class="tv-prot-preset-btn" data-preset="${pKey}" style="padding: 3px 7px; border-radius: 3px; font-size: 10.5px; font-weight: 600; cursor: pointer; border: 1px solid ${exitPreset === pKey ? '#8b5cf6' : theme.border}; background: ${exitPreset === pKey ? 'rgba(139,92,246,0.2)' : 'transparent'}; color: ${exitPreset === pKey ? '#8b5cf6' : theme.text};">${pLbl}</button>`).join('')}
                                </div>
                                <div id="tv-prot-dyn-exit-custom-wrap" style="display: ${exitPreset === 'custom' ? 'block' : 'none'};">
                                    <input type="number" id="tv-prot-dyn-exit-in" step="any" value="${initExitCustomVal}" placeholder="Custom exit price" style="width: 100%; box-sizing: border-box; border: 1px solid #8b5cf6; border-radius: 4px; padding: 5px 8px; font-size: 12px; outline: none; background: ${theme.inputBg}; color: ${theme.text};">
                                </div>
                                <div id="tv-prot-hardsl-note" style="font-size: 10.5px; color: #f59e0b; font-weight: 600;">Requires Safety Hard MT5 SL in "Hard MT5 SL" field above before saving.</div>
                            </div>
                            <div id="tv-prot-dyn-err" style="display: none; font-size: 11px; color: #f23645; font-weight: 600;"></div>
                        </div>
                    </div>

                    <div id="tv-prot-stealth-logs-wrap" style="margin-top: 2px; padding: 8px 10px; border: 1px solid rgba(13,148,136,0.35); border-radius: 6px; background: rgba(13,148,136,0.05);">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 5px;">
                            <span style="font-size: 11px; font-weight: 700; color: #0d9488;">🥷 Stealth Arm / Disarm History (#${pos.ticket})</span>
                            <span id="tv-prot-stealth-vol" style="font-size: 10px; color: ${theme.textMuted};"></span>
                        </div>
                        <div id="tv-prot-stealth-logs" style="max-height: 110px; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; font-size: 10.5px;"></div>
                    </div>

                    <div style="display: flex; gap: 8px; margin-top: 4px;">
                        <button type="button" id="tv-prot-cancel" style="flex: 1; padding: 7px; background: transparent; border: 1px solid ${theme.border}; border-radius: 4px; color: ${theme.text}; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px;">${(window.TVOrderUI && window.TVOrderUI.ICONS.undo) || ''}<span>Cancel</span></button>
                        <button type="button" id="tv-prot-save" style="flex: 1.3; padding: 7px; background: #2962ff; border: none; border-radius: 4px; color: #fff; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px;">${(window.TVOrderUI && window.TVOrderUI.ICONS.check) || ''}<span>Save Protection</span></button>
                    </div>
                </div>
            </div>
        `;

        const close = () => { modal.style.display = 'none'; };
        const dynCheck = modal.querySelector('#tv-prot-dyn-enable');
        const dynBody = modal.querySelector('#tv-prot-dyn-body');
        const btnMkt = modal.querySelector('#tv-prot-mode-mkt');
        const btnPx = modal.querySelector('#tv-prot-mode-px');
        const pxWrap = modal.querySelector('#tv-prot-dyn-px-wrap');
        const customExitWrap = modal.querySelector('#tv-prot-dyn-exit-custom-wrap');
        const slLabel = modal.querySelector('#tv-prot-sl-label');
        const dynErrEl = modal.querySelector('#tv-prot-dyn-err');
        const wickCheck = modal.querySelector('#tv-prot-dyn-wick');
        const presetsWrap = modal.querySelector('#tv-prot-dyn-presets');

        const rebuildDynPresetButtons = () => {
            if (!presetsWrap) return;
            const wickOn = Boolean(wickCheck && wickCheck.checked);
            if (!wickOn && exitPreset === 'final_trigger') exitPreset = 'initial_trigger';
            const items = [
                ['last_candle_close', 'Last Close'],
                ...(wickOn ? [['initial_trigger', 'Init Trig'], ['final_trigger', 'Final Trig']] : [['initial_trigger', 'Trigger Price']]),
                ['cost_to_cost', `Cost2Cost (${c2cPrice.toFixed(decimals)})`],
                ['initial_entry', `Entry (${openPriceRounded.toFixed(decimals)})`],
                ['custom', 'Custom']
            ];
            presetsWrap.innerHTML = items.map(([pKey, pLbl]) => `<button type="button" class="tv-prot-preset-btn" data-preset="${pKey}" style="padding: 3px 7px; border-radius: 3px; font-size: 10.5px; font-weight: 600; cursor: pointer; border: 1px solid ${exitPreset === pKey ? '#8b5cf6' : theme.border}; background: ${exitPreset === pKey ? 'rgba(139,92,246,0.2)' : 'transparent'}; color: ${exitPreset === pKey ? '#8b5cf6' : theme.text};">${pLbl}</button>`).join('');
            presetsWrap.querySelectorAll('.tv-prot-preset-btn').forEach(btn => {
                btn.onclick = () => {
                    exitPreset = btn.getAttribute('data-preset') || 'custom';
                    refreshDynModalState();
                };
            });
        };

        const refreshDynModalState = () => {
            const enabled = Boolean(dynCheck && dynCheck.checked);
            if (dynBody) dynBody.style.display = enabled ? 'flex' : 'none';
            if (btnMkt) {
                btnMkt.style.borderColor = exitMode === 'market' ? '#8b5cf6' : theme.border;
                btnMkt.style.background = exitMode === 'market' ? '#8b5cf6' : 'transparent';
                btnMkt.style.color = exitMode === 'market' ? '#fff' : theme.text;
            }
            if (btnPx) {
                btnPx.style.borderColor = exitMode === 'specific_price' ? '#8b5cf6' : theme.border;
                btnPx.style.background = exitMode === 'specific_price' ? '#8b5cf6' : 'transparent';
                btnPx.style.color = exitMode === 'specific_price' ? '#fff' : theme.text;
            }
            if (pxWrap) pxWrap.style.display = exitMode === 'specific_price' ? 'flex' : 'none';
            if (customExitWrap) customExitWrap.style.display = (exitMode === 'specific_price' && exitPreset === 'custom') ? 'block' : 'none';
            if (slLabel) {
                slLabel.textContent = (enabled && exitMode === 'specific_price') ? 'Safety Hard MT5 SL *' : 'Hard MT5 SL';
                slLabel.style.color = (enabled && exitMode === 'specific_price') ? '#f23645' : theme.textMuted;
            }
            modal.querySelectorAll('.tv-prot-preset-btn').forEach(btn => {
                const active = btn.getAttribute('data-preset') === exitPreset;
                btn.style.borderColor = active ? '#8b5cf6' : theme.border;
                btn.style.background = active ? 'rgba(139,92,246,0.2)' : 'transparent';
                btn.style.color = active ? '#8b5cf6' : theme.text;
            });
        };

        const slIn = modal.querySelector('#tv-prot-sl-in');
        const dynTrigIn = modal.querySelector('#tv-prot-dyn-trigger');
        let slUserEdited = ui._isCustomHardSlLocked(pos);
        const maybeAutofillSafetyHardSl = () => {
            if (slUserEdited || !(dynCheck && dynCheck.checked)) return;
            const curTrig = parseFloat((dynTrigIn || {}).value) || 0;
            const defHard = ui._computeDefaultSafetyHardSl(pos, curTrig);
            if (defHard > 0 && slIn) {
                slIn.value = defHard.toFixed(decimals);
            }
        };
        if (slIn) {
            slIn.oninput = () => {
                const v = parseFloat(slIn.value) || 0;
                slUserEdited = v > 0;
            };
        }
        if (dynTrigIn) dynTrigIn.oninput = () => maybeAutofillSafetyHardSl();

        if (dynCheck) dynCheck.onchange = () => { maybeAutofillSafetyHardSl(); refreshDynModalState(); };
        if (wickCheck) wickCheck.onchange = () => { rebuildDynPresetButtons(); refreshDynModalState(); };
        if (btnMkt) btnMkt.onclick = () => { exitMode = 'market'; maybeAutofillSafetyHardSl(); refreshDynModalState(); };
        if (btnPx) btnPx.onclick = () => { exitMode = 'specific_price'; maybeAutofillSafetyHardSl(); refreshDynModalState(); };
        modal.querySelectorAll('.tv-prot-preset-btn').forEach(btn => {
            btn.onclick = () => {
                exitPreset = btn.getAttribute('data-preset') || 'custom';
                refreshDynModalState();
            };
        });
        refreshDynModalState();

        modal.querySelector('#tv-prot-close').onclick = close;
        modal.querySelector('#tv-prot-cancel').onclick = close;

        const renderModalStealthLogs = (logs) => {
            const logsBox = modal.querySelector('#tv-prot-stealth-logs');
            const volTag = modal.querySelector('#tv-prot-stealth-vol');
            const wrap = modal.querySelector('#tv-prot-stealth-logs-wrap');
            const sRuleCur = ui._getStealthRuleForPos(pos);
            if (volTag) {
                volTag.textContent = (sRuleCur && sRuleCur.arm_dist)
                    ? `buf ±${sRuleCur.arm_dist} (${sRuleCur.vol_source || 'hybrid'})`
                    : '';
            }
            const list = Array.isArray(logs) ? [...logs].reverse() : [];
            if (wrap && !sRuleCur && list.length === 0) {
                wrap.style.display = 'none';
                return;
            }
            if (wrap) wrap.style.display = 'block';
            if (!logsBox) return;
            if (list.length === 0) {
                logsBox.innerHTML = `<span style="color:${theme.textMuted};">No arm/disarm transitions recorded yet for #${pos.ticket}.</span>`;
                return;
            }
            logsBox.innerHTML = list.slice(0, 30).map(ev => {
                const tsMs = Number(ev.ts || 0) * 1000;
                const tStr = tsMs > 0 ? new Date(tsMs).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '--:--:--';
                const eName = String(ev.event || '');
                const col = eName.includes('armed') ? '#089981' : (eName.includes('rehidden') ? '#8b5cf6' : (eName.includes('fail') || eName.includes('gap') ? '#f23645' : theme.textMuted));
                return `<div style="display:flex;gap:6px;align-items:flex-start;line-height:1.3;border-bottom:1px solid ${theme.border};padding-bottom:2px;">
                    <span style="color:${theme.textMuted};font-variant-numeric:tabular-nums;flex-shrink:0;">${ui._escHtml(tStr)}</span>
                    <span style="color:${col};font-weight:700;flex-shrink:0;">[${ui._escHtml(ev.leg || 'RULE')}]</span>
                    <span style="color:${theme.text};word-break:break-word;">${ui._escHtml(ev.message || eName)}</span>
                </div>`;
            }).join('');
        };
        renderModalStealthLogs(window.MT5API && typeof window.MT5API.getStealthLogs === 'function' ? window.MT5API.getStealthLogs(pos.ticket) : []);
        if (window.MT5API && typeof window.MT5API.fetchStealthLogs === 'function') {
            window.MT5API.fetchStealthLogs({ ticket: pos.ticket, accountId: pos.account_id, limit: 80 })
                .then(res => { if (modal.style.display !== 'none') renderModalStealthLogs(res && res.logs); })
                .catch(() => {});
        }
        modal.querySelector('#tv-prot-save').onclick = async () => {
            const saveBtn = modal.querySelector('#tv-prot-save');
            const newTp = parseFloat(modal.querySelector('#tv-prot-tp-in').value) || 0;
            const newSl = parseFloat(modal.querySelector('#tv-prot-sl-in').value) || 0;
            const hideTpCheck = modal.querySelector('#tv-prot-hide-tp');
            const hideSlCheck = modal.querySelector('#tv-prot-hide-sl');
            const wantHideTp = newTp > 0 && Boolean(hideTpCheck && hideTpCheck.checked);
            const wantHideSl = newSl > 0 && Boolean(hideSlCheck && hideSlCheck.checked);
            const dynOn = Boolean(dynCheck && dynCheck.checked);
            const dynTrig = parseFloat((modal.querySelector('#tv-prot-dyn-trigger') || {}).value) || 0;
            const dynTf = (modal.querySelector('#tv-prot-dyn-tf') || {}).value || selectedTf;
            const dynCustomExit = parseFloat((modal.querySelector('#tv-prot-dyn-exit-in') || {}).value) || 0;

            if (dynErrEl) { dynErrEl.style.display = 'none'; dynErrEl.textContent = ''; }
            if (dynOn) {
                if (!(dynTrig > 0)) {
                    if (dynErrEl) { dynErrEl.style.display = 'block'; dynErrEl.textContent = 'Enter a valid Dynamic SL trigger price.'; }
                    return;
                }
                if (exitMode === 'specific_price' && !(newSl > 0)) {
                    if (dynErrEl) { dynErrEl.style.display = 'block'; dynErrEl.textContent = 'Safety Hard MT5 SL is required when exiting at a specific price.'; }
                    return;
                }
                if (exitMode === 'specific_price' && exitPreset === 'custom' && !(dynCustomExit > 0)) {
                    if (dynErrEl) { dynErrEl.style.display = 'block'; dynErrEl.textContent = 'Enter a valid custom exit price.'; }
                    return;
                }
            }

            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = 'Updating...';
            }
            let didSave = false;
            try {
                if (window.TradingEngine) {
                    const prevEffTp = ui._getEffectiveTargetPrice(pos, 'tp');
                    const prevEffSl = ui._getEffectiveTargetPrice(pos, 'sl');
                    const sRule = ui._getStealthRuleForPos(pos);
                    const tpChanged = Math.abs(newTp - prevEffTp) > 1e-9 || (wantHideTp !== Boolean(sRule && sRule.hide_tp));
                    const slChanged = Math.abs(newSl - prevEffSl) > 1e-9 || (wantHideSl !== Boolean(sRule && sRule.hide_sl));
                    if (tpChanged || slChanged || (!dynOn && !curRule)) {
                        const res = await window.TradingEngine.modifyPosition({
                            ticket: pos.ticket,
                            tp: newTp,
                            sl: newSl,
                            hideTp: wantHideTp,
                            hideSl: wantHideSl,
                            accountId: pos.account_id
                        });
                        if (!res || res.success === false) {
                            throw new Error((res && res.error) ? res.error : 'Broker rejected SL/TP update');
                        }
                        const via = res.transport === 'websocket' ? `WS · ${res.latencyMs || 0}ms` : 'HTTP';
                        ui.logActivity('Position Modified', `Ticket #${pos.ticket} TP: ${newTp || 'None'}${wantHideTp ? ' (🥷)' : ''}, SL: ${newSl || 'None'}${wantHideSl ? ' (🥷)' : ''} (${via})`);
                        if (!dynOn && slChanged) {
                            if (newSl > 0) ui._setCustomHardSlLocked(pos.ticket, true);
                            else ui._setCustomHardSlLocked(pos.ticket, false);
                        }
                    }

                    if (dynOn) {
                        const dynRes = await window.TradingEngine.setDynamicSlRule({
                            accountId: pos.account_id,
                            ticket: pos.ticket,
                            symbol: pos.symbol,
                            triggerPrice: ui._roundTargetPrice(dynTrig, pos.symbol),
                            timeframe: dynTf,
                            fallbackTimeframe: ui._getActiveChartResolution(),
                            exitMode,
                            exitPreset: exitMode === 'specific_price' ? exitPreset : 'market',
                            exitPrice: (exitMode === 'specific_price' && exitPreset === 'custom')
                                ? ui._roundTargetPrice(dynCustomExit, pos.symbol)
                                : 0,
                            hardSl: newSl > 0 ? ui._roundTargetPrice(newSl, pos.symbol) : 0,
                            digits: decimals,
                            wickTrail: wickCheck ? Boolean(wickCheck.checked) : true,
                            hardSlLocked: Boolean(slUserEdited && newSl > 0),
                            hideSl: wantHideSl,
                            hideTp: wantHideTp
                        });
                        if (!dynRes || !dynRes.success) {
                            throw new Error((dynRes && (dynRes.error || dynRes.detail)) ? (dynRes.error || dynRes.detail) : 'Dynamic SL save failed');
                        }
                        if (slUserEdited && newSl > 0) ui._setCustomHardSlLocked(pos.ticket, true);
                        else if (!(newSl > 0)) ui._setCustomHardSlLocked(pos.ticket, false);
                        ui.logActivity('Dynamic SL', `Ticket #${pos.ticket} Armed ${ui._formatDynTfLabel(dynTf)} @ ${dynTrig}`);
                    } else if (curRule) {
                        const delRes = await window.TradingEngine.deleteDynamicSlRule(pos.ticket, pos.account_id, pos.symbol);
                        if (delRes && !delRes.success) {
                            throw new Error(delRes.error || delRes.detail || 'Dynamic SL remove failed');
                        }
                        ui.logActivity('Dynamic SL', `Ticket #${pos.ticket} Removed`);
                    }

                    ui.syncNativeChartLines();
                    if (newTp > 0) {
                        const didTpPrompt = maybePromptHybridProximityMerge(ui, { ticket: pos.ticket, role: 'tp', targetPrice: newTp, symbol: pos.symbol });
                        if (!didTpPrompt && newSl > 0) maybePromptHybridProximityMerge(ui, { ticket: pos.ticket, role: 'sl', targetPrice: newSl, symbol: pos.symbol });
                    } else if (newSl > 0) {
                        maybePromptHybridProximityMerge(ui, { ticket: pos.ticket, role: 'sl', targetPrice: newSl, symbol: pos.symbol });
                    }
                    if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                        window.FyersAPI.showToast(`✓ Protection updated`, 'success');
                    }
                }
                didSave = true;
                close();
            } catch (err) {
                if (dynErrEl) {
                    dynErrEl.style.display = 'block';
                    dynErrEl.textContent = err.message || String(err);
                }
                if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                    window.FyersAPI.showToast(`SL/TP update failed: ${err.message || err}`, 'error');
                }
            } finally {
                if (saveBtn) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = didSave ? 'Save Protection' : 'Retry Save';
                }
            }
        };
    }

    const liveMergedTargets = {
        _roundLots(v) {
            return Math.round(Number(v || 0) * 1e6) / 1e6;
        },
        _load(key) {
            try { const r = localStorage.getItem(`tv_merged_targets_${key}`); return r ? (JSON.parse(r) || {}) : {}; } catch (_) { return {}; }
        },
        _save(key, map) {
            try { localStorage.setItem(`tv_merged_targets_${key}`, JSON.stringify(map || {})); } catch (_) {}
        },
        _cleanSym(sym = '') {
            return String(sym || '').trim().toUpperCase().replace(/^(?:NSE|BSE|MCX|NFO|BFO|CDS):/, '');
        },
        _symPositions(symbol) {
            const cSym = symbol ? this._cleanSym(symbol) : null;
            const ui = window.TradeUIInstance || window.TradeUI;
            return ((ui && ui.positions) || [])
                .filter(p => p && Number(p.lots || 0) > 1e-6 && (!cSym || this._cleanSym(p.symbol) === cSym))
                .sort((a, b) => Number(a.open_ts || a.time || 0) - Number(b.open_ts || b.time || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        },
        _resolveAllocations(mt, symPos) {
            if (!mt || !Array.isArray(symPos) || symPos.length === 0) return [];
            const sideU = mt.side ? String(mt.side).toUpperCase() : null;
            const eligible = symPos.filter(p => !sideU || String(p.type || '').toUpperCase() === sideU);
            const byT = new Map(eligible.map(p => [Number(p.ticket), p]));
            const ordered = [];
            const seen = new Set();
            for (const pt of (Array.isArray(mt.pinnedTickets) ? mt.pinnedTickets : [])) {
                const n = Number(pt);
                if (!seen.has(n) && byT.has(n)) { ordered.push(byT.get(n)); seen.add(n); }
            }
            if (mt.isPoolExit) {
                for (const p of eligible) {
                    const n = Number(p.ticket);
                    if (!seen.has(n)) { ordered.push(p); seen.add(n); }
                }
            } else {
                for (const t of (mt.tickets || [])) {
                    const n = Number(t);
                    if (!seen.has(n) && byT.has(n)) { ordered.push(byT.get(n)); seen.add(n); }
                }
            }
            const out = [];
            let need = mt.isPoolExit ? this._roundLots(mt.lots || 0) : Number.POSITIVE_INFINITY;
            for (const p of ordered) {
                if (!(need > 1e-6)) break;
                const avail = this._roundLots(p.lots || 0);
                const take = mt.isPoolExit ? this._roundLots(Math.min(avail, need)) : avail;
                if (!(take > 1e-6)) continue;
                out.push({ ticket: Number(p.ticket), lots: take, openPrice: Number(p.open_price || 0) });
                if (mt.isPoolExit) need = this._roundLots(need - take);
            }
            return out;
        },
        getMergedTargets(key, symbol) {
            const cSym = symbol ? this._cleanSym(symbol) : null;
            const ui = window.TradeUIInstance || window.TradeUI;
            const hasLivePos = Boolean(ui && Array.isArray(ui.positions));
            const allPos = hasLivePos ? this._symPositions(null) : [];
            const out = [];
            const map = this._load(key);
            let dirty = false;
            for (const [id, mt] of Object.entries(map)) {
                if (!mt || (cSym && this._cleanSym(mt.symbol) !== cSym)) continue;
                const symPos = hasLivePos ? allPos.filter(p => this._cleanSym(p.symbol) === this._cleanSym(mt.symbol)) : [];
                if (hasLivePos && mt.isPoolExit) {
                    const totalOpen = this._roundLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
                    if (!(totalOpen > 1e-6)) { delete map[id]; dirty = true; continue; }
                    if (Number(mt.lots || 0) > totalOpen + 1e-6) { mt.lots = totalOpen; dirty = true; }
                    const allocs = this._resolveAllocations(mt, symPos);
                    const covered = this._roundLots(allocs.reduce((s, a) => s + a.lots, 0));
                    if (!(covered > 1e-6)) { delete map[id]; dirty = true; continue; }
                    out.push({ ...mt, tickets: allocs.map(a => a.ticket), allocations: allocs, lots: covered });
                } else {
                    const posByTicket = new Map(symPos.map(p => [String(p.ticket), p]));
                    const validTickets = (mt.tickets || []).filter(t => !hasLivePos || posByTicket.has(String(t)));
                    if (validTickets.length === 0) continue;
                    const lots = hasLivePos
                        ? this._roundLots(validTickets.reduce((s, t) => s + Number(posByTicket.get(String(t))?.lots || 0), 0))
                        : Number(mt.lots || 0);
                    out.push({ ...mt, tickets: validTickets, lots });
                }
            }
            if (dirty) this._save(key, map);
            return out;
        },
        getExitPoolSummary(key, symbol) {
            const cSym = this._cleanSym(symbol || (window.TradeUIInstance && window.TradeUIInstance.currentSymbol) || '');
            const symPos = this._symPositions(cSym);
            const totalOpenLots = this._roundLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
            const side = symPos[0] ? (String(symPos[0].type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY') : null;
            const mts = this.getMergedTargets(key, cSym);
            const buildRole = (role) => {
                const entries = mts.filter(m => m && (m.role === 'sl' ? 'sl' : 'tp') === role);
                const poolLots = this._roundLots(entries.reduce((s, m) => s + Number(m.lots || 0), 0));
                let indLots = 0;
                for (const p of symPos) {
                    const inLegacy = entries.some(m => !m.isPoolExit && (m.tickets || []).map(Number).includes(Number(p.ticket)));
                    if (inLegacy) continue;
                    const px = Number(role === 'tp' ? (p.tp || 0) : (p.sl || 0));
                    if (px > 0) indLots = this._roundLots(indLots + Number(p.lots || 0));
                }
                const allocatedLots = this._roundLots(poolLots + indLots);
                return { allocatedLots, poolLots, individualLots: indLots, remainingFreeLots: Math.max(0, this._roundLots(totalOpenLots - allocatedLots)), entries };
            };
            return { symbol: cSym, side, totalOpenLots, tp: buildRole('tp'), sl: buildRole('sl') };
        },
        async createPoolExit(engine, key, params = {}) {
            const cSym = this._cleanSym(params.symbol || window.TradeUIInstance?.currentSymbol || '');
            const cleanRole = String(params.role || 'tp').toLowerCase() === 'sl' ? 'sl' : 'tp';
            const px = Number(params.price || 0);
            if (!(px > 0)) return { success: false, error: 'Valid exit price required' };
            const summary = this.getExitPoolSummary(key, cSym);
            if (!(summary.totalOpenLots > 1e-6)) return { success: false, error: 'No open position qty on symbol' };
            const freeLots = summary[cleanRole].remainingFreeLots;
            const reqLots = (params.lots != null && Number(params.lots) > 0) ? this._roundLots(params.lots) : freeLots;
            if (!(freeLots > 1e-6) || reqLots > freeLots + 1e-6) {
                return {
                    success: false,
                    code: 'POOL_QTY_EXCEEDED',
                    remainingFreeLots: freeLots,
                    totalOpenLots: summary.totalOpenLots,
                    error: `Only ${freeLots} unallocated lot(s) free for ${cleanRole.toUpperCase()}.`
                };
            }
            const symPos = this._symPositions(cSym);
            const now = Date.now();
            const id = `POOL_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
            const map = this._load(key);
            const mt = {
                id,
                symbol: cSym,
                role: cleanRole,
                side: summary.side || 'BUY',
                price: px,
                lots: reqLots,
                isPoolExit: true,
                pinnedTickets: Array.isArray(params.pinnedTickets) ? params.pinnedTickets.map(Number) : [],
                tickets: [],
                dynSl: (cleanRole === 'sl' && params.dynSl && typeof params.dynSl === 'object') ? { ...params.dynSl } : null,
                avgSuggestedPrice: Number(params.avgSuggestedPrice || px),
                hideTarget: Boolean(params.hideTarget),
                created_at: now,
                updated_at: now
            };
            const allocs = this._resolveAllocations(mt, symPos);
            mt.allocations = allocs;
            mt.tickets = allocs.map(a => a.ticket);
            map[id] = mt;
            this._save(key, map);
            try { window.TradeUIInstance?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, mergedTarget: mt };
        },
        splitPoolExit(key, { id, splitLots, newPrice, newDynSl = undefined, hideTarget = undefined } = {}) {
            const map = this._load(key);
            const mt = map[String(id)];
            if (!mt) return { success: false, error: 'Pool exit not found' };
            const curLots = Number(mt.lots || 0);
            const take = this._roundLots(splitLots);
            const rem = this._roundLots(curLots - take);
            const px = Number(newPrice || mt.price || 0);
            if (!(take > 1e-6 && rem > 1e-6 && px > 0)) return { success: false, error: 'Invalid split quantity or price' };
            mt.isPoolExit = true;
            mt.lots = rem;
            mt.updated_at = Date.now();
            const now = Date.now();
            const newId = `POOL_${String(mt.role || 'tp').toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
            const newMt = {
                ...mt,
                id: newId,
                price: px,
                lots: take,
                isPoolExit: true,
                dynSl: newDynSl !== undefined ? (newDynSl ? { ...newDynSl } : null) : (mt.dynSl ? { ...mt.dynSl } : null),
                hideTarget: hideTarget !== undefined ? Boolean(hideTarget) : Boolean(mt.hideTarget),
                created_at: now,
                updated_at: now
            };
            const symPos = this._symPositions(mt.symbol);
            mt.allocations = this._resolveAllocations(mt, symPos);
            mt.tickets = mt.allocations.map(a => a.ticket);
            newMt.allocations = this._resolveAllocations(newMt, symPos);
            newMt.tickets = newMt.allocations.map(a => a.ticket);
            map[newId] = newMt;
            this._save(key, map);
            try { window.TradeUIInstance?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, mergedTarget: mt, splitTarget: newMt };
        },
        async mergePoolExits(engine, key, { symbol, role = 'tp', ids = [], sourceTickets = [], price, dynAction = null, dynRule = null, hideTarget = false, avgSuggestedPrice = null } = {}) {
            const cSym = this._cleanSym(symbol || window.TradeUIInstance?.currentSymbol || '');
            const cleanRole = String(role || 'tp').toLowerCase() === 'sl' ? 'sl' : 'tp';
            const px = Number(price || 0);
            if (!(px > 0)) return { success: false, error: 'Valid target price required' };
            const map = this._load(key);
            const idSet = new Set((ids || []).map(String));
            const symPos = this._symPositions(cSym);
            const adapter = engine.getActiveAdapter(cSym);
            let combinedLots = 0;
            const pinnedSet = new Set();
            const dynList = [];
            for (const [id, m] of Object.entries(map)) {
                if (!m || !idSet.has(String(id)) || cleanSymCheck(m.symbol, cSym, this) || m.role !== cleanRole) continue;
                combinedLots = this._roundLots(combinedLots + Number(m.lots || 0));
                (m.pinnedTickets || []).forEach(t => pinnedSet.add(Number(t)));
                if (cleanRole === 'sl' && m.dynSl) dynList.push(m.dynSl);
                delete map[id];
            }
            function cleanSymCheck(a, b, self) { return self._cleanSym(a) !== b; }
            for (const p of symPos) {
                if (!(sourceTickets || []).map(Number).includes(Number(p.ticket))) continue;
                combinedLots = this._roundLots(combinedLots + Number(p.lots || 0));
                if (adapter && typeof adapter.modifyPosition === 'function') {
                    await adapter.modifyPosition({ ticket: p.ticket, sl: cleanRole === 'sl' ? 0 : (p.sl || 0), tp: cleanRole === 'tp' ? 0 : (p.tp || 0), accountId: p.account_id }).catch(() => {});
                }
            }
            if (!(combinedLots > 1e-6)) return { success: false, error: 'Select 2+ exits with quantity to merge' };
            if (cleanRole === 'sl' && dynList.length > 0 && !dynAction) {
                return { success: false, code: 'DYN_SL_CONFIRM_REQUIRED', dynRules: dynList, error: 'Choose Keep, Align, or Discard Dynamic SL before merging.' };
            }
            let mergedDyn = null;
            if (cleanRole === 'sl' && (dynList.length > 0 || dynRule) && dynAction !== 'discard') {
                const base = dynRule || dynList[0];
                mergedDyn = { ...base, trigger_price: dynAction === 'modify' ? px : Number(base.trigger_price || px) };
            }
            const now = Date.now();
            const newId = `POOL_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
            const mt = {
                id: newId,
                symbol: cSym,
                role: cleanRole,
                side: String(symPos[0]?.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
                price: px,
                lots: combinedLots,
                isPoolExit: true,
                pinnedTickets: Array.from(pinnedSet),
                tickets: [],
                dynSl: mergedDyn,
                avgSuggestedPrice: Number(avgSuggestedPrice || px),
                hideTarget: Boolean(hideTarget),
                created_at: now,
                updated_at: now
            };
            mt.allocations = this._resolveAllocations(mt, symPos);
            mt.tickets = mt.allocations.map(a => a.ticket);
            map[newId] = mt;
            this._save(key, map);
            try { window.TradeUIInstance?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, mergedTarget: mt };
        },
        async convertToPoolExit(engine, key, { symbol = null, role = 'sl', ticket = null, orderTicket = null, price = null, hideTarget = false, accountId = null } = {}) {
            const ui = window.TradeUIInstance || window.TradeUI;
            const cSym = this._cleanSym(symbol || ui?.currentSymbol || '');
            const cleanRole = String(role || 'sl').toLowerCase() === 'tp' ? 'tp' : 'sl';
            const symPos = this._symPositions(cSym);
            const adapter = engine.getActiveAdapter(cSym);
            const pos = ticket != null ? symPos.find(p => String(p.ticket) === String(ticket)) : null;
            const ord = (!pos && orderTicket != null && ui && Array.isArray(ui.orders)) ? ui.orders.find(o => o && String(o.ticket) === String(orderTicket)) : null;
            const px = Number(price || (ord ? ord.price : (pos ? (cleanRole === 'sl' ? pos.sl : pos.tp) : 0)) || 0);
            if (!(px > 0)) return { success: false, error: `Valid ${cleanRole.toUpperCase()} price required` };
            const lots = Number((ord ? ord.lots : (pos ? pos.lots : 0)) || 0);
            const summary = this.getExitPoolSummary(key, cSym);
            const maxPoolAdd = Math.max(0, this._roundLots(Number(summary.totalOpenLots || 0) - Number(summary[cleanRole]?.poolLots || 0)));
            const allocLots = this._roundLots(Math.min(lots > 1e-6 ? lots : maxPoolAdd, maxPoolAdd));
            if (!(allocLots > 1e-6)) {
                return { success: false, code: 'POOL_QTY_EXCEEDED', error: `No unallocated ${cleanRole.toUpperCase()} qty free to pool.` };
            }
            if (pos && adapter && typeof adapter.modifyPosition === 'function') {
                await adapter.modifyPosition({ ticket: pos.ticket, sl: cleanRole === 'sl' ? 0 : (pos.sl || 0), tp: cleanRole === 'tp' ? 0 : (pos.tp || 0), accountId: pos.account_id || accountId }).catch(() => {});
            } else if (ord && adapter && typeof adapter.cancelOrder === 'function') {
                await adapter.cancelOrder({ ticket: ord.ticket, symbol: ord.symbol, accountId: ord.account_id || accountId }).catch(() => {});
            }
            const map = this._load(key);
            const now = Date.now();
            const newId = `POOL_${cleanRole.toUpperCase()}_${now}_${Math.floor(Math.random() * 1000)}`;
            const mt = {
                id: newId,
                symbol: cSym,
                role: cleanRole,
                side: String(symPos[0]?.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
                price: px,
                lots: allocLots,
                isPoolExit: true,
                pinnedTickets: [],
                tickets: [],
                dynSl: null,
                avgSuggestedPrice: px,
                hideTarget: Boolean(hideTarget),
                created_at: now,
                updated_at: now
            };
            mt.allocations = this._resolveAllocations(mt, symPos);
            mt.tickets = mt.allocations.map(a => a.ticket);
            map[newId] = mt;
            this._save(key, map);
            try { ui?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, mergedTarget: mt };
        },
        async convertAllOpenTargetsToPools(engine, key, extPositions = null) {
            const ui = window.TradeUIInstance || window.TradeUI;
            const list = Array.isArray(extPositions) ? extPositions : ((ui && ui.positions) || []);
            if (!list.length) return { success: true, converted: 0 };
            const bySym = new Map();
            for (const p of list) {
                if (!p || !(Number(p.lots || 0) > 1e-6)) continue;
                const s = this._cleanSym(p.symbol);
                if (!bySym.has(s)) bySym.set(s, []);
                bySym.get(s).push(p);
            }
            const map = this._load(key);
            const now = Date.now();
            let converted = 0;
            let seq = 0;
            for (const [cSym, symPos] of bySym.entries()) {
                const totalOpen = this._roundLots(symPos.reduce((s, p) => s + Number(p.lots || 0), 0));
                const adapter = engine.getActiveAdapter(cSym);
                const symSide = String(symPos[0]?.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
                for (const role of ['tp', 'sl']) {
                    let usedPoolLots = 0;
                    for (const m of Object.values(map)) {
                        if (m && m.isPoolExit && this._cleanSym(m.symbol) === cSym && (m.role === 'sl' ? 'sl' : 'tp') === role) {
                            usedPoolLots = this._roundLots(usedPoolLots + Number(m.lots || 0));
                        }
                    }
                    let freeLots = Math.max(0, this._roundLots(totalOpen - usedPoolLots));
                    const buckets = new Map();
                    for (const p of symPos) {
                        const px = Number(role === 'sl' ? (p.sl || 0) : (p.tp || 0));
                        if (!(px > 0)) continue;
                        const bKey = String(px);
                        if (!buckets.has(bKey)) buckets.set(bKey, { price: px, lots: 0, tickets: [], posList: [] });
                        const b = buckets.get(bKey);
                        b.lots = this._roundLots(b.lots + Number(p.lots || 0));
                        b.tickets.push(Number(p.ticket));
                        b.posList.push(p);
                    }
                    if (!buckets.size) continue;
                    const bucketArr = Array.from(buckets.values());
                    const isUniformFull = bucketArr.length === 1 && bucketArr[0].lots >= totalOpen - 1e-6;
                    for (const b of bucketArr) {
                        const allocLots = Math.min(b.lots, freeLots);
                        if (!(allocLots > 1e-6)) continue;
                        freeLots = Math.max(0, this._roundLots(freeLots - allocLots));
                        const clearMods = b.posList.map(p => ({ ticket: p.ticket, sl: role === 'sl' ? 0 : (p.sl || 0), tp: role === 'tp' ? 0 : (p.tp || 0), accountId: p.account_id }));
                        if (window.TVMt5BatchModify?.dispatchMods) await window.TVMt5BatchModify.dispatchMods(clearMods, m => adapter?.modifyPosition?.(m));
                        else if (adapter && typeof adapter.modifyPosition === 'function') { for (const m of clearMods) await adapter.modifyPosition(m).catch(() => {}); }
                        for (const p of b.posList) { if (role === 'sl') p.sl = 0; else p.tp = 0; }
                        seq++;
                        const newId = `POOL_${role.toUpperCase()}_HEDGE_${now}_${seq}`;
                        const mt = {
                            id: newId,
                            symbol: cSym,
                            role,
                            side: symSide,
                            price: b.price,
                            lots: allocLots,
                            isPoolExit: true,
                            pinnedTickets: isUniformFull ? [] : b.tickets.slice(),
                            tickets: b.tickets.slice(),
                            dynSl: null,
                            avgSuggestedPrice: b.price,
                            hideTarget: false,
                            created_at: now,
                            updated_at: now
                        };
                        mt.allocations = this._resolveAllocations(mt, symPos);
                        mt.tickets = mt.allocations.map(a => a.ticket);
                        map[newId] = mt;
                        converted++;
                    }
                }
            }
            if (converted > 0) {
                this._save(key, map);
                try { ui?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            }
            return { success: true, converted };
        },
        async unwrapAllToPositions(engine, key, extPositions = null) {
            const ui = window.TradeUIInstance || window.TradeUI;
            const list = Array.isArray(extPositions) ? extPositions : ((ui && ui.positions) || []);
            const map = this._load(key);
            const entries = Object.entries(map);
            if (!entries.length) return { success: true, unwrapped: 0 };
            let unwrapped = 0;
            for (const [id, mt] of entries) {
                if (!mt) continue;
                const cSym = this._cleanSym(mt.symbol);
                const symPos = list.filter(p => p && this._cleanSym(p.symbol) === cSym && Number(p.lots || 0) > 1e-6);
                const allocs = mt.isPoolExit ? this._resolveAllocations(mt, symPos) : (mt.tickets || []).map(t => ({ ticket: Number(t) }));
                const adapter = engine.getActiveAdapter(cSym);
                const px = Number(mt.price || 0);
                if (px > 0) {
                    const unwrapMods = [];
                    for (const a of allocs) {
                        const pos = symPos.find(p => Number(p.ticket) === Number(a.ticket));
                        if (!pos) continue;
                        if (mt.role === 'sl') pos.sl = px;
                        else pos.tp = px;
                        unwrapMods.push({ ticket: pos.ticket, sl: mt.role === 'sl' ? px : (pos.sl || 0), tp: mt.role === 'tp' ? px : (pos.tp || 0), accountId: pos.account_id });
                    }
                    if (window.TVMt5BatchModify?.dispatchMods) await window.TVMt5BatchModify.dispatchMods(unwrapMods, m => adapter?.modifyPosition?.(m));
                    else if (adapter && typeof adapter.modifyPosition === 'function') { for (const m of unwrapMods) await adapter.modifyPosition(m).catch(() => {}); }
                }
                delete map[id];
                unwrapped++;
            }
            this._save(key, map);
            try { ui?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, unwrapped };
        },
        async setMergedTarget(engine, key, params = {}) {
            const cleanRole = String(params.role || 'tp').toLowerCase() === 'sl' ? 'sl' : 'tp';
            const px = Number(params.price || 0);
            if (!(px > 0)) return { success: false, error: 'Valid price required' };
            if (params.isPoolExit || (params.lots != null && Number(params.lots) > 0 && (params.tickets || []).length <= 1)) {
                if (params.id && this._load(key)[String(params.id)]) {
                    return this.modifyMergedTarget(key, { id: params.id, price: px, lots: params.lots, pinnedTickets: params.pinnedTickets, dynSl: params.dynSl, hideTarget: params.hideTarget });
                }
                return this.createPoolExit(engine, key, params);
            }
            const ui = window.TradeUIInstance || window.TradeUI;
            const adapter = engine.getActiveAdapter(params.symbol);
            const tSet = new Set((params.tickets || []).map(String));
            const matchingPos = ((ui && ui.positions) || []).filter(p => tSet.has(String(p.ticket)));
            const setMods = matchingPos.map(p => ({ ticket: p.ticket, sl: cleanRole === 'sl' ? 0 : (p.sl || 0), tp: cleanRole === 'tp' ? 0 : (p.tp || 0), accountId: p.account_id }));
            if (window.TVMt5BatchModify?.dispatchMods) await window.TVMt5BatchModify.dispatchMods(setMods, m => adapter?.modifyPosition?.(m));
            else if (adapter && typeof adapter.modifyPosition === 'function') { for (const m of setMods) await adapter.modifyPosition(m).catch(() => {}); }
            const map = this._load(key);
            const id = params.id ? String(params.id) : `MT_${cleanRole.toUpperCase()}_${Date.now()}`;
            map[id] = {
                id, symbol: this._cleanSym(params.symbol || ui?.currentSymbol || ''), role: cleanRole,
                side: String(matchingPos[0]?.type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
                price: px, tickets: (params.tickets || []).map(Number),
                lots: matchingPos.reduce((s, p) => s + Number(p.lots || 0), 0),
                isPoolExit: false,
                pinnedTickets: Array.isArray(params.pinnedTickets) ? params.pinnedTickets.map(Number) : [],
                dynSl: params.dynSl || null,
                avgSuggestedPrice: Number(params.avgSuggestedPrice || px),
                hideTarget: Boolean(params.hideTarget), updated_at: Date.now()
            };
            this._save(key, map);
            try { ui?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, mergedTarget: map[id] };
        },
        modifyMergedTarget(key, { id, price, lots = undefined, pinnedTickets = undefined, dynSl = undefined, hideTarget = undefined } = {}) {
            const map = this._load(key);
            const mt = map[String(id)];
            if (!mt) return { success: false, error: 'Merged target not found' };
            if (Number(price) > 0) mt.price = Number(price);
            if (hideTarget !== undefined) mt.hideTarget = Boolean(hideTarget);
            if (dynSl !== undefined) mt.dynSl = dynSl ? { ...dynSl } : null;
            if (Array.isArray(pinnedTickets)) mt.pinnedTickets = pinnedTickets.map(Number);
            if (lots != null && Number(lots) > 0) {
                const reqLots = this._roundLots(lots);
                const summary = this.getExitPoolSummary(key, mt.symbol);
                const maxAllowed = this._roundLots(Number(mt.lots || 0) + Number(summary[mt.role]?.remainingFreeLots || 0));
                if (reqLots > maxAllowed + 1e-6) return { success: false, code: 'POOL_QTY_EXCEEDED', error: `Max ${maxAllowed} lots allowed.` };
                mt.isPoolExit = true;
                mt.lots = reqLots;
            }
            const symPos = this._symPositions(mt.symbol);
            if (mt.isPoolExit && symPos.length > 0) {
                mt.allocations = this._resolveAllocations(mt, symPos);
                mt.tickets = mt.allocations.map(a => a.ticket);
            }
            mt.updated_at = Date.now();
            this._save(key, map);
            try { window.TradeUIInstance?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, mergedTarget: mt };
        },
        deleteMergedTarget(key, { id } = {}) {
            const map = this._load(key);
            delete map[String(id)];
            this._save(key, map);
            try { window.TradeUIInstance?.syncNativeChartLines?.(); } catch (_) {}
            return { success: true };
        },
        async detachTicketFromMergedTarget(engine, key, { id, ticket, keepTarget = true, symbol = null } = {}) {
            const map = this._load(key);
            const mt = map[String(id)];
            if (!mt) return { success: false, error: 'Merged target not found' };
            const ui = window.TradeUIInstance || window.TradeUI;
            const adapter = engine.getActiveAdapter(mt.symbol || symbol);
            const tNum = Number(ticket);
            const restoreOne = async (t) => {
                if (!keepTarget || !(Number(mt.price) > 0) || !adapter || typeof adapter.modifyPosition !== 'function') return;
                const pos = ((ui && ui.positions) || []).find(p => Number(p.ticket) === Number(t));
                if (pos) {
                    await adapter.modifyPosition({ ticket: pos.ticket, sl: mt.role === 'sl' ? Number(mt.price) : (pos.sl || 0), tp: mt.role === 'tp' ? Number(mt.price) : (pos.tp || 0), accountId: pos.account_id }).catch(() => {});
                }
            };
            await restoreOne(tNum);
            const remaining = (mt.tickets || []).map(Number).filter(t => t !== tNum);
            let unmerged = false;
            if (remaining.length <= 1) {
                unmerged = true;
                if (remaining.length === 1) await restoreOne(remaining[0]);
                delete map[String(id)];
            } else {
                mt.tickets = remaining;
                mt.lots = ((ui && ui.positions) || []).filter(p => remaining.includes(Number(p.ticket))).reduce((s, p) => s + Number(p.lots || 0), 0);
                mt.updated_at = Date.now();
            }
            this._save(key, map);
            try { ui?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, unmerged, mergedTarget: unmerged ? null : map[String(id)] };
        },
        async splitMergedTarget(engine, key, { id, keepTarget = true, symbol = null } = {}) {
            const map = this._load(key);
            const mt = map[String(id)];
            if (!mt) return { success: false, error: 'Merged target not found' };
            const ui = window.TradeUIInstance || window.TradeUI;
            const adapter = engine.getActiveAdapter(mt.symbol || symbol);
            if (keepTarget && Number(mt.price) > 0) {
                const splitMods = (mt.tickets || []).map(t => ((ui && ui.positions) || []).find(p => Number(p.ticket) === Number(t))).filter(Boolean)
                    .map(pos => ({ ticket: pos.ticket, sl: mt.role === 'sl' ? Number(mt.price) : (pos.sl || 0), tp: mt.role === 'tp' ? Number(mt.price) : (pos.tp || 0), accountId: pos.account_id }));
                if (window.TVMt5BatchModify?.dispatchMods) await window.TVMt5BatchModify.dispatchMods(splitMods, m => adapter?.modifyPosition?.(m));
                else if (adapter && typeof adapter.modifyPosition === 'function') { for (const m of splitMods) await adapter.modifyPosition(m).catch(() => {}); }
            }
            delete map[String(id)];
            this._save(key, map);
            try { ui?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
            return { success: true, unmerged: true };
        },
        async closeMergedTarget(engine, key, { id, symbol = null, accountId = null } = {}) {
            const map = this._load(key);
            const mt = map[String(id)];
            if (!mt) return { success: false, error: 'Merged target not found' };
            const adapter = engine.getActiveAdapter(mt.symbol || symbol);
            const tickets = mt.tickets || [];
            delete map[String(id)];
            this._save(key, map);
            if (tickets.length > 1 && typeof engine.closeAllPositions === 'function') {
                await engine.closeAllPositions({ tickets: tickets.map(Number), accountId });
            } else if (adapter && typeof adapter.closePosition === 'function') {
                await Promise.all(tickets.map(t => adapter.closePosition({ ticket: t, accountId }).catch(() => null)));
            }
            return { success: true, closedCount: tickets.length };
        }
    };

    function detachFromMergedTarget({ id, ticket, keepTarget = true, symbol = null, accountId = null } = {}) {
        const te = window.TradingEngine;
        const key = te && typeof te.getActiveBrokerKey === 'function' ? te.getActiveBrokerKey(symbol) : 'paper';
        if (key === 'paper' && window.PaperTrading && typeof window.PaperTrading.detachTicketFromMergedTarget === 'function') {
            return Promise.resolve(window.PaperTrading.detachTicketFromMergedTarget({ id, ticket, keepTarget, accountId }));
        }
        return Promise.resolve(te ? liveMergedTargets.detachTicketFromMergedTarget(te, key, { id, ticket, keepTarget, symbol }) : { success: false });
    }

    function splitMergedTarget({ id, keepTarget = true, symbol = null, accountId = null } = {}) {
        const te = window.TradingEngine;
        const key = te && typeof te.getActiveBrokerKey === 'function' ? te.getActiveBrokerKey(symbol) : 'paper';
        if (key === 'paper' && window.PaperTrading && typeof window.PaperTrading.splitMergedTarget === 'function') {
            return Promise.resolve(window.PaperTrading.splitMergedTarget({ id, keepTarget, accountId }));
        }
        return Promise.resolve(te ? liveMergedTargets.splitMergedTarget(te, key, { id, keepTarget, symbol }) : { success: false });
    }

    function openDynSlSwitchConflictPrompt(res, onChoose) {
        if (!res || typeof onChoose !== 'function') return;
        const old = document.getElementById('tv-dynsl-conflict-pop');
        if (old) old.remove();
        const ui = window.TradeUIInstance || window.TradeUI;
        const isDark = Boolean(ui?.getTheme?.().isDark);
        const bg = isDark ? 'rgba(22,26,35,0.98)' : '#ffffff';
        const txt = isDark ? '#d1d4dc' : '#131722';
        const muted = isDark ? '#787b86' : '#64748b';
        const border = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.12)';
        const pop = document.createElement('div');
        pop.id = 'tv-dynsl-conflict-pop';
        pop.style.cssText = `position:fixed;right:18px;bottom:56px;z-index:10055;width:300px;max-width:calc(100vw - 24px);padding:10px 12px;border-radius:8px;border:1px solid #8b5cf6;background:${bg};color:${txt};box-shadow:0 8px 28px rgba(0,0,0,0.34);font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,sans-serif;font-size:11.5px;display:flex;flex-direction:column;gap:8px;`;
        pop.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <strong style="color:#8b5cf6;">⚡ Dynamic SL Conflict on Netting Switch</strong>
                <button type="button" id="tv-dsc-x" style="border:none;background:transparent;color:${muted};cursor:pointer;font-size:12px;">✕</button>
            </div>
            <div style="color:${muted};font-size:11px;line-height:1.35;">${String(res.error || 'Differing Dynamic SL rules found.')} Choose how to proceed:</div>
            <div style="display:flex;gap:6px;">
                <button type="button" id="tv-dsc-keep" style="flex:1;height:26px;border:none;border-radius:5px;background:#8b5cf6;color:#fff;font-size:11px;font-weight:700;cursor:pointer;">Align / Keep 1st</button>
                <button type="button" id="tv-dsc-discard" style="flex:1;height:26px;border:1px solid rgba(242,54,69,0.5);border-radius:5px;background:rgba(242,54,69,0.09);color:#f23645;font-size:11px;font-weight:700;cursor:pointer;">Discard DynSL</button>
            </div>
        `;
        document.body.appendChild(pop);
        const close = () => { try { pop.remove(); } catch (_) {} };
        pop.querySelector('#tv-dsc-x').onclick = close;
        pop.querySelector('#tv-dsc-keep').onclick = async () => { close(); await onChoose('align'); };
        pop.querySelector('#tv-dsc-discard').onclick = async () => { close(); await onChoose('discard'); };
    }

    (() => {
        const uiInst = window.TradeUIInstance || window.TradeUI;
        const targetObj = (uiInst && typeof uiInst._executeDynSlConfirm === 'function')
            ? (Object.prototype.hasOwnProperty.call(uiInst, '_executeDynSlConfirm') ? uiInst : Object.getPrototypeOf(uiInst))
            : null;
        if (targetObj && typeof targetObj._executeDynSlConfirm === 'function' && !targetObj._tvHybridPoolDynWrapped) {
            const origDynExec = targetObj._executeDynSlConfirm;
            targetObj._tvHybridPoolDynWrapped = true;
            targetObj._executeDynSlConfirm = function (pending) {
                if (pending && pending.hybridPoolCreate) {
                    const curPos = (pending.data && pending.data.pos) ? pending.data.pos : pending.fallbackPos;
                    return confirmNetSplitOrder(this, pending, curPos, false, pending.nextPrice);
                }
                return origDynExec.apply(this, arguments);
            };
        }
        const teInst = window.TradingEngine;
        if (teInst && typeof teInst.setBrokerExecutionMode === 'function' && !teInst._tvLivePoolModeWrapped) {
            const origSetExecMode = teInst.setBrokerExecutionMode.bind(teInst);
            teInst._tvLivePoolModeWrapped = true;
            teInst.setBrokerExecutionMode = async function (mode, brokerKey = null, accountId = null, opts = {}) {
                const key = brokerKey || this.getActiveBrokerKey();
                const res = await origSetExecMode(mode, brokerKey, accountId, opts);
                if (res && res.success && key === 'mt5') {
                    const next = this.normalizeExecutionMode(mode, 'mt5');
                    const ad = this.adapters?.[key] || this.getActiveAdapter();
                    const positions = (ad && typeof ad.getPositions === 'function')
                        ? await ad.getPositions().catch(() => (window.TradeUIInstance?.positions || []))
                        : (window.TradeUIInstance?.positions || []);
                    if (next === 'hybrid') {
                        await liveMergedTargets.convertAllOpenTargetsToPools(this, 'mt5', positions).catch(() => {});
                    } else if (next === 'mt5') {
                        await liveMergedTargets.unwrapAllToPositions(this, 'mt5', positions).catch(() => {});
                    }
                    try { window.TradeUI?.renderOnChartWidget?.(); window.TradeUI?.syncNativeChartLines?.(); window.TVHoverPriceScale?.redrawVisibleOrderLines?.(); } catch (_) {}
                }
                return res;
            };
        }
    })();

    if (window.TradingEngine) {
        window.TradingEngine.detachFromMergedTarget = detachFromMergedTarget;
        window.TradingEngine.splitMergedTarget = splitMergedTarget;
    }

    window.TVDraftOrderModes.openProtectionModalImpl = openProtectionModalImpl;
    window.TVDraftOrderModes.detachFromMergedTarget = detachFromMergedTarget;
    window.TVDraftOrderModes.splitMergedTarget = splitMergedTarget;
    window.TVDraftOrderModes.liveMergedTargets = liveMergedTargets;
    window.TVDraftOrderModes.openDynSlSwitchConflictPrompt = openDynSlSwitchConflictPrompt;
    window.TVDraftOrderModes.isBrokerHiddenFallbackEligible = isBrokerHiddenFallbackEligible;
    window.TVDraftOrderModes.buildHiddenFallbackActionHtml = buildHiddenFallbackActionHtml;
    window.TVDraftOrderModes.formatBrokerRejectAskText = formatBrokerRejectAskText;
    window.TVDraftOrderModes.bindHiddenFallbackAction = bindHiddenFallbackAction;
    window.TVDraftOrderModes.isNettingPosition = isNettingPosition;
    window.TVDraftOrderModes.buildNetSplitChipHtml = buildNetSplitChipHtml;
    window.TVDraftOrderModes.bindNetSplitControls = bindNetSplitControls;
    window.TVDraftOrderModes.confirmNetSplitOrder = confirmNetSplitOrder;
    window.TVDraftOrderModes.formatNetSplitOrderText = formatNetSplitOrderText;
    window.TVDraftOrderModes.syncHybridDomDirectionLocks = syncHybridDomDirectionLocks;
    window.TVDraftOrderModes.findHybridProximityMergeCandidates = findHybridProximityMergeCandidates;
    window.TVDraftOrderModes.openHybridMergePrompt = openHybridMergePrompt;
    window.TVDraftOrderModes.openHybridManageMergedTarget = openHybridManageMergedTarget;
    window.TVDraftOrderModes.repositionHybridPopover = repositionHybridPopover;
    window.TVDraftOrderModes.openPoolAddQtyPopover = openPoolAddQtyPopover;
    window.TVDraftOrderModes.hideHybridMergePopover = hideHybridMergePopover;
    window.TVDraftOrderModes.maybePromptHybridProximityMerge = maybePromptHybridProximityMerge;
    window.TVDraftOrderModes.syncMergedTargetChartLines = syncMergedTargetChartLines;
    window.TVDraftOrderModes.openMergedTargetEditor = openMergedTargetEditor;
    window.TVDraftOrderModes.executeMergedTargetConfirmAction = executeMergedTargetConfirmAction;

    installCleanChartMode();
    installGlobalFullTooltips();
    installQuantityHistoryPicker();
    installOrderNotificationUpgrade();
})();
