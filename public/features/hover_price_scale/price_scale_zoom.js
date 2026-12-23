/**
 * Price scale range expansion & drag auto-zoom module extracted from hover_price_scale.js.
 */
(function (globalScope) {
    'use strict';

    function getMainPriceScaleApi(getPaneWidgetsFn = null) {
        if (globalScope.TVChartBridge && typeof globalScope.TVChartBridge.getMainPriceScaleApi === 'function') {
            return globalScope.TVChartBridge.getMainPriceScaleApi();
        }
        try {
            if (!globalScope.tvWidget) return null;
            const chart = globalScope.tvWidget.activeChart ? globalScope.tvWidget.activeChart() : globalScope.tvWidget.chart();
            if (!chart || typeof chart.getPanes !== 'function') return null;
            const pane = (chart.getPanes() || [])[0];
            if (!pane) return null;
            const psApi = (typeof pane.getMainSourcePriceScale === 'function' && pane.getMainSourcePriceScale())
                || (typeof pane.getRightPriceScales === 'function' && pane.getRightPriceScales()[0])
                || null;
            if (!psApi || typeof psApi.getVisiblePriceRange !== 'function' || typeof psApi.setVisiblePriceRange !== 'function') return null;
            if (typeof psApi.isLocked === 'function' && psApi.isLocked()) return null;
            const mode = typeof psApi.getMode === 'function' ? psApi.getMode() : 0;
            if (mode === 2 || mode === 3) return null;
            const mainPw = getPaneWidgetsFn ? (getPaneWidgetsFn(chart)[0] || null) : null;
            const canvas = mainPw && (typeof mainPw.canvas === 'function' ? mainPw.canvas() : mainPw._canvas);
            let h = (canvas && canvas.clientHeight > 0) ? canvas.clientHeight : 0;
            if (!(h > 0) && globalScope.TradeUI && typeof globalScope.TradeUI._getMainChartPaneCanvas === 'function') {
                const iframe = document.querySelector('#tv_chart_container iframe')
                    || document.querySelector('iframe[id^="tradingview_"]')
                    || document.querySelector('iframe');
                const idoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
                const liveCv = idoc ? globalScope.TradeUI._getMainChartPaneCanvas(idoc) : null;
                const liveR = liveCv && typeof liveCv.getBoundingClientRect === 'function' ? liveCv.getBoundingClientRect() : null;
                if (liveR && liveR.height > 0) h = liveR.height;
            }
            if (!(h > 0)) h = (pane._pane && pane._pane._size && Number(pane._pane._size.height)) || 480;
            return { psApi, paneHeight: h, isLog: mode === 1 };
        } catch (_) {
            return null;
        }
    }

    function collectOrderScalePrices(ui, ticket) {
        const prices = [];
        if (!ui || ticket == null) return prices;
        const pushPx = (v) => {
            const n = Number(v);
            if (Number.isFinite(n) && n > 0) prices.push(n);
        };
        const tStr = String(ticket);
        if (tStr === '__FLEET_ALL__' || tStr.startsWith('__FLEET__:')) {
            const fm = globalScope.TVFleetMirror;
            if (!fm) return prices;
            const addFleetItem = (item) => {
                const t = item && item.targets;
                if (!t) return;
                pushPx(t.entry);
                pushPx(t.tp);
                pushPx(t.sl);
                if (t.dynRule) pushPx(t.dynRule.trigger_price);
            };
            if (tStr === '__FLEET_ALL__') {
                if (fm.plottedGhosts) {
                    for (const item of fm.plottedGhosts.values()) addFleetItem(item);
                }
            } else {
                const k = tStr.slice('__FLEET__:'.length);
                const item = (fm.plottedGhosts && fm.plottedGhosts.get(k))
                    || (fm._lastDiscovery && fm._lastDiscovery.allByKey && fm._lastDiscovery.allByKey.get(k))
                    || null;
                addFleetItem(item);
            }
            return prices;
        }
        if (typeof ui._getAllChartGroupEntries !== 'function') return prices;
        const found = ui._getAllChartGroupEntries().find(([t]) => String(t) === tStr);
        const entry = found && found[1];
        if (!entry || entry.destroyed) return prices;
        const posLike = entry.pos || (entry.ord && typeof ui._asPositionLikeForOrd === 'function' ? ui._asPositionLikeForOrd(entry.ord) : null);
        if (entry.posLine && typeof entry.posLine.getPrice === 'function') pushPx(entry.posLine.getPrice());
        if (entry.line && typeof entry.line.getPrice === 'function') pushPx(entry.line.getPrice());
        if (posLike) {
            pushPx(posLike.open_price);
            if (!entry.pendingTpCancel) pushPx(posLike.tp);
            if (!entry.pendingSlCancel) pushPx(posLike.sl);
        }
        if (entry.ord) pushPx(entry.ord.price);
        pushPx(entry.lastPrice);
        pushPx(entry.pendingTpPrice);
        pushPx(entry.pendingSlPrice);
        pushPx(entry.pendingDynSlPrice);
        if (entry.tpLine && typeof entry.tpLine.getPrice === 'function') pushPx(entry.tpLine.getPrice());
        if (entry.slLine && typeof entry.slLine.getPrice === 'function') pushPx(entry.slLine.getPrice());
        if (entry.dynSlLine && typeof entry.dynSlLine.getPrice === 'function') pushPx(entry.dynSlLine.getPrice());
        if (entry.projTpLine && typeof entry.projTpLine.getPrice === 'function') pushPx(entry.projTpLine.getPrice());
        if (entry.tpArmLine && typeof entry.tpArmLine.getPrice === 'function') pushPx(entry.tpArmLine.getPrice());
        if (entry.slArmLine && typeof entry.slArmLine.getPrice === 'function') pushPx(entry.slArmLine.getPrice());
        if (posLike && !posLike.isDraft) {
            if (!entry.pendingDynSlCancel && typeof ui._getDynamicSlRuleForPos === 'function') {
                const dynRule = ui._getDynamicSlRuleForPos(posLike);
                if (dynRule) pushPx(dynRule.trigger_price);
            }
            if (typeof ui._resolveStealthTriggerLineInfo === 'function') {
                const stTp = !entry.pendingTpCancel ? ui._resolveStealthTriggerLineInfo(posLike, 'tp') : null;
                if (stTp) pushPx(stTp.price);
                const stSl = !entry.pendingSlCancel ? ui._resolveStealthTriggerLineInfo(posLike, 'sl') : null;
                if (stSl) pushPx(stSl.price);
            }
            if (globalScope.TradingEngine && typeof globalScope.TradingEngine.getMergedTargets === 'function') {
                const mts = globalScope.TradingEngine.getMergedTargets(posLike.symbol || ui.currentSymbol) || [];
                for (const mt of mts) {
                    if (mt && Array.isArray(mt.tickets) && mt.tickets.some(x => String(x) === String(posLike.ticket))) {
                        pushPx(mt.price);
                    }
                }
            }
        }
        return prices;
    }

    function computeExpandedPriceRange(baseRange, orderPrices, paneHeight, isLog, anchorPrice = null) {
        if (!baseRange || !Number.isFinite(baseRange.from) || !Number.isFinite(baseRange.to) || !orderPrices || orderPrices.length === 0) {
            return null;
        }
        const inverted = baseRange.to < baseRange.from;
        const lo = Math.min(baseRange.from, baseRange.to);
        const hi = Math.max(baseRange.from, baseRange.to);
        if (!(hi > lo) || (isLog && lo <= 0)) return null;
        const toS = (v) => (isLog ? Math.log(v) : v);
        const fromS = (u) => (isLog ? Math.exp(u) : u);
        const uLo = toS(lo);
        const uHi = toS(hi);
        const uSpan = uHi - uLo;
        if (!(uSpan > 0)) return null;
        const padFrac = Math.min(0.11, Math.max(0.065, 30 / Math.max(240, paneHeight || 500)));
        const uPrices = orderPrices.map(toS).filter(Number.isFinite);
        if (uPrices.length === 0) return null;
        const uOrdMin = Math.min(...uPrices);
        const uOrdMax = Math.max(...uPrices);
        if (uOrdMin >= uLo + padFrac * uSpan && uOrdMax <= uHi - padFrac * uSpan) return null;

        const anchorN = Number(anchorPrice);
        if (Number.isFinite(anchorN) && anchorN > 0 && (!isLog || anchorN > 0)) {
            const uAnchor = toS(anchorN);
            const rawF = (uHi - uAnchor) / uSpan;
            if (Number.isFinite(rawF) && rawF >= 0.04 && rawF <= 0.96) {
                let fEff = Math.min(0.88, Math.max(0.12, rawF));
                const topNeed = Math.max(0, uOrdMax - uAnchor);
                const botNeed = Math.max(0, uAnchor - uOrdMin);
                const minRoom = padFrac + 0.04;
                if (topNeed > 0 && fEff < minRoom) fEff = Math.max(fEff, minRoom);
                if (botNeed > 0 && (1 - fEff) < minRoom) fEff = Math.min(fEff, 1 - minRoom);
                let spanTop = topNeed > 0 ? (topNeed / Math.max(0.04, fEff - padFrac)) : 0;
                let spanBot = botNeed > 0 ? (botNeed / Math.max(0.04, 1 - fEff - padFrac)) : 0;
                let reqSpan = Math.max(uSpan, spanTop, spanBot);
                if (reqSpan > uSpan * 5 && (fEff < 0.25 || fEff > 0.75)) {
                    fEff = Math.min(0.75, Math.max(0.25, fEff));
                    spanTop = topNeed > 0 ? (topNeed / Math.max(0.04, fEff - padFrac)) : 0;
                    spanBot = botNeed > 0 ? (botNeed / Math.max(0.04, 1 - fEff - padFrac)) : 0;
                    reqSpan = Math.max(uSpan, spanTop, spanBot);
                }
                const outLo = fromS(uAnchor - (1 - fEff) * reqSpan);
                const outHi = fromS(uAnchor + fEff * reqSpan);
                if (Number.isFinite(outLo) && Number.isFinite(outHi) && outHi > outLo) {
                    return inverted ? { from: outHi, to: outLo } : { from: outLo, to: outHi };
                }
            }
        }
        let a = uLo;
        let b = uHi;
        for (let i = 0; i < 10; i++) {
            const span = b - a;
            if (uOrdMin < a + padFrac * span) a = Math.min(a, uOrdMin - padFrac * span);
            if (uOrdMax > b - padFrac * span) b = Math.max(b, uOrdMax + padFrac * span);
        }
        const outLo = fromS(a);
        const outHi = fromS(b);
        if (!Number.isFinite(outLo) || !Number.isFinite(outHi) || !(outHi > outLo)) return null;
        return inverted ? { from: outHi, to: outLo } : { from: outLo, to: outHi };
    }

    function stopDragPriceRange(ui) {
        if (!ui || !ui._dragScaleState) return;
        const st = ui._dragScaleState;
        if (st.rafId != null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(st.rafId);
        }
        ui._dragScaleState = null;
    }

    function syncDragPriceRange(ui, ticket, dragPrice, clientY = null, draggedAdapter = null) {
        if (!ui || ticket == null || !(dragPrice > 0)) return;
        const psCtx = getMainPriceScaleApi();
        if (!psCtx) return;
        if (ui._hoverScaleState && ui._hoverScaleState.userModifiedScale) return;

        const { psApi, paneHeight, isLog } = psCtx;
        const toS = (v) => (isLog ? Math.log(v) : v);
        const fromS = (u) => (isLog ? Math.exp(u) : u);

        if (!ui._dragScaleState || String(ui._dragScaleState.ticket) !== String(ticket)) {
            stopDragPriceRange(ui);
            const cur = psApi.getVisiblePriceRange();
            if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to)) return;
            const hSt = ui._hoverScaleState;
            const bFrom = (hSt && Number.isFinite(hSt.baselineFrom)) ? hSt.baselineFrom : cur.from;
            const bTo = (hSt && Number.isFinite(hSt.baselineTo)) ? hSt.baselineTo : cur.to;
            let anchorY = paneHeight * 0.5;
            try {
                const foundA = typeof ui._getAllChartGroupEntries === 'function'
                    ? ui._getAllChartGroupEntries().find(([t]) => String(t) === String(ticket))
                    : null;
                const entA = foundA && foundA[1];
                const entryAd = entA && (entA.posLine || entA.line);
                const anchorPx = (entryAd && typeof entryAd.getPrice === 'function') ? Number(entryAd.getPrice()) : Number((entA && entA.pos && entA.pos.open_price) || 0);
                const uCurLo = toS(Math.min(cur.from, cur.to));
                const uCurHi = toS(Math.max(cur.from, cur.to));
                const uA = anchorPx > 0 ? toS(anchorPx) : NaN;
                if (Number.isFinite(uA) && uCurHi > uCurLo) {
                    const frac = (uCurHi - uA) / (uCurHi - uCurLo);
                    anchorY = Math.min(paneHeight * 0.85, Math.max(paneHeight * 0.15, frac * paneHeight));
                }
            } catch (_) {}
            ui._dragScaleState = {
                ticket: String(ticket),
                baselineFrom: Math.min(bFrom, bTo),
                baselineTo: Math.max(bFrom, bTo),
                initialDragPrice: Number(dragPrice),
                anchorY,
                lastDragPrice: Number(dragPrice),
                draggedAdapter: draggedAdapter || null,
                localY: null,
                prevLocalY: null,
                rafId: null,
                psApi,
                paneHeight,
                isLog,
            };
        }

        const st = ui._dragScaleState;
        st.lastDragPrice = Number(dragPrice);
        if (draggedAdapter) st.draggedAdapter = draggedAdapter;
        st.psApi = psApi;
        st.paneHeight = paneHeight;
        st.isLog = isLog;

        if (clientY != null && Number.isFinite(clientY)) {
            try {
                const iframe = document.querySelector('#tv_chart_container iframe')
                    || document.querySelector('iframe[id^="tradingview_"]')
                    || document.querySelector('iframe');
                const iframeRect = iframe ? iframe.getBoundingClientRect() : { top: 0 };
                const iframeDoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
                const cv = iframeDoc && typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(iframeDoc) : null;
                const cvRect = cv && cv.getBoundingClientRect ? cv.getBoundingClientRect() : null;
                if (cvRect) {
                    const nextLocalY = clientY - (iframeRect.top + cvRect.top);
                    st.prevLocalY = st.localY != null ? st.localY : nextLocalY;
                    st.localY = nextLocalY;
                }
            } catch (_) {}
        }

        if (st.rafId != null) return;
        const tick = () => {
            if (!ui._dragScaleState || ui._dragScaleState !== st || !(ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated))) {
                st.rafId = null;
                return;
            }
            const cur = st.psApi.getVisiblePriceRange();
            if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to) || (st.isLog && cur.from <= 0)) {
                st.rafId = null;
                return;
            }
            const inv = cur.to < cur.from;
            const curLo = Math.min(cur.from, cur.to);
            const curHi = Math.max(cur.from, cur.to);
            const uLo = toS(curLo);
            const uHi = toS(curHi);
            const uSpan = uHi - uLo;
            const uBaseLo = toS(st.baselineFrom);
            const uBaseHi = toS(st.baselineTo);
            const uBaseSpan = Math.max(1e-9, uBaseHi - uBaseLo);
            const uDrag = toS(st.lastDragPrice);
            const uInit = toS(st.initialDragPrice || st.lastDragPrice);
            if (!(uSpan > 0) || !Number.isFinite(uDrag)) {
                st.rafId = null;
                return;
            }

            const anchorPrices = [];
            try {
                const found = typeof ui._getAllChartGroupEntries === 'function'
                    ? ui._getAllChartGroupEntries().find(([t]) => String(t) === String(st.ticket))
                    : null;
                const ent = found && found[1];
                if (ent) {
                    const addIfNotDragged = (ad, fallback) => {
                        if (ad && ad === st.draggedAdapter) return;
                        const px = ad && typeof ad.getPrice === 'function' ? Number(ad.getPrice()) : Number(fallback || 0);
                        if (Number.isFinite(px) && px > 0) anchorPrices.push(px);
                    };
                    addIfNotDragged(ent.posLine, ent.pos && ent.pos.open_price);
                    addIfNotDragged(ent.line, ent.ord && ent.ord.price);
                    addIfNotDragged(ent.tpLine, ent.pos && ent.pos.tp);
                    addIfNotDragged(ent.slLine, ent.pos && ent.pos.sl);
                    addIfNotDragged(ent.dynSlLine, 0);
                }
            } catch (_) {}

            const padFrac = Math.min(0.11, Math.max(0.065, 30 / Math.max(240, st.paneHeight || 500)));
            let uFitLo = uBaseLo;
            let uFitHi = uBaseHi;
            for (const p of anchorPrices) {
                const up = toS(p);
                if (!Number.isFinite(up)) continue;
                const fSpan = Math.max(uBaseSpan, uFitHi - uFitLo);
                if (up < uFitLo + padFrac * fSpan) uFitLo = Math.min(uFitLo, up - padFrac * fSpan);
                if (up > uFitHi - padFrac * fSpan) uFitHi = Math.max(uFitHi, up + padFrac * fSpan);
            }

            const fitSpan = Math.max(uBaseSpan, uFitHi - uFitLo);
            const paneH = Math.max(120, st.paneHeight || 480);
            const aY = Math.min(paneH * 0.85, Math.max(paneH * 0.15, Number.isFinite(st.anchorY) ? st.anchorY : paneH * 0.5));
            const expandLineUp = aY * 0.5;
            const expandLineDn = aY + (paneH - aY) * 0.5;
            const dy = (st.localY != null && st.prevLocalY != null) ? (st.localY - st.prevLocalY) : 0;
            st.prevLocalY = st.localY;

            const pushTop = st.localY != null ? (st.localY < expandLineUp && !(dy > 2)) : (uDrag >= uHi - 0.12 * uSpan);
            const pushBot = st.localY != null ? (st.localY > expandLineDn && !(dy < -2)) : (uDrag <= uLo + 0.12 * uSpan);

            const maxSpan = fitSpan * 18;
            const minAllowedLo = st.baselineFrom > 0
                ? Math.max(st.isLog ? toS(Math.max(1e-6, st.baselineFrom * 0.15)) : Math.max(1e-6, st.baselineFrom * 0.15), uFitLo - fitSpan * 16)
                : (uFitLo - fitSpan * 16);
            const maxAllowedHi = st.baselineTo > 0
                ? Math.min(st.isLog ? toS(st.baselineTo * 4) : (st.baselineTo * 4), uFitHi + fitSpan * 16)
                : (uFitHi + fitSpan * 16);

            const uFitMid = (uFitLo + uFitHi) / 2;
            const tightPad = Math.max(fitSpan * 0.09, Math.abs(uDrag - uFitMid) * 0.10);
            const nearInitial = Math.abs(uDrag - uInit) <= fitSpan * 0.05 || (st.localY != null && Math.abs(st.localY - aY) <= 24);
            const uWantHi = nearInitial ? uFitHi : Math.max(uFitHi, uDrag + tightPad);
            const uWantLo = nearInitial ? uFitLo : Math.min(uFitLo, uDrag - tightPad);

            let normDist = 0.5;
            if (st.localY != null) {
                normDist = st.localY < aY
                    ? Math.min(1, Math.max(0, (aY - st.localY) / Math.max(24, aY - expandLineUp)))
                    : Math.min(1, Math.max(0, (st.localY - aY) / Math.max(24, expandLineDn - aY)));
            }
            const shrinkAlpha = nearInitial ? 0.18 : (0.045 + 0.115 * (1 - normDist));

            let nextLo = uLo;
            let nextHi = uHi;
            if (pushTop && uSpan < maxSpan && uHi < maxAllowedHi) {
                const depth = st.localY != null ? Math.min(2.4, Math.max(0.05, (expandLineUp - st.localY) / Math.max(36, expandLineUp))) : 0.45;
                const stepTop = Math.min(uSpan * 0.016, (0.002 + 0.013 * depth * depth) * Math.max(fitSpan, uSpan * 0.30));
                nextHi = Math.min(maxAllowedHi, uHi + stepTop);
            } else if (!pushTop && uHi > uWantHi + 0.002 * uSpan) {
                nextHi = uHi + (uWantHi - uHi) * shrinkAlpha;
            }
            if (pushBot && uSpan < maxSpan && uLo > minAllowedLo) {
                const depth = st.localY != null ? Math.min(2.4, Math.max(0.05, (st.localY - expandLineDn) / Math.max(36, paneH - expandLineDn))) : 0.45;
                const stepBot = Math.min(uSpan * 0.016, (0.002 + 0.013 * depth * depth) * Math.max(fitSpan, uSpan * 0.30));
                nextLo = Math.max(minAllowedLo, uLo - stepBot);
            } else if (!pushBot && uLo < uWantLo - 0.002 * uSpan) {
                nextLo = uLo + (uWantLo - uLo) * shrinkAlpha;
            }

            const diff = Math.max(Math.abs(nextHi - uHi), Math.abs(nextLo - uLo));
            if (diff / Math.max(1e-9, uSpan) > 0.0005 && nextHi > nextLo) {
                const outFrom = fromS(nextLo);
                const outTo = fromS(nextHi);
                if (Number.isFinite(outFrom) && Number.isFinite(outTo) && outTo > outFrom) {
                    st.psApi.setVisiblePriceRange(inv ? { from: outTo, to: outFrom } : { from: outFrom, to: outTo });
                }
                if (pushTop || pushBot || diff / uSpan > 0.001) {
                    st.rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(tick) : null;
                    return;
                }
            }
            st.rafId = null;
        };
        st.rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(tick) : null;
    }

    function cancel(ui) {
        if (!ui || !ui._hoverScaleState) return;
        ui._hoverScaleState.animToken = (ui._hoverScaleState.animToken || 0) + 1;
        if (ui._hoverScaleState.animRaf != null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(ui._hoverScaleState.animRaf);
        }
        ui._hoverScaleState.animRaf = null;
    }

    function runAnim(ui, psApi, targetRange, isLog, opts) {
        const state = ui && ui._hoverScaleState;
        if (!state || !psApi || !targetRange) return;
        const cur = psApi.getVisiblePriceRange();
        if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to)) return;
        cancel(ui);
        const token = ++state.animToken;
        const startFrom = cur.from;
        const startTo = cur.to;
        const toS = (v) => (isLog ? Math.log(v) : v);
        const fromS = (u) => (isLog ? Math.exp(u) : u);
        const uStartF = toS(startFrom);
        const uStartT = toS(startTo);
        const uEndF = toS(targetRange.from);
        const uEndT = toS(targetRange.to);
        if (!Number.isFinite(uStartF) || !Number.isFinite(uStartT) || !Number.isFinite(uEndF) || !Number.isFinite(uEndT)) return;

        const spanDiff = Math.max(Math.abs(uEndF - uStartF), Math.abs(uEndT - uStartT));
        const curSpan = Math.abs(uStartT - uStartF) || 1;
        if (spanDiff / curSpan < 0.002) {
            psApi.setVisiblePriceRange({ from: targetRange.from, to: targetRange.to });
            if (opts && opts.restoreAutoScale && typeof psApi.setAutoScale === 'function') psApi.setAutoScale(true);
            if (opts && typeof opts.onDone === 'function') opts.onDone();
            if (typeof ui._layoutOverlappingChartLines === 'function') ui._layoutOverlappingChartLines();
            return;
        }
        const durationMs = (opts && opts.durationMs) || 240;
        const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const step = () => {
            if (!ui._hoverScaleState || ui._hoverScaleState.animToken !== token || ui._hoverScaleState.userModifiedScale) return;
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const rawT = Math.min(1, Math.max(0, (now - t0) / durationMs));
            const ease = 1 - Math.pow(1 - rawT, 3);
            const f = rawT >= 1 ? targetRange.from : fromS(uStartF + (uEndF - uStartF) * ease);
            const t = rawT >= 1 ? targetRange.to : fromS(uStartT + (uEndT - uStartT) * ease);
            if (Number.isFinite(f) && Number.isFinite(t)) psApi.setVisiblePriceRange({ from: f, to: t });
            if (!state.restoring && ui._hoveredOrderTicket != null && typeof ui._renderOrderGroupBracket === 'function') {
                // Coalesce with onDrawFrame so bracket/safe-zone renders once per frame with post-paint Y coords.
                if (state._needsBracketSync) ui._renderOrderGroupBracket(null, ui._hoveredOrderTicket);
                state._needsBracketSync = true;
            }
            if (rawT < 1) {
                ui._hoverScaleState.animRaf = requestAnimationFrame(step);
            } else {
                state._needsBracketSync = false;
                ui._hoverScaleState.animRaf = null;
                if (opts && opts.restoreAutoScale && typeof psApi.setAutoScale === 'function') psApi.setAutoScale(true);
                if (opts && typeof opts.onDone === 'function') opts.onDone();
                requestAnimationFrame(() => {
                    if (typeof ui._renderOrderGroupBracket === 'function') ui._renderOrderGroupBracket(null, ui._hoveredOrderTicket ?? null);
                    if (typeof ui._layoutOverlappingChartLines === 'function') ui._layoutOverlappingChartLines();
                });
            }
        };
        state.animRaf = requestAnimationFrame(step);
    }

    function hasActiveInteractionLock(ui) {
        if (!ui) return false;
        return Boolean(
            ui._isDraggingTargetLine
            || ui._mouseIsDownInChart
            || (ui._posDragSession && ui._posDragSession.activated)
            || ui._pendingTargetConfirm
        );
    }

    globalScope.TVPriceScaleZoom = {
        getMainPriceScaleApi,
        collectOrderScalePrices,
        computeExpandedPriceRange,
        stopDragPriceRange,
        syncDragPriceRange,
        cancel,
        runAnim,
        hasActiveInteractionLock
    };
})(typeof window !== 'undefined' ? window : globalThis);
