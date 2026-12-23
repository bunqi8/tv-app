/**
 * Bar Replay Trade Highlight Study, Progressive Leg Arrows, Queue ETA & Fast-Forward Mixin
 */
(function (window) {
    'use strict';

    window.TVReplayMixins = window.TVReplayMixins || [];
    window.TVReplayMixins.push(function installTradeOverlayMixin(proto) {
        const M = window.TVReplayMath;
        const { cleanSymName, resolutionToSec, bucketStartMs } = M;

        Object.assign(proto, {
            _removeEntitySafe(chart, id) {
                if (!chart || !id || typeof chart.removeEntity !== 'function') return;
                try { chart.removeEntity(id, { disableUndo: true }); } catch (_) {}
            },

            _resetTradeReplayShapes(keepCtx = true) {
                const { chart } = this._getChartAndIframe();
                if (this._tradeReplayStudyId) {
                    const p = this._tradeReplayStudyId;
                    this._tradeReplayStudyId = null;
                    Promise.resolve(p).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                }
                this._tradeReplayStudyRes = '';
                if (Array.isArray(this._tradeReplayLineIds) && this._tradeReplayLineIds.length) {
                    const ids = this._tradeReplayLineIds.splice(0);
                    for (const p of ids) Promise.resolve(p).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                }
                if (this._tradeReplayLegIds && this._tradeReplayLegIds.size > 0) {
                    for (const p of this._tradeReplayLegIds.values()) {
                        Promise.resolve(p).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                    }
                    this._tradeReplayLegIds.clear();
                }
                this._tradeReplayEntryDrawn = false;
                this._tradeReplayExitDrawn = false;
                this._tradeReplaySlTpEndSec = 0;
                if (!keepCtx) {
                    this._tradeReplayCtx = null;
                    try { window.TVBrokerPanel?.clearHistoryChartHighlight?.(); } catch (_) {}
                }
            },

            clearTradeReplayContext(clearShapes = true) {
                if (clearShapes) this._resetTradeReplayShapes(false);
                else this._tradeReplayCtx = null;
            },

            _syncTradeReplayVisuals() {
                const ctx = this._tradeReplayCtx;
                if (!this.active || !ctx) return;
                const { chart } = this._getChartAndIframe();
                if (!chart) return;
                const st = this._getLiveSeriesBarState();
                if (!(st.size > 0)) return;

                const cutSec = Number(this.cutoffSec || 0);
                const resStr = String(this.chartRes || '5');
                const resSec = Math.max(1, resolutionToSec(resStr));
                const endTarget = Number(ctx.endSec > ctx.openSec ? ctx.endSec : ctx.openSec);
                const halfPad = endTarget === ctx.openSec ? Math.max(30, Math.floor(resSec * 0.6)) : 0;
                const pg = window.TVChartPlotGuard;
                const plotWin = (pg && typeof pg.clampPlotWindow === 'function')
                    ? pg.clampPlotWindow(Number(ctx.openSec || cutSec), endTarget, resSec, cutSec || Number(ctx.openSec || 0), { halfPad })
                    : { from: Math.max(1, Number(ctx.openSec || cutSec) - halfPad), to: Math.max(1, endTarget + halfPad) };
                const boxFrom = plotWin.from;
                const boxTo = plotWin.to;
                const tlCol = ctx.isOpenInventory ? '#2962ff' : (ctx.isWin ? '#089981' : '#f23645');
                const bgColorIdx = ctx.isOpenInventory ? 2 : (ctx.isWin ? 0 : 1);

                // 1. Shaded Trade Flow Highlight background study (candles reveal progressively as cutoffSec advances)
                if (typeof chart.createStudy === 'function' && (!this._tradeReplayStudyId || this._tradeReplayStudyRes !== resStr)) {
                    if (this._tradeReplayStudyId) {
                        const oldStudy = this._tradeReplayStudyId;
                        this._tradeReplayStudyId = null;
                        Promise.resolve(oldStudy).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                    }
                    this._tradeReplayStudyRes = resStr;
                    try {
                        const studyPromise = chart.createStudy('Trade Flow Highlight', true, false, {
                            from_sec: boxFrom,
                            to_sec: boxTo,
                            color_idx: bgColorIdx,
                            res_sec: resSec
                        }, null, { disableUndo: true });
                        this._tradeReplayStudyId = studyPromise;
                    } catch (_) {}
                }

                // Rewind cleanup: if cutoffSec stepped/jumped back before openSec or endSec, strip stale exit/entry lines
                if (this._tradeReplayExitDrawn && ctx.endSec > 0 && cutSec < ctx.endSec) {
                    for (const p of this._tradeReplayLineIds.splice(0)) {
                        Promise.resolve(p).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                    }
                    this._tradeReplayEntryDrawn = false;
                    this._tradeReplayExitDrawn = false;
                    this._tradeReplaySlTpEndSec = 0;
                    ctx.completed = false;
                } else if (this._tradeReplayEntryDrawn && cutSec < ctx.openSec) {
                    for (const p of this._tradeReplayLineIds.splice(0)) {
                        Promise.resolve(p).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                    }
                    this._tradeReplayEntryDrawn = false;
                    this._tradeReplayExitDrawn = false;
                    this._tradeReplaySlTpEndSec = 0;
                }

                // 2. Entry vertical line (appears right on the entry candle)
                if (!this._tradeReplayEntryDrawn && ctx.openSec > 0 && cutSec >= ctx.openSec && typeof chart.createShape === 'function') {
                    this._tradeReplayEntryDrawn = true;
                    try {
                        this._tradeReplayLineIds.push(chart.createShape({ time: ctx.openSec }, {
                            shape: 'vertical_line',
                            lock: true,
                            disableSelection: true,
                            disableSave: true,
                            disableUndo: true,
                            overrides: { linecolor: '#2962ff', linewidth: 1, linestyle: 2 }
                        }));
                    } catch (_) {}
                }

                // 3. SL / TP guide lines once entry has triggered; finalized when exit candle lands
                const slTpEnd = (ctx.endSec > 0 && cutSec >= ctx.endSec)
                    ? boxTo
                    : Math.max(ctx.openSec + resSec * 4, ctx.endSec || (cutSec + resSec * 4));
                if (ctx.openSec > 0 && cutSec >= ctx.openSec && !(this._tradeReplaySlTpEndSec > 0) && typeof chart.createMultipointShape === 'function') {
                    this._tradeReplaySlTpEndSec = slTpEnd;
                    if (Number(ctx.sl) > 0) {
                        try {
                            this._tradeReplayLineIds.push(chart.createMultipointShape([
                                { time: boxFrom, price: Number(ctx.sl) },
                                { time: slTpEnd, price: Number(ctx.sl) }
                            ], {
                                shape: 'trend_line',
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { linecolor: '#f23645', linewidth: 1, linestyle: 2 }
                            }));
                        } catch (_) {}
                    }
                    if (Number(ctx.tp) > 0) {
                        try {
                            this._tradeReplayLineIds.push(chart.createMultipointShape([
                                { time: boxFrom, price: Number(ctx.tp) },
                                { time: slTpEnd, price: Number(ctx.tp) }
                            ], {
                                shape: 'trend_line',
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { linecolor: '#089981', linewidth: 1, linestyle: 2 }
                            }));
                        } catch (_) {}
                    }
                }

                // 4. Final Exit vertical line + P&L trajectory trend_line when final exit candle arrives
                if (!this._tradeReplayExitDrawn && ctx.endSec > 0 && cutSec >= ctx.endSec) {
                    this._tradeReplayExitDrawn = true;
                    if (ctx.endSec > ctx.openSec && typeof chart.createShape === 'function') {
                        try {
                            this._tradeReplayLineIds.push(chart.createShape({ time: ctx.endSec }, {
                                shape: 'vertical_line',
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { linecolor: tlCol, linewidth: 1, linestyle: 2 }
                            }));
                        } catch (_) {}
                    }
                    if (!ctx.isOpenInventory && ctx.openPrice > 0 && ctx.closePrice > 0 && typeof chart.createMultipointShape === 'function') {
                        try {
                            this._tradeReplayLineIds.push(chart.createMultipointShape([
                                { time: ctx.openSec, price: ctx.openPrice },
                                { time: ctx.endSec, price: ctx.closePrice }
                            ], {
                                shape: 'trend_line',
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { linecolor: tlCol, linewidth: 2, linestyle: 2 }
                            }));
                        } catch (_) {}
                    }
                }

                // 5. Progressive real-time leg arrows: appear when leg.sec <= cutSec; remove if rewound (capped for long campaigns)
                const rawLegs = Array.isArray(ctx.legs) ? ctx.legs : [];
                const maxLegs = pg?.MAX_CAMPAIGN_LEGS || 60;
                const legs = rawLegs.length > maxLegs
                    ? ((pg && typeof pg.sampleItems === 'function') ? pg.sampleItems(rawLegs, maxLegs).items : rawLegs.slice(0, maxLegs))
                    : rawLegs;
                for (let i = 0; i < legs.length; i++) {
                    const lg = legs[i];
                    if (!lg || !(lg.sec > 0) || !(lg.px > 0)) continue;
                    const shouldShow = Number(lg.sec) <= cutSec;
                    const existing = this._tradeReplayLegIds.get(i);
                    if (shouldShow && !existing && typeof chart.createShape === 'function') {
                        const col = lg.side === 'BUY' ? '#089981' : '#f23645';
                        try {
                            const sp = chart.createShape({ time: lg.sec, price: lg.px }, {
                                shape: lg.side === 'BUY' ? 'arrow_up' : 'arrow_down',
                                text: lg.label || lg.shortLabel || lg.side,
                                lock: true,
                                disableSelection: true,
                                disableSave: true,
                                disableUndo: true,
                                overrides: { color: col, arrowColor: col, fontsize: 11, bold: true }
                            });
                            this._tradeReplayLegIds.set(i, sp);
                        } catch (_) {}
                    } else if (!shouldShow && existing) {
                        this._tradeReplayLegIds.delete(i);
                        Promise.resolve(existing).then((id) => this._removeEntitySafe(chart, id)).catch(() => {});
                    }
                }

                // 6. Sync companion Trade Replay overlay HUD if available
                try {
                    window.TVBrokerPanel?._syncTradeReplayOverlay?.(ctx, cutSec, Boolean(ctx.completed));
                } catch (_) {}
            },

            getQueuedActionEta(targetTsMs, symbol = null) {
                const targetMs = Number(targetTsMs || 0);
                const pt = window.PaperTrading;
                const sym = String(symbol || this.symbol || window.TradeUIInstance?.currentSymbol || window._tvCurrentSymbol || '').trim();
                const clean = cleanSymName(sym);
                let curSec = 0;
                if (this.active && (!clean || clean === cleanSymName(this.symbol)) && Number(this.cutoffSec || 0) > 0) {
                    curSec = Number(this.cutoffSec);
                } else if (pt && typeof pt.getSavedReplayCursor === 'function' && clean) {
                    curSec = Number(pt.getSavedReplayCursor(sym, null)?.cutoffSec || 0);
                }
                if (!(curSec > 0)) curSec = Math.floor(Date.now() / 1000);
                const curMs = curSec * 1000;

                const diffMs = Math.max(0, targetMs - curMs);
                const totalMins = diffMs === 0 ? 0 : Math.max(1, Math.ceil(diffMs / 60000));
                const dd = Math.floor(totalMins / 1440);
                const hh = Math.floor((totalMins % 1440) / 60);
                const mm = totalMins % 60;
                const pad2 = (n) => String(n).padStart(2, '0');
                const dhmText = `${pad2(dd)}d ${pad2(hh)}h ${pad2(mm)}m`;

                let tf = String(this.chartRes || '');
                if (!tf) {
                    try { tf = String(window.tvWidget?.activeChart?.()?.resolution?.() || '60'); } catch (_) { tf = '60'; }
                }
                const tfSec = Math.max(1, resolutionToSec(tf));
                const tfMs = tfSec * 1000;
                const off = this._getAnchorOffsetMs(clean, tf);
                const curBucket = bucketStartMs(curMs, tf, off);
                const targetBucket = bucketStartMs(targetMs, tf, off);

                let barsLeft = 0;
                let barsExact = false;
                if (diffMs <= 0) {
                    barsLeft = 0;
                    barsExact = true;
                } else {
                    const sameSym = this.active && (!clean || clean === cleanSymName(this.symbol));
                    const capBars = (sameSym && this._capturedBarsByRes && this._capturedBarsByRes.get(tf)) || [];
                    const preBars = sameSym ? (this._preloadedFutureChartBars || []) : [];
                    const qBars = sameSym ? (this._queue || []) : [];
                    const seenBuckets = new Set();
                    let maxKnownBarMs = 0;

                    const scanArr = (arr) => {
                        for (let i = 0; i < arr.length; i++) {
                            const b = arr[i];
                            if (!b) continue;
                            const tRaw = Number(b.time || 0);
                            const tMs = tRaw > 1e12 ? tRaw : tRaw * 1000;
                            if (!(tMs > 0)) continue;
                            if (tMs > maxKnownBarMs) maxKnownBarMs = tMs;
                            const bkt = bucketStartMs(tMs, tf, off);
                            if (bkt > curBucket && bkt <= targetBucket) {
                                seenBuckets.add(bkt);
                            }
                        }
                    };
                    if (capBars.length) scanArr(capBars);
                    if (preBars.length) scanArr(preBars);
                    if (qBars.length) scanArr(qBars);

                    if (maxKnownBarMs > curMs) {
                        const knownEndMs = maxKnownBarMs + tfMs;
                        if (knownEndMs >= targetMs) {
                            barsLeft = seenBuckets.size;
                            barsExact = true;
                        } else {
                            barsLeft = seenBuckets.size + Math.max(0, Math.ceil((targetMs - knownEndMs) / tfMs));
                            barsExact = false;
                        }
                    } else {
                        const bktSpan = Math.max(0, Math.round((targetBucket - curBucket) / tfMs));
                        barsLeft = bktSpan;
                        barsExact = bktSpan === 0 && diffMs < tfMs;
                    }
                }

                const barWord = barsLeft === 1 ? 'bar' : 'bars';
                const prefix = barsExact ? '' : '~';
                const barsText = `${prefix}${barsLeft} ${barWord}`;
                const barsShort = `${prefix}${barsLeft}b`;
                return {
                    barsLeft,
                    barsExact,
                    barsText,
                    barsShort,
                    diffMs,
                    dd,
                    hh,
                    mm,
                    dhmText,
                    combinedText: `${barsText} · ${dhmText}`
                };
            },

            async fastForwardToQueuedOrder(actionId = null, symbol = null) {
                if (this._fastForwarding) return { success: false, busy: true };
                const pt = window.PaperTrading;
                if (!pt || typeof pt.getQueuedFutureOrders !== 'function') {
                    return { success: false, error: 'Paper Trading not ready' };
                }
                const symArg = String(symbol || this.symbol || window.TradeUIInstance?.currentSymbol || window._tvCurrentSymbol || '').trim();
                const queue = pt.getQueuedFutureOrders(symArg);
                if (!queue.length) return { success: false, error: 'No queued future orders' };
                const target = actionId
                    ? (queue.find(a => String(a.id) === String(actionId)) || queue[0])
                    : queue[0];
                if (!target) return { success: false, error: 'Queued order not found' };

                const targetSym = String(target.symbol || symArg || '').trim();
                const targetMs = Number(target.ts || 0);
                const targetSec = Math.floor(targetMs / 1000);
                if (!(targetSec > 0)) return { success: false, error: 'Invalid queued order timestamp' };

                this._fastForwarding = true;
                this.pause();
                this._closeMenus();
                try {
                    const ui = window.TradeUIInstance;
                    // Ensure chart is on target symbol if invoked for another ticker from Paper dock
                    if (targetSym && cleanSymName(ui?.currentSymbol || this.symbol) !== cleanSymName(targetSym)) {
                        if (ui && typeof ui.switchChartSymbol === 'function') {
                            await Promise.resolve(ui.switchChartSymbol(targetSym));
                            await new Promise(r => setTimeout(r, 120));
                        }
                    }
                    if (!this.active || cleanSymName(this.symbol) !== cleanSymName(targetSym || this.symbol)) {
                        await this.jumpToTimestamp(targetSec, true, undefined, { skipRewindGuard: true });
                        await this._waitForSubscriber(1500);
                        const px = Number(pt.getLivePrice?.(this.symbol)?.bid || pt.getLivePrice?.(this.symbol)?.last || 0);
                        pt.processQueuedActionsUpTo?.(this.symbol, Math.max(targetMs, targetSec * 1000), px);
                        this._renderBar();
                        ui?.renderOnChartWidget?.();
                        window.FyersAPI?.showToast?.(`Fast-forwarded to ${target.label} (${target.timeIst})`, 'success');
                        return { success: true, targetId: target.id, cutoffSec: this.cutoffSec, processedBars: 0 };
                    }

                    if (this.cutoffSec * 1000 > targetMs) {
                        const px = Number(pt.getLivePrice?.(this.symbol)?.bid || pt.getLivePrice?.(this.symbol)?.last || 0);
                        pt.processQueuedActionsUpTo?.(this.symbol, Math.max(targetMs, this.cutoffSec * 1000), px);
                        this._renderBar();
                        ui?.renderOnChartWidget?.();
                        return { success: true, targetId: target.id, cutoffSec: this.cutoffSec, processedBars: 0 };
                    }

                    const stepBars = [];
                    const maxStepCap = 6000;
                    for (let hop = 0; hop < 60 && stepBars.length < maxStepCap; hop++) {
                        this._drainRawSourceToQueue(2500);
                        while (this._queue.length > 0 && Number(this._queue[0].time) <= targetMs) {
                            stepBars.push(this._queue.shift());
                        }
                        if (this._queue.length > 0 && Number(this._queue[0].time) > targetMs) break;
                        if (stepBars.length > 0 && Number(stepBars[stepBars.length - 1].time) >= targetMs) break;
                        if (this._lastFetchHadError) break;
                        const rawExhausted = !this._rawForwardBars || (this._rawForwardCursorIdx || 0) >= this._rawForwardBars.length;
                        if (this._queueFetchedToSec >= Math.max(targetSec + 5, this.cutoffSec + 5) && rawExhausted) {
                            break;
                        }
                        const prevFetchedTo = this._queueFetchedToSec;
                        await this._prefetchQueue();
                        this._drainRawSourceToQueue(2500);
                        if (this._queue.length === 0 && this._queueFetchedToSec === prevFetchedTo) break;
                    }

                    if (stepBars.length === 0 && Array.isArray(this._preloadedFutureChartBars) && this._preloadedFutureChartBars.length > 0) {
                        for (const fb of this._preloadedFutureChartBars) {
                            if (!fb) continue;
                            const tMs = Number(fb.time) > 1e12 ? Number(fb.time) : Number(fb.time) * 1000;
                            if (tMs > this.cutoffSec * 1000 && tMs <= targetMs) {
                                stepBars.push({ ...fb, time: tMs });
                            }
                        }
                    }

                    const spreadFn = ui && typeof ui._computeSyntheticSpread === 'function'
                        ? (px) => ui._computeSyntheticSpread(px, this.symbol)
                        : () => 0;
                    const isInd = Boolean(ui && typeof ui._isIndianSymbol === 'function' && ui._isIndianSymbol(this.symbol));

                    if (stepBars.length > 0 && stepBars.length <= 160) {
                        for (let i = 0; i < stepBars.length; i++) {
                            this._applyReplayBar(stepBars[i], i === stepBars.length - 1);
                        }
                    } else if (stepBars.length > 160) {
                        for (let i = 0; i < stepBars.length; i++) {
                            const sb = stepBars[i];
                            const barMs = Number(sb.time);
                            this.cutoffSec = Math.floor(barMs / 1000);
                            const openPx = Number(sb.open ?? sb.close ?? 0);
                            const closePx = Number(sb.close ?? openPx);
                            const sp = spreadFn(closePx);
                            if (openPx > 0 && pt.onPriceTick) {
                                pt.onPriceTick(this.symbol, openPx, Number((openPx + sp).toFixed(isInd ? 2 : 5)), barMs);
                            }
                            pt.processQueuedActionsUpTo?.(this.symbol, barMs, openPx);
                            const isUp = closePx >= Number(sb.open ?? closePx);
                            const pts = this.intrabarTicks
                                ? (isUp ? [sb.open, sb.low, sb.high, sb.close] : [sb.open, sb.high, sb.low, sb.close])
                                : [sb.close];
                            for (const px of pts) {
                                const nPx = Number(px);
                                if (Number.isFinite(nPx) && pt.onPriceTick) {
                                    pt.onPriceTick(this.symbol, nPx, Number((nPx + sp).toFixed(isInd ? 2 : 5)), barMs);
                                }
                            }
                        }
                        await this.jumpToTimestamp(Math.max(this.cutoffSec, targetSec), false, undefined, { skipRewindGuard: true });
                    }

                    const finalCutoffSec = Math.max(this.cutoffSec, targetSec);
                    this.cutoffSec = finalCutoffSec;
                    const finalBar = stepBars.length > 0 ? stepBars[stepBars.length - 1] : null;
                    const finalPx = Number(finalBar?.close ?? pt.getLivePrice?.(this.symbol)?.bid ?? pt.getLivePrice?.(this.symbol)?.last ?? 0);
                    if (finalPx > 0 && ui && typeof ui.onLivePriceUpdate === 'function' && cleanSymName(ui.currentSymbol) === cleanSymName(this.symbol)) {
                        const sp = spreadFn(finalPx);
                        ui.onLivePriceUpdate(finalPx, this.symbol, finalPx, Number((finalPx + sp).toFixed(isInd ? 2 : 5)), { _fromReplay: true });
                    }
                    pt.processQueuedActionsUpTo?.(this.symbol, Math.max(targetMs, finalCutoffSec * 1000), finalPx);
                    pt.saveReplayCursor?.(this.cutoffSec, this.symbol, this.chartRes);
                    this._persistTabReplaySession();
                    this._syncTradeReplayVisuals();
                    this._renderBar();
                    ui?.renderOnChartWidget?.();
                    window.TVBrokerPanel?.renderOrPatch?.('paper', true);
                    window.FyersAPI?.showToast?.(`Fast-forwarded to ${target.label} (${target.timeIst})`, 'success');
                    return { success: true, targetId: target.id, cutoffSec: this.cutoffSec, processedBars: stepBars.length };
                } finally {
                    this._fastForwarding = false;
                }
            }
        });
    });
})(window);
