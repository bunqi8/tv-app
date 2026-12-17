/**
 * Order action diagnostic tracer extracted from hover_price_scale.js.
 * Wraps hover, drag, target-edit, confirm bar, and native line sync hooks cleanly.
 */
(function (globalScope) {
    'use strict';

    const _traceThrottleLocal = new Map();

    function getExecModeTag(sym) {
        try {
            if (globalScope.TradingEngine && typeof globalScope.TradingEngine.getExecutionMode === 'function') {
                return globalScope.TradingEngine.getExecutionMode(sym);
            }
        } catch (_) {}
        return undefined;
    }

    function getBrokerTag(sym) {
        try {
            if (globalScope.TradingEngine && typeof globalScope.TradingEngine.getActiveBrokerKey === 'function') {
                return globalScope.TradingEngine.getActiveBrokerKey(sym);
            }
        } catch (_) {}
        return undefined;
    }

    function traceOrder(category, action, meta = null) {
        try {
            const ui = globalScope.TradeUIInstance || globalScope.TradeUI;
            const sym = (meta && meta.symbol) || (ui && ui.currentSymbol) || undefined;
            const payload = meta ? { ...meta } : {};
            if (sym && !payload.symbol) payload.symbol = sym;
            const mode = sym ? getExecModeTag(sym) : undefined;
            const brk = sym ? getBrokerTag(sym) : undefined;
            if (mode && !payload.execMode) payload.execMode = mode;
            if (brk && !payload.broker) payload.broker = brk;
            globalScope.TVDiag?.log?.(category, action, payload);
        } catch (_) {}
    }

    function traceOrderThrottled(key, minMs, category, action, meta = null) {
        const now = Date.now();
        if ((now - (_traceThrottleLocal.get(key) || 0)) < (minMs || 180)) return;
        _traceThrottleLocal.set(key, now);
        traceOrder(category, action, meta);
    }

    function inspectPosDragMiss(ui, e) {
        try {
            if (!ui || !e || !e.target || !ui.nativeLines || ui.nativeLines.size === 0) return;
            if (typeof ui._getLineCanvasHitMetrics !== 'function' || typeof ui._isMainChartCanvasTarget !== 'function') return;
            if (!ui._isMainChartCanvasTarget(e.target)) return;
            const rect = e.target.getBoundingClientRect ? e.target.getBoundingClientRect() : null;
            if (!rect) return;
            const lx = Math.round(e.clientX - rect.left);
            const ly = Math.round(e.clientY - rect.top);
            for (const [ticket, data] of ui.nativeLines.entries()) {
                if (!data || data.destroyed || !data.posLine || !data.pos) continue;
                const op = Number.isFinite(data.posLine._tvGroupOpacity) ? data.posLine._tvGroupOpacity : 1;
                const m = ui._getLineCanvasHitMetrics(data.posLine);
                if (!m) continue;
                const lineY = Number.isFinite(m.y) ? m.y : (m.cache ? (m.cache.top + m.cache.bottom) / 2 : NaN);
                if (!Number.isFinite(lineY) || Math.abs(ly - lineY) > 14) continue;
                const c = m.cache;
                let reason = 'unknown';
                if (op <= 0.01) reason = 'hidden_peer_or_isolated';
                else if (c && ui._isPointInCardActionButtons && ui._isPointInCardActionButtons(c, lx)) reason = 'inside_action_button';
                else if (c && Number.isFinite(c.left) && lx >= c.left - 6 && lx <= c.right + 6) reason = (ly < c.top - 5 || ly > c.bottom + 5) ? 'outside_pill_y' : 'pane_or_other_guard';
                else reason = 'bare_line_blocked_or_tol';
                traceOrderThrottled(`drag_miss:${ticket}`, 220, 'drag', `pos_drag_skip #${ticket} (${reason})`, {
                    ticket,
                    reason,
                    lx,
                    ly,
                    lineY: Math.round(lineY),
                    opacity: Number(op.toFixed(2)),
                    pillRect: c ? { l: Math.round(c.left), r: Math.round(c.right), t: Math.round(c.top), b: Math.round(c.bottom) } : null,
                    hasTp: Number(data.pos.tp || 0) > 0,
                    hasSl: Number(data.pos.sl || 0) > 0
                });
                break;
            }
        } catch (_) {}
    }

    function installOrderActionTracer(ui, deps = {}) {
        if (!ui || ui._tvOrderTracerInstalled) return;
        ui._tvOrderTracerInstalled = true;
        const isHybridZoneFn = deps.isPointInHybridHoverZone || globalScope.TVHoverPriceScale?.isPointInHybridHoverZone;
        const shouldKeepFn = deps.shouldKeepHoverAlive || globalScope.TVHoverPriceScale?.shouldKeepHoverAlive;

        if (typeof ui._applyChartHoverState === 'function') {
            const origHover = ui._applyChartHoverState;
            let lastHoverSig = '';
            ui._applyChartHoverState = function (foundTicket, foundStealthTarget, iframeDoc, foundAdapter) {
                const role = foundAdapter
                    ? (foundAdapter._tvCardRole || (foundTicket != null && this.nativeLines?.get(foundTicket)
                        ? (() => {
                            const d = this.nativeLines.get(foundTicket);
                            return foundAdapter === d.tpLine ? 'tp' : (foundAdapter === d.slLine ? 'sl' : (foundAdapter === d.dynSlLine ? 'dyn_sl' : 'main'));
                        })()
                        : 'main'))
                    : '';
                const sig = `${foundTicket ?? ''}|${role}|${foundStealthTarget ? `${foundStealthTarget.ticket}:${foundStealthTarget.field}` : ''}`;
                if (sig !== lastHoverSig) {
                    const prev = lastHoverSig;
                    lastHoverSig = sig;
                    traceOrder('hover', foundTicket != null ? `hover_enter #${foundTicket}${role ? ` (${role})` : ''}` : 'hover_leave', {
                        prev,
                        ticket: foundTicket ?? null,
                        role: role || null,
                        stealth: foundStealthTarget ? `${foundStealthTarget.ticket}:${foundStealthTarget.field}` : null,
                        hoverFromDock: Boolean(this._hoverFromDock),
                        clusterKey: this._hoveredClusterKey || null
                    });
                }
                const activePopEl = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
                const popDomOpen = Boolean(activePopEl && activePopEl.style.display !== 'none' && activePopEl.isConnected);
                if (!popDomOpen && this._activeHybridMergeMtId) this._activeHybridMergeMtId = null;
                if (popDomOpen && !activePopEl._tvExplicitOpen && !activePopEl._tvPoolAddMode && foundTicket == null && !this._isPointerInHybridMergePopover && !this._isPointerInClusterPicker && this._activeHybridMergeMtId) {
                    const pmHover = this._lastParentMouse;
                    const inHybridTransit = Boolean((pmHover && (Date.now() - pmHover.at) < 420 && isHybridZoneFn && isHybridZoneFn(this, pmHover.clientX, pmHover.clientY)) || (shouldKeepFn && shouldKeepFn(this)));
                    if (!inHybridTransit && !this._hybridHoverExitTimer) {
                        this._hybridHoverExitTimer = setTimeout(() => {
                            this._hybridHoverExitTimer = null;
                            const curPop = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
                            if (!curPop || curPop.style.display === 'none' || curPop._tvExplicitOpen || curPop._tvPoolAddMode) return;
                            if (this._isPointerInHybridMergePopover || this._isPointerInClusterPicker || (shouldKeepFn && shouldKeepFn(this))) return;
                            if (this._hoveredOrderTicket != null && String(this._hoveredOrderTicket).startsWith('mt_')) return;
                            globalScope.TVDraftOrderModes?.hideHybridMergePopover?.(this, { preserveClusterReturn: Boolean(this._hoveredClusterKey) });
                        }, 260);
                    }
                } else if (foundTicket != null && String(foundTicket).startsWith('mt_') && this._hybridHoverExitTimer) {
                    clearTimeout(this._hybridHoverExitTimer);
                    this._hybridHoverExitTimer = null;
                }
                return origHover.apply(this, arguments);
            };
        }

        if (typeof ui._onPosLineDragStart === 'function') {
            const origStart = ui._onPosLineDragStart;
            ui._onPosLineDragStart = function (e) {
                if (globalScope.TVDraftOrderModes && typeof globalScope.TVDraftOrderModes.hideHybridMergePopover === 'function') {
                    globalScope.TVDraftOrderModes.hideHybridMergePopover(this);
                }
                const hadSess = Boolean(this._posDragSession);
                const res = origStart.apply(this, arguments);
                const s = this._posDragSession;
                if (s && !hadSess && s.pos) {
                    traceOrder('drag', `pos_drag_start #${s.pos.ticket}${s.clusterBundle ? ` (cluster ×${s.clusterBundle.count})` : ''}`, {
                        ticket: s.pos.ticket,
                        side: s.pos.type,
                        lots: s.pos.lots,
                        openPrice: s.pos.open_price,
                        startTp: s.startTargetTp,
                        startSl: s.startTargetSl,
                        hasTpLine: Boolean(s.data && s.data.tpLine),
                        hasSlLine: Boolean(s.data && s.data.slLine),
                        clusterCount: s.clusterBundle ? s.clusterBundle.count : 1,
                        clusterKey: s.clusterBundle ? s.clusterBundle.key : null,
                        clientX: e && Math.round(e.clientX),
                        clientY: e && Math.round(e.clientY)
                    });
                } else if (!s && e && e.button === 0) {
                    inspectPosDragMiss(this, e);
                }
                return res;
            };
        }
        if (typeof ui._onPosLineDragMove === 'function') {
            const origMove = ui._onPosLineDragMove;
            ui._onPosLineDragMove = function () {
                const s = this._posDragSession;
                const prevAct = Boolean(s && s.activated);
                const prevType = s ? s.activeTargetType : null;
                const res = origMove.apply(this, arguments);
                const sAfter = this._posDragSession;
                if (sAfter && sAfter.activated) {
                    const ticket = sAfter.pos && sAfter.pos.ticket;
                    const meta = {
                        ticket,
                        targetType: sAfter.activeTargetType || null,
                        price: sAfter.latestPrice || 0,
                        hasTpLine: Boolean(sAfter.data && sAfter.data.tpLine),
                        hasSlLine: Boolean(sAfter.data && sAfter.data.slLine),
                        creatingTp: Boolean(sAfter.data && sAfter.data.creatingTp),
                        creatingSl: Boolean(sAfter.data && sAfter.data.creatingSl),
                        clusterCount: sAfter.clusterBundle ? sAfter.clusterBundle.count : 1
                    };
                    if (!prevAct) {
                        traceOrder('drag', `pos_drag_activate #${ticket} -> ${meta.targetType || 'pending'} @ ${meta.price}`, meta);
                    } else if (prevType !== sAfter.activeTargetType) {
                        traceOrder('drag', `pos_drag_flip #${ticket} ${prevType || 'none'} -> ${meta.targetType} @ ${meta.price}`, meta);
                    } else {
                        traceOrderThrottled(`pos_drag_mv:${ticket}`, 180, 'drag', `pos_drag_move #${ticket} ${meta.targetType} @ ${meta.price}`, meta);
                    }
                }
                return res;
            };
        }
        if (typeof ui._onPosLineDragEnd === 'function') {
            const origEnd = ui._onPosLineDragEnd;
            ui._onPosLineDragEnd = function () {
                const s = this._posDragSession;
                const res = origEnd.apply(this, arguments);
                if (s && s.pos) {
                    const p = this._pendingTargetConfirm;
                    traceOrder('drag', `pos_drag_end #${s.pos.ticket} (${s.activated ? `drop ${s.activeTargetType} @ ${s.latestPrice}` : 'click_no_drag'})`, {
                        ticket: s.pos.ticket,
                        activated: Boolean(s.activated),
                        targetType: s.activeTargetType || null,
                        latestPrice: s.latestPrice || 0,
                        clusterCount: s.clusterBundle ? s.clusterBundle.count : 1,
                        openedConfirm: Boolean(p && String(p.ticket) === String(s.pos.ticket)),
                        confirmAction: p ? p.actionType : null,
                        hasTpLine: Boolean(s.data && s.data.tpLine && !(s.data.tpLine._line && s.data.tpLine._line._removed)),
                        hasSlLine: Boolean(s.data && s.data.slLine && !(s.data.slLine._line && s.data.slLine._line._removed)),
                        creatingTp: Boolean(s.data && s.data.creatingTp),
                        creatingSl: Boolean(s.data && s.data.creatingSl)
                    });
                }
                return res;
            };
        }
        if (typeof ui._onTargetLineMoving === 'function') {
            const origTgtMove = ui._onTargetLineMoving;
            ui._onTargetLineMoving = function (data, fallbackPos, targetType, lineObj) {
                const res = origTgtMove.apply(this, arguments);
                const cur = (data && data.pos) || fallbackPos;
                if (cur && lineObj) {
                    const px = typeof lineObj.getPrice === 'function' ? lineObj.getPrice() : 0;
                    traceOrderThrottled(`tgt_mv:${cur.ticket}:${targetType}`, 180, 'drag', `target_line_move #${cur.ticket} ${targetType} @ ${Number(px || 0).toFixed(2)}`, {
                        ticket: cur.ticket,
                        targetType,
                        price: Number(px || 0)
                    });
                }
                return res;
            };
        }

        const wrapSimple = (fnName, cat, buildMsgAndMeta) => {
            if (typeof ui[fnName] !== 'function') return;
            const orig = ui[fnName];
            ui[fnName] = function () {
                const args = arguments;
                try {
                    const info = buildMsgAndMeta.call(this, args);
                    if (info && info.msg) traceOrder(cat, info.msg, info.meta || {});
                } catch (_) {}
                return orig.apply(this, args);
            };
        };
        wrapSimple('_openTargetPriceEditor', 'edit', (args) => {
            const pos = args[1] || (args[0] && args[0].pos);
            return { msg: `open_target_editor #${pos && pos.ticket} (${args[2]})`, meta: { ticket: pos && pos.ticket, field: args[2], opts: args[4] || null } };
        });
        wrapSimple('_openPendingTargetPriceEditor', 'edit', (args) => {
            const ord = args[1] || (args[0] && args[0].ord);
            return { msg: `open_pending_target_editor #${ord && ord.ticket} (${args[2]})`, meta: { ticket: ord && ord.ticket, field: args[2], opts: args[4] || null } };
        });
        wrapSimple('_openProtectionModalSafe', 'edit', (args) => ({
            msg: `open_protection_modal #${args[0] && args[0].ticket}`,
            meta: { ticket: args[0] && args[0].ticket, side: args[0] && args[0].type, tp: args[0] && args[0].tp, sl: args[0] && args[0].sl }
        }));
        wrapSimple('_openPendingOrderEditModal', 'edit', (args) => ({
            msg: `open_pending_edit #${args[0] && args[0].ticket}`,
            meta: { ticket: args[0] && args[0].ticket, price: args[0] && args[0].price, tp: args[0] && args[0].tp, sl: args[0] && args[0].sl }
        }));
        wrapSimple('openDraftOrderLine', 'edit', (args) => ({
            msg: `open_draft ${args[0]} @ ${args[1]}`,
            meta: { side: args[0], price: args[1], opts: args[2] || null }
        }));
        wrapSimple('_queueTargetConfirm', 'edit', (args) => {
            const pos = args[1] || (args[0] && args[0].pos);
            const patch = args[2] || {};
            return {
                msg: `queue_confirm #${pos && pos.ticket} ${patch.tp !== undefined ? `tp=${patch.tp}` : `sl=${patch.sl}`}`,
                meta: { ticket: pos && pos.ticket, patch, hasLineObj: Boolean(args[3]), opts: args[4] || null }
            };
        });
        wrapSimple('_queueClosePositionConfirm', 'edit', (args) => ({
            msg: `queue_close_confirm #${args[1] && args[1].ticket}`,
            meta: { ticket: args[1] && args[1].ticket }
        }));
        wrapSimple('_queueCancelOrderConfirm', 'edit', (args) => ({
            msg: `queue_cancel_confirm #${args[1] && args[1].ticket}`,
            meta: { ticket: args[1] && args[1].ticket }
        }));
        wrapSimple('setFocusedOrderTicket', 'sync', function (args) {
            if (String(this._focusedOrderTicket ?? '') === String(args[0] ?? '')) return null;
            return { msg: `focus_order ${this._focusedOrderTicket ?? 'none'} -> ${args[0] ?? 'none'}`, meta: { prev: this._focusedOrderTicket ?? null, next: args[0] ?? null } };
        });

        if (typeof ui._renderTargetConfirmBar === 'function') {
            const origRenderConfirm = ui._renderTargetConfirmBar;
            let lastConfirmSig = '';
            ui._renderTargetConfirmBar = function () {
                const res = origRenderConfirm.apply(this, arguments);
                const p = this._pendingTargetConfirm;
                if (p) {
                    const sig = `${p.key}|${p.actionType}|${p.mode}|${p.status}|${p.field}|${p.nextPrice}|${p.statusText || ''}|${p.clusterBundle ? p.clusterBundle.count : 0}`;
                    if (sig !== lastConfirmSig) {
                        lastConfirmSig = sig;
                        traceOrder('confirm', `confirm_bar #${p.ticket} ${p.actionType} [${p.mode}/${p.status}] ${p.field}=${p.nextPrice}`, {
                            ticket: p.ticket,
                            actionType: p.actionType,
                            mode: p.mode,
                            status: p.status,
                            field: p.field,
                            prevPrice: p.prevPrice,
                            nextPrice: p.nextPrice,
                            clusterCount: p.clusterBundle ? p.clusterBundle.count : 0,
                            hasLineObj: Boolean(p.lineObj),
                            statusText: p.statusText || undefined
                        });
                    }
                } else {
                    lastConfirmSig = '';
                }
                return res;
            };
        }
        if (typeof ui._confirmPendingTarget === 'function') {
            const origConfirm = ui._confirmPendingTarget;
            ui._confirmPendingTarget = function () {
                const p = this._pendingTargetConfirm;
                if (p) {
                    traceOrder('confirm', `confirm_submit #${p.ticket} ${p.actionType} ${p.field}=${p.nextPrice}`, {
                        ticket: p.ticket,
                        actionType: p.actionType,
                        field: p.field,
                        nextPrice: p.nextPrice,
                        clusterCount: p.clusterBundle ? p.clusterBundle.count : 0
                    });
                }
                return origConfirm.apply(this, arguments);
            };
        }
        if (typeof ui._dismissTargetConfirmBar === 'function') {
            const origDismiss = ui._dismissTargetConfirmBar;
            ui._dismissTargetConfirmBar = function (opts) {
                const p = this._pendingTargetConfirm;
                if (p) {
                    traceOrder('confirm', `confirm_dismiss #${p.ticket} ${p.actionType} (revert=${Boolean(opts ? opts.revert !== false : true)})`, {
                        ticket: p.ticket,
                        actionType: p.actionType,
                        field: p.field,
                        revert: Boolean(opts ? opts.revert !== false : true),
                        status: p.status,
                        clusterCount: p.clusterBundle ? p.clusterBundle.count : 0
                    });
                }
                return origDismiss.apply(this, arguments);
            };
        }
        if (typeof ui.syncNativeChartLines === 'function') {
            const origSyncSnap = ui.syncNativeChartLines;
            let lastSyncSig = '';
            ui.syncNativeChartLines = function () {
                const res = origSyncSnap.apply(this, arguments);
                try {
                    const posParts = [];
                    if (this.nativeLines) {
                        for (const [t, d] of this.nativeLines.entries()) {
                            if (!d || d.destroyed || !d.pos) continue;
                            const flags = `${d.posLine ? 'P' : '-'}${d.tpLine ? 'T' : '-'}${d.slLine ? 'S' : '-'}${d.dynSlLine ? 'D' : '-'}`;
                            posParts.push(`${t}:${d.pos.type}@${d.pos.open_price}:tp=${d.pendingTpPrice ?? d.pos.tp ?? 0}:sl=${d.pendingSlPrice ?? d.pos.sl ?? 0}[${flags}]`);
                        }
                    }
                    const ordParts = [];
                    if (this.nativeOrderLines) {
                        for (const [t, d] of this.nativeOrderLines.entries()) {
                            if (!d || d.destroyed || !d.ord) continue;
                            const flags = `${d.line ? 'L' : '-'}${d.tpLine ? 'T' : '-'}${d.slLine ? 'S' : '-'}${d.dynSlLine ? 'D' : '-'}`;
                            ordParts.push(`${t}:${d.ord.type}@${d.ord.price}[${flags}]`);
                        }
                    }
                    const sig = `${posParts.join(',')}|${ordParts.join(',')}`;
                    if (sig !== lastSyncSig) {
                        lastSyncSig = sig;
                        traceOrder('sync', `chart_sync pos=${posParts.length} ord=${ordParts.length}`, {
                            pos: posParts,
                            ord: ordParts,
                            focused: this._focusedOrderTicket ?? null
                        });
                    }
                } catch (_) {}
                return res;
            };
        }
    }

    globalScope.TVOrderActionTracer = {
        getExecModeTag,
        getBrokerTag,
        traceOrder,
        traceOrderThrottled,
        inspectPosDragMiss,
        installOrderActionTracer
    };
})(typeof window !== 'undefined' ? window : globalThis);
