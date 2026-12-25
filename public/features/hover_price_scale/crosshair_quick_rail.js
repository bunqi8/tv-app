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
        const mktStatus = (sym && typeof globalScope.getMarketStatus === 'function') ? globalScope.getMarketStatus(sym) : null;
        const marketClosed = Boolean(mktStatus && mktStatus.isOpen === false);
        const closedPrefix = marketClosed ? 'Market closed · ' : '';
        const rawDefLots = Number(ui.lots || (ui.settings && ui.settings.defaultLots) || 0);
        const lotTag = rawDefLots > 0 ? ` · ${fmtQ(rawDefLots)}` : '';
        const mkDraftLabel = (side, ordKind) => `${side === 'BUY' ? 'Buy' : 'Sell'} ${ordKind}${lotTag}`;
        const mkDraftTitle = (side, ordName, pxStr) => marketClosed
            ? `Market closed · Click: Draft ${side} ${ordName}${lotTag} @ ${pxStr}`
            : `Click: Draft · Hold 0.3s: Place ${side} ${ordName}${lotTag} @ ${pxStr}`;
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
            if (canDraft && (!dirLock || dirLock === 'BUY')) {
                const isStp = !(price < mid);
                actions.push({ id: 'draft_buy', kind: 'draft', ordKind: isStp ? 'stop' : 'limit', side: 'BUY', label: mkDraftLabel('BUY', isStp ? 'Stp' : 'Lmt'), title: mkDraftTitle('BUY', isStp ? 'Stop' : 'Limit', price.toFixed(dec)), color: '#2962ff' });
            }
            if (canDraft && (!dirLock || dirLock === 'SELL')) {
                const isStp = !(price > mid);
                actions.push({ id: 'draft_sell', kind: 'draft', ordKind: isStp ? 'stop' : 'limit', side: 'SELL', label: mkDraftLabel('SELL', isStp ? 'Stp' : 'Lmt'), title: mkDraftTitle('SELL', isStp ? 'Stop' : 'Limit', price.toFixed(dec)), color: '#f23645' });
            }
        } else if (isNet) {
            if (symPos.length > 0) {
                const netPos = symPos[0];
                const posSide = String(netPos.type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
                const isTpZone = posSide === 'BUY' ? (price > mid + pxEps) : (price < mid - pxEps);
                const isSlZone = posSide === 'BUY' ? (price < mid - pxEps) : (price > mid + pxEps);
                if (canTarget && isTpZone) {
                    if (!(Number(netPos.tp || 0) > 0)) actions.push({ id: 'net_tp', kind: 'target', role: 'tp', label: '+TP', title: `${closedPrefix}Set TP @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: netPos });
                    else if (Number(netPos.lots || 0) >= minSplitLots) actions.push({ id: 'net_split_tp', kind: 'split', role: 'tp', label: '÷TP', title: `${closedPrefix}Add Split TP leg @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: netPos });
                }
                if (isSlZone) {
                    if (canTarget && !(Number(netPos.sl || 0) > 0)) actions.push({ id: 'net_sl', kind: 'target', role: 'sl', label: '+SL', title: `${closedPrefix}Set SL @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: netPos });
                    else if (canTarget && Number(netPos.lots || 0) >= minSplitLots) actions.push({ id: 'net_split_sl', kind: 'split', role: 'sl', label: '÷SL', title: `${closedPrefix}Add Split SL leg @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: netPos });
                    if (canDyn && !hasDynRule(netPos)) actions.push({ id: 'net_dyn', kind: 'dyn', role: 'dyn_sl', useDyn: true, iconHtml: boltSvg, label: 'Dyn', title: `${closedPrefix}Set Dynamic SL @ ${price.toFixed(dec)}`, color: '#8b5cf6', subjectPos: netPos });
                }
            }
            if (canDraft) {
                if (price <= mid) {
                    actions.push({ id: 'draft_buy', kind: 'draft', ordKind: 'limit', side: 'BUY', label: mkDraftLabel('BUY', 'Lmt'), title: mkDraftTitle('BUY', 'Limit', price.toFixed(dec)), color: '#2962ff' });
                    actions.push({ id: 'draft_sell', kind: 'draft', ordKind: 'stop', side: 'SELL', label: mkDraftLabel('SELL', 'Stp'), title: mkDraftTitle('SELL', 'Stop', price.toFixed(dec)), color: '#f23645' });
                } else {
                    actions.push({ id: 'draft_sell', kind: 'draft', ordKind: 'limit', side: 'SELL', label: mkDraftLabel('SELL', 'Lmt'), title: mkDraftTitle('SELL', 'Limit', price.toFixed(dec)), color: '#f23645' });
                    actions.push({ id: 'draft_buy', kind: 'draft', ordKind: 'stop', side: 'BUY', label: mkDraftLabel('BUY', 'Stp'), title: mkDraftTitle('BUY', 'Stop', price.toFixed(dec)), color: '#2962ff' });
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
                if (canTarget && isTpZone && missTp) actions.push({ id: 'hedge_tp', kind: 'target', role: 'tp', label: '+TP', title: `${closedPrefix}Set TP for #${missTp.ticket} @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: missTp });
                if (canTarget && isSlZone && missSl) actions.push({ id: 'hedge_sl', kind: 'target', role: 'sl', label: '+SL', title: `${closedPrefix}Set SL for #${missSl.ticket} @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: missSl });
                if (canDyn && isSlZone && missDynSl) actions.push({ id: 'hedge_dyn', kind: 'dyn', role: 'dyn_sl', useDyn: true, iconHtml: boltSvg, label: 'Dyn', title: `${closedPrefix}Set Dynamic SL for #${missDynSl.ticket}`, color: '#8b5cf6', subjectPos: missDynSl });
            }
            if (canDraft) {
                if (price <= mid) {
                    actions.push({ id: 'draft_buy', kind: 'draft', ordKind: 'limit', side: 'BUY', label: mkDraftLabel('BUY', 'Lmt'), title: mkDraftTitle('BUY', 'Limit', price.toFixed(dec)), color: '#2962ff' });
                    actions.push({ id: 'draft_sell', kind: 'draft', ordKind: 'stop', side: 'SELL', label: mkDraftLabel('SELL', 'Stp'), title: mkDraftTitle('SELL', 'Stop', price.toFixed(dec)), color: '#f23645' });
                } else {
                    actions.push({ id: 'draft_sell', kind: 'draft', ordKind: 'limit', side: 'SELL', label: mkDraftLabel('SELL', 'Lmt'), title: mkDraftTitle('SELL', 'Limit', price.toFixed(dec)), color: '#f23645' });
                    actions.push({ id: 'draft_buy', kind: 'draft', ordKind: 'stop', side: 'BUY', label: mkDraftLabel('BUY', 'Stp'), title: mkDraftTitle('BUY', 'Stop', price.toFixed(dec)), color: '#2962ff' });
                }
            }
        }
        return { price, formattedPx: price.toFixed(dec), dec, mode, sym, cleanSym, ask, bid, mid, marketClosed, actions };
    }

    function _clearCqrLeaveTimer(ui) {
        if (ui && ui._cqrLeaveTimer) {
            clearTimeout(ui._cqrLeaveTimer);
            ui._cqrLeaveTimer = null;
        }
    }

    function hideCrosshairQuickRail(ui, opts) {
        const force = Boolean(opts && opts.force);
        if (!force && ui && (ui._cqrHoldActive || ui._cqrLeaveTimer)) return;
        _clearCqrLeaveTimer(ui);
        const doc = typeof document !== 'undefined' ? document : null;
        const rail = doc ? doc.getElementById('tv-crosshair-quick-rail') : null;
        if (rail) {
            rail.style.display = 'none';
            rail._tvActSig = null;
            rail._tvExpanded = false;
            rail._tvHoverLock = false;
            rail._tvTouchTapMode = false;
            if (rail.setAttribute) rail.setAttribute('data-expanded', '0');
        }
        if (globalScope.TVCrosshairRailUI && typeof globalScope.TVCrosshairRailUI.hideMobileBar === 'function') {
            globalScope.TVCrosshairRailUI.hideMobileBar(doc);
        }
        if (ui) {
            ui._crosshairQuickCtx = null;
            ui._cqrLockedCtx = null;
            ui._cqrLockedTopPx = null;
            ui._cqrHoldActive = false;
            ui._isPointerInCrosshairRail = false;
            ui._mobBarOpen = false;
        }
    }

    function executeQuickAxisHoldOrder(ui, ctx, act, targetBtn = null) {
        if (!ui || !ctx || !act || act.kind !== 'draft') return false;
        if (typeof ui._ensureLiveBrokerReady === 'function' && !ui._ensureLiveBrokerReady()) return false;
        const te = globalScope.TradingEngine;
        if (!te || typeof te.placeOrder !== 'function') return false;
        const sideU = String(act.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const dirLock = te.getHybridDirectionalLock ? te.getHybridDirectionalLock(ui.currentSymbol) : null;
        if (dirLock && (dirLock.lockedSide === sideU || dirLock.lockedSide === 'BOTH')) {
            globalScope.FyersAPI?.showToast?.(dirLock.reason, 'warning');
            return false;
        }
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(ui.currentSymbol) : 2;
        const rawPx = Number(ctx.price || 0);
        const orderPx = (typeof ui._roundTargetPrice === 'function' ? ui._roundTargetPrice(rawPx, ui.currentSymbol) : 0) || Number(rawPx.toFixed(dec));
        if (!(orderPx > 0)) return false;
        const spec = typeof ui._getSymbolVolumeSpec === 'function' ? ui._getSymbolVolumeSpec(ui.currentSymbol) : { min_lot: 0.01 };
        const rawLots = Number(ui.lots || (ui.settings && ui.settings.defaultLots) || spec.min_lot || 0.01);
        const lots = typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(rawLots, ui.currentSymbol) : rawLots;
        const isStop = act.ordKind ? act.ordKind === 'stop' : (sideU === 'BUY' ? orderPx > Number(ctx.mid || 0) : orderPx < Number(ctx.mid || 0));
        const quoteSource = sideU === 'BUY' ? 'ask' : 'bid';
        hideCrosshairQuickRail(ui, { force: true });
        Promise.resolve(te.placeOrder({
            symbol: ui.currentSymbol,
            type: sideU,
            orderType: isStop ? 'stop' : 'exact_limit',
            exactLimit: !isStop,
            lots,
            price: orderPx,
            requestedPrice: orderPx,
            sl: 0.0,
            tp: 0.0,
            comment: isStop ? `TV QuickRail ${sideU}_STOP` : `TV QuickRail Exact@${quoteSource.toUpperCase()}`,
            entryTimeframe: typeof ui._getActiveChartResolution === 'function' ? ui._getActiveChartResolution() : undefined,
        })).then((res) => {
            if (typeof ui._handleQuickOrderResponse === 'function') {
                ui._handleQuickOrderResponse(res, { side: sideU, lots, targetPrice: orderPx, isExactLimit: !isStop, quoteSource, targetBtn });
            }
        }).catch((err) => {
            globalScope.FyersAPI?.showToast?.(`Order failed: ${err && err.message ? err.message : String(err)}`, 'error');
        });
        return true;
    }

    function executeQuickAxisAction(ui, ctx, act, deps = {}) {
        if (!ui || !ctx || !act) return false;
        hideCrosshairQuickRail(ui, { force: true });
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
            let isHoverLocked = Boolean(!isMobileEnv && railExisting && railExisting.style.display !== 'none' && (railExisting._tvHoverLock || ui._cqrHoldActive));
            let inRail = Boolean(fromParent || ui._isPointerInCrosshairRail || ui._cqrHoldActive || (railExisting && railExisting.style.display !== 'none' && railExisting.matches && railExisting.matches(':hover')));
            if (!isMobileEnv && (ui._cqrHoldActive || (isHoverLocked && ui._cqrLeaveTimer && (!e || !Number.isFinite(e.clientY) || Math.abs(e.clientY - Number(ui._cqrLockedTopPx || e.clientY)) <= 40)))) {
                return true;
            }
            if (!isMobileEnv && isHoverLocked && fromParent && ui._cqrLockedCtx) {
                return true;
            }
            if (!isMobileEnv) {
                if (ui._tvChartScrolling) {
                    hideCrosshairQuickRail(ui, { force: true });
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
                    hideCrosshairQuickRail(ui, { force: true });
                    return false;
                }
            }
            if (ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated) || ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null || (isMobileEnv && ui._touchHoverPinned)) {
                hideCrosshairQuickRail(ui, { force: true });
                return false;
            }
            const pk = document.getElementById('tv-cluster-picker');
            const hm = document.getElementById('tv-hybrid-merge-popover');
            const mh = document.getElementById('tv-mobile-order-hud');
            if ((pk && pk.style.display !== 'none') || (hm && hm.style.display !== 'none') || (isMobileEnv && mh && mh.style.display !== 'none')) {
                hideCrosshairQuickRail(ui, { force: true });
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
            const railReserve = Math.max(16, Number(ui._tvRightRailReserve || 16));
            const rightPx = Math.max(isTouchUiMode ? 8 : 10, Math.round(vw - (ifRect.left + cvRect.right) + railReserve + 6));
            const minTop = Math.round(ifRect.top + cvRect.top + 24);
            const maxTop = Math.max(minTop, Math.round(vh - (isTouchUiMode ? (m.bottomOffset + railH + 8) : (railH + 24))));
            const rawTopPx = Math.max(minTop, Math.min(maxTop, Math.round(ifRect.top + cvRect.top + localY - Math.round(railH / 2))));
            let topPx = (isHoverLocked && Number.isFinite(ui._cqrLockedTopPx)) ? ui._cqrLockedTopPx : rawTopPx;
            if (!isMobileEnv && isHoverLocked && !fromParent && Math.abs((ifRect.top + cvRect.top + localY) - topPx) > 40) {
                // Pointer deliberately moved far away vertically on the chart -> unlock and follow new price.
                _clearCqrLeaveTimer(ui);
                railExisting._tvHoverLock = false;
                railExisting._tvExpanded = false;
                isHoverLocked = false;
                inRail = false;
                ui._isPointerInCrosshairRail = false;
                ui._cqrLockedCtx = null;
                ui._cqrLockedTopPx = null;
                topPx = rawTopPx;
            }
            const tvTb = docRef && typeof docRef.querySelectorAll === 'function' ? docRef.querySelectorAll('.tv-floating-toolbar:not(.i-hidden):not(.i-closed)') : null;
            if (tvTb && tvTb.length > 0) {
                const rRight = vw - rightPx;
                const rLeft = rRight - Math.max(28, (railExisting && railExisting.offsetWidth) || 28);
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
            const themeKey = isDark ? 'dark' : 'light';
            ui._crosshairQuickCtx = ctx;
            if (isTouchUiMode) {
                ui._mobTapQuickCtx = ctx;
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                deps.hideMobileOrderHud?.(ui, { keepTapQuickCtx: true });
            }
            const onExecBtn = (btn) => {
                const idx = Number(btn.getAttribute('data-idx'));
                const actId = btn.getAttribute('data-id');
                const liveCtx = ui._cqrLockedCtx || ui._crosshairQuickCtx;
                const act = (liveCtx && Array.isArray(liveCtx.actions)) ? (liveCtx.actions.find(a => a.id === actId) || liveCtx.actions[idx]) : null;
                if (act) executeQuickAxisAction(ui, liveCtx, act, deps);
            };
            const holdHooks = {
                getCtx: () => ui._cqrLockedCtx || ui._crosshairQuickCtx,
                canHoldExec: (c) => Boolean(c && !c.marketClosed && (typeof ui._ensureLiveBrokerReady !== 'function' || ui._ensureLiveBrokerReady())),
                onHoldState: (active) => {
                    ui._cqrHoldActive = Boolean(active);
                    if (active) _clearCqrLeaveTimer(ui);
                },
                onHoldExec: (c, act, btn) => executeQuickAxisHoldOrder(ui, c, act, btn),
            };
            const rui = globalScope.TVCrosshairRailUI;
            if (rui && typeof rui.renderRail === 'function') {
                const expanded = Boolean(!isTouchUiMode && (inRail || rail._tvExpanded || rail._tvHoverLock));
                if (isTouchTap) {
                    ui._mobBarDismissedAt = 0;
                    ui._mobBarOpen = true;
                }
                const closeMobBar = () => {
                    ui._mobBarOpen = false;
                    ui._mobBarDismissedAt = Date.now();
                    if (typeof rui.hideMobileBar === 'function') rui.hideMobileBar(document);
                };
                const toggleMobBar = () => {
                    if (ui._mobBarOpen) {
                        closeMobBar();
                    } else {
                        ui._mobBarDismissedAt = 0;
                        ui._mobBarOpen = true;
                        rui.renderRail(document, rail, { ctx, rightPx, topPx, themeKey, isTouchUiMode, expanded: false, marketClosed: Boolean(ctx.marketClosed), showMobBar: true, bottomOffset: m.bottomOffset || 0 }, onExecBtn, toggleMobBar, holdHooks, closeMobBar);
                    }
                };
                const showMobBar = Boolean(isTouchUiMode && ui._mobBarOpen);
                rui.renderRail(document, rail, {
                    ctx: (isHoverLocked && ui._cqrLockedCtx) ? ui._cqrLockedCtx : ctx,
                    rightPx, topPx, themeKey, isTouchUiMode, expanded,
                    marketClosed: Boolean(ctx.marketClosed),
                    showMobBar,
                    bottomOffset: m.bottomOffset || 0,
                }, onExecBtn, toggleMobBar, holdHooks, closeMobBar);
            }
            if (!rail._tvRailBound) {
                rail._tvRailBound = true;
                rail.onmouseenter = () => {
                    if (rail._tvTouchTapMode) return;
                    _clearCqrLeaveTimer(ui);
                    ui._isPointerInCrosshairRail = true;
                    rail._tvHoverLock = true;
                    if (ui._crosshairQuickCtx && !ui._cqrLockedCtx) ui._cqrLockedCtx = ui._crosshairQuickCtx;
                    if (rail._tvLastTr) {
                        const tm = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px/.exec(rail._tvLastTr);
                        if (tm) ui._cqrLockedTopPx = Number(tm[1]) + 6;
                    }
                    rail.setAttribute('data-expanded', '1');
                };
                rail.onmousemove = (ev) => {
                    if (rail._tvTouchTapMode) return;
                    _clearCqrLeaveTimer(ui);
                    ui._isPointerInCrosshairRail = true;
                    rail._tvHoverLock = true;
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                };
                rail.onmouseleave = (ev) => {
                    if (rail._tvTouchTapMode) return;
                    if (ui._cqrHoldActive) return;
                    const rel = ev && ev.relatedTarget;
                    const intoIframe = Boolean(rel && (rel.tagName === 'IFRAME' || (ui._crosshairQuickIframeDoc && rel.ownerDocument === ui._crosshairQuickIframeDoc)));
                    _clearCqrLeaveTimer(ui);
                    ui._cqrLeaveTimer = setTimeout(() => {
                        ui._cqrLeaveTimer = null;
                        if (ui._cqrHoldActive) return;
                        if (rail.matches && rail.matches(':hover')) return;
                        ui._isPointerInCrosshairRail = false;
                        rail._tvHoverLock = false;
                        rail._tvExpanded = false;
                        ui._cqrLockedCtx = null;
                        ui._cqrLockedTopPx = null;
                        rail.setAttribute('data-expanded', '0');
                        if (!intoIframe) hideCrosshairQuickRail(ui, { force: true });
                    }, 280);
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
            if (ui._mobBarDismissedAt && (Date.now() - Number(ui._mobBarDismissedAt)) < 350) return false;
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
        executeQuickAxisHoldOrder,
        executeQuickAxisAction,
        syncCrosshairQuickRail,
        showMobileEmptyTapHud
    };
})(typeof window !== 'undefined' ? window : globalThis);
