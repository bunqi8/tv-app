/**
 * Crosshair Quick Action Rail module extracted from hover_price_scale.js.
 * Renders the mode-aware quick action pill only when TradingView crosshair dashed lines
 * are visible on the main chart pane and hides immediately over any order box Y-band.
 */
(function (globalScope) {
    'use strict';

    const FALLBACK_BOLT_SVG = '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true" style="flex-shrink:0;"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>';

    function resolveBoltSvg() {
        const ou = globalScope.TVOrderUI;
        return (ou && ou.svgSized && ou.svgSized('bolt', 9)) || (ou && ou.ICONS && ou.ICONS.bolt) || FALLBACK_BOLT_SVG;
    }

    function isYBandClearOfOrders(ui, docRef, localY, railH = 20, localX = NaN, cvRect = null, ifRect = null) {
        try {
            if (!ui || !Number.isFinite(localY)) return false;
            const halfRail = Math.max(11, Math.ceil(Number(railH || 20) / 2) + 2);
            const lineTol = Math.max(28, halfRail + 16);
            const cardPadY = Math.max(20, halfRail + 8);
            if (typeof document !== 'undefined' && cvRect && ifRect) {
                const uop = document.getElementById('tv-universal-orders-pill');
                if (uop && uop.style.display !== 'none' && typeof uop.getBoundingClientRect === 'function') {
                    const pr = uop.getBoundingClientRect();
                    if (pr && pr.width > 10 && pr.height > 10) {
                        const relTop = pr.top - (ifRect.top + cvRect.top);
                        const relBot = pr.bottom - (ifRect.top + cvRect.top);
                        if (localY >= relTop - halfRail && localY <= relBot + halfRail) return false;
                    }
                }
            }
            if (typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') return true;
            for (const [, d] of ui._getAllChartGroupEntries()) {
                if (!d || d.destroyed) continue;
                for (const ad of [d.posLine, d.line, d.tpLine, d.slLine, d.dynSlLine, d.tpArmLine, d.slArmLine]) {
                    if (!ad || ad._tvClusterHiddenPeer || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                    const m = ui._getLineCanvasHitMetrics(ad);
                    if (!m) continue;
                    if (Number.isFinite(m.y) && Math.abs(localY - m.y) <= lineTol) return false;
                    const c = m.cache;
                    if (c && Number.isFinite(c.top) && Number.isFinite(c.bottom)) {
                        if (localY >= c.top - cardPadY && localY <= c.bottom + cardPadY) return false;
                        if (Number.isFinite(localX) && Number.isFinite(c.left) && Number.isFinite(c.right)
                            && localX >= c.left - 34 && localX <= c.right + 28
                            && localY >= c.top - 26 && localY <= c.bottom + 26) {
                            return false;
                        }
                    }
                }
            }
        } catch (_) {}
        return true;
    }

    function getMainPaneCrosshairState(ui, getPaneWidgetsFn = null) {
        if (globalScope.TVChartBridge && typeof globalScope.TVChartBridge.getMainPaneCrosshairState === 'function') {
            return globalScope.TVChartBridge.getMainPaneCrosshairState(ui);
        }
        try {
            const w = (ui && ui.widget) || globalScope.tvWidget;
            const ch = w && (typeof w.activeChart === 'function' ? w.activeChart() : (typeof w.chart === 'function' ? w.chart() : null));
            const cw = ch && ch._chartWidget;
            const mWrap = cw && typeof cw.model === 'function' ? cw.model() : (ch && typeof ch.model === 'function' ? ch.model() : null);
            const mdl = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
            const cs = mdl && typeof mdl.crosshairSource === 'function' ? mdl.crosshairSource() : null;
            if (!cs) return { available: false, visible: false };
            const pws = typeof getPaneWidgetsFn === 'function'
                ? getPaneWidgetsFn(ch)
                : ((cw && (typeof cw.paneWidgets === 'function' ? cw.paneWidgets() : cw._paneWidgets)) || []);
            const mainPw = (Array.isArray(pws) && pws.length > 0) ? pws[0] : null;
            const mainPaneState = mainPw ? (typeof mainPw.state === 'function' ? mainPw.state() : mainPw._state) : null;
            const selVal = cs.selectPointMode && typeof cs.selectPointMode === 'function' && cs.selectPointMode()?.value?.();
            const isSelectPt = Boolean(selVal != null && selVal !== 0 && selVal !== 'none' && selVal !== 'None');
            const lockedPane = typeof cs.lockedPane === 'function' ? cs.lockedPane() : null;
            const activePane = lockedPane !== undefined && lockedPane !== null ? lockedPane : cs.pane;
            const linesVisible = cs.areLinesVisible !== false || isSelectPt;
            const hiddenByFlag = Boolean(typeof cs.linesShouldBeHidden === 'function' && cs.linesShouldBeHidden());
            const onMainPane = !mainPaneState || activePane === mainPaneState;
            const trackingActive = Boolean((mainPw && typeof mainPw.trackingModeEnabled === 'function' && mainPw.trackingModeEnabled()) || isSelectPt || lockedPane != null);
            const yNum = Number(cs.y);
            const isVisible = Boolean((cs.visible || lockedPane != null) && linesVisible && !hiddenByFlag && onMainPane && Number.isFinite(yNum));
            return {
                available: true,
                visible: isVisible,
                areLinesVisible: linesVisible,
                trackingActive,
                x: Number(cs.x),
                y: yNum,
                price: Number(cs.price),
                crosshairSource: cs,
                chart: ch
            };
        } catch (_) {
            return { available: false, visible: false };
        }
    }

    function computeQuickAxisActionsAtPrice(ui, rawPrice, deps = {}) {
        if (!ui) return null;
        const sym = ui.currentSymbol || '';
        const cleanSym = String(sym).split(':').pop().toUpperCase().trim();
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(sym) : 2;
        const roundPx = (p) => (typeof ui._roundTargetPrice === 'function' && p > 0)
            ? ui._roundTargetPrice(p, sym)
            : Number(Number(p || 0).toFixed(dec));
        const price = roundPx(Number(rawPrice || 0));
        if (!(price > 0)) return null;
        if (typeof ui.syncPricesWithChart === 'function') {
            try { ui.syncPricesWithChart(); } catch (_) {}
        }
        const ask = Number(ui.currentAsk || 0);
        const bid = Number(ui.currentBid || 0);
        const symPos = (Array.isArray(ui.positions) ? ui.positions : []).filter((p) => {
            if (!p || Number(p.lots || 0) <= 1e-6) return false;
            return String(p.symbol || '').split(':').pop().toUpperCase().trim() === cleanSym;
        });
        let buyLots = 0;
        let sellLots = 0;
        let openPxSum = 0;
        for (const p of symPos) {
            const l = Number(p.lots || 0);
            const op = Number(p.open_price || p.price_open || 0);
            if (op > 0) openPxSum += op * l;
            if (String(p.type || 'BUY').toUpperCase().includes('SELL')) sellLots += l;
            else buyLots += l;
        }
        const totalOpenLots = Math.round((buyLots + sellLots) * 1e6) / 1e6;
        const avgEntryPx = (openPxSum > 0 && totalOpenLots > 1e-6) ? (openPxSum / totalOpenLots) : 0;
        const chartLastPx = Number((typeof ui.getChartPrice === 'function' ? ui.getChartPrice() : 0) || ui.lastLiveCandlePrice || 0);
        const mid = (ask > 0 && bid > 0) ? (ask + bid) / 2 : (ask || bid || chartLastPx || avgEntryPx || price);
        const fmtQ = (v) => {
            const n = Math.round(Number(v || 0) * 1e6) / 1e6;
            return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
        };
        const lotSpec = typeof ui._getSymbolVolumeSpec === 'function' ? ui._getSymbolVolumeSpec(sym) : null;
        const minLot = Math.max(1e-6, Number((lotSpec && (lotSpec.lot_step || lotSpec.min_lot)) || 0.01));
        const minSplitLots = Math.max(minLot * 2 - 1e-9, (lotSpec && Number(lotSpec.min_lot) > 0 ? Number(lotSpec.min_lot) * 2 - 1e-9 : 2 - 1e-9));
        const te = globalScope.TradingEngine;
        const isHybrid = Boolean(te && typeof te.isHybridMode === 'function' && te.isHybridMode(sym));
        const isNet = Boolean(!isHybrid && te && typeof te.isNettingMode === 'function' && te.isNettingMode(sym));
        const mode = isHybrid ? 'hybrid' : (isNet ? 'net' : 'hedge');
        const actions = [];
        const boltSvg = resolveBoltSvg();
        const pxEps = Math.max(1e-9, Math.pow(10, -dec) * 0.25);
        const canDraft = typeof ui.openDraftOrderLine === 'function';
        const canTarget = typeof ui._queueTargetConfirm === 'function';
        const canDyn = typeof ui._queueDynSlConfirm === 'function';
        const canPool = Boolean(deps.queueHybridPoolCreateConfirm || canTarget);
        const canPoolSplit = Boolean(globalScope.TVDraftOrderModes && typeof globalScope.TVDraftOrderModes.openHybridManageMergedTarget === 'function');
        const hasDynRule = (p) => Boolean(p && ui._getDynamicSlRuleForPos && ui._getDynamicSlRuleForPos(p));

        if (isHybrid) {
            const dirLock = buyLots > 1e-6 ? 'BUY' : (sellLots > 1e-6 ? 'SELL' : null);
            if (totalOpenLots > 1e-6 && symPos[0]) {
                let sum = (te && typeof te.getExitPoolSummary === 'function') ? te.getExitPoolSummary(sym, symPos[0].account_id) : null;
                if (!sum || !(Number(sum.totalOpenLots || 0) > 1e-6)) {
                    const sumClean = (te && typeof te.getExitPoolSummary === 'function') ? te.getExitPoolSummary(cleanSym) : null;
                    if (sumClean && Number(sumClean.totalOpenLots || 0) > 1e-6) sum = sumClean;
                }
                if (!sum || !(Number(sum.totalOpenLots || 0) > 1e-6)) {
                    const fallbackMts = (te && typeof te.getMergedTargets === 'function') ? (te.getMergedTargets(cleanSym) || []) : [];
                    const buildFb = (roleName) => {
                        const ents = fallbackMts.filter(m => m && (m.role === 'sl' ? 'sl' : 'tp') === roleName);
                        const pLots = ents.reduce((s, m) => s + Number(m.lots || 0), 0);
                        const iLots = symPos.filter(p => !ents.some(m => !m.isPoolExit && (m.tickets || []).map(Number).includes(Number(p.ticket))) && Number(roleName === 'tp' ? (p.tp || 0) : (p.sl || 0)) > 0)
                            .reduce((s, p) => s + Number(p.lots || 0), 0);
                        return { remainingFreeLots: Math.max(0, Math.round((totalOpenLots - pLots - iLots) * 1e6) / 1e6), entries: ents };
                    };
                    sum = { side: dirLock || 'BUY', totalOpenLots, tp: buildFb('tp'), sl: buildFb('sl') };
                }
                const posSide = (sum && sum.side) || dirLock || 'BUY';
                const isTpZone = posSide === 'BUY' ? (price > mid + pxEps) : (price < mid - pxEps);
                const isSlZone = posSide === 'BUY' ? (price < mid - pxEps) : (price > mid + pxEps);
                const freeTp = Number(sum?.tp?.remainingFreeLots || 0);
                const freeSl = Number(sum?.sl?.remainingFreeLots || 0);
                const tpEntries = Array.isArray(sum?.tp?.entries) ? sum.tp.entries : [];
                const slEntries = Array.isArray(sum?.sl?.entries) ? sum.sl.entries : [];
                const splitTpEntry = tpEntries.find(x => x && Number(x.lots || 0) >= minSplitLots) || null;
                const splitSlEntry = slEntries.find(x => x && Number(x.lots || 0) >= minSplitLots) || null;
                if (isTpZone) {
                    if (canPool && freeTp > 1e-6) actions.push({ id: 'pool_tp', kind: 'pool', role: 'tp', lots: freeTp, label: `+${fmtQ(freeTp)}`, title: `Add Pool TP (${fmtQ(freeTp)}) @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: symPos[0] });
                    else if (canPoolSplit && splitTpEntry) actions.push({ id: 'pool_split_tp', kind: 'pool_split', role: 'tp', poolEntry: splitTpEntry, label: '÷TP', title: `Split TP Pool to @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: symPos[0] });
                }
                if (isSlZone) {
                    if (canPool && freeSl > 1e-6) {
                        actions.push({ id: 'pool_sl', kind: 'pool', role: 'sl', lots: freeSl, label: `+${fmtQ(freeSl)}`, title: `Add Pool SL (${fmtQ(freeSl)}) @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: symPos[0] });
                        actions.push({ id: 'pool_dyn', kind: 'pool', role: 'dyn_sl', lots: freeSl, useDyn: true, iconHtml: boltSvg, label: `${fmtQ(freeSl)}`, title: `Add Pool Dyn SL (${fmtQ(freeSl)}) @ ${price.toFixed(dec)}`, color: '#8b5cf6', subjectPos: symPos[0] });
                    } else if (canPoolSplit && splitSlEntry) {
                        actions.push({ id: 'pool_split_sl', kind: 'pool_split', role: 'sl', poolEntry: splitSlEntry, label: '÷SL', title: `Split SL Pool to @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: symPos[0] });
                    }
                }
            }
            if (canDraft && (!dirLock || dirLock === 'BUY')) actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY ${price < mid ? 'Limit' : 'Stop'} @ ${price.toFixed(dec)}`, color: '#2962ff' });
            if (canDraft && (!dirLock || dirLock === 'SELL')) actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL ${price > mid ? 'Limit' : 'Stop'} @ ${price.toFixed(dec)}`, color: '#f23645' });
        } else if (isNet) {
            if (symPos.length > 0) {
                const netPos = symPos[0];
                const posSide = String(netPos.type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
                const isTpZone = posSide === 'BUY' ? (price > mid + pxEps) : (price < mid - pxEps);
                const isSlZone = posSide === 'BUY' ? (price < mid - pxEps) : (price > mid + pxEps);
                if (canTarget && isTpZone) {
                    if (!(Number(netPos.tp || 0) > 0)) actions.push({ id: 'net_tp', kind: 'target', role: 'tp', label: '+', title: `Set TP @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: netPos });
                    else if (Number(netPos.lots || 0) >= minSplitLots) actions.push({ id: 'net_split_tp', kind: 'split', role: 'tp', label: '÷TP', title: `Add Split TP leg @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: netPos });
                }
                if (isSlZone) {
                    if (canTarget && !(Number(netPos.sl || 0) > 0)) actions.push({ id: 'net_sl', kind: 'target', role: 'sl', label: '+', title: `Set SL @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: netPos });
                    else if (canTarget && Number(netPos.lots || 0) >= minSplitLots) actions.push({ id: 'net_split_sl', kind: 'split', role: 'sl', label: '÷SL', title: `Add Split SL leg @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: netPos });
                    if (canDyn && !hasDynRule(netPos)) actions.push({ id: 'net_dyn', kind: 'dyn', role: 'dyn_sl', useDyn: true, iconHtml: boltSvg, label: '', title: `Set Dynamic SL @ ${price.toFixed(dec)}`, color: '#8b5cf6', subjectPos: netPos });
                }
            }
            if (canDraft) {
                if (price <= mid) {
                    actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Limit @ ${price.toFixed(dec)}`, color: '#2962ff' });
                    actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Stop @ ${price.toFixed(dec)}`, color: '#f23645' });
                } else {
                    actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Limit @ ${price.toFixed(dec)}`, color: '#f23645' });
                    actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Stop @ ${price.toFixed(dec)}`, color: '#2962ff' });
                }
            }
        } else {
            if (symPos.length > 0 && ((buyLots > 1e-6 && sellLots <= 1e-6) || (sellLots > 1e-6 && buyLots <= 1e-6))) {
                const oneSide = buyLots > 1e-6 ? 'BUY' : 'SELL';
                const isTpZone = oneSide === 'BUY' ? (price > mid + pxEps) : (price < mid - pxEps);
                const isSlZone = oneSide === 'BUY' ? (price < mid - pxEps) : (price > mid + pxEps);
                const missTp = symPos.find(p => !(Number(p.tp || 0) > 0));
                const missSl = symPos.find(p => !(Number(p.sl || 0) > 0));
                const missDynSl = symPos.find(p => !hasDynRule(p));
                if (canTarget && isTpZone && missTp) actions.push({ id: 'hedge_tp', kind: 'target', role: 'tp', label: '+', title: `Set TP for #${missTp.ticket} @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: missTp });
                if (canTarget && isSlZone && missSl) actions.push({ id: 'hedge_sl', kind: 'target', role: 'sl', label: '+', title: `Set SL for #${missSl.ticket} @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: missSl });
                if (canDyn && isSlZone && missDynSl) actions.push({ id: 'hedge_dyn', kind: 'dyn', role: 'dyn_sl', useDyn: true, iconHtml: boltSvg, label: '', title: `Set Dynamic SL for #${missDynSl.ticket}`, color: '#8b5cf6', subjectPos: missDynSl });
            }
            if (canDraft) {
                if (price <= mid) {
                    actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Limit @ ${price.toFixed(dec)}`, color: '#2962ff' });
                    actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Stop @ ${price.toFixed(dec)}`, color: '#f23645' });
                } else {
                    actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Limit @ ${price.toFixed(dec)}`, color: '#f23645' });
                    actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Stop @ ${price.toFixed(dec)}`, color: '#2962ff' });
                }
            }
        }
        return { price, formattedPx: price.toFixed(dec), dec, mode, sym, cleanSym, ask, bid, mid, actions };
    }

    function hideCrosshairQuickRail(ui) {
        const rail = typeof document !== 'undefined' ? document.getElementById('tv-crosshair-quick-rail') : null;
        if (rail) {
            rail.style.display = 'none';
            rail._tvActSig = null;
            rail._tvTouchTapMode = false;
        }
        if (ui) {
            ui._crosshairQuickCtx = null;
            ui._isPointerInCrosshairRail = false;
        }
    }

    function executeQuickAxisAction(ui, ctx, act, deps = {}) {
        if (!ui || !ctx || !act) return false;
        hideCrosshairQuickRail(ui);
        if (ui._mobTapQuickCtx) {
            ui._mobTapQuickCtx = null;
            deps.hideMobileOrderHud?.(ui);
        }
        if (act.kind === 'draft') {
            if (typeof ui.openDraftOrderLine === 'function') {
                ui.openDraftOrderLine(act.side, ctx.price, { forcePending: true });
                return true;
            }
            return false;
        }
        const pos = act.subjectPos;
        if (!pos) return false;
        const entryPair = typeof ui._getAllChartGroupEntries === 'function'
            ? ui._getAllChartGroupEntries().find(([t, d]) => d && !d.destroyed && String(t) === String(pos.ticket))
            : null;
        const entryData = entryPair ? entryPair[1] : null;
        if (act.kind === 'pool_split' && act.poolEntry) {
            if (globalScope.TVDraftOrderModes && typeof globalScope.TVDraftOrderModes.openHybridManageMergedTarget === 'function') {
                globalScope.TVDraftOrderModes.openHybridManageMergedTarget(ui, act.poolEntry, null, { explicit: true, openSplit: true, seedSplitPrice: ctx.price });
                return true;
            }
            return false;
        }
        if (act.kind === 'pool') {
            return deps.queueHybridPoolCreateConfirm ? deps.queueHybridPoolCreateConfirm(ui, pos, entryData, act.useDyn ? 'sl' : act.role, ctx.price, { useDyn: Boolean(act.useDyn) }) : false;
        }
        if (act.kind === 'dyn' && typeof ui._queueDynSlConfirm === 'function') {
            ui._queueDynSlConfirm(entryData, pos, ctx.price, entryData ? entryData.dynSlLine : null);
            return true;
        }
        if ((act.kind === 'target' || act.kind === 'split') && typeof ui._queueTargetConfirm === 'function') {
            const lineObj = act.kind === 'target' && entryData ? (act.role === 'tp' ? entryData.tpLine : entryData.slLine) : null;
            ui._queueTargetConfirm(entryData, pos, { [act.role]: ctx.price }, lineObj);
            if (act.kind === 'split' && ui._pendingTargetConfirm) {
                ui._pendingTargetConfirm.netSplitMode = true;
                const spSpec = typeof ui._getSymbolVolumeSpec === 'function' ? ui._getSymbolVolumeSpec(pos.symbol) : null;
                const minStep = Math.max(1e-6, Number((spSpec && (spSpec.lot_step || spSpec.min_lot)) || 0.01));
                const halfL = Math.max(minStep, Math.round((Number(pos.lots || 2) / 2) * 1e6) / 1e6);
                ui._pendingTargetConfirm.netSplitLots = typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(halfL, pos.symbol) : halfL;
                if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
            }
            return true;
        }
        return false;
    }

    function syncCrosshairQuickRail(ui, e, iframeDoc, targetCanvas, opts, deps = {}) {
        try {
            if (!ui || typeof document === 'undefined') return false;
            if (ui._tvRailForwardingMove) return true;
            const m = deps.getMobileViewportMetrics ? deps.getMobileViewportMetrics(ui) : { vw: globalScope.innerWidth || 1280, vh: globalScope.innerHeight || 800, bottomOffset: 0, isMobileLayout: false, isTouchMode: false };
            const isMobileEnv = Boolean(m.isMobileLayout || m.isTouchMode);
            const isTouchTap = Boolean(opts && opts.touchTap);
            const fromCrosshair = Boolean(opts && opts.fromCrosshair);
            const xh = getMainPaneCrosshairState(ui, deps.getChartPaneWidgets);
            const isTouchCrosshair = Boolean(isMobileEnv && xh.available && xh.visible);
            const isTouchUiMode = Boolean(isMobileEnv || isTouchTap || isTouchCrosshair || (opts && opts.touchCrosshair));
            const railExisting = document.getElementById('tv-crosshair-quick-rail');
            const fromParent = Boolean(opts && opts.fromParentDoc);
            const inRail = Boolean(fromParent || ui._isPointerInCrosshairRail || (railExisting && railExisting.style.display !== 'none' && railExisting.matches && railExisting.matches(':hover')));
            if (!isMobileEnv) {
                if (ui._tvChartScrolling) {
                    hideCrosshairQuickRail(ui);
                    return false;
                }
                if (xh.available) {
                    if (!xh.visible && !(inRail && xh.areLinesVisible !== false)) {
                        hideCrosshairQuickRail(ui);
                        return false;
                    }
                } else if (!e) {
                    hideCrosshairQuickRail(ui);
                    return false;
                }
                if (ui._mouseIsDownInChart) {
                    hideCrosshairQuickRail(ui);
                    return false;
                }
            }
            if (ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated) || ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null || (isMobileEnv && ui._touchHoverPinned)) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const pk = document.getElementById('tv-cluster-picker');
            const hm = document.getElementById('tv-hybrid-merge-popover');
            const mh = document.getElementById('tv-mobile-order-hud');
            if ((pk && pk.style.display !== 'none') || (hm && hm.style.display !== 'none') || (isMobileEnv && mh && mh.style.display !== 'none')) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const dm = globalScope.TVDraftOrderModes;
            const drawBlocked = Boolean(dm && (
                (typeof dm.isDrawingToolCleanMode === 'function' ? dm.isDrawingToolCleanMode() : (typeof dm.isCleanChartMode === 'function' && dm.isCleanChartMode()))
                || (typeof dm.isPointerBlockedByDrawingTool === 'function' && dm.isPointerBlockedByDrawingTool(e ? { target: e.target, clientX: e.clientX, clientY: e.clientY, passiveHover: true } : { passiveHover: true }))
            ));
            if (drawBlocked) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const iframeEl = (ui.widget && ui.widget._iFrame) || (globalScope.tvWidget && globalScope.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
            const ifRect = iframeEl && typeof iframeEl.getBoundingClientRect === 'function' ? iframeEl.getBoundingClientRect() : { left: 0, top: 0 };
            const docRef = iframeDoc || ui._crosshairQuickIframeDoc || (iframeEl && iframeEl.contentDocument) || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
            const cv = (targetCanvas && targetCanvas.getBoundingClientRect ? targetCanvas : null)
                || ui._crosshairQuickCanvas
                || (docRef && typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(docRef) : null);
            const cvRect = cv && cv.getBoundingClientRect ? cv.getBoundingClientRect() : null;
            if (!cvRect || cvRect.width < 120 || cvRect.height < 80) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            ui._crosshairQuickIframeDoc = docRef || null;
            ui._crosshairQuickCanvas = cv;

            const hasEventPt = Boolean(e && Number.isFinite(e.clientY));
            const railH = isTouchUiMode ? 24 : 20;
            const minLocalY = 26;
            const maxLocalY = Math.max(minLocalY, cvRect.height - (isTouchUiMode ? 32 : 24));
            let localX = cvRect.width * 0.5;
            let localY = NaN;
            let px = 0;

            if (!isMobileEnv || (xh.available && xh.visible && Number.isFinite(xh.y)) || hasEventPt) {
                const iframeClientX = hasEventPt && Number.isFinite(e.clientX)
                    ? (fromParent ? (e.clientX - ifRect.left) : e.clientX)
                    : (cvRect.left + (xh.available && Number.isFinite(xh.x) ? xh.x : cvRect.width * 0.5));
                const iframeClientY = hasEventPt
                    ? (fromParent ? (e.clientY - ifRect.top) : e.clientY)
                    : (cvRect.top + (xh.available && Number.isFinite(xh.y) ? xh.y : NaN));
                if (!Number.isFinite(iframeClientY)) {
                    hideCrosshairQuickRail(ui);
                    return false;
                }
                localX = iframeClientX - cvRect.left;
                localY = iframeClientY - cvRect.top;
                if ((!fromCrosshair && (localX < 0 || localX > cvRect.width + (inRail ? 12 : 0))) || localY < minLocalY || localY > maxLocalY) {
                    if (isMobileEnv) {
                        localY = Math.max(minLocalY, Math.min(maxLocalY, localY));
                    } else {
                        hideCrosshairQuickRail(ui);
                        return false;
                    }
                }
                if (!isTouchUiMode && fromParent && cv && typeof cv.dispatchEvent === 'function' && !(e && e.buttons)) {
                    const docWin = (docRef && docRef.defaultView) || (cv.ownerDocument && cv.ownerDocument.defaultView);
                    if (docWin && typeof docWin.MouseEvent === 'function') {
                        ui._tvRailForwardingMove = true;
                        try {
                            cv.dispatchEvent(new docWin.MouseEvent('mousemove', { clientX: iframeClientX, clientY: iframeClientY, bubbles: true, cancelable: false, view: docWin }));
                        } catch (_) {} finally {
                            ui._tvRailForwardingMove = false;
                        }
                    }
                }
                const axisPx = typeof ui._getMainChartPriceAtClientY === 'function' ? ui._getMainChartPriceAtClientY(cv, cvRect.top + localY) : null;
                px = (axisPx > 0) ? axisPx : ((xh.available && xh.price > 0 && !fromParent) ? xh.price : 0);
                if (isMobileEnv && px > 0) {
                    ui._mobQuickRailAnchorPrice = px;
                    ui._mobQuickRailAnchorLocalY = localY;
                }
            } else {
                // Mobile scroll / pan / auto-available sync without active tap or crosshair:
                // track anchored price vertically on the price scale and clamp to pane bounds.
                const p2y = deps.getMainSeriesPriceToY
                    ? deps.getMainSeriesPriceToY(ui)
                    : (globalScope.TVChartBridge && typeof globalScope.TVChartBridge.getMainSeriesPriceToY === 'function'
                        ? globalScope.TVChartBridge.getMainSeriesPriceToY(ui)
                        : null);
                let anchorPx = Number(ui._mobQuickRailAnchorPrice || 0);
                if (!(anchorPx > 0)) {
                    const liveGuess = Number(ui.currentBid || ui.lastLiveCandlePrice || (typeof ui.getChartPrice === 'function' ? ui.getChartPrice() : 0) || 0);
                    anchorPx = liveGuess > 0 ? liveGuess : 0;
                }
                const mappedY = (anchorPx > 0 && typeof p2y === 'function') ? Number(p2y(anchorPx)) : NaN;
                if (Number.isFinite(mappedY)) {
                    if (mappedY >= minLocalY && mappedY <= maxLocalY) {
                        localY = mappedY;
                        px = anchorPx;
                    } else {
                        localY = Math.max(minLocalY, Math.min(maxLocalY, mappedY));
                        const edgePx = typeof ui._getMainChartPriceAtClientY === 'function' ? ui._getMainChartPriceAtClientY(cv, cvRect.top + localY) : null;
                        px = (edgePx > 0) ? edgePx : anchorPx;
                    }
                } else {
                    const fallbackY = Number.isFinite(ui._mobQuickRailAnchorLocalY) ? ui._mobQuickRailAnchorLocalY : Math.round(cvRect.height * 0.45);
                    localY = Math.max(minLocalY, Math.min(maxLocalY, fallbackY));
                    const scaledPx = typeof ui._getMainChartPriceAtClientY === 'function' ? ui._getMainChartPriceAtClientY(cv, cvRect.top + localY) : null;
                    px = (scaledPx > 0) ? scaledPx : anchorPx;
                }
                if (px > 0) {
                    ui._mobQuickRailAnchorPrice = px;
                    ui._mobQuickRailAnchorLocalY = localY;
                }
            }
            if (!isYBandClearOfOrders(ui, docRef, localY, railH, isMobileEnv ? NaN : localX, cvRect, ifRect)) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const ctx = px > 0 ? computeQuickAxisActionsAtPrice(ui, px, deps) : null;
            if (!ctx || !ctx.actions || ctx.actions.length === 0) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            deps.ensureConfirmCardCss?.();
            const vw = m.vw || globalScope.innerWidth || 1280;
            const vh = m.vh || globalScope.innerHeight || 800;
            const rightPx = Math.max(isTouchUiMode ? 6 : 8, Math.round(vw - (ifRect.left + cvRect.right) + 4));
            const minTop = Math.round(ifRect.top + cvRect.top + 24);
            const maxTop = Math.max(minTop, Math.round(vh - (isTouchUiMode ? (m.bottomOffset + railH + 4) : (railH + 24))));
            const topPx = Math.max(minTop, Math.min(maxTop, Math.round(ifRect.top + cvRect.top + localY - Math.round(railH / 2))));
            const tvTb = docRef && typeof docRef.querySelectorAll === 'function' ? docRef.querySelectorAll('.tv-floating-toolbar:not(.i-hidden):not(.i-closed)') : null;
            if (tvTb && tvTb.length > 0) {
                const rRight = vw - rightPx;
                const rLeft = rRight - Math.max(120, (railExisting && railExisting.offsetWidth) || 120);
                for (let ti = 0; ti < tvTb.length; ti++) {
                    const tr = tvTb[ti].getBoundingClientRect && tvTb[ti].getBoundingClientRect();
                    if (!tr || tr.width < 10 || tr.height < 10) continue;
                    const tL = ifRect.left + tr.left - 4;
                    const tR = ifRect.left + tr.right + 4;
                    const tT = ifRect.top + tr.top - 4;
                    const tB = ifRect.top + tr.bottom + 4;
                    if (rLeft < tR && rRight > tL && topPx < tB && (topPx + railH) > tT) {
                        hideCrosshairQuickRail(ui);
                        return false;
                    }
                }
            }
            let rail = railExisting;
            if (!rail) {
                rail = document.createElement('div');
                rail.id = 'tv-crosshair-quick-rail';
                rail.setAttribute('role', 'toolbar');
                rail.setAttribute('aria-label', 'Crosshair quick trade & pool actions');
                document.body.appendChild(rail);
            }
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const mutedCol = isDark ? '#94a3b8' : '#64748b';
            const hairCol = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.11)';
            const fontStack = (globalScope.TVOrderUI && globalScope.TVOrderUI.FONT_STACK) || "-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter','Trebuchet MS',Roboto,sans-serif";
            const themeKey = isDark ? 'dark' : 'light';
            const actSig = `${themeKey}:${isTouchUiMode ? 'mob' : 'desk'}::${ctx.actions.map(a => `${a.id}:${a.label}:${a.color}`).join('|')}`;
            rail.setAttribute('data-theme', themeKey);
            rail._tvTouchTapMode = isTouchUiMode;
            const btnH = isTouchUiMode ? 18 : 15;
            const btnFs = isTouchUiMode ? 10 : 9.5;
            rail.style.cssText = `position:fixed;right:${rightPx}px;top:${topPx}px;max-width:calc(100vw - 12px);z-index:${isTouchUiMode ? 10045 : 23};height:${railH}px;padding:0 3px;display:inline-flex;align-items:center;gap:3px;border:1px solid ${hairCol};border-radius:4px;background:${isDark ? 'rgba(26,30,40,0.95)' : 'rgba(255,255,255,0.97)'};color:${isDark ? '#d1d4dc' : '#131722'};font-family:${fontStack};font-size:${btnFs}px;font-weight:700;box-shadow:${isDark ? '0 2px 10px rgba(0,0,0,0.44)' : '0 2px 8px rgba(15,23,42,0.13)'};backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);user-select:none;box-sizing:border-box;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;white-space:nowrap;touch-action:manipulation;`;
            ui._crosshairQuickCtx = ctx;
            if (isTouchUiMode) {
                ui._mobTapQuickCtx = ctx;
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                deps.hideMobileOrderHud?.(ui, { keepTapQuickCtx: true });
            }
            if (rail._tvActSig !== actSig || !rail.querySelector('.tv-cqr-btns')) {
                rail._tvActSig = actSig;
                const dismissHtml = '';
                rail.innerHTML = `<span class="tv-cqr-px" style="color:${mutedCol};font-variant-numeric:tabular-nums;font-size:${btnFs}px;font-weight:700;padding:0 3px 0 1px;border-right:1px solid ${hairCol};line-height:${btnH - 2}px;flex-shrink:0;">${ctx.formattedPx}</span><span class="tv-cqr-btns" style="display:inline-flex;align-items:center;gap:2.5px;flex-shrink:0;">${ctx.actions.map((a, idx) =>
                    `<button type="button" class="tv-cqr-btn" data-idx="${idx}" data-id="${a.id}" aria-label="${a.title || a.label}" style="--tv-cqr-fg:${a.color};--tv-cqr-bg:${a.color}16;--tv-cqr-brd:${a.color}55;height:${btnH}px;min-width:${isTouchUiMode ? 20 : 17}px;padding:0 ${a.label ? (isTouchUiMode ? '5px' : '4.5px') : '3.5px'};border-radius:3px;font-size:${btnFs}px;font-weight:800;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:2px;cursor:pointer;white-space:nowrap;touch-action:manipulation;">${a.iconHtml ? `<span style="display:inline-flex;align-items:center;">${a.iconHtml}</span>` : ''}${a.label ? `<span>${a.label}</span>` : ''}</button>`
                ).join('')}${dismissHtml}</span>`;
                rail.querySelectorAll('.tv-cqr-btn').forEach((btn) => {
                    btn.onmousedown = (ev) => { if (ev) ev.stopPropagation(); };
                    btn.onclick = (ev) => {
                        if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                        const idx = Number(btn.getAttribute('data-idx'));
                        const actId = btn.getAttribute('data-id');
                        let liveCtx = ui._crosshairQuickCtx;
                        try {
                            if (!rail._tvTouchTapMode && ev && Number.isFinite(ev.clientY) && ev.clientY > 0) {
                                const curIfEl = (ui.widget && ui.widget._iFrame) || (globalScope.tvWidget && globalScope.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
                                const curDoc = ui._crosshairQuickIframeDoc || (curIfEl && curIfEl.contentDocument);
                                const curCv = ui._crosshairQuickCanvas || (curDoc && typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(curDoc) : null);
                                if (curCv && typeof ui._getMainChartPriceAtClientY === 'function') {
                                    const curIfR = curIfEl && typeof curIfEl.getBoundingClientRect === 'function' ? curIfEl.getBoundingClientRect() : { left: 0, top: 0 };
                                    const livePx = ui._getMainChartPriceAtClientY(curCv, ev.clientY - curIfR.top);
                                    const freshCtx = livePx > 0 ? computeQuickAxisActionsAtPrice(ui, livePx, deps) : null;
                                    if (freshCtx && Array.isArray(freshCtx.actions) && freshCtx.actions.some(a => a.id === actId)) liveCtx = freshCtx;
                                }
                            }
                        } catch (_) {}
                        const act = (liveCtx && Array.isArray(liveCtx.actions)) ? (liveCtx.actions.find(a => a.id === actId) || liveCtx.actions[idx]) : null;
                        if (act) executeQuickAxisAction(ui, liveCtx, act, deps);
                    };
                });
            } else {
                const pxSpan = rail.querySelector('.tv-cqr-px');
                if (pxSpan) pxSpan.textContent = ctx.formattedPx;
                rail.querySelectorAll('.tv-cqr-btn').forEach((btn) => {
                    const act = ctx.actions[Number(btn.getAttribute('data-idx'))];
                    if (act) btn.setAttribute('aria-label', act.title || act.label);
                    if (btn.hasAttribute && btn.hasAttribute('title')) btn.removeAttribute('title');
                });
            }
            if (!rail._tvRailBound) {
                rail._tvRailBound = true;
                rail.onmouseenter = () => { if (!rail._tvTouchTapMode) ui._isPointerInCrosshairRail = true; };
                rail.onmousemove = (ev) => {
                    if (rail._tvTouchTapMode) return;
                    ui._isPointerInCrosshairRail = true;
                    if (ev && !ev._tvRailHandled) {
                        ev._tvRailHandled = true;
                        syncCrosshairQuickRail(ui, ev, ui._crosshairQuickIframeDoc, ui._crosshairQuickCanvas, { fromParentDoc: true }, deps);
                    }
                };
                rail.onmouseleave = (ev) => {
                    ui._isPointerInCrosshairRail = false;
                    if (rail._tvTouchTapMode) return;
                    const rel = ev && ev.relatedTarget;
                    const intoIframe = Boolean(rel && (rel.tagName === 'IFRAME' || (ui._crosshairQuickIframeDoc && rel.ownerDocument === ui._crosshairQuickIframeDoc)));
                    if (!intoIframe) hideCrosshairQuickRail(ui);
                };
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    function showMobileEmptyTapHud(ui, targetCanvas, clientY, iframeDoc, deps = {}) {
        try {
            if (!ui || typeof document === 'undefined') return false;
            deps.bindMobileVisualViewport?.(ui);
            return syncCrosshairQuickRail(ui, { target: targetCanvas, clientY }, iframeDoc, targetCanvas, { touchTap: true }, deps);
        } catch (_) {
            return false;
        }
    }

    globalScope.TVCrosshairQuickRail = {
        isYBandClearOfOrders,
        getMainPaneCrosshairState,
        computeQuickAxisActionsAtPrice,
        hideCrosshairQuickRail,
        executeQuickAxisAction,
        syncCrosshairQuickRail,
        showMobileEmptyTapHud
    };
})(typeof window !== 'undefined' ? window : globalThis);
