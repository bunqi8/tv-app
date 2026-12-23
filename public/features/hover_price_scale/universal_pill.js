/**
 * Universal all-orders top-right chart pill & overlay occlusion watchers
 * extracted from hover_price_scale.js.
 */
(function (globalScope) {
    'use strict';

    function isPillObscuredByNonChartScreen(docRef, topPx, rightPx, vw, estW, estH, ifRect = null) {
        try {
            const pLeft = vw - rightPx - estW;
            const pRight = vw - rightPx;
            const pTop = topPx;
            const pBottom = topPx + estH;
            const rectsOverlap = (r, offX = 0, offY = 0, minW = 120, minH = 100) => {
                if (!r || r.width <= minW || r.height <= minH) return false;
                const l = offX + r.left;
                const rr = offX + r.right;
                const t = offY + r.top;
                const b = offY + r.bottom;
                return rr > pLeft - 6 && l < pRight + 6 && b > pTop - 6 && t < pBottom + 6;
            };
            const isElemVisible = (el) => {
                if (!el || !el.isConnected) return false;
                const cs = getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity || 1) < 0.05) return false;
                const r = el.getBoundingClientRect();
                return r && r.width > 40 && r.height > 40;
            };
            const fsDock = document.querySelector('#tv-bottom-dock.dock-fullscreen');
            if (fsDock && isElemVisible(fsDock)) return true;
            const parentModals = document.querySelectorAll('#tv-oc-overlay, #tv-am-modal, #tv-fr-modal, #tv-alerts-hub-modal, #tv-replay-rewind-modal, #tv-replay-date-modal, [role="dialog"]:not(#tv-target-confirm-bar):not(#tv-target-confirm-actions), [aria-modal="true"]');
            for (let i = 0; i < parentModals.length; i++) {
                const el = parentModals[i];
                if (el && isElemVisible(el)) return true;
            }
            const ignoreIds = new Set(['tv_chart_container', 'tv-universal-orders-pill', 'tv-top-notice-hub', 'tv-back-notice-hub', 'tv-target-confirm-bar', 'tv-target-confirm-actions', 'tv-line-hover-projection', 'tv-mobile-order-hud', 'tv-cluster-order-picker', 'tv-replay-bar', 'tv-bottom-dock', 'tv-paper-sandbox-border']);
            const kids = document.body ? document.body.children : [];
            for (let i = 0; i < kids.length; i++) {
                const el = kids[i];
                if (!el || ignoreIds.has(el.id)) continue;
                const cs = getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none' || Number(cs.opacity || 1) < 0.05) continue;
                const zi = parseInt(cs.zIndex || '0', 10);
                if ((cs.position === 'fixed' || cs.position === 'absolute') && Number.isFinite(zi) && zi >= 25) {
                    if (rectsOverlap(el.getBoundingClientRect())) return true;
                }
            }
            if (docRef) {
                const winRef = docRef.defaultView || globalScope;
                const offX = ifRect ? ifRect.left : 0;
                const offY = ifRect ? ifRect.top : 0;
                const tvDialogs = docRef.querySelectorAll('[data-dialog-name], [role="dialog"], #overlap-manager-root [class*="backdrop"], #overlap-manager-root [class*="dialog"]');
                for (let i = 0; i < tvDialogs.length; i++) {
                    const el = tvDialogs[i];
                    if (!el || !el.isConnected) continue;
                    const ics = winRef.getComputedStyle(el);
                    if (!ics || ics.display === 'none' || ics.visibility === 'hidden' || ics.pointerEvents === 'none' || Number(ics.opacity || 1) < 0.05) continue;
                    const ir = el.getBoundingClientRect();
                    if (ir && ir.width > 120 && ir.height > 100) return true;
                }
                const tvMenus = docRef.querySelectorAll('#overlap-manager-root > *, #overlap-manager-root [role="menu"], #overlap-manager-root [role="listbox"], #overlap-manager-root [class*="menu"], #overlap-manager-root [class*="popup"], #overlap-manager-root [class*="dropdown"], [data-name="menu-inner"]');
                for (let i = 0; i < tvMenus.length; i++) {
                    const el = tvMenus[i];
                    if (!el || !el.isConnected) continue;
                    const ics = winRef.getComputedStyle(el);
                    if (!ics || ics.display === 'none' || ics.visibility === 'hidden' || ics.pointerEvents === 'none' || Number(ics.opacity || 1) < 0.05) continue;
                    const ir = el.getBoundingClientRect();
                    if (rectsOverlap(ir, offX, offY, 60, 44)) return true;
                }
            }
        } catch (_) {}
        return false;
    }

    function bindUniversalPillOverlayWatchers(ui, docRef, deps = {}) {
        try {
            if (typeof MutationObserver !== 'function') return;
            const scheduleSync = (withBrackets = false) => {
                if (withBrackets) ui._uopSyncBrackets = true;
                if (ui._uopOverlayRaf) return;
                ui._uopOverlayRaf = requestAnimationFrame(() => {
                    const doBrackets = Boolean(ui._uopSyncBrackets);
                    ui._uopOverlayRaf = 0;
                    ui._uopSyncBrackets = false;
                    syncUniversalOrdersPill(ui, docRef, deps);
                    if (doBrackets && typeof deps.renderOrderGroupBrackets === 'function') {
                        deps.renderOrderGroupBrackets(ui, docRef);
                    }
                });
            };
            if (document.body && !document.body._tvUopWatched) {
                document.body._tvUopWatched = true;
                new MutationObserver(() => scheduleSync(false)).observe(document.body, {
                    childList: true,
                    subtree: false,
                    attributes: true,
                    attributeFilter: ['class', 'style']
                });
                const dock = document.getElementById('tv-bottom-dock');
                if (dock) {
                    new MutationObserver(() => scheduleSync(false)).observe(dock, { attributes: true, attributeFilter: ['class', 'style'] });
                }
            }
            if (docRef && docRef.body) {
                const ovRoot = docRef.getElementById('overlap-manager-root');
                if (ovRoot && !ovRoot._tvUopWatched) {
                    ovRoot._tvUopWatched = true;
                    if (docRef.body._tvUopBodyObs) {
                        try { docRef.body._tvUopBodyObs.disconnect(); } catch (_) {}
                        docRef.body._tvUopBodyObs = null;
                    }
                    new MutationObserver(() => scheduleSync(true)).observe(ovRoot, {
                        childList: true,
                        subtree: true,
                        attributes: true,
                        attributeFilter: ['class', 'style']
                    });
                } else if (!ovRoot && !docRef.body._tvUopBodyWatched) {
                    docRef.body._tvUopBodyWatched = true;
                    docRef.body._tvUopBodyObs = new MutationObserver(() => bindUniversalPillOverlayWatchers(ui, docRef, deps));
                    docRef.body._tvUopBodyObs.observe(docRef.body, { childList: true, subtree: false });
                }
            }
        } catch (_) {}
    }

    function syncUniversalOrdersPill(ui, iframeDocOverride = null, deps = {}) {
        try {
            if (!ui) return;
            const buildBundleFn = deps.buildUniversalAllOrdersBundle;
            const bundle = buildBundleFn ? buildBundleFn(ui) : null;
            let pill = document.getElementById('tv-universal-orders-pill');
            const getMob = deps.getMobileViewportMetrics;
            const m = getMob ? getMob(ui) : { isMobileLayout: false, isTouchMode: false };
            const cleanToolActive = Boolean(globalScope.TVDraftOrderModes && typeof globalScope.TVDraftOrderModes.isCleanChartMode === 'function' && globalScope.TVDraftOrderModes.isCleanChartMode());
            if (!bundle || bundle.count < 2 || ui._pendingTargetConfirm || (cleanToolActive && (m.isMobileLayout || m.isTouchMode))) {
                if (ui._tvHighlightAvgEntry) {
                    ui._tvHighlightAvgEntry = false;
                    try { globalScope.TVChartBridge?.getModel?.(ui)?.lightUpdate?.(); } catch (_) {}
                }
                if (pill) pill.style.display = 'none';
                return;
            }
            const docRef = iframeDocOverride || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
            bindUniversalPillOverlayWatchers(ui, docRef, deps);
            const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function')
                ? ui._getMainChartPaneCanvas(docRef)
                : (docRef ? docRef.querySelector('canvas') : null);
            const cvRect = cv0 && typeof cv0.getBoundingClientRect === 'function' ? cv0.getBoundingClientRect() : null;
            const iframeEl = (ui.widget && ui.widget._iFrame) || (globalScope.tvWidget && globalScope.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
            const ifRect = iframeEl && typeof iframeEl.getBoundingClientRect === 'function' ? iframeEl.getBoundingClientRect() : null;
            if (!cvRect || !ifRect || cvRect.width < 120 || cvRect.height < 80) {
                if (pill) pill.style.display = 'none';
                return;
            }
            const vw = globalScope.innerWidth || 1280;
            const fmtPnl = deps.formatConsolidatedPnl || globalScope.TVCanvasCardShapes?.formatConsolidatedPnl || ((v, s) => `${s}${Number(v || 0).toFixed(2)}`);
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const bgCol = isDark ? 'rgba(30,34,45,0.95)' : 'rgba(255,255,255,0.96)';
            const textCol = isDark ? '#d1d4dc' : '#131722';
            const brdCol = bundle.isMixed ? '#475569' : (bundle.isBuy ? '#2962ff' : '#f23645');
            const cSymPill = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
            const pnlVal = Number(bundle.totalPnl || 0);
            const pnlStr = fmtPnl(pnlVal, cSymPill);
            const pnlCol = pnlVal >= 0 ? '#089981' : '#f23645';

            if (!pill) {
                pill = document.createElement('button');
                pill.id = 'tv-universal-orders-pill';
                pill.type = 'button';
                pill.setAttribute('aria-label', 'All chart orders');
                document.body.appendChild(pill);
            }
            const topPx = (() => {
                if (!m.isMobileLayout) return Math.round(ifRect.top + cvRect.top + 8);
                let legendBot = cvRect.top + 42;
                try {
                    const seriesLegend = docRef && (docRef.querySelector('[data-qa-id="legend-series-item"]') || docRef.querySelector('[data-qa-id="legend-sources-wrapper"]'));
                    if (seriesLegend && typeof seriesLegend.getBoundingClientRect === 'function') {
                        const lr = seriesLegend.getBoundingClientRect();
                        if (lr && lr.height > 0 && lr.height <= 92) legendBot = Math.max(legendBot, lr.bottom + 4);
                    }
                    const tradeHud = docRef && docRef.getElementById('tv-native-onchart-trade-widget');
                    if (tradeHud && typeof tradeHud.getBoundingClientRect === 'function') {
                        const cs = (docRef.defaultView || globalScope).getComputedStyle(tradeHud);
                        const wr = tradeHud.getBoundingClientRect();
                        if (cs && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0.1 && wr && wr.height > 8) {
                            legendBot = Math.max(legendBot, wr.bottom + 4);
                        }
                    }
                    const qdBar = docRef && docRef.getElementById('tv-mob-quick-draft-bar');
                    if (qdBar && typeof qdBar.getBoundingClientRect === 'function') {
                        const qcs = (docRef.defaultView || globalScope).getComputedStyle(qdBar);
                        const qr = qdBar.getBoundingClientRect();
                        if (qcs && qcs.display !== 'none' && qcs.visibility !== 'hidden' && Number(qcs.opacity || 1) > 0.1 && qr && qr.height > 8) {
                            legendBot = Math.max(legendBot, qr.bottom + 4);
                        }
                    }
                } catch (_) {}
                const minTop = Math.round(ifRect.top + cvRect.top + 28);
                const maxTop = Math.max(minTop, Math.round(ifRect.top + cvRect.bottom - 94));
                return Math.min(maxTop, Math.max(minTop, Math.round(ifRect.top + legendBot)));
            })();
            const rightPx = Math.max(8, Math.round(vw - (ifRect.left + cvRect.right) + (m.isMobileLayout ? 6 : 8)));
            const hPx = bundle.isMixed ? 36 : (m.isMobileLayout ? 24 : 23);
            const checkW = Math.max(m.isMobileLayout ? 190 : 210, (pill && pill.offsetWidth) || 0);
            const checkH = Math.max(hPx, (pill && pill.offsetHeight) || 0);
            if (isPillObscuredByNonChartScreen(docRef, topPx, rightPx, vw, checkW, checkH, ifRect)) {
                pill.style.display = 'none';
                return;
            }
            const maxMobW = m.isMobileLayout ? `max-width:${Math.max(120, Math.round(cvRect.width - 12))}px;` : '';
            const pillFadeOp = (ui._tvChartScrolling && ui._tvChartScrollMobile) ? '0.24' : '1';
            const pillFadePe = (ui._tvChartScrolling && ui._tvChartScrollMobile) ? 'none' : 'auto';
            pill.style.cssText = `
                position: fixed;
                top: ${topPx}px;
                right: ${rightPx}px;
                ${maxMobW}
                z-index: 24;
                min-height: ${hPx}px;
                ${bundle.isMixed ? 'height:auto;' : `height:${hPx}px;`}
                padding: 0;
                display: inline-flex;
                align-items: stretch;
                border: 1px solid ${brdCol};
                border-radius: 5px;
                background: ${bgCol};
                color: ${textCol};
                font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
                font-size: ${m.isMobileLayout ? '11px' : '11.5px'};
                font-weight: 700;
                cursor: pointer;
                overflow: hidden;
                opacity: ${pillFadeOp};
                pointer-events: ${pillFadePe};
                transition: opacity 0.14s ease;
                box-shadow: ${isDark ? '0 2px 10px rgba(0,0,0,0.42)' : '0 2px 8px rgba(19,23,34,0.12)'};
                backdrop-filter: blur(6px);
                user-select: none;
                -webkit-tap-highlight-color: transparent;
            `;
            const buyPnlVal = Number(bundle.buyPnl || 0);
            const sellPnlVal = Number(bundle.sellPnl || 0);
            const buyPnlStr = fmtPnl(buyPnlVal, cSymPill);
            const sellPnlStr = fmtPnl(sellPnlVal, cSymPill);
            const buyPnlCol = buyPnlVal >= 0 ? '#089981' : '#f23645';
            const sellPnlCol = sellPnlVal >= 0 ? '#089981' : '#f23645';
            const mutedNeutralCol = isDark ? '#94a3b8' : '#787b86';
            const pendBadge = bundle.pendingCount > 0
                ? `<span style="color:#6366f1;font-variant-numeric:tabular-nums;">${bundle.execCount > 0 ? `·${bundle.pendingCount}P` : 'Pend'}</span>`
                : '';
            const totFontSz = bundle.isMixed ? (m.isMobileLayout ? '12.5px' : '13.5px') : (m.isMobileLayout ? '11.5px' : '12px');
            const valHtml = bundle.execCount > 0
                ? `<span id="tv-uop-pnl" style="color:${pnlCol};font-size:${totFontSz};font-weight:800;font-variant-numeric:tabular-nums;">${pnlStr}</span>`
                : '';
            const pillRoleTag = bundle.hasMixedRoles && bundle.roleCounts && deps.formatClusterRoleTag
                ? deps.formatClusterRoleTag(bundle, 'ORD')
                : `&#215;${bundle.count}`;
            const tdmMod = globalScope.TVTargetDisplayMode;
            const tgtMeta = tdmMod ? tdmMod.getMeta() : null;
            const tgtModeStr = tgtMeta ? tgtMeta.mode : 'dimmed';
            const divColBase = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.10)';
            const tgtBtnHtml = tgtMeta
                ? `<button type="button" id="tv-uop-tgt-mode" title="${tgtMeta.title}" style="border:none;border-left:1px solid ${divColBase};background:transparent;color:${mutedNeutralCol};font-family:inherit;font-size:${m.isMobileLayout ? '9px' : '9.5px'};font-weight:700;padding:0 ${m.isMobileLayout ? '5px' : '6px'};cursor:pointer;display:inline-flex;align-items:center;white-space:nowrap;flex-shrink:0;">${tgtMeta.short}</button>`
                : '';
            const bodySig = `${bundle.buyLots}:${bundle.sellLots}:${bundle.buyCount}:${bundle.sellCount}:${bundle.buyExec}:${bundle.sellExec}:${bundle.count}:${bundle.pendingCount}:${bundle.execCount}:${bundle.hasMixedRoles ? 1 : 0}:${bundle.roleCounts ? `${bundle.roleCounts.pos}:${bundle.roleCounts.tp}:${bundle.roleCounts.sl}:${bundle.roleCounts.dyn}` : ''}:${isDark ? 1 : 0}:${m.isMobileLayout ? 1 : 0}:${tgtModeStr}`;
            if (pill._tvBodySig !== bodySig) {
                pill._tvBodySig = bodySig;
                if (bundle.isMixed) {
                    const divCol = divColBase;
                    const lotW = m.isMobileLayout ? '38px' : '44px';
                    const padSide = m.isMobileLayout ? '5px' : '7px';
                    const rowFontSz = m.isMobileLayout ? '10.5px' : '11px';
                    const cntFontSz = m.isMobileLayout ? '9.5px' : '10px';
                    pill.innerHTML = `
                        <span style="display:inline-flex;flex-direction:column;min-width:${lotW};flex-shrink:0;font-variant-numeric:tabular-nums;line-height:1.15;">
                            <span style="flex:1;display:flex;align-items:center;justify-content:center;padding:2px 6px;background:#2962ff;color:#fff;font-size:${rowFontSz};font-weight:700;border-bottom:1px solid rgba(255,255,255,0.22);">+${bundle.buyLots}</span>
                            <span style="flex:1;display:flex;align-items:center;justify-content:center;padding:2px 6px;background:#f23645;color:#fff;font-size:${rowFontSz};font-weight:700;">-${bundle.sellLots}</span>
                        </span>
                        <span style="display:inline-flex;flex-direction:column;font-variant-numeric:tabular-nums;line-height:1.15;min-width:0;">
                            <span style="flex:1;display:flex;align-items:center;gap:5px;padding:2px ${padSide};border-bottom:1px solid ${divCol};">
                                <span style="color:${mutedNeutralCol};font-size:${cntFontSz};font-weight:700;white-space:nowrap;">&#215;${bundle.buyCount}</span>
                                ${bundle.buyExec > 0 ? `<span id="tv-uop-buypnl" style="color:${buyPnlCol};font-size:${rowFontSz};font-weight:700;white-space:nowrap;">${buyPnlStr}</span>` : ''}
                            </span>
                            <span style="flex:1;display:flex;align-items:center;gap:5px;padding:2px ${padSide};">
                                <span style="color:${mutedNeutralCol};font-size:${cntFontSz};font-weight:700;white-space:nowrap;">&#215;${bundle.sellCount}</span>
                                ${bundle.sellExec > 0 ? `<span id="tv-uop-sellpnl" style="color:${sellPnlCol};font-size:${rowFontSz};font-weight:700;white-space:nowrap;">${sellPnlStr}</span>` : ''}
                            </span>
                        </span>
                        <span style="display:inline-flex;flex-direction:column;align-items:flex-end;justify-content:center;gap:1px;padding:2px ${m.isMobileLayout ? '7px' : '9px'};border-left:1px solid ${divCol};white-space:nowrap;font-variant-numeric:tabular-nums;flex-shrink:0;">
                            ${valHtml}
                            <span style="display:inline-flex;align-items:center;gap:2px;font-size:${m.isMobileLayout ? '9.5px' : '10px'};font-weight:700;color:${mutedNeutralCol};"><span>${pillRoleTag}</span>${pendBadge}</span>
                        </span>
                        ${tgtBtnHtml}
                    `;
                } else {
                    const singleBadge = `<span style="padding:0 7px;background:${brdCol};color:#fff;display:inline-flex;align-items:center;font-variant-numeric:tabular-nums;">${bundle.isBuy ? '+' : '-'}${bundle.totalLots}</span>`;
                    pill.innerHTML = `${singleBadge}<span style="display:inline-flex;align-items:center;gap:5px;padding:0 7px;white-space:nowrap;"><span style="color:${mutedNeutralCol};">${pillRoleTag}</span>${valHtml}${pendBadge}</span>${tgtBtnHtml}`;
                }
            } else if (bundle.execCount > 0) {
                const pnlEl = pill.querySelector('#tv-uop-pnl');
                if (pnlEl) {
                    if (pnlEl.textContent !== pnlStr) pnlEl.textContent = pnlStr;
                    if (pnlEl.style.color !== pnlCol) pnlEl.style.color = pnlCol;
                }
                const bpEl = pill.querySelector('#tv-uop-buypnl');
                if (bpEl) {
                    if (bpEl.textContent !== buyPnlStr) bpEl.textContent = buyPnlStr;
                    if (bpEl.style.color !== buyPnlCol) bpEl.style.color = buyPnlCol;
                }
                const spEl = pill.querySelector('#tv-uop-sellpnl');
                if (spEl) {
                    if (spEl.textContent !== sellPnlStr) spEl.textContent = sellPnlStr;
                    if (spEl.style.color !== sellPnlCol) spEl.style.color = sellPnlCol;
                }
            }
            const tgtBtn = pill.querySelector('#tv-uop-tgt-mode');
            if (tgtBtn && tdmMod) {
                tgtBtn.onmouseenter = (ev) => { if (ev) ev.stopPropagation(); };
                tgtBtn.onclick = (ev) => {
                    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                    const nextMode = tdmMod.cycleMode(ui);
                    const nextMeta = tdmMod.getMeta(nextMode);
                    tgtBtn.textContent = nextMeta.short;
                    tgtBtn.title = nextMeta.title;
                    pill._tvBodySig = '';
                };
            }
            pill._tvBundle = bundle;
            const avgTip = globalScope.TVAvgEntryLine
                ? globalScope.TVAvgEntryLine.formatTooltipText(globalScope.TVAvgEntryLine.computeSummaryForUi(ui))
                : '';
            if (pill.title !== avgTip) pill.title = avgTip;

            const openPickerFromPill = () => {
                const liveB = buildBundleFn ? buildBundleFn(ui) : null;
                if (!liveB) return;
                ui._activeClusterSelection = null;
                if (typeof ui._applyChartHoverState === 'function' && ui._hoveredOrderTicket != null) {
                    ui._applyChartHoverState(null, null, docRef, null);
                }
                if (m.isMobileLayout || m.isTouchMode) {
                    ui._mobileClusterKey = 'universal:all';
                    ui._touchHoverPinned = true;
                    ui._touchPinnedKind = null;
                    ui._touchPinnedTicket = null;
                    deps.syncMobileClusterHud?.(ui, liveB, getMob ? getMob(ui) : m);
                    return;
                }
                ui._isPointerInClusterPicker = true;
                ui._clusterPickerLockPos = null;
                if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                const pRect = pill.getBoundingClientRect();
                deps.renderDesktopClusterPicker?.(ui, liveB, liveB.leaderAdapter, docRef, null, {
                    left: pRect.left,
                    right: pRect.right,
                    top: pRect.top,
                    bottom: pRect.bottom,
                });
            };
            pill.onmouseenter = (ev) => {
                if ((getMob ? getMob(ui) : m).isMobileLayout) return;
                if (ev && ev.target && ev.target.closest && ev.target.closest('#tv-uop-tgt-mode')) return;
                if (!ui._tvHighlightAvgEntry) {
                    ui._tvHighlightAvgEntry = true;
                    try { globalScope.TVChartBridge?.getModel?.(ui)?.lightUpdate?.(); } catch (_) {}
                }
                openPickerFromPill();
            };
            pill.onmouseleave = (ev) => {
                if (ui._tvHighlightAvgEntry) {
                    ui._tvHighlightAvgEntry = false;
                    try { globalScope.TVChartBridge?.getModel?.(ui)?.lightUpdate?.(); } catch (_) {}
                }
                const rel = ev && ev.relatedTarget;
                if (rel && rel.closest && rel.closest('#tv-cluster-picker')) return;
                ui._isPointerInClusterPicker = false;
                if (ui._clusterHoverExitTimer) clearTimeout(ui._clusterHoverExitTimer);
                ui._clusterHoverExitTimer = setTimeout(() => {
                    ui._clusterHoverExitTimer = null;
                    if (ui._isPointerInClusterPicker || (deps.shouldKeepHoverAlive && deps.shouldKeepHoverAlive(ui))) return;
                    deps.hideDesktopClusterPicker?.(ui);
                }, 240);
            };
            pill.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                openPickerFromPill();
            };
        } catch (_) {}
    }

    globalScope.TVUniversalOrdersPill = {
        isPillObscuredByNonChartScreen,
        bindUniversalPillOverlayWatchers,
        syncUniversalOrdersPill
    };
})(typeof window !== 'undefined' ? window : globalThis);
