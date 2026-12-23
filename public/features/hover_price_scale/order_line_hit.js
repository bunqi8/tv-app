/**
 * Pure order-line hit resolution, drawing-tool interaction guards, and drag-intent helpers
 * extracted from hover_price_scale.js & trade_ui.js.
 *
 * Design goals:
 *   1. Hard-block order-line click/drag/dblclick/Alt+Click whenever Measure or a drawing tool is active.
 *   2. Pill/card hits always win as immediate drag targets; yield cleanly to TP/SL/DynSL/Pending pills.
 *   3. Bare horizontal line overlap uses closest-line priority (yielding to non-pos lines on ties).
 *   4. Desktop bare-line drag distinguishes vertical TP/SL pull vs horizontal chart pan.
 *   5. Mobile bare-line touch pick enforces independent pinned/unpinned tolerances without distance bleed.
 */
(function (globalScope) {
    'use strict';

    const BARE_LINE_TOL_PX = 4.5;
    const DESKTOP_DRAG_THRESHOLD_PX = 6;
    const DESKTOP_AXIS_RATIO = 1.15;
    const TOUCH_UNPINNED_TOL_PX = 12;
    const TOUCH_PINNED_TOL_PX = 18;
    const TOUCH_PINNED_TIE_BIAS_PX = 2;

    function isOrderInteractionBlockedByTool(evOpt = null, scope = globalScope) {
        try {
            const dm = scope && scope.TVDraftOrderModes;
            if (!dm) return false;
            if (typeof dm.isCleanChartMode === 'function' && dm.isCleanChartMode()) return true;
            if (typeof dm.isPointerBlockedByDrawingTool === 'function' && dm.isPointerBlockedByDrawingTool(evOpt)) return true;
        } catch (_) {}
        return false;
    }

    function isPassiveHoverBlockedByTool(evOpt = null, scope = globalScope) {
        try {
            const dm = scope && scope.TVDraftOrderModes;
            if (!dm) return false;
            if (typeof dm.isCleanChartMode === 'function' && dm.isCleanChartMode()) return true;
            if (typeof dm.isPointerBlockedByDrawingTool === 'function') {
                const opts = evOpt && typeof evOpt === 'object'
                    ? { target: evOpt.target, clientX: evOpt.clientX, clientY: evOpt.clientY, chartLocalPoint: evOpt.chartLocalPoint, passiveHover: true }
                    : { passiveHover: true };
                if (dm.isPointerBlockedByDrawingTool(opts)) return true;
            }
        } catch (_) {}
        return false;
    }

    function isPointInRect(c, localX, localY, padX = 6, padY = 5) {
        return Boolean(
            c
            && Number.isFinite(c.top) && Number.isFinite(c.bottom)
            && Number.isFinite(c.left) && Number.isFinite(c.right)
            && localY >= c.top - padY && localY <= c.bottom + padY
            && localX >= c.left - padX && localX <= c.right + padX
        );
    }

    function isVisibleAdapter(ad) {
        return Boolean(ad && !(Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01));
    }

    function classifyBareLineDragIntent(dx, dy, thresholdPx = DESKTOP_DRAG_THRESHOLD_PX, axisRatio = DESKTOP_AXIS_RATIO) {
        const ax = Math.abs(Number(dx) || 0);
        const ay = Math.abs(Number(dy) || 0);
        if (ax < thresholdPx && ay < thresholdPx) return 'wait';
        if (ay >= thresholdPx && ay >= ax * axisRatio) return 'drag';
        if (ax >= thresholdPx && ax > ay * axisRatio) return 'pan';
        if (ax >= thresholdPx * 2 || ay >= thresholdPx * 2) return ay >= ax ? 'drag' : 'pan';
        return 'wait';
    }

    function replayBareLinePanToCanvas(canvas, downSnap, moveEv) {
        try {
            if (!canvas || !canvas.isConnected || !downSnap) return false;
            const docWin = canvas.ownerDocument && canvas.ownerDocument.defaultView;
            if (!docWin || typeof docWin.MouseEvent !== 'function') return false;
            const downEv = new docWin.MouseEvent('mousedown', {
                bubbles: true,
                cancelable: true,
                view: docWin,
                button: 0,
                buttons: 1,
                clientX: downSnap.clientX,
                clientY: downSnap.clientY,
                screenX: downSnap.screenX,
                screenY: downSnap.screenY,
                ctrlKey: Boolean(downSnap.ctrlKey),
                shiftKey: Boolean(downSnap.shiftKey),
                altKey: Boolean(downSnap.altKey),
                metaKey: Boolean(downSnap.metaKey)
            });
            canvas.dispatchEvent(downEv);
            if (moveEv && Number.isFinite(moveEv.clientX) && Number.isFinite(moveEv.clientY)) {
                const mvEv = new docWin.MouseEvent('mousemove', {
                    bubbles: true,
                    cancelable: true,
                    view: docWin,
                    button: 0,
                    buttons: 1,
                    clientX: moveEv.clientX,
                    clientY: moveEv.clientY,
                    screenX: moveEv.screenX,
                    screenY: moveEv.screenY,
                    ctrlKey: Boolean(moveEv.ctrlKey),
                    shiftKey: Boolean(moveEv.shiftKey),
                    altKey: Boolean(moveEv.altKey),
                    metaKey: Boolean(moveEv.metaKey)
                });
                canvas.dispatchEvent(mvEv);
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    function resolvePosLineDragHitDetail(ui, visiblePosEntries, targetPaneState, localX, localY, opts = null) {
        if (!ui || !Array.isArray(visiblePosEntries) || !visiblePosEntries.length) return null;
        if (typeof ui._getLineCanvasHitMetrics !== 'function') return null;

        const bareOnly = Boolean(opts && opts.bareOnly);
        const tol = (opts && Number.isFinite(opts.bareTolPx)) ? opts.bareTolPx : BARE_LINE_TOL_PX;
        const priTicket = ui._hoveredOrderTicket != null
            ? String(ui._hoveredOrderTicket)
            : (ui._focusedOrderTicket != null ? String(ui._focusedOrderTicket) : '');
        const hoveredAd = ui._hoveredLineAdapter || null;

        const isActionBtn = (c) => Boolean(typeof ui._isPointInCardActionButtons === 'function' && ui._isPointInCardActionButtons(c, localX));
        const samePane = (m) => !(targetPaneState && m.pane && targetPaneState !== m.pane);

        const groupEntries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : null;

        // Never treat a position pill's Close/Reverse/Chip action buttons as a draggable pill or bare line
        for (const data of visiblePosEntries) {
            if (!data || !isVisibleAdapter(data.posLine)) continue;
            const m = ui._getLineCanvasHitMetrics(data.posLine);
            if (!m || !m.cache || !samePane(m)) continue;
            if (isPointInRect(m.cache, localX, localY, 4, 5) && isActionBtn(m.cache)) return null;
        }

        const isHoveredPosPillHit = Boolean(
            !bareOnly && hoveredAd && isVisibleAdapter(hoveredAd)
            && visiblePosEntries.some((data) => data && data.posLine === hoveredAd && (() => {
                const m = ui._getLineCanvasHitMetrics(data.posLine);
                return Boolean(m && samePane(m) && isPointInRect(m.cache, localX, localY, 6, 5) && !isActionBtn(m.cache));
            })())
        );

        if (isHoveredPosPillHit) {
            const data = visiblePosEntries.find((d) => d && d.posLine === hoveredAd);
            return { data, isBareLine: false, dist: 0 };
        }

        // Yield if cursor is inside any visible TP/SL/DynSL/Pending pill (targets stack above entry pills)
        if (groupEntries) {
            for (const [, gData] of groupEntries) {
                if (!gData || gData.destroyed) continue;
                for (const ad of [gData.tpLine, gData.slLine, gData.dynSlLine, gData.line]) {
                    if (!isVisibleAdapter(ad)) continue;
                    const am = ui._getLineCanvasHitMetrics(ad);
                    if (!am || !samePane(am)) continue;
                    if (isPointInRect(am.cache, localX, localY, 6, 5)) return null;
                }
            }
        }

        if (!bareOnly) {
            // Pass 1: direct pill hit on any visible position card (excluding action buttons)
            for (const data of visiblePosEntries) {
                const m = ui._getLineCanvasHitMetrics(data.posLine);
                if (!m || !m.cache || !samePane(m)) continue;
                if (isPointInRect(m.cache, localX, localY, 6, 5) && !isActionBtn(m.cache)) {
                    return { data, isBareLine: false, dist: 0 };
                }
            }
        }

        // Pass 2: bare horizontal line closest-line tie-breaker (prefer focused/hovered within 1px)
        let bestPos = null;
        let bestPosDist = Infinity;
        let bestPosIsPri = false;
        for (const data of visiblePosEntries) {
            if (!data || !isVisibleAdapter(data.posLine)) continue;
            const m = ui._getLineCanvasHitMetrics(data.posLine);
            if (!m || !Number.isFinite(m.y) || !samePane(m)) continue;
            const d = Math.abs(localY - m.y);
            if (d > tol) continue;
            const isPri = Boolean(priTicket && data.pos && String(data.pos.ticket) === priTicket);
            if (
                !bestPos
                || d + 1 < bestPosDist
                || (isPri && !bestPosIsPri && d <= bestPosDist + 1)
                || (isPri === bestPosIsPri && d < bestPosDist)
            ) {
                bestPos = data;
                bestPosDist = d;
                bestPosIsPri = isPri;
            }
        }
        if (!bestPos) return null;

        // Yield to TradingView if any existing TP/SL/DynSL/Pending bare line is strictly closer or tied
        if (groupEntries) {
            let bestOtherDist = Infinity;
            for (const [, gData] of groupEntries) {
                if (!gData || gData.destroyed) continue;
                for (const ad of [gData.tpLine, gData.slLine, gData.dynSlLine, gData.line]) {
                    if (!isVisibleAdapter(ad)) continue;
                    const am = ui._getLineCanvasHitMetrics(ad);
                    if (!am || !samePane(am) || !Number.isFinite(am.y)) continue;
                    const d = Math.abs(localY - am.y);
                    if (d <= tol && d < bestOtherDist) bestOtherDist = d;
                }
            }
            if (bestOtherDist <= bestPosDist) return null;
        }

        return { data: bestPos, isBareLine: true, dist: bestPosDist };
    }

    function resolvePosLineDragHit(ui, visiblePosEntries, targetPaneState, localX, localY, opts = null) {
        const detail = resolvePosLineDragHitDetail(ui, visiblePosEntries, targetPaneState, localX, localY, opts);
        return detail ? detail.data : null;
    }

    function findBarePosLineHitAtPoint(ui, canvasEl, localX, localY, opts = null) {
        if (!ui || !ui.nativeLines || ui.nativeLines.size === 0) return null;
        const visiblePosEntries = [];
        for (const data of ui.nativeLines.values()) {
            if (!data || data.destroyed || !data.posLine || !data.pos) continue;
            if (!isVisibleAdapter(data.posLine)) continue;
            visiblePosEntries.push(data);
        }
        if (!visiblePosEntries.length) return null;
        let targetPaneState = null;
        try {
            const cb = globalScope.TVChartBridge;
            if (cb && canvasEl) {
                const chart = cb.getChart(ui);
                targetPaneState = cb.findPaneStateForCanvas(chart, canvasEl) || null;
            }
        } catch (_) {}
        const bareTolPx = (opts && Number.isFinite(opts.bareTolPx)) ? opts.bareTolPx : BARE_LINE_TOL_PX;
        return resolvePosLineDragHitDetail(ui, visiblePosEntries, targetPaneState, localX, localY, { bareOnly: true, bareTolPx });
    }

    function pickTouchBareLineCandidate(itemList, localY, isTicketPinnedFn, opts = null) {
        if (!Array.isArray(itemList) || !itemList.length || !Number.isFinite(localY)) return null;
        const unpinnedTol = (opts && Number.isFinite(opts.unpinnedTolPx)) ? opts.unpinnedTolPx : TOUCH_UNPINNED_TOL_PX;
        const pinnedTol = (opts && Number.isFinite(opts.pinnedTolPx)) ? opts.pinnedTolPx : TOUCH_PINNED_TOL_PX;
        const tieBias = (opts && Number.isFinite(opts.pinnedTieBiasPx)) ? opts.pinnedTieBiasPx : TOUCH_PINNED_TIE_BIAS_PX;
        let best = null;
        let bestDist = Infinity;
        let bestPinned = false;
        for (let i = 0; i < itemList.length; i++) {
            const it = itemList[i];
            if (!it || !it.m || !Number.isFinite(it.m.y)) continue;
            const pinned = Boolean(typeof isTicketPinnedFn === 'function' && isTicketPinnedFn(it.ticket));
            const tol = pinned ? pinnedTol : unpinnedTol;
            const d = Math.abs(localY - it.m.y);
            if (d > tol) continue;
            if (
                !best
                || d + tieBias < bestDist
                || (pinned && !bestPinned && d <= bestDist + tieBias)
                || (pinned === bestPinned && d < bestDist)
            ) {
                best = it;
                bestDist = d;
                bestPinned = pinned;
            }
        }
        return best ? { ...best, immediate: bestPinned } : null;
    }

    function startPosLineDrag(ui, e, iframeDoc) {
        try {
            if (!ui || !e || e.button !== 0 || !e.target || String(e.target.tagName).toUpperCase() !== 'CANVAS') return false;
            if (isOrderInteractionBlockedByTool(e)) return false;
            if (!ui.nativeLines || ui.nativeLines.size === 0) return false;

            const cb = globalScope.TVChartBridge;
            const chart = cb ? cb.getChart(ui) : (globalScope.tvWidget ? (globalScope.tvWidget.activeChart ? globalScope.tvWidget.activeChart() : globalScope.tvWidget.chart()) : null);
            const paneWidgets = cb ? cb.getPaneWidgets(chart) : (chart && chart._chartWidget && chart._chartWidget._paneWidgets);
            let targetPaneState = null;
            if (Array.isArray(paneWidgets) && paneWidgets.length > 0) {
                const matchedPane = cb ? cb.findPaneWidgetForCanvas(chart, e.target) : paneWidgets.find((pw) => pw && (
                    typeof pw.hasCanvas === 'function'
                        ? pw.hasCanvas(e.target)
                        : ((pw._canvas === e.target)
                            || (typeof pw.canvas === 'function' && pw.canvas() === e.target)
                            || (pw._topCanvasBinding && pw._topCanvasBinding.canvasElement === e.target)
                            || (pw._canvasBinding && pw._canvasBinding.canvasElement === e.target))
                ));
                if (!matchedPane) return false;
                targetPaneState = (typeof matchedPane.state === 'function' ? matchedPane.state() : matchedPane._state) || null;
            }

            const rect = e.target.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;

            const visiblePosEntries = [];
            for (const data of ui.nativeLines.values()) {
                if (!data || data.destroyed || !data.posLine || !data.pos) continue;
                if (!isVisibleAdapter(data.posLine)) continue;
                visiblePosEntries.push(data);
            }
            if (visiblePosEntries.length === 0) return false;

            const priTicket = ui._hoveredOrderTicket != null ? String(ui._hoveredOrderTicket) : (ui._focusedOrderTicket != null ? String(ui._focusedOrderTicket) : '');
            if (priTicket) {
                visiblePosEntries.sort((a, b) => (String(a.pos.ticket) === priTicket ? -1 : (String(b.pos.ticket) === priTicket ? 1 : 0)));
            }

            const detail = resolvePosLineDragHitDetail(ui, visiblePosEntries, targetPaneState, localX, localY);
            if (!detail || !detail.data) return false;
            const hitData = detail.data;
            const isBareLine = Boolean(detail.isBareLine);

            // Prevent TradingView canvas from starting a chart-pan session until intent is resolved
            try {
                e.stopPropagation();
                if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
            } catch (_) {}

            ui._posDragSession = {
                data: hitData,
                pos: hitData.pos,
                canvas: e.target,
                isBareLine,
                downSnap: isBareLine ? {
                    clientX: e.clientX, clientY: e.clientY,
                    screenX: e.screenX, screenY: e.screenY,
                    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey
                } : null,
                startClientX: e.clientX,
                startClientY: e.clientY,
                startTargetTp: Number(hitData.pos.tp || 0),
                startTargetSl: Number(hitData.pos.sl || 0),
                activeTargetType: null,
                activated: false,
                latestPrice: 0
            };
            globalScope.TVHoverPriceScale?.initClusterDragSession?.(ui, ui._posDragSession);
            return true;
        } catch (_) {
            return false;
        }
    }

    function checkBareLineMoveIntent(ui, session, e) {
        if (!ui || !session || session.activated) return 'drag';
        if (!session.isBareLine) {
            return Math.abs(e.clientY - session.startClientY) >= DESKTOP_DRAG_THRESHOLD_PX ? 'drag' : 'wait';
        }
        if (e && e.buttons === 0) {
            ui._posDragSession = null;
            return 'cancel';
        }
        const intent = classifyBareLineDragIntent(e.clientX - session.startClientX, e.clientY - session.startClientY);
        if (intent === 'pan') {
            ui._posDragSession = null;
            ui._tvReplayingBareLinePan = true;
            try {
                replayBareLinePanToCanvas(session.canvas, session.downSnap, e);
            } finally {
                ui._tvReplayingBareLinePan = false;
            }
        }
        return intent;
    }

    function resolveOrderCardCleanMode(cleanState, opts = null) {
        const groupOp = (opts && Number.isFinite(Number(opts.groupOpacity))) ? Number(opts.groupOpacity) : 1;
        if (groupOp <= 0.01) return { mode: 'hide', alpha: 0, interactive: false };
        if (!cleanState || !cleanState.active) return { mode: 'normal', alpha: 1, interactive: true };
        const isMobile = Boolean(opts && opts.isMobile);
        if (isMobile) return { mode: 'hide', alpha: 0, interactive: false };
        const activeEdit = Boolean(cleanState.crosshairHold || cleanState.toolPlacing || cleanState.toolEditing);
        return { mode: 'dim', alpha: activeEdit ? 0.30 : 0.50, interactive: false };
    }

    function _readCleanAndViewport(dmDraw, win = globalScope) {
        const cleanState = dmDraw && (typeof dmDraw.getCleanChartState === 'function'
            ? dmDraw.getCleanChartState()
            : { active: Boolean(typeof dmDraw.isCleanChartMode === 'function' && dmDraw.isCleanChartMode()), toolActive: true });
        const innerW = (win && Number(win.innerWidth)) || 1200;
        const isCoarse = Boolean(win && typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches);
        return { cleanState, isMobile: innerW <= 720 || isCoarse };
    }

    function resolveCardCleanStateForDraw(laDraw, dmDraw, win = globalScope) {
        const { cleanState, isMobile } = _readCleanAndViewport(dmDraw, win);
        const groupOp = (laDraw && Number.isFinite(Number(laDraw._tvGroupOpacity))) ? Number(laDraw._tvGroupOpacity) : 1;
        return resolveOrderCardCleanMode(cleanState, { isMobile, groupOpacity: groupOp });
    }

    function resolveExecArrowAlpha(cleanState, opts = null) {
        if (!cleanState || !cleanState.active) return 1;
        const isMobile = Boolean(opts && opts.isMobile);
        const activeEdit = Boolean(cleanState.crosshairHold || cleanState.toolPlacing || cleanState.toolEditing);
        if (activeEdit) return isMobile ? 0.20 : 0.35;
        return isMobile ? 0.40 : 0.60;
    }

    function resolveExecArrowAlphaForDraw(dmDraw, win = globalScope) {
        const { cleanState, isMobile } = _readCleanAndViewport(dmDraw, win);
        return resolveExecArrowAlpha(cleanState, { isMobile });
    }

    function parkCardCacheOffscreen(cache, availW) {
        if (!cache) return;
        const offX = (Number(availW) || 0) + 100;
        cache.left = offX;
        cache.right = offX;
        cache.top = -100;
        cache.bottom = -100;
        cache._uiQtyLeft = offX;
        cache._uiQtyRight = offX;
        cache._uiBodyLeft = offX;
        cache._uiBodyRight = offX;
        cache._uiRevLeft = null;
        cache._uiCloseLeft = null;
        cache._uiCloseRight = null;
        cache._uiRevRight = null;
        cache._uiChipHits = [];
        cache._tvTargetLeft = null;
        cache._tvTargetRight = null;
        cache._tvTargetTop = null;
        cache._tvTargetBottom = null;
        cache.bodyRight = offX;
        cache.quantityRight = offX;
        cache.reverseButtonRight = offX;
    }

    globalScope.TVOrderLineHit = {
        BARE_LINE_TOL_PX,
        DESKTOP_DRAG_THRESHOLD_PX,
        DESKTOP_AXIS_RATIO,
        TOUCH_UNPINNED_TOL_PX,
        TOUCH_PINNED_TOL_PX,
        isOrderInteractionBlockedByTool,
        isPassiveHoverBlockedByTool,
        resolveOrderCardCleanMode,
        resolveCardCleanStateForDraw,
        resolveExecArrowAlpha,
        resolveExecArrowAlphaForDraw,
        parkCardCacheOffscreen,
        classifyBareLineDragIntent,
        replayBareLinePanToCanvas,
        resolvePosLineDragHitDetail,
        resolvePosLineDragHit,
        findBarePosLineHitAtPoint,
        pickTouchBareLineCandidate,
        startPosLineDrag,
        checkBareLineMoveIntent
    };
})(typeof window !== 'undefined' ? window : globalThis);
